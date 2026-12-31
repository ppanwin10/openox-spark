import SwiftUI
import UniformTypeIdentifiers

/// Decision 0313: Settings › Host and connections: how this window reaches its Host, how others do, and what the assistant may do with the Mac (apps/linux/web/settings.ts).
struct SettingsConnections: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var found: Found?
    @State private var problem: (any Error)?
    @State private var attempt = 0
    @State private var status: String?
    @State private var testing = false
    @State private var saving = false

    nonisolated struct Ways: Decodable, Sendable {
        struct Named: Decodable, Sendable { let name: String }
        struct Home: Decodable, Sendable { let url: String }
        struct Outside: Decodable, Sendable { let provider, url: String }
        let host: Named
        let local: Home?
        let outside: Outside?
        let phone: SettingsPhone?
    }
    nonisolated struct Screen: Decodable, Sendable { let name: String; let enabled, bridge, screen, accessibility, local: Bool }
    private struct Found { let ways: Ways; let screen: Screen?; let agent: SettingsAgent?; let console: Bool }

    var body: some View {
        SettingsPage(title: SettingsPlace.connections.title(ui), back: back, last: 16) {
            if let found { page(found) } else if let problem { SettingsTrouble(error: problem) { attempt += 1 } }
        }
        .task(id: "\(attempt) \(desk.state != nil) \(desk.heard("settings"))") { await load() }
    }

    private func load() async {
        guard desk.state != nil else { return }
        nonisolated struct Session: Decodable { let hostConsole: Bool? }
        let client = desk.client, remote = desk.has("remoteControl"), uses = desk.has("computerUse")
        async let screen: Screen? = remote ? try? client.get("computer") : nil
        async let agent: SettingsAgent? = uses ? try? client.get("computer/agent") : nil
        async let session: Session? = try? client.get("session")
        do {
            let ways: Ways = try await client.get("settings/connections"), next = await Found(ways: ways, screen: screen, agent: agent, console: session?.hostConsole == true)
            guard !Task.isCancelled else { return }
            (found, problem) = (next, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    private func key(_ title: String, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.\(id)")
    }

    @ViewBuilder private func page(_ found: Found) -> some View {
        let ways = found.ways, origin = desk.session.host.origin
        SettingsGroup(title: ui["connSection"], top: 0) {
            SettingsRow(title: ways.host.name, detail: status ?? ui["connConnected"]) { key(ui["connTest"], "connection-test", test).settingsDisabled(testing) }
            SettingsRow(title: ui["connAddress"], detail: SettingsRoute.shown(origin.absoluteString), mono: true) {
                key(ui["copy"], "connection-copy") { SettingsClipboard.copy(origin.absoluteString); desk.stage.say(ui["copied"]) }
            }
            if found.console { SettingsConsoleRow(place: "connection") }
        }
        SettingsGroup(title: ui["connDevices"]) {
            SettingsRow(title: ui["pairDevice"], detail: ui["connPairBody"]) { key(ui["connPair"], "connection-pair") { Task { await SettingsPairing.open(desk) } } }
            if let phone = ways.phone {
                SettingsRow(title: ui["connTailscaleTitle"], detail: anywhere(phone.address)) { key(ui["connHow"], "connection-tailscale-how") { SettingsTailscale.open(desk, phone) } }
            }
            SettingsRow(title: ui["connHomeNetwork"], detail: ui[ways.local == nil ? "connOff" : "connOn"]) { key(ui["connHow"], "connection-local-info") { home(ways.local) } }
            SettingsRow(title: ui["outsideAccessShort"], detail: ways.outside?.url ?? ui["connNotSetUp"], mono: ways.outside != nil) { outside(ways.outside) }
            if let screen = found.screen { remote(screen) }
            if let agent = found.agent { assistant(agent) }
        }
        SettingsGroup(title: ui["connOtherComputers"]) {
            SettingsRow(title: ui["connAppSwitchTitle"], detail: ui["connSwitchBody"]) {
                key(ui["connOpen"], "native-hosts") {
                    desk.close()
                    AppModel.shared.sheet = .hosts
                    #if os(macOS)
                    AppModel.shared.showMainWindow?()
                    #endif
                }
            }
        }
        footer(ways.host.name)
    }

    /// What is kept where, with the way to more of it at its end.
    private func footer(_ host: String) -> some View {
        var words = AttributedString(ui["connFooter", ["host": host]] + " "), more = AttributedString(ui["learnMore"])
        more.link = URL(string: "openox:kept")
        more.foregroundColor = Theme.settingsLink
        more.underlineStyle = .single
        words.append(more)
        return Text(words).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4).padding(.top, 8)
            .environment(\.openURL, OpenURLAction { _ in kept(); return .handled })
            .accessibilityAction { kept() }.accessibilityIdentifier("workspace.connection-info")
    }

    /// Where things are kept, and who can see them.
    private func kept() {
        desk.stage.tell(ui["connInfoTitle"], confirm: ui["ok"], id: "connection-info-sheet", content: paragraphs([ui["sharedWorkspace"], ui["connectionsBody"], ui["clientStorageBody"], ui["modelProcessingBody"]]))
    }

    private func paragraphs(_ texts: [String], mono: String? = nil) -> AnyView {
        AnyView(VStack(alignment: .leading, spacing: 10) {
            ForEach(texts, id: \.self) { Text(verbatim: $0).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }
            if let mono { Text(verbatim: mono).pageText(14, 20).fontDesign(.monospaced).textSelection(.enabled) }
        }
        .fixedSize(horizontal: false, vertical: true))
    }

    private func test() {
        testing = true
        status = desk.sealed && desk.has("setupSettings") ? ui["personalLoading"] : status
        Task {
            if desk.sealed, desk.has("setupSettings") {
                status = ui[(try? await desk.client.localSetup()) == nil ? "connUnconfirmed" : "connCheckedNow"]
            } else {
                do { status = ui[try await desk.client.stillPaired() ? "connCheckedNow" : "connectionUnpaired"] } catch { status = SettingsFailure(error, ui).title }
            }
            testing = false
        }
    }

    private func anywhere(_ address: String?) -> String {
        switch SettingsRoute(address) {
        case .tailnet: ui["connTailscaleReady", ["address": SettingsRoute.shown(address) ?? ""]]
        case .address: ui["connAnywhereVia", ["address": SettingsRoute.shown(address) ?? ""]]
        default: ui["connTailscaleNeeded"]
        }
    }

    private func home(_ local: Ways.Home?) {
        desk.stage.tell(ui["connHomeNetwork"], confirm: ui["ok"], id: "connection-local-sheet",
                        content: paragraphs([ui[local == nil ? "connHomeOffBody" : "connHomeOnBody"]], mono: local?.url ?? "openox-host serve --local-network <private-ip>"))
    }

    // MARK: From outside

    @ViewBuilder private func outside(_ value: Ways.Outside?) -> some View {
        if let value {
            SettingsMore(name: ui["outsideAccessShort"], id: "outside-configure") {
                [.init(title: ui["edit"], id: "outside-edit") { edit(value) },
                 .init(title: ui["outsideOpen"], id: "outside-open") {
                     Task {
                         guard await desk.stage.ask(ui["outsideOpen"], "\(value.url)\n\n\(ui["outsideOpenBody"])", confirm: ui["outsideOpen"], id: "outside-open-confirm"), let url = URL(string: value.url), url.scheme == "https" else { return }
                         SettingsBrowserLink.open(url)
                     }
                 },
                 .init(title: ui["connPairOutside"], id: "outside-pair") { Task { await SettingsPairing.open(desk, outside: true) } },
                 .init(title: ui["outsideRemove"], id: "outside-remove", danger: true, apart: true) {
                     Task {
                         guard await desk.stage.ask(ui["outsideRemove"], "\(value.url)\n\n\(ui["outsideRemoveBody"])", confirm: ui["outsideRemove"], danger: true, id: "outside-remove-confirm") else { return }
                         do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "settings/connections", ["outside": nil]) }; attempt += 1 }
                         catch { if desk.current { desk.stage.fail(error, ui) } }
                     }
                 }]
            }
        } else { key(ui["connSetUp"], "outside-configure") { edit(nil) } }
    }

    private func edit(_ value: Ways.Outside?) {
        let way = SettingsWay(value?.provider ?? "tailscale"), desk = desk, ui = ui
        Task {
            guard await desk.stage.form(ui["outsideAccess"], message: ui["outsideSetup"], content: AnyView(SettingsWayRow(way: way)),
                                        fields: [.init(name: "address", label: ui["outsideAddress"], kind: .address, value: value?.url ?? "", id: "outside-address")],
                                        confirm: { ui["save"] }, id: "outside-connection-dialog", submit: { given in
                let address = try SettingsWay.origin(given["address"] ?? "", ui)
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "settings/connections", ["outside": ["provider": .text(way.provider), "url": .text(address)]]) }
            }) else { return }
            desk.stage.say(ui["outsideSaved"])
            attempt += 1
        }
    }

    // MARK: This Mac

    @ViewBuilder private func remote(_ screen: Screen) -> some View {
        let name = ["name": screen.name]
        let detail = !screen.enabled ? ui[screen.local ? "connRemoteOff" : "desktopOffRemote", name]
            : !screen.bridge ? ui[screen.local ? "desktopNoBridgeLocal" : "desktopNoBridge", name]
            : !screen.local || screen.screen && screen.accessibility ? ui["connRemoteOn"]
            : ui[!screen.screen && !screen.accessibility ? "connRemoteNeedsBoth" : screen.screen ? "connRemoteNeedsAccessibility" : "connRemoteNeedsScreen"]
        SettingsRow(title: ui["connRemoteTitle"], detail: detail) {
            if screen.local {
                key(ui[screen.enabled ? "desktopTurnOff" : "desktopTurnOn"], "connection-remote-switch") {
                    turn(!screen.enabled, "computer/remote", ui[screen.enabled ? "desktopTurnOffTitle" : "desktopTurnOnTitle"], ui[screen.enabled ? "desktopTurnOffBody" : "desktopTurnOnBody"], id: "desktop-turn")
                }
            } else if screen.enabled { key(ui["connRemoteOpen"], "connection-remote-open") { desk.leave(to: desk.has("computerPage") ? "computer" : "desktop") } }
        }
    }

    /// Asks first. Turned on, the Mac's app asks for what macOS still withholds.
    private func turn(_ on: Bool, _ path: String, _ title: String, _ words: String, id: String) {
        nonisolated struct State: Decodable { let bridge, screen, accessibility: Bool }
        Task {
            guard await desk.stage.ask(title, words, confirm: ui[on ? "desktopTurnOn" : "desktopTurnOff"], danger: !on, id: "\(id)-\(on ? "on" : "off")") else { return }
            do {
                let state: State = try await desk.keep { try await desk.client.change("PUT", path, ["enabled": .flag(on)]) }
                if on, state.bridge, !state.screen || !state.accessibility { let _: WorkspaceClient.Anything? = try? await desk.client.change("POST", "computer/permissions") }
                attempt += 1
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    @ViewBuilder private func assistant(_ agent: SettingsAgent) -> some View {
        let name = ["name": agent.name]
        let detail = !agent.enabled ? agent.local ? ui["connRemoteOff"] : ui["connAgentOffRemote", name]
            : !agent.bridge ? agent.local ? ui["connAgentNoBridge"] : ui["desktopNoBridge", name]
            : !agent.local || agent.screen && agent.accessibility ? ui["connRemoteOn"]
            : ui[!agent.screen && !agent.accessibility ? "connRemoteNeedsBoth" : agent.screen ? "connRemoteNeedsAccessibility" : "connRemoteNeedsScreen"]
        SettingsRow(title: ui["connAgentTitle"], detail: detail) {
            if agent.local {
                key(ui[agent.enabled ? "desktopTurnOff" : "desktopTurnOn"], "connection-computer-use-switch") {
                    turn(!agent.enabled, "computer/agent", ui[agent.enabled ? "connAgentOffTitle" : "connAgentOnTitle"], ui[agent.enabled ? "connAgentOffBody" : "connAgentOnBody"], id: "computer-use")
                }
            }
        }
        if let unlock = agent.unlock {
            SettingsRow(title: ui["unlockRowTitle"], detail: ui[unlock.saved ? "unlockRowSaved" : "unlockRowAsk"]) {
                if unlock.saved { key(ui["unlockRemove"], "connection-unlock-remove") { Task { if await SettingsMacPassword.remove(desk, agent.name) { attempt += 1 } } } }
                else { key(ui["unlockSavePassword"], "connection-unlock-save") { Task { if await SettingsMacPassword.save(desk, agent.name) { attempt += 1 } } } }
            }
            if unlock.saved, let alone = unlock.alone {
                SettingsToggle(title: ui["unlockAloneTitle"], detail: ui["unlockAloneBody"], on: alone, id: "connection-unlock-alone", accent: desk.session.palette, off: saving) { on in
                    saving = true
                    Task {
                        do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "computer/agent/unlock", ["alone": .flag(on)]) }; attempt += 1 }
                        catch { if desk.current { desk.stage.fail(error, ui) } }
                        saving = false
                    }
                }
            }
            if unlock.alone != nil, unlock.saved || unlock.last != nil {
                SettingsRow(title: ui["unlockRecordTitle"], detail: unlock.last.map { ui["unlockRecordLast", ["time": SettingsUnlocks.time($0, ui)]] } ?? ui["unlockRecordNone"]) {
                    if unlock.last != nil {
                        key(ui["unlockRecordOpen"], "connection-unlock-record") { desk.stage.present(width: 520) { close in SettingsUnlocks(close: close) } }
                    }
                }
            }
        }
        if agent.enabled, let tabs = agent.terminalTabs {
            SettingsRow(title: ui["tabsRowTitle"], detail: ui[tabs == "allowed" ? "tabsRowAllowed" : !agent.local ? "tabsRowRemote" : tabs == "denied" ? "tabsRowDenied" : "tabsRowAsk", name]) {
                if tabs != "allowed", agent.local {
                    key(ui[tabs == "denied" ? "desktopOpenSettings" : "tabsAllow"], "connection-terminal-tabs-allow") {
                        Task {
                            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("POST", "computer/permissions", ["terminalTabs": true]) } }
                            catch { if desk.current { desk.stage.fail(error, ui) } }
                        }
                    }
                }
            }
        }
    }
}

