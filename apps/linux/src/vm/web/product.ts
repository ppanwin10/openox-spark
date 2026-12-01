/** The product and price a page publishes for search engines (schema.org Product/Offer in JSON-LD, else Open Graph product tags). */
export interface PageProduct { name?: string; brand?: string; price: number; currency?: string; availability?: string; highPrice?: number; offers?: number; url?: string; image?: string }

const types = (node: Record<string, unknown>) => ([] as unknown[]).concat(node["@type"] ?? []).map(String);
// A price string's last "." or "," followed by 1–2 digits is its decimal point; other separators group thousands. "1,299" (3 digits after one comma) is ambiguous and isn't guessed.
const amount = (value: string) => {
  const digits = value.replace(/[^0-9.,]/g, "");
  if (!digits) return NaN;
  const decimal = /[.,](\d{1,2})$/.exec(digits);
  if (decimal) return Number(`${digits.slice(0, decimal.index).replace(/[.,]/g, "")}.${decimal[1]}`);
  const groups = digits.split(/[.,]/);
  if (groups.length === 1) return Number(digits);
  return groups.length > 2 && groups.slice(1).every(group => group.length === 3) && new Set(digits.replace(/\d/g, "")).size === 1 ? Number(groups.join("")) : NaN;
};
const number = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" ? amount(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
};
const entities: Record<string, string> = { amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: " " };
const decode = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => code[0] === "#"
  ? ((point: number) => point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match)(parseInt(code.slice(code[1] === "x" || code[1] === "X" ? 2 : 1), code[1] === "x" || code[1] === "X" ? 16 : 10))
  : entities[code.toLowerCase()] ?? match);
const text = (value: unknown): string | undefined => typeof value === "string" ? decode(value.trim()).slice(0, 200) || undefined
  : value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string" ? text((value as { name: string }).name) : undefined;

function* nodes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 6 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) { for (const item of value) yield* nodes(item, depth + 1); return; }
  const node = value as Record<string, unknown>;
  yield node;
  // A list page's items aren't this page's product, so only the page's own entities are followed.
  for (const key of ["@graph", "mainEntity"]) if (key in node) yield* nodes(node[key], depth + 1);
}

function offerOf(node: Record<string, unknown>): Omit<PageProduct, "name" | "brand" | "url"> & { url?: string } | undefined {
  const list = ([] as unknown[]).concat(node.offers ?? []).filter((o): o is Record<string, unknown> => !!o && typeof o === "object");
  for (const offer of list) {
    const aggregate = types(offer).includes("AggregateOffer");
    const spec = ([] as unknown[]).concat(offer.priceSpecification ?? [])[0] as Record<string, unknown> | undefined;
    const price = number(aggregate ? offer.lowPrice ?? offer.price : offer.price ?? spec?.price);
    if (price === undefined) continue;
    const currency = text(offer.priceCurrency ?? spec?.priceCurrency), availability = text(offer.availability)?.replace(/^https?:\/\/schema\.org\//i, "");
    const high = aggregate ? number(offer.highPrice) : undefined, count = aggregate ? number(offer.offerCount) : undefined;
    const url = text(offer.url);
    return { price, ...(url ? { url } : {}), ...(currency ? { currency } : {}), ...(availability ? { availability } : {}), ...(high && high > price ? { highPrice: high } : {}), ...(count ? { offers: count } : {}) };
  }
}

// schema.org image: a URL, a list of them, or an ImageObject.
const imageOf = (value: unknown): string | undefined => typeof value === "string" ? value.trim() || undefined
  : Array.isArray(value) ? value.map(imageOf).find(Boolean) : value && typeof value === "object" ? imageOf((value as { url?: unknown; contentUrl?: unknown }).url ?? (value as { contentUrl?: unknown }).contentUrl) : undefined;
const absolute = (value: string | undefined, base: string) => { try { const url = value ? new URL(value, base) : undefined; return url && /^https?:$/.test(url.protocol) ? url.href : undefined; } catch { return undefined; } };

/** Products a page publishes: one for a product page, several (each with its own link) for a store's listing page. */
export function pageProducts(html: string, base: string): PageProduct[] {
  const found: PageProduct[] = [], seen = new Set<string>();
  for (const match of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(match[1]!.trim()); } catch { continue; }
    for (const node of nodes(data)) {
      if (!types(node).some(t => t === "Product" || t === "ProductGroup")) continue;
      const variants = types(node).includes("ProductGroup") ? ([] as unknown[]).concat(node.hasVariant ?? []).filter((v): v is Record<string, unknown> => !!v && typeof v === "object") : [];
      const offer = offerOf(node) ?? variants.map(offerOf).find(Boolean);
      if (!offer) continue;
      const name = text(node.name), brand = text(node.brand), url = absolute(offer.url ?? text(node.url), base), key = `${name}|${offer.price}|${url}`;
      const image = absolute(imageOf(node.image) ?? variants.map(variant => imageOf(variant.image)).find(Boolean), base);
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ ...(name ? { name } : {}), ...(brand ? { brand } : {}), ...offer, ...(url ? { url } : {}), ...(image ? { image } : {}) });
      if (found.length >= 12) return found;
    }
  }
  const meta = (property: string) => new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`, "i").exec(html);
  const shown = meta("og:image(?::secure_url)?") ?? meta("twitter:image"), declared = shown ? absolute(decode((shown[1] ?? shown[2])!), base) : undefined;
  // A product page's preview photo stands in when its product data names no image.
  if (found.length) return found.length === 1 && !found[0]!.image && declared ? [{ ...found[0]!, image: declared }] : found;
  const amount = meta("(?:product|og):price:amount"), price = number(amount?.[1] ?? amount?.[2]);
  if (price === undefined) return [];
  const currency = meta("(?:product|og):price:currency"), title = meta("og:title");
  return [{ ...(title ? { name: decode((title[1] ?? title[2])!).slice(0, 200) } : {}), price, ...(currency ? { currency: currency[1] ?? currency[2] } : {}), ...(declared ? { image: declared } : {}) }];
}

const line = (product: PageProduct) => `${product.name ? `${product.name}: ` : ""}${product.price}${product.highPrice ? `–${product.highPrice}` : ""} ${product.currency ?? ""}`.trimEnd()
  + `${product.availability ? `, ${product.availability}` : ""}`;
/** Lines the agent (and source checks) read alongside the page text. */
// The product photo goes in as a Markdown image named after the product, so cards citing this page can show it.
const photo = (product: PageProduct) => product.image && /^https?:/.test(product.image) && product.name ? `![${product.name.replace(/[[\]]/g, "")}](${product.image}) ` : "";
export const productLines = (products: PageProduct[]) => products.length === 1 ? `${photo(products[0]!)}[Price published on this page] ${line(products[0]!)}\n\n`
  : `[Products and prices published on this page]\n${products.map(p => `- ${photo(p)}${line(p)}${p.url ? ` (${p.url})` : ""}`).join("\n")}\n\n`;
