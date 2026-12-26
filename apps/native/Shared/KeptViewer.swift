import OSLog
import SwiftUI
import WebKit
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Decision 0107 (0105, step 2, 2d-2; iPhone build 24, Mac build 27): a Space page kept on this device, shown in the app's own viewer while its Host is away.
/// The Host's page hands it over (`openoxNativeKept`): the page in parts, then the policy kept with it, what the viewer answers the page's calls with and the
/// viewer's words. Nothing of it is written to the app's storage; it's let go as the viewer closes. Decision 0107 (2d-3; iPhone build 25, Mac build 28): the
/// page's data reads and saves go to the Host's page that opened it, which answers from its copy and what waits there, and tells the viewer its line.
@Observable
final class KeptViewer: Identifiable {
    enum Ending: String { case done, live, closed }
    enum Phase { case opening, delayed, loaded, failed, interrupted }
    struct Words {
        let done: String
        let showLive: String
        let line: String
        let back: String
        let needsHost: String
        let startupError: String
        let assetError: String?
    }

    let id = UUID()
    let hostID: UUID
    /// The id the Host's page gave this viewer, sent back with each of its page's calls it answers.
    let pageID: String
    /// The Host's page that opened it, which answers its page's data reads and saves.
    @ObservationIgnored weak var workspace: WKWebView?
    let name: String
    let words: Words
    let safeSpace: Bool
    let portable: Bool
    /// What the line says while the Host is away (how many of its Space's changes wait for it), as the Host's page tells it.
    var line: String
    /// The Host is back: the line says so, with Show live.
    var back: Bool
    /// The page said its start failed (a script stopped): the viewer says so above it.
    var startupError = false
    private(set) var failureMessage: String?
    var phase: Phase
    let page: Data
    let policy: String
    let rules: WKContentRuleList
    private let reads: [String: Any]
    private let sources: [String: Any]
    @ObservationIgnored private var ended: ((Ending) -> Void)?

    /// The page's one address: its own top-level document, from the app's scheme.
    var address: URL { URL(string: "\(KeptScheme.scheme)://space/\(id.uuidString.lowercased())")! }

