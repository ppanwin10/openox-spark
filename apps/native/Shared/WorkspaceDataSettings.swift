import SwiftUI

struct WorkspaceDataSettings: View {
    enum Page: Hashable { case overview, privacy, archived }
    private typealias Chat = WorkspaceClient.ArchivedChat
    private enum Content {
        case checking, overview(WorkspaceClient.DataOverview), archived([Chat], String?), unavailable
        case unconfirmed(Chat, checkFailed: Bool)
    }

    let page: Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    @Binding var saving: Bool
    let show: (Page) -> Void
    let full: (String) -> Void
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .caption) private var caption: CGFloat = 12
    @State private var content = Content.checking
    @State private var retry = 0

    private var eligible: Bool {
        phase == .active && session.uses(client) && session.settingsPresented &&
            session.index?.dataSettings == true && client.matchesAccessHost(session.host)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            if !eligible { Text(ui("This item is unavailable.")) }
            else if page == .privacy { privacy }
            else {
                switch content {
                case .checking:
                    ProgressView(ui("Checking…")).frame(minHeight: 44).accessibilityIdentifier("workspace.data-loading")
                case .unavailable:
                    WorkspaceSettingsCard {
                        WorkspaceSettingLink(title: ui("Try Again"), id: "data-retry", leadingIcon: "arrow.clockwise",
                            detail: page == .archived ? ui("Couldn’t load archived chats.") : ui("Couldn’t load Data controls.")) { retry += 1 }
                    }
                case .overview(let state): overview(state)
                case .archived(let rows, let result): archive(rows, result: result)
                case .unconfirmed(let chat, let failed):
                    let check = { restore(chat, check: true) }
                    WorkspaceSettingsCard {
                        WorkspaceSettingLink(title: ui("Check result"), id: "data-check", leadingIcon: "arrow.clockwise",
                            detail: failed ? ui("Couldn’t check the result. Try again. The change hasn’t been sent again.") :
                                ui("Couldn’t confirm whether “\(title(chat))” returned to Side chats. Checking won’t send the change again."),
                            action: check)
                    }
                    .privacySensitive()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(session.reload):\(retry):\(eligible)") {
            guard eligible, !saving, page != .privacy else { return }
            if case .unconfirmed = content { return }
            content = .checking
            do {
                let loaded: Content
                if page == .archived { loaded = .archived(try await client.archivedChats(), nil) }
                else { loaded = .overview(try await client.dataOverview()) }
                guard !Task.isCancelled, eligible, !saving else { return }
                content = loaded
            } catch {
                guard !Task.isCancelled, eligible, !saving else { return }
                session.accessFailed(error, from: client)
                content = .unavailable
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: caption)).foregroundStyle(Theme.workspaceSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func overview(_ state: WorkspaceClient.DataOverview) -> some View {
        let learn = { show(.privacy) }
        WorkspaceSettingsCard {
            Button(action: learn) {
                HStack(alignment: .top, spacing: 12) {
                    if !typeSize.isAccessibilitySize {
                        Image(systemName: "person.crop.circle.badge.checkmark").font(.system(size: 20))
                            .frame(width: 24).accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(ui("Your privacy is important"))
                        note(ui("See what stays on this computer and what your AI service receives."))
                        Text(ui("Learn more")).font(.system(size: caption)).foregroundStyle(Color(light: 0x2559B8, dark: 0x99CCFF))
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18).padding(.vertical, 14).frame(minHeight: 82).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.data-learn")
        }
        VStack(alignment: .leading, spacing: 8) {
            WorkspaceSettingsCard {
                Toggle(ui("Help improve AI models"), isOn: .constant(state.collector.sending))
                    .toggleStyle(WorkspaceSwitch()).disabled(true)
                    .padding(.horizontal, 18).padding(.vertical, 10).accessibilityIdentifier("workspace.data-training")
            }
            note(ui("This app doesn’t collect your content for training.")).padding(.horizontal, 12)
        }
        if state.resetPending {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Open full workspace"), id: "data-reset-pending", external: true,
                                     detail: ui("Changes are paused until the reset is complete. Check its status in Data controls.")) {
                    full("settings/data")
                }
            }
        } else {
            WorkspaceSettingsCard {
                WorkspaceSettingLink(title: ui("Archived chats"), id: "data-archived") { show(.archived) }
                if session.index?.combinedData == true {
                    Theme.settingsDivider
                    handoff(ui("Combined from other devices"), "combined")
                }
                Theme.settingsDivider
                handoff(ui("Import memory"), "import")
                Theme.settingsDivider
                handoff(ui("Export your information"), "export")
            }
            if client.offlineCopy {
                WorkspaceSettingsCard {
                    handoff(ui("This device’s copy"), "copy", detail: ui("Check what’s saved on this device in the full workspace."))
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                WorkspaceSettingsCard {
                    handoff(ui("Review reset"), "reset").foregroundStyle(Color(light: 0xAD3226, dark: 0xFF978A))
                }
                note(ui("Reset permanently deletes chats, files and tasks. Passwords, settings and devices stay."))
                    .padding(.horizontal, 12)
            }
        }
    }

    private func handoff(_ title: String, _ destination: String, detail: String? = nil) -> some View {
        WorkspaceSettingLink(title: title, id: "data-" + destination, external: true, detail: detail) {
            if eligible { full("settings/data?review=" + destination) }
        }
    }

    private func explanation(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(verbatim: title).fontWeight(.semibold).accessibilityAddTraits(.isHeader)
            note(detail)
        }
    }

    @ViewBuilder private var privacy: some View {
        explanation(ui("Stays on this computer"), ui("Chats, files, memory and tasks are saved on \(session.host.name). Your paired devices can see them."))
        explanation(ui("Sent to your AI service"), ui("When you chat, your messages, the files you add and tool results go to the AI service you choose. Its own privacy policy applies."))
        explanation(ui("Model training"), ui("This app doesn’t collect your content for training."))
        explanation(ui("Passwords"), ui("Website passwords and service keys are kept in private files on this computer, not in an encrypted vault."))
    }

    private func title(_ chat: Chat) -> String { chat.title.isEmpty ? ui("Untitled") : chat.title }

    @ViewBuilder private func archive(_ rows: [Chat], result: String?) -> some View {
        if let result {
            Text(verbatim: result).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.data-result")
        }
        if rows.isEmpty {
            Text(ui("No archived chats")).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.data-empty")
        } else {
            LazyVStack(spacing: 0) {
                ForEach(rows) { chat in
                    if chat.id != rows.first?.id { Theme.settingsDivider }
                    archiveRow(chat)
                }
            }
            .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16))
            .privacySensitive()
        }
        WorkspaceSettingsCard {
            WorkspaceSettingLink(title: ui("Refresh"), id: "data-refresh", leadingIcon: "arrow.clockwise") { retry += 1 }
        }
    }

    private func archiveRow(_ chat: Chat) -> some View {
        let when = Date(timeIntervalSince1970: Double(chat.activity) / 1000)
            .formatted(.relative(presentation: .named).locale(ui.formatLocale))
        let unarchive = { restore(chat, check: false) }
        return HStack(spacing: 0) {
            WorkspaceSettingLink(title: title(chat), id: "archive-open.\(chat.id)", external: true,
                                 detail: chat.review == nil ? ui("Open this chat to check for unfinished work.") : when) {
                if eligible { full(chat.settingsPath) }
            }
            if chat.review != nil {
                Button(action: unarchive) {
                    Image(systemName: "tray.and.arrow.up").font(.system(size: 18))
                        .frame(width: 48, height: 48).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).padding(.trailing, 6).help(ui("Unarchive"))
                .accessibilityLabel(ui("Unarchive: \(title(chat))")).accessibilityIdentifier("workspace.archive-restore.\(chat.id)")
            }
        }
    }

    private func restore(_ chat: Chat, check: Bool) {
        guard eligible, !saving else { return }
        switch content {
        case .archived(let rows, _) where !check && rows.contains(where: { $0.id == chat.id && $0.review == chat.review }): break
        case .unconfirmed(let held, _) where check && held.review == chat.review: break
        default: return
        }
        saving = true
        Task {
            defer { saving = false }
            do {
                let restored: Bool
                if check { restored = try await client.isUnarchived(chat) }
                else { try await client.unarchive(chat); restored = true }
                let rows = try await client.archivedChats()
                guard session.uses(client) else { return }
                let present = rows.contains { $0.id == chat.id }
                let result = present ? ui("The chat is still archived.") : restored ? ui("Chat unarchived") :
                    ui("This chat changed or has work in progress. Review it again.")
                content = .archived(rows, result)
            } catch {
                guard session.uses(client) else { return }
                session.accessFailed(error, from: client)
                content = .unconfirmed(chat, checkFailed: check)
            }
        }
    }
}
