import SwiftUI

/// Decision 0313: Settings › Permissions, page for page (apps/linux/web/permissions.ts). A change carries the revision it was made on; where its answer didn't
/// come, only its number is kept and the Host is asked what became of it. Nothing is sent twice.
nonisolated struct SettingsRuleBook: Decodable, Sendable {
    enum Policy: String, Decodable, Sendable { case allow, ask, block }
    enum Group: String, CaseIterable, Sendable { case connectors, websites, spaces, scheduledTasks, protocols, computer, coding, conversations }
    struct Action: Decodable, Identifiable, Sendable {
        enum Part: String, Decodable, Sendable { case read, write, background }
        let id, label, scope: String
        let group: Part
        let available: Bool
        let reason: String?
        let policy: Policy?
        let effective: Policy
    }
    struct Thing: Decodable, Identifiable, Sendable {
        let id, name: String
        let actions: [Action]?
        let available, custom, enabled: Bool?
        let reason: String?
    }
    struct Defaults: Decodable, Sendable { let connectors, web: String }
    struct About: Decodable, Sendable { let agent: String }
    let available: Bool
    let revision: Int
    let publicLookup: Bool?
    let defaults: Defaults
    let advancedOverrides: Bool
    let objects: [String: [Thing]]
    let computerAbout: About?

    func things(_ group: Group) -> [Thing]? { objects[group.rawValue] }
    var valid: Bool {
        available && revision >= 0 && [defaults.connectors, defaults.web].allSatisfy { ["some", "ask"].contains($0) } &&
            [Group.connectors, .websites, .spaces, .scheduledTasks, .protocols].allSatisfy { things($0) != nil } && objects.values.allSatisfy { $0.count <= 1001 }
    }
}

@MainActor @Observable
final class SettingsRules {
    enum Stage { case loading, ready, saving, failed(String), refused(String), unknown, unverified(String), unconfirmed, proof(String) }
    private(set) var stage = Stage.loading
    var ready: Bool { if case .ready = stage { true } else { false } }
    /// What became of a change is asked, not which rule it was.
    var asking: Bool { switch stage { case .unknown, .unverified, .unconfirmed, .proof: true; default: false } }
    private(set) var book: SettingsRuleBook?
    private let desk: SettingsDesk
    private let key = "permissions"

    init(_ desk: SettingsDesk) {
        self.desk = desk
        if desk.session.settings.requests[key] != nil { stage = .unknown }
    }

    private var ui: WorkspaceStrings { desk.ui }
    private var intent: [String: String]? { desk.session.settings.requests[key] }
    private func forget() { desk.session.settings.requests[key] = nil }

    func load() async {
        guard intent == nil else { return }
        if book == nil { stage = .loading }
        do {
            let next: SettingsRuleBook = try await desk.client.get("permissions/@muse")
            guard !Task.isCancelled else { return }
            guard next.valid else { throw SettingsForm.Refusal(ui["ppUnavailable"]) }
            book = next
            stage = .ready
        } catch { if !Task.isCancelled { stage = .failed(SettingsFailure.said(error, ui)) } }
    }

    private nonisolated struct Proof: Decodable { let requestId: String; let revision: Int; let outcome: String?; let inputApplied, replayed: Bool? }

    func save(_ change: [String: SettingsPayload]) async {
        guard desk.idle, intent == nil, let book else { return }
        let id = UUID().uuidString.lowercased()
        desk.session.settings.requests[key] = ["requestId": id]
        stage = .saving
        do {
            let proof: Proof = try await desk.keep {
                try await desk.client.change("POST", "permissions/@muse", .object(change.merging(["requestId": .text(id), "expectedRevision": .number(book.revision)]) { a, _ in a }))
            }
            guard proof.requestId == id, proof.inputApplied == true, proof.replayed == false, proof.revision > book.revision else { stage = .unknown; return }
            forget()
            await load()
            if desk.current, case .ready = stage { desk.stage.say(ui["saved"]) }
        } catch {
            if let status = (error as? ComputerAPI.Failure)?.status, (400..<500).contains(status) { forget(); stage = .refused(SettingsFailure.said(error, ui)) } else { stage = .unknown }
        }
    }

