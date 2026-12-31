import SwiftUI

/// Decision 0313: leaves the chat a Space is made in, for the page it was asked for on.
struct WorkspaceWorkbenchClose: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    /// Over the chat alone the page's button has a ring of its own.
    var ringed = false

    var body: some View {
        Button { session.closeWorkbench() } label: {
            GlyphIcon("close", size: 20).modifier(PageCircle(size: 36, outlined: ringed)).frame(width: 45, height: 44)
                .background { ChatHeaderSurface(shape: Capsule()) }.contentShape(Capsule())
        }
        .buttonStyle(WorkspacePress()).help(ui("Back to workbench")).accessibilityLabel(ui("Back to workbench")).accessibilityIdentifier("workspace.workbench-close")
    }
}

/// A file of a chat opens over the whole window, and a Space that is asked for is begun in the message box.
struct WorkspaceChatOpenings: ViewModifier {
    @Binding var file: WorkspaceFile?
    let session: WorkspaceSession
    let covered: Bool
    let write: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: file?.id) { _, _ in
                if let opened = file { session.view(opened); file = nil }
            }
            .onChange(of: session.composing, initial: true) { _, _ in if session.workbench != nil, !covered { write() } }
    }
}

extension View {
    /// The files that are open, each over the whole window and over the one it was opened from.
    func workspaceFiles(session: WorkspaceSession, reduced: Bool) -> some View {
        disabled(!session.viewed.isEmpty).accessibilityHidden(!session.viewed.isEmpty)
            #if os(macOS)
            .overlay {
                ZStack {
                    ForEach(Array(session.viewed.enumerated()), id: \.offset) { index, file in
                        let front = index == session.viewed.count - 1
                        WorkspaceDocumentView(file: file, session: session) { session.closeFile() }.id(file.path)
                            .disabled(!front).accessibilityHidden(!front)
                    }
                }
                .animation(reduced ? nil : .easeOut(duration: 0.16), value: session.viewed.count)
            }
            #else
            .fullScreenCover(isPresented: Binding(get: { !session.viewed.isEmpty }, set: { if !$0 { session.closeFile() } })) {
                ZStack {
                    ForEach(Array(session.viewed.enumerated()), id: \.offset) { index, file in
                        let front = index == session.viewed.count - 1
                        WorkspaceDocumentView(file: file, session: session) { session.closeFile() }.id(file.path)
                            .disabled(!front).accessibilityHidden(!front).workspaceLanguage(session.ui)
                    }
                }
            }
            #endif
    }
}
