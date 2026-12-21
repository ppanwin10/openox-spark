import Foundation

@main
struct ServiceJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, domain: String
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
        let phone = try await paired(input.cookie), mac = try await paired(input.peer)
        let index = try await phone.index()
        guard index.nativeChatServices else { throw WorkspaceClient.Issue.incompatible }
        let draft = try await phone.chatServices(in: nil)
        guard let staged = draft.first(where: { $0.domain == input.domain }) else { throw WorkspaceClient.Issue.incompatible }
        let bound = try await phone.bindServices([staged], to: input.chat)
        precondition(bound.count == 1 && bound[0].conversation == input.chat && bound[0].identity == staged.identity)
        do {
            _ = try await mac.bindServices([staged], to: input.chat)
            preconditionFailure("Bound a borrowed draft to another device")
        } catch WorkspaceClient.Issue.replaced {}
        let list = try await phone.chatServices(in: input.chat)
        let suggestions = WorkspaceClient.ChatService.suggestions(list, matching: "")
        precondition(suggestions.count == 40 && suggestions.first?.domain == input.domain)
        precondition(WorkspaceClient.ChatService.mention(in: "contact@example.org") == nil)
        precondition(WorkspaceClient.ChatService.mention(in: "门票@Wiki") == "Wiki")
        guard let chosen = WorkspaceClient.ChatService.suggestions(list, matching: "EN.WIKIPEDIA.ORG").first,
              chosen.domain == input.domain, !chosen.attached else { throw WorkspaceClient.Issue.incompatible }
        do {
            _ = try await mac.setService(chosen, attached: true, in: input.chat)
            preconditionFailure("Used a different caller’s selection")
        } catch WorkspaceClient.Issue.replaced {}
        do {
            _ = try await phone.setService(chosen, attached: true, in: input.other)
            preconditionFailure("Used another chat’s selection")
        } catch WorkspaceClient.Issue.incompatible {}
        let attached = try await phone.setService(chosen, attached: true, in: input.chat)
        precondition(attached.map(\.domain) == [input.domain])
        do {
            _ = try await phone.bindServices([staged], to: input.chat)
            preconditionFailure("Bound a draft to a conversation that already had services")
        } catch WorkspaceClient.Issue.incompatible {}
        let peer = try await mac.chatServices(in: input.chat)
        precondition(WorkspaceClient.ChatService.suggestions(peer, matching: input.domain).isEmpty)
        let other = try await mac.chatServices(in: input.other, attachedOnly: true)
        precondition(other.isEmpty)
        guard let copy = peer.first(where: { $0.domain == input.domain && $0.attached }) else { throw WorkspaceClient.Issue.unconfirmed }
        let removed = try await mac.setService(copy, attached: false, in: input.chat)
        precondition(removed.isEmpty)
        do {
            _ = try await phone.setService(attached[0], attached: false, in: input.chat)
            preconditionFailure("Repeated a removal after a peer changed the chat")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        let last = try await phone.chatServices(in: input.chat)
        guard let fresh = last.first(where: { $0.domain == input.domain && $0.saved && !$0.attached }) else {
            throw WorkspaceClient.Issue.unconfirmed
        }
        _ = try await phone.setService(fresh, attached: true, in: input.chat)
        print("attached")
    }
}
