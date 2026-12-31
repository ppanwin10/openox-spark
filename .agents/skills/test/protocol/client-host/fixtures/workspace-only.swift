import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decision 0313 (NWO-03, NWO-04): the Mac app's one window on a real Host. It signs in by itself, and what it doesn't draw itself is the Host's page inside it.
@main
struct Only {
    struct Input: Decodable {
        let origin: URL
        let cookie: String?
        let trip: String
        let side: Int
        let fresh, outside: Bool
        let shots: String?
    }
    struct Failure: Error { let line: Int }

    static func main() async {
        Quiet.begin()
        do {
            if CommandLine.arguments.contains("-WindowDefaults") {
                let work = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
                guard let home = UserDefaults.standard.string(forKey: "LocalHostHome"),
                      URL(fileURLWithPath: home).resolvingSymlinksInPath().path == work.resolvingSymlinksInPath().path,
                      !FileManager.default.fileExists(atPath: work.appending(path: "launch.json").path) else { throw Failure(line: #line) }
                let enabled = LocalHost().environment().filter { $0.key.hasPrefix("OPENOX_") && $0.value == "1" }.keys.sorted()
                print(String(decoding: try JSONEncoder().encode(enabled), as: UTF8.self))
                return
            }
            let input = try JSONDecoder().decode(Input.self, from: Data((readLine() ?? "").utf8))
            print(String(decoding: try JSONEncoder().encode(try await run(input)), as: UTF8.self))
        } catch {
            FileHandle.standardError.write(Data("Only: \(error)\n".utf8))
            exit(1)
        }
    }

    static func run(_ input: Input) async throws -> [String] {
        let work = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        guard HostAddress.isLoopback(input.origin), HostStore.directory.standardizedFileURL == work.standardizedFileURL else { throw Failure(line: #line) }
        NSApplication.shared.setActivationPolicy(.prohibited)
        UserDefaults.standard.removeObject(forKey: WorkspaceWelcome.seen)
        let app = AppModel.shared
        let host = app.localHost.record(in: app.store)
        app.store.select(host.id)
        guard host.origin == input.origin, host.kind == .thisMac, host.nativeMainConnection == nil else { throw Failure(line: #line) }
        let data = WebsiteData.store(for: host.id)
        if let pair = input.cookie?.split(separator: "=", maxSplits: 1) {
            guard let cookie = HTTPCookie(properties: [.originURL: host.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])]) else { throw Failure(line: #line) }
            await data.httpCookieStore.setCookie(cookie)
        }
        // Out, so that the page is drawn, but off every screen, not visible, and letting the person's own clicks through.
        let size = NSSize(width: 1200, height: 800)
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.appearance = NSAppearance(named: .aqua)
        let content = NSHostingView(rootView: MacRootView().environment(app).tint(Theme.accent).environment(\.scenePhase, .active))
        window.contentView = content
        window.setContentSize(size)
        window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        window.orderBack(nil)
        defer { window.contentView = nil }
        var said: [String] = [], pages = 0
        func until(_ limit: Double = 12, line: Int = #line, _ condition: () async throws -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(limit)
            repeat {
                content.layoutSubtreeIfNeeded()
                // The old window's page never comes.
                if app.webView != nil { pages += 1 }
                if try await condition() { return }
                try await Task.sleep(for: .milliseconds(20))
            } while ContinuousClock.now < deadline
            throw Failure(line: line)
        }
        func capture(_ name: String, page shown: Bool = true) async throws {
            guard let shots = input.shots else { return }
            try await Task.sleep(for: .milliseconds(250))
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            if shown, let web = app.mainWorkspace?.inside.view, web.window != nil, app.mainWorkspace?.insidePath != nil {
                let page = try await web.takeSnapshot(configuration: nil), box = web.convert(web.bounds, to: content)
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
                page.draw(in: NSRect(x: box.minX, y: content.isFlipped ? content.bounds.height - box.maxY : box.minY, width: box.width, height: box.height))
                NSGraphicsContext.restoreGraphicsState()
            }
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png"))
        }

        // The views' own names, which SwiftUI keeps only for an app that is asked for them.
        NSApplication.shared.accessibilitySetValue(true, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface"))
        func view(_ id: String, in root: NSView? = nil) -> NSObject? {
            func said(_ node: NSObject, _ name: String) -> Any? { node.responds(to: NSSelectorFromString(name)) ? node.value(forKey: name) : nil }
            content.layoutSubtreeIfNeeded()
            var nodes: [Any] = [root ?? content]
            while !nodes.isEmpty {
                guard let node = nodes.removeFirst() as? NSObject else { continue }
                if said(node, "accessibilityIdentifier") as? String == id { return node }
                nodes.append(contentsOf: said(node, "accessibilityChildren") as? [Any] ?? [])
            }
            return nil
        }
        func named(_ id: String) -> Bool { view(id) != nil }
        func press(_ id: String, line: Int = #line) throws {
            let selector = NSSelectorFromString("accessibilityPerformPress")
            guard let node = view(id), node.responds(to: selector) else { throw Failure(line: line) }
            _ = node.perform(selector)
        }
        if input.cookie == nil && !input.outside {
            // The Host opens its sign-in link in this app, as macOS would hand it over.
            Task.detached {
                guard let line = readLine(), let link = URL(string: "openox-agent://open/" + line) else { return }
                await MainActor.run { app.handleIncoming(link) }
            }
        }
        app.preparePreview()
        guard app.usesNativeMain, app.previewHost == nil, app.preview == nil else { throw Failure(line: #line) }
        // What the window needs of its own Host is on without anyone writing it down; what was written down stays.
        let options = app.localHost.environment()
        try await until { window.titlebarSeparatorStyle == .none }
        guard options["OPENOX_ACCESS_PANELS"] == "1", options["OPENOX_NATIVE_SIDE_CHATS"] == "1", options["OPENOX_STORE_SETTINGS"] == "0", options["OPENOX_RECALL"] == nil else { throw Failure(line: #line) }
        if !input.outside { try await until(25) { app.mainWorkspace?.index != nil && app.mainWorkspace?.loading == false } }
        if input.outside {
            // A Host this app didn't start gives it no link; its console's Open workspace does. What was asked for before that is there afterwards.
            try await Task.sleep(for: .milliseconds(1_200))
            guard app.mainWorkspace?.index == nil, await !app.localHost.signedIn(host), let library = URL(string: "#/library/spaces", relativeTo: host.home)?.absoluteURL else { throw Failure(line: #line) }
            app.open(library, in: host)
            func enter() async throws {
                guard let line = await Task.detached(operation: { readLine() }).value, let link = URL(string: "openox-agent://open/" + line) else { throw Failure(line: #line) }
                app.handleIncoming(link)
            }
            func signs() async -> [String] { await WebsiteData.cookies(for: host).map(\.value) }
            print("ready"); fflush(stdout)
            try await enter()
            try await until(20) { app.mainWorkspace?.index != nil && app.mainWorkspace?.page == .library }
            let first = await signs()
            // Once more, signed in already: the link isn't used, and the window stays where it is.
            print("ready"); fflush(stdout)
            try await enter()
            try await Task.sleep(for: .milliseconds(900))
            try await until { app.mainWorkspace?.index != nil && app.mainWorkspace?.loading == false }
            return ["outside pages=\(pages) paired=\(await app.localHost.signedIn(host)) held=\(app.navigation == nil)", "again same=\(await signs() == first && first.count == 1) page=\(app.mainWorkspace?.page?.path ?? "main")"]
        }
        guard let session = app.mainWorkspace else { throw Failure(line: #line) }
        let paired = await app.localHost.signedIn(host)
        said.append("open pages=\(pages) paired=\(paired)")
        // The welcome is for someone with no chats yet, and comes once.
        guard let index = session.index else { throw Failure(line: #line) }
        let due = WorkspaceWelcome.due(index)
        if input.fresh {
            let view = NSHostingView(rootView: WorkspaceWelcome(computer: "This Mac", accent: .auto) {}.fixedSize())
            view.setFrameSize(view.fittingSize)
            if let shots = input.shots, let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
                view.cacheDisplay(in: view.bounds, to: image)
                try image.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: shots).appending(path: "native-welcome.png"))
            }
            UserDefaults.standard.set(true, forKey: WorkspaceWelcome.seen)
            said.append("welcome \(due) again=\(WorkspaceWelcome.due(index))")
            return said
        } else {
            UserDefaults.standard.set(true, forKey: WorkspaceWelcome.seen)
        }
        said.append("welcome \(due) again=\(WorkspaceWelcome.due(index))")

        func script(_ code: String) async throws -> Any? {
            guard let view = session.inside.view else { throw Failure(line: #line) }
            return try await view.evaluateJavaScript(code)
        }
        func pressInside(_ id: String, line: Int = #line) async throws {
            try await until(line: line) {
                try await script("(() => { const button = document.querySelector('[data-testid=\"\(id)\"]'); if (!button || button.disabled) return false; button.click(); return true })()") as? Bool == true
            }
        }
        let space = "spaces/\(input.trip)", framed = "document.querySelectorAll('[data-testid=\"space-canvas\"] iframe').length"
        func showsSpace() async throws -> Bool {
            guard session.inside.ready else { return false }
            let frames = try? await script(framed) as? Int
            return frames == 1
        }
        session.navigate(space)
        guard session.insidePath == space else { throw Failure(line: #line) }
        // Pressed once more while it comes: it goes on.
        let first = session.inside.view
        session.navigate(space)
        try await until { try await showsSpace() }
        let here = try await script("location.hash") as? String, greeted = try await script("document.querySelectorAll('dialog[open]').length") as? Int
        said.append("space pages=\(pages) native=\(app.usesNativeMain) here=\(here == "#/" + space) greeted=\(greeted ?? -1) once=\(session.inside.view === first)")
        try await capture("native-inside-space")

        // A reply that comes meanwhile waits unread; the chat under the page isn't on screen.
        guard let client = session.client, let main = session.index?.main else { throw Failure(line: #line) }
        print("ask"); fflush(stdout)
        try await until { let chat = try await client.chat(main); return !chat.busy && chat.summary.unread }
        for _ in 0..<60 { content.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(20)) }
        let waits = try await client.chat(main).summary.unread
        session.select(.main)
        try await until { try await !client.chat(main).summary.unread && session.chat?.busy == false }
        said.append("reply waits=\(waits)")
        func inlineFiles() async throws {
            try await until { named("workspace.document-page") && !named("workspace.document-page-loading") }
            try await until {
                guard let button = view("workspace.media-toggle") else { return false }
                return button.value(forKey: "accessibilityLabel") as? String == "Play" && button.value(forKey: "accessibilityEnabled") as? Bool == true
            }
            guard named("workspace.document-page"), !named("workspace.document-page-loading"),
                  session.viewed.isEmpty, session.insidePath == nil else { throw Failure(line: #line) }
        }
        try await inlineFiles()
        try await capture("native-inline-files")
        session.navigate(space)
        try await until { try await showsSpace() }

        // Its own navigation leads back to the window.
        try await pressInside("desktop-feed")
        try await until { session.page == .feed && session.insidePath == nil }
        said.append("feed")
        // The same page again, at once, without loading anew.
        let asked = ContinuousClock.now
        session.navigate(space)
        try await until { try await showsSpace() && session.insidePath == space }
        said.append("again same=\(session.inside.view === first) quick=\(ContinuousClock.now - asked < .seconds(1))")
        // Search opens over it; closed without a choice, the Space is still there.
        try await pressInside("muse-search-open")
        try await until { named("workspace.query") }
        try press("workspace.close-list")
        try await until { !named("workspace.query") }
        said.append("search page=\(session.insidePath == space && session.inside.ready)")
        _ = try await script("location.hash = '#/c/\(input.side)'")
        try await until { session.insidePath == nil && session.page == nil && session.chat?.summary.id == input.side }
        said.append("chat")
        session.navigate(space)
        try await until { try await showsSpace() }
        // A press on the window's own navigation closes it too.
        session.select(.main)
        guard session.insidePath == nil else { throw Failure(line: #line) }
        said.append("main")
        // What the app is asked to open from outside: a notification, a menu, a link.
        guard let link = URL(string: "#/library/spaces", relativeTo: host.home)?.absoluteURL else { throw Failure(line: #line) }
        app.open(link, in: host)
        try await until { session.page == .library }
        said.append("link pages=\(pages) native=\(app.usesNativeMain) held=\(app.navigation == nil)")
        // Taken out of the navigation by the page's own menu: the window does it and has the way back. The page stays if it is another's.
        func remove(_ tab: String, _ key: String) async throws {
            _ = try await script("document.querySelector('[data-testid=\"\(tab)\"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 39, clientY: 300 }))")
            try await until { try await script("!!document.querySelector('[data-testid=\"app-remove\"]')") as? Bool == true }
            _ = try await script("document.querySelector('[data-testid=\"app-remove\"]').click()")
            try await until { session.gone?.key == key && !session.saving }
        }
        func back() async throws {
            guard let gone = session.gone else { throw Failure(line: #line) }
            session.bringBack(gone)
            try await until { session.gone == nil && !session.saving && !session.loading && session.index?.order.all.contains(gone.key) == true }
        }
        session.navigate(space)
        try await until { try await showsSpace() }
        try await remove("desktop-ideas", "ideas")
        said.append("removed page=\(session.insidePath ?? "-") note=\(named("workspace.gone-undo"))".replacingOccurrences(of: input.trip, with: "trip"))
        try await capture("native-inside-removed", page: false)
        try await back()
        try await remove("desktop-space-\(input.trip)", "space:\(input.trip)")
        said.append("removed page=\(session.insidePath ?? "-")")
        try await back()

        // Pair a Phone… in the app's menu: the Computer page with the code over it, in this window. The options it needs were never written down.
        guard case .computerPage = try await app.hostConsoleTarget("pair") else { throw Failure(line: #line) }
        try await until { session.page == .computer && Quiet.sheet(on: window) != nil }
        said.append("pair page=\(session.insidePath ?? "none") code=\(view("workspace.pairing-code", in: Quiet.sheet(on: window)?.contentView) != nil) waits=\(session.wantsPairing)")

        // The page's process ends. The Space says so, and comes again when asked; one that is only kept just goes.
        func end() throws {
            guard let view = session.inside.view, view.responds(to: NSSelectorFromString("_webProcessIdentifier")), let id = (view.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value, id > 1, id != getpid() else { throw Failure(line: #line) }
            kill(id, SIGKILL)
        }
        session.navigate(space)
        try await until { try await showsSpace() }
        let lost = session.inside.view
        try end()
        try await until { session.inside.problem != nil && session.inside.view == nil }
        try await Task.sleep(for: .milliseconds(700))
        said.append("ended path=\(session.insidePath == space) waits=\(session.inside.view == nil) again=\(named("workspace.inside-retry"))")
        try await capture("native-inside-ended")
        session.inside.renew()
        try await until { try await showsSpace() }
        said.append("renewed new=\(session.inside.view !== lost)")
        session.select(.main)
        try end()
        try await until { session.inside.view == nil }
        said.append("kept gone=\(session.inside.problem == nil && session.insidePath == nil)")

        // One that never says it is ready is shown all the same.
        session.inside.patience = .milliseconds(1_500)
        session.navigate(space)
        session.inside.view?.configuration.userContentController.addUserScript(WKUserScript(source: "window.webkit.messageHandlers.\(WorkspaceCoordinator.bridgeName).postMessage = () => {}", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let began = ContinuousClock.now
        try await until { session.inside.ready }
        said.append("silent waited=\(ContinuousClock.now - began > .seconds(1.2))")
        session.inside.drop()

        // What is written there and not sent keeps the page, also while the window is closed; without it the page goes after a while.
        session.inside.kept = .milliseconds(300)
        let begun = "discuss?from=%23%2Fspaces%2F\(input.trip)", box = "document.querySelector('[data-testid=\"composer-input\"]')"
        session.openFull(begun)
        try await until { let there = session.inside.ready ? try await script("!!\(box)") as? Bool : false; return there == true }
        func write(_ text: String) async throws { _ = try await script("(() => { \(box).value = '\(text)'; \(box).dispatchEvent(new Event('input', { bubbles: true })); })()") }
        try await write("I want to make a space about our garden")
        let written = session.inside.view
        session.select(.main)
        try await Task.sleep(for: .milliseconds(1_000))
        let stays = session.inside.view === written
        window.contentView = NSView()
        try await until { session.index == nil }
        try await Task.sleep(for: .milliseconds(1_000))
        said.append("unsent stays=\(stays) closed=\(session.inside.view === written)")
        window.contentView = content
        try await until(20) { session.index != nil && !session.loading }
        session.openFull(begun)
        try await until { session.inside.ready }
        said.append("unsent text=\(try await script("\(box).value") as? String ?? "-")")
        try await write("")
        session.select(.main)
        try await until { session.inside.view == nil }
        said.append("empty gone")

        for (address, page) in [("desktop", "computer"), ("library", "library/spaces"), ("library/images", "library/images"),
                                ("activity", "activity"), ("todos", "todos"), ("feed/past%20post", "feed"), ("ideas/old", "ideas"), ("goals", "goals")] {
            session.visit(address)
            guard session.page?.path == page, session.insidePath == nil else { throw Failure(line: #line) }
            if page == "computer" {
                try await until { named("workspace.computer-pair") && !named("workspace.computer-advanced") }
                try await capture("native-computer-classic")
            }
            if page == "feed" || page == "ideas" {
                try await until { named("workspace.discovery-source-unavailable") }
                try press("workspace.discovery-source-back")
                try await until { !named("workspace.discovery-source-unavailable") && session.page == session.shown && session.pageItem == nil }
            }
        }
        session.visit("inbox/1")
        try await until { session.selection == .main && session.page == nil && session.chat != nil }
        try await inlineFiles()
        session.visit("file/artifacts/trip.html")
        try await until { session.viewed.last?.path == "artifacts/trip.html" && session.insidePath == nil }
        session.closeFile()
        guard try await client.fileRemoval()?.callerId == "local-host" else { throw Failure(line: #line) }
        session.visit("settings/permissions")
        try await until { named("workspace.settings-panel") && session.settings.address == "settings/permissions" }
        try press("workspace.settings-close")
        try await until { !session.settingsPresented }
        said.append("routes native=\(app.usesNativeMain && session.inside.view == nil) pages=\(pages)")

        session.visit("feed")
        session.visit("create-space?from=%23%2Flibrary%2Fdocuments")
        try await until { session.workbench == .documents && session.text.hasPrefix("I want to make a space about") }
        session.text = "Make a space for the guide"
        try await capture("native-new-space")
        session.closeWorkbench()
        guard session.page == .documents else { throw Failure(line: #line) }
        session.startSpace()
        said.append("new space returned=\(session.text == "Make a space for the guide" && session.insidePath == nil)")
        session.text = ""
        session.closeWorkbench()

        session.visit("c/\(input.side)")
        try await until { session.chat?.summary.id == input.side && session.canChooseModel }
        session.text = "Not sent"
        guard session.canSend, let original = session.route else { throw Failure(line: #line) }
        print("change"); fflush(stdout)
        try await until { named("workspace.model-trouble") && named("workspace.model-recovery-choose") && !session.loading }
        let held = !session.canSend && session.text == "Not sent" && session.modelTrouble?.text.contains("Unavailable · deepseek") == true
        try await capture("native-model-missing")
        try press("workspace.model-recovery")
        try await until { session.settingsPresented && session.settings.address.hasPrefix("settings/models") && named("workspace.settings-close") }
        try press("workspace.settings-close")
        try await until { !session.settingsPresented && session.canChooseModel }
        guard let next = try await client.models().choices.first(where: { !$0.unavailable && $0.connectionId != original.connectionId }) else { throw Failure(line: #line) }
        try await session.chooseModel(next.model(level: nil), replacing: original, in: session.selection, id: input.side)
        try await until { session.canSend && !named("workspace.model-trouble") }
        said.append("model held=\(held) recovered=\(session.text == "Not sent" && session.route?.connectionId == next.connectionId)")
        session.text = ""

        session.visit("settings/general")
        try await until { named("workspace.settings-logout") && !session.holdsSignOut }
        try press("workspace.settings-logout")
        try await until { named("workspace.dialog-confirm") }
        try press("workspace.dialog-confirm")
        try await until { session.expired && named("workspace.retry") }
        let out = await !app.localHost.signedIn(host) && session.inside.view == nil && session.problem?.contains("full workspace") == false
        try await capture("native-signed-out")
        print("again"); fflush(stdout)
        Task.detached {
            guard let line = readLine(), let link = URL(string: "openox-agent://open/" + line) else { return }
            await MainActor.run { app.handleIncoming(link) }
        }
        try press("workspace.retry")
        try await until(20) { app.mainWorkspace !== session && app.mainWorkspace?.index != nil }
        said.append("signed out=\(out) back=\(await app.localHost.signedIn(host)) pages=\(pages)")
        return said
    }
}
