import { encryptedTransport, requestChannels, requestToken, sameOrigin } from "./auth";
import { browserJobsEnabled, multiBrowserEnabled, nativeBrowserTasksEnabled } from "./config";
import type { Host } from "./host";
import { HTTPError, json, payload } from "./http";
import { isPageKey } from "./vm/browser/manager";
import type { Frame, Gesture, LivePage, PageInput, SignIn } from "./vm/browser/manager";

const encoder = new TextEncoder();
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);

const escapeHTML = (text: string) => text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
/** The start page of a browser the owner opens (like Muse's): the agent's portrait and "<name> Browser". */
async function startPage(host: Host) {
  const identity = await host.profile.identity.get().catch(() => undefined), name = identity?.name || "OpenOx";
  let image = "";
  try {
    if (identity?.avatarPath) {
      const { entry, file } = await host.profile.openFile(identity.avatarPath);
      if (entry.size <= 4 * 1024 * 1024) image = `data:${file.type || "image/png"};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`;
    }
  } catch {}
  if (!image) image = `data:image/svg+xml;base64,${Buffer.from(await Bun.file(new URL("../web/icon.svg", import.meta.url)).arrayBuffer()).toString("base64")}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(name)} Browser</title></head>
<body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;background:#fff;font-family:-apple-system,Helvetica,Arial,sans-serif;color:#1f2a24">
<img src="${image}" alt="" style="width:min(46vw,240px);height:min(46vw,240px);object-fit:cover;border-radius:50%"><div style="font-size:clamp(28px,6vw,40px);font-weight:500">${escapeHTML(name)} Browser</div></body></html>`;
}

