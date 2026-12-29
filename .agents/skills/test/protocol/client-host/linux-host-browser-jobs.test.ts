import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { answered } from "./fixtures/answered";

type Prompt = { id: string; prompt: string; options: string[]; requiresApp: boolean };
type View = { busy: boolean; pendingPrompt?: Prompt; blocks: { kind: Record<string, unknown> }[]; messages: { role: string; content: unknown }[] };
type Answer = { answer: string } | { cancel: true };
type Host = { process: ReturnType<typeof Bun.spawn>; port: number; token: string; data: string };

const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } : {}) })}\n\n`;
const text = (value: string) => [chunk({ role: "assistant", content: value }), chunk({}, "stop")];
const call = (purpose: string, source: string) => [chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function",
  function: { name: "execute", arguments: JSON.stringify({ purpose, source }) } }] }), chunk({}, "tool_calls")];
const plain = (content: unknown) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("") : JSON.stringify(content);

let base = "";
const crc32 = (data: Uint8Array) => { let c = ~0; for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
function storedZip(files: Record<string, string>) {
  const parts: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), nameBytes = Buffer.from(name), crc = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, data); central.push(entry, nameBytes); offset += 30 + nameBytes.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}
const crx = (zip: Buffer) => { const head = Buffer.alloc(12); head.write("Cr24", 0); head.writeUInt32LE(3, 4); head.writeUInt32LE(0, 8); return Buffer.concat([head, zip]); };
const extensionID = "abcdefghijklmnopabcdefghijklmnop";
const extensionPackage = crx(storedZip({
  "manifest.json": JSON.stringify({ manifest_version: 3, name: "Fixture Cashback", version: "1.2.0", host_permissions: ["<all_urls>"], permissions: ["storage"],
    content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"], run_at: "document_end" }] }),
  "content.js": "document.body.insertAdjacentHTML('beforeend', '<p id=\"ox-ext\">Cashback ready</p>');",
}));
let orders = 0;
const partnerHits: string[] = [];
const cart: string[] = [];
const shop = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const url = new URL(request.url);
  const page = (title: string, body: string) => new Response(`<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } });
  if (request.method === "POST" && url.pathname === "/cart/add") { cart.push(new URLSearchParams(await request.text()).get("item") ?? "?"); return Response.redirect(`${base}/cart`, 303); }
  if (url.hostname === "hop.localhost") { partnerHits.push(url.pathname + url.search); return url.pathname === "/pixel" ? new Response("ok") : page("Partner", `<h1>Partner landing</h1>`); }
  if (url.pathname === "/cross") return page("Cross", `<h1>Cross-site shop</h1><img src="${base.replace("127.0.0.1", "hop.localhost")}/pixel" alt="">
    <a href="/redirect">Continue to partner</a><button onclick="window.open('${base.replace("127.0.0.1", "hop.localhost")}/landing?popup=1')">Sign in with Partner</button>`);
  if (url.pathname === "/slow") { await Bun.sleep(6_000); return page("Slow", "<h1>Slow page</h1>"); }
  if (url.pathname === "/redirect") return Response.redirect(`${base.replace("127.0.0.1", "hop.localhost")}/landing`, 303);
  if (url.pathname === `/store/${extensionID}.crx`) return new Response(extensionPackage, { headers: { "content-type": "application/x-chrome-extension" } });
  if (request.method === "POST" && url.pathname === "/order") { orders += 1; return Response.redirect(`${base}/done`, 303); }
  if (request.method === "POST" && url.pathname === "/login2/email") {
    const form = new URLSearchParams(await request.text());
    return page("Password", `<h1>Enter your password</h1><p>${form.get("email")}</p><form method="post" action="/login2/password"><input type="hidden" name="email" value="${form.get("email")}"><label>Password <input type="password" name="password" autocomplete="current-password"></label><button>Sign in</button></form>`);
  }
  if (request.method === "POST" && url.pathname === "/login2/password") {
    const form = new URLSearchParams(await request.text());
    if (form.get("email") !== "ada@example.com" || form.get("password") !== "correct horse") return page("Sign in", "<p>Wrong password.</p>");
    return new Response(null, { status: 303, headers: { location: `${base}/account`, "set-cookie": "shop-session=ada; Path=/; HttpOnly" } });
  }
  if (url.pathname === "/challenge") return new Response(`<!doctype html><html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/x.js"></script></body></html>`, { headers: { "content-type": "text/html" } });
  if (request.method === "POST" && url.pathname === "/human") {
    const form = new URLSearchParams(await request.text());
    if (form.get("human") !== "yes") return page("Check", `<h1>Please check the box first</h1>`);
    return new Response(null, { status: 303, headers: { location: `${base}/cart`, "set-cookie": "human=1; Path=/" } });
  }
  // Like Google: email and password, then a passkey step with no field (a person presses Continue), then signed in.
  if (request.method === "POST" && url.pathname === "/login3") {
    const form = new URLSearchParams(await request.text());
    if (form.get("email") !== "ada@example.com" || form.get("password") !== "correct horse") return page("Sign in", `<h1>Sign in</h1><p>Wrong email or password.</p>`);
    return Response.redirect(`${base}/login3/challenge/pk`, 303);
  }
  // Like Google: the passkey step asks the browser for a passkey and only offers other ways when that fails; a pending request would wait for minutes.
  if (url.pathname === "/login3/challenge/pk") return page("Verify it's you", `<h1>Use your passkey</h1><p>Confirm it's you with your passkey.</p><a href="/login3/challenge/selection">Try another way</a>
    <script>navigator.credentials && navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), timeout: 600000, userVerification: "required" } })
      .then(() => {}, () => { document.title = "No passkey"; location.href = "/login3/challenge/selection"; });</script>`);
  if (url.pathname === "/login3/challenge/selection") return page("Verify it's you", `<h1>Choose how you want to sign in</h1><form method="post" action="/login3/passkey"><button autofocus>Tap Yes on your phone</button></form>`);
  if (request.method === "POST" && url.pathname === "/login3/passkey") return new Response(null, { status: 303, headers: { location: `${base}/account`, "set-cookie": "shop-session=ada; Path=/; HttpOnly" } });
  if (url.pathname === "/login3") return page("Sign in", `<h1>Sign in</h1><form method="post" action="/login3"><label>Email <input type="email" name="email" autocomplete="username"></label>
      <label>Password <input type="password" name="password" autocomplete="current-password"></label><button>Sign in</button></form>`);
  if (request.method === "POST" && url.pathname === "/login") {
    const form = new URLSearchParams(await request.text());
    if (form.get("email") !== "ada@example.com" || form.get("password") !== "correct horse") return page("Sign in", `<h1>Sign in</h1><p>Wrong email or password.</p>`);
    return new Response(null, { status: 303, headers: { location: `${base}/account`, "set-cookie": "shop-session=ada; Path=/; HttpOnly" } });
  }
  switch (url.pathname) {
    case "/": return page("Fixture shop", `<h1>Fixture shop</h1><input id="q" aria-label="Search">
      <form method="post" action="/cart/add"><input type="hidden" name="item" value="Friskies"><p>Friskies 40 cans</p><button>Add to cart</button></form>
      <form method="post" action="/cart/add"><input type="hidden" name="item" value="Mouse pen"><p>Mouse pen</p><button>Add to cart</button></form>`);
    case "/cart": return page("Cart", `<h1>Your cart</h1><p>Items: ${cart.join(", ") || "none"}</p><p>Order total: $52.51</p>
      <form method="post" action="/order"><label>Card number <input name="cardnumber" autocomplete="cc-number"></label><button>Place order</button></form>`);
    case "/signin": return page("Sign in", `<h1>Sign in</h1><form><label>Email <input name="email"></label><label>Password <input type="password" name="password"></label>
      <label>Verification code <input name="code" autocomplete="one-time-code"></label><button type="button">Sign in</button></form>`);
    case "/done": return page("Order placed", `<h1>Order placed</h1><p>Order #1001</p>`);
    case "/login2": return page("Sign in", `<h1>Sign in or create account</h1><form method="post" action="/login2/email"><label>Enter mobile number or email <input type="email" name="email" autocomplete="username"></label><button>Continue</button></form>`);
    case "/human": return page("Robot check", `<h1>Click the button below to continue shopping</h1><form method="post" action="/human"><label><input type="checkbox" name="human" value="yes"> I am human</label><button>Continue shopping</button></form>`);
    case "/login": return page("Sign in", `<h1>Sign in</h1><form method="post" action="/login"><label>Email <input type="email" name="email" autocomplete="username"></label>
      <label>Password <input type="password" name="password" autocomplete="current-password"></label><button>Sign in</button></form>`);
    case "/account": return page("Account", request.headers.get("cookie")?.includes("shop-session=ada") ? `<h1>Account</h1><p>Signed in as ada@example.com</p>` : `<h1>Account</h1><p>Not signed in</p>`);
    case "/cookie-set": return new Response(`<!doctype html><html><body><h1>Saved</h1></body></html>`, { headers: { "content-type": "text/html", "set-cookie": "pref=kept; Path=/; Max-Age=86400" } });
    case "/cookie-echo": return page("Cookie", `<h1>Cookie: ${(request.headers.get("cookie") ?? "").includes("pref=kept") ? "pref present" : "no pref"}</h1>`);
    case "/logout": return new Response(null, { status: 303, headers: { location: `${base}/login`, "set-cookie": "shop-session=; Path=/; Max-Age=0" } });
    default: return new Response("Not found", { status: 404 });
  }
} });
base = `http://127.0.0.1:${shop.port}`;

/** HO-12: requests in plain words, for the screens: the agent signs in to the shop and hands the page to the person; a question meanwhile; then the answer's turn. */
const signInAsk = "Sign in to the shop and check my orders", listAsk = "What's on my shopping list?";
function handoffFlow(messages: { role: string; content: unknown }[], last: { role: string; content: unknown }) {
  if (!messages.some(message => message.role === "user" && plain(message.content).includes(signInAsk))) return undefined;
  const lastUser = plain(messages.findLast(message => message.role === "user")?.content);
  if (last.role === "user" && lastUser.includes("<user_interaction>")) return text(lastUser.includes("handedOff") ? "You're signed in as ada@example.com, and there are no open orders." : "OK, I've stopped signing in.");
  if (last.role === "user" && lastUser.includes(listAsk)) return text("Milk, eggs and bread.");
  if (last.role === "user" && lastUser.includes(signInAsk)) return call("Sign in to the shop", `const BASE = ${JSON.stringify(base)};
await ox.web.browser.navigate({ purpose: "Open the shop's sign-in page", url: BASE + "/login" });
return await ox.web.browser.signIn({ purpose: "Sign in to the shop" });`);
  if (last.role === "tool" && plain(last.content).includes("awaiting_user")) return text("Please sign in to the shop on the page below, then tap Hand back. I'll check your orders from there.");
  return undefined;
}

const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (request.method === "GET") return new Response("Not found", { status: 404 });
  const body = await request.json() as { messages: { role: string; content: unknown }[] };
  const last = body.messages.at(-1)!;
  const flow = handoffFlow(body.messages, last);
  // The question asked meanwhile takes a moment, as a model's reply does, so the chat shows it working first.
  if (flow && last.role === "user" && plain(last.content).includes(listAsk)) await Bun.sleep(1_000);
  if (flow) return new Response(flow.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  const script = /SCRIPT:([A-Za-z0-9+/=]+)/.exec(plain(last.content))?.[1];
  if (last.role === "tool" && plain(last.content).includes("HOLD_AFTER_TOOL")) {
    await new Promise<void>(resolve => { const timer = setTimeout(resolve, 60_000); request.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }); });
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  }
  const events = last.role === "tool" ? text(`RESULT ${plain(last.content)}`) : script ? call("Use the browser", Buffer.from(script, "base64").toString())
    : /<user_interaction>[\s\S]*<\/user_interaction>/.test(plain(last.content)) ? text(`INTERACTION ${/<user_interaction>[\s\S]*<\/user_interaction>/.exec(plain(last.content))![0]}`) : text("No script.");
  return new Response(events.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
} });

async function startHost(jobs: boolean, extra: Record<string, string> = {}, kept?: string): Promise<Host> {
  const data = kept ?? await mkdtemp(join(tmpdir(), "ox-browser-jobs-"));
  const env = { ...Bun.env, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", OX_HOST_TEST_ORIGINS: `${base},${base.replace("127.0.0.1", "hop.localhost")}`, OPENOX_BROWSER_JOBS: jobs ? "1" : "0", OX_EXTENSION_STORE_URL: `${base}/store/{id}.crx`, ...extra };
  const child = Bun.spawn([process.execPath, `${ROOT}/apps/linux/src/main.ts`, "serve", "--data", data, "--port", "0", "--name", "fixture"], { stdout: "pipe", stderr: "pipe", env });
  const reader = child.stdout.getReader();
  let output = "", port = 0;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !port) {
    const { value, done } = await reader.read();
    if (done) break;
    output += new TextDecoder().decode(value);
    port = Number(/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1] ?? 0);
  }
  reader.releaseLock();
  if (!port) { child.kill(); throw new Error(`Host did not start: ${output}`); }
  const tokenRun = Bun.spawn([process.execPath, `${ROOT}/apps/linux/src/main.ts`, "token", "--name", "jobs-test", "--data", data], { stdout: "pipe", stderr: "pipe" });
  const token = /OX_HOST_TOKEN=(\S+)/.exec(await new Response(tokenRun.stdout).text())![1]!;
  const host = { process: child, port, token, data };
  expect((await api(host, "/api/settings/providers/custom", { method: "PUT", body: JSON.stringify({ name: "Scripted", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] }) })).status).toBe(200);
  return host;
}
async function stopHost(host: Host) { host.process.kill("SIGTERM"); await host.process.exited; await rm(host.data, { recursive: true, force: true }); }
const api = (host: Host, path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${host.port}${path}`, { ...init, headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json", ...init.headers } });

/** Decision 0304: a chat lists the steps of a request only once the person wants them. */
const showSteps = async (host: Host) => expect((await api(host, "/api/settings/show-activity", { method: "PUT", body: JSON.stringify({ enabled: true }) })).status).toBe(200);

async function run(host: Host, body: string, answer?: (prompt: Prompt, view: View) => Answer | Promise<Answer>) {
  const created = await api(host, "/api/conversations", { method: "POST", body: "{}" });
  const id = (await created.json() as { id: number }).id;
  const prelude = `const BASE = ${JSON.stringify(base)}; const attempt = async work => { try { return { ok: await work() }; } catch (error) { return { code: error.code, message: error.message }; } };\n`;
  expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(prelude + body).toString("base64")}` }) })).status).toBe(202);
  const prompts: Prompt[] = [];
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const current = await (await api(host, `/api/conversations/${id}`)).json() as View;
    if (current.pendingPrompt && !prompts.some(item => item.id === current.pendingPrompt!.id)) {
      prompts.push(current.pendingPrompt);
      if (!answer) throw new Error(`Unexpected prompt: ${current.pendingPrompt.prompt}`);
      expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: current.pendingPrompt.id, ...await answer(current.pendingPrompt, current) }) })).status).toBe(200);
    } else if (!current.busy) {
      const reply = plain(current.messages.at(-1)?.content);
      if (!reply.startsWith("RESULT {")) throw new Error(`Unexpected reply: ${reply.slice(0, 4_000)}`);
      return { result: JSON.parse(reply.slice(7)) as Record<string, any>, prompts, view: current };
    }
    await Bun.sleep(50);
  }
  throw new Error("The browser turn did not finish");
}

let jobs: Host;
beforeAll(async () => { jobs = await startHost(true); }, 40_000);
afterAll(async () => { if (jobs) await stopHost(jobs); shop.stop(true); model.stop(true); });

