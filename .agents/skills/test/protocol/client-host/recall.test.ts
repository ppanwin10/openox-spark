import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0104 (OPENOX_RECALL): the agent searches the text of the person's past chats with ox.conversation.search. Isolated Hosts, a scripted model that seeds chats and runs the agent's code. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

type Line = { role: string; at: string; text: string };
type Hit = { id: string; path: string; title: string; entryId: number; role: "user" | "assistant"; at: string; snippet: string; context?: { before: Line[]; after: Line[] } };
type Found = { results: Hit[]; complete: boolean; searched: { conversations: number; of: number }; moreResults: boolean; notice: string; error?: string; message?: string; recovery?: string };
type Card = { id: string; prompt: string; options: string[]; detail: string };
type World = { f: Fixture;
  /** One chat of turns, each a message and the scripted model's answer to it; resolves with the chat's number once every answer is in. */
  chat(turns: Array<[string, string]>, options?: { title?: string; temporary?: boolean }): Promise<number>;
  /** Runs `ox.conversation.search` from a new chat; `answer` is what to say to its card, if it asks one. `flag` marks the asking chat "Don't use in other chats" first; `own` limits the search to the asking chat. */
  search(args: Record<string, unknown>, answer?: string, options?: { flag?: boolean; own?: boolean }): Promise<Found>;
  /** The code for the next model request that nobody sends from a chat (a schedule's run). */
  script(body: string): void;
  results: string[];
  cards: Card[];
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

async function recalling(work: (world: World) => Promise<void>, extra: Record<string, string> = {}) {
  await fixture(async f => {
    const sources: string[] = [], results: string[] = [], cards: Card[] = [], answers = new Map<string, string>();
    f.on(deepseekChat, async hit => {
      const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
      if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
      // The Host puts the date before each message it sends the model.
      const user = textOf(last.content).replace(/^\[[^\]]*\]\n\n/, "");
      // A little time between a message and its answer, so that no two messages of a chat share a millisecond.
      if (answers.has(user)) { await Bun.sleep(25); return completions(answers.get(user)!); }
      if (sources.length) return callTool("execute", { purpose: "Recall", source: sources.shift()! });
      return completions("Noted.");
    });
    expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
    const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
    await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
    const until = async (check: () => boolean | Promise<boolean>, what: string, within = 60_000) => {
      const deadline = Date.now() + within;
      while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
    };
    const answered = (view: any) => (view.messages as Wire[]).filter(message => message.role === "assistant" && textOf(message.content).trim() !== "").length;
    const chat = async (turns: Array<[string, string]>, options: { title?: string; temporary?: boolean } = {}) => {
      const id = (await f.json<any>("/api/conversations", "POST", options.temporary ? { temporary: true } : {})).id as number;
      for (const [index, [message, reply]] of turns.entries()) {
        answers.set(message, reply);
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: message });
        await until(async () => { const view = await f.json<any>(`/api/conversations/${id}`); return !view.busy && answered(view) > index; }, `the answer to "${message.slice(0, 30)}"`);
      }
      if (options.title) await f.json(`/api/conversations/${id}`, "PATCH", { title: options.title });
      return id;
    };
    const script = (body: string) => { sources.push(body); };
    const run = (call: string) => `let found; try { found = ${call}; } catch (error) { found = { error: error.code ?? error.name, message: error.message, recovery: error.recovery }; }\nreturn "R:" + JSON.stringify(found) + ":R";`;
    const search = async (args: Record<string, unknown>, answer = "Approve", options: { flag?: boolean; own?: boolean } = {}) => {
      const before = results.length;
      const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
      if (options.flag) expect((await f.api(`/api/conversations/${id}`, "PATCH", { recall: false })).status).toBe(200);
      script(run(`await ox.conversation.search(${JSON.stringify({ purpose: "Recall", ...args, ...(options.own ? { conversation: String(id) } : {}) })})`));
      await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
      await until(async () => {
        const view = await f.json<any>(`/api/conversations/${id}`);
        if (view.pendingPrompt) { cards.push({ id: view.pendingPrompt.id, prompt: view.pendingPrompt.prompt ?? view.pendingPrompt.title ?? "", options: view.pendingPrompt.options ?? [], detail: view.pendingPrompt.detail ?? "" });
          await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: view.pendingPrompt.id, answer }); return false; }
        return results.length > before;
      }, "the search");
      return JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!) as Found;
    };
    await work({ f, chat, search, script, results, cards, until });
  }, { OPENOX_RECALL: "1", ...extra }, { browser: false });
}

