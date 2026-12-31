import AppKit
import WebKit
@testable import WorkspaceApp

@main
struct InterruptionJourney {
    enum Failure: Error { case isolation(Int), timeout(Int), page(Int) }

    @MainActor
    static func main() async {
        Quiet.begin()
        do { try await run() }
        catch {
            FileHandle.standardError.write(Data("Space interruption: \(error)\n".utf8))
            exit(1)
        }
    }

    @MainActor
    static func run() async throws {
        let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true).resolvingSymlinksInPath()
        let app = NSApplication.shared
        guard folder.lastPathComponent.hasPrefix("workspace-interruption-"),
              HostStore.directory.resolvingSymlinksInPath().path == folder.path else { throw Failure.isolation(#line) }
        guard Bundle.main.bundleIdentifier == nil, app.activationPolicy() == .prohibited, !app.isActive, app.windows.isEmpty else { throw Failure.isolation(#line) }
        guard let origin = URL(string: CommandLine.arguments.last ?? ""), HostAddress.isLoopback(origin),
              UserDefaults.standard.object(forKey: "selectedHost") == nil, let paint = WorkspacePaint.make() else { throw Failure.isolation(#line) }
        defer { UserDefaults.standard.removeObject(forKey: "selectedHost") }
        let model = AppModel.shared
        guard model.store.hosts.isEmpty, !model.localHost.autoStart else { throw Failure.isolation(#line) }
        guard model.localHost.origin == origin else { throw Failure.isolation(#line) }
        let host = model.store.upsert(origin: origin, name: "Desk", kind: .thisMac)
        model.store.select(host.id)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 560), configuration: config)
        var stopped = 0
        let coordinator = WorkspaceCoordinator(host: host, start: nil, failed: { _ in stopped += 1 })
        coordinator.paint = paint
        coordinator.attach(web)
        defer { coordinator.dismantle(web) }
        func wait(line: Int = #line, _ ready: () async throws -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(6)
            while try await !ready() {
                guard .now < deadline else { throw Failure.timeout(line) }
                try await Task.sleep(for: .milliseconds(30))
            }
        }
        guard let chat = URL(string: "#/c/7", relativeTo: host.home)?.absoluteURL else { throw Failure.page(#line) }
        paint.begin()
        try await wait { paint.state == .delayed }
        let ordinary = paint.message
        web.load(URLRequest(url: chat))
        try await wait { paint.state == .visible && !web.isLoading }
        coordinator.webViewWebContentProcessDidTerminate(web)
        try await wait { paint.asks == 1 }
        web.load(URLRequest(url: chat))
        try await wait { paint.state == .visible && !web.isLoading }
        guard try await web.evaluateJavaScript("document.body.innerText.trim()") as? String == "Visit 2",
              web.url?.fragment == "/c/7", stopped == 0 else { throw Failure.page(#line) }
        _ = try await web.evaluateJavaScript("history.pushState(null, '', '#/spaces/room')")
        try await wait { web.url?.fragment == "/spaces/room" }
        coordinator.webViewWebContentProcessDidTerminate(web)
        try await Task.sleep(for: .seconds(2.5))
        let live = stopped == 1 && paint.asks == 1 ? "live stopped" : "live retried"
        paint.begin()
        try await wait { paint.state == .delayed }
        guard paint.message != ordinary else { throw Failure.page(#line) }
        web.load(URLRequest(url: host.home))
        try await wait { paint.state == .visible && !web.isLoading }
        guard web.url == host.home, try await web.evaluateJavaScript("document.body.innerText.trim()") as? String == "Visit 3" else {
            throw Failure.page(#line)
        }
        paint.begin()
        try await wait { paint.state == .delayed }
        guard paint.message == ordinary else { throw Failure.page(#line) }

        let rulesURL = folder.appending(path: "rules")
        try FileManager.default.createDirectory(at: rulesURL, withIntermediateDirectories: false)
        let store: WKContentRuleListStore? = WKContentRuleListStore(url: rulesURL)
        let rules: WKContentRuleList? = try await store?.compileContentRuleList(forIdentifier: "trial", encodedContentRuleList: KeptRules.source)
        let words = ["done": "Done", "showLive": "Show live", "line": "Saved", "back": "Back", "needsHost": "Offline", "startupError": "Startup"]
        var endings: [KeptViewer.Ending] = []
        guard let rules, let viewer = KeptViewer(hostID: host.id, pageID: "test", workspace: web, page: Data("<button>Sample</button>".utf8),
            opening: ["name": "Room", "policy": "sandbox allow-scripts; default-src 'none'", "text": words, "reads": [], "sources": []],
            rules: rules, ended: { endings.append($0) }) else { throw Failure.page(#line) }
        model.keptViewer = viewer
        let saved = KeptCoordinator(viewer: viewer)
        let page = saved.makeWebView()
        defer { saved.dismantle(page) }
        guard viewer.phase == .loaded else { throw Failure.page(#line) }
        try await wait { !page.isLoading && page.url == viewer.address }
        guard try await page.evaluateJavaScript("document.body.innerText.trim()") as? String == "Sample" else { throw Failure.page(#line) }
        saved.webViewWebContentProcessDidTerminate(page)
        let kept = model.keptViewer === viewer && endings.isEmpty && viewer.phase == .interrupted ? "saved retained" : "saved dismissed"
        viewer.close(.done)
        viewer.close(.closed)
        guard model.store.selectedID == host.id, model.keptViewer == nil else { throw Failure.isolation(#line) }
        func linked(_ data: Data, version: Int? = nil, reads: [[String: Any]] = [], sources: [[String: Any]] = []) -> KeptViewer? {
            var opening: [String: Any] = ["name": "Linked", "policy": "sandbox allow-scripts; default-src 'none'", "text": words,
                                          "portable": true, "reads": reads, "sources": sources]
            opening["portableVersion"] = version
            return KeptViewer(hostID: host.id, pageID: "linked", workspace: web, page: data, opening: opening,
                              rules: rules, ended: { endings.append($0) })
        }
        let small = Data("<button>Choose</button>".utf8)
        var large = Data(repeating: 32, count: 4 * 1024 * 1024)
        large.append(small)
        guard !NativeKept.portable(host), linked(large) == nil, linked(small, version: 4) == nil,
              linked(Data(count: 16 * 1024 * 1024 + 1), version: 2) == nil,
              linked(Data(count: 48 * 1024 * 1024), version: 3) != nil,
              linked(Data(count: 48 * 1024 * 1024 + 1), version: 3) == nil,
              linked(small, version: 3, reads: [["slot": "notes", "value": "One"]]) == nil,
              linked(small, version: 3, sources: [["arguments": ["title": "One"], "value": "Two"]]) == nil,
              linked(small, version: 2, reads: [["slot": "notes", "value": "One"]]) == nil,
              linked(small, version: 2, sources: [["arguments": ["title": "One"], "value": "Two"]]) == nil else { throw Failure.page(#line) }
        for fail in [false, true] {
            guard let original = fail ? linked(small) : linked(large, version: 2) else { throw Failure.page(#line) }
            model.keptViewer = original
            let link = KeptCoordinator(viewer: original)
            let document = link.makeWebView()
            defer { link.dismantle(document) }
            guard original.phase == .opening, let first = link.initialNavigation else { throw Failure.page(#line) }
            if fail {
                link.webView(document, didFailProvisionalNavigation: first, withError: URLError(.cannotLoadFromNetwork))
                link.webView(document, didFinish: first)
                guard original.phase == .failed else { throw Failure.page(#line) }
            } else {
                try await wait { original.phase == .loaded && !document.isLoading && document.url == original.address }
                guard try await document.evaluateJavaScript("document.querySelector('button')?.textContent") as? String == "Choose",
                      document.configuration.defaultWebpagePreferences.isLockdownModeEnabled,
                      !document.configuration.websiteDataStore.isPersistent else { throw Failure.page(#line) }
                link.webView(document, didFail: first, withError: URLError(.cancelled))
                guard original.phase == .loaded else { throw Failure.page(#line) }
            }
            guard model.keptViewer === original else { throw Failure.page(#line) }
            original.close(.done)
        }
        guard endings == [.done, .done, .done], model.keptViewer == nil else { throw Failure.page(#line) }

        // OWP-05: a page that arrives while the next start waits is kept. The third in a row gives up after 12 seconds and waits for two.
        func wait(seconds: Double, line: Int = #line, _ ready: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(seconds)
            while !ready() {
                guard .now < deadline else { throw Failure.timeout(line) }
                try await Task.sleep(for: .milliseconds(30))
            }
        }
        paint.fresh()
        let before = paint.asks
        for (turn, late) in [30.0, 30, 13.6].enumerated() {
            paint.begin()
            web.load(URLRequest(url: host.home.appending(queryItems: [URLQueryItem(name: "late", value: "\(late)")])))
            if turn < 2 { try await wait(seconds: 14) { paint.asks == before + turn + 1 } }
        }
        try await wait(seconds: 16) { paint.state == .visible }
        try await Task.sleep(for: .seconds(2.5))
        let kept2 = paint.asks == before + 2 && paint.state == .visible ? "late page kept" : "late page closed"

        // OWP-07: a Space that no longer answers is left to the person, like one that ended.
        _ = try await web.evaluateJavaScript("history.pushState(null, '', '/#/spaces/room')")
        try await wait(seconds: 6) { web.url?.fragment == "/spaces/room" && web.url?.query == nil }
        web.evaluateJavaScript("setTimeout(() => { const end = Date.now() + 13000; while (Date.now() < end); }, 0)") { _, _ in }
        try await Task.sleep(for: .milliseconds(300))
        paint.leaveFront()
        paint.resume()
        try await wait(seconds: 12) { stopped == 2 || paint.asks > before + 2 }
        let frozen = stopped == 2 && paint.asks == before + 2 ? "frozen Space left" : "frozen Space started again"

        let cut = URL(string: "https://127.0.0.1:\(UserDefaults.standard.integer(forKey: "CutOffPort"))")!
        var handshake = "cut handshake answered"
        do { _ = try await HostProbe.soonest(origin: cut, cookies: [], connectionID: nil, caFingerprint: nil, tries: 0) }
        catch HostProbeError.unreachable { handshake = "cut handshake unreachable" }
        catch { handshake = "cut handshake: \(error)" }
        guard !app.isActive, app.windows.allSatisfy({ !$0.isVisible }) else { throw Failure.isolation(#line) }
        print([live, kept, "linked navigation settled", "closed once each", kept2, frozen, handshake].joined(separator: ", "))
    }
}
