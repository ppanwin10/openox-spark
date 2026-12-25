import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GoogleGenAI } from "@google/genai";
import { OxError, type FunctionCall } from "@openox/agent/linux";
import { browserSettingsEnabled, searchEnginesEnabled, shoppingEnabled, visibleResearchEnabled } from "../config";
import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { HTTPError, json, payload } from "../http";
import type { VMContext, VMFactory, VMRoute } from "./context";
import { Approvals } from "./approvals";
import { isObject, same, Serial, sha256, writeJSONFile, type JSONObject } from "./services/support";

interface Grounding {
  webSearchQueries?: string[];
  groundingChunks?: { web?: { uri?: string; title?: string } }[];
  groundingSupports?: { segment?: { text?: string }; groundingChunkIndices?: number[] }[];
  searchEntryPoint?: { renderedContent?: string };
}
export interface GroundedResponse { candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: Grounding }[] }
export interface SearchSource { title: string; url: string; domain: string; snippet: string | null }
export interface EngineResult { query: string; engine: { id: EngineID; name: string }; overview: string; searchQueries: string[]; sources: SearchSource[]; suggestions: string }

export type EngineID = "gemini" | "openai" | "anthropic" | "brave" | "tavily" | "searxng";
const engineNames: Record<EngineID, string> = { gemini: "Google Search (Gemini)", openai: "OpenAI web search", anthropic: "Claude web search", brave: "Brave Search", tavily: "Tavily", searxng: "SearXNG" };
const providerEngines: Record<string, EngineID> = { google: "gemini", "google-vertex": "gemini", openai: "openai", anthropic: "anthropic" };
const keyEngines = ["brave", "tavily", "searxng"] as const;

const clients = new Map<string, GoogleGenAI>();
/** A Gemini client on this Host's own Gemini access (Vertex login, else a Gemini API key), shared by search and voice input. */
export async function geminiClient(context: VMContext, purpose: string) {
  const access = await context.providers.googleAccess();
  if (!access) throw new OxError("not_supported", `${purpose} needs this Host's Gemini access`, "Connect Gemini in Models settings, or choose another engine.");
  const key = JSON.stringify(access);
  let ai = clients.get(key);
  if (!ai) {
    ai = "apiKey" in access ? new GoogleGenAI({ apiKey: access.apiKey })
      : new GoogleGenAI({ vertexai: true, project: access.project, location: access.location, googleAuthOptions: { keyFile: access.keyFile, scopes: ["https://www.googleapis.com/auth/cloud-platform"] } });
    clients.clear(); clients.set(key, ai);
  }
  return ai;
}
/** Gemini with its Google Search tool, on this Host's own Gemini access. Tests replace generate. */
export const googleSearchBackend = {
  model: () => process.env.OPENOX_GOOGLE_SEARCH_MODEL || "gemini-3.5-flash-lite",
  async available(context: VMContext) { return !!await context.providers.googleAccess(); },
  async generate(context: VMContext, prompt: string, signal?: AbortSignal): Promise<GroundedResponse> {
    const ai = await geminiClient(context, "Google Search");
    return await ai.models.generateContent({ model: googleSearchBackend.model(), contents: prompt,
      config: { tools: [{ googleSearch: {} }], thinkingConfig: { thinkingBudget: 0 }, ...(signal ? { abortSignal: signal } : {}) } }) as GroundedResponse;
  },
};

