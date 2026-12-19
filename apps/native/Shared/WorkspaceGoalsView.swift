import SwiftUI

enum GoalArea: String, CaseIterable, Identifiable {
    case health, relationships, finance, career, interests, productivity, other
    var id: String { rawValue }
    var title: String {
        switch self {
        case .health: String(localized: "Health")
        case .relationships: String(localized: "Relationships")
        case .finance: String(localized: "Finance")
        case .career: String(localized: "Career")
        case .interests: String(localized: "Interests")
        case .productivity: String(localized: "Productivity")
        case .other: String(localized: "Something else")
        }
    }
    var symbol: String {
        switch self {
        case .health: "heart"
        case .relationships: "person.2"
        case .finance: "dollarsign"
        case .career: "briefcase"
        case .interests: "paintpalette"
        case .productivity: "laptopcomputer"
        case .other: "checkmark.square"
        }
    }
    var heading: String {
        self == .other ? String(localized: "Create a goal") : String(localized: "Create a \(title.localizedLowercase) goal")
    }
    var draft: String {
        self == .other ? String(localized: "Help me set a goal. Ask me a few questions first, then track it on my Goals page.") :
            String(localized: "Help me set a \(title.localizedLowercase) goal. Ask me a few questions first, then track it on my Goals page.")
    }
}

struct WorkspaceGoalsView: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var list: WorkspaceClient.GoalList?
    @State private var query = ""
    @State private var expanded = false
    @State private var completed = false
    @State private var loading = true
    @State private var problem: String?
    @FocusState private var filtering: Bool

    private var display: HostRecord.GoalDisplay {
        app.store.selected?.goalDisplay ?? HostRecord.GoalDisplay()
    }

    private func setting(_ key: WritableKeyPath<HostRecord.GoalDisplay, Bool>) -> Binding<Bool> {
        Binding(get: { display[keyPath: key] }, set: { value in
            var next = display
            next[keyPath: key] = value
            do { try app.store.rememberGoalDisplay(next, for: session.host) }
            catch { problem = String(localized: "Couldn’t save this view. Reload Goals to try again.") }
        })
    }

    var body: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 12) {
                HStack(spacing: 12) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                        TextField(String(localized: "Search this list"), text: $query)
                            .focused($filtering).textFieldStyle(.plain).accessibilityIdentifier("workspace.filter")
                    }
                    .padding(.horizontal, 14).frame(minHeight: Theme.buttonHeight)
                    .background(Theme.surface, in: Capsule()).contentShape(Capsule()).onTapGesture { filtering = true }
                    Menu {
                        Toggle(String(localized: "Show subtitles"), isOn: setting(\.subtitles))
                            .accessibilityIdentifier("workspace.goal-subtitles")
                        Toggle(String(localized: "Sort automatically"), isOn: setting(\.automatic))
                            .accessibilityIdentifier("workspace.goal-sort")
                        Toggle(String(localized: "Completed goals"), isOn: $completed)
                            .accessibilityIdentifier("workspace.goal-completed-list")
                    } label: {
                        Image(systemName: "ellipsis").font(.system(size: 18))
                            .frame(width: 44, height: 44).background(Theme.surface, in: Circle()).contentShape(Rectangle())
                            .accessibilityLabel(String(localized: "Goal actions"))
                    }
                    .workspaceValueMenu().fixedSize().accessibilityIdentifier("workspace.goals-menu")
                }
                .disabled(session.saving || loading || problem != nil)
                if let message = session.goalIssue?.localizedDescription ?? problem {
                    GoalProblem(message: message) { problem = nil; session.reloadGoals() }
                } else if list == nil && loading {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                if let list {
                    ScrollView {
                        WorkspaceGoalRows(list: list, query: query, display: display, completed: completed,
                                          expanded: $expanded, session: session)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .disabled(loading || session.saving || session.loading || problem != nil || session.goalIssue != nil)
                    .onChange(of: completed) { _, show in
                        filtering = false
                        withAnimation(reduced ? nil : .easeInOut(duration: 0.22)) {
                            proxy.scrollTo(show ? "completed" : "tracking", anchor: .top)
                        }
                    }
                    .onChange(of: query) { _, _ in proxy.scrollTo("tracking", anchor: .top) }
                } else if !loading { Spacer() }
            }
            .frame(maxWidth: 768).padding(.horizontal, 16).frame(maxWidth: .infinity)
        }
        .task(id: session.reload) {
            loading = true
            do {
                let current = try await client.trackedGoals()
                guard !Task.isCancelled, session.uses(client), session.page == .goals else { return }
                list = current
                problem = nil
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                session.accessFailed(error, from: client)
                list = nil
                problem = String(localized: "Couldn’t load this list.")
            }
            loading = false
        }
    }
}

