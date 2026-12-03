import { OxError, type FunctionCall } from "@openox/agent/linux";
import { computerUseEnabled } from "../config";
import { isDesktopKey, type CommandResult, type Computer } from "../computer";
import { approvalAnswer, Approvals, recordApproval } from "./approvals";
import { commitLabel, secretField } from "./browser/session";
import type { VMFactory } from "./context";
import { acceptsImages } from "./web/attach";

type App = { name: string; bundleID: string; pid: number };
type Front = { app: App | null; window: { title: string } | null };
type Point = { x: number; y: number };
type Element = Point & { id: string; role: string; label: string; value?: string; secure?: true; enabled?: false; width: number; height: number };
type Observation = Front & { id: string; conversation: number; elements: Map<string, Element>; screenshot?: string };

const limits = { elements: 150, label: 200, value: 1_000, outline: 36_000, screenshot: 5_000_000 };
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
const fraction = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(Math.max(value, 0), 1) * 1_000) / 1_000 : 0;
const appOf = (value: unknown): App | null => isObject(value) && typeof value.name === "string" && typeof value.bundleID === "string" && Number.isInteger(value.pid)
  ? { name: text(value.name, limits.label), bundleID: text(value.bundleID, limits.label), pid: value.pid as number } : null;
const windowOf = (value: unknown) => isObject(value) && typeof value.title === "string" ? { title: text(value.title, 300) } : null;
const displayOf = (value: unknown) => isObject(value) && typeof value.width === "number" && typeof value.height === "number" && value.width > 0 && value.height > 0
  && Number.isFinite(value.width) && Number.isFinite(value.height) ? { width: Math.round(value.width), height: Math.round(value.height) } : null;
const jpeg = (value: unknown): value is string => typeof value === "string" && value.length <= limits.screenshot && /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value);
const secret = (element: Element) => element.secure === true || secretField.test(element.label);
const character = (key: string) => /^(?:Shift\+)?(?:[^+]|Space)$/.test(key);

function elementOf(raw: unknown): Element | undefined {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > 128) return undefined;
  const label = text(raw.label, limits.label), secure = raw.secure === true || secretField.test(label);
  const value = !secure && ["string", "number", "boolean"].includes(typeof raw.value) ? String(raw.value).slice(0, limits.value) : "";
  return { id: raw.id, role: text(raw.role, 40), label, ...(value ? { value } : {}), ...(raw.secure === true ? { secure: true as const } : {}),
    ...(raw.enabled === false ? { enabled: false as const } : {}), x: fraction(raw.x), y: fraction(raw.y), width: fraction(raw.width), height: fraction(raw.height) };
}

