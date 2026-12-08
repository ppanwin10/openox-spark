// Decision 0082: the native side of This iPhone's core: JavaScriptCore on its own thread, with timers, secure random, hashes, P-256 keys, files, SQLite,
// the network (URLSession, streamed back) and the Keychain. Apple's on-device model answers the core's requests to its address here.
import Foundation
import JavaScriptCore
import CommonCrypto
import CryptoKit
import SQLite3

/// The core's own thread. Everything that touches the JavaScript context runs here, in order. Its stack is a computer's size (16 MB), where a dispatch
/// queue's thread has 512 KB, so the Host's deepest calls have room.
nonisolated final class PhoneCoreThread: Thread, @unchecked Sendable {
    static let shared: PhoneCoreThread = {
        let thread = PhoneCoreThread()
        thread.name = "com.openox.agent.phone.javascript"
        thread.stackSize = 16 << 20
        thread.qualityOfService = .userInitiated
        thread.start()
        return thread
    }()
    private let condition = NSCondition()
    private var work: [() -> Void] = []

    override func main() {
        while true {
            condition.lock()
            while work.isEmpty { condition.wait() }
            let next = work.removeFirst()
            condition.unlock()
            autoreleasepool { next() }
        }
    }

    func async(_ block: @escaping () -> Void) {
        condition.lock()
        work.append(block)
        condition.signal()
        condition.unlock()
    }

    func async(after seconds: Double, _ block: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + max(0, seconds)) { self.async(block) }
    }

    var isCurrent: Bool { Thread.current === self }
}

/// A reference to the runtime that doesn't keep it alive, to hand to another thread.
private struct WeakRuntime: @unchecked Sendable { weak var value: PhoneCoreRuntime? }