    func verify() async {
        guard let id = intent?["requestId"] else { return }
        do {
            let proof: Proof = try await desk.client.get("permissions/@muse/requests/\(id)")
            guard proof.requestId == id, let outcome = proof.outcome, ["committed", "superseded", "unconfirmed"].contains(outcome) else { throw SettingsForm.Refusal(ui["ppUnavailable"]) }
            if outcome == "unconfirmed" { stage = .unconfirmed; return }
            forget()
            stage = .proof(ui[outcome == "committed" ? "ppVerified" : "ppSuperseded"])
        } catch { stage = .unverified(SettingsFailure.said(error, ui)) }
    }

    func inspect() async { forget(); book = nil; await load() }

    func reset(_ scope: String, _ name: String) async {
        guard desk.idle, intent == nil else { return }
        guard await desk.stage.ask(ui[scope == "all" ? "ppResetAll" : "ppReset"], scope == "all" ? ui["ppResetAllBody"] : ui["ppResetScopeBody", ["name": name]], confirm: ui["ppResetConfirm"], danger: true) else { return }
        await save(["operation": "reset", "object": .text(scope), "confirm": true])
    }

    func choose(_ action: SettingsRuleBook.Action, _ policy: SettingsRuleBook.Policy) async { await save(["operation": "action", "id": .text(action.id), "policy": .text(policy.rawValue)]) }
}

/// Rules stand on a card with stronger lines between them.
struct SettingsRuleCard<Content: View>: View {
    var title: String?
    var gap: CGFloat = 6
    var top: CGFloat = 24
    @ViewBuilder let content: () -> Content
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let title { Text(verbatim: title).pageText(14, 20, .medium).foregroundStyle(Theme.workspaceSecondary).padding(.bottom, gap).accessibilityAddTraits(.isHeader) }
            SettingsCard(color: Color(light: 0xEAEAEA, dark: 0x414344), content: content).environment(\.settingsRuleColor, Theme.settingsStrongRule)
        }
        .padding(.top, top)
    }
}

struct SettingsRuleNote: View {
    let text: String
    /// 24 below a card, 16 below anything else.
    var top: CGFloat = 16
    init(_ text: String, top: CGFloat = 16) { self.text = text; self.top = top }
    var body: some View { SettingsFootnote(text, size: 12, line: 18, inset: 18, top: top) }
}

/// Something to open among the rules.
struct SettingsRuleDrill: View {
    let title, id: String
    var glyph: String?
    var detail: String?
    var count = ""
    var chevron: CGFloat = 16
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                if let glyph { GlyphIcon(glyph, size: 18).foregroundStyle(Theme.settingsNote) }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: title).pageText(14, 20)
                    if let detail, !detail.isEmpty { Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                if !count.isEmpty { Text(verbatim: count).pageText(14, glyph == nil ? 21 : 20).foregroundStyle(Theme.settingsNote).lineLimit(1) }
                GlyphIcon("chevron", size: chevron).foregroundStyle(Theme.settingsNote)
            }
            .padding(.horizontal, 18).padding(.vertical, 14).frame(minHeight: 50).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).settingsLine().accessibilityIdentifier("workspace.\(id)")
    }
}

