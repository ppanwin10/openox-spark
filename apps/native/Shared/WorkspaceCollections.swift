import Foundation
import OSLog

extension WorkspaceClient.Block.Kind.Note {
    nonisolated var settingsPath: String? {
        guard let section, ["general", "connections", "models", "profile", "security", "about", "permissions", "services", "repositories",
            "secrets", "data", "voice", "help", "legal", "browser", "skills", "folders", "websearch", "shopping", "voiceinput"].contains(section) else { return nil }
        if section == "services", let domain { return "settings/services?connector=" + ComputerAPI.segment(domain) }
        if section == "models", let provider {
            return "settings/models?provider=" + ComputerAPI.segment(provider) + (connectionId.map { "&connection=" + ComputerAPI.segment($0) } ?? "")
        }
        return "settings/" + section
    }
}

extension WorkspaceClient.Block {
    nonisolated var searchSource: String? { kind.source ?? kind.items?.first?.source }

    nonisolated var generation: String? {
        kind.generationRequest ?? (note?.kind == "generation" ? note?.name : nil)
    }
}

extension WorkspaceClient.Chat {
    nonisolated func searchBlock(_ source: String) -> WorkspaceClient.Block? {
        blocks.lazy.flatMap(\.visibleParts).first { $0.searchSource == source }
    }
}

extension WorkspaceClient {
    nonisolated struct Search: Decodable, Sendable {
        struct Match: Decodable, Sendable {
            let start, end: Int

            func range(in text: String) -> Range<String.Index>? {
                guard start >= 0, end > start, end <= text.utf16.count else { return nil }
                return Range(NSRange(location: start, length: end - start), in: text)
            }
        }

        struct Coverage: Decodable, Sendable {
            struct Problem: Decodable, Sendable {
                let code: String
                let count: Int
            }
            let sources: Int
            let issues: [Problem]
        }

        struct Hit: Decodable, Identifiable, Sendable {
            struct Source: Decodable, Sendable {
                let conversationId: Int?
                let mainChat: Bool?
                let fileId, path: String?
            }
            let id, title, kind, snippet: String
            let request: String?
            let source: Source?
            let match: Match?

            var matchedText: String? { match?.range(in: snippet).map { String(snippet[$0]) } }

            var valid: Bool {
                guard UUID(uuidString: id) != nil, let source, match == nil || matchedText != nil else { return false }
                switch kind {
                case "file":
                    guard let path = source.path, Document.validPath(path) else { return false }
                    return source.fileId?.isEmpty == false && source.conversationId == nil && request == nil
                case "conversation", "message":
                    guard source.conversationId != nil, source.mainChat != nil, source.fileId == nil, source.path == nil else { return false }
                    return request == nil || kind == "message" && (request == "feed" || request == "ideas")
                default: return false
                }
            }
        }
        let available: Bool
        let requestId: UUID
        let epoch: Int
        let query: String
        let items: [Hit]
        let coverage: Coverage
        let nextCursor: String?
        let complete: Bool
    }

    nonisolated struct Target: Decodable, Sendable {
        fileprivate var reference: String?
        let kind: String
        let conversationId: Int?
        let source, fileId, path, text: String?
        let range: Search.Match?
        let view: Chat?
        var matchedText: String? {
            guard let text, let span = range?.range(in: text) else { return nil }
            return String(text[span])
        }

        func messageMatch(for hit: Search.Hit) throws -> SourceWindow {
            guard reference == hit.id, hit.valid, kind == "chat", hit.kind == "message", let source, let view, view.summary.visible,
                  view.summary.id == conversationId, conversationId == hit.source?.conversationId,
                  (view.summary.mainChat == true) == (hit.source?.mainChat == true),
                  let block = view.searchBlock(source), block.generation == hit.request,
                  block.message?.isEmpty == false || hit.request != nil else { throw Issue.incompatible }
            return SourceWindow(origin: .search(hit), source: source, block: block, window: view)
        }
    }

    nonisolated struct SourceWindow: Identifiable, Sendable {
        enum Origin: Sendable { case search(Search.Hit), reply(Quote) }
        enum Location: Equatable { case current(String), historical }
        let origin: Origin
        let source: String
        let block: Block
        let window: Chat
        var id: String {
            switch origin {
            case .search(let hit): hit.id
            case .reply(let quote): quote.ref.source
            }
        }
        var match: String? {
            guard case .search(let hit) = origin, hit.request == nil else { return nil }
            return hit.matchedText
        }
        var isReply: Bool {
            if case .reply = origin { return true }
            return false
        }

        func recheck(using client: WorkspaceClient) async throws {
            let current: SourceWindow
            switch origin {
            case .search(let hit): current = try await client.searchTarget(hit).messageMatch(for: hit)
            case .reply(let quote): current = try await client.quotedSource(quote, in: window.summary.id)
            }
            guard matches(current.block) else { throw Issue.searchSource }
        }

        func matches(_ row: Block) -> Bool {
            row.searchSource == source && row.generation == block.generation && row.message == block.message
        }

        func location(in chat: Chat) -> Location? {
            guard window.summary.id == chat.summary.id, chat.summary.visible,
                  (chat.summary.mainChat == true) == (window.summary.mainChat == true) else { return nil }
            if let original = chat.searchBlock(source) { return matches(original) ? .current(original.id) : nil }
            func entry(_ key: String) -> Int? { Int(key.prefix { $0 != ":" }) }
            guard let selected = entry(source),
                  let first = chat.blocks.lazy.flatMap(\.visibleParts).compactMap(\.searchSource).compactMap(entry).first,
                  selected < first else { return nil }
            return .historical
        }

        func liveRequests(in chat: Chat) -> [Request] {
            guard case .current = location(in: chat) else { return [] }
            var originals: [String: Block.Kind] = [:]
            for row in window.blocks.lazy.flatMap(\.visibleParts) {
                guard let key = row.searchSource else { continue }
                guard originals.updateValue(row.kind, forKey: key) == nil else { return [] }
            }
            func belongs(_ row: Block) -> Bool {
                guard let key = row.searchSource else { return false }
                return originals[key] == row.kind
            }
            return chat.requests.compactMap { live in
                var visible = Request(id: live.id)
                if let header = live.header, belongs(header) { visible.header = header }
                visible.body = live.body.filter(belongs)
                return visible.header == nil && visible.body.isEmpty ? nil : visible
            }
        }

        func presentation(in chat: Chat) throws -> (id: String, requests: [Request])? {
            switch location(in: chat) {
            case .current(let id):
                let rows = liveRequests(in: chat)
                guard rows.contains(where: { $0.header?.id == id || $0.body.contains(where: { $0.id == id }) }) else {
                    throw Issue.searchSource
                }
                return (id, rows)
            case .historical: return nil
            case nil: throw Issue.searchSource
            }
        }
    }

