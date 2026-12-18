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
            enum Rule: String, Decodable { case some, ask }
            let connectors, web: Rule
        }
        struct Action: Decodable, Identifiable, Sendable {
            enum Kind: String, Decodable, CaseIterable { case read, write, background }
            enum Policy: String, Decodable { case allow, ask, block }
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
        let inventory: PermissionInventory = try await get("permissions/@muse")
        try await verifyAccessScope(permissions: true)
        return try inventory.checked()
    }
}
