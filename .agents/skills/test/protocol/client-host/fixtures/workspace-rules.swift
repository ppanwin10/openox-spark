import Foundation

@main
struct RuleJourney {
    struct Input: Decodable {
        let step, cookie, connection: String
        let origin: URL
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let directory = HostStore.directory
        guard HostAddress.isLoopback(input.origin), directory.lastPathComponent == "rule-state",
              directory.deletingLastPathComponent().lastPathComponent.hasPrefix("native-rules-") else { throw HostProbeError.wrongHost }
        let parts = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(parts[0]), .value: String(parts[1])])!
        let api = ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        if input.step == "storage" {
            HostStore().upsert(origin: input.origin, name: "Review Host", kind: .remote, connectionID: input.connection)
        }
        let store = HostStore()
        guard let host = store.selected, host.origin == input.origin else { throw HostProbeError.wrongHost }
        let rules = try await client.permissionInventory()
        switch input.step {
        case "storage":
            let file = directory.appending(path: "hosts.json"), saved = directory.appending(path: "saved.json")
            try FileManager.default.moveItem(at: file, to: saved)
            try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
            do {
                _ = try await client.changePermission(.defaults(.web, .ask), reviewed: rules, host: host, store: store)
                preconditionFailure("Submitted without saving recovery information")
            } catch is CocoaError {}
            precondition(store.selected?.permissionCheck == nil)
            try FileManager.default.removeItem(at: file)
            try FileManager.default.moveItem(at: saved, to: file)
        case "default-and-conflict":
            let saved = try await client.changePermission(.defaults(.web, .ask), reviewed: rules, host: host, store: store)
            precondition(saved.outcome == .committed && saved.rules.defaults.web == .ask)
            do {
                _ = try await client.changePermission(.defaults(.connectors, .ask), reviewed: rules, host: host, store: store)
                preconditionFailure("Overwrote a peer revision")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            precondition(HostStore().selected?.permissionCheck == nil)
        case "lost-action", "lost-default":
            let change: WorkspaceClient.PermissionChange = input.step == "lost-action"
                ? .action("ox.web.browser.upload", .block) : .defaults(.connectors, .ask)
            do {
                _ = try await client.changePermission(change, reviewed: rules, host: host, store: store)
                preconditionFailure("A lost reply became success")
            } catch let error as ComputerAPI.Failure where error.status == 503 {}
            guard let check = HostStore().selected?.permissionCheck else { throw WorkspaceClient.Issue.unconfirmed }
            precondition(check.expectedRevision == rules.revision && check.device == client.device)
            do {
                _ = try await client.changePermission(change, reviewed: rules, host: host, store: store)
                preconditionFailure("Replayed the unverified change")
            } catch WorkspaceClient.Issue.unconfirmed {}
        case "wrong-caller":
            do {
                _ = try await client.checkPermission(host: host, store: store)
                preconditionFailure("Checked another caller’s receipt")
            } catch WorkspaceClient.Issue.replaced {}
            precondition(HostStore().selected?.permissionCheck != nil)
        case "lookup-failed":
            guard let saved = host.permissionCheck else { throw WorkspaceClient.Issue.unconfirmed }
            do {
                _ = try await client.checkPermission(host: host, store: store)
                preconditionFailure("An unavailable result was treated as a receipt")
            } catch let error as ComputerAPI.Failure where error.status == 503 {}
            precondition(HostStore().selected?.permissionCheck == saved)
        case "verified", "unconfirmed", "superseded":
            let result = try await client.checkPermission(host: host, store: store)
            switch input.step {
            case "verified":
                precondition(result.outcome == .committed)
                let browser = result.rules.objects["connectors"]?.first { $0.id == "@browser" }
                precondition(browser?.actions?.first { $0.id == "ox.web.browser.upload" }?.policy == .block)
            case "unconfirmed":
                precondition(result.outcome == .unconfirmed && result.rules.defaults.connectors == .some)
                precondition(HostStore().selected?.permissionCheck == host.permissionCheck)
                try store.replacePermissionCheck(host.permissionCheck, with: nil, for: host)
            default:
                precondition(result.outcome == .superseded && result.rules.defaults.connectors == .ask)
            }
            precondition(HostStore().selected?.permissionCheck == nil)
        default: throw WorkspaceClient.Issue.incompatible
        }
        print(input.step)
    }
}
