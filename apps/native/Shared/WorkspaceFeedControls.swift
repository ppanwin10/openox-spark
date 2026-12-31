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
        VStack(alignment: .leading, spacing: 12) {
            if let model, model.matches(prompt.review?.model) {
                let level = prompt.review?.model?.thinkingLevel.map { WorkspaceClient.modelLevelName($0, levels: model.levels, ui: ui) }
                note([model.name, model.connection, level].compactMap { $0 }.joined(separator: " · ")).accessibilityIdentifier("workspace.feed-model")
            } else if modelProblem { note(ui("Couldn’t verify the default model.")) }
            else if prompt.review != nil, prompt.review?.model == nil { note(ui("Choose a model")) }
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                Button { edit(prompt) } label: { HStack(spacing: 8) { GlyphIcon("pencil", size: 16); Text(ui("Edit")) } }
                    .buttonStyle(PageButtonStyle(height: 44, back: Theme.raisedButton)).accessibilityIdentifier("workspace.feed-edit")
                if working {
                    HStack(spacing: 8) { ProgressView().controlSize(.small); Text(ui("Generating…")).pageText(14, 20) }
                        .frame(minHeight: 44).accessibilityIdentifier("workspace.feed-running")
                } else if prompt.review != nil, run?.awaitingDecision != true, run?.status != .unavailable {
                    if prompt.review?.model == nil || modelProblem {
                        Button(ui("Choose a model")) { choosing = true }
                            .buttonStyle(PageButtonStyle(kind: .primary, height: 44, accent: session.palette)).accessibilityIdentifier("workspace.feed-models")
                    } else {
                        Button(run?.status == .unknown ? ui("Start again") : ui("Generate")) {
                            if run?.status == .unknown { confirming = true } else { perform(.generate) }
                        }
                        .buttonStyle(PageButtonStyle(kind: .primary, height: 44, accent: session.palette))
                        .disabled(model?.matches(prompt.review?.model) != true).accessibilityIdentifier("workspace.feed-generate")
                    }
                }
            }
            .disabled(session.feedAttempt != nil)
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

    private func note(_ words: String) -> some View {
        Text(verbatim: words).pageText(12, 18).foregroundStyle(Theme.text.opacity(0.72)).fixedSize(horizontal: false, vertical: true)
    }

    private func perform(_ action: WorkspaceSession.FeedAction) {
        Task { await session.updateFeed(action, from: prompt) }
    }
}

/// A request that may not have reached the Host.
struct WorkspaceFeedRecovery: View {
    @Environment(\.workspaceStrings) private var ui
    let attempt: WorkspaceSession.FeedAttempt
    let prompt: WorkspaceClient.FeedPrompt
    let session: WorkspaceSession

    var body: some View {
        let message = switch attempt.recovery {
        case .check: ui("The request may already be running. Checking won’t start another one.")
        case .failed: ui("Couldn’t check this request. Try checking again.")
        case .missing: ui("No receipt yet. You can check again or retry the same request.")
        }
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: message).pageText(14, 22).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.feed-recovery")
            generationActions {
                generationButton("check", ui("Check result"), accent: attempt.recovery == .missing ? nil : session.palette) { perform(.check) }
                if attempt.recovery == .missing {
                    generationButton("retry", ui("Retry request"), accent: session.palette) { perform(.retry) }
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
        VStack(alignment: .leading, spacing: 8) { content() }
    }
}

/// `accent`: the one that is meant to be pressed.
private func generationButton(_ id: String, _ title: String, page: WorkspaceClient.Page = .feed,
                              accent: WorkspaceAppearance.Accent? = nil, action: @escaping () -> Void) -> some View {
    Button(title, action: action).buttonStyle(PageButtonStyle(kind: accent == nil ? .secondary : .primary, accent: accent ?? .auto))
        .accessibilityIdentifier("workspace.\(page.id)-\(id)")
}

struct WorkspaceGenerationControls: View {
    @Environment(\.workspaceStrings) private var ui
    let source: WorkspaceClient.Generation
    let session: WorkspaceSession
    @State private var choosing = false

    private var run: WorkspaceClient.Generation.Run { source.run }
    private var canRecover: Bool {
        guard let client = session.client, session.uses(client), client.matchesAccessHost(session.host),
              client.chatScope == source.scope, session.shown == run.kind, session.index?.modelChoice == true else { return false }
        return !session.saving && !session.sending && !session.loading && session.generationDecision == nil &&
            session.editingFeed == nil && (run.kind != .feed || session.feedAttempt == nil)
    }

    var body: some View {
        Group {
            if let issue = run.modelFailure {
                WorkspaceModelFailure(issue: issue, detail: run.error, id: run.kind.id, forUpdates: true,
                                      changed: run.modelChanged == true, enabled: canRecover, accent: session.palette) { action in
                    guard canRecover else { return }
                    switch action {
                    case .choose: choosing = true
                    case .settings: session.navigate("settings/models")
                    case .newChat: session.select(.new)
                    }
                }
                .id(run.id).modifier(FailureCard())
            } else if run.status == .failed {
                VStack(alignment: .leading, spacing: 6) {
                    Text(ui("This update didn’t finish")).pageText(17, 22, .semibold).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.\(run.kind.id)-status")
                    Text(ui("Try again, or choose another model.")).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                    if let error = run.error, !error.isEmpty { TechnicalDetails(text: error, id: run.kind.id) }
                    generationActions {
                        Button(ui("Choose model")) { choosing = true }.buttonStyle(PageButtonStyle(height: 44)).disabled(!canRecover)
                            .accessibilityIdentifier("workspace.\(run.kind.id)-models")
                    }
                    .padding(.top, 6)
                }
                .modifier(FailureCard())
            } else if status != nil || run.awaitingDecision == true || run.status == .running {
                VStack(alignment: .leading, spacing: 12) {
                    if let status {
                        Text(verbatim: status).pageText(14, 22).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("workspace.\(run.kind.id)-status")
                    }
                    generationActions {
                        if run.awaitingDecision == true {
                            generationButton("review", ui("Review request"), page: run.kind, accent: session.palette) { perform(.review) }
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
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(isPresented: $choosing, onDismiss: { session.reload += 1 }) {
            WorkspaceModelPicker(session: session, forNewChats: true, recovering: true)
        }
    }

    private var status: String? {
        if run.awaitingDecision == true { return ui("Needs your decision") }
        return switch run.status {
        case .preparing, .running: run.kind == .feed ? nil : ui("Generating…")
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

/// Something that went wrong, said on a page.
struct FailureCard: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(.horizontal, 17).padding(.vertical, 15).frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
    }
}

struct TechnicalDetails: View {
    @Environment(\.workspaceStrings) private var ui
    let text, id: String
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 4) {
                    Image(systemName: "arrowtriangle.right.fill").font(.system(size: 8)).rotationEffect(.degrees(expanded ? 90 : 0)).accessibilityHidden(true)
                    Text(ui("Technical details")).pageText(13, 18)
                }
                .foregroundStyle(Theme.workspaceSecondary).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.details.\(id)")
            if expanded {
                Text(verbatim: text).font(.system(size: 13, design: .monospaced)).lineSpacing(4).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled)
                    .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12)).accessibilityIdentifier("workspace.diagnostic.\(id)")
            }
        }
    }
}
