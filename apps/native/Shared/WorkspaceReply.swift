import SwiftUI

/// Where the files that a text names are, and what a press on one of them, on a Space or on a card does.
struct NamedFiles {
    let session: WorkspaceSession
    var client: WorkspaceClient? { session.client }
    /// What a bare name belongs to: `conversations/7`, or the folder of the document that names it.
    let folder: String
    var open: (String) -> Void = { _ in }
    var visit: (String) -> Void = { _ in }

    private static let roots: Set<String> = ["app", "MEMORY.md", "skills", "repositories", "mounts", "files", "artifacts", "conversations", "history", "chats", "tmp"]

    func path(_ named: String) -> String? {
        let whole = named.hasPrefix("/") || Self.roots.contains(named.split(separator: "/", omittingEmptySubsequences: false).first.map(String.init) ?? "") || folder.isEmpty
        var parts: [Substring] = []
        for part in (whole ? named : folder + "/" + named).split(separator: "/") where part != "." {
            if part == ".." { if parts.isEmpty { return nil }; parts.removeLast() } else { parts.append(part) }
        }
        let path = parts.joined(separator: "/")
        return WorkspaceClient.Document.validPath(path) ? path : nil
    }
}

extension EnvironmentValues { @Entry var namedFiles: NamedFiles? }

/// As wide as its words want, up to the given width; words that wrap take all of it, as in a browser.
struct FittedWidth: Layout {
    let limit: CGFloat

