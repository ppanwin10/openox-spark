import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { OxError, skillProblems, type FunctionCall, type LinuxProfile } from "@openox/agent/linux";
import { requestChannels, sameOrigin } from "../auth";
import { nativeSkillSheetEnabled, personalLearningEnabled } from "../config";
import { bodyBytes, HTTPError, json, payload } from "../http";
import type { VMContext, VMFactory } from "./context";
import { FunctionApprovals } from "./skills-approval";
import { canonicalSkillName, deleteLocalSkill, draftSkill, hasProfileSkill, isLocalSkillName, parseSkill, repositorySkills, resolveSkill, saveLocalSkill, serializeSkill, skillCatalog,
  skillErrors, skillLimits, writeProfileSkill, type ResolvedSkill, type SkillContent } from "./skills-files";
import { decodeSkillPackage, encodeSkillPackage, packageLimits } from "./skills-package";
import { SkillPreferences } from "./skills-preferences";

const scriptPart = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const content = ({ name, description, instructions, services, resources }: SkillContent): SkillContent => ({ name, description, instructions, services, resources });
const result = (skill: SkillContent, source?: string) => ({ name: skill.name, description: skill.description, services: skill.services,
  path: `skills/${skill.name}/SKILL.md`, ...(source !== undefined ? { source } : {}) });
// A learned skill keeps references/learned.json: the site it reads (written while reading a site), or, decision 0072, that it was learned from
// the person's requests and how often it's been used.
const learnedOf = (skill: ResolvedSkill, profile: string) => {
  const text = skill.owner.kind === "profile" ? skill.resources["references/learned.json"] : undefined;
  if (!text) return {};
  try {
    const meta = JSON.parse(text) as { site?: unknown; updatedAt?: unknown; from?: unknown; name?: unknown; profile?: unknown; savedAt?: unknown; uses?: unknown; title?: unknown };
    // Learned here, under this name (a copy or an import isn't).
    if (meta.from === "chats" && meta.name === skill.name && meta.profile === profile && typeof meta.savedAt === "string" && Number.isSafeInteger(meta.uses))
      return { learned: { from: "chats" as const, at: meta.savedAt, uses: meta.uses as number, ...typeof meta.title === "string" && meta.title ? { title: meta.title.slice(0, 80) } : {} } };
    return typeof meta.site === "string" && typeof meta.updatedAt === "string" ? { learned: { site: meta.site, at: meta.updatedAt } } : {};
  } catch { return {}; }
};
const removalRevision = (skill: ResolvedSkill, profile: string) => new Bun.CryptoHasher("sha256")
  .update(JSON.stringify([profile, skill.name, serializeSkill(skill), Object.entries(skill.resources).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)])).digest("hex");
const useRevision = (skill: ResolvedSkill, revision: string) => new Bun.CryptoHasher("sha256")
  .update(JSON.stringify([skill.owner.kind, skill.owner.kind === "repository" ? skill.owner.id : null, revision])).digest("hex");
function row(skill: ResolvedSkill, preferences: SkillPreferences, profile: string) {
  const checked = nativeSkillSheetEnabled(), personal = skill.owner.kind === "profile", removable = personalLearningEnabled() && personal;
  const revision = checked || removable ? removalRevision(skill, profile) : "";
  return { ...learnedOf(skill, profile), name: skill.name, description: skill.description, source: skill.owner.kind === "repository" ? skill.owner.id : skill.owner.kind,
    ...removable ? { removalRevision: revision } : {}, ...checked ? { useRevision: useRevision(skill, revision) } : {},
    path: skill.owner.kind === "repository" ? `repositories/${skill.owner.id}/skills/${skill.name}/SKILL.md` : `skills/${skill.name}/SKILL.md`, services: skill.services,
    enabled: preferences.enabled(skill.name), lastUsedAt: preferences.lastUsed(skill.name), deletable: personal, builtIn: skill.owner.kind === "system" };
}
const revisionOf = (skill: SkillContent) => new Bun.CryptoHasher("sha256").update(serializeSkill(skill)).digest("hex").slice(0, 16);

async function replaceLocalSkillFile(local: string, name: string, text: string) {
  const directory = join(local, "skills", name);
  if ((await lstat(directory)).isSymbolicLink() || (await lstat(join(local, "skills"))).isSymbolicLink()) throw new HTTPError(400, "This skill can't be edited on this Host");
  const temporary = join(directory, `.SKILL.md.ox-${crypto.randomUUID()}`);
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, join(directory, "SKILL.md"));
  } finally { await rm(temporary, { force: true }); }
}

