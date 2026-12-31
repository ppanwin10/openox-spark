import SwiftUI

struct WorkspaceDrawerLayer: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let width: CGFloat
    @Binding var open: Bool
    let available: Bool
    let search: () -> Void
    let leave: (WorkspaceChatList.Return) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @State private var closing = false

    private var compact: Bool { width < 900 && index.richPages }
    private var shifted: Bool { open && !closing }
    private var distance: CGFloat { min(336, (width * 0.84).rounded(.down)) }
    private var motion: Animation? { reduced ? nil : .timingCurve(0.32, 0.72, 0, 1, duration: 0.42) }

    func body(content: Content) -> some View {
        ZStack(alignment: .leading) {
            if open {
                HStack(spacing: 0) {
                    WorkspaceChatList(session: session, index: index, modal: true, drawer: .init(close: close, search: search), leave: leave)
                        .frame(width: distance)
                    Button(action: close) {
                        Color.clear.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel(ui("Close sidebar"))
                    .accessibilityIdentifier("workspace.close-list")
                    .keyboardShortcut(.cancelAction)
                    .disabled(session.sideEditor != nil)
                }
                .background { if session.sideEditor == nil { WorkspaceDismissKeys(cancel: close) } }
                .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape, close)
                .allowsHitTesting(!closing)
                .transition(.identity)
            }
            content
                .background {
                    RoundedRectangle(cornerRadius: shifted ? 30 : 0).fill(Color.workspaceBackground)
                        .shadow(color: shifted ? Color(light: 0x18274B, dark: 0x000000).opacity(scheme == .dark ? 0.6 : 0.16) : .clear,
                                radius: 24, x: -18)
                        .ignoresSafeArea(.container, edges: .vertical).allowsHitTesting(false)
                }
                .overlay(alignment: .leading) {
                    if !open && compact && available {
                        Color.clear.frame(width: 12).contentShape(Rectangle()).accessibilityHidden(true)
                    }
                }
                .offset(x: shifted ? distance : 0)
                .allowsHitTesting(!open)
                .accessibilityHidden(open)
        }
        .animation(motion, value: open)
        .simultaneousGesture(DragGesture(minimumDistance: 20).onEnded(swipe))
        .sensoryFeedback(.impact(weight: .light), trigger: open) { _, next in next }
        .onChange(of: compact) { _, current in if !current { close() } }
        .onChange(of: phase) { _, next in if next == .background { close() } }
    }

    private func swipe(_ gesture: DragGesture.Value) {
        let delta = gesture.translation
        guard phase == .active, available, compact, session.sideEditor == nil,
              abs(delta.width) >= 48, abs(delta.width) >= abs(delta.height) else { return }
        if open, delta.width < 0 { close() }
        else if !open, gesture.startLocation.x <= 20, delta.width > 0 { open = true }
    }

    private func close() {
        guard open, !closing, session.sideEditor == nil else { return }
        withAnimation(motion, completionCriteria: .removed) {
            closing = true
        } completion: {
            open = false
            closing = false
        }
    }
}

struct WorkspacePreviewMenu: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let leave: (WorkspaceChatList.Return) -> Void
    var moves: Binding<Bool>?

    var body: some View {
        Menu {
            if let moves {
                Text(verbatim: session.title + " · " + session.host.name)
                Button(moves.wrappedValue ? ui("Done") : ui("Arrange tabs")) {
                    moves.wrappedValue.toggle()
                }.accessibilityIdentifier("workspace.arrange")
            }
            WorkspaceRefresh(session: session)
            Button(ui("Open full workspace")) { leave(.full(session.page?.path ?? session.fullPath)) }
                .disabled(session.holdsHostSwitch).accessibilityIdentifier("workspace.full")
            Button(ui("Close preview")) { leave(.done) }
                .disabled(session.sending || session.saving).accessibilityIdentifier("workspace.done")
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .workspaceValueMenu().fixedSize()
        .accessibilityLabel(ui("More")).accessibilityIdentifier("workspace.menu")
    }
}

