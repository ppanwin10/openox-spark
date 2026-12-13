// Decision 0113 §5 (OPENOX_CODE_CAPTURE): the pictures the Host took of the page the agent wrote, on the card of the request that took them: what the Host saw, shown as it saw it. A picture is read from the
// Host when it is drawn; one the agent has written over since is not the Host's, and the card says so instead of showing it.
import { sheet } from "./client";
import { h, icon } from "./dom";
import { locale, t } from "./i18n";

export interface ReviewSeenItem { page: string; at: number; commit?: string; problems?: number }

const clock = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
const place = (chat: number, entry: number, n: number) => `/api/conversations/${chat}/review/${entry}/picture/${n}`;
const fileName = (page: string) => page.split("/").at(-1) || page;
const trouble = (item: ReviewSeenItem) => item.problems ? t(item.problems === 1 ? "reviewSeenProblemOne" : "reviewSeenProblems", { n: item.problems }) : "";
/** When it was taken, the commit the repository was at, and what went wrong while it was taken. */
const detail = (item: ReviewSeenItem) => [clock(item.at), item.commit, trouble(item)].filter(Boolean).join(" · ");

/** One picture at full size, with the page it is of, the time and the commit. */
function openPicture(chat: number, entry: number, n: number, item: ReviewSeenItem) {
  const label = t("reviewSeenOpen", { page: item.page });
  const panel = sheet({ testID: "picture-sheet", className: "product-panel picture-sheet", label });
  const close = h("button", { type: "button", className: "icon-button", "aria-label": t("reviewSeenClose"), "data-testid": "picture-close", onclick: () => panel.close() }, icon("close", 18)) as HTMLButtonElement;
  const gone = h("p", { className: "picture-gone", hidden: true, "data-testid": "picture-gone" }, t("reviewSeenGone"));
  const image = h("img", { className: "picture-full", src: `${place(chat, entry, n)}?size=full`, alt: label, "data-testid": "picture-full" }) as HTMLImageElement;
  // The address differs from the small picture's so that the browser asks the Host again, rather than reusing the picture it holds: the sheet shows what the Host still has as it took it.
  image.onerror = () => { image.hidden = true; gone.hidden = false; };
  panel.dialog.replaceChildren(
    h("div", { className: "product-panel-head" },
      h("div", { className: "picture-title" },
        h("h2", { className: "product-panel-heading", "data-testid": "picture-title" }, fileName(item.page)),
        h("p", { className: "picture-detail", "data-testid": "picture-detail" }, detail(item))),
      close),
    h("div", { className: "product-panel-body picture-body", "data-testid": "picture-body" }, image, gone));
}

/** The row "Seen working": a small picture for each, and the way to open it full size. */
export function seenRow(chat: number, entry: number, seen: ReviewSeenItem[]): HTMLElement {
  const strip = h("div", { className: "review-seen-strip", "data-testid": "review-seen-strip" });
  seen.forEach((item, n) => {
    const thumbnail = h("img", { className: "review-seen-image", src: place(chat, entry, n), alt: "", "data-testid": "review-seen-image" }) as HTMLImageElement;
    const named = `${t("reviewSeenOpen", { page: item.page })} · ${detail(item)}`;
    const button = h("button", { type: "button", className: "review-seen-item", "data-testid": "review-seen-item", ...item.problems ? { "data-problems": String(item.problems) } : {}, "aria-label": named, title: named, onclick: () => openPicture(chat, entry, n, item) },
      h("span", { className: "review-seen-frame" }, thumbnail, item.problems ? h("span", { className: "review-seen-flag", "aria-hidden": "true", "data-testid": "review-seen-flag" }, "!") : ""));
    // A picture the Host no longer has as it took it is not shown (and there is nothing to open).
    thumbnail.onerror = () => button.replaceWith(h("p", { className: "review-seen-gone", role: "img", "aria-label": `${fileName(item.page)}: ${t("reviewSeenGone")}`, "data-testid": "review-seen-gone" }, icon("image", 18), t("reviewSeenGone")));
    strip.append(button);
  });
  return h("div", { className: "review-seen", "data-testid": "review-seen" },
    h("p", { className: "review-seen-label", "data-testid": "review-seen-label" }, t("reviewSeenLabel")),
    h("p", { className: "review-seen-hint", "data-testid": "review-seen-hint" }, t("reviewSeenHint")),
    strip);
}
