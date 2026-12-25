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
        if input.action == "conversation" || input.action == "interruption" {
            try await conversation(client, chat: chat, interrupt: input.action == "interruption")
            return
        }
        if input.action.hasPrefix("call-") {
            do { try await checkCall(client, chat: chat, action: input.action) }
            catch { print("Failed \(input.action): \(error)"); exit(1) }
            return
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

    @MainActor
    static func conversation(_ client: WorkspaceClient, chat: WorkspaceClient.Chat, interrupt: Bool) async throws {
        let audio = ControlledConversation()
        var visible = true, shown = chat, accepted = 0
        guard let target = WorkspaceConversation.Target(chat) else { throw WorkspaceClient.Issue.route }
        let call = WorkspaceConversation(client: client, target: target, audio: audio, fallback: "Read the result in chat.",
            displayed: { visible ? WorkspaceConversation.Target(shown) : nil }, received: { _ in accepted += 1 })
        let until = audio.until
        precondition(audio.listener == nil)
        call.start()
        try await until { call.phase == .listening }
        let first = audio.listener!
        first(.began)
        first(.words("Not finished", final: false, confidence: 1))
        first(.ended)
        if interrupt {
            visible = false
            first(.words("Too late.", final: true, confidence: 1))
            try await until { audio.listener == nil }
            visible = true
            try await Task.sleep(for: .milliseconds(1100))
            precondition(audio.listener == nil && accepted == 0 && !audio.playing)
            call.end()
            return
        }
        try await Task.sleep(for: .milliseconds(1010))
        precondition(accepted == 0 && call.words == "Not finished")
        call.mute()
        try await until { call.phase == .muted }
        precondition(audio.listener == nil && call.words.isEmpty)
        first(.words("Late result.", final: true, confidence: 1))
        call.unmute()
        try await until { call.phase == .listening }
        let active = audio.listener!
        first(.began)
        first(.words("Earlier capture.", final: true, confidence: 1))
        first(.ended)
        active(.began)
        active(.words("What time", final: false, confidence: 1))
        active(.ended)
        try await Task.sleep(for: .milliseconds(330))
        active(.began)
        active(.words("What time is the train?", final: true, confidence: 0.96))
        active(.ended)
        try await until { accepted == 1 }
        let deadline = ContinuousClock.now + .seconds(5)
        repeat {
            guard ContinuousClock.now < deadline else { throw WorkspaceClient.Issue.checkUnavailable }
            try await Task.sleep(for: .milliseconds(60))
            shown = try await client.chat(chat.summary.id)
        } while shown.busy || shown.blocks.isEmpty
        try await until { call.phase == .listening && audio.playing }
        precondition(audio.heard == ["Answer 1"])
        let fresh = audio.listener!
        fresh(.began)
        precondition(!audio.playing)
        fresh(.words("Answer 1", final: true, confidence: 1))
        fresh(.ended)
        try await until { call.phase == .listening && call.words.isEmpty }
        let last = audio.listener!
        last(.began)
        last(.began)
        last(.words("Check the route.", final: true, confidence: 1))
        last(.ended)
        try await until { call.phase == .review }
        precondition(call.words == "Check the route." && accepted == 1 && audio.listener == nil)
        call.end()
        last(.words("Do not send.", final: true, confidence: 1))
        precondition(!audio.playing && audio.listener == nil && accepted == 1)
    }

    @MainActor
    static func checkCall(_ client: WorkspaceClient, chat: WorkspaceClient.Chat, action: String) async throws {
        guard let target = WorkspaceConversation.Target(chat) else { throw WorkspaceClient.Issue.route }
        let audio = ControlledConversation()
        var shown = chat, delivered = 0
        let call = WorkspaceConversation(client: client, target: target, audio: audio, fallback: "Read in chat.",
            displayed: { WorkspaceConversation.Target(shown) }, received: { _ in delivered += 1 })
        defer { call.end() }
        audio.interruptOnStart = action == "call-prepare"
        call.start()
        try await audio.until { call.phase != .preparing }
        if audio.interruptOnStart {
            guard call.phase == .unavailable, audio.listener == nil else { throw WorkspaceClient.Issue.replaced }
            return
        }
        guard call.phase == .listening else { throw WorkspaceClient.Issue.checkUnavailable }
        if action == "call-stop" {
            guard call.canStop else { throw WorkspaceClient.Issue.route }
            call.stopTask()
            try await audio.until { call.phase == .stopped }
            guard audio.listener == nil, delivered == 0 else { throw WorkspaceClient.Issue.unconfirmed }
            return
        }
        let text = "Find the park."
        try audio.say(action == "call-spaces" ? "  \(text) " : text, ended: action != "call-boundary")
        switch action {
        case "call-boundary":
            try await audio.until { call.phase == .review }
            guard call.words == text, audio.listener == nil, delivered == 0 else { throw WorkspaceClient.Issue.unconfirmed }
        case "call-lost":
            try await audio.until { call.phase == .unknown }
            guard delivered == 0, audio.listener == nil else { throw WorkspaceClient.Issue.unconfirmed }
            call.checkDelivery()
            try await audio.until { call.phase == .delivered }
            guard delivered == 1, audio.starts == 1, audio.listener == nil else { throw WorkspaceClient.Issue.unconfirmed }
        case "call-pending":
            try await audio.until { call.canWithdraw }
            call.interrupt()
            guard call.phase == .unknown, audio.listener == nil else { throw WorkspaceClient.Issue.unconfirmed }
            call.checkDelivery()
            try await audio.until { call.canWithdraw }
            call.withdraw()
            try await audio.until { call.phase == .withdrawn }
            guard delivered == 0 && audio.starts == 1 else { throw WorkspaceClient.Issue.unconfirmed }
        default:
            try await audio.until { delivered == 1 }
            let deadline = ContinuousClock.now + .seconds(7)
            repeat {
                guard ContinuousClock.now < deadline else { throw WorkspaceClient.Issue.checkUnavailable }
                shown = try await client.chat(chat.summary.id)
                try await Task.sleep(for: .milliseconds(60))
            } while shown.busy || shown.blocks.isEmpty
            if action == "call-replaced" {
                try await audio.until { call.phase == .changed }
                guard audio.heard.isEmpty && audio.starts == 1 else { throw WorkspaceClient.Issue.replaced }
                return
            }
            try await audio.until { audio.playing || call.phase == .changed || call.phase == .delivered }
            guard let answer = WorkspaceConversation.Target(shown)?.answer,
                  call.phase == .listening, audio.heard == [answer] else { throw WorkspaceClient.Issue.replaced }
            if action == "call-echo" {
                try await Task.sleep(for: .milliseconds(8100))
                try audio.say(answer)
                guard !audio.playing else { throw WorkspaceClient.Issue.replaced }
                try await audio.until { call.phase == .listening && call.words.isEmpty || delivered > 1 }
                guard delivered == 1 && audio.starts == 3 else { throw WorkspaceClient.Issue.unconfirmed }
            }
        }
    }
}
