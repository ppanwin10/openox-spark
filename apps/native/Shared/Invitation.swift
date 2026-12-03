import Foundation

nonisolated struct Invitation: Equatable, Sendable {
    enum Problem: LocalizedError, Equatable {
        case notInvitation, insecure, code

        var errorDescription: String? {
            switch self {
            case .notInvitation: String(localized: "This isn't an OpenOx invitation. Show the pairing QR code from your Host's console or from Settings › Devices.")
            case .insecure: String(localized: "Use the Host's https:// address. Plain http:// works only for this device's own Host.")
            case .code: String(localized: "Pairing codes have 8 letters and numbers, like ABCD-EFGH.")
            }
        }
    }

    /// Decision 0051: the pairing QR opens this page. With the app, the link opens here (Universal Link); without it, the page explains
    /// how to get the app and reach the computer. The Host's own invitation rides in the fragment (`#u=…`), so the page's server never sees it.
    static let page = URL(string: "https://ppanwin10.github.io/openox/pair")!

    let origin: URL
    let code: String?
    let connectionID: String?
    let caFingerprint: String?

    init(text: String) throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(" ") else { throw Problem.notInvitation }
        if let inner = Self.unwrap(trimmed) { self = try Invitation(text: inner); return }
        let candidate = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard let url = URL(string: candidate), let origin = HostAddress.origin(of: url), url.query == nil,
              url.path.isEmpty || url.path == "/" else { throw Problem.notInvitation }
        guard origin.scheme == "https" || HostAddress.isLoopback(origin) else { throw Problem.insecure }
        self.origin = origin
        guard let fragment = url.fragment(percentEncoded: false), !fragment.isEmpty, fragment != "/" else {
            code = nil; connectionID = nil; caFingerprint = nil
            return
        }
        let pattern = #"^/pair/([A-Za-z0-9-]{4,16})(?:\?host=([A-Za-z0-9-]+)&ca=([a-f0-9]{64}))?$"#
        guard let match = fragment.wholeMatch(of: try! Regex(pattern)) else { throw Problem.notInvitation }
        code = match.output[1].substring.map { String($0).uppercased() }
        connectionID = match.output[2].substring.map(String.init)
        caFingerprint = match.output[3].substring.map(String.init)
    }

    /// The Host's invitation inside a pairing-page link, or inside the page's "Open in OpenOx" link (`openox-agent://pair#u=…`).
    private static func unwrap(_ text: String) -> String? {
        guard let url = URL(string: text), let fragment = url.fragment(percentEncoded: true) else { return nil }
        let fromPage = url.scheme == "https" && url.host() == page.host() && (url.path == page.path || url.path == page.path + "/")
        let fromButton = url.scheme == "openox-agent" && url.host() == "pair"
        guard fromPage || fromButton else { return nil }
        return URLComponents(string: "?" + fragment)?.queryItems?.first { $0.name == "u" }?.value
    }

    init(address: String, code rawCode: String) throws {
        let code = rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard code.range(of: #"^[A-Z0-9]{4}-?[A-Z0-9]{4}$"#, options: .regularExpression) != nil else { throw Problem.code }
        let host = try Invitation(text: address)
        guard host.code == nil else { self = host; return }
        origin = host.origin
        self.code = code
        connectionID = nil
        caFingerprint = nil
    }

    var pairingURL: URL {
        guard let code else { return origin.appending(path: "/") }
        var fragment = "/pair/\(code)"
        if let connectionID, let caFingerprint { fragment += "?host=\(connectionID)&ca=\(caFingerprint)" }
        var components = URLComponents(url: origin.appending(path: "/"), resolvingAgainstBaseURL: false)!
        components.fragment = fragment
        return components.url!
    }
}
