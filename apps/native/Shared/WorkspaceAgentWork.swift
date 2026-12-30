import SwiftUI

private struct TaskDisclosure: View {
    @Environment(\.workspaceStrings) private var ui
    let title, id: String
    @Binding var expanded: Bool
    var polished = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @ScaledMetric(relativeTo: .subheadline) private var sectionSize: CGFloat = 14

    var body: some View {
        Button {
            withAnimation(reduced ? nil : .smooth(duration: 0.38)) { expanded.toggle() }
        } label: {
            HStack {
                Text(verbatim: title).font(polished ? .system(size: sectionSize, weight: .medium) : .body.weight(.medium))
                    .multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.right").font(.caption.bold())
                    .rotationEffect(.degrees(expanded ? 90 : 0)).accessibilityHidden(true)
            }
            .frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed"))
        .accessibilityIdentifier("workspace.\(id)")
    }
}

/// What a task does and may do: its words, a labelled row for each limit, then what it is allowed. A line of the Host's that this app doesn't know is shown as it came.
struct WorkspaceTaskScope: View {
    private enum Label { case when, checks, runs, until, window, model }
    private enum Value { case text(String), date(Date), times(WorkspaceClient.ScheduledTask.Recurrence), untilStopped, nothing }

    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .callout) private var labelWidth: CGFloat = 104
    private var name: String?
    private var prompt = ""
    private var rows: [(label: Label, value: Value)] = []
    private var can: [String] = []
    private var notes: [String] = []

    /// One wait, or work from before a task listed what it may do.
    init(prompt: String, condition: String?) {
        self.prompt = prompt
        if let condition { rows = [(.when, .text(condition))] }
    }

