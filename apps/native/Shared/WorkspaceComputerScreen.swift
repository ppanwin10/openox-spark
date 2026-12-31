import SwiftUI

struct WorkspaceComputerScreen: View {
    @Environment(\.workspaceStrings) private var ui
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var width
    #endif
    let computer: ComputerModel
    let agentName: String
    let active: Bool
    let limit: CGFloat
    let activity: () -> Void
    @State private var watch: ScreenWatch?
    @State private var viewing = false
    @State private var unlocking = false
    @State private var only: Int?
    @State private var attempt = 0

    private struct Look: Equatable { let ready, viewing: Bool; let attempt: Int }

    private var session: WorkspaceSession { computer.session }
    private var showing: Bool { computer.status?.watchable == true && watch?.ending == nil }
    private var locked: Bool { watch?.status?.locked ?? (computer.status?.locked == true) }
    private var controllable: Bool { watch?.status?.accessibility ?? (computer.status?.accessibility == true) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let status = computer.status, showing {
                stage(status)
                #if os(iOS)
                if width == .compact, status.displays.count > 1 { chooser(status.displays) }
                #else
                if locked, controllable {
                    Button { unlocking = true } label: { Text(ui("Unlock from here")).padding(.horizontal, 2) }
                        .buttonStyle(PageButtonStyle()).fixedSize().accessibilityIdentifier("workspace.screen-unlock-here")
                }
                #endif
            } else {
                Text(verbatim: sentence).pageText(15, 22).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.screen-note")
                if computer.status != nil || computer.problem != nil, watch?.ending != .revoked {
                    Button(ui("Try again"), action: again).buttonStyle(PageButtonStyle(height: 32)).fixedSize().accessibilityIdentifier("workspace.computer-retry")
                }
                Color.clear.frame(height: 0)
                if let work = computer.status?.work { now(work, over: false) }
            }
        }
        .task(id: Look(ready: active && computer.status?.watchable == true, viewing: viewing, attempt: attempt)) { await look() }
        .onChange(of: active) { if !active, !viewing { leave() } }
        .onDisappear { if !viewing { leave() } }
        .workspaceScreen(isPresented: $viewing, client: computer.client, session: session, sharing: watch)
        #if os(macOS)
        .sheet(isPresented: $unlocking) { ComputerUnlock(computer: computer) { unlocking = false } }
        #endif
    }

    private func look() async {
        guard active, !viewing, computer.status?.watchable == true else { return }
        while !Task.isCancelled, watch?.ending == nil {
            if watch?.watching != true {
                let next = ScreenWatch(computer.client, session: session)
                next.start()
                watch = next
            }
            await watch?.finished()
            guard !Task.isCancelled, watch?.ending == nil else { return }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func leave() {
        watch?.close()
        watch = nil
    }

    private func again() {
        leave()
        attempt += 1
        Task { await computer.read() }
    }

    private func open(_ display: Int? = nil) {
        guard let watch, watch.watching, !viewing else { return }
        if let display = display ?? only { watch.select(display) }
        if watch.status?.agent?.state != "working" { watch.toggleControl() }
        viewing = true
    }

    private func stage(_ status: WorkspaceClient.ComputerStatus) -> some View {
        ComputerScreens(status: status, pictures: watch?.pictures ?? [:], only: only, radius: 14, limit: limit, press: open)
            .accessibilityElement().accessibilityLabel(ui("The computer’s screen")).accessibilityAddTraits(.isImage)
            .accessibilityAction { open() }.accessibilityIdentifier("workspace.computer-screen")
            .overlay(alignment: .top) {
                VStack(spacing: 6) {
                    if let line = line(status) {
                        Text(verbatim: line).pageText(13, 18, .medium).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                            .modifier(OverScreen()).allowsHitTesting(false).accessibilityIdentifier("workspace.screen-note")
                    }
                    if let work = status.work { now(work, over: true).modifier(OverScreen()) }
                }
                .padding(10)
            }
            .overlay(alignment: .bottom) {
                if controllable, !viewing {
                    Button { open() } label: {
                        Text(hint).pageText(13, 18, .semibold).lineLimit(1).foregroundStyle(.white).padding(.horizontal, 12)
                            .frame(minHeight: 30).background(.black.opacity(0.6), in: Capsule(style: .circular))
                    }
                    .buttonStyle(WorkspacePress()).reach(7).padding(12).accessibilityIdentifier("workspace.screen-watch")
                }
            }
    }

    private struct OverScreen: ViewModifier {
        func body(content: Content) -> some View {
            content.foregroundStyle(.white).padding(.horizontal, 12).padding(.vertical, 5)
                .background(.black.opacity(0.62), in: RoundedRectangle(cornerRadius: 14, style: .circular))
        }
    }

    private var hint: String {
        #if os(iOS)
        ui("Tap to control")
        #else
        ui("Click to control")
        #endif
    }

    private func line(_ status: WorkspaceClient.ComputerStatus) -> String? {
        if locked {
            #if os(macOS)
            if controllable { return ui("The computer is locked. Click the screen to type its password on its lock screen, or unlock it from here.") }
            #endif
            return ui("The computer is locked")
        }
        if status.displays.isEmpty { return ui("The computer’s display is asleep. The screen shows here when it wakes.") }
        if watch?.pictures.isEmpty != false { return ui("Connecting to the screen…") }
        return controllable ? nil : ui("To control it from here, the computer needs Accessibility permission. On the computer, open OpenOx and allow it.")
    }

    private var sentence: String {
        let closed = ui("The screen shows here once the OpenOx app is open on the computer.")
        switch watch?.ending {
        case .stopped: return ui("Stopped at the computer.")
        case .off: return ui("Screen sharing was turned off at the computer.")
        case .revoked: return ui("This device can’t connect any more.")
        case .bridge: return closed
        case nil: break
        }
        guard let status = computer.status else { return computer.problem ?? ui("Loading…") }
        if !status.enabled { return ui("Screen sharing is off on this computer. Turn it on at the computer, on its Computer page.") }
        if !status.bridge { return closed }
        if !status.screen { return ui("To show its screen, the computer needs Screen Recording permission. On the computer, open OpenOx and allow it.") }
        if status.locked, status.unlock != true { return ui("The computer is locked. Unlock it to see the screen.") }
        return ui("Update OpenOx on \(session.host.name) to see its screen here.")
    }

    private func now(_ work: WorkspaceClient.ComputerStatus.Work, over: Bool) -> some View {
        let waits = work.state == .paused && session.index?.computerTakeOver == true, chat = work.title(ui)
        let words = waits ? ui("\(agentName) is waiting for you to hand back the computer.") :
            work.state == .paused ? ui("\(agentName) is paused until you choose Continue in “\(chat)”.") : ui("\(agentName) is using it now for “\(chat)”.")
        let size: CGFloat = over ? 13 : 15, height: CGFloat = over ? 18 : 22, weight: Font.Weight = over ? .medium : .regular
        let text = Text(verbatim: words).pageText(size, height, weight).accessibilityIdentifier("workspace.computer-work")
        let link = PageLink(title: waits ? ui(LocalizedStringResource("computer.hand-back", defaultValue: "Hand back")) : ui("See activity"),
                            id: waits ? "computer-hand-back" : "computer-activity", size: size, line: height, weight: weight, color: over ? Color(light: 0x8CC4FF, dark: 0x8CC4FF) : nil,
                            accent: session.palette) {
            if waits { Task { await computer.handBack() } } else { activity() }
        }
        .disabled(computer.changing[.handBack] != nil)
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: size * 0.27) { text.fixedSize(); link }
            VStack(alignment: over ? .center : .leading, spacing: 0) { text.multilineTextAlignment(over ? .center : .leading).fixedSize(horizontal: false, vertical: true); link }
        }
        .foregroundStyle(over ? .white : Theme.workspaceSecondary)
    }

    #if os(iOS)
    private func chooser(_ displays: [WorkspaceClient.ComputerStatus.Display]) -> some View {
        HStack(spacing: 4) {
            choice(ui("All"), nil, name: ui("All"))
            ForEach(Array(displays.enumerated()), id: \.element.id) { at, display in
                choice("\(at + 1)", display.id, name: ui("Display \("\(at + 1)"), \(display.name)"))
            }
        }
        .padding(4).background(Theme.raised, in: Capsule()).frame(maxWidth: .infinity)
    }

    private func choice(_ title: String, _ display: Int?, name: String) -> some View {
        Button { only = display } label: {
            Text(verbatim: title).pageText(14, 20, only == display ? .semibold : .regular).foregroundStyle(only == display ? Theme.text : Theme.workspaceSecondary)
                .padding(.horizontal, 16).frame(minHeight: 44).background(only == display ? Theme.surface : .clear, in: Capsule()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(name).accessibilityAddTraits(only == display ? .isSelected : [])
        .accessibilityIdentifier("workspace.computer-display.\(display.map(String.init) ?? "all")")
    }
    #endif
}

#if os(macOS)
private struct ComputerUnlock: View {
    @Environment(\.workspaceStrings) private var ui
    let computer: ComputerModel
    let close: () -> Void
    @State private var password = ""
    @State private var shown = false
    @State private var sending = false
    @State private var problem: String?
    @FocusState private var typing: Bool

    private var name: String { computer.address?.host.name ?? computer.session.host.name }

    var body: some View {
        WorkspaceDialog(title: ui("Unlock \(name)"), confirm: ui("Unlock"), id: "unlock-here", accent: computer.session.palette, typing: true, busy: sending, cancel: close, perform: unlock) {
            Text(ui("OpenOx types it at the Mac’s lock screen once. It isn’t saved, and the assistant never sees it."))
                .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 6) {
                Text(ui("Mac password")).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                HStack(spacing: 4) {
                    Group {
                        if shown { TextField("", text: $password) } else { SecureField("", text: $password) }
                    }
                    .textFieldStyle(.plain).pageText(15, 22).focused($typing).autocorrectionDisabled().disabled(sending)
                    .accessibilityLabel(ui("Mac password")).accessibilityIdentifier("workspace.unlock-here-password")
                    Button { shown.toggle(); typing = true } label: {
                        Text(shown ? ui("Hide") : ui("Show")).pageText(13, 13, .semibold).padding(.horizontal, 10).frame(minHeight: 30).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).opacity(shown ? 1 : 0.8).accessibilityIdentifier("workspace.unlock-here-show")
                }
                .padding(.leading, 14).padding(.trailing, 6).frame(height: 44)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .circular))
                .overlay {
                    if typing {
                        RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Color(light: 0x2962CD, dark: 0x4591F7))
                        RoundedRectangle(cornerRadius: 15, style: .circular).inset(by: -3).strokeBorder(Color(light: 0x006CBD, dark: 0x57B4FF).opacity(0.27), lineWidth: 3)
                    }
                }
            }
            if let problem { Text(verbatim: problem).pageText(14, 20).foregroundStyle(Color(light: 0xB8422E, dark: 0xFF9B8A)).fixedSize(horizontal: false, vertical: true) }
        }
        .onAppear { typing = true }
        .interactiveDismissDisabled(sending)
    }

    private func unlock() {
        guard !sending, !password.isEmpty else { return }
        sending = true
        problem = nil
        Task {
            do {
                try await computer.client.unlockComputer(password)
                password = ""
                AppModel.shared.show(ui("Unlocked \(name)."))
                close()
            } catch {
                sending = false
                problem = ui.error(error)
            }
        }
    }
}
#endif
