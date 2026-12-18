import Foundation

extension WorkspaceClient {
    nonisolated struct ModelOption: Identifiable, Sendable {
        let provider, connectionId, connection, modelId, name: String
        let levels: [String]
        let unavailable: Bool
        var id: String { "\(connectionId)/\(modelId)" }

        func matches(_ choice: Model?) -> Bool {
            provider == choice?.provider && connectionId == choice?.connectionId && modelId == choice?.modelId
        }

        func model(level: String?) -> Model {
            Model(provider: provider, modelId: modelId, connectionId: connectionId, thinkingLevel: level == "off" ? nil : level)
        }

        func carrying(_ level: String?) -> Model {
            let order = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
            guard let level, level != "off", let at = order.firstIndex(of: level) else { return model(level: nil) }
            return model(level: order[at...].first(where: levels.contains) ?? order[..<at].reversed().first(where: levels.contains))
        }
    }

    nonisolated static func modelLevelName(_ value: String, levels: [String]) -> String {
        switch value {
        case "off": levels.contains("off") ? String(localized: "Off") : String(localized: "Default")
        case "minimal": String(localized: "Minimal")
        case "low": String(localized: "Low")
        case "medium": String(localized: "Medium")
        case "high": String(localized: "High")
        case "xhigh": String(localized: "Extra high")
        case "max": String(localized: "Max")
        default: value
        }
    }

    nonisolated struct ModelList: Sendable {
        let current: Model?
        let choices: [ModelOption]
        let connections: [ModelConnection]?
        let usageAvailable: Bool

        func offers(_ model: Model) -> Bool {
            guard let row = choices.first(where: { $0.matches(model) }), !row.unavailable else { return false }
            return model.thinkingLevel.map(row.levels.contains) ?? true
        }

        func connection(matching original: ModelConnection) -> ModelConnection? {
            connections?.first { $0.scope == original.scope && $0.provider == original.provider && $0.id == original.id }
        }
    }

    nonisolated struct ModelConnection: Identifiable, Sendable {
        enum State: Equatable, Sendable {
            case notChecked, working(Date), signedIn, signInAgain, keyRefused, serverDown, limit, unreachable, unavailable
        }
        let scope: NativeScope
        let id, provider, title, alias: String
        let label, plan: String?
        let state: State
        let canCheck: Bool

        static func validAlias(_ value: String) -> Bool {
            value.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count <= 60 &&
                !value.utf8.contains { $0 < 32 || $0 == 127 }
        }
    }

    private nonisolated struct ModelSettings: Decodable {
        struct Profile: Decodable { let id: String }
        struct Machine: Decodable { let id: String; let connectionId: String? }
        struct Provider: Decodable {
            struct Entry: Decodable { let id, name: String; let thinkingLevels: [String]? }
            struct Status: Decodable { let state: String; let at: Double? }
            let id, name: String
            let connectionId, alias, label, account, plan: String?
            let configured: Bool
            let checkable: Bool?
            let status: Status?
            let models: [Entry]
            var title: String {
                let title = account != nil && id == "openai" ? "ChatGPT" : name
                return [title, alias ?? label].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            }
            var state: ModelConnection.State {
                if account == "signInAgain" { return .signInAgain }
                if status?.state == "limit" { return .limit }
                if account == "signedIn" { return .signedIn }
                guard let status else { return .notChecked }
                switch status.state {
                case "working":
                    guard let at = status.at, at > 0 else { return .unavailable }
                    return .working(Date(timeIntervalSince1970: at / 1000))
                case "keyRefused": return .keyRefused
                case "serverDown": return .serverDown
                case "unreachable": return .unreachable
                default: return .unavailable
                }
            }
        }
        let contentEpoch: Int
        let profile: Profile
        let modelConnections, modelChoice, modelUsage: Bool?
        let nativeModels: NativeScope?
        let defaultModel, unavailableDefault: Model?
        let providers: [Provider]
        let machines: [Machine]?
    }

