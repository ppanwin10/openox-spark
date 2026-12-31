import Foundation
import Observation
import OSLog

@Observable
@MainActor
final class WorkspaceConversation {
    enum Phase {
        case idle, preparing, listening, muted, submitting, waiting, review, unknown, delivered, read, withdrawn
        case changed, unavailable, stopping, stopped, stopUnknown, limit, ended
    }

    enum Event {
        case began, ended, words(String, final: Bool, confidence: Double), interrupted
    }

    @MainActor protocol Audio: AnyObject {
        var playing: Bool { get }
        func listen(_ receive: @escaping (Event) -> Void) async throws
        func speak(_ text: String)
        func interrupt()
        func stop()
    }

    struct Target {
        let chat: Int
        let model: WorkspaceClient.Model
        let task, viewer: String?
        let activity: Int?
        let input, inputID, answer: String?
        let queued: Bool

        init?(_ shown: WorkspaceClient.Chat) {
            guard shown.summary.visible, shown.summary.id > 0, let route = shown.summary.model, route.pinned,
                  shown.modelChanged != true, shown.pendingPrompt == nil, !shown.busy || shown.queueTarget != nil else { return nil }
            chat = shown.summary.id
            model = route
            task = shown.busy ? shown.queueTarget : nil
            viewer = nil
            activity = task == nil ? shown.summary.lastActivity : nil
            queued = shown.queued?.isEmpty == false
            let latest = shown.blocks.last { $0.kind.type == "userText" }
            input = latest?.kind.text
            inputID = latest?.id
            let last = shown.blocks.last?.kind
            answer = !shown.busy && shown.error == nil && last?.type == "agentContent" && last?.failure != true
                ? last?.items?.last { $0.beside == nil }?.text : nil
        }

        init(watch: WorkspaceScreenClient.WatchTalk, model: WorkspaceClient.Model) {
            chat = watch.chat
            self.model = model
            task = watch.task
            viewer = watch.viewer
            activity = nil
            queued = false
            input = nil
            inputID = nil
            answer = nil
        }

        func matches(_ other: Target) -> Bool {
            chat == other.chat && model == other.model && task == other.task && activity == other.activity &&
                viewer == other.viewer && inputID == other.inputID
        }

        func completes(_ previous: Target) -> Bool {
            previous.task != nil && previous.viewer == nil && task == nil && viewer == nil && !queued &&
                chat == previous.chat && model == previous.model && inputID != nil && inputID == previous.inputID &&
                input == previous.input && answer != nil
        }
    }

    private let client: WorkspaceClient
    private let audio: any Audio
    private let displayed: () -> Target?
    private let received: (WorkspaceClient.TalkTurn) -> Void
    private let fallback: String
    private(set) var target: Target
    private(set) var phase = Phase.idle
    private(set) var words = ""
    private(set) var mutingSoon = false
    private var turn: WorkspaceClient.TalkTurn?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var limit: Task<Void, Never>?
    private var began = false
    private var speaking = false
    private var overlap = false
    private var final = false
    private var confidence = 0.0
    private var changedAt = ContinuousClock.now
    private var lastSpeech = ContinuousClock.now
    private var echo: (text: String, until: ContinuousClock.Instant)?
    private var accepted: String?
    private var pauseAfterDelivery = false

    init(client: WorkspaceClient, target: Target, audio: any Audio, fallback: String,
         displayed: @escaping () -> Target?, received: @escaping (WorkspaceClient.TalkTurn) -> Void) {
        self.client = client
        self.target = target
        self.audio = audio
        self.fallback = fallback
        self.displayed = displayed
        self.received = received
    }

    private var current: Bool { displayed().map { !$0.queued && target.matches($0) } == true }
    var canWithdraw: Bool { phase == .waiting && turn?.state == .waiting }
    var canStop: Bool {
        target.task != nil && target.viewer == nil && (phase == .listening || phase == .waiting) &&
            turn != nil && displayed().map(target.matches) == true
    }

