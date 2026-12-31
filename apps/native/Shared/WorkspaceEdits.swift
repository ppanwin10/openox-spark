import Foundation

extension WorkspaceClient {
    nonisolated struct SideReview: Codable, Equatable, Sendable {
        let scope: NativeScope
        let id: Int
        let revision: String
    }

    nonisolated enum SideChange: Equatable, Sendable {
        case rename(String), pin(Bool), archive, delete

        var removesRow: Bool { self == .archive || self == .delete }

        func matches(_ row: Summary) -> Bool {
            switch self {
            case .rename(let name): row.visible && name.utf8.elementsEqual(row.title.utf8)
            case .pin(let pin): row.visible && row.favorite == pin
            case .archive: row.archived == true
            case .delete: false
            }
        }
    }

    nonisolated func changeSideChat(_ original: Summary, _ change: SideChange) async throws {
        struct Edit: Codable {
            let review: SideReview
            var title: String?
            var favorite, archived, confirm, deleted: Bool?
        }
        guard nativeSideChats, original.visible, original.mainChat != true, !original.busy,
              let review = original.sideActions, review.id == original.id, review.revision.utf8.count == 64 else { throw Issue.incompatible }
        try checkScope(review.scope)
        var edit = Edit(review: review)
        switch change {
        case .rename(let name):
            guard !name.isEmpty, name.utf16.count <= 200, name == name.trimmingCharacters(in: .whitespacesAndNewlines) else {
                throw Issue.incompatible
            }
            edit.title = name
        case .pin(let pin): edit.favorite = pin
        case .archive: edit.archived = true
        case .delete: edit.confirm = true
        }
        let receipt: Edit = try await write(change == .delete ? "DELETE" : "PATCH", "conversations/\(original.id)/side", edit)
        guard receipt.review == review, receipt.favorite == edit.favorite, receipt.archived == edit.archived,
              receipt.deleted == edit.confirm, receipt.confirm == nil, receipt.title == edit.title,
              receipt.title?.utf8.elementsEqual((edit.title ?? "").utf8) != false else { throw Issue.unconfirmed }
    }

    nonisolated func sideChatAfterChange(_ original: Summary) async throws -> Summary? {
        struct Detail: Decodable { let summary: Summary }
        guard let review = original.sideActions, review.id == original.id else { throw Issue.incompatible }
        try checkScope(review.scope)
        try await verifyAccessScope(permissions: false)
        do {
            let detail: Detail = try await get("conversations/\(original.id)?side=1")
            guard detail.summary.id == original.id, detail.summary.mainChat != true else { throw Issue.replaced }
            return detail.summary
        } catch let error as ComputerAPI.Failure where error.status == 404 {
            return nil
        }
    }

    nonisolated struct Goal: Decodable, Equatable, Sendable {
        struct Fields: Codable, Equatable, Sendable {
            var title, outcome, notes: String
        }
        let id, title, outcome, notes: String
        let completed: Bool
        let revision: Int
        let createdAt, updatedAt: String?
        let activity: [GoalEvent]?
        let todoIds, scheduleIds: [String]?
        var fields: Fields { Fields(title: title, outcome: outcome, notes: notes) }
    }

    nonisolated func createGoal(_ fields: Goal.Fields, request: UUID) async throws -> Goal {
        struct Created: Decodable { let goal: Goal }
        let result: Created = try await write("POST", "goals", fields, request: request)
        guard UUID(uuidString: result.goal.id) != nil, result.goal.fields == fields else { throw Issue.replaced }
        return result.goal
    }

    nonisolated func updateGoal(_ original: Goal, fields: Goal.Fields, completed: Bool) async throws -> Goal {
        struct Patch: Encodable {
            let expectedRevision: Int
            let title, outcome, notes: String?
            let completed: Bool?
        }
        let patch = Patch(expectedRevision: original.revision, title: original.title == fields.title ? nil : fields.title,
                          outcome: original.outcome == fields.outcome ? nil : fields.outcome,
                          notes: original.notes == fields.notes ? nil : fields.notes, completed: original.completed == completed ? nil : completed)
        let saved: Goal = try await write("PATCH", "goals/" + ComputerAPI.segment(original.id), patch)
        guard saved.id == original.id, saved.revision > original.revision,
              saved.fields == fields, saved.completed == completed else { throw Issue.replaced }
        return saved
    }

    nonisolated func deleteGoal(_ goal: Goal) async throws {
        struct Receipt: Decodable { let deleted: Bool }
        let result: Receipt = try await write("DELETE", "goals/" + ComputerAPI.segment(goal.id), ["expectedRevision": goal.revision])
        guard result.deleted else { throw Issue.replaced }
    }

