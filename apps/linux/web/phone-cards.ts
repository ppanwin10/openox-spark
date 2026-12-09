// Decision 0082 (12b): This iPhone's own pieces of the workspace.
// - The cards after a reply: a request that needs a computer (once per kind, then a line), and a fact or a reminder that a model without tools proposes,
//   which the person confirms. Their buttons answer once; the Host keeps the answer with the chat.
// - The Computer tab on This iPhone: "Set up a computer" (the plan's §3.6), with none of a computer's sections and no call to the Host.
import { api, failed } from "./client";
import { cardHead } from "./computer-card";
import { h, icon, type IconName } from "./dom";
import { locale, spacedLatin, t, type StringKey } from "./i18n";

export type PhoneCardAnswer = { action: "remind" | "dismiss" | "confirm"; dueAt?: string; notifications?: "off" };
export type PhoneCardItem = {
  type: "capability" | "line" | "memory" | "reminder"; kind?: string; url?: string; remindAt?: string; timeZone?: string; reminder?: string;
  text?: string; dueAt?: string; entry: number; answer: PhoneCardAnswer | null;
};
export interface PhoneCardHost {
  conversation(): number | null;
  reload(): void;
  setUp(): void;
  addFiles(): void;
  /** Decision 0085: an away space's page, and the computer it stands in for: its cards say that computer can do it once it's back. */
  away?(): { computer: string } | null;
}

