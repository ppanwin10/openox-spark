import Foundation

@main
struct ApprovalJourney {
    struct Input: Decodable {
        let origin: URL
        let connection, cookie, check: String
        let chat: Int
        let ids: [String]
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        let pair = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
        let client = try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                       expectedConnection: input.connection)
        let index = try await client.index()
        precondition(index.approvalHistory && index.approvalArchive)
        let archived = input.check != "stale"
        if input.check == "invalid" || input.check == "missing" {
            do { _ = try await client.approvalHistory(archived: archived); print("Accepted an invalid source"); return }
            catch WorkspaceClient.Issue.incompatible {}
            catch DecodingError.keyNotFound where input.check == "missing" {}
        } else {
            let first = try await client.approvalHistory(archived: archived)
            if input.check == "empty" {
                precondition(first.records.isEmpty && first.total == 0 && first.cursor == nil)
            } else if input.check == "stale" {
                do { _ = try await client.approvalHistory(after: first, archived: archived); preconditionFailure("Appended a changed history") }
                catch let error as ComputerAPI.Failure where error.status == 409 {}
            } else if input.check == "growing" || input.check == "long" {
                var all = first
                while all.cursor != nil { all = try await client.approvalHistory(after: all, archived: archived) }
                precondition(all.records.count == first.total && all.total == first.total && (input.check == "growing" || all.total > 5_000))
            } else {
                precondition(first.records.count == 30 && first.cursor != nil)
                let all = try await client.approvalHistory(after: first, archived: archived)
                precondition(all.records.map(\.id) == input.ids && all.cursor == nil && all.total == input.ids.count)
                precondition(Set(all.records.map(\.decision)).count == 6 && Set(all.records.map(\.scope)).count == 6)
                guard let chat = all.records.first(where: { $0.conversationId == input.chat }),
                      let page = all.records.first(where: { $0.conversationId == nil }) else { throw WorkspaceClient.Issue.incompatible }
                precondition(page.source == "https://example.org" && chat.source == nil && chat.action == "ox.goal.list")
                precondition(page.context(in: index).chat == nil)
                if input.check == "archived" {
                    precondition(chat.context(in: index).chat == nil)
                    let original = try await client.approvalChat(chat)
                    precondition(original == nil)
                } else {
                    let original = try await client.approvalChat(chat)
                    precondition(original == input.chat && chat.context(in: index).chat == original)
                }
            }
        }
        print(input.check)
    }
}