/// The way from outside that a form is about to keep.
@MainActor @Observable
final class SettingsWay {
    var provider: String
    init(_ provider: String) { self.provider = provider }

    static func origin(_ text: String, _ ui: WorkspaceStrings) throws -> String {
        guard let parts = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false, parts.port != 0,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil, ["", "/"].contains(parts.path), let url = parts.url, let origin = HostAddress.origin(of: url)
        else { throw SettingsForm.Refusal(ui["hostHttpsError"]) }
        return origin.absoluteString
    }
}

private struct SettingsWayRow: View {
    @Bindable var way: SettingsWay
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        HStack(spacing: 12) {
            Text(verbatim: ui["outsideProvider"]).pageText(15, 20).frame(maxWidth: .infinity, alignment: .leading)
            SettingsChoice(label: ui["outsideProvider"], options: [.init(id: "tailscale", title: ui["tailscalePrivate"]), .init(id: "https", title: ui["httpsEntry"])], value: way.provider, id: "outside-provider") { way.provider = $0 }
        }
        .padding(.horizontal, 20).padding(.vertical, 14)
    }
}

/// Every time OpenOx opened this Mac by its password: for what, what it saw there, and how it ended.
struct SettingsUnlocks: View {
    let close: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var entries: [SettingsAgent.Opened]?

