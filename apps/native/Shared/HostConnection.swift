import CryptoKit
import Foundation
import OSLog
import Security
import WebKit
#if canImport(UIKit)
import UIKit
#endif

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
    struct Device: Decodable, Sendable { let id: String }
    struct Descriptor: Decodable, Sendable {
        let id: String
        let version: String
        let connectionId: String
    }

    let paired: Bool
    let device: Device?
    let host: Descriptor
    let localEntry: Bool?
    let hostConsole: Bool?
}

nonisolated enum HostProbeError: LocalizedError {
    /// The reason, and the network error behind it so the person gets the steps that fix it (ReachProblem).
    case unreachable(String, URLError.Code?), incompatible, wrongHost, certificate
    /// The computer answered for OpenOx, which isn't up (Tailscale's 502 while the Host starts).
    case notReady

    var errorDescription: String? {
        switch self {
        case .unreachable(let reason, _): reason
        case .incompatible: String(localized: "This address answered, but not as an OpenOx Host. Check the address.")
        case .notReady: String(localized: "Your computer answered, but OpenOx on it isn't ready yet.")
        case .wrongHost: String(localized: "This address answered as a different Host. Get a fresh pairing code from the Host you want.")
        case .certificate: String(localized: "The Host's certificate couldn't be verified. Get a fresh invitation from the Host.")
        }
    }
}

nonisolated enum HostProbe {
    /// Decision 0294: a connection that says nothing isn't waited for. Another starts beside it after 2.5 seconds, and the first answer counts. Anything definite
    /// (nothing listens there, another Host, a certificate that isn't its own) is said at once.
    static func soonest(origin: URL, cookies: [HTTPCookie], connectionID: String?, caFingerprint: String?, tries: Int) async throws -> HostSession {
        try await withThrowingTaskGroup(of: Result<HostSession, any Error>.self) { group in
            defer { group.cancelAll() }
            for start in [0, 2.5] {
                group.addTask {
                    try await Task.sleep(for: .seconds(start))
                    do { return .success(try await session(origin: origin, cookies: cookies, connectionID: connectionID, caFingerprint: caFingerprint, tries: tries, cutOff: true)) }
                    catch { return .failure(error) }
                }
            }
            var silence: any Error = URLError(.timedOut)
            for try await result in group {
                switch result {
                case .success(let session): return session
                case .failure(let error):
                    guard case HostProbeError.unreachable(_, let code) = error, [.timedOut, .networkConnectionLost, .secureConnectionFailed].contains(code) else { throw error }
                    silence = error
                }
            }
            throw silence
        }
    }

    /// `tries`: how many went before; each waits a little longer, for a connection that is slow to come up. `cutOff`: a secure connection that ended while it was
    /// being made says nothing about the certificate.
    static func session(origin: URL, cookies: [HTTPCookie] = [], connectionID: String? = nil, caFingerprint: String? = nil, tries: Int = 0, cutOff: Bool = false) async throws -> HostSession {
        let delegate = ProbeDelegate(origin: origin, fingerprint: caFingerprint)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 5 + Double(min(tries, 4)) * 2
        configuration.timeoutIntervalForResource = 8 + Double(min(tries, 4)) * 3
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
            if let failure = error as? URLError, !cutOff || failure.code != .secureConnectionFailed, [.serverCertificateUntrusted, .serverCertificateHasUnknownRoot,
                .serverCertificateHasBadDate, .serverCertificateNotYetValid, .secureConnectionFailed].contains(failure.code) {
                throw HostProbeError.certificate
            }
            throw HostProbeError.unreachable(reachability(error), (error as? URLError)?.code)
        }
        let status = (response as? HTTPURLResponse)?.statusCode
        if let status, [502, 503, 504].contains(status) { throw HostProbeError.notReady }
        guard status == 200, let result = try? JSONDecoder().decode(HostSession.self, from: data) else { throw HostProbeError.incompatible }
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
}

/// Decision 0047, made explicit (owner, 12-03: "it should tell user the explicitly steps on the fix"): why this device can't reach a Host, chosen
/// by the network error and by how its address is reached, with numbered steps and the button each step needs.
struct ReachProblem: Equatable {
    enum Kind: Equatable { case offline, tailnet, home, notRunning, address, starting }
    struct Step: Equatable {
        let text: String
        var link: Link? = nil
    }
    struct Link: Equatable {
        let title: String
        let url: URL
    }

