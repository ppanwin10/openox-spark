import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PUSH_BODY_LIMIT, PUSH_TITLE_LIMIT, PUSH_TOKEN_PATTERN, type PushKind, type PushMessage, type PushRelayRequest } from "@openox/protocol/push";
import type { Logger } from "./logs";
import type { Notice, NoticeLanguage } from "./notifications";

/** Decision 0086 (CW-0), path A: a message for a closed iPhone app. The Host seals the notice's text with a key only the phone has and sends it, with the phone's APNs token, to a small
 * sender (`OPENOX_PUSH_RELAY_URL`) that holds the Apple key; the sender sees the token and a hash of the chat, never the text. */
export type NativeDevice = { token: string; environment: "development" | "production"; key: string; kinds: PushKind[]; language: NoticeLanguage; owner: string };

const kinds: readonly string[] = ["completed", "needsAttention", "failed"];
const environments: readonly string[] = ["development", "production"];
const languages: readonly string[] = ["en", "zh-Hans"];
const most = 20;

/** The registration a phone sends, checked field by field; anything else is refused with a sentence the phone can show. */
export function readRegistration(value: unknown, owner: string): NativeDevice {
  const body = value as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Send the phone's push registration.");
  if (typeof body.token !== "string" || !new RegExp(PUSH_TOKEN_PATTERN).test(body.token)) throw new Error("The push token is not an Apple device token (lowercase hexadecimal).");
  if (typeof body.environment !== "string" || !environments.includes(body.environment)) throw new Error("The push environment is development or production.");
  if (typeof body.key !== "string" || Buffer.from(body.key, "base64").length !== 32 || Buffer.from(body.key, "base64").toString("base64") !== body.key) throw new Error("The key is a base64 256-bit key.");
  if (!Array.isArray(body.kinds) || body.kinds.length > kinds.length || body.kinds.some(kind => typeof kind !== "string" || !kinds.includes(kind))) throw new Error("The kinds are completed, needsAttention and failed.");
  const language = body.language ?? "en";
  if (typeof language !== "string" || !languages.includes(language)) throw new Error("The language is en or zh-Hans.");
  return { token: body.token, environment: body.environment as NativeDevice["environment"], key: body.key, kinds: [...new Set(body.kinds as PushKind[])], language: language as NoticeLanguage, owner };
}

export function seal(key: string, message: PushMessage) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), nonce);
  const text = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, text, cipher.getAuthTag()]).toString("base64");
}

const thread = (conversation: string) => createHash("sha256").update(conversation).digest("hex").slice(0, 32);

export class NativePush {
  private devices = new Map<string, NativeDevice>();
  private saving: Promise<void> = Promise.resolve();
  private readonly directory: string;
  private readonly relay: string;
  private readonly logs: Logger;
  private constructor(directory: string, relay: string, logs: Logger) {
    this.directory = directory;
    this.relay = relay;
    this.logs = logs;
  }

  static async open(directory: string, relay: string, logs: Logger) {
    const url = new URL(relay);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw new Error("The push sender's address must be https.");
    const push = new NativePush(directory, relay, logs);
    const stored = await readFile(join(directory, "native-push.json"), "utf8").then(JSON.parse, () => undefined);
    if (stored?.format === 1 && Array.isArray(stored.devices)) push.devices = new Map(stored.devices.map((device: NativeDevice) => [device.token, device]));
    return push;
  }

  count() { return this.devices.size; }
  tokensOf(owner: string) { return [...this.devices.values()].filter(device => device.owner === owner).map(device => device.token); }

  register(device: NativeDevice) {
    this.devices.delete(device.token);
    this.devices.set(device.token, device);
    while (this.devices.size > most) this.devices.delete(this.devices.keys().next().value!);
    this.logs.info("push", `native device registered environment=${device.environment} kinds=${device.kinds.join(",")} devices=${this.devices.size}`);
    return this.persist();
  }

  unregister(token: string, owner?: string) {
    const device = this.devices.get(token);
    if (!device || owner !== undefined && device.owner !== owner) return this.saving;
    this.devices.delete(token);
    return this.persist();
  }

  /** A paired device that is removed takes its phone's registration with it. */
  keep(owners: ReadonlySet<string>) {
    let removed = false;
    for (const [token, device] of this.devices) if (!owners.has(device.owner)) { this.devices.delete(token); removed = true; }
    return removed ? this.persist() : this.saving;
  }

  /** Sends the notice to each registered phone whose kinds include `kind`, in that phone's language; `quiet` names owners that are looking at the app and need no push. */
  send(kind: PushKind, notice: Notice, quiet: (owner: string) => boolean = () => false) {
    for (const device of this.devices.values()) {
      if (!device.kinds.includes(kind) || quiet(device.owner)) continue;
      const message: PushMessage = { kind, conversation: notice.tag.slice(0, 200), title: notice.title(device.language).slice(0, PUSH_TITLE_LIMIT), body: notice.body(device.language).slice(0, PUSH_BODY_LIMIT) };
      void this.forward(device, message);
    }
  }

  private async forward(device: NativeDevice, message: PushMessage) {
    const request: PushRelayRequest = { token: device.token, environment: device.environment, sealed: seal(device.key, message), thread: thread(message.conversation) };
    const status = await fetch(this.relay, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(15_000) }).then(response => response.status, () => 0);
    this.logs.info("push", `native push kind=${message.kind} status=${status}`);
    if (status === 410) await this.unregister(device.token);
  }

  private persist() {
    this.saving = this.saving.then(() => this.save(), () => this.save());
    return this.saving;
  }

  private async save() {
    await mkdir(this.directory, { recursive: true });
    const path = join(this.directory, "native-push.json"), temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ format: 1, devices: [...this.devices.values()] }, null, 2)}\n`, { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, path);
  }
}
