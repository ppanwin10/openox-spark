import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { libraryCategorySchema, libraryInput, libraryRevisionSchema, OxError, podcastPatchSchema, publicationStatus, spaceDataWriteSchema, spaceDraftSchema, spacePatchSchema, type FunctionCall, type Space, type SpaceDataSnapshot, type SpaceNotes, type SpaceScheduleBinding, type SpaceVisibility } from "@openox/agent/linux";
import { Type } from "typebox";
import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { appShellEnabled, chatLinkReportPath, keptPagesEnabled, keptWritesEnabled, largeLinkedPageEnabled, museParityEnabled, nativeAppsEnabled, phoneHostEnabled, publicLookupEnabled } from "../config";
import { framePolicy, linkedFrameLimit, portableSpace, prepareLinkedPage, preparePage } from "../file-page";
import { HTTPError, json, payload } from "../http";
import type { VMContext, VMFactory, VMRoute } from "./context";
import { FunctionApprovals } from "./skills-approval";
import { metadataPage as page, type MetadataQuery as Query } from "./metadata-page";
import { parseISODate, validVisibility, visibleAt } from "./schedules-recurrence";
import { Approvals } from "./approvals";
import { readSafely } from "./capture";
import { readSpaceSource } from "./space-source";
import { canonicalJSON, sha256 } from "./services/support";
import { mimeTypeFor } from "./web/media";

const statuses: Record<string, number> = { not_found: 404, conflict: 409, unavailable: 503, write_unverified: 503, limit_exceeded: 409, permission_denied: 403 };
const strict = { additionalProperties: false }, hash = Type.String({ pattern: "^[a-f0-9]{64}$" });
const reportSchema = Type.Object({ version: Type.Literal(1), checked: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  original: hash, status: publicationStatus }, strict);

async function publicationReport(path: string, target: string, digest: string, modified: number) {
  const root = join(process.env.HOME || homedir(), "Library", "Application Support") + sep;
  if (!path.startsWith(root) || basename(path) !== "link.status" || await realpath(path) !== path) return;
  const directory = await lstat(dirname(path));
  if (!directory.isDirectory() || directory.mode & 0o077 || directory.uid !== process.getuid?.()) return;
  const bytes = await readSafely(path, 1024, true);
  if (!bytes) return;
  const report = libraryInput(reportSchema, JSON.parse(bytes.toString("utf8")));
  const now = Date.now();
  if (report.checked > now || report.checked < modified || now - report.checked > 180_000) return;
  const file = await lstat(target, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n || file.uid !== BigInt(directory.uid) ||
    report.original !== sha256(`${target}\0${file.dev}:${file.ino}:${digest}`)) return;
  return { status: report.status, checkedAt: new Date(report.checked).toISOString() };
}
const grantSchema = Type.Object({
  expectedRevision: Type.Integer({ minimum: 1 }), fileId: Type.String({ minLength: 1, maxLength: 512 }), sourceRevision: hash, entrySha256: hash,
  access: Type.Union([Type.Literal("read"), Type.Literal("readWrite")]), confirm: Type.Literal(true),
}, strict);
const ownerWriteSchema = Type.Object({ ...spaceDataWriteSchema.properties, confirm: Type.Literal(true) }, strict);
const connectionSchema = Type.Object({ expectedRevision: Type.Integer({ minimum: 1 }), entrySha256: hash, confirm: Type.Literal(true),
  kind: Type.Union([Type.Literal("api"), Type.Literal("web"), Type.Literal("mcp")]), repository: Type.String({ minLength: 1, maxLength: 500 }),
  definition: Type.String({ minLength: 1, maxLength: 2_000 }), revision: Type.Integer({ minimum: 0 }), proof: hash,
}, strict);
const navigationInput = (value: { visibility?: SpaceVisibility }) => {
  if (value.visibility && !validVisibility(value.visibility)) throw new OxError("invalid_argument", "Choose valid local dates and an IANA visibility time zone.");
  return value;
};
/** Decision 0107 (2d-1): with kept pages, a Space's data written names its Space and each other Space granted a slot on the same data file (one change
 * each), so a device reads again only theirs; when the Spaces can't be listed, it's a change of the whole Library. */
