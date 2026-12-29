import SwiftUI

extension Theme {
    #if os(macOS)
    static let settingsBackground = Color(light: 0xFCFCFC, dark: 0x28292B)
    #else
    static let settingsBackground = Color(light: 0xF7F7F7, dark: 0x272829)
    #endif
    static let settingsCard = Color(light: 0xEAEAEA, dark: 0x424345)
    static let settingsRule = Color(light: 0xD5D5D5, dark: 0x555758)
    static var settingsDivider: some View {
        settingsRule.frame(height: 1).padding(.horizontal, 18).accessibilityHidden(true)
    }
}

struct WorkspaceSettingsCard<Content: View>: View {
    var verticalInset: CGFloat = 0
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0, content: content)
            .padding(.vertical, verticalInset)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16))
    }
}

private struct WorkspaceSettingLabel: View {
    let title: String
    var value: String?
    let symbol: String
    var symbolSize: CGFloat = 12
    var leadingIcon: String?
    var detail: String?
    @ScaledMetric(relativeTo: .caption) private var caption: CGFloat = 12
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            if let leadingIcon, !typeSize.isAccessibilitySize {
                Image(systemName: leadingIcon).font(.system(size: 16)).frame(width: 18)
                    .foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            }
            let stacked = typeSize >= .xxLarge
            let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                if let detail {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: title).fixedSize(horizontal: false, vertical: true)
                        Text(verbatim: detail).font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                } else { Text(verbatim: title).layoutPriority(1) }
                if !stacked { Spacer(minLength: 0) }
                if let value, !value.isEmpty { Text(verbatim: value).foregroundStyle(Theme.workspaceSecondary) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: symbol).font(.system(size: symbolSize, weight: .medium))
                .foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
        }
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 12).padding(.horizontal, 18).frame(minHeight: 56).contentShape(Rectangle())
    }
}

struct WorkspaceSettingLink: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    let id: String
    var value: String?
    var external = false
    var leadingIcon: String?
    var detail: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            WorkspaceSettingLabel(title: title, value: value, symbol: external ? "arrow.up.forward" : "chevron.right",
                                  leadingIcon: leadingIcon, detail: detail)
        }
        .buttonStyle(WorkspacePress())
        .accessibilityHint(external ? ui("Open full workspace") : "")
        .accessibilityIdentifier("workspace.\(id)")
    }
}

struct WorkspaceSettingsHeader: View {
    @Environment(\.workspaceStrings) private var ui
    let title: String
    var wide = false
    var list = false
    var back: (() -> Void)?
    var closeID = "settings-close"
    var targetSize: CGFloat = 44
    let close: () -> Void
    @ScaledMetric(relativeTo: .headline) private var heading: CGFloat = 18

    var body: some View {
        HStack(spacing: 4) {
            if let back {
                button(ui("Back"), icon: "chevron.left", id: "settings-back", action: back)
            } else if !wide && !list { Color.clear.frame(width: targetSize, height: targetSize).accessibilityHidden(true) }
            Text(verbatim: title).font(.system(size: min(heading, 26), weight: .semibold))
                .multilineTextAlignment(wide || list ? .leading : .center)
                .frame(maxWidth: .infinity, alignment: wide || list ? .leading : .center)
                .accessibilityAddTraits(.isHeader)
            button(ui("Close"), icon: "xmark", id: closeID, action: close)
                .keyboardShortcut(.cancelAction)
        }
        .padding(.leading, list ? 12 : wide && back == nil ? 24 : 8).padding(.trailing, list ? 12 : 8)
        .frame(minHeight: 60).padding(.top, wide ? 0 : 12)
    }

    private func button(_ title: String, icon: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 15, weight: .medium))
                .frame(width: wide ? 28 : 44, height: wide ? 28 : 44)
                .background(list ? Color.clear : Theme.settingsCard, in: Circle())
                .frame(width: targetSize, height: targetSize).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(title).help(title).accessibilityIdentifier("workspace.\(id)")
    }
}

private extension WorkspaceClient.SettingsSection {
    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .browser: "globe"
        case .services: "square.grid.2x2"
        case .secrets: "lock.shield"
        case .permissions: "hand.raised"
        case .security: "laptopcomputer.and.iphone"
        case .data: "lock"
        case .voice: "phone"
        case .help: "questionmark.circle"
        case .legal: "checkmark.shield"
        }
    }
}

