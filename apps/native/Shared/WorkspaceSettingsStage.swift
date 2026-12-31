import SwiftUI

/// Decision 0313: what stands above the Settings, in the same window as on the page: a question, a form, a sheet, a menu, and what was just said.
@MainActor @Observable
final class SettingsStage {
    struct Layer: Identifiable {
        let id = UUID()
        let width: CGFloat
        /// Asked by Escape and by a press beside it.
        let leave: () -> Void
        let content: AnyView
    }
    struct Item: Identifiable {
        let title, id: String
        var glyph: String?
        var danger = false
        var chosen: Bool?
        var apart = false
        let run: () -> Void
    }
    struct OpenMenu {
        let id: String
        let items: [Item]
        let anchor: CGRect
        /// The menu of a rule is laid out a little wider.
        let rules: Bool
    }
    struct Said: Identifiable, Equatable {
        let id = UUID()
        let text: String
        var body: String?
        var detail: String?
        var failed = false
    }

    private(set) var layers: [Layer] = []
    private(set) var menu: OpenMenu?
    private(set) var said: [Said] = []
    /// Set by the Settings: closes them, unless something is on its way.
    @ObservationIgnored var close: () -> Void = {}
    @ObservationIgnored private var fading: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private var waiting: [UUID: () -> Void] = [:]

    // MARK: Layers

    /// Shows `content` above everything; `closed` is called once, however it goes. `leave` may keep it.
    @discardableResult
    func present(width: CGFloat, leave: (() -> Void)? = nil, closed: @escaping () -> Void = {}, @ViewBuilder content: (_ close: @escaping () -> Void) -> some View) -> () -> Void {
        menu = nil
        var mine: UUID?
        let close: () -> Void = { [weak self] in
            guard let self, let id = mine, let done = waiting.removeValue(forKey: id) else { return }
            layers.removeAll { $0.id == id }
            done()
        }
        let layer = Layer(width: width, leave: leave ?? close, content: AnyView(content(close)))
        mine = layer.id
        waiting[layer.id] = closed
        layers.append(layer)
        return close
    }

    /// Nothing waits for an answer that can't come any more.
    func clear() {
        menu = nil
        layers = []
        let left = waiting.values
        waiting = [:]
        left.forEach { $0() }
        fading.values.forEach { $0.cancel() }
        fading = [:]
        said = []
    }

    /// Asks before something is done. True only for the confirming button.
    func ask(_ title: String, _ message: String = "", confirm: String, cancel: String? = nil, danger: Bool = false, id: String = "dialog", link: (title: String, address: URL, id: String)? = nil) async -> Bool {
        final class Answer { var yes = false }
        let answer = Answer()
        await withCheckedContinuation { done in
            present(width: 420, closed: { done.resume() }) { close in
                SettingsQuestion(title: title, message: message, confirm: confirm, cancel: cancel, danger: danger, id: id, link: link) { yes in answer.yes = yes; close() }
            }
        }
        return answer.yes
    }

    /// Says something that needs no answer.
    func tell(_ title: String, _ message: String = "", confirm: String, id: String, content: AnyView? = nil) {
        present(width: 420) { close in
            SettingsDialog(title: title, message: message) {
                if let content { content }
                SettingsDialogActions(confirm: confirm, id: id, start: .confirm, act: close)
            }
        }
    }

    /// A form of plain fields. What was typed is given to `submit` once and to nobody else, and goes with the form.
    func form(_ title: String, message: String = "", content: AnyView? = nil, fields: [SettingsForm.Field], confirm: @escaping () -> String, danger: Bool = false, id: String, height: CGFloat = 36,
              protect: Bool = false, submit: @escaping ([String: String]) async throws -> Void) async -> Bool {
        final class Answer { var yes = false }
        let answer = Answer()
        await withCheckedContinuation { done in
            let leave = SettingsForm.Leave()
            present(width: 420, leave: { leave.ask() }, closed: { done.resume() }) { close in
                SettingsForm(title: title, message: message, content: content, fields: fields, confirm: confirm, danger: danger, id: id, height: height, protect: protect, leave: leave, submit: submit) { yes in
                    answer.yes = yes
                    close()
                }
            }
        }
        return answer.yes
    }

