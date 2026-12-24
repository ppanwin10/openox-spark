import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ScreenCaptureKit

struct ReviewedWindow {
    let token = UUID().uuidString
    private let app: NSRunningApplication
    private let window: AXUIElement
    private let title: String
    private let frame: CGRect
    private let surface: Surface
    private let expires = ContinuousClock.now + .seconds(60)

    private struct Surface: Equatable {
        let number: CGWindowID
        let display: CGDirectDisplayID
        let notice: CGRect?
    }

    private static let protectedApps: Set<String> = ["com.apple.systempreferences", "com.apple.securityagent", "com.apple.keychainaccess",
        "com.apple.passwords", "com.apple.installer", "com.apple.loginwindow", "com.openox.agent"]

    init?(_ outline: DesktopOutline) {
        guard #available(macOS 14.2, *), let app = outline.app, app.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              let bundle = app.bundleIdentifier, !Self.protectedApps.contains(bundle.lowercased()), app.activationPolicy == .regular,
              let window = outline.checkedWindow, let title = outline.windowTitle, !title.isEmpty, title.utf16.count <= 300,
              DesktopOutline.string(window, kAXSubroleAttribute) == kAXStandardWindowSubrole,
              let frame = DesktopOutline.frame(of: window), !frame.isEmpty,
              let surface = Self.visibleSurface(app.processIdentifier, title, frame) else { return nil }
        self.app = app
        self.window = window
        self.title = title
        self.frame = frame
        self.surface = surface
        guard matches(outline) else { return nil }
    }

    private static func visibleSurface(_ pid: pid_t, _ title: String, _ frame: CGRect) -> Surface? {
        var display: CGDirectDisplayID = 0, count: UInt32 = 0
        guard CGGetDisplaysWithRect(frame, 1, &display, &count) == .success, count == 1, CGDisplayBounds(display).contains(frame),
              let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else { return nil }
        var match: Surface?, notice: CGRect?
        for item in windows {
            guard let layer = item[kCGWindowLayer as String] as? Int, let alpha = item[kCGWindowAlpha as String] as? Double,
                  let bounds = item[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: bounds) else { return nil }
            if layer < 0 || alpha <= 0 || !rect.intersects(frame) { continue }
            if layer == CGWindowLevelForKey(.cursorWindow), item[kCGWindowOwnerName as String] as? String == "Window Server" { continue }
            guard let owner = item[kCGWindowOwnerPID as String] as? pid_t, let id = item[kCGWindowNumber as String] as? CGWindowID else { return nil }
            if rect == CGDisplayBounds(display), layer == 23 || layer == CGWindowLevelForKey(.dockWindow) {
                let system = NSRunningApplication(processIdentifier: owner)?.bundleURL?.path
                if system == "/System/Library/CoreServices/" + (layer == 23 ? "NotificationCenter.app" : "Dock.app") { continue }
            }
            if match == nil, notice == nil, owner == ProcessInfo.processInfo.processIdentifier,
               NSApp.window(withWindowNumber: Int(id))?.identifier?.rawValue == "agent-notice" {
                notice = frame.intersection(rect)
                continue
            }
            if layer == 0, owner == pid, rect == frame, item[kCGWindowName as String] as? String == title {
                guard match == nil, alpha == 1, let sharing = item[kCGWindowSharingState as String] as? Int, sharing > 0 else { return nil }
                match = Surface(number: id, display: display, notice: notice)
            } else if match == nil { return nil }
        }
        return match
    }

