import * as fs from "./fs-core";
import { constants } from "./fs-core";
const later = <T>(work: () => T) => new Promise<T>((resolve, reject) => { try { resolve(work()); } catch (error) { reject(error); } });
export const readFile = (path: unknown, options?: unknown) => later(() => fs.readFileSync(path, options));
export const writeFile = (path: unknown, data: unknown, options?: unknown) => later(() => fs.writeFileSync(path, data, options));
export const appendFile = (path: unknown, data: unknown, options?: unknown) => later(() => fs.appendFileSync(path, data, options));
export const stat = (path: unknown) => later(() => fs.statSync(path)!);
export const lstat = (path: unknown) => later(() => fs.lstatSync(path)!);
export const readdir = (path: unknown, options?: never) => later(() => fs.readdirSync(path, options));
export const mkdir = (path: unknown, options?: never) => later(() => fs.mkdirSync(path, options));
export const rm = (path: unknown, options?: never) => later(() => fs.rmSync(path, options));
export const unlink = (path: unknown) => later(() => fs.unlinkSync(path));
export const rmdir = (path: unknown) => later(() => fs.rmdirSync(path));
export const rename = (from: unknown, to: unknown) => later(() => fs.renameSync(from, to));
export const realpath = (path: unknown) => later(() => fs.realpathSync(path));
export const readlink = (path: unknown) => later(() => fs.readlinkSync(path));
export const link = (from: unknown, to: unknown) => later(() => fs.linkSync(from, to));
export const cp = (from: unknown, to: unknown, options?: { recursive?: boolean }) => later(() => fs.copySync(from, to, !!options?.recursive));
export const copyFile = (from: unknown, to: unknown) => later(() => fs.copySync(from, to, false));
export const chmod = (path: unknown, mode: number) => later(() => fs.chmodSync(path, mode));
export const mkdtemp = (prefix: unknown) => later(() => fs.mkdtempSync(prefix));
export const access = (path: unknown) => later(() => fs.accessSync(path));
/** Only asked where the Host looks after a computer (decision 0299). */
export const statfs = (_path: unknown) => later<{ bavail: number; blocks: number; bsize: number }>(() => { throw Object.assign(new Error("statfs isn't available on iPhone"), { code: "ENOTSUP" }); });
export async function open(path: unknown, flags: string | number = "r", mode?: number) {
  const target = String(path), numeric = typeof flags === "number" ? flags : 0;
  const create = flags === "w" || flags === "wx" || flags === "a" || flags === "w+" || (numeric & constants.O_CREAT) !== 0;
  const exclusive = flags === "wx" || (numeric & constants.O_EXCL) !== 0;
  const exists = fs.existsSync(target);
  if (exclusive && exists) fs.call("write", { path: target, data: "", exclusive: true });
  if (!exists && !create) fs.statSync(target);
  if (create && (!exists || flags === "w" || flags === "w+")) fs.writeFileSync(target, new Uint8Array(0), { mode });
  let cache: Uint8Array | undefined, position = 0, pending: Uint8Array[] = [];
  const data = () => cache ??= new Uint8Array(fs.readFileSync(target) as Buffer);
  return {
    fd: 3,
    async stat() { return fs.statSync(target)!; },
    async readFile(options?: unknown) { const bytes = data(); const encoding = typeof options === "string" ? options : (options as { encoding?: string } | undefined)?.encoding; return encoding ? Buffer.from(bytes).toString(encoding as BufferEncoding) : Buffer.from(bytes); },
    async read(buffer: Uint8Array, offset = 0, length = buffer.length - offset, at: number | null = null) {
      const bytes = data(), start = at ?? position, slice = bytes.subarray(start, Math.min(bytes.length, start + length));
      buffer.set(slice, offset); if (at === null) position = start + slice.length;
      return { bytesRead: slice.length, buffer };
    },
    async writeFile(content: unknown) { pending = [typeof content === "string" ? new TextEncoder().encode(content) : content as Uint8Array]; fs.writeFileSync(target, pending[0]); cache = undefined; },
    async write(content: Uint8Array | string) { const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content; fs.appendFileSync(target, bytes); cache = undefined; return { bytesWritten: bytes.length }; },
    async sync() {}, async datasync() {}, async truncate() { fs.writeFileSync(target, new Uint8Array(0)); cache = undefined; },
    async close() { cache = undefined; },
  };
}
export { constants };
export default { readFile, writeFile, appendFile, stat, lstat, readdir, mkdir, rm, unlink, rmdir, rename, realpath, readlink, link, cp, copyFile, chmod, mkdtemp, access, statfs, open, constants };
