import SwiftUI
import WebKit

enum WorkspaceOutbox {
    enum State: String { case stored, unsaved, waiting, review, empty, unavailable }

    private struct Message: Encodable {
        let profile, device: String
        let epoch, chat: Int
        let id, text: String?
        let files: [String]
        let model: WorkspaceClient.Model?
    }

    static func call(host: HostRecord, client: WorkspaceClient, chat: Int, request: UUID? = nil,
                     text: String? = nil, files: [String] = [], model: WorkspaceClient.Model? = nil) async throws -> State {
        let app = AppModel.shared
        guard let device = client.device, !device.isEmpty, let page = app.webView, host.kind == .remote,
              let url = page.url, host.owns(url), ["/", "/index.html"].contains(url.path), url.query == nil,
              host.connectionID == client.connection, app.previewHost?.id == host.id,
              page.configuration.websiteDataStore === WebsiteData.store(for: host.id) else { return .unavailable }
        let value = Message(profile: client.connection, device: device, epoch: client.epoch, chat: chat,
                            id: request?.uuidString.lowercased(), text: text, files: files, model: model)
        let input = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
        let result = try await page.callAsyncJavaScript(
            "return window.openoxKeepMessage ? await window.openoxKeepMessage(message) : 'unavailable'",
            arguments: ["message": input], in: nil, contentWorld: .page)
        guard page === app.webView, app.previewHost?.id == host.id, let reply = result as? String,
              let state = State(rawValue: reply) else { throw WorkspaceClient.Issue.unconfirmed }
        return state
    }
}

struct WorkspaceOutboxStatus: View {
    let session: WorkspaceSession
    let state: WorkspaceOutbox.State

    var body: some View {
        HStack {
            Text(state == .review ? String(localized: "A waiting message needs review.") :
                    String(localized: "Saved on this device. Waiting to send."))
                .frame(maxWidth: .infinity, alignment: .leading)
            WorkspaceAction(title: String(localized: "Refresh"), icon: "arrow.clockwise", id: "outbox-refresh", size: 44) {
                Task { await session.checkOutbox() }
            }
            WorkspaceAction(title: String(localized: "Open full workspace"), icon: "arrow.up.forward", id: "outbox-open", size: 44) {
                session.openFull(session.fullPath)
            }
        }
        .font(.callout)
    }
}

struct WorkspaceOfflineChat: View {
    @Bindable var session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Label(String(localized: "Offline"), systemImage: "wifi.slash").font(.headline)
                    Text(verbatim: session.title + " · " + session.host.name).font(.callout).lineLimit(1)
                    if let at = session.checkedAt {
                        Text(String(localized: "Last connected \(at.formatted(date: .abbreviated, time: .shortened))"))
                            .font(.caption).foregroundStyle(Theme.secondaryText)
                    }
                }
                Spacer()
                WorkspaceAction(title: String(localized: "Try Again"), icon: "arrow.clockwise", id: "offline-retry", size: 44) {
                    session.reload += 1
                }.disabled(session.loading || session.sending)
                WorkspaceAction(title: String(localized: "Done"), icon: "xmark", id: "offline-close", size: 44) {
                    dismiss()
                }.disabled(session.sending)
            }
            ScrollView {
                LazyVStack(spacing: 14) {
                    ForEach(chat.blocks) { block in
                        if block.fromPerson, let names = block.kind.files {
                            ForEach(Array(names.enumerated()), id: \.offset) { _, path in
                                Label((path as NSString).lastPathComponent, systemImage: "doc")
                                    .font(.callout).lineLimit(1).truncationMode(.middle)
                                    .frame(maxWidth: .infinity, alignment: .trailing)
                            }
                        }
                        if let message = block.message, !message.isEmpty {
                            WorkspaceText(text: message, markdown: !block.fromPerson).textSelection(.enabled)
                                .padding(12).background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
                                .frame(maxWidth: .infinity, alignment: block.fromPerson ? .trailing : .leading)
                        }
                    }
                }
            }.defaultScrollAnchor(.bottom).scrollDismissesKeyboard(.interactively)
            if let note = session.notice { Text(verbatim: note).font(.callout) }
            if let state = session.outbox { WorkspaceOutboxStatus(session: session, state: state) }
            WorkspaceDraftAccessories(session: session) {}
            TextField(String(localized: "Message"), text: $session.text, axis: .vertical)
                .textFieldStyle(.plain).lineLimit(1...4)
                .frame(minHeight: 24)
                .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 20))
                .disabled(session.sending || session.delivery != nil)
                .accessibilityIdentifier("workspace.offline-message")
            if chat.busy || chat.needsAttention || session.delivery != nil || session.quote != nil {
                Text(String(localized: "Reconnect to review this task before sending.")).font(.callout)
            } else {
                Button { Task { await session.keepMessage() } } label: {
                    Text(String(localized: "Send when connected")).fontWeight(.medium)
                        .foregroundStyle(session.canKeepMessage ? Color.workspaceBackground : Theme.secondaryText)
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                        .background(session.canKeepMessage ? Theme.text : Theme.surface, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).disabled(!session.canKeepMessage)
                .accessibilityIdentifier("workspace.keep-message")
            }
        }
        .padding(20).frame(maxWidth: 700)
        .task(id: phase) {
            while phase == .active && session.offline {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                if !Task.isCancelled && !session.loading && !session.sending { session.reload += 1 }
            }
        }
    }
}
