import SwiftUI

/// A page with its title over the middle of its column, and at most one button beside it.
struct WorkspaceBarPage<Action: View, Content: View>: View {
    let title: String
    @ViewBuilder var action: () -> Action
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: title).pageText(17, 22, .semibold).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.page-title")
                .frame(maxWidth: .infinity, minHeight: 52).overlay(alignment: .trailing) { action() }.padding(.horizontal, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) { content() }
                    .frame(maxWidth: 700, alignment: .leading).padding(EdgeInsets(top: 8, leading: 16, bottom: 16, trailing: 16)).frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.workspaceBackground)
    }
}

struct PageTag: View {
    enum Kind { case quiet, on, outline }
    let text: String
    var kind = Kind.quiet
    var weight = Font.Weight.semibold
    var ink = Theme.workspaceSecondary

    var body: some View {
        Text(verbatim: text).pageText(12, 16, weight).foregroundStyle(ink).lineLimit(1).fixedSize().padding(.horizontal, 8).frame(height: 20)
            .background(kind == .on ? Color(light: 0xFFA500, dark: 0xF5A030).opacity(0.14) : kind == .quiet ? Theme.raised : .clear, in: Capsule())
            .overlay { if kind == .outline { Capsule().strokeBorder(Color(red: 142 / 255, green: 142 / 255, blue: 147 / 255).opacity(0.3)) } }
    }
}

/// A quiet line of a page.
struct PageNote: View {
    let text: String

    var body: some View {
        Text(verbatim: text).pageText(13, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Which part of a list shows.
struct PageFilters<Value: Hashable>: View {
    @Binding var value: Value
    let choices: [(value: Value, title: String, id: String)]

    var body: some View {
        HStack(spacing: 4) {
            ForEach(choices, id: \.value) { choice in
                let chosen = value == choice.value
                Button { value = choice.value } label: {
                    Text(verbatim: choice.title).pageText(14, 21, chosen ? .semibold : .regular).foregroundStyle(chosen ? Theme.text : Theme.workspaceSecondary)
                        .padding(.horizontal, 16).frame(minHeight: 44)
                        .background { if chosen { Capsule().fill(Theme.surface).shadow(color: .black.opacity(0.06), radius: 1.5, y: 1) } }.contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityAddTraits(chosen ? .isSelected : []).accessibilityIdentifier("workspace.\(choice.id)")
            }
        }
        .padding(4).background(Theme.raised, in: Capsule())
    }
}

/// A list that has nothing in it.
struct PageEmpty: View {
    let title, text: String
    var icon: String?
    var line: CGFloat = 22.5

    var body: some View {
        VStack(spacing: 12) {
            if let icon {
                GlyphIcon(icon, size: 24).foregroundStyle(Theme.workspaceSecondary).frame(width: 52, height: 52)
                    .background(Theme.raised, in: RoundedRectangle(cornerRadius: 16)).padding(.bottom, 4)
            }
            Text(verbatim: title).pageText(22, 28, .semibold).accessibilityAddTraits(.isHeader)
            Text(verbatim: text).pageText(15, line).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: 360)
        }
        .multilineTextAlignment(.center).padding(.vertical, 56).padding(.horizontal, 24).frame(maxWidth: .infinity).accessibilityIdentifier("workspace.page-empty")
    }
}

struct PanelFailure: View {
    @Environment(\.workspaceStrings) private var ui
    let text: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("Could not load this page")).pageText(22, 28, .semibold).accessibilityAddTraits(.isHeader)
            Text(verbatim: text).pageText(15, 22.5).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            Button(ui("Try again"), action: retry).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.page-retry")
        }
        .padding(.horizontal, 4).padding(.vertical, 24).accessibilityIdentifier("workspace.page-failure")
    }
}

/// The way back to the list a page belongs to.
struct PageBack: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) { GlyphIcon("back", size: 16); Text(verbatim: title).pageText(14, 21) }
                .foregroundStyle(Theme.workspaceSecondary).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.bottom, 12).accessibilityIdentifier("workspace.page-back")
    }
}

