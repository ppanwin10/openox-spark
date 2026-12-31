import SwiftUI
import CoreText

extension Theme {
    /// The quietest words of the page.
    static let faint = Color(light: 0x6B6B70, dark: 0xA3A3A3)
    static let fieldRing = Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.27)
}

extension Shape where Self == RoundedRectangle {
    /// A corner as a browser draws it.
    static func corner(_ radius: CGFloat) -> Self { RoundedRectangle(cornerRadius: radius, style: .circular) }
}

extension View {
    /// The outline of a card in a chat. `turn`: the person's own hands are asked for.
    func cardFrame(turn: Color? = nil) -> some View {
        padding(17).frame(maxWidth: .infinity, alignment: .leading)
            .overlay {
                if let turn { RoundedRectangle(cornerRadius: 19, style: .circular).inset(by: -1).strokeBorder(turn, lineWidth: 2).allowsHitTesting(false) }
                else { RoundedRectangle(cornerRadius: 18, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
            }
    }
}

extension Text {
    /// Words as a browser sets them: their last word may stand alone on its line, and no room is put between Chinese and Latin that isn't in them.
    init(page text: String, lines: [String]? = nil) {
        // The system moves a word down to a last line of fewer than twelve characters; these have no width. A few words are never two lines.
        let full = text.count > 24 ? String(repeating: "\u{200B}", count: 12) : ""
        var words = AttributedString((lines?.joined(separator: "\n") ?? text).replacingOccurrences(of: "\n", with: full + "\n").breakable + full)
        words.languageIdentifier = "en"
        self = Text(words).accessibilityLabel(Text(verbatim: text))
    }
}

private extension String {
    /// A browser may end a line before the arrow of "Settings › Permissions".
    var breakable: String { replacingOccurrences(of: " ›", with: " \u{200B}›") }
}

/// A few centred lines of about the same length, as `text-wrap: pretty` makes them.
struct PrettyText: View {
    let text: String
    let size, line: CGFloat
    @State private var width: CGFloat = 0

    var body: some View {
        Text(page: text, lines: width > 0 ? Self.lines(text.breakable, width: width, size: size) : nil).pageText(size, line).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity).onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    /// As few lines as it takes, each but the last as near as can be to a length somewhat below the width, and sooner longer than shorter.
    private static func lines(_ text: String, width: CGFloat, size: CGFloat) -> [String] {
        #if os(macOS)
        let font = NSFont.systemFont(ofSize: size)
        #else
        let font = UIFont.systemFont(ofSize: size)
        #endif
        let words = NSAttributedString(string: text, attributes: [.font: font, .init(kCTLanguageAttributeName as String): "en"]), plain = text as NSString, last = plain.length
        func measure(_ from: Int, _ to: Int) -> CGFloat {
            let part = CTLineCreateWithAttributedString(words.attributedSubstring(from: NSRange(location: from, length: to - from)))
            return CTLineGetTypographicBounds(part, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(part)
        }
        guard last > 0, !text.contains("\n"), measure(0, last) > width, let tokens = CFStringTokenizerCreate(nil, plain, CFRange(location: 0, length: last), kCFStringTokenizerUnitLineBreak, nil) else { return [text] }
        var ends: [Int] = []
        while !CFStringTokenizerAdvanceToNextToken(tokens).isEmpty { let range = CFStringTokenizerGetCurrentTokenRange(tokens); ends.append(range.location + range.length) }
        let ideal = width - 84
        var best: [Int: (lines: Int, cost: CGFloat, next: Int)] = [last: (0, 0, last)]
        for start in ([0] + ends.dropLast()).reversed() {
            for end in ends where end > start {
                let long = measure(start, end)
                if long > width { break }
                guard let rest = best[end] else { continue }
                let off = end == last ? max(0, long - ideal) : long - ideal, way = (lines: rest.lines + 1, cost: rest.cost + off * off * (off < 0 ? 5 : 1), next: end)
                if best[start].map({ (way.lines, way.cost) < ($0.lines, $0.cost) }) ?? true { best[start] = way }
            }
        }
        var lines: [String] = [], at = 0
        while at < last, let way = best[at] {
            lines.append(plain.substring(with: NSRange(location: at, length: way.next - at)).trimmingCharacters(in: .whitespaces))
            at = way.next
        }
        return at == last ? lines : [text]
    }
}

/// A row of a list, with the page's round mark before it.
struct CardPoint: View {
    let text: String
    let line, indent: CGFloat

    var body: some View {
        HStack(alignment: .top, spacing: 11) {
            Circle().fill(.foreground).frame(width: 5, height: 5).padding(.top, (line - 3) / 2).accessibilityHidden(true)
            Text(page: text).pageText(14, line).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, indent - 16)
    }
}

/// The page's buttons in a chat. A roomy one may take more than a line.
struct CardButtonStyle: ButtonStyle {
    var primary = false
    var small = false
    var roomy = false
    var least: CGFloat = 0
    var radius: CGFloat?
    /// As high as the others of its row.
    var fills = false
    /// The label brings its own type.
    var bare = false
    /// Return presses it: it has the page's ring for where the keyboard is.
    var ringed = false
    var danger = false
    var accent = WorkspaceAppearance.Accent.auto

    func makeBody(configuration: Configuration) -> some View { Face(style: self, configuration: configuration) }

    private struct Face: View {
        let style: CardButtonStyle
        let configuration: Configuration
        @Environment(\.isEnabled) private var enabled
        @State private var hovered = false

        var body: some View {
            let shape = style.radius.map { AnyShape(RoundedRectangle(cornerRadius: $0, style: .circular)) } ?? AnyShape(Capsule(style: .circular))
            #if os(iOS)
            let height: CGFloat = 44
            #else
            let height: CGFloat = style.roomy ? 44 : style.small ? 32 : 36
            #endif
            let back = style.danger ? Color(light: 0xB8422E, dark: 0xB8422E) : style.primary ? style.accent.fill : Theme.raised, filled = style.primary || style.danger
            Group { if style.bare { configuration.label } else { configuration.label.pageText(14, 20, .medium) } }.lineLimit(style.roomy ? nil : 1)
                .padding(.horizontal, style.small ? 12 : 16).padding(.vertical, style.roomy ? 10 : 0)
                .frame(minWidth: style.least, minHeight: height, maxHeight: style.fills ? .infinity : nil)
                .foregroundStyle(style.danger ? .white : style.primary ? style.accent.ink : Theme.text)
                .background { shape.fill(back).overlay { if hovered && enabled { shape.fill(filled ? Color.black.opacity(0.15) : Color.primary.opacity(0.06)) } } }
                #if os(macOS)
                .overlay { if style.ringed { Capsule(style: .circular).inset(by: -4).strokeBorder(Theme.link, lineWidth: 2).allowsHitTesting(false) } }
                #endif
                .opacity(!enabled ? 0.4 : configuration.isPressed ? 0.7 : 1).contentShape(shape)
                .onHover { hovered = $0 }
        }
    }
}

/// Side by side, and on another line where there is no room.
struct CardRow: Layout {
    var spacing: CGFloat = 8

    private func rows(_ width: CGFloat, _ views: Subviews) -> [[(view: LayoutSubview, size: CGSize)]] {
        var rows: [[(view: LayoutSubview, size: CGSize)]] = [], room: CGFloat = 0
        for view in views {
            var size = view.sizeThatFits(.unspecified)
            if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if rows.isEmpty || size.width > room + 0.01 { rows.append([]); room = width }
            rows[rows.count - 1].append((view, size))
            room -= size.width + spacing
        }
        return rows
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(proposal.width ?? .infinity, subviews)
        let height = rows.reduce(0) { $0 + ($1.map(\.size.height).max() ?? 0) } + spacing * CGFloat(max(0, rows.count - 1))
        let width = rows.map { $0.reduce(0) { $0 + $1.size.width } + spacing * CGFloat($0.count - 1) }.max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(bounds.width, subviews) {
            let height = row.map(\.size.height).max() ?? 0
            var x = bounds.minX
            for (view, size) in row {
                view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: size.width, height: height))
                x += size.width + spacing
            }
            y += height + spacing
        }
    }
}

/// A field of the page, with its ring while it has the cursor. A secret is never shown.
struct CardField: View {
    let label: String
    @Binding var text: String
    var prompt = ""
    var secret = false
    var rows: Int?
    let id: String
    /// It was left out, or can't be what it is: it gets the cursor, and says so.
    var missing: Binding<Bool>?
    var complaint: String?
    /// The cursor is in it from the start.
    var starts = false
    var submit: () -> Void = {}
    @FocusState private var focused: Bool
    @State private var taller: CGFloat = 0
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        field.font(.system(size: 15)).foregroundStyle(Theme.text).focused($focused).onSubmit(submit)
            .accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
            .background(Theme.raised, in: .corner(12))
            .overlay { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(focused ? Theme.link : .clear).allowsHitTesting(false) }
            .overlay { RoundedRectangle(cornerRadius: 15, style: .circular).inset(by: -3).strokeBorder(focused ? Theme.fieldRing : .clear, lineWidth: 3).allowsHitTesting(false) }
            .popover(isPresented: missing ?? .constant(false), arrowEdge: .bottom) {
                Text(page: complaint ?? ui("Fill out this field")).pageText(13, 18).padding(.horizontal, 12).padding(.vertical, 8).presentationCompactAdaptation(.popover)
            }
            .task {
                guard starts else { return }
                // It has to be in its window first.
                try? await Task.sleep(for: .milliseconds(30))
                focused = true
                #if os(macOS)
                // The system selects all of it; the page only puts the cursor there.
                try? await Task.sleep(for: .milliseconds(20))
                if let editor = NSApp.keyWindow?.firstResponder as? NSTextView, editor.string == text { editor.setSelectedRange(NSRange(location: text.utf16.count, length: 0)) }
                #endif
            }
            .onChange(of: missing?.wrappedValue) { _, missing in if missing == true { focused = true } }
            .onChange(of: text) { _, _ in if missing?.wrappedValue == true { missing?.wrappedValue = false } }
    }

