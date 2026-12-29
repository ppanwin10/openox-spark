import Foundation

extension WorkspaceClient {
    nonisolated struct ApprovalRecord: Identifiable, Sendable {
        enum Decision: String, Decodable, Sendable {
            case approved, alwaysApproved, allowedByPolicy, denied, cancelled, blockedByPolicy
        }
        enum Scope: String, Decodable, Sendable {
            case action, source, `default`, fallback, once, task
        }
        let id, label, action: String
        let decision: Decision
        let scope: Scope
        let recordedAt: Date
        let source: String?
        let conversationId: Int?
        let workspace: HostRecord.ChatScope

        var chatGrant: Bool {
            conversationId != nil && scope == .task && (decision == .approved || decision == .allowedByPolicy) &&
                (action == "ox.code.run" && label == "Run a command in a shared folder · this chat" || action == "ox.computer.act" && label.hasSuffix(" · this chat"))
        }

        func context(in index: Index, ui: WorkspaceStrings = .system) -> (label: String, chat: Int?) {
            guard let id = conversationId else { return (ui("Page"), nil) }
            guard let row = index.chats.first(where: { $0.id == id && $0.visible }) else {
                return (ui("Original chat unavailable"), nil)
            }
            if id == index.main { return (ui("Main chat"), id) }
            return (row.title.isEmpty ? ui("Untitled") : row.title, id)
        }
    }

    nonisolated struct ApprovalHistory: Sendable {
        let records: [ApprovalRecord]
        let total: Int
        let cursor: String?
    }

