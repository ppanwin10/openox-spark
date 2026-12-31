import CoreGraphics
import Foundation

nonisolated struct WorkspacePressedMessage: Identifiable, Sendable {
    let id: String
    let target: WorkspaceClient.MessageTarget
    let revision: Int
    let text: String
    let export: String
    var branch, rerun: WorkspaceClient.TurnChoice?
    var requiresLinkPress = false
    var frame = CGRect.zero

    var mine: Bool { target.role == "user" }
}

extension WorkspaceClient {
    nonisolated struct Step: Decodable, Equatable, Identifiable, Sendable {
        enum State: String, CodingKey { case running, failed, succeeded }
        struct FilePaths: Decodable, Equatable, Sendable { let path, from: String? }
        let id, name, purpose: String
        /// Decision 0302: a `quiet` step isn't listed. `label` is what a listed one is called where the agent's own words are in another language than the chat.
        let quiet: Bool
        let label: String?
        var title: String { label ?? (purpose.isEmpty ? name : purpose) }
        let state: State
        let files: FilePaths?
        /// Decision 0296: a task the person asked for, which carries their words. What the agent follows up on by itself has none, so no card.
        let created: CreatedTask?
        /// What it worked on, the code it ran and what came of it: for all details.
        let path, source, result: String?
        fileprivate enum Keys: String, CodingKey { case id, name, purpose, quiet, label, outcome, args }

        init(from decoder: Decoder) throws {
            let row = try decoder.container(keyedBy: Keys.self)
            id = try row.decode(String.self, forKey: .id)
            name = try row.decode(String.self, forKey: .name)
            purpose = try row.decode(String.self, forKey: .purpose)
            quiet = try row.decodeIfPresent(Bool.self, forKey: .quiet) ?? false
            label = try row.decodeIfPresent(String.self, forKey: .label)
            let keys = try row.nestedContainer(keyedBy: State.self, forKey: .outcome).allKeys
            guard keys.count == 1, let ended = keys.first else { throw Issue.incompatible }
            state = ended
            if state == .succeeded && ["ox.fs.write", "ox.fs.edit", "ox.fs.copy", "ox.fs.move", "ox.fs.rm"].contains(name) {
                files = try row.decodeIfPresent(FilePaths.self, forKey: .args)
            } else { files = nil }
            created = state == .succeeded && ["ox.schedule.create", "ox_schedule_create"].contains(name) ? CreatedTask(in: row) : nil
            let args = try? row.nestedContainer(keyedBy: Given.self, forKey: .args)
            path = (try? args?.decode(String.self, forKey: .path)).flatMap { $0.isEmpty ? nil : $0 }
            source = (try? args?.decode(String.self, forKey: .source)).flatMap { $0.isEmpty ? nil : $0 }
            result = try? row.nestedContainer(keyedBy: State.self, forKey: .outcome).nestedContainer(keyedBy: Given.self, forKey: ended).decode(String.self, forKey: .value)
        }
        private enum Given: String, CodingKey { case path, source, value = "_0" }

        struct CreatedTask: Decodable, Equatable, Identifiable, Sendable {
            let id, name, request: String
            private enum Outcome: String, CodingKey { case succeeded, value = "_0" }

            fileprivate init?(in row: KeyedDecodingContainer<Keys>) {
                guard let answer = try? row.nestedContainer(keyedBy: Outcome.self, forKey: .outcome).nestedContainer(keyedBy: Outcome.self, forKey: .succeeded) else { return nil }
                if let text = try? answer.decode(String.self, forKey: .value) {
                    guard let task = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)) else { return nil }
                    self = task
                } else if let task = try? answer.decode(Self.self, forKey: .value) { self = task } else { return nil }
            }
        }
    }

    nonisolated struct Trace: Decodable, Equatable, Sendable {
        /// Decision 0302: what the agent wrote to itself between two steps.
        struct Said: Decodable, Equatable, Sendable { let id, text: String; let source: String? }
        struct Reasoning: Decodable, Equatable, Sendable { let text: String }
        struct Entry: Decodable, Equatable, Sendable {
            var invocation: Step?
            var said: Said?
            var reasoning: Reasoning?
            /// A card that was answered in the request, or a line about unlocking the Mac that was written during it.
            var card: Block?
            var note: Block.Kind.Note?
            /// It matters without opening all details.
            var listed: Bool { card != nil || note != nil || invocation?.quiet == false }
        }
        let entries: [Entry]
    }

    nonisolated struct Request: Identifiable, Sendable {
        let id: String
        var header: Block?
        var record: [Trace.Entry] = []
        var language: WorkspaceStrings.Language?
        var decisions: [Block] = []
        var body: [Block] = []
        var rows: [Row] = []
        /// What stands below the request's message, in its order: a card's permission stays where the card was, and the tasks follow the last words.
        enum Row: Identifiable, Sendable {
            case block(Block), allowed(Standing), tasks([Step.CreatedTask])
            var id: String {
                switch self {
                case .block(let block): block.id
                case .allowed(let line): "allowed:" + line.id
                case .tasks: "tasks"
                }
            }
            /// A part of the assistant's own reply.
            var speaks: Bool { if case .block(let block) = self { block.speaks } else { false } }
        }

        var steps: [Step] { record.compactMap(\.invocation) }
        /// Decision 0302: the steps that matter, and whether there is anything to open.
        var listed: [Step] { steps.filter { !$0.quiet } }
        var recorded: Bool { !listed.isEmpty || !decisions.isEmpty || record.contains { $0.said != nil } }
        /// Its record can be shown once it is done.
        var worked: Bool { !steps.isEmpty }
        func holds(remark source: String?) -> Bool { source != nil && record.contains { $0.said?.source == source } }
        var tasks: [Step.CreatedTask] { steps.compactMap(\.created) }
        /// Decision 0303: what the person allowed on this request's cards from then on. It stays where the card was, whether the steps are shown or not.
        var standing: [Standing] {
            decisions.compactMap { block in
                guard let covers = block.kind.covers, block.kind.answer.flatMap(Chat.Approval.init) == .always else { return nil }
                return Standing(id: block.id, action: covers.action, app: covers.app, place: covers.place)
            }
        }

        var replyText: String {
            body.compactMap { block -> String? in
                guard block.kind.type == "agentContent", block.kind.failure != true, !block.alone,
                      let text = block.kind.items?.first?.text, !text.isEmpty else { return nil }
                return text
            }.joined(separator: "\n\n")
        }
    }

    /// Decision 0303: a permission the person gave on a card: messages to an app (or to a program in it) or commands in a terminal.
    nonisolated struct Standing: Identifiable, Equatable, Sendable {
        let id, action, app: String
        let place: String?
        var commands: Bool { action == "ox.computer.terminal" }

        static func name(_ app: String, in place: String?, _ ui: WorkspaceStrings) -> String { place.map { ui(LocalizedStringResource("standing.place", defaultValue: "\(app) in \($0)")) } ?? app }

        func words(_ ui: WorkspaceStrings, holds: Bool) -> String {
            if commands { return holds ? ui("Commands in a terminal no longer ask") : ui("Taken back. Commands in a terminal ask again") }
            let name = Self.name(app, in: place, ui)
            return holds ? ui("Messages to \(name) no longer ask") : ui("Taken back. Messages to \(name) ask again")
        }
    }

    nonisolated struct Attachment: Codable, Identifiable, Equatable, Sendable {
        static let limit = 10
        let path, name: String
        var id: String { path }

        func belongs(to chat: Int) -> Bool {
            !name.isEmpty && name != "." && name != ".." && !name.contains("/") && !name.contains("\\") &&
                name.rangeOfCharacter(from: .controlCharacters) == nil && path == "conversations/\(chat)/\(name)"
        }
    }

    nonisolated struct MessageRef: Codable, Hashable, Sendable {
        let profileId, source, revision: String
        let conversationId, epoch: Int
    }

    nonisolated struct MessageTarget: Decodable, Equatable, Sendable {
        let ref: MessageRef
        let role: String
        let emoji, agentEmoji: String?
    }

    nonisolated struct MessageActions: Decodable, Sendable {
        let revision: Int
        let targets: [String: MessageTarget]
        let limited: Bool?
    }

    nonisolated struct TurnOffer: Decodable, Sendable {
        struct Input: Decodable, Sendable {
            let entry: Int
            let kind: String

            var title: LocalizedStringResource? {
                switch kind {
                case "files": "Reuse the original files?"
                case "quote": "Reuse the original quote?"
                case "quoteFiles": "Reuse the quote and files?"
                case "skill": "Run the same skill again?"
                case "skillFiles": "Repeat the skill with files?"
                default: nil
                }
            }
        }

        let review: SideReview
        let entries: [String: Int]
        let inputs: [String: Input]?
    }

    nonisolated struct TurnChoice: Codable, Equatable, Sendable {
        let review: SideReview
        let entry: Int
        let source: String
    }

    nonisolated struct Replacement: Decodable, Sendable {
        let requestId: UUID
        let choice: TurnChoice
        let id: Int
        let main, edited, submitted: Bool

        func checked(_ original: TurnChoice, request: UUID, main: Bool, edited: Bool) throws -> Self {
            guard requestId == request, choice == original, id > 0, id != original.review.id,
                  self.main == main, self.edited == edited else { throw Issue.rerunUnconfirmed }
            return self
        }
    }

    nonisolated struct Quote: Codable, Equatable, Sendable {
        let ref: MessageRef
        let excerpt: String
        let truncated: Bool
        /// Decision 0302: the message as one line of plain words; an older Host doesn't say.
        var line: String?
        var shown: String { line ?? excerpt }
    }

    nonisolated static let reactions = ["👍", "❤️", "😂", "🎉", "😮", "🙏"]

    nonisolated struct TalkTurn: Decodable, Sendable {
        enum State: String, Decodable, Sendable { case ready, waiting, sending, read, sent, review, cancelled, unknown }
        enum Target: String, Decodable, Sendable { case chat, task }
        let id: UUID
        let chat: Int
        let state: State
        let target: Target
        let checkedFor: String?
        let watched: Bool?
        let live: Bool?
        let engine: String
        var path: String { "talk/" + id.uuidString.lowercased() }

        func verify(_ result: TalkTurn) throws -> TalkTurn {
            guard result.id == id, result.chat == chat, result.target == target, result.engine == engine,
                  result.checkedFor == checkedFor, result.watched == watched, result.live == live else { throw Issue.unconfirmed }
            if live == true {
                guard result.state != .sent || target == .chat,
                      result.state != .read && result.state != .waiting || target == .task else { throw Issue.unconfirmed }
            }
            return result
        }
    }

    nonisolated struct LivePhrase: Encodable, Sendable {
        enum Assessment: Sendable { case silence, review, clear(LivePhrase) }
        private let version = 2
        private let quality = "clear"
        private let final = true
        let text: String

        private init(_ text: String) { self.text = text }

        static func assess(_ text: String, final: Bool, confidence: Double, overlap: Bool, echo: String?) -> Assessment {
            let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !words.isEmpty else { return .silence }
            guard final, !overlap, (0.9...1).contains(confidence), words.utf16.count <= 4000 else { return .review }
            let phrase = words.precomposedStringWithCompatibilityMapping.lowercased()
            guard !phrase.hasPrefix("/"), phrase.rangeOfCharacter(from: .controlCharacters) == nil,
                  phrase.range(of: #"^(?:yes|no|ok(?:ay)?|sure|go ahead|do it|continue|confirm|accept|deny|allow|approve|agree|unlock|hand back)\b|^(?:是|好|行|确认|继续|允许|批准|同意|拒绝|解锁|交还|接管)"#, options: .regularExpression) == nil,
                  phrase.range(of: #"password|passcode|passkey|verification code|security code|card number|\botp\b|\bcvv\b|密码|验证码|安全码|银行卡|通行密钥|\d{4}"#, options: .regularExpression) == nil
            else { return .review }
            let key = phrase.filter { !$0.isWhitespace && !$0.isPunctuation }
            guard !key.isEmpty else { return .review }
            if let echo {
                let recent = echo.precomposedStringWithCompatibilityMapping.lowercased().filter { !$0.isWhitespace && !$0.isPunctuation }
                if recent == key { return .silence }
                if !recent.isEmpty && (recent.contains(key) || key.contains(recent)) { return .review }
            }
            return .clear(LivePhrase(words))
        }
    }

    nonisolated func watchedChat(_ target: WorkspaceScreenClient.WatchTalk) async throws -> Chat {
        let value = try await chat(target.chat)
        let title = value.summary.mainChat == true ? String(localized: "Main chat") : value.summary.title
        guard value.busy, !value.needsAttention, value.queueTarget == target.task, title == target.title,
              value.summary.model?.pinned == true else { throw Issue.replaced }
        return value
    }

    nonisolated func startTalk(in chat: Int, model: Model, task: String?, activity: Int?, viewer: String? = nil, live: Bool = false) async throws -> TalkTurn {
        struct Start: Encodable {
            let version, chat: Int
            let expectedModel: Model
            let task: String?
            let activity: Int?
            enum Field: CodingKey { case version, chat, expectedModel, task, activity }

            func encode(to encoder: Encoder) throws {
                var body = encoder.container(keyedBy: Field.self)
                try body.encode(version, forKey: .version)
                try body.encode(chat, forKey: .chat)
                try body.encode(expectedModel, forKey: .expectedModel)
                if let task { try body.encode(task, forKey: .task) }
                else { try body.encode(activity, forKey: .activity) }
            }
        }
        guard model.pinned, task.map({ UUID(uuidString: $0) != nil }) ?? true else { throw Issue.route }
        if let viewer {
            guard UUID(uuidString: viewer) != nil, task != nil, activity == nil else { throw Issue.route }
        }
        if live {
            guard chat > 0, task == nil || activity == nil else { throw Issue.route }
            try await verifyLiveTalk()
        }
        let version = live ? (viewer == nil ? 5 : 6) : (viewer == nil ? 3 : 4)
        let start = Start(version: version, chat: chat, expectedModel: model, task: task, activity: activity)
        let turn: TalkTurn = try await write("POST", "talk", start, viewer: viewer)
        guard turn.state == .ready, turn.engine == "auto", turn.chat == chat, turn.checkedFor == task,
              (turn.live == true) == live, (turn.watched == true) == (viewer != nil),
              turn.target == (task == nil ? .chat : .task) else { throw Issue.replaced }
        return turn
    }

    nonisolated func checkTalk(_ turn: TalkTurn) async throws -> TalkTurn {
        try turn.verify(await get(turn.path))
    }

    nonisolated func withdrawTalk(_ turn: TalkTurn) async throws -> TalkTurn {
        try turn.verify(await write("DELETE", turn.path, [String: String]()))
    }

    nonisolated func sendTalk(_ text: String, turn: TalkTurn) async throws -> TalkTurn {
        struct Phrase: Encodable { let version = 1; let text: String }
        guard turn.live != true, turn.state == .ready, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              text.utf16.count <= 4_000 else { throw Issue.incompatible }
        return try turn.verify(await write("POST", turn.path, Phrase(text: text)))
    }

    nonisolated func sendLiveTalk(_ phrase: LivePhrase, turn: TalkTurn) async throws -> TalkTurn {
        guard turn.live == true, turn.state == .ready, turn.engine == "auto" else { throw Issue.incompatible }
        return try turn.verify(await write("POST", turn.path, phrase))
    }

    nonisolated func stopLiveTalk(_ turn: TalkTurn) async throws {
        struct Result: Decodable { let stopped: Bool }
        guard turn.live == true, turn.target == .task, turn.watched != true, turn.checkedFor != nil,
              [.ready, .waiting, .sending].contains(turn.state) else { throw Issue.incompatible }
        let result: Result = try await write("POST", turn.path + "/stop", ["version": 1])
        guard result.stopped else { throw Issue.unconfirmed }
    }

    nonisolated func enqueue(_ text: String, files: [Attachment], target: String, in id: Int,
                             model: Model, request: UUID, steer: Bool) async throws {
        struct Input: Encodable {
            let id, target, text: String
            let expectedModel: Model
            let attachments: [String]
            let steer: Bool
        }
        struct Receipt: Decodable { let accepted, steer: Bool; let id, target: String }
        guard model.pinned, UUID(uuidString: target) != nil else { throw Issue.route }
        guard files.count <= Attachment.limit, files.allSatisfy({ $0.belongs(to: id) }) else { throw Issue.attachment }
        let message = Input(id: request.uuidString.lowercased(), target: target, text: text,
                            expectedModel: model, attachments: files.map(\.path), steer: steer)
        let receipt: Receipt = try await write("POST", "conversations/\(id)/queued", message)
        guard receipt.accepted, receipt.id == message.id, receipt.target == target, receipt.steer == steer else { throw Issue.unconfirmed }
    }

    /// Decision 0098: while a card waits in the chat, a message waits behind it.
    nonisolated func wait(_ text: String, files: [Attachment], in id: Int, request: UUID, steer: Bool) async throws {
        struct Input: Encodable { let text: String; let attachments: [String]; let queue: String; let steer: Bool? }
        struct Receipt: Decodable { let accepted: Bool }
        guard files.count <= Attachment.limit, files.allSatisfy({ $0.belongs(to: id) }) else { throw Issue.attachment }
        let message = Input(text: text, attachments: files.map(\.path), queue: request.uuidString.lowercased(), steer: steer ? true : nil)
        let receipt: Receipt = try await write("POST", "conversations/\(id)/messages", message)
        guard receipt.accepted else { throw Issue.unconfirmed }
    }

    nonisolated func takeBack(_ item: Chat.Queued, in id: Int) async throws {
        struct Receipt: Decodable { let text: String; let files: [String] }
        guard UUID(uuidString: item.id) != nil else { throw Issue.replaced }
        let receipt: Receipt = try await write("DELETE", "conversations/\(id)/queued/\(item.id)", [String: String]())
        guard receipt.text == item.text, receipt.files == item.files else { throw Issue.unconfirmed }
    }

    nonisolated func validate(_ ref: MessageRef, in chat: Int) throws {
        guard ref.profileId == connection, ref.epoch == epoch, ref.conversationId == chat else { throw Issue.replaced }
    }

    private nonisolated func messageSourcePath(_ ref: MessageRef, in chat: Int) throws -> String {
        try validate(ref, in: chat)
        let query = "source=\(ComputerAPI.segment(ref.source))&revision=\(ComputerAPI.segment(ref.revision))" +
            "&profileId=\(ComputerAPI.segment(connection))&epoch=\(epoch)"
        return "conversations/\(chat)/message-source?" + query
    }

    nonisolated func source(_ ref: MessageRef) async throws -> Quote {
        let result: Quote = try await get(messageSourcePath(ref, in: ref.conversationId))
        guard result.ref == ref else { throw Issue.replaced }
        return result
    }

    nonisolated func quotedSource(_ quote: Quote, in chat: Int) async throws -> SourceWindow {
        struct Original: Decodable {
            let ref: MessageRef
            let role, excerpt: String
            let truncated: Bool
            let view: Chat
        }
        let result: Original = try await get(messageSourcePath(quote.ref, in: chat) + "&window=1")
        let view = result.view
        guard result.ref == quote.ref, result.excerpt == quote.excerpt, result.truncated == quote.truncated,
              view.summary.visible, view.summary.id == chat, let block = view.searchBlock(quote.ref.source),
              let target = view.target(for: block), target.ref == quote.ref, target.role == result.role,
              let text = block.kind.skill?.argument ?? block.message, !text.isEmpty,
              String(text.unicodeScalars.prefix(160)) == quote.excerpt, (text.unicodeScalars.count > 4000) == quote.truncated else {
            throw Issue.incompatible
        }
        return SourceWindow(origin: .reply(quote), source: quote.ref.source, block: block, window: view)
    }

    nonisolated func branch(_ choice: TurnChoice, in chat: Chat) async throws -> Int {
        struct Receipt: Decodable {
            let requestId: UUID
            let branch: TurnChoice
            let id: Int
        }
        try checkScope(choice.review.scope)
        guard nativeSideChats, let target = chat.messageActions?.targets[choice.source],
              chat.branch(for: target) == choice else { throw Issue.incompatible }
        try validate(target.ref, in: chat.summary.id)
        let request = UUID()
        let path = "conversations/\(chat.summary.id)/branches"
        func verify(_ result: Receipt) throws -> Int {
            guard result.requestId == request, result.branch == choice, result.id >= 0, result.id != chat.summary.id else {
                throw Issue.branchUnconfirmed
            }
            return result.id
        }
        do { return try verify(try await write("POST", path, choice, request: request)) }
        catch {
            guard (error as? ComputerAPI.Failure)?.deliveryUncertain == true || error is DecodingError ||
                    error as? Issue == .branchUnconfirmed else { throw error }
        }
        try Task.checkCancellation()
        do { return try verify(try await get(path + "/" + request.uuidString.lowercased())) }
        catch let failure as ComputerAPI.Failure where failure.status == 401 || failure.status == 403 { throw failure }
        catch { throw Issue.branchUnconfirmed }
    }

    nonisolated func rerun(_ choice: TurnChoice, in chat: Chat, text: String?, request: UUID) async throws -> Replacement {
        struct Input: Encodable { let choice: TurnChoice; let text: String? }
        try checkScope(choice.review.scope)
        guard nativeSideChats, let target = chat.messageActions?.targets[choice.source],
              target.role == (text == nil ? "assistant" : "user"), chat.rerun(for: target) == choice else { throw Issue.incompatible }
        try validate(target.ref, in: chat.summary.id)
        if let text {
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf16.count <= 100_000 else { throw Issue.incompatible }
        }
        let main = chat.summary.mainChat == true
        do {
            let result: Replacement = try await write("POST", "conversations/\(chat.summary.id)/reruns",
                                                      Input(choice: choice, text: text), request: request)
            return try result.checked(choice, request: request, main: main, edited: text != nil)
        } catch {
            guard (error as? ComputerAPI.Failure)?.deliveryUncertain == true || error is DecodingError ||
                    error as? Issue == .rerunUnconfirmed else { throw error }
        }
        return try await replacement(choice, request: request, main: main, edited: text != nil)
    }

    nonisolated func replacement(_ choice: TurnChoice, request: UUID, main: Bool, edited: Bool) async throws -> Replacement {
        try checkScope(choice.review.scope)
        do {
            let result: Replacement = try await get("conversations/\(choice.review.id)/reruns/\(request.uuidString.lowercased())")
            return try result.checked(choice, request: request, main: main, edited: edited)
        } catch let error as ComputerAPI.Failure where error.status == 401 || error.status == 403 { throw error }
        catch { throw Issue.rerunUnconfirmed }
    }

    nonisolated func react(_ emoji: String, to target: MessageTarget, in chat: Chat) async throws {
        struct Change: Encodable {
            let ref: MessageRef
            let expectedRevision: Int
            let requestId: String
            let emoji: String?
            enum CodingKeys: CodingKey { case ref, expectedRevision, requestId, emoji }
            func encode(to encoder: Encoder) throws {
                var data = encoder.container(keyedBy: CodingKeys.self)
                try data.encode(ref, forKey: .ref)
                try data.encode(expectedRevision, forKey: .expectedRevision)
                try data.encode(requestId, forKey: .requestId)
                try data.encode(emoji, forKey: .emoji)
            }
        }
        struct Receipt: Decodable {
            let requestId: String
            let inputApplied, replayed, current: Bool
            let emoji: String?
        }
        try validate(target.ref, in: chat.summary.id)
        guard Self.reactions.contains(emoji), let actions = chat.messageActions,
              actions.targets[target.ref.source] == target else { throw Issue.incompatible }
        let change = Change(ref: target.ref, expectedRevision: actions.revision, requestId: UUID().uuidString.lowercased(),
                            emoji: target.emoji == emoji ? nil : emoji)
        let path = "conversations/\(chat.summary.id)/reactions"
        let receipt: Receipt
        do { receipt = try await write("POST", path, change) }
        catch let error as ComputerAPI.Failure where error.unreachable || error.status == 408 {
            try Task.checkCancellation()
            do { receipt = try await get(path + "/" + change.requestId) }
            catch let lookup as ComputerAPI.Failure where lookup.unreachable || lookup.status == 404 { throw Issue.reaction }
            guard receipt.replayed else { throw Issue.reaction }
        }
        guard receipt.requestId == change.requestId, receipt.replayed != receipt.inputApplied,
              receipt.current, receipt.emoji == change.emoji else { throw Issue.reaction }
    }
}

private extension WorkspaceClient.Step {
    /// Decision 0302: what the agent notes down for itself is part of its thinking.
    nonisolated var ownNotes: Bool {
        let parts = name.split { $0 == "_" || $0 == "." }
        return parts.count > 2 && parts[0] == "ox" && ["todo", "goal", "schedule", "followUp", "watch", "memory", "discovery", "idea", "identity"].contains(parts[1])
    }

    nonisolated func statusLabel(signals: Bool, ui: WorkspaceStrings) -> String {
        let operation = name.replacingOccurrences(of: "_", with: ".")
        let tool = operation.hasPrefix("ox.") ? String(operation.dropFirst(3)) : operation
        if signals && tool.hasPrefix("code.") { return ui("Running a command") }
        if tool.hasPrefix("web.browser") || tool.hasPrefix("browser.") { return ui("Using the browser") }
        if tool.hasPrefix("computer.") { return ui("Using the Mac") }
        if tool.contains("search") { return ui("Searching the web") }
        if tool.contains("fetch") || tool.contains("read") || tool.contains("evidence.page") { return ui("Reading pages") }
        if tool.contains("answer") || tool.contains("voice") || tool.contains("reply") { return ui("Writing a reply") }
        if ["todo", "goal", "schedule", "plan", "reminder"].contains(where: { tool.contains($0) }) { return ui("Setting it up") }
        if ["memory", "review", "identity"].contains(where: { tool.contains($0) }) { return ui("Updating memory") }
        if tool.split(separator: ".").contains(where: { ["file", "files", "write", "edit", "canvas", "pages"].contains($0) }) {
            return ui("Working on files")
        }
        return ui("Thinking")
    }
}

extension WorkspaceClient.Chat {
    nonisolated var conversationFiles: [String] {
        var paths: [String] = []
        var seen = Set<String>()
        func normalized(_ value: String) -> String {
            var parts: [Substring] = []
            for part in value.split(separator: "/") where part != "." {
                if part == ".." { _ = parts.popLast() }
                else { parts.append(part) }
            }
            return parts.joined(separator: "/")
        }
        func add(_ value: String) {
            let path = normalized(value)
            guard WorkspaceClient.Document.validPath(path), path != "MEMORY.md", path != "app", !path.hasPrefix("app/"),
                  !path.split(separator: "/").dropLast().contains("skills"), seen.insert(path).inserted else { return }
            paths.append(path)
        }
        func remove(_ value: String) {
            let path = normalized(value)
            paths.removeAll { entry in
                guard entry == path || entry.hasPrefix(path + "/") else { return false }
                seen.remove(entry)
                return true
            }
        }
        for block in blocks {
            if block.kind.type == "userText" { block.kind.files?.forEach(add) }
            guard block.kind.type == "thinking", let trace = block.kind.trace else { continue }
            for entry in trace.entries {
                guard let step = entry.invocation, let paths = step.files, let path = paths.path, !path.isEmpty else { continue }
                if step.name == "ox.fs.move", let from = paths.from { remove(from) }
                if step.name == "ox.fs.rm" { remove(path) }
                else { add(path) }
            }
        }
        return paths
    }

    nonisolated func presence(in index: WorkspaceClient.Index, ui: WorkspaceStrings = .system) -> (label: String, start: Date?)? {
        guard index.richPages else { return nil }
        // Decision 0302: what goes on in a chat is said in its language.
        let ui = index.clearStatus ? WorkspaceClient.Block.Kind.language(language).map(WorkspaceStrings.init(language:)) ?? ui : ui
        if index.clearStatus, let pendingPrompt, !busy || pendingPrompt.handedOff != true {
            return (ui("Waiting for you"), nil)
        }
        if index.clearStatus, !busy, background?.isEmpty == false { return (ui("Waiting for you"), nil) }
        guard busy else { return nil }
        let start = index.clearStatus && index.runSignals ? runStartedAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } : nil
        for block in blocks.reversed() {
            if block.kind.run != nil || block.kind.type == "userText" && block.kind.steer != true { break }
            guard let entries = block.kind.trace?.entries else { continue }
            if let step = entries.last(where: { $0.invocation?.state == .running })?.invocation {
                return (index.clearStatus && step.ownNotes ? ui("Thinking") : step.statusLabel(signals: index.clearStatus && index.runSignals, ui: ui), start)
            }
        }
        return (ui("Thinking"), start)
    }

    nonisolated var requests: [WorkspaceClient.Request] {
        var result: [WorkspaceClient.Request] = [], parts: [[WorkspaceClient.Block]] = []
        for block in blocks {
            let kind = block.kind, start = kind.type == "userText" && kind.steer != true || kind.run != nil
            if start || result.isEmpty { result.append(.init(id: block.id)); parts.append([]) }
            if start && (kind.type == "userText" || kind.run == "scheduled") { result[result.count - 1].header = block }
            else if kind.type != "run" { parts[parts.count - 1].append(block) }
        }
        for index in result.indices { result[index].take(parts[index], working: busy && index == result.count - 1, asks: allowed != nil) }
        return result
    }

    /// Whether what was allowed on a card is still so. Allowed again after it was taken back, only the newest line can be in force.
    nonisolated func holds(_ line: WorkspaceClient.Standing) -> Bool {
        guard allowed?.contains(line.action) == true else { return false }
        return requests.flatMap(\.standing).last { $0.action == line.action }?.id == line.id
    }

    nonisolated func target(for block: WorkspaceClient.Block) -> WorkspaceClient.MessageTarget? {
        let source = block.fromPerson ? block.kind.source : block.kind.items?.count == 1 ? block.kind.items?.first?.source : nil
        guard let source, let target = messageActions?.targets[source],
              target.ref.source == source, target.ref.conversationId == summary.id,
              target.role == (block.fromPerson ? "user" : "assistant") else { return nil }
        return target
    }

    nonisolated func pressedMessage(for block: WorkspaceClient.Block, replyText: String) -> WorkspacePressedMessage? {
        guard let target = target(for: block), let revision = messageActions?.revision,
              let text = block.kind.skill?.argument ?? block.message, !text.isEmpty else { return nil }
        if !block.fromPerson {
            guard block.kind.type == "agentContent", block.kind.failure != true, block.note == nil, block.learned == nil,
                  block.kind.items?.first?.text == text, block.alone || !replyText.isEmpty else { return nil }
        }
        return WorkspacePressedMessage(id: block.id, target: target, revision: revision, text: text,
                                       export: block.fromPerson || block.alone ? text : replyText,
                                       branch: branch(for: target), rerun: rerun(for: target))
    }

    nonisolated func branch(for target: WorkspaceClient.MessageTarget) -> WorkspaceClient.TurnChoice? {
        target.role == "assistant" ? choice(for: target, offer: nativeBranches) : nil
    }

    nonisolated func rerun(for target: WorkspaceClient.MessageTarget) -> WorkspaceClient.TurnChoice? {
        let input = nativeReruns?.inputs?[target.ref.source]
        if let input {
            guard input.title != nil, nativeReruns?.entries[target.ref.source] == nil,
                  target.role == "assistant" || (input.kind != "skill" && input.kind != "skillFiles") else { return nil }
        }
        return choice(for: target, offer: nativeReruns, retained: input)
    }

    private nonisolated func choice(for target: WorkspaceClient.MessageTarget, offer: WorkspaceClient.TurnOffer?,
                                    retained: WorkspaceClient.TurnOffer.Input? = nil) -> WorkspaceClient.TurnChoice? {
        let ref = target.ref
        guard !busy, !summary.busy, !needsAttention, summary.visible, summary.model?.pinned == true,
              messageActions?.targets[ref.source] == target,
              let offer, offer.review.id == summary.id, ref.conversationId == summary.id,
              offer.review.scope.connection == ref.profileId, offer.review.scope.epoch == ref.epoch,
              offer.review.revision.utf8.count == 64, let entry = retained?.entry ?? offer.entries[ref.source], entry >= 0 else { return nil }
        return WorkspaceClient.TurnChoice(review: offer.review, entry: entry, source: ref.source)
    }

    nonisolated var decision: WorkspaceClient.Block? { Self.decision(pendingPrompt, in: blocks) }

    /// The card with this question: the chat's own, or one of the work beside it.
    nonisolated func decision(about prompt: Prompt) -> WorkspaceClient.Block? {
        pendingPrompt == prompt ? decision : background?.first { $0.prompt == prompt }?.decision
    }

    nonisolated fileprivate static func decision(_ prompt: Prompt?, in blocks: [WorkspaceClient.Block]) -> WorkspaceClient.Block? {
        guard let pending = prompt, !pending.id.isEmpty, !pending.requiresApp,
              pending.secure != true, pending.handedOff != true,
              let block = blocks.last(where: { $0.kind.promptId == pending.id }) else { return nil }
        let kind = block.kind
        guard kind.type == "confirm", kind.secure != true, kind.answer == nil, kind.resolution == nil,
              let body = kind.prompt, (kind.title.map { $0 + "\n\n" } ?? "") + body == pending.prompt,
              kind.options == pending.options, Set(pending.options).count == pending.options.count else { return nil }
        switch kind.promptKind {
        case "choice" where pending.allowsCustomAnswer && kind.persistentScope == nil:
            return block
        case "approval" where !pending.allowsCustomAnswer && !pending.options.isEmpty:
            guard kind.persistentScope == nil || kind.persistentScope == "site",
                  pending.options.allSatisfy({ Approval(rawValue: $0) != nil }) else { return nil }
            return block
        default: return nil
        }
    }

    nonisolated enum Approval: String {
        case approve = "Approve", deny = "Deny", once = "Approve once", task = "Approve for this task"
        case chat = "Approve for this chat", always = "Always approve", myself = "I'll do it myself"
        case takeOver = "I'll do it", cancel = "Cancel", attempt = "Let OpenOx try"

        /// `plain`: on a card with at most one answer that allows more than this once (decision 0303). `more`: it has that one.
        func label(site: Bool, plain: Bool = false, more: Bool = false, ui: WorkspaceStrings) -> String {
            switch self {
            case .approve where plain && !more: ui("Allow")
            case .approve where plain, .once where plain: ui("Allow once")
            case .always where plain: ui("Always allow this kind")
            case .deny where plain: ui("Don’t allow")
            case .approve: ui("Approve")
            case .deny: ui("Deny")
            case .once: ui("Approve once")
            case .task: ui("Approve for this task")
            case .chat: ui("Approve for this chat")
            case .always: site ? ui("Always allow for this site") : ui("Always approve")
            case .myself, .takeOver: ui("I’ll do it myself")
            case .cancel: ui("Cancel")
            case .attempt: ui["letOpenOxTry"]
            }
        }
    }
}

