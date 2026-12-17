import { expect } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export async function checkDownloadBurst(run: (body: string) => Promise<void>) {
  const folder = join(homedir(), "Downloads");
  const temporary = async () => (await readdir(folder, { withFileTypes: true }))
    .filter(file => file.isFile() && file.name.startsWith(".com.google.chrome.for.testing.")).map(file => file.name);
  const before = new Set(await temporary());
  const marker = crypto.randomUUID();
  const body = `<p>downloads</p><script>const url = URL.createObjectURL(new Blob(["${marker}", new Uint8Array(200 * 1024 * 1024 - ${marker.length})]));`
    + ` for (let i = 0; i < 12; i++) setTimeout(() => { const w = window.open("about:blank"); if (!w) return; w.document.write('<a id="a" download="x.bin" href="' + url + '">x</a><script>document.getElementById("a").click()<\\/script>'); w.document.close(); }, i * 60);</script>`;
  const started = Date.now();
  let left: string[] = [];
  try {
    await run(body);
  } finally {
    left = (await temporary()).filter(name => !before.has(name));
    for (const name of left) {
      const path = join(folder, name);
      const prefix = await Bun.file(path).slice(0, marker.length).text().catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (prefix === marker) await rm(path, { force: true });
    }
  }
  expect(left).toEqual([]);
  expect(Date.now() - started).toBeLessThan(15_000);
}
