import SwiftUI
#if os(macOS)
import AppKit
#endif

/// A step that is the person's own: on a page the agent has open, on the computer itself, or its lock.
struct WorkspaceHandover: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: Int
    let prompt: String
    let kind: WorkspaceClient.Block.Kind
    @State private var picture: CGImage?
    @State private var viewing = false
    @State private var typing = false
    @State private var password: MacPassword?

    private var done: String { kind.done.flatMap { $0.isEmpty ? nil : $0 } ?? "Done" }
    private var doneLabel: String {
        switch done {
        case "Done": ui["done"]
        case "Hand back": ui["handBack"]
        case "Continue": ui["continueTask"]
        default: ui.host(done)
        }
    }
    private var words: String { ui.host(kind.prompt ?? "") }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                GlyphIcon(kind.page == WorkspaceClient.Block.Kind.unlock ? "lock" : "monitor", size: 18).foregroundStyle(Theme.workspaceSecondary)
                Text(page: title).pageText(17, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            Text(page: words).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            switch kind.page {
            case WorkspaceClient.Block.Kind.desktop?: desktop
            case WorkspaceClient.Block.Kind.unlock?: unlock
            default: page
            }
        }
        .cardFrame(turn: session.palette.fill).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.handover")
        #if os(macOS)
        .sheet(isPresented: $viewing) { viewer }
        #else
        .fullScreenCover(isPresented: $viewing) { viewer }
        #endif
        .sheet(item: $password) { MacPasswordDialog(purpose: $0, session: session) }
    }

    private var title: String {
        let said = ui.host(kind.title ?? "")
        if [WorkspaceClient.Block.Kind.desktop, WorkspaceClient.Block.Kind.unlock].contains(kind.page) { return said }
        return kind.login == true ? said.isEmpty ? ui["livePage"] : said : ui["computerYourTurn"]
    }

    private func button(_ title: String, _ id: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(page: title) }.buttonStyle(CardButtonStyle(primary: primary, accent: session.palette)).accessibilityIdentifier("workspace.\(id)")
    }
    private func finish() { Task { await session.settle(prompt, .init(promptId: prompt, answer: done)) } }
    private func cancel() { Task { await session.settle(prompt, .init(promptId: prompt, cancel: true)) } }

    @ViewBuilder private var viewer: some View {
        if let client = session.client, let page = kind.page {
            WorkspacePageViewer(client: client, session: session, page: page, handover: .init(words: words, done: done == "Done" ? ui["done"] : done) {
                await session.settle(prompt, .init(promptId: prompt, answer: done))
            })
        }
    }

    @ViewBuilder private var page: some View {
        if kind.login == true, let page = kind.page {
            VStack(spacing: 0) {
                if typing { PageSignIn(session: session, page: page, offersSaving: kind.saveLogin == true, filled: finish) }
            }
            .padding(.top, 4)
        }
        Button { viewing = true } label: {
            VStack(alignment: .leading, spacing: 0) {
                if let picture {
                    Color.clear.aspectRatio(16 / 9, contentMode: .fit).frame(maxHeight: 220).frame(maxWidth: .infinity)
                        .overlay(alignment: .top) { Image(decorative: picture, scale: 1).resizable().scaledToFill() }.clipped()
                }
                HStack(spacing: 6) {
                    GlyphIcon("globe", size: 16)
                    Text(page: ui["openPage"]).pageText(14, 21, .medium)
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
            }
            .padding(1).frame(maxWidth: .infinity, alignment: .leading).background(Theme.raised).clipShape(.corner(16))
            .overlay { RoundedRectangle(cornerRadius: 16, style: .circular).strokeBorder(Theme.frameRule).allowsHitTesting(false) }.contentShape(.corner(16))
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.open-page")
        .task(id: kind.page) { if let page = kind.page, let client = session.client { picture = try? await client.pagePicture(page) } }
        CardRow {
            button(ui[kind.login == true ? "signInMyself" : "takeOverShort"], "page-takeover", primary: !typing) { viewing = true }
            if kind.login == true, !typing { button(ui["signInForMe"], "sign-in-for-me") { CardFolding.pressed(); typing = true } }
            button(doneLabel, "page-done", action: finish)
            button(ui["cancel"], "page-cancel", action: cancel)
        }
    }

    private var desktop: some View {
        CardRow {
            if session.index?.browserDesktop == true {
                let path = session.index?.computerPath ?? "computer"
                button(ui[path == "computer" ? "computerOpen" : "desktopOpen"], "desktop-open") { session.navigate(path) }
            }
            button(doneLabel, "desktop-done", primary: true, action: finish)
            button(ui["cancel"], "desktop-cancel", action: cancel)
        }
    }

    private var unlock: some View {
        CardRow {
            if session.index?.macUnlock == true {
                button(ui["unlockFromHere"], "unlock-here", primary: true) { password = .unlock }.disabled(password == .unlock)
                if session.macPasswordSaved != true { button(ui["unlockChoiceSave"], "unlock-save") { password = .save }.disabled(password == .save) }
            }
            button(ui["stop"], "unlock-stop", action: cancel)
        }
        .task(id: session.computerRevision) { await session.checkMacPassword() }
    }
}

extension Theme {
    static let frameRule = Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3)
}

