import SwiftUI

struct WorkspaceBrowserGroup<Content: View>: View {
    let title: String
    var note: String?
    var titleInset: CGFloat = 18
    @ViewBuilder var content: () -> Content
    @ScaledMetric(relativeTo: .footnote) private var detail: CGFloat = 13

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(verbatim: title).fontWeight(.medium).foregroundStyle(Theme.workspaceSecondary)
                .padding(.horizontal, titleInset).accessibilityAddTraits(.isHeader)
            WorkspaceSettingsCard { content() }
            if let note {
                Text(verbatim: note).font(.system(size: detail)).foregroundStyle(Theme.workspaceSecondary)
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
            }
        }
    }
}

private extension WorkspaceClient.WebSearch.Engine {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .auto: ui("Automatic")
        case .gemini: ui("Google Search (Gemini)")
        case .openai: ui("OpenAI web search")
        case .anthropic: ui("Claude web search")
        case .brave: "Brave Search"
        case .tavily: "Tavily"
        case .searxng: "SearXNG"
        case .browser: ui("DuckDuckGo and Brave")
        }
    }

    func detail(in list: WorkspaceClient.WebSearch, ui: WorkspaceStrings) -> String {
        let ready = list.available(self)
        if ready && list.engines.contains(where: { $0.id == self && $0.problem }) {
            return ui("The last search failed. Check the setup.")
        }
        switch self {
        case .auto: return ui("Use your chat model’s search if available, then a configured search service, then the browser.")
        case .browser: return ui("No account needed. Some sites may block searches in the browser.")
        case .gemini, .openai, .anthropic:
            let provider = self == .gemini ? "Gemini" : self == .openai ? "OpenAI" : "Anthropic"
            return ready ? ui("Uses your \(provider) connection.") : ui("Connect \(provider) in Models to use this.")
        case .brave, .tavily, .searxng:
            if !ready { return ui("Set up in the full workspace.") }
            return self == .searxng ? ui("Address saved") : ui("Key saved")
        }
    }
}

struct WorkspaceBrowserSettings: View {
    enum Page: Hashable { case overview, search, shopping }
    private typealias Search = WorkspaceClient.WebSearch
    private typealias Shopping = WorkspaceClient.Shopping
    private enum Content: Equatable {
        case loading, engines(Search), stores(Shopping), unavailable, uncertain
    }

    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var saving: Bool
    let show: (Page) -> Void
    let full: (String) -> Void
    @Environment(\.workspaceStrings) private var ui
    @ScaledMetric(relativeTo: .caption) private var detail: CGFloat = 12
    @State private var content = Content.loading
    @State private var retry = 0
    @State private var editing = false

