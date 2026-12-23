import SwiftUI

struct WorkspaceConnectorView: View {
    typealias Connector = WorkspaceClient.Connector
    let item: WorkspaceClient.Collection.Row
    let domain: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    var back: (() -> Void)?
    @State var reviewing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title) private var titleSize: CGFloat = 28
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 18
    @ScaledMetric(relativeTo: .callout) private var controlSize: CGFloat = 14
    @ScaledMetric(relativeTo: .footnote) private var factSize: CGFloat = 13
    @State private var connector: Connector?
    @State private var reading = true
    @State private var confirming = false
    @State private var saving = false
    @State private var problem: String?
    @State private var retry = 0

    var body: some View {
        Group {
            if let back { page(back) }
            else { sheet }
        }
        .interactiveDismissDisabled(saving)
        .task(id: retry) {
            guard !item.missing else { return }
            do {
                let current = try await client.connector(domain)
                guard !Task.isCancelled else { return }
                guard session.uses(client), current.id == item.id else { throw WorkspaceClient.Issue.replaced }
                if reviewing {
                    reviewing = current.setupPath != nil && current.revision == (connector?.revision ?? item.connector?.revision) &&
                        current.status.state == (connector?.status.state ?? item.connector?.status.state) &&
                        (connector == nil || connector?.definition == current.definition && connector?.setup?.method == current.setup?.method)
                }
                connector = current
                problem = nil
            } catch {
                guard !Task.isCancelled else { return }
                problem = error.localizedDescription
            }
            reading = false
        }
        .alert(connector?.name ?? item.title, isPresented: $confirming, presenting: connector) { value in
            Button(actionTitle) { change(value) }.accessibilityIdentifier("workspace.confirm-connector-use")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "This changes connector use across this workspace. It won’t sign you in or out, remove the connector or undo actions already sent."))
        }
    }

    private var sheet: some View {
        VStack(spacing: 8) {
            HStack {
                if let listing = item.connector { WorkspaceConnectorMark(item: listing, size: 40) }
                Text(verbatim: item.title).font(.headline).lineLimit(2)
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-connector", size: 44) { dismiss() }
                    .disabled(saving)
            }.padding(.horizontal, 20).padding(.top, 12)
            Form {
                if let problem {
                    Text(verbatim: problem).font(.callout)
                    Button(String(localized: "Refresh")) { retry += 1 }.accessibilityIdentifier("workspace.refresh-connector")
                } else if let connector {
                    Section {
                        LabeledContent(domain, value: connector.status.label)
                        Text(verbatim: connector.description)
                        if connector.canSetUse == true {
                            Button(actionTitle) { confirming = true }.accessibilityIdentifier("workspace.connector-use")
                        }
                        if let path = item.path {
                            Button(String(localized: "Manage connection in full workspace")) {
                                dismiss()
                                session.openFull(path)
                            }.accessibilityIdentifier("workspace.connector-manage")
                        }
                    }
                    if !connector.actions.isEmpty {
                        Section(String(localized: "What it can do")) {
                            ForEach(connector.actions) { action in
                                LabeledContent {
                                    Text(action.policy?.policy.title ?? String(localized: "Unavailable"))
                                } label: { Text(verbatim: action.label) }
                            }
                        }
                    }
                    DisclosureGroup(String(localized: "About this connector")) {
                        LabeledContent(String(localized: "Destination"), value: connector.destination ?? connector.domain)
                        LabeledContent(String(localized: "Repository"), value: "\(connector.repositoryName ?? connector.repository) · \(connector.provenance)")
                        LabeledContent(String(localized: "Connection type"), value: connector.kind)
                        Text(String(localized: "Connecting doesn’t authorize every action. Your existing rules still apply."))
                            .font(.callout).foregroundStyle(Theme.secondaryText)
                    }
                    .accessibilityIdentifier("workspace.connector-about")
                } else { ProgressView() }
            }
            .formStyle(.grouped).disabled(saving)
            if saving { ProgressView().controlSize(.small) }
        }
        #if os(macOS)
        .frame(width: 484, height: 452)
        #endif
    }

    private func page(_ back: @escaping () -> Void) -> some View {
        let leave = {
            if reviewing && !reading && problem == nil { reviewing = false }
            else { back() }
        }
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                WorkspaceAction(title: String(localized: "Back"), icon: "chevron.left", id: "connector.detail-back", size: 44, action: leave)
                if let listing = item.connector { WorkspaceConnectorMark(item: listing, size: 40) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: connector?.name ?? item.title).font(.system(size: min(titleSize, 30), weight: .semibold))
                        .tracking(-0.35).lineLimit(2).accessibilityAddTraits(.isHeader)
                    if !reading, problem == nil, let status = connector?.status {
                        Text(["unknown", "notConfigured"].contains(status.state) ? String(localized: "Not connected") : status.label)
                            .font(.system(size: min(factSize, 20))).lineLimit(2).foregroundStyle(Theme.workspaceSecondary)
                    }
                }
                if saving { ProgressView().controlSize(.small) }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if item.missing {
                        Text(String(localized: "Unavailable")).font(.headline)
                        if let reason = item.connector?.reason { Text(verbatim: reason) }
                    } else if !session.uses(client) {
                        Text(WorkspaceClient.Issue.replaced.localizedDescription)
                    } else if reading {
                        ProgressView().frame(maxWidth: .infinity)
                    } else if let problem {
                        Text(verbatim: problem)
                        control(String(localized: "Refresh"), id: "refresh-connector") { refresh() }
                    } else if let connector {
                        if reviewing, let path = connector.setupPath { preview(connector, path: path) }
                        else { details(connector) }
                    }
                }
                .font(.system(size: controlSize)).frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 24)
            }
            .id(reviewing)
        }
        .disabled(saving)
        .frame(maxWidth: 860, alignment: .leading).padding(.horizontal, 16).frame(maxWidth: .infinity)
        #if os(macOS)
        .onExitCommand(perform: leave)
        #endif
    }

    private func refresh() {
        reading = true
        retry += 1
    }

    private var buttons: AnyLayout {
        typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
    }

    private func control(_ title: String, id: String, primary: Bool = false, external: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                if external { Image(systemName: "arrow.up.forward").font(.caption).accessibilityHidden(true) }
            }
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 44)
            .foregroundStyle(primary ? (session.palette == .auto ? Color.workspaceBackground : session.palette.ink) : Theme.text)
            .background(primary ? session.palette.fill : WorkspaceConnectorDirectory.surface, in: RoundedRectangle(cornerRadius: 22))
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(id)")
    }

    @ViewBuilder private func details(_ value: Connector) -> some View {
        if !value.description.isEmpty { Text(verbatim: value.description).foregroundStyle(Theme.workspaceSecondary) }
        if value.setup?.supports(value.kind) != true {
            Text(String(localized: "This Host doesn’t support setup for this connector."))
        }
        buttons {
            if value.setupPath != nil {
                control(String(localized: "Connect"), id: "connector.connect", primary: true) {
                    reviewing = true
                    refresh()
                }
            }
            if value.canSetUse == true, value.spaceGrant?.proof.isEmpty == false {
                control(actionTitle, id: "connector-use", primary: value.paused) { confirming = true }
            }
        }
        if let path = item.path, value.setupPath == nil, !value.paused {
            control(String(localized: "Manage connection in full workspace"), id: "connector-manage", external: true) { open(path) }
        }
        if !value.actions.isEmpty {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(String(localized: "What it can do")).font(.system(size: controlSize, weight: .medium))
                    .accessibilityAddTraits(.isHeader).padding(.vertical, 12)
                ForEach(value.actions) { action in
                    Divider()
                    pair(action.label, action.policy?.policy.title ?? String(localized: "Unavailable")).padding(.vertical, 10)
                }
            }
        }
        DisclosureGroup {
            facts(value)
            Text(String(localized: "Connecting doesn’t authorize every action. Your existing rules still apply."))
                .font(.system(size: factSize)).foregroundStyle(Theme.workspaceSecondary)
        } label: {
            Text(String(localized: "About this connector")).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .accessibilityIdentifier("workspace.connector-about")
    }

    @ViewBuilder private func preview(_ value: Connector, path: String) -> some View {
        Text(String(localized: "Review connection")).font(.system(size: headingSize, weight: .medium)).accessibilityAddTraits(.isHeader)
        facts(value)
        Text(String(localized: "You’ll confirm the connection in the full workspace on this Host. Sign in there if needed."))
        buttons {
            control(String(localized: "Cancel"), id: "connector.cancel") { reviewing = false }
            control(String(localized: "Open setup"), id: "connector.open-setup", primary: true, external: true) { open(path) }
        }
        Text(String(localized: "Connecting doesn’t authorize every action. Your existing rules still apply."))
            .font(.system(size: factSize)).foregroundStyle(Theme.workspaceSecondary)
    }

    private func facts(_ value: Connector) -> some View {
        let source = value.repositoryName ?? value.repository
        return VStack(alignment: .leading, spacing: 10) {
            pair(String(localized: "Destination"), value.destination ?? value.domain, fact: true)
            pair(String(localized: "Repository"), reviewing ? source : "\(source) · \(value.provenance)", fact: true)
            if !reviewing { pair(String(localized: "Connection type"), value.kind, fact: true) }
        }
        .padding(16).background(WorkspaceConnectorDirectory.surface, in: RoundedRectangle(cornerRadius: 16))
    }

    private func pair(_ label: String, _ value: String, fact: Bool = false) -> some View {
        let stacked = typeSize.isAccessibilitySize || fact && typeSize >= .xxLarge
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 16))
        return layout {
            if fact {
                let key = Text(verbatim: label).foregroundStyle(WorkspaceConnectorDirectory.secondary)
                if stacked { key }
                else {
                    key.containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in
                        let ratio = width < 600 ? 0.4 : 0.38
                        return max(width < 600 ? 90 : 100, (width - 48) * ratio / (1 + ratio))
                    }
                }
                Text(verbatim: value)
            } else {
                Text(verbatim: label)
                if !stacked { Spacer(minLength: 0) }
                Text(verbatim: value).multilineTextAlignment(stacked ? .leading : .trailing).foregroundStyle(Theme.workspaceSecondary)
            }
        }
        .font(.system(size: factSize)).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }

    private func open(_ path: String) {
        guard session.uses(client), session.page == .connectors, session.index?.nativeConnectorReview == true,
              client.matchesAccessHost(session.host) else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
        guard !session.holdsHostSwitch, !saving else {
            problem = String(localized: "Finish any edits or tasks and close open dialogs before switching workspaces.")
            return
        }
        session.openFull(path)
    }

    private var actionTitle: String { connector?.paused == true ? String(localized: "Resume connector") : String(localized: "Pause connector") }

    private func change(_ value: WorkspaceClient.Connector) {
        guard session.uses(client), !saving else { problem = WorkspaceClient.Issue.replaced.localizedDescription; return }
        saving = true
        Task {
            defer { saving = false }
            do {
                connector = try await client.setConnector(value, enabled: value.paused)
                changed()
            } catch { problem = error.localizedDescription }
        }
    }
}

