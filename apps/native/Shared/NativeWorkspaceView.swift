import SwiftUI
import UniformTypeIdentifiers
import OSLog

extension EnvironmentValues {
    @Entry var workspaceStrings = WorkspaceStrings.system
}

extension View {
    func workspaceLanguage(_ ui: WorkspaceStrings) -> some View {
        environment(\.workspaceStrings, ui).transformEnvironment(\.locale) { value in
            if let locale = ui.locale { value = locale }
        }
    }
}

struct NativeWorkspaceView: View {
    @Environment(\.workspaceStrings) private var ui
    var main: (session: WorkspaceSession, returnToFull: (() -> Void)?)?
    #if os(iOS)
    let systemScheme: ColorScheme
    #endif
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let main {
                WorkspaceScreen(session: main.session, returnToFull: main.returnToFull)
                    .workspaceLanguage(main.session.ui).id(main.session.host.id)
            } else if let session = model.preview, let host = model.previewHost, session.matches(host) {
                WorkspaceScreen(session: session).workspaceLanguage(session.ui).id(host.id)
                    #if os(iOS)
                    .preferredColorScheme(session.appearance.map { $0.mode.scheme ?? systemScheme })
                    #endif
            } else {
                ContentUnavailableView {
                    Label(ui("Select a computer"), systemImage: "desktopcomputer")
                } description: {
                    Text(ui("Reopen the preview from the selected Host."))
                } actions: {
                    Button(ui("Done")) { dismiss() }.accessibilityIdentifier("workspace.done")
                }
            }
        }
        .foregroundStyle(Theme.text)
        .background(Color.workspaceBackground.ignoresSafeArea())
        #if os(macOS)
        .ignoresSafeArea(.container, edges: main == nil || model.compactTitle ? .top : [])
        #endif
    }
}

private struct WorkspaceScreen: View {
    @Environment(\.workspaceStrings) private var ui
    enum Sheet: String, Identifiable {
        case chats, agent, model, recoverModel, talk
        var id: String { rawValue }
    }

