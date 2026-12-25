import SwiftUI

struct WorkspaceSetupSettings: View {
    enum Page: String {
        case usage, connections, profile, repositories, about

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .usage: ui("Usage")
            case .connections: ui("Host and connections")
            case .profile: ui("Workspace")
            case .repositories: ui("Repositories")
            case .about: ui("About")
            }
        }
    }

    private typealias Setup = WorkspaceClient.LocalSetup
    private typealias Source = WorkspaceClient.RepositorySource
    private enum Content {
        case loading, unavailable, setup(Setup), sources([Source]), usage([WorkspaceClient.ModelConnection])
    }

    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    let full: (String) -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var caption: CGFloat = 13
    @State private var content = Content.loading
    @State private var retry = 0
    @State private var editing = false
    @State private var skills = false
    @State private var memory: WorkspaceClient.PanelItem?
    @State private var openingMemory = false
    @State private var memoryProblem = false

    private var eligible: Bool {
        phase == .active && session.settingsPresented && session.uses(client) &&
            session.index?.setupSettings == true && client.matchesAccessHost(session.host)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            if !eligible { Text(ui("This item is unavailable.")) }
            else {
                switch content {
                case .loading: ProgressView(ui("Checking…")).frame(minHeight: 44)
                case .unavailable:
                    WorkspaceSettingsCard {
                        WorkspaceSettingLink(title: ui("Try Again"), id: "setup-retry", leadingIcon: "arrow.clockwise",
                                             detail: page == .connections ? ui("Couldn’t confirm this connection.") : ui("Couldn’t load these settings.")) {
                            retry += 1
                        }
                    }
                    fallback
                case .setup(let state):
                    if page == .profile { profile(state) }
                    else if page == .about { about(state) }
                    else { connection(state) }
                case .sources(let items): repositories(items)
                case .usage(let connections):
                    ModelUsageView(client: client, session: session, connections: connections, inSettings: true)
                    fallback
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(session.reload):\(retry):\(eligible):\(editing):\(memory?.id ?? ""):\(skills)") {
            guard eligible, !editing, memory == nil, !skills else { return }
            content = .loading
            do {
                let result: Content
                switch page {
                case .connections, .profile, .about: result = .setup(try await client.localSetup())
                case .repositories: result = .sources(try await client.repositorySources())
                case .usage:
                    guard session.index?.setupUsage == true else { throw WorkspaceClient.Issue.incompatible }
                    let models = try await client.models()
                    guard models.usageAvailable, let connections = models.connections else { throw WorkspaceClient.Issue.incompatible }
                    result = .usage(connections)
                }
                guard !Task.isCancelled, eligible else { return }
                content = result
            } catch {
                guard !Task.isCancelled, eligible else { return }
                session.accessFailed(error, from: client)
                content = .unavailable
            }
        }
        .sheet(isPresented: $editing) {
            if case .setup(let state) = content {
                WorkspaceNameEditor(client: client, session: session, original: state) { editing = false }
            }
        }
        .sheet(item: $memory) { item in
            WorkspaceIdentityDocument(item: item, client: client, session: session) {}
        }
        .sheet(isPresented: $skills) {
            WorkspaceSkillsView(client: client, session: session) { skills = false }
                #if os(macOS)
                .frame(minWidth: 420, idealWidth: 520, maxWidth: 520, minHeight: 380, idealHeight: 680, maxHeight: 720)
                #endif
        }
    }

    private var fallback: some View {
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: page == .usage ? ui("Manage connections") : ui("Open full workspace"), id: "setup-manage", external: true) {
                if eligible { full("settings/" + (page == .usage ? "models" : page.rawValue)) }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func fact(_ name: String, value: String, id: String) -> some View {
        let stacked = typeSize >= .xxLarge
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Text(verbatim: name).layoutPriority(1)
            if !stacked { Spacer(minLength: 0) }
            Text(verbatim: value).multilineTextAlignment(stacked ? .leading : .trailing)
                .foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 14).padding(.horizontal, 18).frame(minHeight: 56)
        .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.setup-" + id)
    }

    @ViewBuilder private func connection(_ state: Setup) -> some View {
        WorkspaceBrowserGroup(title: ui("Connection"), titleInset: 0) {
            WorkspaceSettingLink(title: state.host.name, id: "setup-test", value: ui("Test"), leadingIcon: "desktopcomputer",
                                 detail: retry == 0 ? ui("Connected") : ui("Connected · checked just now")) { retry += 1 }
            Theme.settingsDivider
            fact(ui("Address"), value: session.host.origin.absoluteString, id: "address").privacySensitive()
        }
        WorkspaceBrowserGroup(title: ui("Other devices"), note: ui("A saved address doesn’t mean this computer is reachable from outside."), titleInset: 0) {
            WorkspaceSettingLink(title: ui("Pair a new device"), id: "setup-pair", external: true) {
                full("settings/connections?review=pair")
            }
            Theme.settingsDivider
            fact(ui("Home network"), value: state.local ? ui("On") : ui("Off"), id: "home")
            Theme.settingsDivider
            WorkspaceSettingLink(title: ui("Access from outside"), id: "setup-outside",
                                 value: state.outside ? ui("Address saved") : ui("Not set up"), external: true) {
                full("settings/connections?review=outside")
            }
        }
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Manage connections"), id: "setup-manage", external: true,
                                 detail: ui("Each computer has its own chats and files.")) { full("settings/connections") }
        }
    }

    @ViewBuilder private func profile(_ state: Setup) -> some View {
        note(ui("Memory, files and skills belong to the shared workspace on \(state.host.name). Changes apply to all paired devices."))
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Workspace name"), id: "setup-name", value: ui("Edit"), detail: state.review.name) {
                if eligible { editing = true }
            }
            Theme.settingsDivider
            WorkspaceSettingLink(title: ui("Memory"), id: "setup-memory", detail: memoryProblem ? ui("Couldn’t load this document. Try again.") : nil) {
                openMemory()
            }
            .disabled(openingMemory)
            Theme.settingsDivider
            WorkspaceSettingLink(title: ui("Import a conversation"), id: "setup-import", external: true) {
                full("settings/profile?review=import")
            }
        }
        WorkspaceSettingsCard {
            let native = session.index?.nativeSkillSheet == true
            WorkspaceSettingLink(title: ui("Skills"), id: "setup-skills", external: !native, leadingIcon: "wrench.and.screwdriver") {
                if native { skills = true } else { full("settings/profile?review=skills") }
            }
        }
    }

    private func openMemory() {
        guard eligible, !openingMemory else { return }
        openingMemory = true
        memoryProblem = false
        Task {
            defer { openingMemory = false }
            do {
                let items = try await client.identityEntries()
                guard eligible, let item = items.first(where: { $0.id == "memory" }), item.revision?.isEmpty == false else {
                    throw WorkspaceClient.Issue.incompatible
                }
                memory = item
            } catch {
                session.accessFailed(error, from: client)
                memoryProblem = true
            }
        }
    }

    @ViewBuilder private func about(_ state: Setup) -> some View {
        WorkspaceSettingsCard {
            fact(ui("Host"), value: state.host.name, id: "host")
            Theme.settingsDivider
            fact(ui("Host software version"), value: state.host.version, id: "version")
            Theme.settingsDivider
            WorkspaceSettingLink(title: ui("Storage"), id: "setup-storage", external: true,
                                 detail: ui("Copy the folder path in the full workspace.")) {
                full("settings/about?review=storage")
            }
        }
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("What’s New"), id: "setup-new", external: true) { full("settings/about?review=new") }
        }
    }

    @ViewBuilder private func repositories(_ items: [Source]) -> some View {
        note(ui("Services and skills come from these sources. Use the full workspace to add, sync or remove a repository."))
        LazyVStack(spacing: 0) {
            ForEach(items) { row in
                if row.id != items.first?.id { Theme.settingsDivider }
                let title = row.kind == .bundled ? ui("Built in") : row.kind == .local ? ui("Local") : row.name
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: title).fixedSize(horizontal: false, vertical: true)
                    note(ui("Services: \(row.services.formatted()) · Skills: \(row.skills.formatted())"))
                    if !row.enabled { Text(ui("Disabled")) }
                    if row.failed { Text(ui("Check this source in the full workspace.")) }
                    else if row.kind == .git {
                        if let time = row.syncedAt {
                            let date = Date(timeIntervalSince1970: time / 1000).formatted(.relative(presentation: .named).locale(ui.formatLocale))
                            note(ui("Last synced \(date)"))
                        } else { note(ui("Never synced")) }
                    }
                }
                .padding(.vertical, 14).padding(.horizontal, 18)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.setup-repository.\(row.id)")
            }
        }
        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16))
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Connect a repository"), id: "setup-add", external: true) { full("settings/repositories?review=add") }
            Theme.settingsDivider
            WorkspaceSettingLink(title: ui("Manage repositories"), id: "setup-manage", external: true) { full("settings/repositories") }
        }
    }
}