struct WorkspaceSettingsView: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Section = WorkspaceClient.SettingsSection
    private enum Pane: Hashable {
        case general, language, voice, input, reading, services, store
        case access(WorkspaceAccessView.Page)
        case browser(WorkspaceBrowserSettings.Page)
        case data(WorkspaceDataSettings.Page)
        case setup(WorkspaceSetupSettings.Page)
        case reference(Section, URL)

        var section: Section {
            switch self {
            case .general, .language, .setup: .general
            case .browser: .browser
            case .services: .services
            case .store: .secrets
            case .access(.permissions): .permissions
            case .access(.devices): .security
            case .data: .data
            case .voice, .input, .reading: .voice
            case .reference(let section, _): section
            }
        }

        var parent: Pane? {
            switch self {
            case .language, .setup: .general
            case .browser(.search), .browser(.shopping): .browser(.overview)
            case .data(.privacy), .data(.archived): .data(.overview)
            case .input, .reading: .voice
            case .general, .browser(.overview), .services, .store, .access, .data(.overview), .voice, .reference: nil
            }
        }

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .input: ui("Voice input")
            case .reading: ui("Voice")
            case .language: ui("Language")
            case .browser(.search): ui("Search")
            case .browser(.shopping): ui("Shopping stores")
            case .store: ui("Secure credentials store")
            case .data(.privacy): ui("How your content is used")
            case .data(.archived): ui("Archived chats")
            case .setup(let page): page.title(ui)
            case .general, .browser(.overview), .services, .access, .data(.overview), .voice, .reference: section.title(ui)
            }
        }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var pane: Pane?
    @State private var choosingModel = false
    @State private var notifying = false
    @State private var routineEditor: WorkspaceClient.Routine?
    @State private var connectorCategory: WorkspaceClient.Connector.Category?
    @State private var access: WorkspaceAccessView.Page?
    #if os(macOS)
    @State private var help: WorkspaceRailHelp?
    #else
    @State private var reporting = false
    #endif
    @State private var readingHelp = true
    @State private var saving = false
    @State private var voiceName: String?
    @State private var readingName: String?
    @State private var hover: Section?
    @FocusState private var focused: Section?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var rowSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var compactSize: CGFloat = 16
    @ScaledMetric(relativeTo: .footnote) private var caption: CGFloat = 12

    private var busy: Bool { saving || session.saving || session.sending }
    private var current: Bool { session.uses(client) && session.settingsPresented && session.index?.settingsSections.isEmpty == false }
    private var offersSignOut: Bool { index.signOutReview && AppModel.nativeHostSwitch && client.matchesAccessHost(session.host) }

    var body: some View {
        Group {
            #if os(macOS)
            GeometryReader { bounds in
                ZStack {
                    Button(action: close) {
                        Color.black.opacity(scheme == .dark ? 0.4 : 0.1).ignoresSafeArea().contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityHidden(true).disabled(busy)
                    layout(wide: bounds.size.width >= 900 && !typeSize.isAccessibilitySize,
                           shortcuts: index.desktopShell && bounds.size.width >= 768)
                        .frame(width: min(800, max(1, bounds.size.width - 32)), height: min(600, max(1, bounds.size.height - 40)))
                        .background(Theme.settingsBackground)
                        .clipShape(RoundedRectangle(cornerRadius: 32, style: .circular))
                }
            }
            #else
            layout(wide: false).presentationBackground(Theme.settingsBackground)
            #endif
        }
        .font(.system(size: rowSize)).foregroundStyle(Theme.text)
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
        .accessibilityIdentifier("workspace.settings-panel").accessibilityAction(.escape, close)
        .interactiveDismissDisabled(busy)
        .onChange(of: pane) { _, value in if value != .services { connectorCategory = nil } }
        .sheet(isPresented: $choosingModel) { WorkspaceModelPicker(session: session, forNewChats: true) }
        .sheet(isPresented: $notifying) { WorkspaceNotificationSettings(client: client, session: session) { notifying = false } }
        .sheet(item: $routineEditor) { item in
            WorkspaceRoutineEditor(item: item, client: client, session: session) { routineEditor = nil }
        }
        .sheet(item: $access) { WorkspaceAccessView(page: $0, client: client, session: session) }
        #if os(macOS)
        .sheet(item: $help) { WorkspaceRailHelpView(item: $0) }
        #else
        .alert(ui("Report an issue"), isPresented: $reporting) {
            Button(ui("OK"), role: .cancel) {}.accessibilityIdentifier("workspace.report-close")
        } message: {
            Text(ui("A support submission channel is not configured for this preview. Nothing will be sent."))
        }
        #endif
    }

    private func close() {
        if !busy { session.settingsPresented = false }
    }

    private func full(_ path: String) {
        guard current, !busy else { return }
        close()
        session.openFull(path)
    }

    private func layout(wide: Bool, shortcuts: Bool = false) -> some View {
        let page = pane ?? (wide ? .general : nil)
        return HStack(spacing: 0) {
            if wide || page == nil {
                navigation(wide: wide, page: page)
                    .frame(width: wide ? 224 : nil)
                    .disabled(busy)
            }
            if case .access(let destination) = page {
                WorkspaceAccessView(page: destination, client: client, session: session,
                                    panel: .init(wide: wide, saving: $saving, back: { pane = nil }, close: close, full: full))
                    .id(destination)
                    .disabled(busy)
            } else if let page {
                let category = page == .services ? connectorCategory : nil
                VStack(spacing: 0) {
                    WorkspaceSettingsHeader(title: category?.title(ui) ?? page.title(ui), wide: wide,
                        back: category != nil || page.parent != nil || !wide ? {
                            if category != nil { connectorCategory = nil } else { pane = page.parent }
                        } : nil, close: close)
                        .disabled(busy)
                    if page == .services {
                        WorkspaceConnectorSettings(client: client, session: session, category: $connectorCategory, wide: wide, full: full)
                            .disabled(busy)
                    } else if page == .input {
                        WorkspaceVoiceOptions(client: client, session: session, saving: $saving, polished: true) {
                            full("settings/voiceinput")
                        }
                    } else {
                        ScrollView {
                            VStack(alignment: .leading, spacing: page == .voice ? 24 : 20) {
                                if case .reference(let section, let url) = page {
                                    reference(section, url: url, shortcuts: shortcuts)
                                } else if case .browser(let child) = page {
                                    WorkspaceBrowserSettings(page: child, client: client, session: session, saving: $saving,
                                                             show: { pane = .browser($0) }, full: full)
                                } else if page == .store {
                                    WorkspaceStoreSettings(client: client, session: session, full: full)
                                } else if case .data(let child) = page {
                                    WorkspaceDataSettings(page: child, client: client, session: session, saving: $saving,
                                                          show: { pane = .data($0) }, full: full)
                                } else if case .setup(let child) = page {
                                    WorkspaceSetupSettings(page: child, client: client, session: session, full: full)
                                } else if page == .language { language }
                                else if page == .voice { voice }
                                else if page == .reading {
                                    if index.readingVoices {
                                        WorkspaceReadingOptions(client: client, session: session, saving: $saving)
                                    } else {
                                        WorkspaceSettingLink(title: ui("Read aloud"), id: "settings-voices", external: true) {
                                            full("settings/voice")
                                        }
                                    }
                                }
                                else { general(wide: wide) }
                            }
                            .padding(.horizontal, wide ? 24 : 20).padding(.bottom, 24)
                        }
                        .id(page)
                        .disabled(busy)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func accessPage(_ section: Section) -> WorkspaceAccessView.Page? {
        AppModel.nativeAccessSettings && client.device != nil ? WorkspaceAccessView.Page(rawValue: section.path) : nil
    }

    private func detail(_ section: Section) -> Pane? {
        if index.accessPanels, let destination = accessPage(section) { return .access(destination) }
        switch section {
        case .general: return .general
        case .browser where index.browserSettings: return .browser(.overview)
        case .services where index.connectorSettings: return .services
        case .secrets where index.storeSettings: return .store
        case .data where index.dataSettings: return .data(.overview)
        case .voice where index.voiceInput || index.readingVoices: return .voice
        default:
            guard AppModel.nativeSettingsSupport, let url = index.reference(for: section) else { return nil }
            return .reference(section, url)
        }
    }

    private func choose(_ section: Section) {
        guard current, !busy else { return }
        if section == .services { connectorCategory = nil }
        if let page = detail(section) { pane = page }
        else if let page = accessPage(section) { access = page }
        else { full(section.path) }
    }

    private func navigation(wide: Bool, page: Pane?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if wide {
                Text(ui("Settings")).font(.system(size: 18, weight: .semibold))
                    .padding(.leading, 24).frame(height: 60).accessibilityAddTraits(.isHeader)
            } else {
                WorkspaceSettingsHeader(title: ui("Settings"), list: true, close: close)
                    .padding(.bottom, 6)
            }
            ScrollView {
                VStack(spacing: wide ? 4 : 0) {
                    ForEach(index.settingsSections) { section in
                        let selected = page?.section == section
                        let external = detail(section) == nil && accessPage(section) == nil
                        Button { choose(section) } label: {
                            HStack(spacing: wide ? 11 : 12) {
                                Image(systemName: section.symbol).font(.system(size: 15))
                                    .frame(width: 16).accessibilityHidden(true)
                                Text(verbatim: section.title(ui)).multilineTextAlignment(.leading)
                                    .font(.system(size: wide ? rowSize : compactSize))
                                Spacer(minLength: 0)
                                if external {
                                    Image(systemName: "arrow.up.forward").font(.system(size: 12))
                                        .foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
                                }
                            }
                            .padding(.horizontal, wide ? 10 : 12).padding(.vertical, wide ? 4 : 10)
                            .frame(minHeight: wide ? 32 : 48).contentShape(Rectangle())
                            .overlay(alignment: .top) {
                                if !wide, section != .general {
                                    Theme.outline.frame(height: 1).padding(.leading, 48).allowsHitTesting(false)
                                }
                            }
                            .background(selected ? Theme.settingsCard : hover == section ? Theme.settingsRule.opacity(0.45) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 12))
                            .overlay {
                                if focused == section {
                                    RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.workspaceAccent, lineWidth: 2)
                                }
                            }
                        }
                        .buttonStyle(WorkspacePress()).focused($focused, equals: section)
                        .onHover { hover = $0 ? section : nil }
                        .animation(reduced ? nil : .easeOut(duration: 0.1), value: hover == section)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityHint(external ? ui("Open full workspace") : "")
                        .accessibilityIdentifier("workspace.destination.\(section.path)")
                    }
                }
                .background(wide ? Color.clear : Theme.surface, in: RoundedRectangle(cornerRadius: 24))
                .padding(.horizontal, 16)
                if typeSize.isAccessibilitySize { footer(wide: false).padding(.top, 20) }
            }
            if !typeSize.isAccessibilitySize { footer(wide: wide).padding(.top, 8) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .trailing) {
            if wide { Color(light: 0xE4E4E4, dark: 0x424345).frame(width: 1).accessibilityHidden(true) }
        }
    }

    private func footer(wide: Bool) -> some View {
        VStack(spacing: 0) {
            if offersSignOut {
                let held = session.holdsSignOut
                let review = {
                    if current, !busy, !session.holdsSignOut, session.index?.signOutReview == true, offersSignOut {
                        full("settings?review=logout")
                    }
                }
                VStack(alignment: .leading, spacing: 4) {
                    if held {
                        Text(ui("Finish drafts, uploads and pending checks before logging out."))
                            .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
                            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 10)
                            .accessibilityIdentifier("workspace.signout-held")
                    }
                    Button(action: review) {
                        HStack(spacing: 10) {
                            Image(systemName: "rectangle.portrait.and.arrow.right").font(.system(size: 15)).accessibilityHidden(true)
                            Text(ui("Review sign-out")).multilineTextAlignment(.leading)
                                .font(.system(size: wide ? 13 : rowSize)).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Image(systemName: "arrow.up.forward").font(.system(size: 12)).accessibilityHidden(true)
                        }
                        .padding(.horizontal, wide ? 10 : 12).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: wide ? 44 : 48, alignment: .leading)
                        .background(wide ? Color.clear : Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                        .contentShape(Rectangle()).foregroundStyle(held ? Theme.workspaceSecondary : Theme.text)
                    }
                    .buttonStyle(WorkspacePress()).disabled(held).accessibilityIdentifier("workspace.review-signout")
                    .accessibilityHint(ui("Open the full workspace to review logging out on this device."))
                }
                .padding(.horizontal, 16).padding(.bottom, wide ? 0 : 8)
            }
            fullWorkspace(wide: wide)
        }
    }

    private func fullWorkspace(wide: Bool) -> some View {
        Button { full("settings") } label: {
            Label(ui("Open full workspace"), systemImage: "arrow.up.forward")
                .font(.system(size: wide ? 13 : rowSize)).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, wide ? 10 : 12)
                .frame(maxWidth: .infinity, minHeight: wide ? (offersSignOut ? 44 : 36) : 48, alignment: .leading)
                .background(wide ? Color.clear : Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.horizontal, 16).padding(.bottom, 14)
        .accessibilityIdentifier("workspace.settings-full")
    }

    @ViewBuilder private func general(wide: Bool) -> some View {
        if let notice = session.notice { Text(ui(notice)).font(.callout) }
        WorkspaceAppearance.Controls(client: client, session: session, wide: wide, language: { pane = .language }) {
            full("settings/general")
        }
        if let enabled = session.index?.automaticHelp {
            WorkspaceSettingsCard {
                Toggle(isOn: Binding(get: { session.index?.automaticHelp ?? enabled }, set: session.changeAutomaticHelp)) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(ui("Automatic help"))
                        Text(enabled ? ui("Get relevant updates when something changes. Your reminders and schedules are separate.") :
                                ui("Automatic suggestions are paused. Reminders and scheduled tasks still run."))
                            .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .toggleStyle(WorkspaceSwitch(accent: session.palette))
                .padding(.horizontal, 18).padding(.vertical, 14).frame(minHeight: 56)
                .disabled(readingHelp || session.loading).accessibilityIdentifier("workspace.automatic-help")
            }
            .task {
                readingHelp = true
                await session.refreshAutomaticHelp()
                readingHelp = false
            }
        }
        if let shown = session.index?.showActivity {
            WorkspaceSettingsCard {
                Toggle(isOn: Binding(get: { session.index?.showActivity ?? shown }, set: session.changeShowActivity)) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(ui("Show activity"))
                        Text(ui("List the steps taken for each request in a chat. When this is off, a chat shows only the replies."))
                            .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .toggleStyle(WorkspaceSwitch(accent: session.palette))
                .padding(.horizontal, 18).padding(.vertical, 14).frame(minHeight: 56)
                .disabled(session.loading || session.saving).accessibilityIdentifier("workspace.show-activity")
            }
        }
        if index.notificationSettings {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Notifications on this device"), id: "settings-notifications") {
                    if current, !busy, session.index?.notificationSettings == true { notifying = true }
                }
            }
        }
        if index.routineSettings {
            WorkspaceRoutineSettings(client: client, session: session, saving: $saving, editing: $routineEditor)
        }
        if index.finishedLine || index.runLimits {
            WorkspaceTaskPreferences(client: client, session: session, index: index, saving: $saving, polished: true)
        }
        VStack(alignment: .leading, spacing: 8) {
            Text(ui("Advanced local setup")).font(.system(size: rowSize))
                .foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Models"), id: "destination.settings/models",
                                     value: index.defaultModel?.modelId, external: !index.modelChoice) {
                    if index.modelChoice { choosingModel = true } else { full("settings/models") }
                }
                if index.setupUsage { setupLink(.usage) }
                setupLink(.connections, session.host.name)
                setupLink(.profile)
                setupLink(.repositories)
                setupLink(.about)
            }
        }
    }

    @ViewBuilder private func setupLink(_ page: WorkspaceSetupSettings.Page, _ value: String? = nil) -> some View {
        let key = page.rawValue
        Theme.settingsDivider
        WorkspaceSettingLink(title: page.title(ui), id: "destination.settings/\(key)", value: value, external: !index.setupSettings) {
            if index.setupSettings { pane = .setup(page) }
            else { full("settings/" + key) }
        }
    }

    private func reference(_ section: Section, url: URL, shortcuts: Bool) -> some View {
        let legal = section == .legal
        return VStack(alignment: .leading, spacing: legal ? 20 : 24) {
            if legal {
                Text(ui("AI responses can be inaccurate. Check important information before acting on it."))
                    .font(.system(size: caption)).fixedSize(horizontal: false, vertical: true).frame(minHeight: 20)
                    .accessibilityIdentifier("workspace.legal-warning")
            }
            WorkspaceSettingsCard(verticalInset: legal ? 0 : 6) {
                Link(destination: url) {
                    WorkspaceSettingLabel(title: legal ? ui("Open-source license") : ui("Help center"), symbol: "arrow.up.forward")
                }
                .buttonStyle(WorkspacePress()).foregroundStyle(Theme.text)
                .accessibilityHint(ui("Open in browser"))
                .accessibilityIdentifier(legal ? "workspace.license" : "workspace.help-center")
                .modifier(WorkspaceLinkReview())
                #if os(macOS)
                if !legal && shortcuts {
                    Theme.settingsDivider
                    WorkspaceSettingLink(title: WorkspaceRailHelp.shortcuts.title(ui), id: "settings-shortcuts") { help = .shortcuts }
                }
                #endif
            }
            if !legal {
                WorkspaceSettingsCard(verticalInset: 6) {
                    Button {
                        #if os(macOS)
                        help = .report
                        #else
                        reporting = true
                        #endif
                    } label: {
                        WorkspaceSettingLabel(title: ui("Report an issue"), symbol: "ladybug", symbolSize: 16)
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.report")
                }
            }
        }
        .disabled(!current)
    }

    @ViewBuilder private var language: some View {
        Text(ui("Applies only on this device. Your messages won’t be translated."))
            .fixedSize(horizontal: false, vertical: true).frame(minHeight: 20)
        if let appearance = session.appearance, appearance.offersLanguage {
            WorkspaceSettingsCard(verticalInset: 6) {
                ForEach(WorkspaceAppearance.Language.allCases, id: \.self) { option in
                    let selected = appearance.language == option
                    Button {
                        guard !selected else { return }
                        Task {
                            guard current, pane == .language, session.appearance == appearance else { return }
                            await session.checkAppearance(using: client, choosing: .language(option))
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Text(verbatim: option.title(ui)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Circle().strokeBorder(selected ? Theme.text : Theme.workspaceSecondary, lineWidth: selected ? 6 : 2)
                                .frame(width: 24, height: 24)
                                .accessibilityHidden(true)
                        }
                        .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("workspace.language.\(option.rawValue)")
                }
            }
            .disabled(session.appearanceStatus != .idle || session.loading)
        }
        if session.appearanceStatus == .checking {
            ProgressView(ui("Checking…")).frame(minHeight: 44)
        } else if session.appearanceStatus == .unavailable || session.appearance?.offersLanguage != true {
            WorkspaceSettingsCard {
                Text(ui("Couldn’t confirm the language. Return to the chat, finish any edits and check again."))
                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 18).padding(.top, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { Task { await session.checkAppearance(using: client) } } label: {
                    HStack(spacing: 12) {
                        Text(ui("Check result")).fontWeight(.medium)
                        Spacer(minLength: 0)
                        Image(systemName: "arrow.clockwise").accessibilityHidden(true)
                    }
                    .padding(.horizontal, 18).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.language-check")
                Theme.settingsDivider
                WorkspaceSettingLink(title: ui("Open full workspace"), id: "language-full", external: true) {
                    full("settings/general")
                }
            }
        }
    }

    @ViewBuilder private var voice: some View {
        if index.voiceInput {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Voice input"), id: "destination.settings/voiceinput", value: voiceName) {
                    if current, index.voiceInput { pane = .input }
                }
            }
            .task {
                voiceName = nil
                do {
                    let choice = try await client.voiceSettings().checked()
                    guard !Task.isCancelled, current else { return }
                    voiceName = WorkspaceVoiceOptions.name(choice.engine, ui: ui)
                } catch {
                    guard !Task.isCancelled, current else { return }
                    voiceName = ui("Unavailable")
                    session.accessFailed(error, from: client)
                }
            }
        }
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Read aloud"), id: "settings-voices",
                                 value: index.readingVoices ? readingName ?? ui("Checking…") : nil, external: !index.readingVoices) {
                if current, index.readingVoices { pane = .reading }
                else { full("settings/voice") }
            }
        }
        .task(id: session.reload) {
            readingName = nil
            guard current, index.readingVoices else { return }
            do {
                let list = try await client.readingVoices()
                guard !Task.isCancelled, current, session.index?.readingVoices == true else { return }
                if let choice = list.current(in: ui) {
                    readingName = list.selected == nil ? "\(choice.name) · \(ui("Default"))" : choice.name
                } else { readingName = ui("Unavailable") }
            } catch {
                guard !Task.isCancelled, current else { return }
                readingName = ui("Unavailable")
                session.accessFailed(error, from: client)
            }
        }
    }
}

