import { api, APIError, nativeShell, returnFocus } from "./client";
import { h, icon } from "./dom";
import { locale, t } from "./i18n";
import { automaticSpeech, localSpeech, recognizer, refusedSpeech, type Recognition, type SpeechChoice } from "./local-speech";
import { claimMicrophone } from "./voice";
import { checkedSpeech, foregroundConversation, localOutput, sameSpeechTarget, speechBinding, type SpeechReceipt, type SpeechTarget } from "./live-talk";
import type { ModelChoice } from "./settings";

type Receipt = SpeechReceipt & { title: string; host: string };
let current: { root: HTMLElement; close(): void; interrupt(): void } | undefined;

export function closeTalk(within?: HTMLElement) {
  if (current && (!within || within.contains(current.root))) current.close();
}
export function interruptTalk() { current?.interrupt(); }
export const talkAvailable = () => document.documentElement.hasAttribute("data-voice-steer")
  && !document.documentElement.hasAttribute("data-host-away") && window.isSecureContext && !document.hidden;

type FirstChat = { title: string; host: string; reserve(): Promise<number | null> };
export type WatchTalk = { chat: number; task: string; viewer: string; title: string; host: string; confirm: boolean };

async function watchedTarget(watch: WatchTalk): Promise<SpeechTarget | undefined> {
  const view = await api<{ busy: boolean; queueTarget?: string; pendingPrompt?: unknown; modelChanged?: boolean;
    summary: { id: number; title: string; mainChat?: boolean; model?: ModelChoice; temporary?: boolean; archived?: boolean; background?: boolean } }>(
    `/api/conversations/${watch.chat}`, { live: true, signal: AbortSignal.timeout(5000) });
  const { summary } = view;
  if (!view.busy || view.pendingPrompt || view.modelChanged || view.queueTarget !== watch.task || summary.id !== watch.chat ||
    summary.archived || summary.temporary || summary.background || !summary.model?.connectionId ||
    (summary.mainChat ? t("museMainChat") : summary.title) !== watch.title) return;
  const { provider, connectionId, modelId, thinkingLevel } = summary.model;
  return { chat: watch.chat, task: watch.task, viewer: watch.viewer, title: watch.title, model: { provider, connectionId, modelId, thinkingLevel }, activity: null };
}