    // MARK: Menus

    func open(_ id: String, _ items: [Item], at anchor: CGRect, rules: Bool = false) {
        if menu?.id == id { menu = nil } else { menu = OpenMenu(id: id, items: items, anchor: anchor, rules: rules) }
    }
    func closeMenu() { menu = nil }

    // MARK: What was just said

    func say(_ text: String) { add(Said(text: text), for: 1.8) }

    func fail(_ error: any Error, _ ui: WorkspaceStrings) {
        let plain = SettingsFailure(error, ui)
        add(Said(text: plain.title, body: plain.body, detail: plain.detail, failed: true), for: 8)
    }
    func fail(_ text: String) { add(Said(text: text, failed: true), for: 8) }

    private func add(_ next: Said, for seconds: Double) {
        if let same = said.first(where: { $0.text == next.text && $0.body == next.body && $0.failed == next.failed }) { fade(same.id, after: seconds); return }
        if next.failed, said.filter(\.failed).count > 2, let first = said.first(where: \.failed) { dismiss(first.id) }
        said.append(next)
        fade(next.id, after: seconds)
    }
    private func fade(_ id: UUID, after seconds: Double) {
        fading[id]?.cancel()
        fading[id] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { self?.dismiss(id) }
        }
    }
    func dismiss(_ id: UUID) {
        fading.removeValue(forKey: id)?.cancel()
        said.removeAll { $0.id == id }
    }
}

/// Everything above the Settings, over the whole window.
struct SettingsLayers: View {
    let stage: SettingsStage
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        GeometryReader { room in
            ZStack {
                ForEach(Array(stage.layers.enumerated()), id: \.element.id) { index, layer in
                    let top = index == stage.layers.count - 1
                    ZStack {
                        Color.black.opacity(scheme == .dark ? 0.5 : 0.322).contentShape(Rectangle()).onTapGesture { layer.leave() }.accessibilityHidden(true)
                        layer.content
                            .environment(\.settingsLevel, index + 1).environment(\.settingsRoom, room.size)
                            .frame(width: min(layer.width, room.size.width - 32))
                    }
                    .settingsCovered(!top).accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape, layer.leave)
                    .transition(reduced ? .identity : .opacity.animation(.easeOut(duration: 0.14)))
                }
                if let menu = stage.menu { SettingsMenuCard(menu: menu, stage: stage, origin: room.frame(in: .global).origin) }
            }
            .frame(width: room.size.width, height: room.size.height)
        }
        .ignoresSafeArea()
    }
}

private struct SettingsRoom: EnvironmentKey { static let defaultValue = CGSize(width: 1200, height: 800) }
extension EnvironmentValues {
    /// The window a dialog stands in.
    var settingsRoom: CGSize { get { self[SettingsRoom.self] } set { self[SettingsRoom.self] = newValue } }
}

/// What a dialog or a menu stands on. The shadow is the ground's alone.
private struct SettingsGround: ViewModifier {
    let color: Color
    let radius: CGFloat
    var edge = false
    @Environment(\.colorScheme) private var scheme
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .circular)
        content.background(color).clipShape(shape).background {
            shape.fill(color).shadow(color: .black.opacity(scheme == .dark ? 0.6 : 0.12), radius: 20, y: 12).shadow(color: .black.opacity(scheme == .dark ? 0 : 0.05), radius: 3, y: 2)
        }
        .overlay { if edge { shape.strokeBorder(Theme.cardRule).allowsHitTesting(false) } }
    }
}

/// As high as what it holds, and no higher than there is room for.
struct SettingsFitting<Content: View>: View {
    let limit: CGFloat
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat = 0
    var body: some View {
        ScrollView { content().onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
            .scrollBounceBehavior(.basedOnSize).frame(height: height == 0 ? nil : min(height, limit)).opacity(height == 0 ? 0 : 1)
    }
}

// MARK: - Dialogs

/// The small dialog: a title, what it says, and its buttons.
struct SettingsDialog<Content: View>: View {
    let title: String
    var message = ""
    @ViewBuilder let content: () -> Content
    @Environment(\.settingsRoom) private var room

