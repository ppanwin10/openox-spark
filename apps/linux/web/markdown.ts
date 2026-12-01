import { codeBlock } from "./code";
import { copyText, h, icon } from "./dom";
import { isMermaid, mermaid } from "./mermaid";
import { renderComponent } from "./components";
import { t } from "./i18n";

export { copyText };

export type Resolve = (target: string) => { href: string; file: boolean; image: boolean; internal?: true; say?: string; product?: { price: string; was?: string; site: string; image?: string }; media?: "audio" | "video"; embed?: (title: string) => Node } | undefined;

// A file link's type (xlsx, pdf…) for the rich-pages file card.
const extensionOf = (href: string) => {
  const path = /[?&]path=([^&#]+)/.exec(href)?.[1] ?? href.split(/[?#]/)[0]!;
  return /\.([a-z0-9]{1,5})$/i.exec(decodeURIComponent(path))?.[1]?.toLowerCase() ?? "file";
};

function player(kind: "audio" | "video", href: string, label: string) {
  return h("span", { className: `media-player ${kind}` }, h(kind, { controls: true, preload: "metadata", src: href, "aria-label": label }),
    label ? h("a", { href, target: "_blank", rel: "noopener noreferrer", className: "file-link media-label" }, label) : null);
}

const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const rule = /^\s*([-*_])(\s*\1){2,}\s*$/;
const listItem = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const tableDivider = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const trailing = /[.,:;!?'")\]]+$/;
const entities = { amp: "&", lt: "<", gt: ">" };
const decodeEntities = (text: string) => text.replace(/&(amp|lt|gt);/g, (_, name: keyof typeof entities) => entities[name]);

function link(target: string, children: Node[], resolve: Resolve) {
  const resolved = resolve(target.trim());
  if (!resolved) return children;
  if (resolved.file && resolved.media) return [player(resolved.media, resolved.href, children.map(node => node.textContent ?? "").join("").trim())];
  if (resolved.product) {
    const { price, was, site, image } = resolved.product;
    const thumb = image ? h("img", { className: "product-card-image", src: image, alt: "", loading: "lazy", referrerpolicy: "no-referrer", width: 56, height: 56 }) : null;
    thumb?.addEventListener("error", () => thumb.remove(), { once: true });
    return [h("a", { href: resolved.href, target: "_blank", rel: "noopener noreferrer", className: `product-card${image ? " with-image" : ""}`, "data-testid": "product-card" }, thumb,
      h("span", { className: "product-card-name" }, ...children), h("span", { className: "product-card-site" }, site),
      h("span", { className: "product-card-price" }, h("strong", {}, price), was ? h("s", {}, was) : null))];
  }
  if (resolved.say !== undefined) {
    const text = resolved.say;
    return [h("button", { type: "button", className: "say-chip", "data-testid": "say-chip", onclick: (event: Event) => { if ((event.currentTarget as HTMLElement).getAttribute("aria-disabled") !== "true") window.dispatchEvent(new CustomEvent("ox-say", { detail: text })); } }, ...children)];
  }
  if (resolved.internal) return [h("a", { href: resolved.href, className: "space-link" }, ...children)];
  return [h("a", { href: resolved.href, target: "_blank", rel: "noopener noreferrer", className: resolved.file ? "file-link" : null, ...resolved.file ? { "data-ext": extensionOf(resolved.href) } : {} }, ...children)];
}

function image(alt: string, target: string, resolve: Resolve) {
  const resolved = resolve(target.trim());
  if (!resolved) return [document.createTextNode(alt)];
  if (resolved.file && resolved.media) return [player(resolved.media, resolved.href, alt)];
  if (resolved.file && resolved.image) {
    return [h("a", { href: resolved.href, target: "_blank", rel: "noopener noreferrer", className: "inline-image" },
      h("img", { src: resolved.href, alt, loading: "lazy" }))];
  }
  if (resolved.file && resolved.embed) return [resolved.embed(alt)];
  return [h("a", { href: resolved.href, target: "_blank", rel: "noopener noreferrer", className: resolved.file ? "file-link" : null, ...resolved.file ? { "data-ext": extensionOf(resolved.href) } : {} }, alt || target)];
}

export function inline(text: string, resolve: Resolve, sourceText = false): Node[] {
  const nodes: Node[] = [];
  let buffer = "";
  const flush = () => { if (buffer) { nodes.push(document.createTextNode(buffer)); buffer = ""; } };
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const previous = index === 0 ? " " : text[index - 1]!;
    let match: RegExpExecArray | null;
    if (rest[0] === "\\" && rest[1] && /[\\`*_{}[\]()#+\-.!~|><&"']/.test(rest[1])) { buffer += rest[1]; index += 2; continue; }
    if (rest[0] === "&" && (match = /^&(amp|lt|gt);/.exec(rest))) {
      buffer += decodeEntities(match[0]); index += match[0].length; continue;
    }
    if ((match = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) {
      const code = match[2]!.replace(/^ (.*) $/, "$1");
      flush(); nodes.push(h("code", {}, sourceText ? decodeEntities(code) : code)); index += match[0].length; continue;
    }
    if ((match = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
      flush(); nodes.push(...image(decodeEntities(match[1]!), match[2]!, resolve)); index += match[0].length; continue;
    }
    if ((match = /^\[((?:[^\]\\]|\\.)+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
      flush(); nodes.push(...link(match[2]!, inline(match[1]!, () => undefined, sourceText), resolve)); index += match[0].length; continue;
    }
    if ((match = /^<(https?:\/\/[^>\s]+)>/.exec(rest))) {
      flush(); nodes.push(...link(match[1]!, [document.createTextNode(match[1]!)], resolve)); index += match[0].length; continue;
    }
    if (/[\s(]/.test(previous) && (match = /^https?:\/\/[^\s<>]+/.exec(rest))) {
      const url = match[0].replace(trailing, "");
      flush(); nodes.push(...link(url, [document.createTextNode(url)], resolve)); index += url.length; continue;
    }
    if ((match = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest)) && (match[1] === "**" || /\W/.test(previous))) {
      flush(); nodes.push(h("strong", {}, ...inline(match[2]!, resolve, sourceText))); index += match[0].length; continue;
    }
    if ((match = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      flush(); nodes.push(h("del", {}, ...inline(match[1]!, resolve, sourceText))); index += match[0].length; continue;
    }
    if ((match = /^(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\1(?![*_])/.exec(rest)) && (match[1] === "*" || /\W/.test(previous))) {
      flush(); nodes.push(h("em", {}, ...inline(match[2]!, resolve, sourceText))); index += match[0].length; continue;
    }
    buffer += rest[0];
    index += 1;
  }
  flush();
  return nodes;
}

function paragraph(lines: string[], resolve: Resolve, sourceText = false) {
  const element = h("p");
  lines.forEach((line, position) => {
    if (position) element.append(h("br"));
    element.append(...inline(line.trim(), resolve, sourceText));
  });
  // A file link alone in its paragraph is a saved file the reply hands over; rich pages show it as a card.
  const only = element.childNodes.length === 1 ? element.firstChild : null;
  if (only instanceof HTMLAnchorElement && only.classList.contains("file-link")) only.classList.add("file-card-link");
  return element;
}

function cells(line: string) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(cell => cell.trim());
}

function list(lines: string[], start: number, resolve: Resolve, sourceText = false): [HTMLElement, number] {
  const first = listItem.exec(lines[start]!)!;
  const indent = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const element = ordered ? h("ol", { start: Number.parseInt(first[2]!, 10) === 1 ? null : Number.parseInt(first[2]!, 10) }) : h("ul");
  let index = start;
  while (index < lines.length) {
    const match = listItem.exec(lines[index]!);
    if (!match || match[1]!.length !== indent || /\d/.test(match[2]!) !== ordered) break;
    const body: string[] = [match[3]!];
    index += 1;
    const children: Node[] = [];
    while (index < lines.length) {
      const line = lines[index]!;
      const nested = listItem.exec(line);
      if (nested && nested[1]!.length > indent) {
        const [child, next] = list(lines, index, resolve, sourceText);
        children.push(child);
        index = next;
        continue;
      }
      if (!line.trim() || nested || !/^\s+/.test(line)) break;
      body.push(line.trim());
      index += 1;
    }
    const task = /^\[([ xX])\]\s+(.*)$/.exec(body[0]!);
    const item = h("li", { className: task ? "task" : null });
    if (task) { body[0] = task[2]!; item.append(h("span", { className: `task-box${task[1] === " " ? "" : " done"}`, "aria-hidden": "true" })); }
    item.append(...inline(body.join(" "), resolve, sourceText), ...children);
    element.append(item);
    while (index < lines.length && !lines[index]!.trim() && listItem.exec(lines[index + 1] ?? "")?.[1]?.length === indent) index += 1;
  }
  return [element, index];
}

export function markdown(text: string, resolve: Resolve, copyLabel = "Copy", streaming = false, mode: "default" | "source" | "notes" = "default") {
  const fragment = document.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const sourceText = mode === "source";
  const sourceQuotes = mode === "default" && (lines[0] === "From the inspected sources" || lines[0] === "公开来源原文");
  let index = 0;
  let buffer: string[] = [];
  const flush = () => { if (buffer.length) { fragment.append(paragraph(buffer, resolve, sourceText)); buffer = []; } };
  while (index < lines.length) {
    const line = lines[index]!;
    const open = fence.exec(line);
    if (open) {
      flush();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s*${open[1]![0] === "`" ? "`" : "~"}{${open[1]!.length},}\\s*$`).test(lines[index]!)) code.push(lines[index++]!);
      const closed = index < lines.length;
      index += 1;
      const copy = h("button", { type: "button", className: "copy", "aria-label": copyLabel, title: copyLabel, "data-testid": "copy-code" }, icon("copy", 16));
      copy.addEventListener("click", () => {
        const block = copy.closest<HTMLElement>(".code-block");
        copyText(copy, block?.dataset.source ?? block?.querySelector("code")?.textContent ?? "");
      });
      const source = sourceText ? decodeEntities(code.join("\n")) : code.join("\n");
      const component = mode === "default" && closed ? renderComponent(open[2] ?? "", source, { thirdParty: t("cardThirdParty"), map: t("cardMap") }) : null;
      if (component) { fragment.append(component); continue; }
      const block = codeBlock(source, open[2] ?? "", copy, streaming && !closed);
      fragment.append(mode === "default" && isMermaid(open[2] ?? "") && (!streaming || closed) ? mermaid(source, block) : block);
      continue;
    }
    if (!line.trim()) { flush(); index += 1; continue; }
    const title = heading.exec(line);
    if (title) { flush(); fragment.append(h(`h${Math.min(title[1]!.length + 2, 6)}` as "h3", {}, ...inline(title[2]!, resolve, sourceText))); index += 1; continue; }
    if (rule.test(line)) { flush(); fragment.append(h("hr")); index += 1; continue; }
    if (/^\s*>/.test(line)) {
      flush();
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index]!)) quoted.push(lines[index++]!.replace(/^\s*>\s?/, ""));
      const literal = sourceText || sourceQuotes;
      const content = sourceQuotes ? quoted.join("\n").replace(/\\([\\`*_{}[\]#!|~])/g, "$1") : quoted.join("\n");
      fragment.append(h("blockquote", {}, markdown(content, literal ? () => undefined : resolve, copyLabel, streaming && index === lines.length, literal ? "source" : mode)));
      continue;
    }
    if (line.includes("|") && tableDivider.test(lines[index + 1] ?? "") && lines[index + 1]!.includes("-")) {
      flush();
      const header = cells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) rows.push(cells(lines[index++]!));
      fragment.append(h("div", { className: "table" }, h("table", {},
        h("thead", {}, h("tr", {}, header.map(cell => h("th", {}, ...inline(cell, resolve, sourceText))))),
        h("tbody", {}, rows.map(row => h("tr", {}, header.map((_, column) => h("td", {}, ...inline(row[column] ?? "", resolve, sourceText)))))))));
      continue;
    }
    if (listItem.test(line)) {
      flush();
      const [element, next] = list(lines, index, resolve, sourceText);
      fragment.append(element);
      index = next;
      continue;
    }
    buffer.push(line);
    index += 1;
  }
  flush();
  return fragment;
}

const live = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? (node as Element).getAttribute("data-live") : null;

function morph(target: Node, source: Node) {
  if (target.nodeType !== Node.ELEMENT_NODE) { if (target.nodeValue !== source.nodeValue) target.nodeValue = source.nodeValue; return; }
  if (live(target) !== null) return;
  const element = target as Element, next = source as Element;
  const kept = (name: string) => name === "open" && element.tagName === "DETAILS";
  for (const { name } of [...element.attributes]) if (!next.hasAttribute(name) && !kept(name)) element.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (element.getAttribute(name) !== value && !kept(name)) element.setAttribute(name, value);
  morphChildren(target, source);
}

export function morphChildren(target: Node, source: Node) {
  const next = [...source.childNodes];
  next.forEach((child, index) => {
    const current = target.childNodes[index];
    if (!current) target.appendChild(child);
    else if (current.nodeType === child.nodeType && current.nodeName === child.nodeName && live(current) === live(child)) morph(current, child);
    else target.replaceChild(child, current);
  });
  while (target.childNodes.length > next.length) target.lastChild!.remove();
}

export function patchMarkdown(container: Element, text: string, resolve: Resolve, copyLabel = "Copy", streaming = false) {
  morphChildren(container, markdown(text, resolve, copyLabel, streaming));
}

export function closeOpen(text: string) {
  let body = text;
  const lineStart = body.lastIndexOf("\n") + 1;
  const last = body.slice(lineStart);
  if (last.trim() && /^\s*(#{1,6}|[-*+]|\d{1,9}[.)]?|>|`{1,2}|~{1,2}|\|)\s*$/.test(last)) body = body.slice(0, lineStart);
  if ((body.match(/^\s*(```|~~~)/gm) ?? []).length % 2) return body;
  const split = body.lastIndexOf("\n\n");
  const start = split < 0 ? 0 : split + 2;
  if ((body.slice(start).match(/`/g) ?? []).length % 2) return body.endsWith("`") ? body.slice(0, -1) : `${body}\``;
  const paragraph = body.slice(start);
  const bracket = paragraph.lastIndexOf("[");
  if (bracket >= 0 && !/^\[[^\]]*\]\([^)]*\)/.test(paragraph.slice(bracket)) && !/^\[[^\]]*\](?=[^(])/.test(paragraph.slice(bracket))) body = body.slice(0, start + bracket);
  const strong = ((body.slice(start).replace(/`[^`]*`/g, "").match(/\*\*/g) ?? []).length % 2) === 1;
  const opener = /\*\*\s*$/.exec(body);
  if (strong && opener) return body.slice(0, opener.index);
  if (strong && /[^*]\*$/.test(body)) body = body.slice(0, -1);
  else if (!strong && /(^|\s)\*$/.test(body)) return body.slice(0, -1);
  return strong ? `${body}**` : body;
}
