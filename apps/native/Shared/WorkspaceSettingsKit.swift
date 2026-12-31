import SwiftUI

/// Decision 0313: the parts the page's Settings is made of (apps/linux/web/settings.ts and styles.css), at the page's sizes and in its colours.
extension Theme {
    #if os(macOS)
    static let settingsBackground = Color(light: 0xFCFCFC, dark: 0x28292B)
    #else
    static let settingsBackground = Color(light: 0xF7F7F7, dark: 0x272829)
    #endif
    static let settingsCard = Color(light: 0xEAEAEA, dark: 0x424345)
    /// The small words, values and signs on a card.
    static let settingsNote = Color(light: 0x5C5C5C, dark: 0xB4B6B9)
    /// Between the rows of a card, and between the rows of rules, stores and folders.
    static let settingsRule = Color(light: 0xE4E4E4, dark: 0x343435)
    static let settingsStrongRule = Color(light: 0xD5D5D5, dark: 0x515354)
    static let settingsRound = Color(light: 0xE4E4E4, dark: 0x424345)
    static let settingsDanger = Color(light: 0xB8422E, dark: 0xFF9484)
    static let settingsField = Color(light: 0xEAEAEA, dark: 0x333435)
    static let settingsDialog = Color(light: 0xF4F4F4, dark: 0x272829)
    static let settingsSheet = Color(light: 0xFFFFFF, dark: 0x181818)
    static let settingsHover = Color.primary.opacity(0.055)
    /// Around a field that has the keys.
    static let settingsRing = Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.267)
    static let settingsFaint = Color(light: 0x6B6B70, dark: 0xA3A3A3)
    static let settingsLink = Color(light: 0x285FBE, dark: 0x82BDFF)
}

private struct SettingsOff: EnvironmentKey { static let defaultValue = false }
private struct SettingsLevel: EnvironmentKey { static let defaultValue = 0 }
private struct SettingsWide: EnvironmentKey { static let defaultValue = true }
private struct SettingsRuleColor: EnvironmentKey { static let defaultValue = Theme.settingsRule }

extension EnvironmentValues {
    /// Greyed out by itself, not because something stands above it.
    var settingsOff: Bool { get { self[SettingsOff.self] } set { self[SettingsOff.self] = newValue } }
    /// 0 for the Settings, then one for every dialog above it.
    var settingsLevel: Int { get { self[SettingsLevel.self] } set { self[SettingsLevel.self] = newValue } }
    var settingsWide: Bool { get { self[SettingsWide.self] } set { self[SettingsWide.self] = newValue } }
    var settingsRuleColor: Color { get { self[SettingsRuleColor.self] } set { self[SettingsRuleColor.self] = newValue } }
}

extension View {
    func settingsDisabled(_ off: Bool) -> some View { disabled(off).environment(\.settingsOff, off) }
    /// Under a dialog: out of reach, and as it was.
    func settingsCovered(_ covered: Bool) -> some View { disabled(covered).accessibilityHidden(covered) }
    /// Where the keys go once a dialog stands.
    func settingsFocus(_ focused: FocusState<String?>.Binding, _ id: String?) -> some View {
        task {
            try? await Task.sleep(for: .milliseconds(40))
            guard let id, !Task.isCancelled else { return }
            focused.wrappedValue = id
            #if os(macOS)
            // What stands in a field isn't selected when the page gives it the focus.
            try? await Task.sleep(for: .milliseconds(40))
            let editors = ([NSApp.keyWindow] + NSApp.windows).compactMap { $0?.firstResponder as? NSTextView }
            guard !Task.isCancelled, focused.wrappedValue == id, let editor = editors.first(where: \.isFieldEditor) else { return }
            editor.setSelectedRange(NSRange(location: editor.string.utf16.count, length: 0))
            (editor.superview as? NSClipView)?.scroll(to: .zero)
            #endif
        }
    }
    /// Return and Escape belong to whatever is on top.
    func settingsShortcut(_ key: KeyboardShortcut) -> some View { modifier(SettingsShortcut(key: key)) }
}

private struct SettingsShortcut: ViewModifier {
    let key: KeyboardShortcut
    @Environment(\.settingsLevel) private var level
    @Environment(SettingsStage.self) private var stage: SettingsStage?
    func body(content: Content) -> some View {
        content.keyboardShortcut(stage.map { $0.layers.count == level && $0.menu == nil } ?? true ? key : nil)
    }
}

