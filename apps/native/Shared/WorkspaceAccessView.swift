import SwiftUI

struct WorkspaceAccessView: View {
    @Environment(\.workspaceStrings) private var ui
    enum Page: String, Identifiable {
        case devices = "settings/security", permissions = "settings/permissions"
        var id: String { rawValue }
        func title(_ ui: WorkspaceStrings) -> String { self == .devices ? ui("Devices") : ui("Permissions") }
    }

    struct Panel {
        let wide: Bool
        let saving: Binding<Bool>
        let back, close: () -> Void
        let full: (String) -> Void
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
    var browserSaving: Binding<Bool>?
    var panel: Panel?
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduced
    @ScaledMetric(relativeTo: .caption) private var caption: CGFloat = 12
    @State private var content = Content.loading
    @State private var path: [Detail] = []
    @State private var retry = 0
    @State private var confirmation: Confirmation?
    @State private var status = RuleStatus.idle
    private var saving: Binding<Bool>? { panel?.saving ?? browserSaving }
    private var eligible: Bool {
        session.uses(client) && (panel == nil || phase == .active && session.settingsPresented &&
            session.index?.accessPanels == true && client.matchesAccessHost(session.host))
    }
    private var insets: EdgeInsets {
        saving == nil ? EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16) :
            EdgeInsets(top: 8, leading: 18, bottom: 8, trailing: 18)
    }

    private var working: Bool {
        if case .waiting = status { return true }
        return false
    }

    private var pending: HostRecord.PermissionCheck? {
        guard app.store.selected?.id == session.host.id else { return nil }
        return app.store.selected?.permissionCheck
    }