    @Bindable var session: WorkspaceSession
    var returnToFull: (() -> Void)?
    @State private var sheet: Sheet?
    @State private var searching = false
    @State private var listReturn: WorkspaceChatList.Return?
    @State private var pressed: WorkspacePressedMessage?
    @State private var selecting: WorkspacePressedMessage?
    #if os(iOS)
    @Environment(\.colorScheme) private var scheme
    @State private var plus: WorkspacePlusAction?
    @State private var keyboardVisible = false
    #else
    @State private var railHelp: WorkspaceRailHelp?
    @State private var welcoming = false
    @State private var railHint: String?
    #endif
    @State private var drawerOpen = false
    @State private var panel = false
    @State private var hideList = false
    /// As high as the header has been: a status that comes and goes under the name moves no message.
    @State private var headerRoom: CGFloat = 92
    @State private var headerHeight: CGFloat = 92
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ZStack {
            if session.offline, let chat = session.chat {
                WorkspaceOfflineChat(session: session, chat: chat)
            } else if let index = session.index, let client = session.client {
                GeometryReader { geometry in
                    let library = session.librarySection
                    #if os(macOS)
                    let desktop = index.richPages && index.desktopShell && geometry.size.width >= 768
                    let bench = desktop ? session.workbench : nil
                    let rule = Theme.desktopRule.frame(width: 1).allowsHitTesting(false)
                    let column = desktop && session.page == nil && bench == nil
                    let reviewingSide = session.sideEditor?.modal == false
                    let showList = geometry.size.width >= 1024 && (!hideList || column && reviewingSide)
                    let libraryColumn = desktop && bench == nil && library != nil && geometry.size.width >= 1024
                    let libraryLayout: WorkspaceLibraryView.Layout = bench != nil ? .workbench : libraryColumn ? (showList ? .sidebar : .collapsed) :
                        (desktop ? .compactDesktop : .compact)
                    let canOverlay = desktop && bench == nil && (!column || geometry.size.width < 1024) && (!libraryColumn || reviewingSide)
                    let overlaid = canOverlay && (drawerOpen || reviewingSide)
                    let commandsCovered = searching || session.settingsPresented || session.skillsPresented || sheet != nil || selecting != nil || railHelp != nil || reviewingSide || session.coding.panel != nil || AppModel.shared.sheet != nil || !session.viewed.isEmpty
                    let showPanel = panel && bench == nil && geometry.size.width >= 1080
                    #else
                    let bench: WorkspaceClient.Page? = nil
                    let showList = false
                    let showPanel = false
                    let libraryLayout = WorkspaceLibraryView.Layout.compact
                    #endif
                    HStack(spacing: 0) {
                        #if os(macOS)
                        if bench != nil {
                            WorkspaceChat(session: session, narrow: true, top: 64, desktop: desktop, beside: true, covered: commandsCovered,
                                          chooseModel: chooseModel, pressed: $pressed, selecting: $selecting)
                                .overlay(alignment: .topLeading) { WorkspaceWindowHandle().frame(width: 290, height: 40) }
                                .overlay(alignment: .topTrailing) { WorkspaceWorkbenchClose(session: session).padding(.top, 10).padding(.trailing, 15) }
                                .overlay(alignment: .trailing) { rule }
                                .frame(width: 364)
                        } else {
                        WorkspaceRail(session: session, client: client, index: index, desktop: desktop, hint: $railHint,
                                      available: { !searching && !drawerOpen && sheet == nil && railHelp == nil && selecting == nil },
                                      agent: { openRailAgent(width: geometry.size.width) },
                                      help: { railHelp = $0 }, search: openSearch)
                            .overlay(alignment: .trailing) { if desktop { rule } }
                            .padding(.trailing, column && showList ? 238 : 0)
                            .disabled(desktop && (commandsCovered || session.railBlocked))
                        if !desktop { Divider() }
                        if let library, libraryLayout == .sidebar {
                            WorkspaceLibrarySidebar(page: library, session: session)
                                .frame(width: 238)
                            rule
                        }
                        if !desktop && showList && session.page == nil {
                            WorkspaceChatList(session: session, index: index)
                                .frame(width: 238)
                            Divider()
                        }
                        }
                        #endif
                        // Decision 0305: over a chat the header floats, and takes nothing from the messages.
                        let floats = session.page == nil && index.richPages && bench == nil
                        #if os(macOS)
                        // A page scrolls up under its button, to the top of the window; the Library below its own header.
                        let over = desktop && session.page != nil && library == nil
                        let under = desktop && !floats && library != nil
                        #else
                        let under = false
                        #endif
                        VStack(spacing: 0) {
                            if under {
                                EmptyView()
                            } else if bench != nil {
                                chatHeader(index, width: geometry.size.width, list: false, panel: false, library: true, alone: true).padding(.top, -2).frame(height: 92, alignment: .top)
                            } else if !floats && library != nil {
                                chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel, library: true)
                            } else if !floats {
                                #if os(macOS)
                                if desktop && !over { chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel, library: true) }
                                else if !desktop { header(index, width: geometry.size.width) }
                                #else
                                header(index, width: geometry.size.width)
                                #endif
                            }
                            if let page = session.page ?? bench {
                                WorkspaceCollectionView(page: page, client: client, session: session, index: index, libraryLayout: libraryLayout) {
                                    #if os(macOS)
                                    openRailAgent(width: geometry.size.width)
                                    #else
                                    sheet = .agent
                                    #endif
                                }
                                .id(page).environment(\.pageRoom, under ? bench == nil ? 52 : 92 : 0)
                                #if os(macOS)
                                .safeAreaInset(edge: .top, spacing: 0) {
                                    if over { chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel, library: true, over: true) }
                                }
                                #endif
                                .overlay(alignment: .bottom) {
                                    if !drawerOpen { WorkspaceGoneNote(session: session).padding(.bottom, 12) }
                                }
                            } else {
                                #if os(iOS)
                                WorkspaceChat(session: session, narrow: geometry.size.width < 374, top: floats ? headerRoom : 0, below: floats ? headerHeight - (session.chat?.presence(in: index, ui: ui) == nil ? 12 : 0) : 0, window: geometry.size.width, covered: searching || session.settingsPresented || session.skillsPresented || sheet != nil || selecting != nil || drawerOpen,
                                              chooseModel: chooseModel, pressed: $pressed, selecting: $selecting, plus: $plus)
                                #else
                                WorkspaceChat(session: session, narrow: geometry.size.width < 374, top: floats ? headerRoom : 0, below: floats ? headerHeight - (session.chat?.presence(in: index, ui: ui) == nil ? 12 : 0) : 0, window: geometry.size.width, desktop: desktop,
                                              covered: commandsCovered || overlaid,
                                              chooseModel: chooseModel, pressed: $pressed, selecting: $selecting)
                                #endif
                            }
                            #if os(iOS)
                            if !index.order.tabs.isEmpty && !keyboardVisible {
                                WorkspacePhoneTabs(session: session, index: index)
                                    .transition(reduced ? .opacity : .move(edge: .bottom).combined(with: .opacity))
                            }
                            #endif
                        }
                        .overlay(alignment: .top) {
                            if floats {
                                chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel, alone: session.workbench != nil)
                                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerRoom = max(headerRoom, $0); headerHeight = $0 }
                                    #if os(iOS)
                                    .background(alignment: .top) {
                                        LinearGradient(stops: [.init(color: .workspaceBackground, location: 0), .init(color: .workspaceBackground.opacity(0.85), location: 0.75),
                                                               .init(color: .workspaceBackground.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                                            .frame(height: 10).ignoresSafeArea(edges: .top).allowsHitTesting(false)
                                    }
                                    #endif
                                    .overlay(alignment: .topTrailing) {
                                        if session.workbench != nil { WorkspaceWorkbenchClose(session: session, ringed: true).padding(.top, 10).padding(.trailing, 14) }
                                    }
                            } else if under {
                                chatHeader(index, width: geometry.size.width, list: bench == nil && showList, panel: bench == nil && showPanel, library: true, alone: bench != nil)
                                    .padding(.top, bench == nil ? 0 : -2)
                            }
                        }
                        .onChange(of: textSize) { _, _ in headerRoom = 92 }
                        #if os(macOS)
                        if showPanel && session.page == nil && bench == nil {
                            if !desktop { Divider() }
                            WorkspaceAgentPanel(client: client, index: index, session: session, docked: true) { panel = false }
                                .frame(width: 359)
                                .overlay(alignment: .leading) { if desktop { rule } }
                                .transition(.opacity)
                        }
                        #endif
                    }
                    #if os(macOS)
                    .disabled(overlaid)
                    .allowsHitTesting(!overlaid)
                    .accessibilityHidden(overlaid)
                    .overlay(alignment: .leading) {
                        if desktop { desktopChats(index, visible: column && showList || overlaid, overlaid: overlaid) }
                    }
                    .onChange(of: canOverlay) { _, available in drawerOpen = available && reviewingSide }
                    .onKeyPress(.escape) {
                        guard desktop, !commandsCovered, !overlaid, railHint != nil else { return .ignored }
                        railHint = nil
                        return .handled
                    }
                    .sheet(item: $railHelp) { item in WorkspaceRailHelpView(item: item, accent: session.palette) }
                    .task { welcoming = WorkspaceWelcome.due(index) }
                    .sheet(isPresented: $welcoming) { WorkspaceWelcome(computer: session.host.name, accent: session.palette) { welcoming = false } }
                    #endif
                    .workspaceHints(reduced: reduced)
                    .modifier(WorkspaceCodingPanel(session: session))
                    #if os(iOS)
                    .modifier(WorkspaceDrawerLayer(session: session, index: index, width: geometry.size.width, open: $drawerOpen,
                                                   available: !searching && sheet == nil && selecting == nil && plus == nil && pressed == nil,
                                                   search: openSearch,
                                                   leave: { drawerOpen = false; leaveList($0) }))
                    .allowsHitTesting(plus == nil && pressed == nil)
                    .accessibilityHidden(plus != nil || pressed != nil)
                    .overlay { WorkspacePlusSheet(session: session, action: $plus) }
                    .overlay {
                        if let pressed {
                            WorkspaceMessagePress(item: pressed, session: session, dismiss: { self.pressed = nil },
                                                  select: { selecting = pressed; self.pressed = nil })
                        }
                    }
                    .coordinateSpace(name: "workspace.press")
                    .sensoryFeedback(.impact(weight: .medium), trigger: pressed?.id) { _, next in next != nil }
                    .onChange(of: geometry.size.width) { _, _ in pressed = nil }
                    .onChange(of: scenePhase) { _, next in if next != .active { plus = nil; pressed = nil } }
                    #endif
                    #if os(macOS)
                    .disabled(session.insidePath != nil && session.inside.ready)
                    .overlay { if session.insidePath != nil { WorkspaceInsideView(session: session) } }
                    .onChange(of: session.wantsSearch) { _, _ in openSearch() }
                    #endif
                    .disabled(searching)
                    .allowsHitTesting(!searching)
                    .accessibilityHidden(searching)
                    .overlay {
                        if searching {
                            WorkspaceSearchView(client: client, session: session) { searching = false }
                        }
                    }
                    .onChange(of: session.selection) { _, _ in dismissMessage() }
                    .onChange(of: session.page) { _, _ in dismissMessage() }
                    .sheet(item: $selecting) { item in WorkspaceTextSelection(item: item, session: session) }
                    .task(id: index.agentPortrait) { await session.loadPortrait(using: client) }
                    .task(id: index.settingsSections.isEmpty) {
                        if !index.settingsSections.isEmpty { await session.checkAppearance(using: client) }
                    }
                    .sheet(item: $sheet, onDismiss: finishListReturn) { item in
                        if item == .talk {
                            WorkspaceVoiceView(mode: .talk, session: session)
                        } else if item == .model || item == .recoverModel {
                            WorkspaceModelPicker(session: session, forNewChats: false, recovering: item == .recoverModel)
                        } else if item == .agent {
                            WorkspaceAgentPanel(client: client, index: index, session: session) { sheet = nil }
                                .workspaceHints(reduced: reduced)
                                #if os(macOS)
                                .frame(width: 359, height: max(320, min(720, geometry.size.height - 48)))
                                #endif
                        } else {
                            WorkspaceChatList(session: session, index: index, modal: true) { request in
                                listReturn = request
                                sheet = nil
                            }
                            .interactiveDismissDisabled(session.sideEditor != nil)
                            #if os(macOS)
                            .frame(width: 390, height: 464)
                            #endif
                        }
                    }
                    .disabled(session.settingsPresented)
                    .allowsHitTesting(!session.settingsPresented)
                    .accessibilityHidden(session.settingsPresented)
                    #if os(macOS)
                    .overlay {
                        if session.settingsPresented {
                            WorkspaceSettingsView(client: client, session: session, index: index)
                                .transition(reduced ? .identity : .opacity.animation(.easeOut(duration: 0.16)))
                        }
                    }
                    .workspaceFiles(session: session, reduced: reduced)
                    #else
                    .workspaceFiles(session: session, reduced: reduced)
                    .sheet(isPresented: $session.settingsPresented) {
                        WorkspaceSettingsView(client: client, session: session, index: index)
                            .presentationDragIndicator(.visible)
                            .presentationCornerRadius(24)
                            .preferredColorScheme(session.appearance.map { $0.mode.scheme ?? scheme })
                    }
                    #endif
                    .onChange(of: index.settingsSections.isEmpty) { _, unavailable in
                        if unavailable { session.settingsPresented = false }
                    }
                    .skillsSheet(isPresented: $session.skillsPresented, client: client, session: session)
                    .environment(\.dialogRoom, min(720, geometry.size.height - 48))
                    .environment(\.workspaceHeight, geometry.size.height)
                }
            } else if let problem = session.problem {
                ContentUnavailableView {
                    Label(session.host.name, systemImage: "desktopcomputer.trianglebadge.exclamationmark")
                } description: {
                    Text(verbatim: problem)
                } actions: {
                    if !session.expired || AppModel.nativeOnly {
                        // Signed out or replaced, the window starts again: on this Mac it signs in by itself.
                        Button { if session.expired { AppModel.shared.reload() } else { session.reload += 1 } } label: {
                            Text(session.expired && !session.replaced && AppModel.nativeOnly ? ui("Sign in again") : ui("Try Again")).fontWeight(.medium)
                                .padding(.horizontal, 16).frame(minHeight: Theme.buttonHeight)
                                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule()).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).disabled(session.loading).accessibilityIdentifier("workspace.retry")
                    }
                    #if os(macOS)
                    if session.replaced, returnToFull != nil { WorkspaceReopen(session: session) }
                    #endif
                    if let returnToFull {
                        Button(ui("Open full workspace"), action: returnToFull).accessibilityIdentifier("workspace.full")
                    } else if !AppModel.nativeOnly {
                        Button { dismiss() } label: {
                            Text(ui("Done")).frame(minWidth: 64, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                        }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.done")
                    }
                }
            } else {
                ProgressView(ui("Opening workspace…")).frame(maxWidth: .infinity, maxHeight: .infinity)
                    .overlay(alignment: .topTrailing) {
                        if let returnToFull {
                            WorkspaceAction(title: ui("Open full workspace"), icon: "arrow.up.forward", id: "full", action: returnToFull).padding(12)
                        } else if !AppModel.nativeOnly {
                            WorkspaceAction(title: ui("Done"), icon: "xmark", id: "done") { dismiss() }.padding(12)
                        }
                    }
            }
        }
        .onChange(of: (pressed ?? selecting)?.current(in: session)) { _, current in
            if current == false { dismissMessage() }
        }
        .onChange(of: session.branchReview.map(session.canBranch)) { _, current in
            if current == false { session.branchReview = nil }
        }
        .alert(ui("Branch into a new conversation?"),
               isPresented: Binding(get: { session.branchReview != nil }, set: { if !$0 { session.branchReview = nil } }),
               presenting: session.branchReview) { choice in
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.branch-cancel")
            Button(ui("Branch")) {
                guard scenePhase == .active else { return }
                Task { await session.branch(choice) }
            }
            .accessibilityIdentifier("workspace.branch-confirm")
        } message: { _ in
            Text(ui("A new Side chat opens with the conversation up to this reply. The original stays unchanged."))
        }
        .onChange(of: session.rerunReview.map(session.canRerun)) { _, current in
            if current == false {
                session.rerunReview = nil
                session.notice = "This chat changed or has work in progress. Review it again."
            }
        }
        .alert(session.rerunTitle,
               isPresented: Binding(get: { session.rerunReview != nil }, set: { if !$0 { session.rerunReview = nil } }),
               presenting: session.rerunReview) { review in
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.rerun-cancel")
            Button(review.text == nil ? ui("Regenerate") : ui("Send"), role: .destructive) {
                guard scenePhase == .active else { return }
                Task { await session.rerun(review) }
            }
            .accessibilityIdentifier("workspace.rerun-confirm")
        } message: { _ in
            Text(ui("Later messages will be removed. Past actions won’t be undone."))
        }
        .sheet(item: $session.editingFeed) { prompt in
            WorkspaceFeedEditor(prompt: prompt, session: session) { session.reload += 1 }
        }
        .sheet(item: $session.generationDecision) { decision in
            WorkspaceGenerationDecision(session: session, decision: decision)
        }
        .sheet(item: $session.goalReview) { review in WorkspaceGoalSheet(review: review, session: session) }
        .task(id: session.reload) { await session.connect() }
        .onDisappear { session.settingsPresented = false; session.skillsPresented = false; session.returnToLatest() }
        .onChange(of: session.offline || session.index == nil) { _, unavailable in
            if unavailable { drawerOpen = false; searching = false; session.settingsPresented = false; session.skillsPresented = false }
        }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            guard let screen = note.object as? UIScreen,
                  let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let visible = screen.bounds.intersects(frame) && frame.maxY >= screen.bounds.maxY
            withAnimation(reduced ? nil : .easeOut(duration: 0.2)) { keyboardVisible = visible }
        }
        #endif
        .task(id: scenePhase == .active && session.index != nil && !session.offline ? session.streamRevision : -1) {
            if scenePhase == .active && session.index != nil && !session.offline { await session.followChanges() }
        }
        .onChange(of: scenePhase) { old, phase in
            if phase != .active { session.branchReview = nil; session.rerunReview = nil }
            if phase == .active && old != .active && !session.loading { session.reload += 1 }
        }
    }

    private func dismissMessage() {
        #if os(iOS)
        plus = nil
        #endif
        pressed = nil
        selecting = nil
        session.branchReview = nil
        session.rerunReview = nil
    }

    private func chooseModel(recovering: Bool) {
        sheet = recovering ? .recoverModel : .model
    }

    private func finishListReturn() {
        guard let request = listReturn else { return }
        listReturn = nil
        leaveList(request)
    }

    private func leaveList(_ request: WorkspaceChatList.Return) {
        guard let client = session.client, session.uses(client) else { return }
        switch request {
        case .done: dismiss()
        case .search: openSearch()
        case .full(let path):
            guard path == (session.page?.path ?? session.fullPath), !session.holdsHostSwitch else {
                session.notice = WorkspaceClient.Issue.route.resource
                return
            }
            session.openFull(path)
        }
    }

    private func openSearch() {
        guard !searching, sheet == nil, selecting == nil, pressed == nil, session.sideEditor == nil,
              session.messageEdit == nil, session.pendingRerun == nil, !session.saving, !session.sending,
              let client = session.client, session.uses(client) else { return }
        drawerOpen = false
        searching = true
    }

    private func openChats(width: CGFloat) {
        #if os(macOS)
        if width >= 1024, session.index?.desktopShell == true, session.librarySection != nil {
            hideList.toggle()
            return
        }
        if width >= 768, session.index?.desktopShell == true, session.index?.richPages == true,
           session.page != nil || width < 1024 {
            railHint = nil
            drawerOpen.toggle()
            return
        }
        if session.page != nil { session.showChat(); return }
        if width >= 1024 { hideList.toggle(); return }
        #else
        if width < 900 && session.index?.richPages == true { drawerOpen = true; return }
        #endif
        sheet = .chats
    }

    #if os(macOS)
    private func openRailAgent(width: CGFloat) {
        guard session.away, !session.railBlocked else { return }
        session.select(.main)
        if width >= 1080 { panel = true }
        else { sheet = .agent }
    }

    private func closeChats() {
        if session.sideEditor == nil { drawerOpen = false }
    }

    private func desktopChats(_ index: WorkspaceClient.Index, visible: Bool, overlaid: Bool) -> some View {
        ZStack(alignment: .leading) {
            if overlaid {
                Button(action: closeChats) {
                    Color.black.opacity(0.34).contentShape(Rectangle())
                }
                .buttonStyle(.plain).keyboardShortcut(session.sideEditor == nil ? .cancelAction : nil)
                .disabled(session.sideEditor != nil)
                .accessibilityLabel(ui("Close sidebar"))
                .accessibilityIdentifier("workspace.close-list")
            }
            WorkspaceChatList(session: session, index: index, drawer: .init(close: closeChats, search: openSearch))
            .frame(width: 238)
            .overlay(alignment: .trailing) { Theme.desktopRule.frame(width: 1).allowsHitTesting(false) }
            .padding(.leading, 78)
            .focusSection()
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(overlaid ? .isModal : [])
        .opacity(visible ? 1 : 0).disabled(!visible)
        .accessibilityHidden(!visible).allowsHitTesting(visible)
    }
    #endif

    private func openAgent(width: CGFloat) {
        #if os(macOS)
        if width >= 1080 && session.page == nil {
            withAnimation(reduced ? nil : .easeOut(duration: 0.14)) { panel.toggle() }
            return
        }
        #endif
        sheet = .agent
    }

    private func menu(_ index: WorkspaceClient.Index) -> some View {
        Menu {
            Button(ui("New chat")) { session.select(.new) }.accessibilityIdentifier("workspace.new")
            Button(ui("Search"), action: openSearch).accessibilityIdentifier("workspace.find")
            if session.page == nil && index.modelChoice {
                Button(ui("Model for this chat")) { sheet = .model }
                    .accessibilityIdentifier("workspace.choose-model")
            }
            WorkspaceRefresh(session: session)
            if !AppModel.nativeOnly {
                Button(ui("Open full workspace")) { session.openFull(session.page?.path ?? session.fullPath) }
                    .accessibilityIdentifier("workspace.full")
            }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: Theme.buttonHeight, height: Theme.buttonHeight).contentShape(Circle())
        }
        #if os(macOS)
        .workspaceValueMenu()
        #else
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        #endif
        .fixedSize()
        .accessibilityLabel(ui("More")).accessibilityIdentifier("workspace.menu")
    }

    private func chatHeader(_ index: WorkspaceClient.Index, width: CGFloat, list: Bool, panel: Bool, library: Bool = false, over: Bool = false, alone: Bool = false) -> some View {
        WorkspaceChatHeader(session: session, index: index, width: width, listVisible: list, panelVisible: panel, floats: !library || over, alone: alone,
                            chats: { openChats(width: width) },
                            agent: {
                                if library { session.select(.main) }
                                openAgent(width: width)
                            }, talk: { sheet = .talk }) {
            #if os(iOS)
            WorkspaceAction(title: ui("Done"), icon: "xmark", id: "done", size: 44) { dismiss() }
            #endif
        }
    }

    @ViewBuilder private func header(_ index: WorkspaceClient.Index, width: CGFloat) -> some View {
        #if os(iOS)
        let centered = session.page == nil && width >= 360 && !textSize.isAccessibilitySize
        let trailingAgent = !centered
        let computer = session.page == nil && index.computerTakeOver && session.host.kind == .remote
        let separateTitle = width < 390 || textSize > .large || computer || centered && session.selection != .main
        let nameWidth = min(150, max(76, width - 316))
        if separateTitle {
            HStack {
                Text(verbatim: session.page?.title(ui) ?? session.title).font(.headline)
                Spacer(minLength: 12)
                Text(verbatim: session.host.name).font(.callout).foregroundStyle(Theme.secondaryText)
            }.lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.horizontal, 20)
        }
        #else
        let separateTitle = false
        let centered = false
        let trailingAgent = !index.desktopShell || !index.richPages || width < 768 || session.page == nil
        #endif
        HStack(spacing: 6) {
            WorkspaceAction(title: ui("Chats"), icon: "sidebar.left", id: "chats") {
                openChats(width: width)
            }
            #if os(iOS)
            if computer, let client = session.client {
                WorkspaceChatScreenButton(client: client, session: session)
            }
            #endif
            if !separateTitle {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: session.page?.title(ui) ?? session.title).font(.headline)
                    Text(verbatim: session.host.name).font(.caption).foregroundStyle(Theme.secondaryText)
                }
                .lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge).allowsHitTesting(false)
                #if os(iOS)
                .frame(maxWidth: centered ? (width - nameWidth) / 2 - 72 : nil, alignment: .leading)
                #endif
            }
            Spacer(minLength: 0)
            if (session.loading || session.saving) && !centered { ProgressView().controlSize(.small) }
            menu(index)
            if trailingAgent {
                WorkspaceAction(title: index.agentName, icon: "person.crop.circle", id: "agent", selected: panel, size: 36, glyph: 24) {
                    openAgent(width: width)
                }
                .overlay {
                    AgentPortrait(image: session.portrait, size: 32).allowsHitTesting(false)
                }
            }
            #if os(iOS)
            WorkspaceAction(title: ui("Done"), icon: "xmark", id: "done") { dismiss() }
            #endif
        }
        .padding(.horizontal, 12)
        #if os(iOS)
        .frame(minHeight: centered ? 80 : 60)
        .overlay {
            if centered {
                Button { sheet = .agent } label: {
                    VStack(spacing: -9) {
                        AgentPortrait(image: session.portrait, size: 52)
                            .overlay {
                                if session.loading || session.saving {
                                    ProgressView().controlSize(.small).padding(5).background(.regularMaterial, in: Circle())
                                }
                            }
                        Text(verbatim: index.agentName)
                            .font(.subheadline.weight(.semibold)).lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(.regularMaterial, in: Capsule())
                    }
                    .frame(maxWidth: nameWidth).contentShape(Rectangle())
                    .shadow(color: .black.opacity(0.09), radius: 8, y: 2)
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(index.agentName)
                .accessibilityIdentifier("workspace.agent")
            }
        }
        #else
        .frame(minHeight: 60)
        .background { WorkspaceWindowHandle() }
        #endif
    }
}

