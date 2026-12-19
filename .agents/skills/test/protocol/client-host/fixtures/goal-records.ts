import { expect } from "bun:test";
import type { Goal } from "../../../../../../packages/agent/src/adapters/linux/goal-contracts";
import { callTool, lastUser, newChat, useModel, view } from "./held-model";
import type { Fixture } from "./model-browser";
import { completions } from "./provider-fakes";

const key = () => ({ "idempotency-key": crypto.randomUUID() });
export const goalList = async (f: Fixture) => (await f.json<{ goals: Goal[] }>("/api/goals")).goals;
export const addGoal = async (f: Fixture, title: string, outcome = "Choose a route", notes = "") =>
  (await f.json<{ goal: Goal }>("/api/goals", "POST", { title, outcome, notes }, key())).goal;

export async function goalConversation(f: Fixture) {
  const model = await useModel(f), chat = await newChat(f);
  const path = `/api/conversations/${chat}`;
  const reminder = (await f.json("/api/todos", "POST", { title: "Pick up the gallery guide",
    dueAt: "2035-05-07T08:00:00-07:00", timeZone: "America/Los_Angeles" }, key())).todo;
  const earlier = (await f.json("/api/todos", "POST", { title: "Check the train timetable" }, key())).todo;
  await f.json(`/api/todos/${earlier.id}`, "PATCH", { expectedRevision: earlier.revision, completed: true });
  const schedule = (await f.json("/api/schedules", "POST", { name: "Check the evening hours", prompt: "Fixture only",
    recurrence: { type: "once", fireAt: Date.parse("2035-05-06T19:00:00-07:00") }, enabled: false }, key())).schedule;
  expect(schedule.state).toBe("paused");
  await f.json("/api/todos", "POST", { title: "Water the plants", dueAt: "2035-05-08T08:00:00-07:00", timeZone: "America/Los_Angeles" }, key());
  const turn = async (text: string, action: "create" | "update", args: object, answer: "Approve" | "Deny") => {
    const source = `return await ox.goal.${action}(${JSON.stringify({ purpose: text, ...args })});`;
    model.plan = request => lastUser(request) === text && request.messages.at(-1)?.role === "user"
      ? callTool("execute", { purpose: text, source }) : completions(answer === "Approve" ? "Recorded." : "No change.");
    await f.json(`${path}/messages`, "POST", { text });
    const pending = await f.until(() => view(f, chat), row => row.pendingPrompt || !row.busy);
    expect(pending.pendingPrompt?.options).toContain(answer);
    expect(JSON.stringify(pending.pendingPrompt)).toContain(text);
    await f.json(`${path}/respond`, "POST", { promptId: pending.pendingPrompt.id, answer });
    expect(await f.until(() => view(f, chat), row => !row.busy)).toMatchObject({ busy: false, error: null });
  };
  const old = await goalList(f);
  await turn("Track our gallery visit with the existing reminder and evening check.", "create",
    { title: "Visit the west wing", outcome: "Choose an evening when everyone can join.", notes: "Waiting for opening times.",
      todoIds: [reminder.id, earlier.id], scheduleIds: [schedule.id] }, "Approve");
  const next = await goalList(f);
  expect(next).toHaveLength(old.length + 1);
  const created = next.find(goal => goal.title === "Visit the west wing")!;
  expect(created).toMatchObject({ completed: false, revision: 1, todoIds: [reminder.id, earlier.id], scheduleIds: [schedule.id] });
  const changes = { id: created.id, expectedRevision: created.revision, status: "Thursday evening works for everyone.", headline: "A date agreed" };
  await turn("Record that Thursday evening works for everyone.", "update", changes, "Approve");
  const goal: Goal = await f.json(`/api/goals/${created.id}`);
  expect(goal).toMatchObject({ revision: 2, completed: false, notes: "Waiting for opening times.\nThursday evening works for everyone." });
  expect(goal.activity?.map(item => item.kind)).toEqual(["update", "created"]);
  await turn("Try changing the plan to Friday.", "update", { ...changes, expectedRevision: 2, status: "Friday instead." }, "Deny");
  expect(await f.json(`/api/goals/${created.id}`)).toEqual(goal);
  expect((await f.json("/api/schedules")).schedules).toMatchObject([{ id: schedule.id, state: "paused" }]);
  return { model, chat, goal, reminder: reminder.id as string, schedule: schedule.id as string };
}
