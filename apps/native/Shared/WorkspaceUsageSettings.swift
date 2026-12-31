import SwiftUI

/// Decision 0313: Settings › Usage: what this computer counted of every connection's and model's replies, in tokens and replies only, never a price (apps/linux/web/model-usage.ts).
struct SettingsUsage: View {
    let state: SettingsState
    let back: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var period = "week"
    @State private var report: Report?
    @State private var counted = false
    @State private var problem: (any Error)?
    @State private var attempt = 0
    @State private var checking: String?

    nonisolated struct Report: Decodable, Sendable {
        struct Counts: Decodable, Sendable {
            let replies, unreported, input, output, cacheRead, cacheWrite, reasoning: Int
            var tokens: Int { input + cacheWrite + cacheRead + output }
            static func + (a: Self, b: Self) -> Self {
                Self(replies: a.replies + b.replies, unreported: a.unreported + b.unreported, input: a.input + b.input, output: a.output + b.output,
                     cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, reasoning: a.reasoning + b.reasoning)
            }
            static let none = Self(replies: 0, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0)
        }
        struct Level: Decodable, Sendable {
            let thinkingLevel: String
            let counts: Counts
            private enum Key: CodingKey { case thinkingLevel }
            init(from decoder: Decoder) throws { thinkingLevel = try decoder.container(keyedBy: Key.self).decode(String.self, forKey: .thinkingLevel); counts = try Counts(from: decoder) }
        }
        struct Model: Decodable, Identifiable, Sendable {
            let id: String
            let levels: [Level]?
            let counts: Counts
            var tokens: Int { counts.tokens }
            private enum Key: CodingKey { case id, levels }
            init(from decoder: Decoder) throws {
                let row = try decoder.container(keyedBy: Key.self)
                id = try row.decode(String.self, forKey: .id)
                levels = try row.decodeIfPresent([Level].self, forKey: .levels)
                counts = try Counts(from: decoder)
            }
        }
        struct Entry: Decodable, Identifiable, Sendable { let id: String; let connectionId, provider: String?; let legacy: Bool?; let models: [Model] }
        /// What a provider itself reported of a key, only the figures it gave.
        struct Reported: Decodable, Identifiable, Sendable {
            struct Free: Decodable, Sendable { let left, limit: Double }
            let id: String
            let connectionId, provider, plan, resets: String?
            let legacy, stale: Bool?
            let at: Double
            let monthUsd, limitUsd, leftUsd: Double?
            let free: Free?
        }
        let since: Double
        let connections: [Entry]
        let reported: [Reported]
    }

    var body: some View {
        SettingsPage(title: ui["usageTitle"], back: back, place: period) {
            if let problem { SettingsTrouble(error: problem) { attempt += 1 } } else if let report { content(report) }
        }
        .task(id: "\(period) \(attempt)") { await read() }
    }

    private func read() async {
        do {
            let next: Report = try await desk.client.get("settings/usage?period=\(period)")
            // An empty period reads differently from nothing counted at all.
            var any = !next.connections.isEmpty
            if !any, period != "all" { any = !(try await desk.client.get("settings/usage?period=all") as Report).connections.isEmpty }
            guard !Task.isCancelled else { return }
            (report, counted, problem) = (next, any, nil)
        } catch { if !Task.isCancelled { problem = error } }
    }

    private func source(_ id: String, _ provider: String?, _ connection: String?, _ legacy: Bool?) -> SettingsState.Provider? {
        legacy == true || connection == nil && state.modelConnections == true ? nil : state.providers.first { $0.id == provider ?? id && $0.connectionId == connection }
    }
    private func name(_ entry: Report.Entry) -> String {
        if let provider = source(entry.id, entry.provider, entry.connectionId, entry.legacy) { return state.connectionName(provider) }
        if let id = entry.connectionId { return [entry.provider ?? "", ui["modelRemovedUsage"], String(id.suffix(6))].filter { !$0.isEmpty }.joined(separator: " · ") }
        return entry.legacy == true || state.modelConnections == true ? "\(entry.id) · \(ui["modelLegacyUsage"])" : entry.id
    }
    /// Accounts, keys, this computer, other computers, then what is no longer set up.
    private func order(_ id: String) -> (Int, Int) {
        guard let provider = state.providers.first(where: { $0.key == id && state.offers($0) }) else { return (4, 0) }
        return (provider.kind.rawValue, provider.account == nil ? 0 : SettingsState.accountRank(provider.id))
    }

