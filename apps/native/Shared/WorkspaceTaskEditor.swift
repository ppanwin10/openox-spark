import SwiftUI

/// A form of the page: a title, its fields, what went wrong, and its two buttons.
struct PageForm<Content: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    var message: String?
    let problem: String?
    let confirm, id: String
    let busy: Bool
    /// Asks before what was typed is lost.
    let dirty: Bool
    let accent: WorkspaceAppearance.Accent
    /// How high its buttons are; they are higher over a page of its own.
    var tool: CGFloat = 36
    let save: () -> Void
    @ViewBuilder let content: () -> Content
    @State private var discarding = false
    @State private var waiting = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        PanelDialog(most: .infinity, margin: 34, back: Theme.surface) {
            VStack(alignment: .leading, spacing: 16) {
                Text(verbatim: title).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                if let message { Text(verbatim: message).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }
                content()
                if let problem {
                    Text(verbatim: problem).pageText(14, 20).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.\(id)-problem")
                }
                if waiting {
                    HStack(spacing: 8) {
                        PanelLoader(color: accent.fill)
                        Text(ui("Working… Wait for confirmation before closing.")).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    Button(ui("Cancel")) { if dirty { discarding = true } else { dismiss() } }.buttonStyle(PageButtonStyle(height: tool, inset: 16)).keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("workspace.\(id)-cancel")
                    Button(confirm, action: save).buttonStyle(PageButtonStyle(kind: .primary, height: tool, inset: 16, accent: accent)).keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("workspace.\(id)-save")
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
            .padding(24)
        }
        .disabled(busy).interactiveDismissDisabled(dirty || busy)
        .task(id: busy) {
            waiting = false
            guard busy, (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            waiting = true
        }
        .alert(ui("Discard your changes?"), isPresented: $discarding) {
            Button(ui(LocalizedStringResource("ask.discard", defaultValue: "Discard")), role: .destructive) { dismiss() }.accessibilityIdentifier("workspace.\(id)-discard")
            Button(ui("Cancel"), role: .cancel) {}
        } message: {
            Text(ui("Your unsaved draft will be discarded. Closing this form does not undo a submitted request."))
        }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }
}

/// A scheduled task by hand: what to do, how often, until when, and for a new one that repeats, what it may do.
struct WorkspaceTaskEditor: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Draft = WorkspaceClient.TaskDraft
    var task: WorkspaceClient.ScheduledTask?
    let client: WorkspaceClient
    let session: WorkspaceSession
    let tool: CGFloat
    let saved: () -> Void
    @State private var draft: Draft
    @State private var original: Draft
    @State private var choseEnabled = false
    @State private var request = UUID()
    @State private var busy = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss

    init(task: WorkspaceClient.ScheduledTask?, client: WorkspaceClient, session: WorkspaceSession, tool: CGFloat = 36, saved: @escaping () -> Void) {
        self.task = task
        self.client = client
        self.session = session
        self.tool = tool
        self.saved = saved
        let draft = task.map(WorkspaceClient.TaskDraft.init) ?? .init()
        _draft = State(initialValue: draft)
        _original = State(initialValue: draft)
    }

    private var grants: Bool { task == nil && session.index?.taskGrants == true }
    private var reviewed: Bool { grants && draft.repeats != .once }
    private var stays: Bool { task?.authorization != nil }

    var body: some View {
        PageForm(title: task == nil ? ui("Scheduled task") : ui("Edit schedule"),
                 message: task == nil && !grants ? ui("Time-based tasks may call your configured model and approved services. Leave disabled to save without scheduling a run.") : nil,
                 problem: problem, confirm: reviewed ? ui("Save and start") : ui("Save"), id: "task-editor", busy: busy, dirty: task == nil && draft != original,
                 accent: session.palette, tool: tool, save: { Task { await save() } }) {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 12) {
                    PanelField(label: ui("Name")) { PageTextField(label: ui("Name"), id: "task-name", text: $draft.name, first: true) }
                    PanelField(label: ui("Prompt")) { PageTextArea(label: ui("Prompt"), id: "task-prompt", text: $draft.prompt) }
                }
                VStack(alignment: .leading, spacing: 12) { rule }
                VStack(alignment: .leading, spacing: 12) { ending }
                if reviewed { permissions }
                if task == nil {
                    Toggle(ui("Enable this task after saving"), isOn: Binding(get: { draft.enabled }, set: { draft.enabled = $0; choseEnabled = true }))
                        .toggleStyle(PageSwitch(accent: session.palette)).padding(.vertical, 4).accessibilityIdentifier("workspace.task-enabled")
                }
            }
        }
        .onChange(of: draft.repeats) { _, _ in if grants, !choseEnabled { draft.enabled = reviewed } }
        .onAppear { if task == nil, !grants, !choseEnabled { draft.enabled = false; original.enabled = false } }
    }

    @ViewBuilder private var rule: some View {
        let repeats: [(Draft.Repeat, String)] = [(.once, ui("Once")), (.interval, ui("Interval")), (.daily, ui("Daily")), (.weekly, ui("Weekly"))]
        PanelField(label: ui("Repeat")) {
            // A task that repeats stays one: what it may do was settled for that.
            PageChoice(label: ui("Repeat"), id: "task-repeat", value: $draft.repeats, choices: repeats.filter { !stays || $0.0 != .once }.map { (value: $0.0, title: $0.1) })
        }
        switch draft.repeats {
        case .interval:
            PanelField(label: ui("Every (seconds)")) { PageTextField(label: ui("Every (seconds)"), id: "task-seconds", text: $draft.seconds, least: 30) }
        case .once:
            PanelField(label: ui("Run at")) { PageDateField(label: ui("Run at"), id: "task-run-at", date: $draft.at) }
        case .daily, .weekly:
            if draft.repeats == .weekly {
                PanelField(label: ui("Day")) {
                    PageChoice(label: ui("Day"), id: "task-day", value: $draft.weekday, choices: days)
                }
            }
            PanelField(label: ui("Run at")) {
                PageDateField(label: ui("Run at"), id: "task-time", date: Binding(get: { Date(timeIntervalSince1970: TimeInterval(draft.clock * 60)) },
                                                                                 set: { draft.clock = Int($0.timeIntervalSince1970 / 60) % 1_440 }), zone: .gmt, timeOnly: true)
            }
            if draft.zone.identifier != TimeZone.current.identifier { note(ui("Times are in \(draft.zone.identifier).")) }
        }
    }

    private var days: [(value: Int, title: String)] {
        var calendar = Calendar.current
        calendar.locale = ui.formatLocale
        return (1...7).map { (value: $0, title: calendar.weekdaySymbols[$0 - 1]) }
    }

    @ViewBuilder private var ending: some View {
        let label = reviewed || stays ? ui("Each time this happens (optional)") : ui("Stop when (optional)")
        PanelField(label: label) { PageTextArea(label: label, id: "task-condition", text: $draft.condition, height: 66) }
        if !draft.condition.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            note(reviewed || stays ? ui("Runs on each new match until the end date or until you stop it.")
                 : ui("Each run checks this condition. A repeating schedule and deadline are required."))
        }
        Toggle(ui("Deadline"), isOn: $draft.ends).toggleStyle(PageSwitch(accent: session.palette)).padding(.vertical, 4).accessibilityIdentifier("workspace.task-ends")
        if draft.ends { PanelField(label: ui("Stop after")) { PageDateField(label: ui("Stop after"), id: "task-stop-after", date: $draft.end) } }
    }

    private var permissions: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("What it does")).pageText(14, 21, .semibold).accessibilityAddTraits(.isHeader)
            note(ui("Choose what this task may do each time it runs. It can’t use other apps or windows. You can pause or delete it at any time."))
            ForEach(Draft.Operation.allCases, id: \.self) { operation in
                Toggle(name(operation), isOn: Binding(get: { draft.operations.contains(operation) }, set: { if $0 { draft.operations.insert(operation) } else { draft.operations.remove(operation) } }))
                    .toggleStyle(PageSwitch(accent: session.palette)).padding(.vertical, 4).accessibilityIdentifier("workspace.task-may-\(operation.rawValue)")
            }
        }
    }

    private func name(_ operation: Draft.Operation) -> String {
        switch operation {
        case .notify: ui("Notify me of results")
        case .readWeb: ui("Search and read public web pages")
        case .readTodos: ui("Read local to-dos")
        case .readGoals: ui("Read local goals")
        case .createTodo: ui("Add local to-dos without reminders")
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func save() async {
        guard !busy, session.uses(client) else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            try await client.saveTask(draft, id: task?.id, reviewed: reviewed, request: request)
            session.notice = "Saved"
            session.tasksChanged()
            dismiss()
            saved()
        } catch {
            session.accessFailed(error, from: client)
            let lost = (error as? ComputerAPI.Failure)?.status == 0
            problem = !lost ? ui.described(error) : task == nil ? ui("The save was not confirmed. Your draft is retained; retrying uses the same creation key.")
                : ui("The edit was not confirmed and may already be saved. Read its current state before retrying; this draft is retained.")
        }
    }
}

