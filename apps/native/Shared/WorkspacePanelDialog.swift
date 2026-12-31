import SwiftUI

extension Theme {
    static let problem = Color(light: 0xAD3226, dark: 0xFF978A)
    static let dialogProblem = Color(light: 0xB8422E, dark: 0xFF9484)
    static let pageLink = Color(light: 0x285FBE, dark: 0x82BDFF)
    static let hint = Color(light: 0x636363, dark: 0xB1B1B1)
    static let deletion = Color(red: 179 / 255, green: 38 / 255, blue: 30 / 255)
    static let good = Color(red: 46 / 255, green: 156 / 255, blue: 79 / 255)
    static let bad = Color(red: 217 / 255, green: 48 / 255, blue: 37 / 255)
}

extension EnvironmentValues {
    /// How high the window is, so that a dialog over it stays inside.
    @Entry var workspaceHeight: CGFloat = 800
}

/// The page's own waiting mark.
struct PanelSpinner: View {
    var size: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var turning = false

    var body: some View {
        Circle().inset(by: 1).stroke(Color(red: 142 / 255, green: 142 / 255, blue: 147 / 255).opacity(0.3), lineWidth: 2)
            .overlay {
                Circle().inset(by: 1).trim(from: 0, to: 0.25).stroke(Theme.workspaceSecondary, lineWidth: 2).rotationEffect(.degrees(-135))
            }
            .frame(width: size, height: size).rotationEffect(.degrees(turning ? 360 : 0))
            .animation(reduced ? nil : .linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
            .onAppear { turning = true }.accessibilityHidden(true)
    }
}

/// The page's mark for work that goes on: sixteen cells, each following its neighbours by one rule until the first picture is back.
struct PanelLoader: View {
    var size: CGFloat = 16
    var color = Theme.workspaceAccent
    @Environment(\.accessibilityReduceMotion) private var reduced

    private static let steps: [Int] = {
        let first = 0b0110_0110_1111_1001
        var steps = [first]
        while true {
            let last = steps.last!, bit = { (at: Int) in last >> ((at + 16) % 16) & 1 }
            let next = (0..<16).reduce(0) { $0 | (75 >> (bit($1 - 1) << 2 | bit($1) << 1 | bit($1 + 1)) & 1) << $1 }
            if next == first || steps.count == 256 { return steps }
            steps.append(next)
        }
    }()

    private static func strength(_ step: Int, _ cell: Int) -> Double {
        let step = step % steps.count
        return steps[step] >> cell & 1 == 1 ? 1 : step == 0 ? 0 : 0.08
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduced)) { time in
            Canvas { context, _ in
                let at = reduced ? 0 : time.date.timeIntervalSinceReferenceDate / 0.15, step = Int(at.truncatingRemainder(dividingBy: Double(Self.steps.count)))
                let part = at - at.rounded(.down), eased = part * part * (3 - 2 * part), gap = size * 0.055, side = (size - 3 * gap) / 4
                for cell in 0..<16 {
                    let from = Self.strength(step, cell), strength = from + (Self.strength(step + 1, cell) - from) * eased, inset = side * (1 - 0.72 - strength * 0.28) / 2
                    let box = CGRect(x: CGFloat(cell % 4) * (side + gap), y: CGFloat(cell / 4) * (side + gap), width: side, height: side).insetBy(dx: inset, dy: inset)
                    context.fill(Path(roundedRect: box, cornerRadius: size * 0.06), with: .color(color.opacity(strength)))
                }
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

private struct DialogHeight: Layout {
    let width, most: CGFloat
    let shrinks: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let whole = subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: shrinks ? .infinity : nil)).height ?? 0
        return CGSize(width: width, height: min(most, whole))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// Says how little it can do with, so that it only has to scroll below that.
private struct Shrinking: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: proposal.height ?? 0)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// A dialog of the page: as high as what is in it, up to what the window has room for. Its head and foot stay while the rest scrolls.
struct PanelDialog<Head: View, Content: View, Foot: View>: View {
    var width: CGFloat = 420
    var most: CGFloat = 720
    /// What the window keeps free above and below it.
    var margin: CGFloat = 48
    var back = Color.workspaceBackground
    /// Its text area gives way before anything scrolls.
    var shrinks = false
    @ViewBuilder let head: () -> Head
    @ViewBuilder let content: () -> Content
    @ViewBuilder let foot: () -> Foot
    @Environment(\.workspaceHeight) private var room

