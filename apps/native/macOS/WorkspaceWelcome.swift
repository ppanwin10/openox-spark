import SwiftUI

/// The first thing a new person sees: what runs where, and what stays there. Once, and never where there are chats already.
struct WorkspaceWelcome: View {
    static let seen = "OpenOxWelcomed"

    static func due(_ index: WorkspaceClient.Index) -> Bool {
        guard AppModel.nativeOnly, !UserDefaults.standard.bool(forKey: seen) else { return false }
        guard index.main == nil, index.chats.isEmpty else { UserDefaults.standard.set(true, forKey: seen); return false }
        return true
    }

    @Environment(\.workspaceStrings) private var ui
    let computer: String
    let accent: WorkspaceAppearance.Accent
    let start: () -> Void

    var body: some View {
        VStack(spacing: 28) {
            VStack(spacing: 16) {
                Text(ui("Meet your assistant")).pageText(28, 34, .semibold).accessibilityAddTraits(.isHeader)
                Text(verbatim: computer).pageText(15, 22).foregroundStyle(Theme.workspaceSecondary)
            }
            .multilineTextAlignment(.center)
            VStack(alignment: .leading, spacing: 24) {
                row("globe", ui("It works on your computer"), ui("Your assistant runs on the computer named above, with its tools, skills and settings. This app is a window into it."))
                row("host", ui("Your stuff stays there"), ui("Chats, files and what it remembers are saved on that computer. This device may keep a cached copy and downloads, and every device you pair sees the same things."))
                row("cube", ui("You pick the model"), ui("Choose a model from the services set up on that computer. An online service receives what you send it, and the same model can behave differently on another computer."))
            }
            Text(ui("It can make mistakes when acting for you, so check its work and only grant permissions you’re comfortable with."))
                .pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).multilineTextAlignment(.center)
            Button(action: start) { Text(ui("Get started")).pageText(17, 22, .medium) }.buttonStyle(PageButtonStyle(kind: .primary, height: 50, wide: true, accent: accent)).keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("workspace.welcome-start")
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 40).padding(.horizontal, 32).padding(.bottom, 28).frame(width: 560)
        .foregroundStyle(Theme.text).background(Theme.surface)
        .onDisappear { UserDefaults.standard.set(true, forKey: Self.seen) }
        .accessibilityIdentifier("workspace.welcome")
    }

    private func row(_ glyph: String, _ title: String, _ words: String) -> some View {
        HStack(alignment: .top, spacing: 16) {
            GlyphIcon(glyph, size: 24).foregroundStyle(Theme.link).frame(width: 32, height: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).pageText(17, 22, .semibold)
                Text(verbatim: words).pageText(15, 20).foregroundStyle(Theme.workspaceSecondary)
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
