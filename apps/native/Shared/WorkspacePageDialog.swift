import SwiftUI

extension EnvironmentValues {
    @Entry var dialogRoom: CGFloat = 720
}

struct PageSheet<Tools: View, Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dialogRoom) private var room
    let title: String
    let titleID, closeID: String
    var notice: Binding<PageNotice?> = .constant(nil)
    var waiting = false
    let close: () -> Void
    @ViewBuilder var tools: () -> Tools
    @ViewBuilder var content: () -> Content
    @State private var length: CGFloat?
    @State private var noticeHeight: CGFloat = 0

    private let head: CGFloat = 56

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                Text(verbatim: title).pageText(20, 26, .semibold).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.\(titleID)")
                    .padding(.trailing, 2)
                tools()
                PageTool(title: ui("Close"), glyph: "close", id: closeID, action: close).keyboardShortcut(.cancelAction)
            }
            .padding(.leading, 24).padding(.trailing, 12).padding(.top, 14).padding(.bottom, 6)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            ScrollView {
                content().frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.bottom, 20)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { length = $0 }
            }
            .scrollDismissesKeyboard(.interactively)
            if let shown = notice.wrappedValue {
                PageToast(notice: shown) { notice.wrappedValue = nil }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { noticeHeight = $0 }
            }
        }
        .kerning(0.0001).foregroundStyle(Theme.text).background(Color.workspaceBackground)
        .task(id: notice.wrappedValue) {
            guard let shown = notice.wrappedValue, !shown.failed else { return }
            do { try await Task.sleep(for: .seconds(1.8)) } catch { return }
            if notice.wrappedValue == shown { notice.wrappedValue = nil }
        }
        #if os(macOS)
        .frame(width: 520, height: waiting ? room : min(room, max(120, head + (length ?? room) + (notice.wrappedValue == nil ? 0 : noticeHeight))))
        #else
        .presentationDragIndicator(.visible).presentationCornerRadius(24).presentationBackground(Color.workspaceBackground)
        #endif
    }
}

struct PageNotice: Equatable {
    let text: String
    var failed = false
    private let id = UUID()

    init(_ text: String, failed: Bool = false) {
        self.text = text
        self.failed = failed
    }
}

private struct PageToast: View {
    @Environment(\.workspaceStrings) private var ui
    let notice: PageNotice
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            GlyphIcon(notice.failed ? "warning" : "check", size: 16).foregroundStyle(notice.failed ? Theme.pageDanger : Theme.link)
            Text(verbatim: notice.text).pageText(15, 20, .semibold).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.notice")
            if notice.failed {
                Button(action: dismiss) {
                    GlyphIcon("close", size: 14).foregroundStyle(Theme.workspaceSecondary).frame(width: 28, height: 28).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Dismiss")).accessibilityIdentifier("workspace.notice-dismiss")
                .padding(.vertical, -4).padding(.leading, 2)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10).padding(1).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(light: 0xFFFFFF, dark: 0x272728), in: RoundedRectangle(cornerRadius: 21, style: .circular))
        .overlay { RoundedRectangle(cornerRadius: 21, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
        .padding(.horizontal, 16).padding(.vertical, 8)
    }
}

struct PageLoader: View {
    var size: CGFloat = 22
    @Environment(\.accessibilityReduceMotion) private var reduced
    private static let ox = 0b0110_0110_1111_1001
    private static let generations: [Int] = {
        func next(_ cells: Int) -> Int {
            func alive(_ index: Int) -> Int { (cells >> ((index + 16) % 16)) & 1 }
            return (0..<16).reduce(0) { $0 | ((75 >> (alive($1 - 1) << 2 | alive($1) << 1 | alive($1 + 1))) & 1) << $1 }
        }
        var all = [ox]
        while let last = all.last, all.count < 256, next(last) != ox { all.append(next(last)) }
        return all
    }()

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduced)) { time in
            Canvas { context, box in
                let turn = reduced ? 0 : time.date.timeIntervalSinceReferenceDate / 0.15, step = Int(turn) % Self.generations.count, part = turn - turn.rounded(.down)
                let now = Self.generations[step], then = Self.generations[(step + 1) % Self.generations.count]
                let gap = box.width * 0.055, side = (box.width - gap * 3) / 4
                for cell in 0..<16 {
                    func shown(_ cells: Int) -> Double { (cells >> cell) & 1 == 1 ? 1 : cells == Self.ox ? 0 : 0.08 }
                    let opacity = shown(now) + (shown(then) - shown(now)) * part * part * (3 - 2 * part), edge = side * (0.72 + opacity * 0.28)
                    let middle = CGPoint(x: (side + gap) * CGFloat(cell % 4) + side / 2, y: (side + gap) * CGFloat(cell / 4) + side / 2)
                    context.opacity = opacity
                    context.fill(Path(roundedRect: CGRect(x: middle.x - edge / 2, y: middle.y - edge / 2, width: edge, height: edge), cornerRadius: box.width * 0.06), with: .style(.foreground))
                }
            }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct PageDialog<Content: View>: View {
    let title: String
    var message: String?
    @ViewBuilder var content: () -> Content

    var body: some View {
        #if os(macOS)
        stack.frame(width: 420, alignment: .leading).background(Theme.surface)
        #else
        ScrollView { stack.frame(maxWidth: .infinity, alignment: .leading) }.scrollDismissesKeyboard(.interactively)
            .presentationDragIndicator(.visible).presentationCornerRadius(24).presentationBackground(Theme.surface)
        #endif
    }

    private var stack: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: title).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if let message {
                Text(verbatim: message).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            }
            content()
        }
        .kerning(0.0001).padding(24).foregroundStyle(Theme.text)
    }
}

