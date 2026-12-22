import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#else
import AppKit
#endif

struct WorkspaceSearchView: View {
    private typealias Hit = WorkspaceClient.Search.Hit
    private struct FileResult: Identifiable {
        let id, path: String
        let original: WorkspaceClient.Target
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var fieldSize: CGFloat = 17
    @ScaledMetric(relativeTo: .caption) private var labelSize: CGFloat = 13
    @FocusState private var focused: Bool
    #if os(iOS)
    @State private var composing = false
    #endif
    @State private var query = ""
    @State private var active: UUID?
    @State private var pending: Task<Void, Never>?
    @State private var items: [Hit] = []
    @State private var page: WorkspaceClient.Search?
    @State private var selected: String?
    @State private var problem: String?
    @State private var file: FileResult?

    private var recents: Bool { query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var busy: Bool { pending != nil }
    private var backdrop: Double {
        #if os(macOS)
        if session.index?.desktopShell == true { return scheme == .dark ? 0.4 : 0.1 }
        #endif
        return 7.0 / 15
    }

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                Button(action: dismiss) {
                    Color.black.opacity(backdrop).ignoresSafeArea().contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Close search")).accessibilityIdentifier("workspace.close-list")
                .accessibilitySortPriority(-1)
                VStack(spacing: 0) {
                    header
                    results
                }
                .frame(width: max(1, min(512, proxy.size.width - 32)), height: max(1, min(404, proxy.size.height - 40)))
                .background(Color(light: 0xFFFFFF, dark: 0x181819))
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .circular))
                .shadow(color: .black.opacity(0.16), radius: 8, y: 6)
                .shadow(color: .black.opacity(0.12), radius: 16, y: 8)
                .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.search-dialog")
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
        .onKeyPress(.escape) {
            guard file == nil, !marked else { return .ignored }
            dismiss()
            return .handled
        }
        .onAppear {
            guard active == nil, pending == nil, problem == nil, file == nil else { return }
            focused = true
            start(query)
        }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidChangeNotification)) { note in
            if focused, let input = note.object as? UITextField, input.isFirstResponder { composing = input.markedTextRange != nil }
        }
        .onChange(of: focused) { _, editing in if !editing { composing = false } }
        #endif
        .onDisappear { cancel() }
        .onChange(of: session.searchRevision) { _, _ in sourcesChanged() }
        .sheet(item: $file, onDismiss: { if problem == nil { dismiss() } }) { result in
            if WorkspaceFile.isMedia(result.path) || WorkspaceFile.isPicture(result.path) {
                WorkspaceDocumentView(file: WorkspaceFile(path: result.path, source: .search(result.id)), session: session)
            } else {
                WorkspaceSearchDocument(client: client, session: session, id: result.id, path: result.path, original: result.original)
            }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image("NavSearch").foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            TextField(String(localized: "Search"), text: Binding(get: { query }, set: { text in
                if text != query && file == nil { start(text, delayed: true) }
            }),
                      prompt: Text(String(localized: "Search")).foregroundStyle(Theme.workspaceSecondary))
                .font(.system(size: fieldSize)).textFieldStyle(.plain)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled().submitLabel(.search)
                .focused($focused).accessibilityIdentifier("workspace.query")
                .frame(minHeight: 44).contentShape(Rectangle()).onTapGesture { focused = true }
                .onSubmit {
                    guard !marked, let hit = items.first(where: { $0.id == selected }) else { return }
                    open(hit)
                }
                .onKeyPress(.downArrow) { move(1) }
                .onKeyPress(.upArrow) { move(-1) }
            if !query.isEmpty {
                Button { start(""); focused = true } label: {
                    TabGlyph(key: "close").stroke(style: .navigation(18)).frame(width: 18, height: 18)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityLabel(String(localized: "Clear search")).accessibilityIdentifier("workspace.search-clear")
            }
        }
        .padding(.leading, 24).padding(.trailing, query.isEmpty ? 18 : 12)
        .frame(minHeight: max(70, fieldSize + 20))
        .overlay(alignment: .bottom) { Theme.outline.frame(height: 1) }
        .overlay {
            if focused {
                UnevenRoundedRectangle(topLeadingRadius: 24, bottomLeadingRadius: 12, bottomTrailingRadius: 12, topTrailingRadius: 24)
                    .strokeBorder(Theme.workspaceAccent, lineWidth: 2).padding(1).allowsHitTesting(false)
            }
        }
    }

    private var results: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id("search-start")
                    if let problem {
                        Text(verbatim: problem).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 12).padding(.vertical, 10)
                            .foregroundStyle(Color(light: 0xA32822, dark: 0xFF918A)).accessibilityIdentifier("workspace.search-error")
                        Button(String(localized: "Try Again")) { start(query); focused = true }
                            .accessibilityIdentifier("workspace.search-retry").padding(.leading, 12).padding(.bottom, 6)
                    }
                    if problem == nil || !items.isEmpty {
                        Text(recents ? String(localized: "Recents") : String(localized: "Results"))
                            .font(.system(size: labelSize)).frame(minHeight: 23).accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier(recents ? "workspace.search-recents" : "workspace.search-results")
                    }
                    ForEach(items) { hit in
                        SearchRow(hit: hit, selected: selected == hit.id) { open(hit) }
                            .disabled(busy)
                    }
                    if busy {
                        ProgressView(String(localized: "Searching…")).controlSize(.small)
                            .padding(12).accessibilityIdentifier("workspace.search-loading")
                    } else if let page, problem == nil {
                        summary(page)
                    }
                }
                .font(.system(size: labelSize)).foregroundStyle(Theme.workspaceSecondary)
                .buttonStyle(SearchButtonStyle())
                .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollIndicators(.hidden)
            .onChange(of: query) { _, _ in reader.scrollTo("search-start", anchor: .top) }
            .onChange(of: selected) { old, next in
                if old != nil, let next { reader.scrollTo(next) }
            }
            .onChange(of: problem) { _, message in
                if message != nil { reader.scrollTo("search-start", anchor: .top) }
            }
        }
    }

    @ViewBuilder private func summary(_ page: WorkspaceClient.Search) -> some View {
        if page.complete && items.isEmpty {
            Text(recents ? String(localized: "No recent chats or public files") : String(localized: "No matches in visible chats and public files"))
                .padding(12).accessibilityIdentifier("workspace.search-empty")
        }
        if !page.coverage.issues.isEmpty {
            let reasons = page.coverage.issues.map { "\($0.label): \($0.count.formatted())." }
            Text(verbatim: ([String(localized: "Partial search.")] + reasons).joined(separator: " "))
                .font(.system(size: labelSize * 12 / 13)).frame(minHeight: 18)
                .padding(.horizontal, 12).padding(.top, 10).accessibilityIdentifier("workspace.search-partial")
        }
        if let cursor = page.nextCursor, let active {
            Button(recents ? String(localized: "More recents") : String(localized: "Continue search")) {
                guard !busy, self.active == active, self.page?.nextCursor == cursor else { return }
                load(active, cursor: cursor)
            }
            .padding(.top, 4).accessibilityIdentifier("workspace.more-search")
        }
        if !page.complete {
            Text(String(localized: "\(page.coverage.sources) sources checked. This is not a complete search."))
                .font(.system(size: labelSize * 12 / 13)).frame(minHeight: 18)
                .padding(.horizontal, 12).padding(.top, 10).accessibilityIdentifier("workspace.search-progress")
        }
    }

    private var marked: Bool {
        #if os(macOS)
        (NSApp.keyWindow?.firstResponder as? NSTextInputClient)?.hasMarkedText() == true
        #else
        composing
        #endif
    }

    private func move(_ delta: Int) -> KeyPress.Result {
        guard !marked, focused, !busy, !items.isEmpty else { return .ignored }
        let row = items.firstIndex { $0.id == selected } ?? 0
        selected = items[max(0, min(row + delta, items.count - 1))].id
        return .handled
    }

    private func cancel() {
        pending?.cancel()
        pending = nil
        selected = nil
        items = []
        page = nil
        guard let id = active else { return }
        active = nil
        client.closeSearch(id)
    }

    private func sourcesChanged() {
        guard active != nil else { return }
        cancel()
        problem = String(localized: "Sources changed. Search again to see current results.")
        file = nil
    }

    private func dismiss() {
        cancel()
        close()
    }

    private func start(_ text: String, delayed: Bool = false) {
        cancel()
        query = text
        problem = nil
        let id = UUID()
        if delayed {
            pending = Task {
                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                guard !Task.isCancelled else { return }
                load(id)
            }
        } else { load(id) }
    }

    private func load(_ id: UUID, cursor: String? = nil) {
        pending = Task {
            guard !Task.isCancelled, session.uses(client) else { return }
            active = id
            do {
                let result = try await client.search(query, request: id, cursor: cursor)
                guard active == id, !Task.isCancelled, session.uses(client) else { return }
                guard Set(items.map(\.id)).isDisjoint(with: result.items.map(\.id)) else { throw WorkspaceClient.Issue.incompatible }
                items += result.items
                page = result
                if selected == nil { selected = items.first?.id }
                pending = nil
            } catch {
                failed(error, request: id, continuing: cursor != nil)
            }
        }
    }

    private func open(_ hit: Hit) {
        guard let id = active, !busy, file == nil, items.contains(where: { $0.id == hit.id }), session.uses(client) else { return }
        let revision = session.searchRevision
        pending = Task {
            do {
                let target = try await client.searchTarget(hit)
                guard active == id, !Task.isCancelled, session.uses(client) else { return }
                guard revision == session.searchRevision else { sourcesChanged(); return }
                guard !session.sending, !session.saving, session.messageEdit == nil, session.pendingRerun == nil else {
                    throw WorkspaceClient.Issue.route
                }
                pending = nil
                if let path = target.path, target.kind == "file" {
                    focused = false
                    file = FileResult(id: hit.id, path: path, original: target)
                } else if let chat = target.conversationId {
                    guard (session.index?.main == chat) == (hit.source?.mainChat == true) else { throw WorkspaceClient.Issue.incompatible }
                    let next: WorkspaceSession.Selection = chat == session.index?.main ? .main : .side(chat)
                    if hit.kind == "message" {
                        let match = try target.messageMatch(for: hit)
                        session.select(next, search: (match, id))
                        guard session.sourceWindow?.id == hit.id else { throw WorkspaceClient.Issue.searchSource }
                        active = nil
                    } else { session.select(next) }
                    dismiss()
                }
            } catch { failed(error, request: id) }
        }
    }

    private func failed(_ error: any Error, request: UUID, continuing: Bool = false) {
        guard active == request, !Task.isCancelled, session.uses(client) else { return }
        session.accessFailed(error, from: client)
        let status = (error as? ComputerAPI.Failure)?.status
        pending = nil
        selected = nil
        if continuing, !items.isEmpty, status == 0 || (status ?? 0) >= 500 {
            problem = String(localized: "Search could not continue. Previous results are kept below; try again to refresh them.")
        } else {
            cancel()
            switch status {
            case 404: problem = String(localized: "This search result is no longer available. Search again to read the current source.")
            case 409: problem = String(localized: "Sources changed. Search again to see current results.")
            case 0: problem = String(localized: "Search could not load. Your query is kept. Try again.")
            default: problem = error.localizedDescription
            }
        }
    }
}

