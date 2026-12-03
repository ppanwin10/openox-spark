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

    let origin: URL
    let code: String?
    let connectionID: String?
    let caFingerprint: String?

    init(text: String) throws {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(" ") else { throw Problem.notInvitation }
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
