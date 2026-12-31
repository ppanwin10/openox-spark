import SwiftUI

/// Decision 0313: Settings › Browser, with how the agent searches and which stores it looks in (apps/linux/web/settings.ts, web-search.ts, shopping.ts).
/// Keys go straight to the Host, are never shown again and don't outlive the form they were written in.
struct SettingsBrowser: View {
    let index: WorkspaceClient.Index
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var rules: SettingsRules?
    @State private var engine: String?
    @State private var clearing = false

    var body: some View {
        SettingsPage(title: SettingsPlace.browser.title(ui), back: back, last: 24) {
            SettingsRuleCard(title: ui["browserWeb"], top: 0) {
                SettingsRuleDrill(title: ui["webSearch"], id: "browser-search", glyph: "search", detail: ui["browserSearchBody"], count: engine ?? ui["previewLoading"], chevron: 14) { desk.go(.websearch) }
                if index.shoppingSettings { SettingsRuleDrill(title: ui["shopStores"], id: "browser-shopping", glyph: "dollar", detail: ui["browserShoppingBody"], chevron: 14) { desk.go(.shopping) } }
            }
            if let rules {
                SettingsRulesFrame(rules: rules, advanced: { desk.go(.permissions, asked: ["review": "advanced"]) }) { book in
                    if let browser = book.things(.connectors)?.first(where: { $0.id == "@browser" }) { SettingsRuleThing(rules: rules, thing: browser, group: .connectors, top: 24) }
                }
                .padding(.top, rules.ready ? 0 : 24)
            }
            SettingsRuleCard(title: ui["browserCookies"], top: rules?.ready == true ? 16 : 8) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: ui["browserClearCookies"]).pageText(14, 20)
                        Text(verbatim: ui["browserClearHint"]).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                    }
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    Button(ui["browserClear"]) { clear() }.buttonStyle(SettingsButtonStyle()).settingsDisabled(clearing).accessibilityIdentifier("workspace.browser-clear-cookies")
                }
                .padding(.horizontal, 18).padding(.vertical, 14)
            }
        }
        .onAppear { if rules == nil { rules = SettingsRules(desk) } }
        .task { await rules?.load() }
        .task {
            do {
                let search = try await desk.client.webSearch()
                engine = search.engine == .auto ? ui["searchAuto"] : search.engine == .browser ? ui["searchBrowser"] : search.engine.name(ui)
            } catch { if !Task.isCancelled { engine = ui["browserChoiceUnavailable"] } }
        }
    }

    private func clear() {
        Task {
            guard await desk.stage.ask(ui["browserClearTitle"], ui["browserClearBody"], confirm: ui["browserClear"], danger: true) else { return }
            clearing = true
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "browser-data/cookies") }; desk.stage.say(ui["browserCleared"]) }
            catch { if desk.current { desk.stage.fail(error, ui) } }
            clearing = false
        }
    }
}

private extension WorkspaceClient.WebSearch.Engine {
    func name(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .auto: ui["searchAuto"]
        case .gemini: ui["searchEngineGemini"]
        case .openai: ui["searchEngineOpenAI"]
        case .anthropic: ui["searchEngineClaude"]
        case .brave: "Brave Search"
        case .tavily: "Tavily"
        case .searxng: "SearXNG"
        case .browser: ui["searchBrowser"]
        }
    }
}

/// A choice on its way, or one whose end isn't known: the words and the way to look.
private struct SettingsChoiceStatus: View {
    let unknown: Bool
    let check: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.settingsAccent) private var accent
    var body: some View {
        HStack(spacing: 8) {
            if !unknown { OxLoader(size: 16).foregroundStyle(accent.fill) }
            Text(verbatim: ui[unknown ? "pfDefaultSaveUnknown" : "dialogSubmitting"]).pageText(14, 20).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if unknown { Button(ui["feedCheckRun"], action: check).buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.browser-setting-check") }
        }
        .padding(.bottom, 16).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.browser-choice-status")
    }
}

// MARK: - Web search

