import Foundation

@main
struct ModelJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, a, b, removed: String
        let disabled: Bool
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
        let client = try await paired(input.cookie), original = try await client.models()
        if input.disabled {
            precondition(original.connections == nil && !original.usageAvailable && !original.choices.isEmpty)
            print("full workspace")
            return
        }
        let peer = try await paired(input.peer)
        guard original.usageAvailable, let rows = original.connections, rows.count == 2,
              let a = rows.first(where: { $0.id == input.a }), let b = rows.first(where: { $0.id == input.b }),
              let other = try await peer.models().connections?.first(where: { $0.id == input.a }) else { throw WorkspaceClient.Issue.incompatible }
        precondition(a.title != b.title && a.label == b.label && a.label == "…1543")
        precondition(a.state == .notChecked && a.canCheck && a.plan == nil)
        do {
            _ = try await peer.renameConnection(a, to: "Wrong caller")
            preconditionFailure("Used another device’s offer")
        } catch WorkspaceClient.Issue.replaced {}
        let first = try await client.renameConnection(a, to: "  Studio  ")
        precondition(first.current == original.current && first.choices.first(where: { $0.connectionId == input.a })!.connection.contains("Studio"))
        do {
            _ = try await peer.renameConnection(other, to: "Old edit")
            preconditionFailure("Overwrote the newer name")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        do {
            _ = try await peer.checkConnectionName(other, to: "Old edit")
            preconditionFailure("Confirmed a different value")
        } catch WorkspaceClient.Issue.unconfirmed {}
        let confirmed = try await peer.checkConnectionName(other, to: "Studio")
        guard let renamed = confirmed.connections?.first(where: { $0.id == input.a }) else { throw WorkspaceClient.Issue.replaced }
        let checked = try await peer.checkConnection(renamed)
        guard let working = checked.connections?.first(where: { $0.id == input.a }), case .working = working.state else {
            throw WorkspaceClient.Issue.incompatible
        }
        precondition(working.plan == "Paid" && checked.connections?.first(where: { $0.id == input.b })?.state == .notChecked)
        for period in WorkspaceClient.UsagePeriod.allCases {
            let report = try await client.modelUsage(period)
            guard report.period == period, let entry = report.connections.first(where: { $0.id == input.a }),
                  let model = entry.models.first, let other = report.connections.first(where: { $0.id == input.b }) else {
                throw WorkspaceClient.Issue.incompatible
            }
            let includesEarlier = period == .all || period == .week || period == .month && Int(report.to.suffix(2))! > 2
            precondition(entry.tokens == (includesEarlier ? 111 : 68) && other.tokens == 78)
            precondition(model.replies == (includesEarlier ? 3 : 2) && model.unreported == 1)
            precondition(model.levels?.first(where: { $0.id == "high" })?.tokens == 68)
            precondition(model.levels?.first(where: { $0.id == "low" })?.tokens == (includesEarlier ? 43 : 0))
            precondition(report.connections.contains(where: { $0.id == input.removed && $0.removed == true }) == (period == .all))
            precondition(report.connections.contains(where: { $0.id == "openrouter" && $0.legacy == true }) == (period == .all))
        }
        print("verified")
    }
}
