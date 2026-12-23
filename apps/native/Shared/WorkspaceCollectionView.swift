import SwiftUI

struct WorkspaceCollectionView: View {
    typealias Page = WorkspaceClient.Page
    typealias Row = WorkspaceClient.Collection.Row
    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    var identitySheet = false
    var libraryLayout = WorkspaceLibraryView.Layout.compact
    @State private var records: WorkspaceClient.Collection?
    @State private var selected: Row?
    @State private var query = ""
    @State private var problem: String?
    @State private var loading = false
    @State private var retry = 0
    @State private var readingSettings = false
    @State private var savingTasks = false
    @State private var connectorCategory: WorkspaceClient.Connector.Category?
    @State private var connectorPage: (row: Row, setup: Bool)?
    @State private var connectedOnly = false
    @State private var choosingModel = false
    @State private var choosingVoice = false
    @State private var access: WorkspaceAccessView.Page?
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

    private var connectorReview: Bool {
        index.nativeConnectorReview && client.matchesAccessHost(session.host)
    }

    private var matches: [Row] {
        let rows = records?.rows ?? []
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return needle.isEmpty ? rows : rows.filter { $0.title.localizedCaseInsensitiveContains(needle) || $0.body.localizedCaseInsensitiveContains(needle) }
    }

    var body: some View {
        if page == .computer {
            WorkspaceComputerView(client: client, session: session)
        } else if page == .goals, AppModel.nativeGoals, index.richGoals, client.chatScope != nil, client.matchesAccessHost(session.host) {
            WorkspaceGoalsView(client: client, session: session)
        } else if page == session.librarySection {
            WorkspaceLibraryView(page: page, client: client, session: session, layout: libraryLayout, selected: $selected)
                .sheet(item: $selected, content: detail)
        } else if page == .connectors, connectorReview, let target = connectorPage, let listing = target.row.connector {
            WorkspaceConnectorView(item: target.row, domain: listing.domain, client: client, session: session,
                                   changed: { retry += 1 }, back: { connectorPage = nil }, reviewing: target.setup)
        } else if page == .settings {
            settings
                .sheet(isPresented: $choosingModel) { WorkspaceModelPicker(session: session, forNewChats: true) }
                .sheet(isPresented: $choosingVoice) { WorkspaceVoiceSettings(client: client, session: session) }
                .sheet(item: $access) { WorkspaceAccessView(page: $0, client: client, session: session) }
                .task {
                    readingSettings = true
                    await session.refreshAutomaticHelp()
                    readingSettings = false
                }
        } else {
            VStack(spacing: 12) {
                HStack(spacing: 12) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").foregroundStyle(Theme.secondaryText)
                        TextField(page == .connectors ? String(localized: "Search") : String(localized: "Search this list"), text: $query)
                            .autocorrectionDisabled(page == .connectors)
                            #if os(iOS)
                            .textInputAutocapitalization(page == .connectors ? .never : .sentences)
                            #endif
                            .focused($filtering).textFieldStyle(.plain).accessibilityIdentifier("workspace.filter")
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: Theme.buttonHeight)
                    .background(Theme.surface, in: Capsule())
                    .contentShape(Capsule())
                    .onTapGesture { filtering = true }
                    if discovery {
                        WorkspaceAction(title: includeHidden ? String(localized: "Hide dismissed items") : String(localized: "Show dismissed items"),
                                        icon: includeHidden ? "eye" : "eye.slash", id: "discovery-hidden", selected: includeHidden, size: 44) {
                            includeHidden.toggle()
                        }.disabled(loading || session.saving)
                    }
                    if page == .skills || page == .goals {
                        WorkspaceAction(title: page == .skills ? String(localized: "New skill") : String(localized: "New goal"),
                                        icon: "plus", id: "create.\(page.id)", size: 44) { creating = true }
                    }
                    if Page.libraryPages.contains(page) {
                        Menu {
                            ForEach(Page.libraryPages) { category in
                                Button(category.title) { session.navigate(category.path) }
                                    .accessibilityIdentifier("workspace.library.\(category.id)")
                            }
                        } label: {
                            Label(page.title, systemImage: "square.grid.2x2")
                                .frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
                        }
                        .fixedSize().accessibilityIdentifier("workspace.library")
                    }
                }
                if records?.incomplete == true { Text(String(localized: "Some sources couldn’t be loaded.")).font(.callout) }
                if discovery, let notice = session.notice {
                    Text(verbatim: notice).font(.callout).accessibilityIdentifier("workspace.discovery-notice")
                }
                if let problem {
                    Text(verbatim: problem).font(.callout)
                    if discovery {
                        Button { retry += 1 } label: {
                            Text(String(localized: "Try Again")).fontWeight(.medium)
                                .padding(.horizontal, 20).frame(minHeight: 44)
                                .background(Theme.surface, in: Capsule()).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.retry-page")
                    } else {
                        Button(String(localized: "Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.retry-page")
                    }
                }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if let records, page == .connectors {
                            WorkspaceConnectorDirectory(rows: records.rows, query: query, session: session,
                                                        connected: $connectedOnly, category: $connectorCategory, review: connectorReview) { row, setup in
                                if connectorReview {
                                    filtering = false
                                    connectorPage = (row, setup)
                                } else { selected = row }
                            }
                        } else if let records {
                            let items = matches
                            if discovery {
                                WorkspaceDiscoveryRows(page: page, prompt: records.feedPrompt, generation: records.generation, entries: items.compactMap(\.discovery),
                                                       session: session) { session.editingFeed = $0 }
                                    .disabled(loading || session.saving || session.loading || problem != nil)
                            }
                            if items.isEmpty {
                                Text(query.isEmpty ? String(localized: "Nothing here yet") : String(localized: "No matches"))
                                    .foregroundStyle(Theme.secondaryText).padding(.vertical, 28)
                            }
                            ForEach(discovery ? [] : items) { row in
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
                                            if !row.body.isEmpty {
                                                Text(verbatim: row.body).font(.body)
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
                                Button(String(localized: "Load more")) { Task { await load(cursor) } }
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
                .id(connectorCategory)
            }
            .frame(maxWidth: page == .connectors ? 860 : 768).padding(.horizontal, 16)
            .frame(maxWidth: .infinity)
            .task(id: "\(session.reload)-\(retry)-\(includeHidden)") { await load(nil) }
            .task(id: phase == .active ? records?.generation?.run.id : nil) {
                while phase == .active && records?.generation?.run.active == true && !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    guard let current = records?.generation, current.run.active, session.uses(client), session.page == page else { return }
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
                    guard !Task.isCancelled, session.uses(client), session.page == page, records?.generation?.run.id == current.run.id else { return }
                    retry += 1
                    return
                }
            }
            .sheet(isPresented: $creating) {
                WorkspaceRecordEditor(page == .skills ? .skill(nil) : .goal(nil), client: client, session: session) { retry += 1 }
            }
            .sheet(item: $selected, content: detail)
        }
    }

    @ViewBuilder private func rowStatus(_ row: Row) -> some View {
        if let enabled = row.enabled {
            Text(enabled ? String(localized: "On") : String(localized: "Off")).font(.callout)
        }
        Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(Theme.secondaryText)
            .accessibilityHidden(true)
    }

    @ViewBuilder private func detail(_ row: Row) -> some View {
        if let path = row.document, let original = row.libraryFile, !row.missing, WorkspaceFile.supports(path) {
            WorkspaceDocumentView(file: WorkspaceFile(path: path, source: .library(page, original)), session: session)
        } else if let goal = row.goal {
            WorkspaceRecordEditor(.goal(goal), client: client, session: session) { retry += 1 }
        } else if let connector = row.connector, !row.missing {
            WorkspaceConnectorView(item: row, domain: connector.domain, client: client, session: session, changed: { retry += 1 })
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
            guard request == loadID, !Task.isCancelled, session.page == page || identitySheet && page == .skills,
                  !(discovery || identitySheet) || session.uses(client) else { return }
            let rows = cursor == nil ? next.rows : (records?.rows ?? []) + next.rows
            guard Set(rows.map(\.id)).count == rows.count else { throw WorkspaceClient.Issue.replaced }
            records = .init(rows: rows, cursor: next.cursor, incomplete: next.incomplete, feedPrompt: next.feedPrompt, generation: next.generation)
        } catch {
            if request == loadID, !Task.isCancelled {
                if cursor == nil { records = nil }
                problem = discovery ? String(localized: "Couldn’t load this list.") : error.localizedDescription
            }
        }
    }

    private var settings: some View {
        Form {
            if let notice = session.notice { Text(verbatim: notice) }
            Section(String(localized: "General")) {
                if let enabled = session.index?.automaticHelp {
                    Toggle(isOn: Binding(get: { session.index?.automaticHelp ?? enabled }, set: session.changeAutomaticHelp)) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(String(localized: "Automatic help"))
                            Text(String(localized: "Get relevant updates when something changes. Your reminders and schedules are separate."))
                                .font(.callout).foregroundStyle(Theme.secondaryText)
                        }
                    }.toggleStyle(.switch)
                        .disabled(readingSettings || session.saving || session.loading)
                        .accessibilityIdentifier("workspace.automatic-help")
                }
                destination(String(localized: "Appearance and language"), "paintbrush", "settings/general")
                if index.modelChoice {
                    Button { choosingModel = true } label: {
                        HStack(spacing: 12) {
                            Label(String(localized: "Models"), systemImage: "cpu")
                            Spacer()
                            if let model = index.defaultModel { Text(verbatim: model.modelId).lineLimit(1).foregroundStyle(Theme.secondaryText) }
                            Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(Theme.secondaryText)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.destination.settings/models")
                } else { destination(String(localized: "Models"), "cpu", "settings/models", index.defaultModel?.modelId) }
                if index.voiceInput {
                    Button { choosingVoice = true } label: {
                        HStack {
                            Label(String(localized: "Voice settings"), systemImage: "mic")
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(Theme.secondaryText)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.destination.settings/voiceinput")
                }
                destination(String(localized: "Host"), "desktopcomputer", "settings/connections", session.host.name)
            }
            if index.finishedLine || index.runLimits {
                WorkspaceTaskPreferences(client: client, session: session, index: index, saving: $savingTasks)
            }
            Section(String(localized: "Workspace")) {
                if index.order.all.contains("connectors") { destination(String(localized: "Connectors"), "square.grid.2x2", "connectors") }
                if !index.nativeSkillSheet { destination(String(localized: "Skills"), "wrench.and.screwdriver", "settings/skills") }
                destination(String(localized: "Browser"), "globe", "settings/browser")
                destination(String(localized: "Secure store"), "lock", "settings/secrets")
                destination(String(localized: "Permissions"), "hand.raised", "settings/permissions")
                destination(String(localized: "Devices"), "iphone", "settings/security")
                destination(String(localized: "Data controls"), "externaldrive", "settings/data")
                destination(String(localized: "Voice and avatar"), "waveform", "settings/voice")
                destination(String(localized: "Help & support"), "questionmark.circle", "settings/help")
                destination(String(localized: "Legal info"), "info.circle", "settings/legal")
            }
        }
        .formStyle(.grouped)
    }

    private func destination(_ name: String, _ symbol: String, _ path: String, _ value: String? = nil) -> some View {
        let review = AppModel.nativeAccessSettings && client.device != nil && (path != "settings/permissions" || index.permissions)
            ? WorkspaceAccessView.Page(rawValue: path) : nil
        let native = review != nil || Page.allCases.contains { $0.path == path }
        return Button {
            if let review { access = review } else { session.navigate(path) }
        } label: {
            HStack(spacing: 12) {
                Label(name, systemImage: symbol)
                Spacer()
                if let value { Text(verbatim: value).lineLimit(1).foregroundStyle(Theme.secondaryText) }
                Image(systemName: native ? "chevron.right" : "arrow.up.forward").foregroundStyle(Theme.secondaryText)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
        .accessibilityHint(native ? "" : String(localized: "Open full workspace"))
        .accessibilityIdentifier("workspace.destination.\(path)")
    }
}

struct WorkspaceItemView: View {
    let item: WorkspaceClient.Collection.Row
    let client: WorkspaceClient
    let session: WorkspaceSession
    let spaceDetails: Bool
    var fromChat = false
    var listing: WorkspaceClient.SkillListing?
    let changed: () -> Void
    @State private var saving = false
    @State private var problem: String?
    @State private var skill: WorkspaceClient.Skill?
    @State private var editing: WorkspaceClient.Skill?
    @State private var removing = false
    @State private var retry = 0
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    private var needsSkill: Bool { fromChat || item.enabled != nil }

    private var details: some View {
        VStack(alignment: .leading, spacing: 14) {
            if spaceDetails {
                Text(verbatim: item.title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            }
            if fromChat || listing != nil {
                if let skill {
                    Text(verbatim: skill.description).foregroundStyle(Theme.workspaceSecondary)
                        .accessibilityIdentifier("workspace.skill-description")
                    if let listing, listing.learned != nil { Text(listing.usage).font(.footnote).foregroundStyle(Theme.workspaceSecondary) }
                }
            } else { Text(verbatim: skill?.description ?? item.body) }
            if let skill {
                if !fromChat { Divider() }
                WorkspaceText(text: skill.instructions, markdown: true)
                    .accessibilityIdentifier("workspace.skill-instructions")
            } else if needsSkill && problem == nil { ProgressView() }
        }
        .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: fromChat ? 12 : 16) {
            HStack {
                Text(verbatim: spaceDetails ? String(localized: "Space") : item.title).font(.title2.weight(.semibold)).lineLimit(2)
                    .accessibilityIdentifier("workspace.item-title")
                Spacer()
                if fromChat || listing != nil, let skill, skill.personal {
                    WorkspaceAction(title: String(localized: "Edit skill"), icon: "pencil", id: "edit-skill", size: 44) { editing = skill }
                } else if !fromChat, listing == nil, let skill, skill.personal && skill.removalRevision != nil {
                    WorkspaceAction(title: String(localized: "Delete skill"), icon: "trash", id: "delete-skill", size: 44) { removing = true }
                        .disabled(saving)
                }
                WorkspaceAction(title: fromChat || listing != nil ? String(localized: "Close") : String(localized: "Done"), icon: "xmark", id: "close-item", size: fromChat || listing != nil ? 44 : 36) { dismiss() }
                    .disabled(saving)
            }
            if fromChat {
                ViewThatFits(in: .vertical) {
                    details.fixedSize(horizontal: false, vertical: true)
                    ScrollView { details }
                }
            } else { ScrollView { details } }
            if let problem { Text(verbatim: problem).font(.callout) }
            if !fromChat, listing == nil, let skill {
                if skill.personal {
                    Button(String(localized: "Edit skill")) { editing = skill }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .disabled(saving)
                        .accessibilityIdentifier("workspace.edit-skill")
                }
                let enabled = skill.enabled
                Button(enabled ? String(localized: "Turn off") : String(localized: "Turn on")) {
                    guard session.uses(client) else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
                    saving = true
                    Task {
                        defer { saving = false }
                        do {
                            try await client.setSkill(item.id, enabled: !enabled)
                            changed()
                            dismiss()
                        } catch { problem = error.localizedDescription }
                    }
                }.buttonStyle(PillButtonStyle(kind: .secondary)).disabled(saving).accessibilityIdentifier("workspace.toggle-skill")
            } else if needsSkill {
                if problem != nil {
                    Button { retry += 1 } label: {
                        Text(String(localized: "Try Again")).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("workspace.retry-skill")
                }
            } else if let path = item.path, !item.missing {
                Button(String(localized: "Open full workspace")) {
                    dismiss()
                    session.openFull(path)
                }
                .buttonStyle(PillButtonStyle(kind: .secondary))
                .accessibilityIdentifier("workspace.open-item")
            } else {
                Text(String(localized: "This item is unavailable.")).font(.callout)
            }
        }
        .padding(20).interactiveDismissDisabled(saving)
        .task(id: "\(item.id):\(retry):\(fromChat ? session.reload : 0)") { await loadSkill() }
        .alert(String(localized: "Delete \(item.title)?"), isPresented: $removing, presenting: skill) { original in
            Button(String(localized: "Delete skill"), role: .destructive) {
                guard session.uses(client), !saving else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        try await client.deleteSkill(original)
                        changed()
                        dismiss()
                    } catch { problem = error.localizedDescription }
                }
            }.accessibilityIdentifier("workspace.confirm-delete-skill")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in Text(String(localized: "This removes the personal skill and its files from this workspace.")) }
        .sheet(item: $editing) { original in
            WorkspaceRecordEditor(.skill(original), client: client, session: session) {
                changed()
                if listing != nil { dismiss() }
                else if !fromChat { retry += 1 }
            }
        }
        #if os(macOS)
        .frame(width: fromChat ? 520 : 480, height: fromChat ? nil : 396)
        .frame(maxHeight: fromChat ? 480 : nil, alignment: .top)
        #else
        .frame(maxHeight: fromChat ? .infinity : nil, alignment: .top)
        .presentationDetents(fromChat ? (typeSize >= .xxLarge ? [.large] : [.height(220), .large]) : [.medium, .large])
        #endif
    }

    private func loadSkill() async {
        guard needsSkill else { return }
        if fromChat || listing != nil { skill = nil }
        problem = nil
        do {
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            let detail = try await client.skill(item.id)
            try Task.checkCancellation()
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            if let listing, detail.source != listing.source || detail.useRevision != listing.useRevision { throw WorkspaceClient.Issue.skillChanged }
            skill = detail
        } catch {
            if !Task.isCancelled {
                problem = (error as? ComputerAPI.Failure)?.status == 404 ? String(localized: "Skill unavailable") : error.localizedDescription
            }
        }
    }
}
