// Decision 0085: the phone's agent while a computer is away (an iPhone app build with OX_PHONE_FALLBACK, and OX_PHONE_HOST).
// - A computer's page tells the app how its connection is (openoxNativeAway). While the computer can't be reached and its switch is on, with a model on this
//   iPhone, a text message goes to the away chat: a chat in that computer's away space (a core of its own, never This iPhone's), "While your Mac was asleep
//   · Dec 8", shown over the computer's workspace with the message and the reply.
// - Wait goes back to the queue until the computer is back; the away chat's ‹ goes back to the computer's page, which keeps sending text there.
// - The model: the one chosen for the away chat, else This iPhone's, else Apple's on-device model where it's available, else a provider whose key is saved
//   on this iPhone. Without one, the switch can't be turned on.
import Foundation
import Observation
import OSLog
import SwiftUI
import WebKit

@Observable
final class AwayCenter {
    static let shared = AwayCenter()
    static var enabled: Bool { PhoneCore.enabled && (Bundle.main.object(forInfoDictionaryKey: "OXPhoneFallback") as? String)?.uppercased() == "YES" }
    /// Decision 0117 (4d): builds with OX_COMBINE_DIFFERENCE keep the away space after a return, with only what didn't reach the computer.
    static var keeps: Bool { enabled && PhoneCore.combineDifference }

    /// The away chat over its computer's workspace: the computer's id, the away page's record, and where it opens.
    struct Shown: Identifiable, Equatable {
        let id: UUID
        let record: HostRecord
        let request: NavigationRequest
    }
    var shown: Shown?
    /// What each computer's page last said of its connection (not kept).
    @ObservationIgnored private var phases: [UUID: (phase: String, cause: String?)] = [:]
    /// Each computer's page, to tell it when something here changed.
    @ObservationIgnored private var pages: [UUID: WeakPage] = [:]
    /// The model each away space was given since the app started: given again when the one to use changes (a key removed, This iPhone's model changed).
    @ObservationIgnored var applied: [UUID: AwayModel.Choice] = [:]
    /// 14b: computers whose away space is being added to them now (they answered and take it); meanwhile messages wait for the computer, which is back,
    /// and the away chat doesn't show. `attempting`: one try at a time for each computer.
    @ObservationIgnored var combining: Set<UUID> = []
    @ObservationIgnored var attempting: Set<UUID> = []
    /// 14b: the away chat's page while it shows (whether something is being written in it), and the 30-second check while a chat waits.
    @ObservationIgnored var coverPage: WeakPage?
    @ObservationIgnored var watchTimer: Timer?
    /// Decision 0117 (4d): each computer's tidying at work, which the away chat waits for.
    @ObservationIgnored var tidyings: [UUID: Task<Void, Never>] = [:]
    var model: AppModel { .shared }

    final class WeakPage { weak var view: WKWebView?; init(_ view: WKWebView) { self.view = view } }

    func record(_ id: UUID) -> HostRecord? { model.store.hosts.first { $0.id == id && $0.kind == .remote } }
    /// The computer an away space stands in for.
    func computer(forSpace space: UUID) -> HostRecord? { model.store.hosts.first { $0.kind == .remote && $0.away?.space == space } }

    func update(_ id: UUID, _ change: (inout HostRecord.Away) -> Void) {
        guard let current = record(id) else { return }
        var away = current.away ?? HostRecord.Away()
        change(&away)
        guard away != current.away else { return }
        model.store.update(id) { $0.away = away }
    }

