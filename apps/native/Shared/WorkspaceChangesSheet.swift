import Observation
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

extension Theme {
    enum Coding {
        static let mark = Color(light: 0xE5E5E5, dark: 0x3D3E3E)
        static let line = Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3)
        static let waiting = Color(light: 0x9A5B00, dark: 0xFFB340)
        static let waitingTint = Color(light: 0xFFEFD6, dark: 0x3F2C0B)
        static let failed = Color(light: 0xC4251B, dark: 0xFF6B61)
        static let failedTint = Color(light: 0xFDE3E1, dark: 0x3D1717)
        static let addedTint = Color(light: 0xDDF4E4, dark: 0x12351F)
        static let moved = Color(light: 0x2447A8, dark: 0x8FB0FF)
        static let movedTint = Color(light: 0xE8EEFB, dark: 0x1D2A44)
        static let panel = Color(light: 0xFFFFFF, dark: 0x181819)
        static let text = Color(light: 0x000000, dark: 0xFFFFFF)
        static let secondary = Color(light: 0x5C5C5C, dark: 0xB4B6B9)
        static let raised = Color(light: 0xF0F0F0, dark: 0x343435)
        static let code = Color(light: 0xF4F4F5, dark: 0x202022)
        static let raisedOnCode = Color(light: 0xE5E5E6, dark: 0x3B3B3D)
        static let diff = Color(light: 0xF8F8F9, dark: 0x1C1C1E)
        static let focusRing = Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.267)
    }
}

private struct CodeText: ViewModifier {
    let size, line: CGFloat
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    func body(content: Content) -> some View {
        let text = content.font(.system(size: size * scale, design: .monospaced))
        if #available(macOS 26, iOS 26, *) {
            WholeLines(line: line * scale) { text.lineHeight(.exact(points: line * scale)).offset(y: (line - size * 1.193) / 2 * scale) }
        } else { text.lineSpacing(max(0, line - size * 1.2) * scale) }
    }
}

private struct WholeLines: Layout {
    let line: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(proposal) ?? .zero
        return CGSize(width: size.width, height: (size.height / line).rounded() * line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: proposal)
    }
}

extension EnvironmentValues {
    @Entry var panelHeight: CGFloat = 800
}

extension View {
    func codeText(_ size: CGFloat = 12.5, _ line: CGFloat = 18.125) -> some View { modifier(CodeText(size: size, line: line)) }

    func revealed<Value: Equatable>(when value: Value) -> some View { modifier(RevealOnChange(value: value)) }
}

private struct RevealOnChange<Value: Equatable>: ViewModifier {
    let value: Value
    @State private var changes = 0

    func body(content: Content) -> some View {
        content.background { RevealProbe(changes: changes).accessibilityHidden(true) }.onChange(of: value) { _, _ in changes += 1 }
    }
}

#if os(macOS)
private struct RevealProbe: NSViewRepresentable {
    let changes: Int
    func makeCoordinator() -> Seen { Seen() }
    final class Seen { var changes = 0 }
    func makeNSView(context: Context) -> NSView { NSView() }
    func updateNSView(_ view: NSView, context: Context) {
        guard context.coordinator.changes != changes else { return }
        context.coordinator.changes = changes
        Task {
            view.window?.layoutIfNeeded()
            view.scrollToVisible(view.bounds.insetBy(dx: 0, dy: -8))
        }
    }
}
#else
private struct RevealProbe: UIViewRepresentable {
    let changes: Int
    func makeCoordinator() -> Seen { Seen() }
    final class Seen { var changes = 0 }
    func makeUIView(context: Context) -> UIView { UIView() }
    func updateUIView(_ view: UIView, context: Context) {
        guard context.coordinator.changes != changes else { return }
        context.coordinator.changes = changes
        Task {
            view.window?.layoutIfNeeded()
            var above = view.superview
            while let current = above, !(current is UIScrollView) { above = current.superview }
            guard let scroll = above as? UIScrollView else { return }
            scroll.scrollRectToVisible(view.convert(view.bounds.insetBy(dx: 0, dy: -8), to: scroll), animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }
}
#endif

struct WrappingRow: Layout {
    let across, down: CGFloat

    private func places(_ width: CGFloat?, _ subviews: Subviews) -> (points: [CGPoint], size: CGSize) {
        var points: [CGPoint] = [], at = CGPoint.zero, tallest: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.init(width: width, height: nil))
            if at.x > 0, let width, at.x + size.width > width { at = CGPoint(x: 0, y: at.y + tallest + down); tallest = 0 }
            points.append(at)
            widest = max(widest, at.x + size.width)
            tallest = max(tallest, size.height)
            at.x += size.width + across
        }
        return (points, CGSize(width: widest, height: at.y + tallest))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { places(proposal.width, subviews).size }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, point) in zip(subviews, places(bounds.width, subviews).points) {
            view.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: .init(width: bounds.width, height: nil))
        }
    }
}

