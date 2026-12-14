import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../../../../../apps/linux/src/vm/file-tools";
import { offlineLaunch } from "../../../../../apps/linux/src/vm/offline-browser";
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

/** A listener for connections and one for datagrams on loopback and, when this computer has one, on its own network address (a WebRTC server there is asked over UDP and TCP; the browser does not send to loopback over UDP). */
async function listening() {
  const opened: string[] = [], requests: string[] = [], datagrams: string[] = [];
  const lan = Object.values(networkInterfaces()).flat().find(info => info?.family === "IPv4" && !info.internal)?.address;
  const connection = {
    open(socket: { remoteAddress: string }) { opened.push(String(socket.remoteAddress)); },
    data(socket: { end(): void }, data: Uint8Array) { requests.push(new TextDecoder().decode(data).split("\r\n")[0] ?? ""); socket.end(); },
    close() {}, error() {} };
  const first = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: connection });
  const hosts = ["127.0.0.1", ...lan ? [lan] : []];
  const listeners = [first, ...lan ? [Bun.listen({ hostname: lan, port: first.port, socket: connection })] : []];
  const sockets = await Promise.all(hosts.map(hostname => Bun.udpSocket({ hostname, port: first.port, socket: { data(_socket, data, port, address) { datagrams.push(`${data.byteLength} bytes from ${address}:${port}`); } } })));
  return {
    at: hosts.map(host => `${host}:${first.port}`),
    hits: () => ({ opened: [...opened], requests: [...requests], datagrams: [...datagrams] }),
    reset() { opened.length = 0; requests.length = 0; datagrams.length = 0; },
    stop() { for (const listener of listeners) listener.stop(true); for (const socket of sockets) socket.close(); } };
}

/** Everything a page can make the browser do by itself, at the listeners' addresses: a preconnected, a prefetched and a prerendered link, a frame, a speculation rule, a ping, a window, a beacon, an event stream and WebRTC
 * servers (TURN over TCP and UDP, and STUN). The script then waits two seconds, which is long enough for the browser to act on all of it, and makes the page taller as its last line: a picture of the taller size says the script ran to the end. */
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
    // The gate on: nothing reaches a listener on loopback or on the network address, over TCP or UDP, and the page's last line took effect.
    const sealed = await withGate(true, () => render(probes(world.at), "png"));
    expect(sizeOf(sealed).height).toBe(tall);
    expect(world.hits()).toEqual({ opened: [], requests: [], datagrams: [] });
    // The gate off, as before: the browser connects (the probe can see the gap, so the line above means something).
    world.reset();
    const open = await withGate(false, () => render(probes(world.at), "png"));
    expect(sizeOf(open).height).toBe(tall);
    expect(world.hits().opened.length).toBeGreaterThan(0);
  } finally { world.stop(); }
}, 120_000);

test("RO-02 with OPENOX_RENDER_OFFLINE the browser looks up no host name: one a page puts in a WebRTC server (here localhost, which needs no network to resolve) is refused by the browser's own resolver rule; without the gate it resolves", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-render-dns-")));
  try {
    await writeFile(join(root, "index.html"), `<!doctype html><html><body><p id="out">waiting</p><script>const peer = new RTCPeerConnection({ iceServers: [{ urls: "turn:localhost:3478?transport=tcp", username: "u", credential: "c" }] });`
      + ` peer.createDataChannel("x"); peer.createOffer().then(offer => peer.setLocalDescription(offer)); const until = Date.now() + 1500; while (Date.now() < until) {}`
      + ` document.getElementById("out").textContent = "probe ran"; document.documentElement.style.height = "2400px";</script></body></html>`);
    // In a process of its own with the browser's lines on stderr: without the rule the name resolves and the browser says nothing; with it, the browser says it did not resolve the name (error -105).
    const probe = async (on: boolean) => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/render-dns-probe.ts"), join(root, "index.html")],
        { env: { ...process.env, DEBUG: "pw:browser", [gate]: on ? "1" : "" }, stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { out, err };
    };
    const sealed = await probe(true);
    expect(sealed.out).toContain(`"height":${tall}`);
    expect(sealed.err).toMatch(/Failed to resolve address for localhost\., errorcode: -105/);
    const open = await probe(false);
    expect(open.out).toContain(`"height":${tall}`);
    expect(open.err).not.toMatch(/Failed to resolve address for localhost/);
  } finally { await rm(root, { recursive: true, force: true }); }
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

test("RO-05 the shared launch options leave a browser no UDP of its own, without the context being offline (which already stops it: a browser whose context is online sends STUN and TURN over UDP, past a dead proxy); with the proxy alone it does", async () => {
  const world = await listening();
  try {
    // The WebRTC rule is what holds UDP when the context is online: a dead proxy does not (TCP goes to it, UDP does not), and neither does the resolver rule.
    const held = offlineLaunch();
    const variants = { held, loose: { proxy: held.proxy, args: [] as string[] } };
    const sent: Record<string, number> = {};
    for (const [name, options] of Object.entries(variants)) {
      world.reset();
      const browser = await chromium.launch({ channel: "chromium", headless: true, chromiumSandbox: false, ...options });
      try {
        const tab = await (await browser.newContext()).newPage();
        await tab.setContent(`<script>(async () => {`
          + ` const peer = new RTCPeerConnection({ iceServers: ${JSON.stringify(world.at.flatMap(address => [{ urls: `stun:${address}` }, { urls: `turn:${address}?transport=udp`, username: "u", credential: "c" }]))} });`
          + ` peer.createDataChannel("x"); await peer.setLocalDescription(await peer.createOffer()); })();</script>`);
        await tab.waitForTimeout(4_000);
      } finally { await browser.close(); }
      sent[name] = world.hits().datagrams.length;
    }
    expect(sent.held).toBe(0);
    // The probe can see UDP: with the proxy alone the same page's browser sends it.
    expect(sent.loose).toBeGreaterThan(0);
  } finally { world.stop(); }
}, 120_000);