async function spaceDataWritten(context: VMContext, id: string, dataFileId: string) {
  if (!keptPagesEnabled()) { context.emit({ type: "library" }); return; }
  const sharing = await context.profile().library.listSpaces().then(spaces => spaces.filter(space => space.id !== id
    && space.dataGrants?.some(grant => grant.fileId === dataFileId)).map(space => space.id), () => null);
  if (!sharing) { context.emit({ type: "library" }); return; }
  for (const space of [id, ...sharing]) context.emit({ type: "library", space });
}
/** Decision 0107 (2d-3): a kept Space page's save that a device made while the Host couldn't be reached: its Space, slot and data, the Host's revision it was
 * made on (`base`), what it was made for (the page's entry hash, the grant and the data file, as the device last read them; they authorize nothing) and,
 * once the person allowed it on the device, the digest the Host asked with. */
export type KeptWrite = { id: string; space: string; slot: string; data: SpaceNotes; base: string; page: string; grant: string; file: string; allow?: string };
export type KeptWriteAnswer = { result: "applied"; snapshot: SpaceDataSnapshot } | { result: "asks"; reason: "permission"; digest: string }
  | { result: "asks"; reason: "changed"; revision: string; snapshot: SpaceDataSnapshot } | { result: "gone" } | { result: "refused"; reason: string; blocked: true };
const provenanceChanged = (error: unknown) => error instanceof OxError && ["not_found", "permission_denied", "conflict"].includes(error.code);
/** What the person's Allow on the device is bound to: this change (its id) with this data, for its Space and slot. Not its base, so the person's own Use
 * this change (the slot changed on the Host since) keeps it. */
export const keptWriteDigest = (change: KeptWrite) => sha256(canonicalJSON({ id: change.id, space: change.space, slot: change.slot, data: change.data }));
/** Decision 0107 (2d-3): a kept page's save taken as the owner's route takes one, in order: its receipt in the data file first (taken already: the file as it
 * is now, whatever its revision, and devices hear of it again, as a write that couldn't be verified wasn't heard of); then its provenance (otherwise gone);
 * the Space's bridge and Space data writes, as a live call checks both (a Block refuses it; an Ask asks, and the device's Allow sends it again with the
 * digest, for this change only, with no rule stored); then changed since its base (asks, with the revision now); then written, with the change's id as its
 * request, so one sent twice is written once. Under the data file's lock, right before it's written, both rules are checked again and the owner's
 * decisions recorded, in one step under the approvals' lock: a Block, or an Ask this change wasn't allowed for, records nothing, and it's decided again
 * (refused, or asked about); otherwise Space data writes are recorded (approved when the person allowed it), and the Space's bridge when it's the one
 * that asks. */