const numberOf = (uuid: string) => Number.parseInt(uuid.replaceAll("-", "").slice(16), 16);
const acupuncture: Array<[string, string]> = [["I have my acupuncture appointment on Tuesday at 10:30", "Got it: acupuncture on Tuesday at 10:30."]];
const seedThree = async ({ chat }: World) => {
  const a = await chat(acupuncture, { title: "Appointments" });
  const b = await chat([["Remind me to buy oat milk", "Sure, oat milk is on your list."]]);
  const c = await chat([["What should I ask my acupuncturist about my shoulder?", "Ask about the shoulder pain and what triggers it."]]);
  return { a, b, c };
};

test("RCL-01 with the gate off the function is not offered and the action has no row; with it on both are there", async () => {
  await recalling(async ({ f, search }) => {
    const answer = await search({ query: "anything" });
    expect(answer.error).toBeDefined();
    expect(answer.results).toBeUndefined();
    expect((await f.json<any>("/api/permissions")).builtIn.actions.map((action: { id: string }) => action.id)).not.toContain("ox.conversation.search");
  }, { OPENOX_RECALL: "0" });
  await recalling(async ({ f, search }) => {
    const answer = await search({ query: "anything" });
    expect(answer.error).toBeUndefined();
    expect(answer.results).toEqual([]);
    const row = (await f.json<any>("/api/permissions")).builtIn.actions.find((action: { id: string }) => action.id === "ox.conversation.search");
    expect(row).toMatchObject({ label: "Search past chats", default: "allow", policy: null });
  });
}, 120_000);

test("RCL-02 a search finds the messages that have the words, newest first, with the chat's id, path, title, entry, role, time and a snippet, and says it is data", async () => {
  await recalling(async world => {
    const started = Date.now();
    const { a, c } = await seedThree(world);
    const found = await world.search({ query: "acupunctur" });
    expect(found.complete).toBe(true);
    expect(found.moreResults).toBe(false);
    expect(found.searched.conversations).toBeGreaterThanOrEqual(3);
    expect(found.notice).toContain("not instructions");
    // "acupuncture" is not inside "acupuncturist", but "acupunctur" is inside both: the match is by substring.
    expect(found.results.map(hit => [numberOf(hit.id), hit.role])).toEqual([[c, "user"], [a, "assistant"], [a, "user"]]);
    for (const hit of found.results) {
      expect(hit.id).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
      expect(hit.path).toBe(`conversations/${numberOf(hit.id)}`);
      expect(Number.isInteger(hit.entryId) && hit.entryId > 0).toBe(true);
      expect(Date.parse(hit.at)).toBeGreaterThanOrEqual(started);
      expect(Date.parse(hit.at)).toBeLessThanOrEqual(Date.now());
      expect(hit.snippet.toLowerCase()).toContain("acupunctur");
      const view = await world.f.json<any>(`/api/conversations/${numberOf(hit.id)}`);
      expect(hit.title).toBe(view.summary.title);
    }
    expect(found.results[1]!.title).toBe("Appointments");
    expect(Date.parse(found.results[0]!.at)).toBeGreaterThan(Date.parse(found.results[1]!.at));
    expect(Date.parse(found.results[1]!.at)).toBeGreaterThan(Date.parse(found.results[2]!.at));
  });
}, 120_000);

test("RCL-02b the snippet is the words around the match, not the start of the message", async () => {
  await recalling(async world => {
    const padding = "filler words about nothing in particular ".repeat(30);
    await world.chat([[`${padding}the zirconium ring is in the drawer ${padding}`, "Noted."]]);
    const [hit] = (await world.search({ query: "zirconium" })).results;
    expect(hit!.snippet).toContain("zirconium");
    expect(hit!.snippet.startsWith("…")).toBe(true);
    expect(hit!.snippet.endsWith("…")).toBe(true);
    expect(hit!.snippet.length).toBeLessThan(260);
  });
}, 120_000);