function importedSkill(bytes: Uint8Array): SkillContent {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return decodeSkillPackage(bytes);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new OxError("invalid", "Upload a SKILL.md text file or a .skill package.", "Choose a SKILL.md file or a .skill package exported by Ox."); }
  const invalid = () => new OxError("invalid", "SKILL.md needs frontmatter with a name and a description, then instructions.", "Start the file with ---, name: and description: lines, ---, and the instructions.");
  const normalized = text.replaceAll("\r\n", "\n");
  const closing = normalized.startsWith("---\n") ? normalized.indexOf("\n---\n", 3) : -1;
  const header = closing < 0 ? "" : normalized.slice(4, closing);
  const declared = /^name:\s*"?([^"\n]*?)"?\s*$/m.exec(header)?.[1]?.trim();
  if (!declared) throw invalid();
  const name = canonicalSkillName(declared);
  const parsed = parseSkill(`---\n${header.replace(/^name:.*$/m, `name: ${name}`)}${normalized.slice(closing)}`, name);
  if (!parsed) throw invalid();
  return draftSkill(parsed.name, parsed.description, parsed.instructions, parsed.services);
}

async function availablePath(profile: LinuxProfile, directory: string, name: string) {
  const extension = extname(name), stem = basename(name, extension);
  for (let index = 1; index < 1_000; index++) {
    const candidate = `${directory}/${index === 1 ? name : `${stem} (${index})${extension}`}`;
    if (!await profile.statFile(candidate).then(() => true, () => false)) return candidate;
  }
  throw new OxError("conflict", "Too many skill packages with this name", "Remove older packages from this conversation's folder.");
}

