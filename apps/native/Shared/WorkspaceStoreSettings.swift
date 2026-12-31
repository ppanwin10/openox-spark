import SwiftUI

/// Decision 0313: Settings › Secure store: website passwords, what is installed in the assistant's browser, and keys for services (apps/linux/web/settings.ts).
/// What someone writes here goes to the Host once and stays nowhere in the app. A change whose end isn't known is only ever read again.
struct SettingsStore: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var stage = Stage.loading
    @State private var found: Found?
    @State private var status: String?
    @State private var asked: String?
    @State private var attempt = 0
    @State private var checking = false

    private enum Stage: Equatable { case loading, list, form(Entry?), deleting, unknown(String), failed(String), trouble(String), keys }

    nonisolated struct Entry: Decodable, Identifiable, Equatable {
        let id: String
        let revision: Int
        let site: String
        let connectedServices: Int
    }
    nonisolated struct Passwords: Decodable {
        let available: Bool
        let passwords: [Entry]
        let scope: WorkspaceClient.NativeScope?
        let macLogin: String?
    }
    nonisolated struct Installed: Decodable {
        struct Item: Decodable, Identifiable { let id, name, version: String; let sites: [String] }
        let extensions: [Item]
    }
    nonisolated struct Proof: Decodable {
        struct Receipt: Decodable { let id, requestId, operation: String; let expectedRevision, revision: Int }
        let outcome: String
        let receipt: Receipt?
        let password: Entry?
        let replayed, inputApplied: Bool?
    }
    private struct Found {
        let passwords: [Entry]
        /// The Mac whose login password its keychain holds.
        let mac: String?
        let macUnknown: Bool
        let installed: [Installed.Item]?
        let installedUnknown: Bool
        let gone: Bool
    }

    private static let request = "password"
    private var intent: [String: String]? {
        get { desk.session.settings.requests[Self.request] }
        nonmutating set { desk.session.settings.requests[Self.request] = newValue }
    }
    private var privacy: some View {
        SettingsFootnote(ui[desk.has("browserJobs") ? "passwordPrivacyJobsPlain" : "passwordPrivacyPlain"], size: 12, line: 17, inset: 0, top: 20, last: 8)
            .accessibilityIdentifier("workspace.password-privacy")
    }

    var body: some View {
        Group {
            switch stage {
            case .keys: SettingsKeys { stage = .loading; attempt += 1 }
            case .form(let entry): SettingsPasswordForm(entry: entry, footer: AnyView(privacy), leave: { again() }) { try await send($0, $1) } ended: { ended($0) }
            case .unknown(let words):
                SettingsPage(title: ui["museCredentialsStore"], back: { again() }) {
                    SettingsProblem(words, id: "password-unknown")
                    HStack(spacing: 8) {
                        Button(ui["musePasswordVerify"], action: verify).buttonStyle(SettingsButtonStyle(small: true, height: 32)).settingsDisabled(checking).accessibilityIdentifier("workspace.password-verify")
                        Button(ui["close"]) { again() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.password-cancel")
                    }
                    privacy
                }
            default: SettingsPage(title: ui["museCredentialsStore"], back: back) { page }
            }
        }
        .task(id: "\(attempt) \(desk.state != nil)") { if stage == .loading { await load() } }
        .onChange(of: desk.heard("secrets")) { if stage == .list, desk.stage.layers.isEmpty { attempt += 1; stage = .loading } }
        .onAppear { asked = desk.take("review") ?? asked }
    }

    private func again(_ words: String? = nil) {
        status = words
        stage = .loading
        attempt += 1
    }

    @ViewBuilder private var page: some View {
        switch stage {
        case .deleting:
            SettingsFootnote(ui["musePasswordDeleting"], inset: 0, top: 13).accessibilityIdentifier("workspace.password-pending")
            SettingsFootnote(ui["musePasswordPending"], inset: 0, top: 13)
            privacy
        case .failed(let words):
            SettingsProblem(words, id: "password-error")
            Button(ui["musePasswordRefresh"]) { again() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.password-refresh")
            privacy
            keys
        case .trouble(let words):
            intro(false)
            SettingsProblem(words, id: "password-error")
            Button(ui["museRetry"]) { again() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.password-retry")
            recovery
            privacy
            keys
        default:
            intro(stage == .list && intent == nil)
            if found?.gone == true, stage == .list { SettingsProblem(ui["storeRowChanged"], id: "store-row-changed").padding(.top, 14) }
            websites
            if let found, stage == .list { extensions(found) }
            recovery
            if let status, stage == .list { SettingsFootnote(status, inset: 0, top: 13).accessibilityIdentifier("workspace.password-status") }
            privacy
            keys
        }
    }

    private func intro(_ ready: Bool) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: ui["musePasswordIntro"]).pageText(14, 20).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            Button(ui["add"]) { stage = .form(nil) }.buttonStyle(SettingsButtonStyle(kind: .primary, small: true, height: 32, accent: desk.session.palette)).settingsDisabled(!ready)
                .accessibilityIdentifier("workspace.password-add")
        }
        .frame(minHeight: 32)
    }

    private func title(_ words: String) -> some View {
        Text(verbatim: words).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).padding(.top, 24).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var websites: some View {
        title(ui["musePasswords"])
        if stage == .loading { SettingsFootnote(ui["musePasswordLoading"], inset: 0, top: 13).accessibilityIdentifier("workspace.password-loading") }
        else if let found {
            if let mac = found.mac {
                SettingsCard {
                    SettingsRow(title: ui["passwordsThisMac", ["host": mac]], detail: ui["passwordsThisMacBody"]) {
                        Button(ui["unlockRemove"]) { Task { if await SettingsMacPassword.remove(desk, mac) { again() } } }.buttonStyle(SettingsButtonStyle(small: true, height: 32))
                            .accessibilityIdentifier("workspace.password-this-mac-remove")
                    }
                }
                .padding(.top, 8)
            } else if found.macUnknown { SettingsFootnote(ui["storeMacUnavailable"], inset: 0, top: 13).accessibilityIdentifier("workspace.store-mac-unavailable") }
            if found.passwords.isEmpty { SettingsFootnote(ui["musePasswordEmpty"], inset: 0, top: 13).accessibilityIdentifier("workspace.password-empty") }
            else { SettingsCard { ForEach(found.passwords, content: row) }.padding(.top, 8) }
        }
    }

    private func row(_ entry: Entry) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 10) {
                    GlyphIcon("globe", size: 16).foregroundStyle(Theme.settingsNote)
                    Text(verbatim: entry.site).pageText(14, 20).fixedSize(horizontal: false, vertical: true)
                }
                if entry.connectedServices > 0 { Text(verbatim: ui["musePasswordConnections", ["count": ui.count(entry.connectedServices)]]).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            SettingsMore(name: entry.site, id: "password-menu.\(entry.id)", width: 44, height: 44) {
                [.init(title: ui["edit"], id: "password-edit", glyph: "pencil") { stage = .form(entry) },
                 .init(title: ui["delete"], id: "password-delete", glyph: "trash", danger: true) { remove(entry) }]
            }
            .disabled(intent != nil)
        }
        .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 60).settingsLine().settingsReveal(asked == "website:\(entry.id)")
    }

    @ViewBuilder private func extensions(_ found: Found) -> some View {
        if found.installedUnknown {
            title(ui["browserExtensions"])
            SettingsProblem(ui["museReadFailed"], id: "extensions-error").padding(.top, 14)
            Button(ui["museRetry"]) { again() }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).padding(.top, 14).accessibilityIdentifier("workspace.store-extensions-retry")
        } else if let installed = found.installed {
            title(ui["browserExtensions"]).settingsReveal(asked == "extensions")
            if installed.isEmpty { SettingsFootnote(ui["browserExtensionsEmpty"], inset: 0).accessibilityIdentifier("workspace.browser-extensions-empty") }
            else { VStack(spacing: 0) { ForEach(installed) { item in
                HStack(spacing: 12) {
                    SettingsWords(title: "\(item.name) \(item.version)", detail: item.sites.isEmpty ? nil : ui["browserExtensionSites", ["sites": item.sites.joined(separator: ", ")]])
                    Button(ui["remove"]) { uninstall(item) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.browser-extension-remove.\(item.id)")
                }
                .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 56).overlay(alignment: .top) { if item.id != installed.first?.id { Theme.settingsRule.frame(height: 1).padding(.horizontal, 18).allowsHitTesting(false) } }
            } }
            .padding(.top, 8) }
        }
    }

    @ViewBuilder private var recovery: some View {
        if intent != nil {
            VStack(alignment: .leading, spacing: 8) {
                SettingsProblem(ui["musePasswordUnknown"], id: "password-recovery")
                Button(ui["musePasswordVerify"], action: verify).buttonStyle(SettingsButtonStyle(small: true, height: 32)).settingsDisabled(checking).accessibilityIdentifier("workspace.password-verify")
            }
            .padding(.top, 16)
        }
    }

    private var keys: some View {
        Button { stage = .keys } label: {
            HStack(spacing: 12) {
                Text(verbatim: ui["musePasswordAdvanced"]).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: "›").pageText(20, 20).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            }
            .padding(.horizontal, 16).frame(height: 48).background(Color(light: 0xEAEAEA, dark: 0x414344), in: RoundedRectangle(cornerRadius: 16, style: .circular)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.top, 12).accessibilityIdentifier("workspace.password-advanced")
    }

    // MARK: Reading

    private func load() async {
        guard desk.state != nil else { return }
        let client = desk.client, checked = desk.sealed && desk.has("storeSettings")
        do {
            guard desk.has("secureStore") else { throw SettingsForm.Refusal(ui["musePasswordUnavailable"]) }
            let list: Passwords = try await client.get(checked ? "passwords?review=1" : "passwords")
            guard list.available, !checked || list.scope == client.nativeScope && list.passwords.count <= 500 && Set(list.passwords.map(\.id)).count == list.passwords.count &&
                    list.passwords.allSatisfy(Self.website) else { throw SettingsForm.Refusal(ui["musePasswordUnavailable"]) }
            var mac = checked && list.macLogin == "saved" && desk.has("macUnlock") ? desk.state?.host.id : nil
            if !checked, desk.has("macUnlock"), let agent: SettingsAgent = try? await client.get("computer/agent"), agent.unlock?.saved == true { mac = agent.name }
            let installed: Installed? = checked && !desk.has("browserJobs") ? nil : try? await client.get("browser-extensions")
            guard !Task.isCancelled else { return }
            let gone = asked.map { $0.hasPrefix("website=") || $0 == "website" } == true && !list.passwords.contains { $0.id == wanted?.id && $0.revision == wanted?.revision }
            found = Found(passwords: list.passwords, mac: mac, macUnknown: checked && list.macLogin == "unavailable", installed: installed?.extensions,
                          installedUnknown: checked && desk.has("browserJobs") && installed == nil, gone: gone)
            stage = .list
            open()
        } catch {
            if !Task.isCancelled { stage = .trouble(SettingsFailure.said(error, ui)) }
        }
    }

    /// The website an address asked for.
    private var wanted: (id: String, revision: Int)? { desk.asked["id"].flatMap { id in desk.asked["revision"].flatMap(Int.init).map { (id, $0) } } }

    private func open() {
        guard let ask = asked, intent == nil else { asked = nil; return }
        switch ask {
        case "add": asked = nil; stage = .form(nil)
        case "advanced": asked = nil; stage = .keys
        case "website": asked = wanted.map { "website:\($0.id)" }
        default: break
        }
    }

    private static func website(_ item: Entry) -> Bool {
        guard WorkspaceClient.identifier(item.id), item.revision > 0, item.connectedServices >= 0, item.site.count <= 256, let url = URL(string: item.site),
              url.scheme == "https" || url.scheme == "http", let origin = HostAddress.origin(of: url) else { return false }
        return origin.absoluteString == item.site
    }

    // MARK: Changing

    enum End { case done(String), unknown }

    /// Hands a change to the Host. Throws only what it certainly refused.
    private func send(_ operation: String, _ given: (id: String, revision: Int, fields: [String: String])) async throws -> End {
        let request = UUID().uuidString.lowercased(), mine = ["id": given.id, "requestId": request, "operation": operation, "expectedRevision": String(given.revision)]
        var body: [String: SettingsPayload] = given.fields.mapValues(SettingsPayload.text)
        body["requestId"] = .text(request)
        if operation == "add" { body["id"] = .text(given.id) } else { body["expectedRevision"] = .number(given.revision); body["confirm"] = true }
        intent = mine
        do {
            let proof: Proof = try await desk.keep { [body] in
                try await desk.client.change(operation == "add" ? "POST" : operation == "edit" ? "PATCH" : "DELETE", operation == "add" ? "passwords" : "passwords/\(given.id)", .object(body))
            }
            guard proof.inputApplied == true, proof.replayed == false, let words = settled(proof, mine) else { return .unknown }
            return .done(words)
        } catch {
            guard SettingsStoreRefusal.certain(error) else { return .unknown }
            if intent == mine { intent = nil }
            throw error
        }
    }

    private func ended(_ end: End) {
        switch end {
        case .done(let words): desk.stage.say(words); again(words)
        case .unknown: stage = .unknown(ui["musePasswordUnknown"])
        }
    }

    /// What a proof says of a change, once it is about that change and nothing else.
    private func settled(_ proof: Proof, _ mine: [String: String]) -> String? {
        guard let receipt = proof.receipt, receipt.requestId == mine["requestId"], receipt.id == mine["id"], receipt.operation == mine["operation"],
              String(receipt.expectedRevision) == mine["expectedRevision"], receipt.revision > 0 else { return nil }
        let words: String
        switch proof.outcome {
        case "committed":
            guard receipt.operation == "delete" ? proof.password == nil : proof.password?.id == receipt.id && proof.password?.revision == receipt.revision else { return nil }
            words = ui[receipt.operation == "add" ? "musePasswordAdded" : receipt.operation == "edit" ? "musePasswordUpdated" : "musePasswordDeleted"]
        case "superseded", "deleted": words = ui["musePasswordSuperseded"]
        default: return nil
        }
        if intent == mine { intent = nil }
        return words
    }

    private func verify() {
        guard let mine = intent, let request = mine["requestId"], !checking else { return }
        checking = true
        Task {
            defer { checking = false }
            do {
                let proof: Proof = try await desk.keep { try await desk.client.get("passwords/requests/\(request)") }
                if let words = settled(proof, mine) { desk.stage.say(words); again(words) } else { stage = .unknown(ui["musePasswordUnconfirmed"]) }
            } catch { stage = .unknown(ui["musePasswordVerifyUnavailable"]) }
        }
    }

    private func remove(_ entry: Entry) {
        Task {
            guard intent == nil, await desk.stage.ask(ui["musePasswordDeleteTitle", ["site": entry.site]], ui["deleteSecretBody"], confirm: ui["delete"], danger: true, id: "password-delete-confirm"),
                  stage == .list else { return }
            stage = .deleting
            do { ended(try await send("delete", (entry.id, entry.revision, [:]))) }
            catch { stage = .failed(SettingsFailure.plain(error, ui)) }
        }
    }

    private func uninstall(_ item: Installed.Item) {
        Task {
            guard await desk.stage.ask(ui["browserExtensionRemoveTitle", ["name": item.name]], ui["browserExtensionRemoveBody"], confirm: ui["remove"], danger: true, id: "browser-extension-remove-confirm") else { return }
            do {
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "browser-extensions/\(item.id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? item.id)") }
                again()
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

/// Which refusals of the Host's store mean that nothing was saved.
enum SettingsStoreRefusal {
    static func certain(_ error: any Error) -> Bool {
        guard let failure = error as? ComputerAPI.Failure, failure.status > 0 else { return false }
        return failure.status < 500 || ["write_failed", "store_full", "storage_invalid", "storage_unavailable", "storage_changed"].contains(failure.code ?? "")
    }
}

/// How the assistant stands with this Mac, as the Host answers it.
nonisolated struct SettingsAgent: Decodable, Sendable {
    struct Opened: Decodable, Sendable {
        struct Seen: Decodable, Sendable { let app: String; let title: String? }
        let at, name: String
        let `for`: String
        let mainChat, temporary, gone, more: Bool?
        let saw: [Seen]
        let seconds: Double?
        let end: String?
    }
    struct Unlock: Decodable, Sendable { let saved: Bool; let alone: Bool?; let last: Opened? }
    let name: String
    let enabled, bridge, screen, accessibility, local: Bool
    let unlock: Unlock?
    let terminalTabs: String?
}

/// The Mac's login password: kept by its own keychain, written once, and never shown.
enum SettingsMacPassword {
    static func remove(_ desk: SettingsDesk, _ name: String) async -> Bool {
        do {
            let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "computer/agent/unlock/password") }
            desk.stage.say(desk.ui["unlockRemovedToast", ["host": name]])
            return true
        } catch {
            if desk.current { desk.stage.fail(error, desk.ui) }
            return false
        }
    }

    static func save(_ desk: SettingsDesk, _ name: String) async -> Bool {
        let ui = desk.ui
        guard desk.sealed else {
            desk.stage.tell(ui["unlockInsecureTitle"], ui["unlockInsecureBody", ["host": name]], confirm: ui["ok"], id: "unlock-insecure-dialog")
            return false
        }
        let saved = await desk.stage.form(ui["unlockSaveTitle"], message: ui["unlockSaveBody"], fields: [.init(name: "password", label: ui["unlockPasswordLabel"], kind: .secret, reveal: true, id: "unlock-password")],
                                          confirm: { ui["unlockSaveConfirm"] }, id: "unlock-dialog") { given in
            let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("POST", "computer/agent/unlock/password", ["password": .text(given["password"] ?? "")]) }
        }
        if saved { desk.stage.say(ui["unlockSavedToast", ["host": name]]) }
        return saved
    }
}

