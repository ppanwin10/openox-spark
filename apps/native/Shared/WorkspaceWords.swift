import Foundation

extension WorkspaceStrings {
    private static let hostPatterns: [(NSRegularExpression, String)] = hostWords.filter { $0.key.contains("{0}") }.sorted { $0.key.count > $1.key.count }.compactMap { key, value in
        let parts = key.split(separator: #/\{\d\}/#, omittingEmptySubsequences: false).map { NSRegularExpression.escapedPattern(for: String($0)) }
        return (try? NSRegularExpression(pattern: "^" + parts.joined(separator: "(.+?)") + "$")).map { ($0, value) }
    }

    /// What the Host says, in this language, or as it came where there are no other words for it.
    func host(_ text: String) -> String {
        let text = text == "Enter a Profile name" ? "Enter a Workspace name." : text
        guard code == "zh-Hans" else { return text }
        if text == "Enter a Workspace name." { return "请输入工作区名称。" }
        return text.components(separatedBy: "\n").map { line in
            if let exact = Self.hostWords[line] ?? Self.hostWords[line.replacingOccurrences(of: "’", with: "'")] { return exact }
            for (pattern, value) in Self.hostPatterns {
                guard let match = pattern.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else { continue }
                return (1..<match.numberOfRanges).reduce(value) { text, at in
                    text.replacingOccurrences(of: "{\(at - 1)}", with: Range(match.range(at: at), in: line).map { String(line[$0]) } ?? "")
                }
            }
            return catalog(line)
        }.joined(separator: "\n")
    }

    /// The page's own words, by their name there (apps/linux/web/i18n.ts).
    nonisolated subscript(_ name: String, _ values: [String: String] = [:]) -> String {
        guard var text = Self.pageWords[name]?[code == "zh-Hans" ? 1 : 0] else { return name }
        for (key, value) in values { text = text.replacingOccurrences(of: "{\(key)}", with: value) }
        return text
    }
}
