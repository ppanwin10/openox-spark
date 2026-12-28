/** Decision 0297: what a terminal shows, read by its text alone: whether a program asks something there, and what stands on the line someone types on. */

const terminals = new Set(["com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "dev.warp.Warp", "com.mitchellh.ghostty", "net.kovidgoyal.kitty",
  "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "org.tabby"]);
/** Whether an app's name or bundle ID is a terminal's. */
export const isTerminalName = (name?: string | null) => !!name && (terminals.has(name) || /^(?:terminal|终端|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|tabby)$/i.test(name));

const confirmed = /[[(]\s*(?:(?:y|yes)\/(?:n|no)|(?:n|no)\/(?:y|yes))(?:\/[^\])\n]{1,40})?\]?[\])]|\?\s*[[(](?:y|yes)[\])]|\b(?:enter|return)\s+(?:to\s+)?(?:select|confirm|accept)\b|\benter to submit\b.*\besc\b|(?:回车|按下回车键)(?:以)?(?:选择|确认|提交)/iu;
/** Numbered rows of which one just says yes and a later one just says no. "1. Accept empty names" is a list. */
const yesOrNo = /(?:^|\n)[\s│┃|❯›>▸▶➤●]*\d{1,2}[.)]\s*(?:yes|是|好)(?=\s*(?:$|[\n│┃|,，.。(（;；:：—–-]))[^\n]*(?:\n[^\n]*){0,6}?\n[\s│┃|❯›>▸▶➤●]*\d{1,2}[.)]\s*(?:no|否|不)(?=\s*(?:$|[\n│┃|,，.。(（;；:：—–-]))/iu;
/** Rows to pick from by their number, a mark at the chosen one. A message someone sent can look the same, so this counts only at the end of the screen. */
const picking = /(?:^|\n)[\s│┃|]*[❯›▸▶➤]\s*\d{1,2}[.)]\s/u;
/** Whether a program is waiting for a choice in what a window shows. */
export const asksForChoice = (text: string) => confirmed.test(text) || yesOrNo.test(text);

const prompts = [/^\s*(?:\([^)\s]*\)\s*)?[\w.-]+@[\w.-]+[: ][^%$#]*(?<!\d)[%$#](?:\s(.*))?$/u, /^\s*[\w.-]+:\S* [\w.-]+[$#](?:\s(.*))?$/u, /^\s*(?:ba|z)?sh-?[\d.]*[%$#](?:\s(.*))?$/u,
  /^\s*➜\s+\S+(?:\s+\S+:\([^)]*\))?(?:\s+[✗✘✔±]\S*)?(?:\s+(.*))?$/u];
