import { api, toast } from "./client";
import { h, loader } from "./dom";
import { t } from "./i18n";

export type BrowserReview = { scope: { connection: string; device: string; epoch: number }; revision: string };
export type BrowserOptions = { live(): boolean; refresh(): void; current?(scope: BrowserReview["scope"]): boolean };

export function browserPreference<T extends { review?: BrowserReview }>(path: string, options: BrowserOptions, valid: (row: T) => boolean) {
  const active = (review?: BrowserReview) => !!review?.scope && options.live() && options.current?.(review.scope) &&
    /^[a-f0-9]{64}$/.test(review.revision);
  const receive = async (json?: object) => {
    const row = await api<T>(path + "?review=1", { live: true, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(12_000), ...(json ? { method: "PATCH", json } : {}) });
    if (!active(row?.review) || !valid(row)) throw new Error(t("museReadFailed"));
    return row;
  };
  const read = () => options.current ? receive() : api<T>(path);
  const change = async (original: T, fields: object, applied: (row: T) => boolean) => {
    if (!active(original.review)) throw new Error(t("pfDefaultSaveUnknown"));
    const saved = await receive({ review: original.review, ...fields });
    if (saved.review?.revision === original.review?.revision || !applied(saved)) throw new Error(t("pfDefaultSaveUnknown"));
    const current = await receive();
    if (current.review?.revision !== saved.review?.revision || !applied(current)) throw new Error(t("pfDefaultSaveUnknown"));
  };
  return { read, change };
}

export async function saveBrowserChoice(page: HTMLElement, options: BrowserOptions, save: () => Promise<void>) {
  if (!options.live() || page.hasAttribute("data-browser-hold")) return;
  const opener = document.activeElement instanceof HTMLInputElement && page.contains(document.activeElement) ? document.activeElement : null;
  page.setAttribute("data-browser-hold", "");
  page.setAttribute("aria-busy", "true");
  const status = h("div", { className: "browser-choice-status", role: "status", tabindex: -1 }, loader(16), t("dialogSubmitting"));
  page.prepend(status);
  if (opener) status.focus({ preventScroll: true });
  page.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button,input").forEach(node => { node.disabled = true; });
  const refresh = () => {
    if (opener && status.contains(document.activeElement)) {
      opener.disabled = false;
      opener.focus({ preventScroll: true });
    }
    page.removeAttribute("data-browser-hold");
    if (options.live()) options.refresh();
  };
  try {
    await save();
    if (options.live()) { toast(t("saved")); refresh(); }
  } catch {
    if (!options.live()) return;
    page.removeAttribute("aria-busy");
    const check = h("button", { type: "button", className: "button secondary", "data-testid": "browser-setting-check", onclick: refresh }, t("feedCheckRun"));
    status.replaceChildren(h("span", { role: "alert" }, t("pfDefaultSaveUnknown")), check);
    if (document.activeElement === status || page.contains(document.activeElement) || document.activeElement === document.body) check.focus();
  }
}
