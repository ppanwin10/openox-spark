import type { Credential } from "@earendil-works/pi-ai";
import { HTTPError } from "./http";

export type ModelConnection = { id: string; provider: string; alias?: string; legacy?: true; removed?: true };
export type ConnectionChange = { action?: unknown; connectionId?: unknown; confirm?: unknown };
export const connectionIndexKey = "@model-connections";
export const connectionRef = (provider: string, id: string) => `@${id}:${provider}`;
export const slotOf = (connection: ModelConnection) => connectionRef(connection.provider, connection.id);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function connectionSource(ref: string) {
  if (!ref.startsWith("@")) return { provider: ref };
  const split = ref.indexOf(":"), id = ref.slice(1, split);
  return split > 0 && uuid.test(id) ? { provider: ref.slice(split + 1), connectionId: id } : { provider: ref };
}

export const connectionConflict = () => new HTTPError(409, "Choose the exact connection in Models. No connection was changed.", "model_connection_required");
export const connectionUnavailable = () => new HTTPError(409, "This model connection is unavailable. Reconnect it or choose another in Models.", "model_connection_unavailable");
export const newConnection = (provider: string): ModelConnection => ({ id: crypto.randomUUID(), provider });

function sameAuthorization(before: Credential, after: Credential) {
  if (before.type === "api_key" && after.type === "api_key") return !!before.key && before.key === after.key;
  return before.type === "oauth" && after.type === "oauth"
    && (!!before.refresh && before.refresh === after.refresh || !!before.access && before.access === after.access);
}

export class ModelConnections {
  readonly entries: readonly ModelConnection[];
  private readonly byId = new Map<string, ModelConnection>();
  private readonly history = new Map<string, ModelConnection[]>();

  constructor(entries: readonly ModelConnection[]) {
    if (!Array.isArray(entries)) throw new Error("Invalid Host model connections");
    for (const entry of entries) {
      if (!entry || typeof entry.id !== "string" || !uuid.test(entry.id) || this.byId.has(entry.id)
        || typeof entry.provider !== "string" || !entry.provider || entry.provider.startsWith("@")
        || entry.legacy !== undefined && (entry.legacy !== true || this.legacy(entry.provider))
        || entry.removed !== undefined && entry.removed !== true || entry.alias !== undefined && typeof entry.alias !== "string") {
        throw new Error("Invalid Host model connection identity");
      }
      this.byId.set(entry.id, entry);
      const history = this.history.get(entry.provider) ?? [];
      history.push(entry);
      this.history.set(entry.provider, history);
    }
    this.entries = entries;
  }

  active(provider: string) { return this.history.get(provider)?.filter(entry => !entry.removed) ?? []; }
  sole(provider: string) {
    const active = this.active(provider);
    if (active.length > 1) throw connectionConflict();
    return active[0];
  }
  legacy(provider: string) { return this.history.get(provider)?.find(entry => entry.legacy); }
  get(id: string) {
    const entry = this.byId.get(id);
    return entry?.removed ? undefined : entry;
  }
  find(provider: string, id?: unknown) {
    if (id !== undefined) {
      const entry = typeof id === "string" ? this.get(id) : undefined;
      return entry?.provider === provider ? entry : undefined;
    }
    const history = this.history.get(provider);
    return history?.length === 1 && !history[0]!.removed ? history[0] : undefined;
  }

  require(provider: string, id?: unknown) {
    const connection = this.find(provider, id);
    if (!connection) throw id === undefined ? connectionConflict() : connectionUnavailable();
    return connection;
  }

  rename(id: string, alias: unknown) {
    if (typeof alias !== "string" || alias.trim().length > 60 || /[\x00-\x1f\x7f]/.test(alias)) throw new HTTPError(400, "Enter a connection name of up to 60 characters.");
    if (!this.get(id)) throw connectionUnavailable();
    return new ModelConnections(this.entries.map(entry => entry.id === id ? { ...entry, alias: alias.trim() || undefined } : entry));
  }

  remove(connection: ModelConnection) {
    this.require(connection.provider, connection.id);
    const kept = this.entries.filter(entry => entry.id !== connection.id && !(entry.provider === connection.provider && entry.removed && !entry.legacy));
    if (connection.legacy || !kept.some(entry => entry.provider === connection.provider && entry.removed)) {
      kept.push({ ...connection, removed: true, alias: undefined });
    }
    return new ModelConnections(kept);
  }

  canAddKey(provider: string, values: Record<string, Credential>) {
    const rows = this.active(provider);
    return provider === "openrouter" && rows.length < 20 && rows.every(row => values[slotOf(row)]?.type === "api_key");
  }

  target(provider: string, change: ConnectionChange, type: Credential["type"], values: Record<string, Credential>) {
    const { action, connectionId, confirm } = change;
    const active = this.active(provider);
    if (connectionId === undefined && (action === undefined || action === "add")) {
      if (!active.length || action === "add" && type === "api_key" && this.canAddKey(provider, values)) return undefined;
      throw connectionConflict();
    }
    if (typeof connectionId !== "string") throw connectionConflict();
    const target = this.require(provider, connectionId), previous = values[slotOf(target)];
    if (action === "reconnect" && previous?.type === type) return target;
    if (action === "replace" && confirm === true && previous?.type !== "oauth" && (type === "api_key" || active.length === 1)) return target;
    throw connectionConflict();
  }

  save(provider: string, change: ConnectionChange, credential: Credential, values: Record<string, Credential>) {
    const previous = this.target(provider, change, credential.type, values);
    if (previous && change.action === "reconnect") {
      if (!sameAuthorization(values[slotOf(previous)]!, credential)) throw connectionConflict();
      return { next: this, connection: previous };
    }
    if (this.active(provider).some(row => {
      const held = values[slotOf(row)];
      return held && sameAuthorization(held, credential);
    })) throw connectionConflict();
    const connection = newConnection(provider);
    const kept = previous ? this.remove(previous).entries : this.entries;
    return { next: new ModelConnections([...kept, connection]), connection, replaced: previous };
  }
}
