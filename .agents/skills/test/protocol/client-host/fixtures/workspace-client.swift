import Foundation

@main
struct WorkspaceJourney {
    struct Input: Decodable {
        struct Access: Decodable { let device: String; let changed: Bool; let stale: Bool? }
        let origin: URL
        let cookie: String
        let peer: String
        let connection: String
        let side: Int
        let document: String
        let busy: Int?
        let multipart: Int?
        let access: Access?
        let history: Int?
    }

    static func review(_ access: Input.Access, from client: WorkspaceClient, peer: WorkspaceClient) async throws {
        let phone = try await client.deviceList(), mac = try await peer.deviceList()
        precondition(phone.current == client.device && mac.current == peer.device && phone.current != mac.current)
        precondition(phone.devices.map(\.id) == mac.devices.map(\.id))
        precondition(phone.devices.first?.kind == .local && phone.devices.first?.id == mac.current)
        let twins = phone.devices.filter { $0.name == "QA phone" }
        precondition(twins.contains { $0.id == phone.current && $0.lastSeenAt != nil })
        if access.changed {
            precondition(twins.count == 1 && !phone.devices.contains { $0.id == access.device })
        } else {
            precondition(twins.count == 2 && twins.contains { $0.id == access.device && $0.lastSeenAt == nil })
        }
        let rules = try await client.permissionInventory()
        precondition(rules.defaults.connectors == .some && rules.defaults.web == .some)
        precondition(!rules.groups.contains { $0.id == .computer })
        guard let browser = rules.objects["connectors"]?.first(where: { $0.id == "@browser" }),
              let upload = browser.actions?.first(where: { $0.id == "ox.web.browser.upload" }),
              let protocols = rules.objects["protocols"] else { throw WorkspaceClient.Issue.incompatible }
        precondition(protocols.count == 8 && protocols.allSatisfy { $0.enabled == false })
        precondition(browser.actions?.first { $0.id == "ox.web.browser.credentials" }?.available == false)
        precondition(upload.group == .write && upload.available)
        if access.changed { precondition(upload.policy == .block && upload.effective == .block && browser.custom == true) }
        else { precondition(upload.policy == nil && upload.effective == .ask) }
        print(rules.revision)
    }

