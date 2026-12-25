import { api, ask, failed, menu, sheet, toast } from "./client";
import { browserPreference, saveBrowserChoice, type BrowserOptions, type BrowserReview } from "./browser-settings";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";

type Engine = { id: string; name: string; ready: boolean; kind: "provider" | "key"; problem?: string | boolean };
type WebSearch = { engine: string; searxng?: string; keys?: { brave: boolean; tavily: boolean }; engines: Engine[]; review?: BrowserReview };
const keys = [
  { id: "brave", name: "Brave Search", link: "https://brave.com/search/api/", field: "key" },
  { id: "tavily", name: "Tavily", link: "https://tavily.com/", field: "key" },
  { id: "searxng", name: "SearXNG", link: "https://docs.searxng.org/", field: "address" },
] as const;

/** Rich pages, search engines gate: Settings → Search, how the agent searches the web. Keys stay on this Host and are only shown as saved. */
// The AI providers' search engines read in the app's language; product names (Brave, Tavily, SearXNG) stay as they are.
const engineName = (engine: Engine) => engine.id === "gemini" ? t("searchEngineGemini") : engine.id === "openai" ? t("searchEngineOpenAI") : engine.id === "anthropic" ? t("searchEngineClaude") : engine.name;
const choices = (options: BrowserOptions) => browserPreference<WebSearch>("/api/web-search", options, value => {
  const ids = ["gemini", "openai", "anthropic", ...keys.map(key => key.id)];
  return ["auto", "browser", ...ids].includes(value.engine) && Array.isArray(value.engines) && value.engines.length === ids.length &&
    value.engines.every((row, i) => row?.id === ids[i] && row.kind === (i < 3 ? "provider" : "key") &&
      typeof row.name === "string" && !!row.name.trim() && typeof row.ready === "boolean" && typeof row.problem === "boolean");
});

export async function searchSummary(options: BrowserOptions) {
  const view = await choices(options).read();
  if (view.engine === "auto") return t("searchAuto");
  if (view.engine === "browser") return t("searchBrowser");
  const selected = view.engines.find(row => row.id === view.engine);
  if (!selected) throw new Error(t("museReadFailed"));
  return options.current ? engineName(selected) : selected.name;
}

