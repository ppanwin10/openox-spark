import CoreImage.CIFilterBuiltins
import SwiftUI

/// Decision 0313: Settings › Devices: what is paired with the Host, a page for each device, and pairing a new one (apps/linux/web/settings.ts, phone-guide.ts).
struct SettingsDevices: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var people: SettingsPeople?
    @State private var console = false
    @State private var problem: (any Error)?
    @State private var open: String?
    @State private var attempt = 0
    @State private var revoking = false

    private var panels: Bool { desk.has("accessPanels") && desk.sealed }

    var body: some View {
        Group {
            if let open, let people {
                if let device = named(people).first(where: { $0.id == open }) { page(device, me: people.current) }
                else {
                    SettingsPage(title: ui["museDevice"], back: { self.open = nil }) {
                        SettingsFootnote(ui["consoleGone"], inset: 0, top: 0).accessibilityIdentifier("workspace.device-missing")
                        Button(ui["museRetry"]) { self.open = nil; attempt += 1 }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).padding(.top, 14).accessibilityIdentifier("workspace.device-list-reload")
                    }
                }
            } else {
                SettingsPage(title: SettingsPlace.security.title(ui), back: back) {
                    if let problem { SettingsTrouble(error: problem) { attempt += 1 } }
                    else if let people { list(people) }
                }
            }
        }
        .task(id: "\(attempt) \(desk.heard("devices"))") { await load() }
    }

    private func load() async {
        guard !revoking else { return }
        nonisolated struct Session: Decodable { let hostConsole: Bool? }
        async let session: Session? = try? desk.client.get("session")
        do {
            let people: SettingsPeople = try await desk.client.get("devices")
            guard people.here != nil, Set(people.devices.map(\.id)).count == people.devices.count else { throw SettingsForm.Refusal(ui["museReadFailed"]) }
            let console = await session?.hostConsole == true
            guard !Task.isCancelled else { return }
            (self.people, self.console, problem) = (people, console, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    /// The Host's own computer by what it is, and two of the same name told apart.
    private func named(_ people: SettingsPeople) -> [SettingsPeople.Device] {
        let all = people.devices.map { $0.kind == "local" ? $0.called(ui[$0.name.contains("Mac") ? "localHostEntryMac" : "localHostEntryComputer"]) : $0 }
        let names = Dictionary(all.map { ($0.name, 1) }, uniquingKeysWith: +)
        return all.map { panels && $0.kind != "local" && names[$0.name, default: 0] > 1 ? $0.called("\($0.name) · \($0.id.suffix(6))") : $0 }
    }

    private var here: String {
        #if os(iOS)
        ui["whereThisIPhoneName"]
        #else
        ui["thisMachine"]
        #endif
    }

    private func seen(_ device: SettingsPeople.Device) -> String {
        device.kind == "local" ? ui["deviceHostRunning"] : SettingsMoment.date(device.lastSeenAt).map { ui.when($0) } ?? ui["never"]
    }

    @ViewBuilder private func list(_ people: SettingsPeople) -> some View {
        let all = named(people), others = all.filter { $0.id != people.current }
        if desk.has("deviceContinuity") {
            SettingsCard {
                SettingsRow(title: here, detail: ui["deviceCopyStatus", ["saved": desk.session.savedChat.map { ui.when($0.date) } ?? ui["dataCopyNone"], "count": desk.session.outbox == .waiting ? "1" : "0"]])
            }
            .padding(.bottom, 20).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.device-copy-readiness")
        }
        if panels {
            SettingsGroup(title: ui["accessThisDevice"], top: 0) { ForEach(all.filter { $0.id == people.current }) { row($0, people) } }
            if !others.isEmpty { SettingsGroup(title: ui["musePhonesComputers"]) { ForEach(others) { row($0, people) } } }
        } else { SettingsGroup(title: ui["musePhonesComputers"], top: 0) { ForEach(all) { row($0, people) } } }
        SettingsGroup { SettingsDrill(title: ui["pairDevice"], id: "pair-device") { Task { await SettingsPairing.open(desk) } }.settingsReveal(desk.asked["review"] == "pair") }
        SettingsFootnote(ui["deviceAccessScope"], inset: 0)
    }

    private func row(_ device: SettingsPeople.Device, _ people: SettingsPeople) -> some View {
        Button { open = device.id } label: {
            HStack(spacing: 12) {
                GlyphIcon("devices", size: 16).foregroundStyle(Theme.settingsNote).frame(width: panels ? 36 : 32, height: 36)
                    .background(panels ? Color(light: 0xFCFCFC, dark: 0x28292B) : Theme.settingsField, in: RoundedRectangle(cornerRadius: panels ? 10 : 8, style: .circular))
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: device.name).pageText(14, 20)
                    if panels { Text(verbatim: seen(device)).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                if !panels { SettingsMark(device.id == people.current ? here : seen(device)).fixedSize() }
                GlyphIcon("chevron", size: 16).foregroundStyle(Theme.settingsNote)
            }
            .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: panels ? 64 : 56).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).settingsLine().accessibilityIdentifier("workspace.device.\(device.id)")
    }

    // MARK: One device

    @ViewBuilder private func page(_ device: SettingsPeople.Device, me: String) -> some View {
        if device.kind == "local" {
            SettingsPage(title: device.name, back: { open = nil }) {
                SettingsCard {
                    SettingsRow(title: ui["deviceHostStatus"]) { SettingsMark(ui["deviceHostRunning"]) }
                    if console { SettingsConsoleRow(place: "device", height: 32) }
                    SettingsDrill(title: ui["hostConnections"], id: "device-host-connections") { desk.go(.connections) }
                }
                SettingsFootnote(ui["deviceHostNote"])
            }
        } else {
            SettingsPage(title: ui["museDevice"], look: .inset, back: { open = nil }) {
                SettingsCard {
                    fact(ui["museDevice"], device.name)
                    fact(ui["museLastSeen"], seen(device))
                    fact("OS", ui["museOSNotReported"])
                }
                if device.id != me {
                    SettingsGroup {
                        SettingsRow(title: ui["revokeAccess"], detail: ui["revokeBody"]) {
                            Button(ui["revokeAccess"]) { revoke(device) }.buttonStyle(SettingsButtonStyle(kind: .danger, small: true, height: 44)).settingsDisabled(revoking).accessibilityIdentifier("workspace.device-revoke")
                        }
                    }
                }
            }
        }
    }

    private func fact(_ title: String, _ value: String) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: title).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
            Text(verbatim: value).pageText(15, 22.5).foregroundStyle(Theme.settingsNote).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
        .padding(.horizontal, 18).padding(.vertical, 12).frame(minHeight: 48).settingsLine()
    }

    private func revoke(_ device: SettingsPeople.Device) {
        Task {
            guard !revoking, await desk.stage.ask(ui["revokeTitle", ["name": device.name]], ui["revokeBody"], confirm: ui["revoke"], danger: true, id: "device-revoke-confirm") else { return }
            revoking = true
            do {
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "devices/\(device.id)") }
                open = nil
            } catch { if desk.current { desk.stage.fail(error, ui) } }
            revoking = false
            attempt += 1
        }
    }
}

