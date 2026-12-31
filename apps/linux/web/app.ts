import { explain, needsModelChange, reachOf, runFix } from "./explain";
import { ConnectionMonitor, HostAwayError, isNetworkError, type Power, type ProbeKind } from "./connection";
import { connectionCard, interruptionLine, renderPill, say, type ConnectionEnv } from "./connection-ui";
import { h, icon, loader, type IconName } from "./dom";
import { closeOpen, copyText, markdown, patchMarkdown, type Resolve } from "./markdown";
import { firstRun } from "./onboarding";
import { modelLabel, openModelPicker } from "./model-picker";
import { connectionIssue, connectionName, offered, providerFor, recentChoices, sameConnection, selectable, unavailableName } from "./model-selection";
import { awayActive, awayAvailable, awayBack, awayBanner, awayCardBlock, awayOpen, awaySend, awaySpaceBanner, awayState, drawAwayLine, onAwayChange, reportAway, type AwaySpace } from "./away";
import { clearForegroundNotices, closeReadNotifications, dropOfflinePage, keepOfflinePage, showForegroundNotices, syncPush, watchNotificationClicks } from "./notifications";
import { fileEmbed, fileIcon, fileURL, openFile, openSearchFile, refreshNeedsHost, saveFile, sayNeedsHost } from "./file-viewer";
import { applyLanguage, fileSize, hostText, inLanguage, languagePreference, locale, region, spacedLatin, t, type StringKey } from "./i18n";
import { api, APIError, ask, hostConsole, nativeShell, deferRefreshWhileDialogOpen, download, failed, formDialog, menu, onUnauthorized, placeToasts, relativeTime, returnFocus, setContentEpoch, toast, type MenuItem } from "./client";
import { failedMethod, keptRead, pausePageReads, pendingPagePaint, readOnly, retireWorkspaceViews, setReadOnly, sheet, watchConnection, writingToHost, type ReadOnly } from "./client";
import { actionSheet, buildNamed, hostUpdate, missedReads, missedSince, nativeUpload, noteHostBuild, onPhone, pageBuild, setLighterViews, uploadFile, type NativeFile, type NativeShell } from "./client";
import { phoneKit } from "./overlay-kit";
import { avatar, cachedSchedules, cachedSkills, editSchedule, importServiceFile, loadSchedules, loadSkills, openSkillDetails, renderSchedules, scheduleCard, skillCard, type PageHost } from "./capabilities";
import { applyMuseAccent, applyTheme, clearSignOutCheck, closeSettings, focusModelConnection, museSettingsTabs, richSettingsTabs, openSettings, refreshSettings, settingsOpen, settingsTab, settingsTabs, showAdvancedServices, type Device, type ModelChoice, type Settings,
  pendingSettingsVerification, reflowSettings, settingsHeading, showConnector, workspaceAppearance, type SettingsHost, type SettingsTab, type Provider } from "./settings";
import { answeredCard, answerNote, approvalCard, formCard, messageTo, pageHandoffCard, pageItem, refreshSignIns, takeBack, whatIsAllowed, type Covers, type PageCard, type PromptContext, type PromptKind } from "./prompts";
import { closeViewerIn, isPageOpen, openViewer, pagesChanged, refreshOpenPages, retireViewerHandoff, type MuseViewer } from "./viewer";
import { mountBrowserPanel, mountComputerView, type BrowserPanel } from "./browser-panel";
import { openProductPanel } from "./product-panel";
import { mountRunCard, type RunCard } from "./run-card";
import { openChangesSheet } from "./changes-sheet";
import { refreshReviewCards, reviewCardItem, reviewCardKey, type ReviewCardItem, type ReviewHost } from "./review-card";
let browserPanel: BrowserPanel | undefined, computerView: BrowserPanel | undefined;
/** Decision 0103: the Run card below the chat's header, for the commands the agent runs. */
let runCard: RunCard | undefined;
let computerDismissed = false;
// Like Muse, the agent column belongs to chat: leaving chat parks an open column and returning restores it.
let parkedAgent: AgentTab | null = null;
const agentAllowed = () => !museMode() || state.route.name === "chat" && !contextRoute();
function parkAgent() {
  if (!museMode() || !state.paired) return;
  if (!agentAllowed()) { if (state.agent) { parkedAgent = state.agent; showAgentPanel(null, false); } }
  else if (parkedAgent && !state.agent) { const tab = parkedAgent; parkedAgent = null; showAgentPanel(tab, false); }
}
const chatID = () => state.route.name === "chat" ? state.route.id : null;
function showComputer() {
  if (!museMode() || !wide.matches || state.settings?.features?.browserJobs !== true) return;
  if (state.agent) remountComputer();
  else if (!computerDismissed && !presenceMode()) showAgentPanel("activity", false);
  else if (!computerDismissed && state.settings?.features?.richPages && !richPill()) void openForLivePage();
}
// Rich pages with presence: like Muse, the column opens to the live screen while the assistant is working with a page in this chat.
// Rich pages: Muse's browser view; browsers the owner started here open in control, the agent's open to watch with Take over.
const ownBrowsers = new Set<string>();
const museViewer = (control: boolean): MuseViewer => ({ control, checked: state.settings?.features?.nativeBrowserTasks === true,
  agentName: () => museAgentName(museHost), avatar: () => avatarURL(museHost),
  busy: id => state.conversations.find(chat => chat.id === id)?.busy ?? false,
  stop: id => void api(`/api/conversations/${id}/stop`, { method: "POST" }).then(() => scheduleView(), failed) });
function mountChatBrowser(id: number, header: HTMLElement) {
  if (richPill()) browserPanel = mountBrowserPanel(main!, header, id, undefined, { stop: () => void stop(), open: page => openViewer(page, undefined, undefined, true, { muse: museViewer(ownBrowsers.has(page)) }) });
  else if (!(museMode() && wide.matches)) browserPanel = mountBrowserPanel(main!, header, id);
}
function mountChatRunCard(id: number, header: HTMLElement) {
  runCard?.dispose();
  // Decision 0113: a review card's Ran line opens the commands only while they are its request's own; when that changes the line is drawn again in place (not the card: the person may be writing in it).
  runCard = mountRunCard(main!, header, id, { stop: () => void stop(), changes: runChangesOn(), held: () => { if (reviewCardOn()) refreshReviewCards(document); }, review: reviewCardOn });
}
const richPill = () => museMode() && presenceMode() && !!state.settings?.features?.richPages && state.settings.features.browserJobs === true;
let livePageCheck = false, busyChecked: number | null = null;
async function openForLivePage() {
  const id = chatID();
  if (id === null || livePageCheck || state.agent || computerDismissed || !wide.matches || state.view?.summary.id !== id || !state.view.busy) return;
  livePageCheck = true;
  try {
    const { pages } = await api<{ pages: { conversationId: number | null; owner: string }[] }>(`/api/pages?conversation=${id}`).catch(() => ({ pages: [] }));
    if (chatID() !== id || state.agent || computerDismissed || !wide.matches || !state.view?.busy) return;
    if (pages.some(page => page.conversationId === id && page.owner.startsWith(`browser:${id}`))) showAgentPanel("activity", false);
  } finally { livePageCheck = false; }
}
import { awaitingWords, moveWords } from "./dictation";
import { localSpeech } from "./local-speech";
import { cancelDictation, canDictate, canSpeak, dictating, dictationButton, forgetSpeech, loadMedia, readAloudButton, stopVoicePreview } from "./voice";
import { closeTalk, interruptTalk, openTalk, talkAvailable } from "./talk";
import { closeNoticeDetails, closePersonalView, loadNotices, loadPersonalSummary, openNoticeDetails, personalTimeline, refreshNoticeDetails, renderPersonal, validNotice, type PersonalSummary } from "./personal-agent";
import { closeReviewView, loadReviewSummary, memoryHash, renderReview, type MemoryTab, type ReviewSummary } from "./review";
import { closeAutomationsView, loadWatchSummary, renderAutomations, type WatchSummary } from "./automations";
import { closeHomeView, renderHome } from "./personal-home";
import { avatarURL, closeMuseAgent, initMuseNav, museAgent, museAgentKnown, museAgentName, museRail, museRailMenu, remountComputer, switchMuseAgentTab, openMuseSearch, refreshMuseAgent, refreshMuseConnection, refreshMuseMemory, shortcuts, type AgentTab, type MuseHost } from "./muse";
import { closeGoalsView, refreshGoals, renderGoals } from "./goals";
import { askTerminalTabs, closeDesktopView, desktopAway, renderDesktop, saveMacPassword, unlockFromHere, type ComputerUseStatus } from "./desktop";
import { closeComputerPage, refreshComputerPage, renderComputerPage } from "./computer-page";
import { copyTime, dropFile, keepFile, keptFile, keptFilesSize, copyOn, hasKeptFile, keptFiles, keptNamed, offlineShell, offlineStart, openCopy, queuedFilesLimit, setCopyEnabled, wipeCopy } from "./offline-copy";
import { answerFullCopy, copyPreview, endPreview, fullCopyAnswer, keepCopyNow, offerFullCopy, previewCopy, setFastOpenHint } from "./offline-copy";
import { copyHolds, onCopyWiped, readWaiting, savedChatTime, waitingStore, writeWaiting } from "./offline-copy";
import { answerDelete, cardKeeps, cardNotesShown, cardsKeptIn, chatAgain, chatDeleteAsks, chatDeleteWaits, chatEditsClear, chatsAgain, chatsQueued, chatWaiting, deleteAsksLine, editsAsking, editsClearForSignOut, editsOn, editsReady,
  editsWaiting, flushEdits, onEditsChanged, setEditsEnabled, showEditsLater, showingChat } from "./offline-edits";
import { copyCatchUp, copyChanged, keepCurrent, resumeCopyRereads } from "./offline-copy";
import { checkCopiedFiles, copyFiles, copyReached, fillCopy } from "./offline-copy";
import { keepSpacePages, keptPagesOffered, knownSpaces } from "./offline-copy";
import { keptMachine, keptViewerOpen, keptWhen } from "./kept-pages";
import { useKeptArtwork } from "./space-icon";
import { askingReadiness, heardReadiness, onReadiness, phoneLine, readiness, runsOn, setReadiness, whereLine, whereState, type Readiness } from "./always-on";
import { phoneCardItem, phoneCardKey, renderPhoneSetup, type PhoneCardHost, type PhoneCardItem } from "./phone-cards";
import { combineCardItem, combineCardKey, combineForkOf, combineOn, fromLabel, importedTitle, type CombineCardItem, type CombineHost, type ImportedFrom } from "./combine";
import { closeLibraryView, isLibrarySection, libraryHash, portableSpaceActive, refreshLibrary, renderLibrary, renderLibrarySidebar, renderSpace, spaceHash, type LibrarySection } from "./library";
import { closeDiscoveryView, forgetFeedGeneration, pendingFeedGeneration, refreshDiscovery, renderDiscovery } from "./discovery";
import { appHeader, arrange as arrangeTabs, desktopRail, haptic, localPlacement, openChatMenu, pagePlacement, plusSheet, removablePages, renderSidebar as renderShellSidebar, slideAway, spaceMoves, swipeSidebar, trackInput, updateTabbar, type Arrangement, type ShellHost, type Where } from "./app-shell";
import { mountConnectors } from "./connectors";
import { closePressMenu, pressMessages } from "./message-press";
import type { InboxNotice, ProactiveConversation, Space } from "@openox/agent/linux";
import { noticeConversationID } from "../../../packages/agent/src/adapters/linux/notice-target";
import { clearSearchHighlight, closeMuseSearch, highlightSearch } from "./search";
import type { SearchTarget } from "../src/search-contract";
import { clearMessageActions, closeMessageMenus, messageControls, messageMoreButton, updateMessageControls, type MessageActionHost } from "./message-actions";
import { retainedInputKind, type MessageActionsView, type MessageRef, type MessageSource, type MessageTarget, type RetainedTurn, type RerunReceipt, type SubmissionProof, type TurnChoice } from "../../../packages/agent/src/adapters/linux/message-actions-contract";

type Summary = { id: number; title: string; model: ModelChoice | null; createdAt: number; lastActivity: number | null; unread: boolean; favorite: boolean; busy: boolean; temporary?: boolean; background?: boolean; recallOff?: boolean; mainChat?: boolean;
  /** Decision 0113: a review card of this chat still asks. */
  review?: true;
  /** Decision 0062. */
  archived?: boolean;
  /** Decision 0083: the device an import brought it from, while the import can be undone. */
  from?: ImportedFrom };
type Kind = { type: string; [key: string]: unknown };
type Block = { id: string; createdAt: number; kind: Kind };
type Prompt = { id: string; prompt: string; options: string[]; handedOff?: true };
type View = { summary: Summary; blocks: Block[]; busy: boolean; pendingPrompt?: Prompt; follow: { label: string; message: string }[]; error: string | null; messageActions?: MessageActionsView; proactive?: ProactiveConversation;
  /** Decision 0302: the language of the person's messages, if they tell. */ language?: "zh" | "en";
  /** Decision 0307: the cards of work beside this chat, by the name of its task. The chat goes on meanwhile. */ background?: { name: string; block: { id: string; kind: Kind } }[];
  /** Decision 0303 (gate on): the permissions to write without a card, in this chat and in every one. */
  allowed?: string[];
  modelIssue?: string; modelChanged?: boolean; queueTarget?: string;
  /** Decision 0098: what the person sent while the chat worked, oldest first; `held` after a stop. Decision 0120: `steer` is meant for the run. */ queued?: { id: string; text: string; files: string[]; at: number; held?: true; steer?: true; manual?: true }[];
  /** Decision 0120: the chat works on the person's own request, so a message can go to the run. */ steerable?: true;
  /** Decision 0099: when the request now working began (epoch ms), if the Host started it. */ runStartedAt?: number };
type Entry = { path: string; name: string; kind: "file" | "directory"; size: number; modified: number };
/** `quiet`: not listed among the steps; `label`: what it is called there, if not by its purpose (decision 0302). */
type Invocation = { id: string; name: string; purpose: string; quiet?: true; label?: string; args: { source?: string; path?: string; from?: string }; outcome: Record<string, { _0?: unknown }> };
type WorkbenchRoute = { name: "library"; section: LibrarySection } | { name: "space"; id: string } | { name: "goals" | "feed" | "ideas"; id: string | null };
type Route = { name: "chat"; id: number | null; main?: true; space?: WorkbenchRoute; discussion?: WorkbenchRoute } | WorkbenchRoute | { name: "list" | "home" }
  | { name: "files"; path: string } | { name: "schedules"; change?: string } | { name: "review"; id: string | null; tab: MemoryTab }
  | { name: "todos" | "inbox" | "automations"; id: string | null } | { name: "desktop" } | { name: "computer"; pair?: true } | { name: "connectors" };
type FollowNote = { id?: string; seenAt?: number; summaryZh?: string; button?: string; buttonZh?: string; busy?: boolean; kind: string; reason?: string; message?: string; text?: string; name?: string; host?: string; schedule?: string; at?: number; quiet?: number; summary?: string; chat?: number; url?: string;
  section?: string; domain?: string; provider?: string; connectionId?: string;
  /** Decision 0100: a pause at the limit (`cause`, what was used and what the limit was) and a run cut short (`at` is when it was last seen working). */
  cause?: string; steps?: number; workedMs?: number; limitMs?: number; limitSteps?: number };
type Item = { text?: string; /** Decision 0302: the Host's own line where no reply came. */ silent?: true; ref?: string; source?: string; progress?: string; page?: PageCard; downloadedText?: string; followThrough?: FollowNote; skillNote?: SkillNoteItem;
  /** Decision 0082 (12b): This iPhone's card after a reply. */
  phoneCard?: PhoneCardItem; combineCard?: CombineCardItem;
  /** Decision 0113: the card a finished coding request leaves, with the person's answer. */
  reviewCard?: ReviewCardItem;
  /** Decision 0304: what the request did with skills, told with its reply. */
  skills?: { changes: SkillsUsed[]; language?: "zh" | "en" };
  /** Decision 0312: the task a reply of the background came from, or that the assistant found it by itself; `opens`: the chat with all of it. */
  beside?: { name?: string; schedule?: string; found?: true }; opens?: number };
type SkillsUsed = { change: "used" | "created" | "updated"; names: string[] };
/** Decision 0072: a skill learned or updated from this chat. */
type SkillNoteItem = { change: "learned" | "updated"; name: string; title: string; entry: number; undone: boolean };
type Trace = { entries: { kind: string; invocation?: Invocation; reasoning?: { id: string; text: string; ref?: string }; card?: Block; note?: FollowNote; said?: { id: string; text: string; source?: string } }[]; completedAt?: number };
type StreamEvent = { id: number; ref: string; kind: string; offset: number; delta: string; final?: boolean };
type LiveText = { text: string; shown: number; kind: string; final?: boolean };
type ServiceItem = { domain: string; name: string; available: boolean; attached?: boolean; saved?: boolean };

const roots = new Set(["app", "MEMORY.md", "skills", "repositories", "mounts", "files", "artifacts", "conversations", "history", "chats", "tmp"]);
const appPath = (path: string) => /^\/*app(\/|$)/.test(path);
const imageExtensions = /\.(png|jpe?g|gif|webp|svg)$/i;
const audioExtensions = /\.(wav|mp3|m4a|aac|ogg|opus|flac)$/i;
const videoExtensions = /\.(mp4|mov|webm)$/i;
const thumbnailLimit = 2 * 1024 * 1024;
const app = document.getElementById("app")!;
const originalTitle = document.title;
const openingPanel = app.querySelector<HTMLElement>(".workspace-opening");
const wide = window.matchMedia("(min-width: 900px)");
const spaciousChat = window.matchMedia("(min-width: 1280px)");
let automaticAgentPanel = false;
const touch = window.matchMedia("(pointer: coarse)");
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
const railWidth = matchMedia("(min-width: 768px)");
const listWidth = matchMedia("(min-width: 1024px)");
const mentionPattern = /(?:^|[\s\u3000-\u9fff\uff00-\uffef])@([^\s@]{0,40})$/;
const state = {
  paired: false,
  deviceID: "",
  settings: null as Settings | null,
  conversations: [] as Summary[],
  conversationsStatus: "loading" as "loading" | "ready" | "failed",
  unavailableChats: new Set<number>(),
  route: { name: "chat", id: null } as Route,
  view: null as View | null,
  draftModel: null as ModelChoice | null,
  draftModels: new Map<string, ModelChoice>(),
  drafts: new Map<string, string>(),
  untouchedSpaceStarter: false,
  attachments: [] as { path: string; name: string }[],
  uploading: 0,
  uploads: new Map<object, HTMLElement>(),
  expanded: new Set<string>(),
  optimistic: null as { id: number; text: string; files: string[]; users: number; afterEntry?: number; skill?: { name: string; argument: string }; element?: HTMLElement } | null,
  online: true,
  sending: false,
  unconfirmedSends: new Map<string, string>(),
  drawer: false,
  collapsed: localStorage.getItem("ox.sidebar") === "collapsed",
  search: "",
  pendingServices: [] as string[],
  editing: null as { conversation: number; entry: number } | null,
  temporaryDraft: false,
  personal: null as PersonalSummary | null,
  personalError: false,
  review: null as ReviewSummary | null,
  reviewError: false,
  watches: null as WatchSummary | null,
  mainChatID: null as number | null,
  agent: null as AgentTab | null,
  attachmentDrafts: new Map<string, { path: string; name: string }[]>(),
  replyDrafts: new Map<string, MessageRef>(),
  editBackup: null as { conversation: number; text: string; attachments: { path: string; name: string }[]; reply?: MessageRef } | null,
  pinnedSpaces: [] as Space[],
  mainSpaceTabs: [] as Space[],
  pinnedError: false,
};
const museMode = () => state.settings?.features?.museParity === true;
/** Decision 0074: one status at a time. */
const clearStatus = () => appShell() && state.settings?.features?.clearStatus === true;
/** Decision 0076: a card the person hands back can wait across requests. */
const handoffs = () => clearStatus() && state.settings?.features?.handoffs === true;
/** Decision 0098: a message sent while the chat works waits in line (kept by the Host) and goes next. */
const sendWhileWorking = () => clearStatus() && state.settings?.features?.sendWhileWorking === true;
/** Decision 0120: a message sent while the chat works can go to the run, to be read at its next step. */
const steerRun = () => sendWhileWorking() && state.settings?.features?.steerRun === true;
const promptClarity = () => clearStatus() && state.settings?.features?.promptClarity === true;
const startsRequest = (block: Block) => block.kind.run === "scheduled" || block.kind.type === "userText" && !(block.kind.steer === true && promptClarity());
/** Decision 0099: the status line names a command and says for how long the request has worked. */
const runSignals = () => clearStatus() && state.settings?.features?.runSignals === true;
/** Decision 0103: a bar below the header for the commands the agent runs, and a sheet with what each printed. */
const runCardOn = () => runSignals() && state.settings?.features?.runCard === true;
/** Decision 0108: the Run card's "Changed N files" button and the sheet of what changed in a git folder. */
const runChangesOn = () => runCardOn() && state.settings?.features?.runChanges === true;
/** Decision 0113: the review card a finished coding request leaves in its chat (with the card hidden when the Host's gate is off, as for the combine card). */
const reviewCardOn = () => runChangesOn() && state.settings?.features?.reviewCard === true;
/** Decision 0115: an approved review card offers Keep on main (the Host's gate, which needs the review card's). */
const reviewKeepOn = () => reviewCardOn() && state.settings?.features?.reviewKeep === true;
/** Decision 0113 (§3): the question card is made for a phone: long labels wrap and every button is 44 points high. */
const codingAskOn = () => state.settings?.features?.codingAsk === true;
/** Decision 0056: the Muse app shell (tab bar, one sidebar, glass header). */
const appShell = () => museMode() && state.settings?.features?.appShell === true && state.settings.features.richPages === true;
const uiPolish = () => appShell() && state.settings?.features?.uiPolish === true;
const focusedComposer = () => uiPolish() && promptClarity();
const safeSpace = () => appShell() && state.settings?.features?.safeSpace === true;
const continuity = () => appShell() && state.settings?.features?.deviceContinuity === true;
const desktopShell = () => appShell() && state.settings?.features?.desktopShell === true && finePointer.matches && railWidth.matches && !awaySpace() && !contextRoute();
const sidebarColumn = () => desktopShell() ? listWidth.matches && (state.route.name === "chat" || state.route.name === "library") : wide.matches;
/** Decision 0080: where OpenOx runs and whether it keeps working while the person is away. */
const alwaysOn = () => appShell() && state.settings?.features?.alwaysOn === true;
async function loadReadiness() {
  if (!alwaysOn()) { setReadiness(null); return; }
  // An answer older than a change the stream brought meanwhile isn't shown over it.
  const answer = askingReadiness();
  try { answer(await api<Readiness>("/api/computer/readiness")); } catch {}
}
/** Decision 0049: the L1 Desktop page, with OPENOX_REMOTE_CONTROL. */
const desktopAvailable = () => museMode() && state.settings?.features?.remoteControl === true;
/** Decision 0054: with OPENOX_COMPUTER_PAGE the Computer page takes the Desktop page's place in the navigation. */
const computerPageAvailable = () => museMode() && state.settings?.features?.computerPage === true;
/** Decision 0082 (12b): on This iPhone the Computer tab is "Set up a computer", with none of a computer's sections. */
const phoneComputer = () => museMode() && state.settings?.features?.phone === true;
let desktopControlRequested = false;
const chatAttention = () => museMode() && state.settings?.features?.chatAttention === true;
type NoticeProblem = { message: string; uncertain: boolean; ids: string[]; checking?: boolean };
const noticeProblems = new Map<number, NoticeProblem>();
let attentionEpoch = 0;
let events: EventSource | undefined;
let main: HTMLElement | undefined;
let sidebar: HTMLElement | undefined;
let transcriptRoot: HTMLElement | undefined;
let composerRefs: { textarea: HTMLTextAreaElement; send: HTMLButtonElement; attach: HTMLButtonElement; chips: HTMLElement; follow: HTMLElement; services: HTMLElement; picker: HTMLElement; reply: HTMLElement; after: HTMLButtonElement; afterRow: HTMLElement; modelWarning: HTMLElement | null; inputWarning: HTMLElement | null;
  addMic(): void } | undefined;
let workbench: { element: HTMLElement; route: WorkbenchRoute } | undefined;
let searchAnchor: { id: number; source: string; query: string; reference: string; hash: string; release: () => void; failed: boolean;
  load?(): Promise<View>; back?(): void; /** What a sent reply answers. */ quoted?: true } | undefined;
let searchFrame = 0;
function clearSearchAnchor() {
  const previous = searchAnchor;
  searchAnchor = undefined; cancelAnimationFrame(searchFrame); searchFrame = 0; clearSearchHighlight(); previous?.release();
}
function applySearchAnchor() {
  const current = searchAnchor;
  if (!current || current.failed || shownId() !== current.id || searchFrame) return;
  searchFrame = requestAnimationFrame(() => {
    searchFrame = 0;
    if (searchAnchor !== current || shownId() !== current.id) return;
    const target = transcriptRoot?.querySelector<HTMLElement>(`[data-search-source="${CSS.escape(current.source)}"]`);
    const details = target?.querySelector<HTMLDetailsElement>("details.generation-request");
    if (details) details.open = true;
    const surface = details?.querySelector<HTMLElement>(".generation-original") ?? target?.querySelector<HTMLElement>(".bubble,[data-testid=skill-argument],.message-text") ?? target;
    if (!surface) return;
    clearSearchHighlight(); const range = highlightSearch(surface, current.query);
    const scroller = transcriptRoot?.parentElement;
    if (!scroller) return;
    anchor = null; pendingScroll = false; atEnd = false;
    if (spacer) spacer.style.height = "0px";
    scroller.scrollTop = Math.max(0, (range?.getBoundingClientRect().top ?? surface.getBoundingClientRect().top)
      - scroller.getBoundingClientRect().top + scroller.scrollTop - 48);
    surface.focus({ preventScroll: true }); updateJump();
  });
}
const contextRoute = () => state.route.name === "chat" ? state.route.space ?? state.route.discussion : undefined;
const isWorkbench = (route: Route): route is WorkbenchRoute => ["library", "space", "goals", "feed", "ideas"].includes(route.name);
let temporaryID: number | null = null;
/** Every temporary chat this page had: nothing written in one is kept on this device. */
const temporaries = new Set<string>();
let serviceCatalog: ServiceItem[] = [];
let attachedServices: ServiceItem[] = [];
let attachedFor: number | null = null;
let servicesRequest = 0;
let pickerIndex = 0, pickerQuery: string | null = null, pickerDismissed: string | null = null;
const blockCache = new Map<string, { signature: string; element: HTMLElement; content?: string }>();
/** Decision 0107 (2d-1): replies drawn this time with a part held for the Space's page kept in it (see `agentContent`): drawn again at the next draw. */
const keptHeld = new Set<string>();
const PENDING = -1;
const live = new Map<string, LiveText>();
const waiting = new Map<string, StreamEvent[]>();
const viewCache = new Map<number, View>();
let liveConversation: number | null = null;
let revealing = 0;
let anchor: { id: number; users: number } | null = null;
/** Decision 0061 (L5): the chat whose reply the list follows, until the question sent reaches the top. */
let replyFollow: number | null = null;
/** Decision 0061 (L5): the reply is in only when a view asked for after the Host took the message says the chat isn't busy; one asked for before (a chat still
 * loading as the person sent) says so too. Views are numbered as they're asked for; this is the last number asked for when the Host took it (none yet: ∞). */
let replyAccepted = Number.POSITIVE_INFINITY, viewRequests = 0;
const viewRequested = new WeakMap<View, number>();
let atEnd = false;
/** Decision 0061 (L6): the furthest down the list has come since OpenOx last put it somewhere (following the newest message). A move up from there, however slow,
 * is the person's, unless the list has changed size since: the keyboard going down or a rotation makes the browser move it (while it follows, the list has no
 * scroll anchoring, so nothing else does). */
let placedTop = 0, placedSize = "";
/** Decision 0061 (L6): the person moved the list up from the newest message (a finger, a wheel or trackpad, keys or the scroll bar). Until they're back at its very
 * end, or ask for it (↓, a send), nothing moves the list for them, however near the end they stopped. */
let leftEnd = false;
/** Decision 0061 (L6): a finger is on the list. Nothing moves the list under it: a slow drag moves less than a point at a time, and a move would fight the finger. */
let touchingList = false;
/** On a phone, a waiting card going away (answered here or elsewhere) while the list is at its newest message keeps the list there for what the agent does
 * next: WebKit can move the list as the card is replaced, or report a position the list had a moment ago after a redraw, which isn't the person's move. It
 * lasts until the person touches or moves the list, or a second after the request ends. `pendingIn`: the chat whose last redraw showed a card waiting. */
let answerPin = false, pendingIn: number | undefined, answerPinTimer: ReturnType<typeof setTimeout> | undefined, resyncTimer: ReturnType<typeof setTimeout> | undefined, resyncTries = 0, waitingKey = "";
const unpinAnswer = () => { answerPin = false; clearTimeout(answerPinTimer); answerPinTimer = undefined; };
/** Where the list stood at its newest message in the last 3 seconds: WebKit on the iPhone reports such older positions after the page has moved the list. */
let endPositions: { top: number; at: number }[] = [];
function noteEnd(top: number) {
  const now = performance.now();
  endPositions = [...endPositions.filter(item => now - item.at < 3_000 && Math.abs(item.top - top) >= 1), { top, at: now }];
}
const wasAtEnd = (top: number) => endPositions.some(item => Math.abs(item.top - top) < 1.5 && performance.now() - item.at < 3_000);
/** Decision 0061 (L6): when a finger last left the list after moving it (its momentum carries on for a moment). */
let swipedAt = Number.NEGATIVE_INFINITY, touchMoved = false;
/** Decision 0061 (L6): whether the person can be moving the list. With a pointer that scrolls (a wheel, keys, the scroll bar) any move can be theirs; with only a
 * finger (iPhone), only while it's on the list or just after it swiped. The iPhone also reports a list's earlier positions after OpenOx has moved it, which
 * mustn't count as the person scrolling up. */
const fingerOnly = matchMedia("(hover: none) and (pointer: coarse)");
const personScrolls = () => !fingerOnly.matches || touchingList || performance.now() - swipedAt < 1_000;
let pendingScroll = false;
let revealFrom = Number.POSITIVE_INFINITY;
let spacer: HTMLElement | undefined;
let jump: HTMLButtonElement | undefined;
let workingDot: HTMLElement | undefined;
let stageStatus: HTMLElement | undefined;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const shownId = () => state.route.name === "chat" ? state.route.id ?? PENDING : null;
const isBusy = () => !!state.view?.busy && state.view.summary.id === shownId();
const draftKey = (route = state.route) => route.name === "chat" && route.id !== null ? String(route.id) : route.name === "chat" && route.space ? "space-new"
  : route.name === "chat" && route.discussion ? `discussion:${routeHash(route.discussion)}`
  : route.name === "chat" && route.main ? "main" : "new";
const userCount = (view: View) => view.blocks.filter(block => block.kind.type === "userText").length;
function newestUserEntry(view: View) {
  const entry = view.blocks.findLast(block => block.kind.type === "userText")?.kind.entry;
  return typeof entry === "number" ? entry : undefined;
}
function includesSend(view: View, outgoing: NonNullable<typeof state.optimistic>) {
  const after = outgoing.afterEntry;
  if (after === undefined) return userCount(view) > outgoing.users;
  return view.blocks.some(({ kind }) => {
    if (kind.type !== "userText" || typeof kind.entry !== "number" || kind.entry <= after) return false;
    const skill = kind.skill as { name: string; argument: string } | undefined;
    return outgoing.skill ? skill?.name === outgoing.skill.name && skill.argument === outgoing.skill.argument
      : !skill && kind.text === outgoing.text && JSON.stringify(kind.files ?? []) === JSON.stringify(outgoing.files);
  });
}
const copyLabel = () => t("copyReply");
type ReplySend = { id: number; requestId: string; epoch: number; phase: "sending" | "unknown" | "failed"; signature?: string; message?: string; admitted?: true; checking?: boolean };
const replySends = new Map<string, ReplySend>();
let replyProofScope = "";
let quoteGeneration = 0, quoteController: AbortController | undefined;
let quotePreview: { key: string; ref: MessageRef; status: "loading" | "ready" | "stale"; excerpt?: string; line?: string; opening?: boolean } | undefined;
const sameMessageRef = (a: MessageRef | undefined, b: MessageRef | undefined) => a === b || !!a && !!b && a.profileId === b.profileId
  && a.conversationId === b.conversationId && a.source === b.source && a.revision === b.revision && a.epoch === b.epoch;
const replySignature = (text: string, files: string[], ref: MessageRef | undefined) => JSON.stringify([text.trim(), files, ref ?? null]);
function confirmedSubmission(proof: SubmissionProof & { accepted?: boolean }, id: string, mode: "reply" | "receipt" | "outbox") {
  if (proof?.requestId !== id || (proof.status !== "placed" && proof.status !== "done" && proof.status !== "unanswered")) return false;
  const applied = proof.inputApplied === true && proof.replayed === false && proof.status !== "unanswered";
  const replay = proof.inputApplied === false && proof.replayed === true;
  if (mode === "receipt") return replay && (proof.accepted === undefined || proof.accepted === true);
  return proof.accepted === true && (applied || mode === "outbox" && replay);
}
class UnconfirmedReceipt extends Error { constructor() { super(t("deviceReceiptUnknown")); } }
async function readSubmission(chat: number, id: string) {
  const proof = await api<SubmissionProof>(`/api/conversations/${chat}/submissions/${id}`, { live: true, signal: AbortSignal.timeout(12_000) });
  if (!confirmedSubmission(proof, id, "receipt")) throw new UnconfirmedReceipt();
  return proof.status;
}
const unavailableReceipt = (error: unknown) => error instanceof UnconfirmedReceipt || isNetworkError(error)
  || error instanceof APIError && (error.status === 404 || error.status === 408 || error.status >= 500);
function messageSourceURL(ref: MessageRef, window = false) {
  return `/api/conversations/${ref.conversationId}/message-source?${new URLSearchParams({ source: ref.source, revision: ref.revision,
    profileId: ref.profileId, epoch: String(ref.epoch), ...(window ? { window: "1" } : {}) })}`;
}
function retireQuotePreview() { quoteGeneration++; quoteController?.abort(); quoteController = undefined; quotePreview = undefined; }
function storeReplyProofs(load = false) {
  if (!museMode() || !state.settings) return;
  const scope = `ox.muse-message-proof:${state.settings.host.id}:${state.settings.profile.id}:${state.deviceID}`;
  try {
    if (load && scope !== replyProofScope) {
      replyProofScope = scope; replySends.clear();
      const saved = JSON.parse(sessionStorage.getItem(scope) ?? "[]") as unknown;
      if (Array.isArray(saved) && saved.length <= 32) for (const item of saved) {
        if (item && Number.isSafeInteger(item.id) && item.id >= 0 && typeof item.requestId === "string" && /^[a-f0-9-]{36}$/.test(item.requestId)
          && item.epoch === state.settings.contentEpoch) replySends.set(String(item.id), { id: item.id, requestId: item.requestId, epoch: item.epoch, phase: "unknown" });
      }
    }
    const saved = [...replySends.values()].filter(item => item.phase !== "failed").slice(0, 32).map(({ id, requestId, epoch }) => ({ id, requestId, epoch }));
    if (saved.length) sessionStorage.setItem(scope, JSON.stringify(saved)); else sessionStorage.removeItem(scope);
  } catch {}
}
function selectMessageReply(ref: MessageRef) {
  if (!museMode() || ref.epoch !== state.settings?.contentEpoch || !composerRefs) return;
  if (editingHere()) { toast(t("mrFinishEdit"), "error"); return; }
  const pending = replySends.get(draftKey());
  if (pending?.phase === "failed" && !pending.admitted) { replySends.delete(draftKey()); storeReplyProofs(); }
  state.replyDrafts.set(draftKey(), ref); retireQuotePreview(); updateComposer();
  composerRefs.textarea.focus({ preventScroll: true });
}
/** Decision 0302: marks a message for a moment, once it is in view. */
function flash(target: HTMLElement) {
  const surface = target.querySelector<HTMLElement>(".bubble,.message-text,.follow-note-text") ?? target;
  document.querySelector("[data-flash]")?.removeAttribute("data-flash");
  surface.setAttribute("data-flash", "");
  setTimeout(() => surface.removeAttribute("data-flash"), 1_800);
}
/** The original in the chat as it is shown, a remark in its request's steps included. */
function showOriginal(source: string) {
  const find = () => transcriptRoot?.querySelector<HTMLElement>(`[data-search-source="${CSS.escape(source)}"]`);
  let target = find();
  if (!target && state.view && clearStatus()) {
    const row = arrange(state.view, true).find(block => block.kind.steps && (block.kind.trace as Trace).entries.some(entry => entry.said?.source === source));
    if (row) { state.expanded.add(row.id); state.expanded.add(`${row.id}:all`); renderConversation(); target = find(); }
  }
  if (!target) return false;
  const scroller = transcriptRoot?.parentElement;
  if (scroller) {
    leaveEnd();
    // Where a chat's first message stands: clear of the name, a card, a notice and the fade at the top. At once: until a smooth move has begun the list still counts as at its newest message, and a reply being written would keep it there.
    const clear = Math.max(48, parseFloat(getComputedStyle(transcriptRoot!).paddingTop));
    scroller.scrollTop = Math.max(0, target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - clear);
    updateJump();
  }
  flash(target);
  return true;
}
let openingQuoted = false;
/** From a sent reply to what it answers: in the chat, or fetched if it is further up than what is shown. */
async function openQuoted(ref: MessageRef) {
  if (shownId() === ref.conversationId && showOriginal(ref.source) || openingQuoted) return;
  const original = state.route, hash = shownId() === ref.conversationId ? location.hash : `#/c/${ref.conversationId}`, anchored = searchAnchor;
  openingQuoted = true;
  try {
    const read = () => api<MessageSource & { view: View }>(messageSourceURL(ref, true), { signal: AbortSignal.timeout(15_000) });
    const source = await read();
    if (state.route !== original || searchAnchor !== anchored || document.querySelector("dialog[open]")) return;
    if (!sameMessageRef(ref, source.ref) || source.view?.summary.id !== ref.conversationId) { toast(t("mrQuoteGone")); return; }
    clearSearchAnchor();
    searchAnchor = { id: ref.conversationId, source: ref.source, query: "", reference: "", hash, release: () => {}, failed: false, quoted: true, load: async () => (await read()).view };
    viewCache.set(ref.conversationId, source.view);
    if (shownId() === ref.conversationId) { state.view = source.view; renderConversation(true); renderConversationHeader(); } else go(hash);
    requestAnimationFrame(() => { if (searchAnchor?.source === ref.source) showOriginal(ref.source); });
  } catch (error) {
    if (error instanceof APIError && error.status >= 400 && error.status < 500) toast(t("mrQuoteGone")); else if (hostAway()) cantNow(); else failed(error);
  } finally { openingQuoted = false; }
}
/** What a sent reply answers, above it: plain words, two lines at most. */
const sentQuote = (quote: { text: string }, ref: MessageRef) => h("button", { type: "button", className: "sent-quote", "data-testid": "sent-quote", "aria-label": t("mrSourceOf", { text: quote.text }), title: t("mrSource"), ...keepsCursor(),
  onclick: (event: Event) => { event.stopPropagation(); void openQuoted(ref); } }, icon("reply", 14), h("span", { dir: "auto" }, quote.text));
async function jumpReplySource(ref: MessageRef) {
  const preview = quotePreview, original = state.route, backHash = location.hash, anchor = searchAnchor;
  if (!preview || preview.status !== "ready" || preview.opening || state.sending || !sameMessageRef(preview.ref, ref)) return;
  const controller = new AbortController();
  const current = () => !controller.signal.aborted && preview === quotePreview && state.route === original && searchAnchor === anchor &&
    ref.epoch === state.settings?.contentEpoch && preview.key === draftKey() && sameMessageRef(state.replyDrafts.get(preview.key), ref);
  quoteController = controller;
  preview.opening = true;
  renderReplyDraft();
  try {
    const source = await api<MessageSource & { view: View }>(messageSourceURL(ref, true), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
    if (!current() || document.querySelector("dialog[open]")) return;
    if (!sameMessageRef(ref, source.ref) || source.view?.summary.id !== ref.conversationId || source.excerpt !== preview.excerpt) throw new Error(t("mrQuoteStale"));
    clearSearchAnchor();
    const here = shownId() === ref.conversationId, background = contextRoute();
    const hash = here ? backHash : background ? contextHash(background, ref.conversationId, original.name === "chat" && original.discussion ? "discussion" : "space")
      : `#/c/${ref.conversationId}`;
    searchAnchor = { id: ref.conversationId, source: ref.source, query: "", reference: "", hash, release: () => {}, failed: false,
      load: async () => (await api<MessageSource & { view: View }>(messageSourceURL(ref, true))).view,
      back: () => {
        clearSearchAnchor();
        if (location.hash !== backHash) go(backHash);
        else void loadView().then(() => composerRefs?.textarea.focus({ preventScroll: true }));
      } };
    viewCache.set(ref.conversationId, source.view);
    if (here) { state.view = source.view; renderConversation(true); }
    else go(hash);
    applySearchAnchor();
  } catch (error) { if (current()) failed(error); }
  finally {
    if (quoteController === controller) quoteController = undefined;
    if (quotePreview === preview) { preview.opening = false; renderReplyDraft(); }
  }
}
function renderReplyDraft() {
  const root = composerRefs?.reply;
  if (!root || !museMode()) return;
  const key = draftKey(), ref = state.replyDrafts.get(key), pending = replySends.get(key);
  root.hidden = !ref && !pending;
  root.replaceChildren();
  if (ref) {
    if (!quotePreview || quotePreview.key !== key || !sameMessageRef(quotePreview.ref, ref)) {
      retireQuotePreview();
      const current: NonNullable<typeof quotePreview> = { key, ref, status: "loading" }, started = quoteGeneration;
      quotePreview = current;
      quoteController = new AbortController();
      void api<MessageSource>(messageSourceURL(ref), { signal: AbortSignal.any([quoteController.signal, AbortSignal.timeout(15_000)]) }).then(source => {
        if (started !== quoteGeneration || !sameMessageRef(state.replyDrafts.get(key), ref) || draftKey() !== key || ref.epoch !== state.settings?.contentEpoch) return;
        if (!sameMessageRef(source.ref, ref) || typeof source.excerpt !== "string") { current.status = "stale"; updateComposer(); return; }
        current.status = "ready"; current.excerpt = source.excerpt; current.line = source.line || source.excerpt;
        renderReplyDraft(); updateComposer();
      }, () => {
        if (started !== quoteGeneration || draftKey() !== key) return;
        current.status = "stale"; renderReplyDraft(); updateComposer();
      });
    }
    const preview = quotePreview!;
    // Decision 0302: one line of plain words and ×.
    root.append(h("div", { className: "muse-reply-line" }, icon("reply", 14),
      preview.status === "ready" ? h("button", { type: "button", className: "muse-reply-quote", "data-testid": "reply-source", "aria-label": t("mrSourceOf", { text: preview.line ?? "" }), ...keepsCursor(),
        disabled: !!preview.opening || state.sending, "aria-busy": String(!!preview.opening),
        onclick: () => void jumpReplySource(ref) }, preview.opening ? t("mrQuoteLoading") : preview.line ?? "") : h("p", { className: preview.status === "stale" ? "form-error" : "muted",
        "data-testid": "reply-source-status", role: preview.status === "stale" ? "alert" : "status" }, t(preview.status === "stale" ? "mrQuoteStale" : "mrQuoteLoading")),
      h("button", { type: "button", className: "icon-button", "aria-label": t("mrCancelReply"), title: t("mrCancelReply"), "data-testid": "reply-cancel", ...keepsCursor(),
        onclick: () => { state.replyDrafts.delete(key); retireQuotePreview(); searchAnchor?.back?.(); updateComposer(); composerRefs?.textarea.focus({ preventScroll: true }); } }, icon("close", 16))));
  }
  if (pending) root.append(h("div", { className: "muse-reply-send-status", role: pending.phase === "failed" ? "alert" : "status", "data-testid": "reply-send-status" },
    pending.message ?? t(pending.phase === "sending" ? "mrSaving" : pending.phase === "failed" ? "mrSendFailed" : pending.signature ? "mrSendUnknown" : "mrSendRestored"),
    pending.phase === "unknown" ? h("button", { type: "button", className: "text-button", "data-testid": "reply-send-check",
      disabled: pending.checking, onclick: () => void checkReplySend(key, pending) }, t("mrCheckResult")) : null));
}
function clearConfirmedReplyDraft(key: string, pending: ReplySend) {
  const ref = state.replyDrafts.get(key), text = draftKey() === key ? composerRefs?.textarea.value ?? state.drafts.get(key) ?? "" : state.drafts.get(key) ?? "";
  const attachments = draftKey() === key ? state.attachments : state.attachmentDrafts.get(key) ?? [];
  if (!pending.signature || pending.signature !== replySignature(text, attachments.map(file => file.path), ref)) return;
  state.drafts.delete(key); state.attachmentDrafts.delete(key); state.replyDrafts.delete(key);
  if (draftKey() === key && composerRefs) { composerRefs.textarea.value = ""; state.attachments = []; retireQuotePreview(); resizeComposer(); }
}
async function checkReplySend(key: string, pending: ReplySend) {
  if (pending.checking || pending.phase !== "unknown" || replySends.get(key) !== pending) return;
  const epoch = state.settings?.contentEpoch;
  pending.checking = true;
  renderReplyDraft();
  try {
    const status = await readSubmission(pending.id, pending.requestId);
    if (epoch !== state.settings?.contentEpoch || replySends.get(key) !== pending) return;
    if (status === "unanswered") { pending.phase = "failed"; pending.admitted = true; pending.message = t("mrSendFailed"); }
    else { clearConfirmedReplyDraft(key, pending); replySends.delete(key); toast(t("mrSendRecorded")); }
    storeReplyProofs(); updateComposer(); if (shownId() === pending.id) scheduleView();
  } catch (error) {
    if (epoch !== state.settings?.contentEpoch || replySends.get(key) !== pending) return;
    if (unavailableReceipt(error)) pending.message = t("deviceCheckFailed");
    else failed(error);
  } finally {
    pending.checking = false;
    if (draftKey() === key && replySends.get(key) === pending) renderReplyDraft();
  }
}
async function sendMessageReply(text: string, ref: MessageRef) {
  if (!composerRefs) return;
  // Decision 0064 (C7): a reply quotes the Host's own record of a message, so it waits for the Host rather than the queue.
  if (hostAway()) { cantNow(); return; }
  const origin = state.route, key = draftKey(), epoch = state.settings?.contentEpoch, attachments = [...state.attachments];
  if (quotePreview?.status === "loading") { toast(t("mrQuoteLoading")); return; }
  if (quotePreview?.status !== "ready" || !sameMessageRef(quotePreview.ref, ref)) { toast(t("mrQuoteStale"), "error"); return; }
  const previous = replySends.get(key);
  if (!previous && replySends.size >= 32) { toast(t("mrPendingLimit"), "error"); return; }
  if (previous && await ask({ title: t("sendAgainTitle"), message: t("mrDiscardPending"), confirm: t("sendAgainConfirm") }) !== "confirm") return;
  if (state.route !== origin || state.sending || epoch !== ref.epoch || !sameMessageRef(state.replyDrafts.get(key), ref)) return;
  if (quotePreview?.opening) quoteController?.abort();
  if (searchAnchor?.id === ref.conversationId) {
    clearSearchAnchor();
    renderConversationHeader();
    scheduleView();
  }
  state.sending = true; updateComposer();
  let pending: ReplySend | undefined, target = shownId();
  try {
    const id = await ensureConversation(text);
    if (epoch !== state.settings?.contentEpoch) return;
    target = id;
    pending = { id, requestId: crypto.randomUUID(), epoch: ref.epoch, phase: "sending", signature: replySignature(text, attachments.map(file => file.path), ref) };
    replySends.set(String(id), pending); storeReplyProofs(); updateComposer();
    const proof = await api<SubmissionProof>(`/api/conversations/${id}/messages`, { method: "POST",
      json: { text, attachments: attachments.map(file => file.path), requestId: pending.requestId, reply: ref } });
    if (epoch !== state.settings?.contentEpoch || replySends.get(String(id)) !== pending) return;
    if (!confirmedSubmission(proof, pending.requestId, "reply")) { pending.phase = "unknown"; return; }
    clearConfirmedReplyDraft(String(id), pending); replySends.delete(String(id)); storeReplyProofs();
    if (shownId() === id) { scheduleView(60); scrollToEnd(false); }
    scheduleList();
  } catch (error) {
    if (epoch !== state.settings?.contentEpoch) return;
    if (pending) {
      pending.phase = error instanceof APIError && error.status >= 400 && error.status < 500 && error.status !== 408 ? "failed" : "unknown";
      pending.message = pending.phase === "unknown" ? t("mrSendUnknown") : hostText(error instanceof Error ? error.message : String(error));
      if (error instanceof APIError && [404, 409].includes(error.status) && quotePreview && sameMessageRef(quotePreview.ref, ref)) quotePreview.status = "stale";
      storeReplyProofs();
    }
    if (shownId() === target && !pending) failed(error);
  } finally { state.sending = false; if (state.route === origin || shownId() === target) updateComposer(); }
}

function size(bytes: number) {
  if (uiPolish()) return fileSize(bytes);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function normalize(path: string) {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop(); else parts.push(part);
  }
  return parts.join("/");
}
function resolver(conversation: number | null): Resolve {
  return target => {
    if (/^(https?:|mailto:)/i.test(target)) return { href: target, file: false, image: false };
    if (museMode() && /^#\/spaces\/[A-Za-z0-9-]{1,64}$/.test(target)) return { href: target, file: false, image: false, internal: true };
    if (museMode() && target.startsWith("#/product?")) {
      const query = new URLSearchParams(target.slice(10)), url = query.get("u") ?? "", price = query.get("p") ?? "", was = query.get("w") ?? undefined;
      let image = query.get("i") ?? undefined;
      try { if (image && !/^https?:$/.test(new URL(image).protocol)) image = undefined; } catch { image = undefined; }
      const money = /^\$\d{1,3}(?:,\d{3})*(?:\.\d{2})?$/;
      let site = "";
      try { const parsed = new URL(url); if (!/^https?:$/.test(parsed.protocol)) return undefined; site = parsed.hostname.replace(/^www\./, ""); } catch { return undefined; }
      if (!money.test(price) || was !== undefined && !money.test(was)) return undefined;
      return { href: url, file: false, image: false, product: { price, ...(was ? { was } : {}), site, ...(image ? { image: `/api/product-image?u=${encodeURIComponent(image)}` } : {}) } };
    }
    if (museMode() && target.startsWith("#/say?t=")) {
      let say = "";
      try { say = decodeURIComponent(target.slice(8)).trim(); } catch {}
      return say && say.length <= 48 ? { href: target, file: false, image: false, internal: true, say } : undefined;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//") || target.startsWith("#")) return undefined;
    let clean = target.split(/[?#]/)[0]!;
    try { clean = decodeURI(clean); } catch {}
    const absolute = clean.startsWith("/") || roots.has(clean.split("/")[0]!);
    const path = normalize(absolute || conversation === null ? clean : `conversations/${conversation}/${clean}`);
    if (!path) return undefined;
    return { href: fileURL(path), file: true, image: imageExtensions.test(path), media: audioExtensions.test(path) ? "audio" : videoExtensions.test(path) ? "video" : undefined,
      embed: (title: string) => fileEmbed(path, title) };
  };
}

function parseRoute(): Route {
  const hash = location.hash.replace(/^#\/?/, "");
  const [name, ...rest] = hash.split("/");
  if (museMode() && ["create-space", "discuss"].includes(name?.split("?")[0] ?? "")) {
    const invalid = (): Route => { toast(t("spaceLinkInvalid"), "error"); return { name: "library", section: "spaces" }; };
    const [path, query] = hash.split("?");
    const match = /^(create-space|discuss)(?:\/c\/(\d+))?$/.exec(path ?? "");
    if (!match || match[2] && !Number.isSafeInteger(Number(match[2]))) return invalid();
    const parameters = new URLSearchParams(query);
    if (parameters.getAll("from").length > 1 || [...parameters.keys()].some(key => key !== "from")) return invalid();
    const from = parameters.get("from") ?? "#/library/spaces", parts = from.replace(/^#\/?/, "").split("/"), section = parts[1] ?? "spaces";
    if (parts.length > 2) return invalid();
    let id: string | null;
    try { id = parts[1] ? decodeURIComponent(parts[1]) : null; } catch { return invalid(); }
    const background: WorkbenchRoute | undefined = parts[0] === "library" && isLibrarySection(section) ? { name: "library", section }
      : parts[0] === "spaces" && id ? { name: "space", id }
      : parts[0] === "goals" || parts[0] === "feed" || parts[0] === "ideas" ? { name: parts[0], id } : undefined;
    if (!background) return invalid();
    return { name: "chat", id: match[2] ? Number(match[2]) : null, ...(match[1] === "discuss" ? { discussion: background } : { space: background }) };
  }
  if (name === "c" && /^\d+$/.test(rest[0] ?? "")) {
    const id = Number(rest[0]);
    return { name: "chat", id, ...(museMode() && id === state.mainChatID ? { main: true as const } : {}) };
  }
  if (museMode() && ["", "main", "home", "settings"].includes(name ?? "")) return { name: "chat", id: state.mainChatID, main: true };
  if (name === "goals" && museMode()) return { name, id: rest[0] || null };
  if (name === "desktop" && museMode() && !rest.length) return computerPageAvailable() ? { name: "computer" } : { name };
  if (name === "computer" && (computerPageAvailable() || phoneComputer()) && (!rest.length || rest.join("/") === "pair")) return { name, ...rest.length ? { pair: true as const } : {} };
  // Decision 0063: the app shell's Connectors page (Main chat when the Host doesn't offer connectors).
  if (name === "connectors" && !rest.length && appShell()) return { name };
  if ((name === "feed" || name === "ideas") && museMode()) {
    try { if (rest.length <= 1) return { name, id: rest[0] ? decodeURIComponent(rest[0]) : null }; } catch {}
    toast(t("discoveryLinkInvalid"), "error"); return { name, id: null };
  }
  if (name === "library" && museMode()) { const section = rest[0] ?? "spaces"; return { name, section: isLibrarySection(section) ? section : "spaces" }; }
  if (name === "spaces" && rest[0] && museMode()) return { name: "space", id: decodeURIComponent(rest[0]) };
  if (name === "files") return { name: "files", path: normalize(rest.map(part => decodeURIComponent(part)).join("/")) };
  if (name === "schedules") return { name, .../^[0-9A-F-]{36}$/i.test(rest[0] ?? "") ? { change: rest[0] } : {} };
  if (name === "activity") return { name: "automations", id: rest[0] === "watches" ? rest[1] || null : null };
  if (name === "home") return { name };
  if (name === "review") return { name, id: rest[0] || null, tab: "suggestions" };
  if (name === "memory") {
    const tab: MemoryTab = rest[0] === "skills" ? "skills" : rest[0] === "suggestions" ? "suggestions" : "memory";
    return { name: "review", tab, id: tab === "suggestions" ? rest[1] || null : null };
  }
  if (name === "inbox" && museMode()) return { name: "chat", id: state.mainChatID, main: true };
  if (name === "todos" || name === "inbox" || name === "automations") return { name, id: rest[0] || null };
  if (name === "list") return { name: "list" };
  return { name: "chat", id: null };
}
function go(hash: string, replace = false) {
  if (location.hash === hash) { route(); return; }
  if (replace) { history.replaceState(null, "", hash); route(); } else location.hash = hash;
}
const filesHash = (path: string) => `#/files${path ? "/" + path.split("/").map(encodeURIComponent).join("/") : ""}`;
const routeHash = (route: Route): string => route.name === "chat" ? route.space ? contextHash(route.space, route.id)
  : route.discussion ? contextHash(route.discussion, route.id, "discussion")
  : (route.id === null ? route.main ? "#/main" : museMode() ? "#/side" : "#/" : `#/c/${route.id}`) : route.name === "files" ? filesHash(route.path)
  : route.name === "library" ? libraryHash(route.section) : route.name === "space" ? spaceHash(route.id)
  : route.name === "review" ? memoryHash(route.tab, route.id) : route.name === "automations" ? `#/activity${route.id ? `/watches/${route.id}` : ""}`
  : route.name === "todos" || route.name === "inbox" || route.name === "goals" || route.name === "feed" || route.name === "ideas" ? `#/${route.name}${route.id ? `/${encodeURIComponent(route.id)}` : ""}` : `#/${route.name}`;
const contextHash = (background: WorkbenchRoute, id: number | null = null, intent: "space" | "discussion" = "space") =>
  `#/${intent === "space" ? "create-space" : "discuss"}${id === null ? "" : `/c/${id}`}?from=${encodeURIComponent(routeHash(background))}`;
function fileLocation() {
  const match = /^#\/file\/(.+)$/.exec(location.hash);
  if (!match) return null;
  try { return normalize(match[1]!.split("/").map(part => decodeURIComponent(part)).join("/")); } catch { return ""; }
}

function choiceKey(choice: ModelChoice | null) { return choice ? JSON.stringify([choice.provider, choice.modelId]) : ""; }
function modelName(choice: ModelChoice | null) {
  if (!choice) return t("noModels");
  const provider = state.settings ? providerFor(state.settings, choice) : undefined;
  if (state.settings?.features?.phone && ownName(provider)) return provider!.name;
  return provider?.models.find(model => model.id === choice.modelId)?.name ?? choice.modelId;
}
/** Decision 0082: on This iPhone, an endpoint with one model is named for itself (Apple's on-device model, not its ID). */
const ownName = (provider: Provider | undefined) => !!provider?.custom && provider.models.length === 1;
/** The address the iPhone app answers with Apple's on-device model (AppleModel.swift). */
const appleModelURL = "http://apple-model.invalid/v1";
/** The chat's model in "+": on This iPhone, Apple's on-device model says what it's good for. */
function modelDetail(choice: ModelChoice | null) {
  if (choiceOn()) return chosenName(choice);
  const provider = state.settings ? providerFor(state.settings, choice) : undefined;
  return state.settings?.features?.phone && provider?.custom && provider.baseUrl === appleModelURL ? `${modelName(choice)} · ${t("appleShortChats")}` : modelName(choice);
}
/** Decision 0090 (gate on): the picker with the Reasoning control, grouped by connection and maker; the chip and "+" name the level and, with several connections, the connection. */
const choiceOn = () => state.settings?.modelChoice === true;
const chosenName = (choice: ModelChoice | null) => state.settings ? modelLabel(state.settings, choice, t(state.settings.modelConnections ? "modelChoose" : "noModels")) : modelName(choice);
/** The model in use, the default model, then the models of the last five chats, each once. */
function recentModels(current: ModelChoice | null) {
  if (!state.settings) return [];
  const recent = [...state.conversations].sort((a, b) => (b.lastActivity ?? b.createdAt) - (a.lastActivity ?? a.createdAt)).slice(0, 5);
  return recentChoices(current, state.settings.defaultModel, recent.map(chat => chat.model));
}
function openModelConnection(provider?: Provider) {
  focusModelConnection(provider?.connectionId);
  go("#/settings/models");
}
function modelPicker(current: ModelChoice | null, disabled: boolean | "busy" | "unavailable", onchange: (choice: ModelChoice) => void, testID: string, field?: HTMLElement | null) {
  return openModelPicker({ settings: state.settings!, current, recent: recentModels(current), disabled, testID, ...field !== undefined ? { field } : {}, onChoose: onchange,
    signIn: openModelConnection });
}
/** Decision 0082: on This iPhone, adding a model is the app's sheet, which has Apple's on-device model. */
const phoneModelSheet = (event?: Event) => {
  const native = state.settings?.features?.phone ? nativeShell() : null;
  if (!native?.chooseModel) return false;
  event?.preventDefault();
  native.chooseModel();
  return true;
};
function modelSelect(current: ModelChoice | null, disabled: boolean | "busy" | "unavailable", onchange: (choice: ModelChoice) => void, testID: string) {
  const configured = state.settings?.providers.filter(provider => selectable(state.settings!, provider)) ?? [];
  if (!configured.length) return h("a", { href: "#/settings/models", className: "model-chip", "data-testid": testID, onclick: (event: Event) => { phoneModelSheet(event); } },
    h("span", { className: "model-name" }, t("addModel")));
  if (choiceOn()) {
    const connection = testID === "default-model" && state.settings?.modelConnections ? providerFor(state.settings, current) : undefined;
    const label = chosenName(current);
    return h("button", { type: "button", className: "model-chip", "aria-haspopup": "dialog", "aria-label": `${t("model")}: ${label}`, "data-testid": testID,
      ...(state.settings?.modelConnections ? { title: label } : {}),
      // Keeps the message box's focus, so the keyboard can come back after a choice (K8).
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => modelPicker(current, disabled, onchange, testID) },
    h("span", { className: "model-name" }, connection ? connectionName(state.settings!, connection) : label), icon("expand", 16));
  }
  // Decision 0061 (M4, T3): on a phone, choosing a model is a sheet. While a reply runs (the Host can't change it then) it still opens, says why, and greys the rows out.
  if (phoneKit()) {
    return h("button", { type: "button", className: "model-chip", "aria-haspopup": "dialog", "aria-label": `${t("model")}: ${modelName(current)}`, "data-testid": testID,
      // Keeps the message box's focus, so the keyboard can come back after a choice (K8).
      onmousedown: (event: Event) => event.preventDefault(), onclick: () => modelSheet(current, disabled, onchange, testID) },
    h("span", { className: "model-name" }, modelName(current)), icon("expand", 16));
  }
  const select = h("select", { className: "model-select", "aria-label": t("model"), disabled: !!disabled || !configured.length, "data-testid": testID },
    !configured.length ? h("option", { value: "" }, t("noModels")) : null,
    ...configured.map(provider => h("optgroup", { label: provider.name }, ...provider.models.map(model =>
      h("option", { value: choiceKey({ provider: provider.id, modelId: model.id }) }, model.name)))));
  if (current && !configured.some(provider => provider.id === current.provider && provider.models.some(model => model.id === current.modelId))) {
    select.prepend(h("option", { value: choiceKey(current) }, current.modelId));
  }
  select.value = choiceKey(current);
  select.addEventListener("change", () => {
    const [provider, modelId] = JSON.parse(select.value) as [string, string];
    onchange({ provider, modelId });
  });
  return h("label", { className: "model-chip" }, h("span", { className: "model-name" }, modelName(current)), icon("expand", 16), select);
}

/** Decision 0061 (M4, T3): the model sheet. `field`, when given, is the message box to hand the keyboard back to (decision 0062: opened from "+", which already
 * lowered it). */
function modelSheet(current: ModelChoice | null, disabled: boolean | "busy" | "unavailable", onchange: (choice: ModelChoice) => void, testID: string, field?: HTMLElement | null) {
  if (choiceOn()) return modelPicker(current, disabled, onchange, testID, field);
  const configured = state.settings?.providers.filter(provider => provider.configured && provider.models.length) ?? [];
  const listed = (provider: string, model: string) => configured.some(item => item.id === provider && item.models.some(entry => entry.id === model));
  const chosen = (provider: string, model: string) => current?.provider === provider && current.modelId === model;
  return actionSheet({ testID: `${testID}-sheet`, title: t("model"), ...field !== undefined ? { field } : {},
    ...disabled ? { note: t(disabled === "unavailable" ? "modelUnavailableNote" : "modelBusyNote") } : {},
    groups: [
      ...current && !listed(current.provider, current.modelId) ? [{ rows: [{ label: current.modelId, testID: "model-option-current", checked: true, disabled: true, run() {} }] }] : [],
      ...configured.map(provider => ({ ...configured.length > 1 ? { label: provider.name } : {}, rows: provider.models.map(model => ({
        label: state.settings?.features?.phone && ownName(provider) ? provider.name : model.name, testID: `model-option-${provider.id}-${model.id}`, checked: chosen(provider.id, model.id), disabled: !!disabled, keepsTyping: true,
        run: () => { if (!chosen(provider.id, model.id)) onchange({ provider: provider.id, modelId: model.id }); } })) }))] });
}
const changingModels = new Map<number, Promise<void>>();
const draftChoice = () => state.settings?.modelConnections
  ? state.draftModels.get(draftKey()) ?? state.settings.defaultModel ?? state.settings.unavailableDefault ?? null
  : state.draftModel ?? state.settings?.defaultModel ?? null;

async function changeChatModel(id: number, previous: ModelChoice | null, choice: ModelChoice) {
  const origin = state.route, settings = state.settings;
  const valid = () => state.route === origin && state.settings?.modelChoice && state.settings.modelConnections === settings?.modelConnections && state.settings.profile.id === settings?.profile.id
    && state.settings.contentEpoch === settings?.contentEpoch && offered(state.settings, choice) && !isBusy() && !state.sending && !readOnly() && !hostAway() && !offlineStart();
  if (!settings || !valid()) { toast(t("modelChoiceChanged"), "error"); return; }
  if (settings.modelConnections && (!previous || !sameConnection(previous, choice)) && (state.view?.summary.id !== id || state.view.blocks.length || state.view.summary.lastActivity !== null)) {
    const name = connectionName(settings, providerFor(settings, choice)!);
    const result = await ask({ title: t("modelContextTitle", { name }), message: t("modelContextBody", { name }), testID: "model-context-confirm",
      actions: [{ value: "fresh", label: t("newChat"), primary: true }, { value: "continue", label: t("modelContinueHere") }] });
    if (!result) return;
    if (!valid()) { toast(t("modelChoiceChanged"), "error"); return; }
    if (result === "fresh") {
      const created = await api<{ id: number }>("/api/conversations", { method: "POST", json: { model: choice } });
      if (state.route === origin) go(`#/c/${created.id}`);
      return;
    }
    if (result !== "continue") return;
  }
  const pending = (changingModels.get(id) ?? Promise.resolve()).then(async () => {
    if (!valid()) throw new Error(t("modelChoiceChanged"));
    const summary = await api<Summary>(`/api/conversations/${id}`, { method: "PATCH", json: { model: choice } });
    if (state.view?.summary.id === id) state.view.summary = summary;
    state.conversations = state.conversations.map(chat => chat.id === id ? summary : chat);
    if (shownId() === id) await loadView();
  });
  changingModels.set(id, pending);
  updateComposer();
  try { await pending; }
  finally {
    if (changingModels.get(id) === pending) changingModels.delete(id);
    if (shownId() === id) { renderConversationHeader(); updateComposer(); }
  }
}

/** The open chat's model, whether it can change now, and changing it (a new chat's model is kept until it's sent). */
function chatModel() {
  const id = state.route.name === "chat" ? state.route.id : null;
  const view = state.view && state.view.summary.id === (id ?? PENDING) ? state.view : null;
  const unavailable = museMode() && id !== null && state.unavailableChats.has(id);
  const exact = state.settings?.modelConnections, choosing = choiceOn();
  const loading = choosing && !exact && id !== null && !view;
  const current = exact && id !== null ? (view?.summary ?? state.conversations.find(chat => chat.id === id))?.model ?? null
    : loading ? null : view?.summary.model ?? draftChoice();
  const disabled: boolean | "busy" | "unavailable" = view?.busy || exact && state.sending ? "busy"
    : unavailable || exact && (readOnly() || hostAway() || offlineStart() || id !== null && !view) ? "unavailable" : false;
  const origin = state.route;
  const change = (choice: ModelChoice) => {
    if (exact || choosing && id !== null) {
      if (loading || disabled || state.route !== origin || !state.settings?.modelChoice || state.settings.modelConnections !== exact || !offered(state.settings, choice)) { toast(t("modelChoiceChanged"), "error"); return; }
      if (id !== null) { void changeChatModel(id, current, choice).catch(failed); return; }
      state.draftModels.set(draftKey(), choice);
      renderConversationHeader();
      updateComposer();
      return;
    }
    if (id === null) { state.draftModel = choice; renderConversationHeader(); return; }
    void api(`/api/conversations/${id}`, { method: "PATCH", json: { model: choice } }).then(() => loadView(), error => { failed(error); renderConversationHeader(); });
  };
  return { current, disabled, change, unavailable, loading };
}
/** Decision 0062 (P1): "+" › Model, naming the current model (or Add a model when there's none). */
function modelChoice(run: () => void) {
  const configured = state.settings?.providers.some(provider => selectable(state.settings!, provider)) ?? false;
  return configured ? { label: t("model"), icon: "model" as const, testID: "plus-model", detail: modelDetail(chatModel().current), run }
    : { label: t("addModel"), icon: "model" as const, testID: "plus-model", run: () => { if (!phoneModelSheet()) go("#/settings/models"); } };
}
/** Decision 0062 (P1): with a mouse, "+" › Model lists the models with the current one ticked; while a reply runs it says why instead. */
function modelMenu(anchor: HTMLElement) {
  const { current, disabled, change } = chatModel();
  const configured = state.settings?.providers.filter(provider => provider.configured && provider.models.length) ?? [];
  if (!configured.length) { go("#/settings/models"); return; }
  if (choiceOn()) { modelPicker(current, disabled, change, "plus-model"); return; }
  if (disabled) { toast(t(disabled === "unavailable" ? "modelUnavailableNote" : "modelBusyNote")); return; }
  const chosen = (provider: string, model: string) => current?.provider === provider && current.modelId === model;
  menu(anchor, configured.flatMap((provider, group) => provider.models.map((model, index) => ({ label: model.name, checked: chosen(provider.id, model.id),
    separatorBefore: group > 0 && index === 0, testID: `model-option-${provider.id}-${model.id}`,
    run: () => { if (!chosen(provider.id, model.id)) change({ provider: provider.id, modelId: model.id }); } }))), { className: "attach-menu model-menu" });
}

async function loadSettings() {
  const previousEpoch = state.settings?.contentEpoch;
  const previousProfile = state.settings?.profile.id, listed = state.settings?.showActivity;
  state.settings = await api<Settings>("/api/settings");
  if (listed !== undefined && listed !== state.settings.showActivity) queueMicrotask(activitySet);
  if (previousProfile !== state.settings.profile.id || !state.settings.modelConnections) state.draftModels.clear();
  // Decision 0062: an arrangement on its way to the Host stays shown until the Host has it.
  if (arranging) state.settings.appNavigation = arranging;
  if (previousEpoch !== undefined && state.settings.contentEpoch !== undefined && previousEpoch !== state.settings.contentEpoch) {
    reloadContent(); return;
  }
  setContentEpoch(state.settings.contentEpoch);
  const keepCopy = appShell() && state.settings.features?.offlineCopy === true;
  document.documentElement.toggleAttribute("data-muse", museMode());
  document.documentElement.toggleAttribute("data-model-choice", choiceOn());
  document.documentElement.toggleAttribute("data-browser-jobs", state.settings?.features?.browserJobs === true);
  document.documentElement.toggleAttribute("data-proactive", proactiveMode());
  document.documentElement.toggleAttribute("data-rich-pages", museMode() && state.settings?.features?.richPages === true);
  document.documentElement.toggleAttribute("data-clear-status", clearStatus());
  document.documentElement.toggleAttribute("data-plain-answers", state.settings?.features?.plainAnswers === true);
  document.documentElement.toggleAttribute("data-task-grants", state.settings?.features?.taskGrants === true);
  document.documentElement.toggleAttribute("data-ui-polish", uiPolish());
  document.documentElement.toggleAttribute("data-native-side-chats", state.settings.features?.nativeSideChats === true);
  document.documentElement.toggleAttribute("data-safe-space", safeSpace());
  document.documentElement.toggleAttribute("data-voice-steer", appShell() && !offlineStart() && !readOnly() && state.settings.features?.voiceSteer === true);
  document.documentElement.toggleAttribute("data-local-speech", state.settings.features?.localSpeech === true);
  if (!document.documentElement.hasAttribute("data-voice-steer")) closeTalk();
  else if (!talkAvailable()) interruptTalk();
  document.documentElement.toggleAttribute("data-combine", museMode() && state.settings?.features?.combine === true);
  // Decision 0082: a phone's core serves this page (This iPhone's own or an away space's: the core's phone mode, as phone.ts has it).
  document.documentElement.toggleAttribute("data-phone", state.settings?.features?.phone === true);
  // Decision 0085: the away chat's own page is one chat, with its line under the header.
  document.documentElement.toggleAttribute("data-away-space", !!awaySpace());
  drawAwayLine(awaySpace(), safeSpace() ? connectionLabel()?.place : undefined);
  void loadReadiness();
  document.documentElement.toggleAttribute("data-native-app", museMode() && state.settings?.features?.nativeApps === true && !!nativeShell());
  if (document.documentElement.hasAttribute("data-app-shell") !== appShell()) {
    document.documentElement.toggleAttribute("data-app-shell", appShell());
    if (appShell()) window.addEventListener("beforeunload", pausePageReads);
    else window.removeEventListener("beforeunload", pausePageReads);
    // The iPhone app (build 7+) lets the page reach under the status bar; the page keeps its controls clear of it.
    const native = nativeShell();
    if (native?.platform === "ios") native.edgeToEdge?.(appShell());
    if (appShell()) trackInput();
    lockZoom(appShell());
  }
  if (appShell()) carryOverArrangement();
  if (!proactiveMode()) { foregroundRequest++; clearForegroundNotices(); }
  applyMuseAccent(museMode());
  storeReplyProofs(true);
  // Decision 0060: what an automatic reload into a newer Host build carried over.
  takeCarried();
  // Decision 0081: this device keeps a copy of what it reads, to open while the Host can't be reached (the service worker keeps the page in a browser). With
  // the gate off a copy kept before goes, but not files in message boxes (what the reload carried over is back in them by now).
  // Decision 0107 (0105, 2b-2): with the Host's full copy, everything a person can open is kept, in the apps, and in a browser that said yes when asked.
  offerFullCopy(keepCopy && state.settings.features?.fullCopy === true, !!nativeShell(), state.settings);
  setCopyEnabled(keepCopy, [...state.attachments, ...[...state.attachmentDrafts.values()].flat()].map(file => file.path));
  const store = waitingStore();
  if (keepCopy && store && (protectedQueue || localStorage.getItem(store))) await loadWaiting();
  // Decision 0107 (2d-1): with the Host's full copy, Space pages are kept too, and a browser's worker holds them to run without the Host.
  const keptPages = keepCopy && state.settings.features?.fullCopy === true && state.settings.features?.keptPages === true;
  keepSpacePages(keptPages);
  // Decision 0105 (step 3, 3a): to-dos and goals changed without the Host wait as operations, with the copy. Decision 0107 (2d-3): and a kept page's saves.
  setEditsEnabled(keepCopy && state.settings.features?.offlineEdits === true, { memory: state.settings.features?.offlineMemory === true,
    cards: state.settings.features?.offlineCards === true, chats: state.settings.features?.offlineChats === true, deletes: state.settings.features?.offlineDeletes === true,
    spaces: keptPages && state.settings.features?.keptWrites === true, machine: state.settings.host.platform === "darwin" ? "mac" : "computer" });
  // Decision 0105: chat views come without the messages list the page never reads; and the next start may open from the copy.
  setLighterViews(state.settings.features?.fastOpen === true);
  setFastOpenHint(keepCopy && state.settings.features?.fastOpen === true);
  // Decision 0105 (1c): and the apps may open their saved page at once next time (a page that knows its build; not from an offline start's copy).
  if (!offlineStart()) reportFastOpen(keepCopy && state.settings.features?.fastOpen === true && buildNamed());
  if (keepCopy && !offlineStart() && !nativeShell()) void keepOfflinePage(keptPages); else if (!keepCopy) void dropOfflinePage();
  // Once a page, kept files nothing will send go.
  if (keepCopy && !swept) { swept = true; void sweepKept(); }
  if (!state.settings.modelConnections && !offered(state.settings, state.draftModel)) state.draftModel = state.settings.defaultModel;
  main?.querySelector(".workspace-context-bar")?.replaceWith(workspaceContext());
  reportAwayNow();
  drawAwaySlot();
}
/** Decision 0062 (Z1): in the app shell the page itself doesn't zoom: the iPhone app honours the page's limit, and phone browsers have the gesture refused. Screen
 * sharing, files, photos and diagrams zoom on their own. */
let viewportBase: string | undefined, gesturesRefused = false;
const refuseGesture = (event: Event) => { if (appShell() && fingerOnly.matches) event.preventDefault(); };
function lockZoom(on: boolean) {
  // Decision 0063 (Z3): the Mac app doesn't zoom the app itself either; it zooms again when the page leaves.
  nativeShell()?.appZoom?.(!on);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta) { viewportBase ??= meta.content; meta.content = on ? `${viewportBase}, maximum-scale=1, user-scalable=no` : viewportBase; }
  if (on && !gesturesRefused) { gesturesRefused = true; for (const name of ["gesturestart", "gesturechange"]) document.addEventListener(name, refuseGesture, { passive: false }); }
}
/** Decision 0062: the arrangement being saved (shown meanwhile), and saving it. The Host keeps it for every device and puts its Spaces in the same places. */
let arranging: Arrangement | null = null;
async function saveArrangement(next: Arrangement) {
  // Decision 0314: a move says nothing of what was removed, which stays so.
  if (tabsRemovable()) {
    const placed = new Set([...next.tabs, ...next.others]);
    next = { ...next, removed: next.removed ?? (state.settings?.appNavigation?.removed ?? []).filter(page => !placed.has(page)) };
  }
  arranging = next;
  if (state.settings) state.settings.appNavigation = next;
  // The Spaces take their new places here at once too (the Host does the same), so nothing jumps while it answers.
  const spaces = new Map([...state.mainSpaceTabs, ...state.pinnedSpaces].map(space => [`space:${space.id}`, space])), placed = new Set([...next.tabs, ...next.others]);
  const unplaced = (list: typeof state.pinnedSpaces) => list.filter(space => !placed.has(`space:${space.id}`));
  [state.mainSpaceTabs, state.pinnedSpaces] = [[...next.tabs.flatMap(id => spaces.get(id) ?? []), ...unplaced(state.mainSpaceTabs)],
    [...next.others.flatMap(id => spaces.get(id) ?? []), ...unplaced(state.pinnedSpaces)]];
  refreshAppShell(true);
  try { await api("/api/settings/app-navigation", { method: "PUT", json: next }); }
  catch (error) {
    if (arranging === next) arranging = null;
    // The Host's own arrangement and Spaces come back.
    await Promise.all([loadSettings().catch(() => {}), loadPinnedSpaces().catch(() => {})]);
    refreshAppShell(true);
    throw error;
  }
  if (arranging === next) arranging = null;
}
const tabsRemovable = () => appShell() && state.settings?.features?.tabRemoval === true;
/** Without `id`, as things are now. */
const withoutTab = (id: string) => { const { tabs, others, removed } = arrangeTabs(shellHost); return { tabs: tabs.filter(item => item !== id), others: others.filter(item => item !== id), removed: (removed ?? []).filter(item => item !== id) }; };
/** `id` beside its neighbour from before, in what is there now: nothing else that has changed since goes back. A full row of tabs sends its last one down, as a drag does. */
function tabBack(id: string, before: Arrangement) {
  const now = withoutTab(id), list = before.tabs.includes(id) ? "tabs" as const : "others" as const, rows = now[list], at = before[list].indexOf(id), there = (item: string) => rows.includes(item);
  const above = before[list].slice(0, at).findLast(there), below = before[list].slice(at + 1).find(there);
  rows.splice(above ? rows.indexOf(above) + 1 : below ? rows.indexOf(below) : rows.length, 0, id);
  if (now.tabs.length > 4) now.others.unshift(now.tabs.pop()!);
  return now;
}
/** Decision 0314: a page or a Space leaves the navigation on every device, with Undo. A Space stays in the Library; Settings › General has Feed, Ideas and Goals. */
async function removeTab(id: string, name: string) {
  // Decision 0313: inside the Mac app's window that window takes it out, and has the way back.
  const part = nativeShell()?.part;
  if (part?.has(`remove/${id}`)) { part.open(`remove/${id}`); return; }
  const before = arrangeTabs(shellHost);
  const spaces = [...state.mainSpaceTabs, ...state.pinnedSpaces], space = spaces.find(item => `space:${item.id}` === id);
  const placement = state.mainSpaceTabs.some(item => item.id === space?.id) ? "main" as const : "sidebar" as const;
  const place = async (value: "main" | "sidebar" | "hidden") => { await shellHost.placeSpace(space!, { placement: value }); await loadPinnedSpaces(); };
  try {
    if (space) {
      [state.mainSpaceTabs, state.pinnedSpaces] = [state.mainSpaceTabs, state.pinnedSpaces].map(list => list.filter(item => item.id !== space.id)) as [Space[], Space[]];
      refreshAppShell(true);
      await place("hidden");
      await saveArrangement(withoutTab(id));
    } else { const now = withoutTab(id); await saveArrangement({ ...now, removed: [...now.removed, id] }); }
  } catch (error) {
    await loadPinnedSpaces().catch(() => {});
    refreshAppShell(true);
    failed(error);
    return;
  }
  const where = shellWhere();
  if (where.page === id || space && where.space === space.id) go("#/main");
  toast(spacedLatin(t(space ? "appRemovedSpace" : "appRemoved", { name })), "info", undefined, { linger: 8_000, action: { label: t("appRemoveUndo"), run: () => {
    void (async () => { if (space) await place(placement); await saveArrangement(tabBack(id, before)); })().catch(failed);
  } } });
}
/** Settings › General: which of the pages that can go are there. One put back joins the end of what was in Tabs, or the top of the rest. */
const navigationSwitches = () => tabsRemovable() ? {
  pages: () => shellHost.pages().filter(page => removablePages.includes(page.key)).map(page => ({ id: page.key as string, shown: !(state.settings?.appNavigation?.removed ?? []).includes(page.key) })),
  show: async (id: string, on: boolean) => {
    const now = withoutTab(id);
    if (!on) now.removed.push(id); else if (now.tabs.length < 4) now.tabs.push(id); else now.others.unshift(id);
    await saveArrangement(now);
  },
} : undefined;
/** Decision 0062: where this device kept its pages (decision 0056) is carried over once, when the Host has no arrangement yet. */
let carried = false;
function carryOverArrangement() {
  if (carried || !state.settings || state.settings.appNavigation !== null || !localPlacement()) return;
  carried = true;
  const placement = pagePlacement(shellHost.pages().map(page => page.key));
  void saveArrangement({ tabs: placement.tabs.slice(0, 4), others: [...placement.tabs.slice(4), ...placement.spaces] }).catch(() => { carried = false; });
}
function proactiveMode() { return museMode() && state.settings?.features?.proactiveAgent === true; }
function reloadContent() {
  forgetSpeech();
  closeMuseSearch(); clearSearchAnchor();
  retireQuotePreview(); clearMessageActions(); replySends.clear(); state.replyDrafts.clear(); state.editBackup = null;
  storeReplyProofs();
  state.drafts.clear(); state.untouchedSpaceStarter = false; state.draftModels.clear(); state.attachmentDrafts.clear(); state.attachments = [];
  // Decision 0064: messages waiting for the old workspace go with it; decision 0081: so does this device's copy of it.
  writeQueue([]);
  void wipeCopy({ stop: true });
  setContentEpoch(undefined);
  history.replaceState(null, "", "#/settings/data");
  location.reload();
}
async function loadMainChat() {
  const result = await api<{ id: number | null }>("/api/conversations/main");
  if (result.id !== null && (!Number.isSafeInteger(result.id) || result.id < 0)) throw new Error(t("personalDataInvalid"));
  state.mainChatID = result.id;
}
/** The Main chat began after this device's copy was kept (0105), or on another device: a page still waiting for one shows it in place, as the first message sent
 * here does, with what's being written. */
function enterMain() {
  const { route, mainChatID: id } = state;
  if (id === null || route.name !== "chat" || !route.main || route.id !== null || transferring() || !app.querySelector(".shell")) return;
  const key = draftKey();
  for (const kept of [state.drafts, state.draftModels] as Map<string, unknown>[]) if (kept.has(key)) { kept.set(String(id), kept.get(key)); kept.delete(key); }
  moveWords(key, String(id));
  state.route = { ...route, id };
  if (moveComposerDown()) transcriptRoot?.replaceChildren();
  renderConversationHeader();
  void loadServices(id).catch(() => {});
  void loadView().then(() => scrollToEnd(false));
}
let pinsRequest = 0;
let pinsTimer: ReturnType<typeof setTimeout> | undefined;
let visibilityTimer: ReturnType<typeof setTimeout> | undefined;
function refreshPins() { clearTimeout(pinsTimer); pinsTimer = setTimeout(() => void loadPinnedSpaces(), 100); }
async function loadPinnedSpaces() {
  const request = ++pinsRequest;
  clearTimeout(visibilityTimer);
  if (!museMode() || !state.settings?.features?.spaces) { state.pinnedSpaces = []; state.mainSpaceTabs = []; state.pinnedError = false; return; }
  try {
    const navigation = await api<{ sidebar: Space[]; main: Space[] }>("/api/spaces/navigation");
    if (request !== pinsRequest || !state.paired) return;
    if (!Array.isArray(navigation.sidebar) || !Array.isArray(navigation.main) || navigation.sidebar.length + navigation.main.length > 500) throw new Error(t("personalDataInvalid"));
    state.pinnedSpaces = navigation.sidebar; state.mainSpaceTabs = navigation.main; state.pinnedError = false;
  } catch {
    if (request !== pinsRequest) return;
    state.pinnedError = true; state.pinnedSpaces = []; state.mainSpaceTabs = [];
  }
  renderMuseRail();
  if (document.visibilityState === "visible" && state.paired) visibilityTimer = setTimeout(() => void loadPinnedSpaces(), 60_000 - Date.now() % 60_000);
}
let conversationsRequest = 0;
let conversationsLoaded = false;
async function loadConversations() {
  const request = ++conversationsRequest;
  const shown = state.conversationsStatus;
  state.conversationsStatus = "loading";
  if (museMode() && (!conversationsLoaded || shown === "failed")) renderSidebarList();
  try {
    const items = (await api<{ items: Summary[] }>("/api/conversations")).items;
    if (museMode() && request !== conversationsRequest) return;
    const unchanged = conversationsLoaded && shown === "ready" && JSON.stringify(items) === JSON.stringify(state.conversations);
    state.conversations = items;
    state.conversationsStatus = "ready";
    conversationsLoaded = true;
    if (museMode() && state.mainChatID === null && state.conversations.length) await loadMainChat();
    enterMain();
    if (!unchanged) renderSidebarList();
  } catch (error) {
    if (request === conversationsRequest) {
      state.conversationsStatus = "failed";
      if (museMode()) renderSidebarList();
    }
    throw error;
  }
}
let personalRequest = 0;
let foregroundRequest = 0;
let requestedNotice: { conversationId: number; id: string } | undefined;
function requestForegroundNotices() {
  void refreshForegroundNotices().catch(error => { if (state.paired) failed(error); });
}
async function refreshForegroundNotices() {
  const request = ++foregroundRequest, epoch = state.settings?.contentEpoch;
  if (!proactiveMode() || !state.paired) { clearForegroundNotices(); return; }
  if (document.visibilityState !== "visible") return;
  const result = await loadNotices();
  if (request !== foregroundRequest || !state.paired || !proactiveMode() || epoch !== state.settings?.contentEpoch || document.visibilityState !== "visible") return;
  showForegroundNotices(result.notifications, notice => {
    const id = noticeConversationID(notice.targetUrl);
    if (id !== null) {
      requestedNotice = { conversationId: id, id: notice.id };
      clearSearchAnchor(); go(`#/c/${id}`); scheduleView(0);
    } else go(notice.targetUrl.slice(1));
  }, requestForegroundNotices);
}
function updateInboxBadge() {
  if (museMode()) { renderSidebarList(); refreshMuseAgent(); return; }
  const start = main?.querySelector(".topbar-start");
  const existing = start?.querySelector('[data-testid="header-inbox"]');
  if (state.personal?.available && (!wide.matches || state.collapsed)) {
    if (!existing) {
      const toggle = start?.querySelector('[data-testid="open-sidebar"]');
      if (toggle) toggle.after(headerInbox()); else start?.append(headerInbox());
    }
  } else existing?.remove();
  if (!state.personal?.available) return;
  const label = state.personalError ? t("noticeCountUnavailable") : t("noticeUnreadCount", { count: state.personal.unreadCount });
  for (const badge of document.querySelectorAll<HTMLElement>('[data-testid="inbox-unread"], [data-testid="header-inbox-unread"]')) {
    badge.hidden = !state.personalError && state.personal.unreadCount === 0;
    badge.textContent = state.personalError ? "!" : badge.dataset.testid === "header-inbox-unread" && state.personal.unreadCount > 99 ? "99+" : String(state.personal.unreadCount);
    badge.setAttribute("aria-label", label);
  }
  start?.querySelector('[data-testid="header-inbox"]')?.setAttribute("aria-label", `${t("noticeInbox")}. ${label}`);
}
async function loadPersonalState() {
  const request = ++personalRequest;
  try {
    const summary = await loadPersonalSummary();
    if (request !== personalRequest || !state.paired) return;
    const before = state.personal?.available === true;
    state.personal = summary;
    state.personalError = false;
    if (before !== summary.available) renderSidebar(); else updateInboxBadge();
    if (summary.available) {
      void closeReadNotifications(); void loadReviewState().catch(failed); void loadWatchState().catch(failed);
      if (proactiveMode()) requestForegroundNotices();
    }
  } catch (error) {
    if (request !== personalRequest || !state.paired) return;
    state.personalError = true;
    updateInboxBadge();
    throw error;
  }
}
let reviewRequest = 0;
function updateReviewBadge() {
  const badge = sidebar?.querySelector<HTMLElement>('[data-testid="review-pending"]');
  if (!badge || !state.review?.available) return;
  badge.hidden = !state.reviewError && state.review.pending === 0;
  badge.textContent = state.reviewError ? "!" : String(state.review.pending);
  badge.setAttribute("aria-label", state.reviewError ? t("reviewCountUnavailable") : t("reviewPendingCount", { count: state.review.pending }));
}
async function loadReviewState() {
  const request = ++reviewRequest;
  try {
    const summary = await loadReviewSummary();
    if (request !== reviewRequest || !state.paired) return;
    const before = state.review?.available === true;
    state.review = summary; state.reviewError = false;
    if (before !== summary.available) { renderSidebar(); refreshSettings("profile"); } else updateReviewBadge();
  } catch (error) {
    if (request !== reviewRequest || !state.paired) return;
    state.reviewError = true; updateReviewBadge(); throw error;
  }
}
let reviewTimer: ReturnType<typeof setTimeout> | undefined;
function refreshReview() {
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(() => {
    void loadReviewState().catch(failed);
    refreshSettings("profile");
    refreshHome();
    if (state.route.name === "review" && !document.querySelector('dialog[open], .menu, .review-detail [role="alert"]:not([hidden])')) void renderReview(pageHost, state.route.id, state.route.tab);
  }, 100);
}
let watchRequest = 0;
async function loadWatchState() {
  const request = ++watchRequest;
  const summary = await loadWatchSummary();
  if (request !== watchRequest || !state.paired) return;
  const changed = state.watches?.available !== summary.available;
  state.watches = summary;
  if (changed) {
    renderSidebar(); refreshSettings();
    if (summary.available && state.route.name === "schedules" && !document.querySelector("dialog[open], .menu")) renderMain();
  }
}
let automationsTimer: ReturnType<typeof setTimeout> | undefined;
function refreshAutomations() {
  clearTimeout(automationsTimer);
  automationsTimer = setTimeout(() => {
    void loadWatchState().catch(failed);
    refreshHome();
    if ((state.route.name === "automations" || state.route.name === "schedules" && state.watches?.available === true)
      && !document.querySelector('dialog[open], .menu, .watch-detail [role="alert"]:not([hidden])')) void renderAutomations(pageHost, state.route.name === "automations" ? state.route.id : null);
  }, 100);
}
let homeTimer: ReturnType<typeof setTimeout> | undefined;
function refreshHome() {
  clearTimeout(homeTimer);
  homeTimer = setTimeout(() => {
    if (state.route.name === "home" && !document.querySelector("dialog[open], .menu")) void renderHome(pageHost);
  }, 100);
}
let personalTimer: ReturnType<typeof setTimeout> | undefined;
function refreshPersonal() {
  clearTimeout(personalTimer);
  personalTimer = setTimeout(() => {
    void loadPersonalState().catch(failed);
    refreshHome();
    if ((state.route.name === "todos" || state.route.name === "inbox" && !museMode()) && !document.querySelector("dialog[open], .menu")) {
      void renderPersonal(pageHost, state.route.name, state.route.id);
    }
  }, 100);
}
let listTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleList() { listTimer ??= setTimeout(() => { listTimer = undefined; void loadConversations().catch(() => {}); }, 250); }
let viewTimer: ReturnType<typeof setTimeout> | undefined;
let viewLoading: Promise<void> | undefined;
const attentionReady = () => state.paired && state.online && navigator.onLine && events?.readyState === EventSource.OPEN;
function visibleChat(id: number, root = transcriptRoot) {
  return searchAnchor?.id !== id && chatAttention() && attentionReady() && document.visibilityState === "visible" && document.hasFocus()
    && state.route.name === "chat" && state.route.id === id && root !== undefined && root === transcriptRoot && root.isConnected
    && !!main?.getClientRects().length && getComputedStyle(main).visibility === "visible" && !settingsOpen()
    && !state.drawer && !(state.agent && !wide.matches) && !document.querySelector("dialog[open], .menu");
}
async function chatNoticeSnapshot(id: number) {
  const result = await api<{ available: boolean; conversationId: number; ids: string[]; proactiveIds?: string[]; unreadCount: number; limit: number }>(
    `/api/notifications?conversationId=${id}`, { signal: AbortSignal.timeout(10_000) });
  if (result.available !== true || result.conversationId !== id || !Array.isArray(result.ids) || result.ids.length > 1_000
    || result.ids.some(value => typeof value !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))
    || new Set(result.ids).size !== result.ids.length || result.unreadCount !== result.ids.length) throw new Error(t("personalDataInvalid"));
  if (result.proactiveIds !== undefined && (!Array.isArray(result.proactiveIds) || new Set(result.proactiveIds).size !== result.proactiveIds.length
    || result.proactiveIds.some(value => !result.ids.includes(value)))) throw new Error(t("personalDataInvalid"));
  return { ids: result.ids, proactiveIds: result.proactiveIds ?? [] };
}
function visibleProactiveNotice(view: View, id: string, root: HTMLElement) {
  if (view.proactive?.status !== "ready" || !view.proactive.notices.some(notice => notice.id === id && notice.cancelledAt === null)) return false;
  const card = root.querySelector<HTMLElement>(`[data-proactive-notice="${id}"]`), scroller = root.parentElement;
  if (!card || !scroller || !card.getClientRects().length) return false;
  const box = card.getBoundingClientRect(), clip = scroller.getBoundingClientRect();
  return box.top >= Math.max(clip.top, 0) && box.bottom <= Math.min(clip.bottom, innerHeight);
}
function noticeProblem(id: number, failure: unknown, ids: string[] = [], uncertain = false) {
  if (!state.paired) return;
  // Decision 0064 (C5): in the app shell, read receipts that couldn't reach the Host go again when it's back (the notices stay unread), with nothing in the chat.
  if (appShell() && isNetworkError(failure)) return;
  noticeProblems.set(id, { ids, uncertain, message: failure instanceof TypeError && failure.message === "Failed to fetch"
    ? t("museReadFailed") : hostText(failure instanceof Error ? failure.message : String(failure)) });
  if (state.route.name === "chat" && state.route.id === id) renderConversationHeader();
}
async function readRenderedNotices(id: number, ids: string[], view: View, root: HTMLElement, epoch: number, proactiveIds: string[] = []) {
  // Decision 0083 (part 2b): a read-only This iPhone keeps what it had; nothing is marked read.
  if (readOnly()) return;
  ids = ids.filter(value => !proactiveIds.includes(value) || visibleProactiveNotice(view, value, root));
  if (!ids.length || view.busy && !view.pendingPrompt) return;
  const current = () => attentionEpoch === epoch && visibleChat(id, root) && state.view === view;
  const frame = () => new Promise<boolean>(resolve => {
    const timer = setTimeout(() => { cancelAnimationFrame(paint); resolve(false); }, 100);
    const paint = requestAnimationFrame(() => { clearTimeout(timer); resolve(true); });
  });
  if (!current()) return;
  if (!await frame() || !await frame()) return;
  const deadline = performance.now() + 5_000;
  while (current() && [...live.values()].some(entry => entry.shown < entry.text.length) && performance.now() < deadline) if (!await frame()) return;
  if (!current() || [...live.values()].some(entry => entry.shown < entry.text.length)) return;
  ids = ids.filter(value => !proactiveIds.includes(value) || visibleProactiveNotice(view, value, root));
  if (!ids.length) return;
  try {
    const result = await api<{ notifications: InboxNotice[] }>("/api/notifications/read", { method: "PUT", json: { conversationId: id, ids }, signal: AbortSignal.timeout(10_000) });
    const expected = new Set(ids);
    if (!Array.isArray(result.notifications) || result.notifications.length !== ids.length
      || new Set(result.notifications.map(notice => notice.id)).size !== ids.length
      || result.notifications.some(notice => !expected.has(validNotice(notice).id) || notice.targetUrl !== `/#/c/${id}` || notice.readAt === null)) throw new Error(t("personalDataInvalid"));
    await closeReadNotifications(ids);
    void loadPersonalState().catch(failed);
  } catch (failure) { noticeProblem(id, failure, ids, !(failure instanceof APIError) || failure.status >= 500); }
}
async function retryChatNotices(id: number) {
  const problem = noticeProblems.get(id);
  if (!problem || problem.checking) return;
  if (!problem.uncertain) { noticeProblems.delete(id); attentionEpoch++; renderConversationHeader(); await loadView(); return; }
  const restoreFocus = document.activeElement instanceof HTMLElement && document.activeElement.dataset.testid === "chat-notice-retry", epoch = attentionEpoch;
  problem.checking = true; renderConversationHeader();
  try {
    const result = await loadNotices(), records = problem.ids.map(id => result.notifications.find(notice => notice.id === id));
    if (records.some(notice => !notice)) throw new Error(t("noticeUnavailable"));
    const confirmed = records.every(notice => notice!.readAt !== null || notice!.cancelledAt !== null);
    if (confirmed) { noticeProblems.delete(id); await closeReadNotifications(problem.ids); }
    else { problem.uncertain = false; problem.message = t("noticeReadUnconfirmed"); }
    void loadPersonalState().catch(failed);
  } catch (failure) { problem.message = failure instanceof TypeError && failure.message === "Failed to fetch"
    ? t("museReadFailed") : hostText(failure instanceof Error ? failure.message : String(failure)); }
  finally {
    problem.checking = false; renderConversationHeader();
    if (restoreFocus && epoch === attentionEpoch && state.route.name === "chat" && state.route.id === id && document.activeElement === document.body) {
      (main?.querySelector<HTMLButtonElement>('[data-testid="chat-notice-retry"]') ?? composerRefs?.textarea)?.focus({ preventScroll: true });
    }
  }
}
function renderNoticeFeedback(header: Element, id: number | null) {
  const problem = id === null ? undefined : noticeProblems.get(id);
  if (!problem) return;
  header.append(h("div", { className: "muse-attention-feedback", "data-testid": "chat-notice-feedback", "aria-busy": String(!!problem.checking) },
    h("p", { role: "alert", "data-testid": "chat-notice-error" }, `${problem.uncertain ? `${t("noticeReadUnknown")} ` : ""}${problem.message}`),
    h("button", { type: "button", className: "button secondary", disabled: problem.checking, "data-testid": "chat-notice-retry",
      onclick: () => void retryChatNotices(id!) }, problem.checking ? h("span", { className: "spinner", "aria-hidden": "true" }) : icon("reload", 14),
      h("span", { role: problem.checking ? "status" : null }, t(problem.checking ? "noticeCheckingRead" : problem.uncertain ? "noticeCheckRead" : "museAttentionRetry")))));
}
function scheduleView(delay = 60) {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => { void loadView(); }, delay);
}
async function loadView() {
  if (state.route.name !== "chat" || state.route.id === null) return;
  const id = state.route.id;
  if (searchAnchor?.id === id && searchAnchor.failed) return;
  if (viewLoading) { await viewLoading; scheduleView(); return; }
  viewLoading = (async () => {
    try {
      const root = transcriptRoot, epoch = attentionEpoch;
      let ids: string[] = [], proactiveIds: string[] = [];
      if (!noticeProblems.has(id) && visibleChat(id, root)) {
        try { ({ ids, proactiveIds } = await chatNoticeSnapshot(id)); }
        catch (failure) { noticeProblem(id, failure); }
      }
      const searched = searchAnchor?.id === id && !searchAnchor.failed ? searchAnchor : undefined;
      const requested = ++viewRequests;
      const view = searched ? searched.load ? await searched.load() : (await api<{ target: { view: View } }>(`/api/search/targets/${searched.reference}`)).target.view
        : await api<View>(`/api/conversations/${id}`);
      if (pendingPagePaint) await pendingPagePaint;
      if (state.route.name !== "chat" || state.route.id !== id || searched !== (searchAnchor?.id === id && !searchAnchor.failed ? searchAnchor : undefined)) return;
      const outgoing = state.optimistic;
      if (appShell() && outgoing?.id === id && requested <= replyAccepted && !view.busy && !view.pendingPrompt && !view.error
        && !view.queued?.length && !includesSend(view, outgoing)) return;
      viewCache.delete(id);
      viewCache.set(id, view);
      state.unavailableChats.delete(id);
      if (viewCache.size > 30) viewCache.delete(viewCache.keys().next().value!);
      state.view = view;
      viewRequested.set(view, requested);
      // Decision 0098: after a stop the Host holds what was waiting; this device puts it back in the box.
      if (sendWhileWorking() && document.visibilityState === "visible" && view.queued?.some(item => item.held && !item.manual)) void takeHeld(id);
      if (view.summary.temporary) { temporaryID = id; temporaries.add(String(id)); }
      keepDrafts();
      syncLive(view);
      const rendered = renderConversation();
      if (!view.summary.temporary && !state.conversations.some(item => item.id === id && item.title === view.summary.title && item.busy === view.busy && (item.review === true) === (view.summary.review === true))) scheduleList();
      if (view.summary.unread && searchAnchor?.id !== id && document.visibilityState === "visible" && !readOnly()
        && !document.querySelector(".muse-search-dialog[open], .muse-search-file-viewer[open]")) {
        void api(`/api/conversations/${id}/read`, { method: "POST" }).then(scheduleList, () => {});
      }
      if (rendered && root) await readRenderedNotices(id, ids, view, root, epoch, proactiveIds);
      if (state.view === view && shownId() === id) syncAutomaticAgentPanel();
    } catch (error) {
      if (error instanceof APIError && error.status === 404 && sideHold?.chat === id && sideHold.current()) return;
      if (searchAnchor?.id === id) {
        searchAnchor.failed = true; clearSearchHighlight(); state.view = null;
        transcriptRoot?.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "search-target-error" },
          error instanceof TypeError && error.message === "Failed to fetch" ? t("searchSourceFailed") : hostText(error instanceof Error ? error.message : String(error))));
        renderConversationHeader(); return;
      }
      if (error instanceof APIError && error.status === 404) {
        // Decision 0105 (step 4, 4b): a chat an Undo replaced by a fork, which took its place: the page goes there.
        const fork = combineOn() ? await combineForkOf(id).catch(() => null) : null;
        if (fork !== null && state.route.name === "chat" && state.route.id === id) {
          viewCache.delete(id);
          if (id === state.mainChatID) { await loadMainChat().catch(() => {}); go("#/main", true); }
          else go(`#/c/${fork}`, true);
          return;
        }
        if (museMode()) {
          retireViewerHandoff(id);
          viewCache.delete(id); conversationsRequest++;
          state.conversations = state.conversations.filter(item => item.id !== id); scheduleList();
          if (id === state.mainChatID) await loadMainChat();
          if (shownId() !== id) {
            if (state.drafts.has(String(id)) || (state.attachmentDrafts.get(String(id))?.length ?? 0) > 0 || state.replyDrafts.has(String(id)) || replySends.has(String(id))) state.unavailableChats.add(id);
            renderSidebarList(); return;
          }
          const backup = state.editBackup?.conversation === id ? state.editBackup : null;
          const localWork = !!composerRefs?.textarea.value || state.attachments.length > 0 || state.replyDrafts.has(String(id)) || replySends.has(String(id))
            || !!backup && (!!backup.text || backup.attachments.length > 0 || !!backup.reply);
          if (localWork) {
            state.unavailableChats.add(id);
            state.view = null; state.optimistic = null; retireQuotePreview();
            if (state.route.name === "chat") { state.route = { ...state.route, main: undefined }; history.replaceState(null, "", routeHash(state.route)); }
            transcriptRoot?.replaceChildren(h("div", { className: "muse-chat-read-state", role: "alert", tabindex: -1, "data-testid": "conversation-draft-unavailable" },
              h("p", {}, t("chatDraftUnavailable"))));
            renderConversationHeader(); updateComposer(); renderSidebar(); return;
          }
        }
        toast(museMode() ? t("chatUnavailable") : error.message, "error");
        go("#/", true);
      } else if (museMode() && shownId() === id && state.view?.summary.id !== id && (error instanceof HostAwayError || offlineStart())) {
        // Decision 0081 (0064's C10): a chat this device hasn't read waits for the Host; nothing failed.
        transcriptRoot?.replaceChildren(h("div", { className: "muse-chat-read-state", role: "status", "data-testid": "conversation-needs-host" },
          h("p", {}, say("connNeedsHost", connectionEnv()))));
      } else if (museMode() && shownId() === id && state.view?.summary.id !== id) {
        transcriptRoot?.replaceChildren(h("div", { className: "muse-chat-read-state", role: "alert", "data-testid": "conversation-load-error" },
          h("p", {}, t("chatLoadFailed")),
          h("details", { className: "toast-details" }, h("summary", {}, t("technicalDetails")),
            h("p", {}, hostText(error instanceof Error ? error.message : String(error)))),
          h("button", { type: "button", className: "button secondary", "data-testid": "conversation-load-retry",
            onclick: (event: Event) => { (event.currentTarget as HTMLButtonElement).disabled = true; void loadView(); } }, t("chatLoadRetry"))));
      } else failed(error);
    } finally { viewLoading = undefined; }
  })();
  await viewLoading;
}

function textOfRef(view: View | null, ref: string) {
  for (const block of view?.blocks ?? []) {
    if (block.kind.type === "agentContent") for (const item of (block.kind.items as Item[] | undefined) ?? []) if (item.ref === ref) return item.text ?? "";
    if (block.kind.type === "thinking") for (const entry of (block.kind.trace as Trace).entries) if (entry.reasoning?.ref === ref) return entry.reasoning.text;
  }
  return undefined;
}

function resetLive(id: number | null) {
  if (liveConversation === id) return;
  live.clear();
  waiting.clear();
  liveConversation = id;
}

function append(entry: LiveText, update: StreamEvent) {
  if (update.offset > entry.text.length) { scheduleView(0); return; }
  entry.text += update.delta.slice(entry.text.length - update.offset);
  if (update.final) entry.final = true;
}

function stream(update: StreamEvent) {
  if (state.route.name !== "chat" || state.route.id !== update.id) return;
  resetLive(update.id);
  let entry = live.get(update.ref);
  if (!entry) {
    const shown = textOfRef(state.view, update.ref);
    if (shown !== undefined) entry = { text: shown, shown: shown.length, kind: update.kind };
    else if (update.offset === 0) entry = { text: "", shown: 0, kind: update.kind };
    else { waiting.set(update.ref, [...waiting.get(update.ref) ?? [], update]); scheduleView(0); return; }
    live.set(update.ref, entry);
    if (shown === undefined) scheduleView(0);
  }
  const settled = entry.shown >= entry.text.length;
  append(entry, update);
  if (update.final && settled && entry.shown >= entry.text.length) paint(update.ref, entry);
  reveal();
}

function syncLive(view: View) {
  resetLive(view.summary.id);
  for (const [ref, updates] of waiting) {
    const text = textOfRef(view, ref);
    if (text === undefined) continue;
    const entry: LiveText = { text, shown: 0, kind: updates[0]!.kind };
    for (const update of updates) append(entry, update);
    live.set(ref, entry);
    waiting.delete(ref);
  }
  for (const [ref, entry] of live) {
    const text = textOfRef(view, ref);
    if (text === undefined || text === entry.text) continue;
    if (text.startsWith(entry.text)) entry.text = text;
    else if (!entry.text.startsWith(text)) { entry.text = text; entry.shown = Math.min(entry.shown, text.length); }
  }
  reveal();
}

function streaming(entry: LiveText, settled = false) {
  return !settled && (entry.shown < entry.text.length || (!entry.final && isBusy()));
}

function shownText(entry: LiveText, settled = false) {
  const visible = entry.text.slice(0, entry.shown);
  return streaming(entry, settled) ? closeOpen(visible) : visible;
}

function displayed(item: Item) {
  const entry = item.ref ? live.get(item.ref) : undefined;
  return entry ? shownText(entry) : item.text ?? "";
}

function patchItem(element: Element, item: Item, resolve: Resolve) {
  const entry = item.ref ? live.get(item.ref) : undefined;
  patchMarkdown(element.matches(".message-part") ? element.querySelector(":scope > .markdown")! : element, displayed(item), resolve, copyLabel(), !!entry && streaming(entry));
}

function reveal() { if (!revealing) revealing = requestAnimationFrame(frame); }

function frame() {
  revealing = 0;
  // Decision 0061 (L3, L5): a reply streaming in is followed like any other growth of the list, until its question reaches the top.
  const follow = appShell() && atEnd;
  let more = false;
  for (const [ref, entry] of live) {
    if (entry.shown >= entry.text.length) continue;
    let next = entry.shown + (reducedMotion.matches ? entry.text.length : Math.max(1, Math.ceil((entry.text.length - entry.shown) / 8)));
    if (/[\uD800-\uDBFF]/.test(entry.text[next - 1] ?? "")) next += 1;
    entry.shown = Math.min(entry.text.length, next);
    paint(ref, entry);
    if (entry.shown < entry.text.length) more = true;
  }
  if (more) reveal();
  else if (!isBusy()) for (const [ref, entry] of live) { live.delete(ref); paint(ref, { ...entry, shown: entry.text.length }, true); }
  layoutSpacer();
  if (follow) keepEnd();
  updateJump();
}

function paint(ref: string, entry: LiveText, settled = false) {
  const element = transcriptRoot?.querySelector<HTMLElement>(`[data-ref="${CSS.escape(ref)}"]`);
  if (!element || !state.view) return;
  if (entry.kind === "reasoning") { const visible = entry.text.slice(0, entry.shown); if (element.textContent !== visible) element.textContent = visible; return; }
  patchMarkdown(element, shownText(entry, settled), resolver(state.view.summary.id), copyLabel(), streaming(entry, settled));
  const owner = element.closest<HTMLElement>("[data-block]");
  const cached = owner ? blockCache.get(owner.dataset.block!) : undefined;
  if (cached && settled) cached.signature = "";
}

const presenceTab = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, "0")).join("");
const reportPresence = () => {
  // Decision 0083 (part 2b): no agent works in a read-only copy, so nobody needs to know it's being read.
  if (!state.paired || readOnly()) return;
  void fetch("/api/presence", { method: "PUT", credentials: "same-origin", keepalive: true, headers: { "content-type": "application/json" },
    body: JSON.stringify({ tab: presenceTab, visible: document.visibilityState === "visible" }) }).catch(() => {});
};

// Decision 0064 (rules C1–C13): one connection status in the app shell. The event stream and its pings, failed requests, the Mac's own sleep notice and the
// apps' probe all feed one model; the pill, the Computer tab's Connection card, the chat and the pages read it. Gate off, nothing here acts.
const monitor = new ConnectionMonitor({ now: () => Date.now(), later: (run, ms) => setTimeout(run, ms), cancel: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  online: () => navigator.onLine });
/** Decision 0064: the Host can't be reached. */
const hostUnreachable = () => appShell() && state.paired && monitor.away;
// Decision 0105: while the page waits for the Host after opening from this device's copy, changes wait as they do while it's away.
const hostAway = () => hostUnreachable() || (appShell() && state.paired && waitingForHost);
/** Decision 0105: still waiting for the Host after opening from the copy, and not known to be out of reach: what waits says "updating". */
const updatingNow = () => waitingForHost && !monitor.away;
/** Decision 0085: this page is an away space's (the iPhone app's chat while a computer is away), and the computer it stands in for. */
const awaySpace = (): AwaySpace | null => appShell() ? state.settings?.features?.away ?? null : null;
let connectionPill: HTMLButtonElement | null = null, streamOpened = 0;
const connectionDetails = { details: false };
function thisDevice(): ConnectionEnv["device"] {
  const agent = navigator.userAgent, platform = nativeShell()?.platform;
  if (platform === "macos") return "mac";
  if (/iPad/.test(agent) || /Macintosh/.test(agent) && navigator.maxTouchPoints > 1) return "ipad";
  if (/iPhone/.test(agent) || platform === "ios") return "iphone";
  return /Macintosh/.test(agent) ? "mac" : "device";
}
function connectionEnv(): ConnectionEnv {
  const native = nativeShell();
  return { machine: state.settings?.host.platform === "darwin" ? "mac" : "computer", device: thisDevice(), address: location.host, route: reachOf(location.hostname, true),
    retry: () => { void checkHost().then(check => { if (offlineStart() && check.kind === "ok") goLive(true); else heardBack(check); }); },
    ...offlineStart() && copyTime() !== null ? { copyAt: copyTime()! } : {},
    ...editsWaiting() ? { waiting: editsWaiting() } : {},
    ...editsAsking() ? { asking: editsAsking() } : {},
    ...native?.showHosts ? { switchHost: () => native.showHosts() } : {},
    ...awayAvailable() && !awaySpace() && !continuity() ? { away: () => awayCardBlock() } : safeSpace() && awayState()?.chat && !awaySpace() ? { away: separateChat } : {},
    ...safeSpace() ? { label: connectionLabel() } : {},
    open: openConnection };
}
/** Decision 0305: where the connection's label stands: under the agent's name, in the header or in its panel beside the chat; where only its picture shows, under that in the Mac's side rail. */
function connectionLabel(): ConnectionEnv["label"] {
  const name = shellHeader?.element.querySelector<HTMLElement>(".app-name-pill");
  if (!name) return undefined;
  const shows = (node: Element | null | undefined) => !!node?.getClientRects().length;
  if (shows(shellHeader!.element.querySelector(".app-avatar"))) return { place: name, short: false };
  const hero = app.querySelector<HTMLElement>(".muse-agent-hero"), rail = app.querySelector<HTMLElement>(".desktop-rail");
  return shows(hero) ? { place: hero!, short: false } : shows(rail) ? { place: rail!, short: true } : { place: name, short: false };
}
/** Decision 0305: the separate chat on this iPhone, which the bar above the message box offered. */
const separateChat = () => h("div", { className: "connection-actions" },
  h("button", { type: "button", className: "button secondary small", "data-testid": "device-separate-chat", onclick: () => void awayOpen() }, t("deviceSeparateChat")));
/** C3: the pill opens the Computer tab, whose first card is the Connection card; without a Computer tab, a sheet with the same card. */
function openConnection() {
  haptic("selection");
  if (computerPageAvailable()) {
    if (state.route.name === "computer") main?.querySelector<HTMLElement>(".computer-page")?.scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" });
    else go("#/computer");
    return;
  }
  const view = sheet({ testID: "connection-sheet", className: "connection-sheet", label: say("connDetails", connectionEnv()) });
  const draw = () => {
    if (!view.open()) { stop(); return; }
    if (!monitor.away) { stop(); view.close(); return; }
    view.dialog.replaceChildren(connectionCard(monitor.snapshot(), connectionEnv(), connectionDetails));
  };
  const stopMonitor = monitor.subscribe(draw), stopAway = onAwayChange(draw);
  const stop = () => { stopMonitor(); stopAway(); };
  draw();
}
type Check = { kind: ProbeKind; started: number };
let healthCheck: Promise<Check> | undefined, lastFound = 0;
/** Asks the Host itself, then the apps' own probe when it doesn't answer (build 11). A 502–504 is a proxy in front of a Host that isn't running. */
function checkHost() {
  return healthCheck ??= (async (): Promise<Check> => {
    if (pendingPagePaint) await pendingPagePaint;
    const started = Date.now();
    let kind: ProbeKind;
    try {
      const response = await fetch("/api/health", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(4_000) });
      kind = [502, 503, 504].includes(response.status) ? "refused" : "ok";
    } catch { kind = !navigator.onLine ? "offline" : Date.now() - started >= 3_500 ? "timeout" : "quick"; }
    const probe = nativeShell()?.probe;
    if (kind !== "ok" && probe) { try { const found = await probe(); if (found?.kind) kind = found.kind; } catch {} }
    return { kind, started };
  })().finally(() => { healthCheck = undefined; });
}
/** A check's finding goes to the model; when the Host answers, a new stream says it's back for sure (the pill says "Connected" once that opens). */
function heardBack(check: Check, error?: string) {
  if (check.kind === "ok") {
    // Decision 0081: the live workspace takes over from the copy; it finds out there whether this device is still paired.
    if (offlineStart()) { goLive(); return true; }
    if (monitor.troubled && (events?.readyState !== EventSource.CONNECTING || Date.now() - streamOpened > 4_000)) connectEvents();
    return true;
  }
  // A check that began before the Host last answered says nothing about now.
  if (check.started < lastFound) return false;
  if (!monitor.troubled) monitor.lost(error);
  monitor.probed(check.kind);
  return false;
}
/** C4: errors that are the connection's own stay quiet; the pill speaks for them. A failure while all looked well is checked first: if the Host answers, it was a
 * blip, and only a change someone asked for says it didn't go through. C10: a change asked for while the Host is away says once why it can't happen. */
function quietConnectionError(error: unknown, unverified?: string) {
  if (error instanceof APIError && error.code === "read_only") { sayReadOnly(); return true; }
  if (!appShell()) return false;
  if (error instanceof HostAwayError) { cantNow(); return true; }
  if (!isNetworkError(error)) return false;
  // Decision 0105: a read that fails while the page waits for the Host after opening from the copy stays quiet; the connection status speaks for it.
  if (updatingNow()) return true;
  if (monitor.troubled) return true;
  const write = failedMethod(error) !== "GET";
  void checkHost().then(check => { if (heardBack(check, error instanceof Error ? error.message : String(error)) && write) toast(unverified ?? t("connBlip"), "error"); });
  return true;
}
function cantNow(key: "connCantNow" | "connAnswerLater" | "connNewChatLater" = "connCantNow") {
  // Decision 0105: the page is still opening from this device's copy; the Host's answer is a moment away.
  if (updatingNow()) { if (safeSpace() && connectionPill) labelAnswers(t("fastOpenWait")); else toast(t("fastOpenWait"), "info", undefined, { linger: 3_000, icon: "reload" }); return; }
  const env = connectionEnv(), asleep = monitor.snapshot().cause === "asleep";
  if (safeSpace()) { labelAnswers(say(key === "connCantNow" && asleep ? "connCantNowAsleep" : key, env)); return; }
  toast(say(key === "connCantNow" && asleep ? "connCantNowAsleep" : key, env), "info", undefined,
    { action: { label: say("connDetails", env), run: () => env.open() }, linger: 4_000, icon: "warning" });
}
let answering: ReturnType<typeof setTimeout> | undefined;
/** Decision 0305: what needs the Host was tapped while it's away: the label, which says why, moves for a moment, and a screen reader hears it. */
function labelAnswers(why: string) {
  const label = connectionPill?.parentElement?.closest<HTMLElement>(".app-name-pill") ?? connectionPill;
  haptic("light");
  let heard = document.querySelector<HTMLElement>('[data-testid="connection-heard"]');
  if (!heard) document.body.append(heard = h("div", { className: "visually-hidden", role: "status", "aria-live": "assertive", "data-testid": "connection-heard" }));
  heard.textContent = why;
  document.querySelector("[data-asked]")?.removeAttribute("data-asked");
  clearTimeout(answering);
  if (label) { void label.offsetWidth; label.setAttribute("data-asked", ""); }
  answering = setTimeout(() => { label?.removeAttribute("data-asked"); heard.textContent = ""; }, 1_200);
}
/** C8, C9: while the Host is away, what needs it is greyed and says why when tapped, instead of failing: a card's buttons, voice, reactions, Reply, Try again.
 * Decision 0105 (step 3, 3c): a card's answer that waits on this device (`data-keeps`) is given here instead. */
const cardButtons = '[data-testid^="pending-"] button:not(.request-info)', alsoNeedHost = ['[data-testid="retry-reply"]', '[data-testid="dictate"]',
  '[data-testid="message-react"]', '[data-testid="message-reply"]'];
/** Decision 0107 (point 2, from the OE-16 journey): with Activity's updates kept, what opens an update's details (which marks it read; they aren't kept) and its
 * read buttons wait for the Host too. */
const noticeNeedsHost = ["[data-notice-details]", '[data-testid="notification-mark-read"]', '[data-testid="notification-read-recheck"]'];
const needsHost = [`${cardButtons}:not([data-keeps])`, ...alsoNeedHost, ...noticeNeedsHost].join(", ");
for (const type of ["pointerdown", "click"] as const) document.addEventListener(type, event => {
  if (!document.documentElement.hasAttribute("data-host-away")) return;
  const target = (event.target as Element | null)?.closest?.<HTMLElement>(needsHost);
  // Decision 0301: this device recognizes speech by itself, and a message can be written meanwhile.
  if (!target || target.dataset.testid === "dictate" && document.documentElement.hasAttribute("data-local-speech")) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (type === "click") cantNow(target.closest('[data-testid^="pending-"]') ? "connAnswerLater" : "connCantNow");
}, { capture: true });
/** Decision 0083 (part 2b): This iPhone put away can be read; what would change something says why, once, with Hosts (the app's sheet: Use it again,
 * Export, Delete). The core refuses changes anyway. */
const changesSomething = [cardButtons, ...alsoNeedHost, '[data-testid="composer-input"]', '[data-testid="send"]', '[data-testid="attach"]', '[data-testid="new-chat"]',
  '[data-testid="topbar-new-chat"]', '[data-testid="app-new-chat"]', '[data-testid="phone-card"] button', '[data-testid^="goal-create-"]', '[data-testid="goal-ask"]',
  '[data-testid^="goal-complete"]'].join(", ");
function sayReadOnly() {
  toast(t("readOnlyNow"), "info", undefined, { action: { label: t("readOnlyHosts"), run: () => nativeShell()?.showHosts() }, linger: 4_000, icon: "lock" });
}
for (const type of ["pointerdown", "click"] as const) document.addEventListener(type, event => {
  if (!readOnly()) return;
  const target = (event.target as Element | null)?.closest?.(changesSomething);
  if (!target) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (type === "click") sayReadOnly();
}, { capture: true });
/** The line under the header while read-only: what this is; tapping it opens the app's Hosts sheet. */
let readOnlyPill: HTMLButtonElement | null = null;
function drawReadOnly(value: ReadOnly | null) {
  const root = document.documentElement;
  if (!value || !appShell()) {
    if (readOnlyPill) { readOnlyPill.remove(); readOnlyPill = null; root.removeAttribute("data-conn-pill"); }
    return;
  }
  const text = t(value.kind === "archive" ? "readOnlyArchive" : "readOnlyBackup");
  readOnlyPill ??= h("button", { type: "button", className: "connection-pill read-only-pill", "data-testid": "read-only-pill", "data-tone": "read-only",
    onclick: () => nativeShell()?.showHosts() });
  if (readOnlyPill.dataset.text !== text) {
    readOnlyPill.dataset.text = text;
    readOnlyPill.replaceChildren(icon("lock", 15), h("span", {}, text), icon("chevron", 13));
  }
  const label = safeSpace() ? connectionLabel() : undefined;
  readOnlyPill.classList.toggle("in-label", !!label);
  if (label) { if (readOnlyPill.parentElement !== label.place) label.place.append(readOnlyPill); root.removeAttribute("data-conn-pill"); return; }
  if (!readOnlyPill.isConnected) document.body.append(readOnlyPill);
  root.setAttribute("data-conn-pill", "1");
}
/** C11: the screen's paused line. */
const screenNote = () => say(monitor.snapshot().cause === "asleep" ? "connScreenPausedAsleep" : "connScreenPaused", connectionEnv());
monitor.subscribe(snapshot => drawConnection(snapshot));
// Decision 0085: the iPhone app's away chat follows this page's connection (the app answers whether messages go there now); the banner sits above the
// message box. The app says when its side changed (the switch, Wait, a model chosen, the chat opened or closed).
function reportAwayNow(again = false) {
  // Decision 0105: the copy isn't the computer's state; the app hears once the Host has answered (or the opening gave up waiting).
  if (copyPreview()) return;
  // The agent's name once it's known (the app keeps the last one it heard, for the away chat's agent).
  if (appShell() && state.paired && state.settings && !awaySpace()) reportAway(monitor.snapshot(), connectionEnv().machine, museAgentKnown(museHost) ? museAgentName(museHost) : "", again);
}
monitor.subscribe(() => { reportAwayNow(); drawAwaySlot(); });
addEventListener("openox-away", () => reportAwayNow(true));
addEventListener("ox-agent-identity", () => reportAwayNow());
onAwayChange(() => { drawAwaySlot(); refreshComputerPage("connection"); });
let awaySlot: HTMLElement | null = null, awaySlotKey = "";
function drawAwaySlot() {
  if (!awaySlot) return;
  const space = awaySpace(), snapshot = monitor.snapshot();
  // The same state keeps the same nodes, so a tap that has begun isn't lost to a redraw.
  const key = JSON.stringify(space ?? [awayState(), snapshot.phase, connectionEnv().machine, continuity()]);
  if (key === awaySlotKey && awaySlot.isConnected) return;
  awaySlotKey = key;
  const banner = space ? awaySpaceBanner(space) : !continuity() ? awayBanner(connectionEnv().machine)
    // Decision 0305: the message box says that a message waits, and the details have the separate chat.
    : safeSpace() ? null : snapshot.phase === "unreachable" ? h("div", { className: "away-banner", role: "status", "data-testid": "device-wait-banner" },
      h("p", { className: "away-banner-text" }, icon("clock", 16), h("span", {}, t("deviceRouteWait"))),
      awayState()?.chat ? h("button", { type: "button", className: "button secondary", "data-testid": "device-separate-chat",
        onclick: () => void awayOpen() }, t("deviceSeparateChat")) : null) : null;
  awaySlot.replaceChildren(...banner ? [banner] : []);
  awaySlot.hidden = !banner;
}
function drawConnection(snapshot = monitor.snapshot()) {
  const root = document.documentElement;
  if (readOnly() && appShell() && state.paired) { stopVoicePreview(); connectionPill?.remove(); connectionPill = null; drawReadOnly(readOnly()); return; }
  if (!appShell() || !state.paired) {
    connectionPill?.remove(); connectionPill = null;
    root.removeAttribute("data-conn-pill");
    if (root.hasAttribute("data-host-away")) { delete root.dataset.hostAway; awayChanged(false); }
    return;
  }
  // Decision 0105: while the page shows this device's copy, what needs the Host waits, and the pill says "Updating…" after half a second.
  const updating = updatingNow(), env = connectionEnv(), away = waitingForHost || snapshot.phase === "reconnecting" || snapshot.phase === "unreachable",
    was = root.hasAttribute("data-host-away");
  drawPill(snapshot, env);
  // Pages make room for the pill under the header, so it covers none of their titles (the chat's list scrolls under it, as under the header).
  // Decision 0081: "2" when it has a second line (the copy's time, or decision 0105 (3a)'s count of the changes waiting), which needs more room.
  // Decision 0305: the label floats with the header and needs none.
  if (connectionPill && !env.label) root.setAttribute("data-conn-pill", connectionPill.querySelector(".connection-pill-lines") ? "2" : "1"); else root.removeAttribute("data-conn-pill");
  if (away) { root.dataset.hostAway = env.machine; interruptTalk(); stopVoicePreview(); } else delete root.dataset.hostAway;
  root.style.setProperty("--conn-answer-later", JSON.stringify(updating ? t("fastOpenWait") : say("connAnswerLater", env)));
  root.style.setProperty("--conn-answer-kept", JSON.stringify(updating ? t("fastOpenWait") : say("editCardWaits", env)));
  // Decision 0107 (2c): what a file or a page says while it waits for the Host follows (in a moment while updating, then when it's back).
  refreshNeedsHost();
  if (was !== away) awayChanged(away);
  else if (away && !updating) desktopAway(screenNote());
  refreshComputerPage("connection");
  if (alwaysOn() || was !== away && keptPagesOffered()) refreshAppShell();
}
function drawPill(snapshot = monitor.snapshot(), env = connectionEnv()) {
  const there = !!connectionPill;
  connectionPill = renderPill(connectionPill, snapshot, { ...env, updating: updatingNow() && previewSaid });
  // It takes the place of what the agent is doing.
  if (env.label && there !== !!connectionPill) updatePresence(state.view);
}
/** Decision 0305: the header, the side rail or the agent's panel was drawn again, or another of them shows now. */
function placeLabel() {
  if (!safeSpace()) return;
  if (readOnlyPill) drawReadOnly(readOnly());
  else if (connectionPill) drawPill();
  if (awaySpace()) drawAwayLine(awaySpace(), connectionLabel()?.place);
}
watchConnection(hostAway, quietConnectionError);
// Decision 0080: the line under the agent's name, the Computer tab's card and scheduled work follow the Host's readiness.
onReadiness(() => {
  refreshAppShell();
  refreshComputerPage("power");
  if (state.route.name === "chat" && state.view) renderConversation();
  // The agent's panel says where its scheduled tasks run.
  if (museMode()) refreshMuseAgent();
});
function awayChanged(away: boolean) {
  // Away, the page is offline: coming back reads everything again (pages refresh in place, C12), settings first, before the queue goes (C7).
  if (away && state.online) { state.online = false; renderOffline(); }
  updateComposer();
  updatePresence(state.view);
  if (state.route.name === "chat" && state.view) renderConversation();
  desktopAway(away && !updatingNow() ? screenNote() : null);
  // Decision 0105 (step 3, 3a): the To-dos and Goals pages' line, in place (drawing them again would read while the Host is away).
  showEditsLater();
}
// The stream is watched while the page shows: a stream gone quiet is replaced, one stuck opening (a sleeping Mac can leave it half-open) is too, and while the
// Host is away it's asked every few seconds.
setInterval(() => {
  if (!appShell() || !state.paired || document.visibilityState === "hidden") return;
  const troubled = monitor.troubled;
  monitor.watch();
  if (!troubled && monitor.troubled) connectEvents();
  else if (events?.readyState === EventSource.CONNECTING && Date.now() - streamOpened > 12_000) { monitor.lost(t("connProbeTimeout")); connectEvents(); }
  else if (events?.readyState === EventSource.CLOSED && !monitor.troubled) monitor.lost();
  if (monitor.troubled) void checkHost().then(check => heardBack(check));
}, 5_000);

/** Decision 0064 (C7): messages written while the Host is away wait on this device (kept across a reload) and go once each, in order, when it's back: each
 * carries its own request id, so a send the Host already took isn't taken twice. */
type Queued = { id: string; chat: number; text: string; files: string[]; at: number; state: "waiting" | "busy" | "failed";
  /** Decision 0081: why it failed, when that's something to say: one of its kept files is gone from this device. */
  reason?: "fileGone" | "model" | "upload" | "receipt";
  expectedModel?: ModelChoice;
  /** The workspace's content epoch when it was written: after a reset (Data controls) its chat is gone, so it's dropped, never sent into the new workspace. */
  epoch: number | null };
const queueKey = () => state.settings ? `ox.queue.${state.settings.host.id}.${state.settings.profile.id}` : null;
let queueMemo: { key: string; items: Queued[] } | undefined;
let protectedQueue: { store: string; items: Queued[] } | undefined;
onCopyWiped(stop => { if (stop) { protectedQueue = undefined; queueMemo = undefined; } });
window.addEventListener("storage", event => {
  queueMemo = undefined;
  const store = waitingStore();
  if (store && (event.key === store || event.key === null && protectedQueue)) void loadWaiting().then(redrawQueue);
});
function readQueue(): Queued[] {
  const key = queueKey();
  if (!key) return [];
  if (queueMemo?.key !== key) queueMemo = { key, items: parseQueue(key) };
  if (!protectedQueue || protectedQueue.store !== waitingStore()) return queueMemo.items;
  return [...queueMemo.items, ...protectedQueue.items].sort((a, b) => a.at - b.at);
}
function queueItems(parsed: unknown): Queued[] {
  return Array.isArray(parsed) ? parsed.filter((item): item is Queued => !!item && typeof item === "object" && typeof item.id === "string"
      && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.id) && Number.isSafeInteger(item.chat) && item.chat >= 0
      && typeof item.text === "string" && item.text.length <= 100_000 && Array.isArray(item.files) && item.files.length <= 10 && item.files.every((path: unknown) => typeof path === "string")
      && typeof item.at === "number" && ["waiting", "busy", "failed"].includes(item.state) && (item.epoch === null || Number.isSafeInteger(item.epoch))) : [];
}
function parseQueue(key: string): Queued[] {
  try { return queueItems(JSON.parse(localStorage.getItem(key) ?? "[]")).filter(item => !item.expectedModel); }
  catch { return []; }
}
async function changeWaiting(change?: (items: Queued[]) => Queued[]) {
  const store = waitingStore();
  if (!store || !navigator.locks) throw new Error(t("deviceQueueFailed"));
  const changed = await navigator.locks.request(store, async () => {
    const stored = await readWaiting(store), current = queueItems(stored);
    if (!Array.isArray(stored) || current.length !== stored.length || current.some(item => !item.expectedModel?.connectionId)) throw new Error(t("deviceReadFailed"));
    if (store !== waitingStore() || !state.paired) throw new Error(t("settingsCallerChanged"));
    const items = change ? change(current) : current;
    if (change) await writeWaiting(store, items);
    protectedQueue = { store, items };
    return items !== current;
  });
  if (changed && store === waitingStore()) {
    try { nativeShell()?.outboxChanged?.(); }
    catch { console.warn("Could not notify the native workspace of a saved message change"); }
  }
}
async function loadWaiting() {
  try { await changeWaiting(); }
  catch { toast(t("deviceReadFailed"), "error"); }
}
type NativeScope = { profile: string; device: string; epoch: number };
type NativeMessage = NativeScope & { chat: number; id?: string; text?: string; files: string[]; model?: ModelChoice };
async function savedNativeChat(scope: NativeScope) {
  const chat = chatID(), store = waitingStore();
  if (!scope || Object.keys(scope).sort().join(",") !== "device,epoch,profile" || !chat || !store || onPhone() || !offlineShell()) return null;
  const path = `/api/conversations/${chat}`, at = savedChatTime(path);
  const current = () => (offlineStart() || hostAway()) && !leavingForLive && chatID() === chat && !contextRoute()
    && savedChatTime(path) === at && waitingStore() === store && continuity() && state.paired && !readOnly()
    && !!scope.device && state.deviceID === scope.device && state.settings?.profile.id === scope.profile && state.settings?.contentEpoch === scope.epoch
    && state.view?.summary.id === chat && !state.view.busy && !state.view.pendingPrompt && !state.view.queued?.length
    && !state.editing && !state.sending && !state.optimistic && !state.unconfirmedSends.size && !state.attachments.length
    && !state.replyDrafts.has(draftKey()) && !composerRefs?.textarea.value && !state.drafts.get(draftKey());
  if (!at || !current()) return null;
  const session = await keptRead<{ paired: boolean; device?: Device; host: { connectionId: string } }>("/api/session");
  const view = await keptRead<View>(path), summary = view?.summary, model = summary?.model;
  if (!session?.paired || session.device?.id !== scope.device || session.host?.connectionId !== scope.profile ||
      !view || view.busy !== false || view.pendingPrompt || view.queued?.length || view.error || !summary || summary.id !== chat || summary.busy !== false ||
      summary.temporary || summary.archived || summary.background || !model?.connectionId || !current()) return null;
  const waiting = await keepNativeMessage({ ...scope, chat, files: [] });
  if (!current() || !["empty", "waiting", "review"].includes(waiting)) return null;
  const blocks = [];
  for (const block of view.blocks.slice(-100)) {
    const { id, kind } = block;
    if (kind.type === "userText" && !kind.schedule && !kind.generationRequest && !kind.skill && typeof kind.text === "string") {
      const files = Array.isArray(kind.files) ? kind.files.filter((name): name is string => typeof name === "string").map(name => name.split("/").at(-1)) : [];
      blocks.push({ id, kind: { type: "userText", text: kind.text, files } });
    } else if (kind.type === "agentContent") {
      const items = itemsOf(block).filter(item => typeof item.text === "string" && !item.followThrough && !item.skillNote &&
        !item.page && !item.reviewCard && !item.phoneCard && !item.combineCard).map(item => ({ text: item.text }));
      if (items.length) blocks.push({ id, kind: { type: "agentContent", items } });
    }
  }
  if (!blocks.length) return null;
  const result = JSON.stringify({ scope, at, main: state.mainChatID, waiting, chat: { busy: false, blocks,
    summary: { id: chat, title: summary.title, busy: summary.busy, favorite: summary.favorite, unread: summary.unread, lastActivity: summary.lastActivity,
      model: { provider: model.provider, connectionId: model.connectionId, modelId: model.modelId, thinkingLevel: model.thinkingLevel } } } });
  return result.length <= 1_048_576 && new TextEncoder().encode(result).length <= 1_048_576 ? result : null;
}
async function keepNativeMessage(input: NativeMessage) {
  const store = waitingStore();
  const owns = () => !!input && !!store && store === waitingStore() && continuity() && copyOn() && state.paired && !readOnly()
    && !!state.deviceID && state.deviceID === input.device && state.settings?.profile.id === input.profile && state.settings?.contentEpoch === input.epoch;
  if (!store || !owns() || !Number.isSafeInteger(input.chat) || input.chat <= 0) return "unavailable";
  if (!input.id) {
    try {
      if (localStorage.getItem(store) || protectedQueue?.items.length) await changeWaiting();
      if (!owns()) return "unavailable";
      const items = liveQueue().filter(item => item.chat === input.chat);
      return items.some(item => item.state === "failed") ? "review" : items.length ? "waiting" : "empty";
    } catch { return "unavailable"; }
  }
  const path = `/api/conversations/${input.chat}`, prefix = `conversations/${input.chat}/`;
  if (!hostAway() && !offlineStart() || !copyHolds(path) || !input.model?.connectionId ||
    typeof input.text !== "string" || !Array.isArray(input.files) || !input.text.trim() && !input.files.length ||
    input.text.trim().startsWith("/") || input.files.some(file => typeof file !== "string" ||
      !file.startsWith(prefix) || !/^[^\\/\x00-\x1f\x7f]+$/.test(file.slice(prefix.length))
      || /\/\.\.?$/.test(file))) return "unavailable";
  const view = await keptRead<View>(path), chat = view?.summary, model = chat?.model;
  if (!owns() || !view || view.busy || view.pendingPrompt || view.queued?.length || chat?.id !== input.chat ||
    chat.temporary || chat.archived || chat.background || !model || !sameConnection(model, input.model) ||
    model.modelId !== input.model.modelId || (model.thinkingLevel ?? "off") !== (input.model.thinkingLevel ?? "off")) return "unavailable";
  const message: Queued = { id: input.id, chat: input.chat, epoch: input.epoch, text: input.text.trim(), files: [...input.files],
    expectedModel: model, at: Date.now(), state: "waiting" };
  if (!queueItems([message]).length) return "unavailable";
  try {
    await changeWaiting(items => {
      if (!owns() || !copyHolds(path)) throw new APIError(409, t("settingsCallerChanged"));
      const prior = items.find(item => item.id === message.id);
      if (!prior) return [...items, message];
      if (prior.chat !== message.chat || prior.epoch !== message.epoch || prior.text !== message.text ||
        JSON.stringify(prior.files) !== JSON.stringify(message.files) || JSON.stringify(prior.expectedModel) !== JSON.stringify(model)) {
        throw new APIError(409, t("deviceRouteChanged"));
      }
      return items;
    });
  } catch (error) { return error instanceof APIError ? "unavailable" : "unsaved"; }
  if (!owns()) return "unavailable";
  redrawQueue();
  if (!hostAway() && !offlineStart()) flushWaiting();
  return "stored";
}
function writeQueue(items: Queued[]) {
  const key = queueKey();
  if (!key) return;
  items = items.filter(item => !item.expectedModel);
  queueMemo = { key, items };
  try { if (items.length) localStorage.setItem(key, JSON.stringify(items)); else localStorage.removeItem(key); } catch {}
}
async function updateQueued(id: string, change: Partial<Queued> | null) {
  const update = (list: Queued[]) => list.flatMap(item => item.id !== id ? [item] : change ? [{ ...item, ...change }] : []);
  if (protectedQueue?.items.some(item => item.id === id)) await changeWaiting(update);
  else writeQueue(update(readQueue()));
}
async function checkQueued(item: Queued, button: HTMLButtonElement, label: HTMLElement) {
  const store = waitingStore();
  if (!store || !navigator.locks || !item.expectedModel || item.reason !== "receipt") { toast(t("deviceReadFailed"), "error"); return; }
  const current = () => store === waitingStore() && state.paired && item.epoch === state.settings?.contentEpoch;
  button.disabled = true;
  try {
    if (!current()) return;
    const status = await readSubmission(item.chat, item.id);
    if (!current()) return;
    await changeWaiting(items => {
      const held = items.find(entry => entry.id === item.id);
      if (!current() || held?.reason !== "receipt" || held.chat !== item.chat || held.epoch !== item.epoch ||
          held.at !== item.at || held.text !== item.text || JSON.stringify(held.files) !== JSON.stringify(item.files) ||
          JSON.stringify(held.expectedModel) !== JSON.stringify(item.expectedModel)) throw new Error(t("deviceReadFailed"));
      return items.filter(entry => entry !== held);
    });
    if (!current()) return;
    queuedElements.delete(item.id);
    redrawQueue();
    if (shownId() === item.chat) scheduleView();
    scheduleList();
    if (status === "unanswered") toast(t("mrSendFailed"), "error");
    else toast(t("mrSendRecorded"));
  } catch (error) {
    if (!current()) return;
    if (unavailableReceipt(error)) label.textContent = t("deviceCheckFailed");
    else failed(error);
  } finally { button.disabled = false; }
}
async function restoreBound(item: Queued) {
  const key = queueKey();
  if (!key || !navigator.locks) { toast(t("deviceReadFailed"), "error"); return; }
  const occupied = () => !!composerRefs?.textarea.value.trim() || state.attachments.length > 0
    || state.replyDrafts.has(String(item.chat)) || replySends.has(String(item.chat)) || state.sending || !!state.editing;
  if (occupied()) { toast(t("deviceDraftBusy"), "info"); return; }
  try {
    await navigator.locks.request(key, async () => {
      if (key !== queueKey() || shownId() !== item.chat || !composerRefs) return;
      if (occupied()) { toast(t("deviceDraftBusy"), "info"); return; }
      let prior: Queued | undefined;
      await changeWaiting(items => {
        if (key !== queueKey() || shownId() !== item.chat || !composerRefs || occupied()) throw new APIError(409, t("deviceDraftBusy"), "draft_busy");
        prior = items.find(entry => entry.id === item.id);
        return items.filter(entry => entry.id !== item.id);
      });
      if (!prior || key !== queueKey() || !state.paired || prior.epoch !== (state.settings?.contentEpoch ?? null)) return;
      queuedElements.delete(item.id);
      const found = prior.reason === "fileGone" ? await stillKept(prior.files.filter(path => keptPath.test(path))) : prior.files;
      if (key !== queueKey() || !state.paired || prior.epoch !== (state.settings?.contentEpoch ?? null)) return;
      putBack(item.chat, [{ text: prior.text, files: prior.files.filter(path => !keptPath.test(path) || found.includes(path)) }]);
      haptic("selection");
      redrawQueue();
    });
  } catch (error) { toast(t(error instanceof APIError && error.code === "draft_busy" ? "deviceDraftBusy" : "deviceQueueFailed"), "error"); }
}
// Decision 0105 (step 3, 3e): a chat with messages waiting to be sent from here waits for the Host to be deleted.
chatsQueued(chat => readQueue().some(item => item.chat === chat));
/** The queue of this workspace as it is now; anything written before a reset is dropped. */
function liveQueue() {
  const epoch = state.settings?.contentEpoch ?? null, items = readQueue(), live = items.filter(item => item.epoch === epoch);
  if (live.length !== items.length) writeQueue(live);
  return live;
}
/** Sent ones keep their bubble until the chat has been read again after sending, so nothing blinks out in between. */
const sentQueued = new Map<string, { item: Queued; after: number }>();
/** Whether each chat was working when last drawn. */
const chatsBusy = new Map<number, boolean>();
const queuedElements = new Map<string, { signature: string; element: HTMLElement; waitingLabel?: string }>();
function queuedBubble(item: Queued, resolve: Resolve) {
  const sending = sendingQueued === item.id;
  const signature = `${item.state}:${item.reason ?? ""}:${sentQueued.has(item.id)}:${hostAway()}:${sending}:${item.files.join("\n")}`, cached = queuedElements.get(item.id);
  if (cached?.signature === signature) return cached.element;
  const element = !item.expectedModel && cached ? cached.element : userBubble(item.text, item.files, resolve, true);
  element.dataset.testid = "queued-message";
  element.dataset.queued = item.state;
  element.classList.add("queued");
  element.querySelector(".queued-status")?.remove();
  if (sending) element.append(h("div", { className: "queued-status", role: "status", "data-testid": "queued-status" }, h("span", {}, t("connQueueSending"))));
  else if (!sentQueued.has(item.id)) {
    const busy = item.state === "busy" && !hostAway(), gone = item.state === "failed" && item.reason === "fileGone";
    const receipt = !!item.expectedModel && item.reason === "receipt";
    const review = item.reason === "model" || item.reason === "upload" || receipt;
    const label = h("span", {}, t(receipt ? "deviceReceiptUnknown" : item.reason === "upload" ? "deviceUploadCheck" :
      review ? "deviceRouteChanged" : gone ? "queueFileGone" : item.state === "failed" ? "connQueuedFailed" : busy ? "connQueueBusy" : "connQueued"));
    element.append(h("div", { className: "queued-status", role: "status", "data-testid": "queued-status", "data-protected": item.expectedModel || review ? "" : null },
      label,
      receipt ? h("button", { type: "button", className: "link-button", "data-testid": "queued-check", disabled: hostAway(),
        onclick: (event: Event) => { if (event.currentTarget instanceof HTMLButtonElement) void checkQueued(item, event.currentTarget, label); } }, t("mrCheckResult")) : null,
      // Trying again can't bring a file back.
      item.state === "failed" && !gone && !review ? h("button", { type: "button", className: "link-button", "data-testid": "queued-retry",
        onclick: () => void updateQueued(item.id, { state: "waiting" }).then(() => { renderConversation(); void flushQueue(); }, failed) }, t("connQueuedRetry")) : null,
      h("button", { type: "button", className: "link-button", "data-testid": "queued-cancel", onclick: async () => {
        if (receipt && await ask({ title: t("deviceRouteReview"), message: t("deviceReceiptReview"), confirm: t("deviceRouteReview"),
          testID: "queued-review-confirm" }) !== "confirm") return;
        if (item.expectedModel) { await restoreBound(item); return; }
        if (review && (composerRefs?.textarea.value.trim() || state.attachments.length)) { toast(t("deviceDraftBusy"), "info"); return; }
        try { await updateQueued(item.id, null); }
        catch { toast(t("deviceQueueFailed"), "error"); return; }
        queuedElements.delete(item.id); haptic("selection");
        // The words come back to the message box, unless something else is being written there. Decision 0081: so do files kept for it (or they go).
        const kept = item.files.filter(path => keptPath.test(path));
        if (composerRefs && shownId() === item.chat && !composerRefs.textarea.value.trim()) {
          composerRefs.textarea.value = item.text; state.drafts.set(draftKey(), item.text);
          resizeComposer(); updateComposer();
          if (kept.length) void stillKept(kept).then(paths => {
            if (shownId() !== item.chat) { for (const path of paths) dropKept(path); return; }
            state.attachments = [...state.attachments, ...paths.map(path => ({ path, name: keptName(path) }))]; state.attachmentDrafts.set(draftKey(), state.attachments);
            updateComposer();
          });
        } else for (const path of kept) dropKept(path);
        renderConversation();
      } }, t(review ? "deviceRouteReview" : "connQueuedCancel"))));
  }
  queuedElements.set(item.id, { signature, element });
  return element;
}
function queuedFor(view: View) {
  const read = viewRequested.get(view) ?? 0;
  for (const [id, sent] of sentQueued) if (sent.item.chat === view.summary.id && read > sent.after) { sentQueued.delete(id); queuedElements.delete(id); }
  return [...[...sentQueued.values()].filter(sent => sent.item.chat === view.summary.id).map(sent => sent.item),
    ...liveQueue().filter(item => item.chat === view.summary.id && !sentQueued.has(item.id))];
}
let flushing = false, flushTimer: ReturnType<typeof setTimeout> | undefined, flushBackoff = 5_000, sendingQueued: string | null = null;
/** One timer for every retry: a busy chat is asked again in 15 s, a failure that wasn't the message's own after a growing wait. */
function scheduleFlush(ms: number) { clearTimeout(flushTimer); flushTimer = setTimeout(() => void flushQueue(), ms); }
const redrawQueue = () => { if (state.route.name === "chat" && state.view) renderConversation(); };
async function flushQueue() {
  // Decision 0081: one tab at a time sends the queue (it's shared, and so are kept files: two tabs would upload each twice). Without Web Locks (a page
  // that isn't secure), there are no kept files, and each message's request id keeps it from being taken twice.
  const key = queueKey();
  if (key && navigator.locks && state.settings?.features?.offlineCopy === true) { await navigator.locks.request(key, { ifAvailable: true }, async lock => { if (lock) await flushQueueNow(); }); return; }
  await flushQueueNow();
}
async function deliverQueued(item: Queued) {
  const url = `/api/conversations/${item.chat}`;
  if (!!item.expectedModel !== continuity()) {
    if (item.expectedModel) {
      try { return await readSubmission(item.chat, item.id); }
      catch (error) { if (!(error instanceof APIError) || error.status !== 404) throw error; }
    }
    throw new APIError(409, t("deviceRouteChanged"), "model_route_changed");
  }
  if (item.expectedModel && item.files.some(path => keptPath.test(path))) {
    const live = await api<View>(url, { live: true });
    const current = live.summary.model;
    if (!current || !sameConnection(current, item.expectedModel) || current.modelId !== item.expectedModel.modelId ||
      (current.thinkingLevel ?? "off") !== (item.expectedModel.thinkingLevel ?? "off")) throw new APIError(409, t("deviceRouteChanged"), "model_route_changed");
  }
  const files: string[] = [];
  for (const path of item.files) files.push(keptPath.test(path) ? await sendKept(item, path) : path);
  const proof = await api<SubmissionProof>(`${url}/messages`, { method: "POST",
    json: { text: item.text, attachments: files, requestId: item.id, expectedModel: item.expectedModel } });
  if (item.expectedModel && !confirmedSubmission(proof, item.id, "outbox")) throw new UnconfirmedReceipt();
  return item.expectedModel ? proof.status : undefined;
}
async function flushQueueNow() {
  if (flushing || !appShell() || !state.paired || monitor.troubled) return;
  if (protectedQueue?.items.length) {
    try { await changeWaiting(); }
    catch { toast(t("deviceReadFailed"), "error"); return; }
  }
  const waiting = liveQueue().filter(item => item.state !== "failed");
  if (!waiting.length) return;
  flushing = true;
  clearTimeout(flushTimer);
  // A chat still working holds its own later messages back, so they stay in order.
  const held = new Set<number>();
  let retry = false;
  try {
    for (const item of waiting) {
      if (monitor.troubled) break;
      // Cancelled meanwhile: it stays unsent.
      if (held.has(item.chat) || !readQueue().some(entry => entry.id === item.id)) continue;
      sendingQueued = item.id;
      redrawQueue();
      try {
        const status = await deliverQueued(item);
        await updateQueued(item.id, null);
        if (status === "unanswered") toast(t("mrSendFailed"), "error");
        sentQueued.set(item.id, { item, after: viewRequests });
        if (shownId() === item.chat) scheduleView(120);
        scheduleList();
      } catch (error) {
        if (error instanceof UnconfirmedReceipt) { await updateQueued(item.id, { state: "failed", reason: "receipt" }); continue; }
        if (error instanceof FileGoneError) { await updateQueued(item.id, { state: "failed", reason: "fileGone" }); continue; }
        if (item.expectedModel && readQueue().find(entry => entry.id === item.id)?.reason === "upload") continue;
        if (error instanceof APIError && error.code === "model_route_changed") {
          await updateQueued(item.id, { state: "failed", reason: "model" });
          continue;
        }
        if (error instanceof APIError && error.status === 409) { held.add(item.chat); await updateQueued(item.id, { state: "busy" }); continue; }
        if (error instanceof APIError && error.status >= 400 && error.status < 500 && error.status !== 408) { await updateQueued(item.id, { state: "failed" }); continue; }
        // Not the message's own failure (the connection, or the Host busy for a moment): its request id makes trying again safe.
        retry = true;
        if (isNetworkError(error) && !(error instanceof APIError)) void checkHost().then(check => heardBack(check));
        break;
      } finally { sendingQueued = null; }
    }
  } catch (error) { failed(error); }
  finally { flushing = false; }
  redrawQueue();
  if (retry) { scheduleFlush(flushBackoff); flushBackoff = Math.min(flushBackoff * 2, 60_000); return; }
  flushBackoff = 5_000;
  // Written while this pass was going: it goes next, after the ones before it.
  if (liveQueue().some(item => item.state === "waiting" && !held.has(item.chat) && !waiting.some(earlier => earlier.id === item.id))) scheduleFlush(0);
  else if (held.size) scheduleFlush(15_000);
}
/** What waited for the Host goes once it's back: decision 0105 (step 3, 3a)'s changes made without it first, once the Host's settings say they're still
 * this workspace's and still taken, then the messages (0064, C7). */
function flushWaiting() {
  if (!appShell()) return;
  if (!editsOn()) { void flushQueue(); return; }
  // As the page starts, the changes waiting may still be being read: what goes is decided once they have been.
  void editsReady().then(() => {
    if (!editsWaiting()) { void flushQueue(); return; }
    void loadSettings().then(() => flushEdits(), () => {}).finally(() => void flushQueue());
  });
}
/** Decision 0105 (step 3, 3a): the To-dos and Goals pages show the changes waiting, and a line while the Host is away; the pill counts them. 3b: the Memory
 * page and the agent's MEMORY card too. */
function redrawEditPages() {
  if (!main?.isConnected) return;
  const quiet = !document.querySelector("dialog[open], .menu");
  if (state.route.name === "todos" && quiet) void renderPersonal(pageHost, "todos", state.route.id);
  if (state.route.name === "review" && state.route.tab === "memory" && state.route.id === null && quiet) void renderReview(pageHost, null, "memory");
  refreshGoals();
  refreshMuseMemory();
}
// Decision 0105 (step 3, 3d): the chat list and the open chat show the changes waiting as they change, drawn again over the reads they came from. Nothing is
// read, so neither a start nor going live reads more for them; and after Clear while the Host is away, an open chat's card waits again at once (3c).
onEditsChanged(() => {
  drawConnection(); redrawEditPages();
  const rows = chatsAgain<Summary>(state.conversations);
  if (rows) { state.conversations = rows; renderSidebarList(); }
  const view = state.view, again = view && chatAgain<View>(view);
  if (!view || !again) return;
  const { pendingPrompt: _, ...rest } = view;
  state.view = { ...rest, summary: again.summary, blocks: again.blocks, ...again.pendingPrompt ? { pendingPrompt: again.pendingPrompt } : {} };
  viewRequested.set(state.view, viewRequested.get(view) ?? 0);
  if (viewCache.get(view.summary.id) === view) viewCache.set(view.summary.id, state.view);
  renderConversation();
});
/** Decision 0081 point 4: while the Host is away, photos and files added to a message are kept on this device, encrypted, and go with it once the Host is
 * back: each is uploaded once, then the message is sent. A kept file's path is "kept:" (a browser's) or "native:" (the app's), its id, then its name. */
const keptPath = /^(?:kept|native):[^/]+\//;
const keptName = (path: string) => { try { return decodeURIComponent(path.slice(path.indexOf("/") + 1)); } catch { return path; } };
/** Files can wait on this device: the iPhone app keeps its own; a browser or the Mac app needs a copy it can keep (a secure page, a key it can store). */
const keepingFiles = () => appShell() && state.settings?.features?.offlineCopy === true && (hostAway() || offlineStart()) && state.route.name === "chat" && state.route.id !== null
  && (!!nativeShell()?.keep || copyOn());
async function keptSizes() { return await keptFilesSize() + (await nativeShell()?.kept?.().catch(() => []) ?? []).reduce((sum, file) => sum + file.size, 0); }
const limitText = (total: number) => t("queueFilesLimit", { size: uiPolish() ? fileSize(total) : `${(total / 1024 / 1024).toFixed(1)} MB` });
/** Files being kept right now (going live waits for them). */
let keepingNow = 0;
async function keepForQueue(files: { name: string; size: number; keep(): Promise<string>; drop?(): void }[]) {
  keepingNow++;
  updateComposer();
  try { await keepEach(files); } finally { keepingNow--; updateComposer(); }
}
async function keepEach(files: { name: string; size: number; keep(): Promise<string>; drop?(): void }[]) {
  const current = attachmentDestination();
  const total = await keptSizes() + files.reduce((sum, file) => sum + file.size, 0);
  if (total > queuedFilesLimit) { toast(limitText(total), "error"); for (const file of files) file.drop?.(); return; }
  for (const [index, file] of files.entries()) {
    try {
      const path = current() ? await file.keep() : null;
      if (!path || !current()) {
        if (path) dropKept(path);
        for (const other of files.slice(index + (path ? 1 : 0))) other.drop?.();
        toast(t("attachmentChanged"), "error");
        return;
      }
      state.attachments.push({ path, name: file.name });
      state.attachmentDrafts.set(draftKey(), state.attachments);
      updateComposer();
    } catch (error) {
      file.drop?.();
      // The app counts what it keeps itself; another file may have been kept meanwhile.
      toast(/too large/.test(error instanceof Error ? error.message : String(error)) ? limitText(await keptSizes() + file.size) : t("queueKeepFailed", { name: file.name }), "error");
    }
  }
}
/** A file a waiting message names is no longer on this device (cleared, or the browser removed it). */
class FileGoneError extends Error { constructor() { super(t("queueFileGone")); this.name = "FileGoneError"; } }
/** Of these kept files, the ones still on this device. */
async function stillKept(paths: string[]) {
  // The app's list, unless it can't be read now (the iPhone is locked): then its files are taken to be there.
  let native: Set<string> | null = new Set();
  if (paths.some(path => path.startsWith("native:"))) try { native = new Set((await nativeShell()?.kept?.() ?? []).map(file => file.id)); } catch { native = null; }
  const found: string[] = [];
  for (const path of paths) {
    const [, kind = "", id = ""] = /^(kept|native):([^/]+)\//.exec(path) ?? [];
    if (kind === "kept" ? await hasKeptFile(id) : native === null || native.has(id)) found.push(path);
  }
  return found;
}
/** Kept files no waiting message or message box names (a reset dropped their message, or the page closed before it was sent) go, so they don't count
 * against the 25 MB, once they're 10 minutes old: a browser's other tab may be holding one in its message box, and the app may be keeping one just now. */
let swept = false;
async function sweepKept() {
  liveQueue();
  const named = keptNamed([...state.attachments, ...[...state.attachmentDrafts.values()].flat()].map(file => file.path));
  const now = Date.now(), native = nativeShell();
  for (const file of await keptFiles()) if (!named.has(file.id) && now - file.at > 10 * 60_000) void dropFile(file.id);
  // The app's say when each was kept (build 14 and later; without it a file counts as old).
  for (const file of await native?.kept?.().catch(() => []) ?? []) if (!named.has(file.id) && now - (file.at ?? 0) > 10 * 60_000) void native?.discard?.(file.id);
}
let pendingCopyRemovals = 0;
/** Decision 0081: this device signed out or no longer known: the copy, the messages waiting and what's held for them go (in this page's memory too). */
function forgetHost() {
  forgetFeedGeneration();
  queueMemo = undefined;
  state.draftModels.clear();
  state.attachments = state.attachments.filter(file => !keptPath.test(file.path));
  for (const [key, files] of state.attachmentDrafts) state.attachmentDrafts.set(key, files.filter(file => !keptPath.test(file.path)));
  clearTimeout(draftTimer);
  try { localStorage.removeItem(liveCarryKey); } catch {}
  const removal = wipeCopy({ stop: true });
  if (nativeShell()?.hostSwitch !== true) return removal;
  pendingCopyRemovals++;
  return removal.finally(() => { pendingCopyRemovals--; });
}
/** A kept file no message will send. */
function dropKept(path: string) {
  const [, kind = "", id = ""] = /^(kept|native):([^/]+)\//.exec(path) ?? [];
  if (kind === "kept") void dropFile(id); else void nativeShell()?.discard?.(id);
}
/** Sends a kept file to the Host; its path there. Once it's there the waiting message keeps that path, so trying again doesn't send it twice. */
async function sendKept(item: Queued, path: string) {
  if (item.expectedModel) await updateQueued(item.id, { state: "failed", reason: "upload" });
  const stored = await uploadKept(item.chat, path, !!item.expectedModel);
  if (!stored?.path) throw new Error(t("deviceUploadCheck"));
  const queued = readQueue().find(entry => entry.id === item.id);
  if (!queued) throw new Error(t("deviceReadFailed"));
  await updateQueued(item.id, { files: queued.files.map(file => file === path ? stored.path : file),
    ...item.expectedModel ? { state: "waiting", reason: undefined } : {} });
  if (item.expectedModel || path.startsWith("kept:")) dropKept(path);
  return stored.path;
}
/** Uploads a kept file to a chat; what the Host stored. The kept file stays until the caller has the Host's path written down. */
async function uploadKept(chat: number, path: string, retain = false): Promise<Entry> {
  const [, kind = "", id = ""] = /^(kept|native):([^/]+)\//.exec(path) ?? [];
  const target = `/api/conversations/${chat}/attachments?name=${encodeURIComponent(keptName(path))}`;
  let stored: Entry;
  if (kind === "kept") {
    const file = await keptFile(id);
    if (!file) throw new FileGoneError();
    stored = await uploadFile<Entry>(target, file, () => {});
  } else {
    const native = nativeShell();
    let list: { id: string }[];
    // The app can't read its list while the iPhone is locked: that's tried again later, not given up.
    try { list = await native?.kept?.() ?? []; } catch { throw new Error("The app's kept files can't be read right now."); }
    if (!native?.upload || !list.some(file => file.id === id)) throw new FileGoneError();
    stored = await nativeUpload<Entry>(id, target, () => {}, retain);
  }
  return stored;
}
/** Decision 0081: files kept while the Host was away, sent once it's back: each is uploaded to the chat first (into the message box, in place of the
 * kept one), then the message goes like any other. False if one couldn't be. */
async function uploadKeptAttachments(chat: number) {
  const key = draftKey();
  state.sending = true;
  updateComposer();
  try {
    for (const file of [...state.attachments]) {
      if (!keptPath.test(file.path)) continue;
      const stored = await uploadKept(chat, file.path);
      if (draftKey() !== key) return false;
      state.attachments = state.attachments.map(item => item === file ? { path: stored.path, name: file.name } : item);
      state.attachmentDrafts.set(key, state.attachments);
      dropKept(file.path);
      updateComposer();
    }
    return true;
  } catch (error) {
    if (error instanceof FileGoneError) toast(t("queueFileGone"), "error"); else failed(error);
    return false;
  } finally { state.sending = false; updateComposer(); }
}
/** C7: a message sent while the Host is away joins the queue; a new chat, a skill or a reply needs the Host itself. */
async function queueMessage(text: string, attachments: { path: string; name: string }[], retryKey: string, needsHost: boolean) {
  const chat = state.route.name === "chat" ? state.route.id : null;
  if (!composerRefs) return;
  if (chat === null || needsHost || !queueKey()) { cantNow(chat === null ? "connNewChatLater" : "connCantNow"); return; }
  const item: Queued = { id: crypto.randomUUID(), chat, text, files: attachments.map(file => file.path), at: Date.now(), state: "waiting",
    epoch: state.settings?.contentEpoch ?? null };
  if (continuity()) {
    const choice = chatModel().current;
    if (!choice?.connectionId) { toast(t("deviceRouteChanged"), "error"); return; }
    if (item.files.some(path => path.startsWith("native:")) && !nativeShell()?.uploadKept) { toast(t("deviceUploadWait"), "error"); return; }
    if (!queueItems([item]).length) { toast(t("deviceQueueFailed"), "error"); return; }
    item.expectedModel = choice;
    const editor = composerRefs.textarea, draft = editor.value;
    state.sending = true;
    updateComposer();
    try { await changeWaiting(list => [...list, item]); }
    catch { toast(t("deviceQueueFailed"), "error"); return; }
    finally { state.sending = false; updateComposer(); }
    if (!hostAway() && !offlineStart()) void flushQueue();
    if (composerRefs?.textarea !== editor || editor.value !== draft) { redrawQueue(); return; }
  } else writeQueue([...liveQueue(), item]);
  const motion = composerMotion();
  haptic("light");
  state.unconfirmedSends.delete(retryKey);
  state.attachments = [];
  state.attachmentDrafts.delete(retryKey);
  state.drafts.delete(retryKey);
  composerRefs.textarea.value = "";
  resizeComposer();
  renderConversation();
  updateComposer();
  motion?.();
  scrollToEnd(true);
}

/** Decision 0098: a message sent while the chat works. Its id is made here and kept until the Host has taken it, so asking again after a lost answer is not a second message. */
const waitingIds = new Map<string, { signature: string; id: string }>();
async function sendWaiting(text: string, attachments: { path: string; name: string }[], steer = false) {
  const route = state.route;
  if (route.name !== "chat" || route.id === null || !composerRefs) return;
  const chat = route.id, key = draftKey(), files = attachments.map(file => file.path), signature = JSON.stringify([chat, text, files]);
  const known = waitingIds.get(key), id = known?.signature === signature ? known.id : crypto.randomUUID();
  waitingIds.set(key, { signature, id });
  state.sending = true;
  // The box is empty at once, as for any send, so what is typed while the Host answers is kept; the message comes back to it if the Host does not take it.
  state.drafts.delete(key);
  state.attachmentDrafts.delete(key);
  composerRefs.textarea.value = "";
  state.attachments = [];
  resizeComposer();
  updateComposer();
  try {
    const answer = await api<{ accepted: boolean; queued?: { id: string }; steer?: true }>(`/api/conversations/${chat}/messages`, { method: "POST", json: { text, attachments: files, queue: id, ...steer ? { steer: true } : {} } });
    waitingIds.delete(key);
    haptic("light");
    // The bubble shows at once (a chat that had just become free took it as an ordinary message, which the next read shows).
    if (answer.queued && state.view?.summary.id === chat) { state.view = { ...state.view, queued: [...(state.view.queued ?? []).filter(item => item.id !== id), { id, text, files, at: Date.now(), ...answer.steer ? { steer: true as const } : {} }] }; renderConversation(); }
    scheduleView(120);
    scheduleList();
  } catch (error) {
    failed(error);
    putBack(chat, [{ text, files }]);
  }
  finally { state.sending = false; updateComposer(); }
}
/** Decision 0098: the words and files of messages that did not go come back to the message box, after what is written there. */
function putBack(chat: number, items: { text: string; files: string[] }[]) {
  const key = String(chat), live = composerRefs && draftKey() === key ? composerRefs : undefined;
  const text = [(live ? live.textarea.value : state.drafts.get(key) ?? "").trim(), ...items.map(item => item.text.trim())].filter(Boolean).join("\n\n");
  const files = [...(live ? state.attachments : state.attachmentDrafts.get(key) ?? [])];
  for (const path of items.flatMap(item => item.files)) if (!files.some(file => file.path === path)) files.push({ path, name: keptPath.test(path) ? keptName(path) : path.split("/").at(-1) || path });
  state.drafts.set(key, text);
  state.attachmentDrafts.set(key, files);
  if (live) { live.textarea.value = text; state.attachments = files; resizeComposer(); updateComposer(); }
}
/** Decision 0098: Cancel on a waiting message: it comes back to the box, unless the chat took it in the meantime. */
async function cancelWaiting(chat: number, id: string) {
  try {
    const back = await api<{ text: string; files: string[] }>(`/api/conversations/${chat}/queued/${id}`, { method: "DELETE" });
    haptic("selection");
    queuedElements.delete(id);
    if (state.view?.summary.id === chat) state.view = { ...state.view, queued: (state.view.queued ?? []).filter(item => item.id !== id) };
    putBack(chat, [back]);
    if (shownId() === chat) renderConversation();
  } catch (error) {
    if (error instanceof APIError && error.status === 404) { scheduleView(0); return; }
    failed(error);
  }
}
/** Decision 0098: after a stop the Host holds what was waiting; the first device that shows the chat puts it back in the box. */
const takingHeld = new Set<number>();
async function takeHeld(chat: number) {
  if (takingHeld.has(chat) || readOnly()) return;
  takingHeld.add(chat);
  try {
    const { items } = await api<{ items: { text: string; files: string[] }[] }>(`/api/conversations/${chat}/queued/take`, { method: "POST" });
    if (!items.length) return;
    putBack(chat, items);
    if (shownId() === chat) toast(t("queueRestored"), "info");
    scheduleView(0);
  } catch {} finally { takingHeld.delete(chat); }
}
/** Decision 0098: the person's message waiting for the chat to be free: the offline queue's bubble and words, kept by the Host. */
function waitingBubble(item: NonNullable<View["queued"]>[number], chat: number, resolve: Resolve) {
  const cached = queuedElements.get(item.id);
  // Decision 0120: the label follows what the Host says now: a steer whose run ended unread waits like any message.
  const status = item.manual ? "queueHeld" : item.steer ? promptClarity() ? "steerWaiting" : "steerSent" : "connQueueBusy";
  if (cached?.waitingLabel === status) return cached.element;
  const element = userBubble(item.text, item.files, resolve, true);
  element.dataset.testid = "queued-message";
  element.dataset.queued = item.manual ? "held" : "busy";
  if (item.steer) element.dataset.steer = "";
  element.dataset.waiting = "";
  element.classList.add("queued");
  element.append(h("div", { className: "queued-status", role: "status", "data-testid": "queued-status", "data-protected": item.manual ? "" : null },
    h("span", {}, t(status)),
    h("button", { type: "button", className: "link-button", "data-testid": "queued-cancel", onclick: async (event: Event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      try { await cancelWaiting(chat, item.id); } finally { button.disabled = false; }
    } }, t(item.manual ? "queueReturn" : "connQueuedCancel"))));
  queuedElements.set(item.id, { signature: "waiting", element, waitingLabel: status });
  return element;
}

/** Decision 0105, step 2 (2a): the change log's number this page has caught up to. A new stream asks what changed since it, and `ready` brings that (or
 * says to read everything). It moves only once what followed was read and the stream stayed up a while, so a drop meanwhile skips nothing. */
type Feed = { log: string; seq: number; changed?: [string, number][]; reload?: true };
let feedCursor: { log: string; seq: number } | undefined;
/** Moves on with each stream opened and each that fails: a number waits for the stream that brought it to stay up. */
let feedStream = 0;
/** The Host's unanswered reads (`missedReads()`) when what the number vouches for began to be read: one more since, and it doesn't move. */
let feedMissed = 0;
/** The open stream's log, whether what its `ready` brought has been read (so it vouches for its number), and the changes heard on it since, with when. */
let feedState: { stream: number; log: string; vouched: boolean; heard: { seq: number; at: number }[] } | undefined;
/** Decision 0105 (2b-3a): the newest change number heard since the stream's `ready` (the Host's number then): a read begun now is at least that current. */
let feedNow: { log: string; seq: number } | undefined;
/** The events the Host numbers: each one heard moves the number on once it has settled. */
const numberedEvents = ["conversation", "commands", "settings", "devices", "skills", "pages", "services", "repositories", "secrets", "schedules", "todos", "goals",
  "library", "identity", "approvalHistory", "computer", "discovery", "notifications", "review", "watches"];
function feedWait() {
  // Tests can only shorten it.
  try { return Math.min(15_000, Number(sessionStorage.getItem("ox.feedSettle")) || 15_000); } catch { return 15_000; }
}
/** Changes heard on a stream whose `ready` was read count once they've settled: their own reads have had time, with the stream up all along. */
function feedPromote() {
  const current = feedState;
  if (!current || current.stream !== feedStream || !current.vouched || feedCursor?.log !== current.log || missedReads() !== feedMissed) return;
  const ripe = Date.now() - feedWait();
  for (const item of current.heard) if (item.at <= ripe && item.seq > feedCursor.seq) feedCursor = { log: current.log, seq: item.seq };
  current.heard = current.heard.filter(item => item.at > ripe);
}
function feedSettled(cursor: { log: string; seq: number }, stream: number) {
  setTimeout(() => {
    if (stream !== feedStream || feedState?.stream !== stream || feedState.log !== cursor.log || missedReads() !== feedMissed) return;
    feedCursor = { log: cursor.log, seq: cursor.seq };
    feedState.vouched = true;
    feedPromote();
  }, feedWait());
}
function feedHeard(event: Event) {
  const current = feedState, match = /^([0-9a-f-]{36})\.(\d{1,15})$/.exec((event as MessageEvent).lastEventId ?? "");
  if (!current || !match || match[1] !== current.log || current.stream !== feedStream) return;
  const seq = Number(match[2]);
  current.heard.push({ seq, at: Date.now() });
  setTimeout(feedPromote, feedWait() + 50);
  if (feedNow?.log !== match[1] || seq > feedNow.seq) feedNow = { log: match[1], seq };
  // Decision 0105 (2b-3a): what it changed is read again in the copy, where it's kept.
  let data: { id?: unknown; conversationId?: unknown; space?: unknown } = {};
  try { data = JSON.parse((event as MessageEvent).data) as typeof data; } catch {}
  // Decision 0107 (2d-1): a Space's data written names each Space granted its data file (with kept pages, one change each), so only their reads are read again.
  copyChanged(event.type === "conversation" ? `conversation:${data.id}` : event.type === "commands" ? `commands:${data.conversationId}`
    : event.type === "library" && typeof data.space === "string" ? `library:${data.space}` : event.type, seq, match[1]);
  // Decision 0107 (2b-4): and the Host was reached.
  copyReached();
}
/** Decision 0105 (2b-3a): how the copy reads a kept read again in the background (not while the Host is away), and the number a read begun now has. */
keepCurrent(() => feedNow ?? feedCursor, async path => {
  if (!state.online || hostAway()) return "away";
  try { await api(path, { probe: true, live: true }); return "ok"; }
  catch (error) {
    // Gone from the Host, or not given to this device here (the relay refuses some reads): it leaves the copy.
    if (error instanceof APIError && (error.status === 404 || error.status === 403)) return "gone";
    // The connection going (a network error, or a proxy's 502–504 as the page finds the Host away): read once it answers again. The Host's own errors fail.
    const going = error instanceof APIError ? [502, 503, 504].includes(error.status) && (!state.online || hostAway()) : error instanceof HostAwayError || isNetworkError(error);
    return going ? "away" : "failed";
  }
});
/** Decision 0105 (2b-3b): what a full copy reads in that wasn't read here yet: every chat, newest first, with its run card, then the pages a person can open,
 * at the addresses they read on opening (not the Library, files or Space pages: files are kept as they're opened, 2c). Decision 0107 (2d-1): with kept pages,
 * then the Spaces in the sidebar and tabs, whose read brings their pages and the slots they read. */
const fillPages = ["/api/review", "/api/review?summary=1", "/api/identity", "/api/todos", "/api/todos?summary=1", "/api/watches", "/api/watches?summary=1",
  "/api/schedules", "/api/schedules?summary=1", "/api/goals", "/api/feed?limit=60&includeHidden=false", "/api/ideas?limit=60&includeHidden=false", "/api/skills",
  "/api/connectors", "/api/settings/models", "/api/settings/usage?period=week", "/api/settings/usage?period=all", "/api/settings/usage?period=today",
  "/api/voice-input", "/api/media/voices"];
fillCopy(() => [...state.conversations.filter(chat => !chat.temporary).flatMap(chat => [`/api/conversations/${chat.id}`,
  ...runCardOn() ? [`/api/conversations/${chat.id}/commands`] : []]), ...fillPages, ...state.settings?.features?.runLimits ? ["/api/run-limit"] : [],
  // Decision 0107 (point 2): Activity's updates, where the Host keeps them.
  ...state.personal?.available ? ["/api/notifications"] : [],
  ...keptPagesOffered() ? [...state.mainSpaceTabs, ...state.pinnedSpaces].map(space => `/api/spaces/${space.id}`) : []], mayFill);
/** Decision 0105 (2b-3b): whether this device fills its copy now: the iPhone app on Wi-Fi or while charging, as it says (build 23; an earlier one doesn't); the
 * Mac app, and a browser on a computer (a mouse or trackpad) unless it asks to save data; never a phone's browser, which can't tell its network, nor the
 * Host's own computer, which reads it where it is. */
async function mayFill() {
  if (state.deviceID === "local-host") return false;
  const shell = nativeShell();
  if (shell) return shell.platform === "macos" || (await shell.network?.().catch(() => null))?.fill === true;
  return finePointer.matches && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData !== true;
}
/** Decision 0107 (2c): the files a full copy keeps as they're opened: larger ones where this device fills, none on the Host's own computer, read while the Host
 * answers. */
copyFiles({ may: mayFill, own: () => state.deviceID === "local-host", connected: () => state.online && !hostAway() });
sayNeedsHost(() => updatingNow() ? t("fastOpenWait") : say("connNeedsHost", connectionEnv()), () => updatingNow() ? "reload" : "warning");
/** Decision 0107 (2d-1): kept Space pages say the Host's computer as the other pages do, show once the Host is known to be away (not while the page waits a
 * moment for it as it opens from the copy), and a page shown in a chat is known by the Spaces in the sidebar and tabs. */
keptMachine(() => connectionEnv().machine);
keptWhen(() => !updatingNow());
knownSpaces(() => [...state.mainSpaceTabs, ...state.pinnedSpaces]);
/** Decision 0105 (2a): reads the Host didn't answer since what the number vouches for began to be read, each read again by its own loader where the page
 * knows one (those a drop makes by itself); any other means `refresh()`. */
const missedReloads: [RegExp, () => void][] = [
  [/^\/api\/identity$/, () => refreshMuseAgent()],
  [/^\/api\/spaces\/navigation$/, () => refreshPins()],
  [/^\/api\/(?:notifications(?:\?summary=1)?|review\?summary=1|watches\?summary=1)$/, () => void loadPersonalState().catch(() => {})],
  [/^\/api\/computer\/readiness$/, () => void loadReadiness()],
  // The open chat, with its notices, is read again with the route; another chat's view isn't shown.
  [/^\/api\/conversations\/\d+$/, () => {}],
  [/^\/api\/notifications\?conversationId=\d+$/, () => {}],
];
function reloadsFor(paths: string[]) {
  const runs = new Set<() => void>();
  for (const path of paths) {
    const known = missedReloads.find(([pattern]) => pattern.test(path));
    if (!known) return undefined;
    runs.add(known[1]);
  }
  return [...runs];
}
/** Decision 0105 (2a): what changed while the page wasn't listening is read again by the listeners its events would have run, and nothing else is. */
function catchUp(source: EventSource, changed: [string, number][], build: boolean) {
  for (const [key] of changed) {
    const at = key.indexOf(":"), type = at < 0 ? key : key.slice(0, at), id = at < 0 ? undefined : Number(key.slice(at + 1));
    if (!/^[A-Za-z]{1,40}$/.test(type)) continue;
    const data = type === "conversation" ? { type, id } : type === "commands" ? { type, conversationId: id } : { type };
    source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  // An update of the Host changes nothing in the workspace: its build is asked, as when the page comes back into view (0060).
  if (build) void checkHostBuild();
}

function connectEvents() {
  events?.close();
  streamOpened = Date.now();
  feedStream++;
  const since = feedCursor ? `&since=${encodeURIComponent(`${feedCursor.log}.${feedCursor.seq}`)}` : "";
  events = new EventSource(`/api/events?tab=${presenceTab}&visible=${document.visibilityState === "visible" ? 1 : 0}${since}`);
  const source = events;
  events.addEventListener("ready", event => {
    const stream = feedStream;
    let feed: Feed | undefined;
    try { feed = (JSON.parse((event as MessageEvent).data) as { feed?: Feed }).feed; } catch {}
    const first = !feedState;
    feedState = feed ? { stream, log: feed.log, vouched: false, heard: [] } : undefined;
    // Reads the Host didn't answer since the number's reads began are read again (one answered from what was kept may be older); one the page has no
    // loader for means reading everything. What follows is measured from here.
    const missed = reloadsFor(missedSince(feedMissed));
    feedMissed = missedReads();
    const changed = feed?.changed && feedCursor?.log === feed.log && missed ? feed.changed : undefined;
    // Decision 0081: the Host answers again: the live workspace replaces the copy.
    if (offlineStart()) { goLive(); return; }
    // Decision 0107 (2b-4): the copy's reach time moves on; and the Host is asked about the files it keeps (2c).
    copyReached();
    checkCopiedFiles();
    // Decision 0105 (2b-3a): the copy catches up from its own oldest number (the page's stays its own).
    if (feed) {
      feedNow = { log: feed.log, seq: feed.seq };
      void copyCatchUp(feed, since => api<Feed>(`/api/changes?since=${encodeURIComponent(`${since.log}.${since.seq}`)}`, { probe: true, live: true }));
    }
    // Decision 0105: the Host answered while the page showed this device's copy (or waited for it after): everything is read again in place (state.online
    // is false, below).
    const fromPreview = waitingForHost;
    if (fromPreview) previewAnswered();
    lastFound = Date.now();
    monitor.found();
    // The away chat hears it's connected now, whatever the reads after it do (an unchanged connection isn't told again by itself).
    if (fromPreview) reportAwayNow();
    reportPresence();
    // Decision 0064 (C7): the queue goes once the settings say it's still the same workspace (a reset in between reloads the page and drops it).
    // Decision 0105: after opening from the copy (whose session said paired), the Host's session comes first: a device it no longer knows keeps nothing,
    // and nothing is read again for it (a read finishing after the wipe would keep the copy again).
    if (!state.online && fromPreview) {
      state.online = true; renderOffline();
      void checkSession().then(() => { if (state.paired && !leavingForLive) void refresh().then(() => { afterPreview(); askFullCopy(); resumeCopyRereads(); flushWaiting(); if (feed) feedSettled(feed, stream); }); });
    }
    else if (!state.online) {
      state.online = true; renderOffline();
      // Decision 0105 (2a): only what changed while the stream was down is read again, and the open chat or page (it may show what was kept, or nothing).
      // The computer's readiness isn't a numbered change (it comes with the Host's own events): it's read again too (0080).
      if (changed) { catchUp(source, changed, true); for (const run of missed!) run(); void reloadRoute(); if (alwaysOn()) void loadReadiness(); flushWaiting(); feedSettled(feed!, stream); }
      else void refresh().then(() => { flushWaiting(); if (feed) feedSettled(feed, stream); });
    }
    else {
      if (chatAttention()) scheduleView(); flushWaiting();
      // Decision 0080: a change between the page's first read and its stream starting isn't missed (after a drop, refresh() above reads it again).
      if (alwaysOn()) void loadReadiness();
      // Decision 0105 (2a): the first stream brings what changed after the start's session, which its reads might have missed; one that replaced a stream
      // the page still thought was up brings what changed meanwhile, or the page reads everything when the log can't say.
      if (changed) { catchUp(source, changed, !first); for (const run of missed!) run(); if (!first) void reloadRoute(); feedSettled(feed!, stream); }
      else if (feed) void refresh().then(() => feedSettled(feed, stream));
    }
  });
  events.addEventListener("conversation", event => {
    if (museMode()) window.dispatchEvent(new Event("ox-search-changed"));
    const { id } = JSON.parse((event as MessageEvent).data) as { id: number };
    if (state.route.name === "chat" && state.route.id === id) scheduleView();
    scheduleList();
    window.dispatchEvent(new Event("ox-files"));
  });
  events.addEventListener("stream", event => stream(JSON.parse((event as MessageEvent).data) as StreamEvent));
  events.addEventListener("content", event => {
    const { epoch } = JSON.parse((event as MessageEvent).data) as { epoch: number };
    if (Number.isSafeInteger(epoch) && epoch >= 0 && epoch !== state.settings?.contentEpoch) reloadContent();
  });
  events.addEventListener("settings", () => { macUnlock = undefined; void loadSettings().then(() => { refreshSettings(); renderConversationHeader(); if (state.settings?.modelConnections) updateComposer(); refreshComputerPage("status", "agent"); refreshAppShell(); }).catch(() => {}); });
  events.addEventListener("devices", () => { void checkSession(); refreshSettings("security"); refreshComputerPage("devices"); });
  events.addEventListener("skills", () => { refreshSettings("profile"); refreshSkills(); if (state.review?.available) refreshReview(); });
  events.addEventListener("pages", () => {
    pagesChanged();
    browserPanel?.refresh(); computerView?.refresh();
    if (!state.agent && state.route.name === "chat") showComputer();
    if (state.agent === "browsers") refreshMuseAgent();

    void refreshOpenPages().then(() => {
      if (state.route.name !== "chat" || ![...state.view?.blocks ?? [], ...(state.view?.background ?? []).map(card => card.block)].some(block => JSON.stringify(block.kind).includes('"page"'))) return;
      const pending = (element: HTMLElement) => element.matches("[data-testid=pending-page]") || !!element.querySelector("[data-testid=pending-page]");
      for (const block of state.view!.blocks) {
        const cached = blockCache.get(block.id);
        if (cached && JSON.stringify(block.kind).includes('"page"') && !pending(cached.element)) blockCache.delete(block.id);
      }
      renderConversation(true);
      for (const thumb of document.querySelectorAll<HTMLImageElement>("[data-testid=pending-page] .page-thumb")) thumb.src = thumb.src.replace(/([?&]t=)\d+/, `$1${Date.now()}`);
      refreshSignIns();
    });
  });
  events.addEventListener("services", () => { if (state.route.name === "chat") void loadServices(state.route.id).catch(() => {}); });
  for (const [name, tabs] of [["services", ["services", "permissions"]], ["repositories", ["repositories", "services"]], ["secrets", ["secrets"]]] as const) {
    events.addEventListener(name, () => { for (const tab of tabs) refreshSettings(tab); });
  }
  // Decision 0063: the Connectors page follows the same changes as Settings › Connectors.
  for (const name of ["services", "repositories"]) events.addEventListener(name, () => connectorsPage?.directory.refresh());
  events.addEventListener("schedules", () => {
    if (state.settings?.features?.routineSettings) refreshSettings("general");
    if (proactiveMode()) refreshGoals();
    if (museMode()) window.dispatchEvent(new Event("ox-schedules-changed"));
    if (museMode()) refreshMuseAgent();
    if (state.personal?.available) { refreshAutomations(); refreshHome(); }
    if (state.route.name === "schedules" && !document.querySelector(".dialog, .menu")) { schedulesRequested = false; renderMain(); return; }
    refreshSchedules();
  });
  events.addEventListener("todos", refreshPersonal);
  events.addEventListener("todos", refreshGoals);
  events.addEventListener("goals", refreshGoals);
  events.addEventListener("library", () => { refreshPins(); refreshLibrary(); refreshDiscovery(); checkCopiedFiles(); if (museMode()) { refreshMuseAgent(); window.dispatchEvent(new Event("ox-search-changed")); } });
  events.addEventListener("identity", () => { if (museMode()) refreshMuseAgent(); });
  events.addEventListener("commands", event => {
    try { runCard?.changed((JSON.parse((event as MessageEvent).data) as { conversationId: number }).conversationId); } catch {}
  });
  events.addEventListener("approvalHistory", () => { if (museMode()) refreshMuseAgent(); if (state.view?.allowed && state.route.name === "chat") scheduleView(); });
  events.addEventListener("computer", () => { macUnlock = undefined; if (document.querySelector('[data-testid="follow-tabs-allow"]')) unlockState(); if (museMode() && state.agent === "activity") refreshMuseAgent(); refreshComputerPage("agent"); readChatComputer(); });
  events.addEventListener("discovery", refreshDiscovery);
  events.addEventListener("notifications", refreshPersonal);
  events.addEventListener("notifications", () => { refreshNoticeDetails(); if (state.route.name === "chat" && state.route.id !== null && visibleChat(state.route.id)) scheduleView(); });
  events.addEventListener("review", refreshReview);
  events.addEventListener("watches", refreshAutomations);
  events.addEventListener("watches", () => { if (museMode()) refreshMuseAgent(); });
  events.addEventListener("review", () => { if (museMode()) refreshMuseAgent(); });
  events.addEventListener("settings", refreshHome);
  events.addEventListener("ping", () => monitor.heard());
  events.addEventListener("host", event => {
    const value = JSON.parse((event as MessageEvent).data) as { power?: Power | null; closing?: boolean; readiness?: Readiness };
    if (value.readiness && alwaysOn()) heardReadiness(value.readiness);
    monitor.heard();
    monitor.hostEvent({ ...value.power !== undefined ? { power: value.power } : {}, ...value.closing ? { closing: true } : {} });
  });
  for (const name of numberedEvents) events.addEventListener(name, feedHeard);
  events.onerror = () => {
    feedStream++;
    attentionEpoch++;
    monitor.lost();
    if (state.online) { state.online = false; renderOffline(); }
    void checkSession();
  };
}

// Decision 0294: the app says the device changed network (what was connected on the one before is dead, though nothing says so), or that the Host answers again.
window.addEventListener("openox-network", () => {
  attentionEpoch++;
  if (!state.paired || !appShell()) return;
  monitor.network(true);
  void checkHost().then(check => heardBack(check));
  connectEvents();
});

/** Decision 0081: from an offline start, the live workspace: the app checks the Host and opens it, a browser loads the page again (the service worker
 * keeps the copy's page if the Host still doesn't answer). */
let goingLive: ReturnType<typeof setTimeout> | undefined;
/** `asked`: the person's Try again, which isn't held back by the wait between automatic attempts. */
function goLive(asked = false) {
  if (asked && goingLive !== undefined) { clearTimeout(goingLive); goingLive = undefined; }
  if (goingLive !== undefined) return;
  // A photo being picked or kept, a message being queued, or someone who is speaking, finishes first.
  if (nativePicking > 0 || keepingNow > 0 || state.sending || localSpeech() && dictating() || awaitingWords()) { goingLive = setTimeout(() => { goingLive = undefined; goLive(asked); }, 1_500); return; }
  // A page that came back offline (the Host answered its stream but too slowly for the page) waits a little before trying again.
  let last = 0;
  try { last = Number(localStorage.getItem("ox.goLive") ?? 0); } catch {}
  const wait = asked ? 0 : Math.max(0, last + 20_000 - Date.now());
  goingLive = setTimeout(() => {
    try { localStorage.setItem("ox.goLive", String(Date.now())); } catch {}
    // What's being written, in this chat and others, goes with it (the apps open the live page in a new view, so it's kept in local storage).
    carryOver(true);
    const native = nativeShell();
    if (native?.retry) { goingLive = undefined; native.retry(); } else location.reload();
  }, nativeShell()?.retry ? 0 : wait);
}
/** Decision 0105: opening from this device's copy. Changes wait ("Wait a moment: updating."); "Updating…" shows if the Host takes more than half a second;
 * after 10 s without it, the connection status (0064) takes over. */
let previewSaid = false, previewTimers: ReturnType<typeof setTimeout>[] = [], waitingForHost = false, pushWaits = false;
/** Decision 0105 (1c): this is the app's saved page, opened at once while the app checks the Host; from here it runs as the live page. `leavingForLive`: it
 * asked the app for the live page (a newer Host build), so nothing more is read here. */
let savedOpening = false, leavingForLive = false;
/** Decision 0105 (1c): what the page last told the app about fast opening, so each page says it once and again only when it changes. */
let fastReported: boolean | undefined;
function reportFastOpen(on: boolean) {
  if (fastReported === on) return;
  fastReported = on;
  // With this page's build: the app opens its saved page first only when it's this build's (an older one wouldn't know it's opening).
  nativeShell()?.fastOpen?.(on, pageBuild());
}
function startPreview() {
  waitingForHost = true;
  pushWaits = true;
  state.online = false;
  previewTimers = [setTimeout(() => { previewSaid = true; drawConnection(); }, 500), setTimeout(previewTimedOut, 10_000)];
  drawConnection();
}
/** 10 s without the Host: the copy stops answering reads (they go to the Host, and back to the copy only if it can't be reached), and the connection is
 * checked as when it drops (0064); changes still wait until the Host answers. */
function previewTimedOut() {
  if (!waitingForHost) return;
  endPreview();
  if (!monitor.troubled) monitor.lost(t("connProbeTimeout"));
  drawConnection();
  // The Host's session, not the copy's, says whether this device is still paired.
  void checkSession();
  void checkHost().then(check => heardBack(check));
  // What the away chat wasn't told while the copy showed (the connection may have settled on its cause by now, and an unchanged one isn't told again).
  reportAwayNow();
}
/** The Host answered (the ready handler asks its session first, as any live start does, 0081): what only the Host has (open pages, media, notifications)
 * comes now. */
function previewAnswered() {
  waitingForHost = false;
  previewSaid = false;
  endPreview();
  for (const timer of previewTimers) clearTimeout(timer);
  previewTimers = [];
  drawConnection();
  void refreshOpenPages().catch(() => {});
  void loadMedia().then(() => composerRefs?.addMic());
  if (pushWaits) { pushWaits = false; void syncPush().catch(() => {}); }
}
/** Pairing shown instead: the opening ends, with nothing more to wait for. */
function cancelPreview() {
  if (!waitingForHost && !previewTimers.length) return;
  waitingForHost = false;
  pushWaits = false;
  previewSaid = false;
  endPreview();
  for (const timer of previewTimers) clearTimeout(timer);
  previewTimers = [];
}
/** After the first live read: what was drawn from the copy's settings (an open Settings page, the header, the Computer page) is drawn again. */
function afterPreview() { refreshSettings(); renderConversationHeader(); refreshComputerPage("status", "agent"); refreshAppShell(); }
/** An offline start with nothing kept on this device: what the app's own "Can't reach" says, and Try again. */
function renderNoCopy() {
  const retry = h("button", { type: "button", className: "button primary", "data-testid": "offline-no-copy-retry", onclick: () => goLive(true) }, t("connTryAgain"));
  app.replaceChildren(h("main", { className: "pair-page", "data-testid": "offline-no-copy" }, h("div", { className: "pair-card" },
    h("h1", {}, t("offlineNoCopyTitle")), h("p", { className: "muted" }, t("offlineNoCopyBody")), retry)));
  // The stream answering means the Host is back.
  connectEvents();
}

async function checkSession() {
  const stream = events, device = state.deviceID;
  try {
    // Decision 0105 (2a): a check, often made while the stream is down; it doesn't count as a read the page holds.
    const session = await api<PairingState>("/api/session", { probe: true });
    if (state.settings?.features?.signOutReview && (stream !== events || state.deviceID !== device)) return;
    document.documentElement.toggleAttribute("data-reach-steps", session.nativeApps === true);
    if (state.settings?.features?.signOutReview) {
      if (state.paired && session.paired === false && session.device === null) await showSignedOut(session);
      return;
    }
    if (!session.paired) {
      // Decision 0081: revoked or signed out (here or in another tab), this device keeps nothing of the Host.
      void forgetHost();
      state.paired = false; localEntry = session.localEntry === true; pairAppHint = session.nativeApps === true; events?.close(); renderPairing();
    }
  } catch {}
}

async function refresh() {
  void loadPersonalState().catch(failed);
  await Promise.all([loadSettings(), loadConversations()]).catch(failed);
  if (museMode()) await loadMainChat().catch(failed);
  if (museMode()) { void loadPinnedSpaces(); refreshLibrary(); refreshDiscovery(); }
  refreshSchedules();
  refreshSkills();
  await reloadRoute();
}

/** The open chat or page, read again. */
async function reloadRoute() {
  if (state.route.name === "chat") await loadView();
  // Decision 0063: the Connectors page keeps its place and any connection being set up (a rebuild would cancel it); its directory reads itself again.
  else if (state.route.name === "connectors" && connectorsPage?.element.isConnected && connectorsPageAvailable()) connectorsPage.directory.refresh();
  // Decision 0107 (2d-1): a Space showing its page kept here isn't drawn again as the Host comes back (what was done in the page would be lost): it's read
  // again in place, and the page's line offers Show live.
  else if (state.route.name === "space" && (portableSpaceActive(state.route.id) || keptViewerOpen(state.route.id) ||
    main?.querySelector('[data-testid="space-canvas"] [data-kept]'))) refreshLibrary();
  else renderMain();
}

function renderOffline() {
  document.querySelector(".offline")?.remove();
  // Decision 0064 (C1): in the app shell the one connection pill speaks for the connection.
  if (!state.online && state.paired && !appShell()) document.body.append(h("div", { className: "offline", role: "status" }, t("offline")));
  if (museMode()) refreshMuseAgent();
}

/** Decision 0042: the Host's own address offers "Open on this Mac" (the Host opens a one-use link in its owner's session). */
let localEntry = false;
// Decision 0047: the Host has OPENOX_NATIVE_APPS, so iPhone browsers on the pairing page hear about the app.
let pairAppHint = false;
let pairingRevision = 0;
function localEntryCard() {
  if (!localEntry) return null;
  const mac = /Mac/.test(navigator.platform);
  const status = h("p", { className: "muted pair-local-status", role: "status", "data-testid": "pair-local-status", hidden: true });
  const open: HTMLButtonElement = h("button", { type: "button", className: "button primary wide large", "data-testid": "pair-local-open", onclick: async () => {
    open.disabled = true;
    try {
      await api("/api/local-entry", { method: "POST" });
      status.textContent = t("pairLocalOpening");
      // If the link opened in another tab of this browser, the sign-in is shared: continue here too.
      const watch = setInterval(() => {
        if (!open.isConnected) { clearInterval(watch); return; }
        void api<{ paired: boolean }>("/api/session").then(current => { if (current.paired && open.isConnected) { clearInterval(watch); void start(); } }, () => {});
      }, 2000);
      setTimeout(() => clearInterval(watch), 120_000);
    } catch (error) { status.textContent = hostText(error instanceof Error ? error.message : String(error)); }
    status.hidden = false;
    setTimeout(() => { open.disabled = false; }, 3000);
  } }, t(mac ? "pairLocalOpenMac" : "pairLocalOpenComputer")) as HTMLButtonElement;
  return h("div", { className: "pair-local", "data-testid": "pair-local" }, h("p", { className: "muted" }, t(mac ? "pairLocalBodyMac" : "pairLocalBodyComputer")), open, status,
    h("p", { className: "pair-local-or" }, t("pairLocalOr")));
}
function renderPairing() {
  closeTalk();
  document.documentElement.removeAttribute("data-voice-steer");
  document.documentElement.removeAttribute("data-local-speech");
  // Decision 0105: a device shown pairing (removed on the Host, or signed out) isn't opening from the copy any more.
  cancelPreview();
  // Decision 0107 (2b-2b): nor asked about its copy (the answer went with it, and one given now would outlive it).
  document.querySelector('dialog[data-testid="full-copy-question"]')?.dispatchEvent(new Event("cancel"));
  // Decision 0064: signed out, nothing is "away": pairing again reaches the Host at once.
  monitor.reset();
  foregroundRequest++; requestedNotice = undefined; clearForegroundNotices();
  if (museMode()) closeViewerIn(document.body);
  state.unavailableChats.clear();
  attentionEpoch++; noticeProblems.clear(); closeNoticeDetails(); closePersonalView();
  document.documentElement.removeAttribute("data-muse");
  applyMuseAccent(false);
  closeMuseAgent();
  renderOffline();
  forgetSpeech();
  closeReviewView();
  closeAutomationsView();
  closeHomeView();
  closeGoalsView();
  closeLibraryView();
  closeDiscoveryView();
  clearTimeout(pinsTimer); pinsRequest++;
  workbench = undefined; state.pinnedSpaces = []; state.pinnedError = false;
  blockCache.clear();
  transcriptRoot = undefined;
  const code = h("input", { className: "field code-field", inputmode: "text", autocomplete: "one-time-code", autocapitalize: "characters", spellcheck: "false",
    placeholder: "ABCD-EFGH", maxlength: 12, required: true, "aria-label": t("pairCode"), "data-testid": "pair-code" });
  const guess = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "Android"
    : /Mac/.test(navigator.platform) ? "Mac" : /Win/.test(navigator.platform) ? "Windows" : "Browser";
  const name = h("input", { className: "field", value: guess, maxlength: 80, required: true, "aria-label": t("deviceName"), "data-testid": "pair-name" });
  if (linkedCode) code.value = linkedCode;
  const button = h("button", { type: "submit", className: `button ${localEntry ? "secondary" : "primary"} wide large`, "data-testid": "pair-submit" }, t("pair"));
  const native = pairAppHint && !localEntry && !linkedCode && window.top === window ? nativeShell() : null;
  const hosts = native?.hostSwitch === true && native.previewWorkspace && typeof native.showHosts === "function"
    ? h("button", { type: "button", className: "button secondary wide large", "data-testid": "pair-hosts",
      onclick: () => { code.blur(); name.blur(); native.showHosts(); } }, t("connAppSwitchTitle")) : null;
  if (hosts) { name.defaultValue = guess; pairingRevision++; }
  const message = h("p", { className: "form-error", role: "alert", "data-testid": "pair-error" });
  const appHint = pairAppHint && /iPhone|iPad/.test(navigator.userAgent) && !nativeShell()
    ? h("p", { className: "pair-app-hint", "data-testid": "pair-app-hint" },
      h("a", { href: "https://testflight.apple.com/join/GeQzMpqR", target: "_blank", rel: "noopener" }, t("pairAppHint"))) : null;
  const form = h("form", { className: "pair-card", onsubmit: async (event: Event) => {
    event.preventDefault();
    if (hosts) hosts.disabled = true;
    button.disabled = true;
    button.textContent = t("pairing");
    message.textContent = "";
    try {
      await api("/api/pair", { method: "POST", json: { code: code.value, name: name.value } });
      linkedCode = "";
      await start();
    } catch (error) {
      message.textContent = hostText(error instanceof Error ? error.message : String(error));
      if (hosts) hosts.disabled = false;
      button.disabled = false;
      button.textContent = t("pair");
      if (code.isConnected) code.focus();
    }
  } },
    h("img", { src: "/icon.svg", alt: "", className: "pair-icon", width: 52, height: 52 }),
    // Decision 0047/0051: a code that arrived in the link is already filled in, so the page only asks to connect.
    h("div", { className: "pair-heading" }, h("h1", {}, t(localEntry ? "pairLocalTitle" : "pairTitle")),
      localEntry ? null : h("p", { className: "muted", "data-testid": "pair-body" }, t(linkedCode && pairAppHint ? "pairLinkedBody" : "pairBody"))),
    localEntryCard(),
    h("label", { className: "stack" }, h("span", { className: "label" }, t("pairCode")), code),
    h("label", { className: "stack" }, h("span", { className: "label" }, t("deviceName")), name),
    message, button, hosts, appHint);
  app.replaceChildren(h("main", { className: hosts ? "pair-page pair-recovery" : "pair-page" }, form));
  (linkedCode ? button : localEntry ? form.querySelector<HTMLElement>('[data-testid="pair-local-open"]')! : code).focus();
}

function setCollapsed(collapsed: boolean) {
  attentionEpoch++;
  state.collapsed = collapsed;
  localStorage.setItem("ox.sidebar", collapsed ? "collapsed" : "open");
  app.querySelector<HTMLElement>(".shell")?.setAttribute("data-collapsed", String(collapsed));
  // App shell: ≡ lives in the shell's header, so the page itself doesn't change.
  if (appShell()) { refreshAppShell(); return; }
  if (state.route.name === "chat") renderConversationHeader(); else renderMain();
}

function syncDrawer() {
  app.querySelector<HTMLElement>(".shell")?.setAttribute("data-drawer", state.drawer ? "open" : "closed");
  const column = sidebarColumn();
  sidebar?.toggleAttribute("inert", !column && !state.drawer);
  if (appShell()) {
    // Phones: the open sidebar is modal; the page card behind it only closes it.
    for (const element of [main, workbench?.element, shellHeader?.element, shellTabbar, app.querySelector(".desktop-rail")]) element?.toggleAttribute("inert", !column && state.drawer);
    shellHeader?.update();
    // Decision 0062: a toast showing moves onto the open sidebar's bottom bar, or back above the page's box as it closes.
    if (document.querySelector("body > .toasts")?.childElementCount) placeToasts();
  }
}

function openDrawer() {
  // App shell: a Space's side chat replaces the sidebar, so there's nothing to open.
  if (appShell() && !sidebar) return;
  attentionEpoch++;
  if (sidebarColumn()) { setCollapsed(false); return; }
  state.drawer = true;
  renderSidebarList();
  syncDrawer();
  if (appShell()) {
    haptic("light");
    // Keyboards land on the open page's row; touch screens don't, so no focus ring appears under a finger.
    if (!matchMedia("(hover: none)").matches) (sidebar?.querySelector<HTMLElement>('.app-row[aria-current="page"]') ?? sidebar?.querySelector<HTMLElement>(".app-row"))?.focus({ preventScroll: true });
    return;
  }
  (sidebar?.querySelector<HTMLElement>(".conversation-row") ?? sidebar?.querySelector<HTMLElement>('[data-testid="library-search"]')
    ?? sidebar?.querySelector<HTMLElement>('[data-testid="close-sidebar"]'))?.focus({ preventScroll: true });
}

function closeDrawer() {
  if (!state.drawer) return;
  attentionEpoch++;
  state.drawer = false;
  // App shell: a tap on the page card leaves focus on the page itself, so it goes back to ≡ as it does from inside the sidebar.
  const restore = sidebar?.contains(document.activeElement) || appShell() && document.activeElement === document.body;
  syncDrawer();
  if (restore) (appShell() ? shellHeader?.element.querySelector<HTMLElement>('[data-testid="app-menu-button"]')
    : main?.querySelector<HTMLElement>('[data-testid="open-sidebar"]'))?.focus({ preventScroll: true });
  if (appShell()) haptic("light");
  if (chatAttention()) scheduleView();
}

function startNewChat(event: Event) {
  closeDrawer();
  if (state.route.name === "chat" && state.route.id === null && (location.hash === "" || location.hash === "#/")) {
    event.preventDefault();
    if (state.view?.summary.id === PENDING) return;
    composerRefs?.textarea.focus();
  }
}

function renderShell(parked?: HTMLTextAreaElement) {
  const background = contextRoute();
  sidebar = background ? undefined : h("aside", { className: "sidebar", "aria-label": t("conversations"), ...(museMode() ? { "data-testid": "muse-sidebar" } : {}) });
  main = background ? h("section", { className: "main muse-context-chat", "data-testid": "space-context-chat", "aria-label": t("museNewSide") }) : h("main", { className: "main" });
  workbench = background ? { element: h("main", { className: "main muse-workbench" }), route: background } : undefined;
  const scrim = h("div", { className: "scrim", "aria-hidden": "true", onclick: () => closeDrawer() });
  const shellMode = appShell();
  if (shellMode) { initMuseNav(museHost); shellHeader = appHeader(shellHost); stageStatus = shellHeader.status; shellTabbar = updateTabbar(null, shellHost, shellWhere()); }
  else { shellHeader = undefined; shellTabbar = undefined; }
  const shell = h("div", { className: `shell${museMode() ? " muse-shell" : ""}${shellMode ? " app-shell" : ""}`, "data-drawer": state.drawer ? "open" : "closed", "data-collapsed": String(state.collapsed),
    "data-agent": museMode() && state.agent ? "open" : "closed", "data-page": state.route.name, "data-context": background ? "space" : null },
  museMode() && !shellMode ? rail() : null, sidebar ?? null, main, workbench?.element ?? null, shellHeader?.element ?? null, shellTabbar ?? null,
  shellMode ? h("div", { className: "app-edge", "aria-hidden": "true" }) : null,
  museMode() && state.agent ? museAgent(museHost, state.agent) : null, scrim);
  app.replaceChildren(shell);
  if (uiPolish()) app.prepend(h("a", { href: "#transcript", className: "skip-transcript", "data-testid": "skip-transcript",
    onclick: (event: Event) => { event.preventDefault(); transcriptRoot?.focus({ preventScroll: true }); } }, t("skipTranscript")));
  if (shellMode) swipeSidebar(shell, shellHost);
  renderSidebar();
  if (workbench) { renderWorkbench(workbench.element, workbench.route); clearChatView(); renderChat(); }
  else renderMain(parked);
  syncDrawer();
}

function renderSidebar() {
  if (museMode()) { renderMuseSidebar(); return; }
  if (!sidebar) return;
  const route = state.route;
  const phone = !wide.matches;
  const profile = state.settings?.profile.name ?? "";
  const preview = state.personal?.available === true;
  sidebar.setAttribute("aria-label", t(preview ? "personalNavigation" : "conversations"));
  const personalLinks = preview ? [
    h("a", { href: "#/home", className: `nav-row personal-nav${route.name === "home" ? " active" : ""}`, "data-testid": "nav-home",
      "aria-current": route.name === "home" ? "page" : null, onclick: () => closeDrawer() }, icon("host"), h("span", { className: "row-title" }, t("personalHome"))),
    h("a", { href: "#/todos", className: `nav-row personal-nav${route.name === "todos" ? " active" : ""}`, "data-testid": "nav-todos",
      "aria-current": route.name === "todos" ? "page" : null, onclick: () => closeDrawer() }, icon("check"), h("span", { className: "row-title" }, t("todoTasks"))),
    h("a", { href: "#/inbox", className: `nav-row personal-nav${route.name === "inbox" ? " active" : ""}`, "data-testid": "nav-inbox",
      "aria-current": route.name === "inbox" ? "page" : null, onclick: () => closeDrawer() }, icon("inbox"), h("span", { className: "row-title" }, t("noticeInbox")),
      h("span", { className: "personal-badge", "data-testid": "inbox-unread" })),
    ...(state.watches?.available ? [h("a", { href: "#/activity", className: `nav-row personal-nav${route.name === "automations" || route.name === "schedules" ? " active" : ""}`, "data-testid": "nav-activity",
      "aria-current": route.name === "automations" || route.name === "schedules" ? "page" : null, onclick: () => closeDrawer() }, icon("clock"), h("span", { className: "row-title" }, t("personalActivity")))] : []),
    ...(state.review?.available ? [h("a", { href: "#/memory", className: `nav-row personal-nav${route.name === "review" ? " active" : ""}`, "data-testid": "nav-review",
      "aria-current": route.name === "review" ? "page" : null, onclick: () => closeDrawer() }, icon("shield"), h("span", { className: "row-title" }, t("reviewTitle")),
      h("span", { className: "personal-badge", "data-testid": "review-pending" }))] : []),
  ] : [];
  sidebar.replaceChildren(
    h("div", { className: "sidebar-head" },
      h("a", { href: "#/", className: "brand", onclick: startNewChat }, h("img", { src: "/icon.svg", alt: "", width: 26, height: 26 }), h("span", { className: "brand-name" }, t("appName"))),
      h("button", { type: "button", className: "icon-button", "aria-label": t("closeSidebar"), title: t("closeSidebar"), "data-testid": "close-sidebar",
        onclick: () => phone ? closeDrawer() : setCollapsed(true) }, icon(phone ? "close" : "sidebar"))),
    ...(phone && !preview ? [] : [h("nav", { className: "sidebar-nav", "aria-label": t(preview ? "personalNavigation" : "conversations") },
      ...(phone ? [] : [h("a", { href: "#/", className: `nav-row${route.name === "chat" && route.id === null ? " active" : ""}`, "data-testid": "new-chat", onclick: startNewChat }, icon("pencil"), h("span", {}, t("newChat")))]),
      ...personalLinks)]),
    h("div", { className: "sidebar-search", role: "search" }, h("input", { type: "search", className: "field search-field", placeholder: t("searchConversations"),
      "aria-label": t("searchConversations"), value: state.search, autocomplete: "off", "data-testid": "conversation-search",
      oninput: (event: Event) => { state.search = (event.currentTarget as HTMLInputElement).value; renderSidebarList(); } })),
    h("nav", { className: "conversation-list", "data-testid": "conversation-list", "aria-label": t("conversations") }),
    phone
      ? h("div", { className: "sidebar-foot drawer-foot" },
        h("a", { href: "#/", className: "button accent", "data-testid": "new-chat", onclick: startNewChat }, icon("pencil", 18), h("span", {}, t("newChat"))),
        h("a", { href: "#/settings", className: "icon-button outlined", "aria-label": t("settings"), title: t("settings"), "data-testid": "nav-settings", onclick: () => closeDrawer() }, icon("gear")))
      : h("div", { className: "sidebar-foot" },
        h("a", { href: "#/settings", className: "profile-row", "data-testid": "nav-settings" },
          h("span", { className: "profile-avatar", "aria-hidden": "true" }, (profile.trim()[0] ?? "O").toUpperCase()),
          h("span", { className: "profile-text" }, h("span", { className: "profile-name" }, profile || t("appName")), h("span", { className: "profile-sub" }, t("settings"))),
          icon("gear", 18))));
  renderSidebarList();
  updateInboxBadge();
  updateReviewBadge();
}

function renderMuseSidebar() {
  if (appShell()) { refreshAppShell(true); return; }
  renderMuseRail();
  if (!sidebar) return;
  const shell = app.querySelector<HTMLElement>(".muse-shell");
  shell?.setAttribute("data-page", state.route.name);
  if (state.route.name === "library") { renderLibrarySidebar(sidebar, state.route.section, closeDrawer); return; }
  sidebar.setAttribute("data-testid", "muse-sidebar");
  const dots = h("button", { type: "button", className: "icon-button", "aria-label": t("moreOptions"), "data-testid": "muse-chat-menu",
    onclick: () => menu(dots, [{ label: t("museNewSide"), icon: "plus", testID: "muse-menu-side", run: () => go("#/side") },
      { label: t("closeSidebar"), icon: "sidebar", testID: "muse-hide-sidebar", run: () => wide.matches ? setCollapsed(true) : closeDrawer() }]) }, icon("more", 18));
  sidebar.replaceChildren(h("div", { className: "muse-sidebar-search" }, h("label", {}, icon("search", 16),
    h("input", { type: "search", placeholder: t("museSearch"), "aria-label": t("searchConversations"), value: state.search, "data-testid": "conversation-search",
      oninput: (event: Event) => { state.search = (event.currentTarget as HTMLInputElement).value; renderSidebarList(); } })), dots),
  h("a", { href: "#/main", className: `muse-main-chat${state.route.name === "chat" && state.route.main ? " active" : ""}`,
    "aria-current": state.route.name === "chat" && state.route.main ? "page" : null, "data-testid": "muse-main-chat", onclick: () => closeDrawer() }, h("span", {}, t("museMainChat"))),
  h("div", { className: "muse-side-heading" }, h("span", {}, t("museSideChats")),
    h("a", { href: "#/side", className: "icon-button", "aria-label": t("museNewSide"), title: t("museNewSide"), "data-testid": "muse-new-side", onclick: () => closeDrawer() }, icon("plus", 18))),
  h("nav", { className: "conversation-list", "data-testid": "conversation-list", "aria-label": t("museSideChats") }));
  renderSidebarList();
}

function groupLabel(time: number) {
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), day = 86_400_000;
  return time >= today ? t("today") : time >= today - day ? t("yesterday") : time >= today - 7 * day ? t("previous7") : time >= today - 30 * day ? t("previous30") : t("older");
}

/** A chat's title as shown: an import's "Main chat (from iPhone)" is in this device's language (decision 0083). */
const chatTitle = (item: { title: string; from?: ImportedFrom }) => importedTitle(item.title, item.from) || t("untitled");
/** Decision 0083: "From iPhone" on a chat an import added, while it can be undone (the imported Main chat's title says it already). */
const chatFrom = (item: Summary) => combineOn() && item.from && !item.from.mainChat && item.from.until > Date.now() ? fromLabel(item.from) : "";
/** Decision 0113: the mark on a chat whose finished request waits for the person's review. */
const chatReview = (item: Summary) => reviewCardOn() && item.review === true;

function renderSidebarList() {
  const list = sidebar?.querySelector<HTMLElement>(".conversation-list");
  if (!list) return;
  const scroll = list.scrollTop;
  const current = state.route.name === "chat" ? state.route.id : null;
  const groups = new Map<string, Summary[]>();
  const query = state.search.trim().toLocaleLowerCase();
  const shown = query ? state.conversations.filter(item => chatTitle(item).toLocaleLowerCase().includes(query)) : state.conversations;
  if (museMode()) {
    const counts = new Map((state.personal?.available ? state.personal.conversationCounts ?? [] : []).map(row => [row.id, row.unreadCount]));
    const indicator = (id: number, unread: boolean) => counts.has(id) ? h("span", { className: "muse-chat-notice-count",
      "data-testid": `chat-notice-count-${id}`, "aria-label": t("noticeUnreadCount", { count: counts.get(id)! }) }, String(counts.get(id)))
      : unread ? h("span", { className: "dot unread", role: "img", "aria-label": t("noticeUnread") }) : null;
    const mainChat = sidebar?.querySelector('[data-testid="muse-main-chat"], [data-testid="app-row-chat"]');
    const shownBadge = mainChat?.querySelector(".muse-chat-notice-count, .dot");
    const badge = state.mainChatID === null ? null : indicator(state.mainChatID, state.conversations.some(item => item.id === state.mainChatID && item.unread));
    if (shownBadge?.outerHTML !== badge?.outerHTML) { shownBadge?.remove(); if (badge) mainChat?.append(badge); }
    // Decision 0062: archived chats leave the app shell's Side chats (Data controls lists them); pinned ones come first from the Host.
    const shell = appShell();
    const hideBackground = proactiveMode() || state.settings?.features?.richPages === true;
    const sides = shown.filter(item => item.id !== state.mainChatID && !(hideBackground && item.background) && !(shell && item.archived));
    const existing = new Map<string, HTMLElement>();
    const rowOf = (entry: HTMLElement) => entry.matches("a") ? entry : entry.querySelector<HTMLElement>(":scope > a")!;
    for (const child of [...list.children]) {
      const row = child instanceof HTMLElement ? shell ? child.matches(".chat-row-wrap") ? rowOf(child) : null : child.matches("a.conversation-row") ? child : null : null;
      if (row?.dataset.testid) existing.set(row.dataset.testid, child as HTMLElement);
      else child.remove();
    }
    let at: Element | null = list.firstElementChild;
    for (const item of sides) {
      const key = `conversation-${item.id}`, badge = counts.has(item.id) ? `n${counts.get(item.id)}` : item.unread ? "u" : "";
      const from = chatFrom(item), waiting = shell && chatWaiting(item.id), asks = shell && chatDeleteAsks(item.id);
      const signature = [chatTitle(item), item.id === current, item.busy, badge, shell && item.favorite, from, chatReview(item), waiting, asks].join("\u0000");
      let entry = existing.get(key);
      existing.delete(key);
      if (!entry) {
        const link = h("a", { href: `#/c/${item.id}`, className: "conversation-row", "data-testid": key, ...shell ? { "data-chat": String(item.id), draggable: "false" } : {},
          onclick: () => closeDrawer() }, h("span", { className: "row-title" }));
        // Decision 0062 (N11): with a mouse, the row's ⋯ shows on hover.
        const more: HTMLButtonElement | null = shell ? h("button", { type: "button", className: "app-row-more", "aria-haspopup": "menu", title: t("moreOptions"),
          "aria-label": t("appRowOptions", { name: chatTitle(item) }), "data-testid": `chat-more-${item.id}`,
          onclick: () => shellHost.chatMenu(item.id, link, more!) }, icon("more", 18)) : null;
        entry = more ? h("div", { className: "app-row-wrap chat-row-wrap", "data-chat": String(item.id) }, link, more) : link;
      }
      const row = rowOf(entry);
      if (row.dataset.signature !== signature) {
        row.dataset.signature = signature;
        row.className = `conversation-row${item.id === current ? " active" : ""}`;
        if (item.id === current) row.setAttribute("aria-current", "page"); else row.removeAttribute("aria-current");
        const title = row.querySelector(".row-title")!;
        if (title.textContent !== chatTitle(item)) title.textContent = chatTitle(item);
        const spinner = row.querySelector(":scope > .ox-loader");
        if (item.busy && !spinner) title.after(loader(12)); else if (!item.busy) spinner?.remove();
        for (const old of row.querySelectorAll(":scope > .muse-chat-notice-count, :scope > .dot, :scope > .chat-pin, :scope > .chat-from, :scope > .chat-review, :scope > .chat-waiting")) old.remove();
        if (from) row.append(h("span", { className: "chat-from", "data-testid": `chat-from-${item.id}` }, from));
        if (chatReview(item)) row.append(h("span", { className: "chat-review", "data-testid": `chat-review-${item.id}` }, t("reviewMark")));
        if (shell && item.favorite) row.append(h("span", { className: "chat-pin", role: "img", "aria-label": t("appPinned"), "data-testid": `chat-pinned-${item.id}` }, icon("pin", 14)));
        const mark = indicator(item.id, item.unread);
        if (mark) row.append(mark);
        // Decision 0105 (step 3, 3d): changed here without the Host, its second line says so until the Host has it.
        if (waiting) row.append(h("span", { className: "chat-waiting", "data-testid": `chat-waiting-${item.id}` }, t("editWaiting")));
        // 3e: deleted here without the Host and changed there since, it's back with the Host's question, under its row, until it's answered.
        entry.querySelector(":scope > .chat-asks")?.remove();
        if (asks) entry.append(h("div", { className: "chat-asks delete-asks", "data-testid": `chat-asks-${item.id}` }, h("span", { className: "delete-asks-line" }, deleteAsksLine()),
          h("div", { className: "delete-asks-actions" },
            h("button", { type: "button", className: "button danger small", "data-testid": `chat-asks-delete-${item.id}`,
              onclick: () => void answerDelete(String(item.id), true).then(() => { if (shownId() === item.id) leftChat(item.id); }) }, t("delete")),
            h("button", { type: "button", className: "button secondary small", "data-testid": `chat-asks-keep-${item.id}`, onclick: () => void answerDelete(String(item.id), false) },
              t("editKeep")))));
        entry.querySelector<HTMLElement>(":scope > .app-row-more")?.setAttribute("aria-label", t("appRowOptions", { name: chatTitle(item) }));
      }
      if (entry !== at) list.insertBefore(entry, at); else at = at.nextElementSibling;
    }
    for (const stale of existing.values()) stale.remove();
    // Rich pages: an unsent new side chat is shown selected at the top until it's saved as a real chat.
    if (richPagesOn() && state.route.name === "chat" && state.route.id === null && !state.route.main && !query)
      list.prepend(h("a", { href: "#/side", className: "conversation-row active", "aria-current": "page", "data-testid": "conversation-new-side", onclick: () => closeDrawer() },
        h("span", { className: "row-title" }, t("museNewSide"))));
    // Decision 0064 (C4): while the Host is away the pill says why the list can't be read again; the chats already shown stay, without a second error.
    const quietFailure = state.conversationsStatus === "failed" && conversationsLoaded && hostAway();
    if (state.conversationsStatus === "failed" && !quietFailure || state.conversationsStatus === "loading" && !conversationsLoaded) {
      const failed = state.conversationsStatus === "failed";
      list.prepend(h("div", { className: "list-status empty-list", role: failed ? "alert" : "status",
        "data-testid": failed ? "conversation-list-error" : "conversation-list-loading" },
      h("p", {}, t(failed ? "chatListFailed" : "chatListLoading")),
      failed ? h("button", { type: "button", className: "button secondary small", "data-testid": "conversation-list-retry",
        onclick: () => void loadConversations().catch(() => {}) }, t("chatListRetry")) : null));
    } else if (!sides.length && query) list.append(h("p", { className: "empty-list", "data-testid": "conversation-search-empty" }, t("noMatches")));
    list.scrollTop = scroll; return;
  }
  for (const item of shown) {
    const label = groupLabel(item.lastActivity ?? item.createdAt);
    groups.set(label, [...groups.get(label) ?? [], item]);
  }
  list.replaceChildren(...(shown.length ? [...groups].flatMap(([label, items]) => [h("div", { className: "section-label" }, label),
    ...items.map(item => h("a", { href: `#/c/${item.id}`, className: `conversation-row${item.id === current ? " active" : ""}`, "data-testid": `conversation-${item.id}`,
      "aria-current": item.id === current ? "page" : null, onclick: () => closeDrawer() },
      h("span", { className: "row-title" }, chatTitle(item)),
      chatReview(item) ? h("span", { className: "chat-review", "data-testid": `chat-review-${item.id}` }, t("reviewMark")) : null,
      item.busy ? h("span", { className: "row-loader", role: "img", "aria-label": t("working") }, loader(12))
        : item.unread ? h("span", { className: "dot unread", role: "img", "aria-label": "unread" }) : null))])
    : [h("p", { className: "empty-list", "data-testid": "conversation-search-empty" }, query ? t("noMatches") : t("noConversations"))]));
  list.scrollTop = scroll;
}

function agentPresence() {
  stageStatus = h("span", { className: "agent-presence-status", "data-testid": "agent-presence-status", hidden: true }, icon("tools", 14), h("span", {}));
  return h("div", { className: "agent-presence", "data-testid": "agent-presence" },
    h("button", { type: "button", className: "agent-presence-avatar", "data-testid": "agent-presence-avatar", "aria-label": t("museOpenAgent"), title: t("museOpenAgent"),
      onclick: () => museHost.openAgent("activity", true) }, h("img", { src: avatarURL(museHost), alt: "", width: 56, height: 56, "data-muse-avatar": "" })),
    h("div", { className: "agent-presence-pill", role: "status" }, h("span", { className: "agent-presence-name", "data-testid": "agent-presence-name", "data-muse-agent-name": "" }, museAgentName(museHost)), stageStatus));
}
const richPagesOn = () => document.documentElement.hasAttribute("data-rich-pages");
/** Rich pages: Muse's status under the avatar is two to four words ("Searching the web", "Browsing bestbuy.com"), not the step's full purpose. */
function shortStatus(step: { name: string; args?: unknown }) {
  const name = step.name.replace(/^ox[._]/, "").replace(/_/g, ".");
  let site = "";
  // Decision 0099: a step that runs a command in a shared folder says so (the agent's code names the call in its own words).
  if (runSignals()) {
    const code = step.args && typeof step.args === "object" ? (step.args as { source?: unknown }).source : undefined;
    if (/^code\./.test(name) || name === "execute" && typeof code === "string" && /\box\.code\.run\s*\(/.test(code)) return t("statusCommand");
  }
  try {
    const raw = step.args && typeof step.args === "object" ? (step.args as Record<string, unknown>) : {};
    const source = typeof raw.source === "string" ? JSON.parse(raw.source) as Record<string, unknown> : raw;
    const url = typeof source.url === "string" ? source.url : "";
    if (url) site = new URL(url).hostname.replace(/^www\./, "");
  } catch {}
  if (/browser\.(navigate|interact|readText|getPageState|screenshot|waitForUserInteraction)/.test(name) || /^web\.browser/.test(name)) return site ? t("statusBrowsing", { site }) : t("statusBrowser");
  if (/^computer\./.test(name)) return t("statusComputer");
  if (/search/.test(name)) return t("statusSearching");
  if (/(fetch|read|evidence\.page)/.test(name)) return site ? t("statusReading", { site }) : t("statusReadingPages");
  if (/(answer|voice|reply)/.test(name)) return t("statusWriting");
  // Decision 0302: what the agent notes down for itself is part of its thinking.
  if (clearStatus() && /^(todo|goal|schedule|followUp|watch|memory|discovery|idea|identity)\./.test(name)) return t("statusThinking");
  if (/(todo|goal|schedule|plan|reminder)/.test(name)) return t("statusSettingUp");
  if (/(memory|review|identity)/.test(name)) return t("statusRemembering");
  if (/(files?|write|edit|canvas|pages?)\b/.test(name)) return t("statusWorkingFiles");
  return t("statusThinking");
}
function updatePresence(view: View | null) {
  // The agent panel's connection line says what the header does.
  if (museMode()) refreshMuseConnection();
  // Decision 0302: what the agent is doing is said in the language of the chat; that the Host is away, in the interface's.
  const offline = t("connPresenceOffline");
  inLanguage(clearStatus() ? view?.language : undefined, () => drawPresence(view, offline));
}
function drawPresence(view: View | null, offline: string) {
  if (!stageStatus?.isConnected) return;
  let label = "", timed: number | undefined;
  // Decision 0064 (C6): while the Host is away the header says so, never "Thinking".
  const away = hostUnreachable();
  stageStatus.toggleAttribute("data-away", away);
  if (safeSpace() && connectionPill) label = "";
  else if (away) label = offline;
  else if (view?.busy) {
    const running = view.blocks.flatMap(block => block.kind.type === "thinking" ? (block.kind.trace as Trace).entries.flatMap(entry => entry.invocation && "running" in entry.invocation.outcome ? [entry.invocation] : []) : []).at(-1);
    label = running ? (richPagesOn() ? shortStatus(running) : running.purpose || running.name) : t(richPagesOn() ? "statusThinking" : "museAgentWorking");
    // Decision 0074: a card waits for the person (decision 0076: one waiting on its own doesn't stop the agent working on something else).
    if ((clearStatus() || richPagesOn() && view.summary.background) && view.pendingPrompt && !view.pendingPrompt.handedOff) label = t("statusWaitingForYou");
    // Decision 0099: how long the request has worked, from the first minute (nothing while a card waits for the person).
    else if (runSignals() && typeof view.runStartedAt === "number") {
      timed = view.runStartedAt;
      const time = elapsedText(Date.now() - timed);
      if (time) label = t("statusElapsed", { status: label, time });
    }
  }
  // Decision 0076: a card the person hands back waits after the agent's turn has ended.
  else if (clearStatus() && (view?.pendingPrompt || view?.background?.length)) label = t("statusWaitingForYou");
  const text = stageStatus.lastElementChild!;
  if (text.textContent !== label) text.textContent = label;
  if (stageStatus.hidden !== !label) stageStatus.hidden = !label;
  scheduleElapsed(timed);
}
/** Decision 0099: whole minutes from the first, then hours and minutes ("3 min", "1 h 5 min", "2 h"); nothing under a minute. */
function elapsedText(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (!(minutes >= 1)) return "";
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? t(rest ? "elapsedHoursMinutes" : "elapsedHours", { h: hours, m: rest }) : t("elapsedMinutes", { n: minutes });
}
/** The line changes at each minute of the request by itself: one timer, set for the next minute and set again whenever the line is drawn. */
let elapsedTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleElapsed(startedAt: number | undefined) {
  clearTimeout(elapsedTimer);
  elapsedTimer = undefined;
  if (startedAt === undefined) return;
  elapsedTimer = setTimeout(() => { elapsedTimer = undefined; updatePresence(state.view); }, 60_000 - ((Date.now() - startedAt) % 60_000) + 50);
}

function clearChatView() {
  closeTalk();
  if (uiPolish()) document.title = originalTitle;
  unpinAnswer(); pendingIn = undefined; clearTimeout(resyncTimer); endPositions = [];
  chatLayout?.disconnect(); chatLayout = undefined;
  chatChrome?.disconnect(); chatChrome = undefined; openingCard = undefined;
  // The route may be another chat's already: the box isn't that chat's.
  composerRefs = undefined;
  cancelDictation();
  blockCache.clear();
  transcriptRoot = undefined;
}
function renderMain(parked?: HTMLTextAreaElement) {
  if (!main) return;
  clearChatView();
  if (uiPolish()) {
    const titles: Partial<Record<typeof state.route.name, StringKey>> = { feed: "museFeed", ideas: "museIdeas", goals: "museGoals",
      library: "museLibrary", computer: "computerTitle", connectors: "museConnectors", files: "files" };
    const title = titles[state.route.name];
    if (title) document.title = `${t(title)} · ${originalTitle}`;
  }
  closePersonalView();
  closeReviewView();
  closeAutomationsView();
  closeHomeView();
  closeGoalsView();
  closeLibraryView();
  closeDiscoveryView();
  closeDesktopView();
  closeComputerPage();
  closeConnectorsPage();
  main.classList.remove("empty");
  if (state.route.name === "computer") showComputerPage(state.route.pair === true);
  else if (state.route.name === "connectors") showConnectorsPage();
  else if (state.route.name === "desktop") { if (desktopAvailable()) renderDesktop(pageHost, desktopControlRequested); else go("#/main", true); desktopControlRequested = false; }
  else if (state.route.name === "files") renderFiles(state.route.path);
  else if (state.route.name === "schedules") {
    const { change } = state.route;
    // The link is used once: a reload shows the list.
    if (change) { state.route = { name: "schedules" }; history.replaceState(null, "", "#/schedules"); }
    if (state.watches?.available) void renderAutomations(pageHost, null); else void renderSchedules(pageHost);
    if (change) void changeTask(change).catch(failed);
  }
  else if (state.route.name === "todos" || state.route.name === "inbox") void renderPersonal(pageHost, state.route.name, state.route.id);
  else if (state.route.name === "review") void renderReview(pageHost, state.route.id, state.route.tab);
  else if (state.route.name === "automations") void renderAutomations(pageHost, state.route.id);
  else if (state.route.name === "home") void renderHome(pageHost);
  else if (isWorkbench(state.route)) renderWorkbench(main, state.route);
  else if (state.route.name === "chat") renderChat(parked);
  else main.replaceChildren();
}

/** #/desktop and #/computer/pair land on #/computer; the pairing dialog opens over the page. */
function showComputerPage(pair: boolean) {
  if (phoneComputer()) {
    state.route = { name: "computer" };
    if (location.hash !== "#/computer") history.replaceState(null, "", "#/computer");
    const native = nativeShell();
    renderPhoneSetup(pageHost.main, { ...native?.connectComputer ? { scan: () => { haptic("selection"); native.connectComputer!(); } } : {}, later: () => go("#/main") });
    return;
  }
  if (!computerPageAvailable() || !state.settings?.features) { go("#/main", true); return; }
  state.route = { name: "computer" };
  if (location.hash !== "#/computer") history.replaceState(null, "", "#/computer");
  const env = connectionEnv();
  const back = desktopControlRequested ? computerReturn : null;
  computerReturn = null;
  renderComputerPage(pageHost, { features: state.settings.features, control: desktopControlRequested, pair, ...back ? { leave: () => go(back.path), fromChat: back.chat } : {},
    openActivity: () => museHost.openAgent("activity", true),
    // Decision 0088: the simple page names the agent as the header does, and says "Mac" only for a Mac Host.
    agent: () => museAgentKnown(museHost) || !museHost.identityAvailable() ? museAgentName(museHost) : null, machine: env.machine,
    signedOut: () => { closeComputerPage(); state.paired = false; events?.close(); renderPairing(); },
    // Decision 0064: the Connection card first while the Host can't be reached (C3); the last interruption and Keep awake once it's back (C12, C13).
    ...appShell() ? { connection: {
      card: () => hostUnreachable() ? connectionCard(monitor.snapshot(), connectionEnv(), connectionDetails) : null,
      away: hostUnreachable,
      lastLine: power => interruptionLine(monitor.snapshot().interruption, power, connectionEnv()),
      keepAwake: env.machine === "mac" ? { label: say("connKeepAwake", env), note: say("connKeepAwakeNote", env) } : null,
      later: () => say("connNeedsHost", connectionEnv()) } } : {} });
  desktopControlRequested = false;
}

/** Decision 0063: the Connectors page: the connectors directory Settings › Connectors shows, with its own title, and ‹ in a category or on a connector's page. */
let connectorsPage: { element: HTMLElement; directory: ReturnType<typeof mountConnectors> } | undefined;
const connectorsPageAvailable = () => appShell() && state.settings?.features?.connectors === true;
function closeConnectorsPage() { connectorsPage?.directory.dispose(); connectorsPage = undefined; }
function showConnectorsPage() {
  if (!connectorsPageAvailable() || !state.settings || !main) { go("#/main", true); return; }
  const title = h("h1", { className: "connectors-title", "data-testid": "connectors-title" }, t("museConnectors"));
  const back = h("button", { type: "button", className: "icon-button connectors-back", hidden: true, "aria-label": t("back"), title: t("back"), "data-testid": "connectors-back",
    onclick: () => { haptic("selection"); connectorsPage?.directory.back(); } }, icon("back", 20));
  const target = h("div", { className: "connectors-directory" });
  const element = h("div", { className: "muse-connectors-page", "data-testid": "connectors-page" },
    h("div", { className: "connectors-content" }, h("div", { className: "connectors-head" }, back, title), target));
  main.replaceChildren(element);
  const directory = mountConnectors(target, state.settings, {
    live: () => state.route.name === "connectors" && element.isConnected,
    // A new title is a new view (a category, a connector, back): it starts at the top, as Settings' does.
    heading: (text, sub) => { if (title.textContent !== text) element.scrollTop = 0; title.textContent = text; back.hidden = !sub; },
    advanced: () => { showAdvancedServices(); go("#/settings/services"); },
    presentPage: id => openViewer(id) });
  connectorsPage = { element, directory };
}

const pageHost: PageHost = {
  get main() { return main!; },
  topbar: (title, ...actions) => topbar(title, ...actions),
  openPage: id => openViewer(id),
  draftChat: text => {
    const key = museMode() ? state.mainChatID === null ? "main" : String(state.mainChatID) : "new";
    if (richPagesOn() && (transferring() || state.editing)) { toast(t("spaceCreationWait")); return; }
    if (state.drafts.get(key) || richPagesOn() && (state.attachmentDrafts.get(key)?.length || state.replyDrafts.has(key)
      || replySends.has(key) || state.unconfirmedSends.has(key))) toast(t(richPagesOn() ? "mainDraftKept" : "activityDraftKept"));
    else state.drafts.set(key, text);
    go(museMode() ? "#/main" : "#/");
  },
  route: () => state.route.name,
};
const pageContext = (element: HTMLElement, route: string): PageHost => ({ ...pageHost, main: element, route: () => route });
function renderWorkbench(element: HTMLElement, route: WorkbenchRoute) {
  const context = pageContext(element, route.name);
  if (route.name === "library") renderLibrary(context, route.section, startSpaceCreation, contextRoute() ? undefined : sidebarButtons()[0]);
  else if (route.name === "space") renderSpace(context, route.id, () => startDiscussion(route), appShell() ? space => [
    { label: t("appEditInChat"), icon: "chat", testID: "space-edit-chat", run: () => startDiscussion(route) }, ...spaceMoves(shellHost, shellWhere(), space)] : undefined);
  else if (route.name === "goals") void renderGoals(context, route.id);
  else renderDiscovery(context, route.name, route.id, {
    modelConnections: state.settings?.modelConnections === true,
    discuss: item => {
      const text = item ? route.name === "ideas" ? item.action ?? item.body : t("discoveryDiscussionDraft", { name: item.name, body: item.body,
        sources: item.sources.map(source => `${source.name}: ${source.url}`).join("\n") }) : "";
      startDiscussion({ name: route.name, id: item?.id ?? route.id }, text);
    },
    openGeneration: id => startDiscussion(route, "", id),
    feedPictures: state.settings?.features?.feedPictures === true,
    generationModel: ({ scope, model }) => state.paired && state.settings?.profile.id === scope.connection &&
      state.deviceID === scope.device && state.settings.contentEpoch === scope.epoch ? modelDetail(model) : undefined,
    draftChat: text => pageHost.draftChat(text),
  });
}
function rail() {
  const visible = contextRoute() ?? state.route;
  return museRail(museHost, visible.name === "chat", ["files", "library", "space"].includes(visible.name), visible.name === "goals",
    visible.name === "space" ? visible.id : null, state.route.name === "chat" && !!state.route.space,
    visible.name === "feed" || visible.name === "ideas" ? visible.name : null, visible.name === "desktop" || visible.name === "computer");
}
function renderMuseRail() {
  if (appShell()) { refreshAppShell(); return; }
  const shell = app.querySelector(".muse-shell");
  shell?.querySelector(":scope > .muse-rail")?.replaceWith(rail());
  if (!shell) return;
  const tabs = h("nav", { className: "muse-main-space-tabs", "aria-label": t("spMainTabs"), "data-testid": "muse-main-space-tabs" },
    ...state.mainSpaceTabs.map(space => h("a", { href: spaceHash(space.id), "data-testid": `muse-main-space-${space.id}`,
      "aria-current": state.route.name === "space" && state.route.id === space.id ? "page" : null }, space.name)));
  const existing = shell.querySelector(":scope > .muse-main-space-tabs"); if (existing) existing.replaceWith(tabs); else shell.append(tabs);
}
function prepareSpaceDraft() {
  if (state.drafts.has("space-new")) return;
  state.drafts.set("space-new", t("spaceCreateDraft"));
  state.untouchedSpaceStarter = true;
}
const spaceStarter = (key: string | null, text: string | undefined) => key === "space-new" && text === t("spaceCreateDraft")
  && (nativeShell()?.hostSwitch !== true || state.untouchedSpaceStarter);
function nativeSpaceHandoff() {
  const features = state.settings?.features;
  return window.top === window && !!(nativeShell()?.previewWorkspace || nativeShell()?.part) && !onPhone()
    && appShell() && features?.nativeApps === true && features.spaces === true
    && state.paired && !readOnly() && !offlineStart() && !hostUnreachable()
    && location.hash === contextHash({ name: "library", section: "spaces" });
}
function startSpaceCreation() {
  if (state.settings?.features?.spaces !== true) return;
  if (state.sending || state.uploading) { toast(t("spaceCreationWait")); return; }
  if (contextRoute()) { composerRefs?.textarea.focus(); return; }
  prepareSpaceDraft();
  go(contextHash(isWorkbench(state.route) ? state.route : { name: "library", section: "spaces" }));
}
function startDiscussion(background: WorkbenchRoute, text = "", id: number | null = null) {
  if (state.sending || state.uploading) { toast(t("spaceCreationWait")); return; }
  const key = `discussion:${routeHash(background)}`;
  if (id === null && text && !state.drafts.has(key)) {
    const live = composerRefs?.textarea;
    if (live?.isConnected && draftKey() === key) {
      live.value = text;
      live.dispatchEvent(new Event("input"));
    } else state.drafts.set(key, text);
  }
  go(contextHash(background, id, "discussion"));
}

function switchWorkbench(previous: Route) {
  const shell = app.querySelector<HTMLElement>(".muse-shell");
  if (!shell || !main) return "none";
  const background = contextRoute();
  if (background) {
    if (workbench) {
      if (JSON.stringify(workbench.route) !== JSON.stringify(background)) {
        closeLibraryView(); closeGoalsView(); closeDiscoveryView(); workbench.element.remove();
        workbench = { element: h("main", { className: "main muse-workbench" }), route: background };
        shell.insertBefore(workbench.element, shell.querySelector(".scrim")); renderWorkbench(workbench.element, background);
      }
      return "context";
    }
    const retained = isWorkbench(previous) && JSON.stringify(previous) === JSON.stringify(background);
    const element = retained ? main : h("main", { className: "main" });
    if (!retained) {
      closeLibraryView(); closeGoalsView(); closeDiscoveryView(); closePersonalView(); closeReviewView(); closeAutomationsView(); closeHomeView(); main.replaceWith(element);
      workbench = { element, route: background }; renderWorkbench(element, background);
    } else workbench = { element, route: background };
    element.classList.add("muse-workbench"); element.classList.remove("empty");
    sidebar?.remove(); sidebar = undefined;
    main = h("section", { className: "main muse-context-chat", "data-testid": "space-context-chat", "aria-label": t("museNewSide") });
    shell.insertBefore(main, element); shell.setAttribute("data-context", "space"); shell.setAttribute("data-page", "chat");
    return "context";
  }
  if (!workbench) return "none";
  const retained = JSON.stringify(workbench.route) === JSON.stringify(state.route);
  if (retained) { main.remove(); main = workbench.element; }
  else { workbench.element.remove(); main.classList.remove("muse-context-chat"); main.removeAttribute("data-testid"); main.setAttribute("role", "main"); closeLibraryView(); closeGoalsView(); closeDiscoveryView(); }
  main.classList.remove("muse-workbench");
  workbench = undefined;
  sidebar = h("aside", { className: "sidebar", "data-testid": "muse-sidebar", "aria-label": t("conversations") });
  shell.insertBefore(sidebar, main); shell.removeAttribute("data-context"); shell.setAttribute("data-page", state.route.name);
  clearChatView();
  if (retained) { refreshLibrary(); refreshDiscovery(); }
  return retained ? "restored" : "none";
}

const presenceMode = () => museMode() && state.settings?.features?.agentPresence === true;
function wantsAutomaticAgentPanel() {
  const { route, settings } = state;
  if (!settings || presenceMode() || !proactiveMode() || !spaciousChat.matches || route.name !== "chat" || contextRoute() || state.temporaryDraft) return false;
  if (route.id !== null && !route.main) {
    const chat = viewCache.get(route.id)?.summary ?? state.conversations.find(item => item.id === route.id);
    if (!chat || chat.temporary) return false;
  }
  return localStorage.getItem(`ox.agentPanel.${settings.profile.id}`) !== "closed";
}

function showAgentPanel(tab: AgentTab | null, moveFocus: boolean) {
  attentionEpoch++;
  const wasOpen = state.agent !== null, shell = app.querySelector<HTMLElement>(".muse-shell");
  const previous = shell?.querySelector(".muse-agent");
  const returnToAvatar = moveFocus || previous?.contains(document.activeElement);
  if (wasOpen && tab && previous?.isConnected && switchMuseAgentTab(tab)) {
    state.agent = tab;
    shell?.setAttribute("data-agent-tab", tab);
    if (moveFocus) shell?.querySelector<HTMLButtonElement>(`[data-testid="muse-agent-${tab}"]`)?.focus();
    return;
  }
  state.agent = tab;
  closeMuseAgent();
  // Decision 0056: on a phone the agent's sheet slides away instead of vanishing.
  if (previous instanceof HTMLElement && !tab && appShell() && matchMedia("(max-width: 599px)").matches) slideAway(previous, () => previous.remove());
  else previous?.remove();
  shell?.setAttribute("data-agent", tab ? "open" : "closed");
  if (tab) shell?.setAttribute("data-agent-tab", tab); else shell?.removeAttribute("data-agent-tab");
  if (!tab) placeLabel();
  if (tab) {
    shell?.append(museAgent(museHost, tab));
    placeLabel();
    if (moveFocus) {
      const focusTab = wasOpen || uiPolish() && matchMedia("(max-width: 599px)").matches;
      shell?.querySelector<HTMLButtonElement>(focusTab ? `[data-testid="muse-agent-${tab}"]` : '[data-testid="muse-agent-close"]')?.focus();
    }
  } else {
    if (returnToAvatar) {
      const header = (desktopShell() || uiPolish()) && state.route.name === "chat";
      shell?.querySelector<HTMLButtonElement>(header ? '[data-testid="agent-presence-avatar"]' : '[data-testid="muse-agent-open"]')?.focus({ preventScroll: true });
    }
    if (moveFocus && chatAttention()) scheduleView();
  }
}

function syncAutomaticAgentPanel() {
  if (!state.paired || (state.agent && !automaticAgentPanel)) return;
  const open = wantsAutomaticAgentPanel();
  if (open === automaticAgentPanel || (open && (state.drawer || settingsLocation() || deferRefreshWhileDialogOpen(syncAutomaticAgentPanel)))) return;
  automaticAgentPanel = open;
  showAgentPanel(open ? "activity" : null, false);
}

const museHost: MuseHost = {
  computerAvailable: () => state.settings?.features?.browserJobs === true,
  renderComputer: body => {
    computerView?.dispose();
    const view = mountComputerView(body, chatID());
    computerView = view; view.update(state.view);
    return () => { view.dispose(); if (computerView === view) computerView = undefined; };
  },
  conversations: () => state.conversations,
  mainID: () => state.mainChatID,
  // Decision 0105: a page opening from this device's copy isn't "disconnected"; in the app shell the panel says what the header's presence does (0064, C6).
  online: () => appShell() ? !hostUnreachable() : state.online || updatingNow(),
  unread: () => state.personal?.available ? state.personal.unreadCount : 0,
  goalsAvailable: () => state.settings?.features?.goals === true,
  feedAvailable: () => state.settings?.features?.feed === true,
  ideasAvailable: () => state.settings?.features?.ideas === true,
  libraryAvailable: () => state.settings?.features?.library === true,
  desktopAvailable: () => desktopAvailable(),
  computerPageAvailable: () => computerPageAvailable(),
  openDesktop: (control: boolean) => { desktopControlRequested = control; go(computerPageAvailable() ? "#/computer" : "#/desktop"); },
  computerUseAvailable: () => state.settings?.features?.computerUse === true,
  spacesAvailable: () => state.settings?.features?.spaces === true,
  identityAvailable: () => state.settings?.features?.identity === true,
  presenceAvailable: () => presenceMode(),
  approvalHistoryAvailable: () => state.settings?.features?.approvalHistory === true,
  pinnedSpaces: () => state.pinnedSpaces,
  pinnedError: () => state.pinnedError,
  retryPins: () => void loadPinnedSpaces(),
  createSpace: startSpaceCreation,
  unpinSpace: async (id: string) => {
    const space = state.pinnedSpaces.find(item => item.id === id);
    if (!space) return;
    await api(`/api/spaces/${encodeURIComponent(id)}`, { method: "PATCH", json: { expectedRevision: space.revision, pinned: false } });
    await loadPinnedSpaces();
  },
  openChat: id => go(`#/c/${id}`),
  openSearchResult: (target: SearchTarget, query, reference, release) => {
    if (target.kind === "file") {
      openSearchFile(target, query, reference, () => { release(); composerRefs?.textarea.focus({ preventScroll: true }); }, () => openMuseSearch(museHost, query)); return;
    }
    clearSearchAnchor();
    const background = contextRoute();
    const hash = background ? contextHash(background, target.conversationId, state.route.name === "chat" && state.route.discussion ? "discussion" : "space")
      : `#/c/${target.conversationId}`;
    if (target.source && target.view) {
      searchAnchor = { id: target.conversationId, source: target.source, query, reference, hash, release, failed: false };
      viewCache.set(target.conversationId, target.view as View);
      if (shownId() === target.conversationId) { state.view = target.view as View; renderConversation(true); }
    } else release();
    go(hash);
    applySearchAnchor();
  },
  openNotice: id => openNoticeDetails(id, { ready: attentionReady, navigate: hash => go(hash), changed: () => { refreshMuseAgent(); if (chatAttention()) scheduleView(); } }),
  openAgent: (tab, remember) => {
    if (tab && !agentAllowed()) { parkedAgent = tab; go("#/main"); return; }
    automaticAgentPanel = false;
    if (!tab) computerDismissed = true;
    if (remember && spaciousChat.matches && proactiveMode() && state.settings) {
      const key = `ox.agentPanel.${state.settings.profile.id}`;
      if (tab) localStorage.removeItem(key); else localStorage.setItem(key, "closed");
    }
    showAgentPanel(tab, true);
  },
  navigate: hash => go(hash),
  // Browsers tab (rich pages, several browsers): open a live browser with an address bar; draft a take-over message in its chat; start a chat for a new browser.
  browsersAvailable: () => state.settings?.features?.multiBrowser === true,
  checkedBrowsers: () => state.settings?.features?.nativeBrowserTasks === true,
  openBrowser: (pageId: string, control?: boolean) => {
    if (control) ownBrowsers.add(pageId);
    openViewer(pageId, undefined, undefined, true, { muse: museViewer(control ?? (!museHost.checkedBrowsers?.() && ownBrowsers.has(pageId))) });
  },
  draftIn: (conversationId: number, text: string, browser?: boolean) => {
    const key = String(conversationId);
    if (browser && (transferring() || state.editing || state.editBackup || dictating())) { toast(t("spaceCreationWait")); return; }
    const occupied = browser && (state.drafts.get(key) || state.attachmentDrafts.get(key)?.length || state.replyDrafts.has(key)
      || replySends.has(key) || state.unconfirmedSends.has(key) || shownKey() === key && (composerRefs?.textarea.value || state.attachments.length));
    if (occupied) toast(t("browserDraftKept"));
    else if (!state.drafts.get(key)) state.drafts.set(key, text);
    if (!wide.matches) museHost.openAgent(null);
    // Already in that chat: put the message in the composer now, since the route doesn't change.
    if (chatID() === conversationId && composerRefs) {
      const field = composerRefs.textarea;
      if (!occupied && !field.value.trim()) { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); }
      field.focus();
    } else go(`#/c/${conversationId}`);
  },
  newChat: async () => { const { id } = await api<{ id: number }>("/api/conversations", { method: "POST", json: {} }); scheduleList(); return id; },
};

// Decision 0092: the chat's computer icon on a paired phone: full-screen control of the computer the agent uses, or the Computer page when that isn't
// possible right now; Done comes back to the chat.
type ChatComputer = { local: boolean; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; agent?: { state: string } | null };
let chatComputer: ChatComputer | null = null, chatComputerReading: Promise<void> | null = null, chatComputerAgain = false;
let computerReturn: { path: string; chat?: number } | null = null;
const takeOverOn = () => appShell() && state.paired && state.settings?.features?.computerTakeOver === true && !state.settings.features.phone && !awaySpace();
function drawChatComputer() {
  const shown = takeOverOn() && state.route.name === "chat" && !contextRoute() && !desktopShell() && !wide.matches && !!chatComputer && !chatComputer.local;
  shellHeader?.setComputer(shown ? { busy: !!chatComputer?.agent && chatComputer.agent.state !== "stopped", agent: museAgentName(museHost) } : null);
  if (takeOverOn() && !chatComputer) readChatComputer();
}
function readChatComputer() {
  if (!takeOverOn()) { chatComputer = null; return; }
  // A change while a read is on its way is read again after it.
  if (chatComputerReading) { chatComputerAgain = true; return; }
  chatComputerReading = api<ChatComputer>("/api/computer").then(status => { chatComputer = status; }, () => {}).finally(() => {
    chatComputerReading = null;
    if (chatComputer) drawChatComputer();
    if (chatComputerAgain) { chatComputerAgain = false; readChatComputer(); }
  });
}
async function openChatComputer() {
  const origin = state.route, chat = shownId();
  const status = await api<ChatComputer>("/api/computer").catch(() => null);
  if (state.settings?.features?.webWatchTalk && (state.route !== origin || chat !== shownId())) return;
  if (status) chatComputer = status;
  const ready = !!status && status.enabled && status.bridge && status.screen && status.accessibility && !hostAway();
  computerReturn = ready ? { path: location.hash || "#/main", chat: chat === state.view?.summary.id ? chat : undefined } : null;
  desktopControlRequested = ready;
  go("#/computer");
}

// Decision 0056: the Muse app shell's header, tab bar and sidebar sections.
let shellHeader: ReturnType<typeof appHeader> | undefined, shellTabbar: HTMLElement | undefined;
let shellSignature = "";
function shellWhere(): Where {
  const visible = contextRoute() ?? state.route;
  return { chat: visible.name === "chat" && !!visible.main,
    page: visible.name === "feed" || visible.name === "ideas" || visible.name === "goals" ? visible.name
      : visible.name === "computer" || visible.name === "desktop" ? "computer" : visible.name === "connectors" ? "connectors"
      : visible.name === "library" || visible.name === "files" ? "library" : null,
    space: visible.name === "space" ? visible.id : null };
}
function toggleAppSidebar() { if (!sidebar) return; if (sidebarColumn()) setCollapsed(!state.collapsed); else if (state.drawer) closeDrawer(); else openDrawer(); }
/** Redraws the tab bar and header, and the sidebar when what it shows has changed (or `force`). */
function refreshAppShell(force = false) {
  const shell = app.querySelector<HTMLElement>(".shell.app-shell");
  if (!shell) return;
  shell.setAttribute("data-page", state.route.name);
  const desktop = desktopShell(), root = document.documentElement;
  const wasDesktop = root.hasAttribute("data-desktop-shell");
  root.toggleAttribute("data-desktop-shell", desktop);
  shell.toggleAttribute("data-list-column", desktop && sidebarColumn());
  const previousRail = shell.querySelector<HTMLElement>(":scope > .desktop-rail");
  if (!desktop) previousRail?.remove();
  if (desktop !== wasDesktop) {
    const native = nativeShell();
    root.toggleAttribute("data-mac-chrome", desktop && native?.platform === "macos" && !!native.desktopLayout);
    native?.desktopLayout?.(desktop);
    updateComposer();
  }
  const where = shellWhere();
  if (shellTabbar) updateTabbar(shellTabbar, shellHost, where);
  shellHeader?.update();
  drawChatComputer();
  if (state.route.name !== "chat") updatePresence(null);
  if (!sidebar) { placeLabel(); return; }
  const ready = alwaysOn() ? readiness() : null, connection = monitor.snapshot();
  const library = desktop && listWidth.matches && state.route.name === "library" ? state.route.section : null;
  const spaceSignature = (space: Space) => [space.id, space.name, space.revision, space.iconRevision];
  const signature = JSON.stringify([where, desktop, library, useKeptArtwork(), desktop && state.route.name, museAgentName(museHost), ready && [ready.computer, ready.label, whereState(ready, connection)],
    state.pinnedSpaces.map(spaceSignature), state.mainSpaceTabs.map(spaceSignature), connectorsPageAvailable(), state.settings?.appNavigation ?? null, localPlacement(), locale]);
  if (!force && signature === shellSignature && sidebar.querySelector(".app-sidebar-scroll, .library-categories")) { placeLabel(); return; }
  // Decision 0314: the rail isn't drawn again under an icon that is being drawn away.
  if (previousRail?.querySelector("[data-loose]")) { previousRail.setAttribute("data-stale", ""); return; }
  // As the rail did on each page, re-read the agent's name and avatar.
  if (force) initMuseNav(museHost);
  shellSignature = signature;
  const focused = sidebar.contains(document.activeElement) || previousRail?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.testid : undefined;
  if (desktop) {
    const native = nativeShell();
    const rail = desktopRail(shellHost, where, state.route.name === "chat", museRailMenu(museHost, native ? () => native.showHosts() : undefined));
    const scroll = previousRail?.querySelector(".muse-rail-pages")?.scrollTop ?? 0;
    if (previousRail) previousRail.replaceWith(rail); else shell.prepend(rail);
    rail.querySelector(".muse-rail-pages")!.scrollTop = scroll;
  }
  sidebar.classList.toggle("desktop-library", !!library);
  if (library) {
    sidebar.classList.add("app-sidebar");
    renderLibrarySidebar(sidebar, library, closeDrawer);
  } else {
    renderShellSidebar(sidebar, shellHost, where, desktop);
    renderSidebarList();
  }
  if (desktop || wasDesktop) syncDrawer();
  placeLabel();
  if (focused) shell.querySelector<HTMLElement>(`[data-testid="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}
const shellHost: ShellHost = {
  agentName: () => museAgentName(museHost),
  openComputer: () => void openChatComputer(),
  whereLine: () => {
    // Decision 0082 (12b): on This iPhone, the line opens the Computer tab, "Set up a computer".
    if (state.settings?.features?.phone) return phoneLine(() => { haptic("selection"); if (!sidebarColumn()) closeDrawer(); go("#/computer"); });
    const ready = alwaysOn() ? readiness() : null;
    return ready ? whereLine(ready, monitor.snapshot(), () => {
      if (!computerPageAvailable()) return;
      haptic("selection"); if (!sidebarColumn()) closeDrawer(); go("#/computer");
    }) : null;
  },
  avatar: () => avatarURL(museHost),
  pages: () => {
    const features = state.settings?.features;
    // Decision 0085: the away chat is one chat.
    if (awaySpace()) return [];
    return [
      ...features?.feed ? [{ key: "feed" as const, href: "#/feed" }] : [],
      ...features?.ideas ? [{ key: "ideas" as const, href: "#/ideas" }] : [],
      ...features?.goals ? [{ key: "goals" as const, href: "#/goals" }] : [],
      ...computerPageAvailable() || phoneComputer() ? [{ key: "computer" as const, href: "#/computer" }] : desktopAvailable() ? [{ key: "computer" as const, href: "#/desktop", label: t("museDesktop") }] : [],
      // Decision 0063: Connectors is a page, before Library as in Muse.
      ...connectorsPageAvailable() ? [{ key: "connectors" as const, href: "#/connectors" }] : [],
      { key: "library" as const, href: features?.library ? "#/library/spaces" : "#/files" },
    ];
  },
  sidebarSpaces: () => state.pinnedSpaces,
  mainSpaces: () => state.mainSpaceTabs,
  spacesAvailable: () => state.settings?.features?.spaces === true,
  wide: sidebarColumn,
  hasSidebar: () => !!sidebar && !awaySpace(),
  // Decision 0085: the away chat's ‹ goes back to the computer's page.
  back: () => { const space = awaySpace(); return space ? { label: spacedLatin(t("awayBack", { computer: space.computer })), run: () => void awayBack() } : null; },
  sidebarShown: () => sidebarColumn() ? !state.collapsed : state.drawer,
  toggleSidebar: toggleAppSidebar,
  closeSidebar: () => { if (!sidebarColumn()) closeDrawer(); },
  openAgent: () => museHost.openAgent("activity", true),
  search: () => { const part = nativeShell()?.part; if (part?.has("search")) part.open("search"); else openMuseSearch(museHost); },
  settings: () => go("#/settings"),
  newChat: () => go("#/side"),
  createSpace: startSpaceCreation,
  // A placement isn't content: if the Space changed meanwhile (an arrangement just reordered it), it's placed again on its current revision.
  placeSpace: async (space, patch) => {
    const place = (revision: number) => api(`/api/spaces/${encodeURIComponent(space.id)}`, { method: "PATCH", json: { expectedRevision: revision, ...patch } });
    try { await place(space.revision); }
    catch (error) {
      if (!(error instanceof APIError) || error.status !== 409) throw error;
      await place((await api<Space>(`/api/spaces/${encodeURIComponent(space.id)}`)).revision);
    }
  },
  refreshSpaces: () => loadPinnedSpaces(),
  changed: () => refreshAppShell(true),
  arrangement: () => state.settings?.appNavigation ?? null,
  saveArrangement,
  get removeTab() { return tabsRemovable() ? (id: string, name: string) => void removeTab(id, name) : undefined; },
  chatMenu: (id, row, anchor) => {
    const chat = state.conversations.find(item => item.id === id);
    if (!chat || id === state.mainChatID) return;
    openChatMenu(row, chatTitle(chat), [
      { label: t("rename"), glyph: "pencil", icon: icon("pencil", 20), testID: "chat-rename", run: () => void renameChat(id) },
      { label: t(chat.favorite ? "appUnpin" : "appPin"), glyph: "pin", icon: icon("pin", 20), testID: "chat-pin", run: () => void pinChat(id, !chat.favorite) },
      { label: t("appArchive"), glyph: "archive", icon: icon("archive", 20), testID: "chat-archive", run: () => void archiveChat(id) },
      { label: t("delete"), glyph: "trash", icon: icon("trash", 20), testID: "chat-delete", destructive: true, run: () => void deleteSideChat(id) },
    ], anchor);
  },
};

/** Decision 0062 (N12–N15): the side chat menu's actions. */
async function renameChat(id: number) {
  const current = state.conversations.find(item => item.id === id)?.title ?? "";
  const title = await ask({ title: t("appRenameChat"), input: { value: current, label: t("appChatTitle") }, confirm: t("save") });
  if (!title?.trim() || title.trim() === current) return;
  await api(`/api/conversations/${id}`, { method: "PATCH", json: { title }, waits: true }).then(() => { if (shownId() === id) void loadView(); scheduleList(); }, failed);
}
async function pinChat(id: number, favorite: boolean) {
  await api(`/api/conversations/${id}`, { method: "PATCH", json: { favorite }, waits: true }).then(() => scheduleList(), failed);
}
/** After archiving or deleting the chat that's open, Main chat opens; in the app shell an open sidebar stays open over it, as in Muse. */
let keepDrawer = false;
function leftChat(id: number) {
  conversationsRequest++;
  state.conversations = state.conversations.filter(item => item.id !== id);
  renderSidebarList();
  scheduleList();
  if (shownId() !== id) return;
  state.view = null;
  keepDrawer = appShell() && state.drawer;
  try { go("#/main", true); } finally { keepDrawer = false; }
  if (appShell() && state.drawer) syncDrawer();
}
async function archiveChat(id: number) {
  if (!await formDialog({ title: t("appArchiveTitle"), message: t("appArchiveBody"), confirm: t("appArchive"), testID: "dialog",
    submit: async () => { await api(`/api/conversations/${id}`, { method: "PATCH", json: { archived: true }, waits: true }); } })) return;
  leftChat(id);
  toast(t("appArchived"));
}
async function deleteSideChat(id: number) {
  // Decision 0105 (step 3, 3e): while the Host is away a side chat's delete may wait here, and the question says what happens then.
  const waits = hostAway() && chatDeleteWaits(id);
  if (!await formDialog({ title: t("appDeleteSideTitle"), message: waits ? say("appDeleteSideAwayBody", connectionEnv()) : t("appDeleteSideBody"), confirm: t("delete"),
    destructive: true, testID: "dialog", submit: async () => { await api(`/api/conversations/${id}`, { method: "DELETE", waits: true }); } })) return;
  viewCache.delete(id);
  leftChat(id);
  toast(t("appDeleted"));
}

function promptContext(pending: boolean): PromptContext {
  const host = state.settings?.host.id ?? "", chat = state.route.name === "chat" ? state.route.id : null;
  return { conversationId: chat, pending, answered: () => scheduleView(), openPage: (id, handoff) => openViewer(id, handoff), isOpen: isPageOpen,
    ...desktopAvailable() ? { openDesktop: () => museHost.openDesktop(true), desktopLabel: t(computerPageAvailable() ? "computerOpen" : "desktopOpen") } : {},
    // Decision 0059: the unlock card's buttons.
    ...state.settings?.features?.macUnlock === true ? { unlockHere: () => unlockFromHere(macName() || host),
      saveUnlock: () => saveMacPassword(macName() || host).then(done => { if (done) { macUnlock = { saved: true, choice: "saved" }; scheduleView(0); } return done; }),
      unlockSaved: unlockState()?.saved === true } : {},
    // Decision 0105 (step 3, 3c): an answer that would wait on this device while the Host is away.
    keeps: (kind, body) => cardKeeps(chat, kind, body) };
}

function sidebarButtons() {
  if (contextRoute() || appShell()) return [];
  if (museMode()) return wide.matches && !state.collapsed ? [] : [h("button", { type: "button", className: "icon-button",
    "aria-label": t("openSidebar"), title: t("openSidebar"), "data-testid": "open-sidebar", onclick: openDrawer }, icon("sidebar"))];
  if (wide.matches && !state.collapsed) return [];
  return [h("button", { type: "button", className: "icon-button sidebar-toggle", "aria-label": t("openSidebar"), title: t("openSidebar"), "data-testid": "open-sidebar",
    onclick: () => openDrawer() }, icon(wide.matches ? "sidebar" : "menu")), ...(state.personal?.available ? [headerInbox()] : [])];
}

function headerInbox() {
  const count = state.personal?.available ? state.personal.unreadCount : 0;
  const label = state.personalError ? t("noticeCountUnavailable") : t("noticeUnreadCount", { count });
  return h("a", { href: "#/inbox", className: "icon-button header-inbox", "aria-label": `${t("noticeInbox")}. ${label}`,
    title: t("noticeInbox"), "data-testid": "header-inbox" }, icon("inbox"),
    h("span", { className: "personal-badge", hidden: !state.personalError && count === 0, "data-testid": "header-inbox-unread" },
      state.personalError ? "!" : count > 99 ? "99+" : String(count)));
}

function topbar(title: Node | string, ...actions: (Node | null)[]) {
  return h("div", { className: "workspace-header" }, workspaceContext(),
    h("header", { className: "topbar page-bar" }, h("div", { className: "topbar-start" }, ...sidebarButtons()),
      typeof title === "string" ? h("h1", { className: "topbar-title" }, title) : title, h("div", { className: "topbar-actions" }, ...actions)));
}

function workspaceContext() {
  const settings = state.settings;
  const label = settings ? t("workspaceContext", { workspace: settings.profile.name, host: settings.host.id }) : null;
  return h("div", { className: "workspace-context-bar" },
    label ? h("a", { href: "#/settings/connections", className: "workspace-context", title: label, "aria-label": `${label}. ${t("hostConnections")}`,
      "data-testid": "workspace-context" }, icon("host", 16), h("span", { className: "workspace-context-name" }, label), icon("chevron", 14)) : null);
}

function emptyState() {
  const ready = state.settings?.providers.some(provider => provider.configured && provider.models.length);
  if (ready && state.temporaryDraft) return h("div", { className: "empty-state temporary", "data-testid": "empty-state" }, h("h2", {}, t("temporaryTitle")),
    h("p", { className: "muted" }, t("temporaryBody")));
  return h("div", { className: "empty-state", "data-testid": "empty-state" }, h("h2", {}, t("emptyTitle")),
    ready ? null : h("p", { className: "muted" }, t(state.settings?.features?.phone ? "noProvidersPhone" : "noProviders")),
    ready ? null : h("a", { href: "#/settings/models", className: "button primary", "data-testid": "add-model", onclick: (event: Event) => { phoneModelSheet(event); } }, t("addModel")));
}

function renderChat(parked?: HTMLTextAreaElement) {
  const id = state.route.name === "chat" ? state.route.id : null;
  const header = h("div", { className: "conversation-header workspace-header" });
  transcriptRoot = h("div", { className: "transcript", "data-testid": "transcript",
    ...uiPolish() ? { id: "transcript", role: "log", tabIndex: -1, "aria-labelledby": "chat-title", "aria-live": "polite", "aria-relevant": "additions" } : {} });
  spacer = h("div", { className: "turn-spacer", "aria-hidden": "true" });
  workingDot = clearStatus() ? h("div", { className: "turn agent typing", "data-testid": "working", role: "status", "aria-label": t("statusThinking") },
    h("span", { className: "typing-dots", "aria-hidden": "true" }, h("i", {}), h("i", {}), h("i", {})))
    : h("div", { className: "working", "data-testid": "working", role: "status" }, loader(16), h("span", { className: "shimmer" }, t("working")));
  const scroller = h("div", { className: "scroller" }, transcriptRoot);
  const guardMaskedHeader = (event: MouseEvent) => {
    if (safeSpace() || !desktopShell() || !shellHeader || event.button !== 0 || event.type === "click" && event.detail === 0) return;
    if (event instanceof PointerEvent && event.pointerType !== "mouse") return;
    const header = shellHeader.element.getBoundingClientRect();
    const fadeStart = header.bottom - 20;
    if (event.clientY < header.top || event.clientY >= fadeStart || event.clientX < header.left || event.clientX >= header.right) return;
    event.preventDefault();
    event.stopPropagation();
  };
  scroller.addEventListener("pointerdown", guardMaskedHeader, true);
  scroller.addEventListener("click", guardMaskedHeader, true);
  leftEnd = touchingList = false; placedTop = 0; placedSize = "";
  if (safeSpace()) {
    const release = () => { openingCard = undefined; };
    for (const event of ["pointerdown", "wheel", "keydown"]) scroller.addEventListener(event, release, { passive: true });
  }
  scroller.addEventListener("scroll", updateJump, { passive: true });
  // Rich pages: older messages fade out under the top edge once the chat is scrolled, like Muse.
  scroller.addEventListener("scroll", () => scroller.toggleAttribute("data-scrolled", scroller.scrollTop > 4), { passive: true });
  // Decision 0061 (K4): on a phone, a tap on the list (not on a link, button or field) puts the keyboard away, as in Messages; a drag keeps it (K3).
  scroller.addEventListener("click", event => {
    if (!phoneKit() || !composerRefs || document.activeElement !== composerRefs.textarea || getSelection()?.toString()) return;
    if ((event.target as Element).closest?.('a, button, input, textarea, select, summary, label, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])')) return;
    composerRefs.textarea.blur();
  });
  jump = h("button", { type: "button", className: "jump", "aria-label": t("scrollToBottom"), title: t("scrollToBottom"), "data-testid": "scroll-bottom",
    onpointerdown: keepComposerFocus, onmousedown: keepComposerFocus,
    // Decision 0061 (L5, L8): ↓ goes to the newest message and follows it from there, even while a reply is still streaming in (no stop at the question).
    onclick: () => { openingCard = undefined; replyFollow = null; scrollToEnd(true); } }, icon("down", 18));
  browserPanel?.dispose(); browserPanel = undefined;
  runCard?.dispose(); runCard = undefined;
  const stage = h("div", { className: "chat-stage" }, scroller, jump);
  if (presenceMode() && !appShell()) stage.append(agentPresence());
  main!.replaceChildren(header, stage, renderComposer(id, parked));
  watchChatLayout(main!);
  if (state.settings?.features?.browserJobs === true) showComputer();
  if (id !== null && state.settings?.features?.browserJobs === true) {
    // Rich pages with presence: Muse's floating Browser pill on every width; otherwise the phone bar only.
    mountChatBrowser(id, header);
  }
  if (id !== null && runCardOn()) mountChatRunCard(id, header);
  const pending = state.view?.summary.id === PENDING;
  main!.classList.toggle("empty", id === null && !pending);
  renderConversationHeader();
  if (id === null && !pending) { state.view = null; transcriptRoot.append(emptyState()); }
  else if (state.view && state.view.summary.id === (id ?? PENDING)) { renderConversation(true); scrollToEnd(false); }
  else {
    if (museMode()) transcriptRoot.append(h("div", { className: "muse-chat-read-state", role: "status", "data-testid": "conversation-loading" },
      h("span", { className: "button-row" }, loader(16), t("chatLoading"))));
    void loadView().then(() => scrollToEnd(false));
  }
  if (wide.matches && !parked) composerRefs?.textarea.focus({ preventScroll: true });
  updateComposer();
}

function canOpenChatTalk() {
  const id = shownId();
  return talkAvailable() && id !== null && !state.view?.pendingPrompt && !state.unavailableChats.has(id)
    && (id !== PENDING || state.settings?.features?.localSpeech === true && !contextRoute() && !state.sending && !state.uploading && !state.pendingServices.length);
}
function chatTalk() {
  const wrap = main?.querySelector<HTMLElement>(".composer-wrap"), id = shownId();
  if (!wrap || id === null || !canOpenChatTalk()) return;
  if (id !== PENDING) {
    void openTalk(wrap, id, undefined, state.settings?.features?.liveTalk ? () => {
      const view = state.view, choice = view?.summary.model;
      if (shownId() !== id || !canOpenChatTalk() || !state.settings?.features?.liveTalk || !choice?.connectionId ||
        !view || view.summary.id !== id || view.summary.temporary || view.summary.archived || view.summary.background ||
        settingsOpen() || state.drawer || view.busy && !view.queueTarget || view.modelChanged) return;
      const { provider, connectionId, modelId, thinkingLevel } = choice;
      const last = view.blocks.at(-1)?.kind;
      const latest = view.blocks.findLast(block => block.kind.type === "userText");
      const input = latest?.kind.text;
      const answer = !view.busy && !view.error && last?.type === "agentContent" && !last.failure
        ? (last.items as Item[] | undefined)?.findLast(item => !item.beside)?.text : undefined;
      return { chat: id, title: view.summary.title || t("untitled"), model: { provider, connectionId, modelId, thinkingLevel }, activity: view.summary.lastActivity,
        task: view.busy ? view.queueTarget : undefined, input: typeof input === "string" ? input : undefined, inputID: latest?.id, answer };
    } : undefined);
    return;
  }
  const origin = state.route, model = draftChoice(), settings = state.settings;
  if (!settings || origin.name !== "chat" || !model || !offered(settings, model)) { toast(t("modelUnavailableBody"), "error"); return; }
  void openTalk(wrap, {
    title: t(origin.main ? "museMainChat" : "museNewSide"), host: settings.host.id,
    async reserve() {
      const current = draftChoice();
      if (state.route !== origin || !canOpenChatTalk() || !current || !sameConnection(current, model) || current.modelId !== model.modelId
        || current.thinkingLevel !== model.thinkingLevel || state.settings?.contentEpoch !== settings.contentEpoch
        || state.settings?.profile.id !== settings.profile.id) return null;
      state.sending = true;
      updateComposer();
      try {
        const created = await ensureConversation("", false);
        if (!wrap.isConnected || shownId() !== created) return null;
        if (moveComposerDown()) transcriptRoot?.replaceChildren();
        await loadView();
        return shownId() === created && state.view?.summary.id === created && !state.view.busy && !state.view.pendingPrompt ? created : null;
      } finally { state.sending = false; updateComposer(); }
    },
  });
}
function renderConversationHeader() {
  const header = main?.querySelector(".conversation-header");
  if (!header) return;
  const id = state.route.name === "chat" ? state.route.id : null;
  const view = state.view && state.view.summary.id === (id ?? PENDING) ? state.view : null;
  const { current: model, disabled, change, unavailable, loading } = chatModel();
  // Decision 0062: in the app shell the model is chosen from "+" and a chat's actions are in the sidebar, so the header has neither.
  const shell = appShell();
  const picker = shell || loading ? null : modelSelect(model, disabled, change, "model-picker");
  if (museMode()) {
    const focused = header.contains(document.activeElement) ? (document.activeElement as HTMLElement)?.dataset.testid : undefined;
    const more = id === null || unavailable || shell ? null : h("button", { type: "button", className: "icon-button", "aria-label": t("moreOptions"), title: t("moreOptions"),
      "data-testid": "conversation-menu", onclick: (event: Event) => conversationMenu(id, event.currentTarget as HTMLElement) }, icon("more"));
    const title = unavailable ? t("chatUnavailable") : state.route.name === "chat" && state.route.main ? t("museMainChat")
      : view?.summary.title ? chatTitle(view.summary) : searchAnchor?.id === id ? chatTitle(state.conversations.find(chat => chat.id === id) ?? { title: "" }) : t("museNewSide");
    if (uiPolish()) {
      const next = `${title} · ${originalTitle}`;
      if (document.title !== next) document.title = next;
    }
    header.replaceChildren(h("header", { className: "topbar chat-bar muse-chat-header" },
      h("div", { className: "topbar-start" }, ...sidebarButtons()),
      h(uiPolish() ? "h1" : "span", { className: "muse-chat-title", id: uiPolish() ? "chat-title" : null }, title),
      h("div", { className: "topbar-actions" }, unavailable ? null : picker, more,
        shell && wide.matches && canOpenChatTalk() && !unavailable
          ? h("button", { type: "button", className: "chat-talk", "data-testid": "chat-talk", onclick: chatTalk }, icon("mic", 16), t("talk")) : null,
        contextRoute() ? h("button", { type: "button", className: "icon-button",
        "aria-label": t("spaceBackWorkbench"), "data-testid": "space-context-close", onclick: () => { const background = contextRoute(); if (background) go(routeHash(background)); } }, icon("close")) : null)));
    if (searchAnchor?.id === id) header.append(h("div", { className: "muse-search-anchor-bar", role: "status", "data-testid": "search-anchor-status" }, t(searchAnchor.back || searchAnchor.quoted ? "mrSource" : "searchAnchor"),
      h("button", { type: "button", className: "button secondary", "data-testid": "search-anchor-latest", onclick: () => {
        if (searchAnchor?.back) { searchAnchor.back(); return; }
        clearSearchAnchor(); void loadView().then(() => scrollToEnd(false));
      } }, t(searchAnchor.back ? "mrBackComposer" : "searchLatest"))));
    renderNoticeFeedback(header, id);
    if (focused) (header.querySelector<HTMLElement>(`[data-testid="${CSS.escape(focused)}"]`)
      ?? (unavailable ? transcriptRoot?.querySelector<HTMLElement>('[data-testid="conversation-draft-unavailable"]') : null))?.focus({ preventScroll: true });
    return;
  }
  const compose = !wide.matches || state.collapsed ? h("a", { href: "#/", className: "icon-button", "aria-label": t("newChat"), title: t("newChat"), "data-testid": "topbar-new-chat", onclick: startNewChat }, icon("pencil")) : null;
  const more = id === null ? null : h("button", { type: "button", className: "icon-button", "aria-label": t("moreOptions"), title: t("moreOptions"), "aria-haspopup": "menu", "data-testid": "conversation-menu",
    onclick: (event: Event) => conversationMenu(id, event.currentTarget as HTMLElement) }, icon("more"));
  const temporary = view?.summary.temporary ? h("span", { className: "temporary-badge", "data-testid": "temporary-badge", title: t("temporaryTitle") }, icon("temporaryOn", 18),
    h("span", { className: "label-text" }, t("temporaryBadge")))
    : id === null && !view ? h("button", { type: "button", className: `icon-button temporary-toggle${state.temporaryDraft ? " on" : ""}`, "aria-pressed": String(state.temporaryDraft),
      "aria-label": t(state.temporaryDraft ? "stopTemporary" : "startTemporary"), title: t(state.temporaryDraft ? "stopTemporary" : "startTemporary"), "data-testid": "temporary-toggle",
      onclick: () => {
        state.temporaryDraft = !state.temporaryDraft;
        if (main?.classList.contains("empty")) transcriptRoot?.replaceChildren(emptyState());
        renderConversationHeader();
        updateComposer();
      } }, icon(state.temporaryDraft ? "temporaryOn" : "temporary")) : null;
  header.replaceChildren(workspaceContext(), h("header", { className: "topbar chat-bar" },
    h("div", { className: "topbar-start" }, ...sidebarButtons(), wide.matches ? picker : null),
    wide.matches ? h("div", { className: "topbar-center" }) : h("div", { className: "topbar-center" }, picker),
    h("div", { className: "topbar-actions" }, temporary, compose, more)));
}

type PackageSummary = { token: string; title: string; messages: number; artifacts: number; bytes: number; services: string[]; compacted: boolean };


async function importPackage(file: File) {
  let summary: PackageSummary;
  try { summary = await api<PackageSummary>("/api/conversations/import", { method: "POST", body: file }); }
  catch (error) { toast(t("importFailed", { reason: hostText(error instanceof Error ? error.message : String(error)) }), "error"); return; }
  let created: number | undefined, pending: Promise<number> | undefined;
  const note = (title: string, ...lines: string[]) => h("div", { className: "import-note" }, h("strong", {}, title), ...lines.map(line => h("p", {}, line)));
  await formDialog({ title: t("importConversation"), testID: "import-dialog", confirm: t("addConversation"),
    content: h("div", { className: "import-summary", "data-testid": "import-summary" },
      h("p", { className: "import-title" }, summary.title),
      h("p", { className: "import-meta" }, summary.messages === 1 ? t("importMessage") : t("importMessages", { count: summary.messages })),
      summary.artifacts ? h("p", { className: "import-meta" }, icon("file", 14),
        h("span", {}, summary.artifacts === 1 ? t("importFile", { size: size(summary.bytes) }) : t("importFiles", { count: summary.artifacts, size: size(summary.bytes) }))) : null,
      summary.compacted ? note(t("importCompacted"), t("importCompactedBody")) : null,
      summary.services.length ? note(t("importServices"), summary.services.join(", "), t("importServicesBody")) : null),
    submit: async () => {
      pending = api<{ id: number }>(`/api/conversations/import/${summary.token}`, { method: "POST" }).then(result => result.id);
      created = await pending;
    } });
  if (created === undefined && pending) created = await pending.catch(() => undefined);
  if (created === undefined) { void api(`/api/conversations/import/${summary.token}`, { method: "DELETE" }).catch(() => {}); return; }
  const id = created;
  scheduleList();
  leaveSettings(() => go(`#/c/${id}`));
}

function conversationMenu(id: number, anchor: HTMLElement) {
  const view = state.view?.summary.id === id ? state.view : null;
  menu(anchor, [
    ...(view?.blocks.length ? [{ label: t("copyConversation"), icon: "copy" as const, testID: "menu-copy", run: () => {
      void navigator.clipboard?.writeText(conversationText(view)).then(() => toast(t("copied")), failed);
    } }, ...(view.busy ? [] : [{ label: t("exportConversation"), icon: "download" as const, testID: "menu-export", run: () => void download(`/api/conversations/${id}/export`, "Conversation.conversation").catch(failed) }])] : []),
    { label: t("rename"), icon: "pencil", testID: "menu-rename", run: async () => {
      if (museMode() && shownId() === id) main?.querySelector<HTMLElement>('[data-testid="conversation-menu"]')?.focus({ preventScroll: true });
      const title = await ask({ title: t("renameTitle"), input: { value: state.view?.summary.title ?? "", label: t("renameTitle") }, confirm: t("save") });
      if (title?.trim()) await api(`/api/conversations/${id}`, { method: "PATCH", json: { title } }).then(() => { void loadView(); scheduleList(); }, failed);
    } },
    ...(museMode() && state.settings?.features?.recentChats ? [(() => {
      const off = (view?.summary ?? state.conversations.find(item => item.id === id))?.recallOff === true;
      return { label: t(off ? "recallOn" : "recallOff"), icon: (off ? "eye" : "eyeOff") as "eye", testID: "menu-recall", run: async () => {
        await api(`/api/conversations/${id}`, { method: "PATCH", json: { recall: off } }).then(() => { toast(t(off ? "recallOnDone" : "recallOffDone")); void loadView(); scheduleList(); }, failed);
      } };
    })()] : []),
    { label: t("delete"), icon: "trash", destructive: true, testID: "menu-delete", run: async () => {
      if (museMode() && shownId() === id) main?.querySelector<HTMLElement>('[data-testid="conversation-menu"]')?.focus({ preventScroll: true });
      const name = view?.summary.title ? chatTitle(view.summary) : chatTitle(state.conversations.find(item => item.id === id) ?? { title: "" });
      if (museMode()) {
        if (!await formDialog({ title: t(id === state.mainChatID ? "deleteMainTitle" : "deleteTitle"),
          message: `${name}\n\n${t("deleteBody")}${id === state.mainChatID ? `\n\n${t("deleteMainScope")}` : ""}`,
          confirm: t("delete"), destructive: true, testID: "dialog",
          submit: async () => { await api(`/api/conversations/${id}`, { method: "DELETE" }); } })) return;
        conversationsRequest++;
        state.conversations = state.conversations.filter(item => item.id !== id);
      } else {
        if (await ask({ title: t("deleteTitle"), message: t("deleteBody"), confirm: t("delete"), destructive: true }) !== "confirm") return;
        if (!await api(`/api/conversations/${id}`, { method: "DELETE" }).then(() => true, failed)) return;
      }
      if (id === state.mainChatID) state.mainChatID = null;
      state.view = null; viewCache.delete(id); scheduleList(); go("#/", true);
    } },
  ]);
}

function resizeComposer() {
  const textarea = composerRefs?.textarea;
  if (!textarea) return;
  const fit = () => { textarea.style.height = "auto"; textarea.style.height = `${Math.min(textarea.scrollHeight, 220)}px`; };
  fit();
  // Decision 0061 (B3, B5, B6): on a phone in the app shell the box becomes a card once the text needs a second line, and a pill again only once it's empty.
  const box = textarea.closest<HTMLElement>(".composer");
  if (!box) return;
  const card = box.hasAttribute("data-expanded");
  const style = getComputedStyle(textarea), oneLine = (parseFloat(style.lineHeight) || 24) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const want = phoneKit() && (card ? textarea.value !== "" : textarea.value.includes("\n") || textarea.scrollHeight > oneLine + 2);
  if (want === card) return;
  box.toggleAttribute("data-expanded", want);
  fit();
}
/** Decision 0061 (B3, B6): the message box's changes of shape move as Muse's do. Call it before a change (typing, sending) and run what it returns after: the card
 * grows or shrinks from its bottom edge (the chat above follows it), the text glides to its new place, and when the send button goes, the microphone slides into
 * its place. Phones in the app shell only; nothing with reduced motion. */
let reshaping: Animation | undefined;
function composerMotion() {
  const refs = composerRefs, box = refs?.textarea.closest<HTMLElement>(".composer");
  if (!refs || !box?.isConnected || !phoneKit() || reducedMotion.matches || main?.classList.contains("empty")) return undefined;
  const shown = () => refs.send.offsetParent !== null, mic = [...box.querySelectorAll<HTMLElement>(".composer-mic, .dictation-done")].find(button => button.offsetParent !== null);
  const before = { box: box.getBoundingClientRect(), text: refs.textarea.getBoundingClientRect(), mic: mic?.getBoundingClientRect(), card: box.hasAttribute("data-expanded"),
    send: shown() };
  return () => {
    if (!box.isConnected) return;
    const reshaped = box.hasAttribute("data-expanded") !== before.card, sendGone = before.send && !shown();
    if (!reshaped && !sendGone) return;
    // Measured from Muse at 60 frames a second: about 0.18 s, easing out (a quarter of the way after one frame, half after two).
    const timing = { duration: 180, easing: "cubic-bezier(0.33, 1, 0.68, 1)" };
    // An offset rather than a transform, so the glide keeps step with the box's height (the iPhone runs transforms apart, a frame ahead).
    const glide = (element: HTMLElement, from: DOMRect) => {
      element.getAnimations().forEach(animation => animation.cancel());
      const to = element.getBoundingClientRect(), x = from.left - to.left, y = from.top - to.top;
      if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) {
        element.animate([{ position: "relative", left: `${x}px`, top: `${y}px` }, { position: "relative", left: "0px", top: "0px" }], timing);
      }
    };
    if (reshaped) {
      if (reshaping?.effect && (reshaping.effect as KeyframeEffect).target === box) reshaping.cancel();
      const height = box.getBoundingClientRect().height;
      // The contents sit on the box's bottom edge and are clipped by it while it grows or shrinks.
      box.setAttribute("data-shaping", "");
      const change = reshaping = box.animate([{ height: `${before.box.height}px` }, { height: `${height}px` }], timing);
      // A change cut short by the next one leaves the clip to it.
      const done = () => { if (reshaping === change) box.removeAttribute("data-shaping"); };
      change.addEventListener("finish", done); change.addEventListener("cancel", done);
      glide(refs.textarea, before.text);
    }
    if (mic && before.mic) glide(mic, before.mic);
  };
}

const composing = new WeakSet<HTMLTextAreaElement>();
function composerField(key: string) {
  const textarea = h("textarea", { className: "composer-input", rows: 1, "data-testid": "composer-input", ...readOnly() ? { readOnly: true } : {} });
  textarea.value = state.drafts.get(key) ?? "";
  if (nativeShell()?.workspaceLanguage) {
    textarea.addEventListener("compositionstart", () => composing.add(textarea));
    textarea.addEventListener("compositionend", () => composing.delete(textarea));
  }
  textarea.addEventListener("input", () => {
    const motion = composerMotion(), current = draftKey();
    if (current === "space-new") state.untouchedSpaceStarter = false;
    state.drafts.set(current, textarea.value);
    resizeComposer(); updateComposer(); updatePicker(); motion?.();
  });
  textarea.addEventListener("keyup", event => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) updatePicker(); });
  textarea.addEventListener("click", () => updatePicker());
  textarea.addEventListener("blur", () => { if (composerRefs) composerRefs.picker.hidden = true; });
  textarea.addEventListener("keydown", event => {
    // WebKit can end composition before the candidate-confirmation keydown.
    if (event.isComposing || event.keyCode === 229) return;
    if (pickerKey(event)) return;
    if (event.key === "Enter" && !event.shiftKey && wide.matches) { event.preventDefault(); if (!isBusy() || hostAway() || queueable()) void send(); }
  });
  textarea.addEventListener("paste", event => {
    const data = event.clipboardData;
    const text = !!data?.types.includes("text/plain");
    const files = [...data?.files ?? []].filter(file => !text || !genericImage(file));
    if (!files.length || editingHere()) return;
    event.preventDefault();
    void attach(pastedFiles(files));
  });
  return textarea;
}

/** Decision 0305: while the computer is away the message box says itself what becomes of a message; a new chat can't be begun meanwhile. */
function hintAt(field: HTMLTextAreaElement) {
  // While it listens, the box says that.
  if (field.closest(".listening")) return;
  const later = safeSpace() && !readOnly() && hostAway() && !updatingNow(), hint = t(readOnly() ? "readOnlyComposer" : "messagePlaceholder");
  field.placeholder = later ? say(shownId() === null ? "connNewChatLater" : "messageLater", connectionEnv()) : hint;
  if (later) field.setAttribute("aria-description", field.placeholder); else field.removeAttribute("aria-description");
}
function renderComposer(id: number | null, parked?: HTMLTextAreaElement) {
  const key = draftKey();
  takeCarriedFiles(key);
  if (key === "space-new" && nativeSpaceHandoff() && !state.attachments.length && !state.replyDrafts.has(key)) prepareSpaceDraft();
  const textarea = parked ?? composerField(key);
  textarea.setAttribute("aria-label", t(readOnly() ? "readOnlyComposer" : "messagePlaceholder"));
  hintAt(textarea);
  // Round 5: after a choice in the "+" sheet, the message box gets its focus back once the picker is done, if it had it.
  let refocus = false;
  const afterPick = () => { if (refocus) { refocus = false; textarea.focus({ preventScroll: true }); } };
  const input = (testID: string, extra: Record<string, string | boolean> = {}) => {
    const element = h("input", { type: "file", hidden: true, "data-testid": testID, ...extra });
    let current: (() => boolean) | undefined;
    element.addEventListener("click", () => { if (appShell()) current = attachmentDestination(); });
    element.addEventListener("change", () => {
      if (element.files?.length && current && !current()) toast(t("attachmentChanged"), "error");
      else void attach([...element.files ?? []]);
      current = undefined;
      element.value = "";
      afterPick();
    });
    element.addEventListener("cancel", () => { current = undefined; afterPick(); });
    return element;
  };
  const picker = input("attach-input", { multiple: true });
  const camera = input("attach-camera-input", { accept: "image/*", capture: "environment" });
  const photos = input("attach-photos-input", { accept: "image/*,video/*", multiple: true });
  const images = input("attach-images-input", { accept: "image/*", multiple: true });
  const videos = input("attach-videos-input", { accept: "video/*", multiple: true });
  // The iPhone app (build 9) opens its own picker; a browser opens the file chooser.
  const choose = (kind: "camera" | "photos" | "videos" | "files", fallback: HTMLInputElement) => {
    if (nativeShell()?.pick) void attachNative(kind, afterPick); else fallback.click();
  };
  const sendButton = h("button", { type: "button", className: "send-button", "data-testid": "send", onclick: () => void (isBusy() && !hostAway() && !queueable() ? stop() : send()) }, icon("send"));
  const row = h("div", { className: "composer-row" });
  const attachButton: HTMLButtonElement = h("button", { type: "button", className: "icon-button composer-attach", "aria-label": t("attach"), title: t("attach"), "aria-haspopup": "menu", "data-testid": "attach",
    onmousedown: (event: Event) => event.preventDefault(),
    onclick: () => appShell() && !wide.matches ? plusSheet({ field: textarea, opener: attachButton, picked: typing => { refocus = typing; wasTyping = typing; },
      // Decision 0064 (C8): while the Host is away everything here needs it: shown greyed, with one line saying when it's back. Decision 0081: with the
      // offline copy, photos and files can still be added (they wait with the message); only services and the model need the Host.
      ...keepingFiles() ? { note: say("connFilesWait", connectionEnv()) } : hostAway() || offlineStart() ? { note: updatingNow() ? t("fastOpenWait") : say("connNeedsHost", connectionEnv()), disabled: true } : {},
      tiles: [...(touch.matches ? [{ label: t("camera"), icon: "camera" as const, testID: "plus-camera", run: () => choose("camera", camera) }] : []),
        { label: t("photos"), icon: "image", testID: "plus-photos", run: () => choose("photos", images) }],
      rows: [{ label: t("plusAddFiles"), icon: "clip", testID: "plus-files", run: () => choose("files", picker) },
        ...canOpenChatTalk() ? [{ label: t("talk"), icon: "mic" as const, testID: "plus-talk", run: chatTalk }] : [],
        { label: t("plusAddVideos"), icon: "playCircle", testID: "plus-videos", run: () => choose("videos", videos) },
        // Decision 0082: services (connectors and sites) need a computer, so This iPhone doesn't offer them.
        ...state.settings?.features?.phone ? [] : [{ label: t("services"), icon: "plug" as const, testID: "plus-services", disabled: keepingFiles(), run: () => { refocus = false; startMention(); } }],
        // Decision 0062 (P1): the model, with the current one named; its sheet hands the keyboard back as "+" would have.
        ...chatModel().loading ? [] : [{ ...modelChoice(() => { refocus = false; const { current, disabled, change } = chatModel(); modelSheet(current, disabled, change, "plus-model", wasTyping ? textarea : null); }),
          disabled: keepingFiles() }]] })
      : (hostAway() || offlineStart()) && !keepingFiles() ? cantNow() : menu(attachButton, [
        ...(touch.matches ? [{ label: t("camera"), icon: "camera" as const, testID: "attach-camera", run: () => camera.click() }] : []),
        { label: t("photos"), icon: "image", testID: "attach-photos", run: () => photos.click() },
        { label: t("files"), icon: "clip", testID: "attach-files", run: () => picker.click() },
        ...keepingFiles() ? [] : [...state.settings?.features?.phone ? [] : [{ label: t("services"), icon: "plug" as const, testID: "attach-services", run: () => startMention() }],
          ...appShell() && !chatModel().loading ? [(({ detail, ...choice }) => ({ ...choice, label: detail ? `${choice.label} · ${detail}` : choice.label, testID: "attach-model", separatorBefore: true }))(
            modelChoice(() => modelMenu(attachButton)))] : []],
      ], { className: "attach-menu", focus: document.activeElement !== textarea }) }, icon("plus", 22));
  let wasTyping = false;
  let box: HTMLElement | null = null;
  const insert = (text: string, key: string) => {
    const join = (value: string) => {
      const before = value.replace(/\s+$/, "");
      return before ? `${before}${/[\u3000-\u9fff\uff00-\uffef]$/.test(before) ? "" : " "}${text}` : text;
    };
    const live = composerRefs?.textarea;
    if (live?.isConnected && draftKey() === key) {
      live.value = join(live.value);
      live.dispatchEvent(new Event("input"));
      return true;
    }
    state.drafts.set(key, join(state.drafts.get(key) ?? ""));
    return false;
  };
  const ready = () => !isBusy() && !editingHere() && !state.sending && state.uploading === 0 && !!state.settings?.providers.some(provider => provider.configured);
  // Decision 0301: words that are being spoken. The chat may have been left meanwhile; they are its draft then. A message that was being edited has none.
  const spokenKey = () => state.editing && editingHere() ? `${draftKey()}\n${state.editing.entry}` : draftKey();
  // While a sent message is being edited, or sent again, the chat's draft is what was in the box before.
  const aside = (key: string) => String(state.editBackup?.conversation) === key ? state.editBackup : null;
  const field = (key: string) => composerRefs?.textarea.isConnected && spokenKey() === key && !aside(key) ? composerRefs.textarea : undefined;
  const read = (key: string) => field(key)?.value ?? (key.includes("\n") ? undefined : aside(key)?.text ?? state.drafts.get(key) ?? "");
  const write = (text: string, key: string, fresh = false) => {
    const shown = field(key), kept = shown ? null : aside(key);
    if (!shown && key.includes("\n")) return;
    if (kept) kept.text = text; else state.drafts.set(key.split("\n")[0]!, text);
    if (!shown) { if (offlineStart()) carryOver(true); else keepDrafts(); return; }
    const motion = composerMotion();
    if (shown.value !== text) shown.value = text;
    // The card the words needed goes with them.
    if (fresh) shown.closest(".composer")?.removeAttribute("data-expanded");
    resizeComposer(); updateComposer(); motion?.();
  };
  const makeMic = () => canDictate() ? dictationButton(row, textarea, { key: () => localSpeech() ? spokenKey() : draftKey(), field, read, write, away: () => hostAway(), insert: (text, key) => { insert(text, key); }, hold: () => touch.matches, area: () => box,
    talk: () => canOpenChatTalk() && !editingHere() ? { run: chatTalk, working: isBusy() } : undefined,
    canHold: () => state.uploading === 0, send: (text, key) => { if (insert(text, key) && ready()) void send(); },
    conversation: () => state.route.name === "chat" && typeof state.route.id === "number" ? state.route.id : null }) : null;
  const mic = makeMic();
  row.append(h("div", { className: "composer-controls" }, attachButton, textarea, mic, sendButton));
  const chips = h("div", { className: "attachment-chips" });
  const reply = h("div", { className: "muse-reply-draft", hidden: true, "data-testid": "reply-draft" });
  const follow = h("div", { className: "follow-chips" });
  const services = h("div", { className: "service-chips", "data-testid": "service-chips" });
  const servicePicker = h("div", { className: "service-picker", role: "listbox", "aria-label": t("services"), hidden: true, "data-testid": "service-picker" });
  // Decision 0120: while the chat works on the person's own request, Send goes to the run and this is the other way: after it finishes.
  const afterButton: HTMLButtonElement = h("button", { type: "button", "data-testid": "send-after", onclick: () => void send(undefined, true) }, t("steerAfter"));
  const afterRow = h("div", { className: "composer-after", hidden: true }, afterButton);
  const modelWarning = state.settings?.modelConnections ? h("div", { className: "setting-description", hidden: true, role: "status", "data-testid": "model-recovery" }) : null;
  const inputWarning = state.settings?.features?.nativeRerunInputs ? h("div", { className: "rerun-warning", role: "alert" }) : null;
  composerRefs = { textarea, send: sendButton, attach: attachButton, chips, follow, services, picker: servicePicker, reply, after: afterButton, afterRow, modelWarning, inputWarning,
    // Decision 0105: the media read after the box was drawn (opening from the copy) adds the microphone where it would have been, keeping what's typed.
    addMic: () => { if (!row.isConnected || row.querySelector('[data-testid="dictate"]')) return; const added = makeMic(); if (added) sendButton.before(added); } };
  if (!cachedSkills() && !skillsRequested) { skillsRequested = true; void loadSkills().then(() => updateComposer(), () => { skillsRequested = false; }); }
  void loadServices(id).catch(() => {});
  queueMicrotask(resizeComposer);
  const suggestions = h("div", { className: "suggestions", "data-testid": "suggestions" }, ...[t("suggestion1"), t("suggestion2"), t("suggestion3")].map(text =>
    h("button", { type: "button", className: "suggestion", onclick: () => { if (composerRefs) { composerRefs.textarea.value = text; void send(); } } }, text)));
  box = h("div", { className: "composer", "data-testid": "composer" }, modelWarning, follow, id === null ? suggestions : null, museMode() ? reply : null, chips, row, focusedComposer() ? null : afterRow);
  // Decision 0085: the away chat takes no files (they wait for the computer; its "+" is hidden by its page's style); its banner, or the computer page's,
  // goes above the box.
  awaySlot = h("div", { className: "away-slot", "data-testid": "away-slot", hidden: true });
  awaySlotKey = "";
  drawAwaySlot();
  return h("div", { className: "composer-wrap" }, servicePicker, inputWarning, services, awaySlot, box, picker, camera, photos, images, videos);
}

const genericImage = (file: File) => file.type.startsWith("image/") && (!file.name || /^image\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?)$/i.test(file.name));
function pastedFiles(files: File[]) {
  const generic = files.filter(genericImage);
  return files.map(file => {
    const index = generic.indexOf(file);
    if (index < 0) return file;
    const extension = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
    return new File([file], generic.length === 1 ? `Pasted Image.${extension}` : `Pasted Image ${index + 1}.${extension}`, { type: file.type, lastModified: file.lastModified });
  });
}

let dragDepth = 0, dropsWatched = false;
const draggingFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");
const dropTarget = () => {
  if (!state.paired || state.route.name !== "chat" || editingHere() || document.querySelector("dialog[open]")) return null;
  const composer = main?.querySelector<HTMLElement>(".composer");
  return composer?.isConnected ? composer : null;
};
function watchDrops() {
  if (dropsWatched) return;
  dropsWatched = true;
  const clear = () => { dragDepth = 0; document.querySelector(".composer.dropping")?.classList.remove("dropping"); };
  document.addEventListener("dragenter", event => {
    if (!draggingFiles(event) || !dropTarget()) return;
    dragDepth += 1;
    dropTarget()?.classList.add("dropping");
  });
  document.addEventListener("dragover", event => {
    if (!draggingFiles(event) || !dropTarget()) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
  });
  document.addEventListener("dragleave", event => {
    if (!draggingFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) clear();
  });
  document.addEventListener("drop", event => {
    if (!draggingFiles(event)) return;
    const target = dropTarget();
    clear();
    if (!target) return;
    event.preventDefault();
    void attach([...event.dataTransfer!.files]);
  });
}

const shownView = () => state.route.name === "chat" && state.view?.summary.id === state.route.id ? state.view : null;
function syncFilesChip() {
  if (!composerRefs) return;
  const files = conversationFiles(shownView());
  const current = composerRefs.services.querySelector<HTMLButtonElement>("[data-testid=files-chip]");
  if (!files.length) { current?.remove(); return; }
  if (current) updateFilesChip(current, files.length);
  else composerRefs.services.prepend(filesChip()!);
}

function conversationFiles(view: View | null) {
  if (!view || focusedComposer()) return [];
  const id = view.summary.id;
  const absolute = (path: string) => normalize(path.replace(/^\/+/, ""));
  const files: string[] = [];
  const add = (path: string) => {
    const file = absolute(path);
    if (!file || file === "MEMORY.md" || appPath(file) || /(^|\/)skills\//.test(file) || files.includes(file)) return;
    files.push(file);
  };
  for (const block of view.blocks) {
    if (block.kind.type === "userText") for (const path of (block.kind.files as string[] | undefined) ?? []) add(path);
    if (block.kind.type !== "thinking") continue;
    for (const entry of (block.kind.trace as Trace).entries) {
      const invocation = entry.invocation;
      if (!invocation?.args.path || !("succeeded" in invocation.outcome)) continue;
      const remove = (path: string) => {
        const removed = absolute(path);
        for (let index = files.length - 1; index >= 0; index--) if (files[index] === removed || files[index]!.startsWith(`${removed}/`)) files.splice(index, 1);
      };
      if (invocation.name === "ox.fs.move" && invocation.args.from) remove(invocation.args.from);
      if (/^ox\.fs\.(write|edit|copy|move)$/.test(invocation.name)) add(invocation.args.path);
      else if (invocation.name === "ox.fs.rm") remove(invocation.args.path);
    }
  }
  return files;
}

function updateFilesChip(chip: HTMLButtonElement, count: number) {
  chip.setAttribute("aria-label", uiPolish() && count === 1 ? t("filesCountOne") : t("filesCount", { count }));
  chip.querySelector(".files-count")!.textContent = `· ${count}`;
}

function filesChip() {
  const files = conversationFiles(shownView());
  if (!files.length) return null;
  const kind = (path: string): IconName => imageExtensions.test(path) ? "image" : audioExtensions.test(path) ? "speaker" : "file";
  const chip: HTMLButtonElement = h("button", { type: "button", className: "service-chip files-chip", "aria-haspopup": "menu", "data-testid": "files-chip",
    onclick: () => menu(chip, conversationFiles(shownView()).map(path => ({ label: path.split("/").at(-1)!, icon: kind(path), testID: "files-chip-item",
      run: () => openFile(path) })), { className: "files-menu", aboveCenter: uiPolish() }) },
    icon("folder", 14), h("span", { className: "service-chip-name" }, t("files")), h("span", { className: "files-count" }));
  updateFilesChip(chip, files.length);
  return chip;
}

/** Decision 0098: while the chat works, a plain message (words or files; not an edit, a reply, a skill or something kept for later) can wait in line. */
function queueable() {
  if (!sendWhileWorking() || !composerRefs || !isBusy() || hostAway() || offlineStart() || readOnly() || editingHere()) return false;
  if (state.route.name !== "chat" || state.route.id === null || state.view?.summary.id !== state.route.id) return false;
  if (museMode() && state.replyDrafts.has(draftKey())) return false;
  // Messages written while the Host was away and still waiting on this device go first: a new one goes behind them (decision 0064, C7), not into the Host's line ahead of them.
  const chat = state.route.id;
  if (liveQueue().some(item => item.chat === chat && item.state !== "failed")) return false;
  const text = composerRefs.textarea.value.trim();
  if (!text && !state.attachments.length) return false;
  return !slashInvocation(text) && !state.attachments.some(file => keptPath.test(file.path));
}

/** Decision 0120: what Send does while the chat works: it goes to the run when the Host offers that for this run, and waits for the chat to be free when it does not. */
function canSteer() { return steerRun() && queueable() && state.view?.steerable === true; }

function missingChatModel() {
  return !!state.settings?.modelConnections && !offered(state.settings, chatModel().current);
}

function chooseAnotherModel() {
  const picker = chatModel();
  modelPicker(picker.current, picker.disabled, picker.change, "recovery-model", composerRefs?.textarea);
}

function showModelRecovery(warning: HTMLElement, missing: boolean, hidden: boolean) {
  const settings = state.settings;
  if (hidden || !settings?.modelConnections || hostAway() || offlineStart() || readOnly()) { warning.hidden = true; return; }
  const { current } = chatModel();
  const provider = providerFor(settings, current);
  const issue = provider && connectionIssue(provider);
  const canChoose = settings.providers.some(item => selectable(settings, item));
  if (!missing && (!issue || transcriptRoot?.querySelector('[data-testid="run-error-choose"], .model-recovery [data-testid="run-error-models"]')) || !current && !canChoose) { warning.hidden = true; return; }
  const message = missing ? [current ? unavailableName(current) : "", t("modelUnavailableBody")].filter(Boolean).join(". ")
    : `${connectionName(settings, provider!)} · ${issue}`;
  warning.hidden = false;
  const key = JSON.stringify([message, canChoose]);
  if (warning.dataset.key === key) return;
  warning.dataset.key = key;
  warning.replaceChildren(h("span", {}, message), " ", h("button", { type: "button", className: "link-button", "data-testid": "model-recovery-settings",
    onclick: () => openModelConnection(provider) }, t("errOpenModels")));
  if (canChoose) warning.append(" ", h("button", { type: "button", className: "link-button", "data-testid": "model-recovery-choose",
    onclick: chooseAnotherModel }, t(current ? "modelChooseAnother" : "modelChoose")));
}

function updateComposer() {
  if (!composerRefs) return;
  // Decision 0081: the apps may open the live workspace on their own check, so in an offline start what's being written is kept for it as it changes.
  if (offlineStart()) carryOver(true); else keepDrafts();
  hintAt(composerRefs.textarea);
  // C7: Stop needs the Host; while it's away the button is Send, and a message waits to be sent.
  const busy = isBusy() && !hostAway();
  // Decision 0098: while the chat works, words or files in the box can wait in line: the button is Send, and an empty box still shows Stop.
  const waiting = busy && queueable();
  const editing = editingHere();
  const ready = !!composerRefs.textarea.value.trim() || (!editing && state.attachments.length > 0);
  const replying = museMode() && state.replyDrafts.has(draftKey());
  const unavailable = museMode() && state.unavailableChats.has(shownId() ?? PENDING);
  const missing = missingChatModel(), changing = changingModels.has(shownId() ?? PENDING);
  if (composerRefs.modelWarning) showModelRecovery(composerRefs.modelWarning, missing, unavailable || changing || busy || state.sending);
  const attaching = state.uploading > 0 || nativePicking > 0 || keepingNow > 0;
  const disabled = waiting ? attaching || state.sending
    : !busy && (unavailable || missing || changing || !ready || attaching || state.sending || replying && quotePreview?.status !== "ready"
    || !state.settings?.providers.some(provider => provider.configured));
  const hidden = !desktopShell() && !busy && !ready && !state.sending;
  const layoutChanged = museMode() && (composerRefs.attach.hidden !== !!editing || composerRefs.send.disabled !== disabled || composerRefs.send.hidden !== hidden);
  composerRefs.attach.hidden = !!editing;
  composerRefs.attach.disabled = unavailable || nativePicking > 0 || keepingNow > 0;
  const mode = busy && !waiting ? "stop" : "send";
  if (composerRefs.send.dataset.state !== mode) composerRefs.send.replaceChildren(icon(mode, mode === "stop" ? 14 : 20));
  const steering = waiting && canSteer();
  composerRefs.send.setAttribute("aria-label", mode === "stop" ? t("stop") : steering ? t("steerSend") : t("send"));
  composerRefs.afterRow.hidden = focusedComposer() || !(steering && ready);
  composerRefs.after.textContent = t("steerAfter");
  composerRefs.send.dataset.state = mode;
  composerRefs.send.disabled = disabled;
  composerRefs.send.hidden = hidden;
  composerRefs.chips.replaceChildren(...state.attachments.map(file => h("span", { className: "chip", "data-testid": "attachment-chip" }, icon("file", 14), h("span", {}, file.name),
    h("button", { type: "button", className: "chip-remove", "aria-label": t("removeAttachment"), "data-testid": "remove-attachment", onclick: () => {
      state.attachments = state.attachments.filter(item => item !== file); updateComposer();
      // Decision 0081: a file kept for later goes from this device too.
      if (keptPath.test(file.path)) dropKept(file.path);
    } }, icon("close", 12)))), ...state.uploads.values(), ...(state.uploading && !state.uploads.size ? [h("span", { className: "chip muted" }, t("uploading"))] : []));
  const intents = !busy ? state.view?.follow ?? [] : [];
  composerRefs.follow.replaceChildren(...intents.map(intent => h("button", { type: "button", className: "follow-chip", "data-testid": "follow-chip",
    onclick: () => { composerRefs!.textarea.value = intent.message; void send(); } }, intent.label)),
    ...(!intents.length && memoryIntent() ? [h("button", { type: "button", className: "follow-chip", "data-testid": "import-memory",
      onclick: () => { if (memoryIntent()) void send({ skill: "import-memory", title: t("importMemory") }); else updateComposer(); } }, t("importMemory"))] : []));
  renderReplyDraft();
  if (layoutChanged) resizeComposer();
}

const memoryVisits = new WeakSet<object>();
function memoryIntent() {
  const route = state.route;
  if (route.name !== "chat" || route.id !== null || (route.space && uiPolish())) return false;
  const skill = cachedSkills()?.find(row => row.name === "import-memory");
  // Rich pages: once shown on this visit, the chip stays while typing or dictating, so the chat box doesn't jump.
  const typing = !!composerRefs?.textarea.value && !(state.settings?.features?.richPages && memoryVisits.has(route));
  if (state.temporaryDraft || !composerRefs || typing || state.attachments.length || state.uploading
    || state.pendingServices.length || isBusy() || state.sending || editingHere() || !skill?.builtIn || !skill.enabled || !state.settings?.providers.some(provider => provider.configured)) return false;
  if (memoryVisits.has(route)) return true;
  if (document.querySelector("dialog[open]")) return false;
  const shown = Number(localStorage.getItem("ox.memoryIntent") ?? 0) || 0;
  if (shown >= 3) return false;
  memoryVisits.add(route);
  try { localStorage.setItem("ox.memoryIntent", String(shown + 1)); } catch {}
  return true;
}

async function loadServices(conversation: number | null) {
  const shown = () => (state.route.name === "chat" ? state.route.id : null) === conversation;
  if (!shown()) return;
  const request = ++servicesRequest;
  const { services } = await api<{ services: ServiceItem[] }>(`/api/services${conversation === null ? "" : `?conversation=${conversation}`}`);
  if (request !== servicesRequest || !shown()) return;
  serviceCatalog = services.filter(service => service.available);
  attachedServices = conversation === null ? [] : serviceCatalog.filter(service => service.attached);
  attachedFor = conversation;
  renderServiceChips();
  updatePicker();
}

function chosenServices(): ServiceItem[] {
  const id = state.route.name === "chat" ? state.route.id : null;
  if (id === null) return state.pendingServices.map(domain => serviceCatalog.find(service => service.domain === domain) ?? { domain, name: domain, available: true });
  return attachedFor === id ? attachedServices : [];
}

function editingHere() {
  const editing = state.editing;
  return editing && state.route.name === "chat" && state.route.id === editing.conversation ? editing : null;
}

function startEdit(entry: number, text: string) {
  if (!composerRefs || state.route.name !== "chat" || state.route.id === null) return;
  composerRefs.inputWarning?.replaceChildren();
  if (museMode() && !state.editBackup) {
    state.editBackup = { conversation: state.route.id, text: composerRefs.textarea.value, attachments: state.attachments, reply: state.replyDrafts.get(draftKey()) };
    if (state.editBackup.reply) toast(t("mrEditReplyCancelled"));
    state.replyDrafts.delete(draftKey()); retireQuotePreview();
  }
  state.editing = { conversation: state.route.id, entry };
  state.attachments = [];
  composerRefs.textarea.value = text;
  state.drafts.set(draftKey(), text);
  resizeComposer();
  renderServiceChips();
  updateComposer();
  composerRefs.textarea.focus();
  composerRefs.textarea.setSelectionRange(text.length, text.length);
}

function cancelEdit() {
  state.editing = null;
  const backup = state.editBackup; state.editBackup = null;
  if (composerRefs) {
    composerRefs.inputWarning?.replaceChildren();
    composerRefs.textarea.value = backup?.text ?? "";
    if (backup) {
      state.drafts.set(draftKey(), backup.text); state.attachments = backup.attachments;
      if (backup.reply) state.replyDrafts.set(draftKey(), backup.reply);
    } else state.drafts.delete(draftKey());
    resizeComposer();
  }
  renderServiceChips();
  updateComposer();
}

type InputReview = { choice: TurnChoice; main: boolean; model: ModelChoice };
type ReviewedView = View & { nativeReruns?: { review: TurnChoice["review"]; inputs?: Record<string, RetainedTurn> } };

function sameRerunModel(model: ModelChoice, current: ModelChoice | null) {
  return current && sameConnection(model, current) && current.modelId === model.modelId && current.thinkingLevel === model.thinkingLevel;
}

function reviewableDraft(id: number) {
  const key = String(id), backup = state.editBackup;
  return !state.uploading && !nativePicking && !state.attachments.length && !state.replyDrafts.has(key) &&
    !replySends.has(key) && !state.unconfirmedSends.has(key) && !backup?.reply && !backup?.attachments.length;
}

async function reviewRerun(id: number, entry: number, editing: boolean, selected?: string) {
  const route = state.route, view = state.view;
  let title = t(editing ? "editAgainTitle" : "regenerateTitle"), checked: InputReview | undefined;
  if (state.settings?.features?.nativeRerunInputs) {
    const original = view?.blocks.find(block => block.kind.type === "userText" && block.kind.entry === entry)?.kind;
    if (view?.summary.id !== id || !original) throw new Error(t("museMessageChanged"));
    const kind = retainedInputKind(Array.isArray(original.files) && original.files.length > 0, !!original.reply, !!original.skill);
    if (kind) {
      if (!reviewableDraft(id) || editing !== !!editingHere()) throw new Error(t("finishDraftFirst"));
      const live = await api<ReviewedView>(`/api/conversations/${id}?side=1`, { live: true, signal: AbortSignal.timeout(12_000) });
      const offer = live.nativeReruns, role = editing ? "user" : "assistant";
      const source = editing ? original.source : selected ?? Object.keys(offer?.inputs ?? {}).find(key =>
        offer?.inputs?.[key]?.entry === entry && view.messageActions?.targets[key]?.role === role);
      const model = view.summary.model;
      if (!offer || typeof source !== "string" || offer.inputs?.[source]?.entry !== entry || offer.inputs[source].kind !== kind ||
          live.summary.id !== id || offer.review.id !== id || offer.review.scope.epoch !== state.settings?.contentEpoch || state.route !== route ||
          view.messageActions?.targets[source]?.role !== role || !sameMessageRef(view.messageActions.targets[source]?.ref, live.messageActions?.targets[source]?.ref) ||
          view.messageActions.revision !== live.messageActions?.revision || view.summary.lastActivity !== live.summary.lastActivity ||
          !!view.summary.mainChat !== !!live.summary.mainChat || !model?.connectionId || !sameRerunModel(model, live.summary.model) ||
          state.sending || editing !== !!editingHere()) throw new Error(t("museMessageChanged"));
      checked = { choice: { review: offer.review, entry, source }, main: !!view.summary.mainChat, model };
      title = t(({ files: "repeatFiles", quote: "repeatQuote", quoteFiles: "repeatQuoteFiles",
        skill: "repeatSkill", skillFiles: "repeatSkillFiles" } as const)[kind]);
    }
  }
  if (await ask({ title, message: t("regenerateBody"), confirm: t(editing ? "send" : "regenerateConfirm"), destructive: true }) !== "confirm") return;
  if (checked && (state.route !== route || !reviewableDraft(id) || state.sending || isBusy() || editing !== !!editingHere() ||
      checked.choice.review.scope.epoch !== state.settings?.contentEpoch)) throw new Error(t("museMessageChanged"));
  return { checked };
}

async function replaceReviewed({ choice, main, model }: InputReview, text?: string) {
  const { review } = choice, path = `/api/conversations/${review.id}/reruns`, key = crypto.randomUUID();
  const matches = (result: RerunReceipt) => result?.requestId === key && result.main === main && result.edited === (text !== undefined) &&
    result.submitted === true && Number.isSafeInteger(result.id) && result.id > 0 && result.id !== review.id &&
    result.choice?.entry === choice.entry && result.choice.source === choice.source && result.choice.review?.id === review.id &&
    result.choice.review.revision === review.revision && result.choice.review.scope?.device === review.scope.device &&
    result.choice.review.scope.connection === review.scope.connection && result.choice.review.scope.epoch === review.scope.epoch;
  let result: RerunReceipt;
  try {
    result = await api<RerunReceipt>(path, { method: "POST", headers: { "idempotency-key": key }, json: { choice, text } });
    if (!matches(result)) throw new UnconfirmedReceipt();
  } catch (error) {
    if (!unavailableReceipt(error)) throw error;
    result = await api<RerunReceipt>(`${path}/${key}`, { live: true, signal: AbortSignal.timeout(12_000) });
    if (!matches(result)) throw new Error(t("rerunResultUnknown"));
  }
  const next = await api<View>(`/api/conversations/${result.id}`, { live: true, signal: AbortSignal.timeout(12_000) });
  if (review.scope.epoch !== state.settings?.contentEpoch || next.summary?.id !== result.id || !!next.summary.mainChat !== main ||
      !sameRerunModel(model, next.summary.model)) {
    throw new Error(t("rerunResultUnknown"));
  }
  return result;
}

async function rerunFrom(id: number, entry: number, text?: string, checked?: InputReview) {
  const origin = state.route, editingBackup = state.editBackup?.conversation === id ? state.editBackup : null;
  const { id: created } = checked ? await replaceReviewed(checked, text) :
    await api<{ id: number }>(`/api/conversations/${id}/rerun`, { method: "POST", json: { entry, ...(text === undefined ? {} : { text }) } });
  viewCache.delete(id);
  if (id === state.mainChatID) state.mainChatID = created;
  const backup = editingBackup ?? (museMode() ? { text: state.drafts.get(String(id)) ?? "",
    attachments: shownId() === id ? state.attachments : state.attachmentDrafts.get(String(id)) ?? [], reply: state.replyDrafts.get(String(id)) } : null);
  const destinationUsed = state.drafts.has(String(created)) || state.replyDrafts.has(String(created))
    || (state.attachmentDrafts.get(String(created))?.length ?? 0) > 0 || shownId() === created && (!!composerRefs?.textarea.value || state.attachments.length > 0);
  const keepSource = museMode() && (replySends.has(String(id)) || state.unconfirmedSends.has(String(id)));
  if (backup && !destinationUsed && !keepSource) {
    state.drafts.set(String(created), backup.text); state.attachmentDrafts.set(String(created), [...backup.attachments]);
    if (backup.reply) state.replyDrafts.set(String(created), backup.reply);
    moveWords(String(id), String(created));
    state.drafts.delete(String(id)); state.attachmentDrafts.delete(String(id)); state.replyDrafts.delete(String(id)); state.unavailableChats.delete(id);
    if (shownId() === id) { if (composerRefs) composerRefs.textarea.value = ""; state.attachments = []; retireQuotePreview(); }
  } else if (editingBackup && keepSource) {
    state.drafts.set(String(id), editingBackup.text); state.attachmentDrafts.set(String(id), [...editingBackup.attachments]);
    if (editingBackup.reply) state.replyDrafts.set(String(id), editingBackup.reply);
  }
  if (editingBackup === state.editBackup) state.editBackup = null;
  state.conversations = state.conversations.filter(item => item.id !== id);
  scheduleList();
  if (!museMode() || state.route === origin || shownId() === id) go(`#/c/${created}`, museMode() ? !destinationUsed && !keepSource : true);
}

function rerunFailed(error: unknown, checked?: InputReview) {
  if (!checked || !(error instanceof APIError) || error.status !== 409) return failed(error, t("rerunResultUnknown"));
  const { id, scope } = checked.choice.review, region = composerRefs?.inputWarning;
  const current = () => region?.isConnected && state.paired && shownId() === id && state.deviceID === scope.device &&
    state.settings?.profile.id === scope.connection && state.settings.contentEpoch === scope.epoch;
  if (!region || !current()) return toast(t("museMessageChanged"), "error");
  region.replaceChildren();
  failed(error, t("rerunResultUnknown"), { region, run: () => {
    if (!current() || state.sending) return toast(t("museMessageChanged"), "error");
    void loadView();
  } });
}

async function regenerate(id: number, entry: number, source?: string) {
  let checked: InputReview | undefined;
  try {
    const review = await reviewRerun(id, entry, false, source);
    if (!review) return;
    checked = review.checked;
    if (!checked) return await rerunFrom(id, entry);
    composerRefs?.inputWarning?.replaceChildren();
    state.sending = true;
    updateComposer();
    try { await rerunFrom(id, entry, undefined, checked); }
    finally { state.sending = false; updateComposer(); }
  } catch (error) { rerunFailed(error, checked); }
}

async function branchFrom(id: number, entry: number) {
  if (await ask({ title: t("branchTitle"), message: t("branchBody"), confirm: t("branchConfirm") }) !== "confirm") return;
  await api<{ id: number }>(`/api/conversations/${id}/branch`, { method: "POST", json: { entry } }).then(({ id: created }) => { scheduleList(); go(`#/c/${created}`); },
    error => failed(error, t("branchResultUnknown")));
}

function generationLabel(kind: Kind) {
  if (museMode() && kind.generationRequest === "feed") return t("feedUpdateRequested");
  if (museMode() && kind.generationRequest === "ideas") return t("ideasRequested");
}

function conversationText(view: View) {
  const parts: string[] = [];
  let reply: string[] = [];
  const flush = () => { if (reply.length) parts.push(`${t("transcriptOx")}\n${reply.join("\n\n")}`); reply = []; };
  for (const block of view.blocks) {
    const kind = block.kind;
    if (kind.run === "scheduled") {
      flush();
      const note = itemsOf(block)[0]?.followThrough;
      if (note) parts.push(triggerLabel(note));
    } else if (kind.type === "userText") {
      flush();
      const label = generationLabel(kind);
      if (label) { parts.push(label); continue; }
      if (typeof kind.schedule === "string") { parts.push(t("transcriptSchedule", { name: kind.schedule.trim() || t("schedule") })); continue; }
      const skill = kind.skill as { name: string; argument: string } | undefined;
      if (skill) { parts.push([t("transcriptYou"), `/${skill.name}${skill.argument ? ` ${skill.argument}` : ""}`].join("\n")); continue; }
      const files = ((kind.files as string[] | undefined) ?? []).map(path => path.split("/").at(-1)!);
      parts.push([t("transcriptYou"), String(kind.text ?? ""), files.length ? t("transcriptFiles", { names: files.join(", ") }) : ""].filter(Boolean).join("\n"));
    } else if (kind.type === "agentContent" && !kind.failure) reply.push(...((kind.items as Item[] | undefined) ?? []).flatMap(item => item.text?.trim() ? [item.text.trim()] : []));
  }
  flush();
  return parts.join("\n\n");
}

function discardTemporary() {
  const id = temporaryID;
  if (id === null) return;
  temporaryID = null;
  viewCache.delete(id);
  void api(`/api/conversations/${id}`, { method: "DELETE" }).catch(() => {});
}

function renderServiceChips() {
  const editing = editingHere();
  const files = filesChip();
  composerRefs?.services.replaceChildren(...(files ? [files] : []), ...(editing ? [h("button", { type: "button", className: "service-chip editing-chip", "aria-label": t("cancelEditing"), title: t("cancelEditing"),
    "data-testid": "editing-chip", onclick: cancelEdit }, icon("pencil", 14), h("span", { className: "service-chip-name" }, t("editingMessage")), icon("close", 12))] : []), ...chosenServices().map(service => h("span", { className: "service-chip", "data-testid": "service-chip", "data-domain": service.domain },
    avatar(service.name, service.domain, true), h("span", { className: "service-chip-name" }, service.name),
    h("button", { type: "button", className: "chip-remove", "aria-label": t("removeService", { name: service.name }), title: t("removeService", { name: service.name }),
      "data-testid": "service-chip-remove", onclick: () => void detachService(service.domain) }, icon("close", 12)))));
}

async function attachService(domain: string) {
  const id = state.route.name === "chat" ? state.route.id : null;
  if (id === null) {
    if (!state.pendingServices.includes(domain)) state.pendingServices = [...state.pendingServices, domain];
    renderServiceChips();
    updateComposer();
    return;
  }
  await api(`/api/services/${encodeURIComponent(domain)}/attach`, { method: "POST", json: { conversation: id } }).then(() => loadServices(id), failed);
}

async function detachService(domain: string) {
  const id = state.route.name === "chat" ? state.route.id : null;
  if (id === null) {
    state.pendingServices = state.pendingServices.filter(item => item !== domain);
    renderServiceChips();
    updateComposer();
    return;
  }
  await api(`/api/services/${encodeURIComponent(domain)}/attach?conversation=${id}`, { method: "DELETE" }).then(() => loadServices(id), failed);
}

function mentionQuery() {
  const textarea = composerRefs?.textarea;
  if (!textarea || textarea.selectionStart !== textarea.selectionEnd || document.activeElement !== textarea) return null;
  return mentionPattern.exec(textarea.value.slice(0, textarea.selectionStart))?.[1] ?? null;
}

function slashQuery() {
  const textarea = composerRefs?.textarea;
  if (!textarea || document.activeElement !== textarea || editingHere()) return null;
  return /^\/(\S*)$/.exec(textarea.value)?.[1] ?? null;
}

const invocableSkills = () => (cachedSkills() ?? []).filter(skill => !skill.builtIn && skill.enabled);

function slashInvocation(text: string) {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  const skill = invocableSkills().find(row => row.name.toLowerCase() === match[1]!.toLowerCase());
  return skill ? { name: skill.name, argument: (match[2] ?? "").trim() } : null;
}

function updateSlashPicker(picker: HTMLElement, query: string) {
  const needle = query.toLowerCase();
  const matches = invocableSkills().filter(skill => !needle || skill.name.toLowerCase().includes(needle));
  if (!matches.length) { picker.hidden = true; pickerQuery = null; return; }
  if (`/${query}` !== pickerQuery) { pickerIndex = 0; pickerQuery = `/${query}`; }
  pickerIndex = Math.min(pickerIndex, matches.length - 1);
  picker.hidden = false;
  picker.dataset.mode = "skills";
  picker.setAttribute("aria-label", t("skills"));
  const room = picker.parentElement!.getBoundingClientRect().top - (main?.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) - 12;
  picker.style.maxHeight = `${Math.max(44, Math.min(280, room))}px`;
  picker.replaceChildren(...matches.map((skill, index) => h("button", { type: "button", className: "skill-option", role: "option", "aria-selected": String(index === pickerIndex),
    tabindex: "-1", "data-testid": "skill-option", "data-skill": skill.name, onpointerdown: (event: Event) => event.preventDefault(), onclick: () => chooseSkill(skill.name) },
    h("span", { className: "skill-option-name" }, `/${skill.name}`), h("span", { className: "skill-option-description" }, skill.description))));
  picker.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function chooseSkill(name: string) {
  const textarea = composerRefs?.textarea;
  if (!textarea) return;
  composerRefs!.picker.hidden = true;
  pickerQuery = null;
  textarea.value = `/${name}`;
  if (!isBusy()) void send();
}

function updatePicker() {
  const picker = composerRefs?.picker;
  if (!picker) return;
  if (museMode() && state.unavailableChats.has(shownId() ?? PENDING)) { picker.hidden = true; return; }
  if (pickerDismissed !== null && composerRefs!.textarea.value !== pickerDismissed) pickerDismissed = null;
  const slash = slashQuery();
  if (slash !== null && composerRefs!.textarea.value !== pickerDismissed) {
    if (!cachedSkills()) { picker.hidden = true; if (!skillsRequested) { skillsRequested = true; void loadSkills().then(() => updatePicker(), () => { skillsRequested = false; }); } return; }
    updateSlashPicker(picker, slash);
    return;
  }
  const query = mentionQuery();
  if (query === null || composerRefs!.textarea.value === pickerDismissed) { picker.hidden = true; pickerQuery = null; return; }
  picker.dataset.mode = "services";
  picker.setAttribute("aria-label", t("services"));
  pickerDismissed = null;
  if (query !== pickerQuery) { pickerIndex = 0; pickerQuery = query; }
  const taken = new Set(chosenServices().map(service => service.domain)), needle = query.toLocaleLowerCase();
  const matches = serviceCatalog.filter(service => !taken.has(service.domain) && (!needle || `${service.name} ${service.domain}`.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => Number(!!b.saved) - Number(!!a.saved) || a.name.localeCompare(b.name, locale)).slice(0, 40);
  pickerIndex = Math.min(pickerIndex, Math.max(0, matches.length - 1));
  picker.hidden = false;
  const room = picker.parentElement!.getBoundingClientRect().top - (main?.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0) - 12;
  picker.style.maxHeight = `${Math.max(120, Math.min(334, room))}px`;
  picker.replaceChildren(
    h("a", { href: "#/settings/services", className: "service-picker-head", "data-testid": "service-picker-head", onpointerdown: (event: Event) => event.preventDefault() },
      h("span", {}, t("services")), icon("plug", 18)),
    ...(matches.length ? matches.map((service, index) => h("button", { type: "button", className: "service-option", role: "option", "aria-selected": String(index === pickerIndex),
      tabindex: "-1", "data-testid": "service-option", "data-domain": service.domain, onpointerdown: (event: Event) => event.preventDefault(), onclick: () => chooseService(service.domain) },
      avatar(service.name, service.domain, true), h("span", {}, service.name)))
      : [h("div", { className: "service-picker-empty", "data-testid": "service-picker-empty" }, icon("plug", 24), h("span", {}, t("noServicesFound")))]));
  picker.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function pickerKey(event: KeyboardEvent) {
  const picker = composerRefs?.picker;
  if (!picker || picker.hidden) return false;
  const options = [...picker.querySelectorAll<HTMLElement>(".service-option, .skill-option")];
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length) {
    pickerIndex = (pickerIndex + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
    updatePicker();
  } else if ((event.key === "Enter" || event.key === "Tab") && options.length) {
    const option = options[pickerIndex]!;
    if (option.dataset.skill) chooseSkill(option.dataset.skill); else chooseService(option.dataset.domain!);
  }
  else if (event.key === "Escape") { pickerDismissed = composerRefs!.textarea.value; picker.hidden = true; }
  else return false;
  event.preventDefault();
  return true;
}

function startMention() {
  const textarea = composerRefs?.textarea;
  if (!textarea) return;
  textarea.value += !textarea.value || /\s$/.test(textarea.value) ? "@" : " @";
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  textarea.dispatchEvent(new Event("input"));
}

function chooseService(domain: string) {
  const textarea = composerRefs?.textarea;
  if (!textarea) return;
  const caret = textarea.selectionStart, before = textarea.value.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start >= 0) {
    const kept = before.slice(0, start).replace(/ $/, "");
    textarea.value = kept + textarea.value.slice(caret);
    textarea.setSelectionRange(kept.length, kept.length);
    textarea.dispatchEvent(new Event("input"));
  }
  composerRefs!.picker.hidden = true;
  void attachService(domain);
}

async function ensureConversation(text: string, busy = true) {
  if (state.route.name === "chat" && state.route.id !== null) return state.route.id;
  const origin = state.route;
  const isMain = museMode() && state.route.name === "chat" && state.route.main === true;
  const pendingKey = draftKey();
  const chosen = state.pendingServices, temporary = !isMain && !contextRoute() && state.temporaryDraft;
  const model = draftChoice();
  if (state.settings?.modelConnections && !offered(state.settings, model)) throw new Error(t("modelChoiceChanged"));
  const created = await api<{ id: number }>(isMain ? "/api/conversations/main" : "/api/conversations",
    { method: "POST", json: { model: model ?? undefined, ...(temporary ? { temporary } : {}) } });
  if (state.draftModels.get(pendingKey) === model) state.draftModels.delete(pendingKey);
  if (isMain) state.mainChatID = created.id;
  if (temporary) { temporaryID = created.id; temporaries.add(String(created.id)); state.temporaryDraft = false; }
  state.pendingServices = state.pendingServices.filter(domain => !chosen.includes(domain));
  if (state.route === origin && origin.name === "chat" && origin.id === null) {
    state.route = { name: "chat", id: created.id, ...(isMain ? { main: true as const } : {}), ...(origin.space ? { space: origin.space } : {}),
      ...(origin.discussion ? { discussion: origin.discussion } : {}) };
    history.replaceState(null, "", routeHash(state.route));
    servicesRequest += 1;
    attachedFor = created.id;
    attachedServices = serviceCatalog.filter(service => chosen.includes(service.domain));
    const draft = state.drafts.get(pendingKey);
    state.drafts.delete(pendingKey);
    if (pendingKey === "space-new") state.untouchedSpaceStarter = false;
    if (draft) state.drafts.set(String(created.id), draft);
    moveWords(pendingKey, String(created.id));
    if (state.view?.summary.id === PENDING) state.view = { ...state.view, summary: { ...state.view.summary, id: created.id } };
    if (state.optimistic?.id === PENDING) state.optimistic.id = created.id;
    if (anchor?.id === PENDING) anchor.id = created.id;
    if (replyFollow === PENDING) replyFollow = created.id;
  }
  const now = Date.now();
  if (!temporary) state.conversations = [{ id: created.id, title: text.split("\n")[0]!.slice(0, 80), model, createdAt: now, lastActivity: now, unread: false, favorite: false, busy },
    ...state.conversations.filter(item => item.id !== created.id)];
  renderSidebarList();
  renderConversationHeader();
  if (chosen.length) await Promise.all(chosen.map(domain => api(`/api/services/${encodeURIComponent(domain)}/attach`, { method: "POST", json: { conversation: created.id } }).catch(failed)));
  void loadServices(created.id).catch(() => {});
  return created.id;
}

async function isZip(file: File) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer().catch(() => new ArrayBuffer(0)));
  return head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
}

const uploadLimit = 1024 * 1024 * 1024;
function attachmentWorkspace() {
  const device = state.deviceID, profile = state.settings?.profile.id, epoch = state.settings?.contentEpoch;
  return () => state.paired && device === state.deviceID && profile === state.settings?.profile.id && epoch === state.settings?.contentEpoch;
}
function attachmentDestination() {
  const workspace = attachmentWorkspace(), key = shownKey(), editor = composerRefs?.textarea;
  return () => workspace() && key !== null && shownKey() === key && !!editor?.isConnected && editor === composerRefs?.textarea
    && !editingHere() && !state.unavailableChats.has(shownId() ?? PENDING);
}
/** A file to attach: from a file input (sent by the page) or from the iPhone app's own pickers (sent from disk by the app). */
type Upload = { name: string; size: number; send(target: string, progress: (fraction: number) => void): Promise<Entry>; drop?(): void };
function uploadChip(file: { name: string }) {
  return h("span", { className: "chip upload-chip", "data-testid": "upload-chip", role: "progressbar", "aria-label": t("uploadingFile", { name: file.name }),
    "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, icon("file", 14), h("span", {}, file.name), h("span", { className: "upload-percent" }, "0%"));
}
function uploadProgress(file: object, fraction: number) {
  const chip = state.uploads.get(file), percent = Math.min(100, Math.floor(fraction * 100));
  if (!chip) return;
  chip.setAttribute("aria-valuenow", String(percent));
  chip.style.setProperty("--upload-progress", `${percent}%`);
  chip.querySelector(".upload-percent")!.textContent = `${percent}%`;
}

async function attach(files: File[]) {
  if (!files.length) return;
  if (museMode() && state.unavailableChats.has(shownId() ?? PENDING)) return;
  const single = files.length === 1 ? files[0]! : undefined;
  if (single && /\.(conversation|chat|service)$/i.test(single.name) && await isZip(single)) {
    if (/\.service$/i.test(single.name)) void importServiceFile(single); else void importPackage(single);
    return;
  }
  const shell = appShell();
  if (keepingFiles()) {
    await keepForQueue(files.map(file => ({ name: file.name, size: file.size, keep: async () => `kept:${await keepFile(file, continuity())}/${encodeURIComponent(file.name)}` })));
    return;
  }
  await attachUploads(files.map(file => ({ name: file.name, size: file.size,
    send: (target, progress) => shell ? uploadFile<Entry>(target, file, progress) : api<Entry>(target, { method: "POST", body: file }) })), shell);
}

/** The iPhone app's picker is open (the "+" sheet has already closed). */
let nativePicking = 0;
/** Round 5 (decision 0056): in the iPhone app (build 9) the "+" sheet's choices open the system's own pickers, with no second menu, and the app uploads the
 * files from disk with the same progress. `picked` runs as the picker closes (the message box gets its focus back). */
async function attachNative(kind: "camera" | "photos" | "videos" | "files", picked: () => void) {
  const native = nativeShell();
  if (!native?.pick || !native.upload || museMode() && state.unavailableChats.has(shownId() ?? PENDING)) return;
  const current = attachmentDestination();
  let files: NativeFile[] | null;
  nativePicking++;
  updateComposer();
  try { files = await native.pick(kind); }
  catch (error) { toast(t("attachmentPickFailed"), "error", error instanceof Error ? error.message : String(error)); return; }
  finally { nativePicking--; updateComposer(); picked(); }
  // No picker on this device (no camera): null, or undefined from an app that replies nothing.
  if (files == null) { toast(t("cameraUnavailable")); return; }
  if (!files.length) return;
  if (!current()) {
    for (const file of files) void native.discard?.(file.id);
    toast(t("attachmentChanged"), "error");
    return;
  }
  await attachPicked(native, files);
}

async function attachPicked(native: NativeShell, files: NativeFile[]) {
  if (keepingFiles() && native.keep) {
    await keepForQueue(files.map(file => ({ name: file.name, size: file.size, keep: async () => {
      const kept = await native.keep!(file.id);
      if (kept !== true) throw new Error(typeof kept === "string" ? kept : "failed");
      return `native:${file.id}/${encodeURIComponent(file.name)}`;
    }, drop: () => { void native.discard?.(file.id); } })));
    return;
  }
  await attachUploads(files.map(file => ({ name: file.name, size: file.size, send: (target, progress) => nativeUpload<Entry>(file.id, target, progress),
    drop: () => { void native.discard?.(file.id); } })), true);
}

async function attachUploads(files: Upload[], shell: boolean) {
  if (shell && files.some(file => file.size > uploadLimit)) {
    failed(new APIError(413, "Files are limited to 1 GiB"));
    for (const file of files) if (file.size > uploadLimit) file.drop?.();
    files = files.filter(file => file.size <= uploadLimit);
  }
  if (!files.length) return;
  if (shell) for (const file of files) state.uploads.set(file, uploadChip(file));
  state.uploading += files.length;
  updateComposer();
  const muse = museMode(), workspace = attachmentWorkspace();
  const sent = new Set<Upload>();
  try {
    const id = await ensureConversation(files[0]?.name ?? "", false);
    for (const file of files) {
      try {
        if (muse && !workspace()) break;
        const target = `/api/conversations/${id}/attachments?name=${encodeURIComponent(file.name)}`;
        sent.add(file);
        const stored = await file.send(target, fraction => uploadProgress(file, fraction));
        if (muse && !workspace()) break;
        const attachment = { path: stored.path, name: stored.name };
        if (!muse || shownId() === id) {
          state.attachments.push(attachment);
          if (muse) state.attachmentDrafts.set(String(id), state.attachments);
        } else state.attachmentDrafts.set(String(id), [...state.attachmentDrafts.get(String(id)) ?? [], attachment]);
        updateComposer();
      } catch (error) { failed(error); }
      finally { if (state.uploads.delete(file)) updateComposer(); }
    }
  } catch (error) { failed(error); }
  finally {
    // What never went (the chat couldn't be made, say) leaves nothing behind in the iPhone app.
    for (const file of files) { state.uploads.delete(file); if (!sent.has(file)) file.drop?.(); }
    state.uploading -= files.length;
    updateComposer();
  }
}

function placeholder(text: string, id = PENDING): View {
  const now = Date.now();
  return { summary: { id, title: text.split("\n")[0]!.slice(0, 80), model: state.settings?.modelConnections && id !== PENDING ? chatModel().current : draftChoice(), createdAt: now, lastActivity: now, unread: false, favorite: false, busy: true,
    temporary: id === PENDING && state.temporaryDraft },
    blocks: [], busy: true, follow: [], error: null };
}

function moveComposerDown() {
  if (!main?.classList.contains("empty")) return false;
  const moving = [...main.querySelectorAll<HTMLElement>(".service-chips, .composer")];
  const first = moving.map(element => element.getBoundingClientRect().top);
  main.classList.remove("empty");
  moving.forEach((element, index) => {
    const offset = first[index]! - element.getBoundingClientRect().top;
    if (!reducedMotion.matches && offset) element.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.8,.2,1)" });
  });
  return true;
}

async function send(direct?: { skill: string; title: string }, after = false) {
  if (!composerRefs || state.sending || state.uploading || nativePicking || keepingNow) return;
  if (readOnly()) { sayReadOnly(); return; }
  if (museMode() && state.unavailableChats.has(shownId() ?? PENDING)) return;
  if (changingModels.has(shownId() ?? PENDING)) return;
  if (!isBusy() && missingChatModel()) { toast(t("modelUnavailableBody"), "error"); return; }
  const origin = state.route;
  const text = direct ? "" : composerRefs.textarea.value.trim();
  const attachments = direct ? [] : state.attachments;
  const files = attachments.map(file => file.path);
  if (!text && !files.length && !direct) return;
  composerRefs.inputWarning?.replaceChildren();
  if (museMode() && files.length > 10) { toast(t("attachmentCountLimit"), "error"); return; }
  // Decision 0081: files kept while the Host was away, and it's back: they're uploaded first, then this goes on as any message (a reply too).
  if (!direct && !editingHere() && !hostAway() && !offlineStart() && origin.name === "chat" && origin.id !== null && attachments.some(file => keptPath.test(file.path))) {
    if (await uploadKeptAttachments(origin.id) && state.route === origin) await send(direct);
    return;
  }
  const reply = museMode() && !direct ? state.replyDrafts.get(draftKey()) : undefined;
  if (reply && !editingHere()) { await sendMessageReply(text, reply); return; }
  // Decision 0098: the chat is working, so the message waits in line, kept by the Host, and goes when the chat is free.
  if (!direct && queueable()) { await sendWaiting(text, attachments, !after && canSteer()); return; }
  clearSearchAnchor();
  const retryKey = draftKey(), submission = JSON.stringify([text, files, direct?.skill ?? null]);
  if (state.unconfirmedSends.get(retryKey) === submission) {
    if (await ask({ title: t("sendAgainTitle"), message: t("sendAgainBody"), confirm: t("sendAgainConfirm") }) !== "confirm") return;
    if (state.sending) return;
    if (state.route !== origin) { toast(t("sendAgainChanged"), "info"); return; }
  }
  const editing = direct ? null : editingHere();
  // Decision 0085: while the computer can't be reached and the switch is on, a text message goes to the chat on this iPhone (the app opens it with the
  // message); one with files waits in the queue below.
  if (!editing && !direct && text && !attachments.length && !slashInvocation(text) && !continuity() && awayActive() && !awaySpace()) {
    state.sending = true;
    updateComposer();
    reportAwayNow();
    const sent = await awaySend(text);
    state.sending = false;
    if (sent === "sent" && composerRefs) {
      if (composerRefs.textarea.value.trim() === text) composerRefs.textarea.value = "";
      state.drafts.delete(retryKey);
      resizeComposer();
      haptic("light");
    } else if (sent === "failed") toast(t("awayFailed"), "error");
    // The app has the chat now (its banner opens it), or the message stays here: either way, what the banner says is read again.
    reportAwayNow(true);
    updateComposer();
    return;
  }
  // C7: once the Host is back, a new message still goes after the ones waiting for this chat (they may not have gone yet).
  const queueBehind = !editing && !direct && !slashInvocation(text) && appShell() && state.route.name === "chat" && state.route.id !== null
    && liveQueue().some(item => item.chat === (state.route as { id: number }).id && item.state !== "failed");
  // Decision 0081: one written in an offline start goes through the queue too.
  if (!editing && (hostAway() || offlineStart() || queueBehind || attachments.some(file => keptPath.test(file.path)))) {
    await queueMessage(text, attachments, retryKey, !!direct || !!slashInvocation(text));
    return;
  }
  if (editing) {
    if (!text) return;
    let checked: InputReview | undefined;
    if (state.settings?.features?.nativeReruns) {
      try {
        const review = await reviewRerun(editing.conversation, editing.entry, true);
        if (!review) return;
        checked = review.checked;
      } catch (error) { failed(error); return; }
      if (state.sending || state.route !== origin || editingHere() !== editing || isBusy() || composerRefs?.textarea.value.trim() !== text) {
        toast(t("sendAgainChanged"), "error"); return;
      }
    }
    state.sending = true;
    state.editing = null;
    composerRefs.textarea.value = "";
    state.drafts.delete(draftKey());
    resizeComposer();
    renderServiceChips();
    updateComposer();
    try { await rerunFrom(editing.conversation, editing.entry, text, checked); }
    catch (error) {
      rerunFailed(error, checked);
      if (composerRefs && editingHere() === null && state.route.name === "chat" && state.route.id === editing.conversation) {
        state.editing = editing;
        composerRefs.textarea.value = text;
        resizeComposer();
        renderServiceChips();
      }
    } finally { state.sending = false; updateComposer(); }
    return;
  }
  state.sending = true;
  haptic("light");
  const route = state.route.name === "chat" ? state.route.id : null;
  if (route !== null && state.view?.summary.id !== route && !main?.classList.contains("empty")) await loadView().catch(() => {});
  if (!composerRefs || shownId() !== (route ?? PENDING)) { state.sending = false; updateComposer(); return; }
  let target = route;
  state.attachments = [];
  state.attachmentDrafts.delete(retryKey);
  const motion = composerMotion();
  composerRefs.textarea.value = "";
  resizeComposer();
  state.drafts.delete(draftKey());
  if (!wide.matches) composerRefs.textarea.blur();
  const shown = route ?? PENDING;
  const current = state.view?.summary.id === shown ? state.view : null;
  const users = current ? userCount(current) : 0;
  const invocation = direct ? { name: direct.skill, argument: "" } : slashInvocation(text);
  state.view = current ? { ...current, busy: true, follow: [], error: null } : placeholder(direct?.title ?? (invocation ? text : text || files[0] || ""), shown);
  state.optimistic = { id: shown, text, files, users, afterEntry: current ? newestUserEntry(current) : undefined, ...(invocation ? { skill: invocation } : {}) };
  // Decision 0061 (L1, L3–L5): the app shell keeps no blank space for the answer; it goes to the newest message and follows the reply instead.
  if (appShell()) { replyFollow = shown; replyAccepted = Number.POSITIVE_INFINITY; } else anchor = { id: shown, users: users + 1 };
  pendingScroll = true;
  if (moveComposerDown()) transcriptRoot?.replaceChildren();
  renderConversation();
  updateComposer();
  motion?.();
  try {
    target = await ensureConversation(direct?.title ?? text);
    if (direct && route === null) await api(`/api/conversations/${target}`, { method: "PATCH", json: { title: direct.title } });
    await api(`/api/conversations/${target}/messages`, { method: "POST", json: invocation ? { skill: invocation.name, text: invocation.argument, attachments: files } : { text, attachments: files } });
    replyAccepted = viewRequests;
    state.unconfirmedSends.delete(retryKey);
    state.unconfirmedSends.delete(String(target));
    scheduleView(120);
    scheduleList();
  } catch (error) {
    if (!(error instanceof APIError) || error.status === 408 || error.status >= 500) state.unconfirmedSends.set(target === null ? retryKey : String(target), submission);
    failed(error);
    if (direct && route === null && target !== null && error instanceof APIError && error.status >= 400 && error.status < 500) {
      const created = target;
      state.optimistic = null;
      anchor = replyFollow = null;
      if (state.view?.summary.id === created) state.view = null;
      viewCache.delete(created);
      state.conversations = state.conversations.filter(item => item.id !== created);
      renderSidebarList();
      void api(`/api/conversations/${created}`, { method: "DELETE" }).catch(() => {}).finally(scheduleList);
      if (shownId() === created) {
        go("#/", true);
        if (memoryVisits.has(origin)) memoryVisits.add(state.route);
      }
      return;
    }
    const key = target === null ? retryKey : String(target);
    if (text && !state.drafts.get(key)) state.drafts.set(key, text);
    state.optimistic = null;
    anchor = replyFollow = null;
    if (shownId() === (target ?? PENDING)) {
      state.attachments = attachments;
      if (composerRefs && !composerRefs.textarea.value) { composerRefs.textarea.value = text; resizeComposer(); }
      if (state.view?.summary.id === PENDING) { state.view = null; renderMain(); }
      else if (state.view?.summary.id === target) { state.view = { ...state.view, busy: false }; renderConversation(); }
    }
  } finally { state.sending = false; updateComposer(); }
}

async function stop() {
  if (state.route.name !== "chat" || state.route.id === null) return;
  await api(`/api/conversations/${state.route.id}/stop`, { method: "POST" }).catch(failed);
  scheduleView();
}

function contentEnd(scroller: HTMLElement) { return Math.max(0, scroller.scrollHeight - (spacer?.offsetHeight ?? 0) - scroller.clientHeight); }
/** Decision 0061 (L5): while a reply arrives, the list follows it only until the question sent reaches the top (below the header), so the reply reads from its start. */
function followEnd(scroller: HTMLElement) {
  const end = contentEnd(scroller);
  if (openingCard?.isConnected && transcriptRoot?.contains(openingCard)) {
    const top = openingCard.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    return Math.min(end, Math.max(0, top - presenceCover(scroller) - 8));
  }
  if (!appShell() || replyFollow === null || replyFollow !== shownId()) return end;
  const question = lastUserBubble();
  if (!question) return end;
  const top = question.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - presenceCover(scroller) - 12;
  // Gone past it (↓, or a scroll down): from now on the list follows the end.
  if (scroller.scrollTop > top + 2) { replyFollow = null; return end; }
  // Stopping at the question: the list is no longer heading for the end, nor held there for the keyboard.
  if (top < end) { headingToEnd = keyboardPin = false; clearTimeout(headingTimer); clearTimeout(keyboardPinTimer); }
  return Math.max(0, Math.min(end, top));
}
/** Decision 0056: a list showing its newest message keeps showing it when the keyboard, the floating message box or the window changes its size. */
function keepEnd() {
  const scroller = transcriptRoot?.parentElement;
  if (scroller && !searchAnchor && !(anchor && anchor.id === state.view?.summary.id) && !movedUp(scroller)) place(scroller, followEnd(scroller));
}
/** Decision 0061 (L6): a move up whose own scroll event hasn't come yet (it comes with the next frame) is still the person's, so a redraw in between doesn't put
 * the list back. A list made shorter under it ends at the newest message, so doesn't count. */
function movedUp(scroller: HTMLElement) {
  if (!appShell() || leftEnd || !personScrolls() || sizeOf(scroller) !== placedSize || scroller.scrollTop >= placedTop - 0.5 || contentEnd(scroller) - scroller.scrollTop <= 2) return false;
  leaveEnd();
  return true;
}
let chatLayout: ResizeObserver | undefined;
let chatChrome: MutationObserver | undefined, openingCard: HTMLElement | undefined;
function readingPosition(scroller: HTMLElement, transcript: HTMLElement) {
  const top = scroller.getBoundingClientRect().top, line = top + presenceCover(scroller);
  const rows = transcript.children;
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid]!.getBoundingClientRect().bottom <= line) low = mid + 1;
    else high = mid;
  }
  const row = rows.item(low);
  return row && { row, offset: row.getBoundingClientRect().top - top };
}
/** App shell: the floating message box's height is the space the newest message settles above, and a list at its newest message stays there as sizes change. */
function watchChatLayout(element: HTMLElement) {
  chatLayout?.disconnect(); chatLayout = undefined;
  chatChrome?.disconnect(); chatChrome = undefined; openingCard = undefined;
  const wrap = element.querySelector<HTMLElement>(":scope > .composer-wrap"), transcript = transcriptRoot, scroller = transcript?.parentElement;
  if (!appShell() || !wrap || !transcript || !scroller) return;
  const positionFeedback = () => {
    if (richPagesOn() && document.querySelector("body > .toasts:not(:empty)")) placeToasts();
  };
  wrap.addEventListener("animationend", event => { if (event.target === wrap) positionFeedback(); });
  let width = scroller.clientWidth, reading: ReturnType<typeof readingPosition> = null;
  scroller.addEventListener("onscrollend" in scroller ? "scrollend" : "scroll", () => {
    if (scroller.clientWidth !== width) return;
    reading = atEnd || headingToEnd || keyboardPin ? null : readingPosition(scroller, transcript);
  }, { passive: true });
  const measure = () => {
    if (!element.isConnected || scroller !== transcriptRoot?.parentElement) return;
    const cover = `${Math.round(wrap.offsetHeight)}px`;
    if (element.style.getPropertyValue("--app-cover-bottom") !== cover) element.style.setProperty("--app-cover-bottom", cover);
    positionFeedback();
    if (safeSpace()) {
      // Decision 0305: what floats at the top covers the messages and moves none of them. The room above the first message grows with it, so that it can be scrolled clear.
      const room = () => parseFloat(getComputedStyle(transcript).paddingTop) || 0, before = room(), top = scroller.scrollTop;
      element.style.setProperty("--app-visible-top", `${Math.ceil(presenceCover(scroller))}px`);
      const more = room() - before;
      if (more && !atEnd && !openingCard) place(scroller, Math.max(0, top + more));
    }
    layoutSpacer();
    if (width !== scroller.clientWidth) {
      width = scroller.clientWidth;
      if (reading?.row.parentElement === transcript && !touchingList && !headingToEnd && !keyboardPin && !answerPin && !searchAnchor) {
        const shift = reading.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - reading.offset;
        if (Math.abs(shift) > 1) {
          leaveEnd();
          place(scroller, scroller.scrollTop + shift);
        }
      }
    }
    if (atEnd || keyboardPin || (openingCard?.isConnected && !leftEnd)) keepEnd();
    updateJump();
  };
  chatLayout = new ResizeObserver(measure);
  if (safeSpace()) {
    const presence = shellHeader?.element.querySelector(".app-presence");
    if (presence) chatLayout.observe(presence);
    // The strips come and go beside the messages; one that's hidden has no size.
    const strips = () => { for (const strip of element.querySelectorAll(":scope > .run-card, :scope > .browser-panel")) chatLayout?.observe(strip, { box: "border-box" }); };
    chatChrome = new MutationObserver(strips);
    chatChrome.observe(element, { childList: true });
    strips();
  }
  // Decision 0061: the box's border box, so a change of its padding (the safe area, the keyboard) moves the newest message too.
  chatLayout.observe(wrap, { box: "border-box" }); chatLayout.observe(scroller);
}
/** App shell: Jump to bottom and similar buttons leave the keyboard up while the message box has focus. */
/** On a phone, a tap beside the message box while it has the cursor would only take that away, and the keyboard with it: what was tapped gets no click. */
const keepsCursor = () => uiPolish() && fingerOnly.matches ? { onpointerdown: keepComposerFocus, onmousedown: keepComposerFocus } : {};
const keepComposerFocus = (event: Event) => { if (appShell() && composerRefs && document.activeElement === composerRefs.textarea) event.preventDefault(); };

function leaveEnd() { leftEnd = true; atEnd = false; headingToEnd = keyboardPin = false; clearTimeout(headingTimer); clearTimeout(keyboardPinTimer); }
const sizeOf = (scroller: HTMLElement) => `${scroller.clientWidth}x${scroller.clientHeight}`;
function settleAt(scroller: HTMLElement) { placedTop = scroller.scrollTop; placedSize = sizeOf(scroller); if (contentEnd(scroller) - placedTop <= 2) noteEnd(placedTop); }
function place(scroller: HTMLElement, top: number) { scroller.scrollTop = top; settleAt(scroller); if (answerPin || pendingIn !== undefined && pendingIn === state.view?.summary.id && fingerOnly.matches) resyncSoon(); }
/** WebKit on the iPhone can keep showing an older position after OpenOx placed the list: the page reads the new one, so placing it there again does nothing.
 * While the list is pinned after a card, or a card waits at its end, once placing stops for a moment it moves a point up and back, so the screen shows where the page has it. */
function resyncSoon() {
  clearTimeout(resyncTimer);
  resyncTimer = setTimeout(() => {
    const scroller = transcriptRoot?.parentElement;
    if (!scroller?.isConnected || touchingList || leftEnd) return;
    const top = scroller.scrollTop, away = contentEnd(scroller) - top;
    if (away <= 2) resyncTries = 0;
    // No finger moved a list that a waiting card is at the end of: WebKit put it back (the page's new size reaches it after the move), so the card goes on showing in full.
    else if (pendingIn !== undefined && pendingIn === state.view?.summary.id && fingerOnly.matches && !personScrolls() && resyncTries++ < 4) { place(scroller, followEnd(scroller)); return; }
    if (!(answerPin || atEnd) || top < 1 || away > 2) return;
    scroller.scrollTop = top - 1;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!scroller.isConnected || touchingList || leftEnd) return;
      scroller.scrollTop = followEnd(scroller); settleAt(scroller); updateJump();
    }));
  }, 200);
}
document.addEventListener("touchstart", event => {
  if (event.touches.length === 1) touchingList = false;
  if (!appShell() || !transcriptRoot?.parentElement?.contains(event.target as Node)) return;
  // A touch on the list hands it to the person, even one on a waiting card (a drag that starts there is theirs).
  unpinAnswer();
  touchingList = true; touchMoved = false;
  // The finger may lift over something a redraw has replaced (the touch keeps its first target), so the touched node hears the lift too.
  event.target?.addEventListener("touchend", liftFromList, { once: true, passive: true });
  event.target?.addEventListener("touchcancel", liftFromList, { once: true, passive: true });
  updateJump();
}, { capture: true, passive: true });
function liftFromList(event: Event) {
  if (!touchingList || (event as TouchEvent).touches.length) return;
  touchingList = false;
  if (touchMoved) swipedAt = performance.now();
  updateJump();
}
document.addEventListener("touchmove", () => { if (touchingList) touchMoved = true; }, { capture: true, passive: true });
document.addEventListener("touchend", liftFromList, { capture: true, passive: true });
document.addEventListener("touchcancel", liftFromList, { capture: true, passive: true });
function updateJump() {
  const scroller = transcriptRoot?.parentElement;
  if (!scroller || !jump) return;
  // Pinned after a card was answered: a report of a position the list just had at its newest message is WebKit's, so the list goes back to the newest; any
  // other move is the person's (VoiceOver, a wheel, keys, the page showing a field), and the list is theirs.
  if (answerPin && !touchingList && contentEnd(scroller) - scroller.scrollTop > 2 && !searchAnchor && !(anchor && anchor.id === state.view?.summary.id)) {
    if (wasAtEnd(scroller.scrollTop)) place(scroller, followEnd(scroller)); else unpinAnswer();
  }
  const away = contentEnd(scroller) - scroller.scrollTop;
  // At the newest message the list follows it again. Elsewhere, a move up from the furthest down it has come (a list made shorter under it ends at the newest
  // message, so doesn't count) is the person's: the list is theirs.
  if (away <= 2) leftEnd = false;
  else if (!leftEnd && personScrolls() && sizeOf(scroller) === placedSize && scroller.scrollTop < placedTop - 0.5) leaveEnd();
  if (leftEnd || away <= 2) settleAt(scroller); else placedTop = Math.max(placedTop, scroller.scrollTop);
  // Decision 0061 (L5, L6, L9, K1): in the app shell "at the newest" allows about two lines, so a row added under the last reply (its actions) or a smooth move to the
  // newest that a reply overtakes doesn't lose it; a move to the newest after a send counts as there until the person touches the list. Once the person has moved
  // the list up, only its very end counts, and never while a finger is on it.
  atEnd = appShell() ? !touchingList && (away <= 2 || answerPin || (!leftEnd && (away <= 48 || headingToEnd))) : away <= 2;
  // While the list follows the newest message, or a finger is on it, the chat rules move it, so the browser's scroll anchoring is off: it would follow a growing
  // reply under a resting finger and move the list as a rotation reflows it. Once the person has the list, anchoring keeps their place through a reflow.
  scroller.toggleAttribute("data-at-end", appShell() && (touchingList || (!leftEnd && away <= 48)));
  jump.classList.toggle("visible", contentEnd(scroller) - scroller.scrollTop > 160);
  const view = state.view;
  if (proactiveMode() && view?.proactive?.status === "ready" && transcriptRoot && visibleChat(view.summary.id)
    && view.proactive.notices.some(notice => !notice.readAt && !notice.cancelledAt && visibleProactiveNotice(view, notice.id, transcriptRoot!))) scheduleView(120);
}

document.addEventListener("content-change", () => {
  const scroller = transcriptRoot?.parentElement;
  if (!scroller?.isConnected) return;
  if (atEnd && !searchAnchor && !(anchor && anchor.id === state.view?.summary.id) && !movedUp(scroller)) place(scroller, followEnd(scroller));
  layoutSpacer();
  updateJump();
});
/** Decision 0060: a new card shows in full above the floating message box, which covers the bottom of the list (scrollIntoView doesn't know it). */
function showAboveBox(element: HTMLElement) {
  const scroller = transcriptRoot?.parentElement;
  if (!scroller || !transcriptRoot) return;
  const cover = parseFloat(getComputedStyle(transcriptRoot).paddingBottom) || 0;
  const area = scroller.getBoundingClientRect(), box = element.getBoundingClientRect();
  const hidden = box.bottom - (area.bottom - cover), room = box.top - (area.top + presenceCover(scroller));
  if (hidden > 0) scroller.scrollBy({ top: Math.min(hidden, Math.max(0, room)), behavior: reducedMotion.matches ? "auto" : "smooth" });
  else if (room < 0) element.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
}

/** Decision 0061: a send's smooth move to the newest message, until it ends or the person touches the list. */
let headingToEnd = false, headingTimer: ReturnType<typeof setTimeout> | undefined;
/** Decision 0061 (K1, L9): a list at its newest message as the keyboard starts to rise or fall stays there through the whole animation (the iPhone resizes the
 * view in steps, and can pan the page in between), until the keyboard settles or the person touches the list. */
let keyboardPin = false, keyboardPinTimer: ReturnType<typeof setTimeout> | undefined;
function pinForKeyboard() {
  if (!appShell() || !matchMedia("(hover: none)").matches) return;
  // Where the list is now (a scroll's own event may not have come yet); a list that isn't at its newest message isn't held, whatever came before.
  updateJump();
  keyboardPin = atEnd;
  if (!keyboardPin) return;
  clearTimeout(keyboardPinTimer);
  keyboardPinTimer = setTimeout(() => { keyboardPin = false; }, 1_200);
  transcriptRoot?.parentElement?.addEventListener("pointerdown", () => { keyboardPin = false; }, { once: true });
}
function scrollToEnd(smooth = false) {
  if (searchAnchor?.id === shownId()) return;
  const scroller = transcriptRoot?.parentElement;
  if (!scroller) return;
  // The person asked for the newest message (↓, a send) or a chat is opening: the list follows it again, from where it is now.
  leftEnd = false; settleAt(scroller);
  if (smooth && appShell()) {
    headingToEnd = atEnd = true;
    clearTimeout(headingTimer);
    headingTimer = setTimeout(() => { headingToEnd = false; updateJump(); }, 900);
    scroller.addEventListener("pointerdown", () => { headingToEnd = false; }, { once: true });
  }
  requestAnimationFrame(() => {
    if (searchAnchor?.id === shownId()) return;
    scroller.scrollTo({ top: openingCard ? followEnd(scroller) : contentEnd(scroller), behavior: smooth && !reducedMotion.matches ? "smooth" : "auto" });
    // Where it is now (where a smooth move starts): a move up from there is the person's.
    settleAt(scroller);
    updateJump();
  });
}

function lastUserBubble() {
  const bubbles = transcriptRoot?.querySelectorAll<HTMLElement>('[data-testid="user-message"], [data-testid="skill-message"]');
  return bubbles?.[bubbles.length - 1];
}

/** How far the agent's avatar (agent presence) covers the top of the transcript, so a pinned question settles below it. */
function presenceCover(scroller: HTMLElement) {
  // App shell: the glass header's avatar and name pill cover the chat wherever they overlap it (not the Space side chat beside it on wide screens).
  if (appShell()) {
    const shown = shellHeader?.element.querySelector<HTMLElement>(".app-presence")?.getBoundingClientRect(), area = scroller.getBoundingClientRect();
    let bottom = shown && shown.height && shown.right > area.left && shown.left < area.right ? Math.max(0, shown.bottom + 8 - area.top) : 0;
    if (safeSpace()) {
      for (const overlay of document.querySelectorAll(".run-card:not([hidden]), .browser-panel[data-pill]:not([hidden])")) {
        const box = overlay.getBoundingClientRect();
        if (box.height && box.right > area.left && box.left < area.right) bottom = Math.max(bottom, box.bottom + 8 - area.top);
      }
    }
    return bottom;
  }
  const presence = scroller.closest(".chat-stage")?.querySelector<HTMLElement>(":scope > .agent-presence");
  if (!presence || getComputedStyle(presence).display === "none") return 0;
  return Math.max(0, presence.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top);
}

function layoutSpacer() {
  const scroller = transcriptRoot?.parentElement;
  if (!scroller || !spacer) return;
  const target = anchor && anchor.id === state.view?.summary.id && !main?.classList.contains("empty") ? lastUserBubble() : undefined;
  // App shell: the floating message box covers the bottom of the list, and the transcript's padding already makes room for it.
  const cover = appShell() && transcriptRoot ? parseFloat(getComputedStyle(transcriptRoot).paddingBottom) || 0 : 0;
  const height = target ? Math.max(0, scroller.clientHeight - 16 - presenceCover(scroller) - cover - (spacer.offsetTop - target.offsetTop)) : 0;
  if (spacer.offsetHeight !== Math.round(height)) spacer.style.height = `${Math.round(height)}px`;
}

function anchorScroll() {
  const scroller = transcriptRoot?.parentElement, target = lastUserBubble();
  if (!scroller || !target) return;
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 16 - presenceCover(scroller);
  scroller.scrollTo({ top: Math.max(0, top), behavior: reducedMotion.matches ? "auto" : "smooth" });
}

function reconcile(parent: HTMLElement, elements: HTMLElement[]) {
  const kept = new Set<Element>(elements);
  for (const child of [...parent.children]) if (!kept.has(child)) child.remove();
  elements.forEach((element, index) => { if (parent.children[index] !== element) parent.insertBefore(element, parent.children[index] ?? null); });
}

function cachedBlock(block: Block, signature: string, build: (previous?: HTMLElement) => HTMLElement) {
  const cached = blockCache.get(block.id);
  if (cached && cached.signature === signature) return cached.element;
  const element = build(cached?.element);
  element.dataset.block = block.id;
  blockCache.set(block.id, { signature: keptHeld.delete(block.id) ? "" : signature, element });
  return element;
}

let schedulesRequested = false;
/** The tasks there are, read once a chat needs them. */
function listedSchedules() {
  const list = cachedSchedules();
  if (!list && !schedulesRequested) {
    schedulesRequested = true;
    void loadSchedules().then(() => renderConversation(), () => {});
  }
  return list;
}
/** Decision 0296: the chat shows a card for each task the person asked for, which carries their words. One from an earlier version shows while it is still in their list: what the agent had set up for itself isn't. */
function createdSchedules(block: Block) {
  return ((block.kind.trace as Trace | undefined)?.entries ?? []).flatMap(entry => {
    const name = entry.invocation?.name, direct = name === "ox_schedule_create";
    if (!direct && name !== "ox.schedule.create") return [];
    const value = scheduleCreated(entry.invocation!.outcome.succeeded?._0);
    if (!value || typeof value.id !== "string") return [];
    if (typeof value.request !== "string") {
      if (direct && value.followThrough !== true && !Array.isArray(value.taskOperations)) return [];
      const list = listedSchedules();
      if (list ? !list.some(row => row.id === value.id) : value.followThrough === true) return [];
    }
    return [{ id: value.id, ...(typeof value.name === "string" ? { name: value.name } : {}) }];
  });
}
function scheduleCreated(output: unknown): { id?: unknown; name?: unknown; request?: unknown; followThrough?: unknown; taskOperations?: unknown } | null {
  let value = output;
  if (typeof output === "string") try { value = JSON.parse(output); } catch { return null; }
  return value && typeof value === "object" ? value : null;
}

function scheduleRow(key: string, created: { id: string; name?: string }) {
  const list = listedSchedules(), schedule = list ? list.find(row => row.id === created.id) ?? null : undefined;
  const signature = JSON.stringify([created, runsOn()?.text ?? null, schedule === undefined ? "loading" : schedule && [schedule.name, schedule.state, schedule.phase, schedule.endedAt, schedule.deadline, schedule.lastOutcome, schedule.recurrence, schedule.summary, schedule.authorization?.revokedAt,
    ...schedule.followThrough ? [schedule.followThrough.blocked, schedule.followThrough.unseen?.why ?? null, schedule.followThrough.asked ?? null] : []]]);
  const cached = blockCache.get(key);
  if (cached && cached.signature === signature) return cached.element;
  const element = scheduleCard(created, schedule, cached?.element as HTMLButtonElement | undefined);
  blockCache.set(key, { signature, element });
  return element;
}

function refreshSchedules() {
  schedulesRequested = false;
  if (cachedSchedules()) void loadSchedules().then(() => { if (state.route.name === "chat") renderConversation(); }, () => {});
}

let skillsRequested = false;
function createdSkills(block: Block) {
  return [...new Set(((block.kind.trace as Trace | undefined)?.entries ?? []).flatMap(entry => {
    const result = entry.invocation?.outcome.succeeded?._0;
    return result && typeof result === "object" && typeof (result as { skill?: unknown }).skill === "string" ? [(result as { skill: string }).skill] : [];
  }))];
}

function skillRow(key: string, name: string) {
  const list = cachedSkills();
  if (!list && !skillsRequested) {
    skillsRequested = true;
    void loadSkills().then(() => renderConversation(), () => {});
  }
  const skill = list ? list.find(row => row.name === name) ?? null : undefined;
  const signature = JSON.stringify([name, skill === undefined ? "loading" : skill && [skill.description, skill.source]]);
  const cached = blockCache.get(key);
  if (cached && cached.signature === signature) return cached.element;
  const element = skillCard(name, skill, cached?.element as HTMLButtonElement | undefined);
  blockCache.set(key, { signature, element });
  return element;
}

function refreshSkills() {
  skillsRequested = false;
  if (cachedSkills()) void loadSkills().then(() => { if (state.route.name === "chat") renderConversation(); updateComposer(); }, () => {});
}

function actionButton(name: IconName, label: string, testID: string, run: () => void, disabled = false) {
  return h("button", { type: "button", className: "icon-button action", "aria-label": label, title: label, "data-testid": testID, disabled, onclick: run }, icon(name, 18));
}

const messageReaders = new Map<string, HTMLButtonElement>();
async function copyMuseMessage(text: string) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error(t("mrCopyUnavailable"));
    await navigator.clipboard.writeText(text); toast(t("mrCopied"));
  } catch (error) { failed(error); }
}
async function shareMuseMessage(text: string, cancelled?: () => void) {
  try { await navigator.share({ text: text.trim() || t("noReplyText") }); }
  catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      toast(t("mrShareCancelled"));
      cancelled?.();
    } else failed(error);
  }
}
function legacyMessageItems(target: MessageTarget, shareCancelled?: () => void): MenuItem[] {
  const view = state.view;
  if (!view || view.summary.id !== target.ref.conversationId) return [];
  const at = view.blocks.findIndex(block => block.kind.source === target.ref.source || (block.kind.items as Item[] | undefined)?.some(item => item.source === target.ref.source));
  if (at < 0) return [];
  let first = at;
  while (first > 0 && !startsRequest(view.blocks[first]!)) first--;
  let last = at + 1;
  while (last < view.blocks.length && !startsRequest(view.blocks[last]!)) last++;
  const user = target.role === "user" ? view.blocks[at]!.kind : startsRequest(view.blocks[first]!) ? view.blocks[first]!.kind : undefined;
  const entry = typeof user?.entry === "number" ? user.entry : undefined, id = view.summary.id;
  if (target.role === "user") {
    const text = (user?.skill as { argument?: string } | undefined)?.argument ?? String(user?.text ?? "");
    return [{ label: t("copyMessage"), icon: "copy" as const, testID: "copy-message", run: () => void copyMuseMessage(text) },
      // Decision 0120: a steer is part of a request, not one to edit.
      ...(!view.busy && !view.summary.temporary && entry !== undefined && !user?.skill && user?.steer !== true ? [{
        label: t("editMessage"), icon: "pencil" as const, testID: "edit-message", run: () => startEdit(entry, text),
      }] : [])];
  }
  // Decision 0307: a message of the background is one by itself: it is no part of the reply before it, and there is no request of theirs to run again for it.
  const beside = ((view.blocks[at]!.kind.items as Item[] | undefined) ?? []).find(item => item.source === target.ref.source && (item.beside || item.followThrough));
  if (beside) return replyMenuItems(view, undefined, beside.text ?? beside.followThrough?.text ?? "", target.ref.source, target.ref.source, shareCancelled);
  const text = view.blocks.slice(first, last).flatMap(block => block.kind.type === "agentContent" && !block.kind.failure
    ? ((block.kind.items as Item[] | undefined) ?? []).flatMap(item => item.text && !item.beside ? [item.text] : []) : []).join("\n\n");
  return replyMenuItems(view, entry, text, String(at), target.ref.source, shareCancelled);
}
function replyMenuItems(view: View, entry: number | undefined, text: string, fallback = "", source?: string, shareCancelled?: () => void) {
  const id = view.summary.id;
  const items: MenuItem[] = [{ label: t("copyReply"), icon: "copy", testID: "copy-reply", run: () => void copyMuseMessage(text) }];
  if (canSpeak()) {
    const key = `${id}:${entry ?? fallback}`;
    let reader = messageReaders.get(key);
    if (!reader) {
      if (messageReaders.size >= 30) for (const [old, button] of messageReaders) if (!button.dataset.state) { messageReaders.delete(old); break; }
      reader = readAloudButton(() => text); messageReaders.set(key, reader);
    }
    const button = reader;
    items.push({ label: button.getAttribute("aria-label") ?? t("readAloud"), icon: "speaker", testID: "read-aloud", run: () => button.click() });
  }
  if (typeof navigator.share === "function") items.push({ label: t("shareReply"), icon: "share", testID: "share-reply", run: () => void shareMuseMessage(text, shareCancelled) });
  if (!view.busy && !view.summary.temporary && entry !== undefined) items.push(
    { label: t("branchReply"), icon: "branch", testID: "branch-reply", run: () => void branchFrom(id, entry) },
    { label: t("regenerateReply"), icon: "reload", testID: "regenerate-reply", run: () => void regenerate(id, entry, source) });
  return items;
}
const messageActionHost: MessageActionHost = {
  current: source => {
    const view = state.view, target = view?.messageActions?.targets[source];
    return museMode() && view?.summary.id === shownId() && target && target.ref.epoch === state.settings?.contentEpoch
      ? { target, revision: view.messageActions!.revision } : undefined;
  },
  epoch: () => state.settings?.contentEpoch,
  refresh: () => loadView(),
  changed: () => { if (state.route.name === "chat") renderConversation(); },
  reply: selectMessageReply,
  more: legacyMessageItems,
};

function replyActions(key: string, texts: string[], view: View, entry: number | undefined) {
  const text = texts.join("\n\n");
  const mutable = entry !== undefined && !view.summary.temporary;
  const signature = `${view.summary.id}\u0000${text}\u0000${entry ?? ""}\u0000${mutable}\u0000${view.busy}`;
  const cached = blockCache.get(key);
  if (cached && cached.signature === signature) return cached.element;
  if (museMode()) {
    const element = h("div", { className: "reply-actions", "data-testid": "reply-actions" }, messageMoreButton(() => replyMenuItems(view, entry, text, key)));
    blockCache.set(key, { signature, element });
    return element;
  }
  const copy = h("button", { type: "button", className: "icon-button action", "aria-label": t("copyReply"), title: t("copyReply"), "data-testid": "copy-reply" }, icon("copy", 18));
  copy.addEventListener("click", () => copyText(copy, text, 18));
  const id = view.summary.id;
  const share = typeof navigator.share === "function"
    ? actionButton("share", t("shareReply"), "share-reply", () => void navigator.share({ text: text.trim() || t("noReplyText") }).catch(() => {})) : null;
  const element = h("div", { className: "reply-actions", "data-testid": "reply-actions" }, copy, canSpeak() ? readAloudButton(() => text) : null, share,
    mutable ? actionButton("branch", t("branchReply"), "branch-reply", () => void branchFrom(id, entry!), view.busy) : null,
    mutable ? actionButton("reload", t("regenerateReply"), "regenerate-reply", () => void regenerate(id, entry!), view.busy) : null);
  blockCache.set(key, { signature, element });
  return element;
}

function renderConversation(initial = false) {
  if (!transcriptRoot || state.route.name !== "chat" || main?.classList.contains("empty")) return false;
  const view = state.view;
  if (!view || view.summary.id !== shownId()) return false;
  if (appShell() && fingerOnly.matches && atEnd && pendingIn === view.summary.id && !view.pendingPrompt) { unpinAnswer(); answerPin = true; }
  pendingIn = view.pendingPrompt ? view.summary.id : undefined;
  // Each waiting card, in each chat, has its own tries at being put back in view.
  const waitingFor = view.pendingPrompt ? `${view.summary.id}:${view.pendingPrompt.id}` : "";
  if (waitingFor !== waitingKey) { waitingKey = waitingFor; resyncTries = 0; }
  // Decision 0056: a list showing its newest message keeps showing it when a redraw adds to it (a card's buttons arriving, say).
  const follow = appShell() && (atEnd || answerPin) && !initial;
  // The main chat (#/main) learns its id after its first render; mount its browser once the view arrives.
  const header = main?.querySelector<HTMLElement>(":scope > .conversation-header");
  if (!browserPanel && view && header && state.route.name === "chat" && state.settings?.features?.browserJobs === true) mountChatBrowser(view.summary.id, header);
  if ((!runCard || runCard.id !== view.summary.id) && view.summary.id !== PENDING && header && state.route.name === "chat" && runCardOn()) mountChatRunCard(view.summary.id, header);
  browserPanel?.update(view); computerView?.update(view); runCard?.update(view, latestReviewAt(view)); updatePresence(view);
  // Once per busy period; later pages arrive through the "pages" event.
  if (!view?.busy) busyChecked = null;
  else if (busyChecked !== view.summary.id && !state.agent && museMode() && presenceMode() && state.settings?.features?.richPages && state.settings.features.browserJobs && !richPill()) {
    busyChecked = view.summary.id;
    void openForLivePage();
  }
  if (state.optimistic && (state.optimistic.id !== view.summary.id || includesSend(view, state.optimistic))) state.optimistic = null;
  const resolve = resolver(view.summary.id);
  const pending = !!view.pendingPrompt;
  if (pending) closeTalk();
  const elements: HTMLElement[] = [];
  const seen = new Set<string>();
  let texts: string[] = [];
  let turnHasActions = false;
  let turnEntry: number | undefined;
  const editable = !view.busy && !view.summary.temporary;
  let newPrompt: HTMLElement | undefined;
  const blocks = clearStatus() ? arrange(view) : view.blocks;
  const turnStart = blocks.findLastIndex(startsRequest);
  const timeline = personalTimeline(view.proactive, () => scheduleView(0));
  let nextEvent = 0;
  const appendEventsBefore = (time: number) => {
    while (nextEvent < timeline.length && timeline[nextEvent]!.time < time) {
      const event = timeline[nextEvent++]!, key = `proactive:${view.summary.id}:${event.key}`;
      seen.add(key);
      elements.push(cachedBlock({ id: key, createdAt: 0, kind: { type: "proactive" } }, event.signature, event.render));
    }
  };
  // Rich pages: automatic retries each leave a failure; show only the turn's last one.
  const laterFailure = (index: number) => {
    for (const next of blocks.slice(index + 1)) {
      if (startsRequest(next)) return false;
      if (next.kind.type === "agentContent") return !!next.kind.failure;
    }
    return false;
  };
  // Decision 0097: a finished task's line is not a step in this chat, so it does not take "Keep waiting" away from the note before it.
  const finishedOnly = (block: Block) => block.kind.type === "agentContent" && !!(block.kind.items as Item[] | undefined)?.length
    && (block.kind.items as Item[]).every(item => !!item.beside || item.followThrough?.kind === "finished" || item.followThrough?.kind === "initiative");
  const lastBlock = view.blocks.findLast(block => !finishedOnly(block));
  latestNote = lastBlock?.kind.type === "agentContent" ? ((lastBlock.kind.items as Item[] | undefined) ?? []).at(-1)?.followThrough : undefined;
  const endTurn = (block: Block, index: number) => {
    const last = index === blocks.length - 1;
    if (!last && !startsRequest(blocks[index + 1]!)) return;
    if ((!museMode() || !turnHasActions) && texts.length && !(last && view.busy)) { elements.push(replyActions(`actions:${block.id}`, texts, view, turnEntry)); seen.add(`actions:${block.id}`); }
    texts = []; turnHasActions = false;
  };
  blocks.forEach((block, index) => {
    // Decision 0074: a request's cards for what goes on, after its last message.
    if (block.kind.type === "cards") {
      for (const trace of block.kind.traces as Block[]) {
        for (const created of createdSchedules(trace)) { const key = `schedule:${trace.id}:${created.id}`; elements.push(scheduleRow(key, created)); seen.add(key); }
      }
      endTurn(block, index);
      return;
    }
    if (richPagesOn() && block.kind.type === "agentContent" && block.kind.failure && laterFailure(index)) return;
    if (block.kind.type === "userText") appendEventsBefore((block.createdAt + 978307200) * 1000);
    revealFrom = !initial && view.busy && index > turnStart ? 0 : Number.POSITIVE_INFINITY;
    seen.add(block.id);
    const last = index === blocks.length - 1;
    const kind = block.kind;
    if (startsRequest(block)) turnEntry = typeof kind.entry === "number" ? kind.entry : undefined;
    const liveTrace = kind.type === "thinking" && last && view.busy;
    const content = JSON.stringify(kind) + (kind.steer === true && promptClarity() ? ":read" : "");
    // Decision 0076: a card waiting across requests isn't redrawn as the chat starts and stops working (a redraw reloads its page preview, and WebKit then moves the list).
    const waitingCard = handoffs() && kind.type === "confirm" && !!(kind as PromptKind).promptId;
    // Decision 0105 (step 3, 3c): a waiting card's answer can wait here only while the copy holds its chat, so the card is drawn again when that changes.
    const recovery = index <= turnStart || view.busy ? "past" : view.modelChanged ? "changed" : "current";
    const signature = content + (state.expanded.has(block.id) ? state.expanded.has(`${block.id}:all`) ? "++" : "+" : "") + (liveTrace ? "~" : "") + (kind.type === "confirm" ? String(pending) + (codingAskOn() ? ":roomy" : "") : "")
      + (kind.modelIssue ? `:${recovery}:${recovery === "current" ? JSON.stringify(view.summary.model) : ""}` : "")
      + (kind.type === "confirm" && (kind as PromptKind).promptId ? `:keeps:${cardsKeptIn(view.summary.id)}` : "")
      + (museMode() && !waitingCard ? `:actions:${view.messageActions?.revision ?? "unready"}:${view.busy}` : "")
      + (kind.type === "allowed" ? JSON.stringify(view.allowed) : "")
      + (kind.type === "userText" ? `${editable}:${view.summary.id}` : "") + (kind.type === "thinking" ? `@${block.createdAt}` : "")
      // Decision 0058: a "locked" line shows the unlock choice only while it's open, so its block redraws when that changes.
      + (kind.type === "agentContent" && ((kind.items as Item[] | undefined) ?? []).some(item => item.followThrough && unlockOffered(item.followThrough)) ? ":unlock" : "")
      + (kind.type === "agentContent" && ((kind.items as Item[] | undefined) ?? []).some(item => item.followThrough && tabsOffered(item.followThrough)) ? ":tabs" : "")
      + (kind.type === "agentContent" && ((kind.items as Item[] | undefined) ?? []).some(item => item.followThrough && renewable(item.followThrough)) ? ":renew" : "")
      // Decision 0100: a line that is the newest thing in its chat offers Keep going or Continue, and loses it when anything follows.
      + (kind.type === "agentContent" && ((kind.items as Item[] | undefined) ?? []).some(item => item.followThrough && goingOnOffered(item.followThrough)) ? ":going" : "");
    const cachedUser = museMode() && kind.type === "userText" && blockCache.get(block.id)?.content === content ? blockCache.get(block.id) : undefined;
    const element = cachedUser ? cachedUser.element : kind.type === "agentContent" ? cachedBlock(block, signature, previous => agentContent(block, previous, resolve, pending, recovery))
      : cachedBlock(block, signature, () => blockElement(block, resolve, pending, liveTrace, editable));
    if (museMode() && kind.type === "userText") {
      blockCache.set(block.id, { signature, element, content });
      if (typeof kind.source === "string") showAgentReaction(element, messageActionHost.current(kind.source)?.target.agentEmoji);
      if (typeof kind.source === "string" && messageActionHost.current(kind.source)) {
        let actions = element.querySelector<HTMLElement>(".user-actions");
        if (!actions) { actions = h("div", { className: "user-actions", "data-testid": "user-actions" }); element.append(actions); }
        if (!actions.querySelector("[data-message-actions]")) actions.replaceChildren(messageControls(kind.source, messageActionHost));
      }
    }
    if (typeof kind.source === "string") element.dataset.searchSource = kind.source;
    if (kind.type === "confirm" && (kind as PromptKind).promptId && !element.isConnected) newPrompt = element;
    // Rich pages: the latest failed reply offers Try again, which reruns the turn.
    const problem = element.querySelector<HTMLElement>("[data-testid=run-error]");
    if (problem) {
      const retry = richPagesOn() && kind.type === "agentContent" && recovery === "current" && !needsModelChange(kind.modelIssue) ? turnEntry : undefined;
      const button = problem.querySelector<HTMLButtonElement>("[data-testid=retry-reply]");
      if (retry === undefined) button?.remove();
      else if (!button) problem.append(h("button", { type: "button", className: "button secondary small retry-reply", "data-testid": "retry-reply",
        onclick: () => void rerunFrom(view.summary.id, retry).catch(error => failed(error, t("rerunResultUnknown"))) }, t("retryReply")));
    }
    elements.push(element);
    if (kind.type === "thinking" && !clearStatus()) {
      for (const created of createdSchedules(block)) {
        const key = `schedule:${block.id}:${created.id}`;
        elements.push(scheduleRow(key, created));
        seen.add(key);
      }
      for (const name of createdSkills(block)) {
        const key = `skill:${block.id}:${name}`;
        elements.push(skillRow(key, name));
        seen.add(key);
      }
    }
    if (kind.type === "agentContent" && !kind.failure) {
      const items = (kind.items as Item[] | undefined) ?? [];
      texts.push(...items.flatMap(item => item.text && !item.silent && !item.beside ? [item.text] : []));
      turnHasActions ||= items.some(item => !!item.source && !!messageActionHost.current(item.source));
    }
    endTurn(block, index);
  });
  revealFrom = Number.POSITIVE_INFINITY;
  appendEventsBefore(Infinity);
  // Decision 0307: at the end of all, so that it isn't lost above what they write meanwhile.
  const beside = (view.background ?? []).map(({ name, block }) => {
    const card = { ...block, id: `beside:${block.id}`, createdAt: 0 };
    seen.add(card.id);
    return cachedBlock(card, `${name}${JSON.stringify(block.kind)}`, () => h("section", { className: "beside-card", "data-testid": "background-card", "aria-label": t("besideTask", { name }) },
      h("p", { className: "beside-from" }, icon("clock", 14), h("span", { dir: "auto" }, t("besideTask", { name }))), blockElement(card, resolve, true, false, false)));
  });
  for (const key of [...blockCache.keys()]) if (!seen.has(key)) blockCache.delete(key);
  if (state.optimistic) {
    state.optimistic.element ??= state.optimistic.skill ? skillMessage(state.optimistic.skill, state.optimistic.files, resolve, true)
      : userBubble(state.optimistic.text, state.optimistic.files, resolve, true);
    elements.push(state.optimistic.element);
  }
  if (appShell()) for (const item of queuedFor(view)) elements.push(queuedBubble(item, resolve));
  // Decision 0098: what the person sent while the chat worked, waiting for it to be free (the Host keeps it).
  if (sendWhileWorking()) {
    const waiting = (view.queued ?? []).filter(item => !item.held || item.manual);
    for (const [id, cached] of queuedElements) if (cached.signature === "waiting" && !waiting.some(item => item.id === id)) queuedElements.delete(id);
    for (const item of waiting) elements.push(waitingBubble(item, view.summary.id, resolve));
  }
  const lastKind = view.blocks.at(-1)?.kind.type;
  if (museMode() && view.messageActions?.limited) elements.push(h("p", { className: "muted small", "data-testid": "message-actions-limited", role: "status" }, t("mrActionsLimited")));
  // Decision 0074: one "•••" while the agent works and nothing waits on the person, unless the reply is being written.
  const writing = (() => { const end = view.blocks.at(-1); return end?.kind.type === "agentContent" && ((end.kind.items as Item[] | undefined) ?? []).at(-1)?.text !== undefined && !finishedOnly(end); })();
  // Decision 0076: a card waiting on its own doesn't hold the agent, so it doesn't hide that it's working.
  const holding = pending && !view.pendingPrompt?.handedOff;
  if (clearStatus()) workingDot?.setAttribute("aria-label", inLanguage(view.language, () => t("statusThinking")));
  if (view.busy && !holding && (clearStatus() ? !!state.optimistic || !writing : state.optimistic || !lastKind || lastKind === "userText") && workingDot && !hostAway()) elements.push(workingDot);
  const failedTurn = museMode() && blocks.slice(Math.max(0, turnStart)).some(block => block.kind.type === "agentContent" && block.kind.failure);
  if (view.error && !view.busy && !failedTurn) elements.push(museMode() ? h("div", { className: "turn agent failure" },
    runFailure(view.error, view.modelIssue, view.modelChanged ? "changed" : "current"))
    : h("div", { className: "turn agent failure", "data-testid": "run-error" }, h("p", {}, hostText(view.error))));
  elements.push(...beside);
  if (spacer) elements.push(spacer);
  reconcile(transcriptRoot, elements);
  if (!pending) openingCard = undefined;
  else if (safeSpace() && newPrompt && !view.pendingPrompt?.handedOff) openingCard = newPrompt;
  // Decision 0105 (step 3, 3c): what's said of a card answered here was drawn, so it goes once the person leaves the chat.
  const notes = [...transcriptRoot.querySelectorAll<HTMLElement>('[data-testid="card-answer-note"][data-card]')].map(note => note.dataset.card!);
  if (notes.length) cardNotesShown(notes);
  for (const controls of transcriptRoot.querySelectorAll<HTMLElement>("[data-message-actions]")) updateMessageControls(controls, messageActionHost);
  renderConversationHeader();
  updateComposer();
  syncFilesChip();
  layoutSpacer();
  if (pendingScroll) { pendingScroll = false; if (appShell()) scrollToEnd(true); else anchorScroll(); }
  else if (newPrompt && !initial) {
    // A new card waits on the person: the pin's job is done, and the card shows from its top.
    unpinAnswer();
    if (openingCard && transcriptRoot.parentElement && !searchAnchor) place(transcriptRoot.parentElement, followEnd(transcriptRoot.parentElement));
    else if (appShell()) showAboveBox(newPrompt);
    else newPrompt.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
  }
  else if (follow) keepEnd();
  if (!view.busy && answerPin && !answerPinTimer) answerPinTimer = setTimeout(unpinAnswer, 1_000);
  // L5: the reply is in (its last part was followed above), so the next height change follows the end again.
  if (!view.busy && replyFollow === view.summary.id && (viewRequested.get(view) ?? 0) > replyAccepted) {
    replyFollow = null;
    if (uiPolish() && fingerOnly.matches && atEnd) resyncSoon();
  }
  // C7: messages held back while this chat was working go once it's free (on the change, so a redraw doesn't ask again and again).
  const wasBusy = chatsBusy.get(view.summary.id);
  chatsBusy.set(view.summary.id, view.busy);
  if (appShell() && wasBusy && !view.busy && !hostAway() && liveQueue().some(item => item.chat === view.summary.id && item.state === "busy")) void flushQueue();
  updateJump();
  if (live.size) reveal();
  applySearchAnchor();
  if (requestedNotice?.conversationId === view.summary.id) {
    const card = transcriptRoot.querySelector<HTMLElement>(`[data-proactive-notice="${requestedNotice.id}"]`);
    if (card) {
      requestedNotice = undefined;
      requestAnimationFrame(() => { if (card.isConnected) { card.scrollIntoView({ block: "center" }); updateJump(); } });
    }
  }
  return true;
}

function fileChips(files: string[], resolve: Resolve) {
  return files.length ? h("div", { className: "bubble-files" }, ...files.map(path => {
    // Decision 0081: a file waiting on this device has no place on the Host yet.
    if (keptPath.test(path)) return h("span", { className: "chip", "data-testid": "kept-file" }, icon("file", 14), h("span", {}, keptName(path)));
    const target = resolve(`/${path}`);
    return h("a", { className: "chip", href: target?.href ?? "#", target: "_blank", rel: "noopener noreferrer" }, icon("file", 14), h("span", {}, path.split("/").at(-1)!));
  })) : null;
}

function skillMessage(skill: { name: string; argument: string }, files: string[], resolve: Resolve, appear = false) {
  const description = cachedSkills()?.find(row => row.name === skill.name)?.description;
  const label = skill.name === "import-memory" ? t("importMemory") : `/${skill.name}`;
  return h("div", { className: `turn user skill-message${appear ? " appear" : ""}`, "data-testid": "skill-message" },
    h("button", { type: "button", className: "skill-bubble", "data-testid": "skill-bubble", "aria-label": description ? `${label}, ${description}` : label,
      onclick: () => openSkillDetails(skill.name) }, label),
    fileChips(files, resolve), skill.argument ? h("div", { className: "bubble", "data-testid": "skill-argument" }, skill.argument) : null);
}

function scheduleBubble(name: string) {
  const title = name.trim() || t("schedule");
  return h("div", { className: "turn user", "data-testid": "schedule-message" },
    h("div", { className: "schedule-bubble", role: "note", "aria-label": t("transcriptSchedule", { name: title }) }, icon("clock", 16), h("span", {}, title)));
}

function userBubble(text: string, files: string[], resolve: Resolve, appear = false, entry?: number, editable = false, requestLabel?: string) {
  const copy = text ? h("button", { type: "button", className: "icon-button action", "aria-label": t("copyMessage"), title: t("copyMessage"), "data-testid": "copy-message" }, icon("copy", 18)) : null;
  copy?.addEventListener("click", () => copyText(copy, text, 18));
  const actions = entry === undefined ? null : h("div", { className: "user-actions", "data-testid": "user-actions" }, copy,
    editable && text ? actionButton("pencil", t("editMessage"), "edit-message", () => startEdit(entry, text)) : null);
  const bubble = requestLabel ? h("details", { className: "bubble generation-request" }, h("summary", {}, requestLabel),
    h("div", { className: "generation-original", "data-testid": "generation-original", tabindex: -1 }, text))
    : text ? h("div", { className: "bubble" }, text) : null;
  const root = h("div", { className: `turn user${appear ? " appear" : ""}`, "data-testid": "user-message" }, fileChips(files, resolve), bubble, actions);
  if (actions) bubble?.addEventListener("click", () => { if (touch.matches) root.classList.toggle("show-actions"); });
  return root;
}

function itemKey(item: Item) {
  if (item.text !== undefined) return `text:${item.ref ?? ""}${item.skills ? `:${JSON.stringify(item.skills)}` : ""}`;
  if (item.progress !== undefined) return `progress:${item.progress}`;
  if (item.downloadedText) return `download:${item.downloadedText}`;
  if (item.followThrough) return `follow:${JSON.stringify(item.followThrough)}:${unlockOffered(item.followThrough) ? "choose" : ""}:${tabsOffered(item.followThrough) ? "tabs" : ""}:${renewable(item.followThrough) ? "renew" : ""}:${goingOnOffered(item.followThrough) ? "going" : ""}`;
  if (item.skills) return `skills:${JSON.stringify(item.skills)}`;
  if (item.skillNote) return `skill:${item.skillNote.entry}:${item.skillNote.undone}`;
  if (item.phoneCard) return phoneCardKey(item.phoneCard);
  if (item.combineCard) return `${combineCardKey(item.combineCard)}:${combineOn()}`;
  if (item.reviewCard) return `review:${reviewCardKey(item.reviewCard)}:${reviewCardOn()}:${reviewKeepOn()}`;
  return `page:${JSON.stringify(item.page)}:${item.page ? isPageOpen(item.page.id) : false}`;
}

const followBlocked = { locked: "followBlockedLocked", bridge: "followBlockedBridge", screen: "followBlockedScreen", accessibility: "followBlockedAccessibility", off: "followBlockedOff", inUse: "followBlockedInUse" } as const;
const followFailed = { approval: "followFailedApproval", stayedInUse: "followFailedInUse", typed: "followFailedTyped", unsure: "followFailedUnsure", partway: "followFailedPartway", own: "followFailedOwn", repeated: "followFailedRepeated", ended: "followFailedEnded" } as const;
/** Decision 0060: the Host was updated while this page was open. It reloads into the new version once nothing is in progress here (typing,
 * a file on the way, a recording, a dialog, a control session…), so the person never has to close the app. Once per build. Other chats' unsent
 * drafts, files and quotes go over the reload instead of holding it: nothing on screen would end them, so they'd hold every update. */
let refreshRetry: ReturnType<typeof setTimeout> | undefined;
/** Decision 0294: the build of the newer page on this device ("": the Host has none to keep there), and whether the app is fetching one. */
let fetchedBuild: string | undefined, fetchingBuild = false;
// Text fields whose text would be lost. Search boxes aren't counted: a leftover search would otherwise hold every update.
const textFields = "textarea:not([readonly]):not([disabled]), [contenteditable]:not([contenteditable='false']), "
  + "input:not([readonly]):not([disabled]):is(:not([type]), [type='text'], [type='password'], [type='email'], [type='url'], [type='tel'], [type='number'])";
const onScreen = (element: Element) => element.getClientRects().length > 0 && !element.closest("[inert]");
/** The shown chat's draft key; null away from a chat. */
const shownKey = () => state.route.name === "chat" ? draftKey() : null;
const transferring = () => state.uploading > 0 || state.uploads.size > 0 || filesUploading || nativePicking > 0 || state.sending;
function unsentWork() {
  const shown = shownKey(), value = composerRefs?.textarea.value;
  const native = nativeShell(), written = !!value && !((native?.hostSwitch === true || native?.part) && spaceStarter(shown, value));
  return written || state.attachments.length > 0 || state.replyDrafts.size > 0
    || [...state.drafts].some(([key, text]) => text && !spaceStarter(key, text))
    || [...state.attachmentDrafts].some(([key, files]) => key !== shown && files.length > 0);
}
function refreshBusy(reviewed?: HTMLDialogElement | HTMLFormElement, switchingHost = false) {
  const key = shownKey(), box = composerRefs?.textarea.isConnected ? composerRefs.textarea : null;
  const typed = (text: string | undefined) => !!text?.trim() && !spaceStarter(key, text);
  // The shown chat's own work: its message box, files and quote.
  const composing = key !== null && (typed(box?.value) || typed(state.drafts.get(key)) || state.attachments.length > 0 || state.replyDrafts.has(key));
  // A temporary chat ends when the page goes, so a reload would delete it.
  const temporary = temporaryID !== null || state.temporaryDraft;
  // Text typed in any other field on screen, such as the lock panel's password or a card's answer.
  const written = [...document.querySelectorAll(textFields)].some(field => field !== box && !reviewed?.contains(field) && onScreen(field)
    && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? !!field.value.trim() : !!field.textContent?.trim()));
  const modal = [...document.querySelectorAll("dialog[open]")].some(dialog => dialog !== reviewed)
    || [...document.querySelectorAll("[role='dialog'][aria-modal='true']")].some(onScreen);
  const root = document.documentElement;
  return (!switchingHost && composing) || temporary || written || modal || transferring() || pendingFeedGeneration()
    || dictating() || awaitingWords() || !!state.editBackup || root.hasAttribute("data-control-view")
    // A phone's keyboard is up: the person is typing.
    || root.hasAttribute("data-keyboard");
}

function holdWorkspace(dialog?: HTMLDialogElement) {
  const root = document.documentElement, focus = document.activeElement;
  root.inert = true;
  if (dialog) dialog.inert = true;
  return () => {
    root.inert = false;
    if (dialog) dialog.inert = false;
    if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
  };
}

let sideHold: { request: string; chat: number; current: () => boolean; release: () => void } | undefined;

function finishSideChat(request: string, changed: boolean, replacement?: number) {
  const held = sideHold;
  if (!held || held.request !== request || typeof changed !== "boolean") return false;
  if (replacement !== undefined && (!changed || !state.settings?.features?.nativeReruns ||
    !Number.isSafeInteger(replacement) || replacement <= 0 || replacement === held.chat)) return false;
  sideHold = undefined;
  held.release();
  if (!held.current()) return false;
  if (changed) {
    viewCache.delete(held.chat);
    if (replacement === undefined) leftChat(held.chat);
    else {
      if (held.chat === state.mainChatID) state.mainChatID = replacement;
      state.conversations = state.conversations.filter(item => item.id !== held.chat);
      scheduleList();
      if (shownId() === held.chat) go(replacement === state.mainChatID ? "#/main" : `#/c/${replacement}`, true);
    }
  } else if (shownId() === held.chat) scheduleView(0);
  return true;
}

async function sideChatReady(input: NativeScope & { chat: number; request?: string }) {
  if (!input || !Number.isSafeInteger(input.chat) || input.chat <= 0) return false;
  const { chat, request, device, profile, epoch } = input, key = String(chat);
  const current = () => state.settings?.features?.nativeSideChats === true && state.paired && !onPhone() && !readOnly() &&
    !!device && device === state.deviceID && profile === state.settings.profile.id && epoch === state.settings.contentEpoch;
  const clear = () => current() && !sideHold && !hostAway() && !offlineStart() && !leavingForLive &&
    !document.documentElement.inert && !transferring() && !changingModels.has(chat) &&
    !state.drafts.get(key) && !state.draftModels.has(key) && !state.replyDrafts.has(key) && !state.attachmentDrafts.get(key)?.length &&
    !state.unconfirmedSends.has(key) && !replySends.has(key) && state.editing?.conversation !== chat && state.editBackup?.conversation !== chat &&
    (shownKey() !== key || !composerRefs?.textarea.value && !state.attachments.length && !state.pendingServices.length && !state.optimistic);
  if (!clear()) return false;
  const store = waitingStore();
  if (state.settings?.features?.offlineCopy && (!copyOn() || !store)) return false;
  if (store && (localStorage.getItem(store) || protectedQueue?.items.length)) await changeWaiting();
  if (!await chatEditsClear(chat) || !clear() || store !== waitingStore() || readQueue().some(item => item.chat === chat)) return false;
  if (request === undefined) return true;
  if (typeof request !== "string" || !/^[a-f0-9-]{36}$/.test(request)) return false;
  const resume = holdWorkspace(document.querySelector<HTMLDialogElement>("dialog[open]") ?? undefined);
  const timeout = setTimeout(() => finishSideChat(request, false), 180_000);
  sideHold = { request, chat, current, release: () => { clearTimeout(timeout); resume(); } };
  return true;
}

function parkedLanguageEditor() {
  const box = composerRefs?.textarea;
  const general = settingsOpen() && settingsTab() === "general" ? document.querySelector<HTMLDialogElement>("dialog.settings-dialog[open]") ?? undefined : undefined;
  if (!box?.isConnected || state.route.name !== "chat" || contextRoute() || state.drawer ||
      composing.has(box) || box.value !== (state.drafts.get(draftKey()) ?? "") ||
      state.editing || state.optimistic || isBusy() || state.agent && !automaticAgentPanel ||
      state.view?.pendingPrompt || state.pendingServices.length || state.unconfirmedSends.size || replySends.size ||
      changingModels.size || writingToHost() || flushing || sendingQueued || refreshBusy(general, true) ||
      settingsOpen() && (!general || general.inert || !general.querySelector(".muse-mode-picker") ||
        general.querySelector('textarea, [contenteditable], [aria-busy="true"], input:disabled')) ||
      document.querySelector(".menu, .talk-strip, .composer.dropping")) return null;
  return box;
}

function nativeAppearance(scope: NativeScope, edit?: Parameters<typeof workspaceAppearance>[0]) {
  const settings = state.settings;
  if (!uiPolish() || !settings?.features?.nativeApps || !settings.features.permissions || !state.paired || onPhone()
    || readOnly() || hostAway() || offlineStart() || leavingForLive || document.documentElement.inert
    || !scope?.device || scope.device !== state.deviceID || scope.profile !== settings.profile.id || scope.epoch !== settings.contentEpoch) return null;
  if (nativeShell()?.workspaceLanguage !== true) return edit?.field === "language" ? null : workspaceAppearance(edit);
  const original = workspaceAppearance();
  if (!original || edit?.field === "language" && edit.before !== original.language) return null;
  const repaint = (edit?.field === "language" ? edit.value : original.language) !== languagePreference;
  const field = repaint ? parkedLanguageEditor() : null;
  if (repaint && !field) return null;
  const current = edit === undefined ? original : workspaceAppearance(edit);
  if (!current) return null;
  if (field) {
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
    const focused = document.activeElement === field;
    const scroll = main?.querySelector(".scroller")?.scrollTop;
    applyLanguage(current.language);
    applyTheme(current.mode);
    if (state.agent) closeMuseAgent();
    renderShell(field);
    if (settingsOpen()) openSettings(settingsHost, "general");
    if (focused) field.focus({ preventScroll: true });
    field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    field.scrollTop = scrollTop;
    const scroller = main?.querySelector(".scroller");
    if (scroller && scroll !== undefined) scroller.scrollTop = scroll;
  }
  return { ...current, resolvedLanguage: locale };
}

function nativeChatEntry() {
  const { route, settings, view } = state;
  if (route.name !== "chat" || contextRoute() || !appShell() || !settings?.features?.nativeApps || onPhone()
    || !state.paired || readOnly() || offlineStart() || hostAway()) return null;
  const scope = { profile: settings.profile.id, device: state.deviceID, epoch: settings.contentEpoch };
  if (!scope.profile || !scope.device || !Number.isSafeInteger(scope.epoch) || state.temporaryDraft ||
      route.id !== null && view?.summary.id !== route.id || view?.summary.temporary || view?.summary.archived || view?.summary.background) return false;
  return JSON.stringify({ scope, id: route.id, main: route.main === true });
}

function releaseForNative() {
  const root = document.documentElement, edited = new WeakSet<Element>();
  document.addEventListener("input", event => { if (event.target instanceof Element) edited.add(event.target); }, true);
  let resume: (() => void) | undefined;
  return (on: boolean, format?: string) => {
    if (!on && resume) {
      resume();
      resume = undefined;
      return false;
    }
    if (on !== true || resume || root.inert || !appShell() || !state.deviceID || !attentionReady() || readOnly() || monitor.troubled
      || hostAway() || offlineStart() || leavingForLive || state.conversationsStatus !== "ready" || writingToHost()
      || !state.settings || pendingSettingsVerification(state.settings)) return false;
    if (state.route.name !== "chat" || contextRoute() || !composerRefs?.textarea.isConnected || state.drawer || state.editing
      || state.route.id !== null && state.view?.summary.id !== state.route.id || state.view?.summary.temporary || state.optimistic
      || state.view?.pendingPrompt || state.view?.queued?.length || state.conversations.some(chat => chat.busy) || isBusy()
      || state.pendingServices.length || state.unconfirmedSends.size || replySends.size || changingModels.size
      || state.draftModels.size || flushing || sendingQueued || readQueue().length || document.querySelector(".talk-strip")) return false;
    if (unsentWork() || state.settings.features?.nativeSideChats && (editsWaiting() || editsAsking())) return false;
    const general = settingsOpen() && settingsTab() === "general" ? document.querySelector<HTMLDialogElement>("dialog.settings-dialog[open]") ?? undefined : undefined;
    if (settingsOpen() && (!general || general.inert || !general.querySelector(".muse-mode-picker")
      || general.querySelector('textarea, [contenteditable], [aria-busy="true"], input:disabled, input:focus')
      || [...general.querySelectorAll("input,select")].some(field => edited.has(field)))) return false;
    if (refreshBusy(general)) return false;
    if (format === "chat-v1") {
      const entry = nativeChatEntry();
      if (!entry || state.deviceID !== "local-host") return false;
      resume = holdWorkspace(general);
      return entry;
    }
    resume = holdWorkspace(general);
    return true;
  };
}

function releaseForHostSwitch() {
  let review: { id: string; draft: boolean; device: typeof state.deviceID; profile?: string; epoch?: number; pairing?: number } | undefined;
  let held: { id: string; resume: () => void } | undefined;
  const invalidate = () => { review = undefined; };
  document.addEventListener("input", invalidate, true);
  window.addEventListener("hashchange", invalidate);
  return (action: "inspect" | "leave" | "resume", id: string) => {
    if (action === "resume" && held && held.id === id) {
      held.resume();
      held = undefined;
      return "resumed";
    }
    const previous = review;
    invalidate();
    const tab = settingsTab();
    const dialog = settingsOpen() && (!tab || tab === "connections" || tab === "general")
      ? document.querySelector<HTMLDialogElement>("dialog.settings-dialog[open]") ?? undefined : undefined;
    const picker = state.paired ? null : app.querySelector<HTMLButtonElement>('[data-testid="pair-hosts"]');
    const form = picker?.form ?? undefined;
    if (held || document.documentElement.inert || dialog?.inert || picker?.disabled || pendingCopyRemovals
      || writingToHost() || leavingForLive || refreshBusy(dialog ?? form, true)
      || state.editing || state.optimistic || state.unconfirmedSends.size || changingModels.size || flushing || sendingQueued
      || [...replySends.values()].some(reply => reply.phase !== "failed" || reply.admitted)
      || document.querySelector(".talk-strip") || state.settings && pendingSettingsVerification(state.settings)) return "pending";
    const pairing = form ? pairingRevision : undefined;
    const draft = unsentWork() || state.draftModels.size > 0 || state.pendingServices.length > 0
      || !!form && [...form.querySelectorAll("input")].some(field => field.value !== field.defaultValue);
    const device = state.deviceID, profile = state.settings?.profile.id, epoch = state.settings?.contentEpoch;
    if (action === "inspect") {
      review = { id, draft, device, profile, epoch, pairing };
      return draft ? "draft" : "ready";
    }
    if (action !== "leave" || !previous || previous.id !== id || previous.draft !== draft || previous.pairing !== pairing
      || previous.device !== device || previous.profile !== profile || previous.epoch !== epoch) return "pending";
    held = { id, resume: holdWorkspace(dialog) };
    return "released";
  };
}
// Other chats' drafts, files and quotes, kept in this tab's session storage over the reload, for the same profile and content.
const carryKey = "ox.refresh-carry", liveCarryKey = "ox.live-carry";
/** `live`: decision 0081, from an offline start to the live workspace: the shown chat's message box goes too (with `box`), in local storage (the apps' live page is a new view). */
function carryOver(live = false, box = true) {
  const key = live ? null : shownKey(), settings = state.settings;
  if (!settings) return;
  if (live && box && state.route.name === "chat" && composerRefs?.textarea.isConnected) {
    const shown = shownKey();
    if (shown !== null) { state.drafts.set(shown, composerRefs.textarea.value); state.attachmentDrafts.set(shown, state.attachments); }
  }
  // A chat whose last send may have gone through keeps nothing, as with any reload: its "may already be sent" record doesn't survive one,
  // so its text and files coming back could be sent twice.
  const unsure = (entry: string) => state.unconfirmedSends.has(entry) || (replySends.get(entry)?.phase ?? "failed") !== "failed";
  // While a sent message is being edited, the chat's draft is what was in the box before.
  const edited = live ? state.editing?.conversation ?? state.editBackup?.conversation : undefined, before = state.editBackup?.conversation === edited ? state.editBackup : null;
  const others = <T,>(map: Map<string, T>, keep: (value: T, entry: string) => boolean, was?: T) =>
    [...map].filter(([entry]) => entry !== String(edited)).concat(edited !== undefined && was !== undefined ? [[String(edited), was]] : [])
      .filter(([entry, value]) => entry !== key && !unsure(entry) && !temporaries.has(entry) && keep(value, entry));
  try {
    (live ? localStorage : sessionStorage).setItem(live ? liveCarryKey : carryKey, JSON.stringify({ profile: settings.profile.id, epoch: settings.contentEpoch ?? null,
      // The new-Space prompt's untouched wording isn't the person's text (the new build has its own).
      drafts: others(state.drafts, (text, entry) => !!text.trim() && !spaceStarter(entry, text), before?.text),
      files: others(state.attachmentDrafts, files => files.length > 0, before?.attachments), quotes: others(state.replyDrafts, () => true, before?.reply) }));
  } catch {}
}
/** Decision 0294: in the apps the system may close the page at any time, so what's being written is kept as it changes, and the page that opens in its place
 * takes it. A message on its way leaves it at once; a temporary chat keeps nothing. */
let draftTimer: ReturnType<typeof setTimeout> | undefined;
function keepDrafts() {
  if (!openingPanel || !nativeShell() || !carryTaken) return;
  // Only of a paired device, and not before the shown chat has said that it isn't temporary.
  const keeps = () => state.paired && !leavingForLive && temporaryID === null && !state.temporaryDraft
    && (state.route.name !== "chat" || state.route.id === null || state.view?.summary.id === state.route.id);
  clearTimeout(draftTimer);
  if (!keeps()) return;
  if (state.sending) carryOver(true); else draftTimer = setTimeout(() => { if (keeps()) carryOver(true); }, 400);
}
// Only a page's first settings load takes it: the page that wrote it can still load settings while it goes.
let carryTaken = false;
const carriedFiles = new Set<string>();
function takeCarried() {
  if (carryTaken) return;
  carryTaken = true;
  // An update's reload (decision 0060) carries in this tab's session storage; going live from an offline start (0081) in local storage.
  for (const [storage, name] of [[sessionStorage, carryKey], [localStorage, liveCarryKey]] as const) {
    let carried: { profile?: unknown; epoch?: unknown; drafts?: unknown; files?: unknown; quotes?: unknown } | null = null;
    try { carried = JSON.parse(storage.getItem(name) ?? "null"); storage.removeItem(name); } catch {}
    takeCarry(carried);
  }
  // A chat whose message box is already showing (it was opened while the page started) takes what it had at once.
  const key = shownKey();
  if (key !== null && composerRefs?.textarea.isConnected) {
    takeCarriedFiles(key);
    const text = state.drafts.get(key);
    if (text && !composerRefs.textarea.value) { composerRefs.textarea.value = text; resizeComposer(); }
    updateComposer();
  }
  // Decision 0294: the system may close this page as well, before anything changes in it.
  if (openingPanel && nativeShell()) carryOver(true, false);
}
function takeCarry(carried: { profile?: unknown; epoch?: unknown; drafts?: unknown; files?: unknown; quotes?: unknown } | null) {
  const settings = state.settings;
  if (!carried || typeof carried !== "object" || !settings || carried.profile !== settings.profile.id || carried.epoch !== (settings.contentEpoch ?? null)) return;
  const entries = (value: unknown) => Array.isArray(value) ? value.filter((entry): entry is [string, unknown] => Array.isArray(entry) && typeof entry[0] === "string") : [];
  for (const [key, text] of entries(carried.drafts)) if (typeof text === "string" && !state.drafts.get(key)?.trim()) state.drafts.set(key, text);
  for (const [key, files] of entries(carried.files)) {
    if (!Array.isArray(files) || state.attachmentDrafts.get(key)?.length) continue;
    const kept = files.filter((file): file is { path: string; name: string } => typeof file?.path === "string" && typeof file?.name === "string");
    if (kept.length) { state.attachmentDrafts.set(key, kept.map(({ path, name }) => ({ path, name }))); carriedFiles.add(key); }
  }
  for (const [key, ref] of entries(carried.quotes)) {
    const quote = ref as Partial<MessageRef> | null;
    if (!state.replyDrafts.has(key) && typeof quote?.profileId === "string" && Number.isSafeInteger(quote.conversationId) && typeof quote.source === "string"
      && typeof quote.revision === "string" && typeof quote.epoch === "number")
      state.replyDrafts.set(key, { profileId: quote.profileId, conversationId: quote.conversationId!, source: quote.source, revision: quote.revision, epoch: quote.epoch });
  }
}
/** The first message box shown for a chat takes the files carried over for it (`state.attachments`, as after a route change); later ones
 * don't, so a file the person removes stays removed. */
function takeCarriedFiles(key: string) {
  if (carriedFiles.delete(key) && !state.attachments.length) state.attachments = state.attachmentDrafts.get(key) ?? [];
}
function refreshWhenSafe() {
  const build = hostUpdate();
  if (!build) return;
  try { if (sessionStorage.getItem("ox.refreshed") === build) return; } catch {}
  clearTimeout(refreshRetry);
  if (refreshBusy()) { refreshRetry = setTimeout(refreshWhenSafe, 15_000); return; }
  const native = nativeShell();
  if (native?.update && native.openLive && openingPanel && fetchedBuild !== "") {
    if (fetchingBuild) return;
    if (!fetchedBuild || fetchedBuild === pageBuild()) {
      fetchingBuild = true;
      void native.update().catch(() => null).then(fetched => {
        fetchingBuild = false;
        fetchedBuild = fetched ?? undefined;
        if (fetched === null || fetched === pageBuild()) refreshRetry = setTimeout(refreshWhenSafe, 60_000); else refreshWhenSafe();
      });
      return;
    }
    // The app opens it in a new view, so what's written here goes over in local storage.
    try { sessionStorage.setItem("ox.refreshed", build); } catch {}
    carryOver(true);
    leavingForLive = true;
    native.openLive(pageBuild());
    return;
  }
  try { sessionStorage.setItem("ox.refreshed", build); } catch {}
  carryOver();
  // Decision 0105 (1c): in the app's saved page a reload would open it again, so the app opens the live page in its place.
  if (savedOpening && native?.openLive) { leavingForLive = true; native.openLive(pageBuild()); return; }
  location.reload();
}
document.addEventListener("openox-update", refreshWhenSafe);
// Decision 0294: the newer page couldn't be loaded, so this one stays, in full use, and tries again later.
window.addEventListener("openox-stays", () => {
  if (!openingPanel) return;
  leavingForLive = false;
  fetchedBuild = undefined;
  try { sessionStorage.removeItem("ox.refreshed"); } catch {}
  clearTimeout(refreshRetry);
  refreshRetry = setTimeout(refreshWhenSafe, 60_000);
});
async function checkHostBuild() {
  if (!buildNamed()) return;
  if (pendingPagePaint) await pendingPagePaint;
  await fetch("/api/health", { credentials: "same-origin" }).then(noteHostBuild, () => {});
}
// Coming back into view, the page asks the Host first, so an update shows as soon as the app is opened.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void checkHostBuild();
  refreshWhenSafe();
});

/** Decision 0058: whether a Mac password is saved; loaded once, refreshed on settings and computer events. */
let macUnlock: ComputerUseStatus["unlock"] | null | undefined, macUnlockLoading = false, macUnlockName = "";
/** Decision 0300: whether this is the Mac itself and macOS could still let OpenOx read Terminal's tabs; read with the rest. */
let macTabs = false;
function unlockState() {
  if (state.settings?.features?.macUnlock !== true) return null;
  if (macUnlock === undefined && !macUnlockLoading) {
    macUnlockLoading = true;
    void api<ComputerUseStatus>("/api/computer/agent").then(status => { macUnlock = status.unlock ?? null; macUnlockName = status.name; macTabs = status.local && !!status.terminalTabs && status.terminalTabs !== "allowed"; }, () => { macUnlock = null; })
      .finally(() => { macUnlockLoading = false; scheduleView(0); });
  }
  return macUnlock;
}
const macName = () => { unlockState(); return macUnlockName; };
/** Decision 0059: whenever a follow-through is blocked by the lock, or can't see past it, and no password is saved, its line offers both ways to unlock the Mac. */
const unlockOffered = (note: FollowNote) => (note.kind === "blocked" || note.kind === "unseen") && note.reason === "locked" && unlockState()?.saved === false;
/** Decision 0300: the line that says a tab can't be read offers the one thing that would help, only at the Mac, where macOS asks. */
const tabsOffered = (note: FollowNote) => note.kind === "unseen" && note.reason === "hidden" && (unlockState(), macTabs);
/** Decision 0073: the chat's latest item, when it's a follow-through's note. */
let latestNote: FollowNote | undefined;
/** Decision 0073: an ended wait offers Keep waiting while it's the latest thing in its chat (once the chat has moved on, a tap could repeat a step done since)
 * and the Host says it can start again (not since set up again in its chat). */
function renewable(note: FollowNote) {
  if (note.kind !== "expired" || !note.schedule || latestNote?.schedule !== note.schedule || latestNote.at !== note.at) return false;
  const list = cachedSchedules();
  if (!list && !schedulesRequested) {
    schedulesRequested = true;
    void loadSchedules().then(() => renderConversation(), () => {});
  }
  return list?.find(row => row.id === note.schedule)?.renewable === true;
}
function keepWaiting(event: Event, schedule: string) {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  void api(`/api/schedules/${encodeURIComponent(schedule)}/renew`, { method: "POST" })
    .then(() => loadSchedules().then(() => { if (state.route.name === "chat") renderConversation(); }), error => { button.disabled = false; failed(error); });
}
/** Decision 0100: the work or the clock time in a line: whole minutes and hours as the status line says them, and "under a minute" before the first. */
const workText = (ms: number) => elapsedText(ms) || t("underMinute");
const stepsText = (count: number) => count === 1 ? t("step") : t("steps", { count });
/** The clock time of a moment, with its weekday when it was in the past week and its date before that, so that a day is never read as a time of today. */
function clockText(at: number) {
  const midnight = new Date().setHours(0, 0, 0, 0), day: Intl.DateTimeFormatOptions = at >= midnight ? {} : midnight - at < 6 * 86_400_000 ? { weekday: "short" } : { month: "short", day: "numeric" };
  return new Intl.DateTimeFormat(region(), { ...day, hour: "numeric", minute: "2-digit" }).format(at);
}
/** Decision 0100: a pause or a run cut short offers its button while it is the newest thing in its chat; once anything follows, a tap could repeat what was done since. */
function goingOnOffered(note: FollowNote) {
  return (note.kind === "limit" || note.kind === "cutShort") && latestNote?.kind === note.kind && latestNote.at === note.at;
}
/** Decision 0100: Keep going and Continue send the person's own words through the call a message to a working chat uses, so a chat that is working again by then takes them into the line. */
function keepGoing(event: Event) {
  const button = event.currentTarget as HTMLButtonElement, chat = shownId();
  if (typeof chat !== "number") return;
  if (readOnly()) { sayReadOnly(); return; }
  button.disabled = true;
  void api(`/api/conversations/${chat}/messages`, { method: "POST", json: { text: t("keepGoingMessage"), attachments: [], queue: crypto.randomUUID() } })
    .then(() => { haptic("light"); scheduleView(120); scheduleList(); }, error => { button.disabled = false; failed(error); });
}
/** Decision 0057: the Host's line when a follow-through is blocked or ends, in the reader's language; 0058 adds unlocking. Decision 0097: a finished task's line carries the start of its result.
 * Decision 0100: a pause at the limit and a run the Host's end cut short say what was used and when. */
function followNoteText(note: FollowNote) {
  const host = note.host ?? "";
  // Decision 0300: what the Host says about something it can't see or has seen happen; the time is written here.
  if (note.summaryZh !== undefined) return ((locale === "zh-Hans" ? note.summaryZh : note.summary) ?? "").replace("{time}", note.seenAt === undefined ? "" : clockText(note.seenAt));
  return note.kind === "finished" ? note.summary || t("followFinishedEmpty")
    : note.kind === "desktop" ? note.reason === "decision" ? t("desktopDecision") : note.reason === "uncertain" ? t("desktopUncertain")
      : note.reason === "changed" ? t("desktopChanged") : t("desktopMissed")
    : note.kind === "terminal" ? note.reason === "decision" ? t("terminalDecision") : note.reason === "unchanged" ? t("terminalUnchanged")
      : note.reason === "changed" ? t("terminalChanged") : t("terminalUncertain")
    : note.kind === "limit" ? note.cause === "steps" ? t("limitReachedSteps", { limit: note.limitSteps ?? 0, time: workText(note.workedMs ?? 0) })
      : t("limitReachedTime", { limit: workText(note.limitMs ?? 0), steps: stepsText(note.steps ?? 0) })
    : note.kind === "cutShort" ? t("cutShortText", { at: clockText(note.at ?? 0) })
    : note.kind === "blocked" ? t(followBlocked[note.reason as keyof typeof followBlocked] ?? "followBlockedLocked", { host })
    : note.kind === "expired" ? t(note.reason === "unseen" ? "followExpiredUnseen" : "followExpired") : note.kind === "failed" ? t(followFailed[note.reason as keyof typeof followFailed] ?? "followFailed", { message: hostText(note.message ?? "") })
    : note.kind === "stopped" ? t("followStopped", { host }) : note.kind === "unlocked" ? t("followUnlocked", { host })
    : note.kind === "unlockFailed" ? t("followUnlockFailed", { host }) : t(note.reason === "own" ? "followInterruptedOwn" : "followInterrupted");
}
function triggerLabel(note: FollowNote) {
  return note.kind === "scheduled" ? t("transcriptSchedule", { name: note.name || t("schedule") })
    : t(note.name === "feed" ? "feedUpdateRequested" : "ideasRequested");
}
/** Decision 0312: whatever the assistant says by itself reads like its replies. Where the sentence alone wouldn't tell what it is about, it names the task. */
function ownWords(note: FollowNote) {
  const named = !["limit", "cutShort", "health", "unlocked", "unlockFailed", "touched", "stillOpen"].includes(note.kind);
  if (note.kind === "finished") return note.name ? t("besideDone", { name: note.name }) : t("followFinishedEmpty");
  const text = note.kind === "limit" ? note.cause === "steps" ? t("limitSaidSteps", { limit: note.limitSteps ?? 0, time: workText(note.workedMs ?? 0) }) : t("limitSaidTime", { limit: workText(note.limitMs ?? 0), steps: stepsText(note.steps ?? 0) })
    : note.kind === "cutShort" ? t("cutShortSaid", { at: clockText(note.at ?? 0) }) : note.kind === "health" ? (locale === "zh-Hans" ? note.summaryZh : undefined) ?? note.summary ?? "" : followNoteText(note);
  return named && note.name && !text.includes(note.name) ? t("besideAbout", { name: note.name, text }) : note.kind === "limit" ? spacedLatin(text) : text;
}
function healthPress(note: FollowNote) {
  const label = locale === "zh-Hans" ? note.buttonZh : note.button;
  const press = label ? h("button", { type: "button", className: "button secondary small", "data-testid": "health-press", disabled: note.busy === true, onclick: async () => {
    press!.disabled = true;
    await api("/api/computer/health", { method: "POST", json: { id: note.id, language: locale } }).catch(error => { press!.disabled = false; failed(error); });
    scheduleView(0);
  } }, note.busy ? h("span", { className: "spinner small", "aria-hidden": "true" }) : null, label) : null;
  return press;
}
/** The chat a task ran in, with all it has said there. */
const openTask = (chat: number, name?: string) => h("div", { className: "button-row follow-note-actions" },
  h("button", { type: "button", className: "button secondary small", "data-testid": "follow-open", "aria-label": t("followOpenTask", { name: name ?? "" }), onclick: () => go(`#/c/${chat}`) }, t("open")));
function followNote(note: FollowNote) {
  if (note.kind === "settings") {
    const section = [...settingsTabs, ...museSettingsTabs, ...richSettingsTabs].find(key => key === note.section);
    if (!state.settings?.features?.chatSettings || !section) return h("span", { className: "muted" }, t("settings"));
    return h("button", { type: "button", className: "button secondary", "data-testid": "chat-open-settings", onclick: () => {
      if (section === "services" && note.domain) showConnector(note.domain);
      if (section === "models") focusModelConnection(note.connectionId, note.provider);
      go(`#/settings/${section}`);
    } }, icon("gear", 16), [settingsHeading(section), note.domain || note.provider].filter(Boolean).join(" · "), icon("chevron", 14));
  }
  if (note.kind === "scheduled" || note.kind === "generation") {
    return h("div", { className: "follow-note-name", role: "note", "data-testid": "schedule-message" }, icon("clock", 14), triggerLabel(note));
  }
  if (note.kind === "initiative") {
    const source = note.url && /^https?:\/\//u.test(note.url) ? URL.parse(note.url) : null;
    return h("div", { className: "follow-note initiative", role: "note", "data-testid": "initiative-update" },
      h("p", { className: "follow-note-name" }, icon("clock", 14), t("initiativeUpdate", { name: note.name ?? "" })),
      h("p", { className: "follow-note-text" }, note.summary ?? ""),
      source && !source.username && !source.password ? h("a", { href: source.href, target: "_blank", rel: "noopener noreferrer",
        className: "small", "data-testid": "initiative-source" }, t("initiativeSource", { site: source.hostname })) : null);
  }
  // Decision 0299: the Host says it in both languages, so every device shows the same: one sentence, and one button while it can still be pressed.
  const plain = state.settings?.features?.oneVoice === true && note.kind !== "awake";
  if (note.kind === "health" && !plain) {
    const zh = locale === "zh-Hans", press = healthPress(note);
    return h("div", { className: "follow-note health", "data-testid": "health-note", "data-reason": note.reason ?? "", role: "status" },
      h("p", { className: "follow-note-text" }, icon(note.reason === "cleared" ? "check" : "monitor", 16), h("span", {}, zh ? note.summaryZh ?? note.summary ?? "" : note.summary ?? "")), press ? h("div", { className: "button-row follow-note-actions" }, press) : null);
  }
  const host = note.host ?? "";
  const text = followNoteText(note);
  // Decisions 0296 and 0300: waiting for a free computer or chat is nothing for the person to put right.
  const waits = note.kind === "blocked" && (note.reason === "inUse" || note.reason === "busy");
  const symbol = note.kind === "finished" ? "check" : waits || note.kind === "expired" || note.kind === "limit" ? "clock" : ["blocked", "unlocked", "unlockFailed", "touched"].includes(note.kind) ? "lock" : note.kind === "awake" ? "monitor" : note.kind === "unseen" ? "eyeOff" : note.kind === "stopped" ? "stop" : "warning";
  const named = note.kind === "limit" ? t("followPausedName") : note.kind === "cutShort" ? t("followCutShortName") : note.kind === "awake" ? t("awakeLine") : note.name ?? "";
  const settle = (next: NonNullable<ComputerUseStatus["unlock"]>) => (done: boolean) => { if (done) { macUnlock = next; scheduleView(0); } };
  const press = plain && note.kind === "health" ? healthPress(note) : null;
  const buttons = [
    press ? h("div", { className: "button-row follow-note-actions" }, press) : null,
    goingOnOffered(note) ? h("div", { className: "button-row follow-note-actions" },
      h("button", { type: "button", className: "button primary small", "data-testid": note.kind === "limit" ? "follow-keep-going" : "follow-continue", onclick: keepGoing },
        t(note.kind === "limit" ? "keepGoing" : "continueTask"))) : null,
    // When the Mac is found locked in a quiet check and no password is saved, the line offers what the chat's card would (decision 0059).
    unlockOffered(note) ? h("div", { className: "button-row follow-note-actions" },
      h("button", { type: "button", className: "button primary small", "data-testid": "follow-unlock-here",
        onclick: () => void unlockFromHere(host) }, t("unlockFromHere")),
      h("button", { type: "button", className: "button secondary small", "data-testid": "follow-unlock-save",
        onclick: () => void saveMacPassword(host).then(settle({ saved: true, choice: "saved" })) }, t("unlockChoiceSave"))) : null,
    tabsOffered(note) ? h("div", { className: "button-row follow-note-actions" },
      h("button", { type: "button", className: "button secondary small", "data-testid": "follow-tabs-allow", onclick: () => void askTerminalTabs().catch(failed) }, t("followTabsAllow"))) : null,
    renewable(note) ? h("div", { className: "button-row follow-note-actions" },
      h("button", { type: "button", className: "button secondary small", "data-testid": "follow-keep-waiting",
        onclick: (event: Event) => keepWaiting(event, note.schedule!) }, t("followKeepWaiting"))) : null,
    // Decision 0097: a finished task's line leads to the chat the task ran in.
    note.kind === "finished" && note.chat !== undefined ? openTask(note.chat, note.name) : null];
  if (plain) return h("div", { className: "message-part", "data-testid": note.kind === "health" ? "health-note" : "follow-note", "data-kind": note.kind, "data-reason": note.reason ?? null }, h("div", { className: "markdown message-text" }, h("p", {}, ownWords(note))), ...buttons,
    // What a reply keeps free below for its actions, so that they stand alike.
    museMode() ? h("div", { className: "muse-message-actions", "aria-hidden": "true" }, h("span", { className: "icon-button action" })) : null);
  return h("div", { className: `follow-note ${waits ? "waits" : note.kind}`, "data-testid": "follow-note", "data-kind": note.kind, role: "status" },
    h("p", { className: "follow-note-name" }, icon(symbol, 14),
      // The check mark is the only sign that a line is a finished task, and a screen reader skips it.
      note.kind === "finished" ? h("span", { className: "visually-hidden" }, t("followFinishedLabel")) : null, h("span", {}, named)),
    // Decision 0101: the line that says the Mac is kept awake is one sentence.
    // Decision 0295: a task's result reads as a reply does.
    note.kind === "awake" ? null : note.text ? h("div", { className: "follow-note-text markdown", "data-testid": "follow-note-result" }, markdown(note.text, resolver(state.view?.summary.id ?? null), copyLabel())) : h("p", { className: "follow-note-text" }, text),
    ...buttons);
}

/** Decision 0082 (12b): what This iPhone's cards do: Set up a computer opens the Computer tab; Add files opens the iPhone's own picker. */
const phoneCards: PhoneCardHost = {
  conversation: () => shownId(),
  away: () => awaySpace(),
  reload: () => void loadView(),
  setUp: () => { haptic("selection"); go("#/computer"); },
  addFiles: () => {
    if (nativeShell()?.pick) void attachNative("files", () => {});
    else document.querySelector<HTMLInputElement>('[data-testid="attach-input"]')?.click();
  },
};

/** Decision 0083: the summary card of a device that joined this computer; Undo reads the chat and the list again. */
const combineCards: CombineHost = {
  changed: () => { void loadView(); void loadConversations().catch(() => {}); },
  providerName: id => state.settings?.providers.find(provider => provider.id === id)?.name ?? id,
  machine: () => connectionEnv().machine,
};

/** Decision 0113: a finished coding request's review card; its Review changes opens the sheet on what that request did, and an answer reads the chat again. */
const reviewCards: ReviewHost = {
  get chat() { return shownId() as number; },
  open: card => { openChangesSheet({ chat: shownId() as number, running: () => false, review: { entry: card.entry, comments: !card.quiet && !card.answer } }); },
  changed: async () => { await loadView().catch(() => {}); void loadConversations().catch(() => {}); },
  reveal: element => { if (appShell()) showAboveBox(element); else element.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" }); },
  commands: card => { const bar = runCard; return bar?.owns(card.at) ? () => bar.openCommands(card.at) : undefined; },
  keep: () => reviewKeepOn(),
};
/** Decision 0113: when the chat's newest review card was made, for the Run bar to step aside for the card of its own request; a quiet card is one line without a Ran line, and the bar stays beside it. */
function latestReviewAt(view: View) {
  if (!reviewCardOn()) return null;
  const card = view.blocks.flatMap(block => block.kind.type === "agentContent" ? itemsOf(block) : []).flatMap(item => item.reviewCard ? [item.reviewCard] : []).at(-1);
  return card && !card.quiet ? card.at : null;
}

const skillWords = { used: ["skillUsedLine", "skillsUsedLine"], created: ["skillCreatedLine", "skillsCreatedLine"], updated: ["skillUpdatedLine", "skillsUpdatedLine"] } as const;
/** Decision 0304: "Used skill: …" and the like, with each name leading to the skill. */
function skillWordsWith({ change, names }: SkillsUsed) {
  const [before, after] = t(skillWords[change][names.length > 1 ? 1 : 0], { names: "\u0000" }).split("\u0000");
  return h("span", {}, before!, ...names.flatMap((name, index) => [index ? locale === "en" ? ", " : "、" : "", h("button", { type: "button", className: "skill-line-name", "data-testid": "skill-line-name", "data-skill": name, onclick: () => openSkillDetails(name) }, name)]), after!);
}
/** Decision 0304: a request's skills, right under the words of its reply: no card. */
const skillLine = ({ changes, language }: NonNullable<Item["skills"]>) => inLanguage(language, () => h("div", { className: "skill-line", "data-testid": "skill-line" },
  ...changes.map(told => h("div", { className: "skill-line-row", "data-change": told.change }, icon("spark", 13), skillWordsWith(told)))));

/** Decision 0072: a quiet line where a skill was learned or updated from this chat, with Undo. */
function skillNoteLine(note: SkillNoteItem) {
  const id = shownId();
  const undo = note.undone ? null : h("button", { type: "button", className: "skill-note-undo", "data-testid": "skill-note-undo", onclick: (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    void api(`/api/conversations/${id}/skill-undo`, { method: "POST", json: { entry: note.entry } })
      .then(() => { if (shownId() === id) void loadView(); }, error => { button.disabled = false; failed(error); });
  } }, t("skillNoteUndo"));
  return h("p", { className: `skill-note${note.undone ? " undone" : ""}`, "data-testid": "skill-note", "data-change": note.change, "data-skill": note.name, role: "status" },
    icon("spark", 14), clearStatus() && !note.undone ? h("span", { className: "skill-note-text", title: note.title }, skillWordsWith({ change: note.change === "updated" ? "updated" : "created", names: [note.name] }))
      : h("span", { className: "skill-note-text" }, t(note.undone ? "skillNoteUndone" : note.change === "updated" ? "skillNoteUpdated" : "skillNoteLearned", { title: note.title })),
    undo);
}

function downloadedTextCard(path: string) {
  const parts = path.split("/");
  if (parts.length !== 5 || parts[0] !== "conversations" || parts[1] !== String(shownId()) || parts[2] !== "downloads"
    || !/^[a-f0-9-]{36}$/.test(parts[3]!) || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.txt$/i.test(parts[4]!)) {
    return h("span", { className: "muted", role: "status" }, t("fileUnavailable"));
  }
  const card = fileEmbed(path, parts[4]!);
  card.classList.add("chat-download");
  return card;
}

type Recovery = "current" | "changed" | "past";
function runFailure(message: string, issue: string | undefined, recovery: Recovery) {
  const unverified = message.includes("No source-bound reply was finalized");
  const settings = state.settings, current = chatModel().current, source = settings ? providerFor(settings, current) : undefined;
  const failing = settings?.modelConnections && (recovery !== "current" || !source || !connectionIssue(source)) ? undefined : source;
  const account = settings?.providerSignIn && failing?.account ? failing : undefined;
  const known = !unverified && richPagesOn() ? explain(new Error(message), { modelIssue: settings?.modelConnections ? issue ?? null : undefined,
    ...account ? { account: connectionName(settings!, account) } : settings?.modelChoice && failing ?
      { connection: { name: connectionName(settings, failing), local: failing.custom } } : {} }) : undefined;
  const model = known && (known.fix === "models" || ["rateLimited", "modelBusy", "modelContext"].includes(known.cause)) ? known : undefined;
  const guided = model && settings?.modelConnections && !!issue;
  const details = h("details", { className: "toast-details", "data-testid": "run-error-details" },
    h("summary", { "data-testid": "run-error-details-toggle" }, t("technicalDetails")), h("pre", { className: "request-detail" }, message));
  if (guided && recovery !== "current") {
    const changed = recovery === "changed";
    return h("div", { className: "muse-run-problem model-recovery", "data-testid": "run-error", role: changed ? "status" : null },
      h("p", { className: "request-title", "data-testid": "run-error-title" }, changed ? t("errChatChanged") : model.title),
      changed ? h("p", { className: "request-note" }, t("errNotResent")) : null, details);
  }
  const choose = guided && model.cause !== "modelContext" && settings.providers.some(item => selectable(settings, item)
    && !connectionIssue(item) && (item !== source || item.models.some(entry => entry.id !== current?.modelId)));
  return h("div", { className: `muse-run-problem${guided ? " model-recovery" : ""}`, "data-testid": "run-error", role: "alert" },
    h("p", { className: "request-title", "data-testid": "run-error-title" }, model ? model.title : t(unverified ? "sourceUnverifiedTitle" : "replyFailedTitle")),
    h("p", { className: "request-note" }, model ? model.body : t(unverified ? "sourceUnverifiedBody" : "replyFailedBody")),
    guided ? null : details,
    choose ? h("button", { type: "button", className: "button primary small", "data-testid": "run-error-choose",
      onclick: chooseAnotherModel }, t("errSwitchModel")) : null,
    model?.cause === "modelContext" ? h("button", { type: "button", className: "button primary small", "data-testid": "run-error-new-chat",
      onclick: () => go("#/side") }, t("newChat")) : null,
    model?.fix === "models" && !(choose && (model.cause === "modelPolicy" || model.cause === "modelAccess")) ?
      h("button", { type: "button", className: `button ${guided && !choose ? "primary" : "secondary"} small`, "data-testid": "run-error-models",
        onclick: () => settings?.modelConnections ? openModelConnection(failing) : runFix("models") }, t("errOpenModels")) : null,
    guided ? details : null);
}

function agentContent(block: Block, previous: HTMLElement | undefined, resolve: Resolve, pending: boolean, recovery: Recovery) {
  const kind = block.kind;
  const items = (kind.items as Item[] | undefined) ?? [];
  const root = previous ?? h("div", {});
  root.className = `turn agent${kind.failure ? " failure" : ""}`;
  root.dataset.testid = kind.failure ? "agent-failure" : "agent-message";
  const failure = items.length === 1 && !items[0]!.ref && !items[0]!.source ? items[0]!.text : undefined;
  if (museMode() && kind.failure && failure) {
    if (failure === "Stopped.") {
      const stopped = inLanguage(kind.language as View["language"], () => t("stopped"));
      if (root.textContent !== stopped) root.replaceChildren(h("p", {}, stopped));
      return root;
    }
    const issue = typeof kind.modelIssue === "string" ? kind.modelIssue : undefined;
    if (issue || root.querySelector(".model-recovery") || root.querySelector("[data-testid=run-error-details] pre")?.textContent !== failure)
      root.replaceChildren(runFailure(failure, issue, recovery));
    return root;
  }
  items.forEach((item, index) => {
    const actionable = museMode() && !!item.source && !!messageActionHost.current(item.source);
    const key = itemKey(item) + (actionable ? ":actions" : "");
    const current = root.children[index] as HTMLElement | undefined;
    if (current && current.dataset.key === key) {
      if (item.source) current.dataset.searchSource = item.source;
      if (item.text !== undefined) patchItem(current, item, resolve);
      return;
    }
    // Decision 0107 (2d-1): a part showing a Space's page kept here isn't drawn again as the Host comes back (what was done in the page would be lost); it
    // stays until Show live, and the reply is drawn again once it has gone.
    if (current?.querySelector("ox-canvas [data-kept]")) { keptHeld.add(block.id); return; }
    const text = item.text !== undefined ? h("div", { className: `markdown${actionable ? " message-text" : ""}`, "data-ref": item.ref ?? null,
      "data-search-source": actionable ? null : item.source ?? null }) : undefined;
    const told = text && item.opens !== undefined ? openTask(item.opens, item.beside?.name) : text && item.skills ? skillLine(item.skills) : null;
    const element = text ? actionable ? h("div", { className: "message-part", "data-search-source": item.source! }, text, told, messageControls(item.source!, messageActionHost)) : told ? h("div", { className: "message-part" }, text, told) : text
      : item.progress !== undefined ? clearStatus() ? h("div", { className: "markdown", "data-testid": "progress" }, h("p", {}, item.progress))
        : h("div", { className: "progress-line", "data-testid": "progress" }, icon("spark", 14), h("span", {}, item.progress))
      : item.downloadedText && museMode() ? downloadedTextCard(item.downloadedText)
      : item.followThrough ? actionable ? h("div", { className: "message-part", "data-search-source": item.source! }, followNote(item.followThrough), messageControls(item.source!, messageActionHost)) : followNote(item.followThrough)
      : item.skills ? skillLine(item.skills)
      : item.skillNote ? skillNoteLine(item.skillNote)
      : item.phoneCard ? phoneCardItem(item.phoneCard, phoneCards)
      // With the gate off the card isn't shown (the chat keeps it).
      : item.combineCard ? combineOn() ? combineCardItem(item.combineCard, combineCards) : h("div", { hidden: true, "data-testid": "combine-card-off" })
      : item.reviewCard ? reviewCardOn() ? reviewCardItem(item.reviewCard, reviewCards) : h("div", { hidden: true, "data-testid": "review-card-off" })
      : item.page ? pageItem(item.page, promptContext(pending)) : h("div");
    element.dataset.key = key;
    // Rich pages, like Muse: on phones a tap on the message shows its actions (desktop shows them on hover).
    if (actionable && (text || item.followThrough)) element.addEventListener("click", event => {
      if (touch.matches && richPagesOn() && !(event.target as Element).closest("a, button, summary, input, [role=button]")) element.classList.toggle("show-actions");
    });
    if (item.ref && item.text && !live.has(item.ref) && revealFrom === 0) live.set(item.ref, { text: item.text, shown: 0, kind: "text" });
    if (item.text !== undefined) patchItem(element, item, resolve);
    if (current) root.replaceChild(element, current); else root.append(element);
  });
  while (root.children.length > items.length) root.lastElementChild!.remove();
  return root;
}

function blockElement(block: Block, resolve: Resolve, pending: boolean, liveTrace = false, editable = false): HTMLElement {
  const kind = block.kind;
  if (kind.type === "userText" && typeof kind.schedule === "string") return scheduleBubble(kind.schedule);
  if (kind.type === "toolStopped" && museMode()) return h("p", { className: "turn agent muted", role: "status", "data-testid": "tool-stopped" }, inLanguage(kind.language as View["language"], () => t("operationStopped")));
  if (kind.type === "userText" && kind.skill) return skillMessage(kind.skill as { name: string; argument: string }, (kind.files as string[] | undefined) ?? [], resolve);
  if (kind.type === "userText") {
    const bubble = userBubble(String(kind.text ?? ""), (kind.files as string[] | undefined) ?? [], resolve, false,
      typeof kind.entry === "number" ? kind.entry : undefined, editable && startsRequest(block), generationLabel(kind));
    if (museMode() && kind.quote && kind.reply) bubble.prepend(sentQuote(kind.quote as { text: string }, kind.reply as MessageRef));
    if (kind.steer === true && promptClarity()) bubble.append(h("div", { className: "queued-status", "data-testid": "steer-received" }, t("steerReceived")));
    return bubble;
  }
  if (kind.type === "thinking") return activity(block, liveTrace);
  if (kind.type === "allowed") return allowedLine(kind.covers as Covers, kind.newest === true);
  if (kind.type === "confirm") {
    const prompt = kind as PromptKind;
    if (prompt.promptKind === "approval") return approvalCard(prompt, promptContext(pending));
    if (prompt.promptKind === "form") return formCard(prompt, promptContext(pending));
    if (prompt.promptKind === "page") return pageHandoffCard(prompt, promptContext(pending));
    return requestCard(block, pending);
  }
  return h("div");
}

const itemsOf = (block: Block) => (block.kind.items as Item[] | undefined) ?? [];
/** Decision 0074: the chat by request. A request starts at the person's (or a scheduled run's) message, or where a follow-through's own step begins.
 * It shows the person's message; once done, one steps row with all its steps, the permission, unlock and form cards answered in it and the unlock line
 * written during it; its other content in order; and the cards for what goes on (follow-throughs, schedules, skills) after its last message. */
/** Decision 0304: the person turned the steps on or off, here or on another device. What was open is put away with the rest. */
function activitySet() {
  if (state.settings?.showActivity !== true) for (const id of state.expanded) if (id.startsWith("steps:")) state.expanded.delete(id);
  if (state.route.name === "chat") renderConversation();
}
/** `every`: with the steps of each request, also where they aren't shown. */
function arrange(view: View, every = false): Block[] {
  const blocks = view.blocks, out: Block[] = [];
  const starts = blocks.flatMap((block, index) => startsRequest(block) || block.kind.run !== undefined ? [index] : []);
  // The view holds the chat's latest entries, so it can start partway through a request: that part is arranged as one too.
  if (blocks.length && starts[0] !== 0) starts.unshift(0);
  starts.forEach((from, n) => {
    // A message just sent from here isn't in the view yet (marked busy here at once): the request that's working is that one, not the last shown.
    const to = starts[n + 1] ?? blocks.length, part = blocks.slice(from, to), working = to === blocks.length && view.busy && !state.optimistic;
    // The last thing the request did: a Host line after it came between requests.
    const done = part.findLastIndex(block => ["thinking", "confirm", "toolStopped"].includes(block.kind.type)
      || block.kind.type === "agentContent" && itemsOf(block).some(item => !item.followThrough && !item.beside && !item.skillNote && !item.skills && !item.phoneCard && !item.combineCard && !item.reviewCard));
    const head = part[0]!.kind.type === "userText" || part[0]!.kind.run === "scheduled" ? part[0] : undefined;
    const traces: Block[] = [], entries: Trace["entries"] = [], body: Block[] = [];
    part.forEach((block, index) => {
      if (block === head || block.kind.type === "run") return;
      const kind = block.kind;
      if (kind.type === "thinking") { traces.push(block); entries.push(...(kind.trace as Trace).entries); return; }
      // Decision 0105 (step 3, 3c): a card answered on this device whose answer waits for the Host, or that says what became of that answer, stays a card.
      if (kind.type === "confirm" && !(kind as PromptKind).promptId && ["approval", "page", "form"].includes(String((kind as PromptKind).promptKind))
        && !(kind as PromptKind).answerWaits && !(kind as PromptKind).answerNote) {
        entries.push({ kind: "card", card: block });
        // Decision 0303: what the person allowed from now on stays where the card was, whether the steps are shown or not.
        const { covers, answer } = kind as PromptKind;
        if (covers && view.allowed && answer === "Always approve") body.push({ id: `allowed:${block.id}`, createdAt: block.createdAt, kind: { type: "allowed", covers } });
        return;
      }
      if (kind.type === "agentContent" && !kind.failure) {
        const items = itemsOf(block), folded = items.filter(item => item.followThrough?.kind === "unlocked" && !item.followThrough.quiet && (working || index < done));
        if (folded.length) {
          entries.push(...folded.map(item => ({ kind: "note", note: item.followThrough })));
          if (folded.length < items.length) body.push({ ...block, kind: { ...kind, items: items.filter(item => !folded.includes(item)) } });
          return;
        }
      }
      body.push(kind.failure && view.language || kind.type === "toolStopped" && view.language ? { ...block, kind: { ...kind, language: view.language } } : block);
    });
    if (head) out.push(head);
    const first = traces[0];
    const language = traces.find(trace => trace.kind.language)?.kind.language ?? view.language;
    // Decision 0302: a request with nothing to list and no remark has no row. Decision 0304: nor has any, unless the person wants to see the steps or a quote led to this one's.
    if (first && !working && (every || state.settings?.showActivity === true || state.expanded.has(`steps:${first.id}`)) && entries.some(entry => entry.invocation) && entries.some(entry => entry.invocation && !entry.invocation.quiet || entry.card || entry.note || entry.said)) {
      out.push({ id: `steps:${first.id}`, createdAt: first.createdAt, kind: { type: "thinking", steps: true, ...language ? { language } : {}, trace: { entries } } });
    }
    const cards = first ? [{ id: `cards:${first.id}`, createdAt: first.createdAt, kind: { type: "cards", traces } }] : [];
    const said = body.findLastIndex(block => block.kind.type === "agentContent" && itemsOf(block).some(item => item.text !== undefined && !item.beside || item.progress !== undefined || item.skills));
    out.push(...body.slice(0, said + 1), ...cards, ...body.slice(said + 1));
  });
  // Allowed again after it was taken back: only the newest line can be in force.
  const later = new Set<string>();
  for (const { kind } of out.toReversed()) if (kind.type === "allowed") { const { action } = kind.covers as Covers; kind.newest = !later.has(action); later.add(action); }
  return out;
}

function stepIcon(outcome: Invocation["outcome"]) {
  if ("running" in outcome) return loader(14);
  return h("span", { className: `step-status ${"failed" in outcome ? "error" : "ok"}` }, icon("failed" in outcome ? "close" : "check", 12));
}

function thoughtFor(duration: number) {
  const seconds = Math.max(1, Math.round(duration));
  if (seconds < 60) return seconds === 1 ? t("thoughtForSecond") : t("thoughtForSeconds", { seconds });
  return t(seconds % 60 === 1 ? "thoughtForMinutesSecond" : "thoughtForMinutes", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
}

/** Decision 0303: what no longer asks since the person said so on a card, and taking it back. */
function allowedLine(covers: Covers, newest: boolean) {
  const { action } = covers, chat = shownId(), holds = newest && state.view?.allowed?.includes(action) === true, name = messageTo(covers);
  const text = spacedLatin(action === "ox.computer.terminal" ? t(holds ? "allowedLineCommands" : "takenBackCommands") : t(holds ? "allowedLine" : "takenBackLine", { name }));
  return h("p", { className: "allowed-line", "data-testid": "allowed-line", "data-holds": holds ? "" : null }, icon("shieldCheck", 14), h("span", {}, text), holds ? h("button", { type: "button", className: "allowed-back", "data-testid": "allowed-back", "aria-label": t("takeBackNamed", { what: whatIsAllowed(covers) }),
    onclick: (event: Event) => { const button = event.currentTarget as HTMLButtonElement; button.disabled = true;
      void takeBack(action).then(() => { if (shownId() === chat) void loadView(); }, error => { button.disabled = false; failed(error); }); } }, t("takeBack")) : null);
}

/** Decision 0302: a finished request's steps: what matters, a line each, in the language of the request. All details are one tap further. */
function requestSteps(block: Block) {
  const { entries } = block.kind.trace as Trace, key = `${block.id}:all`, expanded = state.expanded.has(block.id), all = state.expanded.has(key);
  const listed = entries.filter(entry => entry.card || entry.note || entry.invocation && !entry.invocation.quiet), steps = listed.flatMap(entry => entry.invocation ? [entry.invocation] : []);
  const last = steps.at(-1), preserveFocus = uiPolish() && fingerOnly.matches ? keepComposerFocus : undefined;
  const turn = (id: string) => () => {
    const closing = state.expanded.delete(id);
    if (!closing) state.expanded.add(id);
    const keepLatest = closing && uiPolish() && fingerOnly.matches && atEnd;
    renderConversation();
    if (keepLatest) resyncSoon();
  };
  const toggle = (id: string, open: boolean, testID: string, className: string, ...label: (Node | string | null)[]) => h("button", { type: "button", className, "aria-expanded": String(open), "data-testid": testID,
    onpointerdown: preserveFocus, onmousedown: preserveFocus, onclick: turn(id) }, ...label, icon("chevron", 14));
  const rows = all ? entries.map(entry => traceEntry(entry)) : listed.map(entry => entry.invocation
    ? h("div", { className: "step", "data-testid": "activity-step" }, stepIcon(entry.invocation.outcome), h("div", { className: "step-body" }, h("div", { className: "step-title" }, entry.invocation.label ?? (entry.invocation.purpose || entry.invocation.name))))
    : traceEntry(entry));
  return h("div", { className: "activity", "data-testid": "activity" },
    toggle(block.id, expanded, "activity-toggle", "activity-summary", last && "failed" in last.outcome ? h("span", { className: "step-status error" }, icon("close", 12)) : null,
      h("span", {}, steps.length ? `${t("activity")} · ${steps.length === 1 ? t("step") : t("steps", { count: steps.length })}` : t("activity"))),
    expanded ? h("div", { className: "activity-steps" }, ...rows, toggle(key, all, "activity-all", "activity-summary activity-all", h("span", {}, t("allDetails")))) : null);
}

function activity(block: Block, liveTrace = false) {
  if (block.kind.steps && clearStatus()) return inLanguage(block.kind.language as View["language"], () => requestSteps(block));
  const trace = block.kind.trace as Trace;
  const invocations = trace.entries.flatMap(entry => entry.invocation ? [entry.invocation] : []);
  const running = invocations.filter(invocation => "running" in invocation.outcome);
  const endedInFailure = !!invocations.length && "failed" in invocations.at(-1)!.outcome;
  const expanded = state.expanded.has(block.id);
  if (!invocations.length && !trace.entries.length) return h("div", { hidden: true });
  const working = running.length > 0 || liveTrace;
  const label = running.length ? (running.at(-1)!.purpose || running.at(-1)!.name) : liveTrace ? t("thinking")
    : !invocations.length ? (typeof trace.completedAt === "number" && trace.completedAt > block.createdAt ? thoughtFor(trace.completedAt - block.createdAt) : t("thought"))
    : `${t("activity")} · ${invocations.length === 1 ? t("step") : t("steps", { count: invocations.length })}`;
  const preserveFocus = uiPolish() && fingerOnly.matches ? keepComposerFocus : undefined;
  const toggle = h("button", { type: "button", className: "activity-summary", "aria-expanded": expanded ? "true" : "false", "data-testid": "activity-toggle",
    onpointerdown: preserveFocus, onmousedown: preserveFocus,
    onclick: () => {
      const closing = state.expanded.delete(block.id);
      if (!closing) state.expanded.add(block.id);
      const keepLatest = closing && uiPolish() && fingerOnly.matches && atEnd;
      renderConversation();
      if (keepLatest) resyncSoon();
    } },
    working ? loader(16) : endedInFailure ? h("span", { className: "step-status error" }, icon("close", 12)) : null,
    h("span", { className: working ? "shimmer" : "" }, label), icon("chevron", 14));
  const details = expanded ? h("div", { className: "activity-steps" }, ...trace.entries.map(traceEntry)) : null;
  return h("div", { className: `activity${working ? " running" : ""}`, "data-testid": "activity" }, toggle, details);
}

/** One thing in a request's record, with everything there is to it. */
function traceEntry(entry: Trace["entries"][number]) {
  if (entry.said) return h("div", { className: "step said", "data-testid": "activity-said", "data-search-source": entry.said.source ?? null }, h("span", { className: "step-status card" }, icon("chat", 12)),
    h("div", { className: "step-body" }, h("div", { className: "step-title" }, entry.said.text)));
  if (entry.card) {
    const kind = entry.card.kind as PromptKind, { symbol, title, answer } = answeredCard(kind);
    return h("div", { className: "step", "data-testid": "activity-card" }, h("span", { className: "step-status card" }, icon(symbol, 12)),
      h("div", { className: "step-body" }, h("div", { className: "step-title" }, title, h("span", { className: "step-answer" }, answer)),
        kind.promptKind === "approval" && kind.prompt ? h("div", { className: "step-lines" }, hostText(kind.prompt)) : null));
  }
  if (entry.note) return h("div", { className: "step", "data-testid": "activity-note" }, h("span", { className: "step-status card" }, icon("lock", 12)),
    h("div", { className: "step-body" }, h("div", { className: "step-title" }, followNoteText(entry.note))));
  if (entry.reasoning) return h("div", { className: "step reasoning" }, h("span", { className: "step-name" }, t("reasoning")),
    h("p", { "data-ref": entry.reasoning.ref ?? null }, entry.reasoning.ref && live.has(entry.reasoning.ref) ? live.get(entry.reasoning.ref)!.text.slice(0, live.get(entry.reasoning.ref)!.shown) : entry.reasoning.text));
  const invocation = entry.invocation!;
  const result = Object.values(invocation.outcome)[0]?._0;
  return h("div", { className: "step", "data-testid": "activity-step" }, stepIcon(invocation.outcome),
    h("div", { className: "step-body" },
      h("div", { className: "step-title" }, invocation.purpose || invocation.name, invocation.purpose ? h("span", { className: "step-name" }, invocation.name) : null),
      invocation.args.path ? appPath(invocation.args.path) ? h("span", { className: "step-path" }, invocation.args.path)
        : h("a", { href: fileURL(invocation.args.path), target: "_blank", rel: "noopener noreferrer", className: "file-link step-path" }, invocation.args.path) : null,
      invocation.args.source ? h("details", { className: "code" }, h("summary", {}, t("showCode")), h("pre", {}, h("code", {}, invocation.args.source)),
        typeof result === "string" && result ? h("pre", { className: "result" }, h("code", {}, result)) : null) : null));
}

function requestCard(block: Block, pending: boolean) {
  const kind = block.kind as Kind & PromptKind;
  // Decision 0105 (step 3, 3c): an option, or the person's own answer, waits on this device while the Host is away.
  const chat = state.route.name === "chat" ? state.route.id : null;
  const keeps = (answer: string) => cardKeeps(chat, kind, { answer }) ? "" : null, anyKeeps = kind.options.some(option => keeps(option) !== null) ? "" : null;
  const card = h("div", { className: `request-card${codingAskOn() ? " roomy" : ""}`, "data-testid": kind.promptId ? "pending-choice" : "resolved-choice",
    "data-keeps": kind.promptId ? anyKeeps : null }, h("p", { className: "request-prompt" }, hostText(kind.prompt)));
  if (kind.promptId && pending && state.route.name === "chat" && state.route.id !== null) {
    const id = state.route.id;
    const respond = async (answer: string) => {
      if (museMode() && card.getAttribute("aria-busy") === "true") return;
      if (museMode()) card.setAttribute("aria-busy", "true");
      card.querySelectorAll("button, input").forEach(element => (element as HTMLButtonElement).disabled = true);
      await api(`/api/conversations/${id}/respond`, { method: "POST", json: { promptId: kind.promptId, answer }, waits: true }).catch(error => {
        if (museMode()) card.querySelectorAll("button, input").forEach(element => (element as HTMLButtonElement).disabled = false);
        failed(error);
      });
      if (museMode()) card.setAttribute("aria-busy", "false");
      scheduleView();
    };
    const custom = h("input", { className: "field", placeholder: t("customAnswer"), "aria-label": t("customAnswer"), maxlength: 2000, "data-testid": "choice-custom" });
    card.append(h("div", { className: "request-options" }, ...kind.options.map(option => h("button", { type: "button", className: "button secondary", "data-testid": "choice-option",
      "data-keeps": keeps(option), onclick: () => void respond(option) }, hostText(option)))),
      h("form", { className: "request-custom", onsubmit: (event: Event) => { event.preventDefault(); if (custom.value.trim()) void respond(custom.value.trim()); } },
        custom, h("button", { type: "submit", className: "button primary", "data-keeps": anyKeeps }, t("submit"))));
  } else card.append(h("p", { className: "muted" }, kind.answer !== undefined ? t("answered", { answer: hostText(kind.answer) }) : t("notAnswered")), ...[answerNote(kind) ?? []].flat());
  return card;
}

let filesUploading = false;

async function renderFiles(path: string) {
  const crumbs = path ? path.split("/") : [];
  const titles = new Map(state.conversations.map(item => [String(item.id), chatTitle(item)]));
  const label = (segment: string, index: number) => index === 0 && segment === "conversations" ? t("conversationFiles")
    : crumbs[0] === "conversations" && index === 1 ? titles.get(segment) ?? segment : segment;
  const list = h("div", { className: "file-list", "data-testid": "file-list" });
  if (museMode()) {
    list.setAttribute("aria-busy", "true");
    list.append(h("p", { className: "page-loading", role: "status", "data-testid": "files-loading" }, t("stateLoading")));
  }
  const uploading = museMode() && filesUploading;
  const picker = h("input", { type: "file", multiple: true, hidden: true, disabled: uploading, "data-testid": "upload-input" });
  picker.addEventListener("change", () => { void upload(path, [...picker.files ?? []]); picker.value = ""; });
  main!.replaceChildren(
    topbar(t("files"),
      h("button", { type: "button", className: "button secondary small", ...(museMode() ? { "aria-label": t("newFolder") } : {}), "data-testid": "new-folder", onclick: () => void newFolder(path) }, icon("plus", 16), h("span", { className: "label-text" }, t("newFolder"))),
      h("button", { type: "button", className: "button primary small", disabled: uploading, "aria-busy": uploading ? "true" : null,
        ...(museMode() ? { "aria-label": t(uploading ? "uploading" : "upload") } : {}), "data-testid": "upload", onclick: () => picker.click() },
        icon("upload", 16), h("span", { className: "label-text" }, t(uploading ? "uploading" : "upload")))),
    h("div", { className: "page" },
      crumbs.length ? h("nav", { className: "breadcrumbs", "aria-label": "Breadcrumb" },
        h("a", { href: filesHash("") }, t("files")),
        ...crumbs.flatMap((segment, index) => [icon("chevron", 14), h("a", { href: filesHash(crumbs.slice(0, index + 1).join("/")) }, label(segment, index))])) : null,
      museMode() ? h("p", { className: "muted small", role: "status", "data-testid": "files-file-delete-unavailable" },
        t("filesDeleteUnavailable"), " ", h("a", { href: libraryHash("documents"), "data-testid": "files-library" }, t("museLibrary"))) : null,
      list), picker);
  try {
    const { entries } = await api<{ entries: Entry[] }>(`/api/files?path=${encodeURIComponent(path)}`);
    if (state.route.name !== "files" || state.route.path !== path || museMode() && !list.isConnected) return;
    const sorted = [...entries].sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
    list.replaceChildren(...(sorted.length ? sorted.map(entry => fileRow(entry, path, label)) : [h("p", { className: "empty-list" }, t("emptyFolder"))]));
  } catch (error) {
    if (museMode()) {
      if (state.route.name !== "files" || state.route.path !== path || !list.isConnected) return;
      const missing = error instanceof APIError && error.status === 404;
      const denied = error instanceof APIError && (error.status === 403 || error.code === "permission_denied"
        || /^(EACCES|EPERM):/.test(error.message) || error.message === "Symbolic links in Profile storage are not followed");
      list.replaceChildren(h("div", { className: "files-read-error" },
        h("p", { className: "form-error", role: "alert" }, t(missing ? "filesFolderUnavailable" : denied ? "filesFolderDenied" : "museReadFailed")),
        h("button", { type: "button", className: "button secondary", "data-testid": "files-retry", onclick: () => void renderFiles(path) }, t("museRetry")),
        missing || denied ? h("a", { href: filesHash(""), className: "button secondary", "data-testid": "files-return" }, t("files")) : null));
    } else list.replaceChildren(h("p", { className: "form-error" }, error instanceof Error ? error.message : String(error)));
  } finally { list.removeAttribute("aria-busy"); }
}

function fileThumb(entry: Entry) {
  const tile = h("span", { className: "file-thumb", "data-testid": "file-thumb" });
  if (entry.kind === "directory") tile.append(icon("folder"));
  else if (imageExtensions.test(entry.name) && entry.size <= thumbnailLimit) {
    const image = h("img", { loading: "lazy", decoding: "async", alt: "", src: fileURL(entry.path) });
    image.addEventListener("error", () => image.replaceWith(icon("image")), { once: true });
    tile.append(image);
  } else tile.append(icon(fileIcon(entry.path)));
  return tile;
}

function fileRow(entry: Entry, parent: string, label: (segment: string, index: number) => string) {
  const depth = parent ? parent.split("/").length : 0;
  const name = label(entry.name, depth);
  const fileName = h("span", { className: "file-name", translate: uiPolish() ? "no" : null }, name);
  const main = entry.kind === "directory"
    ? h("a", { href: filesHash(entry.path), className: "file-main", "data-testid": "file-row" }, fileThumb(entry), h("span", { className: "file-text" }, fileName))
    : h("a", { href: fileURL(entry.path), target: "_blank", rel: "noopener noreferrer", className: "file-main", "data-testid": "file-row" }, fileThumb(entry),
      h("span", { className: "file-text" }, fileName, h("span", { className: "file-meta" }, `${size(entry.size)} · ${relativeTime(entry.modified)}`)));
  const managed = entry.kind === "directory" && /^conversations(\/\d+)?$/.test(entry.path);
  const actions = managed ? h("span", { className: "icon-spacer" }) : h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${entry.name}`, title: t("moreOptions"),
    "aria-haspopup": "menu", "data-testid": "file-menu", onclick: (event: Event) => fileMenu(entry, parent, event.currentTarget as HTMLElement) }, icon("more"));
  return h("div", { className: "file-row" }, main, actions);
}

function fileMenu(entry: Entry, parent: string, anchor: HTMLElement) {
  const managed = /^conversations(\/\d+)?$/.test(entry.path);
  const current = () => state.route.name === "files" && state.route.path === parent && anchor.isConnected;
  menu(anchor, [
    ...(entry.kind === "file" ? [{ label: t("open"), icon: "file" as const, testID: "menu-open", run: () => openFile(entry.path) },
      { label: t("download"), icon: "download" as const, testID: "menu-download", run: () => saveFile(entry.path) }] : []),
    ...(managed ? [] : [{ label: t("move"), icon: "forward" as const, testID: "menu-move", run: async () => {
      const target = await ask({ title: t("move"), ...(museMode() ? { message: t("fileMoveScope", { path: entry.path }) } : {}),
        input: { value: entry.path, label: t("movePrompt") }, confirm: t("save") });
      if (museMode() && !current()) return;
      if (target && normalize(target) !== entry.path) await api("/api/files/move", { method: "POST", json: { from: entry.path, to: normalize(target) } })
        .then(() => { if (!museMode() || current()) void renderFiles(parent); }, failed);
    } }, ...(!museMode() ? [{ label: t("delete"), icon: "trash" as const, destructive: true, testID: "menu-delete", run: async () => {
      if (museMode()) { failed(new Error(t("libraryFileDeleteUnavailable"))); return; }
      anchor.classList.add("file-delete-opener");
      if (await ask({ title: t("deleteFile", { name: entry.name }), message: t("deleteFileBody"), confirm: t("delete"), destructive: true,
        testID: "file-delete-confirm", opener: anchor }) !== "confirm") return;
      if (museMode()) { failed(new Error(t("libraryFileDeleteUnavailable"))); return; }
      await api(`/api/files?path=${encodeURIComponent(entry.path)}`, { method: "DELETE" }).then(async () => {
        await renderFiles(parent);
        if (state.route.name === "files" && state.route.path === parent) main?.querySelector<HTMLButtonElement>('[data-testid="new-folder"]')?.focus({ preventScroll: true });
      }, failed);
    } }] : [])]),
  ]);
}

async function newFolder(parent: string) {
  const caller = main?.querySelector('[data-testid="file-list"]');
  const current = () => state.route.name === "files" && state.route.path === parent && !!caller?.isConnected;
  const name = await ask({ title: t("newFolder"), ...(museMode() ? { message: t("fileFolderScope", { path: parent || t("files") }) } : {}),
    input: { value: "", label: t("folderName") }, confirm: t("save") });
  if (museMode() && !current()) return;
  if (!name?.trim()) return;
  await api("/api/files/folder", { method: "POST", json: { path: normalize(`${parent}/${name.trim()}`) } })
    .then(() => { if (!museMode() || current()) void renderFiles(parent); }, failed);
}

async function upload(parent: string, files: File[]) {
  const muse = museMode(), opener = document.activeElement;
  if (muse && filesUploading) return;
  if (muse) {
    filesUploading = true;
    for (const control of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('[data-testid="upload"],[data-testid="upload-input"]')) control.disabled = true;
    const button = document.querySelector('[data-testid="upload"]');
    button?.setAttribute("aria-busy", "true");
    button?.setAttribute("aria-label", t("uploading"));
    const label = button?.querySelector(".label-text");
    if (label) label.textContent = t("uploading");
  }
  const failure = (error: unknown) => {
    failed(error, muse ? t("filesUploadUnknown") : undefined);
    return muse && (!(error instanceof APIError) || error.status === 408 || error.status >= 500);
  };
  try {
    for (const file of files) {
      const path = normalize(`${parent}/${file.name}`);
      const put = (overwrite: boolean) => api(`/api/files/content?path=${encodeURIComponent(path)}${overwrite ? "&overwrite=1" : ""}`, { method: "PUT", body: file });
      try { await put(false); }
      catch (error) {
        if (error instanceof APIError && error.status === 409 && await ask({ title: t("overwriteTitle", { name: file.name }), message: muse ? `${path}\n\n${t("overwriteBody")}` : t("overwriteBody"), confirm: t("replace") }) === "confirm") {
          try { await put(true); } catch (error) { if (failure(error)) break; }
        } else if (!(error instanceof APIError && error.status === 409) && failure(error)) break;
      }
    }
  } finally {
    if (muse) filesUploading = false;
    if (state.route.name === "files" && state.route.path === parent) {
      const restore = muse && (document.activeElement === opener || document.activeElement === document.body);
      await renderFiles(parent);
      if (restore) returnFocus(opener);
    }
  }
}

let settingsReplace = false;

/** Decision 0305: Settings closes where it is. WebKit keeps no history for a page an app puts in from its copy, and going back does nothing there. */
function closeSettingsHere() {
  history.replaceState(null, "", hashFor(state.route));
  closeSettings();
  syncAutomaticAgentPanel();
  updateComposer();
}
/** One step back, which closes Settings; should nothing come of it, `otherwise` does. */
function stepBack(otherwise: () => void) {
  const shown = document.querySelector<HTMLDialogElement>("dialog.settings-dialog[open]");
  history.back();
  setTimeout(() => { if (shown?.open) otherwise(); }, 400);
}

function leaveSettings(then: () => void) {
  if (!settingsOpen()) { then(); return; }
  if (settingsReplace || offlineShell()) { closeSettingsHere(); then(); return; }
  const leave = () => {
    window.removeEventListener("popstate", leave);
    if (settingsLocation()) history.replaceState(null, "", hashFor(state.route));
    closeSettings();
    then();
  };
  window.addEventListener("popstate", leave);
  stepBack(leave);
}

function hashFor(route: Route) {
  if (museMode()) return routeHash(route);
  if (route.name === "chat") return route.id === null ? "#/" : `#/c/${route.id}`;
  if (route.name === "files") return filesHash(route.path);
  if (route.name === "list") return "#/";
  if (route.name === "automations") return routeHash(route);
  return `#/${route.name}`;
}

function settingsLocation() {
  const [path, query, extra] = location.hash.replace(/^#\/?/, "").split("?");
  const [name, tab] = path!.split("/");
  if (name !== "settings") return null;
  if (query !== undefined) {
    const params = new URLSearchParams(query);
    const review = extra === undefined ? query : "";
    if (state.settings?.features?.signOutReview && path === "settings") return { tab: null, review };
    if (state.settings?.features?.storeSettings && path === "settings/secrets") return { tab: "secrets" as const, review };
    if (state.settings?.features?.dataSettings && path === "settings/data") return { tab: "data" as const, review };
    if (state.settings?.features?.setupSettings && (tab === "about" || tab === "repositories" || tab === "profile" || tab === "connections")
      && path === "settings/" + tab) return { tab, review } as const;
    if (state.settings?.features?.accessPanels && (tab === "security" || tab === "permissions") && path === "settings/"+tab)
      return { tab, review } as const;
    if (state.settings?.features?.connectorSettings && path === "settings/services" && extra === undefined && query === "review=advanced")
      return { tab: "services" as const, advanced: true };
    const connector = params.get("connector");
    if (state.settings?.features?.chatSettings && tab === "services" && connector && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(connector)) {
      const setup = state.settings.features.nativeConnectorReview === true && path === "settings/services" &&
        extra === undefined && params.size === 2 && params.get("review") === "setup";
      if (params.size === 1 || setup) return { tab: "services" as const, connector, setup };
    }
    const provider = params.get("provider"), connection = params.get("connection");
    if (state.settings?.features?.chatSettings && tab === "models" && provider && params.size === (connection ? 2 : 1)
      && state.settings.providers.some(row => row.id === provider && (!connection || row.connectionId === connection))) {
      return { tab: "models" as const, provider, connection: connection ?? undefined };
    }
    return { tab: null };
  }
  const allowed = museMode() ? [...settingsTabs, ...museSettingsTabs, ...state.settings?.features?.richPages ? richSettingsTabs : []] : settingsTabs;
  if (tab === "skills" && !(allowed as string[]).includes(tab)) return { tab: "profile" as SettingsTab };
  return { tab: (allowed as string[]).includes(tab ?? "") ? tab as SettingsTab : null };
}

type PairingState = { paired: boolean; device: Device | null; localEntry?: boolean; nativeApps?: boolean; host?: { connectionId: string } };
const signOutSession = () => api<PairingState>("/api/session", {
  live: true, probe: true, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
});
let leavingWorkspace: Promise<void> | undefined;
function showSignedOut(session?: PairingState) {
  if (leavingWorkspace) return leavingWorkspace;
  const connection = state.settings?.profile.id;
  state.paired = false;
  forgetSpeech();
  events?.close();
  localEntry = false;
  closeSettings(false);
  clearSignOutCheck();
  closeTalk();
  closeMuseSearch(); clearSearchAnchor();
  retireWorkspaceViews();
  document.title = originalTitle;
  retireQuotePreview(); clearMessageActions(); replySends.clear(); state.replyDrafts.clear(); state.editBackup = null;
  storeReplyProofs();
  clearTimeout(listTimer); clearTimeout(viewTimer);
  conversationsRequest++; conversationsLoaded = false;
  state.route = { name: "chat", id: null };
  state.view = null; viewCache.clear(); state.conversations = []; state.mainChatID = null;
  state.editing = null; state.optimistic = null; state.unconfirmedSends.clear(); state.pendingServices = [];
  state.draftModel = null; state.untouchedSpaceStarter = false;
  state.drafts.clear(); state.attachmentDrafts.clear(); state.attachments = [];
  history.replaceState(null, "", "#/");
  app.replaceChildren(h("main", { className: "pair-page" },
    h("div", { className: "empty-state", role: "status", "data-testid": "signout-cleanup" }, loader(24), t("signOutCleanup"))));
  leavingWorkspace = forgetHost().then(async () => {
    const result = session ?? await signOutSession();
    if (state.paired) return;
    if (!connection || result.host?.connectionId !== connection || result.paired !== false || result.device !== null)
      throw new Error(t("signOutUnknown"));
    localEntry = result.localEntry === true;
    pairAppHint = result.nativeApps === true;
  }).finally(() => {
    leavingWorkspace = undefined;
    if (!state.paired) renderPairing();
  }).catch(failed);
  return leavingWorkspace;
}

async function clearForSignOut() {
  const ready = () => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog.settings-dialog[open]");
    return !!dialog && !dialog.inert && !document.documentElement.inert && attentionReady() && !readOnly() &&
      !monitor.troubled && !hostAway() && !offlineStart() && !waitingForHost && !leavingForLive && !pendingCopyRemovals &&
      !writingToHost() && !state.editing && !state.optimistic && !state.view?.pendingPrompt && !state.view?.queued?.length && !keepingNow &&
      !state.unconfirmedSends.size && !replySends.size && !changingModels.size && !state.pendingServices.length &&
      !state.draftModels.size && !unsentWork() && !flushing && !sendingQueued && !readQueue().length &&
      !editsWaiting() && !editsAsking() && !refreshBusy(dialog) && !document.querySelector(".menu,.talk-strip,.composer.dropping") &&
      !!state.settings?.features?.signOutReview && !pendingSettingsVerification(state.settings);
  };
  if (!ready()) return false;
  const shell = nativeShell();
  await editsReady();
  if (!await editsClearForSignOut()) return false;
  if (continuity() && waitingStore()) await changeWaiting();
  if (shell?.previewWorkspace && await shell.signOutReady?.() !== true) return false;
  return ready();
}

const settingsHost: SettingsHost = {
  navigation: navigationSwitches,
  currentDevice: () => state.paired && !offlineStart() && !hostAway() && !readOnly() ? state.deviceID : undefined,
  changeLanguage: value => {
    const settings = state.settings;
    if (!settings || !state.deviceID || settings.contentEpoch === undefined) return false;
    return !!nativeAppearance({ profile: settings.profile.id, epoch: settings.contentEpoch, device: state.deviceID },
      { field: "language", before: languagePreference, value });
  },
  shortcuts: () => void shortcuts(),
  reviewAvailable: () => state.personal?.available === true && state.review?.available === true,
  automationsAvailable: () => state.personal?.available === true && state.watches?.available === true,
  settings: () => state.settings,
  apply: (value, defaultChanged) => {
    state.settings = value;
    setContentEpoch(value.contentEpoch);
    main?.querySelector(".workspace-context-bar")?.replaceWith(workspaceContext());
    if (defaultChanged && value.modelConnections && richPagesOn()) refreshDiscovery();
    if (!value.modelConnections && (defaultChanged || !offered(value, state.draftModel))) state.draftModel = value.defaultModel;
    renderSidebar();
    renderConversationHeader();
    updateComposer();
  },
  modelSelect: (current, onchange, testID) => modelSelect(current, false, onchange, testID),
  show: tab => { history.replaceState(null, "", tab ? `#/settings/${tab}` : "#/settings"); openSettings(settingsHost, tab); },
  close: () => { if (settingsReplace || offlineShell()) closeSettingsHere(); else stepBack(closeSettingsHere); },
  openHost: async (address, live = () => true) => {
    const pending = () => transferring() || changingModels.size > 0 || pendingFeedGeneration();
    if (!live()) return;
    if (pending()) { failed(new Error(t("hostSwitchPending"))); return; }
    if (unsentWork() && await ask({ title: t("hostSwitchDraftTitle"), message: t("hostSwitchDraftBody"), confirm: t("hostSwitchLeave"),
      cancel: t("hostSwitchStay") }) !== "confirm") return;
    if (!live()) return;
    if (pending()) { failed(new Error(t("hostSwitchPending"))); return; }
    location.assign(address);
  },
  openPage: id => leaveSettings(() => openViewer(id)),
  presentPage: id => openViewer(id, undefined, document.querySelector<HTMLElement>('[data-testid="settings"]') ?? document.body),
  importConversation: file => void importPackage(file),
  // Decision 0062 (N16): archived chats, newest activity first.
  archivedChats: () => appShell() ? {
    list: async () => (await api<{ items: Summary[] }>("/api/conversations")).items.filter(item => item.archived)
      .map(({ id, title, createdAt, lastActivity }) => ({ id, title, createdAt, lastActivity }))
      .sort((a, b) => (b.lastActivity ?? b.createdAt) - (a.lastActivity ?? a.createdAt)),
    open: id => leaveSettings(() => go(`#/c/${id}`)),
    unarchive: async (id, checked) => {
      if (checked) await checked();
      else await api(`/api/conversations/${id}`, { method: "PATCH", json: { archived: false } });
      toast(t("appUnarchived")); scheduleList();
    },
    remove: async (id, checked) => {
      if (!await formDialog({ title: t("appDeleteSideTitle"), message: t("appDeleteSideBody"), confirm: t("delete"), destructive: true, testID: "dialog",
        submit: checked ?? (async () => { await api(`/api/conversations/${id}`, { method: "DELETE" }); }) })) return false;
      viewCache.delete(id);
      leftChat(id);
      toast(t("appDeleted"));
      return true;
    },
  } : null,
  startConversation: domain => leaveSettings(() => {
    if (!state.pendingServices.includes(domain)) state.pendingServices = [...state.pendingServices, domain];
    if (state.route.name === "chat" && state.route.id === null && main?.querySelector(".composer")) { renderServiceChips(); updateComposer(); }
    else go("#/");
  }),
  clearForSignOut,
  checkedSignOut: async (scope, checkOnly) => {
    if (!checkOnly) {
      const result = await api<{ revoked: boolean }>("/api/settings/sign-out", {
        method: "POST", json: { scope, confirm: true }, redirect: "error", signal: AbortSignal.timeout(12_000),
      });
      if (result?.revoked !== true) throw new Error(t("signOutUnknown"));
    }
    const current = await signOutSession();
    if (current.host?.connectionId !== scope.connection || current.paired !== false && (current.paired !== true || current.device?.id !== scope.device))
      throw new Error(t("signOutUnknown"));
    if (current.paired) return false;
    if (current.device !== null) throw new Error(t("signOutUnknown"));
    if (!state.paired) return true;
    if (state.settings?.profile.id !== scope.connection || state.deviceID !== scope.device || state.settings.contentEpoch !== scope.epoch)
      throw new Error(t("settingsCallerChanged"));
    await showSignedOut(current);
    return true;
  },
  signOut: async () => {
    await api("/api/logout", { method: "POST" });
    await forgetHost();
    closeSettings();
    state.paired = false;
    events?.close();
    renderPairing();
  },
};

let linkedCode = "";
let localWorkspaceGrant = "";
let firstRunPresentation: ReturnType<typeof firstRun>;
class LocalWorkspaceError extends Error {
  constructor(cause: unknown) { super(t("localWorkspaceFailed"), { cause }); }
}

function canonicalHash() {
  const local = /^#\/local-workspace\/([a-f0-9]{64})(?:\/(home))?$/.exec(location.hash);
  if (local) { localWorkspaceGrant = local[1]!; history.replaceState(null, "", local[2] ? "#/home" : "#/"); }
  const pairing = /^#\/pair\/([A-Za-z0-9-]{4,16})(?:\?host=[A-Za-z0-9-]+&ca=[a-f0-9]{64})?$/.exec(location.hash);
  if (pairing) { linkedCode = pairing[1]!.toUpperCase(); history.replaceState(null, "", "#/"); }
  if (/^#\/?(?:skills|settings\/personalization)\/?$/.test(location.hash)) history.replaceState(null, "", "#/settings/profile");
  // Rich pages have their own Settings → Skills section; otherwise it stays part of Profile.
  if (/^#\/?settings\/skills\/?$/.test(location.hash) && state.settings && !(museMode() && state.settings.features?.richPages)) history.replaceState(null, "", "#/settings/profile");
  if (/^#\/?services\/?$/.test(location.hash)) history.replaceState(null, "", "#/settings/services");
  return !!pairing;
}

/** Decision 0082 (12b): a tap on a Remind me instead notification opens #/reminder/<todo>: its check is asked for once in its chat, which opens. */
function openPhoneReminder() {
  const match = /^#\/reminder\/([0-9a-f-]{36})$/i.exec(location.hash);
  if (!match || !state.paired || !state.settings?.features?.phone) return false;
  history.replaceState(null, "", "#/main");
  // A chat still working gets the check when it's done (the Host waits for it); the note says so.
  void api<{ conversation: number; sent: boolean; waiting?: boolean }>(`/api/phone/reminders/${match[1]}/run`, { method: "POST", json: {} })
    .then(result => { go(`#/c/${result.conversation}`); if (result.waiting) toast(t("phoneReminderWaiting")); },
      () => { toast(t("phoneReminderGone"), "error"); go("#/main", true); });
  return true;
}

function openMuseInbox() {
  const match = /^#\/inbox(?:\/([^/]+))?\/?$/.exec(location.hash);
  if (!museMode() || !state.paired || !match) return false;
  if (settingsOpen()) closeSettings();
  history.replaceState(null, "", routeHash(state.route));
  museHost.openAgent("activity");
  if (match[1]) museHost.openNotice(match[1]);
  return true;
}

/** Decision 0295: "#/schedules/<id>" opens that task's form over the list. Edit in the native apps comes here. */
async function changeTask(id: string) {
  const task = (await loadSchedules()).find(schedule => schedule.id === id);
  if (state.route.name !== "schedules") return;
  if (!task) { toast(t("todoUnavailable")); return; }
  if (await editSchedule(task, true) && state.route.name === "schedules") renderMain();
}

/** Decision 0313: inside the Mac app's own window, a link to what that window draws itself goes back to it, and this page stays as it is. */
function handedBack() {
  const part = nativeShell()?.part, path = location.hash.replace(/^#\/?/, "");
  if (!part || !state.paired || !part.has(path)) return false;
  history.replaceState(null, "", routeHash(state.route));
  closeDrawer();
  part.open(path);
  return true;
}

function route() {
  if (handedBack()) return;
  if (museMode()) { closeMessageMenus(); retireQuotePreview(); }
  closeMuseSearch();
  if (searchAnchor && searchAnchor.hash !== location.hash) clearSearchAnchor();
  attentionEpoch++;
  const file = fileLocation();
  if (file !== null) {
    history.replaceState(null, "", routeHash(state.route));
    if (state.paired && file) openFile(file);
    return;
  }
  const linked = canonicalHash();
  if (localWorkspaceGrant) { void start().catch(startFailed); return; }
  if (openMuseInbox()) return;
  if (openPhoneReminder()) return;
  const target = settingsLocation();
  if (target) {
    closeTalk();
    if (localSpeech()) cancelDictation();
    if (!state.paired) return;
    if (!app.querySelector(".shell")) { settingsReplace = true; state.route = { name: "chat", id: null }; renderShell(); }
    else if (!settingsOpen()) settingsReplace = false;
    else if (target.review !== undefined || target.advanced || target.setup) settingsReplace = true;
    closeDrawer();
    if (!target.tab && wide.matches) history.replaceState(null, "", "#/settings/general");
    if (target.connector) showConnector(target.connector, target.setup);
    if (target.advanced) showAdvancedServices();
    if (target.provider) focusModelConnection(target.connection, target.provider);
    openSettings(settingsHost, target.tab, target.review);
    return;
  }
  if (settingsOpen()) {
    const next = parseRoute();
    const returning = JSON.stringify(next) === JSON.stringify(state.route);
    const covered = !returning && nativeShell()?.platform === "ios" && nativeSpaceHandoff();
    closeSettings(!covered);
    if (returning) { syncAutomaticAgentPanel(); updateComposer(); return; }
  }
  const previous = state.route;
  if (museMode() && previous.name === "chat") state.attachmentDrafts.set(draftKey(previous), state.attachments);
  state.route = parseRoute();
  showingChat(state.route.name === "chat" ? state.route.id : null);
  if (!state.paired) { if (linked) renderPairing(); return; }
  if (state.route.name === "list") {
    syncAutomaticAgentPanel();
    state.route = previous.name === "list" ? { name: "chat", id: null } : previous;
    history.replaceState(null, "", previous.name === "chat" && previous.id !== null ? `#/c/${previous.id}` : "#/");
    if (!app.querySelector(".shell")) renderShell();
    openDrawer();
    return;
  }
  if (!keepDrawer) closeDrawer();
  const here = (id: number | null) => state.route.name === "chat" && state.route.id === id;
  if (temporaryID !== null && !here(temporaryID)) discardTemporary();
  if (!here(null) || state.route.name === "chat" && state.route.main) state.temporaryDraft = false;
  syncAutomaticAgentPanel();
  parkAgent();
  if (state.editing && !here(state.editing.conversation)) {
    const backup = state.editBackup;
    if (museMode() && backup) {
      state.drafts.set(String(backup.conversation), backup.text); state.attachmentDrafts.set(String(backup.conversation), backup.attachments);
      if (backup.reply) state.replyDrafts.set(String(backup.conversation), backup.reply);
      state.editBackup = null;
    } else state.drafts.delete(String(state.editing.conversation));
    state.editing = null;
  }
  if (!app.querySelector(".shell")) { renderShell(); return; }
  const layout = switchWorkbench(previous);
  const sameChat = previous.name === "chat" && state.route.name === "chat" && previous.id === state.route.id
    && previous.main === state.route.main && JSON.stringify(previous.space) === JSON.stringify(state.route.space)
    && JSON.stringify(previous.discussion) === JSON.stringify(state.route.discussion) && !!main?.querySelector(".composer");
  if (state.route.name === "chat") {
    const id = state.route.id;
    if (id === null) { if (!sameChat) state.view = null; }
    else if (state.view?.summary.id !== id) state.view = viewCache.get(id) ?? null;
  } else state.view = null;
  if (!sameChat) {
    if (anchor && anchor.id !== shownId()) anchor = null;
    resetLive(state.route.name === "chat" ? state.route.id : null);
    state.attachments = museMode() && state.route.name === "chat" ? state.attachmentDrafts.get(draftKey()) ?? []
      : previous.name === "chat" && state.route.name === "chat" && previous.id === null ? state.attachments : [];
    if (layout === "context") { clearChatView(); renderChat(); }
    else if (layout !== "restored") renderMain();
    if (state.route.name === "chat" && state.route.id !== null && state.view) void loadView();
    if (appShell() && main) {
      main.classList.remove("app-enter");
      if (!reducedMotion.matches && !(uiPolish() && finePointer.matches)) {
        void main.offsetWidth;
        main.classList.add("app-enter");
      }
    }
  }
  renderSidebar();
}

// Decision 0294: a photo taken while the system closed this app's page goes to the chat that opened in its place, once the Host can take it or it can wait here for it.
if (window.top === window && nativeShell()?.pick) Object.defineProperty(window, "openoxTakePicks", { writable: false, configurable: false, value: async (files: NativeFile[], stored: { target: string; answer: string }[] = []) => {
  const native = nativeShell()!, chat = shownKey();
  while (chat !== null && shownKey() === chat && state.paired && !readOnly()) {
    if (composerRefs && (!hostAway() && !offlineStart() || keepingFiles())) {
      // Uploaded before its page could say so: it joins its own chat's message.
      for (const { target, answer } of stored) {
        const id = /^\/api\/conversations\/(\d+)\/attachments\?/.exec(target)?.[1];
        let file: Entry | undefined;
        try { file = JSON.parse(answer) as Entry; } catch {}
        if (!id || typeof file?.path !== "string" || typeof file.name !== "string") continue;
        const list = id === chat ? state.attachments : state.attachmentDrafts.get(id) ?? [];
        list.push({ path: file.path, name: file.name });
        state.attachmentDrafts.set(id, list);
      }
      updateComposer();
      if (files.length) void attachPicked(native, files);
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
} });
// Decision 0105 (1c): the iPhone app asks for the copy to be written before it goes into the background (it waits for the answer).
Object.defineProperty(window, "openoxKeepCopy", { value: () => keepCopyNow(), writable: false, configurable: false });
if (window.top === window && nativeShell()?.previewWorkspace) {
  Object.defineProperty(window, "openoxKeepMessage", { value: keepNativeMessage, writable: false, configurable: false });
  Object.defineProperty(window, "openoxSideChatReady", { value: sideChatReady, writable: false, configurable: false });
  Object.defineProperty(window, "openoxRerunReady", { value: (input: Parameters<typeof sideChatReady>[0]) =>
    state.settings?.features?.nativeReruns === true && sideChatReady(input), writable: false, configurable: false });
  Object.defineProperty(window, "openoxFinishSideChat", { value: finishSideChat, writable: false, configurable: false });
  if (nativeShell()?.savedChat === true && offlineShell()) {
    Object.defineProperty(window, "openoxSavedChat", { value: savedNativeChat, writable: false, configurable: false });
  }
  if (nativeShell()?.platform === "macos" && nativeShell()?.nativeMain === true) {
    Object.defineProperty(window, "openoxReleaseWorkspace", { value: releaseForNative(), writable: false, configurable: false });
  } else {
    Object.defineProperty(window, "openoxPreviewChat", { value: nativeChatEntry, writable: false, configurable: false });
    Object.defineProperty(window, "openoxWorkspaceAppearance", { value: nativeAppearance, writable: false, configurable: false });
  }
  if (nativeShell()?.hostSwitch === true) {
    Object.defineProperty(window, "openoxHostSwitch", { value: releaseForHostSwitch(), writable: false, configurable: false });
  }
}

onUnauthorized(() => { if (state.paired) {
  if (state.settings?.features?.signOutReview) {
    void showSignedOut();
    return;
  }
  closeTalk();
  document.title = originalTitle;
  // Decision 0081: a device the Host no longer knows keeps nothing of it.
  void forgetHost();
  retireQuotePreview(); clearMessageActions(); replySends.clear(); state.replyDrafts.clear(); state.editBackup = null; storeReplyProofs();
  if (museMode()) closeSettings();
  state.paired = false; renderPairing();
} });

async function start() {
  canonicalHash();
  applyTheme();
  if (openingPanel?.isConnected) {
    openingPanel.querySelector("p")!.textContent = t("localWorkspaceOpening");
    openingPanel.querySelector("button")!.textContent = t("museRetry");
    openingPanel.querySelector("form")!.onsubmit = event => { event.preventDefault(); location.reload(); };
  }
  // Decision 0081: the Host's one-file page opens this device's copy, read-only, while the Host can't be reached. Decision 0105 (1c): the apps open it at
  // once instead, and it goes live in place as any page opening from the copy does; only a page that knows its build, so a newer Host's is noticed (0060).
  savedOpening = offlineShell() && nativeShell()?.opening === true;
  if (offlineShell() && !savedOpening && !await openCopy()) { renderNoCopy(); return; }
  // Decision 0105: with fast opening, a page with this device's copy shows it at once, and the Host's state in place when it answers.
  // Not for a pairing link: the copy may be an earlier workspace's at this address, and the code would be lost.
  const previewing = (savedOpening || !offlineShell()) && !localWorkspaceGrant && !linkedCode && !onPhone() && (!savedOpening || buildNamed()) && await previewCopy();
  // The saved page with nothing to show from: the app opens the Host as before.
  if (savedOpening && !previewing) { nativeShell()?.openingFailed?.(); return; }
  // Decision 0107 (2b-4): a copy 30 days without the Host isn't shown (opening from it checked); a page the Host itself served has just reached it.
  // From the first moment, the Host is known to be away: what fails while the copy loads stays quiet.
  if (offlineStart()) monitor.startedAway();
  const local = localWorkspaceGrant;
  if (local) {
    localWorkspaceGrant = "";
    const muse = museMode();
    if (muse) {
      if (state.route.name === "chat") state.attachmentDrafts.set(draftKey(), state.attachments);
      firstRunPresentation?.retire(); firstRunPresentation = undefined;
      closeSettings();
    }
    events?.close();
    const opening = h("p", { className: "muted", role: "status", ...(muse ? { tabIndex: -1, "data-testid": "local-workspace-opening" } : {}) }, t("localWorkspaceOpeningBody"));
    app.replaceChildren(h("main", { className: "pair-page" }, h("div", { className: "pair-card" },
      h("h1", {}, t("localWorkspaceOpening")), opening)));
    if (muse) opening.focus({ preventScroll: true });
    try {
      await api("/api/local-workspace", { method: "POST", json: { grant: local, name: t("localBrowserName") }, signal: AbortSignal.timeout(10000) });
    } catch (error) {
      throw new LocalWorkspaceError(error);
    }
  }
  const session = await api<{ paired: boolean; device: Device | null; localEntry?: boolean; hostConsole?: boolean; nativeApps?: boolean; readOnly?: ReadOnly;
    changes?: { log: string; seq: number } }>("/api/session").catch(error => {
    if (local) throw new LocalWorkspaceError(error);
    throw error;
  });
  if (local && !session.paired) throw new LocalWorkspaceError("The browser did not retain its authorized session.");
  state.paired = session.paired;
  setReadOnly(session.paired ? session.readOnly ?? null : null);
  localEntry = session.localEntry === true;
  pairAppHint = session.nativeApps === true;
  document.documentElement.toggleAttribute("data-reach-steps", session.nativeApps === true);
  hostConsole.available = session.hostConsole === true;
  // Decision 0081: a device the Host doesn't know (revoked while it was closed, or never paired) keeps nothing of it.
  if (!session.paired) { void forgetHost(); renderPairing(); return; }
  linkedCode = "";
  state.deviceID = session.device?.id ?? "";
  // Decision 0105 (2a): everything the start reads comes after this session, so the first stream asks what changed since its number (a session from the
  // copy is old: that start reads everything again once the Host answers).
  feedCursor = !previewing && !offlineStart() ? session.changes : undefined;
  feedMissed = missedReads();
  const file = fileLocation();
  if (file !== null) history.replaceState(null, "", "#/");
  state.route = parseRoute();
  // Decision 0105: opening from the copy, nothing waits for the Host; its open pages and media come once it answers.
  await Promise.all([loadSettings(), loadConversations().catch(() => {}), ...previewing ? [] : [refreshOpenPages(), loadMedia()]]);
  if (previewing) {
    startPreview();
    // What only the Host has comes when it can, with nothing waiting for it: its open pages, and the media that offers the microphone.
    void refreshOpenPages().catch(() => {});
    void loadMedia().then(() => composerRefs?.addMic());
  }
  if (museMode()) { await loadMainChat(); state.route = parseRoute(); }
  // Decision 0081: with the settings read, the pill shows before the first page does, and the app's check names why the Host can't be reached.
  if (offlineStart()) {
    drawConnection();
    void checkHost().then(check => heardBack(check));
  }
  if (local && museMode()) state.attachments = state.route.name === "chat" ? state.attachmentDrafts.get(draftKey()) ?? [] : [];
  const drawer = state.route.name === "list";
  if (drawer) { state.route = { name: "chat", id: null }; history.replaceState(null, "", "#/"); }
  automaticAgentPanel = !drawer && file === null && !settingsLocation() && wantsAutomaticAgentPanel();
  state.agent = automaticAgentPanel ? "activity" : null;
  renderShell();
  if (readOnly()) drawConnection();
  if (museMode()) void loadPinnedSpaces();
  void loadPersonalState().catch(failed);
  if (drawer) openDrawer();
  const settings = settingsLocation();
  if (settings) {
    settingsReplace = true;
    if (!settings.tab && wide.matches) history.replaceState(null, "", "#/settings/general");
    if (settings.connector) showConnector(settings.connector, settings.setup);
    if (settings.advanced) showAdvancedServices();
    if (settings.provider) focusModelConnection(settings.connection, settings.provider);
    openSettings(settingsHost, settings.tab, settings.review);
  }
  if (file) openFile(file);
  connectEvents();
  watchDrops();
  watchNotificationClicks(hash => go(hash));
  openMuseInbox();
  openPhoneReminder();
  if (!previewing) void syncPush().catch(() => {});
  // Decision 0085: the away chat's page has nothing to introduce; the computer's own workspace did that.
  // Decision 0313: nor does a page inside the Mac app's own window.
  const part = nativeShell()?.part;
  if (!document.querySelector("dialog[open]") && state.settings && !awaySpace() && !part) firstRunPresentation = firstRun(updateComposer,
    state.settings.features?.phone ? { workspace: state.settings.profile.name, host: t("whereThisIPhoneName"), phone: true }
      : { workspace: state.settings.profile.name, host: state.settings.host.id });
  // Opening from the copy, it's asked once the Host has said this device is paired (below, after the preview).
  if (!previewing) askFullCopy();
  part?.ready();
}

/** Decision 0107 (0105, step 2, 2b-2b): a browser the Host offers a full copy is asked once, after the page has opened (paired, as the Host has said; not over
 * a first run or another dialog, not offline) where it can keep a copy at all; closed without an answer, it's asked the next time. The apps keep one without
 * asking. */
function askFullCopy() {
  if (nativeShell() || offlineStart() || !copyOn() || state.settings?.features?.fullCopy !== true || fullCopyAnswer() !== null) return;
  if (document.querySelector("dialog[open]")) return;
  void ask({ title: t("fullCopyAskTitle"), message: say("fullCopyAskBody", connectionEnv()), testID: "full-copy-question", noCancel: true,
    actions: [{ label: t("fullCopyKeep"), value: "yes", primary: true }, { label: t("fullCopyNot"), value: "no" }] })
    .then(answer => { if (answer === "yes" || answer === "no") answerFullCopy(answer); });
}

window.addEventListener("hashchange", () => { closePressMenu(); route(); });
if (window.top === window && nativeShell()?.part) {
  // Decision 0313: once what this page was opened over has closed, what is under it may be something the window draws itself; then the window is there again, as it was.
  const closed = () => setTimeout(() => {
    const part = nativeShell()?.part;
    if (state.paired && !settingsOpen() && !document.querySelector("dialog[open]") && part?.has(routeHash(state.route).replace(/^#\/?/, ""))) part.done();
  });
  new MutationObserver(changes => { if (changes.some(change => [...change.removedNodes].some(node => node instanceof HTMLDialogElement))) closed(); }).observe(document.body, { childList: true });
  // Asked before the window lets this page go.
  Object.defineProperty(window, "openoxUnsent", { writable: false, configurable: false, value: () => unsentWork() });
}
// Round 5 (decision 0056): a long press on a message (a right-click on a desktop) lifts it, with the reactions above it and its actions below.
pressMessages(document, { ...messageActionHost, on: () => appShell(), copy: text => void copyMuseMessage(text), select: selectMessageText,
  linkPress: () => state.settings?.features?.nativeLinkPress === true && !hostAway() && !readOnly(),
  // Decision 0083 (part 2b): a read-only copy keeps Copy and Select; reactions and Reply say why.
  away: () => hostAway() ? (updatingNow() ? t("fastOpenWait") : say("connNeedsHost", connectionEnv())) : readOnly() ? t("readOnlyNow") : null });
/** "Select" in a message's long-press menu: its text, selectable, with Copy for the selection (or all of it). */
function selectMessageText(text: string) {
  const content = h("div", { className: "select-text", tabIndex: 0, "data-testid": "select-text" }, text);
  void formDialog({ title: t("pressSelectTitle"), content, confirm: t("pressCopy"), testID: "select-text-dialog",
    submit: async () => { await copyMuseMessage(getSelection()?.toString().trim() || text); } });
  requestAnimationFrame(() => getSelection()?.selectAllChildren(content));
}
window.addEventListener("ox-say", event => {
  const text = (event as CustomEvent<string>).detail;
  if (!composerRefs || state.sending || typeof text !== "string" || !text) return;
  composerRefs.textarea.value = text;
  void send();
});
// The agent's reaction to a user message, like Muse: a small pill on the bubble's bottom corner.
function showAgentReaction(turn: HTMLElement, emoji: string | undefined) {
  const bubble = turn.querySelector<HTMLElement>(".bubble"), pill = bubble?.querySelector<HTMLElement>(".agent-reaction");
  if (!bubble || (pill?.textContent ?? "") === (emoji ?? "")) return;
  pill?.remove();
  if (emoji) bubble.append(h("span", { className: "agent-reaction", role: "img", "aria-label": t("agentReaction", { emoji }), "data-testid": "agent-reaction" }, emoji));
}
// Reply choices, like Muse: once the user's next message is one of the choices, that one shows as chosen and the set can't be used again.
const userAnswer = (turn: HTMLElement, turns: HTMLElement[]) => {
  const next = turns.slice(turns.indexOf(turn) + 1).find(candidate => candidate.classList.contains("user"));
  return [...next?.querySelector(".bubble")?.childNodes ?? []].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join("").replace(/\s+/g, " ").trim();
};
const optionText = (button: Element) => [...button.childNodes].filter(node => node.nodeType === Node.TEXT_NODE || node.nodeName === "SPAN").map(node => node.textContent).join("").replace(/\s+/g, " ").trim();
function markChosen(buttons: HTMLElement[], answer: string | undefined) {
  const chosen = buttons.find(button => optionText(button) === answer);
  for (const button of buttons) {
    button.setAttribute("aria-disabled", chosen ? "true" : "false");
    if (button === chosen) { if (button.dataset.selected !== "true") { button.dataset.selected = "true"; button.append(icon("check", 20)); } }
    else if (button.dataset.selected) { delete button.dataset.selected; button.querySelector("svg")?.remove(); }
  }
}
function syncChoices() {
  const turns = [...document.querySelectorAll<HTMLElement>(".turn")];
  // Suggestions (say chips): a line of only suggestions reads as choice rows; a used set is marked and locked, like Muse's choices.
  for (const turn of document.querySelectorAll<HTMLElement>(".turn.agent")) {
    const chips = [...turn.querySelectorAll<HTMLElement>("[data-testid=say-chip]")];
    if (!chips.length) continue;
    for (const line of new Set(chips.map(chip => chip.parentElement!)))
      line.classList.toggle("say-choices", line.tagName === "P" && [...line.childNodes].every(node => (node as Element).classList?.contains("say-chip") || !node.textContent?.trim()));
    markChosen(chips, userAnswer(turn, turns) || undefined);
  }
  for (const group of document.querySelectorAll<HTMLElement>(".turn.agent [data-testid=ox-choices]")) {
    markChosen([...group.querySelectorAll<HTMLElement>("[data-testid=ox-choice]")], userAnswer(group.closest<HTMLElement>(".turn")!, turns) || undefined);
  }
}
// Rich pages: Escape closes the agent column when focus is in it (and no dialog is open).
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || !richPagesOn() || !state.agent || document.querySelector("dialog[open]")) return;
  const column = document.querySelector('[data-testid="muse-agent"]');
  if (column?.contains(document.activeElement)) { event.preventDefault(); museHost.openAgent(null, true); }
});
// Rich pages: when the focused control disappears (a deleted row, a refreshed list), keep focus on the page instead of the document body.
let lastFocused: HTMLElement | null = null;
document.addEventListener("focusin", event => { lastFocused = event.target instanceof HTMLElement ? event.target : null; });
new MutationObserver(() => {
  if (!richPagesOn() || !lastFocused || lastFocused.isConnected || document.activeElement && document.activeElement !== document.body) return;
  const scope = [...document.querySelectorAll<HTMLElement>("dialog[open]")].at(-1) ?? document.querySelector<HTMLElement>(".main") ?? document.body;
  // The first visible control that takes focus; while the page is still redrawing there may be none yet, so try again on the next change.
  for (const candidate of scope.querySelectorAll<HTMLElement>("[data-testid$=-menu], .personal-back, button:not([disabled]), a[href]")) {
    if (!candidate.getClientRects().length) continue;
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) { lastFocused = null; break; }
  }
}).observe(document.body, { childList: true, subtree: true });
let choicesQueued = false;
new MutationObserver(() => { if (choicesQueued || !richPagesOn()) return; choicesQueued = true; requestAnimationFrame(() => { choicesQueued = false; if (richPagesOn()) syncChoices(); }); })
  .observe(document.body, { childList: true, subtree: true });
// Rich pages, like Muse: a card in a reply opens its details panel; the panel's link still opens the site.
document.addEventListener("click", event => {
  if (!richPagesOn() || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const card = (event.target as Element | null)?.closest?.(".turn.agent [data-testid=ox-card]") as HTMLElement | null;
  const conversation = chatID();
  if (!card || conversation === null) return;
  event.preventDefault();
  openProductPanel(card, {
    draft: text => museHost.draftIn?.(conversation, text),
    send: text => {
      if (!composerRefs || chatID() !== conversation) return;
      if (composerRefs.textarea.value.trim() || state.attachments.length || state.sending || editingHere() || state.replyDrafts.get(draftKey())) { toast(t("productComposerBusy")); composerRefs.textarea.focus(); return; }
      composerRefs.textarea.value = text;
      void send();
    },
  });
});
document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!link || link.dataset.newTab) return;
  const url = new URL(link.href, location.href);
  const path = url.searchParams.get("path");
  if (url.origin !== location.origin || url.pathname !== "/api/files/content" || url.searchParams.has("download") || !path) return;
  event.preventDefault();
  openFile(path);
});
window.addEventListener("pagehide", () => {
  if (appShell()) pausePageReads();
  if (temporaryID !== null) void fetch(`/api/conversations/${temporaryID}`, { method: "DELETE", credentials: "same-origin", keepalive: true }).catch(() => {});
});
spaciousChat.addEventListener("change", syncAutomaticAgentPanel);
function updateDesktopLayout() {
  if (!state.paired || !appShell() || !state.settings?.features?.desktopShell) return;
  state.drawer = false;
  refreshAppShell(true);
  syncDrawer();
  resizeComposer();
  reflowSettings();
}
for (const size of [railWidth, listWidth, finePointer]) size.addEventListener("change", updateDesktopLayout);
wide.addEventListener("change", () => {
  if (!state.paired) return;
  if (desktopShell() || document.documentElement.hasAttribute("data-desktop-shell")) { updateDesktopLayout(); return; }
  if (!wide.matches && proactiveMode()) { automaticAgentPanel = false; state.agent = null; closeMuseAgent(); }
  state.drawer = false;
  if (contextRoute() || state.route.name === "space") syncDrawer();
  else renderShell(nativePicking && state.route.name === "chat" ? composerRefs?.textarea : undefined);
  reflowSettings();
});
window.addEventListener("ox-files", () => { if (museMode()) { refreshLibrary(); refreshDiscovery(); } });
document.addEventListener("keydown", event => { if (event.key === "Escape" && state.drawer) closeDrawer(); });
document.addEventListener("keydown", event => {
  if (!museMode() || !state.paired || !(event.metaKey || event.ctrlKey) || event.altKey) return;
  if (event.key.toLowerCase() === "k") { event.preventDefault(); openMuseSearch(museHost); }
  else if (event.key === ",") { event.preventDefault(); go("#/settings"); }
  else if (event.key === "/") { event.preventDefault(); void shortcuts(); }
});
window.addEventListener("resize", () => { const follow = appShell() && atEnd; layoutSpacer(); if (follow) keepEnd(); updateJump(); });

let guardTouches: (on: boolean) => void = () => {};
// Phones: while the on-screen keyboard is up, fit the app to the visible area (iOS Safari otherwise pans the whole page up and sideways) and let CSS hide the tab bar.
(() => {
  const view = window.visualViewport;
  if (!view || !matchMedia("(hover: none)").matches) return;
  const root = document.documentElement;
  // The page's height without a keyboard, and when the last field was left: a keyboard takes a moment to go.
  let width = root.clientWidth, full = root.clientHeight, left = 0;
  const update = () => {
    // App shell: capture "at the newest message" before the keyboard changes the list's size.
    const follow = appShell() && (atEnd || keyboardPin);
    const typing = !!document.activeElement?.matches("input, textarea, [contenteditable='true'], [contenteditable='']");
    // iOS 26 shrinks innerHeight together with the visual viewport, and iOS 27 the page itself, so compare with its height before.
    full = root.clientWidth !== width || !typing && performance.now() - left > 600 ? root.clientHeight : Math.max(full, root.clientHeight);
    width = root.clientWidth;
    const open = typing && full - view.height > 120;
    root.toggleAttribute("data-keyboard", open);
    guardTouches(open && appShell());
    if (open) { root.style.setProperty("--app-height", `${Math.round(view.height)}px`); if (scrollY || view.offsetTop) requestAnimationFrame(() => scrollTo(0, 0)); }
    else root.style.removeProperty("--app-height");
    layoutSpacer(); if (follow) keepEnd(); updateJump();
  };
  view.addEventListener("resize", update); view.addEventListener("scroll", update);
  addEventListener("focusin", () => { pinForKeyboard(); requestAnimationFrame(update); });
  addEventListener("focusout", () => { left = performance.now(); pinForKeyboard(); setTimeout(update, 50); });
  // Round 5 (decision 0056): while typing, a drag past the end of the chat, or on anything that doesn't scroll, would pan the whole page (iOS moves the visible
  // area and the layout snaps back: a bump). Such a drag is stopped; the gesture is judged once, from its first few pixels. Only while typing with the app shell,
  // as a blocking touch listener delays every scroll's start. Text fields keep their own drags (the caret, selection).
  let start: { x: number; y: number } | undefined, verdict: "allow" | "stop" | undefined;
  const touchStart = (event: Event) => {
    const touches = (event as TouchEvent).touches, finger = touches[0];
    start = finger && touches.length === 1 ? { x: finger.clientX, y: finger.clientY } : undefined;
    verdict = undefined;
  };
  const judge = (target: Element | null, dx: number, dy: number) => {
    if (Math.abs(dx) > Math.abs(dy) || target?.closest?.("input, textarea, [contenteditable]")) return "allow";
    // Anything from the finger outwards that can still move this way takes the drag.
    for (let node = target; node && node !== document.body; node = node.parentElement) {
      if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY) || node.scrollHeight <= node.clientHeight + 1) continue;
      if ((dy > 0 && node.scrollTop > 0) || (dy < 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1)) return "allow";
    }
    return "stop";
  };
  const touchMove = (move: Event) => {
    const event = move as TouchEvent, finger = event.touches[0];
    if (!start || verdict === "allow" || !finger || event.touches.length !== 1 || !event.cancelable) return;
    if (!verdict) {
      const dx = finger.clientX - start.x, dy = finger.clientY - start.y;
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      verdict = judge(event.target as Element | null, dx, dy);
    }
    // A stopped drag stays stopped, so the page can't start panning partway through it.
    if (verdict === "stop") event.preventDefault();
  };
  let guarding = false;
  guardTouches = (on: boolean) => {
    if (on === guarding) return;
    guarding = on;
    if (on) { addEventListener("touchstart", touchStart, { passive: true }); addEventListener("touchmove", touchMove, { passive: false }); }
    else { removeEventListener("touchstart", touchStart); removeEventListener("touchmove", touchMove); start = undefined; }
  };
})();
document.addEventListener("visibilitychange", () => {
  attentionEpoch++;
  reportPresence();
  // Decision 0105 (2a): with the change log, the stream stands for the rest (one still up has brought every change, one that isn't is replaced and catches
  // up); what depends on being in view is read: alerts held back while hidden, and the Spaces, whose dates decide which show.
  if (document.visibilityState === "visible" && state.paired) {
    if (appShell() && feedState) void loadPersonalState().catch(failed);
    else void refresh();
    if (museMode()) refreshPins();
  }
  else clearTimeout(visibilityTimer);
});
window.addEventListener("blur", () => { attentionEpoch++; });
window.addEventListener("focus", () => { attentionEpoch++; if (state.paired && chatAttention()) scheduleView(); });
window.addEventListener("offline", () => {
  attentionEpoch++;
  if (state.paired && appShell()) monitor.network(false);
  if (state.paired && chatAttention()) { state.online = false; renderOffline(); }
});
window.addEventListener("online", () => {
  attentionEpoch++;
  if (state.paired && appShell()) { monitor.network(true); void checkHost().then(check => heardBack(check)); }
  if (state.paired && chatAttention()) connectEvents();
});
// Decision 0064: back in view, a stream that may have died in the background (no ping for a while) is replaced, and a Host that was away is asked at once.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !state.paired || !appShell()) return;
  const contact = monitor.snapshot().lastContact;
  if (monitor.troubled) void checkHost().then(check => heardBack(check));
  else if (events?.readyState !== EventSource.OPEN || contact !== null && Date.now() - contact > 25_000) connectEvents();
});
function startFailed(error: unknown) {
  const local = error instanceof LocalWorkspaceError;
  const message = h("p", { className: "muted", role: "alert", ...(local ? { "data-testid": "local-workspace-error" } : {}),
    ...(local && museMode() ? { tabIndex: -1 } : {}) }, error instanceof Error ? error.message : String(error));
  app.replaceChildren(h("main", { className: "pair-page" }, h("div", { className: "pair-card" },
    h("h1", {}, t(local ? "localWorkspaceFailedTitle" : "error")),
    message, openingPanel ? h("button", { type: "button", className: "button secondary large", "data-testid": "workspace-retry", onclick: () => location.reload() }, t("museRetry")) : null)));
  if (local && museMode()) message.focus({ preventScroll: true });
}
void start().catch(startFailed).then(() => {
  if (!openingPanel) return;
  const ready = () => { if (!openingPanel.isConnected && app.firstElementChild) app.dataset.workspaceReady = "1"; };
  // Two drawn frames, for the native app. A page nobody can see (the app started behind the lock screen or on another desktop) isn't drawn until it's seen.
  if (document.hidden) ready(); else requestAnimationFrame(() => requestAnimationFrame(ready));
});
