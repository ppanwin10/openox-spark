import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#else
import AppKit
#endif

struct WorkspaceSearchView: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Hit = WorkspaceClient.Search.Hit
    private struct FileResult: Identifiable {
        let hit: Hit
        let path: String
        let original: WorkspaceClient.Target
        var id: String { hit.id }
        /// A picture, a recording or a video shows itself instead of its text.
        var shows: Bool { WorkspaceFile.isMedia(path) || WorkspaceFile.isPicture(path) }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var fieldSize: CGFloat = 17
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
                .accessibilityLabel(ui("Close search")).accessibilityIdentifier("workspace.close-list")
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
                .accessibilityHidden(file != nil)
                if let file, !file.shows {
                    WorkspaceSearchDocument(client: client, session: session, hit: file.hit, path: file.path, original: file.original, close: dismiss) {
                        self.file = nil
                        start(query)
                        focused = true
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
        .onKeyPress(.escape) {
            guard file?.shows != true, !marked else { return .ignored }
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
        .sheet(item: Binding(get: { file?.shows == true ? file : nil }, set: { file = $0 }), onDismiss: { if problem == nil { dismiss() } }) { result in
            WorkspaceDocumentView(file: WorkspaceFile(path: result.path, source: .search(result.id)), session: session)
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            // The field takes a little of the icon's room, and more once the button to clear it is there.
            GlyphIcon("search", size: query.isEmpty ? 20.5 : 18.5).foregroundStyle(Theme.workspaceSecondary)
            TextField(ui("Search"), text: Binding(get: { query }, set: { text in
                if text != query && file == nil { start(text, delayed: true) }
            }),
                      prompt: Text(ui("Search")).foregroundStyle(Theme.hint))
                .font(.system(size: fieldSize)).foregroundStyle(Theme.workspaceSecondary).textFieldStyle(.plain)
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
                    GlyphIcon("close", size: 18).foregroundStyle(Theme.text)
                        #if os(iOS)
                        .frame(width: 44, height: 44)
                        #else
                        .frame(width: 32, height: 44)
                        #endif
                        .contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityLabel(ui("Clear search")).accessibilityIdentifier("workspace.search-clear")
            }
        }
        .padding(.leading, 24).padding(.trailing, 18)
        .frame(minHeight: max(69, fieldSize + 20)).padding(.bottom, 1)
        .overlay(alignment: .bottom) { Theme.cardRule.frame(height: 1) }
        .overlay {
            if focused {
                UnevenRoundedRectangle(topLeadingRadius: 24, bottomLeadingRadius: 12, bottomTrailingRadius: 12, topTrailingRadius: 24)
                    .strokeBorder(Theme.link, lineWidth: 2).padding(1).allowsHitTesting(false)
            }
        }
    }

    private var results: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id("search-start")
                    if let problem {
                        note(problem, id: "search-error", color: Theme.dialogProblem)
                        Button(ui("Try again")) { start(query); focused = true }.buttonStyle(PageButtonStyle(inset: 16))
                            .padding(.horizontal, 12).padding(.vertical, 4).accessibilityIdentifier("workspace.search-retry")
                    }
                    if problem == nil || !items.isEmpty {
                        Text(recents ? ui("Recents") : ui("Results")).pageText(13, 23).foregroundStyle(Theme.workspaceSecondary)
                            .accessibilityAddTraits(.isHeader).accessibilityIdentifier(recents ? "workspace.search-recents" : "workspace.search-results")
                    }
                    ForEach(items) { hit in
                        SearchRow(hit: hit, selected: selected == hit.id) { open(hit) }
                            .disabled(busy)
                    }
                    if busy {
                        HStack(spacing: 6) { PanelSpinner(); Text(ui("Searching…")).pageText(12, 18).foregroundStyle(Theme.workspaceSecondary) }
                            .padding(.horizontal, 12).padding(.vertical, 10).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.search-loading")
                    } else if let page, problem == nil {
                        summary(page)
                    }
                }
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
            Text(recents ? ui("No recent chats or public files") : ui("No matches in visible chats and public files"))
                .pageText(14, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .padding(12).padding(.vertical, 14).accessibilityIdentifier("workspace.search-empty")
        }
        if !page.coverage.issues.isEmpty {
            let reasons = page.coverage.issues.map { "\($0.label(ui)): \($0.count)." }
            note(([ui("Partial search.")] + reasons).joined(separator: " "), id: "search-partial")
        }
        if let cursor = page.nextCursor, let active {
            Button(recents ? ui("More recents") : ui("Continue search")) {
                guard !busy, self.active == active, self.page?.nextCursor == cursor else { return }
                load(active, cursor: cursor)
            }
            .buttonStyle(PageButtonStyle(inset: 16)).padding(.horizontal, 12).padding(.vertical, 4).accessibilityIdentifier("workspace.more-search")
        }
        if !page.complete {
            note(ui("\(page.coverage.sources) sources checked. This is not a complete search."), id: "search-progress")
        }
    }

    private func note(_ text: String, id: String, color: Color = Theme.workspaceSecondary) -> some View {
        Text(verbatim: text).pageText(12, 18).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, id == "search-error" ? 10 : 0).padding(.bottom, id == "search-partial" && page?.nextCursor != nil ? 10 : 0)
            .accessibilityIdentifier("workspace.\(id)")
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
        // A file that is open reads itself again.
        guard active != nil, file?.shows != false else { return }
        cancel()
        problem = ui("Sources changed. Search again to see current results.")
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
                    file = FileResult(hit: hit, path: path, original: target)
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
            problem = ui("Search could not continue. Previous results are kept below; try again to refresh them.")
        } else {
            cancel()
            switch status {
            case 404: problem = ui("This search result is no longer available. Search again to read the current source.")
            case 409: problem = ui("Sources changed. Search again to see current results.")
            case 0: problem = ui("Search could not load. Your query is kept. Try again.")
            default: problem = ui.error(error)
            }
        }
    }
}

