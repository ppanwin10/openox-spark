import OSLog
import SwiftUI
import WebKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

struct Popup: Identifiable {
    let id = UUID()
    let webView: WKWebView
    let coordinator: WorkspaceCoordinator
}

@MainActor
private final class SpeechBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let dictation = Dictation(engines: .apple)
    /// For a page from before decision 0301.
    private var older: AnyObject?
    let host: HostRecord
    weak var view: WKWebView?

    init(host: HostRecord, view: WKWebView) {
        self.host = host
        self.view = view
        if #available(macOS 26, iOS 26, *) { older = AppleSpeech() }
    }

    var busy: Bool {
        if #available(macOS 26, iOS 26, *), (older as? AppleSpeech)?.busy == true { return true }
        return dictation.busy
    }

    func cancel() {
        dictation.cancel()
        if #available(macOS 26, iOS 26, *) { (older as? AppleSpeech)?.cancel() }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        var source = URLComponents()
        source.scheme = origin.protocol
        source.host = origin.host
        if origin.port != 0 { source.port = origin.port }
        guard let view, view === message.webView, message.frameInfo.isMainFrame, let url = source.url, host.owns(url),
              let page = view.url, host.owns(page), ["/", "/index.html"].contains(page.path),
              AppModel.shared.webView === view, AppModel.shared.store.selectedID == host.id,
              let body = message.body as? [String: String] else { replyHandler(nil, "refused"); return }
        Task { @MainActor in
            if body["action"] == "settings" { SpeechSettings.open(body["pane"] == "speech"); replyHandler("", nil); return }
            if let answer = await dictation.answer(body) { replyHandler(answer, nil); return }
            guard #available(macOS 26, iOS 26, *), let older = older as? AppleSpeech else {
                if body["action"] == "status" { replyHandler("unsupported", nil) } else { replyHandler(nil, "speech unavailable") }
                return
            }
            do { replyHandler(try await older.handle(body), nil) }
            catch { replyHandler(nil, "speech unavailable") }
        }
    }
}

/// The page of the system's settings where a refused permission is given.
enum SpeechSettings {
    static func open(_ speech: Bool) {
        #if os(iOS)
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
        #else
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(speech ? "Privacy_SpeechRecognition" : "Privacy_Microphone")") else { return }
        NSWorkspace.shared.open(url)
        #endif
    }
}

