import SwiftUI

struct WorkspaceConnectorSettings: View {
    private struct Detail: Identifiable {
        let row: WorkspaceClient.Collection.Row
        let domain: String
        let setup: Bool
        var id: String { row.id }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var category: WorkspaceClient.Connector.Category?
    let wide: Bool
    let full: (String) -> Void
    @Environment(\.workspaceStrings) private var ui
    @State private var records: WorkspaceClient.Collection?
    @State private var selected: Detail?
    @State private var handoff: String?
    @State private var query = ""
    @State private var connected = false
    @State private var failed = false
    @State private var retry = 0
    @FocusState private var searching: Bool

    private var eligible: Bool {
        session.uses(client) && session.settingsPresented && session.index?.connectorSettings == true && client.matchesAccessHost(session.host)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !eligible { Text(ui("This item is unavailable.")) }
                else {
                    search
                    if failed {
                        WorkspaceSettingsCard {
                            WorkspaceSettingLink(title: ui("Try Again"), id: "connector-retry",
                                                 detail: ui("Couldn’t load connectors.")) { retry += 1 }
                        }
                    } else if let records {
                        WorkspaceConnectorDirectory(rows: records.rows, query: query, session: session, connected: $connected,
                                                    category: $category, review: true, inSettings: true) { row, setup in
                            guard eligible, let listing = row.connector else { return }
                            searching = false
                            selected = Detail(row: row, domain: listing.domain, setup: setup)
                        }
                    } else { ProgressView(ui("Checking…")).frame(minHeight: 44) }
                    if category == nil {
                        if session.index?.folderSettings == true {
                            WorkspaceSharedFolders(client: client, session: session).padding(.top, 10)
                        }
                        if records?.incomplete == true {
                            Text(ui("Some connectors couldn’t be loaded. Check Advanced services."))
                                .accessibilityIdentifier("workspace.connector-incomplete")
                        }
                        Text(ui("Connections belong to this Host. Saved preferences and chat attachments do not prove account access."))
                            .font(.footnote).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                        WorkspaceSettingsCard {
                            WorkspaceSettingLink(title: ui("Advanced services"), id: "connector-advanced", external: true) {
                                if eligible { full("settings/services?review=advanced") }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, wide ? 24 : 20).padding(.bottom, 24)
        }
        .id(category)
        .sheet(item: $selected, onDismiss: finishDetail) { target in
            WorkspaceConnectorView(item: target.row, domain: target.domain, client: client, session: session,
                                   changed: { retry += 1 }, settingsLink: { path in handoff = path; selected = nil }, reviewing: target.setup)
        }
        .task(id: "\(session.reload):\(session.serviceRevision):\(retry)") {
            guard eligible else { return }
            do {
                let list = try await client.collection(.connectors)
                guard !Task.isCancelled, eligible else { return }
                records = list
                failed = false
            } catch {
                guard !Task.isCancelled, eligible else { return }
                records = nil
                failed = true
                session.accessFailed(error, from: client)
            }
        }
    }

    private func finishDetail() {
        guard let path = handoff else { return }
        handoff = nil
        if eligible { full(path) }
    }

    private var search: some View {
        HStack(spacing: 12) {
            Image("NavSearch").foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            TextField(ui("Search"), text: $query, prompt: Text(ui("Search")).foregroundStyle(Theme.workspaceSecondary))
                .textFieldStyle(.plain).focused($searching).autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .submitLabel(.search).onSubmit { searching = false }
                .onChange(of: query) { _, value in if value.count > 200 { query = String(value.prefix(200)) } }
                .frame(minHeight: 44).contentShape(Rectangle()).onTapGesture { searching = true }
                .accessibilityIdentifier("workspace.connector-search")
            if !query.isEmpty {
                WorkspaceAction(title: ui("Clear search"), icon: "xmark.circle.fill", id: "connector-search-clear", size: 44) {
                    query = ""
                    searching = true
                }
            }
        }
        .padding(.leading, 16).padding(.trailing, query.isEmpty ? 16 : 4)
        .background(Theme.settingsCard, in: Capsule())
        .overlay {
            if searching { Capsule().strokeBorder(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false) }
        }
    }
}

private typealias FolderList = WorkspaceClient.SharedFolders

private extension FolderList.Access {
    func title(_ ui: WorkspaceStrings) -> String { self == .readOnly ? ui("Read only") : ui("Read and edit") }
}

private enum FolderSelection: Identifiable {
    case picker
    case existing(FolderList.Folder, FolderList.Access?)

    var id: String {
        switch self {
        case .picker: "picker"
        case .existing(let folder, let access): "\(folder.id):\(access?.rawValue ?? "stop")"
        }
    }
}

private struct WorkspaceSharedFolders: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(\.workspaceStrings) private var ui
    @State private var list: FolderList?
    @State private var names: [String]?
    @State private var failed = false
    @State private var selection: FolderSelection?
    @State private var retry = 0
    @ScaledMetric(relativeTo: .footnote) private var caption: CGFloat = 13

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(ui("Folders on this computer")).fontWeight(.semibold).accessibilityAddTraits(.isHeader)
            if failed {
                WorkspaceSettingsCard {
                    WorkspaceSettingLink(title: ui("Try Again"), id: "folder-list-retry",
                                         detail: ui("Couldn’t check shared folders.")) { retry += 1 }
                }
            } else if let list {
                Text(ui("All paired devices can use these shares until you stop sharing. File contents may be sent to your selected model."))
                    .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                if list.commands {
                    Text(ui("With editing enabled, paired devices can request commands here. Your command and network rules still apply."))
                    if let names {
                        if !names.isEmpty {
                            let devices = names.formatted(.list(type: .and).locale(ui.formatLocale))
                            Text(ui("Paired devices: \(devices)")).accessibilityIdentifier("workspace.folder-devices")
                        }
                    } else { Text(ui("Couldn’t load the names of paired devices.")) }
                }
                WorkspaceSettingsCard {
                    Button(action: add) {
                        Label(ui("Share a folder"), systemImage: "plus")
                            .foregroundStyle(Theme.workspaceAccent).multilineTextAlignment(.leading)
                            .padding(.horizontal, 18).padding(.vertical, 8)
                            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.folder-add")
                    if list.folders.isEmpty {
                        Theme.settingsDivider
                        Text(ui("No folders shared yet.")).foregroundStyle(Theme.workspaceSecondary)
                            .padding(.horizontal, 18).padding(.vertical, 14).accessibilityIdentifier("workspace.folders-empty")
                    }
                    ForEach(list.folders) { item in
                        Theme.settingsDivider
                        folder(item)
                    }
                }
                .sheet(item: $selection) { target in
                    WorkspaceFolderEditor(client: client, session: session, list: list, target: target) { selection = nil }
                }
            } else { ProgressView(ui("Checking…")).frame(minHeight: 44) }
        }
        .task(id: "\(session.reload):\(retry):\(selection == nil)") {
            guard selection == nil, session.uses(client) else { return }
            do {
                let current = try await client.sharedFolders()
                guard !Task.isCancelled, session.uses(client), selection == nil else { return }
                list = current
                failed = false
                if current.commands { await deviceNames() }
            } catch {
                guard !Task.isCancelled, session.uses(client), selection == nil else { return }
                failed = true
                list = nil
                names = nil
                session.accessFailed(error, from: client)
            }
        }
    }

