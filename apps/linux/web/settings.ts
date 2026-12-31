import { awayAvailable, awayChooseModel, awayNow, awayState, onAwayChange, setAway, type AwaySpace } from "./away";
import { awayLine, richDescribe, explain, sentence } from "./explain";
import { api, APIError, ask, closeOnBackdrop, download, failed, formDialog, hostConsole, menu, nativeShell, openHostConsole, readOnly, relativeTime, returnFocus, sheet, toast, type MenuItem, placeToasts, privateConnection, voiceSample, type VoiceReview } from "./client";
import { h, icon, pagePreview, type IconName } from "./dom";
import { appShellOn, dragToClose, slideAway } from "./app-shell";
import { polished } from "./overlay-kit";
import { hostText, isLanguage, languagePreference, locale, region, spacedLatin, t, type StringKey } from "./i18n";
import { accountName, accountRank, openGeminiSheet, openSignInSheet, type LocalServer, type Revocation } from "./model-sign-in";
import { usageLink, usageOpened, usagePage } from "./model-usage";
import { finishedTasks, routineGroup, routinesNow, type RoutineScope } from "./routines";
import { nameWithPlan, stateText, statusLines, todayText, tokensToday } from "./model-status";
import { connectionKey, connectionName, matches, selectable, unavailableName } from "./model-selection";
import { modelLabel } from "./model-picker";
import { automaticSpeech, chooseSpeechLanguage, speechLanguageName, speechLanguages } from "./local-speech";
import { previewVoice, stopVoicePreview } from "./voice";
import { voiceExample } from "../src/speech-text";
import { foldersSettings } from "./folders";
import { shoppingSettings } from "./shopping";
import { searchSummary, webSearchSettings } from "./web-search";
import { avatar, connectRepositoryForm, importServiceFile, keepFocus, openSkillsSheet, repositoryRow, serviceRow, skillsContent, type RepositoryRow, type SecretRow, type ServiceRow } from "./capabilities";
import { qrCode } from "./qr";
import { openTailscaleGuide, pairQR, phoneGuide, phoneRoute, type PhoneSetup } from "./phone-guide";
import { askTerminalTabs, removeMacPassword, saveMacPassword, setComputerUse, setRemoteControl, type ComputerUseStatus, type DesktopStatus, type Unlock } from "./desktop";
import { openWhatsNew } from "./onboarding";
import { openNotifications } from "./notifications";
import { mountDataControls, type ArchivedChats } from "./data-controls";
import { copyInfo, copyOn } from "./offline-copy";
import { editsPending, editsReady } from "./offline-edits";
import { shortDate } from "./combine";
import { mountConnectors, type ConnectorTarget } from "./connectors";
import { mountPermissions, permissionGroup } from "./permissions";

export type ModelChoice = { provider: string; connectionId?: string; modelId: string; thinkingLevel?: string };
export type ModelInfo = { id: string; name: string; /** Decision 0090 (gate on): the levels the model supports, when there is a choice to make. */ thinkingLevels?: string[] };
export type Provider = { id: string; name: string; configured: boolean; custom: boolean; baseUrl: string; models: ModelInfo[];
  connectionId?: string; alias?: string; canAddKey?: true;
  adc?: { project: string | null; location: string | null; credentialState: "available" | "missing" | "insecure" | "unavailable" | "invalid" };
  /** Decision 0089 (gate on): the provider offers an account sign-in, and whether one is held. `accountOnly` (decision 0091): it takes no pasted key. */
  signIn?: true; account?: "signedIn" | "signInAgain"; accountOnly?: true;
  /** Decision 0090 (gate on): the last evidence about it, its plan where one is reported, and which one it is (a key's last four characters, an email masked). */
  status?: { state: string; at: number }; plan?: string; label?: string; checkable?: true; reports?: true };
export type Machine = { id: string; connectionId?: string; name: string | null; baseUrl: string; models: string[]; images: boolean; hasKey: boolean };
export type Settings = { host: { id: string; version: string; platform?: string }; profile: { id: string; name: string }; storage: string; defaultModel: ModelChoice | null;
  providers: Provider[]; machines: Machine[]; contentEpoch?: number; quietDiscovery?: boolean;
  /** Decision 0304 (gate on): a chat also lists the steps the agent took. */
  showActivity?: boolean;
  /** Decision 0107 (2d-1): the version of Space pages' bridge (with kept pages). */
  pageBridge?: string;
  /** Decision 0089: Models adds a model by account, by key or from a server on the computer. */
  providerSignIn?: boolean;
  /** Decision 0090: one model picker with a Reasoning control, grouped by connection and maker. */
  modelChoice?: boolean;
  modelConnections?: boolean;
  unavailableDefault?: ModelChoice;
  /** Decision 0090: this computer counts what each connection and model reports, and Models and General open a Usage page. */
  modelUsage?: boolean;
  /** Decision 0094: the agent's own messages; General has a Daily note. */
  proactiveMessages?: boolean;
  /** Decision 0062: the app shell's Tabs and the rest, kept on the Host (null before the first one). */
  appNavigation?: { tabs: string[]; others: string[]; removed?: string[] } | null;
  features?: { /** Decision 0082: This iPhone's own core. */ phone?: boolean; /** Decision 0085: an away space's core, and the computer it stands in for. */ away?: AwaySpace; /** Decision 0083: other devices' OpenOx can join this computer. */ combine?: boolean; folders?: boolean; webSearch?: boolean; voiceInput?: boolean; shopping?: boolean; multiBrowser?: boolean; museParity?: boolean; browserJobs?: boolean; agentPresence?: boolean; recentChats?: boolean; richPages?: boolean; globalSearch?: boolean; goals?: boolean; library?: boolean; spaces?: boolean; feed?: boolean; ideas?: boolean; identity?: boolean; approvalHistory?: boolean; chatAttention?: boolean; secureStore?: boolean; dataControls?: boolean; connectors?: boolean; permissions?: boolean; proactiveAgent?: boolean; clearStatus?: boolean; /** Decision 0312: whatever the assistant says by itself looks like its replies. */ oneVoice?: boolean; /** Decision 0314: pages and Spaces can leave the navigation. */ tabRemoval?: boolean; /** Decision 0303. */ plainAnswers?: boolean; handoffs?: boolean; /** Decision 0098. */ sendWhileWorking?: boolean; /** Decision 0120: a message sent while the chat works can go to the run. */ steerRun?: boolean; /** Decision 0099. */ runSignals?: boolean; /** Decision 0103. */ runCard?: boolean; /** Decision 0108. */ runChanges?: boolean; /** Decision 0113. */ reviewCard?: boolean; /** Decision 0115: an approved review card offers Keep on main. */ reviewKeep?: boolean; /** Decision 0113 (§3). */ codingAsk?: boolean; /** Decision 0100. */ runLimits?: boolean; nativeApps?: boolean; pairPage?: boolean; remoteControl?: boolean; computerUse?: boolean; macUnlock?: boolean; computerPage?: boolean; /** Decision 0088. */ simpleComputerPage?: boolean; computerTakeOver?: boolean; appShell?: boolean; alwaysOn?: boolean; offlineCopy?: boolean; /** Decision 0105: opening fast (the lighter chat view). */ fastOpen?: boolean; /** Decision 0107: the apps keep a full copy. */ fullCopy?: boolean; /** Decision 0107 (2d-1): a full copy keeps Space pages. */ keptPages?: boolean; /** Decision 0107 (2d-3): a kept page's saves wait for the Host. */ keptWrites?: boolean; /** Decision 0105 (step 3, 3a): changes made without the Host wait for it. */ offlineEdits?: boolean;
    promptClarity?: boolean;
    taskGrants?: boolean;
    feedPictures?: boolean;
    nativeSideChats?: boolean;
    nativeReruns?: boolean;
    nativeRerunInputs?: boolean;
    nativeConnectorReview?: boolean;
    nativeBrowserTasks?: boolean;
    nativeLinkPress?: boolean;
    readingVoices?: boolean;
    notificationSettings?: boolean;
    routineSettings?: boolean;
    browserSettings?: boolean;
    connectorSettings?: boolean;
    storeSettings?: boolean;
    accessPanels?: boolean;
    dataSettings?: boolean;
    setupSettings?: boolean;
    signOutReview?: boolean;
    personalInitiative?: boolean;
    chatSettings?: boolean;
    uiPolish?: boolean;
    desktopShell?: boolean;
    safeSpace?: boolean;
    deviceContinuity?: boolean;
    voiceSteer?: boolean;
    liveTalk?: boolean;
    webWatchTalk?: boolean;
    localSpeech?: boolean;
    /** Decision 0105 (step 3, 3b): memory changed without the Host waits too. */ offlineMemory?: boolean;
    /** Decision 0105 (step 3, 3c): a card answered without the Host waits too. */ offlineCards?: boolean;
    /** Decision 0105 (step 3, 3d): a chat's title, pin, archive and recall changed without the Host wait too. */ offlineChats?: boolean;
    /** Decision 0105 (step 3, 3e): a to-do, a goal or a side chat deleted without the Host waits too. */ offlineDeletes?: boolean } };
export type Device = { id: string; name: string; kind: string; createdAt: string; lastSeenAt: string | null };
/** Decision 0042: the Host machine's fixed entry reads in the app's language and can't be removed. */
export const named = (device: Device): Device => device.kind === "local" ? { ...device, name: t(/Mac/.test(device.name) ? "localHostEntryMac" : "localHostEntryComputer") } : device;
// Decision 0047: "Use anywhere" names Tailscale only for a tailnet address; a home-network address still needs Tailscale away from home.
const anywhere = (address: string | null) => {
  const route = address ? phoneRoute(address) : "none", host = address ? new URL(address).host : "";
  return route === "tailnet" ? t("connTailscaleReady", { address: host }) : route === "address" ? t("connAnywhereVia", { address: host }) : t("connTailscaleNeeded");
};
export type SettingsTab = "general" | "connections" | "models" | "profile" | "security" | "about" | "permissions" | "services" | "repositories" | "secrets"
  | "wallet" | "channels" | "data" | "voice" | "help" | "legal" | "browser" | "skills" | "folders" | "websearch" | "shopping" | "voiceinput";
export type Theme = "system" | "light" | "dark";
type MediaFeature = { id: "transcription" | "speech" | "image"; model: string; state: string };
type ServedModel = { weights: string; ids: string[]; added: string[]; contextLength: number | null };
type ServedMachine = { id: string; connectionId?: string; name: string | null; baseUrl: string; images: boolean; local: boolean; error: string | null; served: ServedModel[] };
type Served = { machines: ServedMachine[]; media: { reachable: boolean; memAvailableBytes: number | null; capabilities: MediaFeature[] } };
type Approval = { action: string; policy: string; kind: string; label: string; target: string | null };

export interface SettingsHost {
  /** Decision 0314: the pages that can leave the navigation, and whether each is there. */
  navigation?(): { pages(): { id: string; shown: boolean }[]; show(id: string, on: boolean): Promise<void> } | undefined;
  currentDevice(): string | undefined;
  changeLanguage?(value: string): boolean;
  reviewAvailable?(): boolean;
  automationsAvailable?(): boolean;
  settings(): Settings | null;
  apply(value: Settings, defaultChanged?: boolean): void;
  modelSelect(current: ModelChoice | null, onchange: (choice: ModelChoice) => void, testID: string): HTMLElement;
  show(tab: SettingsTab | null): void;
  close(): void;
  openHost(address: string, live?: () => boolean): Promise<void>;
  signOut(): Promise<void>;
  clearForSignOut(): Promise<boolean>;
  checkedSignOut(scope: RoutineScope, checkOnly: boolean): Promise<boolean>;
  openPage(id: string): void;
  presentPage(id: string): void;
  importConversation(file: File): void;
  startConversation(domain: string): void;
  /** Decision 0056: with the app shell, Help & support lists the keyboard shortcuts the rail's menu used to. */
  shortcuts?(): void;
  /** Decision 0062: with the app shell, Data controls lists archived chats. */
  archivedChats?(): ArchivedChats | null;
}

const primaryTabs: SettingsTab[] = ["general", "connections", "models", "profile", "security", "about"];
const capabilityTabs: SettingsTab[] = ["permissions", "services", "repositories", "secrets"];
const deferredTabs: SettingsTab[] = ["wallet", "channels", "voice"];
export const settingsTabs: SettingsTab[] = [...primaryTabs, ...capabilityTabs, ...deferredTabs];
export const museSettingsTabs: SettingsTab[] = ["general", "services", "secrets", "permissions", "security", "data", "help", "legal"];
/** Rich pages add Muse's Browser section after General, then Skills (Muse has none; the owner asked to see and manage them). */
export const richSettingsTabs: SettingsTab[] = ["browser", "skills", "folders", "websearch", "shopping", "voiceinput"];
const richSettings = () => host?.settings()?.features?.richPages === true && host?.settings()?.features?.permissions === true;
// Like Muse: Skills open from the agent's Identity, Search and Shopping from Browser, and Folders sit in Connectors.
const museTabsAll = (): SettingsTab[] => richSettings() ? ["general", "browser", ...museSettingsTabs.slice(1).flatMap(tab => tab === "help" ? ["voice", tab] as SettingsTab[] : [tab])] : museSettingsTabs;
/** Decision 0082: on This iPhone, what needs a computer isn't listed (connectors, the secure store, site permissions, devices, the Browser, folders, and
 * read-aloud voices, which come from the computer's media service). */
const phoneHidden = new Set<SettingsTab>(["services", "secrets", "permissions", "security", "browser", "folders", "voice"]);
const museTabs = (): SettingsTab[] => host?.settings()?.features?.phone ? museTabsAll().filter(tab => !phoneHidden.has(tab)) : museTabsAll();
const tabs: Record<SettingsTab, { icon: IconName; label: () => string }> = {
  general: { icon: "gear", label: () => t("settingsGeneral") },
  connections: { icon: "host", label: () => t(host?.settings()?.features?.phone ? "whereRunsTitle" : "hostConnections") },
  models: { icon: "spark", label: () => t("models") },
  profile: { icon: "user", label: () => t("settingsProfile") },
  security: { icon: "shield", label: () => t("settingsSecurity") },
  about: { icon: "info", label: () => t("settingsAbout") },
  permissions: { icon: "check", label: () => t("permissions") },
  services: { icon: "plug", label: () => t("services") },
  repositories: { icon: "book", label: () => t("repositories") },
  secrets: { icon: "key", label: () => t("secrets") },
  wallet: { icon: "wallet", label: () => t("museWallet") },
  channels: { icon: "chat", label: () => t("museChannels") },
  data: { icon: "key", label: () => t("museDataControls") },
  voice: { icon: "mic", label: () => t("museVoiceAvatar") },
  help: { icon: "info", label: () => t("museHelpSupport") },
  legal: { icon: "shield", label: () => t("museLegalInfo") },
  browser: { icon: "globe", label: () => t("museBrowser") },
  skills: { icon: "tools", label: () => t("skills") },
  folders: { icon: "folder", label: () => t("folders") },
  websearch: { icon: "search", label: () => t("webSearch") },
  voiceinput: { icon: "mic", label: () => t("voiceInput") },
  shopping: { icon: "dollar", label: () => t("shopping") },
};
const museLabels: Partial<Record<SettingsTab, () => string>> = { services: () => t("museConnectors"), secrets: () => t("museSecureStore"), security: () => t("devices") };
export const settingsHeading = (tab: SettingsTab) => (museLabels[tab] ?? tabs[tab].label)();
const museIcons: Partial<Record<SettingsTab, IconName>> = { services: "grid", secrets: "safe", permissions: "hand", security: "devices",
  data: "lock", voice: "phone", help: "help", legal: "shieldCheck" };
const features: { id: MediaFeature["id"]; label: () => string }[] = [
  { id: "transcription", label: () => t("featureTranscription") }, { id: "speech", label: () => t("featureSpeech") }, { id: "image", label: () => t("featureImage") }];
const stateLabels: Record<string, () => string> = {
  ready: () => t("stateReady"), loads_on_use: () => t("stateOnUse"), loading: () => t("stateLoading"), not_installed: () => t("stateMissing"), insufficient_memory: () => t("stateNoMemory"),
};
const wide = window.matchMedia("(min-width: 900px)");

let dialog: HTMLDialogElement | undefined;
let body: HTMLElement | undefined;
let current: SettingsTab | null = null;
// How deep the shown page is (the list, a page, a page's sub-page), so a phone can push in or slide back (decision 0056).
let shownDepth: number | undefined;
let host: SettingsHost;
let generation = 0;
let pairingOpening = false;
type PasswordRow = { id: string; revision: number; site: string; connectedServices: number };
type PasswordList = { available: boolean; passwords: PasswordRow[]; scope?: RoutineScope; macLogin?: "saved" | "none" | "off" | "unavailable" };
type StoreRequest = "add" | "advanced" | "extensions" | { id: string; revision: number };
type PasswordIntent = { id: string; requestId: string; operation: "add" | "edit" | "delete"; expectedRevision: number };
type PasswordProof = { outcome: "committed" | "superseded" | "deleted" | "unconfirmed"; receipt: (PasswordIntent & { revision: number }) | null; password: PasswordRow | null; replayed?: boolean; inputApplied?: boolean };
type SecretIntent = { key: string; requestId: string; operation: "add" | "edit"; expectedId: string | null; expectedRevision: number };
type SecretProof = { outcome: "committed" | "superseded" | "deleted" | "unconfirmed"; receipt: (SecretIntent & { id: string; revision: number }) | null;
  secret: { key: string; id: string | null; revision: number } | null; replayed?: boolean; inputApplied?: boolean };
const secretID = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
let secretRecovery: { scope: string; intent?: SecretIntent } | undefined;
function rememberSecret(scope: string, intent?: SecretIntent) {
  if (secretRecovery?.scope === scope) secretRecovery.intent = intent;
  try { if (intent) sessionStorage.setItem(scope, JSON.stringify(intent)); else sessionStorage.removeItem(scope); }
  catch { toast(t("secretRecoveryUnavailable"), "error"); }
}
function restoreSecret(scope: string) {
  if (secretRecovery?.scope === scope) return secretRecovery.intent;
  secretRecovery = { scope };
  try {
    const text = sessionStorage.getItem(scope);
    if (!text) return;
    const value: unknown = text.length <= 768 ? JSON.parse(text) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(t("secretRecoveryInvalid"));
    const saved = value as Record<string, unknown>;
    if (typeof saved.key !== "string" || saved.key.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(saved.key) || !secretID(saved.requestId)
      || !(saved.operation === "add" || saved.operation === "edit") || !(saved.expectedId === null && saved.expectedRevision === 0 || secretID(saved.expectedId)
        && typeof saved.expectedRevision === "number" && Number.isSafeInteger(saved.expectedRevision) && saved.expectedRevision > 0)
      || Object.keys(saved).some(key => !["key", "requestId", "operation", "expectedId", "expectedRevision"].includes(key))) throw new Error(t("secretRecoveryInvalid"));
    secretRecovery.intent = { key: saved.key, requestId: saved.requestId, operation: saved.operation, expectedId: saved.expectedId,
      expectedRevision: saved.expectedRevision as number };
    return secretRecovery.intent;
  } catch (failure) {
    secretRecovery = undefined;
    throw new Error(failure instanceof Error && failure.message === t("secretRecoveryInvalid") ? failure.message : t("secretRecoveryUnavailable"));
  }
}
let passwordPage: { target: HTMLElement; refresh(): void; back(): void; dispose(): void; busy(): boolean } | undefined;
let storeRequest: StoreRequest | undefined;
let passwordAdvanced = false;
let passwordRecovery: PasswordIntent | undefined;
let passwordRecoveryKey: string | undefined;
let dataPage: ReturnType<typeof mountDataControls> | undefined;
let dataRequest: string | undefined;
let setupFocus: string | undefined;
let connectorPage: ReturnType<typeof mountConnectors> | undefined;
let pendingConnector: ConnectorTarget | undefined, pendingAdvanced = false;
/** Decision 0056: the next Settings › Connectors opens this connector's page. */
export function showConnector(domain: string, setup = false) { pendingConnector = { domain, setup }; }
/** Decision 0063: the Connectors page's Advanced opens Settings › Connectors at its advanced list (custom services and repositories). */
export function showAdvancedServices() { pendingAdvanced = true; }
let serviceAdvanced = false;
let permissionPage: ReturnType<typeof mountPermissions> | undefined;
let permissionAdvanced = false;
let requestedGroup: ReturnType<typeof permissionGroup>;
let locatePairing = false;
function disposePermissionPage() { permissionPage?.dispose(); permissionPage = undefined; }
function disposeConnectorPage() { connectorPage?.dispose(); connectorPage = undefined; }
function disposeDataPage() { dataPage?.dispose(); dataPage = undefined; }
function disposePasswordPage() {
  const page = passwordPage;
  passwordPage = undefined;
  page?.dispose();
  dialog?.removeAttribute("data-password-view");
}

const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch {} };
const museSettings = () => host?.settings()?.features?.museParity === true;
const advanced = (tab: SettingsTab | null) => tab !== null && !museTabs().includes(tab);
const tabLabel = (tab: SettingsTab) => museSettings() && museLabels[tab] ? museLabels[tab]!() : tabs[tab].label();
let deviceView: string | null = null;
const accents = [
  { id: "auto", color: "#1893FF", text: "#001725", label: () => t("museAccentAuto") },
  { id: "blue", color: "#007AFF", text: "#FFFFFF", label: () => t("museAccentBlue") },
  { id: "azure", color: "#0099FF", text: "#001725", label: () => t("museAccentAzure") },
  { id: "purple", color: "#8954D0", text: "#FFFFFF", label: () => t("museAccentPurple") },
  { id: "pink", color: "#D90087", text: "#FFFFFF", label: () => t("museAccentPink") },
  { id: "amber", color: "#C87800", text: "#171000", label: () => t("museAccentAmber") },
  { id: "olive", color: "#718300", text: "#FFFFFF", label: () => t("museAccentOlive") },
  { id: "sand", color: "#B59B77", text: "#211507", label: () => t("museAccentSand") },
  { id: "neutral", color: "#EEEEEE", text: "#181818", label: () => t("museAccentNeutral") },
];
const modes: readonly Theme[] = ["light", "dark", "system"];
const isMode = (value: string): value is Theme => modes.some(mode => mode === value);
const isAccent = (value: string) => accents.some(accent => accent.id === value);

export function workspaceAppearance(edit?: { field: "mode" | "accent" | "language"; before: string; value: string }) {
  const read = () => {
    const mode = localStorage.getItem("ox.theme") ?? "system";
    const accent = localStorage.getItem("ox.muse-accent") ?? "auto";
    const language = localStorage.getItem("ox.language") ?? "auto";
    if (!isMode(mode) || !isAccent(accent) || !isLanguage(language)) return null;
    return { mode, accent, language };
  };
  try {
    const previous = read();
    if (!previous || edit === undefined) return previous;
    if (!edit || (edit.field !== "mode" && edit.field !== "accent" && edit.field !== "language") || previous[edit.field] !== edit.before) return null;
    if (edit.field === "language") {
      if (nativeShell()?.workspaceLanguage !== true || !isLanguage(edit.value)) return null;
      if (edit.value === previous.language) return previous;
      if (edit.value === "auto") localStorage.removeItem("ox.language");
      else localStorage.setItem("ox.language", edit.value);
    } else if (edit.field === "mode") {
      if (!isMode(edit.value)) return null;
      if (edit.value === "system") localStorage.removeItem("ox.theme");
      else localStorage.setItem("ox.theme", edit.value);
    } else {
      if (!isAccent(edit.value)) return null;
      localStorage.setItem("ox.muse-accent", edit.value);
    }
    const result = read();
    if (!result || result[edit.field] !== edit.value) return null;
    if (edit.field === "language") return result;
    applyTheme(result.mode);
    applyMuseAccent(true);
    refreshSettings("general");
    return result;
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
}

export function applyMuseAccent(enabled: boolean) {
  const root = document.documentElement;
  const selected = accents.find(accent => accent.id === stored("ox.muse-accent")) ?? accents[0]!;
  const automatic = enabled && polished() && selected.id === "auto";
  root.toggleAttribute("data-auto-accent", automatic);
  themeColors(root.dataset.theme, enabled && polished());
  if (!enabled || automatic) { root.style.removeProperty("--accent"); root.style.removeProperty("--primary-text"); return; }
  root.style.setProperty("--accent", selected.color);
  root.style.setProperty("--primary-text", selected.text);
}

export function applyTheme(theme: Theme = (stored("ox.theme") as Theme | null) ?? "system", save = false) {
  if (save) store("ox.theme", theme === "system" ? null : theme);
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
  const shell = nativeShell();
  if (shell?.platform === "macos") shell.workspaceTheme?.(theme === "light" || theme === "dark" ? theme : "system");
  root.lang = locale === "zh-Hans" ? "zh-CN" : "en";
  themeColors(root.dataset.theme, polished());
}
function themeColors(theme: string | undefined, workspace: boolean) {
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const dark = theme === "dark" || (!theme && meta.media.includes("dark"));
    meta.content = dark ? workspace ? "#181818" : "#0A0A0A" : "#FFFFFF";
  }
}

export const settingsOpen = () => !!dialog?.open;
export const settingsTab = () => current;
let signOutCheck: RoutineScope | undefined;
export function clearSignOutCheck() { signOutCheck = undefined; }
export function pendingSettingsVerification(settings: Settings) {
  if (signOutCheck?.connection === settings.profile.id && signOutCheck.epoch === settings.contentEpoch) return true;
  const suffix = `${settings.host.id}.${settings.profile.id}`;
  const password = `ox.password-request.${suffix}`, secret = `ox.secrets.request.${suffix}`;
  if (passwordRecoveryKey === password && passwordRecovery || secretRecovery?.scope === secret && secretRecovery.intent) return true;
  const requests = new Set([password, secret, `ox.permissions.request.${suffix}`, `ox.connectors.request.${suffix}`, `ox.data-controls.request.${suffix}`]);
  return Object.keys(sessionStorage).some(key => requests.has(key) || key.startsWith("ox.space.data.request."));
}
let requestedConnection: string | undefined, requestedProvider: string | undefined;
export function focusModelConnection(id?: string, provider?: string) { requestedConnection = id; requestedProvider = provider; }