/// Everything that runs by itself: the scheduled tasks and the public pages being watched, and setting either up by hand.
struct WorkspaceActivityPage: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Work = WorkspaceClient.ScheduledTask
    private enum Filter { case all, schedule, watch }
    private enum Editing: Identifiable {
        case task(Work?), watch
        var id: String { switch self { case .task(let task): task?.id ?? "task"; case .watch: "watch" } }
    }
    private enum Row: Identifiable {
        case task(WorkspaceClient.ScheduledTask), watch(WorkspaceClient.PageWatch)
        var id: String { switch self { case .task(let item): item.id; case .watch(let item): item.id } }
        var name: String { switch self { case .task(let item): item.name; case .watch(let item): item.name } }
    }
    private struct Loaded { var tasks: [Work]; var followUps: [WorkspaceClient.FollowUp]; var watches: WorkspaceClient.WatchList; var readiness: WorkspaceClient.Readiness? }
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var loaded: Loaded?
    @State private var problem: String?
    @State private var retry = 0
    @State private var filter = Filter.all
    @State private var history = false
    @State private var shown = 20
    @State private var editing: Editing?
    @State private var selected: Work?
    @State private var followed: WorkspaceClient.FollowUp?
    @State private var deleting: Work?
    @State private var working: String?

    var body: some View {
        WorkspaceBarPage(title: ui("Activity")) {
            if loaded != nil || problem != nil {
                Menu {
                    Button { editing = .task(nil) } label: { MenuGlyph(title: ui("Scheduled task"), icon: "clock") }.accessibilityIdentifier("workspace.activity-new-task")
                    Button { editing = .watch } label: { MenuGlyph(title: ui("Watch a public page"), icon: "globe") }.accessibilityIdentifier("workspace.activity-new-watch")
                } label: {
                    HStack(spacing: 8) { GlyphIcon("plus", size: 16); Text(ui("Manual setup")) }
                }
                .menuStyle(.button).buttonStyle(PageButtonStyle(height: 44, inset: 16)).menuIndicator(.hidden).fixedSize().accessibilityIdentifier("workspace.activity-new")
            }
        } content: {
            if let problem { PanelFailure(text: problem) { retry += 1 } }
            else if let loaded { list(loaded) }
            else { PanelLoader(size: 24, color: session.palette.fill).padding(.vertical, 64).frame(maxWidth: .infinity) }
        }
        .task(id: "\(session.reload)-\(session.taskRevision)-\(retry)") { await load() }
        .sheet(item: $editing) { item in
            switch item {
            case .task(let task): WorkspaceTaskEditor(task: task, client: client, session: session, tool: 44) { retry += 1 }
            case .watch: WorkspaceWatchEditor(client: client, session: session) { retry += 1 }
            }
        }
        .sheet(item: $selected) { item in WorkspaceActivityTask(item: item, session: session, client: client) }
        .sheet(item: $followed) { row in WorkspaceFollowUpDetail(row: row, session: session, client: client) {} }
        .alert(ui(LocalizedStringResource("schedule.delete", defaultValue: "Delete \(deleting?.name ?? "")?")), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { item in
            Button(ui("Delete"), role: .destructive) { Task { await change(item) { try await client.deleteTask(item) } } }.accessibilityIdentifier("workspace.activity-delete-confirm")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { _ in Text(ui("It will stop running.")) }
    }

    @ViewBuilder private func list(_ loaded: Loaded) -> some View {
        let live = loaded.tasks.filter { $0.phase == .live }
        let rows = (filter == .watch ? [] : live.map(Row.task)) + (filter == .schedule ? [] : loaded.watches.watches.map(Row.watch))
        HStack(alignment: .top, spacing: 10) {
            PageTag(text: ui("Preview")).padding(.top, 2)
            PageNote(text: ui("Scheduled work and its latest recorded status. Open a task to inspect its details."))
        }
        .padding(EdgeInsets(top: 8, leading: 4, bottom: 16, trailing: 4))
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("Scheduled tasks")).pageText(18, 24, .semibold).accessibilityAddTraits(.isHeader)
            PageNote(text: ui("Tell OpenOx what you need done and when. Chat setup needs a configured model and follows your existing action permissions."))
            Button {
                Task { await session.draftTask(ui("Help me set up a recurring task. Ask what I need done and when, then confirm the details with me before creating it.")) }
            } label: { HStack(spacing: 6) { GlyphIcon("pencil", size: 16); Text(ui("Ask OpenOx")) } }
                .buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette)).disabled(session.sending || session.saving).accessibilityIdentifier("workspace.activity-ask")
        }
        .padding(EdgeInsets(top: 4, leading: 4, bottom: 24, trailing: 4))
        if let warning = loaded.watches.warning { PageNote(text: ui.host(warning)).padding(.bottom, 12) }
        PageFilters(value: $filter, choices: [(value: .all, title: ui("All"), id: "activity-all"), (value: .schedule, title: ui("Scheduled tasks"), id: "activity-tasks"),
                                              (value: .watch, title: ui("Page watches"), id: "activity-watches")]).padding(.bottom, 16)
        if rows.isEmpty {
            let hidden = !live.isEmpty || !loaded.watches.watches.isEmpty
            PageEmpty(title: hidden ? ui("Nothing of this type") : ui("Nothing scheduled yet"),
                      text: hidden ? ui("Choose All to see your other tasks and page watches.") : ui("Ask OpenOx in chat, or use manual setup. Manually created work stays paused unless you enable it."), line: 20)
        } else {
            VStack(spacing: 0) {
                ForEach(Array(rows.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }.enumerated()), id: \.element.id) { place, item in
                    if place > 0 { Theme.cardRule.frame(height: 1).padding(.horizontal, 20).padding(.top, -1) }
                    switch item {
                    case .task(let task): row(task)
                    case .watch(let watch): row(watch)
                    }
                }
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
        }
        let past = loaded.tasks.filter { $0.phase != .live }.sorted { rank($0) == rank($1) ? $0.name.localizedCompare($1.name) == .orderedAscending : rank($0) > rank($1) }
        if filter != .watch, !past.isEmpty || !loaded.followUps.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                PanelDisclosure(title: ui("History"), id: "activity-history", expanded: $history, size: 14).padding(.horizontal, 4)
                if history {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(past.prefix(shown)) { row($0) }
                        if past.count > shown { PanelMore(title: ui("See more"), id: "activity-history-more") { shown += 10 } }
                        if !loaded.followUps.isEmpty { WorkspaceFollowUps(rows: loaded.followUps) { followed = $0 } }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 20)).padding(.top, 4)
                }
            }
            .padding(.top, 12)
        }
        PageNote(text: ui("Scheduled tasks may use a model. Page watches compare anonymous static text without one. Keep this Host awake for either to run.")).padding(.horizontal, 4).padding(.top, 12)
        PageNote(text: ui("Scheduled tasks: \(live.count) · Page watches: \(loaded.watches.watches.count)")).padding(.horizontal, 4).padding(.vertical, 12)
    }

    private func rank(_ item: Work) -> Date { item.phase == .paused ? .distantFuture : item.endedAt ?? .distantPast }

    private func icon(_ name: String) -> some View {
        GlyphIcon(name, size: 18).foregroundStyle(Theme.workspaceSecondary).frame(width: 36, height: 36).background(Theme.raised, in: RoundedRectangle(cornerRadius: 8))
    }

    private func row(_ item: Work) -> some View {
        let live = item.phase == .live
        return HStack(alignment: .center, spacing: 12) {
            Button { selected = item } label: {
                HStack(alignment: .top, spacing: 12) {
                    icon("clock")
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 8) {
                            Text(verbatim: item.name).pageText(15, 20, .semibold).lineLimit(1)
                            PageTag(text: ui("Scheduled tasks"), weight: .regular, ink: Theme.text)
                            PageTag(text: live ? item.state == "running" ? ui(LocalizedStringResource("state.running", defaultValue: "Running")) : ui("Active") : item.stateTitle(ui),
                                    kind: live ? .on : .outline, ink: live ? Theme.text : Theme.workspaceSecondary)
                        }
                        Text(verbatim: item.summaryLine(ui)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                        if let last = item.lastLine(ui) { Text(verbatim: last).pageText(13, 18).foregroundStyle(item.outcome == "failed" ? Theme.problem : Theme.workspaceSecondary) }
                    }
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, minHeight: 44, alignment: .topLeading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.activity-task.\(item.id)")
            Menu { actions(item) } label: { RowMenuLabel(title: ui("More options"), size: 44) }
                .menuStyle(.button).buttonStyle(WorkspacePress()).menuIndicator(.hidden).fixedSize().disabled(working != nil).accessibilityIdentifier("workspace.activity-menu.\(item.id)")
        }
        .multilineTextAlignment(.leading).padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 84)
    }

    @ViewBuilder private func actions(_ item: Work) -> some View {
        if item.changeable {
            Button { editing = .task(item) } label: { MenuGlyph(title: ui("Edit"), icon: "pencil") }.accessibilityIdentifier("workspace.activity-edit.\(item.id)")
        }
        if item.phase != .ended {
            Button { Task { await change(item) { try await client.runTask(item.id); session.notice = "Started" } } } label: { MenuGlyph(title: ui("Run now"), icon: "play") }
                .accessibilityIdentifier("workspace.activity-run.\(item.id)")
            Button { Task { await change(item) { try await client.setTask(item, enabled: item.phase != .live) } } } label: {
                MenuGlyph(title: item.phase == .live ? ui("Pause") : ui("Resume"), icon: item.phase == .live ? "pause" : "play")
            }
            .accessibilityIdentifier("workspace.activity-toggle.\(item.id)")
        }
        if let chat = item.lastChat {
            Button { session.select(chat == index.main ? .main : .side(chat)) } label: { MenuGlyph(title: ui("Open last run"), icon: "forward") }
                .accessibilityIdentifier("workspace.activity-open.\(item.id)")
        }
        Button(role: .destructive) { deleting = item } label: { MenuGlyph(title: ui("Delete"), icon: "trash") }.accessibilityIdentifier("workspace.activity-delete.\(item.id)")
    }

    private func row(_ watch: WorkspaceClient.PageWatch) -> some View {
        Button { session.navigate("activity/watches/" + watch.id) } label: {
            HStack(spacing: 12) {
                icon("globe").frame(maxHeight: .infinity, alignment: .top)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(verbatim: watch.name).pageText(15, 20, .medium).lineLimit(1)
                        PageTag(text: ui("Page watches"), weight: .regular)
                    }
                    Text(verbatim: watch.url).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).lineLimit(1)
                    Text(verbatim: "\(watch.standing(ui)) · \(watch.result(ui))").pageText(13, 18).foregroundStyle(Theme.faint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("chevron", size: 16).foregroundStyle(Theme.faint)
            }
            .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.leading).padding(.horizontal, 20).padding(.vertical, 14).frame(minHeight: 84).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.activity-watch.\(watch.id)")
    }

    private func load() async {
        do {
            async let watches = client.pageWatches()
            async let readiness = index.alwaysOn ? try? client.readiness() : nil
            let work = try await client.agentWork(includeReminders: false)
            let next = Loaded(tasks: work.tasks, followUps: work.followUps, watches: try await watches, readiness: await readiness)
            guard !Task.isCancelled, session.uses(client) else { return }
            loaded = next
            problem = nil
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }

    private func change(_ item: Work, _ work: () async throws -> Void) async {
        guard working == nil, session.uses(client) else { return }
        working = item.id
        defer { working = nil }
        do { try await work(); session.tasksChanged(); retry += 1 }
        catch {
            session.accessFailed(error, from: client)
            session.notice = WorkspaceStrings.failure(error)
        }
    }
}

