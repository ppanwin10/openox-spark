import AppKit
import SwiftUI
import WebKit
@testable import WorkspaceApp

@main
struct MainWindowJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, round, latestRelease: String
        let side: Int
        let shots: String?
    }

    struct Failure: Error { let line: Int }

    static func check(_ result: Bool, line: Int = #line) throws {
        if !result { throw Failure(line: line) }
    }

    static func main() async {
        Quiet.begin()
        do {
            let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
            try await run(input)
            print(input.round)
        } catch {
            FileHandle.standardError.write(Data("Main window journey: \(error)\n".utf8))
            exit(1)
        }
    }

    static func run(_ input: Input) async throws {
        let work = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
        try check(HostAddress.isLoopback(input.origin) && HostStore.directory.standardizedFileURL == work.standardizedFileURL)
        try check(UserDefaults.standard.string(forKey: "LocalHostHome") == work.path)
        NSApplication.shared.setActivationPolicy(.prohibited)
        if input.round == "choose" {
            HostStore().upsert(origin: input.origin, name: "This Mac", kind: .thisMac)
        }
        let app = AppModel.shared
        guard let host = app.store.selected else { throw Failure(line: #line) }
        try check(host.kind == .thisMac && host.origin == input.origin && app.localHost.origin == input.origin && !app.localHost.autoStart)
        guard let link = URL(string: "#/c/\(input.side)", relativeTo: host.home)?.absoluteURL else { throw Failure(line: #line) }
        let data = WebsiteData.store(for: host.id)
        try check(!data.isPersistent)
        func pair(_ value: String) async throws {
            let parts = value.split(separator: "=", maxSplits: 1)
            guard parts.count == 2, let cookie = HTTPCookie(properties: [
                .originURL: host.origin, .path: "/", .name: String(parts[0]), .value: String(parts[1])
            ]) else { throw Failure(line: #line) }
            await data.httpCookieStore.setCookie(cookie)
        }
        if input.round != "unpaired" { try await pair(input.cookie) }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: [.titled, .resizable, .closable],
                              backing: .buffered, defer: false)
        let content = NSHostingView(rootView: RootView().environment(app).tint(Theme.accent).environment(\.scenePhase, .active))
        window.contentView = content
        defer { window.contentView = nil }
        func until(_ condition: () async throws -> Bool, line: Int = #line) async throws {
            let deadline = ContinuousClock.now + .seconds(10)
            repeat {
                content.layoutSubtreeIfNeeded()
                if try await condition() { return }
                try await Task.sleep(for: .milliseconds(30))
            } while ContinuousClock.now < deadline
            throw Failure(line: line)
        }
        func capture(_ name: String) async throws {
            guard let shots = input.shots else { return }
            try await Task.sleep(for: .milliseconds(200))
            content.layoutSubtreeIfNeeded()
            guard let image = content.bitmapImageRepForCachingDisplay(in: content.bounds) else { throw Failure(line: #line) }
            content.cacheDisplay(in: content.bounds, to: image)
            guard let png = image.representation(using: .png, properties: [:]) else { throw Failure(line: #line) }
            try png.write(to: URL(fileURLWithPath: shots).appending(path: name + ".png"))
        }
        func web() async throws -> WKWebView {
            try await until { app.webView?.url?.host == input.origin.host && app.webView?.isLoading == false }
            guard let web = app.webView, let url = web.url else { throw Failure(line: #line) }
            try check(host.owns(url) && web.configuration.websiteDataStore === data)
            return web
        }
        func native() async throws -> WorkspaceSession {
            try await until { app.webView == nil && app.mainWorkspace?.index != nil && app.mainWorkspace?.loading == false }
            guard let session = app.mainWorkspace else { throw Failure(line: #line) }
            try check(app.usesNativeMain && app.preview == nil && session.client?.connection == input.connection && session.matches(host))
            return session
        }
        func visit(_ web: WKWebView) async throws {
            _ = try await web.callAsyncJavaScript("""
                localStorage.setItem('ox.onboarded', '1'); localStorage.setItem('ox.whatsNew', release);
                localStorage.setItem('ox.fullCopy', 'no')
                """, arguments: ["release": input.latestRelease], in: nil, contentWorld: .page)
            // The welcome may stand on the page already, and then it rightly doesn't let go. Now that it has been seen, the page starts again.
            _ = try? await web.evaluateJavaScript("window.before = true; location.hash = '#\(link.fragment ?? "")'; location.reload(); null")
            try await until { (try? await web.evaluateJavaScript("!window.before && !!window.openoxReleaseWorkspace && !!document.querySelector('.message-part')")) as? Bool == true }
        }
        if input.round == "unpaired" {
            try await until { app.mainWorkspace?.expired == true }
            try check(app.usesNativeMain && app.webView == nil && app.mainWorkspace?.index == nil)
            try await capture("main-not-paired")
            await app.chooseNativeMain(false)
            try check(!app.usesNativeMain && HostStore().thisMac?.nativeMainConnection == nil)
            return
        }
        if input.round == "cold" {
            try check(app.usesNativeMain)
            try await until {
                try check(app.webView == nil)
                return app.mainWorkspace?.index != nil
            }
            let session = try await native()
            try check(session.text.isEmpty && session.files.isEmpty)
            session.text = "Do not show to another device"
            app.open(link, in: host)
            let page = try await web()
            try check(page.url == link)
            try await visit(page)
            try await pair(input.peer)
            await app.chooseNativeMain(true)
            try await until { session.expired }
            try check(session.index == nil && session.chat == nil && session.text.isEmpty && app.webView == nil)
            try await capture("main-pairing-changed")
            return
        }
        try check(!app.usesNativeMain)
        let first = try await web()
        try await visit(first)
        if input.round == "off" {
            app.showPreview()
            _ = try await native()
            try check(HostStore().thisMac?.nativeMainConnection == nil)
            return
        }
        func edit(_ value: String) async throws {
            _ = try await first.callAsyncJavaScript("""
                const box = document.querySelector('[data-testid="composer-input"]');
                box.value = value; box.dispatchEvent(new Event('input', {bubbles: true}));
                """, arguments: ["value": value], in: nil, contentWorld: .page)
        }
        try await edit("Keep my web draft")
        await app.chooseNativeMain(true)
        try check(app.webView === first && !app.usesNativeMain && app.banner != nil)
        try check(try await first.evaluateJavaScript("document.querySelector('[data-testid=\"composer-input\"]').value") as? String == "Keep my web draft")
        try await edit("")
        app.banner = nil
        await app.chooseNativeMain(true)
        let session = try await native()
        try check(first.window == nil && HostStore().thisMac?.nativeMainConnection == input.connection)
        try check(session.selection == .side(input.side))
        try await until { session.chat?.summary.id == input.side }
        let route = session.route
        session.text = "Keep the lake on the left"
        guard let target = session.destination else { throw Failure(line: #line) }
        let map = work.appending(path: "map.txt")
        try Data("North".utf8).write(to: map)
        await session.attach([map], to: target)
        try check(session.files.count == 1)
        let file = session.files[0].path
        try await capture("main-side-chat")
        window.setContentSize(NSSize(width: 768, height: 600))
        window.appearance = NSAppearance(named: .darkAqua)
        try await capture("main-side-chat-narrow")
        let before = session.chatRequest
        app.reload()
        try await until { session.chatRequest > before && !session.loading }
        session.openFull(session.fullPath)
        let page = try await web()
        try check(page !== first && page.url?.fragment == "/c/\(input.side)" && !app.usesNativeMain)
        try check(HostStore().thisMac?.nativeMainConnection == input.connection && app.navigation == nil)
        try await until { try await page.evaluateJavaScript("!!window.openoxReleaseWorkspace && !!document.querySelector('.message-part')") as? Bool == true }
        await app.chooseNativeMain(true)
        let reopened = try await native()
        try await until { reopened.chat?.summary.id == input.side }
        try check(reopened.text == "Keep the lake on the left" && reopened.route == route && reopened.files.map(\.path) == [file])
        try check(!window.isVisible && !app.fullControl)
    }
}