/// The page's loader: a row of sixteen cells that lives by its own rule and begins as the ox.
struct OxLoader: View {
    var size: CGFloat = 20
    @Environment(\.accessibilityReduceMotion) private var reduced
    private static let ox = 0b0110_0110_1111_1001
    private static let generations: [Int] = {
        func next(_ cells: Int) -> Int {
            (0..<16).reduce(0) { sum, index in
                func alive(_ at: Int) -> Int { (cells >> ((at + 16) % 16)) & 1 }
                return sum | (((75 >> (alive(index - 1) << 2 | alive(index) << 1 | alive(index + 1))) & 1) << index)
            }
        }
        var all = [ox], cells = next(ox)
        while cells != ox, all.count < 256 { all.append(cells); cells = next(cells) }
        return all
    }()

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduced)) { time in
            Canvas { context, box in
                let turn = reduced ? 0 : time.date.timeIntervalSinceReferenceDate / 0.15, count = Self.generations.count
                let at = Int(turn) % count, now = Self.generations[at], then = Self.generations[(at + 1) % count]
                let part = turn - turn.rounded(.down), ease = part * part * (3 - 2 * part), gap = box.width * 0.055, side = (box.width - gap * 3) / 4
                for cell in 0..<16 {
                    func shown(_ cells: Int) -> Double { (cells >> cell) & 1 == 1 ? 1 : cells == Self.ox ? 0 : 0.08 }
                    let opacity = shown(now) + (shown(then) - shown(now)) * ease, scale = 0.72 + opacity * 0.28, edge = side * scale
                    let middle = CGPoint(x: (side + gap) * CGFloat(cell % 4) + side / 2, y: (side + gap) * CGFloat(cell / 4) + side / 2)
                    context.opacity = opacity
                    context.fill(Path(roundedRect: CGRect(x: middle.x - edge / 2, y: middle.y - edge / 2, width: edge, height: edge), cornerRadius: box.width * 0.06), with: .foreground)
                }
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct SettingsLoading: View {
    let text: String
    var height: CGFloat = 96
    var accent = WorkspaceAppearance.Accent.auto
    var body: some View {
        HStack(spacing: 12) {
            OxLoader().foregroundStyle(accent.fill)
            Text(verbatim: text).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary)
        }
        .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
        .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.settings-loading")
    }
}

// MARK: - A page of the Settings

struct SettingsHead: View {
    enum Back { case plain, round, inset }
    let title: String
    var look = Back.plain
    var back: (() -> Void)?
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsWide) private var wide
    @Environment(SettingsStage.self) private var stage

    var body: some View {
        HStack(spacing: look == .inset ? 12 : 8) {
            if let back {
                Button(action: back) {
                    GlyphIcon("back", size: 16, line: 1.5).frame(width: look == .plain ? 36 : 28, height: look == .plain ? 36 : 28)
                        .background(look == .plain ? .clear : Theme.settingsRound, in: Circle()).contentShape(Circle())
                }
                .buttonStyle(WorkspacePress()).reach(8).accessibilityLabel(ui["back"]).help(ui["back"]).accessibilityIdentifier("workspace.settings-back")
            }
            Text(verbatim: title).pageText(18, 24, .medium).lineLimit(1).truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.settings-title")
            SettingsClose(id: "settings-close") { stage.close() }
        }
        .padding(.leading, back == nil ? wide ? 24 : 20 : look == .inset ? 16 : 12).padding(.trailing, 16)
        .frame(height: 60).foregroundStyle(Theme.settingsText)
    }
}

/// The round button that closes the Settings.
struct SettingsClose: View {
    let id: String
    let action: () -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        Button(action: action) {
            GlyphIcon("close", size: 16, line: 1.5).offset(y: -0.5).frame(width: 28, height: 28)
                .background(Theme.settingsRound, in: Circle())
        }
        .buttonStyle(WorkspacePress()).reach(8).settingsShortcut(.cancelAction)
        .accessibilityLabel(ui["close"]).help(ui["close"]).accessibilityIdentifier("workspace.\(id)")
    }
}

struct SettingsPage<Content: View>: View {
    let title: String
    var look = SettingsHead.Back.plain
    var back: (() -> Void)?
    /// What is left below its last row, beyond what every page leaves.
    var last: CGFloat = 0
    /// What opens at its top again when it changes.
    var place: AnyHashable = 0
    @ViewBuilder let content: () -> Content
    @Environment(\.settingsWide) private var wide
    @Environment(SettingsDesk.self) private var desk