private extension WorkspaceClient.ScheduledTask {
    func summaryLine(_ ui: WorkspaceStrings) -> String {
        guard phase == .live else { return repeats(ui) }
        return [life(ui), when.map { ui("Next run \(ui.due($0))") }].compactMap { $0 }.joined(separator: " · ")
    }

    func lastLine(_ ui: WorkspaceStrings) -> String? {
        guard ran, let last = history.first else { return nil }
        let result = switch outcome { case "failed": ui("Failed"); case "cancelled": ui("Cancelled"); case nil: String?.none; default: ui("Succeeded") }
        return [ui("Last run \(ui.when(Date(timeIntervalSince1970: last.at / 1_000)))"), result, outcome == "failed" ? failure.map { ui.host($0) } : nil].compactMap { $0 }.joined(separator: " · ")
    }
}

extension WorkspaceClient.PageWatch {
    func standing(_ ui: WorkspaceStrings) -> String { enabled ? ui(LocalizedStringResource("watch.on", defaultValue: "Scheduled")) : ui("Paused") }
    func result(_ ui: WorkspaceStrings) -> String {
        if checking { return ui("Checking public page") }
        return switch lastOutcome {
        case .never: ui("No baseline yet")
        case .baseline: ui("Baseline saved; no change notice")
        case .unchanged: ui("Text unchanged on the last valid check")
        case .changed: ui("Text changed; notice recorded")
        case .failed: ui("Last check failed")
        case .interrupted: ui("Check interrupted; no fresh result")
        }
    }
}

