import SwiftUI

extension WorkspaceClient {
    /// A scheduled task with all that its sheet shows and its form changes.
    nonisolated struct ScheduleRow: Decodable, Sendable {
        struct Goal: Decodable, Sendable {
            struct Model: Decodable, Sendable { let provider, modelId: String }
            let id: String
            let model: Model
            let timeZone: String
        }
        struct Limits: Decodable, Sendable { let requests: Int; let milliseconds: Double }
        struct Report: Decodable, Sendable { let at: Moment; let outcome: String? }
        struct Rule: Codable, Equatable, Sendable {
            var type: String?
            var seconds: Int?
            var fireAt: Double?
            var hour, minute, weekday: Int?
            var timeZone: String?
        }
        struct Authorization: Decodable, Sendable { let description: String }
        struct Follow: Decodable, Sendable {
            struct Check: Decodable, Sendable { let at: Moment; let status: String; let unlockedByHost: Bool? }
            let asked: ScheduledTask.Asked?
            let desktopCheck: Check?
        }
        struct Run: Decodable, Sendable { let at: Moment; let note, result, outcome: String? }
        /// Milliseconds, or the same as a date in words.
        struct Moment: Decodable, Sendable {
            let milliseconds: Double
            init(from decoder: Decoder) throws {
                let value = try decoder.singleValueContainer()
                if let number = try? value.decode(Double.self) { milliseconds = number; return }
                let text = try value.decode(String.self)
                guard let date = try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: text.contains("."))) else { throw Issue.incompatible }
                milliseconds = date.timeIntervalSince1970 * 1_000
            }
        }
        /// How the last run ended: a word, or one among other things about it.
        struct Outcome: Decodable, Sendable {
            let word: String?
            private struct Parts: Decodable { let outcome, kind, status: String? }
            init(from decoder: Decoder) throws {
                if let text = try? decoder.singleValueContainer().decode(String.self) { word = text; return }
                let parts = try Parts(from: decoder)
                word = parts.outcome ?? parts.kind ?? parts.status
            }
        }

        let id, name, state: String
        let phase, prompt, condition, lastError: String?
        let recurrence: Rule
        let nextFireAt, deadline: Moment?
        let lastOutcome: Outcome?
        let goal: Goal?
        let lastReport: Report?
        let limits: Limits?
        let modelAvailable: Bool?
        let conversationId: Int?
        let authorization: Authorization?
        let followThrough: Follow?
        let runs: [Run]?

        struct Change: Encodable, Sendable {
            let name, prompt: String
            let condition: String?
            let deadline: Double?
            let recurrence: Rule
            private enum Keys: String, CodingKey { case name, prompt, condition, deadline, recurrence }
            /// What was taken out is sent as nothing, so that the Host takes it out as well.
            func encode(to encoder: Encoder) throws {
                var out = encoder.container(keyedBy: Keys.self)
                try out.encode(name, forKey: .name)
                try out.encode(prompt, forKey: .prompt)
                try out.encode(condition, forKey: .condition)
                try out.encode(deadline, forKey: .deadline)
                try out.encode(recurrence, forKey: .recurrence)
            }
        }
    }

    nonisolated func scheduleRow(_ id: String) async throws -> ScheduleRow? {
        struct Named: Decodable { let id: String }
        struct Row: Decodable {
            let id: String
            let row: ScheduleRow?
            init(from decoder: Decoder) throws { id = try Named(from: decoder).id; row = try? ScheduleRow(from: decoder) }
        }
        struct List: Decodable { let schedules: [Row] }
        guard let found = (try await get("schedules") as List).schedules.first(where: { $0.id == id }) else { return nil }
        guard let row = found.row else { throw Issue.incompatible }
        return row
    }
    nonisolated func changeSchedule(_ id: String, _ change: ScheduleRow.Change) async throws { let _: Anything = try await write("PATCH", "schedules/\(id)", change) }
}

extension WorkspaceStrings {
    /// A day and time, with the time zone where it isn't this device's.
    func moment(_ milliseconds: Double, zone: String?) -> String {
        guard let zone, zone != TimeZone.current.identifier, let other = TimeZone(identifier: zone) else { return moment(milliseconds) }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: formatLocale)
        style.timeZone = other
        return clocked(Date(timeIntervalSince1970: milliseconds / 1_000).formatted(style)) + " (\(zone))"
    }
}

