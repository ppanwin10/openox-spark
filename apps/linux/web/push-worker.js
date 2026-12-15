self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  const title = typeof data.title === "string" && data.title ? data.title : "OpenOx";
  const noticeId = typeof data.noticeId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.noticeId) ? data.noticeId : null;
  event.waitUntil((async () => {
    if (noticeId) {
      try {
        const response = await fetch(`/api/notifications/${noticeId}`, { credentials: "same-origin", signal: AbortSignal.timeout(5_000) });
        if ([401, 403, 404].includes(response.status)) return;
        if (response.ok) {
          const current = await response.json();
          if ((current.readAt !== null && typeof current.readAt !== "string") || (current.cancelledAt !== null && typeof current.cancelledAt !== "string")) {
            throw new Error("The Host returned invalid notification state.");
          }
          if (current.readAt !== null || current.cancelledAt !== null) return;
        } else console.warn("Could not verify notification read state", response.status);
      } catch (error) { console.warn("Notification read state is unavailable; showing the received push", error); }
    }
    await self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      renotify: typeof data.tag === "string",
      data: { url: noticeId ? `/#/inbox/${noticeId}` : typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/",
        ...(noticeId ? { noticeId } : {}) },
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).origin === url.origin);
    if (open) {
      open.postMessage({ type: "open", hash: url.hash });
      await open.focus().catch(() => {});
      return;
    }
    await self.clients.openWindow(url.href);
  })());
});

self.addEventListener("pushsubscriptionchange", event => {
  event.waitUntil((async () => {
    const options = event.oldSubscription?.options;
    if (!options?.applicationServerKey) return;
    const subscription = event.newSubscription ?? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey });
    await fetch("/api/push", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(subscription) });
  })());
});

// Decision 0081: registered as worker.js?offline=1 when the Host keeps an offline copy. Then it keeps the Host's one-file page and opens it when loading a
// page fails, or the Host hasn't answered in 8 s. Registered without it (the gate off), nothing below runs.
if (new URL(self.location.href).searchParams.get("offline") === "1") {
  // Decision 0107 (2d-1): registered with kept=1 too when a full copy keeps Space pages, the Host puts its fixed page and the frame policy first in this file
  // (`keptFixed`). The page hands a kept page here under a one-time token, and makes its frame at /kept/frame/<token> only once this says it holds it; each
  // token is answered once (by its frame's request; never let go before that unless 60 s pass unasked), under the policy kept with the page if that policy
  // sandboxes it without its origin. One copy of a page is held (by its content) for all the tokens it's handed under, and goes once none is left. What's held
  // is bounded by size: a page that doesn't fit waits up to 2 s for room (frames ask for theirs as soon as they're made), else it isn't held. Anything else at
  // a /kept/ address: the fixed page.
  const keptPages = new URL(self.location.href).searchParams.get("kept") === "1" && typeof keptFixed === "object";
  if (keptPages) {
    const pages = new Map(), tokens = new Map(), waiting = new Set(), room = 64 * 1024 * 1024;
    let size = 0;
    // Room is given in the order it was asked for.
    const admit = () => { for (const waiter of waiting) { if (size + waiter.size > room) return; waiting.delete(waiter); size += waiter.size; waiter.admit(); } };
    const reserve = needed => needed > room ? Promise.resolve(false) : !waiting.size && size + needed <= room ? (size += needed, Promise.resolve(true))
      : new Promise(resolve => {
        const waiter = { size: needed, admit: () => { clearTimeout(timer); resolve(true); } };
        const timer = setTimeout(() => { waiting.delete(waiter); resolve(false); admit(); }, 2_000);
        waiting.add(waiter);
      });
    const unreserve = needed => { size -= needed; admit(); };
    const release = token => {
      const held = tokens.get(token);
      if (!held) return undefined;
      clearTimeout(held.timer);
      tokens.delete(token);
      const page = pages.get(held.key);
      if (page && --page.frames === 0) { pages.delete(held.key); unreserve(page.size); }
      return page;
    };
    const digest = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
      byte => byte.toString(16).padStart(2, "0")).join("");
    const sandboxed = policy => policy.split(";").map(part => part.trim().toLowerCase()).some(part => part === "sandbox" || part.startsWith("sandbox "))
      && !/allow-same-origin/i.test(policy);
    const answer = (body, policy) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy,
      "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
    self.addEventListener("message", event => {
      const data = event.data, port = event.ports[0];
      if (data?.type !== "kept-page") return;
      if (typeof data.token !== "string" || !/^[a-f0-9]{32}$/.test(data.token) || typeof data.body !== "string" || typeof data.policy !== "string") { port?.postMessage({ held: false }); return; }
      event.waitUntil((async () => {
        const key = await digest(`${data.policy}\n${data.body}`), needed = data.body.length + data.policy.length;
        const reserved = !pages.has(key) && await reserve(needed);
        if (tokens.has(data.token) || !pages.has(key) && !reserved) { if (reserved) unreserve(needed); port?.postMessage({ held: false }); return; }
        let page = pages.get(key);
        // Held meanwhile under another token: the one copy is shared.
        if (page) { if (reserved) unreserve(needed); }
        else pages.set(key, page = { body: data.body, policy: data.policy, size: needed, frames: 0 });
        page.frames++;
        tokens.set(data.token, { key, timer: setTimeout(() => release(data.token), 60_000) });
        port?.postMessage({ held: true });
      })().catch(() => port?.postMessage({ held: false })));
    });
    self.addEventListener("fetch", event => {
      const url = new URL(event.request.url);
      if (url.origin !== self.location.origin || !url.pathname.startsWith("/kept/")) return;
      const token = /^\/kept\/frame\/([a-f0-9]{32})$/.exec(url.pathname)?.[1], page = token ? release(token) : undefined;
      event.respondWith(page && event.request.method === "GET" && sandboxed(page.policy) ? answer(page.body, page.policy) : answer(keptFixed.page, keptFixed.policy));
    });
  }
  self.addEventListener("message", event => {
    if (event.data?.type !== "offline-page") return;
    event.waitUntil((async () => {
      if (event.data.drop) { await caches.delete("ox-offline"); return; }
      const cache = await caches.open("ox-offline"), kept = await cache.match("/offline.html");
      if (kept && event.data.build && kept.headers.get("x-openox-build") === event.data.build) return;
      const response = await fetch("/offline.html", { cache: "no-store", credentials: "same-origin" });
      if (response.ok) await cache.put("/offline.html", response);
      else if (response.status === 404) await cache.delete("/offline.html");
    })().catch(() => {}));
  });
  self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.mode !== "navigate" || request.method !== "GET" || new URL(request.url).pathname.startsWith("/api/")) return;
    if (keptPages && new URL(request.url).pathname.startsWith("/kept/")) return;
    event.respondWith((async () => {
      const network = fetch(request);
      const answered = await Promise.race([network.catch(() => null), new Promise(resolve => setTimeout(resolve, 8_000))]);
      if (answered) return answered;
      const kept = await caches.open("ox-offline").then(cache => cache.match("/offline.html"));
      return kept ?? network;
    })());
  });
}
