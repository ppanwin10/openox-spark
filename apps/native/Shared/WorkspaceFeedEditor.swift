import SwiftUI

struct WorkspaceFeedEditor: View {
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

    private var dirty: Bool { text != original.text }
    private var action: String {
        switch mode {
        case .edit: String(localized: "Save")
        case .check: String(localized: "Check result")
        case .conflict: String(localized: "Reload")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { if dirty { confirm = .discard } else { dismiss() } } label: {
                    Text(String(localized: "Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("workspace.feed-cancel")
                Spacer(minLength: 0)
                if working { ProgressView().controlSize(.small) }
                Button {
                    if mode == .conflict { confirm = .reload }
                    else { perform(mode) }
                } label: {
                    Text(verbatim: action).fontWeight(.semibold)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .disabled(mode == .edit && !original.canSave(text))
                .opacity(mode == .edit && !original.canSave(text) ? 0.45 : 1)
                .accessibilityIdentifier("workspace.feed-apply")
            }
            .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 20).padding(.top, 10)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(String(localized: "Feed instructions")).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                    if let problem {
                        Text(verbatim: problem).font(.callout).textSelection(.enabled)
                            .accessibilityIdentifier("workspace.feed-problem")
                    }
                    TextField(String(localized: "Your feed prompt"), text: $text, axis: .vertical)
                        .textFieldStyle(.plain).lineLimit(6...12).focused($focused).disabled(mode != .edit)
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .contentShape(Rectangle()).onTapGesture { if mode == .edit { focused = true } }
                        .accessibilityIdentifier("workspace.feed-text")
                    if dirty && !original.canSave(text) {
                        Text(String(localized: "Enter up to 2,000 characters. The prompt can’t be blank.")).font(.callout)
                    }
                    Text(String(localized: "Saving updates your Feed instructions only. It doesn’t generate posts."))
                        .font(.callout).foregroundStyle(Theme.secondaryText)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20).padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .foregroundStyle(Theme.text).background(Color.workspaceBackground)
        .disabled(working).interactiveDismissDisabled(working || dirty)
        .alert(confirm == .reload ? String(localized: "Discard changes and reload?") : String(localized: "Discard changes?"),
               isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { choice in
            if choice == .reload {
                Button(String(localized: "Reload"), role: .destructive) { perform(.conflict) }
                    .accessibilityIdentifier("workspace.feed-reload")
            } else {
                Button(String(localized: "Discard"), role: .destructive) { dismiss() }
                    .accessibilityIdentifier("workspace.feed-discard")
            }
            Button(String(localized: "Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.feed-keep")
        }
        #if os(macOS)
        .frame(width: 520, height: 410)
        #endif
    }

    private func perform(_ request: Mode) {
        guard !working, mode == request, let client = session.client, session.uses(client),
              client.matchesAccessHost(session.host), client.chatScope == original.scope else {
            problem = WorkspaceClient.Issue.replaced.localizedDescription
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
                        problem = String(localized: "The saved instructions are unchanged. Your edits are still here.")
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
                let failure = error as? ComputerAPI.Failure
                if request == .edit && failure?.status == 409 { conflict() }
                else if request == .edit && (failure?.deliveryUncertain == true ||
                    error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed) {
                    mode = .check
                    problem = String(localized: "Save not confirmed. Check the result before making another change.")
                } else if request != .edit {
                    problem = String(localized: "Couldn’t read the latest instructions. Your edits are still here.")
                } else { problem = error.localizedDescription }
            }
        }
    }

    private func conflict() {
        mode = .conflict
        problem = String(localized: "The Feed instructions changed elsewhere. Reload to see the latest version.")
    }
}
