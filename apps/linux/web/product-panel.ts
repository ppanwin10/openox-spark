import { sheet, toast } from "./client";
import { h, icon } from "./dom";
import { t } from "./i18n";

type Item = { title: string; url: string; site: string; subtitle: string; price: string; was: string; badge: string; note: string; rating: string; hours: string; address: string; map: string; image: string };
export type PanelActions = { send(text: string): void; draft(text: string): void };

const textOf = (card: HTMLElement, selector: string) => card.querySelector(selector)?.textContent?.trim() ?? "";
function itemOf(card: HTMLElement): Item {
  const image = card.querySelector<HTMLImageElement>(".ox-card-image");
  return { title: textOf(card, ".ox-card-title"), url: (card as HTMLAnchorElement).href, site: textOf(card, ".ox-card-site"), subtitle: textOf(card, ".ox-card-subtitle"),
    price: textOf(card, ".ox-card-value strong"), was: textOf(card, ".ox-card-value s"), badge: textOf(card, ".ox-card-badge"), note: textOf(card, ".ox-card-note"),
    rating: textOf(card, ".ox-card-rating"), hours: textOf(card, ".ox-card-hours"), address: card.querySelector(".ox-card-address")?.firstChild?.textContent?.trim() ?? "",
    map: card.querySelector<HTMLAnchorElement>(".ox-card-map")?.href ?? "", image: image && image.isConnected && image.naturalWidth !== 0 ? image.src : "" };
}

const link = (className: string, href: string, label: string, testID: string) =>
  h("a", { className: `button ${className}`, href, target: "_blank", rel: "noopener noreferrer", "data-newTab": "1", "data-testid": testID }, label);

/** Actions follow the kind of card: a priced product can be bought (through the agent, which confirms first), a place gets directions, anything else opens. */
function actions(item: Item, done: () => void, act: PanelActions) {
  const store = item.site.split(" · ")[0]!;
  const ask = h("button", { type: "button", className: "button secondary", "data-testid": "product-ask", onclick: () => { done(); act.draft(t("productAskDraft", { name: item.title, url: item.url })); } }, t("productAsk"));
  if (item.price) return [h("button", { type: "button", className: "button primary", "data-testid": "product-buy", onclick: () => { done(); act.send(t("productBuyRequest", { name: item.title, site: store, url: item.url })); } }, t("productBuy")),
    link("secondary", item.url, t("productVisit"), "product-visit"), ask];
  if (item.map) return [link("primary", item.map, t("productDirections"), "product-directions"), link("secondary", item.url, t("productVisit"), "product-visit"), ask];
  return [link("primary", item.url, t("productOpen"), "product-visit"), ask];
}

/** Rich pages, like Muse: opening a card shows its details and actions in a panel (right on wide screens, a sheet on phones) instead of leaving for the site. */
export function openProductPanel(card: HTMLElement, act: PanelActions) {
  const siblings = [...card.closest("[data-testid=ox-cards]")?.querySelectorAll<HTMLElement>("[data-testid=ox-card]") ?? [card]];
  const view = sheet({ testID: "product-panel", className: "product-panel", label: textOf(card, ".ox-card-title") });
  const show = (current: HTMLElement) => {
    const item = itemOf(current), others = siblings.filter(other => other !== current);
    const share = h("button", { type: "button", className: "icon-button", "aria-label": t("productShare", { name: item.title }), "data-testid": "product-share", onclick: async () => {
      try { if (navigator.share) await navigator.share({ title: item.title, url: item.url }); else { await navigator.clipboard.writeText(item.url); toast(t("productLinkCopied")); } } catch {}
    } }, icon("share", 18));
    const close = h("button", { type: "button", className: "icon-button", "aria-label": t("productClose"), "data-testid": "product-close", onclick: () => view.close() }, icon("close", 18));
    const facts = [item.subtitle, item.rating, item.hours, item.address, item.note].filter(Boolean);
    view.dialog.dataset.kind = item.price ? "product" : item.map ? "place" : "link";
    view.dialog.replaceChildren(
      h("div", { className: "product-panel-head" }, h("h2", { className: "product-panel-heading" }, item.title), share, close),
      h("div", { className: "product-panel-body" },
        item.image ? h("div", { className: "product-panel-image", "data-testid": "product-image" }, h("img", { src: item.image, alt: "" })) : null,
        h("p", { className: "product-panel-site", "data-testid": "product-site" }, item.site),
        h("h3", { className: "product-panel-title", "data-testid": "product-title" }, item.title),
        item.price ? h("p", { className: "product-panel-price", "data-testid": "product-price" }, h("span", {}, item.price), item.was ? h("s", {}, item.was) : null,
          item.badge ? h("span", { className: "ox-card-badge" }, item.badge) : null) : null,
        h("div", { className: "product-panel-actions" }, ...actions(item, () => view.close(), act)),
        facts.length ? h("section", { className: "product-panel-info" }, h("h4", {}, t(item.price ? "productInfo" : "productDetails")), ...facts.map(fact => h("p", {}, fact))) : null,
        others.length ? h("section", { className: "product-panel-more" }, h("h4", {}, t(item.price ? "productMore" : "productMoreList")),
          h("div", { className: "product-panel-more-items" }, ...others.map(other => {
            const it = itemOf(other);
            return h("button", { type: "button", className: "product-more", "data-testid": "product-more", onclick: () => show(other) },
              h("span", { className: `product-more-image${it.image ? "" : " placeholder"}` }, it.image ? h("img", { src: it.image, alt: "" }) : null),
              h("span", { className: "product-more-title" }, it.title), it.price ? h("span", { className: "product-more-price" }, it.price) : null);
          }))) : null));
    view.dialog.querySelector<HTMLElement>(".product-panel-body")!.scrollTop = 0;
    close.focus();
  };
  show(card);
  return view;
}