    private nonisolated struct IdentitySource: Decodable {
        let text, path: String?
        let revision: String
        let exists: Bool?
    }

    nonisolated func identityOriginal(_ item: PanelItem) async throws -> PanelItem {
        struct Guidance: Decodable { let available: Bool; let soul: IdentitySource }
        struct Review: Decodable { let available: Bool; let memory: IdentitySource }
        guard item.revision?.isEmpty == false else { throw Issue.incompatible }
        let source: IdentitySource
        switch item.id {
        case "soul":
            let latest: Guidance = try await get("identity")
            source = latest.soul
            guard latest.available, source.path == "SOUL.md", source.exists == (source.text != nil),
                  (source.text?.utf16.count ?? 0) <= 8_000 else { throw Issue.incompatible }
        case "memory":
            let latest: Review = try await get("review")
            source = latest.memory
            guard latest.available, let text = source.text, text.utf8.count <= 524_288 else { throw Issue.incompatible }
        default: throw Issue.incompatible
        }
        guard source.revision == (source.text.map { Self.digest(Data($0.utf8)) } ?? "missing") else { throw Issue.incompatible }
        try await verifyAccessScope(permissions: false)
        return PanelItem(id: item.id, title: item.title, detail: source.text ?? "", revision: source.revision)
    }

    nonisolated func saveIdentity(_ item: PanelItem, text: String, checked: Bool = false) async throws {
        guard let revision = item.revision else { throw Issue.incompatible }
        let path: String
        switch item.id {
        case "soul": path = "identity/soul"
        case "memory": path = "review/memory"
        case "description":
            guard text.utf16.count <= 8000, try await currentAgent().documentAvailable else { throw Issue.incompatible }
            path = "identity/document"
        default: throw Issue.incompatible
        }
        let result: IdentitySource = try await write("PUT", path, ["text": text, "expectedSourceRevision": revision])
        if checked {
            guard result.text?.utf8.elementsEqual(text.utf8) == true, result.revision == Self.digest(Data(text.utf8)),
                  item.id != "soul" || result.path == "SOUL.md" && result.exists == true else { throw Issue.unconfirmed }
        } else {
            guard result.text == text, !result.revision.isEmpty else { throw Issue.replaced }
            if item.id == "description", result.revision != Self.digest(Data(text.utf8)) { throw Issue.unconfirmed }
        }
    }

    nonisolated struct Skill: Decodable, Identifiable, Sendable {
        let name, description, instructions, revision, source: String
        let removalRevision, useRevision: String?
        let enabled, editable: Bool
        let learned: SkillListing.Learned?
        var id: String { name }
        var personal: Bool { editable && source == "profile" }
    }

    nonisolated struct SkillFile: Sendable {
        let name: String
        let data: Data

        @concurrent static func read(_ url: URL) async throws -> Self {
            let limit = 1_048_576
            guard url.isFileURL, ["md", "skill"].contains(url.pathExtension.lowercased()) else { throw Issue.skillFile }
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true,
                  let size = info.fileSize, (1...limit).contains(size) else { throw Issue.skillFile }
            let handle = try FileHandle(forReadingFrom: url)
            defer { handle.closeFile() }
            guard let data = try handle.read(upToCount: limit + 1), data.count == size else { throw Issue.skillFile }
            return Self(name: url.lastPathComponent, data: data)
        }
    }

    nonisolated func setSkill(_ original: SkillListing, enabled: Bool) async throws {
        struct Change: Encodable { let enabled: Bool; let expectedRevision: String }
        struct Receipt: Decodable { let name: String; let enabled: Bool; let useRevision: String }
        guard chatScope != nil, let revision = original.useRevision, !revision.isEmpty, original.enabled != enabled else { throw Issue.skillChanged }
        let result: Receipt = try await write("PUT", "skills/\(ComputerAPI.segment(original.name))/use",
                                              Change(enabled: enabled, expectedRevision: revision))
        guard result.name == original.name, result.enabled == enabled, result.useRevision == revision else { throw Issue.skillUnconfirmed }
    }

    @discardableResult nonisolated func createSkill(name: String, description: String, instructions: String) async throws -> String {
        struct Receipt: Decodable { let name, source: String }
        let saved: Receipt = try await write("POST", "skills", ["name": name, "description": description, "instructions": instructions])
        guard saved.source == "profile", !saved.name.isEmpty else { throw Issue.replaced }
        let detail = try await skill(saved.name)
        guard detail.personal, detail.description == description, detail.instructions == instructions else { throw Issue.replaced }
        return saved.name
    }

