import SwiftUI
import UniformTypeIdentifiers

/// Decision 0313: a Space's name, words, icon and page, or an HTML file made into a Space. A save the Host didn't answer is read back, never sent again.
struct WorkspaceSpaceEditor: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    typealias Client = WorkspaceClient
    typealias Draft = WorkspaceClient.SpaceDraft
    let client: WorkspaceClient
    let session: WorkspaceSession
    /// How high the window is.
    let height: CGFloat
    let saved: (String) -> Void
    private let creating: Bool

    private enum Field: Hashable { case name, description, entry }
    private enum Question { case discard, reload }
    private struct Attempt { let before: Client.SavedSpace; let patch: Client.SpacePatch; let proof: String? }
    private enum Upload { case ready, sent, taken }

    @State private var space: Client.SavedSpace?
    @State private var draft: Draft
    @State private var baseline: Draft
    @State private var artwork: Client.SpaceArtwork?
    @State private var upload = Upload.ready
    @State private var choices: [(path: String, proof: String?)] = []
    @State private var cursor: String?
    @State private var offersMore = false
    @State private var readingChoices = false
    @State private var choiceProblem: String?
    @State private var working: String?
    @State private var problem: String?
    @State private var attempt: Attempt?
    @State private var offersCheck = false
    @State private var offersReload = false
    @State private var question: Question?
    @State private var choosing = false
    @State private var request = UUID()
    @State private var tall: CGFloat = 110
    @State private var dragged: CGFloat?
    @State private var content: CGFloat = 0
    /// The required field that is empty.
    @State private var missing: Field?
    @FocusState private var focus: Field?

    init(space: WorkspaceClient.SavedSpace?, client: WorkspaceClient, session: WorkspaceSession, height: CGFloat = 800, saved: @escaping (String) -> Void) {
        self.client = client
        self.session = session
        self.height = height
        self.saved = saved
        creating = space == nil
        let draft = space.map(Draft.init) ?? Draft()
        _space = State(initialValue: space)
        _draft = State(initialValue: draft)
        _baseline = State(initialValue: draft)
    }

    private var changed: Bool { !draft.edits(from: baseline).isEmpty }
    private var busy: Bool { working != nil }
    /// A save that isn't known to have happened is looked into first.
    private var locked: Bool { busy || attempt != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Text.pageTitle(creating ? ui("Add an existing Space") : ui("Edit Space"), size: 20, spacing: 0).pageText(20, 26, .semibold).foregroundStyle(Theme.pageTitle)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.space-editor-title")
                Spacer(minLength: 0)
                Button(action: close) { GlyphIcon("close", size: 20).modifier(PageCircle(size: 44)) }
                    .buttonStyle(WorkspacePress()).disabled(busy).accessibilityLabel(ui("Close")).accessibilityIdentifier("workspace.space-editor-close")
            }
            .padding(.top, 14).padding(.bottom, 6).padding(.leading, 24).padding(.trailing, 12)
            ScrollView {
                fields.padding(.horizontal, 20).padding(.bottom, 20)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { content = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            #if os(macOS)
            .frame(maxHeight: content)
            #endif
            if let working {
                HStack(spacing: 8) { PageSpinner(); Text(verbatim: working).pageText(15, 21) }
                    .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 20).padding(.vertical, 8).padding(.top, 16)
                    .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.space-editor-progress")
            }
            if let problem {
                Text.page(problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 20).padding(.vertical, 12).padding(.top, 16).accessibilityIdentifier("workspace.space-editor-error")
            }
            if offersReload {
                Button(ui("Load latest")) { if changed { question = .reload } else { reload() } }
                    .buttonStyle(PageControlStyle(height: 44, wide: true)).disabled(busy).padding(.top, 16).accessibilityIdentifier("workspace.space-editor-reload")
            }
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                if offersCheck {
                    Button(ui("Check status")) { check() }.buttonStyle(PageControlStyle(height: 44)).disabled(busy)
                        .accessibilityIdentifier("workspace.space-editor-check")
                }
                Button(ui("Cancel"), action: close).buttonStyle(PageControlStyle(height: 44)).keyboardShortcut(.cancelAction).disabled(busy)
                    .accessibilityIdentifier("workspace.space-editor-cancel")
                Button(ui("Save"), action: save).buttonStyle(PageControlStyle(kind: .primary, height: 44, accent: session.palette))
                    .keyboardShortcut(.defaultAction).disabled(locked).accessibilityIdentifier("workspace.space-editor-save")
            }
            .padding(.horizontal, 20).padding(.top, 17).padding(.bottom, 16)
            .overlay(alignment: .top) { Theme.cardRule.frame(height: 1) }.padding(.top, 16)
        }
        .foregroundStyle(Theme.text)
        #if os(macOS)
        .frame(width: 520).frame(maxHeight: min(720, max(420, height - 48)))
        .background(Color.workspaceBackground)
        #else
        .presentationBackground(Color.workspaceBackground).presentationDragIndicator(.visible)
        #endif
        .interactiveDismissDisabled(busy || changed)
        .onAppear { focus = .name }
        .task { await readChoices() }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.png, .jpeg, .webP, .gif, .svg]) { result in
            if case .success(let url) = result { choose(url) }
        }
        .alert(ui("Discard your changes?"), isPresented: asks(.discard)) {
            Button(ui("page.discard"), role: .destructive) { dismiss() }.accessibilityIdentifier("workspace.space-editor-discard")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("Your unsaved draft will be discarded. Closing this form does not undo a submitted request.")) }
        .alert(ui("Replace these edits with the saved Space?"), isPresented: asks(.reload)) {
            Button(ui("Load latest"), action: reload).accessibilityIdentifier("workspace.space-editor-replace")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("Discard this draft and read the latest Space?")) }
    }

    private func asks(_ what: Question) -> Binding<Bool> {
        Binding(get: { question == what }, set: { if !$0, question == what { question = nil } })
    }

    // MARK: Fields

    private var fields: some View {
        VStack(alignment: .leading, spacing: 16) {
            labelled(ui("Name")) {
                TextField("", text: limited(\.name, 200)).textFieldStyle(.plain).font(.system(size: 15)).focused($focus, equals: .name)
                    .onSubmit(save).modifier(SpaceField(focused: focus == .name)).modifier(lacking(.name)).accessibilityLabel(ui("Name")).accessibilityIdentifier("workspace.space-name")
            }
            labelled(ui("Description")) { words }
            VStack(alignment: .leading, spacing: 6) {
                labelled(ui("Space artwork")) {
                    HStack(spacing: 8) {
                        sample.frame(width: 44, height: 44).accessibilityHidden(true)
                        icons
                    }
                }
                Button { choosing = true } label: { HStack(spacing: 6) { GlyphIcon("image", size: 16).pageLevel(); Text(ui("Choose image from device")) } }
                    .buttonStyle(PageControlStyle(height: 44)).accessibilityIdentifier("workspace.space-icon-pick")
                Text.page(ui("Save adds the selected device image to this workspace.")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let choiceProblem {
                Text.page(choiceProblem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.space-icons-error")
            }
            if offersMore {
                Button(choiceProblem == nil ? ui("More images") : ui("Try again")) { Task { await readChoices() } }
                    .buttonStyle(PageControlStyle(height: 44, wide: true)).accessibilityIdentifier("workspace.space-icons-more")
            }
            labelled(ui("Entry file")) {
                TextField("", text: limited(\.entry, 4_096), prompt: Text(verbatim: "artifacts/my-space.html").foregroundStyle(Theme.workspaceSecondary.opacity(0.75)))
                    .textFieldStyle(.plain).font(.system(size: 15)).autocorrectionDisabled().focused($focus, equals: .entry).onSubmit(save)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .modifier(SpaceField(focused: focus == .entry)).modifier(lacking(.entry)).accessibilityLabel(ui("Entry file")).accessibilityIdentifier("workspace.space-entry")
            }
            Text.page(ui("Uses an existing HTML artifact under the original file owner. Registration and pinning do not generate content, schedule work or grant access to private data."))
                .pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
        }
        .disabled(locked)
    }

    private func labelled<Content: View>(_ words: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: words).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            content()
        }
    }

    private func limited(_ path: WritableKeyPath<Draft, String>, _ length: Int) -> Binding<String> {
        Binding(get: { draft[keyPath: path] }, set: { value in
            missing = nil
            draft[keyPath: path] = value.utf16.count <= length ? value : String(decoding: value.utf16.prefix(length), as: UTF16.self)
        })
    }

    private func lacking(_ field: Field) -> PageFieldMissing {
        PageFieldMissing(shown: Binding(get: { missing == field }, set: { if !$0, missing == field { missing = nil } }))
    }

    private var words: some View {
        TextEditor(text: limited(\.description, 2_000)).font(.system(size: 15)).lineSpacing(4).scrollContentBackground(.hidden).focused($focus, equals: .description)
            .padding(.horizontal, 10).padding(.top, 12.5).padding(.bottom, 9.5).frame(height: tall)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
            .modifier(PageFieldLine(focused: focus == .description))
            .accessibilityLabel(ui("Description")).accessibilityIdentifier("workspace.space-description")
            #if os(macOS)
            .overlay(alignment: .bottomTrailing) {
                Path { path in
                    for (from, to) in [(CGPoint(x: 1, y: 9), CGPoint(x: 9, y: 1)), (CGPoint(x: 5, y: 9), CGPoint(x: 9, y: 5))] { path.move(to: from); path.addLine(to: to) }
                }
                .stroke(Color(light: 0x8E8E93, dark: 0x9A9A9A), lineWidth: 1).frame(width: 10, height: 10).padding(4).padding(.trailing, 1).contentShape(Rectangle())
                .gesture(DragGesture(coordinateSpace: .global).onChanged { move in
                    let start = dragged ?? tall
                    dragged = start
                    tall = min(600, max(44, start + move.translation.height))
                }.onEnded { _ in dragged = nil })
                .accessibilityHidden(true)
            }
            #endif
    }

    @ViewBuilder private var sample: some View {
        if draft.icon.isEmpty || draft.icon == Draft.missingIcon { GlyphIcon("globe", size: 24) }
        else if let artwork, artwork.path == draft.icon { SpaceArtworkSample(id: artwork.path) { artwork.data } }
        else if let space, draft.icon == space.iconPath, let mark = space.row.spaceIcon { WorkspaceSpaceIcon(client: client, artwork: mark, size: 32, fallback: 32) }
        else { SpaceArtworkSample(id: draft.icon) { [client, path = draft.icon] in try await client.fileContents(path, limit: Client.SpaceArtwork.limit) } }
    }

    private var paths: [String] {
        var all = choices.map(\.path)
        if !draft.icon.isEmpty, draft.icon != Draft.missingIcon, draft.icon != artwork?.path, !all.contains(draft.icon) { all.append(draft.icon) }
        return all
    }

    private var icons: some View {
        Menu {
            Picker(ui("Space artwork"), selection: Binding(get: { draft.icon }, set: { path in
                draft.icon = path
                if path != artwork?.path { artwork = nil; upload = .ready }
            })) {
                Text(ui("Default globe")).tag("").accessibilityIdentifier("workspace.space-icon.globe")
                if space?.iconMissing == true { Text(ui("Original image unavailable")).tag(Draft.missingIcon) }
                if let artwork { Text(verbatim: artwork.name).tag(artwork.path).accessibilityIdentifier("workspace.space-icon.device") }
                ForEach(paths.filter { $0 != artwork?.path }, id: \.self) { Text(verbatim: $0).tag($0).accessibilityIdentifier("workspace.space-icon.\($0)") }
            }
            .pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 8) {
                Text(verbatim: draft.icon.isEmpty ? ui("Default globe") : draft.icon == Draft.missingIcon ? ui("Original image unavailable") :
                    draft.icon == artwork?.path ? artwork?.name ?? draft.icon : draft.icon)
                    .pageText(15, 22).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
                Path { path in
                    path.move(to: CGPoint(x: 4, y: 6))
                    path.addLine(to: CGPoint(x: 8, y: 10))
                    path.addLine(to: CGPoint(x: 12, y: 6))
                }
                .stroke(Color(light: 0x8F8F8F, dark: 0x8F8F8F), style: StrokeStyle(lineWidth: 1.33, lineCap: .round, lineJoin: .round)).frame(width: 16, height: 16)
            }
            .padding(.leading, 15).padding(.trailing, 13).frame(maxWidth: .infinity, minHeight: 44)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
        }
        .workspaceValueMenu().accessibilityLabel(ui("Space artwork")).accessibilityIdentifier("workspace.space-icon")
    }

    // MARK: What it does

    private func close() {
        guard !busy else { return }
        if changed { question = .discard } else { dismiss() }
    }

    private func readChoices() async {
        guard !readingChoices else { return }
        readingChoices = true
        offersMore = false
        choiceProblem = nil
        defer { readingChoices = false }
        do {
            let page = try await client.iconChoices(after: cursor)
            guard !Task.isCancelled else { return }
            let known = Set(choices.map(\.path))
            choices += page.choices.filter { !known.contains($0.path) }
            cursor = page.cursor
            offersMore = page.cursor != nil
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            if (error as? ComputerAPI.Failure)?.status == 409 { cursor = nil; choices = [] }
            choiceProblem = PageFailure(error).text(ui, host: session.host.origin)
            offersMore = true
        }
    }

    private func choose(_ url: URL) {
        guard !locked else { return }
        let opened = url.startAccessingSecurityScopedResource()
        defer { if opened { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        guard size <= Client.SpaceArtwork.limit, let data = try? Data(contentsOf: url), let chosen = Client.SpaceArtwork(name: url.lastPathComponent, data: data) else {
            problem = ui("Choose a PNG, JPEG, WebP, GIF or SVG image of at most 2 MiB.")
            return
        }
        artwork = chosen
        upload = .ready
        draft.icon = chosen.path
        problem = nil
    }

    private func reload() {
        guard let id = space?.id, !busy else { return }
        working = ui("Loading...")
        Task {
            defer { working = nil }
            do {
                let latest = try await client.space(id)
                space = latest
                attempt = nil
                artwork = nil
                upload = .ready
                draft = Draft(latest)
                baseline = draft
                problem = nil
                offersCheck = false
                offersReload = false
            } catch { failed(error) }
        }
    }

    private func check() {
        guard attempt != nil, !busy else { return }
        working = ui("Loading...")
        Task {
            await readBack()
            working = nil
        }
    }

    private func failed(_ error: any Error) {
        session.accessFailed(error, from: client)
        problem = PageFailure(error).text(ui, host: session.host.origin)
    }

    /// What became of a save the Host didn't answer.
    private func readBack() async {
        guard let attempt else { return }
        do {
            let now = try await client.space(attempt.before.id)
            if Client.matches(now, before: attempt.before, patch: attempt.patch, iconProof: attempt.proof, readBack: true) {
                self.attempt = nil
                baseline = draft
                saved(ui("Current saved result verified."))
                dismiss()
                return
            }
            offersCheck = false
            if Client.unchanged(now, from: attempt.before) {
                self.attempt = nil
                offersReload = false
                problem = ui("The Host still shows the previous revision. Your draft is here; choose Save to try again.")
            } else {
                offersReload = true
                problem = ui("The current Space could not be matched to this edit. Your draft is still here. Reload to review the saved version.")
            }
        } catch {
            session.accessFailed(error, from: client)
            let lost = error is URLError || (error as? ComputerAPI.Failure)?.status == 0, said = ui("The save could not be verified. Check the result again without resending your edit.")
            problem = lost ? said : said + " " + PageFailure(error).text(ui, host: session.host.origin)
            offersCheck = true
            offersReload = false
        }
    }

    private func save() {
        guard !locked else { return }
        let draft = draft, patch = draft.edits(from: baseline)
        if space != nil, patch.isEmpty { dismiss(); return }
        guard !draft.name.isEmpty else { focus = .name; missing = .name; return }
        guard space != nil || !draft.entry.isEmpty else { focus = .entry; missing = .entry; return }
        problem = nil
        offersReload = false
        working = ui("Saving...")
        Task {
            defer { working = nil }
            do {
                guard session.uses(client) else { throw Client.LibraryIssue.changedWorkspace }
                let proof = try await uploaded(draft)
                if let space { try await change(space, patch, proof: proof) }
                else {
                    try await client.createSpace(draft, iconProof: proof, request: request)
                    done()
                }
            } catch {
                let lost = error is URLError || (error as? ComputerAPI.Failure)?.status == 0
                if lost {
                    problem = space == nil ? ui("The save was not confirmed. This Space may already exist. Check Library or retry here with the same creation request.") :
                        ui("The update was not confirmed. Read the current Space before deciding to retry; your draft is kept here.")
                } else { failed(error) }
                let status = (error as? ComputerAPI.Failure)?.status ?? 0
                offersReload = space != nil && (lost || status == 409 || status == 408 || status >= 500)
            }
        }
    }

    private func done() {
        baseline = draft
        saved(ui("Saved"))
        dismiss()
    }

    /// The chosen picture of this device among the workspace's files, sent once; what proves its bytes goes with the save.
    private func uploaded(_ draft: Draft) async throws -> String? {
        guard let artwork, artwork.path == draft.icon else { return nil }
        guard upload != .taken else { throw Client.LibraryIssue.pathTaken }
        if upload == .ready {
            working = ui("Uploading…")
            upload = .sent
            do { try await client.upload(artwork) }
            catch let error as ComputerAPI.Failure where error.status != 0 && error.status != 408 && error.status < 500 {
                if error.status == 409 { upload = .taken; throw Client.LibraryIssue.pathTaken }
                upload = .ready
                throw error
            } catch { throw Client.LibraryIssue.uploadUnknown }
            working = ui("Saving...")
        }
        guard session.uses(client) else { throw Client.LibraryIssue.changedWorkspace }
        return artwork.proof
    }

    private func change(_ space: Client.SavedSpace, _ patch: Client.SpacePatch, proof: String?) async throws {
        var patch = patch
        patch.expectedIconSha256 = proof
        let tried = Attempt(before: space, patch: patch, proof: proof ?? patch.iconPath.flatMap { icon in choices.first { $0.path == icon }?.proof })
        do {
            let now = try await client.changeSpace(space, patch)
            guard Client.matches(now, before: space, patch: patch, iconProof: tried.proof, readBack: false) else { throw Client.LibraryIssue.invalid }
            done()
        } catch let error as ComputerAPI.Failure where error.status != 0 && error.status != 408 && error.status < 500 { throw error }
        catch {
            guard session.uses(client) else { throw Client.LibraryIssue.changedWorkspace }
            attempt = tried
            working = ui("Loading...")
            await readBack()
        }
    }
}

/// Says that a field has to have something in it, for as long as a browser does.
struct PageFieldMissing: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    @Binding var shown: Bool

    func body(content: Content) -> some View {
        content.popover(isPresented: $shown, attachmentAnchor: .rect(.bounds), arrowEdge: .bottom) {
            Text(ui("Fill out this field")).font(.system(size: 13)).padding(5).presentationCompactAdaptation(.popover)
                .accessibilityIdentifier("workspace.field-missing")
        }
        .task(id: shown) {
            guard shown else { return }
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { shown = false }
        }
    }
}

/// The line around a field that has the words.
struct PageFieldLine: ViewModifier {
    let focused: Bool
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12)
        content.overlay {
            if focused {
                ZStack {
                    shape.strokeBorder(Theme.link)
                    shape.inset(by: -1.5).stroke(Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.27), lineWidth: 3)
                }
                .allowsHitTesting(false)
            }
        }
    }
}

/// How a picture looks as an icon; a warning where it can't be shown.
private struct SpaceArtworkSample: View {
    let id: String
    let read: () async throws -> Data
    @State private var shown: (id: String, image: Image?)?

    var body: some View {
        Group {
            if let shown, shown.id == id {
                if let image = shown.image { image.resizable().scaledToFit().frame(width: 32, height: 32) }
                else { GlyphIcon("warning", size: 24) }
            } else { Color.clear }
        }
        .task(id: id) {
            guard shown?.id != id else { return }
            let data = try? await read(), image: Image? = if let data { await Image.small(data, side: 96) } else { nil }
            if !Task.isCancelled { shown = (id, image) }
        }
    }
}
