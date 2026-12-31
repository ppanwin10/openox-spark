import QuickLook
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

    /// How a file is shown, by its name alone.
    nonisolated enum Kind { case image, video, audio, page, markdown, code, other }

    nonisolated static func kind(_ path: String) -> Kind {
        switch (path as NSString).pathExtension.lowercased() {
        case "png", "jpg", "jpeg", "gif", "webp", "svg": .image
        case "mp4", "webm", "mov": .video
        case "mp3", "wav", "m4a", "aac", "ogg", "opus", "flac": .audio
        case "html", "htm": .page
        case "md", "markdown": .markdown
        case "json", "py", "sh", "bash", "zsh", "swift", "js", "mjs", "cjs", "ts", "tsx", "jsx", "txt", "csv", "log", "xml", "yaml", "yml", "toml", "ini", "css",
             "sql", "go", "rs", "java", "c", "h", "cpp", "rb", "env", "tsv": .code
        default: .other
        }
    }

    static func glyph(_ path: String) -> String {
        switch kind(path) {
        case .image: "image"
        case .video: "play"
        case .audio: "speaker"
        case .page: "globe"
        default: "file"
        }
    }

    static func isPicture(_ path: String) -> Bool { AppModel.nativeRichContent && WorkspaceClient.supportsPicture(path) }
    static func isMedia(_ path: String) -> Bool { AppModel.nativeFilePlayback && WorkspaceMedia.supports(path) }
    static func supports(_ path: String) -> Bool { WorkspaceClient.Document.validPath(path) }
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
    var style = MarkdownView.Style.reply
    var apart = false

    struct Prose: TextAttribute {}

    static func containsLink(_ text: String) -> Bool {
        (text.contains("](") || text.contains("<") || text.contains("http")) && MarkdownCache.shared.read(text).links
    }

    static func visibleText(_ text: String) -> String { MarkdownCache.shared.read(text).plain }

    /// The first place that has the words, wherever it is.
    private func marked(_ words: String) -> (AttributedString) -> AttributedString {
        var found = false
        return { text in
            guard !found, !words.isEmpty, let range = text.range(of: words) else { return text }
            found = true
            var out = text
            out[range].backgroundColor = Theme.searchMark
            out[range].foregroundColor = Theme.searchInk
            return out
        }
    }

    var body: some View {
        Group {
            if markdown {
                let read = MarkdownCache.shared.read(text)
                MarkdownView(content: highlight.map { read.mapped(marked($0)) } ?? read, style: style, prose: markProse, apart: apart)
            } else if let highlight { Text(marked(highlight)(AttributedString(text))) }
            else { Text(verbatim: text) }
        }
        .modifier(WorkspaceLinkReview())
    }
}

