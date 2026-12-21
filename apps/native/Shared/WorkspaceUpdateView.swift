import SwiftUI

extension WorkspaceClient.AgentUpdate {
    var status: String {
        if cancelled { return String(localized: "Cancelled") }
        return unread ? String(localized: "Unread") : String(localized: "Read")
    }

    fileprivate var handoff: String {
        switch delivery {
        case .pending: String(localized: "Waiting for notification handoff")
        case .sending: String(localized: "Submitting to the push service")
        case .accepted: String(localized: "The push service accepted this update. Display on the device isn’t confirmed.")
        case .failed: String(localized: "The push service didn’t accept this update.")
        case .unknown: String(localized: "Push outcome unknown. It won’t be retried automatically.")
        case .inApp: String(localized: "Saved here. No push delivery requested.")
        case .suppressed: String(localized: "Push skipped")
        }
    }
}

struct WorkspaceUpdateRow: View {
    let item: WorkspaceClient.AgentUpdate
    let sourceTitle: String?
    let opening, sending: Bool
    let openChat: (() -> Void)?
    let inspect: () -> Void

    private var subtitle: String {
        let date = item.saved.formatted(date: Calendar.current.isDateInToday(item.saved) ? .omitted : .abbreviated, time: .shortened)
        return [item.cancelled ? item.status : nil, sourceTitle, date].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 4) {
            Button(action: openChat ?? inspect) {
                HStack(spacing: 8) {
                    Image(systemName: openChat == nil ? "list.bullet" : "bubble.left")
                        .font(.system(size: 15)).frame(width: 16).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: item.title)
                            #if os(macOS)
                            .font(.system(size: 13, weight: .medium))
                            #else
                            .font(.subheadline.weight(.medium))
                            #endif
                            .foregroundStyle(Theme.text)
                        Text(verbatim: item.body).lineLimit(2)
                        Text(verbatim: subtitle)
                    }
                    #if os(macOS)
                    .font(.system(size: 12))
                    #else
                    .font(.footnote)
                    #endif
                    .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if opening { ProgressView().controlSize(.small) }
                    else if item.unread {
                        Circle().fill(Theme.accent).frame(width: 8, height: 8).accessibilityHidden(true)
                    }
                }
                .multilineTextAlignment(.leading).padding(.vertical, 10).frame(minHeight: 50).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(item.status)
            .disabled(sending && openChat != nil)
            .accessibilityHint(openChat == nil ? String(localized: "Update details") : String(localized: "Open original chat"))
            .accessibilityIdentifier("workspace.update.\(item.id)")
            WorkspaceAction(title: String(localized: "Update details"), icon: "ellipsis", id: "update-detail.\(item.id)",
                            glyph: 16, action: inspect)
                .accessibilityHint(Text(verbatim: "\(item.title) · \(item.body)"))
        }
    }
}

struct WorkspaceUpdateView: View {
    private enum ReadState { case ready, sending, uncertain, checking, manual }
    let original: WorkspaceClient.AgentUpdate
    let client: WorkspaceClient
    let session: WorkspaceSession
    let latest: () -> WorkspaceClient.AgentUpdate?
    var fromChat = false
    let open: (WorkspaceClient.UpdateSource) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    #if os(macOS)
    @Environment(\.controlActiveState) private var controlState
    #endif
    @State private var item: WorkspaceClient.AgentUpdate?
    @State private var state = ReadState.ready
    @State private var retry = 0
    @State private var visible: Bool?
    @State private var closing = false
    @State private var opening = false
    @State private var problem: String?
    @State private var sourceProblem: String?
    @State private var operation: Task<Void, Never>?

