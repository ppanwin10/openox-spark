import { chmod, link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ModelChoice } from "@openox/agent/linux";
import type { OutsideConnection } from "./connections";

/** `tools: false`: the endpoint's models can't call tools, so their turns are plain chat (Apple's on-device model on This iPhone, decision 0082). */
export interface CustomProvider { baseUrl: string; models: string[]; name?: string; images?: boolean; contextWindow?: number; tools?: boolean }
export interface LocalMachine extends CustomProvider { id: string }
export interface HostSettings {
  profile: { id: string; name: string };
  defaultModel?: ModelChoice;
  custom?: CustomProvider;
  machines?: LocalMachine[];
  connections?: { outside: OutsideConnection | null };
  defaultReminderTime?: string | null;
  /** Decision 0089: the stable installation ID this Host introduces itself with when an account signs in (OpenAI's agent host ID); made on first use. */
  providerDeviceId?: string;
  quietDiscovery?: boolean;
  /** Decision 0094 and 0102: what the person chose for each routine of the agent's own messages (the schedule itself holds the time). */
  routines?: { "morning-note"?: { city?: string; language?: "en" | "zh-Hans"; time?: string; enabledAt?: number }; "evening-wrap-up"?: { language?: "en" | "zh-Hans"; time?: string; enabledAt?: number } };
  /** Decision 0097: a line in the Main chat when a task the person scheduled finishes. Off until the person turns it on, and only where the agent's own messages are on. */
  finishedLine?: boolean;
  /** Decision 0304: a chat also lists the steps the agent took. Off until the person turns it on. */
  showActivity?: boolean;
  /** Decision 0100: how long, in minutes of work, a request the person made may go on before it pauses and asks whether to keep going. */
  runLimitMinutes?: number;
  /** Rich pages: the speech voice Read aloud uses (a media-service voice id). */
  speechVoice?: string | null;
  /** Decision 0049: paired devices may see and control this computer's screen; turned on at the Host computer. */
  remoteControl?: boolean;
  computerUse?: boolean;
  computerUseApps?: AppPolicy;
  /** Decision 0058: the user chose to unlock the Mac themselves when the agent finds it locked (a saved password is the Mac app's, in its Keychain). */
  macUnlock?: "manual";
  /** Decision 0309: whether work beside the chats may unlock the Mac by itself, with the saved password. Unset: it may. */
  unlockAlone?: boolean;
  /** Decision 0062: the app shell's Tabs and the rest of the sidebar's pages and Spaces, in order, shared by every device. */
  appNavigation?: AppNavigation;
  /** Decision 0314: only in the file. */
  navigationRemoved?: string[];
  /** Decision 0064: the Mac app keeps the Mac from idle sleep while it's on power. */
  keepAwakeOnPower?: boolean;
  /** Decision 0082 (12b): on This iPhone, the kinds of request that have shown their "needs a computer" card (later ones get a line). */
  phoneCapabilityShown?: string[];
  /** Decision 0082 (12b): on This iPhone, Todos set by Remind me instead, whose notification asks for the check again. */
  phoneRunReminders?: string[];
  /** Decision 0083: on This iPhone, Todos whose reminders are being handed to a computer (held back), and those it now runs (moved). */
  phoneHeldReminders?: string[];
  phoneMovedReminders?: string[];
}
export type AppRule = "allow" | "ask" | "block";
export interface AppPolicy { mode: "all" | "allowlist"; rules: Record<string, AppRule> }
export interface HostPaths {
  data: string; settings: string; credentials: string; devices: string; pairing: string; logs: string; profiles: string;
}
export const personalAgentEnabled = () => process.env.OPENOX_PERSONAL_AGENT === "1";
/** Decision 0049: remote control of the Host computer's screen through the OpenOx Mac app's bridge. */
export const remoteControlEnabled = () => process.env.OPENOX_REMOTE_CONTROL === "1";
/** Decision 0049: the agent uses the Host Mac's apps through the same bridge. */
export const computerUseEnabled = () => process.env.OPENOX_COMPUTER_USE === "1";
export const computerOutlineOnly = () => computerUseEnabled() && process.env.OPENOX_COMPUTER_OUTLINE_ONLY === "1";
/** Decision 0093: the agent's steps on the Host's own computer run without cards, except what's critical; each kind is a permission. */
export const computerTrustEnabled = () => computerUseEnabled() && process.env.OPENOX_COMPUTER_TRUST === "1";
/** Decision 0299: with those, the agent looks at how the computer is doing before heavy work, watches what it starts and clears away what OpenOx made; OPENOX_COMPUTER_HEALTH=0 turns it off. */
export const computerHealthEnabled = () => computerTrustEnabled() && process.env.OPENOX_COMPUTER_HEALTH !== "0";
/** Decision 0071: computer use in few turns (act says what it did and can look in the same call; the computer-use playbook in the prompt). */
export const fastComputerUseEnabled = () => computerUseEnabled() && process.env.OPENOX_FAST_COMPUTER_USE === "1";
export const computerPlansEnabled = () => fastComputerUseEnabled() && computerOutlineOnly() && steerRunEnabled() && runLimitsEnabled()
  && modelRoutePinEnabled() && process.env.OPENOX_COMPUTER_PLANS === "1";
export const visibleTerminalEnabled = () => computerUseEnabled() && !phoneHostEnabled() && process.env.OPENOX_COMPUTER_VISIBLE_TERMINAL === "1";
export const windowViewRequested = () => process.env.OPENOX_COMPUTER_WINDOW_VIEW === "1";
export const windowViewEnabled = () => windowViewRequested() && computerPlansEnabled() && computerTrustEnabled() && !phoneHostEnabled();
export const computerEventsEnabled = () => computerPlansEnabled() && process.env.OPENOX_COMPUTER_EVENTS === "1";
export const computerFastFieldsEnabled = () => computerPlansEnabled() && computerTrustEnabled() && !phoneHostEnabled()
  && process.env.OPENOX_COMPUTER_FAST_FIELDS === "1";