    private func width(_ proposal: ProposedViewSize, _ view: LayoutSubview) -> CGFloat {
        min(min(limit, proposal.width ?? limit), view.sizeThatFits(.unspecified).width.rounded(.up))
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let width = width(proposal, view)
        return CGSize(width: width, height: view.sizeThatFits(ProposedViewSize(width: width, height: nil)).height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}

extension Theme {
    static let replyBubble = Color(light: 0xE9EAEB, dark: 0x1F1F20)
    static let replyRow = Color(light: 0xFFFFFF, dark: 0x333436)
    static let replyRowHover = Color(light: 0xF4F4F5, dark: 0x3C3D40)
    static let replySecondary = Color(light: 0x5C5C5C, dark: 0xB4B6B9)
    static let replyMap = Color(light: 0x0062C4, dark: 0x6CB6FF)
    static let codeBack = Color(light: 0xF8F8F8, dark: 0x1C1C1E)
    static let codeRule = Color(light: 0xE6E6E6, dark: 0x1C1C1E)
}

/// A reply as the page draws it: its words in one bubble; with a widget among them, the widget and the words around it in bubbles of their own.
struct WorkspaceReply: View {
    @Environment(\.workspaceStrings) private var ui
    let text: String
    let block: WorkspaceClient.Block
    let chat: WorkspaceClient.Chat?
    let session: WorkspaceSession
    let item: WorkspacePressedMessage?
    var highlight: String?
    var marked = false
    @Binding var pressed: WorkspacePressedMessage?
    @Binding var selecting: WorkspacePressedMessage?

    private struct Bubble: Identifiable { let id: Int; let parts: [(index: Int, part: WorkspaceAnswer.Part)] }
    private static let width: CGFloat = 602

    private func bubbles(_ parts: [WorkspaceAnswer.Part]) -> [Bubble] {
        var out: [[(index: Int, part: WorkspaceAnswer.Part)]] = []
        for (index, part) in parts.enumerated() {
            if part.words, out.last?.first?.part.words == true { out[out.count - 1].append((index, part)) } else { out.append([(index, part)]) }
        }
        return out.map { Bubble(id: $0[0].index, parts: $0) }
    }

    var body: some View {
        let answer = WorkspaceAnswer(text), all = bubbles(answer?.parts ?? [.prose(text)])
        let linked = item != nil && WorkspaceText.containsLink(text)
        VStack(alignment: .leading, spacing: 16) {
            ForEach(all) { bubble in
                if bubble.parts[0].part.words { words(bubble, answer: answer, apart: all.count > 1, linked: linked) }
                else { widget(bubble.parts[0].part, key: "\(block.id).\(bubble.id)") }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func words(_ bubble: Bubble, answer: WorkspaceAnswer?, apart: Bool, linked: Bool) -> some View {
        let texts = bubble.parts.compactMap { if case .prose(let text) = $0.part { MarkdownCache.shared.read(text).blocks.count } else { nil } }
        // Between widgets, more than one paragraph takes the whole width.
        let whole = apart && (texts.reduce(0, +) > 1 || bubble.parts.count > 1)
        return FittedWidth(limit: Self.width) {
            VStack(alignment: .leading, spacing: apart ? 8 : 12) {
                ForEach(bubble.parts, id: \.index) { index, part in
                    switch part {
                    case .prose(let text):
                        WorkspaceText(text: text, markdown: true, highlight: highlight, markProse: linked, apart: apart)
                            .foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            .modifier(WorkspaceProsePress(session: session, item: linked ? item.map { answer?.proseAction(at: index, for: $0) ?? $0.linked } : nil, pressed: $pressed, selecting: $selecting))
                    case .choices(let options): choices(options, key: "\(block.id).\(index)")
                    default: EmptyView()
                    }
                }
            }
            .frame(maxWidth: whole ? .infinity : nil, alignment: .leading).frame(idealWidth: whole ? Self.width - 30 : nil)
            .padding(.vertical, 11).padding(.horizontal, 15).frame(minHeight: 46)
        }
        .background(Theme.replyBubble, in: RoundedRectangle(cornerRadius: 22))
        .searchOutline(marked, radius: 27)
    }

    @ViewBuilder private func widget(_ part: WorkspaceAnswer.Part, key: String) -> some View {
        switch part {
        case .code(let code, let language):
            WorkspaceCode(code: code, language: language, id: key)
                .padding(8).overlay { RoundedRectangle(cornerRadius: 22).strokeBorder(Theme.codeRule).allowsHitTesting(false) }
                .frame(maxWidth: Self.width).background(Theme.replyBubble, in: RoundedRectangle(cornerRadius: 22)).clipShape(RoundedRectangle(cornerRadius: 22))
        case .cards(let cards):
            VStack(alignment: .leading, spacing: 0) {
                heading(cards.heading)
                VStack(spacing: 6) {
                    ForEach(Array(cards.items.enumerated()), id: \.offset) { index, item in WorkspaceReplyCard(item: item, all: cards.items, id: "\(key).\(index)", session: session) }
                }
            }
            .modifier(WidgetBubble(width: 370))
        case .table(let table):
            VStack(alignment: .leading, spacing: 0) { heading(table.heading); comparison(table, key: key) }.modifier(WidgetBubble(width: Self.width))
        case .timeline(let timeline):
            VStack(alignment: .leading, spacing: 0) { heading(timeline.heading); events(timeline, key: key) }.modifier(WidgetBubble(width: Self.width))
        default: EmptyView()
        }
    }

    private struct WidgetBubble: ViewModifier {
        let width: CGFloat
        func body(content: Content) -> some View {
            content.frame(maxWidth: .infinity, alignment: .leading).padding(8).frame(maxWidth: width).background(Theme.replyBubble, in: RoundedRectangle(cornerRadius: 22))
                .modifier(WorkspaceLinkReview())
        }
    }

    @ViewBuilder private func heading(_ text: String?) -> some View {
        if let text { Text(verbatim: text).pageText(14, 20, .semibold).foregroundStyle(Theme.text).padding(EdgeInsets(top: 4, leading: 8, bottom: 4, trailing: 8)).accessibilityAddTraits(.isHeader) }
    }

    private func comparison(_ table: WorkspaceAnswer.Table, key: String) -> some View {
        ScrollView(.horizontal) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(table.columns.enumerated()), id: \.offset) { _, name in
                        Text(verbatim: name).pageText(12.5, 19, .semibold).foregroundStyle(Theme.replySecondary).fixedSize().padding(.horizontal, 12).padding(.vertical, 8).accessibilityAddTraits(.isHeader)
                    }
                }
                ForEach(Array(table.rows.enumerated()), id: \.offset) { index, row in
                    Theme.cardRule.frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        ForEach(Array((row.cells ?? []).enumerated()), id: \.offset) { field, value in
                            if field == 0 {
                                VStack(alignment: .leading, spacing: 0) {
                                    Link(destination: row.source) { Text(verbatim: value).pageText(14, 19, .semibold).foregroundStyle(Theme.text).multilineTextAlignment(.leading) }
                                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.table-source.\(key).\(index)")
                                    Text(verbatim: row.place(ui)).pageText(12.5, 17).foregroundStyle(Theme.replySecondary)
                                }
                                .frame(maxWidth: 260, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 8)
                            } else {
                                Text(verbatim: value).pageText(14, 19).monospacedDigit().textSelection(.enabled).fixedSize().padding(.horizontal, 12).padding(.vertical, 8)
                                    .accessibilityLabel(Text(verbatim: table.columns[field] + ": " + value))
                            }
                        }
                    }
                }
            }
        }
        .foregroundStyle(Theme.text).background(Color(light: 0xFFFFFF, dark: 0x2B2C2E), in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
        .accessibilityIdentifier("workspace.table.\(key)")
    }

    private func events(_ timeline: WorkspaceAnswer.Timeline, key: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(Array(timeline.items.enumerated()), id: \.offset) { index, item in
                VStack(alignment: .leading, spacing: 2) {
                    if let date = item.date { Text(verbatim: date).pageText(13, 18, .semibold).foregroundStyle(Theme.text) }
                    if let title = item.title {
                        Link(destination: item.source) { Text(verbatim: title).pageText(14, 19).foregroundStyle(Theme.text).multilineTextAlignment(.leading) }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.event.\(key).\(index)")
                    }
                    if let note = item.note { Text(verbatim: note).pageText(12.5, 17).foregroundStyle(Theme.text.opacity(0.85)) }
                    Text(verbatim: item.place(ui)).pageText(12.5, 17).foregroundStyle(Theme.replySecondary)
                }
                .fixedSize(horizontal: false, vertical: true).padding(.leading, 26)
                .overlay(alignment: .topLeading) { Circle().fill(session.palette.fill).frame(width: 10, height: 10).offset(x: 1, y: 5).accessibilityHidden(true) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(alignment: .leading) { Theme.cardRule.frame(width: 2).padding(.vertical, 6).padding(.leading, 5).accessibilityHidden(true) }
        .padding(8).background(Color(light: 0xFFFFFF, dark: 0x2B2C2E), in: RoundedRectangle(cornerRadius: 14))
    }

    private func choices(_ options: [String], key: String) -> some View {
        let answered: String? = if case .answered(let words)? = chat?.replyState(for: block), options.contains(words) { words } else { nil }
        return VStack(spacing: 8) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, words in
                WorkspaceChoice(words: words, chosen: answered == words, locked: answered != nil || chat == nil) { Task { await session.say(words, after: block) } }
                    .accessibilityHint(answered == nil ? ui("Send these words as a message") : "")
                    .accessibilityIdentifier("workspace.suggestion.\(key).\(index)")
            }
        }
        .padding(.bottom, 4)
    }
}

/// One of the answers a reply offers.
private struct WorkspaceChoice: View {
    let words: String
    let chosen, locked: Bool
    let press: () -> Void
    @State private var hovered = false