    nonisolated func search(_ query: String, request: UUID, cursor: String? = nil) async throws -> Search {
        let suffix = cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""
        let page: Search = try await get("search?q=\(ComputerAPI.segment(query))&requestId=\(request.uuidString.lowercased())" + suffix)
        guard page.available, page.epoch == epoch, page.requestId == request else { throw Issue.replaced }
        guard page.query == query.trimmingCharacters(in: .whitespacesAndNewlines), page.items.count <= 50,
              page.items.allSatisfy(\.valid), Set(page.items.map(\.id)).count == page.items.count,
              page.coverage.sources >= 0, page.coverage.issues.allSatisfy({ $0.count > 0 }),
              !page.complete || page.nextCursor == nil && page.coverage.issues.isEmpty,
              page.nextCursor.map({ UUID(uuidString: $0) != nil && $0 != cursor }) ?? true else { throw Issue.incompatible }
        return page
    }

    nonisolated func searchTarget(_ hit: Search.Hit) async throws -> Target {
        guard hit.valid, let source = hit.source else { throw Issue.incompatible }
        let target = try await searchTarget(hit.id)
        if hit.kind == "file" {
            guard target.kind == "file", target.fileId == source.fileId, let path = target.path, Document.validPath(path),
                  target.range == nil || target.matchedText != nil else { throw Issue.incompatible }
        } else {
            guard target.kind == "chat", target.conversationId == source.conversationId,
                  hit.kind == "conversation" ? target.source == nil : target.source?.isEmpty == false else { throw Issue.incompatible }
        }
        return target
    }

    nonisolated func searchTarget(_ id: String) async throws -> Target {
        struct Checked: Decodable { let available: Bool; let epoch: Int; let target: Target }
        guard UUID(uuidString: id) != nil else { throw Issue.incompatible }
        let checked: Checked = try await get("search/targets/" + ComputerAPI.segment(id))
        guard checked.available, checked.epoch == epoch else { throw Issue.replaced }
        var target = checked.target
        target.reference = id
        return target
    }

    nonisolated func closeSearch(_ id: UUID) {
        Task {
            do { try await releaseSearch(id) }
            catch { Log.workspace.warning("Unable to close a workspace search; its Host expiry still applies") }
        }
    }

    nonisolated func releaseSearch(_ id: UUID) async throws {
        struct Reply: Decodable { let cancelled: Bool }
        let result: Reply = try await write("DELETE", "search/" + id.uuidString.lowercased(), [String: String]())
        guard result.cancelled else { throw Issue.incompatible }
    }

