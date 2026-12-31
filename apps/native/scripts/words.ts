/** Decision 0313: the native windows say what the page says. Writes the page's own words from apps/linux/web/i18n.ts to Shared/WorkspacePageWords.swift: the ones the
 * native sources name (`ui["save"]`), and every sentence of the Host that the page has other words for. With --check it only says whether they are the same. */
import { join } from "node:path";
const root = join(import.meta.dir, "../../.."), folder = join(root, "apps/native/Shared"), file = join(folder, "WorkspacePageWords.swift");
type Words = Record<string, string>;
const quoted = (text: string) => JSON.stringify(text).replaceAll("\\u", "\\\\u");

/** The names between the brackets of every `ui[…]`. */
function named(source: string, known: Words) {
  const names = new Set<string>();
  for (const { index } of source.matchAll(/\b(?:ui|words)\[/g)) {
    let at = source.indexOf("[", index) + 1;
    for (let depth = 1; depth && at < source.length; at++) {
      if (source[at] === "[") depth++;
      else if (source[at] === "]") depth--;
      else if (source[at] === '"') {
        const end = source.indexOf('"', at + 1), name = source.slice(at + 1, end);
        // What comes before a colon is a value's own name.
        if (/^\w+$/.test(name) && name in known && source[end + 1] !== ":") names.add(name);
        at = end;
      }
    }
  }
  return names;
}

export async function words() {
  const text = await Bun.file(join(root, "apps/linux/web/i18n.ts")).text();
  const table = (name: string): Words => {
    const body = new RegExp(`(?:^|\\n)const ${name}\\b[^\\n]*= (\\{[\\s\\S]*?\\n\\})[ ;]`).exec(text)?.[1];
    if (!body) throw new Error(`The page's words have moved: ${name}`);
    return new Function(`return ${body}`)();
  };
  const en = table("en"), zh = table("zh"), host = table("hostZh"), names = new Set<string>();
  for await (const name of new Bun.Glob("*.swift").scan(folder)) if (name !== "WorkspacePageWords.swift") for (const key of named(await Bun.file(join(folder, name)).text(), en)) names.add(key);
  const pages = await Bun.file(join(root, "apps/linux/web/onboarding.ts")).text(), list = /export const releases: Release\[\] = (\[[\s\S]*?\n\]);/.exec(pages)?.[1];
  if (!list) throw new Error("The page's release notes have moved");
  const notes = new Function(`return ${list}`)() as { id: string; items: Record<string, string[]> }[];
  return `// Written by apps/native/scripts/words.ts from the page's words (apps/linux/web/i18n.ts).
extension WorkspaceStrings {
    nonisolated static let pageWords: [String: [String]] = [
${[...names].sort().map(name => `        ${quoted(name)}: [${quoted(en[name]!)}, ${quoted(zh[name]!)}],`).join("\n")}
    ]
    nonisolated static let hostWords: [String: String] = [
${Object.entries(host).map(([key, value]) => `        ${quoted(key)}: ${quoted(value)},`).join("\n")}
    ]
    /// What came with each version (apps/linux/web/onboarding.ts).
    nonisolated static let releases: [(day: String, en: [String], zh: [String])] = [
${notes.map(note => `        (${quoted(note.id)}, [${note.items.en!.map(quoted).join(", ")}], [${note.items["zh-Hans"]!.map(quoted).join(", ")}]),`).join("\n")}
    ]
}
`;
}
if (import.meta.main) {
  const next = await words();
  if (process.argv.includes("--check")) { if (await Bun.file(file).text() !== next) { console.error("Run bun apps/native/scripts/words.ts"); process.exit(1); } }
  else await Bun.write(file, next);
}