struct WorkspaceRefresh: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession

    var body: some View {
        Button(ui("Refresh")) { session.reload += 1 }
            .disabled(session.loading || session.sending || session.saving).accessibilityIdentifier("workspace.refresh")
    }
}

struct WorkspaceChatList: View {
    @Environment(\.workspaceStrings) private var ui
    enum Return { case done, search, full(String) }
    struct Drawer {
        let close, search: () -> Void
    }

    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    var modal = false
    var drawer: Drawer?
    var leave: ((Return) -> Void)?
    @Environment(\.dismiss) private var dismiss
    #if os(macOS)
    @State private var hovered: String?
    @ScaledMetric(relativeTo: .body) private var rowSize: CGFloat = 14
    #endif
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .callout) private var noticeHeight: CGFloat = 46

    private var matches: [WorkspaceClient.Summary] {
        index.chats.filter { $0.id != index.main }
    }

    private func choose(_ target: WorkspaceSession.Selection) {
        guard !session.sending, session.pendingRerun == nil else { return }
        if drawer == nil || target != session.selection || session.page != nil || session.chatProblem != nil {
            session.select(target)
        }
        if let drawer { drawer.close() }
        else if modal { dismiss() }
    }

    var body: some View {
        contents
            .background(Color.workspaceBackground)
            .disabled(session.sending)
            .safeAreaInset(edge: .bottom, spacing: 0) { feedback }
            .sheet(item: Binding(get: { session.sideEditor?.modal == modal ? session.sideEditor : nil }, set: { next in
                if session.sideEditor?.modal == modal && !session.sending { session.sideEditor = next }
            })) { editor in
                WorkspaceSideSheet(editor: editor, session: session)
            }
    }

    @ViewBuilder private var contents: some View {
        #if os(iOS)
        if let drawer, let leave {
            WorkspacePhoneDrawer(session: session, index: index, drawer: drawer, leave: leave) { sideChats }
        } else { list }
        #else
        if let drawer { desktopList(drawer) }
        else { list }
        #endif
    }

    #if os(macOS)
    private func desktopList(_ drawer: Drawer) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Button(action: drawer.search) {
                        HStack(spacing: 8) {
                            Image("NavSearch").resizable().frame(width: 16, height: 16).accessibilityHidden(true)
                            Text(ui("Search")).font(.system(size: rowSize))
                        }
                        .padding(.horizontal, 13)
                        .frame(maxWidth: .infinity, minHeight: 35, alignment: .leading)
                        .foregroundStyle(Theme.workspaceSecondary)
                        .background(hovered == "search" ? Theme.desktopSelection : Color(light: 0xF4F4F4, dark: 0x333333), in: Capsule())
                        .overlay { Capsule().strokeBorder(Theme.desktopRule) }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).onHover { hover("search", $0) }
                    .accessibilityIdentifier("workspace.list-search")
                    if AppModel.shared.offersHosts {
                        WorkspaceHostPicker(session: session, close: drawer.close)
                    }
                }
                .padding(.bottom, 10)
                WorkspaceWhereLine(session: session, close: drawer.close)
                row(.main, ui("Main chat"), id: "main", summary: index.chats.first { $0.id == index.main })
                HStack(spacing: 4) {
                    Text(ui("Side chats")).font(.system(size: rowSize + 1, weight: .medium))
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { choose(.new) } label: {
                        Image("ChatPlus").resizable().frame(width: 17, height: 17)
                            .frame(width: 32, height: 32)
                            .background(hovered == "new" ? Theme.desktopSelection : .clear, in: Circle())
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).onHover { hover("new", $0) }
                    .help(ui("New chat")).accessibilityLabel(ui("New chat"))
                    .accessibilityIdentifier("workspace.new")
                }
                .foregroundStyle(Theme.workspaceSecondary).padding(.leading, 10).frame(minHeight: 36)
                sideChats
            }
            .padding(12).padding(.trailing, 1)
        }
        .scrollIndicators(.hidden)
        .accessibilityIdentifier("workspace.chat-list")
    }

    private func hover(_ id: String, _ inside: Bool) {
        if inside { hovered = id }
        else if hovered == id { hovered = nil }
    }
    #endif

    private var list: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                #if os(iOS)
                if index.richPages && session.page == nil, let leave {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: session.title).font(.headline)
                        Text(verbatim: session.host.name).font(.caption).foregroundStyle(Theme.secondaryText)
                    }
                    .lineLimit(1).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    Spacer(minLength: 0)
                    WorkspacePreviewMenu(session: session, leave: leave)
                } else {
                    title
                }
                #else
                title
                #endif
                WorkspaceAction(title: ui("New chat"), icon: "square.and.pencil", id: "new") { choose(.new) }
                if modal { WorkspaceAction(title: ui("Done"), icon: "xmark", id: "close-list") { dismiss() } }
            }
            .padding(.leading, 20).padding(.trailing, 10)
            .frame(minHeight: 60)
            #if os(macOS)
            .background { WorkspaceWindowHandle() }
            #endif
            #if os(macOS)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    row(.main, ui("Main chat"), id: "main", summary: index.chats.first { $0.id == index.main })
                    Text(ui("Side chats")).font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.secondaryText).padding(.horizontal, 12).padding(.vertical, 10)
                    sideChats
                }.padding(.horizontal, 12)
            }
            #else
            List {
                WorkspacePhonePages(session: session, index: index) { leave?(.search) }
                Section(ui("Side chats")) { sideChats }
            }
            .listStyle(.insetGrouped)
            #endif
        }
    }

    @ViewBuilder private var feedback: some View {
        if let message = session.sideNotice {
            Text(verbatim: message).font(.callout.weight(.medium)).multilineTextAlignment(.center)
                .padding(12).frame(maxWidth: .infinity, minHeight: noticeHeight).background(Color.workspaceBackground)
                .accessibilityIdentifier("workspace.side-notice")
                .task(id: message) {
                    try? await Task.sleep(for: .seconds(5))
                    if !Task.isCancelled, session.sideNotice == message { session.sideNotice = nil }
                }
        } else if drawer == nil, session.client?.nativeSideChats == true, !matches.isEmpty {
            Color.clear.frame(height: noticeHeight).allowsHitTesting(false)
        }
    }

    private var title: some View {
        HStack {
            Text(ui("Chats")).font(.headline)
            Spacer()
        }.allowsHitTesting(false)
    }

    @ViewBuilder private var sideChats: some View {
        let items = matches
        let drafts = session.discussions
        if drawer != nil && session.selection == .new && session.page == nil {
            row(.new, ui("New side chat"), id: "new-side")
        }
        ForEach(drafts, id: \.path) { draft in
            row(.discussion(draft.path), ui("Draft: \(draft.title)"), id: "discussion.\(draft.path)")
        }
        if drawer == nil && items.isEmpty && drafts.isEmpty {
            Text(ui("No side chats yet"))
                .font(.callout).foregroundStyle(Theme.secondaryText).padding(12)
        }
        ForEach(items) { chat in
            let title = chat.title.isEmpty ? ui("New chat") : chat.title
            if let review = chat.sideActions, review.id == chat.id, chat.visible, chat.mainChat != true, !chat.busy {
                WorkspaceSideRow(chat: chat, title: title, session: session, modal: modal,
                                 button: row(.side(chat.id), title, id: "side.\(chat.id)", summary: chat),
                                 desktop: drawer != nil && !modal)
                    .id(review.revision)
                    .listRowInsets(drawer == nil ? EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8) : EdgeInsets())
            } else { row(.side(chat.id), title, id: "side.\(chat.id)", summary: chat) }
        }
    }

    private func row(_ target: WorkspaceSession.Selection, _ label: String, id: String,
                     summary: WorkspaceClient.Summary? = nil) -> some View {
        let current = target == session.selection && (drawer == nil || session.page == nil)
        return Button { choose(target) } label: {
            HStack(spacing: 0) {
                if drawer == nil && summary?.favorite == true { Image(systemName: "pin.fill").font(.caption).padding(.trailing, 8) }
                Text(verbatim: label).lineLimit(typeSize.isAccessibilitySize && (summary?.sideActions != nil || drawer != nil) ? 3 : 1)
                    #if os(macOS)
                    .font(.system(size: drawer == nil ? 14 : rowSize))
                    #else
                    .font(drawer == nil ? .body : .callout.weight(.medium))
                    #endif
                Spacer(minLength: 0)
                if summary?.busy == true { ProgressView().controlSize(.small).padding(.leading, 8) }
                if summary?.review == true {
                    Text(ui("Review")).pageText(11, 16, .medium).foregroundStyle(Color(light: 0x9A5B00, dark: 0xFFB340)).padding(.horizontal, 7).padding(.vertical, 1)
                        .background(Color(light: 0xFFEFD6, dark: 0x3F2C0B), in: Capsule()).fixedSize().padding(.leading, 6).accessibilityIdentifier("workspace.chat-review.\(summary?.id ?? 0)")
                }
                if drawer != nil && summary?.favorite == true {
                    GlyphIcon("pin", size: 14).foregroundStyle(Theme.workspaceSecondary).padding(.leading, 6).accessibilityLabel(ui("Pinned"))
                }
                if let chat = target == .main ? index.main : summary?.id, let count = session.updateCounts?[chat] {
                    WorkspaceUnreadCount(count: count).padding(.leading, 8)
                } else if summary?.unread == true && (drawer != nil || summary?.busy != true) {
                    Circle().fill(session.palette.fill).frame(width: 8, height: 8).padding(.leading, 8).accessibilityLabel(ui("Unread"))
                }
            }
            #if os(macOS)
            .padding(.leading, drawer == nil ? 12 : 10)
            // Each chat keeps the room of its menu, also while it has none.
            .padding(.trailing, drawer == nil ? 12 : target != .main && summary != nil ? 44 : 10)
            .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
            .contentShape(Rectangle())
            .background(drawer == nil ? (current ? Theme.surface : .clear) :
                          (current || hovered == id ? Theme.desktopSelection : .clear),
                        in: RoundedRectangle(cornerRadius: 12, style: drawer == nil ? .continuous : .circular))
            #else
            .padding(.horizontal, drawer == nil ? 12 : 10)
            .frame(maxWidth: .infinity, minHeight: drawer == nil ? Theme.buttonHeight : 44)
            .contentShape(Rectangle())
            .background(current ? (drawer == nil ? Theme.surface : Color.drawerSelection) : Color.clear,
                        in: RoundedRectangle(cornerRadius: drawer == nil ? 12 : 14, style: .continuous))
            #endif
        }
        .buttonStyle(WorkspacePress())
        #if os(macOS)
        .onHover { if drawer != nil { hover(id, $0) } }
        .help(label)
        #endif
        .listRowInsets(drawer == nil ? EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8) : EdgeInsets())
        .accessibilityIdentifier("workspace.\(id)")
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}

