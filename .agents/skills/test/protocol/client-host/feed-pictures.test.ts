import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowTestOrigins } from "../../../../../apps/linux/src/vm/net";
import { bulletin, discoveryConversation, discoverySettings, proposal } from "./fixtures/discovery-records";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { native } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const path = "artifacts/West + 西.png";
const sample = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAFCAIAAAD38zoCAAAAFElEQVR4nGNUbIpgwAaYsIpSVwIAe1ABBX4Xb8kAAAAASUVORK5CYII=", "base64");
const site = "https://gallery.example", otherSite = "https://outside.example";
const images = ["garden", "courtyard", "map"].map(name => `${site}/${name}.png`);
const png = () => new Response(sample, { headers: { "content-type": "image/png" } });
const route = (post: string, slot: string) => `/api/feed/items/${post}/pictures/${slot}`;

async function pictures(work: (f: Fixture, data: Awaited<ReturnType<typeof discoveryConversation>>, reads: string[]) => Promise<void>,
  browser = false, enabled = true) {
  try {
    await fixture(async f => {
      const reads: string[] = [];
      for (const url of images) f.on(url, hit => {
        for (const header of ["cookie", "authorization", "referer", "origin"]) expect(hit.headers.has(header)).toBeFalse();
        reads.push(hit.url);
        return png();
      });
      await f.host.profile.writeFile(path, sample);
      const data = await discoveryConversation(f, { imagePath: path, images });
      const turns = data.model.requests.length;
      await work(f, data, reads);
      expect(data.model.requests).toHaveLength(turns);
      expect((await f.json("/api/conversations")).items).toHaveLength(1);
      expect(f.opened).toEqual([]);
    }, { ...discoverySettings, OX_HOST_TEST_ORIGINS: `${site},${otherSite}`, OPENOX_FEED_PICTURES: enabled ? "1" : "0" }, { name: "feed-pictures", browser });
  } finally { allowTestOrigins([]); }
}

const headers = (ref: string, slot: string, epoch = 0) => ({
  "x-openox-feed-picture": `${ref}.${slot}`, "x-openox-content-epoch": String(epoch),
});

test("NXW-100/101: each picture belongs to the caller, original post and actual file record", () => pictures(async (f, { post }, reads) => {
  const listing = async () => (await f.json("/api/feed")).items[0];
  const item = await listing();
  expect(item).toMatchObject({ id: post, imagePath: path, images });
  expect(item.pictureRef).toMatch(/^[a-f0-9]{64}$/);
  const read = (slot: string, ref = item.pictureRef) => f.api(route(post, slot), "GET", undefined, headers(ref, slot));
  const address = route(post, "1");
  expect((await native(f.origin + address, { headers: { cookie: f.phone, ...headers(item.pictureRef, "1") } })).status).toBe(409);
  expect((await f.api(address, "GET", undefined, headers(item.pictureRef, "1", 1))).status).toBe(409);
  expect((await f.api(address)).ok).toBeFalse();
  expect((await read("3")).ok).toBeFalse();
  expect((await f.api(`${address}?u=other`, "GET", undefined, headers(item.pictureRef, "1"))).ok).toBeFalse();
  expect(reads).toEqual([]);
  for (const slot of ["file", "1", "0", "2"]) {
    const response = await read(slot);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-openox-feed-picture")).toBe(`${item.pictureRef}.${slot}`);
    expect(response.headers.get("content-type")).toBe("image/png");
    const image = new Bun.Image(await response.bytes());
    expect(await image.metadata()).toMatchObject({ width: 8, height: 5 });
  }
  expect(reads).toEqual([images[1], images[0], images[2]]);
  const moved = "artifacts/West wing.png";
  await f.host.profile.moveFile(path, moved);
  await f.host.profile.writeFile(path, sample);
  expect((await read("file")).status).toBe(409);
  const current = await listing();
  expect(current.imagePath).toBe(moved);
  expect((await read("file", current.pictureRef)).status).toBe(200);
  await f.host.profile.writeFile(moved, "not the original picture");
  expect((await read("file", current.pictureRef)).status).toBe(409);
  await f.host.profile.removeFile(moved);
  const missing = await listing();
  expect(missing).toMatchObject({ imageMissing: true, imagePath: null });
  expect((await read("file", missing.pictureRef)).ok).toBeFalse();
  expect(reads).toHaveLength(3);
}), 45_000);

