import SwiftUI

struct WorkspaceGoalSheet: View {
    typealias Goal = WorkspaceClient.TrackedGoal
    let review: WorkspaceSession.GoalReview
    let session: WorkspaceSession
    let handoff: (Goal) -> Void
    @State private var current: Goal?
    @State private var renaming = false
    @State private var title = ""
    @State private var discard = false
    @State private var editing = false
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    init(review: WorkspaceSession.GoalReview, session: WorkspaceSession, handoff: @escaping (Goal) -> Void) {
        self.review = review
        self.session = session
        self.handoff = handoff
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
        VStack(alignment: .leading, spacing: 12) {
            if let issue = session.goalIssue {
                GoalProblem(message: issue.localizedDescription) {
                    if dirty { discard = true } else { session.reloadGoals() }
                }
            }
            if let goal = current {
                if renaming { rename(goal) }
                else {
                    HStack(alignment: .top, spacing: 8) {
                        Text(verbatim: goal.goal.title).font(.title3.weight(.semibold)).lineLimit(3)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("workspace.goal-title")
                        GoalMenu(goal: goal, session: session) { title = goal.goal.title; renaming = true }
                            .disabled(session.goalIssue != nil)
                        WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "goal-close", size: 44) {
                            session.goalReview = nil
                        }.keyboardShortcut(.cancelAction)
                    }
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    if let client = session.client, session.uses(client) {
                        GoalDetail(goal: goal, session: session, client: client, edit: { editing = true }, handoff: { handoff(goal) })
                            .disabled(session.goalIssue != nil)
                            .sheet(isPresented: $editing) {
                                WorkspaceRecordEditor(.goal(goal.goal), client: client, session: session) { session.reloadGoals() }
                            }
                    } else { Text(String(localized: "Couldn’t load this list.")) }
                }
            } else if case .area(let area) = review { introduction(area) }
        }
        .padding(.horizontal, 20).padding(.vertical, 18).disabled(locked)
        .overlay { if session.saving { ProgressView().controlSize(.small) } }
        .interactiveDismissDisabled(dirty || session.saving)
        .alert(String(localized: "Discard changes?"), isPresented: $discard) {
            Button(String(localized: "Discard"), role: .destructive) {
                if session.goalIssue != nil { session.reloadGoals() } else { finishRename() }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        }
        #if os(macOS)
        .frame(width: 600, height: current != nil && !renaming ? 510 : nil)
        #else
        .presentationDetents(current != nil && !renaming || typeSize >= .xxLarge || session.goalIssue != nil
                             ? [.large] : [.height(renaming ? 240 : 260), .large])
        .presentationBackground(Color.workspaceBackground)
        #endif
    }

    private func introduction(_ area: GoalArea) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: area.heading).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.goal-intro")
            ScrollView {
                Text(String(localized: "First, we’ll refine the goal together in chat. I’ll ask a few questions to understand what you want. Once it’s set, I’ll track your progress here."))
                    .fixedSize(horizontal: false, vertical: true).foregroundStyle(Theme.secondaryText)
            }
            #if os(macOS)
            .frame(height: 84)
            #endif
            actions(String(localized: "Let’s do it"), enabled: session.goalIssue == nil, cancel: { session.goalReview = nil }) {
                Task { await session.draftGoal(area.draft, subject: area.title) }
            }
        }
    }

    private func finishRename() {
        if case .rename = review { session.goalReview = nil }
        else { renaming = false }
    }

    private func rename(_ goal: Goal) -> some View {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "Rename goal")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            TextField(String(localized: "Title"), text: $title, axis: .vertical).lineLimit(1...3)
                .textFieldStyle(.plain).focused($focused).padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("workspace.goal-name").onAppear { focused = true }
            if name.utf16.count > 200 { Text(String(localized: "Check required fields and text length before saving.")).font(.callout) }
            actions(String(localized: "Save"), enabled: session.goalIssue == nil && name != goal.goal.title && (1...200).contains(name.utf16.count),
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
        HStack(spacing: 12) {
            Spacer(minLength: 0)
            Button(action: cancel) {
                Text(String(localized: "Cancel")).padding(.horizontal, 12).frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
            }.keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.goal-cancel")
            Button(action: perform) {
                Text(verbatim: label).fontWeight(.semibold).padding(.horizontal, 18).padding(.vertical, 8)
                    .frame(minWidth: 48, minHeight: 48).foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: Capsule()).contentShape(Rectangle())
            }
            .disabled(!enabled).opacity(enabled ? 1 : 0.5).accessibilityIdentifier("workspace.goal-confirm")
        }
        .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