// MARK: - One website's password

private struct SettingsPasswordForm: View {
    typealias Given = (id: String, revision: Int, fields: [String: String])
    let entry: SettingsStore.Entry?
    let footer: AnyView
    let leave: () -> Void
    let send: (String, Given) async throws -> SettingsStore.End
    let ended: (SettingsStore.End) -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var id = UUID().uuidString.lowercased()
    @State private var url = ""
    @State private var user = ""
    @State private var password = ""
    @State private var shown = false
    @State private var stage = Stage.open
    @State private var problem: String?
    @FocusState private var focused: String?
    private enum Stage { case open, asking, sending, stale }

    private var ready: Bool {
        entry != nil ? !(url + user + password).isEmpty : !url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !user.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !password.isEmpty
    }

    var body: some View {
        let hint = entry == nil ? "" : ui["musePasswordKeep"], busy = stage != .open
        SettingsPage(title: ui["museCredentialsStore"], look: .inset, back: leave) {
            VStack(spacing: 0) {
                line(ui["musePasswordURL"]) { SettingsInput(label: ui["musePasswordURL"], text: $url, hint: hint, look: .row, id: "password-url", focused: $focused, submit: submit) }
                line(ui["musePasswordUsername"]) { SettingsInput(label: ui["musePasswordUsername"], text: $user, hint: hint, look: .row, id: "password-username", focused: $focused, submit: submit) }
                line(ui["musePasswordLabel"]) {
                    SettingsInput(label: ui["musePasswordLabel"], text: $password, secret: !shown, hint: hint, look: .row, tail: 28, id: "password-password", focused: $focused, submit: submit)
                        .overlay(alignment: .trailing) {
                            Button { shown.toggle(); focused = "password-password" } label: { GlyphIcon("eye", size: 18).frame(width: 36, height: 36).contentShape(Rectangle()) }.buttonStyle(WorkspacePress())
                                .accessibilityLabel(ui[shown ? "musePasswordHide" : "musePasswordShow"]).accessibilityAddTraits(shown ? .isSelected : []).accessibilityIdentifier("workspace.password-show")
                        }
                }
            }
            .settingsDisabled(busy).padding(.top, 5).padding(.bottom, 6)
            .overlay(alignment: .top) { Theme.settingsCard.frame(height: 6).allowsHitTesting(false) }
            .background(Theme.settingsCard).clipShape(RoundedRectangle(cornerRadius: 16, style: .circular))
            .environment(\.settingsRuleColor, Color(light: 0xD5D5D5, dark: 0x4D4E50))
            if let problem {
                SettingsProblem(problem, id: "password-error").padding(.top, 16)
                if stage == .stale { Button(ui["musePasswordRefresh"], action: leave).buttonStyle(SettingsButtonStyle(small: true, height: 32)).padding(.top, 8).accessibilityIdentifier("workspace.password-refresh") }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui[stage == .sending ? "close" : "cancel"], action: leave).buttonStyle(SettingsButtonStyle(back: Theme.settingsCard, inset: 14)).accessibilityIdentifier("workspace.password-cancel")
                Button(ui[stage == .sending ? "musePasswordSaving" : entry == nil ? "add" : "save"], action: submit)
                    .buttonStyle(SettingsButtonStyle(kind: .primary, accent: desk.session.palette, inset: 14, pale: 0.5)).settingsDisabled(busy || !ready).accessibilityIdentifier("workspace.password-submit")
            }
            .padding(.top, 12).padding(.trailing, 1)
            if stage == .sending { SettingsFootnote(ui["musePasswordPending"], inset: 0, top: 13).accessibilityIdentifier("workspace.password-pending") }
            if let entry {
                SettingsFootnote(ui["musePasswordEditHint", ["site": entry.site]], inset: 0, top: 13).accessibilityIdentifier("workspace.password-edit-hint")
                footer
            }
        }
        .settingsFocus($focused, "password-url").onDisappear { (url, user, password) = ("", "", "") }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.password-form")
    }

    private func line(_ label: String, @ViewBuilder _ field: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: label).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
            field().frame(width: 256)
        }
        .padding(.leading, 18).padding(.trailing, 19).frame(height: 53).settingsLine()
    }

    private func submit() {
        guard stage == .open, ready else { return }
        guard desk.sealed else { problem = desk.unsealed; return }
        problem = nil
        Task {
            if let entry {
                stage = .asking
                guard await desk.stage.ask(ui["musePasswordReplaceTitle"], ui["musePasswordReplaceBody", ["site": entry.site]], confirm: ui["musePasswordReplace"], danger: true, id: "password-replace") else { stage = .open; return }
            }
            let given: Given = (entry?.id ?? id, entry?.revision ?? 0, ["url": url, "username": user, "password": password])
            password = ""
            stage = .sending
            do { ended(try await send(entry == nil ? "add" : "edit", given)) }
            catch {
                problem = SettingsFailure.plain(error, ui)
                let status = (error as? ComputerAPI.Failure)?.status
                stage = status == 409 || status == 404 ? .stale : .open
                if stage == .open { focused = "password-password" }
            }
        }
    }
}

