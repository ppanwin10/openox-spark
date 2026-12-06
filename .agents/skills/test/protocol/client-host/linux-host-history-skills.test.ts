import { expect, test } from "bun:test";
import { contentHash, HistorySkills, matching, requestRecord, scrubScript, skillProblems, type HistoryHost } from "../../../../../packages/agent/src/adapters/linux/history-skills";
import type { SkillNote } from "../../../../../packages/agent/src/adapters/linux/transcript";

// Decision 0072: what the learning pass sees of a request, the checks on a skill it writes, and which learned skills fit a request.
let id = 0;
const user = (text: string) => ({ id: ++id, kind: "pi.message", model: [{ role: "user", content: text, timestamp: id }] });
const step = (name: string, args: Record<string, unknown>, result = "{}", isError = false) => {
  const call = `call_${++id}`;
  return [{ id: ++id, kind: "pi.message", model: [{ role: "assistant", content: [{ type: "toolCall", id: call, name, arguments: args }], timestamp: id }] },
    { id: ++id, kind: "pi.message", model: [{ role: "toolResult", toolCallId: call, toolName: name, content: [{ type: "text", text: result }], isError, timestamp: id }] }];
};
const reply = (text: string) => ({ id: ++id, kind: "pi.message", model: [{ role: "assistant", content: [{ type: "text", text }], timestamp: id }] });
const recordOf = (entries: unknown[]) => requestRecord(entries as never)!;

test("History skills SK-01b a script's typed text is kept to check against and its links lose their queries; its code isn't taken for typed text", () => {
  const script = `await ox.computer.open_app({ purpose: "Open the note", app: "TextEdit" });
await ox.computer.act({ purpose: 'Add the line', action: "type", text: "call the dentist at noon" }); // it's the person's line
await ox.browser.navigate({ url: 'https://mail.google.com/mail/u/0/?q=from:ada.lovelace+invoice+4471#search' });
await ox.computer.act({ purpose: "Save it", action: "press", key: "ControlOrMeta+s" });`;
  const typed: string[] = [];
  const scrubbed = scrubScript(script, typed);
  expect(typed).toEqual(["call the dentist at noon"]);
  expect(scrubbed).toContain('text: "<text, 24 characters>"');
  expect(scrubbed).toContain('url: "https://mail.google.com/mail/u/0/"');
  expect(scrubbed).not.toContain("ada.lovelace");
  expect(scrubbed).not.toContain("it's the person's line");
  expect(scrubbed).toContain('app: "TextEdit"');
  const record = recordOf([user("Add “call the dentist at noon” to my note"), ...step("execute", { code: script }), reply("Added it.")]);
  expect(record.typed).toEqual(["call the dentist at noon"]);
  expect(record.steps[0]!.args).not.toContain("dentist");
  // A skill that keeps the script's shape with fill-ins passes; one with the person's line doesn't.
  const shape = "1. In one execute script: ox.computer.open_app({ app: \"TextEdit\" }), then ox.computer.act({ action: \"type\", text: \"{text to add}\" }) and ControlOrMeta+s.";
  expect(skillProblems({ title: "Add a line", description: "Use when…", steps: shape }, record.typed)).toEqual([]);
  expect(skillProblems({ title: "Add a line", description: "Use when…", steps: `${shape}\n2. For example "call the dentist at noon".` }, record.typed)).toEqual(["text the person typed"]);
});

test("History skills SK-01c a compaction's summary isn't the request, and the steps before and after it count", () => {
  const compaction = { id: ++id, kind: "pi.compaction", model: [{ role: "user", content: "The conversation history before this point was compacted. Ada Lovelace, 12 Analytical Engine Road", timestamp: id }] };
  const record = recordOf([user("Add eggs to my groceries note"), ...step("ox_computer_open_app", { app: "QA Notes" }), ...step("ox_computer_observe", {}), compaction,
    ...step("ox_computer_act", { action: "type", text: " and eggs" }), ...step("ox_computer_act", { action: "press", key: "Enter" }), reply("Done.")]);
  expect(record.ask).toBe("Add eggs to my groceries note");
  expect(record.real).toBe(4);
  expect(JSON.stringify(record)).not.toContain("Lovelace");
});

