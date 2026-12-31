import Foundation

extension WorkspaceClient.Block.Kind {
    /// What a form asks for. A secret goes to the Host once and isn't kept.
    struct Field: Decodable, Equatable, Identifiable, Sendable {
        let name, label: String
        let secret, optional, multiline: Bool?
        var id: String { name }
    }

    /// A page the agent has open.
    nonisolated struct OpenPage: Decodable, Equatable, Sendable { let id, title, url: String }

    nonisolated struct PhoneCard: Decodable, Equatable, Sendable {
        struct Answer: Decodable, Equatable, Sendable { let action: String; let dueAt, notifications: String? }
        let type: String
        let kind, url, remindAt, text, dueAt: String?
        let entry: Int
        let answer: Answer?
    }

    /// What came when another device's OpenOx joined this computer.
    nonisolated struct CombineCard: Decodable, Equatable, Sendable {
        struct Added: Decodable, Equatable, Sendable { let chats, goals, todos, reminders, keys: Int; let skills: Int? }
        struct Left: Decodable, Equatable, Sendable { let reason: String; let count: Int? }
        struct Away: Decodable, Equatable, Sendable { let asleep: Bool; let messages: Int; let conversation: Int? }
        struct Difference: Decodable, Equatable, Sendable {
            struct Updated: Decodable, Equatable, Sendable { let goals, todos: Int; let chats, skills: Int? }
            struct Chats: Decodable, Equatable, Sendable {
                struct Branch: Decodable, Equatable, Sendable { let title, branch: String; let conversation: Int }
                struct Back: Decodable, Equatable, Sendable { let title: String; let conversation: Int }
                let messages, chats: Int
                let branches: [Branch]
                let back: [Back]
            }
            let updated: Updated
            let since: Double?
            let chats: Chats?
        }
        let `import`, device, deviceKind: String
        let at, undoUntil: Double
        let added: Added
        let review, already, entry: Int
        let notMoved: [Left]
        let kept: [String]
        let agent, agentFrom: String?
        let agentParts: [String]?
        let undone: Bool
        let undoneAt: Double?
        let away: Away?
        let difference: Difference?
    }

    /// A line of the card in this language: the Host's own words for this one card where it gave them.
    func said(_ line: String, _ ui: WorkspaceStrings) -> String {
        translated?[ui.code]?[line] ?? ui.host(line).replacingOccurrences(of: "↩", with: "⏎")
    }

    static let desktop = "desktop", unlock = "unlock"
}

extension WorkspaceClient {
    /// What a card that asks for more than one of its answers gets: what was typed into it, that it is done, or that it isn't wanted.
    nonisolated struct CardReply: Encodable, Sendable {
        let promptId: String
        var answer: String?
        var values: [String: String]?
        var cancel: Bool?
    }

    nonisolated func settle(_ reply: CardReply, in chat: Int) async throws {
        struct Receipt: Decodable { let answered: Bool }
        let receipt: Receipt = try await write("POST", "conversations/\(chat)/respond", reply)
        guard receipt.answered else { throw Issue.replaced }
    }

    nonisolated struct SignIn: Encodable, Sendable {
        var username, password, code, site: String?
        var save: Bool?
    }

    nonisolated func signIn(_ entry: SignIn, page: String) async throws -> String {
        struct Receipt: Decodable { let status: String }
        return try await (write("POST", "pages/\(ComputerAPI.segment(page))/sign-in", entry) as Receipt).status
    }

    /// Where a page is now, for a person about to type a password into it.
    nonisolated func pageHost(_ page: String) async throws -> String? {
        let page = try await openPages(page).page
        return page.url.hasPrefix("http:") || page.url.hasPrefix("https:") ? page.host : nil
    }

    /// A page as it is now, with the others that belong to it.
    nonisolated func openPages(_ page: String) async throws -> (page: LivePage, tabs: [LivePage]) {
        struct Reply: Decodable { let page: LivePage; let related: [LivePage] }
        let reply: Reply = try await get("pages/\(ComputerAPI.segment(page))")
        return (reply.page, reply.related)
    }

    nonisolated struct LivePage: Decodable, Equatable, Identifiable, Sendable {
        let id, title, label, url: String
        var host: String { URL(string: url).flatMap { url in url.host().map { host in url.port.map { "\(host):\($0)" } ?? host } } ?? url }
    }

    nonisolated func pageInput(_ input: BrowserInput, page: String) async throws {
        let _: Anything = try await write("POST", "pages/\(ComputerAPI.segment(page))/input", input)
    }

    nonisolated func answerPhoneCard(_ entry: Int, in chat: Int, action: String) async throws {
        let _: Anything = try await write("POST", "phone/cards/\(chat)/\(entry)", ["action": action])
    }

    nonisolated struct Anything: Decodable, Sendable { init(from decoder: any Decoder) throws {} }

    /// What was waiting when the person stopped the chat comes back to the message box of the first device that shows it.
    nonisolated func takeHeld(in chat: Int) async throws -> [Attachable] {
        struct Reply: Decodable { let items: [Attachable] }
        return try await (write("POST", "conversations/\(chat)/queued/take", [String: String]()) as Reply).items
    }

    nonisolated struct Attachable: Decodable, Sendable { let text: String; let files: [String] }
}
