import { homedir } from "node:os";
import { basename } from "node:path";
import { programOf, type Program } from "./terminal-programs";
import { folderShown } from "./terminal-screen";

const said = async (...command: string[]) => {
  // Otherwise names that aren't in English come as codes.
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000, env: { ...process.env, LC_ALL: "en_US.UTF-8" } });
  return new Response(child.stdout).text();
};
const rowsOf = async (tty: string) => (await said("/bin/ps", "-t", tty, "-o", "pid=,pgid=,stat=")).split("\n").flatMap(line => { const [, pid, group, stat] = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line) ?? []; return pid ? [{ pid: Number(pid), group: Number(group), front: stat!.includes("+") }] : []; });
export type Shell = { tty: string; folder: string };
export const shells = {
  /** Decision 0298: the shells that wait at their prompt in a terminal, by the terminal's process, each with its folder. */
  async waiting(terminal: number): Promise<Shell[]> {
    const rows = (await said("/bin/ps", "-axo", "pid=,ppid=,stat=,tty=,comm=")).split("\n").flatMap(line => { const [, pid, parent, state, tty, name] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line) ?? []; return pid ? [{ pid, parent: parent!, state: state!, tty: tty!, name: name! }] : []; });
    const inside = new Set([String(terminal)]);
    for (let before = 0; before !== inside.size;) { before = inside.size; for (const row of rows) if (inside.has(row.parent)) inside.add(row.pid); }
    const found = rows.filter(row => inside.has(row.pid) && row.state.includes("+") && /(?:^|[/-])(?:zsh|bash|fish|sh|ksh|tcsh|csh|dash)$/.test(row.name));
    if (!found.length) return [];
    const folders = new Map([...(await said("/usr/sbin/lsof", "-n", "-P", "-a", "-p", found.map(row => row.pid).join(","), "-d", "cwd", "-Fpn")).matchAll(/^p(\d+)\n(?:f.*\n)?n(\/.*)$/gm)].map(match => [match[1]!, match[2]!]));
    return found.flatMap(row => folders.has(row.pid) ? [{ tty: row.tty, folder: folders.get(row.pid)! }] : []);
  },
  /** Decision 0303: the agent programs that have the keyboard in a tab of this terminal. */
  async programs(terminal: number): Promise<{ tty: string; program: Program }[]> {
    const rows = (await said("/bin/ps", "-axo", "pid=,ppid=,stat=,tty=,args=")).split("\n").flatMap(line => { const [, pid, parent, state, tty, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line) ?? []; return pid ? [{ pid, parent: parent!, front: state!.includes("+"), tty: tty!, command: command! }] : []; });
    const inside = new Set([String(terminal)]);
    for (let before = 0; before !== inside.size;) { before = inside.size; for (const row of rows) if (inside.has(row.parent)) inside.add(row.pid); }
    return rows.flatMap(row => { const program = inside.has(row.pid) && row.front ? programOf(row.command) : undefined; return program ? [{ tty: row.tty, program }] : []; });
  },
  /** Decision 0299: the programs in a terminal now, by their groups. */
  async groups(tty: string): Promise<ReadonlySet<number>> { return new Set((await rowsOf(tty)).map(row => row.group)); },
  /** What has been started there since `before` was read and still runs, each program with its group; and whether the line has ended, which is when something that was there before, its shell, has the keyboard again. */
  async started(tty: string, before: ReadonlySet<number>): Promise<{ running: { pid: number; group: number }[]; ended: boolean }> {
    const rows = await rowsOf(tty);
    return { running: rows.filter(row => !before.has(row.group)).map(({ pid, group }) => ({ pid, group })), ended: rows.some(row => row.front && before.has(row.group)) };
  },
};
/** The shell with this prompt, by the folder it names; undefined where the prompt doesn't name it, or more than one could be meant. */
export async function shellAt(terminal: number, prompt: string): Promise<Shell | undefined> {
  const name = folderShown(prompt)?.replace(/^~(?=\/|$)/, homedir());
  if (!name) return undefined;
  const found = (await shells.waiting(terminal).catch(() => [])).filter(({ folder }) => name.startsWith("/") ? folder === name : basename(folder) === name);
  return new Set(found.map(({ folder }) => folder)).size !== 1 ? undefined : found.length === 1 ? found[0] : { tty: "", folder: found[0]!.folder };
}
