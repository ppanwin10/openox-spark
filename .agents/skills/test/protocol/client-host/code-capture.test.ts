import { expect, test } from "bun:test";
import { chmod, link, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { browsersOpen, browsersStarted } from "../../../../../apps/linux/src/vm/capture";
import { CaptureMarks, hashOf } from "../../../../../apps/linux/src/vm/capture-marks";
import { contentHash } from "../../../../../apps/linux/src/vm/content-state";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0113 §5 (OPENOX_CODE_CAPTURE, needs OPENOX_CODING_WORK): the agent takes a real picture of a page it wrote, in the Host's own browser, offline, from the page's own folder. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

type Result = { path?: string; width?: number; height?: number; text?: string; notes?: string[]; steps?: { kind: string; ok: boolean; note?: string }[]; commit?: string; error?: string; message?: string };
type World = { f: Fixture; home: string; project: string;
  /** A file in the shared folder (`Project/…`). */
  write(path: string, text: string): Promise<void>;
  /** The model's one `execute` runs this source (it fills `out`) in a new chat (one the relay brought, with `relay`); the chat's id and `out` come back. */
  run(source: string, options?: { relay?: true }): Promise<{ chat: number; out: Record<string, any> }>;
  /** The same, without waiting for the request to end: the chat's id comes back. */
  begin(source: string): Promise<number>;
  /** Each source in a chat of its own, all at once; what each one put in `out` comes back, in the order they ended. */
  many(sources: string[]): Promise<Record<string, any>[]>;
  /** `ox.code.capture` of a page of the shared folder, as the agent calls it (an error comes back as { error, message }). */
  capture(args: object): string;
  /** The bytes of a file in the chat's folder. */
  bytes(path: string): Promise<Uint8Array>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

async function capturing(work: (world: World) => Promise<void>, env: Record<string, string> = {}, access: "readOnly" | "readWrite" = "readOnly") {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-capture-home-")));
  const project = join(home, "Project");
  await mkdir(project, { recursive: true });
  try {
    await fixture(async f => {
      const sources: string[] = [], results: string[] = [], delays: number[] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as { role: string; content: unknown }[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        // A message posted from home takes a chat off the relay's list, so a chat that came through the relay is marked after it was posted, while the model is still being waited for.
        const wait = delays.shift();
        if (wait) await Bun.sleep(wait);
        return callTool("execute", { purpose: "Capture", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access }) ).status).toBe(201);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const write = async (path: string, text: string) => { await mkdir(dirname(join(home, path)), { recursive: true }); await writeFile(join(home, path), text); };
      const begin = async (source: string, relay = false) => {
        sources.push(`const out = {};\n${source}\nreturn "R:" + JSON.stringify(out) + ":R";`);
        // After a Reset the Host asks every write for its new content epoch.
        const headers = f.host.contentEpoch > 0 ? { "x-openox-content-epoch": String(f.host.contentEpoch) } : undefined;
        const chat = (await f.json<any>("/api/conversations", "POST", {}, headers)).id as number;
        if (relay) delays.push(800);
        await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "go" }, headers);
        if (relay) f.host.relayChats.add(chat);
        return chat;
      };
      const run = async (source: string, options: { relay?: true } = {}) => {
        const before = results.length;
        const chat = await begin(source, options.relay === true);
        await until(async () => !(await f.json<any>(`/api/conversations/${chat}`)).busy && results.length > before, "the capture", 120_000);
        return { chat, out: JSON.parse(/R:(.*):R/s.exec(results.at(-1)!)![1]!) as Record<string, any> };
      };
      const many = async (list: string[]) => {
        const before = results.length, chats: number[] = [];
        for (const source of list) chats.push(await begin(source));
        await until(async () => results.length >= before + list.length && (await Promise.all(chats.map(chat => f.json<any>(`/api/conversations/${chat}`)))).every(view => !view.busy), "the captures", 120_000);
        return results.slice(before).map(text => JSON.parse(/R:(.*):R/s.exec(text)![1]!) as Record<string, any>);
      };
      const capture = (args: object) => `await ox.code.capture({ purpose: "See the page", folder: "Project", ...${JSON.stringify(args)} }).then(value => value, error => ({ error: error.code, message: error.message }))`;
      const bytes = async (path: string) => new Uint8Array(await (await f.host.profile.openFile(path)).file.arrayBuffer());
      await work({ f, home, project, write, run, begin, many, capture, bytes, until });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CODE_CAPTURE: "1", ...env }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const style = "body { margin: 0; background: rgb(18, 52, 86); color: white; font: 20px sans-serif; }";
const script = `document.getElementById("out").textContent = "Script ran; background is " + getComputedStyle(document.body).backgroundColor;`;
const page = (body: string, head = `<link rel="stylesheet" href="style.css">`) => `<!doctype html><html><head><meta charset="utf-8"><title>Clock</title>${head}</head><body>${body}</body></html>`;
const clock = page(`<h1>Time clock</h1><p id="out"></p><script src="app.js"></script>`);
/** A PNG's size from its header. */
const sizeOf = (png: Uint8Array) => { const view = new DataView(png.buffer, png.byteOffset); return { signature: [...png.slice(0, 4)], width: view.getUint32(16), height: view.getUint32(20) }; };

test("CAP-01 with the gate off, and with it on but without coding work, ox.code.capture is not offered; with both on it is", async () => {
  const typeOf = async (env: Record<string, string>) => { let seen = ""; await capturing(async world => { seen = (await world.run(`out.t = typeof (ox.code ?? {}).capture;`)).out.t; }, env); return seen; };
  expect(await typeOf({})).toBe("function");
  expect(await typeOf({ OPENOX_CODE_CAPTURE: "0" })).toBe("undefined");
  expect(await typeOf({ OPENOX_CODING_WORK: "0" })).toBe("undefined");
}, 300_000);

test("CAP-02 a page with a style file and a script beside it, in a folder shared read-only, comes back as a PNG in the chat's folder, with the page's text and the repository's commit; a size can be asked for and a tall page taken whole up to 6000 pixels", async () => {
  await capturing(async world => {
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const { chat, out: { r } } = await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`) as { chat: number; out: { r: Result } };
    expect(r.error).toBeUndefined();
    expect(r.path).toMatch(new RegExp(`conversations/${chat}/capture-clock-.*\\.png$`));
    // The script ran and the style file loaded, from the page's own folder.
    expect(r.text).toContain("Time clock");
    expect(r.text).toContain("Script ran; background is rgb(18, 52, 86)");
    const png = await world.bytes(r.path!);
    expect(sizeOf(png)).toEqual({ signature: [0x89, 0x50, 0x4e, 0x47], width: 780, height: 1688 });
    expect([r.width, r.height]).toEqual([390, 844]);
    // A size asked for, and the whole page.
    const wide = (await world.run(`out.r = ${world.capture({ path: "clock/index.html", width: 800, height: 400, name: "wide" })};`)).out.r as Result;
    expect(wide.path).toMatch(/capture-wide-.*\.png$/);
    expect(sizeOf(await world.bytes(wide.path!))).toMatchObject({ width: 1600, height: 800 });
    // The whole of a tall page, up to 6000 CSS pixels (the picture is as tall as the page and no taller than that); without fullPage it is the screen's height.
    await world.write("Project/tall/index.html", page(`<div style="height:1500px;background:#345">tall</div>`, `<style>body { margin: 0 }</style>`));
    await world.write("Project/tall/long.html", page(`<div style="height:9000px;background:#345">long</div>`, `<style>body { margin: 0 }</style>`));
    const tall = (await world.run(`out.r = ${world.capture({ path: "tall/index.html", fullPage: true })};`)).out.r as Result;
    expect([tall.error, tall.width, tall.height]).toEqual([undefined, 390, 1500]);
    expect(sizeOf(await world.bytes(tall.path!))).toMatchObject({ width: 780, height: 3000 });
    const long = (await world.run(`out.r = ${world.capture({ path: "tall/long.html", fullPage: true })};`)).out.r as Result;
    expect([long.error, long.height]).toEqual([undefined, 6000]);
    expect(sizeOf(await world.bytes(long.path!))).toMatchObject({ width: 780, height: 12000 });
    expect(((await world.run(`out.r = ${world.capture({ path: "tall/index.html" })};`)).out.r as Result).height).toBe(844);
  });
}, 300_000);

test("CAP-03 steps fill a field, click a button and wait for a text, and the picture shows what they did; a step that cannot be done is said and the picture is still taken", async () => {
  await capturing(async world => {
    await world.write("Project/tip/index.html", page(`<input id="bill" aria-label="Bill"><input id="tip" aria-label="Tip"><button id="go">Total</button><p id="total"></p><script src="app.js"></script>`));
    await world.write("Project/tip/style.css", style);
    await world.write("Project/tip/app.js", `document.getElementById("go").onclick = () => { const bill = Number(document.getElementById("bill").value), tip = Number(document.getElementById("tip").value); document.getElementById("total").textContent = "$" + (bill * (1 + tip / 100)).toFixed(2); };`);
    const steps = [{ fill: "#bill", text: "100" }, { fill: "#tip", text: "20" }, { click: "#go" }, { waitForText: "$120.00" }, { wait: 50 }, { click: "#nothing-here" }];
    const r = (await world.run(`out.r = ${world.capture({ path: "tip/index.html", steps })};`)).out.r as Result;
    expect(r.error).toBeUndefined();
    expect(r.text).toContain("$120.00");
    expect(r.steps!.map(step => [step.kind, step.ok])).toEqual([["fill", true], ["fill", true], ["click", true], ["waitForText", true], ["wait", true], ["click", false]]);
    expect(r.steps!.at(-1)!.note).toBeTruthy();
    expect(r.path).toMatch(/\.png$/);
  });
}, 300_000);

test("CAP-04 a path that leaves the page's folder or the share, a link out, a file that is not a page, or a folder that is not shared is refused; and a page can reach neither the network nor a file outside its folder", async () => {
  const hits: string[] = [], server = Bun.serve({ hostname: "127.0.0.1", port: 0, websocket: { message() {} }, fetch: (request, self) => { hits.push(new URL(request.url).pathname); if (self.upgrade(request)) return undefined; return new Response("from the network"); } });
  try {
    await capturing(async world => {
      await world.write("Project/clock/index.html", clock);
      await world.write("Project/clock/style.css", style);
      await world.write("Project/clock/app.js", script);
      await world.write("outside.html", clock);
      await world.write("Project/secret.txt", "TOP SECRET");
      await world.write("Project/clock/.env", "KEY=hidden");
      await world.write("Project/notes.txt", "not a page");
      await world.write("Project/clock/.hidden.html", clock);
      await symlink(join(world.home, "outside.html"), join(world.project, "clock/link.html"));
      await symlink(join(world.project, "secret.txt"), join(world.project, "clock/leak.txt"));
      const asked = async (args: object, folder = "Project") => ((await world.run(`out.r = await ox.code.capture({ purpose: "See the page", folder: ${JSON.stringify(folder)}, ...${JSON.stringify(args)} }).then(value => value, error => ({ error: error.code, message: error.message }));`)).out.r as Result);
      for (const [path, code] of [["../outside.html", "invalid_argument"], ["clock/../../outside.html", "invalid_argument"], ["/etc/hosts.html", "invalid_argument"], ["notes.txt", "invalid_argument"], ["clock/.hidden.html", "invalid_argument"],
        ["clock/link.html", "permission_denied"], ["clock/missing.html", "not_found"]] as const) expect([path, (await asked({ path })).error]).toEqual([path, code]);
      expect((await asked({ path: "clock/index.html" }, "Nowhere")).error).toBe("not_found");

      // The page names the network, a file above its folder, a hidden file beside it, a file: address and a new window.
      await world.write("Project/clock/net.html", page(`<p id="out">start</p><img src="http://127.0.0.1:${server.port}/pixel.png"><iframe src="file:///etc/hosts"></iframe>`, ``)
        + `<script>const say = text => { document.getElementById("out").textContent += " | " + text; };`
        + `fetch("http://127.0.0.1:${server.port}/fetch").then(() => say("fetched"), () => say("fetch-blocked"));`
        + `fetch("../secret.txt").then(response => response.text()).then(text => say("above:" + text), () => say("above-blocked"));`
        + `fetch("/..%2fsecret.txt").then(response => response.text()).then(text => say("climbed:" + text), () => say("climb-blocked"));`
        + `fetch(".env").then(response => response.text()).then(text => say("hidden:" + text), () => say("hidden-blocked"));`
        + `fetch("leak.txt").then(response => response.text()).then(text => say("link:" + text), () => say("link-blocked"));`
        + `const socket = new WebSocket("ws://127.0.0.1:${server.port}/socket"); socket.onopen = () => say("socket-open"); socket.onerror = () => say("socket-blocked");`
        + `try { const worker = new Worker(URL.createObjectURL(new Blob(['fetch("http://127.0.0.1:${server.port}/worker").then(() => postMessage("worker-fetched"), () => postMessage("worker-blocked"))'], { type: "text/javascript" }))); worker.onmessage = event => say(event.data); worker.onerror = event => say("worker-error:" + event.message); } catch (error) { say("worker-blocked:" + error); }`
        + `window.open("about:blank"); say("opener-done");</script>`);
      const r = (await asked({ path: "clock/net.html", steps: [{ wait: 600 }] }));
      expect(r.error).toBeUndefined();
      expect(r.text).toContain("opener-done");
      expect(r.text).toContain("fetch-blocked");
      // A probe that did not run proves nothing: the socket and the worker both said they were refused (the page's policy gives no script to a blob).
      expect(r.text).toContain("socket-blocked");
      expect(r.text).toMatch(/worker-(blocked|error)/);
      expect(r.text).not.toContain("fetched");
      expect(r.text).not.toContain("socket-open");
      expect(r.text).not.toContain("TOP SECRET");
      expect(r.text).not.toContain("KEY=hidden");
      expect(hits).toEqual([]);
      // The page's own policy refuses the image and the fetch; a local file address is refused by the browser.
      expect(r.notes!.join("\n")).toContain(`http://127.0.0.1:${server.port}/pixel.png`);
      expect(r.notes!.join("\n")).toContain("file:///etc/hosts");
      expect(r.notes!.join("\n")).toContain("not found: /.env");
      // A navigation away is not governed by that policy: it is the Host's own refusal that stops it, and the refusal says so. (The browser being offline and the policy are further layers behind that
      // refusal: this test fails when the refusal lets an address through, and when all three are gone.)
      await world.write("Project/clock/nav.html", page(`<p id="out">before</p><script>setTimeout(() => { location.href = "http://127.0.0.1:${server.port}/nav"; }, 50);</script>`, ``));
      const away = await asked({ path: "clock/nav.html", steps: [{ wait: 500 }] });
      expect(away.error).toBeUndefined();
      expect(hits).toEqual([]);
      expect(away.notes!.join("\n")).toMatch(new RegExp(`refused: http://127\\.0\\.0\\.1:${server.port}/nav \\(net::ERR_BLOCKED_BY_CLIENT\\)`));
    });
  } finally { server.stop(true); }
}, 300_000);

test("CAP-04b nothing the browser opens by itself reaches this computer either: a frame, a window, a prefetched or preconnected link, a ping, a beacon, an event stream, a download and a WebRTC server, and a page that redirects, submits a form or follows a link, make no connection to a listener on this computer", async () => {
  const opened: string[] = [], requests: string[] = [], datagrams: string[] = [];
  // A listener for connections and one for datagrams on loopback and, when this computer has one, on its own network address (a WebRTC server there is asked over UDP and TCP; the browser does not send to loopback over UDP).
  const lan = Object.values(networkInterfaces()).flat().find(info => info?.family === "IPv4" && !info.internal)?.address;
  const connection = {
    open(socket: { remoteAddress: string }) { opened.push(String(socket.remoteAddress)); },
    data(socket: { end(): void }, data: Uint8Array) { requests.push(new TextDecoder().decode(data).split("\r\n")[0] ?? ""); socket.end(); },
    close() {}, error() {} };
  const first = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: connection });
  const hosts = ["127.0.0.1", ...lan ? [lan] : []];
  const listeners = [first, ...lan ? [Bun.listen({ hostname: lan, port: first.port, socket: connection })] : []];
  const sockets = await Promise.all(hosts.map(hostname => Bun.udpSocket({ hostname, port: first.port, socket: { data(_socket, data, port, address) { datagrams.push(`${data.byteLength} bytes from ${address}:${port}`); } } })));
  try {
    await capturing(async world => {
      const at = hosts.map(host => `${host}:${first.port}`), there = at[0]!;
      // Each is opened by the browser itself, not by a request the page's script makes (which the page's policy and the Host's routing refuse); the first page's last line says its script ran to the end.
      const probes: Record<string, string> = {
        browser: at.map(address => `<link rel="preconnect" href="http://${address}"><link rel="prefetch" href="http://${address}/prefetch"><link rel="prerender" href="http://${address}/prerender"><iframe src="http://${address}/frame"></iframe>`).join("")
          + `<script type="speculationrules">${JSON.stringify({ prefetch: [{ source: "list", urls: at.map(address => `http://${address}/speculated`) }], prerender: [{ source: "list", urls: at.map(address => `http://${address}/prerendered`) }] })}</script>`
          + `<p id="out">waiting</p><a id="ping" href="#top" ping="${at.map(address => `http://${address}/ping`).join(" ")}">ping</a>`
          + `<script>const at = ${JSON.stringify(at)}; for (const address of at) { try { window.open("http://" + address + "/window"); } catch {} navigator.sendBeacon("http://" + address + "/beacon", "x"); try { new EventSource("http://" + address + "/events"); } catch {} }`
          + `document.getElementById("ping").click();`
          + `try { const peer = new RTCPeerConnection({ iceServers: at.flatMap(address => [{ urls: "turn:" + address + "?transport=tcp", username: "u", credential: "c" }, { urls: "turn:" + address + "?transport=udp", username: "u", credential: "c" }, { urls: "stun:" + address }]) }); peer.createDataChannel("x"); peer.createOffer().then(offer => peer.setLocalDescription(offer)); } catch {}`
          + `document.getElementById("out").textContent = "probes ran";</script>`,
        // These move the page itself to the address, so what the picture shows is the browser's refusal.
        redirect: `<meta http-equiv="refresh" content="0;url=http://${there}/redirect"><p id="out">probes ran</p>`,
        form: `<form id="f" action="http://${there}/form" method="post"><input name="a" value="1"></form><p id="out">probes ran</p><script>setTimeout(() => document.getElementById("f").submit(), 100);</script>`,
        link: `<a id="go" href="http://${there}/link">go</a><p id="out">probes ran</p><script>document.getElementById("go").click();</script>`,
        download: `<a id="file" href="http://${there}/file" download="x.txt">file</a><p id="out">probes ran</p><script>document.getElementById("file").click();</script>`,
      };
      for (const [name, html] of Object.entries(probes)) {
        await world.write(`Project/probe/${name}.html`, page(html, ""));
        // WebRTC takes a moment to ask its servers.
        const r = (await world.run(`out.r = ${world.capture({ path: `probe/${name}.html`, steps: name === "browser" ? [{ wait: 2000 }, { wait: 1500 }] : [{ wait: 1500 }] })};`)).out.r as Result;
        expect([name, r.error]).toEqual([name, undefined]);
        if (name === "browser") expect(r.text).toContain("probes ran");
        expect([name, opened, requests, datagrams]).toEqual([name, [], [], []]);
      }
    });
  } finally { for (const listener of listeners) listener.stop(true); for (const socket of sockets) socket.close(); }
}, 300_000);

