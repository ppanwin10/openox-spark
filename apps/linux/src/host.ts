import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ConversationSummary } from "@openox/agent/linux";
import { chatFields, continuationPrompt, LinuxProfile, OxError, stableID, type ChatField, type FunctionCall, type ModelChoice, type PromptRequest, type PromptResponse, type ReviewCard, type ReviewSeen, type RunLimit, type RunOutcome, type RunPause, type StreamUpdate } from "@openox/agent/linux";
import { type AppNavigation, keptSettings, phoneHostEnabled, appShellEnabled, localHostEntryEnabled, remoteControlEnabled, computerHealthEnabled, computerUseEnabled, fastComputerUseEnabled, skillsFromHistoryEnabled, followThroughEnabled, followThroughUntilDoneEnabled, terminalProgressEnabled, clearStatusEnabled, nonblockingHandoffsEnabled, sendWhileWorkingEnabled, steerRunEnabled, runSignalsEnabled, quickAnswersEnabled, richAnswersEnabled, checkedSpacesEnabled, agentInterpretationEnabled, assistantVoiceEnabled, browserJobsEnabled, continuationEnabled, evidenceGoalChecksEnabled, learnedSkillsEnabled, renderedReadsEnabled, evidenceOnlyEnabled, priceSummaryEnabled, readableQuotesEnabled, onePassChecksEnabled, lightLongChatsLimit, fewerTurnsEnabled, clearToolsEnabled, sourceLabelsEnabled, researchPagesEnabled, hostPaths, loadSettings, museParityEnabled, personalAgentEnabled, prepareDirectories, proactiveAgentEnabled, publicLookupEnabled, quietDiscoveryAvailable, quietDiscoveryEnabled, vertexADCEnabled, writeJSON, type CustomProvider, type HostPaths, type HostSettings, type LocalMachine } from "./config";
import { Logger } from "./logs";
import { Providers, customProviderID, failureState, httpState, isLocalProvider, localMachines, machinePrefix, modelFailure, signInRefused, withSendTimes, withoutMachine, type ProviderInfo } from "./providers";
import { connectionConflict, connectionRef, connectionUnavailable } from "./model-connections";
import { SignIns } from "./sign-in";
import { findLocalServers, normalAddress } from "./local-servers";
import { computerPlansEnabled, computerTrustEnabled, connectionCheckMs, modelChoiceEnabled, modelConnectionsEnabled, modelRoutePinEnabled, modelUsageEnabled, unlockRecordEnabled, personalLearningEnabled, providerSignInEnabled, talkGuideEnabled, windowViewEnabled } from "./config";
import { UsageLedger } from "./model-usage";
import { Unlocks } from "./unlocks";
import { chatLinkReportPath, computerFieldReceiptsEnabled, desktopProgressEnabled, taskGrantsEnabled, implicitPlanningEnabled, watchPreflightRequested } from "./config";
import { dataSettingsEnabled, messageGrantsEnabled, personalInitiativeEnabled, proactiveMessagesEnabled, reviewCardEnabled, wholeFrontEnabled, oneVoiceEnabled } from "./config";
import { routineKindOf, routineTitle } from "./vm/routines";
import { hostTimeZone } from "./vm/schedules-recurrence";
import { MediaClient } from "./media";
import { Notifications, noticeText, preview, reviewNotice, type Notice, type NoticeText } from "./notifications";
import { reviewName } from "./review-card";
import { pictureFile, pictureLimit } from "./vm/capture-marks";
import { NativePush } from "./native-push";
import { changeFeedEnabled, combineDifferenceEnabled, editOrderEnabled, nativePushEnabled, nativeRerunInputsEnabled, offlineEditsEnabled, remoteAccessEnabled } from "./config";
import { defaultRunLimitMinutes, keepAwakeAfterMs, keepAwakeReleaseMs, keepAwakeRunsEnabled, keepAwakeTickMs, runBeatMs, runCardEnabled, runLimitMsOverride, runLimitStepsOverride, runLimitsEnabled, runTickMs } from "./config";
import { answersPress, Health } from "./health";
import { caffeinateCommand, holdAwake, type Hold } from "./keep-awake";
import { Made, madeFolder } from "./made";
import { RelayChats } from "./remote-access/relay-chats";
import { MessageQueue, queueRouteKey, type QueuedMessage } from "./message-queue";
import { TalkTurns } from "./talk";
import { ActiveRuns } from "./active-runs";
import { ChangeLog, changeKey } from "./change-log";
import { CommandLog } from "./command-log";
import { Inbox } from "./inbox";
import { cookieName, Devices, encryptedTransport, requestChannels } from "./auth";
import { BrowserExtensions } from "./vm/browser/extensions";
import { BrowserManager } from "./vm/browser/manager";
import type { ChatSeen, ComputerRun, VMContext, VMEvent } from "./vm/context";
import { createVM } from "./vm/index";
import { PageCalls, pageCatalog } from "./page-calls";
import { bridgeVersion } from "./file-page";
import { factories, phoneFactories } from "./vm/modules";
import { phoneReminders } from "./vm/phone";
import { NoBrowser } from "./vm/browser/none";
import { allowTestOrigins } from "./vm/net";
import type { LocalConnection } from "./connections";
import { Computer, type Readiness } from "./computer";
import { DataControls } from "./data-controls";
import { GlobalSearch } from "./global-search";
import { HTTPError } from "./http";
import { BesideRuns } from "./vm/beside";
import { Approvals } from "./vm/approvals";
import { requestedPublicLookup } from "./vm/public-lookup";
import { automaticHelpChoice, discoveryLinks, requestsChatOnly } from "./vm/discovery";
import { canonicalJSON, isObject, sha256 } from "./vm/services/support";
import { retainedInputKind, type RetainedTurn, type RerunReceipt, type SideReview, type TurnChoice } from "../../../packages/agent/src/adapters/linux/message-actions-contract";

/** Decision 0064: what the Host's computer says about itself, for devices' connection status: going to sleep or awake again (from the Mac app), or OpenOx closing. */
export type HostPower = { sleeping: boolean; since: string; reason?: "lid" | "idle" | "user" | "battery"; onPower?: boolean;
  lastSleep?: { from: string; to: string; reason?: "lid" | "idle" | "user" | "battery" } };
export type HostEvent = ({ type: "conversation"; id: number } | ({ type: "stream"; id: number } & StreamUpdate) | { type: "settings" } | { type: "devices" }
  | { type: "content"; epoch: number } | { type: "host"; power?: HostPower; readiness?: Readiness; closing?: true } | { type: "commands"; conversationId: number } | VMEvent)
  /** Decision 0105, step 2 (2a): the change log's number for a change, given as its event is sent. */
  & { seq?: number };
export interface HostOptions { data: string; hostID: string; version: string; quiet?: boolean; browserCookieName?: string }
/** Decision 0083 (part 2b): This iPhone put away, as its backup (until a date) or its archive. */
export type ReadOnly = { kind: "backup" | "archive"; until?: string };
/** Decision 0085: an away space, the phone core standing in for a computer that can't be reached: its name as its page shows it, whether it's a Mac, and why. */
export type Away = { computer: string; machine: "mac" | "computer"; cause: "asleep" | "away"; since: string };
export type HostContentSnapshot = { profile: Awaited<ReturnType<LinuxProfile["contentSnapshot"]>>; vm: Awaited<ReturnType<Awaited<ReturnType<typeof createVM>>["contentSnapshot"]>> };

const describe = (error: unknown) => error instanceof Error ? error.stack ?? error.message : String(error);

/** Decision 0062 (and 0105, step 3, 3d): a chat's title, pin, archive and recall, as the chat menus change them. */
export type ChatChange = { title?: string; favorite?: boolean; archived?: boolean; recall?: boolean };
export type SideChange = { title: string } | { favorite: boolean } | { archived: boolean } | { deleted: true };
export type { SideReview, TurnChoice };
type BranchReceipt = { requestId: string; branch: TurnChoice; id: number };
const sideConflict = () => new HTTPError(409, "This chat changed or has work in progress. Review it again.");
/** Decision 0062: what of a chat's pin, archive and recall this Host doesn't offer, as the chat menu's route says it (undefined: it offers them). */
export const chatChangeUnavailable = (change: { favorite?: unknown; archived?: unknown; recall?: unknown }) =>
  (change.favorite !== undefined || change.archived !== undefined) && !appShellEnabled() ? "Pinning and archiving chats aren't available on this Host."
    : change.recall !== undefined && !richAnswersEnabled() ? "Recent chats aren't used on this Host." : undefined;
/** Decision 0105 (step 3, 3d): a chat's title, pin, archive and recall as its summary has them, and which of them changed. */
const chatValues = (summary: { title: string; favorite: boolean; archived?: boolean; recallOff?: boolean }): Record<ChatField, unknown> =>
  ({ title: summary.title, favorite: summary.favorite, archived: summary.archived === true, recall: summary.recallOff !== true });
const chatChanged = (before: Record<ChatField, unknown>, after: Record<ChatField, unknown>) => chatFields.filter(field => before[field] !== after[field]);
const scopedChatContext = () => (evidenceOnlyEnabled() || richAnswersEnabled()) && (personalInitiativeEnabled() || modelRoutePinEnabled() || personalLearningEnabled());
const chatExclusionAvailable = () => quietDiscoveryAvailable() || scopedChatContext();

type Listed = { id?: unknown; root?: unknown; max_model_len?: unknown };

