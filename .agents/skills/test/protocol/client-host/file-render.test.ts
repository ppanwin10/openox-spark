import { expect, test } from "bun:test";
import { mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../../../../../apps/linux/src/vm/file-tools";
import { holdDownloads, offlineLaunch } from "../../../../../apps/linux/src/vm/offline-browser";
import { chromium } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0116 (RO-01 to RO-05, OPENOX_RENDER_OFFLINE): the browser that makes a PDF or a picture for ox.fs.convert holds every connection it opens by itself, as the capture browser does. A real Chromium, with listeners on
 * loopback and on this computer's own network address. The browser is reached only through ox.fs.convert, which exists only with OPENOX_FILE_TOOLS (set for RO-04, which goes through the tool). */
const gate = "OPENOX_RENDER_OFFLINE", tools = "OPENOX_FILE_TOOLS";
/** The gate is on or off as asked. */
const withGate = async <T,>(on: boolean, work: () => Promise<T>) => {
  const prior = process.env[gate];
  if (on) process.env[gate] = "1"; else delete process.env[gate];
  try { return await work(); } finally { if (prior === undefined) delete process.env[gate]; else process.env[gate] = prior; }
};
/** A PNG's size, from its header. */
const sizeOf = (png: Uint8Array) => { const view = new DataView(png.buffer, png.byteOffset, png.byteLength); return { width: view.getUint32(16), height: view.getUint32(20) }; };
const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));

/** A listener for connections and one for datagrams on loopback and, when this computer has one, on its own network address (a browser whose context is online sends STUN and TURN over UDP to either; one whose context is offline sends none). */
async function listening() {
  const opened: string[] = [], requests: string[] = [], datagrams: string[] = [];
  const lan = Object.values(networkInterfaces()).flat().find(info => info?.family === "IPv4" && !info.internal)?.address;
  const connection = {
    open(socket: { remoteAddress: string }) { opened.push(String(socket.remoteAddress)); },
    data(socket: { end(): void }, data: Uint8Array) { requests.push(new TextDecoder().decode(data).split("\r\n")[0] ?? ""); socket.end(); },
    close() {}, error() {} };
  const hosts = ["127.0.0.1", ...lan ? [lan] : []];
  const listeners: { stop(force?: boolean): void }[] = [], sockets: { close(): void }[] = [];
  const stop = () => { for (const listener of listeners) listener.stop(true); for (const socket of sockets) socket.close(); };
  try {
    const first = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: connection });
    listeners.push(first);
    if (lan) listeners.push(Bun.listen({ hostname: lan, port: first.port, socket: connection }));
    for (const hostname of hosts) sockets.push(await Bun.udpSocket({ hostname, port: first.port, socket: { data(_socket, data, port, address) { datagrams.push(`${data.byteLength} bytes from ${address}:${port}`); } } }));
    return {
      at: hosts.map(host => `${host}:${first.port}`),
      hits: () => ({ opened: [...opened], requests: [...requests], datagrams: [...datagrams] }),
      reset() { opened.length = 0; requests.length = 0; datagrams.length = 0; },
      stop };
  } catch (error) { stop(); throw error; }
}

/** What a page can ask of the browser by itself, at the listeners' addresses: a preconnected, a prefetched and a prerendered link, a frame, a speculation rule, a ping, a window, a beacon, an event stream and WebRTC servers (TURN
 * over TCP and UDP, and STUN). Measured with the gate off: a prerendered link (two connections and `GET /prerender` twice), a frame, a window, a speculation rule (loopback only) and a TURN server over TCP make the browser connect;
 * the preconnect, the prefetch, the ping, the beacon and the event stream make no connection in this browser, and stay as a guard in case that changes. The script then waits two seconds, which is long enough for the browser to act on
 * all of it, and makes the page taller as its last line: a picture of the taller size says the script ran to the end. */