    var body: some View {
        SettingsSheet(title: ui["unlockRecordTitle"], id: "unlock-record", top: 0, close: close) {
            if let entries {
                SettingsFootnote(ui["unlockRecordBody"], size: 15, line: 21, inset: 0, top: 0)
                SettingsGroup(top: 16) {
                    ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                        SettingsRow(title: Self.time(entry, ui), detail: words(entry)) { if let seconds = entry.seconds { SettingsMark(length(seconds)) } }
                    }
                }
                .padding(.bottom, 8)
            } else { ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(24) }
        }
        .accessibilityIdentifier("workspace.unlock-record-sheet")
        .task {
            nonisolated struct List: Decodable { let unlocks: [SettingsAgent.Opened] }
            do { let list: List = try await desk.client.get("computer/agent/unlocks"); entries = list.unlocks }
            catch { if !Task.isCancelled { desk.stage.fail(error, ui); close() } }
        }
    }

    static func time(_ entry: SettingsAgent.Opened, _ ui: WorkspaceStrings) -> String {
        SettingsMoment.date(entry.at)?.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: ui.formatLocale)) ?? entry.at
    }

    private func length(_ seconds: Double) -> String {
        let whole = max(1, Int(seconds.rounded())), style = { (unit: Duration.UnitsFormatStyle.Unit) in Duration.UnitsFormatStyle(allowedUnits: [unit], width: .abbreviated).locale(ui.formatLocale) }
        return [whole >= 60 ? Duration.seconds(whole / 60 * 60).formatted(style(.minutes)) : "", whole % 60 > 0 ? Duration.seconds(whole % 60).formatted(style(.seconds)) : ""].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private func words(_ entry: SettingsAgent.Opened) -> String {
        let chinese = ui.code == "zh-Hans", name = entry.mainChat == true ? ui["museMainChat"] : entry.temporary == true ? ui["temporaryTitle"] : entry.gone == true ? ui["unlockChatGone"] : entry.name
        let apps = entry.saw.map { seen in seen.title.map { ui["unlockSawWindow", ["app": seen.app, "title": $0]] } ?? seen.app }.joined(separator: chinese ? "、" : ", ")
        let saw = entry.more == true ? ui["unlockSawMore", ["apps": apps]] : apps
        let named = ["name": name], whys = ["look": ui["unlockForLook", named], "step": ui["unlockForStep", named], "asked": ui["unlockForAsked", named], "device": ui["unlockForDevice", named]]
        let ends = ["touched": ui["unlockEndTouched"], "kept": ui["unlockEndKept"], "theirs": ui["unlockEndTheirs"], "open": ui["unlockEndOpen"], "passed": ui["unlockEndPassed"]]
        let end = entry.for == "device" ? nil : entry.end.map { ends[$0] } ?? ui["unlockStillOpen"]
        let first = (whys[entry.for] ?? ui["unlockForRequest", named]) + (saw.isEmpty ? "" : (chinese ? "：" : ": ") + saw) + (chinese ? "。" : ".")
        return ui.spaced([first, end].compactMap(\.self).joined(separator: chinese ? "" : " "))
    }
}

