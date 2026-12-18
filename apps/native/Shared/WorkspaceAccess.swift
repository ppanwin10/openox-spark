import Foundation

extension WorkspaceClient {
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
