import SwiftUI

struct WorkspaceModelPicker: View {
    let session: WorkspaceSession
    let forNewChats: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: WorkspaceClient.ModelList?
    @State private var target: WorkspaceSession.Selection?
    @State private var chatID: Int?
    @State private var original: WorkspaceClient.Model?
    @State private var choice: WorkspaceClient.Model?
    @State private var query = ""
    @State private var confirming = false
    @State private var saving = false
    @State private var problem: String?
    @State private var reload = 0

    private var selected: WorkspaceClient.ModelOption? { catalog?.choices.first { $0.matches(choice) } }
    private var canChange: Bool { !saving && (forNewChats || session.canChooseModel) }
    private var needsConsent: Bool {
        guard !forNewChats else { return false }
        let changed = original?.provider != choice?.provider || original?.connectionId != choice?.connectionId
        return session.hasDraft || (changed && session.chat?.blocks.isEmpty == false)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Text(forNewChats ? String(localized: "Default for new chats") : String(localized: "Model for this chat"))
                    .font(.headline)
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "model-close", size: 44) { dismiss() }
                    .disabled(saving)
            }
            if let catalog {
                if let selected {
                    Text(verbatim: selected.name + " · " + selected.connection)
                        .font(.callout.weight(.medium)).lineLimit(3)
                    if selected.levels.contains(where: { $0 != "off" }) {
                        Picker(String(localized: "Reasoning"), selection: Binding(
                            get: { choice?.thinkingLevel ?? "off" },
                            set: { choice = selected.model(level: $0) }
                        )) {
                            ForEach(["off"] + selected.levels.filter { $0 != "off" }, id: \.self) { level in
                                Text(WorkspaceClient.modelLevelName(level, levels: selected.levels)).tag(level)
                            }
                        }
                        .disabled(!canChange || selected.unavailable)
                        .accessibilityIdentifier("workspace.model-level")
                    }
                } else if let choice {
                    Text(verbatim: choice.modelId + " · " + String(localized: "This model isn’t available. Choose another."))
                        .font(.callout)
                }
                if !forNewChats && !session.canChooseModel {
                    Text(String(localized: "Wait for the current task or delivery check to finish.")).font(.callout)
                }
                options(catalog)
            } else if problem == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else { Spacer() }
            if let problem {
                Text(verbatim: problem).font(.callout)
                Button(String(localized: "Refresh")) { reload += 1 }.accessibilityIdentifier("workspace.model-refresh")
            }
            HStack {
                Button(String(localized: "Manage connections")) {
                    dismiss()
                    session.openFull("settings/models")
                }.disabled(saving).accessibilityIdentifier("workspace.manage-models")
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button(String(localized: "Save")) {
                    if needsConsent { confirming = true } else { save() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(!canChange || selected?.unavailable != false || choice == original || problem != nil)
                .accessibilityIdentifier("workspace.model-save")
            }.frame(minHeight: 44)
        }
        .padding(20)
        #if os(macOS)
        .frame(width: 500, height: 520)
        #endif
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
        .task(id: reload) { await load() }
    }

    private func options(_ catalog: WorkspaceClient.ModelList) -> some View {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = needle.isEmpty ? catalog.choices : catalog.choices.filter { row in
            [row.name, row.connection, row.modelId].contains { $0.localizedCaseInsensitiveContains(needle) }
        }
        let groups = Dictionary(grouping: filtered, by: \.connectionId)
        return VStack {
            TextField(String(localized: "Search models"), text: $query)
                .textFieldStyle(.roundedBorder).accessibilityIdentifier("workspace.model-search")
            if filtered.isEmpty {
                ContentUnavailableView(String(localized: "No matches"), systemImage: "magnifyingglass")
            } else {
                List {
                    ForEach(filtered.compactMap { groups[$0.connectionId]?.first?.id == $0.id ? $0 : nil }) { first in
                        Section(first.connection) {
                            ForEach(groups[first.connectionId] ?? []) { row in
                                Button {
                                    choice = row.carrying(choice?.thinkingLevel)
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
                                    .frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress())
                                .accessibilityAddTraits(row.matches(choice) ? .isSelected : [])
                                .disabled(!canChange || row.unavailable)
                                .accessibilityIdentifier("workspace.model.\(row.id)")
                            }
                        }
                    }
                }.listStyle(.plain)
            }
        }
    }

    private func load() async {
        guard let client = session.client else { return }
        catalog = nil
        problem = nil
        target = forNewChats ? nil : session.selection
        chatID = forNewChats ? nil : session.chatID
        do {
            let result = try await client.models()
            guard !Task.isCancelled else { return }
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