private extension WorkspaceClient.Search.Coverage.Problem {
    func label(_ ui: WorkspaceStrings) -> String {
        switch code {
        case "unsupported-text": ui("Unsupported file text (no PDF or OCR)")
        case "unreadable-text": ui("Unreadable file content")
        case "unregistered-files": ui("Files awaiting original-owner refresh")
        case "unprepared-transcript": ui("History awaiting normal preparation")
        default: ui("Sources beyond the scan limit")
        }
    }
}

private struct SearchRow: View {
    @Environment(\.workspaceStrings) private var ui
    let hit: WorkspaceClient.Search.Hit
    let selected: Bool
    let choose: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var hovered = false

    private var title: String {
        if hit.source?.mainChat == true { return ui("Main chat") }
        return hit.title.isEmpty ? ui("New conversation") : hit.title
    }

    private var detail: Text? {
        if let request = hit.request {
            return Text(request == "feed" ? ui("Feed update requested") : ui("Ideas requested"))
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
                GlyphIcon(hit.kind == "file" ? "file" : "chat", size: 16).foregroundStyle(Theme.text)
                    .frame(width: 32, height: 32).background(Theme.surface, in: Circle())
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).pageText(14, 20, .medium).foregroundStyle(Theme.text).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    if let path = hit.source?.path { Text(verbatim: path).pageText(12, 17).lineLimit(typeSize.isAccessibilitySize ? 3 : 1) }
                    if let detail { detail.pageText(12, 17).lineLimit(typeSize.isAccessibilitySize ? 4 : 2) }
                }
                .foregroundStyle(Theme.workspaceSecondary).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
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
    @Environment(\.workspaceStrings) private var ui
    let kind: String

    var body: some View {
        Label(kind == "feed" ? ui("Feed update requested") : ui("Ideas requested"), systemImage: "clock")
            .font(.caption).foregroundStyle(Theme.secondaryText)
    }
}

struct WorkspaceSourceBar: View {
    @Environment(\.workspaceStrings) private var ui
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
        Text(reply ? ui("Original message") : ui("Search match"))
            .font(.system(size: labelSize)).foregroundStyle(Theme.workspaceSecondary)
    }

    private var button: some View {
        Button(action: latest) {
            Text(reply ? ui("Back to composer") : ui("Return to latest messages"))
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
    @Environment(\.workspaceStrings) private var ui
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
        SearchFileAction(title: ui("Download"), glyph: "download", id: "search-download") {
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
                case 404: issue = ui("This search result is no longer available. Search again to read the current source.")
                case 409: issue = ui("Sources changed. Search again to see current results.")
                case 413: issue = ui("This file is too large to download here. The limit is 32 MiB.")
                default: issue = ui.error(error)
                }
            }
        }
        .fileExporter(isPresented: Binding(get: { original != nil }, set: { if !$0 { original = nil } }),
                      document: original, contentType: .data, defaultFilename: name) { result in
            original = nil
            if case .failure(let error) = result { issue = ui.error(error) }
        }
        .alert(ui("The download didn't finish. \(issue ?? "")"),
               isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button(ui("Done"), role: .cancel) {}
        }
    }
}