    var body: some View {
        VStack(spacing: 0) {
            SettingsHead(title: title, look: look, back: back)
            ScrollViewReader { scroll in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0, content: content)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, wide ? 24 : 16).padding(.bottom, 24 + last).disabled(desk.pending > 0).environment(\.settingsScroll, scroll)
                }
                .scrollDismissesKeyboard(.interactively).id(place)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).multilineTextAlignment(.leading)
    }
}

// MARK: - Groups, cards and rows

struct SettingsCard<Content: View>: View {
    var color: Color?
    @ViewBuilder let content: () -> Content
    @Environment(\.settingsLevel) private var level
    var body: some View {
        let back = color ?? (level > 0 ? Theme.settingsDialog : Theme.settingsCard), radius: CGFloat = level > 0 ? 24 : 16
        VStack(alignment: .leading, spacing: 0, content: content)
            .frame(maxWidth: .infinity, alignment: .leading)
            // Every row draws the line above it; the first one's goes under this.
            .overlay(alignment: .top) { back.frame(height: 1).padding(.horizontal, radius).allowsHitTesting(false) }
            .background(back).clipShape(RoundedRectangle(cornerRadius: radius, style: .circular))
    }
}

struct SettingsGroup<Content: View>: View {
    var title: String?
    var top: CGFloat = 20
    var size: CGFloat = 13
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title {
                Text(verbatim: title).pageText(size, size + (size == 13 ? 5 : 6)).foregroundStyle(Theme.workspaceSecondary).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
            }
            SettingsCard(content: content)
        }
        .padding(.top, top)
    }
}

/// The words below a card.
struct SettingsFootnote: View {
    let text: String
    var size: CGFloat = 13
    var line: CGFloat = 18
    var inset: CGFloat = 4
    var top: CGFloat = 8
    /// What is left below it at the end of a page.
    var last: CGFloat = 0
    init(_ text: String, size: CGFloat = 13, line: CGFloat = 18, inset: CGFloat = 4, top: CGFloat = 8, last: CGFloat = 0) {
        self.text = text; self.size = size; self.line = line; self.inset = inset; self.top = top; self.last = last
    }
    var body: some View {
        Text(verbatim: text).pageText(size, line).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, inset).padding(.top, top).padding(.bottom, last)
    }
}

/// A page that couldn't be read, and trying it again.
struct SettingsTrouble: View {
    let error: any Error
    /// Lower on the pages that hold their own choices.
    var height: CGFloat = 44
    let again: () async -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsProblem(SettingsFailure(error, ui).sentence, id: "settings-error")
            Button(ui["museRetry"]) { Task { await again() } }.buttonStyle(SettingsButtonStyle(small: true, height: height)).accessibilityIdentifier("workspace.settings-retry")
        }
    }
}

struct SettingsTag: View {
    let text: String
    var strong = false
    init(_ text: String, strong: Bool = false) { self.text = text; self.strong = strong }
    var body: some View {
        Text(verbatim: text).pageText(12, 16, .semibold).lineLimit(1).foregroundStyle(strong ? Theme.settingsText : Theme.settingsNote).padding(.horizontal, 8).frame(height: 20)
            .background(strong ? Color(light: 0xFFA500, dark: 0xF5A030).opacity(0.14) : Theme.settingsField, in: Capsule(style: .circular)).fixedSize()
    }
}

struct SettingsLine: Hashable { let text: String; var mono = false; init(_ text: String, mono: Bool = false) { self.text = text; self.mono = mono } }

/// A row named by what it is called, with a tag beside the name and any number of lines below.
struct SettingsEntry<Control: View>: View {
    let name: String
    var strong = false
    var tag: String?
    var lines: [SettingsLine] = []
    var gap: CGFloat = 0
    @ViewBuilder let control: () -> Control

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: name).pageText(14, 20, strong ? .bold : .regular)
                    if let tag { SettingsTag(tag) }
                }
                VStack(alignment: .leading, spacing: gap) {
                    ForEach(lines, id: \.self) { line in
                        Text(verbatim: line.text).pageText(12, 17).fontDesign(line.mono ? .monospaced : .default).foregroundStyle(Theme.settingsNote).textSelection(.enabled)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            control()
        }
        .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56).settingsLine()
    }
}