    var body: some View {
        Button { if !locked { press() } } label: {
            HStack(spacing: 8) {
                Text(verbatim: words).pageText(15, 24, .medium).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                if chosen { GlyphIcon("check", size: 20).accessibilityHidden(true) }
            }
            .foregroundStyle(Theme.text).padding(.horizontal, 13).padding(.vertical, 9).frame(minHeight: 42)
            .background(hovered && !locked ? Theme.replyRowHover : Theme.replyRow, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(chosen ? Theme.text : Color.primary.opacity(0.08), lineWidth: chosen ? 2 : 1).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).allowsHitTesting(!locked).opacity(locked && !chosen ? 0.4 : 1).onHover { hovered = $0 }
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

/// A place or a product among others. A press shows it beside the chat, with what can be done with it.
private struct WorkspaceReplyCard: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceAnswer.Entry
    let all: [WorkspaceAnswer.Entry]
    let id: String
    let session: WorkspaceSession
    @State private var hovered = false

    var body: some View {
        Button { session.shownCard = .init(card: item, all: all) } label: {
            HStack(spacing: 12) {
                if let image = item.image { WorkspaceCardPicture(url: image, client: session.client).frame(width: 104, height: 104).clipShape(RoundedRectangle(cornerRadius: 12)) }
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: item.title ?? "").pageText(14, 20, .semibold).lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
                        if let rating = item.starred { Text(verbatim: rating).pageText(12.5, 17).foregroundStyle(Theme.replySecondary).fixedSize().accessibilityLabel(ui("Rating: \(rating)")) }
                    }
                    if let value = item.subtitle { line(value, Theme.replySecondary) }
                    if let hours = item.hours { line(hours, Theme.replySecondary) }
                    if let address = item.address {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            line(address, Theme.replySecondary)
                            if let map = item.map { Link(destination: map) { Text(ui("Map")).pageText(13, 18, .semibold).foregroundStyle(Theme.replyMap) }.accessibilityIdentifier("workspace.map.\(id)") }
                        }
                    }
                    if let note = item.note { line(note, Theme.text.opacity(0.85)) }
                    line(item.place(ui), Theme.replySecondary)
                    if item.price != nil || item.previous != nil || item.badge != nil {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            if let price = item.price { Text(verbatim: price).pageText(13, 18, .semibold) }
                            if let previous = item.previous { Text(verbatim: previous).strikethrough().pageText(13, 18).foregroundStyle(Theme.replySecondary) }
                            if let badge = item.badge { WorkspaceCardBadge(text: badge) }
                        }
                    }
                }
            }
            .foregroundStyle(Theme.text).padding(.horizontal, 13).padding(.vertical, 11).frame(maxWidth: .infinity, alignment: .leading)
            .background(hovered ? Theme.replyRowHover : Theme.replyRow, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(0.08)).allowsHitTesting(false) }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.accessibilityIdentifier("workspace.card.\(id)")
    }

    private func line(_ text: String, _ color: Color) -> some View {
        Text(verbatim: text).pageText(13, 18).foregroundStyle(color).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    }
}

