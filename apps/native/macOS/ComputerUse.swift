import AppKit
import ApplicationServices
import CoreGraphics
import ScreenCaptureKit

/// Decision 0049, agent computer use: the Host's `ox.computer.*` tools reach the Mac through these bridge commands.
/// The Host decides what may run (rules, app policy, cards and hand-over); the bridge still refuses to type into a password field.
final class DesktopAgent {
    private var input = DesktopInput()
    private var outline = DesktopOutline()
    private var observations = 0

    func run(_ message: [String: Any], locked: Bool) async -> [String: Any] {
        if locked { return Self.failure("locked") }
        switch message["op"] as? String {
        case "observe": return await observe(message)
        case "open_app": return await openApp(message["app"] as? String ?? "", resolve: message["resolve"] as? Bool == true)
        case "act": return await act(message)
        default: return Self.failure("failed", "Unknown command.")
        }
    }

    private func observe(_ message: [String: Any]) async -> [String: Any] {
        guard AXIsProcessTrusted() else { return Self.failure("no_accessibility") }
        let screenshot = message["screenshot"] as? Bool == true
        if screenshot, !CGPreflightScreenCaptureAccess() { return Self.failure("no_screen") }
        let limit = min(max((message["maxElements"] as? NSNumber)?.intValue ?? 200, 1), 500)
        observations += 1
        outline = DesktopOutline.read(NSWorkspace.shared.frontmostApplication, limit: limit, prefix: "o\(observations)e")
        var data = outline.json
        let display = CGDisplayBounds(CGMainDisplayID())
        data["display"] = ["width": Int(display.width), "height": Int(display.height)]
        if screenshot, let image = await Self.screenshot(maxWidth: (message["maxWidth"] as? NSNumber)?.intValue ?? 1280,
                                                         maxHeight: (message["maxHeight"] as? NSNumber)?.intValue ?? 800) {
            data["screenshot"] = image.base64EncodedString()
        }
        return ["ok": true, "data": data]
    }

    private func openApp(_ name: String, resolve: Bool) async -> [String: Any] {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let workspace = NSWorkspace.shared
        guard !name.isEmpty, let url = workspace.urlForApplication(withBundleIdentifier: name)
                ?? workspace.runningApplications.first(where: { $0.localizedName?.caseInsensitiveCompare(name) == .orderedSame })?.bundleURL
                ?? Self.installedApp(named: name) else { return Self.failure("not_found") }
        if resolve { return ["ok": true, "data": ["app": Self.describe(bundleAt: url)]] }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        do {
            let app = try await workspace.openApplication(at: url, configuration: configuration)
            try? await Task.sleep(for: .milliseconds(500))
            return ["ok": true, "data": ["app": DesktopOutline.describe(app)]]
        } catch {
            return Self.failure("failed", error.localizedDescription)
        }
    }

