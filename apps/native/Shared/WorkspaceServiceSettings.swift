import SwiftUI
import UniformTypeIdentifiers

/// Decision 0313: Settings › Connectors: the directory, one connector and its setup, the folders of this computer, and every service one by one
/// (apps/linux/web/connectors.ts, folders.ts, settings.ts). Setting up runs on the same `WorkspaceConnectorFlow` as the Connectors page.
struct SettingsServices: View {
    let index: WorkspaceClient.Index
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    typealias Connector = WorkspaceClient.Connector
    nonisolated struct Inventory: Decodable, Sendable { let available: Bool; let coverage: String; let connectors: [Connector.Listing] }
    @State private var inventory: Inventory?
    @State private var problem: (any Error)?
    @State private var query = ""
    @State private var connected = false
    @State private var category: Connector.Category?
    @State private var flow: WorkspaceConnectorFlow?
    @State private var advanced = false
    @State private var attempt = 0
    @FocusState private var focused: String?

    var body: some View {
        Group {
            if advanced { SettingsEveryService { advanced = false } }
            else if let flow { SettingsConnector(flow: flow, advanced: { flow.leave(); self.flow = nil; advanced = true }) { self.flow = nil; attempt += 1 } }
            else {
                SettingsPage(title: category.map { name($0) } ?? SettingsPlace.services.title(ui), back: category == nil ? back : { category = nil }, place: category?.rawValue ?? "") {
                    if let problem, inventory == nil {
                        SettingsProblem(SettingsFailure.said(problem, ui), id: "connector-error")
                        HStack(spacing: 0) {
                            Button(ui["museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle()).accessibilityIdentifier("workspace.connector-retry")
                            more
                        }
                    } else if let inventory { directory(inventory) } else { SettingsLoading(text: ui["personalLoading"], height: 64, accent: desk.session.palette) }
                }
            }
        }
        .onAppear { if desk.asked["review"] == "advanced" { _ = desk.take("review"); advanced = true } }
        .task(id: attempt) { await load() }
        .onDisappear { flow?.leave() }
    }

    private func load() async {
        do {
            let next: Inventory = try await desk.client.get("connectors")
            guard !Task.isCancelled else { return }
            guard next.available, ["complete", "incomplete"].contains(next.coverage), next.connectors.count <= 1000 else { throw SettingsForm.Refusal(ui["cnResultUnavailable"]) }
            (inventory, problem) = (next, nil)
            if let domain = desk.take("connector"), let item = next.connectors.first(where: { $0.domain == domain }) { open(item, setup: desk.take("review") == "setup") }
        } catch { if !Task.isCancelled { problem = error } }
    }

    private func open(_ item: Connector.Listing, setup: Bool = false) {
        let next = WorkspaceConnectorFlow(item, setup: setup, client: desk.client, session: desk.session) {}
        flow = next
        next.open()
    }

    private func name(_ category: Connector.Category) -> String {
        switch category {
        case .productivity: ui["cnProductivity"]
        case .social: ui["cnSocial"]
        case .health: ui["cnHealth"]
        case .business: ui["cnBusiness"]
        case .other: ui["cnOther"]
        }
    }

    private var more: some View {
        Button(ui["cnAdvanced"]) { advanced = true }.buttonStyle(SettingsButtonStyle(kind: .ghost)).accessibilityIdentifier("workspace.connector-advanced")
    }

    @ViewBuilder private func directory(_ inventory: Inventory) -> some View {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        let matches = inventory.connectors.filter { item in
            (!connected || item.status.connected) && (category == nil || item.category == category) && (needle.isEmpty || "\(item.name) \(item.domain) \(item.description)".lowercased().contains(needle))
        }
        .sorted { $0.available != $1.available ? $0.available : $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        HStack(spacing: 12) {
            GlyphIcon("search", size: 20).foregroundStyle(Theme.workspaceSecondary)
            TextField(ui["museSearch"], text: $query, prompt: Text(verbatim: ui["museSearch"]).foregroundStyle(Theme.settingsFaint)).textFieldStyle(.plain).font(.system(size: 14)).focused($focused, equals: "search")
                .autocorrectionDisabled().accessibilityIdentifier("workspace.connector-search")
        }
        .padding(.horizontal, 16).frame(height: 36).background(Theme.settingsRuleCard, in: Capsule(style: .circular)).contentShape(Rectangle()).onTapGesture { focused = "search" }
        HStack(spacing: 0) {
            ForEach([false, true], id: \.self) { value in
                Button { connected = value } label: {
                    Text(verbatim: ui[value ? "museConnected" : "availableServices"]).pageText(14, 20, .medium).frame(maxWidth: .infinity).frame(height: 28)
                        .background(connected == value ? Color(light: 0xD5D5D5, dark: 0x595B5C) : .clear, in: Capsule(style: .circular))
                }
                .buttonStyle(WorkspacePress()).reach(0, 8).accessibilityAddTraits(connected == value ? .isSelected : []).accessibilityIdentifier("workspace.connector-tab-\(value ? "connected" : "available")")
            }
        }
        .padding(4).background(Theme.settingsRuleCard, in: Capsule(style: .circular)).padding(.top, 12)
        let order = ["calendar.google.com", "drive.google.com", "github.com"], featured = matches.filter(\.featured).sorted { (order.firstIndex(of: $0.domain) ?? -1) < (order.firstIndex(of: $1.domain) ?? -1) }
        if category == nil, needle.isEmpty, !connected, !featured.isEmpty {
            Text(verbatim: ui["cnFeatured"]).pageText(14, 18, .medium).foregroundStyle(Theme.workspaceSecondary).padding(.top, 24).accessibilityAddTraits(.isHeader)
            HStack(spacing: 12) { ForEach(featured.prefix(3)) { card($0) } }.padding(.top, 8)
        }
        if matches.isEmpty {
            SettingsConnectorNote(ui[connected ? "cnConnectedEmptyPlain" : "cnEmpty"])
            if connected, needle.isEmpty { Button(ui["cnBrowse"]) { connected = false }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).padding(.top, 16).accessibilityIdentifier("workspace.connector-browse") }
        } else if category != nil || !needle.isEmpty || connected { list(matches) }
        else {
            ForEach(Connector.Category.allCases, id: \.self) { id in
                let own = matches.filter { $0.category == id }
                HStack(spacing: 8) {
                    Text(verbatim: name(id)).pageText(14, 20, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { category = id } label: {
                        HStack(spacing: 6) { Text(verbatim: ui["cnSeeAll"]).pageText(14, 20, .medium); GlyphIcon("chevron", size: 16) }.padding(.horizontal, 4).frame(height: 28)
                    }
                    .buttonStyle(WorkspacePress()).reach(8).accessibilityIdentifier("workspace.connector-see-all-\(id.rawValue)")
                }
                .frame(height: 20).padding(.top, 32)
                if own.isEmpty { SettingsConnectorNote(ui["cnEmpty"]) } else { list(Array(own.prefix(5))) }
            }
        }
        if category == nil {
            if index.folderSettings { SettingsFolders().padding(.top, connected || matches.isEmpty ? 22 : 22) }
            if inventory.coverage == "incomplete" { SettingsConnectorNote(ui["cnInventoryIncomplete"]) }
            SettingsConnectorNote(ui["cnBoundary"], top: index.folderSettings ? 40 : 16)
            more.padding(.top, 16)
        }
    }

    private func card(_ item: Connector.Listing) -> some View {
        Button { open(item) } label: {
            VStack(alignment: .leading, spacing: 0) {
                SettingsConnectorIcon(url: item.iconURL, category: item.category, large: true)
                Text(verbatim: item.name).pageText(14, 18, .medium).lineLimit(1).padding(.top, 16)
                Text(verbatim: item.description).pageText(12, 16).foregroundStyle(Theme.settingsNote).lineLimit(4).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(16).frame(height: 168, alignment: .top).background(Theme.settingsRuleCard, in: RoundedRectangle(cornerRadius: 16, style: .circular)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector-featured-\(item.domain)")
    }

    private func list(_ items: [Connector.Listing]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { at, item in
                let setup = item.status.opensSetup
                HStack(spacing: 12) {
                    Button { open(item) } label: {
                        HStack(spacing: 8) {
                            SettingsConnectorIcon(url: item.iconURL, category: item.category).grayscale(item.available ? 0 : 1)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(verbatim: item.name).pageText(14, 20)
                                if item.status.state != "unknown" { Text(verbatim: SettingsConnector.status(item.status.state, ui)).pageText(11, 15).foregroundStyle(Theme.settingsNote) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(item.name).accessibilityIdentifier("workspace.connector-open-\(item.domain)")
                    Button { open(item, setup: setup) } label: {
                        Text(verbatim: ui[!item.available ? "cnUnavailable" : setup ? "connect" : "cnView"]).pageText(14, 20).foregroundStyle(item.available ? Theme.settingsAct : Theme.settingsNote)
                            .padding(.horizontal, 8).frame(minHeight: 32)
                    }
                    .buttonStyle(WorkspacePress()).reach(6).disabled(!item.available).accessibilityIdentifier("workspace.connector-action-\(item.domain)")
                }
                .padding(.horizontal, 14).padding(.vertical, 8.5).frame(height: at == 0 ? 49 : 50, alignment: .bottom)
                .overlay(alignment: .top) { if at > 0 { Color(light: 0xDADADA, dark: 0x4F5152).frame(height: 1).allowsHitTesting(false) } }
            }
        }
        .padding(.vertical, 5.5).background(Theme.settingsRuleCard, in: RoundedRectangle(cornerRadius: 16, style: .circular)).padding(.top, 10)
    }
}

extension Theme {
    static let settingsRuleCard = Color(light: 0xEAEAEA, dark: 0x414344)
    /// Words that do something, without a ground.
    static let settingsAct = Color(light: 0x0064D4, dark: 0x82BEFF)
}

struct SettingsConnectorNote: View {
    let text: String
    var top: CGFloat = 16
    init(_ text: String, top: CGFloat = 16) { self.text = text; self.top = top }
    var body: some View { SettingsFootnote(text, size: 12, line: 18, inset: 0, top: top) }
}

/// A connector's own picture; until it is there, or where it can't be had, the sign of its kind.
struct SettingsConnectorIcon: View {
    let url: URL?
    let category: WorkspaceClient.Connector.Category
    var large = false
    var body: some View {
        let side: CGFloat = large ? 40 : 32
        AsyncImage(url: url) { phase in
            if let image = phase.image { image.resizable().scaledToFit() } else {
                GlyphIcon(category == .productivity ? "clock" : category == .social ? "chat" : category == .health ? "heart" : category == .business ? "cube" : "plug", size: large ? 26 : 22)
            }
        }
        .frame(width: side, height: side).foregroundStyle(Color(light: 0x047BC5, dark: 0x64BEFF)).background(Color(light: 0xD2E6F2, dark: 0x273947))
        .clipShape(RoundedRectangle(cornerRadius: large ? 12 : 9, style: .circular)).accessibilityHidden(true)
    }
}

// MARK: - One connector

struct SettingsConnector: View {
    let flow: WorkspaceConnectorFlow
    let advanced: () -> Void
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    @State private var about = false
    @State private var action = ""
    @State private var values: [String: String] = [:]
    @FocusState private var focused: String?
    private typealias Connector = WorkspaceClient.Connector

    static func status(_ state: String, _ ui: WorkspaceStrings) -> String {
        switch state {
        case "configured": ui["cnConfigured"]
        case "verified": ui["cnVerified"]
        case "authorized": ui["cnAuthorized"]
        case "signedIn": ui["cnSignedIn"]
        case "notRequired": ui["cnNoAuth"]
        case "authorizationRequired": ui["cnNeedsAuth"]
        case "disconnected": ui["cnDisconnected"]
        case "paused": ui["statePaused"]
        case "unavailable": ui["cnUnavailable"]
        default: ui["cnNotChecked"]
        }
    }

    private var stage: String { String(String(describing: flow.stage).prefix { $0 != "(" }) }

    var body: some View {
        SettingsPage(title: flow.connector?.name ?? flow.listing.name, back: { values = [:]; if !flow.back() { leave() } }, place: stage) { content }
            .onDisappear { values = [:] }
            .onChange(of: stage) { values = [:] }
    }

    @ViewBuilder private var content: some View {
        switch flow.stage {
        case .loading: SettingsLoading(text: ui["personalLoading"], height: 64, accent: desk.session.palette)
        case .unreadable(let why):
            SettingsProblem(why, id: "connector-error")
            button(ui["museRetry"], "connector-retry") { flow.open() }.padding(.top, 12)
        case .details(let message): if let value = flow.connector { details(value, message) }
        case .use:
            if let value = flow.connector {
                section(value.name) {
                    SettingsConnectorNote(value.domain)
                    SettingsConnectorNote(ui["cnUseScope"])
                    row { cancel { flow.show(.details(nil)) }; button(ui[value.paused ? "cnResume" : "cnPause"], "connector-confirm-use", .primary) { flow.changeUse() } }
                }
            }
        case .review:
            if let value = flow.connector {
                section(ui["cnSetupReview"]) {
                    SettingsConnectorNote(ui["cnSetupBody"], top: 0)
                    facts([(ui["cnDestination"], value.destination ?? value.domain), (ui["serviceRepository"], value.repositoryName ?? value.repository)])
                    SettingsConnectorNote(ui["cnSetupConsent"])
                    row { cancel { flow.show(.details(nil)) }; button(ui["cnContinue"], "connector-continue", .primary) { flow.begin(.setup) } }
                    privacy
                }
            }
        case .disconnect:
            if let value = flow.connector {
                section(ui["cnDisconnectTitle", ["name": value.name]]) {
                    SettingsConnectorNote(ui["cnDisconnectBody"], top: 0)
                    SettingsConnectorNote(ui["cnDependencies", ["chats": String(value.dependencies?.attachments ?? 0), "schedules": String(value.dependencies?.schedules ?? 0)]])
                    SettingsConnectorNote(ui["cnRevocationUnsupported"])
                    row { cancel { flow.show(.details(nil)) }; button(ui["cnDisconnect"], "connector-confirm-disconnect", .danger) { flow.begin(.disconnect) } }
                }
            }
        case .working:
            SettingsConnectorNote(ui["cnSaving"]).accessibilityIdentifier("workspace.connector-pending")
            cancel(flow.cancel).padding(.top, 16)
        case .credentials(let fields): credentials(fields)
        case .website(let page):
            section(ui["cnWebLogin"]) {
                SettingsConnectorNote(ui["cnWebBody"], top: 0)
                row {
                    button(ui["cnOpenPage"], "connector-open-page") { desk.view(page, for: flow.listing.name) }
                    button(ui["cnWebDone"], "connector-web-done", .primary) { flow.advance(.verify) }
                    cancel(flow.cancel)
                }
                privacy
            }
        case .accounts(let accounts):
            section(ui["cnChooseAccount"]) {
                SettingsConnectorNote(ui["cnSetupOnly"], top: 0).padding(.bottom, 16)
                if accounts.isEmpty { SettingsConnectorNote(ui["cnNoSessions"], top: 0) }
                ForEach(accounts) { account in
                    Button { flow.advance(.session(account.id)) } label: {
                        HStack(spacing: 12) { GlyphIcon("user", size: 20); Text(verbatim: account.label).pageText(14, 20); Spacer(minLength: 0); GlyphIcon("chevron", size: 18) }
                            .padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 56).background(Theme.settingsDialog, in: RoundedRectangle(cornerRadius: 12, style: .circular)).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).padding(.bottom, 8).accessibilityIdentifier("workspace.connector-session-\(account.id)")
                }
                row { button(ui["cnWebDone"], "connector-web-done") { flow.advance(.verify) }; cancel(flow.cancel) }
            }
        case .authorization(let request):
            section(ui["cnOAuthTitle"]) {
                SettingsConnectorNote(ui["cnOAuthBody"], top: 0)
                facts([(ui["cnIssuer"], request.issuer), (ui["cnResource"], request.resource), (ui["cnScopes"], request.scopes.isEmpty ? ui["cnScopeUnknown"] : request.scopes.joined(separator: ", "))])
                row { cancel(flow.cancel); button(ui["cnAuthorize"], "connector-authorize", .primary) { flow.advance(.authorize) } }
                privacy
            }
        case .consent(let url):
            section(ui["cnOAuthTitle"]) {
                SettingsConnectorNote(ui["cnWaiting"], top: 0)
                row {
                    button(ui["cnOpenConsent"], "connector-oauth-open", .primary) { openURL(url) }
                    button(ui["cnReadResult"], "connector-read-result", action: flow.read)
                    cancel(flow.cancel)
                }
                privacy
            }
        case .unverified(let why):
            SettingsConnectorNote(ui["cnResultUnknown"]).accessibilityIdentifier("workspace.connector-result")
            if let why { SettingsProblem(why, id: "connector-error").padding(.top, 12) }
            row { button(ui["cnReadResult"], "connector-read-result", action: flow.read); button(ui["cnRetrySetup"], "connector-retry", action: flow.retry); cancel(flow.cancel) }
        case .ended(let cancelled, let why):
            SettingsConnectorNote(ui[cancelled ? "cnCancelled" : "cnFailed"]).accessibilityIdentifier("workspace.connector-result")
            if let why { SettingsProblem(ui.host(why), id: "connector-error").padding(.top, 12) }
            row { button(ui["cnReadResult"], "connector-read-result", action: flow.read); button(ui["cnRetrySetup"], "connector-retry", action: flow.retry); button(ui["back"], "connector-result-back") { flow.leave(); leave() } }
        case .recorded:
            SettingsConnectorNote(ui["cnRecorded"]).accessibilityIdentifier("workspace.connector-result")
            button(ui["cnVerify"], "connector-return-detail") { flow.leave(); flow.open() }.padding(.top, 16)
        }
    }

    private var privacy: some View { SettingsConnectorNote(ui["cnPrivacy"]) }

    private func section(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title).pageText(18, 24, .medium).padding(.top, 8).padding(.bottom, 16).accessibilityAddTraits(.isHeader)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(@ViewBuilder _ content: () -> some View) -> some View { SettingsFlow(spacing: 8) { content() }.padding(.top, 16) }
    private func cancel(_ run: @escaping () -> Void) -> some View { button(ui["cancel"], "connector-cancel", action: run) }
    private func button(_ title: String, _ id: String, _ kind: SettingsButtonStyle.Kind = .secondary, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(SettingsButtonStyle(kind: kind, height: 44, accent: desk.session.palette)).accessibilityIdentifier("workspace.\(id)")
    }

    private func facts(_ rows: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(rows, id: \.0) { name, value in
                HStack(alignment: .top, spacing: 16) {
                    Text(verbatim: name).pageText(13, 18).foregroundStyle(Color(light: 0x595959, dark: 0xCECFD2)).frame(width: 132.2, alignment: .leading)
                    Text(verbatim: value).pageText(13, 18).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.settingsRuleCard, in: RoundedRectangle(cornerRadius: 16, style: .circular)).padding(.top, 16)
    }

    @ViewBuilder private func details(_ value: WorkspaceClient.Connector, _ message: String?) -> some View {
        let checks = value.setup?.verificationActions ?? []
        HStack(spacing: 14) {
            SettingsConnectorIcon(url: flow.listing.iconURL, category: flow.listing.category, large: true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: value.name).pageText(18, 24, .medium).accessibilityAddTraits(.isHeader)
                Text(verbatim: value.connected || value.paused ? Self.status(value.status.state, ui) : ui["cnNotConnected"]).pageText(12, 18).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.connector-status")
            }
        }
        .padding(.top, 8)
        SettingsConnectorNote(value.description)
        if let reason = value.reason { SettingsConnectorNote(ui.host(reason)) }
        if let message { SettingsConnectorNote(message).accessibilityIdentifier("workspace.connector-outcome") }
        row {
            if value.connected {
                button(ui["cnCheckConnection"], "connector-verify", .primary) { flow.begin(.verify, action: value.kind == "api" ? action.isEmpty ? checks.first?.id : action : nil) }
                    .settingsDisabled(!value.available || ["paused", "disconnected"].contains(value.status.state) || value.kind == "api" && checks.isEmpty)
            } else if !(value.canSetUse == true && value.paused) {
                button(ui["connect"], "connector-connect", .primary, action: flow.connect).settingsDisabled(!value.canSetUp)
            }
            if value.available, value.canSetUse == true, value.spaceGrant?.proof.isEmpty == false {
                button(ui[value.paused ? "cnResume" : "cnPause"], "connector-use", value.paused ? .primary : .secondary) { flow.show(.use) }
            }
        }
        if value.connected, value.kind == "api", !checks.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: ui["cnVerificationAction"]).pageText(14, 21)
                SettingsChoice(label: ui["cnVerificationAction"], options: checks.map { .init(id: $0.id, title: $0.label) }, value: action.isEmpty ? checks[0].id : action, id: "connector-verify-action", limit: 480) { action = $0 }
                    .padding(.horizontal, 2).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular))
            }
            .padding(.top, 16)
        }
        Text(verbatim: ui["cnWhatItCanDo"]).pageText(14, 21, .medium).padding(.top, 24).padding(.bottom, 18.6).accessibilityAddTraits(.isHeader)
        LazyVStack(spacing: 0) {
            ForEach(value.actions) { action in
                HStack(spacing: 12) {
                    Text(verbatim: action.label).pageText(13, 19.5).frame(maxWidth: .infinity, alignment: .leading)
                    Text(verbatim: ui[action.policy?.policy == .allow ? "policyAllow" : action.policy?.policy == .block ? "policyBlock" : "policyAsk"]).pageText(10.83, 16.25).foregroundStyle(Theme.workspaceSecondary)
                }
                .padding(.vertical, 10).padding(.top, 1).overlay(alignment: .top) { Theme.outline.frame(height: 1).allowsHitTesting(false) }
            }
        }
        VStack(alignment: .leading, spacing: 0) {
            Button { about.toggle() } label: {
                HStack(spacing: 0) {
                    SettingsFoldMark(open: about)
                    Text(verbatim: ui["cnAbout"]).pageText(14, 20)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Theme.workspaceSecondary).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(about ? "1" : "0").accessibilityIdentifier("workspace.connector-about")
            if about {
                facts([(ui["cnDestination"], value.destination ?? value.domain), (ui["serviceRepository"], "\(value.repositoryName ?? value.repository) · \(value.provenance)"), (ui["cnDefinition"], value.kind)])
                SettingsConnectorNote(ui["cnSetupOnly"])
                privacy
            }
        }
        .padding(.top, 11).overlay(alignment: .top) { Theme.outline.frame(height: 1).allowsHitTesting(false) }.padding(.top, 12)
        Button(ui["cnAdvanced"], action: advanced).buttonStyle(SettingsButtonStyle(kind: .ghost)).padding(.top, about ? 16 : 0).accessibilityIdentifier("workspace.connector-advanced")
        if value.connected {
            Button(ui["cnDisconnect"]) { flow.show(.disconnect) }.buttonStyle(SettingsButtonStyle(kind: .dangerText)).settingsDisabled(!value.available).frame(maxWidth: .infinity).padding(.top, 8).padding(.bottom, 24)
                .accessibilityIdentifier("workspace.connector-disconnect")
        }
    }

    private func credentials(_ fields: [WorkspaceClient.ConnectorProgress.Field]) -> some View {
        func send() {
            guard fields.allSatisfy({ values[$0.name]?.isEmpty == false }) else { return }
            let given = values
            values = [:]
            flow.advance(.credentials(given))
        }
        return section(ui["cnCredentials"]) {
            SettingsConnectorNote(ui["cnCredentialsBody"], top: 0).padding(.bottom, 16)
            VStack(alignment: .leading, spacing: 16) {
                ForEach(fields) { field in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: field.label).pageText(14, 21)
                        SettingsInput(label: field.label, text: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }), secret: field.secret == true, limit: 4096,
                                      back: Theme.settingsBackground, id: "connector-field-\(field.name)", focused: $focused, submit: send)
                    }
                }
            }
            .padding(16).background(Theme.settingsRuleCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
            row { cancel(flow.cancel); button(ui["save"], "connector-save", .primary, action: send).settingsDisabled(!fields.allSatisfy { values[$0.name]?.isEmpty == false }) }
            privacy
        }
        .settingsFocus($focused, fields.first.map { "connector-field-\($0.name)" })
    }
}

