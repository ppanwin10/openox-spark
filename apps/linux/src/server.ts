import { basename, dirname, join } from "node:path";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";
import type { Server, ServerWebSocket } from "bun";
import type { Host } from "./host";
import { handleAPI, json, noteSettings, uploadLimit } from "./api";
import { handleRPC, changedNotification } from "./rpc";
import { builtJSON } from "./http";
import { requestAddresses, requestToken, sameOrigin, type DeviceInfo } from "./auth";
import { appShellEnabled, clientRefreshEnabled, fastOpenEnabled, keptPagesEnabled, localSpeechEnabled, museParityEnabled, offlineCopyEnabled, phoneRecoveryEnabled } from "./config";
import type { BridgeSocket } from "./computer";
import { admitRelay, type RelayPolicy } from "./remote-access/relay-policy";
import { framePolicy, keptPage } from "./file-page";

/** Decision 0084: a change through the relay may carry 100 MB, not the home network's 1 GiB, to protect the traffic that is counted. */
const relayBodyLimit = 100 * 1024 * 1024;

type SocketData = { device: DeviceInfo | undefined; token: string | undefined; epoch: number } | BridgeSocket;
const admission = "Authentication required: create a token with openox-host token --name <device> on the Host and set OX_HOST_TOKEN";
const security = {
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin", "permissions-policy": "camera=(), microphone=(self), geolocation=()",
};
const appPolicy = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:${museParityEnabled() ? " https://openox.ai/assets/services/ https://openox-service-assets-prod.s3.amazonaws.com https://openox-service-assets-prod.s3.us-west-2.amazonaws.com" : ""}; media-src 'self' blob:; connect-src 'self'; `
  + "font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; manifest-src 'self'";

export async function webAssets(entrypoint = join(import.meta.dir, "../web/index.html"),
  extra: readonly (readonly [string, string])[] = [["manifest.webmanifest", "application/manifest+json"], ["icon.svg", "image/svg+xml"]],
  recovery = phoneRecoveryEnabled()) {
  const result = await Bun.build({ entrypoints: [entrypoint], target: "browser", minify: true, naming: { asset: "[name]-[hash].[ext]" } });
  if (!result.success) throw new AggregateError(result.logs, "Web client build failed");
  const assets = new Map<string, { body: Blob; type: string }>();
  for (const output of result.outputs) {
    const path = "/" + output.path.replace(/^\.\//, "");
    assets.set(path, { body: output, type: output.type });
  }
  const index = assets.get(`/${basename(entrypoint)}`);
  if (!index) throw new Error("Web client build produced no index.html");
  if (recovery) {
    const html = await index.body.text();
    const opening = `<div id="app" data-workspace-ready="pending">
      <main class="workspace-opening" data-testid="workspace-opening">
        <p role="status">Opening your workspace…</p>
        <form method="get"><button type="submit" class="button secondary large" data-testid="workspace-opening-retry">Try again · 重试</button></form>
      </main></div>`;
    index.body = new Blob([html.replace('<div id="app"></div>', opening)], { type: index.type });
  }
  assets.set("/", index);
  if (localSpeechEnabled() && basename(entrypoint) === "index.html") {
    assets.set("/speech-pcm-v1.js", { body: Bun.file(join(dirname(entrypoint), "speech-pcm-v1.js")), type: "text/javascript" });
  }
  for (const [name, type] of extra) {
    assets.set(`/${name}`, { body: Bun.file(join(dirname(entrypoint), name)), type });
  }
  return assets;
}

type Encoding = "br" | "gzip";
/** Decision 0105: the compression a device accepts, Brotli first. None for `identity`, no header, or `q=0`. */
export function acceptedEncoding(request: Request): Encoding | undefined {
  const offered = new Map<string, number>();
  for (const part of (request.headers.get("accept-encoding") ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";").map(item => item.trim());
    if (!name) continue;
    const q = params.find(param => param.startsWith("q="));
    offered.set(name, q === undefined ? 1 : Number(q.slice(2)));
  }
  const takes = (name: string) => { const q = offered.get(name) ?? offered.get("*"); return q !== undefined && q > 0; };
  return takes("br") ? "br" : takes("gzip") ? "gzip" : undefined;
}
/** The app's files are made once at the strongest quick setting (Brotli 9: the script in about 40 ms); replies quickly (Brotli 5, gzip 6). */
const encode = (encoding: Encoding, body: Uint8Array, kind: "file" | "reply") => Uint8Array.from(encoding === "br"
  ? brotliCompressSync(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: kind === "file" ? 9 : 5, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length } })
  : gzipSync(body, { level: kind === "file" ? 9 : 6 }));
const compressible = /^(?:text\/(?:html|css|javascript)|application\/(?:javascript|json|manifest\+json)|image\/svg\+xml)\b/i;
/** Compressed copies of the app's files, by encoding and path; they don't change while the Host runs. */
type Packed = Map<string, Uint8Array<ArrayBuffer>>;
async function packedBody(packed: Packed, key: string, encoding: Encoding, body: () => Promise<ArrayBuffer>) {
  let encoded = packed.get(`${encoding} ${key}`);
  if (!encoded) { encoded = encode(encoding, new Uint8Array(await body()), "file"); packed.set(`${encoding} ${key}`, encoded); }
  return encoded;
}

async function asset(assets: Awaited<ReturnType<typeof webAssets>>, pathname: string, request: Request, packed: Packed) {
  const found = assets.get(pathname);
  if (!found) return undefined;
  const html = found.type.startsWith("text/html");
  const headers: Record<string, string> = { ...security, "content-type": found.type,
    "cache-control": html || pathname.endsWith(".webmanifest") ? "no-cache" : "public, max-age=31536000, immutable",
    ...(html ? { "content-security-policy": appPolicy } : {}) };
  // Decision 0105: compressed for a device that accepts it.
  if (!fastOpenEnabled() || !compressible.test(found.type)) return new Response(found.body, { headers });
  const encoding = acceptedEncoding(request);
  if (!encoding) return new Response(found.body, { headers: { ...headers, vary: "accept-encoding" } });
  return new Response(await packedBody(packed, pathname, encoding, () => found.body.arrayBuffer()), { headers: { ...headers, "content-encoding": encoding, vary: "accept-encoding" } });
}

/** Decision 0105: a JSON reply the Host built (`json()`) of 1 KB or more, compressed for a device that accepts it. Everything else stays as it is: the live
 * streams (event-stream, ndjson), files (a .json file too: it streams from disk, with its length and ranges), pictures and media, HEAD and empty replies, and
 * replies already encoded. The status and every header (cookies too) are kept. */
export async function compressedReply(request: Request, response: Response) {
  if (!builtJSON.has(response) || request.method === "HEAD" || !response.body || [101, 204, 304].includes(response.status) || response.headers.has("content-encoding")
    || !/^application\/json\b/i.test(response.headers.get("content-type") ?? "")) return response;
  const encoding = acceptedEncoding(request);
  if (!encoding) return response;
  const body = new Uint8Array(await response.arrayBuffer()), headers = new Headers(response.headers);
  if (body.length < 1024) return new Response(body, { status: response.status, statusText: response.statusText, headers });
  headers.set("content-encoding", encoding);
  headers.append("vary", "accept-encoding");
  headers.delete("content-length");
  return new Response(encode(encoding, body, "reply"), { status: response.status, statusText: response.statusText, headers });
}

function admissionFailure(text: string) {
  let id: unknown = null;
  try { const parsed = JSON.parse(text) as { id?: unknown }; if (typeof parsed.id === "string" || typeof parsed.id === "number") id = parsed.id; } catch {}
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32001, message: admission } });
}

/** Decision 0060: the web build's name (a hash of the page, which names its hashed scripts and styles), written into the page so it can tell
 * when the Host it talks to serves a newer one. */
async function nameBuild(assets: Awaited<ReturnType<typeof webAssets>>) {
  const index = assets.get("/");
  if (!index) return undefined;
  const html = await index.body.text();
  const build = new Bun.CryptoHasher("sha256").update(html).digest("hex").slice(0, 16);
  const named = { body: new Blob([html.replace("<head>", `<head><meta name="openox-web" content="${build}">`)], { type: index.type }), type: index.type };
  for (const [path, value] of assets) if (value === index) assets.set(path, named);
  return build;
}

/** Decision 0081: the web page as one file (its script and styles inside), which the apps and the service worker keep to open when the Host can't be
 * reached. It holds no user data. Its policy allows only its own script, by hash; the app opens it without headers, so the page carries the policy too. */
export async function offlinePage(assets: Awaited<ReturnType<typeof webAssets>>, build?: string) {
  const index = assets.get("/");
  if (!index) return undefined;
  let html = await index.body.text(), script = "";
  const file = (href: string) => assets.get("/" + href.replace(/^\.\//, ""));
  const replace = async (pattern: RegExp, by: (match: RegExpExecArray) => Promise<string>) => {
    let out = "", last = 0;
    for (const match of html.matchAll(new RegExp(pattern.source, "g"))) { out += html.slice(last, match.index) + await by(match as RegExpExecArray); last = match.index! + match[0].length; }
    html = out + html.slice(last);
  };
  await replace(/<link rel="stylesheet" crossorigin href="([^"]+)">/, async match => `<style>${(await file(match[1]!)!.body.text()).replaceAll("</style", "<\\/style")}</style>`);
  await replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/, async match => {
    // "</script" would end the element early; "<!--" can't be escaped safely in every place it may appear, so then there's no one-file page.
    const text = await file(match[1]!)!.body.text();
    script = text.includes("<!--") ? "" : text.replaceAll("</script", "<\\/script");
    return "\u0000script\u0000";
  });
  if (!script) return undefined;
  await replace(/ href="(\.\/icon-[^"]+\.svg)"/, async match => ` href="data:image/svg+xml;base64,${Buffer.from(await file(match[1]!)!.body.arrayBuffer()).toString("base64")}"`);
  html = html.replace(/\s*<link rel="manifest" href="[^"]+">/, "");
  const hash = new Bun.CryptoHasher("sha256").update(script).digest("base64");
  const policy = appPolicy.replace("script-src 'self'", `script-src 'self' 'sha256-${hash}'`);
  const name = build ?? new Bun.CryptoHasher("sha256").update(html + script).digest("hex").slice(0, 16);
  // frame-ancestors only works as a header; the page's copy of the policy leaves it out.
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/; frame-ancestors [^;]+/, "")}"><meta name="openox-offline" content="1">`;
  html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">${meta}`);
  const [before, after] = html.split("\u0000script\u0000") as [string, string];
  return { body: before + `<script type="module">${script}</script>` + after, policy, build: name };
}

