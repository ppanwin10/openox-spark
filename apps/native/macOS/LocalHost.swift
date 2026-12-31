import AppKit
import Darwin
import Foundation
import Observation
import OSLog
import ServiceManagement
import WebKit

struct LocalHostSettings: Codable, Equatable {
    var dataDirectory: String
    var port: Int
    var name: String
    var publicURL: String?
    var environment: [String: String]
    var runtimeDirectory: String?
    var bunPath: String?

    static let features = [
        "OPENOX_NATIVE_APPS", "OPENOX_LOCAL_HOST_ENTRY", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_PUBLIC_LOOKUP",
        "OPENOX_VERTEX_ADC", "OPENOX_AGENT_INTERPRETATION", "OPENOX_AGENT_PRESENCE", "OPENOX_ASSISTANT_VOICE", "OPENOX_BLOCKED_PAGES",
        "OPENOX_BROWSER_JOBS", "OPENOX_BROWSER_TRUST", "OPENOX_CHECKED_SPACES", "OPENOX_CONNECTED_READS", "OPENOX_CONTINUATION",
        "OPENOX_DATE_HINTS", "OPENOX_EVIDENCE_GOAL_CHECKS", "OPENOX_EVIDENCE_ONLY", "OPENOX_FILE_TOOLS", "OPENOX_FOLDER_ACCESS",
        "OPENOX_GOAL_SOFT_BUDGET", "OPENOX_IMPLICIT_PLANNING", "OPENOX_IMPLICIT_PUBLIC_READS", "OPENOX_LEARNED_SKILLS",
        "OPENOX_MEMORY_REMEMBER", "OPENOX_MULTI_BROWSER", "OPENOX_ONE_SIGN_IN", "OPENOX_PRICE_SUMMARY", "OPENOX_PROACTIVE_AGENT",
        "OPENOX_QUICK_ANSWERS", "OPENOX_READABLE_QUOTES", "OPENOX_RENDERED_READS", "OPENOX_RESEARCH_PAGES", "OPENOX_RICH_ANSWERS",
        "OPENOX_SEARCH_ENGINES", "OPENOX_SHOPPING", "OPENOX_SOURCE_LABELS", "OPENOX_VISIBLE_RESEARCH", "OPENOX_VOICE_INPUT",
    ]

    /// Decision 0313: what the Mac's own window draws needs these of its Host. They are on where the saved settings don't say otherwise.
    static let window = [
        "OPENOX_MUSE_APP_SHELL", "OPENOX_PROVIDER_SIGNIN", "OPENOX_OFFLINE_COPY", "OPENOX_FULL_COPY", "OPENOX_OFFLINE_EDITS",
        "OPENOX_ACCESS_PANELS", "OPENOX_BROWSER_SETTINGS", "OPENOX_CHAT_FOLDER_ACCESS", "OPENOX_CHAT_SETTINGS", "OPENOX_CHECKED_FEED", "OPENOX_COMPUTER_PAGE", "OPENOX_CONNECTOR_SETTINGS",
        "OPENOX_DATA_SETTINGS", "OPENOX_DESKTOP_SHELL", "OPENOX_DEVICE_CONTINUITY", "OPENOX_FEED_PICTURES", "OPENOX_MODEL_CHOICE", "OPENOX_MODEL_CONNECTIONS", "OPENOX_MODEL_ROUTE_PIN",
        "OPENOX_NATIVE_AGENT_IDENTITY", "OPENOX_NATIVE_BRANCHES", "OPENOX_NATIVE_BROWSER_TASKS", "OPENOX_NATIVE_CHAT_SERVICES", "OPENOX_NATIVE_CONNECTOR_REVIEW", "OPENOX_NATIVE_LINK_PRESS",
        "OPENOX_NATIVE_MODEL_SETTINGS", "OPENOX_NATIVE_PERMISSION_EDITS", "OPENOX_NATIVE_PORTRAIT_PREVIEW", "OPENOX_NATIVE_READ_ALOUD", "OPENOX_NATIVE_REPLY_CHOICES", "OPENOX_NATIVE_RERUNS",
        "OPENOX_NATIVE_RERUN_INPUTS", "OPENOX_NATIVE_SIDE_CHATS", "OPENOX_NATIVE_SKILL_SHEET", "OPENOX_NATIVE_UPDATES", "OPENOX_NOTIFICATION_SETTINGS", "OPENOX_READING_VOICES",
        "OPENOX_RICH_SEARCH_PREVIEWS", "OPENOX_ROUTINE_SETTINGS", "OPENOX_SETUP_SETTINGS", "OPENOX_SIGN_OUT_REVIEW", "OPENOX_STORE_SETTINGS", "OPENOX_UI_POLISH",
    ]