    var body: some View {
        SettingsFitting(limit: room.height - 34) {
            VStack(alignment: .leading, spacing: 16) {
                Text(verbatim: title).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.dialog-title")
                if !message.isEmpty { Text(verbatim: message).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }
                content()
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(24)
        }
        .foregroundStyle(Theme.text).multilineTextAlignment(.leading)
        .modifier(SettingsGround(color: Theme.settingsDialog, radius: 32))
    }
}

struct SettingsTool { let title, glyph, id: String; let run: () -> Void }

/// The larger one, with its title and a cross at its head.
struct SettingsSheet<Content: View>: View {
    let title: String
    let id: String
    var inset: CGFloat = 20
    var top: CGFloat = 8
    var touch: CGFloat = 36
    /// What else can be done from its head.
    var tool: SettingsTool?
    let close: () -> Void
    @ViewBuilder let content: () -> Content
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsRoom) private var room
    @Environment(\.settingsOff) private var off

    var body: some View {
        let head: CGFloat = touch + 20, limit = min(720, room.height - 48)
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(verbatim: title).pageText(20, 26, .semibold).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                if let tool {
                    Button(action: tool.run) { GlyphIcon(tool.glyph, size: 20).offset(y: -0.5).frame(width: touch, height: touch).contentShape(Circle()) }
                        .buttonStyle(WorkspacePress()).accessibilityLabel(tool.title).help(tool.title).accessibilityIdentifier("workspace.\(tool.id)")
                }
                Button(action: close) { GlyphIcon("close", size: 20).offset(y: -0.5).frame(width: touch, height: touch).contentShape(Circle()) }
                    .buttonStyle(WorkspacePress()).settingsShortcut(.cancelAction).accessibilityLabel(ui["close"]).help(ui["close"]).accessibilityIdentifier("workspace.\(id)-close")
            }
            .padding(.leading, 24).padding(.trailing, 12).padding(.top, 14).padding(.bottom, 6).frame(height: head)
            SettingsFitting(limit: limit - head) {
                VStack(alignment: .leading, spacing: 0, content: content).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, inset).padding(.top, top).padding(.bottom, 20)
            }
        }
        .foregroundStyle(Theme.text).multilineTextAlignment(.leading)
        .modifier(SettingsGround(color: Theme.settingsSheet, radius: 24))
    }
}

/// Cancel and what the dialog is for, at its right.
struct SettingsDialogActions: View {
    var cancel: (() -> Void)?
    var cancelTitle: String?
    let confirm: String
    var danger = false
    var enabled = true
    var busy = false
    let id: String
    var height: CGFloat = 36
    /// Which of the two has the keys when the dialog opens; none where there is a field to write in.
    var start: Start?
    let act: () -> Void
    enum Start { case cancel, confirm }
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsAccent) private var accent
    @FocusState private var focused: Start?

    var body: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            if let cancel {
                key(.cancel, off: busy, cancel) {
                    Button(cancelTitle ?? ui["cancel"], action: cancel).buttonStyle(SettingsButtonStyle(height: height)).settingsShortcut(.cancelAction).settingsDisabled(busy)
                        .accessibilityIdentifier("workspace.\(id)-cancel")
                }
            }
            key(.confirm, off: !enabled || busy, act) {
                Button(confirm, action: act).buttonStyle(SettingsButtonStyle(kind: danger ? .danger : .primary, height: height, accent: accent))
                    .settingsDisabled(!enabled || busy).accessibilityIdentifier("workspace.\(id)-confirm")
            }
        }
        .onAppear { focused = start }
    }

    private func key(_ which: Start, off: Bool, _ press: @escaping () -> Void, @ViewBuilder _ button: () -> some View) -> some View {
        button().focusable(!off).focusEffectDisabled().focused($focused, equals: which)
            .overlay { if focused == which { Capsule(style: .circular).inset(by: -3).stroke(Theme.link, lineWidth: 2).allowsHitTesting(false) } }
            .onKeyPress(.return) { press(); return .handled }.onKeyPress(.space) { press(); return .handled }
    }
}

private struct SettingsAccent: EnvironmentKey { static let defaultValue = WorkspaceAppearance.Accent.auto }
extension EnvironmentValues {
    var settingsAccent: WorkspaceAppearance.Accent { get { self[SettingsAccent.self] } set { self[SettingsAccent.self] = newValue } }
}