struct WorkspaceWritingBox: View {
    let placeholder: String
    @Binding var text: String
    let rows: Int
    let least: CGFloat
    let limit: Int
    let id: String
    @State private var height: CGFloat?
    @State private var dragged: CGFloat?
    @FocusState private var focused: Bool

    private var tall: CGFloat { height ?? CGFloat(rows) * 22 + 22 }

    var body: some View {
        TextEditor(text: $text)
            .font(.system(size: 15)).lineSpacing(4).foregroundStyle(Theme.text).scrollContentBackground(.hidden).focused($focused)
            .accessibilityLabel(placeholder).accessibilityIdentifier(id)
            #if os(macOS)
            .padding(.horizontal, 10).padding(.top, 13).padding(.bottom, 3)
            #else
            .padding(.horizontal, 10).padding(.vertical, 3)
            #endif
            .overlay(alignment: .topLeading) {
                if text.isEmpty {
                    Text(verbatim: placeholder).pageText(15, 22).foregroundStyle(Color(light: 0x6B6B70, dark: 0xA3A3A3)).padding(.horizontal, 15).padding(.top, 11)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .frame(height: tall)
            .background(Theme.raised, in: .rect(cornerRadius: 12, style: .circular))
            .overlay { if focused { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Theme.link).allowsHitTesting(false) } }
            .background { if focused { RoundedRectangle(cornerRadius: 15, style: .circular).fill(Theme.Coding.focusRing).padding(-3) } }
            #if os(macOS)
            .overlay(alignment: .bottomTrailing) { grip }
            #endif
            .onChange(of: text) { _, words in
                if words.utf16.count > limit { text = String(decoding: words.utf16.prefix(limit), as: UTF16.self) }
            }
            .task {
                try? await Task.sleep(for: .milliseconds(80))
                focused = true
            }
    }

    #if os(macOS)
    private var grip: some View {
        Path { path in
            for reach in [4.5, 9] as [CGFloat] { path.move(to: CGPoint(x: 10 - reach, y: 10)); path.addLine(to: CGPoint(x: 10, y: 10 - reach)) }
        }
        .stroke(Color(light: 0x737373, dark: 0x8E8E8E), lineWidth: 1.3).frame(width: 10, height: 10).padding(.trailing, 5.25).padding(.bottom, 5.5).padding([.top, .leading], 4).contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global).onChanged { drag in
            let start = dragged ?? tall
            dragged = start
            height = max(least, start + drag.translation.height)
        }.onEnded { _ in dragged = nil })
        .onHover { ($0 ? NSCursor.resizeUpDown : .arrow).set() }
        .accessibilityHidden(true)
    }
    #endif
}

@Observable
final class WorkspaceReviewNotes {
    private var read: [String: [WorkspaceClient.ReviewNote]] = [:]

    private func key(_ entry: Int, _ session: WorkspaceSession) -> String {
        "reviewNotes.\(session.client?.connection ?? "").\(session.client?.epoch ?? 0).\(session.chatID ?? 0).\(entry)"
    }

    func of(_ entry: Int, in session: WorkspaceSession) -> [WorkspaceClient.ReviewNote] {
        let key = key(entry, session)
        if let known = read[key] { return known }
        return UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode([WorkspaceClient.ReviewNote].self, from: $0) } ?? []
    }

    func set(_ text: String, on path: String, of entry: Int, in session: WorkspaceSession) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines), others = of(entry, in: session).filter { $0.path != path }
        keep(words.isEmpty ? others : others + [.init(path: path, text: words)], under: key(entry, session))
    }

    func clear(_ entry: Int, in session: WorkspaceSession) { keep([], under: key(entry, session)) }

    private func keep(_ notes: [WorkspaceClient.ReviewNote], under key: String) {
        read[key] = notes
        if notes.isEmpty { UserDefaults.standard.removeObject(forKey: key) } else { UserDefaults.standard.set(try? JSONEncoder().encode(notes), forKey: key) }
    }
}

