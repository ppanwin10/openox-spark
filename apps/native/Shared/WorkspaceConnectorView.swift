import SwiftUI

struct WorkspaceConnectorView: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Connector = WorkspaceClient.Connector
    let item: WorkspaceClient.Collection.Row
    let domain: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let changed: () -> Void
    var settingsLink: ((String) -> Void)?
    @State var reviewing = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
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
                            Button(ui("Manage connections")) {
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
            control(ui("Manage connections"), id: "connector-manage", external: true) { open(path) }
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
        guard !saving, session.uses(client), session.settingsPresented, session.index?.connectorSettings == true,
              client.matchesAccessHost(session.host) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        settingsLink?(path)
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

private extension WorkspaceClient.PermissionInventory.Action.Policy {
    func title(_ ui: WorkspaceStrings) -> String {
        switch self {
        case .allow: return ui("Allow")
        case .ask: return ui("Ask")
        case .block: return ui("Deny")
        }
    }
}
