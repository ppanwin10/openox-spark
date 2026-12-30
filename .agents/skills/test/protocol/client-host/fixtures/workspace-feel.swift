import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decisions 0303–0305 (AK-18, SV-12, FH-18): on a real Host, a chat in the Mac app's own views, which are the iPhone's too: what no longer asks, with a way to take it back; replies without their steps; a skill in one
/// small line; and a header that takes no room from the messages.
@main
struct Feel {
    struct Input: Decodable {
        let origin: URL
        let cookie, latestRelease: String
        let first, chat, waiting, beside: Int
        let shots: String?
    }
    struct Facts: Encodable {
        struct Line: Encodable { let words: String; let holds: Bool }
        struct Request: Encodable { let steps: Bool; let allowed: [Line]; let skills: [String]; let more: Bool }
        struct Card: Encodable { let title, said: String; let whole, beside, still: String?; let answers, english: [String] }
        var requests: [Request] = []
        var card: Card?
        var others: [[String]] = []
        var log: [String] = []
        var header: [Double] = []
        var beside: [String] = []
    }
    struct Failure: Error { let line: Int }

    static func main() async {
        do {
            let facts = try await run(JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile()))
            print(String(decoding: try JSONEncoder().encode(facts), as: UTF8.self))
        } catch {
            FileHandle.standardError.write(Data("Feel: \(error)\n".utf8))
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
        let data = WebsiteData.store(for: host.id), pair = input.cookie.split(separator: "=", maxSplits: 1)
        guard let cookie = HTTPCookie(properties: [.originURL: host.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])]) else { throw Failure(line: #line) }
        await data.httpCookieStore.setCookie(cookie)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        func mount(_ view: some View, in window: NSWindow, size: NSSize, dark: Bool = false) -> NSView {
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.setContentSize(size)
            let content = NSHostingView(rootView: view.environment(app).environment(\.scenePhase, .active).tint(Theme.accent))
            window.contentView = content
            return content
        }
        func until(line: Int = #line, _ condition: () async throws -> Bool) async throws {
            for _ in 0..<700 {
                window.contentView?.layoutSubtreeIfNeeded()
                if try await condition() { return }
                try await Task.sleep(for: .milliseconds(30))
            }
            throw Failure(line: line)
        }
        func capture(_ content: NSView, _ name: String) async throws {
            for _ in 0..<12 { content.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(50)) }
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            if let shots = input.shots { try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png")) }
        }
        // A view takes a click only in a window that is out: this one is off every screen, not visible, and lets the person's own clicks through.
        let aside = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 390, height: 640), styleMask: [.borderless], backing: .buffered, defer: false)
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
        _ = mount(RootView(), in: window, size: NSSize(width: 1100, height: 900))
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
        guard let session = app.mainWorkspace, let client = session.client else { throw Failure(line: #line) }
        let ui = WorkspaceStrings(language: .chinese)
        func open(_ id: Int) async throws -> WorkspaceClient.Chat {
            session.select(.side(id))
            try await until { session.chat?.summary.id == id && session.loading == false }
            guard let chat = session.chat else { throw Failure(line: #line) }
            return chat
        }
        var chat = try await open(input.chat), facts = Facts()
        func rows(_ chat: WorkspaceClient.Chat) -> [Facts.Request] {
            chat.requests.map { request in
                .init(steps: session.index?.lists(request) == true, allowed: request.standing.map { .init(words: $0.words(ui, holds: chat.holds($0)), holds: chat.holds($0)) },
                      skills: request.body.flatMap { $0.toldSkills?.lines(ui) ?? [] }, more: request.body.contains(where: \.needsFullView))
            }
        }
        facts.requests = rows(chat)

        // The line with its button, and the skills under a reply, light and dark; one press takes it back.
        guard let line = chat.requests.flatMap(\.standing).last, chat.holds(line) else { throw Failure(line: #line) }
        for (name, dark) in [("light", false), ("dark", true)] {
            let told = chat.requests.flatMap(\.body).compactMap(\.toldSkills)
            let view = mount(VStack(alignment: .leading, spacing: 16) {
                WorkspaceStandingLine(line: line, chat: chat, session: session)
                ForEach(Array(told.enumerated()), id: \.offset) { _, told in WorkspaceSkillLine(told: told) { _ in } }
            }.padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).background(Color.workspaceBackground).workspaceLanguage(ui),
                in: aside, size: NSSize(width: 390, height: 200), dark: dark)
            try await capture(view, "native-lines-\(name)")
        }

        // Steps, or only what was said: the Host keeps the choice, and every device has it.
        guard session.index?.showActivity == false else { throw Failure(line: #line) }
        session.changeShowActivity(true)
        try await until { !session.saving }
        let kept = try await client.activityShown()
        facts.log.append("shown \(session.index?.showActivity == true) kept \(kept == true) steps \(rows(chat).map(\.steps))")
        session.changeShowActivity(false)
        try await until { !session.saving }

        // Everything that no longer asks, in the agent's panel.
        var standing = try await client.standingPermissions() ?? []
        facts.log.append(contentsOf: standing.map { $0.what(ui) })
        let panel = mount(WorkspaceStandingList(client: client, session: session).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 390, height: 260))
        try await Task.sleep(for: .milliseconds(600))
        try await capture(panel, "native-standing")

        // One press on the line, and the next message asks again.
        let view = mount(WorkspaceStandingLine(line: line, chat: chat, session: session).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 390, height: 80))
        for _ in 0..<12 { view.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(30)) }
        for x in stride(from: CGFloat(200), through: 374, by: 12) {
            try await click(x, fromTop: 16 + 22)
            if session.chat?.holds(line) == false { break }
        }
        try await until { session.chat?.holds(line) == false }
        chat = session.chat ?? chat
        facts.log.append(rows(chat).flatMap(\.allowed).map { "\($0.words) \($0.holds)" }.joined(separator: " / "))
        standing = try await client.standingPermissions() ?? []
        facts.log.append("left \(standing.count)")

        // A card that waits: to whom, what is sent, what allowing covers. The page hands over only while nothing is at work, so the test begins it now.
        print("ask"); fflush(stdout)
        session.select(.side(input.waiting))
        try await until { session.chat?.summary.id == input.waiting && session.chat?.decision != nil }
        guard let asking = session.chat else { throw Failure(line: #line) }
        guard let prompt = asking.pendingPrompt, let decision = asking.decision, let words = decision.messageWords(ui) else { throw Failure(line: #line) }
        let english = WorkspaceStrings(language: .en), beside = decision.allowsMore(ui)
        func answers(_ options: [String], _ ui: WorkspaceStrings, plain: Bool = true) -> [String] {
            options.map { WorkspaceClient.Chat.Approval(rawValue: $0)?.label(site: false, plain: plain, more: options.contains("Always approve"), ui: ui) ?? $0 }
        }
        facts.card = .init(title: words.title, said: words.said.joined(separator: "|"), whole: words.whole, beside: beside?.more, still: beside?.still,
                           answers: answers(prompt.options, ui), english: answers(prompt.options, english))
        // The same for a tool, a website and a command in Terminal, for a card with only a yes and a no, and on a Host with the earlier answers.
        for card in [#"{"title":"Search past chats","allows":"Search past chats","prompt":"Read them","options":["Approve","Always approve","Deny"]}"#,
                     #"{"title":"Browser - shop.example","allows":"shop.example","persistentScope":"site","prompt":"Look","options":["Approve","Always approve","Deny"]}"#,
                     #"{"title":"Confirm in Terminal","covers":{"action":"ox.computer.terminal","app":"Terminal"},"prompt":"Run a command\nFrom now on\nThe rest asks","options":["Approve once","Always approve","Deny"]}"#,
                     #"{"title":"Share one window?","prompt":"Once","options":["Approve","Deny"]}"#] {
            let fields = String(card.dropFirst()), block = try JSONDecoder().decode(WorkspaceClient.Block.self, from: Data(#"{"id":"one","kind":{"type":"confirm","promptKind":"approval",\#(fields)}"#.utf8))
            facts.others.append(answers(block.kind.options ?? [], ui) + [block.asked(block.kind.prompt ?? ""), block.allowsMore(ui)?.more ?? "-", block.allowsMore(ui)?.still ?? "-"])
        }
        facts.others.append(answers(["Approve once", "Approve for this task", "Always approve", "I'll do it myself", "Deny"], ui, plain: false))
        for (name, dark, width) in [("light", false, CGFloat(390)), ("dark", true, 390)] {
            let card = mount(WorkspaceDecisionCard(session: session, chat: asking, prompt: prompt, block: decision).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: width, height: 620), dark: dark)
            try await capture(card, "native-message-card-\(name)")
        }

        // The header takes nothing from the messages: they run behind it from the top of the pane, and begin clear of it.
        chat = try await open(input.chat)
        for (name, width) in [("narrow", CGFloat(700)), ("wide", 1100)] {
            let content = mount(RootView(), in: window, size: NSSize(width: width, height: 640))
            try await Task.sleep(for: .milliseconds(900))
            try await capture(content, "native-floating-\(name)")
            func scrolls(_ view: NSView) -> [NSScrollView] { (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrolls) }
            guard let list = scrolls(content).max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else { throw Failure(line: #line) }
            let place = list.convert(list.bounds, to: content), top = content.isFlipped ? place.minY : content.bounds.height - place.maxY
            facts.header.append(contentsOf: [Double(top), Double(list.contentInsets.top)])
        }
        // Decision 0307 (BG-34): a card of work beside the chat stands at its end under the name of its task, and the chat is free. Its answer goes to that work.
        session.select(.side(input.beside))
        try await until { session.chat?.summary.id == input.beside && session.chat?.background?.isEmpty == false }
        guard let free = session.chat, let card = free.background?.first, card.decision != nil, let index = session.index else { throw Failure(line: #line) }
        for (name, dark) in [("light", false), ("dark", true)] {
            let shown = mount(WorkspaceBesideCard(session: session, chat: free, card: card) { EmptyView() }.padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.workspaceBackground).workspaceLanguage(ui), in: aside, size: NSSize(width: 390, height: 260), dark: dark)
            try await capture(shown, "native-beside-card-\(name)")
        }
        let whole = mount(RootView(), in: window, size: NSSize(width: 1100, height: 700))
        try await Task.sleep(for: .milliseconds(900))
        try await capture(whole, "native-beside-chat")
        facts.beside = [card.name] + answers(card.prompt.options, ui) + [free.presence(in: index, ui: ui)?.label ?? "-", free.pendingPrompt == nil && !free.busy ? "free" : "held"]
        // What is typed there outlives the card, which is drawn anew as the chat goes on. Its notice counts as read with the card, not with the reply above it.
        session.typedAnswers[card.prompt.id] = "Photos"
        _ = mount(WorkspaceDecisionCard(session: session, chat: free, prompt: card.prompt, block: card.block).workspaceLanguage(ui), in: aside, size: NSSize(width: 390, height: 260))
        facts.beside.append(session.typedAnswers[card.prompt.id] ?? "-")
        let update = #"{"nativeUpdates":{"connection":"mac","device":"mac","epoch":0},"conversationId":\#(input.beside),"unreadCount":1,"limit":100,"available":true,"ids":["n1"]}"#
        facts.beside.append((try? JSONDecoder().decode(WorkspaceClient.ChatSnapshot.self, from: Data(update.utf8)).presented(in: free).latest) == card.id ? "card" : "reply")
        await session.respond(to: free, option: "Approve", prompt: card.prompt)
        facts.beside.append(session.typedAnswers[card.prompt.id] ?? "-")
        try await until { session.chat?.background == nil && session.chat?.requests.flatMap(\.body).contains { $0.note?.kind == "finished" } == true }
        facts.beside.append(session.chat?.requests.flatMap(\.body).last { $0.note?.kind == "finished" }?.message(ui) ?? "-")
        window.contentView = nil
        aside.contentView = nil
        aside.orderOut(nil)
        return facts
    }
}