    private func deviceNames() async {
        do {
            let devices = try await client.deviceList()
            guard !Task.isCancelled, session.uses(client), selection == nil else { return }
            names = devices.devices.filter { $0.kind != .local }.map(\.name)
        } catch {
            guard !Task.isCancelled, session.uses(client), selection == nil else { return }
            names = nil
            session.accessFailed(error, from: client)
        }
    }

    private func add() { selection = .picker }

    private func folder(_ item: FolderList.Folder) -> some View {
        let other: FolderList.Access = item.access == .readOnly ? .readWrite : .readOnly
        let change: () -> Void = { selection = .existing(item, other) }
        let stop: () -> Void = { selection = .existing(item, nil) }
        return Menu {
            Button(other.title(ui), action: change).accessibilityIdentifier("workspace.folder-access.\(other.rawValue)")
            Button(ui("Stop sharing"), role: .destructive, action: stop).accessibilityIdentifier("workspace.folder-stop")
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "folder").font(.system(size: 16)).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: item.name)
                    Text(verbatim: item.display)
                    Text(verbatim: [item.access.title(ui), item.commands ? ui("Can request commands") : nil].compactMap { $0 }.joined(separator: " · "))
                }
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "ellipsis").font(.system(size: 16)).accessibilityHidden(true)
            }
            .padding(.vertical, 12).padding(.horizontal, 18).frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .workspaceValueMenu().accessibilityIdentifier("workspace.folder.\(item.id)")
    }
}