final class WorkspaceCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    struct StoppedSpace: Error {}

    static let bridgeName = "openoxNative"
    private static let speechName = "openoxNativeSpeech"
    private var cancelSpeech: (() -> Void)?

    let host: HostRecord
    var failed: (any Error) -> Void
    /// Decision 0081: check the Host again; `true` when the saved page asked (`openoxNative.retry()`, its Try again), `false` for a navigation held
    /// on it.
    var retry: (_ pageAsked: Bool) -> Void = { _ in }
    /// Decision 0081: this view shows the Host's saved page, opened at its address in its storage while the Host can't be reached.
    let offline: Bool
    /// Decision 0105 (1c): this view opened the saved page at once while the Host is checked; the page goes live in place, so from then on it's a live view.
    let opening: Bool
    /// Decision 0105 (1c): the saved page, opening, has no copy to show (or isn't there any more): the app opens the Host as before.
    var openingFailed: () -> Void = {}
    /// Decision 0294: the Host's newer page is on this device now; it opens in place of this live one, at the address given.
    var renewed: (URL) -> Void = { _ in }
    private let start: NavigationRequest?
    private let isPopup: Bool
    #if os(macOS)
    /// Decision 0313: this is the page inside the app's own window; what it says is for that window alone.
    weak var inside: WorkspaceInside?
    private var within: Bool { inside != nil }
    #else
    private let within = false
    #endif
    private var handled: UUID?
    private weak var webView: WKWebView?
    weak var paint: WorkspacePaint?
    private var destinations: [ObjectIdentifier: URL] = [:]
    /// The saved page's own load, which is the one navigation to the Host's address this view lets through while offline.
    private var savedLoadPending = false
    private var savedNavigation: WKNavigation?
    #if os(iOS)
    /// Round 5: the "+" sheet's system pickers and uploads from disk.
    private var files: NativeFiles?
    #endif
    /// Decision 0064: why the Host can't be reached, as this device finds it.
    private var probe: NativeProbe?
    private var model: AppModel { .shared }
    private var offersSignOut: Bool {
        AppModel.nativeHostSwitch && !isPopup && !offline && (host.kind == .remote || host.kind == .thisMac) &&
            (host.origin.scheme == "https" || HostAddress.isLoopback(host.origin))
    }

    init(host: HostRecord, start: NavigationRequest?, offline: Bool = false, opening: Bool = false, isPopup: Bool = false, failed: @escaping (any Error) -> Void) {
        self.host = host
        self.start = start
        self.offline = offline
        self.opening = opening && !offline
        self.isPopup = isPopup
        self.failed = failed
    }

    func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WebsiteData.store(for: host.id)
        configuration.applicationNameForUserAgent = Self.userAgent
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.preferences.isElementFullscreenEnabled = true
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        #if os(macOS)
        let bridge = inside?.script(handler: Self.bridgeName, version: Self.version) ?? bridgeScript(leave: Self.offersLeave(host), opening: opening)
        #else
        let bridge = bridgeScript(leave: Self.offersLeave(host), opening: opening)
        #endif
        configuration.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if os(iOS)
        // Decision 0085: an away chat's page is on the app's scheme too.
        if host.kind == .thisIPhone || host.kind == .away { configuration.setURLSchemeHandler(PhoneScheme.shared, forURLScheme: PhoneCore.scheme) }
        let view = WKWebView(frame: .zero, configuration: configuration)
        #else
        let view = AppModel.nativeHostSwitch && !within ? HostShortcutWebView(frame: .zero, configuration: configuration)
            : WKWebView(frame: .zero, configuration: configuration)
        #endif
        #if DEBUG && os(macOS)
        view.keepRenderingForAutomation()
        #endif
        attach(view)
        paint?.begin(view)
        Log.workspace.info("web view created host=\(self.host.address, privacy: .public)")
        if offline {
            openSaved(in: view)
        } else if opening {
            // Decision 0105 (1c): at the link's place when the app was opened by one (WorkspaceView passes only a place in the workspace's page).
            handled = start?.id
            openSaved(in: view, at: start?.url)
        } else if let start {
            handled = start.id
            view.load(URLRequest(url: start.url))
        }
        return view
    }

    /// Decision 0081: the saved page at the Host's own address, so it runs as the Host's page with that Host's storage and the same bridge. Decision 0105 (1c):
    /// opening, at the place given.
    private func openSaved(in view: WKWebView, at place: URL? = nil) {
        guard let page = OfflineShell.page(for: host) else {
            // Gone since the check (the page cleared its copy, or the Host stopped offering it): "Can't reach", as without one; opening, the Host as before.
            Log.workspace.warning("offline page missing host=\(self.host.address, privacy: .public)")
            DispatchQueue.main.async { if self.opening { self.openingFailed() } else { self.failed(URLError(.resourceUnavailable)) } }
            return
        }
        savedLoadPending = offline
        savedNavigation = view.load(page, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: place ?? host.home)
        if opening { Log.workspace.info("workspace opening host=\(self.host.address, privacy: .public) bytes=\(page.count)") }
        else { Log.workspace.info("workspace offline host=\(self.host.address, privacy: .public) bytes=\(page.count)") }
    }

    func attach(_ view: WKWebView) {
        view.navigationDelegate = self
        view.uiDelegate = self
        // WebKit gives a popup the opener's content controller, so only the main view owns the bridge handler.
        if !isPopup {
            view.configuration.userContentController.removeScriptMessageHandler(forName: Self.bridgeName)
            view.configuration.userContentController.add(WeakScriptHandler(self), name: Self.bridgeName)
        }
        if !isPopup, !within {
            let probe = NativeProbe(host: host, offersSignOut: offersSignOut)
            self.probe = probe
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeProbe.handlerName, contentWorld: .page)
            view.configuration.userContentController.addScriptMessageHandler(probe, contentWorld: .page, name: NativeProbe.handlerName)
            if host.kind == .thisMac || host.kind == .remote,
               host.origin.scheme == "https" || HostAddress.isLoopback(host.origin),
               (Bundle.main.object(forInfoDictionaryKey: "OXLocalSpeech") as? String)?.uppercased() == "YES" {
                let bridge = SpeechBridge(host: host, view: view)
                cancelSpeech = bridge.cancel
                AppModel.shared.hearing = { [weak bridge] in bridge?.busy == true }
                view.configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: Self.speechName)
            }
            // Decision 0107 (2d-2): a computer's page shows a Space page it keeps in the app's own viewer.
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeKept.handlerName, contentWorld: .page)
            if NativeKept.offered(host) {
                view.configuration.userContentController.addScriptMessageHandler(NativeKept(host: host), contentWorld: .page, name: NativeKept.handlerName)
            }
            #if os(iOS)
            // Decision 0085: an away chat takes no files (they wait for its computer).
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeFiles.handlerName, contentWorld: .page)
            if host.kind != .away {
                let files = NativeFiles(host: host, webView: view, offline: offline)
                self.files = files
                view.configuration.userContentController.addScriptMessageHandler(files, contentWorld: .page, name: NativeFiles.handlerName)
            }
            // Decision 0085: a computer's page and an away chat's own page reach the away chat (builds with it only).
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeAway.handlerName, contentWorld: .page)
            if AwayCenter.enabled, host.kind == .remote || host.kind == .away {
                view.configuration.userContentController.addScriptMessageHandler(NativeAway(host: host), contentWorld: .page, name: NativeAway.handlerName)
            }
            // Decision 0083 (part 2): only This iPhone's page lists the computers it can join.
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeCombine.handlerName, contentWorld: .page)
            if host.kind == .thisIPhone {
                view.configuration.userContentController.addScriptMessageHandler(NativeCombine(host: host), contentWorld: .page, name: NativeCombine.handlerName)
            }
            // Decision 0105 (2b-3b): a computer's page asks whether to fill its copy now (Wi-Fi, or charging).
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeNetwork.handlerName, contentWorld: .page)
            if host.kind == .remote {
                view.configuration.userContentController.addScriptMessageHandler(NativeNetwork(host: host), contentWorld: .page, name: NativeNetwork.handlerName)
            }
            #endif
        }
        #if DEBUG
        view.isInspectable = true
        #endif
        #if os(iOS)
        view.isOpaque = false
        view.backgroundColor = .workspaceBackground
        view.scrollView.backgroundColor = .workspaceBackground
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.bounces = false
        #else
        view.setValue(false, forKey: "drawsBackground")
        view.underPageBackgroundColor = .workspaceBackground
        view.allowsMagnification = true
        #endif
        webView = view
        // Decision 0085: the away chat shows over its computer's workspace, which stays the app's page.
        if !isPopup, !within, host.kind != .away { model.webView = view }
        #if os(iOS)
        if host.kind == .away { AwayCenter.shared.coverPage = .init(view) }
        #endif
    }

    func apply(_ request: NavigationRequest?) {
        // While offline, a link for this Host waits for the live workspace (WorkspaceView checks the Host at once).
        guard !offline, let request, request.id != handled, let webView else { return }
        handled = request.id
        webView.load(URLRequest(url: request.url))
        DispatchQueue.main.async { AppModel.shared.finishNavigation(request.id) }
    }

    func dismantle(_ view: WKWebView) {
        paint?.detach(view)
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName: Self.bridgeName)
        view.configuration.userContentController.removeScriptMessageHandler(forName: NativeProbe.handlerName, contentWorld: .page)
        probe = nil
        // A popup shares the page's content controller: only the page's own view lets its viewer go.
        if !isPopup {
            cancelSpeech?()
            cancelSpeech = nil
            view.configuration.userContentController.removeScriptMessageHandler(forName: Self.speechName, contentWorld: .page)
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeKept.handlerName, contentWorld: .page)
            if !within, let viewer = model.keptViewer, viewer.hostID == host.id { viewer.close(.closed) }
        }
        #if os(iOS)
        view.configuration.userContentController.removeScriptMessageHandler(forName: NativeFiles.handlerName, contentWorld: .page)
        view.configuration.userContentController.removeScriptMessageHandler(forName: NativeAway.handlerName, contentWorld: .page)
        files?.detach()
        files = nil
        #endif
        view.navigationDelegate = nil
        view.uiDelegate = nil
        if model.webView === view {
            model.webView = nil
            #if os(macOS)
            if model.desktopWorkspace == host.id { model.desktopWorkspace = nil }
            if model.usesNativeMain && model.nativeMainHost?.id == host.id { view.loadHTMLString("", baseURL: nil) }
            #endif
        }
        destinations.removeAll()
    }

    private func owns(_ url: URL) -> Bool { host.owns(url) }

    private func owns(_ origin: WKSecurityOrigin) -> Bool {
        var components = URLComponents()
        components.scheme = origin.protocol
        components.host = origin.host
        if origin.port != 0 { components.port = origin.port }
        return components.url.map(owns) ?? false
    }

    private func leave(to url: URL) {
        #if os(macOS)
        if model.localHost.isConsoleLink(url) { model.consoleURL = url; return }
        #endif
        guard ["http", "https", "mailto", "tel", "sms", "facetime"].contains(url.scheme?.lowercased() ?? "") else { return }
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        Log.workspace.debug("navigation type=\(action.navigationType.rawValue) main=\(action.targetFrame?.isMainFrame ?? true) url=\(url.absoluteString, privacy: .private)")
        // Decision 0081: the saved page can't load anything from the Host. Leaving it (a reload, a link to the Host) checks the Host instead, and the live
        // workspace opens when it answers; the page's own routes (`#/…`) and its history stay within it.
        if offline, action.targetFrame?.isMainFrame == true, owns(url) {
            if savedLoadPending { savedLoadPending = false; decisionHandler(.allow); return }
            if !Self.sameDocument(action, in: webView) {
                Log.workspace.info("offline page navigation held host=\(self.host.address, privacy: .public); checking the Host")
                decisionHandler(.cancel)
                retry(false)
                return
            }
        }
        if ["about", "blob", "data"].contains(url.scheme ?? "") || owns(url) {
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
            return
        }
        if action.targetFrame.map({ !$0.isMainFrame }) == true { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        leave(to: url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        decisionHandler(response.isForMainFrame && (disposition.hasPrefix("attachment") || !response.canShowMIMEType) ? .download : .allow)
    }

    func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        HostTrust.response(to: challenge, origin: host.origin, fingerprint: host.caFingerprint)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        cancelSpeech?()
        // What can be seen stays until the next page is there.
        if let paint, paint.state != .visible { paint.begin(webView) }
    }

    // A page that leaves or reloads takes its full-screen control with it, and on a Mac its request not to zoom.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard !isPopup, !within else { return }
        paint?.replaced(webView)
        model.fullControl = false; model.edgeToEdge = false
        #if os(iOS)
        FormBar.show(in: webView)
        #else
        if model.webView === webView { model.desktopWorkspace = nil }
        if !model.appZoom { setAppZoom(true) }
        #endif
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        // The page on screen is still there and goes on with its own connection.
        if !isPopup, let paint, paint.state == .visible {
            Log.workspace.warning("next page not loaded; the one on screen stays code=\((error as NSError).code)")
            webView.evaluateJavaScript("window.dispatchEvent(new Event('openox-stays'))") { _, _ in }
            return
        }
        navigationFailed(navigation, error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { navigationFailed(navigation, error) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !isPopup, !within, !offline, host.kind != .thisIPhone, let url = webView.url, owns(url) else { return }
        // Decision 0105 (1c): not for the saved page itself; the check that runs alongside it brings it up to date once the Host answers.
        if opening, navigation === savedNavigation { return }
        // Decision 0081: after a live load, the Host's one-file page is kept up to date for opening without it.
        OfflineShell.refresh(host)
    }

    private func navigationFailed(_ navigation: WKNavigation?, _ error: any Error) {
        let error = error as NSError
        Log.workspace.warning("navigation failed host=\(self.host.address, privacy: .public) domain=\(error.domain, privacy: .public) code=\(error.code)")
        if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain", [102, 204].contains(error.code) { return }
        if isPopup { model.show(HostProbe.reachability(error)); return }
        // While offline, only the saved page's own load failing ends it.
        if offline, navigation !== savedNavigation { return }
        // Decision 0105 (1c): the saved page not opening: the Host as before (a later live load failing is a live page's failure).
        if opening, navigation === savedNavigation { openingFailed(); return }
        failed(error)
    }

    /// Decision 0294: the system closed the page, or it no longer answers. It opens again by itself; a Space is left to the person.
    func lost(_ webView: WKWebView) {
        guard let paint else { return }
        if let url = webView.url, owns(url), url.path == "/", url.query == nil, url.fragment?.hasPrefix("/spaces/") == true {
            guard model.webView === webView, model.store.selected?.id == host.id, paint.leave(webView) else { return }
            Log.workspace.error("Space content process ended; waiting for the user to leave the page")
            failed(StoppedSpace())
            return
        }
        Log.workspace.error("web content process ended host=\(self.host.address, privacy: .public)")
        #if os(iOS)
        files?.closed()
        #endif
        _ = paint.closed(webView)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        cancelSpeech?()
        #if os(macOS)
        if let inside { inside.lost(); return }
        #endif
        if paint != nil, !isPopup { lost(webView); return }
        Log.workspace.error("web content process ended host=\(self.host.address, privacy: .public); reloading")
        // A reload asks the Host for its page (as the saved page's does, decision 0105 1c); while offline, the saved page opens again.
        if offline { openSaved(in: webView) } else { webView.reload() }
    }

    #if os(iOS)
    /// Decision 0294: a photo taken while the system closed the page goes to the page that opened in its place.
    func handOverPicks() { files?.handOver() }
    #endif

    private func place(in view: WKWebView) -> URL { view.url.flatMap { owns($0) ? $0 : nil } ?? host.home }

    /// Decision 0294: the Host was updated. Its newer page is fetched while this one stays in use, and opens from this device in its place: the network is never
    /// waited for behind an empty screen. A page that names its `build` had the newer one fetched before it asked, so it goes at once, while nobody uses it.
    private func renew(_ view: WKWebView, from build: String) async {
        let here = !build.isEmpty && OfflineShell.saved(for: host.id).map { $0.build != build } == true
        let kept = here ? .here : await OfflineShell.update(host)
        guard webView === view, view.navigationDelegate === self else { return }
        if opening { openSaved(in: view, at: place(in: view)) }
        else if kept == .here { renewed(place(in: view)) }
        else { view.load(URLRequest(url: place(in: view), cachePolicy: .reloadIgnoringLocalCacheData)) }
    }

    /// A navigation within the page (its routes, `#/…`, and its history), which WebKit performs without loading anything.
    private static func sameDocument(_ action: WKNavigationAction, in webView: WKWebView) -> Bool {
        switch action.navigationType {
        // Offline, every entry in this view's history is the saved page's own.
        case .backForward: return true
        case .reload, .formSubmitted, .formResubmitted: return false
        default: break
        }
        guard let target = action.request.url?.absoluteString, target.contains("#"), let current = webView.url?.absoluteString else { return false }
        let document = { (address: String) in address.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? address }
        return document(target) == document(current)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        guard owns(url) else { leave(to: url); return nil }
        let coordinator = WorkspaceCoordinator(host: host, start: nil, isPopup: true, failed: { _ in })
        let popup = WKWebView(frame: .zero, configuration: configuration)
        coordinator.attach(popup)
        model.popup = Popup(webView: popup, coordinator: coordinator)
        return popup
    }

    func webViewDidClose(_ webView: WKWebView) {
        if model.popup?.webView === webView { model.popup = nil }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(owns(origin) ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await Dialogs.ask(message, in: webView, buttons: [String(localized: "OK")])
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await Dialogs.ask(message, in: webView, buttons: [String(localized: "OK"), String(localized: "Cancel")]) == 0
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo) async -> String? {
        await Dialogs.input(prompt, defaultText: defaultText, in: webView)
    }

    #if os(macOS)
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        // Decision 0081: the saved page isn't swapped for the live workspace while the panel is open.
        model.filesInFlight += 1
        model.picking += 1
        defer { model.filesInFlight -= 1; model.picking -= 1 }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        if let window = webView.window { return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil }
        return panel.runModal() == .OK ? panel.urls : nil
    }
    #endif

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let name = Self.safeName(suggestedFilename)
        #if os(iOS)
        let directory = FileManager.default.temporaryDirectory.appending(path: "download-\(UUID().uuidString)", directoryHint: .isDirectory)
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        catch {
            model.show(String(localized: "The download didn't finish. \(error.localizedDescription)"))
            return nil
        }
        let destination = directory.appending(path: name)
        #else
        let destination = Self.uniqueDownload(name)
        #endif
        destinations[ObjectIdentifier(download)] = destination
        return destination
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> WKDownload.RedirectPolicy {
        request.url.map(owns) == true ? .allow : .cancel
    }

    func download(_ download: WKDownload, respondTo challenge: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        HostTrust.response(to: challenge, origin: host.origin, fingerprint: host.caFingerprint)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        #if os(iOS)
        model.receivedDownload(DownloadedFile(directory: destination.deletingLastPathComponent(), file: destination, host: host))
        #else
        DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: destination.path)
        model.show(String(localized: "Downloaded \(destination.lastPathComponent)"), reveal: destination)
        #endif
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        let destination = destinations.removeValue(forKey: ObjectIdentifier(download))
        #if os(iOS)
        if let destination { try? FileManager.default.removeItem(at: destination.deletingLastPathComponent()) }
        #endif
        if destination == nil, (error as? URLError)?.code == .cancelled { return }
        model.show(String(localized: "The download didn't finish. \(error.localizedDescription)"))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, owns(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        #if os(macOS)
        if let inside { inside.receive(action, body); return }
        #endif
        if action == "hosts" { model.sheet = .hosts }
        if action == "native-preview", !isPopup, !offline || AppModel.nativeSavedChat && host.kind == .remote, model.webView === message.webView,
           model.previewHost?.id == host.id, model.webView?.microphoneCaptureState == WKMediaCaptureState.none {
            model.showPreview()
        }
        if action == "outbox-changed", AppModel.nativeWorkspace, !isPopup, host.kind == .remote,
           let page = message.webView, page === model.webView, let preview = model.preview, preview.matches(host) {
            Task { await preview.checkOutbox() }
        }
        if action == "full-control", !isPopup { model.fullControl = body["on"] as? Bool == true }
        // Decision 0081: Try again on the saved page; the live page keeps its own connection.
        if action == "retry", offline {
            Log.workspace.info("offline page asked to check the Host host=\(self.host.address, privacy: .public)")
            retry(true)
        }
        if action == "offline-copy", let exists = body["exists"] as? Bool, model.store.hosts.contains(where: { $0.id == host.id }) {
            OfflineShell.setCopy(exists, for: host)
            if !exists, !isPopup, host.kind == .remote, model.webView === message.webView {
                if model.preview?.matches(host) == true { model.preview?.savedChatRemoved() }
                do { try model.store.rememberChatScope(nil, for: host) }
                catch { Log.workspace.error("Could not clear the saved chat verification: \(error.localizedDescription, privacy: .private)") }
            }
        }
        // Decision 0105 (1c): whether the page's Host has fast opening on; the saved page, opening, has no copy to show, or asks for the live page in its place
        // (a newer Host build): the same address, loaded from the Host.
        if action == "fast-open", let on = body["on"] as? Bool, !isPopup, model.store.hosts.contains(where: { $0.id == host.id }) {
            OfflineShell.setFastOpen(on, build: body["build"] as? String ?? "", for: host)
        }
        // A saved page that doesn't know it's opening (from before 1c) asks to go live as 0081's offline start does: the Host the usual way.
        if action == "retry", opening, !isPopup {
            Log.workspace.info("saved page asks to go live while opening host=\(self.host.address, privacy: .public)")
            openingFailed()
        }
        if action == "opening-failed", opening, !isPopup {
            Log.workspace.info("saved page can't open from its copy host=\(self.host.address, privacy: .public)")
            openingFailed()
        }
        if action == "open-live", !isPopup, !offline, opening || paint != nil, let webView {
            Log.workspace.info("page asks for the Host's newer one host=\(self.host.address, privacy: .public)")
            if paint == nil { webView.load(URLRequest(url: place(in: webView), cachePolicy: .reloadIgnoringLocalCacheData)) }
            else { let build = body["build"] as? String ?? ""; Task { [weak self, weak webView] in if let webView { await self?.renew(webView, from: build) } } }
        }
        if action == "edge-to-edge", !isPopup {
            model.edgeToEdge = body["on"] as? Bool == true
            #if os(iOS)
            if let webView { if model.edgeToEdge { FormBar.hide(in: webView) } else { FormBar.show(in: webView) } }
            #endif
        }
        #if os(iOS)
        if action == "haptic", let kind = body["kind"] as? String { Haptics.play(kind) }
        // Decision 0083 (part 3a): a computer's Settings asks to leave it; the app asks first.
        if action == "leave", !isPopup, Self.offersLeave(host) { model.sheet = .leave(host.id) }
        // Decision 0082: on This iPhone, the page can open Add a Host, the model sheet, and Delete everything (which it has confirmed).
        if host.kind == .thisIPhone, !isPopup {
            if action == "connect-computer" { model.sheet = .add(.scan) }
            if action == "phone-model" { model.sheet = .phoneModel }
            if action == "phone-setup" { model.sheet = .phoneSetup }
            if action == "phone-delete" { Task { await PhoneCore.shared.deleteEverything(model: model) } }
        }
        #else
        if action == "app-zoom", !isPopup { setAppZoom(body["on"] as? Bool == true) }
        if action == "desktop-layout", AppModel.workspaceChrome, !isPopup, let webView, model.webView === webView, model.store.selectedID == host.id {
            model.desktopWorkspace = body["on"] as? Bool == true ? host.id : nil
        }
        if action == "workspace-theme", AppModel.workspaceChrome, !isPopup, let webView, model.webView === webView, model.store.selectedID == host.id {
            switch body["theme"] as? String {
            case "system": model.workspaceTheme = nil
            case "dark": model.workspaceTheme = (host.id, .dark)
            case "light": model.workspaceTheme = (host.id, .light)
            default: Log.workspace.warning("invalid workspace appearance")
            }
        }
        #endif
    }

    #if os(macOS)
    /// Decision 0063: whether the app itself zooms. Off, a trackpad pinch and smart zoom don't magnify the page, View has no zoom items, and a zoomed window goes back
    /// to actual size; the page's own zoom (files, photos, diagrams) still gets the pinch.
    private func setAppZoom(_ on: Bool) {
        model.appZoom = on
        guard let webView else { return }
        webView.allowsMagnification = on
        if !on { webView.magnification = 1; webView.pageZoom = 1 }
    }
    #endif

    private static func safeName(_ suggested: String) -> String {
        let name = URL(fileURLWithPath: suggested).lastPathComponent
        return name.isEmpty || name == "." || name == ".." ? "download" : name
    }

    #if os(macOS)
    private static func uniqueDownload(_ name: String) -> URL {
        let folder = URL.downloadsDirectory
        var candidate = folder.appending(path: name)
        let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
        var index = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = folder.appending(path: ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)")
            index += 1
        }
        return candidate
    }
    #endif

    private static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    private static var userAgent: String {
        #if os(iOS)
        "Mobile/15E148 OpenOxApp/\(version)"
        #else
        "OpenOxApp/\(version)"
        #endif
    }

    /// Decision 0083 (part 3a): a computer's page in a build with This iPhone can ask to leave it (`openoxNative.leave()`).
    private static func offersLeave(_ host: HostRecord) -> Bool {
        #if os(iOS)
        LeaveComputer.offered(host)
        #else
        false
        #endif
    }

    private func bridgeScript(leave: Bool, opening: Bool = false) -> String {
        #if os(iOS)
        let platform = "ios"
        // Decision 0105 (2b-3b, build 23): whether the page fills its copy now.
        let platformScript = "\n            ...(window.webkit.messageHandlers.openoxNativeNetwork ? { network() { return window.webkit.messageHandlers.openoxNativeNetwork.postMessage({}); } } : {}),"
        #else
        let platform = "macos"
        let platformScript = "\n            appZoom(on) { handler.postMessage({ action: \"app-zoom\", on: on === true }); },"
            + (model.nativeMainHost?.id == host.id && !isPopup && !offline && !opening ? " nativeMain: true," : "")
            + (AppModel.workspaceChrome ? """

                        workspaceTheme(theme) { handler.postMessage({ action: "workspace-theme", theme }); },
                        desktopLayout(on) { handler.postMessage({ action: "desktop-layout", on: on === true }); },
            """ : "")
        #endif
        return """
        (() => {
          const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.bridgeName);
          if (!handler) return;
          const shell = Object.freeze({ platform: "\(platform)", version: "\(Self.version)", opening: \(opening), showHosts() { handler.postMessage({ action: "hosts" }); },
            \(AppModel.nativeWorkspace && !AppModel.nativeOnly ? "previewWorkspace() { handler.postMessage({ action: 'native-preview' }); }," : "")
            \(AppModel.nativeWorkspaceLanguage && !isPopup && (host.kind == .remote || host.kind == .thisMac) ? "workspaceLanguage: true," : "")
            \(AppModel.nativeHostSwitch && !isPopup && (host.kind == .remote || host.kind == .thisMac) ? "hostSwitch: true," : "")
            \(offersSignOut ? "signOutReady() { return window.webkit.messageHandlers.openoxNativeProbe.postMessage('sign-out-ready'); }," : "")
            \(AppModel.nativeWorkspace && host.kind == .remote && !isPopup ? "outboxChanged() { handler.postMessage({ action: 'outbox-changed' }); }," : "")
            \(AppModel.nativeSavedChat && host.kind == .remote && !isPopup && (offline || opening) ? "savedChat: true," : "")
            fullControl(on) { handler.postMessage({ action: "full-control", on: on === true }); },
            haptic(kind) { handler.postMessage({ action: "haptic", kind: String(kind) }); },
            edgeToEdge(on) { handler.postMessage({ action: "edge-to-edge", on: on === true }); },\(platformScript)
            retry() { handler.postMessage({ action: "retry" }); },
            connectComputer() { handler.postMessage({ action: "connect-computer" }); },
            chooseModel() { handler.postMessage({ action: "phone-model" }); },
            setUpComputer() { handler.postMessage({ action: "phone-setup" }); },
            deleteEverything() { handler.postMessage({ action: "phone-delete" }); },
            offlineCopy(exists) { handler.postMessage({ action: "offline-copy", exists: exists === true }); },
            fastOpen(on, build) { handler.postMessage({ action: "fast-open", on: on === true, build: typeof build === "string" ? build : "" }); },
            openingFailed() { handler.postMessage({ action: "opening-failed" }); },
            openLive(build) { handler.postMessage({ action: "open-live", build: typeof build === "string" ? build : "" }); },
            \(WorkspacePaint.enabled && host.kind == .remote && !isPopup && !offline ? "update() { return window.webkit.messageHandlers.openoxNativeProbe.postMessage('update'); }," : "")
            ...(\(leave) ? { leave() { handler.postMessage({ action: "leave" }); } } : {}),
            ...(window.webkit.messageHandlers.openoxNativeProbe ? { probe() { return window.webkit.messageHandlers.openoxNativeProbe.postMessage({}); } } : {}),
            ...(window.webkit.messageHandlers.\(Self.speechName) ? { speechAll: true, speech(input) { return window.webkit.messageHandlers.\(Self.speechName).postMessage(input); } } : {}),
            ...(window.webkit.messageHandlers.\(NativeKept.handlerName) ? { keptViewer: Object.freeze((() => {
              const ask = (action, extra) => window.webkit.messageHandlers.\(NativeKept.handlerName).postMessage(Object.assign({ action }, extra || {}));
              return { \(NativeKept.portable(host) ? "portable: true, portableVersion: 2, portableVersions: Object.freeze([2, 3]), discard(id) { return ask('discard', { id: String(id) }); }," : "")
                part(id, index, count, text, portableVersion) {
                  return ask("part", { id: String(id), index: Number(index), count: Number(count), text: String(text), ...(portableVersion !== undefined ? { portableVersion } : {}) });
                },
                open(id, opening) { return ask("open", { id: String(id), opening }).then(reply => reply && typeof reply.closed === "string" ? reply.closed : "closed"); },
                back(on) { return ask("back", { on: on === true }); }, close() { return ask("close"); },
                line(id, text) { return ask("line", { id: String(id), text: String(text) }); } };
            })()) } : {}),
            ...(window.webkit.messageHandlers.openoxNativeFiles ? {
              pick(kind) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "pick", kind: String(kind) }); },
              upload(id, path, headers) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "upload", id: String(id), path: String(path), headers: headers || {} }); },
              uploadKept(id, path, headers) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "uploadKept", id: String(id), path: String(path), headers: headers || {} }); },
              discard(id) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "discard", id: String(id) }); },
              keep(id) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "keep", id: String(id) }); },
              kept() { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "kept" }); } } : {}),
            ...(window.webkit.messageHandlers.openoxNativeCombine ? {
              combineTargets() { return window.webkit.messageHandlers.openoxNativeCombine.postMessage({ action: "list" }); },
              combine(id) { return window.webkit.messageHandlers.openoxNativeCombine.postMessage({ action: "start", id: String(id) }); } } : {}),
            ...(window.webkit.messageHandlers.openoxNativeAway ? { away: Object.freeze((() => {
              const ask = (action, extra) => window.webkit.messageHandlers.openoxNativeAway.postMessage(Object.assign({ action }, extra || {}));
              return { report(report) { return ask("report", { phase: String(report.phase), cause: report.cause == null ? null : String(report.cause),
                  machine: String(report.machine), agent: String(report.agent || "") }); },
                set(on) { return ask("set", { on: on === true }); }, chat(text) { return ask("chat", { text: String(text) }); }, open() { return ask("open"); },
                wait() { return ask("wait"); }, resume() { return ask("resume"); }, dismissOffer() { return ask("dismissOffer"); },
                chooseModel() { return ask("chooseModel"); }, back() { return ask("back"); } };
            })()) } : {}) });
          Object.defineProperty(window, "\(Self.bridgeName)", { value: shell, writable: false, configurable: false });
        })();
        """
    }
}

