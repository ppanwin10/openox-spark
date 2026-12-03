import CryptoKit
import Foundation
import Security
import WebKit

nonisolated enum HostTrust {
    static func response(to challenge: URLAuthenticationChallenge, origin: URL, fingerprint: String?)
        -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust, let fingerprint,
              challenge.protectionSpace.host.lowercased() == origin.host(percentEncoded: false)?.lowercased(),
              challenge.protectionSpace.port == (origin.port ?? 443) else {
            return (.performDefaultHandling, nil)
        }
        guard let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let anchor = chain.first(where: { digest(of: $0) == fingerprint }),
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, challenge.protectionSpace.host as CFString)) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else { return (.cancelAuthenticationChallenge, nil) }
        return (.useCredential, URLCredential(trust: trust))
    }

    private static func digest(of certificate: SecCertificate) -> String {
        SHA256.hash(data: SecCertificateCopyData(certificate) as Data).map { String(format: "%02x", $0) }.joined()
    }
}

nonisolated struct HostSession: Decodable, Sendable {
    struct Descriptor: Decodable, Sendable {
        let id: String
        let version: String
        let connectionId: String
    }

    let paired: Bool
    let host: Descriptor
    let localEntry: Bool?
}

nonisolated enum HostProbeError: LocalizedError {
    case unreachable(String), incompatible, wrongHost, certificate

    var errorDescription: String? {
        switch self {
        case .unreachable(let reason): reason
        case .incompatible: String(localized: "This address answered, but not as an OpenOx Host. Check the address.")
        case .wrongHost: String(localized: "This address answered as a different Host. Get a fresh pairing code from the Host you want.")
        case .certificate: String(localized: "The Host's certificate couldn't be verified. Get a fresh invitation from the Host.")
        }
    }
}

nonisolated enum HostProbe {
    static func session(origin: URL, cookies: [HTTPCookie] = [], connectionID: String? = nil, caFingerprint: String? = nil) async throws -> HostSession {
        let delegate = ProbeDelegate(origin: origin, fingerprint: caFingerprint)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5
        configuration.timeoutIntervalForResource = 8
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: origin.appending(path: "api/session"), cachePolicy: .reloadIgnoringLocalCacheData)
        for (field, value) in HTTPCookie.requestHeaderFields(with: cookies) { request.setValue(value, forHTTPHeaderField: field) }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch {
            if delegate.rejected { throw HostProbeError.certificate }
            if let failure = error as? URLError, [.serverCertificateUntrusted, .serverCertificateHasUnknownRoot,
                .serverCertificateHasBadDate, .serverCertificateNotYetValid, .secureConnectionFailed].contains(failure.code) {
                throw HostProbeError.certificate
            }
            throw HostProbeError.unreachable(reachability(error))
        }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let result = try? JSONDecoder().decode(HostSession.self, from: data) else { throw HostProbeError.incompatible }
        if let connectionID, result.host.connectionId != connectionID { throw HostProbeError.wrongHost }
        return result
    }

    static func reachability(_ error: any Error) -> String {
        switch (error as? URLError)?.code {
        case .timedOut: String(localized: "The Host didn't answer in time. Check that it's running and that this device can reach it.")
        case .cannotFindHost, .dnsLookupFailed: String(localized: "This address couldn't be found.")
        case .cannotConnectToHost: String(localized: "Nothing is answering at this address. Check that the Host is running.")
        case .notConnectedToInternet, .networkConnectionLost: String(localized: "This device is offline.")
        default: error.localizedDescription
        }
    }
}

/// What this device needs in order to reach a Host's address, so an unreachable Host comes with the right fix (decision 0047).
nonisolated enum HostRoute: Equatable {
    case tailnet, home, other

    init(_ origin: URL) {
        let host = origin.host(percentEncoded: false)?.lowercased() ?? ""
        let octets = host.split(separator: ".").map { Int($0) }
        let ip = octets.count == 4 && octets.allSatisfy { ($0 ?? -1) >= 0 && ($0 ?? 256) <= 255 } ? octets.compactMap { $0 } : []
        let (a, b) = ip.isEmpty ? (-1, -1) : (ip[0], ip[1])
        if host.hasSuffix(".ts.net") || (a == 100 && (64...127).contains(b)) { self = .tailnet }
        else if host.hasSuffix(".local") || a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 169 && b == 254) { self = .home }
        else { self = .other }
    }

    var symbol: String {
        switch self {
        case .tailnet: "point.3.connected.trianglepath.dotted"
        case .home: "wifi"
        case .other: "desktopcomputer"
        }
    }

    var title: String {
        #if os(iOS)
        switch self {
        case .tailnet: return String(localized: "Turn on Tailscale on this iPhone")
        case .home: return String(localized: "Join the same Wi-Fi")
        case .other: return String(localized: "Check the computer")
        }
        #else
        switch self {
        case .tailnet: return String(localized: "Turn on Tailscale on this Mac")
        case .home: return String(localized: "Join the same network")
        case .other: return String(localized: "Check the computer")
        }
        #endif
    }

    var help: String {
        #if os(iOS)
        switch self {
        case .tailnet: return String(localized: "Open Tailscale, make sure it's connected, and use the same account as the computer running OpenOx.")
        case .home: return String(localized: "Connect this iPhone to the same Wi-Fi as the computer running OpenOx. Away from home, use Tailscale instead.")
        case .other: return String(localized: "Make sure the computer running OpenOx is awake and the Host is running.")
        }
        #else
        switch self {
        case .tailnet: return String(localized: "Open Tailscale, make sure it's connected, and use the same account as the computer running OpenOx.")
        case .home: return String(localized: "Connect this Mac to the same network as the computer running OpenOx. Away from home, use Tailscale instead.")
        case .other: return String(localized: "Make sure the computer running OpenOx is awake and the Host is running.")
        }
        #endif
    }

    /// Where to get Tailscale on this device, offered with the Tailscale help.
    var getTailscale: URL? {
        guard self == .tailnet else { return nil }
        #if os(iOS)
        return URL(string: "https://apps.apple.com/app/tailscale/id1470499037")
        #else
        return URL(string: "https://tailscale.com/download/mac")
        #endif
    }
}

nonisolated private final class ProbeDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let origin: URL
    let fingerprint: String?
    private let lock = NSLock()
    private var rejectedTrust = false

    var rejected: Bool { lock.withLock { rejectedTrust } }

    init(origin: URL, fingerprint: String?) {
        self.origin = origin
        self.fingerprint = fingerprint
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let result = HostTrust.response(to: challenge, origin: origin, fingerprint: fingerprint)
        if result.0 == .cancelAuthenticationChallenge { lock.withLock { rejectedTrust = true } }
        completionHandler(result.0, result.1)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum WebsiteData {
    private static var stores: [UUID: WKWebsiteDataStore] = [:]

    static func store(for id: UUID) -> WKWebsiteDataStore {
        if let existing = stores[id] { return existing }
        let store = WKWebsiteDataStore(forIdentifier: id)
        stores[id] = store
        return store
    }

    static func cookies(for host: HostRecord) async -> [HTTPCookie] {
        let name = host.origin.host(percentEncoded: false)?.lowercased() ?? ""
        let all = await store(for: host.id).httpCookieStore.allCookies()
        return all.filter { $0.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == name }
    }

    static func remove(_ id: UUID) async {
        stores[id] = nil
        try? await WKWebsiteDataStore.remove(forIdentifier: id)
    }
}