private struct SearchButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.callout.weight(.medium)).foregroundStyle(Theme.text)
            .padding(.horizontal, 16).frame(minHeight: 44)
            .background(Theme.surface, in: Capsule()).contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.62 : 1)
    }
}

private extension WorkspaceClient.Search.Coverage.Problem {
    var label: String {
        switch code {
        case "unsupported-text": String(localized: "Unsupported file text (no PDF or OCR)")
        case "unreadable-text": String(localized: "Unreadable file content")
        case "unregistered-files": String(localized: "Files awaiting original-owner refresh")
        case "unprepared-transcript": String(localized: "History awaiting normal preparation")
        default: String(localized: "Sources beyond the scan limit")
        }
    }
}

private struct SearchRow: View {
    let hit: WorkspaceClient.Search.Hit
    let selected: Bool
    let choose: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .callout) private var titleSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var detailSize: CGFloat = 12
    @State private var hovered = false

    private var title: String {
        if hit.source?.mainChat == true { return String(localized: "Main chat") }
        return hit.title.isEmpty ? String(localized: "New conversation") : hit.title
    }

    private var detail: Text? {
        if let request = hit.request {
            return Text(request == "feed" ? String(localized: "Feed update requested") : String(localized: "Ideas requested"))
        }
        guard hit.kind == "message" || hit.kind == "file" && hit.snippet != hit.title, !hit.snippet.isEmpty else { return nil }
        let line = hit.snippet.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
        var words = AttributedString(line)
        if let match = hit.match?.range(in: line), let range = Range(match, in: words) {
            words[range].backgroundColor = Theme.workspaceAccent.opacity(0.25)
            words[range].foregroundColor = Theme.text
        }
        return Text(words)
    }

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 8) {
                TabGlyph(key: hit.kind == "file" ? "file" : "chat").stroke(style: .navigation(16))
                    .frame(width: 16, height: 16).frame(width: 32, height: 32)
                    .foregroundStyle(Theme.text).background(Theme.surface, in: Circle()).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).font(.system(size: titleSize, weight: .medium)).foregroundStyle(Theme.text)
                        .lineLimit(typeSize.isAccessibilitySize ? 3 : 1).frame(minHeight: 20)
                    if let path = hit.source?.path {
                        Text(verbatim: path).lineLimit(typeSize.isAccessibilitySize ? 3 : 1).truncationMode(.middle).frame(minHeight: 17)
                    }
                    if let detail { detail.lineLimit(typeSize.isAccessibilitySize ? 4 : 2).frame(minHeight: 17) }
                }
                .font(.system(size: detailSize)).foregroundStyle(Theme.workspaceSecondary).multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(6).frame(minHeight: 48).contentShape(Rectangle())
            .background(selected || hovered ? Color(light: 0xF4F4F4, dark: 0x28292B) : .clear, in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }
        .accessibilityAddTraits(selected ? .isSelected : []).accessibilityIdentifier("workspace.result.\(hit.id)")
    }
}

