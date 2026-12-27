import Foundation

@main
struct UpdateJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, id, later, task, todo, schedule, action: String
        let chat: Int
        let invalid: [String]
        let activity: Activity?
    }

    struct Activity: Decodable {
        let reminders: [String]
        let daily, weekly, watch: String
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
        let client = try await paired(input.cookie)
        if input.action == "totals" {
            for (step, count) in [0, 31, 30, 30].enumerated() {
                let snapshot = try await client.inboxEntries(includingCount: true)
                precondition(snapshot.unreadCount == count)
                if step == 0 { precondition(snapshot.entries.isEmpty) }
                else if step == 3 {
                    precondition(snapshot.entries.count == 31)
                    precondition(snapshot.entries.allSatisfy { $0.linkedChat == nil && $0.update == nil })
                } else {
                    precondition(snapshot.entries.count == 32 && snapshot.entries.filter { $0.update?.cancelled == true }.count == 1)
                }
            }
            let older = try await client.inboxEntries(includingCount: true)
            precondition(older.unreadCount == nil && older.entries.count > 30 && older.entries.allSatisfy { $0.update == nil })
            for _ in 0..<3 {
                do {
                    _ = try await client.inboxEntries(includingCount: true)
                    preconditionFailure("An invalid current total cannot be shown")
                } catch WorkspaceClient.Issue.incompatible {}
            }
            print(input.action)
            return
        }
        let snapshot = try await client.inboxEntries(includingCount: true)
        let list = snapshot.entries
        precondition(list.count == input.invalid.count + 4)
        if let activity = input.activity {
            let index = try await client.index()
            let work = try await client.scheduledTasks(includeReminders: index.proactiveAgent)
            let pending = input.action == "disabled" ? [] : activity.reminders
            precondition(work.filter(\.reminder).map(\.id) == pending)
            precondition(work.count == pending.count + 2)
            precondition(work.first { $0.id == activity.daily }?.group == .daily)
            precondition(work.first { $0.id == activity.weekly }?.group == .weekly)
            precondition(work.filter { !$0.reminder }.allSatisfy { $0.state == "paused" && $0.history.isEmpty })
            // Each can be changed where it is listed.
            precondition(work.allSatisfy(\.changeable))
            let checks = try await client.pageChecks()
            precondition(checks.count == 1 && checks[0].id == activity.watch && !checks[0].enabled)
        }
        if input.action == "disabled" {
            precondition(list.allSatisfy { $0.update == nil && $0.linkedChat == nil })
            precondition(snapshot.unreadCount == list.count)
            print(input.action)
            return
        }
        func entry(_ id: String) throws -> WorkspaceClient.AgentUpdate {
            guard let value = list.first(where: { $0.id == id })?.update else { throw WorkspaceClient.Issue.incompatible }
            return value
        }
        let original = try entry(input.id), task = try entry(input.task)
        let later = try entry(input.later)
        let links = list.compactMap(\.linkedChat)
        precondition(links == (input.action == "removed" ? [] : [input.chat, input.chat]))
        if input.action == "removed" {
            precondition(!original.unread && !later.unread)
            for row in [original, task] {
                do {
                    _ = try await client.updateSource(row)
                    preconditionFailure("Reopened a removed source")
                } catch let error as ComputerAPI.Failure where error.status == 404 {}
            }
        } else {
            let peer = try await paired(input.peer)
            let detail = try await client.updateDetail(original)
            precondition(detail.unread && detail.delivery == .accepted && later.unread)
            let chat = try await client.updateSource(detail)
            let reminder = try await client.updateSource(task)
            let schedules = try await client.updateSource(entry(input.schedule))
            precondition(chat == .chat(input.chat) && reminder == .full("todos/" + input.todo) && schedules == .full("schedules"))
            for id in input.invalid {
                do {
                    _ = try await client.updateSource(entry(id))
                    preconditionFailure("Followed a malformed or unsupported target")
                } catch WorkspaceClient.Issue.incompatible {}
            }
            do {
                _ = try await peer.markUpdate(detail)
                preconditionFailure("Accepted another device's update")
            } catch WorkspaceClient.Issue.replaced {}
            let marked = try await client.markUpdate(detail)
            let checked = try await client.updateDetail(detail)
            precondition(!marked.unread && checked.readAt == marked.readAt && marked.delivery == .accepted)
            let after = try await peer.inboxEntries(includingCount: true)
            precondition(after.unreadCount == snapshot.unreadCount.map { $0 - 1 })
            let other = after.entries
            precondition(other.first(where: { $0.id == input.id })?.update?.readAt == marked.readAt)
            precondition(other.first(where: { $0.id == input.later })?.update?.unread == true)
        }
        print(input.action)
    }
}