test("Browser jobs BJ-H1 interact acts on one visible control, reads page text, refuses secret fields and asks before committing steps", async () => {
  const commits: string[] = [];
  const { result, prompts } = await run(jobs, `
    await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
    const ambiguous = await attempt(() => ox.web.browser.interact({ purpose: "Add to cart", action: "click", target: { label: "Add to cart" } }));
    const added = await ox.web.browser.interact({ purpose: "Add Friskies", action: "click", target: { label: "Add to cart", index: 1 } });
    const cartText = await ox.web.browser.readText({ purpose: "Read the cart" });
    await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
    const typed = await ox.web.browser.interact({ purpose: "Search", action: "type", target: { label: "Search" }, text: "cat food" });
    await ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/signin" });
    const password = await attempt(() => ox.web.browser.interact({ purpose: "Type password", action: "type", target: { label: "Password" }, text: "secret-value" }));
    const code = await attempt(() => ox.web.browser.interact({ purpose: "Type code", action: "type", target: { label: "Verification code" }, text: "123456" }));
    await ox.web.browser.navigate({ purpose: "Open cart", url: BASE + "/cart" });
    const card = await attempt(() => ox.web.browser.interact({ purpose: "Type card", action: "type", target: { label: "Card number" }, text: "4111111111111111" }));
    const denied = await attempt(() => ox.web.browser.interact({ purpose: "Place the order", action: "click", target: { label: "Place order" }, commits: "Pay $52.51 for Friskies" }));
    const stillCart = await ox.web.browser.readText({ purpose: "Check the cart" });
    const undeclared = await ox.web.browser.interact({ purpose: "Continue", action: "click", target: { label: "Place order" } });
    const placed = await ox.web.browser.interact({ purpose: "Place the order", action: "click", target: { label: "Place order" }, commits: "Pay $52.51 for Friskies" });
    const done = await ox.web.browser.readText({ purpose: "Read the confirmation" });
    return { ambiguous, added, cartText, typed, password, code, card, denied, stillCart: stillCart.text, undeclared, placed, done: done.text };`,
  prompt => {
    if (prompt.options.includes("I'll do it myself")) {
      commits.push(prompt.prompt);
      return { answer: commits.length === 1 ? "Deny" : commits.length === 2 ? "I'll do it myself" : "Approve once" };
    }
    if (prompt.options.includes("Hand back")) return { answer: "Hand back" };
    return { answer: "Approve" };
  });
  expect(result.ambiguous).toMatchObject({ code: "invalid_argument" });
  expect(result.ambiguous.message).toContain("2 controls");
  expect(result.added).toMatchObject({ url: `${base}/cart`, title: "Cart" });
  expect(result.cartText).toMatchObject({ url: `${base}/cart`, truncated: false });
  expect(result.cartText.text).toContain("Items: Friskies");
  expect(result.cartText.text).toContain("Order total: $52.51");
  expect(result.typed).toMatchObject({ url: `${base}/` });
  for (const refused of [result.password, result.code, result.card]) {
    expect(refused).toMatchObject({ code: "permission_denied" });
    expect(refused.message).toContain("waitForUserInteraction");
  }
  expect(result.denied).toMatchObject({ code: "permission_denied" });
  expect(result.stillCart).toContain("Your cart");
  expect(result.undeclared).toMatchObject({ handedOff: true, url: `${base}/cart` });
  expect(result.placed).toMatchObject({ url: `${base}/done` });
  expect(result.done).toContain("Order #1001");
  expect(orders).toBe(1);
  expect(commits).toHaveLength(3);
  expect(commits[0]).toContain("Pay $52.51 for Friskies");
  expect(commits[0]).toContain("Order total: $52.51");
  expect(commits[1]).toContain("Place order");
  const options = prompts.find(prompt => prompt.options.includes("I'll do it myself"))!.options;
  expect(options).toEqual(["Approve once", "I'll do it myself", "Deny"]);
  expect(prompts.some(prompt => prompt.options.includes("Hand back"))).toBe(true);
}, 90_000);

test("Browser jobs BJ-23 a bot challenge page is reported as blocked so the job can hand off a finish-in-your-browser list", async () => {
  const { result } = await run(jobs, `
    const blocked = await ox.web.browser.navigate({ purpose: "Open the store", url: BASE + "/challenge" });
    const open = await ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });
    return { blocked, open };`, () => ({ answer: "Approve" }));
  expect(result.blocked).toMatchObject({ url: `${base}/challenge`, blocked: "bot-check" });
  expect(result.open.blocked).toBeUndefined();
  const off = await startHost(false);
  try {
    const plainRun = await run(off, `return await ox.web.browser.navigate({ purpose: "Open the store", url: BASE + "/challenge" });`, () => ({ answer: "Approve" }));
    expect(plainRun.result.blocked).toBeUndefined();
  } finally { await stopHost(off); }
}, 90_000);

test("Browser jobs BJ-H2 without the gate interact and readText are unavailable", async () => {
  const off = await startHost(false);
  try {
    const { result } = await run(off, `
      return { interact: await attempt(() => ox.web.browser.interact({ purpose: "Click", action: "click", target: { label: "x" } })),
        read: await attempt(() => ox.web.browser.readText({ purpose: "Read" })) };`);
    for (const missing of [result.interact, result.read]) expect(`${missing.code ?? ""} ${missing.message}`).toMatch(/not_supported|not a function|Unknown function/);
  } finally { await stopHost(off); }
}, 60_000);

test("Browser jobs BJ-10 the confirm and take-over cards render in chat at 1280 and 390 and answer from the page", async () => {
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${jobs.port}`;
  try {
    for (const [width, language] of [[1280, "en"], [390, "zh-Hans"]] as const) {
      const created = await api(jobs, "/api/conversations", { method: "POST", body: "{}" });
      const id = (await created.json() as { id: number }).id;
      const prelude = `const BASE = ${JSON.stringify(base)};\n`;
      const script = `await ox.web.browser.navigate({ purpose: "Open cart", url: BASE + "/cart" });
        const first = await ox.web.browser.interact({ purpose: "Place the order", action: "click", target: { label: "Place order" }, commits: "Place order: Friskies, $52.51" });
        return { first };`;
      expect((await api(jobs, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(prelude + script).toString("base64")}` }) })).status).toBe(202);
      const page = await browser.newPage({ viewport: { width, height: 860 }, serviceWorkers: "block" });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const pair = await (await api(jobs, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
      await page.goto(origin); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
      await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill(`Jobs ${width}`); await page.getByTestId("pair-submit").click();
      await page.getByTestId("onboarding-start").click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" });
      await page.goto(`${origin}/#/c/${id}`);
      for (const until = Date.now() + 15_000; Date.now() < until;) {
        const pending = ((await (await api(jobs, `/api/conversations/${id}`)).json()) as View).pendingPrompt;
        if (pending?.options.includes("I'll do it myself")) break;
        if (pending?.options.includes("Always approve")) await api(jobs, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: pending.id, answer: "Approve" }) });
        await Bun.sleep(100);
      }
      await page.getByText("Place order: Friskies, $52.51", { exact: false }).first().waitFor({ timeout: 15_000 });
      if (language !== "en") expect(await page.getByTestId("approval-source").last().innerText()).toContain("在 127.0.0.1 上确认");
      expect(await page.getByTestId("pending-approval").last().getByRole("button").allInnerTexts()).toEqual(language === "en" ? ["Approve once", "I'll do it myself", "Deny"] : ["批准这一次", "我自己来", "拒绝"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-job-confirm-${width}.png`), animations: "disabled" });
      await page.getByTestId("approval-ill-do-it-myself").click();
      await page.getByTestId("page-done").first().waitFor({ timeout: 15_000 });
      expect(await page.getByTestId("page-done").first().innerText()).toBe(language === "en" ? "Hand back" : "交还给助手");
      if (language !== "en") expect(await page.getByTestId("pending-page").last().innerText()).toContain("请你接手：Place order: Friskies, $52.51。完成后交还给助手。");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-job-takeover-${width}.png`), animations: "disabled" });
      await page.getByTestId("page-done").first().click();
      const deadline = Date.now() + 20_000;
      let reply = "";
      while (Date.now() < deadline) {
        const current = await (await api(jobs, `/api/conversations/${id}`)).json() as View;
        if (!current.busy) { reply = plain(current.messages.at(-1)?.content); break; }
        await Bun.sleep(100);
      }
      expect(reply).toMatch(/"handedOff": ?true/);
      await page.close();
    }
  } finally { await browser.close(); }
}, 120_000);

test("Browser jobs BJ-07 signIn hands off with an option to save the login, then signs in with the saved login after approval without exposing it", async () => {
  let cards: Record<string, unknown>[] = [];
  const first = await run(jobs, `
    await ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login" });
    const handed = await ox.web.browser.signIn({ purpose: "Sign in to the shop" });
    const account = await ox.web.browser.readText({ purpose: "Check the account" });
    await ox.web.browser.navigate({ purpose: "Sign out", url: BASE + "/logout" });
    const saved = await ox.web.browser.signIn({ purpose: "Sign in again" });
    const again = await ox.web.browser.readText({ purpose: "Check the account" });
    return { handed, account: account.text, saved, again: again.text };`,
  async (prompt, view) => {
    const card = view.blocks.map(block => block.kind).find(kind => kind.promptId === prompt.id);
    if (card?.promptKind === "page") {
      cards.push(card);
      const filled = await api(jobs, `/api/pages/${encodeURIComponent(String(card.page))}/sign-in`, { method: "POST",
        body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: true }) });
      expect(filled.status).toBe(200);
      return { answer: "Hand back" };
    }
    if (prompt.options.includes("Approve once")) { cards.push({ approval: prompt.prompt }); return { answer: "Approve once" }; }
    return { answer: "Approve" };
  });
  const result = first.result;
  expect(cards[0]).toMatchObject({ promptKind: "page", login: true, saveLogin: true, done: "Hand back" });
  expect(result.handed).toMatchObject({ status: "handedOff" });
  expect(result.account).toContain("Signed in as ada@example.com");
  const approval = String(cards[1]?.approval ?? "");
  expect(approval).toContain("saved login");
  expect(approval).toContain("a***@example.com");
  expect(result.saved).toMatchObject({ status: "signedIn", savedLogin: true });
  expect(result.again).toContain("Signed in as ada@example.com");
  expect(JSON.stringify(first.view.messages)).not.toContain("correct horse");
  const stores = await Array.fromAsync(new Bun.Glob("**/secrets.json").scan({ cwd: jobs.data, absolute: true }));
  const entries = (await Promise.all(stores.map(file => Bun.file(file).json()))).flatMap(store => (store as { entries: { website?: unknown; value: Record<string, string> }[] }).entries);
  expect(entries.some(entry => entry.website && entry.value.url.startsWith(base) && entry.value.username === "ada@example.com")).toBe(true);
  const logs = await Array.fromAsync(new Bun.Glob("**/*.jsonl").scan({ cwd: jobs.data, absolute: true }));
  for (const file of logs) expect(await Bun.file(file).text()).not.toContain("correct horse");
}, 90_000);

test("One sign-in OS-01 with the flag, a sign-in the user asked for shows one card; afterwards visit, read and typing on that site need no more cards for the task. Without the flag a url is refused", async () => {
  const flagged = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_ONE_SIGN_IN: "1" });
  try {
    const cards: string[] = [];
    const turn = await run(flagged, `
      const handed = await ox.web.browser.signIn({ purpose: "Sign in to the shop", url: BASE + "/login" });
      const state = await ox.web.browser.getPageState({ purpose: "Check after sign-in" });
      const account = await ox.web.browser.readText({ purpose: "Check the account" });
      await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
      await ox.web.browser.interact({ purpose: "Search", action: "type", target: { label: "Search" }, text: "cat food" });
      return { handed, account: account.text };`,
    async (prompt, view) => {
      const card = view.blocks.map(block => block.kind).find(kind => kind.promptId === prompt.id);
      cards.push(String(card?.promptKind ?? "approval") + ": " + prompt.prompt);
      if (card?.promptKind === "page") {
        const filled = await api(flagged, `/api/pages/${encodeURIComponent(String(card.page))}/sign-in`, { method: "POST",
          body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: false }) });
        expect(filled.status).toBe(200);
        return { answer: "Hand back" };
      }
      return { answer: "Approve" };
    });
    expect(turn.result.handed).toMatchObject({ status: "handedOff" });
    expect(turn.result.account).toContain("Signed in as ada@example.com");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatch(/^page: Sign in to [^\n]+\n\nSign in yourself/);
  } finally { await stopHost(flagged); }
  // Without the flag, signIn keeps its old contract.
  const plainTurn = await run(jobs, `return await attempt(() => ox.web.browser.signIn({ purpose: "Sign in", url: BASE + "/login" }));`, async () => ({ answer: "Approve" }));
  expect(plainTurn.result.code).toBe("invalid_argument");
}, 120_000);

test("Browser trust BR-01 with the flag, a chat the user started visits, reads, types and clicks on any site without cards; the final commit step and the user's own Ask rule still ask", async () => {
  const flagged = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_BROWSER_TRUST: "1" });
  try {
    const free = await run(flagged, `
      await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
      const page = await ox.web.browser.readText({ purpose: "Read the shop" });
      await ox.web.browser.interact({ purpose: "Search", action: "type", target: { label: "Search" }, text: "cat food" });
      const added = await ox.web.browser.interact({ purpose: "Add Friskies", action: "click", target: { label: "Add to cart", index: 1 } });
      return { page: page.text, added };`);
    expect(free.prompts).toHaveLength(0);
    expect(free.result.added).toMatchObject({ url: `${base}/cart` });
    const commits: string[] = [];
    const order = await run(flagged, `
      await ox.web.browser.navigate({ purpose: "Open cart", url: BASE + "/cart" });
      return await attempt(() => ox.web.browser.interact({ purpose: "Place the order", action: "click", target: { label: "Place order" }, commits: "Pay $52.51 for Friskies" }));`,
    prompt => { commits.push(prompt.prompt); return { answer: "Deny" }; });
    expect(commits).toHaveLength(1);
    expect(commits[0]).toContain("Pay $52.51 for Friskies");
    expect(order.result).toMatchObject({ code: "permission_denied" });
    expect((await api(flagged, "/api/permissions", { method: "PUT", body: JSON.stringify({ scope: "action", id: "ox.web.browser.read", policy: "ask" }) })).status).toBe(200);
    const asked = await run(flagged, `
      await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
      return await attempt(() => ox.web.browser.readText({ purpose: "Read the shop" }));`, () => ({ answer: "Deny" }));
    expect(asked.prompts.length).toBeGreaterThan(0);
    expect(asked.result).toMatchObject({ code: "permission_denied" });
  } finally { await stopHost(flagged); }
}, 120_000);

