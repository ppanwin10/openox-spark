import Foundation

/// Prints a recurring task's permission text as the iPhone and Mac views show it, in each language.
@main struct TaskText {
    static func main() throws {
        let text = try JSONDecoder().decode(String.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let shown = [WorkspaceStrings.Language.en, .chinese].map { WorkspaceStrings(language: $0).taskPermissionText(text) }
        FileHandle.standardOutput.write(try JSONEncoder().encode(shown))
    }
}