private extension WorkspaceClient.Block {
    /// Something the request itself did, and not a line of the Host after it.
    nonisolated var own: Bool {
        kind.trace != nil || ["confirm", "toolStopped"].contains(kind.type) || kind.type == "agentContent" && kind.items?.contains {
            $0.followThrough == nil && $0.beside == nil && $0.skillNote == nil && $0.skills == nil && $0.phoneCard == nil && $0.combineCard == nil && $0.reviewCard == nil
        } == true
    }
    nonisolated var spoken: Bool {
        kind.type == "agentContent" && kind.items?.contains { $0.text != nil && $0.beside == nil || $0.progress != nil || $0.skills != nil } == true
    }
}

private extension WorkspaceClient.Request {
    /// Decision 0074: its steps, what was answered in it, and its other content in order, with the tasks it made after its last words.
    nonisolated mutating func take(_ blocks: [WorkspaceClient.Block], working: Bool, asks: Bool) {
        let done = blocks.lastIndex(where: \.own) ?? -1
        var shown: [Row] = []
        for (index, block) in blocks.enumerated() {
            let kind = block.kind
            if let trace = kind.trace {
                record += trace.entries
                language = language ?? kind.spoken
            } else if kind.type == "confirm", kind.promptId == nil, ["approval", "page", "form"].contains(kind.promptKind) {
                record.append(.init(card: block))
                decisions.append(block)
                if asks, let line = standing.last, line.id == block.id { shown.append(.allowed(line)) }
            } else if kind.failure == true, blocks[(index + 1)...].first(where: { $0.kind.type == "agentContent" })?.kind.failure == true {
                // Automatic retries each leave a failure; the last one tells.
                continue
            } else if kind.failure != true, let items = kind.items, working || index < done, items.contains(where: { $0.followThrough?.step == true }) {
                // A line about unlocking the Mac that was written while a request worked belongs to its steps.
                record += items.compactMap { item in item.followThrough.flatMap { $0.step ? .init(note: $0) : nil } }
                var rest = kind
                rest.items = items.filter { $0.followThrough?.step != true }
                if rest.items?.isEmpty == false { shown.append(.block(.init(id: block.id, kind: rest))) }
            } else { shown.append(.block(block)) }
        }
        let said = shown.lastIndex { if case .block(let block) = $0 { block.spoken } else { false } } ?? -1
        if !tasks.isEmpty { shown.insert(.tasks(tasks), at: said + 1) }
        rows = shown.flatMap { row -> [Row] in if case .block(let block) = row { block.visibleParts.map(Row.block) } else { [row] } }
        body = rows.compactMap { if case .block(let block) = $0 { block } else { nil } }
    }
}

