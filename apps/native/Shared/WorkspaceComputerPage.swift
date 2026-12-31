import SwiftUI

struct ComputerCard<Action: View, Content: View>: View {
    let glyph, title: String
    var chip: ComputerChip?
    @ViewBuilder var action: () -> Action
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: ComputerMeasure.gap) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { heading; Spacer(minLength: 0); action() }
                VStack(alignment: .leading, spacing: 10) { heading; action() }
            }
            content()
        }
        .modifier(ComputerSurface())
    }

    private var heading: some View {
        HStack(spacing: 12) {
            GlyphIcon(glyph, size: 20).foregroundStyle(Theme.text)
                .frame(width: 40, height: 40).background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .circular))
            HStack(spacing: 10) {
                Text(verbatim: title).pageText(17, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                chip
            }
        }
    }
}

private enum ComputerMeasure {
    #if os(iOS)
    static let gap: CGFloat = 12, padding: CGFloat = 16, radius: CGFloat = 20
    #else
    static let gap: CGFloat = 14, padding: CGFloat = 20, radius: CGFloat = 24
    #endif
}

struct ComputerSurface: ViewModifier {
    var inset: CGFloat?
    func body(content: Content) -> some View {
        content.padding(.horizontal, ComputerMeasure.padding).padding(.vertical, inset ?? ComputerMeasure.padding).frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: ComputerMeasure.radius, style: .circular))
    }
}

struct ComputerChip: View {
    enum Tone { case on, off, attention }
    let text: String
    let tone: Tone

    var body: some View {
        Text(verbatim: text).pageText(12, 16, .semibold).foregroundStyle(tone.ink).lineLimit(1).fixedSize()
            .padding(.horizontal, 9).frame(minHeight: 22).background(tone.fill, in: Capsule(style: .circular))
    }
}

extension ComputerChip.Tone {
    var fill: Color {
        switch self {
        case .on: Color(light: 0xDCF5E3, dark: 0x183A24)
        case .off: Theme.raised
        case .attention: Color(light: 0xFFEFD2, dark: 0x3E2E10)
        }
    }
    var ink: Color {
        switch self {
        case .on: Theme.allowed
        case .off: Theme.workspaceSecondary
        case .attention: Color(light: 0x8A5300, dark: 0xFFC46B)
        }
    }
}

struct ComputerCheck<Detail: View, Control: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    let ok: Bool
    @ViewBuilder var detail: () -> Detail
    @ViewBuilder var control: () -> Control

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(verbatim: ok ? "✓" : "!").font(.system(size: 12, weight: .bold)).foregroundStyle(tone.ink)
                    .frame(width: 22, height: 22).background(tone.fill, in: Circle()).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).pageText(15, 20).fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel(ok ? "\(title), \(ui(LocalizedStringResource("computer.passes", defaultValue: "Done")))" : title)
                    detail()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                control()
            }
            .padding(.vertical, 10).frame(minHeight: 47)
            Theme.cardRule.frame(height: 1)
        }
        .accessibilityElement(children: .contain)
    }

    private var tone: ComputerChip.Tone { ok ? .on : .attention }
}

