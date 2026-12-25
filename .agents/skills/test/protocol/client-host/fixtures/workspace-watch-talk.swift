import Foundation

@main
struct WatchTalkJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection, words, queued: String
        let chat: Int
        let live: Bool
        let foreground: Bool
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let file = URL(fileURLWithPath: input.queued)
        guard HostAddress.isLoopback(input.origin), file.lastPathComponent == "queued",
              file.deletingLastPathComponent().lastPathComponent.hasPrefix("native-watch-talk-") else { throw HostProbeError.wrongHost }
        let parts = input.cookie.split(separator: "=", maxSplits: 1)
        let session = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(parts[0]), .value: String(parts[1])])!
        let api = ComputerAPI(origin: input.origin, cookies: [session], caFingerprint: nil)
        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        var target: WorkspaceScreenClient.WatchTalk?
        var read = false
        try await client.screen.watch(phone: true) { event in
            if case .status(let status) = event {
                guard !status.locked, status.control == false else { throw WorkspaceClient.Issue.replaced }
                target = status.talkTarget
            }
            guard case .frame = event, let target else { return true }
            let chat = try await client.watchedChat(target)
            guard chat.summary.id == input.chat, let model = chat.summary.model else { throw WorkspaceClient.Issue.route }
            let first = try await client.startTalk(in: input.chat, model: model, task: target.task, activity: nil, viewer: target.viewer)
            let withdrawn = try await client.withdrawTalk(first)
            precondition(withdrawn.state == .cancelled)
            if input.foreground {
                let audio = ControlledConversation()
                let original = WorkspaceConversation.Target(watch: target, model: model)
                let call = WorkspaceConversation(client: client, target: original, audio: audio, fallback: "Read in chat.",
                    displayed: { original }, received: { read = $0.state == .read && $0.watched == true && $0.checkedFor == target.task })
                defer { call.end() }
                call.start()
                try await audio.until { call.phase == .listening }
                precondition(!call.canStop)
                call.stopTask()
                try audio.say(input.words)
                try await audio.until { call.canWithdraw }
                precondition(!call.canStop && audio.listener == nil)
                try Data().write(to: file, options: .withoutOverwriting)
                try await audio.until { read }
                precondition(audio.heard.isEmpty)
                return false
            }
            let turn = try await client.startTalk(in: input.chat, model: model, task: target.task, activity: nil, viewer: target.viewer, live: input.live)
            let waiting: WorkspaceClient.TalkTurn
            if input.live {
                guard turn.live == true, turn.watched == true,
                      case .clear(let phrase) = WorkspaceClient.LivePhrase.assess(input.words, final: true, confidence: 0.99, overlap: false, echo: nil)
                else { throw WorkspaceClient.Issue.incompatible }
                do {
                    try await client.stopLiveTalk(turn)
                    preconditionFailure("Watch-only Talk attempted to stop the task")
                } catch WorkspaceClient.Issue.incompatible {}
                waiting = try await client.sendLiveTalk(phrase, turn: turn)
            } else {
                waiting = try await client.sendTalk(input.words, turn: turn)
            }
            precondition(waiting.state == .waiting && waiting.chat == input.chat && waiting.checkedFor == target.task)
            try Data().write(to: file, options: .withoutOverwriting)
            let deadline = ContinuousClock.now + .seconds(16)
            while ContinuousClock.now < deadline {
                let result = try await client.checkTalk(turn)
                if result.state == .read { read = true; break }
                guard result.state == .waiting || result.state == .sending else { throw WorkspaceClient.Issue.unconfirmed }
                try await Task.sleep(for: .milliseconds(100))
            }
            return false
        }
        guard read else { throw WorkspaceClient.Issue.unconfirmed }
        print("read")
    }
}