extension WorkspaceClient.Chat {
    /// The reply is being written, so nothing else has to say that the agent works.
    nonisolated var writing: Bool {
        guard let last = blocks.last, last.kind.type == "agentContent", let items = last.kind.items, items.last?.text != nil else { return false }
        return !items.allSatisfy { $0.beside != nil || $0.followThrough?.kind == "finished" || $0.followThrough?.kind == "initiative" }
    }

    nonisolated var lastTurnFailed: Bool {
        blocks[(blocks.lastIndex { $0.kind.type == "userText" && $0.kind.steer != true } ?? 0)...].contains { $0.failure != nil }
    }
}

extension WorkspaceClient.Block {
    /// The words of a reply that ended without one.
    nonisolated var failure: (message: String, issue: String?)? {
        guard kind.type == "agentContent", kind.failure == true, let item = kind.items?.first, kind.items?.count == 1, item.source == nil, let text = item.text else { return nil }
        return (text, kind.modelIssue)
    }
}

extension WorkspaceClient.Index {
    /// Decision 0304: a chat shows the steps of a request only if the person wants them there.
    nonisolated func lists(_ request: WorkspaceClient.Request) -> Bool { showActivity != false && request.recorded }
}

extension WorkspaceClient.Block.Kind.Learned {
    /// What the agent learned by itself reads like the other skills of a chat, with Undo beside it.
    nonisolated func words(_ ui: WorkspaceStrings, quiet: Bool) -> String {
        guard quiet, !undone else { return title }
        return WorkspaceClient.Block.Kind.Skills(changes: [.init(change: change == "updated" ? "updated" : "created", names: [name])], language: nil).lines(ui)[0]
    }
}

