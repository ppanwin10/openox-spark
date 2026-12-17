import Foundation
import Observation

@Observable
final class WorkspaceSession {
    enum Selection: Hashable { case main, new, side(Int) }
    enum Delivery { case check(UUID), retry(UUID) }
    private struct Draft {
        var text: String
        let model: WorkspaceClient.Model?
        var delivery: Delivery?
    }

    let host: HostRecord
    private(set) var client: WorkspaceClient?
    private(set) var index: WorkspaceClient.Index?
    private(set) var selection = Selection.main
    private(set) var chat: WorkspaceClient.Chat?
    private(set) var sending = false
    private(set) var saving = false
    private(set) var loading = false
    private(set) var expired = false
    private var drafts: [Selection: Draft] = [:]
    private(set) var chatRequest = 0
    var reload = 0
    var problem: String?
    var chatProblem: String?
    var notice: String?

    init(host: HostRecord) { self.host = host }

    func matches(_ other: HostRecord) -> Bool {
        host.id == other.id && host.origin == other.origin && host.kind == other.kind &&
            host.caFingerprint == other.caFingerprint && host.connectionID == other.connectionID
    }
    private var current: Bool {
        let app = AppModel.shared
        return app.preview === self && app.previewHost.map(matches) == true
    }
    var chatID: Int? {
        switch selection {
        case .main: index?.main
        case .side(let id): id
        case .new: nil
        }
    }
    var title: String {
        switch selection {
        case .main: return String(localized: "Main chat")
        case .new: return String(localized: "New chat")
        case .side(let id):
            if let title = index?.chats.first(where: { $0.id == id })?.title, !title.isEmpty { return title }
            return String(localized: "New chat")
        }
    }
    var fullPath: String { chatID.map { "c/\($0)" } ?? (selection == .main ? "main" : "side") }
    private var route: WorkspaceClient.Model? { chatID == nil ? index?.defaultModel : chat?.summary.model }
    var text: String {
        get { drafts[selection]?.text ?? "" }
        set {
            guard !sending, delivery == nil else { return }
            if newValue.isEmpty { drafts[selection] = nil }
            else if drafts[selection] != nil { drafts[selection]?.text = newValue }
            else { drafts[selection] = Draft(text: newValue, model: route) }
        }
    }
    var delivery: Delivery? { drafts[selection]?.delivery }
    var routeReady: Bool {
        index?.canSend == true && route?.pinned == true && (drafts[selection] == nil || drafts[selection]?.model == route)
    }
    var canSend: Bool {
        guard !sending, !loading, problem == nil, chatProblem == nil else { return false }
        if case .check = delivery { return true }
        return routeReady && chat?.busy != true && chat?.needsAttention != true && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func select(_ next: Selection) {
        guard !sending else { return }
        selection = next
        chat = nil
        chatProblem = nil
        notice = nil
        chatRequest += 1
    }

    func connect() async {
        guard current, !sending, !saving, !expired else { return }
        loading = true
        defer { loading = false }
        do {
            let api = await ComputerAPI.of(host)
            let next = try await WorkspaceClient.connect(api, expectedConnection: client?.connection ?? host.connectionID)
            if let client, next.epoch != client.epoch { throw WorkspaceClient.Issue.replaced }
            let snapshot = try await next.index()
            guard !Task.isCancelled, current else { return }
            if let main = index?.main, main != snapshot.main { throw WorkspaceClient.Issue.replaced }
            client = next
            index = snapshot
            problem = nil
            chatRequest += 1
        } catch {
            guard !Task.isCancelled, current else { return }
            fail(error)
        }
    }

    private func fail(_ error: any Error) {
        let status = (error as? ComputerAPI.Failure)?.status
        switch error {
        case HostProbeError.certificate, HostProbeError.incompatible, HostProbeError.wrongHost,
             WorkspaceClient.Issue.notPaired, WorkspaceClient.Issue.replaced:
            expired = true
        default: expired = status == 401 || status == 403
        }
        if expired {
            drafts.removeAll()
            client = nil
        }
        problem = error.localizedDescription
        index = nil
        chat = nil
    }

    func readChat() async {
        guard let client, let id = chatID else { chat = nil; return }
        let request = chatRequest
        do {
            while current && request == chatRequest {
                let result = try await client.chat(id)
                guard current, request == chatRequest, !Task.isCancelled else { return }
                chat = result
                chatProblem = nil
                if let row = index?.chats.firstIndex(where: { $0.id == id }) {
                    index?.chats[row] = result.summary
                } else if selection != .main {
                    index?.chats.insert(result.summary, at: 0)
                }
                guard result.busy, !result.needsAttention else { break }
                try await Task.sleep(for: .milliseconds(850))
            }
        } catch {
            guard current, request == chatRequest, !Task.isCancelled else { return }
            if let failure = error as? ComputerAPI.Failure, [401, 403].contains(failure.status) { fail(error); return }
            chatProblem = error.localizedDescription
            chat = nil
        }
    }

    func submit() async {
        guard current, canSend, let client, let draft = drafts[selection], let model = draft.model else { return }
        sending = true
        notice = nil
        defer { sending = false; chatRequest += 1 }
        do {
            let id: Int
            if let chatID { id = chatID }
            else {
                id = try await client.reserve(main: selection == .main, model: model)
                guard current else { return }
                if selection == .main { index?.main = id }
                else {
                    drafts[.new] = nil
                    selection = .side(id)
                    drafts[selection] = draft
                }
            }
            if case .check(let request) = draft.delivery {
                do { try await client.receipt(for: request, in: id) }
                catch let error as ComputerAPI.Failure where error.status == 404 {
                    drafts[selection]?.delivery = .retry(request)
                    throw WorkspaceClient.Issue.unconfirmed
                }
            } else {
                let request: UUID
                if case .retry(let previous) = draft.delivery { request = previous } else { request = UUID() }
                drafts[selection]?.delivery = .check(request)
                do { try await client.send(draft.text, to: id, model: model, requestID: request) }
                catch let error as ComputerAPI.Failure where (400..<500).contains(error.status) && error.status != 408 {
                    drafts[selection]?.delivery = draft.delivery
                    throw error
                }
            }
            drafts[selection] = nil
        } catch {
            if let failure = error as? ComputerAPI.Failure, [401, 403].contains(failure.status) { fail(error); return }
            notice = error.localizedDescription
        }
    }

    func move(_ next: WorkspaceClient.Order) {
        guard let client, let previous = index?.order, current, !saving, !loading, previous != next else { return }
        index?.order = next
        saving = true
        Task {
            defer { saving = false }
            do { try await client.save(next, replacing: previous) }
            catch {
                guard current else { return }
                index?.order = previous
                notice = error.localizedDescription
                reload += 1
            }
        }
    }

    func openFull(_ path: String) {
        guard current, let url = URL(string: host.home.absoluteString + "#/" + path), host.owns(url) else {
            notice = String(localized: "Use the full workspace for this Host.")
            return
        }
        let app = AppModel.shared
        app.open(url, in: host)
        #if os(macOS)
        app.showMainWindow?()
        #else
        app.sheet = nil
        #endif
    }
}
