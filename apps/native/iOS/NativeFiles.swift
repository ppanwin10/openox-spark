import OSLog
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Round 5 (decision 0056): the "+" sheet's choices open the system's own pickers at once, with no second menu as a file input brings, and the files upload from
/// disk, so a long video never sits in memory. The page asks with `openoxNative.pick(kind)`, then `openoxNative.upload(id, path, headers)` for each file
/// (progress arrives as `openox-native-upload` events) or `openoxNative.discard(id)`.
/// Decision 0081: a message that waits for the Host keeps its files across restarts: `openoxNative.keep(id)` moves a pick into this Host's folder
/// (OfflineQueue, 25 MB in all) until it's uploaded or discarded, and `openoxNative.kept()` lists what's kept ({ id, name, type, size, at }),
/// also after a restart.
final class NativeFiles: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeFiles"
    private typealias Picked = NativeFilePicker.Item
    private let picker = NativeFilePicker()

    private let host: HostRecord
    /// Decision 0081: attached to the Host's saved page, whose picks wait for the Host.
    private let offline: Bool
    private weak var webView: WKWebView?
    private var picked: [String: Picked] = [:]
    /// Decision 0081: picks kept for messages waiting for the Host.
    private var kept: Set<String> = []
    /// The page is gone (its web view was taken down): a pick that ends now has no page to go to.
    private var detached = false
    /// Picks the page has passed to upload(), which stay where they are.
    private var uploading: Set<String> = []
    /// Decision 0294: the system closed the page (its web view is still here): what it hadn't sent, and what's picked or finishes uploading from now on, is for the page
    /// that opens in its place. Already on the Host: the chat it's in and what the Host answered.
    private var pageClosed = false
    private static var left: [UUID: (files: [Picked], stored: [[String: String]])] = [:]

    init(host: HostRecord, webView: WKWebView, offline: Bool) {
        self.host = host
        self.webView = webView
        self.offline = offline
        super.init()
        _ = restoreKept()
    }

    deinit {
        for (id, file) in picked where !kept.contains(id) { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        // Only the Host's own page, in the main frame, may ask.
        guard !detached, let webView, message.webView === webView, message.frameInfo.isMainFrame, let origin = components.url, host.owns(origin),
              let body = message.body as? [String: Any] else { replyHandler(nil, "refused"); return }
        Task { @MainActor in
            switch body["action"] as? String {
            // No picker here (no camera) is null to the page; a bare nil would arrive as undefined.
            case "pick":
                guard !detached, let source = NativeFilePicker.Source(rawValue: body["kind"] as? String ?? "") else {
                    replyHandler(nil, "unavailable")
                    return
                }
                do {
                    guard let items = try await picker.pick(source) else { replyHandler(NSNull(), nil); return }
                    if pageClosed {
                        leave(items)
                        replyHandler(nil, "closed")
                        return
                    }
                    let files = items.map(record)
                    if detached { keepLoosePicks() }
                    replyHandler(files, nil)
                } catch {
                    Log.workspace.warning("native file selection failed code=\((error as NSError).code)")
                    replyHandler(nil, "selection failed")
                }
            case "upload", "uploadKept":
                AppModel.shared.filesInFlight += 1
                defer { AppModel.shared.filesInFlight -= 1 }
                replyHandler(await upload(id: body["id"] as? String ?? "", path: body["path"] as? String ?? "",
                                          headers: body["headers"] as? [String: String] ?? [:], retain: body["action"] as? String == "uploadKept"), nil)
            case "discard": discard(body["id"] as? String ?? ""); replyHandler(true, nil)
            case "keep":
                AppModel.shared.filesInFlight += 1
                defer { AppModel.shared.filesInFlight -= 1 }
                let problem = keep(body["id"] as? String ?? "")
                replyHandler(problem == nil ? true : nil, problem)
            case "kept":
                if let entries = restoreKept() { replyHandler(entries.map { ["id": $0.id, "name": $0.name, "type": $0.type, "size": $0.size, "at": $0.at] as [String: Any] }, nil) }
                else { replyHandler(nil, "unavailable") }
            default: replyHandler(nil, "unknown")
            }
        }
    }

    func closed() {
        pageClosed = true
        leave(picked.keys.filter { !kept.contains($0) && !uploading.contains($0) }.compactMap { picked.removeValue(forKey: $0) })
    }

    private func leave(_ files: [Picked], stored: [[String: String]] = []) {
        guard !files.isEmpty || !stored.isEmpty else { return }
        let was = Self.left[host.id] ?? ([], [])
        Self.left[host.id] = (was.files + files, was.stored + stored)
        // The page in its place may be there already.
        let page = AppModel.shared.webView?.navigationDelegate as? WorkspaceCoordinator
        if let page, page.host.id == host.id, page.paint?.state == .visible { page.handOverPicks() }
    }

    func handOver() {
        guard let webView, !pageClosed, let items = Self.left.removeValue(forKey: host.id) else { return }
        let files = items.files.map(record)
        webView.callAsyncJavaScript("return window.openoxTakePicks ? await window.openoxTakePicks(files, stored) : false", arguments: ["files": files, "stored": items.stored],
                                    in: nil, in: .page) { [weak self] result in
            let ids = files.compactMap { $0["id"] as? String }
            switch result {
            case .success(let taken) where taken as? Bool == true: return
            case .success:
                Log.workspace.warning("picks from a closed page not taken count=\(ids.count)")
                for id in ids { self?.discard(id) }
                AppModel.shared.show(String(localized: "Your photo or file wasn't added. Choose it again."))
            case .failure:
                // This page is gone too: they wait for the next.
                self?.leave(ids.compactMap { self?.picked.removeValue(forKey: $0) }, stored: items.stored)
            }
        }
    }

    private func record(_ file: Picked) -> [String: Any] {
        let id = UUID().uuidString
        picked[id] = file
        return ["id": id, "name": file.name, "size": file.size, "type": file.type]
    }
}

