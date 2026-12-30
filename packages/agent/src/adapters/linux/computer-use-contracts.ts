import { Type, type Static } from "typebox";

const strict = { additionalProperties: false };
const purpose = Type.String({ minLength: 1, maxLength: 80, description: "Short (<10 words) description shown to the user as the step label." });
const unit = (description: string) => Type.Number({ minimum: 0, maximum: 1, description });
const scope = "Use the computer for desktop apps and anything outside the browser; keep websites in Browser (ox.web.browser.*).";
const turns = "Steps in a chat run one at a time; a call made while another is still running waits for it. "
  + "If the person uses the Mac or takes control from another device, the result is paused: nothing was done, so observe again before going on. "
  + "If they press Stop at the Mac (or turn computer use off), the result is stopped: don't use the computer again for this request, and tell the user it was stopped at the Mac.";
const app = Type.Object({ name: Type.String(), bundleID: Type.String(), pid: Type.Integer() }, strict);
const front = { app: Type.Union([app, Type.Null()]), window: Type.Union([Type.Object({ title: Type.String() }, strict), Type.Null()]) };
const interrupted = [Type.Object({ paused: Type.Literal(true) }, strict), Type.Object({ stopped: Type.Literal(true) }, strict)];
const terminalText = Type.Optional(Type.Union([Type.Literal("visible"), Type.Literal("visible-tail"), Type.Literal("unavailable")],
  { description: "Terminal text is the visible range, its bounded end, or unverified. It does not prove a command succeeded." }));
export const terminalCheckSchema = Type.Object({
  at: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  unlockedByHost: Type.Boolean(),
  range: Type.Union([Type.Literal("visible"), Type.Literal("visible-tail"), Type.Literal("unavailable")]),
  status: Type.Union([Type.Literal("working"), Type.Literal("uncertain"), Type.Literal("decision"), Type.Literal("unchanged"), Type.Literal("ready")]),
}, strict);
export type TerminalCheck = Static<typeof terminalCheckSchema>;
export const desktopCheckSchema = Type.Object({
  at: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  unlockedByHost: Type.Boolean(),
  status: Type.Union([Type.Literal("missed"), Type.Literal("uncertain"), Type.Literal("observed"), Type.Literal("decision"), Type.Literal("ready")]),
}, strict);
export type DesktopCheck = Static<typeof desktopCheckSchema>;
const element = Type.Object({
  id: Type.String(), role: Type.String(), label: Type.String(), value: Type.Optional(Type.String()), terminalText, secure: Type.Optional(Type.Literal(true)), enabled: Type.Optional(Type.Literal(false)),
  x: Type.Number(), y: Type.Number(), width: Type.Number(), height: Type.Number(),
}, strict);
const planResult = Type.Object({ state: Type.Union([Type.Literal("verified"), Type.Literal("review"), Type.Literal("uncertain"), Type.Literal("interrupted")]),
  completed: Type.Integer({ minimum: 0, maximum: 3 }), reason: Type.Optional(Type.String()) }, strict);
const line = Type.String({ minLength: 1, maxLength: 256, pattern: "^[^\\u0000-\\u001f\\u007f\\u2028\\u2029]+$" });

/** Decision 0299: only in an answer when something is wrong with the computer. */
const strain = Type.Optional(Type.String({ description: "Why this computer isn't up to heavy work now." }));
export const computerHealthContracts = {
  "ox.computer.health": {
    description: "How this computer is doing (free space, battery, load, memory, heat), whether heavy work (builds, tests, installs, downloads, simulators) waits for that, and what OpenOx itself made here and hasn't cleared away yet. "
      + "clear: true clears away OpenOx's own old files, never the user's, without a card: use it when the user asks for that. goOn: true only after the user, told why something had to wait, said to go on anyway. "
      + "OpenOx clears its own files and speaks up by itself when something is really wrong, so call this only when asked, or to check whether work that waited can start.",
    inputSchema: Type.Object({ purpose, clear: Type.Optional(Type.Literal(true)), goOn: Type.Optional(Type.Literal(true)) }, strict),
    outputSchema: Type.Object({ freeSpace: Type.String(), battery: Type.Optional(Type.String()), load: Type.String({ description: "Work waiting for each core; over 2 is busy." }), memory: Type.String(), heat: Type.String(),
      waits: Type.Union([Type.String(), Type.Null()], { description: "Why heavy work waits now, or null." }), own: Type.Object({ size: Type.String(), items: Type.Array(Type.Object({ what: Type.String(), size: Type.String(), lastUsed: Type.String() }, strict)) }, strict),
      cleared: Type.Optional(Type.Array(Type.Object({ what: Type.String(), size: Type.String() }, strict))),
      stillClearing: Type.Optional(Type.Literal(true, { description: "The computer is still removing them: freeSpace goes on rising for some minutes." })) }, strict),
  },
};