/// The page's sign before something that folds.
struct SettingsFoldMark: View {
    let open: Bool
    /// The size of the letters after it.
    var size: CGFloat = 14
    private struct Corner: Shape {
        func path(in rect: CGRect) -> Path {
            Path { $0.move(to: CGPoint(x: rect.minX, y: rect.minY)); $0.addLine(to: CGPoint(x: rect.maxX, y: rect.midY)); $0.addLine(to: CGPoint(x: rect.minX, y: rect.maxY)); $0.closeSubpath() }
        }
    }
    var body: some View {
        let side = size * 0.64, edge = size * 0.12
        Corner().stroke(.foreground, style: StrokeStyle(lineWidth: edge, lineJoin: .round)).overlay { Corner().fill(.foreground) }
            .padding(edge / 2).frame(width: side, height: side).rotationEffect(.degrees(open ? 90 : 0)).offset(x: size * 0.08, y: open ? 0.6 : 0)
            .frame(width: size * 1.02, alignment: .leading).accessibilityHidden(true)
    }
}

// MARK: - Folders of this computer

private struct SettingsFolders: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var list: WorkspaceClient.SharedFolders?
    @State private var devices: [String]?
    @State private var problem: String?
    /// Something was sent and its end isn't known.
    @State private var unsure = false
    @State private var attempt = 0
    private typealias Folder = WorkspaceClient.SharedFolders.Folder
    private typealias Access = WorkspaceClient.SharedFolders.Access

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: ui["foldersOnMac"]).pageText(15, 22.5, .semibold).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
            if unsure || problem != nil {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: problem ?? ui["pfDefaultSaveUnknown"]).pageText(14, 20).foregroundStyle(problem == nil ? Theme.settingsText : Theme.settingsDanger)
                    Button(ui[unsure ? "feedCheckRun" : "museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.folder-check")
                }
                .padding(16)
            } else if let list { content(list) } else { SettingsLoading(text: ui["personalLoading"], height: 64, accent: desk.session.palette) }
        }
        .task(id: attempt) { await load() }.accessibilityElement(children: .contain).accessibilityIdentifier("workspace.folders-settings")
    }

    private func load() async {
        do {
            let next = try await desk.client.sharedFolders()
            let people: SettingsPeople? = next.commands ? try? await desk.client.get("devices") : nil
            guard !Task.isCancelled else { return }
            devices = next.commands ? people?.devices.filter { $0.kind != "local" }.map(\.name) : []
            (list, problem, unsure) = (next, nil, false)
        } catch { if !Task.isCancelled { problem = SettingsFailure(error, ui).away ? SettingsFailure(error, ui).sentence : ui["foldersUnavailable"] } }
    }

    @ViewBuilder private func content(_ list: WorkspaceClient.SharedFolders) -> some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                SettingsFootnote(ui["folderScope"], inset: 0, top: 0)
                if list.commands {
                    SettingsFootnote(ui["folderCommandsScope"], inset: 0, top: 0)
                    if let devices {
                        if !devices.isEmpty { SettingsFootnote(ui.spaced(ui["foldersCommandsDevices", ["names": devices.formatted(.list(type: .and).locale(ui.formatLocale))]]), inset: 0, top: 0) }
                    } else { Text(verbatim: ui["folderDevicesUnavailable"]).pageText(14, 21) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { SettingsFolderPicker.open(desk, list) { await settle($0) } } label: { HStack(spacing: 6) { GlyphIcon("plus", size: 16); Text(verbatim: ui["folderAdd"]) } }
                .buttonStyle(SettingsButtonStyle(kind: .primary, small: true, height: 44, accent: desk.session.palette)).accessibilityIdentifier("workspace.folder-add")
        }
        SettingsRuleCard(top: 28) {
            if list.folders.isEmpty { Text(verbatim: ui["foldersEmpty"]).pageText(12, 17).foregroundStyle(Theme.settingsNote).padding(.horizontal, 18).frame(minHeight: 60).accessibilityIdentifier("workspace.folders-empty") }
            ForEach(list.folders) { folder in
                let words = [folder.display, ui[folder.access == .readOnly ? "folderReadOnly" : "folderReadWrite"], folder.commands ? ui["folderCommands"] : ""].filter { !$0.isEmpty }.joined(separator: " · ")
                SettingsKeyRow(glyph: "folder", name: folder.name, detail: words) {
                    SettingsMore(name: folder.name, id: "folder-menu-\(folder.id)", width: 44, height: 44) {
                        [.init(title: ui["folderReadOnly"], id: "folder-read-only", chosen: folder.access == .readOnly) { edit(folder, .readOnly, list) },
                         .init(title: ui["folderReadWrite"], id: "folder-read-write", chosen: folder.access == .readWrite) { edit(folder, .readWrite, list) },
                         .init(title: ui["folderStop"], id: "folder-stop", glyph: "trash", danger: true, apart: true) { stop(folder, list) }]
                    }
                }
            }
        }
    }

    /// True once it is there; an end that isn't known is shown as that.
    private func settle(_ done: Bool) async { if done { desk.stage.say(ui["saved"]); attempt += 1 } else { unsure = true } }

    private func edit(_ folder: Folder, _ access: Access, _ list: WorkspaceClient.SharedFolders) {
        guard access != folder.access else { return }
        Task {
            guard let place = try? await desk.client.folderLocation(folder.display, in: list), place.target != nil else { problem = ui["foldersUnavailable"]; return }
            let hint = ui[access == .readWrite && list.commands ? "folderEditCommands" : "folderScope"]
            guard await desk.stage.ask(ui[access == .readOnly ? "folderReadOnly" : "folderReadWrite"], "\(folder.display)\n\n\(hint)", confirm: ui["save"], id: "folder-confirm") else { return }
            await settle((try? await desk.keep { try await desk.client.changeFolder(.edit(folder, place, access), in: list) }) != nil)
        }
    }

    private func stop(_ folder: Folder, _ list: WorkspaceClient.SharedFolders) {
        Task {
            guard await desk.stage.ask(ui["folderStop"], "\(folder.display)\n\n\(ui["folderStopAccess"])", confirm: ui["folderStop"], danger: true, id: "folder-confirm") else { return }
            await settle((try? await desk.keep { try await desk.client.changeFolder(.stop(folder), in: list) }) != nil)
        }
    }
}

