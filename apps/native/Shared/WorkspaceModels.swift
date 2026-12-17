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

        func offers(_ model: Model) -> Bool {
            guard let row = choices.first(where: { $0.matches(model) }), !row.unavailable else { return false }
            return model.thinkingLevel.map(row.levels.contains) ?? true
        }
    }

    private nonisolated struct ModelSettings: Decodable {
        struct Profile: Decodable { let id: String }
        struct Provider: Decodable {
            struct Entry: Decodable { let id, name: String; let thinkingLevels: [String]? }
            struct Status: Decodable { let state: String }
            let id, name: String
            let connectionId, alias, label, account: String?
            let configured: Bool
            let status: Status?
            let models: [Entry]
            var title: String {
                let title = account != nil && id == "openai" ? "ChatGPT" : name
                return [title, alias ?? label].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            }
        }
        let contentEpoch: Int
        let profile: Profile
        let modelConnections, modelChoice: Bool?
        let defaultModel, unavailableDefault: Model?
        let providers: [Provider]
    }

    nonisolated func models() async throws -> ModelList {
        let page: ModelSettings = try await get("settings")
        guard page.contentEpoch == epoch, page.profile.id == connection else { throw Issue.replaced }
        guard page.modelConnections == true, page.modelChoice == true else { throw Issue.incompatible }
        let configured = page.providers.filter { $0.configured && !$0.models.isEmpty && $0.connectionId?.isEmpty == false }
        let groups = Dictionary(grouping: configured, by: \.title)
        var choices: [ModelOption] = []
        for provider in configured {
            guard let id = provider.connectionId else { throw Issue.incompatible }
            let label = groups[provider.title]?.count == 1 ? provider.title : provider.title + " · " + id.suffix(6)
            let blocked = provider.account == "signInAgain" || ["keyRefused", "serverDown", "unreachable", "limit"].contains(provider.status?.state ?? "")
            for entry in provider.models {
                choices.append(ModelOption(provider: provider.id, connectionId: id, connection: label, modelId: entry.id,
                                           name: entry.name, levels: entry.thinkingLevels ?? [], unavailable: blocked))
            }
        }
        guard Set(choices.map(\.id)).count == choices.count else { throw Issue.incompatible }
        return ModelList(current: page.defaultModel ?? page.unavailableDefault, choices: choices)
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
