import SwiftUI

private extension View {
    func connectorNote() -> some View {
        pageText(12, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }
}

struct WorkspaceConnectorsView: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    typealias Row = WorkspaceClient.Collection.Row
    typealias Listing = WorkspaceClient.Connector.Listing
    typealias Category = WorkspaceClient.Connector.Category
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var records: WorkspaceClient.Collection?
    @State private var problem: String?
    @State private var retry = 0
    @State private var query = ""
    @State private var connected = false
    @State private var category: Category?
    @State private var flow: WorkspaceConnectorFlow?
    @State private var selected: Row?
    @FocusState private var searching: Bool

    private let divider = Color(light: 0xDADADA, dark: 0x4F5152)
    private var reviewed: Bool { index.nativeConnectorReview && client.matchesAccessHost(session.host) }
    private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Group {
            if let flow {
                WorkspaceConnectorPage(flow: flow, client: client, session: session) { self.flow = nil; retry += 1 }
            } else { directory.id(category) }
        }
        .kerning(0.0001)
        .task(id: "\(session.reload)-\(retry)") { await load() }
        .onDisappear { flow?.leave() }
        .sheet(item: $selected) { row in
            if let listing = row.connector {
                WorkspaceConnectorView(item: row, domain: listing.domain, client: client, session: session, changed: { retry += 1 })
            }
        }
    }

    private var directory: some View {
        WorkspacePageColumn(title: category?.title(ui) ?? ui("Connectors"), width: 860, foot: 26, back: category == nil ? nil : { category = nil }) {
            EmptyView()
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if let records {
                    search
                    tabs.padding(.top, 12)
                    lists(records.rows)
                    if category == nil {
                        if records.incomplete {
                            Text(ui("Some original repositories are unavailable. This is not the complete connector inventory; retry or inspect Advanced services."))
                                .connectorNote().padding(.top, 16).accessibilityIdentifier("workspace.connector-incomplete")
                        }
                        Text(ui("Connections belong to this Host. Saved preferences and chat attachments do not prove account access."))
                            .connectorNote().padding(.top, 16)
                        advanced.padding(.top, 16)
                    }
                } else if let problem {
                    Text(verbatim: problem).pageText(14, 21).foregroundStyle(Theme.pageDanger).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 0) {
                        Button(ui("Try again")) { self.problem = nil; retry += 1 }.buttonStyle(PageButtonStyle(inset: 16)).accessibilityIdentifier("workspace.retry-page")
                        advanced
                    }
                } else { WorkspaceConnectorLoading(accent: session.palette) }
            }
            .padding(.top, 4)
        }
    }

    private var advanced: some View {
        Button(ui("Advanced services")) { session.navigate("settings/services?review=advanced") }
            .buttonStyle(PageButtonStyle(kind: .quiet, inset: 16)).accessibilityIdentifier("workspace.connector.manage")
    }

    private var search: some View {
        HStack(spacing: 12) {
            GlyphIcon("search", size: 20).foregroundStyle(Theme.workspaceSecondary)
            TextField(ui("Search"), text: $query, prompt: Text(ui("Search")).foregroundStyle(Theme.workspaceSecondary))
                .textFieldStyle(.plain).font(.system(size: 14)).autocorrectionDisabled().submitLabel(.search)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .focused($searching).onSubmit { searching = false }
                .onChange(of: query) { _, value in if value.count > 200 { query = String(value.prefix(200)) } }
                .accessibilityIdentifier("workspace.filter")
            if !query.isEmpty {
                Button { query = ""; searching = true } label: {
                    Image(systemName: "xmark.circle.fill").font(.system(size: 13.5)).foregroundStyle(Theme.workspaceSecondary)
                        .frame(width: 14, height: Theme.control)
                }
                .buttonStyle(WorkspacePress()).reach(8, 0).accessibilityLabel(ui("Clear search")).accessibilityIdentifier("workspace.connector-search-clear")
            }
        }
        .padding(.horizontal, 16).frame(height: Theme.control).background(Theme.listCard, in: Capsule(style: .circular))
        .contentShape(Capsule(style: .circular)).onTapGesture { searching = true }
    }

    private var tabs: some View {
        HStack(spacing: 0) {
            tab(ui("Available"), connected: false)
            tab(ui("Connected"), connected: true)
        }
        .padding(4).frame(height: Theme.control).background(Theme.listCard, in: Capsule(style: .circular))
    }

    private func tab(_ title: String, connected value: Bool) -> some View {
        Button { connected = value } label: {
            Text(verbatim: title).pageText(14, 20, .medium).frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(connected == value ? Color(light: 0xD5D5D5, dark: 0x595B5C) : .clear, in: Capsule(style: .circular))
        }
        .buttonStyle(WorkspacePress()).reach(0, 4).accessibilityAddTraits(connected == value ? .isSelected : [])
        .accessibilityIdentifier(value ? "workspace.connector.connected" : "workspace.connector.available")
    }

    @ViewBuilder private func lists(_ rows: [Row]) -> some View {
        let items = rows.connectors(matching: needle, connected: connected, in: category)
        if items.isEmpty {
            Text(connected ? ui("Nothing connected yet.") : ui("No matching connectors.")).connectorNote().padding(.top, 16)
                .accessibilityIdentifier("workspace.connector-empty")
            if connected && needle.isEmpty {
                Button(ui("Browse connectors")) { connected = false }.buttonStyle(PageButtonStyle(height: 32)).padding(.top, 16)
                    .accessibilityIdentifier("workspace.connector.browse")
            }
        } else if category != nil || connected || !needle.isEmpty {
            card(items).padding(.top, 10)
        } else {
            let featured = items.featuredConnectors
            if !featured.isEmpty {
                Text(ui("Featured")).pageText(14, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader).padding(.top, 24)
                #if os(iOS)
                ScrollView(.horizontal) {
                    HStack(spacing: 12) {
                        ForEach(featured) { row in tile(row).frame(width: typeSize.isAccessibilitySize ? 240 : 168) }
                    }.scrollTargetLayout()
                }
                .scrollIndicators(.hidden).scrollTargetBehavior(.viewAligned).padding(.top, 8)
                #else
                HStack(alignment: .top, spacing: 12) { ForEach(featured) { row in tile(row) } }.padding(.top, 8)
                #endif
            }
            ForEach(Category.allCases, id: \.self) { group in
                let entries = items.filter { $0.connector?.category == group }
                HStack(spacing: 8) {
                    Text(verbatim: group.title(ui)).pageText(14, 20, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    Button { category = group } label: {
                        HStack(spacing: 6) {
                            Text(ui("See all"))
                            PageButtonIcon("chevron")
                        }
                    }
                    .buttonStyle(PageButtonStyle(kind: .quiet, height: 28, inset: 4)).accessibilityIdentifier("workspace.connector.all.\(group.rawValue)")
                }
                .frame(height: 20).padding(.top, 32)
                card(Array(entries.prefix(5))).padding(.top, 10)
                if entries.isEmpty { Text(ui("No matching connectors.")).connectorNote().padding(.top, 16) }
            }
        }
    }

    @ViewBuilder private func tile(_ row: Row) -> some View {
        if let item = row.connector {
            Button { open(row, setup: false) } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Spacer(minLength: 0)
                    WorkspaceConnectorMark(item: item, size: 40)
                    Text(verbatim: item.name).pageText(14, 18, .medium).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        .fixedSize(horizontal: false, vertical: true).padding(.top, 16)
                    Text(verbatim: item.description).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary).lineLimit(4)
                        .fixedSize(horizontal: false, vertical: true).padding(.top, 2)
                    Spacer(minLength: 0)
                }
                .multilineTextAlignment(.leading).padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .frame(minHeight: 168, maxHeight: typeSize.isAccessibilitySize ? nil : 168, alignment: .top)
                .background(Theme.listCard, in: RoundedRectangle(cornerRadius: 16, style: .circular)).contentShape(RoundedRectangle(cornerRadius: 16, style: .circular))
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector.featured.\(item.domain)")
        }
    }

    private func card(_ entries: [Row]) -> some View {
        VStack(spacing: 0) {
            ForEach(entries) { row in
                if let item = row.connector {
                    if row.id != entries.first?.id { divider.frame(height: 1) }
                    controls(row, item)
                }
            }
        }
        .padding(.vertical, 5.5).background(Theme.listCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
    }

    private func controls(_ row: Row, _ item: Listing) -> some View {
        let setup = item.status.opensSetup
        let label = !item.available ? ui("Unavailable") : setup ? ui("Connect") : ui("View")
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Button { open(row, setup: false) } label: {
                HStack(spacing: 8) {
                    WorkspaceConnectorMark(item: item, size: 32)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: item.name).pageText(14, 20)
                        if item.status.state != "unknown" { Text(verbatim: item.status.label(ui)).pageText(11, 15).foregroundStyle(Theme.workspaceSecondary) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                #if os(iOS)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                #else
                .frame(maxWidth: .infinity, alignment: .leading)
                #endif
                .contentShape(Rectangle())
            }
            .accessibilityIdentifier("workspace.item.\(row.id)")
            Button { open(row, setup: setup) } label: {
                Text(verbatim: label).pageText(14, 20).foregroundStyle(item.available ? session.palette.fill : Theme.workspaceSecondary)
                    .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 32)
            }
            .fixedSize().reach(6).accessibilityLabel(Text(verbatim: "\(label): \(item.name)"))
            .accessibilityIdentifier("workspace.connector.action.\(item.domain)").disabled(!item.available)
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading)
        .padding(.horizontal, 14).padding(.vertical, 8.5).frame(maxWidth: .infinity, minHeight: 49, alignment: .leading)
    }

    private func open(_ row: Row, setup: Bool) {
        guard let listing = row.connector else { return }
        searching = false
        guard reviewed else { if !row.missing { selected = row }; return }
        let next = WorkspaceConnectorFlow(listing, setup: setup, client: client, session: session) { retry += 1 }
        flow = next
        next.open()
    }

    private func load() async {
        flow?.reread()
        do {
            let latest = try await client.collection(.connectors)
            guard !Task.isCancelled, session.uses(client) else { return }
            records = latest
            problem = nil
        } catch {
            guard !Task.isCancelled, session.uses(client) else { return }
            if records == nil { problem = ui.error(error) }
            session.accessFailed(error, from: client)
        }
    }
}