/// A line that opens to more.
struct SettingsFold<Content: View>: View {
    let title: String
    @Binding var open: Bool
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 6) {
                    GlyphIcon("chevron", size: 12).rotationEffect(.degrees(open ? 90 : 0))
                    Text(verbatim: title).pageText(14, 20)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 16).padding(.vertical, 12).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(open ? "1" : "0")
            if open { content().padding(.horizontal, 16).padding(.bottom, 16) }
        }
        .background(Theme.settingsDialog, in: RoundedRectangle(cornerRadius: 16, style: .circular))
    }
}

/// Things that follow one another and go on in the next line.
struct SettingsFlow: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arranged(subviews, proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? rows.map { $0.last.map { $0.rect.maxX } ?? 0 }.max() ?? 0, height: rows.last?.map(\.rect.maxY).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for item in arranged(subviews, bounds.width).flatMap(\.self) { subviews[item.index].place(at: CGPoint(x: bounds.minX + item.rect.minX, y: bounds.minY + item.rect.minY), proposal: ProposedViewSize(item.rect.size)) }
    }
    private func arranged(_ subviews: Subviews, _ width: CGFloat) -> [[(index: Int, rect: CGRect)]] {
        var rows: [[(index: Int, rect: CGRect)]] = [[]], x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { y += tall + spacing; x = 0; tall = 0; rows.append([]) }
            rows[rows.count - 1].append((index, CGRect(origin: CGPoint(x: x, y: y), size: size)))
            x += size.width + spacing
            tall = max(tall, size.height)
        }
        return rows
    }
}

private struct SettingsReveal: ViewModifier {
    let wanted: Bool
    @State private var lit = false
    @Environment(\.settingsScroll) private var scroll
    private let id = "settings-asked"
    func body(content: Content) -> some View {
        if wanted { content.id(id).background(lit ? Theme.settingsHover : .clear).onAppear { lit = true; scroll?.scrollTo(id, anchor: .center) }.task { try? await Task.sleep(for: .seconds(1.2)); lit = false } }
        else { content }
    }
}
private struct SettingsScroll: EnvironmentKey { static let defaultValue: ScrollViewProxy? = nil }
extension EnvironmentValues { var settingsScroll: ScrollViewProxy? { get { self[SettingsScroll.self] } set { self[SettingsScroll.self] = newValue } } }
extension View {
    /// What an address asked for is brought into sight.
    func settingsReveal(_ wanted: Bool) -> some View { modifier(SettingsReveal(wanted: wanted)) }
}

struct SettingsProblem: View {
    let text: String
    var id = "settings-problem"
    init(_ text: String, id: String = "settings-problem") { self.text = text; self.id = id }
    @Environment(\.settingsLevel) private var level
    var body: some View {
        Text(verbatim: text).pageText(14, level > 0 ? 19 : 21).foregroundStyle(Theme.settingsDanger).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("workspace.\(id)")
    }
}

