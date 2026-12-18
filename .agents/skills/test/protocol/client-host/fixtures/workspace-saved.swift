import Foundation

@main
struct SavedJourney {
    static func main() throws {
        let chat: WorkspaceClient.Chat
        do {
            chat = try JSONDecoder().decode(WorkspaceClient.Chat.self, from: FileHandle.standardInput.readDataToEndOfFile())
        } catch DecodingError.keyNotFound(let key, let context) {
            print("Missing " + (context.codingPath + [key]).map(\.stringValue).joined(separator: "."))
            return
        }
        guard !chat.busy, !chat.summary.busy, !chat.needsAttention, chat.summary.visible,
              chat.summary.model?.pinned == true, chat.blocks.contains(where: \.fromPerson),
              chat.blocks.contains(where: { !$0.fromPerson && $0.message != nil }) else { throw WorkspaceClient.Issue.incompatible }
        print("idle \(chat.summary.id)")
    }
}
