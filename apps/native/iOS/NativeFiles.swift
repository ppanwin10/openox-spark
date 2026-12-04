import OSLog
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Round 5 (decision 0056): the "+" sheet's choices open the system's own pickers at once, with no second menu as a file input brings, and the files upload from
/// disk, so a long video never sits in memory. The page asks with `openoxNative.pick(kind)`, then `openoxNative.upload(id, path, headers)` for each file
/// (progress arrives as `openox-native-upload` events) or `openoxNative.discard(id)`.
final class NativeFiles: NSObject, WKScriptMessageHandlerWithReply, PHPickerViewControllerDelegate, UIDocumentPickerDelegate,
    UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    static let handlerName = "openoxNativeFiles"
    private struct Picked { let url: URL; let name: String; let type: String; let size: Int64 }

    private let host: HostRecord
    private weak var webView: WKWebView?
    private var picked: [String: Picked] = [:]
    /// The open picker's request, with a token so that a late fallback for an earlier picker can't end a newer one.
    private var photosDone: (token: UUID, done: ([PHPickerResult]) -> Void)?
    private var documentsDone: (token: UUID, done: ([URL]) -> Void)?
    private var cameraDone: (token: UUID, done: (UIImage?) -> Void)?

    init(host: HostRecord, webView: WKWebView) {
        self.host = host
        self.webView = webView
    }

    deinit {
        for file in picked.values { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        // Only the Host's own page, in the main frame, may ask.
        guard message.frameInfo.isMainFrame, let origin = components.url, HostAddress.sameOrigin(origin, host.origin),
              let body = message.body as? [String: Any] else { replyHandler(nil, "refused"); return }
        Task { @MainActor in
            switch body["action"] as? String {
            // No picker here (no camera) is null to the page; a bare nil would arrive as undefined.
            case "pick": replyHandler(await pick(body["kind"] as? String ?? "files") ?? NSNull(), nil)
            case "upload": replyHandler(await upload(id: body["id"] as? String ?? "", path: body["path"] as? String ?? "", headers: body["headers"] as? [String: String] ?? [:]), nil)
            case "discard": discard(body["id"] as? String ?? ""); replyHandler(true, nil)
            default: replyHandler(nil, "unknown")
            }
        }
    }

    // MARK: Picking

    /// The files chosen, each copied into its own temporary folder: `[{ id, name, size, type }]`; null when this picker isn't available here (no camera).
    private func pick(_ kind: String) async -> [[String: Any]]? {
        guard let presenter = Self.presenter() else { return [] }
        let urls: [(URL, String?)]
        switch kind {
        case "camera":
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return nil }
            urls = await camera(presenter).map { ($0, nil) }
        case "photos", "videos": urls = await photos(presenter, videos: kind == "videos")
        default: urls = await documents(presenter).map { ($0, nil) }
        }
        return urls.compactMap { url, suggested in record(url, suggested: suggested) }
    }

    private func record(_ url: URL, suggested: String?) -> [String: Any]? {
        guard let size = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? Int64 else { return nil }
        let id = UUID().uuidString, ext = url.pathExtension
        let name = suggested.map { ext.isEmpty || $0.lowercased().hasSuffix(".\(ext.lowercased())") ? $0 : "\($0).\(ext)" } ?? url.lastPathComponent
        let type = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        picked[id] = Picked(url: url, name: name, type: type, size: size)
        return ["id": id, "name": name, "size": size, "type": type]
    }

    private static func folder() -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "OpenOxUploads/\(UUID().uuidString)", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    private func photos(_ presenter: UIViewController, videos: Bool) async -> [(URL, String?)] {
        var configuration = PHPickerConfiguration()
        configuration.filter = videos ? .videos : .images
        configuration.selectionLimit = 10
        // Photos as JPEG (not HEIC) for the assistant; videos as they are, as converting a long one takes a while.
        configuration.preferredAssetRepresentationMode = videos ? .current : .compatible
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        let token = UUID()
        let results: [PHPickerResult] = await withCheckedContinuation { continuation in
            photosDone = (token, { continuation.resume(returning: $0) })
            show(picker, from: presenter) { [weak self] in
                guard let self, self.photosDone?.token == token else { return }
                self.photosDone?.done([]); self.photosDone = nil
            }
        }
        var files: [(URL, String?)] = []
        for result in results {
            if let url = await Self.copy(result.itemProvider, conformingTo: videos ? .movie : .image) { files.append((url, result.itemProvider.suggestedName)) }
        }
        return files
    }

    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        MainActor.assumeIsolated {
            picker.dismiss(animated: true)
            photosDone?.done(results)
            photosDone = nil
        }
    }

    /// The provider's file is gone once its handler returns, so it's copied into a folder of the app's own first.
    private static func copy(_ provider: NSItemProvider, conformingTo type: UTType) async -> URL? {
        guard let identifier = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: type) == true }) else { return nil }
        return await withCheckedContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, _ in
                guard let url else { continuation.resume(returning: nil); return }
                let target = FileManager.default.temporaryDirectory.appending(path: "OpenOxUploads/\(UUID().uuidString)", directoryHint: .isDirectory)
                do {
                    try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
                    let file = target.appending(path: url.lastPathComponent)
                    try FileManager.default.copyItem(at: url, to: file)
                    continuation.resume(returning: file)
                } catch { continuation.resume(returning: nil) }
            }
        }
    }

    private func documents(_ presenter: UIViewController) async -> [URL] {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = true
        picker.delegate = self
        let token = UUID()
        let urls: [URL] = await withCheckedContinuation { continuation in
            documentsDone = (token, { continuation.resume(returning: $0) })
            show(picker, from: presenter) { [weak self] in
                guard let self, self.documentsDone?.token == token else { return }
                self.documentsDone?.done([]); self.documentsDone = nil
            }
        }
        return urls.compactMap { url in
            let file = Self.folder().appending(path: url.lastPathComponent)
            return (try? FileManager.default.moveItem(at: url, to: file)) != nil ? file : nil
        }
    }

    nonisolated func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        MainActor.assumeIsolated { documentsDone?.done(urls); documentsDone = nil }
    }

    nonisolated func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        MainActor.assumeIsolated { documentsDone?.done([]); documentsDone = nil }
    }

    private func camera(_ presenter: UIViewController) async -> [URL] {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier]
        picker.delegate = self
        let token = UUID()
        let image: UIImage? = await withCheckedContinuation { continuation in
            cameraDone = (token, { continuation.resume(returning: $0) })
            show(picker, from: presenter) { [weak self] in
                guard let self, self.cameraDone?.token == token else { return }
                self.cameraDone?.done(nil); self.cameraDone = nil
            }
        }
        guard let data = image?.jpegData(compressionQuality: 0.9) else { return [] }
        let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
        let file = Self.folder().appending(path: "Photo \(stamp).jpg")
        return (try? data.write(to: file)) != nil ? [file] : []
    }

    nonisolated func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        MainActor.assumeIsolated {
            picker.dismiss(animated: true)
            cameraDone?.done(info[.originalImage] as? UIImage)
            cameraDone = nil
        }
    }

    nonisolated func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        MainActor.assumeIsolated {
            picker.dismiss(animated: true)
            cameraDone?.done(nil)
            cameraDone = nil
        }
    }

    /// Presents a picker; if UIKit doesn't show it (another presentation in the way), the page's request ends empty instead of waiting forever.
    private func show(_ picker: UIViewController, from presenter: UIViewController, otherwise give: @escaping () -> Void) {
        presenter.present(picker, animated: true)
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            if picker.presentingViewController == nil, !picker.isBeingPresented {
                Log.workspace.warning("native picker wasn't shown")
                give()
            }
        }
    }

    private static func presenter() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = scene?.keyWindow?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    // MARK: Uploading

    private func discard(_ id: String) {
        guard let file = picked.removeValue(forKey: id) else { return }
        try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
    }

    /// POSTs the file from disk to `path` on the page's Host, with the page's cookies and headers: `{ status, body }`, or `{ status: 0, error }`.
    private func upload(id: String, path: String, headers: [String: String]) async -> [String: Any] {
        guard let file = picked[id], let webView, let url = URL(string: path, relativeTo: host.origin)?.absoluteURL, HostAddress.sameOrigin(url, host.origin)
        else { return ["status": 0, "error": "That file is no longer available. Choose it again."] }
        defer { discard(id) }
        var request = URLRequest(url: url, timeoutInterval: 600)
        request.httpMethod = "POST"
        for (key, value) in headers where key.lowercased().hasPrefix("x-openox-") { request.setValue(value, forHTTPHeaderField: key) }
        request.setValue(file.type, forHTTPHeaderField: "Content-Type")
        request.setValue(HostAddress.origin(of: host.origin)?.absoluteString, forHTTPHeaderField: "Origin")
        let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies().filter { cookie in
            guard let name = url.host()?.lowercased() else { return false }
            let domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
            return (name == domain || name.hasSuffix(".\(domain)")) && url.path().hasPrefix(cookie.path) && (!cookie.isSecure || url.scheme == "https")
        }
        for (key, value) in HTTPCookie.requestHeaderFields(with: cookies) { request.setValue(value, forHTTPHeaderField: key) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForResource = 6 * 60 * 60
        let progress = UploadProgress(origin: host.origin, fingerprint: host.caFingerprint) { [weak self] sent, total in
            Task { @MainActor in self?.report(id: id, sent: sent, total: total) }
        }
        let session = URLSession(configuration: configuration, delegate: progress, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        do {
            let (data, response) = try await session.upload(for: request, fromFile: file.url)
            return ["status": (response as? HTTPURLResponse)?.statusCode ?? 0, "body": String(decoding: data, as: UTF8.self)]
        } catch {
            Log.workspace.warning("native upload failed host=\(self.host.address, privacy: .public) error=\(error.localizedDescription, privacy: .public)")
            return ["status": 0, "error": error.localizedDescription]
        }
    }

    private func report(id: String, sent: Int64, total: Int64) {
        let detail = "{\"id\":\"\(id)\",\"sent\":\(sent),\"total\":\(total)}"
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('openox-native-upload', { detail: \(detail) }))", completionHandler: nil)
    }
}

/// Upload progress (at most about eight reports a second) and the Host's certificate trust, as the web view has it.
private final class UploadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let origin: URL
    private let fingerprint: String?
    private let report: @Sendable (Int64, Int64) -> Void
    private let lock = NSLock()
    private var last = Date.distantPast

    init(origin: URL, fingerprint: String?, report: @escaping @Sendable (Int64, Int64) -> Void) {
        self.origin = origin
        self.fingerprint = fingerprint
        self.report = report
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let result = HostTrust.response(to: challenge, origin: origin, fingerprint: fingerprint)
        completionHandler(result.0, result.1)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        let now = Date(), due = lock.withLock { () -> Bool in
            guard totalBytesSent == totalBytesExpectedToSend || now.timeIntervalSince(last) > 0.12 else { return false }
            last = now
            return true
        }
        if due { report(totalBytesSent, totalBytesExpectedToSend) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
