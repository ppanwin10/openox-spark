import Foundation

extension WorkspaceClient {
    nonisolated enum GoalIssue: LocalizedError {
        case changed, refused, unconfirmed, unavailable

        var errorDescription: String? {
            switch self {
            case .changed: String(localized: "This goal changed. Review the latest version before continuing.")
            case .refused: String(localized: "This change wasn’t accepted. Reload the goal before trying again.")
            case .unconfirmed: String(localized: "Couldn’t confirm the change. Reload Goals to check. Nothing was sent again.")
            case .unavailable: String(localized: "Couldn’t check this goal. Your draft hasn’t changed.")
            }
        }
    }

    nonisolated struct GoalEvent: Decodable, Equatable, Sendable {
        enum Kind: String, Decodable { case created, update }
        let at: String
        let kind: Kind
        let headline, detail: String
    }

    nonisolated struct TrackedGoal: Identifiable, Equatable, Sendable {
        let goal: Goal
        let scope: HostRecord.ChatScope
        let updated: Date
        let events: [GoalEvent]
        var id: String { goal.id }
        var rowID: String { "\(goal.id):\(goal.revision)" }
        var path: String { "goals/\(goal.id)" }
        var status: String {
            goal.notes.split(separator: "\n").lazy.reversed().map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .first(where: { !$0.isEmpty }) ?? goal.outcome
        }
        var discussion: String {
            String(localized: "Help me work toward this goal: \(goal.title)\nCompletion criteria: \(goal.outcome)\nGoal ID: \(goal.id)\nRead its current state before proposing a plan or updating progress. Keep evidence separate from assumptions; I will mark completion.")
        }
        var subgoal: String { String(localized: "Add a subgoal to my goal \"\(goal.title)\". Ask me what it should be.") }

        init(_ goal: Goal, scope: HostRecord.ChatScope) throws {
            guard UUID(uuidString: goal.id) != nil, (1...9_007_199_254_740_991).contains(goal.revision),
                  (1...200).contains(goal.title.utf16.count), (1...2_000).contains(goal.outcome.utf16.count),
                  goal.notes.utf16.count <= 8_000, let created = goal.createdAt, let changed = goal.updatedAt,
                  (goal.activity?.count ?? 0) <= 100 else { throw Issue.incompatible }
            for ids in [goal.todoIds ?? [], goal.scheduleIds ?? []] {
                guard ids.count <= 50, Set(ids).count == ids.count, ids.allSatisfy({ UUID(uuidString: $0) != nil }) else { throw Issue.incompatible }
            }
            self.goal = goal
            self.scope = scope
            updated = try Self.date(changed)
            if let activity = goal.activity, !activity.isEmpty {
                events = activity
            } else {
                let lines = goal.notes.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
                events = lines.dropFirst().reversed().map { GoalEvent(at: changed, kind: .update, headline: "", detail: $0) }
                    + [GoalEvent(at: created, kind: .created, headline: "", detail: lines.first ?? "")]
            }
            for event in events { _ = try Self.date(event.at) }
        }

        static func date(_ text: String) throws -> Date {
            try Date.ISO8601FormatStyle(includingFractionalSeconds: text.contains(".")).parse(text)
        }
    }

    nonisolated struct GoalList: Sendable {
        let items: [TrackedGoal]
        func groups(query: String, automatic: Bool, expanded: Bool) -> (tracking: [TrackedGoal], more: Int, completed: [TrackedGoal]) {
            let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
            let matches = needle.isEmpty ? items : items.filter {
                [$0.goal.title, $0.goal.outcome, $0.goal.notes].contains { $0.localizedCaseInsensitiveContains(needle) }
            }
            let rows = automatic ? matches.sorted { $0.updated > $1.updated } : matches
            let tracking = rows.filter { !$0.goal.completed }
            let visible = expanded ? tracking : Array(tracking.prefix(10))
            return (visible, tracking.count - visible.count, rows.filter { $0.goal.completed })
        }
    }

    nonisolated func trackedGoals() async throws -> GoalList {
        struct Listing: Decodable { let available: Bool; let goals: [Goal] }
        guard let scope = chatScope else { throw Issue.notPaired }
        let result: Listing = try await get("goals")
        guard result.available, result.goals.count <= 500, Set(result.goals.map(\.id)).count == result.goals.count,
              try await richDiscovery(.goals) else { throw Issue.incompatible }
        return try GoalList(items: result.goals.map { try TrackedGoal($0, scope: scope) })
    }

    @discardableResult nonisolated func checkedGoal(_ original: TrackedGoal) async throws -> TrackedGoal {
        guard chatScope == original.scope else { throw Issue.replaced }
        let goal: Goal
        do { goal = try await get(original.path) }
        catch let failure as ComputerAPI.Failure where failure.status == 404 { throw GoalIssue.changed }
        guard try await richDiscovery(.goals), goal == original.goal,
              goal.title.utf8.elementsEqual(original.goal.title.utf8), goal.outcome.utf8.elementsEqual(original.goal.outcome.utf8) else {
            throw GoalIssue.changed
        }
        return original
    }

