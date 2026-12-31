import SwiftUI

/// Decision 0313: the page's smaller controls (apps/linux/web/styles.css), as its Library, its Space editor and its file viewer have them.
extension Theme {
    static let hover = Color(light: 0x000000, dark: 0xFFFFFF, lightOpacity: 0.05, darkOpacity: 0.07)
    static let pageFailure = Color(light: 0xAD3226, dark: 0xFF978A)
    static let placeholder = Color(light: 0xA9A9A9, dark: 0xA9A9A9)
}

extension Color {
    init(light: UInt32, dark: UInt32, lightOpacity: Double, darkOpacity: Double) {
        #if os(iOS)
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(Color(light: dark, dark: dark).opacity(darkOpacity)) : UIColor(Color(light: light, dark: light).opacity(lightOpacity)) })
        #else
        self.init(nsColor: NSColor(name: nil) { appearance in
            let night = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua, hex = night ? dark : light
            return NSColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: night ? darkOpacity : lightOpacity)
        })
        #endif
    }
}

/// A button of the page: lighter under the pointer, darker while it's pressed, faint while it's off.
struct PageControlStyle: ButtonStyle {
    enum Kind { case primary, secondary, danger }
    var kind = Kind.secondary
    var inset: CGFloat = 16
    var height: CGFloat = 36
    var wide = false
    var accent = WorkspaceAppearance.Accent.auto

    func makeBody(configuration: Configuration) -> some View { Face(style: self, configuration: configuration) }

    private struct Face: View {
        let style: PageControlStyle
        let configuration: Configuration
        @State private var hovered = false
        @Environment(\.isEnabled) private var enabled

        private var tint: Color {
            guard enabled else { return .clear }
            if configuration.isPressed { return .black.opacity(style.kind == .secondary ? 0.06 : 0.15) }
            return hovered ? .white.opacity(style.kind == .secondary ? 0.025 : 0.09) : .clear
        }

        var body: some View {
            configuration.label.pageText(14, 20, .medium).multilineTextAlignment(.center)
                .padding(.horizontal, style.inset).frame(maxWidth: style.wide ? .infinity : nil)
                #if os(iOS)
                .frame(minWidth: 44, minHeight: max(44, style.height))
                #else
                .frame(minHeight: style.height)
                #endif
                .foregroundStyle(style.kind == .primary ? style.accent.ink : style.kind == .danger ? .white : Theme.text)
                .background(tint, in: Capsule(style: .circular))
                .background(style.kind == .primary ? style.accent.fill : style.kind == .danger ? Color(light: 0xB8422E, dark: 0xB8422E) : Theme.raised, in: Capsule(style: .circular))
                .compositingGroup().opacity(enabled ? 1 : 0.4).contentShape(Capsule(style: .circular)).onHover { hovered = $0 }
        }
    }
}

/// An icon among the words of a button: their line moves them down, not it.
private struct PageLevel: ViewModifier {
    let size, line: CGFloat
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    func body(content: Content) -> some View {
        if #available(macOS 26, iOS 26, *) { content.offset(y: (size * 1.193 - line) / 2 * scale) } else { content }
    }
}

extension View {
    func pageLevel(_ size: CGFloat = 14, _ line: CGFloat = 20) -> some View { modifier(PageLevel(size: size, line: line)) }
}

extension Text {
    /// A page's title. The system sets large Chinese closer than a browser does.
    static func pageTitle(_ words: String, size: CGFloat, spacing: CGFloat = -0.35) -> Text {
        Text(verbatim: words).tracking(words.unicodeScalars.contains { $0.properties.isIdeographic } ? spacing + (size > 30 ? 0.75 : 0.9) : spacing)
    }

    /// A sentence of the page, on lines as a browser fills them: a last line may have one word, and Chinese may end a line after any character,
    /// with nothing between its quotes or brackets and its words.
    static func page(_ words: String) -> Text {
        let space = "\u{200B}"
        guard words.unicodeScalars.contains(where: { $0.properties.isIdeographic }) else {
            return Text(verbatim: words + space).accessibilityLabel(Text(verbatim: words))
        }
        var out = "", last = false
        for one in words {
            let next = one.unicodeScalars.first?.properties.isIdeographic == true
            if last && next { out.append(space) }
            out.append(one)
            last = next
        }
        return Text(verbatim: out + space).kerning(0.0001).accessibilityLabel(Text(verbatim: words))
    }
}

/// A round button of the page around one of its icons.
struct PageCircle: ViewModifier {
    var size: CGFloat = 36
    var back = Color.clear
    var outlined = false
    @State private var hovered = false
    @Environment(\.isEnabled) private var enabled

    func body(content: Content) -> some View {
        content.foregroundStyle(Theme.text).frame(width: size, height: size)
            .background(hovered && enabled ? Theme.hover : back, in: Circle())
            .overlay { if outlined { Circle().strokeBorder(Theme.outline).allowsHitTesting(false) } }
            .contentShape(Circle()).onHover { hovered = $0 }
    }
}

struct PageCheck: View {
    let on: Bool
    var accent = WorkspaceAppearance.Accent.auto

    var body: some View {
        let box = RoundedRectangle(cornerRadius: 5.5)
        ZStack {
            if on {
                box.fill(accent == .auto ? Color(light: 0x1F4C9C, dark: 0x5DBCFF) : accent.fill)
                Path { path in
                    path.move(to: CGPoint(x: 4.7, y: 9.7))
                    path.addLine(to: CGPoint(x: 7.9, y: 13.4))
                    path.addLine(to: CGPoint(x: 13.2, y: 5.4))
                }
                .stroke(accent == .auto ? .white : accent.ink, style: StrokeStyle(lineWidth: 1.9, lineCap: .round, lineJoin: .round))
            } else {
                box.fill(Color(light: 0xFFFFFF, dark: 0x1E1E1E))
                box.strokeBorder(Color(light: 0x808080, dark: 0x9A9A9A), lineWidth: 1.5)
            }
        }
        .frame(width: 18, height: 18)
    }
}

