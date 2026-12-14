import { expect, test } from "bun:test";
import { codeCaptureGuidance, codingAskGuidance } from "../../../../../apps/linux/src/vm/coding-guidance";
import { fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

/** Decision 0113 §3 and §4 (OPENOX_CODING_ASK, needs OPENOX_CODING_WORK): what the model is told about asking and about what a person can rely on. The cases about the waiting card sit with the review card's, in review-card.test.ts (AQ-02 to AQ-05). */
const deepseekChat = "https://api.deepseek.com/chat/completions";
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
// The folders line the model has always been sent (decision 0096): with the gate off it is the whole of what this module adds.
const folders = "Folders the user shared from this computer are under mounts/<name>/ (list mounts/ to see them); some are read-only. Files there can't be deleted or moved by the agent. "
  + "Ask the user to share a folder in Settings, Folders when they mention files you can't find.";

/** The limits section of the system text the model is sent for one message, and whether the page is told the question card is for a phone, on a Host with these gates. */
async function limits(env: Record<string, string>) {
  let text = "", asking: unknown;
  await fixture(async f => {
    f.on(deepseekChat, async hit => {
      const system = (JSON.parse(hit.body).messages as { role: string; content: unknown }[]).find(message => message.role === "system");
      text = /<host_limits>\n([\s\S]*?)\n<\/host_limits>/.exec(textOf(system?.content))?.[1] ?? "";
      return completions("DONE");
    });
    expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
    const settings = await f.json<any>("/api/settings"), model = settings.providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
    asking = settings.features?.codingAsk;
    await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
    const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
    for (let tries = 0; tries < 300 && (!text || (await f.json<any>(`/api/conversations/${id}`)).busy); tries++) await Bun.sleep(50);
  }, { OPENOX_FOLDER_ACCESS: "1", ...env }, { browser: false });
  return { text, asking };
}

test("AQ-01 the guidance on asking and on what a person can rely on, and the question card made for a phone, come only with OPENOX_CODING_ASK and coding work; with either off the text and the page are as they were", async () => {
  const { text: off, asking: offFeature } = await limits({ OPENOX_CODING_WORK: "1" });
  const { text: withoutCoding, asking: withoutCodingFeature } = await limits({ OPENOX_CODING_ASK: "1" });
  const { text: on, asking: onFeature } = await limits({ OPENOX_CODING_WORK: "1", OPENOX_CODING_ASK: "1" });
  expect([offFeature, withoutCodingFeature, onFeature]).toEqual([undefined, undefined, true]);
  expect(off).toContain(folders);
  for (const paragraph of codingAskGuidance) {
    expect(off).not.toContain(paragraph);
    expect(withoutCoding).not.toContain(paragraph);
    expect(on).toContain(paragraph);
  }
  // With the gate on, the only difference is the guidance, added after what was there.
  expect(on.replace(` ${codingAskGuidance.join(" ")}`, "")).toBe(off);
  // What 0113 §3 and §4 ask the agent to be told.
  for (const phrase of ["cannot be inferred", "recommend", "one thing at a time", "\"Go ahead\"", "\"Change the plan\"", "write no code until they say \"Go ahead\"", "ask with the likely answers as the options", "\"I've done it\"", "\"Skip\"",
    "check it yourself afterwards", "Never ask for a password, key or one-time code", "exit code other than 0", "what you checked and what you did not", "files at the share's root", "worked on where it is",
    "Never say you took a screenshot", "do not open the person's apps", "show the command and what it returned", "the result of the tests in one sentence", "do not paste the output of the tests"])
    expect(on).toContain(phrase);
}, 300_000);

test("CAP-09 what the agent is told about taking a picture of a page comes only with OPENOX_CODE_CAPTURE and coding work, and says the person sees it on the finished request's card only with the card on; with either off the text is as it was, and with the asking guidance too it follows it", async () => {
  const card = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1", OPENOX_CHANGES_COMMITTED: "1", OPENOX_REVIEW_CARD: "1" };
  const { text: off } = await limits({ OPENOX_CODING_WORK: "1" });
  const { text: withoutCoding } = await limits({ OPENOX_CODE_CAPTURE: "1", ...card });
  const { text: on } = await limits({ OPENOX_CODING_WORK: "1", OPENOX_CODE_CAPTURE: "1", ...card });
  const { text: withoutCard } = await limits({ OPENOX_CODING_WORK: "1", OPENOX_CODE_CAPTURE: "1" });
  const { text: both } = await limits({ OPENOX_CODING_WORK: "1", OPENOX_CODING_ASK: "1", OPENOX_CODE_CAPTURE: "1", ...card });
  expect(off).toContain(folders);
  for (const paragraph of codeCaptureGuidance(true)) {
    expect(off).not.toContain(paragraph);
    expect(withoutCoding).not.toContain(paragraph);
    expect(on).toContain(paragraph);
  }
  for (const paragraph of codeCaptureGuidance(false)) expect(withoutCard).toContain(paragraph);
  // With the gate on, the only difference is the guidance, added after what was there; with the asking guidance too it comes after that.
  expect(on.replace(` ${codeCaptureGuidance(true).join(" ")}`, "")).toBe(off);
  expect(withoutCard.replace(` ${codeCaptureGuidance(false).join(" ")}`, "")).toBe(off);
  expect(both).toContain(`${codingAskGuidance.join(" ")} ${codeCaptureGuidance(true).join(" ")}`);
  // What 0113 §5 asks the agent to be told: how to take the picture, what it can and cannot show, and to be honest about it; and that no other picture is a screenshot of the page running.
  for (const phrase of ["ox.code.capture", "no network", "after your last change", "not that it works", "never describe a picture you did not take", "did not save is not a screenshot of the page running", "do not call it one or commit it as one"])
    for (const text of [on, withoutCard]) expect(text).toContain(phrase);
  // The card is promised only when there is one.
  expect(on).toContain("\"Seen working\"");
  expect(withoutCard).not.toContain("Seen working");
  expect(codeCaptureGuidance(false).join(" ")).not.toContain("card");
}, 300_000);
