import Foundation

@main
struct ChatUpdateJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, result, reminder, goal: String
        let brokenProjection: Data
        let chat, other: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        func paired(_ value: String) async throws -> WorkspaceClient {
            let pair = value.split(separator: "=", maxSplits: 1)
            let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
            return try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                     expectedConnection: input.connection)
        }
        let client = try await paired(input.cookie), peer = try await paired(input.peer)
        let counts = try await client.chatUpdateCounts()
        precondition(counts?[input.chat] == 3 && counts?[input.other] == 1)
        let pending = try await client.chatUpdateSnapshot(input.chat)
        let readable: WorkspaceClient.Chat
        do {
            readable = try JSONDecoder().decode(WorkspaceClient.Chat.self, from: input.brokenProjection)
        } catch is DecodingError {
            print("An invalid update blocked the original reply")
            return
        }
        precondition(readable.blocks.contains { $0.message == "The station changed." })
        do {
            _ = try pending.presented(in: readable)
            preconditionFailure("Accepted a malformed projection")
        } catch WorkspaceClient.Issue.incompatible {}
        let other = try await client.chat(input.other)
        do {
            _ = try pending.presented(in: other)
            preconditionFailure("A same-named chat is not the original")
        } catch WorkspaceClient.Issue.replaced {}
        let view = try await client.chat(input.chat)
        let shown = try pending.presented(in: view)
        precondition(Set(shown.cards.map(\.id)) == [input.reminder, input.goal])
        precondition(shown.receipt(latest: false, visible: [input.result]) == nil)
        guard let receipt = shown.receipt(latest: true, visible: [input.reminder, UUID().uuidString]) else {
            throw WorkspaceClient.Issue.incompatible
        }
        precondition(Set(receipt.ids) == [input.result, input.reminder])
        do {
            try await peer.markChatUpdates(receipt)
            preconditionFailure("Another caller used the visible snapshot")
        } catch WorkspaceClient.Issue.replaced {}
        let before = try await client.checkChatUpdates(receipt)
        precondition(!before)
        try await client.markChatUpdates(receipt)
        let checked = try await client.checkChatUpdates(receipt)
        let after = try await peer.chatUpdateCounts()
        precondition(checked && after?[input.chat] == 1 && after?[input.other] == 1)
        print("Only the original reply and visible reminder were read")
    }
}