extension [WorkspaceClient.Collection.Row] {
    func connectors(matching needle: String, connected: Bool, in category: WorkspaceClient.Connector.Category?) -> Self {
        filter { row in
            guard let item = row.connector else { return false }
            return (!connected || item.status.connected) && (category == nil || item.category == category) && item.matches(needle)
        }.sorted { a, b in
            if a.missing != b.missing { return !a.missing }
            return a.title.localizedStandardCompare(b.title) == .orderedAscending
        }
    }

    var featuredConnectors: Self {
        ["calendar.google.com", "drive.google.com", "github.com"].compactMap { domain in
            first { $0.connector?.domain == domain && $0.connector?.featured == true }
        }
    }
}

private struct WorkspaceConnectorLoading: View {
    @Environment(\.workspaceStrings) private var ui
    let accent: WorkspaceAppearance.Accent
    var body: some View {
        HStack(spacing: 10) {
            PageLoader().foregroundStyle(accent.fill)
            Text(ui("Loading…")).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary)
        }
        .frame(minHeight: 64)
    }
}

private struct ConnectorMark: Shape {
    let open: Bool

    func path(in rect: CGRect) -> Path {
        let corners = open ? [CGPoint(x: 1.2, y: 5.8), CGPoint(x: 9.6, y: 5.8), CGPoint(x: 5.4, y: 15)] : [CGPoint(x: 1.4, y: 6.2), CGPoint(x: 10.2, y: 10.6), CGPoint(x: 1.4, y: 15)]
        return Path { path in
            path.addLines(corners)
            path.closeSubpath()
        }
    }
}