private struct SettingsQuestion: View {
    let title, message, confirm: String
    let cancel: String?
    let danger: Bool
    let id: String
    let link: (title: String, address: URL, id: String)?
    let answer: (Bool) -> Void

    var body: some View {
        SettingsDialog(title: title, message: message) {
            if let link {
                Link(link.title, destination: link.address).pageText(14, 20).underline().foregroundStyle(Theme.workspaceAccent).accessibilityIdentifier("workspace.\(link.id)")
            }
            SettingsDialogActions(cancel: { answer(false) }, cancelTitle: cancel, confirm: confirm, danger: danger, id: id, start: .cancel) { answer(true) }
        }
        .accessibilityIdentifier("workspace.\(id)")
    }
}

/// What a dialog says while its request is on its way.
struct SettingsWorking: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsAccent) private var accent
    var body: some View {
        HStack(spacing: 8) {
            OxLoader(size: 16).foregroundStyle(accent.fill)
            Text(ui["dialogSubmitting"]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
        }
        .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.dialog-progress")
    }
}

struct SettingsForm: View {
    struct Field: Identifiable {
        enum Kind { case text, secret, address, lines, toggle }
        let name, label: String
        var kind = Kind.text
        var value = ""
        var hint = ""
        var help: String?
        /// The same in the letters of a footnote.
        var note: String?
        var limit = 0
        /// How many lines of its own a longer text shows.
        var rows = 12
        /// A secret that can be looked at while it is written.
        var reveal = false
        let id: String
    }
    /// How the layer asks the form whether it may go.
    final class Leave { var ask: () -> Void = {} }
    /// A refusal in words of its own.
    struct Refusal: LocalizedError { let text: String; init(_ text: String) { self.text = text }; var errorDescription: String? { text } }

    let title, message: String
    let content: AnyView?
    let fields: [Field]
    let confirm: () -> String
    let danger: Bool
    let id: String
    let height: CGFloat
    let protect: Bool
    let leave: Leave
    let submit: ([String: String]) async throws -> Void
    let finish: (Bool) -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(SettingsStage.self) private var stage
    @Environment(SettingsDesk.self) private var desk
    @State private var values: [String: String] = [:]
    @State private var shown = Set<String>()
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focused: String?

    private func value(_ field: Field) -> Binding<String> { Binding(get: { values[field.name] ?? field.value }, set: { values[field.name] = $0 }) }
    private var dirty: Bool { fields.contains { (values[$0.name] ?? $0.value) != $0.value } }

