import SwiftUI

/// Decision 0313: what an answer says, block by block, read by the page's rules (apps/linux/web/markdown.ts), so that both versions show the same.
nonisolated struct Markdown: Sendable, Equatable {
    indirect enum Block: Sendable, Equatable {
        case paragraph(AttributedString), heading(Int, AttributedString), rule, code(String, language: String), quote([Block]), list(List)
        /// A picture or another file shown where it is named, a file handed over in a paragraph of its own, and a paragraph with such among its words.
        case shown(String, title: String), file(String, name: String), mixed([Block])
        case table([AttributedString], [[AttributedString]])
    }
    struct List: Sendable, Equatable { let start: Int?; var items: [Item] = [] }
    struct Item: Sendable, Equatable { let text: AttributedString; let done: Bool?; var inner: [List] = [] }

    let blocks: [Block]

    init(_ text: String) {
        blocks = text.utf8.count <= 200 * 1024 ? Self.read(text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n"))
            : [.paragraph(AttributedString(text))]
    }

    /// The words alone, a line for each block.
    var plain: String { Self.plain(blocks) }
    private static func plain(_ blocks: [Block]) -> String {
        func lines(_ list: List, _ depth: Int) -> [String] {
            list.items.enumerated().flatMap { index, item in
                [String(repeating: "  ", count: depth) + (list.start.map { "\($0 + index). " } ?? "• ") + String(item.text.characters)] + item.inner.flatMap { lines($0, depth + 1) }
            }
        }
        return blocks.map { block in
            switch block {
            case .paragraph(let text), .heading(_, let text): String(text.characters)
            case .rule: "—"
            case .code(let text, _): text
            case .quote(let inner): plain(inner)
            case .list(let list): lines(list, 0).joined(separator: "\n")
            case .table(let header, let rows): ([header] + rows).map { $0.map { String($0.characters) }.joined(separator: "\t") }.joined(separator: "\n")
            case .shown(let path, let title): title.isEmpty ? path : title
            case .file(_, let name): name
            case .mixed(let inner): inner.map { plain([$0]) }.joined(separator: "\n")
            }
        }.joined(separator: "\n\n")
    }

    /// Each of its texts with the change made to it.
    func mapped(_ change: (AttributedString) -> AttributedString) -> Self {
        func list(_ value: List) -> List { List(start: value.start, items: value.items.map { Item(text: change($0.text), done: $0.done, inner: $0.inner.map(list)) }) }
        func block(_ value: Block) -> Block {
            switch value {
            case .paragraph(let text): .paragraph(change(text))
            case .heading(let level, let text): .heading(level, change(text))
            case .quote(let inner): .quote(inner.map(block))
            case .list(let inner): .list(list(inner))
            case .table(let header, let rows): .table(header.map(change), rows.map { $0.map(change) })
            case .mixed(let inner): .mixed(inner.map(block))
            case .rule, .code, .shown, .file: value
            }
        }
        return Self(blocks: blocks.map(block))
    }
    private init(blocks: [Block]) { self.blocks = blocks }

    var addresses: [URL] {
        var found: [URL] = []
        _ = mapped { text in found += text.runs.compactMap(\.link).map(Self.real); return text }
        return found
    }
    var links: Bool { !addresses.isEmpty }

    private struct Marker { let indent: Int; let number: Int?; let body: String }
    private static func marker(_ line: String) -> Marker? {
        guard let match = line.wholeMatch(of: #/(\s*)(?:[-*+]|(\d{1,9})[.)])\s+([\s\S]*)/#) else { return nil }
        return Marker(indent: match.1.count, number: match.2.flatMap { Int($0) }, body: String(match.3))
    }
    private static func blank(_ line: String) -> Bool { line.allSatisfy(\.isWhitespace) }
    private static func trimmed(_ line: String) -> String { line.trimmingCharacters(in: .whitespaces) }

    /// Quotes and lists this far inside each other are read as their words.
    private static let deepest = 12
    private static func quoted(_ line: String) -> String? {
        var rest = line.drop(while: \.isWhitespace)
        guard rest.first == ">" else { return nil }
        rest = rest.dropFirst()
        if rest.first?.isWhitespace == true { rest = rest.dropFirst() }
        return String(rest)
    }

    private static func read(_ lines: [String], _ depth: Int = 0) -> [Block] {
        var blocks: [Block] = [], index = 0, buffer: [String] = []
        func flush() {
            guard !buffer.isEmpty else { return }
            var text = AttributedString()
            for (position, line) in buffer.enumerated() {
                if position > 0 { text += AttributedString("\n") }
                text += inline(trimmed(line))
            }
            blocks.append(paragraph(text))
            buffer = []
        }
        while index < lines.count {
            let line = lines[index]
            if let open = line.wholeMatch(of: #/\s*(```+|~~~+)\s*([\w+#.-]*)\s*/#) {
                flush()
                var code: [String] = []
                index += 1
                while index < lines.count {
                    let end = trimmed(lines[index])
                    if end.count >= open.1.count, end.allSatisfy({ $0 == open.1.first }) { break }
                    code.append(lines[index])
                    index += 1
                }
                index += 1
                blocks.append(.code(code.joined(separator: "\n"), language: String(open.2)))
            } else if blank(line) { flush(); index += 1 }
            else if let title = line.wholeMatch(of: #/(#{1,6})\s+([\s\S]*?)\s*#*\s*/#) {
                flush(); blocks.append(.heading(min(title.1.count + 2, 6), inline(String(title.2)))); index += 1
            } else if line.wholeMatch(of: #/\s*([-*_])(\s*\1){2,}\s*/#) != nil { flush(); blocks.append(.rule); index += 1 }
            else if depth < deepest, quoted(line) != nil {
                flush()
                var inner: [String] = []
                while index < lines.count, let words = quoted(lines[index]) { inner.append(words); index += 1 }
                blocks.append(.quote(read(inner, depth + 1)))
            } else if line.contains("|"), index + 1 < lines.count, lines[index + 1].contains("-"),
                      lines[index + 1].wholeMatch(of: #/\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*/#) != nil {
                flush()
                let header = cells(line)
                var rows: [[AttributedString]] = []
                index += 2
                while index < lines.count, lines[index].contains("|"), !blank(lines[index]) {
                    let row = cells(lines[index])
                    rows.append(header.indices.map { $0 < row.count ? inline(row[$0]) : AttributedString() })
                    index += 1
                }
                blocks.append(.table(header.map(inline), rows))
            } else if marker(line) != nil {
                flush()
                let (list, next) = list(lines, from: index)
                blocks.append(.list(list))
                index = next
            } else { buffer.append(line); index += 1 }
        }
        flush()
        return blocks
    }

    /// A file named in a reply: a path, which only the place it stands in can complete.
    static let fileScheme = "ox-file", shownScheme = "ox-shown"
    static func path(_ url: URL) -> String? {
        guard url.scheme == fileScheme || url.scheme == shownScheme else { return nil }
        return url.absoluteString.dropFirst((url.scheme?.count ?? 0) + 1).removingPercentEncoding
    }
    /// Words that name one site for a link to another.
    private static func misleads(_ words: String, _ url: URL) -> Bool {
        guard let host = url.host()?.lowercased(), url.scheme?.lowercased().hasPrefix("http") == true else { return false }
        return words.lowercased().matches(of: #/(?:[a-z0-9-]+\.)+[a-z]{2,}/#).contains { match in
            let named = String(match.0)
            return named != host && !host.hasSuffix("." + named) && !named.hasSuffix("." + host) && "www." + named != host
        }
    }
    static func real(_ url: URL) -> URL { url.scheme == "ox-check" ? URL(string: String(url.absoluteString.dropFirst("ox-check:".count))) ?? url : url }

    private static func reference(_ target: String, _ scheme: String) -> URL? {
        guard target.wholeMatch(of: #/(?i)[a-z][a-z0-9+.-]*:.*|\/\/.*|#.*/#) == nil else { return nil }
        let path = target.prefix { $0 != "?" && $0 != "#" }, plain = path.removingPercentEncoding ?? String(path)
        return plain.addingPercentEncoding(withAllowedCharacters: .alphanumerics).flatMap { URL(string: scheme + ":" + $0) }
    }

    private static func paragraph(_ text: AttributedString) -> Block {
        func trim(_ value: AttributedString) -> AttributedString {
            var value = value
            while let first = value.characters.first, first.isWhitespace { value.characters.removeFirst() }
            while let last = value.characters.last, last.isWhitespace { value.characters.removeLast() }
            return value
        }
        let runs = Array(text.runs)
        func embed(_ url: URL) -> String? {
            guard let path = path(url) else { return nil }
            if url.scheme == shownScheme { return path }
            switch WorkspaceFile.kind(path) {
            case .audio, .video: return path
            default: return nil
            }
        }
        if runs.count == 1, let url = runs[0].link, url.scheme == fileScheme, embed(url) == nil, let path = path(url) {
            return .file(path, name: String(text.characters))
        }
        guard runs.contains(where: { $0.link.flatMap(embed) != nil }) else { return .paragraph(text) }
        var parts: [Block] = [], words = AttributedString()
        func close() { let rest = trim(words); if !rest.characters.isEmpty { parts.append(.paragraph(rest)) }; words = AttributedString() }
        for run in runs {
            if let path = run.link.flatMap(embed) { close(); parts.append(.shown(path, title: String(text[run.range].characters))) }
            else { words += AttributedString(text[run.range]) }
        }
        close()
        return parts.count == 1 ? parts[0] : .mixed(parts)
    }

    private static func cells(_ line: String) -> [String] {
        var row = Substring(trimmed(line)), out = [""], escaped = false
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|") { row.removeLast() }
        for character in row {
            if character == "|" && !escaped { out.append("") } else { out[out.count - 1].append(character) }
            escaped = character == "\\"
        }
        return out.map(trimmed)
    }

    private static func list(_ lines: [String], from start: Int, _ depth: Int = 0) -> (List, Int) {
        guard let first = marker(lines[start]) else { return (List(start: nil), start + 1) }
        var list = List(start: first.number), index = start
        while index < lines.count, let item = marker(lines[index]), item.indent == first.indent, (item.number != nil) == (first.number != nil) {
            var body = [item.body], inner: [List] = []
            index += 1
            while index < lines.count {
                let line = lines[index], nested = marker(line)
                if depth < deepest, let nested, nested.indent > first.indent {
                    let (child, next) = Self.list(lines, from: index, depth + 1)
                    inner.append(child)
                    index = next
                    continue
                }
                if blank(line) || nested != nil || line.first?.isWhitespace != true { break }
                body.append(trimmed(line))
                index += 1
            }
            var done: Bool?
            if let task = body[0].wholeMatch(of: #/\[([ xX])\]\s+([\s\S]*)/#) { done = task.1 != " "; body[0] = String(task.2) }
            list.items.append(Item(text: inline(body.joined(separator: " ")), done: done, inner: inner))
            while index + 1 < lines.count, blank(lines[index]), marker(lines[index + 1])?.indent == first.indent { index += 1 }
        }
        return (list, index)
    }

    static func inline(_ text: String) -> AttributedString {
        var out = AttributedString(), plain = "", rest = Substring(text), before: Character = " "
        func flush() { if !plain.isEmpty { out += AttributedString(plain); plain = "" } }
        func styled(_ words: Substring, _ intent: InlinePresentationIntent) -> AttributedString {
            var inner = inline(String(words))
            for run in inner.runs { inner[run.range].inlinePresentationIntent = (run.inlinePresentationIntent ?? []).union(intent) }
            return inner
        }
        func entities(_ words: Substring) -> String { words.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">").replacingOccurrences(of: "&amp;", with: "&") }
        func link(_ target: Substring, _ words: AttributedString) {
            flush()
            var words = words
            let address = target.trimmingCharacters(in: .whitespaces)
            if let url = URL(string: address), url.scheme != nil || address.hasPrefix("#/") { words.link = misleads(String(words.characters), url) ? URL(string: "ox-check:" + address) ?? url : url }
            else { words.link = reference(address, fileScheme) }
            out += words
        }
        func past(_ part: Substring) { before = part.last ?? before; rest = rest[part.endIndex...] }
        while let next = rest.first {
            switch next {
            case "\\":
                if let marked = rest.dropFirst().first, "\\`*_{}[]()#+-.!~|><&\"'".contains(marked) { plain.append(marked); past(rest.prefix(2)); continue }
            case "&":
                if let match = rest.prefixMatch(of: #/&(?:amp|lt|gt);/#) { plain += entities(match.0); past(match.0); continue }
            case "`":
                if let match = rest.prefixMatch(of: #/(`+)([\s\S]*?[^`])\1(?!`)/#) {
                    flush()
                    var code = AttributedString(match.2.count > 2 && match.2.first == " " && match.2.last == " " ? String(match.2.dropFirst().dropLast()) : String(match.2))
                    code.inlinePresentationIntent = .code
                    out += code
                    past(match.0); continue
                }
            case "!":
                if let match = rest.prefixMatch(of: #/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/#) {
                    if let shown = reference(String(match.2), shownScheme) {
                        flush()
                        var name = AttributedString(match.1.isEmpty ? (String(match.2) as NSString).lastPathComponent : entities(match.1))
                        name.link = shown
                        out += name
                    } else { link(match.2, AttributedString(match.1.isEmpty ? String(match.2) : entities(match.1))) }
                    past(match.0); continue
                }
            case "[":
                if let match = rest.prefixMatch(of: #/\[((?:[^\]\\]|\\.)+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/#) {
                    var words = inline(String(match.1))
                    words.link = nil
                    link(match.2, words); past(match.0); continue
                }
            case "<":
                if let match = rest.prefixMatch(of: #/<(https?:\/\/[^>\s]+)>/#) { link(match.1, AttributedString(String(match.1))); past(match.0); continue }
            case "h":
                if before.isWhitespace || before == "(", let match = rest.prefixMatch(of: #/https?:\/\/[^\s<>]+/#) {
                    var url = match.0
                    while let last = url.last, ".,:;!?'\")]".contains(last) { url = url.dropLast() }
                    link(url, AttributedString(String(url))); past(url); continue
                }
            case "*", "_", "~":
                let word = before.isLetter || before.isNumber || before == "_"
                if next == "~" {
                    if let match = rest.prefixMatch(of: #/~~(?=\S)([\s\S]*?\S)~~/#) { flush(); out += styled(match.1, .strikethrough); past(match.0); continue }
                } else if let match = next == "*" ? rest.prefixMatch(of: #/\*\*(?=\S)([\s\S]*?\S)\*\*/#) : word ? nil : rest.prefixMatch(of: #/__(?=\S)([\s\S]*?\S)__/#) {
                    flush(); out += styled(match.1, .stronglyEmphasized); past(match.0); continue
                } else if let match = next == "*" ? rest.prefixMatch(of: #/\*(?=[^\s*_])([\s\S]*?[^\s\\])\*(?![*_])/#) : word ? nil : rest.prefixMatch(of: #/_(?=[^\s*_])([\s\S]*?[^\s\\])_(?![*_])/#) {
                    flush(); out += styled(match.1, .emphasized); past(match.0); continue
                }
            default: break
            }
            plain.append(next)
            past(rest.prefix(1))
        }
        flush()
        return out
    }
}

/// Reading the same words again on every redraw would cost more than drawing them.
final class MarkdownCache {
    static let shared = MarkdownCache()
    private final class Entry { let value: Markdown; init(_ value: Markdown) { self.value = value } }
    private let kept = NSCache<NSString, Entry>()
    private init() { kept.countLimit = 400 }
    func read(_ text: String) -> Markdown {
        if let entry = kept.object(forKey: text as NSString) { return entry.value }
        let value = Markdown(text)
        kept.setObject(Entry(value), forKey: text as NSString)
        return value
    }
}

/// An answer's blocks in the page's measures.
struct MarkdownView: View {
    /// `reply`: in a chat's bubble; `post`: on Feed; `document`: a file; `sheet`: a skill's steps in its dialog.
    enum Style { case reply, post, document, sheet }
    let content: Markdown
    var style = Style.reply
    var prose = false
    /// Between widgets, where the page keeps the room around a list's items.
    var apart = false

    private var paged: Bool { style == .document || style == .sheet }
    private var size: CGFloat { paged ? 15 : 16 }
    private var line: CGFloat { style == .reply ? 24 : style == .sheet ? 21 : 23 }
    private var gap: CGFloat { paged ? 16 : 8 }
    private var itemSize: CGFloat { style == .sheet ? 14 : size }

    var body: some View { blocks(content.blocks) }

    private func blocks(_ blocks: [Markdown.Block]) -> some View {
        VStack(alignment: .leading, spacing: gap) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in draw(block, first: index == 0) }
        }
    }

    private func words(_ text: AttributedString, _ size: CGFloat, _ line: CGFloat, _ weight: Font.Weight = .regular) -> some View {
        let shown = MarkdownText.dressed(text, size: size, link: style == .post ? .plain : .dotted)
        return MarkdownText.compose(shown, prose: prose).pageText(size, line, weight).fixedSize(horizontal: false, vertical: true)
    }

    private func draw(_ block: Markdown.Block, first: Bool) -> AnyView {
        switch block {
        case .paragraph(let text): AnyView(words(text, size, line))
        case .heading(let level, let text):
            AnyView(words(text, paged ? level == 3 ? 20 : level == 4 ? 18 : 16 : size, paged ? level == 3 ? 28 : level == 4 ? 26 : 24 : line, .semibold)
                .accessibilityAddTraits(.isHeader).padding(.top, style == .document || style == .sheet && !first ? 10 : 0).padding(.bottom, style == .sheet ? -6 : 0))
        case .rule: AnyView(Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3).frame(height: 1).padding(.vertical, paged ? 8 : 0))
        case .shown(let path, let title): AnyView(WorkspaceShownFile(path: path, title: title))
        case .file(let path, let name): AnyView(WorkspaceFileCard(path: path, name: name))
        case .mixed(let inner): AnyView(VStack(alignment: .leading, spacing: 0) { ForEach(Array(inner.enumerated()), id: \.offset) { _, part in draw(part, first: false) } })
        case .code(let code, let language):
            AnyView(VStack(alignment: .leading, spacing: 6) {
                if !language.isEmpty { Text(verbatim: language).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary) }
                ScrollView(.horizontal) { Text(verbatim: code).font(.system(size: 13.5, design: .monospaced)).lineSpacing(5).fixedSize() }
            }
            .padding(.horizontal, 20).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(light: 0xFFFFFF, dark: 0x2B2C2E), in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.cardRule).allowsHitTesting(false) })
        case .quote(let inner):
            AnyView(blocks(inner).padding(.leading, 15)
                .overlay(alignment: .leading) { Color(light: 0xC4C6C8, dark: 0x4A4B4D).frame(width: 3) })
        case .list(let list): AnyView(items(list, depth: 0).padding(.vertical, apart ? 6 : 0))
        case .table(let header, let rows): AnyView(table(header, rows))
        }
    }

    private func items(_ list: Markdown.List, depth: Int) -> AnyView {
        // The page sets a list inside another, and any list of a document, a little further in.
        let indent: CGFloat = depth > 0 || paged ? 28 : 24, ring = depth % 3 == 1
        return AnyView(VStack(alignment: .leading, spacing: style == .post ? 2 : 6) {
            ForEach(Array(list.items.enumerated()), id: \.offset) { index, item in
                HStack(alignment: .top, spacing: 0) {
                    Group {
                        if let done = item.done {
                            RoundedRectangle(cornerRadius: 4).strokeBorder(Theme.workspaceSecondary, lineWidth: done ? 0 : 1.5)
                                .background(done ? Theme.workspaceAccent : .clear, in: RoundedRectangle(cornerRadius: 4)).frame(width: 14, height: 14)
                                .frame(height: line).frame(width: indent, alignment: .leading)
                        } else if let start = list.start {
                            Text(verbatim: "\(start + index).").pageText(itemSize, line).monospacedDigit().fixedSize().padding(.trailing, style == .sheet ? 5.5 : 5).frame(minWidth: indent, alignment: .trailing)
                        } else {
                            Group { if ring { Circle().strokeBorder(Theme.text, lineWidth: 1) } else if depth % 3 == 2 { Rectangle().fill(Theme.text) } else { Circle().fill(Theme.text) } }
                                .frame(width: ring ? 6.5 : 5.5, height: ring ? 6.5 : 5.5).offset(y: style == .sheet ? 0 : 1).frame(height: line).padding(.leading, indent - (ring ? 20 : 19)).frame(width: indent, alignment: .leading)
                        }
                    }
                    .accessibilityHidden(item.done == nil && list.start == nil)
                    VStack(alignment: .leading, spacing: 6) {
                        words(item.text, itemSize, line)
                        ForEach(Array(item.inner.enumerated()), id: \.offset) { _, inner in items(inner, depth: depth + 1) }
                    }
                }
            }
        })
    }

    private func table(_ header: [AttributedString], _ rows: [[AttributedString]]) -> some View {
        ScrollView(.horizontal) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow { ForEach(Array(header.enumerated()), id: \.offset) { _, cell in self.cell(cell, .semibold).background(Theme.raised) } }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    Theme.cardRule.frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    GridRow { ForEach(Array(row.enumerated()), id: \.offset) { _, cell in self.cell(cell, .regular) } }
                }
            }
        }
    }
    private func cell(_ text: AttributedString, _ weight: Font.Weight) -> some View {
        words(text, 14, 22, weight).frame(maxWidth: 320, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
    }
}

