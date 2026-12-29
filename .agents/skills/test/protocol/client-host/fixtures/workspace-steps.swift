import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

/// Decision 0302 (QS-27, QR-07): on a real Host, a chat in the Mac app's own views, which are the iPhone's too: the steps that matter in the language of the chat, everything else one press further, and what a sent reply answers.
@main
struct StepsAndQuotes {
    struct Input: Decodable {
        let origin: URL
        let cookie, latestRelease: String
        let first, chat: Int
        let shots: String?
    }
    struct Facts: Encodable {
        struct Request: Encodable { let title: String; let listed, all, remarks: [String]; let language, quote: String?; let recorded: Bool }
        let requests: [Request]
        let replies: [String]
        /// What happened to the view with each press: it opened, or it said something.
        var seen: [String] = []
    }
    struct Failure: Error { let line: Int }

    static func main() async {
        do {
            let facts = try await run(JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile()))
            print(String(decoding: try JSONEncoder().encode(facts), as: UTF8.self))
        } catch {
            FileHandle.standardError.write(Data("Steps and quotes: \(error)\n".utf8))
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
        @discardableResult func capture(_ content: NSView, _ name: String) async throws -> Data {
            for _ in 0..<12 { content.layoutSubtreeIfNeeded(); try await Task.sleep(for: .milliseconds(50)) }
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            if let shots = input.shots { try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png")) }
            return png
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
        guard let session = app.mainWorkspace else { throw Failure(line: #line) }
        session.select(.side(input.chat))
        try await until { session.chat?.summary.id == input.chat && session.chat?.busy == false }
        guard let chat = session.chat else { throw Failure(line: #line) }

        var facts = Facts(requests: chat.requests.map { request in
            .init(title: WorkspaceActivity(request: request).title, listed: request.listed.map(\.title), all: request.steps.map(\.name), remarks: request.record.compactMap(\.said?.text),
                  language: request.language?.rawValue, quote: request.header?.kind.quote?.text, recorded: request.recorded)
        }, replies: chat.requests.map(\.replyText))

        // The steps by themselves, in an English interface: the row, what it lists, and everything.
        guard let worked = chat.requests.first else { throw Failure(line: #line) }
        for (name, dark) in [("light", false), ("dark", true)] {
            var height: CGFloat = 0
            let view = mount(WorkspaceActivity(request: worked).padding(16)
                .background(GeometryReader { place in Color.clear.onAppear { height = place.size.height }.onChange(of: place.size.height) { _, now in height = now } })
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Color.workspaceBackground)
                .workspaceLanguage(WorkspaceStrings(language: .en)), in: aside, size: NSSize(width: 390, height: 640), dark: dark)
            try await until { view.layoutSubtreeIfNeeded(); return height > 40 }
            try await capture(view, "native-steps-\(name)")
            let row = height
            try await click(60, fromTop: 16 + 22)
            try await until { view.layoutSubtreeIfNeeded(); return height > row + 60 }
            try await Task.sleep(for: .milliseconds(300))
            try await capture(view, "native-steps-\(name)-open")
            let list = height
            try await click(60, fromTop: list - 16 - 22)
            try await until { view.layoutSubtreeIfNeeded(); return height > list + 60 }
            try await Task.sleep(for: .milliseconds(300))
            try await capture(view, "native-steps-\(name)-all")
        }

        // A Host without the gate: the row as it was.
        try await capture(mount(WorkspaceActivity(request: worked, told: false).padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Color.workspaceBackground)
            .workspaceLanguage(WorkspaceStrings(language: .en)), in: aside, size: NSSize(width: 390, height: 80)), "native-steps-before")

        // What a sent reply answers, above its bubble: a press goes there.
        let quotes = chat.blocks.filter { $0.kind.quote != nil }
        guard quotes.count == 2, let ref = quotes[0].kind.reply, let other = quotes[1].kind.reply else { throw Failure(line: #line) }
        for (name, dark) in [("light", false), ("dark", true)] {
            var pressed = 0
            let line = mount(VStack(spacing: 0) { ForEach(quotes) { block in WorkspaceSentQuote(text: block.kind.quote?.text ?? "", id: block.id) { pressed += 1 } } }.padding(16)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).background(Color.workspaceBackground), in: aside, size: NSSize(width: 390, height: 140), dark: dark)
            try await capture(line, "native-quote-\(name)")
            try await click(330, fromTop: 16 + 22)
            facts.seen.append("pressed \(pressed)")
        }
        window.contentView = nil
        // How much of a picture has the colour of the mark around a message.
        func marks(_ png: Data, like sample: Data) throws -> Int {
            guard let image = NSBitmapImageRep(data: png), let one = NSBitmapImageRep(data: sample), let pixels = image.bitmapData, let mark = one.bitmapData else { throw Failure(line: #line) }
            let middle = mark + one.bytesPerRow * (one.pixelsHigh / 2) + one.samplesPerPixel * (one.pixelsWide / 2)
            return (0..<image.pixelsHigh).reduce(0) { sum, y in
                (0..<image.pixelsWide).reduce(sum) { sum, x in
                    let pixel = pixels + image.bytesPerRow * y + image.samplesPerPixel * x
                    return sum + ((0..<3).allSatisfy { abs(Int(pixel[$0]) - Int(middle[$0])) <= 2 } ? 1 : 0)
                }
            }
        }
        let colour = try await capture(mount(Color.clear.frame(width: 60, height: 60).background(Color(light: 0x2962CD, dark: 0x4591F7)), in: aside, size: NSSize(width: 60, height: 60)), "native-mark")
        // Nothing drives a window that isn't visible, so each state is drawn by a view of its own.
        func whole(_ name: String) async throws -> Int { try marks(try await capture(mount(RootView(), in: aside, size: NSSize(width: 1100, height: 900)), name), like: colour) }
        session.notice = nil
        let plain = try await whole("native-chat")
        // A remark among the steps, and a message: each is brought into view and marked for a moment.
        let remark = chat.requests.dropFirst().first?.record.compactMap(\.said?.source).first, message = chat.blocks.first { $0.kind.type == "agentContent" }?.searchSource
        for (name, target, source) in [("remark", ref, remark), ("message", other, message)] {
            await session.openQuoted(target)
            guard source != nil, session.quoted?.source == source else { facts.seen.append("marks nothing"); continue }
            let marked = try await whole("native-chat-\(name)")
            try await until { session.quoted == nil }
            facts.seen.append(marked < plain + 400 ? "no mark on the \(name)" : try await whole("native-chat-\(name)-after") == plain ? "marks the \(name)" : "keeps the mark on the \(name)")
        }
        // One that isn't in the chat any more.
        let gone = try JSONDecoder().decode(WorkspaceClient.MessageRef.self, from: JSONEncoder().encode(ref).replacing(Data(ref.source.utf8), with: Data("999999:0:0".utf8)))
        await session.openQuoted(gone)
        facts.seen.append(session.quoted == nil ? session.notice.map { String(localized: $0) } ?? "said nothing" : "marks something")
        // Decision 0304: with the steps hidden, a quote opens those of its one request. Once the person closes them, or changes the setting, they are away again.
        func list() -> NSScrollView? {
            func scrolls(_ view: NSView) -> [NSScrollView] { (view as? NSScrollView).map { [$0] } ?? view.subviews.flatMap(scrolls) }
            aside.contentView?.layoutSubtreeIfNeeded()
            return aside.contentView.flatMap { scrolls($0).max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height } }
        }
        func length() -> CGFloat { list()?.documentView?.frame.height ?? 0 }
        func settled() async throws -> CGFloat {
            var last = length(), same = 0
            for _ in 0..<200 where same < 12 { try await Task.sleep(for: .milliseconds(40)); let now = length(); same = now == last ? same + 1 : 0; last = now }
            return last
        }
        /// Presses down the column from the top of the chat, until the steps are closed.
        func close(to length_: CGFloat) async throws -> Bool {
            guard let content = aside.contentView, let list = list() else { return false }
            list.contentView.scroll(to: NSPoint(x: 0, y: -list.contentInsets.top))
            list.reflectScrolledClipView(list.contentView)
            try await Task.sleep(for: .milliseconds(200))
            let place = list.convert(list.bounds, to: content), column = min(700, place.width - 32), x = place.minX + (place.width - column) / 2 + 40
            for y in stride(from: CGFloat(96), through: 640, by: 12) {
                try await click(x, fromTop: y)
                for _ in 0..<8 where length() != length_ { try await Task.sleep(for: .milliseconds(40)) }
                if length() == length_ { return true }
            }
            return false
        }
        session.notice = nil
        session.changeShowActivity(false)
        try await until { !session.saving }
        _ = mount(RootView(), in: aside, size: NSSize(width: 1100, height: 900))
        try await until { !session.loading && session.chat?.summary.id == input.chat && length() > 200 }
        let away = try await settled()
        func opens() async throws -> CGFloat {
            await session.openQuoted(ref)
            try await until { session.quoted == nil }
            return try await settled()
        }
        let opened = try await opens(), closed = try await close(to: away)
        facts.seen.append(opened > away + 60 ? "opens its steps" : "opens nothing")
        facts.seen.append(closed ? "closed, they are away" : "closed, they stay: \(away) \(opened) \(length())")
        _ = try await opens()
        for shown in [true, false] { session.changeShowActivity(shown); try await until { !session.saving } }
        let off = try await settled()
        facts.seen.append(off == away ? "off, they are away" : "off, they stay: \(away) \(off)")
        aside.contentView = nil
        aside.orderOut(nil)
        return facts
    }
}
