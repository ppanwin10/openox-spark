import SwiftUI
import UniformTypeIdentifiers

/// Decision 0313: the places of the Settings, by the page's own addresses (apps/linux/web/settings.ts).
enum SettingsPlace: String {
    case general, browser, services, secrets, permissions, security, data, voice, help, legal
    case models, connections, profile, repositories, about, websearch, shopping, voiceinput

    static let tabs: [Self] = [.general, .browser, .services, .secrets, .permissions, .security, .data, .voice, .help, .legal]

    var tab: Self {
        switch self {
        case .websearch, .shopping: .browser
        case .voiceinput: .voice
        case .models, .connections, .profile, .repositories, .about: .general
        default: self
        }
    }

    var glyph: String {
        switch self {
        case .browser: "globe"
        case .services: "grid"
        case .secrets: "safe"
        case .permissions: "hand"
        case .security: "devices"
        case .data: "lock"
        case .voice: "phone"
        case .help: "help"
        case .legal: "shieldCheck"
        default: "gear"
        }
    }

    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .general: ui["settingsGeneral"]
        case .browser: ui["browserPill"]
        case .services: ui["museConnectors"]
        case .secrets: ui["museSecureStore"]
        case .permissions: ui["permissions"]
        case .security: ui["devices"]
        case .data: ui["museDataControls"]
        case .voice: ui["museVoiceAvatar"]
        case .help: ui["museHelpSupport"]
        case .legal: ui["museLegalInfo"]
        case .models: ui["models"]
        case .connections: ui["hostConnections"]
        case .profile: ui["settingsProfile"]
        case .repositories: ui["repositories"]
        case .about: ui["settingsAbout"]
        case .websearch: ui["museSearch"]
        case .shopping: ui["shopStores"]
        case .voiceinput: ui["voiceInput"]
        }
    }
}

/// What the Settings keep while the window is open, as the page keeps it for its session: where they open, what the Host last said, and requests
/// whose end isn't known. Never what someone wrote.
@MainActor @Observable
final class SettingsMemory {
    /// Where they were last asked to open, and how often that was: the same address again is a new opening.
    private(set) var address = "settings"
    private(set) var openings = 0
    func open(_ address: String) { self.address = address; openings += 1 }
    @ObservationIgnored var state: SettingsState?
    @ObservationIgnored var leaving = false
    @ObservationIgnored var requests: [String: [String: String]] = [:]
    /// How often the Host said that something of this kind changed.
    private(set) var heard: [String: Int] = [:]
    func hear(_ kind: String) { heard[kind, default: 0] += 1 }
}

/// The open Settings: where they are, what the Host says, and what is on its way.
@MainActor @Observable
final class SettingsDesk {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let stage = SettingsStage()
    private(set) var state: SettingsState?
    private(set) var trouble: (any Error)?
    private(set) var place: SettingsPlace?
    /// What the address asked for, once.
    private(set) var asked: [String: String] = [:]
    private(set) var visit = 0
    private(set) var pending = 0
    /// Set by a page that can't be left yet.
    @ObservationIgnored var held: () -> Bool = { false }

    init(client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
        state = session.settings.state?.profile.id == client.connection ? session.settings.state : nil
        go(to: session.settings.address)
        stage.close = { [weak self] in self?.close() }
    }

    var ui: WorkspaceStrings { session.ui }
    /// Nobody between here and the Host can read what is sent. Passwords and keys go no other way.
    var sealed: Bool { session.host.origin.scheme == "https" || HostAddress.isLoopback(session.host.origin) }
    func heard(_ kind: String) -> Int { session.settings.heard[kind] ?? 0 }
    var current: Bool { session.uses(client) && session.settingsPresented }
    var idle: Bool { pending == 0 && !session.saving && !session.sending && !held() }

    func has(_ feature: String) -> Bool { state?.has(feature) == true }

    func load() async {
        do { apply(try await client.settingsState()); trouble = nil }
        catch { if !Task.isCancelled, current { trouble = error } }
    }

    func apply(_ next: SettingsState) {
        state = next
        session.settings.state = next
        session.settingsChanged(next)
    }

    /// Counts what is on its way, so that nothing leaves before its answer.
    func keep<Answer>(_ work: () async throws -> Answer) async rethrows -> Answer {
        pending += 1
        defer { pending -= 1 }
        return try await work()
    }

    /// Sends a change of the Settings themselves and shows what the Host then says. False, and said, where it didn't go through.
    @discardableResult
    func change(_ method: String, _ path: String, _ body: SettingsPayload = [:]) async -> Bool {
        do {
            let next = try await keep { try await client.changeSettings(method, path, body) }
            guard current else { return false }
            apply(next)
            return true
        } catch {
            if current { stage.fail(error, ui) }
            return false
        }
    }

    func go(_ next: SettingsPlace?, asked: [String: String] = [:]) {
        guard pending == 0, !held() else { return }
        self.asked = asked
        place = next
        visit += 1
        stage.closeMenu()
    }

