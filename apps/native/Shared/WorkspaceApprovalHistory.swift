import SwiftUI

private extension WorkspaceClient.ApprovalRecord {
    func title(_ ui: WorkspaceStrings) -> String {
        let start = "Send a message to ", place = " in Terminal"
        guard action == "ox.computer.act", label.hasPrefix(start) else { return ui.host(label) }
        var name = String(label.dropFirst(start.count))
        if name.hasSuffix(place) { name = WorkspaceClient.Standing.name(String(name.dropLast(place.count)), in: "Terminal", ui) }
        return ui("Send a message to \(name)")
    }

    func outcome(_ ui: WorkspaceStrings) -> String {
        switch decision {
        case .approved: ui("Approved")
        case .alwaysApproved: ui("Always approved")
        case .allowedByPolicy: ui("Allowed by policy")
        case .denied: ui("Denied")
        case .cancelled: ui("Cancelled")
        case .blockedByPolicy: ui("Blocked by policy")
        }
    }

    func scopeLabel(_ ui: WorkspaceStrings) -> String {
        switch scope {
        case .action: ui("Action policy")
        case .source: ui("Source policy")
        case .default: ui("Default policy")
        case .fallback: ui(LocalizedStringResource("approval.builtIn", defaultValue: "Built-in default"))
        case .once: ui("This call only")
        case .task: chatGrant ? ui("This chat only") : ui("This task only")
        }
    }

    var tint: Color {
        switch decision {
        case .approved, .alwaysApproved, .allowedByPolicy: Color(light: 0x1F4C9C, dark: 0x3B7BD2)
        case .denied, .cancelled, .blockedByPolicy: Theme.problem
        }
    }
}

/// Decision 0303: everything that no longer asks because the person said so on a card: where it holds, and a way to take it back.
struct WorkspaceStandingList: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    @State private var standing: [WorkspaceClient.StandingPermission] = []
    @State private var ending: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !standing.isEmpty {
                ApprovalHeading(title: ui("No longer asks"))
                ForEach(standing) { item in
                    row(item).padding(.top, 2)
                    Theme.cardRule.frame(height: 1)
                }
                PanelNote(text: ui("Paying, deleting, passwords and system settings ask every time.")).padding(.top, 2).padding(.bottom, 14)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.standing")
        .task(id: session.approvalRevision) {
            do {
                let result = try await client.standingPermissions() ?? []
                if !Task.isCancelled, session.uses(client) { standing = result }
            } catch { if !Task.isCancelled { session.accessFailed(error, from: client) } }
        }
    }

    private func row(_ item: WorkspaceClient.StandingPermission) -> some View {
        let what = item.what(ui)
        return HStack(spacing: 12) {
            GlyphIcon("shieldCheck", size: 18).foregroundStyle(Theme.allowed)
            Text(verbatim: what).pageText(14, 19, .medium)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Button(ui("Take back")) {
                ending = item.id
                Task {
                    await session.takeBack(item.action)
                    ending = nil
                }
            }
            .buttonStyle(PageButtonStyle(height: 32, inset: 16)).fixedSize().disabled(ending != nil)
            .accessibilityLabel(ui("Take back: \(what)")).accessibilityIdentifier("workspace.standing-back.\(item.id)")
        }
        .padding(.vertical, 6).frame(minHeight: 51)
    }
}

private struct ApprovalHeading: View {
    let title: String
    var body: some View {
        Text(verbatim: title).pageText(16, 24).foregroundStyle(Theme.text).frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

struct WorkspaceApprovalHistory: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let show: (WorkspaceClient.ApprovalRecord) -> Void
    @State private var history: WorkspaceClient.ApprovalHistory?
    @State private var problem: String?
    @State private var loading = true
    @State private var request = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ApprovalHeading(title: ui("Approvals history")).accessibilityIdentifier("workspace.section.approvals")
            if index.approvalHistory {
                if history == nil { status }
                if let history {
                    if history.records.isEmpty {
                        PanelNote(text: ui("No decisions recorded yet. History starts when enabled; existing permission rules are not backfilled."), id: "history-empty")
                    }
                    LazyVStack(spacing: 0) {
                        ForEach(history.records) { record in
                            row(record)
                            Theme.cardRule.frame(height: 1)
                        }
                    }
                    status
                    if history.cursor != nil {
                        Button(ui("Show more (\(history.records.count.formatted()) of \(history.total.formatted()))"), action: load).buttonStyle(PageButtonStyle(inset: 16))
                            .disabled(loading).padding(.top, 12).accessibilityIdentifier("workspace.history-more")
                    }
                }
                PanelNote(text: ui("An authorization decision does not confirm that the action ran. Permission rules and history are separate."), size: 12)
                    .padding(.top, history?.cursor == nil ? 12 : 0)
            } else {
                PanelNote(text: ui("This Host does not provide trusted approval history. Permission rules remain separate in Settings."), id: "history-unavailable")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: request) {
            guard index.approvalHistory, loading else { return }
            problem = nil
            defer { if !Task.isCancelled { loading = false } }
            do {
                let result = try await client.approvalHistory(after: history, archived: index.approvalArchive)
                guard !Task.isCancelled, session.uses(client) else { return }
                history = result
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                if (error as? ComputerAPI.Failure)?.status == 409 {
                    history = nil
                    problem = ui("Approval history changed. Reload the latest decisions.")
                } else {
                    problem = ui.explained(error)
                }
            }
        }
    }

