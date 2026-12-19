import { expect } from "bun:test";
import { callTool, lastUser, newChat, useModel, view } from "./held-model";
import type { Fixture } from "./model-browser";
import { completions } from "./provider-fakes";

export const discoverySettings = { OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_EVIDENCE_ONLY: "0", OPENOX_PROACTIVE_AGENT: "0",
  OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1" };

export const bulletin = {
  name: "A late opening at the gallery", body: "The west wing will stay open on Thursday evening.",
  sources: [{ name: "Gallery bulletin", url: "https://gallery.example.invalid/opening" }],
  why: "You asked about visiting after work.", actionKind: "discuss", icon: "🎨",
};
export const suggestion = { title: "Plan the gallery visit", suggestion: "Compare the two evening routes." };
export const proposal = { name: "Pack for a day trip", body: "A short list keeps the bag light.", action: "Help me make a packing list.", category: "Travel" };

export async function discoveryConversation(f: Fixture, pictures?: { imagePath?: string; images?: string[] }) {
  const model = await useModel(f);
  const chat = await newChat(f);
  const path = `/api/conversations/${chat}`;
  const question = "Save the gallery bulletin to Feed and suggest a route comparison and a packing list.";
  const publish = `await ox.feed.publish(${JSON.stringify({ purpose: "Save the requested gallery bulletin", items: [{ ...bulletin, ...pictures }] })});
    await ox.idea.publish(${JSON.stringify({ purpose: "Save the packing suggestion", items: [proposal] })});
    return await ox.discovery.propose(${JSON.stringify({ purpose: "Offer a next step without starting it", item: suggestion })});`;
  model.plan = request => lastUser(request) === question && request.messages.at(-1)?.role === "user"
    ? callTool("execute", { purpose: "Save the bulletin and two suggestions", source: publish })
    : completions("The gallery notes are ready.");
  await f.json(`${path}/messages`, "POST", { text: question });
  for (const topic of ["Feed", "Idea"]) {
    const current = await f.until(() => view(f, chat), value => value.pendingPrompt || !value.busy);
    expect(JSON.stringify(current.pendingPrompt)).toContain(topic);
    expect(current.pendingPrompt.options).toContain("Approve");
    await f.json(`${path}/respond`, "POST", { promptId: current.pendingPrompt.id, answer: "Approve" });
  }
  expect(await f.until(() => view(f, chat), value => !value.busy)).toMatchObject({ busy: false, error: null });
  type Item = { id: string; name: string; revision: number; hidden: boolean; loved: boolean };
  const list = async (kind: "feed" | "ideas", hidden = false) =>
    (await f.json<{ items: Item[] }>(`/api/${kind}?includeHidden=${hidden}`)).items;
  const feed = await list("feed");
  expect(feed).toHaveLength(1);
  expect(feed[0]).toMatchObject({ ...bulletin, revision: 1, loved: false });
  const ideas = await f.until(() => list("ideas"), items => items.length === 2);
  expect(ideas).toHaveLength(2);
  const idea = ideas.find(item => item.name === suggestion.title);
  const other = ideas.find(item => item.name === proposal.name);
  expect(idea).toMatchObject({ provenance: "chatSuggestion", originId: String(chat), action: suggestion.suggestion, revision: 1 });
  expect(other).toMatchObject({ ...proposal, provenance: "modelProvided" });
  return { model, chat, post: feed[0]!.id, idea: idea!.id, other: other!.id, list };
}
