import Foundation

/// The to-dos and the public pages being watched: what the Host keeps of them, and how a person changes them.
extension WorkspaceClient {
    nonisolated struct Todo: Decodable, Identifiable, Equatable, Sendable {
        struct Plan: Decodable, Equatable, Sendable { let date, timeZone: String }
        let id, title, notes: String
        let completed: Bool
        let revision: Int
        let dueAt, timeZone, reminder: String?
        let plannedFor: Plan?
        let conversationId: Int?

        var due: Date? { dueAt.flatMap { try? TrackedGoal.date($0) } }
        /// It has a day but no time yet.
        var plan: Plan? { dueAt == nil ? plannedFor : nil }
    }

    nonisolated struct TodoList: Decodable, Sendable {
        let todos: [Todo]
        let warning: String?
    }

    nonisolated func todoList() async throws -> TodoList { try await get("todos") }
    nonisolated func todo(_ id: String) async throws -> Todo { try await get("todos/" + ComputerAPI.segment(id)) }

    nonisolated struct TodoDraft: Equatable, Sendable {
        var title = "", notes = ""
        var timed = false
        var due = Date()
    }

    private nonisolated struct TodoChange: Encodable {
        let title, notes: String
        /// Left out where the time stays as it is.
        let timing: (due: String?, zone: String?)?
        let planning: Bool
        let expectedRevision: Int?
        enum Key: CodingKey { case title, notes, dueAt, localDueAt, timeZone, expectedRevision }

        func encode(to encoder: any Encoder) throws {
            var values = encoder.container(keyedBy: Key.self)
            try values.encode(title, forKey: .title)
            try values.encode(notes, forKey: .notes)
            try values.encodeIfPresent(expectedRevision, forKey: .expectedRevision)
            guard let timing else { return }
            if let due = timing.due { try values.encode(due, forKey: planning ? .localDueAt : .dueAt) } else { try values.encodeNil(forKey: .dueAt) }
            try values.encode(timing.zone, forKey: .timeZone)
        }
    }

    /// `planning`: the Host works out a time in its zone itself, and knows days without a time.
    nonisolated func saveTodo(_ draft: TodoDraft, replacing original: Todo?, timeChanged: Bool, zone: TimeZone, planning: Bool, request: UUID) async throws {
        let local = Date.ISO8601FormatStyle(timeZone: zone).year().month().day().dateSeparator(.dash).time(includingFractionalSeconds: false).timeSeparator(.colon)
        let due = planning ? String(draft.due.formatted(local).prefix(16)) : draft.due.formatted(.iso8601)
        let timing: (String?, String?)? = !timeChanged ? nil : draft.timed ? (due, zone.identifier) : (nil, nil)
        let change = TodoChange(title: draft.title, notes: draft.notes, timing: timing, planning: planning, expectedRevision: original?.revision)
        struct Saved: Decodable {}
        let _: Saved = if let original { try await write("PATCH", "todos/" + ComputerAPI.segment(original.id), change) }
            else { try await write("POST", "todos", change, request: request) }
    }

    nonisolated func completeTodo(_ todo: Todo, _ completed: Bool) async throws {
        struct Change: Encodable { let completed: Bool; let expectedRevision: Int }
        struct Saved: Decodable {}
        let _: Saved = try await write("PATCH", "todos/" + ComputerAPI.segment(todo.id), Change(completed: completed, expectedRevision: todo.revision))
    }

    nonisolated func deleteTodo(_ todo: Todo) async throws {
        struct Receipt: Decodable {}
        let _: Receipt = try await write("DELETE", "todos/" + ComputerAPI.segment(todo.id), ["expectedRevision": todo.revision])
    }