function input(body: Record<string, unknown>): PageInput {
  switch (body.type) {
    case "tap": if (finite(body.x) && finite(body.y)) return { type: "tap", x: body.x as number, y: body.y as number }; break;
    case "mouse": {
      const mask = body.button === "left" ? 1 : body.button === "right" ? 2 : body.button === "middle" ? 4 : 0;
      const cancelling = body.kind === "cancel", moving = body.kind === "move";
      if (["move", "down", "up", "cancel"].includes(body.kind as string) && [body.x, body.y].every(value => finite(value) && (value as number) >= 0 && (value as number) <= 1)
        && ["none", "left", "middle", "right"].includes(body.button as string) && (moving || cancelling || body.button !== "none")
        && Number.isInteger(body.buttons) && (body.buttons as number) >= 0 && (body.buttons as number) <= 7
        && (moving || (cancelling ? body.buttons === 0 : body.kind === "down" ? !!((body.buttons as number) & mask) : !((body.buttons as number) & mask)))
        && Number.isInteger(body.clicks) && (body.clicks as number) >= (moving || cancelling ? 0 : 1) && (body.clicks as number) <= 3
        && Number.isInteger(body.modifiers) && (body.modifiers as number) >= 0 && (body.modifiers as number) <= 15)
        return { type: "mouse", kind: body.kind as "move" | "down" | "up" | "cancel", x: body.x as number, y: body.y as number,
          button: body.button as "none" | "left" | "middle" | "right", buttons: body.buttons as number, clicks: body.clicks as number, modifiers: body.modifiers as number };
      break;
    }
    case "scroll":
      if ([body.x, body.y, body.deltaX, body.deltaY].every(finite)) return { type: "scroll", x: body.x as number, y: body.y as number, deltaX: body.deltaX as number, deltaY: body.deltaY as number };
      break;
    case "touch": {
      const events = Array.isArray(body.events) ? body.events as Record<string, unknown>[] : [];
      if (!events.length || events.length > 240 || !finite(body.sentAt)) break;
      const valid = events.every(event => event && ["start", "move", "end", "cancel"].includes(event.kind as string) && finite(event.at) && Array.isArray(event.points)
        && (event.points as Record<string, unknown>[]).length <= 10 && (event.points as Record<string, unknown>[]).every(point => point
          && Number.isInteger(point.id) && (point.id as number) >= 0 && (point.id as number) < 10 && finite(point.x) && finite(point.y))
        && new Set((event.points as Record<string, unknown>[]).map(point => point.id)).size === (event.points as unknown[]).length);
      if (!valid) break;
      return { type: "touch", sentAt: body.sentAt as number, events: events.map(event => ({ kind: event.kind as Gesture["kind"], at: event.at as number,
        points: (event.points as Record<string, number>[]).map(point => ({ id: point.id!, x: point.x!, y: point.y! })) })) };
    }
    case "text": if (typeof body.text === "string" && body.text) return { type: "text", text: body.text }; break;
    case "key": if (typeof body.key === "string" && isPageKey(body.key)) return { type: "key", key: body.key }; break;
    case "back": case "forward": case "reload": return { type: body.type };
    case "navigate": if (multiBrowserEnabled() && typeof body.url === "string" && body.url.length <= 2_048 && /^https?:\/\//i.test(body.url)) return { type: "navigate", url: body.url }; break;
  }
  throw new HTTPError(400, "Unsupported page input");
}

function stream(host: Host, request: Request, url: URL, live: LivePage) {
  const width = Number(url.searchParams.get("width")), height = Number(url.searchParams.get("height"));
  const mobile = url.searchParams.get("mobile") === "1";
  let latest: Frame | undefined, wake: (() => void) | undefined, stopped = false, stop: (() => Promise<void>) | undefined;
  let unsubscribe: (() => void) | undefined;
  const finish = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe?.();
    latest = undefined;
    request.signal.removeEventListener("abort", finish);
    live.page.off("close", finish);
    wake?.();
    void stop?.();
  };
  if (nativeBrowserTasksEnabled() && browserTask(live)) {
    const token = requestToken(request, host.browserCookieName);
    unsubscribe = host.subscribe(event => {
      if (event.type === "content" || event.type === "settings" && !nativeBrowserTasksEnabled()) finish();
      if (event.type === "devices") void host.devices.authenticate(token).then(current => {
        if (!current) finish();
      }, () => {
        host.logs.warning("pages", "Could not recheck the browser viewer. Stopping the stream.");
        finish();
      });
    });
  }
  request.signal.addEventListener("abort", finish, { once: true });
  live.page.once("close", finish);
  if (request.signal.aborted) finish();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (stopped) { controller.close(); return; }
        controller.enqueue(encoder.encode("retry: 2000\n\n"));
        if (width > 0 && height > 0) await host.browser.resize(live, { width, height });
        if (stopped) { controller.close(); return; }
        stop = await host.browser.stream(live, frame => { latest = frame; wake?.(); }, { mobile });
        if (stopped) await stop();
      } catch (error) {
        host.logs.warning("pages", `stream failed: ${error instanceof Error ? error.message : String(error)}`);
        finish();
      }
    },
    async pull(controller) {
      if (!latest && !stopped) await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 15_000);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = undefined;
      if (stopped) { try { controller.close(); } catch {} return; }
      if (!latest) { controller.enqueue(encoder.encode(": keep-alive\n\n")); return; }
      const frame = latest;
      latest = undefined;
      controller.enqueue(encoder.encode(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`));
    },
    cancel() { finish(); },
  }, { highWaterMark: 1 });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

const browserOwner = /^browser:(\d+)(?::[a-z0-9-]+|#reading)?$/;
const browserTask = (live: LivePage) => live.conversationId !== undefined && live.conversationId > 0 &&
  browserOwner.exec(live.owner)?.[1] === String(live.conversationId);

async function taskState(host: Host, live: LivePage) {
  const { id, conversationId, label, title, url } = await host.browser.state(live);
  const site = URL.canParse(url) ? new URL(url).host.replace(/^www\./, "") : "";
  return { id, ...placeOf(host, conversationId), label, title, site, readOnly: live.owner.endsWith("#reading") };
}
/** Decision 0307: a page of work beside a chat is listed as that chat's, as its hidden one is nothing to go to. */
const homeOf = <T extends number | null | undefined>(host: Host, chat: T) => (typeof chat === "number" ? host.profile.homeOf(chat) : chat) as T;
/** `beside`: the background works there, and not the answer in that chat. */
const placeOf = <T extends number | null | undefined>(host: Host, chat: T) => { const home = homeOf(host, chat); return { conversationId: home, ...home === chat ? {} : { beside: true as const } }; };
const stateOf = async (host: Host, live: LivePage) => { const state = await host.browser.state(live); return { ...state, ...placeOf(host, state.conversationId) }; };

function checkTaskRequest(host: Host, request: Request, url: URL, parts: string[]) {
  if (!nativeBrowserTasksEnabled() || url.searchParams.getAll("native").join() !== "1" || parts.length > 2 ||
    parts[1] && !["snapshot", "stream", "input"].includes(parts[1])) throw new HTTPError(404, "Not found");
  if (requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request)) throw new HTTPError(403, "Use a direct paired workspace.");
  if (request.headers.get("x-openox-content-epoch") !== String(host.contentEpoch)) throw new HTTPError(409, "The workspace changed. Refresh the browser list.");
}

export async function pagesRoute(host: Host, request: Request, url: URL, parts: string[]) {
  const [id, action] = parts;
  const native = url.searchParams.has("native");
  if (native) checkTaskRequest(host, request, url, parts);
  if (!id && request.method === "GET") {
    const conversation = url.searchParams.get("conversation");
    const pages = host.browser.list().filter(page => conversation === null || String(page.conversationId) === conversation);
    if (native) return json({ pages: await Promise.all(pages.filter(browserTask).map(page => taskState(host, page))) });
    return json({ pages: await Promise.all(pages.map(page => stateOf(host, page))) });
  }
  if (!id && request.method === "POST" && multiBrowserEnabled()) {
    const body = await payload<{ conversation?: unknown; url?: unknown }>(request);
    if (native && (!Number.isSafeInteger(body?.conversation) || Object.keys(body).length !== 1)) throw new HTTPError(400, "Send only the new chat.");
    const conversation = Number(body.conversation), url = typeof body.url === "string" && body.url ? body.url : undefined;
    if (!Number.isSafeInteger(conversation) || conversation <= 0) throw new HTTPError(400, "Send the chat to open the browser in");
    await host.profile.summary(conversation).catch(() => { throw new HTTPError(404, "Chat not found"); });
    const live = await host.browser.openForOwner(conversation, url).catch(error => { throw new HTTPError(400, error instanceof Error ? error.message : String(error)); });
    if (native) {
      await live.page.setContent(await startPage(host));
      return json({ page: await taskState(host, live) }, { status: 201 });
    }
    if (!url) await live.page.setContent(await startPage(host)).catch(() => {});
    return json({ page: await host.browser.state(live) }, { status: 201 });
  }
  const live = id ? host.browser.find(id) : undefined;
  if (!live) throw new HTTPError(404, "This page is no longer open");
  if (request.method === "POST" && nativeBrowserTasksEnabled() && live.owner.endsWith("#reading")) {
    throw new HTTPError(403, "This research page is read only.");
  }
  if (native) {
    if (!browserTask(live)) throw new HTTPError(403, "Only browser tasks are available here.");
    if (url.searchParams.getAll("conversation").join() !== String(homeOf(host, live.conversationId))) throw new HTTPError(409, "This browser belongs to another chat.");
  }
  if (!action && request.method === "DELETE" && multiBrowserEnabled()) {
    if (!browserOwner.test(live.owner)) throw new HTTPError(403, "Only browsers can be closed here");
    if (native) {
      const review = await payload<{ title?: unknown; site?: unknown }>(request);
      const current = await taskState(host, live);
      if (review?.title !== current.title || review.site !== current.site || host.browser.find(live.id) !== live || request.signal.aborted)
        throw new HTTPError(409, "This browser changed. Review it again.");
    }
    await host.browser.close(live.id);
    if (native && host.browser.find(live.id)) throw new HTTPError(409, "The browser is still open.");
    host.logs.info("pages", `closed page=${live.id} by owner`);
    return json({ closed: true });
  }
  if (!action && request.method === "GET") {
    if (native && url.searchParams.get("tabs") === "1") {
      const group = host.browser.related(live.id).filter(page => browserTask(page) && page.conversationId === live.conversationId);
      const related = await Promise.all(group.map(page => taskState(host, page)));
      const page = related.find(item => item.id === live.id);
      if (!page || host.browser.find(live.id) !== live) throw new HTTPError(404, "This page is no longer open");
      checkTaskRequest(host, request, url, parts);
      return json({ page, related: related.filter((item, i) => host.browser.find(item.id) === group[i]) });
    }
    if (native) return json({ page: await taskState(host, live) });
    return json({ page: await stateOf(host, live), related: await Promise.all(host.browser.related(live.id).map(page => stateOf(host, page))) });
  }
  if (action === "stream" && request.method === "GET") return stream(host, request, url, live);
  if (action === "snapshot" && request.method === "GET") {
    const image = await host.browser.snapshot(live, { quality: 55, scale: "css", timeout: 10_000 });
    return new Response(new Uint8Array(image), { headers: { "content-type": "image/jpeg", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  if (action === "sign-in" && request.method === "POST") {
    const body = await payload<Record<string, unknown>>(request);
    const values: SignIn = {};
    for (const name of ["username", "password", "code"] as const) {
      const value = body[name];
      if (value === undefined || value === null || value === "") continue;
      if (typeof value !== "string" || value.length > 1_024) throw new HTTPError(400, "Sign-in values must be text of at most 1,024 characters");
      values[name] = value;
    }
    if (!Object.keys(values).length) throw new HTTPError(400, "Enter a username, password or code");
    if (body.site !== undefined && (typeof body.site !== "string" || !body.site || body.site.length > 1_024)) throw new HTTPError(400, "Send the site the sign-in is for");
    const result = await host.browser.signIn(live, values, body.site as string | undefined).catch(() => {
      host.logs.warning("pages", `sign-in page=${live.id} failed`);
      throw new HTTPError(400, "The page couldn't be filled in. Open the page to sign in there.");
    });
    host.logs.info("pages", `sign-in page=${live.id} filled=${result.filled.join(",") || "none"} status=${result.status}`);
    if (body.save === true && browserJobsEnabled() && values.username && values.password && result.status !== "moved" && result.status !== "none") {
      await host.saveBrowserLogin(live.page.url(), values.username, values.password).catch(() => { throw new HTTPError(400, "The page was filled in, but the login couldn't be saved."); });
      host.logs.info("pages", `sign-in page=${live.id} saved login`);
    }
    return json({ status: result.status });
  }
  if (action === "input" && request.method === "POST") {
    const command = input(await payload<Record<string, unknown>>(request));
    if (native && (!live.view?.listeners.size || request.signal.aborted)) throw new HTTPError(409, "Open the browser before sending input.");
    await host.browser.input(live, command);
    return json({ ok: true });
  }
  throw new HTTPError(404, "Not found");
}
