#if DEBUG
import AppKit
import CoreGraphics
import Foundation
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
        case "console":
            Task {
                do { showConsole(try await localHost.consoleLink(value)) } catch { show(error.localizedDescription) }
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
        case "remote":
            record("remote: \(ComputerBridge.shared.debugIndicators)")
        case "render-notice":
            ComputerBridge.shared.debugRenderNotice(to: URL(fileURLWithPath: value))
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
        let window = file.lastPathComponent.contains("console") ? windows.first { $0.title.contains("Console") } ?? windows.first
            : windows.first { !$0.title.contains("Console") && $0.level == .normal }
        guard let window, let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber), [.boundsIgnoreFraming, .bestResolution]) else { return }
        let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
        try? data?.write(to: file)
    }
}
#endif