const kindLines: Record<string, StringKey> = {
  scheduled: "phoneNeedScheduled", website: "phoneNeedWebsite", computer: "phoneNeedComputer", folders: "phoneNeedFolders",
  connectors: "phoneNeedConnectors", devices: "phoneNeedDevices", background: "phoneNeedBackground",
};
/** The time a reminder is for, in this device's own words for dates. */
export const reminderTime = (iso: string) => new Intl.DateTimeFormat(locale === "zh-Hans" ? "zh-CN" : "en-US",
  { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

export function phoneCardKey(card: PhoneCardItem) {
  return `phone:${card.entry}:${card.answer?.action ?? ""}`;
}

export function phoneCardItem(card: PhoneCardItem, host: PhoneCardHost): HTMLElement {
  const buttons: HTMLButtonElement[] = [];
  const press = (action: "remind" | "dismiss" | "confirm") => () => {
    const id = host.conversation();
    if (id === null) return;
    for (const button of buttons) button.disabled = true;
    void api(`/api/phone/cards/${id}/${card.entry}`, { method: "POST", json: { action } })
      .then(() => host.reload(), error => { for (const button of buttons) button.disabled = false; failed(error); });
  };
  const button = (label: StringKey, testID: string, kind: "primary" | "secondary", run: () => void) => {
    const element = h("button", { type: "button", className: `button ${kind} small`, "data-testid": testID, onclick: run }, t(label)) as HTMLButtonElement;
    buttons.push(element);
    return element;
  };
  // What the person did: a check for what's set or saved, the words alone for what they turned down.
  const done = (text: string, off?: "off", declined = false) => h("div", { className: "phone-card-done", "data-testid": "phone-card-done", role: "status" },
    h("p", {}, declined ? null : icon(off ? "warning" : "check", 14), h("span", {}, text)),
    off ? h("p", { className: "phone-card-off", "data-testid": "phone-card-off" }, t("phoneNotificationsOff")) : null);
  const card_ = (glyph: IconName, title: string, ...body: (Node | null)[]) => h("div", { className: "phone-card", "data-testid": "phone-card", "data-type": card.type,
    "data-kind": card.kind ?? null, "data-entry": String(card.entry), role: "group", "aria-label": title },
    h("p", { className: "phone-card-title" }, icon(glyph, 16), h("span", {}, title)), ...body);
  const away = host.away?.() ?? null;

  if (card.type === "line" && away) {
    return h("p", { className: "phone-line", "data-testid": "phone-line", "data-kind": card.kind ?? null, role: "status" }, icon("laptop", 14),
      h("span", { className: "phone-line-text" }, spacedLatin(t("phoneAwayLine", { computer: away.computer }))));
  }
  if (card.type === "line") {
    // The words and Set up flow as one sentence beside the icon.
    return h("p", { className: "phone-line", "data-testid": "phone-line", "data-kind": card.kind ?? null, role: "status" }, icon("laptop", 14),
      h("span", { className: "phone-line-text" }, `${t("phoneNeedLine")} `,
        h("button", { type: "button", className: "phone-line-set-up", "data-testid": "phone-line-set-up", onclick: () => host.setUp() }, t("phoneNeedSetUpShort"))));
  }
  if (card.type === "capability") {
    // ✕ hides it for good.
    if (card.answer?.action === "dismiss") return h("div", { className: "phone-card-hidden", hidden: true, "data-testid": "phone-card-dismissed" });
    const reminded = card.answer?.action === "remind" && card.answer.dueAt;
    const alternative = reminded ? null
      : card.remindAt ? button("phoneNeedRemind", "phone-card-remind", "secondary", press("remind"))
      : card.url ? h("a", { className: "button secondary small", href: card.url, target: "_blank", rel: "noopener noreferrer", "data-testid": "phone-card-website" }, t("phoneNeedWebsiteOpen"))
      : card.kind === "folders" && !away ? button("phoneNeedFiles", "phone-card-files", "secondary", () => host.addFiles()) : null;
    const close = h("button", { type: "button", className: "icon-button phone-card-close", "aria-label": t("close"), "data-testid": "phone-card-close", onclick: press("dismiss") }, icon("close", 16)) as HTMLButtonElement;
    buttons.push(close);
    return card_("laptop", away ? spacedLatin(t("phoneAwayTitle", { computer: away.computer })) : t("phoneNeedTitle"),
      h("p", { className: "phone-card-text" }, t(kindLines[card.kind ?? ""] ?? "phoneNeedComputer")),
      reminded ? done(t("phoneReminderSet", { time: reminderTime(card.answer!.dueAt!) }), card.answer!.notifications) : null,
      // Decision 0085: an away space has a computer already; there's nothing to set up.
      away && !alternative ? null : h("div", { className: "button-row phone-card-actions" }, away ? null : button("phoneNeedSetUp", "phone-card-set-up", "primary", () => host.setUp()), alternative),
      close);
  }
  if (card.type === "memory") {
    const answered = card.answer;
    return card_("bulb", t("phoneRememberTitle"),
      h("p", { className: "phone-card-detail", "data-testid": "phone-card-fact" }, card.text ?? ""),
      answered ? done(t(answered.action === "confirm" ? "phoneRemembered" : "phoneNotSaved"), undefined, answered.action !== "confirm")
        : h("div", { className: "button-row phone-card-actions" }, button("phoneRemember", "phone-card-confirm", "primary", press("confirm")),
          button("phoneNotNow", "phone-card-dismiss", "secondary", press("dismiss"))));
  }
  const answered = card.answer, time = card.dueAt ? reminderTime(card.dueAt) : "";
  // Without a time in the person's words: what to say, and nothing to set yet.
  if (!card.dueAt) return card_("clock", t("phoneReminderTitle"), h("p", { className: "phone-card-detail", "data-testid": "phone-card-task" }, card.text ?? ""),
    h("p", { className: "phone-card-text", "data-testid": "phone-card-when" }, t("phoneReminderWhen")));
  return card_("clock", t("phoneReminderTitle"),
    h("p", { className: "phone-card-detail", "data-testid": "phone-card-task" }, card.text ?? ""),
    h("p", { className: "phone-card-text", "data-testid": "phone-card-time" }, time),
    answered ? done(answered.action === "confirm" ? t("phoneReminderSet", { time }) : t("phoneNotSet"), answered.notifications, answered.action !== "confirm")
      : h("div", { className: "button-row phone-card-actions" }, button("phoneSetReminder", "phone-card-confirm", "primary", press("confirm")),
        button("phoneNotNow", "phone-card-dismiss", "secondary", press("dismiss"))));
}

/** The Computer tab on This iPhone. `scan` opens the app's scanner (absent outside the app: then only the steps). */
export function renderPhoneSetup(main: HTMLElement, actions: { scan?: () => void; later: () => void }) {
  const row = (glyph: IconName, key: StringKey) => h("li", { className: "phone-setup-row" },
    h("span", { className: "phone-setup-glyph", "aria-hidden": "true" }, icon(glyph, 16)), h("span", {}, t(key)));
  const step = (index: number, key: StringKey) => h("li", { className: "phone-setup-row" },
    h("span", { className: "phone-setup-number", "aria-hidden": "true" }, String(index)), h("span", {}, t(key)));
  main.replaceChildren(h("div", { className: "computer-page phone-setup", "data-testid": "phone-setup" }, h("div", { className: "computer-content" },
    h("h1", {}, t("museComputer")),
    h("section", { className: "computer-card", "aria-labelledby": "phone-setup-title" },
      cardHead("phone-setup", "laptop", t("whereSetUp"), null, null),
      h("p", { className: "phone-setup-lead" }, t("phoneSetupLead")),
      h("h3", { className: "phone-setup-heading" }, t("phoneSetupAdds")),
      h("ul", { className: "phone-setup-list" }, row("moon", "phoneSetupAway"), row("clock", "phoneSetupOnTime"), row("globe", "phoneSetupTasks"), row("devices", "phoneSetupDevices")),
      h("h3", { className: "phone-setup-heading" }, t("phoneSetupHow")),
      h("ol", { className: "phone-setup-list" }, step(1, "phoneSetupStep1"), step(2, "phoneSetupStep2"), step(3, "phoneSetupStep3")),
      h("p", { className: "phone-setup-note" }, t("phoneSetupDownload")),
      h("div", { className: "phone-setup-actions" },
        actions.scan ? h("button", { type: "button", className: "button primary", "data-testid": "phone-setup-scan", onclick: actions.scan }, t("phoneSetupScan")) : null,
        h("button", { type: "button", className: "button secondary", "data-testid": "phone-setup-later", onclick: actions.later }, t("phoneSetupLater")))))));
}
