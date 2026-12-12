import { OxError } from "@openox/agent/linux";
import { offlineEditsEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import type { VMFactory, VMRoute } from "./context";

/** Decision 0105 (step 3, 3a): what each kind of change a device makes without the Host may set: a to-do's title, done, due date and reminder; a goal's
 * title, outcome and done; and a new one's notes. Anything else (security settings, keys, sign-ins, permissions, deletes) waits for the Host itself. */
const takes: Record<string, readonly string[]> = {
  "todo.create": ["title", "notes", "dueAt", "timeZone"], "todo.update": ["title", "completed", "dueAt", "timeZone"],
  "goal.create": ["title", "outcome", "notes"], "goal.update": ["title", "outcome", "completed"],
};
type Change = { id: string; kind: string; item?: string; revision?: number; at: number; fields: Record<string, unknown> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function read(value: unknown): Change {
  if (!record(value) || typeof value.id !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.id) || typeof value.kind !== "string" || value.kind.length > 40
    || typeof value.at !== "number" || !Number.isFinite(value.at) || value.at < 0 || !record(value.fields)
    || value.kind.endsWith(".update") && (typeof value.item !== "string" || !uuid.test(value.item) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1)) {
    // Its own code: a device drops a change only on the Host's word that it can't be read (any other 400 may be a proxy's, and the change waits).
    throw new HTTPError(400, "Send one change: its id, kind, time and fields, and for an update the item's id and the revision it was made on.", "invalid_change");
  }
  return value as Change;
}

/** Decision 0105 (step 3, 3a): POST /api/changes/apply applies one change a device made without the Host, once, and answers what it did: applied, merged
 * (the item had moved on: each field applied only where the device's time is the latest), gone (the item was deleted) or refused, and why. Devices hear of
 * it as of any change to a to-do or a goal. */
export const offlineEditsModule: VMFactory = context => {
  if (!offlineEditsEnabled()) return {};
  const route: VMRoute = async (request, _url, parts) => {
    if (parts.length !== 1 || parts[0] !== "apply" || request.method !== "POST") throw new HTTPError(404, "Not found");
    // Own keys only: a kind named like an object's property (constructor, __proto__) is no kind.
    const change = read(await payload(request)), allowed = Object.hasOwn(takes, change.kind) ? takes[change.kind] : undefined;
    const refused = (reason: string) => json({ id: change.id, result: "refused", reason });
    if (!allowed) return refused("This change waits for the Host itself.");
    const others = Object.keys(change.fields).filter(field => !allowed.includes(field));
    if (others.length) return refused(`Only ${allowed.join(", ")} can change without the Host, not ${others.join(", ")}.`);
    const todo = change.kind.startsWith("todo."), at = Math.min(change.at, Date.now());
    try {
      const store = todo ? context.profile().todos : context.profile().goals;
      const done = change.kind.endsWith(".create") ? await store.applyCreate(change.id, change.fields, at)
        : await store.applyUpdate(change.id, change.item!, change.revision!, at, change.fields);
      context.logs.info(todo ? "todos" : "goals", `change ${change.kind} ${done.result} id=${done.item?.id ?? change.item ?? "-"} by=device`);
      if (done.changed && todo) {
        context.emit({ type: "todos" }); context.emit({ type: "notifications" });
        void context.todosChanged?.().catch(error => context.logs.warning("todos", error instanceof Error ? error.message : String(error)));
      } else if (done.changed) context.emit({ type: "goals" });
      return json({ id: change.id, result: done.result, ...done.item ? { item: done.item } : {} });
    } catch (error) {
      if (error instanceof OxError) {
        // The Host's own store can't be read now: the device keeps the change and sends it again later.
        if (error.code === "unavailable") throw new HTTPError(503, error.message);
        return refused(error.message);
      }
      // Anything else isn't about the change (the disk full, the store failing): the device keeps it and sends it again later. Logged without what it sets.
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      context.logs.warning(todo ? "todos" : "goals", `change ${change.kind} not applied: ${message.slice(0, 200)} item=${change.item ?? "-"}`);
      throw new HTTPError(503, "This Host can't save changes right now. They'll be sent again.");
    }
  };
  return { routes: { changes: route } };
};