struct WorkspaceSidePanel<Content: View>: View {
    let title: String
    var detail: String?
    var back: (() -> Void)?
    var copied: String?
    var changes: (() -> Void)?
    var help = ""
    let close: String
    let session: WorkspaceSession
    @ViewBuilder let content: () -> Content
    @Environment(\.workspaceStrings) private var ui
    @State private var height: CGFloat = 800

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                if let back {
                    Button(action: back) { HStack(spacing: 2) { GlyphIcon("back", size: 16); Text(ui("Back")) }.foregroundStyle(Theme.Coding.text) }
                        .buttonStyle(PageButtonStyle(height: 32, back: Theme.Coding.raised)).fixedSize().accessibilityIdentifier("workspace.changes-back")
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title).pageText(20, 26, .semibold).lineLimit(1).truncationMode(.tail).help(help).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.panel-title")
                    if let detail { Text(verbatim: detail).pageText(15, 21).foregroundStyle(Theme.Coding.secondary).lineLimit(1).accessibilityIdentifier("workspace.panel-detail") }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let changes {
                    Button(action: changes) { Text(ui(LocalizedStringResource("changes.title", defaultValue: "Changes"))).foregroundStyle(Theme.Coding.text) }
                        .buttonStyle(PageButtonStyle(height: 32, back: Theme.Coding.raised)).fixedSize().accessibilityIdentifier("workspace.runs-changes")
                }
                if let copied { WorkspaceCopyButton(text: copied, label: ui("Copy diff"), size: 36, glyph: 18, id: "workspace.changes-copy", session: session) }
                Button { session.coding.panel = nil } label: { GlyphIcon("close", size: 18).frame(width: 36, height: 36).contentShape(Circle()) }
                    .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction).accessibilityLabel(close).accessibilityIdentifier("workspace.panel-close")
            }
            .padding(.top, 12).padding(.trailing, 12).padding(.bottom, 8).padding(.leading, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 0, content: content).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.bottom, 24)
            }
        }
        .foregroundStyle(Theme.Coding.text).background(Theme.Coding.panel).environment(\.panelHeight, height)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.side-panel")
    }
}

struct WorkspaceCopyButton: View {
    @Environment(\.workspaceStrings) private var ui
    let text, label: String
    let size, glyph: CGFloat
    let id: String
    let session: WorkspaceSession
    @State private var copied = 0

    var body: some View {
        Button { session.copyMessage(text); copied += 1 } label: { GlyphIcon(copied > 0 ? "check" : "copy", size: glyph).frame(width: size, height: size).contentShape(Circle()) }
            .buttonStyle(WorkspacePress()).help(label).accessibilityLabel(copied > 0 ? ui("Copied") : label).accessibilityIdentifier(id)
            .task(id: copied) {
                guard copied > 0 else { return }
                do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                copied = 0
            }
    }
}

extension WorkspaceClient {
    nonisolated struct Changes: Decodable, Equatable, Sendable {
        enum Status: String, Decodable, Sendable { case modified, added, deleted, renamed, untracked, conflict }
        struct File: Decodable, Equatable, Sendable {
            let path: String
            let status: Status
            let added, deleted: Int?
            let binary: Bool?
            let from: String?
            var counted: Bool { binary != true && added != nil }
        }
        struct Commit: Decodable, Equatable, Sendable { let hash, subject: String }
        struct Committed: Decodable, Equatable, Sendable {
            let commits: [Commit]
            let moreCommits, more: Int
            let files: [File]
            let partial: Bool?
            let error: String?
        }
        struct Folder: Decodable, Equatable, Sendable {
            let id: String
            let place: ReviewCard.Repository
            let git: Bool
            let files: [File]
            let more: Int
            let partial: Bool?
            let error: String?
            let committed: Committed?
            private enum Field: CodingKey { case id, git, files, more, partial, error, committed }

            init(from decoder: Decoder) throws {
                let row = try decoder.container(keyedBy: Field.self)
                place = try ReviewCard.Repository(from: decoder)
                id = try row.decode(String.self, forKey: .id)
                git = try row.decode(Bool.self, forKey: .git)
                files = try row.decode([File].self, forKey: .files)
                more = try row.decode(Int.self, forKey: .more)
                partial = try row.decodeIfPresent(Bool.self, forKey: .partial)
                error = try row.decodeIfPresent(String.self, forKey: .error)
                committed = try row.decodeIfPresent(Committed.self, forKey: .committed)
            }
        }
        let folders: [Folder]
        let canBranch: Bool?

        var count: Int {
            folders.reduce(0) { $0 + Set(($1.files + ($1.committed?.files ?? [])).map(\.path)).count + $1.more + ($1.committed?.more ?? 0) }
        }
    }

