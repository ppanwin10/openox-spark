import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { newChat, useModel, view, working } from "./fixtures/held-model";
import { lines } from "./fixtures/limits";
import { caffeinateCommand } from "../../../../../apps/linux/src/keep-awake";

// Decision 0101: while a request the person made has worked for a few minutes, the Host asks macOS not to sleep (KA-01–KA-06, Host). Isolated Hosts in one process with a fake provider
// as the scripted model; a small script stands in for `caffeinate` (it writes its process id and arguments to a file and waits to be ended), so no test holds the Mac awake.
const alone = { browser: false, name: "awake" };
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_KEEP_AWAKE_RUNS: "1", OPENOX_RUN_LIMIT_MS: "600000", OPENOX_KEEP_AWAKE_TICK_MS: "40", OPENOX_KEEP_AWAKE_AFTER_MS: "300",
  OPENOX_KEEP_AWAKE_RELEASE_MS: "400" };
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
const awakeLines = (shown: any) => lines(shown).filter(line => line.kind === "awake");

/** The stand-in for the system's tool, in a folder of its own with the file it writes to. */
const stand = async () => {
  const folder = await mkdtemp(join(tmpdir(), "ox-awake-"));
  const tool = join(folder, "caffeinate"), log = join(folder, "log");
  await writeFile(tool, `#!/bin/sh\necho "$$ $*" >> "${log}"\nexec sleep 300\n`);
  await chmod(tool, 0o755);
  const starts = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => { const [pid, ...args] = line.split(" "); return { pid: Number(pid), args }; });
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  return { folder, tool, starts, alive, remove: () => rm(folder, { recursive: true, force: true }) };
};
const long = (ms = 700) => Bun.sleep(ms);

test("KA-01 the tool is only asked for where the gate and the system allow: off, without run limits, or elsewhere than macOS", async () => {
  const awake = await stand();
  try {
    for (const env of [{ OPENOX_KEEP_AWAKE_RUNS: "0" }, { OPENOX_RUN_LIMITS: "0" }, { OPENOX_CLEAR_STATUS: "0" }]) {
      await fixture(async f => {
        const model = await useModel(f);
        const chat = await working(f, model);
        await long(900);
        expect(await awake.starts()).toEqual([]);
        expect(awakeLines(await view(f, chat))).toEqual([]);
        model.release();
        await idle(f, chat);
      }, { ...on, OPENOX_CAFFEINATE: awake.tool, ...env }, alone);
    }
  } finally { await awake.remove(); }
  // Which program, where: macOS has its own, another system has none unless one is named.
  expect(caffeinateCommand("darwin", undefined)).toBe("/usr/bin/caffeinate");
  expect(caffeinateCommand("linux", undefined)).toBeUndefined();
  expect(caffeinateCommand("win32", "")).toBeUndefined();
  expect(caffeinateCommand("linux", "/opt/stand-in")).toBe("/opt/stand-in");
}, 120_000);

test("KA-02 a request that works for longer than the delay holds the Mac awake once, with the Host's own process, and its chat says so once; shorter work does not", async () => {
  const awake = await stand();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      // Short work (answered at once) is left alone.
      const quick = await newChat(f);
      await f.json(messages(quick), "POST", { text: "Say hello" });
      await idle(f, quick, value => !!value.blocks.length);
      await long(900);
      expect(await awake.starts()).toEqual([]);
      // Long work holds it, once, however long it goes on.
      const chat = await working(f, model);
      expect((await f.api(`/api/conversations/${chat}/read`, "POST", {})).status).toBe(200);
      expect((await view(f, chat)).summary.unread).toBe(false);
      const seen = await f.until(awake.starts, list => list.length > 0);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.args).toEqual(["-i", "-w", String(process.pid)]);
      expect(awake.alive(seen[0]!.pid)).toBe(true);
      const told = await f.until(() => view(f, chat), value => awakeLines(value).length > 0);
      expect(awakeLines(told)).toHaveLength(1);
      expect(typeof awakeLines(told)[0].at).toBe("number");
      // A quiet line: a chat that had nothing new is not made unread by it.
      expect(told.summary.unread).toBe(false);
      await long(800);
      expect(await awake.starts()).toHaveLength(1);
      expect(awakeLines(await view(f, chat))).toHaveLength(1);
      model.release();
      await idle(f, chat);
    }, { ...on, OPENOX_CAFFEINATE: awake.tool }, alone);
  } finally { await awake.remove(); }
}, 120_000);

