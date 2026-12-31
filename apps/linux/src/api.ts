import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { basename, extname, join } from "node:path";
import { fileRemovalLimits, folderRequestAction, largeFileRemovalLimits, noticeConversationID, noticeTask, OxError, reviewSeenOf, sameRemovalScope, windowImageAction, type ProactiveConversation } from "@openox/agent/linux";
import type { Host, SideChange, SideReview, TurnChoice } from "./host";
import { queueID } from "./message-queue";
import { checkedTalkEnabled, computerPlansEnabled, desktopShellEnabled, feedPicturesEnabled, liveTalkEnabled, localSpeechEnabled, modelRoutePinEnabled, personalInitiativeEnabled, proactiveMessagesEnabled, promptClarityEnabled, safeSpaceEnabled, taskGrantsEnabled, uiPolishEnabled, voiceSteerEnabled, webWatchTalkEnabled } from "./config";
import { backgroundAgentEnabled, defaultRunLimitMinutes, runLimitChoices, runLimitsEnabled } from "./config";
import { combineEnabled, phoneHostEnabled, appNavigationOf, tabRemovalEnabled, alwaysOnEnabled, offlineCopyEnabled, fullCopyEnabled, appShellEnabled, clearStatusEnabled, nonblockingHandoffsEnabled, sendWhileWorkingEnabled, steerRunEnabled, runSignalsEnabled, skillsFromHistoryEnabled, localHostEntryEnabled, multiBrowserEnabled, nativeAppsEnabled, pairPageEnabled, remoteControlEnabled, computerUseEnabled, macUnlockEnabled, computerPageEnabled, simpleComputerPageEnabled, providerSignInEnabled, modelChoiceEnabled, folderAccessEnabled, searchEnginesEnabled, voiceInputEnabled, shoppingEnabled, agentPresenceEnabled, assistantVoiceEnabled, richAnswersEnabled, browserJobsEnabled, museParityEnabled, proactiveAgentEnabled, quietDiscoveryAvailable, quietDiscoveryEnabled, computerTakeOverEnabled } from "./config";
import { AuthError, clearedCookie, deviceCookie, encryptedTransport, localDeviceID, requestAddresses, requestChannels, requestToken, sameOrigin, type DeviceInfo } from "./auth";
import { customProviderID, differentModel, localMachines, modelIssue, vertexProviderID } from "./providers";
import { isObject } from "./vm/services/support";
import { connectionConflict, connectionSource, type ConnectionChange } from "./model-connections";
import { periods, type Period } from "./model-usage";
import { chatChangeUnavailable, machineURL } from "./host";
import { HTTPError, apiParts, json, payload, bodyBytes, bodyChunks } from "./http";
import { pagesRoute } from "./pages";
import { productImage } from "./vm/feed-pictures";
import { connectionOrigin, invitation, outsideConnection } from "./connections";
import { accessPanelsEnabled, browserSettingsEnabled, chatSettingsEnabled, connectorSettingsEnabled, dataSettingsEnabled, nativeBranchesEnabled, nativeBrowserTasksEnabled, nativeChatServicesEnabled, nativeConnectorReviewEnabled, nativeLinkPressEnabled, nativeModelSettingsEnabled, nativeReadAloudEnabled, nativeRerunInputsEnabled, nativeRerunsEnabled, nativeSideChatsEnabled, nativeSkillSheetEnabled, notificationSettingsEnabled, readingVoicesEnabled, remoteAccessEnabled, routineSettingsEnabled, setupSettingsEnabled, signOutReviewEnabled, storeSettingsEnabled } from "./config";
import { changesCommittedEnabled, chatApprovalEnabled, codingAskEnabled, messageGrantsEnabled, oneVoiceEnabled, reviewCardEnabled, reviewCarryEnabled, reviewKeepEnabled, runChangesEnabled } from "./config";
import { alwaysApproveAnswer, chatApprovalAnswer } from "./vm/approvals";
import { relayRefusedPageFunctions } from "./remote-access/relay-list";
import { keepMessages, keepRefusal, reviewFileComments, reviewLimits, reviewMessage } from "./review-card";
import { hashOf } from "./vm/capture-marks";
import { deviceContinuityEnabled, fastOpenEnabled, keptPagesEnabled, keptWritesEnabled, largeLinkedPageEnabled, offlineEditsEnabled } from "./config";
import { readRegistration, type NativePush } from "./native-push";
import { framePolicy, keptPage, pagePolicy, portableSpace, prepareLinkedPage, preparePage, unavailablePage, type Unavailable } from "./file-page";
import { pageCatalog, type PageFlow, type PageReply } from "./page-calls";
import { conversationPackageLimits, conversationPackageType, discardConversationPackage, exportConversation, packageMessages, packageTitle, readConversationPackage,
  stageConversationPackage, takeConversationPackage } from "./conversation-package";
import { canSendNativeReply, checkedQueueEnabled, enqueueForTask, messageActionError, messageActionRoute, messageSubmission } from "./message-actions";
import { messageActionLimits } from "../../../packages/agent/src/adapters/linux/message-actions-contract";
import { validTimeZone } from "./vm/schedules-recurrence";

export { HTTPError, json } from "./http";

const fileLimit = 32 * 1024 * 1024;
const textLimit = 200 * 1024;
/** Decision 0107 (2c): the most files a device asks about at once. */
const statLimit = 500;
const types: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf", ".mp4": "video/mp4", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac", ".webm": "video/webm", ".mov": "video/quicktime",
  ".js": "text/plain; charset=utf-8", ".ts": "text/plain; charset=utf-8", ".py": "text/plain; charset=utf-8", ".xml": "text/plain; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8", ".yml": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8",
};
const media = new Set([".mp4", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".webm", ".mov"]);
const mediaLimit = 200 * 1024 * 1024;
const inline = new Set([...media, ".txt", ".md", ".csv", ".json", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".html", ".htm",
  ".js", ".ts", ".py", ".xml", ".yaml", ".yml", ".log"]);

const problem = (status: number, message: string, code?: string) => json({ error: message, ...(code ? { code } : {}) }, { status });

/** Decision 0089: with the gate on, a Gemini key is checked with Google before it is saved. */
async function verifyGeminiKey(key: string) {
  let response: Response;
  try { response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(8_000) }); }
  catch { throw new HTTPError(502, "Couldn't reach Google to check the key", "key_unverified"); }
  if (response.ok) return;
  if ([400, 401, 403].includes(response.status)) throw new HTTPError(400, "That key wasn't accepted", "key_rejected");
  throw new HTTPError(502, "Couldn't reach Google to check the key", "key_unverified");
}

/** Decisions 0087 and 0089: account sign-in, sign-out and the model servers found on this computer; each answers 404 unless the gate is on. */
async function signInRoute(host: Host, request: Request, parts: string[], owner: string): Promise<Response | undefined> {
  const method = request.method;
  if (parts[0] === "local-servers" && parts.length === 1 && method === "GET") return json({ servers: await host.localServers() });
  if (parts[0] !== "providers" || !parts[1]) return undefined;
  if (parts.length === 3 && parts[2] === "sign-in" && method === "POST") return json(await host.signIns.start(owner, parts[1], await payload<ConnectionChange>(request)), { status: 201 });
  if (parts[1] === "sign-in" && parts[2]) {
    if (parts.length === 3 && method === "GET") return json(host.signIns.get(owner, parts[2]));
    if (parts.length === 3 && method === "DELETE") return json(host.signIns.cancel(owner, parts[2]));
    if (parts.length === 4 && parts[3] === "code" && method === "POST") {
      const body = await payload<{ value?: unknown }>(request);
      return json(host.signIns.code(owner, parts[2], typeof body.value === "string" ? body.value : ""));
    }
  }
  if (parts.length === 3 && parts[2] === "account" && method === "DELETE") {
    const revocation = await host.signIns.signOut(parts[1], (await payload<ConnectionChange>(request)).connectionId);
    if (!host.providers.connections && host.settings.defaultModel?.provider === parts[1] && !host.providers.configured(parts[1])) await host.updateSettings({ defaultModel: undefined });
    return json({ ...(await settings(host)), revocation });
  }
  return undefined;
}
function clientTimeZone(request: Request) {
  if (!proactiveAgentEnabled()) return undefined;
  const zone = request.headers.get("x-openox-time-zone");
  if (zone === null) return undefined;
  if (zone.length > 100 || !/^[A-Za-z]/.test(zone) || !validTimeZone(zone)) throw new HTTPError(400, "Choose a valid user IANA time zone.");
  return zone;
}
async function conversationView(host: Host, id: number, relayed: boolean) {
  const target = !relayed && checkedQueueEnabled() ? host.queueTarget(id) : undefined;
  const profileView = await host.profile.view(id);
  const issue = modelIssue(profileView.error), last = profileView.messages.at(-1);
  const modelChanged = issue && !profileView.busy && last?.role === "assistant" && last.stopReason === "error" &&
    last.errorMessage === profileView.error && last.provider && last.model &&
    differentModel({ ...connectionSource(last.provider), modelId: last.model }, profileView.summary.model);
  if (host.providers.connections && richAnswersEnabled()) {
    for (const block of profileView.blocks) {
      if (!isObject(block) || !isObject(block.kind) || block.kind.type !== "agentContent" || block.kind.failure !== true) continue;
      const items = block.kind.items;
      if (!Array.isArray(items) || items.length !== 1 || !isObject(items[0])) continue;
      const issue = modelIssue(items[0].text);
      if (issue) block.kind.modelIssue = issue;
    }
  }
  // Decision 0098: the messages waiting for this chat, oldest first. Decision 0099: when the request now working began.
  const started = runSignalsEnabled() ? host.profile.runStartedAt(id) : undefined;
  // Decision 0307: the cards of work beside this chat. They don't hold it up.
  const cards = host.besideCards(id);
  // Decision 0303: for the lines that say what no longer asks.
  const allowed = await host.noLongerAsks().catch(() => undefined);
  // Decision 0120: a waiting message is "for the run" only while the run it was sent to is the one that works; one whose run ended unread waits like any message.
  const view = { ...profileView, modelIssue: issue, ...modelChanged ? { modelChanged: true } : {},
    ...sendWhileWorkingEnabled() ? { queued: host.queue.list(id).filter(item => !item.speech)
    .map(({ id: message, text, files, at, held, steer, checkedFor }) => ({ id: message, text, files, at, ...held ? { held: true as const } : {},
      ...held && checkedFor ? { manual: true as const } : {}, ...steer && steerRunEnabled() && steer === host.ownRun(id) ? { steer: true as const } : {} })) } : {},
    ...started !== undefined && profileView.busy ? { runStartedAt: started } : {},
    ...allowed ? { allowed } : {},
    ...cards.length ? { background: cards } : {},
    ...target && profileView.busy && !profileView.pendingPrompt && target === host.queueTarget(id) ? { queueTarget: target } : {},
    // Decision 0120: a message can go to this run, which is the person's own and works now, if the device reading the view could join it (one away from home cannot join a run that was started at home).
    ...host.steerRun(id, relayed) !== undefined ? { steerable: true as const } : {} };
  if (!proactiveAgentEnabled()) return view;
  const [todos, notices, watches] = await Promise.allSettled([host.profile.todos.list(), host.profile.inbox.list(), host.conversationWatches(id)]);
  let proactive: ProactiveConversation;
  if (todos.status === "fulfilled" && notices.status === "fulfilled") {
    if (watches.status === "rejected") host.logs.warning("schedules", `conversation watches unavailable: ${watches.reason instanceof Error ? watches.reason.message : String(watches.reason)}`);
    proactive = { status: "ready", todos: todos.value.filter(todo => todo.conversationId === id),
      notices: notices.value.notifications.filter(notice => noticeConversationID(notice.targetUrl) === id && noticeTask(notice.tag)),
      ...(watches.status === "fulfilled" && watches.value.length ? { watches: watches.value } : {}) };
  } else {
    for (const result of [todos, notices]) if (result.status === "rejected") host.logs.warning("notifications", `conversation projection unavailable: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    proactive = { status: "unavailable", message: "Conversation reminders and updates are unavailable. Existing messages are unchanged." };
  }
  return { ...view, proactive };
}
function bytes(request: Request, limit = fileLimit) {
  return bodyBytes(request, limit, limit === mediaLimit ? "Audio and video files are limited to 200 MB" : "Files are limited to 32 MiB");
}
const content = (data: Uint8Array, preserveBOM = false) => data.length <= textLimit && isUtf8(data)
  ? new TextDecoder("utf-8", { ignoreBOM: preserveBOM }).decode(data) : data;
export const uploadLimit = 1024 * 1024 * 1024;
async function upload(host: Host, request: Request, path: string, preserveBOM = false) {
  const body = bodyChunks(request, uploadLimit, "Files are limited to 1 GiB");
  try {
    const head: Uint8Array[] = [];
    let size = 0;
    while (size <= textLimit) {
      const next = await body.next();
      if (next.done) return await host.profile.writeFile(path, content(new Uint8Array(Bun.concatArrayBuffers(head)), preserveBOM));
      head.push(next.value);
      size += next.value.length;
    }
    return await host.profile.writeFileStream(path, (async function* () { yield* head; yield* body; })(), uploadLimit);
  } finally { await body.return(undefined); }
}
const parameter = (url: URL, name: string) => {
  const value = url.searchParams.get(name);
  if (value === null) throw new HTTPError(400, `Missing ${name}`);
  return value;
};
const conversationID = (value: string) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new HTTPError(404, "Conversation not found");
  return Number(value);
};
const safeName = (value: string) => {
  const name = basename(value.replaceAll("\\", "/")).replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!name || name === "." || name === ".." || new TextEncoder().encode(name).length > 200) throw new HTTPError(400, "Choose a shorter file name");
  return name;
};

async function availablePath(host: Host, directory: string, name: string) {
  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let index = 1; index < 1_000; index++) {
    const candidate = `${directory}/${index === 1 ? name : `${stem} (${index})${extension}`}`;
    const exists = /^(conversation\.json|turns\.jsonl)$/i.test(basename(candidate)) || await host.profile.statFile(candidate).then(() => true, () => false);
    if (!exists) return candidate;
  }
  throw new HTTPError(409, "Too many files with this name");
}

function fileResponse(path: string, data: Blob, size: number, download: boolean, range: string | null = null) {
  const extension = extname(path).toLowerCase();
  const name = basename(path);
  const disposition = download || !inline.has(extension) ? "attachment" : "inline";
  const headers = {
    "content-type": types[extension] ?? "application/octet-stream", "content-length": String(size), "accept-ranges": "bytes",
    "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "content-security-policy": "sandbox allow-scripts allow-popups allow-downloads; default-src 'unsafe-inline' data: blob:; img-src data: blob: 'self'",
    "cache-control": "no-store", "x-content-type-options": "nosniff",
  };
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!match || (!match[1] && !match[2])) return new Response(data, { headers });
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  return new Response(data.slice(start, end + 1), { status: 206, headers: { ...headers, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` } });
}

