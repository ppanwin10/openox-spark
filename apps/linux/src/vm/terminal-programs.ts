import { asksForChoice } from "./terminal-screen";

/** Decision 0303: agent programs that take messages in a box at the foot of a terminal, by the name they run under, and the keys that send what is in it. */
const programs = { copilot: { name: "GitHub Copilot", keys: ["Enter", "Control+q"] }, claude: { name: "Claude Code", keys: ["Enter"] }, codex: { name: "Codex", keys: ["Enter", "Tab"] }, gemini: { name: "Gemini", keys: ["Enter", "Tab"] } } as const;
export type Program = keyof typeof programs;
export const agentPrograms = Object.keys(programs) as Program[];
const isProgram = (name: string | undefined): name is Program => name !== undefined && Object.hasOwn(programs, name);
export const programName = (program: string) => isProgram(program) ? programs[program].name : program;
export const sendsIn = (program: Program, key: string) => (programs[program].keys as readonly string[]).includes(key);
export const sendKeys: ReadonlySet<string> = new Set(Object.values(programs).flatMap(program => program.keys));

/** Whether a title ends as Terminal writes it, with what runs there and the size. */
export const saysProgram = (title: string) => { const parts = title.split(" — "); return parts.length > 1 && /^\d+×\d+$/.test(parts.at(-1)!.trim()); };
/** Whether what runs in the front tab shows another session's or computer's screen, so that the title doesn't say what is in it. */
export const showsAnother = (title: string) => saysProgram(title) && title.split(" — ").at(-2)!.split("◂").some(part => /^(?:tmux|screen|ssh|mosh(?:-client)?|zellij)$/.test(part.trim().split(/\s+/)[0]!.split("/").at(-1)!));
/** The program in a Terminal window's front tab, from the end of its title, which Terminal writes itself: "… — node ◂ copilot --allow-all — 213×59". What stands before that is the program's own. */
export function programIn(title: string): Program | undefined {
  if (!saysProgram(title)) return undefined;
  return title.split(" — ").at(-2)!.split("◂").map(part => part.trim().split(/\s+/)[0]!.split("/").at(-1)).find(isProgram);
}
/** The end of a window's title, which names the program and doesn't change while it works. */
export const titleEnd = (title: string) => { const parts = title.split(" — "); return parts.length < 2 ? undefined : ` — ${parts.slice(-2).join(" — ")}`; };
/** The program a process is, from its command line: by itself, or as what a runtime runs. */
export function programOf(command: string): Program | undefined {
  const [first = "", second = ""] = command.trim().split(/\s+/).map(word => word.split("/").at(-1)!.replace(/\.[cm]?js$/, ""));
  return isProgram(first) ? first : /^(?:node|bun|deno)$/.test(first) && isProgram(second) ? second : undefined;
}

const line = /^\s*[─━═]{10,}\s*$/u, top = /^\s*╭[─━═]{8,}╮\s*$/u, bottom = /^\s*╰[─━═]{8,}╯\s*$/u;
/** What stands in the box for messages at the foot of the screen, between two lines or in a frame, and over how many rows. Undefined where there is none, and where its words wouldn't be a message: a line for the shell, which
 * only the row below says, a question, or a list from which the key would pick. */
export function boxIn(screen: string): { text: string; rows: number; /** Its rows as they stand there, with its two lines. */ block: string } | undefined {
  const rows = screen.trimEnd().split("\n"), foot = rows.findLastIndex(row => line.test(row) || bottom.test(row));
  if (foot < 2 || rows.length - foot > 5) return undefined;
  const framed = bottom.test(rows[foot]!), head = rows.slice(0, foot).findLastIndex(row => framed ? top.test(row) : line.test(row));
  if (head < 0 || foot - head < 2) return undefined;
  const inside = rows.slice(head + 1, foot).map(row => framed ? row.replace(/^\s*[│┃]\s?/u, "").replace(/\s*[│┃]\s*$/u, "") : row), first = /^(?:Start of Prompt Indicator|[❯›>])(?:\s(.*))?$/u.exec(inside[0]!.trimEnd());
  if (!first || inside.slice(1).some(row => row.trim() && !/^\s{2}/.test(row))) return undefined;
  const below = rows.slice(foot + 1).join("\n"), above = rows.slice(Math.max(0, head - 9), head);
  if (/\b(?:shell|bash)\b/i.test(below) || asksForChoice(below) || above.some(row => /^\s*(?:Current selection:|┃)/u.test(row))) return undefined;
  return { text: [first[1] ?? "", ...inside.slice(1)].join(""), rows: inside.length, block: rows.slice(head, foot + 1).join("\n") };
}
const bare = (text: string) => text.replace(/\s+/gu, "");
/** Whether the box holds these words and nothing else. With more than three rows it may show only the end of what is in it: then it has to have been empty before them (`fresh`). */
export const holds = (box: { text: string; rows: number }, typed: string, fresh: boolean) => {
  const shown = bare(box.text), meant = bare(typed);
  return meant.length > 0 && (box.rows <= 3 ? shown === meant : fresh && (shown === meant || shown.length > 40 && meant.endsWith(shown)));
};
/** The bare answer to something the program may have asked. The person says that themselves. */
const answers = /^(?:\d{1,3}|y|n|yes|no|ok|okay|sure|yep|yeah|go|go ahead|do it|proceed|continue|approved?|allow|accept|confirm(?:ed)?|always|是|是的|好|好的|好吧|行|可以|对|嗯|确认|同意|批准|允许|接受|继续|不|不用|不要|否|取消)[\s.!,。！，、]*$/iu;
/** Whether these are words to someone: not a command of the program ("/clear"), a line for the shell ("!ls"), work given away ("& fix it"), or only a yes. */
export const isMessage = (text: string) => /^[\p{L}\p{N}【「『“"'《〈（(\[*-]/u.test(text.trim()) && !answers.test(text.trim());
