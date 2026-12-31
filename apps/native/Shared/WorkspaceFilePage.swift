import SwiftUI
import WebKit

/// Decision 0313: an HTML file of the workspace. It runs in a frame of its own under the Host's policy, apart from everything here and from the network;
/// what it asks of the Host goes through this view, and what the Host asks about it is answered below it.
struct WorkspaceFilePage: View {
    @Environment(\.workspaceStrings) private var ui
    struct Page {
        let path: String
        let bytes: Data
        let policy: String?
    }
    let page: Page
    let name: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    /// It can't be shown (false), or it tried to leave (true).
    let ended: (Bool) -> Void
    @State private var frame: PageFrameModel

    init(page: Page, name: String, client: WorkspaceClient, session: WorkspaceSession, close: @escaping () -> Void, ended: @escaping (Bool) -> Void) {
        self.page = page
        self.name = name
        self.client = client
        self.session = session
        self.close = close
        self.ended = ended
        _frame = State(initialValue: PageFrameModel(page: page, name: name, client: client))
    }

    var body: some View {
        VStack(spacing: 0) {
            PageFrameView(model: frame).accessibilityLabel(name).accessibilityIdentifier("workspace.document-page")
                .overlay {
                    if !frame.shown {
                        VStack(spacing: 12) { PageSpinner(size: 20); Text(ui("Loading HTML…")).pageText(15, 20) }
                            .foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.workspaceBackground)
                            .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.document-page-loading")
                    }
                }
            if let question = frame.question {
                FileQuestionCard(question: question, session: session, client: client) { frame.answer($0) }.id(question.id)
                    .frame(maxWidth: 760).padding(.horizontal, 16).padding(.vertical, 12).frame(maxWidth: .infinity)
                    .overlay(alignment: .top) { Theme.outline.frame(height: 1) }
            }
        }
        .onAppear { frame.escape = close; frame.ended = ended }
        .onDisappear { frame.stop() }
    }
}

/// What the Host asks before it goes on with something the page asked for.
nonisolated struct FileQuestion: Decodable, Identifiable, Sendable {
    struct Field: Decodable, Identifiable, Sendable {
        let name, label: String
        let secret, optional, multiline: Bool?
        var id: String { name }
    }
    enum Reply: Sendable { case answer(String), values([String: String]), cancel }
    let id, kind, title, body: String
    let options: [String]?
    let detail, page, done, submit: String?
    let fields: [Field]?
}

@Observable
final class PageFrameModel: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKURLSchemeHandler {
    private static let scheme = "openox-page"
    private static let handler = "page"
    /// As the Host's own (apps/linux/src/file-page.ts), where it sends none.
    private static let policy = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data: blob:; media-src data: blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src blob:; base-uri 'none'; form-action 'none'"
    private let page: WorkspaceFilePage.Page
    private let client: WorkspaceClient
    @ObservationIgnored let view: WKWebView
    @ObservationIgnored var escape: () -> Void = {}
    @ObservationIgnored var ended: (Bool) -> Void = { _ in }
    private(set) var shown = false
    private(set) var question: FileQuestion?
    @ObservationIgnored private var waiting: CheckedContinuation<FileQuestion.Reply, Never>?
    @ObservationIgnored private var answered = 0
    @ObservationIgnored private var calls = 0
    @ObservationIgnored private var last: Task<Void, Never>?
    @ObservationIgnored private var id = PageFrameModel.fresh()
    @ObservationIgnored private var used = false
    @ObservationIgnored private var stopped = false