/** Decision 0049, computer use: the agent sees and acts in the Host Mac's apps through the OpenOx Mac app's bridge, with the Browser rules (0045). */
export const computerUseModule: VMFactory = context => {
  if (!computerUseEnabled()) return {};
  const host = context.hostID, approvals = Approvals.for(context.paths.state);
  let latest: Observation | undefined, front: Front = { app: null, window: null }, focused: { conversation: number; element?: Element } | undefined;
  const log = (call: FunctionCall, op: string, app: App | null, detail = "") =>
    context.logs.info("computer", `${op} conversation=${call.conversationId} app=${JSON.stringify(app?.name ?? "")} bundle=${app?.bundleID ?? "none"}${detail}`);
  const problem = (error: string, op: "observe" | "open_app" | "act", message?: string) => {
    switch (error) {
      case "no_screen": return new OxError("unavailable", `Allow Screen Recording for OpenOx on ${host} so the assistant can see the screen. Nothing was captured.`,
        "Tell the user to turn on Screen Recording for OpenOx in System Settings › Privacy & Security, then ask again.");
      case "no_accessibility": return new OxError("unavailable", `Allow Accessibility for OpenOx on ${host} so the assistant can use its apps. Nothing was sent.`,
        "Tell the user to turn on Accessibility for OpenOx in System Settings › Privacy & Security, then ask again.");
      case "locked": return new OxError("unavailable", `The Mac is locked, so the assistant can't use ${host} right now. Nothing was done.`, "Tell the user to unlock the Mac, then ask again.");
      case "element_gone": return new OxError("invalid_state", "That element is no longer on the screen.", "Call ox.computer.observe again and use an element ID from its result.");
      case "not_found": return new OxError("not_found", message || "That wasn't found on the screen.", "Observe the screen, or ask the user which app to use.");
      case "bridge": return message ? new OxError("unavailable", `${message}${op === "act" ? " The step may or may not have happened." : ""}`, "Observe the screen before trying again.")
        : new OxError("unavailable", `OpenOx isn't running on ${host}.`, "Tell the user to open OpenOx on that Mac. Don't use the browser or another computer instead.");
      default: return new OxError("operation_failed", `The computer couldn't ${op === "observe" ? "see the screen" : op === "open_app" ? "open the app" : "finish the step"}${message ? `: ${message}` : "."}`,
        "Observe the screen before trying again.");
    }
  };
  const refuse = (label: string | undefined, app: App | null) => new OxError("permission_denied",
    `${label ? `"${label}"` : "This field"}${app ? ` in ${app.name}` : ""} takes a password, code or card detail, which the assistant never types. Nothing was typed.`,
    "Ask the user to type it themselves on the Mac, then continue.");
  const ready = async (call: FunctionCall, need: "screen" | "accessibility") => {
    if (approvals.scheduled(call) || context.goalTask?.(call.conversationId) || await approvals.discoveryRun?.(call.conversationId)) {
      throw new OxError("permission_denied", "The assistant uses this computer only in chats the user starts.", "Tell the user to ask for this in a chat.");
    }
    const computer = context.computer?.(), state = computer?.desktop, op = need === "screen" ? "observe" : "act";
    if (!computer || !state?.bridge) throw problem("bridge", op);
    if (state.locked) throw problem("locked", op);
    if (need === "screen" ? !state.screen : !state.accessibility) throw problem(need === "screen" ? "no_screen" : "no_accessibility", op);
    return computer;
  };
  const send = (call: FunctionCall, computer: Computer, op: string, args: Record<string, unknown>) => call.untimed(() => new Promise<CommandResult>((resolve, reject) => {
    const abort = () => reject(new OxError("cancelled", "The run stopped before the computer answered.", "Observe the screen before doing anything else; the step may have happened."));
    if (call.signal.aborted) return abort();
    call.signal.addEventListener("abort", abort, { once: true });
    void computer.command(op, args).then(resolve).finally(() => call.signal.removeEventListener("abort", abort));
  }));
  const at = (point: Point, conversation: number) => latest?.conversation !== conversation ? undefined : [...latest.elements.values()]
    .filter(item => point.x >= item.x && point.x <= item.x + item.width && point.y >= item.y && point.y <= item.y + item.height)
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];

  return {
    transientImages: id => latest?.screenshot && latest.conversation === id ? [{ marker: latest.id, data: latest.screenshot, mimeType: "image/jpeg" }] : [],
    conversationRemoved: async id => { if (latest?.conversation === id) latest = undefined; },
    handlers: {
      "ox.computer.observe": async call => {
        const computer = await ready(call, "screen");
        const images = call.args.screenshot !== false && await acceptsImages(call, context);
        const result = await send(call, computer, "observe", { screenshot: images, maxWidth: 1280, maxHeight: 800, maxElements: limits.elements });
        if (!result.ok) { log(call, "observe", front.app, ` error=${result.error}`); throw problem(result.error, "observe", result.message); }
        const data = isObject(result.data) ? result.data : {};
        const observation: Observation = { id: `observation-${crypto.randomUUID()}`, conversation: call.conversationId, app: appOf(data.app), window: windowOf(data.window), elements: new Map() };
        let truncated = data.truncated === true, size = 0;
        for (const element of (Array.isArray(data.elements) ? data.elements : []).map(elementOf)) {
          if (!element || observation.elements.has(element.id)) continue;
          size += Buffer.byteLength(JSON.stringify(element)) + 80;
          if (observation.elements.size >= limits.elements || size > limits.outline) { truncated = true; break; }
          observation.elements.set(element.id, element);
        }
        const screenshot = images && jpeg(data.screenshot) ? data.screenshot : undefined;
        latest = { ...observation, ...(screenshot ? { screenshot } : {}) };
        front = { app: observation.app, window: observation.window };
        log(call, "observe", observation.app, ` elements=${observation.elements.size}${truncated ? " truncated" : ""}${screenshot ? " screenshot" : ""}`);
        return { observation: observation.id, app: observation.app, window: observation.window, display: displayOf(data.display), elements: [...observation.elements.values()], truncated,
          screenshot: screenshot ? "attached" : call.args.screenshot === false ? "not requested" : images ? "not available from the Mac" : "not available: this chat's model doesn't accept images" };
      },
      "ox.computer.open_app": async call => {
        const computer = await ready(call, "accessibility"), name = String(call.args.app).trim();
        const result = await send(call, computer, "open_app", { app: name });
        if (!result.ok) {
          log(call, "open_app", front.app, ` error=${result.error}`);
          throw problem(result.error, "open_app", result.error === "not_found" ? `No app called "${name}" is on ${host}.` : result.message);
        }
        const app = appOf(isObject(result.data) ? result.data.app : undefined);
        front = { app, window: null };
        focused = undefined;
        log(call, "open_app", app);
        return { app };
      },
      "ox.computer.act": async call => {
        let computer = await ready(call, "accessibility");
        const action = String(call.args.action), target = isObject(call.args.target) ? call.args.target : undefined;
        const key = typeof call.args.key === "string" ? call.args.key : "", commits = typeof call.args.commits === "string" ? call.args.commits.trim() : "";
        const invalid = (message: string) => new OxError("invalid_argument", message, "Check ox.computer.act's input and try again.");
        let element: Element | undefined, point: Point | undefined;
        if (target?.element !== undefined) {
          if (target.x !== undefined || target.y !== undefined) throw invalid("Give target an element or a point, not both.");
          element = latest?.conversation === call.conversationId ? latest.elements.get(String(target.element)) : undefined;
          if (!element) throw new OxError("invalid_state", `Element ${String(target.element)} isn't in this chat's latest observation.`, "Call ox.computer.observe again and use an element ID from its result.");
        } else if (target) {
          if (typeof target.x !== "number" || typeof target.y !== "number") throw invalid("A point target needs both x and y, from 0 to 1.");
          point = { x: target.x, y: target.y };
        }
        if (["click", "double_click", "right_click", "drag"].includes(action) && !element && !point) throw invalid(`${action} needs a target: an element ID or a point.`);
        if (action === "drag" && (typeof call.args.toX !== "number" || typeof call.args.toY !== "number")) throw invalid("drag needs toX and toY, from 0 to 1.");
        if (action === "type" && typeof call.args.text !== "string") throw invalid("type needs text.");
        if (action === "press" && !isDesktopKey(key)) throw invalid(`"${key}" isn't a key the computer can press. Use a name such as Enter, Tab, ArrowDown or ControlOrMeta+s.`);
        if (action === "scroll" && !call.args.deltaX && !call.args.deltaY) throw invalid("scroll needs deltaX or deltaY.");
        const subject = element ?? (point ? at(point, call.conversationId) : focused?.conversation === call.conversationId && ["type", "press"].includes(action) ? focused.element : undefined);
        const app = element ? latest!.app : front.app;
        if (subject && secret(subject) && (action === "type" || action === "press" && character(key))) throw refuse(subject.label, app);
        const committing = !!commits || (action === "click" || action === "double_click" || action === "press" && key === "Enter") && commitLabel.test(subject?.label ?? "");
        if (committing) {
          const where = app?.name ?? "the app in front";
          const answer = await approvalAnswer(call, "ox.computer.act", "once", { kind: "approval", title: `Confirm in ${where}`,
            body: commits || `${action === "press" ? "Press Enter on" : action === "double_click" ? "Double-click" : "Click"} "${subject!.label}"`, options: ["Approve once", "Deny"] });
          log(call, "commit", app, ` answer=${JSON.stringify(answer.kind === "answer" ? answer.text : "cancelled")}`);
          if (answer.kind !== "answer") {
            await recordApproval(call, "ox.computer.act", "cancelled", "once");
            throw new OxError("cancelled", `The step was cancelled. Nothing was sent to ${where}.`, "Stop. Do not repeat it unless the user asks.");
          }
          if (answer.text !== "Approve once") {
            await recordApproval(call, "ox.computer.act", "denied", "once");
            throw new OxError("permission_denied", `The user declined this step. Nothing was sent to ${where}.`, "Stop this step. Do not retry it unless the user asks.");
          }
          await recordApproval(call, "ox.computer.act", "approved", "once");
          computer = await ready(call, "accessibility");
        }
        const result = await send(call, computer, "act", { action, ...(element ? { element: element.id } : point ?? {}),
          ...(action === "drag" ? { toX: call.args.toX, toY: call.args.toY } : {}), ...(action === "type" ? { text: call.args.text } : {}), ...(action === "press" ? { key } : {}),
          ...(action === "scroll" ? { deltaX: call.args.deltaX ?? 0, deltaY: call.args.deltaY ?? 0 } : {}) });
        if (!result.ok) {
          log(call, "act", app, ` action=${action} error=${result.error}`);
          throw result.error === "secure_field" ? refuse(subject?.label, app) : problem(result.error, "act", result.message);
        }
        const data = isObject(result.data) ? result.data : {};
        front = { app: appOf(data.app), window: windowOf(data.window) };
        if (element || point) focused = { conversation: call.conversationId, element: subject };
        else if (action === "press" && !character(key)) focused = undefined;
        log(call, "act", app, ` action=${action}${action === "type" ? ` chars=${String(call.args.text).length}` : ""}${action === "press" ? ` key=${character(key) ? "character" : key}` : ""}${committing ? " committed" : ""}`);
        return front;
      },
    },
  };
};
