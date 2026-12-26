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

    init(language: Language?) {
        locale = language.map { Locale(identifier: $0.rawValue) }
    }

    func callAsFunction(_ resource: LocalizedStringResource) -> String {
        var value = resource
        if let locale { value.locale = locale }
        return String(localized: value)
    }

    func catalog(_ key: String) -> String {
        guard let locale else { return Bundle.main.localizedString(forKey: key, value: key, table: nil) }
        return String(localized: LocalizedStringResource(String.LocalizationValue(stringLiteral: key), locale: locale))
    }

    func taskPermissionText(_ text: String) -> String {
        text.components(separatedBy: "\n").map { line in
            if line.isEmpty || line.hasPrefix("\"") { return line }
            let parts = line.split(separator: " ")
            if parts.count == 3, parts[0] == "every", parts[2] == "seconds", let seconds = Int(parts[1]) {
                return WorkspaceClient.ScheduledTask.Recurrence.interval(seconds).description(self)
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