extension View {
    func searchOutline(_ selected: Bool, radius: CGFloat = 10) -> some View {
        overlay {
            if selected {
                RoundedRectangle(cornerRadius: radius, style: .circular)
                    .stroke(Color(light: 0x2962CD, dark: 0x4591F7), lineWidth: 2)
                    .padding(-5).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct WorkspaceGenerationLabel: View {
    let kind: String

    var body: some View {
        Label(kind == "feed" ? String(localized: "Feed update requested") : String(localized: "Ideas requested"), systemImage: "clock")
            .font(.caption).foregroundStyle(Theme.secondaryText)
    }
}

struct WorkspaceSourceBar: View {
    let reply: Bool
    let latest: () -> Void
    @ScaledMetric(relativeTo: .caption) private var labelSize: CGFloat = 12
    @ScaledMetric(relativeTo: .callout) private var actionSize: CGFloat = 14

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                label.fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: 0)
                button.fixedSize(horizontal: true, vertical: false)
            }
            VStack(spacing: 4) { label; button }.multilineTextAlignment(.center)
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
        #if os(iOS)
        .padding(.vertical, 5)
        #else
        .padding(.vertical, 1)
        #endif
    }

    private var label: some View {
        Text(reply ? String(localized: "Original message") : String(localized: "Search match"))
            .font(.system(size: labelSize)).foregroundStyle(Theme.workspaceSecondary)
    }

    private var button: some View {
        Button(action: latest) {
            Text(reply ? String(localized: "Back to composer") : String(localized: "Return to latest messages"))
                .font(.system(size: actionSize, weight: .medium)).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10).padding(.vertical, 5)
                #if os(iOS)
                .frame(minHeight: 44)
                #else
                .frame(minHeight: 36)
                #endif
                .background(Color(light: 0xEAEAEA, dark: 0x333435), in: Capsule())
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier(reply ? "workspace.quote-back" : "workspace.search-latest")
    }
}

struct WorkspaceSourceHistory: View {
    let original: WorkspaceClient.SourceWindow

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(spacing: 16) {
                    ForEach(original.window.blocks.flatMap(\.visibleParts)) { row in
                        let selected = original.matches(row)
                        if let generation = row.generation {
                            WorkspaceGenerationLabel(kind: generation).searchOutline(selected).id(row.id)
                        } else if let message = row.message, !message.isEmpty {
                            WorkspaceMessageText(text: message, mine: row.fromPerson, source: selected ? original : nil)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: row.fromPerson ? .trailing : .leading)
                                .id(row.id)
                        }
                    }
                }
                .frame(maxWidth: 700).padding(16).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .task(id: original.id) { reader.scrollTo(original.block.id, anchor: original.isReply ? .top : .center) }
            .accessibilityIdentifier("workspace.search-history")
        }
    }
}

