import { expect, test } from "bun:test";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { parsePushRelayRequest, type PushMessage } from "../../../../../packages/protocol/src/push";

// Decision 0086 (CW-0, path A) on the Host (NP-01–NP-07): a finished chat or a Daily note reaches a registered iPhone through a sender that sees only the phone's token and a hash of the chat.
// An isolated Host, a fake provider as the scripted model, and a fake sender on loopback that records what it is sent; the "phone" is a key and a token here, and decrypts what it was sent.
const alone = { browser: false, name: "native-push" };
const deepseekChat = "https://api.deepseek.com/chat/completions";
const token = "ab".repeat(32);
const answer = "The answer is 42, and the reasons are below.";

const sender = () => {
  const requests: any[] = [];
  let status = 200;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) { requests.push(await request.json()); return new Response(null, { status }); } });
  return { requests, url: `http://127.0.0.1:${server.port}/`, answer: (next: number) => { status = next; }, stop: () => server.stop(true) };
};

/** What the phone's notification extension does: open the sealed text with the key only the phone has. */
const open = (key: Buffer, sealed: string) => {
  const raw = Buffer.from(sealed, "base64"), decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString("utf8")) as PushMessage;
};

const useModel = async (f: Fixture, text = answer) => {
  f.on(deepseekChat, () => completions(text));
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
};
const register = (f: Fixture, key: Buffer, extra: Record<string, unknown> = {}) => f.api("/api/push/native", "POST", { token, environment: "development", key: key.toString("base64"), kinds: ["completed", "needsAttention", "failed"], ...extra });
const chat = async (f: Fixture, text = "What is the answer?") => {
  const { id } = await f.json<{ id: number }>("/api/conversations", "POST", {});
  await f.json(`/api/conversations/${id}/messages`, "POST", { text });
  return id;
};
const quiet = () => Bun.sleep(700);

test("NP-01 with the gate off the registration route is not there and nothing is sent, even with a sender set", async () => {
  const to = sender();
  try {
    await fixture(async f => {
      await useModel(f);
      expect((await register(f, randomBytes(32))).status).toBe(404);
      expect((await f.api("/api/push/native")).status).toBe(404);
      await chat(f);
      await quiet();
      expect(to.requests).toEqual([]);
    }, { OPENOX_NATIVE_PUSH: "0", OPENOX_PUSH_RELAY_URL: to.url }, alone);
  } finally { to.stop(); }
}, 60_000);

test("NP-02 a finished chat is sealed with the phone's key and sent to the sender, which sees the token and a hash of the chat and nothing readable", async () => {
  const to = sender(), key = randomBytes(32);
  try {
    await fixture(async f => {
      await useModel(f);
      expect((await register(f, key)).status).toBe(200);
      expect(((await stat(join(f.host.paths.data, "native-push.json"))).mode & 0o777).toString(8)).toBe("600");
      const id = await chat(f);
      await f.until(async () => to.requests.length, count => count > 0);
      expect(to.requests).toHaveLength(1);
      const sent = to.requests[0];
      expect(Object.keys(sent).sort()).toEqual(["environment", "sealed", "thread", "token"]);
      expect(parsePushRelayRequest(sent)).toBeDefined();
      expect(sent).toMatchObject({ token, environment: "development", thread: createHash("sha256").update(`conversation-${id}`).digest("hex").slice(0, 32) });
      for (const text of [JSON.stringify(sent), Buffer.from(sent.sealed, "base64").toString("latin1")]) expect(text).not.toContain("The answer");
      const message = open(key, sent.sealed);
      expect(message).toMatchObject({ kind: "completed", conversation: `conversation-${id}` });
      expect(message.body).toContain("The answer is 42");
      expect(message.title.length).toBeGreaterThan(0);
      // Another key opens nothing: the sender and anyone on the way cannot read it.
      expect(() => open(randomBytes(32), sent.sealed)).toThrow();
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url }, alone);
  } finally { to.stop(); }
}, 60_000);

test("NP-03 only the kinds a phone asked for are sent, in its language, and the Daily note arrives like any other message", async () => {
  const to = sender(), key = randomBytes(32);
  try {
    await fixture(async f => {
      await useModel(f);
      expect((await register(f, key, { kinds: ["needsAttention"], language: "zh-Hans" })).status).toBe(200);
      await chat(f);
      await quiet();
      expect(to.requests).toEqual([]);
      expect((await register(f, key, { kinds: ["completed"], language: "zh-Hans" })).status).toBe(200);
      // The note is the agent's own message: a phone that asked for finished work gets it, titled in the phone's language, not the note's.
      expect((await f.api("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", language: "en" })).status).toBe(200);
      expect((await f.api("/api/routines/morning-note/run", "POST", {})).status).toBe(200);
      await f.until(async () => to.requests.length, count => count > 0);
      expect(open(key, to.requests[0].sealed)).toMatchObject({ kind: "completed", title: "晨间简报" });
      expect((await register(f, key, { kinds: ["completed"], language: "en" })).status).toBe(200);
      const before = to.requests.length;
      expect((await f.api("/api/routines/morning-note/run", "POST", {})).status).toBe(200);
      await f.until(async () => to.requests.length, count => count > before);
      expect(open(key, to.requests.at(-1).sealed).title).toBe("Morning note");
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url, OPENOX_PROACTIVE_MESSAGES: "1" }, alone);
  } finally { to.stop(); }
}, 90_000);