    nonisolated func approvalHistory(after previous: ApprovalHistory? = nil, archived: Bool) async throws -> ApprovalHistory {
        struct Page: Decodable {
            struct Entry: Decodable {
                let id, label, action, recordedAt, origin: String
                let decision: ApprovalRecord.Decision
                let scope: ApprovalRecord.Scope
                let source: String?
                let conversationId: Int?

                enum Key: CodingKey { case id, label, action, recordedAt, origin, decision, scope, source, conversationId }
                init(from decoder: Decoder) throws {
                    let values = try decoder.container(keyedBy: Key.self)
                    id = try values.decode(String.self, forKey: .id)
                    label = try values.decode(String.self, forKey: .label)
                    action = try values.decode(String.self, forKey: .action)
                    recordedAt = try values.decode(String.self, forKey: .recordedAt)
                    origin = try values.decode(String.self, forKey: .origin)
                    decision = try values.decode(ApprovalRecord.Decision.self, forKey: .decision)
                    scope = try values.decode(ApprovalRecord.Scope.self, forKey: .scope)
                    source = try values.decode(String?.self, forKey: .source)
                    conversationId = try values.decode(Int?.self, forKey: .conversationId)
                }
            }
            let available: Bool
            let records: [Entry]
            let total: Int
            let nextCursor: String?
        }
        guard let chatScope else { throw Issue.replaced }
        if let previous {
            guard previous.cursor != nil, previous.records.first?.workspace == chatScope else { throw Issue.replaced }
        }
        let suffix = previous?.cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""
        let page: Page = try await get("approvals/history?limit=30" + (archived ? "&all=1" : "") + suffix)
        let count = (previous?.records.count ?? 0) + page.records.count
        guard page.available, page.total >= 0, page.records.count <= 30, count <= page.total,
              previous == nil || previous?.total == page.total, page.total == 0 || !page.records.isEmpty,
              (page.nextCursor != nil) == (count < page.total) else { throw Issue.incompatible }
        if let cursor = page.nextCursor {
            guard cursor != previous?.cursor, cursor.range(of: #"^[A-Za-z0-9_-]{1,512}$"#, options: .regularExpression) != nil else {
                throw Issue.incompatible
            }
        }
        var records = previous?.records ?? []
        var seen = Set(records.map(\.id))
        for row in page.records {
            guard UUID(uuidString: row.id) != nil, seen.insert(row.id).inserted, !row.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  row.label.unicodeScalars.count <= 200, row.action.utf8.count <= 160,
                  row.action.range(of: #"^(browserAccess|serviceAction|ox(\.[A-Za-z][A-Za-z0-9]*)+)$"#, options: .regularExpression) != nil,
                  row.origin == (row.conversationId == nil ? "page" : "conversation"),
                  row.conversationId.map({ (0...9_007_199_254_740_991).contains($0) }) ?? true else { throw Issue.incompatible }
            if let source = row.source {
                guard source.utf8.count <= 300, let url = URL(string: source), HostAddress.origin(of: url)?.absoluteString == source else {
                    throw Issue.incompatible
                }
            }
            let date = try Date.ISO8601FormatStyle(includingFractionalSeconds: row.recordedAt.contains(".")).parse(row.recordedAt)
            records.append(ApprovalRecord(id: row.id, label: row.label, action: row.action, decision: row.decision,
                                          scope: row.scope, recordedAt: date, source: row.source,
                                          conversationId: row.conversationId, workspace: chatScope))
        }
        return ApprovalHistory(records: records, total: page.total, cursor: page.nextCursor)
    }

    nonisolated func approvalChat(_ record: ApprovalRecord) async throws -> Int? {
        guard record.workspace == chatScope, let id = record.conversationId else { throw Issue.replaced }
        return try await chatList().first(where: { $0.id == id })?.id
    }

    nonisolated struct StoreOverview: Decodable, Sendable {
        enum MacLogin: String, Decodable, Sendable { case off, unavailable, none, saved }
        struct Website: Decodable, Identifiable, Equatable, Sendable {
            let id, site: String
            let revision, connectedServices: Int

            var settingsPath: String { "settings/secrets?review=website&id=\(id)&revision=\(revision)" }

            var valid: Bool {
                guard let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id,
                      uuid.uuid.6 >> 4 == 4, uuid.uuid.8 >> 6 == 2, site.utf8.count <= 256,
                      let url = URL(string: site), HostAddress.origin(of: url)?.absoluteString == site else { return false }
                return (1...9_007_199_254_740_991).contains(revision) && (0...9_007_199_254_740_991).contains(connectedServices)
            }
        }
        let scope: NativeScope
        let available: Bool
        let macLogin: MacLogin
        let passwords: [Website]
    }

    nonisolated func storeOverview() async throws -> StoreOverview {
        let result: StoreOverview = try await get("passwords?review=1")
        try checkScope(result.scope)
        guard result.available, result.passwords.count <= 500, result.passwords.allSatisfy(\.valid),
              Set(result.passwords.map(\.id)).count == result.passwords.count else { throw Issue.incompatible }
        return result
    }

    nonisolated struct LocalSetup: Decodable, Sendable {
        struct Review: Codable, Equatable {
            let scope: NativeScope
            let name, revision: String
        }
        struct Host: Decodable { let name, version: String }
        let review: Review
        let host: Host
        let local, outside: Bool

        static func name(_ value: String) -> String? {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed.utf16.count <= 60,
                  !value.unicodeScalars.contains(where: { [.control, .lineSeparator, .paragraphSeparator].contains($0.properties.generalCategory) })
            else { return nil }
            return trimmed
        }
    }

    nonisolated func localSetup() async throws -> LocalSetup {
        let result: LocalSetup = try await get("settings/setup")
        try checkScope(result.review.scope)
        guard UUID(uuidString: result.review.revision) != nil, !result.review.name.isEmpty, result.review.name.utf16.count <= 512,
              !result.host.name.isEmpty, result.host.name.utf16.count <= 512, !result.host.version.isEmpty, result.host.version.utf16.count <= 256
        else { throw Issue.incompatible }
        return result
    }

    nonisolated func renameWorkspace(_ value: String, reviewed original: LocalSetup) async throws -> LocalSetup {
        struct Rename: Encodable { let review: LocalSetup.Review; let name: String }
        try checkScope(original.review.scope)
        guard let name = LocalSetup.name(value), !name.utf8.elementsEqual(original.review.name.utf8) else { throw Issue.incompatible }
        let saved: LocalSetup = try await write("PATCH", "settings/setup", Rename(review: original.review, name: name))
        try checkScope(saved.review.scope)
        guard saved.review.name.utf8.elementsEqual(name.utf8), saved.review.revision != original.review.revision,
              UUID(uuidString: saved.review.revision) != nil else { throw Issue.unconfirmed }
        return saved
    }

    nonisolated struct RepositorySource: Identifiable, Decodable, Sendable {
        enum Kind: String, Decodable { case bundled, local, git }
        let id, name: String
        let kind: Kind
        let services, skills: Int
        let enabled, failed: Bool
        let syncedAt: Double?
    }

    nonisolated func repositorySources() async throws -> [RepositorySource] {
        struct List: Decodable { let scope: NativeScope; let repositories: [RepositorySource] }
        let list: List = try await get("repositories?review=1")
        try checkScope(list.scope)
        let rows = list.repositories
        guard (2...500).contains(rows.count), rows[0].kind == .bundled, rows[1].kind == .local,
              Set(rows.map(\.id)).count == rows.count, rows.allSatisfy({ row in
                  (row.kind == .bundled) == (row.id == "bundled") && (row.kind == .local) == (row.id == "local") &&
                  !row.id.isEmpty && row.id.utf8.count <= 80 && row.id.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 } &&
                  !row.name.isEmpty && row.name.utf16.count <= 256 && row.services >= 0 && row.skills >= 0 &&
                  (row.syncedAt == nil || (row.syncedAt ?? -1) >= 0)
              }) else { throw Issue.incompatible }
        return rows
    }