/// Goes through the folders of the Host's computer to the one to share.
private struct SettingsFolderPicker: View {
    let list: WorkspaceClient.SharedFolders
    let close: () -> Void
    let done: (Bool) async -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsRoom) private var room
    @Environment(\.workspaceStrings) private var ui
    @State private var path = "~"
    @State private var place: WorkspaceClient.SharedFolders.Location?
    @State private var problem: String?
    @State private var access = WorkspaceClient.SharedFolders.Access.readOnly
    @State private var attempt = 0
    @State private var saving = false

    static func open(_ desk: SettingsDesk, _ list: WorkspaceClient.SharedFolders, done: @escaping (Bool) async -> Void) {
        desk.stage.present(width: 520) { close in SettingsFolderPicker(list: list, close: close, done: done) }
    }

    private var shared: Bool { list.folders.contains { $0.display == path } }
    private var ready: Bool { place?.shareable == true && path != "~" && !shared }

    var body: some View {
        SettingsSheet(title: ui["folderAdd"], id: "folder-picker", top: 0, touch: 44, close: { if !saving { close() } }) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Button { path = String(path[..<(path.lastIndex(of: "/") ?? path.endIndex)]) } label: { GlyphIcon("back", size: 18).frame(width: 44, height: 44).contentShape(Circle()) }
                        .buttonStyle(WorkspacePress()).disabled(path == "~").accessibilityLabel(ui["back"]).accessibilityIdentifier("workspace.folder-up")
                    Text(verbatim: place == nil && problem == nil ? ui["personalLoading"] : path == "~" ? ui["folderHome"] : path).pageText(14, 21, .medium).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.folder-where")
                }
                folders
                if place != nil, !ready { Text(verbatim: ui[shared ? "folderAlreadyShared" : "folderChooseChild"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) }
                VStack(alignment: .leading, spacing: 8) {
                    choice(.readOnly, ui["folderReadOnlyHint"])
                    choice(.readWrite, ui[list.commands ? "folderEditOption" : "folderReadWriteHint"])
                }
                HStack { Spacer(minLength: 0); Button(ui["folderShareThis"], action: share).buttonStyle(SettingsButtonStyle(kind: .primary, height: 44, accent: desk.session.palette)).settingsDisabled(!ready || saving).accessibilityIdentifier("workspace.folder-share") }
            }
            .disabled(saving)
        }
        .accessibilityIdentifier("workspace.folder-picker")
        .task(id: "\(path) \(attempt)") { await read() }
    }

    private var folders: some View {
        SettingsFitting(limit: min(room.height * 0.46, 360)) {
            SettingsCard(color: Theme.settingsRuleCard) {
                if let problem {
                    VStack(alignment: .leading, spacing: 12) {
                        SettingsProblem(problem, id: "folder-problem")
                        Button(ui["museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44, back: Color.workspaceBackground)).accessibilityIdentifier("workspace.folder-retry")
                    }
                    .padding(16)
                } else if let place {
                    if place.folders.isEmpty { Text(verbatim: ui["folderNoSubfolders"]).pageText(12, 17).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 18).frame(minHeight: 50) }
                    ForEach(place.folders) { folder in
                        Button { path = folder.path } label: {
                            HStack(spacing: 10) {
                                GlyphIcon("folder", size: 18).foregroundStyle(Theme.workspaceSecondary)
                                Text(verbatim: folder.name).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
                                GlyphIcon("chevron", size: 14)
                            }
                            .padding(.horizontal, 18).padding(.vertical, 14).frame(minHeight: 50).contentShape(Rectangle())
                        }
                        .buttonStyle(SettingsRowPress()).settingsLine().accessibilityIdentifier("workspace.folder-entry-\(folder.name)")
                    }
                }
            }
            .environment(\.settingsRuleColor, Theme.settingsStrongRule).environment(\.settingsLevel, 0)
        }
        .background { RoundedRectangle(cornerRadius: 16, style: .circular).fill(Theme.settingsRuleCard).shadow(color: .black.opacity(0.1), radius: 10, y: 4) }
    }

    private func choice(_ value: WorkspaceClient.SharedFolders.Access, _ words: String) -> some View {
        Button { access = value } label: {
            HStack(spacing: 6) { SettingsRadio(on: access == value, accent: desk.session.palette); Text(verbatim: words).pageText(14, 20); Spacer(minLength: 0) }.frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityAddTraits(access == value ? .isSelected : []).accessibilityIdentifier("workspace.folder-access-\(value.rawValue)")
    }

    private func read() async {
        place = nil
        problem = nil
        access = .readOnly
        do { let next = try await desk.client.folderLocation(path, in: list); if !Task.isCancelled { place = next } }
        catch { if !Task.isCancelled { problem = ui[(error as? ComputerAPI.Failure)?.status == 403 ? "filesFolderDenied" : "folderReadFailed"] } }
    }

    private func share() {
        guard ready, !saving, let place else { return }
        saving = true
        Task {
            defer { saving = false }
            let hint = ui[access == .readWrite && list.commands ? "folderEditCommands" : "folderScope"]
            guard await desk.stage.ask(ui[access == .readOnly ? "folderReadOnly" : "folderReadWrite"], "\(path)\n\n\(hint)", confirm: ui["folderShareThis"], id: "folder-confirm") else { return }
            let saved = (try? await desk.keep { try await desk.client.changeFolder(.add(place, access), in: list) }) != nil
            close()
            await done(saved)
        }
    }
}

// MARK: - Every service, one by one

nonisolated struct SettingsRepository: Decodable, Identifiable, Sendable {
    let id, name, kind: String
    let url, commit, error: String?
    let enabled: Bool
    let syncedAt: SettingsTime?
    let services, skills: Int
}

/// A moment the Host gives as a number or as text.
nonisolated struct SettingsTime: Decodable, Sendable {
    let milliseconds: Double
    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let number = try? value.decode(Double.self) { milliseconds = number; return }
        let text = try value.decode(String.self), fine = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        guard let date = (try? fine.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text)) else { throw WorkspaceClient.Issue.incompatible }
        milliseconds = date.timeIntervalSince1970 * 1000
    }
}

