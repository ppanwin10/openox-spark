import Foundation
import Observation
import OSLog
import WebKit

/// Whether the workspace can be seen yet. When it can't, it asks to be opened again by itself: a load stopped moving, or the system closed the page to free
/// memory (decision 0294). Only time with the app in front and nothing over the page counts, and nothing is tried behind the camera.
@Observable
final class WorkspacePaint {
    enum State { case opening, visible, delayed }
    /// Why it isn't there yet: a slow connection, the system closed the page, or it keeps closing it and the app waits for the person.
    enum Cause { case slow, closed, stopped }

    static let enabled = (Bundle.main.object(forInfoDictionaryKey: "OXPhoneRecovery") as? String)?.uppercased() == "YES"
    /// Seconds: before the words show, on screen before a page counts as lasting, and without an answer from the page on screen before it counts as lost.
    private static let patience = 4.5, lasting = 10.0, frozen = 10.0
    /// Seconds without any progress before a new start: soon at first (a dead connection), then longer (a computer that is slow to answer).
    private static let stalls = [4.0, 8, 12]
    private static let waits: [Double] = [0, 1, 2, 4, 8]
    private static let closings = 5

    private(set) var state = State.opening
    private(set) var cause = Cause.slow
    /// Goes up each time the view should open the workspace again.
    private(set) var asks = 0
    /// Pages in a row that the system closed soon after they opened, and new starts in a row without a page to see.
    @ObservationIgnored private(set) var losses = 0
    @ObservationIgnored private var tries = 0
    /// Where the page was when it was closed or given up; its view forgets that once the system has closed it.
    @ObservationIgnored private(set) var place: URL?

    @ObservationIgnored private weak var page: WKWebView?
    @ObservationIgnored private var clock: Task<Void, Never>?
    @ObservationIgnored private var probe: Task<Void, Never>?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var away = false
    @ObservationIgnored private var owed = false
    /// The next opening is one it asked for: the words stay up meanwhile.
    @ObservationIgnored private var again = false
    @ObservationIgnored private var shown: ContinuousClock.Instant?
    /// Seconds in front without a page to see, through every new start.
    @ObservationIgnored private var waited = 0.0
    /// What the page last said of its loading. With WebKit's own progress it tells a slow connection from a dead one.
    @ObservationIgnored private var stage = ""

    static func make() -> WorkspacePaint? { enabled ? WorkspacePaint() : nil }

    var title: String {
        switch cause {
        case .slow: String(localized: "Still opening your workspace")
        case .closed: String(localized: "Opening your workspace again")
        case .stopped: String(localized: "This page keeps closing")
        }
    }

    var message: String {
        switch cause {
        case .slow: String(localized: "The connection is slow. It keeps trying by itself.")
        case .closed: String(localized: "The system closed it, usually to free memory. It opens again by itself.")
        case .stopped: String(localized: "This device may be low on memory. Close other apps, then try again.")
        }
    }

    /// A new opening, or (`view`) a page of it that starts to load.
    func begin(_ view: WKWebView? = nil) {
        probe?.cancel()
        page = view
        stage = ""
        if state == .visible || view == nil && !again { state = .opening; waited = 0 }
        if view == nil { again = false }
        if view == nil || clock == nil { run() }
    }

    /// The person asked: from the start.
    func fresh() {
        rest()
        away = false
        owed = false
        tries = 0
        losses = 0
        cause = .slow
        state = .opening
        waited = 0
    }

    /// Another page took this one's place; what was on screen stayed there until now.
    func replaced(_ view: WKWebView) {
        if state == .visible || page !== view { begin(view) }
        check(view)
    }

    private func run() {
        clock?.cancel()
        clock = away ? nil : Task { [weak self] in
            var quiet = 0.0, silent = 0.0, last = ""
            while true {
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, let self else { return }
                if AppModel.shared.pageHeld { continue }
                if state == .visible {
                    // On screen and asked, without an answer: as good as closed.
                    silent += 0.5
                    if silent >= Self.frozen { if let page { (page.navigationDelegate as? WorkspaceCoordinator)?.lost(page) }; return }
                    continue
                }
                waited += 0.5
                let now = "\(page?.estimatedProgress ?? 0) \(stage)"
                quiet = now == last && page != nil && retry == nil ? quiet + 0.5 : 0
                last = now
                if waited >= Self.patience, state == .opening {
                    Log.workspace.warning("workspace has no confirmed visible page yet")
                    state = .delayed
                }
                if quiet >= Self.stalls[min(tries, Self.stalls.count - 1)] { ask(.slow); return }
            }
        }
    }

