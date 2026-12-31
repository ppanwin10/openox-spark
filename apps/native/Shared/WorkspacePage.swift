import SwiftUI

/// Decision 0313: the colours and measures of the page (apps/linux/web/styles.css), so that the native window looks as the workspace always has.
extension Theme {
    static let raised = Color(light: 0xEAEAEA, dark: 0x333435)
    static let raisedButton = Color(light: 0xD5D5D5, dark: 0x4B4C4D)
    static let pageTitle = Color(light: 0x202020, dark: 0xFFFFFF)
    static let link = Color(light: 0x2962CD, dark: 0x4591F7)
    static let cardRule = Color(light: 0xE4E4E4, dark: 0x343435)
    static let listCard = Color(light: 0xEAEAEA, dark: 0x414344)
    static let pageDanger = Color(light: 0xAD3226, dark: 0xFF978A)
    static let dialogDanger = Color(light: 0xB8422E, dark: 0xB8422E)
    #if os(iOS)
    static let control: CGFloat = 44
    #else
    static let control: CGFloat = 36
    #endif
}

private struct PageText: ViewModifier {
    let size, line: CGFloat
    let weight: Font.Weight
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    func body(content: Content) -> some View {
        let text = content.font(.system(size: size * scale, weight: weight))
        // A browser shares what a line has more than its letters between above and below; here all of it goes below.
        if #available(macOS 26, iOS 26, *) { text.lineHeight(.exact(points: line * scale)).offset(y: size > 30 ? 0 : (line - size * 1.193) / 2 * scale) }
        else { text.lineSpacing(max(0, line - size * 1.2) * scale) }
    }
}

extension View {
    /// Words of the page: size and line in points, as its style sheet has them.
    func pageText(_ size: CGFloat, _ line: CGFloat, _ weight: Font.Weight = .regular) -> some View {
        modifier(PageText(size: size, line: line, weight: weight))
    }
}

/// A page: its large title at the top of its column, one round button beside it, and everything else below.
struct WorkspacePageColumn<Actions: View, Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    var width: CGFloat = 768
    var edge: CGFloat = 24
    /// The title stays while the rest scrolls below it.
    var pinned = false
    var foot: CGFloat = 40
    var back: (() -> Void)?
    @ViewBuilder var actions: () -> Actions
    @ViewBuilder var content: () -> Content

    var body: some View {
        if pinned {
            VStack(spacing: 0) {
                heading.padding(.bottom, 8).modifier(PageColumn(width: width, edge: edge))
                ScrollView { content().modifier(PageColumn(width: width, edge: edge)).padding(.bottom, foot) }.scrollDismissesKeyboard(.interactively)
            }
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) { heading; content() }
                    .modifier(PageColumn(width: width, edge: edge)).padding(.bottom, foot)
            }
            .scrollDismissesKeyboard(.interactively)
        }
    }

    /// The Mac sets Chinese closer together at this size than the page does.
    private var spacing: CGFloat {
        #if os(macOS)
        title.unicodeScalars.contains { (0x2E80...0x9FFF).contains($0.value) } ? 1.15 : -0.35
        #else
        -0.35
        #endif
    }

    private var heading: some View {
        HStack(alignment: .top, spacing: 20) {
            HStack(spacing: 2) {
                if let back {
                    PageTool(title: ui("Back"), glyph: "back", id: "page-back", action: back).keyboardShortcut(.cancelAction).padding(.leading, -8)
                }
                Text(verbatim: title)
                    #if os(iOS)
                    .pageText(28, 36, .semibold)
                    #else
                    .pageText(34, 42, .semibold)
                    #endif
                    .tracking(spacing).foregroundStyle(Theme.pageTitle).lineLimit(back == nil ? nil : 1).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.page-title")
            }
            Spacer(minLength: 0)
            actions()
                #if os(macOS)
                .padding(.top, 4)
                #endif
        }
        .padding(.top, 4)
    }
}

private struct PageColumn: ViewModifier {
    let width, edge: CGFloat
    func body(content: Content) -> some View {
        content.frame(maxWidth: width, alignment: .leading)
            #if os(iOS)
            .padding(.horizontal, 20)
            #else
            .padding(.horizontal, edge)
            #endif
            .frame(maxWidth: .infinity)
    }
}

/// The round button of a page's menu.
struct PageMenuLabel: View {
    var body: some View {
        GlyphIcon("more", size: 20).foregroundStyle(Theme.text)
            .frame(width: Theme.control, height: Theme.control).background(Theme.raised, in: Circle()).contentShape(Circle())
    }
}

