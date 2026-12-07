#if DEBUG
import AppKit
import CoreGraphics
import Foundation
import ServiceManagement
import WebKit

extension AppModel {
    func handleDebug(_ url: URL) -> Bool {
        let prefix = "openox-agent://debug/"
        guard url.absoluteString.hasPrefix(prefix) else { return false }
        guard UserDefaults.standard.bool(forKey: "OpenOxAutomation") else { return true }
        let command = String(url.absoluteString.dropFirst(prefix.count))
        let (action, argument) = command.firstIndex(of: "/").map { (String(command[..<$0]), String(command[command.index(after: $0)...])) } ?? (command, "")
        let value = argument.removingPercentEncoding ?? argument
        switch action {
        case "start-host":
            let record = localHost.record(in: store)
            localHost.autoStart = true
            store.select(nil)
            Task { store.select(record.id) }
        case "stop-host":
            Task { await localHost.stop() }
        case "add":
            Task {
                do { try await add(Invitation(text: value)) } catch { show(error.localizedDescription) }
            }
        case "select":
            if let index = Int(value), store.hosts.indices.contains(index) { store.select(store.hosts[index].id) }
        case "sheet":
            sheet = value == "hosts" ? .hosts : AddMode(rawValue: value).map { .add($0) }
        case "dismiss":
            sheet = nil
        case "close":
            NSApp.windows.first { $0.identifier?.rawValue.hasPrefix(value) == true }?.performClose(nil)
        case "open-main":
            showMainWindow?()
        case "appearance":
            NSApp.appearance = value == "dark" ? NSAppearance(named: .darkAqua) : value == "light" ? NSAppearance(named: .aqua) : nil
        case "console":
            Task {
                do {
                    switch try await hostConsoleTarget(value) {
                    case .computerPage: showMainWindow?()
                    case .console(let url): showConsole(url)
                    }
                } catch { show(error.localizedDescription) }
            }
        case "js", "console-js":
            let target = action == "js" ? webView : consoleWebView
            guard let target else { record("js: no web view"); break }
            target.evaluateJavaScript(value) { result, error in
                self.record("js: \(result.map { "\($0)" } ?? "nil") error: \(error.map { "\($0)" } ?? "none")")
            }
        case "info":
            record("info: webView=\(webView.map { "\(ObjectIdentifier($0))" } ?? "nil") url=\(webView?.url?.absoluteString ?? "nil") host=\(store.selected?.name ?? "nil") state=\(localHost.state) sheet=\(sheet.map { "\($0)" } ?? "nil") popup=\(popup != nil) console=\(consoleURL?.absoluteString.prefix(60) ?? "nil") windows=\(NSApp.windows.map { "\($0.title)[\($0.isVisible)][\($0.identifier?.rawValue ?? "-")]" }) key=\(NSApp.keyWindow?.title ?? "none")")
        case "snapshot":
            snapshot(to: URL(fileURLWithPath: value))
        case "power":
            // Decision 0064 (CS-08): the bridge's sleep notice without sleeping: "sleeping:lid:battery", "sleeping:idle:ac" or "awake:ac".
            let parts = value.split(separator: ":").map(String.init)
            ComputerBridge.shared.sendPower(state: parts.first ?? "sleeping", reason: parts.count > 2 ? parts[1] : nil, onPower: parts.last != "battery")
            record("power: \(value)")
        case "readiness":
            // Decision 0080 (WR-11): a JSON object of readings, any of them, in place of the measured ones until "clear"; each call replaces the last.
            if value == "clear" {
                ComputerBridge.shared.readinessOverrides = [:]
            } else if let overrides = (try? JSONSerialization.jsonObject(with: Data(value.utf8))) as? [String: Any] {
                ComputerBridge.shared.readinessOverrides = overrides
            } else {
                record("readiness: not a JSON object")
                break
            }
            record("readiness: \(ComputerBridge.shared.sendReadiness(force: true) ?? "not sent (no bridge, or the Host's gate is off)")")
        case "keep-running":
            // Decision 0080 (WR-10): "show" shows "Keep OpenOx running?" now, whatever was asked before; "reset" lets the first start ask again; "status".
            if value == "show" {
                showMainWindow?()
                sheet = .keepRunning
            } else if value == "reset" {
                UserDefaults.standard.removeObject(forKey: LocalHost.keepRunningAsked)
            }
            record("keep-running: \(value) loginItem=\(LocalHost.loginItemState) autoStart=\(localHost.autoStart) asked=\(UserDefaults.standard.bool(forKey: LocalHost.keepRunningAsked)) alwaysOn=\(localHost.alwaysOn)")
        case "login-item-status":
            // Decision 0080 (WR-10): the login item as macOS might report it, without registering anything; "clear" asks macOS again.
            let statuses: [String: SMAppService.Status] = ["enabled": .enabled, "requiresApproval": .requiresApproval, "notRegistered": .notRegistered, "notFound": .notFound]
            LocalHost.debugLoginItemStatus = statuses[value]
            record("login-item-status: \(LocalHost.loginItemState)\(LocalHost.debugLoginItemStatus == nil ? " (macOS)" : " (faked)")")
        case "zoom":
            // Decision 0063: the app's own zoom as the model, the web view and the View menu have it; "set" zooms the window first, as a person might have.
            if value == "set", let webView { webView.pageZoom = 1.3; webView.magnification = 1.5 }
            let view = NSApp.mainMenu?.items.compactMap(\.submenu).first { $0.items.contains { $0.title == String(localized: "Reload") } }
            // As when the menu opens: its delegate fills it, then its items are validated.
            if let view { view.delegate?.menuNeedsUpdate?(view); view.update() }
            let items = view?.items.map(\.title).filter { !$0.isEmpty } ?? []
            record("zoom: app=\(appZoom) magnify=\(webView?.allowsMagnification ?? false) magnification=\(webView?.magnification ?? 0) pageZoom=\(webView?.pageZoom ?? 0) menu=\(items.joined(separator: "|"))")
        case "remote":
            record("remote: \(ComputerBridge.shared.debugIndicators)")
        case "input-check":
            // Decision 0055: what the bridge would post for held keys, shortcuts and text, collected rather than posted.
            var events: [[String: Any]] = []
            DesktopInput.sink = { event in
                events.append(["type": event.type.rawValue, "code": event.getIntegerValueField(.keyboardEventKeycode), "flags": event.flags.rawValue])
            }
            var input = DesktopInput()
            let script: [[String: Any]] = [
                ["type": "modifiers", "held": ["Meta"]], ["type": "key", "key": "Tab"], ["type": "key", "key": "Tab"], ["type": "modifiers", "held": []],
                ["type": "key", "key": "Control+ArrowLeft"], ["type": "key", "key": "Control+ArrowUp"], ["type": "key", "key": "F11"],
                ["type": "key", "key": "ControlOrMeta+Space"], ["type": "key", "key": "Control+ControlOrMeta+f"],
                ["type": "modifiers", "held": ["Meta"]], ["type": "text", "text": "c"], ["type": "key", "key": "c"],
                ["type": "modifiers", "held": ["Shift", "Meta"]], ["type": "modifiers", "held": ["Shift"]],
            ]
            for event in script { input.handle(event) }
            input.release()
            DesktopInput.sink = nil
            let data = (try? JSONSerialization.data(withJSONObject: events)) ?? Data()
            record("input-check: \(String(data: data, encoding: .utf8) ?? "[]")")
        case "lock-typing-check", "lock-typing-plain":
            // Decision 0070 (LS-08): text the Host marks for the lock screen goes to a locked Mac as the layout's key presses; unmarked, as typed text, as
            // before. Collected rather than posted.
            var events: [[String: Any]] = []
            DesktopInput.sink = { event in
                events.append(["type": event.type.rawValue, "code": event.getIntegerValueField(.keyboardEventKeycode), "shift": event.flags.contains(.maskShift)])
            }
            DesktopInput.assumeLocked = true
            var input = DesktopInput()
            input.handle(["type": "text", "text": value.isEmpty ? "aB1" : value, "lockScreen": action == "lock-typing-check"])
            DesktopInput.assumeLocked = false
            DesktopInput.sink = nil
            let data = (try? JSONSerialization.data(withJSONObject: events)) ?? Data()
            record("\(action): \(String(data: data, encoding: .utf8) ?? "[]")")
        case "unlock-rehearsal", "unlock-rehearsal-plain":
            // Decision 0070 (LS-08): Unlock from here against a pretend lock screen that opens after N Returns; the steps, not the Mac. "-plain" is the
            // way without the Host's app shell (no `careful`).
            // "<n>": it opens after n Returns; "<step><n>" (such as "shift2"): it opens at that step's nth time.
            let step = value.prefix { $0.isLetter }, count = Int(value.dropFirst(step.count)) ?? 1
            let rehearsal = MacUnlock.Rehearsal(opensAfter: step.isEmpty ? count : 1, opensAt: step.isEmpty ? nil : (String(step), count))
            MacUnlock.rehearsal = rehearsal
            let careful = action == "unlock-rehearsal"
            Task { @MainActor in
                let reply = await MacUnlock.unlock(with: "pw", careful: careful)
                MacUnlock.rehearsal = nil
                let outcome = reply["ok"] as? Bool == true ? "ok tries=\(reply["tries"] ?? "none")" : "error=\(reply["error"] ?? "")"
                self.record("\(action): \(outcome) steps=\(rehearsal.steps.joined(separator: ","))")
            }
        case "render-notice":
            ComputerBridge.shared.debugRenderNotice(to: URL(fileURLWithPath: value))
        case "cover":
            // Decision 0071 (FC-07): one of this app's own windows left over another app's control, shown without taking focus; "off" removes it.
            // The value is "<x>,<y>,<width>,<height>" in display points from the top left.
            DebugCover.window?.orderOut(nil)
            DebugCover.window = nil
            let numbers = value.split(separator: ",").compactMap { Double($0) }
            if numbers.count == 4, let screen = NSScreen.screens.first {
                let window = NSWindow(contentRect: NSRect(x: numbers[0], y: screen.frame.maxY - numbers[1] - numbers[3], width: numbers[2], height: numbers[3]),
                                      styleMask: [.borderless], backing: .buffered, defer: false)
                window.isReleasedWhenClosed = false
                window.backgroundColor = .systemOrange
                window.orderFrontRegardless()
                DebugCover.window = window
            }
            record("cover: \(value)")
        default:
            return false
        }
        return true
    }

    private func record(_ line: String) {
        let file = URL(fileURLWithPath: NSTemporaryDirectory()).appending(path: "openox-debug.log")
        let text = "\(Date()) \(line)\n"
        if let handle = try? FileHandle(forWritingTo: file) {
            handle.seekToEndOfFile()
            handle.write(Data(text.utf8))
            try? handle.close()
        } else {
            try? Data(text.utf8).write(to: file)
        }
    }

    private func snapshot(to file: URL) {
        let windows = NSApp.windows.filter { $0.isVisible && $0.windowNumber > 0 }
        let console = file.lastPathComponent.contains("console")
        let window = console ? windows.first { $0.title.contains("Console") } ?? windows.first
            : windows.first { !$0.title.contains("Console") && $0.level == .normal }
        guard let window, let image = capture(window) else { return }
        // WebKit stops painting windows macOS considers hidden (as while the Mac is locked), so draw the web view's own snapshot over its frame.
        guard window.attachedSheet == nil, let web = console ? consoleWebView : webView, web.window === window, !web.isHiddenOrHasHiddenAncestor else {
            write(image, to: file)
            return
        }
        let frame = web.convert(web.bounds, to: nil), scale = CGFloat(image.width) / window.frame.width
        web.takeSnapshot(with: nil) { picture, _ in
            guard let picture = picture?.cgImage(forProposedRect: nil, context: nil, hints: nil),
                  let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { self.write(image, to: file); return }
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            context.draw(picture, in: CGRect(x: frame.minX * scale, y: frame.minY * scale, width: frame.width * scale, height: frame.height * scale))
            self.write(context.makeImage() ?? image, to: file)
        }
    }

    /// The window with the sheet it shows, as the person sees them.
    private func capture(_ window: NSWindow) -> CGImage? {
        var windows = [window.attachedSheet, window].compactMap { $0 }.map { UnsafeRawPointer(bitPattern: UInt($0.windowNumber)) }
        guard let list = CFArrayCreate(kCFAllocatorDefault, &windows, windows.count, nil) else { return nil }
        return CGImage(windowListFromArrayScreenBounds: .null, windowArray: list, imageOption: [.boundsIgnoreFraming, .bestResolution])
    }

    private func write(_ image: CGImage, to file: URL) {
        try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: file)
    }
}
@MainActor private enum DebugCover {
    static var window: NSWindow?
}

extension WKWebView {
    /// Automation runs while the Mac is locked, when macOS reports every window hidden and WebKit stops rendering pages.
    func keepRenderingForAutomation() {
        let selector = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
        guard UserDefaults.standard.bool(forKey: "OpenOxAutomation"), responds(to: selector), let method = method(for: selector) else { return }
        unsafeBitCast(method, to: (@convention(c) (AnyObject, Selector, Bool) -> Void).self)(self, selector, false)
    }
}
#endif