export const computerFieldProgressEnabled = () => computerFastFieldsEnabled() && process.env.OPENOX_COMPUTER_FIELD_PROGRESS === "1";
export const computerFieldReceiptsEnabled = () => computerFastFieldsEnabled() && process.env.OPENOX_COMPUTER_FIELD_RECEIPTS === "1";
/** Decisions 0058 and 0059: a locked Mac is unlocked with a saved password (the Mac app types it), or the user unlocks it from a device or at the Mac. */
export const macUnlockEnabled = () => computerUseEnabled() && process.env.OPENOX_MAC_UNLOCK === "1";
export const quickUnlockEnabled = () => macUnlockEnabled() && remoteControlEnabled() && appShellEnabled() && nativeAppsEnabled()
  && process.env.OPENOX_QUICK_UNLOCK === "1";
export const chatSettingsEnabled = () => appShellEnabled() && !phoneHostEnabled() && process.env.OPENOX_CHAT_SETTINGS === "1";
/** Decision 0054: one Computer page for the Host's status, screen sharing, computer use and devices; it replaces the Desktop entry and the Mac app's console window. */
export const computerPageEnabled = () => process.env.OPENOX_COMPUTER_PAGE === "1";
/** Decision 0088: the Computer page from where it's opened: the screen first with a tap to control, plain words, and details under a closed Advanced. */
export const simpleComputerPageEnabled = () => computerPageEnabled() && process.env.OPENOX_SIMPLE_COMPUTER_PAGE === "1";
/** Decision 0092: taking over the computer from the agent (watch first, Take over, Hand back), and the chat's computer icon on phones. */
export const computerTakeOverEnabled = () => computerPageEnabled() && remoteControlEnabled() && appShellEnabled() && process.env.OPENOX_COMPUTER_TAKE_OVER === "1";
/** Decisions 0087 and 0089: one place to add a model (an account, a key, or a model on this computer); sign-in runs on the Host. */
export const providerSignInEnabled = () => process.env.OPENOX_PROVIDER_SIGNIN === "1";
/** Decision 0091: GitHub Copilot joins the account sign-ins (GitHub's device flow, run by the Host); it needs 0089's gate. */
export const copilotSignInEnabled = () => providerSignInEnabled() && process.env.OPENOX_COPILOT_SIGNIN === "1";
/** Decision 0090: one model picker that groups by connection and maker, with a Reasoning control that offers only the levels each model supports. */
export const modelChoiceEnabled = () => process.env.OPENOX_MODEL_CHOICE === "1";
export const modelConnectionsEnabled = () => providerSignInEnabled() && modelChoiceEnabled() && !phoneHostEnabled() && process.env.OPENOX_MODEL_CONNECTIONS === "1";
export const modelRoutePinEnabled = () => modelConnectionsEnabled() && process.env.OPENOX_MODEL_ROUTE_PIN === "1";
/** Decision 0090: this computer counts the tokens each connection and model reports, and a Usage page shows them. */
export const modelUsageEnabled = () => process.env.OPENOX_MODEL_USAGE === "1";
/** Decision 0090 (slice C): the shortest time between two Check now requests for one connection. */
export const connectionCheckMs = () => { const value = process.env.OPENOX_CONNECTION_CHECK_MS ? Number(process.env.OPENOX_CONNECTION_CHECK_MS) : NaN; return Number.isFinite(value) && value >= 0 ? value : 10_000; };
/** Decision 0060: open pages learn the Host's web build and reload into a newer one at a safe moment. */
export const clientRefreshEnabled = () => process.env.OPENOX_CLIENT_REFRESH === "1";
/** Decision 0042: the Host machine has its own fixed, non-revocable entry. */
export const localHostEntryEnabled = () => process.env.OPENOX_LOCAL_HOST_ENTRY === "1";
/** Decision 0043: a sign-in the user asked for is one card; the rest of the task on that site needs no more cards. */
export const oneSignInEnabled = () => process.env.OPENOX_ONE_SIGN_IN === "1";
/** Decision 0044: a connected website's read actions follow the Some default, like API connectors; marked actions still ask. */
/** Decision 0044: the agent sees attached services' real action names, and replies before goal bookkeeping. */
export const quickAnswersEnabled = () => process.env.OPENOX_QUICK_ANSWERS === "1";
/** Decision 0045: in chats the user starts, Browser visits, reads, types, clicks and downloads without cards; commits, uploads and the user's own rules still ask. */
export const browserTrustEnabled = () => process.env.OPENOX_BROWSER_TRUST === "1";
export const connectedReadsEnabled = () => process.env.OPENOX_CONNECTED_READS === "1";
export const museParityEnabled = () => personalAgentEnabled() && process.env.OPENOX_MUSE_PARITY === "1";
export const evidenceOnlyEnabled = () => museParityEnabled() && process.env.OPENOX_EVIDENCE_ONLY === "1";
export const agentInterpretationEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_AGENT_INTERPRETATION === "1";
export const continuationEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_CONTINUATION === "1";
export const checkedSpacesEnabled = () => museParityEnabled() && process.env.OPENOX_CHECKED_SPACES === "1";
export const fetchFindEnabled = () => process.env.OPENOX_EVIDENCE_GOAL_CHECKS === "1";
export const browserJobsEnabled = () => process.env.OPENOX_BROWSER_JOBS === "1";
/** Several named browsers per chat, all shown in the agent's Screens. */
/** ox.fs.convert / zip / unzip: Office, PDF, image and archive files made on this Host. */
export const fileToolsEnabled = () => process.env.OPENOX_FILE_TOOLS === "1";
/** Decision 0116: the browser that makes PDFs and pictures for ox.fs.convert (which exists only with the file tools) holds every connection it opens by itself, as the capture browser does (a proxy that is not there, no WebRTC UDP, no host-name lookups). */
export const renderOfflineEnabled = () => process.env.OPENOX_RENDER_OFFLINE === "1";
/** Folders on this computer the owner shares with the agent, under mounts/<name>/. */
export const folderAccessEnabled = () => process.env.OPENOX_FOLDER_ACCESS === "1";
export const chatFolderAccessEnabled = () => folderAccessEnabled() && chatSettingsEnabled() && museParityEnabled() && process.env.OPENOX_CHAT_FOLDER_ACCESS === "1";
/** Decision 0096: the agent runs commands in a folder the owner shared with editing allowed, in a sandbox (ox.code.run); needs the folder gate and Muse parity (its task scopes are how a schedule's run is told from a chat the person started). Default off. */
export const codingWorkEnabled = () => folderAccessEnabled() && museParityEnabled() && process.env.OPENOX_CODING_WORK === "1";
/** A view-only tab follows the pages the assistant searches and reads, so the Computer screen shows its research (like Muse). */
export const visibleResearchEnabled = () => browserJobsEnabled() && process.env.OPENOX_VISIBLE_RESEARCH === "1";
/** Search engines (Settings → Search): search through the chat model's own provider (Gemini, OpenAI, Anthropic), a search key the owner adds
 * (Brave, Tavily, SearXNG), or, with neither, DuckDuckGo and Brave in the Host's browser. The top pages are then read. */