    nonisolated func models() async throws -> ModelList {
        try catalog(from: await get("settings?native=1"))
    }

    private nonisolated func catalog(from page: ModelSettings) throws -> ModelList {
        guard page.contentEpoch == epoch, page.profile.id == connection else { throw Issue.replaced }
        guard page.modelConnections == true, page.modelChoice == true else { throw Issue.incompatible }
        if let scope = page.nativeModels { try checkScope(scope) }
        let configured = page.providers.filter { $0.configured && (page.nativeModels != nil || !$0.models.isEmpty) && $0.connectionId?.isEmpty == false }
        let groups = Dictionary(grouping: configured, by: \.title)
        var choices: [ModelOption] = []
        var connections: [ModelConnection] = []
        for provider in configured {
            guard let id = provider.connectionId else { throw Issue.incompatible }
            var label = provider.title
            if let matches = groups[label], matches.count > 1 {
                let collision = matches.contains { $0.connectionId != id && $0.connectionId?.suffix(6) == id.suffix(6) }
                label += " · " + (collision ? id : String(id.suffix(6)))
            }
            if let scope = page.nativeModels {
                guard UUID(uuidString: id) != nil else { throw Issue.incompatible }
                let machine = page.machines?.contains { $0.connectionId == id && $0.id == provider.id } == true
                connections.append(ModelConnection(scope: scope, id: id, provider: provider.id, title: label, alias: provider.alias ?? "",
                                                   label: provider.label, plan: provider.plan, state: provider.state,
                                                   canCheck: provider.checkable == true || machine))
            }
            let blocked = provider.account == "signInAgain" || ["keyRefused", "serverDown", "unreachable", "limit"].contains(provider.status?.state ?? "")
            for entry in provider.models {
                choices.append(ModelOption(provider: provider.id, connectionId: id, connection: label, modelId: entry.id,
                                           name: entry.name, levels: entry.thinkingLevels ?? [], unavailable: blocked))
            }
        }
        guard Set(choices.map(\.id)).count == choices.count, Set(connections.map(\.id)).count == connections.count else { throw Issue.incompatible }
        return ModelList(current: page.defaultModel ?? page.unavailableDefault, choices: choices,
                         connections: page.nativeModels == nil ? nil : connections, usageAvailable: page.nativeModels != nil && page.modelUsage == true)
    }

    private nonisolated func updateConnection(_ row: ModelConnection, alias: String?) async throws -> ModelList {
        struct Review: Encodable {
            let nativeEdit: NativeScope
            let provider, expectedAlias: String
            let alias: String?
        }
        try checkScope(row.scope)
        let review = Review(nativeEdit: row.scope, provider: row.provider, expectedAlias: row.alias, alias: alias)
        let path = "settings/connections/\(ComputerAPI.segment(row.id))/" + (alias == nil ? "status" : "name")
        let result: ModelSettings = try await write(alias == nil ? "POST" : "PATCH", path, review)
        let latest = try catalog(from: result)
        guard latest.connection(matching: row)?.alias == (alias ?? row.alias) else { throw Issue.unconfirmed }
        return latest
    }

