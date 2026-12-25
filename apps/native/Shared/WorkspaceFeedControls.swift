import SwiftUI

struct WorkspaceFeedControls: View {
    @Environment(\.workspaceStrings) private var ui
    let prompt: WorkspaceClient.FeedPrompt
    let session: WorkspaceSession
    let edit: (WorkspaceClient.FeedPrompt) -> Void
    @State private var model: WorkspaceClient.ModelOption?
    @State private var modelProblem = false
    @State private var choosing = false
    @State private var confirming = false

    private var run: WorkspaceClient.Generation.Run? { prompt.run }
    private var working: Bool { run?.active == true && run?.awaitingDecision != true }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let attempt = session.feedAttempt {
                recovery(attempt)
            } else {
                if let model, model.matches(prompt.review?.model) {
                    let level = prompt.review?.model?.thinkingLevel.map { WorkspaceClient.modelLevelName($0, levels: model.levels, ui: ui) }
                    Text(verbatim: [model.name, model.connection, level].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.feed-model")
                } else if modelProblem {
                    Text(ui("Couldn’t verify the default model.")).font(.callout)
                }
                generationActions {
                    WorkspaceAction(title: ui("Open full workspace"), icon: "arrow.up.forward", id: "feed-prompt", size: 44) {
                        session.openFull("feed")
                    }
                    generationButton("edit", ui("Edit")) { edit(prompt) }
                    if working {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(ui("Generating…"))
                        }
                        .frame(minHeight: 44).accessibilityIdentifier("workspace.feed-running")
                    } else if run?.awaitingDecision != true && run?.status != .unavailable {
                        if prompt.review?.model == nil || modelProblem {
                            if run?.modelFailure == nil || run?.modelFailure == .unknown {
                                generationButton("models", ui("Choose a model"), primary: true) { choosing = true }
                            }
                        } else {
                            generationButton("generate", run?.status == .unknown ? ui("Start again") : ui("Generate"), primary: true) {
                                if run?.status == .unknown { confirming = true } else { perform(.generate) }
                            }
                            .disabled(model?.matches(prompt.review?.model) != true)
                        }
                    }
                }
                if let run {
                    WorkspaceGenerationControls(source: .init(scope: prompt.scope, run: run), session: session, showsProgress: false)
                }
            }
        }
        .task(id: prompt.review) { await loadModel() }
        .sheet(isPresented: $choosing, onDismiss: { session.reload += 1 }) {
            WorkspaceModelPicker(session: session, forNewChats: true)
        }
        .alert(ui("Start another Feed request?"), isPresented: $confirming) {
            Button(ui("Start again")) { perform(.generate) }.accessibilityIdentifier("workspace.feed-again")
            Button(ui("Cancel"), role: .cancel) {}
        } message: {
            Text(ui("The previous request may have run. Starting again may use more of your model allowance."))
        }
    }

    private func loadModel() async {
        model = nil
        modelProblem = false
        guard let proposed = prompt.review?.model, let client = session.client, session.uses(client) else { return }
        do {
            let catalog = try await client.models()
            guard !Task.isCancelled, session.uses(client) else { return }
            guard catalog.current == proposed, catalog.offers(proposed),
                  let choice = catalog.choices.first(where: { $0.matches(proposed) }) else { throw WorkspaceClient.Issue.route }
            model = choice
        } catch {
            guard !Task.isCancelled, session.uses(client) else { return }
            session.accessFailed(error, from: client)
            modelProblem = true
        }
    }

    private func recovery(_ attempt: WorkspaceSession.FeedAttempt) -> some View {
        let message = switch attempt.recovery {
        case .check: ui("The request may already be running. Checking won’t start another one.")
        case .failed: ui("Couldn’t check this request. Try checking again.")
        case .missing: ui("No receipt yet. You can check again or retry the same request.")
        }
        return VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: message).font(.callout).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.feed-recovery")
            generationActions {
                generationButton("check", ui("Check result"), primary: true) { perform(.check) }
                if attempt.recovery == .missing {
                    generationButton("retry", ui("Retry request")) { perform(.retry) }
                    generationButton("cancel-request", ui("Cancel")) { perform(.cancel) }
                }
            }
        }
    }

    private func perform(_ action: WorkspaceSession.FeedAction) {
        Task { await session.updateFeed(action, from: prompt) }
    }
}

private func generationActions<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    ViewThatFits(in: .horizontal) {
        HStack(spacing: 12) { content() }
        VStack(alignment: .trailing, spacing: 8) { content() }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .font(.callout.weight(.medium)).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
}