/// The Mac's password: checked and typed by the Mac itself, or kept in its own keychain. Here it is held only until it is sent.
private struct MacPasswordDialog: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let purpose: MacPassword
    let session: WorkspaceSession
    @State private var password = ""
    @State private var shown = false
    @State private var busy = false
    @State private var problem: String?

    private var computer: String { session.readiness?.computer ?? session.host.name }

    var body: some View {
        if session.client?.secured != true {
            CardDialog(title: ui["unlockInsecureTitle"], id: "unlock-insecure", accent: session.palette, close: ui["ok"]) {
                Text(page: ui[purpose == .save ? "unlockInsecureBody" : "unlockHereInsecure", ["host": computer]]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            }
        } else { form }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(page: purpose == .save ? ui["unlockSaveTitle"] : ui["unlockHereTitle", ["host": computer]]).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
            Text(page: ui[purpose == .save ? "unlockSaveBody" : "unlockHereBody"]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
            VStack(alignment: .leading, spacing: 6) {
                Text(page: ui["unlockPasswordLabel"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
                CardField(label: ui["unlockPasswordLabel"], text: $password, secret: !shown, id: "mac-password", starts: true, submit: send).privacySensitive()
                    .overlay(alignment: .trailing) {
                        Button { shown.toggle() } label: { Text(page: ui[shown ? "passwordHide" : "passwordShow"]).pageText(13, 13, .semibold).padding(.horizontal, 10).frame(height: 30).contentShape(Rectangle()) }
                            .buttonStyle(WorkspacePress()).opacity(shown ? 1 : 0.8).padding(.trailing, 6).accessibilityIdentifier("workspace.mac-password-show")
                    }
            }
            if let problem { Text(page: problem).pageText(14, 19).foregroundStyle(Theme.runDanger).accessibilityIdentifier("workspace.mac-password-problem") }
            HStack(spacing: 8) {
                if busy { CardSpinner(); Text(page: ui["dialogSubmitting"]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }
                Spacer(minLength: 0)
                Button(ui["cancel"]) { dismiss() }.buttonStyle(CardButtonStyle()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.mac-password-cancel")
                Button(ui[purpose == .save ? "unlockSaveConfirm" : "unlockHereConfirm"], action: send).buttonStyle(CardButtonStyle(primary: true, accent: session.palette)).accessibilityIdentifier("workspace.mac-password-send")
            }
        }
        .fixedSize(horizontal: false, vertical: true).padding(24).foregroundStyle(Theme.text).disabled(busy).interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.medium]).presentationBackground(Theme.surface)
        #endif
        .onDisappear { password = "" }
    }

    private func send() {
        guard !busy, let client = session.client, session.uses(client) else { return }
        busy = true
        problem = nil
        Task {
            defer { busy = false }
            do {
                let _: WorkspaceClient.Anything = try await client.write("POST", purpose == .save ? "computer/agent/unlock/password" : "computer/unlock", ["password": password])
                guard session.uses(client) else { return }
                password = ""
                if purpose == .save { session.macPasswordSaved = true }
                session.tell(words: ui[purpose == .save ? "unlockSavedToast" : "unlockHereToast", ["host": computer]])
                dismiss()
            } catch {
                let failure = error as? ComputerAPI.Failure
                problem = failure?.status == 0 ? ui["requestResultUnavailable"] : ui.host(failure?.message ?? error.localizedDescription)
            }
        }
    }
}

/// A login typed here is put into the page once. Nothing of it is kept here.
private struct PageSignIn: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let page: String
    let offersSaving: Bool
    let filled: () -> Void
    @State private var user = ""
    @State private var password = ""
    @State private var code = ""
    @State private var save = false
    @State private var asksCode = false
    @State private var status: String?
    @State private var place: String?
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let place { note(ui["signInDestination", ["host": place]]).accessibilityIdentifier("workspace.sign-in-host") }
            if asksCode { field(ui["signInCode"], $code, "code", starts: true) } else {
                field(ui["signInUser"], $user, "username", starts: true)
                field(ui["signInPassword"], $password, "password", secret: true)
                if offersSaving {
                    Toggle(isOn: $save) { Text(page: ui["signInSave"]).pageText(14, 21) }
                        #if os(macOS)
                        .toggleStyle(CardCheckbox())
                        #endif
                        .frame(minHeight: 21).accessibilityIdentifier("workspace.sign-in-save")
                }
            }
            Button(ui[asksCode ? "signInVerify" : "signIn"]) { send() }.buttonStyle(CardButtonStyle(primary: true, accent: session.palette)).disabled(busy)
                .accessibilityIdentifier("workspace.sign-in-submit")
            if let status { note(status).accessibilityIdentifier("workspace.sign-in-status") }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: session.browserRevision) { await look() }
        .onDisappear { user = ""; password = ""; code = "" }
    }

    private func note(_ text: String) -> some View {
        Text(page: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func field(_ label: String, _ text: Binding<String>, _ id: String, secret: Bool = false, starts: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(page: label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            CardField(label: label, text: text, secret: secret, id: "sign-in-\(id)", starts: starts, submit: send)
        }
    }

    private func look() async {
        guard let client = session.client else { return }
        let found = try? await client.pageHost(page)
        if session.uses(client), !Task.isCancelled { place = found }
    }

    private func send() {
        guard let client = session.client, !busy else { return }
        var entry = WorkspaceClient.SignIn(site: place)
        if asksCode { entry.code = code } else {
            entry.username = user; entry.password = password
            if offersSaving, save { entry.save = true }
        }
        guard asksCode ? !code.isEmpty : !user.isEmpty || !password.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let result = try await client.signIn(entry, page: page)
                password = ""; code = ""
                asksCode = result == "code" || asksCode && !["submitted", "none", "moved"].contains(result)
                status = switch result {
                case "submitted": ui["signInSubmittedJobs"]
                case "code": ui["signInNeedsCode"]
                case "none": ui["signInNoneJobs"]
                case "moved": ui["signInMoved"]
                default: ui["signInForm"]
                }
                if result == "submitted" { filled() }
            } catch { session.fault(error, from: client) }
            await look()
        }
    }
}