private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

struct WorkspaceWebView {
    let host: HostRecord
    /// The live page to open; none while offline.
    let start: NavigationRequest?
    /// Decision 0081: the Host's saved page in place of the live one.
    var offline = false
    /// Decision 0105 (1c): the saved page opened at once, which goes live in place (`start`: the place to open it at).
    var opening = false
    let failed: (any Error) -> Void
    var retry: (_ pageAsked: Bool) -> Void = { _ in }
    var openingFailed: () -> Void = {}
    var renewed: (URL) -> Void = { _ in }
    var paint: WorkspacePaint?
    @Environment(AppModel.self) private var model

    func makeCoordinator() -> WorkspaceCoordinator {
        let coordinator = WorkspaceCoordinator(host: host, start: start, offline: offline, opening: opening, failed: failed)
        coordinator.retry = retry
        coordinator.openingFailed = openingFailed
        coordinator.renewed = renewed
        coordinator.paint = paint
        return coordinator
    }
}

#if os(iOS)
/// Decision 0294: SwiftUI keeps the last view it showed for as long as it likes, so that's this frame and not the web view in it: a page that's done goes at once, with
/// its memory and its connections.
private final class PageFrame: UIView {
    private(set) var page: WKWebView?

    init(_ page: WKWebView) {
        super.init(frame: .zero)
        self.page = page
        addSubview(page)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) isn't used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        page?.frame = bounds
    }

    func letGo() {
        page?.removeFromSuperview()
        page = nil
    }
}