function storeDestination(query: string): StoreRequest | undefined {
  if (query === "review=add") return "add";
  if (query === "review=advanced") return "advanced";
  if (query === "review=extensions") return "extensions";
  const match = /^review=website&id=([a-f0-9-]+)&revision=([1-9]\d*)$/.exec(query);
  if (match && secretID(match[1]) && Number.isSafeInteger(Number(match[2]))) return { id: match[1], revision: Number(match[2]) };
}

function setupInput() {
  if (!host?.settings()?.features?.setupSettings) return false;
  return !!body?.hasAttribute("data-name-edit") || !!body?.querySelector<HTMLInputElement>('[data-testid="repository-url"]')?.value;
}

function pendingChoice() {
  return !!(current === "voiceinput" && (voiceSave || body?.querySelector(".voice-input-issue")) ||
    current === "voice" && (readingSave || body?.querySelector('[data-testid="voice-choice-check"]')) ||
    current === "general" && body?.querySelector("[data-routine-hold]") ||
    (current === "websearch" || current === "shopping") && body?.querySelector("[data-browser-hold]"));
}

function unfinishedSettings() {
  return pendingChoice() || setupInput() || passwordPage?.busy() || connectorPage?.pending() || permissionPage?.pending() ||
    dataPage?.pending() || !!body?.querySelector(".device-revoke[aria-busy=true]");
}

export function reflowSettings() {
  if (dialog?.open && !unfinishedSettings()) openSettings(host, current);
}

function focusSetup() {
  if (!setupFocus || !dialog?.open || !body || !host.currentDevice()) return;
  const entry = body.querySelector<HTMLElement>(`[data-testid="${setupFocus}"]`);
  if (!entry) return;
  setupFocus = undefined;
  if (entry.tagName === "LABEL") entry.tabIndex = -1;
  entry.focus();
}

export function openSettings(context: SettingsHost, tab: SettingsTab | null, review?: string) {
  storeRequest = undefined;
  let request: string | undefined;
  if (review !== undefined || pendingConnector?.setup || pendingAdvanced && context.settings()?.features?.connectorSettings) {
    const settings = context.settings();
    const verifying = settings && pendingSettingsVerification(settings);
    if (unfinishedSettings() || document.querySelector("dialog[open]:not(.settings-dialog)") || dialog?.open && verifying && (current !== tab || !tab)) {
      pendingConnector = undefined;
      pendingAdvanced = false;
      history.replaceState(null, "", current ? "#/settings/" + current : "#/settings");
      return;
    }
    if (review !== undefined) {
      history.replaceState(null, "", tab ? "#/settings/" + tab : "#/settings");
      if (settings && privateConnection() && !verifying) {
        if (tab === "secrets" && settings.features?.storeSettings) storeRequest = storeDestination(review);
        if (!tab ? settings.features?.signOutReview : tab === "data" ? settings.features?.dataSettings : tab === "security" || tab === "permissions" ?
            settings.features?.accessPanels : settings.features?.setupSettings) request = review;
      }
    }
  }
  stopVoicePreview();
  voiceList = false;
  disposePermissionPage();
  permissionAdvanced = tab === "permissions" && request === "review=advanced";
  requestedGroup = tab === "permissions" && request ? permissionGroup(request) : undefined;
  disposeConnectorPage();
  serviceAdvanced = false;
  disposeDataPage();
  disposePasswordPage();
  passwordAdvanced = false;
  host = context;
  current = tab ?? (wide.matches ? "general" : null);
  permissionView = { level: "root" };
  serviceView = null;
  const peer = tab === "security" && request?.startsWith("review=device&id=") ? request.slice("review=device&id=".length) : null;
  deviceView = peer === "local-host" || secretID(peer) ? peer : null;
  locatePairing = tab === "security" && request === "review=pair";
  dataRequest = tab === "data" ? request : undefined;
  setupFocus = tab === "about" && request === "review=storage" ? "about-storage-copy" :
    tab === "about" && request === "review=new" ? "whats-new-row" :
    tab === "profile" && request === "review=import" ? "import-conversation" :
    tab === "profile" && request === "review=skills" ? "skill-upload" :
    tab === "connections" && request === "review=pair" ? "connection-pair" :
    tab === "connections" && request === "review=outside" ? "outside-configure" :
    tab === "repositories" && request === "review=add" ? "repository-url" : undefined;
  usageFrom = null;
  void loadSummaries();
  if (!dialog) {
    const own: HTMLDialogElement = h("dialog", { className: "settings-dialog", "aria-label": t("settings"), "data-testid": "settings", "data-kit": "sheet" });
    dialog = own;
    // Only the Settings that's open closes; one already on its way out (decision 0056) doesn't close it again.
    const close = () => { if (dialog === own) host.close(); };
    own.addEventListener("cancel", event => { event.preventDefault(); close(); });
    closeOnBackdrop(own, close);
    // Decision 0056: on a phone, Settings is a sheet that a drag down on its grip or header closes.
    dragToClose(own, ".app-sheet-grip, .settings-nav-head, .settings-head", close);
    document.body.append(own);
  }
  render();
  if (!dialog.open) dialog.showModal();
  placeToasts();
  // Rich pages: Settings opens with focus on the dialog (no ring on load); Tab moves into the page list from there.
  [richSettings() ? null : dialog.querySelector<HTMLElement>(current ? `[data-testid="settings-tab-${current}"]` : ".settings-tab"),
    richSettings() ? null : dialog.querySelector<HTMLElement>('[data-testid="settings-back"]'), dialog].find(element => element?.getClientRects().length)?.focus({ preventScroll: true });
  focusSetup();
  if (!tab && request === "review=logout" && host.currentDevice()) dialog.querySelector<HTMLButtonElement>(".review-signout button")?.focus();
}

export function closeSettings(animate = true) {
  stopVoicePreview();
  voiceList = false;
  requestedProvider = requestedConnection = pendingConnector = undefined;
  disposePermissionPage();
  permissionAdvanced = false;
  disposeConnectorPage();
  serviceAdvanced = false;
  disposeDataPage();
  disposePasswordPage();
  passwordAdvanced = false;
  generation++;
  const closing = dialog;
  dialog = undefined;
  body = undefined;
  current = null;
  shownDepth = undefined;
  // Decision 0056: on a phone the Settings sheet slides away. It stops being modal at once, so the page is usable and focus returns straight away, while CSS keeps it
  // drawn (data-closing) until it has gone.
  if (animate && closing?.open && appShellOn() && !wide.matches && closing.classList.contains("muse-settings")) {
    closing.setAttribute("data-closing", "");
    closing.inert = true;
    closing.close();
    placeToasts();
    slideAway(closing, () => closing.remove());
    return;
  }
  closing?.close();
  placeToasts();
  closing?.remove();
}

export function refreshSettings(tab?: SettingsTab) {
  const entry = dialog?.querySelector<HTMLAnchorElement>('[data-testid="settings-link-schedules"]');
  if (entry && host) {
    const personal = host.automationsAvailable?.() === true;
    entry.href = personal ? "#/activity" : "#/schedules";
    entry.querySelector("span")!.textContent = t(personal ? "personalActivity" : "schedules");
  }
  if (!dialog?.open || !current || (tab && tab !== current) || dialog.querySelector(".menu") || setupInput() || pendingChoice()) return;
  if (museSettings() && current === "services" && body?.getAttribute("aria-busy") === "true") return;
  if (current === "security" && body?.querySelector(".device-revoke[aria-busy=true]")) return;
  if (current === "secrets" && passwordPage && passwordPage.target === body) { passwordPage.refresh(); return; }
  if (current === "data" && dataPage && dataPage.target === body) { dataPage.refresh(); return; }
  if (current === "services" && connectorPage && connectorPage.target === body) { connectorPage.refresh(); return; }
  if (current === "permissions" && permissionPage && permissionPage.target === body) { permissionPage.refresh(); return; }
  renderBody();
}

function signOutControl() {
  const settings = host.settings(), shell = nativeShell();
  const reviewed = settings?.features?.signOutReview && privateConnection() && (!shell?.previewWorkspace || !!shell.signOutReady);
  const device = host.currentDevice();
  const scope = device && settings && settings.contentEpoch !== undefined
    ? { device, connection: settings.profile.id, epoch: settings.contentEpoch } : undefined;
  const current = settingsScope("signOutReview");
  const status = h("p", { role: "status", className: "signout-status", hidden: true });
  const notice = (id: string, text: string) => {
    status.hidden = false;
    status.dataset.testid = id;
    status.textContent = text;
    status.scrollIntoView({ block: "nearest" });
  };
  const checking = () => !!signOutCheck && !!current?.(signOutCheck);
  const entry = h("button", { type: "button", className: "settings-tab muse-settings-logout", "data-testid": "muse-settings-logout",
    onclick: async () => {
      if (!reviewed) {
        if (await ask({ title: t("signOutTitle"), message: t("signOutBody"), confirm: t("signOut"), destructive: true }) === "confirm")
          await host.signOut().catch(failed);
        return;
      }
      if (entry.disabled) return;
      const idle = () => dialog?.open && dialog.contains(entry) && !voiceSave && !readingSave && !unfinishedSettings() &&
        !body?.querySelector('[aria-busy="true"]');
      const clear = async () => !!scope && current?.(scope) && idle() && await host.clearForSignOut() && idle() && current(scope);
      entry.disabled = true;
      status.hidden = true;
      try {
        if (!scope || !current?.(scope)) { notice("signout-held", t("signOutHeld")); return; }
        const checkOnly = checking();
        if (!checkOnly) {
          if (!await clear()) { notice("signout-held", t("signOutHeld")); return; }
          const approved = await ask({ title: t("signOutReviewTitle", { host: settings.host.id }),
            message: t(device === "local-host" ? "signOutLocal" : "signOutPaired"), confirm: t("museLogOut"), destructive: true });
          if (approved !== "confirm") return;
          if (!await clear()) { notice("signout-held", t("signOutHeld")); return; }
        }
        signOutCheck = scope;
        if (await host.checkedSignOut(scope, checkOnly)) return;
        clearSignOutCheck();
        entry.dataset.testid = "muse-settings-logout";
        entry.querySelector("span")!.textContent = t("museLogOut");
        notice("signout-still-paired", t("signOutPairedStill"));
      } catch {
        if (!entry.isConnected) return;
        if (!checking()) { notice("signout-held", t("signOutHeld")); return; }
        entry.dataset.testid = "signout-check";
        entry.querySelector("span")!.textContent = t("feedCheckRun");
        notice("signout-unknown", t("signOutUnknown"));
      } finally { entry.disabled = false; }
    } }, icon("logout", 18), h("span", {}, t("museLogOut")));
  if (reviewed && checking()) {
    entry.dataset.testid = "signout-check";
    entry.querySelector("span")!.textContent = t("feedCheckRun");
    notice("signout-unknown", t("signOutUnknown"));
  }
  return reviewed ? h("div", { className: "review-signout" }, status, entry) : entry;
}

function render() {
  if (!dialog) return;
  dialog.setAttribute("aria-label", t("settings"));
  dialog.dataset.view = current ? "tab" : "list";
  const depth = !current ? 0 : advanced(current) || subPageParents[current] ? 2 : 1;
  dialog.dataset.move = shownDepth === undefined || depth === shownDepth ? "" : depth > shownDepth ? "push" : "pop";
  shownDepth = depth;
  const muse = museSettings();
  dialog.classList.toggle("muse-settings", muse);
  dialog.toggleAttribute("data-access-panels", (current === "security" || current === "permissions" || current === "browser") &&
    !!host.settings()?.features?.accessPanels && privateConnection());
  dialog.toggleAttribute("data-setup", !!current && ["about", "models", "profile", "repositories", "connections"].includes(current) &&
    !!host.settings()?.features?.setupSettings && privateConnection());
  dialog.toggleAttribute("data-sub", muse && advanced(current));
  const nav = h("nav", { className: "settings-nav", "aria-label": t("settings") },
    h("div", { className: "settings-nav-head" },
      !muse ? h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": "settings-close", onclick: () => host.close() }, icon("close")) : null,
      h("h2", {}, t("settings")), h("span", { className: "phone-spacer" }),
      muse ? h("button", { type: "button", className: "icon-button phone-only", "aria-label": t("close"), "data-testid": "muse-settings-list-close",
        onclick: () => host.close() }, icon("close")) : null),
    h("div", { className: "settings-tabs" }, ...(muse ? museTabs() : primaryTabs).map(tabButton)),
    // Decision 0082: This iPhone has no sign-in to leave (Data controls deletes everything instead).
    muse && host.settings()?.features?.phone ? null : muse ? signOutControl() : h("div", { className: "settings-tabs settings-links" }, ...capabilityTabs.map(tabButton),
      h("a", { href: host.automationsAvailable?.() ? "#/activity" : "#/schedules", className: "settings-tab settings-link", "data-testid": "settings-link-schedules" },
        icon("clock", 18), h("span", {}, t(host.automationsAvailable?.() ? "personalActivity" : "schedules")), h("span", { className: "chevron" }, icon("chevron", 16)))));
  body = h("div", { className: "settings-body", "data-testid": "settings-body" });
  const main = h("section", { className: "settings-main", "aria-labelledby": "settings-title" },
    h("header", { className: "settings-head" },
      h("button", { type: "button", className: "icon-button settings-head-back", "aria-label": t("back"), title: t("back"), "data-testid": "settings-back", onclick: goBack }, icon("back")),
      h("h2", { id: "settings-title" }, current ? tabLabel(current) : t("settings")),
      h("button", { type: "button", className: `icon-button${muse ? " muse-settings-close" : " phone-only"}`, "aria-label": t("close"), title: t("close"),
        ...(muse ? { "data-testid": "settings-close" } : {}), onclick: () => host.close() }, icon("close"))),
    body);
  const toasts = dialog.querySelector(":scope > .toasts");
  // Decision 0056: the phone sheet's grip, which a finger can drag down.
  const grip = muse && appShellOn() && !wide.matches ? h("div", { className: "app-sheet-grip", "aria-hidden": "true", "data-testid": "settings-grip" }) : null;
  dialog.replaceChildren(...(grip ? [grip] : []), nav, main, ...(toasts ? [toasts] : []));
  placeToasts();
  renderBody();
}

// Sub-pages that belong to a page other than General (rich pages).
const subPageParents: Partial<Record<SettingsTab, SettingsTab>> = { websearch: "browser", shopping: "browser", voiceinput: "voice" };
/** Decision 0090: the Usage page is a view of Models; the tab it was opened from (Models or General) is where Back returns to. */
let usageFrom: SettingsTab | null = null;
async function usageView(target: HTMLElement, settings: Settings, live: () => boolean) {
  heading(t("usageTitle"), true);
  const nodes = await usagePage({ settings, live, rerender: () => void renderBody() });
  if (nodes && live()) swap(target, ...nodes);
}
function tabButton(id: SettingsTab) {
  const parent = current && richSettings() ? subPageParents[current] : undefined;
  const selected = id === current || id === parent || museSettings() && id === "general" && advanced(current) && !parent;
  return h("button", { type: "button", className: "settings-tab", "aria-current": selected ? "page" : null, "aria-selected": polished() ? null : String(selected), "data-testid": `settings-tab-${id}`,
    onclick: () => { permissionAdvanced = false; permissionView = { level: "root" }; serviceView = null; deviceView = null; voiceList = false; usageFrom = null; host.show(id); } }, icon(museSettings() ? museIcons[id] ?? tabs[id].icon : tabs[id].icon, 18), h("span", {}, tabLabel(id)),
    h("span", { className: "settings-tab-value", "data-tab-value": id }, summaries[id] ?? ""), h("span", { className: "chevron" }, icon("chevron", 16)));
}

function renderBody() {
  const settings = host.settings();
  if (!body || !current || !settings) return;
  stopVoicePreview();
  disposePasswordPage();
  disposeDataPage();
  disposeConnectorPage();
  disposePermissionPage();
  const token = ++generation, live = () => token === generation;
  const target = body;
  const run = { general: museSettings() ? museGeneral : general, connections, models, profile, security: museSettings() ? museDevices : security, about,
    permissions, services, repositories, secrets, wallet: museExternal, channels: museExternal, data: museData, voice: richSettings() ? museVoice : museExternal, help: museHelp, legal: museLegal,
    browser: richSettings() ? museBrowser : (() => host.show(null)), skills: richSettings() ? museSkills : profile, folders: richSettings() && host.settings()?.features?.folders ? museFolders : profile,
    websearch: richSettings() && host.settings()?.features?.webSearch ? museWebSearch : profile,
    shopping: richSettings() && host.settings()?.features?.shopping ? museShopping : profile,
    voiceinput: richSettings() && host.settings()?.features?.voiceInput ? museVoiceInput : profile }[current];
  return Promise.resolve(run(target, settings, live)).then(() => { if (live()) focusSetup(); }).catch(error => {
    if (!live()) return;
    setupFocus = undefined;
    const message = richDescribe(error, error => museSettings() && error instanceof TypeError && (error.message === "Failed to fetch" || error.message === "Load failed")
      ? t("museReadFailed") : hostText(error instanceof Error ? error.message : String(error)));
    if (museSettings()) swap(target, h("p", { className: "form-error", role: "alert", "data-testid": "muse-settings-error" }, message),
      button(t("museRetry"), "muse-settings-retry", renderBody));
    else swap(target, group(null, row({ title: message })));
  });
}

function swap(target: HTMLElement, ...nodes: (Node | null)[]) {
  const scroll = target.scrollTop, restore = keepFocus(target);
  target.replaceChildren(...nodes.filter(node => node !== null));
  target.scrollTop = scroll;
  restore();
}

function row(options: { title: string | Node; description?: string | Node | null; control?: Node | null; testID?: string; mono?: boolean; muted?: boolean; nested?: boolean }) {
  return h("div", { className: `setting-row${options.nested ? " nested" : ""}`, ...(options.testID ? { "data-testid": options.testID } : {}) },
    h("div", { className: "setting-text" }, h("div", { className: `setting-title${options.muted ? " muted" : ""}` }, options.title),
      options.description ? h("div", { className: `setting-description${options.mono ? " mono" : ""}` }, options.description) : null),
    options.control ? h("div", { className: "setting-control" }, options.control) : null);
}

function group(title: string | null, ...children: (Node | null)[]) {
  const nodes: Node[] = [];
  let card: HTMLElement | undefined;
  for (const child of children) {
    if (!child) continue;
    if (child instanceof HTMLElement && (child.classList.contains("setting-row") || child.classList.contains("row"))) {
      if (!card) nodes.push(card = h("div", { className: "settings-card" }));
      card.append(child);
    } else {
      card = undefined;
      nodes.push(child);
    }
  }
  return h("div", { className: "settings-group" }, title ? h("h3", { className: "settings-group-title" }, title) : null, ...nodes);
}

function linkRow(title: string, description: string, href: string, testID: string) {
  return h("a", { href, className: "setting-row link-row", "data-testid": testID },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, title), h("div", { className: "setting-description" }, description)), icon("chevron", 16));
}

function choice(options: [string, string][], value: string, label: string, testID: string, onchange: (value: string) => void) {
  const select = h("select", { "aria-label": label, "data-testid": testID }, ...options.map(([id, text]) => h("option", { value: id }, text)));
  select.value = value;
  const text = h("span", {}, options.find(([id]) => id === value)?.[1] ?? "");
  select.addEventListener("change", () => { text.textContent = options.find(([id]) => id === select.value)?.[1] ?? ""; onchange(select.value); });
  return h("label", { className: "setting-choice" }, text, icon("expand", 16), select);
}

const button = (label: string, testID: string, onclick: () => void, kind = "secondary") =>
  h("button", { type: "button", className: `button ${kind} small`, "data-testid": testID, onclick }, label);

