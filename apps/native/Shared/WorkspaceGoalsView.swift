import SwiftUI

enum GoalArea: String, CaseIterable, Identifiable {
    case health, relationships, finance, career, interests, productivity, other
    var id: String { rawValue }
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .health: ui("Health")
        case .relationships: ui("Relationships")
        case .finance: ui("Finance")
        case .career: ui("Career")
        case .interests: ui("Interests")
        case .productivity: ui("Productivity")
        case .other: ui("Something else")
        }
    }
    /// The page's icon.
    var glyph: String {
        switch self {
        case .health: "heart"
        case .relationships: "users"
        case .finance: "dollar"
        case .career: "briefcase"
        case .interests: "palette"
        case .productivity: "laptop"
        case .other: "checkSquare"
        }
    }
    func heading(_ ui: WorkspaceStrings) -> String {
        self == .other ? ui("Create a goal") : ui("Create a \(title(ui).localizedLowercase) goal")
    }
    func draft(_ ui: WorkspaceStrings) -> String {
        self == .other ? ui("Help me set a goal. Ask me a few questions first, then track it on my Goals page.") :
            ui("Help me set a \(title(ui).localizedLowercase) goal. Ask me a few questions first, then track it on my Goals page.")
    }
}

struct WorkspaceGoalsView: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var list: WorkspaceClient.GoalList?
    @State private var expanded = false
    @State private var completed = false
    @State private var loading = true
    @State private var problem: String?

    private var display: HostRecord.GoalDisplay {
        app.store.selected?.goalDisplay ?? HostRecord.GoalDisplay()
    }

    private func setting(_ key: WritableKeyPath<HostRecord.GoalDisplay, Bool>) -> Binding<Bool> {
        Binding(get: { display[keyPath: key] }, set: { value in
            var next = display
            next[keyPath: key] = value
            do { try app.store.rememberGoalDisplay(next, for: session.host) }
            catch { problem = ui("Couldn’t save this view. Reload Goals to try again.") }
        })
    }

    var body: some View {
        ScrollViewReader { proxy in
            WorkspacePageColumn(title: ui("Goals"), pinned: true) {
                Menu {
                    Toggle(ui("Show subtitles"), isOn: setting(\.subtitles))
                        .accessibilityIdentifier("workspace.goal-subtitles")
                    Toggle(ui("Sort automatically"), isOn: setting(\.automatic))
                        .accessibilityIdentifier("workspace.goal-sort")
                    Toggle(ui("Completed goals"), isOn: $completed)
                        .accessibilityIdentifier("workspace.goal-completed-list")
                } label: { PageMenuLabel() }
                .workspaceValueMenu().fixedSize().accessibilityLabel(ui("Page options")).accessibilityIdentifier("workspace.goals-menu")
                .disabled(session.saving || loading || problem != nil)
            } content: {
                VStack(alignment: .leading, spacing: 0) {
                    if let message = session.goalIssue.map(ui.error) ?? problem {
                        GoalProblem(message: message) { problem = nil; session.reloadGoals() }.padding(.top, 20)
                    } else if list == nil && loading {
                        ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(40)
                    }
                    if let list {
                        WorkspaceGoalRows(list: list, display: display, completed: completed, expanded: $expanded, session: session)
                            .disabled(loading || session.saving || session.loading || problem != nil || session.goalIssue != nil)
                    }
                }
                .padding(.top, 26)
            }
            .onChange(of: completed) { _, show in
                withAnimation(reduced ? nil : .easeInOut(duration: 0.22)) { proxy.scrollTo(show ? "completed" : "tracking", anchor: .top) }
            }
        }
        .task(id: session.reload) {
            loading = true
            do {
                let current = try await client.trackedGoals()
                guard !Task.isCancelled, session.uses(client), session.shown == .goals else { return }
                list = current
                problem = nil
                session.reviewGoal(in: current)
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                session.accessFailed(error, from: client)
                list = nil
                problem = ui("Couldn’t load this list.")
            }
            loading = false
        }
    }
}

struct WorkspaceGoalRows: View {
    @Environment(\.workspaceStrings) private var ui
    let list: WorkspaceClient.GoalList
    let display: HostRecord.GoalDisplay
    let completed: Bool
    @Binding var expanded: Bool
    let session: WorkspaceSession

