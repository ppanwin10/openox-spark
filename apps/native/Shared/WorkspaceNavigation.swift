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

struct WorkspaceSwitch: ToggleStyle {
    var showsLabel = true
    var accent: WorkspaceAppearance.Accent = .auto
    @Environment(\.accessibilityReduceMotion) private var reduced

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 12) {
                if showsLabel {
                    configuration.label.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Capsule()
                    .fill(configuration.isOn ? accent.fill : Theme.workspaceSecondary)
                    .frame(width: 40, height: 24)
                    .overlay { if configuration.isOn && accent == .neutral { Capsule().strokeBorder(Theme.workspaceSecondary) } }
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle().fill(configuration.isOn ? accent.ink : .white).frame(width: 20, height: 20).padding(2)
                    }
                    .animation(reduced ? nil : .easeOut(duration: 0.16), value: configuration.isOn)
                    .frame(width: 44, height: 44)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch)
        }
    }
}

#if os(macOS)
private struct WorkspaceHint: PreferenceKey {
    struct Target {
        let title: String
        let bounds: Anchor<CGRect>
        var desktopRail = false
        var shortcut: String?
    }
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
                if let target, target.desktopRail {
                    let box = proxy[target.bounds]
                    HStack(spacing: 6) {
                        Text(verbatim: target.title).lineLimit(1)
                        if let shortcut = target.shortcut {
                            Text(verbatim: shortcut).foregroundStyle(.white.opacity(0.8)).fixedSize()
                        }
                    }
                    .font(.system(size: 12)).foregroundStyle(.white)
                    .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 28)
                    .background(Color(light: 0x606060, dark: 0x323232), in: RoundedRectangle(cornerRadius: 8))
                    .shadow(color: .black.opacity(0.16), radius: 12, y: 6)
                    .frame(maxWidth: min(300, max(44, proxy.size.width - 80)), alignment: .leading)
                    .offset(x: box.maxX + 10, y: min(proxy.size.height - 32, max(4, box.midY - 14)))
                    .accessibilityHidden(true)
                    .transition(reduced ? .identity : .opacity.animation(.easeOut(duration: 0.085)))
                } else if let target {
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
extension WorkspaceSession {
    var railBlocked: Bool {
        let model = AppModel.shared
        return sending || pendingRerun != nil || messageEdit != nil || sideEditor != nil ||
            branchReview != nil || rerunReview != nil || goalReview != nil || generationDecision != nil ||
            editingFeed != nil || model.sheet != nil || model.popup != nil || model.fullControl ||
            model.hostSwitch != nil || model.switchingWorkspace
    }
}

struct WorkspaceHostPicker: View {
    let session: WorkspaceSession
    let close: () -> Void
    var menuAvailable: (() -> Bool)?
    @Environment(AppModel.self) private var model

    private var available: Bool {
        AppModel.nativeHostSwitch && menuAvailable?() != false && model.hostCommandsEnabled && model.switchingSession === session &&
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
            if menuAvailable != nil { Label(title, systemImage: "laptopcomputer") }
            else { Image("NavHost").frame(width: 30, height: 30).contentShape(Rectangle()) }
        }
        .buttonStyle(WorkspacePress()).help(title).accessibilityLabel(title)
        .accessibilityIdentifier(menuAvailable == nil ? "workspace.list-hosts" : "workspace.rail-hosts").disabled(!available)
    }
}

enum WorkspaceRailHelp: String, Identifiable {
    case shortcuts, report
    var id: String { rawValue }
    var title: String { self == .shortcuts ? String(localized: "Keyboard shortcuts") : String(localized: "Report an issue") }
}

struct WorkspaceRailHelpView: View {
    let item: WorkspaceRailHelp
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(item.title).font(.system(size: 16, weight: .semibold)).accessibilityAddTraits(.isHeader)
            if item == .shortcuts {
                VStack(spacing: 0) {
                    row(String(localized: "Search"), "⌘K")
                    row(String(localized: "Settings"), "⌘,")
                    row(WorkspaceRailHelp.shortcuts.title, "⌘/")
                    row(String(localized: "Close"), String(localized: "Escape"))
                }
            } else {
                Text(String(localized: "A support submission channel is not configured for this preview. Nothing will be sent."))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(String(localized: "OK")) { dismiss() }
                .keyboardShortcut(.defaultAction).accessibilityIdentifier("workspace.rail-help-close")
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .font(.system(size: 14)).padding(24).frame(width: 420)
        .onExitCommand { dismiss() }
        .accessibilityIdentifier("workspace.rail-\(item.id)-dialog")
    }

