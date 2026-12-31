import SwiftUI

/// Decision 0313: code and Markdown of a file as the page's viewer draws them.
nonisolated enum CodeColours {
    enum Token: Sendable {
        case comment, string, keyword, number, name

        @MainActor var colour: Color {
            switch self {
            case .comment: Color(light: 0x5D6C79, dark: 0x6C7986)
            case .string: Color(light: 0xC41A16, dark: 0xFC6A5D)
            case .keyword: Color(light: 0x9B2393, dark: 0xFC5FA3)
            case .number: Color(light: 0x1C00CF, dark: 0xD0BF69)
            case .name: Color(light: 0x326D74, dark: 0x67B7A4)
            }
        }
    }
    private struct Rule { let pattern: NSRegularExpression; let token: Token; var key = false }
    private static let after = try! NSRegularExpression(pattern: #"\s*:"#)

    /// The same few rules for each language that the page has (apps/linux/web/code.ts).
    private static let grammars: [String: [Rule]] = {
        func rule(_ pattern: String, _ token: Token, key: Bool = false) -> Rule { Rule(pattern: try! NSRegularExpression(pattern: pattern), token: token, key: key) }
        let quoted = #"(?<!\\)"(?:[^"\\]|\\.)*""#, apostrophed = #"(?<!\\)'(?:[^'\\]|\\.)*'"#, decimal = #"\b\d+(?:\.\d+)?\b"#
        func words(_ list: String) -> String { #"\b(?:"# + list + #")\b"# }
        return [
            "json": [rule(quoted, .string, key: true), rule(#"\b-?\d+(?:\.\d+)?\b"#, .number), rule(words("true|false|null"), .keyword)],
            "python": [rule("#[^\\n]*", .comment), rule(quoted + "|" + apostrophed, .string), rule(#"f"(?:[^"\\]|\\.)*"|f'(?:[^'\\]|\\.)*'"#, .string),
                       rule(words("def|class|import|from|return|if|elif|else|for|while|in|not|and|or|is|None|True|False|with|as|try|except|finally|raise|lambda|yield|pass|break|continue|global|nonlocal"), .keyword),
                       rule(decimal, .number)],
            "bash": [rule("#[^\\n]*", .comment), rule(quoted + #"|(?<!\\)'[^']*'"#, .string),
                     rule(words("if|then|else|elif|fi|for|in|do|done|while|case|esac|function|return|export|local|cd|echo"), .keyword), rule(#"\$\{?[A-Za-z_][A-Za-z0-9_]*\}?"#, .number)],
            "swift": [rule("//[^\\n]*", .comment), rule(quoted, .string),
                      rule(words("let|var|func|struct|class|enum|protocol|extension|if|else|guard|for|in|while|return|import|private|public|internal|static|self|init|nil|true|false|throws|try|catch|async|await"), .keyword),
                      rule(decimal, .number)],
            "javascript": [rule("//[^\\n]*", .comment), rule(#"/\*[\s\S]*?\*/"#, .comment), rule(quoted + "|" + apostrophed + #"|(?<!\\)`(?:[^`\\]|\\.)*`"#, .string),
                           rule(words("const|let|var|function|return|if|else|for|while|switch|case|break|continue|new|class|extends|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|null|undefined|true|false|this"), .keyword),
                           rule(decimal, .number)],
        ]
    }()
    private static let names = ["py": "python", "sh": "bash", "shell": "bash", "zsh": "bash", "js": "javascript", "mjs": "javascript", "cjs": "javascript",
                                "typescript": "javascript", "ts": "javascript", "tsx": "javascript", "jsx": "javascript"]

    static func words(_ source: String, language: String) async -> AttributedString {
        let parts = await Task.detached { read(source, language: language) }.value
        return await MainActor.run {
            parts.reduce(into: AttributedString()) { out, part in
                var piece = AttributedString(part.text)
                if let token = part.token { piece.foregroundColor = token.colour }
                out += piece
            }
        }
    }

    private static func read(_ source: String, language: String) -> [(text: String, token: Token?)] {
        let language = language.trimmingCharacters(in: .whitespaces).lowercased()
        guard let rules = grammars[names[language] ?? language], source.utf16.count <= 100_000 else { return [(source, nil)] }
        let whole = source as NSString
        var found: [NSTextCheckingResult?] = rules.map { $0.pattern.firstMatch(in: source, range: NSRange(location: 0, length: whole.length)) }
        var out: [(text: String, token: Token?)] = [], position = 0
        func add(_ range: NSRange, _ token: Token?) { out.append((whole.substring(with: range), token)) }
        while true {
            for (index, rule) in rules.enumerated() where found[index].map({ $0.range.location < position }) == true {
                found[index] = rule.pattern.firstMatch(in: source, range: NSRange(location: position, length: whole.length - position))
            }
            guard let best = found.indices.filter({ found[$0] != nil }).min(by: { found[$0]!.range.location < found[$1]!.range.location }), let range = found[best]?.range,
                  range.length > 0 else { break }
            if range.location > position { add(NSRange(location: position, length: range.location - position), nil) }
            let end = range.location + range.length, rest = NSRange(location: end, length: whole.length - end)
            let isKey = rules[best].key && after.firstMatch(in: source, options: .anchored, range: rest) != nil
            add(range, isKey ? .name : rules[best].token)
            position = end
        }
        if position < whole.length { add(NSRange(location: position, length: whole.length - position), nil) }
        return out
    }
}

extension View {
    /// Letters of one width on lines of a height, as `pageText` has the others.
    func codeText(_ size: CGFloat, _ line: CGFloat, family: String? = nil) -> some View { modifier(CodeText(size: size, line: line, family: family)) }
}

private struct CodeText: ViewModifier {
    let size, line: CGFloat
    let family: String?
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    func body(content: Content) -> some View {
        let text = content.font(family.map { .custom($0, fixedSize: size * scale) } ?? .system(size: size * scale, design: .monospaced))
        if #available(macOS 26, iOS 26, *) { text.lineHeight(.exact(points: line * scale)).offset(y: (line - size * 1.193) / 2 * scale) }
        else { text.lineSpacing(max(0, line - size * 1.2) * scale) }
    }
}

struct WorkspaceFileCode: View {
    /// What a browser sets a file of code in.
    static let family = "Menlo"
    let source: String
    let language: String
    @State private var words: AttributedString?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12)
        ScrollView(.horizontal) {
            Text(words ?? AttributedString(source)).codeText(13, 20.4, family: Self.family).textSelection(.enabled).fixedSize().padding(17).offset(y: -0.5)
        }
        .frame(maxWidth: .infinity, alignment: .leading).background(Color(light: 0xF8F8F8, dark: 0x1C1C1E), in: shape)
        .overlay { shape.strokeBorder(Color(light: 0xE6E6E6, dark: 0x1C1C1E)).allowsHitTesting(false) }
        .task(id: source) { words = await CodeColours.words(source, language: language) }
    }
}

/// More words than one text can lay out at once: a box that scrolls them itself.
struct WorkspaceLongCode: View {
    let source: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12)
        LongText(source: source).clipShape(shape).background(Color(light: 0xF8F8F8, dark: 0x1C1C1E), in: shape)
            .overlay { shape.strokeBorder(Color(light: 0xE6E6E6, dark: 0x1C1C1E)).allowsHitTesting(false) }
            .frame(maxWidth: 760).padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 40)
    }
}

#if os(macOS)
private struct LongText: NSViewRepresentable {
    let source: String

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        guard let text = scroll.documentView as? NSTextView else { return scroll }
        scroll.drawsBackground = false
        scroll.hasHorizontalScroller = true
        text.drawsBackground = false
        text.isEditable = false
        text.isRichText = false
        text.usesFindBar = true
        text.font = NSFont(name: WorkspaceFileCode.family, size: 13) ?? .monospacedSystemFont(ofSize: 13, weight: .regular)
        text.textColor = NSColor(Theme.text)
        text.textContainerInset = NSSize(width: 12, height: 16)
        text.isHorizontallyResizable = true
        text.autoresizingMask = []
        text.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        text.textContainer?.widthTracksTextView = false
        text.textContainer?.size = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        let lines = NSMutableParagraphStyle()
        lines.minimumLineHeight = 20
        text.defaultParagraphStyle = lines
        text.typingAttributes[.paragraphStyle] = lines
        text.string = source
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        if let text = scroll.documentView as? NSTextView, text.string != source { text.string = source }
    }
}
#else
private struct LongText: UIViewRepresentable {
    let source: String

    func makeUIView(context: Context) -> UITextView {
        let text = UITextView()
        text.isEditable = false
        text.backgroundColor = .clear
        text.font = UIFont(name: WorkspaceFileCode.family, size: 13) ?? .monospacedSystemFont(ofSize: 13, weight: .regular)
        text.textColor = UIColor(Theme.text)
        text.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 16, right: 12)
        text.text = source
        return text
    }

    func updateUIView(_ text: UITextView, context: Context) { if text.text != source { text.text = source } }
}
#endif

/// A Markdown file: its links to other files open them here, and its pictures are shown where they stand.
struct WorkspaceFileMarkdown: View {
    let source: String
    let folder: String
    let session: WorkspaceSession

    nonisolated private static let scheme = "openox-file"
    nonisolated private static let shown = "openox-shown"

    var body: some View {
        let read = MarkdownCache.shared.read(Self.resolved(source, in: folder))
        FileBlocks(blocks: read.blocks, session: session).frame(maxWidth: .infinity, alignment: .leading)
            .modifier(WorkspaceLinkReview())
            .environment(\.workspaceFileLink) { url in
                guard url.scheme == Self.scheme || url.scheme == Self.shown, let path = Self.path(url) else { return false }
                session.view(WorkspaceFile(path: path))
                return true
            }
    }

    nonisolated static func path(_ url: URL) -> String? {
        let path = String(url.path(percentEncoded: false).drop { $0 == "/" })
        return WorkspaceClient.Document.validPath(path) ? path : nil
    }

    nonisolated static func picture(_ url: URL) -> String? { url.scheme == shown ? path(url) : nil }

    /// Addresses of this workspace's own files made whole, outside code.
    static func resolved(_ source: String, in folder: String) -> String {
        var fence: Substring?
        return source.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            let start = line.drop { $0 == " " }, mark = start.prefix { $0 == "`" || $0 == "~" }
            if let open = fence {
                if mark.count >= open.count, mark.first == open.first { fence = nil }
                return String(line)
            }
            if mark.count >= 3 { fence = mark; return String(line) }
            guard line.contains("](") else { return String(line) }
            return String(line).replacing(#/(`+[^`]*`+)|(!?)(\[(?:[^\]\\]|\\.)*\]\(\s*<?)([^)\s>]+)/#) { match in
                guard let label = match.3, let target = match.4, let whole = address(String(target), in: folder, shown: match.2 == "!") else { return String(match.0) }
                return String(match.2 ?? "") + String(label) + whole
            }
        }.joined(separator: "\n")
    }

    private static func address(_ target: String, in folder: String, shown: Bool) -> String? {
        guard target.range(of: #"^([A-Za-z][A-Za-z0-9+.-]*:|//|#)"#, options: .regularExpression) == nil else { return nil }
        var clean = String(target.prefix { $0 != "?" && $0 != "#" })
        clean = clean.removingPercentEncoding ?? clean
        var parts: [String] = []
        for part in (clean.hasPrefix("/") ? clean : folder + "/" + clean).split(separator: "/") {
            if part == "." { continue }
            if part == ".." { guard parts.popLast() != nil else { return nil } } else { parts.append(String(part)) }
        }
        let path = parts.joined(separator: "/")
        guard !path.isEmpty, let whole = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "/-._"))) else { return nil }
        let picture = shown && WorkspaceFile.kind(path) == .image
        return (picture ? Self.shown : scheme) + ":///" + whole
    }
}