struct SettingsAvatar: View {
    let name, domain: String
    var side: CGFloat = 36
    var grey = false

    /// hsl(hue 55% 50%), or how light that is.
    private var ground: Color {
        let hue = Double(domain.utf16.reduce(7) { ($0 * 31 + Int($1)) % 360 }) / 60, wave = 0.55 * (1 - abs(hue.truncatingRemainder(dividingBy: 2) - 1))
        let parts: (Double, Double, Double) = switch Int(hue) { case 0: (0.55, wave, 0); case 1: (wave, 0.55, 0); case 2: (0, 0.55, wave); case 3: (0, wave, 0.55); case 4: (wave, 0, 0.55); default: (0.55, 0, wave) }
        let (r, g, b) = (parts.0 + 0.225, parts.1 + 0.225, parts.2 + 0.225)
        return grey ? Color(.sRGB, white: 0.2126 * r + 0.7152 * g + 0.0722 * b) : Color(.sRGB, red: r, green: g, blue: b)
    }

    var body: some View {
        Text(verbatim: (name.isEmpty ? domain : name).trimmingCharacters(in: .whitespaces).prefix(1).uppercased()).font(.system(size: side == 44 ? 18 : 15, weight: .semibold)).foregroundStyle(.white)
            .frame(width: side, height: side).background(ground, in: RoundedRectangle(cornerRadius: side == 44 ? 10 : 8, style: .circular)).accessibilityHidden(true)
    }
}