private struct WorkspaceFolderEditor: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let list: FolderList
    let target: FolderSelection
    let dismiss: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var path = "~"
    @State private var location: FolderList.Location?
    @State private var access = FolderList.Access.readOnly
    @State private var confirming = false
    @State private var working = false
    @State private var failed = false
    @State private var uncertain = false
    @State private var checkFailed = false
    @State private var retry = 0
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15

    private var eligible: Bool {
        session.settingsPresented && session.uses(client) && session.index?.folderSettings == true && client.matchesAccessHost(session.host)
    }

    private var directory: String? {
        switch target {
        case .picker: path
        case .existing(let item, let choice): choice == nil ? nil : item.display
        }
    }

    private var change: FolderList.Change? {
        switch target {
        case .picker:
            guard let location, location.path == path, location.shareable, !list.folders.contains(where: { $0.display == path })
            else { return nil }
            return .add(location, access)
        case .existing(let item, nil): return .stop(item)
        case .existing(let item, let access?):
            guard let location, location.path == item.display, location.shareable else { return nil }
            return .edit(item, location, access)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: ui("Shared folders"), closeID: "folder-close", targetSize: 48, close: dismiss)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !eligible { Text(ui("This item is unavailable.")) }
                    else if uncertain {
                        if checkFailed {
                            Text(ui("Couldn’t check the result. Try again. The change hasn’t been sent again."))
                                .accessibilityIdentifier("workspace.folder-check-failed")
                        } else { Text(ui("Save not confirmed. Check the result before making another change.")) }
                        action(ui("Check result"), id: "folder-check", perform: check)
                    } else if failed {
                        Text(verbatim: directory ?? "")
                        Text(ui("Couldn’t open this folder. Check the current list before trying again."))
                        action(ui("Try Again"), id: "folder-retry") { retry += 1 }
                    } else if case .picker = target, !confirming {
                        picker
                    } else if let change { confirmation(change) }
                    else { ProgressView(ui("Checking…")) }
                    if working { ProgressView(ui("Working…")) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 24).padding(.bottom, 24)
            }
            .id(confirming)
        }
        .font(.system(size: size)).foregroundStyle(Theme.text).background(Theme.settingsBackground)
        .disabled(working).interactiveDismissDisabled(working)
        .task(id: "\(retry):\(path)") {
            guard eligible, let directory else { return }
            do {
                let result = try await client.folderLocation(directory, in: list)
                guard !Task.isCancelled, eligible else { return }
                if case .existing = target, !result.shareable { throw WorkspaceClient.Issue.incompatible }
                location = result
                failed = false
            } catch {
                guard !Task.isCancelled, eligible else { return }
                location = nil
                failed = true
                session.accessFailed(error, from: client)
            }
        }
        #if os(macOS)
        .frame(width: 512, height: 496)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible).presentationCornerRadius(24)
        .presentationBackground(Theme.settingsBackground)
        #endif
    }

    @ViewBuilder private var picker: some View {
        HStack(spacing: 8) {
            if let parent = location?.parent {
                WorkspaceAction(title: ui("Back"), icon: "chevron.left", id: "folder-up", size: 48) { open(parent) }
            }
            Text(verbatim: path == "~" ? ui("Home folder") : path).fontWeight(.medium)
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.folder-path")
        }
        if let location, location.path == path {
            WorkspaceSettingsCard {
                if location.folders.isEmpty {
                    Text(ui("No folders inside.")).foregroundStyle(Theme.workspaceSecondary).padding(16)
                }
                LazyVStack(spacing: 0) {
                    ForEach(location.folders) { folder in
                        if folder.id != location.folders.first?.id { Theme.settingsDivider }
                        WorkspaceSettingLink(title: folder.name, id: "folder-entry.\(folder.name)", leadingIcon: "folder") { open(folder.path) }
                    }
                }
            }
            if !location.shareable { Text(ui("Open a subfolder to choose what to share.")) }
            else if change == nil { Text(ui("Already shared. Change its access from the shared folders list.")) }
            else {
                WorkspaceSettingsCard {
                    option(.readOnly)
                    Theme.settingsDivider
                    option(.readWrite)
                }
                action(ui("Share this folder"), id: "folder-review") { confirming = true }
            }
        } else { ProgressView(ui("Checking…")) }
    }

    private func open(_ path: String) {
        location = nil
        access = .readOnly
        self.path = path
    }

    private func option(_ value: FolderList.Access) -> some View {
        let selected = access == value
        return Button { access = value } label: {
            HStack(spacing: 12) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 16)).foregroundStyle(Theme.workspaceAccent).accessibilityHidden(true)
                Text(value.title(ui))
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("workspace.folder-choice.\(value.rawValue)")
    }

    @ViewBuilder private func confirmation(_ change: FolderList.Change) -> some View {
        let item: (String, FolderList.Access?) = switch change {
        case .add(let place, let value): (place.path, value)
        case .edit(let folder, _, let value): (folder.display, value)
        case .stop(let folder): (folder.display, nil)
        }
        Text(verbatim: item.0).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("workspace.folder-confirm-path")
        if let choice = item.1 {
            Text(choice.title(ui)).fontWeight(.semibold).accessibilityIdentifier("workspace.folder-confirm-access")
            Text(ui("All paired devices can use these shares until you stop sharing. File contents may be sent to your selected model."))
            if choice == .readWrite && list.commands {
                Text(ui("With editing enabled, paired devices can request commands here. Your command and network rules still apply."))
            }
        } else { Text(ui("Stop sharing with all paired devices? Files and other shares stay in place.")) }
        action(item.1 == nil ? ui("Stop sharing") : confirming ? ui("Share this folder") : ui("Save"),
               id: "folder-apply", destructive: item.1 == nil) { submit(change) }
        Button(action: cancel) {
            Text(ui("Cancel")).frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.folder-cancel")
    }

    private func action(_ text: String, id: String, destructive: Bool = false, perform: @escaping () -> Void) -> some View {
        Button(role: destructive ? .destructive : nil, action: perform) {
            Text(verbatim: text).fontWeight(.semibold).fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 10).padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 48)
                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule()).contentShape(Capsule())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(id)")
    }

    private func cancel() {
        if confirming { confirming = false } else { dismiss() }
    }

    private func submit(_ change: FolderList.Change) {
        guard !working, !uncertain, eligible else { return }
        working = true
        Task {
            defer { working = false }
            do {
                _ = try await client.changeFolder(change, in: list)
                if eligible { dismiss() }
            } catch {
                guard eligible else { return }
                uncertain = true
                session.accessFailed(error, from: client)
            }
        }
    }

    private func check() {
        guard !working, uncertain, eligible else { return }
        working = true
        Task {
            defer { working = false }
            do {
                _ = try await client.sharedFolders()
                if eligible { dismiss() }
            } catch {
                guard eligible else { return }
                checkFailed = true
                session.accessFailed(error, from: client)
            }
        }
    }
}
