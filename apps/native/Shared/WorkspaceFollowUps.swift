import SwiftUI

extension WorkspaceClient.FollowUp {
    func standing(_ ui: WorkspaceStrings) -> String {
        guard watching else { return ui("Ended \(ui.brief(endedAt ?? startedAt))") }
        return lastLookAt.map { ui("Following · last looked \(ui.brief($0))") } ?? ui("Following")
    }
}

/// Decision 0296: what the agent keeps an eye on by itself, at the end of History for whoever goes looking, with a way to stop it.
struct WorkspaceFollowUps: View {
    @Environment(\.workspaceStrings) private var ui
    let rows: [WorkspaceClient.FollowUp]
    let open: (WorkspaceClient.FollowUp) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Theme.cardRule.frame(height: 1).padding(.top, 10).padding(.bottom, 12)
            Text(ui("Quiet follow-ups")).pageText(13, 20, .semibold).accessibilityAddTraits(.isHeader)
            Text(ui("What your assistant decided to keep an eye on by itself. It only speaks up when you need to know."))
                .pageText(12, 17).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.bottom, 4)
            ForEach(rows) { row in
                WorkspaceTaskRow(icon: "eye", title: row.name, detail: row.standing(ui), id: "follow-up.\(row.id)", past: !row.watching) { open(row) }
            }
        }
    }
}

extension WorkspaceClient.FollowUp.Look {
    /// What it came to, and what was seen or why nothing was.
    func words(_ ui: WorkspaceStrings) -> (label: String?, text: String) {
        let details = ui.seen(because: because, becauseZh: becauseZh, note: note)
        guard let label = ui.look(result) else { return (nil, details ?? (outcome == "failed" ? ui("Failed") : outcome == "cancelled" ? ui("Stopped") : ui("Nothing new."))) }
        return details.map { (label + (ui.code == "zh-Hans" ? "：" : ": "), $0) } ?? (label, "")
    }
    func time(_ ui: WorkspaceStrings) -> String {
        let last = ui.brief(at)
        guard let times, times > 1 else { return last }
        let first = since.map { ui.brief($0) } ?? last
        return "\(ui("\(times) looks")) · \(first == last ? last : first + " – " + last)"
    }
}