private struct WorkspaceStoreSettings: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let full: (String) -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .footnote) private var caption: CGFloat = 13
    @State private var list: WorkspaceClient.StoreOverview?
    @State private var retry = 0
    @State private var failed = false

    private var eligible: Bool {
        phase == .active && session.uses(client) && session.settingsPresented &&
            session.index?.storeSettings == true && client.matchesAccessHost(session.host)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if !eligible { Text(ui("This item is unavailable.")) }
            else if failed {
                WorkspaceSettingsCard {
                    WorkspaceSettingLink(title: ui("Try Again"), id: "store-retry",
                                         detail: ui("Couldn’t check saved websites. No passwords were changed.")) { retry += 1 }
                }
            } else if let list {
                let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    Text(ui("Store website passwords on this computer.")).fixedSize(horizontal: false, vertical: true)
                    if typeSize < .xxLarge { Spacer(minLength: 0) }
                    Button(action: add) {
                        HStack(spacing: 6) {
                            Text(ui("Add"))
                            Image(systemName: "arrow.up.forward").font(.system(size: 12)).accessibilityHidden(true)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 8)
                        .foregroundStyle(session.palette == .auto ? Color.workspaceBackground : session.palette.ink)
                        .background(session.palette.fill, in: Capsule()).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.store-add")
                    .accessibilityHint(ui("Open full workspace"))
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text(ui("Passwords")).fontWeight(.medium).foregroundStyle(Theme.workspaceSecondary)
                        .accessibilityAddTraits(.isHeader)
                    if list.passwords.isEmpty {
                        Text(ui("No website passwords saved.")).foregroundStyle(Theme.workspaceSecondary)
                            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.store-empty")
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(list.passwords) { entry in
                                if entry.id != list.passwords.first?.id { Theme.settingsDivider }
                                WorkspaceSettingLink(title: entry.site, id: "store-website.\(entry.id)", external: true, leadingIcon: "globe",
                                                     detail: dependencies(entry.connectedServices)) {
                                    if eligible { full(entry.settingsPath) }
                                }
                                .privacySensitive()
                            }
                        }
                        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16))
                    }
                }
                if list.macLogin == .saved || list.macLogin == .unavailable {
                    WorkspaceSettingsCard {
                        WorkspaceSettingLink(title: ui("This Mac"), id: "store-mac", external: true, leadingIcon: "desktopcomputer",
                                             detail: list.macLogin == .saved ? ui("Mac login password in Keychain") :
                                                ui("Couldn’t check the Mac login. Reconnect the Mac to check again.")) {
                            if eligible { full("settings/secrets") }
                        }
                    }
                }
                Text(ui("Website passwords stay in private files on this computer. Saving one doesn’t sign you in or grant access."))
                    .font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                WorkspaceSettingsCard {
                    if session.index?.storeExtensions == true {
                        WorkspaceSettingLink(title: ui("Browser extensions"), id: "store-extensions", external: true) {
                            if eligible { full("settings/secrets?review=extensions") }
                        }
                        Theme.settingsDivider
                    }
                    WorkspaceSettingLink(title: ui("Advanced API and generic secrets"), id: "store-advanced", external: true) {
                        if eligible { full("settings/secrets?review=advanced") }
                    }
                }
            } else { ProgressView(ui("Checking…")).frame(minHeight: 44) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(eligible):\(retry):\(session.reload):\(session.storeRevision):\(session.computerRevision)") {
            guard eligible else { list = nil; return }
            failed = false
            do {
                let result = try await client.storeOverview()
                guard eligible, !Task.isCancelled else { return }
                list = result
            } catch {
                guard eligible, !Task.isCancelled else { return }
                list = nil
                failed = true
                session.accessFailed(error, from: client)
            }
        }
    }

    private func dependencies(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count == 1 ? ui("1 dependent connection") : ui("\(count.formatted()) dependent connections")
    }

    private func add() {
        guard eligible, list != nil else { return }
        full("settings/secrets?review=add")
    }
}