test("One sign-in OS-02 through the UI: a saved login that lands on a passkey step hands the page to the user (not 'signed in'); after Hand back the agent reads the account without more cards, even where the user chose Always approve before", async () => {
  const session = await presenceSession(true, true, { OPENOX_ONE_SIGN_IN: "1" });
  const out = process.env.OPENOX_TEST_ARTIFACTS;
  const chat = async () => (await (await api(session.host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
  const answerAll = async (id: number, answer: (prompt: Prompt, view: View) => Promise<Record<string, unknown> | null>) => {
    for (const until = Date.now() + 40_000; Date.now() < until; await Bun.sleep(100)) {
      const view = (await (await api(session.host, `/api/conversations/${id}`)).json()) as View;
      if (view.pendingPrompt) {
        const reply = await answer(view.pendingPrompt, view);
        if (reply) await api(session.host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id, ...reply }) });
      }
      else if (!view.busy) return view;
    }
    throw new Error("script did not finish");
  };
  try {
    // Earlier, the user chose Always approve for visiting and typing on this site (the owner's Google case).
    const earlier = await chat();
    await session.send(earlier, `await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });\nawait ox.web.browser.interact({ purpose: "Search", action: "type", target: { label: "Search" }, text: "x" });\nreturn "ok";`);
    await answerAll(earlier, async prompt => ({ answer: prompt.options.includes("Always approve") ? "Always approve" : "Approve" }));
    // And saved a login for it.
    const saving = await chat();
    await session.send(saving, `await ox.web.browser.signIn({ purpose: "Sign in", url: BASE + "/login" });\nawait ox.web.browser.navigate({ purpose: "Sign out", url: BASE + "/logout" });\nreturn "ok";`);
    await answerAll(saving, async (prompt, view) => {
      const card = view.blocks.map(block => block.kind).find(kind => kind.promptId === prompt.id);
      if (card?.promptKind === "page") {
        await api(session.host, `/api/pages/${encodeURIComponent(String(card.page))}/sign-in`, { method: "POST", body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: true }) });
        return { answer: "Hand back" };
      }
      return { answer: "Approve" };
    });
    // Now the user's request, answered from the chat UI like a person would.
    const id = await chat();
    const page = await session.open(1280, 860);
    await page.goto(page.url().replace(/#.*$/, `#/c/${id}`));
    await page.getByTestId("transcript").waitFor();
    expect((await session.send(id, `const signed = await ox.web.browser.signIn({ purpose: "Sign in to the shop", url: BASE + "/login3" });
const state = await ox.web.browser.getPageState({ purpose: "Check after sign-in" });
const account = await ox.web.browser.readText({ purpose: "Check the account" });
return { signed, account: account.text };`)).status).toBe(202);
    await page.getByRole("button", { name: "Approve once" }).click({ timeout: 20_000 });
    // The saved login only gets as far as the passkey step: the page is handed to the user, not reported as signed in.
    const handBack = page.getByRole("button", { name: "Hand back" });
    await handBack.waitFor({ timeout: 20_000 });
    if (out) await page.screenshot({ path: join(out, "os02-passkey-handoff.png"), animations: "disabled" });
    const pending = ((await (await api(session.host, `/api/conversations/${id}`)).json()) as View);
    const card = pending.blocks.map(block => block.kind).find(kind => kind.promptId === pending.pendingPrompt?.id);
    expect(card?.promptKind).toBe("page");
    // The passkey step was skipped with the site's own "Try another way": the user gets the options that work here.
    expect(String(card?.prompt ?? pending.pendingPrompt?.prompt)).toContain("choose how to confirm");
    expect(pending.blocks.length).toBeGreaterThan(0);
    // The user confirms with their passkey on the live page.
    expect((await api(session.host, `/api/pages/${encodeURIComponent(String(card!.page))}/input`, { method: "POST", body: JSON.stringify({ type: "key", key: "Enter" }) })).status).toBe(200);
    await Bun.sleep(800);
    await handBack.click();
    const handed = pending.pendingPrompt!.id;
    const done = await answerAll(id, async prompt => { if (prompt.id === handed) return null; throw new Error(`Unexpected card: ${prompt.prompt}`); });
    const reply = plain(done.messages.at(-1)?.content);
    expect(reply).toContain("Signed in as ada@example.com");
    const cards = done.blocks.map(block => block.kind).filter(kind => kind.type === "confirm");
    // One question to use the saved login, one hand-off for the passkey; no visit, read or interact cards.
    expect(cards.map(kind => [kind.promptKind, kind.title])).toEqual([["page", "Finish signing in to 127.0.0.1"]]);
    const text = JSON.stringify(done);
    expect(text).not.toMatch(/Share this site's page content|Allow Browser interact|Visit this website/);
    if (out) await page.screenshot({ path: join(out, "os02-done.png"), animations: "disabled" });
    await page.close();
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 180_000);

test("Browser jobs BJ-09 an approved extension is installed from the store, loaded into the job browser, listed and removed; a denied one is not installed", async () => {
  const asked: string[] = [];
  const { result } = await run(jobs, `
    const denied = await attempt(() => ox.web.browser.extensions.install({ purpose: "Install the cashback helper", id: ${JSON.stringify(extensionID)} }));
    const installed = await ox.web.browser.extensions.install({ purpose: "Install the cashback helper", id: ${JSON.stringify(extensionID)} });
    await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
    const withExtension = await ox.web.browser.readText({ purpose: "Read the page" });
    const listed = await ox.web.browser.extensions.list({ purpose: "List extensions" });
    const removed = await ox.web.browser.extensions.remove({ purpose: "Remove the helper", id: ${JSON.stringify(extensionID)} });
    await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/" });
    const without = await ox.web.browser.readText({ purpose: "Read the page" });
    const bad = await attempt(() => ox.web.browser.extensions.install({ purpose: "Bad id", id: "../../etc" }));
    return { denied, installed, withExtension: withExtension.text, listed, removed, without: without.text, bad, after: await ox.web.browser.extensions.list({ purpose: "List" }) };`,
  prompt => {
    if (prompt.options.includes("Approve once")) { asked.push(prompt.prompt); return { answer: asked.length === 1 ? "Deny" : "Approve once" }; }
    return { answer: "Approve" };
  });
  expect(result.denied).toMatchObject({ code: "permission_denied" });
  expect(asked[0]).toContain("Fixture Cashback 1.2.0");
  expect(asked[0]).toContain("<all_urls>");
  expect(asked[0]).toContain("storage");
  expect(result.installed).toMatchObject({ id: extensionID, name: "Fixture Cashback", version: "1.2.0" });
  expect(result.withExtension).toContain("Cashback ready");
  expect(result.listed.extensions).toEqual([expect.objectContaining({ id: extensionID, name: "Fixture Cashback", version: "1.2.0" })]);
  expect(result.removed).toMatchObject({ removed: true });
  expect(result.without).not.toContain("Cashback ready");
  expect(result.bad).toMatchObject({ code: "invalid_argument" });
  expect(result.after.extensions).toEqual([]);
}, 120_000);

test("Browser jobs BJ-12 Settings lists an installed extension under Passwords and removes it after confirming, at 1280 and 390", async () => {
  const muse = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${muse.port}`;
  try {
    for (const [width, language] of [[1280, "en"], [390, "zh-Hans"]] as const) {
      await run(muse, `return await ox.web.browser.extensions.install({ purpose: "Install the cashback helper", id: ${JSON.stringify(extensionID)} });`,
        prompt => ({ answer: prompt.options.includes("Approve once") ? "Approve once" : prompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }));
      const page = await browser.newPage({ viewport: { width, height: 860 }, serviceWorkers: "block" });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const pair = await (await api(muse, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
      await page.goto(origin); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
      await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill(`Ext ${width}`); await page.getByTestId("pair-submit").click();
      const start = page.getByTestId("onboarding-start");
      if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
      await page.goto(`${origin}/#/settings/secrets`);
      const item = page.getByTestId(`browser-extension-${extensionID}`);
      await item.waitFor({ timeout: 15_000 });
      expect(await item.innerText()).toContain("Fixture Cashback 1.2.0");
      expect(await page.getByTestId("browser-extensions").locator("..").innerText()).toContain(language === "en" ? "Browser extensions" : "浏览器扩展");
      expect(await page.getByTestId("muse-password-privacy").innerText()).toContain(language === "en" ? "only after you approve it" : "只有在你批准后");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-extensions-settings-${width}.png`), animations: "disabled" });
      await page.getByTestId(`browser-extension-remove-${extensionID}`).click();
      await page.getByRole("dialog").last().getByRole("button", { name: language === "en" ? "Remove" : "移除", exact: true }).last().click();
      await page.getByTestId("browser-extensions-empty").waitFor({ timeout: 15_000 });
      await page.close();
    }
  } finally { await browser.close(); await stopHost(muse); }
}, 150_000);

test("Browser settings BS-01–04 with rich pages, Settings → Browser shows the browser permission groups and Reset like Muse, shares rules with Permissions, and clears the job browser's cookies after confirming; without the gate there is no Browser row", async () => {
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const approve = (prompt: Prompt) => ({ answer: prompt.options.includes("Approve once") ? "Approve once" : prompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" });
  const cookie = async (host: Host) => (await run(host, `await ox.web.browser.navigate({ purpose: "Open the page", url: BASE + "/cookie-echo" }); return { page: await ox.web.browser.readText({ purpose: "Read it" }) };`, approve)).result;
  try {
    for (const rich of [true, false]) {
      const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", ...(rich ? { OPENOX_RICH_ANSWERS: "1", OPENOX_ASSISTANT_VOICE: "1" } : {}) });
      const origin = `http://127.0.0.1:${host.port}`;
      try {
        for (const [width, language] of (rich ? [[1280, "en"], [390, "zh-Hans"]] : [[1280, "en"]]) as [number, string][]) {
          const page = await browser.newPage({ viewport: { width, height: 860 }, serviceWorkers: "block" });
          await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
          const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
          await page.goto(origin); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
          await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill(`Browser ${width}`); await page.getByTestId("pair-submit").click();
          const start = page.getByTestId("onboarding-start");
          if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
          await page.goto(`${origin}/#/settings`);
          await page.getByTestId("settings-tab-general").waitFor({ timeout: 15_000 });
          if (!rich) {
            expect(await page.getByTestId("settings-tab-browser").count()).toBe(0);
            await page.goto(`${origin}/#/settings/browser`); await page.waitForTimeout(800);
            expect(await page.getByTestId("browser-settings").count()).toBe(0);
            await page.close(); continue;
          }
          const tabs = await page.locator(".settings-tabs [data-testid^=settings-tab-]").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));
          expect(tabs.slice(0, 2)).toEqual(["settings-tab-general", "settings-tab-browser"]);
          await page.getByTestId("settings-tab-browser").click();
          const panel = page.getByTestId("browser-settings");
          await panel.getByTestId("permission-action").first().waitFor({ timeout: 15_000 });
          const text = await panel.innerText();
          for (const label of language === "en" ? ["Read permissions", "Write and delete permissions", "Background actions", "Visit websites", "Download files", "Upload files", "Reset to defaults", "Cookies", "Clear browser cookies", "All websites. Clearing may sign you out."]
            : ["读取权限", "写入和删除权限", "后台操作", "访问网站", "下载文件", "上传文件", "恢复默认规则", "Cookie", "清除浏览器 Cookie"]) expect(text).toContain(label);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (process.env.OPENOX_TEST_ARTIFACTS) {
            await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-settings-${width}.png`), animations: "disabled" });
            await panel.getByTestId("browser-clear-cookies").scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-settings-${width}-cookies.png`), animations: "disabled" });
          }
          if (width === 1280) {
            await panel.getByTestId("permission-policy-ox.web.browser.download").click();
            await page.getByTestId("permission-option-allow").click();
            await panel.getByTestId("permission-policy-ox.web.browser.download").filter({ hasText: "Allow" }).waitFor({ timeout: 10_000 });
            const snapshot = await (await api(host, "/api/permissions/@muse")).json() as { objects: { connectors: { id: string; actions: { id: string; policy: string | null }[] }[] } };
            expect(snapshot.objects.connectors.find(row => row.id === "@browser")!.actions.find(action => action.id === "ox.web.browser.download")!.policy).toBe("allow");
            await run(host, `await ox.web.browser.navigate({ purpose: "Save a preference", url: BASE + "/cookie-set" }); return { saved: true };`, approve);
            expect(JSON.stringify(await cookie(host))).toContain("pref present");
            await panel.getByTestId("browser-clear-cookies").click();
            await page.getByRole("dialog").last().getByRole("button", { name: "Cancel", exact: true }).click();
            expect(JSON.stringify(await cookie(host))).toContain("pref present");
            await panel.getByTestId("browser-clear-cookies").click();
            await page.getByRole("dialog").last().getByRole("button", { name: "Clear", exact: true }).click();
            await page.getByText("Browser cookies cleared").waitFor({ timeout: 10_000 });
            expect(JSON.stringify(await cookie(host))).toContain("no pref");
          }
          await page.close();
        }
      } finally { await stopHost(host); }
    }
  } finally { await browser.close(); }
}, 240_000);

test("Phone keyboard: the composer uses 16 px text (no iOS zoom) and, with the keyboard up, the app fits above it with the tab bar out of the way; without rich pages the tab bar rule doesn't apply", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_ASSISTANT_VOICE: "1" });
  const { chromium, devices } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    const context = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
    await context.addInitScript(() => {
      // A stand-in for the iOS keyboard: shrink the visual viewport by 340 px while a text field has focus.
      const real = window.visualViewport!, target = new EventTarget();
      const shrunk = () => document.activeElement?.matches("textarea, input") ? 340 : 0;
      Object.defineProperty(window, "visualViewport", { value: new Proxy(real, { get: (t, k) => k === "height" ? t.height - shrunk() : k === "offsetTop" ? 0
        : k === "addEventListener" ? target.addEventListener.bind(target) : Reflect.get(t, k) }) });
      addEventListener("focusin", () => setTimeout(() => target.dispatchEvent(new Event("resize")), 30));
      addEventListener("focusout", () => setTimeout(() => target.dispatchEvent(new Event("resize")), 30));
    });
    const page = await context.newPage();
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Keyboard"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    const input = page.getByTestId("composer-input");
    await input.waitFor();
    expect(await input.evaluate(node => getComputedStyle(node).fontSize)).toBe("16px");
    expect(await page.getByTestId("muse-tabbar").isVisible()).toBe(true);
    await input.focus(); await page.waitForTimeout(300);
    const up = await page.evaluate(() => ({ keyboard: document.documentElement.hasAttribute("data-keyboard"), bottom: document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().bottom,
      visible: innerHeight - 340, tabbar: getComputedStyle(document.querySelector('[data-testid="muse-tabbar"]')!).display }));
    expect(up.keyboard).toBe(true); expect(up.tabbar).toBe("none"); expect(up.bottom).toBeLessThanOrEqual(up.visible + 1);
    await input.blur(); await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-keyboard"))).toBe(false);
    expect(await page.getByTestId("muse-tabbar").isVisible()).toBe(true);
  } finally { await browser.close(); await stopHost(host); }
}, 90_000);

