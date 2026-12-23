import Foundation

@main struct SideChatJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection: String
        let id, other: Int
        let rerun: Bool?
        let skill: Bool?
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        func paired(_ value: String) async throws -> WorkspaceClient {
            let pair = value.split(separator: "=", maxSplits: 1)
            guard pair.count == 2, let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/",
                .name: String(pair[0]), .value: String(pair[1])]) else { throw HostProbeError.wrongHost }
            return try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                     expectedConnection: input.connection)
        }
        let first = try await paired(input.cookie)
        let second = try await paired(input.peer)
        if input.skill == true {
            for client in [first, second] {
                let chat = try await client.chat(input.id)
                guard let request = chat.requests.first?.header, let plain = chat.requests.last?.header,
                      request.kind.skill?.name == "tidy", request.kind.files == ["conversations/\(input.id)/Walk.txt"],
                      let item = chat.pressedMessage(for: request, replyText: ""),
                      item.text == "The trail", item.export == item.text, item.rerun == nil,
                      (try await client.source(item.target.ref)).excerpt == item.text,
                      plain.kind.skill?.name == "tidy", plain.kind.skill?.argument == "",
                      chat.pressedMessage(for: plain, replyText: "") == nil,
                      (try await client.skill("tidy")).instructions == "Keep the route notes tidy." else {
                    throw WorkspaceClient.Issue.incompatible
                }
            }
            let reviewed = try await first.chat(input.id)
            guard let reply = reviewed.requests.first?.body.first, let target = reviewed.target(for: reply),
                  let choice = reviewed.rerun(for: target) else { throw WorkspaceClient.Issue.incompatible }
            try await second.setSkill("tidy", enabled: false)
            do {
                _ = try await first.rerun(choice, in: reviewed, text: nil, request: UUID())
                preconditionFailure("A disabled skill ran again")
            } catch let failure as ComputerAPI.Failure {
                guard failure.status == 409,
                      failure.rerunMessage == String(localized: "This skill changed or is unavailable. Check it before trying again.") else {
                    throw failure
                }
            }
            print("Skill argument and refusal verified")
            return
        }
        if input.rerun == true {
            let main = try await first.chat(input.id), side = try await second.chat(input.other)
            guard let answer = main.requests.first?.body.first, let assistant = main.target(for: answer),
                  let question = side.requests.first?.header, let sender = side.target(for: question),
                  let regenerate = main.rerun(for: assistant), let edit = side.rerun(for: sender) else {
                throw WorkspaceClient.Issue.incompatible
            }
            do {
                _ = try await second.rerun(regenerate, in: main, text: nil, request: UUID())
                preconditionFailure("Another device used this review")
            } catch WorkspaceClient.Issue.replaced {}
            let replaced = try await first.rerun(regenerate, in: main, text: nil, request: UUID())
            let edited = try await second.rerun(edit, in: side, text: "Museum on Sunday", request: UUID())
            precondition(replaced.submitted && replaced.main && !replaced.edited && replaced.id != input.id)
            precondition(edited.submitted && !edited.main && edited.edited && edited.id != input.other)
            let rows = try await first.chatList()
            precondition(rows.first { $0.id == edited.id }?.model == side.summary.model)
            precondition(rows.first { $0.id == replaced.id }?.mainChat == true)
            print("Replacements verified")
            return
        }
        func row(_ client: WorkspaceClient, _ id: Int) async throws -> WorkspaceClient.Summary {
            guard let result = try await client.chatList().first(where: { $0.id == id }), result.sideActions != nil else {
                throw WorkspaceClient.Issue.incompatible
            }
            return result
        }
        let a = try await row(first, input.id), b = try await row(second, input.id)
        do {
            try await second.changeSideChat(a, .delete)
            preconditionFailure("Used another device's review")
        } catch WorkspaceClient.Issue.replaced {}
        do {
            try await first.changeSideChat(a, .rename("Pottery · 周四"))
            preconditionFailure("Claimed an interrupted write was confirmed")
        } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
        let renamed = try await row(second, input.id)
        precondition(renamed.title == "Pottery · 周四")
        do {
            try await second.changeSideChat(b, .delete)
            preconditionFailure("Deleted the renamed chat")
        } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
        try await second.changeSideChat(renamed, .pin(true))
        let pinned = try await row(first, input.id)
        precondition(pinned.favorite)
        try await first.changeSideChat(pinned, .archive)
        let original = try await first.chat(input.other)
        guard let answer = original.requests.first?.body.first, let target = original.target(for: answer),
              let choice = original.branch(for: target), original.requests.count == 2 else { throw WorkspaceClient.Issue.incompatible }
        do {
            _ = try await second.branch(choice, in: original)
            preconditionFailure("Branched using another device’s review")
        } catch WorkspaceClient.Issue.replaced {}
        let created = try await first.branch(choice, in: original)
        let copy = try await second.chat(created)
        precondition(copy.requests.count == 1 && copy.requests[0].replyText == "Answer 2")
        precondition(copy.summary.mainChat != true && copy.summary.model == original.summary.model)
        try await second.changeSideChat(row(second, input.other), .delete)
        let remaining = try await first.chatList()
        precondition(remaining.map(\.id) == [created])
        print("Side actions verified")
    }
}