// MARK: - Keys for services

private struct SettingsKeys: View {
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var keys: [Key]?
    @State private var tracked = false
    @State private var problem: (any Error)?
    @State private var attempt = 0

    nonisolated struct Key: Decodable, Identifiable {
        let key, name: String
        let fields: [String]
        let id: String?
        let revision: Int?
        var title: String { name.isEmpty ? key : name }
    }
    nonisolated struct List: Decodable { let secrets: [Key]; let requests: Bool? }

    private var pending: Bool { desk.session.settings.requests["secret"] != nil }

    var body: some View {
        SettingsPage(title: ui["musePasswordAdvanced"], back: leave) {
            if let problem { SettingsTrouble(error: problem, height: 32) { attempt += 1 } }
            else if let keys {
                SettingsFootnote(ui["secretsBody"], inset: 0, top: 0)
                if pending {
                    SettingsProblem(ui["secretUnknown"], id: "secret-recovery").padding(.top, 14)
                    Button(ui["musePasswordVerify"]) { write(nil, check: true) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).padding(.top, 8).accessibilityIdentifier("workspace.secret-verify")
                }
                SettingsGroup {
                    if keys.isEmpty { SettingsRow(title: ui["noSecrets"], muted: true).accessibilityIdentifier("workspace.secrets-empty") }
                    ForEach(keys, id: \.key) { key in
                        SettingsRow(title: key.title, detail: [key.key, key.fields.joined(separator: ", ")].joined(separator: " · ")) {
                            if !pending {
                                SettingsMore(name: key.title, id: "secret-menu.\(key.key)") {
                                    [.init(title: ui["edit"], id: "secret-edit", glyph: "pencil") { write(key) },
                                     .init(title: ui["delete"], id: "secret-delete", glyph: "trash", danger: true) { remove(key) }]
                                }
                            }
                        }
                    }
                }
                Button(ui["addSecret"]) { write(nil) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).settingsDisabled(pending).padding(.top, 14).padding(.leading, 20).accessibilityIdentifier("workspace.secret-add")
            }
        }
        .task(id: attempt) { await load() }
        .onChange(of: desk.heard("secrets")) { if desk.stage.layers.isEmpty { attempt += 1 } }
    }

