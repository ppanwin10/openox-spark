import OSLog
import SwiftUI
import WebKit

struct RootView: View {
    @Environment(AppModel.self) private var model
    #if os(iOS)
    @Environment(\.scenePhase) private var scenePhase
    #endif

    var body: some View {
        @Bindable var model = model
        ZStack(alignment: .top) {
            (model.fullControl ? Color.black : Color.workspaceBackground).ignoresSafeArea()
            if let host = model.store.selected {
                WorkspaceView(host: host).id(host.id)
            } else {
                WelcomeView()
            }
            if let banner = model.banner { BannerView(banner: banner).padding(.top, 12) }
        }
        .sheet(item: $model.sheet) { sheet in
            switch sheet {
            case .add(let mode): AddHostView(mode: mode)
            case .hosts: HostsView()
            #if os(iOS)
            case .phoneModel: PhoneModelView()
            case .phoneSetup: SetUpComputerView { model.sheet = .add(.scan) }
            case .combine: if let flow = CombineCenter.shared.flow { CombineSheet(flow: flow) }
            case .leave(let id): if let host = model.store.hosts.first(where: { $0.id == id }) { LeaveView(host: host) }
            case .awayModel(let id): PhoneModelView(away: id)
            #endif
            #if os(macOS)
            case .keepRunning: KeepRunningView()
            #endif
            }
        }
        .sheet(item: $model.popup) { PopupSheet(popup: $0) }
        #if os(iOS)
        .sheet(item: $model.download) { DownloadSheet(file: $0) }
        // Decision 0085: the away chat, over its computer's workspace.
        .fullScreenCover(item: Binding(get: { AwayCenter.shared.shown }, set: { AwayCenter.shared.shown = $0 })) { AwayChatView(shown: $0) }
        // Decision 0083 (part 2): a copy that didn't finish, a pairing still watched, the backup's end and Undo on the computer, at launch and on return.
        .task { await CombineCenter.shared.activated(); AwayCenter.shared.checkAll() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { await CombineCenter.shared.activated() }
            // Decision 0085 (14b): an away chat goes to its computer if it's back.
            AwayCenter.shared.checkAll()
        }
        #endif
    }
}

struct WorkspaceView: View {
    enum Phase: Equatable {
        case checking(String?)
        case ready(NavigationRequest)
        /// Decision 0081: the Host's saved page in place of "Can't reach", with what that would have said should the page be gone.
        case offline(ReachProblem?, String)
        case failed(String)
        case unreachable(ReachProblem)
        #if os(macOS)
        case local(LocalHostProblem)
        #endif
    }

    let host: HostRecord
    @Environment(AppModel.self) private var model
    @State private var phase = Phase.checking(nil)
    @State private var attempt = 0
    /// While offline: bumped to check the Host again at once (the page's Try again, a navigation held on it, or a link for this Host).
    @State private var recheck = 0
    @State private var checkNow = false
    /// The check at once comes from the page's own Try again, which it offers only once its picks are settled.
    @State private var pageAsked = false

