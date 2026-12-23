import SwiftUI

private extension WorkspaceClient.Tab {
    func title(in index: WorkspaceClient.Index) -> String {
        switch self {
        case .activity: String(localized: "Activity")
        case .approvals: String(localized: "Approvals")
        case .browsers:
            if !index.browserDesktop { String(localized: "Browsers") }
            else if index.computerPath == "computer" { String(localized: "Computer and browsers") }
            else { String(localized: "Desktop and browsers") }
        case .identity: String(localized: "Identity")
        }
    }
    var symbol: String {
        switch self {
        case .activity: "list.bullet"
        case .approvals: "checkmark.shield"
        case .browsers: "display"
        case .identity: "touchid"
        }
    }
}

struct WorkspaceAgentPanel: View {
    let client: WorkspaceClient
    let index: WorkspaceClient.Index
    let session: WorkspaceSession
    var docked = false
    let close: () -> Void
    @Namespace private var selector
    @State private var selected = WorkspaceClient.Tab.activity
    @State private var hovered: WorkspaceClient.Tab?
    @FocusState private var focus: WorkspaceClient.Tab?
    @State private var page: Page = .loading
    @State private var retry = 0
    @State private var editing: WorkspaceClient.PanelItem?
    @State private var editingAgent: WorkspaceClient.AgentProfile?
    @State private var showingSkills = false
    @State private var skills: [WorkspaceClient.Collection.Row]?
    @State private var skillsFailed = false
    @State private var approval: WorkspaceClient.ApprovalRecord?
    @State private var update: WorkspaceClient.AgentUpdate?
    @State private var openingChat: WorkspaceClient.AgentUpdate?
    @State private var unavailableChat: String?
    @State private var source: WorkspaceClient.UpdateSource?
    @State private var visibleUpdates = 30
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var sectionSize: CGFloat = 14
    @ScaledMetric(relativeTo: .footnote) private var noteSize: CGFloat = 13

    private enum Page {
        case loading
        case activity(WorkspaceClient.ActivityInbox)
        case identity([WorkspaceClient.PanelItem])
        case error(String)
    }

