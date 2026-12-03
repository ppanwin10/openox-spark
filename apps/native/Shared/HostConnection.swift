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
        case .cannotFindHost, .dnsLookupFailed: String(localized: "This address couldn't be found. If it's a Tailscale address, check that Tailscale is on.")
        case .cannotConnectToHost: String(localized: "Nothing is answering at this address. Check that the Host is running.")
        case .notConnectedToInternet, .networkConnectionLost: String(localized: "This device is offline.")
        default: error.localizedDescription
        }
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
