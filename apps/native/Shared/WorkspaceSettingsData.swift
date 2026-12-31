import Foundation

/// Decision 0313: what the Host tells the Settings, by the routes the page uses (apps/linux/web/settings.ts, apps/linux/src/api.ts).
nonisolated struct SettingsState: Decodable, Sendable {
    struct Host: Decodable, Sendable { let id, version: String; let platform: String? }
    struct Profile: Decodable, Sendable { let id, name: String }
    struct Provider: Decodable, Identifiable, Sendable {
        struct Entry: Decodable, Sendable { let id, name: String; let thinkingLevels: [String]? }
        struct Cloud: Decodable, Sendable { let project, location: String?; let credentialState: String }
        struct Status: Decodable, Sendable { let state: String; let at: Double }
        let id, name: String
        let configured, custom: Bool
        let models: [Entry]
        let connectionId, alias, label, plan, account: String?
        let canAddKey, signIn, accountOnly, checkable, reports: Bool?
        let adc: Cloud?
        let baseUrl: String?
        let status: Status?
        /// What tells this connection from every other one.
        var key: String { connectionId ?? id }
        var keyHeld: Bool { adc.map { $0.project != nil } ?? (configured && account == nil) }
    }
    struct Machine: Decodable, Sendable { let id, baseUrl: String; let name, connectionId: String?; let models: [String]; let images, hasKey: Bool }
    let host: Host
    let profile: Profile
    let storage: String
    let defaultModel, unavailableDefault: WorkspaceClient.Model?
    let providers: [Provider]
    let machines: [Machine]
    let contentEpoch: Int?
    let quietDiscovery, showActivity, proactiveMessages, providerSignIn, modelChoice, modelConnections, modelUsage: Bool?
    let features: [String: SettingsAny]?
    /// What an account's end came to, where one was just signed out of.
    let revocation: String?
    struct Paired: Decodable, Sendable { let name: String; let models: [String] }
    let paired: Paired?

    func has(_ feature: String) -> Bool { features?[feature]?.flag == true }
}

/// An answer of any shape, read for the few things that matter.
nonisolated enum SettingsAny: Decodable, Sendable {
    case flag(Bool), number(Double), text(String), other
    var flag: Bool? { if case .flag(let value) = self { value } else { nil } }
    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let flag = try? value.decode(Bool.self) { self = .flag(flag) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let text = try? value.decode(String.self) { self = .text(text) }
        else { self = .other }
    }
}

/// What is sent to the Host, written as it reads there.
nonisolated enum SettingsPayload: Encodable, Sendable, ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByNilLiteral, ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral {
    case text(String), number(Int), flag(Bool), none, list([SettingsPayload]), object([String: SettingsPayload])
    init(stringLiteral value: String) { self = .text(value) }
    init(booleanLiteral value: Bool) { self = .flag(value) }
    init(integerLiteral value: Int) { self = .number(value) }
    init(nilLiteral: ()) { self = .none }
    init(dictionaryLiteral elements: (String, SettingsPayload)...) { self = .object(Dictionary(elements) { $1 }) }
    init(arrayLiteral elements: SettingsPayload...) { self = .list(elements) }
    static func optional(_ value: String?) -> Self { value.map(Self.text) ?? .none }
    static func texts(_ values: [String: String]) -> Self { .object(values.mapValues(Self.text)) }
    static func scope(_ scope: WorkspaceClient.NativeScope) -> Self { ["connection": .text(scope.connection), "device": .text(scope.device), "epoch": .number(scope.epoch)] }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .text(let text): try value.encode(text)
        case .number(let number): try value.encode(number)
        case .flag(let flag): try value.encode(flag)
        case .none: try value.encodeNil()
        case .list(let list): try value.encode(list)
        case .object(let object): try value.encode(object)
        }
    }
}

extension WorkspaceClient {
    nonisolated var nativeScope: NativeScope? { device.map { NativeScope(connection: connection, device: $0, epoch: epoch) } }