    private func matches(_ outline: DesktopOutline) -> Bool {
        var hit: AXUIElement?, pid: pid_t = 0
        guard ContinuousClock.now < expires, CGPreflightScreenCaptureAccess(), AXIsProcessTrusted(), !ComputerBridge.screenLocked(),
              !IsSecureEventInputEnabled(), !DesktopOutline.focusIsSecure(), !app.isTerminated, app.isActive,
              NSWorkspace.shared.frontmostApplication == app, outline.app == app, outline.checkedWindow == window, outline.windowTitle == title,
              !outline.truncated, !outline.protectedContent, DesktopOutline.frame(of: window) == frame,
              AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(frame.midX), Float(frame.midY), &hit) == .success,
              let hit, AXUIElementGetPid(hit, &pid) == .success, pid == app.processIdentifier,
              DesktopOutline.attribute(window, kAXMinimizedAttribute) as? Bool == false else { return false }
        return !outline.elements.contains { item in
            item.secure || item.label.range(of: #"password|passcode|passkey|passphrase|\botp\b|one[- ]?time|verification code|security code|\bcvv\b|\bcvc\b|card ?number|cc-?num|expir|密码|验证码|卡号|安全码|通行密钥"#,
                                            options: [.caseInsensitive, .regularExpression]) != nil
        }
    }

    private func unchanged() -> Bool {
        guard app.isActive, !app.isTerminated, ContinuousClock.now < expires, AXIsProcessTrusted(),
              CGPreflightScreenCaptureAccess(), !ComputerBridge.screenLocked(),
              DesktopOutline.element(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) == window,
              Self.visibleSurface(app.processIdentifier, title, frame) == surface else { return false }
        return matches(DesktopOutline.read(app, limit: 150, checked: true, visibleTerminal: true, reviewWindow: true))
    }

    private func returnFromCard() async -> Bool {
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier,
              !app.isTerminated, ContinuousClock.now < expires, AXIsProcessTrusted(), !ComputerBridge.screenLocked(),
              DesktopOutline.element(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) == window,
              DesktopOutline.frame(of: window) == frame, DesktopOutline.string(window, kAXTitleAttribute) == title,
              app.activate(from: .current, options: []) else { return false }
        for _ in 0..<20 where !app.isActive { try? await Task.sleep(for: .milliseconds(25)) }
        return app.isActive
    }

    private func picture(_ image: CGImage) -> Data? {
        guard let canvas = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        canvas.setFillColor(CGColor(gray: 0.46, alpha: 1))
        canvas.fill(bounds)
        canvas.draw(image, in: bounds)
        if let notice = surface.notice {
            let x = bounds.width / frame.width, y = bounds.height / frame.height
            canvas.setFillColor(CGColor(gray: 0, alpha: 1))
            canvas.fill(CGRect(x: (notice.minX - frame.minX) * x, y: (frame.maxY - notice.maxY) * y,
                               width: notice.width * x, height: notice.height * y).integral.insetBy(dx: -2, dy: -2))
        }
        return canvas.makeImage().flatMap(ScreenFrames.jpeg)
    }

    func capture(_ message: [String: Any], stopped: () -> Bool) async -> [String: Any]? {
        guard #available(macOS 14.2, *), message["windowToken"] as? String == token,
              message["pid"] as? pid_t == app.processIdentifier, !stopped() else { return nil }
        let returning = message["returnFromCard"] as? Bool == true
        if returning, !(await returnFromCard()) { return nil }
        guard !stopped(), unchanged(),
              let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true),
              let target = content.windows.first(where: { $0.windowID == surface.number }), target.isOnScreen, target.windowLayer == 0,
              target.owningApplication?.processID == app.processIdentifier, target.frame == frame, target.title == title,
              !stopped(), unchanged() else { return nil }
        let configuration = SCStreamConfiguration()
        let scale = min(1280 / frame.width, 800 / frame.height, 2)
        configuration.width = max(1, Int((frame.width * scale).rounded()))
        configuration.height = max(1, Int((frame.height * scale).rounded()))
        configuration.showsCursor = false
        configuration.shouldBeOpaque = false
        configuration.ignoreShadowsSingleWindow = true
        configuration.includeChildWindows = false
        guard let image = try? await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: target),
                                                                      configuration: configuration),
              !stopped(), unchanged(), let data = picture(image), !stopped() else { return nil }
        return ["app": DesktopOutline.describe(app), "window": ["title": title], "windowToken": token, "returned": returning,
                "screenshot": data.base64EncodedString()]
    }
}