    private static func fresh() -> String { (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased().prefix(32).description }

    init(page: WorkspaceFilePage.Page, name: String, client: WorkspaceClient) {
        self.page = page
        self.client = client
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let relay = Relay()
        configuration.setURLSchemeHandler(relay, forURLScheme: Self.scheme)
        configuration.userContentController.add(relay, name: Self.handler)
        view = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        relay.model = self
        view.navigationDelegate = self
        view.uiDelegate = self
        view.underPageBackgroundColor = .white
        let title = name.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;").replacingOccurrences(of: "<", with: "&lt;")
        view.loadHTMLString("""
        <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\
        <style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{display:block;width:100%;height:100%;border:0;background:#fff;color-scheme:light}</style></head>\
        <body><iframe id="page" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="\(title)"></iframe><script>
        const frame = document.getElementById("page"), tell = value => webkit.messageHandlers.\(Self.handler).postMessage(JSON.stringify(value));
        let loads = 0;
        addEventListener("message", event => { if (event.source === frame.contentWindow && event.data && typeof event.data === "object") try { tell(event.data); } catch {} });
        frame.addEventListener("load", () => { loads++; frame.contentWindow.postMessage({ type: "ox-page", ping: loads }, "*"); tell({ type: "loaded", count: loads }); });
        frame.src = "\(Self.scheme)://frame/";
        function answer(text) { frame.contentWindow.postMessage(JSON.parse(text), "*"); }
        </script></body></html>
        """, baseURL: URL(string: Self.scheme + "://viewer/"))
    }

    /// The web view keeps what it is given; this doesn't keep the model.
    private final class Relay: NSObject, WKScriptMessageHandler, WKURLSchemeHandler {
        weak var model: PageFrameModel?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { model?.userContentController(controller, didReceive: message) }
        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) { model?.webView(webView, start: task) }
        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, url.host() == "frame",
              let answer = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                "Content-Security-Policy": (page.policy ?? Self.policy).replacingOccurrences(of: #";?\s*frame-ancestors[^;]*"#, with: "", options: .regularExpression),
                "X-Content-Type-Options": "nosniff"]) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        task.didReceive(answer)
        task.didReceive(page.bytes)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, action.targetFrame != nil else { return .cancel }
        if action.targetFrame?.isMainFrame == true { return url.absoluteString == Self.scheme + "://viewer/" || url.scheme == "about" ? .allow : .cancel }
        // The frame is empty before it is given its page.
        if url.scheme == Self.scheme && url.host() == "frame" || url.absoluteString == "about:blank" { return .allow }
        ended(true)
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { ended(false) }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url, ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased()) else { return nil }
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
        return nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard !stopped, message.frameInfo.isMainFrame, let text = message.body as? String,
              let data = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let type = data["type"] as? String else { return }
        switch type {
        case "loaded":
            guard let count = data["count"] as? Int else { return }
            Task {
                try? await Task.sleep(for: .seconds(3))
                if answered < count, !stopped { ended(count > 1) }
            }
        case "ox-call": call(data)
        case "ox-page":
            if data["height"] is NSNumber { shown = true }
            else if data["startupError"] as? Bool == true { break }
            else if data["unavailable"] is String { ended(false) }
            else if let pong = data["pong"] as? Int { answered = max(answered, pong); shown = true }
            else if data["key"] as? String == "Escape" { escape() }
        default: break
        }
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        answer(.cancel)
        view.stopLoading()
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        leave(id)
    }

    private func leave(_ id: String) {
        guard used, let body = try? JSONSerialization.data(withJSONObject: ["session": id]) else { return }
        used = false
        Task { [client] in _ = try? await client.pageCall("close", body) }
    }

    // MARK: Calls

    func answer(_ reply: FileQuestion.Reply) {
        question = nil
        waiting?.resume(returning: reply)
        waiting = nil
    }

    private func reply(_ call: [String: Any], _ result: [String: Any]) {
        guard !stopped, let doc = call["doc"], let number = call["id"] else { return }
        var message = result
        message["type"] = "ox-result"
        message["doc"] = doc
        message["id"] = number
        guard let text = (try? JSONSerialization.data(withJSONObject: message)).flatMap({ String(data: $0, encoding: .utf8) }) else { return }
        view.callAsyncJavaScript("answer(text)", arguments: ["text": text], in: nil, in: .page)
    }

    private static func problem(_ code: String, _ message: String, _ recovery: String = "") -> [String: Any] {
        ["ok": false, "error": ["code": code, "message": message, "recovery": recovery]]
    }

    /// One after another, as the page's own viewer sends them; at most 16 wait.
    private func call(_ call: [String: Any]) {
        guard call["id"] is Int, call["doc"] is String, let function = call["function"] as? String else { return }
        guard calls < 16 else {
            reply(call, Self.problem("rate_limited", "HTML service call limit reached; wait before retrying", "Wait for earlier calls to finish."))
            return
        }
        calls += 1
        let before = last
        last = Task { [weak self] in
            await before?.value
            guard let self else { return }
            let result = stopped ? nil : await run(function, call)
            calls -= 1
            if let result { reply(call, result) }
        }
    }

    private func run(_ function: String, _ call: [String: Any]) async -> [String: Any]? {
        let sent = id
        used = true
        var body: [String: Any] = ["session": sent, "path": page.path, "function": function, "arguments": call["arguments"] ?? [String: Any]()]
        if let source = call["source"] as? String { body["source"] = source }
        do {
            var outcome = try await post("call", body)
            while let asked = outcome["interaction"] {
                guard !stopped else { return nil }
                let next = try JSONDecoder().decode(FileQuestion.self, from: JSONSerialization.data(withJSONObject: asked))
                let said = await withCheckedContinuation { continuation in
                    waiting = continuation
                    question = next
                }
                guard !stopped else { return nil }
                var answer: [String: Any] = ["session": sent, "interaction": next.id]
                switch said {
                case .answer(let words): answer["answer"] = words
                case .values(let values): answer["values"] = values
                case .cancel: answer["cancel"] = true
                }
                outcome = try await post("answer", answer)
                if outcome["status"] as? Int == 400, answer["cancel"] == nil { outcome = try await post("answer", ["session": sent, "interaction": next.id, "cancel": true]) }
            }
            if outcome["ok"] as? Bool == true { return ["ok": true, "value": outcome["value"] ?? NSNull()] }
            return ["ok": false, "error": outcome["error"] ?? ["code": "failed", "message": "Service operation failed", "recovery": ""]]
        } catch {
            if id == sent { leave(sent); id = Self.fresh() }
            return Self.problem("unavailable", error.localizedDescription, "Try again.")
        }
    }

    private func post(_ step: String, _ body: [String: Any]) async throws -> [String: Any] {
        do {
            let line = try await client.pageCall(step, JSONSerialization.data(withJSONObject: body))
            guard let outcome = try JSONSerialization.jsonObject(with: line) as? [String: Any] else { throw URLError(.cannotParseResponse) }
            return outcome
        } catch let error as ComputerAPI.Failure where error.status != 0 {
            var refused = Self.problem(error.status == 429 ? "rate_limited" : "failed", error.message)
            refused["status"] = error.status
            return refused
        }
    }
}