const probes = (at: string[]) => `<!doctype html><html><body>`
  + at.map(address => `<link rel="preconnect" href="http://${address}"><link rel="prefetch" href="http://${address}/prefetch"><link rel="prerender" href="http://${address}/prerender"><iframe src="http://${address}/frame"></iframe>`).join("")
  + `<script type="speculationrules">${JSON.stringify({ prefetch: [{ source: "list", urls: at.map(address => `http://${address}/speculated`) }], prerender: [{ source: "list", urls: at.map(address => `http://${address}/prerendered`) }] })}</script>`
  + `<p id="out">waiting</p><a id="ping" href="#top" ping="${at.map(address => `http://${address}/ping`).join(" ")}">ping</a>`
  + `<script>const at = ${JSON.stringify(at)}; for (const address of at) { try { window.open("http://" + address + "/window"); } catch {} navigator.sendBeacon("http://" + address + "/beacon", "x"); try { new EventSource("http://" + address + "/events"); } catch {} }`
  + `document.getElementById("ping").click();`
  + `try { const peer = new RTCPeerConnection({ iceServers: at.flatMap(address => [{ urls: "turn:" + address + "?transport=tcp", username: "u", credential: "c" }, { urls: "turn:" + address + "?transport=udp", username: "u", credential: "c" }, { urls: "stun:" + address }]) }); peer.createDataChannel("x"); peer.createOffer().then(offer => peer.setLocalDescription(offer)); } catch {}`
  + `const until = Date.now() + 2000; while (Date.now() < until) {}`
  + `document.getElementById("out").textContent = "probes ran"; document.documentElement.style.height = "2400px";</script></body></html>`;
/** The height the probe page's last line gives the picture (2400 pixels at a device scale of 2). */
const tall = 4800;

test("RO-01 with OPENOX_RENDER_OFFLINE the browser opens no connection by itself, whatever a page asks of it, and its script runs to the end; without the gate the same page reaches the listeners", async () => {
  const world = await listening();
  try {
    // The gate on: nothing reaches a listener on loopback or on the network address, and the page's last line took effect. (No datagram can reach one either way from this browser, whose context is offline: RO-05 is the guard for UDP.)
    const sealed = await withGate(true, () => render(probes(world.at), "png"));
    expect(sizeOf(sealed).height).toBe(tall);
    expect(world.hits()).toEqual({ opened: [], requests: [], datagrams: [] });
    // The gate off, as before: the browser connects, and it asks for the prerendered page (the probe can see the gap, so the line above means something).
    world.reset();
    const open = await withGate(false, () => render(probes(world.at), "png"));
    expect(sizeOf(open).height).toBe(tall);
    expect(world.hits().opened.length).toBeGreaterThan(0);
    expect(world.hits().requests.some(line => line.startsWith("GET /prerender"))).toBe(true);
  } finally { world.stop(); }
}, 120_000);

test("RO-01b a page that moves itself to an address (a refresh, a form, a link, a script, a download link) makes no connection either; without the gate each does", async () => {
  const world = await listening();
  try {
    const there = world.at[0]!;
    const pages: Record<string, string> = {
      refresh: `<meta http-equiv="refresh" content="0;url=http://${there}/refresh"><p>moving</p>`,
      form: `<form id="f" action="http://${there}/form" method="post"><input name="a" value="1"></form><script>setTimeout(() => document.getElementById("f").submit(), 100);</script>`,
      link: `<a id="go" href="http://${there}/link">go</a><script>document.getElementById("go").click();</script>`,
      script: `<script>location.href = "http://${there}/script";</script>`,
      download: `<a id="file" href="http://${there}/file" download="x.txt">file</a><script>document.getElementById("file").click();</script>`,
    };
    for (const [name, html] of Object.entries(pages)) {
      world.reset();
      const sealed = await withGate(true, () => render(`<!doctype html><html><body>${html}</body></html>`, "png"));
      expect([name, ascii(sealed, 1, 4)]).toEqual([name, "PNG"]);
      expect([name, world.hits()]).toEqual([name, { opened: [], requests: [], datagrams: [] }]);
      // The same page without the gate does connect: each probe can see what it is about.
      world.reset();
      await withGate(false, () => render(`<!doctype html><html><body>${html}</body></html>`, "png"));
      expect([name, world.hits().opened.length > 0]).toEqual([name, true]);
    }
  } finally { world.stop(); }
}, 120_000);