struct SettingsWebSearch: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var search: WorkspaceClient.WebSearch?
    @State private var problem: (any Error)?
    @State private var saving = false
    @State private var unknown = false
    private typealias Engine = WorkspaceClient.WebSearch.Engine

    var body: some View {
        SettingsPage(title: SettingsPlace.websearch.title(ui), look: search == nil ? .plain : .round, back: back, last: 38) {
            if let problem, search == nil { SettingsTrouble(error: problem, height: 32) { await load() } }
            else if let search { content(search) }
        }
        .task { await load() }
    }

    private func load() async {
        do { search = try await desk.client.webSearch(); (problem, unknown) = (nil, false) }
        catch { if !Task.isCancelled { problem = error } }
    }

    @ViewBuilder private func content(_ search: WorkspaceClient.WebSearch) -> some View {
        if saving || unknown { SettingsChoiceStatus(unknown: unknown) { Task { await load() } } }
        VStack(alignment: .leading, spacing: 0) {
            SettingsFootnote(ui["searchBody"], inset: 0, top: 0)
            SettingsRuleCard(title: ui["searchWith"], gap: 8, top: 8) {
                choice(.auto, ui["searchAutoBody"], search)
                ForEach(search.engines, id: \.id) { option in choice(option.id, hint(option), search, ready: option.ready) }
                choice(.browser, ui["searchBrowserBody"], search)
            }
            SettingsRuleCard(title: ui["searchKeys"], gap: 8) { ForEach([Engine.brave, .tavily, .searxng], id: \.self) { key($0, saved: search.engines.contains { [id = $0] in $0.id == id && $0.ready }) } }
            Text(verbatim: ui["searchCostNote"]).pageText(14, 21).fixedSize(horizontal: false, vertical: true).padding(.top, 14)
        }
        .settingsDisabled(saving || unknown)
    }

    private func hint(_ option: WorkspaceClient.WebSearch.Option) -> String {
        if option.problem, option.ready { return ui["browserSourceFailed"] }
        switch option.id {
        case .gemini, .openai, .anthropic: return ui[option.ready ? "searchProviderReady" : "searchProviderMissing", ["name": option.id == .gemini ? "Gemini" : option.id == .openai ? "OpenAI" : "Anthropic"]]
        case .searxng: return ui[option.ready ? "searchServerReady" : "searchKeyMissing"]
        default: return ui[option.ready ? "searchKeyReady" : "searchKeyMissing"]
        }
    }

    private func choice(_ engine: Engine, _ detail: String, _ search: WorkspaceClient.WebSearch, ready: Bool = true) -> some View {
        let chosen = search.engine == engine
        return Button { choose(engine, search) } label: {
            HStack(spacing: 12) {
                SettingsRadio(on: chosen, off: !ready, accent: desk.session.palette)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: engine.name(ui)).pageText(14, 20).foregroundStyle(ready ? Theme.settingsText : Theme.settingsNote)
                    Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).disabled(!ready).settingsLine().accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("workspace.search-engine-\(engine.rawValue)")
    }

    private func choose(_ engine: Engine, _ original: WorkspaceClient.WebSearch) {
        guard !saving, engine != original.engine else { return }
        saving = true
        Task {
            do { search = try await desk.keep { try await desk.client.chooseSearch(engine, in: original) }; desk.stage.say(ui["saved"]) }
            catch { unknown = true }
            saving = false
        }
    }

    private func key(_ engine: Engine, saved: Bool) -> some View {
        let address = engine == .searxng, name = engine.name(ui)
        let link = URL(string: engine == .brave ? "https://brave.com/search/api/" : engine == .tavily ? "https://tavily.com/" : "https://docs.searxng.org/")!
        let detail = address ? ui[saved ? "browserAddressSaved" : "searxngBody"] : ui[saved ? "shopKeySaved" : engine == .brave ? "braveBody" : "tavilyBody"]
        return SettingsKeyRow(glyph: address ? "host" : "key", name: name, detail: detail) {
            SettingsMore(name: name, id: "search-key-menu-\(engine.rawValue)", width: 44, height: 44) {
                var items = [SettingsStage.Item(title: address ? ui[saved ? "searchChangeAddress" : "searchAddAddress"] : ui[saved ? "shopChangeKey" : "shopAddKey"], id: "search-key-edit") { edit(engine, name, link) },
                             .init(title: ui[address ? "searchAbout" : "shopGetKey"], id: "search-get-key") { SettingsBrowserLink.open(link) }]
                if saved { items.append(.init(title: ui[address ? "searchRemoveAddress" : "shopRemoveKey"], id: "search-key-remove", glyph: "trash", danger: true, apart: true) { remove(engine, name) }) }
                return items
            }
        }
    }

    private func edit(_ engine: Engine, _ name: String, _ link: URL) {
        let address = engine == .searxng
        SettingsKeySheet.open(desk, title: name, words: address ? ui["searxngSheet"] : ui["searchKeySheet", ["name": name]],
                              fields: [(engine.rawValue, ui[address ? "searchAddress" : "shopKey"], !address, address ? "https://searx.example.org" : "")],
                              link: (ui[address ? "searchAbout" : "shopGetKey"], link), id: "search-key") { values in
            let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "web-search", .texts(values)) }
            desk.stage.say(ui["saved"])
            await load()
        }
    }

    private func remove(_ engine: Engine, _ name: String) {
        Task {
            guard await desk.stage.ask(ui["searchRemoveTitle", ["name": name]], ui["searchRemoveBody", ["name": name]], confirm: ui["remove"], danger: true, id: "search-remove-confirm") else { return }
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "web-search", .object([engine.rawValue: .none])) }; desk.stage.say(ui["saved"]); await load() }
            catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