    nonisolated struct DataOverview: Decodable, Sendable {
        struct Collector: Decodable { let available, sending: Bool }
        let caller: NativeScope
        let profileId: String
        let version, epoch: Int
        let resetPending, restoreSupported: Bool
        let collector: Collector
    }

    nonisolated func dataOverview() async throws -> DataOverview {
        let state: DataOverview = try await get("data-controls?review=1")
        try checkScope(state.caller)
        guard state.version == 1, state.profileId == connection, state.epoch == epoch, !state.restoreSupported,
              !state.collector.available, !state.collector.sending else { throw Issue.incompatible }
        return state
    }

    nonisolated struct ArchivedChat: Decodable, Identifiable, Sendable {
        let id, createdAt: Int
        let lastActivity: Int?
        let title: String
        let review: SideReview?

        var activity: Int { lastActivity ?? createdAt }
        var settingsPath: String {
            guard let review else { return "settings/data?review=archived" }
            return "settings/data?review=archived&id=\(id)&revision=\(review.revision)"
        }
    }

    nonisolated func archivedChats() async throws -> [ArchivedChat] {
        struct List: Decodable { let scope: NativeScope; let items: [ArchivedChat] }
        let list: List = try await get("conversations/archived")
        try checkScope(list.scope)
        guard list.items.count <= 500, Set(list.items.map(\.id)).count == list.items.count else { throw Issue.incompatible }
        for row in list.items {
            guard row.id > 0, row.id <= 9_007_199_254_740_991, row.title.utf16.count <= 4096,
                  row.createdAt >= 0, (0...8_640_000_000_000_000).contains(row.activity) else { throw Issue.incompatible }
            if let review = row.review {
                try checkScope(review.scope)
                guard review.id == row.id, review.revision.utf8.count == 64, review.revision.allSatisfy(\.isHexDigit) else {
                    throw Issue.incompatible
                }
            }
        }
        return list.items
    }

    nonisolated func unarchive(_ chat: ArchivedChat) async throws {
        struct Edit: Codable { let review: SideReview; let archived: Bool }
        guard nativeSideChats, let review = chat.review, review.id == chat.id else { throw Issue.incompatible }
        try checkScope(review.scope)
        let receipt: Edit = try await write("PATCH", "conversations/\(chat.id)/archived", Edit(review: review, archived: false))
        guard receipt.review == review, !receipt.archived else { throw Issue.unconfirmed }
    }

    nonisolated func isUnarchived(_ chat: ArchivedChat) async throws -> Bool {
        struct State: Decodable { let id: Int; let scope: NativeScope; let archived: Bool }
        guard let review = chat.review, review.id == chat.id else { throw Issue.incompatible }
        try checkScope(review.scope)
        let state: State = try await get("conversations/\(chat.id)/archived")
        try checkScope(state.scope)
        guard state.id == chat.id else { throw Issue.unconfirmed }
        return !state.archived
    }

    nonisolated struct DeviceList: Decodable, Sendable {
        struct Device: Decodable, Identifiable, Sendable {
            enum Kind: String, Decodable { case browser, cli, local }
            let id, name: String
            let kind: Kind
            let lastSeenAt: String?

            var lastSeen: Date? {
                guard let lastSeenAt else { return nil }
                return try? Date.ISO8601FormatStyle(includingFractionalSeconds: lastSeenAt.contains(".")).parse(lastSeenAt)
            }
        }

        let current: String
        let devices: [Device]

        func displayName(_ item: Device) -> String {
            guard item.kind != .local, devices.contains(where: { $0.id != item.id && $0.name == item.name }) else { return item.name }
            return item.name + " · " + item.id.suffix(6)
        }
    }