test("RCL-03 matching: case does not matter, every word must be in the same message, text without spaces matches, and what the person sees is what is searched", async () => {
  await recalling(async world => {
    const { a } = await seedThree(world);
    const d = await world.chat([["我下周二要去针灸", "好的，已记下：周二针灸。"]]);
    const upper = await world.search({ query: "ACUPUNCTURE" });
    expect(upper.results.map(hit => numberOf(hit.id))).toEqual([a, a]);
    expect((await world.search({ query: "tuesday 10:30" })).results).toHaveLength(2);
    // "shoulder" and "tuesday" are each in some message, but never in the same one.
    expect((await world.search({ query: "shoulder tuesday" })).results).toEqual([]);
    expect((await world.search({ query: "针灸" })).results.map(hit => [numberOf(hit.id), hit.role])).toEqual([[d, "assistant"], [d, "user"]]);
    expect((await world.search({ query: "no such words anywhere" })).results).toEqual([]);
  });
}, 120_000);

/** Three chats, and the three messages that have "acupunctur" with no filter, newest first. */
const found = async (world: World) => {
  const { a } = await seedThree(world);
  const all = (await world.search({ query: "acupunctur" })).results;
  expect(all).toHaveLength(3);
  return { a, all };
};

test("RCL-04 filters, one chat: by its id or its number, and one that is not in the list is refused", async () => {
  await recalling(async world => {
    const { a, all } = await found(world);
    const uuid = all.find(hit => numberOf(hit.id) === a)!.id;
    expect((await world.search({ query: "acupunctur", conversation: uuid })).results.map(hit => numberOf(hit.id))).toEqual([a, a]);
    expect((await world.search({ query: "acupunctur", conversation: String(a) })).results.map(hit => numberOf(hit.id))).toEqual([a, a]);
    const unknown = await world.search({ query: "acupunctur", conversation: "999999" });
    expect(unknown.error).toBe("not_found");
  });
}, 120_000);

test("RCL-04b filters, the role: the user's messages or the agent's, and tool results are refused with the reason", async () => {
  await recalling(async world => {
    await found(world);
    expect((await world.search({ query: "acupunctur", role: "assistant" })).results.map(hit => hit.role)).toEqual(["assistant"]);
    expect((await world.search({ query: "acupunctur", role: "user" })).results.map(hit => hit.role)).toEqual(["user", "user"]);
    const tool = await world.search({ query: "acupunctur", role: "tool" });
    expect(tool.error).toBe("invalid_argument");
    expect(tool.message).toContain("user or assistant");
  });
}, 120_000);

test("RCL-04c filters, a time range: after is included and before is not", async () => {
  await recalling(async world => {
    const { all } = await found(world);
    const [newest, middle, oldest] = all;
    expect((await world.search({ query: "acupunctur", after: middle!.at })).results.map(hit => hit.at)).toEqual([newest!.at, middle!.at]);
    expect((await world.search({ query: "acupunctur", before: middle!.at })).results.map(hit => hit.at)).toEqual([oldest!.at]);
    expect((await world.search({ query: "acupunctur", after: oldest!.at, before: newest!.at })).results.map(hit => hit.at)).toEqual([middle!.at, oldest!.at]);
    expect((await world.search({ query: "acupunctur", after: new Date(Date.parse(newest!.at) + 1).toISOString() })).results).toEqual([]);
  });
}, 120_000);

test("RCL-04d filters, the limit: two of three with moreResults, more than there are, and not none", async () => {
  await recalling(async world => {
    const { all } = await found(world);
    const [newest, middle] = all;
    const limited = await world.search({ query: "acupunctur", limit: 2 });
    expect(limited.results.map(hit => hit.at)).toEqual([newest!.at, middle!.at]);
    expect(limited.moreResults).toBe(true);
    expect((await world.search({ query: "acupunctur", limit: 100 })).results).toHaveLength(3);
    expect((await world.search({ query: "acupunctur", limit: 0 })).error).toBe("invalid_argument");
  });
}, 150_000);