final class NativeFilePicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIImagePickerControllerDelegate,
    UINavigationControllerDelegate, UIAdaptivePresentationControllerDelegate {
    enum Source: String { case camera, photos, videos, files }
    nonisolated struct Item {
        let url: URL
        let name: String
        let type: String
        let size: Int64

        func discard() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    }

    private enum Selection {
        case camera(UIImage?)
        case photos([PHPickerResult])
        case files([URL])
        case cancelled
    }
    private enum Failure: Error { case presentation, preparation }
    private var pending: (controller: UIViewController, result: CheckedContinuation<Selection, Error>)?

    func pick(_ source: Source, limit: Int = 10) async throws -> [Item]? {
        guard pending == nil, limit > 0, let presenter = Self.presenter() else { throw Failure.presentation }
        AppModel.shared.filesInFlight += 1
        AppModel.shared.picking += 1
        defer { AppModel.shared.filesInFlight -= 1; AppModel.shared.picking -= 1 }
        let controller: UIViewController
        switch source {
        case .camera:
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return nil }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.mediaTypes = [UTType.image.identifier]
            picker.delegate = self
            picker.modalPresentationStyle = .overFullScreen
            controller = picker
        case .photos, .videos:
            var configuration = PHPickerConfiguration()
            configuration.filter = source == .videos ? .videos : .images
            configuration.selectionLimit = limit
            configuration.preferredAssetRepresentationMode = source == .videos ? .current : .compatible
            let picker = PHPickerViewController(configuration: configuration)
            picker.delegate = self
            controller = picker
        case .files:
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = true
            picker.delegate = self
            controller = picker
        }
        let selection = try await show(controller, from: presenter)
        var items: [Item] = []
        do {
            switch selection {
            case .cancelled: return []
            case .camera(let image):
                guard let data = image?.jpegData(compressionQuality: 0.9) else { throw Failure.preparation }
                let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
                items.append(try Self.stage("Photo \(stamp).jpg") { try data.write(to: $0) })
            case .photos(let results):
                for result in results {
                    items.append(try await Self.copy(result.itemProvider, conformingTo: source == .videos ? .movie : .image))
                }
            case .files(let urls):
                for url in urls {
                    items.append(try Self.stage(url.lastPathComponent) { try FileManager.default.moveItem(at: url, to: $0) })
                }
            }
            return items
        } catch {
            items.forEach { $0.discard() }
            throw error
        }
    }

    nonisolated private static func stage(_ name: String, write: (URL) throws -> Void) throws -> Item {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\\") else { throw Failure.preparation }
        let directory = FileManager.default.temporaryDirectory.appending(path: "OpenOxUploads/\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        do {
            let file = directory.appending(path: name)
            try write(file)
            let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize else { throw Failure.preparation }
            let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            return Item(url: file, name: name, type: type, size: Int64(size))
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    /// The provider's file is gone once its handler returns, so it's copied into a folder of the app's own first.
    private static func copy(_ provider: NSItemProvider, conformingTo type: UTType) async throws -> Item {
        guard let identifier = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: type) == true }) else { throw Failure.preparation }
        let suggested = provider.suggestedName
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, error in
                continuation.resume(with: Result {
                    if let error { throw error }
                    guard let url else { throw Failure.preparation }
                    let ext = url.pathExtension
                    let name = suggested.map { ext.isEmpty || $0.lowercased().hasSuffix(".\(ext.lowercased())") ? $0 : "\($0).\(ext)" } ?? url.lastPathComponent
                    return try stage(name) { try FileManager.default.copyItem(at: url, to: $0) }
                })
            }
        }
    }

    private func show(_ picker: UIViewController, from presenter: UIViewController) async throws -> Selection {
        guard presenter.viewIfLoaded?.window != nil, !presenter.isBeingDismissed, !presenter.isBeingPresented,
              presenter.presentedViewController == nil, !(presenter is UIAlertController) else { throw Failure.presentation }
        return try await withCheckedThrowingContinuation { continuation in
            pending = (picker, continuation)
            let deadline = Task { @MainActor [weak self, weak picker, weak presenter] in
                try? await Task.sleep(for: .seconds(30))
                guard !Task.isCancelled, let self, let picker, self.pending?.controller === picker,
                      !picker.isBeingPresented, UIApplication.shared.applicationState == .active,
                      presenter?.presentedViewController !== picker, picker.presentingViewController == nil, picker.viewIfLoaded?.window == nil else { return }
                self.pending = nil
                continuation.resume(throwing: Failure.presentation)
            }
            presenter.present(picker, animated: true) { [weak self] in
                deadline.cancel()
                if self?.pending?.controller !== picker, !picker.isBeingDismissed { picker.dismiss(animated: true) }
            }
            picker.presentationController?.delegate = self
        }
    }

    private func finish(_ picker: UIViewController, _ selection: Selection, dismiss: Bool = true) {
        guard let pending, pending.controller === picker else { return }
        self.pending = nil
        if dismiss { picker.dismiss(animated: true) { pending.result.resume(returning: selection) } }
        else { pending.result.resume(returning: selection) }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish(presentationController.presentedViewController, .cancelled, dismiss: false)
    }

    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        MainActor.assumeIsolated { finish(picker, .photos(results)) }
    }

    nonisolated func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        MainActor.assumeIsolated { finish(controller, .files(urls), dismiss: false) }
    }

    nonisolated func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        MainActor.assumeIsolated { finish(controller, .cancelled, dismiss: false) }
    }

    nonisolated func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        MainActor.assumeIsolated { finish(picker, .camera(info[.originalImage] as? UIImage)) }
    }

    nonisolated func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        MainActor.assumeIsolated { finish(picker, .cancelled) }
    }

    private static func presenter() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        return scene?.keyWindow?.rootViewController?.topmost
    }
}

