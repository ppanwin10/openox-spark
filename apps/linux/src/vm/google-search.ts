import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GoogleGenAI } from "@google/genai";
import { OxError, type FunctionCall } from "@openox/agent/linux";
import { googleSearchEnabled, shoppingEnabled, visibleResearchEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import type { VMContext, VMFactory } from "./context";

interface Grounding {
  webSearchQueries?: string[];
  groundingChunks?: { web?: { uri?: string; title?: string } }[];
  groundingSupports?: { segment?: { text?: string }; groundingChunkIndices?: number[] }[];
  searchEntryPoint?: { renderedContent?: string };
}
export interface GroundedResponse { candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: Grounding }[] }
export interface GoogleSource { title: string; url: string; domain: string; snippet: string | null }
export interface GoogleSearchResult { query: string; overview: string; searchQueries: string[]; sources: GoogleSource[]; suggestions: string }

const clients = new Map<string, GoogleGenAI>();
/** Gemini with its Google Search tool, on this Host's own Gemini access. Tests replace generate. */
export const googleSearchBackend = {
  model: () => process.env.OPENOX_GOOGLE_SEARCH_MODEL || "gemini-3.5-flash-lite",
  async generate(context: VMContext, prompt: string, signal?: AbortSignal): Promise<GroundedResponse> {
    const access = await context.providers.googleAccess();
    if (!access) throw new OxError("not_supported", "Google Search needs this Host's Gemini access", "Connect Gemini in Models settings, or search without Google.");
    const key = JSON.stringify(access);
    let ai = clients.get(key);
    if (!ai) {
      ai = "apiKey" in access ? new GoogleGenAI({ apiKey: access.apiKey })
        : new GoogleGenAI({ vertexai: true, project: access.project, location: access.location, googleAuthOptions: { keyFile: access.keyFile, scopes: ["https://www.googleapis.com/auth/cloud-platform"] } });
      clients.clear(); clients.set(key, ai);
    }
    return await ai.models.generateContent({ model: googleSearchBackend.model(), contents: prompt,
      config: { tools: [{ googleSearch: {} }], thinkingConfig: { thinkingBudget: 0 }, ...(signal ? { abortSignal: signal } : {}) } }) as GroundedResponse;
  },
};

const redirectHost = "vertexaisearch.cloud.google.com";
const web = (value: string) => { try { const url = new URL(value); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : undefined; } catch { return undefined; } };
const domainOf = (url: URL) => url.hostname.replace(/^www\./, "");
// Google's source links are redirects; the agent and the user need the page itself.
async function resolve(uri: string, signal?: AbortSignal) {
  const url = web(uri);
  if (!url || url.hostname !== redirectHost) return url;
  try {
    const response = await fetch(url.href, { method: "HEAD", redirect: "manual", credentials: "omit", signal: AbortSignal.any([AbortSignal.timeout(4000), ...(signal ? [signal] : [])]) });
    const location = response.headers.get("location");
    const target = location ? web(new URL(location, url).href) : undefined;
    return target && target.hostname !== redirectHost ? target : undefined;
  } catch { return undefined; }
}

export async function groundedSearch(context: VMContext, query: string, prompt: string, signal?: AbortSignal): Promise<GoogleSearchResult> {
  const started = Date.now();
  const response = await googleSearchBackend.generate(context, prompt, AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]));
  const candidate = response.candidates?.[0], grounding = candidate?.groundingMetadata ?? {};
  const overview = (candidate?.content?.parts ?? []).map(part => part.text ?? "").join("").trim().slice(0, 4000);
  const chunks = grounding.groundingChunks ?? [];
  const resolved = await Promise.all(chunks.map(chunk => chunk.web?.uri ? resolve(chunk.web.uri, signal) : undefined));
  const sources: GoogleSource[] = [], seen = new Set<string>();
  resolved.forEach((url, index) => {
    if (!url || seen.has(url.href)) return;
    seen.add(url.href);
    const said = (grounding.groundingSupports ?? []).filter(s => s.groundingChunkIndices?.includes(index)).map(s => s.segment?.text?.trim()).filter(Boolean);
    sources.push({ title: (chunks[index]!.web?.title || domainOf(url)).slice(0, 200), url: url.href, domain: domainOf(url), snippet: said.length ? said.join(" … ").slice(0, 320) : null });
  });
  if (!overview && !sources.length) throw new OxError("operation_failed", "Google Search returned nothing usable", "Search with another engine.");
  context.logs.info("web", `google-search sources=${sources.length} ms=${Date.now() - started}`);
  return { query, overview, searchQueries: (grounding.webSearchQueries ?? []).slice(0, 6), sources: sources.slice(0, 10), suggestions: grounding.searchEntryPoint?.renderedContent ?? "" };
}