struct WorkspacePhoneDrawer<SideChats: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let drawer: WorkspaceChatList.Drawer
    let leave: (WorkspaceChatList.Return) -> Void
    @ViewBuilder let sideChats: () -> SideChats
    @State private var arranging = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    @GestureState private var lift: Lift?
    @State private var cancelled = false
    @State private var released = Date.distantPast
    @State private var frames: [String: CGRect] = [:]
    @State private var target = CGRect.zero
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .title) private var titleSize: CGFloat = 26

    private struct Lift {
        let key: String
        let movement: DragGesture.Value?
    }

    private var lifted: Lift? { cancelled ? nil : lift }
    private var over: Bool { lifted?.movement.map { target.contains($0.location) } ?? false }
    private var motion: Animation? { reduced ? nil : .easeOut(duration: 0.16) }

    private func destination(_ key: String, at point: CGPoint) -> WorkspaceClient.Order {
        let order = index.order
        guard let row = order.all.first(where: { frames[$0]?.contains(point) == true }), row != key else { return order }
        let top = order.tabs.contains(row)
        guard let at = (top ? order.tabs : order.others).firstIndex(of: row) else { return order }
        return order.moving(key, toTabs: top, at: at)
    }

    var body: some View {
        VStack(spacing: 0) {
            List {
                HStack(spacing: 4) {
                    Text(verbatim: index.agentName).font(.system(size: titleSize, weight: .bold)).tracking(-0.4)
                        .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.drawer-title")
                    Spacer(minLength: 0)
                    WorkspacePreviewMenu(session: session, leave: leave, moves: $arranging)
                }
                .padding(.leading, 10).padding(.top, 20)
                .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
                heading(ui("Tabs"))
                main
                pages
                Button {
                    drawer.close()
                    session.startSpace()
                } label: {
                    row(ui("Create a space"), symbol: "plus").foregroundStyle(Theme.secondaryText)
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.create")
                .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
                heading(ui("Side chats"), divided: true)
                sideChats().listRowSeparator(.hidden).listRowBackground(Color.clear)
            }
            .listStyle(.plain).scrollContentBackground(.hidden).scrollIndicators(.hidden)
            .scrollDisabled(lifted != nil)
            .environment(\.defaultMinListRowHeight, 0)
            .contentMargins(.top, 0, for: .scrollContent)
            .contentMargins(.bottom, 24, for: .scrollContent)
            .mask {
                VStack(spacing: 0) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 18)
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 16)
                }
            }
            .overlay(alignment: .bottom) {
                if lifted == nil { WorkspaceGoneNote(session: session) }
            }
            if let problem = session.orderProblem {
                Text(ui(problem)).font(.callout)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .accessibilityIdentifier("workspace.order-problem")
            }
            actions
                .opacity(lifted == nil ? 1 : 0)
                .allowsHitTesting(lifted == nil)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { box in
                    target = CGRect(x: box.midX - 40, y: box.midY - 40, width: 80, height: 80)
                }
                .overlay {
                    if lifted != nil { WorkspaceTabTrash(over: over, size: 56) }
                }
                .animation(motion, value: lifted != nil)
        }
        .padding(.horizontal, 12)
        .background(Color.workspaceBackground)
        .overlay {
            GeometryReader { proxy in
                if let lifted, let box = frames[lifted.key] {
                    let origin = proxy.frame(in: .global).origin
                    let item = WorkspaceDestination(lifted.key, in: index, ui: ui)
                    let delta = lifted.movement?.translation ?? .zero
                    row(item.title, key: lifted.key, mark: item.mark(session.client))
                        .frame(width: box.width, height: box.height)
                        .background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 16))
                        .shadow(color: .black.opacity(0.16), radius: 16, y: 6)
                        .scaleEffect(reduced ? 1 : 1.03)
                        .opacity(over ? 0 : 1).animation(motion, value: over)
                        .position(x: box.midX - origin.x + delta.width, y: box.midY - origin.y + delta.height)
                }
            }
            .allowsHitTesting(false).accessibilityHidden(true)
        }
        .onChange(of: index.order) { _, _ in if lift != nil { cancelled = true } }
        .onChange(of: phase) { _, value in if value != .active && lift != nil { cancelled = true } }
        .onChange(of: lift?.key) { _, key in if key == nil { cancelled = false } }
        .sensoryFeedback(.impact(weight: .medium), trigger: lifted?.key) { _, key in key != nil }
        .sensoryFeedback(.alignment, trigger: over) { _, now in now }
    }

    private func heading(_ title: String, divided: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if divided { Divider().padding(.vertical, 10) }
            Text(verbatim: title.uppercased()).font(.caption.weight(.medium)).tracking(0.6)
                .foregroundStyle(Theme.secondaryText)
                .frame(minHeight: 16).padding(.top, divided ? 6 : 8).padding(.bottom, 4).padding(.leading, 10)
                .accessibilityAddTraits(.isHeader)
        }
        .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
    }

    private var main: some View {
        let selected = session.page == nil && session.selection == .main
        return Button {
            if !selected { session.select(.main) }
            drawer.close()
        } label: {
            HStack(spacing: 0) {
                row(ui("Main chat"), key: "chat")
                if let id = index.main, let count = session.updateCounts?[id] {
                    WorkspaceUnreadCount(count: count).padding(.trailing, 10)
                }
            }
            .background(selected ? Color.drawerSelection : .clear, in: RoundedRectangle(cornerRadius: 14))
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.main")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
    }

    private var pages: some View {
        let order = index.order
        let preview = lifted.flatMap { held in
            held.movement.map { over ? order.removing(held.key) : destination(held.key, at: $0.location) }
        } ?? order
        let slots = order.all, shown = preview.all
        return ForEach(Array(slots.enumerated()), id: \.element) { position, key in
            let displayed = shown.indices.contains(position) ? shown[position] : nil
            let item = WorkspaceDestination(displayed ?? key, in: index, ui: ui)
            let selected = item.selected(on: session.page)
            VStack(spacing: 0) {
                if key == order.others.first { Divider().padding(.vertical, 10) }
                HStack(spacing: 0) {
                    Button {
                        guard lift == nil, displayed == key, released.timeIntervalSinceNow < -0.2 else { return }
                        drawer.close()
                        if !selected || session.page?.path != item.path { session.navigate(item.path) }
                    } label: {
                        row(item.title, key: displayed ?? key, mark: item.mark(session.client))
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.page.\(key)")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityActions { WorkspaceMoves(key: key, order: index.order, session: session) }
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames[key] = $0 }
                    .onDisappear { frames[key] = nil }
                    .simultaneousGesture(hold(key), including: index.order.canRemove(key) ? .all : .subviews)
                    if arranging {
                        Menu { WorkspaceMoves(key: key, order: index.order, session: session) } label: {
                            Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .workspaceValueMenu().fixedSize()
                        .accessibilityLabel(ui("More: \(item.title)"))
                        .accessibilityIdentifier("workspace.moves.\(key)")
                    }
                }
                .background(selected ? Color.drawerSelection : Color.clear, in: RoundedRectangle(cornerRadius: 14))
                .opacity(displayed == nil || displayed == lifted?.key ? 0 : 1)
                .animation(motion, value: displayed)
            }
            .moveDisabled(index.order.canRemove(key))
            .listRowInsets(EdgeInsets(top: 1, leading: 0, bottom: 0, trailing: 0))
            .listRowSeparator(.hidden).listRowBackground(Color.clear)
        }
        .onMove { session.movePages($0, to: $1, in: index.order) }
        .disabled(session.saving)
    }

    private func hold(_ key: String) -> some Gesture {
        LongPressGesture(minimumDuration: 0.38, maximumDistance: 10)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .global))
            .updating($lift) { value, state, _ in
                guard case .second(true, let movement) = value else { return }
                state = Lift(key: key, movement: movement)
            }
            .onEnded { value in
                guard case .second(true, let movement) = value else { return }
                released = .now
                guard !cancelled, phase == .active, let movement, index.order == session.index?.order,
                      index.order.canRemove(key), !session.saving else { return }
                if target.contains(movement.location) {
                    withAnimation(motion) { session.remove(key) }
                } else {
                    let next = destination(key, at: movement.location)
                    if next != index.order { withAnimation(motion) { session.move(next) } }
                }
            }
    }

    private func row(_ title: String, key: String? = nil, symbol: String = "globe", mark: WorkspaceSpaceMark? = nil) -> some View {
        HStack(spacing: 12) {
            Group {
                if let mark { mark }
                else if let key, !key.hasPrefix("space:") {
                    TabGlyph(key: key).stroke(style: .navigation(22))
                } else { Image(systemName: symbol).font(.system(size: 17)) }
            }
            .frame(width: 22, height: 22).accessibilityHidden(true)
            Text(verbatim: title).font(.callout.weight(key == nil ? .regular : .medium))
                .multilineTextAlignment(.leading).lineLimit(textSize.isAccessibilitySize ? 2 : 1)
        }
        .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }

    private var actions: some View {
        HStack(spacing: 10) {
            button(ui("Settings"), symbol: "gearshape", id: "settings") {
                drawer.close()
                session.navigate("settings")
            }
            Button(action: drawer.search) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").accessibilityHidden(true)
                    Text(ui("Search")).lineLimit(1)
                }
                .font(.callout).foregroundStyle(Theme.secondaryText)
                .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background { ChatHeaderSurface(shape: Capsule()) }.contentShape(Capsule())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.search")
            button(ui("New chat"), symbol: "square.and.pencil", id: "new") {
                session.select(.new)
                drawer.close()
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.top, 16).padding(.bottom, 12)
    }

    private func button(_ title: String, symbol: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 18))
                .frame(width: 44, height: 44)
                .background { ChatHeaderSurface(shape: Circle()) }.contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
    }
}