    static func standard(home: URL) -> LocalHostSettings {
        LocalHostSettings(dataDirectory: home.appending(path: "data").path, port: 9876,
                          name: Host.current().localizedName ?? ProcessInfo.processInfo.hostName, publicURL: nil,
                          environment: Dictionary(uniqueKeysWithValues: features.map { ($0, "1") }))
    }
}

enum LocalHostProblem: LocalizedError, Equatable {
    case stopped
    case startedOutside
    case portInUse(Int)
    case noRuntime
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .stopped: String(localized: "The Host on this Mac is stopped.")
        case .startedOutside: String(localized: "The Host on this Mac was started outside the app.")
        case .portInUse(let port): String(localized: "Port \(String(port)) is in use by another app.")
        case .noRuntime: String(localized: "This copy of the app doesn't include the Host.")
        case .failed(let reason): reason
        }
    }
}

private struct ConsoleRecord: Decodable {
    let pid: Int32
    let url: String
    let socket: String
}

@Observable
final class LocalHost {
    enum State: Equatable {
        case unknown, stopped, starting, stopping
        case running(pid: Int32, owned: Bool)
        case failed(String)
    }

    private(set) var state = State.unknown
    private(set) var settings: LocalHostSettings
    var autoStart: Bool {
        get { access(keyPath: \.autoStart); return UserDefaults.standard.bool(forKey: "localHostAutoStart") }
        set { withMutation(keyPath: \.autoStart) { UserDefaults.standard.set(newValue, forKey: "localHostAutoStart") } }
    }

    let home: URL
    @ObservationIgnored private var grantWaiter: CheckedContinuation<URL, any Error>?
    @ObservationIgnored private var grantAttempt: UUID?
    @ObservationIgnored private var arrivedGrant: URL?
    @ObservationIgnored private var process: Process?
    @ObservationIgnored private var startTask: Task<Void, any Error>?

    init() {
        home = UserDefaults.standard.string(forKey: "LocalHostHome").map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? URL.applicationSupportDirectory.appending(path: "OpenOx/mac-host", directoryHint: .isDirectory)
        let file = home.appending(path: "launch.json")
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode(LocalHostSettings.self, from: data) {
            settings = saved
        } else {
            settings = .standard(home: home)
        }
        // Decision 0080: "Keep OpenOx running?" is for new installs; one that already has Host data is never asked.
        if alwaysOn, hasExistingData { UserDefaults.standard.set(true, forKey: Self.keepRunningAsked) }
    }

    static let keepRunningAsked = "OpenOxKeepRunningAsked"

    var origin: URL { URL(string: "http://127.0.0.1:\(settings.port)")! }
    var dataURL: URL { URL(fileURLWithPath: settings.dataDirectory, isDirectory: true) }
    var logURL: URL { home.appending(path: "host.log") }
    var hasExistingData: Bool { FileManager.default.fileExists(atPath: dataURL.appending(path: "host.json").path) }
    private var bundled: URL { Bundle.main.resourceURL!.appending(path: "HostRuntime", directoryHint: .isDirectory) }
    private var runtimeURL: URL { settings.runtimeDirectory.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? bundled.appending(path: "runtime") }
    private var bunURL: URL { settings.bunPath.map { URL(fileURLWithPath: $0) } ?? bundled.appending(path: "bin/bun") }
    private var helperURL: URL { bundled.appending(path: "bin/open-in-app") }
    private var mainScript: URL { runtimeURL.appending(path: "apps/linux/src/main.ts") }