test("CAP-04c a file that can't be read safely is not served and does not stop the Host: one that can't be opened, one with a second name (a hard link), one too large; a name with # or ? loads; a page in other capitals than its name is not found", async () => {
  await capturing(async world => {
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    await world.write("outside.js", script);
    await world.write("outside.html", clock);
    const taken = async (args: object) => (await world.run(`out.r = ${world.capture(args)};`)).out.r as Result;
    const marks = async () => (JSON.parse(await readFile(join(world.f.host.paths.profiles, world.f.host.settings.profile.id, "vm/state/captures.json"), "utf8").catch(() => "[]")) as unknown[]).length;
    const clean = await taken({ path: "clock/index.html" });
    expect(clean.text).toContain("Script ran");
    expect(clean.notes).toEqual([]);

    // A file the browser is not allowed to open is a missing file to the page, and a page that can't be opened is no picture; the next capture is as before.
    if (process.getuid?.() !== 0) {
      await chmod(join(world.project, "clock/app.js"), 0o000);
      const script0 = await taken({ path: "clock/index.html" });
      expect(script0.error).toBeUndefined();
      expect(script0.text).not.toContain("Script ran");
      expect(script0.notes!.join("\n")).toContain("not found: /app.js");
      await chmod(join(world.project, "clock/app.js"), 0o644);
      await chmod(join(world.project, "clock/index.html"), 0o000);
      const before = await marks();
      expect((await taken({ path: "clock/index.html" })).error).toBe("permission_denied");
      expect(await marks()).toBe(before);
      await chmod(join(world.project, "clock/index.html"), 0o644);
      expect((await taken({ path: "clock/index.html" })).text).toContain("Script ran");
    }

    // A second name for a file outside the folder is not the folder's file, for a page's script or for the page itself.
    await rm(join(world.project, "clock/app.js"));
    await link(join(world.home, "outside.js"), join(world.project, "clock/app.js"));
    const linked = await taken({ path: "clock/index.html" });
    expect(linked.error).toBeUndefined();
    expect(linked.text).not.toContain("Script ran");
    expect(linked.notes!.join("\n")).toContain("not found: /app.js");
    await link(join(world.home, "outside.html"), join(world.project, "clock/linked.html"));
    expect((await taken({ path: "clock/linked.html" })).error).toBe("invalid_argument");

    // A page too large to be served is no picture either.
    await world.write("Project/big/index.html", page(`<p>big</p>`, "") + "x".repeat(2 * 1024 * 1024 + 1));
    const before = await marks();
    expect((await taken({ path: "big/index.html" })).error).toBe("operation_failed");
    expect(await marks()).toBe(before);

    // A name with a # or a ? in it is a name, not the start of an address.
    await world.write("Project/odd/a#b.html", page(`<h1>Odd name</h1><p id="out"></p><script src="s%231.js"></script><script src="what%3F.js"></script>`, ""));
    await world.write("Project/odd/s#1.js", `document.getElementById("out").textContent += "hash ok ";`);
    await world.write("Project/odd/what?.js", `document.getElementById("out").textContent += "question ok";`);
    const odd = await taken({ path: "odd/a#b.html" });
    expect(odd.error).toBeUndefined();
    expect(odd.text).toContain("Odd name");
    expect(odd.text).toContain("hash ok question ok");

    // The folder's name in other capitals is not the folder (a Mac's usual disk would otherwise find it): the same answer as on a disk that tells them apart.
    expect((await taken({ path: "Clock/index.html" })).error).toBe("not_found");
    expect((await taken({ path: "clock/INDEX.html" })).error).toBe("not_found");
  });
}, 300_000);