    let kind: Kind
    /// The address as the person would recognise it, shown under the steps.
    let address: String

    /// Errors that mean the address couldn't be reached; anything else keeps its own message.
    static let reachability: Set<URLError.Code> = [.timedOut, .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .networkConnectionLost,
                                                          .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff]

    init(code: URLError.Code?, origin: URL) {
        let host = origin.host(percentEncoded: false) ?? origin.absoluteString
        address = origin.port.map { "\(host):\($0)" } ?? host
        switch code {
        case .notConnectedToInternet?, .dataNotAllowed?, .internationalRoamingOff?: kind = .offline
        // The address answered but nothing listens there: OpenOx is closed or its Host stopped.
        case .cannotConnectToHost?: kind = .notRunning
        default:
            switch HostRoute(origin) {
            case .tailnet: kind = .tailnet
            case .home: kind = .home
            case .other: kind = code == .cannotFindHost || code == .dnsLookupFailed ? .address : .notRunning
            }
        }
    }

    init(_ kind: Kind, origin: URL) {
        let host = origin.host(percentEncoded: false) ?? origin.absoluteString
        address = origin.port.map { "\(host):\($0)" } ?? host
        self.kind = kind
    }

    static func from(_ error: any Error, origin: URL) -> ReachProblem? {
        let error = error as NSError
        guard error.domain == NSURLErrorDomain, reachability.contains(URLError.Code(rawValue: error.code)) else { return nil }
        return ReachProblem(code: URLError.Code(rawValue: error.code), origin: origin)
    }

    #if os(iOS)
    private static var device: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }
    private static let retry = String(localized: "Tap Try Again.")
    #else
    private static let device = "Mac"
    private static let retry = String(localized: "Click Try Again.")
    #endif

    var symbol: String {
        switch kind {
        case .offline: "wifi.slash"
        case .tailnet: "point.3.connected.trianglepath.dotted"
        case .home: "wifi"
        case .notRunning, .starting: "desktopcomputer"
        case .address: "questionmark.circle"
        }
    }

    var title: String {
        let device = Self.device
        return switch kind {
        case .offline: String(localized: "This \(device) is offline")
        case .tailnet: String(localized: "Turn on Tailscale on this \(device)")
        case .home: String(localized: "Join the same Wi-Fi as your computer")
        case .notRunning: String(localized: "Start OpenOx on your computer")
        case .address: String(localized: "This address can't be found")
        case .starting: String(localized: "OpenOx isn't ready on your computer")
        }
    }

    var reason: String {
        let device = Self.device
        return switch kind {
        case .offline: String(localized: "OpenOx needs a network connection to reach your computer.")
        case .tailnet: String(localized: "Your computer is shared on your private Tailscale network. This \(device) can reach it only while Tailscale is connected.")
        case .home: String(localized: "This address works only on the same Wi-Fi network as your computer.")
        case .notRunning: String(localized: "Your computer didn't answer. OpenOx may be closed, or the computer may be asleep.")
        case .address: String(localized: "This \(device) couldn't find \(address).")
        case .starting: String(localized: "Your computer is on and answered. OpenOx on it is starting, updating or closed.")
        }
    }

    var steps: [Step] {
        let device = Self.device
        switch kind {
        case .offline:
            #if os(iOS)
            return [Step(text: String(localized: "Turn off Airplane Mode and connect to Wi-Fi or cellular data.")), Step(text: Self.retry)]
            #else
            return [Step(text: String(localized: "Connect this Mac to Wi-Fi or another network.")), Step(text: Self.retry)]
            #endif
        case .tailnet:
            #if os(iOS)
            return [Step(text: String(localized: "If Tailscale isn't on this \(device) yet, get it from the App Store."),
                         link: Link(title: String(localized: "Get Tailscale"), url: URL(string: "https://apps.apple.com/app/tailscale/id1470499037")!)),
                    Step(text: String(localized: "Open Tailscale and sign in with the same account you use on your computer.")),
                    Step(text: String(localized: "Turn on the switch at the top so it says Connected. If it already says Connected, turn it off and on again.")),
                    Step(text: String(localized: "Come back here and tap Try Again."))]
            #else
            return [Step(text: String(localized: "If Tailscale isn't on this Mac yet, download it."),
                         link: Link(title: String(localized: "Get Tailscale"), url: URL(string: "https://tailscale.com/download/mac")!)),
                    Step(text: String(localized: "Open Tailscale and sign in with the same account you use on your computer.")),
                    Step(text: String(localized: "In the Tailscale menu, choose Connect. If it's already connected, disconnect and connect again.")),
                    Step(text: String(localized: "Come back here and click Try Again."))]
            #endif
        case .home:
            return [Step(text: String(localized: "Connect this \(device) to the same Wi-Fi as your computer.")),
                    Step(text: String(localized: "Make sure your computer is awake and OpenOx is running on it.")), Step(text: Self.retry)]
        case .notRunning:
            return [Step(text: String(localized: "Wake your computer and open the OpenOx app on it.")),
                    Step(text: String(localized: "If OpenOx says the Host is stopped, choose Start Host on This Mac.")), Step(text: Self.retry)]
        case .starting:
            return [Step(text: String(localized: "Give it half a minute after an update or a restart.")),
                    Step(text: String(localized: "If it takes longer, open the OpenOx app on your computer.")), Step(text: Self.retry)]
        case .address:
            return [Step(text: String(localized: "Check that your computer is on and connected to the internet.")),
                    Step(text: String(localized: "If the computer's address changed, open OpenOx on it, choose Host › Pair a Phone…, and pair this \(device) again.")),
                    Step(text: Self.retry)]
        }
    }

    /// What else to check once the steps are done.
    var note: String? {
        let device = Self.device
        return switch kind {
        case .tailnet: String(localized: "Still can't connect? Wake your computer and make sure OpenOx is running on it.")
        case .home: String(localized: "Away from home, use Tailscale instead: set it up on your computer and this \(device).")
        default: nil
        }
    }
}