    /// Sends a change and reads what the Host answers.
    nonisolated func change<Answer: Decodable>(_ method: String, _ path: String, _ body: SettingsPayload = [:]) async throws -> Answer { try await write(method, path, body) }

    nonisolated func settingsState() async throws -> SettingsState { try checked(await get("settings")) }

    nonisolated func changeSettings(_ method: String, _ path: String, _ body: SettingsPayload = [:]) async throws -> SettingsState { try checked(await write(method, path, body)) }

    private nonisolated func checked(_ state: SettingsState) throws -> SettingsState {
        guard state.profile.id == connection, state.contentEpoch == nil || state.contentEpoch == epoch else { throw Issue.replaced }
        return state
    }

    nonisolated static func identifier(_ value: String) -> Bool {
        value.range(of: #"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"#, options: .regularExpression) != nil
    }

    /// This device's session at the Host ends. What the Host keeps stays.
    nonisolated func signOut() async throws {
        struct Receipt: Decodable { let revoked: Bool }
        guard let nativeScope else { throw Issue.notPaired }
        let receipt: Receipt = try await write("POST", "settings/sign-out", ["scope": .scope(nativeScope), "confirm": true] as SettingsPayload)
        guard receipt.revoked else { throw Issue.unconfirmed }
    }

    /// Whether the Host still knows this device, by its own answer.
    nonisolated func stillPaired() async throws -> Bool {
        struct Answer: Decodable { struct Host: Decodable { let connectionId: String? }; struct Device: Decodable { let id: String }; let paired: Bool; let device: Device?; let host: Host? }
        let answer: Answer = try await get("session")
        guard answer.host?.connectionId == connection, answer.paired ? answer.device?.id == device : answer.device == nil else { throw Issue.unconfirmed }
        return answer.paired
    }
}

/// Decision 0313: a failure in plain words, as the page explains it (apps/linux/web/explain.ts). The Host's own text is kept for "Technical details".
struct SettingsFailure {
    private enum Cause { case offline, restarting, modelMissing, keyRejected, limited, modelOffline, speechMissing, changed, denied, missing, input, generic }
    let title, body: String
    var detail: String?
    /// The connection, not the Host, is what failed.
    let away: Bool
    var sentence: String { body.isEmpty ? title : title.last.map { "。！？.!?".contains($0) } == true ? "\(title) \(body)" : "\(title)\(chinese ? "。" : ". ")\(body)" }
    private let chinese: Bool

    init(_ error: any Error, _ ui: WorkspaceStrings) {
        chinese = ui.code == "zh-Hans"
        let failure = error as? ComputerAPI.Failure, own = Self.own(error, ui), raw = failure?.message ?? own ?? error.localizedDescription
        let cause = Self.cause(failure, raw), said = own ?? ui.host(raw)
        let words: (String, String) = switch cause {
        case .offline: (ui["errOfflineTitle"], ui["errOfflineLocalBody"])
        case .restarting: (ui["errRestartingTitle"], ui["errRestartingBody"])
        case .modelMissing: (ui["errModelMissingTitle"], ui["errModelMissingBody"])
        case .keyRejected: (ui["errKeyTitle"], ui["errKeyBody"])
        case .limited: (ui["errLimitTitle"], ui["errLimitBody"])
        case .modelOffline: (ui["errModelOfflineTitle"], ui["errModelOfflineBody"])
        case .speechMissing: (ui["errSpeechTitle"], ui["errSpeechBody"])
        case .changed: (ui["errChangedTitle"], ui["errChangedBody"])
        case .denied: (ui["errDeniedTitle"], ui["errDeniedBody"])
        case .missing: (ui["errNotFoundTitle"], ui["errNotFoundBody"])
        case .input, .generic: (ui["errGenericTitle"], ui["errGenericBody"])
        }
        // A sentence of the Host that already reads well says more than a general line.
        let readable = own != nil || !raw.isEmpty && raw.count <= 160 && !Self.inner(raw) && (!chinese || said != raw)
        away = cause == .offline || cause == .restarting
        title = words.0
        if readable, [.input, .generic, .changed, .missing].contains(cause) { body = said; detail = nil }
        else { body = words.1; detail = raw == words.1 || raw.isEmpty ? nil : raw }
    }