export const skillsModule: VMFactory = async (context: VMContext) => {
  const approvals = FunctionApprovals.for(context.paths.state);
  const preferences = await SkillPreferences.open(context.paths.state);
  const learning = personalLearningEnabled();
  const available = async (name: string) => {
    const skill = await resolveSkill(context, name);
    if ((skill.owner.kind !== "system" || skill.name === "import-memory") && preferences.enabled(skill.name)) return skill;
  };
  const used = (name: string) => {
    void preferences.markUsed(name).then(() => context.emit({ type: "skills" }), error => context.logs.warning("skills", `usage not saved name=${name}: ${error instanceof Error ? error.message : String(error)}`));
  };
  const saved = async (build: () => SkillContent) => {
    let skill: SkillContent;
    try {
      skill = build();
      const save = () => writeProfileSkill(context.profile(), skill);
      await (learning || nativeSkillSheetEnabled() ? context.profile().skillsLock(save) : save());
    } catch (error) {
      if (error instanceof OxError) throw new HTTPError(error.code === "conflict" ? 409 : 400, error.message);
      throw error;
    }
    await preferences.forget(skill.name);
    context.logs.info("skills", `create name=${skill.name} by=web`);
    await changed();
    return json(row({ ...skill, owner: { kind: "profile" } }, preferences, context.settings().profile.id), { status: 201 });
  };
  const changed = async (call?: FunctionCall) => {
    context.emit({ type: "skills" });
    if (call) await call.profile.refreshTurnState(call.conversationId).catch(error => context.logs.warning("skills", `turn state refresh failed: ${error instanceof Error ? error.message : String(error)}`));
  };
  const personal = async (call: FunctionCall) => {
    const { profile, conversationId: id } = call;
    const name = canonicalSkillName(String(call.args.name));
    if (call.page) throw new OxError("permission_denied", "Personal procedures must be managed in chat.");
    await profile.requirePersonalLearning(id, name);
    const creating = call.name === "ox.skill.create", deleting = call.name === "ox.skill.delete";
    const read = async () => {
      const skill = await resolveSkill(context, name).catch(error => {
        if (creating && error instanceof OxError && error.code === "not_found") return undefined;
        throw error;
      });
      if (skill && skill.owner.kind !== "profile") throw new OxError("permission_denied", "Only personal procedures can be changed here.");
      if (creating && skill) throw skillErrors.exists(name);
      if (skill && call.name !== "ox.skill.get" && revisionOf(skill) !== call.args.expectedRevision) {
        throw new OxError("conflict", "This procedure changed. Read the current version and ask before trying again.");
      }
      return skill;
    };
    const receipt = (skill: SkillContent) => ({ name, source: "profile", revision: revisionOf(skill), enabled: preferences.enabled(name) });
    const original = await read();
    if (call.name === "ox.skill.get" && original) return { ...receipt(original), description: original.description, instructions: original.instructions };
    const draft = deleting ? undefined : draftSkill(name, String(call.args.description), String(call.args.instructions), original?.services ?? [], original?.resources);
    if (draft && skillProblems({ title: name, description: draft.description, steps: draft.instructions }, []).length) {
      throw new OxError("invalid_argument", "Leave personal details and secrets out of skill instructions. Use placeholders.");
    }
    await approvals.require(call, { action: call.name, title: `${creating ? "Create" : deleting ? "Delete" : "Update"} personal skill /${name}`, once: true, detailLimit: 32_768 });
    const result = await profile.skillsLock(async () => {
      await profile.requirePersonalLearning(id, name);
      const path = `skills/${name}/SKILL.md`;
      const before = creating ? undefined : await profile.textSnapshot(path);
      const current = await read();
      if (deleting && JSON.stringify(current?.resources) !== JSON.stringify(original?.resources)) {
        throw new OxError("conflict", "This procedure's files changed before deletion. Review them before trying again.");
      }
      await approvals.guard(call);
      call.signal.throwIfAborted();
      if (!draft) {
        await profile.removeFile(`skills/${name}`);
        await preferences.forget(name);
        return { name, deleted: true };
      }
      const text = serializeSkill(draft);
      await profile.writePersonalProcedure(id, name, text, before?.text);
      if ((await profile.textSnapshot(path)).text !== text) throw new OxError("conflict", "The saved procedure could not be verified.");
      if (creating) await preferences.forget(name);
      return receipt(draft);
    });
    await changed(call);
    return result;
  };
  return {
    handlers: {
      ...learning ? { "ox.skill.get": personal, "ox.skill.update": personal } : {},
      "ox.skill.create": async call => {
        if (learning) return personal(call);
        const { name, description, instructions, services } = call.args as { name: string; description: string; instructions: string; services?: string[] };
        const skill = draftSkill(canonicalSkillName(name), description, instructions, services ?? []);
        await writeProfileSkill(call.profile, skill);
        context.logs.info("skills", `create name=${skill.name} services=${skill.services.length}`);
        await changed(call);
        return result(skill);
      },
      "ox.skill.copy": async call => {
        const { source, name } = call.args as { source: string; name: string };
        const original = await resolveSkill(context, source);
        if (learning) await call.profile.requirePersonalLearning(call.conversationId, original.name);
        const skill = draftSkill(canonicalSkillName(name), original.description, original.instructions, original.services, original.resources);
        const save = () => writeProfileSkill(call.profile, skill);
        await (learning ? call.profile.skillsLock(save) : save());
        context.logs.info("skills", `copy source=${original.name} name=${skill.name}`);
        await changed(call);
        return result(skill, source);
      },
      "ox.skill.delete": async call => {
        if (learning) return personal(call);
        const skill = await resolveSkill(context, String(call.args.name));
        if (skill.owner.kind === "system") throw skillErrors.reserved(skill.name);
        if (skill.owner.kind === "repository" && skill.owner.id !== "local") {
          throw new OxError("permission_denied", `/${skill.name} comes from the read-only repository ${skill.owner.name}.`, "Copy it with ox.skill.copy to customize it; installed repository skills cannot be deleted.");
        }
        await approvals.require(call, { action: "ox.skill.delete", title: "Delete a skill" });
        if (skill.owner.kind === "repository") await deleteLocalSkill(context, skill.name);
        else await call.profile.skillsLock(() => call.profile.removeFile(`skills/${skill.name}`));
        await preferences.forget(skill.name);
        context.logs.info("skills", `delete name=${skill.name} source=${skill.owner.kind}`);
        await changed(call);
        return { name: skill.name, path: `skills/${skill.name}/SKILL.md`, deleted: true };
      },
      "ox.skill.share": async call => {
        const skill = content(await resolveSkill(context, String(call.args.name)));
        const archive = encodeSkillPackage(skill);
        decodeSkillPackage(archive);
        await saveLocalSkill(context, skill);
        const path = await availablePath(call.profile, `conversations/${call.conversationId}`, `${skill.name}.skill`);
        await call.profile.writeFile(path, archive);
        await call.update({ path });
        context.logs.info("skills", `share name=${skill.name} bytes=${archive.length}`);
        await changed(call);
        return result(skill, "repository:local");
      },
      "ox.skill.run": async call => {
        const { name, script, args } = call.args as { name: string; script: string; args?: unknown };
        if (!script.endsWith(".js") || script.split("/").some(part => !scriptPart.test(part))) {
          throw new OxError("invalid_argument", "Invalid skill script path", "Pass a path relative to the skill's scripts/ folder that ends in .js.");
        }
        call.profile.useSkill(name, call.conversationId);
        const skill = await resolveSkill(context, name);
        if (!preferences.enabled(skill.name)) throw new OxError("permission_denied", `/${skill.name} is turned off in Settings.`, "Continue without this skill, or ask the user to turn it on in Settings, Skills.");
        const source = skill.resources[`scripts/${script}`];
        if (source === undefined) throw new OxError("not_found", `skills/${skill.name}/scripts/${script} does not exist`, "Read the skill instructions and list its scripts/ folder before retrying.");
        if (source.length > skillLimits.script) throw new OxError("invalid", "Skill script exceeds size limit", "Split the helper into smaller scripts.");
        const { value, logs } = await call.evaluate(source, args ?? null);
        used(skill.name);
        return value ?? (logs.length ? logs.join("\n") : null);
      },
    },
    disabledSkills: () => preferences.disabled(),
    setSkillEnabled: async (name, enabled) => {
      await preferences.setEnabled(name, enabled);
      context.emit({ type: "skills" });
    },
    forgetSkill: async name => { await preferences.forget(name); },
    skillUsed: used,
    reviewSkill: async name => (await available(name))?.instructions,
    invokeSkill: async name => {
      const skill = await available(name).catch(() => undefined);
      if (!skill) return undefined;
      used(skill.name);
      context.logs.info("skills", `invoke name=${skill.name} by=user`);
      return { name: skill.name, instructions: skill.instructions, services: skill.services };
    },
    skills: async () => (await repositorySkills(context)).map(skill => ({ name: skill.name,
      description: `${skill.description} Files: repositories/${skill.owner.kind === "repository" ? skill.owner.id : "local"}/skills/${skill.name}/` })),
    routes: {
      skills: async (request, _url, parts, owner) => {
        if (!parts.length && request.method === "GET") return json({ skills: (await skillCatalog(context)).map(skill => row(skill, preferences, context.settings().profile.id)),
          ...nativeSkillSheetEnabled() ? { checkedUse: true } : {} });
        if (!parts.length && request.method === "POST") {
          const body = await payload<{ name?: unknown; description?: unknown; instructions?: unknown }>(request);
          if (typeof body.name !== "string" || typeof body.description !== "string" || typeof body.instructions !== "string") throw new HTTPError(400, "Name, description and instructions are required");
          const { name, description, instructions } = body as { name: string; description: string; instructions: string };
          return saved(() => draftSkill(canonicalSkillName(name), description, instructions, []));
        }
        if (parts.length === 1 && parts[0] === "import" && request.method === "POST") {
          const bytes = await bodyBytes(request, packageLimits.archive, "The skill file is too large");
          if (!bytes.length) throw new HTTPError(400, "The file is empty");
          return saved(() => importedSkill(bytes));
        }
        if (parts.length === 2 && parts[1] === "use" && request.method === "PUT" && nativeSkillSheetEnabled()) {
          if (!owner || requestChannels.has(request) || !sameOrigin(request)) throw new HTTPError(403, "Use a direct paired workspace.");
          const name = parts[0]!, profile = context.profile(), epoch = context.contentEpoch?.(), id = context.settings().profile.id;
          const supplied = request.headers.get("x-openox-content-epoch");
          if ((supplied !== null || epoch) && supplied !== String(epoch)) throw new HTTPError(409, "The workspace changed. Review the skill again.");
          const body = await payload<{ expectedRevision?: unknown; enabled?: unknown }>(request, 1024);
          if (typeof body?.enabled !== "boolean" || typeof body.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedRevision)
            || Object.keys(body).length !== 2) throw new HTTPError(400, "Choose the skill you reviewed.");
          const { enabled, expectedRevision } = body;
          await profile.skillsLock(async () => {
            const skill = (await skillCatalog(context)).find(item => item.name === name);
            if (!skill || useRevision(skill, removalRevision(skill, id)) !== expectedRevision || !await context.ownerActive?.(owner)
              || request.signal.aborted || context.contentBlocked?.() || context.contentEpoch?.() !== epoch || context.profile() !== profile
              || context.settings().profile.id !== id || !nativeSkillSheetEnabled()) {
              throw new HTTPError(409, "This skill changed after you opened it. Open it again to see the latest version.");
            }
            await preferences.setEnabled(name, enabled);
          });
          context.logs.info("skills", `enabled name=${name} value=${enabled} checked=true`);
          context.emit({ type: "skills" });
          return json({ name, enabled, useRevision: expectedRevision });
        }
        if (parts.length === 2 && parts[1] === "enabled" && request.method === "PUT") {
          const name = parts[0]!;
          const body = await payload<{ enabled?: unknown }>(request);
          if (typeof body.enabled !== "boolean") throw new HTTPError(400, "enabled must be true or false");
          if (!(await skillCatalog(context)).some(skill => skill.name === name)) throw new HTTPError(404, "Skill not found");
          await preferences.setEnabled(name, body.enabled);
          context.logs.info("skills", `enabled name=${name} value=${body.enabled}`);
          context.emit({ type: "skills" });
          return json({ name, enabled: body.enabled });
        }
        if (parts.length === 1 && (request.method === "GET" || request.method === "PUT")) {
          const name = parts[0]!;
          const skill = await resolveSkill(context, name).catch(() => { throw new HTTPError(404, "Skill not found"); });
          const editable = skill.owner.kind === "profile" || (skill.owner.kind === "repository" && skill.owner.id === "local");
          const detail = (value: ResolvedSkill) => json({ ...row(value, preferences, context.settings().profile.id), instructions: value.instructions, editable, revision: revisionOf(value) });
          if (request.method === "GET") return detail(skill);
          if (!editable) throw new HTTPError(403, "This skill can't be edited on this Host");
          const body = await payload<{ description?: unknown; instructions?: unknown; revision?: unknown }>(request);
          const { description, instructions, revision } = body;
          if (typeof description !== "string" || typeof instructions !== "string" || (revision !== undefined && typeof revision !== "string")) {
            throw new HTTPError(400, "Description and instructions are required");
          }
          return await context.profile().skillsLock(async () => {
            const current = await resolveSkill(context, name).catch(() => { throw new HTTPError(404, "Skill not found"); });
            if (current.owner.kind !== skill.owner.kind) throw new HTTPError(409, "This skill changed after you opened it. Open it again to see the latest version.");
            if (revision !== undefined && revision !== revisionOf(current)) throw new HTTPError(409, "This skill changed after you opened it. Open it again to see the latest version.");
            let updated: SkillContent;
            try { updated = draftSkill(current.name, description, instructions, current.services, current.resources); }
            catch (error) { throw new HTTPError(400, error instanceof Error ? error.message : String(error)); }
            if (current.owner.kind === "profile") await context.profile().writeFile(`skills/${current.name}/SKILL.md`, serializeSkill(updated));
            else await replaceLocalSkillFile(context.paths.local, current.name, serializeSkill(updated));
            context.logs.info("skills", `edit name=${current.name} source=${current.owner.kind === "profile" ? "profile" : "local"} by=web`);
            await changed();
            return detail({ ...updated, owner: current.owner });
          });
        }
        const reviewed = parts.length === 2 && parts[1] === "personal" && personalLearningEnabled();
        if ((parts.length === 1 || reviewed) && request.method === "DELETE") {
          const name = parts[0]!, profile = context.profile();
          const epoch = context.contentEpoch?.();
          let expected: string | undefined;
          if (reviewed) {
            if (!owner || requestChannels.has(request) || !sameOrigin(request)) throw new HTTPError(403, "Use a direct paired workspace.");
            const supplied = request.headers.get("x-openox-content-epoch");
            if ((supplied !== null || epoch) && supplied !== String(epoch)) throw new HTTPError(409, "The workspace changed. Review the skill again.");
            const body = await payload<{ confirm?: unknown; expectedRevision?: unknown }>(request, 1024);
            if (body?.confirm !== true || typeof body.expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(body.expectedRevision) ||
              Object.keys(body).length !== 2) throw new HTTPError(400, "Confirm the personal skill you reviewed.");
            expected = body.expectedRevision;
          }
          await profile.skillsLock(async () => {
            if (!isLocalSkillName(name) || !await hasProfileSkill(profile, name)) throw new HTTPError(404, "Profile skill not found");
            if (expected !== undefined) {
              const skill = await resolveSkill(context, name);
              if (skill.owner.kind !== "profile" || expected !== removalRevision(skill, context.settings().profile.id) || !owner ||
                  !await context.ownerActive?.(owner) || request.signal.aborted || context.contentBlocked?.() || context.contentEpoch?.() !== epoch ||
                  context.profile() !== profile || !personalLearningEnabled()) throw new HTTPError(409, "This skill changed. Review it before deleting.");
            }
            await profile.removeFile(`skills/${name}`);
            await preferences.forget(name);
          });
          context.logs.info("skills", `delete name=${name} source=profile by=web`);
          await changed();
          return json({ deleted: true });
        }
        throw new HTTPError(404, "Not found");
      },
    },
  };
};