// MARK: - The workspace

/// Decision 0313: Settings › Workspace: its name, what the assistant remembers, a chat from a file, and its skills (apps/linux/web/settings.ts, capabilities.ts).
struct SettingsProfile: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var found: Found?
    @State private var problem: (any Error)?
    @State private var attempt = 0
    @State private var busy = false

    private struct Found { let memory: String; let skills: [SettingsSkill]; let setup: WorkspaceClient.LocalSetup? }
    private var checked: Bool { desk.sealed && desk.has("setupSettings") }

    var body: some View {
        SettingsPage(title: SettingsPlace.profile.title(ui), back: back) {
            if let found { page(found) } else if let problem { SettingsTrouble(error: problem) { attempt += 1 } }
        }
        .task(id: "\(attempt) \(desk.state != nil) \(desk.heard("settings")) \(desk.heard("skills"))") { await load() }
    }

    private func load() async {
        guard desk.state != nil else { return }
        nonisolated struct Memory: Decodable { let text: String }
        nonisolated struct Skills: Decodable { let skills: [SettingsSkill] }
        do {
            let client = desk.client
            async let memory: Memory = client.get("settings/memory")
            async let skills: Skills = client.get("skills")
            let setup = checked ? try await client.localSetup() : nil
            let next = try await Found(memory: memory.text, skills: skills.skills, setup: setup)
            guard !Task.isCancelled else { return }
            (found, problem) = (next, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    @ViewBuilder private func page(_ found: Found) -> some View {
        let memory = found.memory.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        SettingsFootnote(ui["workspaceSettingsBody", ["host": desk.state?.host.id ?? ""]], inset: 0, top: 0).accessibilityIdentifier("workspace.workspace-scope")
        SettingsGroup {
            row(ui["profileName"], found.setup?.review.name ?? desk.state?.profile.name ?? "", ui["edit"], "profile-edit") { rename(found.setup) }
            row(ui["memory"], memory.isEmpty ? ui["memoryEmpty"] : memory.count > 140 ? memory.prefix(140) + "…" : memory, ui["manage"], "memory-manage") { remember(found.memory) }
            row(ui["importConversation"], ui["importConversationBody"], ui["chooseFile"], "import-conversation") { bring() }.settingsDisabled(busy)
        }
        Text(verbatim: ui["skills"]).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).padding(.top, 20).accessibilityAddTraits(.isHeader)
        SettingsFootnote(ui["skillsBody"], inset: 0)
        HStack(spacing: 8) {
            Button { write() } label: { HStack(spacing: 6) { GlyphIcon("plus", size: 16); Text(ui["newSkill"]) } }
                .buttonStyle(SettingsButtonStyle(kind: .primary, small: true, height: 44, accent: desk.session.palette)).accessibilityIdentifier("workspace.skill-new")
            Button { upload() } label: { HStack(spacing: 6) { GlyphIcon("upload", size: 16); Text(ui["uploadSkill"]) } }
                .buttonStyle(SettingsButtonStyle(small: true, height: 44)).settingsDisabled(busy).accessibilityIdentifier("workspace.skill-upload")
        }
        .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 2)
        SettingsSkillGroups(skills: found.skills) { attempt += 1 }
    }

    private func row(_ title: String, _ detail: some StringProtocol, _ label: String, _ id: String, _ action: @escaping () -> Void) -> some View {
        SettingsRow(title: title, detail: String(detail)) { Button(label, action: action).buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.\(id)") }
    }

    private func rename(_ setup: WorkspaceClient.LocalSetup?) {
        final class Draft { var uncertain = false }
        let draft = Draft(), ui = ui, desk = desk, client = desk.client
        Task {
            let saved = await desk.stage.form(ui["profileName"], fields: [.init(name: "name", label: ui["profileName"], value: setup?.review.name ?? desk.state?.profile.name ?? "", note: setup == nil ? nil : ui["profileNameShared"], limit: 60, id: "profile-name")],
                                              confirm: { ui[draft.uncertain ? "feedCheckRun" : "save"] }, id: "profile-dialog", protect: setup != nil) { given in
                let text = given["name"] ?? ""
                guard let setup else {
                    desk.apply(try await desk.keep { try await client.changeSettings("PUT", "settings/profile", ["name": .text(text)]) })
                    return
                }
                guard let name = WorkspaceClient.LocalSetup.name(text) else { throw SettingsForm.Refusal(ui["profileNameInvalid"]) }
                if draft.uncertain {
                    guard try await client.localSetup().review.name == name else { throw SettingsForm.Refusal(ui["profileNameChanged"]) }
                    return
                }
                if name == setup.review.name { return }
                do {
                    let reply = try await desk.keep { try await client.renameWorkspace(name, reviewed: setup) }
                    guard try await client.localSetup().review == reply.review else { throw SettingsForm.Refusal(ui["profileNameChanged"]) }
                } catch let failure as ComputerAPI.Failure where failure.status == 409 { throw SettingsForm.Refusal(ui["profileNameChanged"]) }
                catch let failure as ComputerAPI.Failure where (400..<500).contains(failure.status) && failure.status != 408 { throw failure }
                catch let refusal as SettingsForm.Refusal { throw refusal }
                catch {
                    draft.uncertain = true
                    throw SettingsForm.Refusal(ui["pfDefaultSaveUnknown"])
                }
            }
            if saved { desk.stage.say(ui["saved"]); await desk.load() }
            attempt += 1
        }
    }

    private func remember(_ text: String) {
        let desk = desk, ui = ui
        Task {
            guard await desk.stage.form(ui["memory"], message: ui["memoryBody"], fields: [.init(name: "text", label: ui["memory"], kind: .lines, value: text, id: "memory-input")], confirm: { ui["save"] }, id: "memory-dialog", submit: { given in
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "settings/memory", ["text": .text(given["text"] ?? "")]) }
            }) else { return }
            desk.stage.say(ui["saved"])
            attempt += 1
        }
    }

    // MARK: A chat from a file

    nonisolated struct Package: Decodable, Sendable { let token, title: String; let messages, artifacts: Int; let bytes: Int64; let services: [String]; let compacted: Bool }

    private func bring() {
        let types = ["conversation", "chat"].compactMap { UTType(filenameExtension: $0) }
        Task {
            guard let url = await desk.pick(types.isEmpty ? [.data] : types) else { return }
            busy = true
            defer { busy = false }
            let package: Package
            do {
                let open = url.startAccessingSecurityScopedResource()
                defer { if open { url.stopAccessingSecurityScopedResource() } }
                package = try JSONDecoder().decode(Package.self, from: try await desk.keep { try await desk.client.exchange("POST", "conversations/import", file: url, timeout: 120) })
            } catch {
                if desk.current { desk.stage.fail(ui["importFailed", ["reason": SettingsFailure.plain(error, ui)]]) }
                return
            }
            nonisolated struct Created: Decodable { let id: Int }
            final class Made { var id: Int? }
            let made = Made(), desk = desk
            _ = await desk.stage.form(ui["importConversation"], content: AnyView(SettingsPackage(package: package)), fields: [], confirm: { [ui] in ui["addConversation"] }, id: "import-dialog") { _ in
                let created: Created = try await desk.keep { try await desk.client.change("POST", "conversations/import/\(package.token)") }
                made.id = created.id
            }
            guard let id = made.id else {
                let _: WorkspaceClient.Anything? = try? await desk.client.change("DELETE", "conversations/import/\(package.token)")
                return
            }
            guard desk.idle else { return }
            desk.close()
            desk.session.select(.side(id))
        }
    }

    // MARK: Skills

    private func write() {
        nonisolated struct Made: Decodable { let name: String }
        let desk = desk, ui = ui
        Task {
            guard await desk.stage.form(ui["newSkill"], fields: [.init(name: "name", label: ui["skillName"], hint: "trip-planner", id: "skill-name"), .init(name: "description", label: ui["skillWhen"], id: "skill-description"),
                                                                 .init(name: "instructions", label: ui["skillInstructions"], kind: .lines, rows: 8, id: "skill-instructions")], confirm: { ui["save"] }, id: "skill-dialog", submit: { given in
                let made: Made = try await desk.keep { try await desk.client.change("POST", "skills", .texts(given)) }
                desk.stage.say(ui["skillCreated", ["name": made.name]])
            }) else { return }
            attempt += 1
        }
    }

    private func upload() {
        nonisolated struct Made: Decodable { let name: String }
        Task {
            guard let url = await desk.pick(["md", "skill"].compactMap { UTType(filenameExtension: $0) }) else { return }
            busy = true
            defer { busy = false }
            do {
                let open = url.startAccessingSecurityScopedResource()
                defer { if open { url.stopAccessingSecurityScopedResource() } }
                let made = try JSONDecoder().decode(Made.self, from: try await desk.keep { try await desk.client.exchange("POST", "skills/import", file: url, timeout: 60) })
                desk.stage.say(ui["skillAdded", ["name": made.name]])
                attempt += 1
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

/// What a chat's file holds, before it is added.
private struct SettingsPackage: View {
    let package: SettingsProfile.Package
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        let size = package.bytes.formatted(.byteCount(style: .file).locale(ui.formatLocale))
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: package.title).font(.system(size: 17, weight: .semibold, design: .rounded)).frame(minHeight: 22)
            Text(verbatim: package.messages == 1 ? ui["importMessage"] : ui["importMessages", ["count": ui.count(package.messages)]]).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary)
            if package.artifacts > 0 {
                HStack(spacing: 6) {
                    GlyphIcon("file", size: 14)
                    Text(verbatim: package.artifacts == 1 ? ui["importFile", ["size": size]] : ui["importFiles", ["count": ui.count(package.artifacts), "size": size]]).pageText(15, 22.5)
                }
                .foregroundStyle(Theme.workspaceSecondary)
            }
            if package.compacted { note(ui["importCompacted"], [ui["importCompactedBody"]]) }
            if !package.services.isEmpty { note(ui["importServices"], [package.services.joined(separator: ", "), ui["importServicesBody"]]) }
        }
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.import-summary")
    }

    private func note(_ title: String, _ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title).pageText(14, 19, .bold)
            ForEach(lines, id: \.self) { Text(verbatim: $0).pageText(14, 19).foregroundStyle(Theme.settingsNote) }
        }
        .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular)).padding(.top, 6)
    }
}

