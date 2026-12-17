import type { Browser, BrowserContext, Page } from "playwright-core";

/**
 * Decision 0116 (shared with the capture browser, decision 0113 §5): how a Host browser that runs a page's script is started so that nothing the page does reaches the network or the rest of the computer. A request the page makes is refused by the
 * context's own routing; these hold what the routing cannot see, the connections the browser opens by itself (a navigation, a window, a frame, a form, a preconnect, a prerender, a ping, a beacon, WebRTC):
 * TCP goes to a proxy that is not there, loopback and the local network included; WebRTC sends no UDP of its own; and no host name is looked up (a name a page puts in a WebRTC server is resolved by the browser outside
 * the proxy and the routing, which would carry data out in the name). The resolver rule says "not found" with the token the browser knows for it, ^NOTFOUND: with any other word the browser hands a name under .local
 * to multicast DNS, which sends it out in UDP on the local network. The speech API is switched off (a page could make the computer speak, outside the browser's own audio, which being muted does not reach): speech synthesis and the
 * prefixed recognition are gone from the page, a frame and a window; the unprefixed SpeechRecognition stays defined in this Chromium, and what holds it is that a page is never granted the microphone (start() ends in "not-allowed").
 * The Host's own interactive browser (browser/manager.ts) holds the first two the same way. The browser being offline is a further layer for some of this.
 * On macOS the browser also runs in its own sandbox, which a page that took over its renderer would have to get out of; it starts there without privileges. Elsewhere it does not (a Host in a container or run as root often cannot start it).
 * A caller spreads the whole result into its launch options; an `args` of its own beside it would replace the rules (the RO tests, and CAP-04b, CAP-04e and CAP-04f for the capture browser, see it if one does).
 */
export const offlineLaunch = () => ({
  proxy: { server: "http://127.0.0.1:1", bypass: "<-loopback>" },
  args: ["--webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ^NOTFOUND , EXCLUDE 127.0.0.1", "--disable-speech-api"],
  chromiumSandbox: process.platform === "darwin" });

/**
 * A browser lets one navigation to another program's scheme (mailto:, a calendar, a shortcut, anything a program registers) start that program without a user gesture, once in each browser process, and once more after each
 * real user gesture (a click the Host makes for the page is one; a script cannot make one): a page that went there with a script would start it on this computer. This spends that one with a navigation of its own, in a context
 * that is thrown away, to a scheme nothing registers; after it each one needs a gesture (the browser says "Not allowed to launch ... because a user gesture is required"). Called once, before the context the page runs in is made, by
 * every caller that takes `offlineLaunch()`, and again by one that clicks for the page, after each click. A launch inside a click's own gesture (the page's handler for the click, for about five seconds) is not covered: the click
 * was the caller's choice.
 */
export async function holdExternalLaunches(browser: Browser) {
  const spare = await browser.newContext({ offline: true });
  try { await (await spare.newPage()).goto("ox-held-launch:spent", { timeout: 5_000 }).catch(() => {}); } finally { await spare.close().catch(() => {}); }
}

/**
 * A page's download is written by the browser itself, as a hidden temp file in the person's Downloads folder, before it is refused or cancelled; neither refusing downloads (`acceptDownloads: false`), Playwright's `downloadsPath`,
 * the profile's download folder nor another HOME moves it in this Chromium (each tried), and a browser that is closed while one is being written (it waits on it for thirty seconds first) leaves the file there. A page whose windows
 * each download a big file can fill the folder. So every download of every window is cancelled the moment it begins, and `settle()` closes the windows (nothing can start another) and waits for the cancels before the browser is closed.
 * Called with the context before its first page is made; `settle()` before `browser.close()` (it gives up after `limitMs`). `onDownload` hears of each download as it begins (the capture notes it).
 */
export function holdDownloads(context: BrowserContext, onDownload?: () => void) {
  const pending = new Set<Promise<unknown>>();
  let started = 0;
  const watch = (page: Page) => page.on("download", download => {
    started++;
    onDownload?.();
    const cancelled: Promise<unknown> = download.cancel().catch(() => {}).finally(() => pending.delete(cancelled));
    pending.add(cancelled);
  });
  for (const page of context.pages()) watch(page);
  context.on("page", watch);
  return {
    async settle(limitMs = 3_000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const work = (async () => {
        while (!stopped) {
          for (const page of context.pages()) {
            if (stopped) return;
            await page.close({ runBeforeUnload: false }).catch(() => {});
          }
          await Promise.allSettled([...pending]);
          if (stopped) return;
          const before = started;
          await Bun.sleep(50);
          if (before === started && !pending.size && !context.pages().length) return;
        }
      })();
      await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, limitMs); })]).finally(() => {
        stopped = true;
        clearTimeout(timer);
      });
    } };
}
