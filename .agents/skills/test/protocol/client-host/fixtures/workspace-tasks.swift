import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decisions 0295 and 0296 (BGT-12): the Mac's own views of the person's tasks and of what the agent follows up on, on a real Host.
@main
struct TaskViews {
    struct Input: Decodable {
        let origin: URL
        let cookie, latestRelease, daily, wait, paused, followUp, review: String
        let chat: Int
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
            FileHandle.standardError.write(Data("Task views: \(error)\n".utf8))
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
        try check(!data.isPersistent && pair.count == 2)
        guard let cookie = HTTPCookie(properties: [.originURL: host.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])]) else { throw Failure(line: #line) }
        await data.httpCookieStore.setCookie(cookie)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 820), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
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
            guard let shots = input.shots else { return }
            for _ in 0..<12 { content.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(60)) }
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png"))
        }
        // A view takes a click only in a window that is out: this one is off every screen, not visible, and lets the person's own clicks through.
        let aside = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 760), styleMask: [.borderless], backing: .buffered, defer: false)
        aside.isReleasedWhenClosed = false
        aside.alphaValue = 0
        aside.ignoresMouseEvents = true
        aside.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
        aside.orderBack(nil)
        func click(_ x: CGFloat, fromTop y: CGFloat) async throws {
            for (kind, pressure) in [(NSEvent.EventType.leftMouseDown, Float(1)), (.leftMouseUp, 0)] {
                guard let content = aside.contentView, let event = NSEvent.mouseEvent(with: kind, location: NSPoint(x: x, y: content.bounds.height - y), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: aside.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: pressure) else { throw Failure(line: #line) }
                aside.sendEvent(event)
                try await Task.sleep(for: .milliseconds(60))
            }
        }
        // The app's own window stays as it is: taking its content away would end the workspace the others read from.
        let root = mount(RootView(), in: window, size: NSSize(width: 1200, height: 820))
        // The workspace opens on the web first, as it does for everyone; the Mac's own is chosen from there.
        try await until { app.webView?.url?.host == input.origin.host && app.webView?.isLoading == false }
        guard let page = app.webView, let link = URL(string: "#/c/\(input.chat)", relativeTo: host.home)?.absoluteURL else { throw Failure(line: #line) }
        _ = try await page.callAsyncJavaScript("""
            localStorage.setItem('ox.onboarded', '1'); localStorage.setItem('ox.whatsNew', release); localStorage.setItem('ox.fullCopy', 'no')
            """, arguments: ["release": input.latestRelease], in: nil, contentWorld: .page)
        page.load(URLRequest(url: link))
        try await until { try await page.evaluateJavaScript("!!window.openoxReleaseWorkspace && !!document.querySelector('.message-part')") as? Bool == true }
        // The page may still be busy for a moment after it shows the chat, and then doesn't let go yet.
        try await until { await app.chooseNativeMain(true); return app.usesNativeMain }
        try await until { app.webView == nil && app.mainWorkspace?.index != nil && app.mainWorkspace?.loading == false }
        guard let session = app.mainWorkspace, let client = session.client, let index = session.index else { throw Failure(line: #line) }
        session.select(.side(input.chat))
        try await until { session.chat?.blocks.isEmpty == false }
        try await Task.sleep(for: .milliseconds(700))
        try await capture(root, "native-chat")

        var work66 = try await client.agentWork(includeReminders: true)
        func task(_ id: String) -> WorkspaceClient.ScheduledTask? { work66.tasks.first { $0.id == id } }
        try check(task(input.daily)?.phase == .live && task(input.daily)?.changeable == true && task(input.daily)?.waits == false)
        try check(task(input.wait)?.phase == .live && task(input.wait)?.waits == true && task(input.wait)?.until != nil)
        try check(task(input.paused)?.phase == .paused)
        let chinese = WorkspaceStrings(language: .chinese)
        try check(task(input.daily)?.time(chinese).contains("年") == true && task(input.daily)?.life(chinese).contains("AM") == false)
        try check(task(input.followUp) == nil && work66.followUps.map(\.id) == [input.followUp] && work66.followUps[0].watching)

        for (name, ui, dark) in [("en-light", WorkspaceStrings(language: .en), false), ("zh-dark", WorkspaceStrings(language: .chinese), true)] {
            var height: CGFloat = 0
            let list = mount(WorkspaceAgentWork(client: client, session: session, index: index) { _ in }.padding(16)
                .background(GeometryReader { place in Color.clear.onAppear { height = place.size.height }.onChange(of: place.size.height) { _, now in height = now } })
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Color.workspaceBackground)
                .workspaceLanguage(ui), in: aside, size: NSSize(width: 380, height: 760), dark: dark)
            // Two live tasks and the closed History under them, which is the last row.
            try await until { list.layoutSubtreeIfNeeded(); return height > 180 }
            try await capture(list, "native-tasks-\(name)-closed")
            let closed = height
            try await click(60, fromTop: closed - 16 - 20)
            try await until { list.layoutSubtreeIfNeeded(); return height > closed + 60 }
            try await capture(list, "native-tasks-\(name)")
            for id in [input.daily, input.wait, input.paused] {
                guard let item = task(id) else { throw Failure(line: #line) }
                let sheet = mount(WorkspaceTaskDetail(item: item, session: session, client: client) { _ in }.workspaceLanguage(ui),
                                  in: aside, size: NSSize(width: 420, height: item.authorization == nil ? 500 : 600), dark: dark)
                try await capture(sheet, "native-task-\(name)-\(id == input.daily ? "daily" : id == input.wait ? "wait" : "paused")")
            }
            // The card of someone who asks to see a task before it starts.
            let card = mount(WorkspaceTaskScope(description: input.review).padding(16).background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 420, height: 520), dark: dark)
            try await capture(card, "native-review-\(name)")
        }

        // Pausing, resuming, deleting and stopping go to the Host, and each list says so.
        guard let daily = task(input.daily), let wait = task(input.wait) else { throw Failure(line: #line) }
        try await client.setTask(daily, enabled: false)
        work66 = try await client.agentWork(includeReminders: true)
        guard let stopped = task(input.daily), stopped.phase == .paused else { throw Failure(line: #line) }
        try await client.setTask(stopped, enabled: true)
        try await client.deleteTask(wait)
        try await client.stopFollowUp(work66.followUps[0])
        work66 = try await client.agentWork(includeReminders: true)
        try check(task(input.daily)?.phase == .live && task(input.wait) == nil && work66.followUps[0].watching == false)
        window.contentView = nil
        aside.contentView = nil
        aside.orderOut(nil)
    }
}