/// A page the agent has open, live, for the person to use. `handover`: what is asked of them there, and saying that it is done.
struct WorkspacePageViewer: View {
    struct Handover { let words, done: String; let finish: () async -> Bool }
    private typealias Input = WorkspaceClient.BrowserInput
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    let client: WorkspaceClient
    let session: WorkspaceSession
    let page: String
    var handover: Handover?
    @State private var chosen: String?
    @State private var shown: WorkspaceClient.LivePage?
    @State private var tabs: [WorkspaceClient.LivePage] = []
    @State private var frame: WorkspaceScreenClient.Frame?
    #if os(iOS)
    @State private var zoom: CGFloat = 1
    #endif
    @State private var keyboard = false
    @State private var text = ""
    @State private var pending: [Input] = []
    @State private var gone = false
    @State private var finishing = false
    @FocusState private var typing: Bool
    @FocusState private var focused: Bool

    private var id: String { chosen ?? page }
    private var live: Bool { frame != nil && !gone }

    var body: some View {
        VStack(spacing: 0) {
            bar
            rule
            if tabs.count > 1 { strip; rule }
            GeometryReader { proxy in
                let width = Int(proxy.size.width.rounded()), height = Int(proxy.size.height.rounded())
                stage.frame(maxWidth: .infinity, maxHeight: .infinity).task(id: "\(id)-\(width)-\(height)-\(phase == .active)") { await watch(width: width, height: height) }
            }
            .background(Theme.raised)
            if keyboard { rule; keys }
            if let handover { rule; footer(handover) }
            DialogToasts(session: session)
        }
        .foregroundStyle(Theme.text).background(Theme.surface)
        #if os(macOS)
        .frame(width: room.width, height: room.height)
        #endif
        .task(id: "\(id)-\(session.browserRevision)") { await read() }
        .task(id: pending.isEmpty) { await sendPending() }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.page-viewer")
    }