export const searchEnginesEnabled = () => process.env.OPENOX_SEARCH_ENGINES === "1";
/** Voice input on any Host: the chat model's provider (Gemini, OpenAI), else the OpenOx speech service, else the device's own speech recognition. */
export const voiceInputEnabled = () => process.env.OPENOX_VOICE_INPUT === "1";
export const localSpeechEnabled = () => voiceInputEnabled() && !phoneHostEnabled() && process.env.OPENOX_LOCAL_SPEECH === "1";
export const voiceSteerEnabled = () => voiceInputEnabled() && steerRunEnabled() && deviceContinuityEnabled() && process.env.OPENOX_VOICE_STEER === "1";
export const checkedTalkEnabled = () => nativeAppsEnabled() && appShellEnabled() && localSpeechEnabled() && voiceSteerEnabled() && runSignalsEnabled() && modelRoutePinEnabled();
export const liveTalkEnabled = () => checkedTalkEnabled() && process.env.OPENOX_LIVE_TALK === "1";
export const nativeWatchTalkEnabled = () => process.env.OPENOX_NATIVE_WATCH_TALK === "1" && checkedTalkEnabled() && computerTakeOverEnabled() && computerUseEnabled();
export const webWatchTalkEnabled = () => process.env.OPENOX_WEB_WATCH_TALK === "1" && liveTalkEnabled() && nativeWatchTalkEnabled();
export const talkGuideEnabled = () => voiceSteerEnabled() && computerTakeOverEnabled() && computerOutlineOnly() && process.env.OPENOX_TALK_GUIDE === "1";
export const nativeWatchGuideEnabled = () => process.env.OPENOX_NATIVE_WATCH_GUIDE === "1" && nativeWatchTalkEnabled() && talkGuideEnabled();
/** ox.shop.search: current offers from the search engine and the owner's own retailer keys, each price checked on its product page. */
export const shoppingEnabled = () => searchEnginesEnabled() && process.env.OPENOX_SHOPPING === "1";
export const multiBrowserEnabled = () => browserJobsEnabled() && process.env.OPENOX_MULTI_BROWSER === "1";
export const richAnswersEnabled = () => assistantVoiceEnabled() && process.env.OPENOX_RICH_ANSWERS === "1";
export const richSearchPreviewsEnabled = () => richAnswersEnabled() && process.env.OPENOX_RICH_SEARCH_PREVIEWS === "1";
/** Decision 0057: a wait-then-act request becomes quiet checks; the step runs in the chat, and a block or an ending is told once. */
export const followThroughEnabled = () => museParityEnabled() && process.env.OPENOX_FOLLOW_THROUGH === "1";
export const taskGrantsEnabled = () => museParityEnabled() && !phoneHostEnabled();
export const terminalProgressEnabled = () => followThroughEnabled() && visibleTerminalEnabled() && computerOutlineOnly() && process.env.OPENOX_TERMINAL_PROGRESS === "1";
/** Decision 0073: a follow-through waits 24 hours when no limit is given, checks less often after its first half hour, can wait again once it lapses, and
 * runs the step the person asked for without the "Run a command" card. */
export const followThroughUntilDoneEnabled = () => followThroughEnabled() && process.env.OPENOX_FOLLOW_THROUGH_UNTIL_DONE === "1";
export const desktopProgressEnabled = () => followThroughUntilDoneEnabled() && computerOutlineOnly() && computerTrustEnabled() &&
  process.env.OPENOX_DESKTOP_PROGRESS === "1";
export const watchPreflightRequested = () => process.env.OPENOX_WATCH_PREFLIGHT === "1";
export const watchPreflightEnabled = () => watchPreflightRequested() && followThroughUntilDoneEnabled() && terminalProgressEnabled() && computerTrustEnabled();
/** Decision 0074: one status at a time: the line under the agent's name is the live status, the chat shows one "•••" while it works and one steps row per
 * request once done, with answered cards and the in-request unlock line in the steps. */
export const clearStatusEnabled = () => appShellEnabled() && process.env.OPENOX_CLEAR_STATUS === "1";
/** Decision 0076: a card the person hands back (a sign-in, a take-over, a service's log-in page, a paused or handed-over Mac step) doesn't hold the chat:
 * the step returns "waiting for you" at once, and the answer starts a new turn. */