    var body: some View {
        ZStack {
            (model.fullControl ? Color.black : Color.workspaceBackground).ignoresSafeArea()
            switch phase {
            case .checking(let label):
                VStack(spacing: 14) {
                    ProgressView()
                    if let label { Text(label).font(.callout).foregroundStyle(Theme.secondaryText) }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("workspace.checking")
            case .ready(let start):
                WorkspaceWebView(host: host, start: start, failed: { error in
                    phase = unavailable(ReachProblem.from(error, origin: host.origin), reason: HostProbe.reachability(error))
                })
                    // Decision 0055: full-screen control reaches under the status bar and the Dynamic Island; the page pads its controls itself.
                    // Decision 0056: so does the app shell, whose glass header keeps clear of the status bar.
                    .ignoresSafeArea(edges: model.fullControl || model.edgeToEdge ? .all : .bottom)
                    .accessibilityIdentifier("workspace.web")
            case .offline(let problem, let reason):
                ZStack {
                    WorkspaceWebView(host: host, start: nil, offline: true, failed: { _ in
                        phase = problem.map { .unreachable($0) } ?? .failed(reason)
                    }, retry: { asked in checkNow = true; pageAsked = asked; recheck += 1 })
                        .accessibilityIdentifier("workspace.web")
                }
                .ignoresSafeArea(edges: model.fullControl || model.edgeToEdge ? .all : .bottom)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("workspace.offline")
            case .failed(let reason):
                MessageView(symbol: "wifi.exclamationmark", title: String(localized: "Can't reach \(host.name)"), message: reason) {
                    Button(String(localized: "Try Again")) { attempt += 1 }
                        .buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.retry")
                    awayButton
                    Button(String(localized: "Switch Host")) { model.sheet = .hosts }
                        .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.switch")
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("workspace.error")
            case .unreachable(let problem):
                ScrollView {
                    VStack(spacing: 16) {
                        Text(String(localized: "Can't reach \(host.name)"))
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(Theme.text)
                            .multilineTextAlignment(.center)
                        ReachFixView(problem: problem) { attempt += 1 }
                        awayButton
                        Button(String(localized: "Switch Host")) { model.sheet = .hosts }
                            .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.switch")
                    }
                    .frame(maxWidth: 440)
                    .padding(Theme.edge)
                    .frame(maxWidth: .infinity)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("workspace.error")
            #if os(macOS)
            case .local(let problem):
                LocalHostProblemView(problem: problem, retry: { attempt += 1 })
            #endif
            }
        }
        .task(id: attempt) { await prepare() }
        .task(id: offlineWatch) { await watchOffline() }
        .onChange(of: model.navigation) { _, navigation in
            if case .ready = phase { return }
            guard navigation?.hostID == host.id else { return }
            // While the saved page shows, the link waits for the live workspace, and the Host is checked at once.
            if case .offline = phase { checkNow = true; recheck += 1 } else { attempt += 1 }
        }
        #if os(macOS)
        .onChange(of: model.localHost.state) { _, state in
            guard host.kind == .thisMac else { return }
            if case .ready = phase {
                if state == .stopped { phase = .local(.stopped) }
            } else if case .local = phase, state == .starting || model.localHost.isRunning {
                attempt += 1
            }
        }
        .navigationTitle(host.name)
        #endif
    }

    /// Decision 0085: with no page to send from, the away chat opens from here (the switch on, a model here, and not waiting).
    @ViewBuilder private var awayButton: some View {
        #if os(iOS)
        if AwayCenter.enabled, host.kind == .remote, let away = model.store.hosts.first(where: { $0.id == host.id })?.away, away.on, away.waiting != true,
           AwayModel.resolve() != nil {
            Button(String(localized: "Chat on this iPhone")) { Task { await AwayCenter.shared.open(host.id) } }
                .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.away")
        }
        #endif
    }

    private func prepare() async {
        phase = .checking(nil)
        #if os(iOS)
        if host.kind == .thisIPhone {
            phase = .checking(String(localized: "Starting OpenOx on this iPhone…"))
            do {
                try await PhoneCore.shared.start()
                guard !Task.isCancelled else { return }
                phase = .ready(model.takeNavigation(for: host) ?? NavigationRequest(hostID: host.id, url: host.home))
            } catch {
                guard !Task.isCancelled else { return }
                phase = .failed(error.localizedDescription)
            }
            return
        }
        #endif
        #if os(macOS)
        if host.kind == .thisMac {
            if let pending = model.takeNavigation(for: host) {
                phase = .ready(pending)
                return
            }
            do {
                let url = try await model.localHost.prepareWorkspace(for: host) { phase = .checking($0) }
                guard !Task.isCancelled else { return }
                phase = .ready(model.takeNavigation(for: host) ?? NavigationRequest(hostID: host.id, url: url))
            } catch let problem as LocalHostProblem {
                guard !Task.isCancelled else { return }
                phase = .local(problem)
            } catch {
                guard !Task.isCancelled else { return }
                phase = .failed(error.localizedDescription)
            }
            return
        }
        #endif
        do {
            let session = try await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host), caFingerprint: host.caFingerprint)
            guard !Task.isCancelled else { return }
            open(session)
        } catch {
            guard !Task.isCancelled else { return }
            // Decision 0047: an unreachable Host comes with the steps that fix it.
            var problem: ReachProblem?
            if let probe = error as? HostProbeError, case .unreachable(_, let code) = probe { problem = ReachProblem(code: code, origin: host.origin) }
            phase = unavailable(problem, reason: error.localizedDescription)
        }
    }

    /// A link for this Host goes first; going live from the saved page (decision 0081), the place the person was in there; otherwise Home.
    private func open(_ session: HostSession, at place: URL? = nil) {
        model.store.rename(host.id, to: session.host.id)
        phase = .ready(model.takeNavigation(for: host) ?? NavigationRequest(hostID: host.id, url: place ?? host.home))
    }

    /// Decision 0081: the saved page's current address, which its routes change (`location.hash`, `history.replaceState`) without a navigation, so the
    /// live workspace opens where the person was, as a browser's reload does. Only an address of this Host's.
    private var offlinePlace: URL? {
        guard let url = model.webView?.url, HostAddress.sameOrigin(url, host.home) else { return nil }
        return url
    }

    /// "Can't reach", or with decision 0081 the Host's saved page, when this device has it and the page keeps a copy here.
    private func unavailable(_ problem: ReachProblem?, reason: String) -> Phase {
        if OfflineShell.opens(host) { return .offline(problem, reason) }
        return problem.map { .unreachable($0) } ?? .failed(reason)
    }

    private var offlineWatch: Int? {
        if case .offline = phase { return recheck }
        return nil
    }

    /// Decision 0081: while the saved page shows, the Host is checked every 15 seconds, and at once when the page asks; when it answers, the live
    /// workspace opens. Not while a file picker is open or a pick is being kept on the saved page (opening the live workspace closes it, and a photo
    /// just taken would have no page to go to): once that's done, the Host is checked again. The page's own Try again waits for its picks itself.
    private func watchOffline() async {
        guard case .offline = phase else { return }
        var now = checkNow, asked = pageAsked
        checkNow = false
        pageAsked = false
        while !Task.isCancelled {
            if !now { try? await Task.sleep(for: .seconds(15)) }
            now = false
            guard !Task.isCancelled, case .offline = phase else { return }
            let session = try? await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host), caFingerprint: host.caFingerprint)
            guard !Task.isCancelled, case .offline = phase else { return }
            guard let session else { asked = false; continue }
            if !asked, model.filesInFlight > 0 {
                Log.workspace.info("workspace stays offline while a file picker is open host=\(host.address, privacy: .public)")
                while model.filesInFlight > 0, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(500)) }
                now = true
                continue
            }
            Log.workspace.info("workspace live again host=\(host.address, privacy: .public)")
            open(session, at: offlinePlace)
            return
        }
    }
}