    #if os(macOS)
    private var room: CGSize {
        let window = NSApp.mainWindow?.contentView?.bounds.size ?? CGSize(width: 1_200, height: 800)
        return CGSize(width: min(1_180, window.width * 0.94), height: min(860, window.height * 0.9))
    }
    #endif

    private var rule: some View { Theme.cardRule.frame(height: 1) }

    private var bar: some View {
        HStack(spacing: 4) {
            tool("close", ui["closePage"], "close") { dismiss() }.keyboardShortcut(.cancelAction)
            VStack(alignment: .leading, spacing: 0) {
                Text(page: shown.map { $0.title.isEmpty ? $0.label : $0.title } ?? ui["livePage"]).pageText(15, 20, .semibold)
                if let shown { Text(page: shown.host).pageText(12, 18).foregroundStyle(Theme.faint) }
            }
            .lineLimit(1).padding(.horizontal, 4).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 2) {
                tool("back", ui["pageBack"], "back") { enqueue(Input(type: .back)) }.disabled(gone)
                tool("forward", ui["pageForward"], "forward") { enqueue(Input(type: .forward)) }.disabled(gone)
                tool("reload", ui["pageReload"], "reload") { enqueue(Input(type: .reload)) }.disabled(gone)
                tool("keyboard", ui["keyboard"], "keyboard") { keyboard.toggle(); typing = keyboard }.disabled(gone)
            }
        }
        .padding(.horizontal, 8).frame(height: 51)
    }

    private func tool(_ glyph: String, _ label: String, _ key: String, action: @escaping () -> Void) -> some View { ViewerTool(glyph: glyph, label: label, key: key, action: action) }

    private var strip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(tabs) { tab in
                    let active = tab.id == id, title = tab.title.isEmpty ? tab.host.isEmpty ? tab.label : tab.host : tab.title
                    Button { select(tab) } label: {
                        Text(page: title).pageText(13, 19.5, .medium).lineLimit(1).foregroundStyle(active ? Theme.text : Theme.workspaceSecondary)
                            .padding(.horizontal, 13).padding(.vertical, 7).frame(maxWidth: 220, alignment: .leading).fixedSize()
                            .background(active ? Theme.raised : .clear, in: Capsule()).overlay { Capsule().strokeBorder(Theme.frameRule) }.contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).help(title).accessibilityAddTraits(active ? .isSelected : []).accessibilityIdentifier("workspace.page-tab.\(tab.id)")
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
        .scrollIndicators(.hidden)
    }

    @ViewBuilder private var stage: some View {
        if live, let frame {
            Group {
                #if os(macOS)
                PagePicture(frame: frame) { focused = true; enqueue($0) }.accessibilityElement(children: .ignore).accessibilityLabel(ui["livePage"]).accessibilityIdentifier("workspace.browser-stage")
                #else
                ScreenSurface(frame: frame, input: true, mode: .touch, zoom: $zoom, send: pointer, mark: nil, clearMark: {}, unavailable: {}, browser: true)
                #endif
            }
                .focusable().focusEffectDisabled().focused($focused)
                .onKeyPress(phases: [.down, .repeat]) { press($0) }
                .onAppear { focused = true }
        } else {
            HStack(spacing: 10) {
                if !gone { CardSpinner() }
                Text(page: ui[gone ? "pageGone" : "connectingPage"]).pageText(15, 22.5)
            }
            .foregroundStyle(Theme.workspaceSecondary).padding(24).accessibilityIdentifier("workspace.page-status")
        }
    }

    private var keys: some View {
        HStack(spacing: 6) {
            CardField(label: ui["typeHere"], text: $text, prompt: ui["typeHere"], id: "page-text", submit: insert).focused($typing)
            Button(ui["sendText"], action: insert).buttonStyle(CardButtonStyle(primary: true, small: true, accent: session.palette)).disabled(text.isEmpty)
                .accessibilityIdentifier("workspace.page-send-text")
            tool("enter", ui["enterKey"], "enter") { enqueue(Input(type: .key, key: "Enter")) }
            tool("erase", ui["eraseKey"], "erase") { enqueue(Input(type: .key, key: "Backspace")) }
        }
        .padding(.horizontal, 10).padding(.vertical, 8).disabled(gone)
    }

    private func footer(_ handover: Handover) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(page: ui[finishing ? "dialogSubmitting" : "waitingForYou"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                Text(page: handover.words).pageText(15, 22.5)
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Button(handover.done) {
                finishing = true
                Task { if await handover.finish() { dismiss() }; finishing = false }
            }
            .buttonStyle(CardButtonStyle(primary: true, accent: session.palette)).disabled(finishing).accessibilityIdentifier("workspace.viewer-done")
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }

    private func select(_ tab: WorkspaceClient.LivePage) {
        guard tab.id != id, !gone else { return }
        frame = nil; pending = []; chosen = tab.id
    }

    private func read() async {
        guard !gone else { return }
        do {
            let (page, related) = try await client.openPages(id)
            guard !Task.isCancelled, session.uses(client) else { return }
            shown = page; tabs = related
        } catch { if (error as? ComputerAPI.Failure)?.status == 404, !Task.isCancelled { close() } }
    }

    private func close() { gone = true; frame = nil; pending = []; keyboard = false }

    private func watch(width: Int, height: Int) async {
        guard phase == .active, width > 0, height > 0 else { return }
        #if os(iOS)
        let mobile = true
        #else
        let mobile = false
        #endif
        while !Task.isCancelled, !gone, session.uses(client) {
            try? await client.watchPage(id, width: width, height: height, mobile: mobile) { next in
                guard !Task.isCancelled, !gone else { return false }
                frame = next
                return true
            }
            guard !Task.isCancelled, !gone else { return }
            await read()
            try? await Task.sleep(for: .seconds(1.5))
        }
    }

    #if os(iOS)
    private func pointer(_ motion: WorkspaceScreenClient.Input) {
        focused = true
        switch motion {
        case let .tap(x, y, _): enqueue(Input(type: .tap, x: x, y: y))
        case let .secondClick(point, _): enqueue(Input(type: .tap, x: point.x, y: point.y))
        case let .scroll(point, dx, dy, _): enqueue(Input(type: .scroll, x: point.x, y: point.y, deltaX: dx, deltaY: dy))
        case let .gesture(from, to, duration, _):
            var events = [Input.Touch(kind: "start", at: 0, points: [.init(x: from.x, y: from.y)])]
            if let to { events.append(.init(kind: "move", at: duration, points: [.init(x: to.x, y: to.y)])) }
            events.append(.init(kind: "end", at: duration, points: []))
            enqueue(Input(type: .touch, events: events, sentAt: duration))
        case .move, .key, .text, .modifiers: break
        }
    }
    #endif

    private static let keyNames: [KeyEquivalent: String] = [.return: "Enter", .delete: "Backspace", .deleteForward: "Delete", .tab: "Tab", .upArrow: "ArrowUp", .downArrow: "ArrowDown",
                                                            .leftArrow: "ArrowLeft", .rightArrow: "ArrowRight", .home: "Home", .end: "End", .pageUp: "PageUp", .pageDown: "PageDown", .space: "Space"]

    /// What is typed on the page goes to it as it is typed.
    private func press(_ press: KeyPress) -> KeyPress.Result {
        let command = press.modifiers.contains(.command) || press.modifiers.contains(.control), shift = press.modifiers.contains(.shift) ? "Shift+" : ""
        if !command, !press.modifiers.contains(.option), let name = Self.keyNames[press.key] { enqueue(Input(type: .key, key: shift + name)); return .handled }
        if command, press.key.character.lowercased() == "a" { enqueue(Input(type: .key, key: "ControlOrMeta+\(shift)a")); return .handled }
        #if os(macOS)
        if command, press.key == "v", let words = NSPasteboard.general.string(forType: .string), !words.isEmpty { enqueue(Input(type: .text, text: String(words.prefix(4_000)))); return .handled }
        #endif
        guard !command, !press.modifiers.contains(.option), !press.characters.isEmpty, press.characters.allSatisfy({ !$0.isNewline && $0.unicodeScalars.allSatisfy { $0.value >= 32 && $0.value != 127 } }) else { return .ignored }
        enqueue(Input(type: .text, text: press.characters))
        return .handled
    }

    private func insert() {
        guard !text.isEmpty else { return }
        enqueue(Input(type: .text, text: text))
        text = ""
    }

    private func enqueue(_ input: Input) {
        guard !gone else { return }
        // The first is on its way already.
        if pending.count > 1, let both = pending[pending.count - 1].joined(input) { pending[pending.count - 1] = both } else { pending.append(input) }
    }

    private func sendPending() async {
        while !Task.isCancelled, let input = pending.first {
            do { try await client.pageInput(input, page: id) }
            catch {
                if (error as? ComputerAPI.Failure)?.status == 404 { close(); return }
                session.fault(error, from: client)
            }
            if !pending.isEmpty { pending.removeFirst() }
        }
    }
}

