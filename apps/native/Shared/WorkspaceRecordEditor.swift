import SwiftUI

private extension String {
    /// With plain ends of lines, as it is shown.
    var plainLines: String { replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n") }

    /// With the ends of lines of its original, where that has the same ones throughout.
    func lines(as source: String) -> String {
        let rest = source.replacingOccurrences(of: "\r\n", with: "").utf8
        return rest.count < source.utf8.count && !rest.contains(10) && !rest.contains(13) ? replacingOccurrences(of: "\n", with: "\r\n") : self
    }
}

/// SOUL.md, to read and then to change, or MEMORY.md, to change.
struct WorkspaceIdentityDocument: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Question { case clear, discard, reload }
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    @State private var original: WorkspaceClient.PanelItem
    @State private var text: String
    @State private var editing: Bool
    @State private var work: String?
    @State private var problem: String?
    @State private var asking: Question?
    @FocusState private var reading: Bool
    @Environment(\.dismiss) private var dismiss

    init(item: WorkspaceClient.PanelItem, client: WorkspaceClient, session: WorkspaceSession, changed: @escaping () -> Void) {
        self.client = client
        self.session = session
        self.changed = changed
        _original = State(initialValue: item)
        _text = State(initialValue: item.detail.plainLines)
        _editing = State(initialValue: item.id != "soul")
    }

    private var soul: Bool { original.id == "soul" }
    private var dirty: Bool { text != original.detail.plainLines }
    private var valid: Bool { soul ? text.utf16.count <= 8_000 : text.utf8.count <= 524_288 }

    var body: some View {
        PanelDialog(width: 520, shrinks: true) {
            PanelDialogHead(title: soul ? "SOUL.md" : ui("Edit current memory"), id: "editor-close", tool: 44, close: leave)
        } content: {
            VStack(alignment: .leading, spacing: 16) { if soul { guide } else { memory } }
                .padding(EdgeInsets(top: 12, leading: 20, bottom: 20, trailing: 20)).disabled(work != nil)
        } foot: {
            PageFormFoot(id: "editor", problem: problem, work: soul ? work : nil, reload: soul ? nil : { reload() }) { tools }.disabled(work != nil)
        }
        .interactiveDismissDisabled(work != nil || dirty)
        .alert(question, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { question in
            switch question {
            case .clear: Button(soul ? ui("Clear text") : ui("Clear memory"), role: .destructive) { Task { await save() } }.accessibilityIdentifier("workspace.editor-clear")
            case .discard: Button(ui(LocalizedStringResource("ask.discard", defaultValue: "Discard")), role: .destructive) { dismiss() }.accessibilityIdentifier("workspace.editor-discard")
            case .reload: Button(ui("Load latest")) { Task { await load() } }.accessibilityIdentifier("workspace.editor-reload-confirm")
            }
            Button(ui("Cancel"), role: .cancel) {}
        } message: { question in Text(verbatim: consequence(of: question)) }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }

    @ViewBuilder private var guide: some View {
        let missing = original.revision == "missing"
        note(ui("SOUL.md is user-owned guidance read in actual Agent turns. It cannot override core rules, permissions or Host limitations. MEMORY stays separate."))
        note(missing ? ui("SOUL.md does not exist. Reading creates no file; Edit and Save explicitly create it.") : ui("Original Profile document; loaded source hash."))
        Text(verbatim: original.revision ?? "").font(.custom("Menlo", size: 11)).frame(minHeight: 16.5).foregroundStyle(Theme.workspaceSecondary)
            .textSelection(.enabled).accessibilityIdentifier("workspace.editor-revision")
        if editing { area } else { guidance(missing: missing) }
    }

    @ViewBuilder private var memory: some View {
        note(ui("MEMORY.md is the active memory for this workspace. Changes can be included in later model requests."))
        area
        note(ui("Editing or clearing current memory, or deleting a review record, does not erase conversation history, journals or backups."))
    }

    @ViewBuilder private var tools: some View {
        Button(soul ? ui("Close") : ui("Cancel"), action: leave).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.editor-cancel")
        if soul { Button(ui("Load latest"), action: reload).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.editor-reload") }
        if editing {
            Button(ui("Save")) {
                if dirty, text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { asking = .clear } else { Task { await save() } }
            }
            .buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette)).disabled(!valid).accessibilityIdentifier("workspace.editor-save")
        } else {
            Button(ui("Edit")) { editing = true }.buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.editor-edit")
        }
    }

    private func consequence(of question: Question) -> String {
        switch question {
        case .clear: soul ? "" : ui("Editing or clearing current memory, or deleting a review record, does not erase conversation history, journals or backups.")
        case .discard: soul ? ui("Your unsaved draft will be discarded. Closing this form does not undo a submitted request.")
            : ui("Your unsaved edits will be discarded. Closing this sheet does not undo a request already submitted.")
        case .reload: soul ? ui("Replace your unsaved draft with the current original SOUL.md?")
            : ui("This discards the edits in this sheet and loads the current MEMORY.md. It does not publish this draft.")
        }
    }