struct WorkspaceConnectorPage: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    typealias Connector = WorkspaceClient.Connector
    let flow: WorkspaceConnectorFlow
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @State private var signingIn: WorkspaceClient.BrowserTask?
    @State private var about = false
    @State private var room = CGSize(width: 900, height: 700)
    @State private var action = ""

    var body: some View {
        WorkspacePageColumn(title: flow.connector?.name ?? flow.listing.name, width: 860, foot: 26, back: { if !flow.back() { close() } }) {
            EmptyView()
        } content: {
            content.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
        }
        #if os(iOS)
        .fullScreenCover(item: $signingIn) { page in WorkspaceBrowserViewer(client: client, session: session, item: page, control: true) }
        #else
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
        .sheet(item: $signingIn) { page in
            WorkspaceBrowserViewer(client: client, session: session, item: page, control: true)
                .frame(width: min(1180, max(460, room.width)), height: min(860, max(380, room.height * 0.94)))
        }
        #endif
    }

    @ViewBuilder private var content: some View {
        switch flow.stage {
        case .loading: WorkspaceConnectorLoading(accent: session.palette)
        case .unreadable(let problem):
            failure(problem)
            button(ui("Try again"), "connector-retry", height: 36) { flow.open() }
        case .details(let message):
            if let value = flow.connector { details(value, message: message) }
        case .use:
            if let value = flow.connector {
                section(value.name) {
                    Text(verbatim: value.domain).connectorNote()
                    Text(ui("This changes connector use across this workspace. It won’t sign you in or out, remove the connector or undo actions already sent.")).connectorNote()
                    choices {
                        cancel { flow.show(.details(nil)) }
                        button(use(value), "confirm-connector-use", .primary) { flow.changeUse() }
                    }
                }
            }
        case .review:
            if let value = flow.connector {
                section(ui("Connect this capability")) {
                    Text(ui("Review the original destination and source before continuing. No model or chat is needed.")).connectorNote()
                    facts([(ui("Destination"), value.destination ?? value.domain), (ui("Repository"), value.repositoryName ?? value.repository)])
                    Text(ui("Continue permits only this setup. Any account/scopes are confirmed next. Action permissions remain separate.")).connectorNote()
                    choices {
                        cancel { flow.show(.details(nil)) }
                        button(ui("Continue"), "connector.continue", .primary) { flow.begin(.setup) }
                    }
                    privacy
                }
            }
        case .disconnect:
            if let value = flow.connector {
                section(ui("Disconnect \(value.name)?")) {
                    Text(ui("Block new actions for this connection, detach its original chat bindings and remove only its generated credential binding. Keep website cookies, named passwords, definitions, permissions, chats and memory. Already-sent actions cannot be recalled.")).connectorNote()
                    Text(ui("\(value.dependencies?.attachments ?? 0) chat bindings and \(value.dependencies?.schedules ?? 0) scheduled tasks refer to this connector. Tasks are kept; later restricted calls are blocked.")).connectorNote()
                    Text(ui("Remote account sign-out/revocation may be unsupported. Local disconnect does not claim a remote logout.")).connectorNote()
                    choices {
                        cancel { flow.show(.details(nil)) }
                        button(ui("Disconnect"), "connector.confirm-disconnect", .danger) { flow.begin(.disconnect) }
                    }
                }
            }
        case .working:
            VStack(alignment: .leading, spacing: 16) {
                Text(ui("Working with the original owner…")).connectorNote().accessibilityIdentifier("workspace.connector-pending")
                button(ui("Cancel"), "connector.cancel", height: 36, action: flow.cancel)
            }
            .padding(.top, 16)
        case .credentials(let fields): WorkspaceConnectorCredentials(fields: fields, session: session, cancel: flow.cancel) { flow.advance(.credentials($0)) } footer: { privacy }
        case .website(let page):
            section(ui("Sign in on this Host")) {
                Text(ui("Open the original Host-managed page to sign in. Your personal browser accounts are not borrowed. Done checks real sessions; it does not assume success.")).connectorNote()
                choices {
                    button(ui("Open sign-in page"), "connector.open-page") { signingIn = .signIn(page, for: flow.listing.name) }
                    button(ui("Check signed-in accounts"), "connector.check-accounts", .primary) { flow.advance(.verify) }
                    cancel(flow.cancel)
                }
                privacy
            }
        case .accounts(let accounts):
            section(ui("Choose an original Browser account")) {
                Text(ui("Connection setup is not permission to run every action. Original action policies still apply.")).connectorNote()
                if accounts.isEmpty { Text(ui("No signed-in account was found. Finish sign-in or cancel; no account will be invented.")).connectorNote() }
                else {
                    VStack(spacing: 8) { ForEach(accounts) { account in choice(account) } }
                }
                choices {
                    button(ui("Check signed-in accounts"), "connector.check-accounts") { flow.advance(.verify) }
                    cancel(flow.cancel)
                }
            }
        case .authorization(let request):
            section(ui("Authorize OpenOx")) {
                Text(ui("This server supports OpenOx dynamic client registration. Review the exact issuer, resource and requested scopes before authorizing. No borrowed app or CLI identity is used.")).connectorNote()
                facts([(ui("Authorization issuer"), request.issuer), (ui("MCP resource"), request.resource),
                       (ui("Requested scopes"), request.scopes.isEmpty ? ui("Not reported by the server") : request.scopes.joined(separator: ", "))])
                choices {
                    cancel(flow.cancel)
                    button(ui("Prepare OpenOx authorization"), "connector.authorize", .primary) { flow.advance(.authorize) }
                }
                privacy
            }
        case .consent(let url):
            section(ui("Authorize OpenOx")) {
                Text(ui("Complete the explicit consent in the new tab, then return here. Only this paired owner can complete the pending flow. Closing or cancelling retires it.")).connectorNote()
                choices {
                    button(ui("Open server consent"), "connector.open-consent", .primary) { openURL(url) }
                    button(ui("Read original result"), "connector.read-result", action: flow.read)
                    cancel(flow.cancel)
                }
                privacy
            }
        case .unverified(let problem):
            outcome(ui("Result not verified. Read the original owner before starting another operation; no write or authorization will be replayed automatically."), problem) {
                cancel(flow.cancel)
            }
        case .ended(let cancelled, let problem):
            outcome(cancelled ? ui("The pending flow was cancelled. This does not undo operations already completed remotely.") :
                        ui("Setup failed or remains unverified. No connected state is claimed."), problem) {
                button(ui("Back"), "connector.result-back") { flow.forget(); close() }
            }
        case .recorded:
            VStack(alignment: .leading, spacing: 16) {
                Text(ui("The original local operation is recorded. Remote access must still be explicitly verified.")).connectorNote()
                button(ui("Verify"), "connector.return-detail", height: 36) { flow.leave(); flow.open() }
            }
            .padding(.top, 16)
        }
    }

    private var privacy: some View {
        Text(ui("Credentials remain in the original private Secrets JSON on this Host (plaintext, not Keychain or encryption). Connecting does not change memory, train a model or approve all actions."))
            .connectorNote().accessibilityIdentifier("workspace.connector-privacy")
    }

    private func section<Body: View>(_ title: String, @ViewBuilder body: () -> Body) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: title).pageText(18, 24, .medium).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            body()
        }
        .padding(.top, 8)
    }

    private func outcome<Last: View>(_ text: String, _ problem: String?, @ViewBuilder last: () -> Last) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: text).connectorNote().accessibilityIdentifier("workspace.connector-result")
            if let problem { failure(problem) }
            choices {
                button(ui("Read original result"), "connector.read-result", action: flow.read)
                button(ui("Try setup again"), "connector.retry-setup", action: flow.retry)
                last()
            }
        }
        .padding(.top, 16)
    }

    private func failure(_ text: String) -> some View {
        Text(verbatim: text).pageText(14, 21).foregroundStyle(Theme.pageDanger).fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled).accessibilityIdentifier("workspace.connector-error")
    }

    private func choices<Buttons: View>(@ViewBuilder buttons: () -> Buttons) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8, content: buttons)
            VStack(alignment: .leading, spacing: 8, content: buttons)
        }
    }

    private func button(_ title: String, _ id: String, _ kind: PageButtonStyle.Kind = .secondary, height: CGFloat = 44, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(PageButtonStyle(kind: kind, height: height, inset: 16, accent: session.palette, ink: kind == .primary ? session.palette.pageInk : nil))
            .fixedSize().accessibilityIdentifier("workspace.\(id)")
    }

    private func cancel(_ action: @escaping () -> Void) -> some View { button(ui("Cancel"), "connector.cancel", action: action) }

    private func use(_ value: Connector) -> String { value.paused ? ui("Resume connector") : ui("Pause connector") }

    private func choice(_ account: WorkspaceClient.ConnectorProgress.Account) -> some View {
        Button { flow.advance(.session(account.id)) } label: {
            HStack(spacing: 12) {
                GlyphIcon("user", size: 20)
                Text(verbatim: account.label).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
                GlyphIcon("chevron", size: 18)
            }
            .padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 56)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .circular)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector.account.\(account.id)")
    }

    private func facts(_ rows: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(rows, id: \.0) { name, value in
                HStack(alignment: .top, spacing: 16) {
                    Text(verbatim: name).pageText(13, 18).foregroundStyle(WorkspaceConnectorDirectory.secondary)
                        .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in
                            let ratio = width < 600 ? 0.4 : 0.38
                            return max(width < 600 ? 90 : 100, (min(860, width - 48) - 48) * ratio / (1 + ratio))
                        }
                    Text(verbatim: value).pageText(13, 18).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                .fixedSize(horizontal: false, vertical: true).accessibilityElement(children: .combine)
            }
        }
        .padding(16).background(Theme.listCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
    }

    private func details(_ value: Connector, message: String?) -> some View {
        let connected = value.connected, allowed = value.canSetUse == true && value.spaceGrant?.proof.isEmpty == false
        let checks = value.kind == "api" ? value.setup?.verificationActions ?? [] : []
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                WorkspaceConnectorMark(item: flow.listing, size: 40)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: value.name).pageText(18, 24, .medium).accessibilityAddTraits(.isHeader)
                    Text(verbatim: connected || value.paused ? value.status.label(ui) : ui("Not connected")).connectorNote()
                        .accessibilityIdentifier("workspace.connector-status")
                }
            }
            .padding(.top, 8)
            VStack(alignment: .leading, spacing: 16) {
                if !value.description.isEmpty { Text(verbatim: value.description).connectorNote() }
                if let reason = value.reason { Text(verbatim: reason).connectorNote() }
                if let message { Text(verbatim: message).connectorNote().accessibilityIdentifier("workspace.connector-outcome") }
                choices {
                    if connected {
                        button(ui("Check connection"), "connector.check", .primary) { flow.begin(.verify, action: checks.isEmpty ? nil : checks.first { $0.id == action }?.id ?? checks[0].id) }
                            .disabled(!value.available || value.kind == "api" && checks.isEmpty)
                    } else if !(allowed && value.paused) {
                        button(ui("Connect"), "connector.connect", .primary, action: flow.connect).disabled(!value.canSetUp)
                    }
                    if allowed { button(use(value), "connector-use", value.paused ? .primary : .secondary) { flow.show(.use) } }
                }
                if connected && !checks.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(ui("Read-only verification action")).pageText(16, 24)
                        Picker(ui("Read-only verification action"), selection: Binding(get: { checks.contains { $0.id == action } ? action : checks[0].id }, set: { action = $0 })) {
                            ForEach(checks) { check in Text(verbatim: check.label).tag(check.id) }
                        }
                        .labelsHidden().accessibilityIdentifier("workspace.connector.check-action")
                    }
                }
            }
            .padding(.top, 16)
            Text(ui("What OpenOx can do")).pageText(14, 21, .medium).accessibilityAddTraits(.isHeader).padding(.top, 24).padding(.bottom, 18.6)
            VStack(spacing: 0) {
                ForEach(value.actions) { action in
                    Theme.cardRule.frame(height: 1)
                    HStack(spacing: 12) {
                        Text(verbatim: action.label).pageText(13, 19.5).frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: policy(action)).pageText(10.83, 16.25).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .padding(.vertical, 10).accessibilityElement(children: .combine)
                }
            }
            Theme.cardRule.frame(height: 1).padding(.top, 12)
            Button { about.toggle() } label: {
                HStack(spacing: 5) {
                    ConnectorMark(open: about).frame(width: 9.5, height: 20).accessibilityHidden(true)
                    Text(ui("About this connector")).pageText(14, 20)
                }
                .foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).padding(.top, 10).accessibilityValue(about ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.connector-about")
            if about {
                VStack(alignment: .leading, spacing: 16) {
                    facts([(ui("Destination"), value.destination ?? value.domain), (ui("Repository"), "\(value.repositoryName ?? value.repository) · \(value.provenance)"),
                           (ui("Connection type"), value.kind)])
                    Text(ui("Connection setup is not permission to run every action. Original action policies still apply.")).connectorNote()
                    privacy
                }
                .padding(.vertical, 16)
            }
            Button(ui("Advanced services")) { flow.leave(); session.navigate("settings/services?review=advanced") }
                .buttonStyle(PageButtonStyle(kind: .quiet, inset: 16)).accessibilityIdentifier("workspace.connector-manage")
            if connected {
                Button(ui("Disconnect")) { flow.show(.disconnect) }.buttonStyle(PageButtonStyle(kind: .quiet, inset: 16, ink: Theme.pageDanger))
                    .disabled(!value.available).frame(maxWidth: .infinity).padding(.top, 8).padding(.bottom, 48)
                    .accessibilityIdentifier("workspace.connector.disconnect")
            }
        }
    }

    private func policy(_ action: Connector.Action) -> String {
        switch action.policy?.policy {
        case .allow: ui("Allow")
        case .block: ui("Block")
        case .ask, nil: ui("Ask")
        }
    }
}

