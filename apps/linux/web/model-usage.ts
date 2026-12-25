import { api, ask, failed, toast } from "./client";
import { h, icon } from "./dom";
import { region, t, type StringKey } from "./i18n";
import { accountRank } from "./model-sign-in";
import { plainName } from "./model-makers";
import { connectionsOf, levelLabel } from "./model-picker";
import { connectionKey, connectionName } from "./model-selection";
import { nameWithPlan } from "./model-status";
import type { Settings } from "./settings";

/** Decision 0090 (gate on): the Usage page. What this computer counted of each connection's and model's replies, in the provider's own words: tokens and replies only, never a limit, price or percentage. */
export type Counts = { replies: number; unreported: number; input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number };
/** Slice C2: what a provider itself reported of a key's plan and use, only the fields it gave (USD is its own unit). `stale`: the last read failed and this is the one before. */
type UsageSource = { id: string; connectionId?: string; provider?: string; legacy?: true };
export type Report = UsageSource & { at: number; plan?: string; monthUsd?: number; limitUsd?: number; leftUsd?: number; resets?: "daily" | "weekly" | "monthly"; free?: { left: number; limit: number }; stale?: true };
type UsageEntry = UsageSource & { models: ({ id: string; levels?: ({ thinkingLevel: string } & Counts)[] } & Counts)[] };
export type Usage = { since: number; period: string; from: string | null; to: string; connections: UsageEntry[]; reported: Report[] };
const periods = [["today", "usagePeriodToday"], ["week", "usagePeriodWeek"], ["month", "usagePeriodMonth"], ["all", "usagePeriodAll"]] as const;
let period: (typeof periods)[number][0] = "week";
const resetWords: Record<NonNullable<Report["resets"]>, StringKey> = { daily: "reportedResetsDaily", weekly: "reportedResetsWeekly", monthly: "reportedResetsMonthly" };

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const number = (value: number) => new Intl.NumberFormat(region()).format(value);
const money = (value: number) => new Intl.NumberFormat(region(), { style: "currency", currency: "USD" }).format(value);
const when = (at: number) => new Intl.DateTimeFormat(region(), { dateStyle: "medium" }).format(at);
const clock = (at: number) => new Intl.DateTimeFormat(region(), { timeStyle: "short" }).format(at);
const replies = (count: number) => count === 1 ? t("usageReplyOne") : t("usageReplies", { n: number(count) });
const tokensOf = (row: Counts) => row.input + row.cacheWrite + row.cacheRead + row.output;
const sum = (rows: Counts[]): Counts => rows.reduce((total, row) => ({ replies: total.replies + row.replies, unreported: total.unreported + row.unreported, input: total.input + row.input,
  output: total.output + row.output, cacheRead: total.cacheRead + row.cacheRead, cacheWrite: total.cacheWrite + row.cacheWrite, reasoning: total.reasoning + row.reasoning }),
{ replies: 0, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });

let reportsAsked = false;
/** Opening the page asks each connection that reports its plan and use (the Host limits how often it really asks); drawing it again for a period or a Refresh does not. */
export const usageOpened = () => { reportsAsked = false; };
const askReports = (settings: Settings) => Promise.race([
  Promise.allSettled(settings.providers.filter(item => item.reports && (!settings.modelConnections || item.connectionId))
    .map(item => api(`/api/settings/connections/${encodeURIComponent(connectionKey(item))}/check`, { method: "POST", json: {} }))),
  new Promise(resolve => setTimeout(resolve, 4_000))]);

/** The row that opens the page, in Models and in General. */
export function usageLink(open: () => void, withBody = true) {
  return h("button", { type: "button", className: "setting-row link-row", "data-testid": "usage-row", onclick: () => { usageOpened(); open(); } },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, t("usageTitle")), withBody ? h("div", { className: "setting-description" }, t("usageRowBody")) : null), icon("chevron", 16));
}