private struct SettingsRowLine: ViewModifier {
    var left: CGFloat = 18
    var right: CGFloat = 18
    @Environment(\.settingsRuleColor) private var color
    func body(content: Content) -> some View {
        content.overlay(alignment: .top) { color.frame(height: 1).padding(.leading, left).padding(.trailing, right).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

extension View {
    /// The line above a row of a card.
    func settingsLine(left: CGFloat = 18, right: CGFloat = 18) -> some View { modifier(SettingsRowLine(left: left, right: right)) }
}

struct SettingsWords: View {
    let title: String
    var detail: String?
    var mono = false
    var muted = false
    var weight = Font.Weight.regular
    var gap: CGFloat = 2
    @Environment(\.settingsLevel) private var level
    var body: some View {
        VStack(alignment: .leading, spacing: gap) {
            Text(verbatim: title).pageText(level > 0 ? 15 : 14, 20, weight).foregroundStyle(muted ? Theme.settingsNote : level > 0 ? Theme.text : Theme.settingsText)
            if let detail, !detail.isEmpty {
                Text(verbatim: detail).pageText(level > 0 && !mono ? 13 : 12, level > 0 ? 18 : 17).fontDesign(mono ? .monospaced : .default).foregroundStyle(level > 0 ? Theme.workspaceSecondary : Theme.settingsNote)
            }
        }
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A row that says something, with what changes it at its end.
struct SettingsRow<Control: View>: View {
    let title: String
    var detail: String?
    var mono = false
    var muted = false
    var nested = false
    var weight = Font.Weight.regular
    @ViewBuilder var control: () -> Control

    @Environment(\.settingsLevel) private var level
    @Environment(\.settingsWide) private var wide

    var body: some View {
        let edge: CGFloat = level > 0 ? 20 : 18
        HStack(spacing: 12) {
            SettingsWords(title: title, detail: detail, mono: mono, muted: muted || nested, weight: weight)
            control()
        }
        .padding(.vertical, level > 0 ? 14 : 16).padding(.leading, nested && !wide ? 36 : edge).padding(.trailing, edge).frame(minHeight: nested && !wide ? 44 : level > 0 ? 52 : 56).settingsLine(left: edge, right: edge)
    }
}

extension SettingsRow where Control == EmptyView {
    init(title: String, detail: String? = nil, mono: Bool = false, muted: Bool = false, weight: Font.Weight = .regular) {
        self.init(title: title, detail: detail, mono: mono, muted: muted, weight: weight) { EmptyView() }
    }
}

struct SettingsMark: View {
    let text: String
    var size: CGFloat = 15
    init(_ text: String, size: CGFloat = 15) { self.text = text; self.size = size }
    var body: some View {
        Text(verbatim: text).pageText(size, size == 15 ? 22.5 : 20).foregroundStyle(Theme.settingsNote).lineLimit(1).truncationMode(.tail)
    }
}

/// A row that opens something.
struct SettingsDrill: View {
    let title: String
    let id: String
    var value: String?
    var detail: String?
    var glyph = "chevron"
    var height: CGFloat = 56
    var danger = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).pageText(14, 20).foregroundStyle(danger ? Theme.settingsDanger : Theme.settingsText)
                    if let detail, !detail.isEmpty { Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                // The page gives a value less than half of the row.
                if let value, !value.isEmpty { SettingsMark(value).frame(maxWidth: 221.4, alignment: .trailing).fixedSize(horizontal: value.count < 24, vertical: false) }
                if !danger { GlyphIcon(glyph, size: 16).foregroundStyle(Theme.settingsNote) }
            }
            .padding(.horizontal, 18).padding(.vertical, height == 56 ? 16 : 14).frame(minHeight: height).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).settingsLine().accessibilityIdentifier("workspace.\(id)")
    }
}

/// A row is lit while the pointer is on it.
struct SettingsRowPress: ButtonStyle {
    @Environment(\.settingsOff) private var off
    @State private var hovered = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(hovered && !off ? Theme.settingsHover : .clear)
            .opacity(off ? 0.5 : configuration.isPressed ? 0.62 : 1).onHover { hovered = $0 }
    }
}

struct SettingsLink: View {
    let title: String
    let id: String
    let address: URL
    var body: some View {
        Link(destination: address) {
            HStack(spacing: 12) {
                Text(verbatim: title).pageText(14, 24).frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("external", size: 16).foregroundStyle(Theme.settingsNote)
            }
            .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).foregroundStyle(Theme.settingsText).settingsLine().accessibilityIdentifier("workspace.\(id)")
    }
}

// MARK: - Controls

struct SettingsButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost, danger, dangerText }
    var kind = Kind.secondary
    var small = false
    var height: CGFloat = 36
    var back = Theme.settingsField
    var accent = WorkspaceAppearance.Accent.auto
    var weight = Font.Weight.medium
    var inset: CGFloat?
    var pale = 0.4
    /// A red of the page's own, with a line around it.
    var red: (ground: Color, edge: Color)?
    @Environment(\.settingsOff) private var off
    @State private var hovered = false

    func makeBody(configuration: Configuration) -> some View {
        let fill: Color = switch kind {
        case .primary: accent.fill
        case .secondary: back
        case .danger: red?.ground ?? Color(light: 0xB8422E, dark: 0xB8422E)
        case .ghost, .dangerText: .clear
        }
        configuration.label.pageText(14, 20, weight).lineLimit(1)
            .padding(.horizontal, inset ?? (small ? 12 : 16))
            #if os(iOS)
            .frame(minWidth: 44, minHeight: 44)
            #else
            .frame(minWidth: 44, minHeight: height)
            #endif
            .foregroundStyle(kind == .primary ? accent.ink : kind == .danger ? .white : kind == .dangerText ? Theme.settingsDanger : Theme.settingsText)
            .background { Capsule(style: .circular).fill(fill).overlay { if hovered && !off && kind != .danger { Capsule(style: .circular).fill(Theme.settingsHover) } }.overlay { if let red { Capsule(style: .circular).strokeBorder(red.edge) } } }
            .modifier(SettingsFade(faded: off, to: pale)).opacity(configuration.isPressed ? 0.7 : 1).contentShape(Capsule(style: .circular)).onHover { hovered = $0 }
    }
}