#if os(macOS)
private struct PageFrameView: NSViewRepresentable {
    let model: PageFrameModel
    func makeNSView(context: Context) -> WKWebView { model.view }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
private struct PageFrameView: UIViewRepresentable {
    let model: PageFrameModel
    func makeUIView(context: Context) -> WKWebView { model.view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif

private struct FileQuestionCard: View {
    @Environment(\.workspaceStrings) private var ui
    let question: FileQuestion
    let session: WorkspaceSession
    let client: WorkspaceClient
    let answer: (FileQuestion.Reply) -> Void
    @State private var values: [String: String] = [:]
    @State private var problem: String?
    @State private var browser: WorkspaceClient.BrowserTask?

    private func label(_ option: String) -> String {
        switch option {
        case "Approve": ui("Allow")
        case "Approve once": ui("Allow once")
        case "Always approve": ui("Always allow this kind")
        case "Deny": ui("Don’t allow")
        default: ui.catalog(option)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                GlyphIcon(question.kind == "approval" ? "shield" : question.kind == "page" ? "globe" : "key", size: 18).foregroundStyle(Theme.workspaceSecondary)
                Text(verbatim: ui.catalog(question.title)).pageText(17, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            if !question.body.isEmpty { Text(verbatim: ui.catalog(question.body)).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
            if let detail = question.detail, !detail.isEmpty { TechnicalDetails(text: detail, id: "document-question") }
            ForEach(question.fields ?? []) { field in
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: ui.catalog(field.label) + (field.optional == true ? " · " + ui("Optional") : "")).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                    let value = Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 })
                    Group {
                        if field.secret == true { SecureField("", text: value) }
                        else { TextField("", text: value, axis: field.multiline == true ? .vertical : .horizontal).lineLimit(field.multiline == true ? 4...12 : 1...1) }
                    }
                    .textFieldStyle(.plain).font(.system(size: 15)).autocorrectionDisabled().modifier(SpaceField(focused: false))
                    .accessibilityLabel(field.label).accessibilityIdentifier("workspace.document-field.\(field.name)")
                }
            }
            if let problem { Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).accessibilityIdentifier("workspace.document-question-error") }
            HStack(spacing: 8) {
                if question.kind == "approval" {
                    ForEach(question.options ?? [], id: \.self) { option in
                        Button(label(option)) { answer(.answer(option)) }
                            .buttonStyle(PageControlStyle(kind: option == "Approve" || option == "Approve once" ? .primary : .secondary, accent: session.palette))
                            .accessibilityIdentifier("workspace.document-answer.\(option)")
                    }
                } else if question.kind == "page" {
                    Button(ui("Open page")) { Task { await open() } }.buttonStyle(PageControlStyle()).accessibilityIdentifier("workspace.document-browser")
                    Button(ui.catalog(question.done ?? "Done")) { answer(.answer(question.done ?? "Done")) }
                        .buttonStyle(PageControlStyle(kind: .primary, accent: session.palette)).accessibilityIdentifier("workspace.document-browser-done")
                    cancel
                } else {
                    Button(question.submit.map(ui.catalog) ?? ui("Save"), action: submit)
                        .buttonStyle(PageControlStyle(kind: .primary, accent: session.palette)).accessibilityIdentifier("workspace.document-submit")
                    cancel
                }
            }
        }
        .padding(17).frame(maxWidth: .infinity, alignment: .leading).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.outline).allowsHitTesting(false) }
        .sheet(item: $browser) { item in WorkspaceBrowserViewer(client: client, session: session, item: item, control: true) }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.document-question")
    }

    private var cancel: some View {
        Button(ui("Cancel")) { answer(.cancel) }.buttonStyle(PageControlStyle()).accessibilityIdentifier("workspace.document-answer-cancel")
    }

    private func submit() {
        var kept: [String: String] = [:]
        for field in question.fields ?? [] {
            let value = values[field.name] ?? ""
            if value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if field.optional == true { continue }
                problem = ui("Fill out this field") + ": " + ui.catalog(field.label)
                return
            }
            kept[field.name] = value
        }
        answer(.values(kept))
    }

    private func open() async {
        do {
            guard let item = try await client.browserTasks().first(where: { $0.key == question.page?.lowercased() }) else { throw WorkspaceClient.Issue.browserChanged }
            browser = item
        } catch {
            session.accessFailed(error, from: client)
            problem = ui.error(error)
        }
    }
}