struct WorkspaceComputerPage: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.displayScale) private var scale
    @Environment(\.accessibilityReduceMotion) private var reduced
    #if os(iOS)
    @Environment(\.scenePhase) private var phase
    #else
    @State private var shown = true
    #endif
    let activity: () -> Void
    @State private var computer: ComputerModel
    @State private var room: CGSize?
    @State private var height: CGFloat = 800
    @State private var details = false
    @State private var advanced = false
    @State private var pairing = false
    @State private var review: Review?

    private enum Review: Identifiable {
        case sharing(Bool), agent(Bool), revoke(WorkspaceClient.DeviceList.Device), tailscale
        var id: String {
            switch self {
            case .sharing: "sharing"
            case .agent: "agent"
            case .revoke(let device): device.id
            case .tailscale: "tailscale"
            }
        }
    }

    init(client: WorkspaceClient, session: WorkspaceSession, activity: @escaping () -> Void) {
        self.activity = activity
        _computer = State(initialValue: ComputerModel(client, session: session))
    }

    private var session: WorkspaceSession { computer.session }
    private var accent: WorkspaceAppearance.Accent { session.palette }
    private var here: Bool { session.host.kind == .thisMac }
    private var active: Bool {
        #if os(iOS)
        phase == .active
        #else
        shown
        #endif
    }

    var body: some View {
        ScrollViewReader { page in
            WorkspacePageColumn(title: ui("Computer"), width: 860) {} content: {
                if session.index?.simpleComputerPage != true {
                    overview
                } else {
                    compact(page)
                }
            }
        }
        .fullWidthPunctuation()
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        #if os(macOS)
        .background { WindowSight(shown: $shown) }
        #endif
        .task(id: active) { if active { await computer.follow() } }
        .task(id: active) { if active { await computer.readAddress() } }
        .task(id: "\(active):\(session.reload):\(session.computerRevision)") {
            guard active else { return }
            await computer.readAgent()
            await computer.read()
        }
        .task(id: "\(active):\(session.reload)") { if active { await computer.followDevices() } }
        .task(id: request) { await computer.preview(request) }
        .sheet(item: $review) { sheet($0) }
        .workspacePairing(isPresented: $pairing, client: computer.client, session: session)
        .onChange(of: session.wantsPairing, initial: true) { _, asked in
            guard asked else { return }
            session.wantsPairing = false
            pairing = true
        }
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let address = computer.address {
                ComputerCard(glyph: "laptop", title: address.host.name, chip: ComputerChip(text: ui[here ? "computerRunning" : "computerConnected"], tone: .on)) {
                    EmptyView()
                } content: {
                    lead(here ? ui["computerHereLead"] : ui["computerThereLead", ["name": address.host.name]])
                    Theme.cardRule.frame(height: 1)
                    access(address.phone, label: ui["computerPhoneAccess"])
                    if let status = computer.status, awakeStandsAlone(status) {
                        Theme.cardRule.frame(height: 1)
                        awake(status)
                    }
                }
                .accessibilityIdentifier("workspace.computer-host")
            }
            if let ready = computer.status?.readiness { away(ready) }
            if session.index?.browserDesktop == true {
                if here { sharing }
                else { WorkspaceComputerScreen(computer: computer, agentName: agentName, active: active, limit: max(height - 108, 240), activity: activity) }
            }
            if let status = computer.status, let use = computer.agent { agent(status, enabled: use.enabled) }
            if let list = computer.devices { devices(list) }
        }
        .padding(.top, 16)
    }

    private func compact(_ page: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: ComputerMeasure.gap) {
            Text(verbatim: subtitle).pageText(15, 22).foregroundStyle(Theme.workspaceSecondary)
                .fixedSize(horizontal: false, vertical: true).padding(.bottom, 2).accessibilityIdentifier("workspace.computer-subtitle")
            if here { switches } else {
                glance {
                    advanced = true
                    Task {
                        try? await Task.sleep(for: .milliseconds(50))
                        withAnimation(reduced ? nil : .easeInOut(duration: 0.3)) { page.scrollTo("away", anchor: .top) }
                    }
                }
            }
            if computer.status != nil { more }
        }
        .padding(.top, 6).padding(.bottom, -14)
    }

    private var subtitle: String {
        if here { return ui("\(agentName) works on this Mac.") }
        #if os(iOS)
        return ui("The computer \(agentName) uses. Tap the screen to control it.")
        #else
        return ui("The computer \(agentName) uses. Click the screen to control it.")
        #endif
    }

    @ViewBuilder private var switches: some View {
        if session.index?.browserDesktop == true { sharing }
        if let status = computer.status {
            if let use = computer.agent { agent(status, enabled: use.enabled) }
            if let ready = status.readiness { away(ready) }
            if awakeStandsAlone(status) { awake(status).frame(minHeight: 52).modifier(ComputerSurface(inset: 16)) }
        }
    }

    @ViewBuilder private func glance(fix: @escaping () -> Void) -> some View {
        if session.index?.browserDesktop == true {
            WorkspaceComputerScreen(computer: computer, agentName: agentName, active: active, limit: max(height - 108, 240), activity: activity)
        }
        let label = computer.status?.readiness?.label, outlook = label.flatMap(outlook)
        if outlook != nil || notice != nil {
            VStack(spacing: 10) {
                if let outlook { awayLine(outlook, fine: label == .alwaysOn, fix: fix) }
                if let notice { callout(notice).accessibilityIdentifier("workspace.computer-agent-notice") } else { Color.clear.frame(height: 0) }
            }
        }
    }

    private func outlook(_ label: WorkspaceClient.Readiness.Label) -> String? {
        switch label {
        case .alwaysOn: ui("\(agentName) keeps working while you’re away.")
        case .pauses: ui("\(agentName) pauses when the computer sleeps.")
        case .wontRestart: ui("\(agentName) stops if the computer restarts.")
        case .notChecked: nil
        }
    }

    private func awayLine(_ words: String, fine: Bool, fix: @escaping () -> Void) -> some View {
        HStack(alignment: .top, spacing: 8) {
            GlyphIcon(fine ? "check" : "warning", size: 16).foregroundStyle(fine ? Color(light: 0x1F8A4C, dark: 0x4CC37E) : Color(light: 0xB25E00, dark: 0xF2A541)).padding(.top, 3)
            let text = line(words).accessibilityIdentifier("workspace.computer-away")
            if fine { text } else {
                let link = PageLink(title: ui("How to fix"), id: "computer-away-fix", size: 15, line: 22, accent: accent, action: fix)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { text.fixedSize(); link }
                    VStack(alignment: .leading, spacing: 6) { text; link }
                }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .circular))
    }

    private var notice: String? {
        guard let status = computer.status, let use = computer.agent else { return nil }
        if !use.enabled { return ui("\(agentName) can’t use this computer right now: “Let OpenOx use this Mac” is off. Turn it on at the computer, on its Computer page.") }
        if !status.bridge { return ui("\(agentName) can’t use this computer until the OpenOx app is open on it.") }
        if !status.accessibility { return ui("\(agentName) can’t click or type on this computer yet: it needs Accessibility permission. On the computer, open OpenOx and allow it.") }
        if !status.screen { return ui("\(agentName) can’t see this computer’s screen yet: it needs Screen Recording permission. On the computer, open OpenOx and allow it.") }
        return nil
    }

    private var agentName: String {
        let name = session.index?.agentName ?? ""
        return name.isEmpty ? "OpenOx" : name
    }

    private var request: CGSize? {
        guard here, active, computer.status?.previews == true else { return nil }
        return room.map { CGSize(width: max($0.width, 320) * min(scale, 2), height: max($0.height, 240) * min(scale, 2)) }
    }

    private func lead(_ words: String) -> some View {
        Text(verbatim: words).pageText(15, 22).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func line(_ words: String) -> some View {
        Text(verbatim: words).pageText(15, 22).fixedSize(horizontal: false, vertical: true)
    }

    private func power(_ on: Bool, id: String, control: ComputerModel.Control, _ next: Review) -> some View {
        Button(on ? ui("Turn off") : ui(LocalizedStringResource("computer.turn-on", defaultValue: "Turn on"))) { review = next }
            .buttonStyle(PageButtonStyle(kind: on ? .secondary : .primary, height: 32, accent: accent)).fixedSize()
            .disabled(computer.changing[control] != nil).accessibilityIdentifier("workspace.\(id)")
    }

    private func chip(_ on: Bool, _ status: WorkspaceClient.ComputerStatus) -> ComputerChip {
        if !on { return ComputerChip(text: ui(LocalizedStringResource("computer.off", defaultValue: "Off")), tone: .off) }
        if !status.bridge { return ComputerChip(text: ui("Needs the Mac app"), tone: .attention) }
        if !status.allowed { return ComputerChip(text: ui("Needs permission"), tone: .attention) }
        return ComputerChip(text: ui(LocalizedStringResource("computer.on", defaultValue: "On")), tone: .on)
    }

    private func callout(_ words: String, settings id: String? = nil) -> some View {
        HStack(spacing: 12) {
            HStack(alignment: .top, spacing: 8) {
                GlyphIcon("warning", size: 16).foregroundStyle(Color(light: 0xB26A00, dark: 0xFFB340)).padding(.top, 2)
                Text(verbatim: words).pageText(14, 20).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let id {
                Button(ui("Open System Settings")) { Task { await computer.askPermissions() } }
                    .buttonStyle(PageButtonStyle(height: 32)).fixedSize().accessibilityIdentifier("workspace.\(id)")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Color(light: 0xFFF4E0, dark: 0x33291A), in: RoundedRectangle(cornerRadius: 14, style: .circular))
    }

    private var sharing: some View {
        let status = computer.status
        return ComputerCard(glyph: "monitor", title: ui("Screen sharing"), chip: status.map { chip($0.enabled, $0) }) {
            if let status { power(status.enabled, id: "computer-sharing", control: .sharing, .sharing(!status.enabled)) }
            else if computer.problem != nil {
                Button(ui("Try again")) { Task { await computer.read() } }.buttonStyle(PageButtonStyle(height: 32)).fixedSize()
                    .accessibilityIdentifier("workspace.computer-retry")
            }
        } content: {
            VStack(alignment: .leading, spacing: 12) {
                if let status {
                    lead(ui("Let your paired devices see and control this Mac’s screens."))
                    if status.enabled { shared(status) }
                } else { line(computer.problem ?? ui("Loading…")) }
            }
            .padding(.bottom, 12)
        }
    }

    @ViewBuilder private func shared(_ status: WorkspaceClient.ComputerStatus) -> some View {
        if !status.bridge { callout(ui("Open the OpenOx app on this Mac so your devices can connect.")) }
        else {
            if !status.allowed {
                callout(status.screen ? ui("Allow Accessibility for OpenOx in System Settings so your devices can control this Mac.") :
                            status.accessibility ? ui("Allow Screen Recording for OpenOx in System Settings so your devices can see this Mac.") :
                            ui("Allow Screen Recording and Accessibility for OpenOx in System Settings."), settings: "computer-sharing-permissions")
            }
            line(status.watchers.isEmpty ? ui("No device is connected.") : ui("Controlled from \(status.watchers.joined(separator: ", "))"))
                .accessibilityIdentifier("workspace.computer-watchers")
            VStack(alignment: .leading, spacing: 8) {
                Text(ui("Preview of your screens")).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                if status.previews {
                    ComputerScreens(status: status, pictures: computer.pictures).accessibilityHidden(true)
                        .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
                            if room.map({ abs(size.width - $0.width) > $0.width * 0.2 || abs(size.height - $0.height) > $0.height * 0.2 }) != false { room = size }
                        }
                } else {
                    Text(!status.screen ? ui("Your screens appear here once Screen Recording is allowed.") :
                            status.locked ? ui("This Mac is locked. Your screens appear here when it’s unlocked.") :
                            ui("The display is asleep. Your screens appear here when it wakes."))
                        .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.computer-preview-note")
                }
            }
        }
    }

    private func agent(_ status: WorkspaceClient.ComputerStatus, enabled: Bool) -> some View {
        ComputerCard(glyph: "spark", title: ui("Let OpenOx use this Mac"), chip: chip(enabled, status)) {
            power(enabled, id: "computer-agent", control: .agent, .agent(!enabled))
        } content: {
            lead(ui("In chats you start, the assistant can open apps, click and type on this Mac. It asks before sending, paying or deleting."))
            if enabled && !status.bridge { callout(ui("Open the OpenOx app on this Mac so the assistant can use it.")) }
            else if enabled && !status.allowed {
                callout(status.screen ? ui("Allow Accessibility for OpenOx in System Settings so the assistant can click and type.") :
                            status.accessibility ? ui("Allow Screen Recording for OpenOx in System Settings so the assistant can see the screen.") :
                            ui("Allow Screen Recording and Accessibility for OpenOx in System Settings."), settings: "computer-agent-permissions")
            }
            if let work = status.work {
                let chat = work.title(ui)
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(work.state == .paused ? ui("OpenOx is paused until you choose Continue in “\(chat)”.") : ui("OpenOx is using this Mac for “\(chat)”."))
                        .pageText(14, 20).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.computer-work")
                    PageLink(title: ui("Activity"), id: "computer-activity", size: 14, line: 20, accent: accent, action: activity)
                }
                .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .circular))
            }
        }
    }

    private func away(_ ready: WorkspaceClient.Readiness) -> some View {
        ComputerCard(glyph: "clock", title: ui("While you’re away"), chip: ready.chip(ui)) {} content: {
            if let reason = ready.line(ui, here: here) { line(reason).accessibilityIdentifier("workspace.computer-away") }
            if !ready.rows.isEmpty {
                VStack(spacing: 0) {
                    Theme.cardRule.frame(height: 1)
                    ForEach(ready.rows) { check($0, in: ready) }
                }
                VStack(alignment: .leading, spacing: 8) {
                    PageDisclosure(title: ui("Details"), id: "computer-details", size: 13, open: $details).pageText(13, 18, .medium)
                    if details {
                        note(ui("After a restart, OpenOx starts once you log in. With FileVault on, the Mac waits for your password first."))
                        if ready.kind == .desktop {
                            note(ui("To start again after a power cut, turn on Start up automatically after a power failure in System Settings › Energy."))
                        }
                    }
                }
            }
        }
    }

    private func note(_ words: String) -> some View {
        Text(verbatim: words).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func check(_ row: WorkspaceClient.Readiness.Check, in ready: WorkspaceClient.Readiness) -> some View {
        let title = row.id.title(ui)
        return ComputerCheck(title: title, ok: row.ok) {
            switch row.id {
            case .login where !here: if !row.ok { note(loginElsewhere(row, on: ready.computer)) }
            case .login where row.approval == true:
                let words = ui("macOS needs your OK: open System Settings › General › Login Items and turn on OpenOx.")
                let link = PageLink(title: ui("Open System Settings"), id: "computer-login-settings", size: 13, line: 18, accent: accent) {
                    Task { await computer.openLoginSettings() }
                }
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 4) { note(words).fixedSize(); link }
                    VStack(alignment: .leading, spacing: 0) { note(words); link }
                }
            case .power where !row.ok: note(ui("Plug in your Mac."))
            case .awake where !row.ok && ready.keepAwake: note(ui("Keeping it awake hasn’t taken effect yet."))
            case .lid where !row.ok:
                note(ui("Keep the lid open, or connect a display, keyboard and mouse. Otherwise closing the lid puts it to sleep."))
            case .away where !row.ok:
                PageLink(title: ui("Set up Tailscale"), id: "computer-tailscale", size: 13, line: 18, accent: accent) { review = .tailscale }
            default: EmptyView()
            }
        } control: {
            switch row.id {
            case .login where here: toggle(title, .login, on: row.ok, set: computer.openAtLogin).frame(height: 29.2, alignment: .top)
            case .awake: toggle(title, .awake, on: ready.keepAwake, set: computer.keepAwake).frame(height: 29.2, alignment: .top)
            default: EmptyView()
            }
        }
        .accessibilityIdentifier("workspace.computer-check.\(row.id.rawValue)")
    }

    private func loginElsewhere(_ row: WorkspaceClient.Readiness.Check, on computer: String) -> String {
        ui.spaced(row.approval == true ? ui("On \(computer), open System Settings › General › Login Items and turn on OpenOx.") :
                    ui("Turn it on in the OpenOx app on \(computer), on its Computer tab."))
    }

    private func toggle(_ title: String, _ control: ComputerModel.Control, on: Bool, set: @escaping (Bool) async -> Void) -> some View {
        Toggle(title, isOn: Binding(get: { computer.changing[control] ?? on }, set: { next in Task { await set(next) } }))
            .toggleStyle(ComputerSwitch(accent: accent)).allowsHitTesting(computer.changing[control] == nil).accessibilityLabel(title)
            .accessibilityIdentifier("workspace.computer-\(control == .login ? "login" : "awake")")
    }

    private func awakeStandsAlone(_ status: WorkspaceClient.ComputerStatus) -> Bool {
        guard let on = status.keepAwake, status.readiness?.rows.contains(where: { $0.id == .awake }) != true else { return false }
        return status.bridge || on
    }

    private func awake(_ status: WorkspaceClient.ComputerStatus) -> some View {
        let title = ui("Keep your Mac awake while it’s plugged in")
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).pageText(15, 20).fixedSize(horizontal: false, vertical: true)
                note(ui("So OpenOx keeps working while you’re away. A closed lid still puts a MacBook to sleep unless it’s connected to an external display."))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            toggle(title, .awake, on: status.keepAwake == true, set: computer.keepAwake)
        }
    }

    private var more: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { withAnimation(reduced ? nil : .easeInOut(duration: 0.16)) { advanced.toggle() } } label: {
                HStack(spacing: 6) {
                    Text(ui("Advanced")).pageText(15, 22, .semibold)
                    GlyphIcon("chevron", size: 16).rotationEffect(.degrees(advanced ? 90 : 0))
                }
                .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 2).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(advanced ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.computer-advanced")
            if advanced {
                VStack(spacing: 16) {
                    if let address = computer.address { about(address) }
                    if !here, let ready = computer.status?.readiness { away(ready).id("away") }
                    if let list = computer.devices { devices(list) }
                }
                .transition(.identity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 7)
        .overlay(alignment: .top) { Theme.cardRule.frame(height: 1) }.padding(.top, 6)
    }

    private func about(_ value: WorkspaceClient.ComputerAddress) -> some View {
        let slept = computer.status?.power?.lastSleep.flatMap { $0.recent ? $0 : nil }
        return VStack(alignment: .leading, spacing: ComputerMeasure.gap) {
            VStack(alignment: .leading, spacing: 2) {
                Text(here ? ui("This Mac") : ui("Computer name")).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary)
                Text(verbatim: value.host.name).pageText(17, 22, .semibold).fixedSize(horizontal: false, vertical: true)
                lead(here ? ui("OpenOx runs on this Mac. Your chats, files and memory are kept here.") : ui("Your chats, files and memory are kept on it."))
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.computer-host")
            Theme.cardRule.frame(height: 1)
            access(value.phone)
            if let slept { hint(slept.sentence(ui)).accessibilityIdentifier("workspace.computer-last-sleep") }
            if !here, let status = computer.status, awakeStandsAlone(status) {
                Theme.cardRule.frame(height: 1)
                awake(status)
            }
        }
        .modifier(ComputerSurface())
    }

    private func access(_ phone: WorkspaceClient.PhoneSetup?, label: String? = nil) -> some View {
        #if os(iOS)
        let layout = AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
        #else
        let layout = AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 16))
        #endif
        return layout {
            hint(label ?? (here ? ui("Address phones use") : ui("Address this device uses"))).fixedSize()
            VStack(alignment: .leading, spacing: 4) {
                if let address = phone?.address {
                    HStack(spacing: 10) {
                        Text(verbatim: address.authority).fontDesign(.monospaced).pageText(14, 20).textSelection(.enabled).accessibilityIdentifier("workspace.computer-address")
                        Button(ui("Copy")) { session.copyMessage(address.absoluteString); AppModel.shared.show(ui("Copied")) }
                            .buttonStyle(PageButtonStyle(height: 32)).fixedSize().accessibilityIdentifier("workspace.computer-copy-address")
                    }
                }
                switch phone?.route {
                case .tailnet: hint(ui("Works anywhere on your Tailscale network."))
                case .other: EmptyView()
                case .home, nil:
                    let words = hint(ui("Same Wi-Fi only until Tailscale is set up"))
                    let link = PageLink(title: ui("How it works"), id: "computer-address-help", size: 14, line: 20, accent: accent) { review = .tailscale }
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 10) { words.fixedSize(); link }
                        VStack(alignment: .leading, spacing: 2) { words; link }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func hint(_ words: String) -> some View {
        Text(verbatim: words).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func devices(_ list: WorkspaceClient.DeviceList) -> some View {
        let rows = list.devices.filter { $0.kind == .local } + list.devices.filter { $0.kind != .local }
        return ComputerCard(glyph: "devices", title: ui("Devices with access"), chip: ComputerChip(text: "\(rows.count)", tone: .off)) {
            Button { pairing = true } label: {
                HStack(spacing: 6) { GlyphIcon("plus", size: 16); Text(ui("Pair a new device")) }
            }
            .buttonStyle(PageButtonStyle(height: 32)).fixedSize().disabled(pairing).accessibilityIdentifier("workspace.computer-pair")
        } content: {
            TimelineView(.everyMinute) { clock in
                VStack(spacing: 0) {
                    ForEach(rows) { device in
                        row(device, current: device.id == list.current, now: clock.date)
                            .overlay(alignment: .top) { if device.id != rows.first?.id { Theme.cardRule.frame(height: 1).padding(.leading, 44) } }
                    }
                }
            }
            .padding(.vertical, -4)
        }
    }

    private func row(_ device: WorkspaceClient.DeviceList.Device, current: Bool, now: Date) -> some View {
        HStack(spacing: 12) {
            GlyphIcon(device.kind == .local ? "monitor" : device.kind == .cli ? "key" : "devices", size: 16).foregroundStyle(Theme.workspaceSecondary)
                .frame(width: 32, height: 36).background(Theme.raised, in: RoundedRectangle(cornerRadius: 8, style: .circular))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(verbatim: device.kind == .local ? ui("This Mac (Host)") : device.name).pageText(15, 20).lineLimit(1)
                    if current {
                        Text(ui(LocalizedStringResource("computer.this-device", defaultValue: "This device"))).pageText(12, 16, .semibold)
                            .foregroundStyle(Theme.workspaceSecondary).fixedSize().padding(.horizontal, 8).frame(height: 20).background(Theme.raised, in: Capsule(style: .circular))
                    }
                }
                Text(verbatim: device.use(ui, now: now)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
            if device.kind != .local {
                Button(ui("Revoke")) { review = .revoke(device) }.buttonStyle(PageButtonStyle(height: 32)).fixedSize()
                    .disabled(computer.changing[.device(device.id)] != nil).accessibilityLabel("\(ui("Revoke")): \(device.name)")
                    .accessibilityIdentifier("workspace.computer-revoke.\(device.id)")
            }
        }
        .padding(.vertical, 12).privacySensitive()
    }

    @ViewBuilder private func sheet(_ review: Review) -> some View {
        switch review {
        case .sharing(let on):
            question(on ? ui("Turn on remote control?") : ui("Turn off remote control?"), on ?
                ui("Every device paired with this Host will be able to see all of this Mac’s screens and use its mouse and keyboard. This Mac shows when it’s being controlled, and you can stop it at any time. Next, allow Screen Recording and Accessibility for OpenOx in System Settings. macOS may later ask you to confirm Screen Recording again; choose Allow.") :
                ui("Any device watching or controlling this Mac is disconnected."), on: on) { await computer.share(on) }
        case .agent(let on):
            question(on ? ui("Let OpenOx use this Mac?") : ui("Stop letting OpenOx use this Mac?"), on ?
                ui("In chats you start, the assistant can open apps, click and type on this Mac, with the same rules as the browser: it asks before steps like sending, paying or deleting, and leaves passwords and codes to you. While it works on a task, the chat’s model provider sees screenshots and an outline of the screen. Nothing is sent outside a task. This Mac shows when OpenOx is using it, and you can stop it there. OpenOx needs Screen Recording and Accessibility permission.") :
                ui("Anything the assistant is doing on this Mac stops, and it can’t use the Mac’s apps until you turn this on again."), on: on) { await computer.useAgent(on) }
        case .revoke(let device):
            question(ui("Revoke “\(device.name)”?"), device.id == computer.devices?.current ?
                ui("This device is signed out now and needs a new pairing code to connect again.") :
                ui("It’s signed out and needs a new pairing code to connect again. Nothing on the Host is deleted."),
                     confirm: ui("Revoke"), on: false) { await computer.revoke(device) }
        case .tailscale:
            WorkspaceDialog(title: ui("Set up Tailscale"), confirm: ui("OK"), id: "tailscale", accent: accent, perform: { self.review = nil }) {
                TailscaleGuide(setup: computer.address?.phone, session: session)
            }
        }
    }

    private func question(_ title: String, _ message: String, confirm: String? = nil, on: Bool, perform: @escaping () async -> Void) -> some View {
        let verb = confirm ?? (on ? ui(LocalizedStringResource("computer.turn-on", defaultValue: "Turn on")) : ui("Turn off"))
        return WorkspaceDialog(title: title, confirm: verb, id: "computer", destructive: !on, accent: accent, cancel: { review = nil }, perform: {
            review = nil
            Task { await perform() }
        }) { hint(message) }
    }
}

private struct ComputerSwitch: ToggleStyle {
    let accent: WorkspaceAppearance.Accent
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.colorScheme) private var scheme

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            Capsule(style: .circular).fill(configuration.isOn ? accent.fill : Color(light: 0x787880, dark: 0x787880).opacity(scheme == .dark ? 0.32 : 0.16)).frame(width: 40, height: 24)
                .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                    Circle().fill(.white).frame(width: 20, height: 20).shadow(color: .black.opacity(0.25), radius: 1.5, y: 1).padding(2)
                }
                .animation(reduced ? nil : .easeInOut(duration: 0.2), value: configuration.isOn).padding(8).contentShape(Rectangle())
        }
        .buttonStyle(.plain).padding(-8)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch) }
    }
}