struct SettingsRulesPage: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var rules: SettingsRules?
    @State private var group: SettingsRuleBook.Group?
    @State private var object: String?
    @State private var advanced = false

    var body: some View {
        Group {
            if advanced { SettingsAdvancedRules { advanced = false } }
            else if let rules {
                SettingsPage(title: title(rules), look: .round, back: up, last: 20, place: [group?.rawValue ?? "", object ?? ""]) {
                    SettingsRulesFrame(rules: rules, advanced: { advanced = true }) { book in
                        if let group { SettingsRuleGroup(rules: rules, book: book, group: group, object: $object) } else { root(rules, book) }
                    }
                }
            } else { Color.clear }
        }
        .onAppear(perform: enter)
        .task(id: advanced) { if !advanced { await rules?.load() } }
    }

    private func enter() {
        guard rules == nil else { return }
        rules = SettingsRules(desk)
        if let review = desk.take("review") { if review == "advanced" { advanced = true } else { group = .init(rawValue: review) } }
        // A task's "View permissions" and an app's lead straight to their own rules.
        if let path = desk.take("path")?.split(separator: "/", maxSplits: 1).map(String.init), let first = path.first, let known = SettingsRuleBook.Group(rawValue: first) {
            group = known
            if path.count > 1, known == .scheduledTasks || known == .computer { object = path[1].removingPercentEncoding ?? path[1] }
        }
    }

    private var up: (() -> Void)? {
        if group == nil { return back }
        return { if object != nil { object = nil } else { group = nil } }
    }

    private func title(_ rules: SettingsRules) -> String {
        guard let group, !rules.asking else { return ui["permissions"] }
        guard let object, let thing = rules.book?.things(group)?.first(where: { $0.id == object }) else { return SettingsRuleGroup.name(group, ui) }
        return group == .computer ? object == "@computer" ? ui["ppComputerStepsOn"] : thing.name : ui.host(thing.name)
    }

    @ViewBuilder private func root(_ rules: SettingsRules, _ book: SettingsRuleBook) -> some View {
        defaults(rules, book, "connectors", chosen: book.defaults.connectors, top: 0)
        defaults(rules, book, "web", chosen: book.defaults.web, top: 24)
        SettingsRuleCard(title: ui["ppManage"]) {
            ForEach(SettingsRuleBook.Group.allCases, id: \.self) { id in
                if let things = book.things(id) { SettingsRuleDrill(title: SettingsRuleGroup.name(id, ui), id: "permission-group-\(id.rawValue)", count: String(things.count)) { group = id } }
            }
        }
        SettingsRuleNote(ui[book.advancedOverrides ? "ppAdvancedOverridesPlain" : "ppDefaultsPlain"], top: 24)
        SettingsRuleCard(top: 16) { SettingsRuleDrill(title: ui["ppAdvanced"], id: "permission-advanced", detail: ui["ppAdvancedPlain"]) { advanced = true } }
        SettingsRuleCard {
            Button { Task { await rules.reset("all", ui["ppResetAll"]) } } label: {
                Text(verbatim: ui["ppResetAll"]).pageText(14, 20, .medium).foregroundStyle(Theme.settingsDanger).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 18).frame(minHeight: 56).contentShape(Rectangle())
            }
            .buttonStyle(SettingsRowPress()).accessibilityIdentifier("workspace.permission-reset-all")
        }
    }

    private func defaults(_ rules: SettingsRules, _ book: SettingsRuleBook, _ which: String, chosen: String, top: CGFloat) -> some View {
        let connectors = which == "connectors"
        return SettingsRuleCard(title: ui[connectors ? "ppConnectorDefaults" : "ppWebDefaults"], top: top) {
            ForEach(["some", "ask"], id: \.self) { value in
                let body = value == "some" ? ui[connectors ? "ppConnectorSomeBody" : book.publicLookup == true ? "ppWebPublicLookupBody" : "ppWebSomeBody"] : ui[connectors ? "ppConnectorAskBody" : "ppWebAskBody"]
                Button { if chosen != value { Task { await rules.save(["operation": "default", "target": .text(which), "value": .text(value)]) } } } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: ui[value == "some" ? "ppSome" : "ppAlwaysAsk"]).pageText(14, 20)
                            Text(verbatim: body).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                        }
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        GlyphIcon("check", size: 20).opacity(chosen == value ? 1 : 0)
                    }
                    .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
                }
                .buttonStyle(SettingsRowPress()).settingsLine().accessibilityAddTraits(chosen == value ? .isSelected : []).accessibilityIdentifier("workspace.permission-default-\(which)-\(value)")
            }
        }
    }
}

