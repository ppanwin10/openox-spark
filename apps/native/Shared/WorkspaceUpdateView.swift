import SwiftUI

extension WorkspaceClient.AgentUpdate {
    func status(_ ui: WorkspaceStrings) -> String { readAt == nil ? ui("Unread") : ui("Read") }

    fileprivate func handoff(_ ui: WorkspaceStrings) -> String {
        switch delivery {
        case .pending: ui("Waiting for notification handoff")
        case .sending: ui("Submitting to Push")
        case .accepted: ui("Accepted by a push service; device display is not confirmed")
        case .failed: ui("Push was not accepted")
        case .unknown: ui("Push outcome unknown; not automatically retried")
        case .inApp: ui("Saved update; no Push delivery requested")
        case .suppressed: ui("Push skipped")
        }
    }
}

struct WorkspaceUpdateRow: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.AgentUpdate
    let sourceTitle: String?
    let opening, sending: Bool
    var accent = Theme.workspaceAccent
    let openChat: (() -> Void)?
    let inspect: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: openChat ?? inspect) {
                HStack(spacing: 8) {
                    GlyphIcon(openChat == nil ? "activity" : "chat", size: 16).foregroundStyle(Theme.text)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: item.title).pageText(13, 19.5, .medium).foregroundStyle(Theme.text)
                        Text(verbatim: item.body).pageText(12, 18)
                        Text(verbatim: [sourceTitle, ui.when(item.saved)].compactMap { $0 }.joined(separator: " · ")).pageText(12, 18)
                    }
                    .foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if opening { PanelSpinner(size: 12) }
                    else if item.unread { Circle().fill(accent).frame(width: 8, height: 8).accessibilityHidden(true) }
                }
                .multilineTextAlignment(.leading).padding(.vertical, 10).frame(minHeight: 55).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(item.status(ui))
            .disabled(sending && openChat != nil)
            .accessibilityHint(openChat == nil ? ui("Update details") : ui("Open original chat"))
            .accessibilityIdentifier("workspace.update.\(item.id)")
            PageIconButton(icon: "more", title: ui("Update details"), id: "update-detail.\(item.id)", size: 16, action: inspect)
                .accessibilityHint(Text(verbatim: "\(item.title) · \(item.body)"))
        }
    }
}

struct WorkspaceUpdateView: View {
    @Environment(\.workspaceStrings) private var ui
    private enum ReadState { case ready, sending, uncertain, checking, manual }
    let original: WorkspaceClient.AgentUpdate
    let client: WorkspaceClient
    let session: WorkspaceSession
    let latest: () -> WorkspaceClient.AgentUpdate?
    var fromChat = false
    let open: (WorkspaceClient.UpdateSource) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    #if os(macOS)
    @Environment(\.controlActiveState) private var controlState
    #endif
    @State private var item: WorkspaceClient.AgentUpdate?
    @State private var state = ReadState.ready
    @State private var retry = 0
    @State private var closing = false
    @State private var opening = false
    @State private var problem: String?
    @State private var sourceProblem: String?
    @State private var operation: Task<Void, Never>?

    private var active: Bool {
        #if os(macOS)
        guard controlState == .key else { return false }
        #endif
        return !closing && phase == .active && session.uses(client)
    }
    private var busy: Bool { opening || state == .sending || state == .checking }
    private var automatic: Bool { active && !busy && state == .ready && item?.unread == true }
    private var unconfirmed: Bool { state == .uncertain || state == .checking }