test("Stop between a finished step and the agent's next reply still leaves a visible Stopped line", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" });
  try {
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from('return "HOLD_AFTER_TOOL";').toString("base64")}` }) })).status).toBe(202);
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(100)) {
      const view = await (await api(host, `/api/conversations/${id}`)).json() as View;
      if (view.messages.some(message => message.role === "toolResult")) break;
    }
    await Bun.sleep(500);
    expect((await api(host, `/api/conversations/${id}/stop`, { method: "POST" })).status).toBe(200);
    let view = await (await api(host, `/api/conversations/${id}`)).json() as View;
    for (const until = Date.now() + 15_000; view.busy && Date.now() < until; await Bun.sleep(100)) view = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(view.busy).toBe(false);
    const kinds = view.blocks.map(block => block.kind as { type: string; failure?: boolean; items?: { text?: string }[] });
    const visible = kinds.filter(kind => kind.type === "toolStopped" || kind.type === "agentContent" && kind.failure && kind.items?.[0]?.text === "Stopped.");
    expect(visible.length).toBe(1);
  } finally { await stopHost(host); }
}, 60_000);

test("Browser jobs BJ-13 with parity permissions, an approved job page loads third-party resources, follows redirects to other sites and opens popups; without jobs they stay blocked", async () => {
  const script = `
    await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/cross" });
    const jobs = typeof ox.web.browser.interact === "function";
    const moved = jobs ? await ox.web.browser.interact({ purpose: "Continue", action: "click", target: { label: "Continue to partner" } }) : null;
    if (jobs) { await ox.web.browser.navigate({ purpose: "Back to the shop", url: BASE + "/cross" }); await ox.web.browser.interact({ purpose: "Partner sign-in", action: "click", target: { label: "Sign in with Partner" } }); }
    return { moved };`;
  const answer = (prompt: Prompt) => ({ answer: prompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" });
  const parity = { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" };
  const off = await startHost(false, parity);
  try { partnerHits.length = 0; await run(off, script, answer); expect(partnerHits).not.toContain("/pixel"); } finally { await stopHost(off); }
  const on = await startHost(true, parity);
  try {
    partnerHits.length = 0;
    const { result } = await run(on, script, answer);
    expect(partnerHits).toContain("/pixel");
    expect(result.moved.url).toBe(`${base.replace("127.0.0.1", "hop.localhost")}/landing`);
    expect(partnerHits).toContain("/landing");
    for (const until = Date.now() + 5_000; !partnerHits.includes("/landing?popup=1") && Date.now() < until;) await Bun.sleep(100);
    expect(partnerHits).toContain("/landing?popup=1");
  } finally { await stopHost(on); }
}, 150_000);

test("Browser jobs BJ-14 answering a take-over card renews the job's permission scope, so the agent continues after a long hand-off", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OX_TEST_TASK_TTL_MS: "3000" });
  try {
    const { result } = await run(host, `
      await ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });
      await ox.web.browser.waitForUserInteraction({ purpose: "Let the user check", instructions: "Check the cart, then hand back." });
      return { after: await attempt(() => ox.web.browser.readText({ purpose: "Read the cart again" })) };`,
    async prompt => {
      if (prompt.options.includes("Done")) { await Bun.sleep(4_500); return { answer: "Done" }; }
      return { answer: prompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" };
    });
    expect(result.after.ok?.text).toContain("Your cart");
  } finally { await stopHost(host); }
}, 90_000);

async function panelCheck(jobsOn: boolean) {
  const host = await startHost(jobsOn, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    for (const [width, language] of jobsOn ? [[1280, "en"], [390, "zh-Hans"]] as const : [[1280, "en"]] as const) {
      const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
      const script = `const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });\nawait ox.web.browser.waitForUserInteraction({ purpose: "Your turn", instructions: "Check the cart, then hand back." });\nreturn { done: true };`;
      expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(script).toString("base64")}` }) })).status).toBe(202);
      let handoff = "";
      for (const until = Date.now() + 20_000; Date.now() < until && !handoff;) {
        const pending = ((await (await api(host, `/api/conversations/${id}`)).json()) as View).pendingPrompt;
        if (pending?.options.includes("Done")) handoff = pending.id;
        else if (pending) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: pending.id, answer: pending.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
        await Bun.sleep(100);
      }
      expect(handoff).not.toBe("");
      const page = await browser.newPage({ viewport: { width, height: 860 }, serviceWorkers: "block" });
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
      await page.goto(origin); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
      await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill(`Panel ${width}`); await page.getByTestId("pair-submit").click();
      const start = page.getByTestId("onboarding-start");
      if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
      await page.goto(`${origin}/#/c/${id}`);
      await page.getByTestId("pending-page").first().waitFor({ timeout: 15_000 });
      const panel = page.getByTestId("browser-panel");
      if (!jobsOn) { await page.waitForTimeout(1_500); expect(await panel.count()).toBe(0); }
      else {
        await panel.waitFor({ timeout: 10_000 });
        await page.waitForFunction(() => document.querySelector<HTMLImageElement>('[data-testid="browser-panel-image"]')?.src.startsWith("data:image"), null, { timeout: 15_000 });
        expect(await page.getByTestId("browser-panel-site").first().innerText()).toContain("127.0.0.1");
        expect(await page.getByTestId("browser-panel-status").innerText()).toBe(language === "en" ? "Your turn" : "轮到你了");
        expect(await page.getByTestId("browser-panel-takeover").innerText()).toBe(language === "en" ? "Take over" : "接管浏览器");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const card = page.getByTestId("pending-page").last();
        expect(await card.innerText()).toContain(language === "en" ? "Your turn on the computer" : "需要你接管电脑");
        expect(await card.getByTestId("page-takeover").innerText()).toBe(language === "en" ? "Take over" : "接管");
        if (width >= 1100) {
          expect(await page.getByTestId("muse-agent-computer").count()).toBe(0);
          expect(await page.getByTestId("muse-agent-screen").getByTestId("browser-panel").count()).toBe(1);
          expect(await page.getByTestId("muse-agent-activity").count()).toBe(1);
          const [chat, side, screen] = await Promise.all([page.getByTestId("transcript").boundingBox(), panel.boundingBox(), page.locator(".browser-panel-stage").first().boundingBox()]);
          expect(side!.x).toBeGreaterThanOrEqual(chat!.x + chat!.width - 1);
          expect(screen!.width).toBeGreaterThan(screen!.height);
          expect(screen!.width).toBeGreaterThan(440);
        }
        if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `browser-panel-${width}.png`), animations: "disabled" });
        await page.getByTestId("browser-panel-takeover").click();
        await page.getByTestId("viewer-stage").first().waitFor({ timeout: 10_000 });
        if (width >= 1100) {
          await page.keyboard.press("Escape");
          const idle = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
          await page.goto(`${origin}/#/c/${idle}`);
          await page.getByTestId("muse-agent-screen").getByTestId("computer-idle").waitFor({ timeout: 10_000 });
          expect(await page.getByTestId("muse-agent-screen").innerText()).toContain("Idle");
          if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `computer-idle-${width}.png`), animations: "disabled" });
        }
      }
      await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: handoff, answer: "Done" }) });
      await page.close();
    }
  } finally { await browser.close(); await stopHost(host); }
}

test("Browser jobs BJ-15/16 the chat shows the assistant's live computer as a Computer tab in the agent column (desktop) or a top bar (phone), with status and take-over", async () => {
  await panelCheck(true);
}, 150_000);

test("Browser jobs BJ-17 without the gate the chat shows no browser panel", async () => {
  await panelCheck(false);
}, 90_000);

test("Browser jobs BJ-22 the chat stays still while the agent works: no list or panel reload flashes, blocks are kept and agent tabs switch in place", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_PROACTIVE_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  const runScript = async (id: number, script: string) => {
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(`const BASE = ${JSON.stringify(base)};\n${script}`).toString("base64")}` }) })).status).toBe(202);
    for (const until = Date.now() + 40_000; Date.now() < until;) {
      const view = (await (await api(host, `/api/conversations/${id}`)).json()) as View;
      if (view.pendingPrompt) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id, answer: view.pendingPrompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      else if (!view.busy) return;
      await Bun.sleep(100);
    }
    throw new Error("script did not finish");
  };
  try {
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    await runScript(id, `await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/cart" });\nreturn "ok";`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Stability"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    await page.getByTestId("muse-agent-screen").waitFor({ timeout: 15_000 });
    await page.locator("[data-block]").first().waitFor();
    await page.waitForTimeout(1_500);
    await page.evaluate(() => {
      const w = window as unknown as { stab: { list: number; panel: number }; kept: Element };
      w.stab = { list: 0, panel: 0 };
      w.kept = document.querySelector("[data-block]")!;
      new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) if (node instanceof Element) {
        if (node.matches('[data-testid="conversation-list-loading"]') || node.querySelector('[data-testid="conversation-list-loading"]')) w.stab.list++;
        if (node.matches('[data-testid="muse-agent-loading"]') || node.querySelector('[data-testid="muse-agent-loading"]')) w.stab.panel++;
      } }).observe(document.body, { childList: true, subtree: true });
    });
    await runScript(id, ["/login", "/cart", "/login", "/cart", "/login", "/cart"].map(path => `await ox.web.browser.navigate({ purpose: "Move", url: BASE + "${path}" });`).join("\n") + `\nreturn "moved";`);
    await page.waitForTimeout(2_000);
    const counts = await page.evaluate(() => {
      const w = window as unknown as { stab: { list: number; panel: number }; kept: Element };
      return { ...w.stab, kept: w.kept.isConnected };
    });
    expect(counts).toEqual({ list: 0, panel: 0, kept: true });
    await page.evaluate(() => {
      const w = window as unknown as { marks: Element[] };
      w.marks = [document.querySelector('[data-testid="muse-agent"]')!, document.querySelector('[data-testid="muse-agent-screen"]')!, document.querySelector('[data-testid="muse-agent-avatar-image"]')!];
    });
    await page.getByTestId("muse-agent-approvals").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="muse-agent-approvals"]')?.getAttribute("aria-selected") === "true");
    await page.getByTestId("muse-agent-activity").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="muse-agent-activity"]')?.getAttribute("aria-selected") === "true");
    expect(await page.evaluate(() => (window as unknown as { marks: Element[] }).marks.map(element => element.isConnected))).toEqual([true, true, true]);
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

test("Browser jobs BJ-24 while a reply is in progress the chat list only changes when a row changes: rows are kept and the working indicator is not restarted", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_PROACTIVE_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    const create = async () => (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    const id = await create(), other = await create();
    const settle = async (chat: number) => {
      for (const until = Date.now() + 40_000; Date.now() < until; await Bun.sleep(100)) {
        const view = (await (await api(host, `/api/conversations/${chat}`)).json()) as View;
        if (view.pendingPrompt) await api(host, `/api/conversations/${chat}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id, answer: view.pendingPrompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
        else if (!view.busy) return;
      }
      throw new Error("script did not finish");
    };
    for (const chat of [id, other]) {
      await api(host, `/api/conversations/${chat}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(`const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/cart" });\nreturn "ready";`).toString("base64")}` }) });
      await settle(chat);
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("List"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    await page.getByTestId(`conversation-${other}`).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    await page.evaluate(([chat, idle]) => {
      const w = window as unknown as { listStab: { rows: number; loaders: number; idleKept: () => boolean } };
      const list = document.querySelector('[data-testid="conversation-list"]')!, kept = document.querySelector(`[data-testid="conversation-${idle}"]`)!;
      const rows = new Set(list.querySelectorAll(".conversation-row")), loaders = new Set<Element>();
      w.listStab = { rows: 0, loaders: 0, idleKept: () => kept.isConnected };
      new MutationObserver(() => {
        for (const row of list.querySelectorAll(".conversation-row")) if (!rows.has(row)) { rows.add(row); w.listStab.rows++; }
        const spinner = list.querySelector(`[data-testid="conversation-${chat}"] .ox-loader`);
        if (spinner && !loaders.has(spinner)) { loaders.add(spinner); w.listStab.loaders++; }
      }).observe(list, { childList: true, subtree: true });
    }, [id, other]);
    const script = `const BASE = ${JSON.stringify(base)};\n` + ["/login", "/cart", "/login", "/cart", "/login", "/cart"].map(path => `await ox.web.browser.navigate({ purpose: "Move", url: BASE + "${path}" });`).join("\n") + `\nreturn "moved";`;
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(script).toString("base64")}` }) })).status).toBe(202);
    await page.locator(`[data-testid="conversation-${id}"] .ox-loader`).waitFor({ timeout: 10_000 });
    await settle(id);
    await page.locator(`[data-testid="conversation-${id}"] .ox-loader`).waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForTimeout(1_000);
    expect(await page.evaluate(() => { const s = (window as unknown as { listStab: { rows: number; loaders: number; idleKept: () => boolean } }).listStab; return { rows: s.rows, loaders: s.loaders, idleKept: s.idleKept() }; }))
      .toEqual({ rows: 0, loaders: 1, idleKept: true });
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

async function presenceSession(gate: boolean, rich = false, extra: Record<string, string> = {}) {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_PROACTIVE_AGENT: "1", ...(gate ? { OPENOX_AGENT_PRESENCE: "1" } : {}),
    ...(rich ? { OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1" } : {}), ...extra });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  const settle = async (chat: number) => {
    for (const until = Date.now() + 40_000; Date.now() < until; await Bun.sleep(100)) {
      const view = (await (await api(host, `/api/conversations/${chat}`)).json()) as View;
      if (view.pendingPrompt) await api(host, `/api/conversations/${chat}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id, answer: view.pendingPrompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      else if (!view.busy) return;
    }
    throw new Error("script did not finish");
  };
  const send = (chat: number, body: string) => api(host, `/api/conversations/${chat}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(`const BASE = ${JSON.stringify(base)};\n${body}`).toString("base64")}` }) });
  const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
  await send(id, `await ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/cart" });\nreturn "ready";`); await settle(id);
  const open = async (width: number, height: number) => {
    const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Presence"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    await page.locator("[data-block]").first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    return page;
  };
  return { host, browser, id, open, send, settle };
}

test("Agent presence AP-01/02/03 the agent sits at the top centre of the chat with a live status, and opens the agent column on click", async () => {
  const { host, browser, id, open, send, settle } = await presenceSession(true);
  try {
    const page = await open(1280, 860);
    expect(await page.getByTestId("muse-agent").count()).toBe(0);
    const presence = page.getByTestId("agent-presence");
    await presence.waitFor();
    const box = await page.evaluate(() => {
      const p = document.querySelector('[data-testid="agent-presence-avatar"]')!.getBoundingClientRect(), c = document.querySelector(".chat-stage")!.getBoundingClientRect();
      return { offset: Math.abs(p.left + p.width / 2 - (c.left + c.width / 2)), size: Math.round(p.width), status: !!document.querySelector('[data-testid="agent-presence-status"]:not([hidden])'),
        name: document.querySelector('[data-testid="agent-presence-name"]')?.textContent?.trim() ?? "" };
    });
    expect(box.offset).toBeLessThanOrEqual(2); expect(box.size).toBe(56); expect(box.status).toBe(false); expect(box.name.length).toBeGreaterThan(0);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "presence-idle-1280.png") });
    await page.evaluate(() => {
      const w = window as unknown as { seen: string[]; same: () => boolean };
      const el = document.querySelector('[data-testid="agent-presence"]')!, img = el.querySelector("img")!;
      w.seen = [];
      const look = () => { const s = el.querySelector<HTMLElement>('[data-testid="agent-presence-status"]'); const text = s && !s.hidden ? s.textContent!.trim() : ""; if (w.seen.at(-1) !== text) w.seen.push(text); };
      new MutationObserver(look).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
      w.same = () => el.isConnected && img.isConnected;
    });
    expect((await send(id, ["/login", "/cart", "/login", "/cart"].map(path => `await ox.web.browser.navigate({ purpose: "Check the shop page", url: BASE + "${path}" });`).join("\n") + `\nreturn "moved";`)).status).toBe(202);
    await page.getByTestId("agent-presence-status").waitFor({ timeout: 10_000 });
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "presence-working-1280.png"), animations: "disabled" });
    await settle(id);
    await page.waitForTimeout(1_500);
    const seen = await page.evaluate(() => { const w = window as unknown as { seen: string[]; same: () => boolean }; return { seen: w.seen, same: w.same() }; });
    expect(seen.same).toBe(true);
    expect(seen.seen).toContain("Check the shop page");
    expect(seen.seen.at(-1)).toBe("");
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId("muse-agent").waitFor();
    expect(await presence.isVisible()).toBe(false);
    await page.getByTestId("muse-agent-close").click();
    await presence.waitFor({ state: "visible" });
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

