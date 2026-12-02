import { api, ask, failed, menu, sheet, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";

type Source = { enabled: boolean; keySaved: boolean };
type Shopping = { postcode: string; sources: { bestbuy: Source; ebay: Source }; status: Record<string, string> };
const retailers = [
  { id: "bestbuy", name: "Best Buy", status: "Best Buy", link: "https://developer.bestbuy.com/", fields: [{ id: "key", label: () => t("shopKey") }] },
  { id: "ebay", name: "eBay", status: "eBay", link: "https://developer.ebay.com/", fields: [{ id: "clientId", label: () => t("shopClientId") }, { id: "clientSecret", label: () => t("shopClientSecret") }] },
] as const;

/** Rich pages, shopping gate: Settings → Shopping, the sources the agent's shopping search uses. Keys stay on this Host and are only shown as saved. */
export async function shoppingSettings(options: { live(): boolean; refresh(): void }) {
  const settings = await api<Shopping>("/api/shopping");
  if (!options.live()) return null;
  const put = (json: object) => api("/api/shopping", { method: "PUT", json }).then(() => { toast(t("saved")); options.refresh(); });
  const save = (json: object) => put(json).catch(failed);
  const row = (retailer: typeof retailers[number]) => {
    const source = settings.sources[retailer.id], problem = settings.status[retailer.status];
    const state = !source.keySaved ? t("shopNotSetUp") : problem && problem !== "ready" ? problem : source.enabled ? t("shopReady") : t("shopOff");
    const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: source.enabled, disabled: !source.keySaved, "aria-label": retailer.name, "data-testid": `shop-toggle-${retailer.id}`,
      onchange: () => void save({ sources: { [retailer.id]: { enabled: (toggle as HTMLInputElement).checked } } }) });
    // Settings design (rich pages): a store without a key offers Set up, not a switch that can't be turned on.
    const control = !source.keySaved && document.documentElement.hasAttribute("data-rich-pages")
      ? h("button", { type: "button", className: "button secondary small", "data-testid": `shop-setup-${retailer.id}`, onclick: () => keySheet(retailer, put) }, t("connSetUp")) : toggle;
    const more = h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${retailer.name}`, title: t("moreOptions"), "data-testid": `shop-menu-${retailer.id}`,
      onclick: () => menu(more, [
        { label: source.keySaved ? t("shopChangeKey") : t("shopAddKey"), testID: "shop-key", run: () => keySheet(retailer, put) },
        { label: t("shopGetKey"), testID: "shop-get-key", run: () => void window.open(retailer.link, "_blank", "noopener") },
        ...source.keySaved ? [{ label: t("shopRemoveKey"), icon: "trash", destructive: true, separatorBefore: true, testID: "shop-remove", run: async () => {
          if (await ask({ title: t("searchRemoveTitle", { name: retailer.name }), message: t("shopRemoveBody", { name: retailer.name }), confirm: t("remove"), destructive: true, testID: "shop-remove-confirm" }) === "confirm") await save({ sources: { [retailer.id]: { enabled: false, ...Object.fromEntries(retailer.fields.map(f => [f.id, null])) } } });
        } }] : []]) }, icon("more", 18));
    return h("div", { className: "permission-row shop-row", "data-testid": `shop-row-${retailer.id}` }, icon("dollar", 18),
      h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, retailer.name), h("small", { "data-testid": `shop-state-${retailer.id}` }, source.keySaved ? `${t("shopKeySaved")} · ${state}` : state)), more, control);
  };
  const postcode = h("input", { type: "text", inputMode: "numeric", maxLength: 5, className: "shop-postcode", value: settings.postcode, placeholder: t("shopPostcodeExample"), "aria-label": t("shopPostcode"), "data-testid": "shop-postcode",
    "aria-describedby": "shop-postcode-error",
    onchange: () => {
      const value = (postcode as HTMLInputElement).value.trim(), valid = /^(\d{5})?$/.test(value);
      // The problem is shown under the field (a toast would read like a success and vanish).
      zipProblem.hidden = valid;
      if (valid) { postcode.removeAttribute("aria-invalid"); void save({ postcode: value }); } else postcode.setAttribute("aria-invalid", "true");
    } });
  const zipProblem = h("p", { className: "form-error shop-postcode-error", id: "shop-postcode-error", role: "alert", hidden: true, "data-testid": "shop-postcode-error" }, t("shopPostcodeInvalid"));
  return h("div", { className: "skills-settings shopping-settings", "data-testid": "shopping-settings" },
    h("p", { className: "settings-intro" }, t("shopBody")),
    h("section", { className: "permission-page permission-section skills-section" }, h("h3", {}, t("shopRetailers")),
      h("div", { className: "permission-card" }, ...retailers.map(row)), h("p", { className: "settings-note" }, t("shopKeysNote"))),
    h("section", { className: "permission-page permission-section skills-section" }, h("h3", {}, t("shopLocation")),
      h("div", { className: "permission-card" }, h("label", { className: "permission-row" }, icon("globe", 18),
        h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, t("shopPostcode")), h("small", {}, t("shopPostcodeBody"))), postcode)), zipProblem));
}

function keySheet(retailer: typeof retailers[number], save: (json: object) => Promise<unknown>) {
  const view = sheet({ testID: "shop-key-sheet", className: "shop-key-sheet", label: retailer.name });
  const inputs = retailer.fields.map(field => ({ id: field.id, input: h("input", { type: "password", autocomplete: "off", spellcheck: false, className: "shop-key-input", "aria-label": field.label(), "data-testid": `shop-field-${field.id}` }) as HTMLInputElement, label: field.label() }));
  const problem = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "shop-key-error" });
  const done = h("button", { type: "button", className: "button primary", "data-testid": "shop-key-save", onclick: async () => {
    const values = Object.fromEntries(inputs.map(item => [item.id, item.input.value.trim()]));
    if (Object.values(values).some(value => !value)) { problem.textContent = t("shopKeyMissing"); problem.hidden = false; inputs.find(item => !item.input.value.trim())?.input.focus(); return; }
    done.disabled = true;
    try { await save({ sources: { [retailer.id]: { enabled: true, ...values } } }); view.close(); }
    catch (failure) { problem.textContent = hostText(failure instanceof Error ? failure.message : String(failure)); problem.hidden = false; inputs[0]?.input.focus(); }
    finally { done.disabled = false; }
  } }, t("save")) as HTMLButtonElement;
  view.dialog.replaceChildren(
    h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, retailer.name),
      h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), onclick: () => view.close() }, icon("close", 20)))),
    h("div", { className: "sheet-body shop-key-body" }, h("p", { className: "settings-intro" }, t("shopKeyBody", { name: retailer.name })),
      ...inputs.map(item => h("label", { className: "shop-key-field" }, h("span", {}, item.label), item.input)), problem,
      h("a", { href: retailer.link, target: "_blank", rel: "noopener", className: "shop-get-key" }, t("shopGetKey")),
      h("div", { className: "folder-actions" }, done)));
  inputs[0]?.input.focus();
}