test("History skills SK-04b ordinary steps aren't taken for personal details: numbered steps, dates, times, prices and shortcuts", () => {
  const steps = "1. Open QA Notes.\n2. On 2026-12-06 at 12:51, check the price ($529.99) and the order of 3 items.\n3. Press ControlOrMeta+s.\n4. Steps 1, 2, 3, 4, 5, 6, 7, 8 and 9 again if needed.";
  expect(skillProblems({ title: "Check a price", description: "Use when the person asks to check a price.", steps }, [])).toEqual([]);
  expect(skillProblems({ title: "Call", description: "Use when…", steps: "Call 415-555-0134." }, [])).toEqual(["a phone number"]);
});

test("History skills SK-06b a learned skill fits by what the request is about, not by negations or helper words; Chinese requests fit by pairs of characters", () => {
  const notes = { name: "notes-add-line", description: "Use when the person asks to add a line or item to a note in QA Notes." };
  const chinese = { name: "notes-add-line-zh", description: "Use when the person asks to add a line to a note in QA Notes. 用于在 QA Notes 的笔记里加一行。" };
  expect(matching("Add a line to my groceries note in QA Notes", [notes])).toEqual([notes]);
  expect(matching("Why is my Mac not charging? Add a reminder to check the cable", [notes])).toEqual([]);
  expect(matching("Do not add anything to my calendar yet, just open Safari", [notes])).toEqual([]);
  expect(matching("在 QA Notes 的购物清单笔记里加一行：鸡蛋", [chinese])).toEqual([chinese]);
  expect(matching("今天天气怎么样", [chinese])).toEqual([]);
  // Two procedures in the same app: the one the request is about.
  const newNote = { name: "notes-new-note", description: "Use when the person asks to start a new note in QA Notes." };
  expect(matching("Add a line to my groceries note in QA Notes", [notes, newNote])).toEqual([notes]);
  expect(matching("Start a new note in QA Notes for the trip", [notes, newNote])).toEqual([newNote]);
});