    /// Whether `url` is the page's own document (its scheme, host and path), whatever fragment or query its own history (`pushState`, `replaceState`) gave it.
    func isPage(_ url: URL?) -> Bool {
        guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return false }
        parts.fragment = nil
        parts.query = nil
        return parts.url == address
    }

    init?(hostID: UUID, pageID: String, workspace: WKWebView?, page: Data, opening: [String: Any], rules: WKContentRuleList, ended: @escaping (Ending) -> Void) {
        guard let name = opening["name"] as? String, let policy = opening["policy"] as? String, KeptScheme.sandboxes(policy),
              let text = opening["text"] as? [String: Any], let words = KeptViewer.words(text),
              let reads = opening["reads"] as? [[String: Any]], let sources = opening["sources"] as? [[String: Any]],
              reads.count <= KeptViewer.mostAnswers, sources.count <= KeptViewer.mostAnswers else { return nil }
        portable = opening["portable"] as? Bool == true
        let version = opening["portableVersion"]
        if version != nil && !portable { return nil }
        if portable {
            guard let limit = Self.portableLimit(version), reads.isEmpty, sources.isEmpty, page.count <= limit else { return nil }
        }
        var slots: [String: Any] = [:], answers: [String: Any] = [:]
        for read in reads {
            guard let slot = read["slot"] as? String, slot.range(of: "^[a-z][a-z0-9_-]{0,39}$", options: .regularExpression) != nil, let value = read["value"] else { return nil }
            slots[slot] = value
        }
        for source in sources {
            guard let arguments = source["arguments"] as? [String: Any], let key = KeptViewer.key(arguments), let value = source["value"] else { return nil }
            answers[key] = value
        }
        phase = portable ? .opening : .loaded
        self.hostID = hostID
        self.pageID = pageID
        self.workspace = workspace
        self.name = String(name.prefix(200))
        self.words = words
        self.safeSpace = opening["safeSpace"] as? Bool == true
        self.line = words.line
        self.back = opening["back"] as? Bool == true
        self.page = page
        self.policy = policy
        self.rules = rules
        self.reads = slots
        self.sources = answers
        self.ended = ended
    }

    static func portableLimit(_ version: Any?) -> Int? {
        guard let version else { return 4 * 1024 * 1024 }
        switch version as? Int {
        case 2: return 16 * 1024 * 1024
        case 3: return 48 * 1024 * 1024
        default: return nil
        }
    }
    private static let mostAnswers = 64

    private static func words(_ text: [String: Any]) -> Words? {
        func word(_ key: String) -> String? { (text[key] as? String).map { String($0.prefix(500)) } }
        guard let done = word("done"), let showLive = word("showLive"), let line = word("line"), let back = word("back"), let needsHost = word("needsHost"),
              let startupError = word("startupError") else { return nil }
        return Words(done: done, showLive: showLive, line: line, back: back, needsHost: needsHost, startupError: startupError, assetError: word("assetError"))
    }

    func imagesFailed() {
        guard ended != nil, portable || words.assetError != nil, phase != .interrupted else { return }
        failureMessage = words.assetError
        phase = .failed
    }

    /// A source answer is kept by its arguments as the page asked (without the purpose), compared as JSON with sorted keys.
    private static func key(_ arguments: [String: Any]) -> String? {
        var rest = arguments
        rest["purpose"] = nil
        guard JSONSerialization.isValidJSONObject(rest), let data = try? JSONSerialization.data(withJSONObject: rest, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Decision 0107 (2d-3): the page's calls the Host's page answers: its data reads and saves.
    static let throughPage: Set<String> = ["ox.space.data.read", "ox.space.data.write"]

    /// What the page's call is answered with from what was handed over: a slot its page reads, as last read, or its own answer to the same arguments of
    /// `ox.space.source.read`; nil for anything else (a write, a proof, a service, a slot not kept), which needs the Host.
    func answer(_ function: String, _ arguments: Any?) -> Any? {
        let arguments = arguments as? [String: Any] ?? [:]
        switch function {
        case "ox.space.data.read": return (arguments["slot"] as? String).flatMap { reads[$0] }
        case "ox.space.source.read": return Self.key(arguments).flatMap { sources[$0] }
        default: return nil
        }
    }

    /// Closes it once: the page that opened it hears how (Done, Show live, or closed by the page or the app).
    func close(_ ending: Ending) {
        guard let ended else { return }
        self.ended = nil
        Log.workspace.info("kept viewer closed ending=\(ending.rawValue, privacy: .public)")
        #if os(iOS)
        let app = AppModel.shared
        if portable, ending == .live, app.keptViewer === self {
            app.afterKeptDismissal = { [weak workspace, hostID] in
                guard let workspace, app.webView === workspace, app.store.selected?.id == hostID,
                      app.keptViewer == nil else { ended(.closed); return }
                ended(.live)
            }
            app.keptViewer = nil
            return
        }
        #endif
        ended(ending)
        if AppModel.shared.keptViewer === self { AppModel.shared.keptViewer = nil }
    }
}

/// `openoxNative.keptViewer`: only the Host's own page, in the main frame, hands over a kept page (as with `probe()`). The page comes in parts of 4 MB at
/// most (16 at most), in order; `open` shows it once the content rule list is ready, and its answer waits for the viewer to close. `back` and `close` reach
/// the viewer it opened.
final class NativeKept: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeKept"
    private static let partLength = 4 * 1024 * 1024, mostParts = 16
    private let host: HostRecord
    private var incoming: (id: String, count: Int, version: Int?, next: Int, page: Data)?
    private var openingID: String?

    init(host: HostRecord) { self.host = host }

    /// A computer's page keeps a full copy; This iPhone's and an away chat's don't.
    static func offered(_ host: HostRecord) -> Bool { host.kind == .remote || host.kind == .thisMac }

    static func portable(_ host: HostRecord) -> Bool {
        #if os(iOS)
        host.kind == .remote && host.connectionID != nil && AppModel.nativeWorkspace && WorkspacePaint.enabled &&
            ProcessInfo.processInfo.operatingSystemVersion.majorVersion == 26
        #else
        false
        #endif
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        guard message.frameInfo.isMainFrame, let origin = components.url, HostAddress.sameOrigin(origin, host.origin), let body = message.body as? [String: Any],
              let action = body["action"] as? String else { replyHandler(nil, "refused"); return }
        switch action {
        case "part":
            if take(body) { replyHandler(true, nil) } else { replyHandler(nil, "refused") }
        case "discard":
            guard let id = body["id"] as? String else { replyHandler(nil, "refused"); return }
            if incoming?.id == id { incoming = nil }
            if openingID == id { openingID = nil }
            replyHandler(true, nil)
        case "open": open(body, from: message.webView, replyHandler: replyHandler)
        case "back":
            if let viewer = AppModel.shared.keptViewer, viewer.hostID == host.id { viewer.back = body["on"] as? Bool == true }
            replyHandler(true, nil)
        case "line":
            if let viewer = AppModel.shared.keptViewer, viewer.hostID == host.id, viewer.pageID == body["id"] as? String, let text = body["text"] as? String {
                viewer.line = String(text.prefix(500))
            }
            replyHandler(true, nil)
        case "close":
            openingID = nil
            if let viewer = AppModel.shared.keptViewer, viewer.hostID == host.id { viewer.close(.closed) }
            replyHandler(true, nil)
        default: replyHandler(nil, "refused")
        }
    }

    private func take(_ body: [String: Any]) -> Bool {
        guard let id = body["id"] as? String, id.count <= 64, let index = (body["index"] as? NSNumber)?.intValue, let count = (body["count"] as? NSNumber)?.intValue,
              let text = body["text"] as? String, (1...Self.mostParts).contains(count), (0..<count).contains(index), text.utf16.count <= Self.partLength else {
            incoming = nil
            return false
        }
        let version = body["portableVersion"] as? Int
        if index == 0 { incoming = (id, count, version, 0, Data()) }
        guard incoming?.id == id, incoming?.count == count, incoming?.next == index, incoming?.version == version,
              let limit = KeptViewer.portableLimit(body["portableVersion"]), version == nil || Self.portable(host),
              let size = incoming?.page.count, version == nil || text.utf8.count <= limit - size else {
            incoming = nil
            return false
        }
        incoming?.page.append(contentsOf: text.utf8)
        incoming?.next += 1
        return true
    }

    private func open(_ body: [String: Any], from workspace: WKWebView?, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let id = body["id"] as? String, let now = incoming, now.id == id, now.next == now.count,
              let opening = body["opening"] as? [String: Any], opening["portableVersion"] as? Int == now.version else {
            incoming = nil
            replyHandler(nil, "refused")
            return
        }
        incoming = nil
        openingID = id
        let page = now.page, host = self.host
        let place = workspace?.url
        Task {
            defer { if openingID == id { openingID = nil } }
            guard let rules = await KeptRules.list(), openingID == id, let workspace, AppModel.shared.webView === workspace,
                  AppModel.shared.store.selected?.id == host.id, let url = workspace.url, host.owns(url),
                  opening["portable"] as? Bool != true || Self.portable(host) && url == place && url.fragment?.hasPrefix("/spaces/") == true,
                  let viewer = KeptViewer(hostID: host.id, pageID: id, workspace: workspace, page: page, opening: opening, rules: rules,
                                          ended: { replyHandler(["closed": $0.rawValue], nil) }) else {
                Log.workspace.warning("kept viewer refused host=\(host.address, privacy: .public)")
                replyHandler(nil, "refused")
                return
            }
            AppModel.shared.keptViewer?.close(.closed)
            Log.workspace.info("kept viewer opened host=\(host.address, privacy: .public) bytes=\(page.count)")
            AppModel.shared.keptViewer = viewer
        }
    }
}

