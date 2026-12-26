import Foundation

struct HostRecord: Codable, Identifiable, Hashable, Sendable {
    /// Decision 0082: `thisIPhone` is the Host inside the iPhone app, on the app's own scheme. Decision 0085: `away` is an away space's chat, shown over its
    /// computer's workspace; it's never in the list of Hosts.
    enum Kind: String, Codable, Sendable { case thisMac, remote, thisIPhone, away }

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

    /// Decision 0105 (step 4, 4a-2): This iPhone's last merge into this computer, kept for good (unlike `combined`): when it was committed, its import, and
    /// This iPhone's install as the computer knows it, to ask the computer when it last merged (an Undo there changes that). The computer's word counts;
    /// this is what Settings shows while it can't be asked.
    struct LastCombined: Codable, Hashable, Sendable {
        var at: Date
        var importID: String
        var install: String
    }

    /// Decision 0085: keep chatting on this iPhone while this computer is away. The switch; the Connection card's offer answered; Wait pressed during this
    /// time away; the away space (its core's folder, its page's storage), made when it's first needed; this time away's chat and when it began; and what
    /// the computer's page last said of it (a Mac or not, asleep or out of reach, its agent's name).
    struct Away: Codable, Hashable, Sendable {
        var on = false
        var offered: Bool?
        var waiting: Bool?
        var space: UUID?
        var chat: Int?
        var since: Date?
        var mac: Bool?
        var asleep: Bool?
        var agent: String?
        /// Decision 0085 (14b): the away space being added to its computer: its import there, and its reminders held on this iPhone for it.
        var importing: Importing?

        struct Importing: Codable, Hashable, Sendable {
            var id: String
            var held: [String]?
            var upcoming: [String]?
            /// Decision 0117 (4d; builds with OX_COMBINE_DIFFERENCE): the space keeps only what didn't reach the computer. `phase`: `sending` until the
            /// computer's receipt is in hand, then `tidying`; `sent`: what the package held, each item's source with its version there; `items`: the
            /// receipt's word on each (what's left with why: a to-do left for a full store gets its reminder back, one left as too long keeps it held, as
            /// the computer's own reminds); `tidied` and `kept`: the tidying's answers so far (gone from the space, or changed since and staying). None of
            /// them on an import begun by an older build, whose space is emptied as before.
            var phase: Phase?
            var sent: [Sent]?
            var items: Items?
            var tidied: [String]?
            var kept: [String]?

            enum Phase: String, Codable, Sendable { case sending, tidying }
            struct Sent: Codable, Hashable, Sendable { var source: String; var version: String; var completed: Bool? }
            struct Items: Codable, Hashable, Sendable { var brought: [String]; var already: [String]; var left: [Left] }
            struct Left: Codable, Hashable, Sendable { var source: String; var why: String }
        }
    }

    struct PermissionCheck: Codable, Hashable, Sendable {
        let requestId: UUID
        let expectedRevision: Int
        let connection, device: String
        let epoch: Int
    }

    nonisolated struct ChatScope: Codable, Hashable, Sendable {
        let profile, device: String
        let epoch: Int
    }

    struct GoalDisplay: Codable, Hashable, Sendable {
        var subtitles = true
        var automatic = false
    }

    let id: UUID
    var name: String
    var origin: URL
    var kind: Kind
    var connectionID: String?
    var permissionCheck: PermissionCheck?
    var savedChatScope: ChatScope?
    var goalDisplay: GoalDisplay?
    #if os(macOS)
    var nativeMainConnection: String?
    #endif
    var caFingerprint: String?
    var addedAt: Date
    var putAway: PutAway?
    var combined: Combined?
    /// Decision 0105 (step 4, 4a-2): the combines before `combined` that can still be undone (This iPhone combined into a computer again within 7 days),
    /// each watched as `combined` is: an Undo of one gives its reminders back too.
    var earlier: [Combined]?
    var joined: Joined?
    var lastCombined: LastCombined?
    var away: Away?

    var address: String {
        guard let host = origin.host else { return origin.absoluteString }
        return origin.port.map { "\(host):\($0)" } ?? host
    }

    var home: URL { origin.appending(path: "/") }

    func sameWorkspace(as other: HostRecord) -> Bool {
        id == other.id && origin == other.origin && kind == other.kind &&
            caFingerprint == other.caFingerprint && connectionID == other.connectionID
    }

    /// This iPhone's pages are on the app's own scheme; a computer's, on its origin.
    func owns(_ url: URL) -> Bool {
        if kind == .thisIPhone { return url.scheme?.lowercased() == "openox-local" && url.host(percentEncoded: false) == "app" }
        if kind == .away { return url.scheme?.lowercased() == "openox-local" && url.host(percentEncoded: false) == origin.host(percentEncoded: false) }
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
