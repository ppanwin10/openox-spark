import type { DesktopFrame, DesktopStatus } from "./desktop";
import { h } from "./dom";
import { framePoint } from "./stage-input";

type Box = { x: number; y: number; width: number; height: number };
/** `id` is absent for a bridge that reports no displays: its one image shows the main display. */
type Shown = { id: number | undefined; name: string; box: Box; image: HTMLImageElement; frame: { width: number; height: number } };

const narrow = matchMedia("(max-width: 599px)");

function bounds(boxes: Box[]): Box {
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x, height: Math.max(...boxes.map(box => box.y + box.height)) - y };
}

const distance = (rect: DOMRect, x: number, y: number) => Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));

/** Decision 0052: the Host computer's displays in their macOS arrangement, scaled into one box. One display fills it as before; on a phone, one of several can be zoomed to fill it. */
export class DesktopDisplays {
  readonly element: HTMLElement;
  private shown: Shown[] = [];
  private arrangement = "";
  private zoomed: number | undefined;
  private readonly resized = new ResizeObserver(() => this.layout());

  constructor(element: HTMLElement) {
    this.element = element;
    this.resized.observe(element);
  }

  close() { this.resized.disconnect(); }

  get displays() { return this.shown.map(({ id, name }) => ({ id, name })); }
  get zoom() { return this.zoomed; }
  get live() { return this.shown.some(item => item.frame.width > 0); }
  get frameHeight() { return Math.max(0, ...this.shown.map(item => item.frame.height)); }

  /** True when the arrangement changed. */
  update(status: DesktopStatus) {
    const size = status.display ?? { width: 16, height: 10 };
    const next = status.displays?.length ? status.displays.map(({ id, name, x, y, width, height }) => ({ id: id as number | undefined, name, box: { x, y, width, height } }))
      : [{ id: undefined, name: "", box: { x: 0, y: 0, ...size } }];
    const arrangement = JSON.stringify(next);
    if (arrangement === this.arrangement) return false;
    this.arrangement = arrangement;
    const before = new Map(this.shown.map(item => [item.id, item]));
    this.shown = next.map(item => ({ ...item, image: before.get(item.id)?.image ?? h("img", { className: "desktop-frame", alt: "", draggable: "false" }),
      frame: before.get(item.id)?.frame ?? { width: 0, height: 0 } }));
    if (!this.shown.some(item => item.id === this.zoomed)) this.zoomed = undefined;
    this.element.replaceChildren(...this.shown.map(item => item.image));
    this.element.toggleAttribute("data-many", this.shown.length > 1);
    this.layout();
    return true;
  }

  show(frame: DesktopFrame) {
    const item = this.shown.find(entry => entry.id === frame.display);
    if (!item) return;
    item.frame = { width: frame.width, height: frame.height };
    item.image.src = `data:image/jpeg;base64,${frame.data}`;
    this.element.dataset.live = "true";
  }

  clear() {
    for (const item of this.shown) { item.frame = { width: 0, height: 0 }; item.image.removeAttribute("src"); }
    delete this.element.dataset.live;
  }

  zoomTo(id: number | undefined) {
    this.zoomed = id;
    this.layout();
  }

  /** The stage size to ask the Host for. On a phone with several displays, large enough that a zoomed display is as sharp as the stage. */
  request(width: number, height: number) {
    if (this.shown.length < 2 || !narrow.matches) return { width, height };
    const box = bounds(this.shown.map(item => item.box)), scale = width / Math.min(...this.shown.map(item => item.box.width));
    return { width: box.width * scale, height: box.height * scale };
  }

  /** Where a client point falls: the display under it, or with `clamp` the nearest one; `only` keeps a gesture on one display. */
  point(clientX: number, clientY: number, clamp = false, only?: number) {
    const items = only === undefined ? this.shown : this.shown.filter(item => item.id === only);
    for (const item of items) {
      const point = framePoint(item.image, item.frame, clientX, clientY);
      if (point) return { ...point, display: item.id };
    }
    if (!clamp) return undefined;
    const nearest = items.filter(item => item.frame.width).sort((a, b) =>
      distance(a.image.getBoundingClientRect(), clientX, clientY) - distance(b.image.getBoundingClientRect(), clientX, clientY))[0];
    const point = nearest && framePoint(nearest.image, nearest.frame, clientX, clientY, true);
    return point && { ...point, display: nearest.id };
  }

  private layout() {
    if (this.shown.length < 2) {
      this.element.style.removeProperty("--desktop-aspect");
      for (const item of this.shown) item.image.removeAttribute("style");
      return;
    }
    const view = (narrow.matches ? this.shown.find(item => item.id === this.zoomed)?.box : undefined) ?? bounds(this.shown.map(item => item.box));
    this.element.style.setProperty("--desktop-aspect", `${view.width} / ${view.height}`);
    const width = this.element.clientWidth, height = this.element.clientHeight, scale = Math.min(width / view.width, height / view.height);
    const left = (width - view.width * scale) / 2 - view.x * scale, top = (height - view.height * scale) / 2 - view.y * scale;
    for (const { image, box } of this.shown) Object.assign(image.style, { left: `${left + box.x * scale}px`, top: `${top + box.y * scale}px`,
      width: `${box.width * scale}px`, height: `${box.height * scale}px` });
  }
}
