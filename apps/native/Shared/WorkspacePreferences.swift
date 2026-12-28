import SwiftUI

struct WorkspaceConnectorView: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Connector = WorkspaceClient.Connector
    let item: WorkspaceClient.Collection.Row
    let domain: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    var back: (() -> Void)?
    var settingsLink: ((String) -> Void)?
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
            if settingsLink != nil { settingsDetail }
            else if let back { page(back) }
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
                problem = ui.error(error)
            }
            reading = false
        }
        .alert(connector?.name ?? item.title, isPresented: $confirming, presenting: connector) { value in
            Button(actionTitle) { change(value) }.accessibilityIdentifier("workspace.confirm-connector-use")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { _ in
            Text(ui("This changes connector use across this workspace. It won’t sign you in or out, remove the connector or undo actions already sent."))
        }
    }

    private var settingsDetail: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .trailing) {
                if let listing = item.connector {
                    WorkspaceConnectorMark(item: listing, size: 40).frame(maxWidth: .infinity)
                }
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "close-connector", size: 48) { dismiss() }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(spacing: 6) {
                        Text(verbatim: connector?.name ?? item.title).font(.system(size: headingSize, weight: .semibold))
                            .accessibilityAddTraits(.isHeader)
                        if let status = connector?.status, problem == nil && !reading {
                            Text(status.opensSetup ? ui("Not connected") : status.label(ui)).foregroundStyle(Theme.workspaceSecondary)
                        }
                    }
                    .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                    if saving { ProgressView(ui("Working…")) }
                    connectorContent
                }
                .font(.system(size: controlSize))
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.bottom, 24)
            }
            .id(reviewing)
        }
        .foregroundStyle(Theme.text).background(Theme.settingsBackground).disabled(saving)
        #if os(macOS)
        .frame(width: 512, height: 528)
        #else
        .presentationDetents([.large]).presentationDragIndicator(.visible).presentationCornerRadius(24)
        .presentationBackground(Theme.settingsBackground)
        #endif
    }

    private var sheet: some View {
        VStack(spacing: 8) {
            HStack {
                if let listing = item.connector { WorkspaceConnectorMark(item: listing, size: 40) }
                Text(verbatim: item.title).font(.headline).lineLimit(2)
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "close-connector", size: 44) { dismiss() }
                    .disabled(saving)
            }.padding(.horizontal, 20).padding(.top, 12)
            Form {
                if let problem {
                    Text(verbatim: problem).font(.callout)
                    Button(ui("Refresh")) { retry += 1 }.accessibilityIdentifier("workspace.refresh-connector")
                } else if let connector {
                    Section {
                        LabeledContent(domain, value: connector.status.label(ui))
                        Text(verbatim: connector.description)
                        if connector.canSetUse == true {
                            Button(actionTitle) { confirming = true }.accessibilityIdentifier("workspace.connector-use")
                        }
                        if let path = item.path {
                            Button(ui("Manage connection in full workspace")) {
                                dismiss()
                                session.openFull(path)
                            }.accessibilityIdentifier("workspace.connector-manage")
                        }
                    }
                    if !connector.actions.isEmpty {
                        Section(ui("What it can do")) {
                            ForEach(connector.actions) { action in
                                LabeledContent {
                                    Text(action.policy?.policy.title(ui) ?? ui("Unavailable"))
                                } label: { Text(verbatim: action.label) }
                            }
                        }
                    }
                    DisclosureGroup(ui("About this connector")) {
                        LabeledContent(ui("Destination"), value: connector.destination ?? connector.domain)
                        LabeledContent(ui("Repository"), value: "\(connector.repositoryName ?? connector.repository) · \(connector.provenance)")
                        LabeledContent(ui("Connection type"), value: connector.kind)
                        Text(ui("Connecting doesn’t authorize every action. Your existing rules still apply."))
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
                WorkspaceAction(title: ui("Back"), icon: "chevron.left", id: "connector.detail-back", size: 44, action: leave)
                if let listing = item.connector { WorkspaceConnectorMark(item: listing, size: 40) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: connector?.name ?? item.title).font(.system(size: min(titleSize, 30), weight: .semibold))
                        .tracking(-0.35).lineLimit(2).accessibilityAddTraits(.isHeader)
                    if !reading, problem == nil, let status = connector?.status {
                        Text(["unknown", "notConfigured"].contains(status.state) ? ui("Not connected") : status.label(ui))
                            .font(.system(size: min(factSize, 20))).lineLimit(2).foregroundStyle(Theme.workspaceSecondary)
                    }
                }
                if saving { ProgressView().controlSize(.small) }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    connectorContent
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

    @ViewBuilder private var connectorContent: some View {
        if item.missing {
            Text(ui("Unavailable")).font(.headline)
            if let reason = item.connector?.reason { Text(verbatim: reason) }
        } else if !session.uses(client) {
            Text(ui.error(WorkspaceClient.Issue.replaced))
        } else if reading {
            ProgressView().frame(maxWidth: .infinity)
        } else if let problem {
            Text(verbatim: problem)
            control(ui("Refresh"), id: "refresh-connector") { refresh() }
        } else if let connector {
            if reviewing, let path = connector.setupPath { preview(connector, path: path) }
            else { details(connector) }
        }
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
            Text(ui("This Host doesn’t support setup for this connector."))
        }
        buttons {
            if value.setupPath != nil {
                control(ui("Connect"), id: "connector.connect", primary: true) {
                    reviewing = true
                    refresh()
                }
            }
            if value.canSetUse == true, value.spaceGrant?.proof.isEmpty == false {
                control(actionTitle, id: "connector-use", primary: value.paused) { confirming = true }
            }
        }
        if let path = item.path, value.setupPath == nil, !value.paused {
            control(ui("Manage connection in full workspace"), id: "connector-manage", external: true) { open(path) }
        }
        if !value.actions.isEmpty {
            LazyVStack(alignment: .leading, spacing: 0) {
                Text(ui("What it can do")).font(.system(size: controlSize, weight: .medium))
                    .accessibilityAddTraits(.isHeader).padding(.vertical, 12)
                ForEach(value.actions) { action in
                    Divider()
                    pair(action.label, action.policy?.policy.title(ui) ?? ui("Unavailable")).padding(.vertical, 10)
                }
            }
        }
        DisclosureGroup {
            facts(value)
            Text(ui("Connecting doesn’t authorize every action. Your existing rules still apply."))
                .font(.system(size: factSize)).foregroundStyle(Theme.workspaceSecondary)
        } label: {
            Text(ui("About this connector")).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .accessibilityIdentifier("workspace.connector-about")
    }

    @ViewBuilder private func preview(_ value: Connector, path: String) -> some View {
        Text(ui("Review connection")).font(.system(size: headingSize, weight: .medium)).accessibilityAddTraits(.isHeader)
        facts(value)
        Text(ui("You’ll confirm the connection in the full workspace on this Host. Sign in there if needed."))
        buttons {
            control(ui("Cancel"), id: "connector.cancel") { reviewing = false }
            control(ui("Open setup"), id: "connector.open-setup", primary: true, external: true) { open(path) }
        }
        Text(ui("Connecting doesn’t authorize every action. Your existing rules still apply."))
            .font(.system(size: factSize)).foregroundStyle(Theme.workspaceSecondary)
    }

    private func facts(_ value: Connector) -> some View {
        let source = value.repositoryName ?? value.repository
        return VStack(alignment: .leading, spacing: 10) {
            pair(ui("Destination"), value.destination ?? value.domain, fact: true)
            pair(ui("Repository"), reviewing ? source : "\(source) · \(value.provenance)", fact: true)
            if !reviewing { pair(ui("Connection type"), value.kind, fact: true) }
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
        if let settingsLink {
            guard !saving, session.uses(client), session.settingsPresented, session.index?.connectorSettings == true,
                  client.matchesAccessHost(session.host) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
            settingsLink(path)
            return
        }
        guard session.uses(client), session.page == .connectors, session.index?.nativeConnectorReview == true,
              client.matchesAccessHost(session.host) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        guard !session.holdsHostSwitch, !saving else {
            problem = ui("Finish any edits or tasks and close open dialogs before switching workspaces.")
            return
        }
        session.openFull(path)
    }

    private var actionTitle: String { connector?.paused == true ? ui("Resume connector") : ui("Pause connector") }

    private func change(_ value: WorkspaceClient.Connector) {
        guard session.uses(client), !saving else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        saving = true
        Task {
            defer { saving = false }
            do {
                connector = try await client.setConnector(value, enabled: value.paused)
                changed()
            } catch { problem = ui.error(error) }
        }
    }
}

private extension WorkspaceClient.Routine {
    func title(_ ui: WorkspaceStrings) -> String {
        kind == .morning ? ui("Morning note") : ui("Evening wrap-up")
    }

    func summary(_ ui: WorkspaceStrings) -> String {
        if review.state == .custom { return ui("This task was customized. Manage it in Activity.") }
        if review.state == .busy { return ui("A message is being prepared.") }
        if waiting { return ui("Waiting for your Main chat to be free.") }
        if lastOutcome == "failed" { return enabled ? ui("The last run failed. Check Activity.") : ui("Paused after a failed run. Check Activity.") }
        guard enabled, let nextFireAt, let zone = TimeZone(identifier: timeZone) else {
            return kind == .morning ? ui("Off. Get a note each morning.") : ui("Off. Get a wrap-up each evening.")
        }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened).locale(ui.formatLocale)
        style.timeZone = zone
        let next = Date(timeIntervalSince1970: Double(nextFireAt) / 1000).formatted(style)
        return ui("Next: \(next)")
    }

    func disclosure(_ ui: WorkspaceStrings) -> String {
        kind == .morning
            ? ui("Turning this on allows read-only access to tasks, goals, Feed and Ideas. Your note appears in Main chat and Activity. If your computer is asleep, it arrives after it wakes.")
            : ui("Turning this on allows read-only access to tasks, goals and schedules. Your wrap-up appears in Main chat and Activity. It’s skipped if your computer wakes more than three hours late.")
    }
}

private extension WorkspaceStrings {
    var routineLanguage: String { formatLocale.language.languageCode?.identifier == "zh" ? "zh-Hans" : "en" }
}

struct WorkspaceRoutineSettings: View {
    typealias Routine = WorkspaceClient.Routine
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var saving: Bool
    @Binding var editing: Routine?
    @State private var items: [Routine] = []
    @State private var issue: LocalizedStringResource?
    @State private var requested: Routine.Kind?
    @State private var retry = 0
    @State private var loading = true
    @ScaledMetric(relativeTo: .footnote) private var detail: CGFloat = 13

    private var eligible: Bool { session.uses(client) && session.settingsPresented && session.index?.routineSettings == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let issue {
                WorkspaceSettingsCard {
                    Text(ui(issue)).fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 18).padding(.top, 14)
                    Button(action: check) {
                        Label(ui("Check result"), systemImage: "arrow.clockwise")
                            .padding(.horizontal, 18).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.routine-result")
                }
            } else if items.isEmpty {
                ProgressView(ui("Checking…")).frame(minHeight: 44)
            } else {
                ForEach(items) { item in group(item) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(saving || loading || !eligible)
        .task(id: "\(retry):\(session.reload):\(session.taskRevision):\(editing == nil)") {
            guard eligible, !saving, editing == nil, issue == nil else { return }
            loading = true
            do {
                let latest = try await client.routines()
                guard !Task.isCancelled, eligible else { return }
                items = latest
            } catch {
                guard !Task.isCancelled, eligible else { return }
                issue = "Couldn’t load daily routines. Check your connection and try again."
                session.accessFailed(error, from: client)
            }
            loading = false
        }
    }

    private func check() {
        issue = nil
        retry += 1
    }

    private func group(_ item: Routine) -> some View {
        let kind = item.kind.rawValue
        let toggle: () -> Void = { perform(item, run: false) }
        let edit: () -> Void = { if eligible, !saving, !loading, item.canRequest { editing = item } }
        let request: () -> Void = { perform(item, run: true) }
        return VStack(alignment: .leading, spacing: 8) {
            Text(item.kind == .morning ? ui("Daily note") : ui("Evening wrap-up"))
                .foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
            WorkspaceSettingsCard {
                Toggle(isOn: Binding(get: { item.enabled }, set: { if $0 != item.enabled { toggle() } })) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.kind == .morning ? ui("Morning note") : ui("Wrap-up in your Main chat"))
                        Text(verbatim: item.summary(ui)).font(.system(size: detail)).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                .toggleStyle(WorkspaceSwitch(accent: session.palette))
                .padding(.horizontal, 18).padding(.vertical, 8).frame(minHeight: 56)
                .accessibilityIdentifier("workspace.routine.\(kind)").disabled(!item.ready)
                if item.enabled && item.ready {
                    Theme.settingsDivider
                    Button(action: edit) {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.kind == .morning ? ui("Time and city") : ui("Time"))
                                Text(verbatim: [item.time, item.timeZone, item.city].compactMap { $0 }.joined(separator: " · "))
                                    .font(.system(size: detail)).foregroundStyle(Theme.workspaceSecondary)
                            }
                            .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.system(size: 12)).accessibilityHidden(true)
                        }
                        .padding(.horizontal, 18).padding(.vertical, 12).frame(minHeight: 56).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.routine-edit.\(kind)")
                    .disabled(!item.canRequest)
                    Theme.settingsDivider
                    Button(action: request) {
                        HStack(spacing: 12) {
                            Text(ui("Send one now")).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            Image(systemName: "play").font(.system(size: 12)).accessibilityHidden(true)
                        }
                        .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 56).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.routine-send.\(kind)")
                    .disabled(!item.canRequest)
                }
            }
            if requested == item.kind {
                Text(ui("Requested. Check your Main chat for the message.")).fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: item.disclosure(ui)).font(.system(size: detail)).foregroundStyle(Theme.workspaceSecondary)
                .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
        }
    }

    private func perform(_ item: Routine, run: Bool) {
        guard eligible, !loading, !saving, editing == nil, issue == nil, items.contains(item),
              run ? item.canRequest : item.ready else { return }
        saving = true
        requested = nil
        Task {
            defer { saving = false }
            do {
                if run { try await client.requestRoutine(item) }
                else { _ = try await client.changeRoutine(item, .enabled(!item.enabled), language: ui.routineLanguage) }
                guard eligible else { return }
                if run { requested = item.kind }
                retry += 1
            } catch {
                guard eligible else { return }
                if !run && !item.enabled && item.scheduleId == nil && (error as? ComputerAPI.Failure)?.status == 400 {
                    issue = "Choose a default model before turning this on."
                } else {
                    issue = run ? "This request may have started. Check the result before asking again." :
                        "Save not confirmed. Check the result before making another change."
                }
                session.accessFailed(error, from: client)
            }
        }
    }
}