    private func load() async {
        do {
            let list: List = try await desk.client.get("secrets")
            guard !Task.isCancelled else { return }
            (keys, tracked, problem) = (list.secrets, list.requests == true, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    private func write(_ key: Key?, check: Bool = false) {
        desk.stage.present(width: 420, closed: { attempt += 1 }) { close in SettingsKeyForm(key: key, checks: check, tracked: tracked, close: close) }
    }

    private func remove(_ key: Key) {
        Task {
            guard await desk.stage.ask(ui["deleteSecretTitle", ["name": key.title]], ui["deleteSecretBody"], confirm: ui["delete"], danger: true, id: "secret-delete-confirm") else { return }
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "secrets/\(key.key)") }; attempt += 1 }
            catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

private struct SettingsKeyForm: View {
    let key: SettingsKeys.Key?
    let checks: Bool
    let tracked: Bool
    let close: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var name = ""
    @State private var title = ""
    @State private var lines: [Line] = []
    @State private var busy = false
    /// A save was sent and its end isn't known: from here it is only read.
    @State private var unknown = false
    @State private var problem: String?
    @FocusState private var focused: String?

    private struct Line: Identifiable { let id = UUID(); var field = ""; var value = ""; var kept = false }
    nonisolated struct Proof: Decodable {
        struct Receipt: Decodable { let key, id, requestId, operation: String; let expectedId: String?; let expectedRevision, revision: Int }
        struct Current: Decodable { let key: String; let id: String?; let revision: Int }
        let outcome: String
        let receipt: Receipt?
        let secret: Current?
        let replayed, inputApplied: Bool?
    }
    private var intent: [String: String]? {
        get { desk.session.settings.requests["secret"] }
        nonmutating set { desk.session.settings.requests["secret"] = newValue }
    }

    var body: some View {
        SettingsDialog(title: ui[checks ? "secretCheckTitle" : key == nil ? "addSecret" : "editSecret"], message: ui[checks ? "secretUnknown" : key == nil ? "secretAddBody" : "secretEditBody"]) {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 12) {
                    labelled(ui["secretKey"]) {
                        SettingsInput(label: ui["secretKey"], text: $name, hint: key == nil && !checks ? "github-token" : "", id: "secret-key", focused: $focused, submit: send).disabled(key != nil || checks || unknown)
                    }
                    if !checks {
                        labelled(ui["displayName"]) { SettingsInput(label: ui["displayName"], text: $title, id: "secret-name", focused: $focused, submit: send) }
                        label(ui["fields"])
                        VStack(spacing: 8) { ForEach($lines, content: line) }
                        Button { lines.append(Line()) } label: { HStack(spacing: 6) { GlyphIcon("plus", size: 16); Text(ui["addField"]) } }
                            .buttonStyle(SettingsButtonStyle(kind: .ghost, small: true, height: 32)).accessibilityIdentifier("workspace.secret-add-field")
                    }
                }
                .settingsDisabled(busy || unknown)
                if checks || unknown { SettingsFootnote(ui["secretReadOnly"], inset: 0, top: 0).accessibilityIdentifier("workspace.secret-recovery-note") }
            }
            if let problem { Text(verbatim: problem).pageText(14, 19).foregroundStyle(Theme.settingsDanger).accessibilityIdentifier("workspace.dialog-error") }
            if busy { SettingsWorking() }
            SettingsDialogActions(cancel: { if !busy { close() } }, confirm: ui[checks || unknown ? "musePasswordVerify" : "save"], busy: busy, id: "secret-dialog", start: checks ? .confirm : nil, act: send)
        }
        .onAppear {
            name = checks ? intent?["key"] ?? "" : key?.key ?? ""
            title = key?.name ?? ""
            lines = (key?.fields ?? ["value"]).map { Line(field: $0, kept: key != nil) }
        }
        .settingsFocus($focused, checks ? nil : key == nil ? "secret-key" : "secret-name").onDisappear { lines = [] }
        .accessibilityIdentifier("workspace.secret-dialog")
    }

    private func label(_ text: String) -> some View { Text(verbatim: text).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary) }
    private func labelled(_ text: String, @ViewBuilder _ field: () -> some View) -> some View { VStack(alignment: .leading, spacing: 6) { label(text); field() } }