test("Agent presence AP-04/05 compact layout keeps the agent clear of the title bar and composer, and a sent message settles below it, not under it; without the gate nothing changes", async () => {
  const on = await presenceSession(true);
  try {
    const page = await on.open(430, 900);
    await page.getByTestId("agent-presence").waitFor();
    const overlap = await page.evaluate(() => {
      const r = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      const p = r('[data-testid="agent-presence"]'), head = r(".conversation-header"), composer = r(".composer"), stage = r(".chat-stage");
      const bar = document.querySelector<HTMLElement>('[data-testid="browser-panel"]:not([hidden])')?.getBoundingClientRect();
      return { head: p.top < head.bottom - 0.5, composer: p.bottom > composer.top + 0.5, browserBar: !!bar && bar.height > 0 && p.top < bar.bottom - 0.5 && p.bottom > bar.top + 0.5,
        offset: Math.abs(p.left + p.width / 2 - (stage.left + stage.width / 2)) };
    });
    expect(overlap).toEqual({ head: false, composer: false, browserBar: false, offset: expect.any(Number) });
    expect(overlap.offset).toBeLessThanOrEqual(2);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "presence-idle-430.png") });
    await page.getByTestId("composer-input").fill("Plain hello from the phone");
    await page.getByTestId("send").click();
    await page.getByText("Plain hello from the phone").last().waitFor();
    await page.waitForTimeout(2_000);
    const pinned = await page.evaluate(() => {
      const bubbles = [...document.querySelectorAll('[data-testid="user-message"]')], last = bubbles[bubbles.length - 1]!.getBoundingClientRect();
      return { bubbleTop: Math.round(last.top), presenceBottom: Math.round(document.querySelector('[data-testid="agent-presence"]')!.getBoundingClientRect().bottom) };
    });
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "presence-sent-430.png") });
    expect(pinned.bubbleTop).toBeGreaterThanOrEqual(pinned.presenceBottom);
    await page.close();
  } finally { await on.browser.close(); await stopHost(on.host); }
  const off = await presenceSession(false);
  try {
    const page = await off.open(1280, 860);
    await page.getByTestId("muse-agent").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("agent-presence").count()).toBe(0);
    await page.close();
  } finally { await off.browser.close(); await stopHost(off.host); }
}, 200_000);

test("Agent presence AP-06 like Muse, the rail has no agent avatar in chat but shows it at the top on other pages, without moving the rows; without the gate the rail avatar stays", async () => {
  const on = await presenceSession(true);
  try {
    const page = await on.open(1280, 860);
    for (const hash of [`#/c/${on.id}`, "#/goals", "#/library/spaces"]) {
      await page.evaluate(target => { location.hash = target; }, hash);
      await page.getByTestId("muse-rail").waitFor();
      await page.waitForTimeout(500);
      const rail = await page.evaluate(() => {
        const rail = document.querySelector('[data-testid="muse-rail"]')!, [first, second] = [...rail.querySelectorAll(".muse-rail-pages > a, .muse-rail-pages > button")].map(b => b.getBoundingClientRect());
        const top = rail.getBoundingClientRect().top, centre = (r: DOMRect) => r.top + r.height / 2 - top;
        return { avatar: rail.querySelectorAll('[data-testid="muse-agent-open"]').length, first: rail.querySelector("a, button")!.getAttribute("data-testid"), centre: centre(first!), step: centre(second!) - centre(first!) };
      });
      expect({ hash, avatar: rail.avatar, first: rail.first }).toEqual({ hash, avatar: hash.startsWith("#/c/") ? 0 : 1, first: hash.startsWith("#/c/") ? "muse-chat" : "muse-agent-open" });
      // Measured on muse.ai 2026-11-26: Chat row 128px from the top, 54px rows.
      expect(Math.abs(rail.centre - 155)).toBeLessThanOrEqual(3);
      expect(rail.step).toBe(54);
    }
    await page.evaluate(target => { location.hash = target; }, `#/c/${on.id}`);
    await page.getByTestId("agent-presence-name").waitFor();
    expect((await page.getByTestId("agent-presence-name").textContent())?.trim().length).toBeGreaterThan(0);
    await page.close();
  } finally { await on.browser.close(); await stopHost(on.host); }
  const off = await presenceSession(false);
  try {
    const page = await off.open(1280, 860);
    await page.evaluate(() => { location.hash = "#/goals"; });
    await page.getByTestId("muse-rail").waitFor();
    expect(await page.locator('[data-testid="muse-rail"] [data-testid="muse-agent-open"]').count()).toBe(1);
    await page.close();
  } finally { await off.browser.close(); await stopHost(off.host); }
}, 200_000);

test("Muse pages MP-01/02 like Muse, Feed, Ideas and Goals never show the agent column; returning to chat restores it; the rail avatar opens chat with the agent column", async () => {
  const on = await presenceSession(true);
  try {
    const page = await on.open(1280, 860);
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId("muse-agent").waitFor();
    for (const hash of ["#/feed", "#/ideas", "#/goals"]) {
      await page.evaluate(target => { location.hash = target; }, hash);
      await page.waitForTimeout(600);
      const layout = await page.evaluate(() => ({ agent: document.querySelectorAll('[data-testid="muse-agent"]').length, state: document.querySelector(".muse-shell")?.getAttribute("data-agent"),
        wide: Math.round(document.querySelector("main")!.getBoundingClientRect().width) }));
      expect({ hash, agent: layout.agent, state: layout.state }).toEqual({ hash, agent: 0, state: "closed" });
      expect(layout.wide).toBeGreaterThan(1000);
      if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, `mp01-${hash.slice(2)}.png`) });
    }
    await page.evaluate(target => { location.hash = target; }, `#/c/${on.id}`);
    await page.getByTestId("muse-agent").waitFor();
    await page.evaluate(() => { location.hash = "#/feed"; });
    await page.getByTestId("muse-agent-open").waitFor();
    await page.getByTestId("muse-agent-close").waitFor({ state: "detached" }).catch(() => {});
    await page.evaluate(target => { location.hash = target; }, `#/c/${on.id}`);
    await page.getByTestId("muse-agent-close").click();
    await page.evaluate(() => { location.hash = "#/goals"; });
    await page.getByTestId("muse-agent-open").click();
    await page.getByTestId("muse-agent").waitFor();
    expect(await page.evaluate(() => location.hash.startsWith("#/c/") || location.hash.startsWith("#/main") || location.hash === "#/")).toBe(true);
    await page.close();
  } finally { await on.browser.close(); await stopHost(on.host); }
}, 150_000);

test("Browser jobs BJ-18 the sign-in card leads with signing in yourself; the login form is a collapsed, optional way to sign in for you and hands back once signed in", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    const script = `const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login" });\nreturn await ox.web.browser.signIn({ purpose: "Sign in" });`;
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(script).toString("base64")}` }) })).status).toBe(202);
    let handoff = "";
    for (const until = Date.now() + 20_000; Date.now() < until && !handoff;) {
      const pending = ((await (await api(host, `/api/conversations/${id}`)).json()) as View).pendingPrompt;
      if (pending?.options.includes("Hand back")) handoff = pending.id;
      else if (pending) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: pending.id, answer: pending.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      await Bun.sleep(100);
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Sign-in card"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    const card = page.getByTestId("pending-page").last();
    await card.waitFor({ timeout: 15_000 });
    expect(await card.getByTestId("page-takeover").innerText()).toBe("I'll sign in myself");
    const details = card.locator("details.signin-details");
    expect(await details.evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    expect(await card.getByTestId("signin-username").isVisible()).toBe(false);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "signin-card-1280.png"), animations: "disabled" });
    await card.getByTestId("signin-for-me").click();
    await card.getByTestId("signin-username").fill("ada@example.com");
    await card.getByTestId("signin-password").fill("correct horse");
    await card.getByTestId("signin-submit").click();
    await card.waitFor({ state: "detached", timeout: 15_000 });
    expect(((await (await api(host, `/api/conversations/${id}`)).json()) as View).pendingPrompt?.id).not.toBe(handoff);
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 90_000);

test("Browser jobs BJ-19 a human check offers Let OpenOx try (clicks the checkbox and continues) or I'll do it (take-over)", async () => {
  const asked: string[][] = [];
  const { result } = await run(jobs, `
    await ox.web.browser.navigate({ purpose: "Open the check", url: BASE + "/human" });
    const tried = await ox.web.browser.humanCheck({ purpose: "Pass the robot check" });
    const after = await ox.web.browser.readText({ purpose: "Read the page" });
    await ox.web.browser.navigate({ purpose: "Open the check", url: BASE + "/human" });
    const mine = await ox.web.browser.humanCheck({ purpose: "Pass the robot check" });
    return { tried, after: after.text, mine };`,
  prompt => {
    if (prompt.options.includes("Let OpenOx try")) { asked.push(prompt.options); return { answer: asked.length === 1 ? "Let OpenOx try" : "I'll do it" }; }
    if (prompt.options.includes("Hand back")) return { answer: "Hand back" };
    return { answer: "Approve" };
  });
  expect(asked[0]).toEqual(["Let OpenOx try", "I'll do it", "Cancel"]);
  expect(result.tried).toMatchObject({ status: "passed", url: `${base}/cart` });
  expect(result.after).toContain("Your cart");
  expect(result.mine).toMatchObject({ status: "handedOff" });
}, 90_000);

test("Browser jobs BJ-20 the sign-in card offers I'll sign in myself or Sign in for me; Sign in for me fills a two-step login, saves it and hands back", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    const script = `const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/logout" });\nawait ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login2" });\nconst signed = await ox.web.browser.signIn({ purpose: "Sign in" });\nconst account = await ox.web.browser.readText({ purpose: "Check" });\nreturn { signed, account: account.text };`;
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(script).toString("base64")}` }) })).status).toBe(202);
    for (let until = Date.now() + 20_000; Date.now() < until;) {
      const pending = ((await (await api(host, `/api/conversations/${id}`)).json()) as View).pendingPrompt;
      if (pending?.options.includes("Hand back")) break;
      if (pending) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: pending.id, answer: pending.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      await Bun.sleep(100);
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Sign-in options"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    const card = page.getByTestId("pending-page").last();
    await card.waitFor({ timeout: 15_000 });
    expect(await card.getByTestId("page-takeover").innerText()).toBe("I'll sign in myself");
    expect(await card.getByTestId("signin-for-me").innerText()).toBe("Sign in for me");
    expect(await card.getByTestId("signin-username").isVisible()).toBe(false);
    await card.getByTestId("signin-for-me").click();
    await card.getByTestId("signin-username").fill("ada@example.com");
    await card.getByTestId("signin-password").fill("correct horse");
    await card.getByTestId("signin-save").check();
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "signin-options-1280.png"), animations: "disabled" });
    await card.getByTestId("signin-submit").click();
    let reply = "";
    for (let until = Date.now() + 20_000; Date.now() < until && !reply;) {
      const current = await (await api(host, `/api/conversations/${id}`)).json() as View;
      const pending = current.pendingPrompt;
      if (pending && !pending.options.includes("Hand back")) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: pending.id, answer: pending.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      else if (!current.busy) reply = plain(current.messages.at(-1)?.content);
      await Bun.sleep(200);
    }
    expect(reply).toContain("handedOff");
    expect(reply).toContain("Signed in as ada@example.com");
    expect(reply).not.toContain("correct horse");
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 120_000);