/// WebM and Ogg, which only the web view's own player reads; its bytes come from the Host as it asks for them.
struct WorkspaceWebMedia: View {
    let playback: WorkspaceFilePlayback
    let failed: () -> Void
    @State private var player = WebPlayer()

    var body: some View {
        WebPlayerView(player: player).onAppear { player.open(playback, failed: failed) }.onDisappear { player.close() }
    }
}

private final class WebPlayer: NSObject, WKURLSchemeHandler, WKNavigationDelegate {
    private static let scheme = "openox-media"
    private var source: WorkspaceFileParts?
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var failed: () -> Void = {}
    private(set) lazy var view: WKWebView = {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.setURLSchemeHandler(self, forURLScheme: Self.scheme)
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #else
        configuration.preferences.isElementFullscreenEnabled = true
        #endif
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        return view
    }()

    func open(_ playback: WorkspaceFilePlayback, failed: @escaping () -> Void) {
        source = playback.source
        self.failed = failed
        let tag = playback.video ? "video" : "audio", ext = (playback.path as NSString).pathExtension.lowercased()
        view.loadHTMLString("""
        <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{color-scheme:light dark;background:light-dark(#fff,#181818)}body{margin:0}\
        div{display:grid;place-items:center;box-sizing:border-box;height:100vh;padding:8px 16px 24px}video{max-width:100%;max-height:100%;border-radius:12px}audio{width:min(560px,100%)}</style>\
        <div><\(tag) controls playsinline preload="metadata" src="\(Self.scheme)://play/file.\(ext)"></\(tag)></div>
        """, baseURL: URL(string: Self.scheme + "://viewer/"))
    }

    func close() {
        view.loadHTMLString("", baseURL: nil)
        for task in tasks.values { task.cancel() }
        tasks = [:]
    }

