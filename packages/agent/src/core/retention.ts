/** Decision 0293: a list a person keeps for years stays usable. Receipts only answer a repeated request, so the oldest leave; of the items, only finished ones do, and never one in use. */

/** Drops the oldest receipts, so that one more keeps the list within `limit`. */
export function rollReceipts(receipts: Record<string, unknown>, limit: number) {
  const keys = Object.keys(receipts);
  for (const key of keys.slice(0, Math.max(0, keys.length - limit + 1))) delete receipts[key];
}

/** Takes out what finished first, so that one more item keeps the list within `limit`: the ids that left, or undefined when everything else is in use (nothing is taken out then). */
export function makeRoom<T>(items: Record<string, T>, limit: number, finished: (item: T, id: string) => boolean, at: (item: T, id: string) => string | number) {
  const over = Object.keys(items).length - limit + 1;
  if (over <= 0) return [];
  const old = Object.entries(items).filter(([id, item]) => finished(item, id)).map(([id, item]) => ({ id, at: at(item, id) }))
    .sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1).slice(0, over).map(entry => entry.id);
  if (old.length < over) return undefined;
  for (const id of old) delete items[id];
  return old;
}