export async function webSearchSettings(options: BrowserOptions) {
  const preference = choices(options);
  const settings = await preference.read();
  if (!options.live()) return null;
  const put = (json: object) => api("/api/web-search", { method: "PUT", json }).then(() => { toast(t("saved")); options.refresh(); });
  const save = (json: object) => put(json).catch(failed);
  const select = (engine: string) => {
    if (!options.current) return void save({ engine });
    for (const input of page.querySelectorAll<HTMLInputElement>('input[name="search-engine"]')) input.checked = input.value === settings.engine;
    void saveBrowserChoice(page, options, () => preference.change(settings, { engine }, row => row.engine === engine));
  };
  const hint = (engine: Engine) => engine.problem === true && engine.ready ? t("browserSourceFailed") : typeof engine.problem === "string" && engine.problem ? engine.problem
    : engine.kind === "provider" ? t(engine.ready ? "searchProviderReady" : "searchProviderMissing", { name: engine.id === "gemini" ? "Gemini" : engine.id === "openai" ? "OpenAI" : "Anthropic" })
    : t(engine.id === "searxng" ? engine.ready ? "searchServerReady" : "searchKeyMissing" : engine.ready ? "searchKeyReady" : "searchKeyMissing");
  const choice = (id: string, title: string, detail: string, enabled = true) => h("label", { className: `permission-row search-choice${enabled ? "" : " disabled"}`, "data-testid": `search-choice-${id}` },
    h("input", { type: "radio", name: "search-engine", value: id, "data-testid": `search-engine-${id}`, checked: settings.engine === id,
      disabled: !enabled, onchange: () => select(id) }),
    h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, title), h("small", {}, detail)));
  const keyRow = (item: typeof keys[number]) => {
    const saved = options.current ? settings.engines.some(row => row.id === item.id && row.ready)
      : item.id === "searxng" ? !!settings.searxng : settings.keys?.[item.id];
    const more = h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${item.name}`, title: t("moreOptions"), "data-testid": `search-key-menu-${item.id}`,
      onclick: () => menu(more, [
        { label: item.field === "address" ? t(saved ? "searchChangeAddress" : "searchAddAddress") : t(saved ? "shopChangeKey" : "shopAddKey"), testID: "search-key-edit", run: () => keySheet(item, put) },
        { label: item.field === "address" ? t("searchAbout") : t("shopGetKey"), testID: "search-get-key", run: () => void window.open(item.link, "_blank", "noopener") },
        ...saved ? [{ label: t(item.field === "address" ? "searchRemoveAddress" : "shopRemoveKey"), icon: "trash" as const, destructive: true, separatorBefore: true, testID: "search-key-remove", run: async () => {
          if (await ask({ title: t("searchRemoveTitle", { name: item.name }), message: t("searchRemoveBody", { name: item.name }), confirm: t("remove"), destructive: true, testID: "search-remove-confirm" }) === "confirm") await save({ [item.id]: null });
        } }] : []]) }, icon("more", 18));
    return h("div", { className: "permission-row", "data-testid": `search-key-${item.id}` }, icon(item.field === "address" ? "host" : "key", 18),
      h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, item.name),
        h("small", {}, item.id === "searxng" ? options.current && saved ? t("browserAddressSaved") : settings.searxng || t("searxngBody") :
          saved ? t("shopKeySaved") : t(item.id === "brave" ? "braveBody" : "tavilyBody"))), more);
  };
  const page = h("div", { className: "skills-settings web-search-settings", "data-testid": "web-search-settings", "data-checked-browser": !!options.current },
    h("p", { className: "settings-intro" }, t("searchBody")),
    h("section", { className: "permission-page permission-section skills-section" }, h("h3", {}, t("searchWith")),
      h("div", { className: "permission-card", role: "radiogroup", "aria-label": t("searchWith") },
        choice("auto", t("searchAuto"), t("searchAutoBody")),
        ...settings.engines.map(engine => choice(engine.id, engineName(engine), hint(engine), engine.ready || !options.current && settings.engine === engine.id)),
        choice("browser", t("searchBrowser"), t("searchBrowserBody")))),
    h("section", { className: "permission-page permission-section skills-section" }, h("h3", {}, t("searchKeys")),
      h("div", { className: "permission-card" }, ...keys.map(keyRow)), h("p", { className: "settings-note" }, t("searchCostNote"))));
  return page;
}

function keySheet(item: typeof keys[number], save: (json: object) => Promise<unknown>) {
  const view = sheet({ testID: "search-key-sheet", className: "shop-key-sheet", label: item.name });
  const address = item.field === "address";
  const input = h("input", { type: address ? "url" : "password", autocomplete: "off", spellcheck: false, className: "shop-key-input", placeholder: address ? "https://searx.example.org" : "",
    "aria-label": address ? t("searchAddress") : t("shopKey"), "data-testid": "search-key-field" }) as HTMLInputElement;
  const problem = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "search-key-error" });
  const done = h("button", { type: "button", className: "button primary", "data-testid": "search-key-save", onclick: async () => {
    const value = input.value.trim();
    if (!value) { problem.textContent = t("shopKeyMissing"); problem.hidden = false; input.focus(); return; }
    done.disabled = true;
    try { await save({ [item.id]: value }); view.close(); }
    catch (failure) { problem.textContent = hostText(failure instanceof Error ? failure.message : String(failure)); problem.hidden = false; input.focus(); }
    finally { done.disabled = false; }
  } }, t("save")) as HTMLButtonElement;
  view.dialog.replaceChildren(
    h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, item.name),
      h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), onclick: () => view.close() }, icon("close", 20)))),
    h("div", { className: "sheet-body shop-key-body" }, h("p", { className: "settings-intro" }, address ? t("searxngSheet") : t("searchKeySheet", { name: item.name })),
      h("label", { className: "shop-key-field" }, h("span", {}, address ? t("searchAddress") : t("shopKey")), input), problem,
      h("a", { href: item.link, target: "_blank", rel: "noopener", className: "shop-get-key" }, address ? t("searchAbout") : t("shopGetKey")),
      h("div", { className: "folder-actions" }, done)));
  input.focus();
}