private struct WorkspaceChat: View {
    @Environment(\.workspaceStrings) private var ui
    @Bindable var session: WorkspaceSession
    let narrow: Bool
    /// How much of the top a header floats over: the messages run behind it, and begin clear of it.
    let top: CGFloat
    /// Where that header ends just now.
    var below: CGFloat = 0
    var window: CGFloat = 0
    #if os(macOS)
    let desktop: Bool
    /// Beside a page, in the column a Space is made in: the message box floats, on one line.
    var beside = false
    @ScaledMetric(relativeTo: .body) private var messageSize: CGFloat = 15
    @State private var addHovered = false
    @State private var voiceHovered = false
    private var matchedBox: Bool { desktop }
    #else
    private var matchedBox: Bool { session.index?.richPages == true }
    #endif
    let covered: Bool
    let chooseModel: (_ recovering: Bool) -> Void
    @Binding var pressed: WorkspacePressedMessage?
    @Binding var selecting: WorkspacePressedMessage?
    @Environment(\.scenePhase) private var phase
    /// The end stays in view while more comes in, until the person scrolls up from it.
    @State private var following = true
    private final class Place {
        var minY: CGFloat = 0, height: CGFloat = 0
        /// A card that has just come is still being laid out until then; afterwards the reader's own place in it counts.
        var settled = ContinuousClock.now
    }
    @State private var place = Place()
    /// Far enough from the end for a button that leads there.
    @State private var far = false
    @State private var voice: WorkspaceVoiceMode?
    @State private var choosingVoice = false
    @State private var spoken = WorkspaceDictation(dictation: Dictation(engines: .apple))
    private var hears: Bool { WorkspaceRecognition.offered && session.index?.localSpeech == true }
    @State private var fileTarget: WorkspaceSession.Destination?
    #if os(iOS)
    @Binding var plus: WorkspacePlusAction?
    @State private var mediaPicker: NativeFilePicker?
    @State private var expandedDraft: WorkspaceSession.Selection?
    @State private var shortTranscript: (chat: Int, height: CGFloat)?
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.verticalSizeClass) private var heightClass
    @ScaledMetric(relativeTo: .body) private var wrapThreshold: CGFloat = 32
    private var reshape: Animation? { reduced ? nil : .timingCurve(0.33, 1, 0.68, 1, duration: 0.18) }
    #else
    @State private var choosingFiles = false
    @State private var photosOnly = false
    #endif
    @State private var upload: Task<Void, Never>?
    @State private var file: WorkspaceFile?
    @State private var chatTasks: [WorkspaceClient.ScheduledTask]?
    /// Decision 0304: requests whose steps a quote led to, while this chat is open.
    @State private var opened: Set<String> = []
    @State private var invokedSkill: WorkspaceClient.Collection.Row?
    @State private var choosingChatFile = false
    @State private var update: WorkspaceClient.AgentUpdate?
    @FocusState private var editing: Bool
    @State private var resumeEditing: WorkspaceSession.Destination?
    @State private var focusAfterReturn: Int?
    @State private var reviewingText = false
    @State private var services = WorkspaceServiceMenu()
    @Environment(\.dynamicTypeSize) private var typeSize

    private var chatCovered: Bool {
        #if os(iOS)
        if plus != nil || mediaPicker != nil { return true }
        #else
        if choosingFiles || session.insidePath != nil { return true }
        #endif
        return covered || reviewingText || pressed != nil || session.branchReview != nil || session.rerunReview != nil || update != nil || file != nil || invokedSkill != nil || choosingChatFile ||
            voice != nil || choosingVoice
    }

    private var reviewingDiscussion: Bool {
        if case .discussion = session.selection { return session.workbench == nil }
        return false
    }

    private var composerTask: WorkspaceClient.Chat? {
        guard matchedBox, session.delivery == nil, session.messageEdit == nil, session.pendingRerun == nil,
              session.outbox == nil, let chat = session.chat, chat.summary.id == session.chatID,
              chat.busy else { return nil }
        return chat
    }

    private var inlineQueue: Bool {
        #if os(macOS)
        desktop && session.index?.focusedComposer != true && typeSize < .xxLarge && session.chat?.steerable == true &&
            session.delivery == nil && session.outbox == nil
        #else
        false
        #endif
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                if let problem = session.chatProblem {
                    ContentUnavailableView {
                        Label(ui("Couldn’t open chat"), systemImage: "exclamationmark.bubble")
                    } description: { Text(ui(problem)) } actions: {
                        if let source = session.sourceWindow {
                            WorkspaceSourceBar(reply: source.isReply, latest: leaveSource)
                        } else {
                            Button(ui("Try Again")) { session.select(session.selection) }.accessibilityIdentifier("workspace.retry-chat")
                        }
                    }
                } else if let chat = session.chat {
                    if let source = session.sourceWindow {
                        WorkspaceSourceBar(reply: source.isReply, latest: leaveSource).padding(.top, top)
                    }
                    GeometryReader { viewport in
                        if let match = session.sourceWindow, session.sourceTranscript == nil {
                            WorkspaceSourceHistory(original: match)
                        } else {
                            transcript(chat, height: viewport.size.height, top: session.sourceWindow == nil ? top : 0)
                        }
                    }
                    .id(chat.summary.id)
                    .modifier(WorkspaceCodingRoom(session: session, chat: chat, top: session.sourceWindow == nil ? top : 0))
                } else if session.chatID != nil, let unsent = session.unsent {
                    // The first message of a chat, before there is anything of it to read.
                    VStack(spacing: 20) {
                        WorkspaceUnsentMessage(session: session, text: unsent.text, files: unsent.files, delivery: unsent.delivery)
                        if unsent.delivery == nil { WorkspaceWorkingDots(language: nil) }
                    }
                    .frame(maxWidth: session.index?.richPages == true ? 700 : 768).padding(.horizontal, 16).padding(.bottom, 8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                } else if session.chatID != nil {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ViewThatFits(in: .vertical) {
                        if reviewingDiscussion {
                            VStack(spacing: 8) {
                                Text(ui("Review draft")).font(.callout).foregroundStyle(Theme.secondaryText)
                                Text(verbatim: session.title).font(.title2.weight(.medium)).lineLimit(3)
                            }
                            .multilineTextAlignment(.center).padding(.horizontal, 20)
                        } else if matchedBox {
                            #if os(macOS)
                            if beside {
                                Text.pageTitle(ui("Start a conversation"), size: 22, spacing: 0).pageText(22, 28, .semibold).multilineTextAlignment(.center)
                                    .padding(.horizontal, 20).padding(.bottom, 2).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.new-title")
                            } else { startTitle }
                            #else
                            startTitle
                            #endif
                        } else {
                            Text(ui("How can I help?")).font(.title2.weight(.medium))
                        }
                        Color.clear.frame(height: 0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .overlay { WorkspaceToasts(session: session, top: below + 8, bottom: 0, window: window) }
            composer.layoutPriority(1)
                .overlay(alignment: .top) {
                    WorkspaceGoneNote(session: session, visible: !chatCovered).alignmentGuide(.top) { $0[.bottom] + 8 }
                }
                #if os(iOS)
                .contentShape(Rectangle())
                .disabled(mediaPicker != nil)
                #endif
        }
        .task(id: phase == .active ? session.chatRequest : -1) { if phase == .active { await session.readChat() } }
        .task(id: phase == .active && session.index?.nativeReadAloud == true ? session.reload : nil) {
            if phase == .active { await session.reader.prepare(in: session) }
        }
        .onChange(of: covered || voice != nil || file != nil || mediaSelected || session.rerunReview != nil) { _, blocked in
            if blocked { session.reader.stop() }
        }
        .task(id: phase == .active ? session.chatID : nil) {
            if phase == .active { await session.checkOutbox() }
        }
        .onChange(of: session.chat?.blocks.last) { _, _ in
            if session.outbox != nil { Task { await session.checkOutbox() } }
        }
        .sheet(item: $voice) { mode in
            WorkspaceVoiceView(mode: mode, session: session)
        }
        .sheet(isPresented: $reviewingText) { WorkspaceRerunText(session: session) }
        .modifier(WorkspaceChatOpenings(file: $file, session: session, covered: chatCovered) { editing = true })
        .sheet(item: $invokedSkill) { item in
            if let client = session.client {
                WorkspaceSkillDetails(name: item.id, client: client, session: session) { invokedSkill = nil }
            }
        }
        #if os(iOS)
        .fullScreenCover(item: $update, content: updateDetail)
        .onChange(of: plus) { _, choice in
            guard let choice else { fileTarget = nil; return }
            guard choice != .menu else { return }
            defer { plus = nil; fileTarget = nil }
            guard phase == .active, !covered, fileTarget == session.destination,
                  let client = session.client, session.uses(client) else {
                session.notice = WorkspaceClient.Issue.route.resource
                return
            }
            switch choice {
            case .menu: break
            case .camera: chooseMedia(.camera)
            case .photos: chooseMedia(.photos)
            case .videos: chooseMedia(.videos)
            case .files: chooseMedia(.files)
            case .services where session.offersServices && !session.needsServiceCheck:
                services.start(in: session)
                resumeEditing = session.destination
            case .talk where session.index?.talk == true && session.index?.voiceInput == true &&
                fileTarget != nil && session.chat?.pendingPrompt == nil: voice = .talk
            case .model where session.index?.modelChoice == true: chooseModel(false)
            case .talk, .model, .services: session.notice = WorkspaceClient.Issue.route.resource
            }
        }
        #else
        .sheet(item: $update, content: updateDetail)
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: photosOnly ? [.image, .movie] : [.data], allowsMultipleSelection: true) { result in
            guard let target = fileTarget else { return }
            fileTarget = nil
            switch result {
            case .success(let urls): upload = Task { await session.attach(urls, to: target) }
            case .failure(let error): session.notice = WorkspaceStrings.failure(error)
            }
        }
        #endif
        .onDisappear { upload?.cancel(); session.reader.stop() }
        .onChange(of: chatCovered) { _, presented in
            if presented {
                focusAfterReturn = nil
                resumeEditing = editing ? session.destination : nil
                editing = false
            } else {
                if let resumeEditing, resumeEditing == session.destination, phase == .active { editing = true }
                resumeEditing = nil
            }
        }
        .onChange(of: session.quote) { _, quote in if quote != nil && !chatCovered { editing = true } }
        .onChange(of: session.wantsWriting) { _, _ in if !chatCovered { editing = true } }
        .onChange(of: session.chatID) { _, _ in session.shownCard = nil }
        .modifier(WorkspaceCardShelf(session: session))
        #if os(macOS)
        .modifier(DroppedFiles(session: session, covered: chatCovered, editing: editing) { urls, place in upload = Task { await session.attach(urls, to: place) } })
        #endif
        .onChange(of: session.sourceWindow?.isReply) { _, active in if active == true { editing = false } }
        .onChange(of: session.chat?.summary.id) { _, id in
            invokedSkill = nil
            guard let id, focusAfterReturn == id else { return }
            focusAfterReturn = nil
            if !chatCovered, phase == .active, session.chatID == id, session.sourceWindow == nil { editing = true }
        }
        .onChange(of: session.messageEdit?.choice) { _, choice in
            if choice != nil && !chatCovered { editing = true }
        }
        .onChange(of: session.selection) { _, _ in
            following = true
            opened = []
            invokedSkill = nil
            choosingChatFile = false
            resumeEditing = nil
            focusAfterReturn = nil
            services = WorkspaceServiceMenu()
        }
        .onChange(of: session.chatFiles) { _, _ in choosingChatFile = false }
        .onChange(of: session.index?.showActivity) { _, _ in opened = [] }
        .onChange(of: phase) { _, next in if next != .active { choosingChatFile = false; session.reader.stop() } }
        .modifier(WorkspaceDictating(spoken: spoken, session: session, offered: hears, covered: chatCovered))
    }

    private func leaveSource() {
        if session.sourceWindow?.isReply == true { focusAfterReturn = session.chatID }
        session.returnToLatest()
    }

    private var mediaSelected: Bool {
        #if os(iOS)
        mediaPicker != nil
        #else
        choosingFiles
        #endif
    }

    @ViewBuilder private func updateDetail(_ item: WorkspaceClient.AgentUpdate) -> some View {
        if let client = session.client {
            WorkspaceUpdateView(original: item, client: client, session: session, latest: {
                session.chatUpdates?.cards.first { $0.id == item.id }
            }, fromChat: true) { _ in }
        }
    }

    /// The Host sends the latest part of a chat, short enough to be laid out whole: a lazy stack guesses the heights above and can't keep to the end while pictures come in.
    @ViewBuilder private func transcriptStack<Rows: View>(whole: Bool, @ViewBuilder rows: () -> Rows) -> some View {
        if whole { VStack(spacing: 0, content: rows) }
        else { LazyVStack(spacing: 0, content: rows) }
    }

    private func transcript(_ chat: WorkspaceClient.Chat, height: CGFloat, top: CGFloat) -> some View {
        ScrollViewReader { reader in
            #if os(iOS)
            let measured = shortTranscript.flatMap { $0.chat == chat.summary.id ? $0.height : nil }
            let viewport = min(measured ?? height, height)
            #else
            let viewport = height
            #endif
            let requests = session.sourceTranscript?.requests ?? chat.requests
            let quoted = session.quoted?.source
            let whole = requests.reduce(0) { $0 + $1.body.count } <= 600
            // A card that waits is read from its top where it doesn't fit; the person's own work on a page goes on below it.
            let readPrompt = session.sourceWindow == nil && chat.pendingPrompt?.handedOff != true ? chat.pendingPrompt.flatMap { waits in chat.blocks.contains { $0.kind.promptId == waits.id } ? waits.id : nil } : nil
            let toEnd = { if let readPrompt { reader.scrollTo("read." + readPrompt, anchor: .top) } else { reader.scrollTo("end", anchor: .bottom) } }
            ScrollView {
                transcriptStack(whole: whole) {
                    ForEach(requests) { request in
                        let replyText = session.index?.richPages == true ? request.replyText : "", latest = request.id == requests.last?.id
                        Group {
                            if let header = request.header { row(header, in: chat) }
                            if !(latest && chat.busy), request.worked, session.index?.lists(request) ?? request.recorded || request.recorded && opened.contains(request.id) {
                                WorkspaceActivity(request: request, shown: request.holds(remark: quoted) ? quoted : nil, told: session.index?.clearStatus == true,
                                                  open: { openFile($0, in: chat.summary.id) }) { opened.remove(request.id) }
                                    .id("activity." + request.id)
                            }
                        }
                        .padding(.bottom, 20)
                        ForEach(Array(request.rows.enumerated()), id: \.element.id) { index, item in
                            Group {
                                switch item {
                                case .block(let block): row(block, in: chat, replyText: replyText, latest: latest, asked: request.header)
                                case .allowed(let line): WorkspaceStandingLine(line: line, chat: chat, session: session)
                                case .tasks(let tasks):
                                    if let client = session.client {
                                        ForEach(tasks) { created in
                                            WorkspaceTaskCard(created: created, task: chatTasks?.first { $0.id == created.id }, read: chatTasks != nil, session: session, client: client)
                                        }
                                    }
                                }
                            }
                            // The parts of one reply stand a little closer than separate messages.
                            .padding(.bottom, index + 1 < request.rows.count && item.speaks && request.rows[index + 1].speaks ? 16 : 20)
                        }
                    }
                    if session.sourceWindow == nil {
                        Group {
                            footer(chat)
                            ForEach(session.chatUpdates?.cards ?? []) { item in
                                WorkspaceChatUpdate(item: item) { update = item }
                            }
                        }
                        .padding(.bottom, 20)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .scrollView(axis: .vertical)) } action: { frame in
                    guard session.sourceWindow == nil else { return }
                    let grew = frame.height != place.height, up = frame.minY > place.minY + 0.5
                    place.minY = frame.minY
                    place.height = frame.height
                    // A little above the end still counts as being there. More below, or a picture that came in above, doesn't push it away; a reader further up stays where they are.
                    if grew, following {
                        // What a press opened moves nothing.
                        if CardFolding.holds(following: following) { following = frame.maxY - height <= 61 } else if readPrompt == nil || .now < place.settled { toEnd() }
                    }
                    else if frame.maxY - height <= 61 { if !following { following = true } }
                    else if up, following { following = false }
                    if far != (frame.maxY - height > 173) { far.toggle() }
                }
                .environment(\.namedFiles, NamedFiles(session: session, folder: "conversations/\(chat.summary.id)", open: { openFile($0, in: chat.summary.id) }, visit: { session.navigate($0) }))
                .frame(maxWidth: session.index?.richPages == true ? 700 : 768).padding(.horizontal, 16).padding(.top, 6)
                #if os(macOS)
                // The last message ends 8 points above the message box's own room.
                .padding(.bottom, -13)
                #else
                .onGeometryChange(for: CGFloat?.self) { proxy in
                    let content = proxy.size.height.rounded(.up) + top
                    return content < height ? content : nil
                } action: { size in
                    guard session.chatID == chat.summary.id else { return }
                    shortTranscript = size.map { (chat.summary.id, $0) }
                }
                #endif
                .frame(maxWidth: .infinity, minHeight: max(0, viewport - top), alignment: .bottom)
            }
            .contentMargins(.top, top, for: .scrollContent)
            .listAnchor(readPrompt == nil ? .bottom : .top, stays: CardFolding.holds(following: following))
            #if os(iOS)
            .frame(height: viewport)
            .frame(height: height, alignment: .bottom)
            #endif
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("workspace.transcript")
            .overlay(alignment: .bottom) {
                if far, session.sourceWindow == nil {
                    Button {
                        following = true
                        withAnimation(.easeOut(duration: 0.25)) { reader.scrollTo("end", anchor: .bottom) }
                    } label: {
                        GlyphIcon("down", size: 18).foregroundStyle(Theme.text).frame(width: 40, height: 40).background(Theme.raised, in: Circle())
                            .overlay { Circle().strokeBorder(Theme.cardRule).allowsHitTesting(false) }.shadow(color: .black.opacity(0.1), radius: 8, y: 4).contentShape(Circle())
                    }
                    .buttonStyle(WorkspacePress()).help(ui("Jump to the latest")).accessibilityLabel(ui("Jump to the latest")).accessibilityIdentifier("workspace.latest")
                    .padding(.bottom, 4).transition(.opacity)
                }
            }
            .animation(.easeOut(duration: 0.2), value: far)
            .backgroundPreferenceValue(WorkspaceChatBounds.self) { frames in
                if AppModel.nativeChatUpdates {
                    WorkspaceChatReadObserver(session: session, frames: frames, covered: chatCovered)
                }
            }
            .task(id: session.sourceWindow?.id) {
                guard chat.summary.id == session.chatID, !Task.isCancelled,
                      let id = session.sourceTranscript?.id, let source = session.sourceWindow else { return }
                following = false
                reader.scrollTo(id, anchor: source.isReply ? .top : .center)
            }
            .task(id: session.quoted) {
                guard let quoted else { return }
                following = false
                if let steps = requests.first(where: { $0.holds(remark: quoted) }) {
                    if session.index?.lists(steps) == false, opened.insert(steps.id).inserted { try? await Task.sleep(for: .milliseconds(80)) }
                    // A remark is found once its steps are open, and there may be more of them than fit on the screen.
                    reader.scrollTo("activity." + steps.id, anchor: .top)
                    try? await Task.sleep(for: .milliseconds(150))
                    reader.scrollTo("remark." + quoted, anchor: .center)
                } else if let block = chat.searchBlock(quoted) {
                    reader.scrollTo(block.id, anchor: .center)
                }
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { session.quoted = nil }
            }
            .onChange(of: session.sourceWindow?.id) { old, next in
                if old != nil && next == nil { following = true; reader.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: readPrompt, initial: true) { old, next in
                if let next {
                    following = true
                    place.settled = .now + .seconds(1)
                    reader.scrollTo("read." + next, anchor: .top)
                } else if old != nil && session.sourceWindow == nil {
                    following = true
                    reader.scrollTo("end", anchor: .bottom)
                }
            }
            .onChange(of: typeSize) { _, _ in
                if let readPrompt { reader.scrollTo("read." + readPrompt, anchor: .top) }
            }
            .task(id: chat.summary.unread && !chat.busy && phase == .active && !chatCovered && session.sourceWindow == nil) {
                if phase == .active && chat.summary.unread && !chat.busy && !chatCovered && session.sourceWindow == nil {
                    await session.markRead(chat.summary.id)
                }
            }
            .onChange(of: chat.blocks.last) { _, _ in if following && session.sourceWindow == nil { toEnd() } }
            .onChange(of: chat.queued) { _, _ in if following && session.sourceWindow == nil { toEnd() } }
            .onChange(of: session.unsent != nil) { _, sent in if sent && session.sourceWindow == nil { following = true; toEnd() } }
            .task(id: "\(requests.flatMap(\.tasks).map(\.id).joined(separator: ","))-\(session.taskRevision)-\(session.reload)") {
                guard requests.contains(where: { !$0.tasks.isEmpty }), let client = session.client else { chatTasks = nil; return }
                if let current = try? await client.scheduledTasks(includeReminders: false), !Task.isCancelled, session.uses(client) { chatTasks = current }
            }
        }
    }

    private func failure(_ message: String, issue: String?, id: String, chat: WorkspaceClient.Chat, latest: Bool, asked: WorkspaceClient.Block? = nil) -> some View {
        let recovery: WorkspaceRunFailure.Recovery = !latest || chat.busy ? .past : chat.modelChanged == true ? .changed : .current
        let entry = recovery == .current && !["model_policy", "model_access", "model_credits", "model_context", "provider_auth", "model_missing"].contains(issue) ? asked?.kind.entry : nil
        return WorkspaceRunFailure(message: message, issue: issue, recovery: recovery, id: id, session: session, model: chat.summary.model,
                                   retry: entry.map { entry in { Task { await session.retryReply(entry, in: chat.summary.id) } } }) {
            guard session.canChooseModel, session.chatID == chat.summary.id else { return }
            chooseModel(true)
        }
    }

    private func openSkill(_ name: String, in chat: Int) {
        guard let client = session.client, session.uses(client), !chatCovered, session.page == nil, session.chatID == chat else {
            session.notice = WorkspaceClient.Issue.replaced.resource
            return
        }
        invokedSkill = .init(id: name, title: "/\(name)", body: "", path: nil)
    }

    private func addFiles() {
        #if os(iOS)
        fileTarget = session.destination
        plus = .menu
        #else
        pickFiles(photos: false)
        #endif
    }

    @ViewBuilder private func row(_ block: WorkspaceClient.Block, in chat: WorkspaceClient.Chat,
                                  replyText: String = "", latest: Bool = false, asked: WorkspaceClient.Block? = nil) -> some View {
        let item = block.kind.items?.first
        if let schedule = block.kind.schedule { WorkspaceScheduleBubble(name: schedule, id: block.id).id(block.id) }
        else if let note = block.note, note.kind == "scheduled" { WorkspaceTrigger(text: ui["transcriptSchedule", ["name": note.name ?? ""]], id: block.id).id(block.id) }
        else if let generation = block.generation {
            let words = ui[generation == "feed" ? "feedUpdateRequested" : "ideasRequested"]
            Group {
                if let asked = block.kind.text, !asked.isEmpty { WorkspaceGenerationBubble(title: words, text: asked, id: block.id, accent: session.palette) { session.copyMessage(asked) } } else { WorkspaceTrigger(text: words, id: block.id) }
            }
            .searchOutline(session.sourceWindow?.matches(block) == true).id(block.id)
        }
        let richSender = session.index?.richPages == true && block.fromPerson
        let grouped = richSender && (block.kind.skill != nil || block.kind.files?.isEmpty == false || block.kind.quote != nil)
        if !grouped { sentQuote(block) }
        if grouped {
            VStack(alignment: .trailing, spacing: 6) {
                sentQuote(block)
                if let skill = block.kind.skill {
                    WorkspaceInvokedSkill(name: skill.name, blockID: block.id) {
                        guard let client = session.client, session.uses(client), !chatCovered, session.page == nil,
                              session.chatID == chat.summary.id, session.chat?.blocks.contains(block) == true else {
                            session.notice = WorkspaceClient.Issue.replaced.resource
                            return
                        }
                        invokedSkill = .init(id: skill.name, title: "/\(skill.name)", body: "", path: nil)
                    }
                    .disabled(chatCovered || session.sourceWindow != nil)
                }
                if let files = block.kind.files, !files.isEmpty {
                    WorkspaceSentFiles(paths: files, blockID: block.id) { path in
                        openFile(path, in: chat.summary.id)
                    }
                }
                if let message = block.kind.skill?.argument ?? block.message(ui), !message.isEmpty {
                    bubble(message, block: block, chat: chat, replyText: replyText)
                }
            }
            .id(block.id)
        } else if block.fromPerson, let files = block.kind.files, !files.isEmpty {
            ForEach(Array(files.enumerated()), id: \.offset) { index, path in
                Button {
                    openFile(path, in: chat.summary.id)
                } label: {
                    Label((path as NSString).lastPathComponent, systemImage: WorkspaceFile.symbol(path))
                        .lineLimit(1).padding(.horizontal, 14).frame(minHeight: Theme.buttonHeight)
                        .background(Theme.surface, in: Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.file.\(block.id).\(index)")
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        if let failed = block.failure {
            if failed.message == "Stopped." {
                let words = WorkspaceClient.Block.Kind.language(chat.language).map(WorkspaceStrings.init(language:)) ?? ui
                Text(verbatim: words["stopped"]).pageText(17, 27).foregroundStyle(Theme.runDanger).modifier(FailureLine()).id(block.id).accessibilityIdentifier("workspace.stopped.\(block.id)")
            } else { failure(failed.message, issue: block.kind.modelIssue, id: block.id, chat: chat, latest: latest, asked: asked).id(block.id) }
        } else if let note = block.note, note.isUpdate {
            WorkspaceNote(note: note, session: session, latest: chat.blocks.last { !$0.alone && $0.note?.kind != "finished" }?.id == block.id && !chat.busy).id(block.id)
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == block.id ? [.result: $0] : [:] }
        } else if !grouped, let message = block.message(ui), !message.isEmpty {
            bubble(message, block: block, chat: chat, replyText: replyText).id(block.id)
        }
        if block.fromPerson, block.kind.steer == true {
            Text(ui("Read by agent")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .trailing).padding(.top, -10)
                .accessibilityIdentifier("workspace.steer-received.\(block.id)")
        }
        if block.kind.type == "toolStopped" {
            // Said in the language of the request.
            let words = (block.kind.spoken ?? WorkspaceClient.Block.Kind.language(chat.language)).map(WorkspaceStrings.init(language:)) ?? ui
            Text(page: words["operationStopped"]).pageText(17, 27).foregroundStyle(Theme.workspaceSecondary).padding(.vertical, 17).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("workspace.stopped.\(block.id)")
        }
        if block.message(ui)?.isEmpty != false, let told = told(block, chat: chat) { told }
        if let learned = block.learned { WorkspaceSkillNote(learned: learned, chat: chat.summary.id, session: session) { openSkill($0, in: chat.summary.id) } }
        else if let note = block.note, note.kind == "settings" { WorkspaceSettingsLink(note: note, session: session) }
        else if let card = block.review { if session.index?.coding.reviews == true { WorkspaceReviewCard(card: card, chat: chat.summary.id, session: session).id(block.id) } }
        else if let page = item?.page { WorkspacePageItem(page: page, session: session) }
        else if let card = item?.phoneCard { WorkspacePhoneCard(card: card, chat: chat.summary.id, session: session, addFiles: addFiles) }
        else if let card = item?.combineCard { WorkspaceCombineCard(card: card, session: session) }
        else if let path = item?.downloadedText { WorkspaceDownloadedText(path: path, chat: chat.summary.id, session: session) { openFile($0, in: chat.summary.id) } }
        else if block.kind.type == "confirm" {
            if let prompt = chat.pendingPrompt, block.kind.promptId == prompt.id {
                WorkspaceDecisionCard(session: session, chat: chat, prompt: prompt, block: block).id(prompt.id)
                    // Where the list stops for a card that is taller than the room there is: a little of what is above it stays in sight.
                    .background(alignment: .top) { Color.clear.frame(height: 12).id("read." + prompt.id).offset(y: -12) }
                    .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == block.id ? [.result: $0] : [:] }
            } else { WorkspaceAnsweredChoice(kind: block.kind) }
        }
    }

    private func openFile(_ path: String, in id: Int) {
        guard let client = session.client, session.uses(client), !chatCovered, session.page == nil,
              session.chatID == id, session.chat?.summary.id == id, WorkspaceClient.Document.validPath(path) else {
            session.notice = "The original item isn’t available. Nothing was recreated."
            return
        }
        if WorkspaceFile.supports(path) { file = WorkspaceFile(path: path) }
        else { Task { await session.keep(path) } }
    }

    @ViewBuilder private func footer(_ chat: WorkspaceClient.Chat) -> some View {
        if let unsent = session.unsent { WorkspaceUnsentMessage(session: session, text: unsent.text, files: unsent.files, delivery: unsent.delivery) }
        ForEach(chat.queued?.filter { $0.held != true || $0.manual == true } ?? []) { item in
            WorkspaceWaitingMessage(session: session, item: item, chatID: chat.summary.id) { openFile($0, in: chat.summary.id) }
        }
        if session.index?.richPages == true, chat.messageActions?.limited == true {
            Text(page: ui["mrActionsLimited"]).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 13).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("workspace.message-actions-limited")
        }
        if session.unsent.map({ $0.delivery == nil }) == true && chat.queued?.isEmpty != false || chat.busy && !chat.writing, chat.pendingPrompt == nil || chat.pendingPrompt?.handedOff == true {
            WorkspaceWorkingDots(language: chat.language)
        }
        if let error = chat.error, !chat.busy, !chat.lastTurnFailed {
            failure(error, issue: chat.modelIssue, id: "reply", chat: chat, latest: true)
        }
        ForEach(chat.background ?? []) { card in
            WorkspaceBesideCard(session: session, chat: chat, card: card)
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == card.id ? [.result: $0] : [:] }
        }
    }

    @ViewBuilder private func bubble(_ message: String, block: WorkspaceClient.Block, chat: WorkspaceClient.Chat, replyText: String) -> some View {
        let replyText = block.alone ? message : replyText
        if let progress = block.kind.items?.first, progress.progress != nil {
            // On its way: not a message yet, so nothing can be done with it.
            if session.index?.clearStatus == true {
                WorkspaceReply(text: message, block: block, chat: chat, session: session, item: nil, pressed: $pressed, selecting: $selecting).containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(0, min(602, width - 32)) }
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.message.\(block.id)")
            } else { WorkspaceProgressLine(text: message, id: block.id) }
        } else { WorkspaceMessageRow(session: session, block: block, chat: chat, message: message,
                            item: session.index?.richPages == true ? chat.pressedMessage(for: block, replyText: replyText) : nil,
                            pressed: $pressed, selecting: $selecting, told: told(block, chat: chat)) }
    }

    private func told(_ block: WorkspaceClient.Block, chat: WorkspaceClient.Chat) -> AnyView? {
        if let item = block.kind.items?.first, let task = item.opens { return AnyView(WorkspaceOpenTask(chat: task, name: item.beside?.name ?? "", session: session).padding(.top, 10)) }
        return block.toldSkills.map { told in AnyView(WorkspaceSkillLine(told: told) { openSkill($0, in: chat.summary.id) }.padding(.bottom, -4)) }
    }

    @ViewBuilder private func sentQuote(_ block: WorkspaceClient.Block) -> some View {
        if block.fromPerson, let quote = block.kind.quote, let ref = block.kind.reply {
            WorkspaceSentQuote(text: quote.text, id: block.id) { Task { await session.openQuoted(ref) } }
                .disabled(chatCovered || session.sourceWindow != nil)
        }
    }

    /// A model that is gone or can't answer now: why, and what helps. The draft stays.
    @ViewBuilder private var sendGuidance: some View {
        if let trouble = session.modelTrouble {
            VStack(alignment: .leading, spacing: 2) {
                Text(page: trouble.text).pageText(13, 18).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.model-trouble")
                HStack(spacing: 14) {
                    guide(ui["errOpenModels"], "model-recovery") { session.navigate("settings/models" + (trouble.connection.map { "?connection=" + ComputerAPI.segment($0) } ?? "")) }
                    if trouble.choices { guide(ui[session.route == nil ? "modelChoose" : "modelChooseAnother"], "model-recovery-choose") { chooseModel(false) } }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 10).padding(.top, 12).accessibilityElement(children: .contain)
        } else if session.delivery == nil && !session.routeReady && !session.sending && !session.offline && session.chat?.busy != true &&
                    (session.chatID == nil || session.chat != nil) && session.settings.state?.misses(session.route) != true {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: [session.route.map { ui("Unavailable · \($0.provider)") }, ui("Choose a connection before sending. Your draft stays here.")].compactMap { $0 }.joined(separator: ". "))
                    .pageText(13, 18).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                Button { session.navigate("settings/models") } label: { Text(ui("Open model settings")).pageText(13, 18).underline().foregroundStyle(Theme.link).contentShape(Rectangle()) }
                    .buttonStyle(WorkspacePress()).fixedSize().accessibilityIdentifier("workspace.model-recovery")
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 10).padding(.top, 12).accessibilityElement(children: .contain)
        }
    }

    private func guide(_ title: String, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(page: title).pageText(13, 18).underline().foregroundStyle(Theme.link) }
            .buttonStyle(WorkspacePress()).fixedSize().reach(7).accessibilityIdentifier("workspace.\(id)")
    }

    private var startTitle: some View {
        Text(ui("Start a conversation"))
            .font(.title2.weight(.semibold)).multilineTextAlignment(.center)
            .padding(.horizontal, 20).accessibilityIdentifier("workspace.new-title")
    }

    private var composer: some View {
        let target = session.messageEdit == nil ? session.chat?.queueTarget : nil
        return VStack(spacing: 0) {
            Group {
                if case let .refused(review, message) = session.feedback, review.id == session.chatID {
                    WorkspaceRerunWarning(message: ui(message)) { reload in
                        session.dismissRefusal(review, reload: reload)
                    }
                    .disabled(chatCovered || session.sending)
                }
                if let trouble = spoken.trouble {
                    let why = WorkspaceRecognition.explain(trouble, ui)
                    HStack(spacing: 12) {
                        Text(verbatim: why.text).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.dictation-note")
                        if let speech = why.settings {
                            Button { SpeechSettings.open(speech) } label: {
                                Text(ui("Open Settings")).fontWeight(.medium).lineLimit(1).fixedSize().frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).foregroundStyle(Theme.workspaceAccent).accessibilityIdentifier("workspace.dictation-settings")
                        }
                    }
                    .font(.callout)
                }
                if session.recoveryText != nil && !session.sending {
                    HStack(spacing: 18) {
                        if let pending = session.pendingRerun {
                            Button { Task { await session.rerun(pending) } } label: {
                                Text(ui("Check now")).frame(minHeight: 44).contentShape(Rectangle())
                            }.accessibilityIdentifier("workspace.rerun-check")
                        }
                        Button { reviewingText = true } label: {
                            Text(ui("Review draft")).frame(minHeight: 44).contentShape(Rectangle())
                        }.accessibilityIdentifier("workspace.rerun-review")
                    }
                    .font(.callout.weight(.medium)).buttonStyle(WorkspacePress())
                }
                if let problem = session.readProblem { WorkspaceChatReadProblem(session: session, problem: problem) }
                if session.reader.source != nil { WorkspaceReadingBar(session: session) }
                if let state = session.outbox {
                    WorkspaceOutboxStatus(session: session, state: state)
                } else if let target, session.delivery == nil, !inlineQueue {
                    WorkspaceQueueOptions(session: session, target: target)
                        .disabled(chatCovered)
                }
            }
            .padding(.bottom, 8)
            if session.messageEdit != nil || session.offersServices || !session.stagedServices.isEmpty && session.chatID == nil ||
                session.index?.richPages == true && session.index?.focusedComposer != true && !session.chatFiles.isEmpty {
                WorkspaceServiceBar(menu: services, session: session, editing: $editing, covered: chatCovered,
                                    choosingFile: $choosingChatFile, openFile: openFile)
            }
            WorkspaceDraftAccessories(session: session) { upload?.cancel() }.padding(.bottom, 8)
            messageBox(target: target, review: reviewingDiscussion || session.hasMainRequest)
        }
        #if os(iOS)
        .frame(maxWidth: 768).padding(.horizontal, 10).padding(.bottom, 8)
        .padding(.top, session.index?.richPages == true && session.chat != nil ? 0 : 8)
        #else
        .frame(maxWidth: 768).padding(.horizontal, beside ? 10 : 16).padding(.trailing, beside ? 1 : 0)
        .padding(.top, desktop ? 8 : 12).padding(.bottom, desktop ? 16 : 12)
        #endif
    }

    private var messagePrompt: String {
        if spoken.active { return ui("Listening…") }
        guard matchedBox, let name = (Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") ??
            Bundle.main.object(forInfoDictionaryKey: "CFBundleName")) as? String, !name.isEmpty else {
            return ui("Message")
        }
        return ui("Message \(name)")
    }

    @ViewBuilder private var replyPreview: some View {
        if session.index?.richPages == true, let quote = session.quote {
            WorkspaceReplyPreview(session: session, quote: quote, covered: chatCovered || phase != .active) {
                if session.sourceWindow?.isReply == true { focusAfterReturn = session.chatID }
                else { editing = true }
                session.cancelReply()
            }
            .id(quote.ref)
            .padding(.horizontal, 16).padding(.top, 12)
        }
    }

    private func messageBox(target: String?, review: Bool) -> some View {
        let waits = !session.typesAhead && (session.sending || session.delivery != nil)
        let disabled = chatCovered || waits || session.pendingRerun != nil || (session.chatID != nil && session.chat == nil)
        let tools = session.messageEdit == nil && session.pendingRerun == nil, busy = session.sending || session.delivery != nil
        #if os(iOS)
        let card = review || typeSize >= .xxLarge || expandedDraft == session.selection
        let layout = card ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0)) : AnyLayout(HStackLayout(spacing: 4))
        let actionSpacing: CGFloat = 8
        let send = composerTask != nil || session.sending || session.delivery != nil || !session.files.isEmpty || session.text.contains { !$0.isWhitespace }
        #else
        let stacked = narrow && !beside || review || typeSize >= .xxLarge
        let actionSpacing: CGFloat = beside ? 6 : desktop ? 4 : 8
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4)) :
            AnyLayout(HStackLayout(alignment: desktop ? .center : .bottom, spacing: beside ? 2 : actionSpacing))
        #endif
        let row = layout {
            #if os(iOS)
            phoneEditor(card: card).disabled(disabled)
            #else
            if desktop && !stacked {
                if spoken.active { spokenCancel } else if tools { attachmentAction.allowsHitTesting(!busy) }
            }
            macEditor(target: target, review: review).disabled(disabled)
            #endif
            HStack(spacing: actionSpacing) {
                if spoken.active {
                    #if os(macOS)
                    if !desktop || stacked { spokenCancel }
                    #endif
                    WorkspaceWaveform(spoken: spoken).frame(width: narrow ? 72 : 120).padding(.trailing, 4)
                    spokenDone
                } else {
                    #if os(macOS)
                    if tools && (!desktop || stacked) { attachmentAction.allowsHitTesting(!busy) }
                    #endif
                    if session.index?.voiceInput == true && tools { voiceMenu.allowsHitTesting(!busy) }
                    #if os(iOS)
                    if send { primaryAction(target).transition(.scale(scale: 0.4).combined(with: .opacity)) }
                    #else
                    primaryAction(target)
                    #endif
                }
            }
            #if os(iOS)
            .frame(minHeight: Theme.buttonHeight)
            .animation(reduced ? nil : .easeOut(duration: 0.16), value: send)
            #endif
            .fixedSize(horizontal: true, vertical: false)
        }
        .fixedSize(horizontal: false, vertical: true)
        .onKeyPress(.escape) {
            if spoken.active { spoken.cancel(); return .handled }
            return editing && !chatCovered ? services.dismiss(in: session) : .ignored
        }
        .onKeyPress(.upArrow) { editing && !chatCovered ? services.move(-1, in: session) : .ignored }
        .onKeyPress(.downArrow) { editing && !chatCovered ? services.move(1, in: session) : .ignored }
        .onKeyPress(.tab) {
            editing && !chatCovered && services.accept(in: session, resume: { editing = true }) ? .handled : .ignored
        }
        #if os(iOS)
        return VStack(spacing: 0) {
            sendGuidance
            replyPreview.padding(.leading, 9).padding(.trailing, 8)
            row.overlay(alignment: .bottomLeading) { if spoken.active { spokenCancel } else if tools { attachmentAction.allowsHitTesting(!busy) } }
                .padding(.leading, 4).padding(.trailing, 8)
        }
        .background {
            let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)
            shape.fill(Color(light: 0xFFFFFF, dark: 0x2A2A2E))
                .shadow(color: Color.black.opacity(0.1), radius: 12, y: 5)
                .overlay { shape.strokeBorder(editing ? Theme.accent.opacity(0.6) : Theme.outline, lineWidth: editing ? 1 : 0.5) }
        }
        #else
        let shape = RoundedRectangle(cornerRadius: desktop ? 29 : 28, style: desktop ? .circular : .continuous)
        return VStack(spacing: 0) {
            sendGuidance
            replyPreview
            row.frame(minHeight: beside ? 49 : desktop ? 58 : nil)
            if let target, inlineQueue {
                WorkspaceQueueOptions(session: session, target: target, inline: true).disabled(chatCovered)
            }
        }
        .padding(.horizontal, beside ? 11.5 : desktop ? 12 : 6).padding(.trailing, beside ? 1 : 0).padding(.vertical, desktop && !stacked ? 0 : 6)
        .background {
            if beside {
                shape.fill(Color(light: 0xFFFFFF, dark: 0x2C2C30).opacity(0.92)).shadow(color: .black.opacity(0.1), radius: 12, y: 6)
                    .overlay { shape.strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5) }
            } else { shape.fill(Color(light: desktop ? 0xF1F1F1 : 0xF2F2F3, dark: 0x323232)) }
        }
        .overlay {
            if editing && !desktop { shape.stroke(Theme.accent.opacity(0.6), lineWidth: 1).allowsHitTesting(false) }
        }
        #endif
    }

    #if os(macOS)
    private func macEditor(target: String?, review: Bool) -> some View {
        let visibleLines = desktop || review && !editing && typeSize < .xxLarge ? 10 : 6
        let prompt = desktop || spoken.active ? Text(verbatim: messagePrompt).foregroundColor(Theme.workspaceSecondary) : nil
        return TextField(ui("Message"), text: $session.text, prompt: prompt, axis: .vertical)
            .textFieldStyle(.plain)
            .lineLimit(1...(typeSize.isAccessibilitySize ? 2 : visibleLines))
            .font(desktop ? .system(size: messageSize, weight: .light) : .body)
            .lineSpacing(desktop ? 4 : 0)
            .focused($editing)
            .padding(.leading, beside ? 9 : desktop ? 4 : 13)
            .padding(.top, beside ? 11 : desktop ? 13 : 8).padding(.bottom, beside ? 11 : desktop ? 13 : 12)
            .padding(.trailing, beside ? 0 : desktop ? 4 : review ? 13 : 0)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
            .onTapGesture { editing = true }
            .accessibilityIdentifier("workspace.message")
            .onSubmit {
                // A Return that is held a little too long isn't a second one.
                guard !chatCovered, NSApp.currentEvent.map({ $0.type == .keyDown && $0.isARepeat }) != true, !spoken.takesReturn() else { return }
                if services.accept(in: session, resume: { editing = true }) { return }
                Task { await session.submit(target: target) }
            }
    }
    #endif

    private var attachmentAction: some View {
        let title = matchedBox ? ui("Add attachment") : ui("Attach files")
        #if os(iOS)
        return WorkspaceAction(title: title, icon: "plus", id: "attach", size: 44, template: matchedBox ? "ChatPlus" : nil) {
            fileTarget = session.destination
            plus = .menu
        }
        .disabled(chatCovered || session.sending || session.loading)
        #else
        return Menu {
            Group {
                Button(ui("Photos"), systemImage: "photo") { pickFiles(photos: true) }
                    .accessibilityIdentifier("workspace.attach.photos")
                Button(ui("Files"), systemImage: "paperclip") { pickFiles(photos: false) }
                    .accessibilityIdentifier("workspace.attach.files")
            }
            .disabled(session.destination == nil || session.files.count >= WorkspaceClient.Attachment.limit)
            if session.offersServices {
                Button(ui("Services"), systemImage: "powerplug") {
                    services.start(in: session)
                    editing = true
                }
                .disabled(session.destination == nil || session.needsServiceCheck)
                .accessibilityIdentifier("workspace.attach.services")
            }
            if session.index?.modelChoice == true {
                Divider()
                Button {
                    chooseModel(false)
                } label: {
                    Label([ui("Model"), session.route?.modelId].compactMap { $0 }.joined(separator: " · "),
                          systemImage: "sparkles")
                }
                .accessibilityIdentifier("workspace.attach.model")
            }
        } label: {
            if desktop {
                Image("ChatPlus").foregroundStyle(Theme.text)
                    .frame(width: 34, height: 34)
                    .background(addHovered ? Color.primary.opacity(0.06) : .clear, in: Circle()).contentShape(Rectangle())
            } else {
                Image(systemName: "paperclip").font(.system(size: 17)).foregroundStyle(Theme.text.opacity(0.84))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
        }
        .workspaceValueMenu().fixedSize().help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.attach")
        .onHover { addHovered = $0 }
        .disabled(chatCovered || session.sending || session.loading)
        #endif
    }

    #if os(macOS)
    private func pickFiles(photos: Bool) {
        fileTarget = session.destination
        photosOnly = photos
        choosingFiles = fileTarget != nil
    }
    #endif

    @ViewBuilder private func primaryAction(_ target: String?) -> some View {
        let enabled = session.canSend && session.delivery == nil
        if let task = composerTask, !session.sending, !enabled {
            Button {
                Task { await session.respond(to: task) }
            } label: {
                disc(stop: true)
            }
            .id(task.runStartedAt)
            .help(ui("Stop")).accessibilityLabel(ui("Stop"))
            .accessibilityIdentifier("workspace.stop")
            .buttonStyle(WorkspacePress()).disabled(chatCovered || session.loading)
        } else {
            sendAction(target, enabled: enabled)
        }
    }

    private func disc(stop: Bool) -> some View { disc { Image(stop ? "ChatStop" : "ChatSend") } }

    private func disc(@ViewBuilder _ mark: () -> some View) -> some View {
        #if os(iOS)
        let size: CGFloat = 36
        #else
        let size: CGFloat = beside ? 36 : 32
        #endif
        return mark()
            .frame(width: size, height: size)
            .foregroundStyle(session.palette.ink)
            .background(session.palette.fill, in: Circle())
            #if os(iOS)
            .frame(width: 44, height: 44)
            #endif
            .contentShape(Rectangle())
    }

    private func sendAction(_ target: String?, enabled: Bool) -> some View {
        let label = target == nil ? ui("Send") : ui("Send to task")
        return Button {
            #if os(iOS)
            editing = false
            #endif
            Task { await session.submit(target: target) }
        } label: {
            if session.sending, matchedBox { disc(stop: true) }
            else if session.sending { ProgressView().controlSize(.small).frame(width: 44, height: 44) }
            else if matchedBox {
                #if os(macOS)
                disc(stop: false).compositingGroup().opacity(enabled ? 1 : 0.5)
                #else
                disc(stop: false).opacity(enabled ? 1 : 0.5)
                #endif
            } else {
                Image(systemName: "arrow.up").font(.system(size: 18, weight: .semibold))
                    .frame(width: 36, height: 36)
                    #if os(iOS)
                    .foregroundStyle(enabled ? session.palette.ink : Color.white)
                    .background(enabled ? session.palette.fill : Theme.secondaryText, in: Circle())
                    #else
                    .foregroundStyle(enabled ? Color.workspaceBackground : Theme.secondaryText)
                    .background(enabled ? Theme.text : Color.workspaceBackground, in: Circle())
                    #endif
                    .frame(width: 44, height: 44).contentShape(Circle())
            }
        }
        .help(label)
        .accessibilityLabel(label)
        .accessibilityIdentifier("workspace.send")
        .buttonStyle(WorkspacePress())
        .keyboardShortcut(.return, modifiers: .command)
        .disabled(chatCovered || !enabled)
    }

    #if os(iOS)
    private func phoneEditor(card: Bool) -> some View {
        let value = session.text
        let threshold = wrapThreshold
        let lines = typeSize.isAccessibilitySize ? 2 : heightClass == .compact ? 3 : 10
        let label = ui("Message")
        return Text(verbatim: value.isEmpty || value.hasSuffix("\n") ? value + "\u{200B}" : value)
            .lineLimit(lines)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .hidden()
            .onGeometryChange(for: Bool.self) { !card && $0.size.height > threshold } action: { wrapped in
                if wrapped && !session.text.isEmpty { withAnimation(reshape) { expandedDraft = session.selection } }
            }
            .onChange(of: value.isEmpty) { _, empty in
                if empty && expandedDraft == session.selection { withAnimation(reshape) { expandedDraft = nil } }
            }
            .padding(.horizontal, 5).padding(.vertical, 9)
            .overlay {
                if value.isEmpty {
                    ViewThatFits(in: .horizontal) {
                        Text(verbatim: messagePrompt).fixedSize()
                        Text(verbatim: label)
                    }
                    .foregroundStyle(Theme.secondaryText).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 5).accessibilityHidden(true).allowsHitTesting(false)
                }
                TextEditor(text: $session.text)
                    .scrollContentBackground(.hidden)
                    .focused($editing)
                    .accessibilityLabel(label)
                    .accessibilityIdentifier("workspace.message")
            }
            .font(.body)
            .padding(.leading, card || session.delivery != nil || session.messageEdit != nil || session.pendingRerun != nil ? 8 : 50)
            .padding(.trailing, card ? 4 : 0)
            .frame(minHeight: 44)
            .frame(height: card ? nil : Theme.buttonHeight)
            .contentShape(Rectangle())
            .onTapGesture { editing = true }
    }

    private func chooseMedia(_ source: NativeFilePicker.Source) {
        guard let target = fileTarget, target == session.destination, let client = session.client else {
            session.notice = WorkspaceClient.Issue.route.resource
            return
        }
        fileTarget = nil
        let picker = NativeFilePicker()
        mediaPicker = picker
        let remaining = WorkspaceClient.Attachment.limit - session.files.count
        Task {
            defer { mediaPicker = nil }
            do {
                guard let items = try await picker.pick(source, limit: remaining) else {
                    session.notice = "The camera isn’t available on this device."
                    return
                }
                guard !items.isEmpty else { return }
                guard AppModel.shared.previewPresented, session.uses(client) else {
                    items.forEach { $0.discard() }
                    return
                }
                upload = Task {
                    defer { items.forEach { $0.discard() } }
                    await session.attach(items.map(\.url), to: target)
                }
            } catch {
                Log.workspace.warning("media selection failed code=\((error as NSError).code)")
                session.notice = "Couldn’t add the selection. Choose the files again."
            }
        }
    }
    #endif

    // Decision 0301: a tap on the microphone and this box listens. ✓ keeps the words, × puts the draft back. Return and Escape do the same while the cursor is in the box; another field has its own.
    private func speak() {
        guard let client = session.client, session.uses(client), !chatCovered, !session.sending else { return }
        session.reader.stop()
        UsedKeyboard.settle()
        #if os(macOS)
        if !editing { typeOn(in: NSApp.currentEvent?.window ?? NSApp.keyWindow) }
        #endif
        let place = session.selection, chat = session.chatID, known = spoken.engine
        let edited = session.messageEdit != nil, model = session.route
        spoken.start(.init(read: { session.draft(at: place, edited: edited) }, write: { session.setDraft($0, at: place, edited: edited, model: model) }),
                     engine: {
                         let chosen = if let known { known } else { try await client.voiceEngine(in: chat) }
                         // Without the system's own recognition only a service can hear.
                         return hears || WorkspaceDictation.services.contains(chosen) ? chosen : "none"
                     }, open: WorkspaceDictation.microphone,
                     send: { try await client.transcribe(WorkspaceMicrophone.compressed($0), engine: $1, in: chat) })
    }

    #if os(macOS)
    /// The box gets the cursor, at the end of the draft. AppKit selects everything in a field that gets it from code, and the next letter would replace that.
    private func typeOn(in window: NSWindow?) {
        editing = true
        Task {
            for _ in 0..<20 {
                if let editor = window?.firstResponder as? NSTextView { editor.setSelectedRange(NSRange(location: editor.string.utf16.count, length: 0)); return }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
    }
    #endif

    private var spokenCancel: some View {
        WorkspaceAction(title: ui("Cancel"), icon: "xmark", id: "dictation-cancel", size: 34) { spoken.cancel() }
            .keyboardShortcut(editing ? .cancelAction : nil)
            #if os(macOS)
            .frame(width: matchedBox ? 34 : 44)
            #else
            .frame(width: 44, height: 44)
            #endif
    }

    private var spokenDone: some View {
        Button { spoken.finish() } label: {
            let mark = Group {
                if spoken.finishing { ProgressView().controlSize(.small).tint(session.palette.ink) }
                else { Image(systemName: "checkmark").font(.system(size: 16, weight: .semibold)) }
            }
            #if os(macOS)
            if desktop { disc { mark } } else {
                mark.frame(width: 36, height: 36).foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Circle())
                    .frame(width: 44, height: 44).contentShape(Circle())
            }
            #else
            disc { mark }
            #endif
        }
        .buttonStyle(WorkspacePress()).disabled(spoken.finishing).keyboardShortcut(editing ? .defaultAction : nil)
        .help(ui("Done")).accessibilityLabel(ui("Done")).accessibilityIdentifier("workspace.dictation-done")
    }

    @ViewBuilder private var spokenChoices: some View {
        if let languages = spoken.languages, !languages.all.isEmpty {
            Picker(ui("Spoken language"), selection: Binding(get: { languages.choice }, set: { spoken.choose($0) })) {
                Text(ui("Automatic")).tag("")
                ForEach(languages.mine, id: \.self) { tag in Text(verbatim: WorkspaceRecognition.name(tag, ui)).tag(tag) }
            }
            .pickerStyle(.inline)
        }
        if offersTalk { Button(ui("Talk"), systemImage: "bubble.left") { voice = .talk }.accessibilityIdentifier("workspace.talk") }
        Button(ui("More languages and settings"), systemImage: "gearshape") { session.openFull("settings/voiceinput") }.accessibilityIdentifier("workspace.voice-settings")
    }

    private var offersTalk: Bool {
        session.index?.talk == true && WorkspaceRecognition.enabled && session.index?.localSpeech == true && session.stagedServices.isEmpty && !session.needsServiceCheck &&
            (!matchedBox || session.chat?.pendingPrompt == nil)
    }

    /// Held down, or with the other mouse button, it offers the languages.
    private var microphone: some View {
        let mark = Group {
            #if os(macOS)
            if beside { GlyphIcon("mic", size: 20) } else if matchedBox { Image("ChatMic") } else { Image(systemName: "mic").font(.system(size: 18)) }
            #else
            if matchedBox { Image("ChatMic") } else { Image(systemName: "mic").font(.system(size: 18)) }
            #endif
        }
        .foregroundStyle(Theme.text)
        #if os(macOS)
        return Button(action: speak) {
            mark.frame(width: beside ? 44 : 36, height: beside ? 44 : 36).background(voiceHovered ? Color.primary.opacity(0.06) : .clear, in: Circle()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).contextMenu { spokenChoices }.onHover { voiceHovered = $0 }.help(ui("Speech to text"))
        #else
        return Menu { spokenChoices } label: { mark.frame(width: 44, height: 44).contentShape(Rectangle()) } primaryAction: { speak() }.menuOrder(.fixed)
        #endif
    }

    @ViewBuilder private var voiceMenu: some View {
        if hears {
            microphone.disabled(chatCovered || session.sending).accessibilityLabel(ui("Speech to text")).accessibilityIdentifier("workspace.dictate")
        } else { voiceModes }
    }

    @ViewBuilder private var voiceModes: some View {
        #if os(macOS)
        Button { choosingVoice = true } label: { voiceLabel }
            .buttonStyle(WorkspacePress())
            .disabled(session.sending)
            .onHover { voiceHovered = $0 }
            .help(desktop ? ui("Voice input options") : ui("Voice"))
            .accessibilityIdentifier("workspace.voice")
            .popover(isPresented: $choosingVoice, arrowEdge: .bottom) {
                if desktop {
                    VStack(alignment: .leading, spacing: 0) { voiceChoices }
                        .buttonStyle(WorkspacePress()).frame(width: 280).padding(8)
                } else {
                    VStack(alignment: .leading, spacing: 4) { voiceChoices }
                        .buttonStyle(.borderless).padding(12)
                }
            }
        #else
        Menu { voiceChoices } label: { voiceLabel }
            .menuOrder(.fixed)
            .disabled(session.sending)
            .accessibilityIdentifier("workspace.voice")
        #endif
    }

    @ViewBuilder private var voiceLabel: some View {
        #if os(iOS)
        HStack(spacing: 5) {
            if matchedBox { Image("ChatMic").accessibilityHidden(true) }
            else { Image(systemName: "mic").accessibilityHidden(true) }
            Text(ui("Voice"))
        }
        .font(.subheadline.weight(.medium)).foregroundStyle(Theme.text)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .lineLimit(1).fixedSize()
        .padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
        #else
        if desktop {
            HStack(spacing: 5) {
                Image("ChatMic").accessibilityHidden(true)
                Text(ui("Voice")).font(.system(size: 14))
            }
            .foregroundStyle(Theme.text).lineLimit(1).fixedSize()
            .padding(.horizontal, 12).frame(minHeight: 36)
            .background(voiceHovered || choosingVoice ? Color.primary.opacity(0.06) : .clear, in: Capsule())
            .contentShape(Rectangle())
        } else {
            Label(ui("Voice"), systemImage: "waveform")
                .font(.callout.weight(.medium)).labelStyle(.titleAndIcon)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .lineLimit(1).fixedSize()
                .padding(.horizontal, 14).frame(minHeight: 36).background(Color.workspaceBackground, in: Capsule())
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        #endif
    }

    @ViewBuilder private var voiceChoices: some View {
        voiceChoice(ui("Speech to text"), matchedBox ? "pencil" : "text.cursor", "dictation",
                    hint: ui("Add words to your draft."), action: speak)
        if offersTalk {
            voiceChoice(ui("Talk"), matchedBox ? "bubble.left" : "waveform", "talk",
                        hint: session.chat?.busy == true ? ui("Review a change to the current task.") :
                            ui("Review and send an instruction.")) { voice = .talk }
        }
        if matchedBox { Divider() }
        voiceChoice(ui("Voice settings"), "gearshape", "voice-settings") { session.openFull("settings/voiceinput") }
    }

    private func voiceChoice(_ label: String, _ symbol: String, _ id: String, hint: String? = nil, action: @escaping () -> Void) -> some View {
        Button { choosingVoice = false; action() } label: {
            #if os(macOS)
            if desktop {
                HStack(spacing: 12) {
                    Image(systemName: symbol).frame(width: 16).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: label).font(.system(size: 15, weight: .medium))
                        if let hint { Text(verbatim: hint).font(.system(size: 13)).foregroundStyle(Theme.workspaceSecondary) }
                    }
                    .multilineTextAlignment(.leading)
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            } else {
                Label(label, systemImage: symbol).frame(width: 176, height: 36, alignment: .leading).contentShape(Rectangle())
            }
            #else
            Label(label, systemImage: symbol)
            if matchedBox, let hint { Text(verbatim: hint) }
            #endif
        }
        .accessibilityIdentifier("workspace.\(id)")
    }
}

#if os(macOS)
/// After a reset: what the workspace holds now, in a new session.
private struct WorkspaceReopen: View {
    let session: WorkspaceSession
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        Button {
            AppModel.shared.prepareMainWorkspace(for: session.host)
            // The screen stays the same Host's: only a changed count makes it connect again.
            AppModel.shared.mainWorkspace?.reload = session.reload + 1
        } label: {
            Text(ui("Reopen")).fontWeight(.medium)
                .padding(.horizontal, 16).frame(minHeight: Theme.buttonHeight)
                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.reopen")
    }
}
#endif