const tabID = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : undefined;
const pageHeaders = (policy: string) => ({ "content-type": "text/html; charset=utf-8", "content-security-policy": policy, "cache-control": "no-store",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });

/** Decision 0107 (2d-1): registered with `kept=1` when a full copy keeps Space pages, the worker answers the pages it's handed, under the policy kept with each,
 * and its fixed page under the frame policy for anything else at a /kept/ address. */
function pushWorker(url: URL) {
  const headers = { "content-type": "text/javascript; charset=utf-8", "service-worker-allowed": "/", "cache-control": "no-cache" };
  const file = Bun.file(join(import.meta.dir, "../web/push-worker.js"));
  if (!keptPagesEnabled() || url.searchParams.get("kept") !== "1") return new Response(file, { headers });
  return file.text().then(text => new Response(`const keptFixed = ${JSON.stringify({ page: keptPage, policy: framePolicy })};\n${text}`, { headers }));
}

/** Decision 0086 (CW-0): the iPhone app tells the Host its Apple push token and the key it opens the sealed text with; only this Host's paired device can register or remove its own phone. */
async function nativePushRoute(host: Host, nativePush: NativePush, request: Request, device: DeviceInfo) {
  if (request.method === "GET") return json({ devices: nativePush.tokensOf(device.id).length });
  if (request.method === "POST") {
    let registered;
    try { registered = readRegistration(await payload(request), device.id); } catch (error) { throw new HTTPError(400, error instanceof Error ? error.message : "Send the phone's push registration."); }
    await nativePush.register(registered);
    host.logs.info("push", `native registration by device=${device.id}`);
    return json({ ok: true });
  }
  if (request.method === "DELETE") {
    const body = await payload<{ token?: unknown }>(request);
    if (typeof body.token !== "string") throw new HTTPError(400, "Send the push token to remove.");
    await nativePush.unregister(body.token, device.id);
    return json({ ok: true });
  }
  return problem(404, "Not found");
}

/** Decision 0100: the hour after which a request the person made pauses and asks whether to keep going: one of five choices, saved with the Host's settings. */
async function runLimit(host: Host, request: Request) {
  if (request.method === "GET") return json({ minutes: host.settings.runLimitMinutes ?? defaultRunLimitMinutes });
  if (request.method === "PUT") {
    const body = await payload<{ minutes?: unknown }>(request);
    if (typeof body.minutes !== "number" || !(runLimitChoices as readonly number[]).includes(body.minutes)) throw new HTTPError(400, "Choose 30 minutes, 1 hour, 2 hours, 4 hours or 8 hours.");
    await host.updateSettings({ runLimitMinutes: body.minutes });
    return json({ minutes: body.minutes });
  }
  return problem(404, "Not found");
}

async function push(host: Host, request: Request, device: DeviceInfo) {
  const notifications = host.notifications;
  if (request.method === "GET") return json({ publicKey: notifications.publicKey, subscribed: notifications.subscribed(device.id) });
  if (request.method === "PUT") {
    await notifications.subscribe(device.id, await payload(request), request.headers.get("origin"));
    host.logs.info("notifications", `subscribed device=${device.id}`);
    return json({ publicKey: notifications.publicKey, subscribed: true });
  }
  if (request.method === "DELETE") {
    await notifications.unsubscribe(device.id);
    host.logs.info("notifications", `unsubscribed device=${device.id}`);
    return json({ publicKey: notifications.publicKey, subscribed: false });
  }
  return problem(404, "Not found");
}

