import OSLog
import SwiftUI
import WebKit
#if os(iOS)
import UIKit
#endif

struct RootView: View {
    @Environment(AppModel.self) private var model
    #if os(iOS)
    @Environment(\.colorScheme) private var systemScheme
    @Environment(\.scenePhase) private var scenePhase
    @State private var offeredDownload: DownloadedFile?

    private var nextDownload: UUID? {
        guard scenePhase == .active, model.sheet == nil, model.popup == nil, model.keptViewer == nil,
              !model.previewPresented, !model.fullControl, AwayCenter.shared.shown == nil else { return nil }
        return model.download?.id
    }

    private func offerDownload() async {
        guard let file = model.download else { return }
        while !Task.isCancelled, nextDownload == file.id, offeredDownload == nil {
            guard file.belongs(to: model.store.selected) else { model.finishDownload(); return }
            if let root = model.webView?.window?.rootViewController, root.presentedViewController == nil, !root.isBeingDismissed,
               root.viewIfLoaded?.window != nil, model.filesInFlight == 0 {
                offeredDownload = file
                return
            }
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
        }
    }
    #endif

    var body: some View {
        @Bindable var model = model
        ZStack(alignment: .top) {
            (model.fullControl ? Color.black : Color.workspaceBackground).ignoresSafeArea()
            if let host = model.store.selected {
                #if os(macOS)
                WorkspaceView(host: host, nativeMain: model.usesNativeMain).id(model.usesNativeMain).id(host.id)
                #else
                WorkspaceView(host: host).id(host.id)
                #endif
            } else {
                WelcomeView()
            }
            if let banner = model.banner { BannerView(banner: banner).padding(.top, 12) }
        }
        .onChange(of: model.store.selectedID) { _, _ in model.preview = nil }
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
        // Decision 0107 (2d-2): a Space page kept on this device, full screen in the app's own viewer.
        .fullScreenCover(item: $model.presentedKeptViewer, onDismiss: {
            let finish = model.afterKeptDismissal
            model.afterKeptDismissal = nil
            finish?()
        }) { KeptViewerView(viewer: $0) }
        #else
        .sheet(item: $model.keptViewer) { KeptViewerView(viewer: $0) }
        #endif
        #if os(iOS)
        .task(id: nextDownload) { await offerDownload() }
        .sheet(item: $offeredDownload, onDismiss: model.finishDownload) { DownloadSheet(file: $0) }
        .onChange(of: offeredDownload?.belongs(to: model.store.selected)) { _, valid in
            if valid == false { offeredDownload = nil }
        }
        .fullScreenCover(isPresented: $model.previewPresented, onDismiss: model.finishPreviewDismissal) {
            NativeWorkspaceView(systemScheme: systemScheme)
        }
        // Decision 0085: the away chat, over its computer's workspace.
        .fullScreenCover(item: Binding(get: { AwayCenter.shared.shown }, set: { AwayCenter.shared.shown = $0 })) { AwayChatView(shown: $0) }
        // Decision 0083 (part 2): a copy that didn't finish, a pairing still watched, the backup's end and Undo on the computer, at launch and on return.
        .task { await CombineCenter.shared.activated(); AwayCenter.shared.checkAll() }
        .onChange(of: scenePhase) { _, phase in
            // Decision 0105 (1c): leaving the foreground, the page's copy is written first, so the next opening shows what was last seen.
            if phase == .background { OfflineShell.keepCopy(in: model.webView) }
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
        /// Decision 0105 (1c): the Host's saved page opened at once (at a link's place, if one opened the app) while the Host is checked; it goes live in place.
        case opening(NavigationRequest?)
        /// Decision 0081: the Host's saved page in place of "Can't reach", with what that would have said should the page be gone.
        case offline(ReachProblem?, String)
        case stoppedSpace
        case failed(String)
        case unreachable(ReachProblem)
        #if os(macOS)
        case local(LocalHostProblem)
        case native
        #endif
    }

    let host: HostRecord
    #if os(macOS)
    var nativeMain = false
    #endif
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var paint = WorkspacePaint.make()
    @State private var phase = Phase.checking(nil)
    @State private var attempt = 0
    #if os(iOS)
    @State private var preparedAttempt: Int?
    #endif
    /// While offline: bumped to check the Host again at once (the page's Try again, a navigation held on it, or a link for this Host).
    @State private var recheck = 0
    @State private var checkNow = false
    /// The check at once comes from the page's own Try again, which it offers only once its picks are settled.
    @State private var pageAsked = false
    /// Decision 0105 (1c): the next start goes the usual way (the saved page couldn't open from its copy, or its check closed it), at the place it had.
    @State private var usualNext = false
    @State private var usualPlace: URL?

    private var webEdges: Edge.Set {
        #if os(iOS)
        if model.fullControl || model.edgeToEdge { return .all }
        #endif
        return .bottom
    }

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
                WorkspaceWebView(host: host, start: start, failed: workspaceFailed, paint: paint)
                    .id(start.id)
                    .ignoresSafeArea(edges: webEdges)
                    .accessibilityIdentifier("workspace.web")
            case .opening(let start):
                WorkspaceWebView(host: host, start: start, opening: true, failed: workspaceFailed, openingFailed: { openUsualWay() }, paint: paint)
                    .ignoresSafeArea(edges: webEdges)
                    .accessibilityIdentifier("workspace.web")
            case .offline:
                ZStack {
                    WorkspaceWebView(host: host, start: nil, offline: true, failed: workspaceFailed,
                                     retry: { asked in checkNow = true; pageAsked = asked; recheck += 1 }, paint: paint)
                        .accessibilityIdentifier("workspace.web")
                }
                .ignoresSafeArea(edges: webEdges)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("workspace.offline")
            case .stoppedSpace:
                ScrollView {
                    MessageView(symbol: "exclamationmark.triangle", title: String(localized: "This Space stopped"),
                                message: String(localized: "Unsaved changes may be lost. You can reopen this Space from your workspace.")) {
                        Button(String(localized: "Back to workspace")) { attempt += 1 }
                            .buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.space.back")
                        Button(String(localized: "Switch Host")) { model.sheet = .hosts }
                            .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.space.switch")
                    }
                    .frame(maxWidth: .infinity)
                }
                .defaultScrollAnchor(.center)
                .accessibilityIdentifier("workspace.space.stopped")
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
            case .native:
                if let session = model.mainWorkspace, session.matches(host) {
                    NativeWorkspaceView(main: (session, { model.showFullWorkspace() }))
                        .onDisappear { session.parkMainWorkspace() }
                }
            #endif
            }
        }
        .overlay { recovery }
        .onChange(of: scenePhase) { _, state in
            if state == .active { paint?.resume() }
            else if model.store.selectedID == host.id, let view = model.webView {
                view.evaluateJavaScript("if (document.documentElement.matches('[data-voice-steer],[data-local-speech]')) window.dispatchEvent(new Event('openox-background'))") { _, error in
                    if error != nil { Log.workspace.warning("foreground audio interruption could not reach the workspace") }
                }
            }
        }
        .task(id: attempt) { await prepare() }
        .task(id: offlineWatch) { await watchOffline() }
        .onChange(of: model.navigation) { _, navigation in
            if case .ready = phase { return }
            // Decision 0105 (1c): the saved page, opening, takes a link as the live page does.
            if case .opening = phase { return }
            guard navigation?.hostID == host.id else { return }
            // While the saved page shows, the link waits for the live workspace, and the Host is checked at once.
            if case .offline = phase { checkNow = true; recheck += 1 } else { attempt += 1 }
        }
        #if os(macOS)
        .onChange(of: model.nativeReload) { _, _ in
            guard nativeMain else { return }
            if case .native = phase { model.mainWorkspace?.reload += 1 }
            else { attempt += 1 }
        }
        .onChange(of: model.localHost.state) { _, state in
            guard host.kind == .thisMac else { return }
            switch phase {
            case .native, .ready:
                if state == .stopped { phase = .local(.stopped) }
            case .local where state == .starting || model.localHost.isRunning:
                attempt += 1
            default: break
            }
        }
        .navigationTitle(model.compactTitle ? "" : host.name)
        #endif
    }

    @ViewBuilder private var recovery: some View {
        if let paint, paint.state != .visible {
            switch phase {
            case .checking where paint.state == .opening:
                EmptyView()
            case .checking, .ready, .opening, .offline:
                ZStack {
                    Color.workspaceBackground.ignoresSafeArea()
                    if paint.state == .delayed {
                        ScrollView {
                            MessageView(symbol: "hourglass", title: String(localized: "Still opening your workspace"), message: paint.delayMessage) {
                                Button(String(localized: "Try Again")) {
                                    usualPlace = workspacePlace
                                    usualNext = true
                                    attempt += 1
                                }
                                .buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.opening.retry")
                                if case .ready = phase, host.kind == .remote, OfflineShell.opens(host) {
                                    Button(String(localized: "Open Saved Copy")) {
                                        phase = .offline(nil, String(localized: "Still opening your workspace"))
                                    }
                                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.opening.saved")
                                }
                                Button(String(localized: "Switch Host")) { model.sheet = .hosts }
                                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.opening.switch")
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .defaultScrollAnchor(.center)
                    } else {
                        ProgressView().accessibilityIdentifier("workspace.opening")
                    }
                }
            default:
                EmptyView()
            }
        }
    }

    private func workspaceFailed(_ error: any Error) {
        if error is WorkspaceCoordinator.StoppedSpace {
            model.fullControl = false
            model.edgeToEdge = false
            phase = .stoppedSpace
        } else if case .offline(let problem, let reason) = phase {
            phase = problem.map { .unreachable($0) } ?? .failed(reason)
        } else if phase != .stoppedSpace {
            phase = unavailable(ReachProblem.from(error, origin: host.origin), reason: HostProbe.reachability(error))
        }
    }

    private var workspacePlace: URL? {
        guard let url = model.webView?.url, host.owns(url), url.path == "/", url.query == nil,
              !url.absoluteString.contains("#/local-workspace/"), !url.absoluteString.contains("#/pair/") else { return nil }
        return url
    }

    /// Decision 0085: with no page to send from, the away chat opens from here (the switch on, a model here, and not waiting). Decision 0117 (4d): nor while
    /// an away import waits for its receipt.
    @ViewBuilder private var awayButton: some View {
        #if os(iOS)
        if AwayCenter.enabled, host.kind == .remote, let away = model.store.hosts.first(where: { $0.id == host.id })?.away, away.on, away.waiting != true,
           AwayModel.resolve() != nil, !AwayCenter.shared.frozen(host.id) {
            Button(String(localized: "Chat on this iPhone")) { Task { await AwayCenter.shared.open(host.id) } }
                .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.away")
        }
        #endif
    }

    private func prepare() async {
        #if os(iOS)
        if let paint, preparedAttempt == attempt, model.store.selectedID == host.id,
           let owner = model.webView?.navigationDelegate as? WorkspaceCoordinator,
           owner.paint === paint, owner.host.id == host.id {
            switch phase {
            case .ready, .offline: return
            case .opening: await checkOpening(); return
            default: break
            }
        }
        preparedAttempt = attempt
        #else
        if nativeMain {
            phase = .checking(nil)
            do {
                try await model.localHost.ensureRunning { phase = .checking($0) }
                guard !Task.isCancelled, model.usesNativeMain, model.nativeMainHost?.id == host.id else { return }
                model.prepareMainWorkspace(for: host)
                phase = .native
            } catch {
                guard !Task.isCancelled else { return }
                phase = .local(error as? LocalHostProblem ?? .failed(error.localizedDescription))
            }
            return
        }
        #endif
        paint?.begin()
        let usual = usualNext, place = usualPlace
        usualNext = false
        usualPlace = nil
        // Decision 0105 (1c): a computer's saved page, with a copy and fast opening: it opens at once and goes live in place, with the Host checked alongside.
        // A link opening the app goes there when it's a place in the workspace's page; any other link goes the usual way.
        if !usual, OfflineShell.opensFirst(host) {
            let link = model.pendingNavigation(for: host)
            if link.map({ Self.inPage($0.url, of: host) }) ?? true {
                if link != nil { _ = model.takeNavigation(for: host) }
                phase = .opening(link)
                await checkOpening()
                return
            }
        }
        phase = .checking(nil)
        #if os(iOS)
        if host.kind == .thisIPhone {
            phase = .checking(String(localized: "Starting OpenOx on this iPhone…"))
            do {
                try await PhoneCore.shared.start()
                guard !Task.isCancelled else { return }
                phase = .ready(model.takeNavigation(for: host) ?? NavigationRequest(hostID: host.id, url: place ?? host.home))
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
                phase = .ready(model.takeNavigation(for: host) ?? NavigationRequest(hostID: host.id, url: url == host.home ? place ?? url : url))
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
            let session = try await probeSession()
            guard !Task.isCancelled else { return }
            open(session, at: usual ? place : nil)
        } catch {
            guard !Task.isCancelled else { return }
            // Decision 0047: an unreachable Host comes with the steps that fix it.
            var problem: ReachProblem?
            if let probe = error as? HostProbeError, case .unreachable(_, let code) = probe { problem = ReachProblem(code: code, origin: host.origin) }
            else if paint != nil { phase = .failed(error.localizedDescription); return }
            phase = unavailable(problem, reason: error.localizedDescription)
        }
    }

    private func probeSession() async throws -> HostSession {
        try await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host),
                                    connectionID: paint == nil ? nil : host.connectionID, caFingerprint: host.caFingerprint)
    }

    /// Decision 0105 (1c): a place in the workspace's own page (its routes are `#/…`): the Host's address with nothing but a fragment. (A pairing link
    /// there makes the page hand back: the copy may be an earlier workspace's at this address.)
    private static func inPage(_ url: URL, of host: HostRecord) -> Bool {
        HostAddress.sameOrigin(url, host.home) && (url.path.isEmpty || url.path == "/") && url.query == nil
    }

    /// Decision 0105 (1c): the check alongside the opening saved page. Answered: the name kept up to date and the saved page brought up to date. Another
    /// certificate, or not an OpenOx Host: the page is closed and the reason shown. Unreachable: the page says so itself (after its 10 s) and comes back by
    /// itself.
    private func checkOpening() async {
        do {
            let session = try await probeSession()
            guard !Task.isCancelled, case .opening = phase else { return }
            model.store.rename(host.id, to: session.host.id)
            OfflineShell.refresh(host)
        } catch {
            guard !Task.isCancelled, case .opening = phase else { return }
            // Only another certificate closes it. Anything else (no answer, or something in front of the Host answering for it while it restarts) is the
            // page's to say, and it comes back by itself.
            if paint != nil, let problem = error as? HostProbeError {
                switch problem {
                case .wrongHost, .incompatible:
                    usualNext = true
                    phase = .failed(problem.localizedDescription)
                    return
                default: break
                }
            }
            guard let probe = error as? HostProbeError, case .certificate = probe else {
                Log.workspace.info("saved page opening; the Host can't be reached host=\(host.address, privacy: .public)")
                return
            }
            Log.workspace.warning("saved page closed host=\(host.address, privacy: .public) reason=\(error.localizedDescription, privacy: .public)")
            usualNext = true
            phase = .failed(error.localizedDescription)
        }
    }

    /// Decision 0105 (1c): the saved page couldn't open from its copy: the Host the usual way (the check, then the live page), at the place it was given.
    private func openUsualWay() {
        guard case .opening(let start) = phase else { return }
        Log.workspace.info("saved page hands back; opening the Host as before host=\(host.address, privacy: .public)")
        usualPlace = start?.url
        usualNext = true
        attempt += 1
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
            let session = try? await probeSession()
            guard !Task.isCancelled, case .offline = phase else { return }
            guard let session else { asked = false; continue }
            if !asked, model.filesInFlight > 0 {
                Log.workspace.info("workspace stays offline while a file picker is open host=\(host.address, privacy: .public)")
                while model.filesInFlight > 0, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(500)) }
                now = true
                continue
            }
            // Decision 0107 (2d-2): a kept page shown in the app's viewer isn't swapped by itself: its line says the Host is back, with Show live, and the live
            // workspace opens once it's closed.
            if let viewer = model.keptViewer, viewer.hostID == host.id {
                Log.workspace.info("workspace stays offline while a kept page is shown host=\(host.address, privacy: .public)")
                viewer.back = true
                while model.keptViewer === viewer, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(500)) }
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
                ToolbarItem(placement: .confirmationAction) { Button(String(localized: "Done")) { dismiss() }.accessibilityIdentifier("download.done") }
            }
        }
        .presentationDetents([.medium])
        .onDisappear { if file.host == nil { file.discard() } }
    }
}
#endif
