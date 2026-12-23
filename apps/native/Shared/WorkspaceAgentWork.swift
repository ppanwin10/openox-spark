import SwiftUI

private struct TaskDisclosure: View {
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
        .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
        .accessibilityIdentifier("workspace.\(id)")
    }
}

struct WorkspaceAgentWork: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let open: (String) -> Void
    @State private var tasks: [WorkspaceClient.ScheduledTask]?
    @State private var checks: [WorkspaceClient.PageCheck] = []
    @State private var taskFailure = false
    @State private var checkFailure = false
    @State private var retryTasks = 0
    @State private var retryChecks = 0
    @State private var expanded = true
    @State private var showingAll = false
    @State private var pending: WorkspaceClient.ScheduledTask?
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var noteSize: CGFloat = 13

    private var refresh: String { "\(session.reload)-\(session.taskRevision)" }
    private var heading: String {
        guard let tasks else { return String(localized: "Scheduled tasks") }
        return tasks.count == 1 ? String(localized: "1 scheduled task") : String(localized: "\(tasks.count.formatted()) scheduled tasks")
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
                            Text(String(localized: "No scheduled tasks. Ask your agent in chat to arrange one."))
                                .font(.system(size: noteSize)).foregroundStyle(Theme.workspaceSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.top, 4).padding(.bottom, 12)
                                .accessibilityIdentifier("workspace.schedule-empty")
                        } else {
                            Text(String(localized: "No scheduled tasks")).font(.callout).foregroundStyle(Theme.secondaryText)
                        }
                    } else {
                        AgentTaskRows(tasks: index.richPages ? Array(tasks.prefix(3)) : tasks, grouped: false, permissions: permissions)
                        if index.richPages && tasks.count > 3 {
                            Button { showingAll = true } label: {
                                Text(String(localized: "See all scheduled tasks")).font(.callout.weight(.medium))
                                    .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.tasks-all")
                        }
                    }
                } else { ProgressView().frame(maxWidth: .infinity) }
            }
            if checkFailure || !checks.isEmpty {
                Text(String(localized: "Public page checks")).font(.body.weight(.medium)).padding(.top, 8).accessibilityAddTraits(.isHeader)
                if checkFailure { retry(id: "checks") { retryChecks += 1 } }
                ForEach(checks) { check in
                    Button { open("activity/watches/" + check.id) } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "globe").accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: check.name).font(.callout.weight(.medium))
                                Text(verbatim: check.lastError ?? (check.enabled ? String(localized: "Scheduled") : String(localized: "Paused")))
                                    .foregroundStyle(Theme.secondaryText).font(.footnote)
                            }
                            Spacer()
                            Image(systemName: "arrow.up.forward").font(.caption).accessibilityHidden(true)
                        }
                        .frame(minHeight: 50).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading)
                    .accessibilityHint(String(localized: "Open full workspace"))
                    .accessibilityIdentifier("workspace.watch.\(check.id)")
                    Divider()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(refresh)-\(retryTasks)") {
            taskFailure = false
            do {
                let current = try await client.scheduledTasks(includeReminders: index.proactiveAgent)
                guard !Task.isCancelled, session.uses(client) else { return }
                tasks = current
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                tasks = nil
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
            if let pending { self.pending = nil; permissions(pending) }
        }) {
            VStack(spacing: 8) {
                HStack {
                    Text(String(localized: "Scheduled tasks")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "tasks-close", size: 44) {
                        showingAll = false
                    }.keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    if let tasks {
                        AgentTaskRows(tasks: tasks, grouped: true) { item in
                            pending = item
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

    private func permissions(_ item: WorkspaceClient.ScheduledTask) {
        guard tasks?.contains(item) == true else {
            session.notice = String(localized: "The original item isn’t available. Nothing was recreated.")
            return
        }
        open(item.reminder ? "settings/permissions" : "settings/permissions/scheduledTasks/" + item.id)
    }

    private func retry(id: String, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading) {
            Text(String(localized: "Couldn’t load this list.")).font(.callout)
            Button(action: action) {
                Text(String(localized: "Try Again")).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.retry-\(id)")
        }
    }
}

private struct AgentTaskRows: View {
    let tasks: [WorkspaceClient.ScheduledTask]
    let grouped: Bool
    let permissions: (WorkspaceClient.ScheduledTask) -> Void
    @State private var selected: WorkspaceClient.ScheduledTask?
    @State private var pending: WorkspaceClient.ScheduledTask?

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            if grouped {
                ForEach(WorkspaceClient.ScheduledTask.Group.allCases, id: \.self) { group in
                    let rows = tasks.filter { $0.group == group }
                    if !rows.isEmpty {
                        Text(group.title).font(.headline).padding(.top, 12).accessibilityAddTraits(.isHeader)
                        ForEach(rows) { row($0) }
                    }
                }
            } else { ForEach(tasks) { row($0) } }
        }
        .onChange(of: tasks) { _, current in
            if let selected, !current.contains(selected) { self.selected = nil }
        }
        .sheet(item: $selected, onDismiss: {
            if let pending { self.pending = nil; permissions(pending) }
        }) { item in
            WorkspaceTaskDetail(item: item) { pending = item }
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
                    Text(verbatim: item.name).font(.callout.weight(.medium))
                    Text(verbatim: item.listTime)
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
    var listTime: String {
        if state == "pending" || state == "active" { return when != nil ? time : summary ?? stateTitle }
        return [stateTitle, summary ?? (when == nil ? nil : time)].compactMap { $0 }.joined(separator: " · ")
    }
}

private extension WorkspaceClient.ScheduledTask.Group {
    var title: String {
        switch self {
        case .reminders: String(localized: "Reminders")
        case .daily: String(localized: "Daily")
        case .weekly: String(localized: "Weekly")
        }
    }
}

struct WorkspaceTaskDetail: View {
    let item: WorkspaceClient.ScheduledTask
    var permissions: (() -> Void)?
    @State private var expanded = false
    @State private var visible = 5
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(verbatim: item.stateTitle).font(.callout.weight(.semibold))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: RoundedRectangle(cornerRadius: 6))
                    .accessibilityIdentifier("workspace.task-state")
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark",
                                id: permissions == nil ? "goal-task-close" : "task-close", size: 44) {
                    dismiss()
                }.keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: item.name).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if item.when != nil && (item.summary == nil || item.state == "active") {
                            Text(verbatim: item.time).foregroundStyle(Theme.secondaryText)
                                .accessibilityIdentifier("workspace.goal-task-time")
                        }
                        if let summary = item.summary {
                            Text(verbatim: summary).foregroundStyle(Theme.secondaryText)
                                .accessibilityIdentifier("workspace.task-rule")
                        }
                    }
                    if let permissions {
                        TaskDisclosure(title: String(localized: "Run history"), id: "task-history", expanded: $expanded)
                        if expanded { runs }
                        Button { permissions(); dismiss() } label: {
                            Label(String(localized: "View permissions"), systemImage: "arrow.up.forward")
                                .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                                .background(Theme.surface, in: Capsule()).contentShape(Capsule())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityHint(String(localized: "Open full workspace"))
                        .accessibilityIdentifier("workspace.task-permissions")
                    } else {
                        Text(String(localized: "Run history")).font(.headline).padding(.top, 12)
                        runs
                    }
                    Text(String(localized: "Manage this task in the full workspace.")).font(.callout).foregroundStyle(Theme.secondaryText)
                        .accessibilityIdentifier("workspace.task-guidance")
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 420, height: 320)
        #else
        .presentationDetents(typeSize >= .xxLarge ? [.large] : [.height(360), .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    @ViewBuilder private var runs: some View {
        if item.history.isEmpty {
            Text(String(localized: "No runs yet.")).foregroundStyle(Theme.secondaryText)
                .accessibilityIdentifier("workspace.task-no-runs")
        }
        let count = permissions == nil ? item.history.count : visible
        ForEach(Array(item.history.prefix(count).enumerated()), id: \.offset) { _, run in
            Text(verbatim: "\(Date(timeIntervalSince1970: run.at / 1000).formatted()) · \(run.label)")
            if let due = run.asleepAt {
                Text(String(localized: "The Mac was asleep at \(Date(timeIntervalSince1970: due / 1000).formatted())."))
                    .font(.footnote).foregroundStyle(Theme.secondaryText)
            }
        }
        if item.history.count > count {
            Button { visible += 10 } label: {
                Text(String(localized: "See more")).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.task-more")
        }
    }
}
