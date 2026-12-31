import SwiftUI

/// What a task does and may do: its words, a labelled row for each limit, then what it is allowed. A line of the Host's that this app doesn't know is shown as it came.
struct WorkspaceTaskLimits: View {
    private enum Label { case when, checks, runs, until, window, model }
    private enum Value { case text(String), model(String), date(Date), times(WorkspaceClient.ScheduledTask.Recurrence), untilStopped, nothing }

    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    var accent = WorkspaceAppearance.Accent.auto
    private var name: String?
    private var saved = false
    private var prompt = ""
    private var rows: [(label: Label, value: Value)] = []
    private var can: [String] = []
    private var notes: [String] = []

    /// The Host's own description of a repeating task. `saved`: its name stands above it already.
    init(description: String, saved: Bool = false, accent: WorkspaceAppearance.Accent = .auto) {
        self.saved = saved
        self.accent = accent
        func plain(_ line: String) -> String { (try? JSONDecoder().decode(String.self, from: Data(line.utf8))) ?? line }
        let lines = description.components(separatedBy: "\n")
        name = saved ? nil : lines.first.map(plain)
        prompt = lines.count > 1 ? plain(lines[1]) : ""
        var rest = lines.dropFirst(2), times = Label.checks
        while let line = rest.popFirst() {
            switch line {
            case "Each new match:": rows.append((.when, .text(plain(rest.popFirst() ?? ""))))
            case "At every scheduled run:": times = .runs
            // The app's own identifier is for the Host.
            case "App and window:": rows.append((.window, .text(plain(rest.popFirst() ?? "").replacing(#/ \([\w-]+(?:\.[\w-]+)+\)(?= · )/#, with: ""))))
            case "No app or window access.": rows.append((.window, .nothing))
            case "Run the selected model and save results in this task:": rows.append((.model, .model(plain(rest.popFirst() ?? ""))))
            case "Until you stop it.": rows.append((.until, .untilStopped))
            case "Ends (UTC):":
                let end = rest.popFirst() ?? ""
                rows.append((.until, (try? Date(end, strategy: .iso8601)).map(Value.date) ?? .text(end)))
            case "It can only do what is listed. You can pause or delete it at any time.",
                 "Other actions are skipped and recorded. No passwords, payments, sending or deletion.": notes.append(line)
            default:
                if let recurrence = Self.recurrence(line) { rows.append((times, .times(recurrence))) } else if !line.isEmpty { can.append(line) }
            }
        }
    }

    private static func recurrence(_ line: String) -> WorkspaceClient.ScheduledTask.Recurrence? {
        if let match = line.wholeMatch(of: #/every (\d+) seconds/#), let seconds = Int(match.1), seconds > 0 { return .interval(seconds) }
        guard let match = line.wholeMatch(of: #/(?:daily|weekly on weekday ([1-7])) at (\d\d):(\d\d) (\S+)/#),
              let hour = Int(match.2), let minute = Int(match.3), hour < 24, minute < 60, let zone = TimeZone(identifier: String(match.4)) else { return nil }
        return .wallTime(Date(timeIntervalSince1970: TimeInterval((hour * 60 + minute) * 60)), zone, weekday: match.1.flatMap { Int($0) })
    }

    private func title(_ label: Label) -> String {
        switch label {
        case .when: ui("When")
        case .checks: ui("Checks")
        case .runs: ui("Runs")
        case .until: ui("Until")
        case .window: ui("App and window")
        case .model: ui(LocalizedStringResource("task.model", defaultValue: "Model"))
        }
    }

    private func text(_ value: Value) -> String {
        switch value {
        case .text(let text): text
        case .model(let name): ui("\(name). Results are saved in this task.")
        case .date(let date): ui.moment(date.timeIntervalSince1970 * 1_000)
        case .times(let recurrence): recurrence.description(ui)
        case .untilStopped: ui("You stop it")
        case .nothing: ui("None")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                if let name { Text(verbatim: name).pageText(16, 22, .semibold) }
                Text(verbatim: prompt).pageText(saved ? 15 : 14, saved ? 21 : 20).foregroundStyle(saved ? Theme.workspaceSecondary : Theme.text)
            }
            if !rows.isEmpty {
                if typeSize.isAccessibilitySize {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        VStack(alignment: .leading, spacing: 2) { label(row.label); value(row.value) }.accessibilityElement(children: .combine)
                    }
                } else {
                    Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                            GridRow { label(row.label); value(row.value) }.accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            if !can.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(ui("It can")).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                    ForEach(can, id: \.self) { line in
                        HStack(alignment: .top, spacing: 8) {
                            GlyphIcon("check", size: 14).foregroundStyle(accent.fill).padding(.top, 3)
                            Text(verbatim: ui.catalog(line)).pageText(14, 20)
                        }
                    }
                }
            }
            if !notes.isEmpty {
                Text(verbatim: notes.map(ui.catalog).joined(separator: ui.formatLocale.language.languageCode == .chinese ? "" : " "))
                    .pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
            }
        }
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func label(_ label: Label) -> some View {
        Text(verbatim: title(label)).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: true, vertical: false)
    }

    private func value(_ value: Value) -> some View {
        Text(verbatim: text(value)).pageText(14, 20).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A task or something being followed, in the panel and in the dialog with all of them.
struct WorkspaceTaskRow: View {
    let icon, title, detail, id: String
    var past = false
    let open: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                GlyphIcon(icon, size: 16).foregroundStyle(Theme.workspaceSecondary).frame(width: 32, height: 32).background(Theme.raised, in: Circle())
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title).pageText(14, 20, .medium).foregroundStyle(past ? Theme.workspaceSecondary : Theme.text)
                    Text(verbatim: detail).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary)
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(6).background(hovered ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading).onHover { hovered = $0 }.accessibilityIdentifier("workspace.\(id)")
    }
}

extension WorkspaceClient.ScheduledTask {
    var icon: String { group == .reminders ? "clock" : "calendar" }
}

/// Decision 0080: where scheduled work runs, and the way to a computer that keeps running.
struct WorkspaceRunsOn: View {
    @Environment(\.workspaceStrings) private var ui
    let readiness: WorkspaceClient.Readiness
    var size: CGFloat = 13
    var line: CGFloat = 18
    let fix: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .top, spacing: 8) { parts }
            VStack(alignment: .leading, spacing: 2) { parts }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var parts: some View {
        Text(verbatim: ui.spaced(readiness.label == .pauses ? ui("Runs on \(readiness.computer) · pauses while it sleeps") : ui("Runs on \(readiness.computer)")))
            .pageText(size, line).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.task-runs-on")
        if readiness.label == .pauses || readiness.label == .wontRestart {
            Button(action: fix) { Text(ui("Make it always on")).underline().pageText(size, line).foregroundStyle(Theme.pageLink).contentShape(Rectangle()) }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.task-always-on")
        }
    }
}

/// The closed History below a list: what can go on first, then the latest to end, then what the agent followed by itself.
struct WorkspaceTaskHistory: View {
    @Environment(\.workspaceStrings) private var ui
    let past: [WorkspaceClient.ScheduledTask]
    let followUps: [WorkspaceClient.FollowUp]
    let id: String
    @Binding var open: Bool
    @Binding var shown: Int
    let choose: (WorkspaceClient.ScheduledTask) -> Void
    let follow: (WorkspaceClient.FollowUp) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PanelDisclosure(title: ui("History"), id: id, expanded: $open)
            if open {
                ForEach(past.prefix(shown)) { item in
                    WorkspaceTaskRow(icon: item.icon, title: item.name, detail: item.next(ui), id: "task.\(item.id)", past: true) { choose(item) }
                }
                if past.count > shown { PanelMore(title: ui("See more"), id: "\(id)-more") { shown += 10 } }
                if !followUps.isEmpty { WorkspaceFollowUps(rows: followUps, open: follow).padding(.top, past.count > shown ? -4 : 0) }
            }
        }
        .padding(.top, 2).padding(.bottom, 4)
    }
}

