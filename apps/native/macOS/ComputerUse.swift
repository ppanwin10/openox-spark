import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import CryptoKit
import IOKit.pwr_mgt
import OpenDirectory
import ScreenCaptureKit
import Security

private final class InputReadiness {
    private let events = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    private let observer: AXObserver
    private let node: AXUIElement
    private let notification: CFString

    init?(pid: pid_t, item: DesktopOutline.Element, typing: Bool) {
        var created: AXObserver?
        guard AXObserverCreate(pid, { _, _, _, context in
            if let context { Unmanaged<InputReadiness>.fromOpaque(context).takeUnretainedValue().events.continuation.yield(()) }
        }, &created) == .success, let created else { return nil }
        observer = created
        let focus = !typing && item.role != kAXRowRole
        node = focus ? AXUIElementCreateApplication(pid) : item.element
        notification = (focus ? kAXFocusedUIElementChangedNotification : typing ? kAXValueChangedNotification : kAXSelectedChildrenChangedNotification) as CFString
        guard AXObserverAddNotification(created, node, notification, Unmanaged.passUnretained(self).toOpaque()) == .success else { return nil }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .commonModes)
    }

    func wait() async {
        let continuation = events.continuation
        let timeout = Task {
            try await Task.sleep(for: .milliseconds(120))
            continuation.yield(())
        }
        defer { timeout.cancel() }
        var iterator = events.stream.makeAsyncIterator()
        _ = await iterator.next()
    }

    func stop() {
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        AXObserverRemoveNotification(observer, node, notification)
        events.continuation.finish()
    }
}

/// Decision 0049, agent computer use: the Host's `ox.computer.*` tools reach the Mac through these bridge commands.
/// The Host decides what may run (rules, app policy, cards and hand-over). Each step names the app it was checked against, and the bridge acts only while
/// that app is in front (bringing it back after a card when asked), never in another app's window or in OpenOx itself, never types into a password field,
/// and doesn't drop on the Trash unless the person approved it. A step stopped at the Mac, or cancelled by the Host, sends nothing more.
final class DesktopAgent {
    static let checkedPlans = (Bundle.main.object(forInfoDictionaryKey: "OXComputerPlans") as? String)?.uppercased() == "YES"
    private var input = DesktopInput()
    private var outline = DesktopOutline()
    private var reviewed: ReviewedWindow?
    private var observations = 0
    private var windowID: String?
    private var controlIDs: [AXUIElement: String] = [:]
    /// Decision 0303: the message boxes that stood beside what was about to be clicked, newest last.
    private var boxes: [SendCheck.Boxes] = []
    private var terminalTargets: [(window: AXUIElement, field: AXUIElement, id: String, expires: Date)] = []
    private struct TaskWindow {
        let window: AXUIElement
        let terminal: AXUIElement?
        let bar: AXUIElement?
        let title: String
        let id: String
        let identity: String