/// What a task card in a chat opens: when the task runs, what it does, how it went, and the ways to change, pause and delete it.
struct WorkspaceScheduleSheet: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let id, name: String
    let session: WorkspaceSession
    let client: WorkspaceClient
    @State private var row: WorkspaceClient.ScheduleRow?
    @State private var task: WorkspaceClient.ScheduledTask?
    @State private var read = false
    @State private var busy = false
    @State private var editing = false
    @State private var deleting = false
    @State private var height: CGFloat = 0

    private var live: Bool { task?.phase == .live }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                Text(page: row?.name ?? name).pageText(20, 26, .semibold).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.schedule-title")
                if let row, let task, task.phase != .ended {
                    SheetTool(glyph: "pencil", title: ui["edit"], id: "schedule-edit") { editing = true }.disabled(row.state == "running" || busy)
                    if row.nextFireAt != nil || row.followThrough?.desktopCheck != nil {
                        SheetTool(glyph: live ? "pause" : "play", title: ui[live ? "pause" : "resume"], id: "schedule-pause") { change { try await client.setTask(task, enabled: !live) } }.disabled(busy)
                    }
                }
                SheetTool(glyph: "close", title: ui["close"], id: "schedule-close") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .padding(.top, 14).padding(.bottom, 6).padding(.leading, 24).padding(.trailing, 12)
            ScrollView { content.padding(.horizontal, 20).padding(.bottom, 28).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
                .scrollBounceBehavior(.basedOnSize)
                #if os(macOS)
                .frame(height: min(664, max(80, height)))
                #endif
            DialogToasts(session: session)
        }
        .foregroundStyle(Theme.text)
        #if os(macOS)
        .frame(width: 520).background(Color.workspaceBackground)
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.medium, .large]).presentationDragIndicator(.visible).presentationBackground(Color.workspaceBackground)
        #endif
        .task(id: session.taskRevision) { await load() }
        .sheet(isPresented: $editing) { if let row { WorkspaceScheduleEditor(row: row, session: session, client: client) } }
        .sheet(isPresented: $deleting) {
            CardConfirm(title: ui["deleteScheduleQuestion"], message: ui["deleteScheduleNote"], confirm: ui["deleteSchedule"], id: "schedule-delete") {
                guard let task else { return }
                change { try await client.deleteTask(task); dismiss() }
            }
        }
    }

    private func load() async {
        do {
            async let one = client.scheduleRow(id), all = client.scheduledTasks(includeReminders: false)
            let (next, tasks) = try await (one, all)
            guard session.uses(client) else { return }
            row = next; task = tasks.first { $0.id == id }; read = true
        } catch where !Task.isCancelled { read = true; session.fault(error, from: client) } catch {}
    }

    private func change(_ work: @escaping () async throws -> Void) {
        guard !busy, session.uses(client) else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await work() } catch { session.fault(error, from: client) }
            session.tasksChanged()
        }
    }

    @ViewBuilder private var content: some View {
        if let row, let task {
            VStack(spacing: 16) {
                if !live { SheetGroup(rows: [.init(task.standing(ui), id: "schedule-standing")]) }
                if let authorization = row.authorization {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(page: ui["taskGrantTitle"]).pageText(15, 22.5, .semibold).accessibilityAddTraits(.isHeader)
                        WorkspaceTaskScope(description: authorization.description, rule: rule(row))
                    }
                    .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: .corner(18)).padding(.top, live ? -8 : 0).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.task-authorization")
                }
                if let goal = row.goal { SheetGroup(title: ui["pfGoalFollowing"], rows: rows(goal, of: row)) }
                if row.authorization == nil, let prompt = row.prompt, !prompt.isEmpty { SheetGroup(title: ui["schedulePrompt"], rows: [.init(prompt, id: "schedule-prompt")]) }
                SheetGroup(rows: times(row))
                if row.authorization != nil, let runs = row.runs, !runs.isEmpty {
                    SheetGroup(title: ui["taskRunHistory"], rows: runs.enumerated().map { index, run in
                        .init(ui.moment(run.at.milliseconds), description: run.note.map(ui.host) ?? outcome(run.result ?? run.outcome ?? ""), id: "task-run-note.\(index)")
                    })
                }
                SheetGroup(rows: [.init(ui["deleteSchedule"], danger: true, id: "schedule-details-delete") { deleting = true }])
            }
            .padding(.top, 8).disabled(busy)
        } else if read { SheetGroup(rows: [.init(ui["scheduleUnavailable"], muted: true, id: "schedule-unavailable")]).padding(.top, 8) }
        else { CardSpinner().frame(maxWidth: .infinity, minHeight: 60) }
    }

    private func rows(_ goal: WorkspaceClient.ScheduleRow.Goal, of row: WorkspaceClient.ScheduleRow) -> [SheetRow] {
        let last = row.lastOutcome?.word, report = row.state != "running" && last == "succeeded" ? row.lastReport : nil
        let checked = row.state == "running" ? ui["stateRunning"] : last.map { $0 != "succeeded" } == true ? outcome(last ?? "") : ui[report?.outcome == "updated" ? "pfGoalUpdated" : report?.outcome == "no_change" ? "pfGoalLastNoChange" : "pfGoalNeverChecked"]
        var rows: [SheetRow] = [
            .init(ui["pfGoalModel"], value: "\(goal.model.provider)/\(goal.model.modelId)", id: "schedule-model"),
            .init(ui["pfClockZone", ["zone": goal.timeZone]], id: "schedule-goal-zone"),
            .init(ui["pfGoalScope"], description: row.limits.map { ui["pfGoalBudget", ["requests": "\($0.requests)", "seconds": ($0.milliseconds / 1_000).formatted(.number.grouping(.never))]] }, id: "schedule-goal-scope"),
            .init(checked, value: report.map { ui.moment($0.at.milliseconds, zone: goal.timeZone) }, id: "schedule-last-check"),
        ]
        if row.modelAvailable == false { rows.append(.init(ui["pfGoalModelUnavailable"], muted: true, id: "schedule-model-unavailable")) }
        if let chat = row.conversationId { rows.append(.init(ui["openLastRun"], leads: true, id: "schedule-goal-history") { dismiss(); session.select(chat == session.index?.main ? .main : .side(chat)) }) }
        rows.append(.init(ui["museGoals"], leads: true, id: "schedule-goal-open") { dismiss(); session.navigate("goals/\(goal.id)") })
        return rows
    }

    private func times(_ row: WorkspaceClient.ScheduleRow) -> [SheetRow] {
        var rows: [SheetRow] = []
        let check = row.followThrough?.desktopCheck
        if let check {
            let seen = switch check.status {
            case "missed": ui["desktopMissed"]
            case "uncertain": ui["desktopUncertain"]
            case "decision": ui["desktopDecision"]
            case "ready": ui["desktopReady"]
            default: ui["desktopObserved"]
            }
            rows.append(.init(ui["desktopCheckAt", ["time": ui.moment(check.at.milliseconds)]], description: [seen, check.unlockedByHost == true ? ui["desktopUnlocked"] : nil].compactMap { $0 }.joined(separator: " "), id: "schedule-desktop-check"))
        }
        if row.authorization == nil, let condition = row.condition, !condition.isEmpty { rows.append(.init(ui["stopWhen"], description: condition, id: "schedule-condition-row")) }
        if let asked = row.followThrough?.asked { rows.append(.init(ui["followAskedTitle"], description: ui["followAskedDetail", ["app": asked.app, "key": ui.key(asked.key)]], id: "schedule-asked-row")) }
        if let deadline = row.deadline { rows.append(.init(ui["deadline"], value: ui.moment(deadline.milliseconds), id: "schedule-deadline-row")) }
        rows.append(.init(ui["repeat"], value: rule(row), id: "schedule-repeat-row"))
        if live, let next = row.nextFireAt { rows.append(.init(ui["nextRunLabel"], value: ui.moment(next.milliseconds, zone: row.recurrence.timeZone), id: "schedule-next-row")) }
        if row.lastOutcome?.word == "failed", !(check?.status == "missed" && live), let error = row.lastError { rows.append(.init(ui.host(error), muted: true, id: "schedule-failure")) }
        return rows
    }

    private func rule(_ row: WorkspaceClient.ScheduleRow) -> String {
        let rule = row.recurrence
        return ui.repeats(rule.type ?? "", seconds: rule.seconds, hour: rule.hour, minute: rule.minute, weekday: rule.weekday, at: rule.fireAt.map { Date(timeIntervalSince1970: $0 / 1_000) }, zone: rule.timeZone)
    }

    private func outcome(_ word: String) -> String {
        switch word {
        case "succeeded": ui["outcomeSucceeded"]
        case "failed": ui["outcomeFailed"]
        case "cancelled": ui["outcomeCancelled"]
        case "met": ui["outcomeMet"]
        case "not_met": ui["outcomeNot_met"]
        case "unknown": ui["outcomeUnknown"]
        default: word
        }
    }
}