export const nonblockingHandoffsEnabled = () => clearStatusEnabled() && process.env.OPENOX_NONBLOCKING_HANDOFFS === "1";
/** Decision 0098: a message sent while the chat works waits for the run's next step (the person can take it back until then), instead of the Host refusing it. */
export const sendWhileWorkingEnabled = () => clearStatusEnabled() && process.env.OPENOX_SEND_WHILE_WORKING === "1";
/** Decision 0120: a message sent while the chat works can go to the run, to be read at its next step (needs the line above). */
export const steerRunEnabled = () => sendWhileWorkingEnabled() && process.env.OPENOX_STEER_RUN === "1";
export const promptClarityEnabled = () => clearStatusEnabled() && process.env.OPENOX_PROMPT_CLARITY === "1";
/** Decision 0099: a long run's status line names a command and says for how long the request has worked, and a request that fails tells the person. */
export const runSignalsEnabled = () => clearStatusEnabled() && process.env.OPENOX_RUN_SIGNALS === "1";
/** Decision 0103: the commands the agent runs show as a Run card (a bar and a sheet with what each printed), kept in the Host's memory; needs the runner and the run signals. */
export const runCardEnabled = () => runSignalsEnabled() && codingWorkEnabled() && process.env.OPENOX_RUN_CARD === "1";
/** Decision 0108: a "Changed N files" button on the Run card and a read-only sheet of what changed in a shared git folder, read by git in the runner's sandbox without any write; needs the Run card. */
export const runChangesEnabled = () => runCardEnabled() && process.env.OPENOX_RUN_CHANGES === "1";
/** Decision 0111: the Changes sheet reads the repository the commands ran in (a project in a subfolder) and shows the branch and what the request committed since its first command there; needs the Changes sheet. */
export const changesCommittedEnabled = () => runChangesEnabled() && process.env.OPENOX_CHANGES_COMMITTED === "1";
/** Decision 0112: starting a project in a folder shared for editing asks no card (its built-in default is Allow; the person's own Ask or Block rule still wins); needs coding work. */
export const startWithoutCardEnabled = () => codingWorkEnabled() && process.env.OPENOX_START_WITHOUT_CARD === "1";
/** Decision 0113: a finished request that changed a git repository in a shared folder comes back as a review card the person can approve, comment on or skip; needs the Changes sheet's committed group. */
export const reviewCardEnabled = () => changesCommittedEnabled() && process.env.OPENOX_REVIEW_CARD === "1";
/** Decision 0114: what the person approved "for this task" to run commands carries to the follow-up that Request changes on that request's review card starts; needs the review card. */
export const reviewCarryEnabled = () => reviewCardEnabled() && process.env.OPENOX_REVIEW_CARRY === "1";
/** Decision 0118: a fifth answer on the card that asks to run a command, "Approve for this chat": the commands without the internet in that one shared folder, in that chat, for a while, kept in the Host's memory only; needs the Run card (its sheet is where the person ends it) and so coding work. */
export const chatApprovalEnabled = () => runCardEnabled() && process.env.OPENOX_APPROVE_CHAT === "1";
/** Decision 0303: a card has one answer that allows the same from then on, until the person takes it back, also for a message to an app or to a program in a terminal; and it names its answers plainly. */
export const messageGrantsEnabled = () => chatApprovalEnabled() && computerTrustEnabled();
/** Decision 0115: an approved review card offers "Keep on main": the Host moves the repository's main up to the card's last commit as a fast-forward, by the person's tap; needs the review card. */
export const reviewKeepEnabled = () => reviewCardEnabled() && process.env.OPENOX_REVIEW_KEEP === "1";
/** Decision 0113 (§3 and §4): the agent is told when to ask the person and what they can rely on after coding work (guidance only, added to what the model is sent); needs coding work. */
export const codingAskEnabled = () => codingWorkEnabled() && process.env.OPENOX_CODING_ASK === "1";
/** Decision 0113 (§5): the agent takes a real picture of a page it wrote, in the Host's own browser (ox.code.capture), and the Host marks the picture as its own; needs coding work. */
export const codeCaptureEnabled = () => codingWorkEnabled() && process.env.OPENOX_CODE_CAPTURE === "1";
/** Decision 0104: the agent searches the text of the person's past chats (ox.conversation.search); needs Muse parity, whose task scopes tell a schedule's run from a chat the person started. */
export const recallEnabled = () => museParityEnabled() && process.env.OPENOX_RECALL === "1";
/** Decision 0100: a request the person made pauses at its limit and asks "Keep going?", and one the Host's end cut short offers Continue. */
export const runLimitsEnabled = () => clearStatusEnabled() && process.env.OPENOX_RUN_LIMITS === "1";
/** The hours the person may choose between, in minutes; the middle one is what they get until they choose. */
export const runLimitChoices = [30, 60, 120, 240, 480] as const;
export const defaultRunLimitMinutes = 60;
export const agentPresenceEnabled = () => museParityEnabled() && process.env.OPENOX_AGENT_PRESENCE === "1";
export const assistantVoiceEnabled = () => museParityEnabled() && process.env.OPENOX_ASSISTANT_VOICE === "1";
export const learnedSkillsEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_LEARNED_SKILLS === "1";
/** Decision 0072: procedures learned from the person's requests become their skills, attached to later requests that fit, with a note and Undo in the chat. */
export const skillsFromHistoryEnabled = () => museParityEnabled() && process.env.OPENOX_LEARNED_SKILLS === "1" && process.env.OPENOX_SKILLS_FROM_HISTORY === "1";
export const personalLearningEnabled = () => skillsFromHistoryEnabled() && !phoneHostEnabled() && process.env.OPENOX_PERSONAL_LEARNING === "1";
export const renderedReadsEnabled = () => process.env.OPENOX_RENDERED_READS === "1";
export const blockedPagesEnabled = () => process.env.OPENOX_BLOCKED_PAGES === "1";
export const goalSoftBudgetEnabled = () => proactiveAgentEnabled() && process.env.OPENOX_GOAL_SOFT_BUDGET === "1";
export const evidenceGoalChecksEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_EVIDENCE_GOAL_CHECKS === "1";
export const readableQuotesEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_READABLE_QUOTES === "1";
/** Decision 0077: the Host's checks of sourced output report every problem at once, leave out repeats, and count the page's own names. */
export const onePassChecksEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_ONE_PASS_CHECKS === "1";
/** Decision 0078: past this many tokens a chat's older turns are summarized for the model (OX_LIGHT_CHAT_TOKENS lowers it in tests). */
export const lightLongChatsLimit = () => {
  if (process.env.OPENOX_LIGHT_LONG_CHATS !== "1") return undefined;
  const lowered = Number(process.env.OX_LIGHT_CHAT_TOKENS);
  return Number.isInteger(lowered) && lowered >= 1_000 ? lowered : 150_000;
};
/** Decision 0078: sourced work takes fewer bookkeeping turns: the route lists saved skills, reads name their sources, independent reads go together. */
export const fewerTurnsEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_FEWER_TURNS === "1";
/** Decision 0079: nothing always refused is on offer, common argument mix-ups are accepted, a site in a search's domains is searched, and clearer Browser and service answers. */
export const clearToolsEnabled = () => process.env.OPENOX_CLEAR_TOOLS === "1";
export const sourceLabelsEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_SOURCE_LABELS === "1";
export const priceSummaryEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_PRICE_SUMMARY === "1";
export const researchPagesEnabled = () => evidenceOnlyEnabled() && process.env.OPENOX_RESEARCH_PAGES === "1";
export const publicLookupEnabled = () => museParityEnabled() && !evidenceOnlyEnabled() && process.env.OPENOX_PUBLIC_LOOKUP === "1";
export const implicitPublicReadsEnabled = () => museParityEnabled() && process.env.OPENOX_IMPLICIT_PUBLIC_READS === "1";
export const implicitPlanningEnabled = () => museParityEnabled() && process.env.OPENOX_PROACTIVE_AGENT === "1" && process.env.OPENOX_IMPLICIT_PLANNING === "1";
export const memoryRememberEnabled = () => museParityEnabled() && process.env.OPENOX_MEMORY_REMEMBER === "1";
export const proactiveAgentEnabled = () => museParityEnabled() && process.env.OPENOX_PROACTIVE_AGENT === "1";
/** Decision 0094: the agent's own messages, starting with a daily note the person turns on. `OPENOX_ROUTINE_RETRY_MS` and `OPENOX_ROUTINE_PATIENCE_MS` shorten the wait for a busy Main chat in tests. */
export const proactiveMessagesEnabled = () => museParityEnabled() && process.env.OPENOX_PROACTIVE_MESSAGES === "1";
/** Decision 0084: managed remote access, default off; with it off nothing listens, every route is 404 and no page changes. The screen gate is separate and needs the first. */
export const remoteAccessEnabled = () => process.env.OPENOX_REMOTE_ACCESS === "1";
export const remoteAccessScreenEnabled = () => remoteAccessEnabled() && process.env.OPENOX_REMOTE_ACCESS_SCREEN === "1";
/** Decision 0084, hardening H4 for the manual proof: the typed pairing code through the relay, throttled and never used up by failures; the design's long link code replaces it before any tester. */
export const remoteAccessPairingEnabled = () => remoteAccessEnabled() && process.env.OPENOX_REMOTE_ACCESS_PAIRING === "1";
/** Decision 0086 (CW-0): messages for a closed iPhone app through a sender that holds the Apple key (`OPENOX_PUSH_RELAY_URL`, https or this computer's loopback); default off. */
export const nativePushEnabled = () => {
  if (process.env.OPENOX_NATIVE_PUSH !== "1") return false;
  try { const sender = new URL(process.env.OPENOX_PUSH_RELAY_URL ?? ""); return sender.protocol === "https:" || sender.protocol === "http:" && ["127.0.0.1", "localhost"].includes(sender.hostname); } catch { return false; }
};
const milliseconds = (name: string, fallback: number) => { const value = process.env[name] ? Number(process.env[name]) : NaN; return Number.isFinite(value) && value >= 0 ? value : fallback; };
export const routineRetryMs = () => milliseconds("OPENOX_ROUTINE_RETRY_MS", 5 * 60_000);
/** Decision 0296: how long nobody may have used the computer before background work does (three minutes), how soon it asks again, and when a waiting last step says so. */
export const awayMs = () => milliseconds("OPENOX_AWAY_MS", 3 * 60_000);
export const awayRetryMs = () => milliseconds("OPENOX_AWAY_RETRY_MS", 60_000);
export const awayTellMs = () => milliseconds("OPENOX_AWAY_TELL_MS", 2 * 60_000);
/** Decision 0307: what runs by itself runs beside the chat the person is using. On with the agent's own follow-ups, off with 0. */
export const backgroundAgentEnabled = () => taskGrantsEnabled() && followThroughEnabled() && process.env.OPENOX_BACKGROUND_AGENT !== "0";
/** Decision 0308: at the screen the person comes first, then the agent they talk to, then what runs beside it. On with the background agent, off with 0. */
export const computerOrderEnabled = () => backgroundAgentEnabled() && process.env.OPENOX_COMPUTER_ORDER !== "0";
/** Decision 0309: a switch for whether work beside the chats may unlock the Mac, and a record of every unlock. */
export const unlockRecordEnabled = () => backgroundAgentEnabled() && macUnlockEnabled() && process.env.OPENOX_UNLOCK_RECORD !== "0";
/** Decision 0311: a look at the window in front sees all of it, up to 300 parts, and of a longer one its start and its end. On, off with 0: its first 150 parts. */
export const wholeFrontEnabled = () => process.env.OPENOX_WHOLE_FRONT !== "0";
/** Decision 0312: whatever the assistant says by itself, what came of its background work included, looks like any other of its replies. On, off with 0. */
export const oneVoiceEnabled = () => process.env.OPENOX_ONE_VOICE !== "0";
/** Decision 0310: a last step beside the chats gets what the look has read, reads a window of a locked Mac in one go, may look in Terminal as well, and closes the window it has opened there. On with the background agent, off with 0. */
export const tidyStepsEnabled = () => backgroundAgentEnabled() && process.env.OPENOX_TIDY_STEPS !== "0";
/** Decision 0314: Feed, Ideas, Goals and Spaces can leave the left navigation; a page that left isn't refreshed by itself. */
export const tabRemovalEnabled = () => appShellEnabled() && process.env.OPENOX_TAB_REMOVAL !== "0";
/** Decision 0306: how long a computer that OpenOx unlocked stays open while the person is asked something, and while the agent does nothing there; and the second of the waits before a lock that failed is tried again. */
export const lockWaitMs = () => milliseconds("OPENOX_LOCK_WAIT_MS", 10_000);
export const lockUnusedMs = () => milliseconds("OPENOX_LOCK_UNUSED_MS", 2 * 60_000);
export const lockRetryMs = () => milliseconds("OPENOX_LOCK_RETRY_MS", 1_000);
/** Decision 0300: how long nobody has seen what is followed before the chat hears so, and how long until it may hear so again. */
export const unseenTellMs = () => milliseconds("OPENOX_UNSEEN_TELL_MS", 5 * 60_000);
export const unseenAgainMs = () => milliseconds("OPENOX_UNSEEN_AGAIN_MS", 6 * 60 * 60_000);
/** Decision 0300: how long one look may take, since the next ones wait for it, and how long the last step of one that only has something to say. */
export const lookLimitMs = () => milliseconds("OPENOX_LOOK_LIMIT_MS", 4 * 60_000);
export const lastStepLimitMs = () => milliseconds("OPENOX_LAST_STEP_LIMIT_MS", 10 * 60_000);
/** Decision 0295: how soon a task whose chat is in use looks again; `OPENOX_BUSY_RETRY_MS` shortens it in tests. */
export const busyRetryMs = () => milliseconds("OPENOX_BUSY_RETRY_MS", 60_000);
export const routinePatienceMs = () => milliseconds("OPENOX_ROUTINE_PATIENCE_MS", 60 * 60_000);
/** Decision 0102: how late, past its time, a routine that says where the day stands may still be written; `OPENOX_ROUTINE_LATE_MS` shortens it in tests. */
export const routineLateMs = () => milliseconds("OPENOX_ROUTINE_LATE_MS", 3 * 60 * 60_000);
/** Decision 0097: the day over which at most ten finished-task lines are written; `OPENOX_FINISHED_LINE_WINDOW_MS` shortens it in tests. */
export const finishedLineWindowMs = () => milliseconds("OPENOX_FINISHED_LINE_WINDOW_MS", 24 * 60 * 60_000);
/** Decision 0100: the clock of a request's work ticks every two seconds and the record of working requests is seen again each minute; the test knobs shorten both, and a limit's time or steps. */
export const runTickMs = () => Math.max(10, milliseconds("OPENOX_RUN_TICK_MS", 2_000));
export const runBeatMs = () => Math.max(50, milliseconds("OPENOX_RUN_BEAT_MS", 60_000));
export const runLimitMsOverride = () => { const value = milliseconds("OPENOX_RUN_LIMIT_MS", 0); return value > 0 ? value : undefined; };
export const runLimitStepsOverride = () => { const value = milliseconds("OPENOX_RUN_LIMIT_STEPS", 0); return value > 0 ? Math.floor(value) : undefined; };
/** Decision 0101: the Mac is kept awake once a request the person made has worked for three minutes, and let go 30 seconds after the last one ends; the check is every five seconds. */
export const keepAwakeRunsEnabled = () => runLimitsEnabled() && process.env.OPENOX_KEEP_AWAKE_RUNS === "1";
export const keepAwakeAfterMs = () => milliseconds("OPENOX_KEEP_AWAKE_AFTER_MS", 180_000);
export const keepAwakeReleaseMs = () => milliseconds("OPENOX_KEEP_AWAKE_RELEASE_MS", 30_000);
export const keepAwakeTickMs = () => Math.max(20, milliseconds("OPENOX_KEEP_AWAKE_TICK_MS", 5_000));
/** Decision 0106: the agent hands a task to a child chat, follows it, sends it more and stops it (ox.conversation.start extended, send, wait, stop, children); needs Muse parity for the same reason as 0104. */
export const childrenEnabled = () => museParityEnabled() && process.env.OPENOX_CHILDREN === "1";
/** Decision 0104: how much of the chats one search reads before it says it is not complete (entries, and milliseconds), how many entries it asks for at a time, and how long it works before it gives the
 * Host's other work a turn; the test knobs shorten all four. Reading is fast (about 15,000 entries a second), so the time is the bound that matters. */
