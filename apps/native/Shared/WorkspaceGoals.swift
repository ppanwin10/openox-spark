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
                    if seconds == 86_400 { return ui("Every day") }
                    if seconds % 86_400 == 0 { return ui("Every \(seconds / 86_400) days") }
                    if seconds % 3_600 == 0 { return ui("Every \(seconds / 3_600) h") }
                    if seconds % 60 == 0 { return ui("Every \(seconds / 60) min") }
                    return ui("Every \(seconds) s")
                case .wallTime(_, let zone, let weekday):
                    let time = zone.identifier == TimeZone.current.identifier ? clock(ui) : "\(clock(ui)) (\(zone.identifier))"
                    guard let weekday else { return ui("Every day at \(time)") }
                    var calendar = Calendar.current
                    calendar.locale = ui.formatLocale
                    return ui("\(calendar.shortWeekdaySymbols[weekday - 1]) at \(time)")
                }
            }

            func clock(_ ui: WorkspaceStrings) -> String {
                guard case .wallTime(let time, _, _) = self else { return "" }
                let text = time.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: ui.formatLocale, timeZone: .gmt))
                return ui.code == "zh-Hans" && text.hasPrefix("0") ? String(text.dropFirst()) : text
            }
        }

        /// Decision 0295: the lists show what is live; a paused or ended task is history.
        enum Phase: String, Decodable, Sendable { case live, paused, ended }

        let id, name, state: String
        let reminder: Bool
        let group: Group
        let when: Date?
        let timeZone: String?
        let summary: Recurrence?
        let history: [Run]
        var authorization: Authorization?
        var phase = Phase.live
        var endedAt, until: Date?
        /// It ends when what it waits for happens.
        var waits = false
        /// Decision 0308: it only waits until the computer is free.
        var waitsForComputer = false
        /// What is in its way, and the step it does without asking once that happens.
        var blocked: String?
        var asked: Asked?
        var outcome: String?
        var ran = false
        /// The chat of its last run.
        var lastChat: Int?
        /// A reminder's own, for changing it.
        var revision: Int?
        /// The person changes its words and times. A Goal's check and a Space's update are changed where they belong.
        var changeable = true
        /// What it does, and what it waits for.
        var prompt, condition: String?
        /// Why its last run failed.
        var failure: String?
        /// When it runs by itself next; one that waits for a day that is gone has none.
        var fires: Date?
        var check: AppCheck?
        var follows: Following?

        /// What it saw of an app the last time it looked.
        struct AppCheck: Decodable, Equatable, Sendable {
            let at: Double
            let status: String
            let unlockedByHost: Bool?
        }

        /// The one step it does without asking.
        struct Asked: Decodable, Equatable, Sendable { let app, key: String }

        /// A Goal's daily check: the goal, the model it is bound to, and what the last one found.
        struct Following: Equatable, Sendable {
            let goal, provider, model, timeZone: String
            let available: Bool
            let requests, seconds: Int?
            let found: String?
            let at: Date?
        }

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
            var result, because, becauseZh: String?
            var times: Int?
            var said: String?
            var told: Bool?
        }
    }

    /// Pauses or resumes a task the person looks at. It takes effect at once, a check under way included.
    nonisolated func setTask(_ task: ScheduledTask, enabled: Bool) async throws {
        struct Row: Decodable { let id, state: String }
        guard !task.reminder, task.phase != .ended else { throw Issue.replaced }
        let row: Row = try await write("PUT", "schedules/\(task.id)", ["enabled": enabled])
        guard row.id == task.id, ["active", "running"].contains(row.state) == enabled else { throw Issue.unconfirmed }
    }

    nonisolated func deleteTask(_ task: ScheduledTask) async throws {
        struct Receipt: Decodable { let deleted: Bool }
        let receipt: Receipt
        if task.reminder {
            guard let revision = task.revision else { throw Issue.replaced }
            receipt = try await write("DELETE", "todos/\(task.id)", ["expectedRevision": revision])
        } else { receipt = try await write("DELETE", "schedules/\(task.id)", [String: String]()) }
        guard receipt.deleted else { throw Issue.unconfirmed }
    }

    /// Decision 0296: what the agent keeps an eye on by itself. It isn't a task; its record is in History.
    nonisolated struct FollowUp: Decodable, Identifiable, Equatable, Sendable {
        /// Decision 0300: `result`: met, not_met or unknown, and why nobody could see it, from the Host in both languages. Looks in a row that saw nothing for the same reason are one, from `since`.
        struct Look: Decodable, Equatable, Sendable {
            let at: Double
            let outcome: String
            let note, result, because, becauseZh: String?
            let since: Double?
            let times: Int?
            /// Decision 0307: what the last step told the person, or that they weren't told.
            let said: String?
            let told: Bool?
        }
        let id, name, lookFor: String
        let watching: Bool
        let startedAt: Double
        let until, endedAt, lastLookAt: Double?
        let looks: [Look]
        let conversationId: Int?
    }

    nonisolated func stopFollowUp(_ row: FollowUp) async throws {
        struct Row: Decodable { let id: String; let state: String }
        let answer: Row = try await write("PUT", "schedules/\(row.id)", ["enabled": false])
        guard answer.id == row.id, answer.state != "active", answer.state != "running" else { throw Issue.unconfirmed }
    }

    /// `warning`: the reminders couldn't be read; the scheduled tasks are there all the same.
    nonisolated struct AgentWork: Sendable { let tasks: [ScheduledTask]; let followUps: [FollowUp]; var warning: (any Error)? }

    nonisolated struct Sleep: Decodable, Equatable, Sendable {
        enum Reason: String, Decodable { case lid, idle, user, battery }
        let from, to: Date
        let reason: Reason?

        private enum Key: CodingKey { case from, to, reason }
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: Key.self)
            from = try TrackedGoal.date(values.decode(String.self, forKey: .from))
            to = try TrackedGoal.date(values.decode(String.self, forKey: .to))
            reason = try values.decodeIfPresent(Reason.self, forKey: .reason)
        }
    }

    /// Decision 0080: whether the computer that runs the scheduled work keeps working by itself.
    nonisolated struct Readiness: Decodable, Equatable, Sendable {
        enum Kind: String, Decodable { case laptop, desktop }
        enum Label: String, Decodable { case notChecked, pauses, wontRestart, alwaysOn }
        enum Reason: String, Decodable { case battery, keepAwakeOff, keepAwakeNotHeld, lid, approval, loginItem, autoStart }
        struct Check: Decodable, Equatable, Identifiable {
            enum Name: String, Decodable { case login, power, awake, lid, away }
            let id: Name
            let ok: Bool
            let approval: Bool?
        }
        let computer: String
        let kind: Kind?
        let label: Label
        let reason: Reason?
        let rows: [Check]
        let keepAwake: Bool
        let lastSleep: Sleep?
    }

    nonisolated func readiness() async throws -> Readiness { try await get("computer/readiness") }

    /// What the agent did with the computer, latest first.
    nonisolated struct ComputerActivity: Decodable, Sendable {
        struct Work: Decodable, Sendable {
            enum State: String, Decodable, Sendable { case working, paused, stopped }
            let conversation: Int
            let chat: String
            let mainChat: Bool?
            let state: State
        }
        struct Action: Decodable, Sendable {
            struct App: Decodable, Sendable { let name: String }
            let conversation: Int
            let chat, at, action: String
            let mainChat: Bool?
            let app: App?
        }
        let name: String
        let task: Work?
        let actions: [Action]
    }

    nonisolated func computerActivity() async throws -> ComputerActivity { try await get("computer/agent") }

    nonisolated func goalTasks(_ original: TrackedGoal) async throws -> [ScheduledTask] {
        guard chatScope == original.scope else { throw Issue.replaced }
        let tasks = try await scheduledTasks(includeReminders: true, linked: original.goal)
        try await checkedGoal(original)
        return tasks
    }

    nonisolated func scheduledTasks(includeReminders: Bool, linked: Goal? = nil) async throws -> [ScheduledTask] {
        try await agentWork(includeReminders: includeReminders, linked: linked).tasks
    }

    nonisolated func agentWork(includeReminders: Bool, linked: Goal? = nil) async throws -> AgentWork {
        struct Reminder: Decodable {
            let id, title: String
            let completed: Bool
            let reminder, dueAt, timeZone: String?
            let revision: Int?
        }
        struct Schedule: Decodable {
            struct Link: Decodable {
                struct Model: Decodable { let provider, modelId: String }
                let id: String
                let model: Model?
                let timeZone: String?
            }
            struct Wait: Decodable {
                struct Unseen: Decodable { let why: String }
                let blocked: String?
                let unseen: Unseen?
                let desktopCheck: ScheduledTask.AppCheck?
                let asked: ScheduledTask.Asked?
            }
            struct Report: Decodable { let outcome, at: String }
            struct Limits: Decodable { let requests, milliseconds: Int }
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
            let prompt, condition: String?
            let goal, space: Link?
            let nextFireAt: Double?
            let recurrence: Recurrence
            let runs: [ScheduledTask.Run]?
            let lastRunAt: Double?
            let lastOutcome: String?
            let conversationId: Int?
            let authorization: ScheduledTask.Authorization?
            let phase: ScheduledTask.Phase?
            let endedAt, deadline: Double?
            let followThrough: Wait?
            let waitsForComputer: Bool?
            let lastError: String?
            let lastReport: Report?
            let limits: Limits?
            let modelAvailable: Bool?

            var follows: ScheduledTask.Following? {
                guard let goal, let model = goal.model, let zone = goal.timeZone else { return nil }
                let report = state != "running" && lastOutcome == "succeeded" ? lastReport : nil
                return .init(goal: goal.id, provider: model.provider, model: model.modelId, timeZone: zone, available: modelAvailable != false,
                             requests: limits?.requests, seconds: limits.map { $0.milliseconds / 1_000 }, found: report?.outcome, at: report.flatMap { try? TrackedGoal.date($0.at) })
            }

            /// A Host from before the phase says only the state.
            var standing: ScheduledTask.Phase {
                phase ?? (["active", "running"].contains(state) ? .live : state == "paused" && authorization?.revokedAt == nil ? .paused : .ended)
            }

            var group: ScheduledTask.Group {
                if recurrence.type == "once" { return .reminders }
                if recurrence.type == "weekly" || recurrence.type == "interval" && (recurrence.seconds ?? 0) > 86_400 { return .weekly }
                return .daily
            }
        }
        struct Reminders: Decodable { let todos: [Reminder]; let warning: String? }
        struct Schedules: Decodable { let schedules: [Schedule]; let followUps: [FollowUp]? }
        func pending() async throws -> [ScheduledTask] {
            let reminders: Reminders = try await get("todos")
            if let warning = reminders.warning { throw ComputerAPI.Failure(status: 422, code: nil, message: warning, reach: nil) }
            guard reminders.todos.count <= 500 else { throw Issue.incompatible }
            let rows = if let linked {
                (linked.todoIds ?? []).compactMap { id in reminders.todos.first { $0.id == id } }
            } else { reminders.todos }
            let tasks = try rows.filter { !$0.completed && $0.reminder == "pending" }.map { row in
                guard let due = row.dueAt, let zone = row.timeZone, TimeZone(identifier: zone) != nil else { throw Issue.incompatible }
                return try ScheduledTask(id: row.id, name: row.title, state: "pending", reminder: true, group: .reminders,
                                         when: TrackedGoal.date(due), timeZone: zone, summary: nil, history: [], revision: row.revision)
            }
            return linked == nil ? tasks.sorted { ($0.when ?? .distantFuture) < ($1.when ?? .distantFuture) } : tasks
        }
        async let schedules: Schedules = get("schedules")
        var tasks: [ScheduledTask] = [], warning: (any Error)?
        if includeReminders {
            do { tasks = try await pending() }
            catch {
                if linked != nil || Task.isCancelled { throw error }
                warning = error
            }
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
                                           timeZone: row.recurrence.timeZone, summary: row.recurrence.checked(), history: runs, authorization: row.authorization,
                                           phase: row.standing, endedAt: row.endedAt.map { Date(timeIntervalSince1970: $0 / 1000) },
                                           until: row.deadline.map { Date(timeIntervalSince1970: $0 / 1000) }, waits: row.followThrough != nil, waitsForComputer: row.waitsForComputer == true,
                                           blocked: row.followThrough?.blocked ?? row.followThrough?.unseen?.why, asked: row.followThrough?.asked, outcome: row.lastOutcome, ran: row.lastRunAt != nil, lastChat: row.conversationId,
                                           changeable: row.goal == nil && row.space == nil && row.standing != .ended && row.state != "running",
                                           prompt: row.prompt, condition: row.condition, failure: row.lastError,
                                           fires: row.nextFireAt.map { Date(timeIntervalSince1970: $0 / 1000) }, check: row.followThrough?.desktopCheck, follows: row.follows))
        }
        guard Set(tasks.map(\.id)).count == tasks.count, tasks.allSatisfy({ UUID(uuidString: $0.id) != nil }) else { throw Issue.incompatible }
        let followUps = work.followUps ?? []
        guard followUps.count <= 100, followUps.allSatisfy({ UUID(uuidString: $0.id) != nil }) else { throw Issue.incompatible }
        return AgentWork(tasks: tasks, followUps: followUps, warning: warning)
    }
}