/// Pale as one thing, the words with their ground.
private struct SettingsFade: ViewModifier {
    let faded: Bool
    let to: Double
    func body(content: Content) -> some View { if faded { content.compositingGroup().opacity(to) } else { content } }
}

struct SettingsSwitch: ToggleStyle {
    var accent = WorkspaceAppearance.Accent.auto
    var size = CGSize(width: 40, height: 24)
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.settingsOff) private var off
    @Environment(\.settingsLevel) private var level
    @Environment(\.colorScheme) private var scheme

    func makeBody(configuration: Configuration) -> some View {
        let knob = size.height == 24 ? 20.0 : 16.0, inset = (size.height - knob) / 2
        let empty = level > 0 && scheme == .light ? Color(light: 0x626365, dark: 0x626365) : Color(light: 0x787880, dark: 0x787880).opacity(scheme == .dark ? 0.32 : 0.16)
        Button { configuration.isOn.toggle() } label: {
            Capsule(style: .circular).fill(configuration.isOn ? accent.fill : empty)
                .frame(width: size.width, height: size.height)
                .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                    Circle().fill(.white).shadow(color: .black.opacity(0.25), radius: 1.5, y: 1).frame(width: knob, height: knob).padding(inset)
                }
                .animation(reduced ? nil : .easeOut(duration: 0.2), value: configuration.isOn)
        }
        .buttonStyle(WorkspacePress()).reach(10).opacity(off ? 0.5 : 1)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch) }
    }
}

/// A row with a switch at its end.
struct SettingsToggle: View {
    let title: String
    var detail: String?
    let on: Bool
    let id: String
    var accent = WorkspaceAppearance.Accent.auto
    var off = false
    let change: (Bool) -> Void

    var body: some View {
        SettingsRow(title: title, detail: detail) {
            Toggle(title, isOn: Binding(get: { on }, set: { if $0 != on { change($0) } })).labelsHidden()
                .toggleStyle(SettingsSwitch(accent: accent)).settingsDisabled(off).accessibilityIdentifier("workspace.\(id)")
        }
    }
}

/// The page's list of choices: what is chosen, and the system's menu in its place.
struct SettingsChoice: View {
    struct Option: Identifiable, Equatable { let id, title: String }
    let label: String
    let options: [Option]
    let value: String
    let id: String
    var limit: CGFloat = 260
    let change: (String) -> Void
    @State private var hovered = false
    @Environment(\.settingsOff) private var off

    var body: some View {
        Menu {
            Picker(label, selection: Binding(get: { value }, set: { if $0 != value { change($0) } })) {
                ForEach(options) { Text(verbatim: $0.title).tag($0.id).accessibilityIdentifier("workspace.\(id).\($0.id)") }
            }
            .pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: options.first { $0.id == value }?.title ?? "").pageText(15, 22.5).lineLimit(1).truncationMode(.tail)
                GlyphIcon("expand", size: 16)
            }
            .padding(.leading, 12).padding(.trailing, 8).frame(height: 34).foregroundStyle(Theme.settingsNote)
            .background(hovered && !off ? Theme.settingsHover : .clear, in: Capsule(style: .circular)).contentShape(Capsule(style: .circular))
        }
        .menuStyle(.button).buttonStyle(WorkspacePress()).menuIndicator(.hidden).menuOrder(.fixed).fixedSize().frame(maxWidth: limit, alignment: .trailing).onHover { hovered = $0 }.opacity(off ? 0.5 : 1)
        .accessibilityLabel(label).accessibilityValue(options.first { $0.id == value }?.title ?? "").accessibilityIdentifier("workspace.\(id)")
    }
}

/// One line to write in, as the page's forms have it.
struct SettingsInput: View {
    enum Look { case form, key, search, time, row }
    let label: String
    @Binding var text: String
    var secret = false
    var hint = ""
    var look = Look.form
    var limit = 0
    /// Room left at its end for a button.
    var tail: CGFloat = 0
    var back: Color?
    let id: String
    var focused: FocusState<String?>.Binding
    var submit: () -> Void = {}
    @Environment(\.settingsOff) private var off