export async function startServer(host: Host, options: { hostname: string; port: number; tls?: { cert: string; key: string }; relay?: RelayPolicy }) {
  // Before a device catches up: settings that changed since the last start are a change in the log.
  await noteSettings(host);
  const assets = await webAssets();
  const build = clientRefreshEnabled() ? await nameBuild(assets) : undefined;
  const offline = await offlinePage(assets, build);
  const packed: Packed = new Map();
  const sockets = new Set<ServerWebSocket<SocketData>>();
  const server: Server<SocketData> = Bun.serve<SocketData>({
    hostname: options.hostname, port: options.port, tls: options.tls, idleTimeout: 120, maxRequestBodySize: options.relay ? relayBodyLimit : appShellEnabled() ? uploadLimit + 256 * 1024 * 1024 : 210 * 1024 * 1024, development: false,
    async fetch(request, server) {
      if (options.relay) {
        const refused = await admitRelay(host, options.relay, request, server);
        if (refused) return refused;
      } else requestAddresses.set(request, server.requestIP(request)?.address);
      const url = new URL(request.url);
      // Decision 0107 (2d-1): a /kept/ address is a page a device's worker holds; whatever reaches the Host gets its fixed page, under the frame policy, never
      // the workspace's page.
      if (url.pathname.startsWith("/kept/") && keptPagesEnabled()) return new Response(keptPage, { headers: { ...security, "content-type": "text/html; charset=utf-8",
        "content-security-policy": framePolicy, "cache-control": "no-store" } });
      if (url.pathname === "/oauth/mcp/callback") {
        const route = host.route("mcp-oauth");
        if (!route) return new Response("Not found", { status: 404, headers: security });
        const device = await host.devices.authenticate(requestToken(request, host.browserCookieName));
        const response = await route(request, url, [], device?.id);
        for (const [key, value] of Object.entries(security)) response.headers.set(key, value);
        return response;
      }
      if (url.pathname === "/oauth/mcp/result" && request.method === "GET") return new Response("Return to OpenOx Connectors to read the original connection result.",
        { headers: { ...security, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket";
      // Decision 0049: the OpenOx Mac app on this computer brings its screen and input bridge here.
      if (url.pathname === "/api/computer/bridge") {
        const refused = host.computer?.admit(request, server.requestIP(request)?.address) ?? 404;
        if (refused) return json({ error: refused === 409 ? "Another bridge is connected" : "Not found" }, { status: refused === 409 ? 409 : refused === 401 ? 401 : 404 });
        if (server.upgrade(request, { data: { kind: "bridge" } })) return undefined;
        return json({ error: "WebSocket upgrade required" }, { status: 426 });
      }
      if (url.pathname === "/rpc" || (upgrade && url.pathname === "/")) {
        if (!sameOrigin(request)) return json({ error: "Cross-origin connection refused" }, { status: 403 });
        const token = requestToken(request, host.browserCookieName);
        const device = await host.devices.authenticate(token);
        if (!upgrade && !device) return json({ error: admission }, { status: 401 });
        if (server.upgrade(request, { data: { device, token, epoch: host.contentEpoch } })) return undefined;
        return json({ error: "WebSocket upgrade required" }, { status: 426 });
      }
      if (url.pathname.startsWith("/api/")) {
        if (request.method !== "GET" && !sameOrigin(request)) return json({ error: "Cross-origin request refused" }, { status: 403 });
        const response = await handleAPI(host, request, url);
        for (const [key, value] of Object.entries(security)) response.headers.set(key, value);
        if (build) response.headers.set("x-openox-web", build);
        return fastOpenEnabled() ? compressedReply(request, response) : response;
      }
      if (url.pathname === "/offline.html" && offline && offlineCopyEnabled() && request.method === "GET") {
        const headers: Record<string, string> = { ...security, "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
          "content-security-policy": offline.policy, "x-openox-build": offline.build,
          // Decision 0294: this page opens first too, so the app needn't have shown it before.
          ...fastOpenEnabled() ? { "x-openox-opens": "1" } : {} };
        // Decision 0105: the one-file page (the size of the script and styles together) compressed for a device that accepts it.
        const encoding = fastOpenEnabled() ? acceptedEncoding(request) : undefined;
        if (!encoding) return new Response(offline.body, { headers: fastOpenEnabled() ? { ...headers, vary: "accept-encoding" } : headers });
        return new Response(await packedBody(packed, "/offline.html", encoding, async () => new TextEncoder().encode(offline.body).buffer as ArrayBuffer),
          { headers: { ...headers, "content-encoding": encoding, vary: "accept-encoding" } });
      }
      return await asset(assets, url.pathname, request, packed) ?? (request.method === "GET" && !url.pathname.includes(".") ? await asset(assets, "/", request, packed) : undefined)
        ?? new Response("Not found", { status: 404, headers: security });
    },
    websocket: {
      idleTimeout: 960,
      open(socket) {
        if ("kind" in socket.data) { host.computer?.opened(socket as ServerWebSocket<BridgeSocket>); return; }
        if (!socket.data.device) { setTimeout(() => socket.close(4401, "Authentication required"), 5_000); return; }
        sockets.add(socket);
        host.logs.info("rpc", `connected device=${socket.data.device.id}`);
      },
      async message(socket, message) {
        if ("kind" in socket.data) { host.computer?.message(socket as ServerWebSocket<BridgeSocket>, message); return; }
        const text = typeof message === "string" ? message : new TextDecoder().decode(message);
        if (!socket.data.device || !await host.devices.authenticate(socket.data.token)) {
          socket.send(admissionFailure(text));
          socket.close(4401, "Authentication required");
          return;
        }
        const reply = await handleRPC(host, text, socket.data.epoch);
        if (reply !== undefined) socket.send(reply);
      },
      close(socket) {
        if ("kind" in socket.data) { host.computer?.closed(socket as ServerWebSocket<BridgeSocket>); return; }
        sockets.delete(socket);
      },
    },
  });
  host.subscribe(event => {
    if (event.type === "conversation") for (const socket of sockets) socket.send(changedNotification(event.id));
    if (event.type === "devices") for (const socket of sockets) {
      if ("kind" in socket.data) continue;
      void host.devices.authenticate(socket.data.token).then(device => { if (!device) socket.close(4401, "Device revoked"); });
    }
  });
  host.logs.info("host", `listening on ${options.tls ? "https" : "http"}://${server.hostname}:${server.port}`);
  return server;
}