/// What stands in the rules' place while they are read, can't be read, or wait for a proof.
struct SettingsRulesFrame<Content: View>: View {
    let rules: SettingsRules
    var advanced: (() -> Void)?
    @ViewBuilder let content: (SettingsRuleBook) -> Content
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        switch rules.stage {
        case .loading: SettingsLoading(text: ui["personalLoading"], accent: desk.session.palette)
        case .saving: Text(verbatim: ui["ppSaving"]).pageText(14, 21).padding(.vertical, 14).accessibilityIdentifier("workspace.permission-saving")
        case .ready: if let book = rules.book { content(book) }
        case .failed(let why):
            failed(why) {
                button(ui["museRetry"], "permission-retry") { await rules.load() }
                if let advanced { Button(ui["ppAdvanced"], action: advanced).buttonStyle(SettingsButtonStyle(kind: .ghost)).accessibilityIdentifier("workspace.permission-advanced") }
            }
        case .refused(let why): failed(why) { button(ui["ppReload"], "permission-reload") { await rules.load() } }
        case .unknown: noted(ui["ppUnknown"], "permission-unknown") { button(ui["ppVerify"], "permission-verify") { await rules.verify() } }
        case .unverified(let why): failed(why, note: ui["ppNoReplay"]) { check }
        case .unconfirmed: noted(ui["ppUnconfirmed"], "permission-unknown") { check }
        case .proof(let what): noted(what, "permission-proof", again: false) { button(ui["ppReload"], "permission-reload") { await rules.load() } }
        }
    }

    @ViewBuilder private var check: some View {
        button(ui["ppInspect"], "permission-inspect") { await rules.inspect() }
        button(ui["ppVerify"], "permission-verify") { await rules.verify() }
    }
    private func failed(_ why: String, note: String? = nil, @ViewBuilder _ buttons: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsProblem(why, id: "permission-error")
            if let note { SettingsRuleNote(note).padding(.bottom, 16) }
            HStack(spacing: 0, content: buttons).padding(.bottom, 12)
        }
    }
    private func noted(_ what: String, _ id: String, again: Bool = true, @ViewBuilder _ buttons: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SettingsRuleNote(what).accessibilityIdentifier("workspace.\(id)")
            if again { SettingsRuleNote(ui["ppNoReplay"]) }
            HStack(spacing: 0, content: buttons).padding(.top, 16).padding(.bottom, 12)
        }
    }
    private func button(_ title: String, _ id: String, _ run: @escaping () async -> Void) -> some View {
        Button(title) { Task { await run() } }.buttonStyle(SettingsButtonStyle()).accessibilityIdentifier("workspace.\(id)")
    }
}

/// The rules of one group, and of one thing in it.
struct SettingsRuleGroup: View {
    let rules: SettingsRules
    let book: SettingsRuleBook
    let group: SettingsRuleBook.Group
    @Binding var object: String?
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui

    static func name(_ group: SettingsRuleBook.Group, _ ui: WorkspaceStrings) -> String {
        switch group {
        case .connectors: ui["museConnectors"]
        case .websites: ui["ppWebsites"]
        case .spaces: ui["librarySpaces"]
        case .scheduledTasks: ui["ppScheduledTasks"]
        case .protocols: ui["ppProtocols"]
        case .computer: ui["ppComputer"]
        case .coding: ui["ppCoding"]
        case .conversations: ui["ppPastChats"]
        }
    }