function events(host: Host, request: Request, device: DeviceInfo, url: URL) {
  const encoder = new TextEncoder();
  const token = requestToken(request, host.browserCookieName);
  const tab = tabID(url.searchParams.get("tab"));
  const leave = tab ? host.notifications.connect(device.id, tab, url.searchParams.get("visible") === "1") : () => {};
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (chunk: string) => { if (open) { try { controller.enqueue(encoder.encode(chunk)); } catch { close(); } } };
      // Decision 0064: in the app shell the keep-alive is an event pages can hear, so a stream that went quiet (a Mac asleep, a half-open connection) is noticed.
      const ping = setInterval(() => send(appShellEnabled() ? "event: ping\ndata: {}\n\n" : ": keep-alive\n\n"), 20_000);
      const unsubscribe = host.subscribe(event => {
        // Decision 0105 (2a): a numbered change carries its number as the stream's own event ID.
        const { seq, ...data } = event;
        const id = seq !== undefined && host.changeLog ? `id: ${host.changeLog.current.log}.${seq}\n` : "";
        if (event.type === "devices") {
          // Decision 0054: the Computer page keeps its list of devices current.
          void host.devices.authenticate(token).then(current => {
            if (!current) close();
            else if (computerPageEnabled() || accessPanelsEnabled()) send(`${id}event: devices\ndata: {}\n\n`);
          });
          return;
        }
        send(`${id}event: ${event.type}\ndata: ${JSON.stringify(data)}\n\n`);
      });
      const close = () => {
        if (!open) return;
        open = false;
        clearInterval(ping);
        unsubscribe();
        leave();
        try { controller.close(); } catch {}
      };
      stop = close;
      request.signal.addEventListener("abort", close, { once: true });
      // Decision 0105 (2a): what changed since the number the page caught up to, or that it reads everything.
      const since = /^([0-9a-f-]{36})\.(\d{1,15})$/.exec(url.searchParams.get("since") ?? "");
      host.changeLog?.contentEpoch(host.contentEpoch);
      const feed = host.changeLog?.since(since?.[1], since ? Number(since[2]) : undefined);
      send(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ device: device.id, ...feed ? { feed } : {} })}\n\n`);
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

/** Decision 0105 (2a): what this Host's settings say, as a mark: what lasts across a start. A provider's check, a plan its check reported and a sign-in
 * found to need renewing are known only in memory, so they don't count (a device hears of them by their own settings events). Nothing secret is in the
 * settings a device reads, so nothing secret is in the mark. */
function settingsMark(body: Awaited<ReturnType<typeof settingsBody>>) {
  const providers = body.providers.map(({ status: _status, plan: _plan, ...provider }) => provider.account === "signInAgain" ? { ...provider, account: "signedIn" } : provider);
  return createHash("sha256").update(JSON.stringify({ ...body, providers })).digest("hex").slice(0, 32);
}
/** As the Host starts: settings that say something else than devices last read (a gate turned on or off, or an update that changes its features or
 * models) are a change in its change log, so a device catching up by difference reads them again. */
export async function noteSettings(host: Host) {
  if (!host.changeLog) return;
  try { host.changeLog.settingsAt(settingsMark(await settingsBody(host))); }
  catch (error) { host.logs.warning("changes", `the settings could not be marked: ${error instanceof Error ? error.message : String(error)}`); }
}
/** The settings, as a device is sent them: what devices last read is kept with the change log. */
async function settings(host: Host) {
  const body = await settingsBody(host);
  host.changeLog?.settingsSent(settingsMark(body));
  return body;
}

/** Decision 0314: without the gate nothing counts as removed. */
function arranged(host: Host) {
  const saved = host.settings.appNavigation;
  return saved ? tabRemovalEnabled() ? saved : { tabs: saved.tabs, others: saved.others } : null;
}

function workspaceSettings(host: Host) {
  const connections = host.providers.connections, effective = host.defaultModel(), stored = host.settings.defaultModel;
  return { host: { id: host.hostID, version: host.version, ...appShellEnabled() ? { platform: process.platform } : {} }, profile: host.settings.profile, storage: join(host.paths.profiles, host.settings.profile.id, "files"), contentEpoch: host.contentEpoch,
    // Decision 0107 (2d-1): the version of Space pages' bridge, so a device reads again a page it kept with another.
    ...(keptPagesEnabled() ? { pageBridge: host.pageBridge } : {}),
    ...(quietDiscoveryAvailable() ? { quietDiscovery: quietDiscoveryEnabled(host.settings) } : {}),
    ...(clearStatusEnabled() ? { showActivity: host.settings.showActivity === true } : {}),
    ...(museParityEnabled() ? { features: { museParity: true, ...(phoneHostEnabled() ? { phone: true, ...(host.away ? { away: host.away } : {}) } : {}), ...(browserJobsEnabled() ? { browserJobs: true } : {}), ...(agentPresenceEnabled() ? { agentPresence: true } : {}), ...(richAnswersEnabled() ? { recentChats: true, richPages: true } : {}), ...(folderAccessEnabled() ? { folders: true } : {}), ...(searchEnginesEnabled() ? { webSearch: true } : {}), ...(voiceInputEnabled() ? { voiceInput: true } : {}), ...(shoppingEnabled() ? { shopping: true } : {}), ...(multiBrowserEnabled() ? { multiBrowser: true } : {}), ...(nativeAppsEnabled() ? { nativeApps: true } : {}), ...(pairPageEnabled() ? { pairPage: true } : {}), ...(remoteControlEnabled() ? { remoteControl: true } : {}), ...(computerUseEnabled() ? { computerUse: true } : {}), ...(macUnlockEnabled() ? { macUnlock: true } : {}), ...(computerPageEnabled() ? { computerPage: true } : {}), ...(simpleComputerPageEnabled() ? { simpleComputerPage: true } : {}), ...(computerTakeOverEnabled() ? { computerTakeOver: true } : {}), ...(appShellEnabled() ? { appShell: true } : {}), ...(alwaysOnEnabled() ? { alwaysOn: true } : {}), ...(offlineCopyEnabled() ? { offlineCopy: true } : {}), ...(fullCopyEnabled() ? { fullCopy: true } : {}), ...(keptPagesEnabled() ? { keptPages: true } : {}), ...(keptWritesEnabled() ? { keptWrites: true } : {}), ...(fastOpenEnabled() ? { fastOpen: true } : {}), ...(offlineEditsEnabled() ? { offlineEdits: true, offlineMemory: true, offlineCards: true, offlineChats: true, offlineDeletes: true } : {}), globalSearch: true, goals: true, library: true, spaces: true, feed: true, ideas: true, identity: true, approvalHistory: true, approvalArchive: true, chatAttention: true, dataControls: true, permissions: true,
      // Decision 0082: connectors and saved passwords need a computer.
      ...(phoneHostEnabled() ? {} : { secureStore: true, connectors: true }),
      // Decision 0083: a computer that other devices' OpenOx can join, and (part 3b) This iPhone, which takes in a computer's copy.
      ...(combineEnabled() ? { combine: true } : {}),
      ...(personalInitiativeEnabled() ? { personalInitiative: true } : {}),
      ...(chatSettingsEnabled() ? { chatSettings: true } : {}),
      ...(promptClarityEnabled() ? { promptClarity: true } : {}),
      ...(uiPolishEnabled() ? { uiPolish: true } : {}),
      ...(desktopShellEnabled() ? { desktopShell: true } : {}),
      ...(safeSpaceEnabled() ? { safeSpace: true } : {}),
      ...(deviceContinuityEnabled() ? { deviceContinuity: true } : {}),
      ...(voiceSteerEnabled() ? { voiceSteer: true } : {}),
      ...(checkedTalkEnabled() ? { checkedTalk: true } : {}),
      ...(taskGrantsEnabled() ? { taskGrants: true } : {}),
      ...(liveTalkEnabled() ? { liveTalk: true } : {}),
      ...(webWatchTalkEnabled() ? { webWatchTalk: true } : {}),
      ...(feedPicturesEnabled() ? { feedPictures: true } : {}),
      ...(nativeSideChatsEnabled() ? { nativeSideChats: true } : {}),
      ...(nativeRerunsEnabled() ? { nativeReruns: true } : {}),
      ...(nativeRerunInputsEnabled() ? { nativeRerunInputs: true } : {}),
      ...(nativeReadAloudEnabled() ? { nativeReadAloud: true } : {}),
      ...(readingVoicesEnabled() ? { readingVoices: true } : {}),
      ...(notificationSettingsEnabled() ? { notificationSettings: true } : {}),
      ...(routineSettingsEnabled() ? { routineSettings: true } : {}),
      ...(browserSettingsEnabled() ? { browserSettings: true } : {}),
      ...(nativeChatServicesEnabled() ? { nativeChatServices: true } : {}),
      ...(nativeConnectorReviewEnabled() ? { nativeConnectorReview: true } : {}),
      ...(connectorSettingsEnabled() ? { connectorSettings: true } : {}),
      ...(storeSettingsEnabled() ? { storeSettings: true } : {}),
      ...(accessPanelsEnabled() ? { accessPanels: true } : {}),
      ...(dataSettingsEnabled() && !host.readOnly ? { dataSettings: true } : {}),
      ...(signOutReviewEnabled() && !host.readOnly ? { signOutReview: true } : {}),
      ...(setupSettingsEnabled() && !host.readOnly ? { setupSettings: true,
        ...host.usage && nativeModelSettingsEnabled() && connections ? { setupUsage: true } : {} } : {}),
      ...(nativeSkillSheetEnabled() ? { nativeSkillSheet: true } : {}),
      ...(nativeBrowserTasksEnabled() ? { nativeBrowserTasks: true } : {}),
      ...(nativeLinkPressEnabled() ? { nativeLinkPress: true } : {}),
      ...(localSpeechEnabled() ? { localSpeech: true } : {}),
      ...(proactiveAgentEnabled() ? { proactiveAgent: true } : {}), ...(clearStatusEnabled() ? { clearStatus: true } : {}), ...(tabRemovalEnabled() ? { tabRemoval: true } : {}), ...(oneVoiceEnabled() ? { oneVoice: true } : {}), ...(messageGrantsEnabled() ? { plainAnswers: true } : {}), ...(nonblockingHandoffsEnabled() ? { handoffs: true } : {}), ...(sendWhileWorkingEnabled() ? { sendWhileWorking: true } : {}), ...(steerRunEnabled() ? { steerRun: true } : {}), ...(runSignalsEnabled() ? { runSignals: true } : {}), ...(runLimitsEnabled() ? { runLimits: true } : {}), ...(host.commands ? { runCard: true } : {}), ...(host.commands && runChangesEnabled() && host.folderChanges ? { runChanges: true } : {}), ...(host.commands && reviewCardEnabled() && host.folderChanges ? { reviewCard: true } : {}), ...(host.commands && reviewKeepEnabled() && host.folderChanges ? { reviewKeep: true } : {}), ...(codingAskEnabled() ? { codingAsk: true } : {}), ...(chatApprovalEnabled() && host.chatApprovals ? { approveChat: true } : {}) } } : {}),
    ...(appShellEnabled() ? { appNavigation: arranged(host) } : {}),
    ...(providerSignInEnabled() ? { providerSignIn: true } : {}),
    ...(modelChoiceEnabled() ? { modelChoice: true } : {}),
    ...(connections ? { modelConnections: true, ...(!effective && stored ? { unavailableDefault: {
      provider: stored.provider, modelId: stored.modelId, connectionId: stored.connectionId, thinkingLevel: stored.thinkingLevel } } : {}) } : {}),
    ...(proactiveMessagesEnabled() ? { proactiveMessages: true } : {}),
    ...(host.usage ? { modelUsage: true } : {}),
    defaultModel: effective ?? null };
}

async function settingsBody(host: Host) {
  const connections = host.providers.connections;
  return { ...workspaceSettings(host), providers: host.providers.catalog(), custom: host.settings.custom ?? null,
    customKey: host.providers.hasKey(customProviderID, connections?.sole(customProviderID)?.id),
    machines: localMachines(host.settings).map(machine => {
      const connection = connections?.sole(machine.id);
      return { id: machine.id, connectionId: connection?.id, name: machine.name ?? null, baseUrl: machine.baseUrl, models: machine.models, images: !!machine.images,
        hasKey: host.providers.hasKey(machine.id, connection?.id) };
    }) };
}

/** The text the respond route gives a card as the person's answer, as the card reads it (`Profile.respond` trims it). A number or a list becomes text here, so the relay's refusals compare this and not the raw value in the request (decision 0119). */
const answerText = (answer: unknown) => String(answer ?? "").trim();

const directSideChats = (request: Request) => nativeSideChatsEnabled() && !requestChannels.has(request) &&
  sameOrigin(request) && encryptedTransport(request);

function validChatReview(review?: SideReview): review is SideReview {
  const scope = review?.scope;
  return !!scope && Object.keys(review).length === 3 && Object.keys(scope).length === 3 &&
    typeof scope.device === "string" && typeof scope.connection === "string" && Number.isSafeInteger(scope.epoch) &&
    Number.isSafeInteger(review.id) && typeof review.revision === "string" && /^[a-f0-9]{64}$/.test(review.revision);
}

async function checkChatCaller(host: Host, request: Request, owner: string, scope: SideReview["scope"]) {
  const device = await host.devices.authenticate(requestToken(request, host.browserCookieName));
  if (request.signal.aborted || !directSideChats(request) || device?.id !== owner || scope.device !== owner ||
    scope.connection !== host.profile.id || scope.epoch !== host.contentEpoch) {
    throw new HTTPError(409, "This Side chat belongs to a different workspace. Review it again.");
  }
}

async function turnAction(host: Host, request: Request, url: URL, parts: string[], id: number, owner: string) {
  const rerun = parts[1] === "reruns", enabled = rerun ? nativeRerunsEnabled : nativeBranchesEnabled;
  if (!enabled() || url.search || !Number.isSafeInteger(id)) throw new HTTPError(404, "Not found");
  if (!directSideChats(request)) throw new HTTPError(403, "Use a direct paired workspace for this action.");
  if (request.method === "GET" && parts.length === 3 && queueID(parts[2])) {
    const result = rerun ? host.rerunReceipt(id, owner, parts[2]) : host.branchReceipt(id, owner, parts[2]);
    if (!result) throw new HTTPError(404, "Conversation result unavailable.");
    return json(result);
  }
  if (request.method !== "POST" || parts.length !== 2) throw new HTTPError(404, "Not found");
  const body = rerun ? await payload<{ choice: TurnChoice; text?: string }>(request, messageActionLimits.messageBodyBytes) : undefined;
  const choice = rerun ? body?.choice : await payload<TurnChoice>(request, 4096), key = request.headers.get("idempotency-key");
  if (!queueID(key) || !choice || !validChatReview(choice.review) || Object.keys(choice).length !== 3 ||
      !Number.isSafeInteger(choice.entry) || choice.entry < 0 || typeof choice.source !== "string" || choice.source.length > 80 ||
      body && Object.keys(body).some(name => name !== "choice" && name !== "text")) {
    throw new HTTPError(400, "Choose an original conversation turn.");
  }
  if (body?.text !== undefined && (typeof body.text !== "string" || !body.text.trim() || body.text.length > 100_000 || !body.text.isWellFormed())) {
    throw new HTTPError(400, "Write a message of up to 100,000 characters.");
  }
  const verify = async () => {
    await checkChatCaller(host, request, owner, choice.review.scope);
    if (!enabled() || choice.review.id !== id) throw new HTTPError(409, "Review the original chat again.");
  };
  const zone = rerun ? clientTimeZone(request) : undefined;
  const { result, status } = rerun ? await host.rerunChat(id, choice, key, body?.text, verify, async (created, expectedModel) => {
    const accepted = await messageSubmission(host, request, created.id,
      { text: created.text, attachments: created.files, expectedModel, requestId: key }, owner, zone, undefined,
      () => enabled() && (!created.retained || nativeRerunInputsEnabled()) && !request.signal.aborted && host.contentEpoch === choice.review.scope.epoch,
      created.retained);
    if (accepted.status !== 202) throw new HTTPError(503, "Check the original submission.");
  }) : await host.branchChat(id, choice, key, verify);
  return json(result, { status });
}

async function archivedChats(host: Host, request: Request, url: URL, owner: string, id?: number) {
  if (!dataSettingsEnabled() || request.method !== "GET") throw new HTTPError(404, "Not found");
  if (url.search || id !== undefined && !Number.isSafeInteger(id)) throw new HTTPError(400, "Choose an archived chat.");
  if (!directSideChats(request)) throw new HTTPError(403, "Use the direct paired workspace.");
  const scope = { device: owner, connection: host.profile.id, epoch: host.contentEpoch };
  if (id !== undefined) {
    const row = await host.profile.summary(id);
    await checkChatCaller(host, request, owner, scope);
    if (row.mainChat || row.temporary || row.background || !dataSettingsEnabled()) throw new HTTPError(404, "Chat unavailable.");
    return json({ id, scope, archived: row.archived === true });
  }
  const items = [];
  let cursor, pages = 0;
  do {
    if (++pages > 100 || request.signal.aborted) throw new HTTPError(503, "Could not read the complete archive.");
    const page = await host.profile.list(100, cursor);
    for (const row of page.items) {
      if (!row.archived || row.mainChat || row.temporary || row.background) continue;
      if (items.length >= 500 || row.title.length > 4096) throw new HTTPError(413, "The complete archive exceeds the review limit.");
      items.push({ id: row.id, title: row.title, createdAt: row.createdAt, lastActivity: row.lastActivity, review: host.sideReview(row, owner, true) });
    }
    cursor = page.next;
  } while (cursor);
  await checkChatCaller(host, request, owner, scope);
  if (!dataSettingsEnabled() || new Set(items.map(row => row.id)).size !== items.length) throw new HTTPError(409, "Review the archive again.");
  items.sort((a, b) => (b.lastActivity ?? b.createdAt) - (a.lastActivity ?? a.createdAt) || b.id - a.id);
  return json({ scope, items });
}

async function changeSideChat(host: Host, request: Request, url: URL, id: number, owner: string, fromArchive = false) {
  if (!nativeSideChatsEnabled() || !["PATCH", "DELETE"].includes(request.method)) throw new HTTPError(404, "Not found");
  if (fromArchive && !dataSettingsEnabled()) throw new HTTPError(404, "Not found");
  if (!directSideChats(request)) throw new HTTPError(403, "Use a direct paired workspace to edit a Side chat.");
  const invalid = () => new HTTPError(400, "Choose one change to the reviewed Side chat.");
  const body = await payload<{ review?: SideReview; title?: unknown; favorite?: unknown; archived?: unknown; confirm?: unknown }>(request, 4096);
  const review = body?.review;
  if (url.search || !Number.isSafeInteger(id) || !validChatReview(review) || Object.keys(body).length !== 2) throw invalid();
  let change: SideChange;
  if (request.method === "DELETE") {
    if (body.confirm !== true) throw invalid();
    change = { deleted: true };
  } else if (fromArchive) {
    if (body.archived !== false) throw invalid();
    change = { archived: false };
  } else if (typeof body.title === "string" && body.title.trim() && body.title.length <= 200 && body.title.isWellFormed()) {
    change = { title: body.title.trim() };
  } else if (typeof body.favorite === "boolean") change = { favorite: body.favorite };
  else if (body.archived === true) change = { archived: true };
  else throw invalid();
  return json(await host.changeSideChat(id, review, change, () => checkChatCaller(host, request, owner, review.scope), fromArchive));
}

async function conversations(host: Host, request: Request, url: URL, parts: string[], owner: string) {
  const method = request.method;
  if (parts.length === 1 && parts[0] === "archived") return archivedChats(host, request, url, owner);
  if (parts.length === 1 && parts[0] === "main" && museParityEnabled()) {
    try {
      if (method === "GET") return json({ id: (await host.profile.mainConversation()).id });
      if (method === "POST") {
        const body = await payload<{ model?: unknown } | null>(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "model")) {
          throw new HTTPError(400, "Send a Main chat request with only an optional model.");
        }
        const expectedModel = body.model === undefined ? undefined : host.providers.validChoice(body.model);
        const result = await host.profile.mainConversation({ createWith: expectedModel ?? host.defaultModel(), expectedModel });
        if (result.id === null) throw new HTTPError(409, "Add a model provider in Settings before starting Main chat", "model_missing");
        if (result.created) host.logs.info("conversation", `main created conversation=${result.id}`);
        return json({ id: result.id }, { status: result.created ? 201 : 200 });
      }
      throw new HTTPError(404, "Not found");
    } catch (error) {
      if (error instanceof OxError) throw new HTTPError(error.code === "conflict" ? 409 : 503, error.message);
      throw error;
    }
  }
  if (parts.length === 0) {
    if (method === "GET") {
      const items = [];
      let cursor;
      do { const page = await host.profile.list(100, cursor); items.push(...page.items); cursor = page.next; } while (cursor && items.length < 500);
      if (url.searchParams.get("native") === "1" && directSideChats(request)) {
        return json({ items: items.map(row => ({ ...row, sideActions: host.sideReview(row, owner) })) });
      }
      return json({ items });
    }
    if (method === "POST") {
      const body = await payload<{ model?: unknown; temporary?: unknown }>(request);
      const selected = host.providers.connections ? body.model !== undefined : !!body.model;
      const choice = selected ? host.providers.validChoice(body.model) : host.defaultModel();
      if (!choice) throw new HTTPError(409, "Add a model provider in Settings before starting a conversation", "model_missing");
      return json({ id: await host.profile.create(choice, { temporary: body.temporary === true }) }, { status: 201 });
    }
  }
  if (parts[0] === "import") {
    const token = parts[1];
    if (parts.length === 1 && method === "POST") {
      const data = await bodyBytes(request, conversationPackageLimits.archive, "Conversation packages are limited to 128 MiB");
      return json(stageConversationPackage(readConversationPackage(data)));
    }
    if (token && parts.length === 2 && method === "POST") {
      const choice = host.defaultModel();
      if (!choice) throw new HTTPError(409, "Add a model provider in Settings before starting a conversation", "model_missing");
      const value = takeConversationPackage(token);
      const id = await host.profile.adopt({ choice, title: packageTitle(value.header.title), files: [...value.artifacts].map(([name, data]) => ({ name, data })),
        messages: folder => packageMessages(value.turns, folder) });
      host.logs.info("conversation", `import conversation=${id} turns=${value.turns.length} files=${value.artifacts.size}`);
      return json({ id }, { status: 201 });
    }
    if (token && parts.length === 2 && method === "DELETE") { discardConversationPackage(token); return json({ discarded: true }); }
    throw new HTTPError(404, "Not found");
  }
  const id = conversationID(parts[0]!);
  const action = parts[1];
  if (action === "archived" && parts.length === 2) return method === "GET" ? archivedChats(host, request, url, owner, id)
    : changeSideChat(host, request, url, id, owner, true);
  if (action === "side" && parts.length === 2) return changeSideChat(host, request, url, id, owner);
  if (action === "branches" || action === "reruns") return turnAction(host, request, url, parts, id, owner);
  const relayed = requestChannels.has(request);
  // Decisions 0118 and 0119: "Approve for this chat" and "Always approve" are given at home or at the computer, as a permission is changed (the relay refuses that too), and not through the relay. They are refused before the chat is marked as
  // relay work, as nothing was answered: the card goes on waiting for an answer at home. What is compared is what the card will read, as the respond route below gives it to the card, so a list or a space around the text does not get past.
  // The body is read once and kept for the route below, not cloned: a cloned stream cannot be cancelled until both copies are, so an answer that is too large and arrives in chunks would keep the request waiting.
  let relayedAnswer: { promptId?: unknown; answer?: unknown; values?: unknown; cancel?: unknown } | undefined;
  if (relayed && method === "POST" && action === "respond") {
    relayedAnswer = await payload<{ promptId?: unknown; answer?: unknown; values?: unknown; cancel?: unknown }>(request);
    const card = String(relayedAnswer?.promptId ?? ""), action = host.profile.waitingCard(host.cardChat(id, card), card)?.action;
    if (action === windowImageAction) throw new HTTPError(403, "Answer the window request from the original paired workspace.");
    if (action === folderRequestAction)
      throw new HTTPError(403, "Answer the folder request from a direct paired workspace.");
    const answer = answerText(relayedAnswer?.answer);
    if (answer === alwaysApproveAnswer || chatApprovalEnabled() && answer === chatApprovalAnswer) throw new HTTPError(403, `${answer} can't be given from this connection. Answer at home or at the computer.`);
  }
  // Decision 0084: what the person sends through the relay (a message, an answered card, an edited message run again) makes this chat's work relay work, which cannot use the computer;
  // a message they send at home or at the computer makes it their own again once it is accepted (below). Opening, reading, renaming or stopping a chat does neither. Only a chat that
  // exists is marked, so requests for numbers that are not chats mark nothing and cannot push a real mark out.
  const markRelay = async () => {
    // Decision 0307: a card of work beside the chat makes that work relay work, not what the person asks for in the chat.
    const card = String(relayedAnswer?.promptId ?? ""), chat = action === "respond" ? host.cardChat(id, card) : id;
    // One that has gone meanwhile was the background's as well as the chat's: nothing is answered, so nothing is marked.
    if (action === "respond" && backgroundAgentEnabled() && host.profile.pendingPrompt(chat)?.id !== card) return;
    if (relayed && !host.relayChats.has(chat) && await host.profile.summary(chat).then(() => true, () => false)) host.relayChats.add(chat);
  };
  if (method === "POST" && (action === "messages" || action === "rerun" || action === "respond")) await markRelay();
  if (["message-source", "reactions", "submissions"].includes(action ?? "")) return messageActionRoute(host, request, url, id, parts.slice(1), owner);
  if (method === "GET" && action === "export" && parts.length === 2) {
    if (host.profile.busy(id)) throw new HTTPError(409, "This conversation is still working");
    const { title, archive } = await exportConversation(host, id);
    const name = `${Array.from(title.toWellFormed().replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")).slice(0, 100).join("").trim() || "Conversation"}.conversation`;
    host.logs.info("conversation", `export conversation=${id} bytes=${archive.length}`);
    return new Response(archive, { headers: { "content-type": conversationPackageType, "cache-control": "no-store",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}` } });
  }
  // Decision 0103: what the agent's commands in this chat are doing, for the Run card.
  if (action === "commands" && parts.length === 2 && method === "GET" && host.commands) {
    await host.profile.summary(id);
    // Decision 0118: with the gate on, the shared folders in which the chat's commands are approved for the chat.
    return json({ ...host.commands.list(id), ...chatApprovalEnabled() && host.chatApprovals ? { approved: host.chatApprovals.list(id) } : {} });
  }
  // Decision 0118: "Ask again", in the Commands sheet: the approval for this chat ends, for one shared folder (`?folder=<its id>`) or for all of them; how many ended.
  if (action === "commands" && parts.length === 3 && parts[2] === "approval" && method === "DELETE" && host.commands && chatApprovalEnabled() && host.chatApprovals) {
    await host.profile.summary(id);
    return json({ ended: host.chatApprovals.end(id, url.searchParams.get("folder") ?? undefined) });
  }
  // Decision 0108: what the agent changed in the shared git folders this chat's commands ran in, for the Changes sheet: read when asked and kept nowhere.
  if (action === "changes" && method === "GET" && (parts.length === 2 || parts.length === 3 && parts[2] === "diff") && host.commands && runChangesEnabled() && host.folderChanges) {
    await host.profile.summary(id);
    if (parts.length === 2) return json(await host.folderChanges.list(id));
    // Decision 0111 (OPENOX_CHANGES_COMMITTED): the repository inside the share and the group the file is in; without the gate the parameters are not read.
    const repository = changesCommittedEnabled() ? { inside: url.searchParams.get("inside") ?? "", scope: url.searchParams.get("scope") ?? "uncommitted" } : undefined;
    return json(await host.folderChanges.diff(id, url.searchParams.get("folder") ?? "", url.searchParams.get("path") ?? "", repository));
  }
  // Decision 0113 (OPENOX_REVIEW_CARD): the changes a review card keeps, read when asked and kept nowhere. A card that is not this chat's is not found.
  if (action === "review" && reviewCardEnabled() && method === "GET" && host.commands && host.folderChanges && /^[1-9]\d*$/.test(parts[2] ?? "")
    && (parts.length === 4 && parts[3] === "changes" || parts.length === 5 && parts[3] === "changes" && parts[4] === "diff")) {
    await host.profile.summary(id);
    const found = (await host.profile.reviewCards(id)).find(item => item.entry === Number(parts[2]));
    if (!found) throw new HTTPError(404, "That review isn't in this chat");
    const range = url.searchParams.get("range") ?? "request";
    if (range !== "request" && range !== "branch") throw new HTTPError(400, "Choose the range request or branch");
    if (parts.length === 4) return json(await host.folderChanges.review(found.card.repos, range));
    return json(await host.folderChanges.reviewDiff(found.card.repos, url.searchParams.get("folder") ?? "", url.searchParams.get("path") ?? "", { inside: url.searchParams.get("inside") ?? "", scope: url.searchParams.get("scope") ?? "uncommitted", range }));
  }
  // Decision 0113 §5: a picture the Host took for a card, served only while its bytes are the ones the Host saved: one the agent has written over since is not found.
  if (action === "review" && reviewCardEnabled() && method === "GET" && parts.length === 5 && parts[3] === "picture" && /^[1-9]\d*$/.test(parts[2] ?? "") && /^(0|[1-9]\d*)$/.test(parts[4] ?? "")) {
    await host.profile.summary(id);
    const found = (await host.profile.reviewCards(id)).find(item => item.entry === Number(parts[2]));
    const kept = found && !found.card.quiet ? reviewSeenOf(found.card)[Number(parts[4])] : undefined;
    if (!kept) throw new HTTPError(404, "That picture isn't on this review");
    const bytes = await host.pictureBytes(id, kept.path);
    if (!bytes || hashOf(bytes) !== kept.sha) throw new HTTPError(404, "That picture is no longer as it was taken");
    return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" } });
  }
  // Decision 0113: the person's answer to a review card, once: Approve (a comment stays on the card), Request changes (the comments go to the chat as the person's message) or Skip.
  if (action === "review" && reviewCardEnabled() && method === "POST" && parts.length === 3 && /^[1-9]\d*$/.test(parts[2] ?? "") && host.commands) {
    await host.profile.summary(id);
    const body = await payload<{ verdict?: unknown; comment?: unknown; comments?: unknown }>(request, 64 * 1024);
    const verdict = body.verdict;
    if (verdict !== "approved" && verdict !== "changes" && verdict !== "skipped") throw new HTTPError(400, "Choose approved, changes or skipped");
    if (body.comment !== undefined && typeof body.comment !== "string") throw new HTTPError(400, "A comment is text");
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    if (comment.length > reviewLimits.comment) throw new HTTPError(413, "A comment is limited to 4,000 characters");
    const comments = reviewFileComments(body.comments);
    if (verdict === "changes" && !comment && !comments.length) throw new HTTPError(400, "Say what should change");
    const entry = Number(parts[2]);
    const found = (await host.profile.reviewCards(id)).find(item => item.entry === entry);
    if (!found) throw new HTTPError(404, "That review isn't in this chat");
    if (found.answer) throw new HTTPError(409, "This review was answered already");
    if (found.card.quiet) throw new HTTPError(409, "This card asks nothing");
    if (verdict === "changes") {
      if (host.profile.busy(id)) throw new HTTPError(409, "This conversation is still working");
      // Before anything is recorded: a follow-up that cannot start (no model for this chat) leaves the card open and the words with the person.
      await host.profile.ready(id);
    }
    const kept = verdict === "skipped" ? {} : { ...comment ? { comment } : {}, ...verdict === "changes" && comments.length ? { comments } : {} };
    const recorded = await host.profile.reviewAnswer(id, entry, { verdict, ...kept });
    if (recorded.state !== "recorded") throw new HTTPError(recorded.state === "missing" ? 404 : 409, recorded.state === "missing" ? "That review isn't in this chat" : "This review was answered already");
    if (verdict === "changes") {
      const text = reviewMessage(found.card, comment, comments);
      // Decision 0084: the words reach the agent as the person's own message. Sent through the relay the chat's work is relay work (no commands, no computer); sent at home the chat is theirs again.
      if (relayed) host.relayChats.add(id); else host.relayChats.delete(id);
      host.logs.info("conversation", `review changes conversation=${id} characters=${text.length} files=${comments.length}`);
      // Decision 0114: what the person approved for this request's task goes to the follow-up their answer starts.
      const followUp = crypto.randomUUID();
      if (reviewCarryEnabled() && host.carryApprovals(id, found.card.request, followUp)) host.logs.info("conversation", `review changes carries the approval conversation=${id}`);
      host.submit(id, text, [], undefined, followUp, undefined, undefined, clientTimeZone(request)).then(result => {
        if (result.outcome === "failed") host.logs.warning("conversation", `run failed conversation=${id}: ${result.error}`);
      }, error => host.logs.error("conversation", `run error conversation=${id}: ${error instanceof Error ? error.message : String(error)}`));
    }
    const { at, comment: said, comments: filed } = recorded.answer;
    return json({ answer: { verdict, at, ...said ? { comment: said } : {}, ...filed?.length ? { comments: filed.length } : {} } });
  }
  // Decision 0115 (OPENOX_REVIEW_KEEP): what Keep on main would do for an approved card, read when asked and kept nowhere (GET), and the move itself, by the person's tap (POST, with where main stood when they looked). Not through the relay.
  if (action === "review" && reviewKeepEnabled() && (method === "GET" || method === "POST") && parts.length === 4 && parts[3] === "keep" && /^[1-9]\d*$/.test(parts[2] ?? "") && host.commands && host.folderChanges) {
    await host.profile.summary(id);
    const entry = Number(parts[2]), reader = host.folderChanges;
    const found = (await host.profile.reviewCards(id)).find(item => item.entry === entry);
    if (!found) throw new HTTPError(404, "That review isn't in this chat");
    // What the card says rules it out, before git is asked anything: already kept, quiet, not approved (a deliberate yes comes first), or not finished work.
    if (found.kept) throw keepRefusal("kept");
    if (found.card.quiet) throw keepRefusal("quiet");
    if (found.answer?.verdict !== "approved") throw keepRefusal("not_approved");
    if (found.card.outcome !== "completed") throw keepRefusal("unfinished");
    if (method === "GET") {
      const plan = await reader.keepPlan(found.card.repos);
      return json(plan.state === "blocked" ? { ...plan, message: keepMessages[plan.reason] } : plan);
    }
    const body = await payload<{ from?: unknown }>(request, 4 * 1024);
    const from = body.from;
    if (typeof from !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(from)) throw new HTTPError(400, "Say where main stood when you looked");
    const result = await host.profile.reviewKeep(id, entry, () => reader.keepMove(found.card.repos, from));
    if (result.state === "missing") throw new HTTPError(404, "That review isn't in this chat");
    if (result.state === "kept") throw keepRefusal("kept");
    if (result.state === "unapproved") throw keepRefusal("not_approved");
    host.logs.info("conversation", `review kept conversation=${id} main=${result.kept.main} commits=${result.kept.commits}`);
    return json({ kept: { at: result.kept.at, main: result.kept.main, commits: result.kept.commits } });
  }
  if (!action) {
    if (method === "GET") {
      const original = await conversationView(host, id, relayed);
      const native = url.searchParams.get("native") === "1";
      const side = (native || url.searchParams.get("side") === "1") && directSideChats(request);
      const view = { ...original, ...native && canSendNativeReply(request) ? { nativeReplies: true } : {},
        ...side && nativeBranchesEnabled() ? { nativeBranches: host.turnReview(original, owner, "branch") } : {},
        ...side && nativeRerunsEnabled() ? { nativeReruns: host.turnReview(original, owner, "rerun") } : {},
        ...side ? { summary: { ...original.summary, sideActions: host.sideReview(original.summary, owner) } } : {} };
      // Decision 0105: the page asks for its view without the messages list it never reads; every other caller gets the whole view.
      if (fastOpenEnabled() && request.headers.get("x-openox-view") === "page") { const { messages: _, ...page } = view; return json(page); }
      return json(view);
    }
    if (method === "PATCH") {
      const body = await payload<{ title?: unknown; model?: unknown; recall?: unknown; favorite?: unknown; archived?: unknown }>(request);
      // Decision 0062: Pin and Archive, from the app shell's side chat menu; recall, from the chat menu with rich answers.
      const unavailable = chatChangeUnavailable(body);
      if (unavailable) throw new HTTPError(400, unavailable);
      if ((body.favorite !== undefined && typeof body.favorite !== "boolean") || (body.archived !== undefined && typeof body.archived !== "boolean")) {
        throw new HTTPError(400, "Send favorite and archived as true or false.");
      }
      if (body.recall !== undefined && typeof body.recall !== "boolean") throw new HTTPError(400, "Recent chats aren't used on this Host.");
      return json(await host.updateChat(id, { ...typeof body.title === "string" ? { title: body.title } : {}, ...body.model ? { model: body.model } : {},
        ...typeof body.favorite === "boolean" ? { favorite: body.favorite } : {}, ...typeof body.archived === "boolean" ? { archived: body.archived } : {},
        ...typeof body.recall === "boolean" ? { recall: body.recall } : {} }));
    }
    if (method === "DELETE") { await host.deleteChat(id); return json({ deleted: true }); }
  }
  if (method === "POST" && action === "messages") {
    const timeZone = clientTimeZone(request);
    const body = await payload<{ text?: unknown; attachments?: unknown; skill?: unknown; reply?: unknown; afterMessage?: unknown; requestId?: unknown; expectedModel?: unknown; queue?: unknown; steer?: unknown }>(request,
      museParityEnabled() ? messageActionLimits.messageBodyBytes : undefined);
    // The request was handled from its headers on, and its body may have come later, after a message at home made the chat the person's own: a message from away marks the chat when it arrives.
    if (body?.expectedModel === undefined) await markRelay();
    if (body && typeof body === "object" && (body.reply !== undefined || body.afterMessage !== undefined || body.requestId !== undefined || body.expectedModel !== undefined)) {
      return messageSubmission(host, request, id, body, owner, timeZone, () => {
        if (!relayed) host.ownChat(id);
        else if (body.expectedModel !== undefined) host.relayChats.add(id);
      });
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const attachments = Array.isArray(body.attachments) ? body.attachments.filter((path): path is string => typeof path === "string").slice(0, 10) : [];
    if (body.skill !== undefined && typeof body.skill !== "string") throw new HTTPError(400, "Choose a skill");
    if (!text && !attachments.length && body.skill === undefined) throw new HTTPError(400, "Write a message or attach a file");
    if (text.length > 100_000) throw new HTTPError(413, "Messages are limited to 100,000 characters");
    // Decision 0098: with the gate, a message that names itself (`queue`) to a working chat waits and goes next, as the person's own message; the same request again is the same message.
    if (sendWhileWorkingEnabled() && body.queue !== undefined && !queueID(body.queue)) throw new HTTPError(400, "Choose a valid message id.");
    const queueing = sendWhileWorkingEnabled() && queueID(body.queue) && body.skill === undefined ? body.queue : undefined;
    const route = queueing && modelRoutePinEnabled() && !host.queue.known(queueing) ? await host.queueRoute(id) : undefined;
    if (queueing && host.queue.known(queueing)) return json({ accepted: true, ...host.queue.get(queueing) ? { queued: { id: queueing } } : {} }, { status: 202 });
    if (host.profile.busy(id)) {
      if (queueing && !host.queue.damaged) {
        if (host.queue.full(id)) throw new HTTPError(409, "Too many messages are waiting for this chat.");
        // Decision 0120: a message that asks to go to the run is marked for it when the run is the person's own and the relay's rule allows it (words from away join only a run that began as relay work); otherwise it waits like any message.
        const run = body.steer === true ? host.steerRun(id, relayed) : undefined;
        host.queueMessage(id, { id: queueing, text, files: attachments, ...timeZone ? { zone: timeZone } : {}, relayed, route, ...run ? { steer: run } : {} });
        host.logs.info("conversation", `queue conversation=${id} characters=${text.length} attachments=${attachments.length}${run ? " steer=1" : ""}`);
        return json({ accepted: true, queued: { id: queueing }, ...run ? { steer: true as const } : {} }, { status: 202 });
      }
      throw new HTTPError(409, "This conversation is still working");
    }
    await host.profile.ready(id);
    let content = text || "Please review the attached files.", origin: { skill: string; argument: string } | undefined;
    if (typeof body.skill === "string") {
      const skill = await host.invokeSkill(body.skill, id);
      if (!skill) throw new HTTPError(404, "Skill not found");
      content = text ? `${skill.instructions}\n\n${text}` : skill.instructions;
      origin = { skill: skill.name, argument: text };
    }
    host.logs.info("conversation", `send conversation=${id} characters=${text.length} attachments=${attachments.length}${origin ? ` skill=${origin.skill}` : ""}`);
    // The message was accepted: at home it is the person's own words, and the chat is theirs again.
    if (!relayed) host.relayChats.delete(id);
    // Its name is kept only from here: a request that failed before this point can be made again with the same name.
    if (queueing) host.queue.remember(queueing);
    const run = (computerPlansEnabled() || voiceSteerEnabled()) && !relayed && !queueing && !origin ? host.submitDirect(id, content, attachments, timeZone, owner,
      sameOrigin(request) && encryptedTransport(request))
      : host.submit(id, content, attachments, origin, undefined, undefined, undefined, timeZone);
    run.then(result => {
      if (result.outcome === "failed") host.logs.warning("conversation", `run failed conversation=${id}: ${result.error}`);
    }, error => {
      // Another start got in between the check and the send: a message that named itself goes into the line instead of being dropped after its 202.
      if (queueing && /already working/i.test(error instanceof Error ? error.message : String(error)) && !host.queue.damaged && !host.queue.full(id)) {
        host.logs.warning("queue", `a message found conversation=${id} busy as it started; it waits in line`);
        host.queue.forget(queueing);
        host.queueMessage(id, { id: queueing, text, files: attachments, ...timeZone ? { zone: timeZone } : {}, relayed, route });
      } else {
        if (queueing) host.queue.forget(queueing);
        host.logs.error("conversation", `run error conversation=${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return json({ accepted: true }, { status: 202 });
  }
  // Decision 0098: the messages waiting for a working chat. Take one back (Cancel), or the held ones after a stop; the gate off answers as for any unknown route.
  if (action === "queued" && sendWhileWorkingEnabled()) {
    if (method === "POST" && parts.length === 2 && checkedQueueEnabled()) {
      if (relayed) throw new HTTPError(403, "Sending to a specific task requires a direct workspace connection.");
      return enqueueForTask(host, request, id, clientTimeZone(request));
    }
    if (method === "DELETE" && parts.length === 3) {
      // A message that is still waiting, or one taken back a moment ago whose answer may have been lost (the same words again).
      const waiting = host.queue.get(parts[2]!), item = waiting ?? host.queue.cancelledItem(parts[2]!, owner);
      if (!item || item.speech || item.chat !== id) throw new HTTPError(404, "This message is no longer waiting.");
      if (waiting) {
        if (!host.queue.cancel(item.id, owner)) throw new HTTPError(409, "This message is being delivered. Refresh the conversation.");
        host.changed(id);
      }
      return json({ text: item.text, files: item.files });
    }
    if (method === "POST" && parts.length === 3 && parts[2] === "take") {
      const items = host.queue.takeHeld(id);
      if (items.length) host.changed(id);
      return json({ items: items.map(item => ({ text: item.text, files: item.files })) });
    }
  }
  if (method === "POST" && (action === "branch" || action === "rerun")) {
    const body = await payload<{ entry?: unknown; text?: unknown }>(request);
    if (typeof body.entry !== "number" || !Number.isSafeInteger(body.entry) || body.entry < 0) throw new HTTPError(400, "Choose a message");
    if (body.text !== undefined && (typeof body.text !== "string" || body.text.length > 100_000)) throw new HTTPError(400, "Messages are limited to 100,000 characters");
    if (host.profile.busy(id)) throw new HTTPError(409, "This conversation is still working");
    if (action === "branch") {
      const created = await host.profile.branch(id, body.entry);
      // A chat made from another starts as that one is, or as the relay made it.
      if (relayed || host.relayChats.has(id)) host.relayChats.add(created);
      host.logs.info("conversation", `branch conversation=${id} entry=${body.entry} into=${created}`);
      return json({ id: created }, { status: 201 });
    }
    const timeZone = clientTimeZone(request);
    const rerun = await host.profile.rerun(id, body.entry, body.text as string | undefined);
    // The new chat starts as the old one was, unless the person typed the new words themselves, at home.
    if (relayed || host.relayChats.has(id) && body.text === undefined) host.relayChats.add(rerun.id);
    host.logs.info("conversation", `rerun conversation=${id} entry=${body.entry} into=${rerun.id} edited=${body.text !== undefined}`);
    host.submit(rerun.id, rerun.text, rerun.files, rerun.origin, undefined, undefined, undefined, timeZone).then(result => {
      if (result.outcome === "failed") host.logs.warning("conversation", `run failed conversation=${rerun.id}: ${result.error}`);
    }, error => host.logs.error("conversation", `run error conversation=${rerun.id}: ${error instanceof Error ? error.message : String(error)}`));
    return json({ id: rerun.id }, { status: 202 });
  }
  if (method === "POST" && action === "stop") {
    if (url.searchParams.has("started")) {
      const started = host.profile.runStartedAt(id);
      if (started === undefined || url.searchParams.getAll("started").length !== 1 || String(started) !== url.searchParams.get("started")) {
        throw new HTTPError(409, "The original request is no longer running. Nothing was stopped.");
      }
    }
    return json({ wasRunning: await host.stopConversation(id) });
  }
  if (method === "POST" && action === "respond") {
    const body = relayedAnswer !== undefined ? relayedAnswer : await payload<{ promptId?: unknown; answer?: unknown; values?: unknown; cancel?: unknown }>(request);
    const values = body.values && typeof body.values === "object" && !Array.isArray(body.values)
      ? Object.fromEntries(Object.entries(body.values as Record<string, unknown>).map(([key, value]) => [key, String(value ?? "")])) : undefined;
    const promptId = String(body.promptId ?? ""), asks = host.cardChat(id, promptId);
    const requested = host.profile.waitingCard(asks, promptId)?.action;
    const folder = requested === folderRequestAction, windowImage = requested === windowImageAction;
    if (windowImage && (relayed || !sameOrigin(request) || !encryptedTransport(request) || request.signal.aborted || host.windowRun(id)?.owner !== owner))
      throw new HTTPError(403, "Answer the window request from the original paired workspace.");
    if (windowImage && (typeof body.promptId !== "string" || typeof body.answer !== "string" || !["Approve once", "Deny"].includes(body.answer)
      || body.values !== undefined || body.cancel !== undefined)) throw new HTTPError(400, "Choose Approve once or Deny on the current window request.");
    if (folder && (relayed || !sameOrigin(request) || !encryptedTransport(request) || request.signal.aborted))
      throw new HTTPError(403, "Answer the folder request from a direct, secure connection to the computer.");
    if (folder && (typeof body.promptId !== "string" || typeof body.answer !== "string" || !["Approve", "Deny"].includes(body.answer) ||
      body.values !== undefined || body.cancel !== undefined)) throw new HTTPError(400, "Choose Approve or Deny on the current folder request.");
    host.answerCard(request, asks, promptId, body.cancel === true ? { cancel: true } : values ? { values } : answerText(body.answer), folder || windowImage ? owner : undefined);
    return json({ answered: true });
  }
  if (method === "POST" && action === "skill-undo" && skillsFromHistoryEnabled()) {
    // Decision 0072: Undo on the chat's "Learned" or "Updated" note.
    const body = await payload<{ entry?: unknown }>(request);
    if (typeof body.entry !== "number" || !Number.isSafeInteger(body.entry) || body.entry < 0) throw new HTTPError(400, "Choose a note");
    if (!await host.profile.undoSkillNote(id, body.entry)) throw new HTTPError(409, "This skill has changed since; change it in Settings › Skills.");
    return json({ undone: true });
  }
  if (method === "POST" && action === "read") { await host.profile.markRead(id); return json({ read: true }); }
  if (method === "POST" && action === "attachments") {
    const path = await availablePath(host, `conversations/${id}`, safeName(parameter(url, "name")));
    if (appShellEnabled()) return json(await upload(host, request, path), { status: 201 });
    return json(await host.profile.writeFile(path, content(await bytes(request, media.has(extname(path).toLowerCase()) ? mediaLimit : fileLimit))), { status: 201 });
  }
  throw new HTTPError(404, "Not found");
}

async function linkedFrame(host: Host, request: Request, url: URL, device: DeviceInfo, path: string, id: string) {
  if (!largeLinkedPageEnabled()) throw new HTTPError(404, "Not found");
  if (requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request)) throw new HTTPError(403, "Use a direct paired workspace.");
  const profile = host.profile, epoch = host.contentEpoch;
  if (url.searchParams.get("epoch") !== String(epoch)) throw new HTTPError(409, "Reopen this workspace.");
  await profile.syncLibrary();
  const space = await profile.library.getSpace(id);
  const body = await prepareLinkedPage(profile, space, path, request.signal, { modified: url.searchParams.get("v") });
  const caller = await host.devices.authenticate(requestToken(request, host.browserCookieName));
  if (caller?.id !== device.id || host.profile !== profile || host.contentEpoch !== epoch || request.signal.aborted)
    throw new HTTPError(409, "Reopen this workspace.");
  return body;
}

async function files(host: Host, request: Request, url: URL, parts: string[], device: DeviceInfo) {
  const changed = async <T>(write: Promise<T>) => {
    const result = await write;
    if (museParityEnabled()) host.emit({ type: "library" });
    return result;
  };
  const method = request.method;
  if (parts[0] === "removals") {
    if (!museParityEnabled() || !host.profile.checkedRemovalAvailable) throw new HTTPError(404, "Not found");
    const scope = { version: 1 as const, hostId: host.hostID, profileId: host.profile.id, callerId: device.id, epoch: host.contentEpoch };
    const scopeCurrent = async () => {
      request.signal.throwIfAborted();
      const current = await host.devices.authenticate(requestToken(request, host.browserCookieName));
      if (current?.id !== scope.callerId || host.profile.id !== scope.profileId || host.contentEpoch !== scope.epoch) {
        throw new OxError("conflict", "This removal belongs to an old caller, Profile or content epoch.");
      }
    };
    try {
      if (parts.length === 1 && method === "GET") {
        if (url.search) throw new HTTPError(400, "Unknown checked removal query.");
        // Round 5: with uploads up to 1 GiB (the app shell), files that large can be removed too.
        return json({ available: true, ...scope, limits: appShellEnabled() ? largeFileRemovalLimits : fileRemovalLimits });
      }
      if (parts.length === 1 && method === "POST") {
        if (url.search) throw new HTTPError(400, "Unknown checked removal query.");
        const input = await payload<unknown>(request, fileRemovalLimits.requestBytes);
        if (!input || typeof input !== "object" || !sameRemovalScope(input as typeof scope, scope)) {
          throw new HTTPError(409, "This removal belongs to an old caller, Host, Profile or content epoch.");
        }
        await scopeCurrent();
        const result = await host.profile.removeFilesChecked(input, scopeCurrent, request.signal, appShellEnabled() ? largeFileRemovalLimits : fileRemovalLimits);
        if (result.receipt.status !== "committed") return json({ error: "The selected originals changed. Nothing in this selection was deleted.", code: "conflict", receipt: result.receipt }, { status: 409 });
        host.emit({ type: "library" });
        return json(result);
      }
      if (parts.length === 2 && method === "GET") {
        if (!/^[a-f0-9-]{36}$/.test(parts[1]!) || [...url.searchParams.keys()].some(key => !["profileId", "epoch", "fingerprint"].includes(key) || url.searchParams.getAll(key).length !== 1)) {
          throw new HTTPError(400, "Expected one exact original removal proof scope.");
        }
        if (url.searchParams.get("profileId") !== scope.profileId || url.searchParams.get("epoch") !== String(scope.epoch)) throw new HTTPError(409, "This proof belongs to an old Profile or content epoch.");
        const fingerprint = url.searchParams.get("fingerprint") ?? "";
        if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new HTTPError(400, "Expected the exact removal input fingerprint.");
        await scopeCurrent();
        return json(await host.profile.fileRemovalProof(scope, parts[1]!, fingerprint));
      }
      throw new HTTPError(404, "Not found");
    } catch (error) {
      if (!(error instanceof OxError)) throw error;
      return json({ error: error.message, code: error.code }, { status: ({ conflict: 409, permission_denied: 403, not_found: 404, unavailable: 503, write_unverified: 503 } as Record<string, number>)[error.code] ?? 400 });
    }
  }
  if (parts.length === 0) {
    const path = url.searchParams.get("path") ?? "";
    if (method === "GET") return json({ path, entries: await host.profile.listFiles(path) });
    if (method === "DELETE") { await changed(host.profile.removeFile(parameter(url, "path"))); return json({ deleted: true }); }
  }
  // Decision 0107 (0105, step 2, 2c): a device's full copy asks about the files it keeps (a file can change with nothing numbered): each one's size and time,
  // or that it's gone. A read: nothing is emitted.
  if (parts[0] === "stat" && parts.length === 1 && method === "POST") {
    if (!fullCopyEnabled()) throw new HTTPError(404, "Not found");
    const { paths } = await payload<{ paths?: unknown }>(request);
    if (!Array.isArray(paths) || paths.length > statLimit || !paths.every(path => typeof path === "string")) throw new HTTPError(400, `Send the paths to look at, up to ${statLimit}`);
    return json({ files: await Promise.all((paths as string[]).map(path => host.profile.statFile(path)
      .then(file => file.kind === "file" ? { path, size: file.size, modified: file.modified } : { path, gone: true as const }, () => ({ path, gone: true as const })))) });
  }
  if (parts[0] === "page" && method === "GET") {
    const path = parameter(url, "path");
    const page = await preparePage(host.profile, path, request.signal);
    if (page === undefined) {
      const { entry, file } = await host.profile.openFile(path);
      return fileResponse(entry.path, file, entry.size, false, request.headers.get("range"));
    }
    return new Response(page, { headers: pageHeaders(pagePolicy) });
  }
  if (parts[0] === "frame" && method === "GET") {
    const path = parameter(url, "path");
    if (![".html", ".htm"].includes(extname(path).toLowerCase())) throw new HTTPError(415, "Only HTML pages open this way");
    // Decision 0107 (2d-1): with kept pages every frame's page has the bridge's top-level mode and says its version; the one a device keeps (`kept=1`) is given
    // no opening, so nothing kept can act as the page.
    const kept = keptPagesEnabled(), copy = kept && url.searchParams.get("kept") === "1";
    let page: string | undefined, status = 200, reason: Unavailable = "unsupported";
    try {
      const linked = url.searchParams.get("linked");
      page = linked !== null ? await linkedFrame(host, request, url, device, path, linked)
        : await preparePage(host.profile, path, request.signal, pageCatalog().contracts, museParityEnabled() && !copy
          ? async (path, sha256) => host.pageCalls.issue(device.id, path, await host.profile.spaceOpening(path, sha256)) : undefined, kept);
      if (page === undefined) status = 415;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const missing = error instanceof HTTPError ? error.status === 404 : /not found|unavailable/i.test(message);
      if (!missing) host.logs.warning("api", `GET ${url.pathname} failed: ${message}`);
      status = error instanceof HTTPError ? error.status : missing ? 404 : 400;
      reason = missing ? "missing" : error instanceof HTTPError && error.code === "page_asset_incomplete" ? "assets" : "failed";
    }
    return new Response(page ?? unavailablePage(reason), { status, headers: { ...pageHeaders(framePolicy), ...kept ? { "x-openox-bridge": host.pageBridge } : {} } });
  }
  if (parts[0] === "text" && method === "PUT") {
    const body = await payload<{ path?: unknown; text?: unknown; previous?: unknown }>(request);
    const path = String(body.path ?? "");
    if (![".md", ".markdown"].includes(extname(path).toLowerCase())) throw new HTTPError(415, "Only Markdown files can be edited here");
    if (typeof body.text !== "string" || typeof body.previous !== "string") throw new HTTPError(400, "Send the text and the text it replaces");
    if (Buffer.byteLength(body.text) > textLimit) throw new HTTPError(413, "Markdown files are limited to 200 KB");
    try { return json(await changed(host.profile.writeFile(path, body.text, body.previous))); }
    catch (error) {
      if (error instanceof Error && /changed after reading|not valid/i.test(error.message)) throw new HTTPError(409, "This file changed after you opened it. Open it again to see the latest version.");
      throw error;
    }
  }
  if (parts[0] === "content") {
    const path = parameter(url, "path");
    if (method === "GET") {
      const { entry, file } = await host.profile.openFile(path);
      return fileResponse(entry.path, file, entry.size, url.searchParams.get("download") === "1", request.headers.get("range"));
    }
    if (method === "PUT") {
      const exists = await host.profile.statFile(path).then(() => true, () => false);
      if (exists && url.searchParams.get("overwrite") !== "1") throw new HTTPError(409, "A file with this name already exists");
      if (appShellEnabled() && !host.profile.inSharedFolder(path)) return json(await changed(upload(host, request, path, extname(path).toLowerCase() === ".svg")), { status: 201 });
      return json(await changed(host.profile.writeFile(path, content(await bytes(request), extname(path).toLowerCase() === ".svg"))), { status: 201 });
    }
  }
  if (method === "POST" && parts[0] === "folder") {
    const body = await payload<{ path?: unknown }>(request);
    return json(await changed(host.profile.makeDirectory(String(body.path ?? ""))), { status: 201 });
  }
  if (method === "POST" && parts[0] === "move") {
    const body = await payload<{ from?: unknown; to?: unknown }>(request);
    return json(await changed(host.profile.moveFile(String(body.from ?? ""), String(body.to ?? ""))));
  }
  throw new HTTPError(404, "Not found");
}

function modelScope(host: Host, request: Request, owner: string) {
  if (nativeModelSettingsEnabled() && host.providers.connections && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request)) {
    return { device: owner, connection: host.settings.profile.id, epoch: host.contentEpoch };
  }
}

