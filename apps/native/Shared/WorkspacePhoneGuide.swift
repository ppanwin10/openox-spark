import SwiftUI

struct PhoneGuide: View {
    @Environment(\.workspaceStrings) private var ui
    let link: URL
    let setup: WorkspaceClient.PhoneSetup?
    let page: Bool
    let session: WorkspaceSession
    @Binding var explaining: Bool

    var body: some View {
        let route = HostAddress.isLoopback(link) ? nil : HostRoute(link)
        VStack(alignment: .leading, spacing: 10) {
            if let route {
                Text(ui("Connect your iPhone")).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary)
                VStack(alignment: .leading, spacing: 10) {
                    GuideStep(number: 1, title: ui("Get the OpenOx app"), text: ui("Install it on your iPhone from TestFlight."))
                    reach(route)
                    GuideStep(number: 3, title: ui("Scan this code in the app"), text: ui("Open OpenOx and tap Scan QR Code."))
                }
                if route == .home {
                    GuideNote(ui("This works only on the same Wi-Fi. To use OpenOx away from home, set up Tailscale."))
                    tailscale
                }
                GuideNote(page ? ui("Scanning with the Camera opens the OpenOx app, or a page that shows how to get it if it isn’t installed. Step\u{00a0}2 still applies.")
                          : ui("Scanning with the Camera opens OpenOx in Safari instead. Step\u{00a0}2 still applies."))
            } else {
                Text(ui("Your iPhone can’t reach this computer yet")).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary)
                GuideNote(ui("Set up Tailscale to use OpenOx on your iPhone anywhere, or turn on home network access to use it on the same Wi-Fi only."))
                tailscale
            }
        }
        .frame(maxWidth: 360, alignment: .leading)
    }

    private func reach(_ route: HostRoute) -> GuideStep<EmptyView> {
        switch route {
        case .tailnet:
            GuideStep(number: 2, title: ui("Turn on Tailscale"), text: ui("On your iPhone, install Tailscale, sign in with the same account as this computer, and turn it on. This works at home and away."))
        case .home:
            GuideStep(number: 2, title: ui("Join the same Wi-Fi"), text: ui("Connect your iPhone to the same Wi-Fi as this computer."))
        case .other:
            GuideStep(number: 2, title: ui("Check the address"), text: ui("Your iPhone needs to be able to open \(link.authority)."))
        }
    }

    private var tailscale: some View {
        VStack(alignment: .leading, spacing: 10) {
            PageDisclosure(title: ui("Set up Tailscale"), id: "pairing-tailscale", size: 15, open: $explaining)
                .pageText(15, 22, .semibold).foregroundStyle(session.palette.text)
            if explaining { TailscaleGuide(setup: setup, session: session) }
        }
        .padding(.top, 11).frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Theme.cardRule.frame(height: 1) }
    }
}

struct TailscaleGuide: View {
    @Environment(\.workspaceStrings) private var ui
    let setup: WorkspaceClient.PhoneSetup?
    let session: WorkspaceSession
    @State private var copied = false

    private var command: String {
        let tool = setup?.platform == "darwin" ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : "tailscale"
        return "\(tool) serve --bg \(setup?.port ?? 9876)"
    }

    var body: some View {
        let shared = setup?.route == .tailnet ? setup?.address?.authority : nil
        VStack(alignment: .leading, spacing: 10) {
            GuideNote(ui("Tailscale connects your own devices privately, at home or away."))
            if let shared {
                Text(ui("OpenOx is shared on Tailscale: \(shared)")).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if shared == nil {
                GuideStep(number: 1, title: ui("Install Tailscale on the computer running OpenOx"), text: ui("Download it from tailscale.com and sign in."))
                GuideStep(number: 2, title: ui("Share OpenOx on Tailscale"), text: ui("On that computer, open Terminal and run:")) {
                    HStack(spacing: 8) {
                        Text(verbatim: command.map(String.init).joined(separator: "\u{200B}")).fontDesign(.monospaced).pageText(12, 18)
                            .fixedSize(horizontal: false, vertical: true).accessibilityLabel(command)
                            .padding(.horizontal, 10).padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.text.opacity(0.07), in: RoundedRectangle(cornerRadius: 8)).accessibilityIdentifier("workspace.tailscale-command")
                        Button(copied ? ui("Copied") : ui("Copy")) { session.copyMessage(command); copied = true }
                            .buttonStyle(PageButtonStyle(back: Theme.text.opacity(0.07))).fixedSize().accessibilityIdentifier("workspace.tailscale-copy")
                    }
                    .padding(.vertical, 6)
                    GuideText(ui("If it asks you to turn on HTTPS, follow its link once. OpenOx finds the address by itself."))
                }
            }
            GuideStep(number: shared == nil ? 3 : 1, title: ui("Install Tailscale on your iPhone"),
                      text: ui("Get it from the App Store, sign in with the same account, and turn it on."))
            GuideStep(number: shared == nil ? 4 : 2, title: ui("Pair your iPhone"), text: ui("Make a new pairing QR code and scan it with the OpenOx app."))
            GuideNote(ui("Tailscale is a separate service with its own account. OpenOx doesn’t run it or change its settings."))
        }
    }
}

private struct GuideStep<Extra: View>: View {
    let number: Int
    let title, text: String
    @ViewBuilder var extra: () -> Extra

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(verbatim: "\(number)").pageText(13, 13, .semibold).frame(width: 24, height: 24)
                .background(Theme.text.opacity(0.09), in: Circle()).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: title).pageText(15, 20, .semibold).fixedSize(horizontal: false, vertical: true).padding(.bottom, 2)
                GuideText(text)
                extra()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .contain)
    }
}

extension GuideStep where Extra == EmptyView {
    init(number: Int, title: String, text: String) { self.init(number: number, title: title, text: text) { EmptyView() } }
}

private struct GuideText: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(verbatim: words.keepingWords).pageText(14, 19).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(words)
    }
}

private struct GuideNote: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(verbatim: words.keepingWords).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(words)
    }
}

private extension String {
    var keepingWords: String {
        var kept = "", last: (space: Bool, wide: Bool)?
        for character in self {
            let next = (space: character == " ", wide: character.unicodeScalars.first.map { (0x2018...0x201D).contains($0.value) || $0.value >= 0x3000 } == true)
            if let last, !last.space, !next.space, last.wide || next.wide { kept.append("\u{2060}") }
            kept.append(character)
            last = next
        }
        return kept
    }
}

extension URL {
    /// Its computer and port, as an address names them.
    var authority: String { (host(percentEncoded: false) ?? "") + (port.map { ":\($0)" } ?? "") }
}
