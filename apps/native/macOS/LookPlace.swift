import AppKit
import ApplicationServices

/// Decision 0300: which of an app's windows and tabs a look is for. It is found by its words alone, so no other one is ever read in its place.
nonisolated enum LookPlace {
    enum Choice: Equatable {
        case one(Int), several([Int]), none
    }

    private static func plain(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    static func holds(_ text: String, _ words: String) -> Bool {
        let words = plain(words)
        return !words.isEmpty && plain(text).localizedCaseInsensitiveContains(words)
    }

    /// The one whose title has the words; when none has, the one that shows them. Without words, the only one there is.
    static func choose(_ words: String?, titles: [String], contents: (Int) -> String) -> Choice {
        var fits = Array(titles.indices)
        if let words {
            fits = titles.indices.filter { holds(titles[$0], words) }
            if fits.isEmpty { fits = titles.indices.filter { holds(contents($0), words) } }
        }
        return fits.isEmpty ? .none : fits.count == 1 ? .one(fits[0]) : .several(fits)
    }

    /// The first and the newest of many, since what a window says last is usually what counts, and between them what names the place.
    static func keep<T>(_ items: [T], limit: Int, names: (T) -> Bool = { _ in false }) -> (items: [T], cut: Bool) {
        guard items.count > limit, limit > 2 else { return (items, false) }
        let first = limit / 3, last = limit - first
        return (Array(items.prefix(first)) + items.dropFirst(first).dropLast(last).filter(names).prefix(10) + items.suffix(last), true)
    }

    /// Reads a tree from its start for as long as `first` allows, then for as long as `last` does from its end back to where that got: what a chat or a log says last stands last.
    /// `cut`: something between the two wasn't read. Some apps report an element among its own descendants, so each one is read once.
    static func sweep<Node: Hashable, Item>(_ root: Node, first: () -> Bool, last: () -> Bool, read: (Node) -> (item: Item?, children: [Node])) -> (items: [Item], cut: Bool) {
        var known: [Node: [Node]] = [:], start: [Item] = [], full = false
        func down(_ node: Node, _ depth: Int) {
            guard !full, depth < 40, known[node] == nil else { return }
            guard first() else { full = true; return }
            let found = read(node)
            known[node] = found.children
            if let item = found.item { start.append(item) }
            for child in found.children { down(child, depth + 1) }
        }
        down(root, 0)
        guard full else { return (start, false) }
        var end: [Item] = [], tried = Set<Node>(), over = false, met = false
        func up(_ node: Node, _ depth: Int) {
            guard !over, depth < 40, tried.insert(node).inserted else { return }
            let children: [Node], item: Item?, before = known[node]
            if let before { (children, item) = (before, nil) } else {
                guard last() else { over = true; return }
                (item, children) = read(node)
            }
            for child in children.reversed() { up(child, depth + 1) }
            guard !over else { return }
            if before != nil { (over, met) = (true, true) } else if let item { end.append(item) }
        }
        up(root, 0)
        return (start + end.reversed(), !met)
    }

    /// Apps with windows of their own that really run: macOS quits one without windows by itself, and lists it all the same.
    static func openApps() -> [NSRunningApplication] {
        NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && kill($0.processIdentifier, 0) == 0 }
    }

    /// What to say of a window that is there but has nothing to read in it: many apps put what they show to sleep once it hasn't been in sight for some minutes.
    static func asleep(_ title: String, elsewhere: [String]) -> String { elsewhere.contains(title) ? "elsewhere" : "covered" }

    /// Reads again, twice at most, while there is hardly anything to read yet.
    static func settled<T>(_ look: () -> T, ready: (T) -> Bool, pause: () -> Void = { Thread.sleep(forTimeInterval: 0.8) }) -> T {
        var found = look()
        for _ in 0..<2 where !ready(found) { pause(); found = look() }
        return found
    }

    /// Titles of the app's windows that aren't on the desktop in use. macOS tells them only with Screen Recording.
    static func elsewhere(_ pid: pid_t) -> [String] {
        let windows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.compactMap { window in
            guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid, (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  (window[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue != true, let bounds = window[kCGWindowBounds as String] as? [String: Any],
                  let width = (bounds["Width"] as? NSNumber)?.doubleValue, let height = (bounds["Height"] as? NSNumber)?.doubleValue, width > 120, height > 80,
                  let title = window[kCGWindowName as String] as? String, !title.isEmpty else { return nil }
            return title
        }
    }

    /// The titles in a window's tab bar of the tabs that aren't shown. Accessibility can't read those.
    static func hiddenTabs(in window: AXUIElement) -> [String] {
        func bar(_ node: AXUIElement, _ depth: Int) -> AXUIElement? {
            if DesktopOutline.string(node, kAXRoleAttribute) == kAXTabGroupRole { return node }
            guard depth < 3 else { return nil }
            for child in DesktopOutline.attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [] { if let found = bar(child, depth + 1) { return found } }
            return nil
        }
        guard let bar = bar(window, 0) else { return [] }
        return (DesktopOutline.attribute(bar, kAXChildrenAttribute) as? [AXUIElement] ?? [])
            .filter { DesktopOutline.string($0, kAXRoleAttribute) == kAXRadioButtonRole && (DesktopOutline.attribute($0, kAXValueAttribute) as? NSNumber)?.intValue != 1 }
            .compactMap { DesktopOutline.string($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
    }
}

/// Decision 0300: Terminal reads its tabs out to other apps: each one, shown or not, also while this Mac is locked. It is only asked for text and titles. Nothing is shown, switched, typed or changed.
/// macOS asks the person once whether OpenOx may do this, and only after they press for it.
nonisolated enum TerminalTabs {
    enum Access: String {
        case allowed, ask, denied, closed
    }

    struct Tab {
        let window: Int32, index: Int32
        let title: String, whole: String, tty: String
    }

    static let bundleID = "com.apple.Terminal"

    static func access(_ status: OSStatus) -> Access {
        switch status {
        case noErr: .allowed
        case OSStatus(errAEEventNotPermitted): .denied
        case OSStatus(procNotFound): .closed
        default: .ask
        }
    }

    /// May take as long as the person does to answer, so it is never called on the main thread.
    static func access(ask: Bool = false) -> Access {
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).isEmpty, let target = NSAppleEventDescriptor(bundleIdentifier: bundleID).aeDesc else { return .closed }
        return access(AEDeterminePermissionToAutomateTarget(target, typeWildCard, typeWildCard, ask))
    }

    private static func code(_ text: StaticString) -> FourCharCode {
        text.withUTF8Buffer { $0.reduce(0) { $0 << 8 + FourCharCode($1) } }
    }

    private static func specifier(_ kind: FourCharCode, _ form: FourCharCode, _ data: NSAppleEventDescriptor, in container: NSAppleEventDescriptor) -> NSAppleEventDescriptor? {
        let record = NSAppleEventDescriptor.record()
        record.setDescriptor(NSAppleEventDescriptor(typeCode: kind), forKeyword: AEKeyword(keyAEDesiredClass))
        record.setDescriptor(NSAppleEventDescriptor(enumCode: form), forKeyword: AEKeyword(keyAEKeyForm))
        record.setDescriptor(data, forKeyword: AEKeyword(keyAEKeyData))
        record.setDescriptor(container, forKeyword: AEKeyword(keyAEContainer))
        return record.coerce(toDescriptorType: DescType(typeObjectSpecifier))
    }

    private static func get(_ property: StaticString, of object: NSAppleEventDescriptor?) -> NSAppleEventDescriptor? {
        guard let object, let wanted = specifier(code("prop"), code("prop"), NSAppleEventDescriptor(typeCode: code(property)), in: object) else { return nil }
        return get(wanted)
    }

    /// One question to Terminal. A window it can't describe, such as its settings, answers with an error and is left out.
    private static func get(_ object: NSAppleEventDescriptor) -> NSAppleEventDescriptor? {
        let event = NSAppleEventDescriptor(eventClass: AEEventClass(kAECoreSuite), eventID: AEEventID(kAEGetData), targetDescriptor: NSAppleEventDescriptor(bundleIdentifier: bundleID),
                                           returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        event.setParam(object, forKeyword: AEKeyword(keyDirectObject))
        guard let reply = try? event.sendEvent(options: [.waitForReply, .neverInteract, .dontRecord], timeout: 2),
              (reply.paramDescriptor(forKeyword: AEKeyword(keyErrorNumber))?.int32Value ?? 0) == 0 else { return nil }
        return reply.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))
    }

    private static func every(_ kind: FourCharCode, in container: NSAppleEventDescriptor) -> Int {
        var all = code("all ")
        guard let ordinal = NSAppleEventDescriptor(descriptorType: DescType(typeAbsoluteOrdinal), bytes: &all, length: MemoryLayout<FourCharCode>.size),
              let wanted = specifier(kind, code("indx"), ordinal, in: container), let found = get(wanted) else { return 0 }
        return found.descriptorType == typeAEList ? found.numberOfItems : 1
    }

    /// A window by its number, which stays the same however the windows are ordered on the screen.
    private static func tab(_ index: Int32, ofWindow id: Int32) -> NSAppleEventDescriptor? {
        guard let window = specifier(code("cwin"), code("ID  "), NSAppleEventDescriptor(int32: id), in: .null()) else { return nil }
        return specifier(code("ttab"), code("indx"), NSAppleEventDescriptor(int32: index), in: window)
    }

    /// `alone`: the window has no other tab, so its own name, with the folder and the program, is this tab's as well.
    private static func describe(_ index: Int32, ofWindow id: Int32, alone: Bool) -> Tab? {
        guard let tab = tab(index, ofWindow: id), let tty = get("ttty", of: tab)?.stringValue else { return nil }
        let window = alone ? specifier(code("cwin"), code("ID  "), NSAppleEventDescriptor(int32: id), in: .null()) : nil
        let own = get("titl", of: tab)?.stringValue ?? "", whole = get("pnam", of: window)?.stringValue ?? own
        return Tab(window: id, index: index, title: own.isEmpty ? whole : own, whole: whole, tty: tty)
    }

    /// Nothing where Terminal takes too long to answer.
    static func all(limit: Int = 40) -> [Tab]? {
        let windows = every(code("cwin"), in: .null()), end = ContinuousClock.now + .seconds(5)
        guard windows > 0 else { return nil }
        let found = (1...min(windows, limit)).compactMap { position -> [Tab]? in
            guard ContinuousClock.now < end, let window = specifier(code("cwin"), code("indx"), NSAppleEventDescriptor(int32: Int32(position)), in: .null()), let id = get("ID  ", of: window)?.int32Value else { return nil }
            let tabs = every(code("ttab"), in: window)
            return tabs > 0 ? (1...min(tabs, limit)).compactMap { describe(Int32($0), ofWindow: id, alone: tabs == 1) } : nil
        }.flatMap(\.self)
        return ContinuousClock.now < end ? found : nil
    }

    /// What the tab shows, or with `earlier` everything Terminal still keeps of it. Nothing where it is no longer the same tab.
    static func text(of tab: Tab, earlier: Bool = false) -> String? {
        guard let text = get(earlier ? "hist" : "pcnt", of: self.tab(tab.index, ofWindow: tab.window))?.stringValue,
              get("ttty", of: self.tab(tab.index, ofWindow: tab.window))?.stringValue == tab.tty else { return nil }
        return text
    }
}

extension TerminalTabs {
    /// The person pressed for it: macOS asks them once whether OpenOx may control Terminal, which is how it calls reading its tabs. Once they have said no, only System Settings can change it.
    @MainActor static func request() async -> Access {
        var now = await Task.detached { access() }.value
        if now == .closed, let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) {
            let quietly = NSWorkspace.OpenConfiguration()
            quietly.activates = false
            _ = try? await NSWorkspace.shared.openApplication(at: terminal, configuration: quietly)
            now = .ask
        }
        if now == .denied, let settings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation") { NSWorkspace.shared.open(settings) }
        return now == .ask ? await Task.detached(priority: .userInitiated) { access(ask: true) }.value : now
    }
}