    nonisolated func deviceList() async throws -> DeviceList {
        let list: DeviceList = try await get("devices")
        guard list.current == device, list.devices.contains(where: { $0.id == list.current }) else { throw Issue.replaced }
        guard Set(list.devices.map(\.id)).count == list.devices.count, list.devices.filter({ $0.kind == .local }).count <= 1,
              list.devices.allSatisfy({ !$0.id.isEmpty && !$0.name.isEmpty && ($0.lastSeenAt == nil || $0.lastSeen != nil) }) else {
            throw Issue.incompatible
        }
        try await verifyAccessScope(permissions: false)
        return list
    }

    nonisolated struct PermissionInventory: Decodable, Sendable {
        enum Category: String, Decodable, Sendable {
            case connectors, websites, spaces, scheduledTasks, protocols, computer, coding, conversations
        }
        struct Group: Decodable, Identifiable, Sendable {
            let id: Category
            let count: Int
        }
        struct Defaults: Decodable, Sendable {
            enum Rule: String, Codable, CaseIterable { case some, ask }
            let connectors, web: Rule
        }
        struct Edit: Decodable, Sendable {
            let connection, device: String
            let epoch: Int
            let actions: Set<String>
        }
        struct Action: Decodable, Identifiable, Sendable {
            enum Kind: String, Decodable, CaseIterable { case read, write, background }
            enum Policy: String, Codable, CaseIterable { case allow, ask, block }
            let id, label, scope: String
            let group: Kind
            let available: Bool
            let policy: Policy?
            let effective: Policy
        }
        struct Item: Decodable, Identifiable, Sendable {
            let id, name: String
            let available: Bool
            let custom, enabled: Bool?
            let actions: [Action]?
        }

        let available, advancedOverrides: Bool
        let publicLookup: Bool?
        let revision: Int
        let defaults: Defaults
        let groups: [Group]
        let objects: [String: [Item]]
        let nativeEdit: Edit?

        func editableAction(_ id: String) -> Action? {
            guard nativeEdit?.actions.contains(id) == true else { return nil }
            let matches = objects.values.joined().filter(\.available).flatMap { $0.actions ?? [] }.filter { $0.id == id }
            guard matches.count == 1, let action = matches.first, action.available, action.scope != "restriction" else { return nil }
            return action
        }

        func checked() throws -> Self {
            let categories = Set(groups.map(\.id))
            guard available, revision >= 0, categories.count == groups.count,
                  categories.isSuperset(of: [.connectors, .websites, .spaces, .scheduledTasks, .protocols]),
                  objects.count == groups.count, objects["connectors"]?.contains(where: { $0.id == "@browser" }) == true else {
                throw Issue.incompatible
            }
            for group in groups {
                guard let rows = objects[group.id.rawValue], group.count == rows.count,
                      Set(rows.map(\.id)).count == rows.count else { throw Issue.incompatible }
                for item in rows {
                    guard !item.id.isEmpty, !item.name.isEmpty else { throw Issue.incompatible }
                    if group.id == .protocols {
                        guard item.enabled != nil else { throw Issue.incompatible }
                    } else {
                        guard let actions = item.actions, item.custom != nil, Set(actions.map(\.id)).count == actions.count,
                              actions.allSatisfy({ !$0.id.isEmpty && !$0.label.isEmpty && !$0.scope.isEmpty }) else { throw Issue.incompatible }
                    }
                }
            }
            return self
        }
    }

    nonisolated func permissionInventory() async throws -> PermissionInventory {
        guard device?.isEmpty == false else { throw Issue.notPaired }
        let inventory: PermissionInventory = try await get("permissions/@muse?native=1")
        try await verifyAccessScope(permissions: true)
        if let offer = inventory.nativeEdit {
            guard offer.device == device, offer.connection == connection, offer.epoch == epoch else { throw Issue.replaced }
        }
        return try inventory.checked()
    }

    nonisolated enum PermissionChange: Sendable {
        enum Target: String { case connectors, web }
        case defaults(Target, PermissionInventory.Defaults.Rule)
        case action(String, PermissionInventory.Action.Policy)

        func matches(_ rules: PermissionInventory) -> Bool {
            switch self {
            case .defaults(.connectors, let value): rules.defaults.connectors == value
            case .defaults(.web, let value): rules.defaults.web == value
            case .action(let id, let value):
                rules.objects.values.joined().contains { $0.actions?.contains { $0.id == id && $0.policy == value } == true }
            }
        }
    }

