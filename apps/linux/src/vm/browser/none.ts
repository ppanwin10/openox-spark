// Decision 0082: the core inside the iPhone app has no browser. The Host's browser manager, with no pages and a plain refusal for anything that would open one.
import type { BrowserOptions } from "./manager";

const refuse = async (): Promise<never> => { throw new Error("A browser isn't available on this iPhone. It needs OpenOx on a computer."); };
export class NoBrowser {
  readonly options: Pick<BrowserOptions, "onChange" | "onWarning">;
  constructor(options: Pick<BrowserOptions, "onChange" | "onWarning">) { this.options = options; }
  async prepare() {}
  publicEgressProxy() { return refuse(); }
  permissionGuard() { return () => {}; }
  context = refuse; restart = async () => {}; open = refuse; withAnonymousPage = refuse; showReadingContent = refuse; showReading = refuse; closeReading = async () => {};
  readPublic = refuse; state = refuse; resize = refuse; snapshot = refuse; stream = refuse; signIn = refuse; input = refuse; openForOwner = refuse;
  byOwner() { return undefined; } find() { return undefined; } list() { return []; } related() { return []; }
  async close() {} async closeIdle() {} async closeOwner() {} async shutdown() {}
}