/// The browser's round button for one choice of several.
struct SettingsRadio: View {
    let on: Bool
    var off = false
    var accent = WorkspaceAppearance.Accent.auto
    var body: some View {
        Circle().fill(on ? accent.fill : off ? Color(light: 0xBEBEBE, dark: 0x5C5C5C) : Color(light: 0x7F7F7F, dark: 0x9A9A9A))
            .overlay { Circle().fill(on ? .white : Color(light: 0xFFFFFF, dark: 0x1E1E1E)).frame(width: on ? 4 : 9, height: on ? 4 : 9) }
            .frame(width: 12, height: 12).frame(width: 16).accessibilityHidden(true)
    }
}

struct SettingsKeyRow<Control: View>: View {
    let glyph, name, detail: String
    @ViewBuilder let control: () -> Control
    var body: some View {
        HStack(spacing: 10) {
            GlyphIcon(glyph, size: 18)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: name).pageText(14, 20)
                Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote)
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 10, content: control)
        }
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10).frame(minHeight: 64).settingsLine()
    }
}

enum SettingsBrowserLink {
    @MainActor static func open(_ url: URL) {
        #if os(macOS)
        NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        #endif
    }
}

/// A key or an address for a service, written once and handed to the Host.
struct SettingsKeySheet: View {
    typealias Field = (name: String, label: String, secret: Bool, hint: String)
    let title, words: String
    let fields: [Field]
    let link: (title: String, address: URL)
    let id: String
    let close: () -> Void
    let save: ([String: String]) async throws -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var values: [String: String] = [:]
    @State private var problem: String?
    @State private var busy = false
    @FocusState private var focused: String?

    static func open(_ desk: SettingsDesk, title: String, words: String, fields: [Field], link: (title: String, address: URL), id: String, save: @escaping ([String: String]) async throws -> Void) {
        desk.stage.present(width: 520) { close in SettingsKeySheet(title: title, words: words, fields: fields, link: link, id: id, close: close, save: save) }
    }

    private func name(_ field: Field) -> String { "\(id)-field-\(field.name)" }