    private func row(_ name: String, _ keys: String) -> some View {
        HStack {
            Text(name)
            Spacer()
            Text(verbatim: keys).monospaced()
        }
        .frame(minHeight: 41)
    }
}

struct WorkspaceRailOptions: View {
    let session: WorkspaceSession
    let client: WorkspaceClient
    let available: () -> Bool
    let help: (WorkspaceRailHelp) -> Void
    @Environment(AppModel.self) private var model

    private var ready: Bool { available() && session.uses(client) && !session.railBlocked }

    private var localConsole: Bool {
        client.localConsole && session.uses(client) && session.host.kind == .thisMac &&
            session.host.origin == model.localHost.origin && model.localHost.isRunning && !model.localHost.computerPage
    }

    var body: some View {
        Button(WorkspaceRailHelp.shortcuts.title, systemImage: "keyboard") { if ready { help(.shortcuts) } }
            .keyboardShortcut("/").accessibilityIdentifier("workspace.rail-shortcuts")
        Button(WorkspaceRailHelp.report.title, systemImage: "ladybug") { if ready { help(.report) } }
            .accessibilityIdentifier("workspace.rail-report")
        if localConsole {
            Button(String(localized: "Open Host console"), systemImage: "desktopcomputer") {
                Task {
                    guard ready, localConsole else { return }
                    do {
                        if case .console(let url) = try await model.hostConsoleTarget("open"), ready, localConsole {
                            model.showConsole(url)
                        }
                    } catch { model.show(error.localizedDescription) }
                }
            }
            .accessibilityIdentifier("workspace.rail-console")
        }
        if AppModel.nativeHostSwitch {
            WorkspaceHostPicker(session: session, close: {}, menuAvailable: { ready })
        }
        Divider()
        Button(String(localized: "Settings"), systemImage: "gearshape") { if ready { session.navigate("settings") } }
            .keyboardShortcut(",").accessibilityIdentifier("workspace.settings")
    }
}

private struct RailPress: ButtonStyle {
    let highlighted: Bool
    let focused: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                if configuration.isPressed { Circle().fill(Color(light: 0xE4E4E5, dark: 0x343435)) }
                else if highlighted { Circle().fill(Color(light: 0xEEEFF1, dark: 0x28292B)) }
            }
            .overlay { if focused { Circle().strokeBorder(Theme.workspaceAccent, lineWidth: 2) } }
    }
}

struct WorkspaceRail: View {
    let session: WorkspaceSession
    let client: WorkspaceClient
    let index: WorkspaceClient.Index
    let desktop: Bool
    @Binding var hint: String?
    let available: () -> Bool
    let agent: () -> Void
    let help: (WorkspaceRailHelp) -> Void
    let search: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    @Environment(\.isEnabled) private var enabled
    @State private var hover: String?
    @FocusState private var focus: String?
    @GestureState private var drag: Lift?
    @State private var cancelled = false

    private struct Lift {
        let key: String
        let offset: CGSize
    }

    private struct Layout {
        let pitch: CGFloat
        let extra: CGFloat
        let divider: Int?
        let count: Int
        let desktop: Bool

        init(_ order: WorkspaceClient.Order, height: CGFloat, desktop: Bool) {
            self.desktop = desktop
            let keys = order.all
            count = keys.count
            pitch = desktop ? 44 + min(10, max(6, height * 0.1 - 50)) : 54
            divider = desktop ? keys.firstIndex { $0.hasPrefix("space:") } : order.tabs.count
            extra = desktop ? (divider == nil ? 0 : pitch - 44 + 5) : 16
        }

        var height: CGFloat { CGFloat(count) * pitch + extra }
        var buttonHeight: CGFloat { desktop ? 44 : pitch }
        var rule: CGFloat? { divider.map { CGFloat($0) * pitch + (extra - (pitch - buttonHeight) - 1) / 2 } }

