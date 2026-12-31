import CoreGraphics
import Foundation
import Observation

@Observable
final class WorkspaceSession {
    enum Selection: Hashable { case main, new, side(Int), discussion(String) }
    enum Delivery { case check(UUID), retry(UUID), checkQueue(UUID) }
    enum ReadProblem { case unavailable, uncertain(WorkspaceClient.ChatRead), unread }
    enum Feedback { case message(LocalizedStringResource), refused(WorkspaceClient.SideReview, LocalizedStringResource) }
    private enum ServiceIssue: Error { case review }
    private struct Draft {
        var text: String
        let model: WorkspaceClient.Model?
        var files: [WorkspaceClient.Attachment] = []
        var services: [WorkspaceClient.ChatService] = []
        var quote: WorkspaceClient.Quote?
        var afterMessage: WorkspaceClient.MessageRef?
        var delivery: Delivery?
        var subject: String?
        var isEmpty: Bool { text.isEmpty && files.isEmpty && services.isEmpty && quote == nil && delivery == nil }
    }
    struct Destination: Equatable {
        let selection: Selection
        let id: Int?
        let model: WorkspaceClient.Model
    }
    struct Rerun: Equatable {
        let choice: WorkspaceClient.TurnChoice
        let request = UUID()
        var text: String?
    }
    struct UnverifiedText {
        let draft, edit: String?
    }

    let host: HostRecord
    let reader = WorkspaceReader()
    let coding = WorkspaceCoding()
    private(set) var client: WorkspaceClient?
    private(set) var index: WorkspaceClient.Index? {
        didSet {
            if oldValue?.agentPortrait != index?.agentPortrait {
                portrait = nil
                portraitProblem = nil
            }
            if index?.settingsSections.isEmpty != false {
                appearance = nil
                appearanceStatus = .idle
            }
        }
    }
    private(set) var portrait: CGImage?
    private(set) var portraitProblem: LocalizedStringResource?
    private(set) var selection = Selection.main
    private var selectedSource: (window: WorkspaceClient.SourceWindow, request: UUID?, owner: WorkspaceClient)? {
        didSet {
            if let oldValue, let request = oldValue.request { oldValue.owner.closeSearch(request) }
            sourceTranscript = nil
        }
    }
    var sourceWindow: WorkspaceClient.SourceWindow? { selectedSource?.window }
    private(set) var sourceTranscript: (id: String, requests: [WorkspaceClient.Request])?
    private(set) var searchRevision = 0
    private(set) var page: WorkspaceClient.Page? {
        didSet { if page != oldValue { pageRevision += 1; goalIssue = nil } }
    }
    /// The original item named by a link into this page.
    private(set) var pageItem: String?
    var settingsPresented = false
    var skillsPresented = false
    /// Decision 0313: what the Settings remember while this window is open.
    let settings = SettingsMemory()
    private(set) var appearance: WorkspaceAppearance?
    private(set) var appearanceStatus = WorkspaceAppearance.Status.idle
    var ui: WorkspaceStrings { WorkspaceStrings(language: AppModel.nativeWorkspaceLanguage ? appearance?.resolvedLanguage : nil) }
    var palette: WorkspaceAppearance.Accent { appearance?.accent ?? .auto }
    var libraryFilters: [WorkspaceClient.Page: WorkspaceClient.LibraryFilter] = [:]
    /// Decision 0313: the page beside the chat that a Space is made in.
    private(set) var workbench: WorkspaceClient.Page?
    private(set) var composing = 0
    /// Files open over the whole window, the last one in front.
    private(set) var viewed: [WorkspaceFile] = []
    /// The page on the screen, alone or beside that chat.
    var shown: WorkspaceClient.Page? { page ?? workbench }
    var librarySection: WorkspaceClient.Page? {
        guard let page = shown, WorkspaceClient.Page.libraryPages.contains(page), index?.richLibrary == true,
              let client, client.chatScope != nil, client.matchesAccessHost(host) else { return nil }
        return page
    }
    private var pageRevision = 0
    var goalReview: GoalReview?
    var goalIssue: WorkspaceClient.GoalIssue?
    var sideEditor: WorkspaceSideEditor?
    var sideNotice: String?
    private(set) var orderProblem: LocalizedStringResource?
    /// Decision 0314: what has just left the navigation, while one press still brings it back.
    struct Gone: Identifiable, Equatable {
        let id = UUID()
        let key, name: String
        let before: WorkspaceClient.Order
        var space: Bool { key.hasPrefix("space:") }
        func words(_ ui: WorkspaceStrings) -> String {
            space ? ui("\(name) is off the sidebar. It’s still in the Library.") : ui("\(name) is off the sidebar. Settings › General puts it back.")
        }
    }
    private(set) var gone: Gone?
    @ObservationIgnored private var sideRevision = 0
    var editingFeed: WorkspaceClient.FeedPrompt?
    private(set) var feedAttempt: FeedAttempt?
    var generationDecision: WorkspaceClient.Generation.Decision?
    var branchReview: WorkspaceClient.TurnChoice?
    private(set) var messageEdit: Rerun?
    var rerunReview: Rerun?
    private(set) var pendingRerun: Rerun?
    private(set) var unverifiedText: UnverifiedText?
    var recoveryText: UnverifiedText? {
        if let pendingRerun { return UnverifiedText(draft: drafts[selection]?.text, edit: pendingRerun.text) }
        return unverifiedText
    }
    private(set) var chat: WorkspaceClient.Chat? {
        didSet {
            chatFiles = chat?.conversationFiles ?? []
            if let source = reader.source, chat?.messageActions?.targets[source.source]?.ref != source { reader.stop() }
        }
    }
    private(set) var chatFiles: [String] = []
    private(set) var sending = false
    private(set) var uploading: String?
    private(set) var saving = false
    private(set) var loading = false
    private(set) var expired = false
    /// The workspace's content was reset: a new session opens what is there now.
    private(set) var replaced = false
    private(set) var offline = false
    private(set) var savedChat: WorkspaceOutbox.Snapshot?
    private(set) var checkedAt: Date?
    private(set) var outbox: WorkspaceOutbox.State?
    @ObservationIgnored private var outboxRead = 0
    @ObservationIgnored private(set) var draftRevision = 0
    private var drafts: [Selection: Draft] = [:] {
        didSet { draftRevision += 1 }
    }
    private var chosenModels: [Selection: WorkspaceClient.Model] = [:] {
        didSet { draftRevision += 1 }
    }
    private(set) var chatRequest = 0
    private(set) var panelRevision = 0
    private(set) var approvalRevision = 0
    private(set) var taskRevision = 0
    /// Decision 0080: where OpenOx runs, as its Host has measured it.
    private(set) var readiness: Readiness?
    struct Readiness: Decodable, Equatable { let computer, label: String }
    func readReadiness() async {
        guard current, let client, index?.alwaysOn == true else { readiness = nil; return }
        if let value: Readiness = try? await client.get("computer/readiness"), uses(client) { readiness = value }
    }
    /// The cards whose command or whole message someone opened.
    var unfolded: Set<String> = []
    /// A place or a product whose details stand beside the chat.
    var shownCard: WorkspaceCardPanel.Shown?
    /// Counts the times words were put into the message box for the person to finish.
    private(set) var wantsWriting = 0
    /// Counts the times Search was asked for from outside the window's own buttons.
    private(set) var wantsSearch = 0
    /// The Computer page is to offer a code for a phone as it opens.
    var wantsPairing = false
    /// Whether the Host's Mac has its password saved; nil until it is known.
    var macPasswordSaved: Bool?
    /// A task was paused, resumed or deleted here: the lists read it again without waiting for the Host to say so.
    func tasksChanged() { taskRevision += 1 }
    private(set) var serviceRevision = 0
    private(set) var storeRevision = 0
    private var uncheckedServices = Set<Int>()
    private(set) var updateCounts: [Int: Int]?
    private(set) var chatUpdates: WorkspaceClient.ChatDisplay?
    private(set) var countsUnavailable = false
    private var updateStream = false
    private var displayedRequest = -1
    private var reading = Set<Int>()
    private var readProblems: [Int: ReadProblem] = [:]
    private(set) var computerRevision = 0
    private(set) var hostRevision = 0
    private(set) var browserRevision = 0
    var reload = 0
    var problem: String?
    var chatProblem: LocalizedStringResource?
    private(set) var feedback: Feedback?
    var notice: LocalizedStringResource? {
        get {
            switch feedback {
            case .message(let text), .refused(_, let text): text
            case nil: nil
            }
        }
        set {
            feedback = newValue.map(Feedback.message)
            if let newValue { show(WorkspaceToast(ui(newValue), failed: !Self.confirmations.contains(newValue.key))) }
        }
    }
    private static let confirmations: Set<String> = ["Saved. OpenOx unlocks %@ when the assistant needs it.", "Unlocked %@."]
    /// What the chat says for a moment: at most three failures, and what was done last.
    private(set) var toasts: [WorkspaceToast] = []
    /// Dialogs over the window that say it themselves.
    var covers = 0
    /// The card whose answer is on its way.
    var answering: String?

    private func show(_ toast: WorkspaceToast) {
        guard page == nil else { return }
        toasts.removeAll { $0.same(toast) || !toast.failed && !$0.failed }
        let failures = toasts.filter(\.failed)
        if toast.failed, failures.count > 2 { toasts.removeAll { $0.id == failures[0].id } }
        toasts.append(toast)
    }
    func dismiss(_ toast: WorkspaceToast) { toasts.removeAll { $0.id == toast.id } }

    /// Says that something is done.
    func tell(_ text: LocalizedStringResource) {
        feedback = .message(text)
        show(WorkspaceToast(ui(text), failed: false))
    }
    /// The same in the page's words.
    func tell(words: String) { show(WorkspaceToast(words, failed: false)) }

    /// Says what the person did that failed, in plain words.
    /// `unverified`: what to say instead where the Host may have done it all the same.
    func fault(_ error: any Error, from source: WorkspaceClient? = nil, unverified: String? = nil) {
        guard current, !expired, source.map(uses) != false, !(error is CancellationError) else { return }
        let failure = error as? ComputerAPI.Failure
        if failure?.status == 401 { fail(error); return }
        feedback = .message(WorkspaceStrings.failure(error))
        if let unverified, failure?.deliveryUncertain != false { show(WorkspaceToast(unverified, failed: true, detail: ui.host(failure?.message ?? error.localizedDescription))) }
        else { show(WorkspaceToast(WorkspaceProblem(error, ui))) }
    }

    func readAgain() { chatRequest += 1 }

    #if os(macOS)
    /// Decision 0313: what this window doesn't draw itself is the Host's page inside it.
    @ObservationIgnored let inside: WorkspaceInside
    var insidePath: String? { inside.path }
    /// Something other than a chat is open.
    var away: Bool { page != nil || insidePath != nil }
    func shows(_ item: WorkspaceDestination) -> Bool {
        insidePath.map { $0 == item.path || $0.hasPrefix(item.path + "/") } ?? item.selected(on: page)
    }
    /// Asked for before the workspace was there.
    @ObservationIgnored private var awaited: String?
    #endif

    init(host: HostRecord) {
        self.host = host
        #if os(macOS)
        inside = WorkspaceInside(host: host)
        inside.handed = { [weak self] in self?.visit($0) }
        #endif
    }

    func matches(_ other: HostRecord) -> Bool {
        host.sameWorkspace(as: other)
    }
    var current: Bool {
        let app = AppModel.shared
        #if os(macOS)
        if app.mainWorkspace === self { return app.usesNativeMain && app.nativeMainHost.map(matches) == true }
        #endif
        return app.preview === self && app.previewHost.map(matches) == true
    }

    #if os(macOS)
    private var parked: (connection: String, device: String?, epoch: Int, main: Int?)?
    var releasedChat: WorkspaceClient.ChatEntry?

    func parkMainWorkspace() {
        guard let client else { return }
        selectedSource = nil
        inside.park()
        parked = (client.connection, client.device, client.epoch, index?.main)
        self.client = nil
        index = nil
        chat = nil
        chatProblem = nil
        checkedAt = nil
    }
    #endif

    func uses(_ source: WorkspaceClient) -> Bool {
        current && !expired && !offline && client?.connection == source.connection &&
            client?.device == source.device && client?.epoch == source.epoch
    }

    func loadPortrait(using client: WorkspaceClient) async {
        guard let selected = index?.agentPortrait, uses(client), portrait == nil else { return }
        do {
            let image = try await client.portrait(selected)
            guard !Task.isCancelled, uses(client), index?.agentPortrait == selected else { return }
            portrait = image
            portraitProblem = nil
        } catch {
            guard !Task.isCancelled, uses(client), index?.agentPortrait == selected else { return }
            portraitProblem = "The original item isn’t available. Nothing was recreated."
        }
    }

    func accessFailed(_ error: any Error, from source: WorkspaceClient) {
        guard uses(source) else { return }
        if error as? WorkspaceClient.Issue == .replaced || (error as? ComputerAPI.Failure)?.status == 401 { fail(error) }
    }

