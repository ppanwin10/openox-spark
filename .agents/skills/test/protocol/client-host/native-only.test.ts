import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, shot, shots, type Fixture } from "./fixtures/model-browser";
import { lastUser, newChat, useModel, view } from "./fixtures/held-model";
import { completions, native, silentSpeech } from "./fixtures/provider-fakes";
import { macWorkspaceCaller } from "./fixtures/workspace-caller";

// Decision 0313: the Mac app has one window. What it doesn't draw itself, a Space above all, is the Host's page inside it, and every link leads back to the window (NWO-01–NWO-05).
/** The addresses the window has itself, as its own code says. */
const own = /static let own = #"(.+)"#/.exec(await readFile(join(import.meta.dir, "../../../../../apps/native/macOS/WorkspaceInside.swift"), "utf8"))![1]!;
const gates = { OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1", OPENOX_CONNECTOR_SETTINGS: "1", OPENOX_COMPUTER_PAGE: "1", OPENOX_NATIVE_APPS: "1" };
async function space(f: Fixture, name: string) {
  const entry = `artifacts/${name.toLowerCase()}.html`;
  await f.host.profile.writeFile(entry, `<h1>${name}</h1>`);
  return (await f.json<{ space: { id: string } }>("/api/spaces", "POST", { name, entryPath: entry, placement: "sidebar" }, { "idempotency-key": crypto.randomUUID() })).space.id;
}

test("NWO-01 the page inside the Mac's window stays on what it was opened for and hands back whatever the window draws itself, from the navigation, the chats, Search and the Space's own menu; nothing greets the person there", async () => {
  await fixture(async f => {
    await useModel(f);
    await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! });
    const trip = await space(f, "Trip"), start = `spaces/${trip}`;
    const page = await f.open(f.mac, 1280);
    await page.context().addInitScript(([own, start]) => {
      // Someone who has only ever seen the window: the page itself has greeted nobody.
      for (const seen of ["ox.onboarded", "ox.whatsNew", "ox.fullCopy"]) localStorage.removeItem(seen);
      const said: string[] = (window as unknown as { handed: string[] }).handed = [], pattern = new RegExp(own!), wanted = sessionStorage.getItem("wanted") ?? start;
      Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "macos", version: "1", showHosts() {}, part: Object.freeze({
        has: (path: string) => path !== wanted && pattern.test(path), open: (path: string) => { said.push(path); }, ready: () => { said.push("ready"); }, done: () => { said.push("done"); } }) }) });
    }, [own, start]);
    await page.goto("about:blank");
    await page.goto(`${f.origin}/#/${start}`);
    const handed = () => page.evaluate(() => (window as unknown as { handed: string[] }).handed), here = () => page.evaluate(() => location.hash);
    await page.getByTestId("space-canvas").locator("iframe").waitFor();
    expect(await f.until(handed, said => said.includes("ready"))).toEqual(["ready"]);
    expect(await page.locator("dialog[open]").count()).toBe(0);
    await shot(page, "inside-space");
    for (const [press, path] of [["desktop-feed", "feed"], ["desktop-library", "library/spaces"], ["desktop-chat", "main"], ["muse-search-open", "search"]] as const) {
      await page.getByTestId(press).click();
      expect(await f.until(async () => (await handed()).at(-1), last => last === path)).toBe(path);
      expect([press, await here(), await page.getByTestId("space-canvas").count()]).toEqual([press, `#/${start}`, 1]);
    }
    // The chats' drawer: Main chat, and a new one.
    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("app-new-chat").click();
    expect(await f.until(async () => (await handed()).at(-1), last => last === "side")).toBe("side");
    // Edit in chat stands beside the Space, in the page; closed, the Space is there again.
    await page.getByTestId("space-menu").click();
    await page.getByTestId("space-edit-chat").click();
    await page.getByTestId("space-context-chat").waitFor();
    expect(await here()).toStartWith("#/discuss?from=");
    const before = (await handed()).length;
    await page.getByTestId("space-context-close").click();
    expect(await f.until(here, hash => hash === `#/${start}`)).toBe(`#/${start}`);
    expect((await handed()).length).toBe(before);
    // Taken out of the navigation, by its menu here, the Space is the window's to remove: that says so, with the way back.
    await page.getByTestId(`desktop-space-${trip}`).click({ button: "right" });
    await page.getByTestId("app-remove").click();
    expect(await f.until(async () => (await handed()).at(-1), last => last === `remove/space:${trip}`)).toBe(`remove/space:${trip}`);
    expect([(await f.json<{ sidebar: unknown[] }>("/api/spaces/navigation")).sidebar.length, await page.getByTestId("toast-info").count()]).toEqual([1, 0]);

    // Opened for a page of Settings, it is done once that is closed: what is under it belongs to the window.
    const only = async (wanted: string) => { await page.evaluate(path => sessionStorage.setItem("wanted", path), wanted); await page.goto("about:blank"); await page.goto(`${f.origin}/#/${wanted}`); };
    await only("settings/models");
    await page.locator("dialog.settings-dialog[open]").waitFor();
    expect(await f.until(handed, said => said.includes("ready"))).toEqual(["ready"]);
    await page.keyboard.press("Escape");
    expect(await f.until(async () => (await handed()).at(-1), last => last === "done")).toBe("done");
    // For a Space to be made, the message box begins the sentence; what is written there isn't lost on the way.
    await only("create-space?from=%23%2Flibrary%2Fspaces");
    expect(await f.until(() => page.getByTestId("composer-input").inputValue(), value => !!value)).toStartWith("I want to make a space about");
    const unsent = () => page.evaluate(() => (window as unknown as { openoxUnsent(): boolean }).openoxUnsent());
    expect(await unsent()).toBe(false);
    await page.getByTestId("composer-input").fill("I want to make a space about our garden");
    expect(await unsent()).toBe(true);
  }, gates);
}, 90_000);

