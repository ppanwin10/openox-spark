import SwiftUI

struct WorkspaceRecordEditor: View {
    enum Record {
        case goal(WorkspaceClient.Goal?)
        case skill(WorkspaceClient.Skill?)
        case identity(WorkspaceClient.PanelItem)

        var heading: String {
            switch self {
            case .goal(let goal): goal == nil ? String(localized: "New goal") : String(localized: "Edit goal")
            case .skill(let skill): skill == nil ? String(localized: "New skill") : String(localized: "Edit skill")
            case .identity(let item): item.title
            }
        }
    }

    private struct Fields: Equatable {
        var title = ""
        var summary = ""
        var text = ""
        var completed = false
    }

    private enum Confirmation { case clear, discard, delete }
    private enum Field { case title, summary, text }
    @FocusState private var focused: Field?
    private let record: Record
    private let original: Fields
    private let client: WorkspaceClient
    private let session: WorkspaceSession
    private let changed: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var draft: Fields
    @State private var request = UUID()
    @State private var saving = false
    @State private var problem: String?
    @State private var confirm: Confirmation?

    init(_ record: Record, client: WorkspaceClient, session: WorkspaceSession, changed: @escaping () -> Void) {
        self.record = record
        self.client = client
        self.session = session
        self.changed = changed
        switch record {
        case .goal(let goal):
            original = Fields(title: goal?.title ?? "", summary: goal?.outcome ?? "", text: goal?.notes ?? "", completed: goal?.completed ?? false)
        case .skill(let skill):
            original = Fields(title: skill?.name ?? "", summary: skill?.description ?? "", text: skill?.instructions ?? "")
        case .identity(let item): original = Fields(text: item.detail)
        }
        _draft = State(initialValue: original)
    }

    private var valid: Bool {
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let summary = draft.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        switch record {
        case .goal:
            return !title.isEmpty && !summary.isEmpty && title.utf16.count <= 200 && summary.utf16.count <= 2_000 && draft.text.utf16.count <= 8_000
        case .skill:
            return !title.isEmpty && !summary.isEmpty && !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .identity(let item):
            return item.id == "memory" ? draft.text.utf8.count <= 524_288 : draft.text.utf16.count <= 8_000
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { if draft != original { confirm = .discard } else { dismiss() } } label: {
                    Text(String(localized: "Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.editor-cancel")
                Spacer()
                Text(record.heading).font(.headline).lineLimit(2).multilineTextAlignment(.center)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button {
                    if case .identity = record, draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { confirm = .clear }
                    else { save() }
                } label: {
                    Text(String(localized: "Save")).fontWeight(.semibold)
                        .foregroundStyle(valid && draft != original ? Theme.text : Theme.secondaryText)
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(!valid || draft == original)
                .accessibilityIdentifier("workspace.editor-save")
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.horizontal, 20).padding(.top, 10)
            if let problem { Text(verbatim: problem).font(.callout).textSelection(.enabled).padding(.horizontal, 20) }
            Form {
                switch record {
                case .goal(let goal):
                    Section(String(localized: "Title")) {
                        TextField(String(localized: "Title"), text: $draft.title, axis: .vertical)
                            .modifier(EditingRow(field: .title, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-title")
                    }
                    Section(String(localized: "What counts as success?")) {
                        TextField(String(localized: "Outcome"), text: $draft.summary, axis: .vertical)
                            .lineLimit(2...6).modifier(EditingRow(field: .summary, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-summary")
                    }
                    bodyEditor(String(localized: "Notes"), lines: 4)
                    if goal != nil {
                        Toggle(String(localized: "Completed"), isOn: $draft.completed)
                            .accessibilityIdentifier("workspace.goal-completed")
                        Button(String(localized: "Delete goal"), role: .destructive) { confirm = .delete }
                            .accessibilityIdentifier("workspace.goal-delete")
                    }
                    Text(String(localized: "Saving a goal doesn’t start a task. Linked tasks stay separate."))
                        .font(.callout).foregroundStyle(Theme.secondaryText)
                case .skill(let skill):
                    Section(String(localized: "Skill name")) {
                        TextField(String(localized: "Skill name"), text: $draft.title)
                            .autocorrectionDisabled().modifier(EditingRow(field: .title, focus: $focused))
                            .disabled(skill != nil).accessibilityIdentifier("workspace.editor-title")
                    }
                    Section(String(localized: "When to use it")) {
                        TextField(String(localized: "When to use it"), text: $draft.summary, axis: .vertical)
                            .lineLimit(2...5).modifier(EditingRow(field: .summary, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-summary")
                    }
                    bodyEditor(String(localized: "Instructions"), lines: 8)
                case .identity(let entry):
                    bodyEditor(entry.title, lines: 12)
                    Text(entry.id == "description" ? String(localized: "This description stays in the workspace. It isn’t added to model instructions.") :
                            String(localized: "Changes apply to this workspace. Don’t include passwords or codes."))
                        .font(.callout).foregroundStyle(Theme.secondaryText)
                }
                if !valid && draft != original {
                    Text(String(localized: "Check required fields and text length before saving.")).font(.callout)
                }
            }.formStyle(.grouped).scrollDismissesKeyboard(.interactively)
        }
        .disabled(saving)
        .interactiveDismissDisabled(saving || draft != original)
        .alert(confirmationTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { action in
            switch action {
            case .discard: Button(String(localized: "Discard"), role: .destructive) { dismiss() }
            case .delete: Button(String(localized: "Delete"), role: .destructive) { save(removing: true) }
            case .clear: Button(String(localized: "Clear text"), role: .destructive) { save() }
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        }
        #if os(macOS)
        .frame(width: 520, height: 490)
        #endif
    }

    private var confirmationTitle: String {
        switch confirm {
        case .delete: String(localized: "Delete \(original.title)?")
        case .clear: String(localized: "Clear \(record.heading) for this workspace?")
        default: String(localized: "Discard changes?")
        }
    }

    private func bodyEditor(_ label: String, lines: Int) -> some View {
        Section(label) {
            TextField(label, text: $draft.text, axis: .vertical)
                .lineLimit(lines...max(lines, 16)).modifier(EditingRow(field: .text, focus: $focused))
                .accessibilityIdentifier("workspace.editor-body")
        }
    }

    private struct EditingRow: ViewModifier {
        let field: Field
        let focus: FocusState<Field?>.Binding

        func body(content: Content) -> some View {
            #if os(iOS)
            content.focused(focus, equals: field)
                .padding(.horizontal, 16).padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { focus.wrappedValue = field }
                .listRowInsets(EdgeInsets())
            #else
            content
            #endif
        }
    }

    private func save(removing: Bool = false) {
        guard !saving, session.uses(client) else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
        saving = true
        problem = nil
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let summary = draft.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            defer { saving = false }
            do {
                switch record {
                case .identity(let item): try await client.saveIdentity(item, text: draft.text)
                case .skill(let skill):
                    let instructions = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if let skill { try await client.updateSkill(skill, description: summary, instructions: instructions) }
                    else { try await client.createSkill(name: title, description: summary, instructions: instructions) }
                case .goal(let goal):
                    let fields = WorkspaceClient.Goal.Fields(title: title, outcome: summary, notes: draft.text)
                    if let goal {
                        if removing { try await client.deleteGoal(goal) }
                        else { _ = try await client.updateGoal(goal, fields: fields, completed: draft.completed) }
                    } else { _ = try await client.createGoal(fields, request: request) }
                }
                guard session.uses(client) else { return }
                changed()
                dismiss()
            } catch { problem = error.localizedDescription }
        }
    }
}
