import Foundation

@MainActor
final class ControlledConversation: WorkspaceConversation.Audio {
    var listener: ((WorkspaceConversation.Event) -> Void)?
    var heard: [String] = []
    var playing = false
    var interruptOnStart = false
    var starts = 0

    func listen(_ receive: @escaping (WorkspaceConversation.Event) -> Void) async throws {
        precondition(listener == nil)
        starts += 1
        listener = receive
        if interruptOnStart { receive(.interrupted) }
    }

    func speak(_ text: String) {
        heard.append(text)
        playing = true
    }

    func say(_ text: String, ended: Bool = true) throws {
        guard let listener else { throw WorkspaceClient.Issue.checkUnavailable }
        listener(.began)
        listener(.words(text, final: true, confidence: 0.98))
        if ended { listener(.ended) }
    }

    func until(_ ready: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(7)
        while !ready() {
            guard ContinuousClock.now < deadline else { throw WorkspaceClient.Issue.checkUnavailable }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    func interrupt() { playing = false }
    func stop() { listener = nil; interrupt() }
}
