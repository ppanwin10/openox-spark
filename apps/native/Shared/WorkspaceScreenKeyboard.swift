import SwiftUI

struct ScreenKeyboard: View {
    @Environment(\.workspaceStrings) private var ui
    let held: Set<String>
    let sticky: Set<String>
    let locked: Bool
    let modifier: (String) -> Void
    let key: (String) -> Void
    let type: (String) -> Void
    @State private var functions = false

    var body: some View {
        HStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    if functions {
                        ForEach(1...12, id: \.self) { number in
                            cap("F\(number)", "F\(number)", "F\(number)")
                        }
                        cap("Delete", "⌦", ui("Forward Delete"))
                    } else {
                        cap("Meta", "⌘", ui("Command"), isModifier: true)
                        cap("Alt", "⌥", ui("Option"), isModifier: true)
                        cap("Control", "⌃", ui("Control key"), isModifier: true)
                        cap("Shift", "⇧", ui("Shift"), isModifier: true)
                        cap("Tab", "⇥", ui("Tab"))
                        cap("Escape", "esc", ui("Escape"))
                        cap("Space", "␣", ui("Space bar"))
                        cap("Backspace", "⌫", ui("Delete"))
                        cap("Enter", "return", ui("Return"), symbol: true)
                        cap("Delete", "⌦", ui("Forward Delete"))
                        cap("Home", "arrow.up.left", ui("Home key"), symbol: true)
                        cap("End", "arrow.down.right", ui("End key"), symbol: true)
                        cap("PageUp", "⇞", ui("Page Up"))
                        cap("PageDown", "⇟", ui("Page Down"))
                    }
                }.scrollTargetLayout()
            }
            .id(functions)
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.never)
            if !functions {
                cap("ArrowLeft", "←", ui("Left Arrow"))
                cap("ArrowUp", "↑", ui("Up Arrow"))
                cap("ArrowDown", "↓", ui("Down Arrow"))
                cap("ArrowRight", "→", ui("Right Arrow"))
            }
            cap("fn", "fn", ui("Function keys"))
        }
        .frame(height: 48)
        .padding(.horizontal, 2)
        .buttonStyle(WorkspacePress())
        .background {
            ScreenKeyReceiver(locked: locked, key: key, type: type)
                .frame(width: 1, height: 1).allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func cap(_ name: String, _ glyph: String, _ label: String, isModifier: Bool = false, symbol: Bool = false) -> some View {
        let selected = held.contains(name) || name == "fn" && functions
        return Button {
            if name == "fn" { functions.toggle() }
            else if isModifier { modifier(name) }
            else { key(name) }
        } label: {
            Group {
                if symbol { Image(systemName: glyph) }
                else { Text(verbatim: glyph) }
            }
                .font(.system(size: symbol ? 17 : glyph.count == 1 ? 21 : 15, weight: .medium))
                .foregroundStyle(selected ? Color.black : Color.white)
                .frame(width: 40, height: 40)
                .background(selected ? Color.white : Color.white.opacity(0.17), in: RoundedRectangle(cornerRadius: 9))
                .overlay(alignment: .bottom) {
                    if sticky.contains(name) { Circle().fill(.black).frame(width: 4, height: 4).padding(.bottom, 3) }
                }
                .frame(width: 44, height: 48).contentShape(Rectangle())
        }
        .accessibilityIdentifier("workspace.screen-key.\(name)")
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(sticky.contains(name) ? ui("Held down") : "")
        .help(label)
    }
}

private func chord(_ value: String, command: Bool, control: Bool, option: Bool, shift: Bool) -> String? {
    let base = value == " " ? "Space" : value
    if base.count == 1 {
        guard command || control || option, "abcdefghijklmnopqrstuvwxyz0123456789-=[];',./`\\".contains(base.lowercased()) else { return nil }
    }
    var keys: [String] = []
    if command { keys.append("ControlOrMeta") }
    if control { keys.append("Control") }
    if option { keys.append("Alt") }
    if shift { keys.append("Shift") }
    return (keys + [base.count == 1 ? base.lowercased() : base]).joined(separator: "+")
}

#if os(iOS)
import UIKit

private struct ScreenKeyReceiver: UIViewRepresentable {
    let locked: Bool
    let key: (String) -> Void
    let type: (String) -> Void

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.delegate = field
        field.isSecureTextEntry = locked
        field.textColor = .clear
        field.tintColor = .clear
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.inlinePredictionType = .no
        field.addTarget(field, action: #selector(Field.commit), for: .editingChanged)
        return field
    }