    var body: some View {
        let things = book.things(group) ?? [], agent = book.computerAbout?.agent ?? ""
        switch group {
        case .protocols:
            SettingsRuleCard(top: 0) { ForEach(things) { wire($0) } }
            SettingsRuleNote(ui["ppNetworkBoundary"], top: 24)
        case .computer:
            if let object, let thing = things.first(where: { $0.id == object }) { computer(thing, agent) }
            else {
                let apps = things.filter { $0.id != "@computer" }
                SettingsRuleCard(top: 0) {
                    if let steps = things.first(where: { $0.id == "@computer" }) {
                        SettingsRuleDrill(title: ui["ppComputerStepsOn"], id: "permission-object-@computer", detail: steps.custom == true ? ui["ppCustomPermissions"] : nil) { object = steps.id }
                    }
                }
                if apps.isEmpty { SettingsRuleNote(ui["ppComputerNoApps", ["agent": agent]], top: 24) }
                else { SettingsRuleCard(title: ui["ppComputerApps"]) { ForEach(apps) { app in SettingsRuleDrill(title: app.name, id: "permission-object-\(app.id)", detail: app.custom == true ? ui["ppCustomPermissions"] : nil) { object = app.id } } } }
            }
        case .coding:
            let actions = things.first { $0.id == "@coding" }?.actions ?? []
            single(actions, "coding:@coding", ui["ppCoding"], ui["ppCodingBoundary", ["agent": agent]])
            if actions.contains(where: { $0.id == "ox.code.review" }) { SettingsRuleNote(ui["ppCodingReview"]) }
        case .conversations: single(things.first { $0.id == "@conversations" }?.actions ?? [], "conversations:@conversations", ui["ppPastChats"], ui["ppPastChatsBoundary", ["agent": agent]])
        default:
            if let object, let thing = things.first(where: { $0.id == object }) { SettingsRuleThing(rules: rules, thing: thing, group: group) }
            else {
                SettingsRuleCard(title: group == .websites ? ui["ppWebsiteRules"] : Self.name(group, ui), top: 0) {
                    if things.isEmpty { SettingsRuleNote(ui[group == .spaces ? "ppNoSpaces" : group == .scheduledTasks ? "ppNoSchedules" : "ppNoWebsites"]).padding(.bottom, 16) }
                    ForEach(things) { thing in
                        SettingsRuleDrill(title: ui.host(thing.name), id: "permission-object-\(thing.id)", detail: thing.custom == true ? ui["ppCustomPermissions"] : thing.available == true ? nil : ui["ppUnavailableShort"]) { object = thing.id }
                    }
                }
            }
        }
    }

    @ViewBuilder private func single(_ actions: [SettingsRuleBook.Action], _ scope: String, _ name: String, _ words: String) -> some View {
        SettingsRuleCard(top: 0) { ForEach(actions) { SettingsRule(rules: rules, action: $0) } }
        SettingsRuleReset { await rules.reset(scope, name) }
        SettingsRuleNote(words)
    }

    @ViewBuilder private func computer(_ thing: SettingsRuleBook.Thing, _ agent: String) -> some View {
        let steps = thing.id == "@computer", name = steps ? ui["ppComputerStepsOn"] : thing.name
        SettingsRuleCard(top: 0) {
            ForEach(thing.actions ?? []) { action in
                SettingsRule(rules: rules, action: action, label: steps || action.id.contains("#") ? nil : ui[action.id.hasPrefix("ox.computer.send:") ? "ppComputerSendApp" : "ppComputerUseApp", ["app": thing.name]])
            }
        }
        SettingsRuleReset { await rules.reset("computer:\(thing.id)", name) }
        SettingsRuleNote(steps ? ui["ppComputerBoundary", ["agent": agent, "answer": ui[desk.has("plainAnswers") ? "answerKind" : "alwaysApprove"]]] : ui["ppComputerAppBoundary", ["agent": agent, "app": thing.name]])
    }

