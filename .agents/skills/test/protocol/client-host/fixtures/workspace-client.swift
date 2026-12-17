import Foundation

@main
struct WorkspaceJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie: String
        let peer: String
        let connection: String
        let side: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        func paired(_ value: String) -> ComputerAPI {
            let pair = value.split(separator: "=", maxSplits: 1)
            let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
            return ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
        }
        let api = paired(input.cookie)
        let peer = try await WorkspaceClient.connect(paired(input.peer), expectedConnection: input.connection)
        do {
            _ = try await WorkspaceClient.connect(api, expectedConnection: UUID().uuidString)
            preconditionFailure("Accepted another computer")
        } catch HostProbeError.wrongHost {}
        do {
            _ = try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [], caFingerprint: nil), expectedConnection: input.connection)
            preconditionFailure("Opened without a pairing")
        } catch WorkspaceClient.Issue.notPaired {}

        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        let initial = try await client.index()
        precondition(initial.main == nil && initial.chats.map(\.id) == [input.side])
        let original = try await client.chat(input.side)
        precondition(original.blocks.compactMap(\.message) == ["Existing side chat", "Answer 1"])
        let order = initial.order.moving("connectors", toTabs: true, at: 1)
        try await client.save(order, replacing: initial.order)
        let reopened = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        let saved = try await reopened.index()
        precondition(saved.order == order)
        do {
            try await client.save(initial.order.moving("ideas", toTabs: true, at: 0), replacing: initial.order)
            preconditionFailure("Overwrote another client's move")
        } catch WorkspaceClient.Issue.orderChanged {}

        guard let route = initial.defaultModel else { throw WorkspaceClient.Issue.route }
        let id = try await client.reserve(main: true, model: route)
        let wrong = WorkspaceClient.Model(provider: route.provider, modelId: route.modelId, connectionId: UUID().uuidString, thinkingLevel: route.thinkingLevel)
        do {
            try await client.send("Wrong route", to: input.side, model: wrong, requestID: UUID())
            preconditionFailure("Sent through a different account")
        } catch let error as ComputerAPI.Failure where error.status == 409 && error.code == "model_route_changed" {}
        let request = UUID()
        try await client.send("Morning note", to: id, model: route, requestID: request)
        try await client.receipt(for: request, in: id)
        try await client.send("Morning note", to: id, model: route, requestID: request)
        var chat = try await client.chat(id)
        for _ in 0..<100 where chat.busy {
            try await Task.sleep(for: .milliseconds(50))
            chat = try await client.chat(id)
        }
        precondition(!chat.busy && chat.summary.id == id && chat.summary.model == route)
        precondition(chat.blocks.compactMap(\.message) == ["Morning note", "Answer 2"])
        try await client.markRead(id)
        let searchID = UUID()
        let matches = try await client.search("existing side", request: searchID)
        guard let hit = matches.items.first(where: { $0.kind == "message" }) else { throw WorkspaceClient.Issue.incompatible }
        let target = try await client.searchTarget(hit.id)
        precondition(target.conversationId == input.side && target.source != nil)
        try await client.releaseSearch(searchID)
        do {
            _ = try await client.searchTarget(hit.id)
            preconditionFailure("Expired search result still opens")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        let goals = try await client.collection(.goals)
        precondition(goals.rows.contains { $0.title == "Museum visit" && $0.body.contains("Plan the afternoon") })
        let connectors = try await client.collection(.connectors)
        precondition(connectors.rows.contains { $0.title == "GitHub" })
        let skills = try await client.collection(.skills)
        precondition(skills.rows.contains { $0.title == "review-notes" && $0.enabled == true })
        let instructions = try await client.skillInstructions("review-notes")
        precondition(instructions.contains("original text"))
        try await client.setSkill("review-notes", enabled: false)
        for page in [WorkspaceClient.Page.feed, .ideas, .library, .documents, .images, .videos, .podcasts, .system] {
            _ = try await client.collection(page)
        }
        let engine = try await client.voiceEngine(in: id)
        precondition(engine == "auto")
        precondition(saved.automaticHelp == true)
        let event = try await client.events()
        var updates = event.makeAsyncIterator()
        let opening = try await updates.next()
        precondition(opening?.name == "ready")
        try await reopened.setAutomaticHelp(false)
        var changed = false
        for _ in 0..<8 {
            if try await updates.next()?.name == "settings" { changed = true; break }
        }
        precondition(changed)
        let paused = try await client.automaticHelp()
        precondition(paused == false)
        try await client.send("Create a skill to check a list", to: id, model: route, requestID: UUID())
        for _ in 0..<80 {
            chat = try await client.chat(id)
            if chat.pendingPrompt != nil || !chat.busy { break }
            try await Task.sleep(for: .milliseconds(60))
        }
        guard let prompt = chat.pendingPrompt, let details = chat.approval?.procedure else { throw WorkspaceClient.Issue.incompatible }
        precondition(details.name == "verify-list" && details.instructions == "1. Read the original list.\n2. Verify each item.")
        let decisions = try await client.events()
        var changes = decisions.makeAsyncIterator()
        let ready = try await changes.next()
        precondition(ready?.name == "ready")
        try await peer.answer(prompt, in: id, approve: true)
        for _ in 0..<32 {
            guard let update = try await changes.next() else { throw WorkspaceClient.Issue.incompatible }
            guard update.conversationID == id else { continue }
            chat = try await client.chat(id)
            if !chat.busy { break }
        }
        precondition(!chat.busy && chat.pendingPrompt == nil)
        guard let savedNote = chat.blocks.compactMap(\.learned).last, savedNote.name == details.name else { throw WorkspaceClient.Issue.incompatible }
        try await client.undoSkill(savedNote.entry, in: id)
        _ = try await peer.write("PATCH", "conversations/\(input.side)", ["title": "Sunday by the lake"]) as WorkspaceClient.Summary
        var renamed = false
        for _ in 0..<32 {
            guard let update = try await changes.next() else { throw WorkspaceClient.Issue.incompatible }
            guard update.conversationID == input.side else { continue }
            let rows = try await client.chatList()
            renamed = rows.contains { $0.id == input.side && $0.title == "Sunday by the lake" }
            if renamed { break }
        }
        precondition(renamed)
        try await client.markRead(id)
        for tab in WorkspaceClient.Tab.allCases { _ = try await client.panel(tab) }
        print(id)
    }
}