    private var navigation: some View {
        VStack(spacing: 0) {
            #if os(iOS)
            HStack(spacing: 8) {
                if !path.isEmpty {
                    WorkspaceAction(title: ui("Back"), icon: "chevron.left", id: "access-back") {
                        withAnimation(reduced ? nil : .default) { _ = path.popLast() }
                    }
                }
                Text(verbatim: title(path.last)).font(.headline).lineLimit(2).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                WorkspaceAction(title: ui("Refresh"), icon: "arrow.clockwise", id: "access-refresh") { retry += 1 }
                Button { dismiss() } label: {
                    Text(ui("Done")).fontWeight(.semibold)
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
        #else
        .frame(minWidth: 480, idealWidth: 540, minHeight: 380, idealHeight: 520)
        #endif
        .interactiveDismissDisabled(working)
    }

    var body: some View {
        Group {
            if let panel { settings(panel) }
            else if browserSaving != nil { browserRules }
            else { navigation }
        }
        .disabled(working)
        .alert(confirmationTitle, isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
               presenting: confirmation) { prompt in
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.rule-cancel")
            switch prompt {
            case .change(let change, let rules, _):
                Button(ui("Save")) { submit(.save(change, rules)) }.accessibilityIdentifier("workspace.rule-save")
            case .forget(let check):
                Button(ui("Leave unchecked"), role: .destructive) { forget(check) }
                    .accessibilityIdentifier("workspace.rule-forget")
            }
        } message: { prompt in
            switch prompt {
            case .change(_, _, let choice):
                Text(verbatim: choice + "\n\n" + ui("This changes permissions for everyone using \(session.host.name) and clears temporary approvals. Other restrictions still apply."))
            case .forget:
                Text(ui("This device will stop checking the earlier change. It won’t send it again or undo anything. Review the current rules before making another change."))
            }
        }
        .task(id: "\(session.reload):\(retry):\(eligible)") { await load() }
    }

    private func settings(_ panel: Panel) -> some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: eligible ? title(path.last) : page.title(ui), wide: panel.wide,
                back: !path.isEmpty || !panel.wide ? {
                    if path.isEmpty { panel.back() } else { path.removeLast() }
                } : nil, close: panel.close)
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if !eligible { Text(ui("This item is unavailable.")) }
                    else {
                        if page == .permissions && (working || pending != nil || feedback != nil) {
                            permissionStatus.frame(maxWidth: .infinity).fixedSize(horizontal: false, vertical: true)
                        }
                        switch content {
                        case .loading:
                            ProgressView(ui("Checking…")).frame(minHeight: 44).accessibilityIdentifier("workspace.access-loading")
                        case .failed:
                            WorkspaceSettingsCard {
                                WorkspaceSettingLink(title: ui("Try Again"), id: "access-retry", leadingIcon: "arrow.clockwise",
                                    detail: page == .permissions ? ui("Couldn’t load permissions. Check the connection and try again.") :
                                        ui("Couldn’t load devices. Check the connection and try again.")) { retry += 1 }
                            }
                        case .devices(let list):
                            devicePanel(list)
                            management(panel)
                        case .permissions(let rules):
                            permissions(rules, detail: path.last)
                            management(panel)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, panel.wide ? 24 : 20).padding(.bottom, 24)
            }
            .id(path.last)
            .id(pending?.requestId)
            .id(feedback)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func management(_ panel: Panel) -> some View {
        WorkspaceSettingsCard {
            if page == .devices {
                if case .device(let id) = path.last {
                    if case .devices(let list) = content, list.devices.contains(where: { $0.id == id }),
                       id == "local-host" || UUID(uuidString: id) != nil {
                        WorkspaceSettingLink(title: ui("Device details in full workspace"), id: "device-manage", external: true) {
                            panel.full(page.rawValue + "?review=device&id=" + id)
                        }
                        Theme.settingsDivider
                    }
                } else {
                    WorkspaceSettingLink(title: ui("Pair a new device"), id: "device-pair", external: true) {
                        panel.full(page.rawValue + "?review=pair")
                    }
                    Theme.settingsDivider
                    WorkspaceSettingLink(title: ui("Manage devices in full workspace"), id: "access-manage", external: true) {
                        panel.full(page.rawValue)
                    }
                    Theme.settingsDivider
                }
            } else if pending == nil {
                switch path.last {
                case .group(let category), .item(let category, _):
                    WorkspaceSettingLink(title: ui("Manage \(category.title(ui)) in full workspace"), id: "access-manage", external: true) {
                        panel.full(page.rawValue + "?review=" + category.rawValue)
                    }
                default:
                    WorkspaceSettingLink(title: ui("Advanced action permissions"), id: "permission-advanced", external: true,
                                         detail: ui("Rules for individual actions")) {
                        panel.full(page.rawValue + "?review=advanced")
                    }
                    Theme.settingsDivider
                    WorkspaceSettingLink(title: ui("Manage permissions in full workspace"), id: "access-manage", external: true) {
                        panel.full(page.rawValue)
                    }
                }
                Theme.settingsDivider
            }
            WorkspaceSettingLink(title: ui("Refresh"), id: "access-refresh", leadingIcon: "arrow.clockwise") { retry += 1 }
        }
    }

    @ViewBuilder private var browserRules: some View {
        if session.uses(client) {
            permissionStatus
            switch content {
            case .loading:
                ProgressView(ui("Checking…")).frame(minHeight: 44)
            case .failed(let reason):
                WorkspaceSettingsCard {
                    WorkspaceSettingLink(title: ui("Try Again"), id: "browser-access-retry", detail: reason) { retry += 1 }
                }
            case .permissions(let rules):
                if let browser = rules.objects["connectors"]?.first(where: { $0.id == "@browser" }) {
                    actions(browser, in: rules, category: .connectors)
                } else { missing }
            case .devices: missing
            }
        }
    }

    private func load() async {
        guard !working, eligible else { return }
        content = .loading
        do {
            let next: Content
            switch page {
            case .devices: next = .devices(try await client.deviceList())
            case .permissions: next = .permissions(try await client.permissionInventory())
            }
            guard !Task.isCancelled, !working, eligible, case .loading = content else { return }
            content = next
        } catch {
            guard !Task.isCancelled, !working, eligible, case .loading = content else { return }
            session.accessFailed(error, from: client)
            content = .failed(error is DecodingError ? ui.error(WorkspaceClient.Issue.incompatible) : ui.error(error))
        }
    }

    private var confirmationTitle: String {
        if case .forget = confirmation { return ui("Leave this change unchecked?") }
        return ui("Save this rule?")
    }

    private var feedback: String? {
        switch status {
        case .confirmed(let revision):
            guard case .permissions(let rules) = content else { return nil }
            return rules.revision == revision ? ui("Permission change confirmed.") :
                ui("Permissions changed again.")
        case .noReceipt(let request) where pending?.requestId == request:
            return ui("No confirmation yet. The change hasn’t been sent again.")
        case .message(let text): return text
        default: return nil
        }
    }

    @ViewBuilder private var permissionStatus: some View {
        if case .waiting(let request) = status {
            let label = switch request {
            case .save: ui("Saving permissions…")
            case .check: ui("Checking…")
            }
            ProgressView(label).padding(12).accessibilityIdentifier("workspace.rule-working")
        } else if let pending {
            let mine = client.owns(pending)
            VStack(spacing: 10) {
                Text(mine ? feedback ?? ui("A permission change is unconfirmed. Checking won’t send it again.") :
                        ui("This check belongs to an earlier workspace or sign-in."))
                    .font(.callout).accessibilityIdentifier("workspace.rule-pending")
                if mine {
                    let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 16))
                    layout {
                        Button { submit(.check(pending)) } label: {
                            Text(ui("Check result")).fontWeight(.semibold)
                                .padding(.horizontal, 16).frame(minHeight: panel == nil ? 44 : 48)
                                .foregroundStyle(Color.workspaceBackground).background(Theme.text, in: Capsule())
                                .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("workspace.rule-check")
                        if case .noReceipt(let id) = status, id == pending.requestId {
                            Button { confirmation = .forget(pending) } label: {
                                Text(ui("Leave unchecked")).underline().frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("workspace.rule-review")
                        }
                    }.font(.callout).buttonStyle(WorkspacePress())
                }
            }
            .multilineTextAlignment(.center).padding(.horizontal, 16).padding(.bottom, panel == nil ? 0 : 12)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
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
            status = .message(ui("The earlier change is still unconfirmed. Review the current rules."))
            retry += 1
        } catch { status = .message(ui("Couldn’t update the saved check on this device.")) }
    }

    private func submit(_ request: Request) {
        guard !working, eligible, saving?.wrappedValue != true else { return }
        saving?.wrappedValue = true
        status = .waiting(request)
        Task {
            defer {
                saving?.wrappedValue = false
                if working { status = .idle }
            }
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
                case .superseded: status = .message(ui("Permissions changed again."))
                case .unconfirmed:
                    if case .check(let check) = request { status = .noReceipt(check.requestId) }
                }
            } catch {
                guard session.uses(client) else { return }
                session.accessFailed(error, from: client)
                let code = (error as? ComputerAPI.Failure)?.status
                if pending != nil {
                    if error is CocoaError {
                        status = .message(ui("Couldn’t update the saved check on this device."))
                    } else if case .check = request {
                        status = .message(ui("Couldn’t check the result. Try again. The change hasn’t been sent again."))
                    } else { status = .idle }
                } else if code == 409 {
                    status = .message(ui("Permissions changed. Review the latest rules before saving again."))
                } else if code == 400 || code == 403 {
                    status = .message(ui("This change isn’t available here. Review permissions in the full workspace."))
                } else if error is CocoaError {
                    status = .message(ui("Couldn’t save the check on this device. No change was sent."))
                } else {
                    status = .message(ui.error(error))
                }
                retry += 1
            }
        }
    }