    private var eligible: Bool {
        session.uses(client) && session.settingsPresented && session.index?.browserSettings == true &&
            (page != .shopping || session.index?.shoppingSettings == true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            if !eligible { Text(ui("This item is unavailable.")) }
            else if page == .overview { overview }
            else {
                switch content {
                case .loading: ProgressView(ui("Checking…")).frame(minHeight: 44)
                case .unavailable, .uncertain: recovery
                case .engines(let list): engines(list)
                case .stores(let list): stores(list)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(session.reload):\(retry):\(editing)") {
            guard eligible, !saving, !editing, content != .uncertain else { return }
            do {
                let value: Content
                if page == .shopping { value = .stores(try await client.shopping()) }
                else { value = .engines(try await client.webSearch()) }
                guard !Task.isCancelled, eligible, !saving, !editing, content != .uncertain else { return }
                content = value
            } catch {
                guard !Task.isCancelled, eligible, !saving, !editing, content != .uncertain else { return }
                content = .unavailable
                session.accessFailed(error, from: client)
            }
        }
        .sheet(isPresented: $editing) {
            if case .stores(let list) = content {
                WorkspaceZIPSettings(client: client, session: session, original: list) { editing = false }
            }
        }
    }

    private var engineName: String {
        if case .engines(let list) = content { return list.engine.title(ui) }
        return content == .loading ? ui("Checking…") : ui("Unavailable")
    }

    @ViewBuilder private var overview: some View {
        WorkspaceBrowserGroup(title: ui("Web")) {
            WorkspaceSettingLink(title: ui("Search"), id: "browser-search", value: engineName,
                                 leadingIcon: "magnifyingglass", detail: ui("How your agent searches the web")) { show(.search) }
            if session.index?.shoppingSettings == true {
                Theme.settingsDivider
                WorkspaceSettingLink(title: ui("Shopping stores"), id: "browser-shopping", leadingIcon: "dollarsign",
                                     detail: ui("Stores and ZIP code for deals")) { show(.shopping) }
            }
        }
        if AppModel.nativeAccessSettings {
            WorkspaceAccessView(page: .permissions, client: client, session: session, browserSaving: $saving)
        } else {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Browser permissions"), id: "browser-rules", external: true) { full("settings/browser") }
            }
        }
        WorkspaceBrowserGroup(title: ui("Cookies"),
                              note: ui("Clearing all sites may sign you out. You’ll confirm in the full workspace.")) {
            WorkspaceSettingLink(title: ui("Manage browser cookies"), id: "browser-cookies", external: true) { full("settings/browser") }
        }
    }

    private var recovery: some View {
        let uncertain = content == .uncertain
        let check: () -> Void = { content = .loading; retry += 1 }
        return WorkspaceSettingsCard {
            Text(uncertain ? ui("Save not confirmed. Check the result before making another change.") :
                    ui("Couldn’t load browser settings. Check the connection and try again."))
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 18).padding(.top, 14)
            Button(action: check) {
                Label(uncertain ? ui("Check result") : ui("Try Again"), systemImage: "arrow.clockwise")
                    .padding(.horizontal, 18).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.browser-check")
        }
    }

    @ViewBuilder private func engines(_ list: Search) -> some View {
        WorkspaceBrowserGroup(title: ui("Search with"), note: ui("Your provider may charge for searches.")) {
            ForEach(Search.Engine.allCases, id: \.self) { engine in
                if engine != .auto { Theme.settingsDivider }
                let selected = engine == list.engine
                let action: () -> Void = {
                    if !selected && list.available(engine) {
                        change(.engines(list)) { .engines(try await client.chooseSearch(engine, in: list)) }
                    }
                }
                Button(action: action) {
                    HStack(spacing: 12) {
                        Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                            .foregroundStyle(selected ? Theme.workspaceAccent : Theme.workspaceSecondary).accessibilityHidden(true)
                        label(engine.title(ui), detail: engine.detail(in: list, ui: ui))
                            .foregroundStyle(list.available(engine) ? Theme.text : Theme.workspaceSecondary)
                    }
                    .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(!list.available(engine))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("workspace.search-engine.\(engine.rawValue)")
            }
        }
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Manage search keys and server"), id: "browser-search-setup", external: true) {
                full("settings/websearch")
            }
        }
    }

    @ViewBuilder private func stores(_ list: Shopping) -> some View {
        WorkspaceBrowserGroup(title: ui("Stores with your own key"), note: ui("Keys stay on your computer. Changing a store won’t place an order.")) {
            ForEach(Shopping.Store.allCases, id: \.self) { store in
                if store != .bestbuy { Theme.settingsDivider }
                let name = store == .bestbuy ? "Best Buy" : "eBay"
                let source = list.sources[store]
                if source.keySaved {
                    let toggle: () -> Void = {
                        change(.stores(list)) { .stores(try await client.changeShopping(.store(store, !source.enabled), in: list)) }
                    }
                    Toggle(isOn: Binding(get: { source.enabled }, set: { if $0 != source.enabled { toggle() } })) {
                        label(name, detail: source.enabled && source.problem ? ui("The last search failed. Check the setup.") : ui("Key saved"))
                    }
                    .toggleStyle(WorkspaceSwitch(accent: session.palette))
                    .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 60)
                    .accessibilityIdentifier("workspace.shop-toggle.\(store.rawValue)")
                } else {
                    WorkspaceSettingLink(title: name, id: "shop-setup.\(store.rawValue)", value: ui("Set up"), external: true,
                                         detail: ui("Not set up")) { full("settings/shopping") }
                }
            }
        }
        WorkspaceBrowserGroup(title: ui("Location")) {
            WorkspaceSettingLink(title: ui("ZIP code"), id: "shop-postcode-edit",
                                 value: list.postcode.isEmpty ? ui("Not set up") : list.postcode,
                                 leadingIcon: "globe", detail: ui("For local prices and delivery. Optional.")) { editing = true }
        }
        if list.sources.bestbuy.keySaved || list.sources.ebay.keySaved {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Manage store keys"), id: "browser-store-setup", external: true) { full("settings/shopping") }
            }
        }
    }

    private func label(_ title: String, detail hint: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: title)
            Text(verbatim: hint).font(.system(size: detail)).foregroundStyle(Theme.workspaceSecondary)
        }
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func change(_ original: Content, save: @escaping () async throws -> Content) {
        guard eligible, !saving, !editing, original == content else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                let updated = try await save()
                if eligible { content = updated }
            } catch {
                guard eligible else { return }
                content = .uncertain
                session.accessFailed(error, from: client)
            }
        }
    }
}

