import SwiftUI

struct WorkspaceAccessView: View {
    enum Page: String, Identifiable {
        case devices = "settings/security", permissions = "settings/permissions"
        var id: String { rawValue }
        var title: String { self == .devices ? String(localized: "Devices") : String(localized: "Permissions") }
    }

    private typealias Devices = WorkspaceClient.DeviceList
    private typealias Rules = WorkspaceClient.PermissionInventory
    private typealias Change = WorkspaceClient.PermissionChange
    private enum Confirmation {
        case change(Change, Rules, String)
        case forget(HostRecord.PermissionCheck)
    }
    private enum Request {
        case save(Change, Rules)
        case check(HostRecord.PermissionCheck)
    }
    private enum RuleStatus {
        case idle, waiting(Request), confirmed(Int), noReceipt(UUID), message(String)
    }
    private enum Detail: Hashable {
        case device(String), group(Rules.Category), item(Rules.Category, String)
    }
    private enum Content {
        case loading, failed(String), devices(Devices), permissions(Rules)
    }

    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var content = Content.loading
    @State private var path: [Detail] = []
    @State private var retry = 0
    @State private var confirmation: Confirmation?
    @State private var status = RuleStatus.idle
    private let insets = EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16)

    private var working: Bool {
        if case .waiting = status { return true }
        return false
    }

    private var pending: HostRecord.PermissionCheck? {
        guard app.store.selected?.id == session.host.id else { return nil }
        return app.store.selected?.permissionCheck
    }

    var body: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            HStack(spacing: 8) {
                if !path.isEmpty {
                    WorkspaceAction(title: String(localized: "Back"), icon: "chevron.left", id: "access-back") {
                        withAnimation(reduced ? nil : .default) { _ = path.popLast() }
                    }
                }
                Text(verbatim: title(path.last)).font(.headline).lineLimit(2).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                WorkspaceAction(title: String(localized: "Refresh"), icon: "arrow.clockwise", id: "access-refresh") { retry += 1 }
                Button { dismiss() } label: {
                    Text(String(localized: "Done")).fontWeight(.semibold)
                        .frame(minWidth: 50, minHeight: Theme.buttonHeight).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.access-done")
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
            #endif
            if page == .permissions && session.uses(client) { permissionStatus }
            NavigationStack(path: $path) {
                screen(nil)
                    .navigationDestination(for: Detail.self) { screen($0) }
            }
        }
        #if os(iOS)
        .background(Color(uiColor: .systemGroupedBackground))
        #endif
        .disabled(working)
        .interactiveDismissDisabled(working)
        .alert(confirmationTitle, isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
               presenting: confirmation) { prompt in
            Button(String(localized: "Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.rule-cancel")
            switch prompt {
            case .change(let change, let rules, _):
                Button(String(localized: "Save")) { submit(.save(change, rules)) }.accessibilityIdentifier("workspace.rule-save")
            case .forget(let check):
                Button(String(localized: "Leave unchecked"), role: .destructive) { forget(check) }
                    .accessibilityIdentifier("workspace.rule-forget")
            }
        } message: { prompt in
            switch prompt {
            case .change(_, _, let choice):
                Text(verbatim: choice + "\n\n" + String(localized: "This changes permissions for everyone using \(session.host.name) and clears temporary approvals. Other restrictions still apply."))
            case .forget:
                Text(String(localized: "This device will stop checking the earlier change. It won’t send it again or undo anything. Review the current rules before making another change."))
            }
        }
        .task(id: "\(session.reload):\(retry)") { await load() }
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 540, minHeight: 380, idealHeight: 520)
        #endif
    }

    private func load() async {
        guard !working, session.uses(client) else { return }
        content = .loading
        do {
            let next: Content
            switch page {
            case .devices: next = .devices(try await client.deviceList())
            case .permissions: next = .permissions(try await client.permissionInventory())
            }
            guard !Task.isCancelled, !working, session.uses(client), case .loading = content else { return }
            content = next
        } catch {
            guard !Task.isCancelled, !working, session.uses(client), case .loading = content else { return }
            session.accessFailed(error, from: client)
            content = .failed(error is DecodingError ? WorkspaceClient.Issue.incompatible.localizedDescription : error.localizedDescription)
        }
    }

    private var confirmationTitle: String {
        if case .forget = confirmation { return String(localized: "Leave this change unchecked?") }
        return String(localized: "Change permissions?")
    }

    private var feedback: String? {
        switch status {
        case .confirmed(let revision):
            guard case .permissions(let rules) = content else { return nil }
            return rules.revision == revision ? String(localized: "Permission change confirmed.") :
                String(localized: "Permissions changed again. These are the latest rules.")
        case .noReceipt(let request) where pending?.requestId == request:
            return String(localized: "No confirmation yet. The change hasn’t been sent again.")
        case .message(let text): return text
        default: return nil
        }
    }

    @ViewBuilder private var permissionStatus: some View {
        if case .waiting(let request) = status {
            let label = switch request {
            case .save: String(localized: "Saving permissions…")
            case .check: String(localized: "Checking…")
            }
            ProgressView(label).padding(12).accessibilityIdentifier("workspace.rule-working")
        } else if let pending {
            let mine = client.owns(pending)
            VStack(spacing: 10) {
                Text(mine ? feedback ?? String(localized: "A permission change is unconfirmed. Checking won’t send it again.") :
                        String(localized: "This check belongs to an earlier workspace or sign-in."))
                    .font(.callout).accessibilityIdentifier("workspace.rule-pending")
                if mine {
                    let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 16))
                    layout {
                        Button { submit(.check(pending)) } label: {
                            Text(String(localized: "Check result")).fontWeight(.semibold)
                                .padding(.horizontal, 16).frame(minHeight: 44)
                                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule())
                                .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("workspace.rule-check")
                        if case .noReceipt(let id) = status, id == pending.requestId {
                            Button { confirmation = .forget(pending) } label: {
                                Text(String(localized: "Leave unchecked")).underline().frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("workspace.rule-review")
                        }
                    }.font(.callout).buttonStyle(WorkspacePress())
                }
            }
            .multilineTextAlignment(.center).padding(.horizontal, 16).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        } else if let feedback {
            Text(verbatim: feedback).font(.callout).multilineTextAlignment(.center).padding(.horizontal, 16).padding(.vertical, 8)
                .accessibilityIdentifier("workspace.rule-result")
        }
    }

    private func forget(_ check: HostRecord.PermissionCheck) {
        guard session.uses(client), client.owns(check), pending == check,
              case .noReceipt(let id) = status, id == check.requestId else { return }
        do {
            try app.store.replacePermissionCheck(check, with: nil, for: session.host)
            status = .message(String(localized: "The earlier change is still unconfirmed. Review the current rules."))
            retry += 1
        } catch { status = .message(String(localized: "Couldn’t update the saved check on this device.")) }
    }

    private func submit(_ request: Request) {
        guard !working, session.uses(client) else { return }
        status = .waiting(request)
        Task {
            defer { if working { status = .idle } }
            do {
                guard session.uses(client) else { return }
                let result: WorkspaceClient.PermissionResult
                switch request {
                case .save(let change, let reviewed):
                    result = try await client.changePermission(change, reviewed: reviewed, host: session.host, store: app.store)
                case .check(let check):
                    guard pending == check else { return }
                    result = try await client.checkPermission(host: session.host, store: app.store)
                }
                guard session.uses(client) else { return }
                content = .permissions(result.rules)
                switch result.outcome {
                case .committed: status = .confirmed(result.rules.revision)
                case .superseded: status = .message(String(localized: "Permissions changed again. These are the latest rules."))
                case .unconfirmed:
                    if case .check(let check) = request { status = .noReceipt(check.requestId) }
                }
            } catch {
                guard session.uses(client) else { return }
                session.accessFailed(error, from: client)
                let code = (error as? ComputerAPI.Failure)?.status
                if pending != nil {
                    if error is CocoaError {
                        status = .message(String(localized: "Couldn’t update the saved check on this device."))
                    } else if case .check = request {
                        status = .message(String(localized: "Couldn’t check the result. Try again. The change hasn’t been sent again."))
                    } else { status = .idle }
                } else if code == 409 {
                    status = .message(String(localized: "Permissions changed. Review the latest rules before saving again."))
                } else if code == 400 || code == 403 {
                    status = .message(String(localized: "This change isn’t available here. Review permissions in the full workspace."))
                } else if error is CocoaError {
                    status = .message(String(localized: "Couldn’t save the check on this device. No change was sent."))
                } else {
                    status = .message(error.localizedDescription)
                }
                retry += 1
            }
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
                    .listRowInsets(insets)
                }
            }
        }
        .formStyle(.grouped)
        #if os(iOS)
        .toolbar(.hidden, for: .navigationBar)
        #else
        .navigationTitle(title(detail))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { retry += 1 } label: { Label(String(localized: "Refresh"), systemImage: "arrow.clockwise") }
                    .accessibilityIdentifier("workspace.access-refresh")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(String(localized: "Done")) { dismiss() }.accessibilityIdentifier("workspace.access-done")
            }
        }
        #endif
    }

    private func title(_ detail: Detail?) -> String {
        switch detail {
        case .device: String(localized: "Device")
        case .group(.protocols): String(localized: "Protocols")
        case .group(let category): category.title
        case .item(let category, let id):
            if session.uses(client), case .permissions(let rules) = content, let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) {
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
                if let note { Text(verbatim: note).font(.callout).foregroundStyle(Theme.secondaryText) }
            }
            if let value {
                if !stacked { Spacer(minLength: 0) }
                Text(verbatim: value).foregroundStyle(Theme.secondaryText)
                    .multilineTextAlignment(stacked ? .leading : .trailing)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .listRowInsets(insets)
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
                        Text(String(localized: "This computer runs the Host and can’t be removed.")).foregroundStyle(Theme.secondaryText)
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
                    .listRowInsets(insets)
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
                if let item = items.first { actions(item, in: rules, category: category) }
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
                        .listRowInsets(insets)
                    }
                }
            }
        case .item(let category, let id):
            if let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) { actions(item, in: rules, category: category) }
            else { missing }
        default:
            Section {
                defaultRule(.connectors, title: String(localized: "Connector defaults"), current: rules.defaults.connectors, in: rules)
                defaultRule(.web, title: String(localized: "Web access defaults"), current: rules.defaults.web, in: rules)
            } footer: {
                Text(rules.advancedOverrides ? String(localized: "Specific and advanced rules also apply.") :
                        String(localized: "Specific rules still apply. Connecting an app doesn’t grant permission to use it."))
            }
            Section(String(localized: "Manage permissions")) {
                ForEach(rules.groups) { group in
                    NavigationLink(value: Detail.group(group.id)) { row(group.id.title, value: group.count.formatted()) }
                        .accessibilityIdentifier("workspace.permission-group.\(group.id.rawValue)")
                        .listRowInsets(insets)
                }
            }
        }
    }

    @ViewBuilder private func ruleMenu<Options: View, Label: View>(_ enabled: Bool, id: String,
                                                                 @ViewBuilder options: () -> Options, @ViewBuilder label: () -> Label) -> some View {
        if enabled && pending == nil && client.matchesAccessHost(session.host) {
            Menu {
                options()
            } label: {
                HStack(spacing: 8) {
                    label()
                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, minHeight: 44).padding(insets)
                .contentShape(Rectangle()).foregroundStyle(Theme.text)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).menuOrder(.fixed)
            .accessibilityIdentifier(id).listRowInsets(EdgeInsets())
        } else { label().accessibilityIdentifier(id) }
    }

    private func defaultRule(_ target: Change.Target, title: String, current: Rules.Defaults.Rule, in rules: Rules) -> some View {
        ruleMenu(rules.nativeEdit != nil, id: "workspace.default.\(target.rawValue)") {
            ForEach(Rules.Defaults.Rule.allCases, id: \.self) { value in
                Button {
                    confirmation = .change(.defaults(target, value), rules, title + ": " + value.title)
                } label: {
                    if value == current { Label(value.title, systemImage: "checkmark") }
                    else { Text(value.title) }
                }
                .disabled(value == current).accessibilityIdentifier("workspace.rule-option.\(value.rawValue)")
            }
        } label: { row(title, note: current.title) }
    }

    @ViewBuilder private func actions(_ item: Rules.Item, in rules: Rules, category: Rules.Category) -> some View {
        if let actions = item.actions, item.available, !actions.isEmpty {
            ForEach(Rules.Action.Kind.allCases, id: \.self) { kind in
                let rows = actions.filter { $0.group == kind }
                if !rows.isEmpty {
                    Section(kind.title) {
                        ForEach(rows) { action in
                            let offered = action.available && action.scope != "restriction" && rules.nativeEdit?.actions.contains(action.id) == true
                            ruleMenu(offered, id: "workspace.permission.\(action.id)") {
                                ForEach(Rules.Action.Policy.allCases, id: \.self) { value in
                                    Button {
                                        let name = category == .coding || category == .conversations ? category.title : item.title(in: category)
                                        confirmation = .change(.action(action.id, value), rules, name + " · " + action.title + ": " + value.title)
                                    } label: {
                                        if value == action.policy { Label(value.title, systemImage: "checkmark") }
                                        else { Text(value.title) }
                                    }
                                    .disabled(value == action.policy).accessibilityIdentifier("workspace.rule-option.\(value.rawValue)")
                                }
                            } label: { row(action.title, value: action.status, note: action.note) }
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

private extension WorkspaceClient.PermissionInventory.Action.Policy {
    var title: String {
        switch self {
        case .allow: return String(localized: "Allow")
        case .ask: return String(localized: "Ask")
        case .block: return String(localized: "Deny")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Action {
    var title: String { Bundle.main.localizedString(forKey: label, value: label, table: nil) }
    var status: String {
        if !available && !id.hasPrefix("ox.computer.app:") { return String(localized: "Unavailable") }
        return effective.title
    }
    var note: String? {
        if !available && id.hasPrefix("ox.computer.app:") { return String(localized: "Set on the computer itself.") }
        if scope == "restriction" { return String(localized: "Restricted by another permission") }
        return policy != nil ? String(localized: "Custom") : nil
    }
}
