import Foundation

/// Decision 0313: how a model, its maker and the way to it are called, as on the page (apps/linux/web/model-makers.ts and model-selection.ts).
enum ModelNames {
    private static let aliases = [
        "anthropic": "Anthropic", "openai": "OpenAI", "google": "Google", "xai": "xAI", "x-ai": "xAI", "spacexai": "xAI", "moonshotai": "Moonshot AI", "moonshot": "Moonshot AI",
        "microsoft": "Microsoft", "meta": "Meta", "meta-llama": "Meta", "meta-models": "Meta", "mistral": "Mistral AI", "mistralai": "Mistral AI", "deepseek": "DeepSeek", "deepseek-ai": "DeepSeek",
        "qwen": "Alibaba", "alibaba": "Alibaba", "zai": "Z.ai", "z-ai": "Z.ai", "zai-org": "Z.ai", "z.ai": "Z.ai", "minimax": "MiniMax", "minimaxai": "MiniMax", "nvidia": "NVIDIA",
        "cohere": "Cohere", "amazon": "Amazon", "bytedance": "ByteDance", "bytedance-seed": "ByteDance", "perplexity": "Perplexity", "stepfun": "StepFun", "stepfun-ai": "StepFun",
        "xiaomi": "Xiaomi", "xiaomimimo": "Xiaomi", "tencent": "Tencent", "ibm": "IBM", "ibm-granite": "IBM", "liquid": "Liquid AI", "liquidai": "Liquid AI",
    ]
    private static let families = [
        ("^claude", "Anthropic"), (#"^(gpt|chatgpt|codex|davinci|o\d(?![a-z]))"#, "OpenAI"), ("^(gemini|gemma|learnlm)", "Google"), ("^grok", "xAI"), ("^kimi", "Moonshot AI"),
        (#"^(mai-|phi[-\d])"#, "Microsoft"), ("^llama", "Meta"), ("^(mistral|mixtral|codestral|ministral|devstral|magistral|pixtral)", "Mistral AI"), ("^deepseek", "DeepSeek"),
        ("^(qwen|qwq)", "Alibaba"), ("^glm", "Z.ai"), ("^minimax", "MiniMax"), (#"^(command|aya)\b"#, "Cohere"), ("^nemotron", "NVIDIA"),
    ]
    private static let gateways: Set = ["openrouter", "vercel-ai-gateway", "huggingface", "together", "baseten", "nvidia", "groq"]

    /// The maker a gateway writes before the name.
    private static func parts(_ name: String) -> (maker: String, name: String)? {
        guard let match = name.wholeMatch(of: #/([^:\n]{2,40}):\s+(\S.*)/#) else { return nil }
        return (String(match.1), String(match.2))
    }

    static func plain(_ provider: String, _ model: SettingsState.Provider.Entry) -> String { gateways.contains(provider) ? parts(model.name)?.name ?? model.name : model.name }

    static func maker(_ provider: String, _ model: SettingsState.Provider.Entry) -> String? {
        func key(_ text: String) -> String { text.lowercased().filter { !$0.isWhitespace } }
        let id = model.id.hasPrefix("~") ? String(model.id.dropFirst()) : model.id, slug = id.contains("/") ? String(id.prefix { $0 != "/" }) : ""
        if gateways.contains(provider), let said = parts(model.name)?.maker { return aliases[key(said)] ?? said }
        if !slug.isEmpty, gateways.contains(provider) || aliases[key(slug)] != nil {
            return aliases[key(slug)] ?? slug.split(whereSeparator: { "-_".contains($0) }).map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
        }
        let own = plain(provider, model)
        return families.first { pattern, _ in [own, id].contains { $0.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil } }?.1
    }

    static func level(_ level: String, _ ui: WorkspaceStrings) -> String {
        switch level {
        case "off": ui["levelOff"]
        case "minimal": ui["levelMinimal"]
        case "low": ui["levelLow"]
        case "medium": ui["levelMedium"]
        case "high": ui["levelHigh"]
        case "xhigh": ui["levelXhigh"]
        case "max": ui["levelMax"]
        default: level
        }
    }
}

extension SettingsState.Provider {
    var accountName: String { id == "openai" ? "ChatGPT" : name }
    var baseName: String { account == nil ? name : accountName }
    /// Which one it is, where there are several.
    var detail: String { [alias, label, adc?.project, custom ? baseUrl : nil].compactMap { $0 }.first { !$0.isEmpty } ?? "" }
    func matches(_ choice: WorkspaceClient.Model?) -> Bool { choice.map { id == $0.provider && connectionId == $0.connectionId } ?? false }

    func issue(_ ui: WorkspaceStrings) -> String? {
        if account == "signInAgain" { return ui["doorSignInAgain"] }
        return switch status?.state {
        case "keyRefused": ui["stateKeyRefused"]
        case "serverDown": ui["stateServerDown"]
        case "limit": ui["stateLimit"]
        case "unreachable": ui["stateUnreachable", ["name": baseName]]
        default: nil
        }
    }
}

extension SettingsState {
    func provider(for choice: WorkspaceClient.Model?) -> Provider? {
        guard let choice, modelConnections != true || choice.connectionId != nil else { return nil }
        return providers.first { $0.matches(choice) }
    }

    func offers(_ choice: WorkspaceClient.Model?) -> Bool {
        guard let choice, let provider = provider(for: choice), provider.configured else { return false }
        return provider.models.contains { $0.id == choice.modelId }
    }

    /// Nothing can be sent to a model that is gone.
    func misses(_ choice: WorkspaceClient.Model?) -> Bool { modelConnections == true && !offers(choice) }

    struct Trouble: Equatable { let text: String; let connection: String?; let choices: Bool }
    /// Why a chat's model can't answer, as the page says it above the message box (apps/linux/web/app.ts, showModelRecovery). `told`: the last answer says so already.
    func trouble(with choice: WorkspaceClient.Model?, told: Bool, _ ui: WorkspaceStrings) -> Trouble? {
        guard modelConnections == true else { return nil }
        let provider = provider(for: choice), issue = provider?.issue(ui), choices = providers.contains { $0.configured && !$0.models.isEmpty && $0.connectionId?.isEmpty == false }
        if misses(choice) {
            guard choice != nil || choices else { return nil }
            let gone = choice.map { [ui["modelConnectionUnavailable"], $0.provider, $0.connectionId.map { String($0.suffix(6)) }].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
            return Trouble(text: [gone, ui["modelUnavailableBody"]].compactMap { $0 }.joined(separator: ". "), connection: provider?.connectionId, choices: choices)
        }
        guard let provider, let issue, !told else { return nil }
        return Trouble(text: connectionName(provider) + " · " + issue, connection: provider.connectionId, choices: choices)
    }

    func connectionName(_ provider: Provider, heading: Bool = false) -> String {
        let base = provider.baseName
        guard modelConnections == true, let id = provider.connectionId else { return base }
        let label = provider.detail
        let twice = providers.contains { $0.connectionId != nil && $0.connectionId != id && $0.baseName == base && $0.detail == label }
        return [base, !heading || provider.alias?.isEmpty == false ? label : "", twice ? String(id.suffix(6)) : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func modelLabel(_ choice: WorkspaceClient.Model?, empty: String, _ ui: WorkspaceStrings, connection: Bool = true) -> String {
        guard let choice else { return empty }
        let provider = provider(for: choice), model = provider?.models.first { $0.id == choice.modelId }
        if modelConnections == true, provider?.configured != true || model == nil {
            return [ui["modelConnectionUnavailable"], choice.provider, choice.connectionId.map { String($0.suffix(6)) }, choice.modelId].compactMap { $0 }.joined(separator: " · ")
        }
        let named = modelConnections == true || providers.filter { $0.configured && !$0.models.isEmpty }.count > 1
        return [model.map { ModelNames.plain(choice.provider, $0) } ?? choice.modelId, choice.thinkingLevel.flatMap { $0 == "off" ? nil : ModelNames.level($0, ui) },
                connection && named && provider?.configured == true ? provider.map { connectionName($0) } : nil].compactMap { $0 }.joined(separator: " · ")
    }
}