test("NWO-02 without that window nothing is handed back: the same links open in the page", async () => {
  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: `#/spaces/${await space(f, "Trip")}` });
    await page.getByTestId("space-canvas").locator("iframe").waitFor();
    await page.getByTestId("desktop-feed").click();
    expect(await f.until(async () => new URL(page.url()).hash, hash => hash === "#/feed")).toBe("#/feed");
  }, gates);
}, 60_000);

function local(f: Fixture, path: string, body?: object) {
  return native(f.origin + path, { method: body ? "POST" : "GET",
    headers: { origin: f.origin, cookie: f.mac, "content-type": "application/json", "x-openox-content-epoch": String(f.host.contentEpoch) },
    body: body ? JSON.stringify(body) : undefined });
}

test("NWO-08 Library offers a review on this Mac and the paired phone; cancelling leaves the document in place", () => fixture(async f => {
  const path = "artifacts/guide.txt";
  await f.host.profile.writeFile(path, "Opening hours");
  const files = "/api/library?category=documents&limit=100";
  const { items } = await f.json<{ items: { id: string; path: string }[] }>(files);
  const id = items.find(row => row.path === path)!.id;
  for (const phone of [false, true]) {
    const page = await f.open(phone ? f.phone : f.mac, phone ? 390 : 1200, { touch: phone, hash: "#/library/documents" });
    try {
      if (phone) await page.getByTestId("library-phone-options").click();
      await page.getByTestId(phone ? "library-phone-select" : "library-select").click();
      await page.getByTestId(`library-select-${id}`).check();
      const remove = page.getByTestId("library-remove-selected");
      expect(await remove.isEnabled()).toBe(true);
      await remove.click();
      expect(await page.getByTestId("library-removal-scope").innerText()).toContain(path);
      await shot(page, `file-review-${phone ? "phone" : "mac"}`);
      await page.keyboard.press("Escape");
      await page.getByTestId("library-file-remove-dialog").waitFor({ state: "hidden" });
      expect((await f.json(files)).items).toEqual(items);
    } finally { await page.context().close(); }
  }
}, gates), 60_000);

test("NWO-08 the Mac removes only the reviewed Library file and its proof still belongs to this device after restart", () => fixture(async f => {
  const path = "artifacts/notes.txt";
  await f.host.profile.writeFile(path, "One");
  await f.host.profile.writeFile("artifacts/keep.txt", "Two");
  const files = "/api/library?category=documents&limit=100";
  const { items } = await f.json<{ items: { path: string; removal: object }[] }>(files);
  const original = items.find(row => row.path === path)!.removal;
  const { version, hostId, profileId, callerId, epoch } = await (await local(f, "/api/files/removals")).json();
  expect(callerId).toBe("local-host");
  const requestId = crypto.randomUUID(), request = { version, hostId, profileId, callerId, epoch, requestId, files: [original], confirmed: true };
  expect((await f.api("/api/files/removals", "POST", request)).status).toBe(409);
  const response = await local(f, "/api/files/removals", request);
  expect([response.status, response.ok ? "" : await response.text()]).toEqual([200, ""]);
  const { receipt } = await response.json();
  expect(receipt).toMatchObject({ requestId, status: "committed", callerId, files: [original] });
  await f.restart();
  const check = `/api/files/removals/${requestId}?${new URLSearchParams({ profileId, epoch: String(epoch), fingerprint: receipt.fingerprint })}`;
  expect(await (await local(f, check)).json()).toEqual(receipt);
  expect((await f.api(check)).ok).toBe(false);
  expect((await f.json<{ items: { path: string }[] }>(files)).items.map(row => row.path)).toEqual(["artifacts/keep.txt"]);
}, gates, { browser: false }), 60_000);