const redirectHost = "vertexaisearch.cloud.google.com";
const web = (value: string) => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : undefined; } catch { return undefined; } };
const domainOf = (url: URL) => url.hostname.replace(/^www\./, "");
const plain = (value: unknown) => typeof value === "string" ? value.replace(/<[^>]+>/g, "").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim() : "";
const timed = (ms: number, signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]);
// Google's source links are redirects; the agent and the user need the page itself.
async function resolve(uri: string, signal?: AbortSignal) {
  const url = web(uri);
  if (!url || url.hostname !== redirectHost) return url;
  try {
    const response = await fetch(url.href, { method: "HEAD", redirect: "manual", credentials: "omit", signal: timed(4000, signal) });
    const location = response.headers.get("location");
    const target = location ? web(new URL(location, url).href) : undefined;
    return target && target.hostname !== redirectHost ? target : undefined;
  } catch { return undefined; }
}
const sourcesFrom = (items: { url: string; title?: string; snippet?: string }[]) => {
  const out: SearchSource[] = [], seen = new Map<string, SearchSource>();
  for (const item of items) {
    const url = web(item.url);
    if (!url) continue;
    const known = seen.get(url.href);
    if (known) { if (!known.snippet && item.snippet) known.snippet = plain(item.snippet).slice(0, 320) || null; continue; }
    const source = { title: plain(item.title).slice(0, 200) || domainOf(url), url: url.href, domain: domainOf(url), snippet: plain(item.snippet).slice(0, 320) || null };
    seen.set(url.href, source); out.push(source);
  }
  return out.slice(0, 10);
};
async function answered(response: Response, engine: string) {
  if (!response.ok) throw new OxError("operation_failed", `${engine} answered HTTP ${response.status}`, "Search with another engine.");
  return response.json() as Promise<Record<string, any>>;
}

async function gemini(context: VMContext, prompt: string, signal?: AbortSignal) {
  const response = await googleSearchBackend.generate(context, prompt, timed(25_000, signal));
  const candidate = response.candidates?.[0], grounding = candidate?.groundingMetadata ?? {}, chunks = grounding.groundingChunks ?? [];
  const resolved = await Promise.all(chunks.map(chunk => chunk.web?.uri ? resolve(chunk.web.uri, signal) : undefined));
  const items = resolved.flatMap((url, index) => url ? [{ url: url.href, title: chunks[index]!.web?.title,
    snippet: (grounding.groundingSupports ?? []).filter(s => s.groundingChunkIndices?.includes(index)).map(s => s.segment?.text?.trim()).filter(Boolean).join(" … ") }] : []);
  return { overview: (candidate?.content?.parts ?? []).map(part => part.text ?? "").join(""), searchQueries: grounding.webSearchQueries ?? [], items, suggestions: grounding.searchEntryPoint?.renderedContent ?? "" };
}
async function openai(key: string, model: string, prompt: string, signal?: AbortSignal) {
  const body = await answered(await fetch("https://api.openai.com/v1/responses", { method: "POST", credentials: "omit", signal: timed(45_000, signal),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model, input: prompt, tools: [{ type: "web_search" }], include: ["web_search_call.action.sources"] }) }), "OpenAI");
  const items: { url: string; title?: string; snippet?: string }[] = [], queries: string[] = [], texts: string[] = [];
  for (const item of body.output ?? []) {
    if (item.type === "web_search_call") { if (item.action?.query) queries.push(item.action.query); for (const s of item.action?.sources ?? []) if (s.url) items.push({ url: s.url, title: s.title }); }
    if (item.type === "message") for (const part of item.content ?? []) if (part.type === "output_text") {
      texts.push(part.text ?? "");
      for (const a of part.annotations ?? []) if (a.type === "url_citation" && a.url) items.unshift({ url: a.url, title: a.title, snippet: String(part.text ?? "").slice(a.start_index ?? 0, a.end_index ?? 0) });
    }
  }
  return { overview: texts.join("\n").replace(/\s*\(\[[^\]]+\]\([^)]+\)\)/g, ""), searchQueries: queries, items, suggestions: "" };
}
async function anthropic(key: string, model: string, prompt: string, signal?: AbortSignal) {
  const body = await answered(await fetch("https://api.anthropic.com/v1/messages", { method: "POST", credentials: "omit", signal: timed(45_000, signal),
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: "user", content: prompt }], tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }] }) }), "Anthropic");
  const items: { url: string; title?: string; snippet?: string }[] = [], queries: string[] = [], texts: string[] = [];
  for (const block of body.content ?? []) {
    if (block.type === "server_tool_use" && block.input?.query) queries.push(block.input.query);
    if (block.type === "web_search_tool_result" && Array.isArray(block.content)) for (const r of block.content) if (r.url) items.push({ url: r.url, title: r.title });
    if (block.type === "text") { texts.push(block.text ?? ""); for (const c of block.citations ?? []) if (c.url) items.unshift({ url: c.url, title: c.title, snippet: c.cited_text }); }
  }
  return { overview: texts.join(""), searchQueries: queries, items, suggestions: "" };
}
async function brave(key: string, query: string, signal?: AbortSignal) {
  const url = new URL("https://api.search.brave.com/res/v1/web/search"); url.searchParams.set("q", query.slice(0, 400)); url.searchParams.set("count", "10");
  const body = await answered(await fetch(url.href, { credentials: "omit", signal: timed(15_000, signal), headers: { "x-subscription-token": key, accept: "application/json" } }), "Brave Search");
  return { overview: "", searchQueries: [query], items: (body.web?.results ?? []).map((r: any) => ({ url: r.url, title: r.title, snippet: r.description })), suggestions: "" };
}
async function tavily(key: string, query: string, signal?: AbortSignal) {
  const body = await answered(await fetch("https://api.tavily.com/search", { method: "POST", credentials: "omit", signal: timed(20_000, signal),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ query: query.slice(0, 400), max_results: 8, include_answer: "basic" }) }), "Tavily");
  return { overview: typeof body.answer === "string" ? body.answer : "", searchQueries: [query], items: (body.results ?? []).map((r: any) => ({ url: r.url, title: r.title, snippet: r.content })), suggestions: "" };
}
async function searxng(base: string, query: string, signal?: AbortSignal) {
  const url = new URL("search", base.endsWith("/") ? base : `${base}/`); url.searchParams.set("q", query.slice(0, 400)); url.searchParams.set("format", "json");
  const body = await answered(await fetch(url.href, { credentials: "omit", signal: timed(15_000, signal), headers: { accept: "application/json" } }), "SearXNG");
  return { overview: (body.answers ?? []).map((a: any) => typeof a === "string" ? a : a?.answer ?? "").filter(Boolean).join("\n"), searchQueries: [query],
    items: (body.results ?? []).map((r: any) => ({ url: r.url, title: r.title, snippet: r.content })), suggestions: "" };
}

