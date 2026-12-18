import SwiftUI

struct WorkspaceAccessView: View {
    enum Page: String, Identifiable {
        case devices = "settings/security", permissions = "settings/permissions"
        var id: String { rawValue }
        var title: String { self == .devices ? String(localized: "Devices") : String(localized: "Permissions") }
    }

    private typealias Devices = WorkspaceClient.DeviceList
    private typealias Rules = WorkspaceClient.PermissionInventory
    private enum Detail: Hashable {
        case device(String), group(Rules.Category), item(Rules.Category, String)
    }
    private enum Content {
        case loading, failed(String), devices(Devices), permissions(Rules)
    }

    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var content = Content.loading
    @State private var retry = 0

    var body: some View {
        NavigationStack {
            screen(nil)
                .navigationDestination(for: Detail.self) { screen($0) }
        }
        .task(id: "\(session.reload):\(retry)") { await load() }
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 540, minHeight: 380, idealHeight: 520)
        #endif
    }

    private func load() async {
        guard session.uses(client) else { return }
        content = .loading
        do {
            let next: Content
            switch page {
            case .devices: next = .devices(try await client.deviceList())
            case .permissions: next = .permissions(try await client.permissionInventory())
            }
            guard !Task.isCancelled, session.uses(client) else { return }
            content = next
        } catch {
            guard !Task.isCancelled else { return }
            content = .failed(error is DecodingError ? WorkspaceClient.Issue.incompatible.localizedDescription : error.localizedDescription)
        }
    }

    private func screen(_ detail: Detail?) -> some View {
        Form {
            if !session.uses(client) {
                Text(verbatim: WorkspaceClient.Issue.replaced.localizedDescription)
            } else {
                switch content {
                case .loading: ProgressView().accessibilityIdentifier("workspace.access-loading")
                case .failed(let reason):
                    Section {
                        Text(verbatim: reason).accessibilityIdentifier("workspace.access-error")
                        Button(String(localized: "Try Again")) { retry += 1 }
                            .accessibilityIdentifier("workspace.access-retry")
                    }
                case .devices(let list): devices(list, detail: detail)
                case .permissions(let rules): permissions(rules, detail: detail)
                }
                Section {
                    Button {
                        dismiss()
                        session.openFull(page.rawValue)
                    } label: {
                        Label(page == .devices ? String(localized: "Manage devices in full workspace") :
                                String(localized: "Manage permissions in full workspace"), systemImage: "arrow.up.forward")
                            .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("workspace.access-manage")
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(title(detail))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { retry += 1 } label: { Label(String(localized: "Refresh"), systemImage: "arrow.clockwise") }
                    .accessibilityIdentifier("workspace.access-refresh")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "Done")) { dismiss() }.accessibilityIdentifier("workspace.access-done")
            }
        }
    }

    private func title(_ detail: Detail?) -> String {
        switch detail {
        case .device: String(localized: "Device")
        case .group(let category): category.title
        case .item(let category, let id):
            if case .permissions(let rules) = content, let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) {
                item.title(in: category)
            } else { category.title }
        case nil: page.title
        }
    }

    private func row(_ title: String, value: String? = nil, note: String? = nil) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: title)
                if let note { Text(verbatim: note).font(.callout).foregroundStyle(.secondary) }
            }
            if let value {
                if !stacked { Spacer(minLength: 0) }
                Text(verbatim: value).foregroundStyle(.secondary)
                    .multilineTextAlignment(stacked ? .leading : .trailing)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var missing: some View {
        Text(String(localized: "This entry is no longer available. Go back to see the latest list."))
            .accessibilityIdentifier("workspace.access-missing")
    }

    @ViewBuilder private func devices(_ list: Devices, detail: Detail?) -> some View {
        if case .device(let id) = detail {
            if let item = list.devices.first(where: { $0.id == id }) {
                Section {
                    row(item.title, note: item.id == list.current ? String(localized: "This device") : nil)
                    if item.kind == .local {
                        row(String(localized: "Host status"), value: String(localized: "Running"))
                        Text(String(localized: "This computer runs the Host and can’t be removed.")).foregroundStyle(.secondary)
                    } else {
                        row(String(localized: "Last seen"), value: item.lastActivity)
                        row("OS", value: String(localized: "Not reported by this client"))
                    }
                }
            } else { missing }
        } else {
            Section(String(localized: "Phones & computers")) {
                ForEach(list.devices) { item in
                    NavigationLink(value: Detail.device(item.id)) {
                        HStack(spacing: 12) {
                            Image(systemName: item.kind == .local ? "desktopcomputer" : "laptopcomputer.and.iphone")
                                .foregroundStyle(.secondary).accessibilityHidden(true)
                            row(item.title, value: item.id == list.current ? String(localized: "This device") : item.lastActivity)
                        }
                    }
                    .accessibilityIdentifier("workspace.device.\(item.id)")
                }
            }
        }
    }

    @ViewBuilder private func permissions(_ rules: Rules, detail: Detail?) -> some View {
        switch detail {
        case .group(let category):
            let items = rules.objects[category.rawValue] ?? []
            if !rules.groups.contains(where: { $0.id == category }) { missing }
            else if items.isEmpty { Text(String(localized: "Nothing here yet")) }
            else if category == .coding || category == .conversations {
                if let item = items.first { actions(item) }
            } else if category == .protocols {
                Section {
                    ForEach(items) { item in
                        row(item.title(in: category), value: item.available ? (item.enabled == true ? String(localized: "On") : String(localized: "Off")) :
                              String(localized: "Unavailable"))
                            .accessibilityIdentifier("workspace.protocol.\(item.id)")
                    }
                } footer: {
                    Text(String(localized: "On lets the assistant ask for approval for each connection. Off blocks it."))
                }
            } else {
                Section {
                    ForEach(items) { item in
                        NavigationLink(value: Detail.item(category, item.id)) {
                            row(item.title(in: category), note: !item.available ? String(localized: "Unavailable") :
                                    item.custom == true ? String(localized: "Custom permissions") : nil)
                        }
                        .accessibilityIdentifier("workspace.permission-item.\(item.id)")
                    }
                }
            }
        case .item(let category, let id):
            if let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) { actions(item) }
            else { missing }
        default:
            Section {
                row(String(localized: "Connector defaults"), value: rules.defaults.connectors.title)
                row(String(localized: "Web access defaults"), value: rules.defaults.web.title)
            } footer: {
                Text(rules.advancedOverrides ? String(localized: "Specific and advanced rules also apply.") :
                        String(localized: "Specific rules still apply. Connecting an app doesn’t grant permission to use it."))
            }
            Section(String(localized: "Manage permissions")) {
                ForEach(rules.groups) { group in
                    NavigationLink(value: Detail.group(group.id)) { row(group.id.title, value: group.count.formatted()) }
                        .accessibilityIdentifier("workspace.permission-group.\(group.id.rawValue)")
                }
            }
        }
    }

    @ViewBuilder private func actions(_ item: Rules.Item) -> some View {
        if let actions = item.actions, item.available, !actions.isEmpty {
            ForEach(Rules.Action.Kind.allCases, id: \.self) { kind in
                let rows = actions.filter { $0.group == kind }
                if !rows.isEmpty {
                    Section(kind.title) {
                        ForEach(rows) { action in
                            row(action.title, value: action.status, note: action.note)
                                .accessibilityIdentifier("workspace.permission.\(action.id)")
                        }
                    }
                }
            }
        } else { Text(String(localized: "This item is unavailable.")) }
    }
}

