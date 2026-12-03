import WebKit
#if os(iOS)
import UIKit

enum Dialogs {
    static func ask(_ message: String, in view: WKWebView, buttons: [String]) async -> Int {
        await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            for (index, title) in buttons.enumerated() {
                let style: UIAlertAction.Style = buttons.count > 1 && index == buttons.count - 1 ? .cancel : .default
                alert.addAction(UIAlertAction(title: title, style: style) { _ in continuation.resume(returning: index) })
            }
            guard let presenter = view.window?.rootViewController?.topmost else {
                continuation.resume(returning: buttons.count - 1)
                return
            }
            presenter.present(alert, animated: true)
        }
    }

    static func input(_ prompt: String, defaultText: String?, in view: WKWebView) async -> String? {
        await withCheckedContinuation { continuation in
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default) { [weak alert] _ in
                continuation.resume(returning: alert?.textFields?.first?.text ?? "")
            })
            alert.addAction(UIAlertAction(title: String(localized: "Cancel"), style: .cancel) { _ in continuation.resume(returning: nil) })
            guard let presenter = view.window?.rootViewController?.topmost else {
                continuation.resume(returning: nil)
                return
            }
            presenter.present(alert, animated: true)
        }
    }
}

extension UIViewController {
    var topmost: UIViewController { presentedViewController?.topmost ?? self }
}
#else
import AppKit

enum Dialogs {
    static func ask(_ message: String, in view: WKWebView, buttons: [String]) async -> Int {
        let alert = NSAlert()
        alert.messageText = message
        for title in buttons { alert.addButton(withTitle: title) }
        let response = if let window = view.window { await alert.beginSheetModal(for: window) } else { alert.runModal() }
        return response.rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
    }

    static func input(_ prompt: String, defaultText: String?, in view: WKWebView) async -> String? {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(string: defaultText ?? "")
        field.frame = NSRect(x: 0, y: 0, width: 280, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: String(localized: "OK"))
        alert.addButton(withTitle: String(localized: "Cancel"))
        alert.window.initialFirstResponder = field
        let response = if let window = view.window { await alert.beginSheetModal(for: window) } else { alert.runModal() }
        return response == .alertFirstButtonReturn ? field.stringValue : nil
    }
}
#endif
