/** Pointer, touch and wheel input on a live screen image (a browser page or the Host computer's desktop), in 0–1 coordinates of the shown frame.
 * On a desktop with several displays, `display` names the one under the pointer. */
export type Contact = { id: number; x: number; y: number };
export type Gesture = { kind: "start" | "move" | "end" | "cancel"; points: Contact[]; at: number };
export type MouseInput = { type: "mouse"; kind: "move" | "down" | "up" | "cancel"; x: number; y: number; button: "none" | "left" | "middle" | "right"; buttons: number; clicks: number; modifiers: number; display?: number };
export type PointerInput = MouseInput | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number; display?: number } | { type: "touch"; events: Gesture[]; display?: number };
type Point = { x: number; y: number; scale: number; display?: number };

const on = (display: number | undefined) => display === undefined ? {} : { display };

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
export function bindPointer(stage: HTMLElement, options: { point(clientX: number, clientY: number, clamp?: boolean, display?: number): Point | undefined; frameHeight(): number;
  send(input: PointerInput): void; beforeInput(): void }) {
  let mouse: { id: number; button: MouseInput["button"]; clicks: number; x: number; y: number; display?: number } | undefined;
  let click = { at: -1000, x: 0, y: 0, button: -1, count: 0 };
  let touched: number | undefined;
  const fingers = new Map<number, Contact>();
  const touchLike = (event: PointerEvent) => event.pointerType === "touch" || event.pointerType === "pen";
  const gesture = (kind: Gesture["kind"], at: number) => options.send({ type: "touch", events: [{ kind, points: [...fingers.values()].map(point => ({ ...point })), at }], ...on(touched) });
  const slot = () => { const used = new Set([...fingers.values()].map(point => point.id)); let id = 0; while (used.has(id)) id += 1; return id; };
  const modifiers = (event: MouseEvent) => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
  stage.addEventListener("pointerdown", event => {
    options.beforeInput();
    if (touchLike(event)) {
      const point = options.point(event.clientX, event.clientY, false, fingers.size ? touched : undefined);
      if (!point || fingers.size >= 10) return;
      event.preventDefault();
      if (!fingers.size) touched = point.display;
      fingers.set(event.pointerId, { id: slot(), x: point.x, y: point.y });
      stage.setPointerCapture(event.pointerId);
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
    const finger = fingers.get(event.pointerId);
    if (finger) {
      const point = options.point(event.clientX, event.clientY, true, touched);
      if (!point || (point.x === finger.x && point.y === finger.y)) return;
      Object.assign(finger, { x: point.x, y: point.y });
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
    if (fingers.delete(event.pointerId)) {
      if (event.type === "pointercancel") { fingers.clear(); gesture("cancel", event.timeStamp); }
      else gesture("end", event.timeStamp);
      if (!fingers.size) stage.focus({ preventScroll: true });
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
  stage.addEventListener("wheel", event => {
    event.preventDefault();
    const point = options.point(event.clientX, event.clientY);
    if (!point) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? options.frameHeight() : 1;
    options.send({ type: "scroll", x: point.x, y: point.y, deltaX: event.deltaX * unit / point.scale, deltaY: event.deltaY * unit / point.scale, ...on(point.display) });
  }, { passive: false });
}