struct WorkspaceTaskPreferences: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    @Binding var saving: Bool
    var polished = false
    @State private var options: WorkspaceClient.Preferences?
    @State private var problem: String?
    @State private var retry = 0
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if polished {
                VStack(alignment: .leading, spacing: 8) {
                    Text(String(localized: "Tasks")).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                    WorkspaceSettingsCard {
                        if let value = options?.finishedLine {
                            finished(value).toggleStyle(WorkspaceSwitch(accent: session.palette))
                                .padding(.horizontal, 18).padding(.vertical, 6).frame(minHeight: 56)
                        }
                        if let current = options?.minutes {
                            if options?.finishedLine != nil { Theme.settingsDivider }
                            let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                            layout {
                                Text(String(localized: "Pause long tasks after"))
                                if typeSize < .xxLarge { Spacer() }
                                limit(current).labelsHidden().pickerStyle(.menu).fixedSize().frame(minHeight: 44)
                            }
                            .padding(.horizontal, 18).padding(.vertical, 6).frame(minHeight: 56)
                        }
                        status.padding(.horizontal, 18).padding(.vertical, 8)
                    }
                    .tint(Theme.workspaceAccent)
                }
            } else {
                Section(String(localized: "Tasks")) {
                    if let value = options?.finishedLine { finished(value).toggleStyle(.switch) }
                    if let current = options?.minutes { limit(current) }
                    status
                }
            }
        }
        .task(id: "\(session.reload):\(retry)") { if !saving { await load() } }
    }

    private func finished(_ value: Bool) -> some View {
        Toggle(String(localized: "Summarize finished tasks in Main chat"), isOn: Binding(
            get: { value }, set: { next in apply { try await client.setFinishedLine(next) } }
        ))
        .disabled(saving)
        .accessibilityIdentifier("workspace.finished-line")
    }

    private func limit(_ current: Int) -> some View {
        Picker(String(localized: "Pause long tasks after"), selection: Binding(
            get: { current }, set: { next in apply { try await client.setRunLimit(next) } }
        )) {
            ForEach(WorkspaceClient.Preferences.limits, id: \.self) { minutes in
                Text(Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide))).tag(minutes)
            }
        }
        .disabled(saving)
        .accessibilityIdentifier("workspace.run-limit")
    }

    @ViewBuilder private var status: some View {
        if let problem {
            Text(verbatim: problem).font(.callout)
            Button { retry += 1 } label: {
                Text(String(localized: "Try Again")).frame(minHeight: polished ? 44 : nil)
            }
            .accessibilityIdentifier("workspace.retry-preferences")
        } else if saving || options == nil { ProgressView().controlSize(.small) }
    }

    private func load() async {
        do {
            let latest = try await client.preferences(index)
            guard !Task.isCancelled, session.uses(client) else { return }
            options = latest
            problem = nil
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }

    private func apply(_ update: @escaping () async throws -> Void) {
        guard !saving, session.uses(client) else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await update()
                await load()
            } catch { problem = error.localizedDescription }
        }
    }
}

