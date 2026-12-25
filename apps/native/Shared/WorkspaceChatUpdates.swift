import SwiftUI

struct WorkspaceUnreadCount: View {
    @Environment(\.workspaceStrings) private var ui
    let count: Int

    var body: some View {
        Text(verbatim: count.formatted())
            .font(.caption.weight(.semibold)).monospacedDigit().fixedSize()
            .padding(.horizontal, 8).padding(.vertical, 4).frame(minWidth: 24)
            .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule())
            .accessibilityLabel(ui("Unread updates: \(count.formatted())"))
    }
}

struct WorkspaceChatUpdate: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.AgentUpdate
    let open: () -> Void

    var body: some View {
        let reminder = item.tag.lowercased().hasPrefix("todo-")
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack { heading(reminder); Spacer(minLength: 12); Text(verbatim: item.status(ui)) }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 6) { heading(reminder); Text(verbatim: item.status(ui)) }
            }
            .font(.footnote).foregroundStyle(Theme.secondaryText)
            Text(verbatim: reminder ? item.body : item.title).font(.body.weight(.semibold))
            if !reminder { Text(verbatim: item.body).font(.body) }
            Text(verbatim: item.occurred.formatted(date: .abbreviated, time: .shortened))
                .font(.footnote).foregroundStyle(Theme.secondaryText)
            Button(action: open) {
                Text(ui("Update details")).font(.callout.weight(.medium))
                    .multilineTextAlignment(.center).padding(.horizontal, 16).padding(.vertical, 8)
                    .frame(minHeight: Theme.buttonHeight)
                    .background(Color.workspaceBackground, in: Capsule()).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.chat-update.\(item.id)")
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading).padding(16)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { [.card(item.id): $0] }
    }

    private func heading(_ reminder: Bool) -> some View {
        Label(reminder ? ui("Reminder") : ui("Goal progress"),
              systemImage: reminder ? "clock" : "bubble.left")
    }
}

struct WorkspaceChatReadProblem: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let problem: WorkspaceSession.ReadProblem

    var body: some View {
        let message: String = switch problem {
        case .unavailable: ui("Update unavailable")
        case .uncertain: ui("Read status unknown")
        case .unread: ui("Unread")
        }
        let checking = if case .uncertain = problem { true } else { false }
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { label(message); action(checking) }.fixedSize(horizontal: true, vertical: false)
            VStack(spacing: 4) { label(message); action(checking) }
        }
        .font(.callout).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }

    private func label(_ message: String) -> some View {
        Text(verbatim: message).accessibilityIdentifier("workspace.chat-read-status")
    }

    private func action(_ checking: Bool) -> some View {
        Button { Task { await session.recoverRead() } } label: {
            Text(checking ? ui("Check read state") : ui("Try Again"))
                .fontWeight(.medium).padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: Theme.buttonHeight)
                .background(Theme.surface, in: Capsule()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(session.checkingRead)
        .accessibilityIdentifier("workspace.chat-read-retry")
    }
}

struct WorkspaceChatBounds: PreferenceKey {
    enum Target: Hashable { case result, card(String) }
    static let defaultValue: [Target: Anchor<CGRect>] = [:]

    static func reduce(value: inout [Target: Anchor<CGRect>], nextValue: () -> [Target: Anchor<CGRect>]) {
        value.merge(nextValue()) { _, next in next }
    }
}

struct WorkspaceChatReadObserver: View {
    private struct Visible: Equatable {
        let request: Int
        let receipt: WorkspaceClient.ChatRead
    }

    let session: WorkspaceSession
    let frames: WorkspaceChatBounds.Value
    let covered: Bool
    @Environment(\.scenePhase) private var phase
    #if os(macOS)
    @Environment(\.controlActiveState) private var controlState
    #else
    @State private var surface = UIView()

    private struct Surface: UIViewRepresentable {
        let view: UIView
        func makeUIView(context: Context) -> UIView { view }
        func updateUIView(_ uiView: UIView, context: Context) {}
    }
    #endif

    private var foreground: Bool {
        #if os(macOS)
        guard controlState == .key, let window = NSApp.keyWindow, window.attachedSheet == nil,
              window.occlusionState.contains(.visible) else { return false }
        #else
        guard let window = surface.window, window.isKeyWindow, let front = window.rootViewController?.topmost,
              !front.isBeingDismissed, !front.isBeingPresented, let view = front.viewIfLoaded,
              surface.isDescendant(of: view) else { return false }
        #endif
        return phase == .active
    }

    var body: some View {
        GeometryReader { proxy in
            let visible = selection(in: proxy)
            Color.clear
                #if os(iOS)
                .background { Surface(view: surface) }
                #endif
                .task(id: visible) {
                    guard let visible else { return }
                    while !Task.isCancelled {
                        let active = foreground
                        do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
                        if active && foreground {
                            session.acknowledge(visible.receipt, request: visible.request)
                            return
                        }
                    }
                }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }

    private func selection(in proxy: GeometryProxy) -> Visible? {
        #if os(macOS)
        guard controlState == .key else { return nil }
        #endif
        guard !covered, phase == .active, session.canAcknowledge, let updates = session.chatUpdates else { return nil }
        let viewport = CGRect(origin: .zero, size: proxy.size)
        var cards = Set<String>()
        var latest = false
        for (target, anchor) in frames {
            let frame = proxy[anchor]
            guard !frame.isEmpty else { continue }
            switch target {
            case .result:
                latest = viewport.contains(frame) || session.chat?.pendingPrompt == nil &&
                    frame.maxY <= viewport.maxY && frame.intersection(viewport).height >= 44
            case .card(let id):
                if viewport.contains(frame) { cards.insert(id) }
            }
        }
        guard let receipt = updates.receipt(latest: latest, visible: cards) else { return nil }
        return Visible(request: session.chatRequest, receipt: receipt)
    }
}