const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** The reading tab's view of a search: query, the engine's overview, Google's search suggestions when Google ran it (shown as Google requires) and the sources. */
export function searchPage(result: EngineResult) {
  const sources = result.sources.map(s => `<li><a href="${escape(s.url)}">${escape(s.title)}</a><div class="d">${escape(s.domain)}</div>${s.snippet ? `<div class="s">${escape(s.snippet)}</div>` : ""}</li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(result.query)} - ${escape(result.engine.name)}</title><style>body{margin:0;font:15px -apple-system,Helvetica,Arial,sans-serif;color:#1d1d1f;background:#fff}main{max-width:760px;margin:0 auto;padding:24px}`
    + `.q{font-size:20px;font-weight:600;margin:0 0 4px}.by{color:#6e6e73;font-size:13px;margin-bottom:16px}.o{background:#f5f5f7;border-radius:14px;padding:14px 16px;white-space:pre-wrap;line-height:1.45}`
    + `ol{padding-left:20px}li{margin:12px 0}a{color:#1a0dab;text-decoration:none;font-weight:500}.d{color:#188038;font-size:13px}.s{color:#4d5156;font-size:14px;margin-top:2px}.g{margin:16px 0}</style></head><body><main>`
    + `<div class="q">${escape(result.query)}</div><div class="by">${escape(result.engine.name)}</div>${result.overview ? `<div class="o">${escape(result.overview.slice(0, 1600))}</div>` : ""}`
    + `<div class="g">${result.suggestions}</div><ol>${sources}</ol></main></body></html>`;
}

interface SearchSettings { engine?: EngineID | "auto" | "browser"; brave?: string; tavily?: string; searxng?: string }
interface ShoppingSettings { postcode?: string; sources: { bestbuy?: { enabled: boolean; key?: string }; ebay?: { enabled: boolean; clientId?: string; clientSecret?: string } } }
export interface RetailerOffer { name: string; price: number; currency: string; retailer: string; url: string; availability?: string; regularPrice?: number; checked: "retailer" }

const knownEngine = (id: unknown): id is NonNullable<SearchSettings["engine"]> =>
  typeof id === "string" && (id === "auto" || id === "browser" || Object.hasOwn(engineNames, id));
const validZIP = (value: unknown): value is string => typeof value === "string" && (value === "" || /^[0-9]{5}$/.test(value));
const validSearch = (value: JSONObject) => (value.engine === undefined || knownEngine(value.engine)) &&
  keyEngines.every(id => value[id] === undefined || typeof value[id] === "string");
const validShopping = (value: JSONObject) => (value.postcode === undefined || validZIP(value.postcode)) && isObject(value.sources) &&
  Object.values(value.sources).every(row => isObject(row) && typeof row.enabled === "boolean" &&
    ["key", "clientId", "clientSecret"].every(field => row[field] === undefined || typeof row[field] === "string"));
const changed = () => new HTTPError(409, "Check the current browser settings before making a change.");

function preferenceStore<T extends object>(context: VMContext, name: string, empty: T, valid: (value: JSONObject) => boolean) {
  const file = join(context.paths.state, name), queue = new Serial();
  let version = crypto.randomUUID();
  const load = async (): Promise<T> => {
    let value: T;
    try { value = JSON.parse(await readFile(file, "utf8")); }
    catch (error) {
      if (!browserSettingsEnabled() || isObject(error) && error.code === "ENOENT") return structuredClone(empty);
      throw new HTTPError(503, "Could not read the browser settings.");
    }
    if (browserSettingsEnabled() && (!isObject(value) || !valid(value))) throw new HTTPError(503, "Check the saved browser settings.");
    return value;
  };
  const save = async (value: T, verify?: () => Promise<void>) => {
    if (verify || browserSettingsEnabled()) {
      await writeJSONFile(file, value, verify);
      version = crypto.randomUUID();
      context.emit({ type: "settings" });
    } else {
      await writeFile(file, JSON.stringify(value), { mode: 0o600 });
      await chmod(file, 0o600);
    }
  };
  const update = (change: (value: T) => void) => {
    const work = async () => {
      const value = await load();
      change(value);
      await save(value);
      return value;
    };
    return browserSettingsEnabled() ? queue.run(work) : work();
  };
  function reviewed<V extends object>(project: (value: T) => V | Promise<V>,
    apply: (value: T, view: V, fields: JSONObject) => T, available: () => boolean): VMRoute {
    return async (request, url, parts, owner) => {
      if (parts.length || url.search !== "?review=1" || !["GET", "PATCH"].includes(request.method)) throw new HTTPError(404, "Not found");
      const scope = { connection: context.profile().id, device: owner, epoch: context.contentEpoch?.() };
      const authorize = async () => {
        if (!browserSettingsEnabled() || !available()) throw new HTTPError(404, "Not found");
        if (!owner || requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request) ||
            !await context.ownerActive?.(owner)) throw new HTTPError(403, "Use the direct paired workspace for browser settings.");
        if (request.signal.aborted || context.contentBlocked?.() || scope.epoch === undefined ||
            scope.epoch !== context.contentEpoch?.() || scope.connection !== context.profile().id) throw changed();
      };
      await authorize();
      const input = request.method === "PATCH" ? await payload<unknown>(request, 2048) : undefined;
      const inspect = async (value: T) => {
        const view = await project(value);
        await authorize();
        return { ...view, review: { scope, revision: sha256(JSON.stringify([name, version, scope, view])) } };
      };
      return queue.run(async () => {
        const original = await load(), view = await inspect(original);
        if (request.method === "GET") return json(view);
        if (!isObject(input) || !isObject(input.review)) throw new HTTPError(400, "Review the current browser settings.");
        const { review, ...fields } = input;
        if (!same(view.review, review)) throw changed();
        const next = apply(original, view, fields);
        await save(next, async () => {
          const current = await load();
          if (!same(current, original) || !same((await inspect(current)).review, review)) throw changed();
        });
        return json(await inspect(next));
      });
    };
  }
  return { load, update, reviewed };
}