struct WorkspaceCardBadge: View {
    let text: String
    var body: some View {
        Text(verbatim: text).pageText(12, 18, .semibold).foregroundStyle(Color(light: 0x18692F, dark: 0x5FD17F)).padding(.horizontal, 8)
            .background(Color(red: 52 / 255, green: 168 / 255, blue: 83 / 255).opacity(0.16), in: Capsule())
    }
}

/// A photo from a site, fetched by the Host. Without one there is no empty tile.
struct WorkspaceCardPicture: View {
    let url: URL
    let client: WorkspaceClient?
    var fills = true
    @State private var picture: CGImage?

    var body: some View {
        Group {
            if let picture { Image(decorative: picture, scale: 1).resizable().aspectRatio(contentMode: fills ? .fill : .fit) } else { Color(light: 0xDCDDDF, dark: 0x28292B) }
        }
        .task(id: url) { if let client { picture = await WorkspacePictures.shared.picture("card:" + url.absoluteString, client) { try await client.cardPicture(url) } } }
        .accessibilityHidden(true)
    }
}

/// Pictures a chat has shown stay for a while, so that rows scrolled back don't flicker.
final class WorkspacePictures {
    static let shared = WorkspacePictures()
    private final class Kept { let image: CGImage; init(_ image: CGImage) { self.image = image } }
    private let kept = NSCache<NSString, Kept>()
    private init() { kept.totalCostLimit = 96 * 1024 * 1024 }
    func kept(_ name: String, _ client: WorkspaceClient) -> CGImage? { kept.object(forKey: key(name, client))?.image }
    private func key(_ name: String, _ client: WorkspaceClient) -> NSString { "\(client.connection)|\(client.epoch)|\(name)" as NSString }
    func picture(_ name: String, _ client: WorkspaceClient, _ read: () async throws -> CGImage) async -> CGImage? {
        if let image = kept(name, client) { return image }
        guard let image = try? await read(), !Task.isCancelled else { return nil }
        kept.setObject(Kept(image), forKey: key(name, client), cost: image.bytesPerRow * image.height)
        return image
    }
}

/// A file shown where a reply names it: a picture as it is, anything else as a card that opens it.
struct WorkspaceShownFile: View {
    @Environment(\.namedFiles) private var files
    let path, title: String
    @State private var picture: CGImage?
    @State private var missing = false

    var body: some View {
        if let files, let place = files.path(path) {
            if WorkspaceClient.supportsPicture(place) {
                Button { files.open(place) } label: {
                    ZStack {
                        Theme.surface
                        if let picture = picture ?? files.client.flatMap({ WorkspacePictures.shared.kept(place, $0) }) { Image(decorative: picture, scale: 1).resizable().scaledToFit() }
                        else if missing { Text(verbatim: title).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).padding(16) }
                    }
                    .aspectRatio(4 / 3, contentMode: .fit).frame(maxWidth: 360).clipShape(RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.cardRule).allowsHitTesting(false) }.contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(title).accessibilityIdentifier("workspace.shown-picture")
                .task(id: place) {
                    guard let client = files.client else { return }
                    picture = await WorkspacePictures.shared.picture(place, client) { try await client.picture(place) }
                    missing = picture == nil && !Task.isCancelled
                }
            } else if let client = files.client, files.session.uses(client), AppModel.nativeRichContent,
                      WorkspaceFile.kind(place) == .page || AppModel.nativeFilePlayback && [.audio, .video].contains(WorkspaceFile.kind(place)) {
                ReplyPreview(path: place, title: title, files: files, client: client)
                    .id(place).padding(.vertical, 6)
            } else { WorkspaceFileCard(path: path, name: title).padding(.vertical, 4) }
        } else { Text(verbatim: title) }
    }
}

