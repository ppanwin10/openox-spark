import Observation
import OSLog
import SwiftUI
import WebKit
#if os(macOS)
import AppKit
#endif

struct NavigationRequest: Equatable, Sendable {
    let id = UUID()
    let hostID: UUID
    let url: URL
}

enum AddMode: String, Identifiable, Sendable {
    case scan, paste, manual, photo
    var id: String { rawValue }
}

enum AppSheet: Identifiable, Equatable {
    case add(AddMode)
    case hosts
    #if os(iOS)
    /// Decision 0082: choosing a model for This iPhone, and the "Set up a computer" guide.
    case phoneModel, phoneSetup
    /// Decision 0083 (part 2): This iPhone joining a computer (the flow is CombineCenter's).
    case combine
    /// Decision 0083 (part 3a): leaving a computer, asked from its page (Settings › Host and connections).
    case leave(UUID)
    /// Decision 0085: choosing a model for the away chat, asked from a computer's page.
    case awayModel(UUID)
    #endif
    #if os(macOS)
    /// Decision 0080: "Keep OpenOx running?" when the Mac app first starts its Host.
    case keepRunning
    #endif

    var id: String {
        switch self {
        case .add(let mode): "add-\(mode.rawValue)"
        case .hosts: "hosts"
        #if os(iOS)
        case .phoneModel: "phone-model"
        case .phoneSetup: "phone-setup"
        case .combine: "combine"
        case .leave(let id): "leave-\(id.uuidString)"
        case .awayModel(let id): "away-model-\(id.uuidString)"
        #endif
        #if os(macOS)
        case .keepRunning: "keep-running"
        #endif
        }
    }
}

struct DownloadedFile: Identifiable {
    let id = UUID()
    let directory: URL
    let file: URL
    var host: HostRecord?

    func belongs(to selected: HostRecord?) -> Bool {
        guard let host, let selected else { return false }
        return host.sameWorkspace(as: selected)
    }

    func discard() {
        do { try FileManager.default.removeItem(at: directory) }
        catch { Log.workspace.warning("finished download cleanup failed code=\((error as NSError).code)") }
    }
}

struct Banner: Identifiable, Equatable {
    let id = UUID()
    let text: String
    var reveal: URL?
    /// About more than two lines' worth (a Chinese character counts as two): it stays up longer to be read.
    var long: Bool { text.unicodeScalars.reduce(0) { $0 + ($1.value >= 0x2E80 ? 2 : 1) } > 64 }
}

@Observable
final class AppModel {
    static let shared = AppModel()

    let store = HostStore()
    static let nativeWorkspace = (Bundle.main.object(forInfoDictionaryKey: "OXNativeWorkspace") as? String)?.uppercased() == "YES"
    #if os(iOS)
    static let nativeOnly = false
    #endif
    static let nativeWorkspaceLanguage = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeWorkspaceLanguage") as? String)?.uppercased() == "YES"
    static let nativeSettingsSupport = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeSettingsSupport") as? String)?.uppercased() == "YES"
    static let nativeAccessSettings = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeAccessSettings") as? String)?.uppercased() == "YES"
    static let nativeRichContent = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeRichContent") as? String)?.uppercased() == "YES"
    static let nativeFilePlayback = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeFilePlayback") as? String)?.uppercased() == "YES"
    static let nativeSavedChat = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeSavedChat") as? String)?.uppercased() == "YES"
    static let nativeChatUpdates = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeChatUpdates") as? String)?.uppercased() == "YES"
    static let nativeHostSwitch = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeHostSwitch") as? String)?.uppercased() == "YES"
    /// A way to another computer stands beside the chats only where there is one; the app's menu always has it.
    var offersHosts: Bool { Self.nativeHostSwitch && store.visible.count > 1 }
    static let nativeDiscovery = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeDiscovery") as? String)?.uppercased() == "YES"
    static let nativeGoals = nativeWorkspace && (Bundle.main.object(forInfoDictionaryKey: "OXNativeGoals") as? String)?.uppercased() == "YES"
    var hostSwitch: SavedHostSwitch?
    var preview: WorkspaceSession?
    #if os(iOS)
    var previewPresented = false
    #else
    @ObservationIgnored var showPreviewWindow: (() -> Void)?
    #endif
    var previewHost: HostRecord? {
        guard Self.nativeWorkspace, !fullControl, let host = store.selected,
              host.kind == .thisMac && !Self.nativeOnly || (host.kind == .remote && host.connectionID != nil) else { return nil }
        return host
    }

