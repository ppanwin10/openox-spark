import SwiftUI
import OSLog
#if os(macOS)
import AppKit
#endif

struct WorkspaceAction: View {
    let title: String
    let icon: String
    let id: String
    var selected = false
    var size: CGFloat = 36
    var glyph: CGFloat = 17
    var mark: WorkspaceSpaceMark?
    var template: String?
    var action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: Bool
    @State private var hovered = false
    @State private var presses = 0

    var body: some View {
        Button {
            if !reduceMotion { presses += 1 }
            action()
        } label: {
            Group {
                if let mark { mark }
                else if let template { Image(template).accessibilityHidden(true) }
                else { Image(systemName: icon).symbolEffect(.pulse, options: .nonRepeating, value: presses).accessibilityHidden(true) }
            }
            .font(.system(size: glyph, weight: .regular))
            .foregroundStyle(hovered || selected || focused ? Theme.text : Theme.text.opacity(0.84))
            .frame(width: size, height: size)
            .background(selected || hovered ? Theme.surface : Color.clear, in: Circle())
            .frame(minWidth: Theme.buttonHeight, minHeight: Theme.buttonHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .focused($focused)
        .onHover { hovered = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.1), value: hovered)
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("workspace.\(id)")
        .workspaceHint(title, visible: hovered || focused)
    }
}

struct WorkspacePress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.62 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.1), value: configuration.isPressed)
    }
}

#if os(macOS)
private struct WorkspaceHint: PreferenceKey {
    struct Target { let title: String; let bounds: Anchor<CGRect> }
    static let defaultValue: Target? = nil
    static func reduce(value: inout Target?, nextValue: () -> Target?) {
        if let next = nextValue() { value = next }
    }
}

struct WorkspaceWindowHandle: NSViewRepresentable {
    final class Handle: NSView {
        override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    }
    func makeNSView(context: Context) -> Handle { Handle() }
    func updateNSView(_ nsView: Handle, context: Context) {}
}
#endif

extension View {
    func workspaceValueMenu() -> some View {
        self
            #if os(macOS)
            .menuStyle(.button).buttonStyle(.plain)
            #else
            .menuStyle(.borderlessButton)
            #endif
            .menuIndicator(.hidden).menuOrder(.fixed)
    }

    @ViewBuilder func workspaceHint(_ label: String, visible: Bool) -> some View {
        #if os(macOS)
        anchorPreference(key: WorkspaceHint.self, value: .bounds) { visible ? .init(title: label, bounds: $0) : nil }
        #else
        self
        #endif
    }

    @ViewBuilder func workspaceHints(reduced: Bool) -> some View {
        #if os(macOS)
        overlayPreferenceValue(WorkspaceHint.self) { target in
            GeometryReader { proxy in
                if let target {
                    let box = proxy[target.bounds]
                    let rail = box.midX < 78
                    Text(verbatim: target.title)
                        .font(.system(size: 13, weight: .medium))
                        .lineLimit(2)
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .foregroundStyle(Theme.text)
                        .background(Color(light: 0xEDEDEF, dark: 0x343436), in: Capsule())
                        .frame(maxWidth: 196, alignment: rail ? .leading : .center)
                        .position(x: rail ? 174 : min(proxy.size.width - 103, max(103, box.midX)),
                                  y: rail ? box.midY : box.minY < 46 ? box.maxY + 22 : box.minY - 23)
                        .transition(reduced ? .identity : .opacity.animation(.easeOut(duration: 0.08)))
                        .accessibilityHidden(true)
                }
            }.allowsHitTesting(false)
        }
        #else
        self
        #endif
    }
}

struct WorkspaceSpaceMark: View {
    let client: WorkspaceClient
    let artwork: WorkspaceClient.Artwork
    var size: CGFloat = 22
    @State private var visible = false
    @State private var loaded: (mark: WorkspaceClient.Artwork, image: CGImage)?

