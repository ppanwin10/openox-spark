/** A reply as one line of plain words: no formatting signs, links by their names, cards and tables by what they are about. */
export function plainReply(text: string) {
  const literal: string[] = [];
  const cards = (json: string) => { try { return (JSON.parse(json) as { items: { t: string }[] }).items.map(item => item.t).join(", "); } catch { return ""; } };
  const named = (json: string, pick: (data: { g?: string; items?: { t: string }[] }) => string) => { try { return pick(JSON.parse(json)); } catch { return ""; } };
  return text.replace(/```ox-cards\n([^\n]*)\n```/g, (_, json: string) => cards(json))
    .replace(/```ox-table\n([^\n]*)\n```/g, (_, json: string) => named(json, data => data.g ?? ""))
    .replace(/```ox-choices\n([^\n]*)\n```/g, (_, json: string) => { try { const options = JSON.parse(json) as unknown; return Array.isArray(options) ? options.filter(option => typeof option === "string").join(" / ") : ""; } catch { return ""; } })
    .replace(/```ox-timeline\n([^\n]*)\n```/g, (_, json: string) => named(json, data => (data.items ?? []).map(item => item.t).join(", "))).replace(/\\([\\`*_{}[\]()#+\-.!|~>"'])/g, (_, char: string) => `\u0000${literal.push(char) - 1}\u0000`)
    .replace(/```[^\n]*\n?/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)(_{1,2})([^_\n]+)\2(?=\W|$)/g, "$1$3")
    .replace(/^[ \t]{0,3}>+[ \t]*/gm, "").replace(/^[ \t]*[-*+][ \t]+/gm, "")
    .replace(/\u0000(\d+)\u0000/g, (_, index: string) => literal[Number(index)]!).replace(/[`*~#|]+/g, "").replace(/\s+/g, " ").trim();
}