test("NP-04 a sender that says the phone is gone, a paired device that is removed and a restart: the registration follows", async () => {
  const to = sender(), key = randomBytes(32);
  try {
    await fixture(async f => {
      await useModel(f);
      expect((await register(f, key)).status).toBe(200);
      expect((await f.json<any>("/api/push/native")).devices).toBe(1);
      await f.restart();
      expect((await f.json<any>("/api/push/native")).devices).toBe(1);
      to.answer(410);
      await chat(f);
      await f.until(async () => to.requests.length, count => count > 0);
      expect((await f.until(() => f.json<any>("/api/push/native"), value => value.devices === 0)).devices).toBe(0);
      // A phone registered by a paired device is dropped with that device.
      const { token: other, device } = await f.host.devices.add("Another phone", "browser");
      expect((await f.api("/api/push/native", "POST", { token: "cd".repeat(32), environment: "production", key: key.toString("base64"), kinds: ["completed"] }, { authorization: `Bearer ${other}` })).status).toBe(200);
      expect((await f.json<any>("/api/push/native")).devices).toBe(0);
      expect(await f.host.devices.revoke(device.id)).toBe(true);
      f.host.emit({ type: "devices" });
      await f.until(async () => f.host.nativePush!.count(), count => count === 0);
      expect(f.host.nativePush!.count()).toBe(0);
      // And the phone can say so itself; nobody else's device can say it for it.
      expect((await register(f, key)).status).toBe(200);
      const intruder = await f.host.devices.add("Intruder", "browser");
      expect((await f.api("/api/push/native", "DELETE", { token }, { authorization: `Bearer ${intruder.token}` })).status).toBe(200);
      expect((await f.json<any>("/api/push/native")).devices).toBe(1);
      expect((await f.api("/api/push/native", "DELETE", { token })).status).toBe(200);
      expect((await f.json<any>("/api/push/native")).devices).toBe(0);
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url }, alone);
  } finally { to.stop(); }
}, 90_000);

test("NP-05 a phone that is looking at the app is not sent a message about what it is looking at", async () => {
  const to = sender(), key = randomBytes(32);
  try {
    await fixture(async f => {
      await useModel(f);
      expect((await register(f, key)).status).toBe(200);
      const owner = (await f.json<any>("/api/devices")).devices.find((device: any) => device.name === "Fixture reader").id as string;
      f.host.notifications.connect(owner, "abcd1234", true);
      await chat(f);
      await quiet();
      expect(to.requests).toEqual([]);
      f.host.notifications.present(owner, "abcd1234", false);
      await chat(f);
      await f.until(async () => to.requests.length, count => count > 0);
      expect(to.requests).toHaveLength(1);
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url }, alone);
  } finally { to.stop(); }
}, 60_000);

test("NP-06 a registration that is not exactly a phone's is refused with a sentence, and the sender's address must be https", async () => {
  const to = sender();
  try {
    await fixture(async f => {
      const key = randomBytes(32), good = { token, environment: "development", key: key.toString("base64"), kinds: ["completed"] };
      for (const [what, bad] of [["an upper-case token", { token: token.toUpperCase() }], ["a short token", { token: "abcd" }], ["an unknown environment", { environment: "staging" }],
        ["a short key", { key: randomBytes(16).toString("base64") }], ["a key that is not base64", { key: "!".repeat(44) }], ["an unknown kind", { kinds: ["bogus"] }], ["kinds that are not a list", { kinds: "completed" }],
        ["another language", { language: "fr" }]] as [string, object][]) {
        const reply = await f.api("/api/push/native", "POST", { ...good, ...bad });
        expect([what, reply.status]).toEqual([what, 400]);
        expect(typeof (await reply.json() as { error: string }).error).toBe("string");
      }
      expect((await f.api("/api/push/native", "POST", [])).status).toBe(400);
      expect((await f.json<any>("/api/push/native")).devices).toBe(0);
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url }, alone);
    // A sender over plain http on another machine is not accepted: the gate stays off, and the route is not there.
    await fixture(async f => {
      expect((await f.api("/api/push/native")).status).toBe(404);
    }, { OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: "http://sender.example/" }, alone);
  } finally { to.stop(); }
}, 90_000);