nonisolated struct SettingsSkill: Decodable, Identifiable, Sendable {
    struct Learned: Decodable, Sendable { let site, from: String?; let at: String }
    let name, description, source: String
    let enabled, deletable: Bool
    let lastUsedAt: Double?
    let removalRevision: String?
    let learned: Learned?
    var id: String { name }
}

/// The skills by where they come from, with their switches.
struct SettingsSkillGroups: View {
    let skills: [SettingsSkill]
    let changed: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var turned: [String: Bool] = [:]
    @State private var saving = Set<String>()

    var body: some View {
        let groups = Dictionary(grouping: skills.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, by: \.source)
        let others = groups.keys.filter { $0 != "profile" && $0 != "system" }.sorted()
        SettingsGroup(title: ui["yourSkills"]) {
            if let mine = groups["profile"] { ForEach(mine, content: row) }
            else { Text(verbatim: ui["noSkills"]).pageText(14, 20).foregroundStyle(Theme.settingsNote).padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 48, alignment: .leading).accessibilityIdentifier("workspace.skills-empty") }
        }
        ForEach(others + (groups["system"] == nil ? [] : ["system"]), id: \.self) { source in
            SettingsGroup(title: source == "system" ? ui["systemSkills"] : source == "local" ? ui["localRepository"] : source) { ForEach(groups[source] ?? [], content: row) }
        }
    }

    private func row(_ skill: SettingsSkill) -> some View {
        let on = turned[skill.name] ?? skill.enabled
        return HStack(spacing: 6) {
            Button { SettingsSkillSheet.open(desk, skill.name, closed: changed) } label: {
                HStack(alignment: .center, spacing: 12) {
                    GlyphIcon("book", size: 18).foregroundStyle(Theme.settingsNote).frame(width: 36, height: 36).background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 8, style: .circular))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: skill.name).pageText(15, 20, .semibold)
                        Text(verbatim: skill.description).pageText(13, 18).foregroundStyle(Theme.settingsNote).lineLimit(2)
                        Text(verbatim: skill.lastUsedAt.map { ui["lastUsed", ["time": ui.ago($0)]] } ?? ui["notUsed"]).pageText(13, 18).foregroundStyle(Theme.settingsNote)
                    }
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                }
                .opacity(on ? 1 : 0.55).padding(.trailing, 6).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.skill-open.\(skill.name)")
            Toggle(ui["skillToggle", ["name": skill.name]], isOn: Binding(get: { on }, set: { turn(skill, $0) })).labelsHidden().toggleStyle(SettingsSwitch(accent: desk.session.palette)).accessibilityIdentifier("workspace.skill-toggle.\(skill.name)")
            if skill.deletable {
                SettingsMore(name: skill.name, id: "skill-menu.\(skill.name)", size: 20) { [.init(title: ui["delete"], id: "skill-delete", glyph: "trash", danger: true) { remove(skill) }] }
            } else { Color.clear.frame(width: 36, height: 36).accessibilityHidden(true) }
        }
        .padding(.horizontal, 20).padding(.vertical, 14).settingsLine(left: 20, right: 20)
    }

    private func turn(_ skill: SettingsSkill, _ on: Bool) {
        guard !saving.contains(skill.name) else { return }
        saving.insert(skill.name)
        turned[skill.name] = on
        Task {
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "skills/\(skill.name)/enabled", ["enabled": .flag(on)]) } }
            catch {
                turned[skill.name] = !on
                if desk.current { desk.stage.fail(error, ui) }
            }
            saving.remove(skill.name)
        }
    }

    private func remove(_ skill: SettingsSkill) {
        Task {
            guard await desk.stage.ask(ui["deleteSkillTitle", ["name": skill.name]], ui[skill.learned?.site == nil ? "deleteSkillBody" : "deleteLearnedSkillBody"], confirm: ui["delete"], danger: true, id: "skill-delete-confirm") else { return }
            do {
                let path = "skills/\(skill.name)"
                let _: WorkspaceClient.Anything = try await desk.keep {
                    if let revision = skill.removalRevision { try await desk.client.change("DELETE", path + "/personal", ["expectedRevision": .text(revision), "confirm": true]) } else { try await desk.client.change("DELETE", path) }
                }
                changed()
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

/// What a skill does, and changing it.
struct SettingsSkillSheet: View {
    let name: String
    let close: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var skill: Detail?
    @State private var missing = false
    @State private var attempt = 0

    nonisolated struct Detail: Decodable, Sendable { let name, description, instructions, revision: String; let editable: Bool; let learned: SettingsSkill.Learned? }

    static func open(_ desk: SettingsDesk, _ name: String, closed: @escaping () -> Void) {
        desk.stage.present(width: 520, closed: closed) { close in SettingsSkillSheet(name: name, close: close) }
    }

    var body: some View {
        SettingsSheet(title: "/\(name)", id: "skill", inset: 24, top: 6, tool: skill?.editable == true ? .init(title: ui["edit"], glyph: "pencil", id: "skill-edit") { edit() } : nil, close: close) {
            if let skill {
                VStack(alignment: .leading, spacing: 14) {
                    if !skill.description.isEmpty { Text(verbatim: skill.description).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) }
                    if let learned = skill.learned {
                        let time = SettingsMoment.date(learned.at).map { ui.when($0) } ?? ""
                        Text(verbatim: learned.site.map { ui["skillLearnedFrom", ["site": $0, "time": time]] } ?? ui["skillLearnedFromChats", ["time": time]]).pageText(13, 18).padding(.horizontal, 12).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, alignment: .leading).background(Color(light: 0xEAEAEA, dark: 0x414344), in: RoundedRectangle(cornerRadius: 12, style: .circular)).accessibilityIdentifier("workspace.skill-learned")
                    }
                    WorkspaceText(text: skill.instructions, markdown: true, style: .sheet).accessibilityIdentifier("workspace.skill-instructions")
                }
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            } else if missing { Text(verbatim: ui["skillUnavailable"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.skill-unavailable") }
            else { ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(24) }
        }
        .task(id: "\(attempt) \(desk.heard("skills"))") {
            do { let next: Detail = try await desk.client.get("skills/\(name)"); skill = next }
            catch {
                guard !Task.isCancelled else { return }
                missing = skill == nil
                if (error as? ComputerAPI.Failure)?.status != 404 { desk.stage.fail(error, ui) }
            }
        }
    }

    private func edit() {
        guard let skill else { return }
        let desk = desk, ui = ui
        Task {
            guard await desk.stage.form(ui["editSkill"], fields: [.init(name: "description", label: ui["skillWhen"], value: skill.description, id: "skill-description-field"),
                                                                  .init(name: "instructions", label: ui["skillInstructions"], kind: .lines, value: skill.instructions, rows: 10, id: "skill-instructions-field")], confirm: { ui["save"] }, id: "skill-editor", submit: { given in
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "skills/\(skill.name)", ["description": .text(given["description"] ?? ""), "instructions": .text(given["instructions"] ?? ""), "revision": .text(skill.revision)]) }
            }) else { return }
            desk.stage.say(ui["saved"])
            attempt += 1
        }
    }
}

// MARK: - About

struct SettingsAbout: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        SettingsPage(title: SettingsPlace.about.title(ui), back: back) {
            if let state = desk.state {
                SettingsCard {
                    SettingsRow(title: ui["hostName"], detail: state.host.id)
                    SettingsRow(title: ui["version"], detail: state.host.version)
                    SettingsRow(title: ui["storage"], detail: ui["storageOnComputer"]) {
                        Button(ui["copy"]) { SettingsClipboard.copy(state.storage); desk.stage.say(ui["copied"]) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.about-storage-copy")
                    }
                }
                SettingsGroup { SettingsDrill(title: ui["whatsNew"], id: "whats-new-row") { desk.stage.present(width: 520) { close in SettingsReleases(close: close) } } }
            } else if let trouble = desk.trouble { SettingsTrouble(error: trouble) { await desk.load() } }
        }
    }
}

/// What came with each version.
private struct SettingsReleases: View {
    let close: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        SettingsSheet(title: ui["whatsNew"], id: "whats-new", close: close) {
            ForEach(Array(WorkspaceStrings.releases.enumerated()), id: \.offset) { index, release in
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: date(release.day)).pageText(14, 21, .medium).foregroundStyle(Theme.workspaceSecondary).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(Array((ui.code == "zh-Hans" ? release.zh : release.en).enumerated()), id: \.offset) { at, text in
                            HStack(alignment: .top, spacing: 0) {
                                Text(verbatim: "\(at + 1).").pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).monospacedDigit().frame(width: 17.5, alignment: .trailing).padding(.trailing, 4.5)
                                Text(verbatim: text).pageText(15, 21).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                .padding(.top, index == 0 ? 0 : 24)
            }
            Button(action: close) { Text(ui["gotIt"]).pageText(14, 20, .medium).frame(maxWidth: .infinity).frame(height: 50).foregroundStyle(desk.session.palette.ink).background(desk.session.palette.fill, in: Capsule(style: .circular)) }
                .buttonStyle(WorkspacePress()).padding(.top, 28).accessibilityIdentifier("workspace.whats-new-done")
        }
    }

    private func date(_ day: String) -> String {
        var style = Date.FormatStyle(date: .long, time: .omitted, locale: ui.formatLocale)
        style.timeZone = .gmt
        return (try? Date("\(day)T12:00:00Z", strategy: .iso8601))?.formatted(style) ?? day
    }
}
