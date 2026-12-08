// Decision 0082: in the phone build, the browser manager's module is the Host's no-browser stand-in (the real one would pull in Playwright and a proxy server).
export type { LivePage, Contact, Gesture, PageState, MouseInput, PageInput, Frame, SignIn, SignInStatus, BrowserOptions } from "../../../src/vm/browser/manager";
export { NoBrowser as BrowserManager } from "../../../src/vm/browser/none";
export const defaultViewport = { width: 1280, height: 800 };
export function isPageKey(key: string) { return typeof key === "string" && key.length > 0; }
