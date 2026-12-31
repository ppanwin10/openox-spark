/** Decision 0313: the native windows draw the page's own icons. Writes their paths from apps/linux/web/dom.ts to Shared/WorkspaceGlyphs.swift; with --check it only says whether they are the same. */
import { join } from "node:path";
const root = join(import.meta.dir, "../../.."), file = join(root, "apps/native/Shared/WorkspaceGlyphs.swift");
export async function glyphs() {
  const source = await Bun.file(join(root, "apps/linux/web/dom.ts")).text(), table = /const paths: Record<string, string> = \{([\s\S]*?)\n\};/.exec(source)?.[1];
  if (!table) throw new Error("The icons of the page have moved.");
  const names = [...table.matchAll(/^ {2}(\w+): "([^"]+)",$/gm)].map(([, name, path]) => `        "${name}": "${path}",`);
  return `// Written by apps/native/scripts/glyphs.ts from the page's icons (apps/linux/web/dom.ts).
extension Glyph {
    static let paths: [String: String] = [
${names.join("\n")}
    ]
}
`;
}
if (import.meta.main) {
  const text = await glyphs();
  if (process.argv.includes("--check")) { if (await Bun.file(file).text() !== text) { console.error("Run bun apps/native/scripts/glyphs.ts"); process.exit(1); } }
  else await Bun.write(file, text);
}