    nonisolated func updateSkill(_ original: Skill, description: String, instructions: String) async throws {
        guard original.personal else { throw Issue.incompatible }
        let value = ["description": description, "instructions": instructions, "revision": original.revision]
        let detail: Skill = try await write("PUT", "skills/" + ComputerAPI.segment(original.name), value)
        guard detail.personal, detail.name == original.name, detail.description == description,
              detail.instructions == instructions else { throw Issue.replaced }
    }

    nonisolated func deleteSkill(_ original: Skill) async throws {
        guard original.personal, let revision = original.removalRevision, !revision.isEmpty else { throw Issue.incompatible }
        try await deleteSkill(original.name, revision: revision)
    }

    nonisolated func deleteSkill(_ original: SkillListing) async throws {
        guard original.removable, let revision = original.removalRevision else { throw Issue.incompatible }
        try await deleteSkill(original.name, revision: revision)
    }

    private nonisolated func deleteSkill(_ name: String, revision: String) async throws {
        struct Removal: Encodable { let expectedRevision: String; let confirm: Bool }
        struct Receipt: Decodable { let deleted: Bool }
        let receipt: Receipt = try await write("DELETE", "skills/" + ComputerAPI.segment(name) + "/personal",
                                               Removal(expectedRevision: revision, confirm: true))
        guard receipt.deleted else { throw Issue.unconfirmed }
    }

    nonisolated struct Connector: Decodable, Sendable {
        enum Category: String, Decodable, CaseIterable, Sendable {
            case productivity, social, health, business, other

            func title(_ ui: WorkspaceStrings) -> String {
                switch self {
                case .productivity: ui(.init("connector.productivity", defaultValue: "Productivity"))
                case .social: ui("Social & Entertainment")
                case .health: ui(.init("connector.health", defaultValue: "Health & Fitness"))
                case .business: ui("Business")
                case .other: ui("Other")
                }
            }

            var glyph: String {
                switch self {
                case .productivity: "clock"
                case .social: "chat"
                case .health: "heart"
                case .business: "cube"
                case .other: "plug"
                }
            }
        }
        struct Listing: Decodable, Identifiable, Sendable {
            let id, name, description, domain: String
            let available, featured: Bool
            let revision: Int?
            let reason: String?
            let category: Category
            let status: Status
            let faviconUrl: String?

            var iconURL: URL? {
                guard let faviconUrl, let url = URL(string: faviconUrl), url.scheme == "https", let host = url.host,
                      url.user == nil, url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
                      !url.pathComponents.contains(".."), !url.pathComponents.contains("."),
                      host == "openox.ai" && url.path.hasPrefix("/assets/services/") ||
                        host.range(of: #"^openox-service-assets-prod\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$"#, options: .regularExpression) != nil
                else { return nil }
                return url
            }

            func matches(_ query: String) -> Bool {
                query.isEmpty || name.localizedCaseInsensitiveContains(query) || domain.localizedCaseInsensitiveContains(query)
                    || description.localizedCaseInsensitiveContains(query)
            }
        }
        struct Grant: Decodable, Sendable { let proof: String }
        struct Action: Decodable, Sendable, Identifiable {
            struct Rule: Decodable, Sendable { let policy: PermissionInventory.Action.Policy }
            let id, label: String
            let policy: Rule?
        }
        struct Status: Decodable, Sendable {
            let state: String
            let connected: Bool
            var opensSetup: Bool {
                !connected && ["unknown", "notConfigured", "notRequired", "disconnected"].contains(state)
            }

            func label(_ ui: WorkspaceStrings) -> String {
                switch state {
                case "paused": ui("Paused")
                case "configured": ui("Configured · not verified")
                case "verified": ui("Verified access")
                case "authorized": ui("Authorized")
                case "signedIn": ui("Signed in · account selected")
                case "notRequired": ui("No sign-in required")
                case "authorizationRequired": ui("Authorization needed or not checked")
                case "disconnected": ui("Disconnected")
                case "unavailable": ui("Unavailable")
                default: ui("Not checked")
                }
            }
        }
        struct Dependencies: Decodable, Sendable { let attachments, schedules: Int }
        struct Setup: Decodable, Sendable {
            let method: String
            let verificationActions: [Action]?

            func supports(_ kind: String) -> Bool {
                switch (kind, method) {
                case ("web", "web"), ("web", "verify"), ("api", "credentials"), ("api", "verify"), ("mcp", "oauth"): true
                default: false
                }
            }
        }
        let id, name, domain, definition, description: String
        let kind, repository, provenance: String
        let repositoryName, destination, reason: String?
        let revision: Int
        let available: Bool
        let status: Status
        let dependencies: Dependencies?
        let setup: Setup?
        let spaceGrant: Grant?
        let canSetUse: Bool?
        let actions: [Action]
        var paused: Bool { status.state == "paused" }
        var connected: Bool { status.connected || ["configured", "verified", "authorized", "signedIn"].contains(status.state) }
        var canSetUp: Bool {
            available && !definition.isEmpty && revision >= 0 && !status.connected &&
                (status.opensSetup || status.state == "authorizationRequired") && setup?.supports(kind) == true
        }

        func unchanged(since previous: Connector) -> Bool {
            unchanged(revision: previous.revision, state: previous.status.state) && repository == previous.repository && kind == previous.kind &&
                definition == previous.definition && setup?.method == previous.setup?.method
        }
        func unchanged(revision: Int?, state: String) -> Bool { self.revision == revision && status.state == state }

        var setupPath: String? {
            guard canSetUp,
                  domain.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}\z"#, options: .regularExpression) != nil else { return nil }
            return "settings/services?connector=" + ComputerAPI.segment(domain) + "&review=setup"
        }
    }

