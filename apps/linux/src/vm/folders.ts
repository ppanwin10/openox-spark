import { cp, lstat, mkdir, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { FileError, type FileBackend, type FileInfo } from "@openox/agent/linux";
import { HTTPError, json, payload } from "../http";
import { folderAccessEnabled, codingWorkEnabled, codingAskEnabled, codeCaptureEnabled, reviewCardEnabled } from "../config";
import { codingModule } from "./coding";
import { codeCaptureGuidance, codingAskGuidance } from "./coding-guidance";
import type { VMContext, VMFactory } from "./context";

/** Folders on this computer the owner shared with the agent (OPENOX_FOLDER_ACCESS), mounted at mounts/<id>/. */
export type FolderGrant = { id: string; name: string; path: string; access: "readOnly" | "readWrite"; addedAt: string };

const fileLimit = 32 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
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

export const foldersModule: VMFactory = async (context: VMContext) => {
  if (!folderAccessEnabled()) return {};
  const store = join(context.paths.state, "folders.json"), home = await realpath(process.env.HOME || homedir());
  let grants: FolderGrant[] = await readFile(store, "utf8").then(text => JSON.parse(text) as FolderGrant[], () => []);
  const save = async () => { const temporary = `${store}.${crypto.randomUUID()}`; await writeFile(temporary, JSON.stringify(grants, null, 2), { mode: 0o600 }); await rename(temporary, store); coding?.sharesChanged?.(); context.emit({ type: "settings" }); };
  const hostRoot = await realpath(context.paths.root).catch(() => context.paths.root);
  // Decision 0096 (OPENOX_CODING_WORK): the agent may run commands in a folder shared with editing; `commands` in the list says which.
  const coding = codingWorkEnabled() ? codingModule(context, () => grants, home, context.commands) : undefined;
  // Only folders inside the owner's home folder, never the Host's own data, Library or hidden folders.
  const allowed = async (requested: string) => {
    const expanded = requested === "~" ? home : requested.startsWith("~/") ? join(home, requested.slice(2)) : resolve(requested);
    const real = await realpath(expanded).catch(() => { throw new HTTPError(404, "That folder doesn't exist on this computer"); });
    if (!(await lstat(real)).isDirectory()) throw new HTTPError(400, "Choose a folder, not a file");
    const inside = relative(home, real);
    if (inside.startsWith("..") || resolve(home, inside) !== real) throw new HTTPError(403, "Only folders inside your home folder can be shared");
    if (real === hostRoot || real.startsWith(hostRoot + sep) || hostRoot.startsWith(real + sep)) throw new HTTPError(403, "The Host's own data folder can't be shared");
    if (inside.split(sep).some(part => hidden(part)) || inside.split(sep)[0] === "Library") throw new HTTPError(403, "Hidden and Library folders can't be shared");
    return real;
  };
  const view = (grant: FolderGrant) => ({ ...grant, display: grant.path === home ? "~" : `~/${relative(home, grant.path)}`, mount: `mounts/${grant.id}`, ...coding ? { commands: grant.access === "readWrite" } : {} });
  return {
    ...coding ? { handlers: coding.handlers, close: coding.close, content: coding.content, ...coding.changes ? { changes: coding.changes } : {}, ...coding.captures ? { captures: coding.captures } : {},
      ...coding.chatApprovals ? { chatApprovals: coding.chatApprovals, conversationStopped: coding.conversationStopped, conversationRemoved: coding.conversationRemoved } : {} } : {},
    mounts: [{ path: "mounts", access: "readWrite", source: { kind: "backend", backend: folderBackend(() => grants) } }],
    limitations: ["Folders the user shared from this computer are under mounts/<name>/ (list mounts/ to see them); some are read-only. Files there can't be deleted or moved by the agent. Ask the user to share a folder in Settings, Folders when they mention files you can't find.",
      // Decision 0113 (§3 and §4): with OPENOX_CODING_ASK on, when to ask and what a person can rely on; (§5) with OPENOX_CODE_CAPTURE on, how to take a picture of a page.
      ...codingAskEnabled() ? codingAskGuidance : [], ...codeCaptureEnabled() ? codeCaptureGuidance(reviewCardEnabled()) : []],
    routes: {
      folders: async (request, url, parts) => {
        if (!parts.length && request.method === "GET") return json({ folders: grants.map(view), home: "~", ...coding ? { commands: true } : {} });
        if (parts[0] === "browse" && request.method === "GET") {
          const directory = await allowed(url.searchParams.get("path") || "~");
          const entries = await readdir(directory, { withFileTypes: true });
          const folders = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !hidden(entry.name) && !(directory === home && entry.name === "Library"))
            .map(entry => entry.name).sort((a, b) => a.localeCompare(b));
          const shown = (path: string) => path === home ? "~" : `~/${relative(home, path)}`;
          return json({ path: shown(directory), parent: directory === home ? null : shown(dirname(directory)), folders: folders.map(name => ({ name, path: shown(join(directory, name)) })) });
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