private struct SheetTool: View {
    let glyph, title, id: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            GlyphIcon(glyph, size: 20).frame(width: 36, height: 36).background { if hovered && enabled { Circle().fill(Color.primary.opacity(0.06)) } }.opacity(enabled ? 1 : 0.4).contentShape(Circle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
    }
}

/// A line of a sheet: what it is about, and what stands there for it.
struct SheetRow: Identifiable {
    let title: String
    var value, description: String?
    var muted, danger, leads: Bool
    let id: String
    var action: (() -> Void)?

    init(_ title: String, value: String? = nil, description: String? = nil, muted: Bool = false, danger: Bool = false, leads: Bool = false, id: String, action: (() -> Void)? = nil) {
        self.title = title; self.value = value; self.description = description
        self.muted = muted; self.danger = danger; self.leads = leads
        self.id = id; self.action = action
    }
}

struct SheetGroup: View {
    var title: String?
    let rows: [SheetRow]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(page: title).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 20).accessibilityAddTraits(.isHeader) }
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    Line(row: row).overlay(alignment: .top) { if index > 0 { Theme.cardRule.frame(height: 1).padding(.horizontal, 20) } }
                }
            }
            .background(Theme.surface, in: .corner(24)).clipShape(.corner(24))
        }
    }

    private struct Line: View {
        let row: SheetRow
        @State private var hovered = false

        var body: some View {
            if let action = row.action {
                Button(action: action) { label.background { if hovered { Color.primary.opacity(0.04) } }.contentShape(Rectangle()) }.buttonStyle(WorkspacePress()).onHover { hovered = $0 }.accessibilityIdentifier("workspace.\(row.id)")
            } else { label.textSelection(.enabled).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.\(row.id)") }
        }

        private var label: some View {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(page: row.title).pageText(15, 20).foregroundStyle(row.danger ? Theme.runDanger : row.muted ? Theme.workspaceSecondary : Theme.text)
                    if let description = row.description { Text(page: description).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                if let value = row.value { Text(page: value).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary).multilineTextAlignment(.trailing).layoutPriority(1) }
                if row.leads { GlyphIcon("chevron", size: 16).foregroundStyle(Theme.workspaceSecondary) }
            }
            .multilineTextAlignment(.leading).padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 52)
        }
    }
}