struct WorkspaceLinkReview: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    private struct Destination: Identifiable {
        let url: URL
        var id: URL { url }
    }
    @State private var link: Destination?
    @Environment(\.openURL) private var openURL
    @Environment(\.namedFiles) private var files
    @Environment(\.dynamicTypeSize) private var typeSize

    func body(content: Content) -> some View {
        let reviewed = content.environment(\.openURL, OpenURLAction { url in
            if let name = Markdown.path(url) {
                if let files, let path = files.path(name) { files.open(path) }
            } else if url.scheme == nil {
                let path = url.absoluteString.dropFirst(2)
                if path.hasPrefix("spaces/") { files?.visit(String(path)) }
            } else if HostAddress.origin(of: url) != nil || url.scheme == "mailto" { openURL(url) }
            // An address that its words don't name, or that isn't a site: the person sees it first.
            else { link = Destination(url: Markdown.real(url)) }
            return .handled
        })
        if AppModel.nativeRichContent {
            reviewed.sheet(item: $link) { destination in
                VStack(alignment: .leading, spacing: 16) {
                    Text(ui("Open link?")).font(.title2.bold()).fixedSize(horizontal: false, vertical: true)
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
            reviewed.alert(ui("Open link?"), isPresented: Binding(get: { link != nil }, set: { if !$0 { link = nil } }), presenting: link) { destination in
                Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.cancel-link")
                if HostAddress.origin(of: destination.url) != nil {
                    Button(ui("Open in browser")) { openURL(destination.url) }
                        .accessibilityIdentifier("workspace.open-link")
                }
            } message: { destination in
                Text(verbatim: destination.url.absoluteString)
            }
        }
    }

    @ViewBuilder private func actions(for url: URL) -> some View {
        Button(role: .cancel) { link = nil } label: {
            Text(ui("Cancel")).padding(.horizontal, 12).frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.cancel-link")
        if HostAddress.origin(of: url) != nil {
            Button { link = nil; openURL(url) } label: {
                Text(ui("Open in browser")).fontWeight(.medium)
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

#if os(macOS)
/// As in a browser, the room around the words scrolls with them, and what is edited is begun at its end.
private struct EditorSetting: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        Task {
            for _ in 0..<40 {
                try? await Task.sleep(for: .milliseconds(15))
                guard let text = Self.editor(near: view) else { continue }
                text.textContainerInset = NSSize(width: 0, height: 18.5)
                if view.window?.firstResponder === text { text.moveToEndOfDocument(nil); return }
            }
        }
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {}

    private static func editor(near view: NSView) -> NSTextView? {
        func inside(_ view: NSView) -> NSTextView? { view as? NSTextView ?? view.subviews.lazy.compactMap(inside).first }
        var whole = view.superview
        while let here = whole {
            if let found = inside(here) { return found }
            whole = here.superview
        }
        return nil
    }
}
#endif

/// Decision 0313: a file of the workspace over the whole window, as the page's viewer has it.
struct WorkspaceDocumentView: View {
    @Environment(\.workspaceStrings) private var ui
    let file: WorkspaceFile
    let session: WorkspaceSession
    /// Without it the viewer is in a sheet of its own.
    var close: (() -> Void)?
    /// A window of its own, which has its own way to close.
    var alone = false
    typealias Client = WorkspaceClient
    private static let textLimit: Int64 = 1_048_576

    private enum Shown {
        case loading, failed(String), card(LocalizedStringResource?, opens: Bool), picture(Data), media(WorkspaceFilePlayback), page(WorkspaceFilePage.Page), markdown(Client.Document), code(String)
    }
    @State private var shown = Shown.loading
    @State private var entry: Client.FileEntry?
    @State private var text = ""
    @State private var editing = false
    @State private var saving = false
    @State private var question = false
    @State private var saveProblem: String?
    @State private var reload = 0
    @State private var fetching: Fetch?
    @State private var preview: URL?
    @State private var outside: URL?
    @FocusState private var writing: Bool
    @Environment(\.dismiss) private var dismiss

    private enum Fetch { case download, open }

    private var kind: WorkspaceFile.Kind { WorkspaceFile.kind(file.path) }
    private var dirty: Bool { if case .markdown(let original) = shown { editing && text != original.text } else { false } }
    private var search: UUID? { file.searchReference.flatMap(UUID.init(uuidString:)) }

    var body: some View {
        VStack(spacing: 0) {
            bar
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .foregroundStyle(Theme.text).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(minWidth: close == nil && !alone ? 760 : nil, minHeight: close == nil && !alone ? 520 : nil)
        #endif
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal).accessibilityLabel(file.name)
        .interactiveDismissDisabled(dirty || saving)
        .onDisappear { stop(); clean() }
        .task(id: reload) { await load() }
        .task(id: session.searchRevision) {
            // Something of the workspace changed: this file, or where it was.
            guard session.searchRevision > 0, !editing, search == nil else { return }
            if case .loading = shown { return }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await refresh()
        }
        .alert(ui("Discard your changes?"), isPresented: $question) {
            Button(ui("page.discard"), role: .destructive, action: leave).accessibilityIdentifier("workspace.document-discard")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(verbatim: file.path + "\n\n" + ui("Your edits to this file haven’t been saved.")) }
        .alert(ui("Couldn’t save Markdown"), isPresented: Binding(get: { saveProblem != nil }, set: { if !$0 { saveProblem = nil; saving = false } })) {
            Button(ui("OK")) {}.accessibilityIdentifier("workspace.document-save-failed")
        } message: { Text(verbatim: saveProblem ?? "") }
        .quickLookPreview($preview)
    }

    // MARK: Bar

    private var bar: some View {
        HStack(spacing: 12) {
            if !alone {
                Button(action: attempt) { GlyphIcon("close", size: 20).modifier(PageCircle(size: 44, back: .workspaceBackground, outlined: true)) }
                    .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction).disabled(saving)
                    .help(ui("Close")).accessibilityLabel(ui("Close")).accessibilityIdentifier("workspace.close-document")
            }
            Text(verbatim: file.name).pageText(15, 20, .semibold).lineLimit(1).frame(maxWidth: .infinity).help(file.path)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.document-title")
            HStack(spacing: 8) { actions }.frame(minWidth: 40)
        }
        .padding(.top, 8).padding(.bottom, 12).padding(.horizontal, inset)
        .frame(height: 64)
        #if os(macOS)
        .background(WorkspaceWindowHandle())
        #endif
    }

    private var inset: CGFloat {
        #if os(macOS)
        // Beside the window's own buttons.
        close != nil || alone ? 78 : 12
        #else
        12
        #endif
    }

    @ViewBuilder private var actions: some View {
        switch shown {
        case .loading, .failed: EmptyView()
        case .markdown where editing:
            Button(action: save) { Text(saving ? ui("Saving…") : ui("Save")) }
                .buttonStyle(PageControlStyle(kind: saving ? .secondary : .primary, accent: session.palette)).keyboardShortcut("s").allowsHitTesting(!saving)
                .accessibilityIdentifier("workspace.document-save")
        case .markdown(let original):
            if original.editable, search == nil {
                Button(ui("Edit")) { text = original.text; editing = true; writing = true }.buttonStyle(PageControlStyle())
                    .accessibilityIdentifier("workspace.document-edit")
            }
            download
        case .page:
            #if os(macOS)
            if !alone {
                round("external", ui("Open in new window"), id: "document-window") { WorkspaceFileWindow.open(file, session: session, ui: ui) }
            }
            #endif
            download
        default: download
        }
    }

    private var download: some View {
        round("download", ui("Download"), id: "document-download") { fetch(.download) }
            .overlay { if fetching == .download { PageSpinner().padding(13).background(Color.workspaceBackground, in: Circle()).allowsHitTesting(false) } }
    }

    private func round(_ icon: String, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { GlyphIcon(icon, size: 20).modifier(PageCircle(size: 44, back: .workspaceBackground, outlined: true)) }
            .buttonStyle(WorkspacePress()).help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
    }

    // MARK: Content

    @ViewBuilder private var content: some View {
        switch shown {
        case .loading:
            card { PageSpinner(); Text(ui("Loading")).pageText(15, 21) }.accessibilityIdentifier("workspace.document-loading")
        case .failed(let words):
            card {
                GlyphIcon("warning", size: 32)
                Text(ui("File unavailable")).pageText(17, 22, .bold).foregroundStyle(Theme.text)
                Text.page(words).pageText(15, 21).fixedSize(horizontal: false, vertical: true)
                Button(ui("Try again")) { reload += 1 }.buttonStyle(PageControlStyle()).accessibilityIdentifier("workspace.document-retry")
            }
            .accessibilityIdentifier("workspace.document-failed")
        case .card(let note, let opens):
            card {
                GlyphIcon("file", size: 40)
                Text(verbatim: file.name).pageText(17, 22, .bold).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                if let entry { Text(verbatim: ui.fileSize(entry.size)).pageText(15, 21) }
                if let note { Text.page(ui(note)).pageText(15, 21).fixedSize(horizontal: false, vertical: true) }
                HStack(spacing: 12) {
                    if opens {
                        Button { fetch(.open) } label: { Text(ui("Open")).opacity(fetching == .open ? 0 : 1).overlay { if fetching == .open { PageSpinner() } } }
                            .buttonStyle(PageControlStyle()).disabled(fetching != nil).accessibilityIdentifier("workspace.document-open")
                    }
                    Button { fetch(.download) } label: { Text(ui("Download")) }
                        .buttonStyle(PageControlStyle(kind: .primary, accent: session.palette)).disabled(fetching != nil).accessibilityIdentifier("workspace.document-card-download")
                }
                .padding(.top, 12)
            }
            .accessibilityIdentifier("workspace.document-card")
        case .picture(let data):
            WorkspaceFilePicture(data: data, name: file.name) {
                #if os(iOS)
                shown = .card(nil, opens: true)
                #else
                fail(nil)
                #endif
            }
        case .media(let playback):
            WorkspaceFilePlayer(playback: playback, name: file.name) { fail(nil) }
                .onChange(of: session.uses(playback.client)) { _, current in if !current { fail(Client.Issue.replaced) } }
        case .page(let page):
            if let client = session.client {
                WorkspaceFilePage(page: page, name: file.name, client: client, session: session, close: attempt) { left in
                    shown = .card(left ? "This page tried to open another address and was stopped." : "This page can’t be shown here.", opens: !left)
                }
            }
        case .markdown(let original):
            if editing { editor }
            else {
                column {
                    if original.text.isEmpty { Color.clear.frame(height: 1) }
                    WorkspaceFileMarkdown(source: original.text, folder: (file.path as NSString).deletingLastPathComponent, session: session)
                        .accessibilityIdentifier("workspace.document")
                }
            }
        case .code(let whole):
            // The last line's end begins no line of its own.
            let source = whole.hasSuffix("\n") ? String(whole.dropLast()) : whole
            if source.utf8.count > 150_000 { WorkspaceLongCode(source: source).accessibilityIdentifier("workspace.document") }
            else { column { WorkspaceFileCode(source: source, language: (file.path as NSString).pathExtension.lowercased()).accessibilityIdentifier("workspace.document") } }
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: @escaping () -> Content) -> some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing: 8, content: content).multilineTextAlignment(.center).foregroundStyle(Theme.workspaceSecondary)
                    .frame(maxWidth: 372).padding(.horizontal, 24).padding(.bottom, 24).padding(.top, (bounds.size.height + 64) * 0.18)
                    .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .accessibilityElement(children: .contain)
    }

    private func column<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0, content: content).frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 40).frame(maxWidth: .infinity)
        }
    }

    private var editor: some View {
        TextEditor(text: $text).font(.system(size: 15, design: .monospaced)).lineSpacing(4).scrollContentBackground(.hidden).autocorrectionDisabled()
            .focused($writing).disabled(saving).padding(.horizontal, 12)
            #if os(macOS)
            .background { EditorSetting() }
            #else
            .padding(.vertical, 17)
            #endif
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
            .overlay { if writing { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.link).allowsHitTesting(false) } }
            .frame(maxWidth: 760).padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 40)
            .accessibilityLabel(file.name).accessibilityIdentifier("workspace.document-editor")
    }

    // MARK: Reading

    private func stop() { if case .media(let playback) = shown { playback.stop() } }

    private func fail(_ error: (any Error)?) {
        stop()
        if let error, let client = session.client { session.accessFailed(error, from: client) }
        let failure = error as? ComputerAPI.Failure
        shown = .failed(failure?.status == 404 ? ui("This original file was moved or deleted. Return to Files or Library to find its current location.") :
            failure?.status == 403 || failure?.code == "permission_denied" ? ui("Access to this file was denied. Check its original access settings before trying again.") :
            error as? Client.Issue == .replaced ? ui.error(Client.Issue.replaced) : ui("This information could not be loaded. Try again."))
    }

    private func load() async {
        guard let client = session.client, session.uses(client), Client.Document.validPath(file.path) else { fail(Client.Issue.replaced); return }
        stop()
        shown = .loading
        editing = false
        do {
            if search == nil {
                guard let found = try await client.fileEntry(file.path) else { throw ComputerAPI.Failure(status: 404, code: nil, message: "Not found", reach: nil) }
                entry = found
            }
            try Task.checkCancellation()
            let next: Shown
            switch kind {
            case .image:
                if let size = entry?.size, size > 256 << 20 { next = .card("This file is too large to show here.", opens: true) }
                else { next = .picture(try await client.wholeFile(file.path, size: entry?.size, search: search)) }
            case .video, .audio: next = .media(WorkspaceFilePlayback(path: file.path, video: kind == .video, client: client, search: search))
            case .page:
                do {
                    let found = try await client.framePage(file.path, version: entry?.stamp ?? "")
                    next = .page(.init(path: file.path, bytes: found.page, policy: found.policy))
                }
                catch let error as ComputerAPI.Failure where [400, 404, 413, 415, 422].contains(error.status) { next = .card("This page can’t be shown here.", opens: true) }
            case .other: next = .card(nil, opens: true)
            case .markdown, .code:
                if let size = entry?.size, size > Self.textLimit { next = .card("This file is too large to show here.", opens: true); break }
                let words = String(decoding: try await client.wholeFile(file.path, size: entry?.size, search: search), as: UTF8.self)
                next = kind == .markdown ? .markdown(.init(path: file.path, text: words)) : .code(words)
            }
            guard !Task.isCancelled, session.uses(client) else { return }
            shown = next
        } catch {
            if !Task.isCancelled { fail(error) }
        }
    }

    private func refresh() async {
        guard let client = session.client, session.uses(client) else { return }
        do {
            let found = try await client.fileEntry(file.path)
            guard !Task.isCancelled, !editing else { return }
            guard let found else { throw ComputerAPI.Failure(status: 404, code: nil, message: "Not found", reach: nil) }
            if found.stamp != entry?.stamp { reload += 1 }
        } catch { if !Task.isCancelled { fail(error) } }
    }

    // MARK: What can be done with it

    private func attempt() {
        guard !saving else { return }
        if dirty { question = true } else { leave() }
    }

    private func leave() {
        stop()
        if alone { editing = false; reload += 1 } else if let close { close() } else { dismiss() }
    }

    private func save() {
        guard !saving, case .markdown(let original) = shown, let client = session.client else { return }
        guard dirty else { editing = false; Task { await refresh() }; return }
        saving = true
        let windows = original.text.contains("\r\n"), words = windows ? text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "\r\n") : text
        Task {
            do {
                try await client.saveFile(file.path, words, previous: original.text)
                entry = (try? await client.fileEntry(file.path)) ?? entry
                shown = .markdown(.init(path: file.path, text: words))
                editing = false
                saving = false
            } catch {
                session.accessFailed(error, from: client)
                saveProblem = (error as? ComputerAPI.Failure).map { $0.status == 0 ? PageFailure(error).text(ui, host: session.host.origin) : ui.catalog($0.message) } ?? ui.error(error)
            }
        }
    }

    private func fetch(_ what: Fetch) {
        guard fetching == nil, let client = session.client else { return }
        fetching = what
        Task {
            defer { fetching = nil }
            do {
                let file = try await WorkspaceDownload.fetch(self.file.path, client: client, search: search, keep: what == .download)
                if what == .open { clean(); outside = file; preview = file }
                else { WorkspaceDownload.tell(file, host: session.host) }
            } catch {
                session.accessFailed(error, from: client)
                AppModel.shared.show(ui("The download didn’t finish. \(PageFailure(error).text(ui, host: session.host.origin))"))
            }
        }
    }

    private func clean() {
        if let outside { try? FileManager.default.removeItem(at: outside.deletingLastPathComponent()) }
        outside = nil
    }

    struct WorkspacePictureView: View {
        @Environment(\.workspaceStrings) private var ui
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
                    WorkspaceAction(title: ui("Zoom Out"), icon: "minus.magnifyingglass", id: "picture-out", size: 44) {
                        zoom = max(1, zoom / 2)
                    }.disabled(zoom == 1)
                    Button { zoom = 1 } label: {
                        Text(verbatim: percentage).monospacedDigit()
                            .frame(minWidth: 72, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Fit image"))
                    .accessibilityValue(percentage)
                    .accessibilityIdentifier("workspace.picture-fit")
                    WorkspaceAction(title: ui("Zoom In"), icon: "plus.magnifyingglass", id: "picture-in", size: 44) {
                        zoom = min(6, zoom * 2)
                    }.disabled(zoom == 6)
                }
            }
        }
    }

}