const missing = Type.Optional(Type.String({ description: "With truncated: which part of the window is left out, its middle or its end." }));
export const computerUseContracts = {
  "ox.computer.fill": {
    description: "Instead of opening or observing first, use one checked fill when the front Mac app's exact bundle ID, window title and field label are already known. "
      + "Enter one line in a unique empty field, optionally select an exact row without opening it. Never guess, submit, or enter secrets. "
      + "Otherwise observe first. Report only verified inputs; stop on interruption or uncertainty, never retry a write.",
    inputSchema: Type.Object({ purpose, bundleID: Type.String({ maxLength: 160, pattern: "^[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+$" }),
      windowTitle: Type.String({ minLength: 1, maxLength: 240 }), field: Type.String({ minLength: 1, maxLength: 160 }),
      text: line, select: Type.Optional(Type.String({ minLength: 1, maxLength: 160 })) }, strict),
    outputSchema: planResult,
  },
  "ox.computer.plan": {
    description: "After an outline, focus one empty text field by element ID, enter one short line, then optionally select a unique row by exact label without opening it. "
      + "Use the observation ID from that look. No keys, secure fields, confirmations or final actions. Only verified steps are complete. If interrupted or uncertain, stop and report the prefix; never repeat the input.",
    inputSchema: Type.Object({ purpose, version: Type.Literal(1), observation: Type.String({ minLength: 1, maxLength: 96 }),
      steps: Type.Array(Type.Union([
        Type.Object({ focus: Type.String({ minLength: 1, maxLength: 128 }) }, strict),
        Type.Object({ type: line }, strict),
        Type.Object({ select: Type.String({ minLength: 1, maxLength: 160 }) }, strict),
      ]), { minItems: 2, maxItems: 3 }) }, strict),
    outputSchema: planResult,
  },
  "ox.computer.observe": {
    description: "See this computer's screen: the app in front, its focused window and an outline of its controls, each with an element ID, role, label, value "
      + "and frame (x, y, width and height as 0–1 fractions of the main display). Images depend on Host policy as well as the model. Outline only is a Host restriction, not evidence of a missing OS permission or model capability. "
      + "When pixels are needed use a standalone observe with screenshot: true. Where supported this asks for one front-window image. Never use window pixels as display coordinates. "
      + `${scope} Element IDs last until the next observe. Secure fields are marked secure and never show their value; truncated means that parts of a long window are left out; missing says whether its middle or its end. Its app named in app gives its end too. `
      + "To read an app without disturbing whoever is using the computer, name it in app: its window is read in the background, without a picture, bringing it forward or unlocking anything; its elements can't be acted on. "
      + "Where the user has allowed it, that reads any tab of Terminal by its title in window, shown or not, also while the computer is locked. "
      + `The Mac's owner may block some apps or allow only some; the Host refuses those. ${turns}`,
    inputSchema: Type.Object({ purpose, app: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Read this running app's window in the background (name or bundle ID)." })),
      window: Type.Optional(Type.String({ minLength: 1, maxLength: 300, description: "With app: part of the title of the window or tab to read, when it has several." })),
      earlier: Type.Optional(Type.Boolean({ description: "With app Terminal: also what has scrolled away, as far back as Terminal keeps it (up to 20,000 characters). Only when you need it." })), screenshot: Type.Optional(Type.Boolean({ description: "Request an image if permitted. A reviewed window requires explicit true; false asks only for the outline." })),
      tab: Type.Optional(Type.Integer({ minimum: 1, maximum: 9, description: "Only in a quiet look or its last step, with a terminal in front: read the tab this many places after the one shown. A look then goes back to that one by itself." })) }, strict),
    outputSchema: Type.Union([Type.Object({ observation: Type.String(), ...front, display: Type.Union([Type.Object({ width: Type.Integer(), height: Type.Integer() }, strict), Type.Null()]),
      elements: Type.Array(element), truncated: Type.Boolean(), missing, screenshot: Type.String({ description: "attached, or why there is no image." }), health: strain }, strict),
      Type.Object({ background: Type.Literal(true), ...front, windows: Type.Array(Type.String(), { description: "Titles of the app's windows." }), elements: Type.Array(Type.Omit(element, ["id"])),
        truncated: Type.Boolean(), screenshot: Type.String() }, strict), ...interrupted]),
  },
  "ox.computer.act": {
    description: "Act in the app in front on this computer: click, double_click or right_click a target, type text, press a key, scroll or drag. "
      + "Target an element ID from the latest ox.computer.observe, or a point { x, y } as 0–1 fractions of the main display; observe again after the screen changes. "
      + "Each request starts with ox.computer.observe or ox.computer.open_app. If another app came to the front, or a point or a drag's end is in another app's window, nothing is done and the error says so: observe again. "
      + `type and press go to the target when given, else to the focused control. ${scope} `
      + "Never type passwords, one-time codes, card numbers or passkeys: the Host hands such a field to the user, and the result is handedOff once they're done. "
      + "Set commits to a short summary whenever the step sends, pays, orders, books or deletes; the user approves, denies or does it themselves (handedOff). The Host also asks before clicks whose label looks like such a step, "
      + "before deleting files (also by dragging to the Trash), any key in a terminal other than characters, arrows, Tab and Backspace, any change in System Settings, installing software "
      + "and steps in apps the owner set to Ask. "
      + `After handedOff, observe again before going on. ${turns} Otherwise returns the app and window in front afterwards.`,
    inputSchema: Type.Object({
      purpose,
      action: Type.Union([Type.Literal("click"), Type.Literal("double_click"), Type.Literal("right_click"), Type.Literal("type"), Type.Literal("press"), Type.Literal("scroll"), Type.Literal("drag")]),
      target: Type.Optional(Type.Object({
        element: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: "An element ID from the latest ox.computer.observe." })),
        x: Type.Optional(unit("A point's distance from the display's left edge, 0–1.")),
        y: Type.Optional(unit("A point's distance from the display's top edge, 0–1.")),
      }, { ...strict, description: "Where to act: an element, or a point (x and y). Required for clicks and drag." })),
      toX: Type.Optional(unit("For drag: where to drop, from the left edge, 0–1.")),
      toY: Type.Optional(unit("For drag: where to drop, from the top edge, 0–1.")),
      text: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000, description: "Text to type, for action type." })),
      key: Type.Optional(Type.String({ minLength: 1, maxLength: 40, description: "Key for action press: Enter, Tab, Escape, Backspace, Delete, an arrow (ArrowDown), Home, End, PageUp, PageDown, Space, F1–F12, a letter, digit or punctuation, "
        + "optionally with ControlOrMeta (Command), Control, Alt (Option) or Shift joined by +, e.g. ControlOrMeta+s." })),
      deltaX: Type.Optional(Type.Integer({ minimum: -5_000, maximum: 5_000, description: "For scroll: points to the right (negative: left)." })),
      deltaY: Type.Optional(Type.Integer({ minimum: -5_000, maximum: 5_000, description: "For scroll: points down (negative: up)." })),
      commits: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: "Required for consequential steps: what this sends, pays, orders, books or deletes, e.g. \"Send the reply to Ada\"." })),
    }, strict),
    outputSchema: Type.Union([Type.Object(front, strict), Type.Object({ handedOff: Type.Literal(true), ...front }, strict), ...interrupted]),
  },
  "ox.computer.open_app": {
    description: `Open an app on this computer by name or bundle ID (such as "Notes" or "com.apple.Notes") and bring it to the front. ${scope} `
      + `Opening an installer asks the user first. ${turns} Otherwise returns the app.`,
    inputSchema: Type.Object({ purpose, app: Type.String({ minLength: 1, maxLength: 200, description: "The app's name or bundle ID." }) }, strict),
    outputSchema: Type.Union([Type.Object({ app, health: strain }, strict), ...interrupted]),
  },
  "ox.computer.unlock": {
    description: "Unlock this Mac when the user asks you to, or offers you their Mac password. OpenOx can unlock it: with a saved password, the OpenOx app on the Mac types it at the lock screen. "
      + "Without one, the user gets a card to unlock it from their phone or computer (the password goes straight to the Mac, never to you) or to save the password; this waits until the Mac is unlocked. "
      + "Never ask for a password in the chat, and never use one typed there: call this instead. The other computer tools unlock the Mac by themselves when they need it, "
      + "so call this only when the user asks. The Mac stays unlocked afterwards. If the user stops, the result says so: don't try again unless they ask.",
    inputSchema: Type.Object({ purpose }, strict),
    outputSchema: Type.Object({ unlocked: Type.Literal(true) }, strict),
  },
};

