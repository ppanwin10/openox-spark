import os
import SwiftUI
import WebKit

/// Decision 0313: the start of each Space's page as its card shows it, laid out at 800 × 500 with nothing of it run and nothing fetched for it.
@MainActor
final class WorkspaceSpacePictures: NSObject, WKNavigationDelegate {
    static let shared = WorkspaceSpacePictures()
    static let size = CGSize(width: 800, height: 500)

    private struct Request { let key: String; let page: Data; let dark: Bool; let done: CheckedContinuation<CGImage?, Never> }
    private var kept: [(key: String, image: CGImage)] = []
    private var line: [Request] = []
    private var drawing = false
    private var view: WKWebView?
    private var loaded: CheckedContinuation<Bool, Never>?

    func kept(_ key: String) -> CGImage? { kept.last { $0.key == key }?.image }

    static func key(_ space: WorkspaceClient.SavedSpace, client: WorkspaceClient, dark: Bool) -> String {
        [client.connection, String(client.epoch), space.id, space.entryPath ?? "", JSNumber.text(space.modified ?? 0), dark ? "dark" : "light"].joined(separator: "|")
    }

    func picture(of space: WorkspaceClient.SavedSpace, client: WorkspaceClient, dark: Bool) async throws -> CGImage? {
        let key = Self.key(space, client: client, dark: dark)
        if let image = kept(key) { return image }
        guard let path = space.entryPath, !space.missing else { return nil }
        let page = try await client.framePage(path, version: JSNumber.text(space.modified ?? 0)).page
        try Task.checkCancellation()
        return await withCheckedContinuation { line.append(Request(key: key, page: page, dark: dark, done: $0)); next() }
    }

    private func next() {
        guard !drawing, !line.isEmpty else {
            if !drawing { leave() }
            return
        }
        drawing = true
        let request = line.removeFirst()
        Task {
            let image: CGImage?
            if let ready = kept(request.key) { image = ready } else { image = await draw(request) }
            if let image, kept(request.key) == nil {
                kept.append((request.key, image))
                if kept.count > 80 { kept.removeFirst(kept.count - 80) }
            }
            request.done.resume(returning: image)
            drawing = false
            next()
        }
    }

    private func draw(_ request: Request) async -> CGImage? {
        let view = self.view ?? make()
        #if os(iOS)
        view.overrideUserInterfaceStyle = request.dark ? .dark : .light
        #else
        view.appearance = NSAppearance(named: request.dark ? .darkAqua : .aqua)
        #endif
        let limit = Task {
            try await Task.sleep(for: .seconds(10))
            finish(false)
        }
        let ready = await withCheckedContinuation { continuation in
            loaded = continuation
            view.load(Self.quiet(request.page), mimeType: "text/html", characterEncodingName: "utf-8", baseURL: URL(string: "about:blank")!)
        }
        limit.cancel()
        guard ready else { leave(); return nil }
        let configuration = WKSnapshotConfiguration()
        configuration.rect = CGRect(origin: .zero, size: Self.size)
        configuration.snapshotWidth = 400
        #if os(iOS)
        return try? await view.takeSnapshot(configuration: configuration).cgImage
        #else
        return try? await view.takeSnapshot(configuration: configuration).cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
    }

    /// The page with a rule before everything in it: only what it brings itself is shown.
    static func quiet(_ page: Data) -> Data {
        let rule = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:\">"
        guard let head = page.range(of: Data("<head>".utf8), in: 0..<min(page.count, 4_096)) else { return Data(rule.utf8) + page }
        return page[..<head.upperBound] + Data(rule.utf8) + page[head.upperBound...]
    }

