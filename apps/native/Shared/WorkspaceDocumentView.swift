import SwiftUI

struct WorkspaceFile: Identifiable {
    let path: String
    var source: WorkspaceClient.MediaSource = .attachment
    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }
    var searchReference: String? {
        if case .search(let id) = source { return id }
        return nil
    }

    static func isPicture(_ path: String) -> Bool { AppModel.nativeRichContent && WorkspaceClient.supportsPicture(path) }
    static func isMedia(_ path: String) -> Bool { AppModel.nativeFilePlayback && WorkspaceMedia.supports(path) }
    static func supports(_ path: String) -> Bool { WorkspaceClient.Document.supports(path) || isPicture(path) || isMedia(path) }
    static func symbol(_ path: String) -> String {
        if isMedia(path) { return WorkspaceMedia.isVideo(path) ? "film" : "waveform" }
        return isPicture(path) ? "photo" : "doc"
    }
}

struct WorkspaceText: View {
    let text: String
    let markdown: Bool
    var highlight: String?
    var markProse = false

    struct Prose: TextAttribute {}

    private static func parsed(_ text: String) -> AttributedString? {
        guard text.utf8.count <= 200 * 1024 else { return nil }
        return try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    }

    static func containsLink(_ text: String) -> Bool {
        guard text.contains("[") || text.contains("<") else { return false }
        return parsed(text)?.runs.contains { $0.link != nil } == true
    }

    static func visibleText(_ text: String) -> String {
        guard let parsed = parsed(text) else { return text }
        return String(parsed.characters)
    }

    private var content: Text {
        var value = markdown ? Self.parsed(text) : nil
        if let highlight, !highlight.isEmpty {
            var highlighted = value ?? AttributedString(text)
            if let range = highlighted.range(of: highlight) {
                highlighted[range].backgroundColor = Theme.searchMark
                highlighted[range].foregroundColor = Theme.searchInk
            }
            value = highlighted
        }
        guard let value else { return Text(verbatim: text) }
        guard markProse, value.runs.prefix(65).count <= 64 else { return Text(value) }
        var result = Text(verbatim: "")
        for run in value.runs {
            let piece = Text(AttributedString(value[run.range]))
            let words = run.link == nil && run.imageURL == nil ? piece.customAttribute(Prose()) : piece
            result = Text("\(result)\(words)")
        }
        return result
    }

    var body: some View {
        content.modifier(WorkspaceLinkReview())
    }
}

