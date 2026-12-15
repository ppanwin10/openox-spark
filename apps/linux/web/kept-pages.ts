/** Decision 0107 (0105, step 2, 2d-1): a Space's page kept on this device, shown without the Host. In a browser that keeps everything it runs in place: the page
 * hands it to its worker under a one-time address and frames that address (offline-copy.ts keeps it, file-viewer.ts frames it); its line says where it's from.
 * Where it can't run (the apps until their own viewer, a worker gone), and in a preview, the Space shows a tile. */
import type { Space } from "@openox/agent/linux";
import { nativeShell } from "./client";
import { clock } from "./connection-ui";
import { h, icon } from "./dom";
import { spacedLatin, t, type StringKey } from "./i18n";
import { keptPageTile } from "./offline-copy";

let machine = (): "mac" | "computer" => "mac", showsNow = () => true;
/** The Host's computer as the person knows it (a Mac, or another computer). */
export function keptMachine(get: () => "mac" | "computer") { machine = get; }
/** Whether a kept page shows now: not while the page waits a moment for the Host as it opens from the copy. */
export function keptWhen(now: () => boolean) { showsNow = now; }
export const keptNow = () => showsNow();
/** This device as a line names it: the apps by their platform, a browser as a device. */
const device = () => {
  const platform = nativeShell()?.platform;
  return platform === "macos" ? "Mac" : platform === "ios" ? /iPad/.test(navigator.userAgent) ? "iPad" : "iPhone" : t("connDeviceDevice");
};
const say = (key: StringKey, values: Record<string, string> = {}) =>
  spacedLatin(t(key, { machine: t(machine() === "mac" ? "connMachineMac" : "connMachineComputer"), device: device(), ...values }));
/** What a kept page is told of a call that needs the Host. */
export const keptNeedsHost = () => say("keptNeedsHost");

/** A policy that sandboxes the page without its origin, as the worker checks it too: only such a page's frame is made without the sandbox attribute. */
const sandboxes = (policy: string) => policy.split(";").map(part => part.trim().toLowerCase()).some(part => part === "sandbox" || part.startsWith("sandbox "))
  && !/allow-same-origin/i.test(policy);
/** The kept page handed to the worker under a one-time address (each frame its own; the worker holds one copy of a page for all of them): the address's token
 * once the worker says it holds it, or null when no worker here holds kept pages (the apps until their own viewer, a browser whose worker is gone), its policy
 * isn't one it would answer under, or there's no room for it now. */
export async function holdKeptPage(body: string, policy: string): Promise<string | null> {
  if (nativeShell() || !("serviceWorker" in navigator) || !sandboxes(policy)) return null;
  const worker = (await navigator.serviceWorker.getRegistration("/").catch(() => undefined))?.active;
  if (!worker || new URL(worker.scriptURL).searchParams.get("kept") !== "1") return null;
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const held = await new Promise<boolean>(resolve => {
    const channel = new MessageChannel(), timer = setTimeout(() => resolve(false), 5_000);
    channel.port1.onmessage = event => { clearTimeout(timer); resolve((event.data as { held?: unknown } | null)?.held === true); };
    worker.postMessage({ type: "kept-page", token, body, policy }, [channel.port2]);
  });
  return held ? token : null;
}

/** The line above a kept page: kept here, when it was read, and that changes need the Host; once it's back, that it is, with Show live. */
export function keptLine(at: number, showLive: () => void) {
  const words = h("span", { className: "kept-line-words" });
  const live = h("button", { type: "button", className: "button secondary small", "data-testid": "kept-show-live", hidden: true, onclick: showLive }, t("keptShowLive"));
  const element = h("div", { className: "kept-line", role: "status", "data-testid": "kept-line" }, icon("clock", 15), words, live);
  const back = (on: boolean) => {
    words.textContent = on ? say("keptBack") : say("keptLine", { time: clock(at) });
    live.hidden = !on;
    element.toggleAttribute("data-back", on);
  };
  back(false);
  return { element, back };
}

/** A Space's tile where its page would be: its mark (kept with its page; a globe without one), its name, and a line. `waiting`: the line says when it will be
 * available, as the connection changes. */
export function keptTile(name: string, line: string, waiting: boolean, mark: Blob | null = null) {
  const art = h("span", { className: "kept-tile-mark", "aria-hidden": "true" }, icon("globe", 28));
  if (mark) showMark(art, mark);
  return h("div", { className: "kept-tile", "data-testid": "kept-tile", ...waiting ? { "data-needs-host": line } : {} },
    art, h("strong", { className: "kept-tile-name" }, name), h("span", { className: "kept-tile-line", ...waiting ? { "data-needs-host-words": "" } : {} }, line));
}
/** The mark as kept, drawn from memory (its address let go once it's drawn), or the globe when it can't be drawn. */
function showMark(holder: HTMLElement, mark: Blob) {
  const address = URL.createObjectURL(mark), image = h("img", { className: "kept-tile-art", alt: "", decoding: "async", draggable: "false", src: address });
  image.addEventListener("load", () => URL.revokeObjectURL(address), { once: true });
  image.addEventListener("error", () => { URL.revokeObjectURL(address); image.replaceWith(icon("globe", 28)); }, { once: true });
  holder.replaceChildren(image);
}

/** A Space's preview without the Host: its tile, nothing running; with its mark and when its page was kept here, or else when it will be available. */
export function previewTile(space: Pick<Space, "name" | "entryPath">, waiting: string) {
  const tile = keptTile(space.name, waiting, true);
  if (space.entryPath) void keptPageTile(space.entryPath).then(kept => {
    const words = tile.querySelector<HTMLElement>(".kept-tile-line"), art = tile.querySelector<HTMLElement>(".kept-tile-mark");
    if (!kept || !words) return;
    tile.removeAttribute("data-needs-host");
    words.removeAttribute("data-needs-host-words");
    words.textContent = say("keptTileTime", { time: clock(kept.at) });
    if (kept.mark && art) showMark(art, kept.mark);
  }, () => {});
  return tile;
}