/// One public page that is watched: what is compared, when it was read, and what can be done with it.
struct WorkspaceWatchPage: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Question { case enable, delete }
    let id: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    @State private var watch: WorkspaceClient.PageWatch?
    @State private var running = 0
    @State private var problem: String?
    @State private var failure: String?
    @State private var retry = 0
    @State private var editing = false
    @State private var asking: Question?
    @State private var working = false

    var body: some View {
        WorkspaceBarPage(title: ui("Activity")) { EmptyView() } content: {
            if let problem { PanelFailure(text: problem) { retry += 1 } }
            else if let watch {
                PageBack(title: ui("Activity")) { session.navigate("activity") }
                detail(watch)
                PageNote(text: ui("Allow recurring reads of this public page while this Host stays awake. Clients may close. Pausing discards unrecorded results from a read already in flight."))
                    .padding(.horizontal, 4).padding(.top, 12)
                PageNote(text: ui("This watch does not archive page bodies, retain browser cookies or send page text to a model. Existing Inbox history and backups are not erased when a watch is deleted."))
                    .padding(.horizontal, 4).padding(.vertical, 12)
            } else { PanelLoader(size: 24, color: session.palette.fill).padding(.vertical, 64).frame(maxWidth: .infinity) }
        }
        .task(id: "\(session.reload)-\(session.taskRevision)-\(retry)") { await load() }
        .sheet(isPresented: $editing) { if let watch { WorkspaceWatchEditor(watch: watch, client: client, session: session) { retry += 1 } } }
        .alert(asking == .delete ? ui("Delete this page watch?") : ui("Enable scheduled page checks?"), isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { question in
            switch question {
            case .enable: Button(ui("Enable")) { act(.enable(true)) }.accessibilityIdentifier("workspace.watch-enable-confirm")
            case .delete: Button(ui("Delete"), role: .destructive) { act(.delete) }.accessibilityIdentifier("workspace.watch-delete-confirm")
            }
            Button(ui("Cancel"), role: .cancel) {}
        } message: { question in
            Text(question == .enable ? ui("Allow recurring reads of this public page while this Host stays awake. Clients may close. Pausing discards unrecorded results from a read already in flight.")
                 : ui("This stops future checks and discards unrecorded in-flight results. A request already sent cannot be undone. Existing Inbox notices, journals and backups remain."))
        }
    }

    private func detail(_ watch: WorkspaceClient.PageWatch) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            PageTag(text: watch.standing(ui)).padding(.top, 1).padding(.bottom, 6)
            Text(verbatim: watch.name).pageText(22, 30, .semibold).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).accessibilityAddTraits(.isHeader)
            if let url = URL(string: watch.url) {
                Link(destination: url) { Text(verbatim: watch.url).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary).frame(minHeight: 44, alignment: .topLeading).contentShape(Rectangle()) }
                    .padding(.vertical, 12).accessibilityIdentifier("workspace.watch-source")
            }
            PageNote(text: ui("Checks use a fresh anonymous browser session, without sign-in or site JavaScript. They compare readable text, not the meaning or accuracy of an event."))
            let facts = [(ui("Text scope"), watch.selector ?? ui("Page body")), (ui("Interval in minutes"), ui("Every \(watch.intervalMinutes) minutes")),
                         (ui("Last recorded attempt"), moment(watch.lastCheckedAt)), (ui("Last valid observation"), moment(watch.lastSuccessAt)),
                         (ui("Next scheduled check"), moment(watch.nextCheckAt)), (ui("Last recorded text change"), moment(watch.lastChangedAt))]
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 24, alignment: .topLeading), GridItem(.flexible(), alignment: .topLeading)], alignment: .leading, spacing: 20) {
                ForEach(facts, id: \.0) { fact in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: fact.0).pageText(13, 19.5).foregroundStyle(Theme.workspaceSecondary)
                        Text(verbatim: fact.1).pageText(15, 22.5)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
                }
            }
            .padding(.vertical, 24)
            PageNote(text: watch.result(ui)).accessibilityIdentifier("workspace.watch-outcome")
            if let error = watch.lastError { PageNote(text: ui.host(error)).padding(.top, 12) }
            if let characters = watch.characters {
                PageNote(text: ui("Last valid comparison: \(characters) characters. Only a fingerprint and metadata are retained.")).padding(.top, 12)
            }
            if let failure {
                Text(verbatim: failure).pageText(14, 21).foregroundStyle(Theme.problem).fixedSize(horizontal: false, vertical: true).padding(.top, 12).accessibilityIdentifier("workspace.watch-failure")
                Button(ui("Load latest")) { self.failure = nil; retry += 1 }.buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.watch-reload")
            }
            HStack(spacing: 8) {
                Button(ui("Check now")) { act(.check) }.buttonStyle(PageButtonStyle(height: 44, inset: 16)).disabled(watch.checking || running > 0).accessibilityIdentifier("workspace.watch-check")
                Button(ui("Edit")) { editing = true }.buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.watch-edit")
                Button(watch.enabled ? ui("Pause") : ui("Enable")) { if watch.enabled { act(.enable(false)) } else { asking = .enable } }.buttonStyle(PageButtonStyle(height: 44, inset: 16))
                    .accessibilityIdentifier("workspace.watch-toggle")
                Button(ui("Delete")) { asking = .delete }.buttonStyle(PageButtonStyle(kind: .danger, height: 44, inset: 16, back: Theme.problem)).accessibilityIdentifier("workspace.watch-delete")
            }
            .disabled(working).padding(.top, 20)
        }
        .padding(20).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
    }

    private func moment(_ text: String?) -> String {
        guard let text, let date = try? WorkspaceClient.TrackedGoal.date(text) else { return ui("Not recorded") }
        return ui.moment(date.timeIntervalSince1970 * 1_000)
    }

    private func load() async {
        do {
            async let list = client.pageWatches()
            let current = try await client.pageWatch(id), all = try await list
            guard !Task.isCancelled, session.uses(client) else { return }
            watch = current
            running = all.running
            problem = nil
        } catch {
            guard !Task.isCancelled else { return }
            session.accessFailed(error, from: client)
            problem = ui.described(error)
        }
    }

    private func act(_ action: WorkspaceClient.WatchAction) {
        guard let watch, !working, session.uses(client) else { return }
        working = true
        failure = nil
        Task {
            defer { working = false }
            do {
                try await client.change(watch, action)
                session.tasksChanged()
                if case .delete = action { session.navigate("activity") } else { retry += 1 }
            } catch {
                session.accessFailed(error, from: client)
                failure = ui.described(error)
            }
        }
    }
}