extension WorkspaceClient.Block.Kind.Skills {
    nonisolated func lines(_ interface: WorkspaceStrings) -> [String] {
        let ui = WorkspaceClient.Block.Kind.language(language).map(WorkspaceStrings.init(language:)) ?? interface
        return changes.map { told in
            let names = told.names.joined(separator: ui.code.hasPrefix("zh") ? "、" : ", "), several = told.names.count > 1
            switch told.change {
            case "created": return several ? ui("Created skills: \(names)") : ui("Created skill: \(names)")
            case "updated": return several ? ui("Updated skills: \(names)") : ui("Updated skill: \(names)")
            default: return several ? ui("Used skills: \(names)") : ui("Used skill: \(names)")
            }
        }
    }
}

extension WorkspaceClient {
    /// Decision 0303: everything that no longer asks because the person said so on a card. Nil where the Host doesn't know it.
    nonisolated struct StandingPermission: Decodable, Identifiable, Equatable, Sendable {
        let action: String
        let app, place: String?
        var id: String { action }

        func what(_ ui: WorkspaceStrings) -> String {
            action == "ox.computer.terminal" ? ui("Commands in a terminal") : ui("Messages to \(Standing.name(app ?? action, in: place, ui))")
        }
    }

    nonisolated func standingPermissions() async throws -> [StandingPermission]? {
        struct Reply: Decodable { let allowed: [StandingPermission] }
        do { return try await (get("approvals/allowed") as Reply).allowed }
        catch let failure as ComputerAPI.Failure where failure.status == 404 { return nil }
    }

    /// It asks again, in every chat.
    nonisolated func takeBack(_ action: String) async throws {
        struct Reply: Decodable { let ended: Int }
        let _: Reply = try await write("DELETE", "approvals/allowed?action=\(ComputerAPI.segment(action))", [String: String]())
    }
}

extension WorkspaceClient.Chat.Beside {
    nonisolated var decision: WorkspaceClient.Block? { WorkspaceClient.Chat.decision(prompt, in: [block]) }
}
