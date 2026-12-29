import SwiftUI

private extension WorkspaceClient.ApprovalRecord {
    func title(_ ui: WorkspaceStrings) -> String {
        let start = "Send a message to ", place = " in Terminal"
        guard action == "ox.computer.act", label.hasPrefix(start) else { return ui.catalog(label) }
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
        case .fallback: ui("Built-in default")
        case .once: ui("This call only")
        case .task: chatGrant ? ui("This chat only") : ui("This task only")
        }
    }

    var tint: Color {
        switch decision {
        case .approved, .alwaysApproved, .allowedByPolicy: Color(light: 0x2559B8, dark: 0x82BDFF)
        case .denied, .cancelled, .blockedByPolicy: Color(light: 0xAD3226, dark: 0xFF978A)
        }
    }
}

private struct DecisionNote: View {
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        Text(ui("An authorization decision doesn’t confirm that the action ran. Permission rules and history are separate."))
            #if os(macOS)
            .font(.system(size: 12))
            #else
            .font(.footnote)
            #endif
            .foregroundStyle(Theme.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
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
                Text(ui("No longer asks"))
                    #if os(macOS)
                    .font(.system(size: 16))
                    #else
                    .font(.headline)
                    #endif
                    .accessibilityAddTraits(.isHeader).padding(.bottom, 4)
                ForEach(standing) { item in
                    row(item)
                    Divider()
                }
                Text(ui("Paying, deleting, passwords and system settings ask every time."))
                    .font(.footnote).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8).padding(.bottom, 16)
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
            Image(systemName: "checkmark.shield").foregroundStyle(Theme.allowed).accessibilityHidden(true)
            Text(verbatim: what).font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Button {
                ending = item.id
                Task {
                    await session.takeBack(item.action)
                    ending = nil
                }
            } label: {
                Text(ui("Take back")).font(.callout.weight(.medium)).fixedSize().padding(.horizontal, 14).frame(minHeight: 34)
                    .background(Theme.surface, in: Capsule()).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).disabled(ending != nil)
            .accessibilityLabel(ui("Take back: \(what)")).accessibilityIdentifier("workspace.standing-back.\(item.id)")
        }
        .padding(.vertical, 6).frame(minHeight: 56)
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
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("Approval history"))
                #if os(macOS)
                .font(.system(size: 16))
                #else
                .font(.headline)
                #endif
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.section.approvals")
            if index.approvalHistory {
                if let history {
                    if history.records.isEmpty {
                        Text(ui("No decisions recorded yet. Existing permission rules aren’t added to history."))
                            .font(.callout).accessibilityIdentifier("workspace.history-empty")
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(history.records) { record in
                                row(record)
                                Divider()
                            }
                        }
                    }
                }
                if loading {
                    ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("workspace.history-loading")
                } else if let problem {
                    Text(verbatim: problem).font(.callout).accessibilityIdentifier("workspace.history-error")
                    more(ui("Try Again"), id: "retry")
                } else if let history, history.cursor != nil {
                    more(ui("Show more (\(history.records.count.formatted()) of \(history.total.formatted()))"), id: "more")
                }
                DecisionNote()
            } else {
                Text(ui("This Host doesn’t provide approval history. Manage permission rules separately in Settings."))
                    .font(.callout).accessibilityIdentifier("workspace.history-unavailable")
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
                    problem = ui("Couldn’t load approval history.")
                }
            }
        }
    }

    private func more(_ title: String, id: String) -> some View {
        Button {
            loading = true
            request += 1
        } label: {
            Text(verbatim: title).fontWeight(.medium)
                .frame(maxWidth: .infinity, minHeight: 48).background(Theme.surface, in: Capsule()).contentShape(Capsule())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.history-\(id)")
    }

    private func row(_ record: WorkspaceClient.ApprovalRecord) -> some View {
        let context = record.context(in: index, ui: ui).label
        return Button { show(record) } label: {
            HStack(spacing: 8) {
                Image(systemName: "shield").foregroundStyle(record.tint).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: record.title(ui))
                        #if os(macOS)
                        .font(.system(size: 13, weight: .medium))
                        #else
                        .font(.subheadline.weight(.medium))
                        #endif
                        .foregroundStyle(Theme.text)
                    Text(verbatim: record.outcome(ui) + " · " + record.recordedAt.formatted(.relative(presentation: .named).locale(ui.formatLocale)))
                    Text(verbatim: [context, record.source].compactMap { $0 }.joined(separator: " · "))
                }
                #if os(macOS)
                .font(.system(size: 12))
                #else
                .font(.footnote)
                #endif
                .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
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
        VStack(spacing: 0) {
            HStack {
                Text(ui("Authorization decision")).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "history-close", size: 44) {
                    opening = false
                    dismiss()
                }.keyboardShortcut(.cancelAction)
            }
            .padding(.leading, 20).padding(.trailing, 10).padding(.top, 8)
            ScrollView {
                if let context {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(verbatim: record.title(ui)).font(.title3.weight(.semibold))
                        field(ui("Decision"), record.outcome(ui), id: "decision")
                        field(ui("Recorded at"), record.recordedAt.formatted(date: .abbreviated, time: .standard), id: "time")
                        field(ui("Action"), record.action, id: "action")
                        field(ui("Source"), record.source ?? ui("Built in"), id: "source")
                        field(ui("Policy scope"), record.scopeLabel(ui), id: "scope")
                        field(ui("Context"), context.label, id: "context")
                        DecisionNote()
                        if context.chat != nil {
                            if unavailable { Text(ui("Original chat unavailable")).font(.callout) }
                            Button { unavailable = false; opening = true } label: {
                                Label(ui("Open original chat"), systemImage: "bubble.left")
                                    .frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).background(Theme.surface, in: Capsule())
                            .disabled(opening || session.sending || phase != .active)
                            .accessibilityIdentifier("workspace.history-chat")
                        }
                        if opening { ProgressView() }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(20)
                }
            }
        }
        .background(Color.workspaceBackground)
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
        #if os(macOS)
        .frame(width: 520, height: 420)
        #else
        .presentationDetents(typeSize >= .xxLarge ? [.large] : [.height(context?.chat == nil ? 380 : 442), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color.workspaceBackground)
        #endif
    }

    private func field(_ name: String, _ value: String, id: String) -> some View {
        let stacked = typeSize >= .xxLarge
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        return layout {
            Text(verbatim: name).foregroundStyle(Theme.secondaryText)
                .frame(width: stacked ? nil : 112, alignment: .leading)
            Text(verbatim: value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("workspace.history-\(id)")
        }
        #if os(macOS)
        .font(.system(size: 14))
        #else
        .font(.callout)
        #endif
        .fixedSize(horizontal: false, vertical: true)
    }
}
