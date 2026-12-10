import { api, APIError, sheet, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";

/** Decisions 0087 and 0089: the sheets for adding a model by signing in to an account, or with a free Gemini key. */
export type SignInView = { session: string; provider: string; state: "waiting" | "signedIn" | "failed" | "cancelled"; authUrl: string | null; opened: boolean; needsCode: boolean;
  replaces: "key" | null; code?: string; reason?: string;
  /** Decision 0091: a sign-in that asks the person to type a code at the provider's own page (GitHub Copilot); `expiresIn` is the seconds left. */
  device?: { code: string; uri: string; expiresIn: number } };
export type LocalServer = { id: string; name: string; baseUrl: string; models: string[]; connected: boolean };
export type Revocation = "confirmed" | "pending" | "notOffered";

const base = "/api/settings/providers";
const pollMs = 700;
const lostAfter = 30;

/** What a provider's sign-in is called to a person: OpenAI's account sign-in is ChatGPT's. */
export const accountName = (provider: { id: string; name: string }) => provider.id === "openai" ? "ChatGPT" : provider.name;
/** The accounts a person is most likely to have come first; one the page does not know yet follows. */
const accountOrder = ["openai", "github-copilot", "openrouter"];
export const accountRank = (provider: { id: string }) => { const at = accountOrder.indexOf(provider.id); return at < 0 ? accountOrder.length : at; };
/** Decision 0091: GitHub Copilot signs in with a code typed at GitHub, so it needs no browser on the computer and works the same from any device. */
export const deviceSignIn = (providerId: string) => providerId === "github-copilot";

/** What went wrong, in plain words; the provider's own text only when nothing plainer is known. */
export function signInReason(view: Pick<SignInView, "code" | "reason" | "provider">) {
  switch (view.code) {
    case "noPlanUsage": return t("acctNoPlan");
    case "declined": return t("acctDeclined");
    case "portInUse": return t("acctPortInUse");
    case "timeout": return t(deviceSignIn(view.provider) ? "acctCodeExpired" : "acctTimeout");
    case "noCopilot": return t("acctNoCopilot");
    case "noModels": return t("acctNoModels");
    case "unreachable": return t("acctUnreachable");
    default: return t("acctFailed", { reason: hostText(view.reason ?? "") });
  }
}

async function clipboardText() {
  try { return (await navigator.clipboard.readText()).trim(); } catch { return ""; }
}

const closeButton = (testID: string, close: () => void) =>
  h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": testID, onclick: close }, icon("close", 20));

export function openSignInSheet(options: { provider: string; name: string; uses: string; replaces: string | null; onComputer: boolean; done(): void | Promise<void> }) {
  let session: SignInView | null = null, stage: "before" | "starting" | "waiting" | "failed" = "before", failure = "", finished = false, lost = 0, lasts = 15;
  let timer: ReturnType<typeof setTimeout> | undefined, paste: HTMLElement | undefined;
  const device = deviceSignIn(options.provider);
  const panel = h("div", { className: "sheet-body signin-body", "data-testid": "signin-panel", "aria-live": "polite" });
  const cancel = async () => {
    clearTimeout(timer);
    if (session?.state === "waiting") await api(`${base}/sign-in/${session.session}`, { method: "DELETE" }).catch(() => {});
  };
  const view = sheet({ testID: "signin-sheet", className: "signin-sheet", label: t("acctTitle", { name: options.name }), canClose: async () => { if (!finished) await cancel(); return true; } });
  const closing = () => { clearTimeout(timer); void view.attempt(); };
  const fail = (text: string, next: SignInView | null = session) => { clearTimeout(timer); stage = "failed"; failure = text; session = next; render(); };
  const finish = async () => {
    finished = true; clearTimeout(timer);
    view.close();
    toast(t("acctDone", { name: options.name }));
    await options.done();
  };
  const poll = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!view.open() || !session || finished) return;
      let next: SignInView;
      try { next = await api<SignInView>(`${base}/sign-in/${session.session}`); }
      catch (error) {
        if (!view.open() || finished) return;
        if (error instanceof APIError && error.status === 404) { fail(hostText(error.message)); return; }
        if (++lost >= lostAfter) { fail(t("acctLost")); return; }
        poll(); return;
      }
      if (!view.open() || finished) return;
      lost = 0;
      if (next.state === "signedIn") { await finish(); return; }
      if (next.state !== "waiting") { fail(signInReason(next), next); return; }
      session = next;
      if (paste) paste.hidden = !next.needsCode;
      poll();
    }, pollMs);
  };
  const start = async () => {
    stage = "starting"; render();
    let started: SignInView;
    try { started = await api<SignInView>(`${base}/${encodeURIComponent(options.provider)}/sign-in`, { method: "POST", json: {} }); }
    catch (error) { if (view.open()) fail(t("acctFailed", { reason: error instanceof Error ? hostText(error.message) : "" }), null); return; }
    session = started;
    if (started.device) lasts = Math.max(1, Math.round(started.device.expiresIn / 60));
    if (!view.open()) { await cancel(); return; }
    if (started.state === "signedIn") { await finish(); return; }
    if (started.state !== "waiting") { fail(signInReason(started), started); return; }
    stage = "waiting"; render(); poll();
  };
  const copyLink = async (link: string, field: HTMLInputElement) => {
    try { await navigator.clipboard.writeText(link); toast(t("acctLinkCopied")); }
    catch { field.focus(); field.select(); }
  };
  /** Decision 0091: the code is typed at GitHub on the device in hand, so nothing is opened for the person. */
  const codeStage = (live: { code: string; uri: string }) => {
    const code = h("p", { className: "signin-code", "data-testid": "signin-code" }, live.code);
    const copy = async () => {
      try { await navigator.clipboard.writeText(live.code); toast(t("acctCodeCopied")); }
      catch { const range = document.createRange(); range.selectNodeContents(code); getSelection()?.removeAllRanges(); getSelection()?.addRange(range); }
    };
    return [h("p", { role: "status", "data-testid": "signin-waiting" }, t("acctCodeTitle")), code,
      h("div", { className: "dialog-actions start" },
        h("button", { type: "button", className: "button primary", "data-testid": "signin-open-github", "data-autofocus": "", onclick: () => { window.open(live.uri, "_blank", "noopener"); } }, t("acctOpenGitHub")),
        h("button", { type: "button", className: "button secondary", "data-testid": "signin-copy-code", onclick: () => void copy() }, t("acctCopyCode"))),
      h("p", { className: "signin-note", "data-testid": "signin-steps" }, t("acctCodeSteps")),
      h("p", { className: "signin-note", "data-testid": "signin-lasts" }, t("acctCodeLasts", { minutes: lasts }))];
  };
  const trouble = (live: SignInView) => {
    const link = h("input", { className: "field", readonly: true, value: live.authUrl ?? "", "aria-label": t("acctLink"), "data-testid": "signin-link",
      onfocus: (event: Event) => (event.currentTarget as HTMLInputElement).select() }) as HTMLInputElement;
    const address = h("input", { className: "field", placeholder: "http://127.0.0.1:…", "aria-label": t("acctAddress"), autocomplete: "off", autocapitalize: "off", spellcheck: "false",
      "data-testid": "signin-address" }) as HTMLInputElement;
    const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "signin-address-error" });
    const finishButton = h("button", { type: "button", className: "button primary small", "data-testid": "signin-finish" }, t("acctFinish")) as HTMLButtonElement;
    finishButton.addEventListener("click", async () => {
      error.hidden = true; finishButton.disabled = true;
      try { session = await api<SignInView>(`${base}/sign-in/${live.session}/code`, { method: "POST", json: { value: address.value } }); poll(); }
      catch (failed) { error.textContent = failed instanceof Error ? hostText(failed.message) : ""; error.hidden = false; }
      finally { finishButton.disabled = false; }
    });
    paste = h("div", { className: "stack", hidden: !live.needsCode, "data-testid": "signin-paste" }, h("span", { className: "label" }, t("acctAddress")), address, error,
      h("div", { className: "dialog-actions" }, finishButton));
    return h("details", { className: "signin-trouble", "data-testid": "signin-trouble", ...(live.opened ? {} : { open: true }) },
      h("summary", {}, t("acctTrouble")),
      h("div", { className: "signin-trouble-body" }, h("p", {}, t("acctTroubleBody")),
        h("div", { className: "stack" }, h("span", { className: "label" }, t("acctLink")), link,
          h("div", { className: "dialog-actions" }, h("button", { type: "button", className: "button secondary small", "data-testid": "signin-copy", onclick: () => void copyLink(live.authUrl ?? "", link) }, t("acctCopyLink")),
            options.onComputer ? h("button", { type: "button", className: "button secondary small", "data-testid": "signin-open-again",
              onclick: () => { if (live.authUrl) window.open(live.authUrl, "_blank", "noopener"); } }, t("acctOpenAgain")) : null)), paste));
  };
  const render = () => {
    const cancelButton = (label = t("cancel"), focus = false) => h("button", { type: "button", className: "button secondary", "data-testid": "signin-cancel", onclick: closing, ...(focus ? { "data-autofocus": "" } : {}) }, label);
    paste = undefined;
    if (stage === "before" || stage === "starting") {
      const notes = [options.uses ? h("p", { "data-testid": "signin-uses" }, options.uses) : null,
        options.replaces ? h("p", { "data-testid": "signin-replaces" }, t("acctReplaces", { name: options.replaces })) : null];
      panel.replaceChildren(...notes.filter(note => note !== null),
        h("div", { className: "dialog-actions" }, cancelButton(),
          h("button", { type: "button", className: "button primary", "data-testid": "signin-continue", "data-autofocus": "", disabled: stage === "starting", onclick: () => void start() },
            t(options.onComputer || device ? "acctContinue" : "acctContinueOnComputer"))));
    } else if (stage === "waiting" && session) {
      panel.replaceChildren(...(session.device ? codeStage(session.device) : [h("p", { role: "status", "data-testid": "signin-waiting" }, t(options.onComputer ? "acctWaitingHere" : "acctWaitingDevice")), trouble(session)]),
        h("div", { className: "dialog-actions" }, cancelButton(t("cancel"), !session.device)));
    } else {
      panel.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "signin-error" }, failure),
        h("div", { className: "dialog-actions" }, cancelButton(t("close")),
          h("button", { type: "button", className: "button primary", "data-testid": "signin-retry", "data-autofocus": "",
            onclick: () => { stage = "before"; failure = ""; session = null; lost = 0; void start(); } }, t("acctTryAgain"))));
    }
    panel.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
  };
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("acctTitle", { name: options.name })),
    h("div", { className: "sheet-tools" }, closeButton("signin-close", closing))), panel);
  render();
  return view;
}

