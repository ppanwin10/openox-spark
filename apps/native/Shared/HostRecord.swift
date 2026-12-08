import Foundation

struct HostRecord: Codable, Identifiable, Hashable, Sendable {
    /// Decision 0082: `thisIPhone` is the Host inside the iPhone app, on the app's own scheme.
    enum Kind: String, Codable, Sendable { case thisMac, remote, thisIPhone }

    /// Decision 0083 (part 2): This iPhone put away after it joined a computer: the backup (Combine or Move, kept until `until`), or the archive (Use the
    /// computer's only, kept until deleted). It isn't in the Hosts list then, and its reminders don't run here.
    struct PutAway: Codable, Hashable, Sendable {
        enum Kind: String, Codable, Sendable { case backup, archive }
        var kind: Kind
        var since: Date
        /// The backup's end (when Undo ends on the computer). None for the archive, and none once combining was undone there: it's the only copy then.
        var until: Date?
        /// After Undo on the computer: the reminders it gave back, which come back here when This iPhone is used again.
        var giveBack: [String]?
        /// "Use OpenOx on this iPhone again?" was answered Not now.
        var undoAsked: Bool?
    }

    /// Decision 0083 (part 2): the computer This iPhone's data went into (Combine or Move), and until when it can be undone there. Watched while it lasts,
    /// put away or in use again, so an Undo there gives this iPhone's reminders back.
    struct Combined: Codable, Hashable, Sendable {
        var computer: UUID
        /// The computer's address too: removing it and pairing again makes a new record.
        var origin: URL
        var importID: String
        var until: Date
        /// The reminders the computer took, which come back if it no longer has the import (a Reset there).
        var taken: [String]?
    }

    /// Decision 0083 (part 2): what the person chose for a computer when This iPhone had data, so pairing doesn't ask again.
    enum Joined: String, Codable, Sendable { case separate, combined, archived }

    let id: UUID
    var name: String
    var origin: URL
    var kind: Kind
    var connectionID: String?
    var caFingerprint: String?
    var addedAt: Date
    var putAway: PutAway?
    var combined: Combined?
    var joined: Joined?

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