    var body: some View {
        #if os(macOS)
        DialogHeight(width: width, most: max(240, min(most, room - margin)), shrinks: shrinks) {
            VStack(spacing: 0) {
                head()
                ViewThatFits(in: .vertical) {
                    if shrinks { Shrinking { content().frame(maxWidth: .infinity, alignment: .leading) } }
                    else { content().frame(maxWidth: .infinity, alignment: .leading) }
                    ScrollView { content().frame(maxWidth: .infinity, alignment: .leading) }
                }
                foot()
            }
        }
        .background(back)
        #else
        VStack(spacing: 0) {
            head()
            ScrollView { content().frame(maxWidth: .infinity, alignment: .leading) }.scrollDismissesKeyboard(.interactively)
            foot()
        }
        .background(back).presentationDragIndicator(.visible).presentationBackground(back)
        #endif
    }
}

extension PanelDialog where Head == EmptyView, Foot == EmptyView {
    init(width: CGFloat = 420, most: CGFloat = 720, margin: CGFloat = 48, back: Color = .workspaceBackground, @ViewBuilder content: @escaping () -> Content) {
        self.init(width: width, most: most, margin: margin, back: back, head: { EmptyView() }, content: content, foot: { EmptyView() })
    }
}

/// The title of a dialog with its close button.
struct PanelDialogHead: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    var id = "dialog-close"
    var tool: CGFloat = 36
    let close: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Text(verbatim: title).pageText(20, 26, .semibold).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
            PageIconButton(icon: "close", title: ui("Close"), id: id, side: tool, action: close).keyboardShortcut(.cancelAction)
        }
        .padding(EdgeInsets(top: 14, leading: 24, bottom: 6, trailing: 12))
    }
}

/// The buttons at the end of a dialog, under a line.
struct PanelDialogFoot<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 0) {
            Theme.cardRule.frame(height: 1)
            HStack(spacing: 10) { Spacer(minLength: 0); content() }.padding(.horizontal, 20).padding(.vertical, 16)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

/// The end of a dialog that saves something: what went wrong, what it is busy with once that takes a moment, and its buttons.
struct PageFormFoot<Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let id: String
    var problem: String?
    var work: String?
    /// Reads again what is saved.
    var reload: (() -> Void)?
    @ViewBuilder let content: () -> Content
    @State private var busy = false

    var body: some View {
        VStack(spacing: 0) {
            if let problem {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled).accessibilityIdentifier("workspace.\(id)-problem")
                    if let reload { Button(ui("Load latest"), action: reload).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.\(id)-reload") }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 12).padding(.bottom, 16)
            }
            if busy, let work {
                HStack(spacing: 8) { PanelSpinner(); Text(verbatim: work).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 8).padding(.bottom, 16)
                    .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.\(id)-progress")
            }
            PanelDialogFoot(content: content).disabled(work != nil)
        }
        .padding(.top, 16)
        .task(id: work) {
            busy = false
            guard work != nil, (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            busy = true
        }
    }
}

/// A round button that is only its icon.
struct PageIconButton: View {
    let icon, title, id: String
    var side: CGFloat = 36
    var size: CGFloat = 20
    var color = Theme.text
    let action: () -> Void
    @State private var hovered = false
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            GlyphIcon(icon, size: size).foregroundStyle(color).frame(width: side, height: side)
                .background(Theme.text.opacity(hovered && enabled ? 0.06 : 0), in: Circle())
                #if os(iOS)
                .frame(minWidth: 44, minHeight: 44)
                #endif
                .contentShape(Rectangle()).opacity(enabled ? 1 : 0.4)
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }
        .accessibilityLabel(title).help(title).accessibilityIdentifier("workspace.\(id)")
    }
}

/// A line of the page that opens what is below it: its words with a small arrow right after them.
struct PanelDisclosure: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.accessibilityReduceMotion) private var reduced
    let title, id: String
    @Binding var expanded: Bool
    var height: CGFloat = 32
    var size: CGFloat = 13

    var body: some View {
        Button { expanded.toggle() } label: {
            HStack(spacing: 4) {
                Text(verbatim: title).pageText(size, 20, .medium)
                GlyphIcon("chevron", size: 12).rotationEffect(.degrees(expanded ? 90 : 0)).animation(reduced ? nil : .easeOut(duration: 0.15), value: expanded)
            }
            .foregroundStyle(Theme.workspaceSecondary)
            #if os(iOS)
            .frame(minHeight: max(44, height))
            #else
            .frame(minHeight: height)
            #endif
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed"))
        .accessibilityIdentifier("workspace.\(id)")
    }
}

