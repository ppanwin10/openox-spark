import Foundation
import Observation

@Observable final class WorkspaceConnectorFlow {
    typealias Connector = WorkspaceClient.Connector
    typealias Progress = WorkspaceClient.ConnectorProgress

    enum Stage {
        case loading, unreadable(String), details(String?), use, review, disconnect, working
        case credentials([Progress.Field]), website(UUID), accounts([Progress.Account]), authorization(Progress.Authorization), consent(URL)
        case unverified(String?), ended(cancelled: Bool, String?), recorded
    }

    let listing: Connector.Listing
    private(set) var stage = Stage.loading
    private(set) var connector: Connector?
    private let client: WorkspaceClient
    private let session: WorkspaceSession
    private let changed: () -> Void
    private var settingUp: Bool
    private var request: UUID?
    private var turn = 0
    private var work: Task<Void, Never>?
    private var watch: Task<Void, Never>?

    init(_ listing: Connector.Listing, setup: Bool, client: WorkspaceClient, session: WorkspaceSession, changed: @escaping () -> Void) {
        self.listing = listing
        self.client = client
        self.session = session
        self.changed = changed
        settingUp = setup
    }

    private var ui: WorkspaceStrings { session.ui }

    func open() {
        load { [listing] in $0.unchanged(revision: listing.revision, state: listing.status.state) }
    }

    func connect() {
        guard let connector else { return }
        settingUp = true
        load { $0.unchanged(since: connector) }
    }

    func reread() {
        guard work == nil else { return }
        switch stage {
        case .details(let message):
            perform(stage, then: { [self] value in
                if value.id == listing.id { connector = value }
                stage = .details(message)
            }, failed: { _ in }) { [client, listing] in try await client.connector(listing.domain) }
        case .website, .accounts, .authorization, .unverified: if let request { follow(request) }
        default: break
        }
    }

    func show(_ next: Stage) {
        guard connector != nil else { return }
        stage = next
    }

    func changeUse() {
        guard let connector else { return }
        perform(.working, then: { [self] value in
            self.connector = value
            stage = .details(nil)
            changed()
        }, failed: { [self] in
            settingUp = false
            stage = .unreadable(ui.error($0))
        }) { [client] in try await client.setConnector(connector, enabled: connector.paused) }
    }

    func begin(_ operation: WorkspaceClient.ConnectorOperation, action: String? = nil) {
        guard let connector else { return }
        let id = UUID()
        request = id
        perform(.working, then: receive, failed: unverified) { [client] in
            try await client.beginConnector(operation, on: connector, request: id, action: action)
        }
    }

    func advance(_ step: WorkspaceClient.ConnectorStep) {
        guard let request else { return }
        perform(.working, then: receive, failed: unverified) { [client] in try await client.stepConnector(request, step) }
    }

    func read() {
        guard let request else { return }
        perform(stage, then: receive, failed: unverified) { [client] in try await client.connectorProgress(request) }
    }

    func cancel() {
        guard let request else { stop(); stage = .details(nil); return }
        perform(stage, then: { [self] result in
            if result.state == "completed" { receive(result); return }
            self.request = nil
            stage = .details(ui("The pending flow was cancelled. This does not undo operations already completed remotely."))
        }, failed: unverified) { [client] in try await client.cancelConnector(request) }
    }

    func retry() {
        let abandoned = request
        request = nil
        settingUp = true
        perform(stage, then: { [self] in load { _ in true } }, failed: unverified) { [client] in
            if let abandoned { _ = try? await client.cancelConnector(abandoned) }
        }
    }

    func back() -> Bool {
        let inside = switch stage {
        case .loading, .unreadable, .details: false
        default: connector != nil
        }
        leave()
        if inside { stage = .details(nil) }
        return inside
    }

    func forget() {
        stop()
        request = nil
    }

    func leave() {
        stop()
        guard let request else { return }
        self.request = nil
        Task { [client] in _ = try? await client.cancelConnector(request) }
    }

