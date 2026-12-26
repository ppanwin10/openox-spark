import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";
import type { Fixture } from "./model-browser";

/** Decision 0293: the full lists an earlier Host left, written as it stored them. */
export const iso = (at: number) => new Date(at).toISOString();
export const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
export const start = Date.parse("2026-01-01T00:00:00Z");
export const load = (name: string) => import(Bun.resolveSync(name, join(ROOT, "packages/agent")));

/** Changes a list as it is stored, through the profile's own database. */
export async function stored(f: Fixture, kind: string, initial: object, change: (state: any, tx: any) => unknown, version = 1) {
  const [{ defineDoc }, { BACKGROUND_CONTEXT }] = await Promise.all([load("@earendil-works/pi-durable"), load("@earendil-works/chord/context")]);
  const document = defineDoc({ kind, version, scope: "session", initial: () => structuredClone(initial), checkpointWhen: () => true });
  return await (f.host.profile as any).runtime.harness.commit(async (tx: any) => change(await tx.doc(document), tx), BACKGROUND_CONTEXT);
}

/** The history an earlier Host left when it stopped granting anything. */
export const fullHistory = (f: Fixture, chat: number, count = 5_000) => stored(f, "ox.approval-history", { records: {}, requests: {} }, state => {
  for (let index = 0; index < count; index++) {
    const id = crypto.randomUUID(), key = hash(`earlier decision ${index}`);
    state.records[id] = { id, action: "ox.provider.list", label: "List model providers", source: null, decision: "allowedByPolicy", scope: "fallback",
      conversationId: chat, origin: "conversation", recordedAt: iso(start + index * 1_000) };
    state.requests[key] = { id, fingerprint: key };
  }
});