test("Browser jobs CO-01 with rich pages the agent column looks like Muse's while the computer is idle (full avatar, no empty screen) and shows the computer once the assistant opens a page", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Column"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    await page.goto(`${origin}/#/c/${id}`);
    await page.waitForTimeout(1_500);
    if (!await page.getByTestId("muse-agent").isVisible()) await page.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
    await page.getByTestId("muse-agent").waitFor();
    await page.waitForTimeout(800);
    expect(await page.getByTestId("muse-agent-screen").isVisible()).toBe(false);
    expect(Math.round((await page.getByTestId("muse-agent-avatar-image").boundingBox())!.width)).toBe(128);
    expect(await page.getByTestId("muse-agent-name").isVisible()).toBe(true);
    const width = (await page.getByTestId("muse-agent").boundingBox())!.width;
    expect(width).toBeLessThan(400);
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(`const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/cart" });\nreturn "ok";`).toString("base64")}` }) })).status).toBe(202);
    for (const until = Date.now() + 40_000; Date.now() < until;) {
      const view = (await (await api(host, `/api/conversations/${id}`)).json()) as View;
      if (view.pendingPrompt) await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id, answer: view.pendingPrompt.options.includes("Approve for this task") ? "Approve for this task" : view.pendingPrompt.options[0] }) });
      else if (!view.busy) break;
      await Bun.sleep(100);
    }
    await page.getByTestId("muse-agent-screen").waitFor({ timeout: 15_000 });
    await page.getByTestId("browser-panel-image").waitFor({ timeout: 15_000 });
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

test("Agent presence SS-01 with presence and rich pages, the assistant's live screen is visible while it uses a page: the desktop agent column opens to it, phones show the Computer bar", async () => {
  const session = await presenceSession(true, true);
  const out = process.env.OPENOX_TEST_ARTIFACTS;
  try {
    const desktop = await session.open(1280, 860);
    let pageChecks = 0;
    desktop.on("request", request => { if (/\/api\/pages\?conversation=/.test(request.url())) pageChecks++; });
    // Like Muse, the live browser shows as a floating pill at the top of the chat (thumbnail, "Browser", status); the column doesn't open by itself.
    expect(await desktop.getByTestId("muse-agent").count()).toBe(0);
    const pill = desktop.locator(".browser-panel[data-pill]");
    const held = `await ox.web.browser.navigate({ purpose: "Check the cart", url: BASE + "/cart" });\nawait ox.web.browser.navigate({ purpose: "Wait on a slow page", url: BASE + "/slow" });\nreturn "checked";`;
    expect((await session.send(session.id, held)).status).toBe(202);
    await pill.getByTestId("browser-panel-image").waitFor({ state: "visible", timeout: 15_000 });
    expect(await desktop.getByTestId("muse-agent").count()).toBe(0);
    const box = (await pill.boundingBox())!;
    expect({ width: box.width <= 380, height: Math.round(box.height), centred: Math.abs(box.x + box.width / 2 - (312 + (1280 - 312) / 2)) < 4 }).toEqual({ width: true, height: 60, centred: true });
    expect(await pill.textContent()).toContain("Browser");
    // The avatar's "Using the browser" line sits beside the pill, never on top of it.
    const status = desktop.getByTestId("agent-presence-status");
    await status.waitFor({ state: "visible", timeout: 10_000 });
    const [line, face] = [(await status.boundingBox())!, (await desktop.getByTestId("agent-presence-avatar").boundingBox())!];
    for (const other of [line, face]) expect(other.x >= box.x + box.width || other.y >= box.y + box.height || other.x + other.width <= box.x || other.y + other.height <= box.y).toBe(true);
    if (out) await desktop.screenshot({ path: join(out, "ss-1280.png"), animations: "disabled" });
    // Once the task is done the pill goes away (the owner, 2026-11-30): it only shows while the assistant is working or waiting for the user.
    await session.settle(session.id);
    await pill.waitFor({ state: "hidden", timeout: 10_000 });
    expect(pageChecks).toBeLessThan(12);
    await desktop.close();
    const phone = await session.open(390, 844);
    expect((await session.send(session.id, held)).status).toBe(202);
    await phone.locator(".browser-panel[data-pill]").getByTestId("browser-panel-image").waitFor({ state: "visible", timeout: 15_000 });
    if (out) await phone.screenshot({ path: join(out, "ss-390.png"), animations: "disabled" });
    // The pill's title opens the live view, like its thumbnail.
    await phone.locator(".browser-panel[data-pill] .browser-panel-heading").click();
    await phone.getByTestId("viewer-stage").waitFor({ state: "visible", timeout: 5_000 });
    await phone.keyboard.press("Escape");
    await phone.getByTestId("viewer-stage").waitFor({ state: "detached", timeout: 5_000 });
    await phone.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
    await phone.getByTestId("muse-agent").waitFor();
    await phone.getByTestId("muse-agent-screen").waitFor({ state: "visible", timeout: 5_000 });
    if (out) await phone.screenshot({ path: join(out, "ss-390-sheet.png"), animations: "disabled" });
    await session.settle(session.id);
    await phone.close();
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 150_000);

test("Browser idle BI-01 with rich pages the assistant's tab closes after it sits idle (the browser itself stays), never while the chat works or someone watches it, and the next task reopens it", async () => {
  const session = await presenceSession(true, true, { OPENOX_BROWSER_IDLE_MS: "2000", OPENOX_MULTI_BROWSER: "1" });
  try {
    const pages = async () => (await (await api(session.host, `/api/pages?conversation=${session.id}`)).json() as { pages: { id: string; owner: string }[] }).pages
      .filter(page => page.owner === `browser:${session.id}`);
    // presenceSession left the assistant's tab open on the cart; someone watching it keeps it open past the idle time.
    const [tab] = await pages();
    expect(tab).toBeDefined();
    const watching = new AbortController();
    const stream = await api(session.host, `/api/pages/${encodeURIComponent(tab!.id)}/stream`, { signal: watching.signal });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader(); void (async () => { try { for (;;) if ((await reader.read()).done) break; } catch {} })();
    await Bun.sleep(5_000);
    expect((await pages()).length).toBe(1);
    watching.abort();
    // Unwatched and idle: closed.
    for (const until = Date.now() + 10_000; (await pages()).length && Date.now() < until;) await Bun.sleep(250);
    expect((await pages()).length).toBe(0);
    // Named and extra tabs the assistant opened close the same way.
    await session.send(session.id, `await ox.web.browser.navigate({ purpose: "Open a second browser", url: BASE + "/cart", browser: "compare" });\nreturn "named";`);
    await session.settle(session.id);
    const named = async () => (await (await api(session.host, `/api/pages?conversation=${session.id}`)).json() as { pages: { owner: string }[] }).pages.filter(page => page.owner.startsWith(`browser:${session.id}:`));
    for (const until = Date.now() + 10_000; (await named()).length && Date.now() < until;) await Bun.sleep(250);
    expect((await named()).length).toBe(0);
    // The next task opens a tab again, with the same browser profile.
    await session.send(session.id, `await ox.web.browser.navigate({ purpose: "Check the cart again", url: BASE + "/cart" });\nreturn "again";`);
    await session.settle(session.id);
    expect((await pages()).length).toBe(1);
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 120_000);

const scriptText = async (host: Host, chat: number) => {
  const view = (await (await api(host, `/api/conversations/${chat}`)).json()) as { blocks: { kind: { type: string; items?: { text?: string }[] } }[] };
  return view.blocks.filter(block => block.kind.type === "agentContent").flatMap(block => (block.kind.items ?? []).map(item => item.text ?? "")).join("\n");
};

test("Multiple browsers MB-01 with the gate one chat drives two browsers in parallel and lists them; without it the browser field is rejected", async () => {
  for (const gate of [true, false]) {
    const session = await presenceSession(true, true, gate ? { OPENOX_MULTI_BROWSER: "1" } : {});
    try {
      const chat = (await (await api(session.host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
      await session.send(chat, `const [a, b] = await Promise.all([
  ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" }),
  ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login", browser: "second" }).then(() => "second ok", error => "second " + error.code)]);
const list = typeof ox.web.browser.list !== "function" ? "not_supported" : await ox.web.browser.list({ purpose: "List browsers" }).then(value => value.browsers.map(item => item.name + "=" + item.url.replace(/^https?:\\/\\/[^/]+/, "")).sort().join(","), error => error.code);
return b + " | " + list;`);
      await session.settle(chat);
      const pages = (await (await api(session.host, `/api/pages?conversation=${chat}`)).json() as { pages: { owner: string; url: string }[] }).pages;
      const text = await scriptText(session.host, chat);
      if (gate) {
        expect(text).toContain("second ok | main=/cart,second=/login");
        expect(pages.map(page => page.owner).sort()).toEqual([`browser:${chat}`, `browser:${chat}:second`]);
      } else {
        expect(text).toContain("second invalid_argument | not_supported");
        expect(pages.map(page => page.owner)).toEqual([`browser:${chat}`]);
      }
    } finally { await session.browser.close(); await stopHost(session.host); }
  }
}, 240_000);

test("Phone sizes MP-25 with rich pages the phone uses Muse's sizes (52 px tab bar, 21 px tab icons, 40 px header buttons, 44 px avatar) and older messages fade out at the top once scrolled", async () => {
  const session = await presenceSession(true, true);
  const out = process.env.OPENOX_TEST_ARTIFACTS;
  try {
    await session.send(session.id, `return ${JSON.stringify(Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long answer so the chat scrolls.`).join("\\n\\n"))};`);
    await session.settle(session.id);
    const page = await session.open(390, 844);
    const sizes = await page.evaluate(() => {
      const box = (selector: string) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; };
      return { bar: box(".muse-tabbar"), icon: box(".muse-tab svg"), button: box(".topbar .icon-button"), avatar: box("[data-testid=agent-presence-avatar]") };
    });
    expect(sizes).toEqual({ bar: [390, 52], icon: [21, 21], button: [40, 40], avatar: [44, 44] });
    const mask = () => page.locator(".chat-stage > .scroller").evaluate(element => getComputedStyle(element).webkitMaskImage || getComputedStyle(element).maskImage);
    await page.locator(".chat-stage > .scroller").evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event("scroll")); });
    expect(await mask()).toBe("none");
    await page.locator(".chat-stage > .scroller").evaluate(element => { element.scrollTop = 600; element.dispatchEvent(new Event("scroll")); });
    expect(await mask()).toContain("linear-gradient");
    if (out) await page.screenshot({ path: join(out, "mp25-390.png"), animations: "disabled" });
    await page.close();
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 150_000);