extension NativeFiles {
    // MARK: Keeping

    /// Decision 0081: moves a pick into this Host's folder for files waiting to be sent, so it lasts across restarts. Nil once it's kept, or why not:
    /// "unknown" (no such pick), "too large" (over 25 MB kept in all) or "failed".
    private func keep(_ id: String) -> String? {
        guard let entries = restoreKept() else { return "failed" }
        if entries.contains(where: { $0.id == id }) { return nil }
        guard let file = picked[id] else { return "unknown" }
        guard entries.reduce(0, { $0 + $1.size }) + file.size <= OfflineQueue.limit else { return "too large" }
        let entry = OfflineQueue.Entry(id: id, name: file.name, type: file.type, size: file.size, file: file.url.lastPathComponent,
                                       at: Int64((Date().timeIntervalSince1970 * 1000).rounded()))
        let target = OfflineQueue.url(of: entry, for: host.id)
        do {
            try OfflineQueue.prepare(target.deletingLastPathComponent())
            try FileManager.default.moveItem(at: file.url, to: target)
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
            try OfflineQueue.save(entries + [entry], for: host.id)
        } catch {
            Log.workspace.warning("native keep failed host=\(self.host.address, privacy: .public) error=\(error.localizedDescription, privacy: .public)")
            if FileManager.default.fileExists(atPath: target.path) { try? FileManager.default.moveItem(at: target, to: file.url) }
            try? FileManager.default.removeItem(at: target.deletingLastPathComponent())
            return "failed"
        }
        try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent())
        picked[id] = Picked(url: target, name: file.name, type: file.type, size: file.size)
        kept.insert(id)
        return nil
    }

    /// The page's web view was taken down (the live workspace opened, the Host was switched, or the page failed).
    func detach() {
        detached = true
        keepLoosePicks()
    }

    /// Decision 0081: the saved page's picks wait for the Host, so those it hadn't kept, and any that end after it's gone (a photo taken meanwhile),
    /// are kept (kept() lists them; the page discards those no waiting message names), within the 25 MB; what doesn't fit, a pick it's uploading,
    /// and a live page's picks (on their way to the Host) go as before.
    private func keepLoosePicks() {
        guard offline, OfflineShell.opens(host) else { return }
        for id in picked.keys where !kept.contains(id) && !uploading.contains(id) {
            if let problem = keep(id) { Log.workspace.warning("native pick not kept host=\(self.host.address, privacy: .public) problem=\(problem, privacy: .public)") }
        }
    }

    /// The kept picks as this Host's folder has them, also those kept before a restart or by an earlier page; nil while its list can't be read.
    private func restoreKept() -> [OfflineQueue.Entry]? {
        guard let entries = OfflineQueue.tidy(for: host.id) else { return nil }
        for id in kept where !entries.contains(where: { $0.id == id }) {
            kept.remove(id)
            picked[id] = nil
        }
        for entry in entries where !kept.contains(entry.id) {
            picked[entry.id] = Picked(url: OfflineQueue.url(of: entry, for: host.id), name: entry.name, type: entry.type, size: entry.size)
            kept.insert(entry.id)
        }
        return entries
    }

    // MARK: Uploading

    private func discard(_ id: String) {
        if let file = picked.removeValue(forKey: id) { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
        kept.remove(id)
        OfflineQueue.drop(id, for: host.id)
    }

    /// POSTs the file from disk to `path` on the page's Host, with the page's cookies and headers: `{ status, body }`, or `{ status: 0, error }`.
    private func upload(id: String, path: String, headers: [String: String], retain: Bool) async -> [String: Any] {
        if picked[id] == nil { _ = restoreKept() }
        guard !retain || (kept.contains(id) && host.kind != .thisIPhone) else { return ["status": 0, "error": "File not retained"] }
        guard let file = picked[id], let webView, let url = URL(string: path, relativeTo: host.origin)?.absoluteURL, host.owns(url)
        else { return ["status": 0, "error": "That file is no longer available. Choose it again."] }
        if host.kind == .thisIPhone { return await uploadToPhone(id: id, file: file, path: url.path() + (url.query().map { "?\($0)" } ?? ""), headers: headers) }
        var sent = false, answer = ""
        uploading.insert(id)
        defer {
            uploading.remove(id)
            if pageClosed, !retain, !kept.contains(id), let file = picked[id] {
                if sent { discard(id); leave([], stored: [["target": path, "answer": answer]]) } else { picked[id] = nil; leave([file]) }
            } else if (sent && !retain) || !kept.contains(id) { discard(id) }
        }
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
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            sent = (200..<300).contains(status)
            answer = String(decoding: data, as: UTF8.self)
            return ["status": status, "body": answer]
        } catch {
            Log.workspace.warning("native upload failed host=\(self.host.address, privacy: .public) error=\(error.localizedDescription, privacy: .public)")
            return ["status": 0, "error": error.localizedDescription]
        }
    }

    /// Decision 0082: on This iPhone, the file goes to the core in the app (as bytes: the page's scheme would drop a file body).
    private func uploadToPhone(id: String, file: Picked, path: String, headers: [String: String]) async -> [String: Any] {
        var sent = false
        uploading.insert(id)
        defer { uploading.remove(id); if sent || !kept.contains(id) { discard(id) } }
        guard let data = try? Data(contentsOf: file.url, options: .mappedIfSafe) else { return ["status": 0, "error": "That file is no longer available. Choose it again."] }
        do {
            let (status, body) = try await PhoneCore.shared.request("POST", path, body: data, contentType: file.type,
                                                                     headers: headers.filter { $0.key.lowercased().hasPrefix("x-openox-") })
            sent = (200..<300).contains(status)
            report(id: id, sent: Int64(data.count), total: Int64(data.count))
            return ["status": status, "body": String(decoding: body, as: UTF8.self)]
        } catch {
            Log.workspace.warning("phone upload failed error=\(error.localizedDescription, privacy: .public)")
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

/// Decision 0081: this Host's kept files, each in its own folder (`<id>/<file>`), listed in `index.json`; complete file protection, not backed up.
extension OfflineQueue {
    /// All the files kept for a Host together.
    static let limit: Int64 = 25 * 1024 * 1024

    struct Entry: Codable, Equatable {
        let id: String
        let name: String
        let type: String
        let size: Int64
        /// The file's name in its folder.
        let file: String
        /// When it was kept, in milliseconds since 1970 (0 for one kept before this was recorded), so the page leaves a file kept moments ago alone.
        let at: Int64
    }

    static func url(of entry: Entry, for host: UUID) -> URL {
        folder(for: host).appending(path: entry.id, directoryHint: .isDirectory).appending(path: entry.file)
    }

    private static func index(for host: UUID) -> URL { folder(for: host).appending(path: "index.json") }

    /// Nil when the list is there but can't be read (as while the device is locked), so that nothing is cleared; a list that can't be decoded starts over.
    private static func listed(for host: UUID) -> [Entry]? {
        let file = index(for: host)
        guard FileManager.default.fileExists(atPath: file.path) else { return [] }
        guard let data = try? Data(contentsOf: file) else { return nil }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    /// The listed files that are there, after clearing what a crash may have left: entries without their file, and folders no entry lists. Nil while
    /// the list can't be read.
    static func tidy(for host: UUID) -> [Entry]? {
        guard let listed = listed(for: host) else { return nil }
        var seen = Set<String>()
        let entries = listed.filter { entry in
            UUID(uuidString: entry.id) != nil && !entry.file.isEmpty && !entry.file.contains("/") && entry.file != "." && entry.file != ".."
                && seen.insert(entry.id).inserted && FileManager.default.fileExists(atPath: url(of: entry, for: host).path)
        }
        if entries != listed { try? save(entries, for: host) }
        let folders = (try? FileManager.default.contentsOfDirectory(at: folder(for: host), includingPropertiesForKeys: nil)) ?? []
        for item in folders where item.lastPathComponent != "index.json" && !entries.contains(where: { $0.id == item.lastPathComponent }) {
            try? FileManager.default.removeItem(at: item)
        }
        return entries
    }

    static func save(_ entries: [Entry], for host: UUID) throws {
        guard !entries.isEmpty else {
            try? FileManager.default.removeItem(at: folder(for: host))
            return
        }
        try prepare(folder(for: host))
        try JSONEncoder().encode(entries).write(to: index(for: host), options: [.atomic, .completeFileProtection])
    }

    /// Forgets a kept file once it's sent or discarded.
    static func drop(_ id: String, for host: UUID) {
        guard let listed = listed(for: host), let entry = listed.first(where: { $0.id == id }) else { return }
        if UUID(uuidString: entry.id) != nil { try? FileManager.default.removeItem(at: url(of: entry, for: host).deletingLastPathComponent()) }
        try? save(listed.filter { $0.id != id }, for: host)
    }

    static func prepare(_ folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var root = HostStore.directory.appending(path: "OfflineQueue", directoryHint: .isDirectory)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
    }
}

extension OfflineQueue.Entry {
    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        type = try container.decode(String.self, forKey: .type)
        size = try container.decode(Int64.self, forKey: .size)
        file = try container.decode(String.self, forKey: .file)
        at = try container.decodeIfPresent(Int64.self, forKey: .at) ?? 0
    }
}
