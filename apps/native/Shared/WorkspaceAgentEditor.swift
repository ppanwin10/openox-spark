import SwiftUI
import UniformTypeIdentifiers

struct AgentPortrait: View {
    let image: CGImage?
    let size: CGFloat

    var body: some View {
        ZStack {
            Theme.surface
            if let image {
                Image(decorative: image, scale: 1).resizable().scaledToFill()
            } else {
                Image("Mark").resizable().scaledToFill()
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
        Group {
            if let confirm { confirmation(confirm) }
            else { form }
        }
        .disabled(busy)
        .interactiveDismissDisabled(busy || dirty || confirm != nil)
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

    private var form: some View {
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
            ScrollViewReader { position in
                Form {
                    if let problem {
                        Section {
                            Text(verbatim: problem).font(.callout).fixedSize(horizontal: false, vertical: true)
                                .id("problem").accessibilityIdentifier("workspace.agent-error")
                            if let checking {
                                action(String(localized: "Check result"), icon: "checkmark.circle", id: "check") {
                                    if checking == .save { save() } else { upload() }
                                }
                            }
                            action(String(localized: "Reload"), icon: "arrow.clockwise", id: "reload") {
                                if dirty { confirm = .reload } else { reload() }
                            }
                        }
                    }
                    fields.disabled(checking != nil)
                }
                .formStyle(.grouped).scrollDismissesKeyboard(.interactively)
                .onChange(of: problem) { _, message in
                    if message != nil { position.scrollTo("problem", anchor: .top) }
                }
            }
        }
    }

    @ViewBuilder private var fields: some View {
        Section {
            let field = TextField(String(localized: "Agent name"), text: $name, axis: .vertical)
                .focused($focused).autocorrectionDisabled()
                .padding(.horizontal, 16).padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                .contentShape(Rectangle()).onTapGesture { focused = true }.listRowInsets(EdgeInsets())
                .accessibilityLabel(String(localized: "Agent name"))
                .accessibilityIdentifier("workspace.agent-field")
            #if os(macOS)
            if session.index?.polishedIdentity == true { field.labelsHidden() }
            else { field }
            #else
            field
            #endif
            if !valid { Text(String(localized: "Enter an agent name of up to 100 characters.")).font(.callout) }
        } header: {
            Text(String(localized: "Agent name"))
        } footer: {
            Text(String(localized: "This changes your agent, not the workspace name, Memory or permissions."))
        }
        Section {
            HStack(spacing: 16) {
                AgentPortrait(image: image, size: 72)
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

    private func action(_ title: String, icon: String, id: String, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: icon).frame(minHeight: 44, alignment: .leading)
        }
        .accessibilityIdentifier("workspace.agent-\(id)")
    }

    private func confirmation(_ action: Confirmation) -> some View {
        let labels = switch action {
        case .reload: (String(localized: "Discard changes and reload?"), String(localized: "Reload"))
        case .reset: (String(localized: "Reset the portrait? The original image will stay in Images."), String(localized: "Reset portrait"))
        case .discard: (String(localized: "Discard changes?"), String(localized: "Discard"))
        }
        return ScrollView {
            VStack(spacing: 18) {
                Text(labels.0).font(.title2.weight(.semibold)).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                Button(role: .destructive) {
                    confirm = nil
                    switch action {
                    case .discard: dismiss()
                    case .reload: reload()
                    case .reset:
                        change = original.portrait == nil && !original.missing ? .keep : .reset
                        preview = nil
                    }
                } label: {
                    Text(labels.1).font(.body.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        .padding(10).frame(maxWidth: .infinity, minHeight: 50)
                        .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: RoundedRectangle(cornerRadius: 24))
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("workspace.agent-confirm")
                Button(role: .cancel) { confirm = nil } label: {
                    Text(String(localized: "Cancel")).frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                }
                .keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.agent-keep")
            }
            .buttonStyle(WorkspacePress()).padding(24)
        }
        .scrollBounceBehavior(.basedOnSize)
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
                } else if error as? WorkspaceClient.Issue == .preview {
                    problem = String(localized: "Choose a different still image. This one can’t be used as a portrait.")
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
    private struct Search: Equatable {
        var query = ""
        var after: String?
        var retry = 0
    }
    @State private var search = Search()
    @State private var selected: WorkspaceClient.Portrait?
    @State private var items: [WorkspaceClient.Portrait] = []
    @State private var cursor: String?
    @State private var loading = true
    @State private var problem: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(String(localized: "Images")).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button { selected = nil; dismiss() } label: {
                    Text(String(localized: "Cancel")).frame(minWidth: 50, minHeight: 50).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("workspace.portrait-cancel")
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.horizontal, 20).padding(.top, 10)
            List {
                if let problem {
                    Text(verbatim: problem).font(.callout)
                    Button(String(localized: "Try Again")) { search.retry += 1 }.accessibilityIdentifier("workspace.portrait-retry")
                }
                if !loading && items.isEmpty && problem == nil && cursor == nil {
                    Text(String(localized: "No matching still images"))
                }
                ForEach(items) { item in
                    Button { selected = item } label: {
                        HStack {
                            Label(item.path, systemImage: "photo")
                            Spacer(minLength: 0)
                            if selected == item { ProgressView() }
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("workspace.portrait.\(item.id)")
                }
                if loading { ProgressView() }
                else if let cursor {
                    Button(String(localized: "More")) { search.after = cursor }
                        .accessibilityIdentifier("workspace.portrait-more")
                }
            }
            .disabled(loading || selected != nil)
            .scrollDismissesKeyboard(.interactively)
            TextField(String(localized: "Search this list"), text: Binding(get: { search.query }, set: { value in
                selected = nil
                search = Search(query: value)
            }))
            .textFieldStyle(PillFieldStyle()).padding(16).autocorrectionDisabled()
            .accessibilityIdentifier("workspace.portrait-search")
        }
        .interactiveDismissDisabled(selected != nil)
        .task(id: search) { await load() }
        .task(id: selected) {
            guard let item = selected else { return }
            problem = nil
            do {
                let image = try await client.portrait(item)
                guard !Task.isCancelled, selected == item, session.uses(client) else { return }
                choose(item, image)
                dismiss()
            } catch {
                guard !Task.isCancelled, selected == item else { return }
                selected = nil
                problem = error as? WorkspaceClient.Issue == .preview ?
                    String(localized: "Choose a different still image. This one can’t be used as a portrait.") : error.localizedDescription
            }
        }
        #if os(macOS)
        .frame(width: 440, height: 468)
        #endif
    }

    private func load() async {
        let requested = search
        loading = true
        problem = nil
        if requested.after == nil { items = []; cursor = nil }
        defer { if !Task.isCancelled, search == requested { loading = false } }
        do {
            if !requested.query.isEmpty && requested.after == nil { try await Task.sleep(for: .milliseconds(240)) }
            let page = try await client.portraits(query: requested.query, cursor: requested.after)
            guard !Task.isCancelled, requested == search, session.uses(client) else { return }
            let ids = Set(items.map(\.id))
            items += page.items.filter { !ids.contains($0.id) }
            cursor = page.cursor
        } catch {
            if !Task.isCancelled, requested == search { problem = error.localizedDescription }
        }
    }
}