    nonisolated func renameConnection(_ row: ModelConnection, to name: String) async throws -> ModelList {
        guard ModelConnection.validAlias(name) else { throw Issue.incompatible }
        return try await updateConnection(row, alias: name.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    nonisolated func checkConnectionName(_ row: ModelConnection, to name: String) async throws -> ModelList {
        try checkScope(row.scope)
        let latest = try await models()
        guard latest.connection(matching: row)?.alias == name.trimmingCharacters(in: .whitespacesAndNewlines) else { throw Issue.unconfirmed }
        return latest
    }

    nonisolated func checkConnection(_ row: ModelConnection) async throws -> ModelList {
        guard row.canCheck else { throw Issue.incompatible }
        return try await updateConnection(row, alias: nil)
    }

    nonisolated enum UsagePeriod: String, CaseIterable, Decodable, Sendable {
        case today, week, month, all
    }

    nonisolated struct ModelUsage: Decodable, Sendable {
        struct Line: Decodable, Identifiable, Sendable {
            let id: String
            let replies, unreported, input, output, cacheRead, cacheWrite, reasoning: Int
            let levels: [Line]?
            var tokens: Int { input + output + cacheRead + cacheWrite }

            private enum Key: CodingKey { case id, thinkingLevel, replies, unreported, input, output, cacheRead, cacheWrite, reasoning, levels }

            init(from decoder: Decoder) throws {
                let row = try decoder.container(keyedBy: Key.self)
                let model = try row.decodeIfPresent(String.self, forKey: .id)
                id = try model ?? row.decode(String.self, forKey: .thinkingLevel)
                replies = try row.decode(Int.self, forKey: .replies)
                unreported = try row.decode(Int.self, forKey: .unreported)
                input = try row.decode(Int.self, forKey: .input)
                output = try row.decode(Int.self, forKey: .output)
                cacheRead = try row.decode(Int.self, forKey: .cacheRead)
                cacheWrite = try row.decode(Int.self, forKey: .cacheWrite)
                reasoning = try row.decode(Int.self, forKey: .reasoning)
                levels = try row.decodeIfPresent([Line].self, forKey: .levels)
                guard !id.isEmpty, replies >= 0, (0...replies).contains(unreported), reasoning >= 0,
                      [input, output, cacheRead, cacheWrite].allSatisfy({ (0...Int.max / 4).contains($0) }),
                      model != nil || levels == nil else { throw Issue.incompatible }
            }
        }

        struct Entry: Decodable, Identifiable, Sendable {
            let id: String
            let connectionId, provider: String?
            let legacy, removed: Bool?
            let models: [Line]
            var tokens: Int { models.reduce(0) { $0 + $1.tokens } }
            var replies: Int { models.reduce(0) { $0 + $1.replies } }

            func current(in connections: [ModelConnection]) -> ModelConnection? {
                guard legacy != true, removed != true else { return nil }
                return connections.first { $0.id == connectionId && $0.provider == provider }
            }
        }

        let nativeModels: NativeScope
        let period: UsagePeriod
        let since: Double
        let from: String?
        let to: String
        let connections: [Entry]
    }

    nonisolated func modelUsage(_ period: UsagePeriod) async throws -> ModelUsage {
        let result: ModelUsage = try await get("settings/usage?native=1&period=\(period.rawValue)")
        try checkScope(result.nativeModels)
        guard result.period == period, result.since > 0, Set(result.connections.map(\.id)).count == result.connections.count else {
            throw Issue.incompatible
        }
        for entry in result.connections {
            guard entry.legacy == true ? entry.connectionId == nil : entry.connectionId == entry.id && entry.provider != nil,
                  Set(entry.models.map(\.id)).count == entry.models.count else { throw Issue.incompatible }
            let limit = Int.max / max(entry.models.count, 1)
            guard entry.models.allSatisfy({ $0.replies <= limit && $0.tokens <= limit }) else { throw Issue.incompatible }
        }
        return result
    }

    nonisolated func changeModel(to choice: Model, replacing previous: Model?, in id: Int?) async throws {
        let catalog = try await models()
        guard choice.pinned, catalog.offers(choice) else { throw Issue.route }
        let request = Model(provider: choice.provider, modelId: choice.modelId, connectionId: choice.connectionId,
                            thinkingLevel: choice.thinkingLevel ?? "off")
        if let id {
            let before = try await chat(id)
            guard !before.busy, !before.needsAttention, before.summary.model == previous else { throw Issue.route }
            let after: Summary = try await write("PATCH", "conversations/\(id)", ["model": request])
            guard after.id == id, after.model == choice else { throw Issue.route }
        } else {
            guard catalog.current == previous else { throw Issue.route }
            let after: ModelSettings = try await write("PUT", "settings/default-model", request)
            guard after.profile.id == connection, after.contentEpoch == epoch, after.defaultModel == choice else { throw Issue.route }
        }
    }
}
