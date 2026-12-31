import SwiftUI

struct WorkspaceDialog<Content: View>: View {
    private enum Choice: String { case cancel, confirm }

    @Environment(\.workspaceStrings) private var ui
    let title: String
    let confirm: String
    let id: String
    var destructive = false
    var accent = WorkspaceAppearance.Accent.auto
    var typing = false
    var busy = false
    var cancel: (() -> Void)?
    let perform: () -> Void
    @ViewBuilder var content: () -> Content
    @FocusState private var focus: Choice?

    private var first: Choice { destructive && cancel != nil ? .cancel : .confirm }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: title).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.\(id)-title")
            content()
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                if let cancel { button(.cancel, Text(ui("Cancel")), PageButtonStyle(), action: cancel) }
                if destructive {
                    button(.confirm, Text(verbatim: confirm).foregroundStyle(.white), PageButtonStyle(back: Color(light: 0xB8422E, dark: 0xB8422E)), action: perform)
                } else {
                    button(.confirm, Text(verbatim: confirm), PageButtonStyle(kind: .primary, accent: accent), action: perform)
                }
            }
            .disabled(busy)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .fullWidthPunctuation().padding(24)
        .background { Button("", action: cancel ?? perform).keyboardShortcut(.cancelAction).disabled(busy).opacity(0).accessibilityHidden(true) }
        #if os(macOS)
        .defaultFocus($focus, typing ? nil : first)
        .frame(width: 420).background(Theme.surface)
        #endif
    }

    private func button(_ choice: Choice, _ label: Text, _ style: PageButtonStyle, action: @escaping () -> Void) -> some View {
        let chosen = choice == focus ?? first
        return Button(action: action) { label.padding(.horizontal, 2) }
            .buttonStyle(style).focused($focus, equals: choice).keyboardShortcut(chosen ? .defaultAction : nil)
            #if os(macOS)
            .focusEffectDisabled()
            .overlay {
                if chosen, !typing || focus != nil { Capsule(style: .circular).inset(by: -4).strokeBorder(Color(light: 0x2962CD, dark: 0x4591F7), lineWidth: 2) }
            }
            #endif
            .accessibilityIdentifier("workspace.\(id)-\(choice.rawValue)")
    }
}

struct PageLink: View {
    let title: String
    let id: String
    let size, line: CGFloat
    var weight = Font.Weight.regular
    var color: Color?
    let accent: WorkspaceAppearance.Accent
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title).underline().pageText(size, line, weight).foregroundStyle(color ?? accent.text)
        }
        .buttonStyle(WorkspacePress()).fixedSize().reach(6).accessibilityIdentifier("workspace.\(id)")
    }
}

struct PageDisclosure: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    let id: String
    let size: CGFloat
    @Binding var open: Bool

    var body: some View {
        Button { open.toggle() } label: {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Mark(open: open).frame(width: size * 1.03, height: size).alignmentGuide(.firstTextBaseline) { $0.height }.accessibilityHidden(true)
                Text(verbatim: title)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.\(id)")
    }

    private struct Mark: Shape {
        let open: Bool
        func path(in rect: CGRect) -> Path {
            let em = rect.height, left = rect.minX + em * 0.08, bottom = rect.maxY - em * 0.04
            return Path { path in
                if open {
                    path.addLines([CGPoint(x: left, y: bottom - em * 0.65), CGPoint(x: left + em * 0.63, y: bottom - em * 0.65), CGPoint(x: left + em * 0.315, y: bottom)])
                } else {
                    path.addLines([CGPoint(x: left, y: bottom - em * 0.63), CGPoint(x: left + em * 0.655, y: bottom - em * 0.315), CGPoint(x: left, y: bottom)])
                }
                path.closeSubpath()
            }
        }
    }
}

extension View {
    func fullWidthPunctuation() -> some View { kerning(0.0001) }
}

extension WorkspaceStrings {
    func clock(_ date: Date) -> String {
        let text = date.formatted(Date.FormatStyle(locale: formatLocale).hour().minute()).replacingOccurrences(of: "\u{202F}", with: " ")
        return text.hasPrefix("0") ? String(text.dropFirst()) : text
    }
}

extension WorkspaceAppearance.Accent {
    var text: Color { self == .auto ? Color(light: 0x285FBE, dark: 0x82BDFF) : fill }
}
