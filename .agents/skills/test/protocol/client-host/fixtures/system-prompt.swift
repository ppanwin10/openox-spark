import Foundation

/// Prints whether the Mac app would treat each app named, were it in front, as a password field. Reads only; types nothing.
@main struct SystemPromptCheck {
    static func main() throws {
        FileHandle.standardOutput.write(try JSONEncoder().encode(CommandLine.arguments.dropFirst().map { DesktopOutline.focusIsSecure(front: $0) }))
    }
}