/// One field of a form: its name, the field, and what there is to say about it.
struct PanelField<Content: View>: View {
    let label: String
    var help: String?
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            content()
            if let help { Text(verbatim: help).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct PageFieldBox: ViewModifier {
    let focused, wrong: Bool

    func body(content: Content) -> some View {
        content.background(Theme.raised, in: RoundedRectangle(cornerRadius: 12))
            .overlay {
                RoundedRectangle(cornerRadius: 12).strokeBorder(wrong ? Theme.dialogProblem : focused ? Theme.link : .clear).allowsHitTesting(false)
            }
            .background {
                if focused { RoundedRectangle(cornerRadius: 15).fill(Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.267)).padding(-3) }
            }
    }
}

extension View {
    func pageFieldBox(focused: Bool, wrong: Bool = false) -> some View { modifier(PageFieldBox(focused: focused, wrong: wrong)) }
}

/// A line of text to type.
struct PageTextField: View {
    let label, id: String
    @Binding var text: String
    var prompt = ""
    var hint = Theme.faint
    var wrong = false
    /// Typing begins here when its dialog opens.
    var first = false
    /// It holds a number no smaller than this, which can also be stepped.
    var least: Int?
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing: 8) {
            TextField(label, text: $text, prompt: Text(verbatim: prompt).foregroundStyle(hint)).textFieldStyle(.plain).font(.system(size: 15)).focused($focused)
            if let least {
                VStack(spacing: 1) {
                    ForEach([1, -1], id: \.self) { step in
                        Button { text = String(max(least, (Int(text) ?? least) + step)) } label: {
                            GlyphIcon("expand", size: 10).rotationEffect(.degrees(step > 0 ? 180 : 0)).frame(width: 16, height: 10).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress())
                    }
                }
                .foregroundStyle(Theme.text).accessibilityHidden(true)
            }
        }
        .task {
            guard first else { return }
            focused = true
            #if os(macOS)
            // The Mac would select all of it, and the first letter typed would replace it.
            try? await Task.sleep(for: .milliseconds(50))
            if let editor = NSApp.keyWindow?.firstResponder as? NSTextView, editor.isFieldEditor {
                editor.setSelectedRange(NSRange(location: (editor.string as NSString).length, length: 0))
            }
            #endif
        }
        .padding(.leading, 15).padding(.trailing, least == nil ? 15 : 10).frame(minHeight: 44).contentShape(Rectangle()).onTapGesture { focused = true }
        .pageFieldBox(focused: focused, wrong: wrong).accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
    }
}

/// Several lines of text to type, which scroll inside their own box.
struct PageTextArea: View {
    let label, id: String
    @Binding var text: String
    var prompt = ""
    var hint = Theme.faint
    var height: CGFloat = 110
    /// How low it may become in a dialog that has to be lower.
    var least: CGFloat?
    var mono = false
    var wrong = false
    /// Typing begins here, before the first letter, when its dialog opens.
    var first = false
    @FocusState private var focused: Bool
    #if os(iOS)
    private let inset: CGFloat = 8
    #else
    private let inset: CGFloat = 0
    #endif

    @available(iOS 18, macOS 15, *)
    private struct FromTheStart: View {
        @Binding var text: String
        @State private var selection: TextSelection?

        init(text: Binding<String>) {
            _text = text
            _selection = State(initialValue: TextSelection(insertionPoint: text.wrappedValue.startIndex))
        }

        var body: some View { TextEditor(text: $text, selection: $selection) }
    }