    private func make() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        let made = WKWebView(frame: CGRect(origin: .zero, size: Self.size), configuration: configuration)
        made.navigationDelegate = self
        #if os(iOS)
        // Only a view in a window is drawn: this one is behind everything.
        made.isUserInteractionEnabled = false
        made.accessibilityElementsHidden = true
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.insertSubview(made, at: 0)
        #endif
        view = made
        return made
    }

    private func leave() {
        view?.navigationDelegate = nil
        view?.removeFromSuperview()
        view = nil
    }

    private func finish(_ ready: Bool) {
        loaded?.resume(returning: ready)
        loaded = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(true) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { finish(false) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { finish(false) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(false) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url?.scheme == "about" && action.navigationType == .other ? .allow : .cancel
    }
}

/// The upper part of a Space's card.
struct WorkspaceSpaceThumb: View {
    let space: WorkspaceClient.SavedSpace
    let client: WorkspaceClient
    let iconOnly: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var picture: (key: String, image: CGImage)?

    var body: some View {
        let live = !iconOnly && !space.missing && space.entryPath != nil
        let key = WorkspaceSpacePictures.key(space, client: client, dark: scheme == .dark)
        (live ? Color.white : Theme.surface).aspectRatio(1.6, contentMode: .fit)
            .overlay {
                if live {
                    if let image = picture?.key == key ? picture?.image : WorkspaceSpacePictures.shared.kept(key) {
                        Image(decorative: image, scale: 1).resizable().interpolation(.high)
                    }
                } else if space.missing { GlyphIcon("warning", size: 36) }
                else if let mark = space.row.spaceIcon { WorkspaceSpaceIcon(client: client, artwork: mark, size: 56, fallback: 36) }
                else { GlyphIcon("globe", size: 36) }
            }
            .foregroundStyle(Theme.workspaceSecondary).clipped().accessibilityHidden(true)
            .task(id: live ? key : nil) {
                guard live, picture?.key != key else { return }
                do {
                    if let image = try await WorkspaceSpacePictures.shared.picture(of: space, client: client, dark: scheme == .dark), !Task.isCancelled {
                        picture = (key, image)
                    }
                } catch {
                    if !Task.isCancelled { Log.workspace.warning("Space page not drawn: \(error.localizedDescription, privacy: .private)") }
                }
            }
    }
}

/// A Space's own icon; nothing while it's read, the globe where it can't be.
struct WorkspaceSpaceIcon: View {
    let client: WorkspaceClient
    let artwork: WorkspaceClient.Artwork
    let size: CGFloat
    let fallback: CGFloat
    @State private var loaded: (mark: WorkspaceClient.Artwork, image: CGImage?)?

    var body: some View {
        Group {
            if let loaded, loaded.mark == artwork {
                if let image = loaded.image { Image(decorative: image, scale: 1).resizable().scaledToFit() }
                else { GlyphIcon("globe", size: fallback) }
            } else { Color.clear }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
        .task(id: artwork) {
            guard loaded?.mark != artwork else { return }
            let image = try? await client.spaceIcon(artwork)
            if !Task.isCancelled { loaded = (artwork, image) }
        }
    }
}

/// A file's picture in its row, or its icon.
struct LibraryFileThumb: View {
    let row: WorkspaceClient.Collection.Row
    let client: WorkspaceClient
    @State private var picture: (key: String, image: Image)?
    private static let kept = NSCache<NSString, Kept>()

    private final class Kept {
        let image: Image
        init(_ image: Image) { self.image = image }
    }

    private var key: String? {
        guard let file = row.libraryFile, file.category == "images", !file.missing, let path = file.path, let size = file.size, size <= 2 * 1024 * 1024 else { return nil }
        return [client.connection, String(client.epoch), path, file.sha256 ?? "", JSNumber.text(file.modified ?? 0)].joined(separator: "|")
    }

    var body: some View {
        let key = key, shown = key.flatMap { key in picture?.key == key ? picture?.image : Self.kept.object(forKey: key as NSString)?.image }
        Group {
            if let shown { shown.resizable().interpolation(.high).scaledToFill().frame(width: 48, height: 48).clipped() }
            else { GlyphIcon(row.missing ? "warning" : WorkspaceFile.glyph(row.document ?? row.title), size: 24) }
        }
        .foregroundStyle(Theme.workspaceSecondary).frame(width: 48, height: 48)
        .background(Theme.surface).clipShape(RoundedRectangle(cornerRadius: 10)).accessibilityHidden(true)
        .task(id: key) {
            guard let key, let path = row.document, picture?.key != key, Self.kept.object(forKey: key as NSString) == nil else { return }
            guard let size = row.libraryFile?.size, size > 0, let data = try? await client.filePart(path, from: 0, count: Int(size)).data, !Task.isCancelled,
                  let image = await Image.small(data, side: 144), !Task.isCancelled else { return }
            Self.kept.setObject(Kept(image), forKey: key as NSString)
            picture = (key, image)
        }
    }
}

extension Image {
    /// A picture no larger than its place needs, made off the main thread. A drawing (SVG) stays one.
    static func small(_ data: Data, side: Int) async -> Image? {
        let made = await Task.detached(priority: .utility) { () -> CGImage? in
            guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
            return CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                                                   kCGImageSourceThumbnailMaxPixelSize: side * 2] as CFDictionary)
        }.value
        if let made { return Image(decorative: made, scale: 1) }
        #if os(macOS)
        return NSImage(data: data).flatMap { $0.isValid && $0.size.width > 0 ? Image(nsImage: $0) : nil }
        #else
        return nil
        #endif
    }
}
