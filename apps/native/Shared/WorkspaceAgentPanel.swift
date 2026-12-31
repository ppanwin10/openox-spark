import SwiftUI

private extension WorkspaceClient.Tab {
    func title(in index: WorkspaceClient.Index, ui: WorkspaceStrings) -> String {
        switch self {
        case .activity: ui("Activity")
        case .approvals: ui("Approvals")
        case .browsers:
            if !index.browserDesktop { ui("Browsers") }
            else if index.computerPath == "computer" { ui("Computer and browsers") }
            else { ui("Desktop and browsers") }
        case .identity: ui("Identity")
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
    @Environment(\.workspaceStrings) private var ui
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
    @State private var editingPicture = false
    @State private var opening: WorkspaceClient.PanelItem?
    @State private var unopened: String?
    @State private var showingSkills = false
    @State private var listingSkills = false
    @State private var skills = SkillsPreview.loading
    @State private var approval: WorkspaceClient.ApprovalRecord?
    @State private var update: WorkspaceClient.AgentUpdate?
    @State private var openingChat: WorkspaceClient.AgentUpdate?
    @State private var unavailableChat: String?
    @State private var source: WorkspaceClient.UpdateSource?
    @State private var visibleUpdates = 30
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var workReady = false

    private enum Page {
        case loading
        case activity(WorkspaceClient.ActivityInbox)
        case identity([WorkspaceClient.PanelItem])
        case error(String)
    }

    var body: some View {
        VStack(spacing: 0) {
            #if os(macOS)
            hero.padding(.top, 70).frame(maxWidth: .infinity, minHeight: 302, maxHeight: 302, alignment: .top)
                .overlay(alignment: .topTrailing) { closeButton.padding(8) }
                .background { WorkspaceWindowHandle() }
            #else
            HStack {
                if let agent = session.index?.agentProfile { editPortrait(agent) }
                Spacer()
                closeButton
            }
            .padding(.horizontal, 12)
            #endif
            tabs.padding(.horizontal, 16).padding(.bottom, 12)
                .animation(reduced ? nil : .smooth(duration: 0.27), value: selected)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if session.index?.portraitMissing == true {
                        PanelNote(text: ui("The original portrait is missing."))
                    } else if let problem = session.portraitProblem {
                        PanelProblem(text: ui(problem), id: "portrait") { Task { await session.loadPortrait(using: client) } }.padding(.bottom, 12)
                    }
                    if selected == .activity, !failed {
                        WorkspaceAgentWork(client: client, session: session, index: index, open: { open(.full($0)) }, waiting: waiting, ready: { workReady = true }) {
                            page = .error(ui.unread($0))
                        }
                        .disabled(openingChat != nil)
                    }
                    if selected == .approvals {
                        WorkspaceStandingList(client: client, session: session)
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
                .padding(.horizontal, 16).padding(.bottom, 20)
            }
            .id(selected)
        }
        .padding(.leading, docked ? 1 : 0)
        .background(Color.workspaceBackground)
        #if os(iOS)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.fraction(0.85), .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(24)
        #endif
        .sheet(item: $editing, onDismiss: { retry += 1 }) { WorkspaceIdentityDocument(item: $0, client: client, session: session) {} }
        .sheet(item: $editingAgent) { agent in
            WorkspaceAgentEditor(agent: agent, picture: editingPicture, client: client, session: session)
        }
        .skillsSheet(isPresented: $showingSkills, client: client, session: session) { retry += 1 }
        .sheet(isPresented: $listingSkills, onDismiss: { retry += 1 }) {
            VStack(spacing: 12) {
                HStack {
                    Text(ui("Skills")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: ui("Close"), icon: "xmark", id: "close-skills", size: 44) { listingSkills = false }
                }.padding(.horizontal, 16).padding(.top, 8)
                WorkspaceCollectionView(page: .skills, client: client, session: session, index: index, identitySheet: true)
            }
            #if os(macOS)
            .frame(width: 500, height: 540)
            #endif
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
        .task(id: opening?.id) {
            if let opening { await read(opening) }
        }
        .onChange(of: phase) { _, next in if next != .active { openingChat = nil } }
        .onChange(of: session.selection) { _, _ in openingChat = nil }
        .onChange(of: session.page) { _, _ in openingChat = nil }
        .onChange(of: availableTabs) { _, next in
            if !next.contains(selected) { selected = .activity; page = .loading }
        }
        .task(id: "\(selected.rawValue)-\(retry)-\(session.reload)-\(session.panelRevision)") {
            let current = selected
            if failed { page = .loading; workReady = false }
            do {
                let result: Page
                switch current {
                case .activity: result = .activity(try await client.inboxEntries(includingCount: index.polishedIdentity))
                case .identity:
                    async let preview = readSkills()
                    result = .identity(try await client.identityEntries())
                    skills = await preview
                case .approvals, .browsers: return
                }
                guard !Task.isCancelled, selected == current, session.uses(client) else { return }
                page = result
            } catch {
                guard !Task.isCancelled, selected == current, session.uses(client) else { return }
                page = .error(ui.unread(error))
                session.accessFailed(error, from: client)
            }
        }
    }

    private var failed: Bool { if case .error = page { true } else { false } }
    private var waiting: Bool { if case .activity = page { false } else { true } }

    private var closeButton: some View {
        PageIconButton(icon: "close", title: ui("Close"), id: "close-agent", side: 44, color: Theme.workspaceSecondary, action: close)
    }

    private func editPortrait(_ agent: WorkspaceClient.AgentProfile) -> some View {
        PageIconButton(icon: "pencil", title: ui("Edit Agent identity"), id: "edit-portrait", side: 34, size: 18) { editingPicture = true; editingAgent = agent }
            .background(Theme.surface, in: Circle())
    }

    #if os(macOS)
    private var hero: some View {
        VStack(spacing: 0) {
            AgentPortrait(image: session.portrait, size: 128)
                .overlay(alignment: .bottomTrailing) {
                    if let agent = session.index?.agentProfile {
                        editPortrait(agent).padding(3).background(Color.workspaceBackground, in: Circle()).offset(x: 3, y: 3)
                    }
                }
            Text(verbatim: session.index?.agentName ?? index.agentName).pageText(21, 26, .medium).lineLimit(1).truncationMode(.tail)
                .padding(.horizontal, 16).padding(.top, 10).accessibilityIdentifier("workspace.agent-name")
            HStack(spacing: 5) {
                GlyphIcon("spark", size: 10).foregroundStyle(Color(red: 24 / 255, green: 24 / 255, blue: 24 / 255)).frame(width: 14, height: 14)
                    .background(Color(red: 0, green: 181 / 255, blue: 40 / 255), in: Circle())
                Text(ui("Connected")).pageText(16, 22).foregroundStyle(Theme.workspaceSecondary)
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.agent-connection")
        }
    }
    #endif

    private func finishUpdate() {
        retry += 1
        defer { source = nil }
        if let source { open(source) }
    }

    /// Leaves the panel for a page or a chat of the workspace.
    private func open(_ source: WorkspaceClient.UpdateSource) {
        guard phase == .active, session.uses(client), !session.sending else { return }
        close()
        switch source {
        case .chat(let id): session.navigate("c/\(id)")
        case .full(let path): session.navigate(path)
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
        opening = nil
        unopened = nil
        page = .loading
        workReady = false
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
                let title = tab.title(in: index, ui: ui)
                Button {
                    choose(tab)
                } label: {
                    tabIcon(tab)
                        .accessibilityHidden(true)
                        .foregroundStyle(active || hovered == tab ? Theme.text : Theme.workspaceSecondary)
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
        case .loading: if selected != .activity { PanelWaiting() }
        case .error(let message): PanelProblem(text: message, id: "panel") { retry += 1 }
        case .identity(let entries): identity(entries)
        case .activity(let inbox): if workReady { updates(inbox) }
        }
    }

    @ViewBuilder private func updates(_ inbox: WorkspaceClient.ActivityInbox) -> some View {
        let entries = inbox.entries, layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        layout {
            PanelHeading(title: ui("Updates"), id: "section.updates")
            if let count = inbox.unreadCount {
                Text(ui("Unread notifications: \(count)")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize()
                    .accessibilityIdentifier("workspace.updates-count")
            }
        }
        if entries.isEmpty { PanelNote(text: ui("No activity updates yet."), id: "updates-empty") }
        LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(entries.prefix(visibleUpdates)) { entry in
                if let item = entry.update {
                    WorkspaceUpdateRow(item: item, sourceTitle: entry.sourceTitle.map { ui($0) }, opening: openingChat?.id == item.id, sending: session.sending,
                                       accent: session.palette.fill, openChat: entry.linkedChat == nil ? nil : {
                        unavailableChat = nil
                        openingChat = item
                    }) {
                        unavailableChat = nil
                        update = item
                    }
                    .disabled(openingChat != nil)
                    if unavailableChat == item.id {
                        Text(ui("Original chat unavailable")).pageText(12, 18).foregroundStyle(Theme.problem)
                            .padding(.bottom, 8).accessibilityIdentifier("workspace.update-unavailable.\(item.id)")
                    }
                } else {
                    PanelRow(icon: "activity", title: ui(entry.title), id: "panel.\(entry.id)", details: [entry.detail], open: {}) { EmptyView() }.disabled(true)
                }
                Theme.cardRule.frame(height: 1)
            }
        }
        if entries.count > visibleUpdates {
            Button(ui("Show more (\(visibleUpdates.formatted()) of \(entries.count.formatted()))")) { visibleUpdates += 30 }.buttonStyle(PageButtonStyle(inset: 16))
                .padding(.top, 12).accessibilityIdentifier("workspace.updates-more")
        }
    }

    private func identity(_ entries: [WorkspaceClient.PanelItem]) -> some View {
        let polished = index.polishedIdentity
        return VStack(spacing: 16) {
            if let unopened {
                Text(verbatim: unopened).pageText(14, 21).foregroundStyle(Theme.problem).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.identity-problem")
            }
            VStack(alignment: .leading, spacing: 12) {
                Text(ui("Shape how your Agent shows up.")).pageText(13, 22).foregroundStyle(Theme.workspaceSecondary)
                    .accessibilityIdentifier("workspace.section.identity")
                if let agent = session.index?.agentProfile {
                    Button { editingPicture = false; editingAgent = agent } label: {
                        HStack(spacing: 8) { GlyphIcon("pencil", size: 16); Text(ui("Edit")).pageText(14, 18) }
                            .foregroundStyle(Theme.text).frame(maxWidth: .infinity, minHeight: Theme.control)
                            .background(Color(light: 0xD5D5D5, dark: 0x434445), in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Edit Agent identity"))
                    .accessibilityIdentifier("workspace.edit-agent")
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 98, alignment: .topLeading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20))
            .padding(.top, 4).padding(.bottom, 4)
            let columns = [GridItem(.adaptive(minimum: typeSize >= .xxLarge ? 220 : 132), spacing: 16)]
            LazyVGrid(columns: columns, spacing: 16) {
                ForEach(entries) { entry in
                    Button { opening = entry } label: { IdentityCard(entry: entry, polished: polished, ui: ui) }
                        .buttonStyle(WorkspacePress()).disabled(entry.revision == nil)
                        .accessibilityHint(ui("Edit \(ui(entry.title))"))
                        .accessibilityIdentifier("workspace.edit.\(entry.id)")
                }
            }
            Button {
                guard selected == .identity, session.uses(client) else { return }
                if polished, case .failed = skills {
                    skills = .loading
                    Task { skills = await readSkills() }
                } else if !polished || !skills.isLoading {
                    if index.nativeSkillSheet && client.matchesAccessHost(session.host) { showingSkills = true } else { listingSkills = true }
                }
            } label: {
                IdentityCard(skills: skills, polished: polished, ui: ui)
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.agent.skills")
            .disabled(polished && skills.isLoading)
        }
    }

    private func readSkills() async -> SkillsPreview {
        do { return .ready(try await client.collection(.skills).rows) }
        catch {
            session.accessFailed(error, from: client)
            return .failed
        }
    }

    private func read(_ item: WorkspaceClient.PanelItem) async {
        unopened = nil
        do {
            let original = try await client.identityOriginal(item)
            guard !Task.isCancelled, selected == .identity, session.uses(client) else { return }
            opening = nil
            editing = original
        } catch {
            guard !Task.isCancelled else { return }
            opening = nil
            session.accessFailed(error, from: client)
            unopened = ui.explained(error)
        }
    }
}

private enum SkillsPreview {
    case loading, failed
    case ready([WorkspaceClient.Collection.Row])

    var isLoading: Bool {
        if case .loading = self { return true }
        return false
    }
}

private struct IdentityCard: View {
    let title, caption, preview: String
    let colors: [Color]
    let center: UnitPoint
    let stop: CGFloat
    let skills, polished: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    init(entry: WorkspaceClient.PanelItem, polished: Bool, ui: WorkspaceStrings) {
        self.polished = polished
        let memory = entry.id == "memory"
        title = memory ? "MEMORY" : "SOUL"
        caption = ui("ACCESS WITH CARE")
        let empty = memory ? ui("No saved memories") :
            entry.revision == "missing" ? ui("No SOUL.md yet") : ui("No guidance yet")
        preview = entry.detail.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(maxSplits: 1, whereSeparator: \.isNewline).first.map { String($0.prefix(80)) } ?? empty
        center = UnitPoint(x: memory ? 0.6 : 0.7, y: 0.9)
        stop = memory ? 0.7 : 0.65
        if polished {
            colors = memory ? [Color(red: 98/255, green: 89/255, blue: 234/255), Color(red: 37/255, green: 34/255, blue: 177/255)]
                : [Color(red: 207/255, green: 61/255, blue: 88/255), Color(red: 172/255, green: 16/255, blue: 47/255)]
        } else {
            colors = memory ? [Color(red: 0.35, green: 0.32, blue: 0.86), Color(red: 0.145, green: 0.133, blue: 0.694)]
                : [Color(red: 0.8, green: 0.21, blue: 0.33), Color(red: 0.68, green: 0.06, blue: 0.18)]
        }
        skills = false
    }

    init(skills state: SkillsPreview, polished: Bool, ui: WorkspaceStrings) {
        self.polished = polished
        title = ui("Skills").localizedUppercase
        switch state {
        case .ready(let rows):
            let count = rows.count == 1 ? ui("1 skill") : ui("\(rows.count) skills")
            let learned = rows.filter(\.learned).count
            caption = learned == 0 ? count : count + " · " + ui("\(learned) learned")
            preview = rows.isEmpty ? ui("What your agent knows how to do") : rows.prefix(5).map(\.title).joined(separator: ", ")
        case .failed:
            caption = ui("Couldn’t load skills.")
            preview = polished ? ui("Try Again") : ""
        case .loading:
            caption = ui("Loading skills…")
            preview = ""
        }
        center = UnitPoint(x: 0.75, y: 1)
        stop = 0.7
        colors = polished ? [Color(red: 22/255, green: 130/255, blue: 95/255), Color(red: 11/255, green: 107/255, blue: 77/255)]
            : [Color(red: 0.08, green: 0.46, blue: 0.34), Color(red: 0.04, green: 0.35, blue: 0.25)]
        skills = true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title).pageText(16, 22).fixedSize(horizontal: false, vertical: true)
            Text(verbatim: caption).pageText(10, 15).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 12)
            Text(verbatim: preview).pageText(11, 16.5).lineLimit(skills && typeSize.isAccessibilitySize ? nil : 2).padding(.trailing, 18)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .overlay(alignment: .bottomTrailing) {
            TabGlyph(key: skills ? "tools" : "heart").fill(.white.opacity(136/255)).frame(width: 20, height: 20).offset(x: 2).accessibilityHidden(true)
        }
        .foregroundStyle(.white).multilineTextAlignment(.leading)
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: skills ? 104 : 140, alignment: .topLeading)
        .background {
            if polished {
                EllipticalGradient(colors: colors, center: center, endRadiusFraction: sqrt(2) * center.x * stop)
                    .scaleEffect(x: 1, y: center.y / center.x, anchor: center)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .circular))
            } else {
                RoundedRectangle(cornerRadius: 22).fill(RadialGradient(colors: colors, center: UnitPoint(x: 0.7, y: 0.9),
                                                                      startRadius: 0, endRadius: skills ? 225 : 100))
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: 22))
        .accessibilityElement(children: .combine)
    }
}
