import Foundation

nonisolated protocol WorkspaceLocalizedError: LocalizedError {
    var resource: LocalizedStringResource { get }
}

extension WorkspaceLocalizedError {
    nonisolated var errorDescription: String? { String(localized: resource) }
}

nonisolated struct WorkspaceStrings: Equatable, Sendable {
    enum Language: String, Decodable, Sendable {
        case en, chinese = "zh-Hans"
    }

    static let system = Self(language: nil)
    let locale: Locale?
    var formatLocale: Locale { locale ?? .current }
    var code: String { locale?.identifier ?? Bundle.main.preferredLocalizations.first ?? "en" }

    init(language: Language?) {
        locale = language.map { Locale(identifier: $0.rawValue) }
    }

    func callAsFunction(_ resource: LocalizedStringResource) -> String {
        var value = resource
        if let locale { value.locale = locale }
        return String(localized: value)
    }

    /// A day and time, given in milliseconds, as this reader writes them.
    func moment(_ milliseconds: Double, zone: TimeZone = .current) -> String {
        clocked(Date(timeIntervalSince1970: milliseconds / 1_000).formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: formatLocale, timeZone: zone)))
    }

    /// Beside a date the page writes 07:30, where the system writes 7:30 in Chinese.
    func clocked(_ text: String) -> String {
        guard code == "zh-Hans" else { return text }
        return text.replacingOccurrences(of: "(^|[^0-9:])([0-9]:[0-9]{2})", with: "$10$2", options: .regularExpression)
    }

    /// The same without the day where that is today.
    func lately(_ milliseconds: Double) -> String {
        let date = Date(timeIntervalSince1970: milliseconds / 1_000)
        return date.formatted(Date.FormatStyle(date: Calendar.current.isDateInToday(date) ? .omitted : .abbreviated, time: .shortened, locale: formatLocale))
    }

    func catalog(_ key: String) -> String {
        guard let locale else { return Bundle.main.localizedString(forKey: key, value: key, table: nil) }
        return String(localized: LocalizedStringResource(String.LocalizationValue(stringLiteral: key), locale: locale))
    }

    func taskPermissionText(_ text: String) -> String {
        let lines = text.components(separatedBy: "\n")
        func end(_ index: Int) -> Date? {
            guard lines.indices.contains(index), index > 0, ["Ends (UTC):", "Access ends (UTC):"].contains(lines[index - 1]) else { return nil }
            return try? Date(lines[index], strategy: .iso8601)
        }
        return lines.enumerated().map { index, line in
            if line.isEmpty || line.hasPrefix("\"") { return line }
            if end(index + 1) != nil { return self("Ends:") }
            if let date = end(index) { return moment(date.timeIntervalSince1970 * 1_000) }
            let parts = line.split(separator: " ")
            if parts.count == 3, parts[0] == "every", parts[2] == "seconds", let seconds = Int(parts[1]) {
                let interval = Duration.seconds(seconds).formatted(.units(allowed: [.days, .hours, .minutes, .seconds], width: .wide).locale(formatLocale))
                return self("Every \(interval)")
            }
            return catalog(line)
        }.joined(separator: "\n")
    }

    func error(_ error: Error) -> String {
        self(Self.failure(error))
    }

    static func failure(_ error: Error) -> LocalizedStringResource {
        if let issue = error as? any WorkspaceLocalizedError { return issue.resource }
        return "\(error.localizedDescription)"
    }
}
