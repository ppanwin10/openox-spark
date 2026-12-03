import Foundation

struct HostRecord: Codable, Identifiable, Hashable, Sendable {
    enum Kind: String, Codable, Sendable { case thisMac, remote }

    let id: UUID
    var name: String
    var origin: URL
    var kind: Kind
    var connectionID: String?
    var caFingerprint: String?
    var addedAt: Date

    var address: String {
        guard let host = origin.host else { return origin.absoluteString }
        return origin.port.map { "\(host):\($0)" } ?? host
    }

    var home: URL { origin.appending(path: "/") }
}

nonisolated enum HostAddress {
    static func origin(of url: URL) -> URL? {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host(percentEncoded: false)?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil else { return nil }
        var components = URLComponents()
        components.scheme = scheme
        components.host = host
        if let port = url.port, port != (scheme == "https" ? 443 : 80) { components.port = port }
        return components.url
    }

    static func isLoopback(_ url: URL) -> Bool {
        ["127.0.0.1", "localhost"].contains(url.host(percentEncoded: false)?.lowercased() ?? "")
    }

    static func sameOrigin(_ first: URL, _ second: URL) -> Bool {
        guard let first = origin(of: first), let second = origin(of: second) else { return false }
        return first == second
    }

    static func shortName(for origin: URL) -> String {
        guard let host = origin.host(percentEncoded: false) else { return origin.absoluteString }
        if isLoopback(origin) { return String(localized: "This Mac") }
        if host.range(of: #"^[0-9.]+$"#, options: .regularExpression) != nil { return host }
        return host.split(separator: ".").first.map(String.init) ?? host
    }
}