/// The ring that says something is being read.
struct PageSpinner: View {
    var size: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduced)) { moment in
            let turn = moment.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.8) / 0.8
            ZStack {
                Circle().inset(by: 1).stroke(Color(red: 142 / 255, green: 142 / 255, blue: 147 / 255).opacity(0.3), lineWidth: 2)
                Circle().inset(by: 1).trim(from: 0, to: 0.25).stroke(Theme.workspaceSecondary, lineWidth: 2).rotationEffect(.degrees(-135 + turn * 360))
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// The small field of squares that says something is being changed: one row of a rule, a step every 0.15 seconds.
struct PageChanging: View {
    var size: CGFloat = 16
    var accent = WorkspaceAppearance.Accent.auto
    @Environment(\.accessibilityReduceMotion) private var reduced

    private static let first = 0b0110_0110_1111_1001
    private static let steps: [Int] = {
        func alive(_ row: Int, _ cell: Int) -> Int { row >> ((cell + 16) % 16) & 1 }
        func next(_ row: Int) -> Int {
            (0..<16).reduce(0) { $0 | (75 >> (alive(row, $1 - 1) << 2 | alive(row, $1) << 1 | alive(row, $1 + 1)) & 1) << $1 }
        }
        var rows = [first], row = next(first)
        while row != first, rows.count < 256 { rows.append(row); row = next(row) }
        return rows
    }()

    var body: some View {
        TimelineView(.periodic(from: .distantPast, by: 0.15)) { moment in
            let row = Self.steps[reduced ? 0 : Int(moment.date.timeIntervalSinceReferenceDate / 0.15) % Self.steps.count], side = size / 4
            Canvas { context, _ in
                for cell in 0..<16 {
                    let shown = row >> cell & 1 == 1 ? 1 : row == Self.first ? 0 : 0.08, edge = side * 0.83 * (0.72 + shown * 0.28)
                    let middle = CGPoint(x: (CGFloat(cell % 4) + 0.5) * side, y: (CGFloat(cell / 4) + 0.5) * side)
                    context.fill(Path(roundedRect: CGRect(x: middle.x - edge / 2, y: middle.y - edge / 2, width: edge, height: edge), cornerRadius: edge * 0.29),
                                 with: .color(accent.fill.opacity(shown)))
                }
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

extension Image {
    /// One of the page's icons as a picture, which a menu needs.
    static func glyph(_ name: String, size: CGFloat = 16) -> Image {
        let line = size / 24 * (name == "more" ? 3 : 1.9)
        #if os(iOS)
        let drawn = UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { context in
            context.cgContext.addPath(Glyph(name: name).path(in: CGRect(x: 0, y: 0, width: size, height: size)).cgPath)
            context.cgContext.setLineWidth(line)
            context.cgContext.setLineCap(.round)
            context.cgContext.setLineJoin(.round)
            context.cgContext.strokePath()
        }
        return Image(uiImage: drawn.withRenderingMode(.alwaysTemplate))
        #else
        let drawn = NSImage(size: NSSize(width: size, height: size), flipped: true) { box in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            context.addPath(Glyph(name: name).path(in: box).cgPath)
            context.setLineWidth(line)
            context.setLineCap(.round)
            context.setLineJoin(.round)
            context.strokePath()
            return true
        }
        drawn.isTemplate = true
        return Image(nsImage: drawn)
        #endif
    }
}

extension EnvironmentValues {
    /// What floats over the top of a page that scrolls on below it.
    @Entry var pageRoom: CGFloat = 0
}

/// A menu behind one of the page's icons.
struct PageMenu<Content: View, Face: View>: View {
    var off = false
    @ViewBuilder let content: () -> Content
    @ViewBuilder let face: () -> Face

    var body: some View {
        Menu(content: content, label: face).workspaceValueMenu()
            // The icon is hidden from assistive programs, which would hide its menu too.
            .accessibilityHidden(false)
            .fixedSize().disabled(off)
            // The system fades what's off; the page doesn't.
            .overlay { if off { face().allowsHitTesting(false).accessibilityHidden(true) } }
    }
}

/// A part of the page that looks the same pressed, or while it can't be.
struct PagePlainStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}

/// An entry of a page's menu: its icon, its words.
struct PageMenuItem: View {
    let title, icon, id: String
    var checked = false
    var role: ButtonRole?
    let action: () -> Void

    var body: some View {
        Group {
            if checked { Toggle(isOn: Binding(get: { true }, set: { _ in action() })) { face } }
            else { Button(role: role, action: action) { face } }
        }
        .accessibilityIdentifier(id)
    }

    private var face: some View { Label { Text(verbatim: title) } icon: { Image.glyph(icon) }.labelStyle(.titleAndIcon) }
}

/// The line under the pointer's field or button: two points, two points away.
struct PageFocus<S: InsettableShape>: ViewModifier {
    let shape: S
    let shown: Bool
    func body(content: Content) -> some View {
        content.overlay { if shown { shape.inset(by: -3).stroke(Theme.link, lineWidth: 2).allowsHitTesting(false) } }
    }
}

/// A field of a page's form.
struct SpaceField: ViewModifier {
    let focused: Bool
    func body(content: Content) -> some View {
        content.padding(.horizontal, 15).padding(.vertical, 11).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12)).modifier(PageFieldLine(focused: focused))
    }
}