private struct WorkspaceFileLinkKey: EnvironmentKey { static let defaultValue: ((URL) -> Bool)? = nil }
extension EnvironmentValues {
    var workspaceFileLink: ((URL) -> Bool)? {
        get { self[WorkspaceFileLinkKey.self] }
        set { self[WorkspaceFileLinkKey.self] = newValue }
    }
}

private struct FileBlocks: View {
    let blocks: [Markdown.Block]
    let session: WorkspaceSession
    @Environment(\.workspaceFileLink) private var follow
    @Environment(\.openURL) private var openURL

    /// Below the block before it the larger of the two distances counts.
    private static func distance(_ block: Markdown.Block) -> (above: CGFloat, below: CGFloat) {
        switch block {
        case .heading: (26, 10)
        case .rule: (24, 24)
        case .list: (6, 16)
        default: (0, 16)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                draw(block).padding(.top, index == 0 ? 0 : max(Self.distance(blocks[index - 1]).below, Self.distance(block).above))
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if follow?(url) == true { return .handled }
            openURL(url)
            return .handled
        })
    }

    private func words(_ text: AttributedString, _ size: CGFloat, _ line: CGFloat, _ weight: Font.Weight = .regular) -> some View {
        var shown = MarkdownText.dressed(text, size: size, link: .dotted)
        for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true { shown[run.range].foregroundColor = Color(light: 0x6B6B6B, dark: 0x9A9A9A) }
        return Text(shown).pageText(size, line, weight).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }

    private func draw(_ block: Markdown.Block) -> AnyView {
        switch block {
        case .paragraph(let text): AnyView(paragraph(text))
        case .heading(let level, let text):
            AnyView(words(text, level <= 3 ? 20 : level == 4 ? 18 : 16, level <= 3 ? 28 : level == 4 ? 26 : 24, .semibold).accessibilityAddTraits(.isHeader))
        case .rule: AnyView(Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3).frame(height: 1))
        case .code(let source, let language): AnyView(FileCodeBlock(source: source, language: language))
        case .quote(let inner):
            AnyView(FileBlocks(blocks: inner, session: session).padding(.leading, 17)
                .overlay(alignment: .leading) { Color(light: 0xDDDDDE, dark: 0x404040).frame(width: 3) })
        case .list(let list): AnyView(items(list, depth: 0))
        case .table(let header, let rows): AnyView(FileTable(header: header, rows: rows))
        // Only a reply shows files in its words.
        case .shown(let path, _): AnyView(words(AttributedString(path), 15, 21))
        case .file(_, let name): AnyView(words(AttributedString(name), 15, 21))
        case .mixed(let inner): AnyView(FileBlocks(blocks: inner, session: session))
        }
    }

    /// Pictures stand on lines of their own between the words around them.
    @ViewBuilder private func paragraph(_ text: AttributedString) -> some View {
        let pictures = text.runs.contains { $0.link.flatMap(WorkspaceFileMarkdown.picture) != nil }
        if !pictures { words(text, 15, 21) }
        else {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(text.runs[\.link].enumerated()), id: \.offset) { _, part in
                    let piece = AttributedString(text[part.1])
                    if let path = part.0.flatMap(WorkspaceFileMarkdown.picture) { FilePictureEmbed(path: path, name: String(piece.characters), session: session) }
                    else if !String(piece.characters).trimmingCharacters(in: .whitespaces).isEmpty { words(piece, 15, 21) }
                }
            }
        }
    }

    private func items(_ list: Markdown.List, depth: Int) -> AnyView {
        AnyView(VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
                VStack(alignment: .leading, spacing: 6) {
                    words(item.text, 14, 21)
                    ForEach(Array(item.inner.enumerated()), id: \.offset) { _, inner in items(inner, depth: depth + 1) }
                }
                .overlay(alignment: .topLeading) {
                    Group {
                        if let done = item.done {
                            RoundedRectangle(cornerRadius: 4).fill(done ? session.palette.fill : .clear)
                                .overlay { if !done { RoundedRectangle(cornerRadius: 4).strokeBorder(Color(light: 0x6B6B70, dark: 0x9A9A9A), lineWidth: 1.5) } }
                                .frame(width: 14, height: 14).offset(x: -22, y: 3)
                        } else if let start = list.start {
                            Text(verbatim: "\(start + index).").pageText(14, 21).monospacedDigit().fixedSize().frame(width: 40, alignment: .trailing).offset(x: -46)
                        } else {
                            Group { if depth % 3 == 1 { Circle().strokeBorder(Theme.text) } else if depth % 3 == 2 { Rectangle().fill(Theme.text) } else { Circle().fill(Theme.text) } }
                                .frame(width: depth % 3 == 1 ? 6 : 5, height: depth % 3 == 1 ? 6 : 5).offset(x: -18, y: 8.5)
                        }
                    }
                    .accessibilityHidden(item.done == nil && list.start == nil)
                }
                .padding(.leading, 28)
            }
        })
    }
}