test("Visible research VR-01 with the gate, pages the assistant reads show on the chat's Computer screen in a view-only tab it doesn't control; without the gate nothing opens", async () => {
  for (const gate of [true, false]) {
    const session = await presenceSession(true, true, gate ? { OPENOX_VISIBLE_RESEARCH: "1", OPENOX_MULTI_BROWSER: "1" } : {});
    const out = process.env.OPENOX_TEST_ARTIFACTS;
    try {
      const chat = (await (await api(session.host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
      // Parallel reads (a search reads its top pages at once) share one reading tab.
      await session.send(chat, `const [page] = await Promise.all(["/cart", "/cart?a", "/cart?b"].map(path => ox.web.fetch({ purpose: "Read the cart", url: BASE + path })));
const browsers = typeof ox.web.browser.list === "function" ? (await ox.web.browser.list({ purpose: "List" })).browsers.length : -1;
return "read " + page.status + " browsers " + browsers;`);
      await session.settle(chat);
      const owners = async () => (await (await api(session.host, `/api/pages?conversation=${chat}`)).json() as { pages: { owner: string; url: string }[] }).pages;
      if (!gate) { expect(await owners()).toEqual([]); continue; }
      for (let i = 0; i < 50 && !(await owners()).some(page => page.owner === `browser:${chat}#reading` && /\/cart/.test(page.url)); i++) await Bun.sleep(100);
      await Bun.sleep(1500);
      expect((await owners()).map(page => page.owner)).toEqual([`browser:${chat}#reading`]);
      const view = (await (await api(session.host, `/api/conversations/${chat}`)).json()) as { blocks: { kind: { type: string; items?: { text?: string }[] } }[] };
      expect(view.blocks.filter(block => block.kind.type === "agentContent").flatMap(block => (block.kind.items ?? []).map(item => item.text ?? "")).join("\n")).toContain("browsers 0");
      const desktop = await session.open(1280, 860);
      await desktop.goto(desktop.url().replace(/#.*$/, `#/c/${chat}`));
      // The task is done: no Browser card in the chat and no pill on top (the owner, 2026-11-30); the reading tab is still listed above.
      await desktop.getByTestId("transcript").waitFor();
      await Bun.sleep(1500);
      expect(await desktop.getByTestId("chat-browser-card").count()).toBe(0);
      expect(await desktop.locator(".browser-panel[data-pill]").isVisible()).toBe(false);
      if (out) await desktop.screenshot({ path: join(out, "vr-1280.png"), animations: "disabled" });
      await desktop.close();
    } finally { await session.browser.close(); await stopHost(session.host); }
  }
}, 240_000);

test("Browsers tab BT-01 with rich pages and several browsers, the agent's Browsers tab lists every open browser; + starts one the owner drives from an address bar, and the agent can be asked to take over", async () => {
  const session = await presenceSession(true, true, { OPENOX_MULTI_BROWSER: "1" });
  const out = process.env.OPENOX_TEST_ARTIFACTS;
  try {
    for (const [width, height] of [[390, 844], [1280, 860]] as const) {
      const page = await session.open(width, height);
      if (!await page.getByTestId("muse-agent").isVisible()) await page.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
      // With the Browsers tab, no screen sits above the agent's tabs (like Muse).
      expect(await page.getByTestId("muse-agent-screen").count()).toBe(0);
      await page.getByTestId("muse-agent-browsers").click();
      await page.getByTestId("browser-row").first().waitFor();
      const before = await page.getByTestId("browser-row").count();
      expect(await page.getByTestId("browsers-count").textContent()).toBe(before === 1 ? "1 browser task" : `${before} browser tasks`);
      expect(await page.getByTestId("browser-row").first().textContent()).toContain("127.0.0.1");
      // Each row is named by its page's own title (falling back to "Browser"), so two tasks don't read as duplicates.
      const listed = ((await (await api(session.host, "/api/pages")).json()) as { pages: { id: string; title: string; label: string }[] }).pages;
      expect(await page.getByTestId("browser-row").evaluateAll((rows, listed) => rows.map(row => {
        const item = listed.find(entry => entry.id === row.getAttribute("data-page"))!;
        return row.querySelector("strong")!.textContent === (item.title.trim() || item.label);
      }), listed)).not.toContain(false);
      await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>("[data-testid=browser-row] img")].every(image => image.complete && image.naturalWidth > 0), undefined, { timeout: 10_000 });
      expect(await page.getByTestId("muse-agent-screen").isVisible().catch(() => false)).toBe(false);
      if (out) await page.screenshot({ path: join(out, `bt-${width}-list.png`), animations: "disabled" });
      if (width === 390) {
        await page.getByTestId("browsers-new").click();
        await page.getByTestId("viewer-address-input").waitFor();
        // Like Muse: the owner's new browser opens "You're in control" on a start page with the agent's portrait and "<name> Browser".
        expect(await page.getByTestId("page-viewer").getAttribute("data-mode")).toBe("control");
        expect(await page.locator(".muse-viewer-bar .viewer-title").textContent()).toBe("You're in control");
        for (let i = 0; i < 30 && !((await (await api(session.host, "/api/pages")).json() as { pages: { title: string }[] }).pages.some(item => / Browser$/.test(item.title))); i++) await Bun.sleep(100);
        expect(((await (await api(session.host, "/api/pages")).json() as { pages: { title: string }[] }).pages.some(item => / Browser$/.test(item.title)))).toBe(true);
        await page.locator(".viewer-frame[src]").waitFor({ timeout: 10_000 });
        if (out) await page.screenshot({ path: join(out, `bt-${width}-start.png`), animations: "disabled" });
        await page.getByTestId("viewer-address-input").fill(`${base}/login`);
        await page.getByTestId("viewer-address-input").press("Enter");
        for (let i = 0; i < 50; i++) {
          const pages = (await (await api(session.host, "/api/pages")).json() as { pages: { url: string }[] }).pages;
          if (pages.some(item => item.url.endsWith("/login"))) break;
          await Bun.sleep(100);
        }
        expect((await (await api(session.host, "/api/pages")).json() as { pages: { url: string }[] }).pages.some(item => item.url.endsWith("/login"))).toBe(true);
        if (out) await page.screenshot({ path: join(out, `bt-${width}-viewer.png`), animations: "disabled" });
        await page.getByTestId("viewer-close").click();
        await page.waitForFunction(count => document.querySelectorAll("[data-testid=browser-row]").length === count + 1, before, { timeout: 10_000 });
      }
      // The agent's browser opens to watch: "<name> finished" with Take over; input starts only after taking over.
      await page.getByTestId("browser-row").filter({ hasNot: page.locator("x") }).last().getByTestId("browser-open").click();
      const viewer = page.getByTestId("page-viewer");
      await viewer.waitFor();
      if (width === 1280) {
        await page.getByTestId("viewer-banner").waitFor();
        expect(await viewer.getAttribute("data-mode")).toBe("watch");
        await page.waitForFunction(() => / finished$/.test(document.querySelector("[data-testid=viewer-banner-text]")?.textContent ?? "")
          && (document.querySelector(".muse-viewer-bar .viewer-host")?.textContent ?? "").includes("Completed · 127.0.0.1"), undefined, { timeout: 10_000 });
        await page.locator(".viewer-frame[src]").waitFor({ timeout: 10_000 });
        // The page shows below the banner, not under it.
        const [banner, stage] = await Promise.all([page.getByTestId("viewer-banner").boundingBox(), page.getByTestId("viewer-stage").boundingBox()]);
        expect(stage!.y).toBeGreaterThanOrEqual(banner!.y + banner!.height);
        if (out) await page.screenshot({ path: join(out, `bt-${width}-watch.png`), animations: "disabled" });
        await page.getByTestId("viewer-take-over").click();
        expect(await viewer.getAttribute("data-mode")).toBe("control");
      }
      await page.getByTestId("viewer-close").click();
      await viewer.waitFor({ state: "detached" });
      const row = page.getByTestId("browser-row").first();
      await row.getByTestId("browser-take-over").click();
      await page.waitForFunction(id => location.hash === `#/c/${id}`, session.id);
      await page.getByTestId("composer-input").or(page.locator("textarea").first()).waitFor();
      expect(await page.locator("textarea").first().inputValue()).toContain("Take over the browser I opened on 127.0.0.1");
      await page.close();
    }
    const plain = await presenceSession(true, true);
    try {
      const page = await plain.open(1280, 860);
      if (!await page.getByTestId("muse-agent").isVisible()) await page.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
      await page.getByTestId("muse-agent-activity").waitFor();
      expect(await page.getByTestId("muse-agent-browsers").count()).toBe(0);
      await page.close();
    } finally { await plain.browser.close(); await stopHost(plain.host); }
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 240_000);

test("Browsers tab BT-02 each browser row has Close; it closes that browser on the Host and the list updates, at phone and desktop widths", async () => {
  const session = await presenceSession(true, true, { OPENOX_MULTI_BROWSER: "1" });
  const out = process.env.OPENOX_TEST_ARTIFACTS;
  const listed = async () => ((await (await api(session.host, "/api/pages")).json()) as { pages: { id: string; owner: string }[] }).pages.filter(item => item.owner.startsWith("browser:"));
  try {
    for (const [width, height] of [[390, 844], [1280, 860]] as const) {
      const opened = await api(session.host, "/api/pages", { method: "POST", body: JSON.stringify({ conversation: session.id }) });
      expect(opened.status).toBe(201);
      const page = await session.open(width, height);
      if (!await page.getByTestId("muse-agent").isVisible()) await page.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
      await page.getByTestId("muse-agent-browsers").click();
      await page.getByTestId("browser-row").first().waitFor();
      const before = await page.getByTestId("browser-row").count();
      expect(before).toBe((await listed()).length);
      const row = page.getByTestId("browser-row").last(), id = await row.getAttribute("data-page");
      const close = row.getByTestId("browser-close");
      expect(await close.getAttribute("aria-label")).toBe("Close browser");
      const box = (await close.boundingBox())!, rowBox = (await row.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(32);
      if (out) await page.screenshot({ path: join(out, `bt-close-${width}.png`), animations: "disabled" });
      await close.click();
      await page.waitForFunction(count => document.querySelectorAll("[data-testid=browser-row]").length === count - 1, before, { timeout: 10_000 });
      expect((await listed()).some(item => item.id === id)).toBe(false);
      expect(await page.getByTestId("browsers-count").textContent()).toBe(before - 1 === 1 ? "1 browser task" : `${before - 1} browser tasks`);
      expect((await api(session.host, `/api/pages/${encodeURIComponent(id!)}`, { method: "DELETE" })).status).toBe(404);
      await page.close();
    }
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 240_000);

test("Agent presence SS-02 the main chat shows the Browser pill too while the assistant uses a page there, only then, and no second Browser card in the chat", async () => {
  const session = await presenceSession(true, true);
  try {
    const main = (await (await api(session.host, "/api/conversations/main")).json() as { id: number | null }).id
      ?? (await (await api(session.host, "/api/conversations/main", { method: "POST", body: "{}" })).json() as { id: number }).id;
    await session.send(main, `return "hello";`); await session.settle(main);
    const page = await session.open(1280, 860);
    await page.goto(page.url().replace(/#.*$/, "#/main")); await page.reload();
    await page.locator("[data-testid=transcript]").waitFor();
    await session.send(main, `await ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });\nawait ox.web.browser.navigate({ purpose: "Wait on a slow page", url: BASE + "/slow" });\nreturn "opened";`);
    const pill = page.locator(".browser-panel[data-pill]");
    // Approve the site, then watch the pill while the slow page keeps the task running.
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(100)) {
      const view = (await (await api(session.host, `/api/conversations/${main}`)).json()) as View;
      if (view.pendingPrompt) await api(session.host, `/api/conversations/${main}/respond`, { method: "POST", body: JSON.stringify({ promptId: view.pendingPrompt.id,
        answer: view.pendingPrompt.options.includes("Approve for this task") ? "Approve for this task" : "Approve" }) });
      else if ((await (await api(session.host, `/api/pages?conversation=${main}`)).json() as { pages: unknown[] }).pages.length) break;
    }
    await pill.getByTestId("browser-panel-image").waitFor({ state: "visible", timeout: 15_000 });
    // Only the pill on top shows the live browser, not a second Browser card in the chat (the owner, 2026-11-30).
    expect(await page.getByTestId("chat-browser-card").count()).toBe(0);
    await session.settle(main);
    await pill.waitFor({ state: "hidden", timeout: 10_000 });
    expect(await page.getByTestId("chat-browser-card").count()).toBe(0);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "ss02-main.png"), animations: "disabled" });
    await page.close();
  } finally { await session.browser.close(); await stopHost(session.host); }
}, 150_000);

test("Agent presence AP-07 with rich answers the status under the avatar is a short Muse-style label (two to four words, the site it's on), not the step's full purpose", async () => {
  const { host, browser, id, open, send, settle } = await presenceSession(true, true);
  try {
    const page = await open(1280, 860);
    await page.getByTestId("agent-presence").waitFor();
    // Closing the column keeps it closed when the job's live screen starts (SS-01), so the status stays under the avatar.
    await page.getByTestId("agent-presence-avatar").click(); await page.getByTestId("muse-agent-close").click(); await page.getByTestId("muse-agent").waitFor({ state: "detached" });
    await page.evaluate(() => {
      const w = window as unknown as { seen: string[] };
      const el = document.querySelector('[data-testid="agent-presence"]')!;
      w.seen = [];
      const look = () => { const s = el.querySelector<HTMLElement>('[data-testid="agent-presence-status"]'); const text = s && !s.hidden ? s.textContent!.trim() : ""; if (w.seen.at(-1) !== text) w.seen.push(text); };
      new MutationObserver(look).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    expect((await send(id, ["/login", "/cart"].map(path => `await ox.web.browser.navigate({ purpose: "Check the shop page for the current KitchenAid price", url: BASE + "${path}" });`).join("\n") + `\nreturn "moved";`)).status).toBe(202);
    await page.getByTestId("agent-presence-status").waitFor({ timeout: 10_000 });
    await settle(id);
    await page.waitForTimeout(1_000);
    const seen = (await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).filter(Boolean);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.some(text => text.includes("KitchenAid"))).toBe(false);
    for (const text of seen) expect({ text, words: text.split(/\s+/).length <= 4 }).toEqual({ text, words: true });
    expect(seen.every(text => /^(Using the browser|Browsing \S+|Thinking)$/.test(text))).toBe(true);
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

test("Agent presence AP-08 with rich answers on a phone the avatar opens the agent as Muse's bottom sheet (full width, about 85% tall, tabs first) over the full-width chat, never a squeezed column; tapping outside closes it", async () => {
  const { host, browser, open } = await presenceSession(true, true);
  try {
    const page = await open(390, 844);
    await page.getByTestId("agent-presence-avatar").click();
    const agent = page.getByTestId("muse-agent");
    await agent.waitFor();
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    const layout = await page.evaluate(() => {
      const box = (selector: string) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null; };
      const sidebar = document.querySelector<HTMLElement>(".muse-shell > .sidebar");
      return { agent: box('[data-testid="muse-agent"]'), main: box(".muse-shell > .main"), sidebarShown: !!sidebar && sidebar.getBoundingClientRect().right > 1 && getComputedStyle(sidebar).visibility !== "hidden",
        tabsTop: box(".muse-agent-tabs")?.[1] ?? null, page: document.documentElement.scrollWidth };
    });
    expect(layout.agent![0]).toBe(0); expect(layout.agent![2]).toBe(390);
    expect(layout.agent![1] + layout.agent![3]).toBe(844);
    expect(layout.agent![1]).toBeGreaterThan(60); expect(layout.agent![1]).toBeLessThan(200);
    expect(layout.main![2]).toBe(390);
    expect(layout.sidebarShown).toBe(false);
    expect(layout.tabsTop! - layout.agent![1]).toBeLessThan(60);
    expect(layout.page).toBeLessThanOrEqual(390);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "agent-sheet-390.png"), animations: "disabled" });
    // Keyboard and screen readers: the handle is a labelled Close button, and Escape closes the sheet.
    expect(await page.getByTestId("muse-agent-handle").getAttribute("aria-label")).toBe("Close");
    await page.keyboard.press("Escape");
    await agent.waitFor({ state: "detached" });
    await page.getByTestId("agent-presence-avatar").click();
    await agent.waitFor();
    await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
    await page.mouse.click(195, 30);
    await agent.waitFor({ state: "detached" });
    const fresh = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    await page.goto(`http://127.0.0.1:${host.port}/#/c/${fresh}`); await page.reload();
    await page.getByTestId("agent-presence-avatar").click();
    await agent.waitFor();
    const idle = await page.evaluate(() => ({ main: Math.round(document.querySelector(".muse-shell > .main")!.getBoundingClientRect().width),
      columns: getComputedStyle(document.querySelector(".shell.muse-shell")!).gridTemplateColumns.split(" ").length,
      live: !!document.querySelector(".muse-agent-screen[data-live]") }));
    expect(idle).toEqual({ main: 390, columns: 1, live: false });
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 150_000);

test("Status ST-08 (decision 0074) a live page the agent shows stays where it opened, with the ••• after it while the agent works; once done, one steps row after the message, then the page and the reply", async () => {
  const host = await startHost(true, { OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_MUSE_APP_SHELL: "1",
    OPENOX_CLEAR_STATUS: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_BROWSER_TRUST: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`;
  try {
    await showSteps(host);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
    await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Status"); await page.getByTestId("pair-submit").click();
    const start = page.getByTestId("onboarding-start");
    if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
    const id = (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id;
    await page.goto(`${origin}/#/c/${id}`);
    const script = `const BASE = ${JSON.stringify(base)};\nawait ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });
await ox.web.browser.showPage({ purpose: "Show you the cart" });\nawait ox.web.browser.navigate({ purpose: "Open the slow page", url: BASE + "/slow" });\nreturn "shown";`;
    expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(script).toString("base64")}` }) })).status).toBe(202);
    const after = (first: string, second: string) => page.evaluate(([one, two]) => {
      const a = document.querySelector(one), b = document.querySelector(two);
      return !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, [first, second] as const);
    // While the slow page loads: the page card where it opened, then one •••; no steps rows.
    await page.getByTestId("page-card").waitFor({ timeout: 20_000 });
    expect(((await (await api(host, `/api/conversations/${id}`)).json()) as View).busy).toBe(true);
    expect(await page.locator('[data-testid="working"].typing').count()).toBe(1);
    expect(await after('[data-testid="page-card"]', '[data-testid="working"]')).toBe(true);
    expect(await page.getByTestId("activity").count()).toBe(0);
    // ST-17 (decision 0075): the Browser pill sits below the agent's name and status, and the chat's first message isn't under it.
    const box = (selector: string) => page.evaluate(selector => { const rect = document.querySelector(selector)!.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; }, selector);
    const pill = await box('[data-testid="browser-panel"]'), name = await box(".app-presence"), first = await box('[data-testid="transcript"] > *');
    expect(pill.top).toBeGreaterThanOrEqual(name.bottom);
    expect(first.top).toBeGreaterThanOrEqual(pill.bottom);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "st-page-working-390.png"), animations: "disabled" });
    for (const until = Date.now() + 30_000; Date.now() < until && ((await (await api(host, `/api/conversations/${id}`)).json()) as View).busy;) await Bun.sleep(100);
    await page.getByText("RESULT", { exact: false }).waitFor({ timeout: 10_000 });
    expect(await page.locator('[data-testid="working"]').count()).toBe(0);
    expect(await page.getByTestId("page-card").count()).toBe(1);
    expect(await page.getByTestId("activity").count()).toBe(1);
    expect(await after('[data-testid="user-message"]', '[data-testid="activity"]')).toBe(true);
    expect(await after('[data-testid="activity"]', '[data-testid="page-card"]')).toBe(true);
    expect(await page.evaluate(() => {
      const card = document.querySelector('[data-testid="page-card"]')!, reply = [...document.querySelectorAll(".markdown")].find(element => element.textContent?.includes("RESULT"));
      return !!reply && !!(card.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    if (process.env.OPENOX_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.OPENOX_TEST_ARTIFACTS, "st-page-done-390.png"), animations: "disabled" });
    await page.close();
  } finally { await browser.close(); await stopHost(host); }
}, 120_000);

// Decision 0076, cards the person hands back don't hold the chat (HO).
const handoffGates = (on: boolean) => ({ OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1",
  OPENOX_MUSE_APP_SHELL: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_NONBLOCKING_HANDOFFS: on ? "1" : "0" });
const lastReply = (view: View) => plain(view.messages.filter(message => message.role === "assistant").at(-1)?.content);
/** The scripted model's RESULT (the script's return value), if the latest reply is one. */
const lastResult = (view: View): Record<string, any> | undefined => { try { return lastReply(view).startsWith("RESULT {") ? JSON.parse(lastReply(view).slice(7)) : undefined; } catch { return undefined; } };
async function handoffChat(host: Host) { return (await (await api(host, "/api/conversations", { method: "POST", body: "{}" })).json() as { id: number }).id; }
async function sendScript(host: Host, id: number, body: string) {
  const prelude = `const BASE = ${JSON.stringify(base)}; const attempt = async work => { try { return { ok: await work() }; } catch (error) { return { code: error.code, message: error.message }; } };\n`;
  expect((await api(host, `/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ text: `SCRIPT:${Buffer.from(prelude + body).toString("base64")}` }) })).status).toBe(202);
}
/** The chat's view once `done` holds; a site-access approval on the way is approved. */
async function viewWhen(host: Host, id: number, done: (view: View) => boolean, label: string, timeout = 40_000) {
  const deadline = Date.now() + timeout, approved = new Set<string>();
  while (Date.now() < deadline) {
    const view = await (await api(host, `/api/conversations/${id}`)).json() as View;
    const prompt = view.pendingPrompt;
    const approve = prompt?.options.find(option => option === "Approve once" || option === "Approve");
    if (prompt && approve && !approved.has(prompt.id)) {
      approved.add(prompt.id);
      expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: prompt.id, answer: approve }) })).status).toBe(200);
      continue;
    }
    if (done(view)) return view;
    await Bun.sleep(50);
  }
  const view = await (await api(host, `/api/conversations/${id}`)).json() as View;
  throw new Error(`Timed out waiting for ${label}: busy ${view.busy}, error ${JSON.stringify((view as { error?: unknown }).error ?? null)}, card ${JSON.stringify(view.pendingPrompt?.prompt.slice(0, 40) ?? null)}, reply ${lastReply(view).slice(0, 200)}, last blocks ${JSON.stringify(view.blocks.slice(-4).map(block => block.kind)).slice(0, 1500)}`);
}
const signInScript = `
  await ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login" });
  const started = Date.now();
  const signIn = await ox.web.browser.signIn({ purpose: "Sign in to the shop" });
  const ms = Date.now() - started;
  const after = await attempt(() => ox.web.browser.readText({ purpose: "Check the account" }));
  return { signIn, ms, after };`;
const cardOf = (view: View, id: string) => view.blocks.map(block => block.kind).find(kind => kind.promptId === id);
const interactions = (view: View) => view.messages.filter(message => message.role === "assistant" && plain(message.content).startsWith("INTERACTION"));

test("Hand-back cards HO-01/02/03 (decision 0076) with the gate a sign-in card doesn't hold the chat: the step returns at once and the turn ends; another message is answered meanwhile; Hand back starts one new turn with what happened", async () => {
  const host = await startHost(true, handoffGates(true));
  try {
    const id = await handoffChat(host);
    await sendScript(host, id, signInScript);
    const first = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("RESULT {"), "the request to end");
    const result = JSON.parse(lastReply(first).slice(7));
    expect(result.signIn).toMatchObject({ status: "awaiting_user" });
    expect(String(result.signIn.card)).toMatch(/^Sign in to /);
    expect(result.ms).toBeLessThan(5_000);
    // HO-02: nothing more in that turn.
    expect(result.after.message).toContain("Waiting for the person");
    const card = first.pendingPrompt!;
    expect(card).toBeDefined();
    expect(cardOf(first, card.id)).toMatchObject({ promptKind: "page", done: "Hand back", login: true });
    expect(first.blocks.filter(block => block.kind.type === "confirm" && block.kind.resolution !== undefined)).toEqual([]);
    // HO-03: another request is answered while the card waits, and the card stays.
    await sendScript(host, id, `return { sum: 1 + 1 };`);
    const other = await viewWhen(host, id, view => !view.busy && lastResult(view)?.sum === 2, "the other request");
    expect(other.pendingPrompt?.id).toBe(card.id);
    const page = String(cardOf(other, card.id)!.page);
    expect((await api(host, `/api/pages/${encodeURIComponent(page)}/sign-in`, { method: "POST", body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: false }) })).status).toBe(200);
    expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: card.id, answer: "Hand back" }) })).status).toBe(200);
    const resumed = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("INTERACTION"), "the new turn");
    const said = lastReply(resumed);
    expect(said).toContain(String(result.signIn.card));
    expect(said).toContain("Hand back");
    expect(said).toContain(`"status":"handedOff"`);
    expect(resumed.pendingPrompt).toBeUndefined();
    await Bun.sleep(1_500);
    const settled = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(interactions(settled)).toHaveLength(1);
    // The answered card is in the first request's steps: after its message, before the second request.
    const kinds = settled.blocks.map(block => block.kind), users = kinds.flatMap((kind, index) => kind.type === "userText" ? [index] : []);
    const answered = kinds.findIndex(kind => kind.type === "confirm" && kind.answer === "Hand back");
    expect(answered).toBeGreaterThan(users[0]!);
    expect(answered).toBeLessThan(users[1]!);
    expect(kinds.filter(kind => kind.type === "confirm" && kind.resolution !== undefined)).toEqual([]);
    expect(JSON.stringify(settled)).not.toContain("correct horse");
  } finally { await stopHost(host); }
}, 120_000);