/** What stands after a shell's prompt on this row ("ann@mac ~ % ls"); undefined where there is none. */
export function afterShell(row: string) {
  for (const prompt of prompts) { const found = prompt.exec(row); if (found) return found[1] ?? ""; }
  return undefined;
}
/** Decision 0298: what stands at a shell's prompt at the foot of the screen, also where it goes on over more rows, with the row the prompt is on. */
export function shellLine(screen: string) {
  const rows = screen.trimEnd().split("\n").slice(-60), at = rows.findLastIndex(row => afterShell(row) !== undefined);
  return at < 0 ? undefined : { text: [afterShell(rows[at]!)!, ...rows.slice(at + 1)].join(""), rows: rows.length - at, prompt: rows[at]! };
}
/** The folder a shell's prompt names: the last part of its path, or all of it. */
export const folderShown = (row: string) => /^\s*(?:\([^)\s]*\)\s*)?[\w.-]+@[\w.-]+[: ]\s*([^%$#]*?)\s*[%$#](?:\s|$)/u.exec(row)?.[1] || /^\s*[\w.-]+:(\S+) [\w.-]+[$#](?:\s|$)/u.exec(row)?.[1] || /^\s*➜\s+(\S+)/u.exec(row)?.[1] || undefined;
/** The same after any mark that may be a prompt, for judging what Return would run. */
export const afterPrompt = (row: string) => afterShell(row) ?? /^.*?[$%#>❯➜]\s+(.*)$/u.exec(row)?.[1] ?? "";

/** Whether a row is a shell's prompt, also one that is set up in a way of its own, with nothing after it. */
export const atPrompt = (row: string) => afterShell(row) !== undefined || /(?:[$#❯➜]|(?<!\d)%)\s*$/u.test(row);
/** Whether a program asks something in these last rows. What stands above a shell's next prompt, or above the box a program takes words in, is over: it may be a message someone sent there. */
export function asksHere(rows: readonly string[]) {
  const last = rows.at(-1) ?? "", box = rows.findLastIndex(row => /^[\s│┃|]*[❯›>](?:\s|$)(?!\s*\d{1,2}[.)]\s)/u.test(row)), menu = rows.findLastIndex(row => /^[\s│┃|]*[❯›▸▶➤●]\s*\d{1,2}[.)]\s/u.test(row));
  const text = rows.slice(box > menu ? box : 0).join("\n");
  return !atPrompt(last) && (asksForChoice(text) || picking.test(text) || /[?？]\s*$/.test(last));
}
/** A question as it reads, whichever of its rows is marked and whatever has been typed after it. */
export const questionOf = (rows: readonly string[]) => rows.join("").replace(/[\s─━═┄┈╭╮╰╯┌┐└┘│┃|❯›>▸▶➤●○◉◯•*]+/gu, "");

/** What someone has on the line they type on, or in a program's box. Empty where that can't be told, because the rest of the screen changes by itself. */
export function heldLine(screen: string) {
  const rows = screen.trimEnd().split("\n").slice(-12);
  for (let row = rows.length - 1; row >= 0; row--) {
    const held = afterShell(rows[row]!) ?? /^[\s│┃|]*[❯›>➜]\s?(.*?)[\s│┃|]*$/u.exec(rows[row]!)?.[1] ?? (row === rows.length - 1 ? afterPrompt(rows[row]!) || undefined : undefined);
    if (held !== undefined) return held.trim();
  }
  return "";
}
/** Whether something else stands before `typed` on the line it was typed on, such as a draft someone left there: Return would send both. False also where that can't be told: the line isn't
 * there, or nothing on it says where it begins. */
export function joinsDraft(screen: string, typed: string) {
  const frame = /[\s─━═│┃|╭╮╰╯┌┐└┘]/u, line = [...typed].filter(char => !frame.test(char)), shown = [...screen.trimEnd().split("\n").slice(-40).join("\n")];
  const begins = (start: number) => {
    if (shown[start] !== line[0]) return false;
    for (let at = start, next = 0; next < line.length; at++) { if (at >= shown.length) return false; if (shown[at] === line[next]) next++; else if (!frame.test(shown[at]!)) return false; }
    return true;
  };
  let start = line.length ? shown.length - 1 : -1;
  while (start >= 0 && !begins(start)) start--;
  if (start < 0) return false;
  // Only a shell's prompt or a box's mark stands before a line of its own. A long draft may have filled more rows of the box, which are indented.
  const rows = shown.slice(0, start).join("").split("\n").map(row => row.replace(/[│┃|]/g, " ")), last = rows.length - 1;
  for (let row = last; row >= 0; row--) {
    const held = /^\s*(?:[❯›➜]|>{1,3})\s*(.*)$/u.exec(rows[row]!)?.[1], here = row < last ? held : afterShell(rows[row]!) ?? held ?? /^.*?[%$#❯➜✗✘]\s+(.*)$/u.exec(rows[row]!)?.[1];
    if (here !== undefined) return !!here.trim() || rows.slice(row + 1).some(more => more.trim());
    if (row < last && !rows[row]!.trim() || /^\S/.test(rows[row]!)) return false;
  }
  return false;
}