private struct SearchFileAction: View {
    let title: String
    let glyph: String
    let id: String
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            TabGlyph(key: glyph).stroke(style: .navigation(20)).frame(width: 20, height: 20)
                .foregroundStyle(Theme.text).frame(width: 44, height: 44)
                .background(hovered ? Theme.surface : Color.workspaceBackground, in: Circle())
                .overlay { Circle().strokeBorder(Theme.outline, lineWidth: 1) }
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }
        .accessibilityIdentifier("workspace.\(id)").accessibilityLabel(title).help(title)
    }
}

struct WorkspaceSearchDownload: View {
    private nonisolated struct Original: FileDocument {
        static let readableContentTypes: [UTType] = [.data]
        let bytes: Data

        init(bytes: Data) { self.bytes = bytes }
        init(configuration: ReadConfiguration) throws {
            guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
            bytes = data
        }

        func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
            FileWrapper(regularFileWithContents: bytes)
        }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let id: String
    let name: String
    @State private var loading = false
    @State private var original: Original?
    @State private var issue: String?

    var body: some View {
        SearchFileAction(title: String(localized: "Download"), glyph: "download", id: "search-download") {
            guard session.uses(client), !loading, original == nil else { return }
            loading = true
        }
        .disabled(loading || original != nil || !session.uses(client))
        .overlay { if loading { ProgressView().controlSize(.small).background(Color.workspaceBackground) } }
        .task(id: loading) {
            guard loading else { return }
            defer { loading = false }
            do {
                let bytes = try await client.searchDownload(id)
                guard !Task.isCancelled, session.uses(client) else { return }
                original = Original(bytes: bytes)
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                session.accessFailed(error, from: client)
                switch (error as? ComputerAPI.Failure)?.status {
                case 404: issue = String(localized: "This search result is no longer available. Search again to read the current source.")
                case 409: issue = String(localized: "Sources changed. Search again to see current results.")
                case 413: issue = String(localized: "This file is too large to download here. The limit is 32 MiB.")
                default: issue = error.localizedDescription
                }
            }
        }
        .fileExporter(isPresented: Binding(get: { original != nil }, set: { if !$0 { original = nil } }),
                      document: original, contentType: .data, defaultFilename: name) { result in
            original = nil
            if case .failure(let error) = result { issue = error.localizedDescription }
        }
        .alert(String(localized: "The download didn't finish. \(issue ?? "")"),
               isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button(String(localized: "Done"), role: .cancel) {}
        }
    }
}

