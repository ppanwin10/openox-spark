import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { dirname, basename, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { OxError, type FunctionCall, type FunctionHandler, type ReviewRepo } from "@openox/agent/linux";
import type { FolderGrant } from "./folders";
import type { ChatApprovals, VMContext, VMModule } from "./context";
import type { CommandLog, Dirty } from "../command-log";
import { changesCommittedEnabled, chatApprovalEnabled, codeCaptureEnabled, computerTrustEnabled, reviewCardEnabled, runChangesEnabled } from "../config";
import { sizeText } from "../health";
import { HTTPError } from "../http";
import { keepRefusal } from "../review-card";
import { Approvals, recordApproval, type ShareView } from "./approvals";
import { Brought, standing } from "./brought";
import { calledIn, effectOf } from "./shell-line";
import { FunctionApprovals } from "./skills-approval";
import { capturePage, exclusive, headOf, pageFile, type CaptureStep } from "./capture";
import { CaptureMarks, hashOf } from "./capture-marks";

/** Decision 0096: the agent runs a command in a folder the owner shared with editing allowed, inside a macOS sandbox. */
export const outputLimit = 32 * 1024;
const floodLimit = 64 * 1024 * 1024, lineLimit = 4_000, graceMs = 3_000, drainMs = 250, defaultSeconds = 120, hostSlots = 2;
const sandboxExec = () => process.env.OX_TEST_SANDBOX_EXEC || "/usr/bin/sandbox-exec";
export const codingAvailable = () => process.platform === "darwin" && existsSync(sandboxExec());

/** Places in the owner's home folder a command can read besides the shared folder: the tools installed there (their executables and libraries). Everything else in home is out of reach. */
const toolPlaces = [".bun", ".nvm", ".volta", ".fnm", ".nodenv", ".cargo", ".rustup", ".pyenv", ".rbenv", ".asdf", ".sdkman", ".deno", ".local/bin"];
/** Secrets and tokens, tools' own state and shell files, relative to home: refused even if the shared folder is the whole home folder, or a tool place holds them. Library is all of it. */
const secretPlaces = [".ssh", ".aws", ".azure", ".gnupg", ".config", ".cache", ".docker", ".kube", ".terraform.d", ".password-store", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".gitconfig",
  ".claude", ".claude.json", ".codex", ".copilot", ".gemini", ".pi", ".openai", ".huggingface", ".cursor", ".ollama", ".m2", ".gradle", ".gem/credentials", ".cargo/credentials", ".cargo/credentials.toml",
  ".local/share", ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout", ".zsh_history", ".zsh_sessions", ".oh-my-zsh", ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile",
  ".bash_history", ".python_history", ".vimrc", ".vim", ".emacs", ".emacs.d", "Library"];
/** Writes refused inside the shared folder: the places the owner's own tools run from later, outside this sandbox (git's hooks, settings, submodules, worktrees and the `.git` entry itself, so a git
 * directory can't be renamed, moved aside or pointed elsewhere, and its `commondir`, which would make git take its hooks and settings from another folder; hook runners; editor, shell-environment and
 * package-manager files that start things). Patterns are matched against the whole path.
 * The git directory's own `hooks` and `config` are guarded by name only where they are the git directory's (a branch or tag may be called hooks or config: those are files under `.git/refs`). */
export const guardedWrites = [
  String.raw`\.git$`, String.raw`\.git/hooks(/|$)`, String.raw`\.git/config(\.worktree)?$`, String.raw`\.git/commondir$`, String.raw`\.git/(modules|worktrees|info)(/|$)`, String.raw`/\.gitmodules$`,
  String.raw`/\.(githooks|husky|vscode|idea|devcontainer|claude|cursor|codex|gemini|windsurf|zed|mise|direnv)(/|$)`,
  String.raw`/\.(envrc|env|npmrc|yarnrc|pre-commit-config\.yaml|mcp\.json|tool-versions)$`, String.raw`/\.env\.[^/]+$`, String.raw`/\.yarnrc\.yml$`, String.raw`/\.yarn/(releases|plugins)(/|$)`,
  String.raw`/\.cargo/config(\.toml)?$`, String.raw`/\.?lefthook(-local)?\.(ya?ml|json|toml)$`, String.raw`/\.?mise(\.local)?\.toml$`,
];

const quote = (path: string) => {
  if (/[\u0000-\u001f"\\]/.test(path)) throw new OxError("invalid_argument", "That folder's path has characters a sandbox can't name.");
  return JSON.stringify(path);
};
const subpaths = (paths: string[]) => paths.map(path => `(subpath ${quote(path)})`).join(" ");
const ancestorsOf = (path: string) => { const found: string[] = []; for (let next = dirname(path); next !== dirname(next); next = dirname(next)) found.push(next); return found; };

export interface SandboxPlaces { folder: string; scratch: string; home: string; dataRoot: string; network: boolean; secrets?: string[];
  /** Decision 0108: reading the shared folder (git for the Changes sheet) writes nothing there: only the scratch folder can be written. */
  readOnly?: boolean;
  /** Decision 0115: the places inside the shared folder that may be written when it is not read only (Keep on main: the git directory's refs and logs); without it the whole folder. */
  writes?: string[] }

/** The sandbox profile (Seatbelt): everything is refused except what is named; later rules win. Reads: the system and installed tools, the shared folder and the scratch folder, and nothing else in
 * the home folder, the other volumes, the temporary folders or the Host's data. Writes: the shared folder (less the guarded places) and the scratch folder. Network: only when the person allowed it. */
export function sandboxProfile(places: SandboxPlaces) {
  const scratchZone = "/private/var/folders", hidden = [places.home, "/Volumes", "/private/tmp", "/private/var/tmp", scratchZone];
  const secret = [...secretPlaces.map(name => join(places.home, name)), ...places.secrets ?? [], places.dataRoot];
  // A path is looked up one folder at a time (node resolves a program's real path that way): the folders above the shared folder, the scratch folder and each tool place may be seen (not read or listed) so that the way to them can be walked.
  const walk = [...new Set([places.folder, places.scratch, ...toolPlaces.map(name => join(places.home, name))].flatMap(ancestorsOf))];
  const lines = [
    "(version 1)", "(deny default)",
    "(allow process-exec)", "(allow process-fork)", "(allow signal (target same-sandbox))", "(allow process-info* (target same-sandbox))",
    // Another program's arguments and environment (sysctl kern.procargs2.<pid>) and the list of programs on the Mac are refused. Both the pidinfo rules and the sysctl rule are needed, none works alone;
    // what the command itself and its own children (the same sandbox) may read is untouched, which the tools need. Verified on macOS 27.2.1 only; other versions are not.
    "(allow sysctl-read)", "(deny process-info-pidinfo)", "(allow process-info-pidinfo (target same-sandbox))", "(deny sysctl-read (sysctl-name-prefix \"kern.proc\"))",
    "(allow file-read*)",
    // Other terminals: what the person types into another window is not for a command (their ptys are devices of the same user).
    "(deny file-read* (regex #\"^/dev/(ttys[0-9]+|pty[a-z0-9]+|tty[p-w][0-9a-f]|console)$\"))",
    "(allow file-write-data (require-all (path \"/dev/null\") (vnode-type CHARACTER-DEVICE)))",
    `(deny file-read* ${subpaths(hidden)})`,
    ...walk.map(path => `(allow file-read-metadata (literal ${quote(path)}))`),
    `(allow file-read* ${subpaths([...toolPlaces.map(name => join(places.home, name)), places.folder, places.scratch])})`,
    // The Mac's /usr/bin shims write a small cache in the system temporary folder; that one file pattern is allowed.
    "(allow file-read* file-write* (regex #\"^/private/var/folders/[^/]+/[^/]+/T/xcrun_db-[A-Za-z0-9]+$\"))",
    `(allow file-write* ${subpaths(places.readOnly ? [places.scratch] : [...places.writes ?? [places.folder], places.scratch])})`,
    `(deny file-write* ${guardedWrites.map(pattern => `(regex #"${pattern}")`).join(" ")})`,
    // When the shared folder is the whole home folder, the tools installed in it are still not for a command to change.
    `(deny file-write* ${subpaths(toolPlaces.map(name => join(places.home, name)))})`,
    `(deny file-read* file-write* ${subpaths(secret)})`,
  ];
  if (places.network) lines.push(
    // Out to the internet and this computer's own addresses; not to the sockets of other programs here (ssh-agent, docker, databases): those are files, not addresses.
    "(allow network-outbound (remote ip))", "(allow network-outbound (literal \"/private/var/run/mDNSResponder\"))", "(allow system-socket)",
    "(allow mach-lookup (global-name \"com.apple.dnssd.service\") (global-name \"com.apple.SystemConfiguration.DNSConfiguration\")"
    + " (global-name \"com.apple.SystemConfiguration.configd\") (global-name \"com.apple.trustd\") (global-name \"com.apple.trustd.agent\") (global-name \"com.apple.securityd.xpc\")"
    + " (global-name \"com.apple.ocspd\") (global-name \"com.apple.nsurlsessiond\") (global-name \"com.apple.networkd\") (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.SecurityServer\"))");
  return lines.join("\n");
}

/** What the command stands on to reach: stopping it for any reason, and stopping it now (the Host is closing). */
export interface Controller { stop(): void; killNow(): Promise<void>; /** What runs of it now. */ pids(): Promise<number[]> }
export interface RunOptions { cwd: string; command: string; profile: string; env: Record<string, string>; marker: string; signal: AbortSignal; timeoutMs: number; register?: (controller: Controller) => () => void;
  /** Decision 0103: each piece of output as it arrives, for the Run card; it changes nothing about the result. */
  onOutput?: (chunk: Buffer) => void;
  /** Decision 0108: keep the first `head` bytes of what it prints instead of the last 32 KB, and stop it once it has printed more (the rest is of no use); `truncated` says so. */
  head?: number }
export interface RunResult { exitCode: number | null; signal?: string; stopped?: true; timedOut?: true; durationMs: number; output: string; truncated: boolean }

/** The processes that belong to a run: its group and its descendants now, and any process that carries its marker in its environment, however it got away (a new session, a double fork). */
const related = (root: number, marker: string) => new Promise<number[]>(resolvePids => {
  execFile("/bin/ps", ["-A", "-w", "-w", "-E", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, text) => {
    if (error && !text) { resolvePids([]); return; }
    const children = new Map<number, number[]>(), found = new Set<number>();
    for (const line of text.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]), parent = Number(match[2]), group = Number(match[3]);
      children.set(parent, [...children.get(parent) ?? [], pid]);
      if (group === root || pid === root || match[4]!.includes(`OX_CODE_RUN=${marker}`)) found.add(pid);
    }
    for (const queue = [...found]; queue.length;) for (const child of children.get(queue.shift()!) ?? []) if (!found.has(child)) { found.add(child); queue.push(child); }
    found.delete(process.pid);
    resolvePids([...found]);
  });
});

export const tail = (chunks: Buffer[], total: number) => {
  let bytes = Buffer.concat(chunks);
  const truncated = total > outputLimit;
  if (bytes.length > outputLimit) bytes = bytes.subarray(bytes.length - outputLimit);
  let text = new TextDecoder("utf-8").decode(bytes);
  // The first line of a tail that was cut starts in the middle of something: leave it out.
  if (truncated) { const newline = text.indexOf("\n"); if (newline >= 0) text = text.slice(newline + 1); }
  return { output: text.split("\n").map(line => line.length > lineLimit ? `${line.slice(0, lineLimit)}… [line cut]` : line).join("\n"), truncated };
};

/** Run one command to its end, or to a stop, a timeout, too much output or the Host closing; everything it started is stopped with it. */
export function runSandboxed(options: RunOptions) {
  return new Promise<RunResult>((finish, fail) => {
    const started = Date.now(), chunks: Buffer[] = [];
    // A stop that arrived before the start means it never starts.
    if (options.signal.aborted) { finish({ exitCode: null, stopped: true, durationMs: 0, output: "", truncated: false }); return; }
    let kept = 0, total = 0, stopped = false, timedOut = false, flooded = false, ended = false, enough = false, escalation: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(sandboxExec(), ["-p", options.profile, "/bin/sh", "-c", options.command], { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const sweep = async (signal: NodeJS.Signals) => {
      const pids = child.pid ? await related(child.pid, options.marker) : [];
      if (child.pid) try { process.kill(-child.pid, signal); } catch {}
      for (const pid of pids) try { process.kill(pid, signal); } catch {}
    };
    const stop = () => {
      if (ended || escalation) return;
      void sweep("SIGTERM");
      escalation = setTimeout(() => void sweep("SIGKILL"), graceMs);
    };
    const controller: Controller = { stop: () => { stopped = true; stop(); }, killNow: async () => { stopped = true; clearTimeout(escalation); await sweep("SIGKILL"); }, pids: async () => ended || !child.pid ? [] : related(child.pid, options.marker) };
    const unregister = options.register?.(controller);
    const onAbort = () => { stopped = true; stop(); };
    options.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    const take = (chunk: Buffer) => {
      total += chunk.length;
      if (options.head !== undefined) {
        // Only the start is kept; once there is more than that, it is stopped (what it is not stopped by is not `stopped`: the caller asked for the start).
        if (kept < options.head) { const piece = chunk.subarray(0, options.head - kept); chunks.push(piece); kept += piece.length; }
        if (total > options.head && !enough) { enough = true; stop(); }
        return;
      }
      chunks.push(chunk); kept += chunk.length;
      while (kept - chunks[0]!.length >= outputLimit && chunks.length > 1) kept -= chunks.shift()!.length;
      if (total > floodLimit && !flooded) { flooded = true; stopped = true; stop(); }
      // A report that fails must not hurt the command: the card is for looking at.
      try { options.onOutput?.(chunk); } catch {}
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", error => { clearTimeout(timer); clearTimeout(escalation); options.signal.removeEventListener("abort", onAbort); unregister?.(); fail(error); });
    child.on("exit", (code, signal) => {
      ended = true;
      void (async () => {
        // Give the last of its output a moment to arrive, then stop whatever it left running that can be found: its group, what it started and anything that carries its marker.
        await new Promise(wait => setTimeout(wait, drainMs));
        clearTimeout(timer); clearTimeout(escalation);
        options.signal.removeEventListener("abort", onAbort);
        await sweep("SIGKILL");
        unregister?.();
        const { output, truncated } = options.head !== undefined ? { output: new TextDecoder("utf-8").decode(Buffer.concat(chunks)).replace(/\uFFFD$/, enough ? "" : "\uFFFD"), truncated: enough } : tail(chunks, total);
        finish({ exitCode: code, ...signal ? { signal } : {}, ...stopped ? { stopped: true as const } : {}, ...timedOut && !stopped ? { timedOut: true as const } : {},
          durationMs: Date.now() - started, output: flooded ? `${output}\n[stopped: it printed more than ${floodLimit / 1024 / 1024} MB]` : output, truncated: truncated || flooded });
      })();
    });
  });
}

/** The directory of the node the owner's shell would use (nvm's default version, else its newest), so a project builds with the node it was written for. */
const nvmBin = (home: string) => {
  try {
    const root = join(home, ".nvm/versions/node"), versions = readdirSync(root).filter(name => /^v\d+\.\d+\.\d+$/.test(name));
    const alias = (() => { try { return readFileSync(join(home, ".nvm/alias/default"), "utf8").trim().replace(/^v/, ""); } catch { return ""; } })();
    const pool = alias ? versions.filter(name => name.slice(1) === alias || name.slice(1).startsWith(`${alias}.`)) : [];
    const [chosen] = (pool.length ? pool : versions).sort((a, b) => Bun.semver.order(b.slice(1), a.slice(1)));
    return chosen ? join(root, chosen, "bin") : undefined;
  } catch { return undefined; }
};
const toolPaths = (home: string) => [nvmBin(home), "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", join(home, ".bun/bin"), join(home, ".cargo/bin"), join(home, ".local/bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
  .filter((path): path is string => !!path && existsSync(path));

class Slots {
  private busy = 0;
  private waiting: (() => void)[] = [];
  private readonly size: number;
  constructor(size: number) { this.size = size; }
  /** Whether a command that asks now has to wait for another to end. */
  get full() { return this.busy >= this.size; }
  async hold<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    while (this.busy >= this.size) {
      await new Promise<void>((wake, reject) => {
        const wait = () => { signal.removeEventListener("abort", abort); wake(); };
        const abort = () => { this.waiting = this.waiting.filter(item => item !== wait); reject(signal.reason instanceof Error ? signal.reason : new OxError("cancelled", "Stopped before the command could start.")); };
        this.waiting.push(wait);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    this.busy += 1;
    try { signal.throwIfAborted(); return await work(); } finally { this.busy -= 1; this.waiting.shift()?.(); }
  }
}

/** The ox.code.run function of the folders module (gate OPENOX_CODING_WORK): the grants are the folders the owner shared. `close` stops what is still running at once. `log` (decision 0103, the Run card) is told what each command does; it changes nothing for the model. */
export function codingModule(context: VMContext, grants: () => FolderGrant[], home: string, log?: CommandLog): { handlers: Record<string, FunctionHandler>; close: () => Promise<void>; changes?: ChangesReader; captures?: CaptureMarks;
  /** Decision 0118 (OPENOX_APPROVE_CHAT): the approvals "for this chat", what ends them (the person's Stop, a deleted chat, the shared folders changing) and the read and the end the commands route has. */
  chatApprovals?: ChatApprovals; conversationStopped?: (id: number) => Promise<void>; conversationRemoved?: (id: number) => Promise<void>; sharesChanged?: () => void;
  content: NonNullable<VMModule["content"]> } {
  const approvals = FunctionApprovals.for(context.paths.state), policies = Approvals.for(context.paths.state);
  // Decision 0118: the Host's log says when an approval for a chat is given and when it ends, and why; the screens that show the chat's commands are told.
  const chatApproval = chatApprovalEnabled();
  if (chatApproval) policies.chatApprovalNote = ({ conversation, folder, ended }) => {
    context.logs.info("code", ended ? `chat approval ended conversation=${conversation} folder=${folder} reason=${ended}` : `chat approval given conversation=${conversation} folder=${folder}`);
    log?.refresh(conversation);
  };
  const shares = (): ShareView[] => grants().map(grant => ({ id: grant.id, path: grant.path, name: grant.name, writable: grant.access === "readWrite" }));
  // The marks are Data controls content whether or not pictures are being taken now: what an earlier run left is exported and cleared with the rest.
  const marks = CaptureMarks.for(context.paths.state), captures = codeCaptureEnabled() ? marks : undefined;
  const slots = new Slots(hostSlots), turns = new Map<number, Promise<unknown>>(), running = new Set<Controller>();
  const dataRoot = resolve(context.paths.root, "..", "..", "..");
  const chat = <T>(id: number, work: () => Promise<T>): Promise<T> => {
    const next = (turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work), tail = next.catch(() => {});
    turns.set(id, tail);
    void tail.then(() => { if (turns.get(id) === tail) turns.delete(id); });
    return next;
  };

  const folderOf = async (call: FunctionCall, writable = true) => {
    const grant = grants().find(item => item.id === call.args.folder);
    if (!grant) throw new OxError("not_found", "That folder isn't shared with the agent.", "List mounts/ with ox.fs.list to see the shared folders and use one's id.");
    if (writable && grant.access !== "readWrite") throw new OxError("permission_denied", `${grant.name} is shared read-only; ask the user to allow editing in Settings, Folders.`, "Do not try another way to run commands there.");
    const folder = await realpath(grant.path).catch(() => { throw new OxError("not_found", `${grant.name} can't be found on this computer any more.`); });
    // The share is the folder it was when it was shared: a command that swapped it, or a folder above it, for a link must not move the sandbox's root somewhere else.
    if (folder !== grant.path) throw new OxError("permission_denied", `${grant.name} has moved or changed since it was shared; ask the user to share it again in Settings, Folders.`, "Do not try another way to run commands there.");
    const parts = String(call.args.cwd ?? "").split("/").filter(part => part && part !== ".");
    if (parts.some(part => part.includes("\0") || part.startsWith("."))) throw new OxError("invalid_argument", "cwd must be a folder inside the shared folder, without \"..\" or hidden folders.");
    let cwd = folder;
    for (const part of parts) {
      cwd = join(cwd, part);
      const info = await lstat(cwd).catch(() => undefined);
      if (!info) throw new OxError("not_found", `There is no folder ${parts.join("/")} in ${grant.name}.`);
      if (info.isSymbolicLink()) throw new OxError("permission_denied", "Symbolic links in shared folders are not followed.");
      if (!info.isDirectory()) throw new OxError("invalid_argument", `${parts.join("/")} is not a folder.`);
    }
    return { grant, folder, cwd, inside: relative(folder, cwd) };
  };
  /** Everything that must hold when the command is asked for, and again the moment before it starts: the card and the queue can take a long time and the person, the share and the connection can change meanwhile. */
  const allowed = async (call: FunctionCall) => {
    call.signal.throwIfAborted();
    if (!codingAvailable()) throw new OxError("unavailable", "Running commands isn't available on this computer yet.", "Tell the user; do not try to run commands another way.");
    // Like the computer, only in chats the person starts: not in a schedule, a goal's check or a quiet run, where no one sees the command.
    if (policies.scheduled(call) || context.goalTask?.(call.conversationId) || await policies.discoveryRun?.(call.conversationId)) {
      throw new OxError("permission_denied", "The assistant runs commands only in chats the user starts.", "Tell the user to ask for this in a chat.");
    }
    // A chat that came through the relay is not at home, as for the computer, however its card was answered.
    if (context.relayOrigin?.(call.conversationId)) throw new OxError("unavailable", "Commands can't be run from this connection. Nothing was done.",
      "Tell the user commands can't be run away from home, and that they can ask again at home or at the computer.");
    return folderOf(call);
  };

  const reader = log && runChangesEnabled() ? changesReader(grants, home, dataRoot, log) : undefined;

  return { handlers: {
    "ox.code.run": async call => {
      await allowed(call);
      const command = String(call.args.command), seconds = Math.min(1_800, Math.max(1, Number(call.args.timeoutSeconds ?? defaultSeconds))), network = call.args.network === true;
      // One command at a time in a chat, cards included, so the person is asked about one at a time.
      return call.untimed(() => chat(call.conversationId, async () => {
        const { grant, inside, cwd: from } = await allowed(call);
        // Decision 0299: what is too much for the computer as it is waits, before anyone is asked about it.
        const health = context.health?.(), fits = async () => { const held = await health?.hold(call.conversationId, policies.requestOf(call), command); if (held) throw held; };
        await fits();
        const reading = effectOf(command, { folder: from, there: standing }), harmless = computerTrustEnabled() && !network && ["look", "work"].includes(reading.kind);
        // Decision 0103: the Run card hears of the command from the moment it is asked for, and drops it if it never runs.
        const card = log?.ask(call.conversationId, policies.requestOf(call) ?? "", { purpose: String(call.args.purpose ?? ""), folder: grant.name, folderId: grant.id, folderPath: grant.path, ...inside ? { inside } : {}, command });
        try {
          await approvals.require(call, { action: "ox.code.run", title: "Run a command", harmless, detailLimit: 32_768, args: { purpose: call.args.purpose, folder: grant.name, ...inside ? { in: inside } : {}, command },
            ...chatApproval ? { chat: { key: grant.id, path: grant.path, name: grant.name } } : {},
            disclosure: `${commandPreview(command)}\nThis runs in ${oneLine(grant.name)}${inside ? `/${oneLine(inside)}` : ""}, in a sandbox that can only change that folder.` });
          if (network) {
            // Never remembered and not a setting: each command that may use the internet is asked about, with its words.
            const answer = await call.ask({ kind: "approval", title: "Use the internet for a command", options: ["Approve", "Deny"], action: "ox.code.network",
              body: `${commandPreview(command)}\nThis command may use the internet and reach services on this computer (installs, downloads, git push, a local server). It still can only change ${oneLine(grant.name)}.`,
              detail: JSON.stringify({ folder: grant.name, ...inside ? { in: inside } : {}, command }, null, 2) });
            if (answer.kind !== "answer") { await recordApproval(call, "ox.code.network", "cancelled", "once"); throw new OxError("cancelled", "ox.code.network: the user stopped before answering.", "Stop. Do not reopen the request unless the user asks."); }
            const approved = answer.text === "Approve";
            await recordApproval(call, "ox.code.network", approved ? "approved" : "denied", "once");
            if (!approved) throw new OxError("permission_denied", "ox.code.network: the user declined.", "Run it without the network, or stop; do not repeat the request unless the user asks.");
          }
          // Queued only when the Host's places are really taken; a free place goes straight to running.
          if (slots.full) card?.queued();
          return await slots.hold(async () => {
            const { grant: now, folder, cwd } = await allowed(call);
            // The answer, and a place to run, may have taken long.
            await fits();
            const scratch = await mkdtemp(join(await realpath(tmpdir()), "ox-code-")), marker = crypto.randomUUID();
            // Should the Host end before it is removed below, it is cleared later.
            await health?.made.note({ path: scratch, what: "A command's temporary files" }).catch(() => {});
            let filled: { cause: "space" | "memory"; bytes: number } | undefined;
            try {
              await mkdir(join(scratch, "tmp"), { recursive: true });
              const secrets = (await Promise.all(secretPlaces.map(name => realpath(join(home, name)).catch(() => undefined)))).filter((path): path is string => !!path);
              const profile = sandboxProfile({ folder, scratch, home, dataRoot: await realpath(dataRoot).catch(() => dataRoot), network, secrets });
              const env: Record<string, string> = { PATH: toolPaths(home).join(":"), HOME: scratch, TMPDIR: join(scratch, "tmp"), LANG: "en_US.UTF-8", CI: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0",
                GIT_AUTHOR_NAME: "OpenOx agent", GIT_AUTHOR_EMAIL: "agent@openox.local", GIT_COMMITTER_NAME: "OpenOx agent", GIT_COMMITTER_EMAIL: "agent@openox.local", npm_config_update_notifier: "false",
                OX_CODE_RUN: marker, ...process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {} };
              context.logs.info("code", `run folder=${now.id} network=${network} seconds=${seconds}`);
              // Decision 0111: where the repository stands as the request's first command in it begins, for the Changes sheet's committed group.
              await reader?.mark(call.conversationId, policies.requestOf(call) ?? "", { id: now.id, place: now.path, cwd: relative(folder, cwd) }, call.signal);
              card?.started();
              const result = await runSandboxed({ cwd, command, profile, env, marker, signal: call.signal, timeoutMs: seconds * 1_000, register: controller => {
                  running.add(controller);
                  const rest = health?.watch({ chat: call.conversationId, name: oneLine(calledIn(command)), pids: controller.pids, stop: controller.stop, stopped: why => { filled = why; } });
                  return () => { rest?.(); running.delete(controller); };
                },
                ...card ? { onOutput: chunk => card.output(chunk) } : {} });
              card?.ended(result);
              // Decision 0298: outside this sandbox, what it wrote may be run next.
              if (reading.kind !== "look" && (reading.kind !== "work" || reading.puts)) policies.putFiles(call);
              new Brought(context.paths.data).add(reading.brings ?? []);
              if (filled) result.output += `\n[OpenOx stopped it: ${filled.cause === "space" ? `it was filling the disk (${sizeText(filled.bytes)} so far)` : "it was taking all the memory"}. Tell the user in one sentence.]`;
              context.logs.info("code", `done folder=${now.id} exit=${result.exitCode} stopped=${!!result.stopped} timedOut=${!!result.timedOut} ms=${result.durationMs}`);
              return result;
            } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); if (!existsSync(scratch)) await health?.made.forget(scratch); }
          }, call.signal);
        } catch (error) { card?.dropped(); throw error; }
      }));
    },
    "ox.code.start": async call => {
      await allowed(call);
      const name = String(call.args.name);
      checkProjectName(name);
      // Asked like a command, one at a time in the chat; the share and the place are looked at again after the card, which can take a long time.
      return call.untimed(() => chat(call.conversationId, async () => {
        const { grant, folder } = await allowed(call);
        await freeName(folder, name);
        await approvals.require(call, { action: "ox.code.start", title: "Start a project", args: { purpose: call.args.purpose, folder: grant.name, name },
          disclosure: `This makes a new folder, ${name}, in ${oneLine(grant.name)}, with a git repository of its own and a branch, ox/${name}, for the agent's work. Nothing else is changed.` });
        const { folder: now } = await allowed(call);
        const made = await startProject({ folder: now, name, home, recheck: async () => (await allowed(call)).folder });
        context.logs.info("code", `start folder=${grant.id}`);
        return { path: made.path, display: made.path.startsWith(`${home}/`) ? `~${made.path.slice(home.length)}` : made.path, folder: grant.id, cwd: name, branch: made.branch };
      }));
    },
    // Decision 0113 §5: a real picture of a page in a shared folder, taken in the Host's own browser; nothing is asked and nothing opens on the person's screen.
    ...codeCaptureEnabled() ? { "ox.code.capture": async (call: FunctionCall) => {
      call.signal.throwIfAborted();
      // Like a command, only in a chat the person started and at home: what a page shows is the person's own work.
      if (policies.scheduled(call) || context.goalTask?.(call.conversationId) || await policies.discoveryRun?.(call.conversationId)) throw new OxError("permission_denied", "The assistant takes pictures of pages only in chats the user starts.", "Tell the user to ask for this in a chat.");
      if (context.relayOrigin?.(call.conversationId)) throw new OxError("unavailable", "A picture can't be taken from this connection. Nothing was done.", "Tell the user it can be taken at home or at the computer.");
      const { grant, folder } = await folderOf(call, false);
      const target = await pageFile(folder, call.args.path);
      const base = target.name.replace(/\.html?$/i, ""), label = base === "index" ? basename(dirname(target.relative)) : base;
      const width = Number(call.args.width ?? 390), height = Number(call.args.height ?? 844), name = String(call.args.name ?? (label.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "page")).slice(0, 41);
      // The chat's turn, as for a command: no command of this chat runs while a page is read, so none can change the files under the read. A picture taken for a request that was stopped is not saved.
      const result = await call.untimed(() => chat(call.conversationId, () => exclusive(() => capturePage({ root: target.root, page: target.file.slice(target.root.length + 1), width, height, fullPage: call.args.fullPage === true, steps: (call.args.steps ?? []) as CaptureStep[], signal: call.signal }))));
      call.signal.throwIfAborted();
      const commit = await headOf(folder, target.root);
      const at = new Date(), stamp = `${at.toISOString().replace(/\D/g, "").slice(0, 14)}${String(at.getMilliseconds()).padStart(3, "0")}`;
      const file = `conversations/${call.conversationId}/capture-${name}-${stamp}.png`;
      await call.profile.writeFile(file, result.png);
      await captures?.record({ chat: call.conversationId, request: policies.requestOf(call) ?? "", path: file, sha: hashOf(result.png), share: grant.id, page: target.relative, at: at.getTime(), ...commit ? { commit } : {}, ...result.problems ? { problems: result.problems } : {} });
      context.logs.info("code", `capture folder=${grant.id} steps=${result.steps.length} refused=${result.notes.filter(note => note.startsWith("refused")).length}`);
      return { path: `/${file}`, width: result.width, height: result.height, text: result.text, notes: result.notes, steps: result.steps, ...commit ? { commit } : {} };
    } } : {},
  }, close: async () => { policies.endChats("host closed"); await Promise.all([...running].map(controller => controller.killNow())); },
  content: { snapshot: () => marks.contentSnapshot(), reset: expected => marks.resetContent(expected["vm/state/captures.json"]) },
  ...reader ? { changes: reader } : {}, ...captures ? { captures } : {},
  ...chatApproval ? { chatApprovals: { list: (chat: number) => policies.chatApprovals(chat, shares()), end: (chat: number, folder?: string) => policies.endChat(chat, "asked again", folder) },
    conversationStopped: async (id: number) => { policies.endChat(id, "stopped"); }, conversationRemoved: async (id: number) => { policies.endChat(id, "chat deleted"); },
    sharesChanged: () => policies.sharesChanged(shares()) } : {} };
}

export interface ChangeFile { path: string; status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict"; added?: number; deleted?: number; binary?: true; from?: string }
export interface FolderChanges { id: string; folder: string;
  /** Decision 0111: where the repository is inside the share (absent for the share's root). */ inside?: string; git: boolean;
  /** Decision 0111: the checked-out branch; null when HEAD is detached. */ branch?: string | null;
  files: ChangeFile[]; more: number; partial?: true; error?: "timedOut" | "failed";
  /** Decision 0111: what the request committed since its first command ran in the repository; absent while HEAD is where the request began. */ committed?: CommittedChanges }
export interface CommittedChanges { commits: { hash: string; subject: string }[]; moreCommits: number; files: ChangeFile[]; more: number; partial?: true; error?: "timedOut" | "failed" }
export interface ChangesReader {
  /** How many git processes were started (a test counts them). */
  readonly runs: number;
  /** Decision 0111: read where the repository stands, just before the request's first command runs in it, and keep that with the request's commands. A read that does not work is kept as not worked, so that it is tried once for the request; `signal` is the command's own (Stop). */
  mark(chat: number, request: string, where: { id: string; place: string; cwd: string }, signal?: AbortSignal): Promise<void>;
  list(chat: number): Promise<{ now: number; folders: FolderChanges[] }>;
  /** `options` (decision 0111): the repository inside the share and the group the file is in. */
  diff(chat: number, folder: string, path: string, options?: { inside?: string; scope?: string }): Promise<{ path: string; binary: boolean; cut: boolean; text: string }>;
  /** Decision 0113: where each repository the latest request's commands ran in stood when it began and stands now, and what that comes to, for the review card; nothing when there is nothing to review. */
  snapshot(chat: number): Promise<ReviewSnapshot | undefined>;
  /** Decision 0113: the changes a review card keeps: what its request committed (range "request") or what the branch holds since it left the default branch (range "branch"), and the files not committed now. */
  review(repos: ReviewRepo[], range: ReviewRange): Promise<ReviewChanges>;
  /** Decision 0113: one file's diff of a review card, in the group and the range it is in. */
  reviewDiff(repos: ReviewRepo[], folder: string, path: string, options: { inside?: string; scope?: string; range?: ReviewRange }): Promise<{ path: string; binary: boolean; cut: boolean; text: string }>;
  /** Decision 0115: what Keep on main would do for a review card's repository, read in the sandbox; nothing is changed. */
  keepPlan(repos: ReviewRepo[]): Promise<KeepPlan>;
  /** Decision 0115: move main up to the card's last commit as a fast-forward, if every check still passes and main still stands at `from`; refused with an HTTPError whose code is `keep_` and the reason otherwise. */
  keepMove(repos: ReviewRepo[], from: string): Promise<KeepDone>;
}
export type ReviewRange = "request" | "branch";
/** Decision 0115: why main cannot be moved to a card's work now. */
export type KeepReason = "several" | "no_branch" | "on_main" | "nothing" | "not_repo" | "no_main" | "branch_gone" | "already" | "main_moved" | "checked_out" | "unreadable";
/** Decision 0115: Keep would move `main` (else `master`) from `from` up to `to`, the card's last commit, and take in these commits; or why not. */
export type KeepPlan = { state: "ready"; main: string; branch: string; from: string; to: string; commits: { hash: string; subject: string }[]; moreCommits: number; files: number; added: number; deleted: number }
  | { state: "blocked"; reason: KeepReason };
export interface KeepDone { main: string; branch: string; from: string; to: string; commits: number }
export interface ReviewSnapshot { repos: ReviewRepo[]; commits: number; files: number; added: number; deleted: number; uncommitted: number }
export interface ReviewChanges { now: number; canBranch: boolean; folders: FolderChanges[] }

const knob = (name: string, fallback: number) => { const value = Number(process.env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };
/** Text and not a terminal: the control characters other than the new line and the tab are left out. */
const plain = (text: string) => text.replace(/(?![\n\t])\p{Cc}/gu, "");
/** What reads in another order or not at all (direction marks, zero-width characters, line and paragraph separators) is shown as its code, so that a card reads as the text it stands for. */
const visible = (text: string) => text.replace(/[\p{Cf}\u2028\u2029]/gu, char => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);
/** A folder's name or a path inside it as one line of words in a card's sentence, which the page finds by its place as the last line. */
const oneLine = (text: string) => visible(plain(text)).replace(/\s+/g, " ").trim();

const previewLines = 6, previewWidth = 160;
/** What a card says of a command so that the person reads what will run without opening the details, which hold all of it: the first lines, a long line cut, the lines left out counted. */
const commandPreview = (command: string) => {
  const lines = visible(plain(command)).trim().split("\n");
  const shown = lines.slice(0, previewLines).map(line => { const letters = [...line]; return letters.length > previewWidth ? `${letters.slice(0, previewWidth).join("")}…` : line; });
  const left = lines.length - shown.length;
  return [`$ ${shown[0]}`, ...shown.slice(1).map(line => `> ${line}`), ...left > 0 ? [`… +${left} ${left === 1 ? "line" : "lines"}`] : []].join("\n");
};
/** Decision 0110: a project's name is one folder's name: letters, digits, dots, underscores and hyphens, never beginning with a dot or a hyphen, never holding "..", never ending in a dot, ".lock" (the rules of the branch ox/{name})
 * or ".git" (the sandbox guards paths ending in `.git/config` and the like by name, so a project called `app.git` could never have a `config` or `hooks` folder). */
const projectName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function checkProjectName(name: string) {
  if (!projectName.test(name) || name.includes("..") || name.endsWith(".") || name.endsWith(".lock") || name.endsWith(".git")) throw new OxError("invalid_argument", "A project's name is letters, digits, dots, underscores and hyphens (up to 64), not beginning with a dot or a hyphen and not ending with a dot, .lock or .git.", "Choose another name.");
}
async function freeName(folder: string, name: string) {
  if (await lstat(join(folder, name)).then(() => true, () => false)) throw new OxError("conflict", `Something called ${name} is already in that folder.`, "Choose another name; nothing was changed.");
}

/** Decision 0110: a new folder holding a git repository that the Host makes, because a command cannot (the sandbox refuses a new `.git`). Git runs in a staging folder of the Host's own in the temporary folders,
 * which commands cannot see, with nothing of the person's or the agent's configuration in its way (no global or system configuration, no template and so no hooks, no signing); the folder moves into place
 * once the place has been looked at again, and whatever goes wrong leaves nothing behind. */
export async function startProject(options: { folder: string; name: string; home: string;
  /** The Host's own check just before the move: Stop, a share taken away or made read-only while git was working; it gives the share's folder as it is now. */ recheck?: () => Promise<string>;
  /** Test hooks: `between` runs after git is done, before the place is looked at again; `move` puts the folder in place (a rename). */ between?: () => Promise<void>; move?: typeof rename }) {
  const { folder, name, home } = options;
  checkProjectName(name);
  const target = join(folder, name);
  await freeName(folder, name);
  const git = process.env.OX_TEST_GIT || Bun.which("git", { PATH: toolPaths(home).join(":") });
  if (!git) throw new OxError("unavailable", "git isn't installed on this computer, so a project can't be started.", "Tell the user; do not try another way to make a repository.");
  const stage = await mkdtemp(join(await realpath(tmpdir()), "ox-start-"));
  try {
    const repo = join(stage, name);
    await mkdir(repo);
    const env: Record<string, string> = { PATH: toolPaths(home).join(":"), HOME: stage, LANG: "C", LC_ALL: "C", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", NO_COLOR: "1",
      GIT_AUTHOR_NAME: "OpenOx agent", GIT_AUTHOR_EMAIL: "agent@openox.local", GIT_COMMITTER_NAME: "OpenOx agent", GIT_COMMITTER_EMAIL: "agent@openox.local", ...process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {} };
    // No hooks and no signing on any step, besides the environment above that leaves the person's configuration out.
    const step = (...args: string[]) => new Promise<void>((done, fail) => execFile(git, ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env, timeout: 15_000, maxBuffer: 64 * 1024 },
      error => error ? fail(new OxError("operation_failed", "git could not start the project.", "Tell the user; nothing was made.")) : done()));
    await step("init", "-q", "--template=", "--initial-branch=main");
    await step("commit", "-q", "--allow-empty", "-m", `Start ${name}`);
    await step("checkout", "-q", "-b", `ox/${name}`);
    await options.between?.();
    if (options.recheck && await options.recheck() !== folder) throw new OxError("conflict", "The shared folder changed while the project was being made.", "Nothing was made; ask again.");
    await freeName(folder, name);
    try { await (options.move ?? rename)(repo, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw new OxError("operation_failed", "The project's folder could not be put in place.", "Tell the user; nothing was made.");
      // The folder is on another drive than the Host's temporary folders: it is copied into a new folder (nothing in the way is followed or merged into), which is taken out again if the copy fails.
      let made = false;
      try { await mkdir(target); made = true; await cp(repo, target, { recursive: true, force: false, preserveTimestamps: true }); }
      catch {
        if (made) await rm(target, { recursive: true, force: true }).catch(() => {});
        throw new OxError("operation_failed", "The project's folder could not be put in place.", "Tell the user; nothing was made.");
      }
    }
    return { path: target, branch: `ox/${name}` };
  } finally { await rm(stage, { recursive: true, force: true }).catch(() => {}); }
}

/** What git's two letters for a file mean for the person, the worse one first. `A` in the second place is a file added with intent-to-add. */
const changeOf = (index: string, tree: string): ChangeFile["status"] => {
  if (index === "?") return "untracked";
  if (index === "U" || tree === "U" || (index === "A" && tree === "A") || (index === "D" && tree === "D")) return "conflict";
  if (index === "D" || tree === "D") return "deleted";
  if (index === "A" || index === "C" || tree === "A") return "added";
  if (index === "R" || tree === "R") return "renamed";
  return "modified";
};
/** `git status --porcelain=v1 -z`: "XY path" entries, a rename or copy followed by its old path. An output that was cut may end in half an entry. */
function parseStatus(output: string, cut: boolean) {
  const tokens = output.split("\0");
  if (cut) tokens.pop();
  const found: Array<Pick<ChangeFile, "path" | "status" | "from">> = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.length < 4 || token[2] !== " ") continue;
    const first = token[0]!, second = token[1]!, status = changeOf(first, second);
    const from = first === "R" || first === "C" || second === "R" || second === "C" ? tokens[++index] : undefined;
    found.push({ path: token.slice(3), status, ...from && status === "renamed" ? { from } : {} });
  }
  return found;
}
/** `git diff-index --numstat -z`: "added TAB deleted TAB path", or for a rename the same with an empty path and then the old and the new path (counted under the new one); "-" counts mean a binary file. */
type Counted = { added: number; deleted: number } | "binary";
function parseNumstat(output: string) {
  const tokens = output.split("\0"), counts = new Map<string, Counted>();
  for (let index = 0; index < tokens.length; index++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[index]!);
    if (!match) continue;
    let path = match[3]!;
    if (path === "") { path = tokens[index + 2] ?? ""; index += 2; }
    counts.set(path, match[1] === "-" ? "binary" : { added: Number(match[1]), deleted: Number(match[2]) });
  }
  return counts;
}
/** The tree git has built in: what a repository with no commit yet is compared with (decision 0111). */
const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const commitLimit = 20;
/** What is kept in place of a baseline that could not be read (a repository git cannot answer for, or one that was slow): it is not read again for the request, and it never reaches a command line. */
const failedBase = "failed";
/** `git diff-tree -r --name-status -z -M`: a letter (and a score for a rename), then the path, or for a rename the old path and the new one. An output that was cut may end in half an entry, which is left out. */
function parseTreeStatus(output: string, cut: boolean) {
  const tokens = output.split("\0"), found: Array<Pick<ChangeFile, "path" | "status" | "from">> = [];
  if (cut) tokens.pop();
  for (let index = 0; index < tokens.length;) {
    const code = tokens[index]!;
    if (!code) { index += 1; continue; }
    const pair = code[0] === "R" || code[0] === "C", first = tokens[index + 1], second = tokens[index + 2];
    if (first === undefined || pair && second === undefined) break;
    index += pair ? 3 : 2;
    const status = code[0] === "A" || code[0] === "C" ? "added" : code[0] === "D" ? "deleted" : code[0] === "R" ? "renamed" : code[0] === "U" ? "conflict" : "modified";
    found.push({ path: pair ? second! : first, status, ...code[0] === "R" ? { from: first } : {} });
  }
  return found;
}
/** A commit's subject is text from git: one line, with what reads in another order or not at all shown as its code, and cut at 200 characters. */
const subjectOf = (text: string) => { const line = oneLine(text), letters = [...line]; return letters.length > 200 ? `${letters.slice(0, 200).join("")}…` : line; };
/** `git log -z --format=%h%x1f%s`: a record for each commit, its short hash and its subject. */
function parseLog(output: string, cut: boolean) {
  const records = output.split("\0");
  if (cut) records.pop();
  return records.filter(Boolean).flatMap(record => {
    const at = record.indexOf("\u001f");
    return at < 0 ? [] : [{ hash: record.slice(0, at), subject: subjectOf(record.slice(at + 1)) }];
  });
}
/** The filters (`filter.<name>.clean`, `.smudge`, `.process`) that git read from anywhere but the guarded `.git/config` and its `config.worktree`: a file that config includes is not guarded, so the agent can
 * write it and name a filter there, one that hides a change or never answers. `output` is `git config -z --show-origin --name-only --get-regexp …` (an origin and a name, each ended by a NUL). They are set to
 * nothing in the environment, which beats every file and carries any name as it is (it is never part of a command); a filter set to nothing does not run. A name is carried as text, and a filter may be named
 * with a byte that is not UTF-8 (git takes any but a new line): the output was decoded with that byte replaced, so the variable set would be another name and the filter would stay in force. `undefined` says
 * so, and then nothing is read. */
function unguardedFilters(folder: string, output: string): Record<string, string> | undefined {
  const own = [join(folder, ".git/config"), join(folder, ".git/config.worktree")].map(path => resolve(path));
  const tokens = output.split("\0"), keys = new Set<string>();
  for (let index = 0; index + 1 < tokens.length; index += 2) {
    const origin = tokens[index]!;
    if (!origin.startsWith("file:") || !own.includes(resolve(folder, origin.slice("file:".length)))) keys.add(tokens[index + 1]!);
  }
  if ([...keys].some(key => key.includes("\uFFFD"))) return undefined;
  if (!keys.size) return {};
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(keys.size) };
  [...keys].forEach((key, index) => { env[`GIT_CONFIG_KEY_${index}`] = key; env[`GIT_CONFIG_VALUE_${index}`] = ""; });
  return env;
}

/** Decision 0108 (OPENOX_RUN_CHANGES): what the agent changed in the shared git folders this chat's commands ran in. Git runs in the runner's sandbox with no write to the folder and no network, its
 * optional locks and the programs a repository's configuration could name for it switched off (the filters of a file the agent could have written too); a path is taken only from git's own listing and goes
 * in the environment, never in the command text. */
export function changesReader(grants: () => FolderGrant[], home: string, dataRoot: string, log: CommandLog): ChangesReader {
  const limits = () => ({ ms: knob("OPENOX_CHANGES_MAX_MS", 10_000), reuse: knob("OPENOX_CHANGES_REUSE_MS", 1_000), files: knob("OPENOX_CHANGES_MAX_FILES", 300), lines: knob("OPENOX_CHANGES_MAX_LINES", 1_000), bytes: 200 * 1024, listing: knob("OPENOX_CHANGES_MAX_LISTING", 2 * 1024 * 1024) });
  const flags = "--no-optional-locks --literal-pathspecs -c core.fsmonitor=false -c core.quotepath=off";
  // A test stands in for git itself (as for the sandbox's own program).
  const program = () => { const stand = process.env.OX_TEST_GIT; return stand ? `'${stand.replace(/'/g, "'\\''")}'` : "git"; };
  let runs = 0;

  /** One git call: in the sandbox, for at most the bound, keeping the first `head` bytes of what it prints. Its errors are not shown, so that they cannot be mixed with its answer. Only Keep (decision 0115) writes in the folder, and only in the places it names. */
  const git = async (folder: string, args: string, head: number, env: Record<string, string> = {}, bound?: number, signal?: AbortSignal, writable?: string[]) => {
    runs += 1;
    const scratch = await mkdtemp(join(await realpath(tmpdir()), "ox-changes-")), marker = crypto.randomUUID();
    try {
      await mkdir(join(scratch, "tmp"), { recursive: true });
      const secrets = (await Promise.all(secretPlaces.map(name => realpath(join(home, name)).catch(() => undefined)))).filter((path): path is string => !!path);
      const profile = sandboxProfile({ folder, scratch, home, dataRoot: await realpath(dataRoot).catch(() => dataRoot), network: false, secrets, readOnly: !writable && process.env.OPENOX_CHANGES_WRITABLE !== "1", ...writable ? { writes: writable } : {} });
      // The home folder is the scratch folder, so no configuration of the person's is read; and the common directory (where git reads its configuration, hooks and objects from) is the folder's own `.git`,
      // not the one a `commondir` file there would name, which would bring in a configuration the agent wrote.
      const run: Record<string, string> = { PATH: toolPaths(home).join(":"), HOME: scratch, TMPDIR: join(scratch, "tmp"), LANG: "C", LC_ALL: "C", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
        GIT_COMMON_DIR: join(folder, ".git"), OX_CODE_RUN: marker, ...process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {}, ...env };
      return await runSandboxed({ cwd: folder, command: `exec ${program()} ${flags} ${args} 2>/dev/null`, profile, env: run, marker, signal: signal ?? new AbortController().signal, timeoutMs: bound ?? limits().ms, head });
    } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
  };

  /** The share as it is now: gone, moved, swapped for a link, or another folder under the same id since the command ran (`place` is where the folder was then) is not found. */
  const share = async (id: string, place: string) => {
    const grant = grants().find(item => item.id === id);
    const folder = grant ? await realpath(grant.path).catch(() => undefined) : undefined;
    if (!grant || !folder || folder !== grant.path || grant.path !== place) throw new HTTPError(404, "This folder isn't shared any more");
    return { grant, folder };
  };

  /** What a reading of a folder is: what to show, and the environment that sets to nothing the filters that something other than the guarded `.git/config` defines (see `unguardedFilters`). */
  interface Reading { changes: FolderChanges; neutral: Record<string, string>;
    /** Decision 0111: what HEAD pointed to when it was read ("" for a repository with no commit yet; absent when it could not be read). */ head?: string }
  async function listing(grant: FolderGrant, folder: string, rel = ""): Promise<Reading> {
    const base: FolderChanges = { id: grant.id, folder: grant.name, ...rel ? { inside: rel } : {}, git: false, files: [], more: 0 };
    const reading = (changes: FolderChanges, neutral: Record<string, string> = {}): Reading => ({ changes, neutral });
    const inside = await git(folder, "rev-parse --is-inside-work-tree", 64);
    if (inside.timedOut) return reading({ ...base, error: "timedOut" });
    if (inside.exitCode !== 0 || inside.output.trim() !== "true") return reading(base);
    const state = limits();
    // The filters git would run: those in `.git/config` are the person's, and the agent cannot write that; a file it includes the agent can, and so can name a filter there. This reading runs nothing.
    const found = await git(folder, "config -z --show-origin --name-only --get-regexp '^filter\\..*\\.(clean|smudge|process)$'", state.listing);
    if (found.timedOut) return reading({ ...base, git: true, error: "timedOut" });
    // 1 is no such setting; anything else, or half an answer, is not known, and then nothing is shown that might be wrong.
    if (found.truncated || found.exitCode !== 0 && found.exitCode !== 1) return reading({ ...base, git: true, error: "failed" });
    const neutral = unguardedFilters(folder, found.output);
    if (!neutral) return reading({ ...base, git: true, error: "failed" });
    const status = await git(folder, "status --porcelain=v1 -z --untracked-files=all", state.listing, neutral);
    if (status.timedOut) return reading({ ...base, git: true, error: "timedOut" });
    if (!status.truncated && status.exitCode !== 0) return reading({ ...base, git: true, error: "failed" });
    const entries = parseStatus(status.output, status.truncated);
    // A repository with no commit yet has nothing to count against.
    const hasHead = entries.length > 0 && (await git(folder, "rev-parse --verify --quiet HEAD", 128)).exitCode === 0;
    // `diff-index` and not `diff`: git's `diff` refreshes the index on disk even when told not to take optional locks; the plumbing never writes it.
    const counted = async (renames: string) => hasHead ? parseNumstat((await git(folder, `diff-index --numstat -z ${renames} HEAD --`, state.listing, neutral)).output) : new Map<string, Counted>();
    const plainly = await counted("--no-renames");
    // A rename is counted as git pairs it only for a file the status calls renamed; a new file staged beside the same one gone from the folder is an add and a delete, each with its own counts.
    const paired = entries.some(entry => entry.from !== undefined) ? await counted("-M") : new Map<string, Counted>();
    const files = entries.map((entry): ChangeFile => {
      const count = (entry.from === undefined ? plainly : paired).get(entry.path);
      return { ...entry, ...count === "binary" ? { binary: true as const } : count ? { added: count.added, deleted: count.deleted } : {} };
    });
    const changes: FolderChanges = { ...base, git: true, files: files.slice(0, state.files), more: Math.max(0, files.length - state.files), ...status.truncated ? { partial: true as const } : {} };
    if (!changesCommittedEnabled()) return reading(changes, neutral);
    // Decision 0111: the branch, and where HEAD is, for the committed group (which is read once for each HEAD).
    const named = await git(folder, "symbolic-ref --short -q HEAD", 512), tip = await git(folder, "rev-parse --verify --quiet HEAD", 128);
    const branch = named.timedOut ? undefined : named.exitCode === 0 ? plain(named.output).trim() : named.exitCode === 1 ? null : undefined;
    const head = tip.timedOut ? undefined : tip.exitCode === 0 ? tip.output.trim() : tip.exitCode === 1 ? "" : undefined;
    return { changes: { ...changes, ...branch !== undefined ? { branch } : {} }, neutral, ...head !== undefined ? { head } : {} };
  }

  /** Decision 0111: the repository a command's folder is in: the nearest folder from there up to the share's root that holds a `.git`. It is read only if that is a directory (not a file or a link: a worktree or
   * a submodule, which 0108 left out) and every folder on the way is real. No `.git` on the way is the share's root, "not a repository", as before. */
  const repoOf = async (shareFolder: string, cwd: string) => {
    const parts = cwd.split("/").filter(Boolean);
    for (let depth = parts.length; depth >= 0; depth--) {
      const rel = parts.slice(0, depth).join("/"), dir = rel ? join(shareFolder, rel) : shareFolder;
      const entry = await lstat(join(dir, ".git")).catch(() => undefined);
      if (entry) return { rel, ok: entry.isDirectory() && await realpath(dir).then(real => real === dir, () => false) };
    }
    return { rel: "", ok: false };
  };
  /** Decision 0111: the repositories the latest request's commands ran in (a share and a folder inside it), in the order they first ran, each once. */
  const repositories = async (chat: number) => {
    const found = new Map<string, { id: string; name: string; place: string; rel: string; ok: boolean; root: string }>();
    for (const item of log.repos(chat)) {
      const shared = await share(item.id, item.path).catch(() => undefined);
      if (!shared) continue;
      const { rel, ok } = await repoOf(shared.folder, item.cwd), key = `${item.id}\0${rel}`;
      if (!found.has(key)) found.set(key, { id: item.id, name: item.name, place: item.path, rel, ok, root: rel ? join(shared.folder, rel) : shared.folder });
    }
    return [...found.values()];
  };
  const baseKey = (repo: { id: string; rel: string }) => `${repo.id}\0${repo.rel}`;
  /** The baseline kept for a repository, if reading it worked. */
  const baselineOf = (chat: number, repo: { id: string; rel: string }) => { const kept = log.base(chat, baseKey(repo)); return kept === failedBase ? undefined : kept; };

  /** Decision 0111: the commits since the request's baseline and the files that differ between the baseline and HEAD, read once for each HEAD (tree against tree: no filter runs and nothing is written). The baseline is a hash
   * the Host read, or "empty" for a repository that had no commit; it goes into the command text because nothing else can be in it. */
  const groups = new Map<string, CommittedChanges>();
  async function committedGroup(root: string, base: string, head: string, neutral: Record<string, string>, tip = "HEAD"): Promise<CommittedChanges | undefined> {
    if (head === base) return undefined;
    // The environment is part of the key: what a read believes (replacements, the commit graph) is not what another read, made under another environment, was told.
    const key = `${root}\0${base}\0${head}\0${tip}\0${JSON.stringify(neutral)}`, held = groups.get(key);
    if (held) return held;
    const state = limits(), tree = base === "empty" ? emptyTree : base, range = base === "empty" ? tip : `${base}..${tip}`, common = "--no-ext-diff --no-textconv";
    const failure = (error: "timedOut" | "failed"): CommittedChanges => ({ commits: [], moreCommits: 0, files: [], more: 0, error });
    const count = await git(root, `rev-list --count ${range} --`, 32, neutral);
    if (count.timedOut) return failure("timedOut");
    const total = Number(count.output.trim());
    if (count.exitCode !== 0 || !Number.isInteger(total)) return failure("failed");
    const history = await git(root, `log --no-show-signature --format=%h%x1f%s -z --max-count=${commitLimit} ${range} --`, state.listing, neutral);
    const names = await git(root, `diff-tree -r ${common} --name-status -z -M ${tree} ${tip} --`, state.listing, neutral);
    const numbers = await git(root, `diff-tree -r ${common} --numstat -z -M ${tree} ${tip} --`, state.listing, neutral);
    if ([history, names, numbers].some(run => run.timedOut)) return failure("timedOut");
    if ([history, names, numbers].some(run => !run.truncated && run.exitCode !== 0)) return failure("failed");
    const counted = parseNumstat(numbers.output);
    const files = parseTreeStatus(names.output, names.truncated).map((entry): ChangeFile => {
      const counts = counted.get(entry.path);
      return { ...entry, ...counts === "binary" ? { binary: true as const } : counts ? { added: counts.added, deleted: counts.deleted } : {} };
    });
    const commits = parseLog(history.output, history.truncated);
    const group: CommittedChanges = { commits, moreCommits: Math.max(0, total - commits.length), files: files.slice(0, state.files), more: Math.max(0, files.length - state.files), ...names.truncated ? { partial: true as const } : {} };
    groups.set(key, group);
    if (groups.size > 32) groups.delete(groups.keys().next().value!);
    return group;
  }

  /** What a file's diff shows: the first lines (bounded), a binary file said so, the control characters left out. */
  const shaped = (result: Awaited<ReturnType<typeof git>>, path: string) => {
    if (result.timedOut) throw new HTTPError(502, "Git took too long to read this file");
    // Git says 1 for a difference with --no-index; a run that was stopped for having printed enough has no code.
    if (!result.truncated && result.exitCode !== 0 && result.exitCode !== 1) throw new HTTPError(502, "Git couldn't read this file");
    if (/^Binary files .* differ$/m.test(result.output)) return { path, binary: true, cut: false, text: "" };
    const state = limits(), lines = plain(result.output).split("\n"), endsWithNewline = lines.at(-1) === "";
    if (endsWithNewline) lines.pop();
    const tooLong = lines.length > state.lines, shown = tooLong ? lines.slice(0, state.lines) : lines;
    // A diff that was cut by size may end in half a line: nothing is added to it, so that it stays within the bound.
    return { path, binary: false, cut: result.truncated || tooLong, text: `${shown.join("\n")}${shown.length && (tooLong || endsWithNewline && !result.truncated) ? "\n" : ""}` };
  };

  // One reading at a time for each folder, and its answer reused for a moment, so that screens asking together cost one run. A reading that began before a command changed state (asked, started or ended)
  // is not reused after it: the command may have written meanwhile. The one that follows waits for the one that runs, and every call that comes meanwhile shares it: at most one running and one waiting.
  const slots = new Map<string, { current?: { version: number; until: number; promise: Promise<Reading> }; next?: Promise<Reading> }>();
  const read = async (id: string, place: string, rel = "") => {
    // A share that is gone or moved is not found at once, whatever a read a moment ago found.
    const { grant, folder } = await share(id, place);
    const key = `${id}\0${place}\0${rel}`, slot = slots.get(key) ?? {}, held = slot.current, version = log.version;
    slots.set(key, slot);
    if (held && held.version === version && held.until > Date.now()) return held.promise;
    // One that has not begun yet will begin after this call, and serves it.
    if (slot.next) return slot.next;
    const begin = () => {
      slot.next = undefined;
      const now = { version: log.version, until: Infinity, promise: listing(grant, rel ? join(folder, rel) : folder, rel) };
      slot.current = now;
      now.promise.then(() => { now.until = Date.now() + limits().reuse; }, () => { if (slot.current === now) slot.current = undefined; });
      return now.promise;
    };
    if (!held || held.until !== Infinity) return begin();
    slot.next = held.promise.then(() => undefined, () => undefined).then(begin);
    return slot.next;
  };

  const hash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const baseOk = (value: string) => value === "empty" || hash.test(value);
  /** Decision 0113: how many of the files git lists as not committed are the request's: those that were not listed in this state when its first command ran in the repository, and those written since. With no list from then, every file git lists. */
  const leftByRequest = async (root: string, changes: FolderChanges, before: Dirty | undefined) => {
    if (!before) return changes.files.length + changes.more;
    let mine = changes.more;
    for (const file of changes.files) {
      if (before.files.get(file.path) !== file.status) mine += 1;
      else if (file.status !== "deleted" && await lstat(join(root, file.path)).then(info => info.mtimeMs >= before.at, () => false)) mine += 1;
    }
    return mine;
  };
  /** Decision 0113: where the branch the repository is on left the default branch (main, else master): none on the default branch itself, on a branch with nothing of its own, or when git cannot say. */
  const branchBase = async (root: string, reading: Reading) => {
    const branch = reading.changes.branch;
    if (!branch || !reading.head) return undefined;
    for (const name of ["main", "master"]) {
      if (name === branch) return undefined;
      if ((await git(root, `rev-parse --verify --quiet refs/heads/${name}`, 128, reading.neutral)).exitCode !== 0) continue;
      const base = await git(root, `merge-base ${name} HEAD`, 128, reading.neutral);
      const found = base.exitCode === 0 ? base.output.trim() : "";
      return hash.test(found) && found !== reading.head ? found : undefined;
    }
    return undefined;
  };
  /** The diff of a file that git lists as not committed. Only what git itself listed: the path is looked up, never trusted. */
  const uncommittedDiff = async (folder: string, listed: FolderChanges, neutral: Record<string, string>, path: string) => {
    const file = path && !path.includes("\0") && listed.git ? listed.files.find(item => item.path === path) : undefined;
    if (!file) throw new HTTPError(404, "That file isn't among the changes");
    if (file.binary) return { path, binary: true, cut: false, text: "" };
    // A repository inside the folder is one entry that ends with a slash: it is not a file to read.
    if (path.endsWith("/")) return { path, binary: false, cut: false, text: "" };
    const state = limits(), common = "--no-ext-diff --no-textconv --no-color -U3";
    const untracked = file.status === "untracked" || (await git(folder, "rev-parse --verify --quiet HEAD", 128)).exitCode !== 0;
    // `git diff --no-index` reads a bare "-" as the standard input, `--` or not: as a path it is "./-".
    const operand = untracked && path === "-" ? "./-" : path;
    const result = await git(folder, untracked ? `diff --no-index ${common} -- /dev/null "$OX_CHANGE_PATH"` : `diff-index -p ${common} -M HEAD -- "$OX_CHANGE_PATH"${file.from ? ' "$OX_CHANGE_FROM"' : ""}`,
      state.bytes, { ...neutral, OX_CHANGE_PATH: operand, ...file.from ? { OX_CHANGE_FROM: file.from } : {} });
    return shaped(result, path);
  };

  /** Decision 0115: how git is asked for Keep. A repository's own configuration (a file that config includes), hooks, replacement objects and commit graph are all things the agent can write, so none is believed or run:
   * a hook directory that is nowhere, the commit graph off and replacement objects off, in the environment, which beats every file. A ref or a hash is never part of a command: each goes in the environment. */
  const keepEnv: Record<string, string> = { GIT_NO_REPLACE_OBJECTS: "1", GIT_COMMITTER_NAME: "OpenOx", GIT_COMMITTER_EMAIL: "host@openox.local",
    GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.commitGraph", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "core.hooksPath", GIT_CONFIG_VALUE_1: "/dev/null" };
  type Ready = Extract<KeepPlan, { state: "ready" }>;
  /** Where a card's repository stands for Keep: every question is put to git in the sandbox, in this order, and the first answer that rules Keep out is the reason. `root` is the repository's folder and `env` the environment git was asked in when it is ready. */
  async function keepRead(repos: ReviewRepo[]): Promise<{ plan: KeepPlan; root?: string; env?: Record<string, string> }> {
    const blocked = (reason: KeepReason): { plan: KeepPlan } => ({ plan: { state: "blocked", reason } });
    if (repos.length !== 1) return blocked("several");
    const repo = repos[0]!, branch = repo.branch, to = repo.head;
    if (typeof branch !== "string" || !branch) return blocked("no_branch");
    if (branch === "main" || branch === "master") return blocked("on_main");
    if (!to || !hash.test(to) || !baseOk(repo.base) || repo.base === to) return blocked("nothing");
    const { folder } = await share(repo.id, repo.place);
    const rel = repo.inside ?? "", where = await repoOf(folder, rel);
    if (!where.ok || where.rel !== rel) return blocked("not_repo");
    const root = rel ? join(folder, rel) : folder, until = Date.now() + limits().ms;
    // The whole reading is held to the one bound: what is left of it goes to each question.
    let env = keepEnv;
    const ask = (args: string, extra: Record<string, string>, head = 4096) => git(root, args, head, { ...env, ...extra }, Math.max(500, until - Date.now()));
    // Hooks a newer git takes from configuration (`hook.<name>.event` and `.command`), from any file the configuration includes, which the agent may have been able to write: each one named is switched off, in the environment.
    const configured = await ask("config -z --name-only --get-regexp '^hook\\.'", {});
    if (configured.timedOut || configured.truncated || configured.exitCode !== 0 && configured.exitCode !== 1) return blocked("unreadable");
    const hooks = [...new Set(configured.output.split("\0").flatMap(key => { const found = /^hook\.(.+)\.[^.]+$/.exec(key); return found ? [found[1]!] : []; }))];
    env = { ...keepEnv, GIT_CONFIG_COUNT: String(2 + hooks.length), ...Object.fromEntries(hooks.flatMap((name, index) => [[`GIT_CONFIG_KEY_${index + 2}`, `hook.${name}.enabled`], [`GIT_CONFIG_VALUE_${index + 2}`, "false"]])) };
    // The default branch is main, else master; if it is there but is not an ordinary branch (a symbolic reference) it is left alone.
    let main: { name: string; at: string } | undefined;
    for (const name of ["main", "master"]) {
      const listed = await ask(`for-each-ref --format='%(refname) %(objectname) %(symref)' "refs/heads/$OX_KEEP_MAIN"`, { OX_KEEP_MAIN: name });
      if (listed.timedOut || listed.exitCode !== 0 || listed.truncated) return blocked("unreadable");
      const line = listed.output.split("\n").find(item => item.startsWith(`refs/heads/${name} `));
      if (!line) continue;
      const [, at, symbolic] = line.split(" ");
      if (!at || !hash.test(at) || symbolic) return blocked("no_main");
      main = { name, at };
      break;
    }
    if (!main) return blocked("no_main");
    /** Whether `older` is `newer` or one of its ancestors: 0 yes, 1 no, 128 one of them is not there; nothing when git did not answer. */
    const ancestor = async (older: string, newer: string) => {
      const run = await ask(`merge-base --is-ancestor "$OX_KEEP_OLDER" "$OX_KEEP_NEWER"`, { OX_KEEP_OLDER: older, OX_KEEP_NEWER: newer });
      return run.timedOut ? undefined : run.exitCode;
    };
    const inBranch = await ancestor(to, `refs/heads/${branch}`);
    if (inBranch === undefined || inBranch === null) return blocked("unreadable");
    if (inBranch !== 0) return blocked("branch_gone");
    const onMain = await ancestor(to, main.at);
    if (onMain !== 0 && onMain !== 1) return blocked("unreadable");
    if (onMain === 0) return blocked("already");
    const fastForward = await ancestor(main.at, to);
    if (fastForward !== 0 && fastForward !== 1) return blocked("unreadable");
    if (fastForward === 1) return blocked("main_moved");
    // main is the branch checked out in the folder or in another copy of it: moving it would leave those files out of step.
    const copies = await ask("worktree list --porcelain", {}, limits().listing);
    if (copies.timedOut || copies.exitCode !== 0 || copies.truncated) return blocked("unreadable");
    if (copies.output.split("\n").includes(`branch refs/heads/${main.name}`)) return blocked("checked_out");
    const group = await committedGroup(root, main.at, to, env, to).catch(() => undefined);
    if (!group || group.error) return blocked("unreadable");
    const counted = group.files.reduce((sum, file) => ({ added: sum.added + (file.added ?? 0), deleted: sum.deleted + (file.deleted ?? 0) }), { added: 0, deleted: 0 });
    return { root, env, plan: { state: "ready", main: main.name, branch, from: main.at, to, commits: group.commits, moreCommits: group.moreCommits, files: new Set(group.files.map(file => file.path)).size + group.more, ...counted } };
  }

  return {
    get runs() { return runs; },
    async mark(chat, request, where, signal) {
      if (!changesCommittedEnabled()) return;
      try {
        const { folder } = await share(where.id, where.place);
        const { rel, ok } = await repoOf(folder, where.cwd), key = baseKey({ id: where.id, rel });
        if (!ok || log.base(chat, key) !== undefined) return;
        const at = Date.now();
        // Bounded far below a command's own time, and tried once for the request and the repository: one that git is slow to answer for has no committed group, and its commands wait for this once, at most.
        const head = await git(rel ? join(folder, rel) : folder, "rev-parse --verify --quiet HEAD", 128, {}, 3_000, signal);
        const value = head.timedOut ? undefined : head.exitCode === 0 ? head.output.trim() : head.exitCode === 1 ? "empty" : undefined;
        log.setBase(chat, request, key, value === "empty" || value && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : failedBase);
        // Decision 0113 (only with its gate, so that nothing else pays for it): what is not committed already (the person's own work, or an earlier request's), so that a review card counts only what this request leaves. Within the same bound; a list that is cut or late is not kept, and the card then counts every file git lists.
        if (!reviewCardEnabled() || signal?.aborted) return;
        const listed = await new Promise<Reading | undefined>(resolve => {
          const finish = (value?: Reading) => { clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(value); };
          const stop = () => finish();
          const timer = setTimeout(stop, 3_000);
          signal?.addEventListener("abort", stop, { once: true });
          read(where.id, where.place, rel).then(finish, stop);
        });
        if (listed?.changes.git && !listed.changes.error && !listed.changes.partial && !listed.changes.more) log.setDirty(chat, request, key, { at, files: new Map(listed.changes.files.map(file => [file.path, file.status])) });
      } catch { /* the sheet then has no committed group for that repository */ }
    },
    async list(chat) {
      if (changesCommittedEnabled()) {
        // Decision 0111: an entry for each repository the commands ran in; one that cannot be read safely is said to be no repository.
        const repos = await repositories(chat);
        const folders = (await Promise.all(repos.map(async (repo): Promise<FolderChanges | undefined> => {
          if (!repo.ok) return { id: repo.id, folder: repo.name, ...repo.rel ? { inside: repo.rel } : {}, git: false, files: [], more: 0 };
          const reading = await read(repo.id, repo.place, repo.rel).catch(() => undefined);
          if (!reading) return undefined;
          const base = baselineOf(chat, repo);
          const committed = base && reading.changes.git && reading.head ? await committedGroup(repo.root, base, reading.head, reading.neutral).catch(() => undefined) : undefined;
          return { ...reading.changes, ...committed ? { committed } : {} };
        }))).filter((item): item is FolderChanges => !!item);
        if (log.repos(chat).length && !folders.length) throw new HTTPError(404, "These folders aren't shared any more");
        // Decision 0112 §2: a share's root that is no repository says nothing once a repository is shown (a model's first `git status` at the root); alone it explains an empty sheet, and one that could not be read keeps its Try again.
        return { now: Date.now(), folders: folders.some(item => item.git) ? folders.filter(item => item.git || item.inside !== undefined || item.error !== undefined) : folders };
      }
      const known = log.folders(chat);
      const folders = (await Promise.all(known.map(item => read(item.id, item.path).catch(() => undefined)))).filter((item): item is Reading => !!item).map(item => item.changes);
      if (known.length && !folders.length) throw new HTTPError(404, "These folders aren't shared any more");
      return { now: Date.now(), folders };
    },
    async diff(chat, folderID, path, options) {
      let folder: string, listed: FolderChanges, neutral: Record<string, string>;
      if (changesCommittedEnabled()) {
        // Decision 0111: the repository inside the share and the group the file is in; what the chat's commands did not run in, and what git did not list for that group, is not found.
        const scope = options?.scope ?? "uncommitted";
        if (scope !== "uncommitted" && scope !== "committed") throw new HTTPError(404, "That file isn't among the changes");
        const repo = (await repositories(chat)).find(item => item.id === folderID && item.rel === (options?.inside ?? "") && item.ok);
        if (!repo) throw new HTTPError(404, "No command of this chat ran in that folder");
        const reading = await read(repo.id, repo.place, repo.rel);
        if (scope === "committed") {
          const base = baselineOf(chat, repo);
          const committed = base && reading.changes.git && reading.head ? await committedGroup(repo.root, base, reading.head, reading.neutral) : undefined;
          const file = base && path && !path.includes("\0") ? committed?.files.find(item => item.path === path) : undefined;
          if (!base || !file) throw new HTTPError(404, "That file isn't among the changes");
          if (file.binary) return { path, binary: true, cut: false, text: "" };
          const result = await git(repo.root, `diff-tree -p --no-ext-diff --no-textconv --no-color -U3 -M ${base === "empty" ? emptyTree : base} HEAD -- "$OX_CHANGE_PATH"${file.from ? ' "$OX_CHANGE_FROM"' : ""}`,
            limits().bytes, { ...reading.neutral, OX_CHANGE_PATH: path, ...file.from ? { OX_CHANGE_FROM: file.from } : {} });
          return shaped(result, path);
        }
        folder = repo.root; listed = reading.changes; neutral = reading.neutral;
      } else {
        const known = log.folders(chat).find(item => item.id === folderID);
        if (!known) throw new HTTPError(404, "No command of this chat ran in that folder");
        folder = (await share(known.id, known.path)).folder;
        ({ changes: listed, neutral } = await read(known.id, known.path));
      }
      return uncommittedDiff(folder, listed, neutral, path);
    },
    async snapshot(chat) {
      const found: ReviewRepo[] = [];
      let commits = 0, files = 0, added = 0, deleted = 0, uncommitted = 0;
      for (const repo of (await repositories(chat)).filter(item => item.ok)) {
        const reading = await read(repo.id, repo.place, repo.rel).catch(() => undefined);
        if (!reading || !reading.changes.git || reading.changes.error || reading.head === undefined) continue;
        const base = baselineOf(chat, repo), head = reading.head;
        const group = base && head ? await committedGroup(repo.root, base, head, reading.neutral).catch(() => undefined) : undefined;
        const counted = group && !group.error ? group : undefined, left = await leftByRequest(repo.root, reading.changes, log.dirty(chat, baseKey(repo)));
        if (!counted && !left) continue;
        found.push({ id: repo.id, folder: repo.name, place: repo.place, ...repo.rel ? { inside: repo.rel } : {}, ...reading.changes.branch !== undefined ? { branch: reading.changes.branch } : {}, base: base ?? "", head: head || null });
        if (counted) {
          commits += counted.commits.length + counted.moreCommits;
          files += new Set(counted.files.map(file => file.path)).size + counted.more;
          for (const file of counted.files) { added += file.added ?? 0; deleted += file.deleted ?? 0; }
        }
        uncommitted += left;
      }
      return found.length ? { repos: found, commits, files, added, deleted, uncommitted } : undefined;
    },
    async review(repos, range) {
      const folders: FolderChanges[] = [];
      let canBranch = false;
      for (const repo of repos) {
        const shared = await share(repo.id, repo.place).catch(() => undefined);
        if (!shared) continue;
        const rel = repo.inside ?? "", where = await repoOf(shared.folder, rel);
        if (!where.ok || where.rel !== rel) { folders.push({ id: repo.id, folder: repo.folder, ...rel ? { inside: rel } : {}, git: false, files: [], more: 0 }); continue; }
        const reading = await read(repo.id, repo.place, rel).catch(() => undefined);
        if (!reading) continue;
        const root = rel ? join(shared.folder, rel) : shared.folder, branched = await branchBase(root, reading);
        if (branched) canBranch = true;
        const kept = repo.head !== null && baseOk(repo.base) && hash.test(repo.head) && repo.base !== repo.head;
        const committed = range === "branch" && branched ? await committedGroup(root, branched, reading.head!, reading.neutral).catch(() => undefined)
          : kept ? await committedGroup(root, repo.base, repo.head!, reading.neutral, repo.head!).catch(() => undefined) : undefined;
        folders.push({ ...reading.changes, ...committed ? { committed } : {} });
      }
      if (repos.length && !folders.length) throw new HTTPError(404, "These folders aren't shared any more");
      return { now: Date.now(), canBranch, folders };
    },
    async reviewDiff(repos, folderID, path, options) {
      const repo = repos.find(item => item.id === folderID && (item.inside ?? "") === (options.inside ?? ""));
      if (!repo) throw new HTTPError(404, "That folder isn't in this review");
      const scope = options.scope ?? "uncommitted";
      if (scope !== "uncommitted" && scope !== "committed") throw new HTTPError(404, "That file isn't among the changes");
      const { folder } = await share(repo.id, repo.place);
      const rel = repo.inside ?? "", where = await repoOf(folder, rel);
      if (!where.ok || where.rel !== rel) throw new HTTPError(404, "That folder isn't in this review");
      const root = rel ? join(folder, rel) : folder, reading = await read(repo.id, repo.place, rel);
      if (scope === "uncommitted") return uncommittedDiff(root, reading.changes, reading.neutral, path);
      const branched = options.range === "branch" ? await branchBase(root, reading) : undefined;
      const base = branched ?? repo.base, end = branched ? reading.head : repo.head, tip = branched ? "HEAD" : end ?? "";
      const known = !!end && baseOk(base) && hash.test(end) && base !== end;
      const group = known ? await committedGroup(root, base, end, reading.neutral, tip) : undefined;
      const file = known && path && !path.includes("\0") ? group?.files.find(item => item.path === path) : undefined;
      if (!file) throw new HTTPError(404, "That file isn't among the changes");
      if (file.binary) return { path, binary: true, cut: false, text: "" };
      const result = await git(root, `diff-tree -p --no-ext-diff --no-textconv --no-color -U3 -M ${base === "empty" ? emptyTree : base} ${tip} -- "$OX_CHANGE_PATH"${file.from ? ' "$OX_CHANGE_FROM"' : ""}`,
        limits().bytes, { ...reading.neutral, OX_CHANGE_PATH: path, ...file.from ? { OX_CHANGE_FROM: file.from } : {} });
      return shaped(result, path);
    },
    async keepPlan(repos) { return (await keepRead(repos)).plan; },
    async keepMove(repos, from) {
      const { plan, root, env } = await keepRead(repos);
      if (plan.state === "blocked") throw keepRefusal(plan.reason);
      const ready: Ready = plan;
      // Where main stood when the person looked is where it must still stand; git checks it again as it moves it.
      if (ready.from !== from) throw keepRefusal("changed");
      const at = async () => {
        try {
          const listed = await git(root!, `for-each-ref --format='%(refname) %(objectname) %(symref)' "refs/heads/$OX_KEEP_MAIN"`, 4096, { ...env, OX_KEEP_MAIN: ready.main });
          return listed.exitCode === 0 && !listed.timedOut ? listed.output.split("\n").find(line => line.startsWith(`refs/heads/${ready.main} `))?.split(" ")[1] : undefined;
        } catch { return undefined; }
      };
      // The move may write refs and their logs and nothing else in the repository.
      const moved = await git(root!, `update-ref -m "$OX_KEEP_NOTE" "refs/heads/$OX_KEEP_MAIN" "$OX_KEEP_TO" "$OX_KEEP_FROM"`, 4096,
        { ...env, OX_KEEP_NOTE: `OpenOx keep: ${ready.branch}`, OX_KEEP_MAIN: ready.main, OX_KEEP_TO: ready.to, OX_KEEP_FROM: ready.from }, undefined, undefined, [join(root!, ".git/refs"), join(root!, ".git/logs")]).catch(() => undefined);
      // A run that was cut short or failed may still have moved main, and one that finished is believed: main is read again (three tries) before anything is said of it. "Nothing was changed" is said only of a main found where it was.
      let now: string | undefined;
      for (let tries = 0; tries < 3 && now === undefined; tries++) now = await at();
      const done = { main: ready.main, branch: ready.branch, from: ready.from, to: ready.to, commits: ready.commits.length + ready.moreCommits };
      if (now === ready.to || now === undefined && moved?.exitCode === 0 && !moved.timedOut) return done;
      if (now === ready.from) throw keepRefusal(moved?.timedOut ? "unreadable" : "failed");
      throw keepRefusal(now === undefined ? "unsure" : "changed");
    },
  };
}
