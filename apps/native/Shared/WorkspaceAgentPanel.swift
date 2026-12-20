import SwiftUI

private extension WorkspaceClient.Tab {
    var title: String {
        switch self {
        case .activity: String(localized: "Activity")
        case .approvals: String(localized: "Approvals")
        case .identity: String(localized: "Identity")
        case .inbox: String(localized: "Inbox")
        }
    }
    var symbol: String {
        switch self {
        case .activity: "list.bullet"
        case .approvals: "checkmark.shield"
        case .identity: "touchid"
        case .inbox: "envelope"
        }
    }
    var heading: String {
        switch self {
        case .activity: String(localized: "Scheduled tasks")
        case .approvals: String(localized: "Recent decisions")
        case .identity, .inbox: title
        }
    }
    var empty: String {
        switch self {
        case .activity: String(localized: "No scheduled tasks")
        case .approvals: String(localized: "No approval history")
        case .identity: String(localized: "No guidance yet")
        case .inbox: String(localized: "No notifications")
        }
    }
}

struct WorkspaceAgentPanel: View {
    let client: WorkspaceClient
    let index: WorkspaceClient.Index
    let session: WorkspaceSession
    let close: () -> Void
    @Namespace private var selector
    @State private var selected = WorkspaceClient.Tab.activity
    @State private var hovered: WorkspaceClient.Tab?
    @FocusState private var focus: WorkspaceClient.Tab?
    @State private var page: Page = .loading
    @State private var retry = 0
    @State private var expanded = true
    @State private var editing: WorkspaceClient.PanelItem?
    @State private var editingAgent: WorkspaceClient.AgentProfile?
    @State private var update: WorkspaceClient.AgentUpdate?
    @State private var source: WorkspaceClient.UpdateSource?
    @State private var visibleUpdates = 30
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduced

