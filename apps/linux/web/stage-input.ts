import type { TouchReader } from "./screen-gestures";

/** Pointer, touch and wheel input on a live screen image (a browser page or the Host computer's desktop), in 0–1 coordinates of the shown frame.
 * On a desktop with several displays, `display` names the one under the pointer. */
export type Contact = { id: number; x: number; y: number };
export type Gesture = { kind: "start" | "move" | "end" | "cancel"; points: Contact[]; at: number };
export type MouseInput = { type: "mouse"; kind: "move" | "down" | "up" | "cancel"; x: number; y: number; button: "none" | "left" | "middle" | "right"; buttons: number; clicks: number; modifiers: number; display?: number };
export type PointerInput = MouseInput | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number; display?: number } | { type: "touch"; events: Gesture[]; display?: number };
type Point = { x: number; y: number; scale: number; display?: number };

const on = (display: number | undefined) => display === undefined ? {} : { display };
/** Decision 0049, "Phone: zoom": a viewer's own magnification of the screen; none of it reaches the computer. */
export type Zoom = { scale(): number; zoomBy(factor: number, clientX: number, clientY: number): void; panBy(dx: number, dy: number): void; settle(): void;
  /** Decision 0064 (Z4): back to the whole screen. */
  reset?(): void };
// How far a finger moves before it counts as moving, how long a finger held on a zoomed screen waits before it drags the computer's pointer,
// and how much two fingers must spread or close to pinch rather than scroll.
const slop = 8, holdToDrag = 350, pinchRatio = 0.15;

/** Where a client point falls on a frame shown with object-fit: contain inside the image box. */
export function framePoint(image: HTMLElement, frame: { width: number; height: number }, clientX: number, clientY: number, clamp = false): Point | undefined {
  const rect = image.getBoundingClientRect();
  if (!frame.width || !rect.width) return undefined;
  const scale = Math.min(rect.width / frame.width, rect.height / frame.height);
  const width = frame.width * scale, height = frame.height * scale;
  const x = (clientX - rect.left - (rect.width - width) / 2) / width, y = (clientY - rect.top - (rect.height - height) / 2) / height;
  if (clamp) return { x: Math.min(Math.max(x, 0), 1), y: Math.min(Math.max(y, 0), 1), scale };
  return x < 0 || x > 1 || y < 0 || y > 1 ? undefined : { x, y, scale };
}

/** A touch gesture stays on the display where its first finger landed; `point` limits itself to `display` when given one. */
/** With `zoom`, touch gestures are sorted before anything is sent: two fingers spreading or closing zoom the view, and on a zoomed view one finger moves
 * it. A tap still clicks, a finger held still first drags, and two fingers moving together still scroll the computer, as without zoom. */
