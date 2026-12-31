import SwiftUI
import UniformTypeIdentifiers

/// Decision 0080: where OpenOx runs and whether it goes on while the person is away. A press leads to the computer's page.
struct WorkspaceWhereLine: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let close: () -> Void

    private var state: String? {
        switch session.readiness?.label {
        case "alwaysOn": ui("Always on")
        case "pauses": ui("Pauses when it sleeps")
        case "wontRestart": ui("Stops if it restarts")
        default: nil
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            // Something has to be there for the task below to start.
            Color.clear.frame(height: 0)
            if let ready = session.readiness {
                Button {
                    session.navigate(session.index?.computerPath ?? "computer")
                    close()
                } label: {
                    HStack(spacing: 0) {
                        GlyphIcon("laptop", size: 13).padding(.trailing, 5).accessibilityHidden(true)
                        // The computer's name is shortened first, never the state.
                        let words = ui.spaced(ui("On \(ready.computer)"))
                        Text(verbatim: words).lineLimit(1).truncationMode(.tail)
                        if let state { Text(verbatim: " · " + state).foregroundStyle(ready.label == "alwaysOn" ? Theme.allowed : Theme.workspaceSecondary).fixedSize() }
                    }
                    .pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).padding(.horizontal, 4).padding(.bottom, 8).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("workspace.where")
            }
        }
        .task(id: "\(session.hostRevision).\(session.computerRevision).\(session.reload).\(session.index?.alwaysOn == true)") { await session.readReadiness() }
    }
}

/// The details of a card stand beside the chat, which makes room for them; in a narrow window they are a sheet.
struct WorkspaceCardShelf: ViewModifier {
    let session: WorkspaceSession
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var width: CGFloat = 0

    func body(content: Content) -> some View {
        let beside = width >= 700, shown = session.shownCard
        HStack(spacing: 0) {
            content
            if beside, let shown {
                WorkspaceCardPanel(shown: shown, session: session) { session.shownCard = nil }.id(shown.id)
                    .frame(width: 400).shadow(color: .black.opacity(0.16), radius: 16, x: -4)
                    .transition(reduced ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: reduced ? 0 : 0.2), value: shown)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .sheet(item: Binding(get: { beside ? nil : session.shownCard }, set: { if $0 == nil { session.shownCard = nil } })) { shown in
            WorkspaceCardPanel(shown: shown, session: session) { session.shownCard = nil }
                #if os(macOS)
                .frame(width: 400, height: 560)
                #else
                .presentationDetents([.medium, .large])
                #endif
        }
    }
}

#if os(macOS)
/// Files dropped on the chat, and files or a picture pasted into its message box.
struct DroppedFiles: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let covered, editing: Bool
    let attach: ([URL], WorkspaceSession.Destination) -> Void
    @State private var over = false
    @State private var watch: Any?

    private var place: WorkspaceSession.Destination? {
        covered || session.sending || session.loading || session.messageEdit != nil || session.pendingRerun != nil || session.delivery != nil || session.files.count >= WorkspaceClient.Attachment.limit ? nil : session.destination
    }

    func body(content: Content) -> some View {
        content
            .dropDestination(for: URL.self) { urls, _ in
                let files = urls.filter(\.isFileURL)
                guard let place, !files.isEmpty else { return false }
                attach(files, place)
                return true
            } isTargeted: { over = $0 && place != nil }
            .overlay {
                if over {
                    RoundedRectangle(cornerRadius: 24).strokeBorder(session.palette.fill, style: StrokeStyle(lineWidth: 2, dash: [7, 6]))
                        .background(Color.workspaceBackground.opacity(0.86), in: RoundedRectangle(cornerRadius: 24))
                        .overlay { Label { Text(ui("Drop to attach")).pageText(17, 24, .medium) } icon: { GlyphIcon("clip", size: 20) }.foregroundStyle(Theme.text) }
                        .padding(12).allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .onChange(of: editing, initial: true) { _, on in if on { begin() } else { end() } }
            .onDisappear(perform: end)
    }

    private func begin() {
        guard watch == nil else { return }
        watch = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers?.lowercased() == "v",
                  let place, let files = Self.pasted() else { return event }
            attach(files, place)
            return nil
        }
    }
    private func end() { if let watch { NSEvent.removeMonitor(watch) }; watch = nil }

    /// Files that were copied, or a picture as a file of its own. Words are the box's own business.
    static func pasted(_ board: NSPasteboard = .general) -> [URL]? {
        if let files = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !files.isEmpty { return files }
        guard board.string(forType: .string) == nil, let type = board.availableType(from: [.png, .tiff]), let data = board.data(forType: type),
              let png = type == .png ? data : NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]) else { return nil }
        let folder = FileManager.default.temporaryDirectory.appending(path: "pasted-" + UUID().uuidString), file = folder.appending(path: "Pasted Image.png")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try png.write(to: file)
            return [file]
        } catch { return nil }
    }
}
#endif