function more(label: string, testID: string, items: () => MenuItem[]) {
  const trigger = h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${label}`, title: t("moreOptions"), "data-testid": testID }, icon("more", 18));
  trigger.addEventListener("click", () => menu(trigger, items()));
  return trigger;
}

const tag = (text: string, subtle = false) => h("span", { className: `tag${subtle ? " subtle" : ""}` }, text);

async function saved(work: Promise<unknown>, defaultChanged = false, live?: () => boolean) {
  const target = live && museSettings() ? body : undefined;
  const opener = target?.contains(document.activeElement) ? document.activeElement : null;
  const progress = target ? h("p", { className: "dialog-progress small", role: "status", "data-testid": "models-progress" }, t("dialogSubmitting")) : null;
  if (target) { target.inert = true; target.setAttribute("aria-busy", "true"); if (progress) dialog?.querySelector(".settings-head h2")?.after(progress); }
  try {
    let value = await work as Settings;
    if (live && !live()) return false;
    if (live && museSettings()) value = await api<Settings>("/api/settings");
    if (live && !live()) return false;
    host.apply(value, defaultChanged);
    if (live && museSettings()) await renderBody(); else renderBody();
    return true;
  }
  catch (error) { if (!live || live()) throw error; return false; }
  finally {
    if (target) {
      target.inert = false; target.removeAttribute("aria-busy"); progress?.remove();
      if (live?.() && opener && (document.activeElement === document.body || document.activeElement === dialog)) returnFocus(opener);
    }
  }
}

function general(target: HTMLElement) {
  const theme = (stored("ox.theme") as Theme | null) ?? "system";
  swap(target, h("p", { className: "settings-intro" }, t("generalSettingsScope")), group(null,
    row({ title: t("appearance"), control: choice([["system", t("themeSystem")], ["light", t("themeLight")], ["dark", t("themeDark")]], theme, t("appearance"), "setting-theme",
      value => applyTheme(value as Theme, true)) }),
    drill(t("notifications"), "", () => openNotifications(), "notifications-row"),
    row({ title: t("language"), control: choice([["auto", t("languageAuto")], ["en", "English"], ["zh-Hans", "简体中文"]], languagePreference, t("language"), "setting-language",
      value => { store("ox.language", value === "auto" ? null : value); location.reload(); }) })));
}

function settingsScope(feature: "notificationSettings" | "routineSettings" | "browserSettings" | "connectorSettings" | "storeSettings" | "dataSettings" | "setupSettings" | "signOutReview") {
  const original = host.settings();
  if (!original?.features?.[feature]) return;
  const device = host.currentDevice();
  return (scope: RoutineScope) => {
    const active = host.settings();
    return !!device && device === scope.device && host.currentDevice() === device && active?.features?.[feature] === true &&
      scope.connection === original.profile.id && active.profile.id === scope.connection &&
      scope.epoch === original.contentEpoch && active.contentEpoch === scope.epoch;
  };
}

async function museGeneral(target: HTMLElement, settings: Settings, live: () => boolean) {
  const phone = settings.features?.phone === true;
  const preview = !target.childElementCount && (settings.proactiveMessages || settings.features?.runLimits) ? pagePreview("settings", t("previewLoading")) : undefined;
  if (preview) target.append(preview.element);
  // Decisions 0094 and 0097: the Daily note and the finished-task switch (the routines are asked for only with their gate on, so with it off this runs as it did).
  const routineScope = settings.proactiveMessages && privateConnection() ? settingsScope("routineSettings") : undefined;
  const proactive = settings.proactiveMessages ? await routinesNow(routineScope) : null;
  const routines = proactive?.routines ?? null;
  // Decision 0100: the hour after which a request pauses and asks (read only with the gate on).
  const longRun = settings.features?.runLimits ? await api<{ minutes: number }>("/api/run-limit").then(value => value, () => null) : null;
  if (preview) await preview.finish();
  if (!live()) return;
  const theme = (stored("ox.theme") as Theme | null) ?? "system";
  const mode = h("div", { className: "muse-mode-picker", role: "group", "aria-label": t("appearance") },
    ...modes.map(value => h("button", { type: "button", "data-testid": `muse-theme-${value}`,
      title: t(value === "light" ? "themeLight" : value === "dark" ? "themeDark" : "themeSystem"),
      "aria-label": t(value === "light" ? "themeLight" : value === "dark" ? "themeDark" : "themeSystem"), "aria-pressed": String(theme === value),
      onclick: () => { applyTheme(value, true); renderBody(); } }, icon(value === "light" ? "sun" : value === "dark" ? "moon" : "monitor", 18))));
  const color = stored("ox.muse-accent") ?? "auto";
  const colors = h("div", { className: "muse-accent-picker", role: "group", "aria-label": t("museThemeColor") }, ...accents.map(accent => h("button", {
    type: "button", style: `--swatch:${accent.color}`, "aria-label": accent.label(), title: accent.label(), "aria-pressed": String(accent.id === color),
    "data-testid": `muse-accent-${accent.id}`, onclick: () => { store("ox.muse-accent", accent.id); applyMuseAccent(true); renderBody(); },
  }, accent.id === "auto" ? h("img", { src: "/icon.svg", alt: "", width: 18, height: 18 }) : null,
  accent.id === "auto" && accent.id === color ? h("span", { className: "muse-accent-check", "aria-hidden": "true" }, icon("check", 8)) : null)));
  swap(target,
    !phone && nativeShell()?.previewWorkspace ? group(null, drill(t(nativeShell()?.platform === "macos" && nativeShell()?.nativeMain ? "openNativeWorkspace" : "nativePreview"),
      "", () => nativeShell()?.previewWorkspace?.(), "open-native-workspace")) : null,
    group(null, row({ title: t("language"), control: choice([["auto", t("languageAuto")], ["en", "English"], ["zh-Hans", "简体中文"]],
      languagePreference, t("language"), "setting-language", value => {
        if (polished() && !phone && settings.features?.nativeApps && settings.features.permissions &&
            nativeShell()?.workspaceLanguage === true && host.changeLanguage) {
          if (!host.changeLanguage(value)) { renderBody(); toast(t("languageNotChanged"), "error"); }
        } else { store("ox.language", value === "auto" ? null : value); location.reload(); }
      }) })),
    group(t("appearance"), row({ title: t("museMode"), control: mode }), row({ title: t("museThemeColor"), control: colors })),
    shownTabs(live),
    typeof settings.showActivity === "boolean" ? activityShown(settings.showActivity, live) : null,
    settings.features?.personalInitiative && typeof settings.quietDiscovery === "boolean" ? automaticHelp(settings.quietDiscovery, live)
    : typeof settings.quietDiscovery === "boolean" ? group(null, row({ title: t("quietDiscovery"), description: t("quietDiscoveryScope"),
      control: button(t(settings.quietDiscovery ? "quietPause" : "quietEnable"), "setting-quiet-discovery", () => void saved_(
        api("/api/settings/quiet-discovery", { method: "PUT", json: { enabled: !settings.quietDiscovery } }), live)) })) : null,
    // Decision 0082: on This iPhone, browser notifications and repositories need a computer.
    richSettings() && !phone ? group(null, drill(t("notificationsThisDevice"), "", () => openNotifications(settingsScope("notificationSettings")), "notifications-row")) : null,
    routineScope && !routines ? group(null, row({ title: t("routinesUnavailable"), control: button(t("museRetry"), "routine-retry", renderBody) })) : null,
    ...(routines ?? []).map(routine => routineGroup(routine, { live, rerender: renderBody }, routineScope)),
    proactive?.finishedLine ? finishedTasks(proactive.finishedLine, { live, rerender: renderBody }) : null,
    longRun ? longRuns(longRun.minutes, live) : null,
    group(t("museAdvanced"), drill(t("models"), phone ? phoneModelLabel(settings) : settings.modelConnections
      ? modelLabel(settings, settings.defaultModel ?? settings.unavailableDefault ?? null, t("modelChoose")) : settings.defaultModel?.modelId ?? "", () => host.show("models"), "muse-advanced-models"),
      settings.modelUsage ? drill(t("usageTitle"), "", () => { host.show("models"); usageFrom = "general"; usageOpened(); void renderBody(); }, "muse-advanced-usage") : null,
      drill(t(phone ? "whereRunsTitle" : "hostConnections"), "", () => host.show("connections"), "muse-advanced-host"),
      drill(t("settingsProfile"), "", () => host.show("profile"), "muse-advanced-profile"),
      phone ? null : drill(t("repositories"), "", () => host.show("repositories"), "muse-advanced-repositories"),
      drill(t("settingsAbout"), "", () => host.show("about"), "muse-advanced-about")),
    h("p", { className: "settings-intro" }, t(phone ? "generalSettingsScopePhone" : "generalSettingsScope")));
}

/** Decision 0314: Feed, Ideas and Goals in the left navigation; one that was taken out is put back here. */
function shownTabs(live: () => boolean) {
  const tabs = host.navigation?.();
  if (!tabs?.pages().length) return null;
  const names: Record<string, StringKey> = { feed: "museFeed", ideas: "museIdeas", goals: "museGoals" };
  const result = group(t("appTabsShown"), ...tabs.pages().map(({ id, shown }) => {
    const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: shown, "aria-label": t(names[id]!), "data-testid": `tab-shown-${id}`, onchange: () => {
      toggle.disabled = true;
      void tabs.show(id, toggle.checked).catch(error => { if (live()) { failed(error); toggle.checked = !toggle.checked; } }).finally(() => { if (live()) toggle.disabled = false; });
    } }) as HTMLInputElement;
    return row({ title: t(names[id]!), control: toggle });
  }), h("p", { className: "settings-footnote" }, t("appTabsShownNote")));
  result.dataset.testid = "settings-tabs";
  return result;
}

/** Decision 0304: whether a chat lists the steps the agent took; kept on the Host, so that every device agrees. */
function activityShown(enabled: boolean, live: () => boolean) {
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: enabled, "aria-label": t("showActivity"), "data-testid": "show-activity-switch", onchange: async () => {
    toggle.disabled = true;
    const saved = await saved_(api("/api/settings/show-activity", { method: "PUT", json: { enabled: toggle.checked } }), live);
    if (!saved && live()) { toggle.checked = enabled; toggle.disabled = false; }
  } }) as HTMLInputElement;
  return group(null, row({ title: t("showActivity"), description: t("showActivityBody"), control: toggle }));
}

function automaticHelp(enabled: boolean, live: () => boolean) {
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: enabled,
    "aria-label": t("automaticHelp"), "data-testid": "automatic-help-switch", onchange: async () => {
      toggle.disabled = true;
      const saved = await saved_(api("/api/settings/quiet-discovery", { method: "PUT", json: { enabled: toggle.checked } }), live);
      if (!saved && live()) { toggle.checked = enabled; toggle.disabled = false; }
    } }) as HTMLInputElement;
  return group(null, row({ title: t("automaticHelp"), description: t(enabled ? "automaticHelpOn" : "automaticHelpOff"), control: toggle }));
}

/** Decision 0100: Settings › General › Long runs: the hour after which a task the person started pauses at its next step and asks whether to keep going. */
function longRuns(minutes: number, live: () => boolean) {
  const options: [string, string][] = [["30", t("longRuns30")], ["60", t("longRuns60")], ["120", t("longRuns120")], ["240", t("longRuns240")], ["480", t("longRuns480")]];
  const control = choice(options, String(minutes), t("longRunsTitle"), "long-runs-select", value => {
    // A choice the Host does not take is not left on the screen: the group is drawn again from what it has.
    void saved(api("/api/run-limit", { method: "PUT", json: { minutes: Number(value) } }), false, live).catch(error => { if (live()) { failed(error); void renderBody(); } });
  });
  const result = group(t("longRuns"), row({ title: t("longRunsTitle"), control }), h("p", { className: "settings-footnote", "data-testid": "long-runs-where" }, t("longRunsWhere")));
  result.dataset.testid = "long-runs";
  return result;
}

async function museDevices(target: HTMLElement, settings: Settings, live: () => boolean) {
  const panels = settings.features?.accessPanels && privateConnection();
  if (panels && deviceView) heading(t("museDevice"), true);
  const listed = await api<{ devices: Device[]; current: string }>("/api/devices", { live: !!panels });
  if (!live()) return;
  const me = listed.current;
  let devices = listed.devices.map(named);
  if (panels) {
    if (me !== host.currentDevice() || !devices.some(item => item.id === me) || new Set(devices.map(item => item.id)).size !== devices.length)
      throw new Error(t("museReadFailed"));
    const names = new Map<string, number>();
    for (const item of devices) names.set(item.name, (names.get(item.name) ?? 0) + 1);
    devices = devices.map(item => item.kind !== "local" && (names.get(item.name) ?? 0) > 1
      ? { ...item, name: `${item.name} · ${item.id.slice(-6)}` } : item);
  }
  if (deviceView) {
    const device = devices.find(item => item.id === deviceView);
    if (!device && panels) {
      swap(target, h("p", { role: "status", "data-testid": "device-missing" }, t("consoleGone")),
        button(t("museRetry"), "device-list-reload", () => { deviceView = null; renderBody(); }));
      return;
    }
    if (!device) throw new Error(t("consoleGone"));
    const revoke = button(t(richSettings() ? "revokeAccess" : "revoke"), "device-revoke", async () => {
      if (revoke.disabled || !live()) return;
      if (await ask({ title: t("revokeTitle", { name: device.name }), message: t("revokeBody"), confirm: t("revoke"), destructive: true }) !== "confirm" || !live()) return;
      revoke.disabled = true;
      revoke.setAttribute("aria-busy", "true");
      try {
        await api(`/api/devices/${device.id}`, { method: "DELETE" });
        if (!live()) return;
        deviceView = null; renderBody();
      } catch (error) {
        if (live()) { failed(error); renderBody(); }
      } finally {
        revoke.disabled = false;
        revoke.removeAttribute("aria-busy");
      }
    });
    if (richSettings()) revoke.classList.replace("secondary", "danger");
    if (panels) revoke.classList.add("device-revoke");
    if (!panels || device.kind === "local") heading(device.name, true);
    // Settings design (rich pages): the Host's own computer is its page: status, the Host console (on this Mac) and Host and connections.
    if (richSettings() && device.kind === "local") {
      swap(target, group(null,
        row({ title: t("deviceHostStatus"), testID: "device-host-status", control: h("span", { className: "setting-value" }, t("deviceHostRunning")) }),
        hostConsoleRow("device", t("hostConsoleShort"), t("connOpen")),
        drill(t("hostConnections"), "", () => { deviceView = null; host.show("connections"); }, "device-host-connections")),
        h("p", { className: "settings-footnote" }, t("deviceHostNote")));
      return;
    }
    const details = group(null, row({ title: t("museDevice"), control: h("span", { className: "setting-value" }, device.name) }),
      row({ title: t("museLastSeen"), control: h("span", { className: "setting-value" }, device.kind === "local" ? t("deviceHostRunning") : device.lastSeenAt ? relativeTime(Date.parse(device.lastSeenAt)) : t("never")) }),
      row({ title: "OS", control: h("span", { className: "setting-value" }, t("museOSNotReported")), testID: "muse-device-os" }));
    details.classList.add("muse-device-details");
    swap(target, details,
    device.id === me || device.kind === "local" ? null : group(null, row(richSettings() ? { title: t("revokeAccess"), description: t("revokeBody"), control: revoke } : { title: t("revoke"), control: revoke })));
    return;
  }
  const trial = settings.features?.deviceContinuity;
  const here = trial && nativeShell() ? t(nativeShell()?.platform === "ios" ? "whereThisIPhoneName" : "thisMachine") : t("thisDevice");
  const [info] = trial && copyOn() ? await Promise.all([copyInfo(), editsReady()]) : [null];
  if (!live()) return;
  heading(t("devices"), false);
  const pair = drill(t("pairDevice"), "", () => void pairFromSettings().catch(failed), "pair-device");
  const card = (title: string, items: Device[], id?: string) => {
    const content = group(title, ...items.map(device => {
      const value = !panels && device.id === me ? here :
        device.kind === "local" ? t("deviceHostRunning") : device.lastSeenAt ? relativeTime(Date.parse(device.lastSeenAt)) : t("never");
      const entry = drill(device.name, panels ? "" : value, () => { deviceView = device.id; renderBody(); }, `muse-device-${device.id}`);
      entry.classList.add("muse-device-row");
      if (panels) entry.querySelector(".setting-text")!.append(h("small", { className: "setting-description" }, value));
      entry.prepend(h("span", { className: "muse-device-icon", "aria-hidden": "true" }, icon("devices", 16)));
      return entry;
    }));
    if (id) content.dataset.testid = id;
    return content;
  };
  const others = devices.filter(device => device.id !== me);
  swap(target, trial ? group(null, row({ title: here, testID: "device-copy-readiness",
    description: t("deviceCopyStatus", { saved: info ? relativeTime(info.at) : t("dataCopyNone"), count: editsPending() }) })) : null,
  panels ? card(t("accessThisDevice"), devices.filter(device => device.id === me), "current-device") : null,
  panels ? others.length ? card(t("musePhonesComputers"), others, "other-devices") : null : card(t("musePhonesComputers"), devices),
  // Notifications are per device, but people look for them in General (rich pages); Devices keeps pairing.
  group(null, richSettings() ? null : drill(t("notifications"), "", () => openNotifications(), "notifications-row"), pair),
  h("p", { className: "settings-intro" }, t("deviceAccessScope")));
  if (panels && locatePairing) {
    locatePairing = false;
    pair.focus();
  }
}

type Voice = { id: string; language: string; description: string; default: boolean };
type VoiceCatalog = { voices: Voice[]; selected: string | null; review?: VoiceReview };
let voiceList = false, readingSave: Promise<void> | undefined;
const voiceName = (id: string) => id.split(/[_.-]+/).filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join(" ") || id;
const languageName = (code: string) => { try { return new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code; } catch { return code; } };

/** Rich pages: Muse's Voice and avatar, using the Host's real speech voices; Preview and the choice are separate actions. */
const voiceEngineName = (id: string) => t(id === "auto" ? "searchAuto" : id === "gemini" ? "voiceInputGemini" : id === "openai" ? "voiceInputOpenAI" : id === "media" ? "voiceInputMedia" : "voiceInputBrowser");
type VoiceInput = { engine: string; engines: { id: string; ready: boolean }[] };
let voiceSave: Promise<void> | undefined;

function checkedVoiceInput(view: VoiceInput) {
  const choices = new Set(["auto"]);
  if (!Array.isArray(view?.engines)) return false;
  for (const option of view.engines) {
    if (!["browser", "media", "gemini", "openai"].includes(option?.id) || typeof option.ready !== "boolean" || choices.has(option.id)) return false;
    choices.add(option.id);
  }
  return choices.has(view.engine);
}
// Voice input gate: a row on Voice and avatar opening its own sub-page.
function voiceInputRow() {
  if (!host.settings()?.features?.voiceInput) return null;
  const row = drill(t("voiceInput"), "", () => host.show("voiceinput"), "voice-input-row");
  const show = (label: string) => row.insertBefore(h("span", { className: "setting-value", "data-testid": "voice-input-engine" }, label), row.lastChild);
  void api<VoiceInput>("/api/voice-input").then(view => show(polished() && !checkedVoiceInput(view) ? t("voiceUnavailable") : voiceEngineName(view.engine)),
    () => { if (polished()) show(t("voiceUnavailable")); });
  return group(null, row);
}

async function museVoiceInput(target: HTMLElement, settings: Settings, live: () => boolean) {
  heading(t("voiceInput"), true);
  const local = settings.features?.localSpeech === true;
  const checked = polished();
  const progress = () => h("p", { className: "settings-footnote", role: "status" }, t("mrSaving"));
  if (checked && voiceSave) {
    swap(target, progress());
    await voiceSave;
    if (!live()) return;
  }
  const [view, automatic, spoken] = await Promise.all([
    api<VoiceInput>("/api/voice-input", { live: checked }),
    local ? automaticSpeech(true).then(plan => plan.message, () => t("speechCheckFailed")) : undefined,
    local ? speechLanguages().catch(() => undefined) : undefined,
  ]);
  if (!live()) return;
  if (checked && !checkedVoiceInput(view)) throw new Error(t("speechCheckFailed"));
  const save = (engine: string) => {
    if (!live() || voiceSave) return;
    if (!checked) {
      void api("/api/voice-input", { method: "PUT", json: { engine } }).then(() => { toast(t("saved")); renderBody(); }, failed);
      return;
    }
    engines.setAttribute("aria-busy", "true");
    engines.after(progress());
    for (const input of engines.querySelectorAll("input")) {
      input.checked = input.value === view.engine;
      input.disabled = true;
    }
    voiceSave = api<VoiceInput>("/api/voice-input", { method: "PUT", json: { engine }, signal: AbortSignal.timeout(12_000) }).then(result => {
      if (!live()) return;
      if (!checkedVoiceInput(result) || result.engine !== engine) throw new Error(t("voiceChoiceUnknown"));
      toast(t("saved"));
      void renderBody();
    }).catch(() => {
      if (!live()) return;
      const check = button(t("feedCheckRun"), "voice-input-check", renderBody);
      const restore = document.activeElement === document.body || target.contains(document.activeElement);
      swap(target, h("div", { className: "voice-input-issue" }, h("p", { role: "alert" }, t("voiceChoiceUnknown")), check));
      if (restore) check.focus({ preventScroll: true });
    }).finally(() => { voiceSave = undefined; });
  };
  const detail = (id: string, ready: boolean) => {
    if (id === "auto") return automatic ?? t(richSettings() ? "voiceInputAutoPlain" : "voiceInputAutoBody");
    if (id === "browser") return t("voiceInputBrowserBody");
    const status = id === "media" ? t(ready ? "voiceInputMediaReady" : "voiceInputMediaMissing") : t(ready ? "searchProviderReady" : "searchProviderMissing", { name: id === "gemini" ? "Gemini" : "OpenAI" });
    return local ? `${t("voiceDictationOnly")} · ${status}` : status;
  };
  const option = (id: string, ready: boolean) => h("label", { className: `permission-row search-choice${ready ? "" : " disabled"}`, "data-testid": `voice-input-${id}` },
    h("input", { type: "radio", name: "voice-input-engine", value: id, checked: view.engine === id, disabled: !ready && view.engine !== id, onchange: () => save(id) }),
    h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, voiceEngineName(id)), h("small", {}, detail(id, ready))));
  const engines = h("div", { className: "permission-card", role: "radiogroup", "aria-label": t("voiceInput") },
    option("auto", true), ...view.engines.map(engine => option(engine.id, engine.ready)));
  // Decision 0301: every language there is here, by name.
  const language = spoken ? group(null, row({ title: t("speechLanguage"), description: t(spoken.follows === "keyboard" ? "speechKeyboard" : "speechSystem"),
    control: choice([["", t("speechAutomatic")], ...spoken.all.map((tag): [string, string] => [tag, speechLanguageName(tag)]).sort((a, b) => a[1].localeCompare(b[1], locale))],
      spoken.choice, t("speechLanguage"), "voice-language", value => void chooseSpeechLanguage(value).then(() => { if (live()) void renderBody(); }, failed)) })) : null;
  swap(target, h("div", { className: "web-search-settings voice-input-settings", "data-testid": "voice-input-settings" },
    h("p", { className: "settings-intro" }, t(local ? "speechIntro" : "voiceInputBody")), language, h("section", { className: "permission-page permission-section skills-section" }, engines)));
}

function currentVoiceReview(review: VoiceReview) {
  const settings = host.settings(), scope = review?.scope;
  return settings?.features?.readingVoices === true && !!scope?.device && scope.device === host.currentDevice() &&
    scope.connection === settings.profile.id && Number.isSafeInteger(scope.epoch) && scope.epoch === settings.contentEpoch &&
    typeof review.revision === "string" && /^[a-f0-9]{64}$/.test(review.revision);
}

async function reviewedVoices() {
  const data = await api<VoiceCatalog>("/api/media/voices?review=1", { live: true, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) });
  const id = (value: string) => typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(value);
  if (!data?.review || !currentVoiceReview(data.review) || data.selected !== null && !id(data.selected) ||
    !Array.isArray(data.voices) || data.voices.length > 200 ||
    !data.voices.every(v => id(v?.id) && typeof v.language === "string" && v.language.length <= 16 &&
      typeof v.description === "string" && v.description.length <= 200 && typeof v.default === "boolean") ||
    new Set(data.voices.map(v => v.id)).size !== data.voices.length) throw new Error(t("voiceListFailed"));
  return data;
}

async function museVoice(target: HTMLElement, settings: Settings, live: () => boolean) {
  const checked = settings.features?.readingVoices === true && privateConnection();
  const title = () => heading(t(voiceList ? "voiceVoice" : "museVoiceAvatar"), voiceList);
  const progress = () => h("p", { className: "settings-footnote", role: "status" }, t("mrSaving"));
  if (readingSave) {
    swap(target, progress());
    await readingSave;
    if (!live()) return;
  }
  const previous = target.querySelector<HTMLInputElement>('[data-testid="voice-search"]')?.value ?? "";
  let data: VoiceCatalog;
  try { data = checked ? await reviewedVoices() : await api<VoiceCatalog>("/api/media/voices"); }
  catch (error) {
    if (!live()) return;
    if (!checked) voiceList = false;
    title();
    // Clear errors: one status row that says what's affected, with Try again in the row (a lost connection says so instead).
    const explained = explain(error), cause = explained.cause === "offline" || explained.cause === "restarting" ? explained : null;
    swap(target, h("div", { className: "voice-settings", "data-testid": "voice-unavailable" }, voiceList ? null : voiceInputRow(),
      group(null, row({ title: cause ? cause.title : t(checked ? "voiceListFailed" : "errSpeechTitle"), description: cause ? cause.body : checked ? null : t("errSpeechBody"), testID: "voice-status",
        control: button(t("museRetry"), "voice-retry", renderBody) }))));
    return;
  }
  if (!live()) return;
  title();
  const review = checked ? data.review : undefined;
  const reader = locale.startsWith("zh") ? "zh" : "en";
  const fallback = data.voices.find(voice => voice.default && voice.language === reader) ?? data.voices.find(voice => voice.default) ?? data.voices[0];
  const chosen = data.selected ? data.voices.find(voice => voice.id === data.selected) : fallback;
  if (review && !data.voices.length) {
    swap(target, h("div", { className: "voice-settings", "data-testid": "voice-empty" }, voiceList ? null : voiceInputRow(),
      group(null, row({ title: t("voiceNone"), control: button(t("museRetry"), "voice-retry", renderBody) }))));
    return;
  }
  if (!voiceList) {
    const value = chosen ? [voiceName(chosen.id), review && !data.selected ? t("voiceDefault") : ""].filter(Boolean).join(" · ") : t("voiceUnavailable");
    swap(target, h("div", { className: "voice-settings", "data-testid": "voice-settings" },
      voiceInputRow(),
      group(null, drill(t(review ? "readAloud" : "voiceVoice"), value, () => { voiceList = true; renderBody(); }, "voice-row")),
      data.voices.length ? null : h("p", { className: "settings-intro" }, t("voiceNone"))));
    return;
  }
  const issue = h("div", { role: "alert", className: "form-error", "data-testid": "voice-sample-error", hidden: true });
  const list = h("div", { className: `voice-list${review ? " reading-voices" : ""}`, "data-testid": "voice-list" });
  const choose = (voice: Voice, review: VoiceReview | undefined) => {
    if (!live() || readingSave || voice.id === data.selected) return;
    stopVoicePreview();
    if (!review) {
      void api("/api/media/voice", { method: "PUT", json: { voice: voice.id } }).then(() => { if (live()) renderBody(); }, failed);
      return;
    }
    if (!currentVoiceReview(review)) { void renderBody(); return; }
    list.setAttribute("aria-busy", "true");
    list.prepend(progress());
    list.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach(item => { item.disabled = true; });
    readingSave = api<{ selected: string }>("/api/media/voices/selection", {
      method: "PUT", json: { voice: voice.id, review }, redirect: "error", signal: AbortSignal.timeout(12_000),
    }).then(async receipt => {
      if (!live()) return;
      if (receipt?.selected !== voice.id || !currentVoiceReview(review)) throw new Error(t("voiceChoiceUnknown"));
      const updated = await reviewedVoices();
      if (!live()) return;
      if (updated.selected !== voice.id || !updated.voices.some(v => v.id === voice.id)) throw new Error(t("voiceChoiceUnknown"));
      show(updated);
    }).catch(() => {
      if (!live()) return;
      const check = button(t("feedCheckRun"), "voice-choice-check", renderBody);
      swap(target, h("div", { className: "voice-input-issue" }, h("p", { role: "alert" }, t("voiceChoiceUnknown")), check));
      check.focus({ preventScroll: true });
    }).finally(() => { readingSave = undefined; });
  };
  const search = h("input", { type: "search", className: "field", name: "voice-search", "data-testid": "voice-search", value: previous,
    placeholder: t("voiceSearch"), "aria-label": t("voiceSearch"), autocomplete: "off" });
  const results = h("div", { role: "radiogroup", "aria-label": t("voiceVoice") });
  const show = (value: VoiceCatalog) => {
    data = value;
    const active = value.selected ? value.voices.find(v => v.id === value.selected) : chosen;
    const proof = checked ? value.review : undefined;
    const rows = value.voices.map(voice => {
      const name = voiceName(voice.id), language = languageName(voice.language), selected = active?.id === voice.id;
      const load = async (signal: AbortSignal) => {
        if (proof) {
          if (!currentVoiceReview(proof)) throw new Error(t("voiceListFailed"));
          const sample = await voiceSample(voice.id, proof, signal);
          if (!currentVoiceReview(proof)) throw new Error(t("voiceListFailed"));
          return sample;
        }
        const response = await fetch("/api/media/speech", { method: "POST", credentials: "same-origin", signal, headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: voiceExample(voice.language), voice: voice.id }) });
        if (!response.ok) throw new Error(t("voicePreviewFailed"));
        return response.blob();
      };
      const play = h("button", { type: "button", className: "icon-button", "data-testid": `voice-preview-${voice.id}` });
      const update = (state: "loading" | "playing" | "idle") => {
        const idle = state === "idle";
        play.disabled = !proof && state === "loading";
        play.dataset.state = state;
        play.title = t(idle ? "voicePreview" : "voiceStop", { name });
        play.setAttribute("aria-label", play.title);
        play.replaceChildren(state === "loading" ? h("span", { className: "spinner small", "aria-hidden": "true" }) :
          icon(!idle ? "stop" : proof ? "play" : "speaker", 18));
      };
      update("idle");
      play.onclick = () => {
        if (!live() || readingSave) return;
        issue.hidden = true;
        previewVoice(play, load, update, () => {
          issue.textContent = t("voicePreviewFailed");
          issue.hidden = false;
        });
      };
      const detail = [voice.description, language, proof && !value.selected && selected ? t("voiceDefault") : ""].filter(Boolean).join(" · ");
      const pick = h("button", { type: "button", className: "voice-choice", role: "radio", "aria-checked": String(selected), "data-testid": `voice-choose-${voice.id}`,
        onclick: () => { if (!selected || proof && !value.selected) choose(voice, proof); } },
        h("span", { className: "voice-choice-text" }, h("span", { className: "setting-title" }, name),
          h("span", { className: "setting-description" }, detail)), selected ? icon("check", 20) : h("span", { className: "permission-check-space" }));
      return { text: [name, voice.description, language].join(" ").toLocaleLowerCase(locale),
        element: h("div", { className: "setting-row voice-row" }, ...(proof ? [play, pick] : [pick, play])) };
    });
    const filter = () => {
      stopVoicePreview();
      issue.hidden = true;
      const query = search.value.trim().toLocaleLowerCase(locale);
      const matches = rows.filter(row => row.text.includes(query));
      results.replaceChildren(matches.length ? group(null, ...matches.map(row => row.element)) :
        h("p", { role: "status", className: "settings-intro", "data-testid": "voice-no-matches" }, t("voiceNoMatches")));
    };
    search.oninput = filter;
    filter();
    list.removeAttribute("aria-busy");
    search.disabled = false;
    list.replaceChildren(...(proof ? [h("label", { className: "connector-search" }, icon("search", 18), search)] : []),
      ...(value.selected && !active ? [h("p", { className: "form-error", role: "alert" }, t("voiceGone"))] : []), issue, results);
    swap(target, list);
  };
  show(data);
}

function museExternal(target: HTMLElement) {
  const label = current ? tabLabel(current) : "";
  heading(label, true);
  swap(target, h("p", { className: "settings-intro", role: "status", "data-testid": "settings-feature-deferred" }, t("museDeferred")),
    group(null, row({ title: label, description: t(current === "wallet" ? "musePaymentsUnavailable" : current === "channels" ? "museChannelsUnavailable" : "museVoiceUnavailable") })),
    current === "voice" ? group(null, drill(t("models"), "", () => host.show("models"), "muse-feature-models")) : null,
    group(null, drill(t("settingsGeneral"), "", () => host.show("general"), "settings-deferred-general")));
}

function museData(target: HTMLElement, settings: Settings, live: () => boolean) {
  if (settings.features?.dataControls === true) {
    const current = privateConnection() ? settingsScope("dataSettings") : undefined;
    dataPage = mountDataControls(target, settings, live, richSettings() ? { title: text => heading(text ?? tabLabel("data"), !!text) } : undefined,
      host.archivedChats?.() ?? undefined, current ? { current, request: dataRequest } : undefined);
    dataRequest = undefined;
    return;
  }
  swap(target, group(null, row({ title: t("museDataOwner"), description: t("museDataOwnerBody") })),
    group(null, row({ title: t("museDataIncomplete"), description: t("museDataIncompleteBody") }),
      drill(t("settingsProfile"), "", () => host.show("profile"), "muse-data-profile")),
    h("p", { className: "settings-intro" }, t("modelProcessingBody")));
}

function externalSetting(title: string, href: string, testID: string) {
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", className: "setting-row link-row", "data-testid": testID },
    h("span", { className: "setting-text" }, title), icon("external", 16));
}
function museHelp(target: HTMLElement) {
  // Decision 0056: the app shell has no rail menu, so Report an issue and Keyboard shortcuts live here.
  const shell = document.documentElement.hasAttribute("data-app-shell");
  const action = (title: string, testID: string, run: () => void) => h("button", { type: "button", className: "setting-row link-row", "data-testid": testID, onclick: run },
    h("span", { className: "setting-text" }, title), icon("chevron", 16));
  swap(target, group(null, externalSetting(t("museHelpCenter"), "https://github.com/ppanwin10/openox-spark#readme", "muse-help-center"),
    shell ? action(t("museReportIssue"), "muse-report", () => void formDialog({ title: t("museReportIssue"), message: t("museSupportUnavailable"), confirm: t("ok"), cancel: false,
      testID: "muse-report-unavailable" })) : null,
    shell && host.shortcuts && matchMedia("(hover: hover) and (pointer: fine)").matches ? action(t("museKeyboardShortcuts"), "muse-shortcuts", () => host.shortcuts!()) : null));
}
function museLegal(target: HTMLElement) {
  swap(target, h("p", { className: "settings-intro" }, t("museAIWarning")),
    group(null, externalSetting(t("museLicense"), "https://github.com/ppanwin10/openox-spark/blob/main/LICENSE", "muse-license")));
}

type Connections = { host: { id: string; name: string }; profile: { name: string };
  local: { url: string; discovery: string } | null; outside: { provider: "tailscale" | "https"; url: string } | null; phone?: PhoneSetup; computer?: DesktopStatus | null;
  agent?: ComputerUseStatus | null };

function httpsOrigin(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error(t("hostHttpsError")); }
  if (url.protocol !== "https:" || url.port === "0" || url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error(t("hostHttpsError"));
  return url.origin;
}

/** Pair a device: a fresh code with its QR code and, with OPENOX_NATIVE_APPS, the phone guide. It opens only if `live` still holds once the code is ready.
 * With the guide, the dialog follows its code (owner, 12-03): once a device uses it, it says which one and offers Pair another device or Done. */
export async function pairingDialog(features: Settings["features"], live: () => boolean, outside = false) {
  if (pairingOpening) return;
  pairingOpening = true;
  const guided = features?.nativeApps === true, page = guided && features?.pairPage === true;
  type Pairing = { id?: string; code: string; expiresAt: string; url: string; appScan: boolean };
  const create = () => api<Pairing>("/api/devices/pairing", { method: "POST", ...(outside ? { json: { route: "outside" } } : {}) });
  let pairing: Pairing;
  let setup: PhoneSetup | undefined;
  try {
    const [created, connections] = await Promise.all([create(), guided ? api<Connections>("/api/settings/connections").catch(() => null) : null]);
    pairing = created; setup = connections?.phone;
  }
  finally { pairingOpening = false; }
  if (!live()) return;
  const waiting = (value: Pairing) => {
    const hostname = new URL(value.url).hostname;
    const reachable = !["localhost", "127.0.0.1", "[::1]"].includes(hostname) && !hostname.endsWith(".localhost");
    const code = h("div", { className: "code", "data-testid": "pairing-code" }, value.code);
    return { code, nodes: [
      reachable ? h("div", { className: "qr", "data-testid": "pairing-qr", "data-link": value.url, "data-qr": pairQR(value.url, page) },
        qrCode(pairQR(value.url, page), t("pairQrLabel"))) : null,
      guided ? phoneGuide(reachable ? value.url : null, setup, page) : reachable ? h("p", { className: "muted small" }, t(value.appScan ? "appPairScan" : "pairScan")) : null,
      code, h("p", { className: "muted small" }, t("pairCodeBody", { time: new Date(value.expiresAt).toLocaleTimeString(region(), { hour: "numeric", minute: "2-digit" }) }))] };
  };
  const dialog = (content: HTMLElement) => formDialog({ title: t("pairDevice"), testID: "pairing-dialog", confirm: t("done"), cancel: false, content,
    startAtTop: features?.computerPage === true });
  if (!guided) {
    const { code, nodes } = waiting(pairing);
    const content = h("div", { className: "pairing-display" }, ...nodes);
    const expires = Date.parse(pairing.expiresAt);
    const expire = () => {
      if (Number.isFinite(expires) && Date.now() < expires) return;
      code.textContent = t("stateExpired");
      content.replaceChildren(code, h("p", { className: "muted small", role: "status" }, t("pairCodeExpired")));
    };
    const timer = setTimeout(expire, Math.max(0, expires - Date.now()) || 0);
    window.addEventListener("focus", expire);
    document.addEventListener("visibilitychange", expire);
    expire();
    try { await dialog(content); }
    finally { clearTimeout(timer); window.removeEventListener("focus", expire); document.removeEventListener("visibilitychange", expire); }
    return;
  }
  const content = h("div", { className: "pairing-display", "data-testid": "pairing-state" });
  let current = pairing, state = "", busy = false, open = true;
  const show = (next: string, ...nodes: (Node | null)[]) => {
    state = next; content.dataset.state = next;
    content.replaceChildren(...nodes.filter((node): node is Node => !!node));
  };
  const fresh = async () => {
    if (busy) return;
    busy = true;
    try { current = await create(); if (open) show("waiting", ...waiting(current).nodes); }
    catch (error) { failed(error); }
    finally { busy = false; }
  };
  const action = (label: string, testID: string) => h("button", { type: "button", className: "button secondary", "data-testid": testID, onclick: () => void fresh() }, label);
  const ended = (next: "expired" | "replaced" | "unknown") => show(next,
    h("p", { className: "pairing-ended", role: "status" }, t(next === "expired" ? "pairExpiredShort" : next === "replaced" ? "pairReplaced" : "pairGone")),
    action(t("pairNewCode"), "pairing-new"));
  const used = (device: { name: string } | null) => show("used",
    h("div", { className: "pairing-done", "data-testid": "pairing-used", role: "status" },
      h("span", { className: "pairing-done-icon", "aria-hidden": "true" }, icon("check", 28)),
      h("h3", {}, device ? t("pairUsedTitle", { name: device.name }) : t("pairUsedUnknown")),
      h("p", { className: "muted small" }, t("pairUsedBody"))),
    action(t("pairAnother"), "pairing-another"));
  const check = async () => {
    if (!open || busy || state !== "waiting") return;
    if (Date.now() >= Date.parse(current.expiresAt)) { ended("expired"); return; }
    const id = current.id;
    if (!id) return;
    try {
      const status = await api<{ state: string; device?: { name: string } | null }>(`/api/devices/pairing/${encodeURIComponent(id)}`);
      if (!open || current.id !== id || state !== "waiting") return;
      if (status.state === "used") used(status.device ?? null);
      else if (status.state === "expired" || status.state === "replaced") ended(status.state);
    } catch (error) {
      // The Host restarted since, or no longer knows the code; a lost connection just tries again.
      if (error instanceof APIError && error.status === 404 && open && current.id === id && state === "waiting") ended("unknown");
    }
  };
  show("waiting", ...waiting(current).nodes);
  const timer = setInterval(() => void check(), 1_500);
  try { await dialog(content); }
  finally { open = false; clearInterval(timer); }
}

function pairFromSettings(outside = false) {
  const caller = generation;
  return pairingDialog(host.settings()?.features, () => caller === generation && !!dialog?.open, outside);
}

/** Decision 0042: on the Host's own computer a row opens the Host console; with the Computer page (decision 0054) it opens that page instead. */
function hostConsoleRow(where: "connection" | "device", description: string, label: string) {
  if (!hostConsole.available) return null;
  if (host.settings()?.features?.computerPage) return row({ title: t("museComputer"), description: t("computerPageBody"),
    control: button(t("connOpen"), `${where}-computer-page`, () => { closeSettings(); location.hash = "#/computer"; }) });
  return row({ title: t("hostConsoleTitle"), description, control: button(label, `${where}-host-console`, () => void openHostConsole()) });
}

function outsideDialog(value: Connections["outside"]) {
  let provider = value?.provider ?? "tailscale";
  const caller = generation, guarded = museSettings();
  return formDialog({ title: t("outsideAccess"), message: t("outsideSetup"), testID: "outside-connection-dialog",
    content: row({ title: t("outsideProvider"), control: choice([["tailscale", t("tailscalePrivate")], ["https", t("httpsEntry")]],
      provider, t("outsideProvider"), "outside-provider", next => { provider = next as typeof provider; }) }),
    fields: [{ name: "address", label: t("outsideAddress"), value: value?.url ?? "", kind: "url", testID: "outside-address" }],
    submit: async values => {
      if (guarded && (caller !== generation || !dialog?.open)) throw new Error(t("settingsCallerChanged"));
      await api("/api/settings/connections", { method: "PUT", json: { outside: { provider, url: httpsOrigin(String(values.address)) } } });
      if (guarded && (caller !== generation || !dialog?.open)) return;
      renderBody();
      toast(t("outsideSaved"));
    } });
}

async function connections(target: HTMLElement, settings: Settings, live: () => boolean) {
  // Decision 0082: on This iPhone, where OpenOx runs, in place of a computer's connections.
  if (settings.features?.phone) { await phoneWhere(target, live); return; }
  const [value, computer, agent] = await Promise.all([api<Connections>("/api/settings/connections"),
    settings.features?.remoteControl === true && richSettings() ? api<DesktopStatus>("/api/computer").catch(() => null) : null,
    settings.features?.computerUse === true && richSettings() ? api<ComputerUseStatus>("/api/computer/agent").catch(() => null) : null]);
  value.computer = computer;
  value.agent = agent;
  if (!live()) return;
  if (richSettings()) return museConnections(target, settings, live, value);
  const guarded = museSettings();
  const valid = () => !guarded || live() && !!dialog?.open && host.settings()?.profile.id === settings.profile.id && host.settings()?.contentEpoch === settings.contentEpoch;
  swap(target,
    group(t("thisDeviceConnection"), row({ title: value.host.name, description: t("currentConnectionBody"), testID: "connection-host" }),
      row({ title: t("connectionCurrent"), description: location.origin, mono: true, testID: "connection-current" }),
      hostConsoleRow("connection", t("hostConsoleBody"), t("hostConsoleOpen"))),
    h("div", { className: "setting-actions" }, button(t("connectionTest"), "connection-test", async () => {
      await api<{ paired: boolean }>("/api/session").then(session => toast(t(session.paired ? "connectionPassed" : "connectionUnpaired")), failed);
    })),
    group(t("workspaceOnHost", { host: value.host.name }),
      row({ title: value.profile.name, description: t("sharedWorkspace"), testID: "connection-workspace",
        // Rich pages: Workspace and Models are siblings under General, not links from here.
        ...(richSettings() ? {} : { control: button(t("manage"), "connection-workspace-settings", () => host.show("profile")) }) }),
      row({ title: t("hostStorage"), description: t("connectionsBody"), testID: "connection-storage" }),
      row({ title: t("clientStorage"), description: t("clientStorageBody"), testID: "connection-client-storage" }),
      row({ title: t("modelProcessing"), description: t("modelProcessingBody"), testID: "connection-processing",
        ...(richSettings() ? {} : { control: button(t("models"), "connection-models", () => host.show("models")) }) }),
      row({ title: t("hostVersion"), description: settings.host.version, testID: "connection-version" })),
    h("p", { className: "settings-intro" }, t("hostEntriesBody")),
    group(t("localAccess"), row({ title: t(value.local ? "localReady" : "localOff"),
      description: value.local?.url ?? t("localHelp"), mono: !!value.local, testID: "connection-local" }),
      value.local ? row({ title: t("localDiscovery"), description: t(value.local.discovery === "ready" ? "discoveryReady" : "discoveryUnavailable") }) : null),
    h("div", { className: "setting-actions" }, button(t("pairDevice"), "connection-pair", () => { void pairFromSettings().catch(failed); })),
    group(t("outsideAccess"), row({ title: value.outside ? t(value.outside.provider === "tailscale" ? "tailscalePrivate" : "httpsEntry") : t("outsideNotSaved"),
      description: value.outside?.url ?? t("outsideHelp"), mono: !!value.outside, testID: "connection-outside",
      control: button(t(value.outside ? "edit" : "outsideRecord"), "outside-configure", () => { void outsideDialog(value.outside); }) }),
      h("p", { className: "settings-intro" }, t("outsideSetup"))),
    value.outside ? h("div", { className: "setting-actions" },
      button(t("outsideOpen"), "outside-open", async () => {
        if (await ask({ title: t("outsideOpen"), message: guarded ? `${value.outside!.url}\n\n${t("outsideOpenBody")}` : t("outsideOpenBody"), confirm: t("outsideOpen") }) === "confirm" && valid()) await host.openHost(`${value.outside!.url}/`, valid);
      }),
      button(t("pairDevice"), "outside-pair", () => { void pairFromSettings(true).catch(failed); }),
      button(t("outsideRemove"), "outside-remove", async () => {
        if (await ask({ title: t("outsideRemove"), message: guarded ? `${value.outside!.url}\n\n${t("outsideRemoveBody")}` : t("outsideRemoveBody"), confirm: t("outsideRemove") }) !== "confirm" || !valid()) return;
        await api("/api/settings/connections", { method: "PUT", json: { outside: null } }).then(() => { if (valid()) renderBody(); }, error => { if (valid()) failed(error); });
      })) : null,
    group(null, row({ title: t("hostSwitch"), description: t("hostSwitchBody") })),
    h("div", { className: "setting-actions" }, button(t("hostSwitch"), "host-switch", () => {
      let destination = "";
      void formDialog({ title: t("hostSwitch"), message: t("hostSwitchBody"), testID: "host-switch-dialog", confirm: t("hostSwitch"),
        fields: [{ name: "address", label: t("outsideAddress"), kind: "url", testID: "host-switch-address" }],
        submit: async values => { destination = `${httpsOrigin(String(values.address))}/`; } }).then(confirmed => {
          if (confirmed && valid()) return host.openHost(destination, valid);
        }).catch(failed);
    })));
}

/** Decision 0105 (step 4, 4a-2): when This iPhone last combined into a computer: its time if that was today, else its date. */
const lastCombined = (at: number) => new Date(at).toDateString() === new Date().toDateString()
  ? t("whereCombineLastToday", { time: new Intl.DateTimeFormat(polished() ? region() : locale === "zh-Hans" ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(at)) })
  : t("whereCombineLast", { date: shortDate(at) });

/** Settings design (owner request 2026-12-01): three plain groups; every action sits in its row; status is a value; details live in one info sheet. */
/** Decision 0082: Settings › Where OpenOx runs on This iPhone: the line, This iPhone ticked, and a computer to set up or connect.
 * Decision 0083 (part 2): and, for each computer it's paired with, Combine This iPhone into it. Decision 0105 (step 4, 4a-2): its second line says when This
 * iPhone last combined into it, when the app says. */
async function phoneWhere(target: HTMLElement, live: () => boolean) {
  const native = nativeShell();
  // Decision 0083 (part 2b): This iPhone put away can't be combined (Use it again first).
  const computers = native?.combineTargets && !readOnly() ? await native.combineTargets().catch(() => []) : [];
  if (!live()) return;
  // Rows that open something: the title, what it does, and a chevron (the page's title already says where this is).
  const link = (title: string, description: string, open: () => void, testID: string) => h("button", { type: "button", className: "setting-row link-row", "data-testid": testID,
    onclick: open }, h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, title), h("div", { className: "setting-description" }, description)), icon("chevron", 16));
  swap(target,
    group(null,
      row({ title: t("whereThisIPhoneName"), description: `${t("whereThisIPhone")} · ${t("wherePhone")}`, testID: "where-this-iphone",
        control: h("span", { className: "where-tick", "data-testid": "where-this-iphone-tick", role: "img", "aria-label": t("whereInUse") }, icon("check", 16)) })),
    group(null,
      // Decision 0082 (12b): the Computer tab's "Set up a computer".
      link(t("whereSetUp"), t("whereSetUpBody"), () => { closeSettings(); location.hash = "#/computer"; }, "where-set-up"),
      native?.connectComputer ? link(t("whereConnect"), t("whereConnectBody"), () => native.connectComputer!(), "where-connect") : null,
      ...computers.map(computer => link(t("whereCombine", { computer: computer.name }), computer.last ? lastCombined(computer.last) : t("whereCombineBody"), () => {
        closeSettings();
        void native!.combine?.(computer.id);
      }, "where-combine")),
      native ? link(t("connAppSwitchTitle"), t("connSwitchBody"), () => native.showHosts(), "native-hosts") : null));
}

/** Decision 0085: the away row follows the app's state while Host and connections shows (one listener; the page that's drawn sets what it does). */
let awayRedraw: (() => void) | null = null;
onAwayChange(() => awayRedraw?.());
/** Decision 0085: the switch for chatting on this iPhone while this computer can't be reached. Turning it on needs a model on this iPhone: until then
 * it's greyed, with Choose a model. */
function awayRow(changed: () => void) {
  const state = awayState();
  if (!state) { void awayNow().then(value => { if (value) changed(); }); return null; }
  const computer = state.computer, title = spacedLatin(t("awaySwitchTitle", { computer }));
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: state.on, disabled: !state.on && !state.model, "aria-label": title,
    "data-testid": "away-switch", onchange: () => { toggle.disabled = true; void setAway(toggle.checked).then(changed); } }) as HTMLInputElement;
  return row({ title, testID: "away-row", muted: !state.model,
    description: state.model ? spacedLatin(t(state.on ? "awaySwitchOn" : "awaySwitchOff", { computer }))
      : h("span", {}, t("awayNeedsModel"), " ", h("button", { type: "button", className: "link-button", "data-testid": "away-choose-model", onclick: () => void awayChooseModel() }, t("awayChooseModel"))),
    control: toggle });
}

function museConnections(target: HTMLElement, settings: Settings, live: () => boolean, value: Connections) {
  const valid = () => live() && !!dialog?.open && host.settings()?.profile.id === settings.profile.id && host.settings()?.contentEpoch === settings.contentEpoch;
  awayRedraw = () => { if (valid()) renderBody(); else awayRedraw = null; };
  const status = h("span", {}, t("connConnected"));
  const test = button(t("connTest"), "connection-test", () => {
    test.disabled = true;
    const current = privateConnection() ? settingsScope("setupSettings") : undefined;
    if (current) {
      status.textContent = t("personalLoading");
      void setupReview(current).then(() => { if (valid()) status.textContent = t("connCheckedNow"); },
        () => { if (valid()) status.textContent = t("connUnconfirmed"); }).finally(() => { test.disabled = false; });
      return;
    }
    void api<{ paired: boolean }>("/api/session").then(session => { status.textContent = t(session.paired ? "connCheckedNow" : "connectionUnpaired"); },
      error => { status.textContent = explain(error).title; }).finally(() => { test.disabled = false; });
  }) as HTMLButtonElement;
  const outsideControl = value.outside ? more(t("outsideAccessShort"), "outside-configure", () => [
    { label: t("edit"), testID: "outside-edit", run: () => void outsideDialog(value.outside) },
    { label: t("outsideOpen"), testID: "outside-open", run: async () => {
      if (await ask({ title: t("outsideOpen"), message: `${value.outside!.url}\n\n${t("outsideOpenBody")}`, confirm: t("outsideOpen") }) === "confirm" && valid()) await host.openHost(`${value.outside!.url}/`, valid);
    } },
    { label: t("connPairOutside"), testID: "outside-pair", run: () => void pairFromSettings(true).catch(failed) },
    { label: t("outsideRemove"), testID: "outside-remove", destructive: true, separatorBefore: true, run: async () => {
      if (await ask({ title: t("outsideRemove"), message: `${value.outside!.url}\n\n${t("outsideRemoveBody")}`, confirm: t("outsideRemove"), destructive: true }) !== "confirm" || !valid()) return;
      await api("/api/settings/connections", { method: "PUT", json: { outside: null } }).then(() => { if (valid()) renderBody(); }, error => { if (valid()) failed(error); });
    } },
  ]) : button(t("connSetUp"), "outside-configure", () => { void outsideDialog(value.outside); });
  const info = () => void formDialog({ title: t("connInfoTitle"), testID: "connection-info-sheet", confirm: t("ok"), cancel: false,
    content: h("div", { className: "settings-info" }, ...[t("sharedWorkspace"), t("connectionsBody"), t("clientStorageBody"), t("modelProcessingBody")].map(text => h("p", {}, text))) });
  const local = () => void formDialog({ title: t("connHomeNetwork"), testID: "connection-local-sheet", confirm: t("ok"), cancel: false,
    content: h("div", { className: "settings-info" }, h("p", {}, t(value.local ? "connHomeOnBody" : "connHomeOffBody")), value.local ? h("p", { className: "mono" }, value.local.url) : h("p", { className: "mono" }, "openox-host serve --local-network <private-ip>")) });
  swap(target,
    group(t("connSection"),
      row({ title: value.host.name, description: status, testID: "connection-host", control: test }),
      row({ title: t("connAddress"), description: location.origin.replace(/^https?:\/\//, ""), mono: true, testID: "connection-current",
        control: button(t("copy"), "connection-copy", () => void navigator.clipboard.writeText(location.origin).then(() => toast(t("copied")), failed)) }),
      hostConsoleRow("connection", t("hostConsoleShort"), t("connOpen"))),
    group(t("connDevices"),
      row({ title: t("pairDevice"), description: t("connPairBody"), control: button(t("connPair"), "connection-pair", () => { void pairFromSettings().catch(failed); }) }),
      // Decision 0047: say plainly that away from home the iPhone needs Tailscale, and show how to set it up.
      value.phone ? row({ title: t("connTailscaleTitle"), testID: "connection-tailscale",
        description: anywhere(value.phone.address),
        control: button(t("connHow"), "connection-tailscale-how", () => void openTailscaleGuide(value.phone)) }) : null,
      row({ title: t("connHomeNetwork"), description: t(value.local ? "connOn" : "connOff"), testID: "connection-local",
        control: button(t("connHow"), "connection-local-info", local) }),
      row({ title: t("outsideAccessShort"), description: value.outside?.url ?? t("connNotSetUp"), mono: !!value.outside, testID: "connection-outside", control: outsideControl }),
      // Decision 0049: remote control is switched on at the Host computer; elsewhere the row opens the Desktop page.
      value.computer ? row({ title: t("connRemoteTitle"), testID: "connection-remote",
        description: !value.computer.enabled ? t(value.computer.local ? "connRemoteOff" : "desktopOffRemote", { name: value.computer.name })
          : !value.computer.bridge ? t(value.computer.local ? "desktopNoBridgeLocal" : "desktopNoBridge", { name: value.computer.name })
          : !value.computer.local || (value.computer.screen && value.computer.accessibility) ? t("connRemoteOn")
          : t(!value.computer.screen && !value.computer.accessibility ? "connRemoteNeedsBoth" : value.computer.screen ? "connRemoteNeedsAccessibility" : "connRemoteNeedsScreen"),
        control: value.computer.local ? button(t(value.computer.enabled ? "desktopTurnOff" : "desktopTurnOn"), "connection-remote-switch", () => {
          void setRemoteControl(!value.computer!.enabled).then(status => { if (status && valid()) renderBody(); });
        }) : value.computer.enabled ? button(t("connRemoteOpen"), "connection-remote-open", () => { closeSettings(); location.hash = "#/desktop"; }) : null }) : null,
      value.agent ? agentRow(value.agent, () => { if (valid()) renderBody(); }) : null,
      value.agent?.unlock ? unlockRow(value.agent, () => { if (valid()) renderBody(); }) : null,
      value.agent?.unlock?.saved && value.agent.unlock.alone !== undefined ? unlockAloneRow(value.agent.unlock.alone, valid) : null,
      value.agent?.unlock?.alone !== undefined && (value.agent.unlock.saved || value.agent.unlock.last) ? unlockRecordRow(value.agent.unlock.last ?? undefined) : null,
      value.agent?.enabled && value.agent.terminalTabs ? tabsRow(value.agent) : null),
    group(t("connOtherComputers"), ...document.documentElement.hasAttribute("data-native-app")
      ? [row({ title: t("connAppSwitchTitle"), description: t("connSwitchBody"), control: button(t("connOpen"), "native-hosts", () => nativeShell()?.showHosts()) }),
        // Decision 0083 (part 3a): the iPhone app with This iPhone can leave this computer; it asks first.
        nativeShell()?.leave ? row({ title: spacedLatin(t("connLeaveTitle", { name: value.host.name })), description: spacedLatin(t("connLeaveBody", { name: value.host.name })),
          testID: "native-leave-row",
          control: button(t("connLeave"), "native-leave", () => nativeShell()?.leave?.()) }) : null,
        // Decision 0085: in the iPhone app with the away chat.
        awayAvailable() && !settings.features?.deviceContinuity ? awayRow(() => { if (valid()) renderBody(); }) : null]
      : [row({ title: t("connSwitchTitle"), description: t("connSwitchBody"), control: button(t("connOpen"), "host-switch", () => {
        let destination = "";
        void formDialog({ title: t("hostSwitch"), message: t("hostSwitchBody"), testID: "host-switch-dialog", confirm: t("hostSwitch"),
          fields: [{ name: "address", label: t("outsideAddress"), kind: "url", testID: "host-switch-address" }],
          submit: async values => { destination = `${httpsOrigin(String(values.address))}/`; } }).then(confirmed => {
            if (confirmed && valid()) return host.openHost(destination, valid);
          }).catch(failed);
      }) })]),
    h("p", { className: "settings-footnote" }, t("connFooter", { host: value.host.name }), " ",
      h("button", { type: "button", className: "link-button", "data-testid": "connection-info", onclick: info }, t("learnMore"))));
}

/** Decision 0058: how the Mac gets past its lock screen when the agent needs it. Decision 0059: without a saved password OpenOx asks each time. */
function unlockRow(agent: ComputerUseStatus, changed: () => void) {
  const unlock = agent.unlock!;
  return row({ title: t("unlockRowTitle"), testID: "connection-unlock",
    description: t(unlock.saved ? "unlockRowSaved" : "unlockRowAsk"),
    control: unlock.saved ? button(t("unlockRemove"), "connection-unlock-remove", () => { void removeMacPassword(agent.name).then(done => { if (done) changed(); }); })
      : button(t("unlockSavePassword"), "connection-unlock-save", () => { void saveMacPassword(agent.name).then(done => { if (done) changed(); }); }) });
}

/** Decision 0309: whether work beside the chats may unlock the Mac by itself while nobody is using it. */
function unlockAloneRow(on: boolean, live: () => boolean) {
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: on, "aria-label": t("unlockAloneTitle"), "data-testid": "connection-unlock-alone", onchange: async () => {
    toggle.disabled = true;
    await api("/api/computer/agent/unlock", { method: "PUT", json: { alone: toggle.checked } }).catch(error => { if (live()) { toggle.checked = !toggle.checked; failed(error); } });
    toggle.disabled = false;
  } }) as HTMLInputElement;
  return row({ title: t("unlockAloneTitle"), description: t("unlockAloneBody"), control: toggle, testID: "connection-unlock-alone-row" });
}

const unlockTime = (at: string) => new Date(at).toLocaleString(region(), { dateStyle: "medium", timeStyle: "short" });
const unlockLength = (seconds: number) => {
  const part = (value: number, unit: "second" | "minute") => new Intl.NumberFormat(region(), { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 0 }).format(value), whole = Math.max(1, Math.round(seconds)), minutes = Math.floor(whole / 60);
  return [minutes ? part(minutes, "minute") : "", whole % 60 ? part(whole % 60, "second") : ""].filter(Boolean).join(" ");
};
/** For what it was unlocked, what was used there, and how it ended, unless it was simply locked again. */
function unlockWords(entry: Unlock) {
  const name = entry.mainChat ? t("museMainChat") : entry.temporary ? t("temporaryTitle") : entry.gone ? t("unlockChatGone") : entry.name, zh = locale === "zh-Hans";
  const apps = entry.saw.map(({ app, title }) => title ? t("unlockSawWindow", { app, title }) : app).join(zh ? "、" : ", "), saw = entry.more ? t("unlockSawMore", { apps }) : apps;
  // One from a device of theirs is theirs, which goes without saying.
  const end = entry.for === "device" ? undefined : ({ touched: "unlockEndTouched", kept: "unlockEndKept", theirs: "unlockEndTheirs", open: "unlockEndOpen", passed: "unlockEndPassed", locked: undefined } as const)[entry.end ?? "locked"] ?? (entry.end ? undefined : "unlockStillOpen" as const);
  return spacedLatin([`${t(({ look: "unlockForLook", step: "unlockForStep", request: "unlockForRequest", asked: "unlockForAsked", device: "unlockForDevice" } as const)[entry.for] ?? "unlockForRequest", { name })}${saw ? `${zh ? "：" : ": "}${saw}` : ""}${zh ? "。" : "."}`, end ? t(end) : ""].filter(Boolean).join(zh ? "" : " "));
}
/** Decision 0309: the way to the record of every unlock. */
function unlockRecordRow(last: Unlock | undefined) {
  return row({ title: t("unlockRecordTitle"), testID: "connection-unlock-record-row", description: last ? t("unlockRecordLast", { time: unlockTime(last.at) }) : t("unlockRecordNone"),
    control: last ? button(t("unlockRecordOpen"), "connection-unlock-record", () => void openUnlockRecord()) : null });
}
async function openUnlockRecord() {
  const view = sheet({ testID: "unlock-record-sheet", label: t("unlockRecordTitle") }), body = h("div", { className: "sheet-body" }, h("div", { className: "page-loading" }, h("span", { className: "spinner", "aria-hidden": "true" })));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("unlockRecordTitle")), h("div", { className: "sheet-tools" },
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": "unlock-record-close", onclick: () => view.close() }, icon("close", 20)))), body);
  const found = await api<{ unlocks: Unlock[] }>("/api/computer/agent/unlocks").catch(error => { failed(error); view.close(); return null; });
  if (!found || !view.open()) return;
  body.replaceChildren(h("p", { className: "settings-footnote" }, t("unlockRecordBody")), group(null, ...found.unlocks.map(entry =>
    row({ title: unlockTime(entry.at), description: unlockWords(entry), testID: "unlock-entry", control: entry.seconds === undefined ? null : h("span", { className: "setting-value" }, unlockLength(entry.seconds)) }))));
}

/** Decision 0300: Terminal's tabs read where they are. macOS keeps the switch, so this only says how it stands and, at the Mac, asks for it. */
function tabsRow(agent: ComputerUseStatus) {
  const state = agent.terminalTabs!, allowed = state === "allowed";
  return row({ title: t("tabsRowTitle"), testID: "connection-terminal-tabs",
    description: t(allowed ? "tabsRowAllowed" : !agent.local ? "tabsRowRemote" : state === "denied" ? "tabsRowDenied" : "tabsRowAsk", { name: agent.name }),
    control: allowed || !agent.local ? null : button(t(state === "denied" ? "desktopOpenSettings" : "tabsAllow"), "connection-terminal-tabs-allow", () => { void askTerminalTabs().catch(failed); }) });
}

export function agentRow(agent: ComputerUseStatus, changed: () => void) {
  const description = !agent.enabled ? agent.local ? t("connRemoteOff") : t("connAgentOffRemote", { name: agent.name })
    : !agent.bridge ? agent.local ? t("connAgentNoBridge") : t("desktopNoBridge", { name: agent.name })
    : !agent.local || agent.screen && agent.accessibility ? t("connRemoteOn")
    : t(!agent.screen && !agent.accessibility ? "connRemoteNeedsBoth" : agent.screen ? "connRemoteNeedsAccessibility" : "connRemoteNeedsScreen");
  return row({ title: t("connAgentTitle"), description, testID: "connection-computer-use",
    control: agent.local ? button(t(agent.enabled ? "desktopTurnOff" : "desktopTurnOn"), "connection-computer-use-switch", () => {
      void setComputerUse(!agent.enabled).then(status => { if (status) changed(); });
    }) : null });
}

const machineFields = (machine?: Machine) => [
  { name: "address", label: t("machineAddress"), value: machine?.baseUrl ?? "", placeholder: "spark-2:8000", testID: "machine-address" },
  { name: "name", label: t("machineName"), value: machine?.name ?? "", placeholder: t("machineNamePlaceholder"), testID: "machine-name" },
  { name: "key", label: t("optionalKey"), kind: "password" as const, placeholder: machine?.hasKey ? "••••••••" : "", testID: "machine-key" },
  { name: "images", label: t("acceptsImages"), kind: "switch" as const, checked: !!machine?.images, help: t("acceptsImagesBody"), testID: "machine-images" }];

function pairDialog(live: () => boolean) {
  return formDialog({ title: t("pairMachine"), message: t("pairMachineBody"), testID: "pair-machine-dialog", confirm: t("pairConfirm"), fields: machineFields(), restoreFocus: live,
    submit: async values => {
      if (!live()) throw new Error(t("settingsCallerChanged"));
      const result = await api<Settings & { paired: { name: string; models: string[] } }>("/api/settings/machines", { method: "POST", json: values })
        .catch(error => { if (live()) throw error; return null; });
      if (!result || !live()) return;
      const current = museSettings() ? await api<Settings>("/api/settings").catch(error => { if (live()) throw error; return null; }) : result;
      if (!current || !live()) return;
      host.apply(current);
      if (museSettings()) await renderBody(); else renderBody();
      toast(t("machinePaired", { name: result.paired.name, count: result.paired.models.length }));
    } });
}

function machineDialog(machine: Machine, live: () => boolean) {
  const fields = machineFields(machine).filter(field => !machine.connectionId || !["address", "key"].includes(field.name));
  return formDialog({ title: t("editMachine"), testID: "machine-dialog", fields, restoreFocus: live,
    ...(machine.connectionId ? { message: t("modelServerEdit") } : {}),
    submit: async values => {
      if (!live()) throw new Error(t("settingsCallerChanged"));
      await saved(api(`/api/settings/machines/${encodeURIComponent(machine.id)}`, { method: "PUT", json: { ...values, connectionId: machine.connectionId } }), false, live);
    } });
}

const targetOf = (provider: { connectionId?: string }) => provider.connectionId ? { json: { connectionId: provider.connectionId } } : {};

async function impact(provider: Provider, live: () => boolean) {
  if (!provider.connectionId) return "";
  try {
    const { items } = await api<{ items: { title: string; model: ModelChoice | null }[] }>("/api/conversations", { live: true });
    if (!live()) return null;
    const chats = items.filter(item => matches(provider, item.model));
    const names = chats.slice(0, 4).map(item => item.title || t("untitled")).join(locale === "zh-Hans" ? "、" : ", ");
    return [matches(provider, host.settings()?.defaultModel ?? null) ? t("modelAffectedDefault") : "",
      names ? t("modelAffectedChats", { names: `${names}${chats.length > 4 ? "…" : ""}` }) : "", t("modelConnectionEffect")].filter(Boolean).join("\n");
  } catch (error) { if (live()) failed(error); return null; }
}

async function replaceConfirmed(provider: Provider, live: () => boolean) {
  const message = await impact(provider, live);
  return !!message && live() && await ask({ title: t("modelReplaceConfirm", { name: connectionName(host.settings()!, provider) }),
    message, confirm: t("modelReplaceAction"), destructive: true, testID: "connection-replace-confirm" }) === "confirm" && live();
}

function renameItems(provider: Provider, live: () => boolean): MenuItem[] {
  if (!provider.connectionId) return [];
  const path = `/api/settings/connections/${encodeURIComponent(provider.connectionId)}`;
  return [{ label: t("rename"), icon: "pencil", testID: "connection-rename", run: () => void formDialog({
    title: t("modelConnectionAlias"), message: connectionName(host.settings()!, provider), testID: "connection-alias-dialog", restoreFocus: live,
    fields: [{ name: "alias", label: t("modelConnectionAlias"), value: provider.alias ?? "", maxLength: 60, help: t("modelConnectionAliasHelp"), testID: "connection-alias" }],
    submit: async values => {
      if (!live()) throw new Error(t("settingsCallerChanged"));
      await saved(api(path, { method: "PATCH", json: { alias: String(values.alias).trim() } }), false, live);
    },
  }) }];
}

async function keyDialog(provider: Provider, live: () => boolean, action?: "add" | "replace" | "reconnect") {
  if (action === "replace" && !await replaceConfirmed(provider, live)) return;
  const name = action && action !== "add" ? connectionName(host.settings()!, provider) : provider.name;
  const title = action === "add" ? t("modelAddAnotherKey") : action === "reconnect" ? t("modelReconnect") : provider.configured ? t("replaceKey") : t("addKey");
  const change = action === "add" ? { action } : action ? { action, connectionId: provider.connectionId, ...(action === "replace" ? { confirm: true } : {}) } : {};
  return formDialog({ title, message: action === "reconnect" ? t("modelReconnectKey", { name }) : name, testID: "key-dialog", restoreFocus: live, fields: [
    { name: "key", label: t("apiKey"), kind: "password", testID: "provider-key" }],
  submit: async values => {
    if (!live()) throw new Error(t("settingsCallerChanged"));
    if (!String(values.key).trim()) throw new Error(t("apiKeyRequired"));
    const work = api(`/api/settings/providers/${encodeURIComponent(provider.id)}/key`, { method: "PUT", json: { key: values.key, ...change } }).catch(error => {
      if (museSettings() && error instanceof APIError && error.message === "Enter the provider's API key") throw new Error(t("providerKeyInvalid"));
      if (error instanceof APIError && error.code === "model_connection_required") throw new Error(action === "reconnect" ? t("modelReconnectKey", { name }) : t("modelChoiceChanged"));
      throw error;
    });
    if (await saved(work, false, live)) toast(t("keySaved"));
  } });
}

async function adcDialog(provider: Provider, live: () => boolean) {
  if (provider.connectionId && !await replaceConfirmed(provider, live)) return;
  return formDialog({ title: t("adcConfigure"), message: t("adcBody"), testID: "adc-dialog", restoreFocus: live, fields: [
    { name: "project", label: t("adcProject"), value: provider.adc?.project ?? "", testID: "adc-project" },
    { name: "location", label: t("adcLocation"), value: provider.adc?.location ?? "", help: t("adcLocationHelp"), testID: "adc-location" },
  ], submit: async values => {
    if (!live()) throw new Error(t("settingsCallerChanged"));
    if (await saved(api(`/api/settings/providers/${encodeURIComponent(provider.id)}/adc`, { method: "PUT",
      json: { project: String(values.project).trim(), location: String(values.location).trim(),
        ...(provider.connectionId ? { connectionId: provider.connectionId, action: "replace", confirm: true } : {}) } }), false, live)) toast(t("adcSaved"));
  } });
}

function adcDescription(adc: NonNullable<Provider["adc"]>) {
  const labels = { available: "adcAvailable", missing: "adcMissing", insecure: "adcInsecure", unavailable: "adcUnavailable", invalid: "adcInvalid" } as const;
  const state = t(labels[adc.credentialState]);
  return [state, adc.project, adc.location].filter(Boolean).join(" · ");
}

function adcControl(provider: Provider, live: () => boolean) {
  return provider.adc?.project ? more(provider.name, "provider-menu", () => [
    ...renameItems(provider, live),
    { label: t("adcConfigure"), icon: "pencil", testID: "provider-adc-edit", run: () => void adcDialog(provider, live) },
    { label: t("adcDisconnect"), icon: "trash", testID: "provider-adc-remove", destructive: true, run: async () => {
      const effect = await impact(provider, live);
      if (effect === null || await ask({ title: t("adcDisconnect"), message: effect || t("adcDisconnectBody"), confirm: t("adcDisconnect"), destructive: true }) !== "confirm" || !live()) return;
      await saved(api(`/api/settings/providers/${encodeURIComponent(provider.id)}/adc`, { method: "DELETE", ...targetOf(provider) }), false, live).catch(error => { if (live()) failed(error); });
    } },
  ]) : button(t("adcConfigure"), "provider-adc-configure", () => void adcDialog(provider, live));
}

function machineRows(machine: ServedMachine, settings: Settings, live: () => boolean, today: Map<string, number> = new Map()) {
  const saved = settings.machines.find(entry => entry.id === machine.id && entry.connectionId === machine.connectionId);
  const provider = settings.providers.find(entry => entry.id === machine.id && entry.connectionId === machine.connectionId);
  const name = provider?.alias ? connectionName(settings, provider, true) : machine.name || new URL(machine.baseUrl).host;
  const selector = machine.connectionId ?? machine.id;
  // Decision 0090 (slice C, gate on): the address, then one state from the probe made as this page opened, and today's tokens; Check now in the menu.
  const rich = settings.modelChoice === true;
  const rows: Node[] = [row({ testID: "machine-row",
    title: h("span", { className: "name-line" }, h("strong", {}, name), machine.local ? tag(t("thisMachine"), true) : null),
    description: rich ? statusLines(machine.baseUrl, machine.error ? t("stateServerDown") : stateText({ status: { state: "working", at: Date.now() }, name }), todayText(today.get(selector)), machine.error ? hostText(machine.error) : undefined)
      : machine.error ? h("span", {}, h("span", { className: "mono" }, machine.baseUrl), h("br"), hostText(machine.error)) : machine.baseUrl, mono: !rich && !machine.error,
    control: h("span", { className: "setting-controls" }, rich ? null : tag(t(machine.error ? "machineOffline" : museSettings() ? "machineListed" : "machineOnline"), true), saved ? more(name, "machine-menu", () => [
      ...rich ? [{ label: t("checkNow"), icon: "reload" as const, testID: "machine-check", run: () => void checkNow(selector, live) }] : [],
      ...provider ? renameItems(provider, live) : [],
      { label: t("edit"), icon: "pencil", testID: "machine-edit", run: () => void machineDialog(saved, live) },
      { label: t("removeMachine"), icon: "trash", destructive: true, testID: "machine-remove", run: async () => {
        const effect = provider && await impact(provider, live);
        if (effect === null || await ask({ title: t("removeMachineTitle", { name }), message: effect || t("removeMachineBody"), confirm: t("remove"), destructive: true }) !== "confirm" || !live()) return;
        await saved_(api(`/api/settings/machines/${encodeURIComponent(machine.id)}`, { method: "DELETE", ...targetOf(machine) }), live);
      } }]) : null) })];
  if (museSettings()) (rows[0] as HTMLElement).dataset.machine = machine.id;
  if (machine.connectionId) (rows[0] as HTMLElement).dataset.connectionId = machine.connectionId;
  for (const model of machine.served) {
    const shown = model.added[0] ?? model.ids[0]!;
    const isDefault = settings.defaultModel?.provider === machine.id && settings.defaultModel.connectionId === machine.connectionId && model.added.includes(settings.defaultModel.modelId);
    const abilities = [t("capabilityChat"), machine.images ? t("capabilityImages") : null, machine.images && machine.local ? t("capabilityVideo") : null,
      model.contextLength ? t("contextWindow", { count: Math.round(model.contextLength / 1024) }) : null].filter(Boolean).join(" · ");
    const aliases = model.ids.filter(id => id !== shown);
    rows.push(row({ title: model.weights, testID: "served-model", nested: true,
      description: h("span", {}, `${shown} · ${abilities}`, aliases.length ? h("span", { className: "faint" }, ` · ${t("aliasesOf", { names: aliases.join(locale === "zh-Hans" ? "、" : ", ") })}`) : null),
      control: model.added.length ? tag(isDefault ? t("defaultTag") : t("addedTag"), !isDefault)
        : saved ? button(t("add"), "served-add", () => { if (live()) void saved_(api(`/api/settings/machines/${encodeURIComponent(machine.id)}`, { method: "PUT", json: { models: [...saved.models, shown], connectionId: machine.connectionId } }), live); }) : null }));
  }
  return rows;
}

const saved_ = (work: Promise<unknown>, live = () => true) => saved(work, false, live).catch(error => { if (live()) failed(error); });

/** Decision 0082: This iPhone's model, as Settings and the model sheet name it. */
function phoneModelLabel(settings: Settings) {
  const choice = settings.defaultModel;
  if (!choice) return t("phoneModelNone");
  const provider = settings.providers.find(item => item.id === choice.provider);
  return provider?.custom && provider.models.length === 1 ? provider.name : `${provider?.name ?? choice.provider} · ${choice.modelId}`;
}

function featureRowsOf(media: Served["media"], rich: boolean) {
  return media.reachable ? features.map(feature => {
    const entry = media.capabilities.find(item => item.id === feature.id);
    const state = entry?.state ?? "not_installed";
    return row({ title: feature.label(), description: entry?.model || null, testID: `feature-${feature.id}`, control: tag((stateLabels[state] ?? stateLabels.not_installed!)(), state !== "ready") });
  }) : [rich ? row({ title: t("mediaFeatures"), description: t("mediaNotRunning"), testID: "media-offline" }) : row({ title: t("mediaOffline"), muted: true, testID: "media-offline" })];
}

/** Decision 0090 (slice C, gate on): Check now for a key or a server: the Host asks for its model list and nothing else, then the page reads what it found. */
async function checkNow(id: string, valid: () => boolean) {
  const done = await saved(api(`/api/settings/connections/${encodeURIComponent(id)}/check`, { method: "POST", json: {} }).then(() => api<Settings>("/api/settings")), false, valid)
    .catch(error => { if (valid()) failed(error); return false; });
  if (done && valid()) toast(t("checkedNow"));
}

function keyMenuItems(provider: Provider, valid: () => boolean, replaceWithSignIn?: () => void): MenuItem[] {
  return [...host.settings()?.modelChoice && provider.checkable ? [{ label: t("checkNow"), icon: "reload" as const, testID: "provider-check", run: () => void checkNow(connectionKey(provider), valid) }] : [],
    ...renameItems(provider, valid),
    ...provider.connectionId ? [{ label: t("modelReconnect"), icon: "key" as const, testID: "connection-reconnect", run: () => void keyDialog(provider, valid, "reconnect") }] : [],
    ...provider.canAddKey ? [{ label: t("modelAddAnotherKey"), icon: "plus" as const, testID: "provider-key-add", run: () => void keyDialog(provider, valid, "add") }] : [],
    { label: t("replaceKey"), icon: "key", testID: "provider-key-replace", run: () => void keyDialog(provider, valid, provider.connectionId ? "replace" : undefined) },
    ...replaceWithSignIn ? [{ label: t("modelReplaceWithSignIn", { name: accountName(provider) }), icon: "user" as const, testID: "provider-replace-sign-in", run: replaceWithSignIn }] : [],
    { label: t("removeKey"), icon: "trash", testID: "provider-key-remove", destructive: true, run: async () => {
      const effect = await impact(provider, valid);
      if (effect === null || !valid()) return;
      if (await ask({ title: t("removeKeyTitle", { name: connectionName(host.settings()!, provider) }), message: effect || t("removeKeyBody"),
        ...(effect ? { testID: "connection-remove-confirm" } : {}), confirm: t("removeKey"), destructive: true }) !== "confirm" || !valid()) return;
      await saved(api(`/api/settings/providers/${encodeURIComponent(provider.id)}/key`, { method: "DELETE", ...targetOf(provider) }), false, valid).catch(error => { if (valid()) failed(error); });
    } }];
}

const keyDoors = ["google", "openai", "anthropic"];
const accountUses: Record<string, StringKey> = { openai: "acctUsesChatGPT", "github-copilot": "acctUsesCopilot", openrouter: "acctUsesOpenRouter" };
const doorUses: Record<string, StringKey> = { openai: "doorChatGPTUses", "github-copilot": "doorCopilotUses", openrouter: "doorOpenRouterUses" };
/** What signing out of an account says, and where its access can be ended for good. */
const signOutNotes: Record<string, { message: StringKey; link?: { href: string; label: StringKey; testID: string } }> = {
  openai: { message: "doorSignOutChatGPT" },
  openrouter: { message: "doorSignOutOpenRouter", link: { href: "https://openrouter.ai/settings/keys", label: "doorOpenKeys", testID: "signout-keys-link" } },
  "github-copilot": { message: "doorSignOutCopilot", link: { href: "https://github.com/settings/applications", label: "doorOpenGitHubApps", testID: "signout-apps-link" } },
};
const keyHeld = (provider: Provider) => provider.adc ? !!provider.adc.project : provider.configured && !provider.account;

/** Decision 0089: a key takes the place of an account's sign-in on the same provider, so it says so first. */
async function addKey(provider: Provider, valid: () => boolean) {
  if (provider.account && await ask({ title: t("doorKeyReplacesTitle"), message: t("doorKeyReplacesBody", { name: accountName(provider) }), confirm: t("addKey"), testID: "key-replaces-confirm" }) !== "confirm") return;
  if (valid()) await keyDialog(provider, valid);
}

function moreServices(providers: Provider[], valid: () => boolean) {
  const view = sheet({ testID: "more-services-sheet", className: "signin-sheet", label: t("doorMore") });
  const rows = providers.map(provider => row({ title: provider.name, testID: `more-${provider.id}`,
    description: provider.adc ? adcDescription(provider.adc) : provider.account ? t(provider.account === "signInAgain" ? "doorSignInAgain" : "doorSignedIn") : t("keyNotSet"),
    control: button(t(provider.adc ? "adcConfigure" : "addKey"), provider.adc ? "provider-adc-configure" : `provider-add-${provider.id}`,
      () => { view.close(); void (provider.adc ? adcDialog(provider, valid) : addKey(provider, valid)); }) }));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("doorMore")),
    h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": "more-services-close", onclick: () => void view.attempt() }, icon("close", 20)))),
  h("div", { className: "sheet-body" }, group(null, ...rows)));
}

/** Decisions 0087 and 0089 (gate on): one page to add a model: sign in with an account, use your own key, or use a model on the computer. */
async function modelDoors(target: HTMLElement, settings: Settings, live: () => boolean, valid: () => boolean, rich: boolean, defaults: Node, scope: () => Node) {
  const order = (...groups: (Node | null)[]) => rich ? [...groups, scope()] : [scope(), ...groups];
  if (!target.querySelector(".settings-group")) swap(target, ...order(defaults));
  const [served, people, today] = await Promise.all([api<Served>("/api/settings/models"), api<{ devices: Device[]; current: string }>("/api/devices").catch(() => null), tokensToday(settings)]);
  if (!live()) return;
  const here = people?.devices.find(device => device.id === people.current)?.kind === "local";
  const guarded = museSettings();
  const refresh = async () => {
    if (!valid()) return;
    try { await saved(api<Settings>("/api/settings"), false, valid); } catch (error) { if (valid()) failed(error); }
  };
  const startSignIn = async (provider: Provider) => {
    if (!valid()) return;
    const replacing = !!provider.connectionId && !provider.account;
    if (replacing && !await replaceConfirmed(provider, valid)) return;
    const uses = accountUses[provider.id];
    openSignInSheet({ provider: provider.id, name: provider.account ? connectionName(settings, provider) : accountName(provider),
      uses: [uses ? t(uses) : "", provider.account && provider.connectionId ? t("modelReconnectAccount") : ""].filter(Boolean).join(" "),
      replaces: provider.configured && !provider.account ? connectionName(settings, provider) : null, onComputer: here, done: refresh,
      ...(provider.connectionId ? { change: replacing ? { action: "replace", connectionId: provider.connectionId, confirm: true } : { action: "reconnect", connectionId: provider.connectionId } } : {}) });
  };
  const signOut = async (provider: Provider) => {
    const name = connectionName(settings, provider), note = signOutNotes[provider.id] ?? signOutNotes.openai!;
    const effect = await impact(provider, valid);
    if (effect === null || !valid()) return;
    const choice = await ask({ title: t("doorSignOutTitle", { name }), message: [t(note.message), effect].filter(Boolean).join("\n"), confirm: t("doorSignOut"), destructive: true, testID: "signout-confirm",
      ...(note.link ? { body: h("a", { href: note.link.href, target: "_blank", rel: "noopener noreferrer", className: "link-button", "data-testid": note.link.testID }, t(note.link.label)) } : {}) });
    if (choice !== "confirm" || !valid()) return;
    let revocation: Revocation | undefined;
    const work = api<Settings & { revocation: Revocation }>(`/api/settings/providers/${encodeURIComponent(provider.id)}/account`, { method: "DELETE", ...targetOf(provider) }).then(result => { revocation = result.revocation; return result; });
    try { if (await saved(work, false, valid)) toast(t(revocation === "pending" ? "doorSignedOutPending" : "doorSignedOut", { name })); } catch (error) { if (valid()) failed(error); }
  };
  const use = (server: LocalServer) => {
    if (!valid()) return;
    let paired: { name: string; models: string[] } | undefined;
    const work = api<Settings & { paired: { name: string; models: string[] } }>("/api/settings/machines", { method: "POST", json: { address: server.baseUrl, name: server.name } })
      .then(result => { paired = result.paired; return result; });
    void saved(work, false, valid).then(done => { if (done && paired) toast(t("machinePaired", { name: paired.name, count: paired.models.length })); }, error => { if (valid()) failed(error); });
  };
  const connectedRow = (provider: Provider) => {
    const name = connectionName(settings, provider, true);
    const replaceWithSignIn = provider.connectionId && provider.signIn && settings.providers.filter(entry => entry.id === provider.id).length === 1
      ? () => void startSignIn(provider) : undefined;
    // Decision 0090 (slice C, gate on): the name with its plan, then which one it is, one state and today's tokens.
    const lines = settings.modelChoice && !provider.adc ? statusLines(provider.label, stateText({ account: provider.account, status: provider.status, name }), todayText(today.get(connectionKey(provider)))) : null;
    const entry = provider.account ? row({ title: lines ? nameWithPlan(name, provider.plan) : name, description: lines ?? t(provider.account === "signInAgain" ? "doorSignInAgain" : "doorSignedIn"), testID: `provider-${provider.id}`,
      control: h("span", { className: "setting-controls" }, provider.account === "signInAgain" ? button(t("signIn"), `account-sign-in-${provider.id}`, () => startSignIn(provider)) : null,
        more(name, "provider-menu", () => [...renameItems(provider, valid),
          ...provider.connectionId ? [{ label: t("modelReconnect"), icon: "reload" as const, testID: "connection-reconnect", run: () => void startSignIn(provider) }] : [],
          { label: t("doorSignOut"), icon: "trash", testID: "provider-sign-out", destructive: true, run: () => void signOut(provider) }])) })
      : row({ title: lines ? nameWithPlan(name, provider.plan) : name, testID: `provider-${provider.id}`, description: lines ?? (provider.adc ? adcDescription(provider.adc) : t("providerConfigured")),
        control: provider.adc ? adcControl(provider, valid) : more(connectionName(settings, provider), "provider-menu", () => keyMenuItems(provider, valid, replaceWithSignIn)) });
    if (guarded) entry.dataset.provider = provider.id;
    if (provider.connectionId) entry.dataset.connectionId = provider.connectionId;
    return entry;
  };
  const connected = [...settings.providers.filter(provider => !provider.custom && (!settings.modelConnections || provider.connectionId) && (provider.account || keyHeld(provider))).map(connectedRow),
    ...served.machines.filter(machine => !settings.modelConnections || machine.connectionId).flatMap(machine => machineRows(machine, settings, valid, today))];
  const availableDoors = settings.providers.filter(provider => !settings.modelConnections || !provider.connectionId && !provider.configured && !provider.account);
  const accountRows = availableDoors.filter(provider => provider.signIn && !provider.account).sort((a, b) => accountRank(a) - accountRank(b)).map(provider => row({ title: accountName(provider), testID: `door-account-${provider.id}`,
    description: doorUses[provider.id] ? t(doorUses[provider.id]!) : null, control: button(t("signIn"), `door-sign-in-${provider.id}`, () => startSignIn(provider)) }));
  const keyRows = keyDoors.map(id => availableDoors.find(provider => provider.id === id)).filter((provider): provider is Provider => !!provider && !keyHeld(provider)).map(provider =>
    provider.id === "google" ? row({ title: provider.name, description: t("doorGeminiUses"), testID: "door-key-google", control: button(t("doorGetFreeKey"), "door-gemini", () => { if (valid()) openGeminiSheet({ done: refresh }); }) })
      : row({ title: provider.name, description: t("doorKeyUses"), testID: `door-key-${provider.id}`, control: button(t("addKey"), `provider-add-${provider.id}`, () => void addKey(provider, valid)) }));
  const others = availableDoors.filter(provider => !provider.custom && !provider.accountOnly && !keyDoors.includes(provider.id) && !keyHeld(provider));
  const moreRow = others.length ? h("button", { type: "button", className: "setting-row link-row", "data-testid": "door-more", onclick: () => { if (valid()) moreServices(others, valid); } },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, t("doorMore")), h("div", { className: "setting-description" }, t("doorMoreBody"))), icon("chevron", 16)) : null;
  const link = (href: string, name: string, label: StringKey, testID: string) =>
    h("a", { href, target: "_blank", rel: "noopener noreferrer", className: "link-button", "aria-label": t(label), "data-testid": testID }, name);
  const noneBody = (key: StringKey) => {
    const links: Record<string, Node> = { ollama: link("https://ollama.com/download", "Ollama", "doorGetOllama", "local-get-ollama"),
      lmstudio: link("https://lmstudio.ai", "LM Studio", "doorGetLMStudio", "local-get-lmstudio") };
    return h("span", {}, ...t(key, { ollama: "{ollama}", lmstudio: "{lmstudio}" }).split(/(\{\w+\})/).map(part => links[/^\{(\w+)\}$/.exec(part)?.[1] ?? ""] ?? part));
  };
  const modelList = (names: string[]) => `${names.slice(0, 3).join(locale === "zh-Hans" ? "、" : ", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`;
  let looks = 0;
  const computerGroup = (servers: LocalServer[] | null) => {
    const open = (servers ?? []).filter(server => !server.connected), none = servers !== null && !servers.length;
    const rows = servers === null ? [row({ title: t("doorLooking"), muted: true, testID: "local-looking" })]
      : open.length ? open.map(server => row({ title: server.name, testID: "local-server", description: `${t(here ? "doorFound" : "doorFoundDevice")} · ${modelList(server.models)}`,
        control: button(t("doorUse"), "local-use", () => use(server)) }))
        : none ? [row({ title: t("doorNoneTitle"), description: noneBody(here ? "doorNoneBody" : "doorNoneBodyDevice"), testID: "local-none",
          control: button(t("doorLookAgain"), "local-look-again", () => look()) })] : [];
    const node = group(t(here ? "doorComputer" : "doorComputerDevice"), ...rows,
      row({ title: t("doorAddress"), description: t("doorAddressBody"), testID: "local-address", control: button(t("add"), "machine-pair", () => void pairDialog(valid)) }));
    node.dataset.testid = "door-computer";
    return node;
  };
  let computer = computerGroup(null);
  const look = () => {
    const mine = ++looks, waiting = computerGroup(null), refocus = computer.contains(document.activeElement);
    computer.replaceWith(waiting); computer = waiting;
    void api<{ servers: LocalServer[] }>("/api/settings/local-servers").then(result => result.servers, () => [] as LocalServer[]).then(servers => {
      if (mine !== looks || !waiting.isConnected) return;
      const next = computerGroup(servers);
      waiting.replaceWith(next); computer = next;
      if (refocus) next.querySelector<HTMLElement>('[data-testid="local-look-again"]')?.focus({ preventScroll: true });
    });
  };
  const doorGroup = (title: string, testID: string, ...rows: (Node | null)[]) => {
    if (!rows.some(Boolean)) return null;
    const node = group(title, ...rows);
    node.dataset.testid = testID;
    return node;
  };
  const usageNode = settings.modelUsage ? usageLink(() => { usageFrom = "models"; void renderBody(); }) : null;
  swap(target, ...order(connected.length ? null : h("p", { className: "settings-intro", "data-testid": "doors-start" }, t("doorsStart")), defaults,
    connected.length ? group(t("doorsConnected"), ...connected, usageNode) : usageNode ? group(null, usageNode) : null,
    h("h3", { className: "doors-title", "data-testid": "doors-add" }, t("doorsAdd")),
    doorGroup(t("doorAccount"), "door-account", ...accountRows), doorGroup(t("doorKey"), "door-key", ...keyRows, moreRow),
    computer, group(t(rich ? "localFeaturesShort" : "localFeatures"), ...featureRowsOf(served.media, rich))));
  if (requestedConnection && settings.modelConnections) {
    const control = target.querySelector<HTMLElement>(`[data-connection-id="${CSS.escape(requestedConnection)}"] button`);
    requestedConnection = requestedProvider = undefined;
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "center" });
  } else if (requestedProvider) {
    const id = CSS.escape(requestedProvider);
    requestedProvider = undefined;
    const control = target.querySelector<HTMLElement>(`[data-testid="door-sign-in-${id}"], [data-testid="provider-add-${id}"], [data-provider="${id}"] button`);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "center" });
  }
  look();
}