struct ComputerScreens: View {
    let status: WorkspaceClient.ComputerStatus
    let pictures: [Int: WorkspaceScreenClient.Frame]
    var only: Int?
    var radius: CGFloat = 12
    var limit: CGFloat = 420
    var press: ((Int?) -> Void)?

    private var displays: [WorkspaceClient.ComputerStatus.Display] {
        let chosen = status.displays.filter { $0.id == only }
        return chosen.isEmpty ? status.displays : chosen
    }

    var body: some View {
        let shown = displays, many = shown.count > 1, whole = shown.count == status.displays.count ? status.arrangement : shown[0].frame
        ScreenBox(aspect: whole.width / whole.height, limit: limit) {
            GeometryReader { proxy in
                let fit = min(proxy.size.width / whole.width, proxy.size.height / whole.height)
                ZStack {
                    Color(light: 0x1F1F1F, dark: 0x0E0E0E).contentShape(Rectangle()).onTapGesture { press?(nil) }
                    ForEach(shown) { display in
                        let frame = many ? display.frame : whole
                        if let picture = pictures[display.id] {
                            Image(decorative: picture.image, scale: 1).resizable().interpolation(.high).scaledToFit()
                                .frame(width: frame.width * fit, height: frame.height * fit)
                                .overlay { if many { Rectangle().strokeBorder(.white.opacity(0.18)) } }
                                .contentShape(Rectangle()).onTapGesture { press?(display.id) }
                                .position(x: proxy.size.width / 2 + (frame.midX - whole.midX) * fit, y: proxy.size.height / 2 + (frame.midY - whole.midY) * fit)
                        }
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .circular))
        }
        .allowsHitTesting(press != nil)
    }

    private struct ScreenBox: Layout {
        let aspect, limit: CGFloat
        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            let width = proposal.width ?? 820
            return CGSize(width: width, height: min(width / aspect, limit))
        }
        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            for view in subviews { view.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size)) }
        }
    }
}