    var body: some View {
        PanelDialog(width: 520) {
            PanelDialogHead(title: ui("Update details"), id: "update-close") { closing = true; dismiss() }
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if let item {
                    detail(item).padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
                    note(ui("Read state is shared, but reading a notice does not approve an action or complete a task."))
                    note(ui("Push depends on each device’s permission and connection. Acceptance is not display or reading; clearing a shown popup is best effort."))
                } else if problem == nil {
                    PanelLoader(size: 24, color: session.palette.fill).padding(.vertical, 64).frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 20).padding(.bottom, 20)
        } foot: {
            VStack(alignment: .leading, spacing: 12) {
                if item == nil, let problem {
                    failure(problem, id: "failed")
                    Button(ui("Try again")) { retry += 1 }.buttonStyle(PageButtonStyle(inset: 16)).accessibilityIdentifier("workspace.update-retry")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 12)
        }
        .task(id: retry) { await load() }
        .onChange(of: latest()) { _, current in adoptRead(current) }
        .task(id: automatic) {
            guard automatic else { return }
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            if automatic, !Task.isCancelled, let item { acknowledge(item, checking: false) }
        }
        .onDisappear { closing = true; operation?.cancel() }
    }

    private func detail(_ item: WorkspaceClient.AgentUpdate) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: item.status(ui)).pageText(12, 16, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 8).frame(height: 20)
                .background(Theme.raised, in: Capsule()).padding(.top, 1).accessibilityIdentifier("workspace.update-state")
            Text(verbatim: item.title).pageText(20, 26, .semibold).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
            note(item.body).textSelection(.enabled).padding(.top, 16)
            note(ui("Saved update: \(moment(item.saved))"))
            if item.target.hasPrefix("/#/todos/") { note(ui("Original reminder time: \(moment(item.occurred))")) }
            note(item.handoff(ui)).accessibilityIdentifier("workspace.update-delivery")
            if item.cancelled { note(ui("This unclaimed reminder was cancelled.")) }
            if let problem { failure(problem, id: "feedback") }
            if let sourceProblem { failure(sourceProblem, id: "source-problem") }
            HStack(spacing: 8) {
                Button(ui("Open related item")) { reveal(item) }.buttonStyle(PageButtonStyle(kind: .primary, inset: 16, accent: session.palette))
                    .disabled(busy || session.sending).accessibilityIdentifier("workspace.update-source")
                if unconfirmed {
                    Button(ui(LocalizedStringResource("update.check", defaultValue: "Check read state"))) { acknowledge(item, checking: true) }.buttonStyle(PageButtonStyle(inset: 16))
                        .disabled(busy).accessibilityIdentifier("workspace.update-verify")
                } else if item.unread {
                    Button(ui("Mark as read")) { acknowledge(item, checking: false) }.buttonStyle(PageButtonStyle(inset: 16))
                        .disabled(busy).accessibilityIdentifier("workspace.update-mark")
                }
            }
            .padding(.top, 20)
        }
    }

    private func moment(_ date: Date) -> String {
        ui.bare(date.formatted(Date.FormatStyle(locale: ui.formatLocale).year().month(.abbreviated).day().hour().minute()))
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func failure(_ text: String, id: String) -> some View {
        Text(verbatim: text).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("workspace.update-\(id)")
    }

    private func load() async {
        problem = nil
        do {
            let result = try await client.updateDetail(original)
            guard !Task.isCancelled, !closing, session.uses(client) else { return }
            item = result
            adoptRead(latest())
        } catch {
            if !Task.isCancelled { problem = ui.described(error) }
        }
    }

    private func adoptRead(_ current: WorkspaceClient.AgentUpdate?) {
        guard let item, item.unread, let current, current.matches(item), !current.unread,
              session.uses(client), !closing, !unconfirmed, state != .sending else { return }
        self.item = current
        problem = nil
    }

    private func acknowledge(_ value: WorkspaceClient.AgentUpdate, checking: Bool) {
        guard active, !busy, value.unread, checking == (state == .uncertain) else { return }
        state = checking ? .checking : .sending
        problem = nil
        operation = Task {
            do {
                let result = try await (checking ? client.updateDetail(value) : client.markUpdate(value))
                guard !Task.isCancelled, !closing, session.uses(client) else { return }
                item = result
                state = .manual
                if result.unread { problem = ui("The notice is still unread. You can explicitly try marking it again.") }
            } catch {
                guard !Task.isCancelled else { return }
                let status = (error as? ComputerAPI.Failure)?.status
                if checking || status == nil || status == 0 || status == 408 || (status ?? 0) >= 500 {
                    state = .uncertain
                    problem = ui("Read was not confirmed. Check its saved state before trying again.")
                } else {
                    state = .manual
                    problem = ui.error(error)
                }
            }
        }
    }

    private func reveal(_ value: WorkspaceClient.AgentUpdate) {
        guard active, !busy, !session.sending else { return }
        opening = true
        sourceProblem = nil
        operation = Task {
            defer { opening = false }
            do {
                let source = try await client.updateSource(value)
                guard active, !Task.isCancelled, !session.sending else { return }
                if fromChat {
                    guard case .chat(let id) = source, id == session.chatID else { throw WorkspaceClient.Issue.replaced }
                }
                open(source)
                closing = true
                dismiss()
            } catch {
                if !Task.isCancelled { sourceProblem = ui("The original related item is unavailable. Nothing was recreated.") }
            }
        }
    }
}
