import { formDialog } from "./client";
import { h } from "./dom";
import { t, type StringKey } from "./i18n";

export type PhoneRoute = "tailnet" | "home" | "address" | "none";

/** Decision 0051: the public pairing page. The Host's invitation rides in the fragment, which browsers never send to the page's server. */
export const PAIR_PAGE = "https://ppanwin10.github.io/openox/pair";
/** What a pairing QR code holds: the invitation itself, or with the pairing page on, the page carrying it. */
export const pairQR = (link: string, page: boolean) => page ? `${PAIR_PAGE}#u=${encodeURIComponent(link)}` : link;
/** What the Host knows for the Tailscale setup steps: its own Tailscale address, loopback port and platform. */
export type PhoneSetup = { address: string | null; port: number | null; platform: string };

/** Decision 0047: what an iPhone needs in order to reach the address in a pairing code. */
export function phoneRoute(link: string): PhoneRoute {
  const host = new URL(link).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host.startsWith("127.")) return "none";
  const [a, b] = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.split(".").map(Number) : [];
  if (host.endsWith(".ts.net") || (a === 100 && b! >= 64 && b! <= 127)) return "tailnet";
  if (host.endsWith(".local") || a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return "home";
  return "address";
}

const step = (testID: string | null, heading: string, ...text: (string | HTMLElement | null)[]) =>
  h("li", { className: "phone-step", ...(testID ? { "data-testid": testID } : {}) }, h("strong", {}, heading), h("div", { className: "phone-step-text" }, ...text));

/** Decision 0047: how to put the Host computer and the iPhone on Tailscale, so OpenOx works away from home. */
export function tailscaleSetup(setup?: PhoneSetup) {
  const tool = setup?.platform === "darwin" ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : "tailscale";
  const command = `${tool} serve --bg ${setup?.port ?? 9876}`;
  const copy = h("button", { type: "button", className: "button secondary phone-copy", "data-testid": "phone-tailscale-copy",
    onclick: () => void navigator.clipboard.writeText(command).then(() => { copy.textContent = t("copied"); }, () => {}) }, t("copy"));
  // Only a tailnet address means this Host is already shared on Tailscale; another --url still gets the setup steps.
  const ready = setup?.address && phoneRoute(setup.address) === "tailnet" ? new URL(setup.address).host : null;
  const item = (title: StringKey, body: StringKey) => step(null, t(title), t(body));
  return h("div", { className: "phone-tailscale-body" },
    h("p", { className: "phone-guide-note" }, t("phoneTailscaleLead")),
    ready ? h("p", { className: "phone-guide-ready", "data-testid": "phone-tailscale-ready" }, t("phoneTailscaleReady", { address: ready })) : null,
    h("ol", { className: "phone-steps" },
      ready ? null : item("phoneTailscaleStep1", "phoneTailscaleStep1Body"),
      ready ? null : step(null, t("phoneTailscaleStep2"), t("phoneTailscaleStep2Body"),
        h("div", { className: "phone-command-row" }, h("code", { className: "phone-command", "data-testid": "phone-tailscale-command" }, command), copy),
        t("phoneTailscaleStep2After")),
      item("phoneTailscaleStep3", "phoneTailscaleStep3Body"),
      item("phoneTailscaleStep4", "phoneTailscaleStep4Body")),
    h("p", { className: "phone-guide-note" }, t("phoneTailscaleFooter")));
}

export const openTailscaleGuide = (setup?: PhoneSetup) =>
  formDialog({ title: t("phoneTailscaleSummary"), testID: "tailscale-sheet", confirm: t("ok"), cancel: false, content: tailscaleSetup(setup) });

function tailscaleDisclosure(setup?: PhoneSetup, open = false) {
  return h("details", { className: "phone-tailscale", "data-testid": "phone-tailscale", open },
    h("summary", {}, t("phoneTailscaleSummary")), tailscaleSetup(setup));
}

/** App-first steps shown next to a pairing QR code; `link` is null when no address a phone can use exists. */
export function phoneGuide(link: string | null, setup?: PhoneSetup, page = false) {
  const route = link ? phoneRoute(link) : "none";
  if (route === "none") {
    return h("div", { className: "phone-guide", "data-testid": "phone-guide-none", role: "note" },
      h("p", { className: "phone-guide-title" }, t("phoneNoAddressTitle")),
      h("p", { className: "phone-guide-note" }, t("phoneNoAddressBody")),
      tailscaleDisclosure(setup, true));
  }
  const [title, body] = route === "tailnet" ? ["phoneStepTailscale", "phoneStepTailscaleBody"] as const
    : route === "home" ? ["phoneStepWifi", "phoneStepWifiBody"] as const : ["phoneStepAddress", "phoneStepAddressBody"] as const;
  const reach = step("phone-step-reach", t(title), t(body, { address: new URL(link!).host }));
  reach.dataset.route = route;
  return h("div", { className: "phone-guide", "data-testid": "phone-guide" },
    h("p", { className: "phone-guide-title" }, t("phoneGuideTitle")),
    h("ol", { className: "phone-steps" },
      step("phone-step-app", t("phoneStepApp"), t("phoneStepAppBody")),
      reach,
      step("phone-step-scan", t("phoneStepScan"), t("phoneStepScanBody"))),
    route === "home" ? h("p", { className: "phone-guide-note", "data-testid": "phone-home-only" }, t("phoneHomeOnly")) : null,
    route === "home" ? tailscaleDisclosure(setup) : null,
    h("p", { className: "phone-guide-note", "data-testid": "phone-camera-note" }, t(page ? "phonePageNote" : "phoneCameraNote")));
}