    private var question: String {
        switch asking {
        case .clear: soul ? ui("Clear the guidance in SOUL.md?") : ui("Clear current memory?")
        case .reload: ui("Load the latest \(soul ? "SOUL.md" : "MEMORY.md")?")
        default: ui("Discard your changes?")
        }
    }

    private var area: some View {
        PageTextArea(label: soul ? "SOUL.md" : ui("Memory"), id: "editor-body", text: $text, prompt: soul ? empty(missing: original.revision == "missing") : "", hint: Theme.hint,
                     height: 330, least: 220, mono: true, first: true).id(original.revision)
    }

    private func empty(missing: Bool) -> String {
        missing ? ui("SOUL.md does not exist. Reading creates no file; Edit and Save explicitly create it.") : ui("No guidance yet")
    }

    private func guidance(missing: Bool) -> some View {
        ScrollView {
            Text(verbatim: text.isEmpty ? empty(missing: missing) : text).foregroundStyle(text.isEmpty ? Theme.hint : Theme.text)
                .font(.system(size: 14, design: .monospaced)).lineSpacing(5).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .topLeading).padding(EdgeInsets(top: 12.5, leading: 15, bottom: 9.5, trailing: 15))
                .accessibilityIdentifier("workspace.editor-original")
        }
        .scrollBounceBehavior(.basedOnSize).frame(minHeight: 220, idealHeight: 330, maxHeight: 330)
        #if os(macOS)
        .focusable().focusEffectDisabled().focused($reading).onAppear { reading = true }
        #endif
        .pageFieldBox(focused: reading)
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func leave() {
        guard work == nil else { return }
        if dirty { asking = .discard } else { dismiss() }
    }

    private func reload() {
        if dirty { asking = .reload } else { Task { await load() } }
    }

    private func load() async {
        guard work == nil else { return }
        guard session.uses(client) else { problem = ui("This workspace changed. Reopen the document to continue."); return }
        work = ui("Loading…")
        defer { work = nil }
        do {
            original = try await client.identityOriginal(original)
            text = original.detail.plainLines
            editing = !soul
            problem = nil
        } catch {
            session.accessFailed(error, from: client)
            problem = soul ? ui.explained(error) : ui.described(error)
        }
    }

    private func save() async {
        guard work == nil, editing, valid else { return }
        guard dirty else { dismiss(); return }
        guard session.uses(client) else { problem = ui("This workspace changed. Reopen the document to continue."); return }
        let draft = text.lines(as: original.detail)
        work = ui("Saving…")
        problem = nil
        defer { work = nil }
        do {
            try await client.saveIdentity(original, text: draft, checked: true)
            session.notice = "Saved"
        } catch {
            session.accessFailed(error, from: client)
            if soul, unclear(error) {
                guard let latest = try? await client.identityOriginal(original), latest.revision != "missing", latest.detail.utf8.elementsEqual(draft.utf8) else {
                    problem = ui("The save outcome could not be verified. Your draft is retained; reload to inspect SOUL.md before retrying.")
                    return
                }
                session.notice = "Current saved result verified."
            } else {
                problem = (error as? ComputerAPI.Failure)?.status == 409 ? soul
                    ? ui("SOUL.md changed elsewhere. Your draft is retained; reload the current original before saving.")
                    : ui("Memory changed elsewhere. Your edits are still here. Load the latest version to review it.")
                    : error is ComputerAPI.Failure ? soul ? ui.explained(error) : ui.described(error)
                    : ui("Couldn’t confirm the save. Your edits are still here. Check the latest memory before saving again.")
                return
            }
        }
        changed()
        dismiss()
    }
}

/// Identity.md: what the agent is to the person, which no model is told.
struct WorkspaceIdentityDescription: View {
    @Environment(\.workspaceStrings) private var ui
    let original: WorkspaceClient.PanelItem
    let client: WorkspaceClient
    let session: WorkspaceSession
    @State private var text: String
    @State private var busy = false
    @State private var problem: String?
    @State private var clearing = false
    @Environment(\.dismiss) private var dismiss

    init(original: WorkspaceClient.PanelItem, client: WorkspaceClient, session: WorkspaceSession) {
        self.original = original
        self.client = client
        self.session = session
        _text = State(initialValue: original.detail.plainLines)
    }

    private var dirty: Bool { text != original.detail.plainLines }

