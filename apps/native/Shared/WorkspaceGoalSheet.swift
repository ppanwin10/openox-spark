import SwiftUI

struct WorkspaceGoalSheet: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Goal = WorkspaceClient.TrackedGoal
    let review: WorkspaceSession.GoalReview
    let session: WorkspaceSession
    @State private var current: Goal?
    @State private var renaming = false
    @State private var title = ""
    @State private var discard = false
    @State private var editing = false
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    init(review: WorkspaceSession.GoalReview, session: WorkspaceSession) {
        self.review = review
        self.session = session
        switch review {
        case .detail(let goal): _current = State(initialValue: goal)
        case .rename(let goal):
            _current = State(initialValue: goal)
            _renaming = State(initialValue: true)
            _title = State(initialValue: goal.goal.title)
        case .area: break
        }
    }

    private var dirty: Bool { renaming && title != current?.goal.title }
    private var locked: Bool { session.saving || session.loading }

    var body: some View {
        Group {
            if let goal = current, !renaming { detail(goal) }
            else {
                VStack(alignment: .leading, spacing: 16) {
                    problem
                    if let goal = current { rename(goal) }
                    else if case .area(let area) = review { introduction(area) }
                }
                .padding(24)
                #if os(macOS)
                .frame(width: 420).background(Theme.surface)
                #endif
            }
        }
        .disabled(locked)
        .overlay { if session.saving { ProgressView().controlSize(.small) } }
        .interactiveDismissDisabled(dirty || session.saving)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive) {
                if session.goalIssue != nil { session.reloadGoals() } else { finishRename() }
            }
            Button(ui("Cancel"), role: .cancel) {}
        }
        #if os(iOS)
        .presentationDetents(current != nil && !renaming || typeSize >= .xxLarge || session.goalIssue != nil
                             ? [.large] : [.height(renaming ? 240 : 260), .large])
        .presentationBackground(Color.workspaceBackground)
        #endif
    }

    @ViewBuilder private var problem: some View {
        if let issue = session.goalIssue {
            GoalProblem(message: ui.error(issue)) {
                if dirty { discard = true } else { session.reloadGoals() }
            }
        }
    }

    private func detail(_ goal: Goal) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                problem
                HStack(alignment: .top, spacing: 12) {
                    Text(verbatim: goal.goal.title).pageText(18, 26, .semibold).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("workspace.goal-title")
                    HStack(spacing: 8) {
                        GoalMenu(goal: goal, session: session, rename: { title = goal.goal.title; renaming = true }, edit: { editing = true }) {
                            RowMenuLabel(title: ui("Goal actions"))
                        }
                        .disabled(session.goalIssue != nil)
                        Button { session.goalReview = nil } label: { GlyphIcon("close", size: 18).frame(width: 32, height: 32).contentShape(Rectangle()) }
                            .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction).accessibilityLabel(ui("Close"))
                            .accessibilityIdentifier("workspace.goal-close")
                    }
                    .padding(.top, -4)
                }
                if let client = session.client, session.uses(client) {
                    GoalDetail(goal: goal, session: session, client: client)
                        .disabled(session.goalIssue != nil)
                        .sheet(isPresented: $editing) {
                            WorkspaceRecordEditor(.goal(goal.goal), client: client, session: session) { session.reloadGoals() }
                        }
                } else { Text(ui("Couldn’t load this list.")).pageText(14, 22).padding(.top, 16) }
            }
            .padding(.horizontal, 24).padding(.top, 20).padding(.bottom, 24)
        }
        #if os(macOS)
        .frame(width: 600).frame(minHeight: 420, idealHeight: 640, maxHeight: 760).background(Color.workspaceBackground)
        #endif
    }

    private func introduction(_ area: GoalArea) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: area.heading(ui)).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.goal-intro")
            Text(ui("First, we’ll refine the goal together in chat. I’ll ask a few questions to understand what you want. Once it’s set, I’ll track your progress here."))
                .pageText(14, 20).fixedSize(horizontal: false, vertical: true).foregroundStyle(Theme.workspaceSecondary)
            actions(ui("Let’s do it"), enabled: session.goalIssue == nil, cancel: { session.goalReview = nil }) {
                Task { await session.draftGoal(area.draft(ui), subject: area.title(ui)) }
            }
        }
    }

    private func finishRename() {
        if case .rename = review { session.goalReview = nil }
        else { renaming = false }
    }

    private func rename(_ goal: Goal) -> some View {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 16) {
            Text(ui("Rename goal")).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
            TextField(ui("Title"), text: $title, axis: .vertical).lineLimit(1...3).font(.system(size: 14))
                .textFieldStyle(.plain).focused($focused).padding(.horizontal, 14).padding(.vertical, 10)
                .background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(focused ? Theme.link : Theme.cardRule).allowsHitTesting(false) }
                .accessibilityIdentifier("workspace.goal-name").onAppear { focused = true }
            if name.utf16.count > 200 { Text(ui("Check required fields and text length before saving.")).font(.callout) }
            actions(ui("Save"), enabled: session.goalIssue == nil && name != goal.goal.title && (1...200).contains(name.utf16.count),
                    cancel: { if dirty { discard = true } else { finishRename() } }) {
                Task {
                    await session.changeGoal(.rename(name), on: goal) { updated in
                        current = updated
                        finishRename()
                    }
                }
            }
        }
    }

    private func actions(_ label: String, enabled: Bool, cancel: @escaping () -> Void, perform: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Button(ui("Cancel"), action: cancel).buttonStyle(PageButtonStyle()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.goal-cancel")
            Button(label, action: perform).buttonStyle(PageButtonStyle(kind: .primary, accent: session.palette)).keyboardShortcut(.defaultAction)
                .disabled(!enabled).accessibilityIdentifier("workspace.goal-confirm")
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

private struct GoalDetail: View {
    @Environment(\.workspaceStrings) private var ui
    let goal: WorkspaceClient.TrackedGoal
    let session: WorkspaceSession
    let client: WorkspaceClient
    @State private var tasks: [WorkspaceClient.ScheduledTask]?
    @State private var problem: String?
    @State private var task: WorkspaceClient.ScheduledTask?
    @State private var retry = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: goal.goal.outcome).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .padding(.top, 8).accessibilityIdentifier("workspace.goal-outcome")
            if let problem { GoalProblem(message: problem) { retry += 1 }.padding(.top, 24) }
            else if let tasks {
                if !tasks.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(tasks.contains(where: { $0.state == "paused" }) ? ui("Linked tasks") : ui("Active"))
                            .font(.system(size: 13, weight: .semibold, design: .monospaced)).textCase(.uppercase)
                            .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 10).accessibilityAddTraits(.isHeader)
                        ForEach(tasks) { item in
                            Theme.cardRule.frame(height: 1)
                            Button { task = item } label: {
                                HStack(spacing: 14) {
                                    GlyphIcon("clock", size: 20).foregroundStyle(Color(light: 0x0064D4, dark: 0x6AA8FF))
                                        .frame(width: 44, height: 44).background(Color(light: 0x0064D4, dark: 0x0064D4).opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(verbatim: item.name).pageText(14, 20, .medium).lineLimit(1)
                                        Text(verbatim: item.caption(ui)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                                    }
                                }
                                .padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 64, alignment: .leading).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-task.\(item.id)")
                        }
                    }
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.cardRule).allowsHitTesting(false) }.padding(.top, 24)
                }
            } else { ProgressView().controlSize(.small).padding(.top, 24) }
            GoalActivity(goal: goal).padding(.top, 28)
        }
        .frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
        .task(id: "\(goal.goal.revision)-\(session.panelRevision)-\(retry)") {
            problem = nil
            do {
                let rows = try await client.goalTasks(goal)
                guard !Task.isCancelled, session.uses(client) else { return }
                tasks = rows
                if let task, !rows.contains(task) { self.task = nil }
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                session.accessFailed(error, from: client)
                tasks = nil
                task = nil
                if let issue = error as? WorkspaceClient.GoalIssue { session.goalIssue = issue }
                else { problem = ui("Couldn’t load the linked tasks.") }
            }
        }
        .sheet(item: $task) { item in
            WorkspaceTaskDetail(item: item, session: session, client: client)
        }
    }
}

