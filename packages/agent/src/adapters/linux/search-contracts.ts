// Search engines and shopping (OPENOX_SEARCH_ENGINES, OPENOX_SHOPPING): the chat model's own provider search, or a search key the owner added; plus the owner's retailer keys.
const purpose = { type: "string", minLength: 1, maxLength: 80, description: "Short (<10 words) description shown to the user as the step label." };
const query = { type: "string", minLength: 1, maxLength: 400 };
const source = { type: "object", additionalProperties: false, required: ["title", "url", "domain", "snippet"],
  properties: { title: { type: "string" }, url: { type: "string" }, domain: { type: "string" }, snippet: { type: ["string", "null"] } } };

export const searchContracts = {
  "ox.web.engineSearch": {
    description: "Search the web with this Host's search engine (the chat model's own provider search, or a search key the owner added): `await ox.web.engineSearch({ purpose, query })`. "
      + "Returns the engine's name, its short overview (empty for engines without one), the queries it ran and the source pages with snippets. The overview is a lead, not evidence: read the sources with ox.web.fetch before stating current facts or prices.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "query"], properties: { purpose, query } },
    outputSchema: { type: "object", additionalProperties: false, required: ["query", "engine", "overview", "searchQueries", "sources", "suggestions"],
      properties: { query: { type: "string" }, engine: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"] }, overview: { type: "string" },
        searchQueries: { type: "array", items: { type: "string" } }, sources: { type: "array", items: source }, suggestions: { type: "string" } } },
  },
  "ox.shop.search": {
    description: "Find current offers for a product: `await ox.shop.search({ purpose, query })`. Use this first whenever the user wants to buy something, or asks for deals or prices of products; one call usually answers it. Put the shopper's details in query (size, colour, budget, brand). "
      + "The search engine finds candidate product pages; the owner's retailer sources (Best Buy, eBay) add their own listings. The direct tool then checks each candidate page for the price the page publishes, "
      + "returning offers checked on the page or by the retailer, and candidates it couldn't check. Quote only checked prices; open a candidate in the Browser to confirm size or stock when it matters.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "query"], properties: { purpose, query } },
    outputSchema: { type: "object" },
  },
};