    @ViewBuilder private var field: some View {
        if let rows {
            TextEditor(text: $text).lineSpacing(4).scrollContentBackground(.hidden)
                .padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 10).frame(height: CGFloat(rows) * 22 + 22 + taller)
                #if os(macOS)
                .overlay(alignment: .bottomTrailing) { CardGrip(taller: $taller) }
                #endif
        } else {
            let hint = Text(page: prompt).foregroundStyle(Theme.faint)
            Group {
                if secret { SecureField(label, text: $text, prompt: hint).privacySensitive() }
                else { TextField(label, text: $text, prompt: hint) }
            }
            .textFieldStyle(.plain).autocorrectionDisabled()
            #if os(iOS)
            .textInputAutocapitalization(.never)
            #endif
            .padding(.horizontal, 15).frame(minHeight: 44).contentShape(Rectangle()).onTapGesture { focused = true }
        }
    }
}

#if os(macOS)
/// The corner that makes a text box taller.
private struct CardGrip: View {
    @Binding var taller: CGFloat
    @State private var before: CGFloat?

    var body: some View {
        Path { path in
            path.move(to: CGPoint(x: 5.6, y: 14.1)); path.addLine(to: CGPoint(x: 13.6, y: 5.8))
            path.move(to: CGPoint(x: 10.6, y: 14.1)); path.addLine(to: CGPoint(x: 13.6, y: 10.9))
        }
        .stroke(Color.primary.opacity(0.58), lineWidth: 1.4).frame(width: 20, height: 20).contentShape(Rectangle())
        .onHover { $0 ? NSCursor.resizeUpDown.push() : NSCursor.pop() }
        .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global).onChanged { move in
            CardFolding.pressed()
            taller = max(0, (before ?? taller) + move.translation.height)
            if before == nil { before = taller - move.translation.height }
        }.onEnded { _ in before = nil })
        .accessibilityHidden(true)
    }
}
#endif

