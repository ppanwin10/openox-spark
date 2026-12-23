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
            .foregroundStyle(primary ? Color.workspaceBackground : Theme.text)
            .background(primary ? Theme.workspaceAccent : WorkspaceConnectorDirectory.surface, in: RoundedRectangle(cornerRadius: 22))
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
    @State private var options: WorkspaceClient.Preferences?
    @State private var saving = false
    @State private var problem: String?
    @State private var retry = 0

    var body: some View {
        Section(String(localized: "Tasks")) {
            if let value = options?.finishedLine {
                Toggle(String(localized: "Summarize finished tasks in Main chat"), isOn: Binding(
                    get: { value }, set: { next in apply { try await client.setFinishedLine(next) } }
                ))
                .toggleStyle(.switch).disabled(saving)
                .accessibilityIdentifier("workspace.finished-line")
            }
            if let current = options?.minutes {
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
            if let problem {
                Text(verbatim: problem).font(.callout)
                Button(String(localized: "Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.retry-preferences")
            } else if saving || options == nil { ProgressView().controlSize(.small) }
        }
        .task(id: "\(session.reload):\(retry)") { if !saving { await load() } }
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
    @State private var options: WorkspaceClient.VoiceSettings?
    @State private var problem: String?
    @State private var saving = false
    @State private var retry = 0
    @State private var proposed: WorkspaceClient.VoiceSettings.Engine?
    @State private var localStatus: String?

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Text(String(localized: "Voice settings")).font(.headline)
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "voice-close", size: 44) { dismiss() }
                    .disabled(saving)
            }.padding(.horizontal, 20).padding(.top, 12)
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
                    Button(String(localized: "Open full workspace")) {
                        dismiss()
                        session.openFull("settings/voiceinput")
                    }.accessibilityIdentifier("workspace.voice-settings-full")
                }
                .disabled(saving).formStyle(.grouped)
            } else if problem == nil { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            if saving { ProgressView().controlSize(.small).padding(.bottom, 12) }
        }
        .interactiveDismissDisabled(saving)
        .task(id: retry) {
            do {
                options = try await client.voiceSettings()
                problem = nil
                if session.index?.localSpeech == true {
                    let plan = await WorkspaceRecognition.check()
                    localStatus = plan.problem ?? (plan.mixed ? WorkspaceRecognition.mixedMessage :
                        String(localized: "Automatic recognizes \(WorkspaceRecognition.name) on this device. Audio stays here."))
                } else { localStatus = String(localized: "Use the full workspace for recognition on this Host.") }
            }
            catch { if !Task.isCancelled { problem = error.localizedDescription } }
        }
        .alert(String(localized: "Change recognition for this workspace?"),
                            isPresented: Binding(get: { proposed != nil }, set: { if !$0 { proposed = nil } }),
                            presenting: proposed) { value in
            Button(name(value.id)) { select(value.id) }.accessibilityIdentifier("workspace.voice-confirm")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "Using this option in the full workspace may send audio to a speech service."))
        }
        #if os(macOS)
        .frame(width: 464, height: 490)
        #endif
    }

    private func name(_ engine: String) -> String {
        switch engine {
        case "auto": String(localized: "Automatic")
        case "browser": String(localized: "Device speech recognition")
        case "media": String(localized: "Host speech service")
        case "gemini": "Gemini"
        case "openai": "OpenAI"
        default: engine
        }
    }

    private func engine(_ option: WorkspaceClient.VoiceSettings.Engine, current: String) -> some View {
        let selected = option.id == current
        return Button {
            guard !selected else { return }
            if option.id == "auto" { select(option.id) } else { proposed = option }
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading) {
                    Text(verbatim: name(option.id))
                    if !option.ready { Text(String(localized: "This item is unavailable.")).font(.caption).foregroundStyle(Theme.secondaryText) }
                }
                Spacer()
                if selected { Image(systemName: "checkmark") }
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!option.ready)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("workspace.engine.\(option.id)")
    }

    private func select(_ engine: String) {
        guard !saving, session.uses(client) else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await client.setVoiceEngine(engine)
                options = try await client.voiceSettings()
                problem = nil
            } catch { problem = error.localizedDescription }
        }
    }
}