    var chatID: Int? {
        switch selection {
        case .main: index?.main ?? savedChat?.main
        case .side(let id): id
        case .new, .discussion: nil
        }
    }
    var title: String {
        switch selection {
        case .main: return ui("Main chat")
        case .new: return ui("New chat")
        case .discussion: return drafts[selection]?.subject ?? ui("New chat")
        case .side(let id):
            if let savedChat, savedChat.chat.summary.id == id, !savedChat.chat.summary.title.isEmpty { return savedChat.chat.summary.title }
            if let title = index?.chats.first(where: { $0.id == id })?.title, !title.isEmpty { return title }
            return ui("New chat")
        }
    }
    var fullPath: String {
        if case .discussion(let path) = selection { return path }
        return chatID.map { "c/\($0)" } ?? (selection == .main ? "main" : "side")
    }
    var discussions: [(path: String, title: String)] {
        guard AppModel.nativeDiscovery else { return [] }
        return drafts.compactMap { key, draft -> (path: String, title: String)? in
            guard case .discussion(let path) = key, key != Self.spaceDraft else { return nil }
            return (path, draft.subject ?? ui("New chat"))
        }.sorted { $0.path < $1.path }
    }
    var route: WorkspaceClient.Model? { chatID == nil ? chosenModels[selection] ?? index?.defaultModel : chat?.summary.model }
    var hasDraft: Bool { drafts[selection] != nil || messageEdit != nil }
    var hasMainRequest: Bool { selection == .main && drafts[.main]?.subject != nil }
    var hasUnsentWork: Bool { drafts.contains { $0.key != Self.spaceDraft || $0.value.text != spaceStarter } || !chosenModels.isEmpty || messageEdit != nil || recoveryText != nil }
    var holdsHostSwitch: Bool { settingsPresented || skillsPresented || holdsWorkspace }
    private var holdsWorkspace: Bool {
        sending || saving || answering != nil || editingFeed != nil || generationDecision != nil || feedAttempt != nil || goalReview != nil ||
            sideEditor != nil || branchReview != nil || rerunReview != nil || messageEdit != nil || pendingRerun != nil ||
            drafts.values.contains { $0.delivery != nil }
    }
    var holdsSignOut: Bool {
        holdsWorkspace || loading || uploading != nil || hasUnsentWork || outbox != nil || chat?.needsAttention == true ||
            reader.source != nil || reader.sample != nil || AppModel.shared.blocksSignOut
    }
    var canChooseModel: Bool {
        !expired && !offline && !sending && !saving && !loading && delivery == nil && outbox == nil && messageEdit == nil &&
            pendingRerun == nil && index?.modelChoice == true &&
            (chatID == nil || chat != nil && chat?.busy == false && chat?.needsAttention == false)
    }

    func chooseModel(_ choice: WorkspaceClient.Model, replacing previous: WorkspaceClient.Model?,
                     in target: Selection?, id: Int?, fresh: Bool = false) async throws {
        guard current, let client, !saving, !sending, !loading, index?.modelChoice == true else { throw WorkspaceClient.Issue.route }
        if let target {
            guard target == selection, id == chatID, route == previous, canChooseModel else { throw WorkspaceClient.Issue.route }
        }
        sending = true
        defer { sending = false; chatRequest += 1 }
        if target == nil {
            try await client.changeModel(to: choice, replacing: previous, in: nil)
            guard current, !expired else { throw WorkspaceClient.Issue.replaced }
            index?.defaultModel = choice
        } else if fresh {
            let created = try await client.reserve(main: false, model: choice)
            guard current, !expired else { throw WorkspaceClient.Issue.replaced }
            selection = .side(created)
            selectedSource = nil
            chat = nil
            chatProblem = nil
        } else {
            if let id {
                try await client.changeModel(to: choice, replacing: previous, in: id)
                guard current, !expired, chatID == id else { throw WorkspaceClient.Issue.replaced }
                chat = try await client.chat(id)
                guard current, !expired, chat?.summary.model == choice else { throw WorkspaceClient.Issue.route }
            } else {
                guard try await client.models().offers(choice), current, !expired, chatID == nil else { throw WorkspaceClient.Issue.route }
                chosenModels[selection] = choice
            }
            if let draft = drafts[selection] {
                drafts[selection] = Draft(text: draft.text, model: choice, files: draft.files, services: draft.services,
                                          quote: draft.quote, subject: draft.subject)
            }
        }
        notice = nil
    }
    var text: String {
        // What was sent stands in the chat, also while its arrival isn't known.
        get { messageEdit?.text ?? (typesAhead || delivery != nil ? ahead[selection] : drafts[selection]?.text) ?? "" }
        set {
            if typesAhead { ahead[selection] = newValue; return }
            guard !sending, delivery == nil, pendingRerun == nil, rerunReview == nil else { return }
            if messageEdit != nil { messageEdit?.text = newValue }
            else { updateDraft { $0.text = newValue } }
        }
    }
    /// A message is on its way, and the box is free for the next one.
    private(set) var typesAhead = false
    private var ahead: [Selection: String] = [:]
    /// What was typed meanwhile becomes the draft, before anything that came back.
    private func keepAhead() {
        guard let words = ahead.removeValue(forKey: selection), words.contains(where: { !$0.isWhitespace }) else { return }
        guard let draft = drafts[selection] else { drafts[selection] = Draft(text: words, model: route); return }
        if draft.delivery != nil { ahead[selection] = words } else { drafts[selection]?.text = [words, draft.text].filter { !$0.isEmpty }.joined(separator: "\n\n") }
    }
    /// The words of a chat's draft, also when another chat is open. A message that is being edited has them only while it is.
    func draft(at place: Selection, edited: Bool) -> String? {
        if place == selection, edited == (messageEdit != nil) { return text }
        return edited ? nil : drafts[place]?.text ?? ""
    }
    /// `model`: the chat's own, for a draft that begins with these words.
    func setDraft(_ words: String, at place: Selection, edited: Bool, model: WorkspaceClient.Model?) {
        if place == selection, edited == (messageEdit != nil) { text = words; return }
        guard !edited else { return }
        var draft = drafts[place] ?? Draft(text: "", model: model)
        draft.text = words
        drafts[place] = draft.isEmpty ? nil : draft
    }
    var files: [WorkspaceClient.Attachment] { drafts[selection]?.files ?? [] }
    var stagedServices: [WorkspaceClient.ChatService] { drafts[selection]?.services ?? [] }
    var quote: WorkspaceClient.Quote? { drafts[selection]?.quote }
    var delivery: Delivery? { drafts[selection]?.delivery }
    /// A message on its way, or one that may not have arrived: then with where it stands.
    var unsent: (text: String, files: [String], delivery: Delivery?)? {
        if let arriving, arriving.chat == chatID { return (arriving.text, arriving.files, nil) }
        guard let draft = drafts[selection], let delivery = draft.delivery else { return nil }
        // One that waits its turn is shown once the Host has it.
        if sending, case .checkQueue = delivery { return nil }
        return (draft.text, draft.files.map(\.path), sending ? nil : delivery)
    }
    /// The Host has it, and the chat as it was last read hasn't.
    private var arriving: (chat: Int, text: String, files: [String])?
    var routeReady: Bool {
        (index?.canSend == true || offline && savedChat?.current == true) && route?.pinned == true && settings.state?.misses(route) != true &&
            (drafts[selection] == nil || drafts[selection]?.model == route)
    }
    /// What keeps this chat's model from answering, to be said above the message box.
    var modelTrouble: SettingsState.Trouble? {
        guard current, !offline, !sending, delivery == nil, chat?.busy != true, chatID == nil || chat != nil else { return nil }
        let last = chat?.blocks.last?.kind
        return settings.state?.trouble(with: route, told: last?.failure == true && last?.modelIssue != nil, ui)
    }
    var canSend: Bool {
        guard !offline, !sending, !loading, problem == nil, chatProblem == nil, pendingRerun == nil else { return false }
        if let messageEdit { return canRerun(messageEdit) }
        if delivery != nil { return chatID != nil }
        guard outbox == nil, !needsServiceCheck, stagedServices.isEmpty || chatID == nil && offersServices else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard routeReady, !files.isEmpty || !trimmed.isEmpty else { return false }
        if let chat, chat.busy {
            return (chat.queueTarget != nil || chat.pendingPrompt != nil) && quote == nil && !trimmed.hasPrefix("/")
        }
        return chat?.needsAttention != true
    }

    var retryRequest: UUID? {
        guard case .retry(let request) = delivery, canSend, routeReady, !saving, outbox == nil,
              let chat, chat.summary.id == chatID, !chat.busy, !chat.needsAttention, chat.queueTarget == nil else { return nil }
        return request
    }

    var canKeepMessage: Bool {
        guard offline, messageEdit == nil, pendingRerun == nil, !sending, !loading, routeReady, !needsServiceCheck, stagedServices.isEmpty, quote == nil, delivery == nil,
              chat?.busy == false, chat?.needsAttention == false, outbox == nil else { return false }
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !words.hasPrefix("/") && words.utf16.count <= 100_000 && (!words.isEmpty || !files.isEmpty)
    }

    func keepMessage() async {
        guard current, canKeepMessage, let scope = client?.chatScope ?? savedChat?.scope, let id = chatID, let draft = drafts[selection],
              let model = draft.model else { return }
        outboxRead += 1
        let request = UUID()
        sending = true
        notice = nil
        defer { sending = false }
        do {
            let state = try await WorkspaceOutbox.call(host: host, scope: scope, chat: id, request: request,
                                                       text: draft.text, files: draft.files.map(\.path), model: model)
            guard current, !expired, chatID == id else { return }
            if state == .stored {
                outbox = .waiting
                drafts[selection] = nil
            } else {
                notice = state == .unsaved ? "Couldn’t save this message on this device. Your draft is still here." :
                    "This chat isn’t available for offline sending. Reconnect to send your draft."
            }
        } catch {
            guard current, !expired, chatID == id else { return }
            drafts[selection]?.delivery = .check(request)
            notice = WorkspaceClient.Issue.unconfirmed.resource
        }
    }

    func checkOutbox() async {
        guard current, let scope = client?.chatScope ?? savedChat?.scope, let id = chatID, host.kind == .remote,
              index?.canSend == true || savedChat?.current == true, !sending else { return }
        outboxRead += 1
        let read = outboxRead
        do {
            let status = try await WorkspaceOutbox.call(host: host, scope: scope, chat: id)
            guard read == outboxRead, current, !expired, id == chatID, !Task.isCancelled, !sending else { return }
            switch status {
            case .waiting, .review: outbox = status
            case .empty: outbox = nil
            default: break
            }
        } catch {
            if read == outboxRead, current, id == chatID, outbox != nil, !Task.isCancelled { notice = WorkspaceStrings.failure(error) }
        }
    }

    /// The words of a message that may not have arrived come back to the message box. Nothing is cancelled or sent by that.
    func returnUnsent() {
        guard !sending, let delivery else { return }
        drafts[selection]?.delivery = nil
        keepAhead()
        if case .retry = delivery { return }
        notice = "Check the conversation before sending again."
    }

    private var takingHeld = Set<Int>()
    /// Decision 0098: after a stop the Host holds what was waiting; the first device that shows the chat puts it back in the message box.
    private func takeHeld(in id: Int) async {
        guard let client, uses(client), takingHeld.insert(id).inserted else { return }
        defer { takingHeld.remove(id) }
        guard let items = try? await client.takeHeld(in: id), !items.isEmpty, uses(client) else { return }
        let place: Selection = index?.main == id ? .main : .side(id)
        var draft = drafts[place] ?? Draft(text: "", model: chat?.summary.id == id ? chat?.summary.model : index?.chats.first { $0.id == id }?.model)
        draft.text = ([draft.text] + items.map(\.text)).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        for path in items.flatMap(\.files) where !draft.files.contains(where: { $0.path == path }) { draft.files.append(.init(path: path, name: (path as NSString).lastPathComponent)) }
        drafts[place] = draft
        guard chatID == id else { return }
        tell("\(ui["queueRestored"])")
        readAgain()
    }

    func takeBack(_ item: WorkspaceClient.Chat.Queued, in id: Int) async {
        guard current, !sending, delivery == nil, let client, chatID == id, chat?.queued?.contains(item) == true else { return }
        let restored = item.attachments.filter { !files.contains($0) }
        guard files.count + restored.count <= WorkspaceClient.Attachment.limit else {
            notice = WorkspaceClient.Issue.attachment.resource
            return
        }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do {
            try await client.takeBack(item, in: id)
            guard current, !expired, chatID == id else { return }
            chat?.queued?.removeAll { $0.id == item.id }
            updateDraft { draft in
                if !draft.text.isEmpty && !item.text.isEmpty { draft.text += "\n\n" }
                draft.text += item.text
                draft.files += restored
            }
        } catch let failure as ComputerAPI.Failure where failure.status == 404 {
            // The chat took it in the meantime.
        } catch { operationFailed(error) }
    }
    var destination: Destination? {
        guard messageEdit == nil, pendingRerun == nil, routeReady, let route, !sending, !loading, delivery == nil, chatProblem == nil,
              problem == nil, page == nil, !expired else { return nil }
        return Destination(selection: selection, id: chatID, model: route)
    }