private extension WorkspaceClient.DeviceList.Device {
    var title: String {
        guard kind == .local else { return name }
        return name.contains("Mac") ? String(localized: "This Mac (Host)") : String(localized: "This computer (Host)")
    }
    var lastActivity: String {
        if kind == .local { return String(localized: "Running") }
        return lastSeen?.formatted(.relative(presentation: .named)) ?? String(localized: "Never")
    }
}

private extension WorkspaceClient.PermissionInventory.Category {
    var title: String {
        switch self {
        case .connectors: String(localized: "Connectors")
        case .websites: String(localized: "Websites")
        case .spaces: String(localized: "Spaces")
        case .scheduledTasks: String(localized: "Scheduled tasks")
        case .protocols: String(localized: "Direct network protocols")
        case .computer: String(localized: "Computer")
        case .coding: String(localized: "Coding")
        case .conversations: String(localized: "Past chats")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Defaults.Rule {
    var title: String { self == .ask ? String(localized: "Always ask") : String(localized: "Ask for some actions") }
}

private extension WorkspaceClient.PermissionInventory.Item {
    func title(in category: WorkspaceClient.PermissionInventory.Category) -> String {
        if category == .connectors && id == "@browser" { return String(localized: "Browser") }
        if category == .computer && id == "@computer" { return String(localized: "Steps on the computer") }
        if category == .protocols { return Bundle.main.localizedString(forKey: name, value: name, table: nil) }
        return name
    }
}

private extension WorkspaceClient.PermissionInventory.Action.Kind {
    var title: String {
        switch self {
        case .read: String(localized: "Read permissions")
        case .write: String(localized: "Write and delete permissions")
        case .background: String(localized: "Background actions")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Action {
    var title: String { Bundle.main.localizedString(forKey: label, value: label, table: nil) }
    var status: String {
        if !available && !id.hasPrefix("ox.computer.app:") { return String(localized: "Unavailable") }
        switch effective {
        case .allow: return String(localized: "Allow")
        case .ask: return String(localized: "Ask")
        case .block: return String(localized: "Deny")
        }
    }
    var note: String? {
        if !available && id.hasPrefix("ox.computer.app:") { return String(localized: "Set on the computer itself.") }
        if scope == "restriction" { return String(localized: "Restricted by another permission") }
        return policy != nil ? String(localized: "Custom") : nil
    }
}