struct MessageView<Actions: View>: View {
    let symbol: String
    let title: String
    let message: String
    @ViewBuilder let actions: Actions

    var body: some View {
        VStack(spacing: 0) {
            Image(systemName: symbol)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(Theme.secondaryText)
                .padding(.bottom, 18)
                .accessibilityHidden(true)
            Text(title)
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
            Text(message)
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
                .multilineTextAlignment(.center)
                .padding(.top, 8)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 10) { actions }
                .padding(.top, 28)
        }
        .frame(maxWidth: 360)
        .padding(Theme.edge)
    }
}

struct BannerView: View {
    let banner: Banner
    @Environment(AppModel.self) private var model
    /// More than two lines: a long one (such as Leave's "can't be reached") is shown in full, in a rounded box rather than a capsule.
    @State private var tall = false

    var body: some View {
        HStack(spacing: 12) {
            Text(banner.text).font(.callout).foregroundStyle(Theme.text).lineLimit(4)
                .onGeometryChange(for: Bool.self) { $0.size.height > 52 } action: { tall = $0 }
            #if os(macOS)
            if let reveal = banner.reveal {
                Button(String(localized: "Show in Finder")) { NSWorkspace.shared.activateFileViewerSelecting([reveal]) }
                    .buttonStyle(.link)
            }
            #endif
            Button { model.banner = nil } label: { Image(systemName: "xmark").font(.caption.weight(.semibold)) }
                .buttonStyle(.plain)
                .foregroundStyle(Theme.secondaryText)
                .accessibilityLabel(String(localized: "Close"))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: shape)
        .overlay(shape.stroke(Theme.outline))
        .shadow(color: .black.opacity(0.08), radius: 12, y: 4)
        // Kept off the screen's edges when it's wide (a short one is narrower anyway).
        .padding(.horizontal, 12)
        .transition(.move(edge: .top).combined(with: .opacity))
        .accessibilityIdentifier("banner")
    }

    private var shape: AnyShape { tall ? AnyShape(RoundedRectangle(cornerRadius: 22, style: .continuous)) : AnyShape(Capsule()) }
}

struct PopupSheet: View {
    let popup: Popup
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            PopupWebView(popup: popup)
                .ignoresSafeArea(edges: .bottom)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(String(localized: "Done")) { dismiss() }.accessibilityIdentifier("popup.done")
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: 760, idealWidth: 980, minHeight: 560, idealHeight: 720)
        #endif
    }
}

#if os(iOS)
struct DownloadSheet: View {
    let file: DownloadedFile
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: "doc").font(.system(size: 40)).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                Text(verbatim: file.file.lastPathComponent).font(.headline).multilineTextAlignment(.center)
                ShareLink(item: file.file) {
                    Label(String(localized: "Save or Share"), systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                }
                .buttonStyle(PillButtonStyle())
                .accessibilityIdentifier("download.share")
            }
            .padding(Theme.edge)
            .navigationTitle(String(localized: "Download Ready"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button(String(localized: "Done")) { dismiss() } }
            }
        }
        .presentationDetents([.medium])
        .onDisappear { try? FileManager.default.removeItem(at: file.directory) }
    }
}
#endif