    nonisolated struct Diff: Decodable, Equatable, Sendable { let binary, cut: Bool; let text: String }

    nonisolated func changes(in chat: Int, review entry: Int? = nil, branch: Bool = false) async throws -> Changes {
        try await get("conversations/\(chat)/" + (entry.map { "review/\($0)/changes?range=\(branch ? "branch" : "request")" } ?? "changes"))
    }

    nonisolated func diff(_ row: WorkspaceChanges.Row, in chat: Int, review entry: Int? = nil, branch: Bool = false) async throws -> Diff {
        var query = "?folder=" + ComputerAPI.segment(row.folder)
        if let inside = row.inside { query += "&inside=" + ComputerAPI.segment(inside) }
        if row.committed { query += "&scope=committed" }
        if entry != nil { query += "&range=\(branch ? "branch" : "request")" }
        return try await get("conversations/\(chat)/" + (entry.map { "review/\($0)/" } ?? "") + "changes/diff" + query + "&path=" + ComputerAPI.segment(row.path))
    }
}

@Observable
final class WorkspaceChanges {
    nonisolated struct Row: Equatable, Hashable, Sendable {
        let folder: String
        let inside: String?
        let committed: Bool
        let path: String
    }
    enum Reading: Equatable { case waiting, failed, ready(WorkspaceClient.Diff) }

    let chat: Int
    let review: WorkspaceCoding.Review?
    private(set) var view: WorkspaceClient.Changes?
    private(set) var failed = false
    private(set) var branchable = false
    private(set) var branch = false
    private(set) var open: (row: Row, file: WorkspaceClient.Changes.File, reading: Reading)?
    @ObservationIgnored private var loading = false
    @ObservationIgnored private var again = false

    init(chat: Int, review: WorkspaceCoding.Review?) {
        self.chat = chat
        self.review = review
    }

    func file(_ row: Row) -> WorkspaceClient.Changes.File? {
        let folder = view?.folders.first { $0.id == row.folder && $0.place.inside == row.inside }
        return (row.committed ? folder?.committed?.files : folder?.files)?.first { $0.path == row.path }
    }

    func notePath(_ row: Row) -> String {
        let shares = Set(view?.folders.map(\.id) ?? []), share = shares.count > 1 ? view?.folders.first { $0.id == row.folder }?.place.folder : nil
        return [share, row.inside, row.path].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "/")
    }

    func load(in session: WorkspaceSession) async {
        guard let client = session.client else { return }
        if loading { again = true; return }
        loading = true
        repeat {
            again = false
            let asked = branch
            do {
                let next = try await client.changes(in: chat, review: review?.entry, branch: asked)
                if asked != branch { again = true; continue }
                view = next
                failed = false
                if next.canBranch == true { branchable = true }
                if let shown = open {
                    guard let file = file(shown.row) else { open = nil; continue }
                    let read = try? await client.diff(shown.row, in: chat, review: review?.entry, branch: asked)
                    if let read, open?.row == shown.row { open = (shown.row, file, .ready(read)) }
                }
            } catch {
                if Task.isCancelled { break }
                session.accessFailed(error, from: client)
                failed = true
            }
        } while again
        loading = false
    }

    func enter(_ row: Row, _ file: WorkspaceClient.Changes.File, in session: WorkspaceSession) {
        open = (row, file, .waiting)
        guard let client = session.client else { return }
        let asked = branch
        Task {
            let read = try? await client.diff(row, in: chat, review: review?.entry, branch: asked)
            guard open?.row == row, asked == branch else { return }
            open?.reading = read.map(Reading.ready) ?? .failed
        }
    }

    func leave() { open = nil }

    func choose(branch next: Bool, in session: WorkspaceSession) {
        guard next != branch else { return }
        branch = next
        open = nil
        Task { await load(in: session) }
    }
}