struct WorkspaceVoiceSettings: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false

    var body: some View {
        let polished = session.index?.settingsSections.isEmpty == false && client.matchesAccessHost(session.host)
        VStack(spacing: polished ? 0 : 8) {
            if polished {
                WorkspaceSettingsHeader(title: String(localized: "Voice input"), closeID: "voice-close") { dismiss() }
                    .disabled(saving)
            } else {
                HStack {
                    Text(String(localized: "Voice settings")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "voice-close", size: 44) { dismiss() }
                        .disabled(saving)
                }.padding(.horizontal, 20).padding(.top, 12)
            }
            WorkspaceVoiceOptions(client: client, session: session, saving: $saving, polished: polished) {
                dismiss()
                session.openFull("settings/voiceinput")
            }
        }
        .background(polished ? Theme.settingsBackground : Color.clear)
        .interactiveDismissDisabled(saving)
        #if os(macOS)
        .frame(width: polished ? 576 : 464, height: polished ? 600 : 490)
        #endif
    }
}

struct WorkspaceVoiceOptions: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var saving: Bool
    let polished: Bool
    let openFull: () -> Void
    @ScaledMetric(relativeTo: .body) private var labelSize: CGFloat = 14
    @ScaledMetric(relativeTo: .footnote) private var detailSize: CGFloat = 12
    @State private var options: WorkspaceClient.VoiceSettings?
    @State private var problem: String?
    @State private var retry = 0
    @State private var proposed: WorkspaceClient.VoiceSettings.Engine?
    @State private var localStatus: String?
    @State private var uncertain = false

    var body: some View {
        Group {
            if polished { choices } else { form }
        }
        .task(id: retry) {
            do {
                let latest = try await client.voiceSettings()
                guard !Task.isCancelled, session.uses(client) else { return }
                options = polished ? try latest.checked() : latest
                problem = nil
                uncertain = false
                if session.index?.localSpeech == true {
                    let plan = await WorkspaceRecognition.check()
                    guard !Task.isCancelled, session.uses(client) else { return }
                    localStatus = plan.problem ?? (plan.mixed ? WorkspaceRecognition.mixedMessage :
                        String(localized: "Automatic recognizes \(WorkspaceRecognition.name) on this device. Audio stays here."))
                } else { localStatus = String(localized: "Use the full workspace for recognition on this Host.") }
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                problem = error.localizedDescription
                session.accessFailed(error, from: client)
            }
        }
        .alert(String(localized: "Change recognition for this workspace?"),
               isPresented: Binding(get: { proposed != nil }, set: { if !$0 { proposed = nil } }),
               presenting: proposed) { value in
            Button(Self.name(value.id)) { select(value.id) }.accessibilityIdentifier("workspace.voice-confirm")
            Button(String(localized: "Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.voice-cancel-change")
        } message: { _ in
            Text(String(localized: "Using this option in the full workspace may send audio to a speech service."))
        }
    }

    private var form: some View {
        VStack(spacing: 8) {
            if let problem {
                Text(verbatim: problem).font(.callout).padding(.horizontal, 20)
                Button(String(localized: "Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.voice-retry")
            }
            if let options {
                Form {
                    Section {
                        engine(.init(id: "auto", ready: true), current: options.engine)
                    } footer: {
                        Text(localStatus ?? String(localized: "Automatic uses installed speech recognition when available. No audio is sent by this native chat."))
                    }
                    Section {
                        ForEach(options.engines) { option in engine(option, current: options.engine) }
                    } header: {
                        Text(String(localized: "Other recognition options"))
                    } footer: {
                        Text(String(localized: "These options use voice input in the full workspace. Recording never starts here."))
                    }
                    Button(String(localized: "Open full workspace"), action: openFull).accessibilityIdentifier("workspace.voice-settings-full")
                }
                .disabled(saving).formStyle(.grouped)
            } else if problem == nil { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            if saving { ProgressView().controlSize(.small).padding(.bottom, 12) }
        }
    }

    private var choices: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let problem {
                    Text(verbatim: problem).font(.system(size: labelSize))
                    Button {
                        self.problem = nil
                        retry += 1
                    } label: {
                        Text(uncertain ? String(localized: "Check result") : String(localized: "Try Again"))
                            .font(.system(size: labelSize, weight: .medium))
                            .padding(.horizontal, 18).frame(minHeight: 44)
                            .background(Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.voice-retry")
                } else if let options {
                    Text(session.index?.talk == true ?
                         String(localized: "Speech to text adds to your draft. With Talk, review and send one instruction at a time.") :
                         String(localized: "How your speech becomes text when you use the mic."))
                        .font(.system(size: detailSize + 1)).foregroundStyle(Theme.workspaceSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    WorkspaceSettingsCard {
                        engine(.init(id: "auto", ready: true), current: options.engine)
                        ForEach(options.engines) { option in
                            Theme.settingsDivider
                            engine(option, current: options.engine)
                        }
                    }
                    WorkspaceSettingLink(title: String(localized: "Open full workspace"), id: "voice-settings-full",
                                         external: true, action: openFull)
                }
                if saving || options == nil && problem == nil { ProgressView().frame(maxWidth: .infinity) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Theme.buttonHeight > 40 ? 20 : 24)
            .padding(.bottom, 24).disabled(saving)
        }
    }

    static func name(_ engine: String) -> String {
        switch engine {
        case "auto": String(localized: "Automatic")
        case "browser": String(localized: "Device speech recognition")
        case "media": String(localized: "Host speech service")
        case "gemini": "Gemini"
        case "openai": "OpenAI"
        default: engine
        }
    }

    private func detail(_ option: WorkspaceClient.VoiceSettings.Engine) -> String {
        switch option.id {
        case "auto": return localStatus ?? String(localized: "Checking this device…")
        case "browser": return String(localized: "In the full workspace, your device may send audio to its speech service.")
        case "media": return option.ready ? String(localized: "Speech to text only. Runs on your computer.") :
            String(localized: "Speech to text only. The service isn’t running on your computer.")
        default:
            let provider = Self.name(option.id)
            return option.ready ? String(localized: "Speech to text only. Uses your \(provider) connection.") :
                String(localized: "Speech to text only. Connect \(provider) in Models to use this.")
        }
    }

    private func engine(_ option: WorkspaceClient.VoiceSettings.Engine, current: String) -> some View {
        let selected = option.id == current
        return Button {
            guard !selected else { return }
            if option.id == "auto" { select(option.id) } else { proposed = option }
        } label: {
            HStack(spacing: 12) {
                if polished {
                    Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                        .font(.system(size: 14)).foregroundStyle(selected ? Theme.workspaceAccent : Theme.workspaceSecondary)
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: Self.name(option.id))
                        .font(polished ? .system(size: labelSize) : .body)
                        .foregroundStyle(polished && !option.ready ? Theme.workspaceSecondary : Theme.text)
                    if polished {
                        Text(verbatim: detail(option)).font(.system(size: detailSize)).foregroundStyle(Theme.workspaceSecondary)
                    } else if !option.ready {
                        Text(String(localized: "This item is unavailable.")).font(.caption).foregroundStyle(Theme.secondaryText)
                    }
                }
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if selected && !polished { Image(systemName: "checkmark") }
            }
            .padding(.horizontal, polished ? 18 : 0).padding(.vertical, polished ? 10 : 0)
            .frame(minHeight: polished ? 60 : 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!option.ready)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("workspace.engine.\(option.id)")
    }

    private func select(_ engine: String) {
        guard !saving, session.uses(client), let previous = options?.engine else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await client.setVoiceEngine(engine, replacing: polished ? previous : nil)
                let latest = try await client.voiceSettings()
                guard session.uses(client) else { return }
                if polished, try latest.checked().engine != engine { throw WorkspaceClient.Issue.unconfirmed }
                options = latest
                problem = nil
            } catch {
                guard session.uses(client) else { return }
                if polished {
                    options = nil
                    uncertain = true
                    problem = String(localized: "Couldn’t confirm the change. Check which option is selected before trying again.")
                } else { problem = error.localizedDescription }
                if (error as? ComputerAPI.Failure)?.status == 401 { session.accessFailed(error, from: client) }
            }
        }
    }
}