function modelAction(parts: string[], method: string) {
  return parts[0] === "connections" && parts.length === 3 &&
    (parts[2] === "name" && method === "PATCH" || parts[2] === "status" && method === "POST");
}

async function updateModelConnection(host: Host, request: Request, id: string, owner: string) {
  const rename = request.method === "PATCH";
  if (!modelScope(host, request, owner)) throw new HTTPError(403, "Use a direct paired workspace to manage this connection.");
  const body = await payload<{ provider?: unknown; expectedAlias?: unknown; alias?: unknown;
    nativeEdit?: { device?: unknown; connection?: unknown; epoch?: unknown } }>(request);
  const { provider, expectedAlias, nativeEdit } = body ?? {};
  if (typeof provider !== "string" || !provider || typeof expectedAlias !== "string" || !nativeEdit || Object.keys(nativeEdit).length !== 3
    || typeof nativeEdit.device !== "string" || typeof nativeEdit.connection !== "string" || !Number.isSafeInteger(nativeEdit.epoch)
    || Object.keys(body).length !== (rename ? 4 : 3) || rename && typeof body.alias !== "string") {
    throw new HTTPError(400, "Review the original connection and name.");
  }
  const verify = async () => {
    const caller = await host.devices.authenticate(requestToken(request, host.browserCookieName));
    const scope = modelScope(host, request, owner);
    if (!scope || caller?.id !== owner || request.signal.aborted || scope.device !== nativeEdit.device ||
      scope.connection !== nativeEdit.connection || scope.epoch !== nativeEdit.epoch) throw connectionConflict();
    const current = host.providers.connections?.find(provider, id);
    if (!current || (current.alias ?? "") !== expectedAlias || !host.providers.configured(provider, id)) throw connectionConflict();
  };
  if (rename) {
    await host.providers.renameConnection(id, body.alias, verify);
    host.emit({ type: "settings" });
  } else {
    await verify();
    await host.checkConnection(id);
  }
  return json({ ...await settings(host), nativeModels: modelScope(host, request, owner) });
}

