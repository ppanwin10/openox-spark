import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, rename, rm, rmdir, unlink } from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { dirname, join } from "node:path";
import { FileError } from "@earendil-works/pi-durable/env";
import type { FileRecord } from "../../profile/file-record";
import type { CheckedFileTrash, FileMutation, FileObservation, ProfileFileBackend, ProfileFileRecord } from "../../profile/file-store";
import { fileRemovalLimits, largeFileRemovalLimits, type FileRemovalTarget } from "../../profile/file-removal";
import { artworkPath, validateArtwork } from "./artwork";
import { isAgentArtwork } from "./identity";
import { isSpaceArtwork } from "./library";

const stagedName = /^staging\/(\.stage-[0-9a-f-]{36})$/;
const maximumEntries = 20_000;
const fileLimit = 32 * 1024 * 1024;
export const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
type Observed = { kind: "missing" } | { kind: "directory" } | { kind: "other" } | { kind: "file"; size: number; sha256: string; revision: string; links: number };
const revision = (info: Awaited<ReturnType<typeof lstat>>) => [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
const retainedRevision = (value: string) => value.split(":").slice(0, 4).join(":");

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

export function storagePath(value: string) {
  if (!value || value.startsWith("/") || value.includes("\\") || value.includes("\0")
    || value.split("/").some(part => !part || part === "." || part === "..")) throw new FileError("invalid", "Invalid Profile storage path", value);
  return value;
}

async function guardPath(content: string, path: string) {
  let current = content;
  for (const part of storagePath(path).split("/")) {
    current = join(current, part);
    const info = await lstat(current).catch(error => { if (missing(error)) return undefined; throw error; });
    if (!info) return;
    if (info.isSymbolicLink()) throw new FileError("permission_denied", "Symbolic links in Profile storage are not followed", path);
  }
}

export async function diskPath(content: string, path: string) {
  await guardPath(content, path);
  return join(content, storagePath(path));
}

export async function readPageAsset(content: string, file: ProfileFileRecord) {
  const handle = await open(await diskPath(content, file.path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1) throw new FileError("permission_denied", "Expected an original page asset");
    const changed = () => new FileError("invalid", "The page asset changed while opening");
    if (before.size !== file.size || revision(before) !== file.stamp) throw changed();
    const bytes = Buffer.alloc(file.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) throw changed();
      offset += bytesRead;
    }
    if (digest(bytes) !== file.sha256 || revision(await handle.stat()) !== file.stamp) throw changed();
    return bytes;
  } finally { await handle.close(); }
}

async function readBytes(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return new Uint8Array(await handle.readFile()); }
  finally { await handle.close(); }
}

async function hashFile(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new FileError("permission_denied", "Expected an original regular file");
    const hasher = new Bun.CryptoHasher("sha256");
    const buffer = new Uint8Array(128 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hasher.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    const after = await handle.stat();
    if (size !== after.size || revision(before) !== revision(after)) throw new FileError("invalid", "File changed while verifying its original bytes");
    return { size, sha256: hasher.digest("hex"), revision: revision(after), links: after.nlink };
  } finally { await handle.close(); }
}

async function synchronize(path: string) {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}