    var body: some View {
        let groups = list.groups(query: "", automatic: display.automatic, expanded: expanded)
        LazyVStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Circle().fill(Color(light: 0x1D371E, dark: 0x1D371E)).frame(width: 24, height: 24)
                    .overlay { Circle().fill(Color(light: 0x0AB122, dark: 0x0AB122)).frame(width: 6, height: 6) }.accessibilityHidden(true)
                Text(ui("Tracking")).pageText(18, 24, .medium).foregroundStyle(Color(light: 0x246B35, dark: 0x0AB122)).accessibilityAddTraits(.isHeader)
            }
            .frame(minHeight: 32).padding(.bottom, 8).id("tracking")
            if groups.tracking.isEmpty {
                Text(ui("No goals being tracked yet. Tell your assistant what you’re working toward in chat."))
                    .pageText(14, 22).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 20).padding(.bottom, 32).accessibilityIdentifier("workspace.goals-empty")
            }
            ForEach(groups.tracking, id: \.rowID) { goal in GoalRow(entry: goal, subtitle: display.subtitles, session: session) }
            if groups.more > 0 {
                Button { expanded = true } label: {
                    HStack(spacing: 14) {
                        GlyphIcon("more", size: 18).frame(width: 24)
                        Text(ui("Show \(groups.more) more")).pageText(16, 24)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.goals-more")
            }
            if completed {
                Text(ui("Completed goals")).pageText(18, 24, .medium).padding(.top, 28).padding(.bottom, 8)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.goals-completed").id("completed")
                if groups.completed.isEmpty { Text(ui("Nothing here yet")).pageText(14, 22).foregroundStyle(Theme.workspaceSecondary) }
                ForEach(groups.completed, id: \.rowID) { goal in GoalRow(entry: goal, subtitle: display.subtitles, session: session) }
            }
            Text(ui("Create a goal")).pageText(18, 24, .medium).padding(.top, 44).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
            ForEach(GoalArea.allCases) { area in
                Button { session.goalReview = .area(area) } label: {
                    HStack(spacing: 16) {
                        GlyphIcon(area.glyph, size: 22)
                        Text(verbatim: area.title(ui)).pageText(16, 24).frame(maxWidth: .infinity, alignment: .leading)
                        GlyphIcon("chevron", size: 18).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .frame(minHeight: 48).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-create.\(area.id)")
            }
        }
        .multilineTextAlignment(.leading)
    }
}

private struct GoalRow: View {
    @Environment(\.workspaceStrings) private var ui
    let entry: WorkspaceClient.TrackedGoal
    let subtitle: Bool
    let session: WorkspaceSession
    @State private var hovered = false
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let goal = entry.goal
        HStack(alignment: .top, spacing: 4) {
            Button { Task { await session.changeGoal(.complete, on: entry) } } label: {
                GoalCheck(done: goal.completed, accent: session.palette)
                    .frame(width: 24, height: 23).padding(.vertical, 10).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityAddTraits(goal.completed ? .isSelected : [])
            .accessibilityLabel(goal.completed ? ui("Reopen \(goal.title)") : ui("Complete \(goal.title)"))
            .accessibilityIdentifier("workspace.goal-check.\(entry.id)")
            Button { session.goalReview = .detail(entry) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: goal.title).pageText(16, 23, .medium).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    if subtitle {
                        Text(verbatim: entry.status).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary)
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    }
                }
                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 10).padding(.leading, 10)
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-open.\(entry.id)")
            GoalMenu(goal: entry, session: session, rename: { session.goalReview = .rename(entry) }) { RowMenuLabel(title: ui("More: \(goal.title)")) }
                .focused($focused).revealed(hovered || focused).padding(.top, 8)
        }
        .padding(.bottom, 4)
        #if os(macOS)
        .padding(.horizontal, 8)
        .background(hovered || focused ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 16))
        .padding(.horizontal, -8)
        #endif
        .onHover { hovered = $0 }
    }
}

struct GoalCheck: View {
    let done: Bool
    var accent = WorkspaceAppearance.Accent.auto
    var body: some View {
        RoundedRectangle(cornerRadius: 4).strokeBorder(done ? .clear : Color(light: 0x74767A, dark: 0x96989B), lineWidth: 2)
            .background(done ? accent.fill : .clear, in: RoundedRectangle(cornerRadius: 4))
            .overlay { if done { GlyphIcon("check", size: 14).foregroundStyle(accent.ink) } }
            .frame(width: 18, height: 18)
    }
}

struct GoalMenu<Mark: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let goal: WorkspaceClient.TrackedGoal
    let session: WorkspaceSession
    let rename: () -> Void
    var edit: (() -> Void)?
    @ViewBuilder let mark: () -> Mark
    @State private var removal: WorkspaceClient.TrackedGoal?

    var body: some View {
        Menu {
            Button(ui("Discuss")) {
                Task { await session.draftGoal(goal.discussion(ui), subject: goal.goal.title, original: goal) }
            }.accessibilityIdentifier("workspace.goal-discuss.\(goal.id)")
            Button(ui("Rename"), action: rename).accessibilityIdentifier("workspace.goal-rename.\(goal.id)")
            if let edit { Button(ui("Edit goal"), action: edit).accessibilityIdentifier("workspace.goal-edit.\(goal.id)") }
            Button(ui("Add subgoal")) {
                Task { await session.draftGoal(goal.subgoal(ui), subject: goal.goal.title, original: goal) }
            }.accessibilityIdentifier("workspace.goal-subgoal.\(goal.id)")
            Button(goal.goal.completed ? ui("Reopen") : ui("Complete")) {
                Task { await session.changeGoal(.complete, on: goal) { _ in session.goalReview = nil } }
            }.accessibilityIdentifier("workspace.goal-complete.\(goal.id)")
            Button(ui("Delete"), role: .destructive) { removal = goal }
                .accessibilityIdentifier("workspace.goal-remove.\(goal.id)")
        } label: { mark() }
        .workspaceValueMenu().fixedSize()
        .accessibilityIdentifier("workspace.goal-menu.\(goal.id)")
        .alert(ui("Delete \(removal?.goal.title ?? "")?"),
               isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }), presenting: removal) { original in
            Button(ui("Delete"), role: .destructive) {
                Task { await session.changeGoal(.delete, on: original) { _ in session.goalReview = nil } }
            }.accessibilityIdentifier("workspace.goal-delete-confirm")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.goal-delete-cancel")
        } message: { _ in
            Text(ui("Linked tasks, reminders and scheduled work won’t be deleted or stopped."))
        }
    }
}

struct GoalProblem: View {
    @Environment(\.workspaceStrings) private var ui
    let message: String
    let reload: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: message).pageText(14, 22).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.goal-problem")
            Button(ui("Reload"), action: reload).buttonStyle(PageButtonStyle()).padding(.top, 8).accessibilityIdentifier("workspace.goal-reload")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