/// The second layer under the policy: a content rule list blocking every `http(s)` and `ws(s)` load (a preconnect, a navigation the delegate let through),
/// compiled once. Not a new window's: WebKit would block it before the delegate, which loads none and opens a link a person tapped outside the app.
enum KeptRules {
    static let identifier = "openox-kept-no-network"
    static let source = #"[{"trigger":{"url-filter":"^https?://","resource-type":["document","image","style-sheet","script","font","raw","svg-document","media","ping","fetch","websocket","other"]},"action":{"type":"block"}},{"trigger":{"url-filter":"^wss?://"},"action":{"type":"block"}}]"#
    private static var compiled: WKContentRuleList?

    static func list() async -> WKContentRuleList? {
        if let compiled { return compiled }
        let list: WKContentRuleList? = await withCheckedContinuation { continuation in
            guard let store = WKContentRuleListStore.default() else { continuation.resume(returning: nil); return }
            store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: source) { list, error in
                if let error { Log.workspace.error("kept rule list failed \(error.localizedDescription, privacy: .public)") }
                continuation.resume(returning: list)
            }
        }
        compiled = list
        return list
    }
}

/// `openox-kept:` answers the viewer's one address with the kept page under the policy kept with it, as a header (only an `HTTPURLResponse` carries it), if
/// that policy sandboxes the page without its origin; anything else, a page with nothing in it.
final class KeptScheme: NSObject, WKURLSchemeHandler {
    static let scheme = "openox-kept"
    private static let empty = Data("<!doctype html><meta charset=\"utf-8\"><title></title>".utf8)
    private static let emptyPolicy = "sandbox; default-src 'none'"
    private weak var viewer: KeptViewer?