    var body: some View {
        SettingsSheet(title: title, id: id, top: 0, close: close) {
            VStack(alignment: .leading, spacing: 12) {
                Text(verbatim: words).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                ForEach(fields, id: \.name) { field in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: field.label).pageText(13, 19.5).foregroundStyle(Theme.workspaceSecondary)
                        SettingsInput(label: field.label, text: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }), secret: field.secret, hint: field.hint, look: .key, id: name(field), focused: $focused, submit: send)
                    }
                }
                if let problem { SettingsProblem(problem, id: "\(id)-error") }
                Link(link.title, destination: link.address).pageText(14, 21).underline().foregroundStyle(Theme.text).accessibilityIdentifier("workspace.\(id)-link")
                HStack { Spacer(minLength: 0); Button(ui["save"], action: send).buttonStyle(SettingsButtonStyle(kind: .primary, accent: desk.session.palette)).settingsDisabled(busy).accessibilityIdentifier("workspace.\(id)-save") }
            }
        }
        .accessibilityIdentifier("workspace.\(id)-sheet")
        .settingsFocus($focused, fields.first.map(name)).onDisappear { values = [:] }
    }

    private func send() {
        guard !busy else { return }
        let given = Dictionary(uniqueKeysWithValues: fields.map { ($0.name, (values[$0.name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)) })
        if let empty = fields.first(where: { given[$0.name]?.isEmpty != false }) { problem = ui["shopKeyMissing"]; focused = name(empty); return }
        let secrets = fields.filter(\.secret)
        if !secrets.isEmpty, !desk.sealed { problem = desk.unsealed; return }
        for field in secrets { values[field.name] = nil }
        busy = true
        Task {
            do { try await save(given); values = [:]; close() }
            catch { problem = SettingsFailure.plain(error, ui); focused = fields.first.map(name) }
            busy = false
        }
    }
}

// MARK: - Shopping