private struct ReplyPreview: View {
    let path, title: String
    let files: NamedFiles
    let client: WorkspaceClient
    @State private var page: WorkspaceFilePage.Page?
    @State private var playback: WorkspaceFilePlayback?
    @State private var failed = false

    var body: some View {
        if failed || !files.session.uses(client) {
            WorkspaceFileCard(path: path, name: title)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                if let page {
                    WorkspaceFilePage(page: page, name: title, client: client, session: files.session, close: { failed = true }) { _ in failed = true }
                        .frame(idealWidth: 572, maxWidth: .infinity, minHeight: 220)
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.reply-page")
                } else if let playback {
                    WorkspaceFilePlayer(playback: playback, name: title, inline: true) { failed = true }
                        .frame(idealWidth: playback.video ? 572 : 420, maxWidth: playback.video ? 572 : 420)
                        .frame(height: playback.video ? 320 : 40)
                } else { ProgressView().controlSize(.small) }
                Button { files.open(path) } label: {
                    Text(verbatim: title).underline().pageText(13, 18).lineLimit(1).foregroundStyle(Theme.link)
                        .frame(minHeight: 28).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.reply-open-file")
            }
            .task {
                do {
                    if WorkspaceFile.kind(path) == .page {
                        guard let entry = try await client.fileEntry(path) else { failed = true; return }
                        let body = try await client.framePage(path, version: entry.stamp)
                        guard !Task.isCancelled, files.session.uses(client) else { return }
                        page = .init(path: path, bytes: body.page, policy: body.policy)
                    } else {
                        playback = WorkspaceFilePlayback(path: path, video: WorkspaceFile.kind(path) == .video, client: client, search: nil)
                    }
                } catch { if !Task.isCancelled { failed = true } }
            }
            .onDisappear { page = nil; playback = nil }
        }
    }
}

/// A file handed over in a paragraph of its own.
struct WorkspaceFileCard: View {
    @Environment(\.namedFiles) private var files
    let path, name: String
    @State private var hovered = false

    private var kind: String { String((path as NSString).pathExtension.lowercased().prefix(5)) }
    private var color: Color {
        switch kind {
        case "xlsx", "xls", "csv", "ods", "tsv": Color(light: 0x107C41, dark: 0x107C41)
        case "docx", "doc", "odt", "rtf": Color(light: 0x185ABD, dark: 0x185ABD)
        case "pptx", "ppt", "odp": Color(light: 0xC43E1C, dark: 0xC43E1C)
        case "pdf": Color(light: 0xB30B00, dark: 0xB30B00)
        case "zip", "ics", "json", "md": Color(light: 0x4A5563, dark: 0x4A5563)
        default: Color(light: 0x5F6368, dark: 0x5F6368)
        }
    }

    var body: some View {
        if let files, let place = files.path(path) {
            Button { files.open(place) } label: {
                HStack(spacing: 12) {
                    Text(verbatim: kind.isEmpty ? "FILE" : kind.uppercased()).font(.system(size: 10, weight: .bold)).foregroundStyle(.white).lineLimit(1)
                        .frame(width: 36, height: 36).background(color, in: RoundedRectangle(cornerRadius: 8)).accessibilityHidden(true)
                    Text(verbatim: name).pageText(14, 20, .medium).multilineTextAlignment(.leading).lineLimit(3)
                }
                .foregroundStyle(Theme.text).padding(EdgeInsets(top: 10, leading: 10, bottom: 10, trailing: 16)).frame(minHeight: 56)
                .background(hovered ? Theme.raised : Theme.surface, in: RoundedRectangle(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.cardRule).allowsHitTesting(false) }.contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.frame(maxWidth: 420, alignment: .leading).accessibilityIdentifier("workspace.file-card")
        } else { Text(verbatim: name) }
    }
}

/// Code with its language and a button that copies it.
struct WorkspaceCode: View {
    @Environment(\.workspaceStrings) private var ui
    let code, language, id: String
    @State private var copied = false