test("NXW-102: image readers reject changed posts and restrictions before handing back pixels", () => pictures(async (f, { post }, reads) => {
  const { pictureRef, revision } = (await f.json("/api/feed")).items[0];
  expect(pictureRef).toBeString();
  const read = () => f.api(route(post, "0"), "GET", undefined, headers(pictureRef, "0"));
  f.on(images[0]!, () => new Response(sample, { headers: { "content-type": "image/jpeg" } }));
  expect((await read()).status).toBe(415);
  f.on(images[0]!, () => new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { "content-type": "image/png" } }));
  expect((await read()).status).toBe(413);
  await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.web.browser:outside.example:publicPages", policy: "block" });
  f.on(images[0]!, () => Response.redirect(`${otherSite}/new.png`));
  expect((await read()).status).toBe(403);
  expect(f.hits.some(hit => hit.url.startsWith(otherSite))).toBeFalse();
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  f.on(images[0]!, async () => { started.resolve(); await release.promise; return png(); });
  const pending = read();
  try {
    await Promise.race([started.promise, pending.then(value => { throw new Error(`Unexpected early result ${value.status}`); })]);
    await f.json(`/api/feed/items/${post}`, "PATCH", { expectedRevision: revision, hidden: true });
  } finally { release.resolve(); }
  expect((await pending).status).toBe(409);
  expect((await read()).status).toBe(409);
  expect((await f.json("/api/feed?includeHidden=true")).items[0].pictureRef).toBeNull();
  expect(reads).toEqual([]);
}), 45_000);

