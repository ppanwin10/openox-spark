import type { Fixture } from "./model-browser";
import { macApp } from "./agent-turns";
import { shells } from "../../../../../../apps/linux/src/vm/terminal-place";

/** Terminal with GitHub Copilot's command line in it, as it stands there: a rule, its box, a rule and a row about itself. `mark`: its box in the mode for screen readers, or without. */
export async function agentIn(f: Fixture, { mark = "Start of Prompt Indicator", columns = 213, program = "copilot", most = 60 } = {}) {
  const mac = await macApp(f), rows = columns - 26, state = { draft: "", log: ["● Done with the list."], foot: " Interactive · Manual Approval · @ files/sessions", above: " ~/work/site [⎇ main]", ask: "", title: `site — ⠂ Fix the list - GitHub Copilot — node ◂ ${program} --allow-all — ${columns}×59`, front: program as string | undefined, sent: [] as string[], hidden: 0 };
  const wide = (letter: string) => /[\u1100-\uffdc]/.test(letter) ? 2 : 1;
  const wrapped = (text: string) => { const lines = [""]; let width = 0; for (const letter of text) { if (letter === "\n" || width + wide(letter) > rows) { lines.push(""); width = 0; } if (letter !== "\n") { lines[lines.length - 1] += letter; width += wide(letter); } } return lines; };
  const screen = () => {
    if (state.ask) return [...state.log, state.ask].join("\n");
    const box = wrapped(state.draft), shown = box.slice(-most); state.hidden = box.length - shown.length;
    return [...state.log, "", state.above, "─".repeat(columns), ...shown.map((line, index) => index ? `${" ".repeat(26)}${line}` : `${mark} ${line}`.trimEnd()), "─".repeat(columns), `${state.foot}${" ".repeat(20)}GPT`].join("\n");
  };
  Object.defineProperty(mac, "text", { get: screen, set: () => {}, configurable: true });
  Object.defineProperty(mac, "window", { get: () => state.title, set: () => {} });
  mac.before = () => {
    const last = mac.commands.at(-1)!;
    if (last.op !== "act" || mac.app.bundleID !== "com.apple.Terminal") return;
    if (last.action === "type") state.draft += last.text!;
    else if (last.key === "Control+u") state.draft = "";
    else if (last.key === "Enter" || last.key === "Control+q") { state.sent.push(state.draft); state.log.push(`● ${state.draft.slice(0, 40)}`); state.draft = ""; }
  };
  return { mac, state };
}
/** While `run` goes on, these are the programs that have the keyboard in the tabs of Terminal. */
export const running = async <T>(programs: Awaited<ReturnType<typeof shells.programs>>, run: () => Promise<T>) => { const before = shells.programs; shells.programs = async () => programs; try { return await run(); } finally { shells.programs = before; } };