    @ViewBuilder private var status: some View {
        if loading { PanelWaiting() }
        else if let problem { PanelProblem(text: problem, id: "history", retry: load) }
    }

    private func load() {
        loading = true
        request += 1
    }

    private func row(_ record: WorkspaceClient.ApprovalRecord) -> some View {
        let context = record.context(in: index, ui: ui).label
        return Button { show(record) } label: {
            HStack(spacing: 8) {
                GlyphIcon("shield", size: 18).foregroundStyle(record.tint)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: record.title(ui)).pageText(13, 18, .medium).foregroundStyle(Theme.text)
                    Text(verbatim: record.outcome(ui) + " · " + ui.when(record.recordedAt)).pageText(12, 18)
                    Text(verbatim: [context, record.source].compactMap { $0 }.joined(separator: " · ")).pageText(12, 18)
                }
                .foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("chevron", size: 14)
            }
            .foregroundStyle(Theme.text).multilineTextAlignment(.leading)
            .padding(.vertical, 12).frame(minHeight: 72).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.history.\(record.id)")
    }
}

struct WorkspaceApprovalDetail: View {
    @Environment(\.workspaceStrings) private var ui
    let record: WorkspaceClient.ApprovalRecord
    let client: WorkspaceClient
    let session: WorkspaceSession
    let open: (Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var opening = false
    @State private var unavailable = false

    var body: some View {
        let context = session.index.map { record.context(in: $0, ui: ui) }
        PanelDialog(width: 520) {
            PanelDialogHead(title: ui("Authorization decision"), id: "history-close") { opening = false; dismiss() }
        } content: {
            if let context {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: record.title(ui)).pageText(16.4, 24.6, .bold).fixedSize(horizontal: false, vertical: true).padding(.vertical, 16.4)
                    fields(context.label)
                    Text(ui("An authorization decision does not confirm that the action ran. Permission rules and history are separate."))
                        .pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.top, 14)
                    if context.chat != nil {
                        if unavailable { Text(ui("Original chat unavailable")).pageText(14, 21).foregroundStyle(Theme.dialogProblem).padding(.top, 8) }
                        Button { unavailable = false; opening = true } label: {
                            HStack(spacing: 6) { GlyphIcon("chat", size: 16); Text(ui(LocalizedStringResource("approval.chat", defaultValue: "Open original chat"))) }
                        }
                        .buttonStyle(PageButtonStyle(inset: 16)).disabled(opening || session.sending || phase != .active)
                        .accessibilityIdentifier("workspace.history-chat")
                    }
                }
                .padding(.horizontal, 20).padding(.bottom, 20)
            }
        } foot: { EmptyView() }
        .task(id: opening) {
            guard opening else { return }
            defer { opening = false }
            guard phase == .active, session.uses(client) else { return }
            do {
                let chat = try await client.approvalChat(record)
                guard !Task.isCancelled, opening, phase == .active, session.uses(client), !session.sending else { return }
                guard let chat, let index = session.index, record.context(in: index, ui: ui).chat == chat else {
                    unavailable = true
                    return
                }
                open(chat)
                dismiss()
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                unavailable = true
            }
        }
        #if os(iOS)
        .presentationDetents(typeSize >= .xxLarge ? [.large] : [.height(context?.chat == nil ? 400 : 442), .large])
        #endif
    }

    @ViewBuilder private func fields(_ context: String) -> some View {
        let rows = [("decision", ui("Authorization decision"), record.outcome(ui)),
                    ("time", ui("Recorded at"), ui.moment(record.recordedAt.timeIntervalSince1970 * 1_000)),
                    ("action", ui("Action"), record.action), ("source", ui("Source"), record.source ?? ui("Built into Ox")),
                    ("scope", ui(LocalizedStringResource("approval.scope", defaultValue: "Policy scope")), record.scopeLabel(ui)), ("context", ui("Context"), context)]
        if typeSize >= .xxLarge {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(rows, id: \.0) { row in VStack(alignment: .leading, spacing: 4) { name(row.1); value(row.2, id: row.0) } }
            }
        } else {
            Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 12) {
                ForEach(rows, id: \.0) { row in GridRow { name(row.1).fixedSize(); value(row.2, id: row.0) } }
            }
        }
    }

    private func name(_ text: String) -> some View { Text(verbatim: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }

    private func value(_ text: String, id: String) -> some View {
        Text(verbatim: text).pageText(14, 20).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("workspace.history-\(id)")
    }
}