test("NXW-103: browser scroll is quiet, one picture opens, retries deliberately and returns to the same control", () =>
  pictures(async (f, { post }, reads) => {
    for (const width of [1200, 375]) {
      const touch = width < 600, before = reads.length;
      const page = await f.open(touch ? f.phone : f.mac, width, { hash: "#/feed", touch, language: touch ? "zh" : "en", dark: touch });
      try {
        const row = page.getByTestId(`feed-post-${post}`), button = row.getByTestId(`feed-picture-${post}-1`);
        await row.scrollIntoViewIfNeeded();
        expect(await row.locator(".feed-post-images img[src]").count()).toBe(0);
        expect(reads).toHaveLength(before);
        await button.waitFor();
        expect(await button.getAttribute("aria-label")).toContain("gallery.example");
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTrue();
        await shot(page, `pictures-${width}`);
        const viewer = page.getByTestId("feed-image-viewer"), stage = page.getByTestId("feed-image-stage");
        await page.route(`**${route(post, "1")}`, handler => handler.fulfill({ status: 503 }), { times: 1 });
        const unclipped = await button.locator("small").evaluate(source => source.scrollWidth <= source.clientWidth);
        const positions = () => row.locator(".feed-picture").evaluateAll(buttons => buttons.map(node => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        }));
        const initial = await positions();
        if (touch) await button.tap(); else await button.click();
        await viewer.getByTestId("feed-picture-retry").waitFor();
        expect(reads).toHaveLength(before);
        const contrast = await viewer.evaluate(dialog => {
          const luminance = (element: Element, background: boolean) => {
            const style = getComputedStyle(element);
            const rgb = (background ? style.backgroundColor : style.color).match(/\d+/g)!.slice(0, 3).map(Number);
            return rgb.reduce((sum, value, index) => sum + [0.2126, 0.7152, 0.0722][index]! *
              (value <= 10 ? value / 3294.6 : ((value / 255 + .055) / 1.055) ** 2.4), 0);
          };
          const text = luminance(dialog.querySelector("[role=alert]")!, false), surface = luminance(dialog, true);
          return (Math.max(text, surface) + .05) / (Math.min(text, surface) + .05);
        });
        await shot(page, `failure-${width}`);
        if (touch) await viewer.getByTestId("feed-picture-retry").tap(); else await viewer.getByTestId("feed-picture-retry").click();
        await stage.locator("img").waitFor();
        expect(await stage.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(8);
        expect(reads.slice(before)).toEqual([images[1]!]);
        expect(await viewer.boundingBox()).toMatchObject({ x: 0, y: 0, width });
        expect((await viewer.getByTestId("feed-image-close").boundingBox())!.width).toBeGreaterThanOrEqual(44);
        await shot(page, `viewer-${width}`);
        if (!touch) {
          await page.waitForSelector('[data-testid="feed-image-stage"][data-zoomed=false]');
          await stage.evaluate(element => element.addEventListener("dblclick", event => element.setAttribute("data-first", String(event.timeStamp)), { once: true }));
          await stage.dblclick();
          const first = await stage.getAttribute("data-first");
          expect({ first, zoom: await stage.getAttribute("data-zoomed") }).toMatchObject({ zoom: "true" });
          await stage.press("0");
          expect(await stage.getAttribute("data-zoomed")).toBe("false");
          await page.keyboard.press("Escape");
        } else {
          expect(unclipped).toBeTrue();
          expect(await stage.evaluate(node => getComputedStyle(node).boxShadow)).toBe("none");
          await viewer.getByTestId("feed-image-close").tap();
        }
        expect(contrast).toBeGreaterThanOrEqual(4.5);
        await viewer.waitFor({ state: "detached" });
        expect(await positions()).toEqual(initial);
        if (!touch) expect(await button.evaluate(element => element === document.activeElement)).toBeTrue();
        await row.getByTestId(`feed-picture-${post}-file`).click();
        await stage.locator("img").waitFor();
        await viewer.getByTestId("feed-image-close").click();
        await viewer.waitFor({ state: "detached" });
        expect(await row.getByTestId(`feed-picture-${post}-file`).innerText()).toContain("West + 西.png");
        await shot(page, `returned-${width}`);
        expect(reads.slice(before)).toEqual([images[1]!]);
        await row.getByTestId(`feed-act-${post}`).click();
        expect(await page.getByTestId("composer-input").inputValue()).toContain(bulletin.sources[0]!.url);
      } finally { await page.context().close(); }
    }
  }, true), 70_000);

test.if(process.platform === "darwin")("NXW-103: Apple reads only a selected original picture on the same paired Host", async () => {
  const work = await mkdtemp(join(tmpdir(), "feed-pictures-"));
  try {
    const app = await workspaceCaller(work, "workspace-discovery");
    await pictures(async (f, { chat, post, idea, other }, reads) => {
      const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id,
        chat, post, idea, other, action: "pictures", words: proposal.action, citation: bulletin.sources[0]!.url, why: bulletin.why };
      const child = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 20_000 });
      expect(await child.exited).toBe(0);
      expect((await new Response(child.stdout).text()).trim()).toBe(input.action);
      expect(reads).toEqual([images[1]!]);
    });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 90_000);

test("NXW-104: a Host without picture review keeps its existing listing and viewer", () => pictures(async (f, { post }) => {
  expect((await f.json("/api/feed")).items[0].pictureRef).toBeUndefined();
  expect((await f.api(route(post, "file"))).status).toBe(404);
  const page = await f.open(f.phone, 390, { hash: "#/feed", touch: true });
  try {
    const row = page.getByTestId(`feed-post-${post}`);
    await row.locator(".feed-post-image").first().click();
    await page.getByTestId("feed-image-stage").locator("img").waitFor();
    await page.getByTestId("feed-image-close").click();
  } finally { await page.context().close(); }
}, true, false), 45_000);