const workspaceNames = new WeakMap<Host["settings"]["profile"], string>();

async function workspaceSetup(host: Host, request: Request, owner: string) {
  if (!setupSettingsEnabled() || host.readOnly || new URL(request.url).search) throw new HTTPError(404, "Not found");
  if (!sameOrigin(request) || requestChannels.has(request) || !encryptedTransport(request)) throw new HTTPError(403, "Use the direct paired workspace.");
  const scope = { device: owner, connection: host.profile.id, epoch: host.contentEpoch };
  const conflict = () => new HTTPError(409, "The Workspace name changed. Check the current name.");
  const current = async () => {
    const device = await host.devices.authenticate(requestToken(request, host.browserCookieName));
    const profile = host.settings.profile;
    if (device?.id !== owner || request.signal.aborted || !setupSettingsEnabled() || profile.id !== scope.connection ||
        host.contentEpoch !== scope.epoch || host.profile.id !== scope.connection) throw conflict();
    let revision = workspaceNames.get(profile);
    if (!revision) { revision = crypto.randomUUID(); workspaceNames.set(profile, revision); }
    return { review: { scope, name: profile.name, revision }, host: { name: host.hostID, version: host.version },
      local: !!host.localConnection, outside: !!host.settings.connections?.outside };
  };
  if (request.method === "GET") return json(await current());
  if (request.method !== "PATCH") throw new HTTPError(405, "Use GET or PATCH.");
  const input = await payload<unknown>(request, 2048);
  if (!isObject(input) || Object.keys(input).length !== 2 || typeof input.name !== "string" || !input.name.isWellFormed() ||
      !input.name.trim() || input.name.trim().length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(input.name) ||
      !isObject(input.review) || Object.keys(input.review).length !== 3 || typeof input.review.name !== "string" ||
      typeof input.review.revision !== "string" || !isObject(input.review.scope) || Object.keys(input.review.scope).length !== 3) {
    throw new HTTPError(400, "Enter a Profile name");
  }
  const name = input.name.trim(), reviewed = input.review, expected = input.review.scope;
  const verify = async () => {
    const { review } = await current();
    if (expected.device !== scope.device || expected.connection !== scope.connection || expected.epoch !== scope.epoch ||
        reviewed.name !== review.name || reviewed.revision !== review.revision) throw conflict();
  };
  if (name === reviewed.name) await verify();
  else await host.updateSettings({ profile: { ...host.settings.profile, name } }, verify);
  const result = await current();
  if (result.review.name !== name) throw conflict();
  return json(result);
}

