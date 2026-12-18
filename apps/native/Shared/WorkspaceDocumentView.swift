import SwiftUI

struct WorkspaceFile: Identifiable {
    let path: String
    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }

    static func isPicture(_ path: String) -> Bool { AppModel.nativeRichContent && WorkspaceClient.supportsPicture(path) }
    static func supports(_ path: String) -> Bool { WorkspaceClient.Document.supports(path) || isPicture(path) }
}

struct WorkspaceText: View {
    let text: String
    let markdown: Bool

    private var content: Text {
        guard markdown, text.utf8.count <= 200 * 1024,
              let parsed = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else {
            return Text(verbatim: text)
        }
        return Text(parsed)
    }

    var body: some View {
        content.modifier(WorkspaceLinkReview())
    }
}

struct WorkspaceLinkReview: ViewModifier {
    @State private var link: URL?
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        content
            .environment(\.openURL, OpenURLAction { url in
                link = url
                return .handled
            })
            .alert(String(localized: "Open link?"), isPresented: Binding(get: { link != nil }, set: { if !$0 { link = nil } }), presenting: link) { url in
                Button(String(localized: "Cancel"), role: .cancel) {}
                if HostAddress.origin(of: url) != nil {
                    Button(String(localized: "Open in browser")) { openURL(url) }
                        .accessibilityIdentifier("workspace.open-link")
                }
            } message: { url in
                Text(verbatim: url.absoluteString)
            }
    }
}

struct WorkspaceDocumentView: View {
    let file: WorkspaceFile
    let session: WorkspaceSession
    @State private var original: WorkspaceClient.Document?
    @State private var picture: CGImage?
    @State private var text = ""
    @State private var problem: String?
    @State private var editing = false
    @State private var saving = false
    @State private var discard = false
    @State private var reload = 0
    @Environment(\.dismiss) private var dismiss

    private var dirty: Bool { editing && text != original?.text }

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Text(verbatim: file.name).font(.headline).lineLimit(1).truncationMode(.middle)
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
                    if original?.editable == true {
                        Button { editing = true } label: {
                            Text(String(localized: "Edit")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.document-edit")
                    }
                    WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-document", size: 44) { dismiss() }
                }
            }
            .disabled(saving)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .frame(minHeight: 44)
            if let picture {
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
            } else if problem == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else { Spacer() }
            if let problem {
                Text(verbatim: problem).font(.callout).textSelection(.enabled)
                if !editing {
                    Button(String(localized: "Try Again")) { reload += 1 }.accessibilityIdentifier("workspace.document-retry")
                }
            }
            if !editing {
                Button {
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
                if WorkspaceFile.isPicture(file.path) {
                    let image = try await client.picture(file.path)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    picture = image
                } else {
                    let document = try await client.document(file.path)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    original = document
                    text = document.text
                }
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                problem = error.localizedDescription
            }
        }
    }

    private struct WorkspacePictureView: View {
        let image: CGImage
        let name: String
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
