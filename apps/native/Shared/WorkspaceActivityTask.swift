import SwiftUI

/// All there is to one schedule, where the Activity page opens it.
struct WorkspaceActivityTask: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.ScheduledTask
    let session: WorkspaceSession
    let client: WorkspaceClient
    @State private var fresh: WorkspaceClient.ScheduledTask?
    @State private var gone = false
    @State private var busy = false
    @State private var problem: String?
    @State private var editing = false
    @State private var deleting = false
    @State private var leaving: String?
    @Environment(\.dismiss) private var dismiss

    /// One line of a box: what it is, what it is set to, and more about it below.
    private struct Row: Identifiable {
        enum Tone { case plain, muted, danger }
        let id, title: String
        var value: String?
        var detail: String?
        var tone = Tone.plain
        var opens = false
        var action: (() -> Void)?
    }

    private var task: WorkspaceClient.ScheduledTask { fresh ?? item }
    private var live: Bool { task.phase == .live }

    var body: some View {
        PanelDialog(width: 520) {
            HStack(spacing: 2) {
                Text(verbatim: task.name).pageText(20, 26, .semibold).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 2).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.schedule-title")
                if !gone, task.phase != .ended {
                    PageIconButton(icon: "pencil", title: ui("Edit"), id: "schedule-edit", side: 44) { editing = true }.disabled(task.state == "running")
                    if task.fires != nil || task.check != nil {
                        PageIconButton(icon: live ? "pause" : "play", title: live ? ui("Pause") : ui("Resume"), id: "schedule-toggle", side: 44) {
                            Task { await change { try await client.setTask(task, enabled: !live) } }
                        }
                    }
                }
                PageIconButton(icon: "close", title: ui("Close"), id: "schedule-close", side: 44) { dismiss() }.keyboardShortcut(.cancelAction)
            }
            .padding(EdgeInsets(top: 14, leading: 24, bottom: 6, trailing: 12)).disabled(busy)
        } content: {
            VStack(alignment: .leading, spacing: 16) {
                if let problem {
                    Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 20).accessibilityIdentifier("workspace.schedule-problem")
                }
                if gone { box([Row(id: "gone", title: ui("Schedule unavailable"), tone: .muted)]) } else { all }
            }
            .padding(EdgeInsets(top: live && task.authorization != nil && problem == nil && !gone ? 0 : 8, leading: 20, bottom: 28, trailing: 20)).disabled(busy)
        } foot: { EmptyView() }
        .task(id: "\(session.reload)-\(session.taskRevision)") { await read() }
        .sheet(isPresented: $editing) { WorkspaceTaskEditor(task: task, client: client, session: session, tool: 44) {} }
        .alert(ui("Delete this schedule?"), isPresented: $deleting) {
            Button(ui("Delete schedule"), role: .destructive) { Task { await change { try await client.deleteTask(task); dismiss() } } }
                .accessibilityIdentifier("workspace.schedule-delete-confirm")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("Future runs will stop. Your conversations will be kept.")) }
        .onDisappear { if let leaving { session.navigate(leaving) } }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }

    @ViewBuilder private var all: some View {
        if !live { box([Row(id: "standing", title: task.life(ui))]) }
        if let authorization = task.authorization { TaskAuthorization(authorization: authorization, accent: session.palette) }
        if let follows = task.follows { box(following(follows), title: ui("Daily follow-through")) }
        if let prompt = task.prompt, !prompt.isEmpty, task.authorization == nil { box([Row(id: "prompt", title: prompt)], title: ui("Prompt")) }
        box(rule)
        if task.authorization != nil, !task.history.isEmpty {
            box(task.history.enumerated().map { at, run in
                Row(id: "run-\(at)", title: moment(run.at), detail: run.note.map { ui.host($0) } ?? ui.look(run.result) ?? ended(run.outcome))
            }, title: ui("Run history"))
        }
        box([Row(id: "delete", title: ui("Delete schedule"), tone: .danger) { deleting = true }])
    }

    private var rule: [Row] {
        var rows: [Row] = []
        if let check = task.check {
            let seen: String? = switch check.status {
            case "missed": ui("I couldn’t verify a fresh view of the app. I didn’t take the next step.")
            case "uncertain": ui("I saw the app but couldn’t confirm the task’s progress.")
            case "decision": ui("The app may be waiting for your choice. I haven’t answered.")
            case "observed": ui("I checked the app. That doesn’t confirm the task is finished.")
            case "ready": ui("The check found the condition was met. This doesn’t confirm the next step.")
            default: nil
            }
            rows.append(Row(id: "check", title: ui("App check · \(moment(check.at))"),
                            detail: [seen, check.unlockedByHost == true ? ui("The assistant unlocked this Mac for the check.") : nil].compactMap(\.self).joined(separator: " ")))
        }
        if let condition = task.condition, !condition.isEmpty, task.authorization == nil { rows.append(Row(id: "condition", title: ui("Stop when"), detail: condition)) }
        if let asked = task.asked { rows.append(Row(id: "asked", title: ui("Without asking"), detail: ui("Types your text in \(asked.app) and presses \(keys(asked.key)), once"))) }
        if let until = task.until { rows.append(Row(id: "deadline", title: ui("Deadline"), value: moment(until.timeIntervalSince1970 * 1_000))) }
        rows.append(Row(id: "repeat", title: ui("Repeat"), value: task.repeats(ui)))
        if live, let fires = task.fires { rows.append(Row(id: "next", title: ui("Next run"), value: moment(fires.timeIntervalSince1970 * 1_000, zone: task.timeZone))) }
        if task.outcome == "failed", let failure = task.failure, !(live && task.check?.status == "missed") { rows.append(Row(id: "failure", title: ui.host(failure), tone: .muted)) }
        return rows
    }

    private func following(_ follows: WorkspaceClient.ScheduledTask.Following) -> [Row] {
        let last = task.state == "running" ? ui(LocalizedStringResource("state.running", defaultValue: "Running"))
            : task.outcome.flatMap { $0 == "succeeded" ? nil : ended($0) }
            ?? (follows.found == "updated" ? ui("Progress saved") : follows.found == "no_change" ? ui("Checked · no new progress") : ui("Not checked yet"))
        var rows = [
            Row(id: "model", title: ui("Bound model"), value: "\(follows.provider)/\(follows.model)"),
            Row(id: "zone", title: ui("Check time zone: \(follows.timeZone)")),
            Row(id: "scope", title: ui("Public research and this Goal’s progress only."), detail: follows.requests.flatMap { requests in
                follows.seconds.map { ui("Up to \(String(requests)) model requests and \(String($0))s per check.") }
            }),
            Row(id: "last-check", title: last, value: follows.at.map { moment($0.timeIntervalSince1970 * 1_000, zone: follows.timeZone) }),
        ]
        if !follows.available {
            rows.append(Row(id: "model-unavailable", title: ui("The bound model is unavailable on this Host. Reconfigure its provider; no model is substituted."), tone: .muted))
        }
        if let chat = task.lastChat { rows.append(Row(id: "history", title: ui("Open last run"), opens: true) { leave("c/\(chat)") }) }
        rows.append(Row(id: "goal", title: ui("Goals"), opens: true) { leave("goals/" + follows.goal) })
        return rows
    }

    private func ended(_ outcome: String) -> String {
        switch outcome {
        case "succeeded": ui("Succeeded")
        case "failed": ui("Failed")
        case "cancelled": ui("Cancelled")
        default: outcome
        }
    }

    /// A key as the Mac's keyboard names it.
    private func keys(_ key: String) -> String {
        let marks = ["ControlOrMeta": "⌘", "Control": "⌃", "Alt": "⌥", "Shift": "⇧", "Enter": ui("Return"), "Escape": "Esc"]
        return key.split(separator: "+").map { marks[String($0)] ?? ($0.count == 1 ? $0.uppercased() : String($0)) }.joined()
    }

    private func moment(_ milliseconds: Double, zone: String? = nil) -> String {
        guard let zone, zone != TimeZone.current.identifier, let other = TimeZone(identifier: zone) else { return ui.moment(milliseconds) }
        return "\(ui.moment(milliseconds, zone: other)) (\(zone))"
    }

    private func box(_ rows: [Row], title: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title {
                Text(verbatim: title).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 20).accessibilityAddTraits(.isHeader)
            }
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { at, row in
                    line(row).overlay(alignment: .top) { if at > 0 { Theme.cardRule.frame(height: 1).padding(.horizontal, 20) } }
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
        }
    }

    @ViewBuilder private func line(_ row: Row) -> some View {
        let words = HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: row.title).pageText(15, 20).foregroundStyle(row.tone == .danger ? Theme.problem : row.tone == .muted ? Theme.workspaceSecondary : Theme.text)
                if let detail = row.detail, !detail.isEmpty { Text(verbatim: detail).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: row.opens ? nil : .infinity, alignment: .leading)
            if let value = row.value { Text(verbatim: value).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary).lineLimit(1).layoutPriority(1) }
            if row.opens { GlyphIcon("chevron", size: 16).foregroundStyle(Theme.faint); Spacer(minLength: 0) }
        }
        .multilineTextAlignment(.leading).padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 52).contentShape(Rectangle())
        if let action = row.action {
            Button(action: action) { words }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.schedule-\(row.id)")
        } else {
            words.textSelection(.enabled).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.schedule-\(row.id)")
        }
    }

    private func leave(_ path: String) {
        leaving = path
        dismiss()
    }

    private func read() async {
        guard session.uses(client), let tasks = try? await client.agentWork(includeReminders: false).tasks, !Task.isCancelled else { return }
        fresh = tasks.first { $0.id == item.id } ?? fresh
        gone = !tasks.contains { $0.id == item.id }
    }

    private func change(_ work: () async throws -> Void) async {
        guard !busy else { return }
        guard session.uses(client) else { problem = ui("Couldn’t confirm the change. Reopen the task to check."); return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            try await work()
            session.tasksChanged()
        } catch {
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }
}