    var isRunning: Bool { if case .running = state { true } else { false } }
    var isOwned: Bool { if case .running(_, let owned) = state { owned } else { false } }

    var statusText: String {
        switch state {
        case .unknown: String(localized: "Checking…")
        case .stopped: String(localized: "Stopped")
        case .starting: String(localized: "Starting…")
        case .stopping: String(localized: "Stopping…")
        case .running(_, let owned): owned ? String(localized: "Running") : String(localized: "Running (started outside the app)")
        case .failed: String(localized: "Couldn't start")
        }
    }

    func record(in store: HostStore) -> HostRecord {
        if let existing = store.thisMac, existing.origin == origin { return existing }
        if let stale = store.thisMac { store.remove(stale.id) }
        return store.upsert(origin: origin, name: settings.name, kind: .thisMac)
    }

    func refresh() async {
        if startTask != nil || state == .starting || state == .stopping { return }
        let detected = await detect()
        guard !Task.isCancelled, startTask == nil, state != .starting, state != .stopping else { return }
        state = detected
    }

    private func detect() async -> State {
        guard await healthy() else { return .stopped }
        guard let record = consoleRecord(), alive(record.pid) else { return .running(pid: 0, owned: false) }
        return .running(pid: record.pid, owned: executable(of: record.pid) == bunURL.resolvingSymlinksInPath().path)
    }

    /// Every caller joins one start, which keeps going when a window closes or another Host is selected.
    func start() async throws {
        let task: Task<Void, any Error>
        if let startTask {
            task = startTask
        } else {
            task = Task {
                defer { self.startTask = nil }
                try await self.launch()
            }
            startTask = task
        }
        try await task.value
    }

    private func launch() async throws {
        guard FileManager.default.isExecutableFile(atPath: bunURL.path), FileManager.default.fileExists(atPath: mainScript.path) else {
            throw LocalHostProblem.noRuntime
        }
        state = .starting
        let booting = process?.isRunning == true ? process : nil
        if booting == nil {
            if await healthy() { state = await detect(); return }
            if portAnswers() {
                state = .stopped
                throw LocalHostProblem.portInUse(settings.port)
            }
        }
        do {
            let process = try booting ?? spawn()
            for _ in 0..<160 {
                try await Task.sleep(for: .milliseconds(500))
                guard process.isRunning else { throw LocalHostProblem.failed(String(localized: "The Host stopped while starting. Open the Host log for details.")) }
                if let record = consoleRecord(), record.pid == process.processIdentifier, await healthy() {
                    state = .running(pid: record.pid, owned: true)
                    askToKeepRunning()
                    return
                }
            }
            throw LocalHostProblem.failed(String(localized: "The Host didn't finish starting in time. Open the Host log for details."))
        } catch {
            state = .failed(error.localizedDescription)
            throw error
        }
    }