    func check(_ view: WKWebView) {
        guard page === view, !away else { return }
        probe?.cancel()
        probe = Task { [weak self, weak view] in
            while !Task.isCancelled, view != nil {
                // The view isn't held while the page answers: one that never does can still be let go.
                let said: String? = await withCheckedContinuation { answer in
                    guard let view else { answer.resume(returning: nil); return }
                    view.evaluateJavaScript(Self.look) { said, _ in answer.resume(returning: said as? String) }
                }
                guard !Task.isCancelled, let self, let view, page === view else { return }
                if let said {
                    if said == "shown" { appeared(); return }
                    stage = said
                    if state == .visible { state = .opening }
                }
                try? await Task.sleep(for: .milliseconds(150))
            }
        }
    }

    private static let look = """
        (() => {
          const app = document.getElementById("app");
          const stage = () => [document.readyState, performance.getEntriesByType("resource").length, document.body ? document.body.innerText.length : 0].join(" ");
          if (!app) return document.readyState === "complete" && document.body?.innerText.trim() ? "shown" : stage();
          if (app.hasAttribute("data-workspace-ready") && app.dataset.workspaceReady !== "1") return stage();
          for (const page of app.children) {
            if (!page.querySelector("button, input, textarea, a[href], [role=alert]")) continue;
            const rect = page.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.left < innerWidth) return "shown";
          }
          return stage();
        })()
        """

    private func appeared() {
        // It's here: a new start that was waiting isn't needed any more.
        for task in [clock, retry] { task?.cancel() }
        clock = nil
        retry = nil
        owed = false
        again = false
        place = nil
        if state != .visible { shown = .now }
        state = .visible
        cause = .slow
        waited = 0
        tries = 0
    }

    /// The app left the front, or something other than a page shows: nothing is tried, and the time doesn't count.
    func rest() {
        if retry != nil { owed = true }
        for task in [clock, probe, retry] { task?.cancel() }
        clock = nil
        probe = nil
        retry = nil
    }

    func leaveFront() {
        away = true
        rest()
    }

    func resume() {
        let returned = away
        away = false
        if returned { tries = 0; losses = 0; waited = 0 }
        if owed || returned && cause == .stopped && state == .delayed {
            owed = false
            ask(cause == .slow ? .slow : .closed)
        } else if returned, state != .visible, page?.isLoading == true {
            // Its connection didn't outlive the time away.
            ask(.slow)
        } else if returned || state == .visible {
            run()
            if let page { check(page) }
        }
    }

    /// The device changed network: a load on the old one doesn't end.
    func changedNetwork() {
        guard state != .visible, !away, page?.isLoading == true else { return }
        tries = 0
        ask(.slow)
    }

    /// The page's process ended. False when another page has its place already.
    func closed(_ view: WKWebView) -> Bool {
        guard page === view else { return false }
        if let shown, shown.duration(to: .now) > .seconds(Self.lasting) { losses = 0 }
        shown = nil
        if state == .visible { state = .opening; waited = 0 }
        ask(.closed)
        return true
    }

    private func ask(_ why: Cause) {
        for task in [clock, retry] { task?.cancel() }
        clock = nil
        retry = nil
        cause = why
        if let url = page?.url { place = url }
        guard !away else { owed = true; return }
        if why == .closed {
            probe?.cancel()
            probe = nil
            losses += 1
        } else {
            // What's loading may still arrive before the next start: it's watched until then.
            tries += 1
        }
        if losses > Self.closings, why == .closed {
            Log.workspace.error("workspace page keeps closing; waiting for the person")
            cause = .stopped
            state = .delayed
            return
        }
        let turn = why == .closed ? losses : tries, wait = Self.waits[min(turn, Self.waits.count) - 1]
        Log.workspace.warning("workspace opens again try=\(turn) after=\(wait) closed=\(why == .closed)")
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            // What the person has open over the page comes first: the camera, a file picker, or a Space from this device.
            while !Task.isCancelled, AppModel.shared.pageHeld { try? await Task.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled, let self else { return }
            retry = nil
            again = true
            asks += 1
        }
        if state == .opening { run() }
    }

    /// A Space's page that ended is left to the person: it never starts again by itself.
    func leave(_ view: WKWebView) -> Bool {
        guard detach(view) else { return false }
        cause = .closed
        return true
    }

    @discardableResult
    func detach(_ view: WKWebView) -> Bool {
        guard page === view else { return false }
        rest()
        owed = false
        page = nil
        return true
    }
}