export function bindPointer(stage: HTMLElement, options: { point(clientX: number, clientY: number, clamp?: boolean, display?: number): Point | undefined; frameHeight(): number;
  send(input: PointerInput): void; beforeInput(): void; zoom?: Zoom;
  /** Decision 0064 (Z4): whether the computer takes this input (controlling) or it's only watched; given with `zoom`, a trackpad or mouse zooms too. */
  controlling?(): boolean;
  /** Decision 0069: while controlling in the app shell, touches are read as Trackpad or Touch (a reader), not sent as they are. */
  reader?(): TouchReader | undefined }) {
  let mouse: { id: number; button: MouseInput["button"]; clicks: number; x: number; y: number; display?: number } | undefined;
  let click = { at: -1000, x: 0, y: 0, button: -1, count: 0 };
  let touched: number | undefined;
  const fingers = new Map<number, Contact>();
  const touchLike = (event: PointerEvent) => event.pointerType === "touch" || event.pointerType === "pen";
  // remote: sent as it happens; wait: one finger on a zoomed view, not yet a tap, a move or a hold; pair: two fingers, not yet a pinch or a scroll;
  // local: a pinch or a move of the view, which the computer never sees.
  let mode: "remote" | "wait" | "pair" | "local" = "remote", held: Gesture[] = [], sent = false, moved = false, hold: ReturnType<typeof setTimeout> | undefined;
  let pinch: { distance: number; x: number; y: number } | undefined;
  const places = new Map<number, { x: number; y: number; startX: number; startY: number }>();
  const pair = () => {
    const [a, b] = [...places.values()];
    return a && b ? { distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : undefined;
  };
  const gesture = (kind: Gesture["kind"], at: number) => {
    const event: Gesture = { kind, points: [...fingers.values()].map(point => ({ ...point })), at };
    if (mode === "remote") { sent = true; options.send({ type: "touch", events: [event], ...on(touched) }); }
    else if (mode !== "local") held.push(event);
  };
  /** The gesture is for the computer after all: what was held goes now, in order. */
  const forward = () => {
    clearTimeout(hold);
    mode = "remote";
    if (held.length) { sent = true; options.send({ type: "touch", events: held, ...on(touched) }); }
    held = [];
  };
  /** The gesture stays here; a touch already sent is withdrawn, so it neither clicks nor drags. */
  const keep = (at: number) => {
    clearTimeout(hold);
    mode = "local";
    held = [];
    if (sent) options.send({ type: "touch", events: [{ kind: "cancel", points: [], at }], ...on(touched) });
    sent = false;
  };
  const slot = () => { const used = new Set([...fingers.values()].map(point => point.id)); let id = 0; while (used.has(id)) id += 1; return id; };
  // Touches a reader took stay with it until they lift, even if control ends meanwhile.
  let reading: TouchReader | undefined;
  const read = new Set<number>();
  const modifiers = (event: MouseEvent) => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
  stage.addEventListener("pointerdown", event => {
    options.beforeInput();
    if (touchLike(event)) {
      const reader = read.size ? reading : fingers.size ? undefined : options.reader?.();
      if (reader) {
        event.preventDefault();
        reading = reader;
        read.add(event.pointerId);
        reader.down(event);
        return;
      }
      const point = options.point(event.clientX, event.clientY, false, fingers.size ? touched : undefined);
      if (!point || fingers.size >= 10) return;
      event.preventDefault();
      if (!fingers.size) {
        touched = point.display;
        mode = options.zoom && options.zoom.scale() > 1.01 ? "wait" : "remote";
        held = []; sent = false; moved = false; pinch = undefined;
        if (mode === "wait") hold = setTimeout(() => { if (mode === "wait") forward(); }, holdToDrag);
      }
      fingers.set(event.pointerId, { id: slot(), x: point.x, y: point.y });
      places.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY });
      stage.setPointerCapture(event.pointerId);
      if (options.zoom && fingers.size === 2) {
        if (mode === "wait" || (mode === "remote" && !moved)) { clearTimeout(hold); mode = "pair"; }
        pinch = pair();
      } else if (fingers.size > 2 && mode === "pair") forward();
      gesture("start", event.timeStamp);
      return;
    }
    if (![0, 1, 2].includes(event.button)) return;
    const point = options.point(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    const count = event.button === click.button && event.timeStamp - click.at < 500 && Math.hypot(event.clientX - click.x, event.clientY - click.y) < 5
      ? click.count % 3 + 1 : 1;
    click = { at: event.timeStamp, x: event.clientX, y: event.clientY, button: event.button, count };
    mouse = { id: event.pointerId, button: (["left", "middle", "right"] as const)[event.button]!, clicks: count, x: point.x, y: point.y, display: point.display };
    stage.setPointerCapture(event.pointerId);
    stage.focus({ preventScroll: true });
    options.send({ type: "mouse", kind: "down", x: point.x, y: point.y, button: mouse.button, buttons: event.buttons, clicks: count, modifiers: modifiers(event), ...on(point.display) });
  });
  stage.addEventListener("pointermove", event => {
    if (read.has(event.pointerId)) { reading?.move(event); return; }
    const finger = fingers.get(event.pointerId);
    if (finger) {
      const place = places.get(event.pointerId)!, dx = event.clientX - place.x, dy = event.clientY - place.y;
      Object.assign(place, { x: event.clientX, y: event.clientY });
      if (mode === "local") {
        const now = pair();
        if (fingers.size >= 2 && pinch && now) {
          options.zoom!.zoomBy(now.distance / pinch.distance, pinch.x, pinch.y);
          options.zoom!.panBy(now.x - pinch.x, now.y - pinch.y);
          pinch = now;
        } else if (fingers.size === 1) options.zoom!.panBy(dx, dy);
        return;
      }
      const point = options.point(event.clientX, event.clientY, true, touched);
      if (!point || (point.x === finger.x && point.y === finger.y)) return;
      Object.assign(finger, { x: point.x, y: point.y });
      const travel = Math.hypot(event.clientX - place.startX, event.clientY - place.startY);
      if (mode === "wait" && travel > slop) {
        keep(event.timeStamp);
        options.zoom!.panBy(event.clientX - place.startX, event.clientY - place.startY);
        return;
      }
      if (mode === "pair" && pinch) {
        const now = pair()!;
        if (Math.abs(now.distance / pinch.distance - 1) > pinchRatio) {
          keep(event.timeStamp);
          options.zoom!.zoomBy(now.distance / pinch.distance, pinch.x, pinch.y);
          options.zoom!.panBy(now.x - pinch.x, now.y - pinch.y);
          pinch = now;
          return;
        }
        if (Math.hypot(now.x - pinch.x, now.y - pinch.y) > slop * 1.5) { gesture("move", event.timeStamp); forward(); return; }
      }
      if (mode === "remote" && fingers.size === 1 && travel > slop) moved = true;
      gesture("move", event.timeStamp);
      return;
    }
    if (touchLike(event)) return;
    const point = options.point(event.clientX, event.clientY, !!mouse);
    if (!point) return;
    if (mouse) {
      Object.assign(mouse, { x: point.x, y: point.y, display: point.display });
      if (Math.hypot(event.clientX - click.x, event.clientY - click.y) > 5) click.at = -1000;
    }
    options.send({ type: "mouse", kind: "move", x: point.x, y: point.y, button: mouse?.button ?? "none", buttons: event.buttons, clicks: 0, modifiers: modifiers(event), ...on(point.display) });
  });
  const end = (event: PointerEvent) => {
    if (read.delete(event.pointerId)) { reading?.up(event, event.type !== "pointerup"); if (!read.size) reading = undefined; return; }
    if (fingers.delete(event.pointerId)) {
      places.delete(event.pointerId);
      if (mode === "local") {
        if (event.type === "pointercancel") { fingers.clear(); places.clear(); }
        pinch = fingers.size >= 2 ? pair() : undefined;
        if (!fingers.size) { mode = "remote"; options.zoom?.settle(); }
        return;
      }
      if (event.type === "pointercancel") { fingers.clear(); places.clear(); gesture("cancel", event.timeStamp); }
      else gesture("end", event.timeStamp);
      // A quick tap on a zoomed view, or two fingers lifted before they moved, are for the computer.
      if (mode === "wait" || mode === "pair") forward();
      if (!fingers.size) { clearTimeout(hold); mode = "remote"; stage.focus({ preventScroll: true }); }
      return;
    }
    if (!mouse || event.pointerId !== mouse.id) return;
    const point = options.point(event.clientX, event.clientY, true) ?? mouse;
    options.send({ type: "mouse", kind: event.type === "pointerup" ? "up" : "cancel", x: point.x, y: point.y,
      button: mouse.button, buttons: 0, clicks: mouse.clicks, modifiers: modifiers(event), ...on(point.display) });
    if (event.type !== "pointerup") click.at = -1000;
    mouse = undefined;
    stage.focus({ preventScroll: true });
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
  stage.addEventListener("lostpointercapture", end);
  stage.addEventListener("contextmenu", event => event.preventDefault());
  // Two fingers on the screen are a pinch or the computer's scroll, never the page's.
  stage.addEventListener("touchmove", event => { if (event.touches.length > 1 && event.cancelable) event.preventDefault(); }, { passive: false });
  // Decision 0064 (Z4), in the app shell: a trackpad pinch (WebKit's gesture events in Safari and the Mac app, Ctrl with the wheel elsewhere) zooms the shared
  // screen around the pointer and never reaches the computer. Watching, a scroll moves around a zoomed screen and leaves the page to scroll at the whole screen;
  // controlling, a scroll goes to the computer, ⌥ with a scroll moves around instead, and the view follows the pointer near its edges.
  const zoom = options.zoom, trackpad = () => !!zoom && !!options.controlling && document.documentElement.hasAttribute("data-app-shell");
  let settling: ReturnType<typeof setTimeout> | undefined, gestureScale = 1;
  const settleSoon = () => { clearTimeout(settling); settling = setTimeout(() => zoom?.settle(), 250); };
  const centre = () => { const rect = stage.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; };
  const at = (event: Event) => {
    const { clientX, clientY } = event as Event & { clientX?: number; clientY?: number };
    return Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX || clientY) ? { x: clientX!, y: clientY! } : centre();
  };
  stage.addEventListener("gesturestart", event => {
    if (!trackpad() || fingers.size || read.size) return;
    event.preventDefault();
    gestureScale = 1;
  });
  stage.addEventListener("gesturechange", event => {
    if (!trackpad() || fingers.size || read.size) return;
    event.preventDefault();
    const scale = (event as Event & { scale?: number }).scale ?? 1, point = at(event);
    if (scale > 0 && gestureScale > 0) zoom!.zoomBy(scale / gestureScale, point.x, point.y);
    gestureScale = scale;
  });
  stage.addEventListener("gestureend", event => {
    if (!trackpad() || fingers.size || read.size) return;
    event.preventDefault();
    zoom!.settle();
  });
  stage.addEventListener("keydown", event => {
    if (!trackpad() || options.controlling!() || !(event.metaKey || event.ctrlKey) || event.altKey) return;
    const point = centre();
    if (event.key === "=" || event.key === "+") { zoom!.zoomBy(1.25, point.x, point.y); settleSoon(); }
    else if (event.key === "-" || event.key === "_") { zoom!.zoomBy(0.8, point.x, point.y); settleSoon(); }
    else if (event.key === "0") zoom!.reset?.();
    else return;
    event.preventDefault();
  });
  stage.addEventListener("pointermove", event => {
    if (!trackpad() || touchLike(event) || !options.controlling!() || zoom!.scale() <= 1.01) return;
    const rect = stage.getBoundingClientRect(), edge = 48, push = (distance: number) => distance < edge ? (edge - Math.max(distance, 0)) * 0.35 : 0;
    const dx = push(event.clientX - rect.left) - push(rect.right - event.clientX), dy = push(event.clientY - rect.top) - push(rect.bottom - event.clientY);
    if (dx || dy) zoom!.panBy(dx, dy);
  });
  stage.addEventListener("wheel", event => {
    if (trackpad()) {
      const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? stage.clientHeight : 1;
      if (event.ctrlKey) {
        event.preventDefault();
        zoom!.zoomBy(Math.exp(-event.deltaY * pixels * 0.01), event.clientX, event.clientY);
        settleSoon();
        return;
      }
      if (!options.controlling!() || event.altKey) {
        // The whole screen: the page scrolls as usual.
        if (zoom!.scale() <= 1.01) return;
        event.preventDefault();
        zoom!.panBy(-event.deltaX * pixels, -event.deltaY * pixels);
        return;
      }
    }
    event.preventDefault();
    const point = options.point(event.clientX, event.clientY);
    if (!point) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? options.frameHeight() : 1;
    options.send({ type: "scroll", x: point.x, y: point.y, deltaX: event.deltaX * unit / point.scale, deltaY: event.deltaY * unit / point.scale, ...on(point.display) });
  }, { passive: false });
}