async function models(target: HTMLElement, settings: Settings, live: () => boolean) {
  if (settings.modelUsage) {
    if (usageFrom !== null) return usageView(target, settings, live);
    heading(tabLabel("models"), false);
  }
  const guarded = museSettings();
  const valid = () => !guarded || body === target && !!dialog?.open && current === "models" && host.settings()?.profile.id === settings.profile.id && host.settings()?.contentEpoch === settings.contentEpoch;
  // Settings design: on rich pages the scope is a short footer line, not an intro paragraph.
  const rich = richSettings();
  const scope = () => h("p", { className: rich ? "settings-footnote" : "settings-intro", "data-testid": "models-scope" }, t(rich ? "modelsScopeShort" : "modelsScope", { host: settings.host.id }));
  const configured = settings.providers.some(provider => selectable(settings, provider));
  const missing = settings.modelConnections && settings.unavailableDefault;
  const description = missing ? `${unavailableName(missing)} · ${missing.modelId}. ${t("modelUnavailableBody")}`
    : settings.modelConnections && settings.defaultModel ? modelLabel(settings, settings.defaultModel, "", false) : t("defaultModelBody");
  const defaults = group(null, row({ title: t(settings.modelConnections ? "modelDefaultForNew" : "defaultModel"),
    description, testID: "default-model-row", control: configured
    ? host.modelSelect(settings.defaultModel, choice => {
      if (valid()) void saved(api("/api/settings/default-model", { method: "PUT", json: choice }), true, valid).then(applied => { if (applied) toast(t("saved")); }, error => { if (valid()) failed(error); });
    }, "default-model")
    : h("span", { className: "muted small" }, t(rich ? "modelsNoneYet" : "noDefault")) }),
    settings.features?.deviceContinuity && settings.defaultModel ? row({ title: t("deviceModelTitle"),
      testID: "device-model-readiness", description: t("deviceModelStatus", { name: modelLabel(settings, settings.defaultModel, t("noModels"), true), host: settings.host.id }) }) : null);
  // Nothing set up yet: one first step at the top that takes you to the list of AI services.
  const start = rich && !configured ? group(null, row({ title: t("modelsStartTitle"), description: t("modelsStartBody"), testID: "models-start",
    control: button(t("modelsStartAdd"), "models-start-add", () => {
      const first = target.querySelector<HTMLElement>('[data-testid^="provider-add-"]');
      first?.scrollIntoView({ block: "center" }); first?.focus({ preventScroll: true });
    }, "primary") })) : null;
  const providerRows = () => settings.providers.filter(provider => !provider.custom).map(provider => {
    const entry = row({ title: provider.name, testID: `provider-${provider.id}`,
    description: provider.adc ? adcDescription(provider.adc) : provider.configured ? t("providerConfigured") : t("keyNotSet"),
    control: provider.adc ? adcControl(provider, valid) : provider.configured ? more(provider.name, "provider-menu", () => keyMenuItems(provider, valid))
      : button(t("addKey"), `provider-add-${provider.id}`, () => void keyDialog(provider, valid)) });
    if (guarded) entry.dataset.provider = provider.id;
    return entry;
  });
  const providers = group(t(rich ? "aiServices" : "aiProviders"), ...providerRows());
  const providersRich = () => group(t("aiServices"), ...providerRows());
  const pair = rich ? row({ title: t("pairMachine"), description: t("pairMachineShort"), control: button(t("add"), "machine-pair", () => void pairDialog(valid)) })
    : h("div", { className: "setting-actions" }, h("button", { type: "button", className: "button secondary small", "data-testid": "machine-pair", onclick: () => void pairDialog(valid) },
      icon("plus", 16), h("span", {}, t("pairMachine"))));
  const usageGroup = settings.modelUsage ? group(null, usageLink(() => { usageFrom = "models"; void renderBody(); })) : null;
  const layout = (...groups: (Node | null)[]) => rich ? [start, ...groups, scope()] : [scope(), ...groups];
  // Decision 0082: on This iPhone, the app's sheet chooses the model (it has Apple's on-device model); no model servers or media features to show.
  if (settings.features?.phone) {
    const native = nativeShell();
    swap(target, group(null, row({ title: t("phoneModelTitle"), description: phoneModelLabel(settings), testID: "phone-model-row",
      control: native?.chooseModel ? button(t("phoneModelChange"), "phone-model-change", () => native.chooseModel!()) : null })),
    configured ? defaults : null, rich ? providersRich() : providers);
    return;
  }
  if (settings.providerSignIn) { await modelDoors(target, settings, live, valid, rich, defaults, scope); return; }
  if (!target.querySelector(".settings-group")) swap(target, ...layout(defaults, group(t("localMachines"), row({ title: "…", muted: true }), pair), providers, usageGroup));
  const served = await api<Served>("/api/settings/models");
  if (!live()) return;
  const machines = served.machines.flatMap(machine => machineRows(machine, settings, valid));
  const featureRows = featureRowsOf(served.media, rich);
  const empty = rich ? [] : [row({ title: t("noMachines"), description: t("noMachinesBody"), muted: true, testID: "machines-empty" })];
  swap(target, ...layout(defaults, group(t("localMachines"), ...(machines.length ? machines : empty), pair),
    group(t(rich ? "localFeaturesShort" : "localFeatures"), ...featureRows), rich ? providersRich() : providers, usageGroup));
}

