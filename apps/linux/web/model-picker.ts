import { api, sheet } from "./client";
import { h, icon } from "./dom";
import { t, type StringKey } from "./i18n";
import { accountRank } from "./model-sign-in";
import { connectionIssue, connectionKey, connectionName, matches, providerFor, selectable, selectionFor, unavailableName } from "./model-selection";
import { makerOf, plainName } from "./model-makers";
import { haptic, phoneKit, polished, refocus, typingField } from "./overlay-kit";
import type { ModelChoice, ModelInfo, Provider, Settings } from "./settings";

/** Decisions 0090 and 0091: one model picker for the Default model row and each chat's chip, grouped by where a model runs (its connection) and, for a gateway,
 * by who made it, with a Reasoning control that offers only the levels the model supports. A dialog on a desktop, a bottom sheet on a phone. */
const order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const levelStrings: Record<string, StringKey> = { off: "levelOff", minimal: "levelMinimal", low: "levelLow", medium: "levelMedium", high: "levelHigh", xhigh: "levelXhigh", max: "levelMax" };
export const levelLabel = (level: string) => levelStrings[level] ? t(levelStrings[level]!) : level;

/** What level a choice keeps when its model changes: the same one if the new model has it, else the closest it has (up first, then down, as pi-ai does). None stays none. */
export function carryLevel(model: ModelInfo | undefined, level: string | undefined) {
  if (!level || level === "off" || !model?.thinkingLevels) return undefined;
  if (model.thinkingLevels.includes(level)) return level;
  const at = order.indexOf(level);
  if (at < 0) return undefined;
  const closest = order.slice(at + 1).find(candidate => model.thinkingLevels!.includes(candidate)) ?? order.slice(0, at).reverse().find(candidate => model.thinkingLevels!.includes(candidate));
  return closest === "off" ? undefined : closest;
}

type Kind = "account" | "key" | "computer" | "other";
export type Connection = { provider: Provider; kind: Kind; name: string; models: ModelInfo[]; /** It serves models of several makers. */ makers: boolean; /** …and has enough of them to take a heading for each maker. */ grouped: boolean;
  maker(model: ModelInfo): string | null };
const collapseAt = 8, dimmedShown = 3, searchFrom = 12;
const loopback = (address: string) => { try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname); } catch { return false; } };

/** Every connection that offers models: an account signed in to, a key, or a model server on this computer or another. */
export function connectionsOf(settings: Settings): Connection[] {
  return settings.providers.filter(provider => selectable(settings, provider)).map(provider => {
    const kind: Kind = provider.account ? "account" : provider.custom ? loopback(provider.baseUrl) ? "computer" : "other" : "key";
    const serves = new Set(provider.models.map(model => makerOf(provider.id, model)).filter(Boolean)).size > 1;
    return { provider, kind, name: connectionName(settings, provider), models: provider.models, makers: serves, grouped: serves && provider.models.length > collapseAt,
      maker: (model: ModelInfo) => makerOf(provider.id, model) };
  });
}

/** The chat's chip and the Default model row: the model, its level unless Off, and its connection when the person has more than one. */
export function modelLabel(settings: Settings, choice: ModelChoice | null, empty: string, includeConnection = true) {
  if (!choice) return empty;
  const provider = providerFor(settings, choice);
  const model = provider?.models.find(item => item.id === choice.modelId);
  if (settings.modelConnections && (!provider?.configured || !model)) return `${unavailableName(choice)} · ${choice.modelId}`;
  const named = settings.modelConnections || settings.providers.filter(item => item.configured && item.models.length).length > 1;
  return [model ? plainName(choice.provider, model) : choice.modelId, choice.thinkingLevel && choice.thinkingLevel !== "off" ? levelLabel(choice.thinkingLevel) : null,
    includeConnection && named && provider?.configured ? connectionName(settings, provider) : null].filter(Boolean).join(" · ");
}

export type PickerOptions = {
  settings: Settings; current: ModelChoice | null; /** The default model and the models of the last few chats, newest first. */ recent: ModelChoice[];
  disabled: boolean | "busy" | "unavailable"; testID: string; field?: HTMLElement | null;
  onChoose(choice: ModelChoice): void; signIn(provider: Provider): void;
};

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const groupTitles: Record<Kind, StringKey> = { account: "pickerAccounts", key: "pickerKeys", computer: "pickerThisComputer", other: "pickerOtherComputer" };