private struct SettingsEveryService: View {
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    nonisolated struct Service: Decodable, Identifiable, Sendable {
        let id, domain, name, repository: String
        let description, unavailableReason: String?
        let available, supportsLogin: Bool
        let alwaysApproved: [String]
    }
    @State private var services: [Service]?
    @State private var repositories: [SettingsRepository] = []
    @State private var problem: (any Error)?
    @State private var query = ""
    @State private var chosen: String?
    @State private var attempt = 0
    @State private var opening: String?
    @FocusState private var focused: String?

    var body: some View {
        Group {
            if let chosen { SettingsService(domain: chosen) { self.chosen = nil; attempt += 1 } }
            else {
                SettingsPage(title: ui["cnAdvanced"], back: leave, last: 8) {
                    if let problem, services == nil { SettingsTrouble(error: problem) { attempt += 1 } }
                    else if let services { content(services) }
                }
            }
        }
        .task(id: attempt) { await load() }
    }

    private func load() async {
        nonisolated struct Services: Decodable { let services: [Service] }
        nonisolated struct Repositories: Decodable { let repositories: [SettingsRepository] }
        do {
            async let sources: Repositories = desk.client.get("repositories")
            let list: Services = try await desk.client.get("services"), known = try await sources
            guard !Task.isCancelled else { return }
            (services, repositories, problem) = (list.services.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, known.repositories, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    @ViewBuilder private func content(_ services: [Service]) -> some View {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        let matches = services.filter { needle.isEmpty || "\($0.name) \($0.domain) \($0.description ?? "")".lowercased().contains(needle) }
        let there = matches.filter(\.available), missing = matches.filter { !$0.available }
        SettingsFootnote(ui["serviceConnectionScope"], inset: 0, top: 0)
        HStack(spacing: 8) {
            GlyphIcon("search", size: 18).foregroundStyle(Theme.settingsFaint)
            TextField(ui["searchServices"], text: $query, prompt: Text(verbatim: ui["searchServices"]).foregroundStyle(Theme.settingsFaint)).textFieldStyle(.plain).font(.system(size: 15)).focused($focused, equals: "search").autocorrectionDisabled()
                .accessibilityIdentifier("workspace.service-search")
        }
        .padding(.horizontal, 14).frame(height: 44).background(Theme.settingsDialog, in: Capsule(style: .circular)).contentShape(Rectangle()).onTapGesture { focused = "search" }.padding(.top, 24)
        SettingsGroup(title: ui["availableServices"], top: 0) {
            if there.isEmpty { SettingsRow(title: ui["noServicesMatch"], muted: true) }
            LazyVStack(spacing: 0) { ForEach(there) { row($0) } }
        }
        if !missing.isEmpty { SettingsGroup(title: ui["unavailableServices"]) { LazyVStack(spacing: 0) { ForEach(missing) { row($0) } } } }
        SettingsGroup {
            SettingsRow(title: ui["importService"], detail: ui["importServiceBody"]) {
                Button(ui["chooseFile"]) { choose() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.import-service")
            }
        }
    }

    private func source(_ id: String) -> String { id == "bundled" ? ui["builtIn"] : id == "local" ? ui["localRepository"] : repositories.first { $0.id == id }?.name ?? id }

    private func row(_ service: Service) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Button { chosen = service.domain } label: {
                HStack(spacing: 12) {
                    SettingsAvatar(name: service.name, domain: service.domain, grey: !service.available).opacity(service.available ? 1 : 0.55)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 8) {
                            Text(verbatim: service.name).pageText(15, 20, .semibold).foregroundStyle(service.available ? Theme.settingsText : Theme.settingsNote)
                            SettingsTag(source(service.repository))
                        }
                        Text(verbatim: service.domain).pageText(13, 18).foregroundStyle(Theme.settingsNote)
                        if service.available { if let words = service.description, !words.isEmpty { Text(verbatim: words).pageText(13, 18).foregroundStyle(Theme.settingsNote).lineLimit(2) } }
                        else { Text(verbatim: service.unavailableReason.map { ui.host($0) } ?? ui["unavailableServices"]).pageText(13, 18).foregroundStyle(Theme.settingsNote) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).disabled(!service.available).accessibilityLabel(service.name).accessibilityIdentifier("workspace.service-open-\(service.domain)")
            if service.available {
                HStack(spacing: 6) {
                    if service.supportsLogin {
                        Button(ui["signIn"]) { signIn(service.domain, service.name) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).settingsDisabled(opening == service.domain).accessibilityIdentifier("workspace.sign-in-\(service.domain)")
                    }
                    if !service.alwaysApproved.isEmpty {
                        Button(ui["resetApprovals"]) { reset(service.domain) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).help(ui["alwaysApprovedCount", ["count": String(service.alwaysApproved.count)]])
                            .accessibilityIdentifier("workspace.reset-approvals-\(service.domain)")
                    }
                }
                GlyphIcon("chevron", size: 16).foregroundStyle(Theme.settingsNote)
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 14).settingsLine(left: 20, right: 20)
    }

    private func signIn(_ domain: String, _ name: String) {
        opening = domain
        Task {
            do { desk.view(try await desk.client.servicePage(domain, "login"), for: name) } catch { if desk.current { desk.stage.fail(error, ui) } }
            opening = nil
        }
    }

    private func reset(_ domain: String) {
        Task {
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "services/\(ComputerAPI.segment(domain))/approvals") }; desk.stage.say(ui["approvalsReset"]); attempt += 1 }
            catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func choose() {
        nonisolated struct Preview: Decodable { let token, domain, name, description: String; let actions: [String]; let exists: Bool }
        nonisolated struct Installed: Decodable { let domain: String }
        Task {
            guard let file = await desk.pick([UTType(filenameExtension: "service") ?? .data]) else { return }
            let found: Preview
            do {
                let open = file.startAccessingSecurityScopedResource()
                defer { if open { file.stopAccessingSecurityScopedResource() } }
                found = try JSONDecoder().decode(Preview.self, from: try await desk.keep { try await desk.client.exchange("POST", "service-imports", file: file, timeout: 60) })
            } catch { if desk.current { desk.stage.fail(ui["importServiceFailed", ["reason": SettingsFailure.plain(error, ui)]]) }; return }
            var installed: String?
            let content = AnyView(VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    SettingsAvatar(name: found.name, domain: found.domain)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: found.name).pageText(17, 22, .semibold)
                        Text(verbatim: found.domain).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary)
                    }
                }
                if !found.description.isEmpty { Text(verbatim: found.description).pageText(14, 20) }
                if !found.actions.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: ui["serviceActions"]).pageText(14, 19, .bold)
                        ForEach(found.actions, id: \.self) { Text(verbatim: $0).pageText(14, 19) }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular)).padding(.top, 6)
                }
                Text(verbatim: ui["importServiceNote"]).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary)
                if found.exists {
                    Text(verbatim: ui["importServiceReplaceNote"]).pageText(14, 19).padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.link.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .circular)).padding(.top, 6)
                }
            })
            let done = await desk.stage.form(ui["importService"], content: content, fields: [], confirm: { ui[found.exists ? "replaceService" : "addService"] }, id: "service-import-dialog") { _ in
                let result: Installed = try await desk.keep { try await desk.client.change("POST", "service-imports/\(found.token)", ["replace": .flag(found.exists)]) }
                installed = result.domain
            }
            guard done, let installed else { let _: WorkspaceClient.Anything? = try? await desk.client.change("DELETE", "service-imports/\(found.token)"); return }
            desk.stage.say(ui["serviceImported"])
            chosen = installed
        }
    }
}