/** What a provider reported of a key (slice C2): each figure only where it gave one, as of the last read that worked, with Refresh. */
function reportedBlock(report: Report, name: string, refresh: () => void) {
  const line = (testID: string, title: string, value: string, note?: string) => h("div", { className: "setting-row", "data-testid": testID },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, title), note ? h("div", { className: "setting-description" }, note) : null),
    h("div", { className: "setting-control" }, h("span", { className: "setting-value" }, value)));
  const rows = [report.monthUsd !== undefined ? line("usage-reported-month", t("reportedMonth"), money(report.monthUsd)) : null,
    report.leftUsd !== undefined ? line("usage-reported-left", t("reportedLeft"), report.limitUsd !== undefined ? t("reportedLeftValue", { left: money(report.leftUsd), limit: money(report.limitUsd) }) : money(report.leftUsd),
      report.resets ? t(resetWords[report.resets]) : undefined) : null,
    report.free ? line("usage-reported-free", t("reportedFree"), t("reportedFreeValue", { left: number(report.free.left), limit: number(report.free.limit) })) : null];
  return h("div", { className: "usage-reported", "data-testid": "usage-reported" }, h("h4", { className: "settings-group-title", "data-testid": "usage-reported-title" }, t("reportedBy", { name })),
    h("div", { className: "settings-card" }, ...rows, h("div", { className: "setting-row", "data-testid": "usage-reported-asof" }, h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, t("reportedAsOf", { time: clock(report.at) }))),
      h("div", { className: "setting-control" }, h("button", { type: "button", className: "button secondary small", "data-testid": `usage-refresh-${slug(report.provider ?? report.id)}`, onclick: refresh }, t("usageRefresh"))))),
    report.stale ? h("p", { className: "settings-footnote", role: "status", "data-testid": "usage-reported-stale" }, t("reportedStale", { time: clock(report.at) })) : null);
}