enum MarkdownText {
    enum Link { case dotted, plain }
    /// The looks of code and links, which SwiftUI would draw in its own way.
    static func dressed(_ text: AttributedString, size: CGFloat, link: Link) -> AttributedString {
        var out = text
        for run in text.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                // Code keeps its own look inside bold and slanted words.
                out[run.range].font = .system(size: size * 0.88, design: .monospaced)
                out[run.range].inlinePresentationIntent = run.inlinePresentationIntent?.contains(.strikethrough) == true ? .strikethrough : nil
            }
            else if run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true {
                out[run.range].font = run.inlinePresentationIntent?.contains(.emphasized) == true ? .system(size: size, weight: .semibold).italic() : .system(size: size, weight: .semibold)
                out[run.range].inlinePresentationIntent = nil
            }
            guard run.link != nil else { continue }
            if link == .dotted {
                out[run.range].foregroundColor = Theme.text
                out[run.range].underlineStyle = Text.LineStyle(pattern: .dot, color: Theme.workspaceSecondary)
            } else { out[run.range].foregroundColor = Theme.link }
        }
        return out
    }
    /// `prose`: each run that isn't a link says so, for the press on a message.
    static func compose(_ value: AttributedString, prose: Bool) -> Text {
        guard prose, value.runs.prefix(65).count <= 64 else { return Text(value) }
        var result = Text(verbatim: "")
        for run in value.runs {
            let piece = Text(AttributedString(value[run.range]))
            let words = run.link == nil && run.imageURL == nil ? piece.customAttribute(WorkspaceText.Prose()) : piece
            result = Text("\(result)\(words)")
        }
        return result
    }
}
