import AppKit
import Security
import WebKit

/// Nothing a test's own window opens comes on the person's screen: a sheet or an alert is kept beside its window, not shown. And nothing of it asks for the password of their keychain.
enum Quiet {
    typealias Done = (NSApplication.ModalResponse) -> Void
    private static var kept: [ObjectIdentifier: (sheet: NSWindow, done: Done?, parent: NSWindow)] = [:]

    static func sheet(on window: NSWindow) -> NSWindow? { kept[ObjectIdentifier(window)]?.sheet }

    static func center(_ id: String, in window: NSWindow) -> CGPoint? {
        guard let content = window.contentView else { return nil }
        content.layoutSubtreeIfNeeded()
        func value(_ node: NSObject, _ key: String) -> Any? { node.responds(to: NSSelectorFromString(key)) ? node.value(forKey: key) : nil }
        var nodes: [Any] = [content]
        while let node = nodes.popLast() as? NSObject {
            if value(node, "accessibilityIdentifier") as? String == id, let frame = value(node, "accessibilityFrame") as? NSRect, !frame.isEmpty {
                let box = window.convertFromScreen(frame)
                return CGPoint(x: box.midX, y: box.midY)
            }
            nodes.append(contentsOf: value(node, "accessibilityChildren") as? [Any] ?? [])
        }
        return nil
    }

    private static func replace(_ type: AnyClass, _ name: String, _ block: Any) {
        guard let method = class_getInstanceMethod(type, NSSelectorFromString(name)) else { fatalError("no \(name)") }
        method_setImplementation(method, imp_implementationWithBlock(block))
    }

    /// WebKit locks a page's own copy with a key from the login keychain, and macOS asks for the password when it doesn't know the program. Every page of a test brings its own key.
    private static func bringKeys() {
        let key = NSData(data: Data(repeating: 7, count: 16)), set = NSSelectorFromString("setNavigationDelegate:")
        let give: @convention(block) (AnyObject, WKWebView) -> NSData = { _, _ in key }
        let reply: @convention(block) (AnyObject, WKWebView, @escaping (NSData?) -> Void) -> Void = { _, _, answer in answer(key) }
        guard let method = class_getInstanceMethod(WKWebView.self, set) else { fatalError("no \(set)") }
        typealias Set = @convention(c) (WKWebView, Selector, AnyObject?) -> Void
        let before = unsafeBitCast(method_getImplementation(method), to: Set.self)
        replace(WKWebView.self, NSStringFromSelector(set), { (web, delegate) in
            if let delegate, let type = object_getClass(delegate) {
                class_addMethod(type, NSSelectorFromString("_webCryptoMasterKeyForWebView:"), imp_implementationWithBlock(give), "@@:@")
                class_addMethod(type, NSSelectorFromString("_webCryptoMasterKeyForWebView:completionHandler:"), imp_implementationWithBlock(reply), "v@:@@?")
            }
            before(web, set, delegate)
        } as @convention(block) (WKWebView, AnyObject?) -> Void)
        SecKeychainSetUserInteractionAllowed(false)
    }

    static func begin() {
        bringKeys()
        func keep(_ window: NSWindow, _ sheet: NSWindow, _ done: Done?) { sheet.appearance = window.effectiveAppearance; kept[ObjectIdentifier(window)] = (sheet, done, window) }
        func end(_ window: NSWindow, _ code: NSApplication.ModalResponse) { kept.removeValue(forKey: ObjectIdentifier(window))?.done?(code) }
        for name in ["beginSheet:completionHandler:", "beginCriticalSheet:completionHandler:"] {
            replace(NSWindow.self, name, { keep($0, $1, $2) } as @convention(block) (NSWindow, NSWindow, Done?) -> Void)
        }
        replace(NSWindow.self, "_beginSheet:completionHandler:isCritical:", { (window, sheet, done, _) in keep(window, sheet, done) } as @convention(block) (NSWindow, NSWindow, Done?, Bool) -> Void)
        replace(NSWindow.self, "endSheet:", { (window, _) in end(window, .stop) } as @convention(block) (NSWindow, NSWindow) -> Void)
        replace(NSWindow.self, "endSheet:returnCode:", { (window, _, code) in end(window, .init(code)) } as @convention(block) (NSWindow, NSWindow, Int) -> Void)
        replace(NSWindow.self, "attachedSheet", { sheet(on: $0) } as @convention(block) (NSWindow) -> NSWindow?)
        replace(NSWindow.self, "sheets", { sheet(on: $0).map { [$0] } ?? [] } as @convention(block) (NSWindow) -> [NSWindow])
        replace(NSWindow.self, "sheetParent", { window in kept.values.first { $0.sheet === window }?.parent } as @convention(block) (NSWindow) -> NSWindow?)
        replace(NSAlert.self, "runModal", { _ in NSApplication.ModalResponse.abort.rawValue } as @convention(block) (AnyObject) -> Int)
    }
}
