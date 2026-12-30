import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { googleSearchBackend } from "../../../../../apps/linux/src/vm/web-search";
import { pageProducts } from "../../../../../apps/linux/src/vm/web/product";

const redirect = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc", official = "https://www.uscis.gov/g-1055", blocked = "https://law.example/fee";
const product = "https://shop.example/p1", listing = "https://shop.example/p2", catalog = "https://shop.example/list";
const grounded = (text: string, chunks: { uri: string; title: string }[], supports: { text: string; chunks: number[] }[] = []) => ({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: {
  webSearchQueries: ["fixture query"], groundingChunks: chunks.map(web => ({ web })), searchEntryPoint: { renderedContent: "<div class=\"chips\">fixture query</div>" },
  groundingSupports: supports.map(s => ({ segment: { text: s.text }, groundingChunkIndices: s.chunks })) } }] });
const ld = (offer: object) => `<html><head><title>Shoe</title><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: "Court Shoe Pro", brand: { name: "Nike" }, image: ["/img/court-shoe-pro.jpg"], offers: offer })}</script></head><body><h1>Court Shoe Pro</h1><p>Great shoe for clay and hard courts.</p></body></html>`;

interface Run { cards?: number; tools: string[]; seen: string[]; result: Record<string, any> | undefined; prompts: string[]; engine: string[]; engineURLs: string[]; reading: string[]; requests: string[]; api: (path: string, method?: string, body?: object) => Promise<any> }