    nonisolated func connector(_ domain: String) async throws -> Connector {
        let detail: Connector = try await get("connectors/" + ComputerAPI.segment(domain))
        guard detail.domain == domain, detail.available else { throw Issue.replaced }
        return detail
    }

    nonisolated struct ConnectorProgress: Decodable, Sendable {
        struct Field: Decodable, Identifiable, Sendable {
            let name, label: String
            let secret: Bool?
            var id: String { name }
        }
        struct Page: Decodable, Sendable { let id: UUID }
        struct Account: Decodable, Identifiable, Sendable { let id, label: String }
        struct Authorization: Decodable, Sendable {
            let issuer, resource: String
            let scopes: [String]
        }
        let requestId, state: String
        let fields: [Field]?
        let page: Page?
        let sessions: [Account]?
        let authorization: Authorization?
        let authorizationUrl, error, local, revocation: String?
        let connector: Connector?
        var settled: Bool { ["completed", "failed", "cancelled"].contains(state) }
        var consent: URL? {
            guard let authorizationUrl, let url = URL(string: authorizationUrl), url.user == nil, url.password == nil, url.fragment == nil,
                  url.scheme == "https" || url.scheme == "http" && ["127.0.0.1", "localhost"].contains(url.host) else { return nil }
            return url
        }
    }

    nonisolated enum ConnectorOperation: String, Sendable { case setup, verify, disconnect }
    nonisolated enum ConnectorStep: Sendable {
        case credentials([String: String]), authorize, verify, session(String), callback

        var name: String {
            switch self {
            case .credentials: "credentials"
            case .authorize: "authorize"
            case .verify: "verify"
            case .session: "session"
            case .callback: "callback"
            }
        }
    }

    nonisolated func beginConnector(_ operation: ConnectorOperation, on value: Connector, request: UUID, action: String? = nil) async throws -> ConnectorProgress {
        struct Start: Encodable {
            let requestId, kind, repository, definition: String
            let expectedRevision: Int
            let confirm: Bool
            let actionId: String?
        }
        return try await write("POST", "connectors/\(ComputerAPI.segment(value.domain))/\(operation.rawValue)",
                               Start(requestId: request.uuidString.lowercased(), kind: value.kind, repository: value.repository, definition: value.definition,
                                     expectedRevision: value.revision, confirm: true, actionId: action))
    }

    nonisolated func stepConnector(_ request: UUID, _ step: ConnectorStep) async throws -> ConnectorProgress {
        struct Advance: Encodable {
            let confirm: Bool
            var fields: [String: String]?
            var sessionId: String?
        }
        var body = Advance(confirm: true)
        switch step {
        case .credentials(let fields): body.fields = fields
        case .session(let id): body.sessionId = id
        case .authorize, .verify, .callback: break
        }
        return try await write("POST", "connectors/requests/\(request.uuidString.lowercased())/\(step.name)", body)
    }

    nonisolated func connectorProgress(_ request: UUID) async throws -> ConnectorProgress {
        try await get("connectors/requests/" + request.uuidString.lowercased())
    }

    nonisolated func cancelConnector(_ request: UUID) async throws -> ConnectorProgress {
        try await write("DELETE", "connectors/requests/" + request.uuidString.lowercased(), [String: String]())
    }