extension SettingsPeople.Device {
    func called(_ name: String) -> Self { Self(id: id, name: name, kind: kind, createdAt: createdAt, lastSeenAt: lastSeenAt) }
}

enum SettingsMoment {
    static func date(_ text: String?) -> Date? { text.flatMap { try? Date.ISO8601FormatStyle(includingFractionalSeconds: $0.contains(".")).parse($0) } }
}

/// The way from the Settings to the Host computer's own page, on that computer.
struct SettingsConsoleRow: View {
    let place: String
    var height: CGFloat = 44
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        let page = desk.has("computerPage")
        SettingsRow(title: ui[page ? "museComputer" : "hostConsoleTitle"], detail: ui[page ? "computerPageBody" : "hostConsoleShort"]) {
            Button(ui["connOpen"]) {
                if page { desk.leave(to: "computer"); return }
                Task {
                    do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("POST", "local-console") }; desk.stage.say(ui["hostConsoleOpening"]) }
                    catch { desk.stage.fail(SettingsFailure.plain(error, ui)) }
                }
            }
            .buttonStyle(SettingsButtonStyle(small: true, height: height)).accessibilityIdentifier("workspace.\(place)-\(page ? "computer-page" : "host-console")")
        }
    }
}

// MARK: - Pairing a device

/// Which way a phone reaches an address.
enum SettingsRoute {
    case tailnet, home, address, none