    var body: some View {
        SettingsDialog(title: title, message: message) {
            if let content { content }
            ForEach(fields) { field in
                if field.kind == .toggle { toggle(field) }
                else {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: field.label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                        if field.kind == .lines { lines(field) }
                        else {
                            SettingsInput(label: field.label, text: value(field), secret: field.kind == .secret && !shown.contains(field.name), hint: field.hint, limit: field.limit, tail: field.reveal ? 50 : 0, id: field.id, focused: $focused, submit: send)
                                .overlay(alignment: .trailing) { if field.reveal { look(field) } }
                        }
                        if let help = field.help { Text(verbatim: help).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
                        if let note = field.note { Text(verbatim: note).pageText(11.67, 17.5) }
                    }
                }
            }
            if let problem { Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.settingsDanger).accessibilityIdentifier("workspace.dialog-error") }
            if busy { SettingsWorking() }
            SettingsDialogActions(cancel: attempt, confirm: confirm(), danger: danger, busy: busy, id: id, height: height,
                                  start: fields.contains { $0.kind != .toggle } ? nil : danger ? .cancel : .confirm, act: send)
        }
        .settingsDisabled(busy)
        .onAppear { leave.ask = attempt }.settingsFocus($focused, fields.first { $0.kind != .toggle }?.id)
        .onDisappear { values = [:]; leave.ask = {} }
        .accessibilityIdentifier("workspace.\(id)")
    }

    private func look(_ field: Field) -> some View {
        let open = shown.contains(field.name)
        return Button { if open { shown.remove(field.name) } else { shown.insert(field.name) }; focused = field.id } label: {
            Text(ui[open ? "passwordHide" : "passwordShow"]).font(.system(size: 13, weight: .semibold, design: .rounded)).foregroundStyle(Theme.text).opacity(open ? 1 : 0.8).padding(.horizontal, 10).frame(minHeight: 30).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.trailing, 6).accessibilityAddTraits(open ? .isSelected : []).accessibilityIdentifier("workspace.\(field.id)-reveal")
    }

    private func toggle(_ field: Field) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: field.label).pageText(14, 21)
                if let help = field.help { Text(verbatim: help).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Toggle(field.label, isOn: Binding(get: { value(field).wrappedValue == "1" }, set: { value(field).wrappedValue = $0 ? "1" : "" })).labelsHidden()
                .toggleStyle(SettingsSwitch()).accessibilityIdentifier("workspace.\(field.id)")
        }
        .padding(.vertical, 4)
    }

    private func lines(_ field: Field) -> some View {
        TextEditor(text: value(field)).font(.system(size: 15)).lineSpacing(4).scrollContentBackground(.hidden).focused($focused, equals: field.id)
            .modifier(SettingsLines(text: value(field).wrappedValue, height: CGFloat(field.rows) * 22 + 22))
            .background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular))
            .overlay {
                if focused == field.id {
                    RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Theme.link).allowsHitTesting(false)
                    RoundedRectangle(cornerRadius: 13.5, style: .circular).inset(by: -1.5).stroke(Theme.settingsRing, lineWidth: 3).allowsHitTesting(false)
                }
            }
            .accessibilityLabel(field.label).accessibilityIdentifier("workspace.\(field.id)")
    }

    private func attempt() {
        guard !busy else { return }
        guard protect, dirty else { finish(false); return }
        Task {
            if await stage.ask(ui["discardChanges"], ui["formCloseBody"],
                               confirm: ui["discard"], danger: true, id: "discard") { finish(false) }
        }
    }

    private func send() {
        guard !busy else { return }
        var given: [String: String] = [:]
        for field in fields { given[field.name] = values[field.name] ?? field.value }
        let secrets = fields.filter { $0.kind == .secret && given[$0.name]?.isEmpty == false }
        if !secrets.isEmpty, !desk.sealed { problem = desk.unsealed; return }
        for field in secrets { values[field.name] = nil }
        busy = true
        problem = nil
        Task {
            do {
                try await submit(given)
                values = [:]
                finish(true)
            } catch {
                busy = false
                problem = SettingsFailure.plain(error, ui)
                focused = fields.first { $0.kind != .toggle }?.id
            }
        }
    }
}

/// The page's margins in a field of several lines, inside what scrolls, and the corner that makes it taller.
private struct SettingsLines: ViewModifier {
    let text: String
    let height: CGFloat
    @State private var more: CGFloat = 0
    @State private var before: CGFloat?

    func body(content: Content) -> some View {
        #if os(macOS)
        content.background { Room(text: text) }.frame(height: height + more).overlay(alignment: .bottomTrailing) { corner }
        #else
        content.contentMargins(.horizontal, 10, for: .scrollContent).contentMargins(.vertical, 13, for: .scrollContent).frame(height: height)
        #endif
    }

    #if os(macOS)
    private var corner: some View {
        Path { path in
            path.move(to: CGPoint(x: 1, y: 9.2)); path.addLine(to: CGPoint(x: 9.2, y: 1))
            path.move(to: CGPoint(x: 5.5, y: 9.2)); path.addLine(to: CGPoint(x: 9.2, y: 5.5))
        }
        .stroke(Color(light: 0x777777, dark: 0xA6A6A6), style: StrokeStyle(lineWidth: 1.1, lineCap: .round)).frame(width: 10, height: 10).padding(5)
        .contentShape(Rectangle()).onHover { $0 ? NSCursor.resizeUpDown.push() : NSCursor.pop() }
        .gesture(DragGesture(minimumDistance: 0, coordinateSpace: .global).onChanged { drag in
            let start = before ?? more
            (before, more) = (start, max(44 - height, start + drag.translation.height))
        }.onEnded { _ in before = nil })
        .accessibilityHidden(true)
    }