    private enum Page {
        case loading
        case content([WorkspaceClient.PanelItem])
        case error(String)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-agent", glyph: 14, action: close)
            }
            .padding(.horizontal, 12).frame(minHeight: 56)
            #if os(macOS)
            .background { WorkspaceWindowHandle() }
            #endif
            ScrollView {
                VStack(spacing: 20) {
                    VStack(spacing: 10) {
                        let agent = session.index?.agentProfile
                        let name = agent?.name ?? index.agentName
                        AgentPortrait(name: name, image: session.portrait, size: 128)
                            .overlay(alignment: .bottomTrailing) {
                                if let agent {
                                    WorkspaceAction(title: String(localized: "Edit portrait"), icon: "pencil", id: "edit-portrait",
                                                    selected: true, glyph: 16) { editingAgent = agent }
                                }
                            }
                        Text(verbatim: name).font(.title.weight(.medium)).multilineTextAlignment(.center)
                            .accessibilityIdentifier("workspace.agent-name")
                        if agent?.missing == true {
                            Text(String(localized: "The original portrait is missing.")).font(.callout)
                        } else if let problem = session.portraitProblem {
                            Text(verbatim: problem).font(.callout)
                            Button(String(localized: "Try Again")) { Task { await session.loadPortrait(using: client) } }
                                .accessibilityIdentifier("workspace.retry-portrait")
                        }
                        Label(session.chat?.busy == true ? String(localized: "Working…") : String(localized: "Connected"),
                              systemImage: "bolt.fill")
                            .font(.subheadline).foregroundStyle(Theme.secondaryText)
                    }
                    .padding(.vertical, 16)
                    tabs
                    content
                }
                .padding(.horizontal, 16).padding(.bottom, 24)
            }
        }
        .background(Color.workspaceBackground)
        .sheet(item: $editing) { entry in
            WorkspaceRecordEditor(.identity(entry), client: client, session: session) { retry += 1 }
        }
        .sheet(item: $editingAgent) { agent in
            WorkspaceAgentEditor(agent: agent, client: client, session: session)
        }
        .sheet(item: $update, onDismiss: finishUpdate) { item in
            WorkspaceUpdateView(original: item, client: client, session: session, latest: {
                guard case .content(let entries) = page else { return nil }
                return entries.first { $0.id == item.id }?.update
            }) { source = $0 }
        }
        .task(id: "\(selected.rawValue)-\(retry)-\(session.reload)-\(session.panelRevision)") {
            let current = selected
            if current != .inbox { page = .loading }
            do {
                let records = try await client.panel(current)
                guard !Task.isCancelled, selected == current else { return }
                page = .content(records)
            } catch {
                guard !Task.isCancelled, selected == current else { return }
                page = .error(error.localizedDescription)
            }
        }
    }

    private func finishUpdate() {
        retry += 1
        defer { source = nil }
        guard let source, phase == .active, session.uses(client), !session.sending else { return }
        close()
        switch source {
        case .chat(let id): session.select(id == session.index?.main ? .main : .side(id))
        case .full(let path): session.openFull(path)
        }
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            ForEach(WorkspaceClient.Tab.allCases) { tab in
                let active = selected == tab
                Button {
                    guard !active else { return }
                    page = .loading
                    expanded = true
                    visibleUpdates = 30
                    withAnimation(reduced ? nil : .smooth(duration: 0.27)) { selected = tab }
                } label: {
                    Image(systemName: tab.symbol).font(.system(size: 16))
                        .symbolEffect(.pulse, options: .nonRepeating, value: !reduced && active)
                        .accessibilityHidden(true)
                        .foregroundStyle(active || hovered == tab ? Theme.text : Theme.secondaryText)
                        .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                        .contentShape(Rectangle())
                        .background {
                            if active {
                                Capsule().fill(Color(light: 0xFFFFFF, dark: 0x424345))
                                    .matchedGeometryEffect(id: "selected", in: selector)
                                    .padding(.vertical, 4)
                            } else if hovered == tab {
                                Capsule().fill(Color.primary.opacity(0.06)).padding(.vertical, 4)
                            }
                        }
                }
                .buttonStyle(WorkspacePress())
                .focused($focus, equals: tab)
                .onHover { over in
                    if over { hovered = tab } else if hovered == tab { hovered = nil }
                }
                .workspaceHint(tab.title, visible: hovered == tab || focus == tab)
                .accessibilityLabel(tab.title)
                .accessibilityAddTraits(active ? .isSelected : [])
                .accessibilityIdentifier("workspace.agent.\(tab.rawValue)")
            }
        }
        .padding(.horizontal, 4)
        .background(Theme.surface, in: Capsule())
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
        case .content(let entries):
            let updates = selected == .inbox && entries.first?.update != nil
            VStack(alignment: .leading, spacing: 12) {
                Button {
                    withAnimation(reduced ? nil : .smooth(duration: 0.38)) { expanded.toggle() }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(selected.heading).font(.headline)
                            if updates {
                                let count = entries.filter { $0.update?.unread == true }.count
                                Text(String(localized: "Unread updates: \(count.formatted())")).font(.callout)
                                    .foregroundStyle(Theme.secondaryText).accessibilityIdentifier("workspace.updates-count")
                            }
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.bold()).rotationEffect(.degrees(expanded ? 90 : 0))
                    }.frame(minHeight: Theme.buttonHeight).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityIdentifier("workspace.section.\(selected.rawValue)")
                if expanded {
                    if selected == .identity, let agent = session.index?.agentProfile {
                        Button { editingAgent = agent } label: {
                            Label(String(localized: "Edit agent identity"), systemImage: "pencil")
                                .font(.body.weight(.medium)).padding(.horizontal, 16)
                                .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.buttonHeight / 2))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.edit-agent")
                    }
                    if entries.isEmpty { Text(selected.empty).foregroundStyle(Theme.secondaryText) }
                    if selected == .identity {
                        VStack(alignment: .leading, spacing: 16) {
                            ForEach(entries) { entry in row(entry) }
                            Button { close(); session.navigate("settings/skills") } label: {
                                Label(String(localized: "Skills"), systemImage: "wrench.and.screwdriver")
                                    .padding(.horizontal, 16).frame(minHeight: Theme.buttonHeight).background(Theme.surface, in: Capsule())
                            }
                            .buttonStyle(WorkspacePress())
                            .accessibilityIdentifier("workspace.agent.skills")
                        }
                    } else if updates {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(entries.prefix(visibleUpdates)) { entry in
                                if let item = entry.update {
                                    Button { update = item } label: {
                                        WorkspaceUpdateRow(item: item, sourceTitle: entry.sourceTitle)
                                    }
                                    .buttonStyle(WorkspacePress())
                                    .accessibilityIdentifier("workspace.update.\(item.id)")
                                    Divider()
                                }
                            }
                            if entries.count > visibleUpdates {
                                Button { visibleUpdates += 30 } label: {
                                    Text(String(localized: "Load more"))
                                        .frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.updates-more")
                            }
                        }
                    } else {
                        LazyVStack(alignment: .leading, spacing: 16) {
                            ForEach(entries) { entry in row(entry) }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(_ entry: WorkspaceClient.PanelItem) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: selected.symbol).font(.body).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(width: 40, height: 40)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: entry.title).font(.body.weight(.medium))
                    .accessibilityIdentifier("workspace.panel.\(entry.id)")
                if selected == .identity {
                    DisclosureGroup {
                        Text(verbatim: entry.detail).font(.callout).textSelection(.enabled)
                    } label: {
                        Text(verbatim: identitySummary(entry)).font(.callout).foregroundStyle(Theme.secondaryText).lineLimit(2)
                    }
                    .disabled(entry.detail.isEmpty)
                    .accessibilityIdentifier("workspace.identity.\(entry.id)")
                    if entry.revision != nil {
                        Button { editing = entry } label: {
                            Label(String(localized: "Edit"), systemImage: "pencil")
                                .font(.callout.weight(.medium)).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress())
                        .accessibilityLabel(String(localized: "Edit \(entry.title)"))
                        .accessibilityIdentifier("workspace.edit.\(entry.id)")
                    }
                } else {
                    Text(verbatim: entry.detail).font(.callout).foregroundStyle(Theme.secondaryText)
                }
            }.textSelection(.enabled)
        }
    }

    private func identitySummary(_ entry: WorkspaceClient.PanelItem) -> String {
        let lines = entry.detail.split(whereSeparator: \.isNewline)
        if let summary = lines.first(where: { !$0.hasPrefix("#") }) { return String(summary) }
        return entry.id == "memory" ? String(localized: "No saved memories") : String(localized: "No guidance yet")
    }
}
