import SwiftUI

struct WorkspaceNote: View {
    @Environment(\.workspaceStrings) private var ui
    let note: WorkspaceClient.Block.Kind.Note
    let session: WorkspaceSession
    /// It is the newest thing in its chat; once anything follows, a press could repeat what was done since.
    let latest: Bool
    @State private var password: MacPassword?
    @State private var renewed = false

    private var canWaitAgain: Bool { note.kind == "expired" && note.schedule != nil && latest && !renewed }
    private var locked: Bool { ["blocked", "unseen"].contains(note.kind) && note.reason == "locked" && session.index?.macUnlock == true && session.macPasswordSaved == false }

    var body: some View {
        if note.kind == "awake" {
            HStack(spacing: 6) {
                GlyphIcon("monitor", size: 14).foregroundStyle(session.palette.fill)
                Text(ui("Keeping your Mac awake while this runs.")).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4).padding(.bottom, 12).accessibilityIdentifier("workspace.awake")
        } else if let words = note.said(ui) {
            VStack(alignment: .leading, spacing: 10) {
                WorkspaceMessageText(text: words, mine: false).textSelection(.enabled).accessibilityIdentifier(note.kind == "health" ? "workspace.health" : "workspace.note.\(note.kind)")
                actions
            }
            .frame(maxWidth: 602, alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
            #if os(macOS)
            // What a reply keeps free below for its actions.
            .padding(.bottom, 28)
            #endif
            .task(id: note.reason == "locked" ? session.computerRevision : -1) { if note.reason == "locked" { await session.checkMacPassword() } }
            .sheet(item: $password) { MacPasswordSheet(purpose: $0, session: session) }
        }
    }

    @ViewBuilder private var actions: some View {
        if note.kind == "health", let id = note.id, let label = note.press(ui) {
            Button { Task { await session.pressHealth(id, ui: ui) } } label: {
                HStack(spacing: 8) {
                    if note.busy == true { ProgressView().controlSize(.small).accessibilityHidden(true) }
                    Text(verbatim: label).multilineTextAlignment(.leading)
                }
            }
            .buttonStyle(PageButtonStyle(height: 32)).disabled(session.sending || note.busy == true).accessibilityIdentifier("workspace.health-press")
        } else if latest, note.kind == "limit" || note.kind == "cutShort" {
            Button(note.kind == "limit" ? ui("Keep going") : ui("Continue")) { Task { await session.keepGoing() } }
                .buttonStyle(PageButtonStyle(kind: .primary, height: 32, accent: session.palette)).disabled(session.sending).accessibilityIdentifier("workspace.keep-going")
        } else if locked {
            HStack(spacing: 8) {
                Button(ui("Unlock from here")) { password = .unlock }.buttonStyle(PageButtonStyle(kind: .primary, height: 32, accent: session.palette)).accessibilityIdentifier("workspace.unlock-here")
                Button(ui("Save my Mac password")) { password = .save }.buttonStyle(PageButtonStyle(height: 32)).accessibilityIdentifier("workspace.unlock-save")
            }
        } else if canWaitAgain, let schedule = note.schedule {
            Button(ui("Keep waiting")) { renewed = true; Task { if await !session.waitAgain(schedule) { renewed = false } } }
                .buttonStyle(PageButtonStyle(height: 32)).disabled(session.sending).accessibilityIdentifier("workspace.keep-waiting")
        } else if note.kind == "finished", let chat = note.chat, chat > 0 { WorkspaceOpenTask(chat: chat, name: note.name ?? "", session: session) }
        #if os(macOS)
        // Decision 0300: macOS asks at the Mac whose Terminal it is.
        if note.kind == "unseen", note.reason == "hidden", let label = note.press(ui), HostAddress.isLoopback(session.host.origin) { TerminalTabsButton(label: label) }
        #endif
    }
}

/// The chat a task ran in, with all it has said there.
struct WorkspaceOpenTask: View {
    @Environment(\.workspaceStrings) private var ui
    let chat: Int
    let name: String
    let session: WorkspaceSession