        func y(_ i: Int) -> CGFloat {
            CGFloat(i) * pitch + (i >= (divider ?? count) ? extra : 0)
        }

        func spacer(_ available: CGFloat, portrait: Bool) -> CGFloat {
            let cap = min(140, max(94, 0.17 * available))
            let needed = height + 2 * pitch + 44 + 8 + 60
            return max(portrait ? 94 : 32, min(cap, available - needed)).rounded()
        }
    }

    private var order: WorkspaceClient.Order { index.order }
    private var motion: Animation? { reduced ? nil : .smooth(duration: 0.19) }

    private func destination(_ lift: Lift, layout: Layout) -> WorkspaceClient.Order {
        guard !cancelled, abs(lift.offset.width) < 65, let source = order.all.firstIndex(of: lift.key) else { return order }
        let center = layout.y(source) + layout.buttonHeight / 2 + lift.offset.height
        guard center >= 0, center <= layout.height else { return order }
        if !desktop {
            let split = CGFloat(order.tabs.count) * layout.pitch
            let top = center < split + layout.extra / 2
            let row = Int((top ? center : center - split - layout.extra) / layout.pitch)
            return order.moving(lift.key, toTabs: top, at: row)
        }
        let offset = (layout.pitch - layout.buttonHeight) / 2
        let adjusted = center + offset - (center >= (layout.rule ?? .infinity) ? layout.extra : 0)
        let position = min(layout.count - 1, max(0, Int(adjusted / layout.pitch)))
        let top = position < order.tabs.count
        return order.moving(lift.key, toTabs: top, at: top ? position : position - order.tabs.count)
    }

    private func gesture(_ key: String, layout: Layout) -> some Gesture {
        DragGesture(minimumDistance: 5, coordinateSpace: .named("workspace.rail"))
            .updating($drag) { value, state, _ in state = Lift(key: key, offset: value.translation) }
            .onEnded { value in
                let next = destination(Lift(key: key, offset: value.translation), layout: layout)
                if phase == .active && enabled && order == session.index?.order { withAnimation(motion) { session.move(next) } }
            }
    }

    private func pages(_ layout: Layout, height: CGFloat) -> some View {
        let preview = drag.map { destination($0, layout: layout) } ?? order
        let target = Layout(preview, height: height, desktop: desktop)
        let rows = drag == nil ? [:] : Dictionary(uniqueKeysWithValues: preview.all.enumerated().map { ($1, $0) })
        return ZStack(alignment: .top) {
            if !desktop {
                Divider().frame(width: 28)
                    .offset(y: CGFloat(preview.tabs.count) * layout.pitch + layout.extra / 2)
                    .animation(motion, value: preview.tabs.count)
            } else if let y = target.rule {
                Theme.desktopRule.frame(width: 28, height: 1)
                    .offset(y: y).animation(motion, value: y).allowsHitTesting(false)
            }
            ForEach(Array(order.all.enumerated()), id: \.element) { position, key in
                let item = WorkspaceDestination(key, in: index)
                let lifted = drag?.key == key && !cancelled
                action(item.title, key: key, icon: item.icon, id: "page.\(key)", selected: item.selected(on: session.page), mark: item.mark(client)) {
                    if drag == nil { session.navigate(item.path) }
                }
                .frame(width: 78, height: layout.buttonHeight)
                .background {
                    if lifted { Circle().fill(Theme.surface).frame(width: 46, height: 46).shadow(color: .black.opacity(0.2), radius: 8, y: 4) }
                }
                .contentShape(Rectangle())
                .highPriorityGesture(gesture(key, layout: layout))
                .contextMenu { WorkspaceMoves(key: key, order: order, session: session) }
                .accessibilityActions { WorkspaceMoves(key: key, order: order, session: session) }
                .zIndex(lifted ? 1 : 0)
                .offset(y: lifted ? layout.y(position) + (drag?.offset.height ?? 0) : target.y(rows[key] ?? position))
                .animation(lifted ? nil : motion, value: preview)
            }
        }
        .frame(width: 78, height: layout.height, alignment: .top)
        .coordinateSpace(name: "workspace.rail")
        .disabled(session.saving || session.loading)
        .onChange(of: drag?.key) { _, key in
            if key == nil { cancelled = false }
            else { hint = nil }
        }
        .onChange(of: order) { _, _ in if drag != nil { cancelled = true } }
        .onExitCommand { if drag != nil { cancelled = true } }
        .onChange(of: phase) { _, value in if value != .active && drag != nil { cancelled = true } }
        .transformPreference(WorkspaceHint.self) { if drag != nil { $0 = nil } }
    }