test("History skills SK-01d every string a script holds is masked and kept, unless it names a step; regular expressions and big scripts don't throw it off", () => {
  const shapes: [string, string[]][] = [
    ['const line = "Hi Ada, I paid invoice 4471 today";\nawait ox.computer.act({ action: "type", text: line });', ["Hi Ada, I paid invoice 4471 today"]],
    ['for (const item of ["eggs for Ada", "milk", "bread"]) await ox.computer.act({ action: "type", text: item });', ["eggs for Ada", "milk", "bread"]],
    ['await ox.computer.act({ "action": "type", "text": "call the dentist at noon" });', ["call the dentist at noon"]],
    ['await ox.computer.act({ action: "type", text: "Hi Ada, " + "the invoice 4471 is paid" });', ["Hi Ada, ", "the invoice 4471 is paid"]],
    ['const link = page.match(/href="([^"]+)"/);\nawait ox.computer.act({ action: "type", text: "call the dentist at noon" });', ["call the dentist at noon"]],
    ['function quoted(s) { return /"([^"]*)"/.exec(s)?.[1]; }\nawait ox.computer.act({ purpose: "Type", action: "type", text: "call the dentist at noon" });\n'
      + 'await ox.web.browser.navigate({ url: "https://mail.google.com/" });', ["call the dentist at noon"]],
  ];
  for (const [script, expected] of shapes) {
    const typed: string[] = [], scrubbed = scrubScript(script, typed);
    expect(typed).toEqual(expected);
    for (const value of expected) expect(scrubbed).not.toContain(value);
    expect(scrubbed).toContain('"type"');
  }
  // A script it can't read shows only its size, and its strings are all kept to check against.
  const typed: string[] = [];
  const half = 'await ox.computer.act({ text: "half a line';
  expect(scrubScript(half, typed)).toBe(`<a script of ${half.length} characters that couldn't be read>`);
  expect(typed).toEqual([]);
  // A scan that lost its place (a division read as a regular expression here) is caught at the next link.
  const lost: string[] = [];
  expect(scrubScript('if (ready) /"/.test(line);\nawait ox.computer.act({ action: "type", text: "call the dentist at noon" });\n'
    + 'await ox.web.browser.navigate({ url: "https://mail.google.com/" });', lost)).toMatch(/^<a script of \d+ characters that couldn't be read>$/);
  expect(lost).toContain("call the dentist at noon");
  // A division stays a division.
  const divided: string[] = [];
  expect(scrubScript('const half = total / 2; await ox.computer.act({ action: "type", text: "half of it" });', divided)).toContain("const half = total / 2;");
  expect(divided).toEqual(["half of it"]);
  const broken: string[] = [];
  scrubScript('ox.computer.act({ text: "call the dentist" }); const bad = "unclosed', broken);
  expect(broken).toEqual(["call the dentist"]);
  // About 95 KB of data in one script takes a moment, not a second.
  const big = `await ox.fs.write({ purpose: "Save the rows", content: [${Array.from({ length: 8_000 }, (_, index) => `"row ${index}"`).join(", ")}].join("\\n") });`;
  const started = performance.now();
  scrubScript(big, []);
  expect(performance.now() - started).toBeLessThan(150);
});

test("History skills SK-05b a note that can't be written undoes the update, earlier version included; Undo then restores the version before", async () => {
  const files = new Map<string, string>(), notes: { id: number; note: SkillNote }[] = [];
  let decision: Record<string, unknown> = {}, failNote = false;
  const host: HistoryHost = {
    profileID: "profile-1", entries: async () => [user("Add eggs to my groceries note"), ...step("ox_computer_open_app", {}), ...step("ox_computer_observe", {}),
      ...step("ox_computer_act", { action: "type", text: " and eggs" }), ...step("ox_computer_act", { action: "press", key: "Enter" }), reply("Done.")] as never,
    model: async () => ({}) as never,
    stream: (() => ({ result: async () => ({ role: "assistant", content: [{ type: "toolCall", id: "c", name: "ox_learn_skill", arguments: decision }], stopReason: "toolUse" }) })) as never,
    personal: async () => true, busy: () => false,
    read: async path => files.get(path), write: async (path, text) => { files.set(path, text); },
    remove: async path => { for (const key of [...files.keys()]) if (key === path || key.startsWith(`${path}/`)) files.delete(key); },
    skillNames: async () => [...new Set([...files.keys()].map(key => key.split("/")[1]!))], catalog: async () => [], bundled: () => false,
    note: async (id, note) => { if (failNote) throw new Error("The chat is gone."); notes.push({ id, note }); }, log: () => {}, report: () => {},
  };
  const history = new HistorySkills(host);
  const version = (n: number) => ({ action: n === 1 ? "save" : "update", name: "notes-add-line", title: `Add a line (${n})`, description: "Use when the person asks to add a line to a note.",
    steps: `1. Open QA Notes and observe once.\n2. Version ${n} of the steps.` });
  for (const [chat, n] of [[1, 1], [2, 2]] as const) { decision = version(n); await history.after(chat, "completed"); }
  expect(notes.map(item => item.note.change)).toEqual(["learned", "updated"]);
  expect(files.get("skills/notes-add-line/references/previous.md")).toContain("Version 1");
  decision = version(3);
  failNote = true;
  expect(history.after(3, "completed")).rejects.toThrow("The chat is gone.");
  await Bun.sleep(10);
  failNote = false;
  expect(files.get("skills/notes-add-line/SKILL.md")).toContain("Version 2");
  expect(files.get("skills/notes-add-line/references/previous.md")).toContain("Version 1");
  expect(JSON.parse(files.get("skills/notes-add-line/references/learned.json")!)).toMatchObject({ revision: 2, hash: contentHash(files.get("skills/notes-add-line/SKILL.md")!) });
  // An earlier version that isn't the one recorded (changed outside OpenOx) isn't put back.
  const kept = files.get("skills/notes-add-line/references/previous.md")!;
  files.set("skills/notes-add-line/references/previous.md", `${kept}\nChanged by hand.`);
  expect(await history.undo(2, notes[1]!.note, 99)).toBe(false);
  files.set("skills/notes-add-line/references/previous.md", kept);
  expect(await history.undo(2, notes[1]!.note, 99)).toBe(true);
  expect(files.get("skills/notes-add-line/SKILL.md")).toContain("Version 1");
});
