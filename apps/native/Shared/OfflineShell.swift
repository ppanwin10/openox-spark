import Foundation
import OSLog
#if os(iOS)
import UIKit
import WebKit
#endif

/// Decision 0081: the Host's web page as one file (`/offline.html`), saved after a live load and opened at the Host's own address when the Host can't be
/// reached, in that Host's web storage, where the page keeps its encrypted copy and its queue. Nothing here is user data: the page tells the app whether it
/// keeps a copy for this Host (`openoxNative.offlineCopy(exists)`), and the saved page opens only when it does.
enum OfflineShell {
    /// A larger page isn't saved.
    nonisolated static let limit = 20 * 1024 * 1024

    nonisolated struct Saved: Codable, Sendable {
        let build: String
        let savedAt: Date
        let size: Int
    }

    private nonisolated enum Fetched: Sendable { case page(Data, build: String, opens: Bool), unchanged, gone, unusable, skipped }

    /// After a fetch: the Host's own page is on this device, the Host has none for a device to keep, or it couldn't be had now.
    nonisolated enum Kept: Sendable { case here, none, later }

    /// The fetch under way for each Host: one at a time, and whoever else needs it waits for the same one.
    private static var fetching: [UUID: Task<Kept, Never>] = [:]
    /// When the page here was last known to be the Host's own.
    private static var current: [UUID: ContinuousClock.Instant] = [:]

    nonisolated static func folder(for id: UUID) -> URL {
        HostStore.directory.appending(path: "OfflineShell/\(id.uuidString)", directoryHint: .isDirectory)
    }

    private nonisolated static func page(in folder: URL) -> URL { folder.appending(path: "offline.html") }
    private nonisolated static func info(in folder: URL) -> URL { folder.appending(path: "shell.json") }
    private nonisolated static func marker(in folder: URL) -> URL { folder.appending(path: "copy") }
    private nonisolated static func fast(in folder: URL) -> URL { folder.appending(path: "fast") }

    /// Whether the saved page opens for this Host in place of "Can't reach": it's saved and the page keeps a copy here. Never for this Mac's own Host.
    static func opens(_ host: HostRecord) -> Bool {
        guard host.kind != .thisMac else { return false }
        let folder = folder(for: host.id)
        return FileManager.default.fileExists(atPath: marker(in: folder).path) && FileManager.default.fileExists(atPath: page(in: folder).path)
    }

    /// Decision 0105 (1c): the saved page also opens first, at once, while the Host is checked, when the page last said its Host has fast opening on, and
    /// only when the saved page is the build that said so: an older one (a Host rolled back, or its page not saved yet) wouldn't know it's opening.
    static func opensFirst(_ host: HostRecord) -> Bool {
        guard host.kind == .remote, opens(host), let marked = try? String(contentsOf: fast(in: folder(for: host.id)), encoding: .utf8), !marked.isEmpty else { return false }
        return marked == saved(for: host.id)?.build
    }

    /// Decision 0105 (1c): the page reports whether its Host has fast opening on (with a copy kept, and the page's build known to it), with its build.
    static func setFastOpen(_ on: Bool, build: String, for host: HostRecord) {
        guard host.kind == .remote else { return }
        let folder = folder(for: host.id), file = fast(in: folder)
        if on {
            guard build.range(of: #"^[0-9A-Za-z_-]{1,64}$"#, options: .regularExpression) != nil,
                  (try? String(contentsOf: file, encoding: .utf8)) != build else { return }
            prepare(folder)
            try? Data(build.utf8).write(to: file, options: .atomic)
        } else {
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            try? FileManager.default.removeItem(at: file)
        }
        Log.workspace.info("fast opening host=\(host.address, privacy: .public) on=\(on) build=\(on ? build : "-", privacy: .public)")
    }

    /// The saved page, when it opens for this Host.
    static func page(for host: HostRecord) -> Data? {
        guard opens(host), let data = try? Data(contentsOf: page(in: folder(for: host.id))), !data.isEmpty, data.count <= limit else { return nil }
        return data
    }

    static func saved(for id: UUID) -> Saved? {
        let folder = folder(for: id)
        guard FileManager.default.fileExists(atPath: page(in: folder).path), let data = try? Data(contentsOf: info(in: folder)) else { return nil }
        return try? decoder.decode(Saved.self, from: data)
    }

    /// The page reports whether it keeps a copy for this Host: after it first saves one, and after wiping one.
    static func setCopy(_ exists: Bool, for host: HostRecord) {
        let folder = folder(for: host.id), file = marker(in: folder)
        if exists {
            guard !FileManager.default.fileExists(atPath: file.path) else { return }
            prepare(folder)
            try? Data().write(to: file, options: .atomic)
        } else {
            try? FileManager.default.removeItem(at: file)
        }
        Log.workspace.info("offline copy host=\(host.address, privacy: .public) exists=\(exists)")
    }

    /// Everything kept for a Host, when it's removed from the app.
    static func remove(_ id: UUID) {
        try? FileManager.default.removeItem(at: folder(for: id))
    }

    /// After a live load: fetches the Host's page and saves it when its build is new; a Host that no longer offers it (404, the gate is off) has it deleted.
    static func refresh(_ host: HostRecord) { _ = fetching(host) }

    /// Decision 0294: waits until the Host's own page is on this device, on a new connection each time one gets nowhere. One fetched a moment ago will do, unless `now`.
    static func update(_ host: HostRecord, now: Bool = false) async -> Kept {
        for wait in [0, 2, 5] {
            try? await Task.sleep(for: .seconds(wait))
            if !now, let known = current[host.id], known.duration(to: .now) < .seconds(20) { return .here }
            let kept = await fetching(host).value
            if kept != .later { return kept }
        }
        return .later
    }

    private static func fetching(_ host: HostRecord) -> Task<Kept, Never> {
        guard host.kind != .thisMac else { return Task { Kept.none } }
        if let under = fetching[host.id] { return under }
        let known = saved(for: host.id)?.build
        let task = Task<Kept, Never> {
            defer { fetching[host.id] = nil }
            let fetched = await fetch(origin: host.origin, fingerprint: host.caFingerprint, known: known)
            // Removed from the app meanwhile: nothing is written for it.
            guard AppModel.shared.store.hosts.contains(where: { $0.id == host.id }) else { return .none }
            let folder = folder(for: host.id)
            switch fetched {
            case .page(let data, let build, let opens):
                do {
                    prepare(folder)
                    try data.write(to: page(in: folder), options: .atomic)
                    try encoder.encode(Saved(build: build, savedAt: .now, size: data.count)).write(to: info(in: folder), options: .atomic)
                    // The Host says this page opens first too: it does so from the next start on, without having been shown before.
                    if opens, WorkspacePaint.enabled, FileManager.default.fileExists(atPath: fast(in: folder).path) { setFastOpen(true, build: build, for: host) }
                    Log.workspace.info("offline page saved host=\(host.address, privacy: .public) build=\(build, privacy: .public) bytes=\(data.count)")
                } catch {
                    Log.workspace.warning("offline page not saved host=\(host.address, privacy: .public) error=\(error.localizedDescription, privacy: .public)")
                    return .later
                }
            case .unchanged: break
            case .gone:
                if FileManager.default.fileExists(atPath: page(in: folder).path) {
                    try? FileManager.default.removeItem(at: page(in: folder))
                    try? FileManager.default.removeItem(at: info(in: folder))
                    Log.workspace.info("offline page removed host=\(host.address, privacy: .public)")
                }
                return .none
            case .unusable: return .none
            case .skipped: return .later
            }
            current[host.id] = .now
            return .here
        }
        fetching[host.id] = task
        return task
    }

    /// The saved page is a copy of what the Host serves, so it isn't backed up.
    private static func prepare(_ folder: URL) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var root = folder.deletingLastPathComponent()
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
    }