    nonisolated enum SettingsSection: String, CaseIterable, Identifiable, Sendable {
        case general, browser, services, secrets, permissions, security, data, voice, help, legal
        var id: String { rawValue }
        var path: String { "settings/" + rawValue }
        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .general: ui("General")
            case .browser: ui("Browser")
            case .services: ui("Connectors")
            case .secrets: ui("Secure store")
            case .permissions: ui("Permissions")
            case .security: ui("Devices")
            case .data: ui("Data controls")
            case .voice: ui(.init("Settings voice section", defaultValue: "Voice and avatar"))
            case .help: ui("Help & support")
            case .legal: ui("Legal info")
            }
        }
    }

    nonisolated enum Page: String, CaseIterable, Decodable, Identifiable, Sendable {
        case feed, ideas, goals, library, documents, images, videos, podcasts, system, connectors, skills, computer, activity, todos
        var id: String { rawValue }
        static let libraryPages: [Self] = [.library, .documents, .images, .videos, .podcasts, .system]
        var path: String {
            switch self {
            case .library: "library/spaces"
            case .documents, .images, .videos, .podcasts, .system: "library/" + rawValue
            case .skills: "settings/skills"
            default: rawValue
            }
        }
        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .feed: ui("Feed")
            case .ideas: ui("Ideas")
            case .goals: ui("Goals")
            case .library: ui("Spaces")
            case .documents: ui("Documents")
            case .images: ui("Images")
            case .videos: ui("Videos")
            case .podcasts: ui("Podcasts")
            case .system: ui("System files")
            case .connectors: ui("Connectors")
            case .skills: ui("Skills")
            case .computer: ui("Computer")
            case .activity: ui("Activity")
            case .todos: ui(LocalizedStringResource("todos.title", defaultValue: "Tasks"))
            }
        }
    }

    nonisolated struct Collection: Sendable {
        struct Row: Identifiable, Sendable {
            let id: String
            let title: String
            let body: String
            let path: String?
            var document: String?
            var libraryFile: LibraryFile?
            var space: SavedSpace?
            var spaceIcon: Artwork?
            var spaceModified: Date?
            var goal: Goal?
            var connector: Connector.Listing?
            var enabled: Bool?
            var learned = false
            var missing = false
            var discovery: Discovery?

            func displayBody(_ ui: WorkspaceStrings) -> String {
                if let connector { return connector.status.label(ui) + "\n" + body }
                if goal?.completed == true { return body.isEmpty ? ui("Completed") : ui("Completed") + "\n\n" + body }
                return body
            }

            func recentSpaceDate(at now: Date) -> Date? {
                guard !missing, let spaceModified, now.timeIntervalSince(spaceModified) <= 7 * 86_400 else { return nil }
                return spaceModified
            }
        }
        let rows: [Row]
        var cursor: String?
        var incomplete = false
        var feedPrompt: FeedPrompt?
        var generation: Generation?
    }

    nonisolated struct FeedPrompt: Identifiable, Sendable {
        struct Value: Decodable {
            let text: String?
            let revision: Int
        }
        enum Check { case matches, unchanged, changed }
        let scope: HostRecord.ChatScope
        let text: String
        let revision: Int
        let review: Review?
        let run: Generation.Run?
        var id: Int { revision }

        init(_ value: Value, scope: HostRecord.ChatScope, review: Review? = nil, run: Generation.Run? = nil) throws {
            guard let text = value.text, !text.isEmpty, (1...9_007_199_254_740_991).contains(value.revision) else { throw Issue.incompatible }
            if let review {
                guard review.previous == run?.id.uuidString.lowercased(), review.model?.pinned != false else { throw Issue.incompatible }
                try run?.validate(for: .feed)
            }
            self.scope = scope
            self.text = text
            revision = value.revision
            self.review = review
            self.run = review == nil ? nil : run
        }

        struct Review: Codable, Equatable, Sendable {
            let scope: NativeScope
            let model: Model?
            let previous: String?

            func encode(to encoder: Encoder) throws {
                var data = encoder.container(keyedBy: CodingKeys.self)
                try data.encode(scope, forKey: .scope)
                try data.encode(model, forKey: .model)
                try data.encode(previous, forKey: .previous)
            }
        }

        func hasText(_ candidate: String) -> Bool {
            text.utf8.elementsEqual(candidate.utf8)
        }

        func canSave(_ draft: String) -> Bool {
            !hasText(draft) && draft.utf16.count <= 2_000 && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    nonisolated struct Generation: Sendable {
        let scope: HostRecord.ChatScope
        let run: Run

        struct Run: Decodable, Identifiable, Sendable {
            enum Status: String, Decodable, Sendable {
                case preparing, running, completed, noUpdate, incomplete, failed, cancelled, unknown, unavailable
            }
            let id: UUID
            let kind: Page
            let prompt: String
            let promptRevision: Int
            let status: Status
            let conversationId, publicationCount: Int?
            let publishedAt: String?
            let awaitingDecision: Bool?
            let error, modelIssue: String?
            let modelChanged: Bool?
            var modelFailure: ModelIssue? { status == .failed ? ModelIssue(code: modelIssue) : nil }
            var active: Bool { status == .preparing || status == .running }
            var path: String { kind.path + "/generations/" + id.uuidString.lowercased() }

            func validate(for page: Page) throws {
                guard kind == page, page == .feed || page == .ideas, (1...9_007_199_254_740_991).contains(promptRevision), !prompt.isEmpty,
                      conversationId.map({ (0...9_007_199_254_740_991).contains($0) }) ?? [.preparing, .failed, .unknown, .unavailable].contains(status),
                      awaitingDecision != true || status == .running,
                      status != .completed || publishedAt != nil && (publicationCount ?? 0) > 0,
                      status != .noUpdate || publishedAt != nil && publicationCount == 0 else { throw Issue.unconfirmed }
            }

            func verify(_ original: FeedPrompt, request: UUID) throws {
                try validate(for: .feed)
                guard id == request, promptRevision == original.revision, original.hasText(prompt) else { throw Issue.unconfirmed }
            }
        }

        struct Decision: Identifiable, Sendable {
            let source: Generation
            let chat: Chat
            let id: String
        }
    }

    nonisolated struct Discovery: Identifiable, Sendable {
        enum Reaction: String, Codable, CaseIterable, Sendable {
            case like = "👍", heart = "❤️", laugh = "😂", surprised = "😮", sad = "😢", thanks = "🙏"
        }

        struct Item: Decodable, Equatable, Sendable {
            struct Source: Decodable, Equatable, Sendable {
                let name: String
                let url: URL
            }
            enum Origin: String, Decodable { case modelProvided, chatSuggestion, chatQuote, goalFinding, trackedGoal, publicWatch, connectorUpdate }
            let id, name, body, icon, createdAt: String
            let kind: Page
            let sources: [Source]
            let provenance: Origin
            let originId, action, actionKind, why, category: String?
            let imagePath: String?
            let imageMissing: Bool?
            let images: [String]?
            var pictureRef: String?
            var revision: Int
            var loved, hidden: Bool
            var reaction: Reaction?

            var chat: Int? {
                guard (kind == .ideas && provenance == .chatSuggestion || kind == .feed && provenance == .chatQuote),
                      let originId, let id = Int(originId), (0...9_007_199_254_740_991).contains(id), String(id) == originId else { return nil }
                return id
            }
            var discussion: String { discussion(.system) }
            func discussion(_ ui: WorkspaceStrings) -> String {
                if kind == .ideas { return action ?? body }
                let links = sources.map { "\($0.name): \($0.url.absoluteString)" }.joined(separator: "\n")
                let text = ui("Discuss this update: \(name)\n\n\(body)")
                return links.isEmpty ? text : text + "\n\n" + ui("Sources:\n\(links)")
            }
        }

        let item: Item
        let scope: HostRecord.ChatScope
        let cursor: String?
        let includeHidden: Bool
        let created: Date
        let rich: Bool
        var id: String { item.id }
        var path: String { item.kind.path + "/" + id }
        var canReact: Bool {
            rich && !item.hidden && item.kind == .feed && item.provenance == .modelProvided &&
                (item.actionKind == "do" || item.actionKind == "discuss")
        }
        var moreLikeThis: String? { moreLikeThis(.system) }
        func moreLikeThis(_ ui: WorkspaceStrings) -> String? {
            guard rich, !item.hidden, item.kind == .ideas else { return nil }
            return ui("Give me more ideas like this one: \(item.name)")
        }

        struct Picture: Identifiable, Sendable {
            let id, title, source: String
        }

        var pictures: [Picture] { pictures(.system) }
        func pictures(_ ui: WorkspaceStrings) -> [Picture] {
            guard rich, !item.hidden, item.kind == .feed, item.provenance == .modelProvided,
                  let ref = item.pictureRef, ref.utf8.count == 64, ref.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  (item.images?.count ?? 0) <= 3 else { return [] }
            var result: [Picture] = []
            if let path = item.imagePath, item.imageMissing == false, Document.validPath(path) {
                result.append(Picture(id: "file", title: ui("Saved image"), source: (path as NSString).lastPathComponent))
            }
            for (index, value) in (item.images ?? []).enumerated() {
                guard value.utf16.count <= 2_048, let url = URL(string: value), let origin = HostAddress.origin(of: url),
                      let domain = origin.host() else { continue }
                result.append(Picture(id: String(index), title: ui("Image \(index + 1)"), source: domain))
            }
            return result
        }
    }

    nonisolated enum DiscoveryChange { case love, visibility, reaction(Discovery.Reaction) }

    nonisolated func discovery(_ page: Page, cursor: String? = nil, includeHidden: Bool = false) async throws -> Collection {
        struct Listing: Decodable {
            let available: Bool
            let prompt: FeedPrompt.Value
            let items: [Discovery.Item]
            let nextCursor: String?
            let generationReview: FeedPrompt.Review?
            let generation: Generation.Run?
        }
        guard page == .feed || page == .ideas, let scope = chatScope else { throw Issue.incompatible }
        let query = "?limit=60&includeHidden=\(includeHidden)" + (cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? "")
        let list: Listing = try await get(page.path + query)
        let rich = try await richDiscovery(page)
        guard list.available, list.items.count <= 60,
              Set(list.items.map(\.id)).count == list.items.count else { throw Issue.incompatible }
        let rows = try list.items.map { item in
            guard item.kind == page, UUID(uuidString: item.id) != nil, includeHidden || !item.hidden,
                  (1...9_007_199_254_740_991).contains(item.revision), !item.name.isEmpty, !item.body.isEmpty,
                  item.sources.count <= 5, item.sources.allSatisfy({ HostAddress.origin(of: $0.url) != nil }),
                  item.provenance != .chatQuote && item.provenance != .chatSuggestion || item.chat != nil else { throw Issue.incompatible }
            let created = try Date.ISO8601FormatStyle(includingFractionalSeconds: item.createdAt.contains(".")).parse(item.createdAt)
            let entry = Discovery(item: item, scope: scope, cursor: cursor, includeHidden: includeHidden, created: created, rich: rich)
            return Collection.Row(id: item.id, title: item.name, body: item.body, path: entry.path, discovery: entry)
        }
        if let review = list.generationReview {
            guard page == .feed, rich else { throw Issue.incompatible }
            try checkScope(review.scope)
        }
        let prompt = page == .feed ? try FeedPrompt(list.prompt, scope: scope, review: list.generationReview, run: list.generation) : nil
        let generation = try list.generation.flatMap { run -> Generation? in
            guard rich else { return nil }
            try run.validate(for: page)
            return Generation(scope: scope, run: run)
        }
        return Collection(rows: rows, cursor: list.nextCursor, feedPrompt: prompt, generation: generation)
    }

    nonisolated func feedPrompt() async throws -> FeedPrompt {
        struct Listing: Decodable { let available: Bool; let prompt: FeedPrompt.Value }
        let list: Listing = try await get("feed?limit=1&includeHidden=false")
        try await verifyAccessScope(permissions: false)
        guard list.available, let scope = chatScope else { throw Issue.incompatible }
        return try FeedPrompt(list.prompt, scope: scope)
    }

    nonisolated func saveFeedPrompt(_ original: FeedPrompt, text: String) async throws -> FeedPrompt {
        struct Change: Encodable { let expectedRevision: Int; let text: String }
        guard original.scope == chatScope else { throw Issue.replaced }
        guard original.canSave(text) else { throw Issue.incompatible }
        try await verifyAccessScope(permissions: false)
        let result: FeedPrompt.Value = try await write("PATCH", "feed/prompt", Change(expectedRevision: original.revision, text: text))
        guard result.revision == original.revision + 1, result.text?.utf8.elementsEqual(text.utf8) == true else { throw Issue.unconfirmed }
        return try FeedPrompt(result, scope: original.scope)
    }

    nonisolated func checkFeedPrompt(_ original: FeedPrompt, text: String) async throws -> FeedPrompt.Check {
        guard original.scope == chatScope else { throw Issue.replaced }
        guard original.canSave(text) else { throw Issue.incompatible }
        let latest = try await feedPrompt()
        if latest.revision == original.revision && latest.hasText(original.text) { return .unchanged }
        return latest.revision == original.revision + 1 && latest.hasText(text) ? .matches : .changed
    }

    private nonisolated func feedReview(_ original: FeedPrompt) throws -> FeedPrompt.Review {
        guard original.scope == chatScope else { throw Issue.replaced }
        guard let review = original.review else { throw Issue.incompatible }
        try checkScope(review.scope)
        return review
    }

    nonisolated func generateFeed(_ original: FeedPrompt, request: UUID) async throws -> Generation.Run {
        struct Generate: Encodable { let expectedRevision: Int; let review: FeedPrompt.Review; let replaceUnknown: Bool }
        struct Receipt: Decodable { let generation: Generation.Run; let replayed: Bool }
        let review = try feedReview(original)
        guard review.model?.pinned == true, original.run?.active != true, original.run?.status != .unavailable else { throw Issue.incompatible }
        let draft = Generate(expectedRevision: original.revision, review: review, replaceUnknown: original.run?.status == .unknown)
        let result: Receipt = try await write("POST", "feed/generate", draft, request: request)
        try result.generation.verify(original, request: request)
        return result.generation
    }

    nonisolated func checkFeed(_ original: FeedPrompt, request: UUID) async throws -> Generation.Run {
        _ = try feedReview(original)
        let result: Generation.Run = try await get("feed/generations/" + request.uuidString.lowercased())
        try result.verify(original, request: request)
        return result
    }

    nonisolated func stopGeneration(_ original: Generation) async throws -> Generation.Run {
        guard original.scope == chatScope else { throw Issue.replaced }
        let run = original.run
        try run.validate(for: run.kind)
        guard run.status == .running else { throw Issue.incompatible }
        let result: Generation.Run = try await write("POST", run.path + "/stop", [String: Int]())
        try result.validate(for: run.kind)
        guard result.id == run.id, result.conversationId == run.conversationId else { throw Issue.unconfirmed }
        return result
    }

    nonisolated func generationStatus(_ original: Generation) async throws -> Generation.Run {
        guard original.scope == chatScope else { throw Issue.replaced }
        let run = original.run
        try run.validate(for: run.kind)
        let current: Generation.Run = try await get(run.path)
        try current.validate(for: run.kind)
        guard current.id == run.id, current.conversationId == run.conversationId, current.promptRevision == run.promptRevision,
              current.prompt.utf8.elementsEqual(run.prompt.utf8) else { throw Issue.replaced }
        return current
    }

    nonisolated func generationChat(_ original: Generation) async throws -> Chat {
        let current = try await generationStatus(original)
        guard let id = current.conversationId, current.awaitingDecision == original.run.awaitingDecision else { throw Issue.replaced }
        let chat: Chat = try await get("conversations/\(id)")
        guard chat.summary.id == id, chat.summary.background == true, chat.summary.mainChat != true,
              chat.summary.temporary != true, chat.summary.archived != true,
              current.awaitingDecision != true || chat.pendingPrompt != nil else { throw Issue.replaced }
        return chat
    }

    nonisolated func reviewGeneration(_ original: Generation) async throws -> Generation.Decision {
        guard original.run.awaitingDecision == true else { throw Issue.replaced }
        let chat = try await generationChat(original)
        guard let prompt = chat.pendingPrompt, !prompt.id.isEmpty else { throw Issue.replaced }
        return Generation.Decision(source: original, chat: chat, id: prompt.id)
    }

    nonisolated func checkDiscovery(_ original: Discovery) async throws {
        guard chatScope == original.scope else { throw Issue.replaced }
        let page = try await discovery(original.item.kind, cursor: original.cursor, includeHidden: original.includeHidden)
        guard page.rows.contains(where: { $0.discovery?.item == original.item && $0.discovery?.rich == original.rich }) else { throw Issue.replaced }
    }

    nonisolated func originalChat(for original: Discovery) async throws -> Int {
        guard !original.item.hidden, let id = original.item.chat else { throw Issue.incompatible }
        try await checkDiscovery(original)
        struct View: Decodable { let summary: Summary }
        let view: View = try await get("conversations/\(id)")
        guard view.summary.id == id, view.summary.visible else { throw Issue.replaced }
        return id
    }

    nonisolated func changeDiscovery(_ original: Discovery, _ change: DiscoveryChange) async throws -> Discovery.Item {
        struct Patch: Encodable {
            let original: Discovery.Item
            let updated: Discovery.Item
            enum CodingKeys: CodingKey { case expectedRevision, loved, hidden, reaction }

            func encode(to encoder: Encoder) throws {
                var data = encoder.container(keyedBy: CodingKeys.self)
                try data.encode(original.revision, forKey: .expectedRevision)
                if updated.loved != original.loved { try data.encode(updated.loved, forKey: .loved) }
                else if updated.hidden != original.hidden { try data.encode(updated.hidden, forKey: .hidden) }
                else { try data.encode(updated.reaction, forKey: .reaction) }
            }
        }
        try await checkDiscovery(original)
        var expected = original.item
        switch change {
        case .love:
            guard expected.kind == .feed, !expected.hidden else { throw Issue.incompatible }
            expected.loved.toggle()
        case .visibility:
            expected.hidden.toggle()
        case .reaction(let choice):
            guard original.canReact else { throw Issue.incompatible }
            expected.reaction = expected.reaction == choice ? nil : choice
        }
        expected.revision += 1
        expected.pictureRef = nil
        let patch = Patch(original: original.item, updated: expected)
        let saved: Discovery.Item = try await write("PATCH", "\(expected.kind.path)/items/\(expected.id)", patch)
        guard saved == expected else { throw Issue.replaced }
        return saved
    }

    /// A Space as the Host keeps it.
    nonisolated struct SavedSpace: Decodable, Equatable, Sendable {
        /// What a change to a Space leaves as it was, kept only to see that it did.
        enum Plain: Decodable, Equatable, Sendable {
            case null, flag(Bool), number(Double), text(String), list([Plain]), fields([String: Plain])

            init(from decoder: any Decoder) throws {
                let value = try decoder.singleValueContainer()
                if value.decodeNil() { self = .null }
                else if let flag = try? value.decode(Bool.self) { self = .flag(flag) }
                else if let number = try? value.decode(Double.self) { self = .number(number) }
                else if let text = try? value.decode(String.self) { self = .text(text) }
                else if let list = try? value.decode([Plain].self) { self = .list(list) }
                else { self = .fields(try value.decode([String: Plain].self)) }
            }

            var isEmpty: Bool { self == .null || self == .list([]) }
        }

        let id, name, description, fileId, createdAt, updatedAt: String
        let revision: Int
        let pinned, missing: Bool
        let entryPath, iconPath, iconRevision: String?
        let modified: Double?
        let placement, order, visibility, dataGrants, connections: Plain?
        /// It has an icon whose file is gone.
        let iconMissing: Bool

        private enum Key: String, CodingKey {
            case id, name, description, fileId, createdAt, updatedAt, revision, pinned, missing, entryPath, iconPath, iconRevision, modified
            case placement, order, visibility, dataGrants, connections
        }

        init(from decoder: any Decoder) throws {
            let values = try decoder.container(keyedBy: Key.self)
            id = try values.decode(String.self, forKey: .id)
            name = try values.decode(String.self, forKey: .name)
            description = try values.decode(String.self, forKey: .description)
            fileId = try values.decode(String.self, forKey: .fileId)
            createdAt = try values.decode(String.self, forKey: .createdAt)
            updatedAt = try values.decode(String.self, forKey: .updatedAt)
            revision = try values.decode(Int.self, forKey: .revision)
            pinned = try values.decode(Bool.self, forKey: .pinned)
            missing = try values.decode(Bool.self, forKey: .missing)
            entryPath = try values.decodeIfPresent(String.self, forKey: .entryPath)
            iconPath = try values.decodeIfPresent(String.self, forKey: .iconPath)
            iconRevision = try values.decodeIfPresent(String.self, forKey: .iconRevision)
            modified = try values.decodeIfPresent(Double.self, forKey: .modified)
            placement = try values.decodeIfPresent(Plain.self, forKey: .placement)
            order = try values.decodeIfPresent(Plain.self, forKey: .order)
            visibility = try values.decodeIfPresent(Plain.self, forKey: .visibility)
            dataGrants = try values.decodeIfPresent(Plain.self, forKey: .dataGrants)
            connections = try values.decodeIfPresent(Plain.self, forKey: .connections)
            iconMissing = iconPath == nil && values.contains(.iconPath)
        }

        /// Its record holds together: an entry and an icon each with what proves them, or neither.
        var valid: Bool {
            revision > 0 && !fileId.isEmpty && (missing ? entryPath == nil : entryPath?.isEmpty == false) &&
                (iconPath == nil ? iconRevision == nil : iconRevision.map(Artwork.validDigest) == true)
        }

        var row: Collection.Row {
            Collection.Row(id: id, title: name, body: description, path: "spaces/" + ComputerAPI.segment(id), space: self,
                           spaceIcon: missing ? nil : iconRevision.map { Artwork(id: id, sha256: $0) },
                           spaceModified: modified.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil }, missing: missing)
        }
    }

    nonisolated struct LibraryFile: Decodable, Sendable {
        /// What a removal names the original file by.
        struct Original: Codable, Equatable, Sendable {
            let id, path, sha256, revision: String
            let size: Int64

            var valid: Bool {
                id.hasPrefix("file-") && id.utf16.count <= 512 && (1...4_096).contains(path.utf16.count) && size >= 0 &&
                    Artwork.validDigest(sha256) && (1...256).contains(revision.utf16.count)
            }
        }

        let id, name: String
        let path, sha256, category: String?
        let size: Int64?
        let modified: Double?
        let missing: Bool
        let tagRevision: Int?
        let removal: Original?

        func row(in page: Page) -> Collection.Row {
            let detail = size.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) } ?? ""
            return Collection.Row(id: id, title: name, body: detail, path: path.map(WorkspaceClient.filePath), document: path,
                                  libraryFile: self, missing: missing)
        }
    }

    nonisolated struct Listing: Decodable, Sendable {
        let available: Bool?
        let spaces: [SavedSpace]?
        let items: [LibraryFile]?
        let total: Int?
        let nextCursor: String?
        /// The Space whose page isn't drawn in the list: only its icon is.
        let iconPreview: String?
    }

    nonisolated struct LibraryFilter: Equatable, Sendable {
        enum Sort: String, CaseIterable, Sendable { case modified, name }
        var query = ""
        var sort = Sort.modified

        static func == (lhs: Self, rhs: Self) -> Bool {
            lhs.sort == rhs.sort && lhs.query.utf8.elementsEqual(rhs.query.utf8)
        }
    }

    nonisolated struct LibraryPage: Sendable {
        let scope: HostRecord.ChatScope
        let section: Page
        let filter: LibraryFilter
        let rows: [Collection.Row]
        let total: Int
        let cursor: String?
        var iconPreview: String?

        func recentSpaces(at now: Date) -> [Collection.Row] {
            guard section == .library, filter.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
            return rows.compactMap { row in row.recentSpaceDate(at: now).map { (date: $0, row: row) } }
                .sorted { $0.date > $1.date }.prefix(3).map(\.row)
        }
    }

    nonisolated func library(_ section: Page, filter: LibraryFilter, after previous: LibraryPage? = nil) async throws -> LibraryPage {
        guard let chatScope, Page.libraryPages.contains(section), filter.query.utf16.count <= 200 else { throw Issue.incompatible }
        if let previous {
            guard previous.scope == chatScope, previous.section == section, previous.filter == filter, previous.cursor != nil else {
                throw Issue.replaced
            }
        }
        let query = "q=" + ComputerAPI.segment(filter.query) + "&sort=" + filter.sort.rawValue + "&limit=60"
        let next = previous?.cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""
        let path = section == .library ? "spaces?" + query : "library?" + query + "&category=" + section.rawValue
        let listing: Listing = try await get(path + next)
        guard listing.available == true, let total = listing.total,
              let found = section == .library ? listing.spaces?.map(\.row) : listing.items?.map({ $0.row(in: section) }),
              found.count <= 60, total == 0 || !found.isEmpty else { throw Issue.incompatible }
        let count = (previous?.rows.count ?? 0) + found.count
        guard count <= total, previous == nil || previous?.total == total, (count < total) == (listing.nextCursor != nil) else {
            throw Issue.incompatible
        }
        if let cursor = listing.nextCursor {
            guard cursor != previous?.cursor, cursor.range(of: #"^[A-Za-z0-9_-]{1,512}$"#, options: .regularExpression) != nil else {
                throw Issue.incompatible
            }
        }
        var rows = previous?.rows ?? []
        var seen = Set(rows.map(\.id))
        for row in found {
            guard !row.id.isEmpty, seen.insert(row.id).inserted, !row.title.isEmpty,
                  row.libraryFile?.category == (section == .library ? nil : section.rawValue),
                  section == .library || row.missing || row.document.map(Document.validPath) == true else { throw Issue.incompatible }
            rows.append(row)
        }
        return LibraryPage(scope: chatScope, section: section, filter: filter, rows: rows, total: total, cursor: listing.nextCursor,
                           iconPreview: previous == nil ? listing.iconPreview : listing.iconPreview ?? previous?.iconPreview)
    }

    nonisolated func collection(_ page: Page, cursor: String? = nil) async throws -> Collection {
        typealias Row = Collection.Row
        let query = "?limit=60" + (cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? "")
        switch page {
        case .feed, .ideas:
            struct Article: Decodable { let id, name, body: String; let why: String? }
            struct Articles: Decodable { let items: [Article]; let nextCursor: String? }
            let list: Articles = try await get(page.path + query)
            return Collection(rows: list.items.map { item in
                Row(id: item.id, title: item.name, body: [item.body, item.why].compactMap { $0 }.joined(separator: "\n\n"),
                    path: page.path + "/" + ComputerAPI.segment(item.id))
            }, cursor: list.nextCursor)
        case .goals:
            struct Goals: Decodable { let goals: [Goal] }
            let list: Goals = try await get("goals")
            return Collection(rows: list.goals.map { goal in
                Row(id: goal.id, title: goal.title, body: [goal.outcome, goal.notes].filter { !$0.isEmpty }.joined(separator: "\n\n"),
                    path: "goals/" + ComputerAPI.segment(goal.id), goal: goal)
            })
        case .connectors:
            struct Directory: Decodable {
                let available: Bool
                let coverage: String
                let total: Int
                let connectors: [Connector.Listing]
            }
            let list: Directory = try await get("connectors")
            guard list.available, ["complete", "incomplete"].contains(list.coverage), list.total >= list.connectors.count,
                  list.total <= 1000, list.connectors.allSatisfy({ item in
                      !item.id.isEmpty && !item.domain.isEmpty &&
                          (!item.status.connected || item.available && ["verified", "authorized", "signedIn", "notRequired"].contains(item.status.state))
                  }) else { throw Issue.incompatible }
            return Collection(rows: list.connectors.map { item in
                Row(id: item.id, title: item.name, body: item.description,
                    path: "settings/services?connector=" + ComputerAPI.segment(item.domain), connector: item, missing: !item.available)
            }, incomplete: list.coverage != "complete")
        case .skills:
            struct Skill: Decodable {
                struct Learned: Decodable {}
                let name, description: String
                let enabled: Bool
                let learned: Learned?
            }
            struct Skills: Decodable { let skills: [Skill] }
            let list: Skills = try await get("skills")
            return Collection(rows: list.skills.map { Row(id: $0.name, title: $0.name, body: $0.description, path: nil, enabled: $0.enabled, learned: $0.learned != nil) })
        case .library, .documents, .images, .videos, .podcasts, .system:
            let list: Listing = try await get(page == .library ? "spaces" + query : "library" + query + "&category=" + page.rawValue)
            guard let rows = page == .library ? list.spaces?.map(\.row) : list.items?.map({ $0.row(in: page) }) else { throw Issue.incompatible }
            return Collection(rows: rows, cursor: list.nextCursor)
        case .computer, .activity, .todos: throw Issue.incompatible
        }
    }

    nonisolated static func filePath(_ path: String) -> String {
        "file/" + path.components(separatedBy: "/").map(ComputerAPI.segment).joined(separator: "/")
    }

    nonisolated struct Document: Sendable {
        let path, text: String
        var markdown: Bool { ["md", "markdown"].contains((path as NSString).pathExtension.lowercased()) }
        var editable: Bool {
            let owner = path.components(separatedBy: "/")[0].lowercased()
            return markdown && text.utf8.count <= 200 * 1024 &&
                !["memory.md", "soul.md", "identity.md", "skills", "repositories"].contains(owner)
        }

        static func validPath(_ path: String) -> Bool {
            !path.contains("\\") && path.rangeOfCharacter(from: .controlCharacters) == nil &&
                !path.components(separatedBy: "/").contains(where: { ["", ".", ".."].contains($0) })
        }

        static func supports(_ path: String) -> Bool {
            guard validPath(path) else { return false }
            return ["md", "markdown", "txt", "csv", "tsv", "json", "jsonl", "toml", "yaml", "yml", "log", "py", "js",
                    "ts", "css", "swift", "sql", "sh", "rs", "go", "java", "cpp", "c", "h"].contains((path as NSString).pathExtension.lowercased())
        }
    }

    nonisolated func saveDocument(_ original: Document, text: String) async throws {
        struct Receipt: Decodable { let path: String }
        guard Document.supports(original.path), original.editable, text.utf8.count <= 200 * 1024 else { throw Issue.preview }
        let result: Receipt = try await write("PUT", "files/text", ["path": original.path, "previous": original.text, "text": text])
        guard result.path == original.path else { throw Issue.replaced }
    }

    nonisolated struct SkillListing: Decodable, Sendable, Identifiable {
        struct Learned: Decodable, Sendable {
            let from, site, title: String?
            let at: String
            let uses: Int?
        }
        let name, description, source: String
        fileprivate(set) var enabled: Bool
        let deletable, builtIn: Bool
        let useRevision, removalRevision: String?
        let learned: Learned?
        let lastUsedAt: Double?
        var id: String { name }
        var title: String {
            guard learned?.from == "chats", let title = learned?.title, !title.isEmpty else { return name }
            return title
        }
        var removable: Bool { source == "profile" && deletable && !builtIn && removalRevision?.isEmpty == false }
    }

    nonisolated struct SkillCatalog: Decodable, Sendable {
        struct Group: Identifiable, Sendable {
            let id: String
            let items: [SkillListing]
        }
        let checkedUse: Bool
        private(set) var skills: [SkillListing]
        var fromChats: Bool { skills.contains { $0.learned?.from == "chats" } }

        mutating func turn(_ name: String, on: Bool) {
            guard let index = skills.firstIndex(where: { $0.name == name }) else { return }
            skills[index].enabled = on
        }

        var groups: [Group] {
            let sections = Dictionary(grouping: skills) { item in item.learned == nil ? item.source : "learned" }
            let sources = sections.keys.filter { !["learned", "profile", "system"].contains($0) }.sorted()
            return (["learned", "profile"] + sources + ["system"]).compactMap { key in
                guard sections[key] != nil || key == "profile" else { return nil }
                return Group(id: key, items: (sections[key] ?? []).sorted { $0.name.localizedCompare($1.name) == .orderedAscending })
            }
        }
    }

    nonisolated func skillCatalog() async throws -> SkillCatalog {
        let listing: SkillCatalog = try await get("skills")
        guard listing.checkedUse, Set(listing.skills.map(\.name)).count == listing.skills.count, listing.skills.allSatisfy({ skill in
            !skill.source.isEmpty && Self.validSkillName(skill.name) && skill.useRevision?.isEmpty == false
        }) else { throw Issue.incompatible }
        return listing
    }

    nonisolated func setSkill(_ name: String, enabled: Bool) async throws {
        struct Receipt: Decodable { let name: String; let enabled: Bool }
        let result: Receipt = try await write("PUT", "skills/\(ComputerAPI.segment(name))/enabled", ["enabled": enabled])
        guard result.name == name && result.enabled == enabled else { throw Issue.replaced }
    }

    private nonisolated static func validSkillName(_ name: String) -> Bool {
        name.utf8.count <= 100 && name.range(of: #"^[a-z0-9]+(-[a-z0-9]+)*\z"#, options: .regularExpression) != nil
    }

    nonisolated func skill(_ name: String) async throws -> Skill {
        guard Self.validSkillName(name) else { throw Issue.incompatible }
        let detail: Skill = try await get("skills/" + ComputerAPI.segment(name))
        guard detail.name == name else { throw Issue.replaced }
        return detail
    }
}