test("Hand-back cards HO-04/05 (decision 0076) closing the card starts one new turn that says so; while a card waits, another card and Browser steps are refused at once with its title", async () => {
  const host = await startHost(true, handoffGates(true));
  try {
    const id = await handoffChat(host);
    await sendScript(host, id, signInScript);
    const first = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("RESULT {"), "the request to end");
    const card = first.pendingPrompt!, title = String(JSON.parse(lastReply(first).slice(7)).signIn.card);
    // HO-05
    await sendScript(host, id, `
      const t1 = Date.now(); const choose = await attempt(() => ox.user.choose({ purpose: "Ask which one", body: "Which one?", options: ["A", "B"] })); const chooseMs = Date.now() - t1;
      const t2 = Date.now(); const read = await attempt(() => ox.web.browser.readText({ purpose: "Read the page" })); const readMs = Date.now() - t2;
      return { choose, chooseMs, read, readMs };`);
    const refused = await viewWhen(host, id, view => !view.busy && lastResult(view)?.choose !== undefined, "the refusals");
    const second = lastResult(refused)!;
    expect(second.choose.message).toContain(title);
    expect(second.read.message).toContain(title);
    expect(second.chooseMs).toBeLessThan(1_000);
    expect(second.readMs).toBeLessThan(1_000);
    expect(refused.pendingPrompt?.id).toBe(card.id);
    // HO-04
    expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: card.id, cancel: true }) })).status).toBe(200);
    const closed = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("INTERACTION"), "the new turn");
    expect(lastReply(closed)).toContain(title);
    expect(lastReply(closed)).toMatch(/closed/i);
    await Bun.sleep(1_500);
    const settled = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(interactions(settled)).toHaveLength(1);
    expect(settled.pendingPrompt).toBeUndefined();
    expect(settled.blocks.map(block => block.kind).filter(kind => kind.type === "confirm" && kind.promptKind === "page").map(kind => kind.answer)).toEqual(["Closed"]);
  } finally { await stopHost(host); }
}, 120_000);

test("Hand-back cards HO-03b (decision 0076) a card answered while another request is working starts its turn once that request is done", async () => {
  const host = await startHost(true, handoffGates(true));
  try {
    const id = await handoffChat(host);
    await sendScript(host, id, signInScript);
    const first = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("RESULT {"), "the request to end");
    const card = first.pendingPrompt!;
    // A stop of a later request leaves the card waiting.
    const holding = (view: View) => view.busy && view.messages.filter(message => message.role === "toolResult" && plain(message.content).includes("HOLD_AFTER_TOOL")).length;
    await sendScript(host, id, `return "HOLD_AFTER_TOOL";`);
    await viewWhen(host, id, view => holding(view) === 1, "the later request to work");
    expect((await api(host, `/api/conversations/${id}/stop`, { method: "POST" })).status).toBeLessThan(300);
    const kept = await viewWhen(host, id, view => !view.busy, "the stop");
    expect(kept.pendingPrompt?.id).toBe(card.id);
    // A request that keeps working (the model holds its reply after the step) while the person answers the card.
    await sendScript(host, id, `return "HOLD_AFTER_TOOL";`);
    await viewWhen(host, id, view => holding(view) === 2, "the other request to work");
    expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: card.id, cancel: true }) })).status).toBe(200);
    await Bun.sleep(1_500);
    const during = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(during.busy).toBe(true);
    expect(interactions(during)).toHaveLength(0);
    expect((await api(host, `/api/conversations/${id}/stop`, { method: "POST" })).status).toBeLessThan(300);
    const after = await viewWhen(host, id, view => !view.busy && interactions(view).length > 0, "the answer's turn after the other request");
    expect(lastReply(after)).toMatch(/closed/i);
    await Bun.sleep(1_000);
    expect(interactions(await (await api(host, `/api/conversations/${id}`)).json() as View)).toHaveLength(1);
  } finally { await stopHost(host); }
}, 120_000);

test("Hand-back cards HO-04b/05b (decision 0076) a stop while the asking request still runs closes its card with no new turn; a take-over card the agent describes holds the Browser too", async () => {
  const host = await startHost(true, handoffGates(true));
  try {
    // HO-04b: the card is handed off, then the request goes on working (the model holds its reply) and the person stops it.
    const id = await handoffChat(host);
    await sendScript(host, id, `
      await ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login" });
      const signIn = await ox.web.browser.signIn({ purpose: "Sign in to the shop" });
      return { signIn, hold: "HOLD_AFTER_TOOL" };`);
    const working = await viewWhen(host, id, view => view.busy && !!view.pendingPrompt && view.messages.some(message => message.role === "toolResult" && plain(message.content).includes("awaiting_user")), "the card while the request still works");
    expect(working.pendingPrompt).toBeDefined();
    expect((await api(host, `/api/conversations/${id}/stop`, { method: "POST" })).status).toBeLessThan(300);
    const stopped = await viewWhen(host, id, view => !view.busy && !view.pendingPrompt, "the stop to close the card");
    await Bun.sleep(1_500);
    const after = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(after.pendingPrompt).toBeUndefined();
    expect(interactions(after)).toHaveLength(0);
    expect(stopped.blocks.map(block => block.kind).filter(kind => kind.type === "confirm" && kind.promptKind === "page").map(kind => kind.resolution)).toEqual(["Not answered"]);
    // HO-05b: a take-over card with the agent's own instructions (asked outside the Browser's queue) holds the Browser while it waits.
    const other = await handoffChat(host);
    await sendScript(host, other, `
      await ox.web.browser.navigate({ purpose: "Open the cart", url: BASE + "/cart" });
      return await ox.web.browser.waitForUserInteraction({ purpose: "Let you pay", instructions: "Enter your card on the page and tap Pay, then Done." });`);
    const paying = await viewWhen(host, other, view => !view.busy && !!view.pendingPrompt, "the take-over card with the chat free");
    expect(lastResult(paying)).toMatchObject({ status: "awaiting_user", card: "Browser" });
    await sendScript(host, other, `const t = Date.now(); const went = await attempt(() => ox.web.browser.navigate({ purpose: "Open the shop", url: BASE + "/login" })); return { went, ms: Date.now() - t };`);
    const refused = await viewWhen(host, other, view => !view.busy && lastResult(view)?.went !== undefined, "the refusal");
    expect(lastResult(refused)!.went.message).toContain(`The Browser is waiting for the person on "Browser"`);
    expect(lastResult(refused)!.ms).toBeLessThan(1_000);
    expect(refused.pendingPrompt?.id).toBe(paying.pendingPrompt!.id);
  } finally { await stopHost(host); }
}, 120_000);

test("Hand-back cards HO-02b (decision 0076) a step that hands its card off gives the turn its time limit back: a script that keeps going after it is stopped at the limit", async () => {
  const host = await startHost(true, handoffGates(true));
  try {
    const id = await handoffChat(host);
    await sendScript(host, id, `
      await ox.web.browser.navigate({ purpose: "Open sign-in", url: BASE + "/login" });
      await ox.web.browser.signIn({ purpose: "Sign in to the shop" });
      const start = Date.now();
      while (Date.now() - start < 75_000) await attempt(() => ox.web.browser.readText({ purpose: "Check the page" }));
      return "still running";`);
    const ended = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("RESULT"), "the script to end", 100_000);
    expect(lastReply(ended)).toContain("active time limit");
    expect(lastReply(ended)).not.toContain("still running");
    expect(ended.pendingPrompt).toBeDefined();
  } finally { await stopHost(host); }
}, 130_000);

test("Hand-back cards HO-10/11 (decision 0076) a restart ends a waiting card (Not answered; a late answer is refused, no new turn); with the gate off the step waits inside the turn as before", async () => {
  const extra = handoffGates(true);
  let host = await startHost(true, extra);
  try {
    const id = await handoffChat(host);
    await sendScript(host, id, signInScript);
    const first = await viewWhen(host, id, view => !view.busy && lastReply(view).startsWith("RESULT {"), "the request to end");
    const card = first.pendingPrompt!;
    host.process.kill("SIGTERM"); await host.process.exited;
    host = await startHost(true, extra, host.data);
    const after = await (await api(host, `/api/conversations/${id}`)).json() as View;
    expect(after.pendingPrompt).toBeUndefined();
    expect(after.blocks.map(block => block.kind).filter(kind => kind.type === "confirm" && kind.promptKind === "page").map(kind => kind.resolution)).toEqual(["Not answered"]);
    expect((await api(host, `/api/conversations/${id}/respond`, { method: "POST", body: JSON.stringify({ promptId: card.id, answer: "Hand back" }) })).status).toBeGreaterThanOrEqual(400);
    await Bun.sleep(1_500);
    expect(interactions(await (await api(host, `/api/conversations/${id}`)).json() as View)).toHaveLength(0);
  } finally { await stopHost(host); }
  // Off: the gate off, or on without OPENOX_CLEAR_STATUS (which it needs).
  for (const gates of [handoffGates(false), { ...handoffGates(true), OPENOX_CLEAR_STATUS: "0" }]) {
  const off = await startHost(true, gates);
  try {
    let waited = false;
    const { result } = await run(off, signInScript, async (prompt, view) => {
      const approve = prompt.options.find(option => option === "Approve once" || option === "Approve");
      if (approve) return { answer: approve };
      waited = view.busy;
      const page = String(cardOf(view, prompt.id)!.page);
      expect((await api(off, `/api/pages/${encodeURIComponent(page)}/sign-in`, { method: "POST", body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: false }) })).status).toBe(200);
      return { answer: "Hand back" };
    });
    expect(waited).toBe(true);
    expect(result.signIn).toMatchObject({ status: "handedOff" });
    expect(result.after.ok.text).toContain("Signed in as ada@example.com");
  } finally { await stopHost(off); }
  }
}, 180_000);

test("Hand-back cards HO-12 (decision 0076) on a phone the sign-in card waits after the agent's message, with Waiting for you under its name and Send in the box; a question meanwhile is answered; Hand back brings the reply and puts the card in the request's steps (English light, Chinese dark)", async () => {
  const host = await startHost(true, { ...handoffGates(true), OPENOX_AGENT_PRESENCE: "1", OPENOX_BROWSER_TRUST: "1" });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const origin = `http://127.0.0.1:${host.port}`, shots = process.env.OPENOX_TEST_ARTIFACTS;
  try {
    await showSteps(host);
    for (const [language, scheme] of [["en", "light"], ["zh-Hans", "dark"]] as const) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block", colorScheme: scheme });
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const pair = await (await api(host, "/api/devices/pairing", { method: "POST" })).json() as { code: string };
      await page.goto(origin); await page.getByTestId("pair-code").fill(pair.code); await page.getByTestId("pair-name").fill("Hand back"); await page.getByTestId("pair-submit").click();
      await page.locator('[data-testid="onboarding-start"], [data-testid="composer-input"]').first().waitFor({ timeout: 15_000 });
      await page.evaluate(value => localStorage.setItem("ox.language", value), language); await page.reload();
      const start = page.getByTestId("onboarding-start");
      if (await start.waitFor({ timeout: 5_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
      const id = await handoffChat(host);
      await page.goto(`${origin}/#/c/${id}`);
      await page.getByTestId("composer-input").fill(signInAsk); await page.getByTestId("send").click();
      const waiting = await viewWhen(host, id, view => !view.busy && !!view.pendingPrompt, "the card with the chat free");
      const card = page.getByTestId("pending-page");
      await card.waitFor({ timeout: 15_000 });
      await page.getByText("then tap Hand back", { exact: false }).waitFor({ timeout: 10_000 });
      // In the language of their message, whatever the interface has (decision 0302).
      const status = "Waiting for you";
      await page.waitForFunction(text => document.querySelector('[data-testid="agent-presence-status"]')?.textContent === text, status, { timeout: 10_000 });
      expect(await page.locator('[data-testid="working"]').count()).toBe(0);
      await page.waitForFunction(label => document.querySelector('[data-testid="send"]')?.getAttribute("aria-label") === label, language === "en" ? "Send" : "发送", { timeout: 5_000 });
      expect(await page.evaluate(() => {
        const card = document.querySelector('[data-testid="pending-page"]')!, reply = [...document.querySelectorAll(".markdown")].find(element => element.textContent?.includes("Hand back"));
        return !!reply && !!(reply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
      })).toBe(true);
      if (shots) await page.screenshot({ path: join(shots, `ho-waiting-390-${language}-${scheme}.png`), animations: "disabled" });
      // A question while the card waits is answered, and the card stays: the same card, not redrawn (a redraw reloads its preview, and WebKit moves the list).
      await card.evaluate(element => { (element as unknown as { kept: boolean }).kept = true; });
      await page.getByTestId("composer-input").fill(listAsk); await page.getByTestId("send").click();
      // While the agent answers, it shows it's working: one •••, and the line under its name is the work, not the card.
      await page.locator('[data-testid="working"]').waitFor({ timeout: 5_000 });
      expect(await page.evaluate(() => document.querySelector('[data-testid="agent-presence-status"]')?.textContent)).not.toBe(status);
      await page.getByText("Milk, eggs and bread.").waitFor({ timeout: 15_000 });
      await viewWhen(host, id, view => !view.busy, "the question's turn to end");
      // The chat redraws as it stops working; the list stays at the answer (the card isn't new again).
      await page.waitForTimeout(1_500);
      expect(await card.count()).toBe(1);
      expect(await card.evaluate(element => (element as unknown as { kept?: boolean }).kept === true)).toBe(true);
      // The card stays with the request that asked for it: the answer comes after it, at the bottom, in view.
      expect(await page.evaluate(() => {
        const card = document.querySelector('[data-testid="pending-page"]')!, answer = [...document.querySelectorAll(".markdown")].find(element => element.textContent?.includes("Milk, eggs and bread."))!;
        const box = answer.getBoundingClientRect();
        return !!(card.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING) && box.top >= 0 && box.bottom <= window.innerHeight;
      })).toBe(true);
      await page.waitForFunction(text => document.querySelector('[data-testid="agent-presence-status"]')?.textContent === text, status, { timeout: 10_000 });
      if (shots) await page.screenshot({ path: join(shots, `ho-asked-meanwhile-390-${language}-${scheme}.png`), animations: "disabled" });
      // Signed in on the page (as the card's form or the person on the page would), then Hand back on the card.
      const pageId = String(cardOf(waiting, waiting.pendingPrompt!.id)!.page);
      expect((await api(host, `/api/pages/${encodeURIComponent(pageId)}/sign-in`, { method: "POST", body: JSON.stringify({ username: "ada@example.com", password: "correct horse", save: false }) })).status).toBe(200);
      await card.getByTestId("page-done").click();
      await page.getByText("You're signed in as ada@example.com", { exact: false }).waitFor({ timeout: 20_000 });
      await viewWhen(host, id, view => !view.busy, "the answer's turn to end");
      expect(await page.getByTestId("pending-page").count()).toBe(0);
      await page.waitForFunction(() => (document.querySelector('[data-testid="agent-presence-status"]')?.textContent ?? "") === "", undefined, { timeout: 10_000 });
      expect(await page.getByTestId("activity").count()).toBeGreaterThanOrEqual(1);
      if (shots) await page.screenshot({ path: join(shots, `ho-answered-390-${language}-${scheme}.png`), animations: "disabled" });
      await context.close();
    }
  } finally { await browser.close(); await stopHost(host); }
}, 180_000);
