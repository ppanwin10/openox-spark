import SwiftUI

extension WorkspaceClient.FollowUp {
    func standing(_ ui: WorkspaceStrings) -> String {
        guard watching else { return ui("Ended \(ui.lately(endedAt ?? startedAt))") }
        return lastLookAt.map { ui("Following · last looked \(ui.lately($0))") } ?? ui("Following")
    }
}

/// Decision 0296: what the agent keeps an eye on by itself, at the end of History for whoever goes looking, with a way to stop it.
struct WorkspaceFollowUps: View {
    @Environment(\.workspaceStrings) private var ui
    let rows: [WorkspaceClient.FollowUp]
    let session: WorkspaceSession
    let client: WorkspaceClient
    let changed: () -> Void
    @State private var selected: WorkspaceClient.FollowUp?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Divider().padding(.vertical, 8)
            Text(ui("Quiet follow-ups")).font(.footnote.weight(.semibold)).accessibilityAddTraits(.isHeader)
            Text(ui("What your assistant decided to keep an eye on by itself. It only speaks up when you need to know."))
                .font(.caption).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
            ForEach(rows) { row in
                Button { selected = row } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "eye").font(.system(size: 15)).foregroundStyle(Theme.secondaryText)
                            .frame(width: 32, height: 32).background(Theme.surface, in: Circle()).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: row.name).font(.callout.weight(.medium)).foregroundStyle(row.watching ? Theme.text : Theme.secondaryText)
                            Text(verbatim: row.standing(ui)).font(.footnote).foregroundStyle(Theme.secondaryText)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(6).frame(minHeight: 48).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading).accessibilityIdentifier("workspace.follow-up.\(row.id)")
            }
        }
        .sheet(item: $selected) { WorkspaceFollowUpDetail(row: $0, session: session, client: client, changed: changed) }
    }
}

extension WorkspaceClient.FollowUp.Look {
    /// What it came to, and what was seen or why nothing was.
    func words(_ ui: WorkspaceStrings) -> (label: String?, text: String) {
        let details = ui.seen(because: because, becauseZh: becauseZh, note: note)
        guard let label = ui.look(result) else { return (nil, details ?? (outcome == "failed" ? ui("Failed") : ui("Nothing new."))) }
        return details.map { (label + (ui.code == "zh-Hans" ? "：" : ": "), $0) } ?? (label, "")
    }
    func time(_ ui: WorkspaceStrings) -> String {
        let last = ui.lately(at)
        guard let times, times > 1 else { return last }
        let first = since.map { ui.lately($0) } ?? last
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
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(row.watching ? ui("Following") : ui("Ended")).font(.callout.weight(.semibold)).padding(.horizontal, 10).padding(.vertical, 5)
                    .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: RoundedRectangle(cornerRadius: 6))
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "follow-up-close", size: 44) { dismiss() }.keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: row.name).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        Text(verbatim: row.watching ? row.until.map { ui("Until \(ui.lately($0)) at the latest") } ?? row.standing(ui) : row.standing(ui))
                            .foregroundStyle(Theme.secondaryText)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(ui("What it looks for")).font(.headline).accessibilityAddTraits(.isHeader)
                        Text(verbatim: row.lookFor).font(.callout).fixedSize(horizontal: false, vertical: true)
                    }
                    Text(ui("What it saw")).font(.headline).accessibilityAddTraits(.isHeader)
                    if row.looks.isEmpty { Text(ui("It hasn’t looked yet.")).foregroundStyle(Theme.secondaryText) }
                    ForEach(Array(row.looks.enumerated()), id: \.offset) { _, look in
                        VStack(alignment: .leading, spacing: 2) {
                            let words = look.words(ui)
                            (Text(verbatim: words.label ?? "").fontWeight(.semibold) + Text(verbatim: words.text)).font(.callout).fixedSize(horizontal: false, vertical: true)
                            if let heard = ui.heard(said: look.said, told: look.told, note: look.note, result: look.result) {
                                Text(verbatim: heard).font(.callout).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                            }
                            Text(verbatim: look.time(ui)).font(.caption).foregroundStyle(Theme.secondaryText)
                        }.accessibilityElement(children: .combine)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if failed { Text(ui("Couldn’t confirm the change. Reopen the task to check.")).font(.callout) }
            if row.watching {
                Button { Task { await stop() } } label: {
                    Text(ui("Stop following")).font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
                        .background(Theme.surface, in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).disabled(working).accessibilityIdentifier("workspace.follow-up-stop")
            }
        }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 420, height: 440)
        #else
        .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        #endif
    }

    private func stop() async {
        guard !working else { return }
        guard session.uses(client) else { failed = true; return }
        working = true
        failed = false
        defer { working = false }
        do {
            try await client.stopFollowUp(row)
            session.tasksChanged()
            changed()
            dismiss()
        } catch {
            session.accessFailed(error, from: client)
            failed = true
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
    @State private var shown: WorkspaceClient.ScheduledTask?

    var body: some View {
        Button { shown = task } label: {
            HStack(spacing: 12) {
                Image(systemName: "clock").font(.system(size: 16)).foregroundStyle(Theme.secondaryText)
                    .frame(width: 36, height: 36).background(Theme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous)).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: task?.name ?? created.name).font(.callout.weight(.semibold))
                    Text(verbatim: task?.life(ui) ?? (read ? ui("This task was deleted.") : " ")).font(.footnote).foregroundStyle(Theme.secondaryText)
                }
                Spacer(minLength: 0)
                if task != nil { Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Theme.secondaryText).accessibilityHidden(true) }
            }
            .padding(12).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            .overlay { RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline) }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading).disabled(task == nil)
        .accessibilityIdentifier("workspace.task-card.\(created.id)")
        .sheet(item: $shown) { item in WorkspaceTaskDetail(item: item, session: session, client: client) }
    }
}