private struct WorkspaceNotificationSettings: View {
    private enum Status {
        case editing, reading, saving, saved, checked, unavailable, unconfirmed, conflict
        var busy: Bool { self == .reading || self == .saving }
        var needsCheck: Bool { self == .unavailable || self == .unconfirmed || self == .conflict }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let dismiss: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focused: Bool
    @State private var original: WorkspaceClient.ReminderPreference?
    @State private var status = Status.editing
    @State private var text = ""
    @State private var discard = false
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15

    private var eligible: Bool {
        session.settingsPresented && session.uses(client) && session.index?.notificationSettings == true
    }
    private var planning: Bool { eligible && session.index?.proactiveAgent == true }
    private var dirty: Bool { original != nil && text != (original?.time ?? "") }
    private var valid: Bool { text.isEmpty || WorkspaceClient.ReminderPreference.valid(text) }
    private var canSave: Bool { planning && dirty && valid && !status.busy && !status.needsCheck }

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: ui("Notifications"), closeID: "notice-close", targetSize: 48) {
                if dirty { discard = true } else { dismiss() }
            }
            .disabled(status.busy)
            ScrollView {
                VStack(spacing: 20) {
                    if planning {
                        form
                        Theme.settingsRule.frame(height: 1).accessibilityHidden(true)
                    }
                    VStack(spacing: 12) {
                        Text(ui("Stay notified")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                        Text(ui("This app can’t send system notifications for this workspace."))
                            .accessibilityIdentifier("workspace.notice-device")
                        Text(ui("Check Activity for updates.")).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.bottom, 24)
            }
        }
        .font(.system(size: size)).foregroundStyle(Theme.text)
        .background(Theme.settingsBackground)
        .interactiveDismissDisabled(dirty || status.busy)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive, action: dismiss).accessibilityIdentifier("workspace.reminder-discard")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.reminder-keep")
        }
        .task(id: planning) {
            if !planning {
                focused = false
                if status.busy { status = .unavailable }
            } else if original == nil { await load() }
        }
        #if os(macOS)
        .frame(width: 560, height: planning ? 448 : 228)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible).presentationCornerRadius(24)
        .presentationBackground(Theme.settingsBackground)
        #endif
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ui("Default reminder time")).fontWeight(.medium)
            let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                TextField("HH:mm", text: $text, prompt: Text(verbatim: "HH:mm").foregroundStyle(Theme.workspaceSecondary))
                    .textFieldStyle(.plain).monospacedDigit().focused($focused)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .keyboardType(.numbersAndPunctuation)
                    #endif
                    .onSubmit { focused = false }
                    .onChange(of: text) { _, _ in if status == .saved || status == .checked { status = .editing } }
                    .padding(.horizontal, 14).frame(maxWidth: typeSize >= .xxLarge ? .infinity : 180, minHeight: 48)
                    .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 12))
                    .contentShape(Rectangle()).onTapGesture { focused = true }
                    .overlay {
                        if focused { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false) }
                    }
                    .disabled(original == nil || status.busy)
                    .accessibilityLabel(ui("Default reminder time")).accessibilityIdentifier("workspace.reminder-time")
                Button(action: clear) {
                    Text(ui("Ask each time")).fontWeight(.medium).multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.vertical, 8)
                        .frame(minHeight: 48).background(Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).disabled(status.busy || text.isEmpty)
                .foregroundStyle(text.isEmpty ? Theme.workspaceSecondary : Theme.text)
                .accessibilityIdentifier("workspace.reminder-clear")
            }
            Text(ui("For new plans in this workspace with a date but no time. Leave blank to ask each time."))
                .fixedSize(horizontal: false, vertical: true).foregroundStyle(Theme.workspaceSecondary)
            if !valid {
                Text(ui("Enter a 24-hour time, for example 08:45."))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.reminder-invalid")
            }
            feedback
            if status.needsCheck {
                Button(action: check) { actionLabel(ui("Check current setting"), enabled: true) }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.reminder-check")
            } else {
                Button(action: save) { actionLabel(ui("Save"), enabled: canSave) }
                    .buttonStyle(WorkspacePress()).disabled(!canSave).accessibilityIdentifier("workspace.reminder-save")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func actionLabel(_ label: String, enabled: Bool) -> some View {
        Text(verbatim: label).fontWeight(.semibold).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(enabled ? Color.workspaceBackground : Theme.workspaceSecondary)
            .background(enabled ? Theme.text : Theme.settingsCard, in: Capsule()).contentShape(Capsule())
    }

    @ViewBuilder private var feedback: some View {
        switch status {
        case .reading: ProgressView(ui("Checking…"))
        case .saving: ProgressView(ui("Saving…"))
        case .unavailable: Text(ui("Couldn’t check the reminder time. Reconnect and try again."))
        case .conflict: Text(ui("This setting changed. Check the current time before saving."))
        case .unconfirmed: Text(ui("Save not confirmed. Check the result before making another change."))
        case .saved: Text(ui("Reminder setting saved.")).accessibilityIdentifier("workspace.reminder-saved")
        case .checked:
            if dirty {
                let current = original?.time ?? ui("Ask each time")
                Text(ui("Current setting: \(current). Your unsaved value is kept."))
            } else { Text(ui("Current setting checked.")) }
        case .editing: EmptyView()
        }
    }

    private func clear() {
        focused = false
        text = ""
    }

    private func check() {
        guard planning, !status.busy else { return }
        focused = false
        Task { await load() }
    }

    private func load() async {
        guard planning, !status.busy else { return }
        status = .reading
        do {
            let latest = try await client.reminderPreference()
            guard !Task.isCancelled, planning else { return }
            let initial = original == nil
            original = latest
            if initial { text = latest.time ?? "" }
            status = initial ? .editing : .checked
        } catch {
            guard !Task.isCancelled, planning else { return }
            status = .unavailable
            session.accessFailed(error, from: client)
        }
    }

    private func save() {
        guard canSave, let previous = original else { return }
        let next = text.isEmpty ? nil : text
        focused = false
        status = .saving
        Task {
            do {
                let confirmed = try await client.setReminderTime(next, replacing: previous)
                guard planning else { return }
                original = confirmed
                status = .saved
            } catch {
                guard planning else { return }
                status = (error as? ComputerAPI.Failure)?.status == 409 ? .conflict : .unconfirmed
                session.accessFailed(error, from: client)
            }
        }
    }
}