test("KA-03 when the work ends, fails, is stopped or is paused the hold goes after the release delay and not before; a message sent within it does not start a second one", async () => {
  const awake = await stand();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      const first = await working(f, model);
      const [held] = await f.until(awake.starts, list => list.length > 0);
      model.release();
      await idle(f, first);
      // Within the release delay the hold is still there, and more work in the same time goes on under it.
      await Bun.sleep(100);
      expect(awake.alive(held!.pid)).toBe(true);
      const second = await working(f, model, "more work");
      expect(await awake.starts()).toHaveLength(1);
      expect(awake.alive(held!.pid)).toBe(true);
      // A stop is the end of the work too.
      await f.json(`/api/conversations/${second}/stop`, "POST");
      await idle(f, second);
      await Bun.sleep(100);
      expect(awake.alive(held!.pid)).toBe(true);
      await f.until(async () => awake.alive(held!.pid), alive => !alive);
      expect(awake.alive(held!.pid)).toBe(false);
      // A later long request holds again, with a new process.
      model.release();
      const third = await working(f, model, "later work");
      const again = await f.until(awake.starts, list => list.length > 1);
      expect(again).toHaveLength(2);
      expect(again[1]!.pid).not.toBe(held!.pid);
      model.plan = () => new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } });
      model.release();
      await idle(f, third, value => !!value.error);
      await f.until(async () => awake.alive(again[1]!.pid), alive => !alive);
      expect(awake.alive(again[1]!.pid)).toBe(false);
    }, { ...on, OPENOX_CAFFEINATE: awake.tool }, alone);
  } finally { await awake.remove(); }
}, 120_000);

test("KA-04 with two chats working there is one hold and each chat says so once; the first to end does not let go, the last does", async () => {
  const awake = await stand();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      const a = await working(f, model, "work in A");
      const b = await newChat(f);
      await f.json(messages(b), "POST", { text: "work in B" });
      await f.until(async () => (await view(f, b)).busy && model.requests.length === 2, value => value);
      const [held] = await f.until(awake.starts, list => list.length > 0);
      await f.until(async () => ({ a: awakeLines(await view(f, a)).length, b: awakeLines(await view(f, b)).length }), value => value.a === 1 && value.b === 1);
      expect(await awake.starts()).toHaveLength(1);
      // A ends: B still works, so the hold stays beyond the release delay.
      await f.json(`/api/conversations/${a}/stop`, "POST");
      await idle(f, a);
      await long(900);
      expect(awake.alive(held!.pid)).toBe(true);
      // B ends: the hold goes.
      await f.json(`/api/conversations/${b}/stop`, "POST");
      await idle(f, b);
      await f.until(async () => awake.alive(held!.pid), alive => !alive);
      expect(awake.alive(held!.pid)).toBe(false);
      expect(awakeLines(await view(f, a))).toHaveLength(1);
      expect(awakeLines(await view(f, b))).toHaveLength(1);
    }, { ...on, OPENOX_CAFFEINATE: awake.tool }, alone);
  } finally { await awake.remove(); }
}, 120_000);

test("KA-05 a tool that is missing changes nothing but a warning, at most one a minute, and the work is not affected; once it is there the next check holds", async () => {
  const awake = await stand();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      process.env.OPENOX_CAFFEINATE = join(awake.folder, "missing");
      const chat = await working(f, model);
      await long(1200);
      const warnings = () => f.host.logs.snapshot().filter(row => row.level === "warning" && /keep.*awake/i.test(row.message));
      expect(warnings()).toHaveLength(1);
      expect(awakeLines(await view(f, chat))).toEqual([]);
      expect((await view(f, chat)).busy).toBe(true);
      process.env.OPENOX_CAFFEINATE = awake.tool;
      const [held] = await f.until(awake.starts, list => list.length > 0);
      expect(awake.alive(held!.pid)).toBe(true);
      await f.until(() => view(f, chat), value => awakeLines(value).length > 0);
      model.release();
      expect(await idle(f, chat)).toMatchObject({ busy: false });
    }, { ...on, OPENOX_CAFFEINATE: awake.tool }, alone);
  } finally { await awake.remove(); }
}, 120_000);

test("KA-06 the Host closing lets go; a routine's note, which is not the person's request, never holds", async () => {
  const awake = await stand();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      // A note that takes a long time is a scheduled run: nothing is held for it.
      model.hold();
      const turned = await f.json<any>("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", city: "Portland", language: "en" });
      await f.json("/api/routines/morning-note/run", "POST", {});
      await f.until(() => view(f, turned.conversationId), value => value.busy);
      await long(1000);
      expect(await awake.starts()).toEqual([]);
      expect(awakeLines(await view(f, turned.conversationId))).toEqual([]);
      model.release();
      await idle(f, turned.conversationId);
      // The person's own long request holds it, and closing the Host lets go.
      const chat = await working(f, model, "the person's work");
      const [held] = await f.until(awake.starts, list => list.length > 0);
      expect(awake.alive(held!.pid)).toBe(true);
      await f.restart();
      expect(awake.alive(held!.pid)).toBe(false);
      expect(chat).toBeGreaterThan(0);
    }, { ...on, OPENOX_CAFFEINATE: awake.tool, OPENOX_PROACTIVE_MESSAGES: "1" }, alone);
  } finally { await awake.remove(); }
}, 120_000);
