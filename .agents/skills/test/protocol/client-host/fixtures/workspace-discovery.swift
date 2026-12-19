import Foundation

@main
struct DiscoveryJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, post, idea, other, words, citation, why, action: String
        let chat: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        func paired(_ value: String) async throws -> WorkspaceClient {
            let pair = value.split(separator: "=", maxSplits: 1)
            guard pair.count == 2, let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/",
                .name: String(pair[0]), .value: String(pair[1])]) else { throw HostProbeError.wrongHost }
            return try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                     expectedConnection: input.connection)
        }
        let client = try await paired(input.cookie)
        if input.action == "unpaired" {
            do {
                _ = try await paired(input.peer)
                preconditionFailure("Revoked device still connected")
            } catch WorkspaceClient.Issue.notPaired {}
            print(input.action)
            return
        }
        let peer = try await paired(input.peer)
        let feed = try await client.discovery(.feed)
        let ideas = try await client.discovery(.ideas, includeHidden: input.action == "restore")
        guard let post = feed.rows.first(where: { $0.id == input.post })?.discovery,
              let other = ideas.rows.first(where: { $0.id == input.other })?.discovery else { throw WorkspaceClient.Issue.incompatible }
        if input.action == "paused" || input.action == "denied" {
            precondition(ideas.rows.count == 1 && other.item.chat == nil)
            print(input.action)
            return
        }
        guard let idea = ideas.rows.first(where: { $0.id == input.idea })?.discovery else { throw WorkspaceClient.Issue.incompatible }
        switch input.action {
        case "review":
            precondition(feed.feedPrompt?.isEmpty == false && post.item.why == input.why)
            precondition(post.item.chat == nil && post.item.discussion.contains(input.citation))
            precondition(other.item.discussion == input.words && other.item.body != input.words)
            let chat = try await client.originalChat(for: idea)
            precondition(chat == input.chat)
            do {
                _ = try await peer.changeDiscovery(post, .love)
                preconditionFailure("Another device used a borrowed review")
            } catch WorkspaceClient.Issue.replaced {}
        case "lost":
            do {
                _ = try await client.changeDiscovery(post, .love)
                preconditionFailure("No receipt arrived")
            } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            let current = try await peer.discovery(.feed)
            precondition(current.rows.first?.discovery?.item.loved == true)
        case "hide":
            let own = try await peer.discovery(.ideas)
            guard let fresh = own.rows.first(where: { $0.id == input.idea })?.discovery else { throw WorkspaceClient.Issue.incompatible }
            let hidden = try await peer.changeDiscovery(fresh, .visibility)
            precondition(hidden.hidden && hidden.revision == 2)
            do {
                _ = try await client.originalChat(for: idea)
                preconditionFailure("Hidden source followed")
            } catch WorkspaceClient.Issue.replaced {}
            do {
                _ = try await client.changeDiscovery(idea, .visibility)
                preconditionFailure("Stale action applied")
            } catch WorkspaceClient.Issue.replaced {}
        case "restore":
            precondition(idea.item.hidden)
            let saved = try await client.changeDiscovery(idea, .visibility)
            precondition(!saved.hidden && saved.revision == 3)
        default: throw WorkspaceClient.Issue.incompatible
        }
        print(input.action)
    }
}