struct WorkspaceRoutineEditor: View {
    typealias Routine = WorkspaceClient.Routine
    let client: WorkspaceClient
    let session: WorkspaceSession
    let dismiss: () -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var original: Routine
    @State private var time: String
    @State private var city: String
    @State private var saving = false
    @State private var uncertain = false
    @State private var issue: LocalizedStringResource?
    @State private var discard = false
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15

    init(item: Routine, client: WorkspaceClient, session: WorkspaceSession, dismiss: @escaping () -> Void) {
        self.client = client
        self.session = session
        self.dismiss = dismiss
        _original = State(initialValue: item)
        _time = State(initialValue: item.time)
        _city = State(initialValue: item.city ?? "")
    }

    private var eligible: Bool { session.uses(client) && session.settingsPresented && session.index?.routineSettings == true }
    private var place: String { city.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var dirty: Bool { time != original.time || place != (original.city ?? "") }
    private var validTime: Bool { WorkspaceClient.ReminderPreference.valid(time) }
    private var validCity: Bool { place.isEmpty || Routine.validCity(place) }
    private var canSubmit: Bool { eligible && !saving && (uncertain || dirty && validTime && validCity) }

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceSettingsHeader(title: original.title(ui), closeID: "routine-close", targetSize: 48) {
                if dirty { discard = true } else { dismiss() }
            }
            .disabled(saving)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: "\(ui("Time")) · \(original.timeZone)").fontWeight(.medium)
                    TextField("HH:mm", text: $time)
                        #if os(iOS)
                        .keyboardType(.numbersAndPunctuation)
                        #endif
                        .textFieldStyle(.plain).monospacedDigit().autocorrectionDisabled()
                        .padding(.horizontal, 14).frame(minHeight: 48)
                        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel(ui("Time")).accessibilityIdentifier("workspace.routine-time")
                    if !validTime {
                        Text(ui("Enter a 24-hour time, for example 08:45.")).accessibilityIdentifier("workspace.routine-invalid")
                    }
                    if original.kind == .morning {
                        Text(ui("City for the weather")).fontWeight(.medium)
                        TextField(ui("City for the weather"), text: $city)
                            .textFieldStyle(.plain).autocorrectionDisabled()
                            .padding(.horizontal, 14).frame(minHeight: 48)
                            .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityIdentifier("workspace.routine-city")
                        Text(validCity ? ui("Leave it blank to skip the weather.") : ui("Enter a city name or leave it blank."))
                            .foregroundStyle(validCity ? Theme.workspaceSecondary : Theme.text)
                    }
                    if let issue { Text(ui(issue)).fixedSize(horizontal: false, vertical: true) }
                    Button(action: submit) {
                        Text(saving ? ui("Working…") : uncertain ? ui("Check result") : ui("Save")).fontWeight(.semibold)
                            .fixedSize(horizontal: false, vertical: true).padding(.vertical, 10)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(canSubmit ? Color.workspaceBackground : Theme.workspaceSecondary)
                            .background(canSubmit ? Theme.text : Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).disabled(!canSubmit)
                    .accessibilityIdentifier("workspace.routine-save")
                }
                .padding(.horizontal, 24).padding(.bottom, 24).disabled(saving)
            }
        }
        .font(.system(size: size)).foregroundStyle(Theme.text).background(Theme.settingsBackground)
        .interactiveDismissDisabled(dirty || saving)
        .alert(ui("Discard changes?"), isPresented: $discard) {
            Button(ui("Discard"), role: .destructive, action: dismiss).accessibilityIdentifier("workspace.routine-discard")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.routine-keep")
        }
        #if os(macOS)
        .frame(width: 460, height: original.kind == .morning ? 442 : 308)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
        .presentationDragIndicator(.visible).presentationCornerRadius(24)
        .presentationBackground(Theme.settingsBackground)
        #endif
    }

    private func submit() {
        guard canSubmit else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                if uncertain {
                    let list = try await client.routines()
                    guard eligible else { return }
                    guard let latest = list.first(where: { $0.kind == original.kind }),
                          latest.scheduleId == original.scheduleId, latest.canRequest else {
                        issue = "The original routine changed. Close this form and review it in General."
                        return
                    }
                    original = latest
                    uncertain = false
                    if dirty {
                        let value = [latest.time, latest.city].compactMap { $0 }.joined(separator: " · ")
                        issue = "Current setting: \(value). Your unsaved value is kept."
                        return
                    }
                } else {
                    _ = try await client.changeRoutine(original, .details(time: time, city: place.isEmpty ? nil : place),
                                                       language: ui.routineLanguage)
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

struct WorkspaceTaskPreferences: View {
    @Environment(\.workspaceStrings) private var ui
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
                    Text(ui("Tasks")).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                    WorkspaceSettingsCard {
                        if let value = options?.finishedLine {
                            finished(value).toggleStyle(WorkspaceSwitch(accent: session.palette))
                                .padding(.horizontal, 18).padding(.vertical, 6).frame(minHeight: 56)
                        }
                        if let current = options?.minutes {
                            if options?.finishedLine != nil { Theme.settingsDivider }
                            let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                            layout {
                                Text(ui("Pause long tasks after"))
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
                Section(ui("Tasks")) {
                    if let value = options?.finishedLine { finished(value).toggleStyle(.switch) }
                    if let current = options?.minutes { limit(current) }
                    status
                }
            }
        }
        .task(id: "\(session.reload):\(retry)") { if !saving { await load() } }
    }

    private func finished(_ value: Bool) -> some View {
        Toggle(ui("Summarize finished tasks in Main chat"), isOn: Binding(
            get: { value }, set: { next in apply { try await client.setFinishedLine(next) } }
        ))
        .disabled(saving)
        .accessibilityIdentifier("workspace.finished-line")
    }

    private func limit(_ current: Int) -> some View {
        Picker(ui("Pause long tasks after"), selection: Binding(
            get: { current }, set: { next in apply { try await client.setRunLimit(next) } }
        )) {
            ForEach(WorkspaceClient.Preferences.limits, id: \.self) { minutes in
                Text(Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide).locale(ui.formatLocale))).tag(minutes)
            }
        }
        .disabled(saving)
        .accessibilityIdentifier("workspace.run-limit")
    }

    @ViewBuilder private var status: some View {
        if let problem {
            Text(verbatim: problem).font(.callout)
            Button { retry += 1 } label: {
                Text(ui("Try Again")).frame(minHeight: polished ? 44 : nil)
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
            if !Task.isCancelled { problem = ui.error(error) }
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
            } catch { problem = ui.error(error) }
        }
    }
}