async function signOut(host: Host, request: Request, owner: string, reviewed: boolean) {
  const token = requestToken(request, host.browserCookieName);
  if (reviewed) {
    if (!signOutReviewEnabled() || request.method !== "POST" || new URL(request.url).search) throw new HTTPError(404, "Not found");
    if (!token || requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request))
      throw new HTTPError(403, "Use the direct paired workspace.");
    const body = await payload<unknown>(request, 1024);
    if (!isObject(body) || Object.keys(body).length !== 2 || body.confirm !== true || !isObject(body.scope) || Object.keys(body.scope).length !== 3)
      throw new HTTPError(400, "Confirm this device before signing out.");
    const caller = await host.devices.authenticate(token);
    if (!signOutReviewEnabled() || request.signal.aborted || caller?.id !== owner || body.scope.device !== owner ||
        body.scope.connection !== host.profile.id || body.scope.epoch !== host.contentEpoch) throw new HTTPError(409, "Check the current workspace.");
  }
  if (owner === localDeviceID) await host.devices.endLocalSessions(token);
  else await host.devices.revoke(owner);
  host.emit({ type: "devices" });
  return json({ revoked: true }, { headers: { "set-cookie": clearedCookie(request, host.browserCookieName) } });
}

async function settingsRoute(host: Host, request: Request, parts: string[], owner: string) {
  const method = request.method;
  if (parts.length === 1 && parts[0] === "sign-out") return signOut(host, request, owner, true);
  if (parts[0] === "setup" && parts.length === 1) return workspaceSetup(host, request, owner);
  if (modelAction(parts, method)) return updateModelConnection(host, request, parts[1]!, owner);
  if (parts.length === 0 && method === "GET") return json(await settings(host));
  if (providerSignInEnabled()) {
    const handled = await signInRoute(host, request, parts, owner);
    if (handled) return handled;
  }
  if (parts.length === 1 && parts[0] === "quiet-discovery" && method === "PUT") {
    if (!quietDiscoveryAvailable()) throw new HTTPError(503, "Quiet discovery is unavailable on this Host.");
    const body = await payload<{ enabled?: unknown }>(request);
    if (!body || Object.keys(body).length !== 1 || typeof body.enabled !== "boolean") throw new HTTPError(400, "Expected a quiet discovery on/off choice.");
    await host.setAutomaticHelp(body.enabled);
    return json(await settings(host));
  }
  if (parts.length === 1 && parts[0] === "show-activity" && method === "PUT" && clearStatusEnabled()) {
    const body = await payload<{ enabled?: unknown }>(request);
    if (!body || Object.keys(body).length !== 1 || typeof body.enabled !== "boolean") throw new HTTPError(400, "Expected whether chats show the steps.");
    await host.updateSettings({ showActivity: body.enabled });
    return json(await settings(host));
  }
  if (parts[0] === "connections" && parts.length === 1) {
    if (method === "PUT") {
      const body = await payload<{ outside?: unknown }>(request);
      let outside;
      try { outside = outsideConnection(body.outside); } catch (error) { throw new HTTPError(400, (error as Error).message); }
      await host.updateSettings({ connections: { outside } });
    } else if (method !== "GET") throw new HTTPError(404, "Not found");
    // Decision 0047: with the flag, Settings learns this computer's Tailscale address and what the setup command needs.
    if (nativeAppsEnabled()) await host.refreshPublicOrigin?.();
    return json({ host: { id: host.settings.profile.id, name: host.hostID }, current: connectionOrigin(request),
      profile: host.settings.profile, local: host.localConnection, outside: host.settings.connections?.outside ?? null,
      ...(nativeAppsEnabled() ? { phone: { address: host.publicOrigin, port: host.localPort, platform: process.platform } } : {}) });
  }
  if (parts[0] === "app-navigation" && parts.length === 1 && method === "PUT" && appShellEnabled()) {
    const body = await payload<unknown>(request), arrangement = appNavigationOf(body), removes = isObject(body) && "removed" in body;
    if (!arrangement || removes && !tabRemovalEnabled()) throw new HTTPError(400, "Send the tabs after Main chat (at most four) and the other pages and Spaces, each once.");
    await host.arrangeNavigation(arrangement, removes);
    // An app that knows nothing of removed pages compares this with what it sent.
    return json({ appNavigation: removes ? arranged(host) : arrangement });
  }
  if (parts[0] === "models" && parts.length === 1 && method === "GET") return json(await host.servedModels());
  if (parts[0] === "usage" && parts.length === 1 && host.usage) {
    if (method === "GET") {
      const params = new URL(request.url).searchParams, period = params.get("period") ?? "all";
      if (!(periods as readonly string[]).includes(period)) throw new HTTPError(400, "Choose today, week, month or all.");
      const summary = host.usage.summary(period as Period);
      const nativeModels = params.get("native") === "1" && modelScope(host, request, owner);
      if (nativeModels) {
        const connections = summary.connections.map(entry => "connectionId" in entry && !host.providers.connections?.find(entry.provider, entry.connectionId)
          ? { ...entry, removed: true } : entry);
        return json({ ...summary, nativeModels, connections });
      }
      return json({ ...summary, reported: host.providers.reports() });
    }
    if (method === "DELETE") { await host.usage.clear(); return json({ ...host.usage.summary("all"), reported: host.providers.reports() }); }
  }
  // Decision 0090 (slice C): Check now for a key or a server.
  if (parts[0] === "connections" && parts.length === 3 && parts[2] === "check" && method === "POST" && modelChoiceEnabled()) return json(await host.checkConnection(decodeURIComponent(parts[1]!)));
  if (parts[0] === "connections" && parts.length === 2 && method === "PATCH" && host.providers.connections) {
    const body = await payload<{ alias?: unknown }>(request);
    await host.providers.renameConnection(parts[1]!, body.alias);
    await host.modelSettingsChanged();
    return json(await settings(host));
  }
  if (parts[0] === "default-model" && method === "PUT") {
    await host.updateSettings({ defaultModel: host.providers.choose(await payload(request), host.settings.defaultModel) });
    return json(await settings(host));
  }
  if (parts[0] === "profile" && method === "PUT") {
    const body = await payload<{ name?: unknown }>(request);
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!name) throw new HTTPError(400, "Enter a Profile name");
    await host.updateSettings({ profile: { ...host.settings.profile, name } });
    return json(await settings(host));
  }
  if (parts[0] === "machines" && parts.length === 1 && method === "POST") {
    const body = await payload<{ address?: unknown; name?: unknown; key?: unknown; images?: unknown }>(request);
    const paired = await host.pairMachine({ address: String(body.address ?? ""), name: typeof body.name === "string" ? body.name : undefined,
      key: typeof body.key === "string" && body.key.trim() ? body.key.trim() : undefined, images: body.images === true });
    return json({ ...(await settings(host)), paired }, { status: 201 });
  }
  if (parts[0] === "machines" && parts.length === 2 && (method === "PUT" || method === "DELETE")) {
    const machine = localMachines(host.settings).find(entry => entry.id === parts[1]);
    if (!machine) throw new HTTPError(404, "Machine not found");
    if (method === "DELETE") { await host.removeMachine(machine.id, (await payload<ConnectionChange>(request)).connectionId); return json(await settings(host)); }
    const body = await payload<{ address?: unknown; name?: unknown; key?: unknown; images?: unknown; models?: unknown; connectionId?: unknown }>(request);
    const key = typeof body.key === "string" && body.key.trim() ? body.key.trim() : undefined;
    const address = typeof body.address === "string" ? body.address.trim() : "";
    await host.saveMachine(machine.id, { baseUrl: address && address !== machine.baseUrl ? machineURL(address) : machine.baseUrl,
      models: Array.isArray(body.models) ? body.models.map(String) : machine.models, name: typeof body.name === "string" ? body.name : machine.name,
      images: typeof body.images === "boolean" ? body.images : machine.images }, key, body.connectionId);
    if (key && !host.providers.connections) await host.providers.setKey(machine.id, key);
    return json(await settings(host));
  }
  if (parts[0] === "providers" && parts[1] === customProviderID && method === "PUT") {
    const body = await payload<{ baseUrl?: unknown; models?: unknown; name?: unknown; key?: unknown; images?: unknown; tools?: unknown; connectionId?: unknown }>(request);
    const models = Array.isArray(body.models) ? body.models.map(String) : String(body.models ?? "").split(/[\n,]/);
    await host.setCustomProvider({ baseUrl: String(body.baseUrl ?? ""), models, name: typeof body.name === "string" ? body.name : undefined, images: body.images === true,
      ...(body.tools === false ? { tools: false } : {}) },
      typeof body.key === "string" ? body.key.trim() : undefined, body.connectionId);
    if (!host.providers.connections && typeof body.key === "string" && body.key.trim()) await host.providers.setKey(customProviderID, body.key);
    return json(await settings(host));
  }
  if (parts[0] === "providers" && parts[1] === customProviderID && method === "DELETE") {
    await host.setCustomProvider(undefined, undefined, (await payload<ConnectionChange>(request)).connectionId);
    return json(await settings(host));
  }
  if (parts[0] === "providers" && parts[1] === vertexProviderID && parts[2] === "adc" && parts.length === 3) {
    if (!host.providers.usesADC(vertexProviderID)) throw new HTTPError(404, "Google Cloud ADC is disabled on this Host.");
    if (!["GET", "PUT", "DELETE"].includes(method)) throw new HTTPError(405, "Method not allowed");
    try {
      if (method !== "GET") {
        const { connectionId, action, confirm, ...value } = await payload<ConnectionChange & Record<string, unknown>>(request);
        if (!host.providers.connections && (connectionId !== undefined || action !== undefined || confirm !== undefined)) throw connectionConflict();
        await host.providers.setADC(method === "PUT" ? value : null, { connectionId, action, confirm });
      }
    } catch (error) {
      if (error instanceof OxError) throw new HTTPError(error.code === "unavailable" ? 503 : 400, error.message);
      throw error;
    }
    if (method === "GET") return json(host.providers.adcInfo());
    host.logs.info("settings", `provider ADC ${method === "PUT" ? "configured" : "disconnected"} provider=${vertexProviderID}`);
    await host.modelSettingsChanged();
    return json(await settings(host));
  }
  if (parts[0] === "providers" && parts[1] && parts[2] === "key") {
    if (method === "PUT") {
      const { key, action, connectionId, confirm } = await payload<ConnectionChange & { key?: unknown }>(request);
      await host.providers.setKey(parts[1], typeof key === "string" ? key : "", { action, connectionId, confirm },
        providerSignInEnabled() && parts[1] === "google" ? verifyGeminiKey : undefined);
    } else if (method === "DELETE") await host.providers.setKey(parts[1], null, await payload<ConnectionChange>(request));
    else throw new HTTPError(405, "Method not allowed");
    host.logs.info("settings", `provider key ${method === "PUT" ? "saved" : "removed"} provider=${parts[1]}`);
    await host.modelSettingsChanged();
    return json(await settings(host));
  }
  if (parts[0] === "memory") {
    if (method === "GET") return json({ text: host.profile.memoryText });
    if (method === "PUT") {
      const body = await payload<{ text?: unknown }>(request);
      if (typeof body.text !== "string" || new TextEncoder().encode(body.text).length > 512 * 1024) throw new HTTPError(400, "Memory is limited to 512 KiB of text");
      await host.profile.setMemory(body.text);
      // Decision 0105 (2b-3a): numbered, as the agent's own memory writes are, so a device's full copy of memory is read again.
      host.emit({ type: "review" });
      return json({ text: host.profile.memoryText });
    }
  }
  throw new HTTPError(404, "Not found");
}