/// Trusts the Host as the web view does (its pinned CA, if any) and follows no redirects.
nonisolated final class ProbeDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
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

    /// `bytes(for:)` (the saved page's fetch, decision 0081) asks the task, not the session, about the server's certificate; without this, a computer with
    /// its own certificate never had its page saved.
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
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
        #if DEBUG && os(macOS)
        if UserDefaults.standard.bool(forKey: "OpenOxAutomation"), UserDefaults.standard.bool(forKey: "EphemeralWorkspace"),
           UserDefaults.standard.string(forKey: "StateDirectory") != nil {
            let store = WKWebsiteDataStore.nonPersistent()
            stores[id] = store
            return store
        }
        #endif
        let store = WKWebsiteDataStore(forIdentifier: id)
        stores[id] = store
        return store
    }

    /// `load`: also when no page has used this Host's store since launch. Such a store answers empty until WebKit has loaded it, and reading its records
    /// loads it (decision 0083: joining a computer from This iPhone's Settings, or continuing after a relaunch). The other callers keep what they had.
    static func cookies(for host: HostRecord, load: Bool = false) async -> [HTTPCookie] {
        let name = host.origin.host(percentEncoded: false)?.lowercased() ?? ""
        let store = store(for: host.id)
        var all = await store.httpCookieStore.allCookies()
        if load, all.isEmpty {
            _ = await store.dataRecords(ofTypes: [WKWebsiteDataTypeCookies])
            all = await store.httpCookieStore.allCookies()
        }
        return all.filter { $0.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == name }
    }

    /// Decision 0294: what a Host's page loads next goes over new connections. WebKit keeps the ones it has for as long as their storage is in use, and one that died
    /// without a word (another network, a computer that slept) is used again for 15 seconds or more. So the storage is let go, once no page uses it, and opened again:
    /// the sign-in, the copy and the queue stay in it. When something still uses it after `limit` seconds, the connections stay too.
    static func renewConnections(for id: UUID, limit: Double = 1) async {
        weak let old = stores[id]
        guard old?.isPersistent == true else { return }
        for _ in 0..<Int(limit * 50) {
            stores[id] = nil
            if old == nil { return }
            try? await Task.sleep(for: .milliseconds(20))
        }
        Log.workspace.warning("web storage still in use; its connections stay")
    }

    static func remove(_ id: UUID) async {
        stores[id] = nil
        try? await WKWebsiteDataStore.remove(forIdentifier: id)
    }
}