    var body: some View {
        VStack(spacing: 0) {
            #if os(macOS)
            ZStack(alignment: .topTrailing) {
                hero.padding(.horizontal, 16).padding(.top, 70)
                    .frame(maxWidth: .infinity, minHeight: 302, alignment: .top)
                closeButton.padding(12)
            }
            .background { WorkspaceWindowHandle() }
            #else
            HStack {
                if let agent = session.index?.agentProfile { editPortrait(agent) }
                Spacer()
                closeButton
            }
            .padding(.horizontal, 12)
            #endif
            tabs.padding(.horizontal, 16)
                .animation(reduced ? nil : .smooth(duration: 0.27), value: selected)
            ScrollView {
                VStack(spacing: 12) {
                    if session.index?.portraitMissing == true {
                        Text(String(localized: "The original portrait is missing.")).font(.callout)
                    } else if let problem = session.portraitProblem {
                        Text(verbatim: problem).font(.callout)
                        Button(String(localized: "Try Again")) { Task { await session.loadPortrait(using: client) } }
                            .accessibilityIdentifier("workspace.retry-portrait")
                    }
                    if selected == .activity {
                        WorkspaceAgentWork(client: client, session: session, index: index) { path in
                            open(.full(path))
                        }
                        .disabled(openingChat != nil)
                    }
                    if selected == .approvals {
                        WorkspaceApprovalHistory(client: client, session: session, index: index) { approval = $0 }
                            .id("\(session.reload)-\(session.approvalRevision)")
                    } else if selected == .browsers {
                        if availableTabs.contains(.browsers) {
                            WorkspaceBrowserTasks(client: client, session: session, index: index, docked: docked, close: close)
                        }
                    } else {
                        content
                    }
                }
                .padding(16)
            }
            .id(selected)
        }
        .background(Color.workspaceBackground)
        #if os(iOS)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.fraction(0.85), .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(24)
        #endif
        .sheet(item: $editing) { entry in
            WorkspaceRecordEditor(.identity(entry), client: client, session: session) { retry += 1 }
        }
        .sheet(item: $editingAgent) { agent in
            WorkspaceAgentEditor(agent: agent, client: client, session: session)
        }
        .sheet(isPresented: $showingSkills, onDismiss: { retry += 1 }) {
            Group {
                if index.nativeSkillSheet && client.matchesAccessHost(session.host) {
                    WorkspaceSkillsView(client: client, session: session) { showingSkills = false }
                        #if os(macOS)
                        .frame(minWidth: 420, idealWidth: 520, maxWidth: 520, minHeight: 380, idealHeight: 720, maxHeight: 720)
                        #endif
                } else {
                    VStack(spacing: 12) {
                        HStack {
                            Text(String(localized: "Skills")).font(.headline)
                            Spacer()
                            WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-skills", size: 44) { showingSkills = false }
                        }.padding(.horizontal, 16).padding(.top, 8)
                        WorkspaceCollectionView(page: .skills, client: client, session: session, index: index, identitySheet: true)
                    }
                    #if os(macOS)
                    .frame(width: 500, height: 540)
                    #endif
                }
            }
        }
        .sheet(item: $approval, onDismiss: finishUpdate) { record in
            WorkspaceApprovalDetail(record: record, client: client, session: session) { source = .chat($0) }
        }
        .sheet(item: $update, onDismiss: finishUpdate) { item in
            WorkspaceUpdateView(original: item, client: client, session: session, latest: {
                guard case .activity(let inbox) = page else { return nil }
                return inbox.entries.first { $0.id == item.id }?.update
            }) { source = $0 }
        }
        .task(id: openingChat) {
            if let openingChat { await follow(openingChat) }
        }
        .onChange(of: phase) { _, next in if next != .active { openingChat = nil } }
        .onChange(of: session.selection) { _, _ in openingChat = nil }
        .onChange(of: session.page) { _, _ in openingChat = nil }
        .onChange(of: availableTabs) { _, next in
            if !next.contains(selected) { selected = .activity; page = .loading }
        }
        .task(id: "\(selected.rawValue)-\(retry)-\(session.reload)-\(session.panelRevision)") {
            let current = selected
            if current != .activity { page = .loading }
            do {
                let result: Page
                switch current {
                case .activity: result = .activity(try await client.inboxEntries(includingCount: index.polishedIdentity))
                case .identity: result = .identity(try await client.identityEntries())
                case .approvals, .browsers: return
                }
                guard !Task.isCancelled, selected == current, session.uses(client) else { return }
                page = result
            } catch {
                guard !Task.isCancelled, selected == current, session.uses(client) else { return }
                if current == .activity, index.polishedIdentity,
                   error as? WorkspaceClient.Issue == .incompatible || error is DecodingError {
                    page = .error(String(localized: "Couldn’t load activity updates."))
                } else {
                    page = .error(error.localizedDescription)
                }
                session.accessFailed(error, from: client)
            }
        }
    }

    private var closeButton: some View {
        WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-agent", glyph: 14, action: close)
    }

    private func editPortrait(_ agent: WorkspaceClient.AgentProfile) -> some View {
        WorkspaceAction(title: String(localized: "Edit portrait"), icon: "pencil", id: "edit-portrait",
                        selected: !index.polishedIdentity, glyph: 16) { editingAgent = agent }
            .background {
                if index.polishedIdentity { Circle().fill(Theme.surface).frame(width: 36, height: 36) }
            }
    }

    #if os(macOS)
    private var hero: some View {
        let polished = index.desktopShell && index.polishedIdentity
        return VStack(spacing: 0) {
            AgentPortrait(image: session.portrait, size: 128)
                .overlay(alignment: .bottomTrailing) {
                    if let agent = session.index?.agentProfile {
                        editPortrait(agent).background(Color.workspaceBackground, in: Circle())
                    }
                }
            Text(verbatim: session.index?.agentName ?? index.agentName)
                .font(.system(size: polished ? 21 : 18, weight: .medium)).multilineTextAlignment(.center)
                .frame(minHeight: polished ? 26 : nil)
                .padding(.top, polished ? 10 : 12).accessibilityIdentifier("workspace.agent-name")
            HStack(spacing: 5) {
                Image(systemName: "bolt.circle.fill").font(.system(size: 14))
                    .foregroundStyle(.green).accessibilityHidden(true)
                Text(session.chat?.busy == true ? String(localized: "Working…") : String(localized: "Connected"))
                    .font(.system(size: 16)).foregroundStyle(Theme.secondaryText)
            }
            .frame(minHeight: polished ? 22 : nil)
            .padding(.top, polished ? 0 : 2)
        }
    }
    #endif