        func current(_ pid: pid_t?) -> Bool {
            guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == pid,
                  app.bundleIdentifier != Bundle.main.bundleIdentifier, app.bundleIdentifier != "com.openox.agent",
                  DesktopOutline.element(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) == window,
                  DesktopOutline.string(window, kAXTitleAttribute) == title, !IsSecureEventInputEnabled(), !DesktopOutline.focusIsSecure() else { return false }
            return terminal == nil || DesktopOutline.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) == terminal
        }
    }
    private var taskWindows: [TaskWindow] = []
    private var usedStep: String?
    private var readiness: InputReadiness?

    func invalidatePlan(localInput: Bool = false) {
        if !localInput { reviewed = nil }
        readiness?.stop()
        readiness = nil
        windowID = nil
        controlIDs.removeAll()
    }

    func run(_ message: [String: Any], locked: Bool, stopped: () -> Bool) async -> [String: Any] {
        switch message["op"] as? String {
        case "idle":
            var data: [String: Any] = ["seconds": PersonInput.idleSeconds().rounded(), "watching": PersonInput.frontKeepsDisplayOn()]
            if let app = message["app"] as? String { data["app"] = PersonInput.secondsSince(used: app) }
            return ["ok": true, "data": data]
        case "look": return stopped() ? Self.failure("stopped") : await look(message, locked: locked)
        default: break
        }
        let pending = reviewed
        reviewed = nil
        if locked { return Self.failure("locked") }
        if stopped() { return Self.failure("stopped") }
        if message["op"] as? String == "window_image" {
            invalidatePlan()
            guard Self.checkedPlans, message["checkedPlan"] == nil, message["screenshot"] == nil, let pending,
                  let image = await pending.capture(message, stopped: stopped) else { return Self.failure("window_changed") }
            return ["ok": true, "data": image]
        }
        if message["checkedPlan"] != nil {
            guard Self.checkedPlans, message["checkedPlan"] as? Int == 1, message["screenshot"] as? Bool != true,
                  CGPreflightScreenCaptureAccess(), AXIsProcessTrusted() else { return Self.failure("unavailable") }
        } else { invalidatePlan() }
        switch message["op"] as? String {
        case "observe": return await observe(message)
        case "task_scroll": return scrollTask(message, stopped: stopped)
        case "open_app": return await openApp(message["app"] as? String ?? "", resolve: message["resolve"] as? Bool == true)
        case "act": return await act(message, stopped: stopped)
        default: return Self.failure("failed", "Unknown command.")
        }
    }

    /// Decision 0296: an app's window read where it is, in the background. Nothing opens, comes forward, is clicked or typed, and what the person has in front keeps the keyboard.
    /// Read away from the main actor, so an app that is slow to answer never holds up OpenOx.
    /// Decision 0300: with `place` it is the one window or tab that `named` tells from the others, or none. Terminal's tabs come from Terminal itself where macOS lets OpenOx ask, so that works on a locked Mac too.
    private func look(_ message: [String: Any], locked: Bool) async -> [String: Any] {
        let name = (message["app"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines), open = LookPlace.openApps()
        func called(_ app: NSRunningApplication, _ value: String?) -> Bool { value?.localizedCaseInsensitiveCompare(name) == .orderedSame }
        // An app is also found by the name of its file, which stays the same in every language.
        guard let app = open.first(where: { $0.bundleIdentifier == name || called($0, $0.localizedName) || called($0, $0.bundleURL?.deletingPathExtension().lastPathComponent) }) else {
            return Self.failure("not_running", open.compactMap(\.localizedName).prefix(30).joined(separator: "; "))
        }
        guard app.bundleIdentifier != Bundle.main.bundleIdentifier, app.bundleIdentifier != "com.openox.agent" else { return Self.failure("own_app") }
        let request = LookRequest(pid: app.processIdentifier, title: message["window"] as? String, named: message["named"] as? String, place: message["place"] as? Bool == true, whole: message["whole"] as? Bool == true, earlier: message["earlier"] as? Bool == true,
                                  limit: min(max((message["maxElements"] as? NSNumber)?.intValue ?? 200, 1), 500), visibleTerminal: message["visibleTerminal"] as? Bool == true)
        // A window that isn't named is the one in use, which only Accessibility tells.
        if app.bundleIdentifier == TerminalTabs.bundleID, request.place || request.title != nil {
            let answer = await Task.detached(priority: .userInitiated) { TerminalTabs.access() == .allowed ? LookRequest.tab(request) : nil }.value
            if let answer { return answer.reply(DesktopOutline.describe(app)) }
        }
        if locked { return Self.failure("locked") }
        guard AXIsProcessTrusted() else { return Self.failure("no_accessibility") }
        if message["fields"] as? String == "focus" { return await readBoxes(of: app) }
        if message["fields"] as? String == "window" { return await readBoxes(of: app, whole: true) }
        if message["fields"] as? String == "beside" {
            let named = message["element"] as? String, known = named.flatMap { id in outline.elements.first { $0.id == id }?.element }
            let point = (message["x"] as? NSNumber).flatMap { x in (message["y"] as? NSNumber).map { CGPoint(x: x.doubleValue, y: $0.doubleValue) } }
            guard let control = known ?? (named == nil ? point.flatMap(Self.element(at:)) : nil) else { return Self.failure("element_gone") }
            return await readBoxes(of: app, beside: SendCheck.Control(element: control))
        }
        return await Task.detached(priority: .userInitiated) { LookRequest.window(request) }.value.reply(DesktopOutline.describe(app))
    }

    private nonisolated struct BoxesRead: @unchecked Sendable { var data: [String: Any]?; var boxes: SendCheck.Boxes? }

    /// Decision 0303: what stands in the message boxes of the window in use: in the one with the focus, in those that stand with what is about to be clicked, or in all of them.
    private func readBoxes(of app: NSRunningApplication, beside control: SendCheck.Control? = nil, whole: Bool = false) async -> [String: Any] {
        let pid = app.processIdentifier
        let read = await Task.detached(priority: .userInitiated) { () -> BoxesRead in
            guard let app = NSRunningApplication(processIdentifier: pid) else { return BoxesRead() }
            let root = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(root, 2)
            guard let window = DesktopOutline.element(root, kAXFocusedWindowAttribute) else { return BoxesRead() }
            guard let control = control?.element ?? (whole ? window : nil) else {
                guard let field = DesktopOutline.element(root, kAXFocusedUIElementAttribute), DesktopOutline.string(field, kAXSubroleAttribute) != kAXSecureTextFieldSubrole else { return BoxesRead() }
                let text = SendCheck.value(field) ?? "", one: [String: Any] = ["id": "f1", "letters": SendCheck.letters(text), "role": DesktopOutline.string(field, kAXRoleAttribute) ?? "", "label": String(DesktopOutline.name(field).prefix(200)), "value": String(text.prefix(500)), "x": 0, "y": 0, "width": 0, "height": 0]
                return BoxesRead(data: ["elements": [one], "truncated": false].merging(SendCheck.attached(to: field, in: window).map { ["attached": $0] } ?? [:]) { $1 })
            }
            let found = DesktopOutline.read(app, limit: 60, prefix: "f", behind: window, beside: control), id = UUID().uuidString
            // A password that stands there is nothing to vouch for.
            var data = found.json
            data["truncated"] = found.truncated || found.elements.contains(where: \.secure)
            data["boxes"] = id
            data["elements"] = zip(data["elements"] as? [[String: Any]] ?? [], found.elements).map { entry, element in entry.merging(["letters": SendCheck.letters(SendCheck.value(element.element) ?? "")]) { $1 } }
            let attached = found.elements.map { SendCheck.attached(to: $0.element, in: window) }
            if !attached.contains(nil) { data["attached"] = attached.compactMap { $0 }.max() ?? 0 }
            return BoxesRead(data: data, boxes: SendCheck.Boxes(id: id, pid: pid, window: window, fields: found.elements.map(\.element)))
        }.value
        guard let data = read.data else { return Self.failure("no_window") }
        if let found = read.boxes { boxes = boxes.suffix(7) + [found] }
        return ["ok": true, "data": data]
    }

    private nonisolated struct LookRequest: Sendable {
        let pid: pid_t
        let title, named: String?
        let place, whole, earlier: Bool
        let limit: Int
        let visibleTerminal: Bool

        struct Answer: @unchecked Sendable {
            var data: [String: Any]?
            var titles: [String] = []
            var error = "no_window"

            @MainActor func reply(_ app: [String: Any]) -> [String: Any] {
                guard var data else { return DesktopAgent.failure(error, titles.joined(separator: "; ")) }
                data["app"] = app
                data["windows"] = titles
                return ["ok": true, "data": data]
            }
        }

        /// One tab of Terminal, by its title or by what it shows. Nothing where Terminal doesn't answer, so that no tab is said to be gone then.
        static func tab(_ request: LookRequest) -> Answer? {
            guard let tabs = TerminalTabs.all(), !tabs.isEmpty else { return nil }
            var answer = Answer(titles: Array(tabs.map(\.title).prefix(20)))
            let index: Int
            if request.place {
                switch LookPlace.choose(request.named, titles: tabs.map { "\($0.title)\n\($0.whole)" }, contents: { $0 < 12 ? TerminalTabs.text(of: tabs[$0]) ?? "" : "" }) {
                case .one(let found): index = found
                case .several(let all): return Answer(titles: all.map { tabs[$0].title }, error: "several")
                case .none: answer.error = "not_shown"; return answer
                }
            } else {
                guard let found = DesktopOutline.pick(request.title, from: tabs.map(\.title)) ?? DesktopOutline.pick(request.title, from: tabs.map(\.whole)) else { return answer }
                index = found
            }
            let tab = tabs[index], limit = request.earlier ? 20_000 : 4_000
            guard let text = TerminalTabs.text(of: tab, earlier: request.earlier) else { return nil }
            let sample = DesktopOutline.terminalExcerpt(text, clipped: false, limit: limit, compact: true)
            let named = request.named.map { !LookPlace.holds(tab.title, $0) && LookPlace.holds(tab.whole, $0) } ?? false
            answer.data = ["window": ["title": named ? tab.whole : tab.title], "truncated": false,
                           "elements": [["id": "t1", "role": kAXTextAreaRole, "label": "", "value": sample.text ?? "", "terminalText": sample.status, "x": 0, "y": 0, "width": 1, "height": 1] as [String: Any]]]
            return answer
        }

        /// A window on the desktop in use, through Accessibility.
        static func window(_ request: LookRequest) -> Answer {
            guard let app = NSRunningApplication(processIdentifier: request.pid) else { return Answer() }
            let windows = DesktopOutline.windows(of: app)
            if windows.isEmpty, DesktopOutline.silent(request.pid) { return Answer(error: "slow") }
            let hidden = app.bundleIdentifier == TerminalTabs.bundleID ? windows.flatMap { LookPlace.hiddenTabs(in: $0.window) } : []
            // A tab that isn't shown is there as well, so the one that is shown can't be taken for it.
            let titles = windows.map(\.title) + hidden
            var answer = Answer(titles: Array(titles.filter { !$0.isEmpty }.prefix(20)))
            var read: [Int: DesktopOutline] = [:]
            let end = ContinuousClock.now + .seconds(6)
            func outline(_ index: Int) -> DesktopOutline {
                if let known = read[index] { return known }
                func look() -> DesktopOutline { DesktopOutline.read(app, limit: request.limit, visibleTerminal: request.visibleTerminal, behind: windows[index].window, whole: request.whole, named: request.named) }
                let fresh = request.whole ? LookPlace.settled(look, ready: { !$0.bare || $0.unread }) : look()
                read[index] = fresh
                return fresh
            }
            let index: Int?
            if request.place {
                // Only the first few windows are searched for words that no title has.
                switch LookPlace.choose(request.named, titles: titles, contents: { $0 < min(windows.count, 6) && ContinuousClock.now < end ? outline($0).words : "" }) {
                case .one(let found) where found >= windows.count: return Answer(titles: [titles[found]], error: "hidden_tab")
                case .one(let found): index = found
                case .several(let all): return Answer(titles: all.map { titles[$0] }, error: "several")
                case .none: index = nil
                }
            } else {
                index = DesktopOutline.pick(request.title, from: windows.map(\.title))
                if index == nil, let found = DesktopOutline.pick(request.title, from: hidden) { return Answer(titles: [hidden[found]], error: "hidden_tab") }
            }
            func asleep(_ index: Int) -> Answer {
                Answer(titles: [windows[index].title], error: LookPlace.asleep(windows[index].title, elsewhere: LookPlace.elsewhere(request.pid)))
            }
            guard let index else {
                let words = request.named ?? request.title
                func meant(_ title: String) -> Bool { words.map { LookPlace.holds(title, $0) } ?? true }
                if request.place, words != nil, let tab = read.values.lazy.flatMap(\.tabs).first(where: meant) { return Answer(titles: [tab], error: "hidden_tab") }
                let away = LookPlace.elsewhere(request.pid)
                if !away.isEmpty, windows.isEmpty || away.contains(where: meant) { return Answer(titles: Array(away.prefix(20)), error: "elsewhere") }
                if request.place, !windows.isEmpty {
                    // What wasn't read in time, or can't be read now, may be there all the same.
                    if words != nil, let bare = windows.indices.first(where: { read[$0]?.bare == true && read[$0]?.unread == false }) { return asleep(bare) }
                    let slow = read.values.contains(where: \.unread) || ContinuousClock.now >= end && read.count < min(windows.count, 6)
                    answer.error = words != nil && slow ? "slow" : "not_shown"
                    answer.titles += read.values.flatMap(\.rows).prefix(20)
                }
                return answer
            }
            let found = outline(index)
            if request.whole, found.bare, !found.unread { return asleep(index) }
            answer.data = found.json
            return answer
        }
    }

    private func scrollTask(_ message: [String: Any], stopped: () -> Bool) -> [String: Any] {
        guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(), let key = message["taskWindow"] as? String,
              let target = taskWindows.first(where: { $0.id == key }), let bar = target.bar,
              let pid = (message["pid"] as? NSNumber)?.int32Value, target.current(pid),
              let delta = message["deltaY"] as? Int, delta == 1 || delta == -1 else { return Self.failure("window_changed") }
        let fresh = DesktopOutline.read(NSWorkspace.shared.frontmostApplication, limit: 500, reviewWindow: true, watchWindow: true)
        guard !fresh.truncated, !fresh.protectedContent, fresh.checkedWindow == target.window,
              fresh.verticalScrollBars == [bar], target.current(pid), !stopped() else { return Self.failure("window_changed") }
        let action = delta > 0 ? kAXIncrementAction : kAXDecrementAction
        guard AXUIElementPerformAction(bar, action as CFString) == .success else { return Self.failure("unavailable") }
        return ["ok": true, "data": ["taskWindow": key, "scrolled": true]]
    }

    private func observe(_ message: [String: Any]) async -> [String: Any] {
        guard AXIsProcessTrusted() else { return Self.failure("no_accessibility") }
        let screenshot = message["screenshot"] as? Bool == true
        if screenshot, !CGPreflightScreenCaptureAccess() { return Self.failure("no_screen") }
        let limit = min(max((message["maxElements"] as? NSNumber)?.intValue ?? 200, 1), 500)
        observations += 1
        let checking = message["checkedPlan"] != nil
        let reviewWindow = checking && message["reviewWindow"] as? Bool == true
        let watching = message["watchWindow"] as? Bool == true && !screenshot && !reviewWindow
        let expected = message["watchIdentity"] as? String
        if let expected {
            guard watching, let target = taskWindows.first(where: { $0.identity == expected }),
                  target.current((message["pid"] as? NSNumber)?.int32Value) else { return Self.failure("window_changed") }
        }
        let watchTerminal = message["watchTerminal"] as? Bool == true && message["terminalProgress"] as? Bool == true && !screenshot
        let previous = outline.checkedWindow
        outline = DesktopOutline.read(NSWorkspace.shared.frontmostApplication, limit: limit, prefix: "o\(observations)e", checked: checking,
                                      visibleTerminal: message["visibleTerminal"] as? Bool == true, reviewWindow: reviewWindow || watchTerminal || watching,
                                      terminalProgress: message["terminalProgress"] as? Bool == true, watchWindow: watching)
        var data = outline.json
        if watching, let app = outline.app, let window = outline.checkedWindow, let title = outline.windowTitle,
           !outline.truncated, !outline.protectedContent, !title.isEmpty {
            let terminal = app.bundleIdentifier == "com.apple.Terminal"
            let field = terminal ? outline.currentTerminalFocus(app.processIdentifier, target: nil, starting: true) : nil
            let bar = outline.verticalScrollBars.count == 1 ? outline.verticalScrollBars.first : nil
            let prior = taskWindows.firstIndex { $0.window == window && $0.terminal == field && $0.title == title }
            let id = prior.map { taskWindows.remove(at: $0).id } ?? UUID().uuidString
            let identity = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
            let target = TaskWindow(window: window, terminal: field, bar: bar, title: title, id: id, identity: identity)
            if (!terminal || field != nil) && target.current(app.processIdentifier) && (expected == nil || identity == expected) {
                if taskWindows.count >= 100 { taskWindows.removeFirst() }
                taskWindows.append(target)
                data["taskWindow"] = id
                data["canScroll"] = bar != nil
            }
        }
        if expected != nil && data["taskWindow"] == nil { return Self.failure("window_changed") }
        if watchTerminal, !outline.truncated, !outline.protectedContent, let window = outline.checkedWindow,
           let field = outline.currentTerminalFocus(outline.app?.processIdentifier, target: nil, starting: true) {
            terminalTargets.removeAll { $0.expires <= Date() }
            let index = terminalTargets.firstIndex { $0.window == window && $0.field == field }
            let id = index.map { terminalTargets.remove(at: $0).id } ?? UUID().uuidString
            if terminalTargets.count >= 32 { terminalTargets.removeFirst() }
            terminalTargets.append((window, field, id, Date().addingTimeInterval(86_400)))
            data["terminalTarget"] = id
        }
        if reviewWindow {
            invalidatePlan()
            reviewed = ReviewedWindow(outline)
            data["windowToken"] = reviewed?.token
        } else if checking, let window = outline.checkedWindow, !outline.truncated, var entries = data["elements"] as? [[String: Any]] {
            if previous != window || windowID == nil {
                invalidatePlan()
                windowID = UUID().uuidString
            }
            var fresh: [AXUIElement: String] = [:]
            for (index, item) in outline.elements.enumerated() where !item.secure && [kAXTextFieldRole, kAXTextAreaRole, kAXRowRole].contains(item.role) {
                let id = controlIDs[item.element] ?? UUID().uuidString
                fresh[item.element] = id
                entries[index]["controlID"] = id
                if message["checkVisibility"] as? Bool == true {
                    entries[index]["visible"] = Self.element(at: CGPoint(x: item.frame.midX, y: item.frame.midY)) == item.element
                }
                entries[index]["focused"] = DesktopOutline.attribute(item.element, kAXFocusedAttribute) as? Bool
                entries[index]["selected"] = DesktopOutline.attribute(item.element, kAXSelectedAttribute) as? Bool
            }
            controlIDs = fresh
            data["elements"] = entries
            data["windowID"] = windowID
        } else { invalidatePlan() }
        let display = CGDisplayBounds(CGMainDisplayID())
        data["display"] = ["width": Int(display.width), "height": Int(display.height)]
        if screenshot, let image = await Self.screenshot(maxWidth: (message["maxWidth"] as? NSNumber)?.intValue ?? 1280,
                                                         maxHeight: (message["maxHeight"] as? NSNumber)?.intValue ?? 800) {
            data["screenshot"] = image.base64EncodedString()
        }
        return ["ok": true, "data": data]
    }

    private func openApp(_ name: String, resolve: Bool) async -> [String: Any] {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let workspace = NSWorkspace.shared
        guard !name.isEmpty, let url = workspace.urlForApplication(withBundleIdentifier: name)
                ?? workspace.runningApplications.first(where: { $0.localizedName?.caseInsensitiveCompare(name) == .orderedSame })?.bundleURL
                ?? Self.installedApp(named: name) else { return Self.failure("not_found") }
        if resolve { return ["ok": true, "data": ["app": Self.describe(bundleAt: url)]] }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        PersonInput.willOpen(Bundle(url: url)?.bundleIdentifier)
        do {
            let app = try await workspace.openApplication(at: url, configuration: configuration)
            try? await Task.sleep(for: .milliseconds(500))
            return ["ok": true, "data": ["app": DesktopOutline.describe(app)]]
        } catch {
            return Self.failure("failed", error.localizedDescription)
        }
    }

    private static func describe(bundleAt url: URL) -> [String: Any] {
        let bundle = Bundle(url: url), id = bundle?.bundleIdentifier ?? ""
        if !id.isEmpty, let running = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == id }) { return DesktopOutline.describe(running) }
        let shown = FileManager.default.displayName(atPath: url.path)
        return ["name": shown.hasSuffix(".app") ? String(shown.dropLast(4)) : shown, "bundleID": id, "pid": 0]
    }

    private static func installedApp(named name: String) -> URL? {
        let wanted = (name.lowercased().hasSuffix(".app") ? name : name + ".app").lowercased()
        let roots = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
        for root in roots {
            if let match = (try? FileManager.default.contentsOfDirectory(atPath: root))?.first(where: { $0.lowercased() == wanted }) {
                return URL(fileURLWithPath: root).appending(path: match)
            }
        }
        return nil
    }

    private func checkPlan(_ message: [String: Any], target: DesktopOutline.Element?, point: CGPoint?, pid: pid_t?) -> Bool {
        guard let target, let pid, let windowID, let step = message["stepID"] as? String, !step.isEmpty, step != usedStep,
              message["windowID"] as? String == windowID, message["activate"] == nil,
              let control = controlIDs[target.element], message["controlID"] as? String == control,
              let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == pid, pid != ProcessInfo.processInfo.processIdentifier,
              let window = outline.checkedWindow else { return false }
        let current = DesktopOutline.read(app, limit: 150, checked: true)
        guard !current.truncated, current.checkedWindow == window, current.windowTitle == outline.windowTitle,
              let item = current.elements.first(where: { $0.element == target.element }), !item.secure, item.enabled,
              item.role == target.role, item.label == target.label, item.frame == target.frame,
              current.elements.filter({ $0.role == item.role && $0.label == item.label }).count == 1 else { return false }
        let field = item.role == kAXTextFieldRole || item.role == kAXTextAreaRole
        switch message["action"] as? String {
        case "click":
            guard let point, Self.element(at: point) == item.element,
                  field && item.value == "" || (item.role == kAXRowRole && DesktopOutline.attribute(item.element, kAXSelectedAttribute) as? Bool == false) else { return false }
        case "type":
            guard field, item.value == "", point == nil, let text = message["text"] as? String, !text.isEmpty, text.utf16.count <= 256,
                  text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil,
                  DesktopOutline.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) == item.element else { return false }
        default: return false
        }
        usedStep = step
        return true
    }

    private func act(_ message: [String: Any], stopped: () -> Bool) async -> [String: Any] {
        guard AXIsProcessTrusted() else { return Self.failure("no_accessibility") }
        let visibleTerminal = message["visibleTerminal"] as? Bool == true
        let checking = message["checkedPlan"] != nil
        if checking && message["activate"] != nil { return Self.failure("front_changed") }
        let action = message["action"] as? String ?? ""
        let display = CGDisplayBounds(CGMainDisplayID())
        let checked = (message["pid"] as? NSNumber).map { pid_t($0.int32Value) }
        if let checked, let refused = await Self.inFront(checked, bringBack: message["activate"] as? Bool == true) { return refused }
        if stopped() { return Self.failure("stopped") }
        var point: CGPoint?
        var target: DesktopOutline.Element?
        if let id = message["element"] as? String {
            guard let element = outline.elements.first(where: { $0.id == id }), let frame = DesktopOutline.frame(of: element.element) else {
                return Self.failure("element_gone")
            }
            if action == "type", element.secure { return Self.failure("secure_field") }
            target = element
            // Decision 0071: a key, or text into the control that already has focus, needs no point (nothing is clicked); otherwise a point inside the
            // element that its own app shows, so another window over part of it doesn't refuse the step.
            let focused = DesktopOutline.attribute(element.element, kAXFocusedAttribute) as? Bool == true
            point = action == "press" || action == "type" && focused ? nil : Self.visiblePoint(in: frame, display: display, checked: checked)
        } else if let x = (message["x"] as? NSNumber)?.doubleValue, let y = (message["y"] as? NSNumber)?.doubleValue {
            point = CGPoint(x: x, y: y)
        }
        if let checked, let aim = action == "scroll" ? point ?? CGPoint(x: 0.5, y: 0.5) : point, let refused = Self.owner(at: aim, checked: checked) { return refused }
        let terminalTarget = message["terminalTarget"] as? String
        if message["terminalInput"] as? Bool == true || terminalTarget != nil {
            let starting = message["terminalStart"] as? Bool == true
            let line = message["terminalLine"] as? String
            guard point == nil, action == "press" || action == "type",
                  let field = outline.currentTerminalFocus(checked, target: target?.element, starting: starting, inserted: line),
                  !stopped() else { return Self.failure("front_changed") }
            if let terminalTarget {
                guard target == nil, !checking, message["activate"] == nil,
                      terminalTargets.contains(where: { $0.id == terminalTarget && $0.window == outline.checkedWindow && $0.field == field && $0.expires > Date() }),
                      starting ? action == "type" && line == nil : action == "press" && message["key"] as? String == "Enter" && line != nil
                else { return Self.failure("front_changed") }
            }
        }
        let events = checking && message["waitForChange"] as? Bool == true
        if events, let target, let checked {
            readiness = InputReadiness(pid: checked, item: target, typing: action == "type")
        }
        defer { readiness?.stop(); readiness = nil }
        if checking && (!checkPlan(message, target: target, point: point, pid: checked) || stopped()) { return Self.failure("element_gone") }
        // What typing or a key does to the focused control's value is reported with the result (decision 0071).
        var before: String?? = nil
        /// Decision 0303: a message goes only while its box holds what the Host has seen there. A program in Terminal that is writing may change its text just as it is read, so that is read once more.
        func stands(key: Bool) async -> Bool {
            guard let expected = message["expects"] as? [String: Any] else { return true }
            if SendCheck.stands(expected, key: key, pid: checked, boxes: boxes) { return true }
            guard expected["box"] != nil else { return false }
            try? await Task.sleep(for: .milliseconds(120))
            return !stopped() && SendCheck.stands(expected, key: key, pid: checked, boxes: boxes)
        }
        switch action {
        case "click", "double_click", "right_click":
            guard let point else { return Self.failure("failed", "Say where to click.") }
            guard await stands(key: false) else { return Self.failure("draft_changed") }
            click(at: point, button: action == "right_click" ? "right" : "left", times: action == "double_click" ? 2 : 1)
        case "type":
            guard let text = message["text"] as? String, !text.isEmpty else { return Self.failure("failed", "Say what to type.") }
            if let point, target.map({ DesktopOutline.attribute($0.element, kAXFocusedAttribute) as? Bool != true }) ?? true {
                click(at: point, button: "left", times: 1)
                try? await Task.sleep(for: .milliseconds(150))
            }
            if stopped() { return Self.failure("stopped") }
            if DesktopOutline.focusIsSecure() { return Self.failure("secure_field") }
            before = .some(DesktopOutline.focusedValue(visibleTerminal: visibleTerminal))
            // Words that are typed with their own Return are sent with what stands there.
            guard await stands(key: true) else { return Self.failure("draft_changed") }
            if checking {
                guard let target, !stopped(), windowID != nil,
                      DesktopOutline.element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) == target.element,
                      DesktopOutline.focusedValue() == "" else { return Self.failure("element_gone") }
            }
            input.handle(["type": "text", "text": text])
        case "press":
            guard let key = message["key"] as? String, !key.isEmpty else { return Self.failure("failed", "Say which key to press.") }
            if Self.typesText(key), DesktopOutline.focusIsSecure() { return Self.failure("secure_field") }
            before = .some(DesktopOutline.focusedValue(visibleTerminal: visibleTerminal))
            guard await stands(key: true) else { return Self.failure("draft_changed") }
            input.handle(["type": "key", "key": key])
        case "scroll":
            let at = point ?? CGPoint(x: 0.5, y: 0.5)
            input.handle(["type": "scroll", "x": at.x, "y": at.y, "deltaX": (message["deltaX"] as? NSNumber)?.doubleValue ?? 0,
                          "deltaY": (message["deltaY"] as? NSNumber)?.doubleValue ?? 0])
        case "drag":
            guard let from = point, let toX = (message["toX"] as? NSNumber)?.doubleValue, let toY = (message["toY"] as? NSNumber)?.doubleValue else {
                return Self.failure("failed", "Say where to drag from and to.")
            }
            let to = CGPoint(x: toX, y: toY), approvedTrash = message["trash"] as? Bool == true
            if !approvedTrash, Self.isTrash(at: to) { return Self.failure("trash") }
            if let checked, let refused = Self.owner(at: to, checked: checked, drop: true) { return refused }
            mouse("move", at: from, button: "none", clicks: 0)
            mouse("down", at: from, button: "left", clicks: 1)
            await glide(from: from, to: to)
            if let refused = stopped() ? Self.failure("stopped") : !approvedTrash && Self.isTrash(at: to) ? Self.failure("trash") : nil {
                await glide(from: to, to: from)
                mouse("up", at: from, button: "left", clicks: 1)
                return refused
            }
            mouse("up", at: to, button: "left", clicks: 1)
        default:
            return Self.failure("failed", "Unknown action.")
        }
        if events, let target {
            let arrived: Bool
            if action == "type" {
                arrived = DesktopOutline.focusedValue() == message["text"] as? String
            } else {
                let attribute = target.role == kAXRowRole ? kAXSelectedAttribute : kAXFocusedAttribute
                arrived = DesktopOutline.attribute(target.element, attribute) as? Bool == true
            }
            if !arrived && !stopped() { await readiness?.wait() }
        } else {
            try? await Task.sleep(for: .milliseconds(250))
        }
        let front = NSWorkspace.shared.frontmostApplication
        let window = front.flatMap { app -> String? in
            let root = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetMessagingTimeout(root, 1)
            return DesktopOutline.element(root, kAXFocusedWindowAttribute).flatMap { DesktopOutline.string($0, kAXTitleAttribute) }
        }
        var data: [String: Any] = ["app": front.map(DesktopOutline.describe) as Any? ?? NSNull(), "window": window.map { ["title": $0] } as Any? ?? NSNull()]
        if let terminalTarget { data["terminalTarget"] = terminalTarget }
        data["focused"] = DesktopOutline.focusedSummary(visibleTerminal: visibleTerminal) as Any? ?? NSNull()
        if checking, let windowID, let front, DesktopOutline.element(AXUIElementCreateApplication(front.processIdentifier), kAXFocusedWindowAttribute) == outline.checkedWindow {
            data["windowID"] = windowID
        }
        if case .some(let value) = before {
            let now = DesktopOutline.focusedValue(visibleTerminal: visibleTerminal)
            if value != nil || now != nil { data["changed"] = value != now }
        }
        return ["ok": true, "data": data]
    }

    /// Decision 0071: the first point inside an element (the centre, then around it) that its own app shows; the centre when none is, which the step's
    /// check then refuses, naming what covers it.
    private static func visiblePoint(in frame: CGRect, display: CGRect, checked: pid_t?) -> CGPoint {
        let spots: [(CGFloat, CGFloat)] = [(0.5, 0.5), (0.5, 0.3), (0.5, 0.7), (0.3, 0.5), (0.7, 0.5), (0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)]
        let points = spots.map { CGPoint(x: (frame.minX + frame.width * $0.0 - display.minX) / display.width, y: (frame.minY + frame.height * $0.1 - display.minY) / display.height) }
        guard let checked else { return points[0] }
        return points.first { owner(at: $0, checked: checked) == nil } ?? points[0]
    }

    /// Decision 0071: which of OpenOx's windows covers a point: its floating notice ("notice", above normal windows) or one of its windows ("window").
    private static func ownCovering(at point: CGPoint) -> String {
        let display = CGDisplayBounds(CGMainDisplayID())
        let at = CGPoint(x: display.minX + display.width * point.x, y: display.minY + display.height * point.y)
        let own = Int(ProcessInfo.processInfo.processIdentifier)
        for window in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [] where window[kCGWindowOwnerPID as String] as? Int == own {
            guard let bounds = window[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: bounds), rect.contains(at) else { continue }
            return (window[kCGWindowLayer as String] as? Int ?? 0) > 0 ? "notice" : "window"
        }
        return "window"
    }

    private func click(at point: CGPoint, button: String, times: Int) {
        mouse("move", at: point, button: "none", clicks: 0)
        for count in 1...times {
            mouse("down", at: point, button: button, clicks: count)
            mouse("up", at: point, button: button, clicks: count)
        }
    }

    private func mouse(_ kind: String, at point: CGPoint, button: String, clicks: Int) {
        input.handle(["type": "mouse", "kind": kind, "button": button, "clicks": clicks, "modifiers": 0, "x": point.x, "y": point.y])
    }

    private func glide(from: CGPoint, to: CGPoint) async {
        for step in 1...8 {
            let progress = Double(step) / 8
            mouse("move", at: CGPoint(x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress), button: "left", clicks: 0)
            try? await Task.sleep(for: .milliseconds(16))
        }
    }

    private static func inFront(_ pid: pid_t, bringBack: Bool) async -> [String: Any]? {
        let own = ProcessInfo.processInfo.processIdentifier
        if pid == own { return failure("own_app") }
        let workspace = NSWorkspace.shared
        if bringBack, workspace.frontmostApplication?.processIdentifier != pid, let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated {
            PersonInput.willOpen(app.bundleIdentifier)
            app.activate(from: .current, options: [])
            for attempt in 0..<30 where workspace.frontmostApplication?.processIdentifier != pid {
                if attempt == 6, let url = app.bundleURL {
                    let configuration = NSWorkspace.OpenConfiguration()
                    configuration.activates = true
                    _ = try? await workspace.openApplication(at: url, configuration: configuration)
                }
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        guard let front = workspace.frontmostApplication, front.processIdentifier == pid else {
            return failure("front_changed", workspace.frontmostApplication?.localizedName)
        }
        return nil
    }

    private static func owner(at point: CGPoint, checked: pid_t, drop: Bool = false) -> [String: Any]? {
        var pid: pid_t = 0
        guard let element = element(at: point), AXUIElementGetPid(element, &pid) == .success, pid != checked else { return nil }
        if pid == ProcessInfo.processInfo.processIdentifier { return failure("own_app", ownCovering(at: point)) }
        guard let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular else { return nil }
        return failure(drop ? "drop_other_app" : "other_app", app.localizedName)
    }

    private static func isTrash(at point: CGPoint) -> Bool {
        element(at: point).flatMap { DesktopOutline.string($0, kAXSubroleAttribute) } == "AXTrashDockItem"
    }

    private static func element(at point: CGPoint) -> AXUIElement? {
        let display = CGDisplayBounds(CGMainDisplayID())
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 1)
        var element: AXUIElement?
        let x = Float(display.minX + max(display.width - 1, 0) * min(max(point.x, 0), 1)), y = Float(display.minY + max(display.height - 1, 0) * min(max(point.y, 0), 1))
        return AXUIElementCopyElementAtPosition(system, x, y, &element) == .success ? element : nil
    }

    private static func typesText(_ key: String) -> Bool {
        let parts = key.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        guard let base = parts.last else { return false }
        return (base.count == 1 || base == "Space") && parts.dropLast().allSatisfy { $0 == "Shift" } || key == "ControlOrMeta+v" || key == "Meta+v"
    }

    private static func screenshot(maxWidth: Int, maxHeight: Int) async -> Data? {
        guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
              let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else { return nil }
        let configuration = SCStreamConfiguration()
        let scale = min(Double(min(max(maxWidth, 320), 1920)) / Double(display.width), Double(min(max(maxHeight, 240), 1200)) / Double(display.height), 2)
        configuration.width = max(1, Int((Double(display.width) * scale).rounded()))
        configuration.height = max(1, Int((Double(display.height) * scale).rounded()))
        configuration.showsCursor = true
        guard let image = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: []),
                                                                      configuration: configuration) else { return nil }
        return ScreenFrames.jpeg(image)
    }

    private static func failure(_ error: String, _ message: String? = nil) -> [String: Any] {
        var result: [String: Any] = ["ok": false, "error": error]
        if let message { result["message"] = message }
        return result
    }
}