struct WorkspaceFollowUpDetail: View {
    @Environment(\.workspaceStrings) private var ui
    let row: WorkspaceClient.FollowUp
    let session: WorkspaceSession
    let client: WorkspaceClient
    let changed: () -> Void
    @State private var working = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        PanelDialog {
            VStack(alignment: .leading, spacing: 0) {
                DialogState(text: row.watching ? ui("Following") : ui("Ended"))
                Text(verbatim: row.name).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).padding(.trailing, 36).padding(.top, 17)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: row.watching ? row.until.map { ui("Until \(ui.brief($0)) at the latest") } ?? row.standing(ui) : row.standing(ui))
                    .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.top, 4)
                VStack(alignment: .leading, spacing: 10) {
                    Text(ui("What it looks for")).pageText(15, 22.5, .semibold).accessibilityAddTraits(.isHeader)
                    Text(verbatim: row.lookFor).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 18)).padding(.top, 16)
                Text(ui("What it saw")).pageText(15, 22.5, .semibold).padding(.top, 16).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
                if row.looks.isEmpty { Text(ui("It hasn’t looked yet.")).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary) }
                VStack(alignment: .leading, spacing: 12) { ForEach(Array(row.looks.enumerated()), id: \.offset) { _, look in self.look(look) } }
                if let problem {
                    Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
                        .accessibilityIdentifier("workspace.follow-up-failed")
                }
                if row.watching || row.conversationId != nil {
                    HStack(spacing: 8) {
                        if row.watching {
                            Button(ui("Stop following")) { Task { await stop() } }.buttonStyle(PageButtonStyle(wide: true)).accessibilityIdentifier("workspace.follow-up-stop")
                        }
                        if let chat = row.conversationId {
                            Button(ui("Open chat")) { dismiss(); session.select(chat == session.index?.main ? .main : .side(chat)) }.buttonStyle(PageButtonStyle(wide: true))
                                .accessibilityIdentifier("workspace.follow-up-chat")
                        }
                    }
                    .padding(.top, 20).disabled(working)
                }
            }
            .padding(EdgeInsets(top: 17, leading: 24, bottom: 24, trailing: 24))
            .overlay(alignment: .topTrailing) {
                PageIconButton(icon: "close", title: ui("Close"), id: "follow-up-close", side: 28, size: 18) { dismiss() }.keyboardShortcut(.cancelAction).padding(16)
            }
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #endif
    }

    private func look(_ look: WorkspaceClient.FollowUp.Look) -> some View {
        let words = look.words(ui)
        return VStack(alignment: .leading, spacing: 2) {
            (Text(verbatim: words.label ?? "").fontWeight(.semibold) + Text(verbatim: words.text)).pageText(14, 20)
            if let heard = ui.heard(said: look.said, told: look.told, note: look.note, result: look.result) { Text(verbatim: heard).pageText(14, 20) }
            Text(verbatim: look.time(ui)).pageText(12, 16)
        }
        .foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.leading, 16)
        .overlay(alignment: .leading) {
            if look.result == "unknown" {
                Dashes().fill(Theme.cardRule).frame(width: 2)
            } else {
                (look.result == "met" ? Theme.good : look.result == nil && look.outcome == "failed" ? Theme.bad : Theme.cardRule).frame(width: 2)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// A dashed edge as the page draws one: it begins and ends with a shorter dash.
    private struct Dashes: Shape {
        func path(in rect: CGRect) -> Path {
            let middle = max(0, Int(((rect.height - 14) / 12).rounded())), gap = (rect.height - 8 - 6 * CGFloat(middle)) / CGFloat(middle + 1)
            var path = Path(), y = rect.minY
            for dash in 0...middle + 1 {
                let length: CGFloat = dash == 0 || dash > middle ? 4 : 6
                path.addRect(CGRect(x: rect.minX, y: y, width: rect.width, height: length))
                y += length + gap
            }
            return path
        }
    }

    private func stop() async {
        guard !working else { return }
        guard session.uses(client) else { problem = ui("Couldn’t confirm the change. Reopen the task to check."); return }
        working = true
        problem = nil
        defer { working = false }
        do {
            try await client.stopFollowUp(row)
            session.tasksChanged()
            changed()
            dismiss()
        } catch {
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }
}

/// Decision 0296: in its chat, a task the person asked for: its name, how often it runs and when it ends, and the way to pause, change or delete it.
struct WorkspaceTaskCard: View {
    @Environment(\.workspaceStrings) private var ui
    let created: WorkspaceClient.Step.CreatedTask
    /// The task as it is now; nil while it is read, or once it is gone.
    let task: WorkspaceClient.ScheduledTask?
    let read: Bool
    let session: WorkspaceSession
    let client: WorkspaceClient
    @State private var shown = false

    var body: some View {
        WorkspaceItemCard(glyph: "clock", title: task?.name ?? created.name, closed: task == nil && read, id: "task-card.\(created.id)") { shown = true } lines: {
            Text(page: task?.standing(ui) ?? (read ? ui["scheduleUnavailable"] : " ")).pageText(13, 19.5).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            if let asked = task?.asked, task?.phase == .live {
                Text(page: ui["followCardAsked", ["app": asked.app, "key": ui.key(asked.key)]]).pageText(13, 19.5).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if task != nil, let ready = session.readiness {
                Text(page: ui.spaced(ui[ready.label == "pauses" ? "runsOnPauses" : "runsOn", ["computer": ready.computer]])).pageText(13, 19.5).foregroundStyle(Theme.faint).lineLimit(1)
            }
        } end: {
            GlyphIcon("chevron", size: 14).foregroundStyle(Theme.faint)
        }
        .task(id: session.hostRevision) { if session.readiness == nil { await session.readReadiness() } }
        .sheet(isPresented: $shown) { WorkspaceScheduleSheet(id: created.id, name: task?.name ?? created.name, session: session, client: client) }
    }
}

extension WorkspaceClient.ScheduledTask {
    /// What its card in a chat says: what is in its way, how often it runs and when it ends, or how it ended.
    func standing(_ ui: WorkspaceStrings) -> String {
        if phase == .live, let blocked {
            return switch blocked {
            case "bridge": ui["followCardBridge"]
            case "screen": ui["followCardScreen"]
            case "accessibility": ui["followCardAccessibility"]
            case "off": ui["followCardOff"]
            case "locked": ui["followCardLocked"]
            default: ui["followCardUnseen"]
            }
        }
        if waits, state == "expired" { return ui["followCardExpired"] }
        guard phase == .live else { return [ended(ui), phase == .paused ? rule(ui) : endedAt.map { ui.when($0) }].compactMap { $0 }.joined(separator: " · ") }
        guard summary != nil else { return rule(ui) }
        guard let until else { return ui["taskLifeOpen", ["every": rule(ui)]] }
        return ui[waits ? "taskLifeWait" : "taskLifeUntil", ["every": rule(ui), "time": ui.moment(ahead: until)]]
    }

    private func rule(_ ui: WorkspaceStrings) -> String {
        switch summary {
        case nil: return ui.repeats("once", at: when)
        case .interval(let seconds): return ui.repeats("interval", seconds: seconds)
        case .wallTime(let time, let zone, let weekday):
            let minutes = Int(time.timeIntervalSince1970) / 60
            return ui.repeats(weekday == nil ? "daily" : "weekly", hour: minutes / 60, minute: minutes % 60, weekday: weekday, zone: zone.identifier)
        }
    }

    private func ended(_ ui: WorkspaceStrings) -> String {
        if phase == .paused { return ui[outcome == "failed" ? "taskPausedFailed" : "taskPaused"] }
        if authorization?.revokedAt != nil || state == "completed" && outcome == "cancelled" { return ui["taskEndStopped"] }
        if state == "completed" { return ui[outcome == "failed" ? "taskEndFailed" : "taskEndDone"] }
        return ui[summary == nil && history.isEmpty ? "taskEndMissed" : "taskEndLate"]
    }
}

extension WorkspaceStrings {
    /// A key as the Mac's keyboard names it.
    func key(_ name: String) -> String {
        let ui = self
        return name.components(separatedBy: "+").map { part in
            switch part {
            case "ControlOrMeta": "⌘"
            case "Control": "⌃"
            case "Alt": "⌥"
            case "Shift": "⇧"
            case "Enter": ui["followKeyReturn"]
            case "Escape": "Esc"
            default: part.count == 1 ? part.uppercased() : part
            }
        }.joined()
    }
}