    private static func describe(bundleAt url: URL) -> [String: Any] {
        let bundle = Bundle(url: url), id = bundle?.bundleIdentifier ?? ""
        if !id.isEmpty, let running = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == id }) { return DesktopOutline.describe(running) }
        let shown = FileManager.default.displayName(atPath: url.path)
        return ["name": shown.hasSuffix(".app") ? String(shown.dropLast(4)) : shown, "bundleID": id, "pid": 0]
    }

    private static func installedApp(named name: String) -> URL? {
        let wanted = (name.lowercased().hasSuffix(".app") ? name : name + ".app").lowercased()
        let roots = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
        for root in roots {
            if let match = (try? FileManager.default.contentsOfDirectory(atPath: root))?.first(where: { $0.lowercased() == wanted }) {
                return URL(fileURLWithPath: root).appending(path: match)
            }
        }
        return nil
    }

    private func act(_ message: [String: Any]) async -> [String: Any] {
        guard AXIsProcessTrusted() else { return Self.failure("no_accessibility") }
        let action = message["action"] as? String ?? ""
        let display = CGDisplayBounds(CGMainDisplayID())
        var point: CGPoint?
        var target: DesktopOutline.Element?
        if let id = message["element"] as? String {
            guard let element = outline.elements.first(where: { $0.id == id }), let frame = DesktopOutline.frame(of: element.element) else {
                return Self.failure("element_gone")
            }
            if action == "type", element.secure { return Self.failure("secure_field") }
            target = element
            point = CGPoint(x: (frame.midX - display.minX) / display.width, y: (frame.midY - display.minY) / display.height)
        } else if let x = (message["x"] as? NSNumber)?.doubleValue, let y = (message["y"] as? NSNumber)?.doubleValue {
            point = CGPoint(x: x, y: y)
        }
        switch action {
        case "click", "double_click", "right_click":
            guard let point else { return Self.failure("failed", "Say where to click.") }
            click(at: point, button: action == "right_click" ? "right" : "left", times: action == "double_click" ? 2 : 1)
        case "type":
            guard let text = message["text"] as? String, !text.isEmpty else { return Self.failure("failed", "Say what to type.") }
            if let point, target.map({ DesktopOutline.attribute($0.element, kAXFocusedAttribute) as? Bool != true }) ?? true {
                click(at: point, button: "left", times: 1)
                try? await Task.sleep(for: .milliseconds(150))
            }
            if DesktopOutline.focusIsSecure() { return Self.failure("secure_field") }
            input.handle(["type": "text", "text": text])
        case "press":
            guard let key = message["key"] as? String, !key.isEmpty else { return Self.failure("failed", "Say which key to press.") }
            input.handle(["type": "key", "key": key])
        case "scroll":
            let at = point ?? CGPoint(x: 0.5, y: 0.5)
            input.handle(["type": "scroll", "x": at.x, "y": at.y, "deltaX": (message["deltaX"] as? NSNumber)?.doubleValue ?? 0,
                          "deltaY": (message["deltaY"] as? NSNumber)?.doubleValue ?? 0])
        case "drag":
            guard let from = point, let toX = (message["toX"] as? NSNumber)?.doubleValue, let toY = (message["toY"] as? NSNumber)?.doubleValue else {
                return Self.failure("failed", "Say where to drag from and to.")
            }
            mouse("move", at: from, button: "none", clicks: 0)
            mouse("down", at: from, button: "left", clicks: 1)
            for step in 1...8 {
                let progress = Double(step) / 8
                mouse("move", at: CGPoint(x: from.x + (toX - from.x) * progress, y: from.y + (toY - from.y) * progress), button: "left", clicks: 0)
                try? await Task.sleep(for: .milliseconds(16))
            }
            mouse("up", at: CGPoint(x: toX, y: toY), button: "left", clicks: 1)
        default:
            return Self.failure("failed", "Unknown action.")
        }
        try? await Task.sleep(for: .milliseconds(250))
        let front = NSWorkspace.shared.frontmostApplication
        let window = front.flatMap { app -> String? in
            let root = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetMessagingTimeout(root, 1)
            return DesktopOutline.element(root, kAXFocusedWindowAttribute).flatMap { DesktopOutline.string($0, kAXTitleAttribute) }
        }
        let data: [String: Any] = ["app": front.map(DesktopOutline.describe) as Any? ?? NSNull(), "window": window.map { ["title": $0] } as Any? ?? NSNull()]
        return ["ok": true, "data": data]
    }

    private func click(at point: CGPoint, button: String, times: Int) {
        mouse("move", at: point, button: "none", clicks: 0)
        for count in 1...times {
            mouse("down", at: point, button: button, clicks: count)
            mouse("up", at: point, button: button, clicks: count)
        }
    }

    private func mouse(_ kind: String, at point: CGPoint, button: String, clicks: Int) {
        input.handle(["type": "mouse", "kind": kind, "button": button, "clicks": clicks, "modifiers": 0, "x": point.x, "y": point.y])
    }

    private static func screenshot(maxWidth: Int, maxHeight: Int) async -> Data? {
        guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true),
              let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else { return nil }
        let configuration = SCStreamConfiguration()
        let scale = min(Double(min(max(maxWidth, 320), 1920)) / Double(display.width), Double(min(max(maxHeight, 240), 1200)) / Double(display.height), 2)
        configuration.width = max(1, Int((Double(display.width) * scale).rounded()))
        configuration.height = max(1, Int((Double(display.height) * scale).rounded()))
        configuration.showsCursor = true
        guard let image = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: []),
                                                                      configuration: configuration) else { return nil }
        return ScreenFrames.jpeg(image)
    }

    private static func failure(_ error: String, _ message: String? = nil) -> [String: Any] {
        var result: [String: Any] = ["ok": false, "error": error]
        if let message { result["message"] = message }
        return result
    }
}