struct WorkspaceGoalRows: View {
    let list: WorkspaceClient.GoalList
    let query: String
    let display: HostRecord.GoalDisplay
    let completed: Bool
    @Binding var expanded: Bool
    let session: WorkspaceSession
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let groups = list.groups(query: query, automatic: display.automatic, expanded: expanded)
        LazyVStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Circle().fill(.green).frame(width: 6, height: 6).frame(width: 24, height: 24)
                    .background(.green.opacity(0.13), in: Circle()).accessibilityHidden(true)
                Text(String(localized: "Tracking")).font(.headline).accessibilityAddTraits(.isHeader)
            }.padding(.vertical, 12).id("tracking")
            if groups.tracking.isEmpty {
                Text(query.isEmpty ? String(localized: "No goals being tracked yet. Tell your assistant what you’re working toward in chat.") :
                        String(localized: "No matches"))
                    .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true).padding(.vertical, 12)
                    .accessibilityIdentifier("workspace.goals-empty")
            }
            ForEach(groups.tracking, id: \.rowID) { goal in row(goal) }
            if groups.more > 0 {
                Button { expanded = true } label: {
                    Label(String(localized: "Show \(groups.more) more"), systemImage: "ellipsis")
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).foregroundStyle(Theme.secondaryText).accessibilityIdentifier("workspace.goals-more")
            }
            if completed {
                Text(String(localized: "Completed goals")).font(.headline).padding(.top, 20).padding(.bottom, 8)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.goals-completed").id("completed")
                if groups.completed.isEmpty {
                    Text(String(localized: "Nothing here yet")).foregroundStyle(Theme.secondaryText)
                }
                ForEach(groups.completed, id: \.rowID) { goal in row(goal) }
            }
            if query.isEmpty {
                Text(String(localized: "Create a goal")).font(.headline).padding(.top, 28).padding(.bottom, 8)
                    .accessibilityAddTraits(.isHeader)
                ForEach(GoalArea.allCases) { area in
                    Button { session.goalReview = .area(area) } label: {
                        HStack(spacing: 14) {
                            Image(systemName: area.symbol).font(.system(size: 20)).frame(width: 28).accessibilityHidden(true)
                            Text(verbatim: area.title).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right").font(.system(size: 16)).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                        }
                        .frame(minHeight: 48).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-create.\(area.id)")
                }
            }
        }
        .multilineTextAlignment(.leading).padding(.bottom, 20)
    }

    private func row(_ entry: WorkspaceClient.TrackedGoal) -> some View {
        let goal = entry.goal
        return HStack(alignment: .top, spacing: 4) {
            Button { Task { await session.changeGoal(.complete, on: entry) } } label: {
                Image(systemName: goal.completed ? "checkmark.square.fill" : "square")
                    .font(.system(size: 20)).foregroundStyle(goal.completed ? Theme.accent : Theme.secondaryText)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityAddTraits(goal.completed ? .isSelected : [])
            .accessibilityLabel(goal.completed ? String(localized: "Reopen \(goal.title)") : String(localized: "Complete \(goal.title)"))
            .accessibilityIdentifier("workspace.goal-check.\(entry.id)")
            Button { session.goalReview = .detail(entry) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: goal.title).font(.body.weight(.medium)).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    if display.subtitles {
                        Text(verbatim: entry.status).font(.subheadline).foregroundStyle(Theme.secondaryText)
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    }
                }
                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 9)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-open.\(entry.id)")
            GoalMenu(goal: entry, session: session, rename: { session.goalReview = .rename(entry) })
        }
    }
}

struct GoalMenu: View {
    let goal: WorkspaceClient.TrackedGoal
    let session: WorkspaceSession
    let rename: () -> Void
    @State private var removal: WorkspaceClient.TrackedGoal?

    var body: some View {
        Menu {
            Button(String(localized: "Discuss")) {
                Task { await session.draftGoal(goal.discussion, subject: goal.goal.title, original: goal) }
            }.accessibilityIdentifier("workspace.goal-discuss.\(goal.id)")
            Button(String(localized: "Rename"), action: rename).accessibilityIdentifier("workspace.goal-rename.\(goal.id)")
            Button(String(localized: "Add subgoal")) {
                Task { await session.draftGoal(goal.subgoal, subject: goal.goal.title, original: goal) }
            }.accessibilityIdentifier("workspace.goal-subgoal.\(goal.id)")
            Button(goal.goal.completed ? String(localized: "Reopen") : String(localized: "Complete")) {
                Task { await session.changeGoal(.complete, on: goal) { _ in session.goalReview = nil } }
            }.accessibilityIdentifier("workspace.goal-complete.\(goal.id)")
            Button(String(localized: "Delete"), role: .destructive) { removal = goal }
                .accessibilityIdentifier("workspace.goal-remove.\(goal.id)")
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: 44, height: 44).contentShape(Rectangle())
                .accessibilityLabel(String(localized: "More: \(goal.goal.title)"))
        }
        .workspaceValueMenu().fixedSize()
        .accessibilityIdentifier("workspace.goal-menu.\(goal.id)")
        .alert(String(localized: "Delete \(removal?.goal.title ?? "")?"),
               isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }), presenting: removal) { original in
            Button(String(localized: "Delete"), role: .destructive) {
                Task { await session.changeGoal(.delete, on: original) { _ in session.goalReview = nil } }
            }.accessibilityIdentifier("workspace.goal-delete-confirm")
            Button(String(localized: "Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.goal-delete-cancel")
        } message: { _ in
            Text(String(localized: "Linked tasks, reminders and scheduled work won’t be deleted or stopped."))
        }
    }
}

struct GoalProblem: View {
    let message: String
    let reload: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: message).font(.callout).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.goal-problem")
            Button(action: reload) {
                Text(String(localized: "Reload")).fontWeight(.medium).padding(.horizontal, 16)
                    .frame(minHeight: 44).background(Theme.surface, in: Capsule()).contentShape(Rectangle())
            }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.goal-reload")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