    init(viewer: KeptViewer) { self.viewer = viewer }

    /// The policy has `sandbox` and no `allow-same-origin`, as the browsers' worker checks it: the page's origin is opaque.
    static func sandboxes(_ policy: String) -> Bool {
        policy.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.contains { $0 == "sandbox" || $0.hasPrefix("sandbox ") }
            && policy.range(of: "allow-same-origin", options: .caseInsensitive) == nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { task.didFailWithError(URLError(.badURL)); return }
        let kept = viewer.flatMap { url == $0.address && Self.sandboxes($0.policy) ? $0 : nil }
        let headers = ["Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": kept?.policy ?? Self.emptyPolicy, "Cache-Control": "no-store",
                       "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else { task.didFailWithError(URLError(.badURL)); return }
        if kept == nil { Log.workspace.warning("kept page address not held") }
        task.didReceive(response)
        task.didReceive(kept?.page ?? Self.empty)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// The page's own bridge at the top of the viewer (`oxKept`, in the page world): its calls answered from what was handed over, by reply (never
/// `evaluateJavaScript`, whose answer would count as a tap); anything else `needs_host`. Its own messages: Escape closes the viewer; a failed start is shown.
/// Decision 0107 (2d-3): its data reads and saves are answered by the Host's page that opened it (`openoxKeptCall`, with the viewer's id), from its copy and
/// what waits there, so a read after a save sees it; a save once the Host is back needs the Host. A page that doesn't answer them (one from before) leaves
/// them to what was handed over, as before.
final class KeptBridge: NSObject, WKScriptMessageHandlerWithReply {
    static let name = "oxKept"
    private weak var viewer: KeptViewer?

    init(viewer: KeptViewer) { self.viewer = viewer }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let viewer, message.frameInfo.isMainFrame, viewer.isPage(message.frameInfo.request.url), let body = message.body as? [String: Any] else {
            replyHandler(nil, "refused")
            return
        }
        if body["type"] as? String == "ox-page" {
            if body["unavailable"] as? String == "assets" { viewer.imagesFailed() }
            else if body["startupError"] as? Bool == true { viewer.startupError = true }
            if body["key"] as? String == "Escape" { viewer.close(.done) }
            replyHandler(nil, nil)
            return
        }
        let function = body["function"] as? String ?? ""
        guard !viewer.portable, KeptViewer.throughPage.contains(function), let workspace = viewer.workspace, !(function == "ox.space.data.write" && viewer.back) else {
            Self.answer(viewer, function, body["arguments"], replyHandler: replyHandler)
            return
        }
        let call: [String: Any] = ["viewer": viewer.pageID, "function": function, "arguments": body["arguments"] ?? [String: Any]()]
        workspace.callAsyncJavaScript("return window.openoxKeptCall ? await window.openoxKeptCall(call) : null", arguments: ["call": call], in: nil, in: .page) { [weak viewer] result in
            guard let viewer else { replyHandler(nil, "refused"); return }
            if case .success(let value) = result, let answer = value as? [String: Any], answer["ok"] as? Bool != nil {
                Log.workspace.info("kept call function=\(function, privacy: .public) answered=page ok=\(answer["ok"] as? Bool == true)")
                replyHandler(answer, nil)
            } else {
                Self.answer(viewer, function, body["arguments"], replyHandler: replyHandler)
            }
        }
    }

    /// The call answered from what was handed over, or `needs_host`.
    private static func answer(_ viewer: KeptViewer, _ function: String, _ arguments: Any?, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        if let value = viewer.answer(function, arguments) {
            Log.workspace.info("kept call function=\(function, privacy: .public) answered=true")
            replyHandler(["ok": true, "value": value], nil)
        } else {
            Log.workspace.info("kept call function=\(function, privacy: .public) answered=false")
            replyHandler(["ok": false, "error": ["code": "needs_host", "message": viewer.words.needsHost, "recovery": ""]], nil)
        }
    }
}

/// The viewer's web view: a configuration of its own (not the workspace's), with a non-persistent store, the app's scheme, the rule list, no windows opened by
/// script, and only the page's bridge. It admits the kept address once; any other navigation, every new window and every download is refused. A link the
/// person taps (`http(s)`, `mailto`, `tel`) opens outside the app: the page's guard opens such a link in a new window, which WebKit asks for only with a tap
/// (windows aren't opened by script). `window.close()` closes the viewer.
final class KeptCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    #if DEBUG
    /// The viewer's web view, for the Mac QA app's automation (`openox-agent://debug/kept-…`).
    static weak var shown: WKWebView?
    #endif
    private let viewer: KeptViewer
    private var admitted = false
    private(set) var initialNavigation: WKNavigation?

    init(viewer: KeptViewer) { self.viewer = viewer }

    func makeWebView() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        if viewer.portable { configuration.defaultWebpagePreferences.isLockdownModeEnabled = true }
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(KeptScheme(viewer: viewer), forURLScheme: KeptScheme.scheme)
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.preferences.isElementFullscreenEnabled = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        configuration.dataDetectorTypes = []
        #endif
        let controller = WKUserContentController()
        controller.addScriptMessageHandler(KeptBridge(viewer: viewer), contentWorld: .page, name: KeptBridge.name)
        controller.add(viewer.rules)
        configuration.userContentController = controller
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        #if os(iOS)
        if viewer.portable {
            view.isOpaque = false
            view.backgroundColor = .workspaceBackground
            view.scrollView.backgroundColor = .workspaceBackground
        }
        #endif
        #if DEBUG
        view.isInspectable = true
        Self.shown = view
        #endif
        #if DEBUG && os(macOS)
        view.keepRenderingForAutomation()
        #endif
        // The page's own canvas, as a browser paints a page at its top (white unless the page says otherwise), as in its frame.
        let navigation = view.load(URLRequest(url: viewer.address))
        if viewer.portable {
            initialNavigation = navigation
            if navigation == nil {
                Task { [weak viewer] in
                    if viewer?.phase == .opening { viewer?.phase = .failed }
                }
            }
        }
        return view
    }