struct WorkspaceChangesSheet: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    @State private var changes: WorkspaceChanges
    @State private var writing: String?

    init(chat: Int, review: WorkspaceCoding.Review?, session: WorkspaceSession) {
        self.session = session
        _changes = State(initialValue: WorkspaceChanges(chat: chat, review: review))
    }

    private var comments: Bool { changes.review?.comments == true }
    private var notes: [WorkspaceClient.ReviewNote] { changes.review.map { session.coding.notes.of($0.entry, in: session) } ?? [] }

    var body: some View {
        ZStack {
            WorkspaceSidePanel(title: ui(LocalizedStringResource("changes.title", defaultValue: "Changes")), close: ui("Close changes"), session: session) { list }
                .opacity(changes.open == nil ? 1 : 0).allowsHitTesting(changes.open == nil)
                .accessibilityElement(children: changes.open == nil ? .contain : .ignore).accessibilityHidden(changes.open != nil)
            if let open = changes.open { reader(open.row, open.file, open.reading).id(open.row) }
        }
        .task { await changes.load(in: session) }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                if changes.review == nil, session.coding.commands?.running == true { await changes.load(in: session) }
            }
        }
        .onChange(of: session.coding.states) { _, _ in if changes.review == nil { Task { await changes.load(in: session) } } }
    }

    @ViewBuilder private var list: some View {
        let folders = changes.view?.folders ?? []
        VStack(alignment: .leading, spacing: 18) {
            if changes.review != nil, changes.branchable { range }
            if comments, folders.contains(where: \.git) {
                words(ui("Open a file to read it and leave a comment. Comments are sent with Request changes.")).accessibilityIdentifier("workspace.changes-hint")
            }
            if changes.failed, changes.view == nil { retry("workspace.changes-retry") }
            ForEach(Array(folders.enumerated()), id: \.offset) { _, folder in WorkspaceChangedFolder(folder: folder, retry: { retry($0) }, words: { words($0) }, row: { row(folder, $0, committed: $1) }) }
            if changes.view != nil, folders.isEmpty { words(ui("No uncommitted changes")).accessibilityIdentifier("workspace.changes-empty") }
        }
    }

    private var range: some View {
        HStack(spacing: 4) {
            ForEach([false, true], id: \.self) { branch in
                let chosen = changes.branch == branch
                Button { changes.choose(branch: branch, in: session) } label: {
                    Text(branch ? ui("The whole branch") : ui("This request")).pageText(14, 20, .medium).foregroundStyle(chosen ? Theme.Coding.text : Theme.Coding.secondary)
                        .frame(maxWidth: .infinity, minHeight: 32)
                        .background { if chosen { Capsule().fill(Theme.surface).shadow(color: .black.opacity(0.12), radius: 1.5, y: 1) } }.contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("workspace.changes-range.\(branch ? "branch" : "request")")
            }
        }
        .padding(3).background(Theme.Coding.raised, in: Capsule())
        .accessibilityElement(children: .contain).accessibilityLabel(ui(LocalizedStringResource("changes.range", defaultValue: "Show")))
    }

    private func words(_ text: String) -> some View {
        Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.Coding.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private func retry(_ id: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            words(ui("Couldn’t read the changes"))
            again(id) { Task { await changes.load(in: session) } }
        }
        .padding(.top, 8)
    }

    private func again(_ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(ui("Try again")).foregroundStyle(Theme.Coding.text) }.buttonStyle(PageButtonStyle(height: 32, back: Theme.Coding.raised)).accessibilityIdentifier(id)
    }

    private func row(_ folder: WorkspaceClient.Changes.Folder, _ file: WorkspaceClient.Changes.File, committed: Bool) -> some View {
        let row = WorkspaceChanges.Row(folder: folder.id, inside: folder.place.inside, committed: committed, path: file.path), path = changes.notePath(row)
        return WorkspaceChangedFile(file: file, noted: comments && notes.contains { $0.path == path }, id: "workspace.change.\(committed ? "committed" : "uncommitted").\(file.path)") {
            writing = nil
            changes.enter(row, file, in: session)
        }
    }

    private func reader(_ row: WorkspaceChanges.Row, _ file: WorkspaceClient.Changes.File, _ reading: WorkspaceChanges.Reading) -> some View {
        let diff: WorkspaceClient.Diff? = if case .ready(let read) = reading { read } else { nil }
        let binary = diff?.binary ?? (file.binary == true), shown = binary || diff?.text.isEmpty != false ? nil : diff
        let note = reading == .failed ? ui("Couldn’t read this file") : binary ? ui("Binary file, no preview") : diff?.cut == true ? ui("Only the first 1,000 lines are shown") : diff != nil && shown == nil ? ui("Nothing to preview") : nil
        return WorkspaceSidePanel(title: file.path.split(separator: "/").last.map { String($0) + (file.path.hasSuffix("/") ? "/" : "") } ?? file.path, back: { writing = nil; changes.leave() }, copied: shown?.text,
                                  help: file.path, close: ui("Close changes"), session: session) {
            if comments { comment(on: changes.notePath(row)).padding(.bottom, 10) }
            if let shown { WorkspaceDiffView(text: shown.text, path: changes.review == nil ? nil : file.path) }
            if let note { words(note).accessibilityIdentifier("workspace.change-note") }
            if reading == .failed { again("workspace.change-retry") { changes.enter(row, file, in: session) }.padding(.top, 8) }
        }
    }

    @ViewBuilder private func comment(on path: String) -> some View {
        let kept = notes.first { $0.path == path }?.text
        VStack(alignment: .leading, spacing: 6) {
            if let writing {
                WorkspaceWritingBox(placeholder: ui("Your comment on this file"), text: Binding(get: { writing }, set: { self.writing = $0 }), rows: 4, least: 88, limit: 2_000, id: "workspace.file-comment-text")
                words(ui("Kept on this device until you send it with Request changes."))
                HStack(spacing: 16) {
                    Button(ui("Save")) { keep(writing, on: path) }.buttonStyle(PageButtonStyle(kind: .primary, height: 32, accent: session.palette)).accessibilityIdentifier("workspace.file-comment-save")
                    Button { self.writing = nil } label: { Text(ui("Cancel")).foregroundStyle(Theme.Coding.text) }
                        .buttonStyle(PageButtonStyle(height: 32, back: .clear)).accessibilityIdentifier("workspace.file-comment-cancel")
                }
            } else if let kept {
                words(kept).textSelection(.enabled).padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.Coding.raised, in: .rect(cornerRadius: 12, style: .circular)).accessibilityIdentifier("workspace.file-comment")
                HStack(spacing: 16) {
                    WorkspaceQuietLink(title: ui("Edit comment"), id: "workspace.file-comment-edit", tint: Theme.Coding.secondary) { writing = kept }
                    WorkspaceQuietLink(title: ui(LocalizedStringResource("review.remove", defaultValue: "Remove")), id: "workspace.file-comment-remove", tint: Theme.Coding.secondary) { keep("", on: path) }
                }
            } else {
                WorkspaceQuietLink(title: ui("Add a comment"), id: "workspace.file-comment-add", tint: Theme.Coding.secondary) { writing = "" }
            }
        }
    }

    private func keep(_ text: String, on path: String) {
        guard let review = changes.review else { return }
        session.coding.notes.set(text, on: path, of: review.entry, in: session)
        writing = nil
    }
}

