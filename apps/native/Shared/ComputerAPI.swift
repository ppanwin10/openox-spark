// Decision 0083 (part 2): requests to a computer's Host from the app itself, with this device's sign-in (the cookies of that Host's workspace) and its
// pinned certificate, as the app's checks do. No Origin header is sent, so the Host takes it as its own page's request.
import Foundation
import os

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

    private func configuration(timeout: TimeInterval, resource: TimeInterval) -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = resource
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        return configuration
    }

    private func session(timeout: TimeInterval, resource: TimeInterval) -> URLSession {
        let delegate = ProbeDelegate(origin: origin, fingerprint: caFingerprint)
        return URLSession(configuration: configuration(timeout: timeout, resource: resource), delegate: delegate, delegateQueue: nil)
    }

    private func authorized(_ method: String, _ path: String) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL, HostAddress.sameOrigin(url, origin) else {
            throw Failure(status: 400, code: nil, message: "bad path", reach: nil)
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method
        for (field, value) in HTTPCookie.requestHeaderFields(with: cookies) { request.setValue(value, forHTTPHeaderField: field) }
        return request
    }

    struct Event: Sendable {
        let name: String
        let conversationID: Int?
    }

    func events() throws -> AsyncThrowingStream<Event, any Error> {
        struct Conversation: Decodable { let id, conversationId: Int? }
        let request = try authorized("GET", "/api/events")
        return AsyncThrowingStream(bufferingPolicy: .bufferingNewest(64)) { stream in
            let task = Task {
                let connection = session(timeout: 50, resource: 86_400)
                defer { connection.invalidateAndCancel() }
                do {
                    let (bytes, response) = try await connection.bytes(for: request)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard status == 200, response.mimeType == "text/event-stream" else {
                        throw Failure(status: status, code: nil, message: "HTTP \(status)", reach: nil)
                    }
                    var event: String?
                    for try await line in bytes.lines {
                        try Task.checkCancellation()
                        if line.hasPrefix("event: ") {
                            event = String(line.dropFirst(7))
                        } else if let name = event, line.hasPrefix("data: ") {
                            event = nil
                            guard name != "ping", name != "stream" else { continue }
                            let chat = ["conversation", "commands"].contains(name) ? try JSONDecoder().decode(Conversation.self, from: Data(line.dropFirst(6).utf8)) : nil
                            stream.yield(Event(name: name, conversationID: chat?.id ?? chat?.conversationId))
                        }
                    }
                    stream.finish()
                } catch { stream.finish(throwing: error) }
            }
            stream.onTermination = { _ in task.cancel() }
        }
    }

    func request(_ method: String, _ path: String, json: Any? = nil, body: Data? = nil, file: URL? = nil, contentType: String? = nil, timeout: TimeInterval = 30,
                 contentEpoch: Int? = nil, idempotencyKey: UUID? = nil, screen: (viewer: String, locked: Bool)? = nil) async throws -> Data {
        let session = session(timeout: timeout, resource: timeout * 4)
        defer { session.finishTasksAndInvalidate() }
        var request = try authorized(method, path)
        if let screen {
            guard path.hasPrefix("/api/computer/screen/") || (method == "POST" && path == "/api/talk" && !screen.locked),
                  let address = HostAddress.origin(of: origin),
                  address.scheme == "https" || HostAddress.isLoopback(address) else { throw HostProbeError.wrongHost }
            request.setValue(address.absoluteString, forHTTPHeaderField: "Origin")
            request.setValue(screen.viewer, forHTTPHeaderField: "X-OpenOx-Viewer")
            request.setValue(String(screen.locked), forHTTPHeaderField: "X-OpenOx-Locked")
        }
        if let idempotencyKey { request.setValue(idempotencyKey.uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key") }
        if let contentEpoch {
            request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
            if method == "GET" { request.setValue("page", forHTTPHeaderField: "X-OpenOx-View") }
        }
        if file != nil {
            request.setValue(contentType ?? "application/octet-stream", forHTTPHeaderField: "content-type")
        } else if let json {
            request.httpBody = try JSONSerialization.data(withJSONObject: json)
            request.setValue("application/json", forHTTPHeaderField: "content-type")
        } else if let body {
            request.httpBody = body
            request.setValue(contentType ?? "application/octet-stream", forHTTPHeaderField: "content-type")
        }
        let data: Data, response: URLResponse
        do {
            if let file { (data, response) = try await session.upload(for: request, fromFile: file) }
            else { (data, response) = try await session.data(for: request) }
        }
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

    func contents(of path: String, limit: Int, contentEpoch: Int) async throws -> Data {
        try await boundedRead("/api/files/content?path=" + Self.segment(path), limit: limit, contentEpoch: contentEpoch)
    }

    func mediaContents(_ path: String, searchTarget: UUID?, limit: Int, contentEpoch: Int) async throws -> Data {
        if let searchTarget { return try await searchContents(searchTarget, limit: limit, contentEpoch: contentEpoch) }
        return try await readMedia("/api/files/content?path=" + Self.segment(path), limit: limit, contentEpoch: contentEpoch)
    }

    func searchContents(_ id: UUID, limit: Int, contentEpoch: Int) async throws -> Data {
        try await readMedia("/api/search/targets/\(id.uuidString.lowercased())/content", limit: limit, contentEpoch: contentEpoch)
    }

    private func readMedia(_ route: String, limit: Int, contentEpoch: Int) async throws -> Data {
        var request = try authorized("GET", route)
        request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
        request.setValue("page", forHTTPHeaderField: "X-OpenOx-View")
        return try await mediaData(request, limit: limit).0
    }

    func reading(_ body: Data, limit: Int, contentEpoch: Int, sample: Bool = false) async throws -> (Data, HTTPURLResponse) {
        var request = try authorized("POST", sample ? "/api/media/voices/preview" : "/api/media/reading")
        request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return try await mediaData(request, limit: limit, timeout: 300)
    }

    private func mediaData(_ request: URLRequest, limit: Int, timeout: TimeInterval = 15) async throws -> (Data, HTTPURLResponse) {
        let (stream, output) = AsyncThrowingStream<Data, any Error>.makeStream()
        let receiver = MediaReceiver(limit: limit, output: output, trust: ProbeDelegate(origin: origin, fingerprint: caFingerprint))
        let connection = URLSession(configuration: configuration(timeout: timeout, resource: max(60, timeout)), delegate: receiver, delegateQueue: nil)
        defer { connection.invalidateAndCancel() }
        let task = connection.dataTask(with: request)
        try Task.checkCancellation()
        task.resume()
        var data = Data()
        for try await chunk in stream {
            try Task.checkCancellation()
            data.append(chunk)
        }
        try Task.checkCancellation()
        guard let response = task.response as? HTTPURLResponse, response.expectedContentLength < 0 || data.count == response.expectedContentLength else {
            throw URLError(.badServerResponse)
        }
        return (data, response)
    }

    private final class MediaReceiver: NSObject, URLSessionDataDelegate, Sendable {
        private let remaining: OSAllocatedUnfairLock<Int>
        private let output: AsyncThrowingStream<Data, any Error>.Continuation
        private let trust: ProbeDelegate

        init(limit: Int, output: AsyncThrowingStream<Data, any Error>.Continuation, trust: ProbeDelegate) {
            self.remaining = OSAllocatedUnfairLock(initialState: limit)
            self.output = output
            self.trust = trust
        }

        func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            trust.urlSession(session, didReceive: challenge, completionHandler: completionHandler)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            trust.urlSession(session, task: task, didReceive: challenge, completionHandler: completionHandler)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            trust.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request, completionHandler: completionHandler)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse) async -> URLSession.ResponseDisposition {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200 else {
                output.finish(throwing: Failure(status: status, code: nil, message: "HTTP \(status)", reach: nil))
                return .cancel
            }
            guard response.expectedContentLength <= remaining.withLock({ $0 }) else {
                output.finish(throwing: URLError(.dataLengthExceedsMaximum))
                return .cancel
            }
            return .allow
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            let fits = remaining.withLock { remaining in
                guard data.count <= remaining else { return false }
                remaining -= data.count
                return true
            }
            guard fits else {
                output.finish(throwing: URLError(.dataLengthExceedsMaximum))
                dataTask.cancel()
                return
            }
            output.yield(data)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
            output.finish(throwing: error)
        }
    }

    private func reading(_ path: String, contentEpoch: Int) throws -> URLRequest {
        var request = try authorized("GET", path)
        request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
        request.setValue("page", forHTTPHeaderField: "X-OpenOx-View")
        return request
    }

    /// An HTML file with the policy that the Host has it run under.
    func framePage(_ path: String, contentEpoch: Int) async throws -> (page: Data, policy: String?) {
        let connection = session(timeout: 30, resource: 120)
        defer { connection.finishTasksAndInvalidate() }
        let (page, response) = try await connection.data(for: reading(path, contentEpoch: contentEpoch))
        let answer = response as? HTTPURLResponse
        guard answer?.statusCode == 200 else { throw Failure(status: answer?.statusCode ?? 0, code: nil, message: "No page", reach: nil) }
        return (page, answer?.value(forHTTPHeaderField: "Content-Security-Policy"))
    }

    func part(_ path: String, from start: Int64, count: Int, contentEpoch: Int) async throws -> (data: Data, total: Int64, type: String?) {
        var request = try reading(path, contentEpoch: contentEpoch)
        request.setValue("bytes=\(start)-\(start + Int64(count) - 1)", forHTTPHeaderField: "Range")
        let connection = session(timeout: 30, resource: 120)
        defer { connection.finishTasksAndInvalidate() }
        let (data, response) = try await connection.data(for: request)
        guard let answer = response as? HTTPURLResponse, [200, 206].contains(answer.statusCode) else {
            throw Failure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, code: nil, message: "No part", reach: nil)
        }
        if answer.statusCode == 200 {
            guard start < data.count else { throw URLError(.badServerResponse) }
            return (data[Int(start)..<min(data.count, Int(start) + count)], Int64(data.count), answer.mimeType)
        }
        guard let whole = answer.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/").last.flatMap({ Int64($0) }) else { throw URLError(.badServerResponse) }
        return (data, whole, answer.mimeType)
    }

    func download(_ path: String, contentEpoch: Int) async throws -> URL {
        let connection = session(timeout: 30, resource: 86_400)
        defer { connection.finishTasksAndInvalidate() }
        let (file, response) = try await connection.download(for: reading(path, contentEpoch: contentEpoch))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            let answer = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any]
            try? FileManager.default.removeItem(at: file)
            throw Failure(status: status, code: answer?["code"] as? String, message: answer?["error"] as? String ?? "HTTP \(status)", reach: nil)
        }
        return file
    }

    func cardImage(_ url: URL, contentEpoch: Int) async throws -> Data {
        guard HostAddress.origin(of: url) != nil else { throw URLError(.badURL) }
        return try await boundedRead("/api/product-image?u=" + Self.segment(url.absoluteString), limit: 2 * 1024 * 1024, contentEpoch: contentEpoch)
    }

    func feedPicture(_ post: UUID, slot: String, ref: String, contentEpoch: Int) async throws -> Data {
        let path = "/api/feed/items/\(post.uuidString.lowercased())/pictures/" + Self.segment(slot)
        return try await boundedRead(path, limit: 8 * 1024 * 1024, contentEpoch: contentEpoch, picture: "\(ref).\(slot)")
    }

    func spaceIcon(_ space: UUID, revision: String, contentEpoch: Int) async throws -> Data {
        let id = space.uuidString.lowercased()
        return try await boundedRead("/api/spaces/\(id)/icon?v=\(Self.segment(revision))&native=1",
                                     limit: 64 * 1024, contentEpoch: contentEpoch, png: ("X-OpenOx-Space-Icon", "\(id).\(revision)"))
    }

    func agentPortrait(_ version: String, contentEpoch: Int) async throws -> Data {
        try await boundedRead("/api/identity/portrait?native=1&v=" + Self.segment(version),
                              limit: 768 * 1024, contentEpoch: contentEpoch, png: ("X-OpenOx-Agent-Portrait", version))
    }

    func browserThumbnail(_ path: String, epoch: Int) async throws -> Data {
        try await boundedRead("/api/" + path, limit: 2 * 1024 * 1024, contentEpoch: epoch)
    }

    private func boundedRead(_ path: String, limit: Int, contentEpoch: Int, picture: String? = nil, png: (header: String, version: String)? = nil) async throws -> Data {
        var request = try authorized("GET", path)
        if let picture { request.setValue(picture, forHTTPHeaderField: "X-OpenOx-Feed-Picture") }
        request.setValue(String(contentEpoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
        request.setValue("page", forHTTPHeaderField: "X-OpenOx-View")
        let connection = session(timeout: 15, resource: 60)
        defer { connection.invalidateAndCancel() }
        let (bytes, response) = try await connection.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw Failure(status: status, code: nil, message: "HTTP \(status)", reach: nil) }
        if let picture {
            guard (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-OpenOx-Feed-Picture") == picture,
                  response.mimeType == "image/png" || response.mimeType == "image/jpeg" else { throw URLError(.badServerResponse) }
        }
        if let png {
            guard (response as? HTTPURLResponse)?.value(forHTTPHeaderField: png.header) == png.version,
                  response.mimeType == "image/png" else { throw URLError(.badServerResponse) }
        }
        guard response.expectedContentLength <= limit else { throw URLError(.dataLengthExceedsMaximum) }
        var data = Data()
        data.reserveCapacity(max(0, Int(response.expectedContentLength)))
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        try Task.checkCancellation()
        guard response.expectedContentLength < 0 || data.count == response.expectedContentLength else { throw URLError(.badServerResponse) }
        return data
    }

    func screenEvents(phone: Bool, epoch: Int, receive: @Sendable (String, Data) async throws -> Bool) async throws {
        let path = "/api/computer/screen/stream?viewer=bound&width=1600&height=1000" + (phone ? "&control=ios" : "")
        try await frameEvents(path, epoch: epoch, receive: receive)
    }

    func frameEvents(_ path: String, epoch: Int, receive: @Sendable (String, Data) async throws -> Bool) async throws {
        guard let address = HostAddress.origin(of: origin), address.scheme == "https" || HostAddress.isLoopback(address) else {
            throw HostProbeError.wrongHost
        }
        var request = try authorized("GET", path)
        request.setValue(address.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue(String(epoch), forHTTPHeaderField: "X-OpenOx-Content-Epoch")
        let connection = session(timeout: 35, resource: 86_400)
        defer { connection.invalidateAndCancel() }
        try await withTaskCancellationHandler {
            let (stream, response) = try await connection.bytes(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200, response.mimeType == "text/event-stream" else {
                throw Failure(status: status, code: nil, message: "HTTP \(status)", reach: nil)
            }
            var event: String?
            for try await line in stream.lines {
                try Task.checkCancellation()
                if line.hasPrefix("event: ") { event = String(line.dropFirst(7)) }
                else if let name = event, line.hasPrefix("data: ") {
                    event = nil
                    guard line.utf8.count <= 12 * 1024 * 1024 else { throw URLError(.dataLengthExceedsMaximum) }
                    if try await !receive(name, Data(line.dropFirst(6).utf8)) { return }
                }
            }
            throw URLError(.networkConnectionLost)
        } onCancel: { connection.invalidateAndCancel() }
    }
}
