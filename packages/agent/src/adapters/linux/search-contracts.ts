// Google search and shopping (OPENOX_GOOGLE_SEARCH, OPENOX_SHOPPING): Gemini's Google Search tool on the Host's own Gemini access, plus the owner's retailer keys.
const purpose = { type: "string", minLength: 1, maxLength: 80, description: "Short (<10 words) description shown to the user as the step label." };
const query = { type: "string", minLength: 1, maxLength: 400 };
const source = { type: "object", additionalProperties: false, required: ["title", "url", "domain", "snippet"],
  properties: { title: { type: "string" }, url: { type: "string" }, domain: { type: "string" }, snippet: { type: ["string", "null"] } } };

export const searchContracts = {
  "ox.web.googleSearch": {
    description: "Search Google through Gemini's Google Search tool: `await ox.web.googleSearch({ purpose, query })`. Returns Gemini's short overview, the queries Google ran and the source pages (resolved addresses, with the overview passage each supports). "
      + "The overview is a lead, not evidence: read the sources with ox.web.fetch before stating current facts or prices.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "query"], properties: { purpose, query } },
    outputSchema: { type: "object", additionalProperties: false, required: ["query", "overview", "searchQueries", "sources", "suggestions"],
      properties: { query: { type: "string" }, overview: { type: "string" }, searchQueries: { type: "array", items: { type: "string" } }, sources: { type: "array", items: source }, suggestions: { type: "string" } } },
  },
  "ox.shop.search": {
    description: "Find current offers for a product: `await ox.shop.search({ purpose, query })`. Use this first whenever the user wants to buy something, or asks for deals or prices of products; one call usually answers it. Put the shopper's details in query (size, colour, budget, brand). "
      + "Google Search finds candidate product pages; the owner's retailer sources (Best Buy, eBay) add their own listings. The direct tool then checks each candidate page for the price the page publishes, "
      + "returning offers checked on the page or by the retailer, and candidates it couldn't check. Quote only checked prices; open a candidate in the Browser to confirm size or stock when it matters.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "query"], properties: { purpose, query } },
    outputSchema: { type: "object" },
  },
};