    func preparePreview() {
        guard !Self.nativeOnly, let host = previewHost else { preview = nil; return }
        if preview?.matches(host) != true || preview?.expired == true { preview = WorkspaceSession(host: host) }
    }

    func showPreview() {
        guard !Self.nativeOnly, previewHost != nil, sheet == nil, popup == nil, keptViewer == nil, filesInFlight == 0 else { return }
        #if os(macOS)
        if let host = nativeMainHost {
            Task {
                guard nativeMainHost?.id == host.id else { return }
                await chooseNativeMain(true, remember: false)
            }
            return
        }
        #endif
        preparePreview()
        #if os(iOS)
        previewPresented = true
        #else
        showPreviewWindow?()
        #endif
    }

    var sheet: AppSheet? {
        didSet { if oldValue != sheet { hostSwitch = nil } }
    }
    var navigation: NavigationRequest?
    private var downloads: [DownloadedFile] = []
    var download: DownloadedFile? { downloads.first }

    func receivedDownload(_ file: DownloadedFile) {
        guard file.belongs(to: store.selected) else { file.discard(); return }
        downloads.append(file)
    }

    func finishDownload() {
        guard let download else { return }
        downloads.removeFirst()
        download.discard()
    }

    var popup: Popup?
    var banner: Banner?
    /// Decision 0107 (2d-2): a Space page kept on this device, in the app's own viewer.
    var keptViewer: KeptViewer?
    #if os(iOS)
    @ObservationIgnored var afterKeptDismissal: (() -> Void)?
    var dismissingPreviewForSpace: NavigationRequest?

    var presentedKeptViewer: KeptViewer? {
        get { dismissingPreviewForSpace != nil && keptViewer?.portable == true ? nil : keptViewer }
        set { keptViewer = newValue }
    }