    /// The Host's own description of a repeating task. `saved`: its name, times and end stand above it already.
    init(description: String, saved: Bool = false) {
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
            case "Run the selected model and save results in this task:": rows.append((.model, .text(plain(rest.popFirst() ?? ""))))
            case "Until you stop it.": if !saved { rows.append((.until, .untilStopped)) }
            case "Ends (UTC):":
                let end = rest.popFirst() ?? ""
                if !saved { rows.append((.until, (try? Date(end, strategy: .iso8601)).map(Value.date) ?? .text(end))) }
            case "It can only do what is listed. You can pause or delete it at any time.",
                 "Other actions are skipped and recorded. No passwords, payments, sending or deletion.": notes.append(line)
            default:
                if let recurrence = Self.recurrence(line) { if !saved { rows.append((times, .times(recurrence))) } } else if !line.isEmpty { can.append(line) }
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
        case .model: ui("Model")
        }
    }

    private func text(_ value: Value) -> String {
        switch value {
        case .text(let text): text
        case .date(let date): ui.moment(date.timeIntervalSince1970 * 1_000)
        case .times(let recurrence): recurrence.description(ui)
        case .untilStopped: ui("You stop it")
        case .nothing: ui("None")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                if let name { Text(verbatim: name).font(.headline) }
                Text(verbatim: prompt)
            }
            if !rows.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        let stacked = typeSize.isAccessibilitySize
                        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
                        layout {
                            Text(verbatim: title(row.label)).foregroundStyle(Theme.secondaryText).frame(width: stacked ? nil : labelWidth, alignment: .leading)
                            Text(verbatim: text(row.value))
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            if !can.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text(ui("It can")).foregroundStyle(Theme.secondaryText)
                    ForEach(can, id: \.self) { line in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: "checkmark").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                            Text(verbatim: ui.catalog(line))
                        }
                    }
                }
            }
            if !notes.isEmpty {
                Text(verbatim: notes.map(ui.catalog).joined(separator: ui.formatLocale.language.languageCode == .chinese ? "" : " ")).font(.footnote).foregroundStyle(Theme.secondaryText)
            }
        }
        .font(.callout).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct WorkspaceAgentWork: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let open: (String) -> Void
    @State private var tasks: [WorkspaceClient.ScheduledTask]?
    @State private var past: [WorkspaceClient.ScheduledTask] = []
    @State private var followUps: [WorkspaceClient.FollowUp] = []
    @State private var showingPast = false
    @State private var shownPast = 20
    @State private var checks: [WorkspaceClient.PageCheck] = []
    @State private var taskFailure = false
    @State private var checkFailure = false
    @State private var retryTasks = 0
    @State private var retryChecks = 0
    @State private var expanded = true
    @State private var showingAll = false
    @State private var pending: (item: WorkspaceClient.ScheduledTask, path: String)?
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var noteSize: CGFloat = 13

    private var refresh: String { "\(session.reload)-\(session.taskRevision)" }
    private var heading: String {
        guard let tasks else { return ui("Scheduled tasks") }
        return tasks.count == 1 ? ui("1 scheduled task") : ui("\(tasks.count.formatted()) scheduled tasks")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            TaskDisclosure(title: heading, id: "section.activity", expanded: $expanded, polished: index.polishedIdentity)
                .disabled(tasks == nil)
            if taskFailure {
                retry(id: "tasks") { retryTasks += 1 }
            } else if expanded {
                if let tasks {
                    if tasks.isEmpty {
                        if index.polishedIdentity {
                            Text(ui("No scheduled tasks. Ask your agent in chat to arrange one."))
                                .font(.system(size: noteSize)).foregroundStyle(Theme.workspaceSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.top, 4).padding(.bottom, 12)
                                .accessibilityIdentifier("workspace.schedule-empty")
                        } else {
                            Text(ui("No scheduled tasks")).font(.callout).foregroundStyle(Theme.secondaryText)
                        }
                    } else {
                        AgentTaskRows(tasks: index.richPages ? Array(tasks.prefix(3)) : tasks, grouped: false, session: session, client: client, follow: follow)
                        if index.richPages && tasks.count > 3 {
                            Button { showingAll = true } label: {
                                Text(ui("See all scheduled tasks")).font(.callout.weight(.medium))
                                    .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.tasks-all")
                        }
                    }
                    if !past.isEmpty || !followUps.isEmpty { history }
                } else { ProgressView().frame(maxWidth: .infinity) }
            }
            if checkFailure || !checks.isEmpty {
                Text(ui("Public page checks")).font(.body.weight(.medium)).padding(.top, 8).accessibilityAddTraits(.isHeader)
                if checkFailure { retry(id: "checks") { retryChecks += 1 } }
                ForEach(checks) { check in
                    Button { open("activity/watches/" + check.id) } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "globe").accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: check.name).font(.callout.weight(.medium))
                                Text(verbatim: check.lastError ?? (check.enabled ? ui("Scheduled") : ui("Paused")))
                                    .foregroundStyle(Theme.secondaryText).font(.footnote)
                            }
                            Spacer()
                            Image(systemName: "arrow.up.forward").font(.caption).accessibilityHidden(true)
                        }
                        .frame(minHeight: 50).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading)
                    .accessibilityHint(ui("Open full workspace"))
                    .accessibilityIdentifier("workspace.watch.\(check.id)")
                    Divider()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(refresh)-\(retryTasks)") {
            taskFailure = false
            do {
                let current = try await client.agentWork(includeReminders: index.proactiveAgent)
                guard !Task.isCancelled, session.uses(client) else { return }
                // Decision 0295: the list and its count are what is running or waiting; the rest is History, what can go on first.
                tasks = current.tasks.filter { $0.phase == .live }
                past = current.tasks.filter { $0.phase != .live }.sorted {
                    ($0.phase == .paused ? .distantFuture : $0.endedAt ?? .distantPast) > ($1.phase == .paused ? .distantFuture : $1.endedAt ?? .distantPast)
                }
                followUps = current.followUps
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                tasks = nil
                past = []
                followUps = []
                taskFailure = true
            }
        }
        .task(id: "\(refresh)-\(retryChecks)") {
            checkFailure = false
            do {
                let current = try await client.pageChecks()
                guard !Task.isCancelled, session.uses(client) else { return }
                checks = current
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                checks = []
                checkFailure = true
            }
        }
        .sheet(isPresented: $showingAll, onDismiss: {
            if let pending { self.pending = nil; follow(pending.item, pending.path) }
        }) {
            VStack(spacing: 8) {
                HStack {
                    Text(ui("Scheduled tasks")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: ui("Close"), icon: "xmark", id: "tasks-close", size: 44) {
                        showingAll = false
                    }.keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    if let tasks {
                        AgentTaskRows(tasks: tasks, grouped: true, session: session, client: client) { item, path in
                            pending = (item, path)
                            showingAll = false
                        }
                    } else { retry(id: "all-tasks") { retryTasks += 1 } }
                }
            }
            .padding(16).background(Color.workspaceBackground)
            #if os(macOS)
            .frame(width: 420, height: 460)
            #else
            .presentationDetents(typeSize >= .xxLarge ? [.large] : [.height(472), .large])
            .presentationDragIndicator(.visible)
            .presentationBackground(Color.workspaceBackground)
            #endif
        }
    }

    @ViewBuilder private var history: some View {
        TaskDisclosure(title: ui("History"), id: "task-past", expanded: $showingPast, polished: index.polishedIdentity)
        if showingPast {
            AgentTaskRows(tasks: Array(past.prefix(shownPast)), grouped: false, session: session, client: client, follow: follow)
            if past.count > shownPast {
                Button { shownPast += 20 } label: {
                    Text(ui("See more")).font(.callout.weight(.medium)).frame(maxWidth: .infinity, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.task-past-more")
            }
            if !followUps.isEmpty { WorkspaceFollowUps(rows: followUps, session: session, client: client) { retryTasks += 1 } }
        }
    }

    private func follow(_ item: WorkspaceClient.ScheduledTask, _ path: String) {
        guard tasks?.contains(item) == true || past.contains(item) else {
            session.notice = "The original item isn’t available. Nothing was recreated."
            return
        }
        open(path)
    }

    private func retry(id: String, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading) {
            Text(ui("Couldn’t load this list.")).font(.callout)
            Button(action: action) {
                Text(ui("Try Again")).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.retry-\(id)")
        }
    }
}

private struct AgentTaskRows: View {
    @Environment(\.workspaceStrings) private var ui
    let tasks: [WorkspaceClient.ScheduledTask]
    let grouped: Bool
    let session: WorkspaceSession
    let client: WorkspaceClient
    let follow: (WorkspaceClient.ScheduledTask, String) -> Void
    @State private var selected: WorkspaceClient.ScheduledTask?
    @State private var pending: (item: WorkspaceClient.ScheduledTask, path: String)?

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            if grouped {
                ForEach(WorkspaceClient.ScheduledTask.Group.allCases, id: \.self) { group in
                    let rows = tasks.filter { $0.group == group }
                    if !rows.isEmpty {
                        Text(group.title(ui)).font(.headline).padding(.top, 12).accessibilityAddTraits(.isHeader)
                        ForEach(rows) { row($0) }
                    }
                }
            } else { ForEach(tasks) { row($0) } }
        }
        .onChange(of: tasks) { _, current in
            if let selected, !current.contains(selected) {
                self.selected = selected.authorization == nil ? nil : current.first { $0.id == selected.id }
            }
        }
        .sheet(item: $selected, onDismiss: {
            if let pending { self.pending = nil; follow(pending.item, pending.path) }
        }) { item in
            WorkspaceTaskDetail(item: item, session: session, client: client) { pending = (item, $0) }
        }
    }

    private func row(_ item: WorkspaceClient.ScheduledTask) -> some View {
        Button { selected = item } label: {
            HStack(spacing: 12) {
                Image(systemName: item.group == .reminders ? "clock" : "calendar")
                    .font(.system(size: 16)).foregroundStyle(Theme.secondaryText)
                    .frame(width: 32, height: 32)
                    .background(Theme.surface, in: Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.name).font(.callout.weight(.medium)).foregroundStyle(item.phase == .live ? Theme.text : Theme.secondaryText)
                    Text(verbatim: item.phase == .live ? item.listTime(ui) : item.life(ui))
                        .font(.footnote).foregroundStyle(Theme.secondaryText)
                }
                Spacer(minLength: 0)
            }
            .padding(6).frame(minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading)
        .accessibilityIdentifier("workspace.task.\(item.id)")
    }
}