export async function applyKeptWrite(context: VMContext, change: KeptWrite): Promise<KeptWriteAnswer> {
  const profile = context.profile(), policy = Approvals.for(context.paths.state), bridge = `ox.space.bridge:${change.space}`, digest = keptWriteDigest(change);
  const rules = async () => { await policy.current(); return { bridge: policy.policy(bridge, "ask"), write: policy.policy("ox.space.data.write", "ask") }; };
  /** What the rules say of this change: blocked, or asking (unless the person allowed this change); undefined, it may be written. */
  const held = (now: Awaited<ReturnType<typeof rules>>) => now.bridge === "block" || now.write === "block" ? "block" as const
    : (now.bridge === "ask" || now.write === "ask") && change.allow !== digest ? "ask" as const : undefined;
  const changedMeanwhile = () => new OxError("permission_denied", "The original action policy changed before this Space data was written.");
  for (let attempt = 0; ; attempt++) {
    const taken = await profile.spaceDataTaken(change.file, change.id, change.base, change.data);
    if (taken) { await spaceDataWritten(context, change.space, change.file); return { result: "applied", snapshot: taken }; }
    const binding = await profile.spaceBinding(change.space, change.slot, undefined, change.page).catch(error => { if (provenanceChanged(error)) return undefined; throw error; });
    if (!binding || binding.grantId !== change.grant || binding.dataFileId !== change.file
      || !await profile.validateSpaceBinding(binding, true).then(() => true, error => { if (provenanceChanged(error)) return false; throw error; })) return { result: "gone" };
    const now = held(await rules());
    if (now === "block") return { result: "refused", reason: "The original action policy blocks this Space's data writes.", blocked: true };
    if (now === "ask") return { result: "asks", reason: "permission", digest };
    const current = (await profile.spaceData(binding)).snapshot;
    if (current.sourceRevision !== change.base) return { result: "asks", reason: "changed", revision: current.sourceRevision, snapshot: current };
    try {
      const written = await profile.spaceData(binding, { sourceRevision: change.base, requestId: change.id, data: change.data }, async () => {
        // The Space's bridge, when it asks, is recorded as the live bridge's approval is (the person allowed it on their device).
        await policy.ownerDecision(context, "ox.space.data.write", "ask", change.id, change.allow === digest, null,
          { strict: true, asked: [{ action: bridge, fallback: "ask", label: "Service action" }] }).catch(error => { throw error instanceof HTTPError ? changedMeanwhile() : error; });
      }, { kind: "owner", submissionId: change.id });
      await spaceDataWritten(context, binding.id, binding.dataFileId);
      return { result: "applied", snapshot: written.snapshot };
    } catch (error) {
      if (!(error instanceof OxError) || error.code !== "conflict" && error.code !== "permission_denied") throw error;
      // Its data, grant or rules changed between the checks and the write: decided again on what they are now (and, should they keep changing, later).
      if (attempt >= 3) throw new OxError("unavailable", "This Space's data kept changing while the change was saved. It'll be sent again.");
    }
  }
}
export const libraryModule: VMFactory = context => {
  const enabled = museParityEnabled(), store = () => context.profile().library, approvals = FunctionApprovals.for(context.paths.state);
  const policy = Approvals.for(context.paths.state);
  const sync = () => context.profile().syncLibrary();
  const changed = () => context.emit({ type: "library" });
  const portable = (space: Space) => portableSpace(context.profile(), space);
  const publicationFor = async (call: FunctionCall, spaces: Space[]) => {
    const path = chatLinkReportPath(), task = policy.personalScope(call), epoch = context.contentEpoch?.();
    if (!path || !task || epoch === undefined || context.relayOrigin?.(call.conversationId) || call.profile !== context.profile()) return;
    const chat = await call.profile.summary(call.conversationId);
    if (chat.temporary || chat.background || chat.archived) return;
    for (const space of spaces) {
      if (!space.entryPath || !await portable(space)) continue;
      const { file } = await context.profile().spaceEntryFile(space.id);
      if (file.path !== space.entryPath || file.mtime !== space.modified) return;
      const result = await publicationReport(path, join(context.profile().content, file.path), file.sha256, file.mtime).catch(error => {
        if (error instanceof SyntaxError || error instanceof OxError || error instanceof Error && "code" in error) return undefined;
        throw error;
      });
      const current = await context.profile().spaceEntryFile(space.id);
      await approvals.guard(call);
      if (chatLinkReportPath() !== path || context.contentBlocked?.() || context.contentEpoch?.() !== epoch || call.profile !== context.profile() ||
        context.relayOrigin?.(call.conversationId) || policy.personalScope(call) !== task || current.file.stamp !== file.stamp ||
        current.file.sha256 !== file.sha256 || !await portable(space)) throw new OxError("conflict", "The publication changed. Check the Space again.");
      if (!result) context.logs.warning("library", "No verified recent publication report for the linked Space.");
      return result ? { id: space.id, ...result } : { id: space.id, status: "unverified" };
    }
  };
  const written = (binding: SpaceScheduleBinding) => spaceDataWritten(context, binding.id, binding.dataFileId);
  /** Decision 0107 (2d-1): the slots a Space's page reads now without a card: each with a current grant on a readable data file, while the page's reads are
   * allowed (the Space's bridge and Space data reads) and its page is no other Space's (the Host refuses an ambiguous page's data). */
  const readable = async (space: Space) => {
    if (space.missing || !space.entryPath || !space.dataGrants?.length) return [];
    try { await policy.current(); } catch { return []; }
    if (policy.policy("ox.space.data.read", "ask") !== "allow" || policy.policy(`ox.space.bridge:${space.id}`, "ask") !== "allow") return [];
    if ((await store().listSpaces()).filter(other => other.entryPath === space.entryPath).length !== 1) return [];
    const slots: string[] = [];
    for (const grant of space.dataGrants) if (await context.profile().spaceBinding(space.id, grant.slot).then(() => true, () => false)) slots.push(grant.slot);
    return slots;
  };
  /** Decision 0107 (2d-3): of those, the slots whose saves in a kept page may wait on a device: granted readWrite, while neither Space data writes nor the
   * Space's bridge is blocked (read with them). */
  const writable = (space: Space, slots: string[]) => !slots.length || policy.policy("ox.space.data.write", "ask") === "block"
    || policy.policy(`ox.space.bridge:${space.id}`, "ask") === "block" ? []
    : slots.filter(slot => space.dataGrants?.some(grant => grant.slot === slot && grant.access === "readWrite"));
  /** Decision 0107 (2d-1): the rules that decide which slots pages read without a card: the default, the Host's own source, Space data reads and each Space's
   * bridge. One changed is a Library change (naming the Space when only its bridge changed), so a device keeping Space pages reads their Spaces again.
   * Decision 0107 (2d-3): with kept writes, Space data writes too, which decide what a kept page's saves may wait for. */
  const readRules = () => {
    const { defaultPolicy, sources, actions } = policy.stored();
    return { all: JSON.stringify([defaultPolicy, sources.ox ?? null, actions["ox.space.data.read"] ?? null, ...keptWritesEnabled() ? [actions["ox.space.data.write"] ?? null] : []]),
      bridges: new Map(Object.entries(actions).filter(([key]) => key.startsWith("ox.space.bridge:"))) };
  };
  let rules: ReturnType<typeof readRules> | undefined, release: (() => void) | undefined;
  const rulesChanged = () => {
    const before = rules, now = readRules();
    rules = now;
    if (!keptPagesEnabled()) return;
    if (!before || before.all !== now.all) { changed(); return; }
    for (const key of new Set([...before.bridges.keys(), ...now.bridges.keys()])) {
      const id = key.slice("ox.space.bridge:".length);
      if (before.bridges.get(key) !== now.bridges.get(key) && /^[A-Za-z0-9-]{1,64}$/.test(id)) context.emit({ type: "library", space: id });
    }
  };
  const authorize = async (call: FunctionCall, title: string) => {
    if (JSON.stringify(call.args).length > 32_768) throw new OxError("invalid_argument", "Library approval details are too long.");
    const publication = call.name === "ox.space.list" && !!chatLinkReportPath() && !!policy.personalScope(call) && !context.relayOrigin?.(call.conversationId);
    const disclosure = publication
      ? "The selected model can see Space details and the last update check, if available. This does not share the project folder or file contents."
      : call.name === "ox.space.create"
      ? `Awaiting your approval to register ${JSON.stringify(call.args.name)}.\nEntry file: ${JSON.stringify(call.args.entryPath)}\n`
        + (call.args.iconPath ? `Space artwork: ${JSON.stringify(call.args.iconPath)}\n` : "")
        + "Registration shares this metadata with the model. It does not run the file, connect services or start background work."
      : "Metadata is shared with this model. Files remain under their original owner. Registration, pin and classification do not generate, run or display content.";
    await approvals.require(call, { action: call.name, title: publication ? "Check Spaces and updates" : title, args: call.args, detailLimit: 32_768, disclosure });
    call.signal.throwIfAborted();
    return publication;
  };
  const write = async <T>(call: FunctionCall, title: string, work: () => Promise<T>) => {
    if ((await call.profile.summary(call.conversationId)).temporary) throw new OxError("permission_denied", "Temporary conversations cannot manage persistent Library metadata.");
    await authorize(call, title); await sync();
    const result = await work(); context.logs.info("library", `${call.name} by=agent`); changed(); return result;
  };
  const input = (call: FunctionCall) => { const { purpose: _purpose, id: _id, fileId: _file, ...value } = call.args; return value; };
  const guard = (route: VMRoute): VMRoute => async (request, url, parts, owner) => {
    if (!enabled) {
      if (!parts.length && request.method === "GET") return json({ available: false });
      throw new HTTPError(503, "Library Spaces are disabled on this Host.");
    }
    try { return await route(request, url, parts, owner); }
    catch (error) {
      if (error instanceof OxError) return json({ error: error.message, code: error.code }, { status: statuses[error.code] ?? 400 });
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (request.method === "GET" && (code === "EACCES" || code === "EPERM")) {
        context.logs.error("library", `source read unavailable code=${code}`);
        return json({ error: "The original source cannot be read. Restore its access and retry. No empty replacement was created.", code: "unavailable" }, { status: 503 });
      }
      throw error;
    }
  };
  const query = (url: URL, spaces = false): Query => {
    if ([...url.searchParams.keys()].some(key => !["category", "q", "sort", "limit", "cursor", ...(spaces ? ["pinned"] : [])].includes(key))) throw new HTTPError(400, "Unknown Library query field.");
    return Object.fromEntries([...url.searchParams].filter(([key]) => !["category", "pinned"].includes(key)));
  };
  const dataBinding = async (call: FunctionCall): Promise<SpaceScheduleBinding> => {
    const slot = String(call.args.slot);
    if (call.page) {
      if (!call.page.source) throw new OxError("permission_denied", "Reopen this Space to obtain its original frame and data-grant proof.");
      return context.profile().spaceBinding(call.page.source.id, slot, undefined, call.page.source.sha256);
    }
    const binding = context.spaceTask(call);
    if (!binding || binding.slot !== slot) throw new OxError("permission_denied", "Only the original current Space frame or its bound scheduled task can access this data slot.");
    await context.profile().validateSpaceBinding(binding, false);
    return binding;
  };
  const dataCall = async (call: FunctionCall, operation: "read" | "write" | "proof") => {
    const binding = await dataBinding(call);
    await policy.require(call, `ox.space.data.${operation === "proof" ? "read" : operation}`, "ask", { title: "Space data access",
      args: { slot: binding.slot, fileId: binding.dataFileId, scope: operation } });
    await policy.guard(call); call.signal.throwIfAborted();
    if (operation === "proof") return context.profile().spaceDataProof(binding, String(call.args.requestId));
    const { purpose: _purpose, slot: _slot, ...input } = call.args;
    const result = await context.profile().spaceData(binding, operation === "write" ? input : undefined, () => policy.guard(call),
      operation === "write" ? { kind: call.page ? "owner" : "schedule", ...(policy.scheduled(call) ? { scheduleId: policy.scheduled(call) } : {}),
        submissionId: policy.submission(call) ?? String(call.args.requestId) } : null);
    if (operation === "write") { await written(binding); return { inputApplied: result.inputApplied, historical: result.historical, snapshot: result.snapshot }; }
    return result.snapshot;
  };
  return {
    limitations: enabled ? ["For a Space about named tours, markets or public events, use external results unless the user asks to enter or simulate their own data. "
      + "An ATP/WTA scoreboard calls for sourced tour scores; keeping score at our practice calls for an offline manual scorekeeper. Do not ask the user to choose when their wording already distinguishes them. "
      + "Discover and read relevant public websites anonymously first. Do not require a case-specific API, credentials or an account for public facts. Verify returned data, source and observation time. A dated snapshot is not a refreshing feed. If no readable source covers the request, explain the gap rather than invent rows or substitute manual input. "
      + "Give a new Space its own mark based on what the user will do there and any requested style. Write a small original SVG separately from the HTML and attach its iconPath at registration, unless the user wants an existing image or no artwork. Only change the Agent portrait on an explicit identity request. "
      + "Connecting an account or scheduling recurring updates still requires its normal consent. For capabilities not advertised as direct tools, use the documented ox.* functions inside execute.",
      ...chatLinkReportPath() ? ["For an existing Space's automatic updates, first call ox.space.list in this request. Use the direct ox_space_list tool when offered, with the Space name in q if known. Check publication for the matching Space ID. "
        + "matched means only that the published file matched at checkedAt. needs_viewer means a compatible viewer was not confirmed, too_large means the export exceeded its size limit, and check_failed means the candidate was not verified. "
        + "A missing or unverified report proves nothing. Never infer the phone refreshed or the job will keep running. Do not request project access, rebind the file, duplicate the Space or send the person to Settings to fix a publication hold."] : []] : [],
    routes: {
      library: guard(async (request, url, parts) => {
        await sync();
        if (!parts.length && request.method === "GET") {
          const category = libraryInput(libraryCategorySchema, url.searchParams.get("category") ?? "documents");
          const result = page(await store().items(category, "owner"), query(url), category);
          const checked = await context.profile().fileRemovalRows(result.items);
          return json({ available: true, ...result, items: category === "system" ? result.items : checked });
        }
        if (parts.length === 2 && parts[0] === "podcasts" && request.method === "PUT") {
          const result = await store().tagPodcast(parts[1]!, libraryInput(podcastPatchSchema, await payload(request)));
          context.logs.info("library", `classify file=${parts[1]} by=web`); changed(); return json(result);
        }
        throw new HTTPError(404, "Not found");
      }),
      spaces: guard(async (request, url, parts, owner) => {
        const id = parts[0] ?? "";
        if (parts.length === 2 && parts[1] === "icon" && request.method === "GET") {
          const revision = url.searchParams.get("v") ?? "";
          if (!/^[a-f0-9]{64}$/.test(revision)) throw new HTTPError(400, "Expected the current icon revision.");
          const native = url.searchParams.get("native") === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
          if (native) {
            if (!owner || requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request))
              throw new HTTPError(403, "Use a direct paired workspace for this icon.");
            if (request.headers.get("x-openox-content-epoch") !== String(context.contentEpoch?.() ?? 0))
              throw new HTTPError(409, "Reopen the original workspace.");
          }
          const art = await context.profile().spaceIcon(id, revision, native);
          if (native && (!owner || !await context.ownerActive?.(owner) || request.signal.aborted || context.contentBlocked?.()))
            throw new HTTPError(409, "Reopen the original workspace.");
          return new Response(art.bytes, { headers: { "content-type": native ? "image/png" : mimeTypeFor(art.path), "cache-control": "no-store",
            ...(native ? { "x-openox-space-icon": `${id}.${revision}` } : {}),
            "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff" } });
        }
        await sync();
        if (parts.length === 1 && parts[0] === "navigation" && request.method === "GET") {
          if ([...url.searchParams.keys()].some(key => key !== "at")) throw new HTTPError(400, "Unknown navigation query field.");
          const at = url.searchParams.has("at") ? parseISODate(url.searchParams.get("at")!) : Date.now();
          if (at === undefined) throw new HTTPError(400, "Choose an ISO visibility observation time.");
          const spaces = (await store().listSpaces()).filter(space => !space.missing && visibleAt(space.visibility, at))
            .sort((a, b) => (a.order ?? 499) - (b.order ?? 499) || a.id.localeCompare(b.id));
          const placed = (placement: string) => spaces.filter(space => (space.placement ?? (space.pinned ? "sidebar" : "hidden")) === placement);
          return json({ observedAt: new Date(at).toISOString(), sidebar: placed("sidebar"), main: placed("main") });
        }
        if (!parts.length && request.method === "GET") {
          const pinned = url.searchParams.get("pinned");
          if (pinned !== null && !["true", "false"].includes(pinned)) throw new HTTPError(400, "Invalid Space pin filter.");
          const items = (await store().listSpaces()).filter(item => pinned === null || item.pinned === (pinned === "true"));
          const result = page(items, query(url, true), `spaces:${pinned ?? "all"}`);
          let iconPreview: string | undefined;
          if (largeLinkedPageEnabled() && owner && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request)) {
            for (const item of result.items) {
              if (await portable(item)) { iconPreview = item.id; break; }
            }
          }
          return json({ available: true, spaces: result.items, total: result.total, nextCursor: result.nextCursor, iconPreview });
        }
        if (!parts.length && request.method === "POST") {
          const draft = libraryInput(spaceDraftSchema, await payload(request)); navigationInput(draft);
          const result = await store().createSpace(draft, request.headers.get("idempotency-key") ?? "");
          context.logs.info("library", `space create id=${result.space.id} replayed=${result.replayed} by=web`); changed();
          return json(result, { status: result.replayed ? 200 : 201, headers: { location: `/api/spaces/${result.space.id}` } });
        }
        if (parts.length === 2 && parts[1] === "resources" && request.method === "GET") return json(await context.profile().spaceResources(id));
        if (parts.length === 2 && parts[1] === "portable" && request.method === "GET") {
          const space = await store().getSpace(id);
          if (!space.entryPath || !await portable(space)) throw new HTTPError(404, "Not found");
          if (!owner || requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request))
            throw new HTTPError(403, "Use a direct paired workspace.");
          const epoch = context.contentEpoch?.() ?? 0;
          if (request.headers.get("x-openox-content-epoch") !== String(epoch)) throw new HTTPError(409, "Reopen this workspace.");
          const version = request.headers.get("x-openox-portable-version");
          if (version !== null && version !== "2" && !(version === "3" && largeLinkedPageEnabled())) throw new HTTPError(400, "Unsupported viewer version.");
          const limit = version === "3" ? linkedFrameLimit : (version === "2" ? 16 : 4) * 1024 * 1024;
          const profile = context.profile();
          const body = version === "3" ? await prepareLinkedPage(profile, space, space.entryPath, request.signal)
            : await preparePage(profile, space.entryPath, request.signal, undefined, async (path, digest) => {
              const original = await profile.spaceOpening(path, digest);
              if (original?.id !== id || original.fileId !== space.fileId) throw new HTTPError(409, "The Space changed. Reopen it.");
              return undefined;
            }, true);
          if (!body || Buffer.byteLength(body) > limit) throw new HTTPError(413, "This page is too large for the separate viewer.");
          const current = await store().getSpace(id);
          if (!await portable(current) || current.fileId !== space.fileId || current.entryPath !== space.entryPath ||
            current.modified !== space.modified || !await context.ownerActive?.(owner) || context.contentBlocked?.() ||
            context.contentEpoch?.() !== epoch || request.signal.aborted) throw new HTTPError(409, "The Space changed. Reopen it.");
          return json({ id, fileId: space.fileId, body, policy: framePolicy });
        }
        if (parts[1] === "data") {
          const slot = parts[2] ?? "";
          if (!/^[a-z][a-z0-9_-]{0,39}$/.test(slot)) throw new HTTPError(400, "Choose a declared data slot.");
          if (parts.length === 3 && request.method === "PUT") {
            const input = libraryInput(grantSchema, await payload(request));
            const result = await context.profile().grantSpaceData(id, slot, input); changed(); return json(result);
          }
          if (parts.length === 3 && request.method === "DELETE") {
            const revision = libraryInput(libraryRevisionSchema, await payload(request));
            const result = await context.profile().grantSpaceData(id, slot, revision); changed(); return json(result);
          }
          const binding = await context.profile().spaceBinding(id, slot);
          if (parts.length === 4 && parts[3] === "read" && request.method === "GET") {
            await policy.current();
            if (policy.policy("ox.space.data.read", "ask") === "block") throw new OxError("permission_denied", "The original action policy blocks Space data reads.");
            return json((await context.profile().spaceData(binding)).snapshot);
          }
          if (parts.length === 5 && parts[3] === "requests" && request.method === "GET") {
            await policy.current();
            if (policy.policy("ox.space.data.read", "ask") === "block") throw new OxError("permission_denied", "The original action policy blocks Space data proof reads.");
            return json(await context.profile().spaceDataProof(binding, libraryInput(Type.String({ format: "uuid" }), parts[4])));
          }
          if (parts.length === 4 && parts[3] === "write" && request.method === "POST") {
            const { confirm, ...input } = libraryInput(ownerWriteSchema, await payload(request));
            await policy.ownerDecision(context, "ox.space.data.write", "ask", input.requestId, confirm, null);
            const result = await context.profile().spaceData(binding, input, async () => {
              await policy.current();
              if (policy.policy("ox.space.data.write", "ask") === "block") throw new OxError("permission_denied", "The original action policy blocks Space data writes.");
            }, { kind: "owner", submissionId: input.requestId });
            await written(binding); return json({ inputApplied: result.inputApplied, historical: result.historical, snapshot: result.snapshot });
          }
          throw new HTTPError(404, "Not found");
        }
        if (parts.length === 3 && parts[1] === "connections") {
          const domain = parts[2]!;
          if (request.method === "PUT") {
            const input = libraryInput(connectionSchema, await payload(request)), current = await context.spaceConnectionProof(domain);
            if (!current.connected || ["kind", "repository", "definition", "revision", "proof"].some(key => current[key as keyof typeof current] !== input[key as keyof typeof input])) {
              throw new OxError("conflict", "Verify and select the current original connector account before granting this Space access.");
            }
            const { connected: _connected, verifiedAt: _verified, ...connection } = current;
            const result = await context.profile().grantSpaceConnection(id, input.expectedRevision, input.entrySha256, domain, connection); changed(); return json(result);
          }
          if (request.method === "DELETE") {
            const input = libraryInput(Type.Object({ expectedRevision: Type.Integer({ minimum: 1 }), entrySha256: hash }, strict), await payload(request));
            const result = await context.profile().grantSpaceConnection(id, input.expectedRevision, input.entrySha256, domain, null); changed(); return json(result);
          }
        }
        if (parts.length === 1 && request.method === "GET") {
          const space = await store().getSpace(id);
          if (!keptPagesEnabled()) return json(space);
          const slots = await readable(space);
          return json({ ...space, readable: slots, ...keptWritesEnabled() ? { writable: writable(space, slots) } : {},
            ...await portable(space) ? { portable: true, ...largeLinkedPageEnabled() ? { portableVersion: 3 } : {} } : {} });
        }
        if (parts.length === 1 && request.method === "PATCH") {
          const patch = libraryInput(spacePatchSchema, await payload(request)); navigationInput(patch);
          const item = await store().updateSpace(id, patch);
          context.logs.info("library", `space update id=${id} by=web`); changed(); return json(item);
        }
        if (parts.length === 1 && request.method === "DELETE") {
          const revision = libraryInput(libraryRevisionSchema, await payload(request));
          const result = await store().deleteSpace(id, revision.expectedRevision);
          context.logs.info("library", `space remove id=${id} by=web`); changed(); return json(result);
        }
        throw new HTTPError(404, "Not found");
      }),
    },
    handlers: enabled ? {
      ...(publicLookupEnabled() ? { "ox.space.source.read": (call: FunctionCall) => readSpaceSource(call, context) } : {}),
      "ox.space.data.read": call => dataCall(call, "read"),
      "ox.space.data.write": call => dataCall(call, "write"),
      "ox.space.data.proof": call => dataCall(call, "proof"),
      "ox.library.list": async call => {
        await authorize(call, "List Library metadata"); await sync();
        const category = libraryInput(libraryCategorySchema, call.args.category);
        return page(await store().items(category), call.args, category, true);
      },
      "ox.library.tag": async call => write(call, "Classify an audio artifact", () => store().tagPodcast(String(call.args.fileId), input(call))),
      "ox.space.list": async call => {
        const check = await authorize(call, "List Spaces");
        await sync();
        const result = page(await store().listSpaces(), call.args, "spaces", true);
        const publication = check ? await publicationFor(call, result.items) : undefined;
        return { spaces: result.items, total: result.total, nextCursor: result.nextCursor, ...publication ? { publication } : {} };
      },
      "ox.space.create": async call => {
        if (!call.requestID) throw new OxError("invalid_state", "This Space creation has no Host request identity.");
        const key = call.requestID, draft = libraryInput(spaceDraftSchema, input(call)); navigationInput(draft);
        return write(call, "Create a persistent Space", () => store().createSpace(draft, key));
      },
      "ox.space.update": async call => write(call, "Update a Space", () => {
        const patch = libraryInput(spacePatchSchema, input(call)); navigationInput(patch);
        return store().updateSpace(String(call.args.id), patch);
      }),
      "ox.space.delete": async call => write(call, "Remove a Space", () => store().deleteSpace(String(call.args.id), Number(call.args.expectedRevision))),
    } : undefined,
    start: async () => {
      if (!enabled) return;
      release ??= policy.onChanged(rulesChanged);
      await policy.load().then(() => { rules ??= readRules(); }, () => {});
    },
    close: async () => { release?.(); release = undefined; },
  };
};
