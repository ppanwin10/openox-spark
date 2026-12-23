import Foundation

@main
struct ContentJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection, path: String
        let id, inactive, files: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        let pieces = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pieces[0]), .value: String(pieces[1])])!
        let client = try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                       expectedConnection: input.connection)
        let chat = try await client.chat(input.id, nativeReplies: true)
        precondition(chat.conversationFiles.isEmpty)
        let files = try await client.chat(input.files)
        let expected = ["Walk.txt", "drafts-near/Map.txt", "Summary.txt"].map { "conversations/\(input.files)/" + $0 }
        precondition(files.conversationFiles == expected)
        let originalText = try await client.document(expected[2])
        precondition(originalText.text == "Meet at 11.")
        guard let original = chat.blocks.first(where: \.fromPerson), original.answer == nil,
              let block = chat.blocks.flatMap(\.visibleParts).first(where: { $0.answer != nil }),
              let parts = block.answer?.parts, parts.count == 7,
              case .cards(let cards) = parts[1], cards.items.first?.title == "Garden walk",
              cards.items.first?.price == "$6", cards.items.first?.thirdParty == 1,
              case .table(let table) = parts[3], table.rows.first?.cells == ["North", "10:00"],
              case .timeline(let timeline) = parts[4], timeline.items.first?.date == "12 May",
              case .choices(let choices) = parts[6], choices == ["River walk", "Museum garden"],
              let model = chat.summary.model, let target = chat.target(for: block),
              chat.replyState(for: block) == .ready(target.ref) else { throw WorkspaceClient.Issue.incompatible }
        guard let reply = chat.requests.first(where: { $0.body.contains(block) })?.replyText,
              let action = chat.pressedMessage(for: block, replyText: reply) else { throw WorkspaceClient.Issue.incompatible }
        precondition(action.target == target && action.export == reply && !action.export.isEmpty)
        let index = try await client.index()
        guard index.nativeLinkPress, let answer = block.answer,
              let opening = answer.proseAction(at: 0, for: action),
              let next = answer.proseAction(at: 2, for: action),
              let closing = answer.proseAction(at: 5, for: action) else { throw WorkspaceClient.Issue.incompatible }
        precondition(opening.text == "An afternoon outside." && next.text == "Compare the stops.")
        guard closing.text == opening.text, closing.id != opening.id, closing.target == target,
              closing.export == reply, closing.revision == action.revision else {
            print("Repeated paragraphs did not keep separate lift identities on the same answer.")
            return
        }
        precondition(next.export == reply && next.target == target && next.revision == action.revision)
        precondition([1, 3, 4, 6].allSatisfy { answer.proseAction(at: $0, for: action) == nil })
        let source = try await client.source(target.ref)
        precondition(source.excerpt.hasPrefix("An afternoon outside."))
        let invalid = try await client.chat(input.inactive, nativeReplies: true)
        guard let example = invalid.blocks.last(where: { $0.message != nil && !$0.fromPerson }),
              let preserved = example.answer?.parts else { throw WorkspaceClient.Issue.incompatible }
        precondition(preserved.allSatisfy { part in
            switch part {
            case .literal, .prose: return true
            default: return false
            }
        })
        let picture = try await client.picture(input.path)
        precondition(picture.width == 8 && picture.height == 5)
        for path in ["broken.png", "animated.gif", "oversized.jpg", "../" + input.path, "page.svg"] {
            do {
                _ = try await client.picture(path)
                preconditionFailure("Presented an unsupported picture")
            } catch WorkspaceClient.Issue.preview {}
        }
        let request = UUID()
        try await client.send(choices[1], to: input.id, model: model, requestID: request, afterMessage: target.ref)
        try await client.receipt(for: request, in: input.id)
        let latest = try await client.chat(input.id, nativeReplies: true)
        precondition(latest.replyState(for: block) == .answered(choices[1]))
        print("selected")
    }
}
