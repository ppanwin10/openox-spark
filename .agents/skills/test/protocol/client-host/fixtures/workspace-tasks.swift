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
        // The welcome may stand on the page already, and then it rightly doesn't let go. Now that it has been seen, the page starts again.
        _ = try? await page.evaluateJavaScript("window.before = true; location.hash = '#\(link.fragment ?? "")'; location.reload(); null")
        try await until { (try? await page.evaluateJavaScript("!window.before && !!window.openoxReleaseWorkspace && !!document.querySelector('.message-part')")) as? Bool == true }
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
        // Decision 0308 (BG-04c): it has happened, and only the computer isn't free yet.
        try check(task(input.wait)?.waitsForComputer == true && task(input.daily)?.waitsForComputer == false && task(input.wait)?.stateTitle(chinese) == "等电脑空下来")
        try check(task(input.wait)?.caption(WorkspaceStrings(language: .en)) == "Scheduled task · Waiting for the computer")
        try check(task(input.daily)?.time(chinese).contains("年") == true && task(input.daily)?.life(chinese).contains("AM") == false)
        try check(task(input.followUp) == nil && work66.followUps.map(\.id) == [input.followUp] && work66.followUps[0].watching)

        // Decision 0300: what each look of a follow-up came to, and the line in the chat that says nobody can see it. The time in it is written here.
        let looks = work66.followUps[0].looks, english = WorkspaceStrings(language: .en), seenAt = Date().timeIntervalSince1970 * 1_000
        try check(looks.map { $0.words(english).label } == ["Couldn’t see it: ", "Not yet: "] && looks.map { $0.words(chinese).label } == ["没看到：", "还没有："])
        try check(looks[0].words(chinese).text.hasPrefix("没看成：") && !looks[0].words(english).text.contains("{") && looks[1].words(chinese).text == "2 of 9 suites are done." && looks[0].time(chinese).hasPrefix("看了 2 次 · ") && looks[0].time(english).hasPrefix("2 looks · "))
        func note(_ json: String) throws -> WorkspaceClient.Block.Kind.Note { try JSONDecoder().decode(WorkspaceClient.Block.Kind.Note.self, from: Data(json.utf8)) }
        let hidden = try note("""
            {"kind": "unseen", "reason": "hidden", "name": "Storage cleanup", "seenAt": \(seenAt), "button": "Allow reading tabs", "buttonZh": "允许读取标签",
             "summary": "“Storage cleanup” is in a tab of Terminal that isn’t shown, so I can’t see it until nobody is using This Mac. Last seen {time}: Clearing folder 9 of 12. Let OpenOx read Terminal’s tabs and I can always look (on This Mac: Settings › Host and connections).",
             "summaryZh": "「Storage cleanup」在 Terminal 的后台标签里，我现在看不到，要等没人用 This Mac 时才会切过去看。上次看到是 {time}：正在清理第 9 个文件夹，共 12 个。允许 OpenOx 读取 Terminal 的标签后，我随时都能看（在 This Mac 上的“设置 › 主机与连接”里打开）。"}
            """), over = try note(#"{"kind": "expired", "reason": "unseen", "name": "Storage cleanup"}"#)
        try check(hidden.isUpdate && hidden.isWait && !hidden.offersMore && hidden.updateText(english)?.contains("Last seen \(english.lately(seenAt)): Clearing") == true && hidden.updateText(chinese)?.contains("{time}") == false)
        try check(over.updateText(chinese)?.contains("不知道有没有等到") == true && over.updateText(english)?.contains("don’t know whether it happened") == true)

        // It has happened, whatever became of the last step: the Host's own words, a clock while something is still to come.
        let happened = try [#"{"kind": "finished", "name": "Storage cleanup", "summary": "56.7 GB are free."}"#, #"{"kind": "blocked", "reason": "busy", "name": "Storage cleanup", "summary": "It happened.", "summaryZh": "已经等到了。"}"#,
                            #"{"kind": "failed", "reason": "undone", "name": "Storage cleanup", "message": "400", "summary": "It happened.", "summaryZh": "已经等到了。"}"#].map(note)
        try check(happened.map { $0.updateText(chinese) } == ["56.7 GB are free.", "已经等到了。", "已经等到了。"] && happened.map { $0.updateText(english) } == ["56.7 GB are free.", "It happened.", "It happened."] && happened.allSatisfy(\.isUpdate))

        // Decision 0307 (BG-34): the history has what the person was told, or that they weren't.
        func runs(_ json: String) throws -> [WorkspaceClient.ScheduledTask.Run] { try JSONDecoder().decode([WorkspaceClient.ScheduledTask.Run].self, from: Data(json.utf8)) }
        let heard = try runs(#"[{"at": 3, "outcome": "succeeded", "said": "56.7 GB are free now.", "told": true}, {"at": 2, "outcome": "succeeded", "said": "Nothing to tell.", "told": false}, {"at": 1, "outcome": "succeeded", "result": "met", "note": "The cleanup has finished.", "said": "56.7 GB are free now.", "told": true}, {"at": 0, "outcome": "succeeded", "result": "met", "note": "You saw it yourself.", "told": false}]"#)
        try check(heard.map { $0.details(chinese) } == ["56.7 GB are free now.", "没有需要告诉你的。", "The cleanup has finished.\n告诉你：56.7 GB are free now.", "You saw it yourself.\n没有发消息给你。"])
        try check(heard.map { $0.details(english) }.suffix(3) == ["Nothing to tell.", "The cleanup has finished.\nTold you: 56.7 GB are free now.", "You saw it yourself.\nYou weren’t sent a message."])
        for (name, ui, dark) in [("en-light", WorkspaceStrings(language: .en), false), ("zh-dark", WorkspaceStrings(language: .chinese), true)] {
            try await capture(mount(WorkspaceFollowUpDetail(row: work66.followUps[0], session: session, client: client) {}.workspaceLanguage(ui), in: aside, size: NSSize(width: 420, height: 440), dark: dark), "native-looks-\(name)")
            try await capture(mount(VStack(spacing: 12) { WorkspaceUpdate(note: hidden, session: session); WorkspaceUpdate(note: over, session: session) }.padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 380, height: 420), dark: dark), "native-unseen-\(name)")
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
