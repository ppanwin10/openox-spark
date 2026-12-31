import SwiftUI

/// What the person wrote while the chat works, waiting to be read or sent.
struct WorkspaceWaitingMessage: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let item: WorkspaceClient.Chat.Queued
    let chatID: Int
    var open: (String) -> Void = { _ in }

    private var held: Bool { item.manual == true || item.held == true }

    var body: some View {
        WorkspaceWaitingBubble(text: item.text, files: item.files, id: item.id, open: open) {
            WaitingWords(ui[held ? "queueHeld" : item.steer == true ? "steerWaiting" : "connQueueBusy"])
            Button { Task { await session.takeBack(item, in: chatID) } } label: { WaitingWords(ui[held ? "queueReturn" : "connQueuedCancel"], pressed: true) }
                .buttonStyle(WorkspacePress()).disabled(session.sending || session.delivery != nil).accessibilityIdentifier("workspace.take-back.\(item.id)")
        }
    }
}

/// What was just sent, until the chat has it; and where it stands if nobody can say whether it arrived.
struct WorkspaceUnsentMessage: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let text: String
    let files: [String]
    let delivery: WorkspaceSession.Delivery?
    @State private var reviewing = false

    var body: some View {
        if delivery == nil {
            VStack(alignment: .trailing, spacing: 6) {
                if !files.isEmpty { WorkspaceSentFiles(paths: files, blockID: "unsent") { _ in } }
                if !text.isEmpty { WorkspaceMessageText(text: text, mine: true).modifier(SentWidth()) }
            }
            .frame(maxWidth: .infinity, alignment: .trailing).accessibilityIdentifier("workspace.sending")
        } else {
            WorkspaceWaitingBubble(text: text, files: files, id: "unsent") {
                if case .retry(let request) = delivery {
                    WaitingWords(ui["connQueuedFailed"], failed: true)
                    action(ui["connQueuedRetry"], "retry-original") { Task { await session.submit(retry: request) } }.disabled(session.retryRequest == nil)
                    action(ui["connQueuedCancel"], "review-waiting") { session.returnUnsent() }
                } else {
                    WaitingWords(ui["deviceReceiptUnknown"])
                    action(ui["mrCheckResult"], "check-delivery") { Task { await session.submit() } }
                    action(ui["deviceRouteReview"], "review-waiting") { reviewing = true }
                }
            }
            .alert(ui["deviceRouteReview"], isPresented: $reviewing) {
                Button(ui["cancel"], role: .cancel) {}
                Button(ui["deviceRouteReview"]) { session.returnUnsent() }.accessibilityIdentifier("workspace.review-waiting-confirm")
            } message: { Text(page: ui["deviceReceiptReview"]) }
        }
    }

    private func action(_ title: String, _ id: String, run: @escaping () -> Void) -> some View {
        Button(action: run) { WaitingWords(title, pressed: true) }.buttonStyle(WorkspacePress()).fixedSize().accessibilityIdentifier("workspace.\(id)")
    }
}

/// As wide as a sent message may be.
struct SentWidth: ViewModifier {
    func body(content: Content) -> some View {
        content.containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in max(0, min(700, width - 32)) * (width <= 700 ? 0.85 : 0.7) }
    }
}

/// The words below a waiting message, and what can be done about it.
struct WaitingWords: View {
    let text: String
    var pressed = false
    var failed = false
    init(_ text: String, pressed: Bool = false, failed: Bool = false) { self.text = text; self.pressed = pressed; self.failed = failed }

    var body: some View {
        Text(page: text).underline(pressed).pageText(13, 18).foregroundStyle(pressed ? WorkspaceAppearance.Accent.auto.words : failed ? Theme.runDanger : Theme.workspaceSecondary)
            .fixedSize(horizontal: false, vertical: true).contentShape(Rectangle().inset(by: pressed ? -8 : 0))
    }
}

/// A message that isn't in the chat yet: its bubble, paler, with where it stands below.
struct WorkspaceWaitingBubble<Status: View>: View {
    let text: String
    let files: [String]
    let id: String
    var open: (String) -> Void = { _ in }
    @ViewBuilder let status: () -> Status

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !files.isEmpty { WorkspaceSentFiles(paths: files, blockID: id, openFile: open) }
            if !text.isEmpty {
                WorkspaceMessageText(text: text, mine: true).compositingGroup().opacity(0.62).modifier(SentWidth())
            }
            HStack(alignment: .firstTextBaseline, spacing: 12, content: status).padding(.top, 4)
        }
        .frame(maxWidth: .infinity, alignment: .trailing).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.waiting.\(id)")
    }
}

/// The agent works, and nothing it says is on its way yet.
struct WorkspaceWorkingDots: View {
    @Environment(\.workspaceStrings) private var interface
    @Environment(\.accessibilityReduceMotion) private var still
    let language: String?

    /// Up and back in the first six tenths of each turn, and at rest for the others; each dot a little after the one before it.
    private func rise(_ time: TimeInterval, _ index: Int) -> CGFloat {
        let turn = (time - Double(index) * 0.15).truncatingRemainder(dividingBy: 1.2) / 1.2, part = turn < 0.3 ? turn / 0.3 : turn < 0.6 ? (0.6 - turn) / 0.3 : 0
        return part * part * (3 - 2 * part)
    }

    var body: some View {
        let ui = WorkspaceClient.Block.Kind.language(language).map(WorkspaceStrings.init(language:)) ?? interface
        TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { frame in
            HStack(spacing: 5) {
                ForEach(0..<3, id: \.self) { index in
                    let rise = still ? 0 : rise(frame.date.timeIntervalSinceReferenceDate, index)
                    Circle().fill(Color(light: 0x8A8B8D, dark: 0x9A9B9E)).frame(width: 7, height: 7).opacity(still ? 0.7 : 0.45 + 0.55 * rise).offset(y: -3 * rise)
                }
            }
        }
        .padding(.horizontal, 16).frame(height: 44).background(Theme.replyBubble, in: Capsule())
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore).accessibilityLabel(ui["statusThinking"]).accessibilityIdentifier("workspace.working")
    }
}