    /// What the computer's page is told: its name, the switch, a model here, whether a message goes to the away chat now, Wait, the offer answered, a chat.
    /// Decision 0117 (4d): while an away import waits for its receipt, the away chat takes nothing new and messages wait for the computer.
    func state(_ id: UUID) -> [String: Any] {
        guard let host = record(id) else { return [:] }
        let away = host.away ?? HostRecord.Away(), phase = phases[id], choice = AwayModel.resolve(), frozen = self.frozen(id)
        // This iPhone offline too: only a model on the iPhone itself can answer.
        let offline = phase?.cause == "offline" && choice != .apple
        let active = away.on && choice != nil && phase?.phase == "unreachable" && away.waiting != true && !offline && !combining.contains(id) && !frozen
        return ["computer": host.name, "on": away.on, "model": choice != nil, "active": active, "waiting": away.waiting == true || frozen, "offered": away.offered == true,
                "chat": away.chat != nil]
    }

    /// Decision 0117 (4d): an away import sent from this space whose receipt isn't in hand yet (the commit's answer lost, or the app closed before it was
    /// read): the space stays as it was sent until the computer is reached again and the receipt read back.
    func frozen(_ id: UUID) -> Bool {
        guard Self.keeps, let importing = record(id)?.away?.importing else { return false }
        return importing.phase != .tidying
    }

    /// The computer's page's connection. Back, Wait ends; away, the away space's core hears why.
    func report(_ id: UUID, phase: String, cause: String?, machine: String, agent: String, page: WKWebView?) -> [String: Any] {
        if let page { pages[id] = WeakPage(page) }
        let before = phases[id]?.phase
        phases[id] = (phase, cause)
        update(id) { away in
            away.mac = machine == "mac"
            if !agent.isEmpty { away.agent = String(agent.prefix(100)) }
            if phase == "unreachable" { away.asleep = cause == "asleep" }
            if phase == "connected" || phase == "back" { away.waiting = nil }
        }
        if phase == "unreachable", let host = record(id), let space = host.away?.space { tell(PhoneCore.away(space), about: host) }
        // Decision 0117 (4d): away again, a tidying cut off finishes first (it needs only what the app saved).
        if before != phase, phase == "unreachable", record(id)?.away?.importing?.phase == .tidying { Task { await settle(id) } }
        // 14b: back, its away chat goes to it (once its agent has finished replying). Only when the page's phase changes: tries after that are the
        // 30-second check's.
        if before != phase, phase == "connected" || phase == "back", let away = record(id)?.away, away.chat != nil || away.importing != nil { Task { await combine(id) } }
        if before != phase { Log.workspace.info("away page phase=\(phase, privacy: .public) cause=\(cause ?? "-", privacy: .public)") }
        return state(id)
    }

    func set(_ id: UUID, on: Bool) -> [String: Any] {
        update(id) { away in away.on = on; away.offered = true; if !on { away.waiting = nil } }
        Log.workspace.info("away switch on=\(on)")
        return state(id)
    }

    /// Wait for the computer: messages queue until it's back (and the away chat, if it shows, closes).
    func wait(_ id: UUID) -> [String: Any] {
        update(id) { $0.waiting = true }
        if shown?.id == id { shown = nil }
        Log.workspace.info("away wait")
        changed(id)
        return state(id)
    }

    func resume(_ id: UUID) -> [String: Any] {
        update(id) { $0.waiting = nil }
        return state(id)
    }

    func dismissOffer(_ id: UUID) -> [String: Any] {
        update(id) { $0.offered = true }
        return state(id)
    }

    func chooseModel(_ id: UUID) -> [String: Any] {
        model.sheet = .awayModel(id)
        return state(id)
    }

    /// The away chat's ‹: back to the computer's page.
    func back(_ id: UUID) -> [String: Any] {
        if shown?.id == id { shown = nil }
        changed(id)
        return state(id)
    }

    /// A model was chosen for the away chat: each away space gets it when it next opens, and the computers' pages read the state again.
    func modelChanged() {
        applied.removeAll()
        for id in pages.keys { changed(id) }
    }

    /// An away space's core, told first which computer it stands in for (never saved: an away core opened without it would be a whole workspace).
    func awayCore(for id: UUID, space: UUID) -> PhoneCore {
        let core = PhoneCore.away(space)
        if let host = record(id) { tell(core, about: host) }
        return core
    }