    private var active: Bool {
        #if os(macOS)
        guard controlState == .key else { return false }
        #endif
        return !closing && phase == .active && session.uses(client)
    }
    private var busy: Bool { opening || state == .sending || state == .checking }
    private var automatic: Bool { active && visible == true && !busy && state == .ready && item?.unread == true }
    private var unconfirmed: Bool { state == .uncertain || state == .checking }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(String(localized: "Update details")).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "update-close", size: 50) {
                    closing = true
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.leading, 20).padding(.trailing, 12).padding(.top, 8)
            if let item {
                GeometryReader { area in
                    let height = area.size.height
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(verbatim: item.title).font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                                Text(verbatim: item.body).font(.body).textSelection(.enabled)
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            .onGeometryChange(for: Bool.self) { proxy in
                                let frame = proxy.frame(in: .named("workspace.update-scroll"))
                                return frame.height > 0 && frame.minY >= 0 && frame.maxY <= height
                            } action: { visible = $0 }
                            Divider()
                            evidence(item)
                            if !item.cancelled {
                                action(fromChat ? String(localized: "Open full workspace") : String(localized: "Open related item"),
                                       icon: fromChat ? "arrow.up.forward" : "arrow.right", id: "source") { reveal(item) }
                                    .disabled(session.sending)
                                if let sourceProblem { Text(verbatim: sourceProblem).font(.callout) }
                            }
                            if let problem {
                                Text(verbatim: problem).font(.callout).accessibilityIdentifier("workspace.update-feedback")
                            }
                            if item.unread && (visible == false || state == .manual || unconfirmed) {
                                if unconfirmed {
                                    action(String(localized: "Check read state"), icon: "arrow.clockwise", id: "verify") {
                                        acknowledge(item, checking: true)
                                    }
                                } else {
                                    action(String(localized: "Mark as read"), icon: "checkmark", id: "mark") {
                                        acknowledge(item, checking: false)
                                    }
                                }
                            } else if original.unread && item.readAt != nil && visible == false {
                                actionLabel(String(localized: "Mark as read"), icon: "checkmark")
                                    .hidden()
                                    .overlay {
                                        Label(String(localized: "Read"), systemImage: "checkmark.circle")
                                            .accessibilityIdentifier("workspace.update-receipt")
                                    }
                            }
                            Text(String(localized: "Read status is shared. Reading an update doesn’t approve an action or complete a task."))
                                .font(.footnote).foregroundStyle(Theme.secondaryText)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 20).padding(.vertical, 16)
                    }
                    .coordinateSpace(name: "workspace.update-scroll")
                }
            } else if let problem {
                ContentUnavailableView {
                    Label(String(localized: "Update unavailable"), systemImage: "tray")
                } description: {
                    Text(verbatim: problem)
                } actions: {
                    Button { retry += 1 } label: {
                        Text(String(localized: "Try Again")).fontWeight(.medium)
                            .padding(.horizontal, 20).frame(minHeight: 50)
                            .background(Theme.surface, in: Capsule()).contentShape(Rectangle())
                    }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.update-retry")
                }
            } else {
                ProgressView(String(localized: "Loading update…")).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Color.workspaceBackground)
        .task(id: retry) { await load() }
        .onChange(of: latest()) { _, current in adoptRead(current) }
        .task(id: automatic) {
            guard automatic else { return }
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            if automatic, !Task.isCancelled, let item { acknowledge(item, checking: false) }
        }
        .onDisappear { closing = true; operation?.cancel() }
        #if os(macOS)
        .frame(width: 440, height: 490)
        #endif
    }

    private func evidence(_ item: WorkspaceClient.AgentUpdate) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: unconfirmed ? String(localized: "Read status unknown") : item.status)
                .fontWeight(.medium).accessibilityIdentifier("workspace.update-state")
            Text(String(localized: "Saved: \(item.saved.formatted(date: .abbreviated, time: .shortened))"))
            if item.target.hasPrefix("/#/todos/") {
                Text(String(localized: "Original reminder: \(item.occurred.formatted(date: .abbreviated, time: .shortened))"))
            }
            Text(verbatim: item.handoff).accessibilityIdentifier("workspace.update-delivery")
        }
        .font(.callout).fixedSize(horizontal: false, vertical: true)
    }

    private func actionLabel(_ title: String, icon: String) -> some View {
        Label(title, systemImage: icon).multilineTextAlignment(.leading)
            .padding(.horizontal, 16).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 50)
    }

    private func action(_ title: String, icon: String, id: String, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            actionLabel(title, icon: icon)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18)).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!active || busy).accessibilityIdentifier("workspace.update-\(id)")
    }

    private func load() async {
        problem = nil
        do {
            let result = try await client.updateDetail(original)
            guard !Task.isCancelled, !closing, session.uses(client) else { return }
            item = result
            adoptRead(latest())
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }

    private func adoptRead(_ current: WorkspaceClient.AgentUpdate?) {
        guard let item, item.unread, let current, current.matches(item), !current.unread,
              session.uses(client), !closing, !unconfirmed, state != .sending else { return }
        self.item = current
        problem = nil
    }

    private func acknowledge(_ value: WorkspaceClient.AgentUpdate, checking: Bool) {
        guard active, !busy, value.unread, checking == (state == .uncertain) else { return }
        state = checking ? .checking : .sending
        problem = nil
        operation = Task {
            do {
                let result = try await (checking ? client.updateDetail(value) : client.markUpdate(value))
                guard !Task.isCancelled, !closing, session.uses(client) else { return }
                item = result
                state = .manual
                if result.unread { problem = String(localized: "Still unread. You can mark it as read now.") }
            } catch {
                guard !Task.isCancelled else { return }
                let status = (error as? ComputerAPI.Failure)?.status
                if checking || status == nil || status == 0 || status == 408 || (status ?? 0) >= 500 {
                    state = .uncertain
                    problem = String(localized: "Read status wasn’t confirmed. Check it before trying again.")
                } else {
                    state = .manual
                    problem = error.localizedDescription
                }
            }
        }
    }

    private func reveal(_ value: WorkspaceClient.AgentUpdate) {
        guard active, !busy, !session.sending else { return }
        opening = true
        sourceProblem = nil
        operation = Task {
            defer { opening = false }
            do {
                let source = try await client.updateSource(value)
                guard active, !Task.isCancelled, !session.sending else { return }
                if fromChat {
                    guard case .chat(let id) = source, id == session.chatID else { throw WorkspaceClient.Issue.replaced }
                }
                open(source)
                closing = true
                dismiss()
            } catch {
                if !Task.isCancelled { sourceProblem = String(localized: "The original item isn’t available. Nothing was recreated.") }
            }
        }
    }
}