struct WorkspaceAgentWork: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    /// Goes to a page of the workspace.
    let open: (String) -> Void
    /// The rest of the tab isn't there yet.
    var waiting = false
    var ready: () -> Void = {}
    /// The tab shows one failure for all of it.
    var fail: ((any Error) -> Void)?
    private struct Loaded {
        var tasks: [WorkspaceClient.ScheduledTask] = [], past: [WorkspaceClient.ScheduledTask] = []
        var followUps: [WorkspaceClient.FollowUp] = []
        var checks: [WorkspaceClient.PageCheck] = []
        var warning: (any Error)?
        var readiness: WorkspaceClient.Readiness?
        var computer: WorkspaceClient.ComputerActivity?
    }
    @State private var loaded: Loaded?
    @State private var problem: String?
    @State private var retry = 0
    @State private var expanded = true
    @State private var showingPast = false
    @State private var shownPast = 5
    @State private var showingAll = false
    @State private var selected: WorkspaceClient.ScheduledTask?
    @State private var followed: WorkspaceClient.FollowUp?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let problem { PanelProblem(text: problem, id: "tasks") { retry += 1 } }
            else if let loaded, !waiting { content(loaded) }
            else { PanelSkeleton() }
        }
        .padding(.bottom, below).frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(session.reload)-\(session.taskRevision)-\(retry)") { await load() }
        .sheet(item: $selected) { item in
            WorkspaceTaskDetail(item: item, session: session, client: client, readiness: loaded?.readiness, open: open)
        }
        .sheet(item: $followed) { row in WorkspaceFollowUpDetail(row: row, session: session, client: client) {} }
        .sheet(isPresented: $showingAll) {
            if let loaded {
                WorkspaceAllTasks(tasks: loaded.tasks, past: loaded.past, followUps: loaded.followUps, readiness: loaded.readiness, session: session, client: client,
                                  open: { path in showingAll = false; open(path) }) { showingAll = false }
            }
        }
    }

    /// The room to what follows, less what the last part keeps below itself.
    private var below: CGFloat {
        guard let loaded, !waiting, problem == nil else { return 0 }
        if !expanded || loaded.warning != nil || !loaded.checks.isEmpty { return 12 }
        return !loaded.past.isEmpty || !loaded.followUps.isEmpty ? 8 : loaded.tasks.isEmpty ? 0 : 12
    }

    @ViewBuilder private func content(_ loaded: Loaded) -> some View {
        if let computer = loaded.computer, computer.task != nil || !computer.actions.isEmpty { activity(computer) }
        let count = loaded.tasks.count
        Button { expanded.toggle() } label: {
            HStack(spacing: 8) {
                Text(loaded.warning != nil ? ui("Scheduled tasks") : count == 1 ? ui("1 scheduled task") : ui("\(count.formatted()) scheduled tasks"))
                    .pageText(14, 20, .medium).frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("expand", size: 16).rotationEffect(.degrees(expanded ? 0 : -90))
            }
            .foregroundStyle(Theme.text).frame(minHeight: 36).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.section.activity")
        if expanded {
            ForEach(index.richPages ? Array(loaded.tasks.prefix(3)) : loaded.tasks) { item in
                WorkspaceTaskRow(icon: item.icon, title: item.name, detail: item.next(ui), id: "task.\(item.id)") { selected = item }
            }
            if index.richPages && count > 3 { PanelMore(title: ui("See all scheduled tasks"), id: "tasks-all") { showingAll = true } }
            if count == 0 && loaded.warning == nil {
                PanelNote(text: ui("No scheduled tasks. Ask OpenOx in chat to arrange one."), id: "schedule-empty")
            }
            if let readiness = loaded.readiness, loaded.tasks.contains(where: { !$0.reminder }) {
                WorkspaceRunsOn(readiness: readiness) { open("computer") }.padding(EdgeInsets(top: 6, leading: 12, bottom: 2, trailing: 12))
            }
            if !loaded.past.isEmpty || !loaded.followUps.isEmpty {
                WorkspaceTaskHistory(past: loaded.past, followUps: loaded.followUps, id: "task-past", open: $showingPast, shown: $shownPast, choose: { selected = $0 }, follow: { followed = $0 })
            }
        }
        if let warning = loaded.warning { PanelProblem(text: ui.explained(warning), id: "reminders") { retry += 1 } }
        if !loaded.checks.isEmpty {
            PanelHeading(title: ui("Public page checks"))
            ForEach(loaded.checks) { check in
                PanelRow(icon: "globe", title: check.name, id: "watch.\(check.id)",
                         details: [check.lastError.map { ui.host($0) } ?? (check.enabled ? ui(LocalizedStringResource("watch.on", defaultValue: "Scheduled")) : ui("Paused"))]) {
                    open("activity/watches/" + check.id)
                } trailing: { GlyphIcon("chevron", size: 14).foregroundStyle(Theme.text) }
                Theme.cardRule.frame(height: 1)
            }
        }
    }

    @ViewBuilder private func activity(_ computer: WorkspaceClient.ComputerActivity) -> some View {
        PanelHeading(title: ui("On \(computer.name)"), id: "computer-activity")
        if let task = computer.task {
            let chat = name(task.conversation, task.chat, main: task.mainChat)
            let words = switch task.state {
            case .working: ui("Working in “\(chat)”")
            case .paused: ui("Paused in “\(chat)”")
            case .stopped: ui("Stopped at the Mac")
            }
            PanelNote(text: words, id: "computer-state")
        }
        ForEach(Array(computer.actions.prefix(8).enumerated()), id: \.offset) { place, action in
            let when = (try? WorkspaceClient.TrackedGoal.date(action.at)).map { ui.when($0) }
            PanelRow(icon: "monitor", title: words(action), id: "computer-action.\(place)",
                     details: [[name(action.conversation, action.chat, main: action.mainChat), when].compactMap { $0 }.joined(separator: " · ")]) {
                open("c/\(action.conversation)")
            } trailing: { EmptyView() }
            Theme.cardRule.frame(height: 1)
        }
    }

    private func name(_ id: Int, _ title: String, main: Bool?) -> String {
        if main == true || id == index.main { return ui("Main chat") }
        let listed = index.chats.first { $0.id == id }?.title ?? ""
        return !listed.isEmpty ? listed : title.isEmpty ? ui("New conversation") : title
    }

    private func words(_ action: WorkspaceClient.ComputerActivity.Action) -> String {
        let app = action.app?.name ?? ui("the app in front")
        return switch action.action {
        case "open_app": ui("Opened \(app)")
        case "observe", "look": ui("Looked at \(app)")
        case "double_click": ui("Double-clicked in \(app)")
        case "right_click": ui("Right-clicked in \(app)")
        case "type": ui("Typed in \(app)")
        case "press": ui("Pressed a key in \(app)")
        case "scroll": ui("Scrolled in \(app)")
        case "drag": ui("Dragged in \(app)")
        case "handoff": ui("Handed to you in \(app)")
        case "paused": ui("Paused while you used the Mac")
        case "stopped": ui("Stopped at the Mac")
        default: ui("Clicked in \(app)")
        }
    }

    private func load() async {
        do {
            async let checks = client.pageChecks()
            async let readiness = index.alwaysOn ? try? client.readiness() : nil
            async let computer = index.computerUse ? try? client.computerActivity() : nil
            let work = try await client.agentWork(includeReminders: index.proactiveAgent)
            // Decision 0295: the list and its count are what is running or waiting; the rest is History, what can go on first.
            func rank(_ item: WorkspaceClient.ScheduledTask) -> Date { item.phase == .paused ? .distantFuture : item.endedAt ?? .distantPast }
            let next = Loaded(tasks: work.tasks.filter { $0.phase == .live }, past: work.tasks.filter { $0.phase != .live }.sorted {
                rank($0) == rank($1) ? $0.name.localizedCompare($1.name) == .orderedAscending : rank($0) > rank($1)
            }, followUps: work.followUps, checks: try await checks, warning: work.warning, readiness: await readiness, computer: await computer)
            guard !Task.isCancelled, session.uses(client) else { return }
            loaded = next
            problem = nil
            ready()
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            if let fail { fail(error) } else { problem = ui.unread(error) }
        }
    }
}