/// Something is being opened or shut by a press: the list stays where it is then.
@Observable final class CardFolding {
    private static let shared = CardFolding()
    private var now = false
    private var atEnd = false
    @ObservationIgnored private var over: Task<Void, Never>?

    static func holds(following: Bool) -> Bool { shared.now && !(shared.atEnd && following) }
    /// `atEnd`: a list that shows its end goes on showing it.
    static func pressed(atEnd: Bool = false) {
        shared.now = true
        shared.atEnd = atEnd
        shared.over?.cancel()
        shared.over = Task {
            try? await Task.sleep(for: .milliseconds(500))
            if !Task.isCancelled { shared.now = false }
        }
    }
}

extension View {
    /// Where a list opens, and what of it stays in place as it grows.
    @ViewBuilder func listAnchor(_ opens: UnitPoint, stays: Bool) -> some View {
        if #available(macOS 15, iOS 18, *) { defaultScrollAnchor(opens).defaultScrollAnchor(stays ? .top : opens, for: .sizeChanges) } else { defaultScrollAnchor(opens) }
    }
}

/// The ring that turns while something is awaited.
struct CardSpinner: View {
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { frame in
            let turn = frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 0.8) / 0.8
            Circle().inset(by: 1).stroke(Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3), lineWidth: 2)
                .overlay { Circle().inset(by: 1).trim(from: 0, to: 0.25).stroke(Theme.workspaceSecondary, lineWidth: 2).rotationEffect(.degrees(turn * 360 - 135)) }
        }
        .frame(width: 14, height: 14).accessibilityHidden(true)
    }
}