async function journey(gates: Record<string, string>, call: { name: string; arguments: object }, options: { fail?: boolean; engine?: string; answer?: string; before?: (api: Run["api"], host: Host) => Promise<void>; next?: { name: string; arguments: object }[] } = {}) {
  const data = await mkdtemp(join(tmpdir(), "openox-google-search-"));
  const env: Record<string, string> = { OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_EVIDENCE_ONLY: "0", OPENOX_VERTEX_ADC: "0", OPENOX_MEDIA_URL: "http://local-media.invalid",
    OPENOX_SEARCH_ENGINES: "0", OPENOX_SHOPPING: "0", OPENOX_BROWSER_JOBS: "0", OPENOX_VISIBLE_RESEARCH: "0", OPENOX_IMPLICIT_PUBLIC_READS: "1", OX_HOST_TEST_ORIGINS: "https://duckduckgo.com,https://search.brave.com,https://www.google.com,https://www.uscis.gov,https://law.example,https://shop.example,https://vertexaisearch.cloud.google.com", ...gates };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch, generate = googleSearchBackend.generate, available = googleSearchBackend.available, run: Run = { tools: [], seen: [], result: undefined, prompts: [], engine: [], engineURLs: [], reading: [], requests: [], api: async () => undefined };
  const queued = [...options.next ?? []];
  googleSearchBackend.available = async () => true;
  googleSearchBackend.generate = async (_context, prompt) => {
    run.prompts.push(prompt);
    if (options.fail) throw new Error("Google Search unavailable");
    return /offers|deals|for sale/i.test(prompt) ? grounded("Court Shoe Pro is about $80 at Shop Example.", [{ uri: product, title: "shop.example" }, { uri: listing, title: "shop.example" }, { uri: catalog, title: "shop.example" }])
      : grounded("The paper filing fee is $520 and online is $470.", [{ uri: redirect, title: "uscis.gov" }, { uri: blocked, title: "law.example" }], [{ text: "The paper filing fee is $520", chunks: [0, 1] }]);
  };
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined, step = 0;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/v1/models") return Response.json({ data: [{ id: "fixture" }] });
    const raw = await request.text(), b = JSON.parse(raw) as { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
    run.requests.push(raw);
    run.tools = (b.tools ?? []).map(t => t.function.name);
    run.seen = [...new Set([...run.seen, ...run.tools])];
    const last = b.messages.at(-1)!;
    if (last.role === "tool") { const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content); try { run.result = JSON.parse(text); } catch { run.result = { raw: text }; } }
    // After the first call, `next` calls follow one per tool result, when offered.
    const use = last.role === "user" && step++ === 0 && run.tools.includes(call.name) ? call
      : last.role === "tool" && queued[0] && run.tools.includes(queued[0].name) ? queued.shift() : undefined;
    const chunk = (d: object, finish: string | null) => `data: ${JSON.stringify({ id: "f", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;
    const delta = use ? { tool_calls: [{ index: 0, id: "call_" + crypto.randomUUID(), type: "function", function: { name: use.name, arguments: JSON.stringify(use.arguments) } }] } : { content: "Done." };
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, use ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  try {
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "127.0.0.1") return native(input, init);
      if (url.href === `${env.OPENOX_MEDIA_URL}/health`) return new Response(null, { status: 503 });
      if (url.href === redirect) return new Response(null, { status: 302, headers: { location: official } });
      if (url.href === official) return new Response("Form I-765 fee: $520 paper, $470 online.", { headers: { "content-type": "text/plain" } });
      if (url.href === blocked) return new Response("Forbidden", { status: 403, headers: { "content-type": "text/plain" } });
      if (url.href === product) return new Response(ld({ "@type": "Offer", price: "79.94", priceCurrency: "USD", availability: "https://schema.org/InStock" }), { headers: { "content-type": "text/html" } });
      if (url.href === catalog) return new Response(`<html><head><title>Men's shoes</title>${[["Baseline Runner", "64.00", "/p/runner"], ["Slice &amp; Dice", "88.50", "/p/slice"]].map(([name, price, path]) =>
        `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name, offers: { "@type": "Offer", price, priceCurrency: "USD", availability: "https://schema.org/InStock", url: path } })}</script>`).join("")}</head><body><h1>Men's shoes</h1><p>All the tennis shoes in stock now.</p></body></html>`, { headers: { "content-type": "text/html" } });
      if (url.href === listing) return new Response("<html><head><title>Sale</title></head><body><h1>Tennis sale</h1><p>Many shoes on sale this week across brands.</p></body></html>", { headers: { "content-type": "text/html" } });
      if (url.hostname === "api.openai.com") {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-openai-fixture");
        return Response.json({ output: [{ type: "web_search_call", action: { query: "i-765 fee", sources: [{ url: official }] } }, { type: "message", content: [{ type: "output_text",
          text: "The paper fee is $520. ([uscis.gov](https://www.uscis.gov/g-1055))", annotations: [{ type: "url_citation", url: official, title: "Fee Schedule", start_index: 0, end_index: 23 }] }] }] });
      }
      if (url.hostname === "api.anthropic.com") {
        expect(new Headers(init?.headers).get("x-api-key")).toBe("sk-ant-fixture");
        return Response.json({ content: [{ type: "server_tool_use", input: { query: "i-765 fee" } }, { type: "web_search_tool_result", content: [{ type: "web_search_result", url: official, title: "Fee Schedule" }] },
          { type: "text", text: "The paper fee is $520.", citations: [{ type: "web_search_result_location", url: official, title: "Fee Schedule", cited_text: "Form I-765 fee: $520 paper" }] }] });
      }
      if (url.hostname === "api.search.brave.com") {
        expect(new Headers(init?.headers).get("x-subscription-token")).toBe("brave-fixture");
        return Response.json({ web: { results: [{ url: official, title: "Fee Schedule", description: "Form I-765 fee: <strong>$520</strong> paper" }] } });
      }
      if (url.hostname === "api.tavily.com") return Response.json({ answer: "The paper fee is $520.", results: [{ url: official, title: "Fee Schedule", content: "Form I-765 fee: $520 paper" }] });
      if (url.origin === "https://searx.example") return Response.json({ results: [{ url: official, title: "Fee Schedule", content: "Form I-765 fee: $520 paper" }] });
      if (url.hostname === "api.bestbuy.com") {
        expect(url.searchParams.get("apiKey")).toBe("bb-secret-key");
        return Response.json({ products: [{ sku: 1, name: "Court Shoe Lite", salePrice: 59.99, regularPrice: 75, url: "https://www.bestbuy.com/site/1.p", onlineAvailability: true }] });
      }
      throw new Error("Unplanned test request: " + url.href);
    }, { preconnect: native.preconnect });
    host = await Host.open({ data, hostID: "Google search fixture", version: "test", quiet: true });
    const anonymous = host.browser.withAnonymousPage.bind(host.browser);
    host.browser.withAnonymousPage = (url, domain, signal, work) => anonymous(url, domain, signal, async tab => {
      await tab.route("**/*", route => {
        if (route.request().url() !== url) return route.abort();
        run.engine.push(domain); run.engineURLs.push(url);
        return route.fulfill({ contentType: "text/html", body: `<article class="result" data-type="web"><a class="result__a" href="${official}"><span class="search-snippet-title">USCIS fee</span></a></article>` });
      });
      return work(tab);
    });
    host.browser.showReading = async (_id, url) => { run.reading.push(url); };
    host.browser.showReadingContent = async (_id, title, html) => { run.reading.push(`content:${title}:${html}`); };
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${server.port}`, { token } = await host.devices.add("Fixture reader", "cli");
    run.api = async (path: string, method = "GET", body?: object) => {
      const res = await native(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!res.ok) return { status: res.status, error: await res.text() };
      return res.json();
    };
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    if (options.engine) await run.api("/api/web-search", "PUT", { engine: options.engine });
    await options.before?.(run.api, host);
    const { id } = await run.api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } }) as { id: number };
    await run.api(`/api/conversations/${id}/messages`, "POST", { text: "Please look this up for me", requestId: crypto.randomUUID() });
    const seen = new Set<string>(), deadline = Date.now() + 25_000;
    for (;;) {
      if (Date.now() > deadline) throw new Error("Turn did not settle");
      const view = await run.api(`/api/conversations/${id}`) as { busy: boolean; pendingPrompt?: { id: string } };
      const p = view.pendingPrompt;
      if (p && !seen.has(p.id)) { seen.add(p.id); run.cards = seen.size; await run.api(`/api/conversations/${id}/respond`, "POST", { promptId: p.id, answer: options.answer ?? "Approve" }); }
      else if (!view.busy && !p) break;
      await Bun.sleep(45);
    }
    return run;
  } finally {
    googleSearchBackend.generate = generate; googleSearchBackend.available = available;
    server?.stop(true); await host?.close(); model.stop(true); globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const search = { name: "ox_web_search", arguments: { purpose: "Search the web", query: "USCIS I-765 fee" } };

test("GS-01/04/05: with Google Search chosen, search reads its resolved sources and shows a Google Search page", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_BROWSER_JOBS: "1", OPENOX_VISIBLE_RESEARCH: "1" }, search, { engine: "gemini" });
  expect(run.prompts.length).toBe(1);
  expect(run.engine).toEqual([]);
  const result = run.result!;
  expect(result.overview).toContain("$520");
  expect(result.searchQueries).toEqual(["fixture query"]);
  expect(result.results.map((r: { url: string }) => r.url)).toEqual([official, blocked]);
  expect(result.results[0].snippet).toContain("$520");
  expect(result.sourceDocuments[0]).toMatchObject({ ok: true, url: official });
  expect(result.sourceDocuments[1]).toMatchObject({ ok: false, status: 403 });
  expect(result.sourceDocuments[1].recovery).toMatch(/Browser/);
  const page = run.reading.find(r => r.startsWith("content:"))!;
  expect(page).toContain("USCIS I-765 fee");
  expect(page).toContain("class=\"chips\"");
  expect(page).toContain("uscis.gov");
}, 60_000);

test("GS-02: falls back to DuckDuckGo and Brave when Google Search fails", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search, { fail: true, engine: "gemini" });
  expect(run.prompts.length).toBe(1);
  expect(run.engine.length).toBeGreaterThan(0);
  expect(run.result!.overview).toBeUndefined();
  expect(run.result!.results[0].url).toBe(official);
}, 60_000);

test("GS-03: without the gate, search is unchanged", async () => {
  const run = await journey({}, search);
  expect(run.prompts).toEqual([]);
  expect(run.engine.length).toBeGreaterThan(0);
}, 60_000);

const shop = { name: "ox_shop_search", arguments: { purpose: "Find deals", query: "men's tennis shoes size 9" } };

test("SH-01: shopping search checks each candidate's price on its page", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1" }, shop, { engine: "gemini" });
  expect(run.tools).toContain("ox_shop_search");
  const result = run.result!;
  expect(result.offers).toEqual([expect.objectContaining({ name: "Court Shoe Pro", price: 79.94, currency: "USD", availability: "InStock", url: product, retailer: "shop.example", checked: "page", image: "https://shop.example/img/court-shoe-pro.jpg" }),
    expect.objectContaining({ name: "Baseline Runner", price: 64, url: "https://shop.example/p/runner", checked: "page", listedOn: catalog }),
    expect.objectContaining({ name: "Slice & Dice", price: 88.5, url: "https://shop.example/p/slice", checked: "page", listedOn: catalog })]);
  expect(result.notChecked.map((r: { url: string }) => r.url)).toEqual([listing]);
  expect(result.overview).toContain("$80");
}, 60_000);

test("SH-02/04: a Best Buy key adds its offers and never leaves the Host; no shopping without the gate", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1" }, shop, { engine: "gemini", before: async api => {
    const saved = await api("/api/shopping", "PUT", { sources: { bestbuy: { enabled: true, key: "bb-secret-key" } }, postcode: "98052" });
    expect(saved).toMatchObject({ postcode: "98052", sources: { bestbuy: { enabled: true, keySaved: true } } });
    expect(JSON.stringify(saved) + JSON.stringify(await api("/api/shopping"))).not.toContain("bb-secret-key");
  } });
  expect(run.result!.offers).toContainEqual(expect.objectContaining({ name: "Court Shoe Lite", price: 59.99, retailer: "Best Buy", checked: "retailer" }));
  expect(run.requests.join("\n")).not.toContain("bb-secret-key");
  const off = await journey({}, search);
  expect(off.tools).not.toContain("ox_shop_search");
}, 90_000);

test("NXW-491/492 a reviewed search choice, ZIP and store switch reach the existing shopping tool", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1", OPENOX_NATIVE_APPS: "1", OPENOX_UI_POLISH: "1",
    OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_MUSE_APP_SHELL: "1", OPENOX_BROWSER_SETTINGS: "1" }, shop, {
    before: async api => {
      const search = "/api/web-search?review=1", shopping = "/api/shopping?review=1";
      await api("/api/shopping", "PUT", { sources: { bestbuy: { enabled: false, key: "bb-secret-key" } } });
      expect((await api(search, "PATCH", { review: (await api(search)).review, engine: "gemini" })).engine).toBe("gemini");
      const code = await api(shopping, "PATCH", { review: (await api(shopping)).review, postcode: "02108" });
      const saved = await api(shopping, "PATCH", { review: code.review, store: "bestbuy", enabled: true });
      expect(saved).toMatchObject({ postcode: "02108", sources: { bestbuy: { enabled: true, keySaved: true } } });
    },
  });
  expect(run.prompts).toHaveLength(1);
  expect(run.prompts[0]).toContain("US postcode 02108");
  expect(run.result!.offers).toContainEqual(expect.objectContaining({ name: "Court Shoe Lite", checked: "retailer" }));
  expect(run.requests.join("\n")).not.toContain("bb-secret-key");
}, 60_000);

test("SH-05: evidence-only Hosts offer shopping search as ox_evidence_shop", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1", OPENOX_EVIDENCE_ONLY: "1" }, { name: "ox_evidence_route", arguments: { language: "en", kind: "public" } }).catch(error => ({ error }));
  if ("error" in run) throw run.error;
  expect(run.seen).toContain("ox_evidence_shop");
}, 60_000);

test("GS-06: each search engine (OpenAI, Claude, Brave, Tavily, SearXNG) returns sources the agent then reads", async () => {
  const setups: Record<string, (api: Run["api"], host: Host) => Promise<void>> = {
    openai: async (_api, host) => { await host.providers.setKey("openai", "sk-openai-fixture"); },
    anthropic: async (_api, host) => { await host.providers.setKey("anthropic", "sk-ant-fixture"); },
    brave: async api => { await api("/api/web-search", "PUT", { brave: "brave-fixture" }); },
    tavily: async api => { await api("/api/web-search", "PUT", { tavily: "tavily-fixture" }); },
    searxng: async api => { await api("/api/web-search", "PUT", { searxng: "https://searx.example" }); },
  };
  for (const [engine, before] of Object.entries(setups)) {
    const run = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search, { engine, before });
    expect(run.prompts).toEqual([]);
    expect(run.engine).toEqual([]);
    expect(run.result!.results[0]).toMatchObject({ url: official });
    expect(run.result!.results[0].snippet).toContain("$520");
    expect(run.result!.sourceDocuments[0]).toMatchObject({ ok: true, url: official });
    expect(run.requests.join("\n")).not.toMatch(/sk-openai-fixture|sk-ant-fixture|brave-fixture|tavily-fixture/);
  }
}, 120_000);

test("GS-07: Automatic uses the chat model's own provider or a search key, never another AI provider unasked", async () => {
  // The chat runs on a custom model; Gemini access is present (the stub) but isn't the chat's provider.
  const keyless = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search);
  expect(keyless.prompts).toEqual([]);
  expect(keyless.engine.length).toBeGreaterThan(0);
  const keyed = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search, { before: async api => {
    const view = await api("/api/web-search", "PUT", { brave: "brave-fixture" });
    expect(view).toMatchObject({ engine: "auto", keys: { brave: true, tavily: false } });
    expect(JSON.stringify(view)).not.toContain("brave-fixture");
  } });
  expect(keyed.prompts).toEqual([]);
  expect(keyed.engine).toEqual([]);
  expect(keyed.result!.engine).toBe("Brave Search");
}, 90_000);

test("SH-06: a product page's declared photo is part of what the agent reads, so cards can show it", async () => {
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1" }, { name: "ox_web_fetch", arguments: { purpose: "Read the product page", url: product } }, { engine: "gemini" });
  expect(run.result!.text).toContain("![Court Shoe Pro](https://shop.example/img/court-shoe-pro.jpg)");
  expect(run.result!.product).toMatchObject({ name: "Court Shoe Pro", image: "https://shop.example/img/court-shoe-pro.jpg" });
}, 60_000);

test("GS-08: with \"Search the web\" blocked in Permissions, neither engine search nor shopping search sends the query anywhere", async () => {
  const block = async (api: Run["api"]) => { await api("/api/permissions", "PUT", { scope: "action", id: "ox.web.search", policy: "block" }); };
  const searched = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search, { engine: "gemini", before: block });
  expect(searched.prompts).toEqual([]);
  const shopped = await journey({ OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1" }, shop, { engine: "gemini", before: block });
  expect(shopped.prompts).toEqual([]);
}, 90_000);

test("GS-09: denying the \"Search the web\" card stops that search; it doesn't come back through the older search path", async () => {
  const ask = async (api: Run["api"]) => { await api("/api/permissions", "PUT", { scope: "action", id: "ox.web.search", policy: "ask" }); };
  const run = await journey({ OPENOX_SEARCH_ENGINES: "1" }, search, { engine: "gemini", before: ask, answer: "Deny" });
  expect(run.cards).toBe(1);
  expect(run.prompts).toEqual([]);
}, 60_000);

test("SH-07: prices written with a decimal comma read correctly, ambiguous ones aren't guessed, and a bad character code doesn't break the page", () => {
  const og = (amount: string) => pageProducts(`<meta property="og:type" content="product"><meta property="og:title" content="Racket"><meta property="product:price:amount" content="${amount}"><meta property="product:price:currency" content="EUR">`, "https://shop.example/")[0]?.price;
  expect(og("29,99")).toBe(29.99);
  expect(og("1.299,00")).toBe(1299);
  expect(og("1,299.00")).toBe(1299);
  expect(og("79.94")).toBe(79.94);
  expect(og("1,299")).toBeUndefined();
  const ld = (name: string) => pageProducts(`<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name, offers: { "@type": "Offer", price: "19,50", priceCurrency: "EUR" } })}</script>`, "https://shop.example/")[0];
  expect(ld("A &#99999999; B")).toMatchObject({ name: "A &#99999999; B", price: 19.5 });
});

test("CT-03/04 (decision 0079): with OPENOX_CLEAR_TOOLS a sourced search with a store's site in domains (and `pattern` for its query) searches that site on the usual engines, and an engine there works as before; without the gate the site is refused", async () => {
  const route = { name: "ox_evidence_route", arguments: { language: "en", kind: "public" } };
  const scoped = (domains: string[]) => ({ name: "ox_evidence_search", arguments: { purpose: "Find the TV at Best Buy", query: "65 inch TV", domains } });
  const queries = (run: Run) => run.engineURLs.map(url => new URL(url).searchParams.get("q"));
  // `pattern` for `query` (CT-03) is accepted on the way.
  const site = await journey({ OPENOX_EVIDENCE_ONLY: "1", OPENOX_CLEAR_TOOLS: "1" }, route,
    { next: [{ name: "ox_evidence_search", arguments: { purpose: "Find the TV at Best Buy", pattern: "65 inch TV", domains: ["bestbuy.com"] } }] });
  expect(site.engine.length).toBeGreaterThan(0);
  expect(site.engine.every(domain => ["duckduckgo.com", "search.brave.com", "google.com"].includes(domain))).toBe(true);
  expect(new Set(queries(site))).toEqual(new Set(["65 inch TV site:bestbuy.com"]));
  expect(JSON.stringify(site.result)).not.toContain("cannot select");
  const engine = await journey({ OPENOX_EVIDENCE_ONLY: "1", OPENOX_CLEAR_TOOLS: "1" }, route, { next: [scoped(["duckduckgo.com"])] });
  expect(engine.engine).toEqual(["duckduckgo.com"]);
  expect(queries(engine)).toEqual(["65 inch TV"]);
  const off = await journey({ OPENOX_EVIDENCE_ONLY: "1", OPENOX_CLEAR_TOOLS: "0" }, route, { next: [scoped(["bestbuy.com"])] });
  expect(off.engine).toEqual([]);
  expect(JSON.stringify(off.result)).toContain("Public evidence search cannot select account sessions or private services");
}, 120_000);