export async function openTalk(parent: HTMLElement, destination?: number | FirstChat | WatchTalk, guide?: (label: string) => void, displayed?: () => SpeechTarget | undefined) {
  if (!talkAvailable() || !parent.isConnected) return;
  if (current) { current.root.querySelector<HTMLElement>("textarea:not([hidden]),button")?.focus(); return; }
  const watch = typeof destination === "object" && "viewer" in destination ? destination : undefined;
  const chat = typeof destination === "object" && "viewer" in destination ? undefined : destination;
  let checked: SpeechTarget | undefined;
  const before = document.activeElement, lifetime = new AbortController(), options = { signal: lifetime.signal };
  const title = h("strong", { className: "talk-title" }, t("talk"));
  const status = h("p", { role: "status", "data-testid": "talk-status" }, t("previewLoading"));
  const words = h("textarea", { rows: 2, hidden: true, maxLength: 4000, "aria-label": t("talkReview"), "data-testid": "talk-words" });
  const actions = h("div", { className: "talk-actions" });
  const button = (id: string, label: string, run: () => void, primary = false) =>
    h("button", { type: "button", className: `button ${primary ? "primary" : "secondary"}`, "data-testid": `talk-${id}`, onclick: run }, label);
  const closeButton = h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "talk-close",
    onclick: () => close() }, icon("close", 18));
  let conversation: ReturnType<typeof foregroundConversation> | undefined;
  const stopButton = button("stop-task", t("browserStopTask"), () => void (conversation ? conversation.stop() : stopTask()));
  stopButton.hidden = true;
  const root = h("section", { className: "talk-strip", role: "region", "aria-label": t("talk"), "data-testid": "talk-strip" },
    h("div", { className: "talk-heading" }, icon("mic", 17), title, stopButton, closeButton), status, words, actions);
  let turn: Receipt | undefined, timer: ReturnType<typeof setTimeout> | undefined, poll: ReturnType<typeof setTimeout> | undefined;
  const trial = localSpeech();
  let recognition: Recognition | undefined, release: (() => void) | undefined, asksItself = false;
  let submitted = false, stopping = false, revision = 0;
  const live = () => current?.root === root && root.isConnected && !lifetime.signal.aborted;
  const path = (ticket: Receipt) => `/api/talk/${encodeURIComponent(ticket.id)}`;
  const cancel = (ticket: Receipt) => api<Receipt>(path(ticket), { method: "DELETE", live: true, keepalive: true });
  function cut(abort = true) {
    clearTimeout(timer);
    const mic = recognition;
    recognition = undefined;
    release?.(); release = undefined;
    if (!mic) return;
    mic.onstart = mic.onresult = mic.onend = mic.onerror = null;
    if (abort) mic.abort();
  }
  function close() {
    if (lifetime.signal.aborted) return;
    lifetime.abort(); clearTimeout(poll); cut();
    conversation?.end();
    current = undefined;
    root.remove();
    if (turn && !submitted && turn.state === "ready") void cancel(turn).catch(unconfirmed);
    if (!document.hidden && before instanceof HTMLElement && before.isConnected) returnFocus(before);
  }
  function state(next: string, text: string, ...buttons: HTMLElement[]) {
    root.dataset.state = next;
    status.textContent = text;
    actions.replaceChildren(...buttons);
  }
  function interrupt() {
    if (conversation || words.hidden || !turn || stopping || !live()) { close(); return; }
    revision++;
    clearTimeout(poll);
    cut();
    if (submitted) unconfirmed();
    else state("review", t("talkUnsent"));
  }
  function unconfirmed() {
    if (!live()) return;
    cut();
    if (!submitted) { state("review", t("talkChanged")); return; }
    state("unknown", t("talkUnknown"), button("check", t("mrCheckResult"), () => void check()));
  }
  function refresh(ticket: Receipt) {
    if (!live() || stopping || !turn) return;
    if (ticket.id !== turn.id || ticket.chat !== turn.chat || checked && !checkedSpeech(ticket, checked, false)) { unconfirmed(); return; }
    turn = ticket;
    clearTimeout(poll);
    if (ticket.state === "ready" && !submitted) {
      poll = setTimeout(() => void check(), 1500);
      return;
    }
    cut();
    if (ticket.state === "waiting" || ticket.state === "sending") {
      if (ticket.state !== root.dataset.state) state(ticket.state, t("talkWaiting"),
        ...ticket.state === "waiting" ? [button("withdraw", t("talkWithdraw"), () => void withdraw(ticket))] : []);
      poll = setTimeout(() => void check(), 500);
    } else if (ticket.state === "read" || ticket.state === "sent") {
      words.hidden = true;
      state(ticket.state, t(ticket.state === "read" ? "talkRead" : "talkSent"));
    } else if (ticket.state === "cancelled" || ticket.state === "review") {
      words.readOnly = false;
      state(ticket.state, t(ticket.state === "cancelled" ? "talkCancelled" : "talkChanged"));
    } else unconfirmed();
  }
  async function check() {
    if (!turn || !live()) return;
    const at = ++revision;
    try {
      const receipt = await api<Receipt>(path(turn), { live: true, signal: AbortSignal.timeout(5000) });
      if (at === revision) refresh(receipt);
    } catch { if (at === revision) unconfirmed(); }
  }
  async function withdraw(ticket: Receipt) {
    revision++; clearTimeout(poll);
    state("checking", t("previewLoading"));
    try { refresh(await cancel(ticket)); } catch { await check(); }
  }
  async function stopTask() {
    if (!turn || watch || turn.target !== "task" || stopping || !live()) return;
    revision++; stopping = true; stopButton.hidden = true;
    clearTimeout(poll); cut();
    state("stopping", t("talkStopping"));
    try {
      const result = await api<{ stopped: boolean }>(`${path(turn)}/stop`, { method: "POST", json: { version: 1 }, live: true, signal: AbortSignal.timeout(10_000) });
      if (live()) state(result.stopped ? "stopped" : "unknown", t(result.stopped ? "talkStopped" : "talkStopUnknown"));
    } catch { if (live()) state("unknown", t("talkStopUnknown")); }
  }
  async function send() {
    if (!turn || submitted || !live() || !talkAvailable() || !words.value.trim() || turn.state !== "ready") return;
    const at = ++revision;
    clearTimeout(poll);
    submitted = true;
    words.readOnly = true;
    state("checking", t("previewLoading"));
    try {
      const receipt = await api<Receipt>(path(turn), { method: "POST", json: { version: 1, text: words.value.trim() }, live: true, signal: AbortSignal.timeout(12_000) });
      if (at === revision) refresh(receipt);
    } catch (error) {
      if (!live() || at !== revision) return;
      if (error instanceof APIError && error.code === "talk_full") {
        submitted = false; words.readOnly = false;
        review(t("talkFull"));
        void check();
      } else await check();
    }
  }
  function review(message: string) {
    const submit = button("send", turn?.target === "task" ? t("talkSend") : t("send"), () => void send(), true);
    words.hidden = false;
    const changed = () => { submit.disabled = !words.value.trim() || words.value.length > 4000; };
    words.oninput = changed;
    changed();
    state("review", message, button("cancel", t("cancel"), close),
      ...guide ? [button("guide", t("talkGuide"), () => { const label = words.value.trim(); if (label) { close(); guide(label); } })] : [], submit);
  }
  async function reviewLive(text: string, original: SpeechTarget) {
    if (!live()) return;
    conversation = undefined;
    words.value = text; words.hidden = false; words.readOnly = true;
    if (!sameSpeechTarget(original, displayed?.())) { state("review", t("talkChanged")); return; }
    state("checking", t("previewLoading"));
    try {
      const receipt = await api<Receipt>("/api/talk", { method: "POST", live: true,
        ...speechBinding(original, false), signal: AbortSignal.timeout(5000) });
      if (!live() || !talkAvailable() || !sameSpeechTarget(original, displayed?.()) || receipt.state !== "ready" ||
        !checkedSpeech(receipt, original, false)) {
        await cancel(receipt);
        if (live()) state("review", t("talkChanged"));
        return;
      }
      turn = receipt;
      checked = original;
      stopButton.hidden = turn.target !== "task" || !!watch;
      words.readOnly = false;
      review(t("talkReview"));
      poll = setTimeout(() => void check(), 1500);
    } catch { if (live()) state("review", t("talkChanged")); }
  }
  async function startLive(choice: Exclude<SpeechChoice, { kind: "unavailable" }>, output: SpeechSynthesisVoice, original: SpeechTarget) {
    if (!live() || !turn || !displayed || root.dataset.state !== "ready" || !talkAvailable()) return;
    revision++; clearTimeout(poll);
    const previous = turn;
    turn = undefined;
    stopButton.hidden = true;
    state("checking", t("speechPreparing"));
    try {
      const result = await cancel(previous);
      if (result.id !== previous.id || result.state !== "cancelled" || checked && !checkedSpeech(result, checked, false)) {
        if (live()) state("failed", t("talkChanged"));
        return;
      }
    } catch { if (live()) state("failed", t("speechCheckFailed")); return; }
    if (!live()) return;
    if (!sameSpeechTarget(original, displayed())) { state("failed", t("talkChanged")); return; }
    conversation = foregroundConversation({ read: displayed, current: live, close, draw: state, button, status, words, stop: stopButton,
      name: value => title.replaceChildren(value, h("span", {}, previous.host)),
      review: (text, target) => void reviewLive(text, target) }, original, choice, output);
    await conversation.start();
  }
  async function bind(id?: number, expected?: Receipt["engine"]) {
    const bindTarget = checked ? speechBinding(checked, false) : { json: { version: trial ? 2 : 1,
      ...id === undefined ? { watch: true } : { chat: id }, ...expected ? { first: true } : {} } };
    const opened = await api<Receipt>("/api/talk", { method: "POST", ...bindTarget, live: true, signal: AbortSignal.timeout(5000) });
    if (!live() || !talkAvailable() || opened.engine !== "browser" && !(trial && opened.engine === "auto")
      || checked && !checkedSpeech(opened, checked, false)
      || opened.state !== "ready" || id !== undefined && opened.chat !== id || expected && (opened.engine !== expected || opened.target !== "chat")) {
      await cancel(opened);
      throw new APIError(409, t("talkChanged"), "talk_changed");
    }
    turn = opened;
    root.dataset.chat = String(turn.chat);
    stopButton.hidden = opened.target !== "task" || !!watch;
    title.replaceChildren(typeof destination === "object" ? destination.title : turn.title || t("untitled"), h("span", {}, turn.host));
    return opened;
  }
  async function start(choice: Exclude<SpeechChoice, { kind: "unavailable" }>, engine: Receipt["engine"]) {
    if (!live() || !talkAvailable() || root.getAttribute("data-state") !== "ready") return;
    state("checking", t("previewLoading"));
    asksItself = !!choice.native;
    clearTimeout(poll);
    if (typeof chat === "object") {
      try {
        const id = await chat.reserve();
        if (!live()) return;
        if (!id || !talkAvailable()) { state("failed", t("talkChanged")); return; }
        await bind(id, engine);
      } catch (error) { failed(error); return; }
    }
    if (!turn) return;
    await check();
    if (!live() || stopping || turn.state !== "ready" || root.dataset.state !== "checking" || !talkAvailable()) return;
    release = claimMicrophone(close);
    if (!release) { state("unavailable", t("talkBusy")); return; }
    let final = "", interim = "";
    const heard = h("span", { "aria-live": "off" });
    let mic: Recognition;
    try { mic = recognition = choice.create(); }
    catch { cut(); state("failed", t("voiceInputFailed")); return; }
    if (turn.engine === "browser") mic.lang = document.documentElement.lang || navigator.language;
    mic.interimResults = true; mic.continuous = false;
    const finish = () => {
      if (recognition !== mic) return;
      clearTimeout(timer);
      state("finishing", t("transcribing"));
      timer = setTimeout(() => { cut(); state("failed", t("voiceInputFailed")); }, 5000);
      mic.stop();
    };
    mic.onresult = event => {
      if (recognition !== mic || !live() || !talkAvailable()) return;
      final = ""; interim = "";
      for (const result of Array.from(event.results)) {
        if (result.isFinal) final += result[0]?.transcript ?? ""; else interim += result[0]?.transcript ?? "";
      }
      heard.textContent = ` ${final}${interim}`;
    };
    mic.onerror = event => {
      if (recognition !== mic) return;
      cut();
      const refused = event.error === "not-allowed" || event.error === "service-not-allowed";
      state("failed", refused && choice.native ? refusedSpeech(event.error === "not-allowed" ? "microphone" : "speech") : t(refused ? "micDenied" : event.error === "no-speech" ? "nothingHeard" : "voiceInputFailed"));
    };
    mic.onend = () => {
      if (recognition !== mic || !live()) return;
      cut(false);
      if (!talkAvailable()) { close(); return; }
      if (!final.trim()) { state("failed", t("nothingHeard")); return; }
      words.value = final.trim();
      review(t("talkReview"));
    };
    const listening = () => {
      if (recognition !== mic || !live()) return;
      clearTimeout(timer);
      state("listening", t("talkListening"), button("cancel", t("cancel"), close), button("finish", t("talkFinish"), finish, true));
      status.append(heard);
      timer = setTimeout(finish, 30_000);
    };
    if (choice.native) {
      state("preparing", t("speechPreparing"), button("cancel", t("cancel"), close));
      timer = setTimeout(() => { cut(); state("failed", t("voiceInputFailed")); }, 30_000);
      mic.onstart = listening;
    } else listening();
    try { mic.start(); } catch { cut(); state("failed", t("voiceInputFailed")); }
  }
  current = { root, close, interrupt };
  if (chat === undefined) parent.append(root); else parent.prepend(root);
  root.addEventListener("keydown", event => { event.stopPropagation(); if (event.key === "Escape") { event.preventDefault(); close(); } });
  for (const event of ["keyup", "paste", "beforeinput", "input"]) root.addEventListener(event, e => e.stopPropagation());
  document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); }, options);
  window.addEventListener("pagehide", close, options);
  // The system's question about the microphone makes the app inactive too, and the page hears of it late. An app that was left is hidden.
  for (const event of ["offline", "openox-background"]) window.addEventListener(event, () => { if (event === "offline" || !asksItself) interrupt(); }, options);
  function failed(error: unknown) {
    if (!live()) return;
    const code = error instanceof APIError ? error.code : undefined;
    if (code === "talk_engine") state("unavailable", t(trial ? "talkAutoEngine" : "talkEngine"),
      h("a", { className: "button secondary", href: "#/settings/voiceinput", "data-testid": "talk-settings", onclick: close }, t("voiceInput")));
    else state("failed", t(code === "talk_busy" ? "talkBusy" : turn ? "speechCheckFailed" : "talkChanged"));
  }
  try {
    if (typeof destination === "object") title.replaceChildren(destination.title, h("span", {}, destination.host));
    if (watch) {
      root.dataset.watch = "";
      if (watch.confirm) {
        await new Promise<void>(resolve => {
          lifetime.signal.addEventListener("abort", () => resolve(), { once: true });
          const use = button("use-task", t("talkUseTask"), resolve, true);
          state("confirm", t("talkWatchConfirm"), button("cancel", t("cancel"), close), use);
          use.focus({ preventScroll: true });
        });
        if (!live() || !talkAvailable()) return;
        state("checking", t("previewLoading"));
      }
      checked = await watchedTarget(watch);
      if (!live()) return;
      if (!checked || !talkAvailable()) { state("failed", t("talkChanged")); return; }
      displayed = () => live() ? checked : undefined;
    }
    const { engine } = typeof chat === "object"
      ? await api<{ engine: string }>("/api/media/dictation?version=2", { live: true, signal: AbortSignal.timeout(5000) }) : await bind(chat);
    if (!live()) return;
    if (engine !== "auto" && engine !== "browser") { failed(new APIError(409, t("talkAutoEngine"), "talk_engine")); return; }
    const Engine = recognizer();
    // In an app the device's recognizer is the app's.
    const choice: SpeechChoice = engine === "auto" || nativeShell()?.speech ? await automaticSpeech()
      : Engine ? { kind: "service", create: () => new Engine(), message: t("talkNotice", { device: t("thisDevice") }) }
      : { kind: "unavailable", message: t("talkUnavailable") };
    if (!live() || stopping) return;
    if (choice.kind === "unavailable") { state("unavailable", choice.message); return; }
    if (watch && choice.kind !== "local") {
      state("unavailable", t("speechNotLocal", { device: t(nativeShell()?.platform === "ios" ? "speechThisPhone" : nativeShell() ? "speechThisMac" : "speechThisDevice") }));
      return;
    }
    // An app asks for the permission itself, once.
    const once = engine === "auto" && choice.kind === "service" && !choice.native;
    const begin = button(once ? "service" : "start", t(once ? "speechServiceOnce" : "talkStart"), () => void start(choice, engine), true);
    const original = turn && engine === "auto" ? displayed?.() : undefined;
    const voice = original && localOutput(choice);
    if (original && voice) {
      root.dataset.duplex = "";
      begin.textContent = t("talkLiveReview");
      state("ready", `${choice.message} ${t(watch ? "talkWatchNotice" : "talkLiveNotice")}`, begin,
        button("handsfree", t("talkLiveStart"), () => void startLive(choice, voice, original)));
    } else state("ready", engine === "auto" ? `${choice.message} ${t("talkReviewHint")}` : choice.message, begin);
    if (turn) poll = setTimeout(() => void check(), 1500);
    begin.focus({ preventScroll: true });
  } catch (error) { failed(error); }
}
