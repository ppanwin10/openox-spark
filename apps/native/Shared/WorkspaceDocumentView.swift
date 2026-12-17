import SwiftUI

struct WorkspaceFile: Identifiable {
    let path: String
    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }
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
            if let original {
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
            guard let client = session.client else { return }
            problem = nil
            original = nil
            do {
                let document = try await client.document(file.path)
                guard !Task.isCancelled else { return }
                original = document
                text = document.text
            } catch { if !Task.isCancelled { problem = error.localizedDescription } }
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