/// A question before something is done that can't be undone.
struct CardConfirm: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let title, message, confirm: String
    let id: String
    var danger = true
    let action: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(page: title).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
            Text(page: message).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui["cancel"]) { dismiss() }.buttonStyle(CardButtonStyle(ringed: danger)).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.\(id)-cancel")
                    // Return is Cancel as well, where the other one can't be undone.
                    .background { if danger { Button("") { dismiss() }.keyboardShortcut(.defaultAction).opacity(0).accessibilityHidden(true) } }
                Button(confirm) { dismiss(); action() }.buttonStyle(CardButtonStyle(primary: !danger, danger: danger)).accessibilityIdentifier("workspace.\(id)-confirm")
            }
        }
        .fixedSize(horizontal: false, vertical: true).padding(24).foregroundStyle(Theme.text)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.height(240), .medium]).presentationBackground(Theme.surface)
        #endif
    }
}

/// The words, times and end of a task that is there already.
struct WorkspaceScheduleEditor: View {
    private enum Repeat: String { case once, interval, daily, weekly }
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let row: WorkspaceClient.ScheduleRow
    let session: WorkspaceSession
    let client: WorkspaceClient
    @State private var name: String
    @State private var prompt: String
    @State private var kind: Repeat
    @State private var seconds: String
    @State private var runAt: Date
    @State private var clock: Date
    @State private var weekday: Int
    @State private var condition: String
    @State private var ends: Bool
    @State private var stopAfter: Date
    @State private var tooShort = false
    @State private var saving = false
    @State private var problem: String?
    @State private var height: CGFloat = 0
    private let zone: String