/** Decision 0089: a free Gemini key, step by step; the Host checks it with Google before it is saved. */
export function openGeminiSheet(options: { done(): void | Promise<void> }) {
  const view = sheet({ testID: "gemini-sheet", className: "signin-sheet", label: t("geminiTitle") });
  const key = h("input", { className: "field", type: "password", placeholder: "AIza…", "aria-label": t("geminiKeyLabel"), autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    "data-testid": "gemini-key" }) as HTMLInputElement;
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "gemini-error" });
  const save = h("button", { type: "button", className: "button primary", "data-testid": "gemini-save" }, t("save")) as HTMLButtonElement;
  const submit = async () => {
    const value = key.value.trim();
    if (!value) { error.textContent = t("apiKeyRequired"); error.hidden = false; key.focus(); return; }
    error.hidden = true; save.disabled = true;
    try {
      await api("/api/settings/providers/google/key", { method: "PUT", json: { key: value } });
      view.close();
      toast(t("keySaved"));
      await options.done();
    } catch (failure) {
      const code = failure instanceof APIError ? failure.code : undefined;
      error.textContent = code === "key_rejected" ? t("geminiRejected") : code === "key_unverified" ? t("geminiUnverified") : failure instanceof Error ? hostText(failure.message) : "";
      error.hidden = false; save.disabled = false;
    }
  };
  save.addEventListener("click", () => void submit());
  key.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); void submit(); } });
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("geminiTitle")),
    h("div", { className: "sheet-tools" }, closeButton("gemini-close", () => void view.attempt()))),
    h("div", { className: "sheet-body signin-body" },
      h("p", {}, t("geminiStep1")),
      h("div", { className: "dialog-actions start" }, h("button", { type: "button", className: "button secondary", "data-testid": "gemini-open",
        onclick: () => { window.open("https://aistudio.google.com/apikey", "_blank", "noopener"); } }, t("geminiOpen"))),
      h("p", {}, t("geminiStep2")),
      h("div", { className: "stack" }, h("span", { className: "label" }, t("geminiKeyLabel")), key,
        h("div", { className: "dialog-actions start" }, h("button", { type: "button", className: "button secondary small", "data-testid": "gemini-paste", onclick: async () => {
          const text = await clipboardText();
          if (text) key.value = text;
          key.focus();
        } }, t("geminiPaste")))),
      error, h("p", { className: "signin-note", "data-testid": "gemini-note" }, t("geminiNote")),
      h("div", { className: "dialog-actions" }, h("button", { type: "button", className: "button secondary", "data-testid": "gemini-cancel", onclick: () => void view.attempt() }, t("cancel")), save)));
  key.focus();
  return view;
}
