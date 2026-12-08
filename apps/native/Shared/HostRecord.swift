import Foundation

struct HostRecord: Codable, Identifiable, Hashable, Sendable {
    /// Decision 0082: `thisIPhone` is the Host inside the iPhone app, on the app's own scheme.
    enum Kind: String, Codable, Sendable { case thisMac, remote, thisIPhone }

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

    /// This iPhone's pages are on the app's own scheme; a computer's, on its origin.
    func owns(_ url: URL) -> Bool {
        if kind == .thisIPhone { return url.scheme?.lowercased() == "openox-local" && url.host(percentEncoded: false) == "app" }
        return HostAddress.sameOrigin(url, origin)
    }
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