    var body: some View {
        PageForm(title: "Identity.md",
                 message: ui("Your private Agent description, not its name or avatar. This document is not sent to models and cannot grant permissions."),
                 problem: problem, confirm: ui("Save"), id: "identity-document", busy: busy, dirty: dirty, accent: session.palette,
                 save: { if dirty, text.isEmpty { clearing = true } else { Task { await save() } } }) {
            VStack(alignment: .leading, spacing: 6) {
                PanelField(label: ui("Role and tagline")) {
                    PageTextArea(label: "Identity.md", id: "identity-document-text", text: $text,
                                 prompt: ui("Describe the Agent’s role, style or tagline in Markdown."), height: 198, first: true)
                }
                Text(original.revision == "missing" ? ui("No document yet. Opening this editor creates nothing.")
                     : ui("Saving replaces the current Markdown. Clear the text and save to empty the document."))
                    .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .alert(ui("Clear Identity.md"), isPresented: $clearing) {
            Button(ui("Clear Identity.md"), role: .destructive) { Task { await save() } }.accessibilityIdentifier("workspace.identity-document-clear")
            Button(ui("Cancel"), role: .cancel) { problem = ui("Identity.md was not cleared.") }
        } message: {
            Text(ui("Remove the document’s text? The Agent name, avatar, SOUL and MEMORY will stay unchanged."))
        }
    }

    private func save() async {
        guard !busy else { return }
        guard dirty else { dismiss(); return }
        guard session.uses(client) else { problem = ui("Agent identity is unavailable on this Host."); return }
        let draft = text.lines(as: original.detail)
        busy = true
        problem = nil
        defer { busy = false }
        do { try await client.saveIdentity(original, text: draft, checked: true) }
        catch {
            session.accessFailed(error, from: client)
            if (error as? ComputerAPI.Failure)?.status == 409 {
                problem = ui("Identity.md changed elsewhere. Your draft is still here. Copy it, then cancel and reopen to review the latest text.")
                return
            }
            guard unclear(error) else { problem = ui.described(error); return }
            guard let latest = try? await client.identityDocument(), latest.revision != "missing", latest.detail.utf8.elementsEqual(draft.utf8) else {
                problem = ui("The save could not be verified. Keep your draft and reopen to check the original before trying again.")
                return
            }
        }
        session.notice = "Saved"
        dismiss()
    }
}

struct WorkspaceRecordEditor: View {
    @Environment(\.workspaceStrings) private var ui
    enum Record {
        case goal(WorkspaceClient.Goal?)

        func heading(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .goal(let goal): goal == nil ? ui("New goal") : ui("Edit goal")
            }
        }
    }

    private struct Fields: Equatable {
        var title = ""
        var summary = ""
        var text = ""
        var completed = false
    }

    private enum Confirmation { case discard, delete }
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
        }
        _draft = State(initialValue: original)
    }

    private var valid: Bool {
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let summary = draft.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        switch record {
        case .goal:
            return !title.isEmpty && !summary.isEmpty && title.utf16.count <= 200 && summary.utf16.count <= 2_000 && draft.text.utf16.count <= 8_000
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { if draft != original { confirm = .discard } else { dismiss() } } label: {
                    Text(ui("Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.editor-cancel")
                Spacer()
                Text(record.heading(ui)).font(.headline).lineLimit(2).multilineTextAlignment(.center)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button { save() } label: {
                    Text(ui("Save")).fontWeight(.semibold)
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
                    Section(ui("Title")) {
                        TextField(ui("Title"), text: $draft.title, axis: .vertical)
                            .modifier(EditingRow(field: .title, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-title")
                    }
                    Section(ui("What counts as success?")) {
                        TextField(ui("Outcome"), text: $draft.summary, axis: .vertical)
                            .lineLimit(2...6).modifier(EditingRow(field: .summary, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-summary")
                    }
                    bodyEditor(ui("Notes"), lines: 4)
                    if goal != nil {
                        Toggle(ui("Completed"), isOn: $draft.completed)
                            .accessibilityIdentifier("workspace.goal-completed")
                        Button(ui("Delete goal"), role: .destructive) { confirm = .delete }
                            .accessibilityIdentifier("workspace.goal-delete")
                    }
                    Text(ui("Saving a goal doesn’t start a task. Linked tasks stay separate."))
                        .font(.callout).foregroundStyle(Theme.secondaryText)
                }
                if !valid && draft != original {
                    Text(ui("Check required fields and text length before saving.")).font(.callout)
                }
            }.formStyle(.grouped).scrollDismissesKeyboard(.interactively)
        }
        .disabled(saving)
        .interactiveDismissDisabled(saving || draft != original)
        .alert(confirmationTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { action in
            switch action {
            case .discard: Button(ui("Discard"), role: .destructive) { dismiss() }
            case .delete: Button(ui("Delete"), role: .destructive) { save(removing: true) }
            }
            Button(ui("Cancel"), role: .cancel) {}
        }
        #if os(macOS)
        .frame(width: 520, height: 490)
        #endif
    }

    private var confirmationTitle: String {
        switch confirm {
        case .delete: ui("Delete \(original.title)?")
        default: ui("Discard changes?")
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
        guard !saving, session.uses(client) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        saving = true
        problem = nil
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let summary = draft.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            defer { saving = false }
            do {
                switch record {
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
            } catch { problem = ui.error(error) }
        }
    }
}