    func dismantle(_ view: WKWebView) {
        initialNavigation = nil
        view.stopLoading()
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        view.configuration.userContentController.removeAllContentRuleLists()
        view.navigationDelegate = nil
        view.uiDelegate = nil
    }

    /// A navigation within the page's document (as the workspace's view has it): to a fragment of the same address, or through its history; never a reload
    /// or a form's.
    private static func sameDocument(_ action: WKNavigationAction, in webView: WKWebView) -> Bool {
        switch action.navigationType {
        case .reload, .formSubmitted, .formResubmitted: return false
        default: break
        }
        guard let target = action.request.url?.absoluteString, let current = webView.url?.absoluteString,
              action.navigationType == .backForward || target.contains("#") else { return false }
        let document = { (address: String) in address.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? address }
        return document(target) == document(current)
    }

    private func openOutside(_ url: URL) {
        guard ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") else { return }
        Log.workspace.info("kept viewer opened a link outside scheme=\(url.scheme ?? "", privacy: .public)")
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if action.shouldPerformDownload {
            Log.workspace.info("kept viewer refused a download")
            decisionHandler(.cancel)
            return
        }
        if !admitted, action.targetFrame?.isMainFrame == true, url == viewer.address {
            admitted = true
            decisionHandler(.allow)
            return
        }
        // Within the page: its own fragments (a `#` link, `location.hash`, its history), which load nothing, as in its frame.
        if admitted, action.targetFrame?.isMainFrame == true, Self.sameDocument(action, in: webView) { decisionHandler(.allow); return }
        if action.targetFrame?.isMainFrame == false, url?.scheme == "about" { decisionHandler(.allow); return }
        Log.workspace.info("kept viewer refused a navigation type=\(action.navigationType.rawValue) scheme=\(url?.scheme ?? "", privacy: .public)")
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.isForMainFrame && response.response.url == viewer.address ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.cancel(nil) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.cancel(nil) }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        Log.workspace.info("kept viewer refused a window")
        if let url = action.request.url { openOutside(url) }
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) { viewer.close(.done) }

    private func finish(_ navigation: WKNavigation?, _ phase: KeptViewer.Phase) {
        guard let navigation, navigation === initialNavigation else { return }
        initialNavigation = nil
        if viewer.phase == .opening || viewer.phase == .delayed { viewer.phase = phase }
    }

    private static let checkImages = #"""
    const checked = new Set();
    async function check(root) {
        for (const node of root.querySelectorAll("template,img[src],video[poster],image,feImage")) {
            if (node instanceof HTMLTemplateElement) { await check(node.content); continue; }
            const source = (node.getAttribute("poster") ?? node.getAttribute("src") ?? node.getAttribute("href") ?? node.getAttribute("xlink:href"))?.trim();
            if (!source || !/^(data:image\/|blob:|#)/i.test(source)) throw new Error("Missing page image");
            if (source.startsWith("#") || checked.has(source)) continue;
            checked.add(source);
            const image = new Image();
            image.src = source;
            await image.decode();
            if (!/^data:image\/svg\+xml[;,]/i.test(source)) continue;
            const split = source.indexOf(","), payload = decodeURIComponent(source.slice(split + 1).split("#", 1)[0]);
            const xml = /;base64$/i.test(source.slice(0, split)) ? new TextDecoder().decode(Uint8Array.fromBase64(payload)) : payload;
            const sheet = new DOMParser().parseFromString(xml, "image/svg+xml");
            if (sheet.documentElement.localName !== "svg") throw new Error("Invalid page image");
            await check(sheet);
        }
    }
    await check(document);
    return true;
    """#

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let navigation, navigation === initialNavigation else { return }
        webView.callAsyncJavaScript(Self.checkImages, arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            guard let self, navigation === self.initialNavigation else { return }
            if case .success(let ready) = result, ready as? Bool == true {
                self.finish(navigation, .loaded)
            } else {
                self.initialNavigation = nil
                self.viewer.imagesFailed()
            }
        }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { finish(navigation, .failed) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { finish(navigation, .failed) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.workspace.error("kept viewer content process ended")
        initialNavigation = nil
        if WorkspacePaint.enabled { viewer.phase = .interrupted }
        else { viewer.close(.closed) }
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {}

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool { false }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
        nil
    }
}

struct KeptViewerView: View {
    let viewer: KeptViewer
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { viewer.close(.done) } label: {
                    Text(verbatim: viewer.words.done)
                        #if os(iOS)
                        .frame(minWidth: viewer.safeSpace ? 44 : nil, minHeight: viewer.safeSpace ? 44 : nil)
                        .contentShape(Rectangle())
                        #endif
                }
                .keyboardShortcut(.cancelAction)
                .accessibilityIdentifier("kept.done")
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: viewer.name).font(.headline).foregroundStyle(Theme.text).lineLimit(1).accessibilityIdentifier("kept.name")
                    Text(verbatim: viewer.back ? viewer.words.back : viewer.line).font(.caption).foregroundStyle(Theme.secondaryText).lineLimit(2)
                        .accessibilityIdentifier("kept.line")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if viewer.back {
                    Button(viewer.words.showLive) { viewer.close(.live) }
                        .buttonStyle(.borderedProminent)
                        #if os(iOS)
                        .controlSize(viewer.safeSpace ? .large : .regular)
                        #endif
                        .accessibilityIdentifier("kept.showLive")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            if viewer.startupError && viewer.phase == .loaded {
                Text(verbatim: viewer.words.startupError).font(.footnote).foregroundStyle(Theme.danger).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.bottom, 8).accessibilityIdentifier("kept.startupError")
            }
            Divider()
            switch viewer.phase {
            case .interrupted:
                ContentUnavailableView {
                    Label(String(localized: "This Space stopped"), systemImage: "exclamationmark.triangle")
                } description: {
                    Text(String(localized: "Unsaved changes may be lost. Close this view to return to your workspace."))
                }
                .accessibilityIdentifier("kept.stopped")
            case .failed:
                ContentUnavailableView {
                    Label(String(localized: "Couldn’t open this Space"), systemImage: "exclamationmark.triangle")
                } description: {
                    Text(verbatim: viewer.failureMessage ?? String(localized: "Choose Done, then open the Space again."))
                }
                .accessibilityIdentifier("kept.failed")
            case .opening, .delayed, .loaded:
                KeptWebView(viewer: viewer)
                    .ignoresSafeArea(edges: viewer.safeSpace ? [] : .bottom)
                    .accessibilityIdentifier("kept.web")
                    .accessibilityHidden(viewer.phase != .loaded)
                    .overlay {
                        if viewer.phase != .loaded {
                            ProgressView(viewer.phase == .delayed
                                ? String(localized: "You can wait or choose Done and open the Space again.")
                                : String(localized: "Opening Space…"))
                                .multilineTextAlignment(.center)
                                .padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
                                .background(Color.workspaceBackground)
                                .transition(reduced ? .identity : .asymmetric(insertion: .identity, removal: .opacity.animation(.easeIn(duration: 0.25))))
                                .accessibilityIdentifier("kept.opening")
                                .task {
                                    try? await Task.sleep(for: .milliseconds(4_500))
                                    if !Task.isCancelled, viewer.phase == .opening { viewer.phase = .delayed }
                                }
                        }
                    }
            }
        }
        .background(Color.workspaceBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("kept.viewer")
        .onDisappear { viewer.close(.done) }
        #if os(macOS)
        .frame(minWidth: 760, idealWidth: 980, minHeight: 560, idealHeight: 720)
        #endif
    }
}

struct KeptWebView {
    let viewer: KeptViewer
    func makeCoordinator() -> KeptCoordinator { KeptCoordinator(viewer: viewer) }
}

#if os(iOS)
extension KeptWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { context.coordinator.makeWebView() }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: KeptCoordinator) { coordinator.dismantle(view) }
}
#else
extension KeptWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView { context.coordinator.makeWebView() }
    func updateNSView(_ view: WKWebView, context: Context) {}
    static func dismantleNSView(_ view: WKWebView, coordinator: KeptCoordinator) { coordinator.dismantle(view) }
}
#endif