    private struct Room: NSViewRepresentable {
        let text: String
        func makeNSView(context: Context) -> NSView { NSView() }
        func updateNSView(_ view: NSView, context: Context) {
            DispatchQueue.main.async {
                var around = view.superview
                while let outer = around {
                    if let editor = Self.editor(in: outer) { editor.textContainerInset = NSSize(width: 10, height: 13); return }
                    around = outer.superview
                }
            }
        }
        private static func editor(in view: NSView) -> NSTextView? {
            for inner in view.subviews {
                if let editor = inner as? NSTextView, !editor.isFieldEditor { return editor }
                if let editor = editor(in: inner) { return editor }
            }
            return nil
        }
    }
    #endif
}

// MARK: - Menus

/// A button that opens a menu below itself, or above where there is no room.
struct SettingsMenuButton<Mark: View>: View {
    let id: String
    let label: String
    var rules = false
    let items: () -> [SettingsStage.Item]
    @ViewBuilder let mark: () -> Mark
    @Environment(SettingsStage.self) private var stage
    @State private var frame = CGRect.zero

    var body: some View {
        Button { stage.open(id, items(), at: frame, rules: rules) } label: { mark().contentShape(Rectangle()) }
            .buttonStyle(WorkspacePress()).onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame = $0 }
            .accessibilityLabel(label).help(rules ? "" : label).accessibilityIdentifier("workspace.\(id)")
    }
}

/// Three dots at the end of a row.
struct SettingsMore: View {
    let name, id: String
    var width: CGFloat = 36
    var height: CGFloat = 36
    var size: CGFloat = 18
    let items: () -> [SettingsStage.Item]
    @Environment(\.workspaceStrings) private var ui
    @State private var hovered = false
    @Environment(\.settingsOff) private var off

    var body: some View {
        SettingsMenuButton(id: id, label: "\(ui["moreOptions"]): \(name)", items: items) {
            GlyphIcon("more", size: size).foregroundStyle(Theme.settingsText).frame(width: width, height: height)
                .background(hovered && !off ? Theme.settingsHover : .clear, in: Capsule(style: .circular))
        }
        .onHover { hovered = $0 }.opacity(off ? 0.4 : 1)
    }
}

/// Where a menu goes: its right edge under the button's, within the window.
private struct SettingsMenuPlace: Layout {
    let anchor: CGRect
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { proposal.replacingUnspecifiedDimensions() }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let card = subviews.first else { return }
        let size = card.sizeThatFits(ProposedViewSize(width: 320, height: bounds.height - 16)), below = anchor.maxY + 6 + size.height <= bounds.height - 8
        let x = min(max(8, anchor.maxX - size.width), bounds.width - size.width - 8), y = below ? anchor.maxY + 6 : max(8, anchor.minY - 6 - size.height)
        card.place(at: CGPoint(x: bounds.minX + x.rounded(), y: bounds.minY + y.rounded()), proposal: ProposedViewSize(size))
    }
}