    private func load(_ unchanged: @escaping (Connector) -> Bool) {
        perform(.loading, then: { [self] value in
            guard value.id == listing.id else { stage = .unreadable(ui.error(WorkspaceClient.Issue.replaced)); return }
            connector = value
            stage = settingUp && unchanged(value) && value.canSetUp ? .review : .details(nil)
            settingUp = false
        }, failed: { [self] in stage = .unreadable(ui.error($0)) }) { [client, listing] in try await client.connector(listing.domain) }
    }

    private func perform<Value>(_ waiting: Stage, then: @escaping (Value) -> Void, failed: @escaping (any Error) -> Void,
                                _ action: @escaping () async throws -> Value) {
        stop()
        stage = waiting
        let mine = turn
        work = Task {
            do {
                let value = try await action()
                guard mine == turn else { return }
                work = nil
                guard session.uses(client) else { stage = .unreadable(ui.error(WorkspaceClient.Issue.replaced)); return }
                then(value)
            } catch {
                guard mine == turn else { return }
                work = nil
                session.accessFailed(error, from: client)
                failed(error)
            }
        }
    }

    private func stop() {
        turn += 1
        work?.cancel()
        watch?.cancel()
        work = nil
        watch = nil
    }

    private func unverified(_ error: any Error) { stage = .unverified(ui.error(error)) }

    private func receive(_ result: Progress) {
        let invalid = ui("Original connector metadata is unavailable or invalid. No successful or empty result is claimed.")
        guard let request, result.requestId == request.uuidString.lowercased() else { stage = .unverified(invalid); return }
        switch result.state {
        case "completed":
            guard let value = result.connector, value.id == listing.id else { stage = .recorded; return }
            self.request = nil
            connector = value
            stage = .details(result.local == "disconnected" ? disconnected(result.revocation) : nil)
            changed()
        case "credentials":
            let fields = result.fields ?? []
            let known = (1...3).contains(fields.count) && fields.allSatisfy { ["apiKey", "token", "username", "password"].contains($0.name) }
            stage = known ? .credentials(fields) : .unverified(invalid)
        case "web": stage = result.page.map { .website($0.id) } ?? .unverified(invalid)
        case "chooseSession": stage = result.sessions.map { .accounts($0) } ?? .unverified(invalid)
        case "oauthPreview": stage = result.authorization.map { .authorization($0) } ?? .unverified(invalid)
        case "oauthWaiting":
            guard let url = result.consent else { stage = .unverified(invalid); return }
            stage = .consent(url)
            follow(request)
        case "preparing", "authorizing", "committing", "ownerConfirmation", "exchanging", "verifying", "disconnecting":
            stage = .unverified(nil)
            follow(request)
        case "cancelled", "failed": stage = .ended(cancelled: result.state == "cancelled", result.error)
        default: stage = .unverified(result.error)
        }
    }

    private func follow(_ request: UUID) {
        let mine = turn
        watch?.cancel()
        watch = Task {
            while mine == turn {
                do {
                    try await Task.sleep(for: .seconds(1))
                    let result = try await client.connectorProgress(request)
                    guard mine == turn else { return }
                    if result.state == "ownerConfirmation" { advance(.callback); return }
                    if result.settled { receive(result); return }
                } catch {
                    guard mine == turn, !Task.isCancelled else { return }
                    session.accessFailed(error, from: client)
                    unverified(error)
                    return
                }
            }
        }
    }

    private func disconnected(_ revocation: String?) -> String {
        let remote = switch revocation {
        case "revoked": ui("The server’s revocation endpoint accepted the request. This does not erase third-party account data.")
        case "failed": ui("Remote token revocation failed. Local access is blocked; review the provider’s account settings.")
        case "unknown": ui("Remote token revocation is unknown and will not be replayed automatically.")
        default: ui("Remote account sign-out/revocation may be unsupported. Local disconnect does not claim a remote logout.")
        }
        return ui("Local connection is disconnected.") + " " + remote
    }
}
