/** The product and price a page publishes for search engines (schema.org Product/Offer in JSON-LD, else Open Graph product tags). */
export interface PageProduct { name?: string; brand?: string; price: number; currency?: string; availability?: string; highPrice?: number; offers?: number }

const types = (node: Record<string, unknown>) => ([] as unknown[]).concat(node["@type"] ?? []).map(String);
const number = (value: unknown) => {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.replace(/[^0-9.]/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
};
const text = (value: unknown): string | undefined => typeof value === "string" ? value.trim().slice(0, 200) || undefined
  : value && typeof value === "object" && typeof (value as { name?: unknown }).name === "string" ? text((value as { name: string }).name) : undefined;

function* nodes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 6 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) { for (const item of value) yield* nodes(item, depth + 1); return; }
  const node = value as Record<string, unknown>;
  yield node;
  // A list page's items aren't this page's product, so only the page's own entities are followed.
  for (const key of ["@graph", "mainEntity"]) if (key in node) yield* nodes(node[key], depth + 1);
}

function offerOf(node: Record<string, unknown>): Omit<PageProduct, "name" | "brand"> | undefined {
  const list = ([] as unknown[]).concat(node.offers ?? []).filter((o): o is Record<string, unknown> => !!o && typeof o === "object");
  for (const offer of list) {
    const aggregate = types(offer).includes("AggregateOffer");
    const spec = ([] as unknown[]).concat(offer.priceSpecification ?? [])[0] as Record<string, unknown> | undefined;
    const price = number(aggregate ? offer.lowPrice ?? offer.price : offer.price ?? spec?.price);
    if (price === undefined) continue;
    const currency = text(offer.priceCurrency ?? spec?.priceCurrency), availability = text(offer.availability)?.replace(/^https?:\/\/schema\.org\//i, "");
    const high = aggregate ? number(offer.highPrice) : undefined, count = aggregate ? number(offer.offerCount) : undefined;
    return { price, ...(currency ? { currency } : {}), ...(availability ? { availability } : {}), ...(high && high > price ? { highPrice: high } : {}), ...(count ? { offers: count } : {}) };
  }
}

export function pageProduct(html: string): PageProduct | undefined {
  for (const match of html.matchAll(/<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(match[1]!.trim()); } catch { continue; }
    for (const node of nodes(data)) {
      if (!types(node).some(t => t === "Product" || t === "ProductGroup")) continue;
      const variants = types(node).includes("ProductGroup") ? ([] as unknown[]).concat(node.hasVariant ?? []).filter((v): v is Record<string, unknown> => !!v && typeof v === "object") : [];
      const offer = offerOf(node) ?? variants.map(offerOf).find(Boolean);
      if (!offer) continue;
      const name = text(node.name), brand = text(node.brand);
      return { ...(name ? { name } : {}), ...(brand ? { brand } : {}), ...offer };
    }
  }
  const meta = (property: string) => new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`, "i").exec(html);
  const amount = meta("(?:product|og):price:amount"), price = number(amount?.[1] ?? amount?.[2]);
  if (price === undefined) return;
  const currency = meta("(?:product|og):price:currency"), title = meta("og:title");
  return { ...(title ? { name: (title[1] ?? title[2])!.slice(0, 200) } : {}), price, ...(currency ? { currency: currency[1] ?? currency[2] } : {}) };
}

/** One line the agent (and source checks) can read alongside the page text. */
export const productLine = (product: PageProduct) => `[Price published on this page] ${product.name ? `${product.name}: ` : ""}${product.price}${product.highPrice ? `–${product.highPrice}` : ""} ${product.currency ?? ""}`.trimEnd()
  + `${product.availability ? `, ${product.availability}` : ""}\n\n`;
