import SwiftUI

struct WorkspaceIdentityDocument: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Mode { case read, edit, conflict, check }
    private enum Confirmation { case clear, discard, reload }
    let item: WorkspaceClient.PanelItem
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    @State private var original: WorkspaceClient.PanelItem?
    @State private var text = ""
    @State private var mode = Mode.read
    @State private var attempt = 0
    @State private var busy = false
    @State private var problem: String?
    @State private var confirm: Confirmation?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focused: Bool
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 14
    @ScaledMetric(relativeTo: .footnote) private var noteSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var revisionSize: CGFloat = 11

    private var soul: Bool { item.id == "soul" }
    private var filename: String { soul ? "SOUL.md" : "MEMORY.md" }
    private var dirty: Bool { original.map { !$0.detail.utf8.elementsEqual(text.utf8) } ?? false }
    private var valid: Bool { soul ? text.utf16.count <= 8_000 : text.utf8.count <= 524_288 }
    private var current: Bool { session.uses(client) && session.index?.polishedIdentity == true }
    private var locked: Bool { busy && original != nil }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(soul ? filename : ui("Edit current memory"))
                    .font(typeSize >= .xxLarge ? .headline : .system(size: 20, weight: .semibold))
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if locked { ProgressView().controlSize(.small) }
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "editor-close", size: 44, glyph: 14, action: cancel)
            }
            .padding(.leading, 24).padding(.trailing, 12).padding(.top, 14).padding(.bottom, 6)
            ScrollViewReader { scroll in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if !current {
                            Text(ui.error(WorkspaceClient.Issue.replaced))
                        } else if let problem {
                            Text(verbatim: problem).fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("workspace.editor-problem").id("problem")
                        }
                        if let original { document(original) }
                        else if busy { ProgressView(ui("Loading document…")) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .font(.system(size: noteSize)).foregroundStyle(Theme.workspaceSecondary)
                    .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 20)
                }
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: problem) { _, value in
                    if value != nil { scroll.scrollTo("problem", anchor: .top) }
                }
                .onChange(of: focused) { _, value in
                    if value { scroll.scrollTo("text", anchor: .center) }
                }
            }
            Divider()
            actions
        }
        .background(Color.workspaceBackground).foregroundStyle(Theme.text)
        .disabled(locked).interactiveDismissDisabled(locked || dirty)
        .task(id: attempt) { if original == nil { await load() } }
        .alert(confirmationTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { action in
            Button(role: .destructive) {
                switch action {
                case .clear: save()
                case .discard: dismiss()
                case .reload: Task { await load() }
                }
            } label: {
                switch action {
                case .clear: Text(ui("Clear text"))
                case .discard: Text(ui("Discard"))
                case .reload: Text(ui("Reload"))
                }
            }.accessibilityIdentifier("workspace.editor-confirm")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.editor-keep")
        }
        #if os(macOS)
        .frame(width: 520, height: soul ? 668 : 636)
        #endif
    }

    private func note(_ title: String) -> some View {
        Text(verbatim: title).lineSpacing(4).fixedSize(horizontal: false, vertical: true).padding(.vertical, 2)
    }

    @ViewBuilder private func document(_ source: WorkspaceClient.PanelItem) -> some View {
        if soul {
            note(ui("Your agent uses SOUL.md as guidance when replying in this workspace. It can’t change permissions, override core rules or remove limits on this computer. Memory is separate."))
            if source.revision == "missing" {
                note(ui("No SOUL.md yet. Choose Edit and save your guidance to create it."))
            } else {
                note(ui("Original workspace document. Loaded revision:"))
                Text(verbatim: source.revision ?? "").font(.system(size: revisionSize, design: .monospaced))
                    .frame(minHeight: 16.5).textSelection(.enabled).accessibilityIdentifier("workspace.editor-revision")
            }
        } else {
            note(ui("MEMORY.md is the current memory for this workspace. Your changes may be included in later requests to the model."))
        }
        Group {
            if mode == .read {
                ScrollView {
                    Text(verbatim: text.isEmpty ? ui("No guidance yet") : text)
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .topLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.editor-original")
                }
                .scrollBounceBehavior(.basedOnSize).padding(.horizontal, 15).padding(.vertical, 12)
            } else {
                Group {
                    if #available(iOS 18, macOS 15, *) {
                        OriginalEditor(text: $text)
                    } else {
                        TextEditor(text: $text)
                    }
                }
                .scrollContentBackground(.hidden).autocorrectionDisabled()
                .focused($focused).disabled(mode == .check || !current)
                .accessibilityLabel(filename).accessibilityIdentifier("workspace.editor-body")
                .padding(.horizontal, 10).padding(.vertical, 10)
            }
        }
        .id(source.revision).frame(height: 330)
        .font(.system(size: bodySize, design: .monospaced)).lineSpacing(5).foregroundStyle(Theme.text)
        .background(Color(light: 0xEAEAEA, dark: 0x333435), in: RoundedRectangle(cornerRadius: 12))
        .overlay { if focused { RoundedRectangle(cornerRadius: 12).stroke(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false) } }
        .id("text")
        if !valid { Text(ui("Check required fields and text length before saving.")) }
        if !soul {
            note(ui("Editing or clearing memory doesn’t erase chat history, journals or backups."))
        }
    }

    @available(iOS 18, macOS 15, *)
    private struct OriginalEditor: View {
        @Binding var text: String
        @State private var selection: TextSelection?

        init(text: Binding<String>) {
            _text = text
            _selection = State(initialValue: TextSelection(insertionPoint: text.wrappedValue.startIndex))
        }

        var body: some View { TextEditor(text: $text, selection: $selection) }
    }

    private var actions: some View {
        let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            action(soul ? ui("Close") : ui("Cancel"), id: "cancel", perform: cancel)
                .keyboardShortcut(.cancelAction)
            if current {
                if original == nil {
                    if !busy { action(ui("Try Again"), id: "retry") { problem = nil; attempt += 1 } }
                } else if mode == .check {
                    action(ui("Check result"), id: "check", primary: true) { Task { await load(check: true) } }
                } else {
                    if soul || problem != nil {
                        action(ui("Load latest"), id: "reload") {
                            if dirty { confirm = .reload } else { Task { await load() } }
                        }
                    }
                    if mode == .read {
                        action(ui("Edit"), id: "edit") { mode = .edit; focused = true }
                    } else if mode == .edit {
                        action(ui("Save"), id: "save", primary: true) {
                            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { confirm = .clear }
                            else { save() }
                        }
                        .disabled(!dirty || !valid).opacity(dirty && valid ? 1 : 0.5)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 20).padding(.vertical, 16)
        .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func action(_ title: String, id: String, primary: Bool = false, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Text(verbatim: title).font(.system(size: bodySize, weight: .medium))
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 16).padding(.vertical, 8)
                .frame(minWidth: 44, maxWidth: typeSize >= .xxLarge ? .infinity : nil, minHeight: 44)
                .foregroundStyle(primary ? (session.palette == .auto ? Color.workspaceBackground : session.palette.ink) : Theme.text)
                .background(primary ? session.palette.fill : Color(light: 0xEAEAEA, dark: 0x333333), in: Capsule())
                .contentShape(Capsule())
        }
        .accessibilityIdentifier("workspace.editor-\(id)")
    }

    private var confirmationTitle: String {
        switch confirm {
        case .clear: ui("Clear \(filename) for this workspace?")
        case .reload: ui("Discard changes and reload \(filename)?")
        default: ui("Discard changes?")
        }
    }

    private func cancel() {
        guard !locked else { return }
        if dirty { confirm = .discard } else { dismiss() }
    }

    private func conflict() {
        mode = .conflict
        problem = ui("This document changed elsewhere. Your edits are still here. Load the latest version to review it.")
    }

    private func load(check: Bool = false) async {
        guard !busy, current else { return }
        busy = true
        focused = false
        defer { busy = false }
        do {
            let latest = try await client.identityOriginal(item)
            guard !Task.isCancelled, current else { return }
            if check {
                if latest.detail.utf8.elementsEqual(text.utf8), latest.revision != "missing" { changed(); dismiss() }
                else if latest.revision == original?.revision {
                    mode = .edit
                    problem = ui("The saved document is unchanged. Your edits are still here.")
                } else { conflict() }
                return
            }
            if latest.revision != (original?.revision ?? item.revision) { changed() }
            original = latest
            text = latest.detail
            problem = nil
            mode = soul ? .read : .edit
        } catch {
            guard !Task.isCancelled, current else { return }
            session.accessFailed(error, from: client)
            problem = original == nil ? ui("Couldn’t load \(filename).")
                : ui("Couldn’t load the latest version. Your edits are still here.")
        }
    }

    private func save() {
        guard !busy, current, let original, mode == .edit, dirty, valid else { return }
        busy = true
        focused = false
        problem = nil
        Task {
            defer { busy = false }
            do {
                try await client.saveIdentity(original, text: text, checked: true)
                guard current else { return }
                changed()
                dismiss()
            } catch {
                guard current else { return }
                session.accessFailed(error, from: client)
                let failure = error as? ComputerAPI.Failure
                if failure?.status == 409 { conflict() }
                else if failure?.deliveryUncertain == true || error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed {
                    mode = .check
                    problem = ui("Save not confirmed. Check the result before making another change.")
                } else { problem = ui.error(error) }
            }
        }
    }
}