    private func finishUpdate() {
        retry += 1
        defer { source = nil }
        if let source { open(source) }
    }

    private func open(_ source: WorkspaceClient.UpdateSource) {
        guard phase == .active, session.uses(client), !session.sending else { return }
        close()
        switch source {
        case .chat(let id): session.select(id == session.index?.main ? .main : .side(id))
        case .full(let path): session.openFull(path)
        }
    }

    private func follow(_ item: WorkspaceClient.AgentUpdate) async {
        defer { if !Task.isCancelled, openingChat == item { openingChat = nil } }
        guard phase == .active, session.uses(client), !session.sending else { return }
        do {
            let target = try await client.updateSource(item)
            guard !Task.isCancelled, openingChat == item, selected == .activity, update == nil else { return }
            guard case .chat(let id) = target, case .activity(let inbox) = page,
                  let current = inbox.entries.first(where: { $0.id == item.id }),
                  current.linkedChat == id, current.update?.matches(item) == true else {
                unavailableChat = item.id
                return
            }
            open(target)
        } catch {
            guard !Task.isCancelled, openingChat == item else { return }
            if error is ComputerAPI.Failure { session.accessFailed(error, from: client) }
            unavailableChat = item.id
        }
    }

    private var availableTabs: [WorkspaceClient.Tab] {
        index.agentTabs.filter { $0 != .browsers || client.matchesAccessHost(session.host) }
    }

    private func choose(_ tab: WorkspaceClient.Tab) {
        guard tab != selected, availableTabs.contains(tab) else { return }
        openingChat = nil
        unavailableChat = nil
        page = .loading
        visibleUpdates = 30
        if index.polishedIdentity || reduced { selected = tab }
        else { withAnimation(.smooth(duration: 0.27)) { selected = tab } }
    }

    private func move(_ key: KeyEquivalent, from tab: WorkspaceClient.Tab, modifiers: EventModifiers) -> KeyPress.Result {
        let choices = availableTabs
        guard index.polishedIdentity, modifiers.intersection([.shift, .command, .option, .control]).isEmpty,
              let position = choices.firstIndex(of: tab) else { return .ignored }
        let next: Int
        switch key {
        case .leftArrow: next = (position + choices.count - 1) % choices.count
        case .rightArrow: next = (position + 1) % choices.count
        case .home: next = 0
        case .end: next = choices.count - 1
        default: return .ignored
        }
        choose(choices[next])
        focus = choices[next]
        return .handled
    }

    @ViewBuilder private func tabIcon(_ tab: WorkspaceClient.Tab) -> some View {
        if index.polishedIdentity {
            TabGlyph(key: tab == .browsers ? "computer" : tab.rawValue)
                .stroke(style: .navigation(20)).frame(width: 20, height: 20)
        } else {
            Image(systemName: tab.symbol).font(.system(size: 16))
                .symbolEffect(.pulse, options: .nonRepeating, value: !reduced && selected == tab)
        }
    }

    private var tabs: some View {
        let inset = index.polishedIdentity ? (Theme.buttonHeight - 28) / 2 : 4
        return HStack(spacing: 0) {
            ForEach(availableTabs) { tab in
                let active = selected == tab
                let title = tab.title(in: index)
                Button {
                    choose(tab)
                } label: {
                    tabIcon(tab)
                        .accessibilityHidden(true)
                        .foregroundStyle(active || hovered == tab ? Theme.text : Theme.secondaryText)
                        .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                        .contentShape(Rectangle())
                        .background {
                            if active {
                                Capsule().fill(Color(light: 0xD5D5D5, dark: 0x434445))
                                    .matchedGeometryEffect(id: "selected", in: selector)
                                    .padding(.vertical, inset)
                            } else if hovered == tab {
                                Capsule().fill(Color.primary.opacity(0.06)).padding(.vertical, inset)
                            }
                        }
                }
                .buttonStyle(WorkspacePress())
                .focused($focus, equals: tab)
                .onKeyPress(keys: [.leftArrow, .rightArrow, .home, .end]) { key in
                    move(key.key, from: tab, modifiers: key.modifiers)
                }
                .onHover { over in
                    if over { hovered = tab } else if hovered == tab { hovered = nil }
                }
                .workspaceHint(title, visible: hovered == tab || focus == tab)
                .accessibilityLabel(title)
                .accessibilityAddTraits(active ? .isSelected : [])
                .accessibilityIdentifier("workspace.agent.\(tab.rawValue)")
            }
        }
        .padding(.horizontal, 4)
        .background { Capsule().fill(Theme.surface).frame(height: index.polishedIdentity ? 36 : nil) }
    }