struct PageQuestion: Identifiable {
    let id, title, message, confirm: String
    var destructive = false
    var accent = WorkspaceAppearance.Accent.auto
    let perform: () -> Void
}

extension View {
    func pageQuestion(_ question: Binding<PageQuestion?>) -> some View { modifier(PageQuestions(question: question)) }
}

private struct PageQuestions: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    @Binding var question: PageQuestion?

    func body(content: Content) -> some View {
        #if os(iOS)
        content.alert(question?.title ?? "", isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }), presenting: question) { asked in
            Button(asked.confirm, role: asked.destructive ? .destructive : nil, action: asked.perform).accessibilityIdentifier("workspace.\(asked.id)")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(verbatim: $0.message) }
        #else
        content.sheet(item: $question) { asked in
            PageDialog(title: asked.title, message: asked.message) {
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    // As on the page, Cancel has the focus: Return and Escape both leave everything as it is.
                    Button(ui("Cancel")) { question = nil }.buttonStyle(PageButtonStyle(inset: 16)).keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("workspace.\(asked.id)-cancel")
                        .overlay {
                            if !NSApp.isFullKeyboardAccessEnabled { Capsule(style: .circular).inset(by: -3).stroke(Theme.link, lineWidth: 2).allowsHitTesting(false) }
                        }
                        .background { Button("") { question = nil }.keyboardShortcut(.defaultAction).opacity(0).accessibilityHidden(true) }
                    Button(asked.confirm) {
                        question = nil
                        asked.perform()
                    }
                    .buttonStyle(PageButtonStyle(kind: asked.destructive ? .danger : .primary, inset: 16, back: asked.destructive ? Theme.dialogDanger : nil, accent: asked.accent))
                    .accessibilityIdentifier("workspace.\(asked.id)")
                }
            }
        }
        #endif
    }
}

struct PageField: View {
    let label: String
    @Binding var text: String
    var prompt = ""
    var rows: Int?
    var first = false
    let id: String
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            field.font(.system(size: 15)).focused($focused).accessibilityLabel(label).accessibilityIdentifier("workspace.\(id)")
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .circular))
                .overlay { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(focused ? Theme.link : .clear).allowsHitTesting(false) }
                .overlay { RoundedRectangle(cornerRadius: 13.5, style: .circular).inset(by: -1.5).stroke(focused ? Theme.link.opacity(0.28) : .clear, lineWidth: 3).allowsHitTesting(false) }
        }
        .onAppear { if first { focused = true } }
        #if os(macOS)
        .task {
            guard first, !text.isEmpty else { return }
            for _ in 0..<20 {
                if let editor = NSApp.windows.lazy.compactMap({ $0.firstResponder as? NSTextView }).first(where: { $0.isFieldEditor && $0.string == text }) {
                    let place = editor.superview as? NSClipView, origin = place?.bounds.origin ?? .zero
                    editor.selectedRange = NSRange()
                    place?.scroll(to: origin)
                    return
                }
                do { try await Task.sleep(for: .milliseconds(20)) } catch { return }
            }
        }
        #endif
    }

    @ViewBuilder private var field: some View {
        if let rows {
            TextEditor(text: $text).lineSpacing(4).scrollContentBackground(.hidden)
                #if os(iOS)
                .padding(.top, 3)
                #else
                .padding(.top, 13)
                #endif
                .padding(.horizontal, 10).frame(height: CGFloat(rows) * 22 + 22)
        } else {
            TextField(label, text: $text, prompt: Text(verbatim: prompt).foregroundStyle(Theme.workspaceSecondary)).textFieldStyle(.plain)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .padding(.horizontal, 15).frame(height: 44).contentShape(Rectangle()).onTapGesture { focused = true }
        }
    }
}
