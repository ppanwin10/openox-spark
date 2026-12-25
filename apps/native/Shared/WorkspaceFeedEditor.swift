import SwiftUI

struct WorkspaceFeedEditor: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Mode { case edit, check, conflict }
    private enum Confirmation { case discard, reload }
    let session: WorkspaceSession
    let changed: () -> Void
    @State private var original: WorkspaceClient.FeedPrompt
    @State private var text: String
    @State private var mode = Mode.edit
    @State private var working = false
    @State private var problem: String?
    @State private var confirm: Confirmation?
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool

    init(prompt: WorkspaceClient.FeedPrompt, session: WorkspaceSession, changed: @escaping () -> Void) {
        self.session = session
        self.changed = changed
        _original = State(initialValue: prompt)
        _text = State(initialValue: prompt.text)
    }

    private var dirty: Bool { !original.hasText(text) }
    private var disconnected: Bool { session.index == nil && session.problem != nil }
    private var busy: Bool { working || (disconnected && session.loading) }
    private var canApply: Bool { disconnected || mode != .edit || original.canSave(text) }
    private var action: String {
        if disconnected { return ui("Reconnect") }
        return switch mode {
        case .edit: ui("Save")
        case .check: ui("Check result")
        case .conflict: ui("Reload")
        }
    }

    var body: some View {
        form
            .foregroundStyle(Theme.text)
            .disabled(busy).interactiveDismissDisabled(busy || dirty)
            .alert(confirm == .reload ? ui("Discard changes and reload?") : ui("Discard changes?"),
                   isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { choice in
                if choice == .reload {
                    Button(ui("Reload"), role: .destructive) { perform(.conflict) }
                        .accessibilityIdentifier("workspace.feed-reload")
                } else {
                    Button(ui("Discard"), role: .destructive) { dismiss() }
                        .accessibilityIdentifier("workspace.feed-discard")
                }
                Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.feed-keep")
            }
    }

    private func cancel() {
        if dirty { confirm = .discard } else { dismiss() }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            Button(action: cancel) {
                Text(ui("Cancel"))
                    .frame(minWidth: 44, minHeight: 44)
                    #if os(macOS)
                    .frame(maxWidth: .infinity).font(.system(size: 14, weight: .medium))
                    .background(Theme.text.opacity(0.12), in: Capsule())
                    #endif
                    .contentShape(Rectangle())
            }
            .keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.feed-cancel")
            #if os(iOS)
            Spacer(minLength: 0)
            if busy { ProgressView().controlSize(.small) }
            #endif
            Button {
                if disconnected { session.reload += 1 }
                else if mode == .conflict { confirm = .reload }
                else { perform(mode) }
            } label: {
                Text(verbatim: action).fontWeight(.semibold)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    #if os(macOS)
                    .foregroundStyle(.black)
                    #endif
            }
            .disabled(!canApply)
            #if os(macOS)
            .buttonStyle(PillButtonStyle())
            .keyboardShortcut(mode == .edit && !disconnected ? KeyboardShortcut("s", modifiers: .command) : nil)
            #else
            .opacity(canApply ? 1 : 0.45)
            #endif
            .accessibilityIdentifier("workspace.feed-apply")
        }
        .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    @ViewBuilder private var guidance: some View {
        if dirty && !original.canSave(text) {
            Text(ui("Enter up to 2,000 characters. The prompt can’t be blank."))
        }
        Text(ui("Saving updates your Feed instructions only. It doesn’t generate posts."))
            .foregroundStyle(Theme.secondaryText)
    }

    @ViewBuilder private var feedback: some View {
        if disconnected {
            Text(ui("Connection lost. Your edits are still here. Reconnect to continue."))
                .font(.callout).accessibilityIdentifier("workspace.feed-disconnected")
        } else if let problem {
            Text(verbatim: problem).font(.callout).textSelection(.enabled)
                .accessibilityIdentifier("workspace.feed-problem")
        }
    }

    private var form: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(ui("Feed instructions")).font(.system(size: 18, weight: .semibold)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if busy { ProgressView().controlSize(.small) }
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "feed-close", size: 44, glyph: 13, action: cancel)
                    .background(Theme.text.opacity(0.1).frame(width: 28, height: 28).clipShape(Circle()))
            }
            .padding(.trailing, -8)
            guidance.font(.system(size: 16)).fixedSize(horizontal: false, vertical: true)
            feedback.padding(.top, 10)
            TextEditor(text: $text)
                .font(.system(size: 14)).scrollContentBackground(.hidden)
                .focused($focused).disabled(disconnected || mode != .edit)
                .accessibilityLabel(ui("Your feed prompt"))
                .accessibilityIdentifier("workspace.feed-text")
                .padding(.horizontal, 8).padding(.vertical, 12)
                .background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(focused ? Theme.accent : Theme.outline, lineWidth: focused ? 2 : 1).allowsHitTesting(false)
                }
                .padding(.vertical, 16)
            actions
        }
        .defaultFocus($focused, true)
        .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 20)
        .frame(width: 512, height: 460)
        .background(Theme.surface)
        .accessibilityElement(children: .contain)
        #else
        VStack(spacing: 0) {
            actions.padding(.horizontal, 20).padding(.top, 10)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(ui("Feed instructions")).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                    feedback
                    TextField(ui("Your feed prompt"), text: $text, axis: .vertical)
                        .textFieldStyle(.plain).lineLimit(6...12).focused($focused).disabled(disconnected || mode != .edit)
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .contentShape(Rectangle()).onTapGesture { if !disconnected && mode == .edit { focused = true } }
                        .accessibilityLabel(ui("Your feed prompt"))
                        .accessibilityIdentifier("workspace.feed-text")
                    guidance.font(.callout)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20).padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.workspaceBackground)
        .onAppear { focused = !disconnected && mode == .edit }
        #endif
    }

    private func perform(_ request: Mode) {
        guard !busy, mode == request, session.index != nil, let client = session.client, session.uses(client),
              client.matchesAccessHost(session.host), client.chatScope == original.scope else {
            problem = ui.error(WorkspaceClient.Issue.replaced)
            return
        }
        focused = false
        working = true
        problem = nil
        Task {
            defer { working = false }
            do {
                switch request {
                case .edit:
                    _ = try await client.saveFeedPrompt(original, text: text)
                case .check:
                    let result = try await client.checkFeedPrompt(original, text: text)
                    guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
                    switch result {
                    case .matches: break
                    case .unchanged:
                        mode = .edit
                        problem = ui("The saved instructions are unchanged. Your edits are still here.")
                        return
                    case .changed:
                        conflict()
                        return
                    }
                case .conflict:
                    let current = try await client.feedPrompt()
                    guard session.uses(client), current.scope == original.scope else { throw WorkspaceClient.Issue.replaced }
                    original = current
                    text = current.text
                    mode = .edit
                    changed()
                    return
                }
                guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
                changed()
                dismiss()
            } catch {
                session.accessFailed(error, from: client)
                let failure = error as? ComputerAPI.Failure
                if request == .edit && failure?.status == 409 { conflict() }
                else if request == .edit && (failure?.deliveryUncertain == true ||
                    error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed) {
                    mode = .check
                    problem = ui("Save not confirmed. Check the result before making another change.")
                } else if request != .edit {
                    problem = ui("Couldn’t read the latest instructions. Your edits are still here.")
                } else { problem = ui.error(error) }
            }
        }
    }

    private func conflict() {
        mode = .conflict
        problem = ui("The Feed instructions changed elsewhere. Reload to see the latest version.")
    }
}