private struct WorkspaceZIPSettings: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let dismiss: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15
    @State private var original: WorkspaceClient.Shopping
    @State private var code: String
    @State private var saving = false
    @State private var uncertain = false
    @State private var discard = false
    @State private var issue: LocalizedStringResource?
    @FocusState private var focused: Bool

    init(client: WorkspaceClient, session: WorkspaceSession, original: WorkspaceClient.Shopping, dismiss: @escaping () -> Void) {
        self.client = client
        self.session = session
        self.dismiss = dismiss
        _original = State(initialValue: original)
        _code = State(initialValue: original.postcode)
    }

    private var eligible: Bool { session.settingsPresented && session.uses(client) && session.index?.shoppingSettings == true }
    private var dirty: Bool { code != original.postcode }
    private var valid: Bool { WorkspaceClient.Shopping.validZIP(code) }
    private var canSave: Bool { eligible && !saving && (uncertain || valid && dirty) }

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: ui("Location"), closeID: "shop-zip-close", targetSize: 48) {
                if dirty { discard = true } else { dismiss() }
            }
            .disabled(saving)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(ui("ZIP code")).fontWeight(.medium)
                    TextField(ui("ZIP code"), text: $code)
                        #if os(iOS)
                        .keyboardType(.numberPad)
                        #endif
                        .textFieldStyle(.plain).autocorrectionDisabled().monospacedDigit().focused($focused)
                        .padding(.horizontal, 14).frame(minHeight: 48)
                        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle()).onTapGesture { focused = true }
                        .overlay {
                            if focused { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false) }
                        }
                        .accessibilityLabel(ui("ZIP code")).accessibilityIdentifier("workspace.shop-postcode")
                    Text(valid ? ui("Use a 5-digit US ZIP code for local prices and delivery. Leave it blank to remove it.") :
                            ui("Enter a 5-digit ZIP code."))
                        .foregroundStyle(valid ? Theme.workspaceSecondary : Theme.text)
                        .accessibilityIdentifier(valid ? "workspace.shop-hint" : "workspace.shop-invalid")
                    if let issue { Text(ui(issue)).fixedSize(horizontal: false, vertical: true) }
                    Button(action: submit) {
                        Text(saving ? ui("Working…") : uncertain ? ui("Check result") : ui("Save")).fontWeight(.semibold)
                            .fixedSize(horizontal: false, vertical: true).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(canSave ? Color.workspaceBackground : Theme.workspaceSecondary)
                            .background(canSave ? Theme.text : Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).disabled(!canSave)
                    .accessibilityIdentifier("workspace.shop-zip-save")
                }
                .disabled(saving).padding(.horizontal, 24).padding(.bottom, 24)
            }
        }
        .font(.system(size: size)).foregroundStyle(Theme.text).background(Theme.settingsBackground)
        .interactiveDismissDisabled(dirty || saving)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive, action: dismiss).accessibilityIdentifier("workspace.shop-discard")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.shop-keep")
        }
        #if os(macOS)
        .frame(width: 460, height: 334)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible).presentationCornerRadius(24)
        .presentationBackground(Theme.settingsBackground)
        #endif
    }

    private func submit() {
        guard canSave else { return }
        saving = true
        focused = false
        Task {
            defer { saving = false }
            do {
                if uncertain {
                    let latest = try await client.shopping()
                    guard eligible else { return }
                    original = latest
                    uncertain = false
                    if code != latest.postcode {
                        let value = latest.postcode.isEmpty ? ui("Not set up") : latest.postcode
                        issue = "Current setting: \(value). Your unsaved value is kept."
                        return
                    }
                } else {
                    _ = try await client.changeShopping(.postcode(code), in: original)
                }
                if eligible { dismiss() }
            } catch {
                guard eligible else { return }
                uncertain = true
                issue = "Save not confirmed. Check the result before making another change."
                session.accessFailed(error, from: client)
            }
        }
    }
}