private struct WorkspaceReadingOptions: View {
    private enum StateOfList {
        case checking, ready(WorkspaceClient.ReadingVoices), unavailable, uncertain
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var saving: Bool
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.scenePhase) private var phase
    @State private var state = StateOfList.checking
    @State private var refresh = 0
    @State private var query = ""
    @FocusState private var searching: Bool
    @ScaledMetric(relativeTo: .footnote) private var caption: CGFloat = 12

    private var eligible: Bool {
        session.uses(client) && session.settingsPresented && session.index?.readingVoices == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            switch state {
            case .checking: ProgressView(ui("Checking…")).frame(minHeight: 44)
            case .unavailable:
                issue(ui("Couldn’t load voices. Check the connection and try again."), id: "voice-unavailable")
            case .uncertain:
                issue(ui("Couldn’t confirm the change. Check which option is selected before trying again."), id: "voice-unknown", uncertain: true)
            case .ready(let list):
                if list.voices.isEmpty { issue(ui("There are no reading voices on this Host yet."), id: "voice-empty") }
                else { choices(list) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(WorkspaceReadingOutput(session: session, playing: .constant(false)))
        .task(id: refresh) {
            guard eligible, !saving else { return }
            state = .checking
            do {
                let list = try await client.readingVoices()
                guard !Task.isCancelled, eligible else { return }
                state = .ready(list)
                if session.reader.offer?.voice != (list.selected ?? "") { await session.reader.prepare(in: session) }
            } catch {
                guard !Task.isCancelled, eligible else { return }
                state = .unavailable
                session.accessFailed(error, from: client)
            }
        }
        .onChange(of: session.reload) { _, _ in
            if !saving, case .ready = state { refresh += 1 }
        }
        .onChange(of: eligible) { _, current in if !current { session.reader.stop() } }
        .onChange(of: query) { _, _ in session.reader.stop() }
        .onDisappear { session.reader.stop() }
    }

    private func issue(_ message: String, id: String, uncertain: Bool = false) -> some View {
        let retry: () -> Void = { if eligible, !saving { refresh += 1 } }
        return WorkspaceSettingsCard {
            Text(verbatim: message).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 18).padding(.top, 14)
                .accessibilityIdentifier("workspace.\(id)")
            Button(action: retry) {
                HStack(spacing: 12) {
                    Text(uncertain ? ui("Check result") : ui("Try Again")).fontWeight(.medium)
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.clockwise").accessibilityHidden(true)
                }
                .padding(.horizontal, 18).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress())
            .accessibilityIdentifier(uncertain ? "workspace.voice-choice-check" : "workspace.voice-list-retry")
        }
    }

    @ViewBuilder private func choices(_ list: WorkspaceClient.ReadingVoices) -> some View {
        let selected = list.current(in: ui)?.id
        let matches = list.matching(query, ui: ui)
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            TextField(ui("Search voices"), text: $query, prompt: Text(ui("Search voices")).foregroundColor(Theme.workspaceSecondary))
                .textFieldStyle(.plain).autocorrectionDisabled().focused($searching)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .frame(minHeight: 44).accessibilityLabel(ui("Search voices")).accessibilityIdentifier("workspace.voice-search")
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Clear search")).accessibilityIdentifier("workspace.voice-search-clear")
            }
        }
        .padding(.leading, 14).padding(.trailing, query.isEmpty ? 14 : 0).frame(minHeight: 44)
        .background(Theme.settingsCard, in: Capsule())
        .overlay {
            if searching {
                Capsule().strokeBorder(Theme.workspaceAccent, lineWidth: 2).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        if list.selected != nil && selected == nil {
            Text(ui("Your saved voice is no longer available. Choose another voice."))
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.voice-missing")
        }
        if saving { ProgressView(ui("Saving voice…")) }
        if matches.isEmpty {
            Text(ui("No matching voices. Try a different name or language."))
                .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.voice-no-matches")
        } else {
            WorkspaceSettingsCard(verticalInset: 5) {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(matches) { voice in
                        if voice.id != matches.first?.id { Theme.settingsDivider }
                        row(voice, in: list, selected: selected == voice.id)
                    }
                }
            }
        }
    }

