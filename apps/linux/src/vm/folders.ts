import { constants, cp, lstat, mkdir, open, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { FileError, folderRequestAction, OxError, type FileBackend, type FileInfo, type FunctionCall } from "@openox/agent/linux";
import { HTTPError, json, payload } from "../http";
import { chatFolderAccessEnabled, folderAccessEnabled, codingWorkEnabled, codingAskEnabled, codeCaptureEnabled, reviewCardEnabled } from "../config";
import { Approvals } from "./approvals";
import { codingModule } from "./coding";
import { codeCaptureGuidance, codingAskGuidance } from "./coding-guidance";
import type { VMContext, VMFactory } from "./context";

/** Folders on this computer the owner shared with the agent (OPENOX_FOLDER_ACCESS), mounted at mounts/<id>/. */
export type FolderGrant = { id: string; name: string; path: string; access: "readOnly" | "readWrite"; addedAt: string };

const fileLimit = 32 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const denied = (error: unknown) => ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException)?.code ?? "");
const hidden = (name: string) => name.startsWith(".") || name === "Icon\r";
const slug = (name: string) => name.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "folder";

export function folderBackend(grants: () => FolderGrant[]): FileBackend {
  const locate = (path: string, mutation = false) => {
    const parts = path.split("/").filter(Boolean);
    if (parts.some(part => part === "." || part === ".." || part.includes("\0"))) throw new FileError("invalid", "Invalid folder path", path);
    // Hidden files (.git, .env, .vscode…) stay out of reach, as in listings: writing them could run code on the owner's computer.
    if (parts.slice(1).some(hidden)) throw new FileError("permission_denied", "Hidden files in shared folders are not available to the agent", path);
    const [id, ...rest] = parts;
    if (!id) return { grant: undefined, directory: "", rest };
    const grant = grants().find(item => item.id === id);
    if (!grant) throw new FileError("not_found", "This folder isn't shared with the agent", path);
    if (mutation && grant.access !== "readWrite") throw new FileError("permission_denied", `${grant.name} is shared read-only; ask the user to allow editing in Settings, Folders, or save the result elsewhere`, path);
    return { grant, directory: join(grant.path, ...rest), rest };
  };
  const guard = async (root: string, rest: string[], path: string) => {
    // The share is the folder it was when it was shared: a command may have swapped it, or a folder above it, for a link that leads somewhere else.
    if (await realpath(root).catch(() => undefined) !== root) throw new FileError("permission_denied", "This folder has moved or changed since it was shared; ask the user to share it again", path);
    let current = root;
    for (const part of rest) {
      current = join(current, part);
      const info = await lstat(current).catch(error => { if (missing(error)) return undefined; throw error; });
      if (!info) return;
      if (info.isSymbolicLink()) throw new FileError("permission_denied", "Symbolic links in shared folders are not followed", path);
    }
  };
  const info = async (path: string): Promise<FileInfo> => {
    const target = locate(path), name = path.split("/").filter(Boolean).at(-1) ?? "";
    if (!target.grant) return { name, path, kind: "directory", size: 0, mtimeMs: 0 };
    await guard(target.grant.path, target.rest, path);
    const stat = await lstat(target.directory).catch(error => { if (missing(error)) throw new FileError("not_found", "File not found", path); throw error; });
    if (stat.isSymbolicLink()) throw new FileError("permission_denied", "Symbolic links in shared folders are not followed", path);
    return { name, path, kind: stat.isDirectory() ? "directory" : "file", size: stat.isDirectory() ? 0 : stat.size, mtimeMs: Math.floor(stat.mtimeMs) };
  };
  const read = async (path: string): Promise<string | Uint8Array> => {
    const target = locate(path), stat = await info(path);
    if (stat.kind !== "file") throw new FileError("is_directory", "Expected a file", path);
    if (stat.size > fileLimit) throw new FileError("not_supported", "File is larger than 32 MiB", path);
    const bytes = new Uint8Array(await readFile(target.directory));
    try { return decoder.decode(bytes); } catch { return bytes; }
  };
  const fresh = async (path: string) => {
    const target = locate(path, true);
    if (!target.rest.length) throw new FileError("permission_denied", "A shared folder itself can't be replaced", path);
    await guard(target.grant!.path, target.rest, path);
    return target;
  };
  const noRemove = (path: string) => { throw new FileError("permission_denied", "Files in folders shared from this computer can't be deleted or moved by the agent; ask the user to do it in Finder", path); };
  return {
    id: "ox-folders",
    assertWritable: path => { locate(path, true); },
    info,
    list: async path => {
      const target = locate(path);
      if (!target.grant) return grants().map(grant => ({ name: grant.id, path: path ? `${path}/${grant.id}` : grant.id, kind: "directory" as const, size: 0, mtimeMs: 0 }));
      if ((await info(path)).kind !== "directory") throw new FileError("not_directory", "Not a directory", path);
      const entries = await readdir(target.directory, { withFileTypes: true });
      const visible = entries.filter(entry => !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()) && !hidden(entry.name) && !entry.name.startsWith(".ox-"));
      return Promise.all(visible.sort((a, b) => a.name.localeCompare(b.name)).map(entry => info(`${path}/${entry.name}`)));
    },
    read,
    write: async (path, content, _context, expected) => {
      const target = await fresh(path);
      if (expected !== undefined) {
        const current = await read(path).catch(() => undefined);
        if (current !== expected) throw new FileError("invalid", "File changed after reading; read again before editing", path);
      }
      const existing = await lstat(target.directory).catch(() => undefined);
      if (existing?.isDirectory()) throw new FileError("is_directory", "A directory exists at this path", path);
      await mkdir(dirname(target.directory), { recursive: true });
      const temporary = `${target.directory}.ox-${crypto.randomUUID()}`;
      await writeFile(temporary, content);
      await rename(temporary, target.directory);
    },
    createDirectory: async (path, _context, recursive) => {
      const target = await fresh(path);
      const existing = await lstat(target.directory).catch(() => undefined);
      if (existing) { if (existing.isDirectory() && recursive) return; throw new FileError("invalid", "Path already exists", path); }
      await mkdir(target.directory, { recursive: !!recursive });
    },
    copy: async (from, to) => {
      const source = locate(from), target = await fresh(to);
      await guard(source.grant!.path, source.rest, from); await info(from);
      if (await lstat(target.directory).catch(() => undefined)) throw new FileError("invalid", "Destination already exists", to);
      await mkdir(dirname(target.directory), { recursive: true });
      await cp(source.directory, target.directory, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    },
    remove: async path => noRemove(path),
    removeDirectory: async path => noRemove(path),
    move: async from => noRemove(from),
  };
}