    var body: some View {
        let mine = focused.wrappedValue == id, radius: CGFloat = look == .key ? 10 : 12
        Group {
            if secret { SecureField(label, text: $text, prompt: prompt) } else { TextField(label, text: $text, prompt: prompt) }
        }
        .textFieldStyle(.plain).font(.system(size: look == .time ? 16 : look == .key || look == .row ? 14 : 15)).autocorrectionDisabled().focused(focused, equals: id).onSubmit(submit)
        #if os(iOS)
        .textInputAutocapitalization(.never)
        #endif
        .privacySensitive(secret)
        .onChange(of: text) { _, new in if limit > 0, new.utf16.count > limit { text = String(new.prefix(limit)) } }
        .padding(.leading, look == .key ? 12 : look == .row ? 13 : look == .time ? 18.5 : 15).padding(.trailing, tail + (look == .key || look == .row ? 12 : 14))
        .frame(height: look == .key ? 41.5 : look == .time ? 48 : look == .row ? 36 : 44)
        .background(back ?? (look == .key ? Color(light: 0xF4F4F4, dark: 0x272829) : look == .row ? Color(light: 0xFFFFFF, dark: 0x181819) : Theme.settingsField), in: RoundedRectangle(cornerRadius: radius, style: .circular))
        .overlay {
            RoundedRectangle(cornerRadius: radius, style: .circular)
                .strokeBorder(look == .key ? Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3) : mine ? Theme.link : .clear, lineWidth: 1).allowsHitTesting(false)
            if mine, look != .row {
                let gap: CGFloat = look == .key ? 3 : 1.5
                RoundedRectangle(cornerRadius: radius + gap, style: .circular).inset(by: -gap).stroke(look == .key ? Theme.link : Theme.settingsRing, lineWidth: look == .key ? 2 : 3).allowsHitTesting(false)
            }
        }
        .opacity(off ? 0.5 : 1).contentShape(Rectangle()).onTapGesture { focused.wrappedValue = id }
        .accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
    }

    private var prompt: Text {
        Text(verbatim: hint).foregroundStyle(Color(light: 0x6B6B70, dark: 0xA0A0A5))
    }
}

