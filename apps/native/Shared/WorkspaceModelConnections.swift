import SwiftUI

struct WorkspaceModelConnections: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    let connections: [WorkspaceClient.ModelConnection]
    let usageAvailable: Bool
    let back, full: () -> Void
    let updated: (WorkspaceClient.ModelList) -> Void
    @State private var editing: WorkspaceClient.ModelConnection?
    @State private var usage = false
    @State private var refreshing = false
    @State private var problem: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                WorkspaceAction(title: ui("Back"), icon: "chevron.left", id: "models-back", size: 50) {
                    if usage { usage = false } else { back() }
                }
                .keyboardShortcut(.cancelAction)
                Text(usage ? ui("Usage") : ui("Manage connections"))
                    .font(.headline).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if !usage {
                    if refreshing { ProgressView().frame(width: 50, height: 50) }
                    else { WorkspaceAction(title: ui("Refresh"), icon: "arrow.clockwise", id: "models-refresh", size: 50, action: reload) }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.horizontal, 12).padding(.top, 8)
            if usage {
                ModelUsageView(client: client, session: session, connections: connections)
            } else {
                list
            }
        }
        .disabled(refreshing)
        .interactiveDismissDisabled()
        .sheet(item: $editing) { row in
            ConnectionEditor(row: row, client: client, session: session) { latest in
                problem = latest.connection(matching: row) == nil ? ui("That connection is no longer available.") : nil
                updated(latest)
            }
        }
    }

    private var list: some View {
        Form {
            if let problem {
                Text(verbatim: problem).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.models-notice")
            }
            Section(ui("Connected")) {
                if connections.isEmpty { Text(ui("No model connections yet.")) }
                ForEach(connections) { row in
                    Button { editing = row } label: {
                        HStack(spacing: 12) {
                            ConnectionLabel(row: row)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.caption.weight(.medium)).accessibilityHidden(true)
                        }
                        .multilineTextAlignment(.leading).frame(minHeight: 50).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                    .accessibilityIdentifier("workspace.model-connection.\(row.id)")
                }
            }
            Section {
                if usageAvailable {
                    action(ui("Usage"), symbol: "chart.bar", id: "usage") { usage = true }
                }
                action(ui("Open full workspace"), symbol: "arrow.up.forward.square", id: "full", perform: full)
            } footer: {
                Text(ui("Add a connection, sign in or remove a connection in the full workspace."))
            }
        }
        .formStyle(.grouped)
    }

    private func action(_ title: String, symbol: String, id: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: symbol).frame(maxWidth: .infinity, minHeight: 50, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
        .accessibilityIdentifier("workspace.models-\(id)")
    }

    private func reload() {
        refreshing = true
        problem = nil
        Task {
            defer { refreshing = false }
            do {
                let latest = try await client.models()
                guard session.uses(client), latest.connections != nil else { throw WorkspaceClient.Issue.replaced }
                updated(latest)
            } catch { problem = ui.error(error) }
        }
    }
}

private struct ConnectionLabel: View {
    @Environment(\.workspaceStrings) private var ui
    let row: WorkspaceClient.ModelConnection

    private var state: String {
        switch row.state {
        case .notChecked: ui("Not checked yet")
        case .signedIn: ui("Signed in")
        case .signInAgain: ui("Sign in again")
        case .keyRefused: ui("Key refused")
        case .serverDown: ui("Server not running")
        case .limit: ui("Limit reached")
        case .unreachable: ui("Couldn’t reach the provider")
        case .working(let date): ui("Working · \(date.formatted(date: .abbreviated, time: .shortened))")
        case .unavailable: ui("This item is unavailable.")
        }
    }