    @ViewBuilder private func content(_ report: Report) -> some View {
        let unseen = report.reported.filter { row in !report.connections.contains { $0.id == row.id } }.map { Report.Entry(id: $0.id, connectionId: $0.connectionId, provider: $0.provider, legacy: nil, models: []) }
        let entries = (report.connections + unseen).sorted { a, b in
            let x = order(a.id), y = order(b.id)
            return x != y ? x < y : name(a).localizedStandardCompare(name(b)) == .orderedAscending
        }
        SettingsFootnote(ui["usageIntro", ["date": Date(timeIntervalSince1970: report.since / 1000).formatted(Date.FormatStyle(date: .long, time: .omitted, locale: ui.formatLocale))]], inset: 0, top: 0)
        HStack(spacing: 8) {
            ForEach([("today", ui["usagePeriodToday"]), ("week", ui["usagePeriodWeek"]), ("month", ui["usagePeriodMonth"]), ("all", ui["usagePeriodAll"])], id: \.0) { id, title in
                Button(title) { period = id }.buttonStyle(SettingsButtonStyle(kind: id == period ? .primary : .secondary, small: true, height: 44, accent: desk.session.palette))
                    .accessibilityAddTraits(id == period ? .isSelected : []).accessibilityIdentifier("workspace.usage-period-\(id)")
            }
        }
        .padding(.top, 8).accessibilityElement(children: .contain).accessibilityLabel(ui["usagePeriod"])
        if report.connections.isEmpty { SettingsFootnote(ui[counted ? "usageEmptyPeriod" : "usageEmpty"], top: 20).accessibilityIdentifier("workspace.usage-empty") }
        if state.modelChoice == true {
            ForEach(state.providers.filter { provider in
                provider.reports == true && provider.configured && (state.modelConnections != true || provider.connectionId != nil) && !report.reported.contains { $0.id == provider.key }
            }, id: \.key) { provider in
                Button(ui["usageCheckReport", ["name": state.connectionName(provider)]]) { refresh(provider.key) }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(checking != nil)
                    .padding(.top, 16).accessibilityIdentifier("workspace.usage-check-\(provider.key)")
            }
        }
        ForEach(entries) { entry in connection(entry, report.reported.first { $0.id == entry.id }) }
        if counted { SettingsGroup { SettingsDrill(title: ui["usageClear"], id: "usage-clear", danger: true) { clear() } } }
    }

    private func replies(_ count: Int) -> String { count == 1 ? ui["usageReplyOne"] : ui["usageReplies", ["n": ui.count(count)]] }
    private func totals(_ counts: Report.Counts) -> String { ui["usageTotals", ["tokens": ui.count(counts.tokens), "replies": replies(counts.replies)]] }