    /// The computer's page reads the state again.
    func changed(_ id: UUID) {
        pages[id]?.view?.evaluateJavaScript("dispatchEvent(new Event('openox-away'))")
    }

    /// What became of a message for the away chat: sent; failed (the page says so); or stopped, because it no longer goes there (the computer is back,
    /// Wait was tapped or the computer left while it waited): it stays in the message box, and the page reads the state again.
    enum Sent { case sent, failed, stopped }

    /// A message written now still goes to the away chat (the computer still in the app and out of reach, the switch on, not waiting).
    func taking(_ id: UUID) -> Bool { record(id) != nil && state(id)["active"] as? Bool == true }

    /// A text message for the away chat: the space and its chat made if they must be, the message sent, and the chat shown with it.
    func chat(_ id: UUID, text: String) async -> Sent {
        guard record(id) != nil, AwayModel.resolve() != nil else { return .failed }
        do {
            let (core, chat) = try await prepare(id)
            // Each step can take a while (the core starting, the reply before it): the message goes only while it still should.
            guard taking(id) else { return .stopped }
            let request = UUID().uuidString.lowercased()
            var (status, _) = try await core.request("POST", "/api/conversations/\(chat)/messages", json: ["text": text, "attachments": [String](), "requestId": request])
            // Its agent still replying to the last one: this one goes once the reply ends (a phone's model can take a while).
            for _ in 0..<180 where status == 409 {
                try await Task.sleep(for: .milliseconds(500))
                guard taking(id) else { return .stopped }
                let (_, data) = try await core.request("GET", "/api/conversations/\(chat)")
                if (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["busy"] as? Bool == true { continue }
                guard taking(id) else { return .stopped }
                (status, _) = try await core.request("POST", "/api/conversations/\(chat)/messages", json: ["text": text, "attachments": [String](), "requestId": request])
            }
            guard status == 202 else { throw PhoneCoreError.failed("HTTP \(status)") }
            Log.workspace.info("away message sent")
            if taking(id) { show(id, chat: chat) }
            return .sent
        } catch {
            guard taking(id) else { return .stopped }
            Log.workspace.warning("away message failed: \(error.localizedDescription, privacy: .public)")
            return .failed
        }
    }

    /// Shows the away chat (made if there's none yet), over its computer's workspace.
    func open(_ id: UUID) async {
        model.store.select(id)
        // Being added to the computer now: the computer opens at the chat once it's there. Decision 0117 (4d): or waiting for its receipt.
        guard !combining.contains(id), !frozen(id) else { return }
        do {
            let (_, chat) = try await prepare(id)
            show(id, chat: chat)
        } catch {
            Log.workspace.warning("away chat didn't open: \(error.localizedDescription, privacy: .public)")
            model.show(String(localized: "The chat on this iPhone didn't open."))
        }
    }

    private func show(_ id: UUID, chat: Int) {
        guard let host = record(id), let space = host.away?.space, let url = URL(string: PhoneCore.awayOrigin(space).absoluteString + "/#/c/\(chat)") else { return }
        let page = HostRecord(id: space, name: host.name, origin: PhoneCore.awayOrigin(space), kind: .away, addedAt: host.addedAt)
        if shown?.id != id || shown?.request.url != url { shown = Shown(id: id, record: page, request: NavigationRequest(hostID: space, url: url)) }
        changed(id)
    }

    /// One at a time for each computer: two messages sent at once go to one chat.
    @ObservationIgnored private var preparing: [UUID: Task<(PhoneCore, Int), Error>] = [:]

    /// The away space's core, open, with its model, its agent's name and the computer it stands in for; and this time away's chat.
    private func prepare(_ id: UUID) async throws -> (PhoneCore, Int) {
        if let running = preparing[id] { return try await running.value }
        let task = Task { try await prepareOnce(id) }
        preparing[id] = task
        defer { preparing[id] = nil }
        return try await task.value
    }

    private func prepareOnce(_ id: UUID) async throws -> (PhoneCore, Int) {
        // Decision 0117 (4d): a tidying at work first: the chat it removes is never written in again, and the message goes to a new one.
        await settle(id)
        guard let host = record(id) else { throw PhoneCoreError.failed("the computer is gone") }
        if Self.keeps, host.away?.importing != nil { throw PhoneCoreError.failed("the away space is still being tidied") }
        let space = host.away?.space ?? UUID(), since = host.away?.since ?? Date()
        update(id) { away in away.space = space; away.since = since }
        let core = awayCore(for: id, space: space)
        try await core.start()
        guard let choice = AwayModel.resolve() else { throw PhoneCoreError.failed("no model") }
        if applied[space] != choice {
            try await AwayModel.apply(choice, to: core)
            applied[space] = choice
        }
        // The computer's agent's name, as its page last said (renamed since, it follows).
        if let agent = record(id)?.away?.agent, !agent.isEmpty { try? await nameAgent(agent, core) }
        if let chat = record(id)?.away?.chat, (try? await core.request("GET", "/api/conversations/\(chat)"))?.0 == 200 { return (core, chat) }
        let (status, data) = try await core.request("POST", "/api/conversations", json: [String: Any]())
        guard (200..<300).contains(status), let chat = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["id"] as? Int else {
            throw PhoneCoreError.failed("HTTP \(status)")
        }
        _ = try await core.request("PATCH", "/api/conversations/\(chat)", json: ["title": title(record(id) ?? host, since: since)])
        update(id) { $0.chat = chat }
        Log.workspace.info("away chat made")
        watch()
        return (core, chat)
    }

    private func tell(_ core: PhoneCore, about host: HostRecord) {
        let away = host.away ?? HostRecord.Away()
        core.setAway(computer: host.name, machine: away.mac == true ? "mac" : "computer", asleep: away.asleep == true, since: away.since ?? Date())
    }

    /// The away agent has the computer's agent's name.
    private func nameAgent(_ name: String, _ core: PhoneCore) async throws {
        let (status, data) = try await core.request("GET", "/api/identity")
        guard status == 200, let agent = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["agent"] as? [String: Any],
              let revision = agent["revision"] as? Int, agent["name"] as? String != name else { return }
        _ = try await core.request("PATCH", "/api/identity", json: ["expectedRevision": revision, "name": name])
    }

    private func title(_ host: HostRecord, since: Date) -> String {
        let day = since.formatted(.dateTime.month(.abbreviated).day())
        guard host.away?.asleep == true else { return String(localized: "While \(host.name) was away · \(day)") }
        return host.away?.mac == false ? String(localized: "While your computer was asleep · \(day)") : String(localized: "While your Mac was asleep · \(day)")
    }

    /// A reminder from an away chat was tapped: its computer's workspace, with the away chat over it where the reminder points. Decision 0117 (4d): a to-do
    /// kept in the space after a return points at itself (its chat went to the computer); the space shows once a tidying at work is done, never while it
    /// waits for a receipt.
    func openReminder(space: UUID, target: String) {
        guard let host = computer(forSpace: space), let url = URL(string: PhoneCore.awayOrigin(space).absoluteString + "/" + target) else { return }
        model.store.select(host.id)
        guard !combining.contains(host.id), !frozen(host.id) else { return }
        if Self.keeps, tidyings[host.id] != nil || host.away?.importing?.phase == .tidying {
            Task { await settle(host.id); showReminder(host.id, space: space, url: url) }
        } else {
            showReminder(host.id, space: space, url: url)
        }
    }

    private func showReminder(_ id: UUID, space: UUID, url: URL) {
        guard let host = record(id), host.away?.space == space, !combining.contains(id), !Self.keeps || host.away?.importing == nil else { return }
        _ = awayCore(for: id, space: space)
        let page = HostRecord(id: space, name: host.name, origin: PhoneCore.awayOrigin(space), kind: .away, addedAt: host.addedAt)
        shown = Shown(id: id, record: page, request: NavigationRequest(hostID: space, url: url))
    }

    /// A computer left or removed: its away space goes with it.
    func forget(_ host: HostRecord) async {
        guard let space = host.away?.space else { return }
        if shown?.id == host.id { shown = nil }
        phases.removeValue(forKey: host.id)
        pages.removeValue(forKey: host.id)
        applied.removeValue(forKey: space)
        await PhoneCore.away(space).delete()
        let data = WebsiteData.store(for: space)
        await data.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        await WebsiteData.remove(space)
    }
}

/// Decision 0085: the model for the away chat, as the app keeps it.
nonisolated enum AwayModel {
    enum Choice: Codable, Equatable { case apple, key(provider: String, model: String?), test(base: String) }
    private static let awayKey = "OXAwayModel", phoneKey = "OXPhoneModelChoice"
    /// Chosen for the away chat (the model sheet opened from a computer's page).
    static var away: Choice? { get { read(awayKey) } set { write(newValue, awayKey) } }
    /// This iPhone's own, as its model sheet last saved it.
    static var thisIPhone: Choice? { get { read(phoneKey) } set { write(newValue, phoneKey) } }

    static func resolve() -> Choice? {
        for choice in [away, thisIPhone].compactMap({ $0 }) where usable(choice) { return choice }
        if AppleModel.state == .available { return .apple }
        return keys().first.map { .key(provider: $0, model: nil) }
    }

    static func usable(_ choice: Choice) -> Bool {
        switch choice {
        case .apple: AppleModel.state == .available
        case .key(let provider, _): keys().contains(provider)
        case .test:
            #if DEBUG
            true
            #else
            false
            #endif
        }
    }

    /// Providers whose key is saved on this iPhone (the cores' Keychain item), in the model sheet's order.
    static func keys() -> [String] {
        let saved = PhoneKeychain.get("credentials").flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: [String: Any]] } ?? [:]
        let ids = saved.filter { $0.value["type"] as? String == "api_key" && !(($0.value["key"] as? String) ?? "").isEmpty }.map(\.key)
        let order = ["anthropic", "openai", "google", "openrouter", "deepseek"]
        return ids.sorted { (order.firstIndex(of: $0) ?? order.count, $0) < (order.firstIndex(of: $1) ?? order.count, $1) }
    }

    /// Saves a key for a provider in the cores' Keychain item (each core reads it there).
    static func saveKey(_ provider: String, _ key: String) {
        var saved = PhoneKeychain.get("credentials").flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] } ?? [:]
        saved[provider] = ["type": "api_key", "key": key]
        if let data = try? JSONSerialization.data(withJSONObject: saved), let text = String(data: data, encoding: .utf8) { PhoneKeychain.set("credentials", text) }
    }

    /// Gives a core the choice, as the model sheet gives This iPhone's.
    static func apply(_ choice: Choice, to core: PhoneCore) async throws {
        switch choice {
        case .apple:
            // No tools: the core runs its turns as plain chat (decision 0082).
            try await put(core, "/api/settings/providers/custom", ["name": String(localized: "Apple's on-device model"), "baseUrl": AppleModel.baseURL, "models": [AppleModel.modelID], "tools": false])
            try await put(core, "/api/settings/default-model", ["provider": "custom", "modelId": AppleModel.modelID])
        case .test(let base):
            try await put(core, "/api/settings/providers/custom", ["name": "Test provider", "baseUrl": base, "models": ["fixture-model"]])
            try await put(core, "/api/settings/default-model", ["provider": "custom", "modelId": "fixture-model"])
        case .key(let provider, let model):
            let (_, data) = try await core.request("GET", "/api/settings")
            let providers = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["providers"] as? [[String: Any]] ?? []
            let models = (providers.first { $0["id"] as? String == provider }?["models"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
            guard let id = model.flatMap({ models.contains($0) ? $0 : nil }) ?? models.first else { throw PhoneCoreError.failed("no model for \(provider)") }
            try await put(core, "/api/settings/default-model", ["provider": provider, "modelId": id])
        }
    }

    private static func put(_ core: PhoneCore, _ path: String, _ json: [String: Any]) async throws {
        let (status, _) = try await core.request("PUT", path, json: json)
        guard (200..<300).contains(status) else { throw PhoneCoreError.failed("HTTP \(status)") }
    }

    private static func read(_ key: String) -> Choice? { UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(Choice.self, from: $0) } }
    private static func write(_ value: Choice?, _ key: String) {
        if let value, let data = try? JSONEncoder().encode(value) { UserDefaults.standard.set(data, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) }
    }
}