    private func line(_ line: Binding<Line>) -> some View {
        let id = line.wrappedValue.id
        return GeometryReader { room in
            let width = room.size.width - 52
            HStack(spacing: 8) {
                SettingsInput(label: ui["fieldName"], text: line.field, hint: ui["fieldName"], id: "secret-field-name.\(id)", focused: $focused, submit: send).frame(width: width / 2.4)
                SettingsInput(label: ui["fieldValue"], text: line.value, secret: true, hint: ui[line.wrappedValue.kept ? "valueUnchanged" : "fieldValue"], id: "secret-field-value.\(id)", focused: $focused, submit: send)
                    .frame(width: width * 1.4 / 2.4)
                Button { lines.removeAll { $0.id == id } } label: { GlyphIcon("close", size: 16).offset(y: -0.5).frame(width: 36, height: 36).contentShape(Rectangle()) }.buttonStyle(WorkspacePress())
                    .accessibilityLabel(ui["removeField"]).help(ui["removeField"]).accessibilityIdentifier("workspace.secret-remove-field.\(id)")
            }
        }
        .frame(height: 44)
    }

    private func send() {
        guard !busy else { return }
        let check = checks || unknown
        guard check || desk.sealed else { problem = desk.unsealed; return }
        let given = lines.map { ($0.field.trimmingCharacters(in: .whitespacesAndNewlines), $0.value) }
        for index in lines.indices { lines[index].value = "" }
        busy = true
        problem = nil
        Task {
            do {
                if check { try await verify() } else { try await save(Dictionary(given) { $1 }) }
                close()
            } catch {
                busy = false
                problem = SettingsFailure.plain(error, ui)
            }
        }
    }