struct WorkspaceRecordEditor: View {
    @Environment(\.workspaceStrings) private var ui
    enum Record {
        case goal(WorkspaceClient.Goal?)
        case skill(WorkspaceClient.Skill?)
        case identity(WorkspaceClient.PanelItem)

        func heading(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .goal(let goal): goal == nil ? ui("New goal") : ui("Edit goal")
            case .skill(let skill): skill == nil ? ui("New skill") : ui("Edit skill")
            case .identity(let item): ui(item.title)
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
                    Text(ui("Cancel")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.editor-cancel")
                Spacer()
                Text(record.heading(ui)).font(.headline).lineLimit(2).multilineTextAlignment(.center)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                Button {
                    if case .identity = record, draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { confirm = .clear }
                    else { save() }
                } label: {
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
                case .skill(let skill):
                    Section(ui("Skill name")) {
                        TextField(ui("Skill name"), text: $draft.title)
                            .autocorrectionDisabled().modifier(EditingRow(field: .title, focus: $focused))
                            .disabled(skill != nil).accessibilityIdentifier("workspace.editor-title")
                    }
                    Section(ui("When to use it")) {
                        TextField(ui("When to use it"), text: $draft.summary, axis: .vertical)
                            .lineLimit(2...5).modifier(EditingRow(field: .summary, focus: $focused))
                            .accessibilityIdentifier("workspace.editor-summary")
                    }
                    bodyEditor(ui("Instructions"), lines: 8)
                case .identity(let entry):
                    bodyEditor(ui(entry.title), lines: 12)
                    Text(entry.id == "description" ? ui("This description stays in the workspace. It isn’t added to model instructions.") :
                            ui("Changes apply to this workspace. Don’t include passwords or codes."))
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
            case .clear: Button(ui("Clear text"), role: .destructive) { save() }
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
        case .clear: ui("Clear \(record.heading(ui)) for this workspace?")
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
            } catch { problem = ui.error(error) }
        }
    }
}