    private var changes: Bool { ["diff", "patch"].contains(language.lowercased()) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(verbatim: changes ? ui("Changes") : language.isEmpty ? ui("Text") : language).pageText(12, 16, .medium).foregroundStyle(Theme.text)
                Spacer(minLength: 0)
                Button {
                    WorkspaceSession.copy(code)
                    copied = true
                } label: {
                    GlyphIcon(copied ? "check" : "copy", size: 16).foregroundStyle(Theme.replySecondary).frame(width: 32, height: 32).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).help(ui("Copy")).accessibilityLabel(ui("Copy")).accessibilityIdentifier("workspace.copy-code.\(id)")
                .task(id: copied) { if copied { try? await Task.sleep(for: .seconds(1.5)); copied = false } }
            }
            .padding(EdgeInsets(top: 8, leading: 20, bottom: 0, trailing: 10))
            ScrollView(.horizontal) {
                Text(changes ? CodeColors.changes(code) : CodeColors.dressed(code, language: language)).font(.system(size: 13.5, design: .monospaced)).modifier(CodeLines()).foregroundStyle(Theme.text).textSelection(.enabled).fixedSize()
                    .padding(EdgeInsets(top: 6, leading: 20, bottom: 18, trailing: 20))
            }
            .frame(maxWidth: .infinity, alignment: .leading).background(Theme.codeBack)
        }
    }

    private struct CodeLines: ViewModifier {
        func body(content: Content) -> some View {
            if #available(macOS 26, iOS 26, *) { content.lineHeight(.exact(points: 24)).offset(y: 3.5) } else { content.lineSpacing(7.5) }
        }
    }
}