struct WorkspaceLinkReview: ViewModifier {
    private struct Destination: Identifiable {
        let url: URL
        var id: URL { url }
    }
    @State private var link: Destination?
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        let reviewed = content.environment(\.openURL, OpenURLAction { url in
            link = Destination(url: url)
            return .handled
        })
        if AppModel.nativeRichContent {
            reviewed.sheet(item: $link) { destination in
                VStack(alignment: .leading, spacing: 16) {
                    Text(String(localized: "Open link?")).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    ScrollView {
                        Text(verbatim: destination.url.absoluteString).font(.body.monospaced())
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("workspace.link-destination")
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 16) { actions(for: destination.url) }
                        VStack(spacing: 8) { actions(for: destination.url) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(24)
                #if os(iOS)
                .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
                #else
                .frame(width: 480, height: 266)
                #endif
            }
        } else {
            reviewed.alert(String(localized: "Open link?"), isPresented: Binding(get: { link != nil }, set: { if !$0 { link = nil } }), presenting: link) { destination in
                Button(String(localized: "Cancel"), role: .cancel) {}
                if HostAddress.origin(of: destination.url) != nil {
                    Button(String(localized: "Open in browser")) { openURL(destination.url) }
                        .accessibilityIdentifier("workspace.open-link")
                }
            } message: { destination in
                Text(verbatim: destination.url.absoluteString)
            }
        }
    }

    @ViewBuilder private func actions(for url: URL) -> some View {
        Button(role: .cancel) { link = nil } label: {
            Text(String(localized: "Cancel")).padding(.horizontal, 12).frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.cancel-link")
        if HostAddress.origin(of: url) != nil {
            Button { link = nil; openURL(url) } label: {
                Text(String(localized: "Open in browser")).fontWeight(.medium)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: Theme.buttonHeight)
                    .foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: RoundedRectangle(cornerRadius: Theme.buttonHeight / 2, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.open-link")
        }
    }
}

struct WorkspaceDocumentView: View {
    let file: WorkspaceFile
    let session: WorkspaceSession
    @State private var original: WorkspaceClient.Document?
    @State private var picture: CGImage?
    @State private var playback: WorkspacePlayback?
    @State private var text = ""
    @State private var problem: String?
    @State private var editing = false
    @State private var saving = false
    @State private var discard = false
    @State private var reload = 0
    @Environment(\.dismiss) private var dismiss

    private var dirty: Bool { editing && text != original?.text }
    private var media: Bool { WorkspaceFile.isMedia(file.path) }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Text(verbatim: file.name).font(.headline).lineLimit(media ? 3 : 1).truncationMode(.middle)
                Spacer()
                if editing {
                    Button {
                        if dirty { discard = true } else { editing = false }
                    } label: {
                        Text(String(localized: "Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .accessibilityIdentifier("workspace.document-cancel")
                    Button { Task { await save() } } label: {
                        Text(String(localized: "Save")).fontWeight(.semibold)
                            .foregroundStyle(dirty && text.utf8.count <= 200 * 1024 ? Theme.text : Theme.secondaryText)
                            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .disabled(!dirty || text.utf8.count > 200 * 1024 || saving)
                    .accessibilityIdentifier("workspace.document-save")
                } else {
                    if let id = file.searchReference, let client = session.client {
                        WorkspaceSearchDownload(client: client, session: session, id: id, name: file.name)
                    }
                    if original?.editable == true {
                        Button { editing = true } label: {
                            Text(String(localized: "Edit")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.document-edit")
                    }
                    WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-document", size: 44) {
                        playback?.stop()
                        dismiss()
                    }
                }
            }
            .disabled(saving)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .frame(minHeight: 44)
            if let playback {
                WorkspacePlaybackView(playback: playback, name: file.name) {
                    playback.stop()
                    self.playback = nil
                    problem = String(localized: "This recording or video couldn’t be played.")
                }
                .onChange(of: session.uses(playback.client)) { _, current in
                    if !current {
                        playback.stop()
                        self.playback = nil
                        problem = WorkspaceClient.Issue.replaced.localizedDescription
                    }
                }
            } else if let picture {
                WorkspacePictureView(image: picture, name: file.name)
            } else if let original {
                if editing {
                    TextEditor(text: $text)
                        .font(.body.monospaced()).autocorrectionDisabled()
                        .disabled(saving)
                        .accessibilityLabel(file.name)
                        .accessibilityIdentifier("workspace.document-editor")
                    if text.utf8.count > 200 * 1024 { Text(String(localized: "Markdown files are limited to 200 KiB.")) }
                } else if text.isEmpty {
                    ContentUnavailableView(String(localized: "Empty file"), systemImage: "doc")
                } else {
                    ScrollView {
                        WorkspaceText(text: original.text, markdown: original.markdown)
                            .font(original.markdown ? .body : .callout.monospaced())
                            .lineSpacing(4).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("workspace.document")
                    }
                }
            } else if media && problem == nil {
                ProgressView(String(localized: "Loading media…")).frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityIdentifier("workspace.media-loading")
            } else if problem == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            if let problem {
                if editing {
                    Text(verbatim: problem).font(.callout).textSelection(.enabled)
                } else {
                    ContentUnavailableView {
                        Label(String(localized: "Preview unavailable"), systemImage: WorkspaceFile.symbol(file.path))
                    } description: {
                        Text(verbatim: problem)
                    } actions: {
                        Button { reload += 1 } label: {
                            Text(String(localized: "Try Again")).fontWeight(.medium)
                                .padding(.horizontal, 16).frame(minHeight: media ? 50 : 44)
                                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule()).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.document-retry")
                    }
                }
            }
            if !editing, file.searchReference == nil {
                Button {
                    playback?.stop()
                    dismiss()
                    session.openFull(WorkspaceClient.filePath(file.path))
                } label: {
                    Text(String(localized: "Open full workspace")).frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.document-full")
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 12)
        #if os(macOS)
        .frame(width: 608, height: 484)
        #endif
        .interactiveDismissDisabled(dirty || saving)
        .onDisappear { playback?.stop() }
        .confirmationDialog(String(localized: "Discard changes?"), isPresented: $discard, titleVisibility: .visible) {
            Button(String(localized: "Discard"), role: .destructive) {
                editing = false
                text = original?.text ?? ""
                problem = nil
                reload += 1
            }.accessibilityIdentifier("workspace.document-discard")
            Button(String(localized: "Cancel"), role: .cancel) {}
        }
        .task(id: reload) {
            guard let client = session.client, session.uses(client) else {
                problem = WorkspaceClient.Issue.replaced.localizedDescription
                return
            }
            problem = nil
            original = nil
            picture = nil
            do {
                if media {
                    guard client.matchesAccessHost(session.host) else { throw WorkspaceClient.Issue.incompatible }
                    let content = try await client.media(file.path, source: file.source)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    playback = WorkspacePlayback(content, client: client)
                } else if WorkspaceFile.isPicture(file.path) {
                    let image = try await client.picture(file.path, searchTarget: file.searchReference)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    picture = image
                } else {
                    guard file.searchReference == nil else { throw WorkspaceClient.Issue.preview }
                    let document = try await client.document(file.path)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    original = document
                    text = document.text
                }
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                if media, error as? WorkspaceClient.Issue == .preview {
                    problem = String(localized: "Check that the original file is still available, supported and no larger than 32 MiB.")
                } else { problem = error.localizedDescription }
            }
        }
    }

    struct WorkspacePictureView: View {
        let image: CGImage
        let name: String
        var doubleTap = false
        @State private var zoom: CGFloat = 1
        @GestureState private var pinch: CGFloat = 1

        private var scale: CGFloat { min(6, max(1, zoom * pinch)) }
        private var percentage: String { Double(scale).formatted(.percent.precision(.fractionLength(0))) }

        var body: some View {
            VStack(spacing: 8) {
                GeometryReader { proxy in
                    let pixels = CGSize(width: image.width, height: image.height)
                    let size = WorkspaceScreenClient.Viewport(size: proxy.size, image: pixels, zoom: scale).rect.size
                    ScrollView([.horizontal, .vertical]) {
                        Image(decorative: image, scale: 1).resizable()
                            .frame(width: size.width, height: size.height)
                            .frame(minWidth: proxy.size.width, minHeight: proxy.size.height)
                            .accessibilityElement().accessibilityLabel(name)
                            .accessibilityIdentifier("workspace.picture")
                    }
                    .defaultScrollAnchor(.center)
                    .scrollDisabled(scale == 1)
                    .simultaneousGesture(doubleTap ? TapGesture(count: 2).onEnded { zoom = zoom == 1 ? 3 : 1 } : nil)
                    .simultaneousGesture(MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
                        .onEnded { value in zoom = min(6, max(1, zoom * value.magnification)) })
                }
                HStack(spacing: 12) {
                    WorkspaceAction(title: String(localized: "Zoom Out"), icon: "minus.magnifyingglass", id: "picture-out", size: 44) {
                        zoom = max(1, zoom / 2)
                    }.disabled(zoom == 1)
                    Button { zoom = 1 } label: {
                        Text(verbatim: percentage).monospacedDigit()
                            .frame(minWidth: 72, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(String(localized: "Fit image"))
                    .accessibilityValue(percentage)
                    .accessibilityIdentifier("workspace.picture-fit")
                    WorkspaceAction(title: String(localized: "Zoom In"), icon: "plus.magnifyingglass", id: "picture-in", size: 44) {
                        zoom = min(6, zoom * 2)
                    }.disabled(zoom == 6)
                }
            }
        }
    }

    private func save() async {
        guard dirty, !saving, let original, let client = session.client else { return }
        saving = true
        defer { saving = false }
        do {
            try await client.saveDocument(original, text: text)
            editing = false
            reload += 1
        } catch { problem = error.localizedDescription }
    }
}