    nonisolated func setConnector(_ original: Connector, enabled: Bool) async throws -> Connector {
        struct Use: Encodable { let expectedProof: String; let enabled, confirm: Bool }
        struct Receipt: Decodable { let domain: String; let enabled: Bool; let revision: Int }
        guard original.canSetUse == true, let proof = original.spaceGrant?.proof, !proof.isEmpty,
              enabled == original.paused, original.revision >= 0, original.revision < Int.max else { throw Issue.incompatible }
        let receipt: Receipt = try await write("PUT", "connectors/" + ComputerAPI.segment(original.domain) + "/enabled",
                                              Use(expectedProof: proof, enabled: enabled, confirm: true))
        guard receipt.domain == original.domain, receipt.enabled == enabled, receipt.revision == original.revision + 1 else { throw Issue.unconfirmed }
        let latest = try await connector(original.domain)
        guard latest.id == original.id, latest.definition == original.definition, latest.revision == receipt.revision,
              latest.paused == !enabled else { throw Issue.replaced }
        return latest
    }

    nonisolated struct SharedFolders: Decodable, Equatable, Sendable {
        enum Access: String, Codable, Sendable { case readOnly, readWrite }
        struct Folder: Decodable, Equatable, Identifiable, Sendable {
            let id, display, name: String
            let access: Access
            let commands: Bool
        }
        struct Location: Decodable, Sendable {
            struct Entry: Decodable, Identifiable, Sendable {
                let name, path: String
                var id: String { path }
            }
            let review: PreferenceReview
            let path: String
            let parent, target: String?
            let shareable: Bool
            let folders: [Entry]
        }
        enum Change: Sendable {
            case add(Location, Access)
            case edit(Folder, Location, Access)
            case stop(Folder)
        }
        let review: PreferenceReview
        let commands: Bool
        let folders: [Folder]

        static func visible(_ path: String) -> Bool {
            guard path.hasPrefix("~/"), Document.validPath(path) else { return false }
            let components = path.components(separatedBy: "/").dropFirst()
            return components.first?.lowercased() != "library" && components.allSatisfy {
                !$0.hasPrefix(".") && $0.trimmingCharacters(in: .whitespacesAndNewlines) == $0
            }
        }

        func checked() throws -> Self {
            guard Artwork.validDigest(review.revision), folders.count <= 20, Set(folders.map(\.id)).count == folders.count,
                  Set(folders.map(\.display)).count == folders.count,
                  folders.allSatisfy({ !$0.id.isEmpty && Self.visible($0.display) && $0.display.split(separator: "/").last == Substring($0.name) &&
                      $0.commands == (commands && $0.access == .readWrite) }) else { throw Issue.incompatible }
            return self
        }
    }

    nonisolated func sharedFolders() async throws -> SharedFolders {
        let list: SharedFolders = try await get("folders?review=1")
        try checkScope(list.review.scope)
        return try list.checked()
    }

    nonisolated func folderLocation(_ path: String, in list: SharedFolders) async throws -> SharedFolders.Location {
        try checkScope(list.review.scope)
        guard path == "~" || SharedFolders.visible(path) else { throw Issue.incompatible }
        let location: SharedFolders.Location = try await get("folders/browse?review=1&path=" + ComputerAPI.segment(path))
        try checkScope(location.review.scope)
        guard location.review == list.review else { throw Issue.unconfirmed }
        let parent = path.lastIndex(of: "/").map { String(path[..<$0]) }
        guard location.path.utf8.elementsEqual(path.utf8), location.parent == parent,
              location.shareable == (location.target != nil), location.target.map(Artwork.validDigest) != false,
              path != "~" || !location.shareable, Set(location.folders.map(\.path)).count == location.folders.count,
              location.folders.allSatisfy({ !$0.name.contains("/") && $0.path == path + "/" + $0.name && SharedFolders.visible($0.path) })
        else { throw Issue.incompatible }
        return location
    }

    nonisolated func changeFolder(_ change: SharedFolders.Change, in original: SharedFolders) async throws -> SharedFolders {
        struct Input: Encodable {
            let review: PreferenceReview
            let confirm = true
            let access: String
            var path, id, target: String?
        }
        try checkScope(original.review.scope)
        let input: Input
        var expected = original.folders
        switch change {
        case .add(let place, let access):
            guard place.review == original.review, let target = place.target, place.shareable, SharedFolders.visible(place.path),
                  !expected.contains(where: { $0.display == place.path }) else { throw Issue.incompatible }
            input = Input(review: original.review, access: access.rawValue, path: place.path, target: target)
        case .edit(let item, let place, let access):
            guard place.review == original.review, let target = place.target, place.shareable,
                  place.path.utf8.elementsEqual(item.display.utf8), item.access != access,
                  let index = expected.firstIndex(of: item) else { throw Issue.incompatible }
            expected[index] = .init(id: item.id, display: item.display, name: item.name, access: access,
                                    commands: original.commands && access == .readWrite)
            input = Input(review: original.review, access: access.rawValue, id: item.id, target: target)
        case .stop(let item):
            guard let index = expected.firstIndex(of: item) else { throw Issue.incompatible }
            expected.remove(at: index)
            input = Input(review: original.review, access: "stop", id: item.id)
        }
        let receipt: SharedFolders = try await write("PATCH", "folders?review=1", input)
        try checkScope(receipt.review.scope)
        if case .add(let place, let access) = change {
            guard let added = receipt.folders.last, added.display.utf8.elementsEqual(place.path.utf8), added.access == access
            else { throw Issue.unconfirmed }
            expected.append(added)
        }
        guard receipt.review.revision != original.review.revision, receipt.commands == original.commands, receipt.folders == expected,
              try await sharedFolders() == receipt else { throw Issue.unconfirmed }
        return receipt
    }