    private func connection(_ entry: Report.Entry, _ reported: Report.Reported?) -> some View {
        let provider = source(entry.id, entry.provider, entry.connectionId, entry.legacy), total = entry.models.reduce(Report.Counts.none) { $0 + $1.counts }
        let plan = reported?.plan ?? provider?.plan
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text(verbatim: name(entry)).pageText(13, 18, plan == nil ? .regular : .semibold).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                if let plan { SettingsTag(plan == "Free" ? ui["planFree"] : plan == "Paid" ? ui["planPaid"] : plan) }
            }
            .padding(.top, 20)
            if !entry.models.isEmpty {
                SettingsCard {
                    SettingsRow(title: totals(total), weight: .semibold)
                    ForEach(entry.models) { model in row(model, provider) }
                }
                .padding(.top, 8)
            }
            if total.unreported > 0 { SettingsFootnote(total.unreported == 1 ? ui["usageNotReportedOne"] : ui["usageNotReported", ["n": ui.count(total.unreported)]]) }
            if provider?.id == "openai", provider?.account != nil { SettingsFootnote(ui["usageChatGPT"]) }
            else if provider?.id == "github-copilot" { SettingsFootnote(ui["usageCopilot"]) }
            else if provider?.kind == .computer { SettingsFootnote(ui["usageLocal"]) }
            if let reported { figures(reported, provider?.name ?? name(entry)) }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.usage-connection-\(entry.id)")
    }

    private func row(_ model: Report.Model, _ provider: SettingsState.Provider?) -> some View {
        let info = provider?.models.first { $0.id == model.id }, counts = model.counts
        var parts = [(ui["usageInput"], counts.input + counts.cacheWrite), (ui["usageOutput"], counts.output)]
        if counts.cacheRead > 0 { parts.append((ui["usageCached"], counts.cacheRead)) }
        if counts.reasoning > 0 { parts.append((ui["usageReasoning"], counts.reasoning)) }
        var lines: [SettingsLine] = counts.tokens > 0 ? [.init(parts.map { "\($0.0) \(ui.count($0.1))" }.joined(separator: " · "))] : []
        if state.modelConnections == true { lines += (model.levels ?? []).map { .init("\(ModelNames.level($0.thinkingLevel, ui)) · \(totals($0.counts))") } }
        return SettingsEntry(name: info.map { ModelNames.plain(provider!.id, $0) } ?? model.id, lines: lines, gap: 2) { SettingsMark(replies(counts.replies)) }
    }

    @ViewBuilder private func figures(_ reported: Report.Reported, _ name: String) -> some View {
        let money = FloatingPointFormatStyle<Double>.Currency(code: "USD", locale: ui.formatLocale), time = Date(timeIntervalSince1970: reported.at / 1000).formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: ui.formatLocale))
        Text(verbatim: ui["reportedBy", ["name": name]]).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).padding(.top, 12).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
        SettingsCard {
            if let month = reported.monthUsd { SettingsRow(title: ui["reportedMonth"]) { SettingsMark(month.formatted(money)) } }
            if let left = reported.leftUsd {
                SettingsRow(title: ui["reportedLeft"], detail: reported.resets.map { ui[$0 == "daily" ? "reportedResetsDaily" : $0 == "weekly" ? "reportedResetsWeekly" : "reportedResetsMonthly"] }) {
                    SettingsMark(reported.limitUsd.map { ui["reportedLeftValue", ["left": left.formatted(money), "limit": $0.formatted(money)]] } ?? left.formatted(money))
                }
            }
            if let free = reported.free { SettingsRow(title: ui["reportedFree"]) { SettingsMark(ui["reportedFreeValue", ["left": ui.count(Int(free.left)), "limit": ui.count(Int(free.limit))]]) } }
            SettingsRow(title: ui["reportedAsOf", ["time": time]]) {
                Button(ui["usageRefresh"]) { refresh(reported.id) }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).settingsDisabled(checking != nil).accessibilityIdentifier("workspace.usage-refresh-\(reported.id)")
            }
        }
        if reported.stale == true { SettingsFootnote(ui["reportedStale", ["time": time]]) }
    }

    private func refresh(_ id: String) {
        guard checking == nil else { return }
        checking = id
        Task {
            do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("POST", "settings/connections/\(ComputerAPI.segment(id))/check") }; attempt += 1 }
            catch { if desk.current { desk.stage.fail(error, ui) } }
            checking = nil
        }
    }

    private func clear() {
        Task {
            guard await desk.stage.ask(ui["usageClear"], ui["usageClearBody"], confirm: ui["usageClear"], danger: true, id: "usage-clear-confirm") else { return }
            do {
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "settings/usage") }
                desk.stage.say(ui["usageCleared"])
                attempt += 1
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }
}