/// The page's colours for code (apps/linux/web/code.ts).
enum CodeColors {
    private static let string = Color(light: 0xC41A16, dark: 0xFC6A5D), comment = Color(light: 0x5D6C79, dark: 0x6C7986), keyword = Color(light: 0x9B2393, dark: 0xFC5FA3)
    private static let number = Color(light: 0x1C00CF, dark: 0xD0BF69), key = Color(light: 0x326D74, dark: 0x67B7A4)
    private static let quoted = #"(?<!\\)"(?:[^"\\]|\\.)*""#, apostrophed = #"(?<!\\)'(?:[^'\\]|\\.)*'"#, decimal = #"\b\d+(?:\.\d+)?\b"#
    private static func words(_ list: String) -> String { #"\b(?:"# + list + #")\b"# }
    private static let grammars: [String: [(NSRegularExpression, Color)]] = {
        func rules(_ list: [(String, Color)]) -> [(NSRegularExpression, Color)] { list.compactMap { rule in (try? NSRegularExpression(pattern: rule.0)).map { ($0, rule.1) } } }
        return [
            "json": rules([(quoted + #"(?=\s*:)"#, key), (quoted, string), (#"\b-?\d+(?:\.\d+)?\b"#, number), (words("true|false|null"), keyword)]),
            "python": rules([(#"#[^\n]*"#, comment), (quoted + "|" + apostrophed, string), (words("def|class|import|from|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|with|as|try|except|finally|raise|lambda|yield|pass|break|continue|global|nonlocal"), keyword), (decimal, number)]),
            "bash": rules([(#"#[^\n]*"#, comment), (quoted + #"|(?<!\\)'[^']*'"#, string), (words("if|then|else|elif|fi|for|in|do|done|while|case|esac|function|return|export|local|cd|echo"), keyword), (#"\$\{?[A-Za-z_][A-Za-z0-9_]*\}?"#, number)]),
            "swift": rules([(#"//[^\n]*"#, comment), (quoted, string), (words("let|var|func|struct|class|enum|protocol|extension|if|else|guard|for|in|while|return|import|private|public|internal|static|self|init|nil|true|false|throws|try|catch|async|await"), keyword), (decimal, number)]),
            "javascript": rules([(#"//[^\n]*"#, comment), (#"/\*[\s\S]*?\*/"#, comment), (quoted + "|" + apostrophed + #"|(?<!\\)`(?:[^`\\]|\\.)*`"#, string), (words("const|let|var|function|return|if|else|for|while|switch|case|break|continue|new|class|extends|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|null|undefined|true|false|this"), keyword), (decimal, number)]),
        ]
    }()
    private static let aliases = ["py": "python", "sh": "bash", "shell": "bash", "zsh": "bash", "js": "javascript", "typescript": "javascript", "ts": "javascript", "tsx": "javascript", "jsx": "javascript"]

    static func dressed(_ code: String, language: String) -> AttributedString {
        let name = language.lowercased()
        guard let rules = grammars[aliases[name] ?? name], code.utf16.count <= 100_000 else { return AttributedString(code) }
        let source = code as NSString
        var out = AttributedString(), at = 0, found = rules.map { $0.0.firstMatch(in: code, range: NSRange(location: 0, length: source.length))?.range }
        while true {
            for index in rules.indices where found[index].map({ $0.location < at }) == true {
                found[index] = rules[index].0.firstMatch(in: code, range: NSRange(location: at, length: source.length - at))?.range
            }
            guard let best = found.indices.filter({ found[$0] != nil && found[$0]!.length > 0 }).min(by: { found[$0]!.location < found[$1]!.location }), let range = found[best] else { break }
            out += AttributedString(source.substring(with: NSRange(location: at, length: range.location - at)))
            var piece = AttributedString(source.substring(with: range))
            piece.foregroundColor = rules[best].1
            out += piece
            at = range.location + range.length
        }
        return out + AttributedString(source.substring(from: at))
    }

    static func changes(_ code: String) -> AttributedString {
        var out = AttributedString()
        for (index, line) in code.components(separatedBy: "\n").enumerated() {
            if index > 0 { out += AttributedString("\n") }
            var piece = AttributedString(line)
            let file = line.hasPrefix("+++") || line.hasPrefix("---")
            if line.hasPrefix("+"), !file {
                piece.foregroundColor = Color(light: 0x246B35, dark: 0x8ED99C); piece.backgroundColor = Color(light: 0x246B35, dark: 0x8ED99C).opacity(0.12)
            } else if line.hasPrefix("-"), !file {
                piece.foregroundColor = Color(light: 0xB52D40, dark: 0xFFA2AD); piece.backgroundColor = Color(light: 0xB52D40, dark: 0xFFA2AD).opacity(0.12)
            } else if file || line.hasPrefix("@@") || line.hasPrefix("diff ") || line.hasPrefix("index ") { piece.foregroundColor = Theme.replySecondary }
            out += piece
        }
        return out
    }
}

/// What a card tells and offers, beside the chat: a product can be bought (the assistant asks first), a place has a way there, anything else opens.
struct WorkspaceCardPanel: View {
    struct Shown: Identifiable, Equatable {
        let card: WorkspaceAnswer.Entry
        let all: [WorkspaceAnswer.Entry]
        var id: URL { card.source }
        static func == (a: Self, b: Self) -> Bool { a.card.source == b.card.source && a.card.title == b.card.title }
    }
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    let shown: Shown
    let session: WorkspaceSession
    let close: () -> Void
    @State private var copied = false

    private var item: WorkspaceAnswer.Entry { shown.card }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(verbatim: item.title ?? "").pageText(16, 22, .semibold).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                round(copied ? "check" : "share", ui("Copy link"), "card-share") { WorkspaceSession.copy(item.source.absoluteString); copied = true }
                    .task(id: copied) { if copied { try? await Task.sleep(for: .seconds(1.5)); copied = false } }
                round("close", ui("Close panel"), "card-close", close).keyboardShortcut(.cancelAction)
            }
            .padding(EdgeInsets(top: 12, leading: 16, bottom: 8, trailing: 12))
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let image = item.image {
                        WorkspaceCardPicture(url: image, client: session.client, fills: false).background(.white).aspectRatio(1, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 16)).padding(.bottom, 12)
                    }
                    Text(verbatim: item.place(ui)).pageText(14, 20).foregroundStyle(Theme.replySecondary).padding(.vertical, 4)
                    Text(verbatim: item.title ?? "").pageText(24, 31, .semibold).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if let price = item.price {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(verbatim: price).pageText(16, 22, .medium)
                            if let previous = item.previous { Text(verbatim: previous).strikethrough().pageText(16, 22).foregroundStyle(Theme.replySecondary) }
                            if let badge = item.badge { WorkspaceCardBadge(text: badge) }
                        }
                        .padding(.top, 8)
                    }
                    VStack(spacing: 8) { actions }.padding(.top, 16)
                    let facts = [item.subtitle, item.starred, item.hours, item.address, item.note].compactMap { $0 }
                    if !facts.isEmpty {
                        section(item.price != nil ? ui("Product information") : ui("Details"))
                        ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in Text(verbatim: fact).pageText(16, 26).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).padding(.bottom, 6) }
                    }
                    let others = shown.all.filter { $0.source != item.source || $0.title != item.title }
                    if !others.isEmpty {
                        section(item.price != nil ? ui(LocalizedStringResource("card.more", defaultValue: "More like this")) : ui("More from this list"))
                        ScrollView(.horizontal) {
                            HStack(alignment: .top, spacing: 12) {
                                ForEach(Array(others.enumerated()), id: \.offset) { index, other in
                                    Button { session.shownCard = .init(card: other, all: shown.all) } label: {
                                        VStack(alignment: .leading, spacing: 4) {
                                            if let image = other.image { WorkspaceCardPicture(url: image, client: session.client, fills: false).background(.white).frame(width: 178, height: 178).clipShape(RoundedRectangle(cornerRadius: 12)) }
                                            Text(verbatim: other.title ?? "").pageText(14, 20, .semibold).lineLimit(2).multilineTextAlignment(.leading)
                                            if let price = other.price { Text(verbatim: price).pageText(13, 18).foregroundStyle(Theme.replySecondary) }
                                        }
                                        .frame(width: 178, alignment: .leading).contentShape(Rectangle())
                                    }
                                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.card-more.\(index)")
                                }
                            }
                            .padding(.bottom, 4)
                        }
                        .scrollIndicators(.hidden)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(EdgeInsets(top: 0, leading: 16, bottom: 24, trailing: 16))
            }
        }
        .foregroundStyle(Color(light: 0x000000, dark: 0xFFFFFF)).background(Color(light: 0xFFFFFF, dark: 0x181819))
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.card-panel")
    }

    private func section(_ title: String) -> some View {
        Text(verbatim: title).pageText(13, 18).foregroundStyle(Theme.replySecondary).padding(EdgeInsets(top: 24, leading: 0, bottom: 8, trailing: 0)).accessibilityAddTraits(.isHeader)
    }

    private func round(_ icon: String, _ label: String, _ id: String, _ press: @escaping () -> Void) -> some View {
        Button(action: press) { GlyphIcon(icon, size: 18).frame(width: 36, height: 36).contentShape(Circle()) }
            .buttonStyle(WorkspacePress()).help(label).accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
    }

    private func wide(_ label: String, primary: Bool, _ id: String, _ press: @escaping () -> Void) -> some View {
        Button(action: press) {
            Text(verbatim: label).pageText(primary ? 17 : 15, 22, .medium).frame(maxWidth: .infinity, minHeight: primary ? 44 : 36)
                .foregroundStyle(primary ? .white : Color(light: 0x000000, dark: 0xFFFFFF))
                .background(primary ? Color(light: 0x0064D4, dark: 0x0064D4) : Color.primary.opacity(0.08), in: Capsule()).contentShape(Capsule())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(id)")
    }

    @ViewBuilder private var actions: some View {
        let store = item.site
        if item.price != nil {
            wide(ui("Buy now"), primary: true, "card-buy") {
                close()
                let words = ui("Buy \(item.title ?? "") from \(store) for me: \(item.source.absoluteString)\nCheck the live price here and at other stores first, then show me what you’d order, where it ships and the total, and wait for my OK before buying.")
                Task { await session.say(words, after: nil) }
            }
            wide(ui("Visit website"), primary: false, "card-visit") { openURL(item.source) }
        } else if let map = item.map {
            wide(ui("Directions"), primary: true, "card-directions") { openURL(map) }
            wide(ui("Visit website"), primary: false, "card-visit") { openURL(item.source) }
        } else { wide(ui("Open"), primary: true, "card-visit") { openURL(item.source) } }
        wide(ui("Ask about this"), primary: false, "card-ask") {
            close()
            session.ownWords(ui("About \(item.title ?? "") (\(item.source.absoluteString)): "))
        }
    }
}

extension WorkspaceAnswer.Part {
    /// Text and the answers offered below it share a bubble.
    nonisolated var words: Bool { switch self { case .prose, .choices: true; default: false } }
}

extension WorkspaceAnswer.Entry {
    func place(_ ui: WorkspaceStrings) -> String { thirdParty == 1 ? ui("\(site) · third-party") : site }
    /// A bare number gets a star, so that it reads as a rating.
    nonisolated var starred: String? {
        guard let rating else { return nil }
        guard rating.wholeMatch(of: #/(?i).*(★|⭐|star).*/#) == nil, let match = rating.prefixMatch(of: #/(\d(?:\.\d)?)(?:\s*\/\s*5)?(?=\s*\(|$)/#) else { return rating }
        return match.1 + "★" + rating[match.range.upperBound...]
    }
}