async function listedModels(baseUrl: string, key?: string) {
  const response = await fetch(`${baseUrl}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: "error", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (((await response.json()) as { data?: Listed[] }).data ?? []).filter(entry => typeof entry.id === "string" && entry.id);
}

async function servedContext(baseUrl: string, models: string[], key?: string) {
  try {
    const lengths = (await listedModels(baseUrl, key)).filter(entry => models.includes(String(entry.id))).map(entry => Number(entry.max_model_len))
      .filter(length => Number.isSafeInteger(length) && length >= 4_096);
    return lengths.length ? Math.min(...lengths) : undefined;
  } catch { return undefined; }
}

function weightGroups(listed: Listed[]) {
  const groups = new Map<string, { weights: string; ids: string[]; contextLength: number | null }>();
  for (const entry of listed) {
    const id = String(entry.id);
    const root = typeof entry.root === "string" && entry.root ? entry.root : id;
    const group = groups.get(root) ?? { weights: root.split("/").filter(Boolean).at(-1) ?? id, ids: [], contextLength: null };
    group.ids.push(id);
    const length = Number(entry.max_model_len);
    if (Number.isSafeInteger(length) && length > 0) group.contextLength = length;
    groups.set(root, group);
  }
  return [...groups.values()];
}

function unreachable(address: string, failure: unknown) {
  const message = failure instanceof Error ? `${failure.name} ${failure.message}` : String(failure);
  const status = /HTTP (\d{3})/.exec(message)?.[1];
  if (status) return `${address} answered with HTTP ${status}. Check the address; most model servers use a path ending in /v1.`;
  if (/TimeoutError|timed? ?out/i.test(message)) return `${address} didn't answer within 5 seconds. Check that the computer is on and its model server is running.`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|DNS/i.test(message)) return `No computer called ${address} was found on the network. Check the name.`;
  return `Couldn't connect to ${address}. Check the address and that its model server is running.`;
}

export function machineURL(address: string) {
  const trimmed = address.trim();
  if (!trimmed) throw new Error("Enter the machine's address");
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`); } catch { throw new Error("Enter an address such as spark-2:8000 or http://192.168.1.20:11434"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Use an http:// or https:// address");
  if (modelConnectionsEnabled() && (url.username || url.password)) throw new Error("Enter an address without credentials.");
  if (url.pathname === "/" || !url.pathname) url.pathname = "/v1";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export class Host {
  readonly paths: HostPaths;
  readonly logs: Logger;
  readonly providers: Providers;
  /** Decision 0090 (`OPENOX_MODEL_USAGE`): what this computer counted of each connection's and model's replies. */
  usage?: UsageLedger;
  unlocks?: Unlocks;
  readonly devices: Devices;
  readonly hostID: string;
  readonly version: string;
  /** Decision 0107 (2d-1): the version of Space pages' bridge (`bridgeVersion`), made as the Host starts; said with OPENOX_KEPT_PAGES. */
  readonly pageBridge: string;
  readonly browserCookieName: string;
  settings: HostSettings;
  profile!: LinuxProfile;
  browser!: BrowserManager;
  localConnection: LocalConnection | null = null;
  localWorkspaceOrigin: string | null = null;
  /** The address phones use (--url, OPENOX_PUBLIC_URL or Tailscale); set with OPENOX_NATIVE_APPS (decision 0047). */
  publicOrigin: string | null = null;
  /** The Host's own loopback port, for the Tailscale setup command (decision 0047). */
  localPort: number | null = null;
  /** Decision 0084: the relay channel while remote access is on, and the chats whose work came through it (the agent may not use the computer there unless the screen gate is on). */
  relayChannel: { hostname: string } | null = null;
  relayChats = RelayChats.unused();
  /** Decision 0098 (`OPENOX_SEND_WHILE_WORKING`): the messages the person sent while a chat worked; each goes, in order and one at a time, once the chat is free. */
  queue = MessageQueue.unused();
  /** Decision 0100 (`OPENOX_RUN_LIMITS`): the requests the person made that are working, so that a start after the Host's end can say one was cut short. */
  runs = ActiveRuns.unused();
  /** Decision 0103 (`OPENOX_RUN_CARD`): what the agent's commands are doing, in memory, for the Run card. */
  commands?: CommandLog;
  /** Decision 0105, step 2 (2a, `OPENOX_CHANGE_FEED`): the workspace's change log, so a device that was away reads again only what changed. */
  changeLog?: ChangeLog;
  /** Decision 0108: what the agent changed in the shared git folders this chat's commands ran in (OPENOX_RUN_CHANGES), read when the Changes sheet asks. */
  get folderChanges() { return this.vm?.changes; }
  /** Decision 0113 (§5): the marks on the pictures the agent took of its pages (OPENOX_CODE_CAPTURE). */
  get captureMarks() { return this.vm?.captures; }
  /** Decision 0118: the folders approved for a chat, and ending them. */
  get chatApprovals() { return this.vm?.chatApprovals; }
  private runsClosed = false;
  private runBeat?: ReturnType<typeof setInterval>;
  /** Decision 0101 (`OPENOX_KEEP_AWAKE_RUNS`): the hold on the Mac's sleep while a long request works, when it was last wanted, the requests whose chat has been told, and the last warning. */
  private awake?: Hold;
  private awakeUnwanted?: number;
  private readonly awakeTold = new Set<string>();
  private awakeWarned = 0;
  private awakeTimer?: ReturnType<typeof setInterval>;
  private readonly draining = new Set<number>();
  /** Decision 0105 (step 4, 4b): chats an Undo replaced by a fork, and the fork: what waits for one when it's gone goes to the fork. */
  private readonly replacedBy = new Map<number, number>();
  /** How many times a waiting message's start was refused for a reason other than a busy chat. */
  private readonly attempts = new Map<string, number>();
  /** Decision 0120: the run a message the person typed has started in a chat, while it works: what a steer is sent to, and whether the run began as relay work (the chat was the relay's when it started). */
  private readonly ownRuns = new Map<number, { request: string; relay: boolean; direct?: true; computer?: ComputerRun; window?: ComputerRun; fieldReceipt?: true }>();
  readonly talk = new TalkTurns(this);
  private queueSweep?: ReturnType<typeof setInterval>;
  /** Looks for the Tailscale address again when none is configured, after the owner may have just set Tailscale up. */
  refreshPublicOrigin: (() => Promise<void>) | null = null;
  /** Decision 0049: the computer bridge, for remote control (OPENOX_REMOTE_CONTROL) and computer use (OPENOX_COMPUTER_USE). */
  computer: Computer | null = null;
  /** Decision 0299: how the computer is doing, what the agent started on it, and what OpenOx left there. */
  health?: Health;
  /** Set while the local console runs: a fresh one-use console link, opened only by the Host itself (decision 0042). */
  localConsoleLink: (() => string) | null = null;
  /** Decision 0083 (part 2b): This iPhone put away can be read, and nothing in it changes. The app sets it (never saved); `handleAPI` refuses changes. */
  readOnly: ReadOnly | null = null;
  setReadOnly(value: ReadOnly | null) {
    this.readOnly = value ? { kind: value.kind, ...value.until ? { until: value.until } : {} } : null;
    this.logs.info("phone", value ? `read-only kind=${value.kind}` : "read-only off");
  }
  /** Decision 0085: set by the app on an away space's core (never saved); its pages and its agent say which computer it stands in for. */
  away: Away | null = null;
  setAway(value: Away | null) {
    const since = value && Number.isFinite(Date.parse(value.since)) ? new Date(Date.parse(value.since)).toISOString() : new Date().toISOString();
    // One line: the name goes into what the agent is told.
    const next: Away | null = value ? { computer: String(value.computer).replace(/\s+/g, " ").trim().slice(0, 80) || "your computer", machine: value.machine === "mac" ? "mac" : "computer",
      cause: value.cause === "asleep" ? "asleep" : "away", since } : null;
    if (JSON.stringify(next) === JSON.stringify(this.away)) return;
    this.away = next;
    this.logs.info("phone", next ? `away cause=${next.cause}` : "away off");
    this.emit({ type: "settings" });
  }
  /** Opens a link in the Host owner's desktop session (BROWSER, else the system opener). Tests replace it. */
  openURL = async (url: string) => {
    const command = process.env.BROWSER || (process.platform === "darwin" ? "/usr/bin/open" : "xdg-open");
    const child = Bun.spawn([command, url], { stdout: "ignore", stderr: "ignore" });
    if (await child.exited) throw new Error("Could not open the workspace on this computer");
  };
  readonly media = new MediaClient();
  /** Decisions 0087 and 0089: account sign-in to a model provider, run here and finished on this computer. */
  readonly signIns: SignIns;
  notifications!: Notifications;
  /** Decision 0086 (CW-0): the phones that get a message while their app is closed; present only with `OPENOX_NATIVE_PUSH` and a sender. */
  nativePush: NativePush | null = null;
  private inbox?: Inbox;
  readonly pageCalls = new PageCalls({ handler: name => this.vm?.functions.handlers[name], profile: () => this.profile,
    authorizePage: (call, previous) => this.pageAuthority(call, previous),
    released: async owner => {
      try { await this.vm?.functions.conversationRemoved?.(owner); }
      catch (error) { this.logs.warning("page-calls", `A closed page's release failed: ${describe(error)}`); }
    } });
  active: number | null = null;
  private vm?: Awaited<ReturnType<typeof createVM>>;
  async conversationWatches(id: number) { return this.vm ? this.vm.conversationWatches(id) : []; }
  /** Decision 0106: the person stopped a chat; the children its agent started stop with it. */
  async conversationStopped(id: number) { await this.vm?.functions.conversationStopped?.(id); }
  async stopConversation(id: number) {
    this.holdQueue(id);
    const running = await this.profile.stop(id);
    await this.conversationStopped(id);
    return running;
  }
  private listeners = new Set<(event: HostEvent) => void>();
  private changes = new Set<number>();
  private timer?: ReturnType<typeof setTimeout>;
  private closing = false;
  private watcher?: ReturnType<typeof setInterval>;
  /** Decision 0072: the proactive look at the last day's requests for skills to learn. */
  private skillReview?: ReturnType<typeof setTimeout>;
  private settingsWrites: Promise<void> = Promise.resolve();
  private discoveryEpoch = 0;
  /** Decision 0062: arrangements of the app shell's Tabs, one at a time. */
  private arranging: Promise<void> = Promise.resolve();
  readonly dataControls: DataControls;
  readonly globalSearch = new GlobalSearch(this);
  private contentPhase: "open" | "holding" | "resuming" | "failed" = "open";
  private contentRequests = 0;

  private constructor(options: HostOptions, paths: HostPaths, logs: Logger, settings: HostSettings, providers: Providers, devices: Devices) {
    this.paths = paths;
    this.logs = logs;
    this.settings = settings;
    this.providers = providers;
    this.devices = devices;
    this.hostID = options.hostID;
    this.version = options.version;
    this.pageBridge = bridgeVersion(pageCatalog().contracts);
    this.browserCookieName = options.browserCookieName ?? cookieName;
    this.dataControls = new DataControls(this);
    providers.onStatus = () => this.emit({ type: "settings" });
    this.signIns = new SignIns({ providers, logs, openURL: url => this.openURL(url), deviceID: () => this.providerDeviceId(), changed: () => this.modelSettingsChanged() });
  }

  static async open(options: HostOptions) {
    if (options.browserCookieName !== undefined && !/^[A-Za-z0-9_]{1,80}$/.test(options.browserCookieName)) throw new Error("Invalid browser cookie name");
    const paths = hostPaths(options.data);
    await prepareDirectories(paths);
    const logs = new Logger(paths.logs, options.quiet);
    const settings = await loadSettings(paths);
    const providers = await Providers.open(paths.credentials, localMachines(settings), { vertexADC: vertexADCEnabled() });
    const devices = await Devices.open(paths);
    if (localHostEntryEnabled()) await devices.ensureLocal(process.platform === "darwin" ? "This Mac (Host)" : "This computer (Host)");
    const host = new Host(options, paths, logs, settings, providers, devices);
    if (providers.connections) await host.modelSettingsChanged();
    const changeFile = join(paths.data, "change-log.json");
    if (changeFeedEnabled()) host.changeLog = await ChangeLog.open(changeFile, settings.profile.id, message => logs.warning("changes", message));
    else await ChangeLog.remove(changeFile);
    if (modelUsageEnabled()) {
      host.usage = await UsageLedger.open(join(paths.data, "model-usage.json"), hostTimeZone, error => logs.warning("usage", describe(error)));
      providers.counting(message => host.usage?.record(message));
    }
    if (unlockRecordEnabled()) host.unlocks = await Unlocks.open(join(paths.data, "unlocks.json"), error => logs.warning("computer", `record of unlocks: ${describe(error)}`));
    // Decision 0064: with the app shell, the Mac app's bridge also brings the Mac's sleep notice and its Keep awake switch.
    if (remoteControlEnabled() || computerUseEnabled() || appShellEnabled() && process.platform === "darwin") host.computer = await Computer.open(host, paths.data);
    else await Computer.close(paths.data);
    if (computerHealthEnabled()) {
      host.health = new Health({ away: async () => await host.computer?.awayIn() ?? 0, working: () => host.profile.working, changed: id => host.changed(id), log: text => logs.info("health", text),
        post: async (chat, note) => {
          const choice = host.defaultModel(), id = chat ?? (await host.profile.mainConversation(choice ? { createWith: choice } : {})).id, quiet = answersPress(note);
          if (id === null) throw new Error("There is no Main chat to say it in.");
          await host.profile.postNotice(id, { ...note }, { keepRead: quiet });
          if (!quiet) host.notify({ tag: `health-${note.reason}`, url: `/#/c/${id}`, urgency: "high", title: () => "OpenOx", body: language => language === "zh-Hans" ? note.summaryZh : note.summary }, "needsAttention");
          return id;
        },
        say: async (chat, text) => {
          void host.submit(chat, text, [], undefined, crypto.randomUUID()).then(result => { if (result.outcome === "failed") logs.warning("health", `run failed conversation=${chat}: ${result.error}`); }, error => logs.error("health", describe(error)));
        } }, new Made(madeFolder(paths.data)), join(paths.data, "health.json"));
    }
    host.notifications = await Notifications.open(join(paths.data, "push.json"), logs, (process.env.OX_HOST_TEST_PUSH ?? "").split(",").map(origin => origin.trim()).filter(Boolean));
    if (nativePushEnabled()) host.nativePush = await NativePush.open(paths.data, process.env.OPENOX_PUSH_RELAY_URL!, logs);
    if (remoteAccessEnabled()) host.relayChats = await RelayChats.open(join(paths.data, "relay-chats.json"), settings.profile.id, message => logs.warning("relay", message));
    if (sendWhileWorkingEnabled()) host.queue = await MessageQueue.open(join(paths.data, "queued-messages.json"), settings.profile.id, message => logs.warning("queue", message));
    if (runLimitsEnabled()) host.runs = await ActiveRuns.open(join(paths.data, "active-runs.json"), settings.profile.id, message => logs.warning("runs", message));
    if (runCardEnabled()) host.commands = new CommandLog(chat => host.emit({ type: "commands", conversationId: chat }));
    if (personalAgentEnabled()) host.inbox = new Inbox(() => host.profile.inbox, host.notifications, logs, () => host.emit({ type: "notifications" }));
    await host.notifications.keep(new Set((await devices.list()).map(device => device.id)));
    await host.nativePush?.keep(new Set((await devices.list()).map(device => device.id)));
    host.subscribe(event => {
      if (event.type === "devices") void devices.list().then(list => { const owners = new Set(list.map(device => device.id)); void host.nativePush?.keep(owners); return host.notifications.keep(owners); }).catch(error => logs.warning("notifications", describe(error)));
    });
    allowTestOrigins((process.env.OX_HOST_TEST_ORIGINS ?? "").split(",").map(origin => origin.trim()).filter(Boolean));
    const directory = join(paths.profiles, settings.profile.id), root = join(directory, "vm");
    try { await host.dataControls.load(); }
    catch {
      host.contentPhase = "failed";
      logs.warning("data-controls", "Confirmed content-operation storage is unavailable; content consumers and workers remain gated.");
      return host;
    }
    host.browser = phoneHostEnabled() ? new NoBrowser({ onChange: () => host.emit({ type: "pages" }), onWarning: message => logs.warning("browser", message) }) as unknown as BrowserManager : new BrowserManager({ userDataDir: join(root, "browser"), ownedRecovery: personalAgentEnabled(),
      ...(browserJobsEnabled() ? { extensions: () => new BrowserExtensions(join(root, "browser-extensions")).paths() } : {}),
      onChange: () => host.emit({ type: "pages" }), onWarning: message => logs.warning("browser", message) });
    await host.browser.prepare();
    // Rich pages: the assistant's tabs close after 10 idle minutes (OPENOX_BROWSER_IDLE_MS), so finished tasks don't keep pages running; the browser and its logins stay.
    if (richAnswersEnabled() && browserJobsEnabled()) {
      const idleMs = Math.max(1_000, Number(process.env.OPENOX_BROWSER_IDLE_MS) || 10 * 60_000);
      const sweep = setInterval(() => void host.browser?.closeIdle(idleMs, id => host.profile?.busy(id) ?? true).catch(error => logs.warning("browser", `idle close failed: ${String(error)}`)),
        Math.min(60_000, Math.max(500, idleMs / 4)));
      sweep.unref?.();
    }
    const context: VMContext = {
      hostID: options.hostID, version: options.version, logs, providers, browser: host.browser,
      paths: { root, data: paths.data, state: join(root, "state"), browser: join(root, "browser"), repositories: join(root, "repositories"), local: join(root, "repositories", "local"),
        bundled: join(import.meta.dir, "..", "..", "shared", "Resources", "OxServices.bundle"), scratch: join(root, "scratch") },
      profile: () => host.profile, submit: (...args) => host.submitTask(false, ...args), settings: () => host.settings, updateSettings: (change, verify) => host.updateSettings(change, verify),
      defaultModel: () => host.defaultModel(), emit: event => host.emit(event), notify: notice => host.notify(notice), ...host.commands ? { commands: host.commands } : {},
      onDiscoveryInput: wake => host.subscribe(event => { if (["goals", "todos", "watches", "schedules", "settings", "services", "secrets", "repositories"].includes(event.type)) wake(); }),
      discoveryEpoch: () => host.discoveryEpoch,
      discoveryReports: () => host.vm!.discoveryReports(),
      quietConnectorProofs: () => host.vm!.quietConnectorProofs(),
      pollQuietConnectors: signal => host.vm!.pollQuietConnectors(signal),
      notificationProblem: () => host.inbox?.failure ?? null,
      contentBlocked: () => host.contentPhase === "holding" || host.contentPhase === "failed",
      contentEpoch: () => host.contentEpoch, withContentEpoch: (epoch, work) => host.withRPCContent(epoch, work),
      ownerActive: async owner => (await host.devices.list()).some(device => device.id === owner),
      deviceName: async owner => (await host.devices.list()).find(device => device.id === owner)?.name,
      serviceDependencies: domain => host.vm!.serviceDependencies(domain),
      permissionSchedules: () => host.vm!.permissionSchedules(),
      familiarWebVisit: url => host.vm!.familiarWebVisit(url),
      savedLogin: site => host.vm!.savedLogin(site), saveLogin: (url, username, password) => host.vm!.saveLogin(url, username, password),
      spaceConnectionProof: domain => host.vm!.spaceConnectionProof(domain),
      spaceTask: call => host.vm!.spaceTask(call),
      goalTask: id => host.vm!.goalTask(id),
      computer: () => host.computer, health: () => host.health, relayOrigin: id => host.relayChats.has(id),
      computerRun: id => host.ownRuns.get(id)?.computer,
      windowRun: id => host.windowRun(id),
      relayWork: (request, id) => { if (id !== null && requestChannels.has(request)) host.relayChats.add(id); },
      answerCard: (request, id, promptId, response) => host.answerCard(request, id, promptId, response),
      applyChatChange: (id, key, at, change) => host.applyChatChange(id, key, at, change),
      renameSuggested: editOrderEnabled() ? (id, before, title) => host.chatTurn(async () => {
        if ((await host.profile.chatEdits.times(id)).title !== undefined || (await host.profile.summary(id)).title !== before) return false;
        if (before !== title) await host.profile.rename(id, title);
        return true;
      }) : undefined,
      applyChatDelete: (id, key, seen) => host.applyChatDelete(id, key, seen),
      relayInherit: (from, to) => host.relayChats.inherit(from, to),
      chatReplaced: (from, to) => { host.chatReplaced(from, to); },
      relayMark: id => host.relayChats.add(id),
      relayForget: id => host.relayChats.delete(id),
      relayTouch: (request, taskId) => { if (!requestChannels.has(request)) return false; host.relayChats.addTask(taskId); return true; },
      relayAuthor: taskId => host.relayChats.addTask(taskId),
      relayAuthored: taskId => host.relayChats.hasTask(taskId),
      relayClear: taskId => host.relayChats.deleteTask(taskId),
      continueChat: (id, text, follow) => host.submitTask(false, id, text, [], { continuation: true }, crypto.randomUUID(), undefined, undefined, undefined, { trusted: true, title: follow.title }),
      chatNotice: (id, notice, options) => host.profile.postNotice(id, notice, options),
      conversationStopped: id => host.conversationStopped(id),
      ...(phoneHostEnabled() ? { deviceReminders: () => phoneReminders(host.profile, host.settings, host.away !== null), away: () => host.away } : {}),
      todosChanged: async () => { await host.vm?.todosChanged(); },
      disabledSkills: () => host.vm?.disabledSkills() ?? new Set<string>(),
      setSkillEnabled: async (name, enabled) => { await host.vm?.setSkillEnabled(name, enabled); },
      forgetSkill: async name => { await host.vm?.forgetSkill(name); },
    };
    host.vm = await createVM(context, phoneHostEnabled() ? phoneFactories : factories);
    if (host.dataControls.pending) {
      host.contentPhase = "holding";
      try { await host.dataControls.recover(); }
      catch {
        host.contentPhase = "failed";
        logs.warning("data-controls", "Confirmed Reset remains incomplete; no content worker or Profile execution was started.");
        return host;
      }
      host.contentPhase = "open";
    }
    // Decision 0105 (2a): a reset finished just now (or before a restart) erased the workspace the log was kept for.
    host.changeLog?.contentEpoch(host.contentEpoch);
    host.profile = await LinuxProfile.open({ directory, profileID: settings.profile.id, hostID: options.hostID, functions: host.vm.functions,
      ...(publicLookupEnabled() ? { publicLookup: (id: number) => Approvals.for(context.paths.state).publicLookup(id) } : {}),
      retainMovedReferences: museParityEnabled(),
      directTools: museParityEnabled(),
      directSpaceList: !!chatLinkReportPath(), desktopProgress: desktopProgressEnabled(), watchPreflight: watchPreflightRequested(), taskGrants: taskGrantsEnabled(), ownSteps: implicitPlanningEnabled(),
      evidenceOnly: evidenceOnlyEnabled(), researchPages: researchPagesEnabled(), priceSummary: priceSummaryEnabled(), sourceLabels: sourceLabelsEnabled(), readableQuotes: readableQuotesEnabled(), onePassChecks: onePassChecksEnabled(), lightLongChats: lightLongChatsLimit(), fewerTurns: fewerTurnsEnabled(), wholeResults: wholeFrontEnabled(), clearTools: clearToolsEnabled(), evidenceGoalChecks: evidenceGoalChecksEnabled(), renderedReads: renderedReadsEnabled(),
      agentInterpretation: agentInterpretationEnabled(), continuation: continuationEnabled(), browserJobs: browserJobsEnabled(), assistantVoice: assistantVoiceEnabled(), richAnswers: richAnswersEnabled(), quickAnswers: quickAnswersEnabled(), checkedSpaces: checkedSpacesEnabled(),
      phone: phoneHostEnabled(), ...(phoneHostEnabled() ? { away: () => host.away } : {}), plainModel: provider => host.providers.plain(provider), followThrough: followThroughEnabled(), followThroughUntilDone: followThroughUntilDoneEnabled(), terminalProgress: terminalProgressEnabled(), computerTrust: computerTrustEnabled(), messageGrants: messageGrantsEnabled(), clearStatus: clearStatusEnabled(), oneVoice: oneVoiceEnabled(), nonblockingHandoffs: nonblockingHandoffsEnabled(), fastComputerUse: fastComputerUseEnabled(), skillsFromHistory: skillsFromHistoryEnabled(), onLog: (category, line) => logs.info(category, line),
      ...(learnedSkillsEnabled() ? { learnedSkills: true, renderPage: (url: string, code: string | undefined, signal: AbortSignal) => host.renderPage(url, code, signal) } : {}),
      ...(personalLearningEnabled() ? { onSkillsChange: () => host.emit({ type: "skills" }), personalLearning: (id: number, text: string) => Approvals.for(context.paths.state).personalRequest(id)
        && !host.relayChats.has(id) && !requestsChatOnly(text) && !/\b(?:keep (?:it|this) private|private (?:request|chat)|(?:do not|don['’]t|never) learn)\b|(?:不要|别)(?:学习|记下)|仅限本聊天/iu.test(text) } : {}),
      ...(researchPagesEnabled() ? { onResearchPage: (page: { spaceId: string; title: string }) => host.researchPageReady(page) } : {}),
      personalInitiative: personalInitiativeEnabled(), ...computerHealthEnabled() ? { openNotice: () => host.health?.open() } : {},
      ...(scopedChatContext() ? {
        contextRequest: (id: number, text: string) => Approvals.for(context.paths.state).personalRequest(id) && !requestsChatOnly(text),
      } : {}),
      ...(proactiveAgentEnabled() ? { planning: { defaultReminderTime: () => host.settings.defaultReminderTime ?? null, quietDiscovery: () => !evidenceOnlyEnabled() && quietDiscoveryEnabled(host.settings) } } : {}),
      ...(museParityEnabled() ? { messageActionsEpoch: () => host.contentEpoch } : {}),
      // Decision 0105: fields are dated for changes made away from the Host (step 3), and on This iPhone for merging back by difference (step 4, 4a-2).
      identityEnabled: museParityEnabled(), fieldTimes: offlineEditsEnabled() || combineDifferenceEnabled(), offlineCards: offlineEditsEnabled(), onApprovalRecorded: () => host.emit({ type: "approvalHistory" }),
      models: withSendTimes(providers.models, providers.profileConnections ? (ref, id) => providers.profileModel(ref, id) : undefined),
      modelConnections: providers.profileConnections, onChange: id => host.changed(id), onStream: (id, update) => host.emit({ type: "stream", id, ...update }),
      ...modelRoutePinEnabled() ? { routePinned: (id: number) => host.draining.has(id) } : {},
      onSettled: (id, outcome, requestID, request) => host.finished(id, outcome, requestID, request), onAttention: (id, request) => host.attention(id, request),
      onHandoff: (id, text, title) => host.handoffAnswered(id, text, title),
      ...(steerRunEnabled() ? { afterTools: (id: number) => host.handOverSteers(id) } : {}),
      ...(computerFieldReceiptsEnabled() ? { fieldReceiptScope: (id: number) => {
        const run = host.ownRuns.get(id), computer = host.computer, target = host.queueTarget(id);
        if (!computerFieldReceiptsEnabled() || !run?.fieldReceipt || !run.computer || run.computer.correction() ||
          !target || computer?.planEpoch === undefined || run.computer.epoch !== host.contentEpoch) return;
        return `${target}:${computer.planEpoch}:${computer.personEpoch}`;
      } } : {}),
      onReport: error => logs.error("agent", describe(error)) });
    if (richAnswersEnabled() && browserJobsEnabled()) Approvals.for(context.paths.state).searchJob = id => host.profile.searchJob(id);
    if (richAnswersEnabled()) Approvals.for(context.paths.state).discoveryRun = id => host.profile.discoveryRun(id);
    await host.inbox?.start();
    await host.vm.start();
    // Decision 0100: a request that was working when the Host last ended is told of in its chat, once, before anything waiting goes; the working ones are seen again each beat.
    if (runLimitsEnabled()) {
      await host.recoverRuns();
      host.runBeat = setInterval(() => host.runs.beat(Date.now()), runBeatMs());
      host.runBeat.unref?.();
      // Decision 0101: a long request holds the Mac awake.
      if (keepAwakeRunsEnabled()) {
        host.awakeTimer = setInterval(() => void host.keepAwakeTick().catch(error => host.logs.warning("keep-awake", describe(error))), keepAwakeTickMs());
        host.awakeTimer.unref?.();
      }
    }
    // Decision 0098: what was waiting when the Host last closed goes once its chat is free.
    if (sendWhileWorkingEnabled()) {
      host.queueSweep = setInterval(() => { for (const chat of host.queue.chats()) void host.drain(chat); }, Math.max(50, Number(process.env.OPENOX_QUEUE_SWEEP_MS) || 2_000));
      host.queueSweep.unref?.();
    }
    logs.info("host", `Profile ${settings.profile.id} opened`);
    if (skillsFromHistoryEnabled() && proactiveAgentEnabled()) {
      const review = (delay: number) => {
        host.skillReview = setTimeout(() => void host.profile.reviewLearnedSkills().catch(error => logs.warning("skills", `review failed: ${describe(error)}`))
          .finally(() => review(3 * 3_600_000)), delay);
        host.skillReview.unref?.();
      };
      review(20 * 60_000);
    }
    host.watcher = setInterval(() => {
      void devices.changed().then(changed => { if (changed) host.emit({ type: "devices" }); }, error => logs.warning("devices", describe(error)));
    }, 5_000);
    void host.health?.start().catch(error => logs.warning("health", describe(error)));
    return host;
  }

  get contentEpoch() { return this.dataControls.epoch; }
  async withContentRequest<T>(request: Request, mutation: boolean, work: () => Promise<T>) {
    if (this.contentPhase === "failed") throw new HTTPError(503, "Confirmed content recovery is incomplete. Read Data controls status before continuing.");
    if (this.contentPhase !== "open") throw new HTTPError(409, "A content operation holds this workspace. Wait for its verified result.");
    if (mutation && this.contentEpoch > 0 && request.headers.get("x-openox-content-epoch") !== String(this.contentEpoch)) {
      throw new HTTPError(409, "This request belongs to an old or unknown content epoch. Reload before creating new content.");
    }
    this.contentRequests++;
    try { return await work(); } finally { this.contentRequests--; }
  }
  async withRPCContent<T>(epoch: number, work: () => Promise<T>) {
    if (epoch !== this.contentEpoch || this.contentPhase !== "open") throw new HTTPError(409, "The workspace changed or is held by a content operation. Reconnect before continuing.");
    this.contentRequests++;
    try { return await work(); } finally { this.contentRequests--; }
  }
  async vmContentSnapshot() {
    if (!this.vm) throw new HTTPError(503, "Content recovery is incomplete.");
    return this.vm.contentSnapshot();
  }
  async resetVMContent(expected: Record<string, string | null>) {
    if (!this.vm) throw new HTTPError(503, "The original VM content owners are unavailable.");
    // Pages left open are dropped, not released as conversations (content is closed now); nothing about them may stop a confirmed reset.
    try { this.pageCalls.resetContent(); }
    catch (error) { this.logs.warning("data-controls", `Reset went on after dropping the open pages failed: ${describe(error)}`); }
    await this.vm.resetContent(expected);
  }
  async withContentIdle<T>(work: (snapshot: HostContentSnapshot) => Promise<T>) {
    if (this.contentPhase === "failed" || this.dataControls.pending) throw new HTTPError(503, "Confirmed content recovery is incomplete. Read its status.");
    if (this.contentPhase !== "open" || this.contentRequests) throw new HTTPError(409, "Another workspace request is active. Wait before a content operation.");
    this.contentPhase = "holding";
    const epoch = this.contentEpoch;
    let paused = false;
    try {
      // A page closed just now may still be releasing: that ends first (or is no longer waited for), before content is paused.
      await this.pageCalls.settle();
      if (this.profile.contentBusy || this.vm?.contentBusy() || this.browser.list().length || this.pageCalls.contentBusy || this.inbox?.contentBusy) {
        throw new HTTPError(409, "A model, worker or HTML/browser page is active. Finish or explicitly stop it first.");
      }
      await this.profile.contentFiles().database();
      await this.profile.contentSnapshot();
      if (this.vm?.contentBusy() || this.browser.list().length || this.pageCalls.contentBusy || this.inbox?.contentBusy) {
        throw new HTTPError(409, "A model, worker or HTML/browser page is active. Finish or explicitly stop it first.");
      }
      paused = true;
      await this.vm!.pauseContent();
      await this.inbox?.close();
      const snapshot = { profile: await this.profile.contentSnapshot(), vm: await this.vmContentSnapshot() };
      await this.profile.suspendContent();
      return await work(snapshot);
    } finally {
      if (this.dataControls.pending) this.contentPhase = "failed";
      else if (paused) {
        this.contentPhase = "resuming";
        try {
          await this.profile.resumeContent();
          await this.vm!.start();
          if (personalAgentEnabled()) {
            this.inbox = new Inbox(() => this.profile.inbox, this.notifications, this.logs, () => this.emit({ type: "notifications" }));
            await this.inbox.start();
          }
          this.contentPhase = "open";
          if (this.contentEpoch !== epoch) {
            this.branchReceipts.clear();
            this.rerunReceipts.clear();
            this.emit({ type: "content", epoch: this.contentEpoch });
          }
        } catch {
          this.contentPhase = "failed";
          throw new HTTPError(503, "The original content owners could not resume. Restart normally; no content work was replayed.");
        }
      } else this.contentPhase = "open";
    }
  }

  route(group: string) { return Object.hasOwn(this.vm?.routes ?? {}, group) ? this.vm!.routes[group] : undefined; }
  async attachedServices(conversationId: number) { return await this.vm?.functions.attachedServices?.(conversationId) ?? []; }
  /** Decision 0062: saves the app shell's arrangement, and gives each Space in it the matching placement (main in Tabs, sidebar below) and order, so the classic
   * pages agree. Hidden Spaces stay hidden; Spaces no longer there are skipped. */
  async arrangeNavigation(arrangement: AppNavigation, removes = false) {
    // One at a time (quick moves, two devices), each Space placed on its current revision.
    const run = this.arranging.then(async () => {
      // Decision 0314: an app that knows nothing of removed pages names all there are in each move. That brings none back.
      const removed = removes ? arrangement.removed ?? [] : this.settings.appNavigation?.removed ?? [], stays = (page: string) => !removed.includes(page);
      if (!removes) arrangement = { tabs: arrangement.tabs.filter(stays), others: arrangement.others.filter(stays) };
      const library = this.profile.library, known = new Set((await library.listSpaces()).map(space => space.id));
      let moved = false;
      try {
        for (const [list, placement] of [[arrangement.tabs, "main"], [arrangement.others, "sidebar"]] as const) {
          for (const [order, id] of list.entries()) {
            if (!id.startsWith("space:") || !known.has(id.slice(6))) continue;
            const space = await library.getSpace(id.slice(6)), current = space.placement ?? (space.pinned ? "sidebar" : "hidden");
            if (current === "hidden" || (current === placement && space.order === order)) continue;
            await library.updateSpace(space.id, { expectedRevision: space.revision, placement, order });
            moved = true;
          }
        }
        await this.updateSettings({ appNavigation: { tabs: arrangement.tabs, others: arrangement.others, ...removed.length ? { removed } : {} } });
      } finally { if (moved) this.emit({ type: "library" }); }
    });
    this.arranging = run.catch(() => {});
    return run;
  }

  /** Decision 0062: archive or unarchive a chat. Archiving first moves its recurring tasks to Main chat; unarchiving leaves them there. */
  async archiveConversation(id: number, archived: boolean) {
    if (archived) {
      const summary = await this.profile.summary(id);
      // Its recurring tasks move to Main chat, which is started for them if there's none yet (only when there are any).
      if (!summary.mainChat) await this.vm?.functions.conversationArchived?.(id, async () => {
        const choice = this.defaultModel();
        return (await this.profile.mainConversation(choice ? { createWith: choice } : {})).id;
      });
    }
    await this.profile.setArchived(id, archived);
    if (dataSettingsEnabled()) this.chatVersions.set(id, crypto.randomUUID());
    this.logs.info("conversation", `${archived ? "archive" : "unarchive"} conversation=${id}`);
  }
  /** Decision 0105 (step 3, 3d): changes to a chat's title, pin, archive and recall go one at a time (the chat menus', and those a device made without the
   * Host), so each is decided on what the last one left. */
  private chatTurns: Promise<unknown> = Promise.resolve();
  private chatTurn<T>(work: () => Promise<T>) {
    const next = this.chatTurns.then(work);
    this.chatTurns = next.catch(() => {});
    return next;
  }
  private readonly chatWriters = new Map<number | null, number>();
  private readonly chatVersions = new Map<number, string>();
  private readonly branchReceipts = new Map<string, BranchReceipt>();
  private readonly rerunReceipts = new Map<string, { result: RerunReceipt; digest: string }>();
  private fileVersion = crypto.randomUUID();
  private editingChat?: number;

  async withChatWrite(id: number | null, attachments: boolean, work: () => Promise<Response>) {
    if (this.editingChat !== undefined && (id === null || id === this.editingChat)) throw sideConflict();
    this.chatWriters.set(id, (this.chatWriters.get(id) ?? 0) + 1);
    try {
      const result = await work();
      if (result.ok && id === null) this.fileVersion = crypto.randomUUID();
      else if (result.ok && attachments && id !== null) {
        this.chatVersions.set(id, crypto.randomUUID());
        this.changed(id);
      }
      return result;
    } finally {
      const count = this.chatWriters.get(id)! - 1;
      if (count) this.chatWriters.set(id, count); else this.chatWriters.delete(id);
    }
  }

  sideReview(row: ConversationSummary, device: string, archived = false): SideReview | undefined {
    if (!row.mainChat) return this.chatReview(row, device, archived);
  }

  private chatReview(row: ConversationSummary, device: string, archived = false): SideReview | undefined {
    const { id } = row;
    if (row.temporary || !!row.archived !== archived || row.background || row.busy || this.queue.damaged ||
      this.draining.has(id) || this.queue.list(id).length || this.profile.pendingPrompt(id) || this.profile.waitingOnPerson(id)) return;
    const scope = { device, connection: this.profile.id, epoch: this.contentEpoch };
    const revision = createHash("sha256").update(JSON.stringify([this.fileVersion, this.chatVersions.get(id), scope,
      id, row.createdAt, row.lastActivity, row.model, row.parent, chatValues(row)])).digest("hex");
    return { scope, id, revision };
  }

  private editChat<T>(id: number, work: () => Promise<T>) {
    return this.chatTurn(async () => {
      if (this.chatWriters.has(id) || this.chatWriters.has(null)) throw sideConflict();
      this.editingChat = id;
      try { return await work(); } finally { this.editingChat = undefined; }
    });
  }

  turnReview(view: Awaited<ReturnType<LinuxProfile["view"]>>, device: string, action: "branch" | "rerun") {
    const { summary, messageActions } = view;
    if (view.busy || !summary.model?.connectionId || !messageActions || this.answersWaiting(summary.id)) return;
    const review = this.chatReview(summary, device);
    if (!review) return;
    const entries: Record<string, number> = {}, inputs: Record<string, RetainedTurn> = {};
    const includeInputs = action === "rerun" && nativeRerunInputsEnabled();
    const originals: string[] = [];
    let entry: number | undefined;
    let retained: RetainedTurn | undefined;
    for (const block of view.blocks) {
      if (!isObject(block) || !isObject(block.kind)) continue;
      const kind = block.kind;
      if (kind.run) { entry = undefined; retained = undefined; }
      if (kind.type === "userText" && !kind.steer) {
        retained = undefined;
        entry = !kind.schedule && !kind.generationRequest && typeof kind.entry === "number" ? kind.entry : undefined;
        if (action === "rerun") {
          if (entry === undefined || typeof kind.source !== "string" || !Array.isArray(kind.files) || kind.files.length > 10 ||
              typeof kind.text !== "string" || !kind.text.trim() || kind.text.length > 100_000 ||
              messageActions.targets[kind.source]?.role !== "user" && !(isObject(kind.skill) && kind.skill.argument === "" && !messageActions.limited)) {
            entry = undefined;
            continue;
          }
          const input = retainedInputKind(kind.files.length > 0, !!kind.reply, !!kind.skill);
          if (!input) entries[kind.source] = entry;
          else if (includeInputs) {
            retained = { entry, kind: input };
            originals.push(sha256(JSON.stringify([entry, kind.text, kind.files, kind.reply, kind.skill])));
            if (!kind.skill) inputs[kind.source] = retained;
          } else entry = undefined;
        }
      }
      if (entry === undefined || kind.type !== "agentContent" || kind.failure || !Array.isArray(kind.items)) continue;
      for (const item of kind.items) {
        if (isObject(item) && typeof item.source === "string" && !item.beside && messageActions.targets[item.source]?.role === "assistant") {
          if (retained) inputs[item.source] = retained;
          else entries[item.source] = entry;
        }
      }
    }
    const extra = Object.keys(inputs);
    const sources = [...Object.keys(entries), ...extra];
    if (!sources.length) return;
    const revision = sha256(JSON.stringify([action, review.revision, summary.mainChat, messageActions.revision, entries,
      sources.map(source => messageActions.targets[source]!.ref.revision), ...extra.length ? [inputs, originals] : []]));
    return { review: { ...review, revision }, entries, ...extra.length ? { inputs } : {} };
  }

  branchReceipt(id: number, device: string, key: string) {
    const result = this.branchReceipts.get(key), review = result?.branch.review;
    if (review?.id === id && review.scope.device === device && review.scope.connection === this.profile.id &&
      review.scope.epoch === this.contentEpoch) return result;
  }

  private async checkTurn(id: number, choice: TurnChoice, request: number, last: number, action: "branch" | "rerun",
    role: "user" | "assistant", verifyCaller: () => Promise<void>) {
    const { review, source, entry } = choice, part = Number(source.split(":")[0]);
    if (request !== entry || !Number.isSafeInteger(part) || part < entry || part > last) throw sideConflict();
    const held = await this.profile.view(id);
    if (action === "rerun" && (await this.profile.workingChildren(id)).length) throw sideConflict();
    await verifyCaller();
    const current = this.turnReview({ ...held, busy: false, summary: { ...held.summary, busy: false } }, review.scope.device, action);
    if (!current || current.review.revision !== review.revision || (current.entries[source] ?? current.inputs?.[source]?.entry) !== entry ||
        held.messageActions?.targets[source]?.role !== role || !held.summary.model ||
        queueRouteKey(this.providers.validChoice(held.summary.model)) !== queueRouteKey(held.summary.model)) throw sideConflict();
    this.chatVersions.set(id, crypto.randomUUID());
    return { model: held.summary.model, main: held.summary.mainChat === true };
  }

  branchChat(id: number, branch: TurnChoice, key: string, verifyCaller: () => Promise<void>) {
    return this.editChat(id, async () => {
      const { review, source, entry } = branch;
      await verifyCaller();
      if (this.branchReceipts.has(key)) {
        const result = this.branchReceipt(id, review.scope.device, key);
        if (!result || result.branch.review.revision !== review.revision || result.branch.entry !== entry ||
            result.branch.source !== source) throw sideConflict();
        return { result, status: 200 };
      }
      if (this.profile.busy(id)) throw sideConflict();
      let admitted = false;
      const created = await this.profile.branch(id, entry, async (request, last) => {
        await this.checkTurn(id, branch, request, last, "branch", "assistant", verifyCaller);
        admitted = true;
      }).catch((error: unknown) => {
        if (!admitted) throw error;
        this.logs.warning("conversation", `branch unconfirmed conversation=${id} entry=${entry}: ${describe(error)}`);
        throw new HTTPError(503, "The branch result is unverified. Check Side chats before trying again.");
      });
      if (this.relayChats.has(id)) this.relayChats.add(created);
      const result = { requestId: key, branch, id: created };
      if (this.branchReceipts.size >= 128) this.branchReceipts.delete(this.branchReceipts.keys().next().value!);
      this.branchReceipts.set(key, result);
      this.logs.info("conversation", `branch conversation=${id} entry=${entry} into=${created} checked=1`);
      return { result, status: 201 };
    });
  }

  rerunReceipt(id: number, device: string, key: string) {
    const result = this.rerunReceipts.get(key)?.result, review = result?.choice.review;
    if (review?.id === id && review.scope.device === device && review.scope.connection === this.profile.id &&
      review.scope.epoch === this.contentEpoch) return result;
  }

  rerunChat(id: number, choice: TurnChoice, key: string, text: string | undefined, verifyCaller: () => Promise<void>,
    submit: (created: Awaited<ReturnType<LinuxProfile["rerun"]>>, model: ModelChoice) => Promise<void>) {
    return this.editChat(id, async () => {
      const edited = text !== undefined, digest = sha256(canonicalJSON([choice, text ?? null]));
      await verifyCaller();
      const saved = this.rerunReceipts.get(key);
      if (saved) {
        if (saved.digest !== digest || !this.rerunReceipt(id, choice.review.scope.device, key)) throw sideConflict();
        return { result: saved.result, status: 200 };
      }
      if (this.profile.busy(id)) throw sideConflict();
      let checked: { model: ModelChoice; main: boolean } | undefined;
      try {
        const created = await this.profile.rerun(id, choice.entry, text, async (request, last) => {
          checked = await this.checkTurn(id, choice, request, last, "rerun", edited ? "user" : "assistant", verifyCaller);
        }, nativeRerunInputsEnabled());
        if (!checked) throw sideConflict();
        const result: RerunReceipt = { requestId: key, choice, id: created.id, main: checked.main, edited, submitted: false };
        if (this.rerunReceipts.size >= 128) this.rerunReceipts.delete(this.rerunReceipts.keys().next().value!);
        this.rerunReceipts.set(key, { result, digest });
        this.chatVersions.delete(id);
        this.editingChat = created.id;
        if (!edited && this.relayChats.has(id)) this.relayChats.add(created.id);
        await verifyCaller();
        await submit(created, checked.model);
        result.submitted = true;
        this.logs.info("conversation", `rerun conversation=${id} entry=${choice.entry} into=${created.id} edited=${edited} checked=1`);
        return { result, status: 202 };
      } catch (error) {
        if (!checked) throw error;
        this.logs.warning("conversation", `rerun unconfirmed conversation=${id} entry=${choice.entry}: ${describe(error)}`);
        throw new HTTPError(503, "Check the replacement and its original submission before sending again.");
      }
    });
  }

  changeSideChat(id: number, review: SideReview, change: SideChange, verifyCaller: () => Promise<void>, fromArchive = false) {
    return this.editChat(id, async () => {
      const admit = async () => {
        if (await this.profile.workingChildren(id).then(children => children.length)) throw sideConflict();
        const row = await this.profile.summary(id);
        await verifyCaller();
        if (fromArchive && !dataSettingsEnabled()) throw sideConflict();
        const current = this.sideReview({ ...row, busy: false }, review.scope.device, fromArchive);
        if (!current || current.id !== review.id || current.revision !== review.revision) throw sideConflict();
      };
      if ("deleted" in change) await this.deleteChat(id, admit);
      else {
        const result = await this.profile.holdIfFree(id, async () => {
          await admit();
          return this.writeChat(id, change);
        });
        if (!result) throw sideConflict();
        const saved = result.value;
        if ("title" in change ? saved.title !== change.title : "favorite" in change ? saved.favorite !== change.favorite : !!saved.archived !== change.archived) {
          throw new HTTPError(503, "Check the original chat to confirm this change.");
        }
      }
      return { review, ...change };
    });
  }

  /** Decision 0062: a chat's title, model, pin, archive and recall from the chat menus. Decision 0105 (step 3, 3d): with OPENOX_OFFLINE_EDITS, each of its
   * title, pin, archive and recall that changes is dated now (in ox.chats.edits), as a person's change; a time that can't be kept leaves the change as made.
   * Step 4 (4b): and with OPENOX_COMBINE_DIFFERENCE, so This iPhone's core sends them with its chats, and a computer's latest change wins over an earlier
   * one from a device's own agent. */
  updateChat(id: number, change: ChatChange & { model?: unknown }) {
    return this.chatTurn(() => this.writeChat(id, change));
  }
  private async writeChat(id: number, change: ChatChange & { model?: unknown }) {
    const before = offlineEditsEnabled() || combineDifferenceEnabled() ? chatValues(await this.profile.summary(id)) : undefined;
    try {
      if (change.recall !== undefined) await this.profile.setRecall(id, change.recall);
      if (change.title !== undefined) await this.profile.rename(id, change.title);
      if (change.model) await this.profile.setModel(id, this.providers.choose(change.model, (await this.profile.summary(id)).model));
      if (change.favorite !== undefined) await this.profile.setFavorite(id, change.favorite);
      if (change.archived !== undefined) await this.archiveConversation(id, change.archived);
    } finally {
      if (before) await this.profile.summary(id).then(after => {
        const fields = chatChanged(before, chatValues(after));
        if (editOrderEnabled() && change.title?.trim() === after.title && !fields.includes("title")) fields.push("title");
        return this.profile.chatEdits.record(id, fields, Date.now());
      })
        .catch(error => this.logs.warning("conversation", `change times not kept conversation=${id}: ${error instanceof Error ? error.message : String(error)}`));
    }
    return this.profile.summary(id);
  }
  /** Decision 0105 (step 3, 3d): a change a device made to a chat's title, pin, archive or recall without the Host, at its time `at` (on the Host's clock).
   * Each field applies only where `at` is later than a person's last change to it (a field nobody changed since the gate takes it), through the chat menus'
   * own methods, archiving first: it moves the chat's recurring tasks to Main chat, and without a model to start Main chat for them it can't, and nothing
   * applies (refused, as at the Mac). What changes is dated `at`. Applied, merged (a field kept a later change), gone (the chat isn't there: deleted, or
   * replaced by a message edited and run again, which isn't followed, as the chat it came from can't be told from one deleted but kept for a chat made from
   * it) or refused (what a device's menus don't offer without the Host: unarchiving, Main chat's archive, a temporary chat; or what this Host doesn't offer).
   * Each change is answered once (`key`, its hashed id): sent again, as the first time. */
  applyChatChange(id: number, key: string, at: number, change: ChatChange) {
    return this.chatTurn(async () => {
      const edits = this.profile.chatEdits, answered = await edits.answered(key), summary = await this.profile.summary(id).catch(() => undefined);
      if (answered) return { ...answered, ...summary ? { item: summary } : {} };
      if (!summary) return { result: "gone" as const };
      const unavailable = chatChangeUnavailable(change) ?? (summary.temporary ? "Changes to a temporary chat wait for the Host itself."
        : change.archived === false ? "Unarchiving a chat waits for the Host itself." : change.archived === true && summary.mainChat ? "Main chat can't be archived." : undefined);
      if (unavailable) return { result: "refused" as const, reason: unavailable };
      const times = await edits.times(id), fields = chatFields.filter(field => change[field] !== undefined);
      const current = chatValues(summary);
      const conflicts = editOrderEnabled() ? fields.filter(field => times[field] !== undefined && (!at || !times[field] || at === times[field]) && current[field] !== change[field])
        .map(field => ({ field, here: current[field], other: change[field] })) : [];
      const taken = fields.filter(field => at > (times[field] ?? -1) && !conflicts.some(conflict => conflict.field === field));
      const changing = taken.filter(field => current[field] !== change[field]);
      if (changing.includes("archived")) {
        try { await this.archiveConversation(id, change.archived!); }
        catch (error) {
          if (error instanceof OxError && error.code === "unavailable" && !this.defaultModel()) return { result: "refused" as const, reason: error.message };
          throw error;
        }
      }
      if (changing.includes("recall")) await this.profile.setRecall(id, change.recall!);
      if (changing.includes("title")) await this.profile.rename(id, change.title!);
      if (changing.includes("favorite")) await this.profile.setFavorite(id, change.favorite!);
      const after = changing.length ? await this.profile.summary(id) : summary, answer = { result: taken.length === fields.length ? "applied" as const : "merged" as const };
      await edits.record(id, taken, at, { key, answer, conflicts });
      if (conflicts.length) this.emit({ type: "notifications" });
      return { ...answer, item: after };
    });
  }
  /** Decision 0062: a side chat deleted from its menu, with its messages and files, the messages waiting for it and its run card (decision 0105, step 3, 3e:
   * or on a device without the Host). */
  async deleteChat(id: number, admit?: () => Promise<void>) {
    // Decision 0307: a hidden chat goes by itself when its work ends; a page that has shown it must not end the work by leaving.
    if (this.beside.get(id)) throw new HTTPError(409, "This work runs in the background. Pause or delete its task to end it.");
    await this.profile.remove(id, admit);
    this.chatVersions.delete(id);
    this.relayChats.delete(id); this.queue.drop(id); this.commands?.forget(id);
  }
  /** Decision 0105 (step 3, 3e): a chat deleted on a device without the Host. Deleted as its menu deletes it if nothing happened in it after what the device saw
   * (`seen`, or what the Host's question showed when the person said delete it anyway): no newer message, no request working in it, and its title, pin,
   * archive and recall as the device saw them (the device's own changes to it before the delete were answered first, in order). Otherwise nothing is deleted
   * and the answer asks, with the chat as it now is (no receipt: the change asks until it's confirmed); archived since, though, it's refused, with the chat:
   * Side chats doesn't show an archived chat, so there's nowhere to ask. Gone: not there. Main chat and a temporary chat wait for the Host itself. Each
   * deletion is answered once (`key`, the change's hashed id): sent again, applied. */
  applyChatDelete(id: number, key: string, seen: ChatSeen) {
    return this.chatTurn(async () => {
      const edits = this.profile.chatEdits;
      if (await edits.answered(key)) return { result: "applied" as const };
      const summary = await this.profile.summary(id).catch(() => undefined);
      if (!summary) return { result: "gone" as const };
      if (summary.mainChat || summary.temporary) return { result: "refused" as const, reason: summary.mainChat ? "Main chat can't be deleted." : "Changes to a temporary chat wait for the Host itself." };
      if (summary.archived && !seen.archived) return { result: "refused" as const, reason: "This chat was archived since, so it wasn't deleted.", item: summary };
      const now = chatValues(summary);
      if (summary.busy || (summary.lastActivity ?? 0) > (seen.lastActivity ?? 0) || chatFields.some(field => now[field] !== seen[field])) return { result: "asks" as const, item: summary };
      await this.deleteChat(id);
      await edits.record(id, [], 0, { key, answer: { result: "applied" } });
      return { result: "applied" as const };
    });
  }
  async invokeSkill(name: string, conversationId: number) { return await this.vm?.invokeSkill(name, conversationId); }

  subscribe(listener: (event: HostEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: HostEvent) {
    // Decision 0105 (2a): a change gets its number as it's sent; a reset starts a new log.
    if (this.changeLog) {
      this.changeLog.contentEpoch(event.type === "content" ? event.epoch : this.contentEpoch);
      if (event.type !== "content") {
        const key = changeKey(event);
        if (key !== undefined) event = { ...event, seq: this.changeLog.record(key) };
      }
    }
    for (const listener of this.listeners) {
      try { listener(event); } catch (error) { this.logs.warning("events", describe(error)); }
    }
  }

  private notify(notice: Notice, kind?: "completed" | "needsAttention" | "failed") {
    // Decision 0086: a registered phone with its app closed hears of it too; one looking at the app does not.
    this.nativePush?.send(kind ?? (notice.urgency === "high" ? "needsAttention" : "completed"), notice, owner => this.notifications.visible(owner));
    if (!this.inbox) { this.notifications.notify(notice); return; }
    void this.inbox.publish({ ...notice, id: notice.id ?? crypto.randomUUID() }).catch(error => this.inbox?.report(error));
  }

  /** Decision 0089: a run on a provider signed in with an account that was refused for its sign-in marks the account "Sign in again"; a run that completes clears it. */
  private async accountRun(id: number, outcome: RunOutcome) {
    try {
      const provider = (await this.profile.summary(id)).model?.provider;
      if (!provider || !this.providers.account(provider)) return;
      if (outcome.outcome === "completed") this.providers.clearSignInAgain(provider);
      else if (outcome.outcome === "failed" && signInRefused(outcome.error ?? "")) {
        this.providers.markSignInAgain(provider);
        this.emit({ type: "settings" });
      }
    } catch (error) { this.logs.warning("sign-in", describe(error)); }
  }

  /** Decision 0090 (gate on): a finished reply is evidence about its connection: completed, it is working; refused, rate-limited or unreachable, it says so. A stopped one says nothing. */
  private async connectionRun(id: number, outcome: RunOutcome) {
    try {
      const provider = (await this.profile.summary(id)).model?.provider;
      if (!provider) return;
      const before = this.providers.status(provider)?.state;
      if (outcome.outcome === "completed") this.providers.setStatus(provider, "working");
      else if (outcome.outcome === "failed") {
        const state = failureState(outcome.error ?? "");
        if (state) this.providers.setStatus(provider, state === "unreachable" && isLocalProvider(provider) ? "serverDown" : state);
      }
      if (this.providers.status(provider)?.state !== before) this.emit({ type: "settings" });
    } catch (error) { this.logs.warning("status", describe(error)); }
  }

  finished(id: number, outcome: RunOutcome, requestID?: string, request?: string) {
    if (requestID) this.talk.ended(id, requestID);
    // Decision 0100: the request has ended, so its record goes. A Host that is closing keeps the record of what its close stopped (the next start says it was cut short); a request that finished or failed
    // on its own in that moment is not cut short.
    if (requestID && !(this.runsClosed && outcome.stopped)) this.runs.end(requestID);
    // Decision 0103: the Run card is let go of two minutes after the request ends.
    if (requestID) this.commands?.requestEnded(id, requestID);
    // Decision 0299: work has just ended, so this is a moment to see whether something is really wrong, and what it left behind may go later.
    if (this.health && !this.runsClosed) { void this.health.check(this.profile.homeOf(id), outcome.stopped === true).catch(error => this.logs.warning("health", describe(error))); if (!this.health.planned) this.health.plan(); }
    // Decision 0098: a stop means nothing starts by itself afterwards, so what waits is held; otherwise the next waiting message goes.
    if (sendWhileWorkingEnabled()) {
      if (outcome.stopped && this.queue.hold(id)) this.changed(id);
      void this.drain(id);
    }
    if (providerSignInEnabled() && !this.providers.connections) void this.accountRun(id, outcome);
    if (modelChoiceEnabled() && !this.providers.connections) void this.connectionRun(id, outcome);
    // Decision 0082 (12b): This iPhone's cards after the reply, and its proposals for models without tools.
    void this.vm?.requestSettled(id, outcome.outcome, requestID, request).catch(error => this.logs.warning("phone", describe(error)));
    if (this.vm?.goalTask(id) || this.vm?.quietRun(id)) { if (requestID) this.personal.delete(requestID); return; }
    // Decision 0099: a request the person made that fails tells them once (a stop does not: it is their own doing).
    const mine = requestID !== undefined && this.personal.delete(requestID);
    if (outcome.outcome === "failed" && !outcome.stopped && mine && runSignalsEnabled()) void this.failedNotice(id, outcome, requestID, request);
    // Decision 0100: a request that used its allowance says so in its chat, and tells the person.
    if (outcome.paused && mine && runLimitsEnabled()) void this.pausedLine(id, outcome.paused, requestID, request);
    // Decision 0113: a request the person made that changed a git repository in a shared folder comes back as one review card, and its notice says what is ready.
    const review = mine && requestID && reviewCardEnabled() ? this.trackReview(this.reviewCard(id, outcome, requestID)) : undefined;
    if (outcome.outcome !== "completed") return;
    const body = preview(outcome.headline ?? outcome.text ?? ""), named = requestID ? this.followTitles.get(requestID) : undefined, routineTitled = requestID ? this.routineTitles.get(requestID) : undefined;
    void Promise.all([this.profile.summary(id), review]).then(([summary, card]) => {
      const ready = card && !card.quiet ? { name: reviewName(card), files: card.files, uncommitted: card.uncommitted } : undefined;
      if (!summary.temporary) this.notify({ ...(this.inbox && requestID ? { id: stableID(`notification:${this.profile.id}:${id}:${requestID}`) } : {}), tag: `conversation-${id}`, url: `/#/c/${id}`, urgency: "normal",
        // The Main chat's own title is its first message, so its updates are named by the request they answer.
        title: language => routineTitled?.(language) ?? named ?? (summary.mainChat && request?.trim() ? preview(request) : summary.title),
        body: language => ready ? reviewNotice(language, ready.name, ready.files, ready.uncommitted) : body || noticeText(language, "finished") });
    }, error => this.logs.warning("notifications", describe(error)));
  }

  private readonly reviewing = new Set<Promise<unknown>>();
  private readonly reviewBuilding = new Set<string>();
  private trackReview<T>(work: Promise<T>) {
    const tracked = work.catch(error => { this.logs.warning("review", describe(error)); return undefined; });
    this.reviewing.add(tracked);
    void tracked.finally(() => this.reviewing.delete(tracked));
    return tracked;
  }
  /** Decision 0113: the review cards being built have been added or given up (a test waits for it). */
  async reviewIdle() { while (this.reviewing.size) await Promise.allSettled([...this.reviewing]); }
  /** Decision 0113: the card for a request, built from what git and the record of its commands say; none when nothing in a shared git repository changed, or when the request already has one. */
  private async reviewCard(id: number, outcome: RunOutcome, request: string) {
    const reader = this.folderChanges, commands = this.commands;
    // A request that ran no command of its own has nothing to show: what the Host last saw of the chat's commands is an earlier request's.
    if (!reader || !commands || !commands.summary(id, request).total || this.reviewBuilding.has(request)) return undefined;
    this.reviewBuilding.add(request);
    try {
      if (await this.profile.reviewCardEntry(id, request) !== null) return undefined;
      // The person's own setting: Ask shows the buttons, Allow a quiet line, Block no card.
      const approvals = Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state"));
      await approvals.load();
      const policy = approvals.policy("ox.code.review", "ask");
      if (policy === "block") return undefined;
      const snapshot = await reader.snapshot(id);
      if (!snapshot) return undefined;
      const { repos, ...numbers } = snapshot;
      // Decision 0113 §5: the pictures the request took of the page it wrote; a quiet card is one line and shows none.
      const seen = policy === "allow" ? [] : await this.pictures(id, request);
      const card: ReviewCard = { request, at: Date.now(), outcome: outcome.outcome === "completed" ? "completed" : outcome.stopped || outcome.paused ? "stopped" : "failed", repos, ...numbers, ran: commands.summary(id, request),
        ...seen.length ? { seen } : {}, ...policy === "allow" ? { quiet: true as const } : {} };
      await this.profile.reviewCard(id, card);
      return card;
    } finally { this.reviewBuilding.delete(request); }
  }

  /** Decision 0113 §5: the bytes of a picture the Host saved in a chat's folder: only a file named as the Host names them, and no larger than a picture may be. */
  async pictureBytes(chat: number, path: string): Promise<Uint8Array | undefined> {
    if (!pictureFile(chat, path)) return undefined;
    try {
      const { entry, file } = await this.profile.openFile(path);
      return entry.size > pictureLimit ? undefined : new Uint8Array(await file.arrayBuffer());
    } catch { return undefined; }
  }
  /** Decision 0113 §5: the pictures a request took that are still as the Host saved them, oldest first (the card keeps four at most). */
  private async pictures(chat: number, request: string): Promise<ReviewSeen[]> {
    try {
      const marks = await this.captureMarks?.seen(chat, request, path => this.pictureBytes(chat, path)) ?? [];
      return marks.reverse().map(({ path, sha, page, at, commit, problems }) => ({ path, sha, page, at, ...commit ? { commit } : {}, ...problems ? { problems } : {} }));
    } catch (error) { this.logs.warning("review", `the pictures were not read: ${describe(error)}`); return []; }
  }

  /** Decision 0100: what a request the person made may use before it pauses: the person's hour (a test sets the time and the steps by hand), and five steps a minute of it. */
  runLimit(): RunLimit {
    const minutes = this.settings.runLimitMinutes ?? defaultRunLimitMinutes;
    return { workMs: runLimitMsOverride() ?? minutes * 60_000, steps: runLimitStepsOverride() ?? minutes * 5, tickMs: runTickMs() };
  }

  /** Decision 0100: the chat's line when a request used its allowance, and the notice (not for a temporary chat, which is never told of). It comes after the request is recorded, so after the agent's last words. */
  private async pausedLine(id: number, paused: RunPause, requestID?: string, request?: string) {
    try {
      const summary = await this.profile.summary(id);
      await this.profile.postNotice(id, { kind: "limit", cause: paused.cause, steps: paused.steps, workedMs: paused.workedMs, limitMs: paused.limitMs, limitSteps: paused.limitSteps, at: Date.now() });
      if (summary.temporary) return;
      const named = requestID ? this.followTitles.get(requestID) : undefined;
      this.notify({ ...(this.inbox && requestID ? { id: stableID(`notification:${this.profile.id}:${id}:${requestID}:paused`) } : {}), tag: `conversation-${id}`, url: `/#/c/${id}`, urgency: "high",
        title: () => named ?? (summary.mainChat && request?.trim() ? preview(request) : summary.title), body: language => noticeText(language, "limit") }, "needsAttention");
    } catch (error) { this.logs.warning("runs", `the pause was not told conversation=${id}: ${describe(error)}`); }
  }

  /** Decision 0100: each record an earlier Host left behind is a request that was cut short: its chat gets one line, and the person is told once. A chat that is gone, or temporary, gets nothing. */
  private async recoverRuns() {
    const left = [...this.runs.left];
    this.runs.forgetLeft();
    for (const run of left) {
      // A run that was cut short weeks ago is not one to continue: its record is dropped without a word.
      if (Date.now() - run.seen > 14 * 86_400_000) continue;
      try {
        const summary = await this.profile.summary(run.chat).catch(() => undefined);
        if (!summary || summary.temporary) continue;
        await this.profile.postNotice(run.chat, { kind: "cutShort", at: run.seen });
        this.notify({ ...(this.inbox ? { id: stableID(`notification:${this.profile.id}:${run.chat}:${run.request}:interrupted`) } : {}), tag: `conversation-${run.chat}`, url: `/#/c/${run.chat}`, urgency: "high",
          title: () => summary.title, body: language => noticeText(language, "interrupted") }, "needsAttention");
      } catch (error) { this.logs.warning("runs", `the interruption was not told conversation=${run.chat}: ${describe(error)}`); }
    }
  }

  /** Decision 0101: a request the person made that has worked for a few minutes holds the Mac awake (macOS's own tool, tied to this process), and its chat says so once; the hold goes a little after the
   * last such request ends. A tool that cannot be started is a warning, not a line, and is tried again at the next check. */
  private async keepAwakeTick() {
    if (this.runsClosed) return;
    const command = caffeinateCommand(process.platform, process.env.OPENOX_CAFFEINATE);
    if (!command) return;
    const now = Date.now(), long = this.runs.list().filter(run => now - run.began >= keepAwakeAfterMs());
    for (const request of this.awakeTold) if (!this.runs.list().some(run => run.request === request)) this.awakeTold.delete(request);
    if (this.awake?.ended) this.awake = undefined;
    if (!long.length) {
      if (!this.awake) return;
      this.awakeUnwanted ??= now;
      if (now - this.awakeUnwanted >= keepAwakeReleaseMs()) await this.letGoAwake();
      return;
    }
    this.awakeUnwanted = undefined;
    if (!this.awake) {
      try { this.awake = holdAwake(command, process.pid); }
      catch (error) {
        if (now - this.awakeWarned >= 60_000) { this.awakeWarned = now; this.logs.warning("keep-awake", `the Mac could not be kept awake: ${describe(error)}`); }
        return;
      }
    }
    for (const run of long) {
      if (this.awakeTold.has(run.request)) continue;
      this.awakeTold.add(run.request);
      void this.profile.postNotice(run.chat, { kind: "awake", at: now }, { keepRead: true }).catch(error => this.logs.warning("keep-awake", `the chat was not told conversation=${run.chat}: ${describe(error)}`));
    }
  }

  private async letGoAwake() {
    const hold = this.awake;
    this.awake = undefined;
    this.awakeUnwanted = undefined;
    await hold?.stop().catch(error => this.logs.warning("keep-awake", `the hold was not ended: ${describe(error)}`));
  }

  /** Decision 0099: one notice for a request that failed: the chat's title and a sentence about why that has none of the provider's own words. */
  private async failedNotice(id: number, outcome: RunOutcome, requestID?: string, request?: string) {
    try {
      const summary = await this.profile.summary(id);
      if (summary.temporary) return;
      const named = requestID ? this.followTitles.get(requestID) : undefined;
      const { issue, state, signIn } = modelFailure(outcome.error ?? "");
      const sentence: NoticeText = issue === "model_policy" || issue === "model_access" || issue === "model_missing" ? "failedModel"
        : signIn || state === "keyRefused" ? "failedKey" : state === "limit" || issue === "model_busy" ? "failedLimit"
        : state === "unreachable" ? "failedUnreachable" : "failedOther";
      this.notify({ ...(this.inbox && requestID ? { id: stableID(`notification:${this.profile.id}:${id}:${requestID}:failed`) } : {}), tag: `conversation-${id}`, url: `/#/c/${id}`, urgency: "high",
        title: () => named ?? (summary.mainChat && request?.trim() ? preview(request) : summary.title), body: language => noticeText(language, sentence) }, "failed");
    } catch (error) { this.logs.warning("notifications", describe(error)); }
  }

  /** Decision 0120: the request of the run of a message the person typed, while it works in this chat. */
  ownRun(chat: number) { return this.ownRuns.get(chat)?.request; }
  windowRun(chat: number) { return this.ownRuns.get(chat)?.window; }
  queueTarget(chat: number) {
    const run = this.ownRuns.get(chat), started = this.profile.runStartedAt(chat);
    if (!run || run.relay || started === undefined || this.relayChats.has(chat) || this.profile.pendingPrompt(chat) || !this.steerRun(chat, false)) return;
    return stableID(JSON.stringify([this.profile.id, this.contentEpoch, chat, run.request, started]));
  }
  talkRun(chat: number) {
    const run = this.ownRuns.get(chat);
    return run?.direct && !run.relay && !this.relayChats.has(chat) ? this.steerRun(chat, false) : undefined;
  }

  async queueRoute(chat: number) {
    const choice = await this.profile.modelChoice(chat);
    if (!choice?.connectionId || !this.providers.connections) throw connectionUnavailable();
    const route = this.providers.validChoice(choice);
    return queueRouteKey(route);
  }

  private async sameQueueRoute(item: QueuedMessage) {
    if (item.route && modelRoutePinEnabled()) {
      try { if (item.route === await this.queueRoute(item.chat)) return true; }
      catch (error) { this.logs.warning("queue", `route unavailable conversation=${item.chat}: ${describe(error)}`); }
    }
    if (this.queue.get(item.id) === item) {
      this.logs.warning("queue", `holding waiting messages: the model route cannot be confirmed conversation=${item.chat}`);
      this.holdQueue(item.chat);
    }
    return false;
  }

  /** Decision 0084: a message from home that has been accepted makes the chat the person's own again. Decision 0120: a run recorded as relay work before that moment (a reply or an offline replay is accepted only after its run is recorded) is the person's own too, so words from away no longer join it. */
  ownChat(chat: number) {
    this.relayChats.delete(chat);
    const run = this.ownRuns.get(chat);
    if (run) run.relay = false;
  }

  /** Decision 0120: the request a steer sent now would be meant for: the run of a message the person typed, while it works. Words from away join only a run that began as relay work (what decides is the run's own record, not the chat's mark when the request began: a body that arrives late, or an earlier request from away, leaves the mark as it was); words from home join any such run. */
  steerRun(chat: number, relayed: boolean) {
    if (!steerRunEnabled() || !this.profile.busy(chat)) return undefined;
    const run = this.ownRuns.get(chat);
    return run && (!relayed || run.relay) ? run.request : undefined;
  }

  async steer(chat: number, text: string, files: string[], request: string, current: () => boolean) {
    const exclude = chatExclusionAvailable() && requestsChatOnly(text);
    const applied = await this.profile.steer(chat, text, files, request, current, exclude);
    if (applied && exclude && quietDiscoveryEnabled(this.settings)) this.emit({ type: "discovery" });
    return applied;
  }

  /** Decision 0120: a round of tools has finished, and the run reads at its next step what was sent to it: its steers go to the agent core, which places them before the next request. One that finds the chat idle, or cannot be handed over, stays waiting and goes next. What waits is looked at again before each hand-over, so a steer taken back or held while an earlier one was being handed over is not read. Words from away are read only while the run is still relay work: a message at home accepted since the steer was queued has made the chat the person's own, and the steer waits and goes next. */
  async handOverSteers(chat: number) {
    const run = this.ownRuns.get(chat);
    if (!run || !steerRunEnabled()) return;
    for (let item = this.queue.steers(chat, run.request)[0]; item; item = this.queue.steers(chat, run.request)[0]) {
      if (item.speech) { await this.talk.deliver(item); continue; }
      if ((item.route || modelRoutePinEnabled()) && !await this.sameQueueRoute(item)) return;
      if (this.ownRuns.get(chat) !== run || this.queue.get(item.id) !== item || item.held) return;
      if (item.relayed && !(run.relay && this.relayChats.has(chat))) return;
      const pending = item;
      try {
        const applied = await this.steer(chat, pending.text || "Please review the attached files.", pending.files, pending.id, () =>
          this.ownRuns.get(chat) === run && (!pending.relayed || run.relay && this.relayChats.has(chat)) &&
          (!pending.checkedFor || pending.checkedFor === this.queueTarget(chat)) && this.queue.beginSteer(pending));
        if (!applied) return;
      } catch (error) {
        this.logs.warning("queue", `a steer could not be handed to the run conversation=${chat}: ${describe(error)}`);
        return;
      } finally { this.queue.endSteer(pending); }
      this.queue.take(item.id);
      this.logs.info("conversation", `steer conversation=${chat} characters=${item.text.length} attachments=${item.files.length}`);
      this.changed(chat);
    }
  }

  /** Decision 0098: a message the person sent to a working chat waits here. It goes, as their own message, once the chat is free. */
  queueMessage(chat: number, message: Omit<QueuedMessage, "chat" | "at">) {
    this.queue.add({ ...message, chat, at: Date.now() });
    this.changed(chat);
    // The run may have ended while the request was on its way.
    void this.drain(chat);
  }

  /** Decision 0098: a stop (the person's Stop, or the Mac's) means nothing starts by itself afterwards: what waits is held, and a device puts it back in the box. */
  holdQueue(chat: number) {
    this.talk.ended(chat);
    if (sendWhileWorkingEnabled() && this.queue.hold(chat)) this.changed(chat);
  }

  /** Decision 0098: a waiting message whose start was refused keeps its place; one refused five times for a reason other than a busy chat is held and given back, not tried for ever. */
  private notStarted(chat: number, next: QueuedMessage, error: unknown) {
    const busy = /already working/i.test(describe(error));
    const tries = (this.attempts.get(next.id) ?? 0) + (busy ? 0 : 1);
    if (tries >= 5) {
      this.attempts.delete(next.id);
      this.queue.restore({ ...next, held: true });
      this.logs.warning("queue", `a waiting message could not be started five times (${describe(error)}); it is held and given back to the person conversation=${chat}`);
    } else {
      this.attempts.set(next.id, tries);
      this.queue.restore(next);
      this.logs.warning("queue", busy ? `a waiting message found conversation=${chat} busy as it started; it keeps its place` : `a waiting message could not be started conversation=${chat}: ${describe(error)}; it keeps its place`);
    }
    this.changed(chat);
  }

  /** Decision 0105 (step 4, 4b): an Undo's fork took a chat's place: the messages waiting for the chat go to the fork, in order, and so does any sent to it
   * until it's gone. */
  private chatReplaced(from: number, to: number) {
    // Pointed back (an Undo that couldn't finish): the chat replaces its fork, not the other way round.
    this.replacedBy.delete(to);
    this.replacedBy.set(from, to);
    this.queue.move(from, to);
    void this.drain(to);
  }

  /** Sends the chat's next waiting message if the chat is free (no run, and no answer to a card waiting to start its turn). One message starts at a time; the next goes when that request settles. */
  private async drain(chat: number) {
    if (this.answersClosed || this.draining.has(chat) || !this.queue.has(chat)) return;
    this.draining.add(chat);
    let started = false;
    try {
      // The chat was deleted while messages waited (by the agent, or a schedule): nothing to send them to, held or not. Any other failure leaves the line as it is.
      // Decision 0105 (step 4, 4b): one an Undo's fork replaced hands them to the fork.
      try { await this.profile.summary(chat); }
      catch (error) {
        const fork = this.replacedBy.get(chat);
        if (fork !== undefined && /not found/i.test(describe(error))) { this.queue.move(chat, fork); void this.drain(fork); }
        else if (/not found/i.test(describe(error))) this.queue.drop(chat);
        return;
      }
      if (!this.queue.next(chat) || this.profile.busy(chat) || this.answersWaiting(chat)) return;
      // The request that has just ended may still hold its permission scope for a moment: a new one cannot start before it closes.
      const approvals = Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state"));
      for (let waited = 0; waited < 100 && approvals.scopeOpen(chat) && !this.answersClosed; waited += 1) await Bun.sleep(20);
      const next = this.queue.next(chat);
      if (!next || this.profile.busy(chat)) return;
      if (next.route || modelRoutePinEnabled()) {
        if (!await this.sameQueueRoute(next) || this.queue.next(chat) !== next || this.profile.busy(chat) || this.answersClosed || this.answersWaiting(chat)) return;
      }
      // A message from home makes the chat the person's own again; one that came through the relay leaves it the relay's, whatever was sent before it.
      if (next.relayed) this.relayChats.add(chat); else this.relayChats.delete(chat);
      this.logs.info("conversation", `send waiting conversation=${chat} characters=${next.text.length} attachments=${next.files.length}`);
      // Taken from the line as it starts; a start that is refused puts it back where it was.
      this.queue.take(next.id);
      let sending: ReturnType<Host["submit"]>;
      try { sending = this.submit(chat, next.text || "Please review the attached files.", next.files, undefined, undefined, undefined, undefined, next.zone); }
      catch (error) { this.notStarted(chat, next, error); return; }
      started = true;
      this.changed(chat);
      sending.then(result => {
        this.attempts.delete(next.id);
        if (result.outcome === "failed") this.logs.warning("conversation", `run failed conversation=${chat}: ${result.error}`);
      }, error => this.notStarted(chat, next, error));
      // Held until the chat shows as working, so that the next message cannot start beside this one.
      for (let waited = 0; waited < 50 && !this.profile.busy(chat) && !this.answersClosed; waited += 1) await Bun.sleep(20);
    } finally {
      this.draining.delete(chat);
      // A line that moved goes on; one that did not is tried again by the sweep, not in a loop.
      if (started && this.queue.next(chat)) void this.drain(chat);
    }
  }

  async renderPage(url: string, code: string | undefined, signal: AbortSignal) {
    return this.browser.withAnonymousPage(url, new URL(url).hostname.replace(/^www\./, ""), signal, async page => {
      await page.goto(url, { waitUntil: "load", timeout: 15_000 });
      await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
      const title = (await page.title()).slice(0, 200), text = (await page.evaluate(() => document.body?.innerText ?? "")).slice(0, 400_000);
      let result: unknown;
      if (code) {
        try { result = await page.evaluate(`(async () => { ${code}\n })()`); }
        catch (error) { throw new OxError("invalid_argument", `The skill code failed in the page: ${String(error).slice(0, 300)}`); }
        if (JSON.stringify(result ?? null).length > 65_536) throw new OxError("limit_exceeded", "The skill returned more than 64 KiB. Return fewer, shorter fields.");
      }
      return { url: page.url(), title, text, result };
    });
  }

  researchPageReady(page: { spaceId: string; title: string }) {
    this.notify({ ...(this.inbox ? { id: stableID(`research-page:${this.profile.id}:${page.spaceId}`) } : {}), tag: `space-${page.spaceId}`,
      url: `/#/spaces/${encodeURIComponent(page.spaceId)}`, urgency: "normal",
      title: language => language === "zh-Hans" ? "摘要页已生成" : "Summary page ready", body: () => page.title });
  }

  /** Decision 0307: what runs in hidden chats, by the chat it runs beside. */
  get beside() { return BesideRuns.for(join(this.paths.profiles, this.settings.profile.id, "vm/state")); }
  /** The chat whose step asked a card that stands in this one: this one's own, or a hidden one's beside it. */
  cardChat(id: number, promptId: string) {
    return this.profile.pendingPrompt(id)?.id === promptId ? id : this.beside.of(id).find(({ worker }) => this.profile.pendingPrompt(worker)?.id === promptId)?.worker ?? id;
  }
  /** The cards that wait beside a chat, with the name of the work that asks. */
  besideCards(id: number) {
    return this.beside.of(id).flatMap(({ worker, name }) => {
      const block = this.profile.waitingBlock(worker), prompt = this.profile.pendingPrompt(worker);
      if (!block || !prompt) return [];
      // An answer to it isn't kept on a device that is away from the Host.
      const { offline: _offline, ...kind } = block.kind;
      return [{ name, prompt, block: { ...block, kind } }];
    });
  }

  attention(id: number, request: PromptRequest) {
    if (request.kind === "page") Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state")).leavesCard(id);
    if (this.vm?.quietRun(id)) return;
    const text = request.kind === "approval" ? "approval" : request.kind === "page" && request.page !== "desktop" ? "login" : "input";
    const beside = this.beside.get(id), chat = beside?.chat ?? id;
    void this.profile.summary(chat).then(summary => this.notify({ tag: beside ? `task-${beside.schedule}` : `conversation-${chat}`, url: `/#/c/${chat}`, urgency: "high",
      title: () => beside?.name ?? summary.title, body: language => noticeText(language, text) }), error => this.logs.warning("notifications", describe(error)));
  }

  changed(id: number) {
    // Decision 0307: of hidden work a chat shows only the card it waits on.
    const beside = this.beside.get(id);
    if (beside) {
      const card = this.profile.pendingPrompt(id)?.id;
      if (card === beside.card) return;
      beside.card = card; id = beside.chat;
    }
    // Decision 0105 (2a): once the Host is closing, a change is sent at once, so it's numbered before the change log closes.
    if (this.closing) { this.emit({ type: "conversation", id }); return; }
    this.changes.add(id);
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const ids = [...this.changes];
      this.changes.clear();
      for (const changed of ids) this.emit({ type: "conversation", id: changed });
    }, 100);
  }

  defaultModel(): ModelChoice | undefined {
    const stored = this.settings.defaultModel;
    if (this.providers.connections || this.providers.connectionsLocked) return stored ? this.providers.savedChoice(stored) : undefined;
    if (stored?.connectionId) return undefined;
    if (stored && this.providers.configured(stored.provider) && this.providers.models.getModel(stored.provider, stored.modelId)) return stored;
    return this.providers.available()[0];
  }

  async modelSettingsChanged() {
    const connections = this.providers.connections, stored = this.settings.defaultModel;
    if (connections && !stored?.connectionId) {
      const choice = stored ? this.providers.savedChoice(stored) : connections.entries.length === 1 ? this.providers.available()[0] : undefined;
      if (choice) return this.updateSettings({ defaultModel: choice });
    }
    this.emit({ type: "settings" });
  }
  /** Decision 0076: the person's answer to the card a chat waits on, as its respond route gives it: decision 0058's secret (the Mac password) only over an
   * encrypted connection or on this computer. Decision 0105 (step 3, 3c): an answer given on a device without
   * the Host is given the same way, once the Host has it. */
  answerCard(request: Request, id: number, promptId: string, response: PromptResponse, approvedBy?: string) {
    const cancel = typeof response === "object" && "cancel" in response, pending = this.profile.pendingPrompt(id);
    if (!cancel && pending?.secure && pending.id === promptId && !encryptedTransport(request)) throw new HTTPError(403, "Send the Mac password only from this Mac or over an encrypted connection.");
    this.profile.respond(id, promptId, response, approvedBy);
  }
  async saveBrowserLogin(url: string, username: string, password: string) { if (!this.vm) throw new Error("The Host is not ready"); await this.vm.saveLogin(url, username, password); }
  submit(...args: Parameters<VMContext["submit"]>) { return this.submitTask(true, ...args); }
  submitDirect(id: number, text: string, attachments: string[], timeZone: string | undefined, owner: string, windowReview = false) {
    return this.submitTask(true, id, text, attachments, undefined, undefined, undefined, undefined, timeZone, undefined, owner, windowReview);
  }
  /** Decision 0303: what no longer asks since the person said so on a card; undefined without the gate. */
  async noLongerAsks() { return messageGrantsEnabled() ? Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state")).allowed() : undefined; }
  /** Decision 0114: the approval to run commands "for this task" of the request whose review card was answered with Request changes goes to the follow-up (`into`, the request id it will be sent with), if the gate is on and it applies. */
  carryApprovals(chat: number, from: string, into: string) { return Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state")).carry(chat, from, into); }
  /** Decision 0076: the turns the person's answers to waiting cards start, in order, each once its chat is free (with the rules of the person's own turn). */
  private readonly answers = new Map<number, { text: string; title: string }[]>();
  private answersClosed = false;
  handoffAnswered(id: number, text: string, title: string) {
    const queue = this.answers.get(id) ?? [];
    queue.push({ text, title });
    this.answers.set(id, queue);
    if (queue.length === 1) void this.answerTurns(id);
  }
  /** Decision 0092: an answer to a card that waited on its own has its turn waiting or running in this chat. */
  answersWaiting(id: number) { return this.answers.has(id); }
  private async answerTurns(id: number) {
    const approvals = Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state"));
    for (let next = this.answers.get(id)?.[0]; next && !this.answersClosed; next = this.answers.get(id)?.[0]) {
      while ((this.profile.busy(id) || approvals.scopeOpen(id)) && !this.answersClosed) await Bun.sleep(250);
      if (this.answersClosed) break;
      try {
        const result = await this.submitTask(false, id, next.text, [], { continuation: true, handoff: true }, crypto.randomUUID(), undefined, undefined, undefined, { trusted: true, title: next.title });
        if (result.outcome === "failed") this.logs.warning("handoff", `answer turn failed conversation=${id}: ${result.error}`);
      } catch (error) {
        // The person sent something in the same moment: wait for it, then try again.
        if (this.profile.busy(id) || approvals.scopeOpen(id)) continue;
        this.logs.warning("handoff", `answer turn not started conversation=${id}: ${describe(error)}`);
      }
      this.answers.get(id)?.shift();
    }
    this.answers.delete(id);
  }
  /** Decision 0057: a follow-through's step runs with the rules of the user's own turn, and its notification is named by the follow-through. */
  private readonly followTitles = new Map<string, string>();
  /** Decision 0099: the requests the person made (typed, or a turn that carries theirs on), so that only those tell them of a failure. */
  private readonly personal = new Set<string>();
  /** Decision 0094: a routine's note is announced by the routine's name, not by the prompt it was written from. */
  private readonly routineTitles = new Map<string, (language: "en" | "zh-Hans") => string>();
  private submitTask(foreground: boolean, id: number, text: string, attachments: string[] = [], origin?: Parameters<LinuxProfile["send"]>[3], requestID: string = crypto.randomUUID(),
    schedule?: { id: string; active(): boolean; goal?: string; followUp?: boolean; unattended?: true; waits?: true; audit?: { key: string; conversation: number } }, submission?: Parameters<LinuxProfile["send"]>[5], timeZone?: string,
    follow?: { trusted: true; title: string }, directOwner?: string, windowReview = false) {
    const approvals = Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state"));
    // Decision 0099: a follow-through's own final step is a scheduled run that tells of its own failure; the turn an answer to a waiting card starts is the person's.
    const theirs = !schedule && (foreground || !!follow?.trusted && !!origin && "handoff" in origin);
    // Decision 0100: such a request has an allowance, and a record of it is kept while it works.
    const limit = theirs && runLimitsEnabled() ? this.runLimit() : undefined;
    const lookup = foreground && !schedule && !origin && !attachments.length && !submission?.reply ? requestedPublicLookup(text) : undefined;
    const ordinary = foreground && !origin && !schedule && !attachments.length && !submission?.reply;
    const initiative = personalInitiativeEnabled(), epoch = this.discoveryEpoch;
    const chatOnly = (ordinary || initiative && foreground && !origin && !schedule) && requestsChatOnly(text);
    const choice = initiative && ordinary ? automaticHelpChoice(text) : undefined;
    const changeHelp = choice && (() => this.changeAutomaticHelp(id, choice));
    const namedSources = ordinary && !chatOnly && quietDiscoveryEnabled(this.settings) ? discoveryLinks(text) : undefined;
    const discoveryActive = initiative ? () => !!namedSources && !choice && this.discoveryEpoch === epoch && quietDiscoveryEnabled(this.settings) : undefined;
    const task = approvals.withTask(id, requestID, schedule, async () => {
      // Decision 0120: the run a steer may be sent to is the one a message the person typed has started (not a schedule's, and not a public lookup, which is a short fixed task).
      const steerable = foreground && !schedule && !lookup && steerRunEnabled();
      const record = () => {
        this.talk.started(id, requestID);
        if (theirs && (runSignalsEnabled() || runLimitsEnabled())) this.personal.add(requestID);
        if (limit) this.runs.begin(id, requestID, Date.now());
        if (steerable) {
          const relay = this.relayChats.has(id);
          const author = directOwner ?? (submission?.windowReview ? submission.owner : undefined);
          const binding = !relay && author && (computerPlansEnabled() || talkGuideEnabled()) ? {
            request: requestID, owner: author, epoch: this.contentEpoch, receipt: join(this.paths.data, "computer-plan.json"),
            route: () => this.queueRoute(id), correction: () => this.queue.steers(id, requestID).length > 0,
          } : undefined;
          const computer = directOwner ? binding : undefined;
          this.ownRuns.set(id, { request: requestID, relay, computer, ...directOwner && !relay ? { direct: true as const } : {},
            ...windowViewEnabled() && (windowReview || submission?.windowReview) ? { window: binding } : {},
            ...ordinary && computer && computerFieldReceiptsEnabled() ? { fieldReceipt: true as const } : {} });
        }
      };
      const begin = () => {
        this.computer?.turnStarted(id, (foreground || !!follow?.trusted) && !(origin && "handoff" in origin));
        if (chatOnly && chatExclusionAvailable()) return this.profile.quietDiscovery.excludeChat(id).then(() => {
          if (quietDiscoveryEnabled(this.settings)) this.emit({ type: "discovery" });
          record();
        });
        record();
      };
      if (submission?.verifyModel) submission = { ...submission, begin };
      else { const preparing = begin(); if (preparing) await preparing; }
      let result: Awaited<ReturnType<LinuxProfile["send"]>>;
      // A start that is refused never reaches `finished`, which is where the record goes.
      try { result = await this.profile.send(id, text, attachments, origin, requestID, submission, timeZone ? { timeZone } : undefined, limit, changeHelp); }
      catch (error) { if (limit) this.runs.end(requestID); throw error; }
      finally {
        this.talk.ended(id, requestID);
        if (steerable && this.queue.hold(id, requestID)) this.changed(id);
        if (steerable && this.ownRuns.get(id)?.request === requestID) this.ownRuns.delete(id);
      }
      if ((lookup || namedSources) && quietDiscoveryEnabled(this.settings) && result.outcome === "completed" && result.text) {
        try {
          await this.vm?.finishDiscoveryTurn(id, requestID, result.text);
          if (namedSources && discoveryActive?.() && approvals.discoverySubmission(id)?.id === requestID) {
            await approvals.quietScope(allows => this.profile.quietDiscovery.interest(id, requestID, namedSources, allows, discoveryActive));
          }
        }
        catch (error) { this.logs.warning("quiet-discovery", describe(error)); }
      }
      return result;
    }, lookup,
      ordinary && !chatOnly || !!follow?.trusted, namedSources, foreground && !(origin && "continuation" in origin), discoveryActive, !!origin && "handoff" in origin);
    // A start that is refused (a chat already working) never reaches `finished`, where the request goes from the set.
    void task.catch(() => this.personal.delete(requestID));
    if (follow) {
      this.followTitles.set(requestID, follow.title);
      const forget = () => { setTimeout(() => this.followTitles.delete(requestID), 5_000); };
      void task.then(forget, forget);
    }
    const routine = schedule && proactiveMessagesEnabled() ? routineKindOf(this.settings.profile.id, schedule.id) : undefined;
    if (routine) {
      this.routineTitles.set(requestID, language => routineTitle(routine, language));
      const forgetRoutine = () => { setTimeout(() => this.routineTitles.delete(requestID), 5_000); };
      void task.then(forgetRoutine, forgetRoutine);
    }
    if (!continuationEnabled() || schedule || origin && "continuation" in origin) return task;
    return task.then(result => {
      const remaining = result.outcome === "completed" ? this.profile.takeContinuation(id) : undefined;
      if (remaining) void this.submitTask(false, id, continuationPrompt(remaining, richAnswersEnabled() && browserJobsEnabled()), [], { continuation: true }).then(next => {
        if (next.outcome === "failed") this.logs.warning("continuation", `follow-up failed conversation=${id}: ${next.error}`);
      }, error => this.logs.warning("continuation", `follow-up not started conversation=${id}: ${describe(error)}`));
      return result;
    });
  }
  private async pageAuthority(call: FunctionCall, previous?: string) {
    if (!museParityEnabled()) return "";
    const snapshot = async () => {
      await this.profile.syncLibrary();
      const spaces = (await this.profile.library.listSpaces()).filter(space => space.entryPath === call.page!.path)
        .sort((a, b) => a.id.localeCompare(b.id));
      const opened = await this.profile.openFile(call.page!.path);
      if (opened.entry.size > 32 * 1024 * 1024) throw new OxError("permission_denied", "This page exceeds its original HTML boundary.");
      const fingerprint = sha256(canonicalJSON({ file: sha256(await opened.file.bytes()),
        spaces: spaces.map(space => ({ id: space.id, fileId: space.fileId, data: space.dataGrants ?? [], connections: space.connections ?? [] })) }));
      if (call.page?.source) {
        const current = await this.profile.spaceOpening(call.page.path, sha256(await opened.file.bytes()));
        if (canonicalJSON(current) !== canonicalJSON(call.page.source)) throw new OxError("permission_denied", "This frame's original code or grants changed. Explicitly reload the Space.");
      }
      return { spaces, fingerprint };
    };
    const initial = await snapshot();
    const denied = () => new OxError("permission_denied", "The Space or its original file changed. Reopen it before making a new service request.");
    if (previous !== undefined && previous !== initial.fingerprint) throw denied();
    const approvals = Approvals.for(join(this.paths.profiles, this.settings.profile.id, "vm/state"));
    for (const space of initial.spaces) await approvals.require(call, `ox.space.bridge:${space.id}`, "ask", { title: "Space service access",
      body: call.name === "ox.space.source.read" ? "Allow this Space to check a declared public webpage? Your website permissions still apply. No sign-in is used."
        : "Allow this Space to use the original service bridge? Each connector action still needs its own permission." });
    if ((await snapshot()).fingerprint !== initial.fingerprint) throw denied();
    await approvals.guard(call);
    return initial.fingerprint;
  }

  async setAutomaticHelp(enabled: boolean) {
    if (!quietDiscoveryAvailable()) throw new HTTPError(503, "Automatic help is unavailable on this Host.");
    await this.updateSettings({ quietDiscovery: enabled });
    this.emit({ type: "discovery" });
  }

  private async changeAutomaticHelp(id: number, { enabled, zh }: { enabled: boolean; zh: boolean }) {
    if (!await this.profile.quietDiscovery.chatEligible(id)) return zh
      ? "没有更改自动帮助。请在普通聊天或「设置」中更改。" : "Automatic help is unchanged. Use a regular chat or Settings.";
    await this.setAutomaticHelp(enabled);
    if (quietDiscoveryEnabled(this.settings) !== enabled) return zh
      ? "自动帮助设置已变更，请查看「设置」。" : "The automatic help setting changed. Check Settings.";
    if (zh) return enabled ? "已恢复自动帮助。已有提醒和定时任务不变。" : "已暂停自动帮助。已有提醒和定时任务不变。";
    return enabled ? "Automatic help resumed. Your reminders and schedules are unchanged." : "Automatic help paused. Your reminders and schedules are unchanged.";
  }

  async updateSettings(change: Partial<HostSettings>, verify?: () => void | Promise<void>) {
    const write = this.settingsWrites.then(async () => {
      await verify?.();
      const next = { ...this.settings, ...change };
      await writeJSON(this.paths.settings, keptSettings(next));
      if (quietDiscoveryEnabled(this.settings) !== quietDiscoveryEnabled(next)) this.discoveryEpoch++;
      this.settings = next;
      this.emit({ type: "settings" });
    });
    this.settingsWrites = write.catch(() => {});
    return write;
  }

  /** Decision 0089: the stable installation ID this Host gives a provider when an account signs in, made on first use. */
  async providerDeviceId() {
    const existing = this.settings.providerDeviceId;
    if (existing) return existing;
    const id = crypto.randomUUID();
    await this.updateSettings({ providerDeviceId: id });
    return this.settings.providerDeviceId ?? id;
  }

  /** Decision 0089: the model servers running on this computer's loopback, and which of them are already connected. Looks only. */
  async localServers() {
    const connected = new Set(localMachines(this.settings).map(machine => normalAddress(machine.baseUrl)));
    return findLocalServers(address => connected.has(address));
  }

  async servedModels() {
    const machines = await Promise.all(localMachines(this.settings).map(async machine => {
      const connection = this.providers.connections?.sole(machine.id);
      const ref = connection ? connectionRef(machine.id, connection.id) : machine.id;
      try {
        const groups = weightGroups(await listedModels(machine.baseUrl, await this.providers.key(machine.id, connection?.id)));
        if (modelChoiceEnabled()) this.providers.setStatus(ref, "working");
        return { ...this.machineSummary(machine), error: null, served: groups.map(group => ({ ...group, added: group.ids.filter(id => machine.models.includes(id)) })) };
      } catch (failure) {
        if (modelChoiceEnabled()) this.providers.setStatus(ref, "serverDown");
        return { ...this.machineSummary(machine), error: unreachable(new URL(machine.baseUrl).host, failure), served: [] };
      }
    }));
    return { machines, media: await this.media.health() };
  }

  private checkedAt = new Map<string, number>();
  /** Decision 0090 (gate on): Check now for a key or a server: one request that lists its models, never a model call. Within the interval it asks nothing and returns what is known. */
  async checkConnection(selector: string): Promise<ProviderInfo> {
    const connections = this.providers.connections;
    const connection = connections?.get(selector) ?? connections?.find(selector);
    if (connections && !connection) throw connectionUnavailable();
    const id = connection?.provider ?? selector, ref = connection ? connectionRef(id, connection.id) : id;
    const info = () => this.providers.catalog().find(entry => entry.id === id && entry.connectionId === connection?.id);
    const known = info();
    if (!known) throw new HTTPError(404, "No such connection.");
    if (Date.now() - (this.checkedAt.get(ref) ?? 0) < connectionCheckMs()) return known;
    const machine = localMachines(this.settings).find(entry => entry.id === id);
    if (machine) {
      this.checkedAt.set(ref, Date.now());
      try { await listedModels(machine.baseUrl, await this.providers.key(id, connection?.id)); this.providers.setStatus(ref, "working"); }
      catch { this.providers.setStatus(ref, "serverDown"); }
    } else {
      if (known.account) throw new HTTPError(400, "Check now is for keys and servers.");
      const key = known.configured ? await this.providers.key(id, connection?.id) : undefined, request = key ? this.providers.checkRequest(id, key) : undefined;
      if (!request) throw new HTTPError(400, known.configured ? "This connection can't be checked." : "Add a key first.");
      this.checkedAt.set(ref, Date.now());
      try {
        const response = await fetch(request.url, { headers: request.headers, redirect: "error", signal: AbortSignal.timeout(8_000) });
        // A reporting provider's answer says more than whether the key works; any other body is dropped unread.
        const body = response.ok && this.providers.reporting(id) ? await response.json().catch(() => undefined) : await response.arrayBuffer().then(() => undefined, () => undefined);
        this.providers.setStatus(ref, response.ok ? "working" : httpState(response.status));
        if (this.providers.reporting(id)) this.providers.readReport(ref, body);
      } catch { this.providers.setStatus(ref, "unreachable"); this.providers.staleReport(ref); }
    }
    const checked = info();
    if (!checked) throw connectionUnavailable();
    this.emit({ type: "settings" });
    return checked;
  }

  private machineSummary(machine: LocalMachine) {
    return { id: machine.id, connectionId: this.providers.connections?.sole(machine.id)?.id, name: machine.name ?? null, baseUrl: machine.baseUrl, images: !!machine.images, local: ["127.0.0.1", "localhost", "[::1]"].includes(new URL(machine.baseUrl).hostname) };
  }

  async pairMachine(request: { address: string; name?: string; key?: string; images?: boolean }) {
    const baseUrl = machineURL(request.address);
    if (localMachines(this.settings).some(machine => machine.baseUrl === baseUrl)) throw new Error("This machine is already paired");
    let listed: Listed[];
    try { listed = await listedModels(baseUrl, request.key); }
    catch (failure) { throw new Error(unreachable(new URL(baseUrl).host, failure)); }
    const models = weightGroups(listed).slice(0, 20).map(group => {
      const weights = group.weights.toLowerCase();
      return group.ids.filter(id => weights.includes(id.toLowerCase())).sort((a, b) => b.length - a.length)[0] ?? group.ids[0]!;
    });
    if (!models.length) throw new Error(`${new URL(baseUrl).host} answered, but serves no models`);
    const id = `${machinePrefix}${crypto.randomUUID().slice(0, 8)}`;
    const name = request.name?.trim() || new URL(baseUrl).hostname;
    await this.saveMachine(id, { baseUrl, models, name, images: request.images === true }, request.key);
    if (request.key && !this.providers.connections) await this.providers.setKey(id, request.key);
    this.logs.info("settings", `machine paired id=${id} models=${models.length}`);
    return { id, name, models, connectionId: this.providers.connections?.sole(id)?.id };
  }

  async saveMachine(id: string, value: CustomProvider | undefined, key?: string, connectionId?: unknown) {
    if (this.providers.connectionsLocked || !this.providers.connections && connectionId !== undefined) throw connectionConflict();
    let machine: CustomProvider | undefined;
    if (value) {
      const url = new URL(value.baseUrl);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("Use an http:// or https:// endpoint");
      if (this.providers.connections && (url.username || url.password || url.search || url.hash)) throw new Error("Enter a server endpoint without credentials, query or fragment.");
      const models = [...new Set(value.models.map(model => model.trim()).filter(Boolean))];
      if (!models.length || models.length > 50 || models.some(model => model.length > 200)) throw new Error("List 1-50 model IDs served by the endpoint");
      const baseUrl = url.toString().replace(/\/+$/, "");
      const previous = localMachines(this.settings).find(entry => entry.id === id);
      const connection = previous && this.providers.connections?.require(id, connectionId);
      if (this.providers.connections && (!previous && connectionId !== undefined || previous && previous.baseUrl !== baseUrl)) throw connectionConflict();
      const held = await this.providers.key(id, connection?.id);
      if (connection && key && key !== held) throw connectionConflict();
      if (previous && previous.baseUrl !== baseUrl && !key) await this.providers.setKey(id, null).catch(() => {});
      const contextWindow = await servedContext(baseUrl, models, key || (previous?.baseUrl === baseUrl ? held : undefined));
      if (connection) this.providers.connections!.require(id, connection.id);
      else if (!previous) await this.providers.addServer(id, key);
      machine = { baseUrl, models, ...(value.name?.trim() ? { name: value.name.trim().slice(0, 60) } : {}), ...(value.images ? { images: true } : {}), ...(contextWindow ? { contextWindow } : {}),
        ...(value.tools === false ? { tools: false } : {}) };
    }
    const change: Partial<HostSettings> = !machine ? withoutMachine(this.settings, id) : id === customProviderID ? { custom: machine }
      : { machines: (this.settings.machines ?? []).some(entry => entry.id === id) ? this.settings.machines!.map(entry => entry.id === id ? { id, ...machine! } : entry) : [...this.settings.machines ?? [], { id, ...machine }] };
    this.providers.setMachines(localMachines({ ...this.settings, ...change }));
    await this.updateSettings(change);
    if (this.providers.connections) await this.modelSettingsChanged();
  }

  async removeMachine(id: string, connectionId?: unknown) {
    if (!localMachines(this.settings).some(machine => machine.id === id)) throw new Error(`Machine not found: ${id}`);
    await this.providers.removeServer(id, connectionId);
    await this.saveMachine(id, undefined);
    this.logs.info("settings", `machine removed id=${id}`);
  }

  async setCustomProvider(custom: CustomProvider | undefined, key?: string, connectionId?: unknown) {
    if (custom) await this.saveMachine(customProviderID, custom, key, connectionId);
    else if (this.settings.custom) await this.removeMachine(customProviderID, connectionId);
  }

  async close() {
    this.answersClosed = true;
    this.runsClosed = true;
    if (this.runBeat) clearInterval(this.runBeat);
    if (this.awakeTimer) clearInterval(this.awakeTimer);
    this.health?.close();
    await this.letGoAwake();
    if (this.queueSweep) clearInterval(this.queueSweep);
    this.commands?.clear();
    this.signIns.close();
    // The changes gathered for the next 100 ms go now, and any later one at once (decision 0105, 2a: each is numbered before the change log closes).
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    this.closing = true;
    const pending = [...this.changes];
    this.changes.clear();
    for (const changed of pending) this.emit({ type: "conversation", id: changed });
    if (this.watcher) clearInterval(this.watcher);
    if (this.skillReview) clearTimeout(this.skillReview);
    await this.vm?.close();
    await this.inbox?.close();
    await this.settingsWrites;
    this.dataControls.close();
    await this.profile?.close();
    await this.browser?.shutdown();
    await this.usage?.flush();
    await this.unlocks?.flush();
    await this.relayChats.flush();
    await this.queue.flush();
    await this.runs.flush();
    // Last, after everything that could still send a change: a log closed here is trusted at the next start.
    await this.changeLog?.close();
    await this.logs.flush();
  }
}
