// Decision 0082: This iPhone, a Host inside the app. The core (the Host's own code, built for JavaScriptCore) answers /api on the app's scheme; the web
// workspace's build is served from the app. Behind OPENOX_PHONE_HOST, an app build setting (OXPhoneHost in Info.plist).
import Foundation
import JavaScriptCore
import OSLog
import WebKit

enum PhoneCoreError: LocalizedError {
    case missing, failed(String)
    var errorDescription: String? {
        switch self {
        case .missing: String(localized: "OpenOx on this iPhone isn't part of this build.")
        case .failed(let reason): String(localized: "OpenOx couldn't start on this iPhone: \(reason)")
        }
    }
}

final class PhoneCore {
    /// Decision 0085: the Host a core runs: This iPhone's own, or an away space (one per computer, by its id) that stands in for a computer while it's away.
    enum Space: Equatable { case thisIPhone, away(UUID) }

    static let shared = PhoneCore(space: .thisIPhone)
    static let scheme = "openox-local"
    static let origin = URL(string: "openox-local://app")!
    let space: Space
    private init(space: Space) { self.space = space }

    /// Decision 0085: an away space's core, made once per space (opened only when it's started).
    private static var aways: [UUID: PhoneCore] = [:]
    static func away(_ id: UUID) -> PhoneCore {
        if let core = aways[id] { return core }
        let core = PhoneCore(space: .away(id))
        aways[id] = core
        return core
    }
    /// The core a page on the app's scheme belongs to: `app` is This iPhone's; `away-<id>` an away space's (only one the app has made).
    static func core(for url: URL) -> PhoneCore? {
        guard let host = url.host(percentEncoded: false) else { return nil }
        if host == "app" { return shared }
        guard host.hasPrefix("away-"), let id = UUID(uuidString: String(host.dropFirst(5))) else { return nil }
        return aways[id]
    }
    static func awayOrigin(_ id: UUID) -> URL { URL(string: "openox-local://away-\(id.uuidString.lowercased())")! }
    static var awayRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: Bundle.main.bundleIdentifier ?? "com.openox.agent").appending(path: "Away", directoryHint: .isDirectory)
    }
    /// This core's folder, address, Host id and the Keychain name of its device token.
    var folder: URL { if case .away(let id) = space { Self.awayRoot.appending(path: id.uuidString.lowercased(), directoryHint: .isDirectory) } else { Self.data } }
    var origin: URL { if case .away(let id) = space { Self.awayOrigin(id) } else { Self.origin } }
    private var hostID: String { if case .away(let id) = space { "away-\(id.uuidString.lowercased())" } else { "this-iphone" } }
    private var tokenName: String { if case .away(let id) = space { "away.\(id.uuidString.lowercased()).device-token" } else { "device-token" } }
    /// Decision 0085: the computer an away space stands in for, as the core reads it (JSON; "" for none).
    private var away = ""
    /// The app's builds with This iPhone set `OXPhoneHost` (from `OX_PHONE_HOST`).
    static var enabled: Bool { (Bundle.main.object(forInfoDictionaryKey: "OXPhoneHost") as? String)?.uppercased() == "YES" }
    static var modelChoice: Bool { enabled && (Bundle.main.object(forInfoDictionaryKey: "OXPhoneModelChoice") as? String)?.uppercased() == "YES" }
    /// Decision 0105 (step 4, 4a-2): builds with `OX_COMBINE_DIFFERENCE` (`OXCombineDifference`) merge This iPhone back into a computer by difference, when the
    /// computer takes it: the core dates its goals' and to-dos' fields as they change, and gives its package by difference.
    static var combineDifference: Bool { enabled && (Bundle.main.object(forInfoDictionaryKey: "OXCombineDifference") as? String)?.uppercased() == "YES" }
    /// What the core runs with: This iPhone's set of features, and the chat and app-shell gates a computer's Host has (nothing that needs a computer, a
    /// browser or work that runs by itself).
    static let gates = ["OPENOX_PHONE_HOST", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_NATIVE_APPS",
                        "OPENOX_AGENT_INTERPRETATION", "OPENOX_AGENT_PRESENCE", "OPENOX_ASSISTANT_VOICE", "OPENOX_CLEAR_STATUS", "OPENOX_CLEAR_TOOLS", "OPENOX_DATE_HINTS",
                        "OPENOX_EVIDENCE_ONLY", "OPENOX_IMPLICIT_PLANNING", "OPENOX_IMPLICIT_PUBLIC_READS", "OPENOX_LIGHT_LONG_CHATS", "OPENOX_MEMORY_REMEMBER",
                        "OPENOX_NONBLOCKING_HANDOFFS", "OPENOX_ONE_PASS_CHECKS", "OPENOX_PRICE_SUMMARY", "OPENOX_QUICK_ANSWERS", "OPENOX_READABLE_QUOTES",
                        "OPENOX_SHOPPING", "OPENOX_SOURCE_LABELS", "OPENOX_GOAL_SOFT_BUDGET", "OPENOX_CHECKED_SPACES",
                        // Decision 0083 (part 2): its package, which the app sends to a computer it joins.
                        "OPENOX_COMBINE"]
    static let reviewGates = ["OPENOX_UI_POLISH", "OPENOX_PROMPT_CLARITY", "OPENOX_FEWER_TURNS", "OPENOX_DEVICE_CONTINUITY"]

    /// An app's own JavaScriptCore never gets a JIT on an iPhone, so in the Simulator the core runs without one too. With the Simulator's JIT, the core
    /// crashed in JavaScriptCore (a long string's part was gone when it was read), and it would hide how fast the core runs on a phone. Call at launch,
    /// before anything starts JavaScriptCore.
    static func runLikeAnIPhone() {
        #if targetEnvironment(simulator)
        if enabled { setenv("JSC_useJIT", "false", 1) }
        #endif
    }

    private var runtime: PhoneCoreRuntime?
    private var starting: Task<Void, Error>?
    /// Decision 0085: an away space's core deleted: it never opens again (a new one is made for the space if it's needed).
    private var deleted = false
    /// Decision 0083 (part 2b): This iPhone put away, as the core reads it ("" in use): set before its first request, and whenever it changes.
    private var readOnly = ""
    /// The core has started (the model sheet reads what's chosen only then, so the first screen still starts nothing).
    var isOpen: Bool { runtime != nil }
    private var replies: [Int: (String, String) -> Void] = [:]
    private var nextID = 1

    static var data: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appending(path: Bundle.main.bundleIdentifier ?? "com.openox.agent").appending(path: "ThisiPhone", directoryHint: .isDirectory)
    }
    static var resources: URL? { Bundle.main.url(forResource: "PhoneCore", withExtension: nil) }

    /// Starts the core once; later calls wait for the same start.
    func start() async throws {
        if deleted { throw PhoneCoreError.failed("the chat on this iPhone is gone") }
        if runtime != nil { return }
        if let starting { return try await starting.value }
        let task = Task { try await open() }
        starting = task
        do { try await task.value } catch { starting = nil; throw error }
    }

    private func open() async throws {
        guard let resources = Self.resources, let source = try? String(contentsOf: resources.appending(path: "phone-core.js"), encoding: .utf8) else { throw PhoneCoreError.missing }
        // Decision 0085: an away space's core opens only knowing which computer it stands in for; without it, it would be a whole workspace of its own.
        if case .away = space, away.isEmpty { throw PhoneCoreError.failed("the computer it stands in for isn't known") }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var environment = Dictionary(uniqueKeysWithValues: Self.gates.map { ($0, "1") })
        // Decision 0105 (step 4, 4a-2): only with the build setting (`gates` are every build's).
        if Self.combineDifference { environment["OPENOX_COMBINE_DIFFERENCE"] = "1" }
        if Self.modelChoice, case .thisIPhone = space { environment["OPENOX_MODEL_CHOICE"] = "1" }
        if (Bundle.main.object(forInfoDictionaryKey: "OXSafeSpace") as? String)?.uppercased() == "YES" { environment["OPENOX_SAFE_SPACE"] = "1" }
        if (Bundle.main.object(forInfoDictionaryKey: "OXPhoneWorkspaceReview") as? String)?.uppercased() == "YES" {
            for gate in Self.reviewGates { environment[gate] = "1" }
        }
        // File paths, not URL paths: `path()` would turn "Application Support" into "Application%20Support", a folder of its own.
        let path = self.folder.path(percentEncoded: false), hostID = self.hostID, tokenName = self.tokenName, space = self.space
        environment["HOME"] = path; environment["TMPDIR"] = NSTemporaryDirectory(); environment["OX_PHONE_DATA"] = path
        environment["OX_PHONE_NAME"] = String(localized: "This iPhone")
        let token = PhoneKeychain.get(tokenName) ?? ""
        let version = (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0") + "-" + (Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0")
        let (readOnly, away) = (self.readOnly, self.away)
        let opened: String = try await withCheckedThrowingContinuation { continuation in
            PhoneCoreRuntime.thread.async {
                let runtime = PhoneCoreRuntime(environment: environment)
                runtime.onLog = { level, text in if level != "info" { Log.workspace.warning("phone core \(level, privacy: .public): \(text.prefix(600), privacy: .public)") } }
                runtime.onReply = { [weak self] id, kind, payload in DispatchQueue.main.async { self?.replies[id]?(kind, payload) } }
                // Decision 0082 (12b): its reminders become local notifications. Decision 0085: an away space's are its own list.
                runtime.onReminders = { json, done in
                    if case .away(let id) = space { PhoneReminders.away(id).set(json, done: done) } else { PhoneReminders.shared.set(json, done: done) }
                }
                let began = ProcessInfo.processInfo.systemUptime
                runtime.context.evaluateScript(source, withSourceURL: URL(string: "openox-local://core/phone-core.js"))
                let evaluated = ProcessInfo.processInfo.systemUptime
                guard let core = runtime.context.objectForKeyedSubscript("oxCore"), !core.isUndefined,
                      let promise = core.invokeMethod("open", withArguments: [path, hostID, version, token, readOnly, away]) else {
                    continuation.resume(throwing: PhoneCoreError.failed("the core didn't load")); return
                }
                let resolve: @convention(block) (JSValue) -> Void = { [weak self] value in
                    Log.workspace.info("phone core ready host=\(hostID, privacy: .public) evaluate=\(Int((evaluated - began) * 1000))ms open=\(Int((ProcessInfo.processInfo.systemUptime - evaluated) * 1000))ms")
                    DispatchQueue.main.async {
                        // Deleted while it opened: it's closed, not kept (its timers would go on with nothing to close it).
                        guard let self, !self.deleted else { PhoneCoreRuntime.thread.async { Self.shut(runtime) {} }; return }
                        self.runtime = runtime
                        // Put away or used again while it opened (or, for an away space, its computer changed): the core hears the latest.
                        let latest = self.readOnly
                        if latest != readOnly { PhoneCoreRuntime.thread.async { _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("readOnly", withArguments: [latest]) } }
                        let now = self.away
                        if now != away { PhoneCoreRuntime.thread.async { _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("away", withArguments: [now]) } }
                    }
                    continuation.resume(returning: value.toString() ?? "{}")
                }
                let reject: @convention(block) (JSValue) -> Void = { error in continuation.resume(throwing: PhoneCoreError.failed(error.toString() ?? "?")) }
                promise.invokeMethod("then", withArguments: [JSValue(object: resolve, in: runtime.context)!, JSValue(object: reject, in: runtime.context)!])
            }
        }
        if deleted {
            // What it wrote while it opened goes too.
            try? FileManager.default.removeItem(at: folder)
            PhoneKeychain.delete(tokenName)
            throw PhoneCoreError.failed("the chat on this iPhone is gone")
        }
        if let reply = (try? JSONSerialization.jsonObject(with: Data(opened.utf8))) as? [String: Any], let issued = reply["token"] as? String, !issued.isEmpty {
            PhoneKeychain.set(tokenName, issued)
        }
    }

    /// Closes a runtime: the core's own close first (it saves what it holds), then the runtime. On the runtime's thread.
    private nonisolated static func shut(_ runtime: PhoneCoreRuntime, then done: @escaping @Sendable () -> Void) {
        guard let promise = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("close", withArguments: []) else { runtime.close(); done(); return }
        let finished: @convention(block) (JSValue) -> Void = { _ in runtime.close(); done() }
        promise.invokeMethod("then", withArguments: [JSValue(object: finished, in: runtime.context)!, JSValue(object: finished, in: runtime.context)!])
    }

    /// Decision 0085: on an away space's core, the computer it stands in for (its name, whether it's a Mac, why it's away and since when); the core's pages
    /// and its agent say so. Set before it opens, and whenever it changes.
    func setAway(computer: String, machine: String, asleep: Bool, since: Date) {
        guard case .away = space else { return }
        let value: [String: String] = ["computer": computer, "machine": machine, "cause": asleep ? "asleep" : "away", "since": ISO8601DateFormatter().string(from: since)]
        let json = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        guard json != away else { return }
        away = json
        guard let runtime else { return }
        PhoneCoreRuntime.thread.async { _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("away", withArguments: [json]) }
    }

    /// Decision 0085: closes the core (its data stays); the next request starts it again.
    func close() async {
        if let runtime {
            await withCheckedContinuation { continuation in
                PhoneCoreRuntime.thread.async { Self.shut(runtime) { continuation.resume() } }
            }
        }
        runtime = nil
        starting = nil
        for reply in replies.values { reply("error", "closed") }
        replies.removeAll()
    }

    /// Decision 0085: an away space gone for good (combined into its computer, or the computer left): its core, its data, its device token and its reminders.
    func delete() async {
        guard case .away(let id) = space else { return }
        deleted = true
        await close()
        try? FileManager.default.removeItem(at: folder)
        PhoneKeychain.delete(tokenName)
        PhoneReminders.away(id).removeAll()
        Self.aways.removeValue(forKey: id)
        Log.workspace.info("away space deleted")
    }

    /// Decision 0083 (part 2b): while This iPhone is put away its core refuses every change but Export and the app's reminder actions, and its pages say
    /// they're read-only. Called at launch and whenever This iPhone is put away or used again.
    func setReadOnly(_ away: HostRecord.PutAway?) {
        let json = away.map(Self.readOnlyJSON) ?? ""
        guard json != readOnly else { return }
        readOnly = json
        Log.workspace.info("phone core read-only=\(away?.kind.rawValue ?? "off", privacy: .public)")
        guard let runtime else { return }
        PhoneCoreRuntime.thread.async { _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("readOnly", withArguments: [json]) }
    }

    private static func readOnlyJSON(_ away: HostRecord.PutAway) -> String {
        var value: [String: String] = ["kind": away.kind.rawValue]
        if away.kind == .backup, let until = away.until { value["until"] = ISO8601DateFormatter().string(from: until) }
        return (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }

    /// One request to the core: the head, then the body's parts, then the end (or an error).
    func send(method: String, url: URL, headers: [[String]], body: Data, reply: @escaping (String, String) -> Void) -> Int? {
        guard let runtime else { return nil }
        let id = nextID; nextID += 1
        replies[id] = { [weak self] kind, payload in
            if kind == "end" || kind == "error" { self?.replies.removeValue(forKey: id) }
            reply(kind, payload)
        }
        let headersJSON = (try? JSONSerialization.data(withJSONObject: headers)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        let encoded = body.base64EncodedString()
        PhoneCoreRuntime.thread.async {
            _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("handle", withArguments: [id, method, url.absoluteString, headersJSON, encoded])
        }
        return id
    }

    func cancel(_ id: Int) {
        replies.removeValue(forKey: id)
        guard let runtime else { return }
        PhoneCoreRuntime.thread.async { _ = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("cancel", withArguments: [id]) }
    }

    /// A request the app itself makes to the core (the model sheet, uploads from the system pickers): the status and the body.
    func request(_ method: String, _ path: String, json: Any? = nil, body: Data? = nil, contentType: String? = nil, headers extra: [String: String] = [:]) async throws -> (Int, Data) {
        try await start()
        let encoded = try json.map { try JSONSerialization.data(withJSONObject: $0) }
        let payload = body ?? encoded ?? Data()
        var headers = [["origin", origin.absoluteString]]
        if let type = contentType ?? (json == nil ? nil : "application/json") { headers.append(["content-type", type]) }
        for (key, value) in extra { headers.append([key, value]) }
        return try await withCheckedThrowingContinuation { continuation in
            var status = 0, data = Data()
            guard let url = URL(string: path, relativeTo: origin)?.absoluteURL else { continuation.resume(throwing: PhoneCoreError.failed("bad path")); return }
            let id = send(method: method, url: url, headers: headers, body: payload) { kind, value in
                switch kind {
                case "head": status = ((try? JSONSerialization.jsonObject(with: Data(value.utf8))) as? [String: Any])?["status"] as? Int ?? 0
                case "data": data.append(Data(base64Encoded: value) ?? Data())
                case "end": continuation.resume(returning: (status, data))
                default: continuation.resume(throwing: PhoneCoreError.failed(value))
                }
            }
            if id == nil { continuation.resume(throwing: PhoneCoreError.failed("the core isn't open")) }
        }
    }

    /// Data controls › Delete everything: the core's data, its device token and keys, and This iPhone in the list. The app shows its first screen again.
    func deleteEverything(model: AppModel) async {
        if let runtime {
            await withCheckedContinuation { continuation in
                PhoneCoreRuntime.thread.async {
                    guard let promise = runtime.context.objectForKeyedSubscript("oxCore").invokeMethod("close", withArguments: []) else { runtime.close(); continuation.resume(); return }
                    let done: @convention(block) (JSValue) -> Void = { _ in runtime.close(); continuation.resume() }
                    promise.invokeMethod("then", withArguments: [JSValue(object: done, in: runtime.context)!, JSValue(object: done, in: runtime.context)!])
                }
            }
        }
        runtime = nil
        starting = nil
        replies.removeAll()
        try? FileManager.default.removeItem(at: Self.data)
        PhoneKeychain.deleteAll()
        PhoneReminders.shared.removeAll()
        for host in model.store.hosts where host.kind == .thisIPhone { await model.remove(host) }
        Log.workspace.info("phone core deleted")
    }
}

/// The app's scheme for This iPhone: the web workspace's build from the app, and /api from the core.
final class PhoneScheme: NSObject, WKURLSchemeHandler {
    static let shared = PhoneScheme()
    private var running: [ObjectIdentifier: (core: PhoneCore, id: Int)] = [:]
    private lazy var types = PhoneCore.resources.flatMap { try? Data(contentsOf: $0.appending(path: "web/types.json")) }
        .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } ?? [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        if url.path().hasPrefix("/api/") { api(task, url); return }
        var path = url.path().isEmpty || url.path() == "/" ? "/index.html" : url.path()
        if types[path] == nil && !path.contains(".") { path = "/index.html" }
        guard let resources = PhoneCore.resources, types[path] != nil, let data = try? Data(contentsOf: resources.appending(path: "web" + path)) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["content-type": "text/plain"])!)
            task.didFinish()
            return
        }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["content-type": types[path] ?? "application/octet-stream", "cache-control": "no-cache"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        guard let request = running.removeValue(forKey: ObjectIdentifier(task)) else { return }
        request.core.cancel(request.id)
    }

    private func api(_ task: WKURLSchemeTask, _ url: URL) {
        var body = task.request.httpBody ?? Data()
        if body.isEmpty, let stream = task.request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 65_536)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; body.append(buffer, count: count) }
            stream.close()
        }
        let headers = (task.request.allHTTPHeaderFields ?? [:]).map { [$0.key, $0.value] }
        let key = ObjectIdentifier(task)
        // Decision 0085: This iPhone's core, or an away space's, by the page's address.
        guard let core = PhoneCore.core(for: url) else {
            task.didFailWithError(NSError(domain: "PhoneCore", code: 3, userInfo: [NSLocalizedDescriptionKey: String(localized: "OpenOx isn't running on this iPhone yet.")]))
            return
        }
        let id = core.send(method: task.request.httpMethod ?? "GET", url: url, headers: headers, body: body) { [weak self] kind, payload in
            // WebKit refuses calls on a task it has stopped.
            guard let self, self.running[key] != nil else { return }
            switch kind {
            case "head":
                let head = (try? JSONSerialization.jsonObject(with: Data(payload.utf8))) as? [String: Any] ?? [:]
                var fields: [String: String] = [:]
                for pair in head["headers"] as? [[String]] ?? [] where pair.count == 2 { fields[pair[0]] = pair[1] }
                task.didReceive(HTTPURLResponse(url: url, statusCode: head["status"] as? Int ?? 500, httpVersion: "HTTP/1.1", headerFields: fields)!)
            case "data": task.didReceive(Data(base64Encoded: payload) ?? Data())
            case "end": self.running.removeValue(forKey: key); task.didFinish()
            default:
                self.running.removeValue(forKey: key)
                Log.workspace.warning("phone core request failed path=\(url.path(), privacy: .public)")
                task.didFailWithError(NSError(domain: "PhoneCore", code: 1, userInfo: [NSLocalizedDescriptionKey: payload]))
            }
        }
        if let id { running[key] = (core, id) } else {
            task.didFailWithError(NSError(domain: "PhoneCore", code: 2, userInfo: [NSLocalizedDescriptionKey: String(localized: "OpenOx isn't running on this iPhone yet.")]))
        }
    }
}
