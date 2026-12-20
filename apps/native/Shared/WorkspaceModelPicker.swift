import SwiftUI

struct WorkspaceModelFailure: View {
    enum Action { case choose, settings, newChat, full }

    let issue: WorkspaceClient.ModelIssue
    let detail: String?
    let id: String
    var forUpdates = false
    var current = true
    var changed = false
    let enabled: Bool
    let recover: (Action) -> Void
    @State private var expanded = false

    private var title: String {
        guard changed else { return issue.title }
        return forUpdates ? String(localized: "The default model has changed") : String(localized: "This chat now uses a different model")
    }

    private var advice: String {
        switch issue {
        case .policy: String(localized: "Choose a model your organization allows. Only an administrator can enable this one.")
        case .access: String(localized: "Choose a different model or use a connection that has access.")
        case .credits: String(localized: "Check the service’s billing or available credits, or choose a different connection.")
        case .context: forUpdates ? String(localized: "Choose a model that can handle more text.") :
            String(localized: "Shorten the message or start a new chat with the key points. This chat will stay here.")
        case .busy, .limit: String(localized: "Give the service a little time, or choose another model.")
        case .missing: String(localized: "Add an AI service in Models, then try again.")
        case .auth: String(localized: "Open Models to sign in again or update the key for that service.")
        case .offline: String(localized: "Check that the computer or service running the model is available, then try again.")
        case .unknown: String(localized: "Open the full workspace to review this request.")
        }
    }