/** One render of a page in a process of its own, with the browser's own lines on stderr, the gate on or off as asked: what the process printed and what the browser said. */
async function inChild(html: string, on: boolean) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-render-child-")));
  try {
    await writeFile(join(root, "index.html"), html);
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/render-dns-probe.ts"), join(root, "index.html")],
      { env: { ...process.env, DEBUG: "pw:browser", [gate]: on ? "1" : "" }, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 100_000);
    try {
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { out, err };
    } finally { clearTimeout(timer); }
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("RO-02 with OPENOX_RENDER_OFFLINE the browser looks up no host name: one a page puts in a WebRTC server (localhost, which needs no network to resolve, and names under .local, which a rule that did not name them would send out as multicast DNS) is refused by the browser's own resolver rule; without the gate localhost resolves", async () => {
  const servers = [{ urls: "turn:localhost:3478?transport=tcp" }, { urls: "turn:x.local:3478?transport=tcp" }, { urls: "turns:y.local:5349?transport=tcp" }].map(server => ({ ...server, username: "u", credential: "c" }));
  const page = `<!doctype html><html><body><p id="out">waiting</p><script>const peer = new RTCPeerConnection({ iceServers: ${JSON.stringify(servers)} });`
    + ` peer.createDataChannel("x"); peer.createOffer().then(offer => peer.setLocalDescription(offer)); const until = Date.now() + 1500; while (Date.now() < until) {}`
    + ` document.getElementById("out").textContent = "probe ran"; document.documentElement.style.height = "2400px";</script></body></html>`;
  // With the browser's lines on stderr: without the rule the name resolves and the browser says nothing; with it, the browser says it did not resolve the name (error -105). A name under .local is the case the rule's own wording
  // decides: a token the browser does not know as "not found" leaves it to multicast DNS, which sends the name out in UDP on the local network (and the browser says nothing of it).
  const sealed = await inChild(page, true);
  expect(sealed.out).toContain(`"height":${tall}`);
  for (const name of ["localhost", "x.local", "y.local"]) expect([name, new RegExp(`Failed to resolve address for ${name.replace(".", "\\.")}\\., errorcode: -105`).test(sealed.err)]).toEqual([name, true]);
  const open = await inChild(page, false);
  expect(open.out).toContain(`"height":${tall}`);
  expect(open.err).not.toMatch(/Failed to resolve address for localhost/);
}, 120_000);

test("RO-03 a Markdown-like page, an HTML page, an SVG and a table still convert to valid PDF, PNG and JPG files with the gate on, and the pictures are the size they are with it off", async () => {
  const doc = `<!doctype html><html><body style="font:16px sans-serif"><h1>Q3 notes</h1><ul><li>Revenue <b>25,050</b></li><li>Owner: Priya</li></ul><table border="1"><tr><th>Region</th><th>Revenue</th></tr><tr><td>West</td><td>11850</td></tr></table>`
    + `<script>document.body.append(Object.assign(document.createElement("p"), { textContent: "scripts run" }));</script></body></html>`;
  const svg = `<!doctype html><html><body style="margin:0;background:#fff"><svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect x="10" y="20" width="120" height="80" fill="#1893FF"/><text x="150" y="70">West</text></svg></body></html>`;
  const made = async (on: boolean) => withGate(on, async () => ({
    pdf: await render(doc, "pdf"), png: await render(doc, "png"), jpg: await render(doc, "jpg"), svg: await render(svg, "png", true) }));
  const sealed = await made(true), open = await made(false);
  for (const files of [sealed, open]) {
    expect(ascii(files.pdf, 0, 4)).toBe("%PDF");
    expect(ascii(files.pdf.slice(-32), 0, 32)).toContain("%%EOF");
    expect(ascii(files.png, 1, 4)).toBe("PNG");
    expect([...files.jpg.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(ascii(files.svg, 1, 4)).toBe("PNG");
  }
  expect(sizeOf(sealed.png)).toEqual(sizeOf(open.png));
  expect(sizeOf(sealed.svg)).toEqual(sizeOf(open.svg));
  expect(sizeOf(sealed.svg).width).toBe(600);
}, 120_000);

const deepseekChat = "https://api.deepseek.com/chat/completions";
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

test("RO-04 through the real tool, ox.fs.convert of a page with the probes makes its PDF and reaches nothing", async () => {
  const world = await listening();
  try {
    await fixture(async f => {
      const results: string[] = [];
      let source = "";
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as { role: string; content: unknown }[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(typeof last.content === "string" ? last.content : JSON.stringify(last.content)); return completions("DONE"); }
        return callTool("execute", { purpose: "Convert", source });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      const chat = (await f.json<any>("/api/conversations", "POST", {})).id as number;
      await f.host.profile.writeFile(`conversations/${chat}/probe.html`, probes(world.at));
      source = `const made = await ox.fs.convert({ purpose: "Convert", from: "probe.html", to: "probe.pdf" }); return "R:" + JSON.stringify({ path: made.path, files: made.files.length }) + ":R";`;
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "convert it" });
      const deadline = Date.now() + 120_000;
      while (!results.length || (await f.json<any>(`/api/conversations/${chat}`)).busy) { if (Date.now() > deadline) throw new Error("Timed out waiting for the conversion"); await Bun.sleep(100); }
      expect(results.join("\n")).toContain('"files":1');
      const pdf = new Uint8Array(await (await f.api(`/api/files/content?path=${encodeURIComponent(`conversations/${chat}/probe.pdf`)}`)).arrayBuffer());
      expect(ascii(pdf, 0, 4)).toBe("%PDF");
      expect(world.hits()).toEqual({ opened: [], requests: [], datagrams: [] });
    }, { [tools]: "1", [gate]: "1" }, { browser: false });
  } finally { world.stop(); }
}, 300_000);

test("RO-05 the shared launch options leave a browser no UDP of its own, without the context being offline (which already stops it: a browser whose context is online sends STUN and TURN over UDP, past a dead proxy); with the proxy alone it does, and an offline context with the proxy alone sends none", async () => {
  const world = await listening();
  try {
    // The WebRTC rule is what holds UDP when the context is online: a dead proxy does not (TCP goes to it, UDP does not), and neither does the resolver rule.
    const held = offlineLaunch();
    const variants = { held: { options: held, offline: false }, loose: { options: { proxy: held.proxy, args: [] as string[] }, offline: false }, "offline, proxy only": { options: { proxy: held.proxy, args: [] as string[] }, offline: true } };
    const sent: Record<string, number> = {};
    for (const [name, { options, offline }] of Object.entries(variants)) {
      world.reset();
      const browser = await chromium.launch({ channel: "chromium", headless: true, chromiumSandbox: false, ...options });
      try {
        const tab = await (await browser.newContext({ offline })).newPage();
        await tab.setContent(`<script>(async () => {`
          + ` const peer = new RTCPeerConnection({ iceServers: ${JSON.stringify(world.at.flatMap(address => [{ urls: `stun:${address}` }, { urls: `turn:${address}?transport=udp`, username: "u", credential: "c" }]))} });`
          + ` peer.createDataChannel("x"); await peer.setLocalDescription(await peer.createOffer()); })();</script>`);
        await tab.waitForTimeout(4_000);
      } finally { await browser.close(); }
      sent[name] = world.hits().datagrams.length;
    }
    expect(sent.held).toBe(0);
    // The probe can see UDP: with the proxy alone the same page's browser sends it, unless its context is offline, which is the other thing that holds it for both of the Host's page browsers.
    expect(sent.loose).toBeGreaterThan(0);
    expect(sent["offline, proxy only"]).toBe(0);
  } finally { world.stop(); }
}, 120_000);

test("RO-06 with OPENOX_RENDER_OFFLINE a page cannot make the computer start another program or speak: a script's navigation to a scheme is refused for want of a user gesture (the browser lets one such launch pass without it, and the Host spends that one first), speech is not in the page, a frame or a window, and on macOS the browser runs in its sandbox; without the gate it tries the launch, has speech and runs without the sandbox", async () => {
  // The scheme is one that no program registers, so that nothing can start on any computer, whatever the browser decides. The navigation comes after the page has loaded (one during the load holds the load event for the 30 second limit).
  // `--disable-speech-api` removes speech synthesis and the prefixed recognition; the unprefixed SpeechRecognition stays defined in this Chromium, and what holds it is that a page is never granted the microphone: start() ends in a "not-allowed" error.
  const page = `<!doctype html><html><body><p id="out">waiting</p><script>window.addEventListener("load", () => setTimeout(() => { location.href = "ox-test-scheme:probe"; }, 100));`
    + ` const frame = document.createElement("iframe"); document.body.append(frame); const popup = window.open("about:blank");`
    + ` const speech = [window, frame.contentWindow, popup].filter(one => one && (typeof one.speechSynthesis !== "undefined" || typeof one.webkitSpeechRecognition !== "undefined")).length;`
    + ` let refused = typeof SpeechRecognition !== "function";`
    + ` const place = () => { document.getElementById("out").textContent = "speech in " + speech + ", listening " + (refused ? "refused" : "open"); document.documentElement.style.height = (2400 - speech * 400 - (refused ? 0 : 200)) + "px"; };`
    + ` if (!refused) { const recognition = new SpeechRecognition(); recognition.onerror = event => { refused = event.error === "not-allowed"; place(); }; try { recognition.start(); } catch { refused = true; } }`
    + ` const until = Date.now() + 1500; while (Date.now() < until) {}`
    + ` place();</script></body></html>`;
  const sealed = await inChild(page, true);
  // The page's last line made the picture the tall size: the script ran to the end, found no speech engine in the page, the frame or the window, and its attempt to listen was refused.
  expect(sealed.out).toContain(`"height":${tall}`);
  expect(sealed.err).toMatch(/Not allowed to launch 'ox-test-scheme:probe' because a user gesture is required/);
  expect(sealed.err).not.toMatch(/Failed to launch 'ox-test-scheme:probe'/);
  if (process.platform === "darwin") expect(sealed.err).not.toContain("--no-sandbox");
  // Each probe can see what it is about: without the gate the browser tries the launch (nothing registers the scheme, so nothing starts), the speech engine is there, and the browser runs without its sandbox.
  const open = await inChild(page, false);
  expect(Number(/"height":(\d+)/.exec(open.out)?.[1])).toBeLessThan(tall);
  expect(open.err).toMatch(/Failed to launch 'ox-test-scheme:probe' because the scheme does not have a registered handler/);
  expect(open.err).toContain("--no-sandbox");
}, 120_000);

/** The size of the biggest file the browser's downloads put in its temporary folder while `work` ran (the folder is removed when the browser closes, so it is watched while the browser runs). The folder is made under a temp directory
 * of this test's own (TMPDIR is read when a browser starts), so that another process's download, or a folder left behind by a killed one, is not counted. */
async function largestDownload(work: () => Promise<unknown>) {
  const own = await mkdtemp(join(tmpdir(), "ox-dl-"));
  const prior = process.env.TMPDIR;
  process.env.TMPDIR = own;
  let most = 0;
  const look = async () => {
    for (const name of await readdir(own).catch(() => [] as string[])) {
      if (!name.startsWith("playwright-artifacts-")) continue;
      for (const file of await readdir(join(own, name)).catch(() => [] as string[])) {
        const info = await stat(join(own, name, file)).catch(() => undefined);
        if (info?.isFile()) most = Math.max(most, info.size);
      }
    }
  };
  const timer = setInterval(() => void look(), 40);
  try { await work(); } finally {
    clearInterval(timer);
    if (prior === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prior;
    await rm(own, { recursive: true, force: true });
  }
  return most;
}

test("RO-07 with OPENOX_RENDER_OFFLINE a page that downloads a file (here a 24 MB one it makes itself) leaves nothing on disk; without the gate the browser keeps it until it closes", async () => {
  const page = `<!doctype html><html><body><a id="file" download="big.bin">file</a><script>const blob = new Blob([new Uint8Array(24 * 1024 * 1024)]); const link = document.getElementById("file"); link.href = URL.createObjectURL(blob); link.click();</script></body></html>`;
  const sealed = await largestDownload(() => withGate(true, () => render(page, "png")));
  expect(sealed).toBeLessThan(20 * 1024 * 1024);
  // The probe can see a download: the same page without the gate leaves the whole file in the browser's folder while it runs.
  const open = await largestDownload(() => withGate(false, () => render(page, "png")));
  expect(open).toBeGreaterThanOrEqual(24 * 1024 * 1024);
}, 120_000);

/** The hidden temp files this browser makes in the person's Downloads folder. A page's download is written there by the browser itself, under a name it picks, before the download is refused or cancelled; neither accepting nor
 * refusing downloads, Playwright's downloadsPath, the profile's download folder nor another HOME moves it in this Chromium (each tried), and a browser closed while it is written leaves the file behind. */
const downloadsFolder = join(homedir(), "Downloads");
const tempFiles = async () => (await readdir(downloadsFolder).catch(() => [] as string[])).filter(name => name.startsWith(".com.google.chrome.for.testing."));
/** A page that makes a 200 MB blob and opens twelve windows, each of which downloads it. */
const fanOut = `<!doctype html><html><body><p>downloads</p><script>`
  + `const url = URL.createObjectURL(new Blob([new Uint8Array(200 * 1024 * 1024)]));`
  + ` for (let i = 0; i < 12; i++) setTimeout(() => { const w = window.open("about:blank"); if (!w) return; w.document.write('<a id="a" download="x.bin" href="' + url + '">x</a><script>document.getElementById("a").click()<\\/script>'); w.document.close(); }, i * 60);`
  + `</script></body></html>`;

test.skipIf(process.platform !== "darwin")("RO-08 with OPENOX_RENDER_OFFLINE a page whose windows start many big downloads (twelve of 200 MB) leaves nothing in the person's Downloads folder, and the browser closes at once instead of after thirty seconds", async () => {
  const before = new Set(await tempFiles());
  const started = Date.now();
  let left: string[] = [];
  try {
    await withGate(true, () => render(fanOut, "png"));
  } finally {
    // Whatever the browser left is removed, so that a failure here does not fill the folder.
    left = (await tempFiles()).filter(name => !before.has(name));
    for (const name of left) await rm(join(downloadsFolder, name), { force: true });
  }
  expect(left).toEqual([]);
  expect(Date.now() - started).toBeLessThan(15_000);
}, 120_000);

test("RO-09 holdDownloads cancels every download of every window as it begins (a window opened later too); settle() closes the windows, waits for the cancels, and gives up after its limit", async () => {
  // The contract of the helper, with a stand-in for the browser's context: the real browser's behaviour is RO-08's, which a part of the helper alone can satisfy, so each part is pinned here.
  type Handler = (value: any) => void;
  const fakePage = () => { const handlers: Record<string, Handler> = {}; return { handlers, closed: false, on(event: string, handler: Handler) { handlers[event] = handler; }, async close() { this.closed = true; } }; };
  const first = fakePage(), pages = [first];
  let heard = 0;
  let opened: Handler = () => {};
  const context = { pages: () => pages.filter(page => !page.closed), on: (_event: string, handler: Handler) => { opened = handler; } };
  const held = holdDownloads(context as never, () => { heard += 1; });
  const cancelled: string[] = [];
  const download = (name: string) => ({ async cancel() { await Bun.sleep(80); cancelled.push(name); } });
  first.handlers.download!(download("first"));
  const later = fakePage();
  pages.push(later); opened(later); later.handlers.download!(download("later"));
  const started = Date.now();
  await held.settle();
  // Both were cancelled (and settle waited for the 80 ms each took), both were heard of as they began, and both windows are closed.
  expect(cancelled.sort()).toEqual(["first", "later"]);
  expect(heard).toBe(2);
  expect(Date.now() - started).toBeGreaterThanOrEqual(70);
  expect(pages.map(page => page.closed)).toEqual([true, true]);
  // A cancel that never ends holds the browser's closing for the limit and no longer.
  const stuck = fakePage();
  pages.push(stuck); opened(stuck); stuck.handlers.download!({ cancel: () => new Promise(() => {}) });
  const limited = Date.now();
  await held.settle(200);
  expect(Date.now() - limited).toBeGreaterThanOrEqual(150);
  expect(Date.now() - limited).toBeLessThan(2_000);
}, 30_000);
