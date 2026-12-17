import Observation
import SwiftUI
import WebKit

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
    var preview: WorkspaceSession?
    #if os(iOS)
    var previewPresented = false
    #else
    @ObservationIgnored var showPreviewWindow: (() -> Void)?
    #endif
    var previewHost: HostRecord? {
        guard Self.nativeWorkspace, !fullControl, let host = store.selected,
              host.kind == .thisMac || (host.kind == .remote && host.connectionID != nil) else { return nil }
        return host
    }

    func preparePreview() {
        guard let host = previewHost else { preview = nil; return }
        if preview?.matches(host) != true || preview?.expired == true { preview = WorkspaceSession(host: host) }
    }

    func showPreview() {
        guard previewHost != nil, sheet == nil, popup == nil, keptViewer == nil, filesInFlight == 0 else { return }
        preparePreview()
        #if os(iOS)
        previewPresented = true
        #else
        showPreviewWindow?()
        #endif
    }

    var sheet: AppSheet?
    var navigation: NavigationRequest?
    var download: DownloadedFile?
    var popup: Popup?
    var banner: Banner?
    /// Decision 0107 (2d-2): a Space page kept on this device, in the app's own viewer.
    var keptViewer: KeptViewer?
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
    #if os(macOS)
    /// Decision 0063: the workspace's app shell asks that the app itself not zoom (a trackpad pinch, smart zoom, View › Zoom); each new page lets it zoom again.
    var appZoom = true
    static let workspaceChrome = (Bundle.main.object(forInfoDictionaryKey: "OXMacWorkspaceChrome") as? String)?.uppercased() == "YES"
    var workspaceTheme: (host: UUID, scheme: ColorScheme?)?
    var desktopWorkspace: UUID?
    var compactTitle: Bool {
        Self.workspaceChrome && store.visible.count == 1 && store.selected?.kind == .thisMac && store.selectedID == desktopWorkspace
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