    func go(to address: String) {
        let parts = address.split(separator: "?", maxSplits: 1), path = parts[0].split(separator: "/").map(String.init)
        var asked: [String: String] = [:]
        if parts.count == 2 {
            for item in URLComponents(string: "?" + parts[1])?.queryItems ?? [] { asked[item.name] = item.value ?? "" }
        }
        if path.count > 2 { asked["path"] = path.dropFirst(2).joined(separator: "/") }
        go(path.count > 1 ? SettingsPlace(rawValue: path[1]) : nil, asked: asked)
    }

    func take(_ name: String) -> String? { asked.removeValue(forKey: name) }

    func close() {
        guard idle else { return }
        stage.clear()
        session.settingsPresented = false
    }

    // MARK: Files and pages of the Host

    private(set) var picking: (types: [UTType], done: (URL?) -> Void)?
    private(set) var saving: (file: SettingsFile, name: String, done: (Bool) -> Void)?
    /// A page of the Host's own browser, shown above the Settings.
    var viewing: WorkspaceClient.BrowserTask?

    func pick(_ types: [UTType]) async -> URL? {
        guard picking == nil else { return nil }
        return await withCheckedContinuation { done in picking = (types, { done.resume(returning: $0) }) }
    }
    func picked(_ url: URL?) { let done = picking?.done; picking = nil; done?(url) }

    /// Asks where to keep a file. False where it was left.
    @discardableResult func save(_ data: Data, name: String) async -> Bool {
        guard saving == nil else { return false }
        return await withCheckedContinuation { done in saving = (SettingsFile(data: data), name, { done.resume(returning: $0) }) }
    }
    func saved(_ kept: Bool) { let done = saving?.done; saving = nil; done?(kept) }

    func view(_ page: UUID, for name: String) { viewing = .signIn(page, for: name) }

    /// Closes the Settings and goes to another page of the workspace.
    func leave(to path: String) {
        guard idle else { return }
        close()
        session.navigate(path)
    }
}

nonisolated struct SettingsFile: FileDocument {
    static let readableContentTypes: [UTType] = [.data]
    let data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct WorkspaceSettingsView: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var desk: SettingsDesk

    init(client: WorkspaceClient, session: WorkspaceSession, index: WorkspaceClient.Index) {
        self.client = client
        self.session = session
        self.index = index
        _desk = State(initialValue: SettingsDesk(client: client, session: session))
    }

    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Group {
            #if os(macOS)
            GeometryReader { bounds in
                let wide = bounds.size.width >= 900
                ZStack {
                    Color.black.opacity(scheme == .dark ? 0.4 : 0.1).contentShape(Rectangle()).onTapGesture { desk.close() }.accessibilityHidden(true)
                    frame(wide: wide)
                        .frame(width: wide ? 800 : bounds.size.width, height: wide ? min(600, max(1, bounds.size.height - 40)) : bounds.size.height)
                        .clipShape(RoundedRectangle(cornerRadius: wide ? 32 : 0, style: .circular))
                        .settingsCovered(!desk.stage.layers.isEmpty)
                    SettingsLayers(stage: desk.stage)
                }
                .frame(width: bounds.size.width, height: bounds.size.height)
            }
            .ignoresSafeArea()
            #else
            ZStack {
                frame(wide: false).settingsCovered(!desk.stage.layers.isEmpty)
                SettingsLayers(stage: desk.stage)
            }
            .presentationBackground(Theme.settingsBackground)
            #endif
        }
        .environment(desk).environment(desk.stage).environment(\.settingsAccent, session.palette)
        // Any spacing of its own keeps brackets and quotes as wide among Chinese words as they are on the page.
        .kerning(0.001)
        .foregroundStyle(Theme.settingsText)
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("workspace.settings-panel").accessibilityAction(.escape) { desk.close() }
        .interactiveDismissDisabled(!desk.idle)
        .fileImporter(isPresented: Binding(get: { desk.picking != nil }, set: { if !$0 { desk.picked(nil) } }), allowedContentTypes: desk.picking?.types ?? [.data]) { desk.picked(try? $0.get()) }
        .fileExporter(isPresented: Binding(get: { desk.saving != nil }, set: { if !$0 { desk.saved(false) } }), document: desk.saving?.file, contentType: .data, defaultFilename: desk.saving?.name) { desk.saved((try? $0.get()) != nil) }
        .sheet(item: $desk.viewing) { page in
            WorkspaceBrowserViewer(client: client, session: session, item: page, control: true)
                #if os(macOS)
                .frame(minWidth: 460, idealWidth: 860, maxWidth: 1180, minHeight: 380, idealHeight: 640, maxHeight: 860)
                #endif
        }
        .task { await desk.load() }
        // Asked for again while they are open, or before they were gone.
        .onChange(of: session.settings.openings) { if desk.idle { desk.stage.clear(); desk.go(to: session.settings.address) } }
        .onDisappear { desk.stage.clear() }
    }

    private func frame(wide: Bool) -> some View {
        let place = desk.place ?? (wide ? .general : nil)
        return HStack(spacing: 0) {
            if wide || place == nil { SettingsTabs(wide: wide, place: place) }
            if let place {
                SettingsRoot(place: place, index: index)
                    .id(desk.visit).environment(\.settingsBack, wide && place.tab == place ? nil : { desk.go(place.tab == place ? nil : place.tab) })
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.settingsBackground)
        .overlay(alignment: .bottom) { SettingsSayings(stage: desk.stage).frame(maxWidth: 420).padding(16) }
        .environment(\.settingsWide, wide)
    }
}