    init(_ link: String?) {
        guard let host = link.flatMap(URL.init(string:))?.host(percentEncoded: false)?.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased() else { self = .none; return }
        if host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host.hasPrefix("127.") { self = .none; return }
        let parts = host.split(separator: ".").map { Int($0) }, (a, b) = parts.count == 4 && !parts.contains(nil) ? (parts[0], parts[1]) : (nil, nil)
        if host.hasSuffix(".ts.net") || a == 100 && (64...127).contains(b ?? 0) { self = .tailnet }
        else if host.hasSuffix(".local") || a == 10 || a == 172 && (16...31).contains(b ?? 0) || a == 192 && b == 168 || a == 169 && b == 254 { self = .home }
        else { self = .address }
    }

    /// The name and port of an address, as people write it.
    static func shown(_ link: String?) -> String? {
        link.flatMap(URL.init(string:)).flatMap { url in url.host(percentEncoded: false).map { $0 + (url.port.map { ":\($0)" } ?? "") } }
    }
}

/// What the Host knows for setting up Tailscale: its own address there, its port and what it runs on.
nonisolated struct SettingsPhone: Decodable, Sendable { let address: String?; let port: Int?; let platform: String }

struct SettingsPairing: View {
    nonisolated struct Code: Decodable, Sendable { let id: String?; let code, expiresAt, url: String; let appScan: Bool? }
    private enum Stage: Equatable { case waiting, expired, replaced, unknown, used(String?) }

    let outside: Bool
    let phone: SettingsPhone?
    let close: () -> Void
    @State var code: Code
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var stage = Stage.waiting
    @State private var busy = false

    private static func create(_ desk: SettingsDesk, _ outside: Bool) async throws -> Code {
        try await desk.client.change("POST", "devices/pairing", outside ? ["route": "outside"] : [:])
    }

    static func open(_ desk: SettingsDesk, outside: Bool = false) async {
        guard desk.pending == 0 else { return }
        nonisolated struct Ways: Decodable { let phone: SettingsPhone? }
        do {
            async let ways: Ways? = desk.has("nativeApps") ? try? desk.client.get("settings/connections") : nil
            let code = try await desk.keep { try await create(desk, outside) }, phone = await ways?.phone
            guard desk.current else { return }
            desk.stage.present(width: 420) { close in SettingsPairing(outside: outside, phone: phone, close: close, code: code) }
        } catch { if desk.current { desk.stage.fail(error, desk.ui) } }
    }

    private var guided: Bool { desk.has("nativeApps") }