extension SettingsState.Provider {
    enum Kind: Int { case account, key, computer, other }
    /// Where its models run, which is how they are grouped.
    var kind: Kind { account != nil ? .account : !custom ? .key : ["127.0.0.1", "localhost", "::1", "[::1]"].contains(baseUrl.flatMap { URL(string: $0)?.host() } ?? "") ? .computer : .other }
}

// MARK: - Choosing a model

/// The page's one model picker, for the model new chats use (apps/linux/web/model-picker.ts).
struct SettingsModelPicker: View {
    let close: () -> Void
    let choose: (WorkspaceClient.Model) -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var query = ""
    @State private var current: WorkspaceClient.Model?
    @State private var recent: [WorkspaceClient.Model] = []
    @State private var down: Set<String> = []
    @State private var open: Set<String> = []
    @State private var looks = 0
    @FocusState private var focused: String?
    private typealias Provider = SettingsState.Provider
    private typealias Entry = SettingsState.Provider.Entry

    static func open(_ desk: SettingsDesk, choose: @escaping (WorkspaceClient.Model) -> Void) {
        desk.stage.present(width: 520) { close in SettingsModelPicker(close: close, choose: choose) }
    }

    private var connections: [Provider] { desk.state.map { state in state.providers.filter { state.offers($0) } } ?? [] }
    private var total: Int { connections.reduce(0) { $0 + $1.models.count } }
    private var exact: Bool { desk.state?.modelConnections == true }