private extension WorkspaceClient.ScheduledTask {
    func listTime(_ ui: WorkspaceStrings) -> String {
        if waitsForComputer { return stateTitle(ui) }
        if state == "pending" || state == "active" { return when != nil ? time(ui) : summary?.description(ui) ?? stateTitle(ui) }
        return [stateTitle(ui), summary?.description(ui) ?? (when == nil ? nil : time(ui))].compactMap { $0 }.joined(separator: " · ")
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

struct WorkspaceTaskDetail: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.ScheduledTask
    let session: WorkspaceSession
    let client: WorkspaceClient
    /// Opens a page of the full workspace once this sheet is gone; where nothing else has to close first, the session does.
    var open: ((String) -> Void)?
    @State private var leaving: String?
    @State private var expanded = false
    @State private var visible = 5
    @State private var working = false
    @State private var failed = false
    @State private var deleting = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(verbatim: item.stateTitle(ui)).font(.callout.weight(.semibold))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: RoundedRectangle(cornerRadius: 6))
                    .accessibilityIdentifier("workspace.task-state")
                Spacer()
                // Decision 0295: its words, times and end are changed in the full workspace's form, or by asking in a chat.
                if item.changeable {
                    WorkspaceAction(title: ui("Edit"), icon: "pencil", id: "task-edit", size: 44) { leave((item.reminder ? "todos/" : "schedules/") + item.id) }
                        .accessibilityHint(ui("Open full workspace"))
                }
                WorkspaceAction(title: ui("Close"), icon: "xmark",
                                id: open == nil ? "goal-task-close" : "task-close", size: 44) {
                    dismiss()
                }.keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: item.name).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if item.when != nil && item.phase == .live && item.summary != nil {
                            Text(verbatim: item.time(ui)).foregroundStyle(Theme.secondaryText)
                                .accessibilityIdentifier("workspace.goal-task-time")
                        }
                        Text(verbatim: item.life(ui)).foregroundStyle(Theme.secondaryText)
                            .accessibilityIdentifier("workspace.task-rule")
                    }
                    if let scope = item.authorization.map({ WorkspaceTaskScope(description: $0.description, saved: true) })
                        ?? item.prompt.map({ WorkspaceTaskScope(prompt: $0, condition: item.condition) }) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(ui("What it does")).font(.headline).accessibilityAddTraits(.isHeader)
                            scope.accessibilityIdentifier("workspace.task-authorization")
                        }.padding(.top, 4)
                    }
                    if open != nil {
                        TaskDisclosure(title: ui("Run history"), id: "task-history", expanded: $expanded)
                        if expanded { runs }
                        Button { leave(item.reminder ? "settings/permissions" : "settings/permissions/scheduledTasks/" + item.id) } label: {
                            Label(ui("View permissions"), systemImage: "arrow.up.forward")
                                .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                                .background(Theme.surface, in: Capsule()).contentShape(Capsule())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityHint(ui("Open full workspace"))
                        .accessibilityIdentifier("workspace.task-permissions")
                    } else {
                        Text(ui("Run history")).font(.headline).padding(.top, 12)
                        runs
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if failed { Text(ui("Couldn’t confirm the change. Reopen the task to check.")).font(.callout).accessibilityIdentifier("workspace.task-failed") }
            HStack(spacing: 8) {
                // Decision 0295: a task is paused, resumed and deleted where it is looked at. A Goal's check follows its Goal.
                if !item.reminder && item.phase != .ended {
                    action(item.phase == .live ? ui("Pause") : ui("Resume"), id: "task-toggle") { await change { try await client.setTask(item, enabled: item.phase != .live) } }
                }
                action(ui("Delete"), id: "task-delete", destructive: true) { deleting = true }
            }
            .disabled(working)
        }
        .confirmationDialog(ui("Delete this scheduled task?"), isPresented: $deleting, titleVisibility: .visible) {
            Button(ui("Delete"), role: .destructive) { Task { await change { try await client.deleteTask(item) } } }
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("It won’t run or remind you again.")) }
        .onDisappear { if let leaving { session.openFull(leaving) } }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 420, height: item.authorization != nil ? 600 : item.prompt != nil ? 500 : 380)
        #else
        .presentationDetents(typeSize >= .xxLarge || item.authorization != nil || item.prompt != nil ? [.large] : [.height(420), .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    private func leave(_ path: String) {
        if let open { open(path) } else { leaving = path }
        dismiss()
    }

    private func action(_ title: String, id: String, destructive: Bool = false, run: @escaping () async -> Void) -> some View {
        Button { Task { await run() } } label: {
            Text(verbatim: title).font(.body.weight(.medium)).foregroundStyle(destructive ? Theme.danger : Theme.text)
                .frame(maxWidth: .infinity, minHeight: 44).background(Theme.surface, in: Capsule()).contentShape(Capsule())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(id)")
    }

    private func change(_ work: () async throws -> Void) async {
        guard !working else { return }
        guard session.uses(client) else { failed = true; return }
        working = true
        failed = false
        defer { working = false }
        do {
            try await work()
            session.tasksChanged()
            dismiss()
        } catch {
            session.accessFailed(error, from: client)
            failed = true
        }
    }

    @ViewBuilder private var runs: some View {
        if item.history.isEmpty {
            Text(ui("No runs yet.")).foregroundStyle(Theme.secondaryText)
                .accessibilityIdentifier("workspace.task-no-runs")
        }
        let count = open == nil ? item.history.count : visible
        ForEach(Array(item.history.prefix(count).enumerated()), id: \.offset) { _, run in
            Text(verbatim: "\(ui.moment(run.at)) · \(run.label(ui))")
            if let details = run.details(ui) {
                Text(verbatim: details).font(.callout).foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let due = run.asleepAt {
                Text(ui("The Mac was asleep at \(ui.moment(due))."))
                    .font(.footnote).foregroundStyle(Theme.secondaryText)
            }
        }
        if item.history.count > count {
            Button { visible += 10 } label: {
                Text(ui("See more")).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.task-more")
        }
    }
}