    var body: some View {
        SettingsDialog(title: ui["pairDevice"]) {
            VStack(spacing: 6) {
                switch stage {
                case .waiting: waiting
                case .used(let name):
                    VStack(spacing: 8) {
                        GlyphIcon("check", size: 28).foregroundStyle(Color(light: 0x17692F, dark: 0x7BE39A)).frame(width: 56, height: 56).background(Color(light: 0xDCF5E3, dark: 0x183A24), in: Circle())
                        Text(verbatim: name.map { ui["pairUsedTitle", ["name": $0]] } ?? ui["pairUsedUnknown"]).font(.system(size: 20, weight: .semibold, design: .rounded)).frame(minHeight: 26).padding(.top, 4).accessibilityAddTraits(.isHeader)
                        small(ui["pairUsedBody"]).frame(maxWidth: 295)
                    }
                    .padding(EdgeInsets(top: 8, leading: 4, bottom: 4, trailing: 4)).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.pairing-used")
                    fresh(ui["pairAnother"], "pairing-another")
                default:
                    Text(verbatim: ui[stage == .expired ? "pairExpiredShort" : stage == .replaced ? "pairReplaced" : "pairGone"]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                        .accessibilityIdentifier("workspace.pairing-ended")
                    fresh(ui["pairNewCode"], "pairing-new")
                }
            }
            .frame(maxWidth: .infinity).padding(.vertical, 8).multilineTextAlignment(.center)
            SettingsDialogActions(confirm: ui["done"], id: "pairing-dialog", start: .confirm, act: close)
        }
        .task { await follow() }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.pairing-dialog")
    }

    private func small(_ text: String) -> some View { Text(verbatim: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }

    private func fresh(_ title: String, _ id: String) -> some View {
        Button(title) { again() }.buttonStyle(SettingsButtonStyle()).settingsDisabled(busy).padding(.top, 6).accessibilityIdentifier("workspace.\(id)")
    }

    @ViewBuilder private var waiting: some View {
        let route = SettingsRoute(code.url), page = desk.has("pairPage"), reachable = route != .none
        if reachable {
            SettingsQR(text: page ? Self.page(code.url) : code.url).frame(width: 188, height: 188).padding(10).background(.white, in: RoundedRectangle(cornerRadius: 16, style: .circular))
                .accessibilityElement().accessibilityLabel(ui["pairQrLabel"]).accessibilityAddTraits(.isImage).accessibilityIdentifier("workspace.pairing-qr")
        }
        if guided { SettingsPhoneGuide(link: reachable ? code.url : nil, phone: phone, page: page).padding(.top, 6).padding(.bottom, 4) }
        else if reachable { small(ui[code.appScan == true ? "appPairScan" : "pairScan"]) }
        Text(verbatim: code.code).font(.system(size: 28, weight: .semibold, design: .monospaced)).tracking(2.24).frame(minHeight: 36).textSelection(.enabled).accessibilityIdentifier("workspace.pairing-code")
        small(ui["pairCodeBody", ["time": SettingsMoment.date(code.expiresAt)?.formatted(Date.FormatStyle(locale: ui.formatLocale).hour().minute()) ?? ""]])
    }

    /// The public page that carries an invitation in its fragment, which no server sees.
    static func page(_ link: String) -> String {
        "https://ppanwin10.github.io/openox/pair#u=" + (link.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")) ?? "")
    }

    private func again() {
        guard !busy else { return }
        busy = true
        Task {
            do { code = try await Self.create(desk, outside); stage = .waiting }
            catch { if desk.current { desk.stage.fail(error, ui) } }
            busy = false
        }
    }

    /// Follows its code: which device used it, or that it no longer works.
    private func follow() async {
        nonisolated struct State: Decodable { struct Device: Decodable { let name: String }; let state: String; let device: Device? }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled, stage == .waiting, !busy else { continue }
            if let end = SettingsMoment.date(code.expiresAt), end <= Date() { stage = .expired; continue }
            guard guided, let id = code.id else { continue }
            do {
                let state: State = try await desk.client.get("devices/pairing/\(id)")
                guard stage == .waiting, code.id == id else { continue }
                switch state.state {
                case "used": stage = .used(state.device?.name)
                case "expired": stage = .expired
                case "replaced": stage = .replaced
                default: break
                }
            } catch { if (error as? ComputerAPI.Failure)?.status == 404, code.id == id, stage == .waiting { stage = .unknown } }
        }
    }
}

/// A QR code as the page draws it: sharp cells, and two of them left free around it.
struct SettingsQR: View {
    private let cells: [[Bool]]
    init(text: String) { cells = Self.cells(text) }

    var body: some View {
        Canvas { context, size in
            guard !cells.isEmpty else { return }
            let side = size.width / CGFloat(cells.count + 4)
            var path = Path()
            for (y, row) in cells.enumerated() {
                for (x, dark) in row.enumerated() where dark { path.addRect(CGRect(x: CGFloat(x + 2) * side, y: CGFloat(y + 2) * side, width: side, height: side)) }
            }
            context.fill(path, with: .color(.black), style: FillStyle(antialiased: false))
        }
    }

    static func cells(_ text: String) -> [[Bool]] {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let image = filter.outputImage else { return [] }
        let width = Int(image.extent.width), height = Int(image.extent.height)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        CIContext(options: [.useSoftwareRenderer: true]).render(image, toBitmap: &bytes, rowBytes: width * 4, bounds: image.extent, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
        let rows = (0..<height).map { y in (0..<width).map { x in bytes[(y * width + x) * 4] < 128 } }
        guard let top = rows.firstIndex(where: { $0.contains(true) }), let bottom = rows.lastIndex(where: { $0.contains(true) }),
              let left = rows.compactMap({ $0.firstIndex(of: true) }).min(), let right = rows.compactMap({ $0.lastIndex(of: true) }).max() else { return [] }
        return rows[top...bottom].map { Array($0[left...right]) }
    }
}

// MARK: - What a phone needs

/// The app first, then how it reaches this address, then the code.
struct SettingsPhoneGuide: View {
    let link: String?
    let phone: SettingsPhone?
    let page: Bool
    @Environment(\.workspaceStrings) private var ui
    @State private var open = false

    var body: some View {
        let route = SettingsRoute(link)
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: ui[route == .none ? "phoneNoAddressTitle" : "phoneGuideTitle"]).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary)
            if route == .none {
                SettingsGuideNote(ui["phoneNoAddressBody"])
                setup(open: true)
            } else {
                let (title, body) = switch route {
                case .tailnet: (ui["phoneStepTailscale"], ui["phoneStepTailscaleBody"])
                case .home: (ui["phoneStepWifi"], ui["phoneStepWifiBody"])
                default: (ui["phoneStepAddress"], ui["phoneStepAddressBody", ["address": SettingsRoute.shown(link) ?? ""]])
                }
                SettingsStep(1, ui["phoneStepApp"], ui["phoneStepAppBody"])
                SettingsStep(2, title, body)
                SettingsStep(3, ui["phoneStepScan"], ui["phoneStepScanBody"])
                if route == .home {
                    SettingsGuideNote(ui["phoneHomeOnly"])
                    setup(open: open)
                }
                SettingsGuideNote(ui[page ? "phonePageNote" : "phoneCameraNote"])
            }
        }
        .frame(maxWidth: 360, alignment: .leading).multilineTextAlignment(.leading).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.phone-guide")
    }