    var body: some View {
        SettingsSheet(title: ui[exact ? "modelDefaultForNew" : "model"], id: "default-model", top: 4, close: close) {
            VStack(alignment: .leading, spacing: 14) {
                if exact || levels != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        if exact, current != nil { Text(verbatim: desk.state?.modelLabel(current, empty: ui["modelChoose"], ui) ?? "").pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.model-current") }
                        if let levels { reasoning(levels) }
                    }
                }
                if total > 12 || exact && connections.count > 1 { SettingsInput(label: ui["pickerSearch"], text: $query, hint: ui["pickerSearch"], look: .search, id: "model-search", focused: $focused) }
                VStack(alignment: .leading, spacing: 4) { if query.trimmingCharacters(in: .whitespaces).isEmpty { groups } else { results } }
            }
        }
        .accessibilityIdentifier("workspace.default-model-sheet")
        .onAppear { current = desk.state?.defaultModel }.settingsFocus($focused, "model-search")
        .task { await remember() }
        .task(id: looks) { await look() }
    }

    private func remember() async {
        nonisolated struct Chats: Decodable { nonisolated struct Chat: Decodable { let model: WorkspaceClient.Model? }; let items: [Chat] }
        let list: Chats? = try? await desk.client.get("conversations")
        var found: [WorkspaceClient.Model] = []
        for choice in [desk.state?.defaultModel] + (list?.items.map(\.model) ?? []) {
            if let choice, !found.contains(where: { $0.provider == choice.provider && $0.connectionId == choice.connectionId && $0.modelId == choice.modelId }) { found.append(choice) }
            if found.count == 5 { break }
        }
        recent = found
    }

    private func look() async {
        nonisolated struct Answer: Decodable { nonisolated struct Machine: Decodable { let id: String; let connectionId, error: String? }; let machines: [Machine] }
        guard connections.contains(where: { $0.custom }), let answer: Answer = try? await desk.client.get("settings/models") else { return }
        down = Set(answer.machines.filter { $0.error != nil }.map { $0.connectionId ?? $0.id })
    }

    private func trouble(_ provider: Provider) -> String? { down.contains(provider.key) ? ui["pickerServerDown"] : exact && !provider.custom ? provider.issue(ui) : provider.account == "signInAgain" ? ui["doorSignInAgain"] : nil }
    private func makers(_ provider: Provider) -> Bool { Set(provider.models.compactMap { ModelNames.maker(provider.id, $0) }).count > 1 }
    private func name(_ provider: Provider) -> String { desk.state?.connectionName(provider) ?? provider.name }

    private func pick(_ provider: Provider, _ model: Entry, level: String?) {
        let same = provider.matches(current) && current?.modelId == model.id
        close()
        if !same { choose(.init(provider: provider.id, modelId: model.id, connectionId: provider.connectionId, thinkingLevel: Self.carry(level, to: model) ?? "off")) }
    }

    /// The level a choice keeps when its model changes: the same, else the closest above, then below.
    private static func carry(_ level: String?, to model: Entry) -> String? {
        let order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        guard let level, level != "off", let levels = model.thinkingLevels else { return nil }
        if levels.contains(level) { return level }
        guard let at = order.firstIndex(of: level) else { return nil }
        let closest = order[(at + 1)...].first { levels.contains($0) } ?? order[..<at].reversed().first { levels.contains($0) }
        return closest == "off" ? nil : closest
    }

    private var levels: (list: [String], chosen: String)? {
        guard let current, let provider = connections.first(where: { $0.matches(current) }), let model = provider.models.first(where: { $0.id == current.modelId }), let known = model.thinkingLevels else { return nil }
        let first = known.contains("off") ? "off" : "default"
        return ([first] + known.filter { $0 != "off" }, current.thinkingLevel.flatMap { $0 != "off" && known.contains($0) ? $0 : nil } ?? first)
    }

    private func reasoning(_ levels: (list: [String], chosen: String)) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: ui["pickerReasoning"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
            SettingsFlow(spacing: 8) {
                ForEach(levels.list, id: \.self) { level in
                    Button(level == "default" ? ui["levelDefault"] : ModelNames.level(level, ui)) {
                        guard let old = current, level != levels.chosen else { return }
                        let next = WorkspaceClient.Model(provider: old.provider, modelId: old.modelId, connectionId: old.connectionId, thinkingLevel: level == "default" ? "off" : level)
                        current = next
                        choose(next)
                    }
                    .buttonStyle(SettingsButtonStyle(kind: level == levels.chosen ? .primary : .secondary, small: true, height: 32, accent: desk.session.palette))
                    .accessibilityAddTraits(level == levels.chosen ? .isSelected : []).accessibilityIdentifier("workspace.model-reasoning-\(level)")
                }
            }
        }
    }

    private func row(_ provider: Provider, _ model: Entry, sub: Bool = false, dim: Bool = false, from recent: WorkspaceClient.Model? = nil) -> some View {
        let chosen = provider.matches(current) && current?.modelId == model.id, level = chosen ? current?.thinkingLevel : recent?.thinkingLevel
        let below = sub ? [makers(provider) ? ModelNames.maker(provider.id, model) : nil, exact || connections.count > 1 ? name(provider) : nil,
                           exact && recent != nil && level != nil && level != "off" ? ModelNames.level(level!, ui) : nil, exact && dim ? trouble(provider) : nil].compactMap { $0 }.joined(separator: " · ") : ""
        return Button { pick(provider, model, level: exact && recent != nil ? recent?.thinkingLevel : current?.thinkingLevel) } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: ModelNames.plain(provider.id, model)).pageText(15, 20)
                    if !below.isEmpty { Text(verbatim: below).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
                }
                .foregroundStyle(dim ? Theme.settingsFaint : Theme.text).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                if chosen { GlyphIcon("check", size: 18).foregroundStyle(Theme.link) }
            }
            .padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 52).contentShape(Rectangle())
        }
        .buttonStyle(SettingsRowPress()).disabled(dim).settingsLine(left: 20, right: 20)
        .accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("workspace.model-\(recent == nil ? "option" : "recent")-\(provider.key)-\(model.id)")
    }

    private func all(_ key: String, _ count: Int) -> some View {
        Button { open.insert(key) } label: { Text(verbatim: ui["pickerShowAll", ["n": String(count)]]).pageText(14, 20, .medium).foregroundStyle(Theme.link).padding(.horizontal, 4).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()) }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.model-showall-\(key)")
    }

    private func title(_ text: String) -> some View { Text(verbatim: text).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 4).padding(.top, 12).padding(.bottom, 8).accessibilityAddTraits(.isHeader) }

    @ViewBuilder private var groups: some View {
        let known = recent.compactMap { choice in connections.first { $0.matches(choice) }.flatMap { provider in provider.models.first { $0.id == choice.modelId }.map { (provider, $0, choice) } } }
        if !known.isEmpty, total > 8 || exact && connections.count > 1 {
            title(ui["pickerRecent"])
            SettingsCard { ForEach(Array(known.enumerated()), id: \.offset) { _, entry in row(entry.0, entry.1, sub: true, dim: trouble(entry.0) != nil, from: entry.2) } }
        }
        ForEach([(Provider.Kind.account, ui["pickerAccounts"]), (.key, ui["pickerKeys"]), (.computer, ui["pickerThisComputer"]), (.other, ui["pickerOtherComputer"])], id: \.0) { kind, words in
            let here = connections.filter { $0.kind == kind }.sorted { SettingsState.accountRank($0.id) < SettingsState.accountRank($1.id) || kind != .account && false }
            if !here.isEmpty {
                if exact || connections.count > 1 { title(words) }
                ForEach(here, id: \.key) { section($0) }
            }
        }
    }

    @ViewBuilder private func section(_ provider: Provider) -> some View {
        let state = trouble(provider), expanded = open.contains(provider.key), limit = state == nil ? 8 : 3
        let shown = provider.models.count > limit && !expanded ? Array(provider.models.prefix(limit)) : provider.models
        if exact || connections.count > 1 || state != nil {
            HStack(spacing: 12) {
                Text(verbatim: name(provider)).pageText(15, 20, .semibold).frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                if let state {
                    Text(verbatim: state).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                    Button(down.contains(provider.key) ? ui["doorLookAgain"] : ui[exact ? "errOpenModels" : "signIn"]) { if down.contains(provider.key) { looks += 1 } else { close() } }
                        .buttonStyle(SettingsButtonStyle(small: true, height: 32)).accessibilityIdentifier("workspace.model-fix-\(provider.key)")
                }
            }
            .padding(.horizontal, 4).padding(.top, 12).padding(.bottom, 6)
        }
        if makers(provider), provider.models.count > 8 {
            let names = shown.reduce(into: [String]()) { names, model in let maker = ModelNames.maker(provider.id, model) ?? ""; if !names.contains(maker) { names.append(maker) } }
            ForEach(names, id: \.self) { maker in
                let models = shown.filter { (ModelNames.maker(provider.id, $0) ?? "") == maker }, key = "\(provider.key)|\(maker)", folded = expanded && models.count > 8 && !open.contains(key)
                Text(verbatim: maker.isEmpty ? ui["pickerOtherMakers"] : maker).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 4).padding(.top, 10).padding(.bottom, 6)
                SettingsCard { ForEach(folded ? Array(models.prefix(8)) : models, id: \.id) { row(provider, $0, dim: state != nil) } }
                if folded { all(key, models.count) }
            }
        } else { SettingsCard { ForEach(shown, id: \.id) { row(provider, $0, dim: state != nil) } } }
        if shown.count < provider.models.count { all(provider.key, provider.models.count) }
    }

    @ViewBuilder private var results: some View {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace)
        let found = connections.flatMap { provider in provider.models.map { (provider, $0) } }.filter { provider, model in
            let text = [ModelNames.plain(provider.id, model), model.name, model.id, makers(provider) ? ModelNames.maker(provider.id, model) ?? "" : "", name(provider), exact ? provider.label ?? "" : ""].joined(separator: " ").lowercased()
            return words.allSatisfy { text.contains($0) }
        }
        if found.isEmpty { Text(verbatim: ui["pickerNoResults"]).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity).padding(.vertical, 16).accessibilityIdentifier("workspace.model-empty") }
        else { SettingsCard { ForEach(Array(found.enumerated()), id: \.offset) { _, entry in row(entry.0, entry.1, sub: true, dim: trouble(entry.0) != nil) } } }
    }
}