export const recallMaxEntries = () => Math.max(1, Math.floor(milliseconds("OPENOX_RECALL_MAX_ENTRIES", 50_000)));
export const recallMaxMs = () => Math.max(50, milliseconds("OPENOX_RECALL_MAX_MS", 8_000));
export const recallBatch = () => Math.max(1, Math.floor(milliseconds("OPENOX_RECALL_BATCH", 50)));
export const recallYieldMs = () => milliseconds("OPENOX_RECALL_YIELD_MS", 25);
export const personalInitiativeEnabled = () => museParityEnabled() && !phoneHostEnabled() && process.env.OPENOX_PERSONAL_INITIATIVE === "1";
export const quietDiscoveryAvailable = () => personalInitiativeEnabled() || proactiveAgentEnabled() && !evidenceOnlyEnabled();
export const quietDiscoveryEnabled = (settings: Pick<HostSettings, "quietDiscovery">) => quietDiscoveryAvailable() && (settings.quietDiscovery ?? true);
export const vertexADCEnabled = () => process.env.OPENOX_VERTEX_ADC === "1";
/** Decision 0046: workspace hooks that apply only inside the native OpenOx app (switch computer, app notification copy). */
export const nativeAppsEnabled = () => museParityEnabled() && process.env.OPENOX_NATIVE_APPS === "1";
export const nativePermissionEditsEnabled = () => nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled() && process.env.OPENOX_NATIVE_PERMISSION_EDITS === "1";
export const nativeAgentIdentityEnabled = () => process.env.OPENOX_NATIVE_AGENT_IDENTITY === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const nativePortraitPreviewEnabled = () => process.env.OPENOX_NATIVE_PORTRAIT_PREVIEW === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const nativeModelSettingsEnabled = () => process.env.OPENOX_NATIVE_MODEL_SETTINGS === "1" && nativeAppsEnabled() && appShellEnabled() && modelRoutePinEnabled();
export const nativeUpdatesEnabled = () => process.env.OPENOX_NATIVE_UPDATES === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const nativeSideChatsEnabled = () => process.env.OPENOX_NATIVE_SIDE_CHATS === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const nativeBranchesEnabled = () => process.env.OPENOX_NATIVE_BRANCHES === "1" && nativeSideChatsEnabled() && modelRoutePinEnabled();
export const nativeRerunsEnabled = () => process.env.OPENOX_NATIVE_RERUNS === "1" && nativeSideChatsEnabled() && deviceContinuityEnabled();
export const nativeRerunInputsEnabled = () => process.env.OPENOX_NATIVE_RERUN_INPUTS === "1" && nativeRerunsEnabled();
export const nativeReadAloudEnabled = () => process.env.OPENOX_NATIVE_READ_ALOUD === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const readingVoicesEnabled = () => process.env.OPENOX_READING_VOICES === "1" && nativeReadAloudEnabled() && uiPolishEnabled();
export const notificationSettingsEnabled = () => process.env.OPENOX_NOTIFICATION_SETTINGS === "1" && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const routineSettingsEnabled = () => process.env.OPENOX_ROUTINE_SETTINGS === "1" && proactiveMessagesEnabled() && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const browserSettingsEnabled = () => process.env.OPENOX_BROWSER_SETTINGS === "1" && searchEnginesEnabled() && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const nativeChatServicesEnabled = () => process.env.OPENOX_NATIVE_CHAT_SERVICES === "1" && nativeAppsEnabled() && appShellEnabled() && modelRoutePinEnabled();
export const nativeConnectorReviewEnabled = () => process.env.OPENOX_NATIVE_CONNECTOR_REVIEW === "1" && nativeAppsEnabled() && chatSettingsEnabled();
export const connectorSettingsEnabled = () => process.env.OPENOX_CONNECTOR_SETTINGS === "1" && nativeConnectorReviewEnabled() && uiPolishEnabled();
export const storeSettingsEnabled = () => process.env.OPENOX_STORE_SETTINGS === "1" && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const accessPanelsEnabled = () => process.env.OPENOX_ACCESS_PANELS === "1" && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const dataSettingsEnabled = () => process.env.OPENOX_DATA_SETTINGS === "1" && nativeSideChatsEnabled() && uiPolishEnabled();
export const setupSettingsEnabled = () => process.env.OPENOX_SETUP_SETTINGS === "1" && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const signOutReviewEnabled = () => process.env.OPENOX_SIGN_OUT_REVIEW === "1" && nativeAppsEnabled() && uiPolishEnabled() && !phoneHostEnabled();
export const nativeSkillSheetEnabled = () => process.env.OPENOX_NATIVE_SKILL_SHEET === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const nativeBrowserTasksEnabled = () => process.env.OPENOX_NATIVE_BROWSER_TASKS === "1" && nativeAppsEnabled() && appShellEnabled() && multiBrowserEnabled() && !phoneHostEnabled();
export const nativeLinkPressEnabled = () => process.env.OPENOX_NATIVE_LINK_PRESS === "1" && nativeAppsEnabled() && appShellEnabled() && !phoneHostEnabled();
export const checkedFeedEnabled = () => process.env.OPENOX_CHECKED_FEED === "1" && appShellEnabled() && modelRoutePinEnabled();
export const feedPicturesEnabled = () => process.env.OPENOX_FEED_PICTURES === "1" && appShellEnabled() && !phoneHostEnabled();
/** Decision 0051: pairing QR codes open the public pairing page, which hands the invitation to the iPhone app or explains how to get it. */
export const pairPageEnabled = () => nativeAppsEnabled() && process.env.OPENOX_PAIR_PAGE === "1";
/** Decision 0056: the Muse app shell on every client: a floating tab bar, one sidebar with Tabs, Spaces, Connectors and Side chats, glass and motion. */
export const appShellEnabled = () => richAnswersEnabled() && process.env.OPENOX_MUSE_APP_SHELL === "1";
export const phoneRecoveryEnabled = () => appShellEnabled() && process.env.OPENOX_PHONE_RECOVERY === "1";
export const uiPolishEnabled = () => appShellEnabled() && process.env.OPENOX_UI_POLISH === "1";
export const desktopShellEnabled = () => appShellEnabled() && process.env.OPENOX_DESKTOP_SHELL === "1";
export const safeSpaceEnabled = () => appShellEnabled() && process.env.OPENOX_SAFE_SPACE === "1";
/** Decision 0080: every device says where OpenOx runs and whether it keeps working while the person is away, as the Mac app measures it. */
export const alwaysOnEnabled = () => appShellEnabled() && process.env.OPENOX_ALWAYS_ON === "1";
/** Decision 0081: each device keeps an encrypted copy of what it has read, opens it when the Host can't be reached, and keeps queued messages (with files) across restarts. */
export const offlineCopyEnabled = () => appShellEnabled() && process.env.OPENOX_OFFLINE_COPY === "1";
/** Decision 0107 (0105, step 2, 2b-2): a device's copy keeps everything a person can open, but what carries a credential. */
export const fullCopyEnabled = () => offlineCopyEnabled() && process.env.OPENOX_FULL_COPY === "1";
/** Decision 0107 (0105, step 2, 2d-1): a full copy keeps Space pages and the slots their pages read without asking, and a browser runs them from it without the Host. */
export const keptPagesEnabled = () => fullCopyEnabled() && process.env.OPENOX_KEPT_PAGES === "1";
const linkedPageConfigured = () => keptPagesEnabled() && nativeAppsEnabled() && safeSpaceEnabled() && !phoneHostEnabled()
  && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(process.env.OPENOX_PORTABLE_SPACE ?? "");