    nonisolated enum PermissionOutcome: String, Decodable { case committed, superseded, unconfirmed }
    nonisolated struct PermissionResult: Sendable {
        let rules: PermissionInventory
        let outcome: PermissionOutcome
    }
    private nonisolated struct PermissionProof: Decodable {
        struct Receipt: Decodable { let revision: Int }
        let requestId: UUID
        let revision: Int
        let receipt: Receipt?
        let outcome: PermissionOutcome
        let inputApplied, replayed: Bool?
    }

    nonisolated func owns(_ check: HostRecord.PermissionCheck) -> Bool {
        check.device == device && check.connection == connection && check.epoch == epoch
    }

    @MainActor func changePermission(_ change: PermissionChange, reviewed rules: PermissionInventory,
                                     host: HostRecord, store: HostStore) async throws -> PermissionResult {
        struct Scope: Encodable { let device, connection: String; let epoch: Int }
        struct Submission: Encodable {
            let requestId: String
            let expectedRevision: Int
            let nativeEdit: Scope
            let confirm = true
            let operation: String
            var target, value, id, policy: String?
        }
        guard matchesAccessHost(host), let offer = rules.nativeEdit, offer.device == device, offer.connection == connection,
              offer.epoch == epoch, rules.revision < Int.max else { throw Issue.replaced }
        guard store.selected?.permissionCheck == nil else { throw Issue.unconfirmed }
        guard !change.matches(rules) else { throw Issue.incompatible }
        let check = HostRecord.PermissionCheck(requestId: UUID(), expectedRevision: rules.revision, connection: connection, device: offer.device, epoch: epoch)
        let scope = Scope(device: offer.device, connection: connection, epoch: epoch)
        let request = check.requestId.uuidString.lowercased()
        let submission: Submission
        switch change {
        case .defaults(let target, let value):
            submission = Submission(requestId: request, expectedRevision: rules.revision, nativeEdit: scope,
                                    operation: "default", target: target.rawValue, value: value.rawValue)
        case .action(let id, let policy):
            guard rules.editableAction(id) != nil else { throw Issue.incompatible }
            submission = Submission(requestId: request, expectedRevision: rules.revision, nativeEdit: scope,
                                    operation: "action", id: id, policy: policy.rawValue)
        }
        try Task.checkCancellation()
        try store.replacePermissionCheck(nil, with: check, for: host)
        let proof: PermissionProof
        do {
            proof = try await write("POST", "permissions/@muse", submission)
        } catch let refusal as ComputerAPI.Failure where (400..<500).contains(refusal.status) && refusal.status != 408 {
            try store.replacePermissionCheck(check, with: nil, for: host)
            throw refusal
        }
        guard proof.inputApplied == true, proof.replayed == false, proof.outcome == .committed else { throw Issue.unconfirmed }
        return try await resolve(proof, original: check, change: change, host: host, store: store)
    }

    @MainActor func checkPermission(host: HostRecord, store: HostStore) async throws -> PermissionResult {
        guard matchesAccessHost(host), store.selected?.id == host.id, let check = store.selected?.permissionCheck,
              owns(check) else { throw Issue.replaced }
        let proof: PermissionProof = try await get("permissions/@muse/requests/" + check.requestId.uuidString.lowercased())
        return try await resolve(proof, original: check, change: nil, host: host, store: store)
    }

    @MainActor private func resolve(_ proof: PermissionProof, original check: HostRecord.PermissionCheck, change: PermissionChange?,
                                    host: HostRecord, store: HostStore) async throws -> PermissionResult {
        guard proof.requestId == check.requestId, check.expectedRevision >= 0, check.expectedRevision < Int.max,
              proof.revision >= check.expectedRevision else { throw Issue.unconfirmed }
        let latest = try await permissionInventory()
        guard latest.revision >= proof.revision, store.selected?.id == host.id, store.selected?.permissionCheck == check else {
            throw Issue.unconfirmed
        }
        if proof.outcome == .unconfirmed && proof.receipt == nil { return PermissionResult(rules: latest, outcome: .unconfirmed) }
        guard let saved = proof.receipt?.revision, saved == check.expectedRevision + 1, proof.revision >= saved,
              proof.outcome == (proof.revision == saved ? .committed : .superseded),
              latest.revision > saved || change?.matches(latest) != false else { throw Issue.unconfirmed }
        try store.replacePermissionCheck(check, with: nil, for: host)
        return PermissionResult(rules: latest, outcome: latest.revision == saved ? .committed : .superseded)
    }
}
