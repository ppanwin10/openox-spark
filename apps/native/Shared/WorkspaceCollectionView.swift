import SwiftUI

struct WorkspaceCollectionView: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Page = WorkspaceClient.Page
    typealias Row = WorkspaceClient.Collection.Row
    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    var identitySheet = false
    var libraryLayout = WorkspaceLibraryView.Layout.compact
    var openActivity: () -> Void = {}
    @State private var records: WorkspaceClient.Collection?
    @State private var selected: Row?
    @State private var query = ""
    @State private var problem: String?
    @State private var loading = false
    @State private var retry = 0
    @State private var creating = false
    @State private var includeHidden = false
    @State private var loadID = 0
    @FocusState private var filtering: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize

    private var stackedSkills: Bool {
        identitySheet && page == .skills && index.polishedIdentity && typeSize.isAccessibilitySize
    }

    private var discovery: Bool {
        AppModel.nativeDiscovery && (page == .feed || page == .ideas) && client.chatScope != nil && client.matchesAccessHost(session.host)
    }

    private var matches: [Row] {
        let rows = records?.rows ?? []
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return needle.isEmpty ? rows : rows.filter { $0.title.localizedCaseInsensitiveContains(needle) || $0.displayBody(ui).localizedCaseInsensitiveContains(needle) }
    }

    var body: some View {
        if page == .computer {
            WorkspaceComputerPage(client: client, session: session, activity: openActivity)
        } else if page == .activity {
            if let id = session.pageItem { WorkspaceWatchPage(id: id, client: client, session: session).id(id) }
            else { WorkspaceActivityPage(client: client, session: session, index: index) }
        } else if page == .todos {
            WorkspaceTodosPage(id: session.pageItem, client: client, session: session, index: index).id(session.pageItem)
        } else if page == .goals, AppModel.nativeGoals, index.richGoals, client.chatScope != nil, client.matchesAccessHost(session.host) {
            WorkspaceGoalsView(client: client, session: session)
        } else if page == session.librarySection {
            WorkspaceLibraryView(page: page, client: client, session: session, layout: libraryLayout)
        } else if page == .connectors {
            WorkspaceConnectorsView(client: client, session: session, index: index)
        } else {
            Group {
                if discovery {
                    ScrollViewReader { reader in
                        updates
                            .onChange(of: session.pageItem, initial: true) { _, id in
                                if let id { reader.scrollTo(id) }
                            }
                            .onChange(of: records?.rows.count) { _, _ in
                                if let id = session.pageItem { reader.scrollTo(id) }
                            }
                    }
                } else { listing }
            }
            .task(id: "\(session.reload)-\(retry)-\(includeHidden)") { await load(nil) }
            .task(id: phase == .active ? records?.generation?.run.id : nil) {
                while phase == .active && records?.generation?.run.active == true && !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    guard let current = records?.generation, current.run.active, session.uses(client), session.shown == page else { return }
                    if loading || session.loading || session.saving || session.sending || session.editingFeed != nil ||
                        session.generationDecision != nil || page == .feed && session.feedAttempt != nil { continue }
                    if page == .feed { await load(nil); continue }
                    do {
                        let latest = try await client.generationStatus(current)
                        if latest.status == current.run.status && latest.awaitingDecision == current.run.awaitingDecision { continue }
                    } catch {
                        if Task.isCancelled { return }
                        if (error as? ComputerAPI.Failure)?.status == 401 { session.accessFailed(error, from: client); return }
                    }
                    guard !Task.isCancelled, session.uses(client), session.shown == page, records?.generation?.run.id == current.run.id else { return }
                    retry += 1
                    return
                }
            }
            .sheet(isPresented: $creating) {
                if page == .skills { WorkspaceSkillEditor(skill: nil, client: client, session: session) { _ in retry += 1 } }
                else { WorkspaceRecordEditor(.goal(nil), client: client, session: session) { retry += 1 } }
            }
            .sheet(item: $selected, content: detail)
        }
    }

    /// Decision 0313: Feed and Ideas, as the page has them.
    private var updates: some View {
        WorkspacePageColumn(title: page.title(ui), edge: page == .feed || session.workbench != nil ? 64 : 24) {
            Menu {
                if records != nil {
                    Button(includeHidden ? ui("Hide dismissed items") : ui("Show dismissed items")) { includeHidden.toggle() }
                        .accessibilityIdentifier("workspace.discovery-hidden")
                }
                if let generation = records?.generation, generation.run.conversationId != nil {
                    Button(ui("Open generation chat")) { Task { await session.updateGeneration(.open, from: generation) } }
                        .accessibilityIdentifier("workspace.discovery-chat")
                }
                Button(ui("Reload")) { retry += 1 }.accessibilityIdentifier("workspace.discovery-reload")
            } label: { PageMenuLabel() }
            .workspaceValueMenu().fixedSize().disabled(loading || session.saving)
            .accessibilityLabel(ui("Page options")).accessibilityIdentifier("workspace.discovery-options")
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if let notice = session.notice {
                    Text(ui(notice)).pageText(14, 22).padding(.top, 16).accessibilityIdentifier("workspace.discovery-notice")
                }
                if let problem {
                    Text(verbatim: problem).pageText(14, 22).padding(.top, 16)
                    Button(ui("Try Again")) { retry += 1 }.buttonStyle(PageButtonStyle()).padding(.top, 12).accessibilityIdentifier("workspace.retry-page")
                }
                if let records {
                    if let id = session.pageItem, !records.rows.contains(where: { $0.id == id }), problem == nil && !loading {
                        Text(verbatim: ui[records.cursor == nil ? "discoverySourceUnavailable" : "discoverySourceNotLoaded"])
                            .pageText(14, 22).foregroundStyle(Theme.workspaceSecondary).padding(.top, 16)
                            .accessibilityIdentifier("workspace.discovery-source-unavailable")
                        Button { session.navigate(page.path) } label: {
                            Label(page.title(ui), systemImage: "chevron.left").frame(minHeight: 44)
                        }
                        .buttonStyle(WorkspacePress()).foregroundStyle(Theme.link).accessibilityIdentifier("workspace.discovery-source-back")
                    }
                    WorkspaceDiscoveryRows(page: page, prompt: records.feedPrompt, generation: records.generation, entries: records.rows.compactMap(\.discovery),
                                           session: session) { session.editingFeed = $0 }
                        .disabled(loading || session.saving || session.loading || problem != nil)
                    if let cursor = records.cursor, !loading && problem == nil {
                        Button(ui("Load more")) { Task { await load(cursor) } }.buttonStyle(PageButtonStyle()).padding(.top, 24)
                            .accessibilityIdentifier("workspace.more-results")
                    }
                }
                if loading && (records == nil || records?.cursor != nil) { ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(24) }
            }
        }
    }

    private var listing: some View {
        VStack(spacing: 12) {
            HStack(spacing: 12) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(Theme.secondaryText)
                    TextField(ui("Search this list"), text: $query)
                        .focused($filtering).textFieldStyle(.plain).accessibilityIdentifier("workspace.filter")
                }
                .padding(.horizontal, 14)
                .frame(minHeight: Theme.buttonHeight)
                .background(Theme.surface, in: Capsule())
                .contentShape(Capsule())
                .onTapGesture { filtering = true }
                if page == .skills || page == .goals {
                    WorkspaceAction(title: page == .skills ? ui("New skill") : ui("New goal"),
                                    icon: "plus", id: "create.\(page.id)", size: 44) { creating = true }
                }
                if Page.libraryPages.contains(page) {
                    Menu {
                        ForEach(Page.libraryPages) { category in
                            Button(category.title(ui)) { session.navigate(category.path) }
                                .accessibilityIdentifier("workspace.library.\(category.id)")
                        }
                    } label: {
                        Label(page.title(ui), systemImage: "square.grid.2x2")
                            .frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
                    }
                    .fixedSize().accessibilityIdentifier("workspace.library")
                }
            }
            if records?.incomplete == true { Text(ui("Some sources couldn’t be loaded.")).font(.callout) }
            if let problem {
                Text(verbatim: problem).font(.callout)
                Button(ui("Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.retry-page")
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if let records {
                        let items = matches
                        if items.isEmpty {
                            Text(query.isEmpty ? ui("Nothing here yet") : ui("No matches"))
                                .foregroundStyle(Theme.secondaryText).padding(.vertical, 28)
                        }
                        ForEach(items) { row in
                            Button { selected = row } label: {
                                HStack(spacing: 12) {
                                    if page == .library {
                                        if let icon = row.spaceIcon {
                                            WorkspaceSpaceMark(client: client, artwork: icon, size: 36)
                                        } else {
                                            Image(systemName: row.missing ? "exclamationmark.triangle" : "globe")
                                                .font(.system(size: 24)).frame(width: 36, height: 36)
                                                .accessibilityHidden(true)
                                        }
                                    }
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(verbatim: row.title).font(.headline).lineLimit(stackedSkills ? nil : 2)
                                        if stackedSkills {
                                            HStack {
                                                rowStatus(row)
                                            }
                                        }
                                        let detail = row.displayBody(ui)
                                        if !detail.isEmpty {
                                            Text(verbatim: detail).font(.body)
                                                .foregroundStyle(stackedSkills ? Theme.workspaceSecondary : Theme.secondaryText)
                                                .lineLimit(stackedSkills ? nil : 3)
                                        }
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                    if !stackedSkills { rowStatus(row) }
                                }
                                .padding(.vertical, 16).frame(minHeight: 52).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress())
                            .accessibilityIdentifier("workspace.item.\(row.id)")
                            Divider()
                        }
                        if let cursor = records.cursor, !loading && problem == nil {
                            Button(ui("Load more")) { Task { await load(cursor) } }
                                .buttonStyle(PillButtonStyle(kind: .secondary))
                                .accessibilityIdentifier("workspace.more-results").padding(.vertical, 16)
                        }
                    }
                    if loading && (records == nil || records?.cursor != nil) {
                        ProgressView().frame(maxWidth: .infinity).padding(24)
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .frame(maxWidth: 768).padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func rowStatus(_ row: Row) -> some View {
        if let enabled = row.enabled {
            Text(enabled ? ui("On") : ui("Off")).font(.callout)
        }
        Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(Theme.secondaryText)
            .accessibilityHidden(true)
    }

    @ViewBuilder private func detail(_ row: Row) -> some View {
        if let path = row.document, let original = row.libraryFile, !row.missing, WorkspaceFile.supports(path) {
            WorkspaceDocumentView(file: WorkspaceFile(path: path, source: .library(page, original)), session: session)
        } else if let goal = row.goal {
            WorkspaceRecordEditor(.goal(goal), client: client, session: session) { retry += 1 }
        } else {
            WorkspaceItemView(item: row, client: client, session: session, spaceDetails: page == .library && session.librarySection == page) { retry += 1 }
        }
    }

    private func load(_ cursor: String?) async {
        loadID += 1
        let request = loadID
        loading = true
        problem = nil
        if cursor == nil {
            let first = records?.rows.first?.discovery
            if page != .feed || !discovery || records?.feedPrompt?.scope != client.chatScope ||
                first.map({ $0.includeHidden != includeHidden }) == true || !session.uses(client) {
                records = nil
            }
        }
        defer { if request == loadID { loading = false } }
        do {
            let next = if discovery {
                try await client.discovery(page, cursor: cursor, includeHidden: includeHidden)
            } else {
                try await client.collection(page, cursor: cursor)
            }
            guard request == loadID, !Task.isCancelled, session.shown == page || identitySheet && page == .skills,
                  !(discovery || identitySheet) || session.uses(client) else { return }
            let rows = cursor == nil ? next.rows : (records?.rows ?? []) + next.rows
            guard Set(rows.map(\.id)).count == rows.count else { throw WorkspaceClient.Issue.replaced }
            records = .init(rows: rows, cursor: next.cursor, incomplete: next.incomplete, feedPrompt: next.feedPrompt, generation: next.generation)
        } catch {
            if request == loadID, !Task.isCancelled {
                if cursor == nil { records = nil }
                problem = discovery ? ui("Couldn’t load this list.") : ui.error(error)
            }
        }
    }
}

struct WorkspaceItemView: View {
    @Environment(\.workspaceStrings) private var ui
    let item: WorkspaceClient.Collection.Row
    let client: WorkspaceClient
    let session: WorkspaceSession
    let spaceDetails: Bool
    let changed: () -> Void
    @State private var saving = false
    @State private var problem: String?
    @State private var skill: WorkspaceClient.Skill?
    @State private var editing: WorkspaceClient.Skill?
    @State private var removing = false
    @State private var retry = 0
    @Environment(\.dismiss) private var dismiss

    private var needsSkill: Bool { item.enabled != nil }

    private var details: some View {
        VStack(alignment: .leading, spacing: 14) {
            if spaceDetails {
                Text(verbatim: item.title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: skill?.description ?? item.displayBody(ui))
            if let skill {
                Divider()
                WorkspaceText(text: skill.instructions, markdown: true, style: .document)
                    .accessibilityIdentifier("workspace.skill-instructions")
            } else if needsSkill && problem == nil { ProgressView() }
        }
        .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(verbatim: spaceDetails ? ui("Space") : item.title).font(.title2.weight(.semibold)).lineLimit(2)
                    .accessibilityIdentifier("workspace.item-title")
                Spacer()
                if let skill, skill.personal && skill.removalRevision != nil {
                    WorkspaceAction(title: ui("Delete skill"), icon: "trash", id: "delete-skill", size: 44) { removing = true }
                        .disabled(saving)
                }
                WorkspaceAction(title: ui("Done"), icon: "xmark", id: "close-item") { dismiss() }
                    .disabled(saving)
            }
            ScrollView { details }
            if let problem { Text(verbatim: problem).font(.callout) }
            if let skill {
                if skill.personal {
                    Button(ui("Edit skill")) { editing = skill }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .disabled(saving)
                        .accessibilityIdentifier("workspace.edit-skill")
                }
                let enabled = skill.enabled
                Button(enabled ? ui("Turn off") : ui("Turn on")) {
                    guard session.uses(client) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
                    saving = true
                    Task {
                        defer { saving = false }
                        do {
                            try await client.setSkill(item.id, enabled: !enabled)
                            changed()
                            dismiss()
                        } catch { problem = ui.error(error) }
                    }
                }.buttonStyle(PillButtonStyle(kind: .secondary)).disabled(saving).accessibilityIdentifier("workspace.toggle-skill")
            } else if needsSkill {
                if problem != nil {
                    Button { retry += 1 } label: {
                        Text(ui("Try Again")).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("workspace.retry-skill")
                }
            } else if let path = item.path, !item.missing {
                Button(ui("Open")) {
                    dismiss()
                    session.openFull(path)
                }
                .buttonStyle(PillButtonStyle(kind: .secondary))
                .accessibilityIdentifier("workspace.open-item")
            } else {
                Text(ui("This item is unavailable.")).font(.callout)
            }
        }
        .padding(20).interactiveDismissDisabled(saving)
        .task(id: "\(item.id):\(retry)") { await loadSkill() }
        .alert(ui("Delete \(item.title)?"), isPresented: $removing, presenting: skill) { original in
            Button(ui("Delete skill"), role: .destructive) {
                guard session.uses(client), !saving else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        try await client.deleteSkill(original)
                        changed()
                        dismiss()
                    } catch { problem = ui.error(error) }
                }
            }.accessibilityIdentifier("workspace.confirm-delete-skill")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { _ in Text(ui("This removes the personal skill and its files from this workspace.")) }
        .sheet(item: $editing) { original in
            WorkspaceSkillEditor(skill: original, client: client, session: session) { _ in
                changed()
                retry += 1
            }
        }
        #if os(macOS)
        .frame(width: 480, height: 396)
        #else
        .presentationDetents([.medium, .large])
        #endif
    }

    private func loadSkill() async {
        guard needsSkill else { return }
        problem = nil
        do {
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            let detail = try await client.skill(item.id)
            try Task.checkCancellation()
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            skill = detail
        } catch {
            if !Task.isCancelled {
                problem = (error as? ComputerAPI.Failure)?.status == 404 ? ui("Skill unavailable") : ui.error(error)
            }
        }
    }
}
