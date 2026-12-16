// Decision 0082: builds This iPhone's core (the Host for JavaScriptCore, minified) and the web workspace, for the iPhone app's resources.
// Usage: bun apps/linux/phone/build.ts [output folder, default apps/linux/phone/dist]; the iPhone app's build passes its own (scripts/bundle-phone-core.sh).
import * as esbuild from "esbuild";
import { builtinModules } from "node:module";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { webAssets } from "../src/server";

const here = import.meta.dir, core = join(here, "core"), out = process.argv[2] ?? join(here, "dist");
const shim: Record<string, string> = {
  "fs": "node/fs.ts", "fs/promises": "node/fs-promises.ts", "path": "node/path.ts", "path/posix": "node/path.ts", "os": "node/os.ts", "crypto": "node/crypto.ts", "zlib": "node/zlib.ts",
  "url": "node/url.ts", "util": "node/util.ts", "buffer": "node/buffer.ts", "process": "node/process.ts", "assert": "node/assert.ts", "assert/strict": "node/assert.ts",
  "dns": "node/dns.ts", "dns/promises": "node/dns.ts",
};
const stub: Record<string, string> = { "playwright": "stubs/playwright.ts", "playwright-core": "stubs/playwright.ts", "sharp": "stubs/sharp.ts", "@homebridge/ciao": "stubs/ciao.ts", "bun:sqlite": "bun-sqlite.ts" };
// Node's network, process and worker modules are refused at runtime; only these may be. A new one fails the build, so it's looked at.
const allowedUnavailable = new Set(["dgram", "module", "net", "tls", "worker_threads", "http", "child_process"]);
const builtins = new Set(builtinModules), unavailable = new Set<string>();
await rm(out, { recursive: true, force: true });
await esbuild.build({
  entryPoints: [join(core, "entry.ts")], bundle: true, outfile: join(out, "phone-core.js"), format: "iife", platform: "browser", target: "es2022",
  conditions: ["browser", "import", "default"], mainFields: ["browser", "module", "main"], minify: true, legalComments: "none", logLevel: "warning",
  define: { "import.meta.dir": JSON.stringify("/ox/app/linux/src"), "import.meta.url": JSON.stringify("file:///ox/app/linux/src/index.ts"), "global": "globalThis" },
  plugins: [{ name: "phone", setup(build) {
    build.onResolve({ filter: /.*/ }, args => {
      if (/\/vm\/browser\/manager(\.ts)?$/.test(args.path) && !args.importer.includes("/phone/")) return { path: join(core, "stubs/browser-manager.ts") };
      const name = args.path.startsWith("node:") ? args.path.slice(5) : args.path;
      if (args.path === "buffer" || args.path === "events") return undefined;
      if (stub[name]) return { path: join(core, stub[name]!) };
      if (args.path.startsWith("node:") || (builtins.has(name) && !args.path.startsWith("."))) {
        if (shim[name]) return { path: join(core, shim[name]!) };
        unavailable.add(name);
        return { path: join(core, "node/unavailable.ts") };
      }
      return undefined;
    });
  } }],
});
const unexpected = [...unavailable].filter(name => !allowedUnavailable.has(name));
if (unexpected.length) throw new Error(`The phone core reaches Node modules it can't have: ${unexpected.join(", ")}`);
const assets = await webAssets(undefined, undefined, process.env.OX_PHONE_RECOVERY === "YES"), types: Record<string, string> = {};
for (const [path, asset] of assets) {
  const file = path === "/" ? "/index.html" : path;
  types[file] = asset.type;
  await mkdir(dirname(join(out, "web", file)), { recursive: true });
  await writeFile(join(out, "web", file), new Uint8Array(await asset.body.arrayBuffer()));
}
await writeFile(join(out, "web", "types.json"), JSON.stringify(types));
if (process.env.OX_PHONE_MODEL_CHOICE === "YES") {
  const { builtinModels } = await import("@earendil-works/pi-ai/providers/all");
  const { getSupportedThinkingLevels } = await import("@earendil-works/pi-ai");
  const catalog = builtinModels();
  const models = Object.fromEntries(["anthropic", "openai", "google", "openrouter", "deepseek"].map(provider =>
    [provider, catalog.getModels(provider).map(model => ({ id: model.id, name: model.name, levels: getSupportedThinkingLevels(model) }))]));
  await writeFile(join(out, "phone-models.json"), JSON.stringify(models));
}
const size = (await Bun.file(join(out, "phone-core.js")).arrayBuffer()).byteLength;
console.log(`phone core ${(size / 1048576).toFixed(2)} MB and ${Object.keys(types).length} web files in ${out}; refused at runtime: ${[...unavailable].sort().join(", ")}`);
