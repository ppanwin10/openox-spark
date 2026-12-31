import CoreGraphics
import Foundation
import UniformTypeIdentifiers

extension ComputerAPI.Failure {
    nonisolated var deliveryUncertain: Bool { status == 0 || status == 408 || status >= 500 }

    nonisolated var rerunMessage: String? { rerunResource.map { String(localized: $0) } }
    nonisolated var rerunResource: LocalizedStringResource? {
        guard status == 409 else { return nil }
        return switch code {
        case "rerun_inputs_changed": "Review the original request and its attachments again."
        case "rerun_skill_unavailable": "This skill changed or is unavailable. Check it before trying again."
        case "rerun_text_only": "Choose the original message and edit only its words."
        default: nil
        }
    }
}

nonisolated struct WorkspaceClient: Sendable {
    enum Issue: WorkspaceLocalizedError {
        case notPaired, localSignIn, incompatible, replaced, route, orderChanged, unconfirmed, checkUnavailable, unanswered, attachment, reaction, preview
        case branchUnconfirmed, rerunUnconfirmed, searchSource, skillChanged, skillFile, skillUnconfirmed
        case browserChanged, browserUnconfirmed

        var resource: LocalizedStringResource {
            switch self {
            case .notPaired: "Pair with this computer before opening its workspace."
            case .localSignIn: "Sign in to the Host on this Mac"
            case .incompatible: "This workspace changed. Reopen it before continuing."
            case .replaced: "This workspace changed. Reopen it before continuing."
            case .route: "Check the model and account in the chat menu before sending."
            case .orderChanged: "The order changed on another device. Refresh before moving items."
            case .unconfirmed: "Delivery is unconfirmed. Check the original message before sending again."
            case .checkUnavailable: "Couldn’t check delivery. Your message wasn’t sent again."
            case .unanswered: "Your message was received, but the task ended without a reply."
            case .attachment: "Choose up to 10 files from this chat, each no larger than 1 GiB."
            case .reaction: "Couldn’t confirm the reaction. Refresh the chat to check it."
            case .branchUnconfirmed: "Couldn’t confirm the branch. Check Side chats before trying again."
            case .rerunUnconfirmed: "Couldn’t confirm the replacement. Checking won’t send another message."
            case .preview: "File unavailable"
            case .searchSource: "This search source could not be loaded. Return to the latest messages or search again. Your draft is kept."
            case .skillChanged: "This skill changed. Check the latest version before trying again."
            case .skillFile: "Choose a nonempty .md or .skill file up to 1 MiB."
            case .skillUnconfirmed: "Couldn’t confirm the change. Check the latest list before trying again."
            case .browserChanged: "This browser changed. Review it again."
            case .browserUnconfirmed: "Couldn’t confirm the browser action. Check the page before trying again."
            }
        }
    }

    struct Model: Codable, Equatable, Sendable {
        let provider: String
        let modelId: String
        let connectionId: String?
        let thinkingLevel: String?
        var pinned: Bool { !(connectionId ?? "").isEmpty && !modelId.isEmpty && !provider.isEmpty }
    }

    enum ModelIssue: String, Sendable {
        case policy = "model_policy", access = "model_access", credits = "model_credits", context = "model_context"
        case busy = "model_busy", missing = "model_missing", auth = "provider_auth", limit = "provider_limit"
        case offline = "model_server_offline", unknown

        init?(code: String?) {
            guard let code else { return nil }
            self = Self(rawValue: code) ?? .unknown
        }

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .policy: ui("Your organization blocked this model")
            case .access: ui("This account can’t use this model")
            case .credits: ui("The AI service needs a billing review")
            case .context: ui("This request is too long")
            case .busy: ui("The AI service is busy")
            case .missing: ui("Choose a model")
            case .auth: ui("The AI service didn’t accept the sign-in or key")
            case .limit: ui("The AI service reached a usage limit")
            case .offline: ui("Couldn’t reach the model")
            case .unknown: ui("This request couldn’t be completed.")
            }
        }
    }

    struct Summary: Decodable, Identifiable, Sendable {
        let id: Int
        let title: String
        let lastActivity: Int?
        let model: Model?
        let favorite: Bool
        var unread: Bool
        let busy: Bool
        let archived: Bool?
        let temporary: Bool?
        let background: Bool?
        let mainChat: Bool?
        let sideActions: SideReview?
        /// Decision 0113: finished work waits for the person's look at it.
        let review: Bool?

        var visible: Bool { archived != true && temporary != true && background != true }
    }

    struct Block: Decodable, Identifiable, Equatable, Sendable {
        struct Kind: Decodable, Equatable, Sendable {
            struct Note: Decodable, Equatable, Sendable {
                let kind: String
                let name, summary, text, url, section, domain, provider, connectionId, reason, message, host: String?
                /// Decision 0299: what the Host says about its computer, in both languages, and its one button while that can still be pressed.
                let id, summaryZh, button, buttonZh: String?
                let busy: Bool?
                /// Decision 0300: when something that can't be seen now was seen last. The words leave the time open, for each device to write in its own way.
                let seenAt: Double?
                let chat: Int?
                /// Decision 0100: a pause at a limit, or work cut short.
                let cause, schedule: String?
                let at, limitMs, workedMs: Double?
                let limitSteps, steps, quiet: Int?
                private static let waits = ["blocked", "expired", "failed", "stopped", "interrupted", "unseen"]
                var isUpdate: Bool { !["scheduled", "generation", "settings"].contains(kind) }
                var isWait: Bool { Self.waits.contains(kind) }
                func press(_ ui: WorkspaceStrings) -> String? { ui.code == "zh-Hans" ? buttonZh : button }
                func updateText(_ ui: WorkspaceStrings) -> String? {
                    if kind == "health" { return ui.code == "zh-Hans" ? summaryZh ?? summary : summary }
                    if let summaryZh {
                        return (ui.code == "zh-Hans" ? summaryZh : summary)?.replacingOccurrences(of: "{time}", with: seenAt.map { ui.lately($0) } ?? "")
                    }
                    if kind == "desktop" {
                        switch reason {
                        case "decision": return ui("The app may be waiting for your choice. I haven’t answered.")
                        case "uncertain": return ui("I saw the app but couldn’t confirm the task’s progress.")
                        case "changed": return ui("I paused because I couldn’t verify the original task or the result. Check before resuming.")
                        default: return ui("I couldn’t verify a fresh view of the app. I didn’t take the next step.")
                        }
                    }
                    let host = host ?? "", message = message.map(ui.catalog) ?? ""
                    switch kind {
                    case "blocked":
                        switch reason {
                        case "bridge": return ui("OpenOx isn’t running on \(host), so I can’t carry on yet. I’ll continue by myself once it’s open again.")
                        case "screen": return ui("To carry on, OpenOx needs Screen Recording on \(host). Turn it on in System Settings › Privacy & Security, and I’ll continue by myself.")
                        case "accessibility": return ui("To carry on, OpenOx needs Accessibility on \(host). Turn it on in System Settings › Privacy & Security, and I’ll continue by myself.")
                        case "off": return ui("“Let OpenOx use this Mac” is off on \(host). Turn it on in Settings › Host and connections, and I’ll continue by myself.")
                        case "inUse": return ui("It happened. I’ll do the last step once nobody is using \(host).")
                        default: return ui("\(host) is locked, so I can’t carry on yet. I’ll continue by myself once it’s unlocked, so there’s no need to tell me.")
                        }
                    case "expired": return reason == "unseen" ? ui("I couldn’t see it before the deadline, so I don’t know whether it happened. I’ve stopped waiting.")
                        : ui("It didn’t happen before the deadline, so I’ve stopped waiting.")
                    case "failed":
                        switch reason {
                        case "approval": return ui("The next step needs your approval, which I can’t ask for in the background. Tell me to go on and I’ll ask you here.")
                        case "stayedInUse": return ui("The computer stayed in use, so I didn’t do the last step. Tell me if you still want it.")
                        case "typed": return ui("Someone used the computer after I typed the text, so I didn’t send it. Check it before you send it.")
                        case "unsure": return ui("Someone used the computer as I pressed Return, so I’m not sure it was sent. Please check.")
                        case "partway": return ui("Someone used the computer in the middle of the last step, so I stopped. Part of it may be done. Please check.")
                        case "own": return ui("I couldn’t keep following this: \(message)")
                        case "repeated": return ui("It failed three times in a row, so I’ve paused it: \(message)")
                        case "ended": return ui("This task can’t go on, so it has ended: \(message)")
                        default: return ui("A check couldn’t finish, so I’ve stopped waiting: \(message)")
                        }
                    case "stopped": return ui("Stopped at \(host). I won’t use it for this again until you resume it.")
                    case "interrupted": return reason == "own" ? ui("OpenOx restarted while I was doing this, so I’m not sure it finished. Check it, and tell me if you still want it.")
                        : ui("OpenOx restarted while I was doing this, so I’ve paused it. Check whether it happened before you resume it.")
                    case "terminal": break
                    default: return summary
                    }
                    switch reason {
                    case "decision": return ui("Terminal may be waiting for your choice. I haven’t answered. I’ll keep checking.")
                    case "unchanged": return ui("Terminal showed the same text three times. I can’t tell if the task has stalled. I’ll keep checking.")
                    case "changed": return ui("I paused because I couldn’t verify the original Terminal or the result. Check before resuming.")
                    default: return ui("I can’t confirm progress in Terminal yet. I’ll check again automatically.")
                    }
                }
                var updateSource: URL? {
                    guard kind == "initiative", let url, let source = URL(string: url),
                          HostAddress.origin(of: source) != nil else { return nil }
                    return source
                }
            }
            struct Learned: Decodable, Equatable, Sendable {
                let name, change, title: String
                let entry: Int
                let undone: Bool
            }
            /// Decision 0304: the skills a request made, changed or used, told in the language of its message.
            struct Skills: Decodable, Equatable, Sendable {
                struct Change: Decodable, Equatable, Sendable { let change: String; let names: [String] }
                let changes: [Change]
                let language: String?
            }
            /// Decision 0312: the task a message of the background came from, or that the assistant found it by itself.
            struct Beside: Decodable, Equatable, Sendable { let name, schedule: String?; let found: Bool? }
            struct Item: Decodable, Equatable, Sendable {
                let text, source, progress: String?; let followThrough: Note?; let skillNote: Learned?; let skills: Skills?
                let beside: Beside?
                /// The chat with all of it.
                let opens: Int?
                let reviewCard: ReviewCard?
                let page: OpenPage?
                let phoneCard: PhoneCard?
                let combineCard: CombineCard?
                let downloadedText: String?
            }
            struct Skill: Decodable, Equatable, Sendable { let name: String; let argument: String }
            let type: String
            let run: String?
            let steer: Bool?
            let trace: Trace?
            let text: String?
            let source: String?
            let files: [String]?
            let reply: MessageRef?
            /// Decision 0302: what a sent reply answers, as plain words.
            struct Quoted: Decodable, Equatable, Sendable { let role, text: String }
            let quote: Quoted?
            let language: String?
            var spoken: WorkspaceStrings.Language? { Self.language(language) }
            static func language(_ code: String?) -> WorkspaceStrings.Language? { code == "zh" ? .chinese : code == "en" ? .en : nil }
            let schedule: String?
            let generationRequest: String?
            let skill: Skill?
            var items: [Item]?
            let failure: Bool?
            let modelIssue: String?
            let promptKind, promptId, prompt, title, detail, persistentScope, answer, resolution: String?
            let translated: [String: [String: String]]?
            /// Decision 0303: what the answer of a card that allows more is about: messages to an app, or to a program in one, or commands in a terminal; `allows` names any other permission.
            struct Covers: Decodable, Equatable, Sendable { let action, app: String; let place: String? }
            let covers: Covers?
            let allows: String?
            let options: [String]?
            let secure: Bool?
            /// Where the message stands in the chat's record.
            let entry: Int?
            /// What a form asks for, or the page or computer that is handed over and how that ends.
            let fields: [Field]?
            let page, done, submit: String?
            let login, saveLogin: Bool?
        }
        let id: String
        let kind: Kind
        var note: Kind.Note? { kind.items?.first?.followThrough }
        /// Decision 0312: it looks like any reply, but is a message by itself and no part of the one it stands beside.
        var alone: Bool { kind.items?.first?.beside != nil }
        var learned: Kind.Learned? { kind.items?.first?.skillNote }
        /// A part of the assistant's own reply.
        var speaks: Bool { kind.type == "agentContent" && note == nil && !alone && learned == nil && kind.items?.first?.text != nil }
        var toldSkills: Kind.Skills? { kind.type == "agentContent" ? kind.items?.first?.skills : nil }
        var visibleParts: [Block] {
            guard kind.type == "agentContent", let items = kind.items, items.count > 1 else { return [self] }
            return items.enumerated().map { index, item in
                var part = kind
                part.items = [item]
                return Block(id: index == 0 ? id : "\(id).\(index)", kind: part)
            }
        }
        var procedure: (name: String, description: String, instructions: String)? {
            guard kind.promptKind == "approval", let detail = kind.detail,
                  let fields = try? JSONDecoder().decode([String: String].self, from: Data(detail.utf8)),
                  fields.count == 3, let name = fields["name"], let description = fields["description"],
                  let instructions = fields["instructions"], kind.title == "Create personal skill /\(name)" else { return nil }
            return (name, description, instructions)
        }
        func publicationTitles(for run: Generation.Run) -> [String]? {
            struct Publication: Decodable {
                struct Item: Decodable { let name: String }
                let generationId: UUID
                let items: [Item]
            }
            guard kind.promptKind == "approval", run.awaitingDecision == true,
                  (run.kind == .feed && kind.title == "Publish Feed updates" || run.kind == .ideas && kind.title == "Save actionable Ideas"),
                  let detail = kind.detail,
                  detail.utf8.count <= 32_768, let batch = try? JSONDecoder().decode(Publication.self, from: Data(detail.utf8)),
                  batch.generationId == run.id, batch.items.count <= 10 else { return nil }
            let names = batch.items.map { $0.name.trimmingCharacters(in: .whitespacesAndNewlines) }
            return names.allSatisfy { !$0.isEmpty && $0.count <= 200 } ? names : nil
        }
        var fromPerson: Bool { kind.type == "userText" && kind.schedule == nil && kind.generationRequest == nil }
        var modelFailure: ModelIssue? {
            kind.type == "agentContent" && kind.failure == true ? ModelIssue(code: kind.modelIssue) : nil
        }
        var message: String? { message(.system) }
        func message(_ ui: WorkspaceStrings) -> String? {
            if let modelFailure { return modelFailure.title(ui) }
            if fromPerson {
                if let skill = kind.skill { return "/\(skill.name) \(skill.argument)" }
                return kind.text
            }
            guard kind.type == "agentContent" else { return nil }
            let text = kind.items?.compactMap { item -> String? in
                if let note = item.followThrough, note.isUpdate { return note.said(ui) }
                return item.text ?? item.progress
            }.joined(separator: "\n\n")
            return text == "" ? nil : text
        }
    }

    struct Chat: Decodable, Sendable {
        struct Prompt: Decodable, Equatable, Sendable {
            let id: String
            let prompt: String
            let options: [String]
            let secure, handedOff: Bool?
            let requiresApp, allowsCustomAnswer: Bool
        }
        struct Queued: Decodable, Equatable, Identifiable, Sendable {
            let id, text: String
            let files: [String]
            let steer, held, manual: Bool?
            var attachments: [Attachment] { files.map { Attachment(path: $0, name: ($0 as NSString).lastPathComponent) } }
        }
        /// Decision 0307: a card of work beside this chat, by the name of its task. The chat goes on meanwhile.
        struct Beside: Decodable, Identifiable, Sendable {
            let name: String
            let prompt: Prompt
            let block: Block
            var id: String { prompt.id }
        }
        var summary: Summary
        let blocks: [Block]
        let busy: Bool
        let pendingPrompt: Prompt?
        let background: [Beside]?
        let proactive: ChatEvents?
        let messageActions: MessageActions?
        /// Decision 0303: what no longer asks since the person said so on a card. Nil where the Host doesn't have it, and its cards have their earlier answers.
        let allowed: [String]?
        let nativeBranches, nativeReruns: TurnOffer?
        let nativeReplies: Bool?
        var queued: [Queued]?
        let queueTarget: String?
        let steerable: Bool?
        let error: String?
        let modelIssue: String?
        let modelChanged: Bool?
        let language: String?
        let runStartedAt: Int?
        var needsAttention: Bool { pendingPrompt != nil || queued?.isEmpty == false }
        var footerError: String? {
            guard let error, let modelIssue else { return error }
            let last = blocks.last { $0.kind.failure == true || $0.kind.run != nil || $0.kind.type == "userText" && $0.kind.steer != true }
            return last?.kind.modelIssue == modelIssue ? nil : error
        }
    }

    struct Order: Codable, Equatable, Sendable {
        var tabs: [String]
        var others: [String]
        /// Decision 0314: the pages that were taken out of the navigation; nil where the Host has no such choice.
        var removed: [String]?
        var all: [String] { tabs + others }

        static let removable = ["feed", "ideas", "goals"]

        /// These pages and any Space can go; the others lead to what the person has.
        func canRemove(_ item: String) -> Bool {
            removed != nil && all.contains(item) && (item.hasPrefix("space:") || Self.removable.contains(item))
        }

        /// Without its tab. A Space stays in the Library, and isn't counted among the removed pages.
        func removing(_ item: String) -> Self {
            var next = self
            next.tabs.removeAll { $0 == item }
            next.others.removeAll { $0 == item }
            if !item.hasPrefix("space:") { next.removed = (removed ?? []) + [item] }
            return next
        }

        /// Back beside its neighbour from `before`, in what is there now; nothing else that has changed since goes back. A full row of tabs sends its last one down.
        func back(_ item: String, as before: Self) -> Self {
            var next = self
            next.tabs.removeAll { $0 == item }
            next.others.removeAll { $0 == item }
            next.removed?.removeAll { $0 == item }
            func placed(_ rows: [String], _ old: [String]) -> [String] {
                guard let at = old.firstIndex(of: item) else { return rows }
                var rows = rows
                if let above = old[..<at].last(where: rows.contains), let place = rows.firstIndex(of: above) { rows.insert(item, at: place + 1) }
                else if let below = old[(at + 1)...].first(where: rows.contains), let place = rows.firstIndex(of: below) { rows.insert(item, at: place) }
                else { rows.append(item) }
                return rows
            }
            if before.tabs.contains(item) { next.tabs = placed(next.tabs, before.tabs) } else { next.others = placed(next.others, before.others) }
            if next.tabs.count > 4 { next.others.insert(next.tabs.removeLast(), at: 0) }
            return next
        }

        /// A removed page back: after the tabs while there's room, else first below them.
        func restoring(_ item: String) -> Self {
            guard let removed, removed.contains(item) else { return self }
            var next = self
            next.removed = removed.filter { $0 != item }
            if tabs.count < 4 { next.tabs.append(item) } else { next.others.insert(item, at: 0) }
            return next
        }

        func moving(_ item: String, toTabs: Bool, at index: Int) -> Self {
            guard all.contains(item) else { return self }
            var next = self
            next.tabs.removeAll { $0 == item }
            next.others.removeAll { $0 == item }
            if toTabs {
                next.tabs.insert(item, at: max(0, min(3, index, next.tabs.count)))
                if next.tabs.count > 4 { next.others.insert(next.tabs.removeLast(), at: 0) }
            } else {
                next.others.insert(item, at: max(0, min(index, next.others.count)))
            }
            return next
        }
    }

    struct Index: Sendable {
        var main: Int?
        var chats: [Summary]
        var order: Order
        let spaces: [String: Space]
        let computerPath: String
        let computerTakeOver: Bool
        var defaultModel: Model?
        let modelChoice: Bool
        let canSend: Bool
        let agentName: String
        let agentProfile: AgentProfile?
        let agentPortrait: Portrait?
        let portraitMissing: Bool
        var automaticHelp: Bool?
        let voiceInput, localSpeech, talk, checkedTalk, chatSettings: Bool
        /// Decision 0058: a locked Mac can be unlocked with its password.
        var macUnlock = false
        /// Decision 0080: where it runs, and whether it goes on while the person is away.
        var alwaysOn = false
        let finishedLine, runLimits, permissions: Bool
        var richGoals = false
        var richLibrary = false
        var approvalHistory = false
        var approvalArchive = false
        var richPages = false
        var focusedComposer = false
        var desktopShell = false
        var polishedIdentity = false
        var settingsSections: [SettingsSection] = []
        var clearStatus = false
        /// Decision 0304: whether a chat lists the steps of each request. An older Host has no such choice, and lists them.
        var showActivity: Bool?
        var runSignals = false
        var proactiveAgent = false
        var nativeChatServices = false
        var nativeConnectorReview = false
        var nativeSkillSheet = false
        var nativeBrowserTasks = false
        var browserDesktop = false
        var nativeLinkPress = false
        var nativeReadAloud = false
        var readingVoices = false
        var notificationSettings = false
        var routineSettings = false
        var browserSettings = false
        var shoppingSettings = false
        var connectorSettings = false
        var folderSettings = false
        var storeSettings = false
        var storeExtensions = false
        var accessPanels = false
        var dataSettings = false
        var combinedData = false
        var setupSettings = false
        var setupUsage = false
        var signOutReview = false
        var liveTalk = false
        var coding = CodingOffer()
        var computerUse = false
        var taskGrants = false
        var simpleComputerPage = false

        var agentTabs: [Tab] {
            nativeBrowserTasks ? Tab.allCases : [.activity, .approvals, .identity]
        }

        func reference(for section: SettingsSection) -> URL? {
            guard settingsSections.contains(section) else { return nil }
            return switch section {
            case .help: URL(string: "https://github.com/ppanwin10/openox-spark#readme")
            case .legal: URL(string: "https://github.com/ppanwin10/openox-spark/blob/main/LICENSE")
            default: nil
            }
        }
    }

    private struct Settings: Decodable {
        struct Profile: Decodable { let id: String }
        struct Features: Decodable {
            let appShell, desktopShell, uiPolish, promptClarity: Bool?
            let permissions: Bool?
            let approvalHistory: Bool?
            let approvalArchive: Bool?
            let proactiveAgent, notificationSettings, routineSettings: Bool?
            let browserSettings, webSearch, shopping: Bool?
            let connectorSettings, folders: Bool?
            let storeSettings, secureStore: Bool?
            let accessPanels: Bool?
            let dataSettings, dataControls, combine: Bool?
            let setupSettings, setupUsage: Bool?
            let signOutReview: Bool?
            let nativeChatServices: Bool?
            let nativeConnectorReview: Bool?
            let nativeSkillSheet: Bool?
            let nativeBrowserTasks, browserJobs, multiBrowser: Bool?
            let nativeLinkPress: Bool?
            var offersBrowsers: Bool {
                nativeBrowserTasks == true && appShell == true && richPages == true && browserJobs == true && multiBrowser == true
            }
            let nativeReadAloud, readingVoices: Bool?
            let deviceContinuity: Bool?
            let nativeSideChats, offlineCopy: Bool?
            let richPages: Bool?
            let clearStatus, runSignals: Bool?
            let tabRemoval: Bool?
            let feed: Bool?
            let ideas: Bool?
            let goals: Bool?
            let computerPage, simpleComputerPage: Bool?
            let computerTakeOver: Bool?
            let computerUse, taskGrants: Bool?
            let remoteControl: Bool?
            let connectors: Bool?
            let library, spaces: Bool?
            let personalInitiative, voiceInput, localSpeech, voiceSteer, checkedTalk, liveTalk, chatSettings, runLimits, macUnlock, alwaysOn: Bool?
            var offersLiveTalk: Bool {
                liveTalk == true && checkedTalk == true && localSpeech == true && voiceSteer == true &&
                    voiceInput == true && runSignals == true && deviceContinuity == true
            }
            let runCard, runChanges, reviewCard, reviewKeep: Bool?
            var coding: CodingOffer {
                let runs = clearStatus == true && runSignals == true && runCard == true, changes = runs && runChanges == true, reviews = changes && reviewCard == true
                return CodingOffer(runs: runs, changes: changes, reviews: reviews, keep: reviews && reviewKeep == true)
            }
            var pages: [String] {
                var keys: [String] = []
                if feed == true { keys.append("feed") }
                if ideas == true { keys.append("ideas") }
                if goals == true { keys.append("goals") }
                if computerPage == true || remoteControl == true { keys.append("computer") }
                if connectors == true { keys.append("connectors") }
                if library == true { keys.append("library") }
                return keys
            }
        }
        let profile: Profile
        let contentEpoch: Int
        let modelChoice, modelConnections: Bool?
        let proactiveMessages: Bool?
        let defaultModel: Model?
        let features: Features?
        let appNavigation: Order?
        let quietDiscovery: Bool?
        let showActivity: Bool?
    }

    struct Space: Decodable, Sendable {
        let id, name: String
        let iconRevision: String?
        var key: String { "space:" + id }
        var icon: Artwork? { iconRevision.map { Artwork(id: id, sha256: $0) } }
    }

    private struct Spaces: Decodable {
        let main: [Space]
        let sidebar: [Space]

        func order(pages: [String], saved: Order?, removed: [String]?) throws -> Order {
            let top = main.map(\.key), bottom = sidebar.map(\.key)
            let keys = pages + top + bottom
            guard top.count + bottom.count <= 500, Set(keys).count == keys.count else { throw Issue.incompatible }
            let preferred = ["feed", "ideas", "goals", pages.contains("computer") ? "computer" : "library"]
            var tabs = saved?.tabs.filter { pages.contains($0) || top.contains($0) } ?? pages.filter(preferred.contains)
            var others = saved?.others.filter { pages.contains($0) || bottom.contains($0) } ?? []
            tabs += top.filter { !tabs.contains($0) }
            others = pages.filter { !tabs.contains($0) && !others.contains($0) } + others + bottom.filter { !others.contains($0) }
            let result = Order(tabs: Array(tabs.prefix(4)), others: Array(tabs.dropFirst(4)) + others, removed: removed)
            guard result.all.count == keys.count, Set(result.all) == Set(keys) else { throw Issue.incompatible }
            return result
        }
    }

    private struct ConversationID: Decodable { let id: Int? }
    private struct Conversations: Decodable { let items: [Summary] }
    struct Identity: Decodable {
        struct Agent: Decodable {
            let name: String
            let avatarPath: String?
            let avatarMissing: Bool?
            let revision: Int?
        }
        struct Soul: Decodable { let text: String?; let revision: String? }
        let agent: Agent
        let soul: Soul
        let available, documentAvailable: Bool?
        let nativeEdit, nativeDisplay: NativeScope?
        let portrait: Artwork?
        let portraitVersion: String?
    }

    struct NativeScope: Codable, Hashable, Sendable {
        let connection, device: String
        let epoch: Int
    }

    nonisolated struct PreferenceReview: Codable, Equatable, Sendable {
        let scope: NativeScope
        let revision: String
    }

    private let api: ComputerAPI
    let connection: String
    let device: String?
    let epoch: Int
    let nativeSideChats, offlineCopy: Bool
    let localConsole: Bool

    var chatScope: HostRecord.ChatScope? {
        guard let device, !device.isEmpty else { return nil }
        return HostRecord.ChatScope(profile: connection, device: device, epoch: epoch)
    }

    var screen: WorkspaceScreenClient { WorkspaceScreenClient(api: api, epoch: epoch) }

    func checkScope(_ scope: NativeScope) throws {
        guard scope.device == device, scope.connection == connection, scope.epoch == epoch else { throw Issue.replaced }
    }

    struct ChatEntry: Decodable, Sendable {
        let scope: HostRecord.ChatScope
        let id: Int?
        let main: Bool

        init?(_ text: String) {
            guard text.utf8.count <= 1_024, let entry = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)) else { return nil }
            self = entry
        }
    }

    func checkEntry(_ entry: ChatEntry, in index: Index, for kind: HostRecord.Kind) throws {
        guard entry.scope == chatScope,
              kind == .thisMac && device == "local-host" || kind == .remote && device != "local-host" else { throw Issue.replaced }
        if entry.main {
            guard entry.id == index.main else { throw Issue.replaced }
        } else if let id = entry.id {
            guard id != index.main, index.chats.contains(where: { $0.id == id && $0.visible && $0.mainChat != true }) else {
                throw Issue.replaced
            }
        }
    }

    func matchesAccessHost(_ host: HostRecord) -> Bool {
        guard api.origin == host.origin, api.caFingerprint == host.caFingerprint,
              api.origin.scheme == "https" || HostAddress.isLoopback(api.origin) else { return false }
        return host.kind == .thisMac && HostAddress.isLoopback(host.origin) || host.kind == .remote && host.connectionID == connection
    }

    func events() async throws -> AsyncThrowingStream<ComputerAPI.Event, any Error> { try api.events() }

    static func connect(_ api: ComputerAPI, expectedConnection: String?, kind: HostRecord.Kind = .remote) async throws -> Self {
        let session = try await HostProbe.session(origin: api.origin, cookies: api.cookies, connectionID: expectedConnection, caFingerprint: api.caFingerprint)
        guard session.paired else { throw kind == .thisMac ? Issue.localSignIn : Issue.notPaired }
        let settings = try JSONDecoder().decode(Settings.self, from: await api.request("GET", "/api/settings?workspace=1"))
        guard settings.profile.id == session.host.connectionId, !settings.profile.id.isEmpty else { throw HostProbeError.wrongHost }
        guard settings.features?.appShell == true, settings.contentEpoch >= 0 else { throw Issue.incompatible }
        return Self(api: api, connection: settings.profile.id, device: session.device?.id, epoch: settings.contentEpoch,
                    nativeSideChats: settings.features?.nativeSideChats == true, offlineCopy: settings.features?.offlineCopy == true,
                    localConsole: kind == .thisMac && session.device?.id == "local-host" && session.hostConsole == true)
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        try Task.checkCancellation()
        let data = try await api.request("GET", "/api/" + path, timeout: 12, contentEpoch: epoch)
        try Task.checkCancellation()
        return try JSONDecoder().decode(T.self, from: data)
    }

    func bytes(_ path: String) async throws -> Data { try await api.request("GET", "/api/" + path, contentEpoch: epoch) }

    func write<T: Decodable>(_ method: String, _ path: String, _ value: some Encodable, request: UUID? = nil,
                             viewer: String? = nil, timeout: TimeInterval = 30) async throws -> T {
        try Task.checkCancellation()
        let data = try await api.request(method, "/api/" + path, body: JSONEncoder().encode(value), contentType: "application/json", timeout: timeout,
                                         contentEpoch: epoch, idempotencyKey: request, screen: viewer.map { ($0, false) })
        return try JSONDecoder().decode(T.self, from: data)
    }

    /// A request of the Settings: a file sent or fetched, and an answer of any shape.
    func exchange(_ method: String, _ path: String, body: Data? = nil, file: URL? = nil, type: String? = nil, timeout: TimeInterval = 30) async throws -> Data {
        try Task.checkCancellation()
        return try await api.request(method, "/api/" + path, body: body, file: file, contentType: type, timeout: timeout, contentEpoch: epoch)
    }

    private func currentSettings() async throws -> Settings {
        let settings: Settings = try await get("settings?workspace=1")
        guard settings.profile.id == connection, settings.contentEpoch == epoch else { throw Issue.replaced }
        return settings
    }

    func verifyAccessScope(permissions: Bool) async throws {
        guard let features = try await currentSettings().features, features.appShell == true,
              !permissions || features.permissions == true else { throw Issue.incompatible }
    }

    func richDiscovery(_ page: Page) async throws -> Bool {
        guard let features = try await currentSettings().features, features.appShell == true,
              features.pages.contains(page.path) else { throw Issue.incompatible }
        return features.richPages == true
    }

    private func navigation() async throws -> (Settings, Spaces, Order) {
        async let places: Spaces = get("spaces/navigation")
        let settings = try await currentSettings()
        guard let flags = settings.features, flags.appShell == true else { throw Issue.incompatible }
        let spaces = try await places
        let removed = flags.tabRemoval == true ? settings.appNavigation?.removed ?? [] : nil
        return (settings, spaces, try spaces.order(pages: flags.pages.filter { removed?.contains($0) != true }, saved: settings.appNavigation, removed: removed))
    }

    func chatList() async throws -> [Summary] {
        let list: Conversations = try await get(nativeSideChats ? "conversations?native=1" : "conversations")
        return list.items.filter(\.visible)
    }

    func index() async throws -> Index {
        async let main: ConversationID = get("conversations/main")
        async let list = chatList()
        async let identity: Identity = get("identity?native=1&display=1")
        let (settings, spaces, order) = try await navigation()
        let (id, items, details) = try await (main.id, list, identity)
        let agent = try agentIdentity(from: details)
        let polished = settings.features?.richPages == true && settings.features?.uiPolish == true
        let directSettings = polished && chatScope != nil && (api.origin.scheme == "https" || HostAddress.isLoopback(api.origin))
        let browser = directSettings && settings.features?.permissions == true && settings.features?.webSearch == true &&
            settings.features?.browserSettings == true
        let connectorReview = settings.features?.nativeConnectorReview == true && settings.features?.chatSettings == true &&
            settings.features?.connectors == true && chatScope != nil
        let connectors = directSettings && connectorReview && settings.features?.permissions == true && settings.features?.connectorSettings == true
        let store = directSettings && settings.features?.permissions == true && settings.features?.secureStore == true &&
            settings.features?.storeSettings == true
        let data = directSettings && nativeSideChats && settings.features?.dataControls == true && settings.features?.dataSettings == true
        let setup = directSettings && settings.features?.permissions == true && settings.features?.setupSettings == true
        return Index(main: id, chats: items, order: order,
                     spaces: Dictionary(uniqueKeysWithValues: (spaces.main + spaces.sidebar).map { ($0.key, $0) }),
                     computerPath: settings.features?.computerPage == true ? "computer" : "desktop",
                     computerTakeOver: settings.features?.computerTakeOver == true && settings.features?.computerPage == true,
                     defaultModel: settings.defaultModel, modelChoice: settings.modelChoice == true && settings.modelConnections == true,
                     canSend: settings.features?.deviceContinuity == true, agentName: details.agent.name,
                     agentProfile: agent.editable, agentPortrait: agent.portrait, portraitMissing: details.agent.avatarMissing == true,
                     automaticHelp: settings.features?.personalInitiative == true ? settings.quietDiscovery : nil,
                     voiceInput: settings.features?.voiceInput == true, localSpeech: settings.features?.localSpeech == true,
                     talk: settings.features?.voiceSteer == true, checkedTalk: settings.features?.checkedTalk == true,
                     chatSettings: settings.features?.chatSettings == true, macUnlock: settings.features?.macUnlock == true, alwaysOn: settings.features?.alwaysOn == true,
                     finishedLine: settings.proactiveMessages == true, runLimits: settings.features?.runLimits == true,
                     permissions: settings.features?.permissions == true,
                     richGoals: settings.features?.richPages == true && settings.features?.goals == true,
                     richLibrary: settings.features?.richPages == true && settings.features?.library == true && settings.features?.spaces == true,
                     approvalHistory: settings.features?.approvalHistory == true,
                     approvalArchive: settings.features?.approvalArchive == true,
                     richPages: settings.features?.richPages == true,
                     focusedComposer: settings.features?.uiPolish == true && settings.features?.promptClarity == true,
                     desktopShell: settings.features?.desktopShell == true,
                     polishedIdentity: polished,
                     settingsSections: polished && settings.features?.permissions == true && chatScope != nil ? SettingsSection.allCases : [],
                     clearStatus: settings.features?.clearStatus == true, showActivity: settings.showActivity,
                     runSignals: settings.features?.runSignals == true, proactiveAgent: settings.features?.proactiveAgent == true,
                     nativeChatServices: settings.features?.nativeChatServices == true && chatScope != nil,
                     nativeConnectorReview: connectorReview,
                     nativeSkillSheet: settings.features?.nativeSkillSheet == true && settings.features?.richPages == true && chatScope != nil,
                     nativeBrowserTasks: settings.features?.offersBrowsers == true && chatScope != nil &&
                         (api.origin.scheme == "https" || HostAddress.isLoopback(api.origin)),
                     browserDesktop: settings.features?.remoteControl == true,
                     nativeLinkPress: settings.features?.nativeLinkPress == true && settings.features?.richPages == true && chatScope != nil,
                     nativeReadAloud: settings.features?.nativeReadAloud == true && chatScope != nil,
                     readingVoices: directSettings && settings.features?.readingVoices == true && settings.features?.nativeReadAloud == true,
                     notificationSettings: directSettings && settings.features?.notificationSettings == true,
                     routineSettings: directSettings && settings.features?.routineSettings == true && settings.proactiveMessages == true,
                     browserSettings: browser, shoppingSettings: browser && settings.features?.shopping == true,
                     connectorSettings: connectors, folderSettings: connectors && settings.features?.folders == true,
                     storeSettings: store, storeExtensions: store && settings.features?.browserJobs == true,
                     accessPanels: directSettings && settings.features?.permissions == true && settings.features?.accessPanels == true,
                     dataSettings: data, combinedData: data && settings.features?.combine == true,
                     setupSettings: setup, setupUsage: setup && settings.features?.setupUsage == true,
                     signOutReview: directSettings && settings.features?.signOutReview == true,
                     liveTalk: chatScope != nil && settings.features?.offersLiveTalk == true &&
                        (api.origin.scheme == "https" || HostAddress.isLoopback(api.origin)), coding: settings.features?.coding ?? .init(),
                     computerUse: settings.features?.computerUse == true,
                     taskGrants: settings.features?.taskGrants == true, simpleComputerPage: settings.features?.simpleComputerPage == true)
    }

    func verifyLiveTalk() async throws {
        guard chatScope != nil, api.origin.scheme == "https" || HostAddress.isLoopback(api.origin),
              try await currentSettings().features?.offersLiveTalk == true else { throw Issue.incompatible }
    }

    func setAutomaticHelp(_ enabled: Bool) async throws {
        let result: Settings = try await write("PUT", "settings/quiet-discovery", ["enabled": enabled])
        guard result.profile.id == connection, result.contentEpoch == epoch, result.quietDiscovery == enabled else { throw Issue.replaced }
    }

    func setActivityShown(_ shown: Bool) async throws {
        let result: Settings = try await write("PUT", "settings/show-activity", ["enabled": shown])
        guard result.profile.id == connection, result.contentEpoch == epoch, result.showActivity == shown else { throw Issue.replaced }
    }

    func activityShown() async throws -> Bool? { try await currentSettings().showActivity }

    func automaticHelp() async throws -> Bool? {
        let settings = try await currentSettings()
        return settings.features?.personalInitiative == true ? settings.quietDiscovery : nil
    }

    func voiceEngine(in id: Int?) async throws -> String {
        struct Choice: Decodable { let engine: String }
        let result: Choice = try await get("media/dictation?version=2" + (id.map { "&conversation=\($0)" } ?? ""))
        return result.engine
    }

    /// What was said in a recording (`audio/mp4`), written down by the service this workspace has chosen.
    func transcribe(_ recording: Data, engine: String, in id: Int?) async throws -> String {
        struct Words: Decodable { let text: String }
        let path = "/api/media/transcriptions?engine=\(ComputerAPI.segment(engine))" + (id.map { "&conversation=\($0)" } ?? "")
        let data = try await api.request("POST", path, body: recording, contentType: "audio/mp4", timeout: 75, contentEpoch: epoch)
        return try JSONDecoder().decode(Words.self, from: data).text
    }

    func markRead(_ id: Int) async throws {
        struct Read: Decodable { let read: Bool }
        let result: Read = try await write("POST", "conversations/\(id)/read", [String: String]())
        guard result.read else { throw Issue.incompatible }
    }

    func fileContents(_ path: String, limit: Int) async throws -> Data {
        do {
            let data = try await api.contents(of: path, limit: limit, contentEpoch: epoch)
            try await verifyAccessScope(permissions: false)
            return data
        } catch let error as URLError where error.code == .dataLengthExceedsMaximum { throw Issue.preview }
    }

    func mediaBytes(_ path: String, limit: Int, searchTarget: UUID? = nil) async throws -> Data {
        do { return try await api.mediaContents(path, searchTarget: searchTarget, limit: limit, contentEpoch: epoch) }
        catch let error as URLError where error.code == .dataLengthExceedsMaximum { throw Issue.preview }
    }

    /// An HTML file as the Host gives it to a frame of its own.
    func framePage(_ path: String, version: String) async throws -> (page: Data, policy: String?) {
        try await api.framePage("/api/files/frame?path=" + ComputerAPI.segment(path) + "&v=" + ComputerAPI.segment(version), contentEpoch: epoch)
    }

    /// What an HTML file asks of the Host, with this device's own right to it: the last line of the answer.
    func pageCall(_ step: String, _ body: Data) async throws -> Data {
        let answer = try await api.request("POST", "/api/canvas/" + step, body: body, contentType: "application/json", timeout: 600, contentEpoch: epoch)
        return answer.split(separator: 0x0A).last.map { Data($0) } ?? Data()
    }

    /// Adds a file of this device to the workspace's.
    func addFile(_ data: Data, at path: String) async throws -> (path: String, size: Int) {
        struct Receipt: Decodable { let path: String; let size: Int }
        let answer = try await api.request("PUT", "/api/files/content?path=" + ComputerAPI.segment(path), body: data,
                                           contentType: "application/octet-stream", timeout: 15, contentEpoch: epoch)
        let receipt = try JSONDecoder().decode(Receipt.self, from: answer)
        return (receipt.path, receipt.size)
    }

    /// Part of a file, and how large the whole of it is.
    func filePart(_ path: String, from start: Int64, count: Int, search: UUID? = nil) async throws -> (data: Data, total: Int64, type: String?) {
        try await api.part(Self.contentRoute(path, search: search), from: start, count: count, contentEpoch: epoch)
    }

    /// The whole file, written to disk as it arrives; whoever asks moves it from there.
    func downloadFile(_ path: String, search: UUID? = nil) async throws -> URL {
        try await api.download(Self.contentRoute(path, search: search), contentEpoch: epoch)
    }

    private static func contentRoute(_ path: String, search: UUID?) -> String {
        search.map { "/api/search/targets/\($0.uuidString.lowercased())/content" } ?? "/api/files/content?path=" + ComputerAPI.segment(path)
    }

    func searchDownload(_ id: String) async throws -> Data {
        guard let reference = UUID(uuidString: id) else { throw Issue.incompatible }
        let data = try await api.searchContents(reference, limit: 32 * 1024 * 1024, contentEpoch: epoch)
        try await verifyAccessScope(permissions: false)
        return data
    }

    struct ReadingOffer: Decodable, Equatable, Sendable {
        let connection, device, voice: String
        let epoch: Int
        var scope: NativeScope { NativeScope(connection: connection, device: device, epoch: epoch) }
    }

    func readingOffer() async throws -> ReadingOffer? {
        struct Status: Decodable { let nativeReading: ReadingOffer? }
        let status: Status = try await get("media?native=1")
        if let offer = status.nativeReading { try checkScope(offer.scope) }
        return status.nativeReading
    }

    struct ReadingVoice: Decodable, Identifiable, Equatable, Sendable {
        let id, language, description: String
        let `default`: Bool

        var name: String {
            let words = id.split(whereSeparator: { "_.-".contains($0) }).map { $0.prefix(1).uppercased() + $0.dropFirst() }
            return words.isEmpty ? id : words.joined(separator: " ")
        }

        func languageName(_ ui: WorkspaceStrings) -> String {
            language.isEmpty ? "" : ui.formatLocale.localizedString(forIdentifier: language) ?? language
        }
    }

    struct ReadingVoices: Decodable, Sendable {
        typealias Review = PreferenceReview
        struct Choice: Encodable {
            let voice: String
            let review: Review
        }
        let voices: [ReadingVoice]
        let selected: String?
        let review: Review

        private enum Field: CodingKey { case voices, selected, review }
        init(from decoder: Decoder) throws {
            let data = try decoder.container(keyedBy: Field.self)
            voices = try data.decode([ReadingVoice].self, forKey: .voices)
            selected = try data.decode(String?.self, forKey: .selected)
            review = try data.decode(Review.self, forKey: .review)
        }

        func current(language: String) -> ReadingVoice? {
            if let selected { return voices.first { $0.id == selected } }
            return voices.first { $0.default && $0.language == language } ?? voices.first { $0.default } ?? voices.first
        }

        func current(in ui: WorkspaceStrings) -> ReadingVoice? {
            current(language: ui.formatLocale.language.languageCode?.identifier == "zh" ? "zh" : "en")
        }

        func matching(_ text: String, ui: WorkspaceStrings) -> [ReadingVoice] {
            let query = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !query.isEmpty else { return voices }
            return voices.filter { voice in
                [voice.name, voice.description, voice.languageName(ui)].contains {
                    $0.range(of: query, options: .caseInsensitive, locale: ui.formatLocale) != nil
                }
            }
        }

        func choice(_ voice: ReadingVoice) throws -> Choice {
            guard voices.contains(voice) else { throw Issue.replaced }
            return Choice(voice: voice.id, review: review)
        }
    }

    func readingVoices() async throws -> ReadingVoices {
        let result: ReadingVoices = try await get("media/voices?review=1")
        try checkScope(result.review.scope)
        func valid(_ id: String) -> Bool {
            id.range(of: #"^[A-Za-z0-9_.-]{1,64}\z"#, options: .regularExpression) != nil
        }
        guard Artwork.validDigest(result.review.revision), result.selected.map(valid) != false, result.voices.count <= 200,
              Set(result.voices.map(\.id)).count == result.voices.count,
              result.voices.allSatisfy({ valid($0.id) && $0.language.utf16.count <= 16 && $0.description.utf16.count <= 200 })
        else { throw Issue.incompatible }
        return result
    }

    func selectVoice(_ voice: ReadingVoice, in list: ReadingVoices) async throws -> ReadingVoices {
        struct Receipt: Decodable { let selected: String }
        try checkScope(list.review.scope)
        let receipt: Receipt = try await write("PUT", "media/voices/selection", list.choice(voice))
        guard receipt.selected == voice.id else { throw Issue.unconfirmed }
        let current = try await readingVoices()
        guard current.selected == voice.id, current.voices.contains(voice) else { throw Issue.unconfirmed }
        return current
    }

    func sampleBytes(_ voice: ReadingVoice, in list: ReadingVoices, limit: Int) async throws -> Data {
        try checkScope(list.review.scope)
        let body = try JSONEncoder().encode(list.choice(voice))
        let (data, response) = try await api.reading(body, limit: limit, contentEpoch: epoch, sample: true)
        guard response.mimeType == "audio/wav",
              response.value(forHTTPHeaderField: "X-OpenOx-Voice") == "\(voice.id):\(list.review.revision)"
        else { throw Issue.preview }
        return data
    }

    func readingBytes(_ target: MessageTarget, answer: String, offer: ReadingOffer, index: Int, limit: Int) async throws -> (Data, Int) {
        struct Input: Encodable {
            let device, voice: String
            let ref: MessageRef
            let answer: String
            let index: Int
        }
        guard target.role == "assistant", !answer.isEmpty, answer.utf16.count <= 100_000, (0..<256).contains(index) else { throw Issue.incompatible }
        try checkScope(offer.scope)
        try validate(target.ref, in: target.ref.conversationId)
        let digest = Self.digest(Data(answer.utf8))
        let input = Input(device: offer.device, voice: offer.voice, ref: target.ref, answer: digest, index: index)
        let (data, response) = try await api.reading(JSONEncoder().encode(input), limit: limit, contentEpoch: epoch)
        guard response.mimeType == "audio/wav", let value = response.value(forHTTPHeaderField: "X-OpenOx-Reading"),
              let raw = value.split(separator: ":").last, let count = Int(raw), count > index, count <= 256,
              value == "\(digest):\(index):\(count)" else { throw Issue.preview }
        return (data, count)
    }

    func cardPicture(_ url: URL) async throws -> CGImage {
        try await verifyAccessScope(permissions: false)
        let data = try await api.cardImage(url, contentEpoch: epoch)
        try await verifyAccessScope(permissions: false)
        return try Self.decodePicture(data)
    }

    func spaceIcon(_ mark: Artwork) async throws -> CGImage {
        guard mark.valid, let id = UUID(uuidString: mark.id), chatScope != nil,
              api.origin.scheme == "https" || HostAddress.isLoopback(api.origin) else { throw Issue.preview }
        try Task.checkCancellation()
        let bytes = try await api.spaceIcon(id, revision: mark.sha256, contentEpoch: epoch)
        return try Self.decodePicture(bytes, expected: .png, maximumDimension: 96)
    }

    func vectorPortrait(_ version: String) async throws -> CGImage {
        guard Artwork.validDigest(version), chatScope != nil,
              api.origin.scheme == "https" || HostAddress.isLoopback(api.origin) else { throw Issue.preview }
        try Task.checkCancellation()
        let data = try await api.agentPortrait(version, contentEpoch: epoch)
        try await verifyAccessScope(permissions: false)
        let image = try Self.decodePicture(data, expected: .png, portrait: true, maximumDimension: 384)
        guard image.width == 384, image.height == 384 else { throw Issue.preview }
        return image
    }

    func feedPicture(_ entry: Discovery, slot: String) async throws -> CGImage {
        guard chatScope == entry.scope else { throw Issue.replaced }
        guard let post = UUID(uuidString: entry.id), let ref = entry.item.pictureRef,
              entry.pictures.contains(where: { $0.id == slot }) else { throw Issue.preview }
        try Task.checkCancellation()
        let data = try await api.feedPicture(post, slot: slot, ref: ref, contentEpoch: epoch)
        let picture = try Self.decodePicture(data)
        try await verifyAccessScope(permissions: false)
        return picture
    }

    func uploadPortrait(_ local: LocalPortrait, for original: AgentProfile) async throws -> Portrait {
        guard try await currentAgent() == original else { throw Issue.replaced }
        try Task.checkCancellation()
        let route = "/api/files/content?path=" + ComputerAPI.segment(local.path)
        _ = try await api.request("PUT", route, body: local.data, contentType: "application/octet-stream", contentEpoch: epoch)
        return try await checkPortraitUpload(local)
    }

    func importSkill(_ file: SkillFile) async throws -> String {
        guard chatScope != nil, try await currentSettings().features?.nativeSkillSheet == true else { throw Issue.replaced }
        try Task.checkCancellation()
        let result = try await api.request("POST", "/api/skills/import", body: file.data, contentType: "application/octet-stream", contentEpoch: epoch)
        let receipt = try JSONDecoder().decode(SkillListing.self, from: result)
        guard receipt.source == "profile", receipt.deletable, !receipt.name.isEmpty, let revision = receipt.useRevision,
              !revision.isEmpty else { throw Issue.skillUnconfirmed }
        let saved = try await skill(receipt.name)
        guard saved.personal, saved.useRevision == revision else { throw Issue.skillUnconfirmed }
        return saved.name
    }

    func document(_ path: String) async throws -> Document {
        guard Document.supports(path) else { throw Issue.preview }
        let data = try await fileContents(path, limit: 1_048_576)
        guard let text = String(data: data, encoding: .utf8), !text.contains("\0") else { throw Issue.preview }
        return Document(path: path, text: text)
    }

    func pressHealth(_ id: String, language: String) async throws {
        struct Receipt: Decodable { let done: Bool }
        let receipt: Receipt = try await write("POST", "computer/health", ["id": id, "language": language])
        guard receipt.done else { throw Issue.replaced }
    }

    func undoSkill(_ entry: Int, in id: Int) async throws {
        struct Receipt: Decodable { let undone: Bool }
        let receipt: Receipt = try await write("POST", "conversations/\(id)/skill-undo", ["entry": entry])
        guard receipt.undone else { throw Issue.replaced }
    }

    func answer(_ prompt: Chat.Prompt, in id: Int, option: String, review: Generation.Decision? = nil) async throws {
        struct Reply: Decodable { let answered: Bool }
        let answer = option.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !answer.isEmpty, answer.utf16.count <= 2_000, prompt.options.contains(answer) || prompt.allowsCustomAnswer else {
            throw Issue.incompatible
        }
        let current = if let review { try await generationChat(review.source) } else { try await chat(id) }
        guard current.summary.id == id, let decision = current.decision(about: prompt) else { throw Issue.replaced }
        if let review {
            guard review.source.run.awaitingDecision == true, review.id == prompt.id, review.chat.pendingPrompt == prompt,
                  review.chat.decision == decision else { throw Issue.replaced }
        }
        let result: Reply = try await write("POST", "conversations/\(id)/respond", ["promptId": prompt.id, "answer": answer])
        guard result.answered else { throw Issue.replaced }
    }

    func stop(_ id: Int, started: Int?) async throws {
        struct Reply: Decodable { let wasRunning: Bool }
        let current = try await chat(id)
        guard current.busy, current.runStartedAt == started else { throw Issue.replaced }
        let result: Reply = try await write("POST", "conversations/\(id)/stop" + (started.map { "?started=\($0)" } ?? ""), [String: Int]())
        guard result.wasRunning else { throw Issue.replaced }
    }

    func save(_ order: Order, replacing previous: Order) async throws {
        struct Saved: Decodable { let appNavigation: Order }
        guard order != previous else { return }
        let next = order.all + (order.removed ?? []), known = previous.all + (previous.removed ?? [])
        guard next.count == known.count, Set(next) == Set(known), try await navigation().2 == previous else { throw Issue.orderChanged }
        let result: Saved = try await write("PUT", "settings/app-navigation", order)
        guard result.appNavigation.tabs == order.tabs, result.appNavigation.others == order.others,
              result.appNavigation.removed ?? [] == order.removed ?? [] else { throw Issue.orderChanged }
    }

    /// Decision 0314: a Space back in the navigation, where it stood.
    func placeBack(_ key: String, as before: Order) async throws {
        try await place(key, before.tabs.contains(key) ? "main" : "sidebar")
        let now = try await navigation().2
        try await save(now.back(key, as: before), replacing: now)
    }

    /// Decision 0314: where a Space stands: "main" in Tabs, "sidebar" below them, "hidden" only in the Library.
    func place(_ key: String, _ placement: String) async throws {
        struct Current: Decodable { let revision: Int }
        struct Change: Encodable { let expectedRevision: Int; let placement: String }
        let path = "spaces/" + ComputerAPI.segment(String(key.dropFirst("space:".count)))
        let current: Current = try await get(path)
        let _: Current = try await write("PATCH", path, Change(expectedRevision: current.revision, placement: placement))
    }

    func chat(_ id: Int, nativeReplies: Bool = false) async throws -> Chat {
        let query = nativeReplies ? "?native=1" : nativeSideChats ? "?side=1" : ""
        let view: Chat = try await get("conversations/\(id)" + query)
        guard view.summary.id == id, view.summary.visible else { throw Issue.replaced }
        return view
    }

    func reserve(main: Bool, model: Model) async throws -> Int {
        guard model.pinned else { throw Issue.route }
        let result: ConversationID = try await write("POST", main ? "conversations/main" : "conversations", ["model": model])
        guard let id = result.id, id >= 0 else { throw Issue.incompatible }
        return id
    }

    private struct Proof: Decodable {
        enum Status: String, Decodable { case placed, done, unanswered }
        let requestId: UUID
        let accepted: Bool?
        let inputApplied: Bool
        let replayed: Bool
        let status: Status

        func verify(_ request: UUID, checking: Bool) throws {
            guard requestId == request, inputApplied != replayed,
                  checking ? replayed && accepted != false : accepted == true else {
                throw checking ? Issue.checkUnavailable : Issue.unconfirmed
            }
            if status == .unanswered {
                guard replayed else { throw Issue.unconfirmed }
                throw Issue.unanswered
            }
        }
    }

    func attach(_ url: URL, to id: Int, model: Model) async throws -> Attachment {
        guard url.isFileURL else { throw Issue.attachment }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let attributes = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard attributes.isRegularFile == true, attributes.isSymbolicLink != true,
              let size = attributes.fileSize, size <= 1_073_741_824 else { throw Issue.attachment }
        guard model.pinned, try await chat(id).summary.model == model else { throw Issue.route }
        try Task.checkCancellation()
        let path = "/api/conversations/\(id)/attachments?name=" + ComputerAPI.segment(url.lastPathComponent)
        let data = try await api.request("POST", path, file: url, timeout: 600, contentEpoch: epoch)
        struct Stored: Decodable { let path, name: String }
        let stored = try JSONDecoder().decode(Stored.self, from: data)
        let file = Attachment(path: stored.path, name: stored.name)
        guard file.belongs(to: id) else { throw Issue.attachment }
        return file
    }

    func send(_ text: String, to id: Int, model: Model, requestID: UUID,
              attachments: [Attachment] = [], reply: MessageRef? = nil, afterMessage: MessageRef? = nil) async throws {
        struct Submission: Encodable {
            let text: String
            let expectedModel: Model
            let requestId: String
            let attachments: [String]
            let reply, afterMessage: MessageRef?
        }
        guard model.pinned else { throw Issue.route }
        guard attachments.count <= Attachment.limit, attachments.allSatisfy({ $0.belongs(to: id) }) else { throw Issue.attachment }
        if let reply { try validate(reply, in: id) }
        if let afterMessage {
            try validate(afterMessage, in: id)
            guard reply == nil, attachments.isEmpty, !text.isEmpty, !text.hasPrefix("/"),
                  text.unicodeScalars.count <= 80 else { throw Issue.incompatible }
        }
        let value = Submission(text: text, expectedModel: model, requestId: requestID.uuidString.lowercased(),
                               attachments: attachments.map(\.path), reply: reply, afterMessage: afterMessage)
        let proof: Proof
        do { proof = try await write("POST", "conversations/\(id)/messages", value) }
        catch let error as ComputerAPI.Failure where error.deliveryUncertain { throw Issue.unconfirmed }
        catch is DecodingError { throw Issue.unconfirmed }
        try proof.verify(requestID, checking: false)
    }

    func receipt(for requestID: UUID, in id: Int) async throws {
        let proof: Proof
        do { proof = try await get("conversations/\(id)/submissions/\(requestID.uuidString.lowercased())") }
        catch let error as ComputerAPI.Failure where error.deliveryUncertain { throw Issue.checkUnavailable }
        catch is DecodingError { throw Issue.checkUnavailable }
        try proof.verify(requestID, checking: true)
    }

    enum Tab: String, CaseIterable, Identifiable, Sendable {
        case activity, approvals, browsers, identity
        var id: String { rawValue }
    }

    struct BrowserTask: Decodable, Equatable, Identifiable, Sendable {
        let id: UUID
        let conversationId: Int
        let title, label, site: String
        let readOnly: Bool
        /// Decision 0307: work beside that chat has it open. It is there for as long as that goes on, and the chat's Stop isn't for it.
        let beside: Bool?
        var key: String { id.uuidString.lowercased() }
        private func displayLabel(_ ui: WorkspaceStrings) -> String { label == "Browser" ? ui("Browser") : label }
        func subtitle(_ ui: WorkspaceStrings) -> String {
            if readOnly { return [ui("Read only"), site].filter { !$0.isEmpty }.joined(separator: " · ") }
            return site.isEmpty ? displayLabel(ui) : site
        }
        var name: String { name(.system) }
        func name(_ ui: WorkspaceStrings) -> String {
            let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? displayLabel(ui) : text
        }
        func draft(_ ui: WorkspaceStrings) -> String {
            site.isEmpty ? ui("Take over the browser I opened and continue from where I left it.") :
                ui("Take over the browser I opened on \(site) and continue from where I left it.")
        }
        var valid: Bool {
            conversationId > 0 && !name.isEmpty && site.utf8.count <= 512 &&
                site.rangeOfCharacter(from: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "/?#@"))) == nil
        }
        func path(_ action: String = "") -> String {
            ofChat ? "pages/\(key)\(action)?native=1&conversation=\(conversationId)" : "pages/\(key)\(action)?viewer=1"
        }
        var ofChat: Bool { conversationId > 0 }
        static func signIn(_ id: UUID, for title: String) -> Self {
            Self(id: id, conversationId: 0, title: title, label: "Browser", site: "", readOnly: false, beside: nil)
        }
    }

    struct BrowserInput: Encodable, Sendable {
        enum Kind: String, Encodable, Sendable { case tap, scroll, touch, key, text, navigate, back, forward, reload, mouse }
        struct Touch: Encodable, Sendable {
            struct Point: Encodable, Sendable {
                let id = 0
                let x, y: Double
            }
            let kind: String
            let at: Double
            let points: [Point]
        }
        let type: Kind
        var x, y, deltaX, deltaY: Double?
        var key, text, url: String?
        var events: [Touch]?
        var sentAt: Double?
        var kind, button: String?
        var buttons, clicks, modifiers: Int?
    }

    private struct BrowserResult: Decodable {
        let page: BrowserTask
        let related: [BrowserTask]?
    }

    func browserTasks() async throws -> [BrowserTask] {
        struct Listing: Decodable { let pages: [BrowserTask] }
        let result: Listing = try await get("pages?native=1")
        guard result.pages.allSatisfy(\.valid), Set(result.pages.map(\.id)).count == result.pages.count else { throw Issue.browserChanged }
        return result.pages
    }

    func browserPage(_ item: BrowserTask, includingTabs: Bool = false) async throws -> (page: BrowserTask, tabs: [BrowserTask]) {
        guard item.ofChat else {
            struct Open: Decodable { struct Page: Decodable { let id: UUID }; let page: Page }
            let result: Open = try await get(item.path())
            guard result.page.id == item.id else { throw Issue.browserChanged }
            return (item, [item])
        }
        let result: BrowserResult = try await get(item.path() + (includingTabs ? "&tabs=1" : ""))
        guard result.page.valid, result.page.id == item.id, result.page.conversationId == item.conversationId,
              result.page.readOnly == item.readOnly else { throw Issue.browserChanged }
        let tabs = result.related ?? [result.page]
        guard tabs.contains(result.page), Set(tabs.map(\.id)).count == tabs.count,
              tabs.allSatisfy({ $0.valid && $0.conversationId == item.conversationId }) else { throw Issue.browserChanged }
        return (result.page, tabs)
    }

    func reviewBrowser(_ item: BrowserTask) async throws -> BrowserTask {
        guard try await browserPage(item).page == item else { throw Issue.browserChanged }
        return item
    }

    func newBrowser() async throws -> BrowserTask {
        guard chatScope != nil, try await currentSettings().features?.offersBrowsers == true else { throw Issue.incompatible }
        let chat: ConversationID = try await write("POST", "conversations", [String: Int]())
        guard let id = chat.id, id > 0 else { throw Issue.browserUnconfirmed }
        let result: BrowserResult = try await write("POST", "pages?native=1", ["conversation": id])
        guard result.page.valid, result.page.conversationId == id, result.page.site.isEmpty, !result.page.readOnly else { throw Issue.browserUnconfirmed }
        return try await reviewBrowser(result.page)
    }

    func closeBrowser(_ item: BrowserTask) async throws {
        struct Reply: Decodable { let closed: Bool }
        let result: Reply = try await write("DELETE", item.path(), ["title": item.title, "site": item.site])
        guard result.closed else { throw Issue.browserUnconfirmed }
    }

    func browserThumbnail(_ item: BrowserTask) async throws -> CGImage {
        let data = try await api.browserThumbnail(item.path("/snapshot"), epoch: epoch)
        return try Self.decodePicture(data, expected: .jpeg, maximumDimension: 1600, thumbnailSize: 256)
    }

    @concurrent func watchBrowser(_ item: BrowserTask, width: Int, height: Int, mobile: Bool,
                                  receive: @escaping @MainActor @Sendable (WorkspaceScreenClient.Frame) async throws -> Bool) async throws {
        let path = "/api/" + item.path("/stream") + "&width=\(width)&height=\(height)" + (mobile ? "&mobile=1" : "")
        try await api.frameEvents(path, epoch: epoch) { name, data in
            guard name == "frame" else { throw Issue.browserChanged }
            let frame = try WorkspaceScreenClient.Frame(data)
            try Task.checkCancellation()
            return try await receive(frame)
        }
    }

    /// The live page with this address, for a card that hands it over.
    @concurrent func watchPage(_ page: String, width: Int, height: Int, mobile: Bool,
                               receive: @escaping @MainActor @Sendable (WorkspaceScreenClient.Frame) async throws -> Bool) async throws {
        let path = "/api/pages/\(ComputerAPI.segment(page))/stream?width=\(width)&height=\(height)" + (mobile ? "&mobile=1" : "")
        try await api.frameEvents(path, epoch: epoch) { name, data in
            guard name == "frame" else { return true }
            let frame = try WorkspaceScreenClient.Frame(data)
            try Task.checkCancellation()
            return try await receive(frame)
        }
    }

    func pagePicture(_ page: String) async throws -> CGImage {
        try Self.decodePicture(try await api.request("GET", "/api/pages/\(ComputerAPI.segment(page))/snapshot", timeout: 12, contentEpoch: epoch))
    }

    /// Whether a password may be sent from here: from the Host itself, or over an encrypted connection.
    var secured: Bool { api.origin.scheme == "https" || HostAddress.isLoopback(api.origin) }

    func browserInput(_ input: BrowserInput, in item: BrowserTask) async throws {
        struct Receipt: Decodable { let ok: Bool }
        guard !item.readOnly else { throw Issue.browserChanged }
        let reply: Receipt = try await write("POST", item.path("/input"), input)
        guard reply.ok else { throw Issue.browserUnconfirmed }
    }

    struct PanelItem: Identifiable, Sendable {
        let id: String
        let title: LocalizedStringResource
        let detail: String
        var revision: String?
        var update: AgentUpdate?
        var sourceTitle: LocalizedStringResource?
        var linkedChat: Int?
    }

    struct PageCheck: Decodable, Identifiable, Equatable, Sendable {
        let id, name: String
        let enabled: Bool
        let lastError: String?
    }

    func pageChecks() async throws -> [PageCheck] {
        struct Page: Decodable {
            let available: Bool
            let watches: [PageCheck]?
            let warning: String?
        }
        let page: Page = try await get("watches")
        if !page.available && page.watches == nil && page.warning == nil { return [] }
        guard page.available, page.warning == nil, let rows = page.watches, rows.count <= 20,
              Set(rows.map(\.id)).count == rows.count,
              rows.allSatisfy({ UUID(uuidString: $0.id) != nil && !$0.name.isEmpty }) else { throw Issue.incompatible }
        return rows
    }

    func identityEntries() async throws -> [PanelItem] {
        struct Memory: Decodable { let text: String; let revision: String? }
        struct Review: Decodable { let memory: Memory }
        async let identity: Identity = get("identity")
        async let review: Review = get("review")
        let (soul, memory) = try await (identity.soul, review.memory)
        return [PanelItem(id: "soul", title: "Soul", detail: soul.text ?? "", revision: soul.revision),
                PanelItem(id: "memory", title: "Memory", detail: memory.text, revision: memory.revision)]
    }
}
