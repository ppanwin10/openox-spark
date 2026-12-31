import Foundation
import ImageIO
import UniformTypeIdentifiers

nonisolated struct WorkspaceAnswer: Sendable {
    enum Part: Sendable {
        case prose(String), code(String, language: String), cards(Cards), table(Table), timeline(Timeline), choices([String])
    }

    struct Entry: Decodable, Sendable {
        let site: String
        let source: URL
        let thirdParty: Int?
        let title, subtitle, price, previous, badge, note, address, hours, rating, date: String?
        let image: URL?
        let cells: [String]?

        enum CodingKeys: String, CodingKey {
            case site = "h", source = "u", thirdParty = "x", title = "t", subtitle = "s", price = "v", previous = "w"
            case badge = "b", note = "n", address = "a", hours = "o", rating = "r", date = "d", image = "i", cells
        }

        var cited: Bool {
            HostAddress.origin(of: source) != nil && source.host()?.lowercased() == site.lowercased() &&
                site.utf16.count <= 120 && (thirdParty == nil || thirdParty == 1)
        }

        var map: URL? {
            guard let title, let address else { return nil }
            var components = URLComponents(string: "https://www.google.com/maps/search/")
            components?.queryItems = [URLQueryItem(name: "api", value: "1"), URLQueryItem(name: "query", value: "\(title), \(address)")]
            return components?.url
        }
    }

    struct Cards: Decodable, Sendable {
        enum Layout: String, Decodable { case list, grid, carousel }
        let layout: Layout
        let heading: String?
        let items: [Entry]
        enum CodingKeys: String, CodingKey { case layout = "l", heading = "g", items }
    }

    struct Table: Decodable, Sendable {
        let heading: String?
        let columns: [String]
        let rows: [Entry]
        enum CodingKeys: String, CodingKey { case heading = "g", columns = "c", rows = "r" }
    }

    struct Timeline: Decodable, Sendable {
        let heading: String?
        let items: [Entry]
        enum CodingKeys: String, CodingKey { case heading = "g", items }
    }

    let parts: [Part]

    func proseAction(at index: Int, for item: WorkspacePressedMessage) -> WorkspacePressedMessage? {
        guard !item.mine, parts.indices.contains(index), case .prose(let text) = parts[index] else { return nil }
        return WorkspacePressedMessage(id: "\(item.id).\(index)", target: item.target, revision: item.revision, text: text,
                                       export: item.export, branch: item.branch, rerun: item.rerun, requiresLinkPress: true)
    }

    private static func valid(_ value: String?, _ limit: Int, required: Bool = false) -> Bool {
        guard let value else { return !required }
        return value.utf16.count <= limit && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func normalized(_ value: String) -> String {
        value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func choices(_ values: [String]) -> Part? {
        let words = values.map(normalized)
        guard words.allSatisfy({ !$0.isEmpty && !$0.hasPrefix("/") && $0.unicodeScalars.count <= 80 }),
              Set(words).count == words.count else { return nil }
        return .choices(words)
    }

    private static func suggestions(_ line: String) -> Part? {
        guard line.contains("](#/say?t="), line.utf8.count <= 4096 else { return nil }
        var options: [String] = []
        var start = line.startIndex
        for match in line.matches(of: #/\[[^\]\n]+\]\(#/say\?t=([^()\s]+)\)/#) {
            guard line[start..<match.range.lowerBound].allSatisfy(\.isWhitespace), options.count < 4,
                  let value = String(match.1).removingPercentEncoding, value.utf16.count <= 48 else { return nil }
            options.append(value)
            start = match.range.upperBound
        }
        guard !options.isEmpty, line[start...].allSatisfy(\.isWhitespace) else { return nil }
        return choices(options)
    }

    private static func component(_ kind: String, body: String) -> Part? {
        let data = Data(body.utf8), decoder = JSONDecoder()
        switch kind {
        case "ox-cards":
            guard let cards = try? decoder.decode(Cards.self, from: data), (1...8).contains(cards.items.count),
                  valid(cards.heading, 60), cards.items.allSatisfy({ item in
                      item.cited && valid(item.title, 120, required: true) && valid(item.subtitle, 80) && valid(item.price, 24) &&
                          valid(item.previous, 16) && valid(item.badge, 24) && valid(item.note, 120) && valid(item.address, 120) &&
                          valid(item.hours, 80) && valid(item.rating, 24) && (item.image == nil || item.image.flatMap(HostAddress.origin) != nil)
                  }) else { return nil }
            return .cards(cards)
        case "ox-table":
            guard let table = try? decoder.decode(Table.self, from: data), valid(table.heading, 60),
                  (2...5).contains(table.columns.count), table.columns.allSatisfy({ valid($0, 30) }),
                  (1...8).contains(table.rows.count), table.rows.allSatisfy({ row in
                      guard row.cited, let cells = row.cells, cells.count == table.columns.count else { return false }
                      return valid(cells.first, 80, required: true) && cells.allSatisfy { $0.utf16.count <= 80 }
                  }) else { return nil }
            return .table(table)
        case "ox-timeline":
            guard let timeline = try? decoder.decode(Timeline.self, from: data), valid(timeline.heading, 60),
                  (1...8).contains(timeline.items.count), timeline.items.allSatisfy({
                      $0.cited && valid($0.date, 30, required: true) && valid($0.title, 120, required: true) && valid($0.note, 160)
                  }) else { return nil }
            return .timeline(timeline)
        case "ox-choices":
            guard let options = try? decoder.decode([String].self, from: data), (2...4).contains(options.count) else { return nil }
            return choices(options)
        default: return nil
        }
    }

    init?(_ text: String) {
        guard text.utf8.count <= 200 * 1024, text.contains("```") || text.contains("~~~") || text.contains("](#/say?t=") else { return nil }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var output: [Part] = []
        var cursor = 0, start = 0
        func prose(until end: Int) {
            let paragraph = lines[start..<end].joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !paragraph.isEmpty { output.append(.prose(paragraph)) }
        }
        while cursor < lines.count {
            let line = lines[cursor].trimmingCharacters(in: .whitespaces)
            if let choice = Self.suggestions(line) {
                prose(until: cursor)
                output.append(choice)
                cursor += 1
                start = cursor
            } else if let opening = line.wholeMatch(of: #/(`{3,}|~{3,})\s*([\w+#.-]*)/#) {
                prose(until: cursor)
                let first = cursor, delimiter = opening.1
                cursor += 1
                while cursor < lines.count {
                    let end = lines[cursor].trimmingCharacters(in: .whitespaces)
                    if end.hasPrefix(delimiter) && end.allSatisfy({ $0 == delimiter.first }) { break }
                    cursor += 1
                }
                let closed = cursor < lines.count, language = String(opening.2), body = lines[(first + 1)..<cursor].joined(separator: "\n")
                let component = closed ? Self.component(language, body: body) : nil
                if closed { cursor += 1 }
                output.append(component ?? .code(body, language: language))
                start = cursor
            } else { cursor += 1 }
            if output.count > 32 { return nil }
        }
        guard !output.isEmpty else { return nil }
        prose(until: cursor)
        parts = output
    }
}

extension WorkspaceClient.Block {
    nonisolated var answer: WorkspaceAnswer? {
        guard kind.type == "agentContent", let items = kind.items, items.count == 1,
              items[0].followThrough == nil, items[0].skillNote == nil, let text = items[0].text else { return nil }
        return WorkspaceAnswer(text)
    }
}

extension WorkspaceClient.Chat {
    nonisolated enum ReplyState: Equatable {
        case ready(WorkspaceClient.MessageRef), answered(String), unavailable
    }

    nonisolated func replyState(for block: WorkspaceClient.Block) -> ReplyState {
        guard !block.fromPerson, let ref = target(for: block)?.ref,
              let position = blocks.lastIndex(where: { $0.kind.items?.contains(where: { $0.source == ref.source }) == true }) else {
            return .unavailable
        }
        if let next = blocks[(position + 1)...].first(where: \.fromPerson) {
            return .answered(WorkspaceAnswer.normalized(next.message ?? ""))
        }
        guard nativeReplies == true, !busy, !needsAttention, error == nil, position == blocks.indices.last,
              blocks[position].kind.items?.last?.source == ref.source else { return .unavailable }
        return .ready(ref)
    }
}

extension WorkspaceClient {
    nonisolated static func supportsPicture(_ path: String) -> Bool {
        Document.validPath(path) && ["png", "jpg", "jpeg", "gif", "webp"].contains((path as NSString).pathExtension.lowercased())
    }

    nonisolated func picture(_ path: String, searchTarget: String? = nil) async throws -> CGImage {
        guard Self.supportsPicture(path), let expected = UTType(filenameExtension: (path as NSString).pathExtension.lowercased()) else {
            throw Issue.preview
        }
        let data: Data
        if let searchTarget {
            guard let id = UUID(uuidString: searchTarget) else { throw Issue.preview }
            data = try await mediaBytes(path, limit: 8 * 1024 * 1024, searchTarget: id)
            try await verifyAccessScope(permissions: false)
        } else {
            data = try await fileContents(path, limit: 8 * 1024 * 1024)
        }
        return try Self.decodePicture(data, expected: expected)
    }

    nonisolated static func decodePicture(_ data: Data, expected: UTType? = nil, portrait: Bool = false, maximumDimension: Int = 16_384,
                                          thumbnailSize: Int = 2560) throws -> CGImage {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String?, let format = UTType(type),
              [UTType.jpeg, .png, .webP, .gif].contains(format) || format == UTType(mimeType: "image/avif"),
              expected == nil || format == expected,
              CGImageSourceGetCount(source) == 1,
              CGImageSourceGetStatus(source) == .statusComplete,
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int,
              (1...maximumDimension).contains(width), (1...maximumDimension).contains(height), width * height <= (portrait ? 16_000_000 : 32_000_000) else { throw Issue.preview }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: min(max(width, height), portrait ? 512 : thumbnailSize)]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { throw Issue.preview }
        try Task.checkCancellation()
        return image
    }
}