struct PageTool: View {
    let title, glyph, id: String
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            GlyphIcon(glyph, size: 20).foregroundStyle(Theme.text)
                .frame(width: Theme.control, height: Theme.control)
                .background(hovered ? Theme.text.opacity(0.06) : .clear, in: Circle()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.help(title)
        .accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
    }
}

/// An icon beside the words of a page's button: `pageText` sets those lower, the icon stays in the middle.
struct PageButtonIcon: View {
    let name: String
    init(_ name: String) { self.name = name }

    var body: some View {
        if #available(macOS 26, iOS 26, *) { GlyphIcon(name, size: 16).offset(y: -(20 - 14 * 1.193) / 2) } else { GlyphIcon(name, size: 16) }
    }
}

struct PageButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, quiet, danger }
    var kind = Kind.secondary
    var height: CGFloat = 36
    var inset: CGFloat?
    /// As wide as there is room.
    var wide = false
    var back: Color?
    var accent = WorkspaceAppearance.Accent.auto
    var ink: Color?
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.pageText(14, 20, .medium).multilineTextAlignment(.center)
            .padding(.horizontal, inset ?? (kind == .quiet ? 8 : height < 36 ? 12 : 14))
            .frame(maxWidth: wide ? .infinity : nil)
            #if os(iOS)
            .frame(minWidth: 44, minHeight: max(44, height))
            #else
            .frame(minWidth: height, minHeight: height)
            #endif
            .foregroundStyle(ink ?? (kind == .primary ? accent.ink : kind == .danger ? .white : Theme.text))
            .background(kind == .primary ? accent.fill : kind == .quiet ? .clear : back ?? (kind == .danger ? Theme.pageDanger : Theme.raised), in: Capsule(style: .circular))
            .opacity(enabled ? configuration.isPressed ? 0.68 : 1 : 0.5).contentShape(Rectangle())
    }
}

extension WorkspaceAppearance.Accent {
    var pageInk: Color? { self == .auto ? Color(light: 0xFFFFFF, dark: 0x181818) : nil }
}

extension WorkspaceStrings {
    /// The time alone; the page writes no zero before the hour.
    func hour(_ date: Date, zone: TimeZone = .current) -> String { bare(date.formatted(Date.FormatStyle(locale: formatLocale, timeZone: zone).hour().minute())) }
    func hour(_ milliseconds: Double) -> String { hour(Date(timeIntervalSince1970: milliseconds / 1_000)) }

    /// A day of this year and its time, or the time alone today.
    func brief(_ milliseconds: Double) -> String {
        let date = Date(timeIntervalSince1970: milliseconds / 1_000)
        return Calendar.current.isDateInToday(date) ? hour(date) : bare(date.formatted(Date.FormatStyle(locale: formatLocale).month(.abbreviated).day().hour().minute()))
    }

    /// Without the zero that Chinese has before a single hour.
    func bare(_ text: String) -> String { code == "zh-Hans" ? text.replacing(#/(^| )0(?=\d:)/#) { $0.1 } : text }

    /// The same as `when`, with the time of day for what is still to come.
    func due(_ date: Date, now: Date = Date()) -> String {
        guard date > now else { return when(date, now: now) }
        let style = Date.FormatStyle(locale: formatLocale), calendar = Calendar.current
        if date.timeIntervalSince(now) < 6 * 86_400 { return date.formatted(style.weekday(.abbreviated).hour().minute()) }
        let day = style.month(.abbreviated).day().hour().minute()
        return bare(date.formatted(calendar.component(.year, from: date) == calendar.component(.year, from: now) ? day : day.year()))
    }

    /// When something was, as the page writes it: the time today, the weekday this week, else the date.
    func when(_ date: Date, now: Date = Date()) -> String {
        let since = now.timeIntervalSince(date), calendar = Calendar.current
        if since < 60 { return self("Just now") }
        let style = Date.FormatStyle(locale: formatLocale)
        if calendar.isDate(date, inSameDayAs: now) { return hour(date) }
        if since < 6 * 86_400 { return date.formatted(style.weekday(.abbreviated)) }
        return date.formatted(calendar.component(.year, from: date) == calendar.component(.year, from: now) ? style.month(.abbreviated).day() : style.year().month(.abbreviated).day())
    }
}
