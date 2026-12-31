import SwiftUI

/// Decision 0313: Settings › Models: which model new chats use, what is connected, and every way to add a model (apps/linux/web/settings.ts, model-sign-in.ts).
struct SettingsModels: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.settingsWide) private var wide
    @Environment(\.colorScheme) private var scheme
    @Environment(\.workspaceStrings) private var ui
    @State private var served: Served?
    @State private var problem: (any Error)?
    @State private var here = false
    @State private var today: [String: Int] = [:]
    @State private var servers: [Server]?
    @State private var looks = 0
    @State private var attempt = 0
    /// The page the usage was opened from; nil while the models show.
    @State private var usage: String?
    @State private var asked: String?

    nonisolated struct Served: Decodable {
        struct Media: Decodable {
            struct Feature: Decodable { let id: String; let model: String?; let state: String }
            let reachable: Bool
            let capabilities: [Feature]
        }
        struct Machine: Decodable, Identifiable {
            struct Model: Decodable { let weights: String; let ids, added: [String]; let contextLength: Int? }
            let id, baseUrl: String
            let connectionId, name, error: String?
            let images, local: Bool
            let served: [Model]
            var key: String { connectionId ?? id }
        }
        let machines: [Machine]
        let media: Media
    }
    nonisolated struct Server: Decodable, Identifiable { let id, name, baseUrl: String; let models: [String]; let connected: Bool }

    private var client: WorkspaceClient { desk.client }

    var body: some View {
        Group {
            if let usage, let state = desk.state, state.modelUsage == true {
                SettingsUsage(state: state) { if usage == "general" { desk.go(.general) } else { self.usage = nil } }
            } else {
                SettingsPage(title: SettingsPlace.models.title(ui), back: wide && desk.state?.modelUsage == true ? nil : back) {
                    if let state = desk.state { content(state) }
                    else if let trouble = desk.trouble { SettingsTrouble(error: trouble) { await desk.load() } }
                }
            }
        }
        .onAppear { if usage == nil, let from = desk.take("usage") { usage = from }; asked = desk.take("connection") ?? desk.take("provider") }
        .task(id: attempt) { await read() }
        .task(id: looks) { await look() }
    }

    private func read() async {
        async let people: SettingsPeople? = try? client.get("devices")
        async let counted = tokensToday()
        do {
            let served: Served = try await client.get("settings/models")
            let known = await people, tokens = await counted
            guard !Task.isCancelled else { return }
            self.served = served
            here = known?.here?.kind == "local"
            today = tokens
            problem = nil
        } catch { if !Task.isCancelled { problem = error } }
    }

    private func tokensToday() async -> [String: Int] {
        guard desk.state?.modelUsage == true, let usage: SettingsUsage.Report = try? await client.get("settings/usage?period=today") else { return [:] }
        return Dictionary(usage.connections.map { ($0.id, $0.models.reduce(0) { $0 + $1.tokens }) }) { $1 }
    }

    private func look() async {
        nonisolated struct Found: Decodable { let servers: [Server] }
        servers = nil
        let found: Found? = try? await client.get("settings/local-servers")
        if !Task.isCancelled { servers = found?.servers ?? [] }
    }

    @ViewBuilder private func content(_ state: SettingsState) -> some View {
        let connected = state.providers.filter { !$0.custom && (state.modelConnections != true || $0.connectionId != nil) && ($0.account != nil || $0.keyHeld) }
        let machines = (served?.machines ?? []).filter { state.modelConnections != true || $0.connectionId != nil }
        let none = connected.isEmpty && machines.isEmpty
        if let problem { SettingsTrouble(error: problem) { attempt += 1 } } else { page(state, connected, machines, none: none) }
    }

    @ViewBuilder private func page(_ state: SettingsState, _ connected: [SettingsState.Provider], _ machines: [Served.Machine], none: Bool) -> some View {
        if served != nil, none { SettingsFootnote(ui["doorsStart"], inset: 0, top: 0).accessibilityIdentifier("workspace.doors-start") }
        defaults(state, top: served != nil && none ? 20 : 0)
        if served != nil {
            if none { if state.modelUsage == true { SettingsGroup { usageRow } } }
            else {
                SettingsGroup(title: ui["doorsConnected"]) {
                    ForEach(connected) { connection($0, state) }
                    ForEach(machines) { machine($0, state) }
                    if state.modelUsage == true { usageRow }
                }
            }
            Text(verbatim: ui["doorsAdd"]).pageText(17, 22, .semibold).padding(.top, 28).accessibilityAddTraits(.isHeader)
            doors(state)
            computer
            SettingsGroup(title: ui["localFeaturesShort"]) { features }
        }
        SettingsFootnote(ui["modelsScopeShort", ["host": state.host.id]], last: 16).accessibilityIdentifier("workspace.models-scope")
    }

    private var usageRow: some View { SettingsDrill(title: ui["usageTitle"], id: "usage-row", detail: ui["usageRowBody"]) { usage = "models" } }

    // MARK: The default model

    private func defaults(_ state: SettingsState, top: CGFloat) -> some View {
        let configured = state.providers.contains { state.offers($0) }, missing = state.modelConnections == true ? state.unavailableDefault : nil
        let detail = missing.map { "\(state.modelLabel($0, empty: "", ui)). \(ui["modelUnavailableBody"])" }
            ?? (state.modelConnections == true && state.defaultModel != nil ? state.modelLabel(state.defaultModel, empty: "", ui, connection: false) : ui["defaultModelBody"])
        return SettingsGroup(top: top) {
            SettingsRow(title: ui[state.modelConnections == true ? "modelDefaultForNew" : "defaultModel"], detail: detail) {
                if configured {
                    let used = state.provider(for: state.defaultModel)
                    Button { SettingsModelPicker.open(desk) { connect($0) } } label: {
                        HStack(spacing: 4) {
                            Text(verbatim: used.map { state.connectionName($0) } ?? state.modelLabel(state.defaultModel, empty: ui["modelChoose"], ui)).pageText(15, 20).lineLimit(1).truncationMode(.tail)
                            GlyphIcon("expand", size: 16)
                        }
                        .foregroundStyle(Theme.settingsNote).padding(.leading, 12).padding(.trailing, 8).frame(height: 34)
                        .background(Color(light: 0xC0C0C0, dark: 0xFFFFFF).opacity(scheme == .dark ? 0.247 : 1), in: Capsule(style: .circular)).contentShape(Capsule(style: .circular))
                    }
                    .buttonStyle(WorkspacePress()).frame(maxWidth: 280, alignment: .trailing).fixedSize(horizontal: true, vertical: false)
                    .accessibilityLabel(ui["model"]).accessibilityIdentifier("workspace.default-model")
                } else { Text(verbatim: ui["modelsNoneYet"]).pageText(13, 18).foregroundStyle(Theme.settingsNote) }
            }
            if state.has("deviceContinuity"), state.defaultModel != nil {
                SettingsRow(title: ui["deviceModelTitle"], detail: ui["deviceModelStatus", ["name": state.modelLabel(state.defaultModel, empty: ui["noModels"], ui), "host": state.host.id]])
            }
        }
    }

    // MARK: What is connected

    private func lines(_ provider: SettingsState.Provider, _ state: SettingsState, name: String) -> [SettingsLine] {
        let condition = provider.condition(name, ui), tokens = tokensText(provider.key)
        return [provider.label.map { .init($0, mono: true) }, .init([condition, tokens ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))].compactMap { $0 }
    }

    private func tokensText(_ key: String) -> String? {
        guard let count = today[key], count > 0 else { return nil }
        return ui["usageTodayShort", ["tokens": count.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(ui.formatLocale))]]
    }

    private func connection(_ provider: SettingsState.Provider, _ state: SettingsState) -> some View {
        let name = state.connectionName(provider, heading: true), rich = state.modelChoice == true && provider.adc == nil
        return SettingsEntry(name: name, strong: rich, tag: rich ? provider.plan.map(plan) : nil,
                             lines: rich ? lines(provider, state, name: name) : [.init(provider.adc.map { adc($0) } ?? (provider.account == nil ? ui["providerConfigured"] : ui[provider.account == "signInAgain" ? "doorSignInAgain" : "doorSignedIn"]))]) {
            HStack(spacing: 4) {
                if provider.account == "signInAgain" {
                    Button(ui["signIn"]) { signIn(provider) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.account-sign-in-\(provider.id)")
                }
                if provider.adc != nil, provider.adc?.project == nil {
                    Button(ui["adcConfigure"]) { configure(provider) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.provider-adc-configure")
                } else {
                    SettingsMore(name: state.connectionName(provider), id: "provider-menu-\(provider.key)") { menu(provider, state) }
                }
            }
        }
        .settingsReveal(asked == provider.key || asked == provider.id)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.provider-\(provider.id)")
    }

    private func plan(_ plan: String) -> String { plan == "Free" ? ui["planFree"] : plan == "Paid" ? ui["planPaid"] : plan }

    private func adc(_ cloud: SettingsState.Provider.Cloud) -> String {
        let state = switch cloud.credentialState {
        case "available": ui["adcAvailable"]
        case "missing": ui["adcMissing"]
        case "insecure": ui["adcInsecure"]
        case "invalid": ui["adcInvalid"]
        default: ui["adcUnavailable"]
        }
        return [state, cloud.project ?? "", cloud.location ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func menu(_ provider: SettingsState.Provider, _ state: SettingsState) -> [SettingsStage.Item] {
        var items: [SettingsStage.Item] = []
        let rename = provider.connectionId == nil ? nil : SettingsStage.Item(title: ui["rename"], id: "connection-rename", glyph: "pencil") { self.rename(provider, state) }
        if provider.adc != nil {
            return [rename, .init(title: ui["adcConfigure"], id: "provider-adc-edit", glyph: "pencil") { configure(provider) },
                    .init(title: ui["adcDisconnect"], id: "provider-adc-remove", glyph: "trash", danger: true) { disconnect(provider) }].compactMap { $0 }
        }
        if provider.account != nil {
            return [rename, provider.connectionId == nil ? nil : .init(title: ui["modelReconnect"], id: "connection-reconnect", glyph: "reload") { signIn(provider) },
                    .init(title: ui["doorSignOut"], id: "provider-sign-out", glyph: "trash", danger: true) { signOut(provider, state) }].compactMap { $0 }
        }
        if state.modelChoice == true, provider.checkable == true { items.append(.init(title: ui["checkNow"], id: "provider-check", glyph: "reload") { check(provider.key) }) }
        if let rename { items.append(rename) }
        if provider.connectionId != nil { items.append(.init(title: ui["modelReconnect"], id: "connection-reconnect", glyph: "key") { key(provider, "reconnect") }) }
        if provider.canAddKey == true { items.append(.init(title: ui["modelAddAnotherKey"], id: "provider-key-add", glyph: "plus") { key(provider, "add") }) }
        items.append(.init(title: ui["replaceKey"], id: "provider-key-replace", glyph: "key") { key(provider, provider.connectionId == nil ? nil : "replace") })
        if provider.connectionId != nil, provider.signIn == true, state.providers.filter({ $0.id == provider.id }).count == 1 {
            items.append(.init(title: ui["modelReplaceWithSignIn", ["name": provider.accountName]], id: "provider-replace-sign-in", glyph: "user") { signIn(provider) })
        }
        items.append(.init(title: ui["removeKey"], id: "provider-key-remove", glyph: "trash", danger: true) { removeKey(provider, state) })
        return items
    }

    @ViewBuilder private func machine(_ machine: Served.Machine, _ state: SettingsState) -> some View {
        let saved = state.machines.first { $0.id == machine.id && $0.connectionId == machine.connectionId }
        let provider = state.providers.first { $0.id == machine.id && $0.connectionId == machine.connectionId }
        let name = provider?.alias?.isEmpty == false ? state.connectionName(provider!, heading: true) : machine.name ?? URL(string: machine.baseUrl)?.authority ?? machine.baseUrl
        let condition = machine.error == nil ? ui["stateWorking", ["time": ui["justNow"]]] : ui["stateServerDown"]
        SettingsEntry(name: name, strong: true, tag: machine.local ? ui["thisMachine"] : nil,
                      lines: [.init(machine.baseUrl, mono: true), .init([condition, tokensText(machine.key) ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))]) {
            if let saved {
                SettingsMore(name: name, id: "machine-menu-\(machine.key)") {
                    [state.modelChoice == true ? .init(title: ui["checkNow"], id: "machine-check", glyph: "reload") { check(machine.key) } : nil,
                     provider?.connectionId == nil ? nil : .init(title: ui["rename"], id: "connection-rename", glyph: "pencil") { rename(provider!, state) },
                     .init(title: ui["edit"], id: "machine-edit", glyph: "pencil") { edit(saved) },
                     .init(title: ui["removeMachine"], id: "machine-remove", glyph: "trash", danger: true) { remove(machine, name: name, provider: provider) }].compactMap { $0 }
                }
            }
        }
        .help(machine.error.map { ui.host($0) } ?? "").settingsReveal(asked == machine.key)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.machine-\(machine.id)")
        ForEach(machine.served, id: \.weights) { model in
            let shown = model.added.first ?? model.ids.first ?? model.weights, others = model.ids.filter { $0 != shown }
            let chosen = state.defaultModel?.provider == machine.id && state.defaultModel?.connectionId == machine.connectionId && model.added.contains(state.defaultModel?.modelId ?? "")
            let able = [ui["capabilityChat"], machine.images ? ui["capabilityImages"] : "", machine.images && machine.local ? ui["capabilityVideo"] : "",
                        model.contextLength.map { ui["contextWindow", ["count": String(Int((Double($0) / 1024).rounded()))]] } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
            SettingsRow(title: model.weights, detail: "\(shown) · \(able)" + (others.isEmpty ? "" : " · " + ui["aliasesOf", ["names": ui.list(others)]]), nested: true) {
                if !model.added.isEmpty { SettingsTag(ui[chosen ? "defaultTag" : "addedTag"], strong: chosen) }
                else if let saved {
                    Button(ui["add"]) { change("PUT", "settings/machines/" + ComputerAPI.segment(machine.id), ["models": .list((saved.models + [shown]).map(SettingsPayload.text)), "connectionId": .optional(machine.connectionId)]) }
                        .buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.served-add")
                }
            }
        }
    }

    // MARK: Ways to add one

    @ViewBuilder private func doors(_ state: SettingsState) -> some View {
        let open = state.providers.filter { state.modelConnections != true || $0.connectionId == nil && !$0.configured && $0.account == nil }
        let accounts = open.filter { $0.signIn == true && $0.account == nil }.sorted { SettingsState.accountRank($0.id) < SettingsState.accountRank($1.id) }
        let keys = ["google", "openai", "anthropic"].compactMap { id in open.first { $0.id == id && !$0.keyHeld } }
        let others = open.filter { !$0.custom && $0.accountOnly != true && !["google", "openai", "anthropic"].contains($0.id) && !$0.keyHeld }
        if !accounts.isEmpty {
            SettingsGroup(title: ui["doorAccount"]) {
                ForEach(accounts) { provider in
                    let uses = ["openai": "doorChatGPTUses", "github-copilot": "doorCopilotUses", "openrouter": "doorOpenRouterUses"][provider.id]
                    SettingsRow(title: provider.accountName, detail: uses.map { door(uses: $0) }) {
                        Button(ui["signIn"]) { signIn(provider) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.door-sign-in-\(provider.id)")
                    }
                    .settingsReveal(asked == provider.id)
                }
            }
        }
        if !keys.isEmpty || !others.isEmpty {
            SettingsGroup(title: ui["doorKey"]) {
                ForEach(keys) { provider in
                    if provider.id == "google" {
                        SettingsRow(title: provider.name, detail: ui["doorGeminiUses"]) {
                            Button(ui["doorGetFreeKey"]) { gemini() }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.door-gemini")
                        }
                    } else {
                        SettingsRow(title: provider.name, detail: ui["doorKeyUses"]) {
                            Button(ui["addKey"]) { addKey(provider) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.provider-add-\(provider.id)")
                        }
                        .settingsReveal(asked == provider.id && accounts.allSatisfy { $0.id != provider.id })
                    }
                }
                if !others.isEmpty { SettingsDrill(title: ui["doorMore"], id: "door-more", detail: ui["doorMoreBody"]) { more(others) } }
            }
        }
    }

    private func door(uses: String) -> String {
        switch uses {
        case "doorChatGPTUses": ui["doorChatGPTUses"]
        case "doorCopilotUses": ui["doorCopilotUses"]
        default: ui["doorOpenRouterUses"]
        }
    }

    private var computer: some View {
        let open = (servers ?? []).filter { !$0.connected }
        return SettingsGroup(title: ui[here ? "doorComputer" : "doorComputerDevice"]) {
            if servers == nil { SettingsRow(title: ui["doorLooking"], muted: true).accessibilityIdentifier("workspace.local-looking") }
            ForEach(open) { server in
                SettingsRow(title: server.name, detail: "\(ui[here ? "doorFound" : "doorFoundDevice"]) · \(ui.list(Array(server.models.prefix(3))))\(server.models.count > 3 ? " +\(server.models.count - 3)" : "")") {
                    Button(ui["doorUse"]) { use(server) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.local-use")
                }
            }
            if servers?.isEmpty == true {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: ui["doorNoneTitle"]).pageText(14, 20)
                        Text(nowhere).pageText(12, 17).foregroundStyle(Theme.settingsNote).tint(Theme.settingsLink)
                    }
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    Button(ui["doorLookAgain"]) { looks += 1 }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.local-look-again")
                }
                .padding(.horizontal, 18).padding(.vertical, 16).settingsLine().accessibilityElement(children: .contain).accessibilityIdentifier("workspace.local-none")
            }
            SettingsRow(title: ui["doorAddress"], detail: ui["doorAddressBody"]) {
                Button(ui["add"]) { pair() }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.machine-pair")
            }
        }
    }

    /// The words that say what to install, with the two names as links.
    private var nowhere: AttributedString {
        var text = AttributedString(ui[here ? "doorNoneBody" : "doorNoneBodyDevice"])
        for (mark, name, address) in [("{ollama}", "Ollama", "https://ollama.com/download"), ("{lmstudio}", "LM Studio", "https://lmstudio.ai")] {
            guard let range = text.range(of: mark) else { continue }
            var link = AttributedString(name)
            link.link = URL(string: address)
            link.underlineStyle = .single
            text.replaceSubrange(range, with: link)
        }
        return text
    }

    @ViewBuilder private var features: some View {
        if served?.media.reachable == true {
            ForEach(["transcription", "speech", "image"], id: \.self) { id in
                let entry = served?.media.capabilities.first { $0.id == id }, state = entry?.state ?? "not_installed"
                SettingsRow(title: ui[id == "transcription" ? "featureTranscription" : id == "speech" ? "featureSpeech" : "featureImage"], detail: entry?.model) {
                    SettingsTag(ui[state == "ready" ? "stateReady" : state == "loads_on_use" ? "stateOnUse" : state == "loading" ? "stateLoading" : state == "insufficient_memory" ? "stateNoMemory" : "stateMissing"], strong: state == "ready")
                }
            }
        } else { SettingsRow(title: ui["mediaFeatures"], detail: ui["mediaNotRunning"]) }
    }

    // MARK: Changes

    private func changed() { attempt += 1 }

    private func change(_ method: String, _ path: String, _ body: SettingsPayload, said: String? = nil) {
        Task { if await desk.change(method, path, body) { changed(); if let said { desk.stage.say(said) } } }
    }

    /// Sends a form's change; a refusal belongs to the form.
    private func send(_ method: String, _ path: String, _ body: SettingsPayload) async throws {
        let next = try await desk.keep { try await client.changeSettings(method, path, body) }
        desk.apply(next)
        changed()
    }

    private func target(_ provider: SettingsState.Provider) -> [String: SettingsPayload] { provider.connectionId.map { ["connectionId": .text($0)] } ?? [:] }
    private func path(_ provider: SettingsState.Provider, _ what: String) -> String { "settings/providers/\(ComputerAPI.segment(provider.id))/\(what)" }

    private func connect(_ choice: WorkspaceClient.Model) {
        var body: [String: SettingsPayload] = ["provider": .text(choice.provider), "modelId": .text(choice.modelId), "thinkingLevel": .text(choice.thinkingLevel ?? "off")]
        if let id = choice.connectionId { body["connectionId"] = .text(id) }
        change("PUT", "settings/default-model", .object(body), said: ui["saved"])
    }

    /// What stops using a connection when it goes. Nil where that couldn't be read, which is said.
    private func impact(_ provider: SettingsState.Provider) async -> String? {
        nonisolated struct Chats: Decodable { nonisolated struct Chat: Decodable { let title: String; let model: WorkspaceClient.Model? }; let items: [Chat] }
        guard provider.connectionId != nil else { return "" }
        do {
            let list: Chats = try await client.get("conversations"), chats = list.items.filter { provider.matches($0.model) }
            let names = ui.list(chats.prefix(4).map { $0.title.isEmpty ? ui["untitled"] : $0.title })
            return [provider.matches(desk.state?.defaultModel) ? ui["modelAffectedDefault"] : "", names.isEmpty ? "" : ui["modelAffectedChats", ["names": names + (chats.count > 4 ? "…" : "")]],
                    ui["modelConnectionEffect"]].filter { !$0.isEmpty }.joined(separator: "\n")
        } catch { if desk.current { desk.stage.fail(error, ui) }; return nil }
    }

    private func replaceConfirmed(_ provider: SettingsState.Provider) async -> Bool {
        guard let effect = await impact(provider), !effect.isEmpty, let state = desk.state else { return false }
        return await desk.stage.ask(ui["modelReplaceConfirm", ["name": state.connectionName(provider)]], effect, confirm: ui["modelReplaceAction"], danger: true, id: "connection-replace-confirm")
    }

    private func rename(_ provider: SettingsState.Provider, _ state: SettingsState) {
        guard let id = provider.connectionId else { return }
        Task {
            _ = await desk.stage.form(ui["modelConnectionAlias"], message: state.connectionName(provider),
                fields: [.init(name: "alias", label: ui["modelConnectionAlias"], value: provider.alias ?? "", help: ui["modelConnectionAliasHelp"], limit: 60, id: "connection-alias")],
                confirm: { ui["save"] }, id: "connection-alias-dialog") { given in
                try await send("PATCH", "settings/connections/\(ComputerAPI.segment(id))", ["alias": .text((given["alias"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines))])
            }
        }
    }

    private func key(_ provider: SettingsState.Provider, _ action: String?) {
        Task {
            if action == "replace" { guard await replaceConfirmed(provider) else { return } }
            guard let state = desk.state else { return }
            let name = action != nil && action != "add" ? state.connectionName(provider) : provider.name
            let title = action == "add" ? ui["modelAddAnotherKey"] : action == "reconnect" ? ui["modelReconnect"] : provider.configured ? ui["replaceKey"] : ui["addKey"]
            let done = await desk.stage.form(title, message: action == "reconnect" ? ui["modelReconnectKey", ["name": name]] : name,
                fields: [.init(name: "key", label: ui["apiKey"], kind: .secret, id: "provider-key")], confirm: { ui["save"] }, id: "key-dialog") { given in
                let key = given["key"] ?? ""
                guard !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw SettingsForm.Refusal(ui["apiKeyRequired"]) }
                var body: [String: SettingsPayload] = ["key": .text(key)]
                if let action {
                    body["action"] = .text(action)
                    if action != "add" { body["connectionId"] = .optional(provider.connectionId) }
                    if action == "replace" { body["confirm"] = true }
                }
                do { try await send("PUT", path(provider, "key"), .object(body)) } catch let failure as ComputerAPI.Failure {
                    if failure.message == "Enter the provider's API key" { throw SettingsForm.Refusal(ui["providerKeyInvalid"]) }
                    if failure.code == "model_connection_required" { throw SettingsForm.Refusal(action == "reconnect" ? ui["modelReconnectKey", ["name": name]] : ui["modelChoiceChanged"]) }
                    throw failure
                }
            }
            if done { desk.stage.say(ui["keySaved"]) }
        }
    }

    /// A key takes the place of an account's sign-in on the same provider, so that is said first.
    private func addKey(_ provider: SettingsState.Provider) {
        Task {
            if provider.account != nil {
                guard await desk.stage.ask(ui["doorKeyReplacesTitle"], ui["doorKeyReplacesBody", ["name": provider.accountName]], confirm: ui["addKey"], id: "key-replaces-confirm") else { return }
            }
            key(provider, nil)
        }
    }

    private func removeKey(_ provider: SettingsState.Provider, _ state: SettingsState) {
        Task {
            guard let effect = await impact(provider),
                  await desk.stage.ask(ui["removeKeyTitle", ["name": state.connectionName(provider)]], effect.isEmpty ? ui["removeKeyBody"] : effect, confirm: ui["removeKey"], danger: true, id: "connection-remove-confirm")
            else { return }
            change("DELETE", path(provider, "key"), .object(target(provider)))
        }
    }

    private func check(_ key: String) {
        Task {
            do {
                let _: WorkspaceClient.Anything = try await desk.keep { try await client.change("POST", "settings/connections/\(ComputerAPI.segment(key))/check") }
                await desk.load()
                changed()
                if desk.current { desk.stage.say(ui["checkedNow"]) }
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func configure(_ provider: SettingsState.Provider) {
        Task {
            if provider.connectionId != nil { guard await replaceConfirmed(provider) else { return } }
            let done = await desk.stage.form(ui["adcConfigure"], message: ui["adcBody"], fields: [
                .init(name: "project", label: ui["adcProject"], value: provider.adc?.project ?? "", id: "adc-project"),
                .init(name: "location", label: ui["adcLocation"], value: provider.adc?.location ?? "", help: ui["adcLocationHelp"], id: "adc-location"),
            ], confirm: { ui["save"] }, id: "adc-dialog") { given in
                var body: [String: SettingsPayload] = ["project": .text((given["project"] ?? "").trimmingCharacters(in: .whitespaces)), "location": .text((given["location"] ?? "").trimmingCharacters(in: .whitespaces))]
                if let id = provider.connectionId { body["connectionId"] = .text(id); body["action"] = "replace"; body["confirm"] = true }
                try await send("PUT", path(provider, "adc"), .object(body))
            }
            if done { desk.stage.say(ui["adcSaved"]) }
        }
    }

    private func disconnect(_ provider: SettingsState.Provider) {
        Task {
            guard let effect = await impact(provider),
                  await desk.stage.ask(ui["adcDisconnect"], effect.isEmpty ? ui["adcDisconnectBody"] : effect, confirm: ui["adcDisconnect"], danger: true) else { return }
            change("DELETE", path(provider, "adc"), .object(target(provider)))
        }
    }

    private func signIn(_ provider: SettingsState.Provider) {
        Task {
            guard let state = desk.state else { return }
            let replacing = provider.connectionId != nil && provider.account == nil
            if replacing { guard await replaceConfirmed(provider) else { return } }
            let uses = provider.id == "openai" ? ui["acctUsesChatGPT"] : provider.id == "github-copilot" ? ui["acctUsesCopilot"] : provider.id == "openrouter" ? ui["acctUsesOpenRouter"] : ""
            var change: [String: SettingsPayload] = [:]
            if let id = provider.connectionId {
                change = ["action": .text(replacing ? "replace" : "reconnect"), "connectionId": .text(id)]
                if replacing { change["confirm"] = true }
            }
            SettingsSignIn.open(desk, .init(provider: provider.id, name: provider.account == nil ? provider.accountName : state.connectionName(provider),
                uses: [uses, provider.account != nil && provider.connectionId != nil ? ui["modelReconnectAccount"] : ""].filter { !$0.isEmpty }.joined(separator: " "),
                replaces: provider.configured && provider.account == nil ? state.connectionName(provider) : nil, here: here, change: .object(change))) { await desk.load(); changed() }
        }
    }

    private func signOut(_ provider: SettingsState.Provider, _ state: SettingsState) {
        let name = state.connectionName(provider)
        let note = provider.id == "openrouter" ? ui["doorSignOutOpenRouter"] : provider.id == "github-copilot" ? ui["doorSignOutCopilot"] : ui["doorSignOutChatGPT"]
        let link: (title: String, address: URL, id: String)? = provider.id == "openrouter" ? (ui["doorOpenKeys"], URL(string: "https://openrouter.ai/settings/keys")!, "signout-keys-link")
            : provider.id == "github-copilot" ? (ui["doorOpenGitHubApps"], URL(string: "https://github.com/settings/applications")!, "signout-apps-link") : nil
        Task {
            guard let effect = await impact(provider),
                  await desk.stage.ask(ui["doorSignOutTitle", ["name": name]], [note, effect].filter { !$0.isEmpty }.joined(separator: "\n"), confirm: ui["doorSignOut"], danger: true, id: "signout-confirm", link: link)
            else { return }
            do {
                let next = try await desk.keep { try await client.changeSettings("DELETE", path(provider, "account"), .object(target(provider))) }
                desk.apply(next)
                changed()
                desk.stage.say(ui[next.revocation == "pending" ? "doorSignedOutPending" : "doorSignedOut", ["name": name]])
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func use(_ server: Server) {
        Task {
            do {
                let next = try await desk.keep { try await client.changeSettings("POST", "settings/machines", ["address": .text(server.baseUrl), "name": .text(server.name)]) }
                added(next)
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func added(_ next: SettingsState) {
        desk.apply(next)
        changed()
        looks += 1
        if let paired = next.paired { desk.stage.say(ui["machinePaired", ["name": paired.name, "count": String(paired.models.count)]]) }
    }

    private func fields(_ machine: SettingsState.Machine?) -> [SettingsForm.Field] {
        [.init(name: "address", label: ui["machineAddress"], value: machine?.baseUrl ?? "", hint: "spark-2:8000", id: "machine-address"),
         .init(name: "name", label: ui["machineName"], value: machine?.name ?? "", hint: ui["machineNamePlaceholder"], id: "machine-name"),
         .init(name: "key", label: ui["optionalKey"], kind: .secret, hint: machine?.hasKey == true ? "••••••••" : "", id: "machine-key"),
         .init(name: "images", label: ui["acceptsImages"], kind: .toggle, value: machine?.images == true ? "1" : "", help: ui["acceptsImagesBody"], id: "machine-images")]
    }

    private func pair() {
        Task {
            var next: SettingsState?
            let done = await desk.stage.form(ui["pairMachine"], message: ui["pairMachineBody"], fields: fields(nil), confirm: { ui["pairConfirm"] }, id: "pair-machine-dialog") { given in
                next = try await desk.keep {
                    try await client.changeSettings("POST", "settings/machines", ["address": .text(given["address"] ?? ""), "name": .text(given["name"] ?? ""),
                                                                                  "key": .text(given["key"] ?? ""), "images": .flag(given["images"] == "1")])
                }
            }
            if done, let next { added(next) }
        }
    }

    private func edit(_ machine: SettingsState.Machine) {
        let held = machine.connectionId != nil
        Task {
            _ = await desk.stage.form(ui["editMachine"], message: held ? ui["modelServerEdit"] : "", fields: fields(machine).filter { !held || !["address", "key"].contains($0.name) },
                                      confirm: { ui["save"] }, id: "machine-dialog") { given in
                var body: [String: SettingsPayload] = ["name": .text(given["name"] ?? ""), "images": .flag(given["images"] == "1")]
                if held { body["connectionId"] = .optional(machine.connectionId) } else { body["address"] = .text(given["address"] ?? ""); body["key"] = .text(given["key"] ?? "") }
                try await send("PUT", "settings/machines/\(ComputerAPI.segment(machine.id))", .object(body))
            }
        }
    }

    private func remove(_ machine: Served.Machine, name: String, provider: SettingsState.Provider?) {
        Task {
            var effect = ""
            if let provider { guard let found = await impact(provider) else { return }; effect = found }
            guard await desk.stage.ask(ui["removeMachineTitle", ["name": name]], effect.isEmpty ? ui["removeMachineBody"] : effect, confirm: ui["remove"], danger: true) else { return }
            change("DELETE", "settings/machines/\(ComputerAPI.segment(machine.id))", .object(machine.connectionId.map { ["connectionId": .text($0)] } ?? [:]))
            looks += 1
        }
    }

    private func more(_ providers: [SettingsState.Provider]) {
        desk.stage.present(width: 520) { close in
            SettingsSheet(title: ui["doorMore"], id: "more-services", close: close) {
                SettingsCard {
                    ForEach(providers) { provider in
                        SettingsRow(title: provider.name, detail: provider.adc.map { adc($0) } ?? (provider.account.map { ui[$0 == "signInAgain" ? "doorSignInAgain" : "doorSignedIn"] } ?? ui["keyNotSet"])) {
                            Button(ui[provider.adc == nil ? "addKey" : "adcConfigure"]) { close(); if provider.adc == nil { addKey(provider) } else { configure(provider) } }
                                .buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.provider-add-\(provider.id)")
                        }
                    }
                }
            }
        }
    }

    private func gemini() { SettingsGemini.open(desk) { await desk.load(); changed() } }
}

nonisolated struct SettingsPeople: Decodable, Sendable {
    struct Device: Decodable, Identifiable, Sendable { let id, name, kind: String; let createdAt: String; let lastSeenAt: String? }
    let devices: [Device]
    let current: String
    var here: Device? { devices.first { $0.id == current } }
}

extension SettingsState {
    static func accountRank(_ id: String) -> Int { ["openai", "github-copilot", "openrouter"].firstIndex(of: id) ?? 3 }
    func offers(_ provider: Provider) -> Bool { provider.configured && !provider.models.isEmpty && (modelConnections != true || provider.connectionId != nil) }
}

extension SettingsState.Provider {
    /// The one state, from the last evidence; words, never a colour alone.
    func condition(_ name: String, _ ui: WorkspaceStrings) -> String {
        if account == "signInAgain" { return ui["doorSignInAgain"] }
        if status?.state == "limit" { return ui["stateLimit"] }
        if account != nil { return ui["doorSignedIn"] }
        guard let status else { return ui["stateNotChecked"] }
        return switch status.state {
        case "working": ui["stateWorking", ["time": ui.ago(status.at)]]
        case "keyRefused": ui["stateKeyRefused"]
        case "serverDown": ui["stateServerDown"]
        default: ui["stateUnreachable", ["name": name]]
        }
    }
}

// MARK: - Signing in to an account

private struct SettingsSignIn: View {
    struct Options { let provider, name, uses: String; let replaces: String?; let here: Bool; let change: SettingsPayload }
    nonisolated struct Seen: Decodable {
        struct Device: Decodable { let code, uri: String; let expiresIn: Double }
        let session, provider, state: String
        let authUrl, code, reason: String?
        let opened, needsCode: Bool
        let device: Device?
    }
    private enum Stage { case before, starting, waiting, failed(String) }
    let options: Options
    let close: () -> Void
    let leave: SettingsForm.Leave
    let done: () async -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    @State private var stage = Stage.before
    @State private var seen: Seen?
    @State private var minutes = 15
    @State private var landed = ""
    @State private var landing = false
    @State private var problem: String?
    @State private var trouble = false
    @State private var watch: Task<Void, Never>?
    @FocusState private var focused: String?

    static func open(_ desk: SettingsDesk, _ options: Options, done: @escaping () async -> Void) {
        let leave = SettingsForm.Leave()
        desk.stage.present(width: 520, leave: { leave.ask() }) { close in SettingsSignIn(options: options, close: close, leave: leave, done: done) }
    }

    private let base = "settings/providers"
    /// GitHub's sign-in is a code typed there, so no page opens on the computer.
    private var typed: Bool { options.provider == "github-copilot" }

    var body: some View {
        SettingsSheet(title: ui["acctTitle", ["name": options.name]], id: "signin", top: 4, close: cancel) {
            VStack(alignment: .leading, spacing: 16) {
                switch stage {
                case .before, .starting:
                    if !options.uses.isEmpty { words(options.uses) }
                    if let replaces = options.replaces { words(ui["acctReplaces", ["name": replaces]]) }
                    actions(ui["cancel"], ui[options.here || typed ? "acctContinue" : "acctContinueOnComputer"], id: "signin-continue", off: starting) { start() }
                case .waiting:
                    if let device = seen?.device { code(device) } else if let seen {
                        words(ui[options.here ? "acctWaitingHere" : "acctWaitingDevice"]).accessibilityIdentifier("workspace.signin-waiting")
                        help(seen)
                    }
                    HStack { Spacer(minLength: 0); Button(ui["cancel"], action: cancel).buttonStyle(SettingsButtonStyle()).settingsShortcut(.cancelAction).accessibilityIdentifier("workspace.signin-cancel") }
                case .failed(let why):
                    SettingsProblem(why, id: "signin-error")
                    actions(ui["close"], ui["acctTryAgain"], id: "signin-retry") { seen = nil; start() }
                }
            }
        }
        .accessibilityIdentifier("workspace.signin-sheet")
        .onAppear { leave.ask = cancel }.onDisappear { watch?.cancel(); leave.ask = {}; landed = "" }
    }

    private var starting: Bool { if case .starting = stage { true } else { false } }
    private func words(_ text: String) -> some View { Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) }
    private func note(_ text: String) -> some View { Text(verbatim: text).pageText(13, 18).foregroundStyle(Theme.settingsFaint) }

    private func actions(_ cancelTitle: String, _ title: String, id: String, off: Bool = false, _ act: @escaping () -> Void) -> some View {
        SettingsDialogActions(cancel: cancel, cancelTitle: cancelTitle, confirm: title, enabled: !off, id: id, start: .confirm, act: act)
    }

    @ViewBuilder private func code(_ device: Seen.Device) -> some View {
        words(ui["acctCodeTitle"]).accessibilityIdentifier("workspace.signin-waiting")
        Text(verbatim: device.code).font(.system(size: 30, weight: .semibold, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, minHeight: 38)
            .padding(.vertical, 16).padding(.horizontal, 12).background(Theme.settingsDialog, in: RoundedRectangle(cornerRadius: 16, style: .circular)).accessibilityIdentifier("workspace.signin-code")
        HStack(spacing: 8) {
            Button(ui["acctOpenGitHub"]) { if let url = URL(string: device.uri), url.scheme == "https" { openURL(url) } }.buttonStyle(SettingsButtonStyle(kind: .primary, accent: desk.session.palette))
                .accessibilityIdentifier("workspace.signin-open-github")
            Button(ui["acctCopyCode"]) { SettingsClipboard.copy(device.code); desk.stage.say(ui["acctCodeCopied"]) }.buttonStyle(SettingsButtonStyle()).accessibilityIdentifier("workspace.signin-copy-code")
        }
        note(ui["acctCodeSteps"])
        note(ui["acctCodeLasts", ["minutes": String(minutes)]])
    }

    private func help(_ seen: Seen) -> some View {
        SettingsFold(title: ui["acctTrouble"], open: $trouble) {
            VStack(alignment: .leading, spacing: 12) {
                Text(verbatim: ui["acctTroubleBody"]).pageText(14, 20)
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: ui["acctLink"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                    Text(verbatim: seen.authUrl ?? "").pageText(14, 20).lineLimit(1).truncationMode(.middle).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 14).frame(height: 44).background(Theme.settingsField, in: RoundedRectangle(cornerRadius: 12, style: .circular)).accessibilityIdentifier("workspace.signin-link")
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        Button(ui["acctCopyLink"]) { SettingsClipboard.copy(seen.authUrl ?? ""); desk.stage.say(ui["acctLinkCopied"]) }.buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.signin-copy")
                        if options.here {
                            Button(ui["acctOpenAgain"]) { if let text = seen.authUrl, let url = URL(string: text), url.scheme == "https" { openURL(url) } }.buttonStyle(SettingsButtonStyle(small: true, height: 32))
                                .accessibilityIdentifier("workspace.signin-open-again")
                        }
                    }
                }
                if seen.needsCode {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: ui["acctAddress"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                        SettingsInput(label: ui["acctAddress"], text: $landed, hint: "http://127.0.0.1:…", id: "signin-address", focused: $focused, submit: finish)
                        if let problem { SettingsProblem(problem, id: "signin-address-error") }
                        HStack { Spacer(minLength: 0); Button(ui["acctFinish"], action: finish).buttonStyle(SettingsButtonStyle(kind: .primary, small: true, height: 32, accent: desk.session.palette)).settingsDisabled(landing).accessibilityIdentifier("workspace.signin-finish") }
                    }
                }
            }
        }
        .accessibilityIdentifier("workspace.signin-trouble")
    }

    private func cancel() {
        watch?.cancel()
        let client = desk.client, session = seen?.state == "waiting" ? seen?.session : nil, base = base
        seen = nil
        if let session { Task { let _: WorkspaceClient.Anything? = try? await client.change("DELETE", "\(base)/sign-in/\(session)") } }
        close()
    }

    private func start() {
        stage = .starting
        watch?.cancel()
        watch = Task {
            do {
                let started: Seen = try await desk.client.change("POST", "\(base)/\(ComputerAPI.segment(options.provider))/sign-in", options.change)
                guard !Task.isCancelled else { let _: WorkspaceClient.Anything? = try? await desk.client.change("DELETE", "\(base)/sign-in/\(started.session)"); return }
                if let device = started.device { minutes = max(1, Int((device.expiresIn / 60).rounded())) }
                trouble = !started.opened
                await receive(started)
                if case .waiting = stage { await follow() }
            } catch { if !Task.isCancelled { stage = .failed(ui["acctFailed", ["reason": SettingsFailure.plain(error, ui)]]) } }
        }
    }

    private func receive(_ next: Seen) async {
        seen = next
        switch next.state {
        case "waiting": stage = .waiting
        case "signedIn":
            seen = nil
            close()
            desk.stage.say(ui["acctDone", ["name": options.name]])
            await done()
        default: stage = .failed(reason(next))
        }
    }

    private func follow() async {
        var lost = 0
        while !Task.isCancelled, let session = seen?.session {
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            do {
                let next: Seen = try await desk.client.get("\(base)/sign-in/\(session)")
                guard !Task.isCancelled else { return }
                lost = 0
                await receive(next)
                if next.state != "waiting" { return }
            } catch {
                if Task.isCancelled { return }
                if (error as? ComputerAPI.Failure)?.status == 404 { stage = .failed(SettingsFailure.plain(error, ui)); return }
                lost += 1
                if lost >= 30 { stage = .failed(ui["acctLost"]); return }
            }
        }
    }

    private func finish() {
        guard !landing, let session = seen?.session else { return }
        landing = true
        problem = nil
        Task {
            do { let next: Seen = try await desk.client.change("POST", "\(base)/sign-in/\(session)/code", ["value": .text(landed)]); landed = ""; seen = next }
            catch { problem = SettingsFailure.plain(error, ui) }
            landing = false
        }
    }

    private func reason(_ seen: Seen) -> String {
        switch seen.code {
        case "noPlanUsage": ui["acctNoPlan"]
        case "declined": ui["acctDeclined"]
        case "portInUse": ui["acctPortInUse"]
        case "timeout": ui[seen.provider == "github-copilot" ? "acctCodeExpired" : "acctTimeout"]
        case "noCopilot": ui["acctNoCopilot"]
        case "noModels": ui["acctNoModels"]
        case "unreachable": ui["acctUnreachable"]
        default: ui["acctFailed", ["reason": ui.host(seen.reason ?? "")]]
        }
    }
}

/// A free Gemini key, step by step; the Host checks it with Google before it is saved.
private struct SettingsGemini: View {
    let close: () -> Void
    let done: () async -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    @State private var key = ""
    @State private var problem: String?
    @State private var busy = false
    @FocusState private var focused: String?

    static func open(_ desk: SettingsDesk, done: @escaping () async -> Void) { desk.stage.present(width: 520) { close in SettingsGemini(close: close, done: done) } }

    var body: some View {
        SettingsSheet(title: ui["geminiTitle"], id: "gemini", top: 4, close: close) {
            VStack(alignment: .leading, spacing: 16) {
                step(ui["geminiStep1"])
                Button(ui["geminiOpen"]) { openURL(URL(string: "https://aistudio.google.com/apikey")!) }.buttonStyle(SettingsButtonStyle()).accessibilityIdentifier("workspace.gemini-open")
                step(ui["geminiStep2"])
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: ui["geminiKeyLabel"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                    SettingsInput(label: ui["geminiKeyLabel"], text: $key, secret: true, hint: "AIza…", id: "gemini-key", focused: $focused, submit: save)
                    Button(ui["geminiPaste"]) { if let text = SettingsClipboard.text { key = text }; focused = "gemini-key" }.buttonStyle(SettingsButtonStyle(small: true)).accessibilityIdentifier("workspace.gemini-paste")
                }
                if let problem { SettingsProblem(problem, id: "gemini-error") }
                Text(verbatim: ui["geminiNote"]).pageText(13, 18).foregroundStyle(Theme.settingsFaint)
                SettingsDialogActions(cancel: close, confirm: ui["save"], enabled: !busy, id: "gemini-save", act: save)
            }
        }
        .accessibilityIdentifier("workspace.gemini-sheet")
        .settingsFocus($focused, "gemini-key").onDisappear { key = "" }
    }

    private func step(_ text: String) -> some View { Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) }

    private func save() {
        guard !busy else { return }
        let value = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { problem = ui["apiKeyRequired"]; focused = "gemini-key"; return }
        problem = nil
        busy = true
        Task {
            do {
                let next = try await desk.keep { try await desk.client.changeSettings("PUT", "settings/providers/google/key", ["key": .text(value)]) }
                key = ""
                desk.apply(next)
                close()
                desk.stage.say(ui["keySaved"])
                await done()
            } catch {
                let code = (error as? ComputerAPI.Failure)?.code
                problem = code == "key_rejected" ? ui["geminiRejected"] : code == "key_unverified" ? ui["geminiUnverified"] : SettingsFailure.plain(error, ui)
                busy = false
            }
        }
    }
}

enum SettingsClipboard {
    static func copy(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        #endif
    }
    static var text: String? {
        #if os(macOS)
        let found = NSPasteboard.general.string(forType: .string)
        #else
        let found = UIPasteboard.general.string
        #endif
        return found.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
    }
}
