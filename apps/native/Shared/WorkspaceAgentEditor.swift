import SwiftUI
import UniformTypeIdentifiers

struct AgentPortrait: View {
    let name: String
    let image: CGImage?
    let size: CGFloat

    var body: some View {
        ZStack {
            Theme.surface
            if let image {
                Image(decorative: image, scale: 1).resizable().scaledToFill()
            } else {
                Text(verbatim: String(name.prefix(1)).uppercased())
                    .font(.system(size: size * 0.375, weight: .medium, design: .rounded))
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

struct WorkspaceAgentEditor: View {
    private enum Confirmation { case discard, reload, reset }
    private enum Check { case save, upload }
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var original: WorkspaceClient.AgentProfile
    @State private var name: String
    @State private var change = WorkspaceClient.PortraitChange.keep
    @State private var preview: CGImage?
    @State private var local: WorkspaceClient.LocalPortrait?
    @State private var picker = false
    @State private var importing = false
    @State private var document: WorkspaceClient.PanelItem?
    @State private var confirm: Confirmation?
    @State private var checking: Check?
    @State private var busy = false
    @State private var problem: String?

    init(agent: WorkspaceClient.AgentProfile, client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
        _original = State(initialValue: agent)
        _name = State(initialValue: agent.name)
    }

    private var dirty: Bool { name != original.name || change != .keep || local != nil }
    private var valid: Bool { !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && name.utf16.count <= 100 }
    private var selected: WorkspaceClient.Portrait? {
        switch change {
        case .keep: original.portrait
        case .reset: nil
        case .use(let selected): selected
        }
    }
    private var image: CGImage? {
        if let local { return local.image }
        if change == .keep, original.portrait == session.index?.agentProfile?.portrait { return session.portrait }
        return preview
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { if dirty { confirm = .discard } else { dismiss() } } label: {
                    Text(String(localized: "Cancel")).frame(minWidth: 44, minHeight: 50).contentShape(Rectangle())
                }
                .accessibilityIdentifier("workspace.agent-cancel")
                Spacer(minLength: 0)
                Text(String(localized: "Edit agent identity")).font(.headline).multilineTextAlignment(.center)
                Spacer(minLength: 0)
                if busy { ProgressView().controlSize(.small) }
                Button { save() } label: {
                    Text(String(localized: "Save")).fontWeight(.semibold)
                        .frame(minWidth: 44, minHeight: 50).contentShape(Rectangle())
                }
                .disabled(!dirty || !valid || local != nil || checking != nil)
                .opacity(dirty && valid && local == nil && checking == nil ? 1 : 0.45)
                .accessibilityIdentifier("workspace.agent-save")
            }
            .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 20).padding(.top, 8)
            if let problem {
                VStack(spacing: 4) {
                    Text(verbatim: problem).font(.callout).accessibilityIdentifier("workspace.agent-error")
                    HStack(spacing: 16) {
                        if let checking {
                            Button(String(localized: "Check result")) { if checking == .save { save() } else { upload() } }
                                .accessibilityIdentifier("workspace.agent-check")
                        }
                        Button(String(localized: "Reload")) { if dirty { confirm = .reload } else { reload() } }
                            .accessibilityIdentifier("workspace.agent-reload")
                    }
                    .buttonStyle(.bordered).controlSize(.large)
                }.padding(.horizontal, 20)
            }
            Form {
                Section {
                    TextField(String(localized: "Agent name"), text: $name, axis: .vertical)
                        .focused($focused).autocorrectionDisabled()
                        .padding(.horizontal, 16).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                        .contentShape(Rectangle()).onTapGesture { focused = true }.listRowInsets(EdgeInsets())
                        .accessibilityIdentifier("workspace.agent-field")
                    if !valid { Text(String(localized: "Enter an agent name of up to 100 characters.")).font(.callout) }
                } header: {
                    Text(String(localized: "Agent name"))
                } footer: {
                    Text(String(localized: "This changes your agent, not the workspace name, Memory or permissions."))
                }
                Section {
                    HStack(spacing: 16) {
                        AgentPortrait(name: name, image: image, size: 72)
                        if local != nil {
                            Text(String(localized: "Preview on this device")).font(.callout)
                        } else if let selected {
                            Text(verbatim: selected.path).font(.callout).accessibilityIdentifier("workspace.agent-path")
                        } else if original.missing && change == .keep {
                            Text(String(localized: "The original portrait is missing."))
                        } else {
                            Text(String(localized: "Default portrait")).font(.callout)
                        }
                    }
                    if local != nil {
                        action(String(localized: "Upload to Images"), icon: "arrow.up.circle", id: "upload", perform: upload)
                        action(String(localized: "Cancel"), icon: "xmark", id: "cancel-upload") { local = nil }
                    } else {
                        action(String(localized: "Choose from Images"), icon: "photo", id: "images") { picker = true }
                        action(String(localized: "Choose Image…"), icon: "folder", id: "local") { importing = true }
                        if selected != nil || original.missing && change == .keep {
                            action(String(localized: "Reset portrait"), icon: "arrow.counterclockwise", id: "reset") { confirm = .reset }
                        }
                    }
                } header: {
                    Text(String(localized: "Portrait"))
                } footer: {
                    if local != nil {
                        Text(String(localized: "Uploading adds the image to \(session.host.name). It stays in Images even if you cancel this edit."))
                    } else {
                        Text(String(localized: "Choose a still image up to 2 MiB and 16 megapixels. Save links the original file."))
                    }
                }
                if original.documentAvailable {
                    Section {
                        action("Identity.md", icon: "doc.text", id: "document") {
                            run { document = try await client.identityDocument() }
                        }
                    } header: {
                        Text(String(localized: "Role and tagline"))
                    } footer: {
                        Text(String(localized: "This document saves separately."))
                    }
                }
            }
            .formStyle(.grouped).scrollDismissesKeyboard(.interactively)
            .disabled(checking != nil)
        }
        .disabled(busy)
        .interactiveDismissDisabled(busy || dirty)
        .alert(confirmationTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { action in
            switch action {
            case .discard: Button(String(localized: "Discard"), role: .destructive) { dismiss() }
            case .reload: Button(String(localized: "Reload"), role: .destructive) { reload() }
            case .reset:
                Button(String(localized: "Reset portrait"), role: .destructive) {
                    change = original.portrait == nil && !original.missing ? .keep : .reset
                    preview = nil
                }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        }
        .sheet(isPresented: $picker) {
            PortraitPicker(client: client, session: session) { item, image in
                change = item == original.portrait ? .keep : .use(item)
                preview = image
            }
        }
        .sheet(item: $document) { entry in
            WorkspaceRecordEditor(.identity(entry), client: client, session: session) {}
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.png, .jpeg, .gif, .webP]) { result in
            switch result {
            case .success(let url): run { local = try await WorkspaceClient.LocalPortrait.read(url) }
            case .failure(let error): problem = error.localizedDescription
            }
        }
        #if os(macOS)
        .frame(width: 500, height: 580)
        #endif
    }

    private func action(_ title: String, icon: String, id: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: icon).frame(minHeight: 44, alignment: .leading)
        }
        .accessibilityIdentifier("workspace.agent-\(id)")
    }