type WorkspaceReview = { scope: RoutineScope; revision: string; name: string };
async function setupReview(current: (scope: RoutineScope) => boolean, edit?: { review: WorkspaceReview; name: string }) {
  const result = await api<{ review: WorkspaceReview }>("/api/settings/setup", {
    live: true, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000), ...edit ? { method: "PATCH", json: edit } : {},
  });
  const review = result?.review;
  if (!review?.scope || !current(review.scope) || !secretID(review.revision) || typeof review.name !== "string" || !review.name.trim() ||
      edit && (edit.name !== review.name || edit.review.revision === review.revision)) throw new Error(t("museReadFailed"));
  return review;
}

async function editWorkspace(target: HTMLElement, original: WorkspaceReview, current: (scope: RoutineScope) => boolean, live: () => boolean) {
  if (!live() || target.hasAttribute("data-name-edit")) return;
  target.setAttribute("data-name-edit", "");
  const field = h("input", { type: "text", className: "field", value: original.name, autocomplete: "off", maxLength: 60,
    "aria-label": t("profileName"), "data-testid": "profile-name" });
  let uncertain = false;
  try {
    const applied = await formDialog({ title: t("profileName"), testID: "profile-dialog", protectDraft: true, restoreFocus: live,
      content: h("label", { className: "stack" }, h("span", { className: "label" }, t("profileName")), field,
        h("small", {}, t("profileNameShared"))), confirm: () => t(uncertain ? "feedCheckRun" : "save"),
      submit: async () => {
        if (!live() || !current(original.scope)) throw new Error(t("settingsCallerChanged"));
        const name = field.value.trim();
        if (!name || name.length > 60 || !name.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(field.value)) throw new Error(t("profileNameInvalid"));
        if (uncertain) {
          const latest = await setupReview(current);
          if (latest.name !== name) throw new Error(t("profileNameChanged"));
          return;
        }
        if (name === original.name) return;
        try {
          const reply = await setupReview(current, { name, review: original });
          const latest = await setupReview(current);
          if (reply.revision !== latest.revision || latest.name !== name) throw new Error(t("profileNameChanged"));
        } catch (error) {
          if (error instanceof APIError && error.status === 409) throw new Error(t("profileNameChanged"));
          if (error instanceof APIError && error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
          uncertain = true;
          field.readOnly = true;
          throw new Error(t("pfDefaultSaveUnknown"));
        }
      } });
    if (live() && applied && current(original.scope)) toast(t("saved"));
  } finally {
    target.removeAttribute("data-name-edit");
    if (live()) void renderBody();
  }
}

async function profile(target: HTMLElement, settings: Settings, live: () => boolean) {
  const current = privateConnection() ? settingsScope("setupSettings") : undefined;
  const [memory, skills, reviewed] = await Promise.all([api<{ text: string }>("/api/settings/memory"),
    skillsContent({ live, refresh: () => refreshSettings("profile"), group: (title, rows) => group(title, ...rows) }),
    current ? setupReview(current) : undefined]);
  if (!skills || !live()) return;
  const preview = memory.text.trim().replace(/\s+/g, " ");
  const [actions, ...lists] = skills;
  swap(target, h("p", { className: "settings-intro", "data-testid": "workspace-scope" }, t("workspaceSettingsBody", { host: settings.host.id })), group(null,
    row({ title: t("profileName"), description: reviewed?.name ?? settings.profile.name, testID: "profile-name-row",
      control: button(t("edit"), "profile-edit", () => reviewed && current ? void editWorkspace(target, reviewed, current, live) :
        void formDialog({ title: t("profileName"), testID: "profile-dialog",
        fields: [{ name: "name", label: t("profileName"), value: settings.profile.name, testID: "profile-name", maxLength: 60 }],
        submit: async values => { await saved(api("/api/settings/profile", { method: "PUT", json: { name: values.name } })); toast(t("saved")); } })) }),
    row({ title: t("memory"), description: preview ? (preview.length > 140 ? `${preview.slice(0, 140)}…` : preview) : t("memoryEmpty"), testID: "memory-row",
      control: button(t("manage"), "memory-manage", () => void formDialog({ title: t("memory"), message: t("memoryBody"), testID: "memory-dialog",
        fields: [{ name: "text", label: t("memory"), kind: "textarea", rows: 12, value: memory.text, testID: "memory-input" }],
        submit: async values => { await api("/api/settings/memory", { method: "PUT", json: { text: values.text } }); toast(t("saved")); renderBody(); } })) }),
    // Rich pages: no rows that leave Settings (Memory is edited above, Skills open from Identity, Files are in Library).
    ...(host.reviewAvailable?.() && !richSettings() ? [linkRow(t("reviewTitle"), t("memoryManageIntro"), "#/memory", "settings-review")] : []),
    ...(richSettings() ? [] : [linkRow(t("files"), t("filesBody"), "#/files", "settings-files")]),
    row({ title: t("importConversation"), description: t("importConversationBody"), testID: "import-conversation-row",
      control: h("label", { className: "button secondary small file-button", "data-testid": "import-conversation" }, t("chooseFile"),
        h("input", { type: "file", accept: ".conversation,.chat", hidden: true, "data-testid": "import-conversation-input", onchange: (event: Event) => {
          const input = event.currentTarget as HTMLInputElement, file = input.files?.[0];
          input.value = "";
          if (file) host.importConversation(file);
        } })) })),
    group(t("skills"), h("p", { className: "settings-intro" }, t("skillsBody")), actions ?? null),
    ...lists);
}

async function security(target: HTMLElement, _settings: Settings, live: () => boolean) {
  const [listed, { approvals }] = await Promise.all([api<{ devices: Device[]; current: string }>("/api/devices"), api<{ approvals: Approval[] }>("/api/approvals")]);
  const devices = listed.devices.map(named), me = listed.current;
  if (!live()) return;
  const deviceRows = devices.map(device => row({ testID: "device-row",
    title: h("span", { className: "name-line" }, device.name, device.id === me ? tag(t("thisDevice")) : null),
    description: t("lastSeen", { time: device.lastSeenAt ? relativeTime(Date.parse(device.lastSeenAt)) : t("never") }),
    control: device.id === me || device.kind === "local" ? null : button(t("revoke"), "device-revoke", async () => {
      if (await ask({ title: t("revokeTitle", { name: device.name }), message: t("revokeBody"), confirm: t("revoke"), destructive: true, testID: "security-revoke-confirm" }) !== "confirm") return;
      await api(`/api/devices/${device.id}`, { method: "DELETE" }).then(() => renderBody(), failed);
    }) }));
  const approvalRows = approvals.length ? approvals.map(item => row({ testID: "approval-row",
    title: h("span", { className: "name-line" }, item.kind === "browser" ? t("browserSite") : hostText(item.label)),
    description: item.target, control: button(t("forget"), "approval-forget", async () => {
      await api(`/api/approvals/${encodeURIComponent(item.action)}`, { method: "DELETE" }).then(() => renderBody(), failed);
    }) })) : [row({ title: t("noApprovals"), muted: true })];
  swap(target, 
    h("p", { className: "settings-intro" }, t("deviceAccessScope")),
    group(t("devices"), ...deviceRows, h("div", { className: "setting-actions" }, button(t("pairDevice"), "pair-device", async () => {
      await pairFromSettings().then(() => renderBody(), failed);
    }))),
    h("div", { className: "setting-actions" }, h("button", { type: "button", className: "button danger-text", "data-testid": "sign-out", onclick: async () => {
      if (await ask({ title: t("signOutTitle"), message: t("signOutBody"), confirm: t("signOut"), destructive: true, testID: "security-signout-confirm" }) !== "confirm") return;
      await host.signOut().catch(failed);
    } }, t("signOut"))),
    group(t("approvalsTitle"), h("p", { className: "settings-intro" }, t("approvalsBody")), ...approvalRows,
      approvals.length > 1 ? h("div", { className: "setting-actions" }, button(t("forgetAll"), "forget-all", async () => {
        if (await ask({ title: t("forgetAllTitle"), message: t("forgetAllBody"), confirm: t("forgetAll"), destructive: true, testID: "security-forget-confirm" }) !== "confirm") return;
        await api("/api/approvals", { method: "DELETE" }).then(() => renderBody(), failed);
      })) : null));
}

function about(target: HTMLElement, settings: Settings) {
  swap(target, group(null,
    row({ title: t("hostName"), description: settings.host.id }),
    row({ title: t("version"), description: settings.host.version }),
    // Settings design (rich pages): the long folder path is a Copy action, not wrapped text.
    richSettings() ? row({ title: t("storage"), description: t("storageOnComputer"), testID: "about-storage",
      control: button(t("copy"), "about-storage-copy", () => void navigator.clipboard.writeText(settings.storage).then(() => toast(t("copied")), failed)) })
      : row({ title: t("storage"), description: settings.storage, mono: true })),
  group(null, drill(t("whatsNew"), "", () => openWhatsNew(), "whats-new-row")));
}

type PermissionAction = { id: string; label: string; default: string; policy: string | null; group?: string };
type Permissions = { default: string | null; builtIn: { policy: string | null; actions: PermissionAction[] }; services: { domain: string; name: string; policy: string | null }[] };
type PermissionView = { level: "root" } | { level: "builtin" } | { level: "group"; group: string } | { level: "service"; domain: string };
let permissionView: PermissionView = { level: "root" };
let serviceView: string | null = null;
let serviceQuery = "";
let summaries: Partial<Record<SettingsTab, string>> = {};
const permissionGroups: Record<string, string> = { conversation: "conversations", provider: "models", secret: "models", web: "web", watch: "web", schedule: "skills", skill: "skills", memory: "review", todo: "tasks", goal: "tasks", service: "services",
  repository: "repositories", app: "settings", library: "conversations", space: "conversations", feed: "conversations", idea: "conversations", identity: "settings" };
const actionGroups: Record<string, string> = { "ox.app.defaultModel": "models", "ox.app.setDefaultModel": "models", "ox.app.repositories": "repositories" };
const groupTitles: Record<string, () => string> = { conversations: () => t("groupConversations"), models: () => t("groupModels"), web: () => t("groupWeb"), skills: () => t("groupSkills"), tasks: () => t("todoTasks"), review: () => t("memory"),
  services: () => t("services"), repositories: () => t("repositories"), settings: () => t("groupAppSettings") };
const policyTitle = (policy: string | null) => policy === "ask" ? t("policyAsk") : policy === "allow" ? t("policyAllow") : policy === "block" ? t("policyBlock") : t("policyDefault");
const policyOptions = (): [string, string][] => [["", t("policyDefault")], ["ask", t("policyAsk")], ["allow", t("policyAllow")], ["block", t("policyBlock")]];

async function loadSummaries() {
  // Decision 0082: This iPhone lists none of these.
  if (host?.settings()?.features?.phone) { summaries = {}; return; }
  const [permissions, services, repositories] = await Promise.all([api<{ default: string | null }>("/api/permissions").catch(() => null),
    api<{ services: ServiceRow[] }>("/api/services").catch(() => null), api<{ repositories: RepositoryRow[] }>("/api/repositories").catch(() => null)]);
  summaries = {
    ...(permissions ? { permissions: policyTitle(permissions.default) } : {}),
    ...(services ? { services: String(services.services.filter(service => service.available).length) } : {}),
    ...(repositories ? { repositories: t("enabledCount", { count: repositories.repositories.filter(repository => repository.enabled).length }) } : {}),
  };
  for (const [id, text] of Object.entries(summaries)) dialog?.querySelectorAll(`[data-tab-value="${id}"]`).forEach(slot => { slot.textContent = text; });
}

function drill(title: string, value: string, open: () => void, testID: string) {
  return h("button", { type: "button", className: "setting-row link-row", "data-testid": testID, onclick: open },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, title)), value ? h("span", { className: "setting-value" }, value) : null, icon("chevron", 16));
}