export const largeLinkedPageEnabled = () => linkedPageConfigured() && process.env.OPENOX_LARGE_LINKED_PAGE === "1";
export const chatLinkReportPath = () => chatSettingsEnabled() && linkedPageConfigured() ? process.env.OPENOX_CHAT_LINK_REPORT : undefined;
/** Decision 0105 (step 3, 3a): changes made on a device without the Host go back as operations: to-dos and goals, each field's latest change winning. */
export const offlineEditsEnabled = () => offlineCopyEnabled() && process.env.OPENOX_OFFLINE_EDITS === "1";
export const deviceContinuityEnabled = () => modelRoutePinEnabled() && fullCopyEnabled() && offlineEditsEnabled() && process.env.OPENOX_DEVICE_CONTINUITY === "1";
export const nativeReplyChoicesEnabled = () => nativeAppsEnabled() && deviceContinuityEnabled() && !phoneHostEnabled() && process.env.OPENOX_NATIVE_REPLY_CHOICES === "1";
/** Decision 0107 (2d-3): a kept Space page's save made while the Host can't be reached waits with the device's changes and goes when it's back. */
export const keptWritesEnabled = () => keptPagesEnabled() && offlineEditsEnabled() && process.env.OPENOX_KEPT_WRITES === "1";
/** Decision 0105, step 1: opening fast. The Host compresses its files and JSON replies for a device that accepts it, and the page's chat view leaves out
 * the messages list it never reads. */
