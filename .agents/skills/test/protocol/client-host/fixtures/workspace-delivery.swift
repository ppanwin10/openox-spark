import Foundation

@main
struct DeliveryJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection: String
        let chat: Int
        let request: UUID
        let model: WorkspaceClient.Model
        let action: String
        let entry: WorkspaceClient.ChatEntry?
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let parts = input.cookie.split(separator: "=", maxSplits: 1)
        guard HostAddress.isLoopback(input.origin), parts.count == 2,
              let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(parts[0]), .value: String(parts[1])])
        else { throw HostProbeError.wrongHost }
        let api = ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
        let kind: HostRecord.Kind = input.action == "preview" ? .remote : .thisMac
        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection, kind: kind)
        let index = try await client.index()
        guard index.canSend else { throw WorkspaceClient.Issue.incompatible }
        do {
            switch input.action {
            case "entry", "preview":
                guard let entry = input.entry else { throw WorkspaceClient.Issue.incompatible }
                try client.checkEntry(entry, in: index, for: kind)
                if let id = entry.id {
                    let chat = try await client.chat(id)
                    guard !chat.blocks.isEmpty else { throw WorkspaceClient.Issue.incompatible }
                    print("\(entry.main ? "main" : "side"):\(chat.summary.id)")
                } else { print("new") }
            case "send":
                try await client.send("Keep the river path", to: input.chat, model: input.model, requestID: input.request)
                print("accepted")
            case "check":
                try await client.receipt(for: input.request, in: input.chat)
                print("recorded")
            default:
                throw WorkspaceClient.Issue.incompatible
            }
        } catch let error as ComputerAPI.Failure {
            print("HTTP \(error.status)")
        } catch let issue as WorkspaceClient.Issue {
            print(String(describing: issue))
        }
    }
}
