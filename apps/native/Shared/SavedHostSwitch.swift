import SwiftUI
import WebKit

extension AppModel {
    var switchingSession: WorkspaceSession? {
        #if os(macOS)
        if let mainWorkspace, nativeMainHost?.id == mainWorkspace.host.id { return mainWorkspace }
        #endif
        return preview
    }

    func selectSavedHost(_ target: HostRecord) {
        guard Self.nativeHostSwitch, let source = store.selected, source.id != target.id,
              source.kind == .remote || source.kind == .thisMac else {
            store.select(target.id)
            if sheet == .hosts { sheet = nil }
            return
        }
        guard hostSwitch == nil else { return }
        SavedHostSwitch(from: source, to: target, in: self).start(in: self)
    }
}

struct SavedHostSwitch {
    enum Warning { case drafts, unchecked, pending, changed }
    private enum PageAction: String { case inspect, leave, resume }
    private enum PageResult: String { case ready, draft, pending, released, resumed, unsupported }

    let id = UUID().uuidString
    private let source: HostRecord
    private let target: HostRecord
    private let page: WKWebView?
    private let url: URL?
    private let session: WorkspaceSession?
    private let revision: Int?
    let inPicker: Bool
    let name: String
    private(set) var warning: Warning?

    init(from source: HostRecord, to target: HostRecord, in model: AppModel) {
        self.source = source
        self.target = target
        page = model.webView
        url = page?.url
        session = model.switchingSession
        revision = session?.draftRevision
        inPicker = model.sheet == .hosts
        let duplicate = model.store.visible.contains { $0.id != target.id && $0.name == target.name }
        name = duplicate ? "\(target.name) (\(target.address))" : target.name
    }

    var canConfirm: Bool { warning == .drafts || warning == .unchecked }

    func start(in model: AppModel) {
        guard model.hostSwitch == nil || model.hostSwitch?.id == id else { return }
        var request = self
        request.warning = nil
        model.hostSwitch = request
        Task { await proceed(in: model) }
    }

    private func current(_ model: AppModel) -> Bool {
        guard !Task.isCancelled, model.hostSwitch?.id == id, model.sheet == (inPicker ? .hosts : nil),
              model.store.selected == source, model.store.visible.contains(target),
              model.switchingSession === session, session?.matches(source) != false, session?.draftRevision == revision,
              session?.holdsHostSwitch != true, model.filesInFlight == 0, model.popup == nil,
              model.keptViewer == nil, model.download == nil, !model.fullControl, model.webView === page else { return false }
        #if os(macOS)
        guard !model.switchingWorkspace, !NSApp.windows.contains(where: {
            $0.attachedSheet != nil && ($0.identifier?.rawValue.hasPrefix("native-workspace") == true ||
                !inPicker && $0.identifier?.rawValue.hasPrefix("main") == true)
        }) else { return false }
        #else
        guard !model.previewPresented, !model.nativeViewer else { return false }
        #endif
        guard let page else { return true }
        return page.configuration.websiteDataStore === WebsiteData.store(for: source.id) && page.url == url &&
            page.microphoneCaptureState == .none && page.cameraCaptureState == .none
    }

    private func call(_ action: PageAction, on page: WKWebView) async throws -> PageResult {
        let value = try await page.callAsyncJavaScript("""
            return typeof window.openoxHostSwitch === 'function' ? window.openoxHostSwitch(action, id) : 'unsupported'
            """, arguments: ["action": action.rawValue, "id": id], in: nil, contentWorld: .page)
        guard let word = value as? String, let result = PageResult(rawValue: word) else { throw WorkspaceClient.Issue.incompatible }
        return result
    }

    private func review(in model: AppModel) async throws -> Warning? {
        guard let page else { return session?.hasUnsentWork == true && !canConfirm ? .drafts : nil }
        guard let url, source.owns(url), ["/", "/index.html"].contains(url.path), url.query == nil,
              !page.isLoading, model.navigation == nil else {
            guard (page.navigationDelegate as? WorkspaceCoordinator)?.paint?.state == .delayed else { return .pending }
            return warning == .unchecked ? nil : .unchecked
        }
        if warning != .drafts {
            let result = try await call(.inspect, on: page)
            guard current(model), !page.isLoading, model.navigation == nil else { return .changed }
            if result == .unsupported { return warning == .unchecked ? nil : .unchecked }
            guard warning == nil else { return .changed }
            guard result == .ready || result == .draft else { return .pending }
            if result == .draft || session?.hasUnsentWork == true { return .drafts }
        }
        guard try await call(.leave, on: page) == .released else { return .pending }
        guard current(model), !page.isLoading, model.navigation == nil else {
            guard try await call(.resume, on: page) == .resumed else { throw WorkspaceClient.Issue.incompatible }
            return .changed
        }
        return nil
    }

    private func proceed(in model: AppModel) async {
        let issue: Warning?
        do {
            issue = current(model) ? try await review(in: model) : .pending
        } catch {
            issue = .changed
        }
        guard model.hostSwitch?.id == id else { return }
        guard issue == nil, current(model) else { model.hostSwitch?.warning = issue ?? .changed; return }
        model.hostSwitch = nil
        model.store.select(target.id)
        if inPicker { model.sheet = nil }
    }
}

struct HostSwitchAlert: ViewModifier {
    @Environment(AppModel.self) private var model
    let inPicker: Bool

    func body(content: Content) -> some View {
        let request = model.hostSwitch.flatMap { $0.inPicker == inPicker && $0.warning != nil ? $0 : nil }
        let title = request?.canConfirm == true ? String(localized: "Drafts may be lost") : String(localized: "Can’t switch Hosts yet")
        content.alert(title, isPresented: Binding(get: { request != nil }, set: { showing in
            if !showing, model.hostSwitch?.id == request?.id, model.hostSwitch?.warning == request?.warning { model.hostSwitch = nil }
        }), presenting: request) { item in
            if item.canConfirm {
                Button(String(localized: "Stay here"), role: .cancel) {}
                    .accessibilityIdentifier("hosts.switch-stay")
                Button(String(localized: "Switch anyway"), role: .destructive) { item.start(in: model) }
                    .accessibilityIdentifier("hosts.switch-leave")
            } else {
                Button(String(localized: "OK"), role: .cancel) {}
                    .accessibilityIdentifier("hosts.switch-close")
            }
        } message: { item in
            switch item.warning {
            case .drafts: Text(String(localized: "Switch to \(item.name)? Unsent text, quotes and file selections won’t move with you."))
            case .unchecked: Text(String(localized: "Switch to \(item.name)? This page can’t check for unfinished drafts or uploads."))
            case .pending: Text(String(localized: "Finish edits and uploads, check pending messages and close open dialogs before switching."))
            case .changed, nil: Text(String(localized: "Couldn’t verify the current workspace. Try switching again."))
            }
        }
    }
}