    nonisolated enum GoalChange { case rename(String), complete, delete }

    nonisolated func changeGoal(_ original: TrackedGoal, _ change: GoalChange) async throws -> TrackedGoal? {
        try await checkedGoal(original)
        try Task.checkCancellation()
        let goal = original.goal
        var fields = goal.fields, completed = goal.completed
        switch change {
        case .rename(let title):
            fields.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (1...200).contains(fields.title.utf16.count), fields.title != goal.title else { throw Issue.incompatible }
        case .complete: completed.toggle()
        case .delete:
            try await deleteGoal(goal)
            do {
                let _: Goal = try await get(original.path)
                throw GoalIssue.unconfirmed
            } catch let error as ComputerAPI.Failure where error.status == 404 {
                guard try await richDiscovery(.goals) else { throw GoalIssue.unconfirmed }
                return nil
            }
        }
        let saved = try await updateGoal(goal, fields: fields, completed: completed)
        guard saved.revision == goal.revision + 1, saved.todoIds == goal.todoIds, saved.scheduleIds == goal.scheduleIds,
              saved.activity == goal.activity, saved.title.utf8.elementsEqual(fields.title.utf8) else { throw GoalIssue.unconfirmed }
        return try await checkedGoal(TrackedGoal(saved, scope: original.scope))
    }

    nonisolated struct GoalTask: Identifiable, Equatable, Sendable {
        let id, name, state: String
        let reminder: Bool
        let when: Date?
        let timeZone, summary: String?
        let history: [Run]

        struct Run: Decodable, Equatable, Sendable { let at: Double; let outcome: String }
    }

    nonisolated func goalTasks(_ original: TrackedGoal) async throws -> [GoalTask] {
        struct Reminder: Decodable {
            let id, title: String
            let completed: Bool
            let reminder, dueAt, timeZone: String?
        }
        struct Schedule: Decodable {
            struct Link: Decodable { let id: String }
            struct Recurrence: Decodable {
                let type: String
                let timeZone: String?
                let fireAt: Double?
                let seconds, hour, minute, weekday: Int?

                func description() throws -> String? {
                    switch type {
                    case "once": return nil
                    case "interval":
                        guard let seconds, seconds > 0 else { throw Issue.incompatible }
                        let interval = Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide))
                        return String(localized: "Every \(interval)")
                    case "daily", "weekly":
                        guard let hour, let minute, (0..<24).contains(hour), (0..<60).contains(minute),
                              let timeZone, TimeZone(identifier: timeZone) != nil else { throw Issue.incompatible }
                        let clock = String(format: "%02d:%02d", hour, minute)
                        if type == "daily" { return String(localized: "Daily at \(clock) · \(timeZone)") }
                        guard let weekday, (1...7).contains(weekday) else { throw Issue.incompatible }
                        let name = Calendar.current.weekdaySymbols[weekday - 1]
                        return String(localized: "Every \(name) at \(clock) · \(timeZone)")
                    default: throw Issue.incompatible
                    }
                }
            }
            let id, name, state: String
            let goal: Link?
            let nextFireAt: Double?
            let recurrence: Recurrence
            let runs: [GoalTask.Run]?
        }
        struct Reminders: Decodable { let todos: [Reminder] }
        struct Schedules: Decodable { let schedules: [Schedule] }
        guard chatScope == original.scope else { throw Issue.replaced }
        async let todos: Reminders = get("todos")
        async let schedules: Schedules = get("schedules")
        let (reminders, work) = try await (todos, schedules)
        try await checkedGoal(original)
        let linked = original.goal
        let pending = try (linked.todoIds ?? []).compactMap { id -> GoalTask? in
            guard let row = reminders.todos.first(where: { $0.id == id }), !row.completed, row.reminder == "pending",
                  let due = row.dueAt else { return nil }
            return try GoalTask(id: row.id, name: row.title, state: "pending", reminder: true, when: TrackedGoal.date(due),
                                timeZone: row.timeZone, summary: nil, history: [])
        }
        let active = try work.schedules.compactMap { row -> GoalTask? in
            guard row.goal?.id == original.id || linked.scheduleIds?.contains(row.id) == true,
                  row.state != "completed", row.state != "expired" else { return nil }
            let next = (row.nextFireAt ?? row.recurrence.fireAt).map { Date(timeIntervalSince1970: $0 / 1000) }
            return try GoalTask(id: row.id, name: row.name, state: row.state, reminder: false, when: next,
                                timeZone: row.recurrence.timeZone, summary: row.recurrence.description(), history: row.runs ?? [])
        }
        let tasks = pending + active
        guard Set(tasks.map(\.id)).count == tasks.count, tasks.allSatisfy({ UUID(uuidString: $0.id) != nil }) else { throw Issue.incompatible }
        return tasks
    }
}
