import OSLog
import SwiftUI
import WebKit

/// Decision 0313: what the Mac's window doesn't draw itself, a Space above all, is the Host's own page inside it. The page has its navigation where the window has its own, so nothing
/// moves when it comes and goes; a link to something the window draws comes back to the window. The page is kept a while for the next time.
@Observable
final class WorkspaceInside {
    /// What this window draws itself, in the page's addresses.
    static let own = #"^(|main|home|side|search|c/\d+|remove/.+|desktop|services|skills|file/[^?]+|create-space(\?from=%23%2F(library|feed|ideas|goals)(%2F[^?]+)?)?|inbox(/.*)?|(feed|ideas|goals|todos)(/[^/?]+)?|computer(/pair)?|connectors|library(/(spaces|documents|images|videos|podcasts|system))?|settings([/?].*)?|activity(/watches/[^/?]+)?|schedules|automations)$"#

    enum Problem: Equatable {
        /// The page's own process ended; `space`: a Space's.
        case stopped(space: Bool)
        case missing, away(String)

        func words(_ ui: WorkspaceStrings) -> (title: String, message: String) {
            switch self {
            case .stopped(let space): (space ? ui("This Space stopped") : ui("This page stopped"), ui("Unsaved changes may be lost."))
            case .missing: (ui("Couldn’t open this page"), ui("The original item isn’t available. Nothing was recreated."))
            case .away(let why): (ui("Couldn’t open this page"), why)
            }
        }
    }

    let host: HostRecord
    /// What the window shows in the page now.
    private(set) var path: String?
    private(set) var ready = false
    private(set) var problem: Problem?
    private(set) var view: WKWebView?
    @ObservationIgnored var handed: (String) -> Void = { _ in }
    /// How long a page out of sight is kept, and how long one that doesn't say it is ready is waited for.
    @ObservationIgnored var kept = Duration.seconds(600)
    @ObservationIgnored var patience = Duration.seconds(8)
    @ObservationIgnored private var coordinator: WorkspaceCoordinator?
    @ObservationIgnored private var leaving: Task<Void, Never>?
    @ObservationIgnored private var waiting: Task<Void, Never>?
    /// The page in `view` is there, and takes another address without loading again.
    @ObservationIgnored private var came = false

    init(host: HostRecord) { self.host = host }

    func show(_ path: String) {
        leaving?.cancel()
        // Pressed once more while it comes.
        if self.path == path, view != nil, problem == nil, !ready { return }
        self.path = path
        ready = false
        problem = nil
        guard let view, came else { renew(); return }
        wait(for: view)
        view.evaluateJavaScript("window.openoxShowPart?.(\(Self.quoted(path))) === true") { [weak self] shown, _ in
            guard let self, self.path == path, self.view === view, shown as? Bool != true else { return }
            renew()
        }
    }

    func hide() {
        guard path != nil else { return }
        path = nil
        ready = false
        problem = nil
        waiting?.cancel()
        rest()
    }

    /// The window is there again with the page in it.
    func resume() {
        guard path != nil else { return }
        leaving?.cancel()
        if view == nil, problem == nil { renew() }
    }

    /// The window closes. What is written in the page and not sent stays with it; any other page goes.
    func park() {
        guard view != nil else { return }
        waiting?.cancel()
        leaving?.cancel()
        leaving = Task { [weak self] in
            guard let self else { return }
            let unsent = await unsent()
            guard !Task.isCancelled else { return }
            if unsent { rest() } else { drop() }
        }
    }

    private func rest() {
        leaving?.cancel()
        leaving = Task { [weak self] in
            while let time = self?.kept {
                do { try await Task.sleep(for: time) } catch { return }
                guard let self, await !unsent() else { continue }
                if !Task.isCancelled { drop() }
                return
            }
        }
    }

    private func unsent() async -> Bool {
        guard let view, came else { return false }
        return (try? await view.evaluateJavaScript("window.openoxUnsent?.() === true")) as? Bool == true
    }

    /// The page's own process ended. It may have been the page's doing, so what was on screen comes again only when asked (decision 0294).
    func lost() {
        Log.workspace.error("page inside the window ended; shown=\(self.path != nil)")
        drop()
        if let path { problem = .stopped(space: path.hasPrefix("spaces/")) }
    }

    func renew() {
        drop()
        if let path { open(path) }
    }

    func drop() {
        leaving?.cancel()
        waiting?.cancel()
        ready = false
        came = false
        problem = nil
        guard let view else { return }
        coordinator?.dismantle(view)
        view.removeFromSuperview()
        self.view = nil
        coordinator = nil
    }