/// Every scheduled task, by how it repeats, with the History closed below.
private struct WorkspaceAllTasks: View {
    @Environment(\.workspaceStrings) private var ui
    let tasks, past: [WorkspaceClient.ScheduledTask]
    let followUps: [WorkspaceClient.FollowUp]
    let readiness: WorkspaceClient.Readiness?
    let session: WorkspaceSession
    let client: WorkspaceClient
    let open: (String) -> Void
    let close: () -> Void
    @State private var history = false
    @State private var shown = 10
    @State private var selected: WorkspaceClient.ScheduledTask?
    @State private var followed: WorkspaceClient.FollowUp?

    var body: some View {
        let schedules = tasks.contains { !$0.reminder }
        PanelDialog {
            VStack(alignment: .leading, spacing: 0) {
                Text(ui("Scheduled tasks")).pageText(18, 26, .semibold).padding(.trailing, 36).accessibilityAddTraits(.isHeader)
                if schedules, let readiness { WorkspaceRunsOn(readiness: readiness, size: 15, line: 21) { open("computer") }.padding(.top, -6) }
                ForEach(WorkspaceClient.ScheduledTask.Group.allCases, id: \.self) { group in
                    let rows = tasks.filter { $0.group == group }
                    if !rows.isEmpty {
                        Text(group.title(ui)).pageText(14, 20, .semibold).padding(.top, 16).padding(.bottom, 4).accessibilityAddTraits(.isHeader)
                        ForEach(rows) { item in
                            WorkspaceTaskRow(icon: item.icon, title: item.name, detail: item.next(ui), id: "task.\(item.id)") { selected = item }
                        }
                    }
                }
                if !past.isEmpty || !followUps.isEmpty {
                    WorkspaceTaskHistory(past: past, followUps: followUps, id: "tasks-all-history", open: $history, shown: $shown, choose: { selected = $0 }, follow: { followed = $0 })
                }
            }
            .padding(EdgeInsets(top: 17, leading: 24, bottom: 24, trailing: 24))
            .overlay(alignment: .topTrailing) {
                PageIconButton(icon: "close", title: ui("Close"), id: "tasks-close", side: 28, size: 18, action: close).keyboardShortcut(.cancelAction).padding(16)
            }
        }
        .sheet(item: $selected) { item in
            WorkspaceTaskDetail(item: item, session: session, client: client, readiness: readiness, changed: close, open: open)
        }
        .sheet(item: $followed) { row in WorkspaceFollowUpDetail(row: row, session: session, client: client, changed: close) }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }
}