export function diskProfileFiles(content: string, state: string, protectArtwork = false): ProfileFileBackend {
  const staging = join(state, "staging");
  const trash = join(state, "trash");
  const contentPath = (value: string) => join(content, storagePath(value));
  const stagedPath = (value: string) => {
    const match = stagedName.exec(value);
    if (!match) throw new FileError("invalid", "Invalid staged file", value);
    return join(staging, match[1]!);
  };
  const sourcePath = (value: string) => value.startsWith("staging/") ? stagedPath(value) : contentPath(value);
  const guard = (path: string) => guardPath(content, path);
  const observe = async (path: string): Promise<Observed> => {
    const info = await lstat(path).catch(error => { if (missing(error)) return undefined; throw error; });
    if (!info) return { kind: "missing" };
    if (info.isDirectory()) return { kind: "directory" };
    if (!info.isFile()) return { kind: "other" };
    return { kind: "file", ...await hashFile(path) };
  };
  const verified = async (record: FileRecord) => {
    if (!record.path.startsWith("staging/")) await guard(record.path);
    if (record.size > fileLimit) throw new FileError("invalid", "Files over 32 MiB cannot be opened through the Profile; download them instead", record.path);
    const bytes = await readBytes(sourcePath(record.path)).catch(error => {
      if (missing(error)) throw new FileError("not_found", "File is missing from Profile storage", record.path);
      throw error;
    });
    if (bytes.length !== record.size || digest(bytes) !== record.sha256) throw new FileError("invalid", "File changed outside OpenOx; open it again", record.path);
    return bytes;
  };
  const checkedStructure = (operation: CheckedFileTrash) => {
    if (!/^[a-f0-9-]{36}$/.test(operation.requestId) || !operation.files.length || operation.files.length > fileRemovalLimits.files
      || new Set(operation.files.map(file => file.path.toLowerCase())).size !== operation.files.length
      || operation.files.reduce((sum, file) => sum + file.size, 0) > largeFileRemovalLimits.selectedBytes) {
      throw new FileError("invalid", "Invalid checked file batch");
    }
    for (const file of operation.files) {
      storagePath(file.path);
      if (!Number.isSafeInteger(file.size) || file.size < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)
        || !/^[\d.:]+$/.test(file.revision) || file.revision.split(":").length !== 5) throw new FileError("invalid", "Invalid checked file source");
    }
  };
  const matches = (current: Observed, file: FileRemovalTarget, staged = false) => current.kind === "file"
    && current.size === file.size && current.sha256 === file.sha256 && current.links === 1
    && (staged ? retainedRevision(current.revision) === retainedRevision(file.revision) : current.revision === file.revision);
  const checkedTrash = async (operation: CheckedFileTrash) => {
    checkedStructure(operation);
    await guardPath(state, "trash");
    await mkdir(trash, { recursive: true, mode: 0o700 });
    const batch = join(trash, operation.requestId);
    await guardPath(state, `trash/${operation.requestId}`);
    await mkdir(batch, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; });
    await synchronize(trash); await synchronize(state);
    if (operation.rollback) {
      for (let index = operation.files.length - 1; index >= 0; index--) {
        const file = operation.files[index]!, staged = join(batch, String(index));
        const stagedInfo = await lstat(staged).catch(error => { if (missing(error)) return undefined; throw error; });
        if (!stagedInfo) continue;
        if (!stagedInfo.isFile()) throw new FileError("invalid", "Checked rollback retained an unexpected staging entry");
        await guard(file.path);
        const target = contentPath(file.path), current = await lstat(target).catch(error => { if (missing(error)) return undefined; throw error; });
        if (current && (current.dev !== stagedInfo.dev || current.ino !== stagedInfo.ino)) throw new FileError("invalid", "Checked rollback is waiting for an occupied original path; no occupant was replaced");
        if (!current) await link(staged, target);
        await synchronize(dirname(target));
        await unlink(staged);
        await synchronize(batch);
      }
      return;
    }
    const staged = new Set<number>();
    for (const [index, file] of operation.files.entries()) {
      await guard(file.path);
      const saved = await observe(join(batch, String(index)));
      if (saved.kind !== "missing") {
        if (!matches(saved, file, true)) return { conflict: true };
        staged.add(index);
      } else if (!matches(await observe(contentPath(file.path)), file)) return { conflict: true };
    }
    for (const [index, file] of operation.files.entries()) {
      if (staged.has(index)) continue;
      await guard(file.path);
      const target = contentPath(file.path), destination = join(batch, String(index));
      if (!matches(await observe(target), file)) return { conflict: true };
      await rename(target, destination);
      await synchronize(dirname(target)); await synchronize(batch);
      if (!matches(await observe(destination), file, true)) return { conflict: true };
    }
  };
  const applyOne = async (operation: FileMutation): Promise<boolean> => {
    if (operation.op === "trashChecked") throw new FileError("invalid", "Checked trash must be one whole batch");
    await guard(operation.path);
    const target = contentPath(operation.path);
    if (operation.op === "mkdir") {
      const current = await observe(target);
      if (current.kind === "directory") return true;
      if (current.kind !== "missing") return false;
      await mkdir(target, { recursive: true, mode: 0o700 });
      return true;
    }
    if (operation.op === "replace") {
      const current = await observe(target);
      if (current.kind === "file" && current.size === operation.size && current.sha256 === operation.sha256) {
        await rm(stagedPath(operation.source), { force: true });
        return true;
      }
      const previous = operation.previous;
      if (current.kind === "directory" || current.kind === "other") return false;
      if (previous === null ? current.kind !== "missing" : current.kind !== "file" || current.size !== previous.size || current.sha256 !== previous.sha256) return false;
      const staged = await observe(stagedPath(operation.source));
      if (staged.kind !== "file" || staged.sha256 !== operation.sha256) return false;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await rename(stagedPath(operation.source), target);
      return true;
    }
    if (operation.op === "move") {
      await guard(operation.source);
      const [destination, source] = await Promise.all([observe(target), observe(contentPath(operation.source))]);
      if (destination.kind === "file" && destination.sha256 === operation.sha256 && source.kind === "missing") return true;
      if (destination.kind !== "missing" || source.kind !== "file" || source.sha256 !== operation.sha256) return false;
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await rename(contentPath(operation.source), target);
      return true;
    }
    if (operation.op === "remove") {
      try {
        if (operation.directory) await rmdir(target);
        else {
          const info = await lstat(target);
          if (!info.isFile()) return false;
          await rm(target);
        }
      } catch (error) {
        if (missing(error)) return true;
        if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY") return false;
        throw error;
      }
      return true;
    }
    const current = await observe(target);
    if (current.kind === "missing") return true;
    if ((current.kind === "directory") !== operation.directory) return false;
    const destination = join(trash, `${Date.now()}-${crypto.randomUUID()}`, operation.path);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await rename(target, destination);
    return true;
  };
  const inventory = async (prefix: string, known: Map<string, { size: number; sha256: string; binary: boolean; stamp?: string }>) => {
    const files: FileObservation[] = [];
    const directories: string[] = [];
    let entries = 0;
    const file = async (path: string) => {
      const absolute = contentPath(path);
      const info = await lstat(absolute);
      const stamp = revision(info);
      const previous = known.get(path);
      if (previous?.stamp === stamp) {
        files.push({ path, size: previous.size, sha256: previous.sha256, binary: previous.binary, mtime: Math.floor(info.mtimeMs), stamp });
        return;
      }
      if (info.size > fileLimit) {
        const observed = await hashFile(absolute);
        files.push({ path, size: observed.size, sha256: observed.sha256, binary: true, mtime: Math.floor(info.mtimeMs), stamp: observed.revision });
        return;
      }
      const bytes = await readBytes(absolute);
      files.push({ path, size: bytes.length, sha256: digest(bytes), binary: !isUtf8(bytes), mtime: Math.floor(info.mtimeMs), stamp });
    };
    const visit = async (path: string) => {
      for (const entry of await readdir(path ? contentPath(path) : content, { withFileTypes: true })) {
        if (++entries > maximumEntries) throw new FileError("invalid", "Profile storage has too many entries");
        const child = path ? `${path}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) { directories.push(child); await visit(child); }
        else if (entry.isFile()) await file(child);
      }
    };
    if (!prefix) await visit("");
    else {
      await guard(prefix);
      const parts = prefix.split("/");
      for (let index = 1; index < parts.length; index++) {
        const ancestor = parts.slice(0, index).join("/");
        const info = await lstat(contentPath(ancestor)).catch(error => { if (missing(error)) return undefined; throw error; });
        if (!info?.isDirectory()) return { files, directories };
        directories.push(ancestor);
      }
      const info = await lstat(contentPath(prefix)).catch(error => { if (missing(error)) return undefined; throw error; });
      if (info?.isDirectory()) { directories.push(prefix); await visit(prefix); }
      else if (info?.isFile()) await file(prefix);
    }
    return { files, directories };
  };
  return {
    checkedRemoval: true,
    ...(protectArtwork ? { validateReplacement: async (tx, original, staged) => {
      if (!artworkPath.test(original.path) || !(await isSpaceArtwork(tx, original) || await isAgentArtwork(tx, original))) return;
      try { await validateArtwork(original.path, staged, verified); }
      catch (error) {
        // This staged replacement was rejected before a pending file operation exists.
        await unlink(stagedPath(staged.path));
        throw error;
      }
    } } : {}),
    async stage(bytes) {
      const name = `.stage-${crypto.randomUUID()}`;
      const handle = await open(join(staging, name), "wx", 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
      return { path: `staging/${name}`, size: bytes.length, sha256: digest(bytes) };
    },
    async stageStream(chunks, limit) {
      const name = `.stage-${crypto.randomUUID()}`, path = join(staging, name), hash = new Bun.CryptoHasher("sha256");
      const handle = await open(path, "wx", 0o600);
      let size = 0;
      try {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > limit) throw new FileError("invalid", "File exceeds size limit");
          hash.update(chunk);
          for (let offset = 0; offset < chunk.length;) offset += (await handle.write(chunk, offset)).bytesWritten;
        }
        await handle.sync();
      } catch (error) {
        await handle.close().catch(() => {});
        await rm(path, { force: true });
        throw error;
      }
      await handle.close();
      return { path: `staging/${name}`, size, sha256: hash.digest("hex") };
    },
    async discard(staged) { await rm(stagedPath(staged.path), { force: true }); },
    async validate(operations) {
      const checked = operations.filter((operation): operation is CheckedFileTrash => operation.op === "trashChecked");
      if (checked.length) {
        if (operations.length !== 1) throw new FileError("invalid", "Checked trash cannot mix mutation kinds");
        checkedStructure(checked[0]!);
        const destination = await lstat(state);
        for (const file of checked[0]!.files) {
          await guard(file.path);
          const current = await lstat(contentPath(file.path)).catch(error => { if (missing(error)) return undefined; throw error; });
          if (current && current.dev !== destination.dev) throw new FileError("not_supported", "Checked trash requires the original Profile volume");
        }
        return;
      }
      for (const operation of operations) {
        storagePath(operation.path);
        if (operation.op === "replace" && (await observe(stagedPath(operation.source))).kind !== "file") throw new FileError("invalid", "Staged file is missing", operation.path);
        if (operation.op === "move") storagePath(operation.source);
      }
    },
    async apply(operations) {
      if (operations.some(operation => operation.op === "trashChecked")) {
        if (operations.length !== 1 || operations[0]?.op !== "trashChecked") throw new FileError("invalid", "Checked trash cannot mix mutation kinds");
        return checkedTrash(operations[0]);
      }
      for (const operation of operations) if (!await applyOne(operation)) return { conflict: true };
    },
    async snapshot(known, prefix = "") {
      return inventory(prefix, new Map(known.map(file => [file.path, file])));
    },
    read: verified,
    async readRange(record, offset, length) {
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > record.size) throw new FileError("invalid", "Invalid file range", record.path);
      return (await verified(record)).slice(offset, offset + length).toBase64();
    },
    async identifier() { return crypto.randomUUID(); },
    async inventory() { return []; },
    async verify(record) { await verified(record); },
    async sweep() {
      for (const name of await readdir(staging)) await rm(join(staging, name), { force: true, recursive: true });
    },
    async close() {},
  };
}
