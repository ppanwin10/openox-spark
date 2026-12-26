import Foundation

extension WorkspaceClient {
    nonisolated enum GoalIssue: WorkspaceLocalizedError {
        case changed, refused, unconfirmed, unavailable

        var resource: LocalizedStringResource {
            switch self {
            case .changed: "This goal changed. Review the latest version before continuing."
            case .refused: "This change wasn’t accepted. Reload the goal before trying again."
            case .unconfirmed: "Couldn’t confirm the change. Reload Goals to check. Nothing was sent again."
            case .unavailable: "Couldn’t check this goal. Your draft hasn’t changed."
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
        var discussion: String { discussion(.system) }
        func discussion(_ ui: WorkspaceStrings) -> String {
            ui("Help me work toward this goal: \(goal.title)\nCompletion criteria: \(goal.outcome)\nGoal ID: \(goal.id)\nRead its current state before proposing a plan or updating progress. Keep evidence separate from assumptions; I will mark completion.")
        }
        func subgoal(_ ui: WorkspaceStrings) -> String { ui("Add a subgoal to my goal \"\(goal.title)\". Ask me what it should be.") }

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

    nonisolated struct ScheduledTask: Identifiable, Equatable, Sendable {
        enum Group: CaseIterable, Sendable { case reminders, daily, weekly }
        enum Recurrence: Equatable, Sendable {
            case interval(Int)
            case wallTime(Date, TimeZone, weekday: Int?)

            func description(_ ui: WorkspaceStrings) -> String {
                switch self {
                case .interval(let seconds):
                    let interval = Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide).locale(ui.formatLocale))
                    return ui("Every \(interval)")
                case .wallTime(let time, let zone, let weekday):
                    let clock = time.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: .gmt))
                    let zoneName = ScheduledTask.zoneName(zone)
                    guard let weekday else { return ui("Daily at \(clock) · \(zoneName)") }
                    var calendar = Calendar.current
                    calendar.locale = ui.formatLocale
                    let name = calendar.weekdaySymbols[weekday - 1]
                    return ui("Every \(name) at \(clock) · \(zoneName)")
                }
            }
        }

        let id, name, state: String
        let reminder: Bool
        let group: Group
        let when: Date?
        let timeZone: String?
        let summary: Recurrence?
        let history: [Run]
        var authorization: Authorization?

        struct Authorization: Decodable, Equatable, Sendable {
            let description: String
            let revokedAt: Double?
        }

        static func zoneName(_ zone: TimeZone) -> String {
            zone.localizedName(for: .shortGeneric, locale: .current) ?? zone.identifier
        }

        struct Run: Decodable, Equatable, Sendable {
            let at: Double
            let outcome: String
            let asleepAt: Double?
            var note: String?
        }
    }

    nonisolated func revokeTask(_ task: ScheduledTask) async throws {
        guard !task.reminder, UUID(uuidString: task.id) != nil, let grant = task.authorization, grant.revokedAt == nil else { throw Issue.replaced }
        struct Receipt: Decodable { let id: String; let revoked: Bool }
        let receipt: Receipt = try await write("DELETE", "schedules/\(task.id)/authorization", [String: String]())
        guard receipt.id == task.id, receipt.revoked else { throw Issue.unconfirmed }
    }

    nonisolated func goalTasks(_ original: TrackedGoal) async throws -> [ScheduledTask] {
        guard chatScope == original.scope else { throw Issue.replaced }
        let tasks = try await scheduledTasks(includeReminders: true, linked: original.goal)
        try await checkedGoal(original)
        return tasks
    }

    nonisolated func scheduledTasks(includeReminders: Bool, linked: Goal? = nil) async throws -> [ScheduledTask] {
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

                func checked() throws -> ScheduledTask.Recurrence? {
                    switch type {
                    case "once":
                        guard fireAt != nil else { throw Issue.incompatible }
                        return nil
                    case "interval":
                        guard let seconds, seconds > 0 else { throw Issue.incompatible }
                        return .interval(seconds)
                    case "daily", "weekly":
                        guard let hour, let minute, (0..<24).contains(hour), (0..<60).contains(minute),
                              let timeZone, let zone = TimeZone(identifier: timeZone) else { throw Issue.incompatible }
                        let wallTime = Date(timeIntervalSince1970: TimeInterval((hour * 60 + minute) * 60))
                        if type == "daily" { return .wallTime(wallTime, zone, weekday: nil) }
                        guard let weekday, (1...7).contains(weekday) else { throw Issue.incompatible }
                        return .wallTime(wallTime, zone, weekday: weekday)
                    default: throw Issue.incompatible
                    }
                }
            }
            let id, name, state: String
            let goal: Link?
            let nextFireAt: Double?
            let recurrence: Recurrence
            let runs: [ScheduledTask.Run]?
            let lastRunAt: Double?
            let lastOutcome: String?
            let authorization: ScheduledTask.Authorization?

            var group: ScheduledTask.Group {
                if recurrence.type == "once" { return .reminders }
                if recurrence.type == "weekly" || recurrence.type == "interval" && (recurrence.seconds ?? 0) > 86_400 { return .weekly }
                return .daily
            }
        }
        struct Reminders: Decodable { let todos: [Reminder]; let warning: String? }
        struct Schedules: Decodable { let schedules: [Schedule] }
        async let schedules: Schedules = get("schedules")
        var tasks: [ScheduledTask] = []
        if includeReminders {
            let reminders: Reminders = try await get("todos")
            guard reminders.warning == nil, reminders.todos.count <= 500 else { throw Issue.incompatible }
            let rows = if let linked {
                (linked.todoIds ?? []).compactMap { id in reminders.todos.first { $0.id == id } }
            } else { reminders.todos }
            for row in rows where !row.completed && row.reminder == "pending" {
                guard let due = row.dueAt, let zone = row.timeZone, TimeZone(identifier: zone) != nil else { throw Issue.incompatible }
                tasks.append(try ScheduledTask(id: row.id, name: row.title, state: "pending", reminder: true, group: .reminders,
                                               when: TrackedGoal.date(due), timeZone: zone, summary: nil, history: []))
            }
            if linked == nil { tasks.sort { ($0.when ?? .distantFuture) < ($1.when ?? .distantFuture) } }
        }
        let work = try await schedules
        guard work.schedules.count <= 100 else { throw Issue.incompatible }
        for row in work.schedules {
            if let linked {
                guard row.goal?.id == linked.id || linked.scheduleIds?.contains(row.id) == true,
                      row.state != "completed", row.state != "expired" else { continue }
            }
            var runs = row.runs ?? []
            if runs.isEmpty, let at = row.lastRunAt, let outcome = row.lastOutcome {
                runs = [.init(at: at, outcome: outcome, asleepAt: nil)]
            }
            guard ["active", "running", "paused", "completed", "expired"].contains(row.state), runs.count <= 20 else {
                throw Issue.incompatible
            }
            let next = (row.nextFireAt ?? row.recurrence.fireAt).map { Date(timeIntervalSince1970: $0 / 1000) }
            tasks.append(try ScheduledTask(id: row.id, name: row.name, state: row.state, reminder: false, group: row.group, when: next,
                                           timeZone: row.recurrence.timeZone, summary: row.recurrence.checked(), history: runs, authorization: row.authorization))
        }
        guard Set(tasks.map(\.id)).count == tasks.count, tasks.allSatisfy({ UUID(uuidString: $0.id) != nil }) else { throw Issue.incompatible }
        return tasks
    }
}