private extension WorkspaceClient.ScheduledTask.Group {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .reminders: ui("Reminders")
        case .daily: ui("Daily")
        case .weekly: ui("Weekly")
        }
    }
}

/// The word for where something stands, at the top of its dialog.
struct DialogState: View {
    let text: String
    var body: some View {
        Text(verbatim: text).pageText(13, 19.5, .semibold).foregroundStyle(Color.workspaceBackground).padding(.horizontal, 10).frame(minHeight: 26)
            .background(Theme.text, in: RoundedRectangle(cornerRadius: 6)).accessibilityIdentifier("workspace.task-state")
    }
}

/// What a task that repeats does, and what it may do.
struct TaskAuthorization: View {
    @Environment(\.workspaceStrings) private var ui
    let authorization: WorkspaceClient.ScheduledTask.Authorization
    let accent: WorkspaceAppearance.Accent

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ui("What it does")).pageText(15, 22.5, .semibold).accessibilityAddTraits(.isHeader)
            WorkspaceTaskLimits(description: authorization.description, saved: true, accent: accent)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.task-authorization")
    }
}

struct WorkspaceTaskDetail: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.ScheduledTask
    let session: WorkspaceSession
    let client: WorkspaceClient
    var readiness: WorkspaceClient.Readiness?
    /// The task was changed or is gone.
    var changed: () -> Void = {}
    /// Goes to a page of the workspace once this dialog is gone; where nothing else has to close first, the session does.
    var open: ((String) -> Void)?
    @State private var fresh: WorkspaceClient.ScheduledTask?
    @State private var leaving: String?
    @State private var expanded = false
    @State private var visible = 5
    @State private var working = false
    @State private var problem: String?
    @State private var deleting = false
    @State private var editing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    private var task: WorkspaceClient.ScheduledTask { fresh ?? item }

    var body: some View {
        PanelDialog {
            VStack(alignment: .leading, spacing: 0) {
                DialogState(text: task.stateTitle(ui))
                Text(verbatim: task.name).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).padding(.trailing, task.changeable ? 72 : 36)
                    .padding(.top, 17).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.task-title")
                Text(verbatim: task.line(ui)).pageText(14, 20).fixedSize(horizontal: false, vertical: true).foregroundStyle(Theme.workspaceSecondary)
                    .padding(.top, 4).accessibilityIdentifier("workspace.task-rule")
                if task.phase == .live, !task.reminder, let readiness {
                    WorkspaceRunsOn(readiness: readiness, size: 15, line: 21) { leave("computer") }.padding(.top, 6)
                }
                if let authorization = task.authorization { TaskAuthorization(authorization: authorization, accent: session.palette).padding(.top, 16) }
                PanelDisclosure(title: ui("Run history"), id: "task-history", expanded: $expanded, height: task.authorization == nil ? 26 : 44)
                    .padding(.top, task.authorization == nil ? 16 : 12)
                if expanded { runs.padding(.top, 8) }
                if let problem {
                    Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 12).accessibilityIdentifier("workspace.task-failed")
                }
                HStack(spacing: 8) {
                    if task.reminder {
                        Button(ui("View permissions")) { leave("settings/permissions") }.buttonStyle(PageButtonStyle(wide: true)).accessibilityIdentifier("workspace.task-permissions")
                    } else if task.phase != .ended {
                        // Decision 0295: a task is paused, resumed and deleted where it is looked at.
                        Button(task.phase == .live ? ui("Pause") : ui("Resume")) { Task { await toggle() } }.buttonStyle(PageButtonStyle(wide: true))
                            .accessibilityIdentifier("workspace.task-toggle")
                    }
                    Button(ui("Delete")) { deleting = true }.buttonStyle(PageButtonStyle(kind: .danger, wide: true, back: Theme.deletion))
                        .accessibilityIdentifier("workspace.task-delete")
                }
                .padding(.top, task.authorization == nil ? 40 : 12).disabled(working)
                if !task.reminder && task.phase != .ended {
                    Button { leave("settings/permissions/scheduledTasks/" + task.id) } label: {
                        Text(ui("View permissions")).pageText(13, 19.5, .medium).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 12).frame(minHeight: 36).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).frame(maxWidth: .infinity).padding(.top, 8).padding(.bottom, -8).accessibilityIdentifier("workspace.task-permissions")
                }
            }
            .padding(EdgeInsets(top: 17, leading: 24, bottom: 24, trailing: 24))
            .overlay(alignment: .topTrailing) {
                HStack(spacing: 8) {
                    if task.changeable { PageIconButton(icon: "pencil", title: ui("Edit"), id: "task-edit", side: 28, size: 18) { editing = true } }
                    PageIconButton(icon: "close", title: ui("Close"), id: open == nil ? "goal-task-close" : "task-close", side: 28, size: 18) { dismiss() }
                        .keyboardShortcut(.cancelAction)
                }
                .padding(16)
            }
        }
        .alert(ui("Delete this scheduled task?"), isPresented: $deleting) {
            Button(ui("Delete"), role: .destructive) { Task { await remove() } }.accessibilityIdentifier("workspace.task-delete-confirm")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("It won’t run or remind you again.")) }
        .sheet(isPresented: $editing) {
            if task.reminder {
                WorkspaceTodoEditor(id: task.id, client: client, session: session) { saved() }
            } else {
                WorkspaceTaskEditor(task: task, client: client, session: session) { saved() }
            }
        }
        .onDisappear { if let leaving { session.navigate(leaving) } }
        #if os(iOS)
        .presentationDetents(typeSize >= .xxLarge || task.authorization != nil ? [.large] : [.height(420), .large])
        #endif
    }

    private func saved() {
        session.tasksChanged()
        changed()
        dismiss()
    }

    private func leave(_ path: String) {
        dismiss()
        if let open { open(path) } else { leaving = path }
    }

    private func toggle() async {
        let on = task.phase != .live
        await change {
            try await client.setTask(task, enabled: on)
            fresh = try await client.agentWork(includeReminders: false).tasks.first { $0.id == item.id } ?? fresh
            if !on { session.notice = "Paused. You can resume it from History." }
        }
    }

    private func remove() async {
        await change {
            try await client.deleteTask(task)
            changed()
            dismiss()
        }
    }

    private func change(_ work: () async throws -> Void) async {
        guard !working else { return }
        guard session.uses(client) else { problem = ui("Couldn’t confirm the change. Reopen the task to check."); return }
        working = true
        problem = nil
        defer { working = false }
        do {
            try await work()
            session.tasksChanged()
        } catch {
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }

    private var runs: some View {
        VStack(alignment: .leading, spacing: 8) {
            if task.history.isEmpty {
                Text(ui("Has not run yet")).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary).padding(.top, 4).accessibilityIdentifier("workspace.task-no-runs")
            }
            ForEach(Array(task.history.prefix(visible).enumerated()), id: \.offset) { _, run in
                HStack(spacing: 8) {
                    mark(run)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: run.line(ui))
                        if let heard = ui.heard(said: run.said, told: run.told, note: run.note ?? (run.result == nil ? run.said : nil), result: run.result) { Text(verbatim: heard) }
                    }
                    .pageText(12, 16).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: run.time(ui)).pageText(12, 16)
                }
                .foregroundStyle(Theme.workspaceSecondary).accessibilityElement(children: .combine)
            }
            if task.history.count > visible {
                Button { visible += 10 } label: { Text(ui("See more")).pageText(13, 20, .medium).padding(.horizontal, 10).frame(minHeight: 28).contentShape(Rectangle()) }
                    .buttonStyle(WorkspacePress()).frame(maxWidth: .infinity).accessibilityIdentifier("workspace.task-more")
            }
        }
    }

    @ViewBuilder private func mark(_ run: WorkspaceClient.ScheduledTask.Run) -> some View {
        if run.result == "unknown" { Circle().strokeBorder(Theme.faint, lineWidth: 1.5).frame(width: 8, height: 8) }
        else {
            Circle().fill(run.result == "not_met" || run.result == nil && run.outcome == "cancelled" ? Theme.faint : run.result == nil && run.outcome == "failed" ? Theme.bad : Theme.good)
                .frame(width: 8, height: 8)
        }
    }
}