    private func setup(open now: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Theme.cardRule.frame(height: 1).accessibilityHidden(true)
            Button { open.toggle() } label: {
                HStack(spacing: 0) {
                    SettingsFoldMark(open: now, size: 15)
                    Text(verbatim: ui["phoneTailscaleSummary"]).pageText(15, 22, .semibold)
                }
                .foregroundStyle(Theme.settingsLink).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).disabled(link == nil).accessibilityValue(now ? "1" : "0").accessibilityIdentifier("workspace.phone-tailscale")
            if now { SettingsTailscale(phone: phone) }
        }
    }
}

/// How the computer and a phone come together on Tailscale, so that OpenOx works away from home.
struct SettingsTailscale: View {
    let phone: SettingsPhone?
    @Environment(\.workspaceStrings) private var ui
    @State private var copied = false

    static func open(_ desk: SettingsDesk, _ phone: SettingsPhone?) {
        desk.stage.tell(desk.ui["phoneTailscaleSummary"], confirm: desk.ui["ok"], id: "tailscale-sheet", content: AnyView(SettingsTailscale(phone: phone)))
    }

    var body: some View {
        let ready = SettingsRoute(phone?.address) == .tailnet ? SettingsRoute.shown(phone?.address) : nil
        let command = "\(phone?.platform == "darwin" ? "/Applications/Tailscale.app/Contents/MacOS/Tailscale" : "tailscale") serve --bg \(phone?.port ?? 9876)"
        VStack(alignment: .leading, spacing: 10) {
            SettingsGuideNote(ui["phoneTailscaleLead"])
            if let ready { Text(verbatim: ui["phoneTailscaleReady", ["address": ready]]).pageText(14, 19, .semibold).accessibilityIdentifier("workspace.phone-tailscale-ready") }
            else {
                SettingsStep(1, ui["phoneTailscaleStep1"], ui["phoneTailscaleStep1Body"])
                SettingsStep(2, ui["phoneTailscaleStep2"], ui["phoneTailscaleStep2Body"], after: ui["phoneTailscaleStep2After"]) {
                    HStack(spacing: 8) {
                        // Broken wherever the line ends, as a command is one word.
                        Text(verbatim: command.map(String.init).joined(separator: "\u{200B}")).pageText(12, 18).fontDesign(.monospaced).foregroundStyle(Theme.text)
                            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 10).padding(.vertical, 7)
                            .background(Theme.text.opacity(0.07), in: RoundedRectangle(cornerRadius: 8, style: .circular)).accessibilityLabel(command).accessibilityIdentifier("workspace.phone-tailscale-command")
                        Button(ui[copied ? "copied" : "copy"]) { SettingsClipboard.copy(command); copied = true }
                            .buttonStyle(SettingsButtonStyle(back: Theme.text.opacity(0.07), inset: 14)).accessibilityIdentifier("workspace.phone-tailscale-copy")
                    }
                    .padding(.vertical, 6)
                }
            }
            SettingsStep(ready == nil ? 3 : 1, ui["phoneTailscaleStep3"], ui["phoneTailscaleStep3Body"])
            SettingsStep(ready == nil ? 4 : 2, ui["phoneTailscaleStep4"], ui["phoneTailscaleStep4Body"])
            SettingsGuideNote(ui["phoneTailscaleFooter"])
        }
    }
}