export const standaloneFieldInput = Type.Object({
  ...computerUseContracts["ox.computer.fill"].inputSchema.properties,
  receiptOnly: Type.Optional(Type.Literal(true, { description: "Only if the entire request is this literal field edit and optional row selection. Finish with a verified receipt instead of another reply. Omit for explanations or further work." })),
}, strict);

/** Decision 0071 (OPENOX_FAST_COMPUTER_USE): an action says what it did (the focused control, whether its value changed) and can look in the same call;
 * each tool points to the computer-use section of the system prompt. */
const playbook = " The computer_use section of the system prompt says how to finish in few steps.";
const focusedControl = Type.Object({ role: Type.String(), label: Type.String(), value: Type.Optional(Type.String()), terminalText, secure: Type.Optional(Type.Literal(true)) }, strict);
const look = {
  observation: Type.String(), display: Type.Union([Type.Object({ width: Type.Integer(), height: Type.Integer() }, strict), Type.Null()]), elements: Type.Array(element),
  truncated: Type.Boolean(), missing, screenshot: Type.String({ description: "attached, or why there is no image." }),
};
const act = computerUseContracts["ox.computer.act"];
const after = {
  focused: Type.Optional(Type.Union([focusedControl, Type.Null()], { description: "The control that has focus afterwards (its value unless it's secure)." })),
  changed: Type.Optional(Type.Boolean({ description: "For type and press: whether the focused control's value changed. False means the text or key didn't land." })),
  lookFailed: Type.Optional(Type.String({ description: "With observe: why there's no look after the step. The step itself was done." })),
};
export const fastComputerUseContracts = {
  "ox.computer.observe": { ...computerUseContracts["ox.computer.observe"], description: computerUseContracts["ox.computer.observe"].description + playbook },
  "ox.computer.act": {
    description: act.description + " With observe: true, the result also has a fresh look at the screen (as ox.computer.observe returns) after a completed step." + playbook,
    inputSchema: Type.Object({
      ...act.inputSchema.properties,
      observe: Type.Optional(Type.Boolean({ description: "Also look at the screen after the step, in the same call (default false)." })),
      screenshot: Type.Optional(Type.Boolean({ description: "With observe: include an image only where Host policy allows automatic images. Never requests a reviewed window." })),
    }, strict),
    outputSchema: Type.Union([Type.Object({ ...front, ...after, ...Object.fromEntries(Object.entries(look).map(([key, value]) => [key, Type.Optional(value)])) }, strict),
      Type.Object({ handedOff: Type.Literal(true), ...front }, strict), ...interrupted]),
  },
  "ox.computer.open_app": { ...computerUseContracts["ox.computer.open_app"], description: computerUseContracts["ox.computer.open_app"].description + playbook },
  "ox.computer.unlock": computerUseContracts["ox.computer.unlock"],
};
