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
    var main: (session: WorkspaceSession, returnToFull: () -> Void)?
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
    @State private var goalHandoff: WorkspaceClient.TrackedGoal?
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
    @State private var railHint: String?
    #endif
    @State private var drawerOpen = false
    @State private var panel = false
    @State private var hideList = false
    /// As high as the header has been: a status that comes and goes under the name moves no message.
    @State private var headerRoom: CGFloat = 92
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
                    let rule = Theme.desktopRule.frame(width: 1).allowsHitTesting(false)
                    let column = desktop && session.page == nil
                    let reviewingSide = session.sideEditor?.modal == false
                    let showList = geometry.size.width >= 1024 && (!hideList || column && reviewingSide)
                    let libraryColumn = desktop && library != nil && geometry.size.width >= 1024
                    let libraryLayout: WorkspaceLibraryView.Layout = libraryColumn ? (showList ? .sidebar : .collapsed) :
                        (desktop ? .compactDesktop : .compact)
                    let canOverlay = desktop && (!column || geometry.size.width < 1024) && (!libraryColumn || reviewingSide)
                    let overlaid = canOverlay && (drawerOpen || reviewingSide)
                    let commandsCovered = searching || session.settingsPresented || sheet != nil || selecting != nil || railHelp != nil || reviewingSide || AppModel.shared.sheet != nil
                    let showPanel = panel && geometry.size.width >= 1080
                    #else
                    let showList = false
                    let showPanel = false
                    let libraryLayout = WorkspaceLibraryView.Layout.compact
                    #endif
                    HStack(spacing: 0) {
                        #if os(macOS)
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
                        #endif
                        // Decision 0305: over a chat the header floats, and takes nothing from the messages.
                        let floats = session.page == nil && index.richPages
                        VStack(spacing: 0) {
                            if !floats && library != nil {
                                chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel, library: true)
                            } else if !floats {
                                header(index, width: geometry.size.width)
                            }
                            if let page = session.page {
                                WorkspaceCollectionView(page: page, client: client, session: session, index: index, libraryLayout: libraryLayout)
                                    .id(page)
                            } else {
                                #if os(iOS)
                                WorkspaceChat(session: session, narrow: geometry.size.width < 374, top: floats ? headerRoom : 0, covered: searching || session.settingsPresented || sheet != nil || selecting != nil || drawerOpen,
                                              chooseModel: chooseModel, pressed: $pressed, selecting: $selecting, plus: $plus)
                                #else
                                WorkspaceChat(session: session, narrow: geometry.size.width < 374, top: floats ? headerRoom : 0, desktop: desktop,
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
                                chatHeader(index, width: geometry.size.width, list: showList, panel: showPanel)
                                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headerRoom = max(headerRoom, $0) }
                                    #if os(iOS)
                                    .background(alignment: .top) {
                                        LinearGradient(stops: [.init(color: .workspaceBackground, location: 0), .init(color: .workspaceBackground.opacity(0.85), location: 0.75),
                                                               .init(color: .workspaceBackground.opacity(0), location: 1)], startPoint: .top, endPoint: .bottom)
                                            .frame(height: 10).ignoresSafeArea(edges: .top).allowsHitTesting(false)
                                    }
                                    #endif
                            }
                        }
                        .onChange(of: textSize) { _, _ in headerRoom = 92 }
                        #if os(macOS)
                        if showPanel && session.page == nil {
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
                    .sheet(item: $railHelp) { item in WorkspaceRailHelpView(item: item) }
                    #endif
                    .workspaceHints(reduced: reduced)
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
                                .frame(width: 380, height: 500)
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
                    #else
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
                }
            } else if let problem = session.problem {
                ContentUnavailableView {
                    Label(session.host.name, systemImage: "desktopcomputer.trianglebadge.exclamationmark")
                } description: {
                    Text(verbatim: problem)
                } actions: {
                    if !session.expired {
                        Button { session.reload += 1 } label: {
                            Text(ui("Try Again")).fontWeight(.medium)
                                .padding(.horizontal, 16).frame(minHeight: Theme.buttonHeight)
                                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule()).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).disabled(session.loading).accessibilityIdentifier("workspace.retry")
                    }
                    if let returnToFull {
                        Button(ui("Open full workspace"), action: returnToFull).accessibilityIdentifier("workspace.full")
                    } else {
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
                        } else {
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
        .sheet(item: $session.goalReview, onDismiss: {
            if let goal = goalHandoff {
                goalHandoff = nil
                if let client = session.client, session.uses(client), client.chatScope == goal.scope, session.page == .goals {
                    session.openFull(goal.path)
                }
            }
        }) { review in
            WorkspaceGoalSheet(review: review, session: session) { goalHandoff = $0; session.goalReview = nil }
        }
        .task(id: session.reload) { await session.connect() }
        .onDisappear { session.settingsPresented = false; session.returnToLatest() }
        .onChange(of: session.offline || session.index == nil) { _, unavailable in
            if unavailable { drawerOpen = false; searching = false; session.settingsPresented = false }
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
        guard session.page != nil, !session.railBlocked else { return }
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
            Button(ui("Open full workspace")) { session.openFull(session.page?.path ?? session.fullPath) }
                .accessibilityIdentifier("workspace.full")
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

    private func chatHeader(_ index: WorkspaceClient.Index, width: CGFloat, list: Bool, panel: Bool, library: Bool = false) -> some View {
        WorkspaceChatHeader(session: session, index: index, width: width, listVisible: list, panelVisible: panel, floats: !library,
                            chats: { openChats(width: width) },
                            agent: {
                                if library { session.select(.main) }
                                openAgent(width: width)
                            }, talk: { sheet = .talk }) {
            #if os(iOS)
            WorkspaceAction(title: ui("Done"), icon: "xmark", id: "done", size: 44) { dismiss() }
            #else
            menu(index).background(library ? .clear : Theme.surface, in: Circle())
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
                    if AppModel.nativeHostSwitch {
                        WorkspaceHostPicker(session: session, close: drawer.close)
                    }
                }
                .padding(.bottom, 10)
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
                                 button: row(.side(chat.id), title, id: "side.\(chat.id)", summary: chat, menu: true),
                                 desktop: drawer != nil && !modal)
                    .id(review.revision)
                    .listRowInsets(drawer == nil ? EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8) : EdgeInsets())
            } else { row(.side(chat.id), title, id: "side.\(chat.id)", summary: chat) }
        }
    }

    private func row(_ target: WorkspaceSession.Selection, _ label: String, id: String,
                     summary: WorkspaceClient.Summary? = nil, menu: Bool = false) -> some View {
        let current = target == session.selection && (drawer == nil || session.page == nil)
        return Button { choose(target) } label: {
            HStack(spacing: 8) {
                if drawer == nil && summary?.favorite == true { Image(systemName: "pin.fill").font(.caption) }
                Text(verbatim: label).lineLimit(typeSize.isAccessibilitySize && (summary?.sideActions != nil || drawer != nil) ? 3 : 1)
                    #if os(macOS)
                    .font(.system(size: drawer == nil ? 14 : rowSize))
                    #else
                    .font(drawer == nil ? .body : .callout.weight(.medium))
                    #endif
                Spacer(minLength: 0)
                if summary?.busy == true { ProgressView().controlSize(.small) }
                if drawer != nil && summary?.favorite == true {
                    Image("NavPin").foregroundStyle(Theme.workspaceSecondary).accessibilityLabel(ui("Pinned"))
                }
                if let chat = target == .main ? index.main : summary?.id, let count = session.updateCounts?[chat] {
                    WorkspaceUnreadCount(count: count)
                } else if summary?.unread == true && (drawer != nil || summary?.busy != true) {
                    let diameter: CGFloat = drawer == nil ? 7 : 8
                    Circle().fill(drawer == nil ? Theme.accent : Theme.workspaceAccent)
                        .frame(width: diameter, height: diameter).accessibilityLabel(ui("Unread"))
                }
            }
            #if os(macOS)
            .padding(.leading, drawer == nil ? 12 : 10)
            .padding(.trailing, drawer == nil ? 12 : menu ? 44 : 10)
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
    #if os(macOS)
    let desktop: Bool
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
    @State private var following = true
    @State private var voice: WorkspaceVoiceMode?
    @State private var choosingVoice = false
    @State private var voiceSettings = false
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
    @State private var reviewWaiting = false
    @State private var reviewingText = false
    @State private var services = WorkspaceServiceMenu()
    @Environment(\.dynamicTypeSize) private var typeSize

    private var chatCovered: Bool {
        #if os(iOS)
        if plus != nil || mediaPicker != nil { return true }
        #else
        if choosingFiles { return true }
        #endif
        return covered || reviewingText || pressed != nil || session.branchReview != nil || session.rerunReview != nil || update != nil || file != nil || invokedSkill != nil || choosingChatFile ||
            voice != nil || choosingVoice || voiceSettings || reviewWaiting
    }

    private var reviewingDiscussion: Bool {
        if case .discussion = session.selection { return true }
        return false
    }

    private var composerTask: WorkspaceClient.Chat? {
        guard matchedBox, session.delivery == nil, session.messageEdit == nil, session.pendingRerun == nil,
              session.outbox == nil, let chat = session.chat, chat.summary.id == session.chatID,
              chat.busy, chat.pendingPrompt == nil, chat.runStartedAt != nil else { return nil }
        return chat
    }

    private var inlineQueue: Bool {
        #if os(macOS)
        desktop && session.index?.focusedComposer != true && typeSize < .xxLarge && session.chat?.steerable == true && session.chat?.queued?.count != 5 &&
            session.delivery == nil && session.outbox == nil
        #else
        false
        #endif
    }

    var body: some View {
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
                        Text(ui("Start a conversation"))
                            .font(.title2.weight(.semibold)).multilineTextAlignment(.center)
                            .padding(.horizontal, 20).accessibilityIdentifier("workspace.new-title")
                    } else {
                        Text(ui("How can I help?")).font(.title2.weight(.medium))
                    }
                    Color.clear.frame(height: 0)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            composer.layoutPriority(1)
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
        .sheet(isPresented: $voiceSettings) {
            if let client = session.client { WorkspaceVoiceSettings(client: client, session: session) }
        }
        .sheet(isPresented: $reviewingText) { WorkspaceRerunText(session: session) }
        .sheet(item: $file) { file in
            WorkspaceDocumentView(file: file, session: session)
        }
        .sheet(item: $invokedSkill) { item in
            if let client = session.client {
                WorkspaceItemView(item: item, client: client, session: session, spaceDetails: false, fromChat: true) {
                    session.reload += 1
                }
                #if os(iOS)
                .presentationBackground(Color.workspaceBackground)
                #endif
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
            }, fromChat: true) { _ in session.openFull(session.fullPath) }
        }
    }

    @ViewBuilder private func transcriptStack<Rows: View>(compact: Bool, @ViewBuilder rows: () -> Rows) -> some View {
        if compact { VStack(spacing: 16, content: rows) }
        else { LazyVStack(spacing: 16, content: rows) }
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
            let compact = requests.count <= 4 && requests.allSatisfy { $0.body.count <= 1 } && session.chatUpdates?.cards.isEmpty != false
            let readPrompt = session.sourceWindow == nil && chat.decision?.scopedPermission == true ? chat.pendingPrompt?.id : nil
            ScrollView {
                transcriptStack(compact: compact) {
                    ForEach(requests) { request in
                        let replyText = session.index?.richPages == true ? request.replyText : ""
                        if let header = request.header { row(header, in: chat) }
                        if session.index?.lists(request) ?? request.recorded || request.recorded && opened.contains(request.id) {
                            WorkspaceActivity(request: request, shown: request.holds(remark: quoted) ? quoted : nil, told: session.index?.clearStatus == true) { opened.remove(request.id) }
                                .id("activity." + request.id)
                        }
                        ForEach(request.standing) { line in WorkspaceStandingLine(line: line, chat: chat, session: session) }
                        if let client = session.client {
                            ForEach(request.tasks) { created in
                                WorkspaceTaskCard(created: created, task: chatTasks?.first { $0.id == created.id }, read: chatTasks != nil, session: session, client: client)
                            }
                        }
                        ForEach(request.body) { block in
                            row(block, in: chat, replyText: replyText, latest: request.id == requests.last?.id)
                        }
                    }
                    if session.sourceWindow == nil {
                        footer(chat)
                        ForEach(session.chatUpdates?.cards ?? []) { item in
                            WorkspaceChatUpdate(item: item) { update = item }
                        }
                    }
                    Color.clear.frame(height: 1).id("end")
                        .onAppear { following = true }.onDisappear { following = false }
                }
                .frame(maxWidth: session.index?.richPages == true ? 700 : 768).padding(.horizontal, 16).padding(.top, 12)
                #if os(macOS)
                .padding(.bottom, 12)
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
            .defaultScrollAnchor(readPrompt == nil ? .bottom : .top)
            #if os(iOS)
            .frame(height: viewport)
            .frame(height: height, alignment: .bottom)
            #endif
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("workspace.transcript")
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
                    following = false
                    reader.scrollTo(next, anchor: .top)
                } else if old != nil && session.sourceWindow == nil {
                    following = true
                    reader.scrollTo("end", anchor: .bottom)
                }
            }
            .onChange(of: typeSize) { _, _ in
                if let readPrompt { reader.scrollTo(readPrompt, anchor: .top) }
            }
            .task(id: chat.summary.unread && !chat.busy && phase == .active && !chatCovered && session.sourceWindow == nil) {
                if phase == .active && chat.summary.unread && !chat.busy && !chatCovered && session.sourceWindow == nil {
                    await session.markRead(chat.summary.id)
                }
            }
            .onChange(of: chat.blocks.last) { _, _ in if following && session.sourceWindow == nil { reader.scrollTo("end", anchor: .bottom) } }
            .onChange(of: chat.queued) { _, _ in if following && session.sourceWindow == nil { reader.scrollTo("end", anchor: .bottom) } }
            .task(id: "\(requests.flatMap(\.tasks).map(\.id).joined(separator: ","))-\(session.taskRevision)-\(session.reload)") {
                guard requests.contains(where: { !$0.tasks.isEmpty }), let client = session.client else { chatTasks = nil; return }
                if let current = try? await client.scheduledTasks(includeReminders: false), !Task.isCancelled, session.uses(client) { chatTasks = current }
            }
        }
    }

    private func failure(_ issue: WorkspaceClient.ModelIssue, detail: String?, id: String, chat: WorkspaceClient.Chat, latest: Bool) -> some View {
        let changed = latest && chat.modelChanged == true
        return WorkspaceModelFailure(issue: issue, detail: detail, id: id, current: latest && !chat.busy,
                                     changed: changed, enabled: session.canChooseModel) { action in
            guard let client = session.client, session.uses(client), session.canChooseModel, session.chatID == chat.summary.id else { return }
            switch action {
            case .choose: chooseModel(true)
            case .newChat: session.select(.new)
            case .settings: session.openFull("settings/models")
            case .full: session.openFull(session.fullPath)
            }
        }
        .padding(.leading, 14)
        .overlay(alignment: .leading) { Rectangle().fill(changed ? Theme.outline : Theme.danger).frame(width: 2) }
    }

    @ViewBuilder private func row(_ block: WorkspaceClient.Block, in chat: WorkspaceClient.Chat,
                                  replyText: String = "", latest: Bool = false) -> some View {
        if let schedule = block.kind.schedule ?? (block.note?.kind == "scheduled" ? block.note?.name : nil) {
            Label(ui("Schedule: \(schedule)"), systemImage: "clock").font(.caption).foregroundStyle(Theme.secondaryText)
        } else if let generation = block.generation {
            WorkspaceGenerationLabel(kind: generation)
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
        if let note = block.note, note.isUpdate {
            WorkspaceUpdate(note: note, session: session).id(block.id)
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == block.id ? [.result: $0] : [:] }
        } else if let issue = block.modelFailure {
            failure(issue, detail: block.kind.items?.first?.text, id: block.id, chat: chat, latest: latest).id(block.id)
        } else if !grouped, let message = block.message(ui), !message.isEmpty {
            bubble(message, block: block, chat: chat, replyText: replyText).id(block.id)
        }
        if let told = block.toldSkills {
            WorkspaceSkillLine(told: told) { name in
                guard let client = session.client, session.uses(client), !chatCovered, session.page == nil, session.chatID == chat.summary.id else {
                    session.notice = WorkspaceClient.Issue.replaced.resource
                    return
                }
                invokedSkill = .init(id: name, title: "/\(name)", body: "", path: nil)
            }
            .padding(.top, block.message(ui) == nil ? 0 : -14)
        }
        if let learned = block.learned {
            let quiet = session.index?.clearStatus == true
            HStack(spacing: quiet ? 6 : 10) {
                Image(systemName: quiet ? "sparkle" : "wrench.and.screwdriver").imageScale(quiet ? .small : .medium)
                Text(verbatim: learned.words(ui, quiet: quiet)).fontWeight(quiet ? .regular : .medium).lineLimit(2)
                if learned.undone { Text(ui("Undone")) }
                else {
                    Button { Task { await session.undoSkill(learned.entry, in: chat.summary.id) } } label: {
                        Text(ui("Undo")).fontWeight(.semibold)
                            .padding(.horizontal, 14).frame(minHeight: 36)
                            .background(Theme.surface, in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .disabled(session.sending)
                    .accessibilityIdentifier("workspace.undo-skill.\(learned.entry)")
                }
            }
            .font(quiet ? .footnote : .callout).foregroundStyle(quiet ? Theme.workspaceSecondary : Theme.text)
            .padding(.horizontal, quiet ? 0 : 14).frame(maxWidth: quiet ? .infinity : nil, minHeight: Theme.buttonHeight, alignment: .leading)
        } else if let note = block.note, note.kind == "settings", let path = note.settingsPath, session.index?.chatSettings == true {
            Button { session.openFull(path) } label: {
                Label([ui("Settings"), note.domain ?? note.provider].compactMap { $0 }.joined(separator: " · "), systemImage: "gearshape")
                    .padding(.horizontal, 14).frame(minHeight: Theme.buttonHeight).background(Theme.surface, in: Capsule())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.chat-settings")
        } else if block.kind.type == "confirm" {
            if block.kind.promptId == nil, let prompt = block.kind.prompt {
                WorkspaceDecisionReceipt(block: block, prompt: prompt)
            }
        } else if block.needsFullView { fullButton }
    }

    private func openFile(_ path: String, in id: Int) {
        guard let client = session.client, session.uses(client), !chatCovered, session.page == nil,
              session.chatID == id, session.chat?.summary.id == id, WorkspaceClient.Document.validPath(path) else {
            session.notice = "The original item isn’t available. Nothing was recreated."
            return
        }
        if WorkspaceFile.supports(path) { file = WorkspaceFile(path: path) }
        else { session.openFull(WorkspaceClient.filePath(path)) }
    }

    @ViewBuilder private func footer(_ chat: WorkspaceClient.Chat) -> some View {
        if let prompt = chat.pendingPrompt, let decision = chat.decision {
            WorkspaceDecisionCard(session: session, chat: chat, prompt: prompt, block: decision)
                .id(prompt.id)
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == decision.id ? [.result: $0] : [:] }
        }
        ForEach(chat.queued ?? []) { item in
            WorkspaceWaitingMessage(session: session, item: item, chatID: chat.summary.id)
        }
        if chat.busy && chat.pendingPrompt == nil {
            HStack {
                ProgressView().controlSize(.small)
                if session.index?.clearStatus != true || session.index?.richPages != true {
                    Text(ui("Working…")).font(.callout)
                }
                Spacer()
                if chat.runStartedAt == nil { fullButton }
                else if composerTask == nil {
                    Button { Task { await session.respond(to: chat) } } label: {
                        Text(ui("Stop")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).disabled(session.sending).accessibilityIdentifier("workspace.stop")
                }
            }
        }
        if let error = chat.footerError {
            if let issue = WorkspaceClient.ModelIssue(code: chat.modelIssue) {
                failure(issue, detail: error, id: "reply", chat: chat, latest: true)
            } else { Text(verbatim: error).font(.callout).textSelection(.enabled) }
        }
        ForEach(chat.background ?? []) { card in
            WorkspaceBesideCard(session: session, chat: chat, card: card) { fullButton }
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == card.id ? [.result: $0] : [:] }
        }
        if session.index?.richPages == true, chat.messageActions?.limited == true {
            Text(ui("Some message actions are unavailable due to size or reference limits."))
                .font(.footnote).foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("workspace.message-actions-limited")
        }
    }

    @ViewBuilder private func bubble(_ message: String, block: WorkspaceClient.Block, chat: WorkspaceClient.Chat, replyText: String) -> some View {
        let rich = session.index?.richPages == true
        let item = rich ? chat.pressedMessage(for: block, replyText: replyText) : nil
        let answer = AppModel.nativeRichContent ? block.answer : nil
        let ordinary = block.fromPerson || item != nil && answer == nil && !WorkspaceText.containsLink(message)
        if rich && ordinary {
            WorkspaceMessageRow(session: session, block: block, message: message, item: item,
                                pressed: $pressed, selecting: $selecting)
        } else {
            standardBubble(message, block: block, chat: chat, item: item, answer: answer, replyText: replyText)
        }
    }

    @ViewBuilder private func sentQuote(_ block: WorkspaceClient.Block) -> some View {
        if block.fromPerson, let quote = block.kind.quote, let ref = block.kind.reply {
            WorkspaceSentQuote(text: quote.text, id: block.id) { Task { await session.openQuoted(ref) } }
                .disabled(chatCovered || session.sourceWindow != nil)
        }
    }

    private func standardBubble(_ message: String, block: WorkspaceClient.Block, chat: WorkspaceClient.Chat,
                                item: WorkspacePressedMessage?, answer: WorkspaceAnswer?, replyText: String) -> some View {
        let target = item?.target ?? chat.target(for: block)
        let direct = item?.mine == false && session.index?.nativeLinkPress == true &&
            session.client?.matchesAccessHost(session.host) == true && (answer != nil || block.answer == nil)
        var prose = direct ? item : nil
        prose?.requiresLinkPress = true
        let selected = session.sourceWindow?.matches(block) == true
        let background = answer == nil ? Color(light: 0xF4F4F5, dark: 0x1F1F20) : Color(light: 0xE9EAEB, dark: 0x1F1F20)
        let alignment: Alignment = block.fromPerson ? .trailing : .leading
        let layout = direct && answer != nil ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) :
            AnyLayout(HStackLayout(alignment: .bottom, spacing: 4))
        return layout {
            if block.fromPerson {
                WorkspaceMessageMenu(session: session, chat: chat, block: block, message: message, target: target)
            }
            Group {
                if let answer {
                    WorkspaceAnswerView(answer: answer, block: block, chat: chat, session: session,
                                        item: prose, pressed: $pressed, selecting: $selecting)
                        .accessibilityElement(children: .contain)
                } else if let prose {
                    WorkspaceReplyProse(session: session, item: prose, highlight: selected ? session.sourceWindow?.match : nil,
                                        pressed: $pressed, selecting: $selecting)
                } else {
                    WorkspaceText(text: message, markdown: !block.fromPerson, highlight: selected ? session.sourceWindow?.match : nil).textSelection(.enabled)
                }
            }
                #if os(macOS)
                .font(.system(size: 16)).lineSpacing(3)
                #else
                .font(.body).lineSpacing(2)
                #endif
                .foregroundStyle(block.fromPerson ? Color.white : Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, direct ? 0 : 11).padding(.horizontal, direct ? 0 : 15)
                .background(direct ? .clear : block.fromPerson ? Color(light: 0x1568C9, dark: 0x1568C9) : background,
                            in: RoundedRectangle(cornerRadius: 21, style: .continuous))
                .searchOutline(selected || session.marks(block))
                .accessibilityIdentifier("workspace.message.\(block.id)")
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == block.id ? [.result: $0] : [:] }
            if !block.fromPerson {
                WorkspaceMessageMenu(session: session, chat: chat, block: block, message: message, target: target,
                                     replyText: replyText, item: prose ?? item, select: answer == nil ? { selecting = item } : nil)
            }
        }
        .frame(maxWidth: 660, alignment: alignment)
        .frame(maxWidth: .infinity, alignment: alignment)
    }

    private var fullButton: some View {
        Button(ui("Open full workspace")) { session.openFull(session.fullPath) }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("workspace.open-chat")
    }

    private var sendInFullWorkspace: some View {
        Button { session.openFull(session.fullPath) } label: {
            VStack(spacing: 2) {
                Text(ui("Open full workspace to send")).font(.callout.weight(.medium))
                if session.hasDraft {
                    Text(ui("Your draft stays here.")).font(.footnote).foregroundStyle(Theme.secondaryText)
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 16).padding(.vertical, 6).frame(minHeight: Theme.buttonHeight)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityIdentifier("workspace.send-in-full")
    }

    @ViewBuilder private var sendGuidance: some View {
        if session.index?.canSend == false {
            sendInFullWorkspace
        } else if session.index?.modelChoice == true {
            Text(ui("Check the model and account in the chat menu before sending.")).font(.callout)
        } else {
            Text(ui("Check the model and account in the full workspace before sending.")).font(.callout)
            fullButton
        }
    }

    @ViewBuilder private var missingReceipt: some View {
        if let request = session.retryRequest {
            let layout = narrow || typeSize >= .xxLarge ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Text(ui("No confirmation yet."))
                    .foregroundStyle(Theme.secondaryText)
                    .accessibilityIdentifier("workspace.no-receipt")
                Button { Task { await session.submit(retry: request) } } label: {
                    Text(ui("Retry original")).fontWeight(.medium)
                        .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 44)
                        .background(Theme.surface, in: Capsule()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityIdentifier("workspace.retry-original")
            }
            .font(.callout).multilineTextAlignment(.center)
        } else if !session.sending {
            Text(ui("No confirmation yet. Checking won’t resend your message."))
                .font(.callout).multilineTextAlignment(.center)
                .accessibilityIdentifier("workspace.no-receipt")
        }
    }

    private var composer: some View {
        let target = session.messageEdit == nil ? session.chat?.queueTarget : nil
        return VStack(spacing: 8) {
            if case let .refused(review, message) = session.feedback, review.id == session.chatID {
                WorkspaceRerunWarning(message: ui(message)) { reload in
                    session.dismissRefusal(review, reload: reload)
                }
                .disabled(chatCovered || session.sending)
            } else if let notice = session.notice, session.delivery != nil {
                Text(ui(notice)).font(.callout).textSelection(.enabled)
                    .multilineTextAlignment(.center)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.composer-notice")
            } else if let notice = session.notice {
                Text(ui(notice)).font(.callout).textSelection(.enabled)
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
            } else if case .retry = session.delivery {
                missingReceipt.dynamicTypeSize(...DynamicTypeSize.xxxLarge).fixedSize(horizontal: false, vertical: true)
            } else if case .checkQueue = session.delivery {
                Button(ui("Review draft")) { reviewWaiting = true }
                    .accessibilityIdentifier("workspace.review-waiting")
                    .confirmationDialog(ui("This message may already have been read. Check this chat before sending again."),
                                        isPresented: $reviewWaiting, titleVisibility: .visible) {
                        Button(ui("Review draft")) { session.reviewUnconfirmedQueue() }
                        Button(ui("Cancel"), role: .cancel) {}
                    }
            } else if session.chat?.pendingPrompt != nil && session.chat?.decision == nil {
                Text(ui("This chat needs your attention.")).font(.callout)
                fullButton
            } else if session.chat?.queued?.count == 5 {
                Text(ui("Five messages are waiting. Cancel one or wait for the task to catch up.")).font(.callout)
            } else if let target, session.delivery == nil, !inlineQueue {
                WorkspaceQueueOptions(session: session, target: target)
                    .disabled(chatCovered)
            } else if session.delivery == nil && !session.routeReady && (session.chatID == nil || session.chat != nil) {
                sendGuidance
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if session.messageEdit != nil || session.offersServices || !session.stagedServices.isEmpty && session.chatID == nil ||
                session.index?.richPages == true && session.index?.focusedComposer != true && !session.chatFiles.isEmpty {
                WorkspaceServiceBar(menu: services, session: session, editing: $editing, covered: chatCovered,
                                    choosingFile: $choosingChatFile, openFile: openFile)
            }
            WorkspaceDraftAccessories(session: session) { upload?.cancel() }
            messageBox(target: target, review: reviewingDiscussion || session.hasMainRequest)
        }
        #if os(iOS)
        .frame(maxWidth: 768).padding(.horizontal, 10).padding(.bottom, 8)
        .padding(.top, session.index?.richPages == true && session.chat != nil ? 0 : 8)
        #else
        .frame(maxWidth: 768).padding(.horizontal, 16)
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
        let disabled = chatCovered || session.sending || session.delivery != nil || session.pendingRerun != nil || (session.chatID != nil && session.chat == nil)
        let tools = session.delivery == nil && session.messageEdit == nil && session.pendingRerun == nil
        #if os(iOS)
        let card = review || typeSize >= .xxLarge || expandedDraft == session.selection
        let layout = card ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 0)) : AnyLayout(HStackLayout(spacing: 4))
        let actionSpacing: CGFloat = 8
        let send = composerTask != nil || session.sending || session.delivery != nil || !session.files.isEmpty || session.text.contains { !$0.isWhitespace }
        #else
        let stacked = narrow || review || typeSize >= .xxLarge
        let actionSpacing: CGFloat = desktop ? 4 : 8
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4)) :
            AnyLayout(HStackLayout(alignment: desktop ? .center : .bottom, spacing: actionSpacing))
        #endif
        let row = layout {
            #if os(iOS)
            phoneEditor(card: card).disabled(disabled)
            #else
            if desktop && !stacked {
                if spoken.active { spokenCancel } else if tools { attachmentAction }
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
                    if tools && (!desktop || stacked) { attachmentAction }
                    #endif
                    if session.index?.voiceInput == true && tools { voiceMenu }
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
            replyPreview.padding(.leading, 9).padding(.trailing, 8)
            row.overlay(alignment: .bottomLeading) { if spoken.active { spokenCancel } else if tools { attachmentAction } }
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
            replyPreview
            row.frame(minHeight: desktop ? 58 : nil)
            if let target, inlineQueue {
                WorkspaceQueueOptions(session: session, target: target, inline: true).disabled(chatCovered)
            }
        }
        .padding(.horizontal, desktop ? 12 : 6).padding(.vertical, desktop && !stacked ? 0 : 6)
        .background(Color(light: desktop ? 0xF1F1F1 : 0xF2F2F3, dark: 0x323232), in: shape)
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
            .padding(.leading, desktop ? 4 : 13)
            .padding(.top, desktop ? 13 : 8).padding(.bottom, desktop ? 13 : 12)
            .padding(.trailing, desktop ? 4 : review ? 13 : 0)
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
        let enabled = session.canSend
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
        let size: CGFloat = 32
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
        let label = session.delivery != nil ? ui("Check delivery") :
            target == nil ? ui("Send") : ui("Send to task")
        return Button {
            #if os(iOS)
            editing = false
            #endif
            Task { await session.submit(target: target) }
        } label: {
            if session.sending { ProgressView().controlSize(.small).frame(width: 44, height: 44) }
            else if session.delivery != nil {
                Text(verbatim: label).font(.callout.weight(.medium)).padding(.horizontal, 14)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .frame(minHeight: 44).background(Color.workspaceBackground, in: Capsule()).contentShape(Rectangle())
            } else if matchedBox {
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
                     engine: { if let known { known } else { try await client.voiceEngine(in: chat) } }, open: WorkspaceDictation.microphone)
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
        Button(ui("More languages and settings"), systemImage: "gearshape") { voiceSettings = true }.accessibilityIdentifier("workspace.voice-settings")
    }

    private var offersTalk: Bool {
        session.index?.talk == true && session.stagedServices.isEmpty && !session.needsServiceCheck &&
            (!matchedBox || session.chat?.pendingPrompt == nil && (session.chatID != nil || session.index?.localSpeech == true))
    }

    /// Held down, or with the other mouse button, it offers the languages.
    private var microphone: some View {
        let mark = Group {
            if matchedBox { Image("ChatMic") } else { Image(systemName: "mic").font(.system(size: 18)) }
        }
        .foregroundStyle(Theme.text)
        #if os(macOS)
        return Button(action: speak) {
            mark.frame(width: 36, height: 36).background(voiceHovered ? Color.primary.opacity(0.06) : .clear, in: Circle()).contentShape(Rectangle())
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
                    hint: ui("Add words to your draft.")) { voice = .dictation }
        if offersTalk {
            voiceChoice(ui("Talk"), matchedBox ? "bubble.left" : "waveform", "talk",
                        hint: session.chat?.busy == true ? ui("Review a change to the current task.") :
                            ui("Review and send an instruction.")) { voice = .talk }
        }
        if matchedBox { Divider() }
        voiceChoice(ui("Voice settings"), "gearshape", "voice-settings") { voiceSettings = true }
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