    /// A line of the pages that say what the Host itself said.
    static func said(_ error: any Error, _ ui: WorkspaceStrings) -> String {
        (error as? ComputerAPI.Failure)?.status == 0 ? SettingsFailure(error, ui).sentence : plain(error, ui)
    }

    /// A line for a form: the words of the refusal alone.
    static func plain(_ error: any Error, _ ui: WorkspaceStrings) -> String {
        if let own = own(error, ui) { return own }
        guard let failure = error as? ComputerAPI.Failure else { return ui.error(error) }
        return failure.status == 0 ? ui["requestResultUnavailable"] : ui.host(failure.message)
    }

    private static func own(_ error: any Error, _ ui: WorkspaceStrings) -> String? {
        if let refusal = error as? SettingsForm.Refusal { return refusal.text }
        return error is any WorkspaceLocalizedError ? ui.error(error) : nil
    }

    private static func inner(_ text: String) -> Bool {
        text.range(of: #"source-bound|\bdraft\b|\boperation\b|finali[sz]ed|capabilit|receipt|evidence|\bRPC\b|loopback|schema|undefined|\bnull\b|\bstack\b|\bE[A-Z]{3,}\b|JSON|ox\.[a-z]+\.|\bHost\b|provider|\bSettings\b"#, options: .regularExpression) != nil
    }

    private static func cause(_ failure: ComputerAPI.Failure?, _ raw: String) -> Cause {
        guard let failure else { return .generic }
        if failure.status == 0 { return .offline }
        switch failure.code {
        case "model_missing", "model_unavailable": return .modelMissing
        case "provider_auth": return .keyRejected
        case "provider_limit", "model_busy": return .limited
        case "model_server_offline": return .modelOffline
        case "speech_unavailable": return .speechMissing
        case "conflict": return .changed
        case "permission_denied": return .denied
        case "not_found": return .missing
        default: break
        }
        func says(_ pattern: String) -> Bool { raw.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        if says("no default model|no model is configured|add a model provider|configure an available default model") { return .modelMissing }
        if says(#"\b401\b|\b403\b|unauthori[sz]ed|invalid[ _-]?api[ _-]?key|incorrect api key|api key not valid|x-api-key|authentication"#) { return .keyRejected }
        if says(#"\b429\b|\b529\b|rate.?limit|quota|resource_exhausted|overloaded|too many requests"#) { return .limited }
        if says("econnrefused|enotfound|etimedout|fetch failed|connection error|socket hang up|unable to connect|timed out") { return .modelOffline }
        if says("media service|speech service|voice service") { return .speechMissing }
        return switch failure.status {
        case 502, 503, 504: .restarting
        case 409: .changed
        case 403: .denied
        case 400, 413, 422: .input
        default: .generic
        }
    }
}

extension SettingsDesk {
    /// Why a password or a key isn't sent from here.
    var unsealed: String {
        ui("This connection isn’t private, so OpenOx won’t send a password or key over it. Open this workspace at its https:// address (such as your Tailscale address), or use OpenOx on the computer itself.")
    }
}

extension WorkspaceStrings {
    /// When something was, as the page's lists say it.
    func ago(_ milliseconds: Double) -> String { when(Date(timeIntervalSince1970: milliseconds / 1_000)) }

    /// A list of names as the page writes it.
    func list(_ names: [String]) -> String { names.joined(separator: code == "zh-Hans" ? "、" : ", ") }
    /// A number as this reader writes it.
    func count(_ value: Int) -> String { value.formatted(.number.locale(formatLocale)) }
}
