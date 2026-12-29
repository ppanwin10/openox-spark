import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decisions 0298 and 0299 (TRC-11, HLT-15): on a real Host, the native card of a command that waits (the sentence, what follows from it, the command folded), and the Host's line about its computer with its one button.
@main
struct CommandCard {
    struct Input: Decodable {
        let origin: URL
        let cookie, latestRelease, command: String
        let first, chat: Int
        let shots: String?
    }

    struct Failure: Error { let line: Int }

    static func check(_ result: Bool, line: Int = #line) throws {
        if !result { throw Failure(line: line) }
    }

    static func main() async {
        do {
            try await run(JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile()))
            print("done")
        } catch {
            FileHandle.standardError.write(Data("Command card: \(error)\n".utf8))
            exit(1)
        }
    }

    static func run(_ input: Input) async throws {
        let work = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        try check(HostAddress.isLoopback(input.origin) && HostStore.directory.standardizedFileURL == work.standardizedFileURL)
        NSApplication.shared.setActivationPolicy(.prohibited)
        HostStore().upsert(origin: input.origin, name: "This Mac", kind: .thisMac)
        let app = AppModel.shared
        guard let host = app.store.selected, host.origin == input.origin else { throw Failure(line: #line) }
        let data = WebsiteData.store(for: host.id), pair = input.cookie.split(separator: "=", maxSplits: 1)
        guard let cookie = HTTPCookie(properties: [.originURL: host.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])]) else { throw Failure(line: #line) }
        await data.httpCookieStore.setCookie(cookie)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 820), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        // A view takes a click only in a window that is out: this one is off every screen, not visible, and lets the person's own clicks through.
        let aside = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 360, height: 620), styleMask: [.borderless], backing: .buffered, defer: false)
        aside.isReleasedWhenClosed = false
        aside.alphaValue = 0
        aside.ignoresMouseEvents = true
        aside.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        aside.orderBack(nil)
        func mount(_ view: some View, in window: NSWindow, size: NSSize, dark: Bool = false) -> NSView {
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.setContentSize(size)
            let content = NSHostingView(rootView: view.environment(app).environment(\.scenePhase, .active).tint(Theme.accent))
            window.contentView = content
            return content
        }
        func until(line: Int = #line, _ condition: () async throws -> Bool) async throws {
            for _ in 0..<1_000 {
                window.contentView?.layoutSubtreeIfNeeded()
                if try await condition() { return }
                try await Task.sleep(for: .milliseconds(30))
            }
            throw Failure(line: line)
        }
        func capture(_ content: NSView, _ name: String) async throws {
            for _ in 0..<12 { content.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(60)) }
            guard let shots = input.shots else { return }
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png"))
        }
        func click(_ x: CGFloat, fromTop y: CGFloat) async throws {
            for (kind, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (.leftMouseUp, 0)] {
                guard let content = aside.contentView, let event = NSEvent.mouseEvent(with: kind, location: NSPoint(x: x, y: content.bounds.height - y), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: aside.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: pressure) else { throw Failure(line: #line) }
                aside.sendEvent(event)
                try await Task.sleep(for: .milliseconds(60))
            }
        }
        _ = mount(RootView(), in: window, size: NSSize(width: 1200, height: 820))
        try await until { app.webView?.url?.host == input.origin.host && app.webView?.isLoading == false }
        guard let page = app.webView, let link = URL(string: "#/c/\(input.first)", relativeTo: host.home)?.absoluteURL else { throw Failure(line: #line) }
        _ = try await page.callAsyncJavaScript("""
            localStorage.setItem('ox.onboarded', '1'); localStorage.setItem('ox.whatsNew', release); localStorage.setItem('ox.fullCopy', 'no')
            """, arguments: ["release": input.latestRelease], in: nil, contentWorld: .page)
        // The welcome may stand on the page already, and then it rightly doesn't let go. Now that it has been seen, the page starts again.
        _ = try? await page.evaluateJavaScript("window.before = true; location.hash = '#\(link.fragment ?? "")'; location.reload(); null")
        try await until { (try? await page.evaluateJavaScript("!window.before && !!window.openoxReleaseWorkspace && !!document.querySelector('.message-part')")) as? Bool == true }
        try await until { await app.chooseNativeMain(true); return app.usesNativeMain }
        try await until { app.webView == nil && app.mainWorkspace?.index != nil && app.mainWorkspace?.loading == false }
        guard let session = app.mainWorkspace else { throw Failure(line: #line) }
        // The page lets the Mac's own views take over only while nothing waits for an answer, so the request that asks comes after that.
        try Data().write(to: work.appending(path: "ready"))
        session.select(.side(input.chat))
        try await until { session.chat?.pendingPrompt != nil }
        guard let chat = session.chat, let prompt = chat.pendingPrompt, let block = chat.decision else { throw Failure(line: #line) }

        guard let english = block.commandWords(WorkspaceStrings(language: .en)), let chinese = block.commandWords(WorkspaceStrings(language: .chinese)) else { throw Failure(line: #line) }
        try check(english.does == "Delete Game-abc in ~/work/logs." && english.then == "It doesn't go to the Trash, so it can't be brought back." && english.notes == ["Approving it covers more of the same in this request."])
        try check(chinese.does == "删除 ~/work/logs 里的 Game-abc。" && chinese.then == "不经过废纸篓，删了就找不回来。" && chinese.notes == ["批准后，这次请求里同样的操作不再问。"])
        try check(english.command == input.command && english.before.isEmpty)

        for (name, ui, dark) in [("en-light", WorkspaceStrings(language: .en), false), ("zh-dark", WorkspaceStrings(language: .chinese), true)] {
            var height: CGFloat = 0
            let card = mount(WorkspaceDecisionCard(session: session, chat: chat, prompt: prompt, block: block).padding(16)
                .background(GeometryReader { place in Color.clear.onAppear { height = place.size.height }.onChange(of: place.size.height) { _, now in height = now } })
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Color.workspaceBackground)
                .workspaceLanguage(ui), in: aside, size: NSSize(width: 360, height: 420), dark: dark)
            try await until { card.layoutSubtreeIfNeeded(); return height > 150 }
            try await capture(card, "native-card-\(name)")
            let closed = height
            // The fold stands between what follows from it and the note above the buttons.
            for y in stride(from: CGFloat(90), to: closed - 70, by: 8) where height == closed {
                try await click(50, fromTop: y)
                card.layoutSubtreeIfNeeded()
                try await Task.sleep(for: .milliseconds(80))
            }
            try await until { card.layoutSubtreeIfNeeded(); return height > closed + 20 }
            try await capture(card, "native-card-\(name)-open")
        }
        try check(session.chat?.pendingPrompt?.id == prompt.id)
        await session.respond(to: chat, option: "Approve", review: nil)
        try await until { session.chat?.pendingPrompt == nil && session.chat?.busy == false }

        // The Host has something to say about its computer, in Main chat.
        try Data().write(to: work.appending(path: "answered"))
        session.select(.main)
        try await until { session.chat?.blocks.last?.note?.kind == "health" }
        for (name, ui, dark) in [("en-light", WorkspaceStrings(language: .en), false), ("zh-dark", WorkspaceStrings(language: .chinese), true)] {
            guard let note = session.chat?.blocks.last?.note else { throw Failure(line: #line) }
            try check(note.updateText(ui) == (dark ? "这台 Mac 只剩 8% 的空间了。" : "Only 8% of this Mac's space is free."))
            try check(note.press(ui) == (dark ? "清掉 OpenOx 的旧测试数据，可空出 90 MB" : "Clear OpenOx's old test data (90 MB)"))
            let line = mount(WorkspaceUpdate(note: note, session: session).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 360, height: 150), dark: dark)
            try await capture(line, "native-health-\(name)")
        }
        try await click(120, fromTop: 16 + 12 + 24 + 22)
        try await until { session.chat?.blocks.last?.note?.busy == true }
        guard let under = session.chat?.blocks.last?.note else { throw Failure(line: #line) }
        try check(under.press(WorkspaceStrings(language: .chinese)) == "正在清理…" && under.press(WorkspaceStrings(language: .en)) == "Clearing…")
        try await capture(mount(WorkspaceUpdate(note: under, session: session).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Color.workspaceBackground).workspaceLanguage(WorkspaceStrings(language: .chinese)), in: aside, size: NSSize(width: 360, height: 150), dark: true), "native-health-clearing")
        try Data().write(to: work.appending(path: "clearing"))
        try await until { session.chat?.blocks.last?.note?.reason == "cleared" }
        guard let note = session.chat?.blocks.last?.note else { throw Failure(line: #line) }
        try check(note.press(.system) == nil && note.updateText(WorkspaceStrings(language: .chinese))?.hasPrefix("已清掉 OpenOx 的旧文件，空出 90 MB") == true)
        try check(session.chat?.blocks.contains { $0.note?.button != nil } == false)
        try await capture(mount(WorkspaceUpdate(note: note, session: session).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(Color.workspaceBackground).workspaceLanguage(WorkspaceStrings(language: .chinese)), in: aside, size: NSSize(width: 360, height: 110), dark: true), "native-health-cleared")
        window.contentView = nil
        aside.contentView = nil
        aside.orderOut(nil)
    }
}