for (const preferences of [false, true]) test(`NWO-08 confirmed Reset on this Mac ${preferences ? "keeps search and shopping choices" : "keeps a verifiable receipt"}`, () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f);
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Hello" });
  expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
  if (preferences) {
    await f.json("/api/web-search", "PUT", { engine: "browser" });
    await f.json("/api/shopping", "PUT", { postcode: "02108" });
  }
  const requestId = crypto.randomUUID(), path = `/api/data-controls/resets/${requestId}`;
  const prepare = await local(f, "/api/data-controls/resets", { requestId });
  expect([prepare.status, prepare.ok ? "" : await prepare.text()]).toEqual([201, ""]);
  const { confirmationId, inventory, profileId, epoch } = await prepare.json();
  const review = { confirmationId, inventory, profileId, epoch, confirm: true, phrase: "RESET" };
  expect((await f.api(`${path}/confirm`, "POST", review)).status).toBe(409);
  const done = await local(f, `${path}/confirm`, review);
  expect([done.status, done.ok ? "" : await done.text()]).toEqual([200, ""]);
  expect(await done.json()).toMatchObject({ complete: true, requestId });
  await f.restart();
  expect(await (await local(f, path)).json()).toMatchObject({ complete: true, requestId });
  if (preferences) {
    expect((await f.json("/api/web-search")).engine).toBe("browser");
    expect((await f.json("/api/shopping")).postcode).toBe("02108");
  }
}, { ...gates, OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1" }, { browser: false }), 60_000);

test.if(process.platform === "darwin")("NWO-03, NWO-04, NWO-06, NWO-07, NWO-09, NWO-10 the Mac stays native through links, files, drafts, model changes and signing back in", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-only-"));
  try {
    const app = await macWorkspaceCaller(work, "workspace-only");
    const clean = Bun.spawn([app, "-WindowDefaults", "YES", "-LocalHostHome", work, "-StateDirectory", work, "-localHostAutoStart", "NO"],
      { cwd: work, stdout: "pipe", stderr: "inherit", timeout: 10_000 });
    const text = await new Response(clean.stdout).text();
    expect(await clean.exited).toBe(0);
    const enabled = JSON.parse(text) as string[];
    const options = Object.fromEntries(["MUSE_APP_SHELL", "NATIVE_APPS", "PROVIDER_SIGNIN", "MODEL_CHOICE", "MODEL_CONNECTIONS", "MODEL_ROUTE_PIN",
      "OFFLINE_COPY", "FULL_COPY", "OFFLINE_EDITS", "DEVICE_CONTINUITY"].map(name => [`OPENOX_${name}`, enabled.includes(`OPENOX_${name}`) ? "1" : "0"]));
    await fixture(async f => {
      const page = await f.json("/api/settings?workspace=1");
      expect(page.features).toMatchObject({ appShell: true, nativeApps: true, deviceContinuity: true });
      const model = await useModel(f), id = await newChat(f);
      await f.json(`/api/conversations/${id}/messages`, "POST", { text: "First message" });
      expect(await f.until(() => view(f, id), chat => !chat.busy)).toMatchObject({ busy: false, error: null });
      expect(model.requests).toHaveLength(1);
    }, options, { browser: false });
    await fixture(async f => {
      const model = await useModel(f);
      // A quote with the separators some pages put between lines.
      await f.host.profile.writeFile("artifacts/guide.wav", silentSpeech());
      model.plan = request => lastUser(request) === "What did they say?" ? completions("They said:\n\n> One\u2028two\u0085three\n> four\n\n- five\u2029six\n\nThat was all.\n\n![Trip](artifacts/trip.html)\n\nListen to [the guide](artifacts/guide.wav).") : undefined;
      let side = 0, main = 0;
      const trip = await space(f, "Trip");
      const start = async (cookie: string | null, { fresh = false, outside = false } = {}) => {
        for (const kept of ["hosts.json", "data"]) await rm(join(work, kept), { recursive: true, force: true });
        await mkdir(join(work, "data"));
        // The Host is this app's own: its process is the program the app would have started.
        await writeFile(join(work, "data/console.json"), JSON.stringify({ pid: process.pid, socket: join(work, "none.sock"), url: f.origin, version: "fixture" }));
        await writeFile(join(work, "launch.json"), JSON.stringify({ dataDirectory: join(work, "data"), port: Number(new URL(f.origin).port), name: "This Mac", environment: { OPENOX_STORE_SETTINGS: "0" }, bunPath: outside ? "/usr/bin/true" : process.execPath }));
        const opened = f.opened.length, run = Bun.spawn([app, "-OpenOxAutomation", "YES", "-EphemeralWorkspace", "YES", "-StateDirectory", work, "-LocalHostHome", work, "-localHostAutoStart", "NO", "-AppleLanguages", "(en)"],
          { cwd: work, stdin: "pipe", stdout: "pipe", stderr: "inherit", timeout: 90_000 });
        run.stdin.write(JSON.stringify({ origin: f.origin, cookie, trip, side, fresh, outside, shots }) + "\n"); await run.stdin.flush();
        const lines = run.stdout.pipeThrough(new TextDecoderStream()).getReader();
        let said = "";
        const more = async () => { const next = await lines.read(); said += next.value ?? ""; return !next.done; };
        if (outside) {
          for (const end of ["", "/home"]) {
            said = "";
            while (!said.includes("ready\n") && await more());
            run.stdin.write(`${f.origin}/#/local-workspace/${f.host.devices.createWorkspaceGrant().grant}${end}\n`); await run.stdin.flush();
          }
        } else if (!cookie) {
          const link = await f.until(async () => f.opened[opened], url => !!url);
          expect(link).toMatch(/#\/local-workspace\/[a-f0-9]{64}$/);
          run.stdin.write(link + "\n"); await run.stdin.flush();
        }
        // Asked from another device meanwhile.
        let asked = false, changed = false, reenter = false;
        while (await more()) {
          if (!asked && (asked = said.includes("ask\n"))) await f.json(`/api/conversations/${main}/messages`, "POST", { text: "What did they say?" });
          if (!changed && (changed = said.includes("change\n"))) {
            const { connectionId } = (await view(f, side)).summary.model;
            await f.json("/api/settings/providers/openrouter/key", "PUT", { key: "fixture-second-connection" });
            await f.json("/api/settings/providers/deepseek/key", "DELETE", { connectionId });
          }
          if (!reenter && (reenter = said.includes("again\n"))) {
            const link = await f.until(async () => f.opened[opened], url => !!url);
            expect(link).toMatch(/#\/local-workspace\/[a-f0-9]{64}$/);
            run.stdin.write(link + "\n"); await run.stdin.flush();
          }
        }
        expect(await run.exited).toBe(0);
        // Only someone who isn't signed in here yet asks the Host for a link.
        expect(f.opened.length - opened).toBe(outside ? 0 : 1);
        return JSON.parse(said.trim().split("\n").at(-1)!) as string[];
      };
      // Someone new: signed in without a page, and welcomed once.
      expect(await start(null, { fresh: true })).toEqual(["open pages=0 paired=true", "welcome true again=false"]);
      main = (await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! })).id!;
      side = await newChat(f);
      await f.json(`/api/conversations/${side}/messages`, "POST", { text: "Sunday by the lake" });
      expect(await start(null, { outside: true })).toEqual(["outside pages=0 paired=true held=true", "again same=true page=library/spaces"]);
      expect(await start(f.mac)).toEqual(["open pages=0 paired=true", "welcome false again=false", "space pages=0 native=true here=true greeted=0 once=true", "reply waits=true", "feed", "again same=true quick=true", "search page=true",
        "chat", "main", "link pages=0 native=true held=true", "removed page=spaces/trip note=true", "removed page=-", "pair page=none code=true waits=false", "ended path=true waits=true again=true", "renewed new=true", "kept gone=true",
        "silent waited=true", "unsent stays=true closed=true", "unsent text=I want to make a space about our garden", "empty gone",
        "routes native=true pages=0", "new space returned=true", "model held=true recovered=true", "signed out=true back=true pages=0"]);
      expect(model.requests).toHaveLength(2);
    }, { ...gates, OPENOX_CHAT_SETTINGS: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1",
      OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_LOCAL_HOST_ENTRY: "1",
      OPENOX_SIGN_OUT_REVIEW: "1", OPENOX_NATIVE_SKILL_SHEET: "1", OPENOX_NATIVE_MODEL_SETTINGS: "1" }, { browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 300_000);
