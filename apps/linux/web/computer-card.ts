import { h, icon, type IconName } from "./dom";

/** Decision 0054 (cards and sections): every Computer page section is a card with an icon tile, a title, a status chip and its main action. */
export type ChipTone = "on" | "off" | "attention" | "count";

export function cardChip(testID: string) {
  return h("span", { className: "computer-chip", "data-testid": testID });
}

export function setChip(chip: HTMLElement, text: string, tone: ChipTone) {
  chip.textContent = text;
  chip.dataset.tone = tone;
}

export function cardHead(id: string, glyph: IconName, title: string | Node, chip: HTMLElement | null, action: HTMLElement | null) {
  return h("header", { className: "computer-card-head" },
    h("span", { className: "computer-card-icon", "aria-hidden": "true" }, icon(glyph, 20)),
    h("div", { className: "computer-card-heading" }, h("h2", { id: `${id}-title` }, title), chip),
    action);
}

/** Something that needs the person, with the button that fixes it. */
export function callout(text: string, testID: string, action?: HTMLElement | null) {
  return h("div", { className: "computer-callout", role: "note", "data-testid": testID },
    h("span", { className: "computer-callout-text" }, h("span", { className: "computer-callout-icon", "aria-hidden": "true" }, icon("warning", 16)), h("span", {}, text)),
    action ?? null);
}