function folderRequests(context: VMContext, allowed: (path: string) => Promise<string>, shared: () => FolderGrant[]) {
  const approvals = Approvals.for(context.paths.state);
  const access = new WeakMap<object, { grant: FolderGrant; check(call: FunctionCall): Promise<void> } | null>();
  const refused = () => new OxError("permission_denied", "This folder request is unavailable or no longer current. Nothing was shared.",
    "Stop this operation. Do not use another path or the computer controls to bypass it.");
  const scope = (call: FunctionCall) => chatFolderAccessEnabled() && !context.contentBlocked?.() && call.profile === context.profile()
    && !context.relayOrigin?.(call.conversationId) ? approvals.personalScope(call) : undefined;
  const request = async (call: FunctionCall) => {
    const task = scope(call), epoch = context.contentEpoch?.(), display = call.args.path;
    if (!task || epoch === undefined || typeof display !== "string" || !display.startsWith("~/") ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/u.test(display) || display.slice(2).split("/").some(part => !part.trim() || part !== part.trim() || hidden(part))) throw refused();
    const chat = await call.profile.summary(call.conversationId);
    if (chat.temporary || chat.background || chat.archived) throw refused();
    await approvals.current();
    if (approvals.policy(folderRequestAction, "ask") === "block" || scope(call) !== task) throw refused();
    const path = await allowed(display);
    const saved = shared().find(grant => path === grant.path || path.startsWith(grant.path + sep));
    if (saved) return { scope: "shared", mount: join("/mounts", saved.id, relative(saved.path, path)) };
    if (access.has(task)) {
      const prior = access.get(task);
      if (!prior || prior.grant.path !== path) throw refused();
      await prior.check(call);
      return { scope: "request", mount: "/mounts/" + prior.grant.id };
    }
    access.set(task, null);
    const original = await lstat(path, { bigint: true });
    const sameFolder = (info: typeof original) => info.isDirectory() && original.dev === info.dev && original.ino === info.ino;
    if (!original.isDirectory() || scope(call) !== task) throw refused();
    await approvals.require(call, folderRequestAction, "ask", { once: true, grants: true,
      body: `${display}\nOnly this request can read files here and in subfolders. File contents may be sent to the selected model. No editing, commands or ongoing access.` });
    const owner = approvals.approvedBy(call);
    const check = async (reader: FunctionCall) => {
      await approvals.guard(call);
      if (!owner || scope(reader) !== task || context.contentEpoch?.() !== epoch || !await context.ownerActive?.(owner)) throw refused();
      const now = await lstat(await allowed(display), { bigint: true });
      if (!sameFolder(now) || scope(reader) !== task) throw refused();
    };
    await check(call);
    await call.untimed(async () => {
      const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch(error => {
        if (denied(error)) throw new OxError("permission_denied", "The computer still denies access to this folder. No read was granted.",
          "Report the actual refusal. Do not operate a protected system prompt or claim the folder was opened.");
        throw error;
      });
      try { if (!sameFolder(await directory.stat({ bigint: true }))) throw refused(); }
      finally { await directory.close(); }
    });
    await check(call);
    const grant: FolderGrant = { path, access: "readOnly", name: basename(path), id: `request-${crypto.randomUUID()}`, addedAt: new Date().toISOString() };
    access.set(task, { grant, check });
    return { scope: "request", mount: "/mounts/" + grant.id };
  };
  const files = (call: FunctionCall): FileBackend | undefined => {
    const task = scope(call), active = task && access.get(task);
    if (!active) return;
    const source = folderBackend(() => [...shared(), active.grant]);
    const read = async <T>(work: () => Promise<T>) => {
      await active.check(call);
      const result = await work();
      await active.check(call);
      return result;
    };
    return { id: active.grant.id, info: (path, ctx) => read(() => source.info(path, ctx)),
      list: (path, ctx) => read(() => source.list(path, ctx)), read: (path, ctx) => read(() => source.read(path, ctx)) };
  };
  const beforeFunction = async (call: FunctionCall) => {
    if (call.name !== "ox.settings.open") return;
    const { section, manageSavedFolders } = call.args;
    if (section !== "folders") {
      if (manageSavedFolders !== undefined) throw new OxError("invalid_argument", "Only Folders can manage saved shares.");
      return;
    }
    const task = scope(call);
    if (!task || access.get(task) === null) throw refused();
    if (manageSavedFolders !== true) throw new OxError("invalid_argument", "Folders settings only manage saved shares. No link was sent.",
      "Continue here. For a needed folder use ox.settings.requestFolder and read under the returned mount. For an existing Space update check ox.space.list instead. Use manageSavedFolders only for an explicit management request.");
  };
  return { request, files, beforeFunction };
}