private struct WorkspaceChangedFolder<Retry: View, Words: View, Row: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let folder: WorkspaceClient.Changes.Folder
    @ViewBuilder let retry: (String) -> Retry
    @ViewBuilder let words: (String) -> Words
    @ViewBuilder let row: (WorkspaceClient.Changes.File, Bool) -> Row

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if folder.place.inside == nil, folder.place.branch == nil, folder.committed == nil {
                Text(ui("Uncommitted changes in \(folder.place.folder)")).pageText(13, 18).foregroundStyle(Theme.Coding.secondary).fixedSize(horizontal: false, vertical: true).padding(.bottom, 6)
            } else {
                Text(verbatim: [folder.place.folder, folder.place.inside].compactMap { $0 }.joined(separator: "/")).pageText(15, 20, .semibold).foregroundStyle(Theme.Coding.secondary)
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.changes-place")
                if let branch = folder.place.branch {
                    Text(verbatim: name(branch)).pageText(13, 18).foregroundStyle(Theme.Coding.secondary).fixedSize(horizontal: false, vertical: true).padding(.top, 2).padding(.bottom, 6)
                        .accessibilityIdentifier("workspace.changes-branch")
                }
                if let committed = folder.committed { group(committed) }
                if folder.git { title(ui("Not committed")) }
            }
            if folder.error != nil { retry("workspace.changes-retry.\(folder.id)") }
            else if !folder.git { words(ui("This folder isn’t a git repository")) }
            else if folder.files.isEmpty { words(ui("No uncommitted changes")) }
            else {
                ForEach(folder.files, id: \.path) { row($0, false) }
                more(folder.more, partial: folder.partial == true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func name(_ branch: WorkspaceClient.ReviewCard.Branch) -> String {
        switch branch {
        case .named(let name): ui(LocalizedStringResource("changes.branch", defaultValue: "On \(name)"))
        case .detached: ui("Not on a branch")
        }
    }

    private func title(_ text: String) -> some View {
        Text(verbatim: text).pageText(12, 16, .semibold).foregroundStyle(Theme.Coding.secondary).padding(.top, 14).padding(.bottom, 4).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func group(_ committed: WorkspaceClient.Changes.Committed) -> some View {
        let total = committed.commits.count + committed.moreCommits
        title(total == 0 ? ui("Committed") : total == 1 ? ui("Committed · 1 commit") : ui("Committed · \(String(total)) commits"))
        if committed.error != nil { retry("workspace.changes-committed-retry.\(folder.id)") }
        ForEach(Array(committed.commits.enumerated()), id: \.offset) { _, commit in
            HStack(alignment: .top, spacing: 10) {
                Text(verbatim: commit.subject).pageText(14, 20).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: commit.hash).codeText(12, 16).foregroundStyle(Theme.Coding.secondary).fixedSize().padding(.top, 2.8)
            }
            .padding(6).padding(.bottom, 1).overlay(alignment: .bottom) { Theme.Coding.line.frame(height: 1) }
            .accessibilityElement(children: .combine)
        }
        if committed.moreCommits > 0 { words(committed.moreCommits == 1 ? ui("and 1 more commit") : ui("and \(String(committed.moreCommits)) more commits")) }
        ForEach(committed.files, id: \.path) { row($0, true) }
        more(committed.more, partial: committed.partial == true)
    }

    @ViewBuilder private func more(_ count: Int, partial: Bool) -> some View {
        if partial { words(ui("and more files")) }
        else if count > 0 { words(count == 1 ? ui("and 1 more file") : ui("and \(String(count)) more files")) }
    }
}

private struct WorkspaceChangedFile: View {
    @Environment(\.workspaceStrings) private var ui
    let file: WorkspaceClient.Changes.File
    let noted: Bool
    let id: String
    let open: () -> Void
    @State private var hovered = false

    private var look: (word: String, text: Color, tint: Color) {
        switch file.status {
        case .modified: (ui(LocalizedStringResource("change.modified", defaultValue: "Modified")), Theme.Coding.secondary, Theme.Coding.raised)
        case .added: (ui(LocalizedStringResource("change.added", defaultValue: "Added")), Theme.allowed, Theme.Coding.addedTint)
        case .deleted: (ui(LocalizedStringResource("change.deleted", defaultValue: "Deleted")), Theme.Coding.failed, Theme.Coding.failedTint)
        case .renamed: (ui(LocalizedStringResource("change.renamed", defaultValue: "Renamed")), Theme.Coding.moved, Theme.Coding.movedTint)
        case .untracked: (ui(LocalizedStringResource("change.new", defaultValue: "New")), Theme.allowed, Theme.Coding.addedTint)
        case .conflict: (ui(LocalizedStringResource("change.conflict", defaultValue: "Conflict")), Theme.Coding.waiting, Theme.Coding.waitingTint)
        }
    }

    private var label: String {
        let plain = file.counted ? ui("\(file.path), \(look.word), \(String(file.added ?? 0)) added, \(String(file.deleted ?? 0)) removed") : ui(LocalizedStringResource("change.name", defaultValue: "\(file.path), \(look.word)"))
        return noted ? "\(plain) · \(ui(LocalizedStringResource("review.comment-mark", defaultValue: "Comment")))" : plain
    }

    var body: some View {
        let bare = file.path.hasSuffix("/") ? file.path.dropLast() : file.path[...], cut = bare.lastIndex(of: "/").map { file.path.index(after: $0) } ?? file.path.startIndex
        Button(action: open) {
            HStack(spacing: 10) {
                Text(verbatim: look.word).pageText(12, 16, .medium).foregroundStyle(look.text).fixedSize().padding(.horizontal, 8).padding(.vertical, 2).frame(minWidth: 64).background(look.tint, in: Capsule())
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 0) {
                        Text(verbatim: String(file.path[..<cut])).pageText(14, 20).foregroundStyle(Theme.Coding.secondary)
                        Text(verbatim: String(file.path[cut...])).pageText(14, 20, .medium).layoutPriority(1)
                    }
                    if let from = file.from { Text(ui("was \(from)")).pageText(12, 16).foregroundStyle(Theme.Coding.secondary) }
                }
                .lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
                if noted {
                    Text(ui(LocalizedStringResource("review.comment-mark", defaultValue: "Comment"))).pageText(11, 16, .medium).foregroundStyle(Theme.Coding.waiting).fixedSize()
                        .padding(.horizontal, 7).padding(.vertical, 1).background(Theme.Coding.waitingTint, in: Capsule())
                }
                if file.counted {
                    (Text(verbatim: "+\(file.added ?? 0)").foregroundColor(Theme.allowed) + Text(verbatim: " ") + Text(verbatim: "−\(file.deleted ?? 0)").foregroundColor(Theme.Coding.failed))
                        .pageText(13, 18).monospacedDigit().fixedSize()
                }
            }
            .padding(.horizontal, 6).padding(.vertical, 8).frame(minHeight: 47).padding(.bottom, 1)
            .background(hovered ? Theme.Coding.raised : .clear)
            .overlay(alignment: .bottom) { Theme.Coding.line.frame(height: 1) }.contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.accessibilityLabel(label).accessibilityIdentifier(id)
    }
}