extension WorkspaceStrings {
    /// Decision 0300: what a look came to.
    func look(_ result: String?) -> String? {
        switch result {
        case "met": self("It happened")
        // "Not yet" is also what someone answers who keeps the Mac a little longer, which is another word in Chinese.
        case "not_met": self(LocalizedStringResource("look.not-met", defaultValue: "Not yet"))
        case "unknown": self("Couldn’t see it")
        default: nil
        }
    }
    /// Why nobody could see it, then what was seen.
    func seen(because: String?, becauseZh: String?, note: String?) -> String? {
        let parts = [code == "zh-Hans" ? becauseZh ?? because : because, note.map(catalog)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: code == "zh-Hans" ? "" : " ")
    }
    /// Decision 0307: what the person heard of it, where that isn't what stands there anyway.
    func heard(said: String?, told: Bool?, note: String?, result: String?) -> String? {
        if let said, note?.hasPrefix(said.prefix(400)) != true { return told == true ? self("Told you: \(catalog(said))") : self("Result: \(catalog(said))") }
        return told == false && result == "met" ? self("You weren’t sent a message.") : nil
    }
}

extension WorkspaceClient.ScheduledTask.Run {
    func details(_ ui: WorkspaceStrings) -> String? {
        // What a plain run said is its result; only a look has something else to show beside it.
        let note = note ?? (result == nil ? said : nil)
        let parts = [ui.seen(because: because, becauseZh: becauseZh, note: note), ui.heard(said: said, told: told, note: note, result: result)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: "\n")
    }
    /// What it came to, in one line.
    func line(_ ui: WorkspaceStrings) -> String {
        if let look = ui.look(result) {
            let unseen = result == "unknown"
            let words = ui.seen(because: unseen ? because : nil, becauseZh: unseen ? becauseZh : nil, note: note)
                .map { look + (ui.code == "zh-Hans" ? "：" : ": ") + $0 } ?? look
            return (times ?? 1) > 1 ? "\(words) · \(ui("\(times ?? 1) looks"))" : words
        }
        if let note = note ?? said { return ui.host(note) }
        let what = switch outcome {
        case "failed": ui("Failed")
        case "cancelled": ui("Cancelled")
        case "succeeded": ui("Succeeded")
        default: outcome
        }
        guard let asleepAt else { return "\(what) · \(ui("scheduled"))" }
        return "\(what) · " + ui("Ran at \(ui.hour(at)) — the Mac was asleep at \(ui.hour(asleepAt))")
    }

