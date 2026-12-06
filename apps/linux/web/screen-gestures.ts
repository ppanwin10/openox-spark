import { h } from "./dom";
import type { Haptic } from "./overlay-kit";
import type { MouseInput, PointerInput, Zoom } from "./stage-input";

/** Decision 0069: how a finger works on the shared screen while controlling it, in the app shell. Trackpad moves a pointer from wherever the finger lands;
 * Touch acts where the finger is. Both are read here into the Mac's mouse and scroll events; a pinch only zooms the view. */
export type PointerWay = "trackpad" | "touch";
type Point = { x: number; y: number; scale: number; display?: number };
/** A place on one of the Mac's displays, 0–1 across and down it. */
export type Spot = { display?: number; x: number; y: number };

// How far a finger moves before it counts as moving; the longest tap; the time and distance within which a second tap counts as a double tap
// (or, on Trackpad, starts a drag); how long a still finger takes to press on Touch; how much two fingers spread to pinch rather than scroll;
// how near an edge of a zoomed view the pointer brings the view along; how long the drawn pointer stays after it stops.
const slop = 8, tapTime = 300, doubleTime = 350, doubleDistance = 40, holdTime = 500, pinchRatio = 0.15, edge = 0.15, rest = 1_500;

export type ReaderOptions = {
  stage: HTMLElement;
  /** Where the pointer and the ring are drawn: the full-screen view, above the screens. */
  layer(): HTMLElement | null;
  way(): PointerWay;
  point(clientX: number, clientY: number, clamp?: boolean, display?: number): Point | undefined;
  /** Where a spot shows on the page; undefined while its display has no picture. */
  client(spot: Spot): { x: number; y: number } | undefined;
  /** The display the view is limited to, if any (a phone showing one of several). */
  only(): number | undefined;
  send(input: PointerInput): void;
  zoom: Zoom;
  /** After a click, a right-click or the end of a drag: a modifier held for one click lets go. */
  clicked(): void;
  haptic(kind: Haptic): void;
};

type Finger = { x: number; y: number; startX: number; startY: number; at: number; travel: number };

export class TouchReader {
  private readonly options: ReaderOptions;
  private readonly fingers = new Map<number, Finger>();
  private readonly arrow: SVGSVGElement;
  private readonly ring: HTMLElement;
  private spot: Spot | undefined;
  // One finger: "idle" until it moves or is held; "pointer" moves the Trackpad pointer; "drag" presses and drags; "scroll" and "pan" (Touch) move the Mac's
  // content or the view; "held" (Touch) is pressed and waiting to right-click or drag. Two fingers: "pair" until they pinch or scroll; then "pinch" or "scroll2".
  // "done" waits for every finger to lift after a gesture that ended early.
  private state: "idle" | "pointer" | "drag" | "scroll" | "pan" | "held" | "pair" | "pinch" | "scroll2" | "done" = "idle";
  private start: { spot: Spot | undefined; clientX: number; clientY: number; at: number } | undefined;
  private lastTap = { at: -1e9, x: 0, y: 0, count: 0 };
  // This touch landed soon after a tap and near it: another tap counts up (double-click), and on Trackpad a move drags.
  private repeat = false;
  private armed = false;
  private hold: ReturnType<typeof setTimeout> | undefined;
  private resting: ReturnType<typeof setTimeout> | undefined;
  private pair: { distance: number; x: number; y: number; at: number } | undefined;
  private last: { x: number; y: number; at: number } | undefined;