/// Decision 0305: iOS keeps a tap beside the clock from every page and lets only a scroll view hear of it, as "scroll to top". This one stands behind the page, a point
/// from its top, and tells the page, so that a tap above a sheet closes it there too.
private final class ClockTap: UIScrollView, UIScrollViewDelegate {
    private weak var page: WKWebView?

    init(behind page: WKWebView) {
        super.init(frame: CGRect(x: 0, y: 0, width: page.bounds.width, height: 1))
        self.page = page
        autoresizingMask = .flexibleWidth
        contentInsetAdjustmentBehavior = .never
        contentSize = CGSize(width: 1, height: 3)
        contentOffset.y = 1
        accessibilityElementsHidden = true
        delegate = self
        // With two of them iOS tells neither. The workspace itself never scrolls as a whole.
        page.scrollView.scrollsToTop = false
        page.insertSubview(self, at: 0)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) isn't used") }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        page?.evaluateJavaScript("window.dispatchEvent(new Event('openox-clock'))") { _, _ in }
        return false
    }
}

extension WorkspaceWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
        let page = context.coordinator.makeWebView()
        _ = ClockTap(behind: page)
        return WorkspacePaint.enabled ? PageFrame(page) : page
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.failed = failed
        context.coordinator.retry = retry
        context.coordinator.openingFailed = openingFailed
        context.coordinator.renewed = renewed
        context.coordinator.apply(model.pendingNavigation(for: host))
    }

    static func dismantleUIView(_ view: UIView, coordinator: WorkspaceCoordinator) {
        let frame = view as? PageFrame
        if let page = frame?.page ?? view as? WKWebView { coordinator.dismantle(page) }
        frame?.letGo()
    }
}