struct SettingsGuideNote: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(verbatim: text.unbroken).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).accessibilityLabel(text) }
}

struct SettingsStep<Middle: View>: View {
    let number: Int
    let title, text: String
    var after: String?
    @ViewBuilder let middle: () -> Middle
    init(_ number: Int, _ title: String, _ text: String, after: String? = nil, @ViewBuilder middle: @escaping () -> Middle) { (self.number, self.title, self.text, self.after, self.middle) = (number, title, text, after, middle) }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(verbatim: String(number)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text).frame(width: 24, height: 24).background(Theme.text.opacity(0.09), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).pageText(15, 20, .semibold).foregroundStyle(Theme.text)
                VStack(alignment: .leading, spacing: 0) {
                    words(text)
                    middle()
                    if let after { words(after) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .contain)
    }

    private func words(_ text: String) -> some View { Text(verbatim: text.unbroken).pageText(14, 19).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).accessibilityLabel(text) }
}

extension SettingsStep where Middle == EmptyView {
    init(_ number: Int, _ title: String, _ text: String) { self.init(number, title, text) { EmptyView() } }
}

extension String {
    /// Lines end only at its spaces, as the page's guides keep Chinese words whole.
    var unbroken: String {
        var kept = "", before: Character?
        for character in self {
            if let last = before, last != " ", character != " ", !last.isASCII || !character.isASCII { kept.append("\u{2060}") }
            kept.append(character)
            before = character
        }
        return kept
    }
}