    /// The build is checked before the page's bytes are read, so an unchanged page costs only its headers.
    @concurrent private nonisolated static func fetch(origin: URL, fingerprint: String?, known: String?) async -> Fetched {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 120
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration, delegate: ProbeDelegate(origin: origin, fingerprint: fingerprint), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let request = URLRequest(url: origin.appending(path: "offline.html"), cachePolicy: .reloadIgnoringLocalCacheData)
            let (bytes, response) = try await session.bytes(for: request)
            guard let response = response as? HTTPURLResponse else { return .skipped }
            if response.statusCode == 404 { return .gone }
            guard response.statusCode == 200 else { return .skipped }
            guard response.mimeType == "text/html", let build = response.value(forHTTPHeaderField: "x-openox-build"),
                  build.range(of: #"^[0-9A-Za-z_-]{1,64}$"#, options: .regularExpression) != nil else { return .unusable }
            if build == known { return .unchanged }
            guard response.expectedContentLength <= limit else { return .unusable }
            var data = Data(), chunk: [UInt8] = []
            chunk.reserveCapacity(1 << 16)
            for try await byte in bytes {
                chunk.append(byte)
                guard chunk.count == 1 << 16 else { continue }
                data.append(contentsOf: chunk)
                chunk.removeAll(keepingCapacity: true)
                if data.count > limit { return .unusable }
            }
            data.append(contentsOf: chunk)
            guard data.count <= limit, data.range(of: Data(#"name="openox-offline""#.utf8)) != nil else { return .unusable }
            return .page(data, build: build, opens: response.value(forHTTPHeaderField: "x-openox-opens") == "1")
        } catch {
            return .skipped
        }
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}

#if os(iOS)
extension OfflineShell {
    /// Decision 0105 (1c): leaving the foreground, the page writes what its copy doesn't have yet (the app may be closed in the background before the page's
    /// own next write), so the next opening shows what was last seen. The app stays up until the page answers, at most 5 s. Only with fast opening (the
    /// page answers at once otherwise).
    static func keepCopy(in webView: WKWebView?) {
        guard let webView else { return }
        let time = BackgroundTime()
        time.id = UIApplication.shared.beginBackgroundTask(withName: "openox.keep-copy") { time.end() }
        webView.callAsyncJavaScript("return window.openoxKeepCopy ? await window.openoxKeepCopy() : null", arguments: [:], in: nil, in: .page) { result in
            if case .success(let kept) = result, kept as? Bool == true { Log.workspace.info("copy written before the background") }
            time.end()
        }
        Task { try? await Task.sleep(for: .seconds(5)); time.end() }
    }
}

/// The time the app asked for while it goes into the background, given back once.
private final class BackgroundTime {
    var id = UIBackgroundTaskIdentifier.invalid
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
#endif

/// Decision 0081: files chosen for messages that wait for the Host, kept on this device across restarts until they're sent (the iPhone app's
/// `openoxNative.keep(id)`).
enum OfflineQueue {
    nonisolated static func folder(for id: UUID) -> URL {
        HostStore.directory.appending(path: "OfflineQueue/\(id.uuidString)", directoryHint: .isDirectory)
    }

    static func remove(_ id: UUID) {
        try? FileManager.default.removeItem(at: folder(for: id))
    }
}