    func webView(_ webView: WKWebView, start request: any WKURLSchemeTask) {
        guard let source, let url = request.request.url, url.host() == "play" else { request.didFailWithError(URLError(.fileDoesNotExist)); return }
        let id = ObjectIdentifier(request), range = request.request.value(forHTTPHeaderField: "Range")
        tasks[id] = Task {
            do {
                let total = try await source.whole()
                let asked = range?.wholeMatch(of: #/bytes=(\d+)-(\d*)/#), start = asked.flatMap { Int64($0.1) } ?? 0
                let end = min(total, (asked.flatMap { Int64($0.2) } ?? total - 1) + 1)
                var headers = ["Content-Type": source.mime, "Content-Length": String(end - start), "Accept-Ranges": "bytes"]
                if asked != nil { headers["Content-Range"] = "bytes \(start)-\(end - 1)/\(total)" }
                guard tasks[id] != nil, let answer = HTTPURLResponse(url: url, statusCode: asked == nil ? 200 : 206, httpVersion: "HTTP/1.1", headerFields: headers) else { return }
                request.didReceive(answer)
                var place = start
                while place < end {
                    let part = try await source.part(from: place, to: end)
                    guard tasks[id] != nil, !part.isEmpty else { return }
                    request.didReceive(part)
                    place += Int64(part.count)
                }
                request.didFinish()
            } catch {
                guard tasks[id] != nil else { return }
                request.didFailWithError(error)
                failed()
            }
            tasks[id] = nil
        }
    }

    func webView(_ webView: WKWebView, stop request: any WKURLSchemeTask) { tasks.removeValue(forKey: ObjectIdentifier(request))?.cancel() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.navigationType == .other && ["about", Self.scheme].contains(action.request.url?.scheme) ? .allow : .cancel
    }
}

#if os(macOS)
private struct WebPlayerView: NSViewRepresentable {
    let player: WebPlayer
    func makeNSView(context: Context) -> WKWebView { player.view }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
private struct WebPlayerView: UIViewRepresentable {
    let player: WebPlayer
    func makeUIView(context: Context) -> WKWebView { player.view }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif

/// A file of the workspace on this device.
enum WorkspaceDownload {
    /// `keep`: where downloads go; otherwise a place that is cleared again.
    static func fetch(_ path: String, client: WorkspaceClient, search: UUID?, keep: Bool) async throws -> URL {
        let name = { $0.isEmpty || $0 == "." || $0 == ".." ? "download" : $0 }((path as NSString).lastPathComponent)
        let file = try await client.downloadFile(path, search: search)
        #if os(macOS)
        if keep {
            let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
            var place = URL.downloadsDirectory.appending(path: name), index = 2
            while FileManager.default.fileExists(atPath: place.path) {
                place = URL.downloadsDirectory.appending(path: ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)")
                index += 1
            }
            try FileManager.default.moveItem(at: file, to: place)
            return place
        }
        #endif
        let folder = FileManager.default.temporaryDirectory.appending(path: "download-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let place = folder.appending(path: name)
        try FileManager.default.moveItem(at: file, to: place)
        return place
    }

    static func tell(_ file: URL, host: HostRecord) {
        #if os(macOS)
        DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: file.path)
        AppModel.shared.show(String(localized: "Downloaded \(file.lastPathComponent)"), reveal: file)
        #else
        AppModel.shared.receivedDownload(DownloadedFile(directory: file.deletingLastPathComponent(), file: file, host: host))
        #endif
    }
}

#if os(macOS)
/// A page in a window of its own.
enum WorkspaceFileWindow {
    private static var open: [NSWindow] = []

    static func open(_ file: WorkspaceFile, session: WorkspaceSession, ui: WorkspaceStrings) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1_000, height: 760), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = file.name
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 480, height: 360)
        window.contentView = NSHostingView(rootView: WorkspaceDocumentView(file: file, session: session, alone: true).ignoresSafeArea()
            .workspaceLanguage(ui).environment(AppModel.shared).preferredColorScheme(session.appearance?.mode.scheme))
        window.center()
        open.append(window)
        NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak window] _ in
            MainActor.assumeIsolated {
                window?.contentView = nil
                open.removeAll { $0 === window }
            }
        }
        window.makeKeyAndOrderFront(nil)
    }
}
#endif
