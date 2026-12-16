import type { DesktopFrame, DesktopStatus } from "./desktop";
import { h } from "./dom";
import { framePoint } from "./stage-input";

type Box = { x: number; y: number; width: number; height: number };
/** `id` is absent for a bridge that reports no displays: its one image shows the main display. `decoding` is its next picture while that's being decoded,
 * and `waiting` the newest frame that came meanwhile. */
type Shown = { id: number | undefined; name: string; box: Box; image: HTMLImageElement; frame: { width: number; height: number }; decoding?: HTMLImageElement;
  waiting?: DesktopFrame };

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
  // Decision 0049, "Phone: zoom": a pinch magnifies the fitted layout; `x` and `y` place it in stage pixels.
  private view = { scale: 1, x: 0, y: 0 };
  private readonly resized = new ResizeObserver(() => this.layout());
  /** Decision 0069: told after every layout (a zoom, a move of the view, a new size), so what's drawn over the screens can follow. */
  onLayout?: () => void;

  constructor(element: HTMLElement) {
    this.element = element;
    this.resized.observe(element);
  }

  close() { this.resized.disconnect(); }

  get displays() { return this.shown.map(({ id, name }) => ({ id, name })); }
  get zoom() { return this.zoomed; }
  get live() { return this.shown.some(item => item.frame.width > 0); }
  get frameHeight() { return Math.max(0, ...this.shown.map(item => item.frame.height)); }
  get magnification() { return this.view.scale; }
  /** Decision 0069: whether one display can be shown alone (a phone with several), and the one that is, if any; the same test as the layout's. */
  get pickable() { return this.shown.length > 1 && narrow.matches; }
  get alone() { return this.pickable ? this.zoomed : undefined; }

  /** Zooms by `factor` around a client point, which stays under the fingers: from the whole screen (1) to six times. */
  zoomBy(factor: number, clientX: number, clientY: number) {
    const rect = this.element.getBoundingClientRect(), x = clientX - rect.left, y = clientY - rect.top;
    const scale = Math.min(Math.max(this.view.scale * factor, 1), 6), ratio = scale / this.view.scale;
    this.view = { scale, x: x - (x - this.view.x) * ratio, y: y - (y - this.view.y) * ratio };
    this.layout();
  }

  /** Moves the zoomed view; the screens always cover the stage. */
  panBy(dx: number, dy: number) {
    if (this.view.scale <= 1) return;
    this.view.x += dx;
    this.view.y += dy;
    this.layout();
  }

  /** After a pinch, a view close to the whole screen snaps back to it. */
  settle() { if (this.view.scale > 1 && this.view.scale < 1.05) this.unzoom(); }

  unzoom() {
    this.view = { scale: 1, x: 0, y: 0 };
    this.layout();
  }

  /** True when the arrangement changed. */
  update(status: DesktopStatus) {
    const size = status.display ?? { width: 16, height: 10 };
    const next = status.displays?.length ? status.displays.map(({ id, name, x, y, width, height }) => ({ id: id as number | undefined, name, box: { x, y, width, height } }))
      : [{ id: undefined, name: "", box: { x: 0, y: 0, ...size } }];
    const arrangement = JSON.stringify(next);
    if (arrangement === this.arrangement) return false;
    this.arrangement = arrangement;
    const before = new Map(this.shown.map(item => [item.id, item]));
    // A display that stays keeps its picture, and the one being decoded for it.
    this.shown = next.map(item => { const old = before.get(item.id); return { ...item, image: old?.image ?? h("img", { className: "desktop-frame", alt: "", draggable: "false" }),
      frame: old?.frame ?? { width: 0, height: 0 }, ...old?.decoding ? { decoding: old.decoding } : {}, ...old?.waiting ? { waiting: old.waiting } : {} }; });
    if (!this.shown.some(item => item.id === this.zoomed)) this.zoomed = undefined;
    this.element.replaceChildren(...this.shown.map(item => item.image));
    this.element.toggleAttribute("data-many", this.shown.length > 1);
    this.layout();
    return true;
  }

  /** The first picture shows at once. Each later one is decoded first and then takes the shown one's place, so the screen keeps a picture between two:
   * on the iPhone, WebKit paints a new picture as nothing until it's decoded, and the screen flashed black whenever decoding fell behind the frames (the
   * owner's recording of 12-06). Frames that come while one is decoded wait, the newest only. */
  show(frame: DesktopFrame) {
    const item = this.shown.find(entry => entry.id === frame.display);
    if (!item) return;
    this.element.dataset.live = "true";
    if (!item.image.getAttribute("src")) {
      item.frame = { width: frame.width, height: frame.height };
      if (frame.stamp) item.image.dataset.stamp = frame.stamp; else delete item.image.dataset.stamp;
      item.image.src = `data:image/jpeg;base64,${frame.data}`;
      return;
    }
    if (item.decoding) { item.waiting = frame; return; }
    this.decodeNext(item, frame);
  }

  private decodeNext(item: Shown, frame: DesktopFrame) {
    const next = h("img", { className: "desktop-frame", alt: "", draggable: "false" }) as HTMLImageElement;
    if (frame.stamp) next.dataset.stamp = frame.stamp;
    next.src = `data:image/jpeg;base64,${frame.data}`;
    item.decoding = next;
    void next.decode().then(() => true, () => false).then(decoded => {
      // Only a display still waiting for this very picture takes it: one cleared meanwhile, or gone from the arrangement (even if back since), has
      // started again without it. A rearrangement that keeps the display keeps it waiting.
      const current = this.shown.find(entry => entry.id === item.id);
      if (!current || current.decoding !== next) return;
      current.decoding = undefined;
      const waiting = current.waiting;
      current.waiting = undefined;
      // A picture that can't be decoded is skipped; the last one stays.
      if (decoded) {
        const style = current.image.getAttribute("style");
        if (style !== null) next.setAttribute("style", style);
        current.image.replaceWith(next);
        current.image = next;
        current.frame = { width: frame.width, height: frame.height };
      }
      if (waiting) this.decodeNext(current, waiting);
    });
  }

  clear() {
    for (const item of this.shown) { item.frame = { width: 0, height: 0 }; item.image.removeAttribute("src"); item.decoding = undefined; item.waiting = undefined; }
    delete this.element.dataset.live;
  }

  zoomTo(id: number | undefined) {
    this.zoomed = id;
    this.unzoom();
  }

  /** The stage size to ask the Host for. On a phone with several displays, large enough that a zoomed display is as sharp as the stage. */
  request(width: number, height: number) {
    // A zoomed view asks for sharper frames, up to two and a half times its size (the Host caps the size it sends).
    const magnified = Math.min(this.view.scale, 2.5);
    if (this.shown.length < 2 || !narrow.matches) return { width: width * magnified, height: height * magnified };
    const box = bounds(this.shown.map(item => item.box)), scale = width / Math.min(...this.shown.map(item => item.box.width)) * magnified;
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

  /** Where a point of a display (0–1 across and down) shows on the page: the inverse of `point`. Undefined while that display has no picture. */
  clientPoint(display: number | undefined, x: number, y: number, stamp?: string) {
    const item = this.shown.find(entry => entry.id === display);
    if (!item || !item.frame.width) return undefined;
    if (stamp && (item.image.dataset.stamp !== stamp || !item.image.complete || !item.image.naturalWidth ||
      item.decoding && item.decoding.dataset.stamp !== stamp || item.waiting && item.waiting.stamp !== stamp)) return undefined;
    const rect = item.image.getBoundingClientRect();
    const scale = Math.min(rect.width / item.frame.width, rect.height / item.frame.height);
    const width = item.frame.width * scale, height = item.frame.height * scale;
    return { x: rect.left + (rect.width - width) / 2 + x * width, y: rect.top + (rect.height - height) / 2 + y * height };
  }

  private layout() {
    this.place();
    this.onLayout?.();
  }

  private place() {
    const width = this.element.clientWidth, height = this.element.clientHeight;
    let placed: { image: HTMLImageElement; box: Box }[];
    if (this.shown.length < 2) {
      this.element.style.removeProperty("--desktop-aspect");
      const item = this.shown[0];
      if (!item || this.view.scale === 1) { for (const shown of this.shown) shown.image.removeAttribute("style"); this.view = { scale: 1, x: 0, y: 0 }; return; }
      // A zoomed single display is laid out like several: fitted, then magnified.
      const size = item.frame.width ? item.frame : item.box, fit = Math.min(width / size.width, height / size.height);
      placed = [{ image: item.image, box: { x: (width - size.width * fit) / 2, y: (height - size.height * fit) / 2, width: size.width * fit, height: size.height * fit } }];
    } else {
      const view = (narrow.matches ? this.shown.find(item => item.id === this.zoomed)?.box : undefined) ?? bounds(this.shown.map(item => item.box));
      this.element.style.setProperty("--desktop-aspect", `${view.width} / ${view.height}`);
      const scale = Math.min(width / view.width, height / view.height);
      const left = (width - view.width * scale) / 2 - view.x * scale, top = (height - view.height * scale) / 2 - view.y * scale;
      placed = this.shown.map(({ image, box }) => ({ image, box: { x: left + box.x * scale, y: top + box.y * scale, width: box.width * scale, height: box.height * scale } }));
    }
    // The magnified screens cover the stage on each axis where they're larger than it, and stay centred where they aren't.
    const { scale } = this.view, all = bounds(placed.map(item => item.box));
    const fit = (offset: number, start: number, span: number, room: number) => span * scale <= room ? (room - span * scale) / 2 - start * scale
      : Math.min(Math.max(offset, room - (start + span) * scale), -start * scale);
    this.view.x = scale === 1 ? 0 : fit(this.view.x, all.x, all.width, width);
    this.view.y = scale === 1 ? 0 : fit(this.view.y, all.y, all.height, height);
    for (const { image, box } of placed) Object.assign(image.style, { left: `${box.x * scale + this.view.x}px`, top: `${box.y * scale + this.view.y}px`,
      width: `${box.width * scale}px`, height: `${box.height * scale}px` });
  }
}