/// The page's field for a time, "HH:mm" or nothing. On a Mac its parts are written and stepped one after the other, as there.
struct SettingsTimeField: View {
    let label: String
    @Binding var text: String
    let id: String
    var focused: FocusState<String?>.Binding
    var submit: () -> Void = {}
    #if os(macOS)
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsOff) private var off
    @State private var hour: Int?
    @State private var minute: Int?
    @State private var late: Bool?
    @State private var part = Part.hour
    /// The digits written in this part since it was chosen.
    @State private var digits = ""
    private enum Part: Int { case hour, minute, half }
    private var halves: Bool { ui.formatLocale.hourCycle == .oneToTwelve || ui.formatLocale.hourCycle == .zeroToEleven }

    var body: some View {
        let mine = focused.wrappedValue == id
        HStack(spacing: 0) {
            piece(.hour, hour.map { String(format: "%02d", $0) } ?? "12", empty: hour == nil, width: 21, mine: mine)
            Text(verbatim: ":").pageText(15, 22).frame(width: 4)
            piece(.minute, minute.map { String(format: "%02d", $0) } ?? "30", empty: minute == nil, width: 21, mine: mine)
            if halves { piece(.half, sign(late ?? true), empty: late == nil, width: 22.4, mine: mine).padding(.leading, 3) }
            Spacer(minLength: 0)
        }
        .padding(.leading, 1).frame(height: 26).clipped().offset(y: -0.5).padding(.leading, 15).padding(.trailing, 14).frame(height: 48)
        .background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular))
        .overlay {
            if mine {
                RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Theme.link).allowsHitTesting(false)
                RoundedRectangle(cornerRadius: 13.5, style: .circular).inset(by: -1.5).stroke(Theme.settingsRing, lineWidth: 3).allowsHitTesting(false)
            }
        }
        .opacity(off ? 0.5 : 1).contentShape(Rectangle()).onTapGesture { choose(.hour) }
        .focusable(!off).focusEffectDisabled().focused(focused, equals: id)
        .onKeyPress(phases: [.down, .repeat]) { off ? .ignored : press($0) }
        .onChange(of: text, initial: true) { if text != written { take(text) } }
        .onChange(of: mine) { if !mine { digits = ""; part = .hour } }
        .accessibilityElement(children: .contain).accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
    }

    private func piece(_ which: Part, _ shown: String, empty: Bool, width: CGFloat, mine: Bool) -> some View {
        let here = mine && part == which, accent = Color(nsColor: .controlAccentColor)
        return Text(verbatim: shown).pageText(15, 22).fixedSize().foregroundStyle(empty ? Color(light: 0xB3B3B3, dark: 0xA0A0A0) : here ? .white : Theme.text)
            .frame(width: width, height: 24)
            .background {
                if here {
                    RoundedRectangle(cornerRadius: 3, style: .circular).fill(accent)
                        .background { RoundedRectangle(cornerRadius: 4, style: .circular).inset(by: -1.5).stroke(accent.opacity(0.5), lineWidth: 3) }
                }
            }
            .contentShape(Rectangle()).onTapGesture { choose(which) }
            .accessibilityElement().accessibilityLabel(label).accessibilityValue(empty ? "" : shown)
            .accessibilityAdjustableAction { choose(which); step($0 == .increment ? 1 : -1) }.accessibilityAction { choose(which) }.accessibilityIdentifier("workspace.\(id)-\(which)")
    }

    private func sign(_ late: Bool) -> String {
        let format = DateFormatter()
        format.locale = ui.formatLocale
        return late ? format.pmSymbol : format.amSymbol
    }

    private func choose(_ which: Part) {
        guard !off else { return }
        focused.wrappedValue = id
        (part, digits) = (which, "")
    }

    /// What the parts say together: nothing, a time, or something that is no time yet.
    private var written: String {
        if hour == nil, minute == nil, !halves || late == nil { return "" }
        guard let hour, let minute, !halves || late != nil else { return "--:--" }
        return String(format: "%02d:%02d", halves ? hour % 12 + (late == true ? 12 : 0) : hour, minute)
    }

    private func take(_ text: String) {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { (hour, minute, late, digits) = (nil, nil, nil, ""); return }
        hour = halves ? (parts[0] + 11) % 12 + 1 : parts[0]
        (minute, late) = (parts[1], parts[0] > 11)
    }

    private func move(_ by: Int) -> Bool {
        guard let next = Part(rawValue: part.rawValue + by), next != .half || halves else { return false }
        (part, digits) = (next, "")
        return true
    }

    private func step(_ by: Int) {
        func turned(_ value: Int?, _ from: Int, _ to: Int) -> Int { value.map { $0 + by > to ? from : $0 + by < from ? to : $0 + by } ?? (by > 0 ? from : to) }
        switch part {
        case .hour: hour = halves ? turned(hour, 1, 12) : turned(hour, 0, 23)
        case .minute: minute = turned(minute, 0, 59)
        case .half: late = late.map(!) ?? (by < 0)
        }
        digits = ""
        text = written
    }

    private func press(_ press: KeyPress) -> KeyPress.Result {
        guard press.modifiers.isDisjoint(with: [.command, .control, .option]) else { return .ignored }
        switch press.key {
        case .upArrow: step(1)
        case .downArrow: step(-1)
        case .leftArrow: _ = move(-1)
        case .rightArrow: _ = move(1)
        case .tab: return move(press.modifiers.contains(.shift) ? -1 : 1) ? .handled : .ignored
        case .return: submit()
        case .delete, .deleteForward:
            switch part { case .hour: hour = nil; case .minute: minute = nil; case .half: late = nil }
            digits = ""
            text = written
        default:
            guard let sign = press.characters.lowercased().first else { return .ignored }
            if part == .half {
                guard sign == "a" || sign == "p" else { return .ignored }
                late = sign == "p"
            } else {
                guard sign.isASCII, sign.isNumber else { return .ignored }
                digits.append(sign)
                let from = part == .hour && halves ? 1 : 0, to = part == .minute ? 59 : halves ? 12 : 23, value = Int(digits) ?? 0
                if part == .hour { hour = value < from ? nil : min(value, to) } else { minute = min(value, to) }
                if digits.count > 1 || value * 10 > to { _ = move(1); digits = "" }
            }
            text = written
        }
        return .handled
    }
    #else
    var body: some View { SettingsInput(label: label, text: $text, hint: "12:30", look: .time, limit: 5, id: id, focused: focused, submit: submit) }
    #endif
}

extension Theme {
    static let settingsText = Color(light: 0x202020, dark: 0xFFFFFF)
}

extension GlyphIcon {
    init(_ name: String, size: CGFloat, line: CGFloat) { self.init(name, size: size); weight = line }
}