private struct WorkspaceSearchDocument: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    let hit: WorkspaceClient.Search.Hit
    let path: String
    let original: WorkspaceClient.Target
    let close: () -> Void
    let searchAgain: () -> Void
    private struct Failure { let text: String; let stale: Bool }
    @State private var latest: WorkspaceClient.Target?
    @State private var failure: Failure?
    @State private var reading = false
    @State private var retry = 0

    private var name: String { (path as NSString).lastPathComponent }
    private var target: WorkspaceClient.Target { latest ?? original }
    #if os(macOS)
    private let windowButtons: CGFloat = 78
    #else
    private let windowButtons: CGFloat = 0
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                SearchFileAction(title: ui("Close"), glyph: "close", id: "search-file-close", action: close).keyboardShortcut(.cancelAction)
                    .padding(.leading, windowButtons)
                Spacer(minLength: 0)
                WorkspaceSearchDownload(client: client, session: session, id: hit.id, name: name)
            }
            .overlay { Text(verbatim: name).pageText(15, 20, .semibold).lineLimit(1).truncationMode(.middle).padding(.horizontal, windowButtons + 56).help(path) }
            .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 20)
            Group {
                if let failure {
                    Text(verbatim: failure.text).pageText(14, 21).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.search-file-problem")
                    Button(failure.stale ? ui("Search again") : ui("Try again")) { if failure.stale { searchAgain() } else { retry += 1 } }.buttonStyle(PageButtonStyle(inset: 16))
                        .padding(.top, 8).accessibilityIdentifier("workspace.search-file-retry")
                } else if reading {
                    Text(ui("Searching…")).pageText(12, 18).foregroundStyle(Theme.workspaceSecondary)
                } else {
                    Text(ui("Original file text · read-only")).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
                    if let text = target.text {
                        let marked = target.range != nil
                        OriginalText(text: text, match: target.range).id(text)
                            .background(Color(light: 0xF8F8F8, dark: 0x1C1C1E)).clipShape(RoundedRectangle(cornerRadius: marked ? 5 : 12))
                            .overlay { RoundedRectangle(cornerRadius: marked ? 5 : 12).strokeBorder(Color(light: 0xE6E6E6, dark: 0x343435)).allowsHitTesting(false) }
                            .searchOutline(marked).frame(maxWidth: 760).frame(maxWidth: .infinity)
                    } else {
                        Text(ui("Text preview is unavailable for this format or size. The original file is retained.")).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
                            .padding(.top, 15).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.search-file-unsupported")
                    }
                }
            }
            .padding(.horizontal, 20)
        }
        .padding(.bottom, 20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.workspaceBackground.ignoresSafeArea())
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal).accessibilityIdentifier("workspace.search-file")
        .task(id: "\(session.searchRevision)-\(retry)") { await read() }
    }

    /// What is open follows its file; the first text came with the result.
    private func read() async {
        guard revision != session.searchRevision || retry > 0 else { return }
        reading = true
        failure = nil
        defer { reading = false }
        do {
            try await Task.sleep(for: .milliseconds(80))
            let next = try await client.searchTarget(hit)
            guard !Task.isCancelled, session.uses(client) else { return }
            guard next.kind == "file", next.path == path else { throw WorkspaceClient.Issue.incompatible }
            latest = next
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            let status = (error as? ComputerAPI.Failure)?.status
            failure = switch status {
            case 409: Failure(text: ui("Sources changed. Search again to see current results."), stale: true)
            case 404: Failure(text: ui("This search result is no longer available. Search again to read the current source."), stale: true)
            default: Failure(text: ui.unread(error), stale: false)
            }
        }
    }
    @State private var revision: Int

    init(client: WorkspaceClient, session: WorkspaceSession, hit: WorkspaceClient.Search.Hit, path: String, original: WorkspaceClient.Target,
         close: @escaping () -> Void, searchAgain: @escaping () -> Void) {
        self.client = client
        self.session = session
        self.hit = hit
        self.path = path
        self.original = original
        self.close = close
        self.searchAgain = searchAgain
        _revision = State(initialValue: session.searchRevision)
    }
}

private struct OriginalText {
    /// 13 points on lines of 20: what lifts the letters is taken off the line again.
    static let lines: [NSAttributedString.Key: Any] = {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = 22
        style.maximumLineHeight = 22
        return [.paragraphStyle: style, .baselineOffset: 2]
    }()
    let text: String
    let match: WorkspaceClient.Search.Match?
    private var range: NSRange? { match?.range(in: text).map { NSRange($0, in: text) } }
    /// The end of the last line doesn't begin another.
    private var shown: String { text.last?.isNewline == true ? String(text.dropLast()) : text }

    private func fittedSize(_ proposal: ProposedViewSize, content: NSAttributedString) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height, width > 32, height > 0,
              width.isFinite, height.isFinite, content.length <= 8192 else { return nil }
        let bounds = content.boundingRect(with: CGSize(width: width - 34, height: height),
                                          options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        return CGSize(width: width, height: min(height, max(54, ceil(bounds.height) + 34)))
    }
}

#if os(iOS)
extension OriginalText: UIViewRepresentable {
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.accessibilityIdentifier = "workspace.search-text"
        view.isAccessibilityElement = true
        view.accessibilityLabel = context.environment.workspaceStrings("Original file text · read-only")
        view.isEditable = false
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 17, left: 17, bottom: 17, right: 17)
        view.textContainer.lineFragmentPadding = 0
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        view.text = shown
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
        view.textContainerInset = NSSize(width: 17, height: 17)
        view.textContainer?.lineFragmentPadding = 0
        view.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        view.string = shown
        view.textStorage?.addAttributes(Self.lines, range: NSRange(location: 0, length: view.textStorage?.length ?? 0))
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