#if os(macOS)
/// A box to tick, with its words close behind it.
struct CardCheckbox: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 0) {
            Toggle("", isOn: configuration.$isOn).toggleStyle(.checkbox).labelsHidden().frame(width: 19, alignment: .leading)
            configuration.label.contentShape(Rectangle()).onTapGesture { configuration.isOn.toggle() }
        }
        .accessibilityElement(children: .ignore).accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }
}

/// One more or one less, at the end of a field with a number.
struct CardStepper: View {
    @Binding var text: String
    let least: Int

    var body: some View {
        VStack(spacing: 0) { half(1); Rectangle().fill(Color(light: 0xC8C8C8, dark: 0x5A5A5A)).frame(width: 10, height: 1); half(-1) }
            .background(Color(light: 0xDEDEDE, dark: 0x4A4A4A), in: .corner(4)).frame(width: 15, height: 19).accessibilityHidden(true)
    }

    private func half(_ step: Int) -> some View {
        Button { text = String(max(least, (Int(text) ?? least) + step)) } label: {
            Path { path in
                let tip: CGFloat = step > 0 ? 2 : 6.5, foot: CGFloat = step > 0 ? 6 : 2.5
                path.move(to: CGPoint(x: 3.7, y: foot)); path.addLine(to: CGPoint(x: 7.4, y: tip)); path.addLine(to: CGPoint(x: 11.1, y: foot))
            }
            .stroke(Theme.text, style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round)).frame(width: 15, height: 9).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
#endif

/// A choice among a few, as a field.
struct CardSelect<Option: Hashable>: View {
    let label: String
    let options: [Option]
    let title: (Option) -> String
    @Binding var selection: Option
    let id: String

    var body: some View {
        Menu {
            Picker(label, selection: $selection) { ForEach(options, id: \.self) { Text(verbatim: title($0)).tag($0) } }.pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 8) {
                Text(page: title(selection)).pageText(15, 22).foregroundStyle(Theme.text).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("chevron", size: 16).foregroundStyle(Color(light: 0x8F8F8F, dark: 0x8F8F8F)).rotationEffect(.degrees(90))
            }
            .padding(.leading, 15).padding(.trailing, 13).frame(height: 44).background(Theme.raised, in: .corner(12)).contentShape(.corner(12))
        }
        .workspaceValueMenu().accessibilityLabel(label).accessibilityValue(title(selection)).accessibilityIdentifier("workspace.\(id)")
    }
}

/// A time, or a day and a time, typed into a field.
struct CardDate: View {
    let label: String
    @Binding var date: Date
    var timeOnly = false
    let id: String

