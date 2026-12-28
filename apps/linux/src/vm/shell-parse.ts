/** Decision 0298: a line as a shell reads it: every command in it, with what each word is as far as the line itself says. What can't be read for certain throws `Unreadable`. */
import { homedir } from "node:os";

/** `globs`: the shell itself looks for names that fit it. `may`: for each part the shell fills in, the words it can only be, where the line says so. */
export type Word = { text: string; sure: boolean; globs?: boolean; may?: (Word[] | undefined)[] };
export type Simple = { words: Word[]; sets: string[]; writes: Word[]; adds: Word[]; from: Word[]; uses: string[]; joined: boolean };
export class Unreadable extends Error {}

/** Stands for what the shell fills in as it runs. */
export const filled = "\ufffc";
const opens = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "time", "{", "always"]), closes = new Set(["fi", "done", "}"]);
const strange = new Set(["case", "esac", "select", "function", "coproc", "repeat", "foreach", "in"]);

/** A word with choices in braces is every one of them, as the shell makes it. */
function expand(word: Word, room = { left: 200 }): Word[] {
  const found = word.globs ? /\{([^{}]*,[^{}]*)\}/.exec(word.text) : null;
  if (!found) return [word];
  return found[1]!.split(",").flatMap(choice => {
    if (!room.left--) throw new Unreadable();
    const text = word.text.slice(0, found.index) + choice + word.text.slice(found.index + found[0].length), open = text.includes(filled);
    return expand({ text, sure: !open, ...open && word.may ? { may: word.may } : {}, ...text && /[*?[{]/.test(text) ? { globs: true } : {} }, room);
  });
}
/** Every command in a line, with those inside $(…), `…`, (…) and loops. */
export function commandsIn(source: string): Simple[] {
  const line = source.replace(/\r\n?/g, "\n"), found: Simple[] = [], known = new Map<string, string>(), loops = new Map<string, Word[]>();
  if (/[\x00-\x08\x0b-\x1f\x7f\x85\u2028\u2029]|\p{Cf}/u.test(line) || /^\s*\^/.test(line)) throw new Unreadable();
  // A name set twice, or by a loop or `read`, may hold either value.
  const once = (name: string) => (line.match(new RegExp(`(?<![\\w$])${name}\\+?=`, "g")) ?? []).length === 1 && !new RegExp(`\\b(?:for|read)\\b[^;\\n]*\\b${name}\\b`).test(line);
  // Between backticks a backslash is read twice, so that what looks quoted may run.
  let at = 0, ticks = 0;
  const fail = (): never => { throw new Unreadable(); };
  const space = () => { while (line[at] === " " || line[at] === "\t" || line[at] === "\\" && line[at + 1] === "\n") at += line[at] === "\\" ? 2 : 1; };

  const list = (close: string) => {
    let joined = false;
    for (;;) {
      space();
      const char = line[at];
      if (char === undefined) return close ? fail() : undefined;
      if (char === close) { at++; return; }
      if (line.startsWith("&&", at)) { at += 2; joined = true; continue; }
      if (";&|\n".includes(char) && !/^&>/.test(line.slice(at, at + 2))) { at++; joined = false; continue; }
      if (char === ")" || char === "`") fail();
      if (char === "(") { if (line[at + 1] === "(") fail(); at++; list(")"); joined = false; continue; }
      command(close, joined);
    }
  };
  const fill = (into: { sure: boolean; uses: string[]; may?: (Word[] | undefined)[] }): string => {
    const rest = line.slice(at), open = (words?: Word[]) => { into.sure = false; (into.may ??= []).push(words); return filled; };
    if (/^\$(?:['"]|\[)/.test(rest)) fail();
    if (rest.startsWith("$((")) {
      const end = rest.indexOf("))");
      if (end < 0 || /[`]|\$\(/.test(rest.slice(3, end))) fail();
      at += end + 2; return open([{ text: "0", sure: true }]);
    }
    if (rest.startsWith("$(")) { at += 2; list(")"); return open(); }
    const named = /^\$(?:([A-Za-z_]\w*)|\{#?([A-Za-z_]\w*)([^{}()`$]*)\}|[\d@*#?$!-])/.exec(rest);
    if (!named) { if (rest.startsWith("${")) fail(); at++; return "$"; }
    at += named[0].length;
    const name = named[1] ?? named[2];
    if (name) into.uses.push(name);
    if (name && !named[3] && !named[0].startsWith("${#") && known.has(name)) return known.get(name)!;
    return open(name && !named[3] ? loops.get(name) : undefined);
  };
  const read = (uses: string[], close: string): Word & { bare: boolean; set?: string } => {
    const start = at, word = { text: "", sure: true, bare: true, uses } as Word & { bare: boolean; uses: string[]; set?: string };
    for (;;) {
      const char = line[at];
      if (char === undefined || " \t\n;|)".includes(char) || char === "&") break;
      if ((char === "<" || char === ">") && !(at === start && line[at + 1] === "(")) break;
      if (char === "<" || char === ">") { at += 2; list(")"); word.sure = false; (word.may ??= []).push([]); word.text += filled; continue; }
      if (char === "(") fail();
      if (char === "`") { if (close === "`") break; at++; ticks++; list("`"); ticks--; word.sure = false; (word.may ??= []).push(undefined); word.text += filled; continue; }
      if (char === "'") { const end = line.indexOf("'", at + 1); if (end < 0) fail(); word.text += line.slice(at + 1, end); word.bare = false; at = end + 1; continue; }
      if (char === '"') {
        word.bare = false;
        for (at++; line[at] !== '"';) {
          const inner = line[at];
          if (inner === undefined) fail();
          if (inner === "\\") { if (ticks) fail(); const next = line[at + 1]; word.text += next !== undefined && '$`"\\'.includes(next) ? next : next === "\n" ? "" : `\\${next ?? ""}`; at += 2; }
          else if (inner === "$") word.text += fill(word);
          else if (inner === "`") { if (close === "`") fail(); at++; ticks++; list("`"); ticks--; word.sure = false; (word.may ??= []).push(undefined); word.text += filled; }
          else if (inner === "!" && !/[\s="]/.test(line[at + 1] ?? " ")) fail();
          else { word.text += inner; at++; }
        }
        at++; continue;
      }
      if (char === "\\") { if (ticks) fail(); const next = line[at + 1]; if (next === undefined) fail(); if (next !== "\n") { word.text += next; word.bare = false; } at += 2; continue; }
      if (char === "$") { word.text += fill(word); continue; }
      if (char === "!" && !/[\s=]/.test(line[at + 1] ?? " ") || char === "#" && at === start || char === "=" && at === start && /[a-z]/i.test(line[at + 1] ?? "")) fail();
      if ("*?[{".includes(char)) word.globs = true;
      if (char === "=" && word.set === undefined && word.bare && /^[A-Za-z_]\w*\+?$/.test(word.text)) word.set = word.text.replace("+", "");
      word.text += char; at++;
    }
    return at === start ? fail() : word;
  };
  const redirect = (into: Simple, close: string) => {
    const match = /^(?:\d*|&)(>>|>\||>&|<<<|<<|<&|<>|>|<)/.exec(line.slice(at));
    if (!match || (match[1] === "<" || match[1] === ">") && line[at + match[0].length] === "(") return false;
    if (match[1] === "<<") fail();
    at += match[0].length;
    const copied = /^[&]/.test(match[1]![1] ?? "") ? /^\s*(?:\d+|-)(?![\w.])/.exec(line.slice(at)) : null;
    if (copied) { at += copied[0].length; return true; }
    space();
    (match[1] === ">>" ? into.adds : match[1]!.startsWith(">") || match[1] === "<>" ? into.writes : into.from).push(...expand(read(into.uses, close)));
    return true;
  };
  const command = (close: string, joined: boolean) => {
    const simple: Simple = { words: [], sets: [], writes: [], adds: [], from: [], uses: [], joined };
    for (;;) {
      space();
      if (redirect(simple, close)) continue;
      const char = line[at];
      if (char === undefined || ";&|\n)".includes(char) || char === "`" && close === "`") break;
      const word = read(simple.uses, close);
      // zsh's short forms: what stands between these is commands, wherever they are.
      if (word.bare && /^[{}]$/.test(word.text) && simple.words.length) break;
      if (!simple.words.length) {
        if (word.set !== undefined) {
          simple.sets.push(word.set);
          if (word.sure && once(word.set)) known.set(word.set, word.text.slice(word.text.indexOf("=") + 1));
          continue;
        }
        if (word.bare && word.sure) {
          if (opens.has(word.text) || closes.has(word.text)) continue;
          if (strange.has(word.text)) fail();
          if (word.text === "[[") {
            for (;;) { space(); if (line.startsWith("]]", at)) { at += 2; break; } if (line[at] === undefined) fail(); if ("()<>&|".includes(line[at]!)) at++; else if (/`|\$\(/.test(read(simple.uses, close).text)) fail(); }
            simple.words.push({ text: "[[", sure: true });
            continue;
          }
          if (word.text === "for") {
            space();
            const name = read(simple.uses, close).text, through: Word[] = [];
            if (!/^[A-Za-z_]\w*$/.test(name)) fail();
            space();
            if (/^in\s/.test(line.slice(at))) { at += 2; for (space(); line[at] !== undefined && !";\n".includes(line[at]!); space()) { const next = read(simple.uses, close); if (next.bare && next.text === "{") break; through.push(...expand(next)); } }
            // Used again elsewhere, it could hold something else.
            if (through.length && through.every(word => word.sure) && (line.match(new RegExp(`\\b(?:for|read)\\b[^;\\n]*\\b${name}\\b|(?<![\\w$])${name}\\+?=`, "g")) ?? []).length === 1) loops.set(name, through);
            break;
          }
        }
      }
      simple.words.push(...expand({ text: word.text, sure: word.sure, ...word.globs ? { globs: true } : {}, ...word.may ? { may: word.may } : {} }));
    }
    if (simple.words.length || simple.sets.length || simple.writes.length || simple.adds.length || simple.from.length || simple.uses.length) found.push(simple);
  };
  list("");
  return found;
}

export const list = (text: string) => new Set(text.split(/\s+/));
/** What stands before another command. Of its options, these take a word of their own. */
export const wraps = new Map(Object.entries({ command: "", builtin: "", nohup: "", noglob: "", nice: "n", timeout: "sk", gtimeout: "sk", env: "u", stdbuf: "ioe", xargs: "nPILsEJRSda" }));
const bins = /^(?:\/usr(?:\/local)?|\/opt\/homebrew)?\/s?bin\/[^/]+$/;
export type Args = Word[];
export const texts = (args: Args) => args.map(word => word.text);
export const none = (pattern: RegExp) => (args: Args) => !texts(args).some(text => pattern.test(text));
export const first = (allowed: string) => { const names = list(allowed); return (args: Args) => names.has(args[0]?.text ?? ""); };
/** Nothing the shell fills in could turn into an option here. */
export const plain = (args: Args) => args.every(word => word.sure || !word.text.startsWith(filled) || word.text.length > 1);
export const sure = (args: Args) => args.every(word => word.sure);
export const operands = (args: Args) => { const end = args.findIndex(word => word.text === "--"); return [...(end < 0 ? args : args.slice(0, end)).filter(word => !word.text.startsWith("-") || word.text === "-"), ...end < 0 ? [] : args.slice(end + 1)]; };
export type Run = { program: string; args: Args; fed: boolean };
/** The program a command runs, after what only stands before it. */
export function runOf(simple: Simple): Run | undefined {
  let words = simple.words, fed = false;
  for (;;) {
    const head = words[0];
    if (!head?.sure || /[*?[\]]/.test(head.text) && head.text !== "[" && head.text !== "[[" || head.text.includes("/") && !bins.test(head.text)) return undefined;
    const name = head.text.split("/").at(-1)!, values = wraps.get(name);
    if (values === undefined || name === "command" && /^-[vV]$/.test(words[1]?.text ?? "")) {
      if (/^python[\d.]*$/.test(name) && words[1]?.text === "-m" && words[2]?.sure) return { program: words[2].text, args: words.slice(3), fed };
      return { program: name === "command" ? "which" : name, args: words.slice(1), fed };
    }
    let at = 1;
    for (; words[at]; at++) {
      const text = words[at]!.text;
      if (name === "env" && /^[A-Za-z_]\w*=/.test(text)) { simple.sets.push(text.split("=")[0]!); continue; }
      if (/timeout$/.test(name) && /^\d+(?:\.\d+)?[smhd]?$/.test(text)) continue;
      if (!text.startsWith("-")) break;
      if (/^-[A-Za-z]$/.test(text) && values.includes(text[1]!)) at++;
    }
    if (name === "xargs") fed = true;
    if (!words[at]) return { program: name === "xargs" ? "echo" : name, args: [], fed };
    words = words.slice(at);
  }
}
export const home = homedir(), short = (path: string) => path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
/** A path as written, from the folder the line went to first; undefined where that can't be told. */
export function pathOf(word: Word, place: string | undefined) {
  if (!word.sure && !word.text.replaceAll(filled, "").includes("/")) return undefined;
  if (word.text.includes(filled)) return undefined;
  const whole = /^[~/]/.test(word.text) ? short(word.text) : place === undefined ? undefined : `${place}/${word.text}`;
  if (whole === undefined || /^~[^/]/.test(whole)) return undefined;
  const parts: string[] = [], root = whole.startsWith("~") ? "~" : "";
  for (const part of whole.slice(root.length).split("/")) { if (!part || part === ".") continue; if (part === "..") { if (!parts.length) return undefined; parts.pop(); } else parts.push(part); }
  return `${root}/${parts.join("/")}`.replace(/(.)\/$/, "$1");
}
export const parentOf = (path: string) => path.includes("/") && path !== "/" && path !== "~" ? path.slice(0, path.lastIndexOf("/")) || "/" : undefined;