    init(row: WorkspaceClient.ScheduleRow, session: WorkspaceSession, client: WorkspaceClient) {
        self.row = row; self.session = session; self.client = client
        let rule = row.recurrence, kind = rule.type.flatMap(Repeat.init) ?? .interval, now = Date(), clocked = kind == .daily || kind == .weekly
        let soon = Date(timeIntervalSince1970: ((now.timeIntervalSince1970 + 3_600) / 60).rounded(.up) * 60), stored = rule.fireAt.map { Date(timeIntervalSince1970: $0 / 1_000) }
        zone = clocked ? rule.timeZone ?? TimeZone.current.identifier : TimeZone.current.identifier
        _name = State(initialValue: row.name)
        _prompt = State(initialValue: row.prompt ?? "")
        _kind = State(initialValue: kind)
        _seconds = State(initialValue: "\(kind == .interval ? rule.seconds ?? 3_600 : 3_600)")
        _runAt = State(initialValue: kind == .once ? stored.flatMap { $0 > now ? $0 : nil } ?? soon : soon)
        _clock = State(initialValue: Calendar.current.date(bySettingHour: clocked ? rule.hour ?? 9 : 9, minute: clocked ? rule.minute ?? 0 : 0, second: 0, of: now) ?? now)
        _weekday = State(initialValue: kind == .weekly ? rule.weekday ?? 1 : Calendar.current.component(.weekday, from: now))
        _condition = State(initialValue: row.condition ?? "")
        _ends = State(initialValue: row.deadline != nil)
        _stopAfter = State(initialValue: row.deadline.map { Date(timeIntervalSince1970: $0.milliseconds / 1_000) } ?? now.addingTimeInterval(86_400))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView { form.padding(24).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }.scrollBounceBehavior(.basedOnSize)
                #if os(macOS)
                .frame(height: min(766, max(80, height)))
                #endif
        }
        .foregroundStyle(Theme.text).interactiveDismissDisabled(saving)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .presentationDetents([.large]).presentationDragIndicator(.visible).presentationBackground(Theme.surface)
        #endif
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 16) {
                Text(page: ui["editSchedule"]).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 12) {
                    field(ui["scheduleNameField"]) { CardField(label: ui["scheduleNameField"], text: $name, id: "schedule-name", starts: true) }
                    field(ui["schedulePrompt"]) { CardField(label: ui["schedulePrompt"], text: $prompt, rows: 4, id: "schedule-prompt-field") }
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                field(ui["repeat"]) {
                    CardSelect(label: ui["repeat"], options: (row.authorization == nil ? [Repeat.once] : []) + [.interval, .daily, .weekly], title: { title($0) }, selection: $kind, id: "schedule-repeat")
                }
                if kind == .interval {
                    field(ui["everySecondsField"]) {
                        CardField(label: ui["everySecondsField"], text: $seconds, id: "schedule-seconds", missing: $tooShort, complaint: ui("Value must be greater than or equal to \("30")"))
                            #if os(macOS)
                            .overlay(alignment: .trailing) { CardStepper(text: $seconds, least: 30).padding(.trailing, 14) }
                            #endif
                    }
                }
                if kind == .once { field(ui["runAt"]) { CardDate(label: ui["runAt"], date: $runAt, id: "schedule-run-at") } }
                if kind == .weekly {
                    field(ui["scheduleDay"]) { CardSelect(label: ui["scheduleDay"], options: Array(1...7), title: { day($0) }, selection: $weekday, id: "schedule-day") }
                }
                if kind == .daily || kind == .weekly {
                    field(ui["runAt"]) { CardDate(label: ui["runAt"], date: $clock, timeOnly: true, id: "schedule-time") }
                    if zone != TimeZone.current.identifier { note(ui["scheduleZone", ["zone": zone]], "schedule-zone") }
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                let trigger = ui[row.authorization == nil ? "stopWhenOptional" : "taskGrantWhen"]
                field(trigger) { CardField(label: trigger, text: $condition, rows: 2, id: "schedule-condition") }
                if condition.contains(where: { !$0.isWhitespace }) { note(ui[row.authorization == nil ? "conditionNote" : "taskGrantNote"], "schedule-condition-note") }
                Toggle(isOn: $ends) { Text(page: ui["deadline"]).pageText(14, 21) }.toggleStyle(CardSwitch(accent: session.palette)).padding(.vertical, 4).accessibilityIdentifier("workspace.schedule-has-deadline")
                if ends { field(ui["stopAfter"]) { CardDate(label: ui["stopAfter"], date: $stopAfter, id: "schedule-stop-after") } }
            }
            VStack(alignment: .leading, spacing: 16) {
                if let problem { Text(page: problem).pageText(14, 19).foregroundStyle(Theme.runDanger).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.dialog-error") }
                HStack(spacing: 8) {
                    if saving { CardSpinner(); note(ui["dialogSubmitting"], "dialog-progress") }
                    Spacer(minLength: 0)
                    Button(ui["cancel"]) { dismiss() }.buttonStyle(CardButtonStyle()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.dialog-cancel")
                    Button(ui["save"], action: save).buttonStyle(CardButtonStyle(primary: true, accent: session.palette)).accessibilityIdentifier("workspace.dialog-confirm")
                }
            }
            .padding(.top, -4)
        }
        .disabled(saving)
    }

    private func field(_ label: String, @ViewBuilder _ control: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(page: label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            control()
        }
    }
    private func note(_ text: String, _ id: String) -> some View {
        Text(page: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.\(id)")
    }
    private func title(_ kind: Repeat) -> String {
        switch kind {
        case .once: ui["repeatOnce"]
        case .interval: ui["repeatInterval"]
        case .daily: ui["repeatDaily"]
        case .weekly: ui["repeatWeekly"]
        }
    }
    private func day(_ index: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = ui.formatLocale
        return calendar.standaloneWeekdaySymbols[index - 1]
    }

    private func save() {
        let every = Int(seconds.trimmingCharacters(in: .whitespaces)) ?? 0
        guard !saving, session.uses(client) else { return }
        guard kind != .interval || every >= 30 else { tooShort = true; return }
        let at = Calendar.current.dateComponents([.hour, .minute], from: clock), when = condition.trimmingCharacters(in: .whitespacesAndNewlines)
        let rule: WorkspaceClient.ScheduleRow.Rule = switch kind {
        case .interval: .init(type: kind.rawValue, seconds: every)
        case .once: .init(type: kind.rawValue, fireAt: milliseconds(runAt))
        case .daily: .init(type: kind.rawValue, hour: at.hour, minute: at.minute, timeZone: zone)
        case .weekly: .init(type: kind.rawValue, hour: at.hour, minute: at.minute, weekday: weekday, timeZone: zone)
        }
        saving = true
        problem = nil
        Task {
            defer { saving = false }
            do {
                try await client.changeSchedule(row.id, .init(name: name, prompt: prompt, condition: when.isEmpty ? nil : when, deadline: ends ? milliseconds(stopAfter) : nil, recurrence: rule))
                session.tasksChanged()
                dismiss()
            } catch {
                let failure = error as? ComputerAPI.Failure
                problem = failure?.status == 0 ? ui["requestResultUnavailable"] : ui.host(failure?.message ?? error.localizedDescription)
            }
        }
    }

    /// To the minute, as the form shows it.
    private func milliseconds(_ date: Date) -> Double { (date.timeIntervalSince1970 / 60).rounded(.down) * 60_000 }
}