function goBack() {
  if (usageFrom !== null && current === "models") { const from = usageFrom; usageFrom = null; if (from === "models") void renderBody(); else host.show(from); return; }
  if (current === "browser") return host.show(null);
  if (richSettings() && current === "data" && dataPage?.back()) return;
  if (richSettings() && (current === "websearch" || current === "shopping")) return host.show("browser");
  if (richSettings() && current === "voiceinput") return host.show("voice");
  if (current === "voice" && richSettings()) { if (voiceList) { voiceList = false; renderBody(); } else host.show(null); return; }
  if (current === "permissions" && permissionPage) { if (!permissionPage.back()) host.show(null); return; }
  if (current === "permissions" && permissionAdvanced && permissionView.level === "root") { permissionAdvanced = false; renderBody(); return; }
  if (current === "services" && connectorPage) { if (!connectorPage.back()) host.show(null); return; }
  if (current === "services" && serviceAdvanced && !serviceView) { serviceAdvanced = false; renderBody(); return; }
  if (current === "secrets" && passwordPage) { passwordPage.back(); return; }
  if (current === "secrets" && passwordAdvanced) { passwordAdvanced = false; renderBody(); return; }
  if (museSettings() && current === "security" && deviceView) { deviceView = null; renderBody(); return; }
  if (current && deferredTabs.includes(current) || museSettings() && advanced(current)) return host.show("general");
  if (current === "services" && serviceView) { serviceView = null; renderBody(); return; }
  const parent: PermissionView | null = current !== "permissions" || permissionView.level === "root" ? null : permissionView.level === "group" ? { level: "builtin" } : { level: "root" };
  if (!parent) return host.show(null);
  permissionView = parent;
  renderBody();
}