export const fastOpenEnabled = () => process.env.OPENOX_FAST_OPEN === "1";
/** Decision 0105, step 2 (slice 2a): the workspace's change log. Each change gets a number, and a device that was away reads again only what changed. */
export const changeFeedEnabled = () => process.env.OPENOX_CHANGE_FEED === "1";
/** Decision 0082: this Host is the core inside the iPhone app (This iPhone): no browser, computer, folders, connectors, devices or work that runs by itself. */
export const phoneHostEnabled = () => process.env.OPENOX_PHONE_HOST === "1";
/** Decision 0083: joining a computer with data (0068's round 13): the phone's package and the computer's preview, staged copy, commit and Undo. */
export const combineEnabled = () => personalAgentEnabled() && process.env.OPENOX_COMBINE === "1";
/** Decision 0105 (step 4; decision 0117): a device's own agent merges back by difference. A computer keeps the marks of each device's last merge and takes
 * only what changed since: memory lines, goals and to-dos (4a). */
export const combineDifferenceEnabled = () => combineEnabled() && process.env.OPENOX_COMBINE_DIFFERENCE === "1";
export const editOrderEnabled = () => process.env.OPENOX_DEVICE_CONTINUITY === "1" && museParityEnabled() && (offlineEditsEnabled() || combineDifferenceEnabled());
/** Decision 0105 (step 4, 4a-2): This iPhone's core with the gate (the iPhone app's OX_COMBINE_DIFFERENCE): it dates its goals' and to-dos' fields as they
 * change, and gives its package by difference when the app asks. */
