import SwiftUI

struct WorkspaceConnectorView: View {
    let item: WorkspaceClient.Collection.Row
    let domain: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var connector: WorkspaceClient.Connector?
    @State private var confirming = false
    @State private var saving = false
    @State private var problem: String?
    @State private var retry = 0

    var body: some View {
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
        .interactiveDismissDisabled(saving)
        .task(id: retry) {
            do {
                let current = try await client.connector(domain)
                guard session.uses(client), current.id == item.id else { throw WorkspaceClient.Issue.replaced }
                if !Task.isCancelled { connector = current; problem = nil }
            } catch { if !Task.isCancelled { problem = error.localizedDescription } }
        }
        .alert(item.title, isPresented: $confirming, presenting: connector) { value in
            Button(actionTitle) { change(value) }.accessibilityIdentifier("workspace.confirm-connector-use")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { _ in
            Text(String(localized: "This changes connector use across this workspace. It won’t sign you in or out, remove the connector or undo actions already sent."))
        }
        #if os(macOS)
        .frame(width: 484, height: 452)
        #endif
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