    var body: some View {
        #if os(macOS)
        Field(date: $date, timeOnly: timeOnly, label: label).fixedSize().frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 15).frame(height: 48).background(Theme.raised, in: .corner(12)).accessibilityIdentifier("workspace.\(id)")
        #else
        DatePicker(label, selection: $date, in: timeOnly ? Date.distantPast... : min(date, .now)..., displayedComponents: timeOnly ? .hourAndMinute : [.date, .hourAndMinute]).labelsHidden()
            .padding(.horizontal, 8).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).background(Theme.raised, in: .corner(12)).accessibilityIdentifier("workspace.\(id)")
        #endif
    }

    #if os(macOS)
    private struct Field: NSViewRepresentable {
        @Binding var date: Date
        let timeOnly: Bool
        let label: String
        @Environment(\.workspaceStrings) private var ui

        final class Target: NSObject {
            var date: Binding<Date>
            init(_ date: Binding<Date>) { self.date = date }
            @objc func changed(_ sender: NSDatePicker) { date.wrappedValue = sender.dateValue }
        }
        func makeCoordinator() -> Target { Target($date) }
        func makeNSView(context: Context) -> NSDatePicker {
            let picker = NSDatePicker()
            picker.datePickerStyle = .textField
            picker.datePickerElements = timeOnly ? .hourMinute : [.yearMonthDay, .hourMinute]
            picker.isBordered = false; picker.isBezeled = false; picker.drawsBackground = false
            picker.font = .systemFont(ofSize: 15); picker.focusRingType = .none
            picker.target = context.coordinator; picker.action = #selector(Target.changed)
            picker.setAccessibilityLabel(label)
            return picker
        }
        func updateNSView(_ picker: NSDatePicker, context: Context) {
            context.coordinator.date = $date
            picker.locale = ui.formatLocale
            if picker.dateValue != date { picker.dateValue = date }
        }
    }
    #endif
}

/// The page's switch, with its words before it.
struct CardSwitch: ToggleStyle {
    var accent = WorkspaceAppearance.Accent.auto

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 16) {
                configuration.label.frame(maxWidth: .infinity, alignment: .leading)
                Capsule().fill(configuration.isOn ? accent.fill : Color(light: 0xE0E0E1, dark: 0x3C3C3F)).frame(width: 40, height: 24)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) { Circle().fill(.white).frame(width: 20, height: 20).shadow(color: .black.opacity(0.25), radius: 1.5, y: 1).padding(2) }
                    .animation(.easeOut(duration: 0.2), value: configuration.isOn)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }
}

/// What a press opens below it, with the page's small arrow behind its words.
struct CardFold<Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.accessibilityReduceMotion) private var reduced
    let title, id: String
    @Binding var open: Bool
    @ViewBuilder let content: () -> Content
    @State private var hovered = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { CardFolding.pressed(); open.toggle() } label: {
                HStack(spacing: 6) {
                    Text(page: title).pageText(14, 20)
                    GlyphIcon("chevron", size: 12).foregroundStyle(Theme.faint).rotationEffect(.degrees(open ? 90 : 0)).animation(reduced ? nil : .easeInOut(duration: 0.2), value: open)
                }
                .foregroundStyle(hovered ? Theme.text : Theme.workspaceSecondary)
                #if os(iOS)
                .frame(minHeight: 44)
                #endif
            }
            .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.reach(4)
            #if os(iOS)
            .padding(.vertical, -12)
            #endif
            .accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.\(id)")
            if open { content().padding(.top, 8) }
        }
    }
}

/// Words of a machine: a command, or what a tool was given.
struct CardCode: View {
    let text, id: String
    var limit: CGFloat? = 220
    @State private var height: CGFloat = 0

    var body: some View {
        let words = Text(verbatim: text).font(.system(size: 13, design: .monospaced)).cardLines(13, 19.5).foregroundStyle(Theme.text).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 10).padding(.horizontal, 12)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        Group {
            if let limit { ScrollView { words }.scrollBounceBehavior(.basedOnSize).frame(height: height == 0 ? 40 : min(limit, height)) } else { words }
        }
        .background(Theme.raised, in: .corner(12)).accessibilityIdentifier("workspace.\(id)")
    }
}

extension View {
    /// The line height of the page for words that have a font of their own.
    @ViewBuilder func cardLines(_ size: CGFloat, _ line: CGFloat) -> some View {
        if #available(macOS 26, iOS 26, *) { lineHeight(.exact(points: line)).offset(y: (line - size * 1.193) / 2) }
        else { lineSpacing(max(0, line - size * 1.2)) }
    }
}

/// The names and values of what a tool was given, in their order; anything else as it came.
struct CardArguments: View {
    let text: String
    var limit: CGFloat = 480
    @State private var height: CGFloat = 0