#if os(macOS)
private struct WindowSight: NSViewRepresentable {
    @Binding var shown: Bool

    final class Probe: NSView {
        var changed: (Bool) -> Void = { _ in }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            NotificationCenter.default.removeObserver(self)
            guard let window else { return }
            NotificationCenter.default.addObserver(self, selector: #selector(look), name: NSWindow.didChangeOcclusionStateNotification, object: window)
        }
        @objc private func look() { changed(window?.occlusionState.contains(.visible) == true) }
    }

    func makeNSView(context: Context) -> Probe { Probe() }
    func updateNSView(_ view: Probe, context: Context) { view.changed = { if shown != $0 { shown = $0 } } }
}
#endif

private extension WorkspaceClient.Sleep {
    var recent: Bool { to.timeIntervalSinceNow > -86_400 }

    func sentence(_ ui: WorkspaceStrings) -> String {
        func clock(_ date: Date) -> String {
            guard !Calendar.current.isDateInToday(date) else { return ui.clock(date) }
            return date.formatted(Date.FormatStyle(locale: ui.formatLocale).month(.abbreviated).day().hour().minute())
        }
        let cause: String? = switch reason {
        case .lid: ui("lid closed")
        case .idle: ui("went to sleep when idle")
        case .user: ui("put to sleep")
        case .battery: ui("battery low")
        case nil: nil
        }
        return cause.map { ui("Your Mac was asleep \(clock(from))–\(clock(to)) (\($0)).") } ?? ui("Your Mac was asleep \(clock(from))–\(clock(to)).")
    }
}

