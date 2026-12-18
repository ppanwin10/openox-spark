import Foundation

extension WorkspaceClient {
    nonisolated struct AgentUpdate: Identifiable, Equatable, Sendable {
        enum Delivery: String, Decodable, Sendable {
            case pending, sending, accepted, failed, unknown, inApp = "in_app", suppressed
        }
        let id, title, body, target: String
        let scope: NativeScope
        let createdAt: String
        let saved, occurred: Date
        let readAt: Date?
        let cancelled: Bool
        let delivery: Delivery
        var unread: Bool { readAt == nil && !cancelled }
        func matches(_ other: Self) -> Bool {
            scope == other.scope && id == other.id && createdAt == other.createdAt && target == other.target &&
                title == other.title && body == other.body
        }
        var chat: Int? {
            guard target.hasPrefix("/#/c/"), let id = Int(target.dropFirst(5)), (0...9_007_199_254_740_991).contains(id),
                  target == "/#/c/\(id)" else { return nil }
            return id
        }
    }

    nonisolated enum UpdateSource: Equatable, Sendable {
        case chat(Int), full(String)
    }

    private nonisolated struct Notice: Decodable {
        struct Handoff: Decodable { let status: String }
        let id: String
        let title, body: [String: String]
        let createdAt, occurredAt, readAt, cancelledAt, targetUrl: String?
        let delivery: Handoff?
        let nativeUpdates: NativeScope?

        func text(_ value: [String: String]) throws -> String {
            let locale = Bundle.main.preferredLocalizations.first ?? "en"
            guard let result = value[locale] ?? value["en"] else { throw Issue.incompatible }
            return result
        }

        func update(_ scope: NativeScope) throws -> AgentUpdate {
            func date(_ text: String) throws -> Date {
                try Date.ISO8601FormatStyle(includingFractionalSeconds: text.contains(".")).parse(text)
            }
            guard UUID(uuidString: id) != nil, let createdAt, let occurredAt, let targetUrl, targetUrl.hasPrefix("/#/"),
                  let delivery, let status = AgentUpdate.Delivery(rawValue: delivery.status) else { throw Issue.incompatible }
            return try AgentUpdate(id: id, title: text(title), body: text(body), target: targetUrl, scope: scope,
                                   createdAt: createdAt, saved: date(createdAt), occurred: date(occurredAt),
                                   readAt: readAt.map(date), cancelled: cancelledAt.map(date) != nil, delivery: status)
        }
    }

    nonisolated func inboxEntries() async throws -> [PanelItem] {
        struct Inbox: Decodable {
            struct Chat: Decodable { let title: String; let mainChat, temporary: Bool? }
            let notifications: [Notice]
            let available: Bool?
            let warning: String?
            let limit, unreadCount: Int?
            let nativeUpdates: NativeScope?
            let chats: [String: Chat]?
        }
        let page: Inbox = try await get("notifications?native=1")
        guard page.warning == nil else { throw Issue.incompatible }
        guard let scope = page.nativeUpdates else {
            return try page.notifications.filter { $0.cancelledAt == nil }.map {
                try PanelItem(id: $0.id, title: $0.text($0.title), detail: $0.text($0.body))
            }
        }
        try checkScope(scope)
        guard page.available == true, let limit = page.limit, (1...1000).contains(limit), page.notifications.count <= limit,
              Set(page.notifications.map(\.id)).count == page.notifications.count else { throw Issue.incompatible }
        let entries = try page.notifications.map { notice in
            let update = try notice.update(scope)
            let context: String?
            if let chat = update.chat {
                if let source = page.chats?[String(chat)] {
                    if source.mainChat == true { context = String(localized: "Main chat") }
                    else if source.temporary == true { context = String(localized: "Temporary conversation") }
                    else { context = source.title.isEmpty ? String(localized: "Untitled") : source.title }
                } else { context = String(localized: "Original chat unavailable") }
            } else { context = nil }
            return PanelItem(id: update.id, title: update.title, detail: update.body, update: update, sourceTitle: context)
        }
        guard entries.filter({ $0.update?.unread == true }).count == page.unreadCount else { throw Issue.incompatible }
        return entries
    }

    private nonisolated func verifiedUpdate(_ notice: Notice, original: AgentUpdate) throws -> AgentUpdate {
        guard notice.nativeUpdates == original.scope else { throw Issue.replaced }
        let current = try notice.update(original.scope)
        guard current.matches(original) else { throw Issue.replaced }
        return current
    }

    nonisolated func updateDetail(_ original: AgentUpdate) async throws -> AgentUpdate {
        try checkScope(original.scope)
        let notice: Notice = try await get("notifications/\(ComputerAPI.segment(original.id))?native=1")
        return try verifiedUpdate(notice, original: original)
    }

    nonisolated func markUpdate(_ original: AgentUpdate) async throws -> AgentUpdate {
        struct Read: Encodable {
            let nativeEdit: NativeScope
            let expectedTarget, expectedCreatedAt: String
        }
        try checkScope(original.scope)
        guard original.unread else { throw Issue.incompatible }
        let input = Read(nativeEdit: original.scope, expectedTarget: original.target, expectedCreatedAt: original.createdAt)
        let reply: Notice = try await write("PUT", "notifications/\(ComputerAPI.segment(original.id))/read", input)
        let read = try verifiedUpdate(reply, original: original)
        guard read.readAt != nil, !read.cancelled else { throw Issue.unconfirmed }
        return read
    }

    nonisolated func updateSource(_ original: AgentUpdate) async throws -> UpdateSource {
        let update = try await updateDetail(original)
        guard !update.cancelled else { throw Issue.incompatible }
        if let chat = update.chat {
            struct View: Decodable { let summary: Summary }
            let result: View = try await get("conversations/\(chat)")
            guard result.summary.id == chat else { throw Issue.replaced }
            return result.summary.visible ? .chat(chat) : .full("c/\(chat)")
        }
        if update.target == "/#/schedules" {
            struct List: Decodable { let total: Int }
            let list: List = try await get("schedules?summary=1")
            guard list.total >= 0 else { throw Issue.incompatible }
            return .full("schedules")
        }
        let id = String(update.target.split(separator: "/").last ?? "")
        guard UUID(uuidString: id) != nil else { throw Issue.incompatible }
        let todo = update.target == "/#/todos/\(id)"
        guard todo || update.target == "/#/automations/\(id)" else { throw Issue.incompatible }
        struct Item: Decodable { let id: String }
        let item: Item = try await get((todo ? "todos/" : "watches/") + id)
        guard item.id == id else { throw Issue.replaced }
        return .full((todo ? "todos/" : "activity/watches/") + id)
    }
}