async function devices(host: Host, request: Request, parts: string[], device: DeviceInfo) {
  if (parts.length === 0 && request.method === "GET") return json({ devices: await host.devices.list(), current: device.id });
  if (parts[0] === "pairing" && request.method === "POST") {
    const body = request.body ? await payload<{ route?: unknown }>(request) : {};
    if (body.route !== undefined && body.route !== "outside") throw new HTTPError(400, "Choose a configured connection");
    const outside = host.settings.connections?.outside;
    if (body.route === "outside" && !outside) throw new HTTPError(409, "Outside access is not configured");
    host.logs.info("devices", `pairing code created by device=${device.id}`);
    const pairing = await host.devices.createPairingCode();
    const local = host.localConnection;
    const current = connectionOrigin(request);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(current).hostname);
    // Decision 0047: on the Host computer itself, the code carries an address a phone can reach.
    if (nativeAppsEnabled() && loopback && !local && !outside) await host.refreshPublicOrigin?.();
    const origin = body.route === "outside" ? outside!.url : loopback && local ? local.url
      : loopback && nativeAppsEnabled() ? outside?.url ?? host.publicOrigin ?? current : current;
    return json({ ...pairing, url: invitation(origin, pairing.code, local), appScan: !!local?.ca && local.url === origin }, { status: 201 });
  }
  // Whether the code an open Pair a device dialog shows has been used, and by which device.
  if (parts[0] === "pairing" && parts.length === 2 && request.method === "GET") {
    const status = /^[0-9a-f-]{36}$/.test(parts[1]!) ? await host.devices.pairingStatus(parts[1]!) : null;
    if (!status) throw new HTTPError(404, "This Host doesn't know that pairing code");
    return json(status);
  }
  if (parts[0] && request.method === "DELETE") {
    if (parts[0] === localDeviceID) throw new HTTPError(409, "This computer's own entry can't be removed. Sign out its browsers from the Host console.");
    if (!await host.devices.revoke(parts[0])) throw new HTTPError(404, "Device not found");
    host.logs.info("devices", `device revoked id=${parts[0]} by=${device.id}`);
    host.emit({ type: "devices" });
    return json({ revoked: true }, parts[0] === device.id ? { headers: { "set-cookie": clearedCookie(request, host.browserCookieName) } } : {});
  }
  throw new HTTPError(404, "Not found");
}