struct WorkspaceVoiceSettings: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @State private var saving = false

    var body: some View {
        let polished = session.index?.settingsSections.isEmpty == false && client.matchesAccessHost(session.host)
        VStack(spacing: polished ? 0 : 8) {
            if polished {
                WorkspaceSettingsHeader(title: ui("Voice input"), closeID: "voice-close") { dismiss() }
                    .disabled(saving)
            } else {
                HStack {
                    Text(ui("Voice settings")).font(.headline)
                    Spacer()
                    WorkspaceAction(title: ui("Close"), icon: "xmark", id: "voice-close", size: 44) { dismiss() }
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
    @Environment(\.workspaceStrings) private var ui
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
    @State private var languages: Dictation.Languages?
    @State private var dictation = Dictation(engines: .apple)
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
                    await recognize()
                } else { localStatus = ui("Use the full workspace for recognition on this Host.") }
            } catch {
                guard !Task.isCancelled, session.uses(client) else { return }
                problem = ui.error(error)
                session.accessFailed(error, from: client)
            }
        }
        .alert(ui("Change recognition for this workspace?"),
               isPresented: Binding(get: { proposed != nil }, set: { if !$0 { proposed = nil } }),
               presenting: proposed) { value in
            Button(Self.name(value.id, ui: ui)) { select(value.id) }.accessibilityIdentifier("workspace.voice-confirm")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.voice-cancel-change")
        } message: { _ in
            Text(ui("Using this option in the full workspace may send audio to a speech service."))
        }
    }

    private func recognize() async {
        let found = await dictation.languages()
        guard !Task.isCancelled else { return }
        languages = found
        localStatus = WorkspaceRecognition.status(found, ui)
    }

    /// Decision 0301: every language there is here, by name.
    private func language(_ found: Dictation.Languages) -> some View {
        let all = found.all.map { (tag: $0, name: WorkspaceRecognition.name($0, ui)) }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(ui("Spoken language")).font(polished ? .system(size: labelSize) : .body)
                Text(ui("Automatic follows the keyboard you use.")).font(polished ? .system(size: detailSize) : .caption).foregroundStyle(Theme.workspaceSecondary)
            }
            .fixedSize(horizontal: false, vertical: true).accessibilityHidden(true)
            Spacer(minLength: 0)
            Picker(ui("Spoken language"), selection: Binding(get: { found.choice }, set: { tag in
                dictation.choose(tag)
                Task { await recognize() }
            })) {
                Text(ui("Automatic")).tag("")
                ForEach(all, id: \.tag) { Text(verbatim: $0.name).tag($0.tag) }
            }
            .pickerStyle(.menu).labelsHidden().fixedSize().accessibilityIdentifier("workspace.voice-language")
        }
    }

    private var form: some View {
        VStack(spacing: 8) {
            if let problem {
                Text(verbatim: problem).font(.callout).padding(.horizontal, 20)
                Button(ui("Try Again")) { retry += 1 }.accessibilityIdentifier("workspace.voice-retry")
            }
            if let options {
                Form {
                    if let languages, !languages.all.isEmpty { language(languages) }
                    Section {
                        engine(.init(id: "auto", ready: true), current: options.engine)
                    } footer: {
                        Text(localStatus ?? ui("Automatic uses installed speech recognition when available. No audio is sent by this native chat."))
                    }
                    Section {
                        ForEach(options.engines) { option in engine(option, current: options.engine) }
                    } header: {
                        Text(ui("Other recognition options"))
                    } footer: {
                        Text(ui("These options use voice input in the full workspace. Recording never starts here."))
                    }
                    Button(ui("Open full workspace"), action: openFull).accessibilityIdentifier("workspace.voice-settings-full")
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
                        Text(uncertain ? ui("Check result") : ui("Try Again"))
                            .font(.system(size: labelSize, weight: .medium))
                            .padding(.horizontal, 18).frame(minHeight: 44)
                            .background(Theme.settingsCard, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.voice-retry")
                } else if let options {
                    #if os(iOS)
                    let intro = ui("Tap the microphone and speak: your words appear in the message box. Hold it to change the language.")
                    #else
                    let intro = ui("Click the microphone and speak: your words appear in the message box. Right-click it to change the language.")
                    #endif
                    Text(languages != nil ? intro : session.index?.talk == true ?
                         ui("Speech to text adds to your draft. With Talk, review and send one instruction at a time.") :
                         ui("How your speech becomes text when you use the mic."))
                        .font(.system(size: detailSize + 1)).foregroundStyle(Theme.workspaceSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if let languages, !languages.all.isEmpty {
                        WorkspaceSettingsCard { language(languages).padding(.horizontal, 18).frame(minHeight: 60) }
                    }
                    WorkspaceSettingsCard {
                        engine(.init(id: "auto", ready: true), current: options.engine)
                        ForEach(options.engines) { option in
                            Theme.settingsDivider
                            engine(option, current: options.engine)
                        }
                    }
                    WorkspaceSettingLink(title: ui("Open full workspace"), id: "voice-settings-full",
                                         external: true, action: openFull)
                }
                if saving || options == nil && problem == nil { ProgressView().frame(maxWidth: .infinity) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Theme.buttonHeight > 40 ? 20 : 24)
            .padding(.bottom, 24).disabled(saving)
        }
    }

    static func name(_ engine: String, ui: WorkspaceStrings) -> String {
        switch engine {
        case "auto": ui("Automatic")
        case "browser": ui("Device speech recognition")
        case "media": ui("Host speech service")
        case "gemini": "Gemini"
        case "openai": "OpenAI"
        default: engine
        }
    }

    private func detail(_ option: WorkspaceClient.VoiceSettings.Engine) -> String {
        switch option.id {
        case "auto": return localStatus ?? ui("Checking this device…")
        case "browser": return ui("In the full workspace, your device may send audio to its speech service.")
        case "media": return option.ready ? ui("Speech to text only. Runs on your computer.") :
            ui("Speech to text only. The service isn’t running on your computer.")
        default:
            let provider = Self.name(option.id, ui: ui)
            return option.ready ? ui("Speech to text only. Uses your \(provider) connection.") :
                ui("Speech to text only. Connect \(provider) in Models to use this.")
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
                    Text(verbatim: Self.name(option.id, ui: ui))
                        .font(polished ? .system(size: labelSize) : .body)
                        .foregroundStyle(polished && !option.ready ? Theme.workspaceSecondary : Theme.text)
                    if polished {
                        Text(verbatim: detail(option)).font(.system(size: detailSize)).foregroundStyle(Theme.workspaceSecondary)
                    } else if !option.ready {
                        Text(ui("This item is unavailable.")).font(.caption).foregroundStyle(Theme.secondaryText)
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
                    problem = ui("Couldn’t confirm the change. Check which option is selected before trying again.")
                } else { problem = ui.error(error) }
                if (error as? ComputerAPI.Failure)?.status == 401 { session.accessFailed(error, from: client) }
            }
        }
    }
}