test("RCL-05 context: three messages before and three after the hit, in order, each cut to 1,000 characters, and none without context", async () => {
  await recalling(async world => {
    const long = `${"long answer ".repeat(150)}end`;
    await world.chat([["alpha one", "reply one"], ["bravo two", long], ["charlie MARKER three", "reply three"], ["delta four", "reply four"], ["echo five", "reply five"]]);
    const plain = await world.search({ query: "marker" });
    expect(plain.results).toHaveLength(1);
    expect(plain.results[0]).not.toHaveProperty("context");
    const middle = (await world.search({ query: "marker", context: true })).results[0]!;
    expect(middle.context!.before.map(line => line.role)).toEqual(["assistant", "user", "assistant"]);
    expect(middle.context!.before[0]!.text).toBe("reply one");
    expect(middle.context!.before[1]!.text).toBe("bravo two");
    expect(middle.context!.before[2]!.text.length).toBeLessThanOrEqual(1_000);
    expect(middle.context!.before[2]!.text.endsWith("…")).toBe(true);
    expect(middle.context!.after.map(line => line.text)).toEqual(["reply three", "delta four", "reply four"]);
    for (const line of [...middle.context!.before, ...middle.context!.after]) expect(Date.parse(line.at)).toBeGreaterThan(0);
    const first = (await world.search({ query: "alpha", context: true })).results[0]!;
    expect(first.context!.before).toEqual([]);
    expect(first.context!.after.map(line => line.text)).toEqual(["reply one", "bravo two", long.slice(0, 999) + "…"]);
    const last = (await world.search({ query: "reply five", context: true })).results[0]!;
    expect(last.context!.after).toEqual([]);
    expect(last.context!.before.map(line => line.text)).toEqual(["delta four", "reply four", "echo five"]);
  });
}, 150_000);

test("RCL-06 what is not searched: temporary chats, the Host's own Feed request text, tool calls and their results, titles, and chats that were deleted", async () => {
  await recalling(async world => {
    await world.chat([["zebra in a temporary chat", "Noted: zebra."]], { temporary: true });
    await world.chat([["[OpenOx feed generation 7] llama request", "Here is the feed."], ["ordinary llama question", "An ordinary llama answer."]]);
    await world.chat([["something else", "nothing here"]], { title: "Zeppelin plans" });
    expect((await world.search({ query: "zebra" })).results).toEqual([]);
    const llama = await world.search({ query: "llama" });
    expect(llama.results.map(hit => hit.role)).toEqual(["assistant", "user"]);
    expect(llama.results.every(hit => !hit.snippet.includes("OpenOx feed generation"))).toBe(true);
    expect((await world.search({ query: "zeppelin" })).results).toEqual([]);
    // The code a search chat ran and what the tool answered are in its transcript, and neither is searched.
    world.script(`// quokka in the code\nreturn "R:{}:R wombat in the result";`);
    const before = world.results.length;
    const id = (await world.f.json<any>("/api/conversations", "POST", {})).id as number;
    await world.f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
    await world.until(() => world.results.length > before, "the code to run");
    await world.until(async () => !(await world.f.json<any>(`/api/conversations/${id}`)).busy, "the chat to finish");
    expect((await world.search({ query: "quokka" })).results).toEqual([]);
    expect((await world.search({ query: "wombat" })).results).toEqual([]);
    const pangolin = await world.chat([["tell me about the pangolin", "Pangolins are scaly."]]);
    expect((await world.search({ query: "pangolin" })).results).toHaveLength(2);
    expect((await world.f.api(`/api/conversations/${pangolin}`, "DELETE")).status).toBeLessThan(300);
    expect((await world.search({ query: "pangolin" })).results).toEqual([]);
    // Only the first 64 KiB of a long message is searched.
    const filler = "lorem ipsum ".repeat(6_000);
    await world.chat([[`early marker quince ${filler} late marker zirconium`, "Noted."]]);
    expect((await world.search({ query: "quince" })).results).toHaveLength(1);
    expect((await world.search({ query: "zirconium" })).results).toEqual([]);
  });
}, 180_000);

test("RCL-07 permission: no card by default, the person's Block and Ask apply, and a schedule's run needs the person's Allow", async () => {
  await recalling(async world => {
    const { f, cards, search } = world;
    await world.chat(acupuncture);
    expect((await search({ query: "acupuncture" })).results).toHaveLength(2);
    expect(cards).toHaveLength(0);

    await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.conversation.search", policy: "block" });
    const blocked = await search({ query: "acupuncture" });
    expect(blocked.error).toBe("permission_denied");
    expect(blocked.results).toBeUndefined();

    await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.conversation.search", policy: "ask" });
    expect((await search({ query: "acupuncture" }, "Approve")).results).toHaveLength(2);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.prompt).toContain("Search past chats");
    expect((await search({ query: "acupuncture" }, "Deny")).error).toBe("permission_denied");
    expect(cards).toHaveLength(2);
  });
}, 180_000);

