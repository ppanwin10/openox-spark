import Foundation

@main
struct DiscoveryJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, post, idea, other, words, citation, why, action: String
        let chat: Int
        let text, proposed: String?
        let request: UUID?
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
        let client = try await paired(input.cookie)
        if input.action == "unpaired" {
            do {
                _ = try await paired(input.peer)
                preconditionFailure("Revoked device still connected")
            } catch WorkspaceClient.Issue.notPaired {}
            print(input.action)
            return
        }
        let peer = try await paired(input.peer)
        let feed = try await client.discovery(.feed)
        if input.action == "model-denied" || input.action == "model-changed" {
            let ideas = try await peer.discovery(.ideas)
            let chat = try await client.chat(input.chat)
            let other = try await peer.chat(input.chat, nativeReplies: true)
            let catalog = try await client.models()
            guard let original = chat.summary.model, catalog.current == original, catalog.offers(original),
                  feed.generation?.run.status == .failed, ideas.generation?.run.status == .failed,
                  feed.feedPrompt?.review?.model == original, feed.rows.first?.id == input.post,
                  let block = chat.requests.last?.body.last, block.kind.failure == true,
                  block == other.requests.last?.body.last else { throw WorkspaceClient.Issue.incompatible }
            guard let text = block.message, !text.isEmpty, !text.contains("trial-only"),
                  block.modelFailure == .policy, block.kind.items?.first?.text?.contains("trial-only") == true,
                  chat.footerError == nil, other.footerError == nil,
                  feed.generation?.run.modelFailure == .policy, ideas.generation?.run.modelFailure == .policy,
                  feed.generation?.run.error?.contains("trial-only") == true else {
                print("provider details in the reply")
                return
            }
            let changed = input.action == "model-changed"
            guard (chat.modelChanged == true) == changed, (other.modelChanged == true) == changed,
                  (feed.generation?.run.modelChanged == true) == changed, (ideas.generation?.run.modelChanged == true) == changed else {
                print("unconfirmed selection")
                return
            }
            print(input.action)
            return
        }
        if input.action == "review-ideas" {
            let ideas = try await client.discovery(.ideas)
            guard ideas.feedPrompt == nil, let original = ideas.generation, original.run.kind == .ideas,
                  original.run.id == input.request, original.run.awaitingDecision == true else { throw WorkspaceClient.Issue.incompatible }
            let chats = try await client.chatList()
            precondition(!chats.contains(where: { $0.id == original.run.conversationId }))
            do {
                _ = try await peer.generationChat(original)
                preconditionFailure("A different device borrowed the request")
            } catch WorkspaceClient.Issue.replaced {}
            let review = try await client.reviewGeneration(original)
            guard let pending = review.chat.pendingPrompt, let block = review.chat.decision,
                  let other = try await peer.discovery(.ideas).generation else { throw WorkspaceClient.Issue.incompatible }
            precondition(block.publicationTitles(for: original.run) == ["I can compare evening classes"])
            let peerReview = try await peer.reviewGeneration(other)
            try await peer.answer(pending, in: review.chat.summary.id, option: "Approve", review: peerReview)
            do {
                try await client.answer(pending, in: review.chat.summary.id, option: "Deny", review: review)
                preconditionFailure("Submitted another decision")
            } catch WorkspaceClient.Issue.replaced {}
            print(input.action)
            return
        }
        if input.action == "pictures" {
            guard let entry = feed.rows.first?.discovery, entry.id == input.post else { throw WorkspaceClient.Issue.replaced }
            precondition(entry.pictures.map(\.id) == ["file", "0", "1", "2"])
            do {
                _ = try await peer.feedPicture(entry, slot: "1")
                preconditionFailure("Reused another caller's review")
            } catch WorkspaceClient.Issue.replaced {}
            for slot in ["file", "1"] {
                let image = try await client.feedPicture(entry, slot: slot)
                precondition(image.width == 8 && image.height == 5)
            }
            _ = try await peer.changeDiscovery(peer.discovery(.feed).rows[0].discovery!, .love)
            do {
                _ = try await client.feedPicture(entry, slot: "1")
                preconditionFailure("Read a superseded post")
            } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
            print(input.action)
            return
        }
        if let request = input.request, let prompt = feed.feedPrompt {
            switch input.action {
            case "generation-off":
                precondition(prompt.review == nil)
                do {
                    _ = try await client.generateFeed(prompt, request: request)
                    preconditionFailure("Generation used an absent offer")
                } catch WorkspaceClient.Issue.incompatible {}
            case "generate":
                precondition(prompt.review?.model?.pinned == true && prompt.run == nil)
                do {
                    _ = try await peer.generateFeed(prompt, request: request)
                    preconditionFailure("Accepted another device's review")
                } catch WorkspaceClient.Issue.replaced {}
                do {
                    _ = try await client.checkFeed(prompt, request: request)
                    preconditionFailure("Found a request before sending it")
                } catch let failure as ComputerAPI.Failure where failure.status == 404 {}
                do {
                    _ = try await client.generateFeed(prompt, request: request)
                    preconditionFailure("No receipt arrived")
                } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
                let run = try await client.checkFeed(prompt, request: request)
                precondition(run.id == request && run.status == .running && run.conversationId != nil)
                let chats = try await client.chatList()
                precondition(!chats.contains(where: { $0.id == run.conversationId }))
            case "review-generation":
                guard let source = feed.generation, source.run.kind == .feed, prompt.run?.id == request, source.run.id == request,
                      prompt.run?.awaitingDecision == true else { throw WorkspaceClient.Issue.incompatible }
                let review = try await client.reviewGeneration(source)
                let original = review.chat
                guard let pending = original.pendingPrompt, original.decision != nil, pending.options.contains("Approve"),
                      original.summary.background == true else { throw WorkspaceClient.Issue.incompatible }
                guard let decision = original.decision else { throw WorkspaceClient.Issue.incompatible }
                precondition(decision.publicationTitles(for: source.run) == [])
                let other = try JSONDecoder().decode(WorkspaceClient.Generation.Run.self, from: Data("""
                {"id":"\(UUID())","kind":"feed","prompt":"Another request","promptRevision":1,"status":"running","conversationId":2,"awaitingDecision":true}
                """.utf8))
                precondition(decision.publicationTitles(for: other) == nil)
                try await client.answer(pending, in: original.summary.id, option: "Approve", review: review)
            case "stop-generation":
                precondition(prompt.run?.status == .noUpdate)
                let run = try await client.generateFeed(prompt, request: request)
                let current = try await client.discovery(.feed)
                guard let updated = current.generation, updated.run.id == run.id, run.id == request else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    _ = try await peer.stopGeneration(updated)
                    preconditionFailure("Stopped from a borrowed review")
                } catch WorkspaceClient.Issue.replaced {}
                _ = try await client.stopGeneration(updated)
            default: throw WorkspaceClient.Issue.incompatible
            }
            print(input.action)
            return
        }
        if input.action == "prompt" {
            guard let prompt = feed.feedPrompt, let proposed = input.proposed, prompt.text == input.text, prompt.revision == 2 else {
                throw WorkspaceClient.Issue.incompatible
            }
            for invalid in [" \n", String(repeating: "A", count: 2_001), prompt.text] {
                do {
                    _ = try await client.saveFeedPrompt(prompt, text: invalid)
                    preconditionFailure("Invalid instructions were sent")
                } catch WorkspaceClient.Issue.incompatible {}
            }
            do {
                _ = try await peer.saveFeedPrompt(prompt, text: proposed)
                preconditionFailure("Another device used the original review")
            } catch WorkspaceClient.Issue.replaced {}
            func interrupted() async throws {
                do {
                    _ = try await client.saveFeedPrompt(prompt, text: proposed)
                    preconditionFailure("Unexpected confirmation")
                } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            }
            try await interrupted()
            let unchanged = try await client.checkFeedPrompt(prompt, text: proposed)
            precondition(unchanged == .unchanged)
            try await interrupted()
            do {
                _ = try await client.checkFeedPrompt(prompt, text: proposed)
                preconditionFailure("Failed read treated as confirmation")
            } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            let verified = try await client.checkFeedPrompt(prompt, text: proposed)
            precondition(verified == .matches)
            let alternate = proposed.decomposedStringWithCanonicalMapping
            guard try await client.checkFeedPrompt(prompt, text: alternate) == .changed else {
                print("Confirmed different instructions after readback")
                return
            }
            let current = try await peer.feedPrompt()
            precondition(current.text == proposed && current.revision == 3)
            do {
                _ = try await peer.saveFeedPrompt(current, text: alternate)
                print("Confirmed a different instruction sequence in the response")
                return
            } catch WorkspaceClient.Issue.unconfirmed {}
            let exact = try await peer.checkFeedPrompt(current, text: alternate)
            precondition(exact == .matches)
            _ = try await peer.saveFeedPrompt(peer.feedPrompt(), text: "Weekend only")
            do {
                _ = try await client.saveFeedPrompt(prompt, text: "Old proposal")
                preconditionFailure("Overwrote the current prompt")
            } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
            _ = try await peer.saveFeedPrompt(peer.feedPrompt(), text: proposed)
            let later = try await client.checkFeedPrompt(prompt, text: proposed)
            precondition(later == .changed)
            print(input.action)
            return
        }
        let ideas = try await client.discovery(.ideas, includeHidden: input.action == "restore")
        guard let post = feed.rows.first(where: { $0.id == input.post })?.discovery,
              let other = ideas.rows.first(where: { $0.id == input.other })?.discovery else { throw WorkspaceClient.Issue.incompatible }
        if input.action == "paused" || input.action == "denied" {
            precondition(ideas.rows.count == 1 && other.item.chat == nil)
            print(input.action)
            return
        }
        guard let idea = ideas.rows.first(where: { $0.id == input.idea })?.discovery else { throw WorkspaceClient.Issue.incompatible }
        switch input.action {
        case "review":
            precondition(feed.feedPrompt?.text.isEmpty == false && post.item.why == input.why)
            precondition(post.item.chat == nil && post.item.discussion.contains(input.citation))
            precondition(other.item.discussion == input.words && other.item.body != input.words)
            precondition(other.moreLikeThis?.contains(other.item.name) == true && post.moreLikeThis == nil)
            let chat = try await client.originalChat(for: idea)
            precondition(chat == input.chat)
            do {
                _ = try await peer.changeDiscovery(post, .love)
                preconditionFailure("Another device used a borrowed review")
            } catch WorkspaceClient.Issue.replaced {}
        case "lost":
            do {
                _ = try await client.changeDiscovery(post, .love)
                preconditionFailure("No receipt arrived")
            } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            let current = try await peer.discovery(.feed)
            precondition(current.rows.first?.discovery?.item.loved == true)
        case "hide":
            let own = try await peer.discovery(.ideas)
            guard let fresh = own.rows.first(where: { $0.id == input.idea })?.discovery else { throw WorkspaceClient.Issue.incompatible }
            let hidden = try await peer.changeDiscovery(fresh, .visibility)
            precondition(hidden.hidden && hidden.revision == 2)
            do {
                _ = try await client.originalChat(for: idea)
                preconditionFailure("Hidden source followed")
            } catch WorkspaceClient.Issue.replaced {}
            do {
                _ = try await client.changeDiscovery(idea, .visibility)
                preconditionFailure("Stale action applied")
            } catch WorkspaceClient.Issue.replaced {}
        case "restore":
            precondition(idea.item.hidden)
            precondition(idea.moreLikeThis == nil)
            let saved = try await client.changeDiscovery(idea, .visibility)
            precondition(!saved.hidden && saved.revision == 3)
        case "react":
            do {
                _ = try await client.changeDiscovery(other, .reaction(.like))
                preconditionFailure("An Idea accepted a Feed reaction")
            } catch WorkspaceClient.Issue.incompatible {}
            do {
                _ = try await peer.changeDiscovery(post, .reaction(.like))
                preconditionFailure("Used another device’s review")
            } catch WorkspaceClient.Issue.replaced {}
            let first = try await client.changeDiscovery(post, .reaction(.like))
            precondition(first.reaction == .like && first.loved)
            do {
                _ = try await client.changeDiscovery(post, .reaction(.sad))
                preconditionFailure("Reused an old revision")
            } catch WorkspaceClient.Issue.replaced {}
            guard let current = try await peer.discovery(.feed).rows.first?.discovery else { throw WorkspaceClient.Issue.incompatible }
            let second = try await peer.changeDiscovery(current, .reaction(.sad))
            precondition(second.reaction == .sad && second.createdAt == post.item.createdAt)
        case "remove":
            precondition(post.item.reaction == .sad)
            do {
                _ = try await client.changeDiscovery(post, .reaction(.sad))
                preconditionFailure("Missing reaction response was treated as success")
            } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
            guard let read = try await peer.discovery(.feed).rows.first?.discovery else { throw WorkspaceClient.Issue.incompatible }
            precondition(read.item.reaction == nil && read.item.loved && read.item.revision == 5)
        default: throw WorkspaceClient.Issue.incompatible
        }
        print(input.action)
    }
}