function heading(title: string, sub: boolean) {
  const element = dialog?.querySelector("#settings-title");
  if (element && element.textContent !== title) { element.textContent = title; if (body) body.scrollTop = 0; }
  dialog?.toggleAttribute("data-sub", sub);
}

// Folders now sit in Connectors; an old Settings → Folders link lands there.
async function museFolders() { host.show("services"); }

function browserOptions(tab: "browser" | "websearch" | "shopping", live: () => boolean) {
  const current = privateConnection() ? settingsScope("browserSettings") : undefined;
  return { live, refresh: () => refreshSettings(tab), current };
}

async function museWebSearch(target: HTMLElement, _settings: Settings, live: () => boolean) {
  heading(t("webSearch"), true);
  const page = await webSearchSettings(browserOptions("websearch", live));
  if (page && live()) swap(target, page);
}

async function museShopping(target: HTMLElement, _settings: Settings, live: () => boolean) {
  heading(t("shopStores"), true);
  const page = await shoppingSettings(browserOptions("shopping", live));
  if (page && live()) swap(target, page);
}

// Skills open from the agent's Identity as a sheet; an old Settings → Skills link opens that sheet.
async function museSkills() { host.close(); openSkillsSheet(); }

/** Rich pages: Muse's Settings → Browser, the Browser permission rules plus clearing the Host browser's cookies. */
async function museBrowser(target: HTMLElement, settings: Settings, live: () => boolean) {
  const rules = h("div", { className: "browser-permissions" });
  const clear = h("button", { type: "button", className: "button secondary", "data-testid": "browser-clear-cookies", onclick: async () => {
    if (await ask({ title: t("browserClearTitle"), message: t("browserClearBody"), confirm: t("browserClear"), destructive: true }) !== "confirm" || !live()) return;
    clear.disabled = true;
    try { await api("/api/browser-data/cookies", { method: "DELETE" }); if (live()) toast(t("browserCleared")); }
    catch (error) { failed(error); }
    finally { clear.disabled = false; }
  } }, t("browserClear"));
  const features = settings.features ?? {}, engine = h("span", { className: "setting-value", "data-testid": "browser-search-engine" });
  const web = richSettings() && features.webSearch ? h("section", { className: "permission-page permission-section browser-web" }, h("h3", {}, t("browserWeb")), h("div", { className: "permission-card" },
    h("button", { type: "button", className: "permission-row link-row", "data-testid": "browser-search", onclick: () => host.show("websearch") }, icon("search", 18),
      h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, t("webSearch")), h("small", {}, t("browserSearchBody"))), engine, icon("chevron", 14)),
    features.shopping ? h("button", { type: "button", className: "permission-row link-row", "data-testid": "browser-shopping", onclick: () => host.show("shopping") }, icon("dollar", 18),
      h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, t("shopStores")), h("small", {}, t("browserShoppingBody"))), icon("chevron", 14)) : null)) : null;
  if (web) {
    const options = browserOptions("browser", live);
    if (options.current) {
      web.setAttribute("data-checked-browser", "");
      engine.textContent = t("previewLoading");
    }
    void searchSummary(options).then(name => { if (live()) engine.textContent = name; },
      () => { if (live() && options.current) engine.textContent = t("browserChoiceUnavailable"); });
  }
  swap(target, h("div", { className: "browser-settings", "data-testid": "browser-settings" }, web, rules,
    h("section", { className: "permission-page permission-section browser-cookies" }, h("h3", {}, t("browserCookies")), h("div", { className: "permission-card" },
      h("div", { className: "permission-row" }, h("div", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, t("browserClearCookies")),
        h("small", {}, t("browserClearHint"))), clear)))));
  permissionPage = mountPermissions(rules, settings, { live, heading: () => heading(t("museBrowser"), false), advanced: () => {} }, { group: "connectors", object: "@browser" });
}

async function permissions(target: HTMLElement, _settings: Settings, live: () => boolean) {
  if (museSettings() && _settings.features?.permissions && !permissionAdvanced) {
    // A scheduled task's "View permissions" links straight to its rules: #/settings/permissions/scheduledTasks/<id>, and an app's to its own: …/computer/<app>
    const [, , group, object] = location.hash.replace(/^#\/?/, "").split("/");
    const start = requestedGroup ? { group: requestedGroup } :
      (group === "scheduledTasks" || group === "computer") && object ? { group, object: decodeURIComponent(object) } as const : undefined;
    requestedGroup = undefined;
    permissionPage = mountPermissions(target, _settings, { live, heading,
      advanced: () => { permissionAdvanced = true; permissionView = { level: "root" }; renderBody(); } }, start);
    return;
  }
  const view = permissionView;
  const advancedView = museSettings() && permissionAdvanced;
  if (advancedView && view.level === "root") heading(t("ppAdvanced"), true);
  const save = (scope: string, id: string | undefined, policy: string) => void api("/api/permissions", { method: "PUT", json: { scope, id, policy: policy || null } })
    .then(() => { renderBody(); void loadSummaries(); }, failed);
  const picker = (policy: string | null, label: string, testID: string, change: (value: string) => void) => choice(policyOptions(), policy ?? "", label, testID, change);
  const actionRow = (action: PermissionAction) => {
    const control = picker(action.policy, hostText(action.label), `permission-action-${action.id}`, value => save("action", action.id, value));
    if (action.id.startsWith("ox.watch.")) control.classList.add("watch-permission");
    return row({ title: hostText(action.label), description: t("defaultIs", { policy: policyTitle(action.default) }), testID: "permission-action", control });
  };
  if (view.level === "service") {
    const data = await api<{ name: string; policy: string | null; actions: PermissionAction[] }>(`/api/permissions/${encodeURIComponent(view.domain)}`);
    if (!live()) return;
    heading(data.name, true);
    swap(target, group(null, row({ title: t("allServiceActions"), testID: "permission-service-all", control: picker(data.policy, t("allServiceActions"), "permission-service-select", value => save("source", view.domain, value)) })),
      group(null, ...data.actions.map(actionRow)));
    return;
  }
  const data = await api<Permissions>("/api/permissions");
  if (!live()) return;
  const groupOf = (action: PermissionAction) => actionGroups[action.id] ?? permissionGroups[action.group ?? ""] ?? "settings";
  if (view.level === "group") {
    heading(groupTitles[view.group]?.() ?? view.group, true);
    swap(target, group(null, ...data.builtIn.actions.filter(action => groupOf(action) === view.group).map(actionRow)));
  } else if (view.level === "builtin") {
    const groups = Object.keys(groupTitles).filter(name => data.builtIn.actions.some(action => groupOf(action) === name));
    heading(t("builtIntoOx"), true);
    swap(target, group(null, row({ title: t("allBuiltIn"), testID: "permission-builtin-all", control: picker(data.builtIn.policy, t("allBuiltIn"), "permission-builtin-select", value => save("source", "ox", value)) })),
      group(null, ...groups.map(name => drill(groupTitles[name]!(), "", () => { permissionView = { level: "group", group: name }; renderBody(); }, "permission-group"))));
  } else {
    heading(advancedView ? t("ppAdvanced") : t("permissions"), advancedView);
    swap(target, h("p", { className: "settings-intro" }, t("permissionsBody")),
      group(null, row({ title: t("allActions"), testID: "permission-default", control: picker(data.default, t("allActions"), "permission-default-select", value => save("default", undefined, value)) })),
      group(null, drill(t("builtIntoOx"), policyTitle(data.builtIn.policy), () => { permissionView = { level: "builtin" }; renderBody(); }, "permission-builtin")),
      group(t("services"), ...data.services.map(service => drill(service.name, policyTitle(service.policy), () => { permissionView = { level: "service", domain: service.domain }; renderBody(); }, "permission-service"))));
  }
}

type ServiceDetail = { domain: string; kind: string; name: string; description: string; endpoint: string | null; saved: boolean; supportsLogin: boolean; attachData: "signedIn" | "remote";
  websiteDataOrigin?: string | null;
  repository: { id: string; name: string; kind: "bundled" | "local" | "git"; syncedAt: number | string | null };
  manage: { inspect: boolean; share: boolean; websiteData: boolean; removeServer: boolean; deleteLocal: boolean }; policy: string | null; attach: { id: string; policy: string | null };
  actions: { id: string; label: string; description: string; standard: boolean; authenticated: boolean; policy: string | null }[] };

function manageRow(title: string, testID: string, run: () => void, destructive = false) {
  return h("button", { type: "button", className: `setting-row link-row${destructive ? " destructive" : ""}`, "data-testid": testID, onclick: run },
    h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, title)), destructive ? null : icon("chevron", 16));
}

async function serviceDetail(target: HTMLElement, domain: string, live: () => boolean) {
  const settings = host.settings()!, guarded = museSettings();
  const valid = () => !guarded || body === target && !!dialog?.open && current === "services" && serviceView === domain
    && host.settings()?.host.id === settings.host.id && host.settings()?.profile.id === settings.profile.id && host.settings()?.contentEpoch === settings.contentEpoch;
  const path = `/api/services/${encodeURIComponent(domain)}`;
  const detail = await api<ServiceDetail>(path);
  if (!live()) return;
  heading(detail.name, true);
  const save = (scope: string, id: string, policy: string) => void api("/api/permissions", { method: "PUT", json: { scope, id, policy: policy || null } }).then(() => renderBody(), failed);
  const options = (inherit: string): [string, string][] => [["", inherit], ["ask", t("policyAsk")], ["allow", t("policyAllow")], ["block", t("policyBlock")]];
  const close = () => { if (valid()) { serviceView = null; renderBody(); } };
  const mutate = async (run: () => Promise<unknown>) => {
    if (!valid() || guarded && target.getAttribute("aria-busy") === "true") return;
    const controls = guarded ? [...target.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("button,select")] : [];
    const disabled = new Map(controls.map(control => [control, control.disabled]));
    const progress = guarded ? h("p", { className: "dialog-progress small", role: "status", "data-testid": "service-progress" }, t("dialogSubmitting")) : null;
    if (guarded) { target.inert = true; target.setAttribute("aria-busy", "true"); for (const control of controls) control.disabled = true; }
    if (progress) dialog?.querySelector(".settings-head h2")?.after(progress);
    try { await run(); } catch (error) { if (valid()) failed(error); }
    finally {
      if (guarded) { target.inert = false; target.removeAttribute("aria-busy"); for (const control of controls) control.disabled = disabled.get(control) === true; }
      progress?.remove();
    }
  };
  const confirm = async (title: string, message: string, label: string, run: () => Promise<unknown>) => {
    if (await ask({ title, message, confirm: label, destructive: true }) === "confirm" && valid()) await mutate(run);
  };
  const clearWebsite = () => {
    if (guarded && !detail.websiteDataOrigin) { failed(new Error(t("websiteDataScopeUnavailable"))); return; }
    void confirm(t("clearWebsiteTitle"), guarded ? t("clearWebsiteOriginBody", { origin: detail.websiteDataOrigin!, domain }) : t("clearWebsiteBody", { name: detail.name }), t("clearData"),
      () => api<{ cleared?: boolean }>(`${path}/website-data`, { method: "DELETE", ...(guarded ? { json: { expectedOrigin: detail.websiteDataOrigin } } : {}) }).catch(error => {
        if (guarded && !(error instanceof APIError)) throw new Error(t("websiteDataClearUnknown"));
        throw error;
      }).then(result => {
        if (guarded && result?.cleared !== true) throw new Error(t("websiteDataClearUnknown"));
        if (valid()) toast(t("websiteDataCleared"));
      }));
  };
  const synced = typeof detail.repository.syncedAt === "string" ? Date.parse(detail.repository.syncedAt) : detail.repository.syncedAt;
  const repositoryStatus = detail.repository.kind === "bundled" ? t("includedWithOx") : detail.repository.kind === "git" ? (synced ? t("syncedAt", { time: relativeTime(synced) }) : t("neverSynced")) : "";
  const chips = (action: ServiceDetail["actions"][number]) => [action.standard ? t("chipStandard") : "", action.authenticated ? t("chipAuthenticated") : ""].filter(Boolean)
    .map(text => h("span", { className: "tag subtle" }, text));
  const actionRows = detail.actions.map(action => row({ title: hostText(action.label), testID: "service-action",
    description: action.description || action.standard || action.authenticated ? h("span", { className: "service-action-meta" }, action.description ? h("span", {}, hostText(action.description)) : null, ...chips(action)) : null,
    control: action.standard ? null : choice(options(t("useServiceDefault")), action.policy ?? "", hostText(action.label), `service-action-${action.id}`, value => save("action", action.id, value)) }));
  const manage = [
    detail.manage.inspect ? manageRow(t("inspectServicePage"), "service-inspect", () => void api<{ page: { id: string } }>(`${path}/page`, { method: "POST" }).then(({ page }) => host.openPage(page.id), failed)) : null,
    detail.manage.share ? manageRow(t("shareService"), "service-share", () => void download(`${path}/package`, `${domain}.service`).catch(failed)) : null,
    detail.manage.websiteData ? manageRow(t("clearWebsiteData"), "service-clear-data", clearWebsite) : null,
    detail.manage.removeServer ? manageRow(t("removeMcpServer"), "service-remove-server", () => void confirm(t("removeMcpTitle"), t("removeMcpBody", { name: detail.name }), t("remove"),
      () => api(path, { method: "DELETE" }).then(close)), true) : null,
    detail.manage.deleteLocal ? manageRow(t("deleteLocalService"), "service-delete-local", () => void confirm(t("deleteLocalTitle"), t("deleteLocalBody"), t("delete"),
      () => api(path, { method: "DELETE" }).then(close)), true) : null,
  ].filter((item): item is HTMLButtonElement => !!item);
  swap(target,
    h("div", { className: "service-detail-head", "data-testid": "service-detail" }, avatar(detail.name, detail.domain),
      h("div", { className: "service-detail-title" }, h("div", { className: "row-name" }, detail.name), h("div", { className: "muted small" }, detail.domain)),
      h("div", { className: "button-row" },
        h("button", { type: "button", className: `button secondary small${detail.saved ? " pressed" : ""}`, "aria-pressed": String(detail.saved), "data-testid": "service-save",
          onclick: () => void mutate(() => api(`${path}/saved`, { method: "PUT", json: { saved: !detail.saved } }).then(() => { if (valid()) renderBody(); })) }, detail.saved ? t("serviceSaved") : t("serviceSave")),
        button(t("startConversation"), "service-start", () => host.startConversation(domain)),
        detail.supportsLogin ? button(t("signIn"), "service-sign-in", () => void api<{ page: { id: string } }>(`${path}/login`, { method: "POST" }).then(({ page }) => host.openPage(page.id), failed)) : null)),
    group(null, row({ title: detail.description || t("noDescription"), muted: !detail.description, testID: "service-description" })),
    group(t("serviceActions"),
      row({ title: t("serviceDefault"), testID: "service-default", control: choice(options(t("useGlobalDefault")), detail.policy ?? "", t("serviceDefault"), "service-default-select", value => save("source", domain, value)) }),
      row({ title: hostText("Attach to a conversation"), description: t(detail.attachData === "signedIn" ? "attachSignedIn" : "attachRemote"), testID: "service-attach-policy",
        control: choice(options(t("useServiceDefault")), detail.attach.policy ?? "", hostText("Attach to a conversation"), "service-attach-select", value => save("action", detail.attach.id, value)) }),
      ...(actionRows.length ? actionRows : [row({ title: t("noServiceActions"), muted: true, testID: "service-no-actions" })])),
    group(null, row({ title: detail.kind === "mcp" ? t("serviceEndpoint") : t("serviceDomain"), testID: "service-domain-row", control: h("span", { className: "setting-value" }, detail.endpoint ?? detail.domain) }),
      row({ title: t("serviceRepository"), description: repositoryStatus || null, testID: "service-repository-row",
        control: h("span", { className: "setting-value" }, detail.repository.kind === "git" ? detail.repository.name : detail.repository.kind === "bundled" ? t("builtIn") : t("localRepository")) })),
    ...(manage.length ? [group(null, ...manage)] : []));
}

async function services(target: HTMLElement, settings: Settings, live: () => boolean) {
  if (pendingAdvanced) { pendingAdvanced = false; serviceAdvanced = true; }
  if (museSettings() && !serviceAdvanced) {
    const initial = pendingConnector;
    pendingConnector = undefined;
    connectorPage = mountConnectors(target, settings, { live, heading, advanced: () => { serviceAdvanced = true; renderBody(); }, presentPage: id => host.presentPage(id), initial,
      ...(richSettings() && settings.features?.folders ? { extra: async () => {
        const current = privateConnection() ? settingsScope("connectorSettings") : undefined;
        const page = await foldersSettings({ live, current, refresh: () => connectorPage?.refresh(),
          deviceNames: () => api<{ devices: Device[] }>("/api/devices", { live: !!current }).then(listed => listed.devices.filter(device => device.kind !== "local").map(device => device.name)) });
        return page && h("section", { className: "connector-folders", "data-testid": "connector-folders" }, h("h3", { className: "connector-section-title" }, t("foldersOnMac")), page);
      } } : {}) });
    return;
  }
  if (serviceView) return serviceDetail(target, serviceView, live);
  const advancedView = museSettings() && serviceAdvanced;
  if (advancedView) heading(t("cnAdvanced"), true);
  const [list, repositories] = await Promise.all([api<{ services: ServiceRow[] }>("/api/services"), api<{ repositories: RepositoryRow[] }>("/api/repositories")]);
  if (!live()) return;
  heading(t(advancedView ? "cnAdvanced" : "services"), museSettings());
  const search = h("input", { className: "field search-field", type: "search", value: serviceQuery, placeholder: t("searchServices"), "aria-label": t("searchServices"),
    autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "service-search" });
  const lists = h("div", {});
  const actions = { openPage: (id: string) => host.openPage(id), refresh: () => renderBody(), open: (domain: string) => { serviceView = domain; renderBody(); } };
  const draw = () => {
    serviceQuery = search.value;
    const needle = search.value.trim().toLocaleLowerCase();
    const matches = list.services.filter(service => !needle || `${service.name} ${service.domain} ${service.description ?? ""}`.toLocaleLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
    const available = matches.filter(service => service.available), unavailable = matches.filter(service => !service.available);
    lists.replaceChildren(group(t("availableServices"), ...(available.length ? available.map(service => serviceRow(service, repositories.repositories, actions))
      : [row({ title: t("noServicesMatch"), muted: true, testID: "services-empty" })])),
      ...(unavailable.length ? [group(t("unavailableServices"), ...unavailable.map(service => serviceRow(service, repositories.repositories, actions)))] : []));
  };
  search.addEventListener("input", draw);
  draw();
  const input = h("input", { type: "file", accept: ".service", hidden: true, "data-testid": "import-service-input", onchange: async () => {
    const file = input.files?.[0];
    input.value = "";
    const domain = file ? await importServiceFile(file) : undefined;
    if (domain) { serviceView = domain; renderBody(); }
  } });
  const choose = button(t("chooseFile"), "import-service", () => { choose.focus({ preventScroll: true }); input.click(); });
  const importRow = row({ title: t("importService"), description: t("importServiceBody"), testID: "import-service-row", control: h("span", {}, choose, input) });
  swap(target, h("p", { className: "settings-intro" }, t("serviceConnectionScope")),
    h("div", { className: "settings-search" }, search), lists, group(null, importRow));
}

async function repositories(target: HTMLElement, _settings: Settings, live: () => boolean) {
  const { repositories: list } = await api<{ repositories: RepositoryRow[] }>("/api/repositories");
  if (!live()) return;
  const refresh = () => { renderBody(); void loadSummaries(); };
  swap(target, h("p", { className: "settings-intro" }, t("repositoriesBody")), group(null, ...list.map(repository => repositoryRow(repository, refresh))),
    group(null, connectRepositoryForm(refresh)));
}

async function browserExtensionsGroup(reload: () => void, checked = false) {
  const result = await api<{ extensions: { id: string; name: string; version: string; sites: string[]; permissions: string[] }[] }>("/api/browser-extensions",
    checked ? { live: true, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) } : {}).catch(() => undefined);
  if (!result || !Array.isArray(result.extensions)) return checked ? group(t("browserExtensions"),
    h("div", { "data-testid": "browser-extensions" }, h("p", { className: "form-error", role: "alert" }, t("museReadFailed")),
      button(t("museRetry"), "store-extensions-retry", reload))) : null;
  return group(t("browserExtensions"), h("div", { "data-testid": "browser-extensions" }, ...(result.extensions.length ? result.extensions.map(item => row({
    title: `${item.name} ${item.version}`, description: item.sites.length ? t("browserExtensionSites", { sites: item.sites.join(", ") }) : null, testID: `browser-extension-${item.id}`,
    control: button(t("remove"), `browser-extension-remove-${item.id}`, async () => {
      if (await ask({ title: t("browserExtensionRemoveTitle", { name: item.name }), message: t("browserExtensionRemoveBody"), confirm: t("remove"), destructive: true }) !== "confirm") return;
      await api(`/api/browser-extensions/${encodeURIComponent(item.id)}`, { method: "DELETE" }).then(reload, failed);
    }) })) : [h("p", { className: "settings-intro", "data-testid": "browser-extensions-empty" }, t("browserExtensionsEmpty"))])));
}