private struct SettingsBack: EnvironmentKey { static let defaultValue: (() -> Void)? = nil }
extension EnvironmentValues {
    /// Where a page's own "Back" goes, if it has one.
    var settingsBack: (() -> Void)? { get { self[SettingsBack.self] } set { self[SettingsBack.self] = newValue } }
}

/// One of the Settings' pages.
private struct SettingsRoot: View {
    let place: SettingsPlace
    let index: WorkspaceClient.Index
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        switch place {
        case .general: SettingsGeneral(index: index)
        case .models: SettingsModels()
        case .services: SettingsServices(index: index)
        case .repositories: SettingsRepositories()
        case .permissions: SettingsRulesPage()
        case .browser: SettingsBrowser(index: index)
        case .websearch: SettingsWebSearch()
        case .shopping: SettingsShopping()
        case .secrets: SettingsStore()
        case .security: SettingsDevices()
        case .data: SettingsData()
        case .voice: SettingsVoice()
        case .voiceinput: SettingsVoiceInput()
        case .connections: SettingsConnections()
        case .profile: SettingsProfile()
        case .about: SettingsAbout()
        case .help: SettingsHelp()
        case .legal: SettingsLegal()
        }
    }
}

// MARK: - The list at its side

private struct SettingsTabs: View {
    let wide: Bool
    let place: SettingsPlace?
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var hovered: SettingsPlace?
    @FocusState private var focused: SettingsPlace?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(ui["settings"]).pageText(wide ? 17.5 : 17, 24, .semibold).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                if !wide {
                    Button { desk.close() } label: { GlyphIcon("close", size: 20).frame(width: 44, height: 44).contentShape(Circle()) }
                        .buttonStyle(WorkspacePress()).settingsShortcut(.cancelAction).accessibilityLabel(ui["close"]).accessibilityIdentifier("workspace.settings-close").padding(-8)
                }
            }
            .padding(.horizontal, 7).frame(minHeight: 28).padding(.bottom, 16)
            ScrollView {
                VStack(spacing: wide ? 4 : 0) { ForEach(SettingsPlace.tabs, id: \.self, content: tab) }
            }
            .scrollBounceBehavior(.basedOnSize)
            SettingsSignOut(wide: wide)
        }
        .padding(16).frame(width: wide ? 223 : nil).frame(maxHeight: .infinity)
        .overlay(alignment: .trailing) { if wide { Theme.settingsRound.frame(width: 1).offset(x: 1).accessibilityHidden(true) } }
        .padding(.trailing, wide ? 1 : 0)
    }

    private func tab(_ id: SettingsPlace) -> some View {
        let chosen = place?.tab == id
        return Button { desk.go(id) } label: { SettingsTabLabel(glyph: id.glyph, title: id.title(ui), wide: wide, chosen: chosen, hovered: hovered == id) }
            .buttonStyle(WorkspacePress()).focused($focused, equals: id).focusEffectDisabled()
            .overlay { if focused == id { RoundedRectangle(cornerRadius: 8, style: .circular).strokeBorder(Theme.link, lineWidth: 2) } }
            .onHover { hovered = $0 ? id : hovered == id ? nil : hovered }
            .accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("workspace.destination.settings/\(id.rawValue)")
    }
}

private struct SettingsTabLabel: View {
    let glyph, title: String
    let wide: Bool
    var chosen = false
    let hovered: Bool
    var body: some View {
        HStack(spacing: 11) {
            GlyphIcon(glyph, size: 16, line: 1.5)
            Text(verbatim: title).pageText(wide ? 14 : 16, wide ? 20 : 22).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 10).frame(height: wide ? 32 : 48)
        .background(chosen ? Theme.settingsCard : hovered ? Theme.settingsHover : .clear, in: RoundedRectangle(cornerRadius: 8, style: .circular)).contentShape(Rectangle())
    }
}

/// Ends this device's session at the Host, after asking; what the Host keeps stays. Where the answer didn't come, it only looks again.
private struct SettingsSignOut: View {
    let wide: Bool
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var said: (id: String, text: String)?
    @State private var working = false
    @State private var hovered = false

