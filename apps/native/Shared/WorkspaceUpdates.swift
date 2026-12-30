import Foundation

extension WorkspaceClient {
    nonisolated struct AgentUpdate: Identifiable, Equatable, Sendable {
        enum Delivery: String, Decodable, Sendable {
            case pending, sending, accepted, failed, unknown, inApp = "in_app", suppressed
        }
        let id, title, body, target, tag: String
        let scope: NativeScope
        let createdAt: String
        let saved, occurred: Date
        let readAt: Date?
        let cancelled: Bool
        let delivery: Delivery
        var unread: Bool { readAt == nil && !cancelled }
        func matches(_ other: Self) -> Bool {
            scope == other.scope && id == other.id && createdAt == other.createdAt && target == other.target &&
                title == other.title && body == other.body && tag == other.tag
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

    private nonisolated struct Notice: Decodable, Sendable {
        struct Handoff: Decodable { let status: String }
        let id: String
        let tag: String?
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
            guard UUID(uuidString: id) != nil, let tag, let createdAt, let occurredAt, let targetUrl, targetUrl.hasPrefix("/#/"),
                  let delivery, let status = AgentUpdate.Delivery(rawValue: delivery.status) else { throw Issue.incompatible }
            return try AgentUpdate(id: id, title: text(title), body: text(body), target: targetUrl, tag: tag, scope: scope,
                                   createdAt: createdAt, saved: date(createdAt), occurred: date(occurredAt),
                                   readAt: readAt.map(date), cancelled: cancelledAt.map(date) != nil, delivery: status)
        }
    }

    nonisolated struct ChatEvents: Decodable, Sendable {
        private struct Projection: Decodable {
            let status: String
            let notices: [Notice]?
        }
        private let notices: [Notice]?

        init(from decoder: Decoder) throws {
            do {
                let projection = try Projection(from: decoder)
                notices = projection.status == "ready" ? projection.notices : nil
            } catch is DecodingError {
                notices = nil
            }
        }

        func cards(chat: Int, scope: NativeScope) throws -> [AgentUpdate] {
            guard let notices, notices.count <= 1000 else { throw Issue.incompatible }
            let cards = try notices.map { try $0.update(scope) }
            guard cards.allSatisfy({ $0.chat == chat }), Set(cards.map(\.id)).count == cards.count else { throw Issue.incompatible }
            return cards.sorted { $0.occurred == $1.occurred ? $0.id < $1.id : $0.occurred < $1.occurred }
        }
    }

    nonisolated struct ChatRead: Encodable, Equatable, Sendable {
        let nativeEdit: NativeScope
        let conversationId: Int
        let ids: [String]
    }

    nonisolated struct ChatDisplay: Sendable {
        let chat: Int
        let scope: NativeScope
        let cards: [AgentUpdate]
        let latest: String?
        let results, events: [String]

        func receipt(latest shown: Bool, visible: Set<String>) -> ChatRead? {
            let ids = (shown && latest != nil ? results : []) + events.filter(visible.contains)
            return ids.isEmpty ? nil : ChatRead(nativeEdit: scope, conversationId: chat, ids: ids)
        }
    }

    nonisolated struct ChatSnapshot: Decodable, Sendable {
        let nativeUpdates: NativeScope
        let conversationId, unreadCount, limit: Int
        let available: Bool
        let warning: String?
        let ids: [String]
        let proactiveIds: [String]?

        func presented(in view: Chat) throws -> ChatDisplay {
            guard view.summary.visible, view.summary.id == conversationId else { throw Issue.replaced }
            let cards = try view.proactive?.cards(chat: conversationId, scope: nativeUpdates) ?? []
            let tasks = Set(proactiveIds ?? [])
            let active = Set(cards.filter(\.unread).map(\.id))
            let readable = !view.busy || view.decision != nil
            // A card of work beside the chat is the last thing there (decision 0307), so its notice is read once that has been seen.
            let latest = view.pendingPrompt == nil ? view.background?.last?.id ?? view.requests.last?.body.last(where: { !$0.fromPerson && $0.message != nil })?.id : view.decision?.id
            return ChatDisplay(chat: conversationId, scope: nativeUpdates, cards: cards,
                               latest: readable && view.error == nil ? latest : nil,
                               results: ids.filter { !tasks.contains($0) && !active.contains($0) },
                               events: readable ? ids.filter { tasks.contains($0) && active.contains($0) } : [])
        }
    }

    nonisolated func chatUpdateCounts() async throws -> [Int: Int]? {
        struct Counts: Decodable {
            struct Row: Decodable { let id, unreadCount: Int }
            let nativeUpdates: NativeScope?
            let warning: String?
            let available: Bool
            let unreadCount, limit: Int?
            let conversationCounts: [Row]?
        }
        let page: Counts = try await get("notifications?summary=1&native=1")
        guard let scope = page.nativeUpdates else { return nil }
        try checkScope(scope)
        guard page.available, page.warning == nil, let limit = page.limit, (1...1000).contains(limit),
              let total = page.unreadCount, (0...limit).contains(total), let rows = page.conversationCounts,
              rows.count <= total, Set(rows.map(\.id)).count == rows.count,
              rows.allSatisfy({ (0...9_007_199_254_740_991).contains($0.id) && (1...limit).contains($0.unreadCount) }),
              rows.reduce(0, { $0 + $1.unreadCount }) <= total else { throw Issue.incompatible }
        return Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.unreadCount) })
    }

    nonisolated func chatUpdateSnapshot(_ id: Int) async throws -> ChatSnapshot {
        let page: ChatSnapshot = try await get("notifications?conversationId=\(id)&native=1")
        try checkScope(page.nativeUpdates)
        let all = Set(page.ids), tasks = page.proactiveIds ?? []
        guard page.available, page.warning == nil, page.conversationId == id, (1...1000).contains(page.limit),
              page.unreadCount == page.ids.count, all.count == page.ids.count, all.count <= page.limit,
              all.allSatisfy({ UUID(uuidString: $0) != nil }), Set(tasks).count == tasks.count, all.isSuperset(of: tasks)
        else { throw Issue.incompatible }
        return page
    }

    nonisolated func markChatUpdates(_ receipt: ChatRead) async throws {
        struct Marked: Decodable { let nativeUpdates: NativeScope; let notifications: [Notice] }
        try checkScope(receipt.nativeEdit)
        let reply: Marked = try await write("PUT", "notifications/read", receipt)
        try checkScope(reply.nativeUpdates)
        let rows = try reply.notifications.map { try $0.update(reply.nativeUpdates) }
        guard rows.count == receipt.ids.count, Set(rows.map(\.id)) == Set(receipt.ids),
              rows.allSatisfy({ $0.chat == receipt.conversationId && $0.readAt != nil && !$0.cancelled })
        else { throw Issue.unconfirmed }
    }

    nonisolated func checkChatUpdates(_ receipt: ChatRead) async throws -> Bool {
        try checkScope(receipt.nativeEdit)
        let expected = Set(receipt.ids)
        let matches = try await inboxEntries().entries.compactMap(\.update).filter { expected.contains($0.id) }
        guard matches.count == expected.count, matches.allSatisfy({ $0.chat == receipt.conversationId }) else { throw Issue.unconfirmed }
        return matches.allSatisfy { !$0.unread }
    }

    nonisolated struct ActivityInbox: Sendable {
        let entries: [PanelItem]
        let unreadCount: Int?
    }

    nonisolated func inboxEntries(includingCount: Bool = false) async throws -> ActivityInbox {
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
        guard page.warning == nil, !includingCount || page.available != false else { throw Issue.incompatible }
        if let scope = page.nativeUpdates { try checkScope(scope) }
        if page.nativeUpdates != nil || includingCount && page.unreadCount != nil {
            guard page.available == true, let limit = page.limit, (1...1000).contains(limit), page.notifications.count <= limit,
                  Set(page.notifications.map(\.id)).count == page.notifications.count,
                  page.notifications.lazy.filter({ $0.readAt == nil && $0.cancelledAt == nil }).count == page.unreadCount
            else { throw Issue.incompatible }
        }
        guard let scope = page.nativeUpdates else {
            let entries = try page.notifications.filter { $0.cancelledAt == nil }.map {
                try PanelItem(id: $0.id, title: "\($0.text($0.title))", detail: $0.text($0.body))
            }
            return ActivityInbox(entries: entries, unreadCount: includingCount ? page.unreadCount : nil)
        }
        let entries = try page.notifications.map { notice in
            let update = try notice.update(scope)
            let context: LocalizedStringResource?
            var linkedChat: Int?
            if let chat = update.chat {
                if let source = page.chats?[String(chat)] {
                    if !update.cancelled && source.temporary != true { linkedChat = chat }
                    if source.mainChat == true { context = "Main chat" }
                    else if source.temporary == true { context = "Temporary conversation" }
                    else { context = source.title.isEmpty ? "Untitled" : "\(source.title)" }
                } else { context = "Original chat unavailable" }
            } else { context = nil }
            return PanelItem(id: update.id, title: "\(update.title)", detail: update.body, update: update,
                             sourceTitle: context, linkedChat: linkedChat)
        }
        return ActivityInbox(entries: entries, unreadCount: page.unreadCount)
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