    private func updateDraft(model: WorkspaceClient.Model? = nil, _ update: (inout Draft) -> Void) {
        var draft = drafts[selection] ?? Draft(text: "", model: model ?? route)
        update(&draft)
        drafts[selection] = draft.isEmpty ? nil : draft
        if draft.isEmpty, case .discussion = selection { chosenModels[selection] = nil }
    }

    func detach(_ file: WorkspaceClient.Attachment) {
        guard !sending, delivery == nil else { return }
        updateDraft { $0.files.removeAll { $0 == file } }
    }

    var offersServices: Bool {
        guard index?.nativeChatServices == true, let client, uses(client), client.matchesAccessHost(host) else { return false }
        return chatID == nil || chat?.summary.id == chatID
    }

    var needsServiceCheck: Bool { chatID.map(uncheckedServices.contains) == true }

    func checkServices(in id: Int, using client: WorkspaceClient) async throws -> [WorkspaceClient.ChatService] {
        guard uses(client), id == chatID else { throw WorkspaceClient.Issue.replaced }
        let current = try await client.chatServices(in: id, attachedOnly: true)
        guard uses(client), id == chatID, !Task.isCancelled else { throw WorkspaceClient.Issue.replaced }
        if !stagedServices.isEmpty {
            let missing = stagedServices.contains { item in !current.contains { $0.identity == item.identity && $0.domain == item.domain } }
            updateDraft { $0.services.removeAll() }
            notice = missing ? "Only the services shown are attached. Choose any missing services again." : nil
        }
        uncheckedServices.remove(id)
        return current
    }

    func removeStagedService(_ item: WorkspaceClient.ChatService) {
        guard !sending, delivery == nil, !needsServiceCheck else { return }
        updateDraft { $0.services.removeAll { $0 == item } }
    }

    func changeService(_ item: WorkspaceClient.ChatService, draft: String) async throws -> [WorkspaceClient.ChatService] {
        guard offersServices, let client, item.conversation == chatID, !needsServiceCheck,
              destination != nil, !saving, outbox == nil, text == draft else { throw WorkspaceClient.Issue.incompatible }
        try client.checkScope(item.scope)
        if !item.attached {
            guard let query = WorkspaceClient.ChatService.mention(in: draft),
                  !stagedServices.contains(where: { $0.domain == item.domain }) else { throw WorkspaceClient.Issue.incompatible }
            var before = draft.dropLast(query.count + 1)
            if before.last == " " { before = before.dropLast() }
            updateDraft {
                $0.text = String(before)
                if item.conversation == nil { $0.services.append(item) }
            }
        }
        guard let id = chatID else { return [] }
        sending = true
        defer { sending = false }
        do {
            let result = try await client.setService(item, attached: !item.attached, in: id)
            guard uses(client), id == chatID else { throw WorkspaceClient.Issue.replaced }
            return result
        } catch {
            if uses(client) { uncheckedServices.insert(id) }
            accessFailed(error, from: client)
            throw error
        }
    }

    func cancelReply() {
        guard !sending, delivery == nil else { return }
        updateDraft { $0.quote = nil }
        if sourceWindow?.isReply == true { returnToLatest() }
    }

    func inspectReply(_ original: WorkspaceClient.Quote, using client: WorkspaceClient) async throws {
        let request = chatRequest
        let previous = sourceWindow?.id
        func available() -> Bool {
            uses(client) && quote == original && !sending && !saving && delivery == nil && page == nil &&
                messageEdit == nil && pendingRerun == nil && chatID == original.ref.conversationId &&
                index?.richPages == true && request == chatRequest && previous == sourceWindow?.id
        }
        guard available() else { throw CancellationError() }
        let window = try await client.quotedSource(original, in: original.ref.conversationId)
        try Task.checkCancellation()
        guard available(), let chat else { throw CancellationError() }
        let shown = try window.presentation(in: chat)
        selectedSource = (window, nil, client)
        sourceTranscript = shown
    }

    /// Decision 0302: the message a sent reply answers, while it is brought into view and marked. Each press marks it anew.
    struct Quoted: Equatable { let source: String; private let press = UUID() }
    var quoted: Quoted?
    func marks(_ block: WorkspaceClient.Block) -> Bool { quoted.map { $0.source == block.searchSource } ?? false }

    func openQuoted(_ ref: WorkspaceClient.MessageRef) async {
        guard let client else { return }
        // In the chat as it is shown, a remark among the steps included. Further up it is fetched.
        if sourceWindow == nil, let chat, chat.summary.id == ref.conversationId,
           chat.searchBlock(ref.source) != nil || chat.requests.contains(where: { $0.holds(remark: ref.source) }) {
            quoted = Quoted(source: ref.source)
            return
        }
        let request = chatRequest, previous = sourceWindow?.id
        func available() -> Bool {
            uses(client) && !sending && !saving && page == nil && chatID == ref.conversationId && request == chatRequest && previous == sourceWindow?.id
        }
        guard available() else { return }
        do {
            let window = try await client.quotedSource(client.source(ref), in: ref.conversationId)
            guard !Task.isCancelled, available(), let chat else { return }
            let shown = try window.presentation(in: chat)
            selectedSource = (window, nil, client)
            sourceTranscript = shown
        } catch {
            guard !Task.isCancelled, available() else { return }
            let status = (error as? ComputerAPI.Failure)?.status
            if status == 404 || status == 409 || error is WorkspaceClient.Issue { notice = "The original message was changed or deleted." }
            else { operationFailed(error) }
        }
    }

    private func operationFailed(_ error: any Error) { fault(error) }

    func attach(_ urls: [URL], to target: Destination) async {
        guard current, let client, !urls.isEmpty else { return }
        guard target == destination, !needsServiceCheck else { notice = WorkspaceClient.Issue.route.resource; return }
        guard files.count + urls.count <= WorkspaceClient.Attachment.limit else {
            notice = WorkspaceClient.Issue.attachment.resource
            return
        }
        sending = true
        notice = nil
        defer { uploading = nil; sending = false; chatRequest += 1 }
        do {
            try Task.checkCancellation()
            let id = try await reserve(using: target.model, client: client)
            for url in urls {
                try Task.checkCancellation()
                guard current, !expired, chatID == id else { return }
                uploading = url.lastPathComponent
                let file = try await client.attach(url, to: id, model: target.model)
                guard current, !expired, chatID == id else { return }
                updateDraft(model: target.model) { $0.files.append(file) }
            }
        } catch ServiceIssue.review {
            notice = "File not uploaded. Check the services in this chat."
        } catch {
            if Task.isCancelled { notice = "Upload stopped. Check the chat’s files before trying again." }
            else { operationFailed(error) }
        }
    }

    func reply(to target: WorkspaceClient.MessageTarget) async {
        guard current, let client, destination?.id == target.ref.conversationId else { return }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do {
            let result = try await client.source(target.ref)
            guard current, !expired, chatID == target.ref.conversationId,
                  chat?.messageActions?.targets[target.ref.source]?.ref == target.ref else { throw WorkspaceClient.Issue.replaced }
            if sourceWindow?.isReply == true { selectedSource = nil }
            updateDraft { $0.quote = result }
            notice = nil
        } catch { operationFailed(error) }
    }

    func react(_ emoji: String, to target: WorkspaceClient.MessageTarget, in value: WorkspaceClient.Chat) async {
        guard current, let client, value.summary.id == chatID, !sending else { return }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do { try await client.react(emoji, to: target, in: value); notice = nil }
        catch { operationFailed(error) }
    }

    func canBranch(_ choice: WorkspaceClient.TurnChoice) -> Bool {
        guard let client, uses(client), client.nativeSideChats, client.matchesAccessHost(host),
              index?.richPages == true, destination?.id == choice.review.id, !saving, outbox == nil,
              sideEditor == nil, client.device == choice.review.scope.device,
              let chat, let target = chat.messageActions?.targets[choice.source] else { return false }
        return chat.branch(for: target) == choice
    }

    func branch(_ choice: WorkspaceClient.TurnChoice) async {
        guard let client, let chat, canBranch(choice), !Task.isCancelled else {
            notice = "This chat changed or has work in progress. Review it again."
            return
        }
        let original = selection
        let known = Set(index?.chats.map(\.id) ?? [])
        sending = true
        sideRevision += 1
        notice = nil
        defer {
            sending = false
            sideRevision += 1
            if selection == original { chatRequest += 1 }
        }
        do {
            let id = try await client.branch(choice, in: chat)
            guard uses(client), selection == original, page == nil, !Task.isCancelled else { return }
            let rows = try await client.chatList()
            guard uses(client), selection == original, page == nil, !Task.isCancelled else { return }
            guard !known.contains(id), sideClear(id), id != index?.main,
                  let created = rows.first(where: { $0.id == id }), created.mainChat != true,
                  created.model == chat.summary.model else { throw WorkspaceClient.Issue.branchUnconfirmed }
            try replaceChats(rows)
            resetChat(.side(id))
        } catch {
            guard uses(client), selection == original else { return }
            accessFailed(error, from: client)
            if (error as? ComputerAPI.Failure)?.status == 409 {
                notice = "This chat changed or has work in progress. Review it again."
            } else if uses(client) {
                notice = WorkspaceClient.Issue.branchUnconfirmed.resource
            }
        }
    }

    var rerunTitle: String {
        if let action = rerunReview, let title = chat?.nativeReruns?.inputs?[action.choice.source]?.title { return ui(title) }
        return rerunReview?.text == nil ? ui("Regenerate this reply?") : ui("Send this edited message?")
    }