/// Decision 0085: what a page asks of the away chat. A computer's page: its connection, the switch, a message, the chat, Wait, the offer, a model. The away
/// chat's own page: Wait and ‹.
final class NativeAway: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeAway"
    private let host: HostRecord

    init(host: HostRecord) { self.host = host }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        guard message.frameInfo.isMainFrame, let origin = components.url, host.owns(origin), let body = message.body as? [String: Any],
              let action = body["action"] as? String else { replyHandler(nil, "refused"); return }
        let center = AwayCenter.shared
        if host.kind == .away {
            guard let computer = center.computer(forSpace: host.id) else { replyHandler(nil, "gone"); return }
            switch action {
            case "wait": replyHandler(center.wait(computer.id), nil)
            case "back": replyHandler(center.back(computer.id), nil)
            default: replyHandler(nil, "unknown")
            }
            return
        }
        guard host.kind == .remote, center.record(host.id) != nil else { replyHandler(nil, "refused"); return }
        let id = host.id
        switch action {
        case "report":
            replyHandler(center.report(id, phase: body["phase"] as? String ?? "", cause: body["cause"] as? String, machine: body["machine"] as? String ?? "computer",
                                       agent: body["agent"] as? String ?? "", page: message.webView), nil)
        case "set": replyHandler(center.set(id, on: body["on"] as? Bool == true), nil)
        case "chat":
            let text = (body["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text.count <= 100_000 else { replyHandler(["ok": false], nil); return }
            guard center.taking(id) else { replyHandler(["ok": false, "stopped": true], nil); return }
            Task { let sent = await center.chat(id, text: text); replyHandler(["ok": sent == .sent, "stopped": sent == .stopped], nil) }
        case "open": Task { await center.open(id); replyHandler(center.state(id), nil) }
        case "wait": replyHandler(center.wait(id), nil)
        case "resume": replyHandler(center.resume(id), nil)
        case "dismissOffer": replyHandler(center.dismissOffer(id), nil)
        case "chooseModel": replyHandler(center.chooseModel(id), nil)
        default: replyHandler(nil, "unknown")
        }
    }
}

/// Decision 0085: the away chat over its computer's workspace. Its core starts first (after a relaunch the page's requests need it).
struct AwayChatView: View {
    let shown: AwayCenter.Shown
    @Environment(AppModel.self) private var model
    @State private var failure: String?
    @State private var ready = false

    var body: some View {
        ZStack {
            Color.workspaceBackground.ignoresSafeArea()
            if let failure {
                MessageView(symbol: "exclamationmark.bubble", title: String(localized: "The chat on this iPhone didn't open."), message: failure) {
                    Button(String(localized: "Back")) { AwayCenter.shared.shown = nil }
                        .buttonStyle(PillButtonStyle()).accessibilityIdentifier("away.back")
                }
            } else if ready {
                WorkspaceWebView(host: shown.record, start: shown.request, failed: { failure = $0.localizedDescription })
                    .ignoresSafeArea(edges: model.edgeToEdge ? .all : .bottom)
                    .accessibilityIdentifier("away.web")
            } else {
                ProgressView().accessibilityIdentifier("away.starting")
            }
        }
        .task {
            do { try await AwayCenter.shared.awayCore(for: shown.id, space: shown.record.id).start(); ready = true } catch { failure = error.localizedDescription }
        }
    }
}