private struct SettingsMenuCard: View {
    let menu: SettingsStage.OpenMenu
    let stage: SettingsStage
    let origin: CGPoint
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.colorScheme) private var scheme
    @FocusState private var focused: String?
    @State private var hovered: String?

    var body: some View {
        ZStack {
            Color.clear.contentShape(Rectangle()).onTapGesture { stage.closeMenu() }.accessibilityHidden(true)
            SettingsMenuPlace(anchor: menu.anchor.offsetBy(dx: -origin.x, dy: -origin.y)) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(menu.items) { item in
                        if item.apart { Color(light: 0x3C3C43, dark: 0x545458).opacity(scheme == .dark ? 0.65 : 0.29).frame(height: 0.5).padding(.vertical, 5).padding(.horizontal, 10).accessibilityHidden(true) }
                        row(item)
                    }
                }
                .padding(7).frame(minWidth: menu.rules ? 190 : 200).fixedSize()
                .modifier(SettingsGround(color: Theme.settingsDialog, radius: 16, edge: true))
                .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.settings-menu")
            }
            // Escape and the arrows belong to the menu while it is open.
            Button("") { stage.closeMenu() }.keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true).frame(width: 0, height: 0)
        }
        .onKeyPress(.downArrow) { move(1) }.onKeyPress(.upArrow) { move(-1) }.onKeyPress(.home) { focused = menu.items.first?.id; return .handled }
        .onKeyPress(.end) { focused = menu.items.last?.id; return .handled }.onKeyPress(.tab) { stage.closeMenu(); return .handled }
        .onAppear { focused = menu.items.first?.id }
    }

    private func move(_ step: Int) -> KeyPress.Result {
        let at = menu.items.firstIndex { $0.id == focused } ?? (step > 0 ? -1 : 0)
        focused = menu.items[(at + step + menu.items.count) % menu.items.count].id
        return .handled
    }

    private func row(_ item: SettingsStage.Item) -> some View {
        Button { stage.closeMenu(); item.run() } label: {
            HStack(spacing: 10) {
                if let glyph = item.glyph { GlyphIcon(glyph, size: 16).foregroundStyle(item.danger ? Theme.settingsDanger : Theme.workspaceSecondary) }
                Text(verbatim: item.title).pageText(menu.rules ? 14 : 16, menu.rules ? 21 : 24)
                if let chosen = item.chosen { Spacer(minLength: 0); GlyphIcon("check", size: 16).foregroundStyle(Theme.workspaceSecondary).opacity(chosen ? 1 : 0) }
            }
            .padding(.horizontal, menu.rules ? 16 : 8).padding(.vertical, menu.rules ? 12 : 6).frame(maxWidth: .infinity, alignment: .leading)
            .foregroundStyle(item.danger ? Theme.settingsDanger : Theme.text)
            .background(hovered == item.id || focused == item.id && hovered == nil && keyboard ? Theme.settingsHover : .clear, in: RoundedRectangle(cornerRadius: 12, style: .circular)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).focusable().focusEffectDisabled().focused($focused, equals: item.id).onHover { hovered = $0 ? item.id : hovered == item.id ? nil : hovered }
        .onKeyPress(.return) { stage.closeMenu(); item.run(); return .handled }.onKeyPress(.space) { stage.closeMenu(); item.run(); return .handled }
        .accessibilityAddTraits(item.chosen == true ? .isSelected : []).accessibilityIdentifier("workspace.\(item.id)")
    }

    /// The first row is lit only for someone who moves with the keys.
    private var keyboard: Bool { focused != menu.items.first?.id }
}

// MARK: - What was just said

struct SettingsSayings: View {
    let stage: SettingsStage
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        VStack(spacing: 8) { ForEach(stage.said) { saying($0) } }
            .animation(reduced ? nil : .easeOut(duration: 0.2), value: stage.said).accessibilityElement(children: .contain)
    }

    private func saying(_ item: SettingsStage.Said) -> some View {
        HStack(alignment: item.body == nil && item.detail == nil ? .center : .top, spacing: 8) {
            GlyphIcon(item.failed ? "warning" : "check", size: 16).foregroundStyle(item.failed ? Theme.settingsDanger : Theme.link)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: item.text).pageText(15, 20, .semibold)
                if let body = item.body, !body.isEmpty { Text(verbatim: body).pageText(13, 18, .regular).foregroundStyle(Theme.workspaceSecondary) }
                if let detail = item.detail, !detail.isEmpty {
                    DisclosureGroup(ui["technicalDetails"]) { Text(verbatim: detail).pageText(13, 18).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                        .font(.system(size: 13)).padding(.top, 8)
                }
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if item.failed {
                Button { stage.dismiss(item.id) } label: { GlyphIcon("close", size: 14).frame(width: 28, height: 28).contentShape(Circle()) }
                    .buttonStyle(WorkspacePress()).foregroundStyle(Theme.workspaceSecondary).padding(.vertical, -4).padding(.trailing, -6)
                    .accessibilityLabel(ui["dismiss"]).accessibilityIdentifier("workspace.said-dismiss")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Theme.settingsDialog, in: RoundedRectangle(cornerRadius: item.failed ? 24 : 20, style: .circular))
        .overlay { RoundedRectangle(cornerRadius: item.failed ? 24 : 20, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
        .foregroundStyle(Theme.text).transition(.opacity)
        .accessibilityElement(children: .contain).accessibilityIdentifier(item.failed ? "workspace.said-failed" : "workspace.said")
    }
}