private extension WorkspaceClient.BrowserInput {
    /// This and the next as one, where that says the same: more can happen than there is time to send.
    func joined(_ next: Self) -> Self? {
        switch (type, next.type) {
        case (.scroll, .scroll): Self(type: .scroll, x: next.x, y: next.y, deltaX: (deltaX ?? 0) + (next.deltaX ?? 0), deltaY: (deltaY ?? 0) + (next.deltaY ?? 0))
        case (.text, .text): Self(type: .text, text: (text ?? "") + (next.text ?? ""))
        case (.mouse, .mouse) where kind == "move" && next.kind == "move" && buttons == next.buttons && modifiers == next.modifiers: next
        default: nil
        }
    }
}

#if os(macOS)
/// A page's picture as large as fits, on which the mouse does what it does in a browser: it hovers, presses with each button, drags and scrolls.
struct PagePicture: View {
    let frame: WorkspaceScreenClient.Frame
    let send: (WorkspaceClient.BrowserInput) -> Void

    var body: some View {
        Image(decorative: frame.image, scale: 1).resizable().aspectRatio(contentMode: .fit).frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay { Mouse(size: CGSize(width: frame.width, height: frame.height), send: send) }
    }

    private struct Mouse: NSViewRepresentable {
        let size: CGSize
        let send: (WorkspaceClient.BrowserInput) -> Void

