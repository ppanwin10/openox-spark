import AppKit
import WebKit
@testable import WorkspaceApp

/// The Mac app started where nobody can see its window (behind the lock screen, on another desktop), with a real Host's workspace page.
@main
struct UnseenStart {
    @MainActor
    static func main() async throws {
        Quiet.begin()
        struct Input: Decodable { let origin: URL; let cookie: String }
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true).resolvingSymlinksInPath(), app = NSApplication.shared
        guard folder.lastPathComponent.hasPrefix("workspace-unseen-"), HostStore.directory.resolvingSymlinksInPath().path == folder.path,
              Bundle.main.bundleIdentifier == nil, app.activationPolicy() == .prohibited, app.windows.isEmpty, HostAddress.isLoopback(input.origin),
              AppModel.shared.store.hosts.isEmpty, let paint = WorkspacePaint.make() else { fatalError("not isolated") }
        defer { UserDefaults.standard.removeObject(forKey: "selectedHost") }
        let host = AppModel.shared.store.upsert(origin: input.origin, name: "Desk", kind: .thisMac)
        AppModel.shared.store.select(host.id)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let pair = input.cookie.split(separator: "=", maxSplits: 1).map(String.init)
        await config.websiteDataStore.httpCookieStore.setCookie(HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: pair[0], .value: pair[1]])!)
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 820), configuration: config)
        let coordinator = WorkspaceCoordinator(host: host, start: nil, failed: { print("failed \($0)") })
        coordinator.paint = paint
        coordinator.attach(web)
        defer { coordinator.dismantle(web) }
        paint.begin()
        web.load(URLRequest(url: host.home))
        let end = ContinuousClock.now + .seconds(12)
        while paint.state == .opening, .now < end { try await Task.sleep(for: .milliseconds(50)) }
        let hidden = try await web.evaluateJavaScript("document.hidden") as? Bool ?? false
        let loaded = try await web.evaluateJavaScript("!!document.querySelector('[data-testid=composer-input]')") as? Bool ?? false
        print("hidden \(hidden), loaded \(loaded), \(paint.state)")
    }
}