extension WorkspaceClient {
    /// A page of the Host's own browser, opened for a service.
    nonisolated func servicePage(_ domain: String, _ what: String) async throws -> UUID {
        struct Answer: Decodable { struct Page: Decodable { let id: UUID }; let page: Page }
        let answer: Answer = try await write("POST", "services/\(ComputerAPI.segment(domain))/\(what)", [String: String]())
        return answer.page.id
    }
}

private struct SettingsService: View {
    let domain: String
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    nonisolated struct Detail: Decodable, Sendable {
        nonisolated struct Action: Decodable, Identifiable, Sendable { let id, label: String; let description, policy: String?; let standard, authenticated: Bool }
        nonisolated struct Attach: Decodable, Sendable { let id: String; let policy: String? }
        nonisolated struct Manage: Decodable, Sendable { let inspect, share, websiteData, removeServer, deleteLocal: Bool }
        nonisolated struct Source: Decodable, Sendable { let name, kind: String; let syncedAt: SettingsTime? }
        let domain, name, kind: String
        let description, endpoint, websiteDataOrigin, attachData, policy: String?
        let saved, supportsLogin: Bool
        let repository: Source
        let manage: Manage
        let attach: Attach
        let actions: [Action]
    }
    @State private var detail: Detail?
    @State private var problem: (any Error)?
    @State private var attempt = 0
    private var path: String { "services/\(ComputerAPI.segment(domain))" }