struct SettingsShopping: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var shopping: WorkspaceClient.Shopping?
    @State private var problem: (any Error)?
    @State private var saving = false
    @State private var unknown = false
    private typealias Store = WorkspaceClient.Shopping.Store

    var body: some View {
        SettingsPage(title: SettingsPlace.shopping.title(ui), look: shopping == nil ? .plain : .round, back: back, last: 24) {
            if let problem, shopping == nil { SettingsTrouble(error: problem, height: 32) { await load() } }
            else if let shopping { content(shopping) }
        }
        .task { await load() }
    }

    private func load() async {
        do { shopping = try await desk.client.shopping(); (problem, unknown) = (nil, false) }
        catch { if !Task.isCancelled { problem = error } }
    }

    @ViewBuilder private func content(_ shopping: WorkspaceClient.Shopping) -> some View {
        if saving || unknown { SettingsChoiceStatus(unknown: unknown) { Task { await load() } } }
        VStack(alignment: .leading, spacing: 0) {
            SettingsFootnote(ui["shopBody"], inset: 0, top: 0)
            SettingsRuleCard(title: ui["shopRetailers"], gap: 8, top: 8) { ForEach(Store.allCases, id: \.self) { store($0, shopping) } }
            SettingsFootnote(ui["shopKeysNote"], line: 19.5)
            SettingsRuleCard(title: ui["shopLocation"], gap: 8) {
                Button { edit(shopping) } label: {
                    HStack(spacing: 10) {
                        GlyphIcon("globe", size: 18).foregroundStyle(Theme.settingsNote)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: ui["shopPostcode"]).pageText(14, 20)
                            Text(verbatim: ui["shopPostcodeBody"]).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                        }
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        SettingsMark(shopping.postcode.isEmpty ? ui["shopNotSetUp"] : shopping.postcode, size: 14)
                        GlyphIcon("chevron", size: 14).foregroundStyle(Theme.settingsNote)
                    }
                    .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
                }
                .buttonStyle(SettingsRowPress()).settingsLine().accessibilityIdentifier("workspace.shop-postcode-edit")
            }
        }
        .settingsDisabled(saving || unknown)
    }

    private func store(_ store: Store, _ shopping: WorkspaceClient.Shopping) -> some View {
        let source = shopping.sources[store], name = store == .bestbuy ? "Best Buy" : "eBay", link = URL(string: store == .bestbuy ? "https://developer.bestbuy.com/" : "https://developer.ebay.com/")!
        let state = ui[!source.keySaved ? "shopNotSetUp" : source.problem && source.enabled ? "browserSourceFailed" : source.enabled ? "browserStoreOn" : "shopOff"]
        return SettingsKeyRow(glyph: "dollar", name: name, detail: source.keySaved ? "\(ui["shopKeySaved"]) · \(state)" : state) {
            SettingsMore(name: name, id: "shop-menu-\(store.rawValue)", width: 44, height: 44) {
                var items = [SettingsStage.Item(title: ui[source.keySaved ? "shopChangeKey" : "shopAddKey"], id: "shop-key") { key(store, name, link) }, .init(title: ui["shopGetKey"], id: "shop-get-key") { SettingsBrowserLink.open(link) }]
                if source.keySaved { items.append(.init(title: ui["shopRemoveKey"], id: "shop-remove", glyph: "trash", danger: true, apart: true) { remove(store, name) }) }
                return items
            }
            if source.keySaved {
                Toggle(name, isOn: Binding(get: { source.enabled }, set: { on in change(.store(store, on), shopping) })).labelsHidden().toggleStyle(SettingsSwitch(accent: desk.session.palette)).padding(.trailing, 10)
                    .accessibilityIdentifier("workspace.shop-toggle-\(store.rawValue)")
            } else { Button(ui["connSetUp"]) { key(store, name, link) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.shop-setup-\(store.rawValue)") }
        }
    }

    private func change(_ change: WorkspaceClient.Shopping.Change, _ original: WorkspaceClient.Shopping) {
        guard !saving else { return }
        saving = true
        Task {
            do { shopping = try await desk.keep { try await desk.client.changeShopping(change, in: original) }; desk.stage.say(ui["saved"]) } catch { unknown = true }
            saving = false
        }
    }

    private func key(_ store: Store, _ name: String, _ link: URL) {
        let fields: [SettingsKeySheet.Field] = store == .bestbuy ? [("key", ui["shopKey"], true, "")] : [("clientId", ui["shopClientId"], true, ""), ("clientSecret", ui["shopClientSecret"], true, "")]
        SettingsKeySheet.open(desk, title: name, words: ui["shopKeyBody", ["name": name]], fields: fields, link: (ui["shopGetKey"], link), id: "shop-key") { values in
            let source = values.mapValues(SettingsPayload.text).merging(["enabled": true]) { a, _ in a }
            let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "shopping", ["sources": .object([store.rawValue: .object(source)])]) }
            desk.stage.say(ui["saved"])
            await load()
        }
    }

    private func remove(_ store: Store, _ name: String) {
        Task {
            guard await desk.stage.ask(ui["searchRemoveTitle", ["name": name]], ui["shopRemoveBody", ["name": name]], confirm: ui["remove"], danger: true, id: "shop-remove-confirm") else { return }
            do {
                let gone: [String: SettingsPayload] = store == .bestbuy ? ["enabled": false, "key": nil] : ["enabled": false, "clientId": nil, "clientSecret": nil]
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("PUT", "shopping", ["sources": .object([store.rawValue: .object(gone)])]) }
                desk.stage.say(ui["saved"])
                await load()
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    private func edit(_ current: WorkspaceClient.Shopping) {
        final class Draft { var original: WorkspaceClient.Shopping; var uncertain = false; init(_ original: WorkspaceClient.Shopping) { self.original = original } }
        let draft = Draft(current), ui = ui, client = desk.client, desk = desk
        Task {
            _ = await desk.stage.form(ui["shopLocation"], fields: [.init(name: "code", label: ui["shopPostcode"], value: current.postcode, hint: ui["shopPostcodeExample"], note: ui["browserZipHint"], id: "shop-postcode")],
                                      confirm: { ui[draft.uncertain ? "feedCheckRun" : "save"] }, id: "shop-postcode-editor", height: 44, protect: true) { given in
                let code = given["code"] ?? ""
                if draft.uncertain {
                    draft.original = try await client.shopping()
                    draft.uncertain = false
                    if draft.original.postcode == code { return }
                    throw SettingsForm.Refusal(ui["browserZipCurrent", ["value": draft.original.postcode.isEmpty ? ui["shopNotSetUp"] : draft.original.postcode]])
                }
                guard WorkspaceClient.Shopping.validZIP(code) else { throw SettingsForm.Refusal(ui["shopPostcodeInvalid"]) }
                if draft.original.postcode == code { return }
                do { _ = try await desk.keep { try await client.changeShopping(.postcode(code), in: draft.original) } }
                catch { draft.uncertain = true; throw SettingsForm.Refusal(ui["pfDefaultSaveUnknown"]) }
            }
            await load()
        }
    }
}