    func receive(_ action: String, _ body: [String: Any]) {
        switch action {
        case "part-ready":
            came = true
            if path != nil { ready = true; problem = nil }
        case "part-open":
            guard path != nil, let next = body["path"] as? String else { break }
            if let here = body["here"] as? String { path = here }
            handed(next)
        case "part-done": hide()
        case "hosts": AppModel.shared.sheet = .hosts
        case "full-control": AppModel.shared.fullControl = body["on"] as? Bool == true
        default: break
        }
    }

    /// A page that is there and doesn't say so is shown as it is; one that hasn't come says that, and still shows when it does.
    private func wait(for view: WKWebView) {
        waiting?.cancel()
        waiting = Task { [weak self, weak view] in
            guard let patience = self?.patience else { return }
            do { try await Task.sleep(for: patience) } catch { return }
            guard let self, let view, self.view === view, path != nil, problem == nil, !ready else { return }
            Log.workspace.warning("page inside the window doesn't say it is ready; loading=\(view.isLoading)")
            if view.isLoading { problem = .away(HostProbe.reachability(URLError(.timedOut))) } else { ready = true }
        }
    }

    private func open(_ path: String) {
        guard let url = URL(string: host.home.absoluteString + "#/" + path), host.owns(url) else { problem = .missing; return }
        let coordinator = WorkspaceCoordinator(host: host, start: NavigationRequest(hostID: host.id, url: url)) { [weak self] error in
            self?.waiting?.cancel()
            self?.problem = .away(HostProbe.reachability(error))
        }
        coordinator.inside = self
        self.coordinator = coordinator
        let view = coordinator.makeWebView()
        self.view = view
        wait(for: view)
    }

    private static func quoted(_ text: String) -> String {
        (try? JSONEncoder().encode(text)).map { String(decoding: $0, as: UTF8.self) } ?? "\"\""
    }

    func script(handler: String, version: String) -> String {
        """
        (() => {
          const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(handler);
          if (!handler) return;
          const own = new RegExp(\(Self.quoted(Self.own))), say = (action, more) => handler.postMessage(Object.assign({ action }, more || {}));
          let wanted = \(Self.quoted(path ?? ""));
          const part = Object.freeze({ has: path => path !== wanted && own.test(path), open(path) { say("part-open", { path: String(path), here: location.hash.replace(/^#\\/?/, "") }); }, ready() { say("part-ready"); }, done() { say("part-done"); } });
          const shell = Object.freeze({ platform: "macos", version: "\(version)", opening: false, showHosts() { say("hosts"); }, appZoom() {}, fullControl(on) { say("full-control", { on: on === true }); }, part });
          Object.defineProperty(window, "\(handler)", { value: shell, writable: false, configurable: false });
          Object.defineProperty(window, "openoxShowPart", { writable: false, configurable: false, value(path) {
            if (!document.querySelector(".shell")) return false;
            wanted = String(path);
            const next = "#/" + wanted, done = () => setTimeout(part.ready);
            if (location.hash === next) done(); else { addEventListener("hashchange", done, { once: true }); location.hash = next; }
            return true;
          } });
        })();
        """
    }
}

/// The window keeps its navigation while the page comes; then the page has the whole window, its own navigation in the same place.
struct WorkspaceInsideView: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    @State private var slow = false
    private var inside: WorkspaceInside { session.inside }

    var body: some View {
        ZStack {
            Color.workspaceBackground.padding(.leading, 78)
            if let problem = inside.problem?.words(ui) {
                MessageView(symbol: "exclamationmark.triangle", title: problem.title, message: problem.message) {
                    Button(ui("Try Again")) { inside.renew() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.inside-retry")
                }
                .padding(.leading, 78)
            } else if slow && !inside.ready {
                ProgressView().controlSize(.small).padding(.leading, 78).accessibilityLabel(ui("Opening workspace…"))
            }
            if let view = inside.view {
                InsidePage(view: view, ready: inside.ready).id(ObjectIdentifier(view)).opacity(inside.ready ? 1 : 0).accessibilityHidden(!inside.ready).accessibilityIdentifier("workspace.inside")
            }
        }
        .overlay(alignment: .bottom) { WorkspaceGoneNote(session: session).padding(.bottom, 12) }
        .task(id: inside.path) {
            slow = false
            inside.resume()
            do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
            slow = true
        }
    }
}

private struct InsidePage: NSViewRepresentable {
    let view: WKWebView
    let ready: Bool

    func makeNSView(context: Context) -> WKWebView { view }
    func makeCoordinator() -> Shown { Shown() }
    func updateNSView(_ page: WKWebView, context: Context) {
        guard ready != context.coordinator.ready else { return }
        context.coordinator.ready = ready
        // Keys are the page's while it is there: Space, the arrows and Escape.
        if ready { DispatchQueue.main.async { page.window?.makeFirstResponder(page) } }
    }

    final class Shown { var ready = false }
}
