import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

enum Theme {
    static let accent = Color(red: 0, green: 153 / 255, blue: 1)
    static let text = Color(light: 0x202020, dark: 0xF2F2F2)
    static let secondaryText = Color(light: 0x707070, dark: 0x96989B)
    static let surface = Color(light: 0xF4F4F4, dark: 0x272829)
    static let outline = Color(light: 0xE4E4E4, dark: 0x363738)
    static let danger = Color(red: 1, green: 59 / 255, blue: 48 / 255)
    static let allowed = Color(light: 0x17692F, dark: 0x7BE39A)

    #if os(iOS)
    static let buttonHeight: CGFloat = 50
    static let edge: CGFloat = 24
    #else
    static let buttonHeight: CGFloat = 36
    static let edge: CGFloat = 32
    static let desktopRule = Color(light: 0xE4E4E4, dark: 0x343435)
    static let desktopSelection = Color(light: 0xECECEE, dark: 0x272727)
    #endif
    static let workspaceSecondary = Color(light: 0x626365, dark: 0xB0B1B5)
    static let workspaceAccent = Color(light: 0x2559B8, dark: 0x4591F7)
    static let searchMark = Color(red: 234 / 255, green: 187 / 255, blue: 82 / 255)
    static let searchInk = Color(red: 36 / 255, green: 34 / 255, blue: 27 / 255)
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        func components(_ value: UInt32) -> (CGFloat, CGFloat, CGFloat) {
            (CGFloat((value >> 16) & 0xFF) / 255, CGFloat((value >> 8) & 0xFF) / 255, CGFloat(value & 0xFF) / 255)
        }
        let (lr, lg, lb) = components(light), (dr, dg, db) = components(dark)
        #if os(iOS)
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: dr, green: dg, blue: db, alpha: 1) : UIColor(red: lr, green: lg, blue: lb, alpha: 1) })
        #else
        self.init(nsColor: NSColor(name: nil) {
            $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(red: dr, green: dg, blue: db, alpha: 1) : NSColor(red: lr, green: lg, blue: lb, alpha: 1)
        })
        #endif
    }
}

struct PillButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive }
    var kind = Kind.primary
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: Theme.buttonHeight > 40 ? 17 : 14, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
            .padding(.horizontal, 16)
            .foregroundStyle(kind == .primary ? Color.white : kind == .destructive ? Theme.danger : Theme.text)
            .background(kind == .primary ? Theme.accent : Theme.surface, in: Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
            .contentShape(Capsule())
    }
}

struct PillFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .font(.body)
            .padding(.horizontal, 18)
            .padding(.vertical, Theme.buttonHeight > 40 ? 14 : 8)
            .frame(minHeight: Theme.buttonHeight)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.buttonHeight / 2, style: .continuous))
    }
}