private struct WorkspaceDiffView: View {
    private struct Line { enum Kind { case meta, hunk, added, deleted, same }; let text: String; let kind: Kind; let header: Bool }
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.panelHeight) private var panel
    @Environment(\.displayScale) private var pixels
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    private let lines: [Line]
    private let path: String?
    private let places: Int
    @State private var room: CGFloat = 0
    @State private var tall: CGFloat = 0

    init(text: String, path: String?) {
        var inside = false, lines: [Line] = [], rows = text.components(separatedBy: "\n")
        if rows.last == "" { rows.removeLast() }
        for row in rows {
            let hunk = row.hasPrefix("@@")
            if hunk { inside = true }
            let kind: Line.Kind = hunk ? .hunk : !inside || row.hasPrefix("\\") ? .meta : row.hasPrefix("+") ? .added : row.hasPrefix("-") ? .deleted : .same
            lines.append(Line(text: Self.spaced(row), kind: kind, header: !inside))
        }
        places = lines.count { $0.kind == .hunk }
        self.path = path
        self.lines = path == nil ? lines : lines.filter { !$0.header }
    }

    private static func spaced(_ row: String) -> String {
        guard row.contains("\t") else { return row }
        return row.reduce(into: "") { text, next in text += next == "\t" ? String(repeating: " ", count: 4 - text.count % 4) : String(next) }
    }

    private var words: AttributedString {
        lines.enumerated().reduce(into: AttributedString()) { whole, next in
            var row = AttributedString(next.element.text + (next.offset + 1 < lines.count ? "\n" : ""))
            if [.meta, .hunk].contains(next.element.kind) { row.foregroundColor = Theme.Coding.secondary }
            whole += row
        }
    }

    var body: some View {
        ScrollView([.horizontal, .vertical]) {
            VStack(alignment: .leading, spacing: 0) {
                if let path, places > 0 {
                    Text(places == 1 ? ui("\(path) · 1 change") : ui("\(path) · \(String(places)) changes")).codeText(13, 18.85).foregroundStyle(Theme.Coding.secondary).fixedSize()
                        .padding(.horizontal, 12).padding(.bottom, 7).frame(minWidth: room, alignment: .leading).overlay(alignment: .bottom) { Theme.Coding.line.frame(height: 1) }
                        .padding(.bottom, 6).accessibilityIdentifier("workspace.change-summary")
                }
                Text(words).codeText().textSelection(.enabled).fixedSize().padding(.horizontal, 12).frame(minWidth: room, alignment: .leading)
                    .background(alignment: .topLeading) {
                        Canvas { canvas, size in
                            let edges = (0...lines.count).map { (CGFloat($0) * 18.125 * scale * pixels).rounded() / pixels }
                            for (index, line) in lines.enumerated() {
                                guard let tint = tint(line.kind) else { continue }
                                canvas.fill(Path(CGRect(x: 0, y: edges[index], width: size.width, height: edges[index + 1] - edges[index])), with: .color(tint))
                            }
                        }
                        .accessibilityHidden(true)
                    }
                    .accessibilityIdentifier("workspace.change-diff")
            }
            .padding(.vertical, 8)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall = $0 }
        }
        .frame(height: min(max(tall, 1), max(120, panel * 0.9 - 150))).background(Theme.Coding.diff).clipShape(.rect(cornerRadius: 12, style: .circular))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
    }

    private func tint(_ kind: Line.Kind) -> Color? {
        switch kind {
        case .added: Theme.Coding.addedTint
        case .deleted: Theme.Coding.failedTint
        case .hunk: Theme.Coding.movedTint
        case .meta, .same: nil
        }
    }
}