    var body: some View {
        let checking = desk.session.settings.leaving
        VStack(alignment: .leading, spacing: 0) {
            if let note = said ?? (checking ? ("signout-unknown", unknown) : nil) {
                Text(verbatim: note.text).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8).padding(.vertical, 10).accessibilityIdentifier("workspace.\(note.id)")
            }
            Button { Task { await leave() } } label: {
                SettingsTabLabel(glyph: "logout", title: checking ? ui["feedCheckRun"] : ui["museLogOut"], wide: wide, hovered: hovered && !working).frame(minHeight: 44)
            }
            .buttonStyle(WorkspacePress()).disabled(working).opacity(working ? 0.4 : 1).onHover { hovered = $0 }
            .accessibilityIdentifier(checking ? "workspace.signout-check" : "workspace.settings-logout")
        }
    }

    private var unknown: String { ui["signOutUnknown"] }
    private var held: (String, String) { ("signout-held", ui["signOutHeld"]) }
    private var clear: Bool { desk.current && desk.idle && !desk.session.holdsSignOut }

    private func leave() async {
        guard !working else { return }
        working = true
        said = nil
        defer { working = false }
        let memory = desk.session.settings, client = desk.client
        if !memory.leaving {
            guard clear, let state = desk.state else { said = held; return }
            let local = client.device == "local-host"
            guard await desk.stage.ask(ui["signOutReviewTitle", ["host": state.host.id]],
                                       local ? ui["signOutLocal"]
                                           : ui["signOutPaired"],
                                       confirm: ui["museLogOut"], danger: true) else { return }
            guard clear else { said = held; return }
            memory.leaving = true
            do { try await desk.keep { try await client.signOut() } } catch { /* The session itself says how it ended. */ }
        }
        do {
            let paired = try await client.stillPaired()
            memory.leaving = false
            if paired { said = ("signout-still-paired", ui["signOutPairedStill"]) } else { desk.session.signedOut() }
        } catch { said = ("signout-unknown", unknown) }
    }
}

// MARK: - General