    func start() {
        guard phase == .idle else { return }
        lastSpeech = .now
        limit = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(1800)) } catch { return }
            self?.interrupt(expired: true)
        }
        prepare()
    }

    private func prepare() {
        guard current else { finish(.changed); return }
        phase = .preparing
        work = Task {
            do {
                while !Task.isCancelled {
                    try await listen()
                    if Task.isCancelled || phase != .preparing { return }
                }
            } catch {
                guard !Task.isCancelled else { return }
                finish(error is ComputerAPI.Failure || error is WorkspaceClient.Issue ? .changed : .unavailable)
            }
        }
    }

    private func listen() async throws {
        guard current else { throw WorkspaceClient.Issue.replaced }
        let started = ContinuousClock.now
        let active: WorkspaceClient.TalkTurn
        do {
            active = try await client.startTalk(in: target.chat, model: target.model, task: target.task,
                                                activity: target.activity, viewer: target.viewer, live: true)
        } catch let failure as ComputerAPI.Failure where failure.code == "talk_changed" && failure.status == 409 &&
                target.task != nil && target.viewer == nil && accepted != nil && accepted == target.input {
            try await followReply()
            return
        }
        guard !Task.isCancelled else { discard(active); return }
        turn = active
        guard ContinuousClock.now - started < .seconds(27) else { throw WorkspaceClient.Issue.replaced }
        if !current {
            guard displayed()?.completes(target) == true else { throw WorkspaceClient.Issue.replaced }
            try await release(active)
            try await followReply()
            return
        }
        began = false; speaking = false; overlap = false; final = false; confidence = 0
        words = ""
        try await audio.listen { [weak self] event in self?.hear(event, for: active.id) }
        try Task.checkCancellation()
        guard current else { throw WorkspaceClient.Issue.replaced }
        phase = .listening
        if let accepted, target.task == nil, target.input == accepted, let answer = target.answer {
            self.accepted = nil
            let line = spokenReply(answer)
            echo = (line, .now + .seconds(8))
            audio.speak(line)
        }
        var nextCheck = ContinuousClock.now + .milliseconds(1500)
        while !Task.isCancelled && phase == .listening {
            try await Task.sleep(for: .milliseconds(100))
            try Task.checkCancellation()
            if !current {
                guard !began, words.isEmpty, displayed()?.completes(target) == true else { throw WorkspaceClient.Issue.replaced }
                try await release(active)
                try await followReply()
                return
            }
            let now = ContinuousClock.now
            if audio.playing { echo?.until = now + .seconds(8) }
            mutingSoon = now - lastSpeech >= .seconds(285)
            if now - lastSpeech >= .seconds(300) { mute(); return }
            if now - started >= .seconds(27) {
                if began || !words.isEmpty { finish(.changed) }
                else { try await release(active) }
                return
            }
            let complete = final && began && !speaking
            if !words.isEmpty, now - changedAt >= (complete ? .milliseconds(900) : .milliseconds(2400)) {
                let recent = echo.flatMap { $0.until > now ? $0.text : nil }
                switch WorkspaceClient.LivePhrase.assess(words, final: complete, confidence: confidence, overlap: overlap, echo: recent) {
                case .silence: try await release(active)
                case .review: try await release(active); finish(.review)
                case .clear(let phrase): await submit(phrase, to: active)
                }
                return
            }
            if now >= nextCheck {
                let checked = try await client.checkTalk(active)
                try Task.checkCancellation()
                guard checked.state == .ready else { throw WorkspaceClient.Issue.replaced }
                nextCheck = .now + .milliseconds(1500)
            }
        }
    }

    private func followReply() async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while !Task.isCancelled, let now = displayed(), !now.queued {
            if now.completes(target) {
                target = now
                return
            }
            guard target.task != nil, target.viewer == nil, now.matches(target), ContinuousClock.now < deadline else { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw WorkspaceClient.Issue.replaced
    }

    private func hear(_ event: Event, for id: UUID) {
        guard turn?.id == id, phase == .listening || phase == .preparing else { return }
        if phase == .preparing {
            if case .interrupted = event { finish(.unavailable) }
            return
        }
        guard current else { finish(.changed); return }
        changedAt = .now
        switch event {
        case .began:
            overlap = overlap || speaking
            began = true
            speaking = true
            final = false
            lastSpeech = .now
            if audio.playing { echo?.until = .now + .seconds(8) }
            audio.interrupt()
        case .ended:
            if !speaking { overlap = true }
            speaking = false
        case .words(let text, let complete, let score):
            words = text
            final = complete
            confidence = score
            if text.utf16.count > 4000 { finish(.changed) }
        case .interrupted: finish(.unavailable)
        }
    }

    private func spokenReply(_ answer: String) -> String {
        guard answer.utf16.count <= 250,
              answer.range(of: #"https?:|[`<>@]|secret|token|permission|approval|密钥|授权|权限"#, options: [.regularExpression, .caseInsensitive]) == nil,
              case .clear(let response) = WorkspaceClient.LivePhrase.assess(answer, final: true, confidence: 1, overlap: false, echo: nil)
        else { return fallback }
        return response.text
    }

    private func release(_ active: WorkspaceClient.TalkTurn) async throws {
        phase = .preparing
        turn = nil
        audio.stop()
        let result = try await client.withdrawTalk(active)
        try Task.checkCancellation()
        guard result.state == .cancelled || result.state == .review else { throw WorkspaceClient.Issue.unconfirmed }
    }

    private func submit(_ phrase: WorkspaceClient.LivePhrase, to active: WorkspaceClient.TalkTurn) async {
        guard current, !Task.isCancelled else { finish(.changed); return }
        phase = .submitting
        audio.stop()
        words = phrase.text
        do {
            let result = try await client.sendLiveTalk(phrase, turn: active)
            await reconcile(result)
        } catch let error as ComputerAPI.Failure where (400..<500).contains(error.status) && error.status != 408 {
            guard !Task.isCancelled else { return }
            do {
                try await release(active)
                finish(error.code == "talk_review" && current ? .review : .changed)
            } catch {
                if !Task.isCancelled { finish(.changed) }
            }
        } catch {
            guard !Task.isCancelled else { return }
            await check(active)
        }
    }

    private func check(_ active: WorkspaceClient.TalkTurn) async {
        do { await reconcile(try await client.checkTalk(active)) }
        catch { if !Task.isCancelled { finish(.unknown) } }
    }

    private func reconcile(_ result: WorkspaceClient.TalkTurn, resume: Bool = true) async {
        guard !Task.isCancelled, result.id == turn?.id else { return }
        var latest = result
        do {
            while latest.state == .waiting || latest.state == .sending {
                turn = latest
                phase = .waiting
                try await Task.sleep(for: .milliseconds(500))
                latest = try await client.checkTalk(latest)
                try Task.checkCancellation()
            }
        } catch {
            if !Task.isCancelled { finish(.unknown) }
            return
        }
        if latest.state == .cancelled { finish(.withdrawn); return }
        if latest.state == .review { finish(.changed); return }
        guard latest.state == .sent || latest.state == .read else { finish(.unknown); return }
        turn = nil
        received(latest)
        let confirmed: Phase = latest.state == .read ? .read : .delivered
        guard resume, !pauseAfterDelivery else { finish(confirmed); return }
        accepted = words
        phase = .preparing
        let deadline = ContinuousClock.now + .seconds(6)
        while !Task.isCancelled {
            guard let now = displayed(), now.chat == target.chat, now.model == target.model, now.viewer == target.viewer,
                  target.task == nil || now.task == nil || target.task == now.task else { finish(.changed); return }
            if !now.queued && (target.viewer != nil || now.input == words && now.inputID != target.inputID) {
                target = now
                return
            }
            if ContinuousClock.now >= deadline { finish(confirmed); return }
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
        }
    }

    func mute() {
        if phase == .submitting || phase == .waiting {
            pauseAfterDelivery = true
            return
        }
        guard phase == .listening || phase == .preparing else { return }
        work?.cancel()
        phase = .preparing
        audio.stop()
        words = ""
        mutingSoon = false
        guard let turn else { phase = .muted; return }
        work = Task {
            do {
                try await release(turn)
                phase = .muted
            } catch { if !Task.isCancelled { finish(.changed) } }
        }
    }

    func unmute() {
        guard phase == .muted else { return }
        lastSpeech = .now
        prepare()
    }

    func withdraw() {
        guard canWithdraw, let turn else { return }
        work?.cancel()
        phase = .submitting
        work = Task {
            do { await reconcile(try await client.withdrawTalk(turn), resume: false) }
            catch { if !Task.isCancelled { finish(.unknown) } }
        }
    }

    func checkDelivery() {
        guard phase == .unknown, let turn else { return }
        phase = .submitting
        work = Task {
            do { await reconcile(try await client.checkTalk(turn), resume: false) }
            catch { if !Task.isCancelled { finish(.unknown) } }
        }
    }

    func stopTask() {
        guard canStop, let turn else { return }
        work?.cancel()
        audio.stop()
        phase = .stopping
        work = Task {
            do {
                try await client.stopLiveTalk(turn)
                if !Task.isCancelled { finish(.stopped) }
            } catch { if !Task.isCancelled { finish(.stopUnknown) } }
        }
    }

    private func discard(_ active: WorkspaceClient.TalkTurn) {
        Task { [client] in
            do {
                let result = try await client.withdrawTalk(active)
                guard result.state == .cancelled || result.state == .review else { throw WorkspaceClient.Issue.unconfirmed }
            } catch { Log.workspace.error("Could not close the unused Talk turn.") }
        }
    }

    func end() { finish(.ended) }

    func interrupt(expired: Bool = false) {
        switch phase {
        case .idle, .preparing, .listening, .muted: finish(expired ? .limit : .changed)
        case .submitting, .waiting: finish(.unknown)
        case .stopping: finish(.stopUnknown)
        default: break
        }
    }

    private func finish(_ next: Phase) {
        limit?.cancel()
        work?.cancel()
        audio.stop()
        if (phase == .preparing || phase == .listening), let turn { discard(turn) }
        if next != .unknown { turn = nil }
        phase = next
    }
}
