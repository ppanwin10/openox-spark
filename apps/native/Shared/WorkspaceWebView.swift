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

final class WorkspaceCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    static let bridgeName = "openoxNative"

    let host: HostRecord
    var failed: (any Error) -> Void
    private let start: NavigationRequest?
    private let isPopup: Bool
    private var handled: UUID?
    private weak var webView: WKWebView?
    private var destinations: [ObjectIdentifier: URL] = [:]
    #if os(iOS)
    /// Round 5: the "+" sheet's system pickers and uploads from disk.
    private var files: NativeFiles?
    #endif
    /// Decision 0064: why the Host can't be reached, as this device finds it.
    private var probe: NativeProbe?
    private var model: AppModel { .shared }

    init(host: HostRecord, start: NavigationRequest?, isPopup: Bool = false, failed: @escaping (any Error) -> Void) {
        self.host = host
        self.start = start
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
        configuration.userContentController.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: .zero, configuration: configuration)
        #if DEBUG && os(macOS)
        view.keepRenderingForAutomation()
        #endif
        attach(view)
        Log.workspace.info("web view created host=\(self.host.address, privacy: .public)")
        if let start {
            handled = start.id
            view.load(URLRequest(url: start.url))
        }
        return view
    }

    func attach(_ view: WKWebView) {
        view.navigationDelegate = self
        view.uiDelegate = self
        // WebKit gives a popup the opener's content controller, so only the main view owns the bridge handler.
        if !isPopup {
            view.configuration.userContentController.removeScriptMessageHandler(forName: Self.bridgeName)
            view.configuration.userContentController.add(WeakScriptHandler(self), name: Self.bridgeName)
            let probe = NativeProbe(host: host)
            self.probe = probe
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeProbe.handlerName, contentWorld: .page)
            view.configuration.userContentController.addScriptMessageHandler(probe, contentWorld: .page, name: NativeProbe.handlerName)
            #if os(iOS)
            let files = NativeFiles(host: host, webView: view)
            self.files = files
            view.configuration.userContentController.removeScriptMessageHandler(forName: NativeFiles.handlerName, contentWorld: .page)
            view.configuration.userContentController.addScriptMessageHandler(files, contentWorld: .page, name: NativeFiles.handlerName)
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
        if !isPopup { model.webView = view }
    }

    func apply(_ request: NavigationRequest?) {
        guard let request, request.id != handled, let webView else { return }
        handled = request.id
        webView.load(URLRequest(url: request.url))
        DispatchQueue.main.async { AppModel.shared.finishNavigation(request.id) }
    }

    func dismantle(_ view: WKWebView) {
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName: Self.bridgeName)
        view.configuration.userContentController.removeScriptMessageHandler(forName: NativeProbe.handlerName, contentWorld: .page)
        probe = nil
        #if os(iOS)
        view.configuration.userContentController.removeScriptMessageHandler(forName: NativeFiles.handlerName, contentWorld: .page)
        files = nil
        #endif
        view.navigationDelegate = nil
        view.uiDelegate = nil
        if model.webView === view { model.webView = nil }
        destinations.removeAll()
    }

    private func owns(_ url: URL) -> Bool { HostAddress.sameOrigin(url, host.origin) }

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

    // A page that leaves or reloads takes its full-screen control with it, and on a Mac its request not to zoom.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard !isPopup else { return }
        model.fullControl = false; model.edgeToEdge = false
        #if os(iOS)
        FormBar.show(in: webView)
        #else
        if !model.appZoom { setAppZoom(true) }
        #endif
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { navigationFailed(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { navigationFailed(error) }

    private func navigationFailed(_ error: any Error) {
        let error = error as NSError
        Log.workspace.warning("navigation failed host=\(self.host.address, privacy: .public) domain=\(error.domain, privacy: .public) code=\(error.code)")
        if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain", [102, 204].contains(error.code) { return }
        if isPopup { model.show(HostProbe.reachability(error)); return }
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.workspace.error("web content process ended host=\(self.host.address, privacy: .public); reloading")
        webView.reload()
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
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else { return nil }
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
        model.download = DownloadedFile(directory: destination.deletingLastPathComponent(), file: destination)
        #else
        DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: destination.path)
        model.show(String(localized: "Downloaded \(destination.lastPathComponent)"), reveal: destination)
        #endif
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        guard let destination = destinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        #if os(iOS)
        try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
        #endif
        model.show(String(localized: "The download didn't finish. \(error.localizedDescription)"))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, owns(message.frameInfo.securityOrigin),
              let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        if action == "hosts" { model.sheet = .hosts }
        if action == "full-control", !isPopup { model.fullControl = body["on"] as? Bool == true }
        if action == "edge-to-edge", !isPopup {
            model.edgeToEdge = body["on"] as? Bool == true
            #if os(iOS)
            if let webView { if model.edgeToEdge { FormBar.hide(in: webView) } else { FormBar.show(in: webView) } }
            #endif
        }
        #if os(iOS)
        if action == "haptic", let kind = body["kind"] as? String { Haptics.play(kind) }
        #else
        if action == "app-zoom", !isPopup { setAppZoom(body["on"] as? Bool == true) }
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

    private static var bridgeScript: String {
        #if os(iOS)
        let platform = "ios", appZoomScript = ""
        #else
        let platform = "macos"
        let appZoomScript = "\n            appZoom(on) { handler.postMessage({ action: \"app-zoom\", on: on === true }); },"
        #endif
        return """
        (() => {
          const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(bridgeName);
          if (!handler) return;
          const shell = Object.freeze({ platform: "\(platform)", version: "\(version)", showHosts() { handler.postMessage({ action: "hosts" }); },
            fullControl(on) { handler.postMessage({ action: "full-control", on: on === true }); },
            haptic(kind) { handler.postMessage({ action: "haptic", kind: String(kind) }); },
            edgeToEdge(on) { handler.postMessage({ action: "edge-to-edge", on: on === true }); },\(appZoomScript)
            ...(window.webkit.messageHandlers.openoxNativeProbe ? { probe() { return window.webkit.messageHandlers.openoxNativeProbe.postMessage({}); } } : {}),
            ...(window.webkit.messageHandlers.openoxNativeFiles ? {
              pick(kind) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "pick", kind: String(kind) }); },
              upload(id, path, headers) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "upload", id: String(id), path: String(path), headers: headers || {} }); },
              discard(id) { return window.webkit.messageHandlers.openoxNativeFiles.postMessage({ action: "discard", id: String(id) }); } } : {}) });
          Object.defineProperty(window, "\(bridgeName)", { value: shell, writable: false, configurable: false });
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
    let start: NavigationRequest
    let failed: (any Error) -> Void
    @Environment(AppModel.self) private var model

    func makeCoordinator() -> WorkspaceCoordinator { WorkspaceCoordinator(host: host, start: start, failed: failed) }
}

#if os(iOS)
extension WorkspaceWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { context.coordinator.makeWebView() }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.failed = failed
        context.coordinator.apply(model.pendingNavigation(for: host))
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: WorkspaceCoordinator) { coordinator.dismantle(view) }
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
extension WorkspaceWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { context.coordinator.makeWebView() }

    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.failed = failed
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
