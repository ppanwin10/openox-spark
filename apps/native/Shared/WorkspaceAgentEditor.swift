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
            } else { PageMark() }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .accessibilityHidden(true)
    }
}

/// The page's own icon, on its field of 512 × 512.
private struct PageMark: View {
    var body: some View {
        Canvas { context, size in
            let scale = size.width / 512
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color(red: 1, green: 165 / 255, blue: 0)))
            for (x, y) in [(96.0, 128.0), (344, 128), (176, 208), (264, 208), (176, 296), (264, 296)] {
                context.fill(Path(roundedRect: CGRect(x: x * scale, y: y * scale, width: 72 * scale, height: 72 * scale), cornerRadius: 14 * scale), with: .color(.white))
            }
        }
    }
}

/// The agent's name and picture, and the way to its description.
struct WorkspaceAgentEditor: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Question { case discard, reload }
    let client: WorkspaceClient
    let session: WorkspaceSession
    /// It was opened for the picture, not for the name.
    let picture: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var original: WorkspaceClient.AgentProfile
    @State private var name: String
    @State private var portrait: WorkspaceClient.Portrait?
    @State private var touched = false
    @State private var images: [WorkspaceClient.Portrait] = []
    @State private var cursor: String?
    @State private var query = ""
    @State private var preview: CGImage?
    @State private var work: String?
    @State private var finding = false
    @State private var problem: String?
    @State private var unsaved = false
    @State private var importing = false
    @State private var document: WorkspaceClient.PanelItem?
    @State private var asking: Question?

    init(agent: WorkspaceClient.AgentProfile, picture: Bool = false, client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
        self.picture = picture
        _original = State(initialValue: agent)
        _name = State(initialValue: agent.name)
        _portrait = State(initialValue: agent.portrait)
    }

    private var dirty: Bool { name != original.name || portrait?.path != original.portrait?.path || touched && original.missing }
    private var change: WorkspaceClient.PortraitChange {
        if !touched, portrait?.path == original.portrait?.path { return .keep }
        return portrait.map { .use($0) } ?? .reset
    }
    private var current: CGImage? {
        guard let portrait else { return nil }
        return preview ?? (portrait == session.index?.agentProfile?.portrait ? session.portrait : nil)
    }

    var body: some View {
        PanelDialog(width: 520) {
            PanelDialogHead(title: ui("Edit Agent identity"), id: "agent-close", tool: 44, close: leave)
        } content: {
            VStack(alignment: .leading, spacing: 16) { fields }.padding(EdgeInsets(top: 12, leading: 20, bottom: 20, trailing: 20)).disabled(work != nil && !finding)
        } foot: {
            PageFormFoot(id: "agent", problem: problem, work: work, reload: !unsaved ? nil : { if dirty { asking = .reload } else { Task { await reload() } } }) {
                Button(ui("Cancel"), action: leave).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.agent-cancel")
                Button(ui("Save")) { Task { await save() } }.buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette))
                    .keyboardShortcut(.defaultAction).accessibilityIdentifier("workspace.agent-save")
            }
        }
        .interactiveDismissDisabled(work != nil && !finding || dirty)
        .task { await find() }
        .task(id: portrait) {
            preview = nil
            guard let portrait, portrait != session.index?.agentProfile?.portrait || session.portrait == nil else { return }
            let image = try? await client.portrait(portrait)
            if !Task.isCancelled { preview = image }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.png, .jpeg, .webP, .gif, .svg]) { result in
            if case .success(let url) = result { Task { await upload(url) } }
        }
        .sheet(item: $document) { WorkspaceIdentityDescription(original: $0, client: client, session: session) }
        .alert(asking == .reload ? ui("Replace these edits with the saved task?") : ui("Discard your changes?"),
               isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { question in
            switch question {
            case .discard: Button(ui(LocalizedStringResource("ask.discard", defaultValue: "Discard")), role: .destructive) { dismiss() }.accessibilityIdentifier("workspace.agent-discard")
            case .reload: Button(ui("Load latest")) { Task { await reload() } }.accessibilityIdentifier("workspace.agent-reload-confirm")
            }
            Button(ui("Cancel"), role: .cancel) {}
        } message: { question in
            Text(question == .reload ? ui("Replace this draft with the current original Agent identity? Uploaded files are not removed.")
                 : ui("Your unsaved draft will be discarded. Closing this form does not undo a submitted request."))
        }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }

    @ViewBuilder private var fields: some View {
        note(ui("This is your Agent, not your Workspace name. Identity edits do not change MEMORY or permissions."))
        PanelField(label: ui("Agent name")) {
            PageTextField(label: ui("Agent name"), id: "agent-field", text: Binding(get: { name }, set: { name = String($0.prefix(100)) }), first: !picture)
        }
        if original.documentAvailable {
            PanelField(label: ui("Role and tagline")) {
                Button { Task { await describe() } } label: { HStack(spacing: 6) { Text(verbatim: "Identity.md"); GlyphIcon("pencil", size: 16) } }
                    .buttonStyle(PageButtonStyle(height: 44, inset: 16, wide: true)).accessibilityIdentifier("workspace.agent-document")
            }
        }
        HStack(spacing: 16) {
            if let portrait, portrait.vectorVersion == nil, portrait.path.lowercased().hasSuffix(".svg") {
                GlyphIcon("image", size: 26).foregroundStyle(Theme.workspaceSecondary).frame(width: 72, height: 72).background(Theme.raised, in: Circle())
            } else {
                AgentPortrait(image: current, size: 72)
            }
            VStack(alignment: .leading, spacing: 6) {
                PanelField(label: ui("Original image in Files")) {
                    PageChoice(label: ui("Original image in Files"), id: "agent-images", value: Binding(get: { portrait?.path ?? "" }, set: choose), choices: choices)
                }
                Button(ui("Reset to app icon")) { choose("") }.buttonStyle(PageButtonStyle(height: 44, inset: 16, wide: true))
                    .accessibilityIdentifier("workspace.agent-reset")
            }
            .disabled(finding)
        }
        PanelField(label: ui("Find an image in Files")) {
            PageTextField(label: ui("Find an image in Files"), id: "agent-find", text: Binding(get: { query }, set: { query = String($0.prefix(200)) }), prompt: ui("Find an image in Files"), hint: Theme.hint)
                .onSubmit { Task { await find() } }
        }
        HStack(spacing: 8) {
            Button(ui("Search")) { Task { await find() } }.accessibilityIdentifier("workspace.agent-search")
            if cursor != nil { Button(ui("More images")) { Task { await find(more: true) } }.accessibilityIdentifier("workspace.agent-more") }
            Button(ui("Upload your image")) { importing = true }.accessibilityIdentifier("workspace.agent-upload")
        }
        .buttonStyle(PageButtonStyle(height: 44, inset: 16)).padding(.top, 20).disabled(finding)
        note(ui("An avatar references your original public image in Files. Uploads remain there if you cancel. This does not enable a live avatar or grant model access."))
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private var choices: [(value: String, title: String)] {
        var paths = images.map(\.path)
        for path in [original.portrait?.path, portrait?.path].compactMap(\.self) where !paths.contains(path) { paths.append(path) }
        return [(value: "", title: ui("OpenOx app icon"))] + paths.map { (value: $0, title: $0) }
    }

    private func choose(_ path: String) {
        portrait = images.first { $0.path == path } ?? [portrait, original.portrait].compactMap(\.self).first { $0.path == path }
        touched = true
    }

    private func leave() {
        guard work == nil || finding else { return }
        if dirty { asking = .discard } else { dismiss() }
    }

    /// Does one thing at a time; false when it didn't work out, with what to say about it.
    @discardableResult private func run(_ name: String, saying: (any Error) -> String? = { _ in nil }, _ operation: () async throws -> Void) async -> Bool {
        guard work == nil else { return false }
        guard session.uses(client) else { problem = ui("This workspace changed. Reopen the document to continue."); return false }
        work = name
        problem = nil
        unsaved = false
        defer { work = nil }
        do {
            try await operation()
            return true
        } catch {
            guard !Task.isCancelled else { return false }
            session.accessFailed(error, from: client)
            problem = saying(error) ?? ui.explained(error)
            return false
        }
    }

    private func find(more: Bool = false) async {
        guard work == nil else { return }
        finding = true
        defer { finding = false }
        await run(ui("Loading…")) {
            let page = try await client.portraits(query: query, cursor: more ? cursor : nil)
            let known = Set(more ? images.map(\.path) : [])
            images = (more ? images : []) + page.items.filter { !known.contains($0.path) }
            cursor = page.cursor
        }
    }

    private func describe() async { await run(ui("Loading…")) { document = try await client.identityDocument() } }

    private func upload(_ url: URL) async {
        await run(ui("Uploading…"), saying: { error in
            if error as? WorkspaceClient.Issue == .preview { return ui("Choose a PNG, JPEG, WebP, GIF or SVG image of at most 2 MiB.") }
            return unclear(error) ? ui("The upload was not confirmed. Check Files before uploading again; an original file may already have been saved.") : nil
        }) {
            let picture = try await client.uploadPortrait(.read(url), for: original)
            images.append(picture)
            portrait = picture
            touched = true
        }
    }

    private func reload() async {
        await run(ui("Loading…")) {
            original = try await client.currentAgent()
            name = original.name
            portrait = original.portrait
            touched = false
            session.reload += 1
        }
    }

    private func save() async {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines), change = change
        guard !typed.isEmpty else { problem = ui("Enter an Agent name."); unsaved = false; return }
        var checked = false
        unsaved = await !run(ui("Saving…"), saying: { error in
            if unclear(error) { return ui("The save outcome is unknown. Your draft is retained; reload to inspect the current Agent before retrying.") }
            return (error as? ComputerAPI.Failure)?.status == 409 ? ui("This Agent identity changed elsewhere. Your draft is retained; reload before saving.") : nil
        }) {
            do { _ = try await client.saveAgent(original, name: typed, change: change) }
            catch where unclear(error) {
                guard (try? await client.checkAgentSave(original, name: typed, change: change)) != nil else { throw error }
                checked = true
            }
        }
        guard !unsaved else { return }
        session.notice = checked ? "Current saved result verified." : "Saved"
        session.reload += 1
        dismiss()
    }
}