    var body: some View {
        Group {
            if first, #available(iOS 18, macOS 15, *) { FromTheStart(text: $text) } else { TextEditor(text: $text) }
        }
        .scrollContentBackground(.hidden).focused($focused).autocorrectionDisabled(mono)
        .overlay(alignment: .topLeading) {
            if text.isEmpty {
                Text(verbatim: prompt).foregroundStyle(hint).padding(.horizontal, 5).padding(.top, inset).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .font(.system(size: mono ? 14 : 15, design: mono ? .monospaced : .default)).lineSpacing(mono ? 5 : 4)
        .padding(.horizontal, 10).padding(.top, 12.5 - inset).padding(.bottom, 9.5 - inset).frame(minHeight: least ?? height, idealHeight: height, maxHeight: height)
        .task {
            // What had the keyboard before it may only just be going.
            guard first, (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
            focused = true
        }
        .pageFieldBox(focused: focused, wrong: wrong).accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
    }
}

/// A choice between a few, shown as a field.
struct PageChoice<Value: Hashable>: View {
    let label, id: String
    @Binding var value: Value
    let choices: [(value: Value, title: String)]

    var body: some View {
        Menu {
            Picker(label, selection: $value) { ForEach(choices, id: \.value) { Text(verbatim: $0.title).tag($0.value) } }.pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 8) {
                Text(verbatim: choices.first { $0.value == value }?.title ?? "").font(.system(size: 15)).foregroundStyle(Theme.text)
                Spacer(minLength: 0)
                GlyphIcon("chevron", size: 16).rotationEffect(.degrees(90)).foregroundStyle(Color(red: 143 / 255, green: 143 / 255, blue: 143 / 255))
            }
            .padding(.leading, 15).padding(.trailing, 12).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        .pageFieldBox(focused: false).accessibilityLabel(label).accessibilityValue(choices.first { $0.value == value }?.title ?? "")
        .accessibilityIdentifier("workspace.\(id)")
    }
}

/// A day and a time, or a time alone, in the zone it is meant for.
struct PageDateField: View {
    let label, id: String
    @Binding var date: Date
    var zone = TimeZone.current
    var timeOnly = false

    var body: some View {
        #if os(macOS)
        PlainDatePicker(label: label, id: "workspace.\(id)", date: $date, zone: zone, timeOnly: timeOnly)
            .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).pageFieldBox(focused: false)
        #else
        DatePicker(label, selection: $date, displayedComponents: timeOnly ? .hourAndMinute : [.date, .hourAndMinute])
            .labelsHidden().environment(\.timeZone, zone).padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).pageFieldBox(focused: false).accessibilityIdentifier("workspace.\(id)")
        #endif
    }
}

#if os(macOS)
private struct PlainDatePicker: NSViewRepresentable {
    let label, id: String
    @Binding var date: Date
    let zone: TimeZone
    let timeOnly: Bool
    @Environment(\.workspaceStrings) private var ui

    @MainActor final class Changes: NSObject {
        var date: Binding<Date>
        init(_ date: Binding<Date>) { self.date = date }
        @objc func changed(_ sender: NSDatePicker) { date.wrappedValue = sender.dateValue }
    }

    func makeCoordinator() -> Changes { Changes($date) }

    func makeNSView(context: Context) -> NSDatePicker {
        let view = NSDatePicker()
        view.datePickerStyle = .textField
        view.isBordered = false
        view.isBezeled = false
        view.drawsBackground = false
        view.focusRingType = .none
        view.font = .systemFont(ofSize: 15)
        view.target = context.coordinator
        view.action = #selector(Changes.changed)
        view.setAccessibilityLabel(label)
        view.setAccessibilityIdentifier(id)
        return view
    }

    func updateNSView(_ view: NSDatePicker, context: Context) {
        context.coordinator.date = $date
        view.datePickerElements = timeOnly ? .hourMinute : [.yearMonthDay, .hourMinute]
        view.timeZone = zone
        view.locale = ui.formatLocale
        if view.dateValue != date { view.dateValue = date }
    }
}
#endif

/// The page's switch.
struct PageSwitch: ToggleStyle {
    var accent = WorkspaceAppearance.Accent.auto
    var help: String?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    configuration.label.pageText(14, 21).foregroundStyle(Theme.text)
                    if let help { Text(verbatim: help).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }
                }
                .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                Capsule().fill(configuration.isOn ? accent.fill : Color(red: 120 / 255, green: 120 / 255, blue: 128 / 255).opacity(scheme == .dark ? 0.32 : 0.16))
                    .frame(width: 40, height: 24)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle().fill(.white).frame(width: 20, height: 20).shadow(color: .black.opacity(0.25), radius: 1.5, y: 1).padding(2)
                    }
                    .animation(reduced ? nil : .easeOut(duration: 0.2), value: configuration.isOn)
            }
            .frame(minHeight: 24).contentShape(Rectangle()).opacity(enabled ? 1 : 0.5)
        }
        .buttonStyle(WorkspacePress())
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch).accessibilityHint(help ?? "") }
    }
}
