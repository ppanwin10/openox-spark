// Decision 0083: This iPhone's core for the combine tests, in its own process (the gates are process-wide): a phone Host with OPENOX_COMBINE, its Keychain and
// its reminders bridge stood in as the app's. Prints {port, token} as its first line; each list the app is handed goes to <data>/handed.json.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";

Object.assign(process.env, { OPENOX_PHONE_HOST: "1", OPENOX_COMBINE: process.env.OX_COMBINE ?? "1", OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1",
  OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_MUSE_APP_SHELL: "1",
  OPENOX_EVIDENCE_ONLY: "1" });
const data = process.env.OX_DATA!;
const keychain = new Map<string, string>();
const scope = globalThis as { __oxKeychain?: unknown; __oxReminders?: unknown; __oxRemindersDone?: (id: number, status: string) => void };
scope.__oxKeychain = { get: (name: string) => keychain.get(name) ?? null, set: (name: string, value: string) => { keychain.set(name, value); } };
scope.__oxReminders = { set: (json: string, id?: number) => {
  writeFileSync(join(data, "handed.json"), json);
  if (id !== undefined) setTimeout(() => scope.__oxRemindersDone?.(id, "allowed"), 5);
  return "allowed";
} };
const { Host } = await import(join(ROOT, "apps/linux/src/host.ts"));
const { startServer } = await import(join(ROOT, "apps/linux/src/server.ts"));
const host = await Host.open({ data, hostID: process.env.OX_HOST_ID ?? "phone-fixture", version: "fixture", quiet: true });
// Decision 0085: an away space's core (OX_AWAY: the computer it stands in for, as the app tells it).
if (process.env.OX_AWAY) host.setAway(JSON.parse(process.env.OX_AWAY));
const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
const { token } = await host.devices.add("Fixture app", "cli");
console.log(JSON.stringify({ port: server.port, token }));
const stop = async () => { server.stop(true); await host.close(); process.exit(0); };
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