private struct WorkspaceSearchDocument: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let id: String
    let path: String
    let original: WorkspaceClient.Target
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .headline) private var titleSize: CGFloat = 15

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                SearchFileAction(title: String(localized: "Close"), glyph: "close", id: "search-file-close") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Text(verbatim: (path as NSString).lastPathComponent).font(.system(size: titleSize, weight: .semibold))
                    .lineLimit(2).truncationMode(.middle).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                WorkspaceSearchDownload(client: client, session: session, id: id, name: (path as NSString).lastPathComponent)
            }
            .padding(.horizontal, 12)
            if let text = original.text {
                Text(String(localized: "Original file text · read-only")).font(.callout).foregroundStyle(Theme.workspaceSecondary)
                    .padding(.horizontal, 20)
                OriginalText(text: text, match: original.range)
                    .background(Color(light: 0xF8F8F8, dark: 0x1C1C1E))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.outline, lineWidth: 1).allowsHitTesting(false) }
                    .searchOutline(original.range != nil)
                    .padding(.horizontal, 20)
            } else {
                Text(String(localized: "Text preview is unavailable for this format or size. The original file is retained."))
                    .padding(.horizontal, 20).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(.top, 8).padding(.bottom, 20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 608, height: 484)
        #endif
    }
}

private struct OriginalText {
    let text: String
    let match: WorkspaceClient.Search.Match?
    private var range: NSRange? { match?.range(in: text).map { NSRange($0, in: text) } }