    private func wire(_ item: SettingsRuleBook.Thing) -> some View {
        let words: (String, String, String) = switch item.id {
        case "ssh": (ui["ppSSH"], ui["dpSSHBody"], "code")
        case "smtp": (ui["ppSMTP"], ui["dpSMTPBody"], "mail")
        case "imap": (ui["ppIMAP"], ui["dpIMAPBody"], "mail")
        case "database": (ui["ppDatabase"], ui["dpDatabaseBody"], "file")
        case "ftp": (ui["ppFTP"], ui["dpFTPBody"], "transfer")
        case "dns": (ui["ppDNS"], ui["ppDNSBoundary"], "globe")
        case "tcp": (ui["ppTCP"], ui["dpTCPBody"], "globe")
        default: (ui["ppUDP"], ui["dpUDPBody"], "globe")
        }
        let on = item.enabled == true
        return HStack(spacing: 12) {
            GlyphIcon(words.2, size: 18)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: words.0).pageText(14, 20)
                Text(verbatim: words.1).pageText(12, 16).foregroundStyle(Theme.settingsNote)
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Toggle(words.0, isOn: Binding(get: { on }, set: { _ in Task { await change(item, words.0) } })).labelsHidden().toggleStyle(SettingsSwitch(accent: desk.session.palette, size: CGSize(width: 36, height: 22)))
                .settingsDisabled(item.available != true).accessibilityIdentifier("workspace.permission-protocol-toggle-\(item.id)")
        }
        .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 55).settingsLine()
    }

    private func change(_ item: SettingsRuleBook.Thing, _ name: String) async {
        let enable = item.enabled != true
        guard item.available == true, await desk.stage.ask(ui[enable ? "dpEnableNamed" : "dpDisableNamed", ["protocol": name]], ui[!enable ? "dpConfirmDisable" : item.id == "dns" ? "dpConfirmDNS" : "dpConfirmEnable"],
                                                          confirm: ui[enable ? "dpEnable" : "dpDisable"], danger: !enable) else { return }
        await rules.save(["operation": "protocol", "id": .text(item.id), "enabled": .flag(enable), "confirm": true])
    }
}

/// Everything one connector, site, space or task may do.
struct SettingsRuleThing: View {
    let rules: SettingsRules
    let thing: SettingsRuleBook.Thing
    let group: SettingsRuleBook.Group
    var top: CGFloat = 0
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        let browser = thing.id == "@browser", actions = thing.actions ?? [], parts = [SettingsRuleBook.Action.Part.read, .write, .background].filter { part in actions.contains { $0.group == part } }
        let scope = browser ? "browser" : "\(group == .connectors ? "connector" : group == .websites ? "website" : group == .spaces ? "space" : "schedule"):\(thing.id)"
        ForEach(parts, id: \.self) { part in
            SettingsRuleCard(title: ui[part == .read ? "ppRead" : part == .write ? "ppWrite" : "ppBackground"], top: part == parts.first ? top : 24) {
                ForEach(actions.filter { $0.group == part }) { SettingsRule(rules: rules, action: $0) }
            }
        }
        SettingsRuleReset { await rules.reset(scope, ui.host(thing.name)) }
        SettingsRuleNote(ui[browser ? "ppBrowserBoundary" : group == .spaces ? "ppSpaceBoundary" : group == .scheduledTasks ? "ppScheduleBoundary" : "ppConnectorBoundary"])
    }
}

struct SettingsRuleReset: View {
    let run: () async -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        Button(ui["ppReset"]) { Task { await run() } }.buttonStyle(SettingsButtonStyle(kind: .dangerText)).frame(maxWidth: .infinity, alignment: .trailing).padding(.top, 24)
            .accessibilityIdentifier("workspace.permission-reset-object")
    }
}

/// One action, and what it may do.
struct SettingsRule: View {
    let rules: SettingsRules
    let action: SettingsRuleBook.Action
    var label: String?
    @Environment(\.workspaceStrings) private var ui