private struct WorkspaceNameEditor: View {
    private typealias Setup = WorkspaceClient.LocalSetup
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15
    @State private var original: Setup
    @State private var value: String
    @State private var saving = false
    @State private var checking = false
    @State private var issue: LocalizedStringResource?
    @State private var discard = false
    @FocusState private var focused: Bool

    init(client: WorkspaceClient, session: WorkspaceSession, original: WorkspaceClient.LocalSetup, close: @escaping () -> Void) {
        self.client = client
        self.session = session
        self.close = close
        _original = State(initialValue: original)
        _value = State(initialValue: original.review.name)
    }

    private var name: String? { Setup.name(value) }
    private var changed: Bool { !original.review.name.utf8.elementsEqual(value.utf8) }
    private var enabled: Bool {
        session.uses(client) && session.index?.setupSettings == true && session.settingsPresented && !saving &&
            (checking || name.map { !$0.utf8.elementsEqual(original.review.name.utf8) } == true)
    }

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: ui("Workspace name"), closeID: "setup-name-close", targetSize: 48) {
                if changed { discard = true } else { close() }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    TextField(ui("Workspace name"), text: $value)
                        .textFieldStyle(.plain).autocorrectionDisabled().focused($focused)
                        .padding(.horizontal, 14).frame(minHeight: 48)
                        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle()).onTapGesture { focused = true }
                        .overlay {
                            if focused { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false) }
                        }
                        .disabled(checking).accessibilityIdentifier("workspace.setup-name-input")
                    Text(ui("This changes the Workspace name for all paired devices, not the agent’s name."))
                        .foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    if name == nil {
                        Text(ui("Enter a Workspace name of up to 60 characters.")).accessibilityIdentifier("workspace.setup-invalid")
                    }
                    if let issue {
                        Text(ui(issue)).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.setup-issue")
                    }
                    Button(action: submit) {
                        Text(saving ? ui("Working…") : checking ? ui("Check result") : ui("Save")).fontWeight(.semibold)
                            .padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(enabled ? Color.workspaceBackground : Theme.workspaceSecondary)
                            .background(enabled ? Theme.text : Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).disabled(!enabled)
                    .accessibilityIdentifier("workspace.setup-name-save")
                }
                .padding(.horizontal, 24).padding(.bottom, 24)
            }
        }
        .font(.system(size: size)).foregroundStyle(Theme.text).background(Theme.settingsBackground)
        .disabled(saving).interactiveDismissDisabled(changed || saving)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive, action: close).accessibilityIdentifier("workspace.setup-discard")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.setup-keep")
        }
        #if os(macOS)
        .frame(width: 460, height: 340)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible).presentationCornerRadius(24).presentationBackground(Theme.settingsBackground)
        #endif
    }

    private func submit() {
        guard enabled, let name else { return }
        saving = true
        focused = false
        Task {
            defer { saving = false }
            do {
                let saved = checking ? nil : try await client.renameWorkspace(name, reviewed: original)
                let latest = try await client.localSetup()
                guard session.uses(client) else { return }
                if latest.review.name.utf8.elementsEqual(name.utf8), saved == nil || latest.review == saved?.review { close() }
                else {
                    original = latest
                    checking = false
                    issue = "Current setting: \(latest.review.name). Your unsaved value is kept."
                }
            } catch {
                session.accessFailed(error, from: client)
                issue = checking ? "Couldn’t check the result. Try again. The change hasn’t been sent again." :
                    "Save not confirmed. Check the result before making another change."
                checking = true
            }
        }
    }
}