    var body: some View {
        Button(ui("Open")) { session.select(chat == session.index?.main ? .main : .side(chat)) }
            .buttonStyle(PageButtonStyle(height: 32)).disabled(session.sending)
            .accessibilityLabel(ui("Open \(name)")).accessibilityIdentifier("workspace.finished-chat.\(chat)")
    }
}

enum MacPassword: String, Identifiable {
    case save, unlock
    var id: String { rawValue }
}

/// Decisions 0058 and 0059: the Mac's password goes to the Mac's own app, which checks it. Saved, it stays in that Mac's Keychain; typed to unlock once, nothing keeps it.
struct MacPasswordSheet: View {
    @Environment(\.workspaceStrings) private var ui
    let purpose: MacPassword
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var shown = false
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(purpose == .save ? ui("Save your Mac password") : ui("Unlock \(session.host.name)")).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
            Text(purpose == .save ? ui("It’s checked against this Mac’s account, kept in the Mac’s Keychain by the OpenOx app and typed only at the lock screen. The assistant never sees it.") :
                ui("OpenOx types it at the Mac’s lock screen once. It isn’t saved, and the assistant never sees it."))
                .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Group {
                    if shown { TextField(ui("Mac password"), text: $password) } else { SecureField(ui("Mac password"), text: $password) }
                }
                .textFieldStyle(.plain).font(.system(size: 14)).autocorrectionDisabled().focused($focused).onSubmit(send).privacySensitive()
                .accessibilityIdentifier("workspace.mac-password")
                Button { shown.toggle() } label: { GlyphIcon(shown ? "eyeOff" : "eye", size: 18).frame(width: 28, height: 28).contentShape(Rectangle()) }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(shown ? ui("Hide password") : ui("Show password"))
            }
            .padding(.leading, 14).padding(.trailing, 8).frame(minHeight: 44)
            .background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(focused ? Theme.link : Theme.cardRule).allowsHitTesting(false) }
            if let problem { Text(verbatim: problem).pageText(14, 20).foregroundStyle(Theme.danger).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.mac-password-problem") }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui("Cancel")) { dismiss() }.buttonStyle(PageButtonStyle()).keyboardShortcut(.cancelAction)
                Button(action: send) {
                    HStack(spacing: 8) { if busy { ProgressView().controlSize(.small) }; Text(purpose == .save ? ui("Save") : ui("Unlock")) }
                }
                .buttonStyle(PageButtonStyle(kind: .primary, accent: session.palette)).disabled(password.isEmpty || busy).accessibilityIdentifier("workspace.mac-password-send")
            }
        }
        .padding(24).disabled(busy).interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .presentationDetents([.medium]).presentationBackground(Theme.surface)
        #endif
        .onAppear { focused = true }.onDisappear { password = "" }
    }

    private func send() {
        guard !password.isEmpty, !busy else { return }
        busy = true; problem = nil
        Task {
            defer { busy = false }
            do {
                try await session.send(password: password, to: purpose)
                password = ""
                dismiss()
            } catch { problem = ui.error(error); focused = true }
        }
    }
}

extension WorkspaceSession {
    func checkMacPassword() async {
        struct Status: Decodable { struct Unlock: Decodable { let saved: Bool }; let unlock: Unlock? }
        guard current, let client, index?.macUnlock == true else { return }
        if let status: Status = try? await client.get("computer/agent"), uses(client) { macPasswordSaved = status.unlock?.saved }
    }

    func send(password: String, to purpose: MacPassword) async throws {
        guard current, let client else { throw WorkspaceClient.Issue.replaced }
        struct Reply: Decodable {}
        let _: Reply = try await client.write("POST", purpose == .save ? "computer/agent/unlock/password" : "computer/unlock", ["password": password])
        guard uses(client) else { return }
        if purpose == .save { macPasswordSaved = true }
        notice = purpose == .save ? "Saved. OpenOx unlocks \(host.name) when the assistant needs it." : "Unlocked \(host.name)."
    }
}