    nonisolated struct WebSearch: Decodable, Equatable, Sendable {
        enum Engine: String, Codable, CaseIterable, Sendable {
            case auto, gemini, openai, anthropic, brave, tavily, searxng, browser
        }
        struct Option: Decodable, Equatable, Sendable {
            let id: Engine
            let ready, problem: Bool
        }
        let engine: Engine
        let engines: [Option]
        let review: PreferenceReview

        func available(_ id: Engine) -> Bool {
            id == .auto || id == .browser || engines.contains { $0.id == id && $0.ready }
        }
    }

    nonisolated func webSearch() async throws -> WebSearch {
        let value: WebSearch = try await get("web-search?review=1")
        try checkScope(value.review.scope)
        guard Artwork.validDigest(value.review.revision),
              value.engines.map(\.id) == WebSearch.Engine.allCases.filter({ $0 != .auto && $0 != .browser })
        else { throw Issue.incompatible }
        return value
    }

    nonisolated func chooseSearch(_ engine: WebSearch.Engine, in original: WebSearch) async throws -> WebSearch {
        struct Change: Encodable { let review: PreferenceReview; let engine: WebSearch.Engine }
        try checkScope(original.review.scope)
        guard engine != original.engine, original.available(engine) else { throw Issue.incompatible }
        let receipt: WebSearch = try await write("PATCH", "web-search?review=1", Change(review: original.review, engine: engine))
        guard receipt.review.scope == original.review.scope, receipt.engine == engine, receipt.available(engine),
              receipt.review.revision != original.review.revision else { throw Issue.unconfirmed }
        let latest = try await webSearch()
        guard receipt == latest else { throw Issue.unconfirmed }
        return latest
    }

    nonisolated struct Shopping: Decodable, Equatable, Sendable {
        enum Store: String, Codable, CaseIterable, Sendable { case bestbuy, ebay }
        struct Source: Decodable, Equatable, Sendable {
            let enabled, keySaved, problem: Bool
        }
        struct Sources: Decodable, Equatable, Sendable {
            let bestbuy, ebay: Source
            subscript(store: Store) -> Source { store == .bestbuy ? bestbuy : ebay }
        }
        enum Change: Sendable {
            case postcode(String)
            case store(Store, Bool)
        }
        let review: PreferenceReview
        let postcode: String
        let sources: Sources

        static func validZIP(_ value: String) -> Bool {
            value.isEmpty || value.utf8.count == 5 && value.utf8.allSatisfy { (48...57).contains($0) }
        }
    }

    nonisolated func shopping() async throws -> Shopping {
        let value: Shopping = try await get("shopping?review=1")
        try checkScope(value.review.scope)
        guard Artwork.validDigest(value.review.revision), Shopping.validZIP(value.postcode) else { throw Issue.incompatible }
        return value
    }

    nonisolated func changeShopping(_ change: Shopping.Change, in original: Shopping) async throws -> Shopping {
        struct Input: Encodable {
            let review: PreferenceReview
            var store: Shopping.Store?
            var enabled: Bool?
            var postcode: String?
        }
        try checkScope(original.review.scope)
        var input = Input(review: original.review)
        switch change {
        case .postcode(let code):
            guard Shopping.validZIP(code), code != original.postcode else { throw Issue.incompatible }
            input.postcode = code
        case .store(let store, let enabled):
            let source = original.sources[store]
            guard source.keySaved, source.enabled != enabled else { throw Issue.incompatible }
            input.store = store
            input.enabled = enabled
        }
        let receipt: Shopping = try await write("PATCH", "shopping?review=1", input)
        guard receipt.review.scope == original.review.scope, receipt.review.revision != original.review.revision,
              receipt.postcode == (input.postcode ?? original.postcode) else { throw Issue.unconfirmed }
        for store in Shopping.Store.allCases {
            let source = original.sources[store], updated = receipt.sources[store]
            guard source.keySaved == updated.keySaved, updated.enabled == (input.store == store ? input.enabled : source.enabled)
            else { throw Issue.unconfirmed }
        }
        let latest = try await shopping()
        guard latest == receipt else { throw Issue.unconfirmed }
        return latest
    }

