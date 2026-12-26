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

struct WorkspaceAgentWork: View {
    @Environment(\.workspaceStrings) private var ui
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
                        AgentTaskRows(tasks: index.richPages ? Array(tasks.prefix(3)) : tasks, grouped: false, session: session, client: client, permissions: permissions)
                        if index.richPages && tasks.count > 3 {
                            Button { showingAll = true } label: {
                                Text(ui("See all scheduled tasks")).font(.callout.weight(.medium))
                                    .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.tasks-all")
                        }
                    }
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
                    Text(ui("Scheduled tasks")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: ui("Close"), icon: "xmark", id: "tasks-close", size: 44) {
                        showingAll = false
                    }.keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    if let tasks {
                        AgentTaskRows(tasks: tasks, grouped: true, session: session, client: client) { item in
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
            session.notice = "The original item isn’t available. Nothing was recreated."
            return
        }
        open(item.reminder ? "settings/permissions" : "settings/permissions/scheduledTasks/" + item.id)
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
    let permissions: (WorkspaceClient.ScheduledTask) -> Void
    @State private var selected: WorkspaceClient.ScheduledTask?
    @State private var pending: WorkspaceClient.ScheduledTask?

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
            if let pending { self.pending = nil; permissions(pending) }
        }) { item in
            WorkspaceTaskDetail(item: item, session: session, client: client) { pending = item }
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
                    Text(verbatim: item.listTime(ui))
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
    var permissions: (() -> Void)?
    @State private var expanded = false
    @State private var visible = 5
    @State private var revoking = false
    @State private var revoked = false
    @State private var revokeError = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(verbatim: revoked ? ui("Access revoked") : item.stateTitle(ui)).font(.callout.weight(.semibold))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: RoundedRectangle(cornerRadius: 6))
                    .accessibilityIdentifier("workspace.task-state")
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark",
                                id: permissions == nil ? "goal-task-close" : "task-close", size: 44) {
                    dismiss()
                }.keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: item.name).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if item.when != nil && (item.summary == nil || item.state == "active") {
                            Text(verbatim: item.time(ui)).foregroundStyle(Theme.secondaryText)
                                .accessibilityIdentifier("workspace.goal-task-time")
                        }
                        if let summary = item.summary {
                            Text(verbatim: summary.description(ui)).foregroundStyle(Theme.secondaryText)
                                .accessibilityIdentifier("workspace.task-rule")
                        }
                    }
                    if let grant = item.authorization {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(ui("Task permissions")).font(.headline).accessibilityAddTraits(.isHeader)
                            Text(verbatim: ui.taskPermissionText(grant.description)).font(.callout)
                                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.task-authorization")
                            if revoked || grant.revokedAt != nil {
                                Text(ui("Access revoked")).accessibilityIdentifier("workspace.task-revoked")
                            } else if item.state != "expired" && item.state != "completed" {
                                Button(role: .destructive) { Task { await revoke() } } label: {
                                    Text(ui("Revoke access and stop")).font(.body.weight(.medium))
                                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, minHeight: 44).background(Theme.surface, in: Capsule())
                                        .contentShape(Capsule())
                                }
                                .buttonStyle(WorkspacePress()).disabled(revoking).accessibilityIdentifier("workspace.task-revoke")
                                if revokeError { Text(ui("Couldn’t confirm revocation. Reopen the task to check.")).font(.callout) }
                            }
                        }
                    }
                    if let permissions {
                        TaskDisclosure(title: ui("Run history"), id: "task-history", expanded: $expanded)
                        if expanded { runs }
                        Button { permissions(); dismiss() } label: {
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
                    if item.authorization == nil {
                        Text(ui("Manage this task in the full workspace.")).font(.callout).foregroundStyle(Theme.secondaryText)
                            .accessibilityIdentifier("workspace.task-guidance")
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 420, height: item.authorization == nil ? 320 : 560)
        #else
        .presentationDetents(typeSize >= .xxLarge || item.authorization != nil ? [.large] : [.height(360), .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    private func revoke() async {
        guard !revoking, !revoked else { return }
        guard session.uses(client) else { revokeError = true; return }
        revoking = true
        revokeError = false
        defer { revoking = false }
        do {
            try await client.revokeTask(item)
            if session.uses(client) { revoked = true }
        } catch {
            session.accessFailed(error, from: client)
            revokeError = true
        }
    }

    @ViewBuilder private var runs: some View {
        if item.history.isEmpty {
            Text(ui("No runs yet.")).foregroundStyle(Theme.secondaryText)
                .accessibilityIdentifier("workspace.task-no-runs")
        }
        let count = permissions == nil ? item.history.count : visible
        ForEach(Array(item.history.prefix(count).enumerated()), id: \.offset) { _, run in
            Text(verbatim: "\(Date(timeIntervalSince1970: run.at / 1000).formatted()) · \(run.label(ui))")
            if let note = run.note {
                Text(verbatim: ui.catalog(note)).font(.callout).foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let due = run.asleepAt {
                Text(ui("The Mac was asleep at \(Date(timeIntervalSince1970: due / 1000).formatted())."))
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