  constructor(options: ReaderOptions) {
    this.options = options;
    // The Mac's arrow, drawn where its pointer is going; the picture's own pointer catches up.
    this.arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.arrow.setAttribute("class", "control-pointer");
    this.arrow.setAttribute("viewBox", "0 0 20 28");
    this.arrow.setAttribute("width", "20");
    this.arrow.setAttribute("height", "28");
    this.arrow.setAttribute("aria-hidden", "true");
    this.arrow.dataset.testid = "control-pointer";
    // Its shadow is drawn in the SVG: a CSS filter on an element that moves leaves trails in WebKit.
    const shape = "M2 2v20.5l5.2-5 3.6 8.4 3.4-1.5-3.6-8.2H17.5z";
    for (const name of ["shade", "shape"]) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", shape);
      path.setAttribute("class", name);
      if (name === "shade") path.setAttribute("transform", "translate(0.8 1.2)");
      this.arrow.append(path);
    }
    this.ring = h("div", { className: "control-ring", "aria-hidden": "true", "data-testid": "control-ring", hidden: true });
  }

  /** Where the Trackpad pointer is, in the Mac's display coordinates. */
  get pointer() { return this.spot; }

  /** Trackpad: the pointer starts in the middle of what's shown (the Mac's own pointer isn't known until it's moved there). */
  centre() {
    const rect = this.options.stage.getBoundingClientRect();
    const point = this.options.point(rect.left + rect.width / 2, rect.top + rect.height / 2, true, this.options.only());
    if (!point) return;
    this.spot = { display: point.display, x: point.x, y: point.y };
    this.show();
  }

  /** The place a zoom from the bar centres on: the pointer on Trackpad, the middle of the view on Touch. */
  zoomCentre() {
    const at = this.options.way() === "trackpad" && this.spot ? this.options.client(this.spot) : undefined;
    if (at) return at;
    const rect = this.options.stage.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /** Ends whatever a gesture was doing (control ends, the view closes). A drag's release is returned rather than sent, for the caller to send
   * straight away: by then the view no longer sends input, and the Mac mustn't keep its button pressed. */
  reset(): PointerInput | undefined {
    let release: PointerInput | undefined;
    if (this.state === "drag") {
      const spot = this.options.way() === "trackpad" ? this.spot : this.dragSpot ?? this.start?.spot;
      if (spot) release = { type: "mouse", kind: "up", x: spot.x, y: spot.y, button: "left", buttons: 0, clicks: 1, modifiers: 0, ...spot.display === undefined ? {} : { display: spot.display } };
      this.dragSpot = undefined;
    }
    clearTimeout(this.hold);
    this.fingers.clear();
    this.state = "idle";
    this.armed = false;
    this.pair = undefined;
    this.ring.hidden = true;
    this.arrow.remove();
    this.ring.remove();
    return release;
  }

  /** Puts the drawn pointer where its spot now shows (after a zoom, a move of the view or a new size), and shows it for a moment. */
  redraw(show = false) {
    if (this.options.way() !== "trackpad" || !this.spot) { this.arrow.remove(); return; }
    const layer = this.options.layer(), at = this.options.client(this.spot);
    if (!layer || !at) { this.arrow.remove(); return; }
    if (this.arrow.parentNode !== layer) layer.append(this.arrow);
    const box = layer.getBoundingClientRect();
    this.arrow.style.transform = `translate(${Math.round((at.x - box.left) * 10) / 10}px, ${Math.round((at.y - box.top) * 10) / 10}px)`;
    if (show) this.show();
  }

  down(event: PointerEvent) {
    const now = event.timeStamp;
    if (this.fingers.size >= 2 || this.state === "done") { this.fingers.set(event.pointerId, this.finger(event)); return; }
    this.fingers.set(event.pointerId, this.finger(event));
    this.options.stage.setPointerCapture(event.pointerId);
    if (this.fingers.size === 2) { this.startPair(now); return; }
    const trackpad = this.options.way() === "trackpad";
    if (trackpad && !this.spot) this.centre();
    const point = this.options.point(event.clientX, event.clientY, false, this.options.only());
    this.start = { spot: point && { display: point.display, x: point.x, y: point.y }, clientX: event.clientX, clientY: event.clientY, at: now };
    this.last = { x: event.clientX, y: event.clientY, at: now };
    this.state = "idle";
    // Within 0.35 s of a tap and near it (Trackpad is looser: where the finger lands doesn't matter), another tap double-clicks; on Trackpad a move drags.
    this.repeat = now - this.lastTap.at <= doubleTime && Math.hypot(event.clientX - this.lastTap.x, event.clientY - this.lastTap.y) <= doubleDistance * (trackpad ? 2 : 1);
    this.armed = trackpad && this.repeat;
    clearTimeout(this.hold);
    if (!trackpad && this.start.spot) this.hold = setTimeout(() => this.press(), holdTime);
  }

  move(event: PointerEvent) {
    const finger = this.fingers.get(event.pointerId);
    if (!finger) return;
    const dx = event.clientX - finger.x, dy = event.clientY - finger.y;
    Object.assign(finger, { x: event.clientX, y: event.clientY });
    finger.travel = Math.max(finger.travel, Math.hypot(event.clientX - finger.startX, event.clientY - finger.startY));
    if (this.state === "done") return;
    if (this.fingers.size >= 2) { this.movePair(); return; }
    const trackpad = this.options.way() === "trackpad", moving = finger.travel > slop;
    if (this.state === "idle") {
      if (!moving) return;
      clearTimeout(this.hold);
      if (trackpad) {
        this.state = this.armed ? "drag" : "pointer";
        if (this.armed) this.pressAtPointer();
      } else this.state = this.options.zoom.scale() > 1.01 ? "pan" : "scroll";
      // The first movement counts from where the finger landed.
      this.follow(event.clientX - finger.startX, event.clientY - finger.startY, event.timeStamp);
      return;
    }
    if (this.state === "held") {
      if (!moving) return;
      this.state = "drag";
      this.ring.hidden = true;
      const spot = this.start!.spot!;
      this.mouse("move", spot, "none");
      this.mouse("down", spot, "left", 1);
      this.options.haptic("light");
      this.follow(dx, dy, event.timeStamp, event);
      return;
    }
    this.follow(dx, dy, event.timeStamp, event);
  }

  up(event: PointerEvent, cancelled: boolean) {
    const finger = this.fingers.get(event.pointerId);
    if (!finger) return;
    this.fingers.delete(event.pointerId);
    const now = event.timeStamp, remaining = this.fingers.size;
    if (this.state === "pair" || this.state === "pinch" || this.state === "scroll2" || this.state === "done") {
      // Two fingers lifted before they moved, quickly: a right-click (at the pointer on Trackpad, between the fingers on Touch).
      if (this.state === "pair" && !cancelled && this.pair && now - this.pair.at <= tapTime && finger.travel <= slop) this.rightClick();
      if (this.state === "pinch") this.options.zoom.settle();
      this.state = remaining ? "done" : "idle";
      if (!remaining) { this.pair = undefined; this.redraw(); }
      return;
    }
    clearTimeout(this.hold);
    const trackpad = this.options.way() === "trackpad";
    switch (this.state) {
      case "idle":
        if (cancelled || !this.start) break;
        if (trackpad ? now - this.start.at <= tapTime : !!this.start.spot) this.tap(event.clientX, event.clientY, now);
        break;
      case "held":
        this.ring.hidden = true;
        if (!cancelled && this.start?.spot) { const spot = this.start.spot; this.mouse("move", spot, "none"); this.click(spot, "right", 1); }
        break;
      case "drag": this.release(); break;
      case "pan": this.options.zoom.settle(); break;
      default: break;
    }
    this.state = "idle";
    this.armed = false;
  }

  private finger(event: PointerEvent): Finger { return { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, at: event.timeStamp, travel: 0 }; }

  /** Touch: a finger held still is pressed: a ring and a haptic; lifting right-clicks, moving drags. */
  private press() {
    if (this.state !== "idle" || this.fingers.size !== 1 || !this.start?.spot) return;
    this.state = "held";
    const layer = this.options.layer();
    if (layer) {
      if (this.ring.parentNode !== layer) layer.append(this.ring);
      const box = layer.getBoundingClientRect();
      this.ring.style.transform = `translate(${this.start.clientX - box.left}px, ${this.start.clientY - box.top}px)`;
      this.ring.hidden = false;
    }
    this.options.haptic("medium");
  }

  private tap(clientX: number, clientY: number, now: number) {
    const trackpad = this.options.way() === "trackpad";
    const spot = trackpad ? this.spot : this.start?.spot;
    if (!spot) return;
    const count = this.repeat ? this.lastTap.count % 3 + 1 : 1;
    this.lastTap = { at: now, x: clientX, y: clientY, count };
    this.mouse("move", spot, "none");
    this.click(spot, "left", count);
    if (trackpad) this.redraw(true);
  }

  private click(spot: Spot, button: "left" | "right", clicks: number) {
    this.mouse("down", spot, button, clicks);
    this.mouse("up", spot, button, clicks);
    this.options.clicked();
  }

  private rightClick() {
    if (this.options.way() === "trackpad") { if (this.spot) { this.mouse("move", this.spot, "none"); this.click(this.spot, "right", 1); } return; }
    const pair = this.pair;
    const point = pair && this.options.point(pair.x, pair.y, true, this.options.only());
    if (!point) return;
    const spot = { display: point.display, x: point.x, y: point.y };
    this.mouse("move", spot, "none");
    this.click(spot, "right", 1);
  }

  /** Trackpad: the second touch of a tap-then-drag presses where the pointer is. */
  private pressAtPointer() {
    if (!this.spot) return;
    this.mouse("move", this.spot, "none");
    this.mouse("down", this.spot, "left", 1);
    this.options.haptic("light");
  }

  private release() {
    const spot = this.options.way() === "trackpad" ? this.spot : this.dragSpot ?? this.start?.spot;
    this.dragSpot = undefined;
    if (spot) this.mouse("up", spot, "left", 1);
    this.options.clicked();
  }
  private dragSpot: Spot | undefined;

  /** One finger moved by (dx, dy) since its last move. */
  private follow(dx: number, dy: number, at: number, event?: PointerEvent) {
    switch (this.state) {
      case "pointer": case "drag":
        if (this.options.way() === "trackpad") { this.movePointer(dx, dy, at, this.state === "drag"); return; }
        if (event) {
          // Touch: the drag follows the finger on the display it started on.
          const point = this.options.point(event.clientX, event.clientY, true, this.start?.spot?.display);
          if (point) { this.dragSpot = { display: point.display, x: point.x, y: point.y }; this.mouse("move", this.dragSpot, "left"); }
        }
        return;
      case "pan": this.options.zoom.panBy(dx, dy); return;
      case "scroll": if (this.start?.spot) this.scroll(this.start.spot, dx, dy, this.start.clientX, this.start.clientY); return;
      default: return;
    }
  }

  /** Trackpad: the pointer moves with the finger, further for a quick move; a zoomed view comes along near its edges. */
  private movePointer(dx: number, dy: number, at: number, pressed: boolean) {
    // A pointer whose display went away starts again in the middle.
    if (!this.spot || !this.options.client(this.spot)) this.centre();
    const from = this.spot && this.options.client(this.spot);
    if (!from) return;
    const elapsed = Math.max(at - (this.last?.at ?? at - 16), 1), speed = Math.hypot(dx, dy) / elapsed;
    this.last = { x: from.x, y: from.y, at };
    const gain = 1 + Math.min(Math.max((speed - 0.25) * 1.2, 0), 1.6);
    let x = from.x + dx * gain, y = from.y + dy * gain;
    const point = this.options.point(x, y, true, this.options.only());
    if (!point) return;
    this.spot = { display: point.display, x: point.x, y: point.y };
    if (this.options.zoom.scale() > 1.01) {
      // The view comes along so the pointer stays at least 15% inside it.
      const rect = this.options.stage.getBoundingClientRect(), at2 = this.options.client(this.spot);
      if (at2) {
        x = at2.x; y = at2.y;
        const mx = rect.width * edge, my = rect.height * edge;
        const panX = x < rect.left + mx ? rect.left + mx - x : x > rect.right - mx ? rect.right - mx - x : 0;
        const panY = y < rect.top + my ? rect.top + my - y : y > rect.bottom - my ? rect.bottom - my - y : 0;
        if (panX || panY) this.options.zoom.panBy(panX, panY);
      }
    }
    this.mouse("move", this.spot, pressed ? "left" : "none");
    this.redraw(true);
  }

  private scroll(spot: Spot, dx: number, dy: number, clientX: number, clientY: number) {
    const point = this.options.point(clientX, clientY, true, spot.display);
    const scale = point?.scale ?? 1;
    // Natural scrolling: the content follows the fingers.
    this.options.send({ type: "scroll", x: spot.x, y: spot.y, deltaX: -dx / scale, deltaY: -dy / scale, ...spot.display === undefined ? {} : { display: spot.display } });
  }

  private startPair(now: number) {
    clearTimeout(this.hold);
    this.ring.hidden = true;
    // A second finger ends what the first was doing; a drag lets go.
    if (this.state === "drag") this.release();
    this.state = "pair";
    this.armed = false;
    this.pair = { ...this.middle(), at: now };
  }

  private middle() {
    const [a, b] = [...this.fingers.values()];
    return a && b ? { distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : { distance: 1, x: 0, y: 0 };
  }

  private movePair() {
    if (!this.pair || this.fingers.size !== 2) return;
    const now = this.middle(), ratio = now.distance / this.pair.distance;
    if (this.state === "pair") {
      if (Math.abs(ratio - 1) > pinchRatio) this.state = "pinch";
      else if (Math.hypot(now.x - this.pair.x, now.y - this.pair.y) > slop * 1.5) this.state = "scroll2";
      else return;
    }
    if (this.state === "pinch") {
      this.options.zoom.zoomBy(ratio, this.pair.x, this.pair.y);
      this.options.zoom.panBy(now.x - this.pair.x, now.y - this.pair.y);
      this.pair = { ...now, at: this.pair.at };
      this.redraw();
      return;
    }
    const dx = now.x - this.pair.x, dy = now.y - this.pair.y;
    this.pair = { ...now, at: this.pair.at };
    if (this.options.way() === "trackpad") {
      const at = this.spot && this.options.client(this.spot);
      if (this.spot && at) this.scroll(this.spot, dx, dy, at.x, at.y);
      return;
    }
    const point = this.options.point(now.x, now.y, true, this.options.only());
    if (point) this.scroll({ display: point.display, x: point.x, y: point.y }, dx, dy, now.x, now.y);
  }

  private mouse(kind: MouseInput["kind"], spot: Spot, button: MouseInput["button"], clicks = 0) {
    const pressed = button !== "none" && kind !== "up";
    this.options.send({ type: "mouse", kind, x: spot.x, y: spot.y, button, buttons: pressed ? button === "right" ? 2 : 1 : 0, clicks, modifiers: 0,
      ...spot.display === undefined ? {} : { display: spot.display } });
  }

  /** The drawn pointer shows, then fades once it has rested. */
  private show() {
    if (this.options.way() !== "trackpad") return;
    this.arrow.classList.remove("resting");
    if (!this.arrow.parentNode) this.redraw();
    clearTimeout(this.resting);
    this.resting = setTimeout(() => this.arrow.classList.add("resting"), rest);
  }
}
