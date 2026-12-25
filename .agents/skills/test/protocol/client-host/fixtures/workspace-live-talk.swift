import Foundation

@main
struct ConversationJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection, action: String
        let chat: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        let parts = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(parts[0]), .value: String(parts[1])])!
        let api = ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        let index = try await client.index(), chat = try await client.chat(input.chat)
        guard let model = chat.summary.model, index.checkedTalk, index.liveTalk == (input.action != "older") else {
            throw WorkspaceClient.Issue.incompatible
        }
        func begin(live: Bool) async throws -> WorkspaceClient.TalkTurn {
            try await client.startTalk(in: input.chat, model: model, task: chat.queueTarget,
                                       activity: chat.busy ? nil : chat.summary.lastActivity, live: live)
        }
        typealias Phrase = WorkspaceClient.LivePhrase
        if input.action == "older" {
            do {
                _ = try await begin(live: true)
                preconditionFailure("An earlier Host cannot accept continuous speech")
            } catch WorkspaceClient.Issue.incompatible {}
            let original = try await begin(live: false)
            let cancelled = try await client.withdrawTalk(original)
            precondition(cancelled.state == .cancelled && original.live != true)
            return
        }
        let words = chat.busy ? "Use the morning train." : "Show me the route."
        guard case .clear(let phrase) = Phrase.assess(words, final: true, confidence: 0.94, overlap: false, echo: nil) else {
            throw WorkspaceClient.Issue.incompatible
        }
        if input.action == "idle" {
            for (text, final, confidence, overlap, echo) in [
                (words, false, 1.0, false, nil as String?), (words, true, 0.89, false, nil),
                (words, true, Double.nan, false, nil), (words, true, 1.0, true, nil),
                ("Yes, approve it", true, 1.0, false, nil), ("好，解锁", true, 1.0, false, nil),
                ("My passcode is private", true, 1.0, false, nil), ("The route", true, 1.0, false, words),
                (String(repeating: "🚆", count: 2001), true, 1.0, false, nil)
            ] {
                guard case .review = Phrase.assess(text, final: final, confidence: confidence, overlap: overlap, echo: echo)
                else { throw WorkspaceClient.Issue.replaced }
            }
            guard case .silence = Phrase.assess("SHOW ME THE ROUTE", final: true, confidence: 1, overlap: false, echo: words)
            else { throw WorkspaceClient.Issue.replaced }
            let reviewed = try await begin(live: false)
            do {
                _ = try await client.sendLiveTalk(phrase, turn: reviewed)
                preconditionFailure("Used a reviewed turn for live input")
            } catch WorkspaceClient.Issue.incompatible {}
            _ = try await client.withdrawTalk(reviewed)
        }
        let turn = try await begin(live: true)
        guard turn.live == true, turn.state == .ready, turn.checkedFor == chat.queueTarget else { throw WorkspaceClient.Issue.route }
        if input.action == "stop" {
            try await client.stopLiveTalk(turn)
            return
        }
        do {
            _ = try await client.sendTalk("Reviewed text", turn: turn)
            preconditionFailure("Used a live turn for an ordinary Send")
        } catch WorkspaceClient.Issue.incompatible {}
        if input.action == "idle" {
            do {
                _ = try await client.sendLiveTalk(phrase, turn: turn)
                preconditionFailure("Expected an interrupted receipt")
            } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            do {
                _ = try await client.checkTalk(turn)
                preconditionFailure("Accepted a changed receipt mode")
            } catch WorkspaceClient.Issue.unconfirmed {}
            let result = try await client.checkTalk(turn)
            precondition(result.state == .sent && result.chat == input.chat)
        } else {
            let held = try await client.sendLiveTalk(phrase, turn: turn)
            guard held.state == .waiting else { throw WorkspaceClient.Issue.unconfirmed }
            let result = try await client.withdrawTalk(held)
            precondition(result.state == .cancelled)
        }
    }
}