private func generationButton(_ id: String, _ title: String, page: WorkspaceClient.Page = .feed,
                              primary: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
        Text(verbatim: title).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 14).padding(.vertical, 8).frame(minWidth: 44, minHeight: 44)
            .foregroundStyle(primary ? Color.workspaceBackground : Theme.text)
            .background(primary ? Theme.text : Color.workspaceBackground, in: Capsule())
            .contentShape(Rectangle())
    }
    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(page.id)-\(id)")
}

struct WorkspaceGenerationControls: View {
    @Environment(\.workspaceStrings) private var ui
    let source: WorkspaceClient.Generation
    let session: WorkspaceSession
    var showsProgress = true
    @State private var choosing = false

    private var run: WorkspaceClient.Generation.Run { source.run }
    private var canRecover: Bool {
        guard let client = session.client, session.uses(client), client.matchesAccessHost(session.host),
              client.chatScope == source.scope, session.page == run.kind, session.index?.modelChoice == true else { return false }
        return !session.saving && !session.sending && !session.loading && session.generationDecision == nil &&
            session.editingFeed == nil && (run.kind != .feed || session.feedAttempt == nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let issue = run.modelFailure {
                WorkspaceModelFailure(issue: issue, detail: run.error, id: run.kind.id, forUpdates: true,
                                      changed: run.modelChanged == true, enabled: canRecover) { action in
                    guard canRecover else { return }
                    switch action {
                    case .choose: choosing = true
                    case .settings: session.openFull("settings/models")
                    case .full: session.openFull(run.kind.path)
                    case .newChat: session.select(.new)
                    }
                }
                .id(run.id)
            } else if let status {
                Text(verbatim: status).font(.callout).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.\(run.kind.id)-status")
            }
            generationActions {
                if run.awaitingDecision == true {
                    generationButton("review", ui("Review request"), page: run.kind, primary: true) { perform(.review) }
                } else if run.status == .unavailable {
                    generationButton("refresh", ui("Refresh"), page: run.kind) { session.reload += 1 }
                } else if run.conversationId != nil {
                    generationButton("open", ui("Open generation chat"), page: run.kind) { perform(.open) }
                }
                if run.status == .running {
                    generationButton("stop", ui("Stop"), page: run.kind) { perform(.stop) }
                }
            }
        }
        .sheet(isPresented: $choosing, onDismiss: { session.reload += 1 }) {
            WorkspaceModelPicker(session: session, forNewChats: true, recovering: true)
        }
    }

    private var status: String? {
        if run.awaitingDecision == true { return ui("Needs your decision") }
        return switch run.status {
        case .preparing, .running: showsProgress ? ui("Generating…") : nil
        case .completed: run.kind == .feed ? ui("Feed updated") : nil
        case .noUpdate: ui("No items published this time.")
        case .incomplete: run.kind == .ideas ? ui("The request ended without saving any ideas.") :
            ui("The request ended without publishing any posts.")
        case .failed: run.kind == .ideas ? ui("Couldn’t update Ideas.") : ui("Feed update failed.")
        case .cancelled: ui("Generation stopped")
        case .unknown: run.conversationId == nil ? ui("The request wasn’t confirmed. There’s no linked chat.") :
            ui("The request wasn’t confirmed. Check the original chat before starting again.")
        case .unavailable: ui("The generation chat is unavailable.")
        }
    }

    private func perform(_ action: WorkspaceSession.GenerationAction) {
        Task { await session.updateGeneration(action, from: source) }
    }
}

struct WorkspaceGenerationDecision: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let decision: WorkspaceClient.Generation.Decision
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let page = decision.source.run.kind.id
        VStack(spacing: 8) {
            HStack {
                Text(ui("Review request")).font(.headline)
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "\(page)-close-review", size: 44) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                if let pending = decision.chat.pendingPrompt, let block = decision.chat.decision {
                    WorkspaceDecisionCard(session: session, chat: decision.chat, prompt: pending, block: block, review: decision)
                } else {
                    Button(ui("Open generation chat")) {
                        session.generationDecision = nil
                        Task { await session.updateGeneration(.open, from: decision.source) }
                    }
                    .buttonStyle(PillButtonStyle()).accessibilityIdentifier("workspace.\(page)-open-review")
                }
            }
        }
        .padding(18).interactiveDismissDisabled(session.sending).disabled(session.sending)
        #if os(macOS)
        .frame(width: 520, height: 520)
        #endif
    }
}