    nonisolated struct TaskDraft: Equatable, Sendable {
        enum Repeat: String, CaseIterable, Sendable { case once, interval, daily, weekly }
        enum Operation: String, CaseIterable, Encodable, Sendable { case notify, readWeb, readTodos, readGoals, createTodo }
        var name = "", prompt = "", condition = ""
        var repeats = Repeat.interval
        var seconds = "3600"
        var at = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 60).rounded(.up) * 60 + 3_600)
        /// The time of day and the zone it is meant in.
        var clock = 9 * 60
        var zone = TimeZone.current
        var weekday = Calendar.current.component(.weekday, from: Date())
        var ends = false
        var end = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 60).rounded(.down) * 60 + 86_400)
        var operations: Set<Operation> = [.notify]
        var enabled = true

        init() {}

        init(_ task: ScheduledTask) {
            name = task.name
            prompt = task.prompt ?? ""
            condition = task.condition ?? ""
            switch task.summary {
            case .interval(let every): repeats = .interval; seconds = String(every)
            case .wallTime(let time, let zone, let weekday):
                repeats = weekday == nil ? .daily : .weekly
                clock = Int(time.timeIntervalSince1970 / 60)
                self.zone = zone
                self.weekday = weekday ?? self.weekday
            case nil:
                repeats = .once
                if let when = task.when, when > Date() { at = when }
            }
            ends = task.until != nil
            if let until = task.until { end = until }
        }
    }

    private nonisolated struct TaskChange: Encodable {
        struct Rule: Encodable {
            let type: String
            var seconds, hour, minute, weekday: Int?
            var fireAt: Double?
            var timeZone: String?
        }
        let name, prompt: String
        let condition: String?
        let deadline: Double?
        let recurrence: Rule
        let operations: [TaskDraft.Operation]?
        let enabled: Bool?
        enum Key: CodingKey { case name, prompt, condition, deadline, recurrence, operations, enabled }

        func encode(to encoder: any Encoder) throws {
            var values = encoder.container(keyedBy: Key.self)
            try values.encode(name, forKey: .name)
            try values.encode(prompt, forKey: .prompt)
            try values.encode(condition, forKey: .condition)
            try values.encode(deadline, forKey: .deadline)
            try values.encode(recurrence, forKey: .recurrence)
            try values.encodeIfPresent(operations, forKey: .operations)
            try values.encodeIfPresent(enabled, forKey: .enabled)
        }
    }

    /// `reviewed`: a new task that repeats says what it may do each time.
    nonisolated func saveTask(_ draft: TaskDraft, id: String?, reviewed: Bool, request: UUID) async throws {
        let condition = draft.condition.trimmingCharacters(in: .whitespacesAndNewlines)
        let hour = draft.clock / 60, minute = draft.clock % 60, zone = draft.zone.identifier
        let rule: TaskChange.Rule = switch draft.repeats {
        case .once: .init(type: "once", fireAt: draft.at.timeIntervalSince1970 * 1_000)
        case .interval: .init(type: "interval", seconds: Int(draft.seconds) ?? 0)
        case .daily: .init(type: "daily", hour: hour, minute: minute, timeZone: zone)
        case .weekly: .init(type: "weekly", hour: hour, minute: minute, weekday: draft.weekday, timeZone: zone)
        }
        let change = TaskChange(name: draft.name, prompt: draft.prompt, condition: condition.isEmpty ? nil : condition,
                                deadline: draft.ends ? draft.end.timeIntervalSince1970 * 1_000 : nil, recurrence: rule,
                                operations: reviewed ? TaskDraft.Operation.allCases.filter(draft.operations.contains) : nil, enabled: id == nil ? draft.enabled : nil)
        struct Saved: Decodable {}
        let _: Saved = if let id { try await write("PATCH", "schedules/" + ComputerAPI.segment(id), change) }
            else { try await write("POST", "schedules", change, request: request) }
    }

    nonisolated func runTask(_ id: String) async throws {
        struct Started: Decodable {}
        let _: Started = try await write("POST", "schedules/\(ComputerAPI.segment(id))/run", [String: String]())
    }

    nonisolated struct PageWatch: Decodable, Identifiable, Equatable, Sendable {
        enum Outcome: String, Decodable, Sendable { case never, baseline, unchanged, changed, failed, interrupted }
        let id, name, url: String
        let selector: String?
        let intervalMinutes, revision: Int
        let enabled, checking: Bool
        let lastOutcome: Outcome
        let lastError, lastCheckedAt, lastSuccessAt, lastChangedAt, nextCheckAt: String?
        let characters: Int?
    }

    nonisolated struct WatchList: Decodable, Sendable {
        let watches: [PageWatch]
        let running: Int
        let warning: String?
    }

    nonisolated func pageWatches() async throws -> WatchList { try await get("watches") }
    nonisolated func pageWatch(_ id: String) async throws -> PageWatch { try await get("watches/" + ComputerAPI.segment(id)) }

    nonisolated struct WatchDraft: Equatable, Sendable {
        var name = "", url = "", selector = "", interval = "30"
        var enabled = false

        init() {}
        init(_ watch: PageWatch) {
            name = watch.name
            url = watch.url
            selector = watch.selector ?? ""
            interval = String(watch.intervalMinutes)
            enabled = watch.enabled
        }
    }

    nonisolated func saveWatch(_ draft: WatchDraft, replacing original: PageWatch?, request: UUID) async throws {
        struct Change: Encodable {
            let name, url: String
            let selector: String?
            let intervalMinutes: Int
            let enabled: Bool
            let expectedRevision: Int?
            enum Key: CodingKey { case name, url, selector, intervalMinutes, enabled, expectedRevision }
            func encode(to encoder: any Encoder) throws {
                var values = encoder.container(keyedBy: Key.self)
                try values.encode(name, forKey: .name)
                try values.encode(url, forKey: .url)
                try values.encode(selector, forKey: .selector)
                try values.encode(intervalMinutes, forKey: .intervalMinutes)
                try values.encode(enabled, forKey: .enabled)
                try values.encodeIfPresent(expectedRevision, forKey: .expectedRevision)
            }
        }
        struct Saved: Decodable {}
        let selector = draft.selector.trimmingCharacters(in: .whitespacesAndNewlines)
        let change = Change(name: draft.name, url: draft.url, selector: selector.isEmpty ? nil : selector, intervalMinutes: Int(draft.interval) ?? 0,
                            enabled: draft.enabled, expectedRevision: original?.revision)
        let _: Saved = if let original { try await write("PATCH", "watches/" + ComputerAPI.segment(original.id), change) }
            else { try await write("POST", "watches", change, request: request) }
    }

    nonisolated enum WatchAction: Sendable { case check, enable(Bool), delete }

    nonisolated func change(_ watch: PageWatch, _ action: WatchAction) async throws {
        struct Enable: Encodable { let expectedRevision: Int; let enabled: Bool }
        struct Done: Decodable {}
        let path = "watches/" + ComputerAPI.segment(watch.id), revision = ["expectedRevision": watch.revision]
        let _: Done = switch action {
        case .check: try await write("POST", path + "/check", revision)
        case .enable(let on): try await write("PATCH", path, Enable(expectedRevision: watch.revision, enabled: on))
        case .delete: try await write("DELETE", path, revision)
        }
    }
}
