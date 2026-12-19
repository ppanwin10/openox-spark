import Foundation

@main struct GoalJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, goal, reminder, schedule: String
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
        let client = try await paired(input.cookie), peer = try await paired(input.peer)
        let list = try await client.trackedGoals()
        let groups = list.groups(query: "", automatic: true, expanded: false)
        precondition(groups.tracking.count == 10 && groups.more == 2 && groups.completed.count == 1)
        let all = list.groups(query: "", automatic: false, expanded: true)
        precondition(all.tracking.count == 12 && all.more == 0)
        precondition(list.groups(query: "thursday", automatic: false, expanded: false).tracking.map(\.id) == [input.goal])
        guard let original = all.tracking.first(where: { $0.id == input.goal }) else { throw HostProbeError.wrongHost }
        precondition(original.status == "Thursday evening works for everyone." && original.events.count == 2)
        precondition(original.events.first?.headline == "A date agreed" && original.events.last?.kind == .created)
        precondition(original.discussion.contains(input.goal) && original.discussion.contains(original.goal.outcome))
        precondition(all.tracking.last?.status == "Choose a route")
        let tasks = try await client.goalTasks(original)
        precondition(tasks.map(\.id) == [input.reminder, input.schedule] && tasks.last?.state == "paused")
        guard tasks.last?.when == Date(timeIntervalSince1970: 2_062_116_000), tasks.last?.summary == nil else {
            print("The single scheduled time was missing or repeated as a raw recurrence")
            return
        }
        do {
            _ = try await peer.checkedGoal(original)
            preconditionFailure("Another device used a borrowed selection")
        } catch WorkspaceClient.Issue.replaced {}
        do {
            _ = try await client.changeGoal(original, .rename("Gallery evening"))
            preconditionFailure("A lost response was reported as confirmed")
        } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
        do {
            _ = try await client.changeGoal(original, .complete)
            preconditionFailure("Stale completion changed the record")
        } catch WorkspaceClient.GoalIssue.changed {}
        let fresh = try await peer.trackedGoals()
        guard let renamed = fresh.items.first(where: { $0.id == original.id }) else { throw HostProbeError.wrongHost }
        precondition(renamed.goal.title == "Gallery evening" && renamed.events == original.events)
        guard let completed = try await peer.changeGoal(renamed, .complete), completed.goal.completed,
              let restored = try await peer.changeGoal(completed, .complete), !restored.goal.completed else { throw HostProbeError.wrongHost }
        precondition(restored.goal.revision == original.goal.revision + 3 && restored.events == original.events)
        let removed = try await peer.changeGoal(restored, .delete)
        precondition(removed == nil)
        let current = try await client.trackedGoals()
        precondition(!current.items.contains(where: { $0.id == original.id }))
        print("reviewed")
    }
}