private struct FileCodeBlock: View {
    @Environment(\.workspaceStrings) private var ui
    let source, language: String
    @State private var copied = false
    @State private var words: AttributedString?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 24)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(verbatim: language).pageText(12, 16, .medium)
                Spacer(minLength: 0)
                Button {
                    #if os(macOS)
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(source, forType: .string)
                    #else
                    UIPasteboard.general.string = source
                    #endif
                    copied = true
                } label: {
                    GlyphIcon(copied ? "check" : "copy", size: 16).modifier(PageCircle(size: 32)).foregroundStyle(Theme.workspaceSecondary)
                }
                .buttonStyle(WorkspacePress()).help(ui("Copy code")).accessibilityLabel(ui("Copy code")).accessibilityIdentifier("workspace.document-copy")
                .task(id: copied) {
                    guard copied else { return }
                    try? await Task.sleep(for: .milliseconds(1_500))
                    if !Task.isCancelled { copied = false }
                }
            }
            .padding(.top, 8).padding(.leading, 20).padding(.trailing, 10)
            ScrollView(.horizontal) {
                Text(words ?? AttributedString(source)).codeText(13.5, 22.275).textSelection(.enabled).fixedSize().padding(.horizontal, 20).padding(.top, 6).padding(.bottom, 18)
            }
        }
        .padding(1).frame(maxWidth: .infinity, alignment: .leading).background(Color(light: 0xF8F8F8, dark: 0x1C1C1E), in: shape)
        .overlay { shape.strokeBorder(Color(light: 0xE6E6E6, dark: 0x1C1C1E)).allowsHitTesting(false) }
        .task(id: source) { words = await CodeColours.words(source, language: language) }
    }
}