    private var action: (Action, String) {
        switch issue {
        case .unknown: (.full, String(localized: "Open full workspace"))
        case .missing, .auth, .offline, .credits: (.settings, String(localized: "Open Models"))
        case .context where !forUpdates: (.newChat, String(localized: "New chat"))
        default: (.choose, forUpdates ? String(localized: "Choose default model") : String(localized: "Choose another model"))
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.headline).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.failure.\(id)")
            if current {
                if changed {
                    Text(forUpdates ? String(localized: "The failed update wasn’t repeated.") :
                        String(localized: "Your last message wasn’t sent again. Send a message when you’re ready to continue.")).font(.callout)
                } else { Text(verbatim: advice).font(.callout) }
                if forUpdates && issue != .unknown {
                    Text(String(localized: "The default model applies to future updates and new chats. Existing chats keep their model."))
                        .font(.callout).foregroundStyle(Theme.secondaryText)
                }
            }
            if current && !changed {
                let (next, title) = action
                Button { recover(next) } label: {
                    Text(verbatim: title).font(.callout.weight(.medium)).multilineTextAlignment(.center)
                        .padding(.horizontal, 16).padding(.vertical, 8).frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule())
                        .contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(!enabled).opacity(enabled ? 1 : 0.5)
                .accessibilityIdentifier("workspace.recover.\(id)")
            }
            if let detail, !detail.isEmpty {
                Button { expanded.toggle() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: expanded ? "chevron.down" : "chevron.right").accessibilityHidden(true)
                        Text(String(localized: "Technical details"))
                    }
                    .font(.footnote.weight(.medium)).foregroundStyle(Theme.secondaryText)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityValue(expanded ? String(localized: "Expanded") : String(localized: "Collapsed"))
                .accessibilityIdentifier("workspace.details.\(id)")
                if expanded {
                    Text(verbatim: detail).font(.footnote.monospaced()).textSelection(.enabled)
                        .accessibilityIdentifier("workspace.diagnostic.\(id)")
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct WorkspaceModelPicker: View {
    let session: WorkspaceSession
    let forNewChats: Bool
    var recovering = false
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: WorkspaceClient.ModelList?
    @State private var target: WorkspaceSession.Selection?
    @State private var chatID: Int?
    @State private var original: WorkspaceClient.Model?
    @State private var choice: WorkspaceClient.Model?
    @State private var query = ""
    @State private var managing = false
    @State private var confirming = false
    @State private var saving = false
    @State private var problem: String?
    @State private var reload = 0
    @FocusState private var searching: Bool

    private var selected: WorkspaceClient.ModelOption? { catalog?.choices.first { $0.matches(choice) } }
    private var canChange: Bool { !saving && (forNewChats || session.canChooseModel) }
    private var needsConsent: Bool {
        guard !forNewChats else { return false }
        let changed = original?.provider != choice?.provider || original?.connectionId != choice?.connectionId
        return session.hasDraft || (changed && session.chat?.blocks.isEmpty == false)
    }

    var body: some View {
        Group {
            if managing, let client = session.client, let catalog, let connections = catalog.connections {
                WorkspaceModelConnections(client: client, session: session, connections: connections, usageAvailable: catalog.usageAvailable,
                                          back: { managing = false }, full: openFull, updated: { self.catalog = $0 })
            } else {
                picker
            }
        }
        #if os(macOS)
        .frame(width: 500, height: 520)
        #endif
        .task(id: reload) { await load() }
    }

    private func openFull() {
        dismiss()
        session.openFull("settings/models")
    }

    private var picker: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Text(forNewChats ? String(localized: "Default for new chats") : String(localized: "Model for this chat"))
                    .font(.headline)
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "model-close", size: 44) { dismiss() }
                    .disabled(saving)
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            if let catalog, recovering && !catalog.choices.contains(where: { !$0.unavailable && !$0.matches(original) }) {
                ScrollView {
                    Text(String(localized: "No other models are available. Open Models to connect another service."))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(String(localized: "Open Models"), action: openFull)
                        .buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.model-setup")
                }
            } else if let catalog {
                options(catalog)
            } else if problem == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else { Spacer() }
            if let problem {
                Text(verbatim: problem).font(.callout)
                Button(String(localized: "Refresh")) { reload += 1 }.accessibilityIdentifier("workspace.model-refresh")
            }
            HStack {
                Button {
                    if catalog?.connections != nil, let client = session.client, client.matchesAccessHost(session.host), session.uses(client) {
                        searching = false
                        managing = true
                    } else { openFull() }
                } label: {
                    Text(String(localized: "Manage connections")).frame(minHeight: 50).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(saving || catalog == nil && problem == nil)
                .accessibilityIdentifier("workspace.manage-models")
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                let disabled = !canChange || selected?.unavailable != false || choice == original || problem != nil
                Button {
                    if needsConsent { confirming = true } else { save() }
                } label: {
                    Text(String(localized: "Save")).fontWeight(.medium)
                        .padding(.horizontal, 18).frame(minHeight: 44).fixedSize()
                        .foregroundStyle(disabled ? Theme.secondaryText : Color.workspaceBackground)
                        .background(disabled ? Theme.surface : Theme.text, in: Capsule())
                }
                .buttonStyle(WorkspacePress()).disabled(disabled)
                .accessibilityIdentifier("workspace.model-save")
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .padding(20)
        .interactiveDismissDisabled(saving)
        .confirmationDialog(String(localized: "Change the model for this chat?"), isPresented: $confirming, titleVisibility: .visible) {
            Button(String(localized: "New chat")) { save(fresh: true) }.accessibilityIdentifier("workspace.model-fresh")
            Button(String(localized: "Continue here")) { save() }.accessibilityIdentifier("workspace.model-continue")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            if let selected {
                Text(String(localized: "If you continue here, your next message can share this chat’s history and draft with \(selected.connection). A new chat leaves them here."))
            }
        }
    }

    @ViewBuilder private var currentChoice: some View {
        if let selected {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: selected.name).font(.body.weight(.medium))
                Text(verbatim: selected.connection).font(.callout).foregroundStyle(Theme.secondaryText)
                if selected.levels.contains(where: { $0 != "off" }) {
                    Menu {
                        ForEach(["off"] + selected.levels.filter { $0 != "off" }, id: \.self) { level in
                            let label = WorkspaceClient.modelLevelName(level, levels: selected.levels)
                            Button { choice = selected.model(level: level) } label: {
                                if (choice?.thinkingLevel ?? "off") == level { Label(label, systemImage: "checkmark") }
                                else { Text(label) }
                            }
                            .accessibilityIdentifier("workspace.level.\(level)")
                        }
                    } label: {
                        HStack {
                            Text(String(localized: "Reasoning"))
                            Spacer()
                            Text(WorkspaceClient.modelLevelName(choice?.thinkingLevel ?? "off", levels: selected.levels))
                            Image(systemName: "chevron.up.chevron.down").font(.caption).accessibilityHidden(true)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                        .accessibilityElement(children: .combine)
                    }
                    .workspaceValueMenu()
                    .disabled(!canChange || selected.unavailable)
                    .accessibilityIdentifier("workspace.model-level")
                }
            }
        } else if let choice {
            Text(verbatim: choice.modelId + " · " + String(localized: "This model isn’t available. Choose another."))
                .font(.callout)
        }
        if !forNewChats && !session.canChooseModel {
            Text(String(localized: "Wait for the current task or delivery check to finish.")).font(.callout)
        }
    }

    private func options(_ catalog: WorkspaceClient.ModelList) -> some View {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = needle.isEmpty ? catalog.choices : catalog.choices.filter { row in
            [row.name, row.connection, row.modelId].contains { $0.localizedCaseInsensitiveContains(needle) }
        }
        let groups = Dictionary(grouping: filtered, by: \.connectionId)
        return VStack {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.secondaryText)
                TextField(String(localized: "Search models"), text: $query)
                    .textFieldStyle(.plain).autocorrectionDisabled().focused($searching)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .accessibilityIdentifier("workspace.model-search")
            }
            .font(.body).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(Theme.surface, in: Capsule()).contentShape(Capsule())
            .onTapGesture { searching = true }
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        VStack(alignment: .leading, spacing: 6) { currentChoice }
                            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .padding(.vertical, 12).id("selection")
                        if filtered.isEmpty { Text(String(localized: "No matches")).foregroundStyle(Theme.secondaryText) }
                        ForEach(filtered.filter { groups[$0.connectionId]?.first?.id == $0.id }, id: \.connectionId) { first in
                            Text(verbatim: first.connection)
                                .font(.headline).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.top, 20).padding(.bottom, 8)
                            ForEach(groups[first.connectionId] ?? []) { row in
                                Button {
                                    choice = row.carrying(choice?.thinkingLevel)
                                    searching = false
                                    reader.scrollTo("selection", anchor: .top)
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(verbatim: row.name)
                                            if row.name != row.modelId { Text(verbatim: row.modelId).font(.caption).foregroundStyle(Theme.secondaryText) }
                                            if row.unavailable { Text(String(localized: "This item is unavailable.")).font(.caption) }
                                        }
                                        Spacer()
                                        if row.matches(choice) { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                                    }
                                    .padding(.vertical, 10).frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress())
                                .accessibilityAddTraits(row.matches(choice) ? .isSelected : [])
                                .disabled(!canChange || row.unavailable)
                                .accessibilityIdentifier("workspace.model.\(row.id)")
                                Divider()
                            }
                        }
                    }
                    .padding(.horizontal, 4)
                }.scrollDismissesKeyboard(.interactively)
            }
        }
    }

    private func load() async {
        guard let client = session.client, session.uses(client) else { return }
        catalog = nil
        problem = nil
        target = forNewChats ? nil : session.selection
        chatID = forNewChats ? nil : session.chatID
        do {
            let result = try await client.models()
            guard !Task.isCancelled, session.uses(client) else { return }
            original = forNewChats ? result.current : session.route
            choice = original
            catalog = result
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }

    private func save(fresh: Bool = false) {
        guard let choice, canChange, catalog?.offers(choice) == true else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await session.chooseModel(choice, replacing: original, in: target, id: chatID, fresh: fresh)
                dismiss()
            } catch { problem = error.localizedDescription }
        }
    }
}
