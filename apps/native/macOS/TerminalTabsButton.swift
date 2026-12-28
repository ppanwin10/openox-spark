import SwiftUI

/// Decision 0300: under the line that says a tab of Terminal can't be read, the one thing that would help. It goes once macOS has agreed.
struct TerminalTabsButton: View {
    let label: String
    @State private var access: TerminalTabs.Access?
    @State private var asking = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Group {
            if let access, access != .allowed {
                Button {
                    asking = true
                    Task { self.access = await TerminalTabs.request(); asking = false }
                } label: {
                    Text(verbatim: label).font(.callout.weight(.medium)).padding(.horizontal, 14).padding(.vertical, 8)
                        .background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous)).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(asking).accessibilityIdentifier("workspace.terminal-tabs-allow")
            }
        }
        // Allowed or taken back in System Settings meanwhile.
        .task(id: phase) { access = await Task.detached { TerminalTabs.access() }.value }
    }
}