    nonisolated struct ReminderPreference: Codable, Equatable, Sendable {
        let scope: NativeScope
        let time: String?

        static func valid(_ time: String) -> Bool {
            time.utf8.count == 5 && time.range(of: #"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil
        }

        private enum Field: CodingKey { case scope, defaultReminderTime }

        init(from decoder: Decoder) throws {
            let data = try decoder.container(keyedBy: Field.self)
            scope = try data.decode(NativeScope.self, forKey: .scope)
            time = try data.decode(String?.self, forKey: .defaultReminderTime)
            guard time.map(Self.valid) != false else { throw Issue.incompatible }
        }

        func encode(to encoder: Encoder) throws {
            var data = encoder.container(keyedBy: Field.self)
            try data.encode(scope, forKey: .scope)
            try data.encode(time, forKey: .defaultReminderTime)
        }
    }

    nonisolated func reminderPreference() async throws -> ReminderPreference {
        let value: ReminderPreference = try await get("todos/preferences?review=1")
        try checkScope(value.scope)
        return value
    }

    nonisolated func setReminderTime(_ time: String?, replacing original: ReminderPreference) async throws -> ReminderPreference {
        struct Change: Encodable {
            let review: ReminderPreference
            let time: String?
            enum Field: CodingKey { case review, defaultReminderTime }
            func encode(to encoder: Encoder) throws {
                var data = encoder.container(keyedBy: Field.self)
                try data.encode(review, forKey: .review)
                try data.encode(time, forKey: .defaultReminderTime)
            }
        }
        try checkScope(original.scope)
        guard time != original.time, time.map(ReminderPreference.valid) != false else { throw Issue.incompatible }
        let updated: ReminderPreference = try await write("PATCH", "todos/preferences?review=1", Change(review: original, time: time))
        guard updated.scope == original.scope, updated.time == time else { throw Issue.unconfirmed }
        let verified = try await reminderPreference()
        guard verified == updated else { throw Issue.unconfirmed }
        return verified
    }

    nonisolated struct Routine: Decodable, Equatable, Identifiable, Sendable {
        enum Kind: String, Codable, Sendable {
            case morning = "morning-note", evening = "evening-wrap-up"
        }
        struct Review: Codable, Equatable, Sendable {
            enum State: String, Codable, Sendable { case ready, busy, custom }
            let kind: Kind
            let state: State
            let scope: NativeScope
            let revision: String
        }
        enum Change: Sendable {
            case enabled(Bool)
            case details(time: String, city: String?)
        }

        let kind: Kind
        var id: Kind { kind }
        let enabled, waiting: Bool
        let time, timeZone, language: String
        let city, scheduleId: String?
        let conversationId: Int?
        let nextFireAt, lastRunAt: Int64?
        let lastOutcome: String?
        let lastError: String?
        let review: Review
        var ready: Bool { review.state == .ready }
        var canRequest: Bool { enabled && ready && !waiting }

        static func validCity(_ value: String) -> Bool {
            value.unicodeScalars.count <= 80 && value.range(of: #"^[\p{L}\p{M}\p{N} ,.'’()-]+\z"#, options: .regularExpression) != nil &&
                value.range(of: #"[\p{L}\p{N}]"#, options: .regularExpression) != nil
        }

        func validate() throws {
            guard review.kind == kind, Artwork.validDigest(review.revision), ["en", "zh-Hans"].contains(language),
                  ReminderPreference.valid(time), TimeZone(identifier: timeZone) != nil,
                  (city == nil || kind == .morning && city.map(Self.validCity) == true),
                  scheduleId.map({ UUID(uuidString: $0) != nil }) != false,
                  !enabled || scheduleId != nil && conversationId != nil && nextFireAt != nil,
                  !waiting || enabled, lastOutcome.map({ ["succeeded", "failed", "cancelled"].contains($0) }) != false
            else { throw Issue.incompatible }
        }
    }

    nonisolated func routines() async throws -> [Routine] {
        struct List: Decodable { let routines: [Routine] }
        let result: List = try await get("routines?review=1")
        guard result.routines.map(\.kind) == [.morning, .evening] else { throw Issue.incompatible }
        for item in result.routines {
            try checkScope(item.review.scope)
            try item.validate()
        }
        return result.routines
    }

    nonisolated func changeRoutine(_ original: Routine, _ change: Routine.Change, language: String) async throws -> Routine {
        struct Input: Encodable {
            let review: Routine.Review
            var enabled: Bool?
            var time, language, city: String?
        }
        try checkScope(original.review.scope)
        guard original.ready, ["en", "zh-Hans"].contains(language) else { throw Issue.incompatible }
        var body = Input(review: original.review)
        switch change {
        case .enabled(let enabled):
            guard enabled != original.enabled else { throw Issue.incompatible }
            body.enabled = enabled
            if enabled && original.scheduleId == nil { body.language = language }
        case .details(let time, let city):
            guard original.canRequest, ReminderPreference.valid(time),
                  city == nil || original.kind == .morning && city.map(Routine.validCity) == true else { throw Issue.incompatible }
            body.time = time
            body.language = language
            if original.kind == .morning { body.city = city ?? "" }
        }
        let receipt: Routine = try await write("PUT", "routines/\(original.kind.rawValue)?review=1", body)
        try receipt.validate()
        guard receipt.kind == original.kind, receipt.review.scope == original.review.scope,
              original.scheduleId == nil || receipt.scheduleId == original.scheduleId,
              receipt.enabled == (body.enabled ?? original.enabled), receipt.time == (body.time ?? original.time),
              receipt.language == (body.language ?? original.language), receipt.city == (body.city == "" ? nil : body.city ?? original.city)
        else { throw Issue.unconfirmed }
        guard let latest = try await routines().first(where: { $0.kind == original.kind }), latest == receipt else { throw Issue.unconfirmed }
        return latest
    }

    nonisolated func requestRoutine(_ original: Routine) async throws {
        struct Receipt: Decodable { let started: Bool; let scheduleId: String }
        try checkScope(original.review.scope)
        guard original.canRequest, let id = original.scheduleId else { throw Issue.incompatible }
        let receipt: Receipt = try await write("POST", "routines/\(original.kind.rawValue)/runs?review=1", ["review": original.review])
        guard receipt.started && receipt.scheduleId == id else { throw Issue.unconfirmed }
    }

    nonisolated struct Preferences: Sendable {
        var finishedLine: Bool?
        var minutes: Int?
        static let limits = [30, 60, 120, 240, 480]
    }
    private nonisolated struct FinishedLine: Decodable { let enabled: Bool }
    private nonisolated struct RunLimit: Decodable { let minutes: Int }

    nonisolated func preferences(_ index: Index) async throws -> Preferences {
        var options = Preferences()
        if index.finishedLine {
            struct Routines: Decodable { let finishedLine: FinishedLine }
            let current: Routines = try await get("routines")
            options.finishedLine = current.finishedLine.enabled
        }
        if index.runLimits {
            let limit: RunLimit = try await get("run-limit")
            guard Preferences.limits.contains(limit.minutes) else { throw Issue.incompatible }
            options.minutes = limit.minutes
        }
        return options
    }

    nonisolated func setFinishedLine(_ enabled: Bool) async throws {
        let result: FinishedLine = try await write("PUT", "routines/finished-line", ["enabled": enabled])
        guard result.enabled == enabled else { throw Issue.replaced }
    }

    nonisolated func setRunLimit(_ minutes: Int) async throws {
        guard Preferences.limits.contains(minutes) else { throw Issue.incompatible }
        let result: RunLimit = try await write("PUT", "run-limit", ["minutes": minutes])
        guard result.minutes == minutes else { throw Issue.replaced }
    }

    nonisolated struct VoiceSettings: Decodable, Sendable {
        struct Engine: Decodable, Sendable, Identifiable {
            let id: String
            let ready: Bool
        }
        let engine: String
        let engines: [Engine]

        func checked() throws -> Self {
            let ids = Set(engines.map(\.id))
            guard ids.count == engines.count, ids.isSubset(of: ["browser", "media", "gemini", "openai"]),
                  engine == "auto" || ids.contains(engine) else { throw Issue.incompatible }
            return self
        }
    }

    nonisolated func voiceSettings() async throws -> VoiceSettings { try await get("voice-input") }

    nonisolated func setVoiceEngine(_ engine: String, replacing previous: String? = nil) async throws {
        let options = try await voiceSettings()
        if let previous {
            guard try options.checked().engine == previous else { throw Issue.replaced }
        }
        guard engine == "auto" || options.engines.contains(where: { $0.id == engine && $0.ready }) else { throw Issue.incompatible }
        let result: VoiceSettings = try await write("PUT", "voice-input", ["engine": engine])
        if previous != nil { _ = try result.checked() }
        guard result.engine == engine else { throw Issue.replaced }
    }
}