private extension WorkspaceClient.Readiness {
    func chip(_ ui: WorkspaceStrings) -> ComputerChip {
        switch label {
        case .alwaysOn: ComputerChip(text: ui("Always on"), tone: .on)
        case .pauses: ComputerChip(text: ui("Pauses when your Mac sleeps"), tone: .attention)
        case .wontRestart: ComputerChip(text: ui("Won’t start again after a restart"), tone: .attention)
        case .notChecked: ComputerChip(text: ui("Not checked"), tone: .off)
        }
    }

    func line(_ ui: WorkspaceStrings, here: Bool) -> String? {
        switch (label, reason) {
        case (.notChecked, _): return here ? ui("Open the OpenOx app on this computer to check.") : ui("Open the OpenOx app on the computer to check.")
        case (.pauses, .battery): return ui("It’s on battery.")
        case (.pauses, .keepAwakeOff): return ui("Keep awake is off.")
        case (.pauses, .keepAwakeNotHeld): return ui("Keeping it awake hasn’t taken effect yet.")
        case (.pauses, _): return ui("The lid is closed with no display connected.")
        case (.wontRestart, .approval): return ui("macOS still needs your OK for Open at Login.")
        case (.wontRestart, .autoStart): return ui("OpenOx opens when you log in, but doesn’t start its Host by itself.")
        case (.wontRestart, _): return ui("OpenOx doesn’t open when you log in.")
        case (.alwaysOn, _):
            if rows.first(where: { $0.id == .away })?.ok != true { return ui("Only reachable at home.") }
            guard let lastSleep else { return nil }
            let from = ui.clock(lastSleep.from), to = ui.clock(lastSleep.to)
            return lastSleep.reason == .lid ? ui("Last asleep \(from)–\(to) · lid closed") : ui("Last asleep \(from)–\(to)")
        }
    }
}

private extension WorkspaceClient.Readiness.Check.Name {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .login: ui("Opens when you log in")
        case .power: ui("Plugged in")
        case .awake: ui("Stays awake while plugged in")
        case .lid: ui("Lid open, or a display connected")
        case .away: ui("Reachable away from home")
        }
    }
}

private extension WorkspaceClient.DeviceList.Device {
    func use(_ ui: WorkspaceStrings, now: Date) -> String {
        if kind == .local { return ui(LocalizedStringResource("computer.running", defaultValue: "Running")) }
        let place = kind == .cli ? ui("Command line") : ui("Browser")
        guard let lastSeen else { return ui("\(place) · Not used yet") }
        return now.timeIntervalSince(lastSeen) < 60 ? ui("\(place) · Active now") : ui("\(place) · Last used \(Calendar.current.isDate(lastSeen, inSameDayAs: now) ? ui.clock(lastSeen) : ui.when(lastSeen, now: now))")
    }
}