    var body: some View {
        let requested = visible ? artwork : nil
        Group {
            if let loaded, loaded.mark == artwork {
                Image(decorative: loaded.image, scale: 1).resizable().scaledToFit()
            } else {
                Image(systemName: "globe")
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .onGeometryChange(for: Bool.self) { proxy in
            guard let viewport = proxy.bounds(of: .scrollView) else { return true }
            return viewport.intersects(CGRect(origin: .zero, size: proxy.size))
        } action: { visible = $0 }
        .task(id: requested) {
            guard let requested, loaded?.mark != requested else { return }
            do {
                let image = try await client.spaceIcon(requested)
                guard !Task.isCancelled else { return }
                loaded = (requested, image)
            } catch {
                if !Task.isCancelled { Log.workspace.warning("Space icon unavailable; showing the default mark") }
            }
        }
    }
}

extension Color {
    static let drawerSelection = Color(light: 0xF1F1F1, dark: 0x2D2D2D)
}

struct WorkspaceDestination {
    let title: String
    let icon: String
    let path: String
    var artwork: WorkspaceClient.Artwork?

    init(_ key: String, in index: WorkspaceClient.Index) {
        switch key {
        case "feed": (title, icon, path) = (String(localized: "Feed"), "newspaper", "feed")
        case "ideas": (title, icon, path) = (String(localized: "Ideas"), "lightbulb", "ideas")
        case "goals": (title, icon, path) = (String(localized: "Goals"), "checkmark.square", "goals")
        case "computer": (title, icon, path) = (String(localized: "Computer"), "desktopcomputer", index.computerPath)
        case "connectors": (title, icon, path) = (String(localized: "Connectors"), "square.grid.2x2", "connectors")
        case "library": (title, icon, path) = (String(localized: "Library"), "square.on.square", "library/spaces")
        default:
            title = index.spaces[key]?.name ?? String(localized: "Space")
            icon = "globe"
            artwork = index.spaces[key]?.icon
            path = "spaces/" + ComputerAPI.segment(String(key.dropFirst("space:".count)))
        }
    }

    func mark(_ client: WorkspaceClient?) -> WorkspaceSpaceMark? {
        guard let artwork, let client else { return nil }
        return WorkspaceSpaceMark(client: client, artwork: artwork)
    }

    func selected(on page: WorkspaceClient.Page?) -> Bool {
        guard let page else { return false }
        return page.path == path || path == WorkspaceClient.Page.library.path && WorkspaceClient.Page.libraryPages.contains(page)
    }

    static let create = "create-space?from=%23%2Flibrary%2Fspaces"
}

struct WorkspaceMoves: View {
    let key: String
    let order: WorkspaceClient.Order
    let session: WorkspaceSession

    var body: some View {
        let top = order.tabs.contains(key)
        let section = top ? order.tabs : order.others
        if let position = section.firstIndex(of: key) {
            Button(top ? String(localized: "Remove from Tabs") : String(localized: "Move to Tabs")) {
                session.move(order.moving(key, toTabs: !top, at: top ? 0 : order.tabs.count))
            }.accessibilityIdentifier("workspace.section.\(key)")
            if position > 0 {
                Button(String(localized: "Move up")) { session.move(order.moving(key, toTabs: top, at: position - 1)) }
                    .accessibilityIdentifier("workspace.up.\(key)")
            }
            if position + 1 < section.count {
                Button(String(localized: "Move down")) { session.move(order.moving(key, toTabs: top, at: position + 1)) }
                    .accessibilityIdentifier("workspace.down.\(key)")
            }
        }
    }
}

#if os(macOS)
struct WorkspaceHostPicker: View {
    let session: WorkspaceSession
    let close: () -> Void
    @Environment(AppModel.self) private var model

    private var available: Bool {
        AppModel.nativeHostSwitch && model.hostCommandsEnabled && model.switchingSession === session &&
            !session.holdsHostSwitch && model.store.selected.map(session.matches) == true
    }

    var body: some View {
        let title = String(localized: "Switch computer")
        Button {
            guard available else { return }
            close()
            model.sheet = .hosts
            model.showMainWindow?()
        } label: {
            Image("NavHost").frame(width: 30, height: 30).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).help(title).accessibilityLabel(title)
        .accessibilityIdentifier("workspace.list-hosts").disabled(!available)
    }
}

struct WorkspaceRail: View {
    let session: WorkspaceSession
    let client: WorkspaceClient
    let index: WorkspaceClient.Index
    let search: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    @GestureState private var drag: Lift?
    @State private var cancelled = false
    private let pitch: CGFloat = 54
    private let gap: CGFloat = 16

    private struct Lift {
        let key: String
        let offset: CGSize
    }

    private var order: WorkspaceClient.Order { index.order }
    private var height: CGFloat { CGFloat(order.all.count) * pitch + gap }
    private var motion: Animation? { reduced ? nil : .smooth(duration: 0.19) }

    private func y(_ key: String, in order: WorkspaceClient.Order) -> CGFloat {
        let row = order.all.firstIndex(of: key) ?? 0
        return CGFloat(row) * pitch + (row < order.tabs.count ? 0 : gap)
    }

    private func destination(_ lift: Lift) -> WorkspaceClient.Order {
        let center = y(lift.key, in: order) + pitch / 2 + lift.offset.height
        guard !cancelled, abs(lift.offset.width) < 65, center >= 0, center <= height else { return order }
        let split = CGFloat(order.tabs.count) * pitch
        let top = center < split + gap / 2
        let row = Int((top ? center : center - split - gap) / pitch)
        return order.moving(lift.key, toTabs: top, at: row)
    }

    private func gesture(_ key: String) -> some Gesture {
        DragGesture(minimumDistance: 5, coordinateSpace: .named("workspace.rail"))
            .updating($drag) { value, state, _ in state = Lift(key: key, offset: value.translation) }
            .onEnded { value in
                let next = destination(Lift(key: key, offset: value.translation))
                if phase == .active { withAnimation(motion) { session.move(next) } }
            }
    }

    private var pages: some View {
        let preview = drag.map(destination) ?? order
        return ZStack(alignment: .top) {
            Divider().frame(width: 28)
                .offset(y: CGFloat(preview.tabs.count) * pitch + gap / 2)
                .animation(motion, value: preview.tabs.count)
            ForEach(order.all, id: \.self) { key in
                let item = WorkspaceDestination(key, in: index)
                let lifted = drag?.key == key && !cancelled
                WorkspaceAction(title: item.title, icon: item.icon, id: "page.\(key)", selected: item.selected(on: session.page), size: 44, glyph: 21, mark: item.mark(client)) {
                    if drag == nil { session.navigate(item.path) }
                }
                .frame(width: 78, height: pitch)
                .background {
                    if lifted { Circle().fill(Theme.surface).frame(width: 46, height: 46).shadow(color: .black.opacity(0.2), radius: 8, y: 4) }
                }
                .contentShape(Rectangle())
                .highPriorityGesture(gesture(key))
                .contextMenu { WorkspaceMoves(key: key, order: order, session: session) }
                .zIndex(lifted ? 1 : 0)
                .offset(y: lifted ? y(key, in: order) + (drag?.offset.height ?? 0) : y(key, in: preview))
                .animation(lifted ? nil : motion, value: preview)
            }
        }
        .frame(width: 78, height: height, alignment: .top)
        .coordinateSpace(name: "workspace.rail")
        .disabled(session.saving || session.loading)
        .onChange(of: drag?.key) { _, key in if key == nil { cancelled = false } }
        .onExitCommand { if drag != nil { cancelled = true } }
        .onChange(of: phase) { _, value in if value != .active && drag != nil { cancelled = true } }
        .transformPreference(WorkspaceHint.self) { if drag != nil { $0 = nil } }
    }

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                WorkspaceWindowHandle().frame(height: max(52, min(136, geometry.size.height - height - 258)))
                WorkspaceAction(title: String(localized: "Chat"), icon: "bubble.left", id: "chat", selected: session.page == nil, size: 44, glyph: 21) {
                    session.showChat()
                }.frame(height: pitch)
                WorkspaceAction(title: String(localized: "Search"), icon: "magnifyingglass", id: "search", size: 44, glyph: 21, action: search)
                    .frame(height: pitch)
                ScrollView {
                    VStack(spacing: 0) {
                        pages
                        WorkspaceAction(title: String(localized: "Create a space"), icon: "plus.square", id: "create", size: 44, glyph: 21) {
                            session.openFull(WorkspaceDestination.create)
                        }.frame(height: pitch)
                    }
                }.scrollIndicators(.hidden)
                WorkspaceAction(title: String(localized: "Settings"), icon: "line.3.horizontal", id: "settings", selected: session.page == .settings, size: 44, glyph: 20) {
                    session.navigate("settings")
                }.padding(.bottom, 12)
            }.frame(width: 78)
        }.frame(width: 78)
    }
}
#else
struct WorkspacePhoneTabs: View {
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.colorScheme) private var scheme
    @Namespace private var selection
    @State private var presses = 0

    private var current: String? {
        if session.page == nil && session.selection == .main { return "chat" }
        return index.order.tabs.first { WorkspaceDestination($0, in: index).selected(on: session.page) }
    }

    var body: some View {
        HStack(spacing: 0) {
            tab("chat", title: String(localized: "Main chat")) {
                if session.page != nil || session.selection != .main { session.select(.main) }
            }
            ForEach(index.order.tabs, id: \.self) { key in
                let item = WorkspaceDestination(key, in: index)
                Spacer(minLength: 1)
                tab(key, title: item.title, mark: item.mark(session.client)) {
                    session.navigate(item.path)
                }
            }
        }
        .padding(5)
        .background {
            Capsule().fill(Color.workspaceBackground)
                .overlay { Capsule().fill(Color(light: 0xFFFFFF, dark: 0x2E2E32).opacity(scheme == .dark ? 0.62 : 0.7)) }
                .overlay { Capsule().strokeBorder(Color.primary.opacity(scheme == .dark ? 0.11 : 0.07), lineWidth: 0.5) }
                .compositingGroup()
                .shadow(color: Color(light: 0x18274B, dark: 0x000000).opacity(scheme == .dark ? 0.5 : 0.1), radius: 14, y: 8)
        }
        .padding(.horizontal, 14).padding(.bottom, 10).padding(.top, 2)
        .animation(reduced ? nil : .timingCurve(0.34, 1.36, 0.64, 1, duration: 0.4), value: current)
        .sensoryFeedback(.selection, trigger: presses)
        .disabled(session.sending)
    }

    private func tab(_ key: String, title: String, mark: WorkspaceSpaceMark? = nil, action: @escaping () -> Void) -> some View {
        let active = current == key
        return Button {
            if !active { presses += 1 }
            action()
        } label: {
            Group {
                if let mark { mark.clipShape(RoundedRectangle(cornerRadius: 6)) }
                else {
                    TabGlyph(key: key)
                        .stroke(style: StrokeStyle(lineWidth: active ? 2.1 : 1.82, lineCap: .round, lineJoin: .round))
                        .frame(width: 23, height: 23)
                }
            }
            .accessibilityHidden(true)
            .foregroundStyle(active ? Theme.text : Color(light: 0x3A3A3C, dark: 0xD1D1D6))
            .frame(minWidth: 44, maxWidth: 72, minHeight: 48, maxHeight: 48)
            .background {
                if active {
                    Capsule().fill(Color.primary.opacity(scheme == .dark ? 0.13 : 0.07))
                        .matchedGeometryEffect(id: "tab", in: selection)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityLabel(title)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityIdentifier(key == "chat" ? "workspace.chat" : "workspace.tab.\(key)")
    }
}

struct TabGlyph: Shape {
    let key: String

    func path(in rect: CGRect) -> Path {
        var path = Path()
        func line(_ points: CGPoint...) { path.addLines(points) }
        switch key {
        case "chat":
            path.move(to: CGPoint(x: 20, y: 11.5))
            path.addArc(center: CGPoint(x: 12, y: 11.5), radius: 8, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
            path.addLine(to: CGPoint(x: 5, y: 19.5))
            path.addLine(to: CGPoint(x: 2, y: 21.5))
            path.addLine(to: CGPoint(x: 3.5, y: 16.5))
            path.addCurve(to: CGPoint(x: 20, y: 11.5), control1: CGPoint(x: 0, y: 1), control2: CGPoint(x: 18, y: -1))
        case "feed":
            path.addRoundedRect(in: CGRect(x: 7, y: 3, width: 15, height: 18), cornerSize: CGSize(width: 2, height: 2))
            line(.init(x: 7, y: 7), .init(x: 2, y: 7), .init(x: 2, y: 21), .init(x: 7, y: 21))
            line(.init(x: 11, y: 7), .init(x: 18, y: 7))
            line(.init(x: 11, y: 11), .init(x: 15, y: 11))
        case "ideas":
            path.addArc(center: .init(x: 12, y: 10), radius: 7, startAngle: .degrees(125), endAngle: .degrees(415), clockwise: false)
            path.addLine(to: .init(x: 15, y: 18))
            path.addLine(to: .init(x: 9, y: 18))
            path.closeSubpath()
            line(.init(x: 10, y: 18), .init(x: 10, y: 21), .init(x: 14, y: 21), .init(x: 14, y: 18))
            line(.init(x: 9, y: 21), .init(x: 15, y: 21))
        case "goals":
            path.addRoundedRect(in: CGRect(x: 3, y: 3, width: 18, height: 18), cornerSize: CGSize(width: 2, height: 2))
            line(.init(x: 7, y: 12), .init(x: 10, y: 15), .init(x: 17, y: 8))
        case "library":
            line(.init(x: 6, y: 3), .init(x: 10, y: 7), .init(x: 6, y: 11), .init(x: 2, y: 7))
            path.closeSubpath()
            line(.init(x: 17, y: 3), .init(x: 21, y: 11), .init(x: 13, y: 11))
            path.closeSubpath()
            path.addEllipse(in: CGRect(x: 3, y: 15, width: 6, height: 6))
            path.addRect(CGRect(x: 14, y: 15, width: 7, height: 7))
        case "connectors":
            for x in [3, 15] {
                for y in [3, 15] {
                    path.addRoundedRect(in: CGRect(x: x, y: y, width: 6, height: 6), cornerSize: CGSize(width: 1, height: 1))
                }
            }
        case "computer":
            path.addRect(CGRect(x: 3, y: 3, width: 18, height: 13))
            line(.init(x: 12, y: 16), .init(x: 12, y: 21))
            line(.init(x: 7, y: 21), .init(x: 17, y: 21))
        default:
            path.addRoundedRect(in: CGRect(x: 3, y: 3, width: 18, height: 18), cornerSize: CGSize(width: 2, height: 2))
            line(.init(x: 8, y: 12), .init(x: 16, y: 12))
            line(.init(x: 12, y: 8), .init(x: 12, y: 16))
        }
        return path.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
}

struct WorkspacePhonePages: View {
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let search: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Section {
            Button { dismiss(); session.select(.main) } label: {
                HStack {
                    Label(String(localized: "Main chat"), systemImage: "bubble.left")
                    if let id = index.main, let count = session.updateCounts?[id] {
                        Spacer(minLength: 8)
                        WorkspaceUnreadCount(count: count)
                    }
                }
            }.accessibilityIdentifier("workspace.main")
            Button(action: search) { Label(String(localized: "Search"), systemImage: "magnifyingglass") }
                .accessibilityIdentifier("workspace.search")
        }
        Section(String(localized: "Tabs")) {
            ForEach(index.order.all, id: \.self) { key in
                let item = WorkspaceDestination(key, in: index)
                VStack(spacing: 0) {
                    if key == index.order.others.first { Divider() }
                    HStack {
                        Button { dismiss(); session.navigate(item.path) } label: {
                            Label {
                                Text(verbatim: item.title)
                            } icon: {
                                if let mark = item.mark(session.client) { mark }
                                else { Image(systemName: item.icon) }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityIdentifier("workspace.page.\(key)")
                        Menu { WorkspaceMoves(key: key, order: index.order, session: session) } label: {
                            Image(systemName: "ellipsis").frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(item.title)
                        .accessibilityIdentifier("workspace.moves.\(key)")
                    }
                }
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 2, leading: 16, bottom: 2, trailing: 10))
            }
            .onMove { offsets, destination in
                session.movePages(offsets, to: destination, in: index.order)
            }
            .disabled(session.saving || session.loading)
        }
        Section {
            Button { session.openFull(WorkspaceDestination.create) } label: { Label(String(localized: "Create a space"), systemImage: "plus.square") }
                .accessibilityIdentifier("workspace.create")
            Button { dismiss(); session.navigate("settings") } label: { Label(String(localized: "Settings"), systemImage: "gearshape") }
                .accessibilityIdentifier("workspace.settings")
        }
    }
}
#endif