private struct WorkspaceConnectorCredentials<Footer: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let fields: [WorkspaceClient.ConnectorProgress.Field]
    let session: WorkspaceSession
    let cancel: () -> Void
    let save: ([String: String]) -> Void
    @ViewBuilder let footer: () -> Footer
    @State private var values: [String: String] = [:]
    @FocusState private var focused: String?

    private var complete: Bool { fields.allSatisfy { values[$0.name]?.isEmpty == false } }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(ui("Set up access")).pageText(16.4, 24.6, .bold).accessibilityAddTraits(.isHeader)
            Text(ui("Enter credentials only here. They go to the original Secrets owner on this Host, never chat. Saving means configured, not verified.")).connectorNote()
            VStack(alignment: .leading, spacing: 16) {
                ForEach(fields) { field in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: field.label).pageText(14, 21).accessibilityHidden(true)
                        input(field)
                    }
                }
            }
            .padding(16).background(Theme.listCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
            HStack(spacing: 8) {
                Button(ui("Cancel"), action: cancel).buttonStyle(PageButtonStyle(height: 44, inset: 16)).accessibilityIdentifier("workspace.connector.cancel")
                Button(ui("Save"), action: submit)
                    .buttonStyle(PageButtonStyle(kind: .primary, height: 44, inset: 16, accent: session.palette, ink: session.palette.pageInk))
                    .disabled(!complete).accessibilityIdentifier("workspace.connector.save")
            }
            footer()
        }
        .padding(.top, 16.4)
        .onAppear { focused = fields.first?.name }
        .onDisappear { values = [:] }
    }

    private func submit() {
        guard complete else { return }
        let entered = values
        values = [:]
        save(entered)
    }

    private func input(_ field: WorkspaceClient.ConnectorProgress.Field) -> some View {
        let text = Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = String($0.prefix(4096)) }), on = focused == field.name
        return Group {
            if field.secret == true { SecureField(field.label, text: text, prompt: Text(verbatim: "")) }
            else { TextField(field.label, text: text, prompt: Text(verbatim: "")) }
        }
        .textFieldStyle(.plain).font(.system(size: 14)).autocorrectionDisabled()
        #if os(iOS)
        .textInputAutocapitalization(.never)
        #endif
        .focused($focused, equals: field.name).onSubmit(submit)
        .padding(.horizontal, 15).frame(height: 44).contentShape(Rectangle()).onTapGesture { focused = field.name }
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 12, style: .circular))
        .overlay { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(on ? Theme.link : .clear).allowsHitTesting(false) }
        .overlay { RoundedRectangle(cornerRadius: 13.5, style: .circular).inset(by: -1.5).stroke(on ? Theme.link.opacity(0.28) : .clear, lineWidth: 3).allowsHitTesting(false) }
        .accessibilityLabel(field.label).accessibilityIdentifier("workspace.connector.field.\(field.name)")
    }
}