    private func name(_ policy: SettingsRuleBook.Policy) -> String { ui[policy == .allow ? "ppAllow" : policy == .ask ? "ppAsk" : "ppDeny"] }

    /// An action that follows the default says nothing; only exceptions are called out.
    private var detail: String? {
        if action.available { return action.scope == "restriction" ? ui["ppRestricted"] : action.policy == nil ? nil : ui["ppCustom"] }
        return action.reason?.hasPrefix("Safe origin-bound") == true ? ui["ppFillPlain"] : ui.host(action.reason ?? ui["ppUnavailable"])
    }

    var body: some View {
        let title = label ?? ui.host(action.label)
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: title).pageText(14, 20)
                if let detail { Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            SettingsMenuButton(id: "permission-policy-\(action.id)", label: title, rules: true) {
                [SettingsRuleBook.Policy.allow, .ask, .block].map { policy in .init(title: name(policy), id: "permission-option-\(policy.rawValue)") { Task { await rules.choose(action, policy) } } }
            } mark: {
                HStack(spacing: 6) {
                    Text(verbatim: action.available || action.id.hasPrefix("ox.computer.app:") ? name(action.effective) : ui["ppUnavailableShort"]).pageText(14, 20).foregroundStyle(action.available ? Theme.settingsText : Theme.settingsNote)
                    if action.available { GlyphIcon("chevron", size: 14).rotationEffect(.degrees(90)).foregroundStyle(Theme.settingsNote) }
                }
                .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 44).fixedSize()
            }
            .disabled(!action.available)
        }
        .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 60).settingsLine()
    }
}

// MARK: - Advanced

/// Rules for single actions, from the widest to the narrowest.
private struct SettingsAdvancedRules: View {
    nonisolated struct Action: Decodable, Identifiable, Sendable { let id, label: String; let group, policy: String?; let `default`: String? }
    nonisolated struct Book: Decodable, Sendable {
        nonisolated struct Own: Decodable, Sendable { let policy: String?; let actions: [Action] }
        nonisolated struct Service: Decodable, Identifiable, Sendable { let domain, name: String; let policy: String?; var id: String { domain } }
        let `default`: String?
        let builtIn: Own
        let services: [Service]
    }
    nonisolated struct Page: Decodable, Sendable { let name: String; let policy: String?; let actions: [Action] }
    private enum Level: Hashable { case root, own, group(String), service(String) }
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var level = Level.root
    @State private var book: Book?
    @State private var page: Page?
    @State private var problem: (any Error)?
    @State private var attempt = 0

    private static let groups = ["conversations", "models", "web", "skills", "tasks", "review", "services", "repositories", "settings"]

    private func group(_ action: Action) -> String {
        if let own = ["ox.app.defaultModel": "models", "ox.app.setDefaultModel": "models", "ox.app.repositories": "repositories"][action.id] { return own }
        return ["conversation": "conversations", "provider": "models", "secret": "models", "web": "web", "watch": "web", "schedule": "skills", "skill": "skills", "memory": "review", "todo": "tasks", "repository": "repositories",
                "app": "settings", "library": "conversations", "space": "conversations", "feed": "conversations", "idea": "conversations", "identity": "settings"][action.group ?? ""] ?? "settings"
    }

    private func name(_ group: String) -> String {
        switch group {
        case "conversations": ui["groupConversations"]
        case "models": ui["groupModels"]
        case "web": ui["groupWeb"]
        case "skills": ui["groupSkills"]
        case "tasks": ui["todoTasks"]
        case "review": ui["memory"]
        case "services": ui["services"]
        case "repositories": ui["repositories"]
        default: ui["groupAppSettings"]
        }
    }

    private func word(_ policy: String?) -> String { ui[policy == "ask" ? "policyAsk" : policy == "allow" ? "policyAllow" : policy == "block" ? "policyBlock" : "policyDefault"] }

