import type { FunctionCall } from "@openox/agent/linux";
import { visibleResearchEnabled } from "../config";
import type { VMContext, VMFactory } from "./context";

const idle = 30_000;

/** Visible research: mirrors the assistant's public searches and page reads into a view-only tab on the chat's Computer screen, closed after a quiet spell. */
export const researchScreenModule: VMFactory = (context: VMContext) => {
  if (!visibleResearchEnabled()) return {};
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  const show = (call: FunctionCall, url?: string) => {
    const id = call.conversationId;
    clearTimeout(timers.get(id));
    // Stays on screen while the chat is working (long thinking included), then closes after a quiet spell.
    const arm = () => timers.set(id, setTimeout(() => {
      if (context.profile().busy(id)) { arm(); return; }
      timers.delete(id); void context.browser.closeReading(id);
    }, idle));
    arm();
    if (!url) return;
    // Fire and forget: the view never delays or affects the read itself.
    void context.browser.showReading(id, url).catch(error => context.logs.warning("browser", `research view failed: ${error instanceof Error ? error.message : String(error)}`));
  };
  return {
    beforeFunction: async call => {
      if (call.name === "ox.web.fetch" && typeof call.args.url === "string") show(call, call.args.url);
      else if (call.name === "ox.web.search" && typeof call.args.query === "string" && call.args.query.trim())
        show(call, `https://duckduckgo.com/?q=${encodeURIComponent(call.args.query.trim())}`);
      // Search engine pages are drawn by the search module; this keeps the tab's quiet-spell close.
      else if (call.name === "ox.web.engineSearch" || call.name === "ox.shop.search") show(call);
    },
    conversationRemoved: async id => { clearTimeout(timers.get(id)); timers.delete(id); await context.browser.closeReading(id); },
  };
};
