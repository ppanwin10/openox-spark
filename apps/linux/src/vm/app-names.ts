import { basename } from "node:path";

const found = new Map<string, string>();
/** What an app on this Mac is called, by its bundle identifier: as its file is named, where the agent hasn't used it since the Host started. Undefined where it can't be found. */
export async function appName(bundle: string) {
  if (process.platform !== "darwin" || !/^[A-Za-z0-9._-]{1,200}$/.test(bundle)) return undefined;
  if (!found.has(bundle)) {
    const search = Bun.spawn(["/usr/bin/mdfind", `kMDItemCFBundleIdentifier == "${bundle}"`], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 2_000 });
    const paths = (await new Response(search.stdout).text().catch(() => "")).split("\n").filter(path => path.endsWith(".app"));
    // A copy elsewhere, such as an old build, may have another name.
    const path = paths.find(path => /^(?:\/System)?\/Applications\//.test(path)) ?? paths[0];
    if (path) found.set(bundle, basename(path, ".app"));
  }
  return found.get(bundle);
}