function outcomes(host: Host, flow: PageFlow) {
  const label = pageCatalog().supported.has(flow.name) ? flow.name : "unsupported";
  const encoder = new TextEncoder();
  let keepalive: ReturnType<typeof setInterval> | undefined, delivered = false;
  return new Response(new ReadableStream({
    async start(controller) {
      const send = (text: string) => { try { controller.enqueue(encoder.encode(text)); return true; } catch { clearInterval(keepalive); return false; } };
      send("\n");
      keepalive = setInterval(() => send("\n"), 20_000);
      const outcome = await flow.next().finally(() => clearInterval(keepalive));
      delivered = true;
      if ("interaction" in outcome) host.logs.info("pages", `ask function=${label} kind=${outcome.interaction.kind}`);
      else host.logs.info("pages", `call function=${label} ok=${outcome.ok}${outcome.ok ? "" : ` code=${outcome.error.code}`}`);
      if (send(`${JSON.stringify(outcome)}\n`)) try { controller.close(); } catch { return; }
    },
    cancel() { clearInterval(keepalive); if (!delivered) flow.abandon(); },
  }), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}

async function canvas(host: Host, request: Request, parts: string[], device: DeviceInfo) {
  if (request.method !== "POST" || parts.length !== 1 || !["call", "answer", "close"].includes(parts[0]!)) throw new HTTPError(404, "Not found");
  const text = new TextDecoder().decode(await bodyBytes(request, 2 * 1024 * 1024, "HTML requests are limited to 1 MiB"));
  let body: { session?: unknown; path?: unknown; source?: unknown; function?: unknown; arguments?: unknown; interaction?: unknown; answer?: unknown; values?: unknown; cancel?: unknown };
  try { body = JSON.parse(text || "{}"); } catch { throw new HTTPError(400, "Expected JSON"); }
  const id = String(body.session ?? "");
  if (parts[0] === "close") return json({ closed: host.pageCalls.close(device.id, id) });
  if (parts[0] === "answer") {
    const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? body.values as Record<string, string> : undefined;
    const reply: PageReply | undefined = body.cancel === true ? null : typeof body.answer === "string" ? body.answer : values ? { values } : undefined;
    if (reply === undefined) throw new HTTPError(400, "Send an answer or cancel");
    // Decision 0119: a page's own approval card writes the same rule as a chat's, and the relay serves this route too: "Always approve" is refused here as it is for a chat's card, and the card goes on waiting.
    if (requestChannels.has(request) && typeof reply === "string" && answerText(reply) === alwaysApproveAnswer) throw new HTTPError(403, `${alwaysApproveAnswer} can't be given from this connection. Answer at home or at the computer.`);
    return outcomes(host, host.pageCalls.answer(device.id, id, String(body.interaction ?? ""), reply));
  }
  // Decision 0119: the services are not served through the relay, so a page's call that adds, changes or removes one is refused there too.
  if (requestChannels.has(request) && relayRefusedPageFunctions.has(String(body.function ?? ""))) throw new HTTPError(403, `${body.function} can't be done from this connection. Do it at home or at the computer.`);
  const session = host.pageCalls.open(device.id, id, String(body.path ?? ""), typeof body.source === "string" ? body.source : undefined);
  return outcomes(host, host.pageCalls.call(session, String(body.function ?? ""), body.arguments ?? {}));
}

const lastLocalEntry = new WeakMap<Host, number>(), lastLocalConsole = new WeakMap<Host, number>();
/** Decision 0082: the APIs of what needs a computer: the computer itself, browser pages and data, services, connectors, passwords and permissions for sites,
 * folders, devices and pairing, and work that runs by itself. */
const phoneRefused = new Set(["computer", "pages", "devices", "pair", "local-console", "local-entry", "local-workspace", "browser-extensions", "browser-data", "services",
  "service-imports", "repositories", "secrets", "passwords", "permissions", "connectors", "mcp-oauth", "folders", "schedules", "watches", "routines"]);
/** What pages read to draw themselves, answered on This iPhone as a Host without these answers them (nothing here, or not available). */
const phoneNone: Record<string, unknown> = { pages: { pages: [] }, services: { services: [] }, schedules: { schedules: [] }, watches: { available: false } };
/** Decision 0083 (part 2b): what This iPhone put away still takes: its Export, and the app's reminder actions (hold, release, moved, return). */
const readOnlyTakes = (method: string, parts: string[]) => method === "POST" && ["data-controls/exports", "combine/package/reminders"].includes(parts.join("/"));
export async function handleAPI(host: Host, request: Request, url: URL) {
  const parts = apiParts(url.pathname);
  const [group, ...rest] = parts;
  try {
    if (group === "health" && request.method === "GET") {
      const probe = request.headers.get("x-openox-linked-page") === "3" && largeLinkedPageEnabled() && !rest.length &&
        !requestChannels.has(request) && requestAddresses.get(request) === "127.0.0.1" && url.hostname === "127.0.0.1" &&
        !request.headers.has("origin") && !request.headers.has("x-forwarded-host") && !request.headers.has("x-forwarded-for");
      const matched = probe && await host.withContentRequest(request, false, () => portableSpace(host.profile));
      return json({ ok: true }, matched ? { headers: { "x-openox-linked-page": "3" } } : {});
    }
    // Decision 0082: what This iPhone's core doesn't have is refused with the reason, not a bare 404.
    if (phoneHostEnabled() && phoneRefused.has(group ?? "")) {
      if (request.method === "GET" && !rest.length && phoneNone[group!] !== undefined) return json(phoneNone[group!]);
      // A page that asks for one of these on the phone shouldn't have; the warning names it.
      console.warn(`phone refused ${request.method} /api/${parts.join("/")}`);
      return problem(409, "This needs OpenOx on a computer.", "needs_computer");
    }
    // Decision 0083 (part 2b): This iPhone put away (its backup or its archive) can be read, and nothing in it changes.
    if (host.readOnly && request.method !== "GET" && request.method !== "HEAD" && !readOnlyTakes(request.method, parts)) {
      return problem(403, "This iPhone's OpenOx is put away, so it can't be changed. Use it again to make changes.", "read_only");
    }
    if (group === "push" && rest.join("/") === "worker.js" && request.method === "GET") return await pushWorker(url);
    const device = await host.devices.authenticate(requestToken(request, host.browserCookieName));
    if (group === "session" && request.method === "GET") {
      // Decision 0084, H15: what answers anyone who can reach the relay's name says only that the device is not paired.
      if (!device && requestChannels.has(request)) return json({ paired: false, device: null });
      // Decision 0042: on the Host's own workspace address, the pairing page can offer "Open on this Mac".
      const localEntry = !device && localHostEntryEnabled() && !!host.localWorkspaceOrigin && connectionOrigin(request) === host.localWorkspaceOrigin;
      const hostConsole = device?.id === localDeviceID && localHostEntryEnabled() && !!host.localConsoleLink;
      host.changeLog?.contentEpoch(host.contentEpoch);
      return json({ paired: !!device, device: device ?? null, host: { id: host.hostID, version: host.version, connectionId: host.settings.profile.id }, profile: device ? host.settings.profile : null,
        ...(localEntry ? { localEntry } : {}), ...(hostConsole ? { hostConsole } : {}), ...(nativeAppsEnabled() ? { nativeApps: true } : {}),
        ...(host.readOnly ? { readOnly: host.readOnly } : {}),
        // Decision 0105 (2a): the change log's number now, which the page's first reads (all after this one) can vouch for.
        ...(device && host.changeLog ? { changes: host.changeLog.current } : {}) });
    }
    if (group === "local-entry") {
      const origin = host.localWorkspaceOrigin;
      if (!localHostEntryEnabled() || !origin || rest.length || request.method !== "POST") return problem(404, "Local entry is not enabled on this Host.");
      if (request.headers.get("origin") !== origin || connectionOrigin(request) !== origin) return problem(403, "Use this Host's workspace address on this computer.");
      if (Date.now() - (lastLocalEntry.get(host) ?? 0) < 3_000) return problem(429, "The workspace is already opening. Wait a moment.");
      lastLocalEntry.set(host, Date.now());
      // The Host opens the link in its owner's desktop session; the page that asked never sees the grant.
      const { grant } = host.devices.createWorkspaceGrant();
      await host.openURL(`${origin}/#/local-workspace/${grant}`);
      host.logs.info("devices", "local entry opened by the Host for its own machine");
      return json({ opening: true }, { status: 202 });
    }
    if (group === "local-workspace") {
      const origin = host.localWorkspaceOrigin;
      if (!origin || rest.length || request.method !== "POST") return problem(404, "Local workspace entry is not enabled on this Host.");
      if (request.headers.get("origin") !== origin || connectionOrigin(request) !== origin) {
        return problem(403, "Use this Host's workspace origin.");
      }
      if (!request.headers.get("content-type")?.startsWith("application/json")) return problem(400, "Send JSON.");
      const body = await payload<{ grant?: unknown; name?: unknown } | null>(request, 4096);
      if (!body || typeof body !== "object" || Array.isArray(body)) return problem(400, "Send a workspace authorization object.");
      const opened = await host.devices.openWorkspace(body.grant, requestToken(request, host.browserCookieName),
        typeof body.name === "string" ? body.name : "Local browser");
      host.logs.info("devices", `local workspace opened device=${opened.device.id} reused=${opened.token === null}`);
      if (opened.token) host.emit({ type: "devices" });
      return json({ device: opened.device, reused: opened.token === null }, {
        status: opened.token ? 201 : 200,
        ...(opened.token ? { headers: { "set-cookie": deviceCookie(request, opened.token, host.browserCookieName) } } : {}),
      });
    }
    if (group === "pair" && request.method === "POST") {
      const body = await payload<{ code?: unknown; name?: unknown }>(request);
      const paired = await host.devices.pair(String(body.code ?? ""), String(body.name ?? ""), "browser", requestChannels.has(request));
      host.logs.info("devices", `device paired id=${paired.device.id}`);
      host.emit({ type: "devices" });
      return json({ device: paired.device }, { status: 201, headers: { "set-cookie": deviceCookie(request, paired.token, host.browserCookieName) } });
    }
    if (!device) return problem(401, "Pair this device first");
    // Decision 0084: what the Host says about remote access to the device that asks: only with the gate on, and it names the address the tunnel reported for this very request.
    if (group === "remote-access" && remoteAccessEnabled()) {
      if (request.method !== "GET" || rest.length) return problem(404, "Not found");
      const relayed = requestChannels.get(request);
      return json({ enabled: true, relay: host.relayChannel ? { hostname: host.relayChannel.hostname } : null, channel: relayed ? "relay" : "local", ...relayed ? { client: relayed.client } : {} });
    }
    if (group === "data-controls") return await host.dataControls.route(request, url, rest, device.id);
    if (group === "local-console") {
      // Only a browser signed in as the Host machine's own entry; the Host opens the console link itself.
      const link = host.localConsoleLink;
      if (!localHostEntryEnabled() || !link || device.id !== localDeviceID || rest.length || request.method !== "POST") return problem(404, "The Host console opens only on the Host's own computer.");
      if (!request.headers.get("origin") || !sameOrigin(request)) return problem(403, "Open the Host console from this workspace.");
      if (Date.now() - (lastLocalConsole.get(host) ?? 0) < 3_000) return problem(429, "The Host console is already opening.");
      lastLocalConsole.set(host, Date.now());
      await host.openURL(link());
      host.logs.info("console", "Host console opened from the workspace on the Host's own computer");
      return json({ opening: true }, { status: 202 });
    }
    if (group === "logout" && request.method === "POST") return await signOut(host, request, device.id, false);
    if (group === "events" && request.method === "GET") return events(host, request, device, url);
    // Decision 0105 (2b-3a): what changed since a number, as a stream's `ready` says, without a stream: a device's copy catches up by it.
    if (group === "changes" && request.method === "GET") {
      if (!host.changeLog) throw new HTTPError(404, "Not found");
      const since = /^([0-9a-f-]{36})\.(\d{1,15})$/.exec(url.searchParams.get("since") ?? "");
      host.changeLog.contentEpoch(host.contentEpoch);
      return json(host.changeLog.since(since?.[1], since ? Number(since[2]) : undefined));
    }
    if (group === "push" && rest[0] === "native" && rest.length === 1 && host.nativePush) return await nativePushRoute(host, host.nativePush, request, device);
    if (group === "push" && !rest.length) return await push(host, request, device);
    // Decision 0100: how long a request may work before it pauses and asks whether to keep going (the person's choice); without the gate this is as any unknown route.
    if (group === "run-limit" && !rest.length && runLimitsEnabled()) return await runLimit(host, request);
    if (group === "presence" && request.method === "PUT") {
      const body = await payload<{ tab?: unknown; visible?: unknown }>(request);
      const tab = tabID(body.tab);
      if (!tab || typeof body.visible !== "boolean") throw new HTTPError(400, "Send the tab and whether it is visible");
      host.notifications.present(device.id, tab, body.visible);
      return json({ ok: true });
    }
    if (group === "settings" && request.method === "GET" && !rest.length) {
      if (url.search === "?workspace=1" && nativeAppsEnabled() && appShellEnabled() && fastOpenEnabled()) {
        const { profile, contentEpoch, features, modelChoice, modelConnections, defaultModel, appNavigation, quietDiscovery, showActivity, proactiveMessages } = workspaceSettings(host);
        return json({ profile: { id: profile.id }, contentEpoch, features, modelChoice, modelConnections, defaultModel, appNavigation, quietDiscovery, showActivity, proactiveMessages });
      }
      const page = await settings(host);
      const nativeModels = url.searchParams.get("native") === "1" && modelScope(host, request, device.id);
      return json(nativeModels ? { ...page, nativeModels } : page);
    }
    // Decision 0059: unlocking from a device works with computer use alone, for the chat's unlock card.
    if (group === "computer" && host.computer && (remoteControlEnabled() || computerUseEnabled() && ["agent", "permissions", "health"].includes(rest[0] ?? "")
      || macUnlockEnabled() && rest[0] === "unlock"
      // Decision 0064: the Computer tab reads the Mac's last sleep and its Keep awake switch with the app shell alone.
      || appShellEnabled() && (rest[0] === "keep-awake" || !rest.length && request.method === "GET")
      // Decision 0080: the Always-on card's readings, and Open at Login from the Mac app.
      || alwaysOnEnabled() && ["readiness", "login-item"].includes(rest[0] ?? ""))) return await host.computer.route(request, url, rest, device);
    // Decision 0107 (2c): asking about kept files is a read, though it's posted.
    const reading = group === "files" && rest.length === 1 && rest[0] === "stat";
    const chatService = group === "services" && request.method === "PUT" && rest.length === 2 && rest[1] === "attach";
    return await host.withContentRequest(request, request.method !== "GET" && !reading && (["conversations", "files", "canvas", "pages", "todos", "notifications", "schedules", "routines",
      "review", "watches", "goals", "library", "spaces", "feed", "ideas", "identity", "connectors", "permissions", "approvals", "talk"].includes(group ?? "")
      || chatService || group === "skills" && nativeSkillSheetEnabled()
      || (group === "web-search" || group === "shopping") && url.searchParams.has("review") && browserSettingsEnabled()
      || group === "folders" && url.searchParams.has("review") && connectorSettingsEnabled()
      || group === "settings" && (rest[0] === "quiet-discovery" || rest[0] === "setup" || modelAction(rest, request.method)) || group === "changes" && offlineEditsEnabled()), async () => {
    if (group === "talk" && voiceSteerEnabled()) {
      if (requestChannels.has(request) || !sameOrigin(request)) throw new HTTPError(403, "Talk requires a direct workspace connection.");
      try { return await host.talk.route(request, rest, device, clientTimeZone(request)); }
      catch (error) { if (error instanceof OxError) throw messageActionError(error); throw error; }
    }
    if (group === "conversations") {
      try {
        const run = () => conversations(host, request, url, rest, device.id);
        if (nativeSideChatsEnabled() && request.method !== "GET" && !["side", "archived", "branches", "reruns", "read"].includes(rest[1] ?? "") && /^\d+$/.test(rest[0] ?? "")) {
          return await host.withChatWrite(conversationID(rest[0]!), rest[1] === "attachments", run);
        }
        return await run();
      }
      catch (error) { if (museParityEnabled() && error instanceof OxError) throw messageActionError(error); throw error; }
    }
    if (group === "search") return await host.globalSearch.route(request, url, rest, device.id);
    if (group === "files") {
      const run = () => files(host, request, url, rest, device);
      return nativeSideChatsEnabled() && request.method !== "GET" && !reading ? host.withChatWrite(null, false, run) : run();
    }
    if (group === "canvas") return await canvas(host, request, rest, device);
    if (group === "settings") return await settingsRoute(host, request, rest, device.id);
    if (group === "devices") return await devices(host, request, rest, device);
    if (group === "product-image" && !rest.length && request.method === "GET" && assistantVoiceEnabled()) return await productImage(url.searchParams.get("u") ?? "");
    if (group === "pages") return await pagesRoute(host, request, url, rest);
    const route = group ? host.route(group) : undefined;
    if (route && chatService && nativeSideChatsEnabled()) {
      return host.withChatWrite(conversationID(url.searchParams.get("conversation") ?? ""), true, () => route(request, url, rest, device.id));
    }
    if (route) return await route(request, url, rest, device.id);
    return problem(404, "Not found");
    });
  } catch (error) {
    if (error instanceof HTTPError) return problem(error.status, error.message, error.code);
    if (error instanceof AuthError) return problem(403, error.message);
    const message = error instanceof Error ? error.message : String(error);
    const status = /not found|unavailable/i.test(message) ? 404 : 400;
    host.logs.warning("api", `${request.method} ${url.pathname} failed: ${message}`);
    return problem(status, message);
  }
}