/// A to-do and its reminder.
struct WorkspaceTodoEditor: View {
    @Environment(\.workspaceStrings) private var ui
    /// nil: a new one.
    let id: String?
    let client: WorkspaceClient
    let session: WorkspaceSession
    let saved: () -> Void
    @State private var todo: WorkspaceClient.Todo?
    @State private var draft = WorkspaceClient.TodoDraft()
    @State private var original = WorkspaceClient.TodoDraft()
    @State private var loading = false
    @State private var busy = false
    @State private var problem: String?
    @State private var asking: Question?
    @State private var request = UUID()
    @Environment(\.dismiss) private var dismiss

    private enum Question { case discard, reload }
    private var plan: WorkspaceClient.Todo.Plan? { session.index?.proactiveAgent == true ? todo?.plan : nil }
    private var zone: TimeZone { plan.flatMap { TimeZone(identifier: $0.timeZone) } ?? .current }

    init(id: String?, client: WorkspaceClient, session: WorkspaceSession, saved: @escaping () -> Void) {
        self.id = id
        self.client = client
        self.session = session
        self.saved = saved
        var draft = WorkspaceClient.TodoDraft()
        draft.due = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 60).rounded(.up) * 60 + 3_600)
        _draft = State(initialValue: draft)
        _original = State(initialValue: draft)
        _loading = State(initialValue: id != nil)
    }

    var body: some View {
        PanelDialog(width: 520) {
            PanelDialogHead(title: id == nil ? ui("New task") : ui("Edit task"), id: "todo-close", tool: 44, close: leave)
        } content: {
            VStack(alignment: .leading, spacing: 16) {
                if loading { PanelWaiting().padding(.bottom, 20) } else { fields }
            }
            .padding(EdgeInsets(top: 12, leading: 20, bottom: 20, trailing: 20))
        } foot: {
            PageFormFoot(id: "todo", problem: problem, reload: id == nil ? nil : { if draft != original { asking = .reload } else { Task { await load() } } }) {
                Button(ui("Cancel"), action: leave).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.todo-cancel")
                Button(busy ? ui("Saving…") : ui("Save")) { Task { await save() } }.buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette))
                    .keyboardShortcut(.defaultAction).disabled(loading).accessibilityIdentifier("workspace.todo-save")
            }
        }
        .disabled(busy).interactiveDismissDisabled(busy || draft != original)
        .task { if id != nil { await load() } }
        .alert(asking == .reload ? ui("Replace these edits with the saved task?") : ui("Discard your changes?"), isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { question in
            switch question {
            case .discard: Button(ui(LocalizedStringResource("ask.discard", defaultValue: "Discard")), role: .destructive) { dismiss() }.accessibilityIdentifier("workspace.todo-discard")
            case .reload: Button(ui("Load latest")) { Task { await load() } }.accessibilityIdentifier("workspace.todo-reload-confirm")
            }
            Button(ui("Cancel"), role: .cancel) {}
        } message: { question in
            Text(question == .reload ? ui("This discards the edits in this sheet and loads the current saved version. It does not rewrite the task.")
                 : ui("Your unsaved edits will be discarded. Closing this sheet does not undo a request already submitted."))
        }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
    }

    @ViewBuilder private var fields: some View {
        PanelField(label: ui(LocalizedStringResource("todo.title", defaultValue: "Task"))) {
            PageTextField(label: ui(LocalizedStringResource("todo.title", defaultValue: "Task")), id: "todo-title", text: $draft.title, first: true)
        }
        PanelField(label: ui("Notes")) { PageTextArea(label: ui("Notes"), id: "todo-notes", text: $draft.notes) }
        Toggle(ui("Set a due time"), isOn: $draft.timed).toggleStyle(PageSwitch(accent: session.palette)).frame(minHeight: 44)
            .accessibilityIdentifier("workspace.todo-timed")
        if draft.timed {
            VStack(alignment: .leading, spacing: 12) {
                let label = plan == nil ? ui("Date and time") : ui("Choose a time")
                PanelField(label: label) { PageDateField(label: label, id: "todo-due", date: $draft.due, zone: zone, timeOnly: plan != nil) }
                note(preview)
                if plan == nil, let saved = todo?.timeZone, saved != zone.identifier {
                    note(ui("The saved task uses \(saved). Unchanged timing is preserved; a new time uses this device’s zone.")).padding(.top, 4)
                }
            }
        }
        note(ui("A new or changed due time schedules one reminder. Completing cancels an unclaimed reminder; reopening does not rearm the old one."))
    }

    private var preview: String {
        if let plan { return ui("Planned for \(plan.date) · \(zone.identifier)") + " · " + ui.hour(draft.due.timeIntervalSince1970 * 1_000) }
        let style = Date.FormatStyle(locale: ui.formatLocale, timeZone: zone)
        let when = draft.due.formatted(style.year().month(.abbreviated).day().hour().minute().timeZone(.localizedGMT(.long)))
        return [ui("This device’s time zone: \(zone.identifier)."), when,
                draft.due < Date() ? ui("Past due: the Host will queue one reminder when it processes this task.") : nil].compactMap { $0 }.joined(separator: " ")
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func leave() {
        if draft != original { asking = .discard } else { dismiss() }
    }

    private func load() async {
        guard let id, session.uses(client) else { return }
        do {
            let current = try await client.todo(id)
            guard !Task.isCancelled, session.uses(client) else { return }
            todo = current
            draft.title = current.title
            draft.notes = current.notes
            draft.timed = current.dueAt != nil
            if let due = current.due { draft.due = due }
            if let plan = current.plan, let day = try? Date(plan.date + "T09:00:00Z", strategy: .iso8601), let zone = TimeZone(identifier: plan.timeZone) {
                draft.due = day.addingTimeInterval(-TimeInterval(zone.secondsFromGMT(for: day)))
            }
            original = draft
            problem = nil
            loading = false
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }

    private func save() async {
        guard !busy, session.uses(client) else { return }
        guard !draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { problem = ui("Enter a task title."); return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            let retimed = draft.timed != original.timed || draft.timed && draft.due != original.due
            try await client.saveTodo(draft, replacing: todo, timeChanged: todo == nil || retimed, zone: zone, planning: session.index?.proactiveAgent == true, request: request)
            session.notice = "Saved"
            session.tasksChanged()
            dismiss()
            saved()
        } catch {
            session.accessFailed(error, from: client)
            let lost = (error as? ComputerAPI.Failure)?.status == 0
            problem = lost ? ui("Save was not confirmed; the Host may already have it. Check the list before adding it again. Retrying here will not create a duplicate.") : ui.described(error)
        }
    }
}

/// A public page to watch: where, which part, how often.
struct WorkspaceWatchEditor: View {
    @Environment(\.workspaceStrings) private var ui
    var watch: WorkspaceClient.PageWatch?
    let client: WorkspaceClient
    let session: WorkspaceSession
    let saved: () -> Void
    @State private var draft: WorkspaceClient.WatchDraft
    @State private var original: WorkspaceClient.WatchDraft
    @State private var request = UUID()
    @State private var busy = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss

    init(watch: WorkspaceClient.PageWatch? = nil, client: WorkspaceClient, session: WorkspaceSession, saved: @escaping () -> Void) {
        self.watch = watch
        self.client = client
        self.session = session
        self.saved = saved
        let draft = watch.map(WorkspaceClient.WatchDraft.init) ?? .init()
        _draft = State(initialValue: draft)
        _original = State(initialValue: draft)
    }

    var body: some View {
        PageForm(title: watch == nil ? ui("Watch a public page") : ui("Edit page watch"),
                 message: ui("Checks use a fresh anonymous browser session, without sign-in or site JavaScript. They compare readable text, not the meaning or accuracy of an event."),
                 problem: problem, confirm: ui("Save"), id: "watch-editor", busy: busy, dirty: draft != original, accent: session.palette, tool: 44, save: { Task { await save() } }) {
            PanelField(label: ui("Name")) { PageTextField(label: ui("Name"), id: "watch-name", text: $draft.name, first: true) }
            PanelField(label: ui("Public page URL"), help: ui("Use a public link, not credentials or a private/session URL.")) {
                PageTextField(label: ui("Public page URL"), id: "watch-url", text: $draft.url)
            }
            PanelField(label: ui("Text scope"), help: ui("Optional: one visible element such as main. Leave blank for the page body. Missing or ambiguous scopes are errors.")) {
                PageTextField(label: ui("Text scope"), id: "watch-selector", text: $draft.selector, prompt: "main")
            }
            PanelField(label: ui("Interval in minutes"), help: ui("5 to 1,440 minutes. Checks run one at a time; missed periods are not replayed.")) {
                PageTextField(label: ui("Interval in minutes"), id: "watch-interval", text: $draft.interval)
            }
            Toggle(ui("Enable scheduled checks"), isOn: $draft.enabled)
                .toggleStyle(PageSwitch(accent: session.palette, help: ui("Allow recurring reads of this public page while this Host stays awake. Clients may close. Pausing discards unrecorded results from a read already in flight.")))
                .padding(.vertical, 4).accessibilityIdentifier("workspace.watch-enabled")
        }
    }

    private func save() async {
        guard !busy, session.uses(client) else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            try await client.saveWatch(draft, replacing: watch, request: request)
            session.notice = "Saved"
            session.tasksChanged()
            dismiss()
            saved()
        } catch {
            session.accessFailed(error, from: client)
            let lost = (error as? ComputerAPI.Failure)?.status == 0
            problem = !lost ? ui.described(error) : watch == nil ? ui("The save was not confirmed and may already exist. Retrying this form uses the same creation key.")
                : ui("The edit was not confirmed and may already be saved. Read the latest state before deciding to retry; this draft is still here.")
        }
    }
}