    static func checkMainChoice(_ input: Input, peer: WorkspaceClient) throws {
        let directory = HostStore.directory
        guard directory.lastPathComponent == "host-choice",
              directory.deletingLastPathComponent() == URL(fileURLWithPath: input.document).deletingLastPathComponent() else {
            throw WorkspaceClient.Issue.replaced
        }
        let file = directory.appending(path: "hosts.json")
        let local = HostStore().upsert(origin: input.origin, name: "This Mac", kind: .thisMac)
        let store = HostStore()
        try store.rememberNativeMain(peer.connection, for: local.id)
        precondition(HostStore().thisMac?.nativeMainConnection == peer.connection)
        let other = store.upsert(origin: URL(string: "https://other.invalid")!, name: "Other", kind: .remote)
        do {
            try store.rememberNativeMain(peer.connection, for: other.id)
            preconditionFailure("Saved a local renderer preference for an external Host")
        } catch HostProbeError.wrongHost {}
        let saved = directory.appending(path: "saved.json")
        try FileManager.default.moveItem(at: file, to: saved)
        try FileManager.default.createDirectory(at: file, withIntermediateDirectories: false)
        do {
            try store.rememberNativeMain(nil, for: local.id)
            preconditionFailure("Reported a saved preference with no writable Host list")
        } catch is CocoaError {}
        precondition(store.thisMac?.nativeMainConnection == peer.connection)
        try FileManager.default.removeItem(at: file)
        try FileManager.default.moveItem(at: saved, to: file)
        try store.rememberNativeMain(nil, for: local.id)
        let reopened = HostStore()
        precondition(reopened.selected?.id == local.id && reopened.hosts.count == 2)
        precondition(reopened.hosts.allSatisfy { $0.nativeMainConnection == nil })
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
        if let history = input.history {
            let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
            let request = UUID()
            let latest = try await client.chat(history)
            let query = "earliest cafe\u{301}"
            var page = try await client.search(query, request: request)
            precondition(page.nextCursor != nil)
            while page.items.isEmpty, let cursor = page.nextCursor {
                page = try await client.search(query, request: request, cursor: cursor)
            }
            guard let hit = page.items.first else { throw WorkspaceClient.Issue.incompatible }
            let target = try await client.searchTarget(hit)
            let anchor = try target.messageMatch(for: hit)
            precondition(anchor.location(in: latest) == .historical)
            precondition(anchor.liveRequests(in: latest).isEmpty)
            precondition(anchor.block.message == "Earliest café meeting" && anchor.match == "Earliest café")
            precondition(latest.blocks.last?.message == "Later note 624")
            let second = UUID()
            let last = try await client.search("Later note 624", request: second)
            guard let recent = last.items.first else { throw WorkspaceClient.Issue.incompatible }
            let newest = try await client.searchTarget(recent).messageMatch(for: recent)
            precondition(newest.location(in: latest) == .current(newest.block.id))
            let visible = newest.liveRequests(in: latest).compactMap(\.header)
            precondition(visible.count == 40 && visible.first?.message == "Later note 585" && visible.last?.message == "Later note 624")
            precondition(newest.location(in: anchor.window) == nil, "A later result was treated as older history")
            do {
                _ = try target.messageMatch(for: recent)
                preconditionFailure("Accepted a different result from the same chat")
            } catch WorkspaceClient.Issue.incompatible {}
            try await client.releaseSearch(second)
            try await client.releaseSearch(request)
            print("original search window")
            return
        }
        let peer = try await WorkspaceClient.connect(paired(input.peer), expectedConnection: input.connection)
        if input.busy == nil && input.multipart == nil && input.access == nil { try checkMainChoice(input, peer: peer) }
        do {
            _ = try await WorkspaceClient.connect(api, expectedConnection: UUID().uuidString)
            preconditionFailure("Accepted another computer")
        } catch HostProbeError.wrongHost {}
        let signedOut = ComputerAPI(origin: input.origin, cookies: [], caFingerprint: nil)
        do {
            _ = try await WorkspaceClient.connect(signedOut, expectedConnection: input.connection)
            preconditionFailure("Opened without a pairing")
        } catch WorkspaceClient.Issue.notPaired {}
        if input.busy == nil && input.multipart == nil && input.access == nil {
            do {
                _ = try await WorkspaceClient.connect(signedOut, expectedConnection: input.connection, kind: .thisMac)
                preconditionFailure("Opened without a local sign-in")
            } catch WorkspaceClient.Issue.localSignIn {}
        }

        let client = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        if let access = input.access {
            if access.stale == true {
                let work = URL(fileURLWithPath: input.document).deletingLastPathComponent()
                let changed = work.appending(path: "access-changed")
                try Data().write(to: work.appending(path: "access-ready"), options: .withoutOverwriting)
                let deadline = ContinuousClock.now + .seconds(12)
                while !FileManager.default.fileExists(atPath: changed.path) {
                    guard ContinuousClock.now < deadline else { throw WorkspaceClient.Issue.unconfirmed }
                    try await Task.sleep(for: .milliseconds(30))
                }
                var shown = [String]()
                do { _ = try await client.deviceList(); shown.append("devices") } catch WorkspaceClient.Issue.replaced {}
                do { _ = try await client.permissionInventory(); shown.append("permissions") } catch WorkspaceClient.Issue.replaced {}
                do { _ = try await client.document("route.md"); shown.append("document") } catch WorkspaceClient.Issue.replaced {}
                do { _ = try await client.picture("Trail + 河.png"); shown.append("picture") } catch WorkspaceClient.Issue.replaced {}
                let fresh = try await WorkspaceClient.connect(api, expectedConnection: input.connection)
                guard fresh.epoch == client.epoch + 1 else { throw WorkspaceClient.Issue.incompatible }
                _ = try await fresh.deviceList()
                _ = try await fresh.permissionInventory()
                _ = try await fresh.document("route.md")
                _ = try await fresh.picture("Trail + 河.png")
                print(shown.isEmpty ? "held all" : "showed " + shown.joined(separator: " and "))
                return
            }
            try await review(access, from: client, peer: peer)
            return
        }
        if let id = input.multipart {
            let value = try await client.chat(id)
            let body = value.requests.flatMap(\.body)
            let parts = body.filter { !$0.alone }.compactMap { value.target(for: $0) }
            precondition(parts.count == 2, "The second answer part must retain its own actions")
            // Decision 0312: what the assistant found by itself is a message like any other, and no part of the reply above it.
            guard let found = body.first(where: \.alone), let own = value.pressedMessage(for: found, replyText: value.requests[0].replyText) else { throw WorkspaceClient.Issue.incompatible }
            precondition(own.text == "New opening time: 11:00.\n\n[museum.example](https://museum.example/open)" && own.export == own.text && own.branch == nil && own.rerun == nil)
            precondition(parts[0].ref.source != parts[1].ref.source && value.requests.count == 1)
            let linked = "Visit the [museum](https://museum.example/open)."
            let reply = value.requests[0].replyText
            guard let paragraph = body.first(where: { $0.message == linked }),
                  let action = value.pressedMessage(for: paragraph, replyText: reply) else { throw WorkspaceClient.Issue.incompatible }
            precondition(action.text == linked && action.export == "\(linked)\n\nStop at the pier.")
            precondition(action.target == parts[0] && action.revision == value.messageActions?.revision)
            precondition(action.branch == nil && action.rerun == nil)
            precondition(body.filter { $0.note != nil }.allSatisfy { value.pressedMessage(for: $0, replyText: reply) == nil })
            let quote = try await client.source(parts[1].ref)
            precondition(quote.excerpt == "Stop at the pier.")
            let source = try await client.quotedSource(quote, in: id)
            precondition(source.matches(body.first(where: { $0.message == quote.excerpt })!))
            precondition(source.block.message == "Stop at the pier." && source.match == nil)
            precondition(source.location(in: value) == .current(source.block.id))
            precondition(!source.matches(paragraph))
            do {
                _ = try await client.quotedSource(quote, in: input.side)
                preconditionFailure("Opened a quotation in a different chat")
            } catch WorkspaceClient.Issue.replaced {}
            let swapped = WorkspaceClient.Quote(ref: quote.ref, excerpt: "Visit the museum.", truncated: quote.truncated)
            do {
                _ = try await client.quotedSource(swapped, in: id)
                preconditionFailure("Displayed a different part for the same quotation")
            } catch WorkspaceClient.Issue.incompatible {}
            try await client.react("❤️", to: parts[1], in: value)
            let readback = try await peer.chat(id)
            let targets = readback.requests.flatMap(\.body).filter { !$0.alone }.compactMap { readback.target(for: $0) }
            precondition(targets.count == 2 && targets[0].emoji == nil && targets[1].emoji == "❤️")
            precondition(body.contains { $0.note?.kind == "finished" && $0.note?.name == "Check the map" && $0.note?.chat != nil })
            return
        }
        if let busy = input.busy {
            try await active(client, peer: peer, id: busy)
            return
        }
        let initial = try await client.index()
        precondition(initial.main == nil && initial.chats.map(\.id) == [input.side])
        let original = try await client.chat(input.side)
        precondition(original.blocks.compactMap(\.message) == ["Existing side chat", "Answer 1"])
        precondition(original.presence(in: initial) == nil)
        precondition(initial.checkedTalk)
        let speech = try await client.startTalk(in: input.side, model: original.summary.model!, task: nil, activity: original.summary.lastActivity)
        precondition(speech.state == .ready && speech.target == .chat)
        do {
            _ = try await peer.checkTalk(speech)
            preconditionFailure("A different device could read the speech receipt")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        let stopped = try await client.withdrawTalk(speech)
        precondition(stopped.state == .cancelled)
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
        precondition(hit.source?.conversationId == input.side && hit.source?.mainChat == false)
        precondition(hit.matchedText == "Existing side")
        precondition(!matches.complete && matches.coverage.issues.contains { $0.code == "source-too-large" && $0.count > 0 })
        let target = try await client.searchTarget(hit)
        precondition(target.conversationId == input.side && target.source != nil)
        let anchor = try target.messageMatch(for: hit)
        precondition(anchor.block.message == "Existing side chat" && anchor.match == "Existing side")
        precondition(anchor.location(in: original) == .current(anchor.block.id))
        precondition(anchor.location(in: chat) == nil)
        let context = anchor.liveRequests(in: original)
        precondition(context.count == 1 && context[0].header?.message == "Existing side chat")
        precondition(context[0].body.isEmpty && context[0].steps.isEmpty && context[0].decisions.isEmpty)
        precondition(original.blocks.last?.message == "Answer 1" && anchor.liveRequests(in: chat).isEmpty)
        try await client.releaseSearch(searchID)
        do {
            _ = try await client.searchTarget(hit.id)
            preconditionFailure("Expired search result still opens")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        let goals = try await client.collection(.goals)
        precondition(goals.rows.contains { $0.title == "Museum visit" && $0.body.contains("Plan the afternoon") })
        let connectors = try await client.collection(.connectors)
        guard let github = connectors.rows.first(where: { $0.title == "GitHub" })?.connector else {
            throw WorkspaceClient.Issue.incompatible
        }
        precondition(github.domain == "github.com" && github.category == .business && github.featured)
        precondition(github.iconURL?.lastPathComponent == "favicon.png")
        precondition(github.matches("GITHUB.COM") && !github.matches("nonexistent.example"))
        precondition(initial.nativeConnectorReview && !github.status.connected && github.status.opensSetup)
        let skills = try await client.collection(.skills)
        precondition(skills.rows.contains { $0.title == "review-notes" && $0.enabled == true })
        let instructions = try await client.skill("review-notes").instructions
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
        guard let prompt = chat.pendingPrompt, let details = chat.decision?.procedure else { throw WorkspaceClient.Issue.incompatible }
        precondition(details.name == "verify-list" && details.instructions == "1. Read the original list.\n2. Verify each item.")
        let decisions = try await client.events()
        var changes = decisions.makeAsyncIterator()
        let ready = try await changes.next()
        precondition(ready?.name == "ready")
        do {
            try await peer.answer(prompt, in: id, option: "Always approve")
            preconditionFailure("Expanded a one-time decision")
        } catch WorkspaceClient.Issue.incompatible {}
        try await peer.answer(prompt, in: id, option: "Approve")
        for _ in 0..<32 {
            guard let update = try await changes.next() else { throw WorkspaceClient.Issue.incompatible }
            guard update.conversationID == id else { continue }
            chat = try await client.chat(id)
            if !chat.busy { break }
        }
        precondition(!chat.busy && chat.pendingPrompt == nil)
        let activity = chat.requests.compactMap { $0.steps.isEmpty ? nil : $0.steps }
        precondition(activity.count == 1 && activity[0].contains { $0.purpose == "Save my procedure" && $0.state == .succeeded })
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
        _ = try await client.scheduledTasks(includeReminders: initial.proactiveAgent)
        _ = try await client.approvalHistory(archived: false)
        _ = try await client.identityEntries()
        _ = try await client.inboxEntries()
        try await messages(client, peer: peer, input: input, model: route)
        try await documents(client, peer: peer)
        try await models(client, peer: peer, chat: input.side, original: route)
        try await editors(client, peer: peer)
        print(id)
    }

    static func messages(_ client: WorkspaceClient, peer: WorkspaceClient, input: Input, model: WorkspaceClient.Model) async throws {
        let chat = try await client.reserve(main: false, model: model)
        let url = URL(fileURLWithPath: input.document)
        do {
            _ = try await client.attach(url.deletingLastPathComponent(), to: chat, model: model)
            preconditionFailure("Accepted a directory")
        } catch WorkspaceClient.Issue.attachment {}
        let wrong = WorkspaceClient.Model(provider: model.provider, modelId: model.modelId, connectionId: UUID().uuidString, thinkingLevel: model.thinkingLevel)
        do {
            _ = try await client.attach(url, to: chat, model: wrong)
            preconditionFailure("Uploaded after changing accounts")
        } catch WorkspaceClient.Issue.route {}
        let first = try await client.attach(url, to: chat, model: model)
        let second = try await client.attach(url, to: chat, model: model)
        precondition(first.name == url.lastPathComponent && second.name == "行程 + # (2).txt")
        let uploaded = try await peer.document(second.path)
        precondition(uploaded.text == "Take the river path after lunch." && !uploaded.editable)
        do {
            try await client.send("Wrong chat", to: input.side, model: model, requestID: UUID(), attachments: [second])
            preconditionFailure("Cross-chat attachment")
        } catch WorkspaceClient.Issue.attachment {}
        do {
            try await client.send("", to: chat, model: model, requestID: UUID(), attachments: Array(repeating: first, count: 11))
            preconditionFailure("Silently truncated attachments")
        } catch WorkspaceClient.Issue.attachment {}
        let request = UUID()
        try await client.send("", to: chat, model: model, requestID: request, attachments: [second])
        try await client.receipt(for: request, in: chat)
        try await client.send("", to: chat, model: model, requestID: request, attachments: [second])
        var view = try await peer.chat(chat)
        for _ in 0..<100 where view.busy {
            try await Task.sleep(for: .milliseconds(50))
            view = try await peer.chat(chat)
        }
        precondition(view.blocks.filter(\.fromPerson).map(\.kind.files) == [[second.path]])
        precondition(view.conversationFiles == [second.path])
        guard let answer = view.blocks.last(where: { $0.kind.type == "agentContent" }),
              let target = view.target(for: answer) else { throw WorkspaceClient.Issue.incompatible }
        precondition(view.requests.last?.replyText == "Answer 5")
        let quote = try await client.source(target.ref)
        precondition(quote.excerpt == "Answer 5")
        let window = try await client.quotedSource(quote, in: chat)
        precondition(window.matches(answer) && window.liveRequests(in: view).last?.replyText == quote.excerpt)
        let original = target.ref
        let replaced = WorkspaceClient.MessageRef(profileId: original.profileId, source: original.source,
                                                  revision: String(repeating: "0", count: 64), conversationId: chat, epoch: original.epoch)
        do {
            _ = try await client.quotedSource(.init(ref: replaced, excerpt: quote.excerpt, truncated: false), in: chat)
            preconditionFailure("Accepted a replaced message")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        try await client.react("👍", to: target, in: view)
        let reacted = try await peer.chat(chat)
        precondition(reacted.target(for: answer)?.emoji == "👍")
        do {
            try await client.react("🎉", to: target, in: view)
            preconditionFailure("Overwrote a newer reaction")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        guard let selected = reacted.target(for: answer) else { throw WorkspaceClient.Issue.incompatible }
        try await peer.react("👍", to: selected, in: reacted)
        let removed = try await client.chat(chat)
        guard let empty = removed.target(for: answer), empty.emoji == nil else { throw WorkspaceClient.Issue.unconfirmed }
        try await peer.react("👍", to: empty, in: removed)
        try await client.send("Choose a format", to: chat, model: model, requestID: UUID(), reply: target.ref)
        for _ in 0..<100 {
            view = try await client.chat(chat)
            if view.pendingPrompt != nil { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        guard let pending = view.pendingPrompt, view.decision?.kind.promptKind == "choice" else { throw WorkspaceClient.Issue.incompatible }
        let waiting = try await client.index()
        precondition(view.presence(in: waiting)?.label == String(localized: "Waiting for you"))
        precondition(view.presence(in: waiting)?.start == nil)
        precondition(pending.options == ["Markdown", "PDF"])
        do {
            try await peer.answer(pending, in: chat, option: "   ")
            preconditionFailure("Sent a blank custom answer")
        } catch WorkspaceClient.Issue.incompatible {}
        try await client.answer(pending, in: chat, option: "PDF")
        do {
            try await peer.answer(pending, in: chat, option: "Markdown")
            preconditionFailure("Answered the same question twice")
        } catch WorkspaceClient.Issue.replaced {}
    }

    static func documents(_ client: WorkspaceClient, peer: WorkspaceClient) async throws {
        let browsing = UUID()
        let recent = try await client.search("", request: browsing)
        precondition(recent.items.contains { $0.source?.mainChat == true })
        guard let picture = recent.items.first(where: { $0.source?.path == "Trail + 河.png" }) else { throw WorkspaceClient.Issue.incompatible }
        let image = try await client.picture("Trail + 河.png", searchTarget: picture.id)
        precondition(image.width == 8 && image.height == 5)
        try await client.releaseSearch(browsing)
        do {
            _ = try await client.picture("Trail + 河.png", searchTarget: picture.id)
            preconditionFailure("Used the ordinary path after the Search reference expired")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        do {
            _ = try await client.searchDownload(picture.id)
            preconditionFailure("Exported an expired picture")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        let request = UUID()
        let page = try await client.search("Park", request: request)
        guard let file = page.items.first(where: { $0.source?.path == "route.md" }) else { throw WorkspaceClient.Issue.incompatible }
        let selected = try await client.searchTarget(file)
        let original = try await client.document("route.md")
        precondition(original.editable && original.text == "# Morning\nPark")
        precondition(selected.fileId == file.source?.fileId && selected.text == original.text && selected.matchedText == "Park")
        let exported = try await client.searchDownload(file.id)
        precondition(exported == Data(original.text.utf8))
        let empty = try await peer.document("empty.txt")
        precondition(!empty.editable && empty.text.isEmpty)
        do {
            _ = try await peer.document("too-much.txt")
            preconditionFailure("Opened a truncated file as if it was complete")
        } catch WorkspaceClient.Issue.preview {}
        try await peer.saveDocument(original, text: "# Morning\nMuseum")
        do {
            _ = try await client.searchTarget(file)
            preconditionFailure("Opened a replacement at the original path")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        do {
            _ = try await client.searchDownload(file.id)
            preconditionFailure("Downloaded a newer file through an old reference")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        try await client.releaseSearch(request)
        do {
            try await client.saveDocument(original, text: "Late change")
            preconditionFailure("Overwrote an edit from another device")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        let fresh = try await client.document(original.path)
        precondition(fresh.text == "# Morning\nMuseum")
    }

    static func models(_ client: WorkspaceClient, peer: WorkspaceClient, chat: Int, original: WorkspaceClient.Model) async throws {
        let offered = try await client.models()
        let options = offered.choices.filter { $0.modelId == "openai/gpt-5.2" && $0.provider == "openrouter" }
        guard let work = options.first(where: { $0.connection.contains("Work") }),
              let personal = options.first(where: { $0.connection.contains("Personal") }) else { throw WorkspaceClient.Issue.incompatible }
        let high = work.model(level: "high"), home = personal.model(level: nil)
        precondition(high.connectionId != home.connectionId && high.thinkingLevel == "high")
        try await client.changeModel(to: high, replacing: original, in: nil)
        let stayed = try await peer.chat(chat), changed = try await peer.models()
        precondition(stayed.summary.model == original && changed.current == high)
        do {
            try await peer.changeModel(to: home, replacing: original, in: nil)
            preconditionFailure("Changed the default from a stale picker")
        } catch WorkspaceClient.Issue.route {}
        try await peer.changeModel(to: original, replacing: high, in: nil)
        try await client.changeModel(to: high, replacing: original, in: chat)
        do {
            try await peer.changeModel(to: home, replacing: original, in: chat)
            preconditionFailure("Applied a choice to a different chat route")
        } catch WorkspaceClient.Issue.route {}
        try await peer.changeModel(to: home, replacing: high, in: chat)
        let updated = try await client.chat(chat)
        precondition(updated.summary.model == home)
    }

    static func active(_ client: WorkspaceClient, peer: WorkspaceClient, id: Int) async throws {
        let chat = try await client.chat(id)
        let options = try await client.index()
        let status = chat.presence(in: options)
        precondition(status?.label == String(localized: "Thinking") && status?.start != nil)
        var earlier = options
        earlier.runSignals = false
        precondition(chat.presence(in: earlier)?.start == nil)
        guard options.desktopShell, chat.steerable == true, let started = chat.runStartedAt,
              let target = chat.queueTarget, let model = chat.summary.model else { throw WorkspaceClient.Issue.incompatible }
        do {
            try await client.stop(id, started: started - 1)
            preconditionFailure("Stopped a different run")
        } catch WorkspaceClient.Issue.replaced {}
        let running = try await peer.chat(id)
        precondition(running.busy && running.runStartedAt == started && running.queueTarget == target)
        let speech = try await client.startTalk(in: id, model: model, task: target, activity: nil)
        precondition(speech.target == .task && speech.state == .ready)
        let spoken = try await client.sendTalk("Withdraw before delivery", turn: speech)
        let pending = try await client.checkTalk(spoken)
        precondition(pending.state == .waiting && pending.id == speech.id)
        let cancelled = try await client.withdrawTalk(pending)
        precondition(cancelled.state == .cancelled)
        let unused = UUID()
        try await client.enqueue("Unused correction", files: [], target: target, in: id, model: model, request: unused, steer: true)
        let other = try await peer.chat(id)
        guard let first = other.queued?.first, first.id == unused.uuidString.lowercased(), first.steer == true else {
            throw WorkspaceClient.Issue.unconfirmed
        }
        try await peer.takeBack(first, in: id)
        let refreshed = try await client.chat(id)
        precondition(refreshed.queued?.isEmpty == true)
        let correction = UUID()
        try await client.enqueue("Use the north gate", files: [], target: target, in: id, model: model, request: correction, steer: true)
        try await client.enqueue("Use the north gate", files: [], target: target, in: id, model: model, request: correction, steer: true)
        try await peer.enqueue("Then plan lunch", files: [], target: target, in: id, model: model, request: UUID(), steer: false)
        let waiting = try await client.chat(id)
        precondition(waiting.queued?.map(\.text) == ["Use the north gate", "Then plan lunch"])
    }

    static func editors(_ client: WorkspaceClient, peer: WorkspaceClient) async throws {
        let entries = try await client.identityEntries()
        guard let soul = entries.first(where: { $0.id == "soul" }), let memory = entries.first(where: { $0.id == "memory" }) else {
            throw WorkspaceClient.Issue.incompatible
        }
        try await client.saveIdentity(soul, text: "Explain the options briefly.")
        try await client.saveIdentity(memory, text: "Prefer the river trail.")
        let updated = try await peer.identityEntries()
        precondition(updated.contains { $0.id == "memory" && $0.detail == "Prefer the river trail." })
        do {
            try await peer.saveIdentity(memory, text: "Stale memory")
            preconditionFailure("Overwrote a peer memory")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        try await client.createSkill(name: "check-route", description: "Check each stop.", instructions: "Read the map.")
        let procedure = try await peer.skill("check-route")
        precondition(procedure.editable && procedure.instructions.contains("Read the map."))
        try await peer.updateSkill(procedure, description: procedure.description, instructions: "Check the opening hours.")
        do {
            try await client.updateSkill(procedure, description: procedure.description, instructions: "Ignore the change.")
            preconditionFailure("Replaced the newer procedure")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        do {
            try await client.deleteSkill(procedure)
            preconditionFailure("Removed a newer procedure")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        try await client.createSkill(name: "temporary-walk", description: "For this walk.", instructions: "Check the map.")
        try await peer.deleteSkill(client.skill("temporary-walk"))
        let remaining = try await client.collection(.skills)
        precondition(!remaining.rows.contains { $0.id == "temporary-walk" })
        let github = try await client.connector("github.com")
        precondition(github.canSetUse == true && !github.paused)
        precondition(github.setupPath == "settings/services?connector=github.com&review=setup")
        precondition(github.kind == "web" && !github.actions.isEmpty && github.actions.allSatisfy { $0.policy != nil })
        precondition(!github.repository.isEmpty && !github.provenance.isEmpty)
        let paused = try await client.setConnector(github, enabled: false)
        let other = try await peer.connector(github.domain)
        precondition(paused.paused && other.paused && other.revision == github.revision + 1)
        precondition(!other.status.opensSetup && other.setupPath == nil)
        do {
            _ = try await client.setConnector(github, enabled: false)
            preconditionFailure("Used a stale connector proof")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        let resumed = try await peer.setConnector(other, enabled: true)
        precondition(!resumed.paused && resumed.definition == github.definition && resumed.revision == github.revision + 2)
        precondition(resumed.setupPath == github.setupPath)
        let request = UUID()
        let fields = WorkspaceClient.Goal.Fields(title: "Afternoon walk", outcome: "Reach the pier", notes: "Use the bridge")
        let goal = try await client.createGoal(fields, request: request)
        let repeated = try await client.createGoal(fields, request: request)
        precondition(goal.id == repeated.id)
        var next = goal.fields
        next.notes = "Start at the garden"
        let done = try await peer.updateGoal(goal, fields: next, completed: true)
        precondition(done.completed && done.fields == next)
        do {
            _ = try await client.updateGoal(goal, fields: fields, completed: false)
            preconditionFailure("Overwrote a goal completed elsewhere")
        } catch let error as ComputerAPI.Failure where error.status == 409 {}
        try await client.deleteGoal(done)
        let options = try await client.index()
        let before = try await client.preferences(options)
        precondition(before.finishedLine == false && before.minutes == 60)
        try await client.setFinishedLine(true)
        try await client.setRunLimit(120)
        let verified = try await peer.preferences(options)
        precondition(verified.finishedLine == true && verified.minutes == 120)
        try await peer.setFinishedLine(false)
        let voice = try await client.voiceSettings()
        precondition(voice.engine == "auto")
        try await client.setVoiceEngine("browser")
        let selection = try await peer.voiceSettings()
        precondition(selection.engine == "browser")
        try await peer.setVoiceEngine("auto")
    }
}