private struct GoalDetail: View {
    let goal: WorkspaceClient.TrackedGoal
    let session: WorkspaceSession
    let client: WorkspaceClient
    let edit, handoff: () -> Void
    @State private var tasks: [WorkspaceClient.GoalTask]?
    @State private var problem: String?
    @State private var task: WorkspaceClient.GoalTask?
    @State private var retry = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text(verbatim: goal.goal.outcome).foregroundStyle(Theme.secondaryText).textSelection(.enabled)
                    .accessibilityIdentifier("workspace.goal-outcome")
                if let problem { GoalProblem(message: problem) { retry += 1 } }
                else if let tasks {
                    if !tasks.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(tasks.contains(where: { $0.state == "paused" }) ? String(localized: "Linked tasks") : String(localized: "Active"))
                                .font(.caption.weight(.semibold)).textCase(.uppercase)
                                .foregroundStyle(Theme.secondaryText).padding(14).accessibilityAddTraits(.isHeader)
                            ForEach(tasks) { item in
                                Divider()
                                Button { task = item } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "clock").font(.system(size: 20)).frame(width: 44, height: 44)
                                            .foregroundStyle(Theme.accent).background(Theme.accent.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                                            .accessibilityHidden(true)
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(verbatim: item.name).font(.body.weight(.medium))
                                            Text(verbatim: item.caption).font(.subheadline).foregroundStyle(Theme.secondaryText)
                                        }
                                    }.padding(12).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-task.\(item.id)")
                            }
                        }
                        .overlay { RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline) }
                    }
                } else { ProgressView().controlSize(.small) }
                GoalActivity(goal: goal)
                Button(action: edit) {
                    Label(String(localized: "Edit goal"), systemImage: "pencil").frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-edit")
                Button(action: handoff) {
                    Label(String(localized: "Open full workspace"), systemImage: "arrow.up.forward")
                        .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-full")
            }
            .frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
        }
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
                else { problem = String(localized: "Couldn’t load the linked tasks.") }
            }
        }
        .sheet(item: $task) { item in
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text(verbatim: item.stateTitle).foregroundStyle(Theme.secondaryText)
                    Spacer()
                    WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "goal-task-close", size: 44) {
                        task = nil
                    }.keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: item.name).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        if item.when != nil { Text(verbatim: item.time).accessibilityIdentifier("workspace.goal-task-time") }
                        if let summary = item.summary, !summary.isEmpty { Text(verbatim: summary).foregroundStyle(Theme.secondaryText) }
                        Text(String(localized: "Run history")).font(.headline).padding(.top, 12)
                        if item.history.isEmpty { Text(String(localized: "No runs yet.")).foregroundStyle(Theme.secondaryText) }
                        ForEach(Array(item.history.enumerated()), id: \.offset) { _, run in
                            Text(verbatim: "\(Date(timeIntervalSince1970: run.at / 1000).formatted()) · \(run.label)")
                        }
                        Text(String(localized: "Manage this task in the full workspace.")).font(.callout).foregroundStyle(Theme.secondaryText)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }.padding(20)
            #if os(macOS)
            .frame(width: 460, height: 350)
            #endif
        }
    }
}

private extension WorkspaceClient.GoalTask.Run {
    var label: String {
        switch outcome {
        case "failed": String(localized: "Failed")
        case "cancelled": String(localized: "Cancelled")
        case "succeeded": String(localized: "Completed")
        default: outcome
        }
    }
}

private extension WorkspaceClient.GoalTask {
    var stateTitle: String {
        switch state {
        case "paused": String(localized: "Paused")
        case "running": String(localized: "Running")
        case "pending", "active": String(localized: "Scheduled")
        default: state
        }
    }
    var time: String {
        guard let when else { return stateTitle }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened)
        if let timeZone, let zone = TimeZone(identifier: timeZone) {
            style.timeZone = zone
            let name = zone.localizedName(for: .shortGeneric, locale: .current) ?? timeZone
            return "\(when.formatted(style)) · \(name)"
        }
        return when.formatted(style)
    }
    var caption: String {
        let type = reminder ? String(localized: "Reminder") : String(localized: "Scheduled task")
        return "\(type) · \(state == "paused" || state == "running" ? stateTitle : time)"
    }
}

struct GoalActivity: View {
    let goal: WorkspaceClient.TrackedGoal

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Activity")).font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(goal.events.indices, id: \.self) { index in
                let event = goal.events[index]
                if let date = try? WorkspaceClient.TrackedGoal.date(event.at), beginsDay(index, date) {
                    Text(date, format: .dateTime.month(.abbreviated).day()).textCase(.uppercase)
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.secondaryText)
                }
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: "checkmark.circle").font(.system(size: 16)).foregroundStyle(.green).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: event.kind == .created ? String(localized: "Added \(goal.goal.title)") :
                                event.headline.isEmpty ? event.detail : event.headline)
                            .font(.subheadline.weight(.semibold))
                        if !event.detail.isEmpty && (event.kind == .created || !event.headline.isEmpty) {
                            Text(verbatim: event.detail).font(.subheadline).foregroundStyle(Theme.secondaryText)
                        }
                    }
                }
                .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.goal-event.\(index)")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func beginsDay(_ index: Int, _ date: Date) -> Bool {
        guard index > 0, let previous = try? WorkspaceClient.TrackedGoal.date(goal.events[index - 1].at) else { return true }
        return !Calendar.current.isDate(date, inSameDayAs: previous)
    }
}