    func finishPreviewDismissal() {
        guard let request = dismissingPreviewForSpace else { return }
        defer { dismissingPreviewForSpace = nil }
        guard let viewer = keptViewer, viewer.portable else { return }
        guard !previewPresented, let host = previewHost, host.id == request.hostID, viewer.hostID == host.id,
              preview?.matches(host) == true, preview?.expired == false, let page = viewer.workspace,
              webView === page, page.url == request.url, navigation == nil || navigation == request,
              sheet == nil, popup == nil, download == nil, !nativeViewer, filesInFlight == 0 else {
            viewer.close(.closed)
            return
        }
    }
    #endif
    /// A pairing link opened from outside the app (0051); the add sheet takes it like a pasted link.
    var pendingLink: String?
    /// Decision 0055: the workspace shows full-screen control of a computer, so the iPhone app hides its status bar and may turn to landscape.
    var fullControl = false
    #if os(iOS)
    var nativeViewer = false
    var landscapeAllowed: Bool { fullControl || nativeViewer }
    #endif
    /// Decision 0056: the workspace's app shell draws its own glass header and keeps clear of the status bar, so the page reaches the screen's edges.
    var edgeToEdge = false
    @ObservationIgnored weak var webView: WKWebView?
    /// Decision 0081: file pickers open, or picks being kept, in the workspace; the app doesn't swap the saved page for the live workspace meanwhile.
    @ObservationIgnored var filesInFlight = 0
    /// Decision 0301: whether someone speaks into the workspace's page, which waits for that too.
    @ObservationIgnored var hearing: () -> Bool = { false }
    /// Decision 0294: pickers on screen (the camera among them).
    @ObservationIgnored var picking = 0
    /// Something the person has open over the workspace's page would go, or be in the way, if that page opened again now.
    var pageHeld: Bool { picking > 0 || keptViewer != nil }
    var blocksSignOut: Bool {
        store.selected?.permissionCheck != nil || filesInFlight != 0 || popup != nil || hostSwitch != nil ||
            keptViewer != nil || navigation != nil || download != nil || fullControl || pendingLink != nil
    }
    #if os(macOS)
    /// Decision 0063: the workspace's app shell asks that the app itself not zoom (a trackpad pinch, smart zoom, View › Zoom); each new page lets it zoom again.
    var appZoom = true
    static let workspaceChrome = (Bundle.main.object(forInfoDictionaryKey: "OXMacWorkspaceChrome") as? String)?.uppercased() == "YES"
    static let macNativeMain = nativeWorkspace && workspaceChrome &&
        (Bundle.main.object(forInfoDictionaryKey: "OXMacNativeMain") as? String)?.uppercased() == "YES"
    /// Decision 0313: this window is the app's only one; what it doesn't draw itself is the Host's page inside it.
    static let nativeOnly = macNativeMain && (Bundle.main.object(forInfoDictionaryKey: "OXMacNativeOnly") as? String)?.uppercased() == "YES"
    private enum Presentation { case full, preview, native }
    private var presentation: (host: UUID, mode: Presentation)?
    private(set) var mainWorkspace: WorkspaceSession? {
        didSet { if oldValue !== mainWorkspace { oldValue?.inside.drop() } }
    }
    private(set) var switchingWorkspace = false
    private(set) var nativeReload = 0
    var nativeMainHost: HostRecord? {
        guard Self.macNativeMain, let host = store.selected, host.kind == .thisMac, host.origin == localHost.origin else { return nil }
        return host
    }
    var usesNativeMain: Bool {
        guard let host = nativeMainHost else { return false }
        if Self.nativeOnly { return true }
        if let presentation, presentation.host == host.id { return presentation.mode != .full }
        return host.nativeMainConnection != nil
    }
    var releasedFullWorkspace: Bool {
        usesNativeMain && webView == nil && presentation?.host == nativeMainHost?.id && presentation?.mode != .full
    }
    var workspaceTheme: (host: UUID, scheme: ColorScheme?)?
    var desktopWorkspace: UUID?
    var compactTitle: Bool {
        Self.workspaceChrome && store.visible.count == 1 && store.selected?.kind == .thisMac && (usesNativeMain || store.selectedID == desktopWorkspace)
    }
    let localHost = LocalHost()
    var consoleURL: URL?
    @ObservationIgnored var showMainWindow: (() -> Void)?
    @ObservationIgnored var openConsoleWindow: (() -> Void)?
    @ObservationIgnored weak var consoleWebView: WKWebView?
    #endif

    func pendingNavigation(for host: HostRecord) -> NavigationRequest? {
        guard let navigation, navigation.hostID == host.id else { return nil }
        return navigation
    }

    func takeNavigation(for host: HostRecord) -> NavigationRequest? {
        guard let request = pendingNavigation(for: host) else { return nil }
        navigation = nil
        return request
    }

    func finishNavigation(_ id: UUID) {
        if navigation?.id == id { navigation = nil }
    }

    func open(_ url: URL, in host: HostRecord) {
        #if os(macOS)
        if Self.macNativeMain && host.kind == .thisMac {
            guard host.origin == localHost.origin, host.owns(url) else { show(HostProbeError.wrongHost.localizedDescription); return }
            if Self.nativeOnly {
                store.select(host.id)
                if mainWorkspace?.matches(host) != true { mainWorkspace = WorkspaceSession(host: host) }
                mainWorkspace?.visit(String((url.fragment() ?? "").drop { $0 == "/" }))
                return
            }
            if usesNativeMain && !canLeaveMain { show(switchBlocked); return }
            presentation = (host.id, .full)
        }
        #endif
        store.select(host.id)
        navigation = NavigationRequest(hostID: host.id, url: url)
    }

    @discardableResult
    func add(_ invitation: Invitation) async throws -> HostRecord {
        #if os(macOS)
        if invitation.origin == localHost.origin {
            let record = localHost.record(in: store)
            store.select(record.id)
            return record
        }
        #endif
        let session = try await HostProbe.session(origin: invitation.origin, connectionID: invitation.connectionID,
                                                  caFingerprint: invitation.caFingerprint)
        let record = store.upsert(origin: invitation.origin, name: session.host.id, kind: .remote,
                                  connectionID: session.host.connectionId, caFingerprint: invitation.caFingerprint)
        open(invitation.pairingURL, in: record)
        #if os(iOS)
        // Decision 0083 (part 2): once it's paired, This iPhone's data is offered to it.
        CombineCenter.shared.watchPairing(record)
        #endif
        return record
    }