        func makeNSView(context: Context) -> Pad { Pad() }
        func updateNSView(_ view: Pad, context: Context) { view.size = size; view.send = send }
    }

    private final class Pad: NSView {
        var size = CGSize.zero
        var send: ((WorkspaceClient.BrowserInput) -> Void)?
        private static let names = ["left", "right", "middle"]
        private var held: Int?
        private var click = (at: -1_000.0, place: CGPoint.zero, button: -1, count: 0)

        override var isFlipped: Bool { true }

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            trackingAreas.forEach(removeTrackingArea)
            addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .activeInKeyWindow, .inVisibleRect], owner: self))
        }

        /// Where on the page that is, from 0 to 1, and how large the page is shown. `within`: a drag that leaves the picture stays at its edge.
        private func point(_ event: NSEvent, within: Bool) -> (x: Double, y: Double, scale: Double)? {
            guard size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return nil }
            let scale = min(bounds.width / size.width, bounds.height / size.height), place = convert(event.locationInWindow, from: nil)
            let x = (place.x - (bounds.width - size.width * scale) / 2) / (size.width * scale), y = (place.y - (bounds.height - size.height * scale) / 2) / (size.height * scale)
            if within { return (min(max(x, 0), 1), min(max(y, 0), 1), scale) }
            return (0...1).contains(x) && (0...1).contains(y) ? (x, y, scale) : nil
        }

        private func tell(_ kind: String, _ event: NSEvent, buttons: Int, clicks: Int) {
            guard let point = point(event, within: held != nil) else { return }
            let flags = event.modifierFlags
            let modifiers = (flags.contains(.option) ? 1 : 0) | (flags.contains(.control) ? 2 : 0) | (flags.contains(.command) ? 4 : 0) | (flags.contains(.shift) ? 8 : 0)
            send?(.init(type: .mouse, x: point.x, y: point.y, kind: kind, button: held.map { Self.names[$0] } ?? "none", buttons: buttons, clicks: clicks, modifiers: modifiers))
        }

        private func down(_ event: NSEvent, _ button: Int) {
            guard held == nil, button < 3, point(event, within: false) != nil else { return }
            let place = event.locationInWindow, again = button == click.button && event.timestamp - click.at < 0.5 && hypot(place.x - click.place.x, place.y - click.place.y) < 5
            click = (event.timestamp, place, button, again ? click.count % 3 + 1 : 1)
            held = button
            tell("down", event, buttons: 1 << button, clicks: click.count)
        }

        private func moved(_ event: NSEvent) {
            if held != nil, hypot(event.locationInWindow.x - click.place.x, event.locationInWindow.y - click.place.y) > 5 { click.at = -1_000 }
            tell("move", event, buttons: held.map { 1 << $0 } ?? 0, clicks: 0)
        }

        private func up(_ event: NSEvent, _ button: Int) {
            guard held == button else { return }
            tell("up", event, buttons: 0, clicks: click.count)
            held = nil
        }

        override func mouseDown(with event: NSEvent) { down(event, 0) }
        override func mouseUp(with event: NSEvent) { up(event, 0) }
        override func rightMouseDown(with event: NSEvent) { down(event, 1) }
        override func rightMouseUp(with event: NSEvent) { up(event, 1) }
        override func otherMouseDown(with event: NSEvent) { down(event, event.buttonNumber) }
        override func otherMouseUp(with event: NSEvent) { up(event, event.buttonNumber) }
        override func mouseMoved(with event: NSEvent) { moved(event) }
        override func mouseDragged(with event: NSEvent) { moved(event) }
        override func rightMouseDragged(with event: NSEvent) { moved(event) }
        override func otherMouseDragged(with event: NSEvent) { moved(event) }

        override func scrollWheel(with event: NSEvent) {
            guard let point = point(event, within: false) else { return }
            // A mouse's wheel counts lines, which are 40 points in the system's browser.
            let fine = event.hasPreciseScrollingDeltas, dx = fine ? event.scrollingDeltaX : event.deltaX * 40, dy = fine ? event.scrollingDeltaY : event.deltaY * 40
            guard dx != 0 || dy != 0 else { return }
            send?(.init(type: .scroll, x: point.x, y: point.y, deltaX: -dx / point.scale, deltaY: -dy / point.scale))
        }
    }
}
#endif

private struct ViewerTool: View {
    let glyph, label, key: String
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            GlyphIcon(glyph, size: 18).frame(width: 36, height: 36).background { if hovered { Circle().fill(Color.primary.opacity(0.06)) } }.contentShape(Circle())
        }
        .buttonStyle(WorkspacePress()).opacity(enabled ? 1 : 0.4).onHover { hovered = $0 }.help(label).accessibilityLabel(label).accessibilityIdentifier("workspace.viewer-\(key)")
    }
}