/// Decision 0058: the Mac's login password, kept in the Keychain by this app, to get past the lock screen when the agent needs the Mac.
/// The Host never keeps it: it passes it here once to be checked and saved, and only asks for `unlock` and `lock` afterwards.
enum MacUnlock {
    private static let service = "com.openox.agent.mac-unlock"
    private static var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: NSUserName()]
    }

    static var saved: Bool { rehearsing || SecItemCopyMatching(item as CFDictionary, nil) == errSecSuccess }

    /// What OpenOx has unlocked, and whether someone used the Mac's own mouse or keys since.
    private(set) static var open = OpenMac()
    /// Decision 0306: whether what stands open was opened by OpenOx; nil where nothing was kept yet. This app may end before it has locked it, so it is kept, with the
    /// run of macOS it holds for: whoever is at the desktop after a restart has logged in themselves.
    static var leftOpen: Bool? { leftIn.map { $0 == boot } }
    private static var leftIn: String? {
        get {
            #if DEBUG
            if let rehearsal { return rehearsal.leftIn }
            #endif
            return UserDefaults.standard.string(forKey: "macLeftOpen")
        }
        set {
            #if DEBUG
            if let rehearsal { rehearsal.leftIn = newValue; return }
            #endif
            if newValue != leftIn { UserDefaults.standard.set(newValue, forKey: "macLeftOpen") }
        }
    }
    static let boot: String = {
        var size = 0
        sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0)
        var text = [CChar](repeating: 0, count: max(size, 1))
        sysctlbyname("kern.bootsessionuuid", &text, &size, nil, 0)
        return String(cString: text)
    }()
    /// This app has started again and finds the Mac as it had left it.
    static func foundOpen() { open.opened(Date(), guarded: true) }
    /// Typing the password at the lock screen: remote control's input is ignored meanwhile, so it never mixes with it.
    private(set) static var typing = false
    /// The bridge's listen-only tap saw real input (never OpenOx's own events). True: the Mac has to be locked for it (decision 0306).
    static func sawLocalInput() -> Bool { open.saw(Date()) }
    /// It is locked again, or the person's.
    static func leave() {
        open.closed()
        leftIn = ""
    }

    /// Checks the password against this Mac's own account (Open Directory, nothing signs in), then keeps it; a wrong one is never kept.
    static func save(_ password: String) -> [String: Any] {
        guard !password.isEmpty, verify(password) else { return ["ok": false, "error": "wrong_password"] }
        SecItemDelete(item as CFDictionary)
        var add = item
        add[kSecValueData as String] = Data(password.utf8)
        add[kSecAttrLabel as String] = "OpenOx: unlock this Mac"
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        return status == errSecSuccess ? ["ok": true] : ["ok": false, "error": "failed", "message": "The Keychain didn't keep the password (\(status))."]
    }

    static func forget() -> [String: Any] {
        let status = SecItemDelete(item as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound ? ["ok": true] : ["ok": false, "error": "failed", "message": "The Keychain didn't remove it (\(status))."]
    }

    private static func password() -> String? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func verify(_ password: String) -> Bool {
        guard let node = try? ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes)),
              let record = try? node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil) else { return false }
        return (try? record.verifyPassword(password)) != nil
    }

    /// Decision 0070: a device opened the screen of a locked Mac whose display sleeps; it's woken as a key press would, so its lock screen shows.
    static func wakeDisplay() {
        var activity: IOPMAssertionID = 0
        guard IOPMAssertionDeclareUserActivity("OpenOx is showing this Mac's lock screen" as CFString, kIOPMUserActiveLocal, &activity) == kIOReturnSuccess else { return }
        IOPMAssertionRelease(activity)
    }

    #if DEBUG
    /// Automation (LS-08): a pretend lock screen that opens after Return has been pressed `opensAfter` times, with the password taken as right;
    /// every step is recorded instead of acting on the Mac. It closes again when the Mac is to be locked (LK-21).
    nonisolated final class Rehearsal: @unchecked Sendable {
        let opensAfter: Int
        /// Instead, it opens at this step's nth time (a slow unlock: the first Return's, during the second try), whatever the Returns.
        let opensAt: (step: String, count: Int)?
        var returns = 0
        var opened = false
        var closed = false
        /// It doesn't lock when it is told to.
        var stuck = false
        var leftIn: String?
        var steps: [String] = []
        init(opensAfter: Int, opensAt: (step: String, count: Int)? = nil) { self.opensAfter = opensAfter; self.opensAt = opensAt }
        var locked: Bool { closed || (opensAt == nil ? returns < opensAfter : !opened) }
    }
    nonisolated(unsafe) static var rehearsal: Rehearsal?
    #endif
    static var rehearsing: Bool {
        #if DEBUG
        return rehearsal != nil
        #else
        return false
        #endif
    }
    private static func displayAsleep() -> Bool { !rehearsing && CGDisplayIsAsleep(CGMainDisplayID()) != 0 }
    private static func checks(_ password: String) -> Bool { rehearsing || verify(password) }
    /// One key, pressed and let go (recorded instead in a rehearsal).
    private static func tap(_ code: CGKeyCode, flags: CGEventFlags = [], step: String) {
        #if DEBUG
        if let rehearsal {
            rehearsal.steps.append(step)
            if code == CGKeyCode(kVK_Return) { rehearsal.returns += 1 }
            if let at = rehearsal.opensAt, at.step == step, rehearsal.steps.filter({ $0 == step }).count == at.count { rehearsal.opened = true }
            return
        }
        #endif
        press(code, flags: flags)
    }

    /// Wakes the display, gives the lock screen time to come up, types the password with the keys of the current layout and presses Return. The lock is
    /// checked again before every key and before Return: if the Mac unlocks some other way first (Touch ID, a Watch, the person), it stops at once, so no
    /// key of the password reaches an app. Decision 0059: `given` is a password typed on a paired device to unlock the Mac once. It's checked against the
    /// account first (a wrong one is never typed), it's never kept, and the unlock is the person's, so it isn't marked as OpenOx's own.
    /// Decision 0070, `careful` (the Host's app shell): it waits until the display is awake, clears the password field first, and if the Mac is still locked
    /// 4 s after Return it types once more (the password was checked, so only lost keys can cause that). An unlock seen before the second Return is the
    /// first try's, slow.
    /// Decision 0306, `guarded`: from then on it is locked for whoever touches it.
    static func unlock(with given: String? = nil, careful: Bool = false, guarded: Bool = false) async -> [String: Any] {
        let already: [String: Any] = ["ok": false, "error": "already_unlocked"]
        guard ComputerBridge.screenLocked() else { return already }
        guard rehearsing || AXIsProcessTrusted() else { return ["ok": false, "error": "no_accessibility"] }
        let password: String
        if let given {
            guard !given.isEmpty, checks(given) else { return ["ok": false, "error": "wrong_password"] }
            password = given
        } else {
            guard let saved = rehearsing ? "pw" : Self.password() else { return ["ok": false, "error": "no_password"] }
            password = saved
        }
        let asleep = displayAsleep()
        var activity: IOPMAssertionID = 0
        if !rehearsing { IOPMAssertionDeclareUserActivity("OpenOx is unlocking this Mac" as CFString, kIOPMUserActiveLocal, &activity) }
        defer { if activity != 0 { IOPMAssertionRelease(activity) } }
        // OpenOx is in the background while the Mac is locked: App Nap mustn't stretch the waits while it types.
        let busy = careful ? ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "OpenOx is unlocking this Mac") : nil
        defer { if let busy { ProcessInfo.processInfo.endActivity(busy) } }
        #if DEBUG
        rehearsal?.steps.append("wake")
        #endif
        if careful {
            // The display first, then time for the lock screen to come up: longer after a display that was asleep.
            for _ in 0..<30 where displayAsleep() { try? await Task.sleep(for: .milliseconds(100)) }
            try? await Task.sleep(for: .milliseconds(asleep ? 1_500 : 700))
        } else {
            try? await Task.sleep(for: .milliseconds(1_200))
        }
        guard ComputerBridge.screenLocked() else { return already }
        let keys = layoutKeys()
        let tries = careful ? 2 : 1
        defer { typing = false }
        for attempt in 1...tries {
            let opened = { attempt == 1 ? already : unlocked(given, tries: attempt - 1, careful: careful, guarded: guarded) }
            guard ComputerBridge.screenLocked() else { return opened() }
            typing = true
            // A Shift tap brings up the password field without typing anything into it.
            tap(CGKeyCode(kVK_Shift), step: "shift")
            try? await Task.sleep(for: .milliseconds(400))
            // Text typed at the lock screen before (from a device, or a try cut short) would join the password: the field is cleared first.
            if careful {
                for _ in 0..<(password.count + 8) {
                    guard ComputerBridge.screenLocked() else { return opened() }
                    tap(CGKeyCode(kVK_Delete), step: "delete")
                    try? await Task.sleep(for: .milliseconds(6))
                }
            }
            for character in password {
                guard ComputerBridge.screenLocked() else { return opened() }
                if let (code, shift) = keys[character] { tap(code, flags: shift ? .maskShift : [], step: "key") }
                else if rehearsing { tap(0, step: "key") } else { typeUnicode(String(character)) }
                try? await Task.sleep(for: .milliseconds(25))
            }
            guard ComputerBridge.screenLocked() else { return opened() }
            tap(CGKeyCode(kVK_Return), step: "return")
            typing = false
            for _ in 0..<(attempt < tries ? 20 : 40) {
                try? await Task.sleep(for: .milliseconds(200))
                if !ComputerBridge.screenLocked() { return unlocked(given, tries: attempt, careful: careful, guarded: guarded) }
            }
            // Still locked: a password that's no longer the account's is told apart from a miss this time (the lock screen was slow, say), which keeps it.
            guard checks(password) else { return ["ok": false, "error": "wrong_password"] }
        }
        return ["ok": false, "error": "not_unlocked"]
    }

    /// OpenOx's own unlock (the saved password) is marked, so it locks the Mac again once nothing needs it (0058); a device's is the person's.
    private static func unlocked(_ given: String?, tries: Int, careful: Bool, guarded: Bool) -> [String: Any] {
        if given == nil {
            open.opened(Date(), guarded: guarded)
            leftIn = guarded ? boot : ""
        }
        return careful ? ["ok": true, "tries": tries] : ["ok": true]
    }

    /// ⌃⌘Q, the system's Lock Screen shortcut, on the key that types Q with ⌘ held in the current layout (shortcuts use the layout's ⌘ table,
    /// which differs on "Dvorak – QWERTY ⌘"); done once the Mac reports it's locked. Refused if someone used the Mac's own mouse or keys since OpenOx unlocked it, where the Host leaves it to them.
    /// Someone's touch and the Host may ask for it at once: that is one attempt.
    static func lock() async -> [String: Any] {
        let work = locking ?? Task {
            defer { locking = nil }
            return await lockOnce()
        }
        locking = work
        return await work.value.map { ["ok": false, "error": $0] } ?? ["ok": true]
    }

    private static var locking: Task<String?, Never>?
    private static func lockOnce() async -> String? {
        if ComputerBridge.screenLocked() { leave(); return nil }
        guard open.mayLock else { return "in_use" }
        guard rehearsing || AXIsProcessTrusted() else { return "no_accessibility" }
        pressLock()
        for _ in 0..<15 {
            try? await Task.sleep(for: .milliseconds(200))
            if ComputerBridge.screenLocked() { leave(); return nil }
        }
        return "not_locked"
    }

    private static func pressLock() {
        #if DEBUG
        if let rehearsal {
            rehearsal.steps.append("lock")
            // As on a Mac, that takes a moment.
            if !rehearsal.stuck { DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) { rehearsal.closed = true } }
            return
        }
        #endif
        press(layoutKeys(command: true)["q"]?.0 ?? CGKeyCode(kVK_ANSI_Q), flags: [.maskCommand, .maskControl])
    }

    /// Decision 0306: OpenOx quits while it has the Mac open, and nothing else would lock it. Whether it has.
    static func lockBeforeQuitting() -> Bool {
        guard open.guarded, !ComputerBridge.screenLocked(), rehearsing || AXIsProcessTrusted() else { return false }
        pressLock()
        for _ in 0..<30 where !ComputerBridge.screenLocked() { usleep(100_000) }
        guard ComputerBridge.screenLocked() else { return false }
        leave()
        return true
    }

    /// Marked like the agent's own input, so the bridge's watch for the person's input ignores these keys.
    private static func press(_ code: CGKeyCode, flags: CGEventFlags) {
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
            event.flags = flags
            event.setIntegerValueField(.eventSourceUserData, value: DesktopInput.marker)
            PersonInput.willPost()
            event.post(tap: .cghidEventTap)
        }
    }

    private static func typeUnicode(_ text: String) {
        let units = Array(text.utf16)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { continue }
            units.withUnsafeBufferPointer { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
            event.flags = []
            event.setIntegerValueField(.eventSourceUserData, value: DesktopInput.marker)
            PersonInput.willPost()
            event.post(tap: .cghidEventTap)
        }
    }

    /// Which key (and whether Shift) types each character in the current keyboard layout, so the lock screen gets real key presses;
    /// `command`: with ⌘ held, as shortcuts are matched.
    static func layoutKeys(command: Bool = false) -> [Character: (CGKeyCode, Bool)] {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let pointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return [:] }
        let data = Unmanaged<CFData>.fromOpaque(pointer).takeUnretainedValue() as Data
        var keys: [Character: (CGKeyCode, Bool)] = [:]
        data.withUnsafeBytes { raw in
            guard let layout = raw.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return }
            for code in 0..<128 {
                for shift in [false, true] {
                    var dead: UInt32 = 0, length = 0
                    var characters = [UniChar](repeating: 0, count: 4)
                    let modifiers: UInt32 = (shift ? UInt32(shiftKey >> 8) & 0xFF : 0) | (command ? UInt32(cmdKey >> 8) & 0xFF : 0)
                    let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), modifiers, UInt32(LMGetKbdType()),
                                                OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, characters.count, &length, &characters)
                    guard status == noErr, length == 1, let scalar = Unicode.Scalar(characters[0]) else { continue }
                    let character = Character(scalar)
                    if keys[character] == nil { keys[character] = (CGKeyCode(code), shift) }
                }
            }
        }
        return keys
    }
}