    func remove(_ host: HostRecord) async {
        #if os(iOS)
        // Decision 0085: its away space goes with it.
        await AwayCenter.shared.forget(host)
        #endif
        #if os(macOS)
        if mainWorkspace?.host.id == host.id { mainWorkspace = nil }
        if presentation?.host == host.id { presentation = nil }
        #endif
        let data = WebsiteData.store(for: host.id)
        await data.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        store.remove(host.id)
        // Decision 0081: the Host's saved page and the files waiting to be sent to it go with its storage.
        OfflineShell.remove(host.id)
        OfflineQueue.remove(host.id)
        if navigation?.hostID == host.id { navigation = nil }
        try? await Task.sleep(for: .milliseconds(400))
        await WebsiteData.remove(host.id)
    }

    func show(_ text: String, reveal: URL? = nil) {
        let banner = Banner(text: text, reveal: reveal)
        self.banner = banner
        Task {
            try? await Task.sleep(for: .seconds(banner.long ? 10 : 6))
            if self.banner?.id == banner.id { self.banner = nil }
        }
    }

    func reload() {
        #if os(macOS)
        if usesNativeMain {
            if let inside = mainWorkspace?.inside, inside.path != nil { inside.renew(); return }
            guard canLeaveMain else { show(switchBlocked); return }
            nativeReload += 1
            return
        }
        #endif
        webView?.reload()
    }

    func openLink(_ url: URL) {
        pendingLink = url.absoluteString
        #if os(macOS)
        showMainWindow?()
        #endif
        sheet = .add(.paste)
    }

    #if os(macOS)
    private var switchBlocked: String {
        String(localized: "Finish any edits or tasks and close open dialogs before switching workspaces.")
    }

    private func saveMainChoice(_ connection: String?, for host: HostRecord) {
        do { try store.rememberNativeMain(connection, for: host.id) }
        catch {
            presentation = (host.id, connection == nil ? .full : .preview)
            show(String(localized: "Couldn’t save your workspace choice. It will only apply until you quit the app."))
        }
    }

    private var canSwitchWorkspace: Bool {
        sheet == nil && hostSwitch == nil && mainWorkspace?.editingFeed == nil && mainWorkspace?.feedAttempt == nil && mainWorkspace?.sideEditor == nil &&
            mainWorkspace?.generationDecision == nil && mainWorkspace?.goalReview == nil && popup == nil && keptViewer == nil &&
            filesInFlight == 0 && !fullControl && navigation == nil
    }

    private var canLeaveMain: Bool {
        canSwitchWorkspace && mainWorkspace?.sending != true && mainWorkspace?.saving != true && mainWorkspace?.settingsPresented != true && mainWorkspace?.skillsPresented != true &&
            !NSApp.windows.contains { $0.identifier?.rawValue.hasPrefix("main") == true && $0.attachedSheet != nil }
    }

    private func canRelease(_ view: WKWebView, at url: URL, for host: HostRecord) -> Bool {
        canSwitchWorkspace && nativeMainHost?.id == host.id && !usesNativeMain && webView === view &&
            view.configuration.websiteDataStore === WebsiteData.store(for: host.id) && view.url == url && host.owns(url) &&
            ["/", "/index.html"].contains(url.path) && url.query == nil && !view.isLoading && view.window?.attachedSheet == nil &&
            view.microphoneCaptureState == .none && view.cameraCaptureState == .none
    }