export const foldersModule: VMFactory = async (context: VMContext) => {
  if (!folderAccessEnabled()) return {};
  const store = join(context.paths.state, "folders.json"), home = await realpath(process.env.HOME || homedir());
  let grants: FolderGrant[] = await readFile(store, "utf8").then(text => JSON.parse(text) as FolderGrant[], () => []);
  const save = async () => { const temporary = `${store}.${crypto.randomUUID()}`; await writeFile(temporary, JSON.stringify(grants, null, 2), { mode: 0o600 }); await rename(temporary, store); coding?.sharesChanged?.(); context.emit({ type: "settings" }); };
  const privateRoots = await Promise.all([context.paths.data, context.paths.root].flatMap(path => path ? [realpath(path)] : []));
  const shareable = (path: string) => path !== home && !privateRoots.some(root => root === path || root.startsWith(path + sep));
  // Decision 0096 (OPENOX_CODING_WORK): the agent may run commands in a folder shared with editing; `commands` in the list says which.
  const coding = codingWorkEnabled() ? codingModule(context, () => grants, home, context.commands) : undefined;
  // Only folders inside the owner's home folder, never the Host's own data, Library or hidden folders.
  const allowed = async (requested: string, browse = false) => {
    const expanded = requested === "~" ? home : requested.startsWith("~/") ? join(home, requested.slice(2)) : resolve(requested);
    const inside = relative(home, expanded);
    if (inside.startsWith("..") || resolve(home, inside) !== expanded) throw new HTTPError(403, "Only folders inside your home folder can be shared");
    if (privateRoots.some(root => expanded === root || expanded.startsWith(root + sep)) || !browse && !shareable(expanded))
      throw new HTTPError(403, "Choose a subfolder that does not contain this Host's data.");
    if (inside.split(sep).some(hidden) || inside.split(sep)[0]?.toLowerCase() === "library") throw new HTTPError(403, "Hidden and Library folders can't be shared");
    const real = await realpath(expanded).catch(error => {
      if (missing(error)) throw new HTTPError(404, "That folder doesn't exist on this computer");
      if (denied(error)) throw new HTTPError(403, "The computer denied access to this folder.");
      throw error;
    });
    if (real !== expanded) throw new HTTPError(403, "Choose the original folder, not a link.");
    if (!(await lstat(real)).isDirectory()) throw new HTTPError(400, "Choose a folder, not a file");
    return real;
  };
  const temporary = chatFolderAccessEnabled() ? folderRequests(context, allowed, () => grants) : undefined;
  const view = (grant: FolderGrant) => ({ ...grant, display: grant.path === home ? "~" : `~/${relative(home, grant.path)}`, mount: `mounts/${grant.id}`, ...coding ? { commands: grant.access === "readWrite" } : {} });
  return {
    handlers: { ...coding?.handlers, ...temporary ? { [folderRequestAction]: temporary.request } : {} },
    requestFolders: temporary?.files,
    beforeFunction: temporary?.beforeFunction,
    ...coding ? { close: coding.close, content: coding.content, ...coding.changes ? { changes: coding.changes } : {}, ...coding.captures ? { captures: coding.captures } : {},
      ...coding.chatApprovals ? { chatApprovals: coding.chatApprovals, conversationStopped: coding.conversationStopped, conversationRemoved: coding.conversationRemoved } : {} } : {},
    mounts: [{ path: "mounts", access: "readWrite", source: { kind: "backend", backend: folderBackend(() => grants) } }],
    limitations: ["Folders the user shared from this computer are under mounts/<name>/ (list mounts/ to see them); some are read-only. Files there can't be deleted or moved by the agent. "
      + (temporary ? "Do the work on this computer with the available tools, not a checklist for the person. Check existing access and the actual task first. For a needed, known folder use ox.settings.requestFolder, not ox.settings.open. Ask only for a missing target. The Host asks in chat; after approval continue with the returned mount in this request, then verify the result. A message is not a grant. Never operate your own approval UI or invent a macOS picker. Stop on refusal. A mount is not a Space entry and cannot create automatic updates. For an existing Space, check its original publication and any reported failure before asking for folder access. Never promise synchronization from a share, registration or link."
        : "Ask the user to share a folder in Settings, Folders when they mention files you can't find."),
      // Decision 0113 (§3 and §4): with OPENOX_CODING_ASK on, when to ask and what a person can rely on; (§5) with OPENOX_CODE_CAPTURE on, how to take a picture of a page.
      ...codingAskEnabled() ? codingAskGuidance : [], ...codeCaptureEnabled() ? codeCaptureGuidance(reviewCardEnabled()) : []],
    routes: {
      folders: async (request, url, parts) => {
        if (!parts.length && request.method === "GET") return json({ folders: grants.map(view), home: "~", ...coding ? { commands: true } : {} });
        if (parts[0] === "browse" && request.method === "GET") {
          const directory = await allowed(url.searchParams.get("path") || "~", true);
          const entries = await readdir(directory, { withFileTypes: true });
          const folders = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !hidden(entry.name) &&
            !(directory === home && entry.name.toLowerCase() === "library") && !privateRoots.includes(join(directory, entry.name)))
            .map(entry => entry.name).sort((a, b) => a.localeCompare(b));
          const shown = (path: string) => path === home ? "~" : `~/${relative(home, path)}`;
          return json({ path: shown(directory), parent: directory === home ? null : shown(dirname(directory)), shareable: shareable(directory),
            folders: folders.map(name => ({ name, path: shown(join(directory, name)) })) });
        }
        if (!parts.length && request.method === "POST") {
          const body = await payload<{ path?: unknown; access?: unknown }>(request);
          if (typeof body.path !== "string" || (body.access !== "readOnly" && body.access !== "readWrite")) throw new HTTPError(400, "Send a folder path and access readOnly or readWrite");
          const path = await allowed(body.path);
          const existing = grants.find(grant => grant.path === path);
          if (existing) { existing.access = body.access; await save(); return json(view(existing)); }
          if (grants.length >= 20) throw new HTTPError(409, "Up to 20 folders can be shared");
          let id = slug(basename(path)), n = 2;
          while (grants.some(grant => grant.id === id)) id = `${slug(basename(path))}-${n++}`;
          const grant: FolderGrant = { id, name: basename(path) || "Home", path, access: body.access, addedAt: new Date().toISOString() };
          grants = [...grants, grant]; await save();
          context.logs.info("folders", `share id=${id} access=${grant.access}`);
          return json(view(grant), { status: 201 });
        }
        if (parts.length === 1 && request.method === "DELETE") {
          if (!grants.some(grant => grant.id === parts[0])) throw new HTTPError(404, "This folder isn't shared");
          grants = grants.filter(grant => grant.id !== parts[0]); await save();
          context.logs.info("folders", `unshare id=${parts[0]}`);
          return json({ removed: true });
        }
        throw new HTTPError(405, "Method not allowed");
      },
    },
  };
};