    private func verify() async throws {
        guard let mine = intent, let request = mine["requestId"] else { return }
        let proof: Proof
        do { proof = try await desk.keep { try await desk.client.get("secrets/requests/\(request)") } }
        catch { throw SettingsForm.Refusal(ui["secretVerifyUnavailable"]) }
        if proof.outcome == "unconfirmed" { throw SettingsForm.Refusal(ui["secretUnconfirmed"]) }
        guard fits(proof, mine) else { throw SettingsForm.Refusal(ui["secretVerifyUnavailable"]) }
        intent = nil
        desk.stage.say(ui[proof.outcome == "committed" ? "saved" : proof.outcome == "deleted" ? "secretDeleted" : "secretSuperseded"])
    }

    private func save(_ values: [String: String]) async throws {
        let target = key?.key ?? name.trimmingCharacters(in: .whitespacesAndNewlines), request = UUID().uuidString.lowercased()
        var body: [String: SettingsPayload] = ["name": .text(title.trimmingCharacters(in: .whitespacesAndNewlines)), "fields": .texts(values)]
        if key == nil { body["key"] = .text(target) }
        let mine = ["key": target, "requestId": request, "operation": key == nil ? "add" : "edit", "expectedId": key?.id ?? "", "expectedRevision": String(key?.revision ?? 0)]
        if tracked {
            body["requestId"] = .text(request)
            body["expectedId"] = .optional(key?.id)
            body["expectedRevision"] = .number(key?.revision ?? 0)
            intent = mine
        }
        let method = key == nil ? "POST" : "PUT", path = key == nil ? "secrets" : "secrets/\(target)"
        guard tracked else {
            let _: WorkspaceClient.Anything = try await desk.keep { [body] in try await desk.client.change(method, path, .object(body)) }
            desk.stage.say(ui["saved"])
            return
        }
        do {
            let proof: Proof = try await desk.keep { [body] in try await desk.client.change(method, path, .object(body)) }
            guard proof.inputApplied == true, proof.replayed == false, proof.outcome == "committed", fits(proof, mine) else { throw SettingsForm.Refusal(ui["secretUnknown"]) }
        } catch {
            guard SettingsStoreRefusal.certain(error) else { unknown = true; throw SettingsForm.Refusal(ui["secretUnknown"]) }
            intent = nil
            throw error
        }
        intent = nil
        desk.stage.say(ui["saved"])
    }

    private func fits(_ proof: Proof, _ mine: [String: String]) -> Bool {
        guard let receipt = proof.receipt, receipt.requestId == mine["requestId"], receipt.key == mine["key"], receipt.operation == mine["operation"], receipt.expectedId ?? "" == mine["expectedId"],
              String(receipt.expectedRevision) == mine["expectedRevision"], WorkspaceClient.identifier(receipt.id), receipt.revision == receipt.expectedRevision + 1 else { return false }
        return switch proof.outcome {
        case "committed": proof.secret?.key == receipt.key && proof.secret?.id == receipt.id && proof.secret?.revision == receipt.revision
        case "deleted": proof.secret == nil
        case "superseded": proof.secret?.key == receipt.key
        default: false
        }
    }
}