private struct SettingsGeneral: View {
    let index: WorkspaceClient.Index
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.settingsWide) private var wide
    @Environment(\.workspaceStrings) private var ui
    @State private var routines: [WorkspaceClient.Routine]?
    @State private var finishedLine: Bool?
    @State private var minutes: Int?
    @State private var read = false
    @State private var failed = false
    @State private var working: WorkspaceClient.Routine.Kind?
    /// A change of a brief whose end isn't known.
    @State private var unknown: [WorkspaceClient.Routine.Kind: String] = [:]
    @State private var saving: String?

    private var session: WorkspaceSession { desk.session }
    private var client: WorkspaceClient { desk.client }

    var body: some View {
        SettingsPage(title: SettingsPlace.general.title(ui), back: back) {
            if read || !index.routineSettings && !index.runLimits { content } else { SettingsPreview() }
        }
        .task { await refresh() }
    }

    @ViewBuilder private var content: some View {
        let look = session.appearance
        SettingsGroup(top: 0) {
            SettingsRow(title: ui["language"]) {
                SettingsChoice(label: ui["language"], options: WorkspaceAppearance.Language.allCases.map { .init(id: $0.rawValue, title: $0.title(ui)) },
                               value: (look?.language ?? .auto).rawValue, id: "setting-language") { value in
                    if let language = WorkspaceAppearance.Language(rawValue: value) { choose(.language(language)) }
                }
                .settingsDisabled(look?.offersLanguage != true)
            }
        }
        SettingsGroup(title: ui["appearance"]) {
            HStack(spacing: 12) {
                SettingsWords(title: ui["museMode"])
                HStack(spacing: 0) { ForEach(WorkspaceAppearance.Mode.allCases, id: \.self) { mode($0, chosen: (look?.mode ?? .system) == $0) } }
                    .padding(2).background(Color(light: 0xD6D6D6, dark: 0x595B5E), in: Capsule(style: .circular))
            }
            .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 56).settingsLine()
            colors(look?.accent ?? .auto).settingsLine()
        }
        .disabled(look == nil)
        if let order = session.index?.order, let removed = order.removed {
            let pages = WorkspaceClient.Order.removable.filter { order.all.contains($0) || removed.contains($0) }
            if !pages.isEmpty {
                SettingsGroup(title: ui["appTabsShown"]) {
                    ForEach(pages, id: \.self) { key in
                        SettingsToggle(title: WorkspaceDestination(key, in: index, ui: ui).title, on: !removed.contains(key),
                                       id: "tab-shown-\(key)", accent: session.palette, off: session.saving || session.loading) { on in
                            session.setTab(key, shown: on)
                        }
                    }
                }
                SettingsFootnote(ui["appTabsShownNote"])
                if let problem = session.orderProblem { SettingsFootnote(ui(problem)) }
            }
        }
        if let shown = index.showActivity {
            SettingsGroup {
                SettingsToggle(title: ui["showActivity"], detail: ui["showActivityBody"],
                               on: session.index?.showActivity ?? shown, id: "show-activity", accent: session.palette, off: saving == "show-activity") { on in
                    Task { saving = "show-activity"; await desk.change("PUT", "settings/show-activity", ["enabled": .flag(on)]); saving = nil }
                }
            }
        }
        if let help = index.automaticHelp {
            let on = session.index?.automaticHelp ?? help
            SettingsGroup {
                SettingsToggle(title: ui["automaticHelp"],
                               detail: on ? ui["automaticHelpOn"]
                                   : ui["automaticHelpOff"],
                               on: on, id: "automatic-help", accent: session.palette, off: saving == "automatic-help") { next in
                    Task { saving = "automatic-help"; await desk.change("PUT", "settings/quiet-discovery", ["enabled": .flag(next)]); saving = nil }
                }
            }
        }
        if index.notificationSettings {
            SettingsGroup { SettingsDrill(title: ui["notificationsThisDevice"], id: "settings-notifications") { SettingsNotices.open(desk) } }
        }
        if index.routineSettings {
            if let routines { ForEach(routines) { brief($0) } }
            else if failed {
                SettingsGroup {
                    SettingsRow(title: ui["routinesUnavailable"]) {
                        Button(ui["connTryAgain"]) { Task { await refresh() } }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.routine-retry")
                    }
                }
            }
        }
        if let finishedLine {
            SettingsGroup(title: ui["finishedLine"]) {
                SettingsToggle(title: ui["finishedLineTitle"],
                               detail: ui[finishedLine ? "finishedLineOnBody" : "finishedLineOffBody"],
                               on: finishedLine, id: "finished-line", accent: session.palette, off: saving == "finished-line") { on in
                    set("finished-line", said: ui[on ? "finishedLineOn" : "finishedLineOff"]) { try await client.setFinishedLine(on); self.finishedLine = on }
                }
            }
            SettingsFootnote(ui["finishedLineWhere"])
        }
        if let minutes {
            SettingsGroup(title: ui["longRuns"]) {
                SettingsRow(title: ui["longRunsTitle"]) {
                    SettingsChoice(label: ui["longRunsTitle"], options: [
                        .init(id: "30", title: ui["longRuns30"]), .init(id: "60", title: ui["longRuns60"]), .init(id: "120", title: ui["longRuns120"]),
                        .init(id: "240", title: ui["longRuns240"]), .init(id: "480", title: ui["longRuns480"]),
                    ], value: String(minutes), id: "run-limit") { value in
                        guard let next = Int(value) else { return }
                        set("run-limit") { try await client.setRunLimit(next); self.minutes = next }
                    }
                    .settingsDisabled(saving == "run-limit")
                }
            }
            SettingsFootnote(ui["longRunsWhere"])
        }
        SettingsGroup(title: ui["museAdvanced"]) {
            link(.models, value: desk.state.map { $0.modelLabel($0.defaultModel ?? $0.unavailableDefault, empty: ui["awayChooseModel"], ui) })
            if desk.state?.modelUsage == true { SettingsDrill(title: ui["usageTitle"], id: "destination.settings/usage") { desk.go(.models, asked: ["usage": "general"]) } }
            link(.connections)
            link(.profile)
            link(.repositories)
            link(.about)
        }
        SettingsFootnote(ui["generalSettingsScope"], inset: 0, last: 8)
    }

    private func link(_ place: SettingsPlace, value: String? = nil) -> some View {
        SettingsDrill(title: place.title(ui), id: "destination.settings/\(place.rawValue)", value: value) { desk.go(place) }
    }

    // MARK: Appearance

    private func choose(_ choice: WorkspaceAppearance.Choice) {
        Task {
            if session.appearanceStatus == .unavailable { await session.checkAppearance(using: client) }
            await session.checkAppearance(using: client, choosing: choice)
            guard desk.current, session.appearance.map(choice.matches) != true else { return }
            if case .language = choice { desk.stage.fail(ui["languageNotChanged"]) } else { desk.stage.fail(ui("Couldn’t confirm the appearance on this device.")) }
        }
    }

    private func mode(_ mode: WorkspaceAppearance.Mode, chosen: Bool) -> some View {
        Button { choose(.mode(mode)) } label: {
            GlyphIcon(mode == .light ? "sun" : mode == .dark ? "moon" : "monitor", size: 18).foregroundStyle(chosen ? Theme.settingsText : Theme.settingsNote)
                .frame(width: wide ? 30 : 44, height: wide ? 32 : 44).background(chosen ? Color(light: 0xF9F9F9, dark: 0x727477) : .clear, in: Ellipse()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(mode.title(ui)).help(mode.title(ui)).accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("workspace.appearance.mode.\(mode.rawValue)")
    }

    private func colors(_ chosen: WorkspaceAppearance.Accent) -> some View {
        let layout = wide ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        return layout {
            SettingsWords(title: ui["museThemeColor"])
            if wide {
                HStack(spacing: 0) { ForEach(WorkspaceAppearance.Accent.allCases, id: \.self) { swatch($0, chosen: chosen == $0) } }.padding(.trailing, 2)
            } else {
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(44), spacing: 8), count: 5), spacing: 8) {
                    ForEach(WorkspaceAppearance.Accent.allCases, id: \.self) { swatch($0, chosen: chosen == $0) }
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 56)
    }

    private func swatch(_ accent: WorkspaceAppearance.Accent, chosen: Bool) -> some View {
        Button { choose(.accent(accent)) } label: {
            ZStack {
                if accent == .auto {
                    Circle().fill(Color(light: 0x1893FF, dark: 0x1893FF)).overlay { Image("Mark").resizable().scaledToFill().clipShape(Circle()) }.frame(width: 24, height: 24)
                } else {
                    Circle().fill(accent.fill).overlay { Circle().strokeBorder(.white.opacity(0.2)) }.frame(width: 24, height: 24)
                    if chosen { Circle().stroke(Theme.workspaceSecondary, lineWidth: 2).frame(width: 30, height: 30) }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if chosen, accent == .auto {
                    GlyphIcon("check", size: 8).foregroundStyle(Theme.settingsText).frame(width: 12, height: 12).background(Color.workspaceBackground, in: Circle())
                        .overlay { Circle().strokeBorder(Theme.settingsNote) }.offset(x: 6, y: 4)
                }
            }
            .frame(width: wide ? 32 : 44, height: wide ? 32 : 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(accent.title(ui)).help(accent.title(ui)).accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier("workspace.appearance.accent.\(accent.rawValue)")
    }

    // MARK: What the Host keeps

    private func refresh() async {
        async let limit = index.runLimits ? try? client.preferences(index) : nil
        var briefs: [WorkspaceClient.Routine]?
        if index.routineSettings { briefs = try? await client.routines() }
        let options = await limit
        guard !Task.isCancelled, desk.current else { return }
        failed = index.routineSettings && briefs == nil
        routines = briefs
        finishedLine = options?.finishedLine ?? nil
        minutes = options?.minutes ?? nil
        unknown = [:]
        read = true
    }

    private func set(_ id: String, said: String? = nil, _ work: @escaping () async throws -> Void) {
        guard saving == nil else { return }
        saving = id
        Task {
            do {
                try await desk.keep(work)
                if let said { desk.stage.say(said) }
            } catch { if desk.current { desk.stage.fail(error, ui) } }
            saving = nil
        }
    }

    // MARK: The daily briefs

    private func brief(_ item: WorkspaceClient.Routine) -> some View {
        let morning = item.kind == .morning, id = morning ? "daily-note" : "wrap-up", busy = working == item.kind, still = item.waiting || busy
        return VStack(alignment: .leading, spacing: 0) {
            SettingsGroup(title: morning ? ui["dailyNote"] : ui["wrapUp"]) {
                if let problem = unknown[item.kind] {
                    HStack(spacing: 12) {
                        Text(verbatim: problem).pageText(14, 21).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        Button(ui["feedCheckRun"]) { Task { await refresh() } }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.\(id)-check")
                    }
                    .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56)
                } else {
                    SettingsToggle(title: ui[morning ? "dailyNoteTitle" : "wrapUpTitle"], detail: status(item), on: item.enabled, id: "\(id)-switch",
                                   accent: session.palette) { _ in act(item, run: false) }
                        .contentShape(Rectangle()).onTapGesture { act(item, run: false) }.disabled(!item.ready || busy).opacity(!item.ready || busy ? 0.7 : 1)
                    if item.enabled, item.ready {
                        SettingsDrill(title: ui[morning ? "routineTimeCity" : "wrapUpTime"], id: "\(id)-edit",
                                      detail: [item.time, item.timeZone, item.city ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")) { edit(item) }
                            .disabled(still).opacity(still ? 0.7 : 1)
                        SettingsDrill(title: ui[morning ? "dailyNoteSend" : "wrapUpSend"], id: "\(id)-send", glyph: "play") { act(item, run: true) }
                            .disabled(still).opacity(still ? 0.7 : 1)
                    }
                    if busy {
                        Text(ui["dialogSubmitting"]).pageText(14, 21).frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56).settingsLine().padding(.vertical, 14)
                    }
                }
            }
            SettingsFootnote(ui[morning ? "dailyNoteWhere" : "wrapUpWhere"])
        }
    }

    private func status(_ item: WorkspaceClient.Routine) -> String {
        let morning = item.kind == .morning
        if item.review.state == .custom { return ui["routineCustom"] }
        if item.review.state == .busy { return ui["routineWriting"] }
        guard item.enabled else { return ui[morning ? "dailyNoteOffBody" : "wrapUpOffBody"] }
        var parts: [String] = []
        if item.waiting { parts.append(ui[morning ? "dailyNoteWaiting" : "wrapUpWaiting"]) }
        else if let next = item.nextFireAt {
            var style = Date.FormatStyle(locale: ui.formatLocale, timeZone: TimeZone(identifier: item.timeZone) ?? .current)
            style = style.weekday(.abbreviated).hour().minute()
            parts.append(ui[morning ? "dailyNoteNext" : "wrapUpNext", ["when": Date(timeIntervalSince1970: Double(next) / 1_000).formatted(style)]])
        }
        if item.lastOutcome == "failed", let reason = item.lastError { parts.append(ui[morning ? "dailyNoteFailed" : "wrapUpFailed", ["reason": ui.host(reason)]]) }
        return parts.joined(separator: " ")
    }

    private var writing: String { ui.code == "zh-Hans" ? "zh-Hans" : "en" }

    private func act(_ item: WorkspaceClient.Routine, run: Bool) {
        guard item.ready, working == nil else { return }
        working = item.kind
        Task {
            do {
                if run {
                    try await desk.keep { try await client.requestRoutine(item) }
                    desk.stage.say(ui["routineRequested"])
                } else { _ = try await desk.keep { try await client.changeRoutine(item, .enabled(!item.enabled), language: writing) } }
                await refresh()
            } catch {
                guard desk.current else { return }
                let refused = !run && (error as? ComputerAPI.Failure)?.status == 400 && !item.enabled && item.scheduleId == nil
                unknown[item.kind] = ui[refused ? "routineNeedsModel" : run ? "routineRunUnknown" : "routineUnknown"]
            }
            working = nil
        }
    }

    private func edit(_ item: WorkspaceClient.Routine) {
        guard item.enabled, item.ready, !item.waiting, working == nil else { return }
        let morning = item.kind == .morning, id = morning ? "daily-note" : "wrap-up"
        var fields = [SettingsForm.Field(name: "time", label: ui[morning ? "dailyNoteTime" : "wrapUpTime"], value: item.time, hint: "HH:mm", id: "\(id)-time")]
        if morning { fields.append(.init(name: "city", label: ui["dailyNoteCity"], value: item.city ?? "", help: ui["dailyNoteCityBody"], limit: 80, id: "daily-note-city")) }
        let ui = ui, client = client, desk = desk, writing = writing
        final class Draft { var original: WorkspaceClient.Routine; var uncertain = false; init(_ item: WorkspaceClient.Routine) { original = item } }
        let draft = Draft(item)
        Task {
            _ = await desk.stage.form(morning ? ui["dailyNote"] : ui["wrapUp"], message: item.timeZone, fields: fields, confirm: { draft.uncertain ? ui["feedCheckRun"] : ui["save"] },
                                      id: "\(id)-editor", protect: true) { given in
                let time = given["time"] ?? "", typed = (given["city"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines), city = morning && !typed.isEmpty ? typed : nil
                if draft.uncertain {
                    guard let row = try await client.routines().first(where: { $0.kind == item.kind }), row.scheduleId == item.scheduleId, row.canRequest
                    else { throw SettingsForm.Refusal(ui["routineReopen"]) }
                    draft.original = row
                    draft.uncertain = false
                    if row.time == time, row.city == city, row.language == writing { return }
                    throw SettingsForm.Refusal(ui["routineCurrent", ["value": [row.time, row.city ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")]])
                }
                guard WorkspaceClient.ReminderPreference.valid(time) else { throw SettingsForm.Refusal(ui["routineInvalidTime"]) }
                if let city, !WorkspaceClient.Routine.validCity(city) { throw SettingsForm.Refusal(ui["routineInvalidCity"]) }
                if draft.original.time == time, draft.original.city == city { return }
                do { _ = try await desk.keep { try await client.changeRoutine(draft.original, .details(time: time, city: city), language: writing) } }
                catch { draft.uncertain = true; throw SettingsForm.Refusal(ui["routineUnknown"]) }
            }
            await refresh()
        }
    }
}

/// Where a page's rows will stand while they are read.
struct SettingsPreview: View {
    @Environment(\.workspaceStrings) private var ui
    @State private var shown = false
    var body: some View {
        VStack(spacing: 20) {
            ForEach(0..<3) { index in
                VStack(alignment: .leading, spacing: 10) {
                    bar(width: index == 1 ? 0.38 : 0.52, height: 14, ink: 0.12)
                    bar(width: 0.82, height: 10, ink: 0.08)
                }
                .padding(.horizontal, 20).padding(.vertical, 16).frame(maxWidth: .infinity, minHeight: index == 1 ? 112 : 66, alignment: .leading)
                .background(Color(light: 0xF4F4F4, dark: 0x272829), in: RoundedRectangle(cornerRadius: 16, style: .circular))
            }
        }
        .opacity(shown ? 1 : 0).task { try? await Task.sleep(for: .milliseconds(180)); shown = true }
        .accessibilityElement(children: .ignore).accessibilityLabel(ui["previewLoading"]).accessibilityIdentifier("workspace.settings-loading")
    }
    private func bar(width: CGFloat, height: CGFloat, ink: Double) -> some View {
        RoundedRectangle(cornerRadius: 5, style: .circular).fill(Theme.settingsText.opacity(ink)).frame(height: height).containerRelativeFrame(.horizontal) { room, _ in (room - 88) * width }
    }
}

// MARK: - Help and legal

private struct SettingsHelp: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        SettingsPage(title: SettingsPlace.help.title(ui), back: back) {
            SettingsGroup(top: 0) {
                SettingsLink(title: ui["museHelpCenter"], id: "settings-help-center", address: URL(string: "https://github.com/ppanwin10/openox-spark#readme")!)
                SettingsDrill(title: ui["museReportIssue"], id: "settings-report") {
                    desk.stage.tell(ui["museReportIssue"], ui["museSupportUnavailable"], confirm: ui["ok"], id: "report")
                }
                #if os(macOS)
                SettingsDrill(title: ui["museKeyboardShortcuts"], id: "settings-shortcuts") {
                    desk.stage.present(width: 420) { close in SettingsShortcuts(close: close) }
                }
                #endif
            }
        }
    }
}

private struct SettingsLegal: View {
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        SettingsPage(title: SettingsPlace.legal.title(ui), back: back) {
            SettingsFootnote(ui["museAIWarning"], inset: 0, top: 0)
            SettingsGroup { SettingsLink(title: ui["museLicense"], id: "settings-license", address: URL(string: "https://github.com/ppanwin10/openox-spark/blob/main/LICENSE")!) }
        }
    }
}

private struct SettingsShortcuts: View {
    let close: () -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        SettingsDialog(title: ui["museKeyboardShortcuts"]) {
            VStack(spacing: 0) {
                row(ui["museSearch"], "Cmd / Ctrl + K")
                row(ui["settings"], "Cmd / Ctrl + ,")
                row(ui["museKeyboardShortcuts"], "Cmd / Ctrl + /")
                row(ui["close"], "Esc")
            }
            SettingsDialogActions(confirm: ui["ok"], id: "shortcuts", start: .confirm, act: close)
        }
        .accessibilityIdentifier("workspace.shortcuts")
    }
    private func row(_ name: String, _ keys: String) -> some View {
        HStack { Text(verbatim: name).pageText(14, 21); Spacer(); Text(verbatim: keys).pageText(14, 21).monospaced() }.padding(.vertical, 10)
    }
}

// MARK: - Notifications of this device

/// The time a reminder comes at when only its day was said, and what this device can say.
struct SettingsNotices: View {
    let close: () -> Void
    let leave: SettingsForm.Leave
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var baseline: WorkspaceClient.ReminderPreference?
    @State private var time = ""
    @State private var busy = true
    @State private var uncertain = false
    @State private var checkable = false
    @State private var note = ""
    @State private var problem: String?
    @FocusState private var focused: String?

    static func open(_ desk: SettingsDesk) {
        let leave = SettingsForm.Leave()
        desk.stage.present(width: 560, leave: { leave.ask() }) { close in SettingsNotices(close: close, leave: leave) }
    }

    private var value: String? { time.isEmpty ? nil : time }
    private var valid: Bool { value.map(WorkspaceClient.ReminderPreference.valid) != false }
    private var dirty: Bool { baseline != nil && value != baseline?.time }

    var body: some View {
        SettingsSheet(title: ui["notifications"], id: "notifications", inset: 0, top: 0, touch: 44, close: attempt) {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: ui["pfDefaultTime"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).padding(.bottom, 6)
                SettingsTimeField(label: ui["pfDefaultTime"], text: $time, id: "reminder-default-time", focused: $focused, submit: save)
                    .frame(width: 180).settingsDisabled(busy || baseline == nil)
                Text(verbatim: ui["pfDefaultWorkspace"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.vertical, 16)
                HStack(spacing: 8) {
                    Button(ui["pfAskEachTime"]) { time = ""; note = "" }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(busy || baseline == nil || time.isEmpty)
                        .accessibilityIdentifier("workspace.reminder-default-clear")
                    Button(ui["save"], action: save).buttonStyle(SettingsButtonStyle(kind: .primary, height: 44, accent: desk.session.palette))
                        .settingsDisabled(busy || !dirty || uncertain || !valid).accessibilityIdentifier("workspace.reminder-default-save")
                    if checkable {
                        Button(ui["pfDefaultCheck"]) { Task { await read(first: baseline == nil) } }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(busy)
                            .accessibilityIdentifier("workspace.reminder-default-check")
                    }
                }
                .padding(.top, 12)
                if !note.isEmpty { Text(verbatim: note).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).padding(.top, 16).accessibilityIdentifier("workspace.reminder-default-status") }
                if let problem { SettingsProblem(problem, id: "reminder-default-error").padding(.top, 16) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.top, 16).padding(.bottom, 16)
            .overlay(alignment: .bottom) { Theme.outline.frame(height: 1) }
            VStack(spacing: 12) {
                Text(verbatim: ui["stayNotified"]).pageText(20, 26, .semibold).accessibilityAddTraits(.isHeader)
                Text(verbatim: ui["notifyPaired"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
                Text(verbatim: ui["notifyActivity"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
            }
            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.top, 16).padding(.bottom, 12)
        }
        .accessibilityIdentifier("workspace.notifications")
        .onAppear { leave.ask = attempt }.onDisappear { leave.ask = {} }
        .task { await read(first: true) }
        .onChange(of: time) { if !busy { note = "" } }
    }

    private func attempt() {
        guard !busy || baseline == nil else { return }
        guard dirty else { close(); return }
        Task { if await desk.stage.ask(ui["discardChanges"], ui["todoCloseBody"], confirm: ui["discard"], danger: true, id: "discard") { close() } }
    }

    private func different(_ current: String?) -> String { ui["pfDefaultDifferent", ["time": current ?? ui["pfAskEachTime"]]] }

    private func read(first: Bool) async {
        busy = true
        problem = nil
        note = ""
        defer { busy = false }
        do {
            let current = try await desk.client.reminderPreference()
            baseline = current
            if first { time = current.time ?? "" }
            uncertain = false
            checkable = false
            note = first ? "" : value == current.time ? ui["pfDefaultChecked"] : different(current.time)
        } catch { if !Task.isCancelled { problem = ui["pfDefaultUnavailable"]; checkable = true } }
    }

    private func save() {
        guard !busy, dirty, !uncertain, valid, let baseline else { return }
        busy = true
        problem = nil
        note = ""
        Task {
            defer { busy = false }
            do {
                self.baseline = try await desk.keep { try await desk.client.setReminderTime(value, replacing: baseline) }
                checkable = false
                note = ui["saved"]
            } catch {
                uncertain = true
                problem = ui[(error as? ComputerAPI.Failure)?.status == 409 ? "pfDefaultChanged" : "pfDefaultSaveUnknown"]
                checkable = true
            }
        }
    }
}