struct PopupWebView: UIViewRepresentable {
    let popup: Popup
    func makeUIView(context: Context) -> WKWebView { popup.webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

extension UIColor {
    static let workspaceBackground = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 24 / 255, green: 24 / 255, blue: 24 / 255, alpha: 1) : .white }
}

extension Color {
    static let workspaceBackground = Color(uiColor: .workspaceBackground)
}
#else
private final class HostShortcutWebView: WKWebView {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let model = AppModel.shared
        if let window, window.isKeyWindow, window.firstResponder === self, window.attachedSheet == nil,
           model.webView === self, let owner = navigationDelegate as? WorkspaceCoordinator,
           owner.host.id == model.store.selectedID, let url, owner.host.owns(url),
           model.performWorkspaceHostShortcut(event) { return true }
        return super.performKeyEquivalent(with: event)
    }
}

extension WorkspaceWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { context.coordinator.makeWebView() }

    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.failed = failed
        context.coordinator.retry = retry
        context.coordinator.openingFailed = openingFailed
        context.coordinator.renewed = renewed
        context.coordinator.apply(model.pendingNavigation(for: host))
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: WorkspaceCoordinator) { coordinator.dismantle(view) }
}

struct PopupWebView: NSViewRepresentable {
    let popup: Popup
    func makeNSView(context: Context) -> WKWebView { popup.webView }
    func updateNSView(_ view: WKWebView, context: Context) {}
}

extension NSColor {
    static let workspaceBackground = NSColor(name: nil) {
        $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(red: 24 / 255, green: 24 / 255, blue: 24 / 255, alpha: 1) : .white
    }
}

extension Color {
    static let workspaceBackground = Color(nsColor: .workspaceBackground)
}
#endif