    func chooseNativeMain(_ on: Bool, remember: Bool = true) async {
        guard let host = nativeMainHost, on != usesNativeMain, !switchingWorkspace else { return }
        if !on {
            guard canLeaveMain else { show(switchBlocked); return }
            if let session = mainWorkspace, session.matches(host), session.index != nil {
                session.openFull(session.page?.path ?? session.fullPath)
            } else {
                presentation = (host.id, .full)
            }
            if remember && !usesNativeMain { saveMainChoice(nil, for: host) }
            return
        }
        guard let page = webView, let url = page.url, canRelease(page, at: url, for: host) else { show(switchBlocked); return }
        switchingWorkspace = true
        defer { switchingWorkspace = false }
        do {
            let released = try await page.evaluateJavaScript("window.openoxReleaseWorkspace?.(true, 'chat-v1') ?? null")
            if released as? Bool == false {
                show(String(localized: "Return to a chat and finish any drafts, tasks or pending confirmations before switching."))
                return
            }
            guard released is String || released as? Bool == true else { throw WorkspaceClient.Issue.incompatible }
            guard !Task.isCancelled, canRelease(page, at: url, for: host) else {
                _ = try await page.evaluateJavaScript("window.openoxReleaseWorkspace?.(false)")
                show(switchBlocked)
                return
            }
            var entry: WorkspaceClient.ChatEntry?
            if let text = released as? String {
                guard let chat = WorkspaceClient.ChatEntry(text) else {
                    _ = try await page.evaluateJavaScript("window.openoxReleaseWorkspace?.(false)")
                    throw WorkspaceClient.Issue.incompatible
                }
                entry = chat
            }
            if mainWorkspace?.matches(host) != true || mainWorkspace?.expired == true || mainWorkspace?.releasedChat != nil {
                let session = WorkspaceSession(host: host)
                session.releasedChat = entry
                mainWorkspace = session
            }
            presentation = (host.id, remember ? .native : .preview)
        } catch {
            show(String(localized: "Couldn’t check this page. Keep using the full workspace."))
        }
    }

    func prepareMainWorkspace(for host: HostRecord) {
        guard usesNativeMain, nativeMainHost?.id == host.id else { return }
        if let session = mainWorkspace, session.matches(host), !session.expired { session.parkMainWorkspace() }
        else { mainWorkspace = WorkspaceSession(host: host) }
    }

    func rememberMainWorkspace(_ session: WorkspaceSession) {
        guard session === mainWorkspace, usesNativeMain, let host = nativeMainHost, session.matches(host),
              presentation?.host == host.id, presentation?.mode == .native, let client = session.client,
              host.nativeMainConnection != client.connection else { return }
        saveMainChoice(client.connection, for: host)
    }

    func showFullWorkspace(at url: URL? = nil) {
        guard usesNativeMain, let host = nativeMainHost, canSwitchWorkspace, mainWorkspace?.sending != true,
              mainWorkspace?.saving != true else { show(switchBlocked); return }
        if let url {
            guard host.owns(url) else { show(HostProbeError.wrongHost.localizedDescription); return }
            navigation = NavigationRequest(hostID: host.id, url: url)
        }
        presentation = (host.id, .full)
    }

    /// Decision 0313: the link by which a Host signs this Mac in, from its console or its own start. The window comes with it; what it shows stays.
    func enter(with link: URL) {
        let host = localHost.record(in: store)
        store.select(host.id)
        Task {
            do {
                try await localHost.redeem(link, for: host)
                nativeReload += 1
            } catch { show(error.localizedDescription) }
        }
    }

    func handleIncoming(_ url: URL) {
        #if DEBUG
        if handleDebug(url) { return }
        #endif
        if url.scheme == "openox-agent", url.host() == "pair" { openLink(url); return }
        let prefix = "openox-agent://open/"
        guard url.absoluteString.hasPrefix(prefix), let target = URL(string: String(url.absoluteString.dropFirst(prefix.count))) else { return }
        localHost.receive(target, model: self)
    }

    func showConsole(_ url: URL) {
        consoleURL = url
        openConsoleWindow?()
    }

    /// Decision 0080: "Keep OpenOx running?" over the main window, once any other sheet there has closed.
    func showKeepRunning() {
        Task {
            while sheet != nil || popup != nil { try? await Task.sleep(for: .seconds(1)) }
            sheet = .keepRunning
        }
    }

    enum HostConsoleTarget { case computerPage, console(URL) }

    /// Decision 0054: with the Computer page, Host Console… and Pair a Phone… open it in the workspace on This Mac. The console window stays the way in
    /// while this app isn't signed in to that workspace.
    func hostConsoleTarget(_ action: String) async throws -> HostConsoleTarget {
        if localHost.computerPage {
            let record = localHost.record(in: store)
            if await localHost.signedIn(record) {
                open(localHost.computerPageURL(pairing: action == "pair"), in: record)
                return .computerPage
            }
        }
        return .console(try await localHost.consoleLink(action))
    }
    #endif
}