    func time(_ ui: WorkspaceStrings) -> String {
        let date = Date(timeIntervalSince1970: at / 1_000), style = Date.FormatStyle(locale: ui.formatLocale)
        if Calendar.current.isDateInToday(date) { return ui.hour(at) }
        let recent = Date().timeIntervalSince(date) < 6 * 86_400
        return date.formatted(recent ? style.weekday(.abbreviated) : style.year().month(.abbreviated).day()) + " " + ui.hour(at)
    }
}

extension WorkspaceClient.ScheduledTask {
    func stateTitle(_ ui: WorkspaceStrings) -> String {
        switch phase {
        case .live: return waitsForComputer ? ui("Waiting for the computer") : state == "running" ? ui("Running now") : ui("Scheduled")
        case .paused: return outcome == "failed" ? ui("Paused after failed runs") : ui("Paused")
        case .ended:
            if authorization?.revokedAt != nil || outcome == "cancelled" { return ui("Stopped") }
            if state == "completed" { return outcome == "failed" ? ui("Failed") : ui(LocalizedStringResource("task.done", defaultValue: "Done")) }
            return summary == nil && !ran ? ui("Didn’t run in time") : ui("Time ran out")
        }
    }
    /// What its card says: how often it runs and when it ends, or where one that isn't live stands.
    func life(_ ui: WorkspaceStrings) -> String {
        let every = repeats(ui)
        return switch phase {
        case .live: ending(every, ui)
        case .paused: "\(stateTitle(ui)) · \(every)"
        case .ended: past(ui)
        }
    }
    func repeats(_ ui: WorkspaceStrings) -> String { summary?.description(ui) ?? when.map { ui("Once, \(ui.due($0))") } ?? stateTitle(ui) }
    /// Under its name: when it runs and, while it is live, until when.
    func line(_ ui: WorkspaceStrings) -> String {
        switch phase {
        case .live: ending(rule(ui), ui)
        case .paused: rule(ui)
        case .ended: past(ui)
        }
    }
    /// In a list: the next time it runs, or where it stands.
    func next(_ ui: WorkspaceStrings) -> String {
        if phase == .paused { return "\(stateTitle(ui)) · \(rule(ui))" }
        if phase == .ended { return past(ui) }
        if state == "running" || waitsForComputer { return stateTitle(ui) }
        guard let when else { return rule(ui) }
        let year = Calendar.current.isDate(when, equalTo: Date(), toGranularity: .year), day = style(ui).month(.abbreviated).day()
        return "\(when.formatted(year ? day : day.year())), \(ui.hour(when, zone: zone))"
    }
    private func rule(_ ui: WorkspaceStrings) -> String {
        if let summary {
            if case .wallTime(_, _, nil) = summary { return ui("Daily at \(summary.clock(ui))") }
            return summary.description(ui)
        }
        guard let when else { return stateTitle(ui) }
        return ui("\(when.formatted(style(ui).year().month(.abbreviated).day())) at \(ui.hour(when, zone: zone))")
    }
    private func ending(_ every: String, _ ui: WorkspaceStrings) -> String {
        guard summary != nil else { return every }
        guard let end = until.map({ ui.due($0) }) else { return ui("\(every) · until you stop it") }
        return waits ? ui("\(every) · ends when it happens or by \(end)") : ui("\(every) · until \(end)")
    }
    private func past(_ ui: WorkspaceStrings) -> String {
        [stateTitle(ui), endedAt.map { ui.due($0) }].compactMap { $0 }.joined(separator: " · ")
    }
    private var zone: TimeZone { timeZone.flatMap(TimeZone.init(identifier:)) ?? .current }
    private func style(_ ui: WorkspaceStrings) -> Date.FormatStyle { Date.FormatStyle(locale: ui.formatLocale, timeZone: zone) }
    func time(_ ui: WorkspaceStrings) -> String {
        guard let when else { return stateTitle(ui) }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: ui.formatLocale)
        if let timeZone, let zone = TimeZone(identifier: timeZone) {
            style.timeZone = zone
            return "\(when.formatted(style)) · \(Self.zoneName(zone))"
        }
        return when.formatted(style)
    }
    func caption(_ ui: WorkspaceStrings) -> String {
        let type = reminder ? ui("Reminder") : ui("Scheduled task")
        return "\(type) · \(state == "paused" || state == "running" || waitsForComputer ? stateTitle(ui) : time(ui))"
    }
}