    private func fittedSize(_ proposal: ProposedViewSize, content: NSAttributedString) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height, width > 32, height > 0,
              width.isFinite, height.isFinite, content.length <= 8192 else { return nil }
        let bounds = content.boundingRect(with: CGSize(width: width - 32, height: height),
                                          options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        return CGSize(width: width, height: min(height, max(54, ceil(bounds.height) + 36)))
    }
}

#if os(iOS)
extension OriginalText: UIViewRepresentable {
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.accessibilityIdentifier = "workspace.search-text"
        view.isAccessibilityElement = true
        view.accessibilityLabel = String(localized: "Original file text · read-only")
        view.isEditable = false
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        view.textContainer.lineFragmentPadding = 0
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        view.text = text
        if let range {
            view.textStorage.addAttributes([.backgroundColor: UIColor(Theme.searchMark), .foregroundColor: UIColor(Theme.searchInk)], range: range)
            DispatchQueue.main.async { view.scrollRangeToVisible(range) }
        }
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        fittedSize(proposal, content: uiView.textStorage)
    }
}
#else
extension OriginalText: NSViewRepresentable {
    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        guard let view = scroll.documentView as? NSTextView else { preconditionFailure() }
        view.setAccessibilityIdentifier("workspace.search-text")
        view.isEditable = false
        scroll.drawsBackground = false
        view.drawsBackground = false
        view.textContainerInset = NSSize(width: 16, height: 16)
        view.textContainer?.lineFragmentPadding = 0
        view.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        view.string = text
        if let range {
            view.textStorage?.addAttributes([.backgroundColor: NSColor(Theme.searchMark), .foregroundColor: NSColor(Theme.searchInk)], range: range)
            DispatchQueue.main.async { view.scrollRangeToVisible(range) }
        }
        return scroll
    }
    func updateNSView(_ view: NSScrollView, context: Context) {}

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        guard let storage = (nsView.documentView as? NSTextView)?.textStorage else { return nil }
        return fittedSize(proposal, content: storage)
    }
}
#endif