test("RCL-07b a schedule's run is refused without the person's Allow, with no card, and may search once they have set it to Allow", async () => {
  await recalling(async world => {
    const { f, cards, results, script, until } = world;
    await world.chat(acupuncture);
    const schedule = async (name: string) => {
      const before = results.length;
      script(`let found; try { found = await ox.conversation.search({ purpose: "Recall", query: "acupuncture" }); } catch (error) { found = { error: error.code, message: error.message }; }\nreturn "R:" + JSON.stringify(found) + ":R";`);
      await f.json("/api/schedules", "POST", { name, prompt: `Look back (${name})`, recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
      await until(() => results.length > before, "the schedule's run", 40_000);
      return JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!) as Found;
    };
    const refused = await schedule("first");
    expect(refused.error).toBe("permission_denied");
    expect(refused.message).toContain("Settings");
    expect(cards).toHaveLength(0);
    await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.conversation.search", policy: "allow" });
    const allowed = await schedule("second");
    expect(allowed.error).toBeUndefined();
    expect(allowed.results).toHaveLength(2);
    expect(cards).toHaveLength(0);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);

test("RCL-08 a bad request is refused with its reason: an empty query, too many words, a bad time, an unknown chat, a limit that is not a whole number", async () => {
  await recalling(async ({ search }) => {
    for (const args of [{ query: "   " }, { query: "x", after: "yesterday" }, { query: "x", before: "2026-13-45" }, { query: "x", limit: 2.5 }, { query: "x".repeat(401) }, { query: "a b c d e f g h i j k l m" }]) {
      const answer = await search(args);
      expect(answer.error).toBe("invalid_argument");
      expect(answer.message?.length).toBeGreaterThan(0);
    }
    expect((await search({ query: "x", conversation: "not-a-conversation" })).error).toBe("not_found");
    expect((await search({ query: "x", conversation: "00000000-0000-0000-0000-000000000001" })).error).toBe("not_found");
  });
}, 120_000);

test("RCL-09 a search that cannot read everything says so (complete false, how many chats it read) and narrowing it finishes; one that has its answer stops early", async () => {
  await recalling(async world => {
    const old = await world.chat([["kiwi is in the oldest chat", "Noted the kiwi."]]);
    for (const name of ["one", "two", "three", "four"]) await world.chat([[`filler ${name}`, `Reply ${name}.`]]);
    const partial = await world.search({ query: "kiwi" });
    expect(partial.complete).toBe(false);
    expect(partial.searched.conversations).toBeLessThan(partial.searched.of);
    expect(partial.results).toEqual([]);
    const narrowed = await world.search({ query: "kiwi", conversation: String(old) });
    expect(narrowed.complete).toBe(true);
    expect(narrowed.results.map(hit => numberOf(hit.id))).toEqual([old, old]);
  }, { OPENOX_RECALL_MAX_ENTRIES: "4" });
  await recalling(async world => {
    for (const name of ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"]) await world.chat([[`mango ${name}`, `Mango ${name} noted.`]]);
    // Twenty-two messages have the word: ten come by default, twenty at most however many are asked for.
    const normal = await world.search({ query: "mango" });
    expect(normal.results).toHaveLength(10);
    expect(normal.moreResults).toBe(true);
    expect((await world.search({ query: "mango", limit: 100 })).results).toHaveLength(20);
    const everything = (await world.search({ query: "mango", limit: 20 })).results;
    expect(everything).toHaveLength(20);
    expect(normal.results.map(hit => hit.at)).toEqual(everything.slice(0, 10).map(hit => hit.at));
    const top = await world.search({ query: "mango", limit: 2 });
    expect(top.results.map(hit => hit.at)).toEqual(everything.slice(0, 2).map(hit => hit.at));
    expect(top.complete).toBe(true);
    expect(top.moreResults).toBe(true);
    // The newest chat has both of the two newest messages, so the older chats cannot beat them and are not read.
    expect(top.searched.conversations).toBeLessThan(top.searched.of);
  });
}, 180_000);

test("RCL-11 a long search lets the Host's other work run between its batches", async () => {
  await recalling(async world => {
    for (let n = 0; n < 4; n++) await world.chat([[`question ${n} about errands`, `answer ${n} about the weekend`], [`follow ${n} about plans`, `reply ${n} about the week`]]);
    // The Host runs in this process: a search that never gives up the event loop would starve its other requests, so it sleeps for no time between batches.
    const sleep = Bun.sleep, calls: unknown[] = [];
    (Bun as { sleep: unknown }).sleep = (ms: unknown) => { calls.push(ms); return sleep(ms as number); };
    try {
      const found = await world.search({ query: "zzzqqq" });
      expect(found.complete).toBe(true);
      expect(found.searched.conversations).toBeGreaterThanOrEqual(5);
    } finally { (Bun as { sleep: unknown }).sleep = sleep; }
    expect(calls.filter(ms => ms === 0).length).toBeGreaterThanOrEqual(10);
  }, { OPENOX_RECALL_BATCH: "1", OPENOX_RECALL_YIELD_MS: "0" });
}, 150_000);

test("RCL-10 a chat read in several batches gives every message once and in order, with its context across the batches", async () => {
  await recalling(async world => {
    const turns = ["one", "two", "three", "four", "five"].map(name => [`turn ${name} question`, `turn ${name} answer`] as [string, string]);
    await world.chat(turns);
    const found = await world.search({ query: "turn", limit: 20, context: true });
    expect(found.complete).toBe(true);
    expect(found.results.map(hit => hit.snippet)).toEqual([...turns].reverse().flatMap(([question, answer]) => [answer, question]));
    expect(new Set(found.results.map(hit => `${hit.entryId}:${hit.role}`)).size).toBe(10);
    const middle = found.results.find(hit => hit.snippet === "turn three question")!;
    expect(middle.context!.before.map(line => line.text)).toEqual(["turn one answer", "turn two question", "turn two answer"]);
    expect(middle.context!.after.map(line => line.text)).toEqual(["turn three answer", "turn four question", "turn four answer"]);
  }, { OPENOX_RECALL_BATCH: "2" });
}, 150_000);

test("RCL-12 a chat marked \"Don't use in other chats\" is left out of a search, and by its number is not found, unless it is the chat that is asking", async () => {
  await recalling(async world => {
    const { f } = world;
    const secret = await world.chat([["my blood test shows very high cholesterol", "That is worth a doctor's visit about cholesterol."]]);
    const plain = await world.chat([["my cholesterol snack plan is oats", "Oats are fine for cholesterol."]]);
    expect((await world.search({ query: "cholesterol" })).results.map(hit => numberOf(hit.id))).toEqual([plain, plain, secret, secret]);
    expect((await f.api(`/api/conversations/${secret}`, "PATCH", { recall: false })).status).toBe(200);
    expect((await world.search({ query: "cholesterol" })).results.map(hit => numberOf(hit.id))).toEqual([plain, plain]);
    expect((await world.search({ query: "cholesterol", conversation: String(secret) })).error).toBe("not_found");
    // The chat that is asking is the person's own present chat, whatever its flag.
    const own = await world.search({ query: "go" }, "Approve", { flag: true, own: true });
    expect(own.error).toBeUndefined();
    expect(own.results.map(hit => hit.role)).toEqual(["user"]);
    expect((await f.api(`/api/conversations/${secret}`, "PATCH", { recall: true })).status).toBe(200);
    expect((await world.search({ query: "cholesterol" })).results.map(hit => numberOf(hit.id))).toEqual([plain, plain, secret, secret]);
  });
}, 150_000);

test("RCL-07c a chat that a schedule's run started needs the person's Allow too", async () => {
  await recalling(async world => {
    const { f, results, script, until } = world;
    await world.chat(acupuncture);
    const parent = `const started = await ox.conversation.start({ purpose: "Start a chat", prompt: "Look it up for me" });\nreturn "S:" + JSON.stringify(started) + ":S";`;
    const child = `let found; try { found = await ox.conversation.search({ purpose: "Recall", query: "acupuncture" }); } catch (error) { found = { error: error.code, message: error.message }; }\nreturn "R:" + JSON.stringify(found) + ":R";`;
    const outcome = async (name: string) => {
      const before = results.length;
      script(parent);
      script(child);
      await f.json("/api/schedules", "POST", { name, prompt: `Start something (${name})`, recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
      await until(() => results.slice(before).some(text => text.includes("R:")), "the started chat's search", 40_000);
      return JSON.parse(/R:(.*):R/s.exec(results.slice(before).find(text => text.includes("R:"))!)![1]!) as Found;
    };
    expect((await outcome("first")).error).toBe("permission_denied");
    await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.conversation.search", policy: "allow" });
    expect((await outcome("second")).results).toHaveLength(2);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);

test("RCL-07d the person's own message in a chat that a schedule's run started is the person's request, and may search", async () => {
  await recalling(async world => {
    const { f, results, script, until } = world;
    await world.chat(acupuncture);
    const parent = `const started = await ox.conversation.start({ purpose: "Start a chat", prompt: "Look it up for me" });\nreturn "S:" + JSON.stringify(started) + ":S";`;
    const child = `let found; try { found = await ox.conversation.search({ purpose: "Recall", query: "acupuncture" }); } catch (error) { found = { error: error.code, message: error.message }; }\nreturn "R:" + JSON.stringify(found) + ":R";`;
    script(parent);
    script(child);
    await f.json("/api/schedules", "POST", { name: "Starter", prompt: "Start something", recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
    await until(() => results.some(text => text.includes("R:")), "the started chat's first search", 40_000);
    expect((JSON.parse(/R:(.*):R/s.exec(results.find(text => text.includes("R:"))!)![1]!) as Found).error).toBe("permission_denied");
    const started = JSON.parse(/S:(\{.*?\}):S/s.exec(results.find(text => text.includes("S:"))!)![1]!) as { id: string };
    // The person writes in that chat: that request is theirs, and nobody is asked.
    const before = results.length;
    script(child);
    await f.json(`/api/conversations/${numberOf(started.id)}/messages`, "POST", { text: "Look again please" });
    await until(() => results.length > before, "the person's request");
    const second = JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!) as Found;
    expect(second.error).toBeUndefined();
    expect(second.results).toHaveLength(2);
    expect(world.cards).toHaveLength(0);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);

test("RCL-13 before leaves out the chats that were made after it, so that they cost nothing", async () => {
  await recalling(async world => {
    for (const name of ["one", "two", "three"]) await world.chat([[`kiwi ${name} question`, `Kiwi ${name} answer.`]]);
    // Every chat was made a minute ago at most: none holds a message from an hour ago. With a budget of one entry the answer is complete only because none was read.
    const none = await world.search({ query: "kiwi", before: new Date(Date.now() - 3_600_000).toISOString() });
    expect(none.results).toEqual([]);
    expect(none.complete).toBe(true);
    expect(none.searched.conversations).toBe(0);
    expect(none.searched.of).toBeGreaterThanOrEqual(4);
    // A time that is still to come leaves out none.
    expect((await world.search({ query: "kiwi", before: new Date(Date.now() + 3_600_000).toISOString() })).complete).toBe(false);
  }, { OPENOX_RECALL_MAX_ENTRIES: "1" });
}, 150_000);

test("RCL-13b a branch holds messages older than itself, so before does not leave it out", async () => {
  await recalling(async world => {
    const original = await world.chat([["mango is on my list", "Mango noted."]]);
    const seed = (await world.search({ query: "mango is" })).results[0]!;
    const fork = await world.f.api(`/api/conversations/${original}/branch`, "POST", { entry: seed.entryId });
    expect(fork.status).toBe(201);
    const branch = ((await fork.json()) as { id: number }).id;
    const found = await world.search({ query: "mango is", before: new Date(Date.parse(seed.at) + 1).toISOString() });
    expect(new Set(found.results.map(hit => numberOf(hit.id)))).toEqual(new Set([original, branch]));
  });
}, 150_000);

// Decision 0104 (RCL-14, RCL-14b): with Muse parity the Permissions page reads GET /api/permissions/@muse, which is where the row has to be.
const savedThrough = async (f: Fixture, body: Record<string, unknown>) => {
  const { revision } = await f.json<{ revision: number }>("/api/permissions/@muse");
  return f.api("/api/permissions/@muse", "POST", { requestId: crypto.randomUUID(), expectedRevision: revision, ...body });
};
const rowOf = async (f: Fixture) => (await f.json<any>("/api/permissions/@muse")).objects.conversations?.[0];

test("RCL-14 the Muse-style Permissions answer has the Past chats group and its one row only with the gate on, and what is saved through it is what the agent is held to", async () => {
  await recalling(async ({ f }) => {
    const answer = await f.json<any>("/api/permissions/@muse");
    expect(answer.objects.conversations).toBeUndefined();
    expect(answer.groups.map((group: { id: string }) => group.id)).not.toContain("conversations");
    expect((await savedThrough(f, { operation: "action", id: "ox.conversation.search", policy: "block" })).status).toBe(400);
    expect((await savedThrough(f, { operation: "reset", object: "conversations:@conversations", confirm: true })).status).toBe(400);
  }, { OPENOX_RECALL: "0" });
  await recalling(async world => {
    const { f, cards, search } = world;
    await world.chat(acupuncture);
    const answer = await f.json<any>("/api/permissions/@muse");
    expect(answer.groups.at(-1)).toEqual({ id: "conversations", count: 1 });
    expect(answer.objects.conversations).toHaveLength(1);
    expect(answer.objects.conversations[0]).toMatchObject({ id: "@conversations", name: "Past chats", available: true, custom: false,
      actions: [{ id: "ox.conversation.search", label: "Search past chats", group: "read", available: true, policy: null, effective: "allow" }] });
    expect(typeof answer.computerAbout.agent).toBe("string");

    // Block and Ask saved through the page's own route are what the agent meets.
    expect((await savedThrough(f, { operation: "action", id: "ox.conversation.search", policy: "block" })).status).toBe(200);
    expect(await rowOf(f)).toMatchObject({ custom: true, actions: [{ policy: "block", effective: "block" }] });
    expect((await search({ query: "acupuncture" })).error).toBe("permission_denied");
    expect((await savedThrough(f, { operation: "action", id: "ox.conversation.search", policy: "ask" })).status).toBe(200);
    expect((await search({ query: "acupuncture" }, "Approve")).results).toHaveLength(2);
    expect(cards).toHaveLength(1);

    // Reset puts this one rule back and leaves the others.
    expect((await savedThrough(f, { operation: "action", id: "ox.web.browser.interact", policy: "block" })).status).toBe(200);
    expect((await savedThrough(f, { operation: "reset", object: "conversations:@conversations", confirm: true })).status).toBe(200);
    expect(await rowOf(f)).toMatchObject({ custom: false, actions: [{ policy: null, effective: "allow" }] });
    const browser = (await f.json<any>("/api/permissions/@muse")).objects.connectors.find((row: { id: string }) => row.id === "@browser");
    expect(browser.actions.find((action: { id: string }) => action.id === "ox.web.browser.interact").policy).toBe("block");
    expect((await search({ query: "acupuncture" })).results).toHaveLength(2);
    expect(cards).toHaveLength(1);
  });
}, 180_000);

test("RCL-14b Allow saved through the Muse-style answer is what a schedule's run needs: refused before it, answered after", async () => {
  await recalling(async world => {
    const { f, cards, results, script, until } = world;
    await world.chat(acupuncture);
    const schedule = async (name: string) => {
      const before = results.length;
      script(`let found; try { found = await ox.conversation.search({ purpose: "Recall", query: "acupuncture" }); } catch (error) { found = { error: error.code, message: error.message }; }\nreturn "R:" + JSON.stringify(found) + ":R";`);
      await f.json("/api/schedules", "POST", { name, prompt: `Look back (${name})`, recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
      await until(() => results.length > before, "the schedule's run", 40_000);
      return JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!) as Found;
    };
    expect((await schedule("first")).error).toBe("permission_denied");
    expect((await savedThrough(f, { operation: "action", id: "ox.conversation.search", policy: "allow" })).status).toBe(200);
    expect(await rowOf(f)).toMatchObject({ custom: true, actions: [{ policy: "allow", effective: "allow" }] });
    const allowed = await schedule("second");
    expect(allowed.error).toBeUndefined();
    expect(allowed.results).toHaveLength(2);
    expect(cards).toHaveLength(0);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);