    var body: some View {
        SettingsPage(title: detail?.name ?? domain, back: leave) {
            if let problem, detail == nil { SettingsTrouble(error: problem) { attempt += 1 } }
            else if let detail { content(detail) }
        }
        .task(id: attempt) {
            do { let next: Detail = try await desk.client.get(path); if !Task.isCancelled { (detail, problem) = (next, nil) } } catch { if !Task.isCancelled { problem = error } }
        }
    }

    private func mutate(_ run: @escaping () async throws -> Void) {
        Task { do { try await desk.keep(run); attempt += 1 } catch { if desk.current { desk.stage.fail(error, ui) } } }
    }

    private func policy(_ label: String, _ value: String?, inherit: String, scope: String, id: String, test: String) -> some View {
        SettingsChoice(label: label, options: [.init(id: "", title: inherit), .init(id: "ask", title: ui["policyAsk"]), .init(id: "allow", title: ui["policyAllow"]), .init(id: "block", title: ui["policyBlock"])], value: value ?? "", id: test) { next in
            mutate { let _: WorkspaceClient.Anything = try await desk.client.change("PUT", "permissions", ["scope": .text(scope), "id": .text(id), "policy": next.isEmpty ? .none : .text(next)]) }
        }
    }

    @ViewBuilder private func content(_ detail: Detail) -> some View {
        HStack(spacing: 12) {
            SettingsAvatar(name: detail.name, domain: detail.domain, side: 44)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: detail.name).pageText(17, 22, .semibold).lineLimit(1)
                Text(verbatim: detail.domain).pageText(13, 18).foregroundStyle(Theme.settingsNote)
            }
        }
        .padding(.horizontal, 4).padding(.top, 16)
        HStack(spacing: 8) {
            Button(ui[detail.saved ? "serviceSaved" : "serviceSave"]) { mutate { let _: WorkspaceClient.Anything = try await desk.client.change("PUT", path + "/saved", ["saved": .flag(!detail.saved)]) } }
                .buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityAddTraits(detail.saved ? .isSelected : []).accessibilityIdentifier("workspace.service-save")
            Button(ui["startConversation"]) { start() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.service-start")
            if detail.supportsLogin { Button(ui["signIn"]) { open("login", detail.name) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.service-sign-in") }
        }
        .padding(.horizontal, 4).padding(.top, 12).padding(.bottom, 8)
        SettingsGroup { SettingsRow(title: detail.description?.isEmpty == false ? detail.description! : ui["noDescription"], muted: detail.description?.isEmpty != false) }
        SettingsGroup(title: ui["serviceActions"]) {
            SettingsRow(title: ui["serviceDefault"]) { policy(ui["serviceDefault"], detail.policy, inherit: ui["useGlobalDefault"], scope: "source", id: domain, test: "service-default-select") }
            let attach = ui.host("Attach to a conversation")
            SettingsRow(title: attach, detail: ui[detail.attachData == "signedIn" ? "attachSignedIn" : "attachRemote"]) { policy(attach, detail.attach.policy, inherit: ui["useServiceDefault"], scope: "action", id: detail.attach.id, test: "service-attach-select") }
            if detail.actions.isEmpty { SettingsRow(title: ui["noServiceActions"], muted: true) }
            ForEach(detail.actions) { action in
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: ui.host(action.label)).pageText(14, 20)
                        SettingsFlow(spacing: 6) {
                            if let words = action.description, !words.isEmpty { Text(verbatim: ui.host(words)).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                            if action.standard { SettingsTag(ui["chipStandard"]) }
                            if action.authenticated { SettingsTag(ui["chipAuthenticated"]) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if !action.standard { policy(ui.host(action.label), action.policy, inherit: ui["useServiceDefault"], scope: "action", id: action.id, test: "service-action-\(action.id)") }
                }
                .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56).settingsLine()
            }
        }
        SettingsGroup {
            SettingsRow(title: ui[detail.kind == "mcp" ? "serviceEndpoint" : "serviceDomain"]) { SettingsMark(detail.endpoint ?? detail.domain).textSelection(.enabled) }
            SettingsRow(title: ui["serviceRepository"], detail: source(detail.repository)) { SettingsMark(detail.repository.kind == "git" ? detail.repository.name : ui[detail.repository.kind == "bundled" ? "builtIn" : "localRepository"]) }
        }
        let manage = detail.manage
        if manage.inspect || manage.share || manage.websiteData || manage.removeServer || manage.deleteLocal {
            SettingsGroup {
                if manage.inspect { SettingsDrill(title: ui["inspectServicePage"], id: "service-inspect") { open("page", detail.name) } }
                if manage.share { SettingsDrill(title: ui["shareService"], id: "service-share") { share() } }
                if manage.websiteData { SettingsDrill(title: ui["clearWebsiteData"], id: "service-clear-data") { clear(detail) } }
                if manage.removeServer { SettingsDrill(title: ui["removeMcpServer"], id: "service-remove-server", danger: true) { remove(ui["removeMcpTitle"], ui["removeMcpBody", ["name": detail.name]], ui["remove"]) } }
                if manage.deleteLocal { SettingsDrill(title: ui["deleteLocalService"], id: "service-delete-local", danger: true) { remove(ui["deleteLocalTitle"], ui["deleteLocalBody"], ui["delete"]) } }
            }
        }
    }

    private func source(_ repository: Detail.Source) -> String? {
        switch repository.kind {
        case "bundled": ui["includedWithOx"]
        case "git": repository.syncedAt.map { ui["syncedAt", ["time": ui.ago($0.milliseconds)]] } ?? ui["neverSynced"]
        default: nil
        }
    }

    private func open(_ what: String, _ name: String) {
        Task { do { desk.view(try await desk.client.servicePage(domain, what), for: name) } catch { if desk.current { desk.stage.fail(error, ui) } } }
    }

    private func start() {
        Task {
            do {
                guard let service = try await desk.client.chatServices(in: nil).first(where: { $0.domain == domain }) else { throw WorkspaceClient.Issue.incompatible }
                guard desk.current, desk.idle else { return }
                desk.close()
                desk.session.startChat(with: service)
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func share() {
        Task {
            do { await desk.save(try await desk.client.exchange("GET", path + "/package", timeout: 60), name: "\(domain).service") } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func clear(_ detail: Detail) {
        nonisolated struct Cleared: Decodable { let cleared: Bool? }
        guard let origin = detail.websiteDataOrigin else { desk.stage.fail(ui["websiteDataScopeUnavailable"]); return }
        Task {
            guard await desk.stage.ask(ui["clearWebsiteTitle"], ui["clearWebsiteOriginBody", ["origin": origin, "domain": domain]], confirm: ui["clearData"], danger: true) else { return }
            do {
                let answer: Cleared = try await desk.keep { try await desk.client.change("DELETE", path + "/website-data", ["expectedOrigin": .text(origin)]) }
                guard answer.cleared == true else { desk.stage.fail(ui["websiteDataClearUnknown"]); return }
                desk.stage.say(ui["websiteDataCleared"])
            } catch {
                guard desk.current else { return }
                if let failure = error as? ComputerAPI.Failure, failure.status > 0 { desk.stage.fail(failure, ui) } else { desk.stage.fail(ui["websiteDataClearUnknown"]) }
            }
        }
    }

    private func remove(_ title: String, _ words: String, _ confirm: String) {
        Task {
            guard await desk.stage.ask(title, words, confirm: confirm, danger: true) else { return }
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", path) }; leave() } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

// MARK: - Repositories

struct SettingsRepositories: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var list: [SettingsRepository]?
    @State private var problem: (any Error)?
    @State private var attempt = 0
    @State private var url = ""
    @State private var connecting = false
    @FocusState private var focused: String?

    var body: some View {
        SettingsPage(title: SettingsPlace.repositories.title(ui), back: back) {
            if let problem, list == nil { SettingsTrouble(error: problem) { attempt += 1 } }
            else if let list {
                SettingsFootnote(ui["repositoriesBody"], inset: 0, top: 0)
                SettingsGroup { ForEach(list) { row($0) } }
                SettingsGroup {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(verbatim: ui["connectRepository"]).pageText(13, 18, .medium).foregroundStyle(Theme.settingsNote)
                        SettingsInput(label: ui["connectRepository"], text: $url, hint: ui["repositoryURL"], id: "repository-url", focused: $focused, submit: connect)
                        Button(ui["connect"], action: connect).buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(connecting).accessibilityIdentifier("workspace.repository-connect")
                    }
                    .padding(.horizontal, 20).padding(.vertical, 14)
                }
            }
        }
        .task(id: attempt) {
            nonisolated struct Answer: Decodable { let repositories: [SettingsRepository] }
            do { let next: Answer = try await desk.client.get("repositories"); if !Task.isCancelled { (list, problem) = (next.repositories, nil) } } catch { if !Task.isCancelled { problem = error } }
        }
        .settingsFocus($focused, desk.asked["review"] == "add" ? "repository-url" : nil)
    }

    private func row(_ item: SettingsRepository) -> some View {
        let name = item.kind == "git" ? item.name : item.id == "bundled" ? ui["builtIn"] : ui["localRepository"]
        let detail = item.error.map { ui.host($0) } ?? (item.kind == "git" ? item.syncedAt.map { ui["syncedAt", ["time": ui.ago($0.milliseconds)]] } ?? ui["neverSynced"] : ui[item.kind == "bundled" ? "includedWithOx" : "editableOnHost"])
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    Text(verbatim: name).pageText(15, 20, .semibold)
                    if !item.enabled {
                        Text(verbatim: ui["disabled"]).pageText(12, 16, .semibold).foregroundStyle(Theme.settingsNote).padding(.horizontal, 7).frame(height: 20).overlay { Capsule(style: .circular).strokeBorder(Theme.settingsStrongRule) }
                    }
                }
                if let url = item.url { Text(verbatim: url).pageText(13, 18).monospaced().foregroundStyle(Theme.settingsNote) }
                Text(verbatim: [ui["servicesCount", ["count": String(item.services)]], ui["skillsCount", ["count": String(item.skills)]], detail].joined(separator: " · ")).pageText(13, 18)
                    .foregroundStyle(item.error == nil ? Theme.settingsNote : Theme.settingsDanger)
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if item.kind != "local" { SettingsMore(name: name, id: "repository-menu-\(item.id)", width: 44, height: 44, size: 20) { menu(item) } }
        }
        .padding(.horizontal, 20).padding(.vertical, 14).settingsLine(left: 20, right: 20)
    }

    private func menu(_ item: SettingsRepository) -> [SettingsStage.Item] {
        let path = "repositories/\(ComputerAPI.segment(item.id))"
        var items = [SettingsStage.Item(title: ui[item.enabled ? "disable" : "enable"], id: "repository-toggle", glyph: item.enabled ? "pause" : "play") { call("PUT", path, ["enabled": .flag(!item.enabled)]) }]
        if item.kind == "git" {
            items.insert(.init(title: ui["sync"], id: "repository-sync", glyph: "reload") { call("POST", path + "/sync", said: ui["synced"]) }, at: 0)
            items.append(.init(title: ui["remove"], id: "repository-remove", glyph: "trash", danger: true) {
                Task { if await desk.stage.ask(ui["removeRepositoryTitle", ["name": item.name]], ui["removeRepositoryBody"], confirm: ui["remove"], danger: true) { call("DELETE", path) } }
            })
        }
        return items
    }

    private func call(_ method: String, _ path: String, _ body: SettingsPayload = [:], said: String? = nil) {
        Task {
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change(method, path, body) }; if let said { desk.stage.say(said) }; attempt += 1 }
            catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func connect() {
        let address = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !connecting, !address.isEmpty else { focused = "repository-url"; return }
        connecting = true
        Task {
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("POST", "repositories", ["url": .text(address)]) }; url = ""; desk.stage.say(ui["synced"]); attempt += 1 }
            catch { if desk.current { desk.stage.fail(error, ui) } }
            connecting = false
        }
    }
}
