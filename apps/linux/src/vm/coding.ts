import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { OxError, type FunctionCall, type FunctionHandler } from "@openox/agent/linux";
import type { FolderGrant } from "./folders";
import type { VMContext } from "./context";
import type { CommandLog } from "../command-log";
import { Approvals, recordApproval } from "./approvals";
import { FunctionApprovals } from "./skills-approval";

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
 * directory can't be renamed, moved aside or pointed elsewhere; hook runners; editor, shell-environment and package-manager files that start things). Patterns are matched against the whole path.
 * The git directory's own `hooks` and `config` are guarded by name only where they are the git directory's (a branch or tag may be called hooks or config: those are files under `.git/refs`). */
export const guardedWrites = [
  String.raw`\.git$`, String.raw`\.git/hooks(/|$)`, String.raw`\.git/config(\.worktree)?$`, String.raw`\.git/(modules|worktrees|info)(/|$)`, String.raw`/\.gitmodules$`,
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

export interface SandboxPlaces { folder: string; scratch: string; home: string; dataRoot: string; network: boolean; secrets?: string[] }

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
    `(allow file-write* ${subpaths([places.folder, places.scratch])})`,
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
export interface Controller { stop(): void; killNow(): Promise<void> }
export interface RunOptions { cwd: string; command: string; profile: string; env: Record<string, string>; marker: string; signal: AbortSignal; timeoutMs: number; register?: (controller: Controller) => () => void;
  /** Decision 0103: each piece of output as it arrives, for the Run card; it changes nothing about the result. */
  onOutput?: (chunk: Buffer) => void }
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
    let kept = 0, total = 0, stopped = false, timedOut = false, flooded = false, ended = false, escalation: ReturnType<typeof setTimeout> | undefined;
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
    const controller: Controller = { stop: () => { stopped = true; stop(); }, killNow: async () => { stopped = true; clearTimeout(escalation); await sweep("SIGKILL"); } };
    const unregister = options.register?.(controller);
    const onAbort = () => { stopped = true; stop(); };
    options.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    const take = (chunk: Buffer) => {
      total += chunk.length; chunks.push(chunk); kept += chunk.length;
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
        const { output, truncated } = tail(chunks, total);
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
export function codingModule(context: VMContext, grants: () => FolderGrant[], home: string, log?: CommandLog): { handlers: Record<string, FunctionHandler>; close: () => Promise<void> } {
  const approvals = FunctionApprovals.for(context.paths.state), policies = Approvals.for(context.paths.state);
  const slots = new Slots(hostSlots), turns = new Map<number, Promise<unknown>>(), running = new Set<Controller>();
  const dataRoot = resolve(context.paths.root, "..", "..", "..");
  const chat = <T>(id: number, work: () => Promise<T>): Promise<T> => {
    const next = (turns.get(id) ?? Promise.resolve()).catch(() => {}).then(work), tail = next.catch(() => {});
    turns.set(id, tail);
    void tail.then(() => { if (turns.get(id) === tail) turns.delete(id); });
    return next;
  };

  const folderOf = async (call: FunctionCall) => {
    const grant = grants().find(item => item.id === call.args.folder);
    if (!grant) throw new OxError("not_found", "That folder isn't shared with the agent.", "List mounts/ with ox.fs.list to see the shared folders and use one's id.");
    if (grant.access !== "readWrite") throw new OxError("permission_denied", `${grant.name} is shared read-only; ask the user to allow editing in Settings, Folders.`, "Do not try another way to run commands there.");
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

  return { handlers: {
    "ox.code.run": async call => {
      await allowed(call);
      const command = String(call.args.command), seconds = Math.min(1_800, Math.max(1, Number(call.args.timeoutSeconds ?? defaultSeconds))), network = call.args.network === true;
      // One command at a time in a chat, cards included, so the person is asked about one at a time.
      return call.untimed(() => chat(call.conversationId, async () => {
        const { grant, inside } = await allowed(call);
        // Decision 0103: the Run card hears of the command from the moment it is asked for, and drops it if it never runs.
        const card = log?.ask(call.conversationId, policies.requestOf(call) ?? "", { purpose: String(call.args.purpose ?? ""), folder: grant.name, ...inside ? { inside } : {}, command });
        try {
          await approvals.require(call, { action: "ox.code.run", title: "Run a command", detailLimit: 32_768, args: { purpose: call.args.purpose, folder: grant.name, ...inside ? { in: inside } : {}, command },
            disclosure: `This runs in ${grant.name}${inside ? `/${inside}` : ""}, in a sandbox that can only change that folder.` });
          if (network) {
            // Never remembered and not a setting: each command that may use the internet is asked about, with its words.
            const answer = await call.ask({ kind: "approval", title: "Use the internet for a command", options: ["Approve", "Deny"],
              body: `This command may use the internet and reach services on this computer (installs, downloads, git push, a local server). It still can only change ${grant.name}.`,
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
            const scratch = await mkdtemp(join(await realpath(tmpdir()), "ox-code-")), marker = crypto.randomUUID();
            try {
              await mkdir(join(scratch, "tmp"), { recursive: true });
              const secrets = (await Promise.all(secretPlaces.map(name => realpath(join(home, name)).catch(() => undefined)))).filter((path): path is string => !!path);
              const profile = sandboxProfile({ folder, scratch, home, dataRoot: await realpath(dataRoot).catch(() => dataRoot), network, secrets });
              const env: Record<string, string> = { PATH: toolPaths(home).join(":"), HOME: scratch, TMPDIR: join(scratch, "tmp"), LANG: "en_US.UTF-8", CI: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0",
                GIT_AUTHOR_NAME: "OpenOx agent", GIT_AUTHOR_EMAIL: "agent@openox.local", GIT_COMMITTER_NAME: "OpenOx agent", GIT_COMMITTER_EMAIL: "agent@openox.local", npm_config_update_notifier: "false",
                OX_CODE_RUN: marker, ...process.env.DEVELOPER_DIR ? { DEVELOPER_DIR: process.env.DEVELOPER_DIR } : {} };
              context.logs.info("code", `run folder=${now.id} network=${network} seconds=${seconds}`);
              card?.started();
              const result = await runSandboxed({ cwd, command, profile, env, marker, signal: call.signal, timeoutMs: seconds * 1_000, register: controller => { running.add(controller); return () => running.delete(controller); },
                ...card ? { onOutput: chunk => card.output(chunk) } : {} });
              card?.ended(result);
              context.logs.info("code", `done folder=${now.id} exit=${result.exitCode} stopped=${!!result.stopped} timedOut=${!!result.timedOut} ms=${result.durationMs}`);
              return result;
            } finally { await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
          }, call.signal);
        } catch (error) { card?.dropped(); throw error; }
      }));
    },
  }, close: async () => { await Promise.all([...running].map(controller => controller.killNow())); } };
}