export async function usagePage(options: { settings: Settings; live: () => boolean; rerender: () => void }): Promise<Node[] | null> {
  const manual = options.settings.features?.setupSettings;
  if (options.settings.modelChoice && !manual && !reportsAsked) { reportsAsked = true; await askReports(options.settings); }
  const usage = await api<Usage>(`/api/settings/usage?period=${period}`);
  // An empty period reads differently from nothing counted at all.
  const counted = usage.connections.length || period === "all" ? usage.connections.length : (await api<Usage>("/api/settings/usage?period=all")).connections.length;
  if (!options.live()) return null;
  const known = new Map(connectionsOf(options.settings).map(item => [connectionKey(item.provider), item]));
  const source = (entry: UsageSource) => entry.legacy || !entry.connectionId && options.settings.modelConnections ? undefined
    : options.settings.providers.find(item => item.id === (entry.provider ?? entry.id) && item.connectionId === entry.connectionId);
  const nameOf = (entry: UsageSource) => {
    const provider = source(entry);
    if (provider) return connectionName(options.settings, provider);
    if (entry.connectionId) return [entry.provider, t("modelRemovedUsage"), entry.connectionId.slice(-6)].join(" · ");
    return entry.legacy || options.settings.modelConnections ? `${entry.id} · ${t("modelLegacyUsage")}` : entry.id;
  };
  // The picker's order: accounts, keys, this computer, other computers, then connections that are no longer set up.
  const kinds = ["account", "key", "computer", "other"];
  const order = (id: string) => { const connection = known.get(id); return [connection ? kinds.indexOf(connection.kind) : kinds.length, connection?.provider.account ? accountRank(connection.provider) : 0] as const; };
  // A connection that has a report but nothing counted yet still has its card, with the report.
  const unseen: UsageEntry[] = usage.reported.filter(report => !usage.connections.some(entry => entry.id === report.id))
    .map(({ id, provider, connectionId }) => ({ id, provider, connectionId, models: [] }));
  const entries = [...usage.connections, ...unseen].sort((a, b) => order(a.id)[0] - order(b.id)[0] || order(a.id)[1] - order(b.id)[1] || nameOf(a).localeCompare(nameOf(b)));
  const refresh = async (id: string) => {
    try { await api(`/api/settings/connections/${encodeURIComponent(id)}/check`, { method: "POST", json: {} }); } catch (error) { if (options.live()) failed(error); return; }
    if (options.live()) options.rerender();
  };
  const nodes: Node[] = [h("p", { className: "settings-intro", "data-testid": "usage-intro" }, t("usageIntro", { date: when(usage.since) })),
    h("div", { className: "usage-periods", role: "group", "aria-label": t("usagePeriod"), "data-testid": "usage-periods" }, ...periods.map(([id, key]) =>
      h("button", { type: "button", className: `button small ${id === period ? "primary" : "secondary"}`, "aria-pressed": String(id === period), "data-testid": `usage-period-${id}`,
        onclick: () => { if (id !== period) { period = id; options.rerender(); } } }, t(key))))];
  if (!usage.connections.length) nodes.push(h("p", { className: "settings-footnote", role: "status", "data-testid": "usage-empty" }, t(counted ? "usageEmptyPeriod" : "usageEmpty")));
  if (manual && options.settings.modelChoice) for (const provider of options.settings.providers) {
    if (!provider.reports || !provider.configured || (options.settings.modelConnections && !provider.connectionId)) continue;
    const key = connectionKey(provider);
    if (usage.reported.some(row => row.id === key)) continue;
    const check = h("button", { type: "button", className: "button secondary", "data-testid": `usage-check-connection-${slug(key)}`, onclick: async () => {
      if (!options.live() || check.disabled) return;
      check.disabled = true;
      try { await refresh(key); }
      finally { check.disabled = false; }
    } }, t("usageCheckReport", { name: connectionName(options.settings, provider) }));
    nodes.push(check);
  }
  for (const entry of entries) {
    const provider = source(entry), connection = known.get(entry.id);
    const name = nameOf(entry), key = slug(provider?.id ?? entry.id);
    const total = sum(entry.models);
    const rows = entry.models.map(model => {
      const info = provider?.models.find(item => item.id === model.id);
      const parts = [[t("usageInput"), model.input + model.cacheWrite], [t("usageOutput"), model.output], ...model.cacheRead ? [[t("usageCached"), model.cacheRead]] : [],
        ...model.reasoning ? [[t("usageReasoning"), model.reasoning]] : []] as [string, number][];
      return h("div", { className: "setting-row", "data-testid": `usage-model-${key}-${slug(model.id)}` },
        h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, info && provider ? plainName(provider.id, info) : model.id),
          tokensOf(model) ? h("div", { className: "setting-description" }, parts.map(([label, value]) => `${label} ${number(value)}`).join(" · ")) : null,
          ...options.settings.modelConnections ? (model.levels ?? []).map(level => h("div", { className: "setting-description", "data-testid": `usage-level-${level.thinkingLevel}` },
            `${levelLabel(level.thinkingLevel)} · ${t("usageTotals", { tokens: number(tokensOf(level)), replies: replies(level.replies) })}`)) : []),
        h("div", { className: "setting-control" }, h("span", { className: "setting-value" }, replies(model.replies))));
    });
    const notes = [total.unreported ? h("p", { className: "settings-footnote", "data-testid": `usage-unreported-${key}` }, total.unreported === 1 ? t("usageNotReportedOne") : t("usageNotReported", { n: number(total.unreported) })) : null,
      provider?.id === "openai" && provider.account ? h("p", { className: "settings-footnote", "data-testid": `usage-note-${key}` }, t("usageChatGPT"))
        : provider?.id === "github-copilot" ? h("p", { className: "settings-footnote", "data-testid": `usage-note-${key}` }, t("usageCopilot"))
          : connection?.kind === "computer" ? h("p", { className: "settings-footnote", "data-testid": `usage-note-${key}` }, t("usageLocal")) : null];
    const report = usage.reported.find(item => item.id === entry.id), plan = report?.plan ?? provider?.plan;
    nodes.push(h("div", { className: "settings-group", "data-testid": `usage-connection-${key}`, "data-connection-id": entry.connectionId ?? null }, h("h3", { className: "settings-group-title" }, plan ? nameWithPlan(name, plan) : name),
      entry.models.length ? h("div", { className: "settings-card" }, h("div", { className: "setting-row usage-total", "data-testid": `usage-total-${key}` }, h("div", { className: "setting-text" },
        h("div", { className: "setting-title" }, t("usageTotals", { tokens: number(tokensOf(total)), replies: replies(total.replies) })))), ...rows) : null, ...notes,
      report ? reportedBlock(report, provider?.name ?? name, () => void refresh(entry.id)) : null));
  }
  if (counted) nodes.push(h("div", { className: "settings-group" }, h("div", { className: "settings-card" },
    h("button", { type: "button", className: "setting-row link-row destructive", "data-testid": "usage-clear", onclick: async () => {
      if (await ask({ title: t("usageClear"), message: t("usageClearBody"), confirm: t("usageClear"), destructive: true, testID: "usage-clear-confirm" }) !== "confirm" || !options.live()) return;
      try { await api("/api/settings/usage", { method: "DELETE" }); toast(t("usageCleared")); if (options.live()) options.rerender(); } catch (error) { if (options.live()) failed(error); }
    } }, h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, t("usageClear")))))));
  return nodes;
}