    @ViewBuilder private func row(_ voice: WorkspaceClient.ReadingVoice, in list: WorkspaceClient.ReadingVoices, selected: Bool) -> some View {
        let reader = session.reader
        let active = reader.sample == voice.id
        let preview: () -> Void = {
            guard eligible, phase == .active, !saving else { return }
            searching = false
            reader.preview(voice, from: list, in: session)
        }
        let select: () -> Void = { choose(voice, in: list) }
        HStack(spacing: 2) {
            Button(action: preview) {
                Group {
                    if active && reader.playback == nil { ProgressView().controlSize(.small) }
                    else { Image(systemName: active ? "stop.fill" : "play.fill").font(.system(size: 12)) }
                }
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress())
            .accessibilityLabel(active ? ui("Stop previewing \(voice.name)") : ui("Preview \(voice.name)"))
            .accessibilityIdentifier("workspace.voice-preview.\(voice.id)")
            Button(action: select) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: voice.name)
                        let detail = [voice.description, voice.languageName(ui), selected && list.selected == nil ? ui("Default") : ""]
                            .filter { !$0.isEmpty }.joined(separator: " · ")
                        if !detail.isEmpty {
                            Text(verbatim: detail).font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    Image(systemName: "checkmark").opacity(selected ? 1 : 0).frame(width: 20).accessibilityHidden(true)
                }
                .padding(.vertical, 8).frame(minHeight: 54).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("workspace.voice-choose.\(voice.id)")
        }
        .padding(.leading, 12).padding(.trailing, 18)
        if reader.failedSample == voice.id {
            Text(ui("Couldn’t play this voice. Check the connection and try again."))
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 18).padding(.bottom, 12)
                .accessibilityIdentifier("workspace.voice-sample-error")
        }
    }

    private func choose(_ voice: WorkspaceClient.ReadingVoice, in list: WorkspaceClient.ReadingVoices) {
        guard eligible, phase == .active, !saving, list.selected != voice.id else { return }
        searching = false
        session.reader.stop()
        saving = true
        Task {
            defer { saving = false }
            do {
                let latest = try await client.selectVoice(voice, in: list)
                guard eligible else { return }
                state = .ready(latest)
                await session.reader.prepare(in: session)
            } catch {
                guard eligible else { return }
                state = .uncertain
                session.accessFailed(error, from: client)
            }
        }
    }
}
