import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decision 0314 (TAB-07): on a real Host, the Mac's own window: a page or Space held in the left navigation shows the trash can below; dropped there its tab is gone, with a way back.
@main
struct Tabs {
    struct Input: Decodable {
        let origin: URL
        let cookie, trip: String
        let removable: Bool
        let shots: String?
    }
    struct Facts: Encodable {
        struct Order: Encodable { let tabs, others, removed: [String] }
        var held: [String: String] = [:]
        var orders: [String: Order] = [:]
        var pages: [String: String] = [:]
        var notes: [String: String] = [:]
        var trash: [String] = []
        var left = false
    }
    struct Failure: Error { let line: Int }

    static func main() async {
        Quiet.begin()
        do {
            let facts = try await run(JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile()))
            print(String(decoding: try JSONEncoder().encode(facts), as: UTF8.self))
        } catch {
            FileHandle.standardError.write(Data("Tabs: \(error)\n".utf8))
            exit(1)
        }
    }

    static func run(_ input: Input) async throws -> Facts {
        let work = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        guard HostAddress.isLoopback(input.origin), HostStore.directory.standardizedFileURL == work.standardizedFileURL else { throw Failure(line: #line) }
        NSApplication.shared.setActivationPolicy(.prohibited)
        HostStore().upsert(origin: input.origin, name: "This Mac", kind: .thisMac)
        let app = AppModel.shared
        guard let host = app.store.selected, host.origin == input.origin else { throw Failure(line: #line) }
        let pair = input.cookie.split(separator: "=", maxSplits: 1)
        guard let cookie = HTTPCookie(properties: [.originURL: host.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])]) else { throw Failure(line: #line) }
        await WebsiteData.store(for: host.id).httpCookieStore.setCookie(cookie)
        app.preparePreview()
        guard let session = app.preview else { throw Failure(line: #line) }
        await session.connect()
        guard session.index != nil, let client = session.client else { throw Failure(line: #line) }

        // A view takes the pointer only in a window that is out: this one is off every screen, not visible, and lets the person's own clicks through.
        let size = NSSize(width: 1100, height: 800)
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.appearance = NSAppearance(named: .aqua)
        let content = NSHostingView(rootView: NativeWorkspaceView().environment(app).environment(\.scenePhase, .active).tint(Theme.accent))
        window.contentView = content
        window.setContentSize(size)
        window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        window.orderBack(nil)

        func until(line: Int = #line, _ condition: () async throws -> Bool) async throws {
            for _ in 0..<300 {
                content.layoutSubtreeIfNeeded()
                if try await condition() { return }
                try await Task.sleep(for: .milliseconds(30))
            }
            throw Failure(line: line)
        }
        func picture(_ name: String? = nil) throws -> NSBitmapImageRep {
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            if let name, let shots = input.shots, let png = image.representation(using: .png, properties: [:]) { try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png")) }
            return image
        }
        /// The trash can below: not there, waiting with its red icon, or red all around since something is over it.
        func trash() throws -> String {
            let image = try picture(), scale = CGFloat(image.pixelsWide) / size.width
            func red(_ from: Double, _ to: Double) throws -> Double {
                var count = 0.0, all = 0.0
                for x in stride(from: -24.0, to: 24, by: 0.5) {
                    for y in stride(from: -24.0, to: 24, by: 0.5) where (from...to).contains((x * x + y * y).squareRoot()) {
                        guard let color = image.colorAt(x: Int((39 + x) * scale), y: Int((size.height - 34 + y) * scale))?.usingColorSpace(.sRGB) else { throw Failure(line: #line) }
                        all += 1
                        if color.redComponent > 0.6, color.greenComponent < 0.45, color.blueComponent < 0.45 { count += 1 }
                    }
                }
                return count / all
            }
            return try red(18, 21) > 0.9 ? "over" : try red(0, 12) > 0.06 ? "there" : "-"
        }
        // The views' own names and places, which SwiftUI keeps only for an app that is asked for them.
        NSApplication.shared.accessibilitySetValue(true, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface"))
        func place(_ id: String) -> CGPoint? {
            func said(_ node: NSObject, _ name: String) -> Any? { node.responds(to: NSSelectorFromString(name)) ? node.value(forKey: name) : nil }
            var nodes: [Any] = [content]
            while !nodes.isEmpty {
                guard let node = nodes.removeFirst() as? NSObject else { continue }
                if said(node, "accessibilityIdentifier") as? String == id, let frame = said(node, "accessibilityFrame") as? NSRect {
                    let box = window.convertFromScreen(frame)
                    return CGPoint(x: box.midX, y: size.height - box.midY)
                }
                nodes.append(contentsOf: said(node, "accessibilityChildren") as? [Any] ?? [])
            }
            return nil
        }
        func pointer(_ kind: NSEvent.EventType, _ at: CGPoint) throws {
            guard let event = NSEvent.mouseEvent(with: kind, location: NSPoint(x: at.x, y: size.height - at.y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: kind == .leftMouseUp ? 0 : 1) else { throw Failure(line: #line) }
            window.sendEvent(event)
        }
        func drag(_ from: CGPoint, _ to: CGPoint) async throws {
            for step in 1...12 {
                try pointer(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * CGFloat(step) / 12, y: from.y + (to.y - from.y) * CGFloat(step) / 12))
                try await Task.sleep(for: .milliseconds(16))
            }
        }
        func icon(_ key: String, line: Int = #line) async throws -> CGPoint {
            var found: CGPoint?
            try await until(line: line) { found = place("workspace.page.\(key)"); return found != nil && !session.saving && !session.loading }
            return found!
        }
        func order() async throws -> Facts.Order {
            // What the Host has, as another device reads it.
            let order = try await client.index().order
            return .init(tabs: order.tabs, others: order.others, removed: order.removed ?? [])
        }
        let can = CGPoint(x: 39, y: size.height - 34)
        var facts = Facts()
        try await until { place("workspace.page.feed") != nil }
        facts.orders["before"] = try await order()

        // Held still: the can comes for what can go, and for nothing else. Let go, nothing has happened, and the page didn't open.
        for key in ["feed", "ideas", "goals", "computer", "connectors", "library", input.trip] {
            let at = try await icon(key)
            try pointer(.leftMouseDown, at)
            try await Task.sleep(for: .milliseconds(750))
            facts.held[key == input.trip ? "space" : key] = try trash()
            if key == "goals" { _ = try picture("native-trash-held") }
            try pointer(.leftMouseUp, at)
            try await Task.sleep(for: .milliseconds(300))
        }
        facts.trash.append(try trash())
        facts.pages["held"] = session.page?.path ?? "main"
        facts.orders["held"] = try await order()
        if !input.removable {
            session.navigate("settings/general")
            try await until { place("workspace.setting-language") != nil }
            guard place("workspace.tab-shown-feed") == nil else { throw Failure(line: #line) }
            return facts
        }

        // A short press opens the page, as ever.
        let goals = try await icon("goals")
        try pointer(.leftMouseDown, goals)
        try await Task.sleep(for: .milliseconds(60))
        try pointer(.leftMouseUp, goals)
        try await until { session.page == .goals }

        // Drawn away and let go elsewhere, it goes back.
        try pointer(.leftMouseDown, goals)
        try await drag(goals, CGPoint(x: 320, y: goals.y + 40))
        try await Task.sleep(for: .milliseconds(250))
        facts.trash.append(try trash())
        _ = try picture("native-trash-drawn")
        try pointer(.leftMouseUp, CGPoint(x: 320, y: goals.y + 40))
        try await Task.sleep(for: .milliseconds(300))
        facts.orders["elsewhere"] = try await order()

        // Escape on the way: nothing has happened either.
        try pointer(.leftMouseDown, goals)
        try await drag(goals, can)
        try await Task.sleep(for: .milliseconds(200))
        guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
            characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53) else { throw Failure(line: #line) }
        NSApplication.shared.sendEvent(escape)
        try await Task.sleep(for: .milliseconds(300))
        facts.trash.append(try trash())
        try pointer(.leftMouseUp, can)
        try await Task.sleep(for: .milliseconds(300))
        facts.orders["escaped"] = try await order()

        // Dropped on it while it is open: its tab is gone and Main chat is there.
        try pointer(.leftMouseDown, goals)
        try await drag(goals, can)
        try await Task.sleep(for: .milliseconds(250))
        facts.trash.append(try trash())
        _ = try picture("native-trash-over")
        try pointer(.leftMouseUp, can)
        try await until { session.gone != nil && !session.saving }
        try await Task.sleep(for: .milliseconds(350))
        facts.pages["gone"] = session.page?.path ?? "main"
        facts.orders["gone"] = try await order()
        facts.notes["page"] = session.gone?.words(session.ui)
        _ = try picture("native-trash-gone")
        guard let note = place("workspace.gone-undo"), let recovery = place("workspace.model-recovery"),
              note.y + 32 < recovery.y else { throw Failure(line: #line) }
        facts.left = place("workspace.page.goals") == nil

        // Another device moves Feed meanwhile. One press brings Goals back beside its neighbour; Feed stays where it is now.
        let meanwhile = try await client.index().order
        try await client.save(meanwhile.moving("feed", toTabs: true, at: 1), replacing: meanwhile)
        try await until { session.index?.order.tabs.first == "ideas" && !session.loading }
        guard let undo = place("workspace.gone-undo") else { throw Failure(line: #line) }
        try pointer(.leftMouseDown, undo)
        try await Task.sleep(for: .milliseconds(60))
        try pointer(.leftMouseUp, undo)
        try await until { session.gone == nil && !session.saving && place("workspace.page.goals") != nil }
        facts.orders["back"] = try await order()
        try await client.save(.init(tabs: facts.orders["before"]!.tabs, others: facts.orders["before"]!.others, removed: []), replacing: try await client.index().order)
        try await until { session.index?.order.tabs.first == "feed" && !session.loading }

        // A Space, held a while before it is drawn: its tab goes, the Space stays in the Library.
        let trip = try await icon(input.trip)
        try pointer(.leftMouseDown, trip)
        try await Task.sleep(for: .milliseconds(600))
        try await drag(trip, can)
        try pointer(.leftMouseUp, can)
        try await until { session.gone != nil && !session.saving }
        facts.orders["space"] = try await order()
        facts.notes["space"] = session.gone?.words(session.ui)
        // Back between the two it stood between, though they were changed over meanwhile.
        let without = try await client.index().order
        try await client.save(without.moving("library", toTabs: false, at: 0), replacing: without)
        try await until { session.index?.order.others.first == "library" && !session.loading }
        try await until { place("workspace.gone-undo") != nil }
        guard let again = place("workspace.gone-undo") else { throw Failure(line: #line) }
        try pointer(.leftMouseDown, again)
        try await Task.sleep(for: .milliseconds(60))
        try pointer(.leftMouseUp, again)
        try await until { session.gone == nil && !session.saving && !session.loading && place("workspace.page.\(input.trip)") != nil }
        facts.orders["spaceBack"] = try await order()

        // A refresh that brings back the same list must not cancel a drag already in progress.
        let feed = try await icon("feed"), ideas = try await icon("ideas")
        try pointer(.leftMouseDown, feed)
        let halfway = CGPoint(x: feed.x, y: (feed.y + ideas.y) / 2)
        try await drag(feed, halfway)
        try await until { try trash() == "there" }
        await session.connect()
        try await drag(halfway, CGPoint(x: feed.x, y: ideas.y + 4))
        try pointer(.leftMouseUp, CGPoint(x: feed.x, y: ideas.y + 4))
        try await until { !session.saving && !session.loading && session.index?.order.tabs.first == "ideas" }
        facts.orders["moved"] = try await order()

        session.navigate("settings/general")
        try await until { place("workspace.setting-language") != nil && !session.loading }
        for key in ["feed", "ideas", "goals"] {
            try await until { place("workspace.tab-shown-\(key)") != nil }
        }
        for key in ["computer", "connectors", "library", input.trip] {
            guard place("workspace.tab-shown-\(key)") == nil else { throw Failure(line: #line) }
        }
        for name in ["hidden", "restored"] {
            var previous: CGPoint?
            try await until {
                let point = place("workspace.tab-shown-ideas")
                defer { previous = point }
                return point != nil && point == previous && !session.loading && !session.saving
            }
            _ = try picture(name == "hidden" ? "native-trash-settings-on" : "native-trash-settings")
            guard let toggle = place("workspace.tab-shown-ideas") else { throw Failure(line: #line) }
            try pointer(.leftMouseDown, toggle)
            try await Task.sleep(for: .milliseconds(60))
            try pointer(.leftMouseUp, toggle)
            try await until { !session.saving && !session.loading && session.index?.order.all.contains("ideas") == (name == "restored") }
            facts.orders[name] = try await order()
        }
        return facts
    }
}