    var body: some View {
        if let fields = OrderedJSON.fields(text), !fields.isEmpty {
            ScrollView {
                Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 4) {
                    ForEach(fields, id: \.name) { field in
                        GridRow {
                            Text(verbatim: field.name).font(.system(size: 13, design: .monospaced)).cardLines(13, 20.8)
                            Group {
                                if field.name == "command" { Text(verbatim: field.value).font(.system(size: 13, design: .monospaced)).cardLines(13, 19.5) }
                                else { Text(page: field.value).pageText(14, 20.3) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                .foregroundStyle(Theme.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.vertical, 10).padding(.horizontal, 12)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize).frame(height: height == 0 ? nil : min(limit, height)).background(Theme.raised, in: .corner(12))
            .accessibilityIdentifier("workspace.arguments")
        } else { CardCode(text: text, id: "arguments", limit: limit) }
    }
}

/// A dialog that shows something, with one way out.
struct CardDialog<Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let title, id: String
    let accent: WorkspaceAppearance.Accent
    var close: String?
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(page: title).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            content()
            HStack { Spacer(minLength: 0); Button(close ?? ui["done"]) { dismiss() }.buttonStyle(CardButtonStyle(primary: true, ringed: true, accent: accent)).keyboardShortcut(.defaultAction).accessibilityIdentifier("workspace.\(id)-done") }
        }
        .padding(24).foregroundStyle(Theme.text)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        .background { Button("") { dismiss() }.keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true) }
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.medium, .large]).presentationDragIndicator(.visible).presentationBackground(Theme.surface)
        #endif
    }
}

/// An object of JSON with its names in the order they were written, which the system's readers don't keep.
enum OrderedJSON {
    struct Field: Equatable { let name, value: String }

    static func fields(_ text: String) -> [Field]? {
        guard (try? JSONSerialization.jsonObject(with: Data(text.utf8))) is [String: Any] else { return nil }
        var reader = Reader(text: Array(text.unicodeScalars))
        return reader.object()
    }

    /// The text is valid already, so this only finds where things begin and end.
    private struct Reader {
        let text: [Unicode.Scalar]
        var at = 0

        init(text: [Unicode.Scalar]) { self.text = text }

        private func read(_ start: Int) -> String { String(String.UnicodeScalarView(text[start..<at])) }
        mutating func skip() { while at < text.count, " \t\r\n".unicodeScalars.contains(text[at]) { at += 1 } }

        mutating func object() -> [Field] {
            var fields: [Field] = []
            skip(); at += 1; skip()
            while at < text.count, text[at] != "}" {
                let name = plain(string())
                skip(); at += 1; skip()
                fields.append(Field(name: name, value: text[at] == "\"" ? plain(string()) : value(depth: 0)))
                skip()
                if at < text.count, text[at] == "," { at += 1; skip() }
            }
            return fields
        }

        mutating func string() -> String {
            let start = at
            at += 1
            while text[at] != "\"" { at += text[at] == "\\" ? 2 : 1 }
            at += 1
            return read(start)
        }

        private func plain(_ quoted: String) -> String { (try? JSONDecoder().decode(String.self, from: Data(quoted.utf8))) ?? quoted }

        /// Laid out with two spaces for each level.
        mutating func value(depth: Int) -> String {
            skip()
            switch text[at] {
            case "\"": return string()
            case "{", "[":
                let named = text[at] == "{", close: Unicode.Scalar = named ? "}" : "]", inner = String(repeating: "  ", count: depth + 1)
                var parts: [String] = []
                at += 1; skip()
                while text[at] != close {
                    var part = inner
                    if named { part += string() + ": "; skip(); at += 1 }
                    parts.append(part + value(depth: depth + 1))
                    skip()
                    if text[at] == "," { at += 1; skip() }
                }
                at += 1
                let open = named ? "{" : "["
                return parts.isEmpty ? "\(open)\(close)" : "\(open)\n\(parts.joined(separator: ",\n"))\n\(String(repeating: "  ", count: depth))\(close)"
            default:
                let start = at
                while at < text.count, !",}] \n\r\t".unicodeScalars.contains(text[at]) { at += 1 }
                return read(start)
            }
        }
    }
}