    private func spawn() throws -> Process {
        try FileManager.default.createDirectory(at: dataURL, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let process = Process()
        process.executableURL = bunURL
        process.arguments = ["--no-env-file", mainScript.path, "serve", "--data", dataURL.path, "--port", String(settings.port),
                             "--name", settings.name, "--console"] + (settings.publicURL.map { ["--url", $0] } ?? [])
        process.currentDirectoryURL = runtimeURL
        process.environment = environment()
        let log = try logHandle()
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log
        process.standardError = log
        process.terminationHandler = { _ in Task { @MainActor in await AppModel.shared.localHost.refresh() } }
        try process.run()
        try? log.close()
        self.process = process
        autoStart = true
        return process
    }

    func stop() async {
        guard case .running(let pid, _) = state, pid > 0, serves(pid) else { await refresh(); return }
        state = .stopping
        autoStart = false
        kill(pid, SIGTERM)
        for _ in 0..<80 where alive(pid) { try? await Task.sleep(for: .milliseconds(500)) }
        state = await detect()
    }

    func ensureRunning(progress: (String) -> Void) async throws {
        await refresh()
        try Task.checkCancellation()
        if !isRunning {
            guard autoStart || startTask != nil else { throw LocalHostProblem.stopped }
            progress(String(localized: "Starting the Host…"))
            try await start()
        }
        guard isRunning else { throw LocalHostProblem.stopped }
    }

    func prepareWorkspace(for host: HostRecord, progress: (String) -> Void) async throws -> URL {
        try await ensureRunning(progress: progress)
        let owned = isOwned
        let session = try await HostProbe.session(origin: origin, cookies: await WebsiteData.cookies(for: host, load: true))
        if session.paired { return host.home }
        guard owned, session.localEntry == true else { throw LocalHostProblem.startedOutside }
        progress(String(localized: "Signing in on this Mac…"))
        return try await requestGrant()
    }

    /// Decision 0313: this Mac's own window signs in without a page: the Host hands its link to this app, which redeems it for the device's cookie.
    func signIn(_ host: HostRecord, progress: (String) -> Void) async throws {
        let session = try await HostProbe.session(origin: origin, cookies: await WebsiteData.cookies(for: host, load: true))
        if session.paired { return }
        guard isOwned, session.localEntry == true else { throw LocalHostProblem.startedOutside }
        progress(String(localized: "Signing in on this Mac…"))
        try await redeem(requestGrant(), for: host)
    }

    /// The link is good for one sign-in; one that is signed in already leaves it.
    func redeem(_ link: URL, for host: HostRecord) async throws {
        if await signedIn(host) { return }
        guard let grant = link.fragment()?.split(separator: "/").dropFirst().first else { throw LocalHostProblem.failed(Self.noSignIn) }
        var request = URLRequest(url: origin.appending(path: "api/local-workspace"))
        request.httpMethod = "POST"
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["grant": String(grant), "name": String(localized: "OpenOx on this Mac")])
        let (_, response) = try await URLSession(configuration: .ephemeral).data(for: request)
        guard let response = response as? HTTPURLResponse, (200...201).contains(response.statusCode) else { throw LocalHostProblem.failed(Self.noSignIn) }
        let fields = Dictionary(uniqueKeysWithValues: response.allHeaderFields.compactMap { field in (field.key as? String).flatMap { key in (field.value as? String).map { (key, $0) } } })
        let store = WebsiteData.store(for: host.id).httpCookieStore
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: fields, for: origin) { await store.setCookie(cookie) }
    }

    private static var noSignIn: String { String(localized: "The Host didn't open a sign-in for this Mac. Try again in a moment.") }

    private func requestGrant() async throws -> URL {
        grantWaiter?.resume(throwing: CancellationError())
        grantWaiter = nil
        arrivedGrant = nil
        let attempt = UUID()
        grantAttempt = attempt
        defer { if grantAttempt == attempt { grantAttempt = nil } }
        var request = URLRequest(url: origin.appending(path: "api/local-entry"))
        request.httpMethod = "POST"
        request.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
        let (_, response) = try await URLSession(configuration: .ephemeral).data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 202 else {
            throw LocalHostProblem.failed(Self.noSignIn)
        }
        if let arrived = arrivedGrant {
            arrivedGrant = nil
            return arrived
        }
        return try await withCheckedThrowingContinuation { continuation in
            grantWaiter = continuation
            Task {
                try? await Task.sleep(for: .seconds(20))
                guard grantAttempt == attempt, let waiter = grantWaiter else { return }
                grantWaiter = nil
                waiter.resume(throwing: LocalHostProblem.failed(String(localized: "Signing in on this Mac took too long. Try again.")))
            }
        }
    }

    func receive(_ url: URL, model: AppModel) {
        guard HostAddress.isLoopback(url), url.scheme == "http" else { return }
        if url.port == settings.port, url.fragment()?.range(of: #"^/local-workspace/[a-f0-9]{64}(/home)?$"#, options: .regularExpression) != nil {
            NSApp.activate()
            if let waiter = grantWaiter {
                grantWaiter = nil
                waiter.resume(returning: url)
            } else if grantAttempt != nil {
                arrivedGrant = url
            } else if AppModel.nativeOnly {
                model.enter(with: url)
            } else {
                model.open(url, in: record(in: model.store))
            }
            model.showMainWindow?()
            return
        }
        if isConsoleLink(url) {
            NSApp.activate()
            model.showConsole(url)
        }
    }

    func isConsoleLink(_ url: URL) -> Bool {
        HostAddress.isLoopback(url) && url.scheme == "http" && url.port != settings.port
            && url.path(percentEncoded: false).range(of: #"^/host/[0-9a-fA-F-]{36}/?$"#, options: .regularExpression) != nil
    }

    func consoleLink(_ action: String) async throws -> URL {
        guard let record = consoleRecord(), alive(record.pid) else { throw LocalHostProblem.stopped }
        let socket = record.socket, expected = record.url
        let line = try await Task.detached { try UnixSocket.request(path: socket, line: "{\"action\":\"\(action)\"}\n") }.value
        struct Reply: Decodable { let url: String?; let error: String? }
        let reply = try JSONDecoder().decode(Reply.self, from: Data(line.utf8))
        guard let text = reply.url, let url = URL(string: text), let base = URL(string: expected), HostAddress.sameOrigin(url, base) else {
            throw LocalHostProblem.failed(reply.error ?? String(localized: "The Host console didn't answer."))
        }
        return url
    }

    /// Decision 0054: OPENOX_COMPUTER_PAGE in the launch settings gives the Host's workspace a Computer page in place of the console window.
    var computerPage: Bool { environment()["OPENOX_COMPUTER_PAGE"] == "1" }

    func computerPageURL(pairing: Bool) -> URL {
        var page = URLComponents(url: origin.appending(path: "/"), resolvingAgainstBaseURL: false)!
        page.fragment = pairing ? "/computer/pair" : "/computer"
        return page.url!
    }

    func signedIn(_ host: HostRecord) async -> Bool {
        (try? await HostProbe.session(origin: origin, cookies: await WebsiteData.cookies(for: host, load: true)))?.paired == true
    }

    var loginItemEnabled: Bool {
        get { access(keyPath: \.loginItemEnabled); return Self.loginItemStatus == .enabled }
        set { withMutation(keyPath: \.loginItemEnabled) { Self.setLoginItem(newValue) } }
    }

    /// Decision 0080: the login item as macOS has it; it may wait for the person's OK in System Settings.
    static var loginItemStatus: SMAppService.Status {
        #if DEBUG
        if let debugLoginItemStatus { return debugLoginItemStatus }
        #endif
        return SMAppService.mainApp.status
    }

    static var loginItemState: String {
        switch loginItemStatus {
        case .enabled: "enabled"
        case .requiresApproval: "requiresApproval"
        case .notFound: "notFound"
        default: "notRegistered"
        }
    }

    private static func setLoginItem(_ on: Bool) {
        #if DEBUG
        if debugLoginItemStatus != nil { return }
        #endif
        let change = on ? "on" : "off"
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch {
            let reason = error.localizedDescription
            Log.host.error("open at login \(change, privacy: .public) failed: \(reason, privacy: .public)")
        }
        let state = loginItemState
        Log.host.info("open at login \(change, privacy: .public): \(state, privacy: .public)")
    }

    #if DEBUG
    /// Automation (WR-10): the login item's state as macOS might report it; nothing is registered or removed meanwhile.
    static var debugLoginItemStatus: SMAppService.Status?
    #endif

    /// Decision 0080: OPENOX_ALWAYS_ON in the launch settings: the readings for the Host's Always-on card, and "Keep OpenOx running?".
    var alwaysOn: Bool { settings.environment["OPENOX_ALWAYS_ON"] == "1" }

    /// Decision 0080 (rule W8): asked once, the first time the app starts its Host on a new install.
    private func askToKeepRunning() {
        guard alwaysOn, !UserDefaults.standard.bool(forKey: Self.keepRunningAsked) else { return }
        UserDefaults.standard.set(true, forKey: Self.keepRunningAsked)
        AppModel.shared.showKeepRunning()
    }

    func environment() -> [String: String] {
        let inherited = ProcessInfo.processInfo.environment
        var environment = inherited.filter { ["HOME", "USER", "LOGNAME", "TMPDIR", "SHELL", "LANG", "LC_ALL", "SSH_AUTH_SOCK", "__CF_USER_TEXT_ENCODING"].contains($0.key) }
        environment["PATH"] = "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        environment["LANG"] = environment["LANG"] ?? "en_US.UTF-8"
        if AppModel.nativeOnly { for option in LocalHostSettings.window { environment[option] = "1" } }
        environment.merge(settings.environment) { _, new in new }
        environment["BROWSER"] = helperURL.path
        return environment
    }

    private func logHandle() throws -> FileHandle {
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let path = logURL.path
        if let size = try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int, size > 20_000_000 {
            try? FileManager.default.removeItem(atPath: path + ".1")
            try? FileManager.default.moveItem(atPath: path, toPath: path + ".1")
        }
        if !FileManager.default.fileExists(atPath: path) {
            FileManager.default.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let handle = try FileHandle(forWritingTo: logURL)
        try handle.seekToEnd()
        return handle
    }

    private func consoleRecord() -> ConsoleRecord? {
        guard let data = try? Data(contentsOf: dataURL.appending(path: "console.json")) else { return nil }
        return try? JSONDecoder().decode(ConsoleRecord.self, from: data)
    }

    private func healthy() async -> Bool {
        var request = URLRequest(url: origin.appending(path: "api/health"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 2)
        request.httpMethod = "GET"
        guard let (data, response) = try? await URLSession(configuration: .ephemeral).data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return String(decoding: data, as: UTF8.self).contains("\"ok\":true")
    }

    private func portAnswers() -> Bool {
        let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard socket >= 0 else { return false }
        defer { close(socket) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(UInt16(settings.port).bigEndian)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
        }
    }

    private func alive(_ pid: Int32) -> Bool { pid > 0 && (kill(pid, 0) == 0 || errno == EPERM) }

    private func executable(of pid: Int32) -> String? {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
        return URL(fileURLWithPath: String(cString: buffer)).resolvingSymlinksInPath().path
    }

    private func serves(_ pid: Int32) -> Bool {
        let arguments = Self.arguments(of: pid)
        guard let index = arguments.firstIndex(of: "--data"), arguments.indices.contains(index + 1) else { return false }
        return arguments.contains("serve")
            && URL(fileURLWithPath: arguments[index + 1]).standardizedFileURL.path == dataURL.standardizedFileURL.path
    }

    private static func arguments(of pid: Int32) -> [String] {
        var mib = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 0 else { return [] }
        var buffer = [UInt8](repeating: 0, count: size)
        guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0, size > MemoryLayout<Int32>.size else { return [] }
        let count = buffer.withUnsafeBytes { $0.load(as: Int32.self) }
        var index = MemoryLayout<Int32>.size
        while index < size, buffer[index] != 0 { index += 1 }
        while index < size, buffer[index] == 0 { index += 1 }
        var result: [String] = []
        var start = index
        while index < size, result.count < Int(count) {
            if buffer[index] == 0 {
                result.append(String(decoding: buffer[start..<index], as: UTF8.self))
                start = index + 1
            }
            index += 1
        }
        return result
    }
}

nonisolated enum UnixSocket {
    struct Failure: LocalizedError {
        let errorDescription: String?
    }

    static func request(path: String, line: String) throws -> String {
        let socket = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard socket >= 0 else { throw Failure(errorDescription: "socket") }
        defer { close(socket) }
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(socket, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { throw Failure(errorDescription: "path") }
        withUnsafeMutableBytes(of: &address.sun_path) { raw in
            raw.copyBytes(from: bytes)
            raw[bytes.count] = 0
        }
        let connected = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(socket, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard connected == 0 else { throw Failure(errorDescription: String(localized: "The Host console isn't answering.")) }
        let payload = Array(line.utf8)
        guard write(socket, payload, payload.count) == payload.count else { throw Failure(errorDescription: "write") }
        var reply = [UInt8]()
        var chunk = [UInt8](repeating: 0, count: 1024)
        while reply.count < 8192 {
            let count = read(socket, &chunk, chunk.count)
            if count <= 0 { break }
            reply.append(contentsOf: chunk[0..<count])
            if reply.contains(10) { break }
        }
        return String(decoding: reply, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