export const phoneDifferenceEnabled = () => phoneHostEnabled() && combineDifferenceEnabled();

export function defaultDataDirectory() {
  return process.env.OPENOX_HOST_DATA ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "openox-host");
}

export function hostPaths(data: string): HostPaths {
  return { data, settings: join(data, "host.json"), credentials: join(data, "credentials.json"), devices: join(data, "devices.json"),
    pairing: join(data, "pairing.json"), logs: join(data, "logs"), profiles: join(data, "profiles") };
}

export async function prepareDirectories(paths: HostPaths) {
  for (const path of [paths.data, paths.logs, paths.profiles]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await chmod(path, 0o700);
  }
}

export async function readJSON<T>(path: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(path, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw new Error(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

export async function writeJSON(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function createJSON(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await link(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

/** Decision 0062: page keys and `space:<id>` in Tabs after Main chat (at most four), then the others under them, each once. Decision 0314: `removed` names the
 * pages the person took out of the navigation. It is kept beside the arrangement (`navigationRemoved`), which an earlier version reads as before. */
export type AppNavigation = { tabs: string[]; others: string[]; removed?: string[] };
// Decision 0063: Connectors is a page too.
const navigationPages = new Set(["feed", "ideas", "goals", "computer", "connectors", "library"]);
/** The others lead to what the person has: they stay. */
const removablePages = new Set(["feed", "ideas", "goals"]);
export function appNavigationOf(value: unknown): AppNavigation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { tabs, others, removed = [], ...rest } = value as Record<string, unknown>;
  const known = (item: unknown) => typeof item === "string" && (navigationPages.has(item) || /^space:[A-Za-z0-9-]{1,64}$/.test(item));
  if (Object.keys(rest).length || !Array.isArray(tabs) || !Array.isArray(others) || !Array.isArray(removed) || tabs.length > 4 || others.length > 500) return null;
  const all = [...tabs, ...others, ...removed];
  return all.every(known) && removed.every(page => removablePages.has(page)) && new Set(all).size === all.length
    ? { tabs: [...tabs] as string[], others: [...others] as string[], ...removed.length ? { removed: [...removed] as string[] } : {} } : null;
}

/** A page an earlier version has placed since is there. */
function withRemoved({ tabs, others, removed = [] }: AppNavigation, kept: unknown): AppNavigation {
  const pages = [...new Set([...removed, ...Array.isArray(kept) ? kept : []])].filter(page => removablePages.has(page) && !tabs.includes(page) && !others.includes(page));
  return { tabs, others, ...pages.length ? { removed: pages } : {} };
}
/** The settings as they are written. */
export function keptSettings({ appNavigation, ...settings }: HostSettings) {
  if (!appNavigation) return settings;
  const { removed, ...arrangement } = appNavigation;
  return { ...settings, appNavigation: arrangement, ...removed?.length ? { navigationRemoved: removed } : {} };
}

export async function loadSettings(paths: HostPaths): Promise<HostSettings> {
  const stored = await readJSON<Partial<HostSettings>>(paths.settings, {});
  if (stored.quietDiscovery !== undefined && typeof stored.quietDiscovery !== "boolean") throw new Error("Invalid quiet discovery preference.");
  if (stored.macUnlock !== undefined && stored.macUnlock !== "manual") delete stored.macUnlock;
  if (stored.unlockAlone !== undefined && typeof stored.unlockAlone !== "boolean") delete stored.unlockAlone;
  if (stored.appNavigation !== undefined && !appNavigationOf(stored.appNavigation)) delete stored.appNavigation;
  if (stored.appNavigation) stored.appNavigation = withRemoved(stored.appNavigation, stored.navigationRemoved);
  delete stored.navigationRemoved;
  if (stored.keepAwakeOnPower !== undefined && typeof stored.keepAwakeOnPower !== "boolean") delete stored.keepAwakeOnPower;
  if (stored.finishedLine !== undefined && typeof stored.finishedLine !== "boolean") delete stored.finishedLine;
  if (stored.showActivity !== undefined && typeof stored.showActivity !== "boolean") delete stored.showActivity;
  if (stored.runLimitMinutes !== undefined && !(runLimitChoices as readonly unknown[]).includes(stored.runLimitMinutes)) delete stored.runLimitMinutes;
  for (const key of ["phoneCapabilityShown", "phoneRunReminders", "phoneHeldReminders", "phoneMovedReminders"] as const) {
    if (stored[key] !== undefined && (!Array.isArray(stored[key]) || !stored[key]!.every(value => typeof value === "string" && value.length <= 100))) delete stored[key];
  }
  if (stored.defaultReminderTime !== undefined && stored.defaultReminderTime !== null
    && (typeof stored.defaultReminderTime !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(stored.defaultReminderTime))) {
    throw new Error("The saved default reminder time is invalid. Repair it before starting this Host.");
  }
  if (stored.speechVoice !== undefined && stored.speechVoice !== null && (typeof stored.speechVoice !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(stored.speechVoice))) delete stored.speechVoice;
  if (stored.profile?.id && stored.profile.name) return stored as HostSettings;
  const settings: HostSettings = { ...stored, profile: { id: crypto.randomUUID().toUpperCase(), name: "Personal" } };
  await writeJSON(paths.settings, keptSettings(settings));
  return settings;
}