    func canRerun(_ action: Rerun) -> Bool {
        let choice = action.choice
        guard let client, uses(client), client.nativeSideChats, client.matchesAccessHost(host),
              client.device == choice.review.scope.device, index?.richPages == true, routeReady,
              !sending, !loading, !saving, sideEditor == nil, recoveryText == nil, page == nil,
              chatProblem == nil, problem == nil, chatID == choice.review.id, delivery == nil, outbox == nil,
              !needsServiceCheck, files.isEmpty, quote == nil, stagedServices.isEmpty,
              drafts[selection]?.afterMessage == nil, drafts[selection]?.subject == nil,
              let chat, (selection == .main) == (chat.summary.mainChat == true),
              let target = chat.messageActions?.targets[choice.source], chat.rerun(for: target) == choice else { return false }
        if let text = action.text {
            return target.role == "user" && text.utf16.count <= 100_000 && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return target.role == "assistant" && messageEdit == nil
    }

    func reviewRequest(_ choice: WorkspaceClient.TurnChoice, editing text: String?) {
        let action = Rerun(choice: choice, text: text)
        guard recoveryText == nil else {
            notice = "Review the saved text before replacing another conversation."
            return
        }
        guard messageEdit == nil, canRerun(action) else {
            notice = "Finish the current draft or check this chat before trying again."
            return
        }
        notice = nil
        if text == nil { rerunReview = action }
        else { messageEdit = action }
    }

    func cancelEdit() {
        guard !sending, pendingRerun == nil else { return }
        messageEdit = nil
        rerunReview = nil
        notice = nil
    }

    func leaveRerunRecovery() async throws {
        guard let client, uses(client), !loading, !sending, let pendingRerun, let recoveryText else {
            throw WorkspaceClient.Issue.incompatible
        }
        sending = true
        sideRevision += 1
        defer { sending = false; sideRevision += 1 }
        let fresh = try await client.index()
        guard !Task.isCancelled, uses(client), self.pendingRerun == pendingRerun else { throw WorkspaceClient.Issue.replaced }
        let original = pendingRerun.choice.review.id
        let kept = selection == .main ? fresh.main == original : fresh.chats.contains { $0.id == original }
        if !kept { drafts[selection] = nil }
        if recoveryText.edit != nil || !kept && recoveryText.draft != nil {
            unverifiedText = UnverifiedText(draft: kept ? nil : recoveryText.draft, edit: recoveryText.edit)
        }
        self.pendingRerun = nil
        index = fresh
        resetChat(kept ? selection : .new)
    }

    func discardUnverifiedText() {
        guard pendingRerun == nil else { return }
        unverifiedText = nil
        notice = nil
    }

    private func preserveReplacedEdit(in snapshot: WorkspaceClient.Index, client: WorkspaceClient) -> Bool {
        guard let edit = messageEdit, pendingRerun == nil, unverifiedText == nil,
              edit.choice.review.id == chatID, let id = chatID, let scope = client.chatScope,
              scope.profile == edit.choice.review.scope.connection, scope.device == edit.choice.review.scope.device,
              scope.epoch == edit.choice.review.scope.epoch, snapshot.main != id,
              selection == .main || snapshot.main == index?.main && !snapshot.chats.contains(where: { $0.id == id }) else { return false }
        let draft = drafts.removeValue(forKey: selection)
        unverifiedText = UnverifiedText(draft: draft?.text, edit: edit.text)
        resetChat(.new)
        notice = "The original chat is no longer available. Your text is here for review."
        return true
    }

    func showRerunFailure(_ failure: ComputerAPI.Failure, review: WorkspaceClient.SideReview) {
        if let message = failure.rerunResource {
            feedback = .refused(review, message)
        } else {
            notice = failure.status == 409 ? "This chat changed or has work in progress. Review it again." : WorkspaceStrings.failure(failure)
        }
    }

    func dismissRefusal(_ review: WorkspaceClient.SideReview, reload: Bool) {
        guard case .refused(let shown, _) = feedback, shown == review else { return }
        feedback = nil
        guard reload else { return }
        guard let client, uses(client), page == nil, chatID == review.id, !sending, pendingRerun == nil else {
            notice = "This chat changed or has work in progress. Review it again."
            return
        }
        do {
            try client.checkScope(review.scope)
            chatRequest += 1
        } catch { notice = WorkspaceStrings.failure(error) }
    }

    /// The request whose reply failed is sent again in its place, in a chat that takes the place of this one.
    func retryReply(_ entry: Int, in id: Int) async {
        guard current, let client, chatID == id, chat?.busy == false, !sending, !saving, !loading, delivery == nil, messageEdit == nil, pendingRerun == nil else { return }
        struct Reply: Decodable { let id: Int }
        let original = selection
        sending = true
        sideRevision += 1
        defer { sending = false; sideRevision += 1 }
        do {
            let reply: Reply = try await client.write("POST", "conversations/\(id)/rerun", ["entry": entry])
            guard uses(client), selection == original else { return }
            let next: Selection = original == .main || index?.main == id ? .main : .side(reply.id)
            if next == .main { index?.main = reply.id } else { drafts[next] = drafts.removeValue(forKey: original) }
            index?.chats.removeAll { $0.id == id }
            resetChat(next)
        } catch { fault(error, from: client, unverified: ui["rerunResultUnknown"]) }
    }

    func rerun(_ action: Rerun) async {
        let checking = pendingRerun == action
        guard let client, uses(client), let chat, chatID == action.choice.review.id,
              !sending, !saving, !loading, page == nil, !Task.isCancelled,
              checking || canRerun(action) && (action.text == nil || messageEdit == action) else {
            notice = "This chat changed or has work in progress. Review it again."
            return
        }
        let original = selection
        sending = true
        sideRevision += 1
        notice = nil
        defer {
            sending = false
            sideRevision += 1
            if pendingRerun == nil && chatID == action.choice.review.id { chatRequest += 1 }
        }
        var hold: WorkspaceOutbox.SideHold?
        var replacement: Int?
        var resultKnown = false
        do {
            if !checking {
                hold = try await WorkspaceOutbox.holdSideChat(in: self, client: client, chat: chat.summary.id, replacing: true)
                guard hold != nil else {
                    notice = "Check this chat for drafts and waiting messages in both workspaces first."
                    return
                }
            }
            guard uses(client), selection == original, !Task.isCancelled else { throw CancellationError() }
            pendingRerun = action
            chatRequest += 1
            let result = if checking {
                try await client.replacement(action.choice, request: action.request, main: original == .main, edited: action.text != nil)
            } else {
                try await client.rerun(action.choice, in: chat, text: action.text, request: action.request)
            }
            resultKnown = true
            let next = try await client.chat(result.id)
            guard uses(client), selection == original, !Task.isCancelled, next.summary.model == chat.summary.model,
                  (next.summary.mainChat == true) == result.main, sideClear(result.id) else {
                throw WorkspaceClient.Issue.rerunUnconfirmed
            }
            let destination: Selection = result.main ? .main : .side(result.id)
            if result.main { index?.main = result.id }
            else { drafts[destination] = drafts.removeValue(forKey: original) }
            index?.chats.removeAll { $0.id == chat.summary.id || $0.id == result.id }
            index?.chats.insert(next.summary, at: 0)
            replacement = result.id
            pendingRerun = nil
            resetChat(destination)
            self.chat = next
            if !result.submitted {
                notice = "This chat was replaced, but delivery wasn’t confirmed. Check the conversation before sending again."
                if let text = action.text { unverifiedText = UnverifiedText(draft: nil, edit: text) }
            }
        } catch {
            if uses(client) {
                if !resultKnown || error as? WorkspaceClient.Issue != .replaced { accessFailed(error, from: client) }
                if !checking, !resultKnown, let failure = error as? ComputerAPI.Failure, (400..<500).contains(failure.status), failure.status != 408 {
                    pendingRerun = nil
                    showRerunFailure(failure, review: action.choice.review)
                } else if pendingRerun == nil {
                    notice = "Couldn’t open this page"
                } else {
                    notice = WorkspaceClient.Issue.rerunUnconfirmed.resource
                }
            }
        }
        do { try await hold?.finish(changed: replacement != nil, replacement: replacement) }
        catch {
            if uses(client) { notice = "This workspace changed. Reopen it before continuing." }
        }
    }

    func select(_ next: Selection, search: (match: WorkspaceClient.SourceWindow, request: UUID)? = nil) {
        guard !sending, !offline, pendingRerun == nil else { return }
        #if os(macOS)
        inside.hide()
        #endif
        page = nil
        workbench = nil
        resetChat(next)
        if let search, let client, search.match.window.summary.id == chatID {
            selectedSource = (search.match, search.request, client)
        }
    }

    func readAgain(_ id: Int) { if chatID == id { chatRequest += 1 } }

    func returnToLatest() {
        guard sourceWindow != nil else { return }
        selectedSource = nil
        chat = nil
        chatUpdates = nil
        chatProblem = nil
        chatRequest += 1
    }

    private func resetChat(_ next: Selection) {
        quoted = nil
        branchReview = nil
        messageEdit = nil
        rerunReview = nil
        if selection != next { outbox = nil }
        selection = next
        selectedSource = nil
        chat = nil
        chatUpdates = nil
        chatProblem = nil
        notice = nil
        sideNotice = nil
        chatRequest += 1
    }

    /// Decision 0313: the native Settings have every page of the old ones, by the same addresses. False where this Host has none.
    private func openSettings(_ path: String) -> Bool {
        guard path == "settings" || path.hasPrefix("settings/") && !path.hasPrefix("settings/skills") || path.hasPrefix("settings?"),
              index?.settingsSections.isEmpty == false, let client, client.matchesAccessHost(host) else { return false }
        guard uses(client), !saving, uploading == nil else { return true }
        reader.stop()
        settings.open(path)
        settingsPresented = true
        return true
    }

    func settingsChanged(_ next: SettingsState) {
        guard current else { return }
        index?.showActivity = next.showActivity ?? index?.showActivity
        if index?.automaticHelp != nil { index?.automaticHelp = next.quietDiscovery ?? index?.automaticHelp }
        index?.defaultModel = next.defaultModel
    }

    /// A new chat that has this service with it.
    func startChat(with service: WorkspaceClient.ChatService) {
        guard current, !sending, offersServices || chatID != nil else { return }
        select(.new)
        updateDraft { if !$0.services.contains(where: { $0.domain == service.domain }) { $0.services.append(service) } }
    }

    func signedOut() {
        settingsPresented = false
        fail(host.kind == .thisMac ? WorkspaceClient.Issue.localSignIn : WorkspaceClient.Issue.notPaired)
    }

    /// Opens an address of the workspace (apps/linux/web/app.ts, parseRoute): what this window has, or the Host's page for it.
    func navigate(_ address: String) {
        guard !sending, pendingRerun == nil else { return }
        let path = String(address.prefix { $0 != "?" }), place = path.split(separator: "/").map(String.init)
        if path == WorkspaceClient.Page.skills.path, index?.nativeSkillSheet == true, let client, client.matchesAccessHost(host) {
            guard uses(client), !saving, uploading == nil else { return }
            reader.stop()
            settingsPresented = false
            skillsPresented = true
            return
        }
        if openSettings(address) { return }
        if path == "create-space", index?.richLibrary == true {
            let query = URLComponents(string: address)?.queryItems ?? []
            guard query.isEmpty || query.count == 1 && query.first?.name == "from" else { openPage(address); return }
            let from = query.first?.value ?? "#/library/spaces"
            let parts = from.drop { $0 == "#" || $0 == "/" }.split(separator: "/").map(String.init)
            let (beside, item) = Self.page(at: parts)
            guard parts.count <= 2, let beside, WorkspaceClient.Page.libraryPages.contains(beside) || [.feed, .ideas, .goals].contains(beside) else {
                openPage(address)
                return
            }
            startSpace(beside: beside, item: item)
            return
        }
        if path.hasPrefix("file/") {
            guard let file = path.dropFirst(5).removingPercentEncoding, WorkspaceClient.Document.validPath(file) else {
                notice = WorkspaceClient.Issue.preview.resource
                return
            }
            view(WorkspaceFile(path: file))
            return
        }
        reader.stop()
        selectedSource = nil
        messageEdit = nil
        rerunReview = nil
        if place.count == 2, place[0] == "c", let chat = Int(place[1]) { select(chat == index?.main ? .main : .side(chat)); return }
        let (known, item) = Self.page(at: place)
        guard let known else { openPage(address); return }
        #if os(macOS)
        inside.hide()
        #endif
        page = known
        pageItem = item
        workbench = nil
        notice = nil
    }

    /// The page of this window at an address, and what in it the address is about.
    private static func page(at place: [String]) -> (WorkspaceClient.Page?, String?) {
        let item = place.count == 2 ? place[1].removingPercentEncoding : nil
        switch place.first {
        case "feed": return (.feed, item)
        case "ideas": return (.ideas, item)
        case "goals": return (.goals, item)
        case "todos": return (.todos, item)
        case "activity": return (.activity, place.count == 3 && place[1] == "watches" ? place[2].removingPercentEncoding : nil)
        case "schedules", "automations": return (.activity, nil)
        case "library": return (WorkspaceClient.Page.libraryPages.first { $0.path == place.joined(separator: "/") } ?? .library, nil)
        case "computer", "desktop": return (.computer, nil)
        default: return (WorkspaceClient.Page.allCases.first { $0.path == place.joined(separator: "/") }, nil)
        }
    }

    #if os(macOS)
    /// Decision 0313: any address, from a link of the page inside this window or from outside the app: a chat, a page of this window, or the page itself.
    func visit(_ address: String) {
        guard current else { return }
        guard index != nil else { awaited = address; return }
        let place = address.split(separator: "/").map(String.init)
        switch place.first {
        case nil, "main", "home", "inbox": select(.main)
        case "side": select(.new)
        case "services": navigate("settings/services")
        case "skills": navigate("settings/profile")
        // Over the page, which is there again if nothing is chosen.
        case "search": wantsSearch += 1
        case "remove": remove(String(address.dropFirst("remove/".count)))
        default:
            navigate(address)
            if place == ["computer", "pair"] { wantsPairing = page == .computer }
        }
    }
    #endif

    /// Opens the goal its page was asked for, once.
    func reviewGoal(in list: WorkspaceClient.GoalList) {
        guard page == .goals, let id = pageItem else { return }
        pageItem = nil
        goalReview = list.items.first { $0.id == id }.map { .detail($0) }
    }

    private static let spaceDraft = Selection.discussion(WorkspaceDestination.create)
    private var spaceStarter: String { ui("I want to make a space about ") }

    /// A Space is made in a new Side chat, beside the page it was asked for on.
    func startSpace(beside source: WorkspaceClient.Page? = nil, item: String? = nil) {
        if workbench != nil { composing += 1; return }
        guard current, !offline, !sending, uploading == nil, pendingRerun == nil, let index else {
            notice = "Wait for the current send or upload to finish."
            return
        }
        if drafts[Self.spaceDraft] == nil {
            drafts[Self.spaceDraft] = Draft(text: spaceStarter, model: chosenModels[Self.spaceDraft] ?? index.defaultModel)
        }
        let beside = source ?? page.flatMap { librarySection != nil || [.feed, .ideas, .goals].contains($0) ? $0 : nil } ?? .library
        if source != nil { pageItem = item }
        talk(in: Self.spaceDraft, beside: beside)
    }

    /// The page stays, with a chat about it beside it (apps/linux/web/app.ts, startDiscussion).
    private func talk(in chat: Selection, beside page: WorkspaceClient.Page) {
        reader.stop()
        #if os(macOS)
        inside.hide()
        #endif
        self.page = nil
        resetChat(chat)
        workbench = page
        composing += 1
    }

    func closeWorkbench() {
        guard let workbench, !sending, pendingRerun == nil else { return }
        if drafts[Self.spaceDraft]?.text == spaceStarter, drafts[Self.spaceDraft]?.files.isEmpty == true,
           drafts[Self.spaceDraft]?.services.isEmpty == true, drafts[Self.spaceDraft]?.quote == nil { drafts[Self.spaceDraft] = nil }
        navigate(workbench.path + (pageItem.map { "/" + ComputerAPI.segment($0) } ?? ""))
    }

    /// A Space's own page; from beside a chat, the chat stays with it.
    func openSpace(_ path: String) {
        guard workbench == .library, let id = chatID else { navigate(path); return }
        openPage("create-space/c/\(id)?from=" + ComputerAPI.segment("#/" + path))
    }

    func view(_ file: WorkspaceFile) {
        guard current, WorkspaceClient.Document.validPath(file.path) else { return }
        reader.stop()
        viewed.append(file)
    }

    func closeFile() { _ = viewed.popLast() }

    func showChat() {
        select(selection)
    }

    func prepareBrowserDraft(_ browser: WorkspaceClient.BrowserTask, using client: WorkspaceClient) async throws {
        guard !browser.readOnly, uses(client), client.matchesAccessHost(host), index?.nativeBrowserTasks == true else {
            throw WorkspaceClient.Issue.browserChanged
        }
        let previous = selection
        let id = browser.conversationId
        let original = try await client.chat(id)
        _ = try await client.reviewBrowser(browser)
        guard !Task.isCancelled, uses(client), index?.nativeBrowserTasks == true, selection == previous,
              page == nil, !loading, !holdsHostSwitch, recoveryText == nil,
              (original.summary.mainChat == true) == (index?.main == id) else { throw WorkspaceClient.Issue.browserChanged }
        let target: Selection = index?.main == id ? .main : .side(id)
        if selection != target { select(target) }
        if drafts[target] != nil || chosenModels[target] != nil || outbox != nil {
            notice = "Your draft is unchanged. Nothing was added."
        } else {
            drafts[target] = Draft(text: browser.draft(ui), model: original.summary.model)
        }
    }

    enum DiscoveryAction { case discuss, similar, originalChat, feedback(WorkspaceClient.DiscoveryChange) }

    func perform(_ action: DiscoveryAction, on entry: WorkspaceClient.Discovery) async {
        guard AppModel.nativeDiscovery, let client, uses(client), client.matchesAccessHost(host),
              shown == entry.item.kind, !saving, !sending, !loading else { return }
        saving = true
        notice = nil
        defer { saving = false }
        do {
            switch action {
            case .feedback(let change):
                _ = try await client.changeDiscovery(entry, change)
                if uses(client) { reload += 1 }
            case .originalChat:
                let id = try await client.originalChat(for: entry)
                guard uses(client), shown == entry.item.kind, !Task.isCancelled else { return }
                select(id == index?.main ? .main : .side(id))
            case .similar:
                guard let words = entry.moreLikeThis(ui) else { throw WorkspaceClient.Issue.incompatible }
                try await prepareMain(words, subject: entry.item.name, using: client) { try await client.checkDiscovery(entry) }
            case .discuss:
                guard !entry.item.hidden else { throw WorkspaceClient.Issue.incompatible }
                try await client.checkDiscovery(entry)
                guard uses(client), shown == entry.item.kind, !Task.isCancelled else { return }
                let target = Selection.discussion(entry.path)
                if drafts[target] == nil {
                    drafts[target] = Draft(text: entry.item.discussion(ui), model: chosenModels[target] ?? index?.defaultModel,
                                           subject: entry.item.name)
                }
                #if os(macOS)
                talk(in: target, beside: entry.item.kind)
                #else
                select(target)
                #endif
            }
        } catch {
            guard uses(client), !Task.isCancelled else { return }
            if let failure = error as? ComputerAPI.Failure, failure.status == 401 { fail(error); return }
            guard shown == entry.item.kind else { return }
            if case .feedback = action {
                notice = "Couldn’t confirm the change. Check the latest item before trying again."
            } else {
                notice = "This item may have changed. Review the latest version."
            }
            reload += 1
        }
    }

    private func prepareMain(_ words: String, subject: String, using client: WorkspaceClient,
                             verify: () async throws -> Void) async throws {
        guard let index else { throw WorkspaceClient.Issue.incompatible }
        let revision = pageRevision, review = goalReview?.id
        let model: WorkspaceClient.Model?
        if let id = index.main, drafts[.main] == nil {
            let main = try await client.chat(id)
            guard main.summary.mainChat == true else { throw WorkspaceClient.Issue.replaced }
            model = main.summary.model
        } else { model = chosenModels[.main] ?? index.defaultModel }
        try await verify()
        guard uses(client), revision == pageRevision, !Task.isCancelled, self.index?.main == index.main,
              goalReview?.id == review, !sending else { return }
        goalReview = nil
        select(.main)
        if drafts[.main] != nil {
            notice = "Your Main chat draft is unchanged. Nothing was added."
        } else {
            drafts[.main] = Draft(text: words, model: model, subject: subject)
        }
    }

    /// Puts words for a scheduled task into the main chat, to be sent by the person.
    func draftTask(_ words: String) async {
        guard let client, uses(client), !loading, !saving, !sending else { return }
        saving = true
        let revision = pageRevision
        defer { saving = false }
        do { try await prepareMain(words, subject: ui("Scheduled tasks"), using: client) {} }
        catch {
            guard revision == pageRevision, uses(client), !Task.isCancelled else { return }
            accessFailed(error, from: client)
            notice = WorkspaceStrings.failure(error)
        }
    }

    enum GoalReview: Identifiable {
        case detail(WorkspaceClient.TrackedGoal), rename(WorkspaceClient.TrackedGoal), area(GoalArea)
        var id: String {
            switch self {
            case .detail(let goal): "detail." + goal.id
            case .rename(let goal): "rename." + goal.id
            case .area(let area): "area." + area.rawValue
            }
        }
    }

    func draftGoal(_ words: String, subject: String, original: WorkspaceClient.TrackedGoal? = nil) async {
        guard AppModel.nativeGoals, let client, uses(client), client.matchesAccessHost(host), shown == .goals,
              goalIssue == nil, !loading, !saving, !sending else { return }
        saving = true
        let revision = pageRevision
        defer { saving = false }
        do {
            try await prepareMain(words, subject: subject, using: client) {
                if let original { try await client.checkedGoal(original) }
                else if try await !client.richDiscovery(.goals) { throw WorkspaceClient.Issue.incompatible }
            }
        } catch {
            guard revision == pageRevision, uses(client), !Task.isCancelled else { return }
            accessFailed(error, from: client)
            goalIssue = error as? WorkspaceClient.GoalIssue ?? .unavailable
        }
    }

    func changeGoal(_ change: WorkspaceClient.GoalChange, on original: WorkspaceClient.TrackedGoal,
                    saved: (WorkspaceClient.TrackedGoal?) -> Void = { _ in }) async {
        guard AppModel.nativeGoals, let client, uses(client), client.matchesAccessHost(host), shown == .goals,
              client.chatScope == original.scope, goalIssue == nil, !loading, !saving, !sending else { return }
        saving = true
        let revision = pageRevision
        defer { saving = false }
        do {
            let result = try await client.changeGoal(original, change)
            guard uses(client) else { return }
            if pageRevision == revision { saved(result) }
            reload += 1
        } catch {
            guard uses(client) else { return }
            let status = (error as? ComputerAPI.Failure)?.status
            if status == 401 { fail(error); return }
            guard pageRevision == revision else { operationFailed(WorkspaceClient.GoalIssue.unconfirmed); return }
            if let issue = error as? WorkspaceClient.GoalIssue { goalIssue = issue }
            else if status == 409 || status == 404 { goalIssue = .changed }
            else if let status, [400, 403, 422].contains(status) { goalIssue = .refused }
            else { goalIssue = .unconfirmed }
        }
    }

    func reloadGoals() {
        goalIssue = nil
        goalReview = nil
        reload += 1
    }

    struct FeedAttempt {
        enum Recovery { case check, failed, missing }
        let prompt: WorkspaceClient.FeedPrompt
        let id = UUID()
        var recovery = Recovery.check
    }

    enum FeedAction { case generate, retry, check, cancel }
    enum GenerationAction { case stop, review, open }

    func updateFeed(_ action: FeedAction, from prompt: WorkspaceClient.FeedPrompt) async {
        guard AppModel.nativeDiscovery, let client, uses(client), client.matchesAccessHost(host), client.chatScope == prompt.scope,
              shown == .feed, !saving, !sending, !loading, editingFeed == nil, generationDecision == nil else { return }
        notice = nil
        saving = true
        defer { saving = false }
        do {
            switch action {
            case .generate, .retry:
                if action == .generate {
                    guard feedAttempt == nil else { return }
                    feedAttempt = FeedAttempt(prompt: prompt)
                } else if feedAttempt?.recovery != .missing { return }
                guard let attempt = feedAttempt else { return }
                feedAttempt?.recovery = .check
                _ = try await client.generateFeed(attempt.prompt, request: attempt.id)
                feedAttempt = nil
            case .check:
                guard let attempt = feedAttempt else { return }
                _ = try await client.checkFeed(attempt.prompt, request: attempt.id)
                feedAttempt = nil
            case .cancel:
                guard feedAttempt?.recovery == .missing else { return }
                feedAttempt = nil
            }
            if uses(client) { reload += 1 }
        } catch {
            guard uses(client) else { return }
            let failure = error as? ComputerAPI.Failure
            if failure?.status == 401 { fail(error); return }
            if action == .check {
                feedAttempt?.recovery = failure?.status == 404 ? .missing : .failed
                return
            }
            if action == .generate || action == .retry {
                if failure?.deliveryUncertain == true || error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed { return }
                feedAttempt = nil
            }
            if shown == .feed { notice = "Couldn’t confirm the update. Review the latest Feed before trying again." }
            reload += 1
        }
    }

    func updateGeneration(_ action: GenerationAction, from source: WorkspaceClient.Generation) async {
        guard AppModel.nativeDiscovery, let client, uses(client), client.matchesAccessHost(host), client.chatScope == source.scope,
              shown == source.run.kind, !saving, !sending, !loading, editingFeed == nil, generationDecision == nil,
              shown != .feed || feedAttempt == nil else { return }
        let revision = pageRevision
        notice = nil
        saving = true
        defer { saving = false }
        do {
            switch action {
            case .stop:
                _ = try await client.stopGeneration(source)
                if uses(client), revision == pageRevision { reload += 1 }
            case .review:
                let decision = try await client.reviewGeneration(source)
                guard uses(client), revision == pageRevision, !Task.isCancelled else { return }
                generationDecision = decision
            case .open:
                let chat = try await client.generationChat(source)
                guard uses(client), revision == pageRevision, !Task.isCancelled else { return }
                saving = false
                #if os(macOS)
                talk(in: chat.summary.id == index?.main ? .main : .side(chat.summary.id), beside: source.run.kind)
                #else
                openFull("discuss/c/\(chat.summary.id)?from=%23%2F\(source.run.kind.path)")
                #endif
            }
        } catch {
            guard uses(client), !Task.isCancelled else { return }
            if (error as? ComputerAPI.Failure)?.status == 401 { fail(error); return }
            guard revision == pageRevision else { return }
            notice = "Couldn’t confirm this request. Check its latest status before trying again."
            reload += 1
        }
    }

    func checkAppearance(using source: WorkspaceClient, choosing choice: WorkspaceAppearance.Choice? = nil) async {
        guard !Task.isCancelled, uses(source), source.matchesAccessHost(host), index?.settingsSections.isEmpty == false,
              appearanceStatus != .checking else { return }
        if let choice {
            guard settingsPresented, !saving, !sending, !loading, appearanceStatus == .idle,
                  let appearance, !choice.matches(appearance) else { return }
            if case .language = choice, !appearance.offersLanguage { return }
            saving = true
        }
        appearanceStatus = .checking
        defer {
            if choice != nil { saving = false }
            if appearanceStatus == .checking { appearanceStatus = .idle }
        }
        do {
            let result = try await WorkspaceAppearance.checked(in: self, using: source, choice: choice)
            guard !Task.isCancelled, uses(source), index?.settingsSections.isEmpty == false,
                  choice == nil || settingsPresented else { return }
            appearance = result
            #if os(macOS)
            if AppModel.workspaceChrome {
                AppModel.shared.workspaceTheme = result.mode.scheme.map { (host.id, $0) }
            }
            #endif
        } catch {
            guard !Task.isCancelled, uses(source), index?.settingsSections.isEmpty == false else { return }
            appearanceStatus = .unavailable
        }
    }

    func refreshAutomaticHelp() async {
        guard current, let client, index?.automaticHelp != nil, !saving else { return }
        do {
            let enabled = try await client.automaticHelp()
            guard current, !Task.isCancelled, !saving else { return }
            index?.automaticHelp = enabled
        } catch {
            if !Task.isCancelled { notice = WorkspaceStrings.failure(error) }
        }
    }

    func changeAutomaticHelp(_ enabled: Bool) {
        guard current, let client, let previous = index?.automaticHelp, previous != enabled, !loading, !saving else { return }
        index?.automaticHelp = enabled
        notice = nil
        saving = true
        Task {
            defer { saving = false }
            do { try await client.setAutomaticHelp(enabled) }
            catch {
                guard current else { return }
                index?.automaticHelp = previous
                notice = WorkspaceStrings.failure(error)
            }
        }
    }

    func changeShowActivity(_ shown: Bool) {
        guard current, let client, let previous = index?.showActivity, previous != shown, !loading, !saving else { return }
        index?.showActivity = shown
        notice = nil
        saving = true
        Task {
            defer { saving = false }
            do { try await client.setActivityShown(shown) }
            catch {
                guard current else { return }
                index?.showActivity = previous
                notice = WorkspaceStrings.failure(error)
            }
        }
    }

    /// Decision 0303: what was allowed on a card asks again from now on.
    func takeBack(_ action: String) async {
        guard current, let client else { return }
        do {
            try await client.takeBack(action)
            guard current else { return }
            approvalRevision += 1
            if chatID != nil { chatRequest += 1 }
        } catch {
            accessFailed(error, from: client)
            fault(error)
        }
    }

    func markRead(_ id: Int) async {
        guard !Task.isCancelled, current, page == nil, sourceWindow == nil, id == chatID, chat?.summary.unread == true, let client else { return }
        do {
            try await client.markRead(id)
            guard current, chatID == id else { return }
            chat?.summary.unread = false
            if let row = index?.chats.firstIndex(where: { $0.id == id }) { index?.chats[row].unread = false }
        } catch {
            if !Task.isCancelled && chatID == id { notice = WorkspaceStrings.failure(error) }
        }
    }

    /// What is typed as an answer, by its question. A card beside the chat is drawn anew as the chat goes on, and the words stay.
    var typedAnswers: [String: String] = [:]
    /// `prompt`: what is answered, if not the question the chat itself waits on.
    func respond(to value: WorkspaceClient.Chat, option: String? = nil, prompt asked: WorkspaceClient.Chat.Prompt? = nil, review: WorkspaceClient.Generation.Decision? = nil) async {
        if let review {
            guard let client, uses(client), client.matchesAccessHost(host), shown == review.source.run.kind, !sending, !saving,
                  let option, let prompt = value.pendingPrompt, generationDecision?.id == prompt.id,
                  generationDecision?.source.run.id == review.source.run.id, value.decision != nil else { return }
            sending = true
            defer { sending = false }
            do {
                try await client.answer(prompt, in: value.summary.id, option: option, review: review)
                notice = nil
            } catch {
                guard uses(client) else { return }
                if (error as? ComputerAPI.Failure)?.status == 401 { fail(error); return }
                notice = "Couldn’t confirm this request. Check its latest status before trying again."
            }
            generationDecision = nil
            if uses(client) { reload += 1 }
            return
        }
        guard current, let client, let id = chatID, id == value.summary.id, !sending, answering == nil else { return }
        if option == nil { sending = true } else { answering = (asked ?? value.pendingPrompt)?.id }
        defer { sending = false; answering = nil; chatRequest += 1 }
        do {
            if let option, let prompt = asked ?? value.pendingPrompt, let decision = value.decision(about: prompt), chat?.decision(about: prompt) == decision {
                try await client.answer(prompt, in: id, option: option)
                typedAnswers[prompt.id] = nil
            } else if option == nil, value.busy {
                try await client.stop(id, started: value.runStartedAt)
            } else { throw WorkspaceClient.Issue.replaced }
            notice = nil
        } catch { operationFailed(error) }
    }

    func connect() async {
        guard current, !sending, !saving, !expired else { return }
        loading = true
        defer { loading = false }
        do {
            let api = await ComputerAPI.of(host)
            var expected = client?.connection ?? host.connectionID
            #if os(macOS)
            if AppModel.shared.mainWorkspace === self {
                expected = expected ?? parked?.connection ?? host.nativeMainConnection ?? releasedChat?.scope.profile
            }
            #endif
            let next = try await WorkspaceClient.connect(api, expectedConnection: expected, kind: host.kind)
            if let client, next.epoch != client.epoch || next.device != client.device { throw WorkspaceClient.Issue.replaced }
            if let savedChat, next.chatScope != savedChat.scope { throw WorkspaceClient.Issue.replaced }
            var entry: WorkspaceClient.ChatEntry?
            #if os(macOS)
            if AppModel.shared.mainWorkspace === self, next.device?.isEmpty != false { throw WorkspaceClient.Issue.localSignIn }
            if let parked, next.epoch != parked.epoch || next.device != parked.device { throw WorkspaceClient.Issue.replaced }
            entry = releasedChat
            #endif
            if AppModel.shared.preview === self, client == nil, savedChat == nil, !hasUnsentWork {
                entry = try await WorkspaceOutbox.previewChat(for: host, client: next)
            }
            async let state = try? next.settingsState()
            let snapshot = try await next.index(), models = await state
            guard !Task.isCancelled, current else { return }
            if pendingRerun != nil { return }
            if let savedChat {
                guard snapshot.main == savedChat.main, snapshot.main == savedChat.chat.summary.id ||
                    snapshot.chats.contains(where: { $0.id == savedChat.chat.summary.id }) else { throw WorkspaceClient.Issue.replaced }
            }
            let preserved = preserveReplacedEdit(in: snapshot, client: next)
            if let main = index?.main, main != snapshot.main, !preserved { throw WorkspaceClient.Issue.replaced }
            if index?.main == nil, let main = snapshot.main, drafts[.main]?.services.isEmpty == false {
                uncheckedServices.insert(main)
            }
            if let entry {
                try next.checkEntry(entry, in: snapshot, for: host.kind)
                selection = entry.main ? .main : entry.id.map(Selection.side) ?? .new
            }
            #if os(macOS)
            if let parked, parked.main != snapshot.main, parked.main != nil || drafts[.main] != nil { throw WorkspaceClient.Issue.replaced }
            releasedChat = nil
            parked = nil
            #endif
            client = next
            index = snapshot
            if let models { settings.state = models }
            #if os(macOS)
            AppModel.shared.rememberMainWorkspace(self)
            if let address = awaited { awaited = nil; visit(address) }
            #endif
            if offline {
                offline = false
                savedChat = nil
                chat = nil
                notice = nil
            }
            if AppModel.nativeSavedChat, host.kind == .remote, next.matchesAccessHost(host) {
                do { try AppModel.shared.store.rememberChatScope(snapshot.canSend ? next.chatScope : nil, for: host) }
                catch { notice = "Couldn’t prepare this chat for offline use." }
            }
            problem = nil
            chatRequest += 1
        } catch {
            guard !Task.isCancelled, current else { return }
            if case HostProbeError.unreachable(_, let code) = error, let code, ReachProblem.reachability.contains(code),
               AppModel.nativeSavedChat, client == nil, index == nil, host.kind == .remote, !expired,
               savedChat != nil || drafts.isEmpty {
                do {
                    if let saved = try await WorkspaceOutbox.savedChat(for: host) {
                        guard current, !Task.isCancelled else { return }
                        if let savedChat, savedChat.scope != saved.scope || savedChat.chat.summary.id != saved.chat.summary.id {
                            throw WorkspaceClient.Issue.replaced
                        }
                        savedChat = saved
                        chat = saved.chat
                        selection = saved.main == saved.chat.summary.id ? .main : .side(saved.chat.summary.id)
                        outbox = saved.waiting == .empty ? nil : saved.waiting
                        offline = true
                        problem = nil
                        return
                    }
                } catch is DecodingError {
                    guard !Task.isCancelled, current else { return }
                    fail(WorkspaceClient.Issue.incompatible)
                    return
                } catch {
                    guard !Task.isCancelled, current else { return }
                    fail(error)
                    return
                }
            }
            fail(error)
        }
    }

    func savedChatRemoved() {
        guard savedChat != nil else { return }
        fail(WorkspaceClient.Issue.replaced)
    }

    func followChanges() async {
        guard current, !offline, let client else { return }
        var pending: Task<Void, Never>?
        var pendingList: Task<Void, Never>?
        var pendingCounts: Task<Void, Never>?
        defer {
            pending?.cancel()
            pendingList?.cancel()
            pendingCounts?.cancel()
            updateStream = false
        }
        do {
            for try await event in try await client.events() {
                guard current, !Task.isCancelled else { return }
                if event.name == "library" || event.name == "conversation" { searchRevision += 1 }
                settings.hear(event.name)
                switch event.name {
                case "content":
                    fail(WorkspaceClient.Issue.replaced)
                    return
                case "devices":
                    reload += 1
                case "commands" where event.conversationID == chatID: coding.read(in: self)
                case "computer": computerRevision += 1
                case "host": hostRevision += 1
                case "secrets" where settingsPresented && index?.storeSettings == true: storeRevision += 1
                case "pages" where index?.nativeBrowserTasks == true: browserRevision += 1
                case "services" where page == nil && index?.nativeChatServices == true: serviceRevision += 1
                case "settings", "identity", "library", "discovery", "goals", "services", "skills", "repositories":
                    pending?.cancel()
                    pending = Task {
                        try? await Task.sleep(for: .milliseconds(300))
                        guard !Task.isCancelled, current else { return }
                        if !saving && !sending { reload += 1 }
                    }
                case "conversation":
                    if event.conversationID == chatID, !sending, !loading, page == nil,
                       chat?.busy != true || chat?.needsAttention == true { chatRequest += 1 }
                    pendingList?.cancel()
                    pendingList = Task { await refreshChatList(client) }
                case "ready", "notifications":
                    if event.name == "notifications" { panelRevision += 1 }
                    guard AppModel.nativeChatUpdates else { continue }
                    updateStream = false
                    pendingCounts?.cancel()
                    pendingCounts = Task {
                        if event.name == "notifications" {
                            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                        }
                        await refreshUpdateCounts(client)
                    }
                case "approvalHistory":
                    approvalRevision += 1
                    if chat?.allowed != nil, chat?.busy == false, !sending, !loading, page == nil { chatRequest += 1 }
                case "todos", "schedules":
                    panelRevision += 1
                    taskRevision += 1
                case "watches": taskRevision += 1
                case "review", "approvals": panelRevision += 1
                default: break
                }
            }
            guard !Task.isCancelled, current else { return }
            await connect()
            if index != nil { streamRevision += 1 }
        } catch {
            guard !Task.isCancelled, current else { return }
            fail(error)
        }
    }

    private(set) var streamRevision = 0

    private func refreshUpdateCounts(_ client: WorkspaceClient) async {
        do {
            let counts = try await client.chatUpdateCounts()
            guard !Task.isCancelled, uses(client) else { return }
            let previous = updateCounts
            countsUnavailable = false
            updateCounts = counts
            updateStream = counts != nil
            guard let counts else { chatUpdates = nil; return }
            if let id = chatID, page == nil, previous == nil || counts[id] != nil || previous?[id] != nil {
                chatRequest += 1
            }
        } catch {
            guard !Task.isCancelled, uses(client) else { return }
            accessFailed(error, from: client)
            countsUnavailable = true
            updateCounts = nil
        }
    }

    var readProblem: ReadProblem? {
        guard let id = chatID else { return nil }
        return readProblems[id] ?? (countsUnavailable ? .unavailable : nil)
    }

    var checkingRead: Bool { chatID.map(reading.contains) == true }

    var canAcknowledge: Bool {
        updateStream && current && !expired && !offline && !loading && !sending && !saving && !checkingRead &&
            sourceWindow == nil && readProblem == nil && page == nil && chatUpdates?.chat == chatID && displayedRequest == chatRequest
    }

    func acknowledge(_ receipt: WorkspaceClient.ChatRead, request: Int) {
        let id = receipt.conversationId
        guard canAcknowledge, let client, chatID == id, request == chatRequest, !Task.isCancelled else { return }
        displayedRequest = -1
        reading.insert(id)
        Task {
            defer { reading.remove(id) }
            do { try await client.markChatUpdates(receipt) }
            catch {
                accessFailed(error, from: client)
                let status = (error as? ComputerAPI.Failure)?.status
                readProblems[id] = status.map { (400..<500).contains($0) && $0 != 408 } == true ? .unavailable : .uncertain(receipt)
            }
        }
    }

    func recoverRead() async {
        guard let id = chatID, let client, uses(client), !checkingRead, let problem = readProblem else { return }
        if case .uncertain(let receipt) = problem {
            reading.insert(id)
            defer { reading.remove(id) }
            do {
                let confirmed = try await client.checkChatUpdates(receipt)
                guard uses(client), !Task.isCancelled else { return }
                if !confirmed { readProblems[id] = .unread; return }
            } catch {
                accessFailed(error, from: client)
                if !Task.isCancelled, chatID == id { notice = WorkspaceStrings.failure(error) }
                return
            }
        }
        readProblems[id] = nil
        if countsUnavailable { streamRevision += 1 }
        else if id == chatID { chatRequest += 1 }
    }

    private func replaceChats(_ rows: [WorkspaceClient.Summary]) throws {
        if let main = rows.first(where: { $0.mainChat == true }), main.id != index?.main {
            guard index?.main == nil else { throw WorkspaceClient.Issue.replaced }
            index?.main = main.id
            if selection == .main { chatRequest += 1 }
        }
        index?.chats = rows
    }

    private func refreshChatList(_ client: WorkspaceClient) async {
        let revision = sideRevision
        do {
            try await Task.sleep(for: .milliseconds(250))
            let rows = try await client.chatList()
            guard !Task.isCancelled, uses(client), revision == sideRevision, index != nil, pendingRerun == nil else { return }
            if let edit = messageEdit, !rows.contains(where: { $0.id == edit.choice.review.id && ($0.mainChat == true) == (selection == .main) }) {
                await connect()
                return
            }
            try replaceChats(rows)
        } catch {
            guard !Task.isCancelled, uses(client), revision == sideRevision else { return }
            if let status = (error as? ComputerAPI.Failure)?.status, [401, 403].contains(status) { fail(error) }
            else if error as? WorkspaceClient.Issue == .replaced { fail(error) }
            else { notice = WorkspaceStrings.failure(error) }
        }
    }

    func reviewSideChat(_ row: WorkspaceClient.Summary, change: WorkspaceClient.SideChange, modal: Bool) {
        guard sideEditor == nil, !sending, !saving, !loading, !offline, !expired, pendingRerun == nil,
              messageEdit == nil || row.id != chatID, row.sideActions != nil else { return }
        sideNotice = nil
        let editor = WorkspaceSideEditor(original: row, change: change, modal: modal)
        if case .pin = change { Task { await applySideChat(editor) } }
        else { sideEditor = editor }
    }

    private func finishSideChange(_ editor: WorkspaceSideEditor, message: String) {
        let id = editor.original.id
        if editor.change.removesRow {
            index?.chats.removeAll { $0.id == id }
            if selection == .side(id) { resetChat(.main) }
        }
        if sideEditor === editor { sideEditor = nil }
        sideNotice = message
    }

    private func sideClear(_ id: Int) -> Bool {
        drafts[.side(id)] == nil && chosenModels[.side(id)] == nil && (chatID != id || outbox == nil)
    }

    private func submitSideChange(_ editor: WorkspaceSideEditor, using client: WorkspaceClient) async throws -> String? {
        let original = editor.original, change = editor.proposed
        guard uses(client), !Task.isCancelled, sideEditor === editor || editor.pinning && sideEditor == nil else { return nil }
        if editor.mode == .edit {
            guard let review = original.sideActions, index?.chats.first(where: { $0.id == original.id })?.sideActions == review,
                  !change.removesRow || sideClear(original.id) else { return nil }
            do {
                try await client.changeSideChat(original, change)
                return editor.result(ui)
            } catch {
                guard (error as? ComputerAPI.Failure)?.deliveryUncertain == true || error is DecodingError ||
                    error as? WorkspaceClient.Issue == .unconfirmed else { throw error }
                editor.mode = .check
            }
        }
        let latest = try await client.sideChatAfterChange(original)
        if let latest, change.matches(latest) { return editor.result(ui) }
        if latest == nil && change == .delete { return ui("This chat is no longer available.") }
        return nil
    }

    func applySideChat(_ editor: WorkspaceSideEditor) async {
        guard let client, uses(client), client.matchesAccessHost(host), !sending, !saving, !loading,
              editor.canApply, sideEditor === editor || editor.pinning && sideEditor == nil else { return }
        sending = true
        sideRevision += 1
        chatRequest += 1
        defer { sending = false; sideRevision += 1; chatRequest += 1 }
        editor.problem = nil
        var hold: WorkspaceOutbox.SideHold?
        if editor.mode == .edit && editor.change.removesRow {
            do {
                let id = editor.original.id
                guard sideClear(id), let checked = try await WorkspaceOutbox.holdSideChat(in: self, client: client, chat: id) else {
                    editor.problem = ui("Check this chat for drafts and waiting messages in both workspaces first.")
                    editor.mode = .conflict
                    return
                }
                hold = checked
            } catch {
                editor.problem = ui("Couldn’t open this page")
                return
            }
        }
        var message: String?
        do { message = try await submitSideChange(editor, using: client) }
        catch {
            accessFailed(error, from: client)
            if editor.mode == .check {
                editor.problem = ui("Couldn’t check the result. Try again. The change hasn’t been sent again.")
            } else if (error as? ComputerAPI.Failure)?.status != 409 {
                editor.problem = ui.error(error)
            }
        }
        var releaseProblem: String?
        do { try await hold?.finish(changed: message != nil) }
        catch { releaseProblem = ui("Couldn’t open this page") }
        guard uses(client), !Task.isCancelled else { return }
        if let message {
            finishSideChange(editor, message: message)
        } else {
            if editor.problem == nil {
                editor.mode = .conflict
                editor.problem = ui("This chat changed or has work in progress. Review it again.")
            }
            if editor.pinning { sideNotice = editor.problem }
        }
        if let releaseProblem { sideNotice = releaseProblem }
        do {
            let rows = try await client.chatList()
            guard uses(client) else { return }
            try replaceChats(rows)
        } catch {
            accessFailed(error, from: client)
            if uses(client) { sideNotice = ui("Couldn’t load this list.") }
        }
    }

    /// Decision 0299: the one button of a line about the Host's computer.
    func pressHealth(_ id: String, ui: WorkspaceStrings) async {
        guard current, let client, !sending else { return }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do { try await client.pressHealth(id, language: ui.code); notice = nil }
        catch { fault(error) }
    }

    /// Decision 0100: the person's own words, sent as a message to a working chat is, so that a chat that is working again by then takes them into its line.
    func keepGoing() async {
        guard current, let client, let id = chatID, !sending else { return }
        struct Body: Encodable { let text: String; let attachments: [String]; let queue: String }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do {
            let body = Body(text: ui("Keep going from where you stopped. Check what the last step did before you repeat it."), attachments: [], queue: UUID().uuidString.lowercased())
            let _: WorkspaceClient.Anything = try await client.write("POST", "conversations/\(id)/messages", body)
            notice = nil
        } catch { fault(error) }
    }

    func waitAgain(_ schedule: String) async -> Bool {
        guard current, let client, !sending, let key = schedule.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-_"))) else { return false }
        sending = true
        defer { sending = false; chatRequest += 1; tasksChanged() }
        do { let _: WorkspaceClient.Anything = try await client.write("POST", "schedules/\(key)/renew", [String: String]()); notice = nil; return true }
        catch { fault(error); return false }
    }

    func undoSkill(_ entry: Int, in id: Int) async {
        guard current, let client, chatID == id, !sending else { return }
        sending = true
        defer { sending = false; chatRequest += 1 }
        do { try await client.undoSkill(entry, in: id); notice = nil }
        catch { fault(error) }
    }

    private func fail(_ error: any Error) {
        selectedSource = nil
        if stayInChat(error) { return }
        let status = (error as? ComputerAPI.Failure)?.status
        switch error {
        case HostProbeError.certificate, HostProbeError.incompatible, HostProbeError.wrongHost,
             WorkspaceClient.Issue.notPaired, WorkspaceClient.Issue.localSignIn, WorkspaceClient.Issue.replaced:
            expired = true
            if case WorkspaceClient.Issue.replaced = error { replaced = true }
        default: expired = status == 401 || status == 403
        }
        generationDecision = nil
        if expired {
            #if os(macOS)
            inside.hide()
            inside.drop()
            #endif
            settings.state = nil
            settingsPresented = false
            skillsPresented = false
            messageEdit = nil
            rerunReview = nil
            pendingRerun = nil
            unverifiedText = nil
            sideEditor = nil
            sideNotice = nil
            goalReview = nil
            goalIssue = nil
            editingFeed = nil
            feedAttempt = nil
            drafts.removeAll()
            libraryFilters.removeAll()
            workbench = nil
            viewed = []
            uncheckedServices.removeAll()
            updateCounts = nil
            readProblems.removeAll()
            chatUpdates = nil
            chosenModels.removeAll()
            #if os(macOS)
            parked = nil
            releasedChat = nil
            #endif
            outbox = nil
            client = nil
        }
        if !expired, savedChat?.current == true, case HostProbeError.unreachable(_, let code) = error,
           let code, ReachProblem.reachability.contains(code), OfflineShell.opens(host) { return }
        offline = false
        savedChat = nil
        problem = status == 401 && host.kind == .thisMac ? ui.error(WorkspaceClient.Issue.localSignIn) : ui.error(error)
        index = nil
        chat = nil
    }

    private func stayInChat(_ error: any Error) -> Bool {
        guard !expired, current, page == nil, host.kind == .remote, host.connectionID == client?.connection,
              client?.device?.isEmpty == false, index?.canSend == true, let chat, chat.summary.id == chatID,
              chat.summary.visible, chat.summary.model?.pinned == true, let checkedAt,
              Date().timeIntervalSince(checkedAt) < 30 * 86_400 else { return false }
        let code: URLError.Code?
        switch error {
        case let HostProbeError.unreachable(_, reach): code = reach
        case let failure as ComputerAPI.Failure: code = failure.reach
        default: code = (error as? URLError)?.code
        }
        guard let code, ReachProblem.reachability.contains(code) else { return false }
        selectedSource = nil
        offline = true
        return true
    }

    func readChat() async {
        guard !offline, pendingRerun == nil else { return }
        guard let client, let id = chatID else { chat = nil; return }
        let request = chatRequest
        var snapshot: WorkspaceClient.ChatSnapshot?
        if updateStream {
            do { snapshot = try await client.chatUpdateSnapshot(id) }
            catch {
                guard request == chatRequest, !Task.isCancelled, uses(client) else { return }
                accessFailed(error, from: client)
                if readProblems[id] == nil { readProblems[id] = .unavailable }
            }
        }
        do {
            var checkedHistory = false
            while uses(client) && page == nil && request == chatRequest && !Task.isCancelled {
                let result = try await client.chat(id, nativeReplies: AppModel.nativeRichContent)
                guard uses(client), request == chatRequest, !Task.isCancelled else { return }
                if let window = sourceWindow {
                    let rows = try window.presentation(in: result)
                    if rows == nil && !checkedHistory {
                        try await window.recheck(using: client)
                        guard uses(client), request == chatRequest, !Task.isCancelled, sourceWindow?.id == window.id else { return }
                        checkedHistory = true
                    }
                    sourceTranscript = rows
                }
                chat = result
                arriving = nil
                if result.queued?.contains(where: { $0.held == true && $0.manual != true }) == true { Task { await takeHeld(in: id) } }
                if let snapshot {
                    do {
                        chatUpdates = try snapshot.presented(in: result)
                        displayedRequest = request
                    } catch {
                        if readProblems[id] == nil { readProblems[id] = .unavailable }
                    }
                }
                checkedAt = Date()
                chatProblem = nil
                if let row = index?.chats.firstIndex(where: { $0.id == id }) {
                    index?.chats[row] = result.summary
                } else if selection != .main {
                    index?.chats.insert(result.summary, at: 0)
                }
                guard result.busy, !result.needsAttention else { break }
                try await Task.sleep(for: .milliseconds(850))
            }
        } catch {
            guard current, request == chatRequest, !Task.isCancelled else { return }
            if let failure = error as? ComputerAPI.Failure, [401, 403].contains(failure.status) { fail(error); return }
            if stayInChat(error) { return }
            chatProblem = sourceWindow == nil ? WorkspaceStrings.failure(error) : WorkspaceClient.Issue.searchSource.resource
            chat = nil
        }
    }

    var canChooseReply: Bool {
        AppModel.nativeRichContent && current && !offline && !saving && destination != nil && !hasDraft && !needsServiceCheck &&
            outbox == nil && chat?.busy == false && chat?.needsAttention == false
    }

    func chooseReply(_ words: String, after block: WorkspaceClient.Block, reference: WorkspaceClient.MessageRef) async {
        guard canChooseReply, let chat, chat.replyState(for: block) == .ready(reference),
              block.answer?.parts.contains(where: {
                  if case .choices(let options) = $0 { return options.contains(words) }
                  return false
              }) == true else {
            notice = "Review the latest reply before choosing an answer."
            return
        }
        drafts[selection] = Draft(text: words, model: route, afterMessage: reference)
        await submit()
    }

    /// What a press on an offered answer, or on a card's button, says for the person.
    func say(_ words: String, after block: WorkspaceClient.Block?) async {
        if let block, let chat, case .ready(let reference) = chat.replyState(for: block), canChooseReply {
            await chooseReply(words, after: block, reference: reference)
            return
        }
        guard current, !offline, !saving, !sending, destination != nil else { return }
        guard ownWords(words) else { return }
        await submit()
    }

    /// Words the person can finish: into the message box, unless something of theirs is in it.
    @discardableResult func ownWords(_ words: String) -> Bool {
        guard !hasDraft, messageEdit == nil, pendingRerun == nil, outbox == nil else {
            notice = "Send or clear your message first, then try again."
            return false
        }
        drafts[selection] = Draft(text: words, model: route)
        wantsWriting += 1
        return true
    }

    private func checkDelivery(_ pending: Delivery, draft: Draft, using client: WorkspaceClient) async throws -> Bool {
        guard let id = chatID else { throw WorkspaceClient.Issue.replaced }
        switch pending {
        case .checkQueue(let request):
            let view = try await client.chat(id)
            guard view.queued?.contains(where: {
                $0.id == request.uuidString.lowercased() && $0.text == draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    && $0.files == draft.files.map(\.path)
            }) == true else { throw WorkspaceClient.Issue.unconfirmed }
        case .check(let request), .retry(let request):
            drafts[selection]?.delivery = .check(request)
            do { try await client.receipt(for: request, in: id) }
            catch let error as ComputerAPI.Failure where error.status == 404 {
                guard uses(client), chatID == id else { return false }
                drafts[selection]?.delivery = .retry(request)
                return false
            }
        }
        return true
    }

    func submit(target: String? = nil, steer: Bool = true, retry: UUID? = nil) async {
        if let messageEdit {
            if canRerun(messageEdit), target == nil, retry == nil { rerunReview = messageEdit }
            return
        }
        guard current, canSend, let client, let draft = drafts[selection], let model = draft.model else { return }
        if let retry, retry != retryRequest || target != nil {
            notice = WorkspaceClient.Issue.unconfirmed.resource
            return
        }
        selectedSource = nil
        typesAhead = draft.delivery == nil || retry != nil
        sending = true
        notice = nil
        defer { typesAhead = false; sending = false; keepAhead(); chatRequest += 1 }
        do {
            if let pending = draft.delivery, retry == nil {
                guard try await checkDelivery(pending, draft: draft, using: client) else { return }
            } else {
                let id = try await reserve(using: model, client: client)
                let behind = target == nil && chat?.busy == true && chat?.pendingPrompt != nil
                guard target == chat?.queueTarget, target != nil || behind || chat?.busy != true else { throw WorkspaceClient.Issue.unconfirmed }
                let request = retry ?? UUID()
                drafts[selection]?.delivery = target == nil && !behind ? .check(request) : .checkQueue(request)
                do {
                    if behind {
                        try await client.wait(draft.text, files: draft.files, in: id, request: request, steer: steer && chat?.steerable == true)
                    } else if let target {
                        try await client.enqueue(draft.text, files: draft.files, target: target, in: id,
                                                 model: model, request: request, steer: steer)
                    } else {
                        try await client.send(draft.text, to: id, model: model, requestID: request,
                                              attachments: draft.files, reply: draft.quote?.ref, afterMessage: draft.afterMessage)
                    }
                }
                catch let error as ComputerAPI.Failure where retry == nil && (400..<500).contains(error.status) && error.status != 408 {
                    if draft.afterMessage != nil { drafts[selection] = nil }
                    else { drafts[selection]?.delivery = draft.delivery }
                    throw error
                }
            }
            guard uses(client) else { return }
            if let chatID {
                let files = draft.files.map(\.path)
                if case .checkQueue(let request) = drafts[selection]?.delivery {
                    let id = request.uuidString.lowercased()
                    if chat?.queued?.contains(where: { $0.id == id }) != true {
                        chat?.queued = (chat?.queued ?? []) + [.init(id: id, text: draft.text, files: files, steer: steer && chat?.steerable == true, held: nil, manual: nil)]
                    }
                } else if draft.delivery == nil || retry != nil { arriving = (chatID, draft.text, files) }
            }
            drafts[selection] = nil
        } catch WorkspaceClient.Issue.unanswered {
            guard uses(client) else { return }
            drafts[selection] = nil
            notice = WorkspaceClient.Issue.unanswered.resource
        } catch ServiceIssue.review {
            notice = "Message not sent. Check the services in this chat."
        } catch is DecodingError {
            feedback = .message(WorkspaceClient.Issue.unconfirmed.resource)
        } catch WorkspaceClient.Issue.unconfirmed where drafts[selection]?.delivery != nil {
            // The message itself says so, with what can be done.
            feedback = .message(WorkspaceClient.Issue.unconfirmed.resource)
        } catch {
            if let failure = error as? ComputerAPI.Failure, [401, 403].contains(failure.status) { fail(error); return }
            if draft.afterMessage != nil, let refusal = error as? ComputerAPI.Failure, [400, 409].contains(refusal.status) {
                notice = "Review the latest reply before choosing an answer."
            } else { fault(error) }
        }
    }

    private func reserve(using model: WorkspaceClient.Model, client: WorkspaceClient) async throws -> Int {
        guard !needsServiceCheck else { throw WorkspaceClient.Issue.unconfirmed }
        if let chatID {
            guard stagedServices.isEmpty else { throw WorkspaceClient.Issue.incompatible }
            return chatID
        }
        let before = selection
        let staged = stagedServices
        guard staged.isEmpty || offersServices else { throw WorkspaceClient.Issue.incompatible }
        let id = try await client.reserve(main: before == .main, model: model)
        guard current, !expired, selection == before, self.client?.epoch == client.epoch else { throw WorkspaceClient.Issue.replaced }
        chosenModels[before] = nil
        if before == .main { index?.main = id }
        else {
            selection = .side(id)
            drafts[selection] = drafts.removeValue(forKey: before)
            ahead[selection] = ahead.removeValue(forKey: before)
        }
        if !staged.isEmpty { try await applyServices(staged, to: id, model: model, client: client) }
        return id
    }

    private func applyServices(_ staged: [WorkspaceClient.ChatService], to id: Int,
                               model: WorkspaceClient.Model, client: WorkspaceClient) async throws {
        do {
            let reserved = try await client.chat(id)
            guard !reserved.busy, !reserved.needsAttention, reserved.summary.model == model, reserved.blocks.isEmpty else {
                throw WorkspaceClient.Issue.route
            }
            let bound = try await client.bindServices(staged, to: id)
            var confirmed: [WorkspaceClient.ChatService] = []
            for item in bound {
                guard uses(client), chatID == id, staged == stagedServices else { throw WorkspaceClient.Issue.replaced }
                confirmed = try await client.setService(item, attached: true, in: id)
            }
            guard uses(client), chatID == id, Set(confirmed.map(\.identity)) == Set(staged.map(\.identity)) else {
                throw WorkspaceClient.Issue.unconfirmed
            }
            updateDraft { $0.services.removeAll() }
            serviceRevision += 1
        } catch {
            guard uses(client), chatID == id else { throw error }
            if (error as? ComputerAPI.Failure)?.status == 401 { throw error }
            uncheckedServices.insert(id)
            throw ServiceIssue.review
        }
    }

    func prepareTalk(for destination: Destination, task: String?) async throws -> Int {
        guard current, !offline, outbox == nil, !sending, !needsServiceCheck, stagedServices.isEmpty,
              let client, let route, routeReady, delivery == nil,
              self.destination == destination, chat?.needsAttention != true, (chat?.busy == true) == (task != nil),
              task == nil || index?.checkedTalk == true && chat?.queueTarget == task else { throw WorkspaceClient.Issue.route }
        sending = true
        defer { sending = false; chatRequest += 1 }
        return try await reserve(using: route, client: client)
    }

    func finishTalk(_ turn: WorkspaceClient.TalkTurn) {
        guard current, turn.chat == chatID, turn.state == .sent || turn.state == .read else { return }
        tell(turn.state == .read ? "The task read your correction." : "Voice message sent.")
        chatRequest += 1
    }

    func sendTalk(_ words: String, id: Int, model: WorkspaceClient.Model, request: UUID) async throws {
        guard current, !offline, outbox == nil, !sending, !needsServiceCheck, let client, id == chatID, model == route, delivery == nil else { throw WorkspaceClient.Issue.route }
        sending = true
        defer { sending = false; chatRequest += 1 }
        let latest = try await client.chat(id)
        guard !latest.busy, !latest.needsAttention, latest.summary.model == model, current, id == chatID else { throw WorkspaceClient.Issue.route }
        try await client.send(words, to: id, model: model, requestID: request)
    }

    func movePages(_ offsets: IndexSet, to destination: Int, in order: WorkspaceClient.Order) {
        guard order == index?.order, let source = offsets.first, offsets.count == 1,
              order.all.indices.contains(source), (0...order.all.count).contains(destination) else { return }
        let position = source < destination ? destination - 1 : destination
        guard source != position else { return }
        let top = position < order.tabs.count
        move(order.moving(order.all[source], toTabs: top, at: top ? position : position - order.tabs.count))
    }

    func move(_ next: WorkspaceClient.Order) {
        guard let before = index?.order, Set(before.all) == Set(next.all), before.removed == next.removed else { return }
        arrange({ $0 == before ? next : nil }) { try await $0.save($1, replacing: $2) }
    }

    func setTab(_ key: String, shown: Bool) {
        guard WorkspaceClient.Order.removable.contains(key) else { return }
        arrange({ order in
            guard order.removed != nil else { return nil }
            if shown { return order.restoring(key) }
            return order.canRemove(key) ? order.removing(key) : nil
        }, done: { [weak self] in
            if self?.gone?.key == key { self?.gone = nil }
        }) { try await $0.save($1, replacing: $2) }
    }

    /// Decision 0314: a page or a Space leaves the navigation on every device. A Space stays in the Library.
    func remove(_ key: String) {
        guard let index, index.order.canRemove(key) else { return }
        let item = WorkspaceDestination(key, in: index, ui: ui), was = Gone(key: key, name: item.title, before: index.order)
        #if os(macOS)
        let open = shows(item)
        #else
        let open = item.selected(on: page)
        #endif
        arrange({ $0.canRemove(key) ? $0.removing(key) : nil }, begun: { [weak self] in
            self?.gone = nil
            if open { self?.select(.main) }
        }, done: { [weak self] in self?.gone = was }) { client, next, previous in
            if was.space { try await client.place(key, "hidden") } else { try await client.save(next, replacing: previous) }
        }
    }

    func bringBack(_ was: Gone) {
        guard gone == was else { return }
        arrange({ $0.back(was.key, as: was.before) }, begun: { [weak self] in self?.gone = nil }, done: { [weak self] in if was.space { self?.reload += 1 } }) { client, next, previous in
            if was.space { try await client.placeBack(was.key, as: was.before) } else { try await client.save(next, replacing: previous) }
        }
    }

    func forget(_ was: Gone) { if gone == was { gone = nil } }

    /// Shown at once; put back if the Host doesn't take it. While the window is just reading or saving, the change waits for that rather than being lost.
    private func arrange(_ change: @escaping (WorkspaceClient.Order) -> WorkspaceClient.Order?, begun: @escaping () -> Void = {}, done: @escaping () -> Void = {},
                         save: @escaping (WorkspaceClient, WorkspaceClient.Order, WorkspaceClient.Order) async throws -> Void) {
        guard saving || loading else { arrangeNow(change, begun, done, save); return }
        Task { [weak self] in
            for _ in 0..<200 {
                guard let self, saving || loading else { break }
                try? await Task.sleep(for: .milliseconds(25))
            }
            self?.arrangeNow(change, begun, done, save)
        }
    }

    private func arrangeNow(_ change: (WorkspaceClient.Order) -> WorkspaceClient.Order?, _ begun: () -> Void, _ done: @escaping () -> Void,
                            _ save: @escaping (WorkspaceClient, WorkspaceClient.Order, WorkspaceClient.Order) async throws -> Void) {
        guard let client, let previous = index?.order, current, !saving, !loading, let next = change(previous), previous != next else { return }
        if let orderProblem, notice == orderProblem { notice = nil }
        orderProblem = nil
        index?.order = next
        saving = true
        begun()
        Task {
            defer { saving = false }
            do {
                try await save(client, next, previous)
                if current { done() }
            } catch {
                guard current else { return }
                index?.order = previous
                orderProblem = WorkspaceStrings.failure(error)
                notice = WorkspaceStrings.failure(error)
                reload += 1
            }
        }
    }

    /// What this window has itself opens in it, also from where the older pages led out of it.
    func openFull(_ path: String) {
        #if os(macOS)
        if AppModel.nativeOnly, AppModel.shared.mainWorkspace === self { visit(path); return }
        #endif
        if openSettings(path) { return }
        openPage(path)
    }

    private func openPage(_ path: String) {
        guard current, let url = URL(string: host.home.absoluteString + "#/" + path), host.owns(url) else {
            notice = "Couldn’t open this page"
            return
        }
        let app = AppModel.shared
        #if os(macOS)
        if app.mainWorkspace === self {
            if AppModel.nativeOnly { inside.show(path) } else { app.showFullWorkspace(at: url) }
            return
        }
        #endif
        app.navigation = NavigationRequest(hostID: host.id, url: url)
        #if os(macOS)
        app.showMainWindow?()
        #else
        if app.previewPresented, path.hasPrefix("spaces/"), NativeKept.portable(host) {
            app.dismissingPreviewForSpace = app.navigation
        }
        app.previewPresented = false
        app.sheet = nil
        #endif
    }
}