export function openModelPicker(options: PickerOptions) {
  const connections = connectionsOf(options.settings), disabled = options.disabled;
  const exact = options.settings.modelConnections === true, several = exact && connections.length > 1;
  const title = exact ? t(options.testID === "default-model" ? "modelDefaultForNew" : "modelForThisChat") : t("model");
  let current = options.current, query = "";
  const down = new Set(connections.filter(item => exact && item.provider.status?.state === "serverDown").map(item => connectionKey(item.provider)));
  const open = new Set<string>();
  const typing = options.field !== undefined ? options.field : typingField();
  const view = sheet({ testID: `${options.testID}-sheet`, className: "model-picker", label: title, ...options.field !== undefined ? { field: options.field } : {} });
  const total = connections.reduce((sum, connection) => sum + connection.models.length, 0);
  const reasoningHost = h("div", { className: "model-reasoning-host" });
  const list = h("div", { className: "model-list", "data-testid": `${options.testID}-list` });
  const search = total > searchFrom || several ? h("input", { type: "search", className: "field model-search", placeholder: t("pickerSearch"), "aria-label": t("pickerSearch"), autocomplete: "off",
    autocapitalize: "off", spellcheck: "false", "data-testid": "model-search", oninput: (event: Event) => { query = (event.currentTarget as HTMLInputElement).value; render(); } }) as HTMLInputElement : null;

  const look = async () => {
    try {
      const { machines } = await api<{ machines: { id: string; connectionId?: string; error: string | null }[] }>("/api/settings/models");
      down.clear();
      for (const machine of machines) if (machine.error) down.add(machine.connectionId ?? machine.id);
    } catch { return; }
    if (view.open()) render();
  };
  const stateOf = (connection: Connection) => {
    const provider = connection.provider;
    if (down.has(connectionKey(provider))) return { text: t("pickerServerDown"), fix: t("doorLookAgain"), run: () => void look() };
    const text = exact && !provider.custom ? connectionIssue(provider) : provider.account === "signInAgain" ? t("doorSignInAgain") : null;
    return text ? { text, fix: t(exact ? "errOpenModels" : "signIn"), run: () => { view.close(); options.signIn(provider); } } : null;
  };

  const pick = (connection: Connection, model: ModelInfo, recent?: ModelChoice) => {
    const same = matches(connection.provider, current) && current?.modelId === model.id;
    haptic("selection");
    view.close();
    const level = exact && recent ? recent.thinkingLevel : current?.thinkingLevel;
    if (!same) options.onChoose(selectionFor(connection.provider, model.id, carryLevel(model, level) ?? "off"));
    refocus(typing);
  };
  const row = (connection: Connection, model: ModelInfo, extra: { sub?: boolean; dim?: boolean; recent?: ModelChoice } = {}) => {
    const chosen = matches(connection.provider, current) && current?.modelId === model.id;
    const recentLevel = chosen ? current?.thinkingLevel : extra.recent?.thinkingLevel;
    const sub = extra.sub ? [connection.makers ? connection.maker(model) : null, exact || connections.length > 1 ? connection.name : null,
      exact && extra.recent && recentLevel && recentLevel !== "off" ? levelLabel(recentLevel) : null,
      exact && extra.dim ? stateOf(connection)?.text : null].filter(Boolean).join(" · ") : "";
    return h("button", { type: "button", className: "setting-row model-row", disabled: !!disabled || !!extra.dim, "aria-pressed": String(chosen),
      "data-connection-id": connection.provider.connectionId ?? null,
      "data-testid": `${extra.recent ? "model-recent" : "model-option"}-${connection.provider.id}-${model.id}`, onclick: () => pick(connection, model, extra.recent) },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title", translate: polished() ? "no" : null }, plainName(connection.provider.id, model)), sub ? h("div", { className: "setting-description" }, sub) : null),
    chosen ? icon("check", 18) : null);
  };
  const more = (key: string, count: number, testKey: string) => h("button", { type: "button", className: "model-showall", "data-testid": `model-showall-${slug(testKey)}`,
    onclick: (event: Event) => {
      const button = event.currentTarget as HTMLElement;
      const before = [...list.querySelectorAll(".model-row")].filter(item => item.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).length;
      open.add(key); render(); list.querySelectorAll<HTMLElement>(".model-row")[before]?.focus();
    } }, t("pickerShowAll", { n: count }));
  const card = (rows: Node[]) => h("div", { className: "settings-card" }, ...rows);

  const section = (connection: Connection, titled: boolean) => {
    const state = stateOf(connection), key = connection.provider.id, identity = connectionKey(connection.provider), expanded = open.has(identity), limit = state ? dimmedShown : collapseAt;
    const shown = connection.models.length > limit && !expanded ? connection.models.slice(0, limit) : connection.models;
    const body: Node[] = [];
    if (connection.grouped) {
      const makers = new Map<string, ModelInfo[]>();
      for (const model of shown) { const maker = connection.maker(model) ?? ""; makers.set(maker, [...makers.get(maker) ?? [], model]); }
      for (const [maker, models] of makers) {
        const makerKey = `${identity}|${maker}`, folded = expanded && models.length > collapseAt && !open.has(makerKey);
        body.push(h("p", { className: "model-maker-title", "data-testid": `model-maker-${slug(key)}-${slug(maker) || "other"}` }, maker || t("pickerOtherMakers")),
          card((folded ? models.slice(0, collapseAt) : models).map(model => row(connection, model, { dim: !!state }))));
        if (folded) body.push(more(makerKey, models.length, `${key}|${maker}`));
      }
    } else body.push(card(shown.map(model => row(connection, model, { dim: !!state }))));
    if (shown.length < connection.models.length) body.push(more(identity, connection.models.length, key));
    const fix = state ? h("button", { type: "button", className: "button secondary small", "data-testid": `model-fix-${slug(key)}`, onclick: state.run }, state.fix) : null;
    return h("section", { className: "model-connection", role: "group", "aria-label": connection.name, "data-testid": `model-connection-${slug(key)}`, "data-connection-id": connection.provider.connectionId ?? null },
      titled || state ? h("div", { className: "model-connection-head" }, h("h4", { className: "model-connection-title" }, connection.name),
        state ? h("span", { className: "model-state", "data-testid": `model-state-${slug(key)}` }, h("span", {}, state.text), fix) : null) : null, ...body);
  };

  const groups = () => {
    const nodes: Node[] = [];
    const recent = options.recent.flatMap(choice => {
      const connection = connections.find(item => matches(item.provider, choice)), model = connection?.models.find(item => item.id === choice.modelId);
      return connection && model ? [[connection, model, choice] as const] : [];
    });
    if (recent.length && (total > collapseAt || several)) {
      nodes.push(h("div", { className: "settings-group model-group", "data-testid": "model-group-recent" }, h("h3", { className: "settings-group-title" }, t("pickerRecent")),
        card(recent.map(([connection, model, choice]) => row(connection, model, { sub: true, dim: !!stateOf(connection), recent: choice })))));
    }
    const titled = exact || connections.length > 1;
    for (const kind of ["account", "key", "computer", "other"] as Kind[]) {
      const here = connections.filter(connection => connection.kind === kind);
      if (kind === "account") here.sort((a, b) => accountRank(a.provider) - accountRank(b.provider));
      if (!here.length) continue;
      nodes.push(h("div", { className: "settings-group model-group", "data-testid": `model-group-${kind}` }, titled ? h("h3", { className: "settings-group-title" }, t(groupTitles[kind])) : null,
        ...here.map(connection => section(connection, titled))));
    }
    return nodes;
  };
  const results = () => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = connections.flatMap(connection => connection.models.filter(model => {
      const hay = [plainName(connection.provider.id, model), model.name, model.id, connection.makers ? connection.maker(model) ?? "" : "", connection.name,
        exact ? connection.provider.label : ""].join(" ").toLowerCase();
      return words.every(word => hay.includes(word));
    }).map(model => row(connection, model, { sub: true, dim: !!stateOf(connection) })));
    return found.length ? [card(found)] : [h("p", { className: "model-empty", role: "status", "data-testid": "model-empty" }, t("pickerNoResults"))];
  };

  /** Reasoning, for the model in use: Off (or Default where the model cannot be turned off) and the levels it supports. Off and Default keep no level. */
  const reasoning = () => {
    const connection = connections.find(item => matches(item.provider, current)), model = connection?.models.find(item => item.id === current?.modelId);
    if (!current || !model?.thinkingLevels) return null;
    const first = model.thinkingLevels.includes("off") ? "off" : "default", choices = [first, ...model.thinkingLevels.filter(level => level !== "off")];
    const selected = current.thinkingLevel && model.thinkingLevels.includes(current.thinkingLevel) && current.thinkingLevel !== "off" ? current.thinkingLevel : first;
    return h("div", { className: "model-reasoning", "data-testid": "model-reasoning" }, h("span", { className: "label", id: `${options.testID}-reasoning-label` }, t("pickerReasoning")),
      h("div", { className: "model-levels", role: "group", "aria-labelledby": `${options.testID}-reasoning-label` }, ...choices.map(level => h("button", { type: "button",
        "aria-pressed": String(level === selected), disabled: !!disabled || !!(exact && connection && stateOf(connection)), className: `button small ${level === selected ? "primary" : "secondary"}`, "data-testid": `model-reasoning-${level}`,
        onclick: () => {
          if (!current || level === selected) return;
          current = { ...current, thinkingLevel: level === "default" ? "off" : level };
          options.onChoose(current);
          render();
          if (exact) reasoningHost.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
        } }, level === "default" ? t("levelDefault") : levelLabel(level)))));
  };

  const render = () => {
    const level = reasoning();
    const selected = exact && current ? h("div", { className: "setting-description", "data-testid": "model-current", role: "status" }, modelLabel(options.settings, current, t("modelChoose"))) : null;
    reasoningHost.replaceChildren(...selected ? [selected] : [], ...level ? [level] : []);
    list.replaceChildren(...query.trim() ? results() : groups());
  };

  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, title),
    h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": `${options.testID}-close`,
      onclick: () => void view.attempt() }, icon("close", 20)))),
  h("div", { className: "sheet-body model-picker-body" },
    ...disabled ? [h("p", { className: "model-note", "data-testid": `${options.testID}-note` }, t(disabled === "unavailable" ? "modelUnavailableNote" : "modelBusyNote"))] : [],
    reasoningHost, ...search ? [search] : [], list));
  render();
  if (connections.some(connection => connection.kind === "computer" || connection.kind === "other")) void look();
  const start = list.querySelector<HTMLElement>('[aria-pressed="true"]') ?? list.querySelector<HTMLElement>(".model-row:not(:disabled)");
  (search && !phoneKit() ? search : start)?.focus({ preventScroll: true });
  start?.scrollIntoView?.({ block: "center" });
  return view;
}
