import SwiftUI

struct WorkspaceGoalSheet: View {
    @Environment(\.workspaceStrings) private var ui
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
                GoalProblem(message: ui.error(issue)) {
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
                        WorkspaceAction(title: ui("Close"), icon: "xmark", id: "goal-close", size: 44) {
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
                    } else { Text(ui("Couldn’t load this list.")) }
                }
            } else if case .area(let area) = review { introduction(area) }
        }
        .padding(.horizontal, 20).padding(.vertical, 18).disabled(locked)
        .overlay { if session.saving { ProgressView().controlSize(.small) } }
        .interactiveDismissDisabled(dirty || session.saving)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive) {
                if session.goalIssue != nil { session.reloadGoals() } else { finishRename() }
            }
            Button(ui("Cancel"), role: .cancel) {}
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
            Text(verbatim: area.heading(ui)).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.goal-intro")
            ScrollView {
                Text(ui("First, we’ll refine the goal together in chat. I’ll ask a few questions to understand what you want. Once it’s set, I’ll track your progress here."))
                    .fixedSize(horizontal: false, vertical: true).foregroundStyle(Theme.secondaryText)
            }
            #if os(macOS)
            .frame(height: 84)
            #endif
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
        return VStack(alignment: .leading, spacing: 14) {
            Text(ui("Rename goal")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            TextField(ui("Title"), text: $title, axis: .vertical).lineLimit(1...3)
                .textFieldStyle(.plain).focused($focused).padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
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
        HStack(spacing: 12) {
            Spacer(minLength: 0)
            Button(action: cancel) {
                Text(ui("Cancel")).padding(.horizontal, 12).frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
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
    @Environment(\.workspaceStrings) private var ui
    let goal: WorkspaceClient.TrackedGoal
    let session: WorkspaceSession
    let client: WorkspaceClient
    let edit, handoff: () -> Void
    @State private var tasks: [WorkspaceClient.ScheduledTask]?
    @State private var problem: String?
    @State private var task: WorkspaceClient.ScheduledTask?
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
                            Text(tasks.contains(where: { $0.state == "paused" }) ? ui("Linked tasks") : ui("Active"))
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
                                            Text(verbatim: item.caption(ui)).font(.subheadline).foregroundStyle(Theme.secondaryText)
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
                    Label(ui("Edit goal"), systemImage: "pencil").frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-edit")
                Button(action: handoff) {
                    Label(ui("Open full workspace"), systemImage: "arrow.up.forward")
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
    func label(_ ui: WorkspaceStrings) -> String {
        if let look = ui.look(result) { return (times ?? 1) > 1 ? "\(look) · \(ui("\(times ?? 1) looks"))" : look }
        return switch outcome {
        case "failed": ui("Failed")
        case "cancelled": ui("Cancelled")
        case "succeeded": ui("Completed")
        default: outcome
        }
    }
}

extension WorkspaceClient.ScheduledTask {
    func stateTitle(_ ui: WorkspaceStrings) -> String {
        if authorization?.revokedAt != nil || phase == .ended && outcome == "cancelled" { return ui("Stopped") }
        if waitsForComputer { return ui("Waiting for the computer") }
        return switch state {
        case "paused": ui("Paused")
        case "running": ui("Running")
        case "completed": outcome == "failed" ? ui("Failed") : ui("Completed")
        case "expired": ui("Expired")
        case "pending", "active": ui("Scheduled")
        default: state
        }
    }
    /// How often it runs and when it ends, or where one that isn't live stands.
    func life(_ ui: WorkspaceStrings) -> String {
        let short = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: ui.formatLocale)
        guard phase == .live else {
            return [stateTitle(ui), phase == .paused ? summary?.description(ui) : endedAt?.formatted(short)].compactMap { $0 }.joined(separator: " · ")
        }
        guard let rule = summary?.description(ui) else { return time(ui) }
        guard let end = until?.formatted(short) else { return ui("\(rule) · until you stop it") }
        return waits ? ui("\(rule) · ends when it happens or by \(end)") : ui("\(rule) · until \(end)")
    }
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
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("Activity")).font(.headline).accessibilityAddTraits(.isHeader)
            ForEach(goal.events.indices, id: \.self) { index in
                let event = goal.events[index]
                if let date = try? WorkspaceClient.TrackedGoal.date(event.at), beginsDay(index, date) {
                    Text(date, format: .dateTime.month(.abbreviated).day()).textCase(.uppercase)
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.secondaryText)
                }
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: "checkmark.circle").font(.system(size: 16)).foregroundStyle(.green).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: event.kind == .created ? ui("Added \(goal.goal.title)") :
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