    private func screen(_ detail: Detail?) -> some View {
        Form {
            if !session.uses(client) {
                Text(verbatim: ui.error(WorkspaceClient.Issue.replaced))
            } else {
                switch content {
                case .loading: ProgressView().accessibilityIdentifier("workspace.access-loading")
                case .failed(let reason):
                    Section {
                        Text(verbatim: reason).accessibilityIdentifier("workspace.access-error")
                        Button(ui("Try Again")) { retry += 1 }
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
                        Label(page == .devices ? ui("Manage devices in full workspace") :
                                ui("Manage permissions in full workspace"), systemImage: "arrow.up.forward")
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
                Button { retry += 1 } label: { Label(ui("Refresh"), systemImage: "arrow.clockwise") }
                    .accessibilityIdentifier("workspace.access-refresh")
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(ui("Done")) { dismiss() }.accessibilityIdentifier("workspace.access-done")
            }
        }
        #endif
    }

    private func title(_ detail: Detail?) -> String {
        switch detail {
        case .device: ui("Device")
        case .group(.protocols): ui("Protocols")
        case .group(let category): category.title(ui)
        case .item(let category, let id):
            if session.uses(client), case .permissions(let rules) = content, let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) {
                item.title(in: category, ui: ui)
            } else { category.title(ui) }
        case nil: page.title(ui)
        }
    }

    private func row(_ title: String, value: String? = nil, note: String? = nil) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: title)
                if let note {
                    Text(verbatim: note).font(.callout)
                        .foregroundStyle(saving == nil ? Theme.secondaryText : Theme.workspaceSecondary)
                }
            }
            if let value {
                if !stacked { Spacer(minLength: 0) }
                Text(verbatim: value).foregroundStyle(saving == nil ? Theme.secondaryText : Theme.text)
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
        Text(ui("This entry is no longer available. Go back to see the latest list."))
            .accessibilityIdentifier("workspace.access-missing")
    }

    @ViewBuilder private func devicePanel(_ list: Devices) -> some View {
        if case .device(let id) = path.last {
            if let item = list.devices.first(where: { $0.id == id }) {
                WorkspaceSettingsCard {
                    row(item.kind == .local ? item.title(ui) : list.displayName(item), note: item.id == list.current ? ui("This device") : nil)
                        .padding(insets).privacySensitive()
                    Theme.settingsDivider
                    if item.kind == .local {
                        row(ui("Host status"), value: ui("Running"), note: ui("This computer runs the Host and can’t be removed."))
                            .padding(insets).accessibilityIdentifier("workspace.device-host-status")
                    } else {
                        row(ui("Last seen"), value: item.lastActivity(ui)).padding(insets)
                        Theme.settingsDivider
                        row("OS", value: ui("Not reported by this client")).padding(insets).accessibilityIdentifier("workspace.device-os")
                    }
                }
            } else { missing }
        } else {
            if let current = list.devices.first(where: { $0.id == list.current }) {
                WorkspaceBrowserGroup(title: ui("This device"), titleInset: 0) { deviceLink(current, in: list) }
            }
            let others = list.devices.filter { $0.id != list.current }
            if !others.isEmpty {
                WorkspaceBrowserGroup(title: ui("Phones & computers"), titleInset: 0) {
                    ForEach(others) { item in
                        if item.id != others.first?.id { Theme.settingsDivider }
                        deviceLink(item, in: list)
                    }
                }
            }
            Text(ui("Removing a device only signs it out. Your Host and files aren’t affected."))
                .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func deviceLink(_ item: Devices.Device, in list: Devices) -> some View {
        let local = item.kind == .local
        return Button { path.append(.device(item.id)) } label: {
            HStack(spacing: 12) {
                if !typeSize.isAccessibilitySize {
                    Image(systemName: local ? "desktopcomputer" : "laptopcomputer.and.iphone")
                        .font(.system(size: 16)).foregroundStyle(Theme.workspaceSecondary)
                        .frame(width: 36, height: 36).background(Theme.settingsBackground, in: RoundedRectangle(cornerRadius: 10))
                        .accessibilityHidden(true)
                }
                choiceLabel(local ? item.title(ui) : list.displayName(item), detail: item.lastActivity(ui))
                Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            }
            .padding(.horizontal, 18).padding(.vertical, 14).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).privacySensitive()
        .accessibilityIdentifier("workspace.device.\(item.id)")
    }

    @ViewBuilder private func devices(_ list: Devices, detail: Detail?) -> some View {
        if case .device(let id) = detail {
            if let item = list.devices.first(where: { $0.id == id }) {
                Section {
                    row(item.title(ui), note: item.id == list.current ? ui("This device") : nil)
                    if item.kind == .local {
                        row(ui("Host status"), value: ui("Running"))
                        Text(ui("This computer runs the Host and can’t be removed.")).foregroundStyle(Theme.secondaryText)
                    } else {
                        row(ui("Last seen"), value: item.lastActivity(ui))
                        row("OS", value: ui("Not reported by this client"))
                    }
                }
            } else { missing }
        } else {
            Section(ui("Phones & computers")) {
                ForEach(list.devices) { item in
                    NavigationLink(value: Detail.device(item.id)) {
                        HStack(spacing: 12) {
                            Image(systemName: item.kind == .local ? "desktopcomputer" : "laptopcomputer.and.iphone")
                                .foregroundStyle(.secondary).accessibilityHidden(true)
                            row(item.title(ui), value: item.id == list.current ? ui("This device") : item.lastActivity(ui))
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
            else if items.isEmpty { Text(ui("Nothing here yet")) }
            else if category == .coding || category == .conversations {
                if let item = items.first { actions(item, in: rules, category: category) }
            } else if category == .protocols && panel != nil {
                WorkspaceSettingsCard {
                    ForEach(items) { item in
                        if item.id != items.first?.id { Theme.settingsDivider }
                        protocolStatus(item).padding(insets)
                    }
                }
                Text(ui("On lets the assistant ask for approval for each connection. Off blocks it."))
                    .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            } else if category == .protocols {
                Section {
                    ForEach(items) { item in protocolStatus(item) }
                } footer: {
                    Text(ui("On lets the assistant ask for approval for each connection. Off blocks it."))
                }
            } else if panel != nil {
                LazyVStack(spacing: 0) {
                    ForEach(items) { item in
                        if item.id != items.first?.id { Theme.settingsDivider }
                        WorkspaceSettingLink(title: item.title(in: category, ui: ui), id: "permission-item.\(item.id)",
                                             detail: !item.available ? ui("Unavailable") : item.custom == true ? ui("Custom permissions") : nil) {
                            path.append(.item(category, item.id))
                        }
                    }
                }
                .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16))
            } else {
                Section {
                    ForEach(items) { item in
                        NavigationLink(value: Detail.item(category, item.id)) {
                            row(item.title(in: category, ui: ui), note: !item.available ? ui("Unavailable") :
                                    item.custom == true ? ui("Custom permissions") : nil)
                        }
                        .accessibilityIdentifier("workspace.permission-item.\(item.id)")
                        .listRowInsets(insets)
                    }
                }
            }
        case .item(let category, let id):
            if let item = rules.objects[category.rawValue]?.first(where: { $0.id == id }) { actions(item, in: rules, category: category) }
            else { missing }
        case nil where panel != nil:
            choices(.connectors, title: ui("Connector defaults"), current: rules.defaults.connectors, in: rules)
            choices(.web, title: ui("Web access defaults"), current: rules.defaults.web, in: rules)
            WorkspaceBrowserGroup(title: ui("Manage permissions"), titleInset: 0) {
                ForEach(rules.groups) { group in
                    if group.id != rules.groups.first?.id { Theme.settingsDivider }
                    WorkspaceSettingLink(title: group.id.title(ui), id: "permission-group.\(group.id.rawValue)",
                                         value: group.count.formatted(.number.locale(ui.formatLocale))) {
                        path.append(.group(group.id))
                    }
                }
            }
        default:
            Section {
                defaultRule(.connectors, title: ui("Connector defaults"), current: rules.defaults.connectors, in: rules)
                defaultRule(.web, title: ui("Web access defaults"), current: rules.defaults.web, in: rules)
            } footer: {
                Text(rules.advancedOverrides ? ui("Specific and advanced rules also apply.") :
                        ui("Specific rules still apply. Connecting an app doesn’t grant permission to use it."))
            }
            Section(ui("Manage permissions")) {
                ForEach(rules.groups) { group in
                    NavigationLink(value: Detail.group(group.id)) { row(group.id.title(ui), value: group.count.formatted()) }
                        .accessibilityIdentifier("workspace.permission-group.\(group.id.rawValue)")
                        .listRowInsets(insets)
                }
            }
        }
    }

    private func protocolStatus(_ item: Rules.Item) -> some View {
        row(item.title(in: .protocols, ui: ui), value: item.available ? (item.enabled == true ? ui("On") : ui("Off")) : ui("Unavailable"))
            .accessibilityIdentifier("workspace.protocol.\(item.id)")
    }

    private func choiceLabel(_ title: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: title)
            Text(verbatim: detail).font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
        }
        .multilineTextAlignment(.leading).lineLimit(nil).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func choices(_ target: Change.Target, title: String, current: Rules.Defaults.Rule, in rules: Rules) -> some View {
        let editable = rules.nativeEdit != nil && client.matchesAccessHost(session.host)
        let note = rules.advancedOverrides ? ui("Specific and advanced rules also apply.") :
            ui("Specific rules still apply. Connecting an app doesn’t grant permission to use it.")
        return WorkspaceBrowserGroup(title: title, note: target == .connectors ? note : !editable ? ui("Read only") : nil, titleInset: 0) {
            ForEach(Rules.Defaults.Rule.allCases, id: \.self) { value in
                let selected = value == current
                if value != .some { Theme.settingsDivider }
                Button {
                    confirmation = .change(.defaults(target, value), rules, title + ": " + value.title(ui))
                } label: {
                    HStack(spacing: 12) {
                        choiceLabel(value.title(ui), detail: value.detail(target, publicLookup: rules.publicLookup == true, ui: ui))
                        Image(systemName: "checkmark").font(.system(size: 16)).opacity(selected ? 1 : 0).accessibilityHidden(true)
                    }
                    .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(!editable || pending != nil || selected)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("workspace.default.\(target.rawValue).\(value.rawValue)")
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
                    label().multilineTextAlignment(.leading)
                    Image(systemName: saving == nil ? "chevron.up.chevron.down" : "chevron.down")
                        .font(saving == nil ? .caption : .system(size: 12))
                        .foregroundStyle(saving == nil ? Theme.secondaryText : Theme.workspaceSecondary).accessibilityHidden(true)
                }
                .frame(maxWidth: .infinity, minHeight: 44).padding(insets)
                .contentShape(Rectangle()).foregroundStyle(Theme.text)
            }
            .workspaceValueMenu()
            .accessibilityIdentifier(id).listRowInsets(EdgeInsets())
        } else if saving != nil {
            label().padding(insets).accessibilityIdentifier(id)
        } else { label().accessibilityIdentifier(id) }
    }

    private func defaultRule(_ target: Change.Target, title: String, current: Rules.Defaults.Rule, in rules: Rules) -> some View {
        ruleMenu(rules.nativeEdit != nil, id: "workspace.default.\(target.rawValue)") {
            ForEach(Rules.Defaults.Rule.allCases, id: \.self) { value in
                Button {
                    confirmation = .change(.defaults(target, value), rules, title + ": " + value.title(ui))
                } label: {
                    if value == current { Label(value.title(ui), systemImage: "checkmark") }
                    else { Text(value.title(ui)) }
                }
                .disabled(value == current).accessibilityIdentifier("workspace.rule-option.\(value.rawValue)")
            }
        } label: { row(title, note: current.title(ui)) }
    }

    @ViewBuilder private func actions(_ item: Rules.Item, in rules: Rules, category: Rules.Category) -> some View {
        if let actions = item.actions, item.available, !actions.isEmpty {
            ForEach(Rules.Action.Kind.allCases, id: \.self) { kind in
                let rows = actions.filter { $0.group == kind }
                if !rows.isEmpty {
                    if saving != nil {
                        WorkspaceBrowserGroup(title: kind.title(ui), titleInset: panel == nil ? 18 : 0) {
                            ForEach(rows) { action in
                                if action.id != rows.first?.id { Theme.settingsDivider }
                                actionRule(action, item: item, rules: rules, category: category)
                            }
                        }
                    } else {
                        Section(kind.title(ui)) {
                            ForEach(rows) { action in actionRule(action, item: item, rules: rules, category: category) }
                        }
                    }
                }
            }
        } else { Text(ui("This item is unavailable.")) }
    }

    private func actionRule(_ action: Rules.Action, item: Rules.Item, rules: Rules, category: Rules.Category) -> some View {
        let offered = action.available && action.scope != "restriction" && rules.nativeEdit?.actions.contains(action.id) == true
        return ruleMenu(offered, id: "workspace.permission.\(action.id)") {
            ForEach(Rules.Action.Policy.allCases, id: \.self) { value in
                Button {
                    let name = category == .coding || category == .conversations ? category.title(ui) : item.title(in: category, ui: ui)
                    confirmation = .change(.action(action.id, value), rules, name + " · " + action.title(ui) + ": " + value.title(ui))
                } label: {
                    if value == action.policy { Label(value.title(ui), systemImage: "checkmark") }
                    else { Text(value.title(ui)) }
                }
                .disabled(value == action.policy).accessibilityIdentifier("workspace.rule-option.\(value.rawValue)")
            }
        } label: { row(action.title(ui), value: action.status(ui), note: action.note(ui)) }
    }
}

private extension WorkspaceClient.DeviceList.Device {
    func title(_ ui: WorkspaceStrings) -> String {
        guard kind == .local else { return name }
        return name.contains("Mac") ? ui("This Mac (Host)") : ui("This computer (Host)")
    }
    func lastActivity(_ ui: WorkspaceStrings) -> String {
        if kind == .local { return ui("Running") }
        return lastSeen?.formatted(.relative(presentation: .named).locale(ui.formatLocale)) ?? ui("Never")
    }
}

private extension WorkspaceClient.PermissionInventory.Category {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .connectors: ui("Connectors")
        case .websites: ui("Websites")
        case .spaces: ui("Spaces")
        case .scheduledTasks: ui("Scheduled tasks")
        case .protocols: ui("Direct network protocols")
        case .computer: ui("Computer")
        case .coding: ui("Coding")
        case .conversations: ui("Past chats")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Defaults.Rule {
    func title(_ ui: WorkspaceStrings) -> String { self == .ask ? ui("Always ask") : ui("Ask for some actions") }

    func detail(_ target: WorkspaceClient.PermissionChange.Target, publicLookup: Bool, ui: WorkspaceStrings) -> String {
        switch (target, self) {
        case (.connectors, .some): ui("Before actions that may share your information or make important changes")
        case (.connectors, .ask): ui("Before any action")
        case (.web, .some) where publicLookup:
            ui("Public lookups can search and read results without signing in. Your Ask and Deny rules still apply. Account access and file transfers are separate.")
        case (.web, .some): ui("When your information may be shared or the website is unfamiliar")
        case (.web, .ask): ui("Ask before accessing any website")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Item {
    func title(in category: WorkspaceClient.PermissionInventory.Category, ui: WorkspaceStrings) -> String {
        if category == .connectors && id == "@browser" { return ui("Browser") }
        if category == .computer && id == "@computer" { return ui("Steps on the computer") }
        if category == .protocols { return ui.catalog(name) }
        return name
    }
}

private extension WorkspaceClient.PermissionInventory.Action.Kind {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .read: ui("Read permissions")
        case .write: ui("Write and delete permissions")
        case .background: ui("Background actions")
        }
    }
}

extension WorkspaceClient.PermissionInventory.Action.Policy {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .allow: return ui("Allow")
        case .ask: return ui("Ask")
        case .block: return ui("Deny")
        }
    }
}

private extension WorkspaceClient.PermissionInventory.Action {
    func title(_ ui: WorkspaceStrings) -> String { ui.catalog(label) }
    func status(_ ui: WorkspaceStrings) -> String {
        if !available && !id.hasPrefix("ox.computer.app:") { return ui("Unavailable") }
        return effective.title(ui)
    }
    func note(_ ui: WorkspaceStrings) -> String? {
        if !available && id.hasPrefix("ox.computer.app:") { return ui("Set on the computer itself.") }
        if scope == "restriction" { return ui("Restricted by another permission") }
        return policy != nil ? ui("Custom") : nil
    }
}