async function musePasswords(target: HTMLElement, settings: Settings, live: () => boolean) {
  const scoped = privateConnection() ? settingsScope("storeSettings") : undefined;
  const destination = scoped ? storeRequest : undefined;
  storeRequest = undefined;
  const recoveryKey = `ox.password-request.${settings.host.id}.${settings.profile.id}`;
  if (passwordRecoveryKey !== recoveryKey) { passwordRecovery = undefined; passwordRecoveryKey = recoveryKey; }
  const remember = (intent: PasswordIntent | undefined) => {
    passwordRecoveryKey = recoveryKey; passwordRecovery = intent;
    try {
      if (intent) sessionStorage.setItem(recoveryKey, JSON.stringify(intent));
      else sessionStorage.removeItem(recoveryKey);
    } catch {}
  };
  if (!passwordRecovery && settings.features?.secureStore === true) {
    try {
      const text = sessionStorage.getItem(recoveryKey);
      const saved = text && text.length <= 512 ? JSON.parse(text) as Record<string, unknown> : undefined;
      const safeID = (value: unknown) => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
      if (saved && safeID(saved.id) && safeID(saved.requestId) && ["add", "edit", "delete"].includes(String(saved.operation))
        && typeof saved.expectedRevision === "number" && Number.isSafeInteger(saved.expectedRevision)
        && (saved.operation === "add" ? saved.expectedRevision === 0 : saved.expectedRevision > 0)
        && Object.keys(saved).every(key => ["id", "requestId", "operation", "expectedRevision"].includes(key))) {
        passwordRecovery = { id: saved.id as string, requestId: saved.requestId as string, operation: saved.operation as PasswordIntent["operation"], expectedRevision: saved.expectedRevision };
      }
    } catch {}
  }
  let active = true, epoch = 0;
  let state: "loading" | "list" | "form" | "confirming" | "pending" | "error" | "unknown" = "loading";
  let clear = () => {};
  const currentView = (token = epoch) => active && live() && token === epoch && current === "secrets" && body === target;
  const title = () => heading(t("museCredentialsStore"), false);
  const privacy = () => h("p", { className: "muse-password-privacy", "data-testid": "muse-password-privacy" },
    t(richSettings() ? settings.features?.browserJobs === true ? "passwordPrivacyJobsPlain" : "passwordPrivacyPlain" : settings.features?.browserJobs === true ? "musePasswordPrivacyJobs" : "musePasswordPrivacy"));
  const advancedEntry = () => button(t("musePasswordAdvanced"), "muse-password-advanced", () => {
    clear(); passwordAdvanced = true; renderBody();
  }, "ghost");
  const intro = (enabled: boolean) => h("div", { className: "muse-password-intro" },
    h("p", { className: "settings-intro" }, t("musePasswordIntro")),
    h("button", { type: "button", className: "button primary small", disabled: !enabled || !!passwordRecovery, "data-testid": "muse-password-add",
      onclick: () => form(null) }, t("add")));
  const message = (text: string, testID: string, alert = false) => h("p", { className: alert ? "form-error" : "muted small",
    role: alert ? "alert" : "status", "data-testid": testID }, text);
  const recovery = () => passwordRecovery ? h("div", { className: "muse-password-recovery", "data-testid": "muse-password-unknown" },
    message(t("musePasswordUnknown"), "muse-password-recovery-message", true),
    button(t("musePasswordVerify"), "muse-password-verify", () => void verify())) : null;
  const backToList = (status?: string) => {
    clear(); epoch++; title(); state = "loading";
    void load(status);
  };
  const matches = (proof: PasswordProof, intent: PasswordIntent) => proof?.receipt?.requestId === intent.requestId && proof.receipt.id === intent.id
    && proof.receipt.operation === intent.operation && proof.receipt.expectedRevision === intent.expectedRevision
    && Number.isSafeInteger(proof.receipt.revision) && proof.receipt.revision > 0;
  const committed = (proof: PasswordProof, intent: PasswordIntent) => matches(proof, intent) && proof.outcome === "committed"
    && (intent.operation === "delete" ? proof.password === null : proof.password?.id === intent.id && proof.password.revision === proof.receipt!.revision);
  const resolve = (proof: PasswordProof, intent: PasswordIntent) => {
    if (!matches(proof, intent) || !["committed", "superseded", "deleted"].includes(proof.outcome)) return false;
    if (proof.outcome === "committed" && !committed(proof, intent)) return false;
    if (passwordRecoveryKey === recoveryKey && passwordRecovery?.requestId === intent.requestId) remember(undefined);
    return true;
  };
  const unknown = (text = t("musePasswordUnknown")) => {
    clear(); epoch++; state = "unknown"; heading(t("museCredentialsStore"), true);
    dialog?.setAttribute("data-password-view", "recovery");
    swap(target, message(text, "muse-password-unknown", true),
      h("div", { className: "button-row" }, button(t("musePasswordVerify"), "muse-password-verify", () => void verify()),
        button(t("close"), "muse-password-cancel", () => backToList())), privacy());
  };
  const verifiedMessage = (proof: PasswordProof, intent: PasswordIntent) => committed(proof, intent)
    ? t(intent.operation === "add" ? "musePasswordAdded" : intent.operation === "edit" ? "musePasswordUpdated" : "musePasswordDeleted")
    : t("musePasswordSuperseded");
  async function verify() {
    const intent = passwordRecovery;
    if (!intent || !currentView()) return;
    const token = ++epoch;
    const control = target.querySelector<HTMLButtonElement>('[data-testid="muse-password-verify"]');
    if (control) control.disabled = true;
    try {
      const proof = await api<PasswordProof>(`/api/passwords/requests/${intent.requestId}`);
      const found = resolve(proof, intent);
      if (!currentView(token)) return;
      if (found) { toast(verifiedMessage(proof, intent)); backToList(verifiedMessage(proof, intent)); }
      else unknown(t("musePasswordUnconfirmed"));
    } catch {
      if (currentView(token)) unknown(t("musePasswordVerifyUnavailable"));
    }
  }
  async function submit(intent: PasswordIntent, json: object, error?: HTMLElement, busy?: (value: boolean) => void) {
    remember(intent);
    state = "pending";
    const token = ++epoch;
    busy?.(true);
    if (error) error.hidden = true;
    if (intent.operation === "delete") swap(target, message(t("musePasswordDeleting"), "muse-password-pending"), message(t("musePasswordPending"), "muse-password-pending-note"), privacy());
    try {
      const proof = await api<PasswordProof>(intent.operation === "add" ? "/api/passwords" : `/api/passwords/${intent.id}`,
        { method: intent.operation === "add" ? "POST" : intent.operation === "edit" ? "PATCH" : "DELETE", json });
      const found = proof.inputApplied === true && proof.replayed === false && resolve(proof, intent);
      if (!currentView(token)) return;
      if (found) { toast(verifiedMessage(proof, intent)); backToList(verifiedMessage(proof, intent)); }
      else unknown();
    } catch (failure) {
      const known = failure instanceof APIError && (failure.status < 500 || ["write_failed", "store_full", "storage_invalid", "storage_unavailable", "storage_changed"].includes(failure.code ?? ""));
      if (known && passwordRecoveryKey === recoveryKey && passwordRecovery?.requestId === intent.requestId) remember(undefined);
      if (!currentView(token)) return;
      if (!known) { unknown(); return; }
      busy?.(false);
      const text = hostText(failure.message);
      if (error) {
        state = failure.status === 409 || failure.status === 404 ? "error" : "form";
        error.textContent = text; error.hidden = false; error.focus();
        if (state === "error") {
          target.querySelector<HTMLButtonElement>('[data-testid="muse-password-submit"]')!.disabled = true;
          error.append(h("br"), button(t("musePasswordRefresh"), "muse-password-refresh", () => backToList()));
        }
      } else {
        state = "error";
        swap(target, message(text, "muse-password-error", true), button(t("musePasswordRefresh"), "muse-password-refresh", () => backToList()), privacy(), advancedEntry());
      }
    }
  }
  async function remove(entry: PasswordRow) {
    if (state !== "list" || passwordRecovery || !currentView()) return;
    state = "confirming";
    const token = ++epoch;
    const answer = await ask({ title: t("musePasswordDeleteTitle", { site: entry.site }), message: t("deleteSecretBody"), confirm: t("delete"), destructive: true });
    if (!currentView(token)) return;
    if (answer !== "confirm") { state = "list"; return; }
    const intent: PasswordIntent = { id: entry.id, requestId: crypto.randomUUID(), operation: "delete", expectedRevision: entry.revision };
    await submit(intent, { requestId: intent.requestId, expectedRevision: entry.revision, confirm: true });
  }
  function form(entry: PasswordRow | null) {
    if (!currentView() || passwordRecovery) return;
    clear(); epoch++; state = "form"; heading(t("museCredentialsStore"), true);
    dialog?.setAttribute("data-password-view", "form");
    const id = entry?.id ?? crypto.randomUUID();
    const input = (field: string, label: string, type = "text") => h("input", { id: `muse-password-${field}`, className: "field", type, "aria-label": label,
      autocomplete: type === "password" ? "new-password" : "off", autocapitalize: "off", spellcheck: "false", "data-testid": `muse-password-${field}`,
      ...(field === "url" ? { inputmode: "url" } : {}), placeholder: entry ? t("musePasswordKeep") : "" });
    const url = input("url", t("musePasswordURL")), username = input("username", t("musePasswordUsername")), password = input("password", t("musePasswordLabel"), "password");
    const controls = [url, username, password];
    clear = () => { for (const control of controls) control.value = ""; password.type = "password"; };
    const show = h("button", { type: "button", className: "icon-button muse-password-show", "aria-label": t("musePasswordShow"), "aria-pressed": "false", "data-testid": "muse-password-show",
      onclick: () => {
        const shown = password.type === "password"; password.type = shown ? "text" : "password";
        show.setAttribute("aria-pressed", String(shown)); show.setAttribute("aria-label", t(shown ? "musePasswordHide" : "musePasswordShow"));
      } }, icon("eye", 18));
    const error = h("p", { className: "form-error", role: "alert", tabindex: "-1", hidden: true, "data-testid": "muse-password-error" });
    const save = h("button", { type: "submit", className: "button primary", "data-testid": "muse-password-submit" }, t(entry ? "save" : "add"));
    const cancel = button(t("cancel"), "muse-password-cancel", () => backToList());
    const pendingNote = h("p", { className: "muted small", role: "status", hidden: true, "data-testid": "muse-password-pending-note" }, t("musePasswordPending"));
    const canSubmit = () => entry ? controls.some(control => control.value !== "") : !!url.value.trim() && !!username.value.trim() && !!password.value;
    const updateValidity = () => { if (state === "form") save.disabled = !canSubmit(); };
    for (const control of controls) control.addEventListener("input", updateValidity);
    updateValidity();
    const busy = (pending: boolean) => {
      for (const control of controls) control.disabled = pending;
      show.disabled = pending; save.disabled = pending || !canSubmit();
      save.textContent = t(pending && state === "pending" ? "musePasswordSaving" : entry ? "save" : "add");
      cancel.textContent = t(pending && state === "pending" ? "close" : "cancel");
      pendingNote.hidden = !pending || state !== "pending";
    };
    const field = (name: string, label: string, control: Node) => row({ title: h("label", { for: `muse-password-${name}` }, label), control, testID: `muse-password-field-${name}` });
    const editor = h("form", { className: "muse-password-form", novalidate: true, autocomplete: "off", "data-testid": "muse-password-form",
      onsubmit: async (event: Event) => {
        event.preventDefault();
        if (state !== "form" || !currentView()) return;
        if (entry) {
          state = "confirming"; busy(true);
          const token = ++epoch;
          const answer = await ask({ title: t("musePasswordReplaceTitle"), message: t("musePasswordReplaceBody", { site: entry.site }),
            confirm: t("musePasswordReplace"), destructive: true });
          if (!currentView(token)) return;
          if (answer !== "confirm") { state = "form"; busy(false); save.focus({ preventScroll: true }); return; }
        }
        const intent: PasswordIntent = { id, requestId: crypto.randomUUID(), operation: entry ? "edit" : "add", expectedRevision: entry?.revision ?? 0 };
        await submit(intent, { requestId: intent.requestId, ...(entry ? { expectedRevision: entry.revision, confirm: true } : { id }),
          url: url.value, username: username.value, password: password.value }, error, busy);
      } },
    h("div", { className: "settings-card muse-password-fields" }, field("url", t("musePasswordURL"), url), field("username", t("musePasswordUsername"), username),
      field("password", t("musePasswordLabel"), h("div", { className: "muse-password-input" }, password, show))),
    error, h("div", { className: "dialog-actions muse-password-actions" }, cancel, save), pendingNote,
    entry ? message(t("musePasswordEditHint", { site: entry.site }), "muse-password-edit-hint") : null, entry ? privacy() : null);
    swap(target, editor); url.focus();
  }
  async function load(status?: string, request?: StoreRequest) {
    const token = ++epoch;
    state = "loading"; title(); dialog?.setAttribute("data-password-view", "list");
    swap(target, intro(false), group(t("musePasswords"), message(t("musePasswordLoading"), "muse-password-loading")), recovery(), privacy(), advancedEntry());
    try {
      if (settings.features?.secureStore !== true) throw new APIError(503, t("musePasswordUnavailable"));
      const [result, agent] = await Promise.all([scoped
        ? api<PasswordList>("/api/passwords?review=1", { live: true, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000) })
        : api<PasswordList>("/api/passwords"),
        !scoped && settings.features?.macUnlock === true ? api<ComputerUseStatus>("/api/computer/agent").catch(() => null) : null]);
      if (!currentView(token)) return;
      if (result.available !== true || !Array.isArray(result.passwords)) throw new APIError(503, t("musePasswordUnavailable"));
      if (scoped && (!result.scope || !scoped(result.scope) || !["off", "none", "saved", "unavailable"].includes(result.macLogin ?? "") ||
          result.passwords.length > 500 || new Set(result.passwords.map(item => item.id)).size !== result.passwords.length ||
          !result.passwords.every(validWebsite))) throw new Error(t("musePasswordUnavailable"));
      const extensions = scoped && !settings.features?.browserJobs ? null : await browserExtensionsGroup(() => void load(), !!scoped);
      if (!currentView(token)) return;
      if (scoped && (!result.scope || !scoped(result.scope))) throw new Error(t("musePasswordUnavailable"));
      state = "list";
      const hostName = scoped ? result.macLogin === "saved" && settings.features?.macUnlock ? settings.host.id : null
        : agent?.unlock?.saved ? agent.name : null;
      const website = typeof request === "object" && result.passwords.find(item => item.id === request.id && item.revision === request.revision);
      // Decision 0058: the Mac's login password lives in the Mac's Keychain, kept by the OpenOx app; it's listed here so it can be removed.
      const thisMac = hostName ? row({ title: t("passwordsThisMac", { host: hostName }), description: t("passwordsThisMacBody"), testID: "muse-password-this-mac",
        control: button(t("unlockRemove"), "muse-password-this-mac-remove", () => { void removeMacPassword(hostName).then(done => { if (done) void load(); }); }) }) :
        scoped && result.macLogin === "unavailable" ? message(t("storeMacUnavailable"), "store-mac-unavailable") : null;
      swap(target, intro(true), typeof request === "object" && !website ? message(t("storeRowChanged"), "store-row-changed", true) : null,
        group(t("musePasswords"), thisMac,
        h("div", { "data-testid": "muse-passwords", className: scoped && result.passwords.length ? "settings-card store-websites" : "" }, ...(result.passwords.length ? result.passwords.map(entry => {
          const actions = more(entry.site, "muse-password-menu", () => [
            { label: t("edit"), icon: "pencil", testID: "muse-password-edit", run: () => form(entry) },
            { label: t("delete"), icon: "trash", testID: "muse-password-delete", destructive: true, run: () => void remove(entry) },
          ]);
          actions.disabled = !!passwordRecovery;
          return row({ title: scoped ? h("span", { className: "store-origin", translate: "no" }, icon("globe", 16), h("bdi", {}, entry.site)) : entry.site,
            description: entry.connectedServices ? t("musePasswordConnections", { count: entry.connectedServices }) : null,
            testID: `muse-password-${entry.id}`, control: actions });
        }) : [message(t("musePasswordEmpty"), "muse-password-empty")]))), extensions,
      recovery(), status ? message(status, "muse-password-status") : null, privacy(), advancedEntry());
      if (!request || passwordRecovery || pendingSettingsVerification(settings)) return;
      if (request === "add") form(null);
      else if (request === "advanced") { passwordAdvanced = true; renderBody(); }
      else if (request === "extensions") target.querySelector('[data-testid="browser-extensions"]')?.scrollIntoView({ block: "center" });
      else if (website) {
        const trigger = target.querySelector<HTMLElement>(`[data-testid="muse-password-${website.id}"] [data-testid="muse-password-menu"]`);
        trigger?.scrollIntoView({ block: "center" });
        trigger?.focus({ preventScroll: true });
      }
    } catch (failure) {
      if (!currentView(token)) return;
      state = "error";
      swap(target, intro(false), message(awayLine(failure) ?? hostText(failure instanceof Error ? failure.message : t("musePasswordUnavailable")), "muse-password-error", true),
        button(t("museRetry"), "muse-password-retry", () => void load()), recovery(), privacy(), advancedEntry());
    }
  }
  passwordPage = { target, busy: () => state === "form" || state === "confirming" || state === "pending" || state === "unknown" || !!target.querySelector("form"),
    refresh: () => { if (state === "list") void load(); },
    back: () => state === "list" || state === "loading" ? host.show(null) : backToList(), dispose: () => { active = false; epoch++; clear(); } };
  await load(undefined, destination);
}

function validWebsite(item: PasswordRow) {
  if (!secretID(item?.id) || !Number.isSafeInteger(item.revision) || item.revision <= 0 ||
      !Number.isSafeInteger(item.connectedServices) || item.connectedServices < 0 || typeof item.site !== "string" || item.site.length > 256) return false;
  try {
    const url = new URL(item.site);
    return (url.protocol === "https:" || url.protocol === "http:") && item.site === url.origin;
  } catch { return false; }
}

async function secrets(target: HTMLElement, settings: Settings, live: () => boolean) {
  if (museSettings() && !passwordAdvanced) return musePasswords(target, settings, live);
  const guarded = museSettings();
  const valid = () => !guarded || body === target && !!dialog?.open && current === "secrets" && passwordAdvanced
    && host.settings()?.host.id === settings.host.id && host.settings()?.profile.id === settings.profile.id && host.settings()?.contentEpoch === settings.contentEpoch;
  if (guarded) heading(t("musePasswordAdvanced"), true);
  const { secrets: list, requests } = await api<{ secrets: SecretRow[]; requests?: boolean }>("/api/secrets");
  if (!live()) return;
  const scope = guarded ? `ox.secrets.request.${settings.host.id}.${settings.profile.id}` : undefined;
  const pending = scope ? restoreSecret(scope) : undefined;
  const tracked = guarded && requests === true ? scope : undefined;
  const add = button(t("addSecret"), "secret-add", () => void secretDialog(null, valid, tracked));
  add.disabled = !!pending;
  swap(target, h("p", { className: "settings-intro" }, t("secretsBody")),
    pending ? h("div", { className: "stack", "data-testid": "secret-recovery" },
      h("p", { className: "form-error", role: "status" }, t("secretUnknown")),
      button(t("musePasswordVerify"), "secret-verify", () => void secretDialog(null, valid, scope, pending))) : null,
    group(null, ...(list.length ? list.map(secret => row({ title: secret.name || secret.key, description: [secret.key, secret.fields.join(", ")].join(" · "), testID: "secret-row",
      control: pending ? null : more(secret.name || secret.key, "secret-menu", () => [
        { label: t("edit"), icon: "pencil", testID: "secret-edit", run: () => void secretDialog(secret, valid, tracked) },
        { label: t("delete"), icon: "trash", destructive: true, testID: "secret-delete", run: async () => {
          if (await ask({ title: t("deleteSecretTitle", { name: secret.name || secret.key }), message: t("deleteSecretBody"), confirm: t("delete"), destructive: true }) !== "confirm") return;
          await api(`/api/secrets/${encodeURIComponent(secret.key)}`, { method: "DELETE" }).then(() => renderBody(), failed);
        } },
      ]) })) : [row({ title: t("noSecrets"), muted: true, testID: "secrets-empty" })]),
      h("div", { className: "setting-actions" }, add)));
}

async function secretDialog(secret: SecretRow | null, live: () => boolean, scope?: string, recovery?: SecretIntent) {
  const guarded = museSettings();
  let intent = recovery;
  const text = (testID: string, label: string, value = "", extra: Record<string, string | boolean> = {}) => h("input", { className: "field", value, "aria-label": label, autocomplete: "off",
    autocapitalize: "off", spellcheck: "false", "data-testid": testID, ...extra });
  const key = text("secret-key", t("secretKey"), recovery?.key ?? secret?.key ?? "", secret || recovery ? { disabled: true } : { placeholder: "github-token" });
  const name = text("secret-name", t("displayName"), secret?.name ?? "");
  const fields = h("div", { className: "secret-fields" });
  const addField = (field = "") => {
    const line: HTMLElement = h("div", { className: "secret-field" }, text("secret-field-name", t("fieldName"), field, { placeholder: t("fieldName") }),
      text("secret-field-value", t("fieldValue"), "", { type: "password", autocomplete: "new-password", placeholder: secret && field ? t("valueUnchanged") : t("fieldValue") }),
      h("button", { type: "button", className: "icon-button", "aria-label": t("removeField"), title: t("removeField"), onclick: () => line.remove() }, icon("close", 16)));
    fields.append(line);
  };
  for (const field of secret?.fields ?? ["value"]) addField(field);
  const label = (title: string, control: Node) => h("label", { className: "stack" }, h("span", { className: "label" }, title), control);
  const inputs = h("fieldset", { className: "secret-form", style: "border:0;padding:0;margin:0;min-width:0", disabled: !!intent },
    label(t("secretKey"), key), ...(!recovery ? [label(t("displayName"), name), h("span", { className: "label" }, t("fields")), fields,
      h("button", { type: "button", className: "button ghost small", "data-testid": "secret-add-field", onclick: () => addField() }, icon("plus", 16), t("addField"))] : []));
  const note = h("p", { className: "muted small", hidden: !intent, "data-testid": "secret-recovery-note" }, t("secretReadOnly"));
  const content = h("div", { className: "secret-form" }, inputs, note);
  const matches = (proof: SecretProof, pending: SecretIntent) => proof?.receipt?.requestId === pending.requestId && proof.receipt.key === pending.key
    && proof.receipt.operation === pending.operation && proof.receipt.expectedId === pending.expectedId && proof.receipt.expectedRevision === pending.expectedRevision
    && secretID(proof.receipt.id) && Number.isSafeInteger(proof.receipt.revision) && proof.receipt.revision === pending.expectedRevision + 1
    && (proof.outcome === "committed" ? proof.secret?.key === pending.key && proof.secret.id === proof.receipt.id && proof.secret.revision === proof.receipt.revision
      : proof.outcome === "deleted" ? proof.secret === null : proof.outcome === "superseded" && proof.secret?.key === pending.key);
  await formDialog({ title: t(recovery ? "secretCheckTitle" : secret ? "editSecret" : "addSecret"), testID: "secret-dialog",
    message: t(recovery ? "secretUnknown" : secret ? "secretEditBody" : "secretAddBody"),
    content, restoreFocus: live, confirm: () => intent ? t("musePasswordVerify") : t("save"),
    submit: async () => {
      if (!live()) throw new Error(t("settingsCallerChanged"));
      if (intent && scope) {
        let proof: SecretProof;
        try { proof = await api<SecretProof>(`/api/secrets/requests/${intent.requestId}`); }
        catch { if (live()) throw new Error(t("secretVerifyUnavailable")); return; }
        if (!live()) return;
        if (proof?.outcome === "unconfirmed") throw new Error(t("secretUnconfirmed"));
        if (!matches(proof, intent)) throw new Error(t("secretVerifyUnavailable"));
        rememberSecret(scope);
        if (live()) toast(t(proof.outcome === "committed" ? "saved" : proof.outcome === "deleted" ? "secretDeleted" : "secretSuperseded"));
        return;
      }
      const values = Object.fromEntries([...fields.querySelectorAll(".secret-field")].map(line => {
        const [field, value] = line.querySelectorAll("input");
        return [field!.value.trim(), value!.value];
      }));
      const controls = guarded ? [...content.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input,button")] : [];
      const disabled = new Map(controls.map(control => [control, control.disabled]));
      for (const control of controls) control.disabled = true;
      if (scope) {
        intent = { key: secret?.key ?? key.value.trim(), requestId: crypto.randomUUID(), operation: secret ? "edit" : "add",
          expectedId: secret?.id ?? null, expectedRevision: secret?.revision ?? 0 };
        rememberSecret(scope, intent);
      }
      try {
        const proof = await api<SecretProof>(secret ? `/api/secrets/${encodeURIComponent(secret.key)}` : "/api/secrets", { method: secret ? "PUT" : "POST",
          json: { name: name.value.trim(), fields: values, ...(secret ? {} : { key: key.value.trim() }),
            ...(intent ? { requestId: intent.requestId, expectedId: intent.expectedId, expectedRevision: intent.expectedRevision } : {}) } });
        if (scope && intent) {
          if (proof.inputApplied !== true || proof.replayed !== false || proof.outcome !== "committed" || !matches(proof, intent)) throw new Error(t("secretUnknown"));
          rememberSecret(scope); intent = undefined;
        }
      } catch (failure) {
        if (scope && failure instanceof APIError && (failure.status < 500 || ["write_failed", "store_full", "storage_invalid", "storage_unavailable", "storage_changed"].includes(failure.code ?? ""))) {
          rememberSecret(scope); intent = undefined;
        }
        if (live()) throw intent ? new Error(t("secretUnknown")) : failure;
      } finally {
        for (const control of controls) control.disabled = disabled.get(control) === true;
        inputs.disabled = !!intent; note.hidden = !intent;
      }
      if (!live()) return;
      toast(t("saved"));
      if (!scope) renderBody();
    } });
  for (const control of content.querySelectorAll<HTMLInputElement>("input")) control.value = "";
  if (scope && live()) renderBody();
}
