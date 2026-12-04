import ObjectiveC
import UIKit
import WebKit

/// Decision 0056: with the app shell (edge to edge), web fields show no form bar (previous, next, Done) above the keyboard, as in a native chat.
/// WebKit's content view supplies that bar as its input accessory view, so this swaps in a subclass of it that has none; `show` swaps the original back.
@MainActor
enum FormBar {
    private static let suffix = "_OpenOxNoFormBar"

    private static func contentView(of webView: WKWebView) -> UIView? {
        webView.scrollView.subviews.first { String(describing: type(of: $0)).hasPrefix("WKContentView") }
    }

    static func hide(in webView: WKWebView) {
        guard let content = contentView(of: webView), let base = object_getClass(content) else { return }
        let baseName = NSStringFromClass(base)
        guard !baseName.hasSuffix(suffix) else { return }
        let name = baseName + suffix
        var subclass: AnyClass? = NSClassFromString(name)
        if subclass == nil, let created = objc_allocateClassPair(base, name, 0),
           let method = class_getInstanceMethod(UIResponder.self, #selector(getter: UIResponder.inputAccessoryView)) {
            let none: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
            class_addMethod(created, #selector(getter: UIResponder.inputAccessoryView), imp_implementationWithBlock(none), method_getTypeEncoding(method))
            objc_registerClassPair(created)
            subclass = created
        }
        if let subclass { object_setClass(content, subclass); content.reloadInputViews() }
    }

    static func show(in webView: WKWebView) {
        guard let content = contentView(of: webView), let current = object_getClass(content), NSStringFromClass(current).hasSuffix(suffix),
              let base = class_getSuperclass(current) else { return }
        object_setClass(content, base)
        content.reloadInputViews()
    }
}