    private var confirmationTitle: String {
        switch confirm {
        case .reload: String(localized: "Discard changes and reload?")
        case .reset: String(localized: "Reset the portrait? The original image will stay in Images.")
        default: String(localized: "Discard changes?")
        }
    }

    private func run(check: Check? = nil, _ operation: @escaping () async throws -> Void) {
        guard !busy, session.uses(client) else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
        focused = false
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await operation()
                checking = nil
            } catch {
                let status = (error as? ComputerAPI.Failure)?.status
                if let check, status == 0 || status == 408 || (status ?? 0) >= 500 ||
                    error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed {
                    checking = check
                    problem = String(localized: "The result is unclear. Check before making another change.")
                } else if status == 409 {
                    problem = String(localized: "The agent or picture changed. Reload to review the latest version.")
                } else { problem = error.localizedDescription }
            }
        }
    }

    private func reload() {
        run {
            let latest = try await client.currentAgent()
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            original = latest
            name = latest.name
            preview = nil
            local = nil
            change = .keep
            session.reload += 1
        }
    }

    private func upload() {
        guard let local else { return }
        run(check: .upload) {
            let item = checking == .upload ? try await client.checkPortraitUpload(local) : try await client.uploadPortrait(local, for: original)
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            change = .use(item)
            preview = local.image
            self.local = nil
        }
    }

    private func save() {
        guard dirty, valid, local == nil else { return }
        run(check: .save) {
            if checking == .save { _ = try await client.checkAgentSave(original, name: name, change: change) }
            else { _ = try await client.saveAgent(original, name: name, change: change) }
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            session.reload += 1
            dismiss()
        }
    }
}

private struct PortraitPicker: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let choose: (WorkspaceClient.Portrait, CGImage) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var items: [WorkspaceClient.Portrait] = []
    @State private var cursor: String?
    @State private var loading = true
    @State private var problem: String?
    @State private var retry = 0

    var body: some View {
        NavigationStack {
            List {
                if let problem {
                    Text(verbatim: problem).font(.callout)
                    Button(String(localized: "Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.portrait-retry")
                }
                if !loading && items.isEmpty && problem == nil && cursor == nil {
                    Text(String(localized: "No matching still images"))
                }
                ForEach(items) { item in
                    Button {
                        loading = true
                        Task {
                            defer { loading = false }
                            do {
                                let image = try await client.portrait(item)
                                guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
                                choose(item, image)
                                dismiss()
                            } catch { problem = error.localizedDescription }
                        }
                    } label: {
                        Label(item.path, systemImage: "photo").frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("workspace.portrait.\(item.id)")
                }
                if loading { ProgressView() }
                else if let cursor {
                    Button(String(localized: "More")) { Task { await load(after: cursor) } }
                        .accessibilityIdentifier("workspace.portrait-more")
                }
            }
            .disabled(loading)
            .navigationTitle(String(localized: "Images"))
            .searchable(text: $query, prompt: String(localized: "Search this list"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel")) { dismiss() }.accessibilityIdentifier("workspace.portrait-cancel")
                }
            }
        }
        .task(id: "\(retry):\(query)") { await load(after: nil) }
        #if os(macOS)
        .frame(width: 440, height: 468)
        #endif
    }

    private func load(after: String?) async {
        let requested = query
        loading = true
        problem = nil
        if after == nil { items = []; cursor = nil }
        defer { if !Task.isCancelled, query == requested { loading = false } }
        do {
            if !requested.isEmpty && after == nil { try await Task.sleep(for: .milliseconds(240)) }
            let page = try await client.portraits(query: requested, cursor: after)
            guard !Task.isCancelled, requested == query, session.uses(client) else { return }
            let ids = Set(items.map(\.id))
            items += page.items.filter { !ids.contains($0.id) }
            cursor = page.cursor
        } catch {
            if !Task.isCancelled, requested == query { problem = error.localizedDescription }
        }
    }
}
