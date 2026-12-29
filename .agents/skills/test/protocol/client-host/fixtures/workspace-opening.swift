import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// The app's own workspace view against a real Host, through a connection the test breaks. Nobody taps: whatever doesn't open by itself stays closed.
@main
struct OpeningJourney {
    struct Input: Decodable {
        let origin, control: URL
        let cookie, release: String
        let chat: Int
    }

    @Observable final class Stage { var phase = ScenePhase.active }

    struct Screen: View {
        let stage: Stage
        var body: some View { RootView().environment(AppModel.shared).environment(\.scenePhase, stage.phase) }
    }

    struct Failure: Error { let line: Int }

    static let app = AppModel.shared, stage = Stage()
    static let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760), styleMask: [.titled], backing: .buffered, defer: false)
    static var input: Input!, host: HostRecord!
    static var results: [String: Double] = [:]

    static var web: WKWebView? { app.webView }
    static var visible: Bool { (web?.navigationDelegate as? WorkspaceCoordinator)?.paint?.state == .visible }
    static weak var awake: WKWebView?

    static func main() async {
        // Nothing of this is on screen: without it macOS slows its timers down.
        let work = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "Opening journey")
        defer { ProcessInfo.processInfo.endActivity(work) }
        do { try await run() }
        catch {
            let page = await script("[document.readyState, document.hidden, document.body?.innerText.slice(0, 200), document.querySelector('#app')?.dataset.workspaceReady, document.querySelector('meta[name=openox-web]')?.content, performance.getEntriesByType('resource').map(r => r.name.split('/').pop().slice(0, 24) + ' ' + Math.round(r.startTime) + '-' + Math.round(r.responseEnd)).join(', ')].join(' | ')") as? String
            FileHandle.standardError.write(Data("Opening journey: \(error) after \(results); page \(page ?? "none"); saved \(OfflineShell.opens(host)) \(OfflineShell.opensFirst(host))\n".utf8))
            exit(1)
        }
        print(String(decoding: try! JSONSerialization.data(withJSONObject: results), as: UTF8.self))
        exit(0)
    }

    static func check(_ result: Bool, line: Int = #line) throws { if !result { throw Failure(line: line) } }
    static func rest(_ seconds: Double) async throws { try await Task.sleep(for: .seconds(seconds)) }

    /// Seconds until it holds, or -1.
    static func wait(_ seconds: Double, _ condition: () async -> Bool) async throws -> Double {
        let start = ContinuousClock.now
        while start.duration(to: .now) < .seconds(seconds) {
            window.contentView?.layoutSubtreeIfNeeded()
            if let web, web !== awake { awake = web; web.configuration.preferences.setValue(false, forKey: "pageVisibilityBasedProcessSuppressionEnabled") }
            if await condition() { let time = start.duration(to: .now) / .seconds(1); return (time * 10).rounded() / 10 }
            try await Task.sleep(for: .milliseconds(20))
        }
        return -1
    }

    static func ask(_ query: String) async throws {
        var url = URLComponents(url: input.control, resolvingAgainstBaseURL: false)!
        url.query = query
        _ = try await URLSession.shared.data(from: url.url!)
    }

    /// What the page answers, or nil when it doesn't within two seconds (its process may be gone).
    static func script(_ source: String) async -> Any? {
        guard let web else { return nil }
        return await withCheckedContinuation { reply in
            var waiting: CheckedContinuation<Any?, Never>? = reply
            func answer(_ value: Any?) { waiting?.resume(returning: value); waiting = nil }
            web.evaluateJavaScript(source) { value, _ in answer(value) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { answer(nil) }
        }
    }

    /// WebKit locks the page's copy with a key from the login keychain, which asks for the owner's password when it doesn't know the program. This one brings its own.
    static func bringKey() throws {
        let key = NSData(data: Data(repeating: 7, count: 16))
        let give: @convention(block) (AnyObject, WKWebView) -> NSData = { _, _ in key }
        let reply: @convention(block) (AnyObject, WKWebView, @escaping (NSData?) -> Void) -> Void = { _, _, answer in answer(key) }
        try check(class_addMethod(WorkspaceCoordinator.self, NSSelectorFromString("_webCryptoMasterKeyForWebView:"), imp_implementationWithBlock(give), "@@:@"))
        try check(class_addMethod(WorkspaceCoordinator.self, NSSelectorFromString("_webCryptoMasterKeyForWebView:completionHandler:"), imp_implementationWithBlock(reply), "v@:@@?"))
    }

    /// The app closed and started: nothing of the view or its connections is left.
    static func close() async throws {
        window.contentView = nil
        try check(await wait(5) { web == nil } >= 0)
        try await ask("drop=1")
    }

    static func start() { stage.phase = .active; window.contentView = NSHostingView(rootView: Screen(stage: stage)) }

    /// The system ends the page's process, as it does to free memory.
    static func lose() throws {
        guard let web, let pid = web.value(forKey: "_webProcessIdentifier") as? Int32, pid > 0 else { throw Failure(line: #line) }
        kill(pid, SIGKILL)
    }

    /// Connected: this page's own reads came from the Host, and it doesn't say it's away.
    static func live() async -> Bool {
        await script("!document.querySelector('[data-testid=connection-pill]:not([hidden])') && performance.getEntriesByType('resource').some(read => read.name.includes('/api/session') && read.responseEnd > 0)") as? Bool == true
    }

    static func forgetPage() { try? FileManager.default.removeItem(at: OfflineShell.folder(for: host.id)) }

    /// Open, with this device's page and copy, ready to open first. After a case that stayed closed, the app is ended and started, as a person would: its connections go too.
    static func settle() async throws {
        if try await wait(3, { visible }) < 0 { try await close(); try await ask("mode=ok&delay=0&kbps=0"); start() }
        try check(await wait(20) { visible } >= 0)
        try check(await wait(20) { OfflineShell.opensFirst(host) } >= 0)
        try await rest(1.5)
    }

    /// Nothing here keeps the web storage: only the app may hold it.
    static func signIn() async throws {
        let data = WebsiteData.store(for: host.id), pair = input.cookie.split(separator: "=", maxSplits: 1).map(String.init)
        try check(data.isPersistent)
        await data.httpCookieStore.setCookie(HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: pair[0], .value: pair[1], .maximumAge: "86400"])!)
    }

    static func run() async throws {
        input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true).resolvingSymlinksInPath()
        try check(folder.lastPathComponent.hasPrefix("workspace-opening-") && HostStore.directory.resolvingSymlinksInPath().path == folder.path)
        try check(HostAddress.isLoopback(input.origin) && Bundle.main.bundleIdentifier == nil && app.store.hosts.isEmpty && WorkspacePaint.enabled)
        try check(URL.libraryDirectory.resolvingSymlinksInPath().path.hasPrefix(folder.path + "/"))
        NSApplication.shared.setActivationPolicy(.prohibited)
        try bringKey()
        host = app.store.upsert(origin: input.origin, name: "Desk", kind: .remote)
        app.store.select(host.id)
        try await signIn()
        start()
        try check(await wait(20) { visible } >= 0)
        _ = await script("localStorage.setItem('ox.onboarded', '1'); localStorage.setItem('ox.whatsNew', '\(input.release)')")
        try await settle()

        // OWP-01: this device's page first, on a weak signal.
        try await close()
        try await ask("delay=200&kbps=900")
        start()
        results["cold"] = try await wait(12) { visible }
        try await rest(3)

        // FH-02: WebKit keeps no history for a page the app puts in from this device. What opens over it closes all the same.
        try check(await script("!!document.querySelector('meta[name=openox-offline]')") as? Bool == true)
        let sheet = "document.querySelector('dialog.settings-dialog[open]')"
        for (way, press) in [("button", "\(sheet).querySelector('[data-testid=settings-close]').click()"), ("key", "\(sheet).dispatchEvent(new Event('cancel', { cancelable: true }))"),
                             ("outside", "for (const type of ['pointerdown', 'click']) \(sheet).dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: 3, clientY: 3 }))")] {
            _ = await script("location.hash = '#/settings/general'")
            try check(await wait(8) { await script("!!\(sheet)") as? Bool == true } >= 0)
            try await rest(0.4)
            _ = await script(press)
            results["closes-\(way)"] = try await wait(3) { await script("!\(sheet)") as? Bool == true }
            if results["closes-\(way)"]! < 0 { _ = await script("location.hash = '#/main'"); try await rest(0.5) }
        }

        // OWP-02: the Host was updated. Once the page is there, how long does it go away for?
        let old = OfflineShell.saved(for: host.id)?.build
        try await close()
        try await ask("version=2")
        start()
        results["updated"] = try await wait(12) { visible }
        var away = 0.0, longest = 0.0, last = ContinuousClock.now
        let limit = ContinuousClock.now + .seconds(40)
        while .now < limit {
            try await Task.sleep(for: .milliseconds(20))
            let now = ContinuousClock.now
            away = visible ? 0 : away + last.duration(to: now) / .seconds(1)
            longest = max(longest, away)
            last = now
            guard let saved = OfflineShell.saved(for: host.id)?.build, saved != old, visible, OfflineShell.opensFirst(host),
                  await script("document.querySelector('meta[name=openox-web]').content") as? String == saved else { continue }
            results["updated-newest"] = 40 - (ContinuousClock.now.duration(to: limit) / .seconds(1)).rounded()
            break
        }
        results["updated-away"] = (longest * 10).rounded() / 10
        try await ask("delay=0&kbps=0")
        try await settle()

        // OWP-04: this device's page, while the Host restarts behind Tailscale.
        try await close()
        try await ask("mode=starting")
        start()
        results["restarting"] = try await wait(12) { visible }
        try await rest(3)
        results["restarting-kept"] = visible ? 1 : 0
        try await ask("mode=ok")
        results["restarting-live"] = try await wait(20) { await live() && visible }

        // OWP-07: the page's process ends in front, with the connections it had dead as well, twice in a row, and in the background.
        try await settle()
        _ = await script("location.hash = '#/c/\(input.chat)'")
        try check(await wait(5) { web?.url?.fragment == "/c/\(input.chat)" } >= 0)
        try await rest(1)
        try lose()
        results["lost"] = try await wait(12) { !visible } < 0 ? -1 : try await wait(12) { visible }
        results["lost-place"] = web?.url?.fragment == "/c/\(input.chat)" ? 1 : 0
        try await settle()
        try await ask("die=1")
        try lose()
        try check(await wait(5) { !visible } >= 0)
        results["lost-dead"] = try await wait(12) { visible }
        results["lost-dead-live"] = try await wait(20) { await live() && visible }
        try await settle()
        try lose()
        try check(await wait(5) { !visible } >= 0)
        try check(await wait(5) { (web?.value(forKey: "_webProcessIdentifier") as? Int32 ?? 0) > 0 } >= 0)
        try lose()
        try await rest(0.3)
        results["lost-twice"] = try await wait(20) { visible }
        try await settle()
        stage.phase = .background
        try await rest(0.3)
        try lose()
        try await rest(2)
        results["lost-away-untouched"] = !visible && web != nil && (web?.value(forKey: "_webProcessIdentifier") as? Int32 ?? 0) == 0 ? 1 : 0
        stage.phase = .active
        results["lost-away"] = try await wait(12) { visible }

        // OWP-06 and OWP-05: a load whose connection dies, unnoticed or as the phone changes network, and a first connection that never answers.
        for (name, noticed) in [("died", false), ("changed-network", true)] {
            try await settle()
            forgetPage()
            try await close()
            try await ask("delay=700&kbps=1500")
            start()
            try check(await wait(12) { web?.isLoading == true } >= 0)
            try await rest(0.3)
            try check(web?.isLoading == true && !visible)
            try await ask("die=1&delay=0&kbps=0")
            if noticed { NotificationCenter.default.post(name: Notification.Name("OpenOxNetworkChanged"), object: nil) }
            results[name] = try await wait(20) { visible }
        }
        try await settle()
        forgetPage()
        try await close()
        try await ask("mode=silent")
        start()
        try await rest(6.5)
        try await ask("die=1&mode=ok")
        results["first-timeout"] = try await wait(20) { visible }

        // OWP-03: no page on this device, and the Host isn't up yet: nothing listens, or Tailscale answers for it.
        for mode in ["refused", "starting"] {
            try await settle()
            forgetPage()
            try await close()
            try await ask("mode=\(mode)")
            start()
            try await rest(4)
            try check(!visible)
            try await ask("mode=ok")
            results["late-\(mode)"] = try await wait(20) { visible }
        }

        // OWP-08: left while it opens on a silent connection; the time away doesn't count.
        try await settle()
        forgetPage()
        try await close()
        try await ask("delay=400&kbps=300")
        start()
        try check(await wait(12) { web != nil } >= 0)
        stage.phase = .background
        try await rest(6)
        stage.phase = .active
        try await rest(0.6)
        results["left-and-back-patient"] = (web?.navigationDelegate as? WorkspaceCoordinator)?.paint?.state == .delayed ? 0 : 1
        try await ask("delay=0&kbps=0")
        results["left-and-back"] = try await wait(35) { visible }
        try await close()
    }
}
