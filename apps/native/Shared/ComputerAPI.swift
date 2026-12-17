// Decision 0083 (part 2): requests to a computer's Host from the app itself, with this device's sign-in (the cookies of that Host's workspace) and its
// pinned certificate, as the app's checks do. No Origin header is sent, so the Host takes it as its own page's request.
import Foundation

nonisolated struct ComputerAPI: Sendable {
    /// A refusal from the Host (`{error, code}`), or no answer at all (`reach`), which the flow shows as a pause with its cause.
    struct Failure: LocalizedError, Sendable {
        let status: Int
        let code: String?
        let message: String
        let reach: URLError.Code?
        var errorDescription: String? { message }
        /// No answer, or only a proxy's in front of a Host that isn't up (Tailscale Serve while it restarts), as round 9 counts them.
        var unreachable: Bool { [0, 502, 503, 504].contains(status) }
    }

    let origin: URL
    let cookies: [HTTPCookie]
    let caFingerprint: String?

    static func of(_ host: HostRecord) async -> ComputerAPI {
        ComputerAPI(origin: host.origin, cookies: await WebsiteData.cookies(for: host, load: true), caFingerprint: host.caFingerprint)
    }

    /// One path segment, as the Host reads it back (`decodeURIComponent`).
    static func segment(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~:")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    func request(_ method: String, _ path: String, json: Any? = nil, body: Data? = nil, contentType: String? = nil, timeout: TimeInterval = 30,
                 contentEpoch: Int? = nil) async throws -> Data {
        let delegate = ProbeDelegate(origin: origin, fingerprint: caFingerprint)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout * 4
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL else { throw Failure(status: 400, code: nil, message: "bad path", reach: nil) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method
        if let contentEpoch { request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch") }
        for (field, value) in HTTPCookie.requestHeaderFields(with: cookies) { request.setValue(value, forHTTPHeaderField: field) }
        if let json {
            request.httpBody = try JSONSerialization.data(withJSONObject: json)
            request.setValue("application/json", forHTTPHeaderField: "content-type")
        } else if let body {
            request.httpBody = body
            request.setValue(contentType ?? "application/octet-stream", forHTTPHeaderField: "content-type")
        }
        let data: Data, response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch { throw Failure(status: 0, code: nil, message: HostProbe.reachability(error), reach: (error as? URLError)?.code ?? .unknown) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw Failure(status: status, code: answer?["code"] as? String, message: answer?["error"] as? String ?? "HTTP \(status)", reach: nil)
        }
        return data
    }

    func object(_ method: String, _ path: String, json: Any? = nil, timeout: TimeInterval = 30) async throws -> [String: Any] {
        let data = try await request(method, path, json: json, timeout: timeout)
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
}