    @ViewBuilder private var content: some View {
        switch page {
        case .loading: ProgressView().padding(24)
        case .error(let message):
            Text(verbatim: message).font(.callout)
            Button { retry += 1 } label: {
                Text(String(localized: "Try Again")).fontWeight(.medium)
                    .padding(.horizontal, 20).frame(minHeight: 50)
                    .background(Theme.surface, in: Capsule()).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.retry-panel")
        case .identity(let entries):
            identity(entries)
        case .activity(let inbox):
            let entries = inbox.entries
            let polished = index.polishedIdentity
            VStack(alignment: .leading, spacing: 12) {
                let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout())
                layout {
                    Text(String(localized: "Updates")).font(polished ? .system(size: sectionSize) : .body.weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.section.updates")
                    if let count = inbox.unreadCount, polished || !entries.isEmpty {
                        Text(polished ? String(localized: "Unread notifications: \(count.formatted())") : String(localized: "Unread updates: \(count.formatted())"))
                            .font(polished ? .system(size: noteSize) : .footnote)
                            .foregroundStyle(polished ? Theme.workspaceSecondary : Theme.secondaryText)
                            .accessibilityIdentifier("workspace.updates-count")
                    }
                }
                .frame(minHeight: polished ? 36 : nil)
                if entries.isEmpty {
                    Text(String(localized: "No activity updates yet."))
                        .font(polished ? .system(size: noteSize) : .callout)
                        .foregroundStyle(polished ? Theme.workspaceSecondary : Theme.secondaryText)
                        .accessibilityIdentifier("workspace.updates-empty")
                }
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(entries.prefix(visibleUpdates)) { entry in
                        if let item = entry.update {
                            WorkspaceUpdateRow(item: item, sourceTitle: entry.sourceTitle, opening: openingChat?.id == item.id,
                                               sending: session.sending, openChat: entry.linkedChat == nil ? nil : {
                                unavailableChat = nil
                                openingChat = item
                            }) {
                                unavailableChat = nil
                                update = item
                            }
                            .disabled(openingChat != nil)
                            if unavailableChat == item.id {
                                Text(String(localized: "Original chat unavailable")).font(.callout)
                                    .padding(.bottom, 8).accessibilityIdentifier("workspace.update-unavailable.\(item.id)")
                            }
                        } else { row(entry).padding(.vertical, 8) }
                        Divider()
                    }
                    if entries.count > visibleUpdates {
                        Button { visibleUpdates += 30 } label: {
                            Text(String(localized: "Load more"))
                                .frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.updates-more")
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(_ entry: WorkspaceClient.PanelItem) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "tray").font(.body).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(width: 40, height: 40)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: entry.title).font(.body.weight(.medium))
                    .accessibilityIdentifier("workspace.panel.\(entry.id)")
                Text(verbatim: entry.detail).font(.callout).foregroundStyle(Theme.secondaryText)
            }.textSelection(.enabled)
        }
    }

    private func identity(_ entries: [WorkspaceClient.PanelItem]) -> some View {
        VStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 12) {
                Text(String(localized: "Shape how your Agent shows up."))
                    .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
                    .foregroundStyle(Color(light: 0x666666, dark: 0xB6B8BC))
                    .accessibilityIdentifier("workspace.section.identity")
                if let agent = session.index?.agentProfile {
                    Button { editingAgent = agent } label: {
                        Label(String(localized: "Edit"), systemImage: "pencil")
                            .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                            .background(Color(light: 0xD5D5D5, dark: 0x434445), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(String(localized: "Edit agent identity"))
                    .accessibilityIdentifier("workspace.edit-agent")
                } else {
                    Text(String(localized: "Edit the name and portrait in the full workspace."))
                        .font(.callout).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 98, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20))
            .padding(.bottom, 4)
            let columns = [GridItem(.adaptive(minimum: typeSize >= .xxLarge ? 220 : 132), spacing: 16)]
            LazyVGrid(columns: columns, spacing: 16) {
                ForEach(entries) { entry in
                    if entry.revision != nil {
                        Button { editing = entry } label: { IdentityCard(entry: entry, polished: index.polishedIdentity) }
                            .buttonStyle(WorkspacePress())
                            .accessibilityHint(String(localized: "Edit \(entry.title)"))
                            .accessibilityIdentifier("workspace.edit.\(entry.id)")
                    } else {
                        DisclosureGroup { Text(verbatim: entry.detail).textSelection(.enabled) } label: { IdentityCard(entry: entry, polished: index.polishedIdentity) }
                            .accessibilityIdentifier("workspace.identity.\(entry.id)")
                    }
                }
            }
            Button { showingSkills = true } label: {
                IdentityCard(skills: skills, failed: skillsFailed, polished: index.polishedIdentity)
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.agent.skills")
            .task {
                skills = nil
                skillsFailed = false
                do {
                    let rows = try await client.collection(.skills).rows
                    guard !Task.isCancelled else { return }
                    skills = rows
                } catch {
                    guard !Task.isCancelled else { return }
                    skills = nil
                    skillsFailed = true
                    session.accessFailed(error, from: client)
                }
            }
        }
    }
}

private struct IdentityCard: View {
    let title, caption, preview: String
    let colors: [Color]
    let skills, polished: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var heading: CGFloat = 16
    @ScaledMetric(relativeTo: .caption2) private var captionSize: CGFloat = 10
    @ScaledMetric(relativeTo: .caption) private var note: CGFloat = 11

    init(entry: WorkspaceClient.PanelItem, polished: Bool) {
        self.polished = polished
        let memory = entry.id == "memory"
        title = memory ? "MEMORY" : "SOUL"
        caption = String(localized: "ACCESS WITH CARE")
        let empty = memory ? String(localized: "No saved memories") :
            entry.revision == "missing" ? String(localized: "No SOUL.md yet") : String(localized: "No guidance yet")
        preview = entry.detail.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(maxSplits: 1, whereSeparator: \.isNewline).first.map { String($0.prefix(80)) } ?? empty
        colors = memory ? [Color(red: 0.35, green: 0.32, blue: 0.86), Color(red: 0.145, green: 0.133, blue: 0.694)]
            : [Color(red: 0.8, green: 0.21, blue: 0.33), Color(red: 0.68, green: 0.06, blue: 0.18)]
        skills = false
    }

    init(skills rows: [WorkspaceClient.Collection.Row]?, failed: Bool, polished: Bool) {
        self.polished = polished
        title = String(localized: "Skills").localizedUppercase
        if let rows {
            let count = rows.count == 1 ? String(localized: "1 skill") : String(localized: "\(rows.count) skills")
            let learned = rows.filter(\.learned).count
            caption = learned == 0 ? count : count + " · " + String(localized: "\(learned) learned")
            preview = rows.isEmpty ? String(localized: "What your agent knows how to do") : rows.prefix(5).map(\.title).joined(separator: ", ")
        } else {
            caption = failed ? String(localized: "Couldn’t load skills.") : String(localized: "Loading skills…")
            preview = ""
        }
        colors = [Color(red: 0.08, green: 0.46, blue: 0.34), Color(red: 0.04, green: 0.35, blue: 0.25)]
        skills = true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: title).font(.system(size: heading)).fixedSize(horizontal: false, vertical: true)
            Text(verbatim: caption).font(.system(size: polished ? captionSize : note)).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 12)
            HStack(alignment: .bottom, spacing: 4) {
                Text(verbatim: preview).font(.system(size: note))
                    .lineLimit(polished && skills && typeSize.isAccessibilitySize ? nil : 2)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: polished ? .infinity : nil, alignment: .leading)
                if !polished { Spacer(minLength: 0) }
                Image(systemName: skills ? "wrench.fill" : "heart.fill")
                    .foregroundStyle(.white.opacity(0.6)).accessibilityHidden(true)
            }
        }
        .foregroundStyle(.white).multilineTextAlignment(.leading)
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: skills ? 104 : 140, alignment: .topLeading)
        .background(RadialGradient(colors: colors, center: UnitPoint(x: 0.7, y: 0.9), startRadius: 0,
                                   endRadius: skills ? 225 : 100), in: RoundedRectangle(cornerRadius: 22))
        .contentShape(RoundedRectangle(cornerRadius: 22))
        .accessibilityElement(children: .combine)
    }
}