    private func decorate<V: View>(_ view: V, _ title: String, _ id: String, selected: Bool = false) -> some View {
        view.buttonStyle(RailPress(highlighted: selected || hover == id, focused: focus == id))
            .focused($focus, equals: id)
            .onHover { inside in
                if inside { hover = id }
                else if hover == id { hover = nil }
            }
            .accessibilityLabel(title)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("workspace.\(id)")
            .anchorPreference(key: WorkspaceHint.self, value: .bounds) { anchor in
                guard hint == id, enabled, drag == nil else { return nil }
                return .init(title: title, bounds: anchor, desktopRail: true, shortcut: id == "search" ? "⌘K" : nil)
            }
    }

    @ViewBuilder private func action(_ title: String, key: String, icon: String, id: String, selected: Bool = false,
                                     mark: WorkspaceSpaceMark? = nil, perform: @escaping () -> Void) -> some View {
        if desktop {
            let button = Button {
                hint = nil
                hover = nil
                guard available(), session.uses(client), !session.railBlocked else { return }
                perform()
            } label: {
                Group {
                    if let mark { mark }
                    else if key.hasPrefix("space:") { Image(systemName: icon).font(.system(size: 20)) }
                    else if key == "search" { Image("NavSearch") }
                    else if key == "agent" { AgentPortrait(image: session.portrait, size: 44) }
                    else { TabGlyph(key: key).stroke(style: .navigation(22)).frame(width: 22, height: 22) }
                }
                .accessibilityHidden(true).foregroundStyle(Theme.text)
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            decorate(button, title, id, selected: selected)
                .keyboardShortcut(id == "search" ? KeyboardShortcut("k", modifiers: .command) : nil)
        } else {
            WorkspaceAction(title: title, icon: icon, id: id, selected: selected, size: 44, glyph: 21, mark: mark, action: perform)
        }
    }

    private var chat: some View {
        action(String(localized: "Chat"), key: "chat", icon: "bubble.left", id: "chat", selected: session.page == nil) {
            if !desktop { session.showChat() }
            else if session.page != nil || session.selection != .main || session.chatProblem != nil { session.select(.main) }
        }
    }

    private var find: some View {
        action(String(localized: "Search"), key: "search", icon: "magnifyingglass", id: "search", perform: search)
    }

    private var create: some View {
        action(String(localized: "Create a space"), key: "create", icon: "plus.square", id: "create") {
            session.openFull(WorkspaceDestination.create)
        }
    }

    private var options: some View {
        let menu = Menu {
            WorkspaceRailOptions(session: session, client: client, available: available, help: help)
        } label: {
            TabGlyph(key: "menu").stroke(style: .navigation(22)).frame(width: 22, height: 22)
                .foregroundStyle(Theme.text).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .menuStyle(.button).menuIndicator(.hidden).menuOrder(.fixed).fixedSize()
        return decorate(menu, String(localized: "More options"), "rail-menu", selected: session.page == .settings)
    }

    var body: some View {
        GeometryReader { geometry in
            let height = geometry.size.height
            let layout = Layout(order, height: height, desktop: desktop)
            VStack(spacing: 0) {
                if desktop {
                    WorkspaceWindowHandle().frame(height: layout.spacer(height, portrait: session.page != nil))
                        .overlay(alignment: .top) {
                            if session.page != nil {
                                action(String(localized: "Open Agent"), key: "agent", icon: "person.crop.circle",
                                       id: "rail-agent", perform: agent).padding(.top, 40)
                            }
                        }
                } else {
                    WorkspaceWindowHandle().frame(height: max(52, min(136, height - layout.height - 258)))
                    chat.frame(height: layout.pitch)
                    find.frame(height: layout.pitch)
                }
                ScrollView {
                    VStack(spacing: 0) {
                        if desktop {
                            chat.frame(height: layout.pitch, alignment: .top)
                            find.frame(height: layout.pitch, alignment: .top)
                        }
                        pages(layout, height: height)
                        create.frame(height: layout.buttonHeight)
                    }
                    .padding(.vertical, desktop ? 4 : 0)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView).minY } action: { _ in
                        if desktop && (hover != nil || hint != nil) { hover = nil; hint = nil }
                    }
                }.scrollIndicators(.hidden)
                if desktop {
                    options.padding(.top, 6).padding(.bottom, 10)
                } else {
                    WorkspaceAction(title: String(localized: "Settings"), icon: "line.3.horizontal", id: "settings", selected: session.page == .settings, size: 44, glyph: 20) {
                        session.navigate("settings")
                    }.padding(.bottom, 12)
                }
            }.frame(width: 78)
            .task(id: hover) {
                guard desktop else { return }
                hint = nil
                guard let hover else { return }
                do { try await Task.sleep(for: .milliseconds(85)) } catch { return }
                if !Task.isCancelled && drag == nil && enabled && self.hover == hover { hint = hover }
            }
            .onChange(of: focus) { _, next in if desktop { hint = next } }
            .onChange(of: enabled) { _, active in if !active { hover = nil; hint = nil } }
            .onChange(of: geometry.size) { _, _ in
                if drag != nil { cancelled = true }
                hover = nil
                hint = nil
            }
            .onChange(of: session.page) { _, _ in hover = nil; hint = nil }
            .onChange(of: phase) { _, next in if next != .active { hover = nil; hint = nil } }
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
                        .stroke(style: .navigation(23, selected: active))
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

#endif

extension StrokeStyle {
    static func navigation(_ size: CGFloat, selected: Bool = false) -> Self {
        Self(lineWidth: size / 24 * (selected ? 2.2 : 1.9), lineCap: .round, lineJoin: .round)
    }
}

struct TabGlyph: Shape {
    let key: String

    func path(in rect: CGRect) -> Path {
        var path = Path()
        func line(_ points: CGPoint...) { path.addLines(points) }
        switch key {
        case "menu":
            line(.init(x: 4, y: 9), .init(x: 20, y: 9))
            line(.init(x: 4, y: 15), .init(x: 14, y: 15))
        case "close":
            line(.init(x: 6, y: 6), .init(x: 18, y: 18))
            line(.init(x: 18, y: 6), .init(x: 6, y: 18))
        case "download":
            line(.init(x: 12, y: 4), .init(x: 12, y: 16))
            line(.init(x: 6, y: 11), .init(x: 12, y: 17), .init(x: 18, y: 11))
            line(.init(x: 5, y: 20), .init(x: 19, y: 20))
        case "file":
            line(.init(x: 7, y: 3), .init(x: 14, y: 3), .init(x: 19, y: 8), .init(x: 19, y: 21), .init(x: 7, y: 21))
            path.addArc(center: .init(x: 7, y: 19), radius: 2, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
            path.addLine(to: .init(x: 5, y: 5))
            path.addArc(center: .init(x: 7, y: 5), radius: 2, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
            line(.init(x: 14, y: 3), .init(x: 14, y: 8), .init(x: 19, y: 8))
        case "globe":
            path.addEllipse(in: CGRect(x: 3, y: 3, width: 18, height: 18))
            line(.init(x: 3.6, y: 9), .init(x: 20.4, y: 9))
            line(.init(x: 3.6, y: 15), .init(x: 20.4, y: 15))
            let angle = asin(9.0 / 14)
            path.move(to: .init(x: 12, y: 3))
            path.addArc(center: .init(x: 12 - sqrt(115), y: 12), radius: 14, startAngle: .radians(-angle), endAngle: .radians(angle), clockwise: false)
            path.move(to: .init(x: 12, y: 3))
            path.addArc(center: .init(x: 12 + sqrt(115), y: 12), radius: 14, startAngle: .radians(.pi + angle), endAngle: .radians(.pi - angle), clockwise: true)
        case "image":
            path.addRoundedRect(in: CGRect(x: 4, y: 4, width: 16, height: 16), cornerSize: CGSize(width: 1, height: 1))
            line(.init(x: 4, y: 16), .init(x: 8.5, y: 11.5), .init(x: 12.5, y: 15.5), .init(x: 15.5, y: 12.5), .init(x: 20, y: 16))
            path.addEllipse(in: CGRect(x: 14.5, y: 7, width: 2, height: 2))
        case "play":
            line(.init(x: 8, y: 5), .init(x: 8, y: 19), .init(x: 19, y: 12))
            path.closeSubpath()
        case "speaker":
            line(.init(x: 4, y: 9.5), .init(x: 4, y: 14.5), .init(x: 8, y: 14.5), .init(x: 13, y: 18.5), .init(x: 13, y: 5.5), .init(x: 8, y: 9.5))
            path.closeSubpath()
            path.move(to: .init(x: 16.5, y: 9))
            path.addArc(center: .init(x: 16.5 - sqrt(7), y: 12), radius: 4, startAngle: .radians(-asin(0.75)), endAngle: .radians(asin(0.75)), clockwise: false)
            path.move(to: .init(x: 19, y: 6.5))
            path.addArc(center: .init(x: 19 - sqrt(26), y: 12), radius: 7.5, startAngle: .radians(-asin(5.5 / 7.5)), endAngle: .radians(asin(5.5 / 7.5)), clockwise: false)
        case "folder":
            line(.init(x: 5, y: 5), .init(x: 9, y: 5), .init(x: 11, y: 7), .init(x: 19, y: 7))
            path.addArc(center: .init(x: 19, y: 9), radius: 2, startAngle: .degrees(-90), endAngle: .zero, clockwise: false)
            path.addLine(to: .init(x: 21, y: 17))
            path.addArc(center: .init(x: 19, y: 17), radius: 2, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
            path.addLine(to: .init(x: 5, y: 19))
            path.addArc(center: .init(x: 5, y: 17), radius: 2, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
            path.addLine(to: .init(x: 3, y: 7))
            path.addArc(center: .init(x: 5, y: 7), radius: 2, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
        case "sort":
            line(.init(x: 4, y: 6), .init(x: 20, y: 6))
            line(.init(x: 7, y: 12), .init(x: 17, y: 12))
            line(.init(x: 10, y: 18), .init(x: 14, y: 18))
        case "plus":
            line(.init(x: 12, y: 5), .init(x: 12, y: 19))
            line(.init(x: 5, y: 12), .init(x: 19, y: 12))
        case "chevron":
            line(.init(x: 9, y: 6), .init(x: 15, y: 12), .init(x: 9, y: 18))
        case "chat":
            path.move(to: CGPoint(x: 20, y: 11.5))
            path.addArc(center: CGPoint(x: 12, y: 11.5), radius: 8, startAngle: .zero, endAngle: .degrees(90), clockwise: false)
            path.addLine(to: CGPoint(x: 5, y: 19.5))
            path.addLine(to: CGPoint(x: 2, y: 21.5))
            path.addLine(to: CGPoint(x: 3.5, y: 16.5))
            let start: Double = atan2(2.5, -8.25)
            path.addArc(center: CGPoint(x: 11.75, y: 14), radius: hypot(8.25, 2.5),
                        startAngle: .radians(start), endAngle: .radians(start + .pi), clockwise: false)
            path.closeSubpath()
        case "feed":
            path.addRoundedRect(in: CGRect(x: 7, y: 3, width: 15, height: 18), cornerSize: CGSize(width: 2, height: 2))
            line(.init(x: 6, y: 7), .init(x: 4, y: 7))
            path.addArc(center: .init(x: 4, y: 9), radius: 2, startAngle: .degrees(-90), endAngle: .degrees(-180), clockwise: true)
            path.addLine(to: .init(x: 2, y: 19))
            path.addArc(center: .init(x: 4, y: 19), radius: 2, startAngle: .degrees(180), endAngle: .degrees(90), clockwise: true)
            path.addLine(to: .init(x: 7, y: 21))
            line(.init(x: 11, y: 7), .init(x: 18, y: 7))
            line(.init(x: 11, y: 11), .init(x: 15, y: 11))
        case "ideas":
            let angle: Double = acos(4.0 / 7.0)
            path.addArc(center: .init(x: 12, y: 16 - sqrt(33)), radius: 7,
                        startAngle: .radians(.pi - angle), endAngle: .radians(2 * .pi + angle), clockwise: false)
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
        case "activity":
            for y in [6, 12, 18] as [CGFloat] {
                line(.init(x: 8, y: y), .init(x: 20, y: y))
                line(.init(x: 3, y: y), .init(x: 3.01, y: y))
            }
        case "approvals":
            line(.init(x: 12, y: 3), .init(x: 20, y: 6), .init(x: 20, y: 12))
            path.addCurve(to: .init(x: 12, y: 21), control1: .init(x: 20, y: 16.4), control2: .init(x: 16.6, y: 20.3))
            path.addCurve(to: .init(x: 4, y: 12), control1: .init(x: 7.4, y: 20.3), control2: .init(x: 4, y: 16.4))
            path.addLine(to: .init(x: 4, y: 6))
            path.closeSubpath()
            line(.init(x: 8, y: 12), .init(x: 11, y: 15), .init(x: 16, y: 9))
        case "identity":
            let angle = acos(7.0 / 8)
            path.addArc(center: .init(x: 12, y: 7 + sqrt(15)), radius: 8, startAngle: .radians(.pi + angle),
                        endAngle: .radians(2 * .pi - angle), clockwise: false)
            path.move(to: .init(x: 3, y: 11))
            path.addArc(center: .init(x: 12, y: 11), radius: 9, startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
            for radius in [6, 3] as [CGFloat] {
                line(.init(x: 12 - radius, y: radius == 6 ? 13 : 19), .init(x: 12 - radius, y: 11))
                path.addArc(center: .init(x: 12, y: 11), radius: radius, startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
                path.addLine(to: .init(x: 12 + radius, y: radius == 6 ? 14 : 18))
            }
            line(.init(x: 12, y: 11), .init(x: 12, y: 21))
            line(.init(x: 5, y: 17), .init(x: 5, y: 19))
            line(.init(x: 19, y: 18), .init(x: 19, y: 19))
        case "pencil":
            line(.init(x: 13, y: 5), .init(x: 19, y: 11))
            line(.init(x: 4, y: 20), .init(x: 8.5, y: 19), .init(x: 18.5, y: 9))
            path.addArc(center: .init(x: 17, y: 7.5), radius: 2.12, startAngle: .degrees(45), endAngle: .degrees(-135), clockwise: true)
            path.addLine(to: .init(x: 5.5, y: 16))
            path.closeSubpath()
        case "heart":
            path.move(to: .init(x: 12, y: 21))
            path.addCurve(to: .init(x: 2, y: 8), control1: .init(x: 12, y: 21), control2: .init(x: 2, y: 15))
            let angle = atan(0.1)
            path.addArc(center: .init(x: 7, y: 7.5), radius: sqrt(25.25), startAngle: .radians(.pi - angle), endAngle: .radians(2 * .pi - angle), clockwise: false)
            path.addArc(center: .init(x: 17, y: 7.5), radius: sqrt(25.25), startAngle: .radians(.pi + angle), endAngle: .radians(2 * .pi + angle), clockwise: false)
            path.addCurve(to: .init(x: 12, y: 21), control1: .init(x: 22, y: 15), control2: .init(x: 12, y: 21))
            path.closeSubpath()
        case "tools":
            path.move(to: .init(x: 14.7, y: 6.3))
            path.addQuadCurve(to: .init(x: 14.7, y: 7.7), control: .init(x: 14, y: 7))
            path.addLine(to: .init(x: 16.3, y: 9.3))
            path.addQuadCurve(to: .init(x: 17.7, y: 9.3), control: .init(x: 17, y: 10))
            path.addArc(center: .init(x: 16, y: 8), radius: 6, startAngle: .degrees(-24.3), endAngle: .degrees(114.3), clockwise: false)
            path.addArc(center: .init(x: 5.12, y: 18.88), radius: 2.12, startAngle: .degrees(45), endAngle: .degrees(225), clockwise: false)
            path.addArc(center: .init(x: 16, y: 8), radius: 6, startAngle: .degrees(155.7), endAngle: .degrees(294.3), clockwise: false)
            path.closeSubpath()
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

#if os(iOS)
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
