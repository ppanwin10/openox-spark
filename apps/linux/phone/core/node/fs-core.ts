// Files through one synchronous native call. Errors carry Node's codes (ENOENT, EEXIST, ENOTDIR, ENOTEMPTY, EISDIR).
import { native, b64 } from "../native";
export type StatJSON = { kind: "file" | "directory" | "symlink" | "other"; size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number; mode: number; ino: number; dev: number; nlink: number };
export function call<T>(op: string, args: Record<string, unknown>): T {
  const reply = JSON.parse(native.fs(op, JSON.stringify(args))) as { value?: T; error?: { code: string; message: string } };
  if (reply.error) { const error = new Error(`${reply.error.code}: ${reply.error.message}, ${op} '${String(args.path ?? args.from ?? "")}'`) as Error & { code: string; errno: number; syscall: string; path?: string }; error.code = reply.error.code; error.errno = -1; error.syscall = op; error.path = String(args.path ?? args.from ?? ""); throw error; }
  return reply.value as T;
}
export class Stats {
  private readonly json: StatJSON;
  constructor(json: StatJSON) { this.json = json; }
  get size() { return this.json.size; } get mode() { return this.json.mode; } get ino() { return this.json.ino; } get dev() { return this.json.dev; } get nlink() { return this.json.nlink; } get uid() { return 501; } get gid() { return 20; }
  get mtimeMs() { return this.json.mtimeMs; } get ctimeMs() { return this.json.ctimeMs; } get birthtimeMs() { return this.json.birthtimeMs; } get atimeMs() { return this.json.mtimeMs; }
  get mtime() { return new Date(this.json.mtimeMs); } get ctime() { return new Date(this.json.ctimeMs); } get birthtime() { return new Date(this.json.birthtimeMs); } get atime() { return new Date(this.json.mtimeMs); }
  isFile() { return this.json.kind === "file"; } isDirectory() { return this.json.kind === "directory"; } isSymbolicLink() { return this.json.kind === "symlink"; }
  isFIFO() { return false; } isSocket() { return false; } isBlockDevice() { return false; } isCharacterDevice() { return false; }
}
export class Dirent {
  readonly name: string;
  private readonly kind: string;
  readonly parentPath: string;
  constructor(name: string, kind: string, parentPath: string) { this.name = name; this.kind = kind; this.parentPath = parentPath; }
  get path() { return this.parentPath; }
  isFile() { return this.kind === "file"; } isDirectory() { return this.kind === "directory"; } isSymbolicLink() { return this.kind === "symlink"; }
  isFIFO() { return false; } isSocket() { return false; } isBlockDevice() { return false; } isCharacterDevice() { return false; }
}
const text = (value: unknown) => value instanceof URL ? decodeURIComponent(value.pathname) : String(value);
const encodingOf = (options: unknown) => typeof options === "string" ? options : (options as { encoding?: string } | undefined)?.encoding;
export function readFileSync(path: unknown, options?: unknown): string | Buffer {
  const bytes = b64.decode(call<string>("read", { path: text(path) }));
  const encoding = encodingOf(options);
  return encoding ? Buffer.from(bytes).toString(encoding as BufferEncoding) : Buffer.from(bytes);
}
const bytesOf = (data: unknown, options?: unknown) => typeof data === "string" ? Buffer.from(data, (encodingOf(options) ?? "utf8") as BufferEncoding) : data instanceof Uint8Array ? data : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data));
export function writeFileSync(path: unknown, data: unknown, options?: unknown) {
  const flag = (options as { flag?: string } | undefined)?.flag;
  call("write", { path: text(path), data: b64.encode(bytesOf(data, options)), append: flag === "a", exclusive: flag === "wx", mode: (options as { mode?: number } | undefined)?.mode });
}
export function appendFileSync(path: unknown, data: unknown, options?: unknown) { call("write", { path: text(path), data: b64.encode(bytesOf(data, options)), append: true }); }
export const statSync = (path: unknown, options?: { throwIfNoEntry?: boolean }) => { try { return new Stats(call<StatJSON>("stat", { path: text(path), follow: true })); } catch (error) { if (options?.throwIfNoEntry === false && (error as { code?: string }).code === "ENOENT") return undefined; throw error; } };
export const lstatSync = (path: unknown, options?: { throwIfNoEntry?: boolean }) => { try { return new Stats(call<StatJSON>("stat", { path: text(path), follow: false })); } catch (error) { if (options?.throwIfNoEntry === false && (error as { code?: string }).code === "ENOENT") return undefined; throw error; } };
export const existsSync = (path: unknown) => call<boolean>("exists", { path: text(path) });
export function readdirSync(path: unknown, options?: { withFileTypes?: boolean; recursive?: boolean } | string) {
  const entries = call<{ name: string; kind: string }[]>("readdir", { path: text(path) });
  return typeof options === "object" && options?.withFileTypes ? entries.map(entry => new Dirent(entry.name, entry.kind, text(path))) : entries.map(entry => entry.name);
}
export const mkdirSync = (path: unknown, options?: { recursive?: boolean; mode?: number } | number) => call<string | undefined>("mkdir", { path: text(path), recursive: typeof options === "object" && !!options?.recursive });
export const rmSync = (path: unknown, options?: { recursive?: boolean; force?: boolean }) => call("rm", { path: text(path), recursive: !!options?.recursive, force: !!options?.force });
export const unlinkSync = (path: unknown) => call("unlink", { path: text(path) });
export const rmdirSync = (path: unknown) => call("rmdir", { path: text(path) });
export const renameSync = (from: unknown, to: unknown) => call("rename", { from: text(from), to: text(to) });
export const realpathSync = (path: unknown) => call<string>("realpath", { path: text(path) });
export const readlinkSync = (path: unknown) => call<string>("readlink", { path: text(path) });
export const linkSync = (from: unknown, to: unknown) => call("link", { from: text(from), to: text(to) });
export const copySync = (from: unknown, to: unknown, recursive: boolean) => call("copy", { from: text(from), to: text(to), recursive });
export const chmodSync = (path: unknown, mode: number) => call("chmod", { path: text(path), mode });
export const mkdtempSync = (prefix: unknown) => call<string>("mkdtemp", { prefix: text(prefix) });
export const accessSync = (path: unknown) => { if (!existsSync(path)) call("stat", { path: text(path), follow: true }); };
export const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 0x200, O_EXCL: 0x800, O_TRUNC: 0x400, O_APPEND: 0x8, O_NOFOLLOW: 0x100, O_DIRECTORY: 0x100000, COPYFILE_EXCL: 1 };