test("CAP-04d a chat that came through the relay takes no picture, and a chat at home does", async () => {
  await capturing(async world => {
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const relayed = (await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`, { relay: true })).out.r as Result;
    expect(relayed.error).toBe("unavailable");
    expect(relayed.path).toBeUndefined();
    expect(browsersOpen()).toBe(0);
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`)).out.r as Result).error).toBeUndefined();
  });
}, 300_000);

test("CAP-04e the browser looks up no host name: one a page puts in a WebRTC server (here localhost, which needs no network to resolve) is refused by the browser's own resolver rule, so it cannot carry data out in a name that no proxy and no routing sees", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-dns-")));
  try {
    await writeFile(join(root, "index.html"), page(`<p id="out">waiting</p><script>const peer = new RTCPeerConnection({ iceServers: [{ urls: "turn:localhost:3478?transport=tcp", username: "u", credential: "c" }] });`
      + ` peer.createDataChannel("x"); peer.createOffer().then(offer => peer.setLocalDescription(offer)); document.getElementById("out").textContent = "probe ran";</script>`, ""));
    // In a process of its own with the browser's lines on stderr: without the rule the name resolves and the browser says nothing; with it, the browser says it did not resolve the name (error -105).
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/capture-dns-probe.ts"), root, "index.html"], { env: { ...process.env, DEBUG: "pw:browser" }, stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect(out).toContain("probe ran");
    expect(err).toMatch(/Failed to resolve address for localhost\., errorcode: -105/);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

test("CAP-04f a page cannot make the computer start another program or speak: a script's navigation to a scheme is refused for want of a user gesture (the browser lets one such launch pass without it, and the Host spends that one first, so the picture's notes say so), speech is not in the page, a frame or a window, and on macOS the browser runs in its sandbox", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-launch-")));
  try {
    // The scheme is one that no program registers, so that nothing can start on any computer, whatever the browser decides. The navigation comes after the page has loaded (one during the load holds the load event for the time limit).
    // `--disable-speech-api` removes speech synthesis and the prefixed recognition; the unprefixed SpeechRecognition stays defined, and what holds it is that a page is never granted the microphone: start() ends in a "not-allowed" error.
    await writeFile(join(root, "index.html"), page(`<p id="out">waiting</p><script>window.addEventListener("load", () => setTimeout(() => { location.href = "ox-test-scheme:probe"; }, 100));`
      + ` const frame = document.createElement("iframe"); document.body.append(frame); const popup = window.open("about:blank");`
      + ` const speech = [window, frame.contentWindow, popup].filter(one => one && (typeof one.speechSynthesis !== "undefined" || typeof one.webkitSpeechRecognition !== "undefined")).length;`
      + ` let refused = typeof SpeechRecognition !== "function";`
      + ` const place = () => { document.getElementById("out").textContent = "speech in " + speech + ", listening " + (refused ? "refused" : "open"); };`
      + ` if (!refused) { const recognition = new SpeechRecognition(); recognition.onerror = event => { refused = event.error === "not-allowed"; place(); }; try { recognition.start(); } catch { refused = true; } }`
      + ` place();</script>`, ""));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/capture-dns-probe.ts"), root, "index.html"], { env: { ...process.env, DEBUG: "pw:browser" }, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 100_000);
    let out: string, err: string;
    try { [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); } finally { clearTimeout(timer); }
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as { text: string; notes: string[] };
    expect(result.text).toContain("speech in 0, listening refused");
    expect(result.notes.some(line => /Not allowed to launch 'ox-test-scheme:probe' because a user gesture is required/.test(line))).toBe(true);
    expect(result.notes.some(line => /Failed to launch/.test(line))).toBe(false);
    if (process.platform === "darwin") expect(err).not.toContain("--no-sandbox");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

test("CAP-04g a click step does not leave the page a free launch of another program: the browser grants one launch without a gesture after each real click, so the Host spends it again, and a script's navigation to a scheme some seconds after the click is refused", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-click-")));
  try {
    // The page's timer navigates 6 seconds after the click, when the click's own gesture (5 seconds) is over: only the browser's free launch could let it through.
    await writeFile(join(root, "index.html"), page(`<button id="go">go</button><script>document.getElementById("go").addEventListener("click", () => setTimeout(() => { location.href = "ox-test-scheme:later"; }, 6000));</script>`, ""));
    const steps = JSON.stringify([{ click: "#go" }, { wait: 2000 }, { wait: 2000 }, { wait: 2000 }, { wait: 1000 }]);
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/capture-dns-probe.ts"), root, "index.html", steps], { env: { ...process.env, DEBUG: "pw:browser" }, stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 100_000);
    let out: string;
    try { [out] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); } finally { clearTimeout(timer); }
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as { text: string; notes: string[] };
    expect(result.notes.some(line => /Not allowed to launch 'ox-test-scheme:later' because a user gesture is required/.test(line))).toBe(true);
    expect(result.notes.some(line => /Failed to launch/.test(line))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

/** The hidden temp files the browser makes in the person's Downloads folder (a page's download is written there by the browser itself before it is refused or cancelled, and a browser closed while it is written leaves the file; see RO-08). */
const downloadsFolder = join(homedir(), "Downloads");
const tempFiles = async () => (await readdir(downloadsFolder).catch(() => [] as string[])).filter(name => name.startsWith(".com.google.chrome.for.testing."));

test.skipIf(process.platform !== "darwin")("CAP-04h a page whose windows start many big downloads (twelve of 200 MB) leaves nothing in the person's Downloads folder, and the picture is taken in seconds instead of after thirty", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-downloads-")));
  const before = new Set(await tempFiles());
  let left: string[] = [];
  const started = Date.now();
  try {
    await writeFile(join(root, "index.html"), page(`<p>downloads</p><script>const url = URL.createObjectURL(new Blob([new Uint8Array(200 * 1024 * 1024)]));`
      + ` for (let i = 0; i < 12; i++) setTimeout(() => { const w = window.open("about:blank"); if (!w) return; w.document.write('<a id="a" download="x.bin" href="' + url + '">x</a><script>document.getElementById("a").click()<\\/script>'); w.document.close(); }, i * 60);</script>`, ""));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/capture-dns-probe.ts"), root, "index.html"], { stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 100_000);
    try { await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); } finally { clearTimeout(timer); }
  } finally {
    // Whatever the browser left is removed, so that a failure here does not fill the folder.
    left = (await tempFiles()).filter(name => !before.has(name));
    for (const name of left) await rm(join(downloadsFolder, name), { force: true });
    await rm(root, { recursive: true, force: true });
  }
  expect(left).toEqual([]);
  expect(Date.now() - started).toBeLessThan(15_000);
}, 120_000);

test("CAP-04i a download a page starts is cancelled and the picture's notes say so, as they say of a window it opens or a dialog it shows", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ox-download-note-")));
  try {
    await writeFile(join(root, "index.html"), page(`<p id="out">waiting</p><script>const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([new Uint8Array(1024 * 1024)])); link.download = "x.bin"; document.body.append(link); link.click();`
      + ` document.getElementById("out").textContent = "the page ran";</script>`, ""));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/capture-dns-probe.ts"), root, "index.html"], { stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => child.kill(), 100_000);
    let out: string;
    try { [out] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); } finally { clearTimeout(timer); }
    const result = JSON.parse(out.trim().split("\n").at(-1)!) as { text: string; notes: string[] };
    expect(result.text).toContain("the page ran");
    expect(result.notes).toContain("a download was cancelled");
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

test("CAP-05 a page that never finishes, at once or after it loads, is stopped at the limit and its browser is closed; more than twelve steps and a very large viewport are refused; one chat's pictures take turns and all are taken, and of four chats at once two are told to wait", async () => {
  await capturing(async world => {
    await world.write("Project/loop/index.html", page(`<script>while (true) {}</script>`, ``));
    await world.write("Project/later/index.html", page(`<p>loaded</p><script>setTimeout(() => { for (;;); }, 150);</script>`, ``));
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const started = Date.now();
    const stuck = (await world.run(`out.r = ${world.capture({ path: "loop/index.html" })};`)).out.r as Result;
    expect(stuck.error).toBe("timed_out");
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(browsersOpen()).toBe(0);
    // A page that loads and hangs afterwards: the steps and the picture wait on it, and the same limit ends them and closes the browser.
    const loaded = Date.now();
    const hung = (await world.run(`out.r = ${world.capture({ path: "later/index.html", steps: [{ wait: 1000 }] })};`)).out.r as Result;
    expect(hung.error).toBe("timed_out");
    expect(Date.now() - loaded).toBeLessThan(25_000);
    expect(browsersOpen()).toBe(0);
    const steps = Array.from({ length: 13 }, () => ({ wait: 1 }));
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html", steps })};`)).out.r as Result).error).toBeTruthy();
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html", width: 5000 })};`)).out.r as Result).error).toBeTruthy();
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html", height: 9000 })};`)).out.r as Result).error).toBeTruthy();
    const both = (await world.run(`out.r = await Promise.all([${world.capture({ path: "clock/index.html", name: "one" })}, ${world.capture({ path: "clock/index.html", name: "two" })}]);`)).out.r as Result[];
    expect(both.map(one => one.error)).toEqual([undefined, undefined]);
    expect(both.map(one => /capture-(one|two)-/.exec(one.path!)?.[1])).toEqual(["one", "two"]);
    // In one chat the pictures take turns, in the chat's own turn, so none is told to wait: all four are taken, one after the other.
    const four = (await world.run(`out.r = await Promise.all([1, 2, 3, 4].map(number => ox.code.capture({ purpose: "See the page", folder: "Project", path: "clock/index.html", name: "n" + number }).then(value => value, error => ({ error: error.code }))));`)).out.r as Result[];
    expect(four.map(one => one.error)).toEqual([undefined, undefined, undefined, undefined]);
    expect(new Set(four.map(one => one.path)).size).toBe(4);
    // Across chats there is one at a time on this Host, with one behind it: of four chats at once, two are told to wait (the pages hold the browser for a second so that all four have asked).
    const chats = await world.many([1, 2, 3, 4].map(number => `out.tag = ${number}; out.r = await ox.code.capture({ purpose: "See the page", folder: "Project", path: "clock/index.html", name: "c${number}", steps: [{ wait: 1000 }] }).then(value => value, error => ({ error: error.code }));`));
    expect(chats.filter(one => one.r.error === "busy")).toHaveLength(2);
    expect(chats.filter(one => !one.r.error)).toHaveLength(2);
    // And the Host is as it was: a later capture works, and no browser is left open.
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`)).out.r as Result).error).toBeUndefined();
    expect(browsersOpen()).toBe(0);
  }, { OPENOX_CAPTURE_MS: "4000" });
}, 300_000);

test("CAP-05b Stop ends a capture while its page runs and while it waits its turn: the chat is free, the browser is closed, no picture or mark is kept for the stopped request, and the next capture works", async () => {
  await capturing(async world => {
    await world.write("Project/later/index.html", page(`<p>loaded</p><script>setTimeout(() => { for (;;); }, 100);</script>`, ``));
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const profile = join(world.f.host.paths.profiles, world.f.host.settings.profile.id);
    const marks = async () => JSON.parse(await readFile(join(profile, "vm/state/captures.json"), "utf8").catch(() => "[]")) as { chat: number }[];
    const pictures = async (chat: number) => (await world.f.host.profile.listFiles(`conversations/${chat}`).catch(() => [])).map(entry => entry.name).filter(name => name.startsWith("capture-"));
    const stop = async (chat: number) => {
      await world.f.json(`/api/conversations/${chat}/stop`, "POST", {});
      await world.until(async () => !(await world.f.json<any>(`/api/conversations/${chat}`)).busy, "the chat to be free", 8_000);
    };
    // A page that hangs after it loads holds the browser, and the limit is far off (20 seconds); another chat's capture is behind it in the line.
    const running = await world.begin(`out.r = ${world.capture({ path: "later/index.html", steps: [{ wait: 1000 }] })};`);
    await world.until(() => browsersOpen() === 1, "the browser to open");
    const started = browsersStarted();
    const queued = await world.begin(`out.r = ${world.capture({ path: "clock/index.html", name: "queued" })};`);
    await Bun.sleep(1200);
    // Stop of the one that waits frees its chat at once, and the one in front goes on.
    const pressed = Date.now();
    await stop(queued);
    expect(Date.now() - pressed).toBeLessThan(6_000);
    expect(browsersOpen()).toBe(1);
    // Stop of the one that runs closes its browser long before the limit.
    await stop(running);
    expect(Date.now() - pressed).toBeLessThan(15_000);
    await world.until(() => browsersOpen() === 0, "the browser to close", 8_000);
    // The one that was waiting starts no browser of its own when its turn comes.
    await Bun.sleep(2_500);
    expect(browsersStarted()).toBe(started);
    expect(browsersOpen()).toBe(0);
    // The next capture takes its turn behind what was stopped and is taken; the stopped ones kept no picture and no mark.
    const { chat, out } = await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`);
    expect((out.r as Result).error).toBeUndefined();
    expect(await pictures(chat)).toHaveLength(1);
    expect([await pictures(queued), await pictures(running)]).toEqual([[], []]);
    expect((await marks()).map(mark => mark.chat)).toEqual([chat]);
    expect(browsersOpen()).toBe(0);
  }, { OPENOX_CAPTURE_MS: "20000" });
}, 300_000);

test("CAP-06 only a picture the function saved has the Host's mark, tied to its bytes: one the agent draws itself, and the saved one written over afterwards, have none; and the mark says where it came from", async () => {
  await capturing(async world => {
    await world.write("Project/.git/HEAD", "ref: refs/heads/ox/clock\n");
    await world.write("Project/.git/refs/heads/ox/clock", "0123456789abcdef0123456789abcdef01234567\n");
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const { chat, out: { r } } = await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`) as { chat: number; out: { r: Result } };
    expect(r.commit).toBe("0123456");
    const marks = world.f.host.captureMarks!;
    // Kept beside the Host's other state, not in the shared folder or the chat's, and private to the person.
    const file = join(world.f.host.paths.profiles, world.f.host.settings.profile.id, "vm/state/captures.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const [kept] = JSON.parse(await Bun.file(file).text()) as { request: string }[];
    expect(kept!.request).toBeTruthy();
    const seen = async () => (await marks.seen(chat, kept!.request, world.bytes)).map(item => `/${item.path}`);
    expect(await seen()).toEqual([r.path!]);
    const [mark] = await marks.seen(chat, kept!.request, world.bytes);
    expect(mark).toMatchObject({ share: "Project", page: "clock/index.html", commit: "0123456" });
    expect(Math.abs(mark!.at - Date.now())).toBeLessThan(120_000);
    // Not another request's, and not another chat's.
    expect(await marks.seen(chat, "another-request", world.bytes)).toEqual([]);
    expect(await marks.seen(chat + 1000, kept!.request, world.bytes)).toEqual([]);
    // A picture the agent draws itself, in the chat's folder, has none.
    await world.run(`await ox.fs.write({ purpose: "Draw", path: ${JSON.stringify(`/conversations/${chat}/drawn.png`)}, content: "a drawing" });`);
    expect(await seen()).toEqual([r.path!]);
    // The saved picture written over is no longer the Host's.
    await world.run(`await ox.fs.write({ purpose: "Replace", path: ${JSON.stringify(`/${r.path}`.replace("//", "/"))}, content: "not the capture any more" });`);
    expect(await seen()).toEqual([]);
  });
}, 300_000);

test("CAP-06b the marks keep the last 500 pictures and give a request at most four; a file that is not the marks is no marks, and the next picture starts it again", async () => {
  const state = await mkdtemp(join(tmpdir(), "ox-marks-"));
  try {
    await writeFile(join(state, "captures.json"), "{ this is not json");
    const marks = CaptureMarks.for(state), png = new Uint8Array([1, 2, 3]), same = async () => png;
    expect(await marks.seen(1, "r", same)).toEqual([]);
    for (let n = 0; n < 505; n++) await marks.record({ chat: 1, request: "r", path: `conversations/1/capture-p-${n}.png`, sha: hashOf(png), share: "Project", page: "p.html", at: n });
    const kept = JSON.parse(await Bun.file(join(state, "captures.json")).text()) as { at: number }[];
    expect(kept).toHaveLength(500);
    expect(kept[0]!.at).toBe(5);
    // Four at most, the newest first; a picture whose file is gone, or is another's, is passed over.
    expect((await marks.seen(1, "r", same)).map(mark => mark.at)).toEqual([504, 503, 502, 501]);
    expect((await marks.seen(1, "r", async path => path.endsWith("-504.png") ? undefined : png)).map(mark => mark.at)).toEqual([503, 502, 501, 500]);
    expect((await marks.seen(1, "r", async path => path.endsWith("-504.png") ? new Uint8Array([9]) : png)).map(mark => mark.at)).toEqual([503, 502, 501, 500]);
  } finally { await rm(state, { recursive: true, force: true }); }
}, 60_000);

test("CAP-06c Data controls › Reset completes on a Host that has taken pictures and clears their marks, which are in the snapshot Data controls exports and confirms against; a picture taken after it is marked as before", async () => {
  await capturing(async world => {
    await world.write("Project/clock/index.html", clock);
    await world.write("Project/clock/style.css", style);
    await world.write("Project/clock/app.js", script);
    const marksFile = () => join(world.f.host.paths.profiles, world.f.host.settings.profile.id, "vm/state/captures.json");
    const marks = async () => JSON.parse(await readFile(marksFile(), "utf8")) as unknown[];
    expect(((await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`)).out.r as Result).error).toBeUndefined();
    expect(await marks()).toHaveLength(1);
    expect((await world.f.host.captureMarks!.contentSnapshot()).files.map(file => file.path)).toEqual(["vm/state/captures.json"]);
    const prepared = await world.f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmedAs = contentHash(new Uint8Array(await readFile(marksFile())));
    const confirmed = await world.f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
      { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect([confirmed.status, confirmed.status === 200 ? "" : await confirmed.text()]).toEqual([200, ""]);
    expect(await marks()).toEqual([]);
    // Recovery runs every module's hook again with the hash Reset was confirmed with, so a Reset that runs twice (it was interrupted, or a later step failed) finds the marks already cleared and is the same Reset.
    await world.f.host.captureMarks!.resetContent(confirmedAs);
    expect(await marks()).toEqual([]);
    expect((await world.run(`out.r = ${world.capture({ path: "clock/index.html" })};`)).out.r.error).toBeUndefined();
    expect(await marks()).toHaveLength(1);
  });
}, 300_000);
