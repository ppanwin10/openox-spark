import SwiftUI

/// The to-dos: one list for the person and the assistant, or one of them.
struct WorkspaceTodosPage: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Todo = WorkspaceClient.Todo
    private enum Filter { case open, completed, all }
    let id: String?
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var list: WorkspaceClient.TodoList?
    @State private var problem: String?
    @State private var retry = 0
    @State private var filter = Filter.open
    @State private var creating = false
    @State private var editing: String?
    @State private var deleting: Todo?
    @State private var working: String?

    private var title: String { ui(LocalizedStringResource("todos.title", defaultValue: "Tasks")) }

    var body: some View {
        WorkspaceBarPage(title: title) {
            if list != nil, id == nil {
                Button { creating = true } label: { HStack(spacing: 6) { GlyphIcon("plus", size: 16); Text(ui("New task")) } }
                    .buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette)).accessibilityIdentifier("workspace.todo-new")
            }
        } content: {
            if let problem { PanelFailure(text: problem) { retry += 1 } }
            else if let list {
                if let id {
                    PageBack(title: title) { session.navigate("todos") }
                    if let todo = list.todos.first(where: { $0.id == id }) { detail(todo) }
                    else { PanelFailure(text: ui("This task no longer exists in the current workspace.")) { retry += 1 } }
                    note
                } else { all(list) }
            } else { PanelLoader(size: 24, color: session.palette.fill).padding(.vertical, 64).frame(maxWidth: .infinity) }
        }
        .task(id: "\(session.reload)-\(session.taskRevision)-\(retry)") { await load() }
        .sheet(isPresented: $creating) { WorkspaceTodoEditor(id: nil, client: client, session: session) { retry += 1 } }
        .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
            if let editing { WorkspaceTodoEditor(id: editing, client: client, session: session) { retry += 1 } }
        }
        .alert(ui("Delete \"\(deleting?.title ?? "")\"?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { todo in
            Button(ui("Delete"), role: .destructive) { Task { await remove(todo) } }.accessibilityIdentifier("workspace.todo-delete-confirm")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { _ in Text(ui("This removes the task and cancels reminders that have not been claimed. Notices already published may remain in Inbox or on devices.")) }
    }

    private var note: some View {
        PageNote(text: ui("This Host handles reminders without a model. Keep it awake; closing a client page does not stop it.")).padding(.horizontal, 4).padding(.vertical, 12)
    }

    @ViewBuilder private func all(_ list: WorkspaceClient.TodoList) -> some View {
        let shown = list.todos.filter { filter == .all || $0.completed == (filter == .completed) }
        PageNote(text: ui("One saved list for you and your assistant, shared by devices paired to this Host.")).padding(EdgeInsets(top: 8, leading: 4, bottom: 16, trailing: 4))
        PageFilters(value: $filter, choices: [(value: .open, title: ui(LocalizedStringResource("todos.open", defaultValue: "Open")), id: "todos-open"),
                                              (value: .completed, title: ui("Completed"), id: "todos-completed"), (value: .all, title: ui("All"), id: "todos-all")])
            .frame(maxWidth: .infinity).padding(.bottom, 16)
        if let warning = list.warning {
            Text(verbatim: ui.host(warning)).pageText(14, 21).foregroundStyle(Theme.problem).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
        if shown.isEmpty {
            PageEmpty(title: ui("Nothing to do here"), text: list.todos.isEmpty ? ui("Add a task yourself, or ask your assistant to save one.")
                      : ui("No tasks match this filter. Choose another status to see the rest."), icon: "check")
        } else {
            VStack(spacing: 0) {
                ForEach(Array(shown.enumerated()), id: \.element.id) { place, todo in
                    if place > 0 { Theme.cardRule.frame(height: 1).padding(.horizontal, 20).padding(.top, -1) }
                    row(todo)
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
        }
        note
    }

    private func row(_ todo: Todo) -> some View {
        HStack(spacing: 12) {
            toggle(todo)
            Button { session.navigate("todos/" + todo.id) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: todo.title).pageText(15, 20, .semibold).strikethrough(todo.completed).foregroundStyle(todo.completed ? Theme.workspaceSecondary : Theme.text).lineLimit(1)
                    if !todo.notes.isEmpty { Text(verbatim: todo.notes).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).lineLimit(1) }
                    Text(verbatim: [day(todo), reminder(todo)].compactMap { $0 }.joined(separator: " · ")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                }
                .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading).padding(.vertical, 8).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading).accessibilityIdentifier("workspace.todo-open.\(todo.id)")
            delete(todo)
        }
        .padding(.horizontal, 20).padding(.vertical, 14)
    }

    private func toggle(_ todo: Todo) -> some View {
        Button { Task { await complete(todo) } } label: {
            ZStack {
                if todo.completed {
                    Circle().fill(session.palette.fill)
                    GlyphIcon("check", size: 15).foregroundStyle(session.palette.ink)
                } else { Circle().strokeBorder(Theme.faint, lineWidth: 1.5) }
            }
            .frame(width: 22, height: 22).frame(width: 44, height: 44).contentShape(Rectangle()).opacity(working == todo.id ? 0.45 : 1)
        }
        .buttonStyle(WorkspacePress()).disabled(working != nil).accessibilityAddTraits(todo.completed ? .isSelected : [])
        .accessibilityLabel(todo.completed ? ui("Reopen \(todo.title)") : ui("Complete \(todo.title)")).accessibilityIdentifier("workspace.todo-toggle.\(todo.id)")
    }

    private func delete(_ todo: Todo) -> some View {
        PageIconButton(icon: "trash", title: ui("Delete"), id: "todo-delete.\(todo.id)", side: 44, size: 18) { deleting = todo }.disabled(working != nil)
    }

    private func detail(_ todo: Todo) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                toggle(todo)
                Text(verbatim: todo.title).pageText(22, 30, .semibold).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
                delete(todo)
            }
            .padding(.horizontal, -8).padding(.top, -4)
            if !todo.notes.isEmpty {
                Text(verbatim: todo.notes).pageText(15, 24).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
            }
            PageNote(text: reminder(todo)).padding(.top, 12)
            if let day = day(todo) {
                PageNote(text: todo.dueAt == nil ? day : ui("Due \(day)") + (todo.timeZone.map { " · \($0)" } ?? "")).padding(.top, 12)
            }
            Button { editing = todo.id } label: { HStack(spacing: 6) { GlyphIcon("pencil", size: 16); Text(ui("Edit")) } }.buttonStyle(PageButtonStyle(height: 44, inset: 16))
                .padding(.top, 20).accessibilityIdentifier("workspace.todo-edit")
        }
        .padding(20).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
    }

    private func day(_ todo: Todo) -> String? {
        if let due = todo.due {
            let zone = todo.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current
            return due.formatted(Date.FormatStyle(locale: ui.formatLocale, timeZone: zone).year().month(.abbreviated).day().hour().minute().timeZone(.specificName(.short)))
        }
        return todo.plan.map { ui("Planned for \($0.date) · \($0.timeZone)") }
    }

    private func reminder(_ todo: Todo) -> String {
        switch todo.reminder {
        case "pending": ui("Reminder scheduled")
        case "queued": index.richPages ? ui("Reminder sent") : ui("Reminder in Inbox")
        default: ui("No active reminder")
        }
    }

    private func load() async {
        do {
            let result = try await client.todoList()
            guard !Task.isCancelled, session.uses(client) else { return }
            list = result
            problem = nil
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }

    private func complete(_ todo: Todo) async {
        await change(todo) { try await client.completeTodo(todo, !todo.completed) }
    }

    private func remove(_ todo: Todo) async {
        await change(todo) {
            try await client.deleteTodo(todo)
            if id != nil { session.navigate("todos") }
            session.notice = "Task deleted"
        }
    }

    private func change(_ todo: Todo, _ work: () async throws -> Void) async {
        guard working == nil, session.uses(client) else { return }
        working = todo.id
        defer { working = nil }
        do { try await work(); session.tasksChanged(); retry += 1 }
        catch {
            session.accessFailed(error, from: client)
            session.notice = WorkspaceStrings.failure(error)
        }
    }
}