nonisolated final class PhoneCoreRuntime: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    static var thread: PhoneCoreThread { PhoneCoreThread.shared }
    let context: JSContext
    private var timers = Set<Int>()
    private var databases: [Int: OpaquePointer] = [:]
    private var nextDatabase = 1
    private var tasks: [Int: (task: URLSessionDataTask, redirect: String)] = [:]
    private var taskIDs: [Int: Int] = [:]
    private var models: [Int: Task<Void, Never>] = [:]
    /// URLSession calls back in order on its own queue; each call goes on to the core's thread before it reads or changes anything.
    private var session: URLSession!
    private static let operationQueue: OperationQueue = { let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; return queue }()
    /// The core's answers to requests: (id, "head" | "data" | "end" | "error", payload), on the core's thread.
    var onReply: ((Int, String, String) -> Void)?
    var onLog: ((String, String) -> Void)?
    /// Decision 0082 (12b): the core's pending reminders (JSON, soonest first) for the app to schedule as local notifications; then whether notifications
    /// are allowed ("allowed", "denied" or "unknown"), from any thread.
    var onReminders: ((String, @escaping @Sendable (String) -> Void) -> Void)?
    private let started = ProcessInfo.processInfo.systemUptime
    /// After `close()`: answers that arrive late (a lookup, Apple's model) don't wake the closed core, and it starts no new request.
    private var closed = false

    /// Call on the core's thread.
    init(environment: [String: String]) {
        precondition(Self.thread.isCurrent)
        context = JSContext()!
        super.init()
        context.exceptionHandler = { [weak self] _, exception in self?.onLog?("error", "uncaught: \(exception?.toString() ?? "?") \(exception?.objectForKeyedSubscript("stack")?.toString() ?? "")") }
        context.setObject(environment, forKeyedSubscript: "__oxEnv" as NSString)
        let ox = JSValue(newObjectIn: context)!
        func set(_ name: String, _ block: Any) { ox.setObject(block, forKeyedSubscript: name as NSString) }
        set("log", { [weak self] (level: String, text: String) in self?.onLog?(level, text) } as @convention(block) (String, String) -> Void)
        set("now", { [weak self] () -> Double in ((ProcessInfo.processInfo.systemUptime - (self?.started ?? 0)) * 1000) } as @convention(block) () -> Double)
        set("timer", { [weak self] (id: Int, ms: Double) in self?.timer(id, ms) } as @convention(block) (Int, Double) -> Void)
        set("clearTimer", { [weak self] (id: Int) in self?.timers.remove(id) } as @convention(block) (Int) -> Void)
        set("random", { (count: Int) -> String in var bytes = [UInt8](repeating: 0, count: max(0, count)); _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes); return Data(bytes).base64EncodedString() } as @convention(block) (Int) -> String)
        set("hash", { (algorithm: String, base64: String) -> String in PhoneCoreRuntime.digest(algorithm, Data(base64Encoded: base64) ?? Data()).base64EncodedString() } as @convention(block) (String, String) -> String)
        set("hmac", { (algorithm: String, key: String, base64: String) -> String in PhoneCoreRuntime.hmac(algorithm, Data(base64Encoded: key) ?? Data(), Data(base64Encoded: base64) ?? Data()).base64EncodedString() } as @convention(block) (String, String, String) -> String)
        set("ecGenerate", { () -> String in
            let key = P256.Signing.PrivateKey(), b64url = { (data: Data) in data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
            let point = key.publicKey.rawRepresentation
            return "{\"d\":\"\(b64url(key.rawRepresentation))\",\"x\":\"\(b64url(point.prefix(32)))\",\"y\":\"\(b64url(point.suffix(32)))\"}"
        } as @convention(block) () -> String)
        set("fs", { (op: String, json: String) -> String in PhoneCoreFiles.handle(op, json) } as @convention(block) (String, String) -> String)
        set("sqlOpen", { [weak self] (path: String, readonly: Bool) -> Int in self?.sqlOpen(path, readonly) ?? -1 } as @convention(block) (String, Bool) -> Int)
        set("sql", { [weak self] (handle: Int, op: String, sql: String, params: String) -> String in self?.sql(handle, op, sql, params) ?? "{\"error\":\"closed\"}" } as @convention(block) (Int, String, String, String) -> String)
        set("sqlClose", { [weak self] (handle: Int) in if let db = self?.databases.removeValue(forKey: handle) { sqlite3_close_v2(db) } } as @convention(block) (Int) -> Void)
        set("fetch", { [weak self] (id: Int, json: String, body: String) in self?.fetch(id, json, body) } as @convention(block) (Int, String, String) -> Void)
        set("fetchAbort", { [weak self] (id: Int) in self?.abort(id) } as @convention(block) (Int) -> Void)
        set("respond", { [weak self] (id: Int, kind: String, payload: String) in self?.onReply?(id, kind, payload) } as @convention(block) (Int, String, String) -> Void)
        set("lookup", { [weak self] (id: Int, host: String, family: Int) in self?.lookup(id, host, family) } as @convention(block) (Int, String, Int) -> Void)
        context.setObject(ox, forKeyedSubscript: "__ox" as NSString)
        let keychain = JSValue(newObjectIn: context)!
        keychain.setObject({ (name: String) -> Any in PhoneKeychain.get(name) ?? NSNull() } as @convention(block) (String) -> Any, forKeyedSubscript: "get" as NSString)
        keychain.setObject({ (name: String, value: String) in PhoneKeychain.set(name, value) } as @convention(block) (String, String) -> Void, forKeyedSubscript: "set" as NSString)
        context.setObject(keychain, forKeyedSubscript: "__oxKeychain" as NSString)
        // `set(json, id)`; the answer comes back on the core's thread as `__oxRemindersDone(id, status)`.
        let reminders = JSValue(newObjectIn: context)!
        reminders.setObject({ [weak self] (json: String, id: Int) in
            let runtime = WeakRuntime(value: self)
            let answer: @Sendable (String) -> Void = { status in
                Self.thread.async {
                    guard let core = runtime.value, !core.closed else { return }
                    core.context.objectForKeyedSubscript("__oxRemindersDone").call(withArguments: [id, status])
                }
            }
            guard let self, !self.closed, let onReminders = self.onReminders else { answer("unknown"); return }
            onReminders(json, answer)
        } as @convention(block) (String, Int) -> Void, forKeyedSubscript: "set" as NSString)
        context.setObject(reminders, forKeyedSubscript: "__oxReminders" as NSString)
        session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: Self.operationQueue)
    }

    /// After the core closes (Delete everything): stops its requests, model answers and timers, closes what's still open, and lets go of the session (which
    /// holds this object as its delegate). Call on the core's thread.
    func close() {
        precondition(Self.thread.isCurrent)
        closed = true
        session.invalidateAndCancel()
        tasks.removeAll(); taskIDs.removeAll()
        for task in models.values { task.cancel() }
        models.removeAll()
        timers.removeAll()
        for database in databases.values { sqlite3_close_v2(database) }
        databases.removeAll()
        onReply = nil; onLog = nil
    }

    // MARK: timers
    private func timer(_ id: Int, _ ms: Double) {
        timers.insert(id)
        Self.thread.async(after: ms / 1000) { [weak self] in
            guard let self, self.timers.remove(id) != nil else { return }
            self.context.objectForKeyedSubscript("__oxTimerFired").call(withArguments: [id])
        }
    }

    // MARK: crypto
    static func digest(_ algorithm: String, _ data: Data) -> Data {
        switch algorithm {
        case "SHA1": return Data(Insecure.SHA1.hash(data: data))
        case "MD5": return Data(Insecure.MD5.hash(data: data))
        case "SHA512": return Data(SHA512.hash(data: data))
        case "SHA384": return Data(SHA384.hash(data: data))
        default: return Data(SHA256.hash(data: data))
        }
    }
    static func hmac(_ algorithm: String, _ key: Data, _ data: Data) -> Data {
        let (kind, length): (Int, Int32) = { switch algorithm { case "SHA1": return (kCCHmacAlgSHA1, CC_SHA1_DIGEST_LENGTH); case "SHA512": return (kCCHmacAlgSHA512, CC_SHA512_DIGEST_LENGTH); case "MD5": return (kCCHmacAlgMD5, CC_MD5_DIGEST_LENGTH); default: return (kCCHmacAlgSHA256, CC_SHA256_DIGEST_LENGTH) } }()
        var out = [UInt8](repeating: 0, count: Int(length))
        key.withUnsafeBytes { k in data.withUnsafeBytes { d in CCHmac(CCHmacAlgorithm(kind), k.baseAddress, key.count, d.baseAddress, data.count, &out) } }
        return Data(out)
    }

    // MARK: SQLite
    private func sqlOpen(_ path: String, _ readonly: Bool) -> Int {
        var db: OpaquePointer?
        let flags = readonly ? SQLITE_OPEN_READONLY : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE)
        guard sqlite3_open_v2(path, &db, flags | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK, let db else { return -1 }
        sqlite3_busy_timeout(db, 5000)
        let handle = nextDatabase; nextDatabase += 1; databases[handle] = db
        return handle
    }
    private func sql(_ handle: Int, _ op: String, _ sql: String, _ paramsJSON: String) -> String {
        guard let db = databases[handle] else { return #"{"error":"database is closed"}"# }
        func failure(_ text: String) -> String { (try? String(data: JSONSerialization.data(withJSONObject: ["error": text]), encoding: .utf8)) ?? #"{"error":"?"}"# }
        if op == "exec" {
            var message: UnsafeMutablePointer<CChar>?
            if sqlite3_exec(db, sql, nil, nil, &message) != SQLITE_OK { let text = message.map { String(cString: $0) } ?? "exec failed"; sqlite3_free(message); return failure(text) }
            return #"{"value":null}"#
        }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else { return failure(String(cString: sqlite3_errmsg(db))) }
        defer { sqlite3_finalize(statement) }
        let params = (try? JSONSerialization.jsonObject(with: Data(paramsJSON.utf8))) as? [String: Any] ?? [:]
        func bind(_ index: Int32, _ value: Any?) {
            switch value {
            case nil, is NSNull: sqlite3_bind_null(statement, index)
            case let number as NSNumber where CFGetTypeID(number) == CFBooleanGetTypeID(): sqlite3_bind_int64(statement, index, number.boolValue ? 1 : 0)
            case let number as NSNumber:
                let double = number.doubleValue
                if double.rounded() == double && abs(double) < 9.007199254740992e15 { sqlite3_bind_int64(statement, index, Int64(double)) } else { sqlite3_bind_double(statement, index, double) }
            case let text as String: sqlite3_bind_text(statement, index, text, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            case let object as [String: Any]:
                if let base64 = object["$b64"] as? String, let data = Data(base64Encoded: base64) { _ = data.withUnsafeBytes { sqlite3_bind_blob(statement, index, $0.baseAddress, Int32(data.count), unsafeBitCast(-1, to: sqlite3_destructor_type.self)) } }
                else if let text = object["$int"] as? String, let value = Int64(text) { sqlite3_bind_int64(statement, index, value) }
                else { sqlite3_bind_null(statement, index) }
            default: sqlite3_bind_text(statement, index, "\(value!)", -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            }
        }
        if let list = params["list"] as? [Any] { for (offset, value) in list.enumerated() { bind(Int32(offset + 1), value) } }
        if let named = params["named"] as? [String: Any] {
            for (key, value) in named {
                for candidate in [key, ":" + key, "$" + key, "@" + key] { let index = sqlite3_bind_parameter_index(statement, candidate); if index > 0 { bind(index, value); break } }
            }
        }
        var rows: [[String: Any]] = []
        while true {
            let step = sqlite3_step(statement)
            if step == SQLITE_DONE { break }
            guard step == SQLITE_ROW else { return failure(String(cString: sqlite3_errmsg(db))) }
            if op == "run" { continue }
            var row: [String: Any] = [:]
            for column in 0..<sqlite3_column_count(statement) {
                let name = String(cString: sqlite3_column_name(statement, column))
                switch sqlite3_column_type(statement, column) {
                case SQLITE_INTEGER: row[name] = NSNumber(value: sqlite3_column_int64(statement, column))
                case SQLITE_FLOAT: row[name] = sqlite3_column_double(statement, column)
                case SQLITE_TEXT: row[name] = String(cString: sqlite3_column_text(statement, column))
                case SQLITE_BLOB: let count = Int(sqlite3_column_bytes(statement, column)); row[name] = ["$b64": count > 0 ? Data(bytes: sqlite3_column_blob(statement, column), count: count).base64EncodedString() : ""]
                default: row[name] = NSNull()
                }
            }
            rows.append(row)
            if op == "get" { break }
        }
        let value: Any = op == "run" ? ["changes": Int(sqlite3_changes(db)), "lastInsertRowid": Int(sqlite3_last_insert_rowid(db))] as [String: Any] : op == "get" ? (rows.first ?? NSNull()) as Any : rows
        return (try? String(data: JSONSerialization.data(withJSONObject: ["value": value], options: [.fragmentsAllowed]), encoding: .utf8)) ?? failure("encode failed")
    }

    // MARK: DNS: the system's resolver, off the JavaScript thread (the Host checks a web address is public before reading it)
    private func lookup(_ id: Int, _ host: String, _ family: Int) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var hints = addrinfo()
            hints.ai_family = family == 4 ? AF_INET : family == 6 ? AF_INET6 : AF_UNSPEC
            hints.ai_socktype = SOCK_STREAM
            var list: UnsafeMutablePointer<addrinfo>?
            let status = getaddrinfo(host, nil, &hints, &list)
            var entries: [[String: Any]] = [], seen = Set<String>()
            var cursor = status == 0 ? list : nil
            while let info = cursor?.pointee {
                var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
                var address: String?
                if info.ai_family == AF_INET, let socket = info.ai_addr {
                    var value = socket.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
                    if inet_ntop(AF_INET, &value, &buffer, socklen_t(buffer.count)) != nil { address = String(cString: buffer) }
                } else if info.ai_family == AF_INET6, let socket = info.ai_addr {
                    var value = socket.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { $0.pointee.sin6_addr }
                    if inet_ntop(AF_INET6, &value, &buffer, socklen_t(buffer.count)) != nil { address = String(cString: buffer) }
                }
                if let address, seen.insert(address).inserted { entries.append(["address": address, "family": info.ai_family == AF_INET ? 4 : 6]) }
                cursor = info.ai_next
            }
            if list != nil { freeaddrinfo(list) }
            let json = (try? JSONSerialization.data(withJSONObject: entries)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
            let error = status == 0 ? "" : status == EAI_NONAME ? "ENOTFOUND" : "EAI_\(status)"
            Self.thread.async { guard let self, !self.closed else { return }; self.context.objectForKeyedSubscript("__oxLookupDone").call(withArguments: [id, json, error]) }
        }
    }

    // MARK: fetch over URLSession, streamed back as events; Apple's on-device model at its own address
    private func event(_ id: Int, _ kind: String, _ payload: String) { context.objectForKeyedSubscript("__oxFetchEvent").call(withArguments: [id, kind, payload]) }
    private func abort(_ id: Int) {
        if let entry = tasks.removeValue(forKey: id) { entry.task.cancel() }
        models.removeValue(forKey: id)?.cancel()
    }
    private func fetch(_ id: Int, _ json: String, _ body: String) {
        // A closed core's session is invalidated (a task created on it would crash the app), and nothing should wake the closed core either: its
        // folder may be deleted already.
        if closed { return }
        guard let head = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any], let url = URL(string: head["url"] as? String ?? "") else { event(id, "error", "bad request"); return }
        if url.host() == AppleModel.host {
            let thread = Self.thread
            models[id] = AppleModel.answer(path: url.path(), body: Data(base64Encoded: body) ?? Data(), head: { [weak self] status, type in
                thread.async { guard let self, !self.closed else { return }; self.event(id, "response", "{\"status\":\(status),\"statusText\":\"\",\"headers\":[[\"content-type\",\"\(type)\"]],\"url\":\"\(url.absoluteString)\"}") }
            }, data: { [weak self] text in
                thread.async { guard let self, !self.closed else { return }; self.event(id, "data", Data(text.utf8).base64EncodedString()) }
            }, done: { [weak self] failure in
                thread.async { guard let self, !self.closed, self.models.removeValue(forKey: id) != nil else { return }; if let failure { self.event(id, "error", failure) } else { self.event(id, "end", "") } }
            })
            return
        }
        var request = URLRequest(url: url)
        request.httpMethod = head["method"] as? String ?? "GET"
        for pair in head["headers"] as? [[String]] ?? [] where pair.count == 2 { request.addValue(pair[1], forHTTPHeaderField: pair[0]) }
        if let data = Data(base64Encoded: body), !data.isEmpty { request.httpBody = data }
        let task = session.dataTask(with: request)
        tasks[id] = (task, head["redirect"] as? String ?? "follow"); taskIDs[task.taskIdentifier] = id
        task.resume()
    }
    private func id(of task: URLSessionTask) -> Int? { taskIDs[task.taskIdentifier] }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        Self.thread.async { [self] in
            guard let id = id(of: task), let mode = tasks[id]?.redirect else { completionHandler(newRequest); return }
            if mode == "error" { task.cancel(); event(id, "error", "redirect refused"); tasks.removeValue(forKey: id); completionHandler(nil); return }
            completionHandler(mode == "manual" ? nil : newRequest)
        }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        Self.thread.async { [self] in
            guard let id = id(of: dataTask), tasks[id] != nil else { completionHandler(.cancel); return }
            let http = response as? HTTPURLResponse
            let headers = (http?.allHeaderFields ?? [:]).map { [String(describing: $0.key), String(describing: $0.value)] }
            let headJSON = (try? JSONSerialization.data(withJSONObject: ["status": http?.statusCode ?? 200, "statusText": "", "headers": headers, "url": response.url?.absoluteString ?? ""])) ?? Data()
            event(id, "response", String(data: headJSON, encoding: .utf8) ?? "{}")
            completionHandler(.allow)
        }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        Self.thread.async { [self] in if let id = id(of: dataTask), tasks[id] != nil { event(id, "data", data.base64EncodedString()) } }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        Self.thread.async { [self] in
            guard let id = id(of: task) else { return }
            taskIDs.removeValue(forKey: task.taskIdentifier)
            guard tasks.removeValue(forKey: id) != nil else { return }
            if let error { event(id, "error", error.localizedDescription) } else { event(id, "end", "") }
        }
    }
}