struct GoalActivity: View {
    @Environment(\.workspaceStrings) private var ui
    let goal: WorkspaceClient.TrackedGoal

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(ui("Activity")).pageText(18, 26, .semibold).accessibilityAddTraits(.isHeader)
            ForEach(goal.events.indices, id: \.self) { index in
                let event = goal.events[index], date = try? WorkspaceClient.TrackedGoal.date(event.at)
                if let date, beginsDay(index, date) {
                    Text(date, format: Date.FormatStyle(locale: ui.formatLocale).month(.abbreviated).day()).textCase(.uppercase).pageText(13, 18, .semibold)
                        .foregroundStyle(Theme.workspaceSecondary).padding(.top, 16).padding(.bottom, 12)
                }
                HStack(alignment: .top, spacing: 14) {
                    Circle().strokeBorder(mark, lineWidth: 1.5).frame(width: 16, height: 16)
                        .overlay { GlyphIcon("check", size: 10).foregroundStyle(mark) }.padding(.top, 1).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: event.kind == .created ? ui("Added \(goal.goal.title)") :
                                event.headline.isEmpty ? event.detail : event.headline)
                            .pageText(13, 18, .semibold)
                        if !event.detail.isEmpty && (event.kind == .created || !event.headline.isEmpty) {
                            Text(verbatim: event.detail).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                        }
                    }
                }
                .padding(.bottom, 14).fixedSize(horizontal: false, vertical: true)
                .overlay(alignment: .topLeading) {
                    if !endsDay(index, date) { Theme.cardRule.frame(width: 1).padding(.leading, 7.5).padding(.top, 20) }
                }
                .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.goal-event.\(index)")
            }
        }
    }

    private let mark = Color(light: 0x2E9C4F, dark: 0x2E9C4F)
    private func endsDay(_ index: Int, _ date: Date?) -> Bool {
        guard let date, index + 1 < goal.events.count, let next = try? WorkspaceClient.TrackedGoal.date(goal.events[index + 1].at) else { return true }
        return !Calendar.current.isDate(date, inSameDayAs: next)
    }
    private func beginsDay(_ index: Int, _ date: Date) -> Bool {
        guard index > 0, let previous = try? WorkspaceClient.TrackedGoal.date(goal.events[index - 1].at) else { return true }
        return !Calendar.current.isDate(date, inSameDayAs: previous)
    }
}
