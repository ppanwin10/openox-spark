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
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            let stacked = typeSize >= .xxLarge
            let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Text(verbatim: title).layoutPriority(1)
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
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            WorkspaceSettingLabel(title: title, value: value, symbol: external ? "arrow.up.forward" : "chevron.right")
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
    let close: () -> Void
    @ScaledMetric(relativeTo: .headline) private var heading: CGFloat = 18

    var body: some View {
        HStack(spacing: 4) {
            if let back {
                button(ui("Back"), icon: "chevron.left", id: "settings-back", action: back)
            } else if !wide && !list { Color.clear.frame(width: 44, height: 44).accessibilityHidden(true) }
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
                .frame(width: 44, height: 44).contentShape(Rectangle())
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
        case general, language, voice, input, reading
        case reference(Section, URL)

        var section: Section {
            switch self {
            case .general, .language: .general
            case .voice, .input, .reading: .voice
            case .reference(let section, _): section
            }
        }

        var parent: Pane? {
            switch self {
            case .language: .general
            case .input, .reading: .voice
            case .general, .voice, .reference: nil
            }
        }

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .input: ui("Voice input")
            case .reading: ui("Voice")
            case .language: ui("Language")
            case .general, .voice, .reference: section.title(ui)
            }
        }
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @State private var pane: Pane?
    @State private var choosingModel = false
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
        .sheet(isPresented: $choosingModel) { WorkspaceModelPicker(session: session, forNewChats: true) }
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
            if let page {
                VStack(spacing: 0) {
                    WorkspaceSettingsHeader(title: page.title(ui), wide: wide,
                        back: page.parent != nil || !wide ? { pane = page.parent } : nil, close: close)
                        .disabled(busy)
                    if page == .input {
                        WorkspaceVoiceOptions(client: client, session: session, saving: $saving, polished: true) {
                            full("settings/voiceinput")
                        }
                    } else {
                        ScrollView {
                            VStack(alignment: .leading, spacing: page == .voice ? 24 : 20) {
                                if case .reference(let section, let url) = page {
                                    reference(section, url: url, shortcuts: shortcuts)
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
        switch section {
        case .general: return .general
        case .voice where index.voiceInput || index.readingVoices: return .voice
        default:
            guard AppModel.nativeSettingsSupport, let url = index.reference(for: section) else { return nil }
            return .reference(section, url)
        }
    }

    private func choose(_ section: Section) {
        guard current, !busy else { return }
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
                if typeSize.isAccessibilitySize { fullWorkspace(wide: false).padding(.top, 20) }
            }
            if !typeSize.isAccessibilitySize { fullWorkspace(wide: wide).padding(.top, 8) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .trailing) {
            if wide { Color(light: 0xE4E4E4, dark: 0x424345).frame(width: 1).accessibilityHidden(true) }
        }
    }

    private func fullWorkspace(wide: Bool) -> some View {
        Button { full("settings") } label: {
            Label(ui("Open full workspace"), systemImage: "arrow.up.forward")
                .font(.system(size: wide ? 13 : rowSize)).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, wide ? 10 : 12)
                .frame(maxWidth: .infinity, minHeight: wide ? 36 : 48, alignment: .leading)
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
                setupLink(ui("Host and connections"), "connections", session.host.name)
                setupLink(ui("Workspace"), "profile")
                setupLink(ui("Repositories"), "repositories")
                setupLink(ui("About"), "about")
            }
        }
    }

    @ViewBuilder private func setupLink(_ title: String, _ key: String, _ value: String? = nil) -> some View {
        Theme.settingsDivider
        WorkspaceSettingLink(title: title, id: "destination.settings/\(key)", value: value, external: true) {
            full("settings/" + key)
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