    func updateUIView(_ field: Field, context: Context) { field.receiver = self }

    static func dismantleUIView(_ field: Field, coordinator: ()) {
        field.receiver = nil
        field.resignFirstResponder()
        field.text = nil
    }

    final class Field: UITextField, UITextFieldDelegate {
        var receiver: ScreenKeyReceiver?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, window != nil, receiver != nil else { return }
                becomeFirstResponder()
            }
        }

        @objc func commit() {
            guard isFirstResponder, markedTextRange == nil, let value = text, !value.isEmpty else { return }
            text = ""
            receiver?.type(value)
        }

        override func unmarkText() {
            super.unmarkText()
            commit()
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            if markedTextRange == nil { receiver?.key("Enter") }
            return false
        }

        override func deleteBackward() {
            if markedTextRange != nil || hasText { super.deleteBackward() }
            else { receiver?.key("Backspace") }
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            var local = presses
            for press in presses where markedTextRange == nil {
                guard let key = press.key else { continue }
                let value: String
                switch key.keyCode {
                case .keyboardUpArrow: value = "ArrowUp"
                case .keyboardDownArrow: value = "ArrowDown"
                case .keyboardLeftArrow: value = "ArrowLeft"
                case .keyboardRightArrow: value = "ArrowRight"
                case .keyboardTab: value = "Tab"
                case .keyboardEscape: value = "Escape"
                case .keyboardReturnOrEnter: value = "Enter"
                case .keyboardDeleteOrBackspace: value = "Backspace"
                case .keyboardDeleteForward: value = "Delete"
                case .keyboardHome: value = "Home"
                case .keyboardEnd: value = "End"
                case .keyboardPageUp: value = "PageUp"
                case .keyboardPageDown: value = "PageDown"
                default:
                    let number = key.keyCode.rawValue - UIKeyboardHIDUsage.keyboardF1.rawValue + 1
                    if (1...12).contains(number) { value = "F\(number)" }
                    else if key.charactersIgnoringModifiers.count == 1 { value = key.charactersIgnoringModifiers }
                    else { continue }
                }
                let flags = key.modifierFlags
                guard let name = chord(value, command: flags.contains(.command), control: flags.contains(.control),
                                       option: flags.contains(.alternate), shift: flags.contains(.shift)) else { continue }
                receiver?.key(name)
                local.remove(press)
            }
            if !local.isEmpty { super.pressesBegan(local, with: event) }
        }
    }
}
#else
import AppKit

private struct ScreenKeyReceiver: NSViewRepresentable {
    let locked: Bool
    let key: (String) -> Void
    let type: (String) -> Void

    func makeNSView(context: Context) -> Field {
        let field = Field()
        field.drawsBackground = false
        field.insertionPointColor = .clear
        field.textColor = .clear
        field.isRichText = false
        field.isAutomaticTextReplacementEnabled = false
        field.isAutomaticSpellingCorrectionEnabled = false
        field.allowsUndo = false
        return field
    }
    func updateNSView(_ field: Field, context: Context) { field.receiver = self }
    static func dismantleNSView(_ field: Field, coordinator: ()) {
        field.receiver = nil
        if field.window?.firstResponder === field { field.window?.makeFirstResponder(nil) }
        field.string = ""
    }

    final class Field: NSTextView {
        var receiver: ScreenKeyReceiver?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { window.makeFirstResponder(self) }
        }
        override func insertText(_ string: Any, replacementRange: NSRange) {
            let value = (string as? NSAttributedString)?.string ?? (string as? String)
            unmarkText()
            self.string = ""
            if let value, window?.firstResponder === self { receiver?.type(value) }
        }
        private func deliver(_ event: NSEvent) -> Bool {
            guard window?.firstResponder === self, !hasMarkedText(), let receiver,
                  let base = DesktopInput.keyCodes.first(where: { $0.value == event.keyCode })?.key else { return false }
            let flags = event.modifierFlags
            guard let name = chord(base, command: flags.contains(.command), control: flags.contains(.control),
                                   option: flags.contains(.option), shift: flags.contains(.shift)) else { return false }
            receiver.key(name)
            return true
        }
        override func keyDown(with event: NSEvent) {
            if !deliver(event) { super.keyDown(with: event) }
        }
        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            deliver(event) || super.performKeyEquivalent(with: event)
        }
    }
}
#endif