const today = () => new Date().toISOString().slice(0, 10);
export const webSearchModule: VMFactory = (context: VMContext) => {
  if (!searchEnginesEnabled()) return {};
  const show = (call: FunctionCall, result: EngineResult) => {
    if (!visibleResearchEnabled()) return;
    void context.browser.showReadingContent(call.conversationId, `${result.query} - ${result.engine.name}`, searchPage(result))
      .catch(error => context.logs.warning("browser", `search view failed: ${error instanceof Error ? error.message : String(error)}`));
  };
  const searchStore = preferenceStore<SearchSettings>(context, "search.json", {}, validSearch);
  const shopStore = preferenceStore<ShoppingSettings>(context, "shopping.json", { sources: {} }, validShopping);
  const status = new Map<string, string>();

  // Which engines can run now. Provider engines use the key the owner already gave that provider.
  const readiness = async (settings: SearchSettings): Promise<Record<EngineID, boolean>> => {
    return { gemini: await googleSearchBackend.available(context), openai: !!await context.providers.apiKey("openai"), anthropic: !!await context.providers.apiKey("anthropic"),
      brave: !!settings.brave, tavily: !!settings.tavily, searxng: !!settings.searxng };
  };
  // Automatic: the chat model's own provider (it already sees the chat), else a search key the owner added; never another AI provider unasked.
  const choose = async (call: FunctionCall): Promise<{ id: EngineID; model?: string } | undefined> => {
    const settings = await searchStore.load(), ready = await readiness(settings);
    const choice = await call.profile.modelChoice(call.conversationId).catch(() => undefined) ?? context.defaultModel();
    const own = choice ? providerEngines[choice.provider] : undefined;
    const model = (id: EngineID) => own === id && choice ? choice.modelId : id === "openai" ? process.env.OPENOX_SEARCH_OPENAI_MODEL || "gpt-5.4-mini" : id === "anthropic" ? process.env.OPENOX_SEARCH_ANTHROPIC_MODEL || "claude-haiku-5-5" : undefined;
    if (settings.engine === "browser") return undefined;
    if (settings.engine && settings.engine !== "auto") return ready[settings.engine] ? { id: settings.engine, model: model(settings.engine) } : undefined;
    if (own && ready[own]) return { id: own, model: model(own) };
    const keyed = keyEngines.find(id => ready[id]);
    return keyed ? { id: keyed } : undefined;
  };
  const engineSearch = async (call: FunctionCall, query: string, prompt: string): Promise<EngineResult> => {
    const engine = await choose(call);
    if (!engine) throw new OxError("not_supported", "No search engine is set up for this chat", "Search with the Host's browser instead.");
    const settings = await searchStore.load(), started = Date.now();
    const raw = engine.id === "gemini" ? await gemini(context, prompt, call.signal)
      : engine.id === "openai" ? await openai((await context.providers.apiKey("openai"))!, engine.model!, prompt, call.signal)
      : engine.id === "anthropic" ? await anthropic((await context.providers.apiKey("anthropic"))!, engine.model!, prompt, call.signal)
      : engine.id === "brave" ? await brave(settings.brave!, query, call.signal)
      : engine.id === "tavily" ? await tavily(settings.tavily!, query, call.signal) : await searxng(settings.searxng!, query, call.signal);
    const sources = sourcesFrom(raw.items), overview = raw.overview.trim().slice(0, 4000);
    status.set(engine.id, "ready");
    if (!overview && !sources.length) throw new OxError("operation_failed", `${engineNames[engine.id]} returned nothing usable`, "Search with another engine.");
    context.logs.info("web", `search engine=${engine.id} sources=${sources.length} ms=${Date.now() - started}`);
    return { query, engine: { id: engine.id, name: engineNames[engine.id] }, overview, searchQueries: raw.searchQueries.slice(0, 6), sources, suggestions: raw.suggestions };
  };
  const failing = (call: FunctionCall, work: () => Promise<EngineResult>) => work().catch(async error => {
    const engine = await choose(call).catch(() => undefined);
    if (engine) status.set(engine.id, error instanceof Error ? error.message.slice(0, 200) : String(error));
    throw error;
  });

  const bestBuy = async (key: string, query: string, signal?: AbortSignal): Promise<RetailerOffer[]> => {
    const terms = query.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(w => w.length > 1).slice(0, 6);
    const url = new URL(`https://api.bestbuy.com/v1/products(${terms.map(t => `search=${encodeURIComponent(t)}`).join("&")})`);
    Object.entries({ apiKey: key, format: "json", pageSize: "10", show: "sku,name,salePrice,regularPrice,url,onlineAvailability" }).forEach(([k, v]) => url.searchParams.set(k, v));
    const body = await answered(await fetch(url.href, { credentials: "omit", signal: timed(10_000, signal) }), "Best Buy") as { products?: { name?: string; salePrice?: number; regularPrice?: number; url?: string; onlineAvailability?: boolean }[] };
    return (body.products ?? []).filter(p => p.name && typeof p.salePrice === "number" && p.url).map(p => ({ name: p.name!, price: p.salePrice!, currency: "USD", retailer: "Best Buy", url: p.url!,
      availability: p.onlineAvailability ? "InStock" : "OutOfStock", ...(typeof p.regularPrice === "number" && p.regularPrice > p.salePrice! ? { regularPrice: p.regularPrice } : {}), checked: "retailer" as const }));
  };
  let ebayToken: { value: string; until: number; id: string } | undefined;
  const ebay = async (id: string, secret: string, query: string, postcode: string | undefined, signal?: AbortSignal): Promise<RetailerOffer[]> => {
    if (!ebayToken || ebayToken.id !== id || ebayToken.until < Date.now()) {
      const token = await answered(await fetch("https://api.ebay.com/identity/v1/oauth2/token", { method: "POST", credentials: "omit", signal: timed(10_000, signal),
        headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope" }), "eBay sign-in") as { access_token: string; expires_in: number };
      ebayToken = { value: token.access_token, until: Date.now() + (token.expires_in - 60) * 1000, id };
    }
    const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
    url.searchParams.set("q", query.slice(0, 100)); url.searchParams.set("limit", "10"); url.searchParams.set("filter", "buyingOptions:{FIXED_PRICE}");
    const body = await answered(await fetch(url.href, { credentials: "omit", signal: timed(10_000, signal), headers: { authorization: `Bearer ${ebayToken.value}`, "x-ebay-c-marketplace-id": "EBAY_US",
      ...(postcode ? { "x-ebay-c-enduserctx": `contextualLocation=country=US,zip=${postcode}` } : {}) } }), "eBay") as { itemSummaries?: { title?: string; price?: { value?: string; currency?: string }; itemWebUrl?: string; condition?: string }[] };
    return (body.itemSummaries ?? []).filter(i => i.title && i.price?.value && i.itemWebUrl).map(i => ({ name: `${i.title!}${i.condition && i.condition !== "New" ? ` (${i.condition})` : ""}`,
      price: Number(i.price!.value), currency: i.price!.currency ?? "USD", retailer: "eBay", url: i.itemWebUrl!, checked: "retailer" as const }));
  };
  const secretText = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : undefined;
  const engines = async (settings: SearchSettings) => {
    const ready = await readiness(settings);
    return (Object.keys(engineNames) as EngineID[]).map(id => ({ id, name: engineNames[id], ready: ready[id],
      kind: id === "gemini" || id === "openai" || id === "anthropic" ? "provider" : "key" }));
  };
  const problem = (id: string) => !!status.get(id) && status.get(id) !== "ready";
  const searchChoice = searchStore.reviewed(async value => ({
    engine: value.engine ?? "auto",
    engines: (await engines(value)).map(row => ({ ...row, problem: problem(row.id) })),
  }), (value, view, fields) => {
    const { engine } = fields;
    if (Object.keys(fields).length !== 1 || !knownEngine(engine)) throw new HTTPError(400, "Choose one search engine.");
    if (engine === view.engine || engine !== "auto" && engine !== "browser" && !view.engines.some(row => row.id === engine && row.ready)) throw changed();
    return { ...value, engine };
  }, searchEnginesEnabled);
  const sources = ({ sources }: ShoppingSettings) => ({
    bestbuy: { enabled: !!sources.bestbuy?.enabled, keySaved: !!sources.bestbuy?.key },
    ebay: { enabled: !!sources.ebay?.enabled, keySaved: !!(sources.ebay?.clientId && sources.ebay?.clientSecret) },
  });
  const storeChoice = shopStore.reviewed(value => {
    const { bestbuy, ebay } = sources(value);
    return { postcode: value.postcode ?? "", sources: {
      bestbuy: { ...bestbuy, problem: problem("Best Buy") }, ebay: { ...ebay, problem: problem("eBay") },
    } };
  }, (value, view, fields) => {
    const { store, enabled, postcode } = fields;
    if (Object.keys(fields).length === 1 && validZIP(postcode)) {
      if (view.postcode === postcode) throw changed();
      return { ...value, postcode: postcode || undefined };
    }
    if (Object.keys(fields).length !== 2 || store !== "bestbuy" && store !== "ebay" || typeof enabled !== "boolean")
      throw new HTTPError(400, "Choose one store or enter a 5-digit US ZIP code.");
    if (!view.sources[store].keySaved || view.sources[store].enabled === enabled) throw changed();
    return { ...value, sources: { ...value.sources, [store]: { ...value.sources[store], enabled } } };
  }, shoppingEnabled);

  return {
    handlers: {
      "ox.web.engineSearch": async call => {
        const query = String(call.args.query ?? "").trim();
        // The owner's "Search the web" rule (Allow, Ask or Block), task scope and earlier denials apply to every search engine.
        await Approvals.for(context.paths.state).require(call, "ox.web.search", "allow", { args: { query } });
        const result = await failing(call, () => engineSearch(call, query, `Today is ${today()}. Search the web and answer briefly with the key facts, figures and dates, naming official sources where they exist. Question: ${query}`));
        show(call, result);
        return result;
      },
      ...(shoppingEnabled() ? { "ox.shop.search": async (call: FunctionCall) => {
        const query = String(call.args.query ?? "").trim();
        await Approvals.for(context.paths.state).require(call, "ox.web.search", "allow", { args: { query } });
        const settings = await shopStore.load(), errors: { source: string; message: string }[] = [];
        const keyed: Promise<RetailerOffer[]>[] = [];
        const keyedSource = (name: string, work: () => Promise<RetailerOffer[]>) => keyed.push(work().then(offers => { status.set(name, "ready"); return offers; },
          error => { const message = error instanceof Error ? error.message : String(error); status.set(name, message); errors.push({ source: name, message }); return []; }));
        const bb = settings.sources.bestbuy, eb = settings.sources.ebay;
        if (bb?.enabled && bb.key) keyedSource("Best Buy", () => bestBuy(bb.key!, query, call.signal));
        if (eb?.enabled && eb.clientId && eb.clientSecret) keyedSource("eBay", () => ebay(eb.clientId!, eb.clientSecret!, query, settings.postcode, call.signal));
        const found = await failing(call, () => engineSearch(call, `${query} buy`, `Today is ${today()}. Search the web for current online offers for: ${query}${settings.postcode ? ` (shopper near US postcode ${settings.postcode})` : ""}. `
          + "List up to 8 specific products for sale now, one per line: product, retailer, current price. Prefer retailer product pages over articles."))
          .catch(error => { if (!(error instanceof OxError && error.code === "not_supported")) errors.push({ source: "Search", message: error instanceof Error ? error.message : String(error) }); return undefined; });
        const lists = await Promise.all(keyed);
        if (found) show(call, found);
        return { query, ...(found ? { engine: found.engine.name } : {}), overview: found?.overview ?? "", candidates: (found?.sources ?? []).map(s => ({ url: s.url, title: s.title, retailer: s.domain, snippet: s.snippet })),
          offers: lists.flat().slice(0, 20), errors };
      } } : {}),
    },
    routes: {
      "web-search": async (request, url, parts, owner) => {
        if (url.searchParams.has("review")) return searchChoice(request, url, parts, owner);
        const view = async (settings: SearchSettings) => ({ engine: settings.engine ?? "auto", searxng: settings.searxng ?? "",
          keys: { brave: !!settings.brave, tavily: !!settings.tavily },
          engines: (await engines(settings)).map(row => ({ ...row, ...(problem(row.id) ? { problem: status.get(row.id) } : {}) })) });
        if (request.method === "GET") return json(await view(await searchStore.load()));
        if (request.method !== "PUT") throw new HTTPError(405, "Use GET or PUT");
        const body = await payload<{ engine?: unknown; brave?: unknown; tavily?: unknown; searxng?: unknown }>(request);
        const saved = await searchStore.update(current => {
          if (body.engine !== undefined) {
            if (!knownEngine(body.engine)) throw new HTTPError(400, "Unknown search engine");
            current.engine = body.engine;
          }
          for (const key of ["brave", "tavily"] as const) if (body[key] !== undefined) { current[key] = body[key] === null ? undefined : secretText(body[key]); status.delete(key); }
          if (body.searxng !== undefined) {
            const address = body.searxng === null || body.searxng === "" ? undefined : web(String(body.searxng));
            if (body.searxng && !address) throw new HTTPError(400, "SearXNG address must start with http:// or https://");
            current.searxng = address?.href; status.delete("searxng");
          }
        });
        return json(await view(saved));
      },
      ...(shoppingEnabled() ? { shopping: async (request: Request, url: URL, parts: string[], owner?: string) => {
        if (url.searchParams.has("review")) return storeChoice(request, url, parts, owner);
        const view = (value: ShoppingSettings) => ({ postcode: value.postcode ?? "", sources: sources(value), status: Object.fromEntries(status) });
        if (request.method === "GET") return json(view(await shopStore.load()));
        if (request.method !== "PUT") throw new HTTPError(405, "Use GET or PUT");
        const body = await payload<{ postcode?: unknown; sources?: Record<string, Record<string, unknown> | undefined> }>(request);
        const saved = await shopStore.update(current => {
          if (body.postcode !== undefined) {
            if (typeof body.postcode !== "string" || !validZIP(body.postcode.trim())) throw new HTTPError(400, "Postcode must be a 5-digit US ZIP code");
            current.postcode = body.postcode.trim() || undefined;
          }
          const bb = body.sources?.bestbuy, eb = body.sources?.ebay;
          if (bb) current.sources.bestbuy = { enabled: bb.enabled === undefined ? !!current.sources.bestbuy?.enabled : !!bb.enabled, key: bb.key === null ? undefined : secretText(bb.key) ?? current.sources.bestbuy?.key };
          if (eb) current.sources.ebay = { enabled: eb.enabled === undefined ? !!current.sources.ebay?.enabled : !!eb.enabled,
            clientId: eb.clientId === null ? undefined : secretText(eb.clientId) ?? current.sources.ebay?.clientId, clientSecret: eb.clientSecret === null ? undefined : secretText(eb.clientSecret) ?? current.sources.ebay?.clientSecret };
          if (bb) status.delete("Best Buy"); if (eb) { status.delete("eBay"); ebayToken = undefined; }
        });
        return json(view(saved));
      } } : {}),
    },
  };
};