    private var title: String {
        switch level {
        case .root: ui["ppAdvanced"]
        case .own: ui["builtIntoOx"]
        case .group(let group): name(group)
        case .service(let domain): page?.name ?? book?.services.first { $0.domain == domain }?.name ?? domain
        }
    }

    private func up() {
        switch level {
        case .root: leave()
        case .own, .service: level = .root
        case .group: level = .own
        }
    }

    var body: some View {
        SettingsPage(title: title, back: up, place: level) {
            if let problem { SettingsTrouble(error: problem) { attempt += 1 } }
            else if let book { content(book) }
        }
        .task(id: "\(level) \(attempt)") { await read() }
    }

    private func read() async {
        do {
            if case .service(let domain) = level {
                if page != nil, attempt == 0 { page = nil }
                let next: Page = try await desk.client.get("permissions/\(ComputerAPI.segment(domain))")
                if !Task.isCancelled { page = next }
            } else {
                page = nil
                let next: Book = try await desk.client.get("permissions")
                if !Task.isCancelled { book = next }
            }
            if !Task.isCancelled { problem = nil }
        } catch { if !Task.isCancelled { problem = error } }
    }

    @ViewBuilder private func content(_ book: Book) -> some View {
        switch level {
        case .root:
            SettingsFootnote(ui["permissionsBody"], inset: 0, top: 0)
            SettingsGroup { all(ui["allActions"], book.default, "default", nil, "permission-default-select") }
            SettingsGroup { SettingsDrill(title: ui["builtIntoOx"], id: "permission-builtin", value: word(book.builtIn.policy)) { level = .own } }
            SettingsGroup(title: ui["services"]) {
                LazyVStack(spacing: 0) {
                    ForEach(book.services) { service in SettingsDrill(title: service.name, id: "permission-service-\(service.domain)", value: word(service.policy)) { level = .service(service.domain) } }
                }
            }
        case .own:
            SettingsGroup(top: 0) { all(ui["allBuiltIn"], book.builtIn.policy, "source", "ox", "permission-builtin-select") }
            SettingsGroup {
                ForEach(Self.groups.filter { group in book.builtIn.actions.contains { self.group($0) == group } }, id: \.self) { group in
                    SettingsDrill(title: name(group), id: "permission-group-\(group)") { level = .group(group) }
                }
            }
        case .group(let group): SettingsGroup(top: 0) { ForEach(book.builtIn.actions.filter { self.group($0) == group }) { action($0) } }
        case .service(let domain):
            if let page {
                SettingsGroup(top: 0) { all(ui["allServiceActions"], page.policy, "source", domain, "permission-service-select") }
                SettingsGroup { ForEach(page.actions) { action($0) } }
            }
        }
    }

    private func choice(_ label: String, _ value: String?, _ scope: String, _ target: String?, _ id: String) -> some View {
        SettingsChoice(label: label, options: ["", "ask", "allow", "block"].map { .init(id: $0, title: word($0)) }, value: value ?? "", id: id) { next in
            Task {
                do {
                    let _: WorkspaceClient.Anything = try await desk.keep {
                        try await desk.client.change("PUT", "permissions", .object((target.map { ["id": .text($0)] } ?? [:]).merging(["scope": .text(scope), "policy": next.isEmpty ? .none : .text(next)]) { a, _ in a }))
                    }
                } catch { if desk.current { desk.stage.fail(error, ui) } }
                attempt += 1
            }
        }
    }

    private func all(_ title: String, _ value: String?, _ scope: String, _ target: String?, _ id: String) -> some View { SettingsRow(title: title) { choice(title, value, scope, target, id) } }

    private func action(_ action: Action) -> some View {
        let label = ui.host(action.label)
        return SettingsRow(title: label, detail: ui["defaultIs", ["policy": word(action.default)]]) { choice(label, action.policy, "action", action.id, "permission-action-\(action.id)") }
    }
}