    private var plan: String? {
        switch row.plan {
        case "Free": ui("Free")
        case "Paid": ui("Paid")
        default: row.plan
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(verbatim: row.title).font(.body.weight(.medium))
            Text(verbatim: [row.alias.isEmpty ? nil : row.label, plan, state].compactMap { $0 }.joined(separator: " · "))
                .font(.callout).foregroundStyle(Theme.secondaryText)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

private struct ConnectionEditor: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Action { case save, status, readBack, reload }
    private enum Confirmation { case reload, discard }
    private enum Recovery { case conflict, uncertain }
    let client: WorkspaceClient
    let session: WorkspaceSession
    let updated: (WorkspaceClient.ModelList) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var row: WorkspaceClient.ModelConnection
    @State private var name: String
    @State private var busy = false
    @State private var confirmation: Confirmation?
    @State private var recovery: Recovery?
    @State private var problem: String?

    init(row: WorkspaceClient.ModelConnection, client: WorkspaceClient, session: WorkspaceSession,
         updated: @escaping (WorkspaceClient.ModelList) -> Void) {
        self.client = client
        self.session = session
        self.updated = updated
        _row = State(initialValue: row)
        _name = State(initialValue: row.alias)
    }

    private var dirty: Bool { name != row.alias }
    private var valid: Bool { WorkspaceClient.ModelConnection.validAlias(name) }
    private var canSave: Bool { valid && name.trimmingCharacters(in: .whitespacesAndNewlines) != row.alias && recovery == nil }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button {
                    if dirty { confirmation = .discard } else { dismiss() }
                } label: {
                    Text(ui("Cancel")).frame(minWidth: 50, minHeight: 50).contentShape(Rectangle())
                }
                .accessibilityIdentifier("workspace.connection-cancel").keyboardShortcut(.cancelAction)
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                Button { perform(.save) } label: {
                    Text(ui("Save")).fontWeight(.semibold)
                        .frame(minWidth: 50, minHeight: 50).contentShape(Rectangle())
                }
                .disabled(!canSave).opacity(canSave ? 1 : 0.45).accessibilityIdentifier("workspace.connection-save")
            }
            .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 20).padding(.top, 8)
            ScrollViewReader { reader in
                Form {
                    if let problem {
                        Section {
                            Text(verbatim: problem).fixedSize(horizontal: false, vertical: true).id("problem")
                            if recovery == .uncertain {
                                action(ui("Check result"), id: "readback") { perform(.readBack) }
                            }
                            if recovery != nil {
                                action(ui("Reload"), id: "reload") {
                                    if dirty { confirmation = .reload } else { perform(.reload) }
                                }
                            }
                        }
                    }
                    Section {
                        ConnectionLabel(row: row)
                        if row.canCheck {
                            action(ui("Check now"), id: "check") { perform(.status) }
                                .disabled(dirty || recovery != nil)
                        }
                    }
                    Section {
                        TextField(ui("Connection name"), text: $name, axis: .vertical)
                            .focused($focused).autocorrectionDisabled().disabled(recovery != nil)
                            .frame(minHeight: 50).contentShape(Rectangle()).onTapGesture { focused = true }
                            .accessibilityLabel(ui("Connection name"))
                            .accessibilityIdentifier("workspace.connection-name")
                    } header: {
                        Text(ui("Connection name"))
                    } footer: {
                        Text(valid ? ui("Leave blank to use the original label. This won’t change which account your chats use.")
                                   : ui("Use up to 60 characters on one line."))
                    }
                }
                .formStyle(.grouped).scrollDismissesKeyboard(.interactively)
                .onChange(of: problem) { _, value in if value != nil { reader.scrollTo("problem", anchor: .top) } }
            }
        }
        .disabled(busy)
        .interactiveDismissDisabled(busy || dirty)
        .alert(confirmation == .reload ? ui("Discard changes and reload?") : ui("Discard changes?"),
               isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }), presenting: confirmation) { intent in
            Button(intent == .reload ? ui("Reload") : ui("Discard"), role: .destructive) {
                if intent == .reload { perform(.reload) } else { dismiss() }
            }
            .accessibilityIdentifier("workspace.connection-confirm")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.connection-keep")
        }
        #if os(macOS)
        .frame(width: 460, height: 460)
        #endif
    }

    private func action(_ title: String, id: String, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title).frame(maxWidth: .infinity, minHeight: 50, alignment: .leading).contentShape(Rectangle())
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
        .accessibilityIdentifier("workspace.connection-\(id)")
    }

    private func perform(_ action: Action) {
        guard !busy, session.uses(client) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        focused = false
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                let latest = switch action {
                case .save: try await client.renameConnection(row, to: name)
                case .readBack: try await client.checkConnectionName(row, to: name)
                case .status: try await client.checkConnection(row)
                case .reload: try await client.models()
                }
                guard session.uses(client), latest.connections != nil else { throw WorkspaceClient.Issue.replaced }
                guard let current = latest.connection(matching: row) else {
                    guard action == .reload else { throw WorkspaceClient.Issue.unconfirmed }
                    updated(latest)
                    dismiss()
                    return
                }
                updated(latest)
                row = current
                name = current.alias
                recovery = nil
                if action == .save || action == .readBack { dismiss() }
            } catch {
                let status = (error as? ComputerAPI.Failure)?.status
                if status == 409 {
                    recovery = .conflict
                    problem = ui("This connection changed. Reload to review it before editing.")
                } else if action == .readBack, error as? WorkspaceClient.Issue == .unconfirmed {
                    recovery = .uncertain
                    problem = ui("The saved name doesn’t match your edit. Nothing was sent again.")
                } else if action == .save && (status == nil || status == 0 || status == 408 || (status ?? 0) >= 500) {
                    recovery = .uncertain
                    problem = ui("The result is unclear. Check before making another change.")
                } else { problem = ui.error(error) }
            }
        }
    }
}