const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** The reading tab's view of a Google search: query, Gemini's overview, Google's search suggestions (shown as Google requires) and the sources. */
export function searchPage(result: GoogleSearchResult) {
  const sources = result.sources.map(s => `<li><a href="${escape(s.url)}">${escape(s.title)}</a><div class="d">${escape(s.domain)}</div>${s.snippet ? `<div class="s">${escape(s.snippet)}</div>` : ""}</li>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(result.query)} - Google Search</title><style>body{margin:0;font:15px -apple-system,Helvetica,Arial,sans-serif;color:#1d1d1f;background:#fff}main{max-width:760px;margin:0 auto;padding:24px}`
    + `.q{font-size:20px;font-weight:600;margin:0 0 4px}.by{color:#6e6e73;font-size:13px;margin-bottom:16px}.o{background:#f5f5f7;border-radius:14px;padding:14px 16px;white-space:pre-wrap;line-height:1.45}`
    + `ol{padding-left:20px}li{margin:12px 0}a{color:#1a0dab;text-decoration:none;font-weight:500}.d{color:#188038;font-size:13px}.s{color:#4d5156;font-size:14px;margin-top:2px}.g{margin:16px 0}</style></head><body><main>`
    + `<div class="q">${escape(result.query)}</div><div class="by">Google Search · overview by Gemini</div>${result.overview ? `<div class="o">${escape(result.overview.slice(0, 1600))}</div>` : ""}`
    + `<div class="g">${result.suggestions}</div><ol>${sources}</ol></main></body></html>`;
}

interface ShoppingSettings { postcode?: string; sources: { bestbuy?: { enabled: boolean; key?: string }; ebay?: { enabled: boolean; clientId?: string; clientSecret?: string } } }
export interface RetailerOffer { name: string; price: number; currency: string; retailer: string; url: string; availability?: string; regularPrice?: number; checked: "retailer" }

const today = () => new Date().toISOString().slice(0, 10);
export const googleSearchModule: VMFactory = (context: VMContext) => {
  if (!googleSearchEnabled()) return {};
  const show = (call: FunctionCall, result: GoogleSearchResult) => {
    if (!visibleResearchEnabled()) return;
    void context.browser.showReadingContent(call.conversationId, `${result.query} - Google Search`, searchPage(result))
      .catch(error => context.logs.warning("browser", `search view failed: ${error instanceof Error ? error.message : String(error)}`));
  };
  const file = join(context.paths.state, "shopping.json");
  const load = async (): Promise<ShoppingSettings> => { try { return JSON.parse(await readFile(file, "utf8")) as ShoppingSettings; } catch { return { sources: {} }; } };
  const save = async (value: ShoppingSettings) => { await writeFile(file, JSON.stringify(value), { mode: 0o600 }); await chmod(file, 0o600); };
  const view = (value: ShoppingSettings) => ({ postcode: value.postcode ?? "", google: { ready: true },
    sources: { bestbuy: { enabled: !!value.sources.bestbuy?.enabled, keySaved: !!value.sources.bestbuy?.key },
      ebay: { enabled: !!value.sources.ebay?.enabled, keySaved: !!(value.sources.ebay?.clientId && value.sources.ebay?.clientSecret) } } });
  const status = new Map<string, string>();

  const timed = (signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]);
  const bestBuy = async (key: string, query: string, signal?: AbortSignal): Promise<RetailerOffer[]> => {
    const terms = query.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(w => w.length > 1).slice(0, 6);
    const url = new URL(`https://api.bestbuy.com/v1/products(${terms.map(t => `search=${encodeURIComponent(t)}`).join("&")})`);
    Object.entries({ apiKey: key, format: "json", pageSize: "10", show: "sku,name,salePrice,regularPrice,url,onlineAvailability" }).forEach(([k, v]) => url.searchParams.set(k, v));
    const response = await fetch(url.href, { credentials: "omit", signal: timed(signal) });
    if (!response.ok) throw new Error(`Best Buy answered ${response.status}`);
    const body = await response.json() as { products?: { name?: string; salePrice?: number; regularPrice?: number; url?: string; onlineAvailability?: boolean }[] };
    return (body.products ?? []).filter(p => p.name && typeof p.salePrice === "number" && p.url).map(p => ({ name: p.name!, price: p.salePrice!, currency: "USD", retailer: "Best Buy", url: p.url!,
      availability: p.onlineAvailability ? "InStock" : "OutOfStock", ...(typeof p.regularPrice === "number" && p.regularPrice > p.salePrice! ? { regularPrice: p.regularPrice } : {}), checked: "retailer" as const }));
  };
  let ebayToken: { value: string; until: number; id: string } | undefined;
  const ebay = async (id: string, secret: string, query: string, postcode: string | undefined, signal?: AbortSignal): Promise<RetailerOffer[]> => {
    if (!ebayToken || ebayToken.id !== id || ebayToken.until < Date.now()) {
      const response = await fetch("https://api.ebay.com/identity/v1/oauth2/token", { method: "POST", credentials: "omit", signal: timed(signal),
        headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
        body: "grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope" });
      if (!response.ok) throw new Error(`eBay sign-in answered ${response.status}`);
      const token = await response.json() as { access_token: string; expires_in: number };
      ebayToken = { value: token.access_token, until: Date.now() + (token.expires_in - 60) * 1000, id };
    }
    const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
    url.searchParams.set("q", query.slice(0, 100)); url.searchParams.set("limit", "10"); url.searchParams.set("filter", "buyingOptions:{FIXED_PRICE}");
    const response = await fetch(url.href, { credentials: "omit", signal: timed(signal), headers: { authorization: `Bearer ${ebayToken.value}`, "x-ebay-c-marketplace-id": "EBAY_US",
      ...(postcode ? { "x-ebay-c-enduserctx": `contextualLocation=country=US,zip=${postcode}` } : {}) } });
    if (!response.ok) throw new Error(`eBay answered ${response.status}`);
    const body = await response.json() as { itemSummaries?: { title?: string; price?: { value?: string; currency?: string }; itemWebUrl?: string; condition?: string }[] };
    return (body.itemSummaries ?? []).filter(i => i.title && i.price?.value && i.itemWebUrl).map(i => ({ name: `${i.title!}${i.condition && i.condition !== "New" ? ` (${i.condition})` : ""}`,
      price: Number(i.price!.value), currency: i.price!.currency ?? "USD", retailer: "eBay", url: i.itemWebUrl!, checked: "retailer" as const }));
  };

  return {
    handlers: {
      "ox.web.googleSearch": async call => {
        const query = String(call.args.query ?? "").trim();
        const result = await groundedSearch(context, query, `Today is ${today()}. Search Google and answer briefly with the key facts, figures and dates, naming official sources where they exist. Question: ${query}`, call.signal);
        show(call, result);
        return result;
      },
      ...(shoppingEnabled() ? { "ox.shop.search": async (call: FunctionCall) => {
        const query = String(call.args.query ?? "").trim(), settings = await load(), errors: { source: string; message: string }[] = [];
        const keyed: Promise<RetailerOffer[]>[] = [];
        const keyedSource = (name: string, work: () => Promise<RetailerOffer[]>) => keyed.push(work().then(offers => { status.set(name, "ready"); return offers; },
          error => { const message = error instanceof Error ? error.message : String(error); status.set(name, message); errors.push({ source: name, message }); return []; }));
        const bb = settings.sources.bestbuy, eb = settings.sources.ebay;
        if (bb?.enabled && bb.key) keyedSource("Best Buy", () => bestBuy(bb.key!, query, call.signal));
        if (eb?.enabled && eb.clientId && eb.clientSecret) keyedSource("eBay", () => ebay(eb.clientId!, eb.clientSecret!, query, settings.postcode, call.signal));
        const google = groundedSearch(context, query, `Today is ${today()}. Search Google for current online offers for: ${query}${settings.postcode ? ` (shopper near US postcode ${settings.postcode})` : ""}. `
          + "List up to 8 specific products for sale now, one per line: product, retailer, current price. Prefer retailer product pages over articles.", call.signal)
          .catch(error => { errors.push({ source: "Google Search", message: error instanceof Error ? error.message : String(error) }); return undefined; });
        const [found, ...lists] = await Promise.all([google, ...keyed]);
        if (found) show(call, found);
        return { query, overview: found?.overview ?? "", candidates: (found?.sources ?? []).map(s => ({ url: s.url, title: s.title, retailer: s.domain, snippet: s.snippet })),
          offers: lists.flat().slice(0, 20), errors };
      } } : {}),
    },
    routes: shoppingEnabled() ? {
      shopping: async request => {
        if (request.method === "GET") return json({ ...view(await load()), status: Object.fromEntries(status) });
        if (request.method !== "PUT") throw new HTTPError(405, "Use GET or PUT");
        const body = await payload<{ postcode?: unknown; sources?: Record<string, Record<string, unknown> | undefined> }>(request), current = await load();
        if (body.postcode !== undefined) {
          if (typeof body.postcode !== "string" || !/^(\d{5})?$/.test(body.postcode.trim())) throw new HTTPError(400, "Postcode must be a 5-digit US ZIP code");
          current.postcode = body.postcode.trim() || undefined;
        }
        const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : undefined;
        const bb = body.sources?.bestbuy, eb = body.sources?.ebay;
        if (bb) current.sources.bestbuy = { enabled: bb.enabled === undefined ? !!current.sources.bestbuy?.enabled : !!bb.enabled, key: bb.key === null ? undefined : text(bb.key) ?? current.sources.bestbuy?.key };
        if (eb) current.sources.ebay = { enabled: eb.enabled === undefined ? !!current.sources.ebay?.enabled : !!eb.enabled,
          clientId: eb.clientId === null ? undefined : text(eb.clientId) ?? current.sources.ebay?.clientId, clientSecret: eb.clientSecret === null ? undefined : text(eb.clientSecret) ?? current.sources.ebay?.clientSecret };
        if (bb) status.delete("Best Buy"); if (eb) { status.delete("eBay"); ebayToken = undefined; }
        await save(current);
        return json({ ...view(current), status: Object.fromEntries(status) });
      },
    } : undefined,
  };
};