/// A table as wide as its column, each of its own by what stands in it.
private struct FileTable: View {
    let header: [AttributedString]
    let rows: [[AttributedString]]

    var body: some View {
        let count = max(header.count, 1), shape = RoundedRectangle(cornerRadius: 12)
        ViewThatFits(in: .horizontal) {
            grid(count)
            ScrollView(.horizontal) { grid(count).frame(minWidth: CGFloat(count) * 110) }
        }
        .padding(1).clipShape(shape).overlay { shape.strokeBorder(Theme.outline).allowsHitTesting(false) }
    }

    private func grid(_ count: Int) -> some View {
        Columns(count: count) {
            ForEach(0..<count, id: \.self) { cell(header.indices.contains($0) ? header[$0] : "", .semibold, last: rows.isEmpty).background(Theme.raised) }
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                ForEach(0..<count, id: \.self) { cell(row.indices.contains($0) ? row[$0] : "", .regular, last: index == rows.count - 1) }
            }
        }
    }

    private func cell(_ text: AttributedString, _ weight: Font.Weight, last: Bool) -> some View {
        let edge = last || weight == .semibold
        return Text(MarkdownText.dressed(text, size: 14, link: .dotted)).pageText(14, 22, weight).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, edge ? 8.5 : 9)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .overlay(alignment: .bottom) { if !last { Theme.outline.frame(height: 1) } }
    }

    private struct Columns: Layout {
        let count: Int

        private func widths(_ whole: CGFloat?, _ cells: Subviews) -> [CGFloat] {
            var ideal = [CGFloat](repeating: 0, count: count)
            for (index, cell) in cells.enumerated() { ideal[index % count] = max(ideal[index % count], cell.sizeThatFits(.unspecified).width) }
            let sum = ideal.reduce(0, +)
            guard let whole, whole.isFinite, sum > 0 else { return ideal }
            if sum <= whole { return ideal.map { $0 * whole / sum } }
            // The narrow ones keep what they need; the rest is shared among the wide ones.
            var fixed = Set<Int>()
            while true {
                let rest = whole - fixed.reduce(0) { $0 + ideal[$1] }, each = rest / CGFloat(max(1, count - fixed.count))
                let more = ideal.indices.filter { !fixed.contains($0) && ideal[$0] <= each }
                if more.isEmpty { return ideal.indices.map { fixed.contains($0) ? ideal[$0] : each } }
                fixed.formUnion(more)
            }
        }

        private func heights(_ widths: [CGFloat], _ cells: Subviews) -> [CGFloat] {
            stride(from: 0, to: cells.count, by: count).map { start in
                (start..<min(start + count, cells.count)).map { cells[$0].sizeThatFits(.init(width: widths[$0 - start], height: nil)).height }.max() ?? 0
            }
        }

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let widths = widths(proposal.width, subviews)
            return CGSize(width: widths.reduce(0, +), height: heights(widths, subviews).reduce(0, +))
        }

        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            let widths = widths(bounds.width, subviews), heights = heights(widths, subviews)
            var y = bounds.minY
            for (row, height) in heights.enumerated() {
                var x = bounds.minX
                for column in 0..<count where row * count + column < subviews.count {
                    subviews[row * count + column].place(at: CGPoint(x: x, y: y), proposal: .init(width: widths[column], height: height))
                    x += widths[column]
                }
                y += height
            }
        }
    }
}

/// A picture that a Markdown file shows; pressed, it opens on its own.
private struct FilePictureEmbed: View {
    let path, name: String
    let session: WorkspaceSession
    @State private var image: Image?
    @State private var missing = false

    var body: some View {
        Button { session.view(WorkspaceFile(path: path)) } label: {
            if let image { image.resizable().scaledToFit().frame(maxWidth: 760, maxHeight: 560, alignment: .leading).clipShape(RoundedRectangle(cornerRadius: 12)) }
            else if missing { HStack(spacing: 6) { GlyphIcon("image", size: 16); Text(verbatim: name.isEmpty ? (path as NSString).lastPathComponent : name).pageText(15, 21) }.foregroundStyle(Theme.workspaceSecondary) }
            else { Color.clear.frame(height: 21) }
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(name.isEmpty ? (path as NSString).lastPathComponent : name).accessibilityIdentifier("workspace.document-picture")
        .task(id: path) {
            guard let client = session.client, session.uses(client) else { return }
            let data = try? await client.wholeFile(path, size: nil, search: nil), made: Image? = if let data { await Image.small(data, side: 800) } else { nil }
            guard !Task.isCancelled else { return }
            image = made
            missing = made == nil
        }
    }
}
