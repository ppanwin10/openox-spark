import SwiftUI
import WebKit

enum WorkspaceOutbox {
    enum State: String, Decodable { case stored, unsaved, waiting, review, empty, unavailable }

    struct Snapshot: Decodable {
        let scope: HostRecord.ChatScope
        let at: Double
        let main: Int?
        let waiting: State
        let chat: WorkspaceClient.Chat

        var date: Date { Date(timeIntervalSince1970: at / 1000) }
        var current: Bool { (0..<(30 * 86_400)).contains(Date().timeIntervalSince(date)) }
    }

    private struct Message: Encodable {
        let profile, device: String
        let epoch, chat: Int
        let id, text: String?
        let files: [String]
        let model: WorkspaceClient.Model?
    }

    private static func workspace(_ host: HostRecord, scope: HostRecord.ChatScope, allowLocal: Bool = false) -> WKWebView? {
        let app = AppModel.shared
        guard let page = app.webView, let selected = app.previewHost,
              host.kind == .remote && host.connectionID == scope.profile || allowLocal && host.kind == .thisMac && HostAddress.isLoopback(host.origin),
              let url = page.url, host.owns(url), ["/", "/index.html"].contains(url.path), url.query == nil,
              selected.id == host.id, selected.origin == host.origin,
              selected.connectionID == host.connectionID, selected.caFingerprint == host.caFingerprint,
              page.configuration.websiteDataStore === WebsiteData.store(for: host.id) else { return nil }
        return page
    }

    struct SideHold {
        let page: WKWebView?
        let host: HostRecord
        let scope: HostRecord.ChatScope
        let request = UUID().uuidString.lowercased()

        func finish(changed: Bool, replacement: Int? = nil) async throws {
            guard let page else { return }
            guard page === WorkspaceOutbox.workspace(host, scope: scope, allowLocal: true) else { throw WorkspaceClient.Issue.replaced }
            var arguments: [String: Any] = ["request": request, "changed": changed]
            if let replacement { arguments["replacement"] = replacement }
            let script = replacement == nil ? "return window.openoxFinishSideChat(request, changed)" :
                "return window.openoxFinishSideChat(request, changed, replacement)"
            let released = try await page.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page)
            guard released as? Bool == true else { throw WorkspaceClient.Issue.incompatible }
        }
    }

    static func holdSideChat(in session: WorkspaceSession, client: WorkspaceClient, chat: Int, replacing: Bool = false) async throws -> SideHold? {
        let app = AppModel.shared
        guard session.uses(client), let scope = client.chatScope, app.filesInFlight == 0, app.navigation == nil,
              app.popup == nil, app.keptViewer == nil, app.download == nil, app.hostSwitch == nil else { return nil }
        #if os(macOS)
        if app.mainWorkspace === session, app.webView == nil {
            guard !app.switchingWorkspace, !client.offlineCopy || app.releasedFullWorkspace else { return nil }
            return SideHold(page: nil, host: session.host, scope: scope)
        }
        #endif
        guard let page = workspace(session.host, scope: scope, allowLocal: true), let url = page.url, !page.isLoading,
              page.microphoneCaptureState == .none, page.cameraCaptureState == .none else { return nil }
        let hold = SideHold(page: page, host: session.host, scope: scope)
        let input: [String: Any] = ["profile": scope.profile, "device": scope.device, "epoch": scope.epoch, "chat": chat, "request": hold.request]
        let script = replacing ? "return window.openoxRerunReady ? await window.openoxRerunReady(input) : false" :
            "return window.openoxSideChatReady ? await window.openoxSideChatReady(input) : false"
        let clear = try await page.callAsyncJavaScript(script, arguments: ["input": input], in: nil, contentWorld: .page)
        guard clear as? Bool == true else { return nil }
        guard session.uses(client), page === workspace(session.host, scope: scope, allowLocal: true), !page.isLoading,
              page.url == url, app.navigation == nil, app.filesInFlight == 0, app.hostSwitch == nil else {
            try await hold.finish(changed: false)
            return nil
        }
        return hold
    }

    static func previewChat(for host: HostRecord, client: WorkspaceClient) async throws -> WorkspaceClient.ChatEntry? {
        guard AppModel.shared.webView != nil else { return nil }
        guard let scope = client.chatScope, client.matchesAccessHost(host),
              let page = workspace(host, scope: scope, allowLocal: true), let url = page.url, !page.isLoading else {
            throw WorkspaceClient.Issue.incompatible
        }
        let result = try await page.evaluateJavaScript("window.openoxPreviewChat?.() ?? null")
        try Task.checkCancellation()
        guard page === workspace(host, scope: scope, allowLocal: true), page.url == url, !page.isLoading else {
            throw WorkspaceClient.Issue.replaced
        }
        guard let result, !(result is NSNull) else { return nil }
        guard let text = result as? String, let entry = WorkspaceClient.ChatEntry(text) else { throw WorkspaceClient.Issue.incompatible }
        return entry
    }

    static func savedChat(for host: HostRecord) async throws -> Snapshot? {
        let app = AppModel.shared
        guard AppModel.nativeSavedChat, let scope = app.previewHost?.savedChatScope, OfflineShell.opens(host),
              let page = workspace(host, scope: scope) else { return nil }
        let input = try JSONSerialization.jsonObject(with: JSONEncoder().encode(scope))
        let raw = try await page.callAsyncJavaScript("return window.openoxSavedChat ? await window.openoxSavedChat(scope) : null",
                                                     arguments: ["scope": input], in: nil, contentWorld: .page)
        try Task.checkCancellation()
        guard let string = raw as? String, string.utf8.count <= 1_048_576,
              page === workspace(host, scope: scope), app.previewHost?.savedChatScope == scope, OfflineShell.opens(host) else { return nil }
        let result = try JSONDecoder().decode(Snapshot.self, from: Data(string.utf8))
        let chat = result.chat
        guard result.current, result.scope == scope, [.empty, .waiting, .review].contains(result.waiting),
              chat.summary.visible, chat.summary.id > 0, chat.summary.model?.pinned == true, !chat.busy, !chat.summary.busy, !chat.needsAttention,
              (1...100).contains(chat.blocks.count), Set(chat.blocks.map(\.id)).count == chat.blocks.count,
              chat.blocks.allSatisfy({ $0.fromPerson || $0.kind.type == "agentContent" }) else { return nil }
        return result
    }

    static func call(host: HostRecord, scope: HostRecord.ChatScope, chat: Int, request: UUID? = nil,
                     text: String? = nil, files: [String] = [], model: WorkspaceClient.Model? = nil) async throws -> State {
        guard let page = workspace(host, scope: scope) else { return .unavailable }
        let value = Message(profile: scope.profile, device: scope.device, epoch: scope.epoch, chat: chat,
                            id: request?.uuidString.lowercased(), text: text, files: files, model: model)
        let input = try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
        let result = try await page.callAsyncJavaScript(
            "return window.openoxKeepMessage ? await window.openoxKeepMessage(message) : 'unavailable'",
            arguments: ["message": input], in: nil, contentWorld: .page)
        guard page === workspace(host, scope: scope), let reply = result as? String,
              let state = State(rawValue: reply) else { throw WorkspaceClient.Issue.unconfirmed }
        return state
    }
}

struct WorkspaceOutboxStatus: View {
    let session: WorkspaceSession
    let state: WorkspaceOutbox.State
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let status = state == .review ? String(localized: "A waiting message needs review.") :
            String(localized: "Saved on this device. Waiting to send.")
        let compact = state == .review ? String(localized: "Needs review") : String(localized: "Waiting to send")
        HStack {
            Text(verbatim: typeSize.isAccessibilitySize ? compact : status)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(status)
                .accessibilityIdentifier("workspace.outbox-status")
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
                    if let at = session.savedChat?.date {
                        Text(String(localized: "Recent messages · saved \(at.formatted(date: .abbreviated, time: .shortened))"))
                            .font(.caption).foregroundStyle(Theme.secondaryText)
                            .accessibilityIdentifier("workspace.saved-time")
                    } else if let at = session.checkedAt {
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
            }.dynamicTypeSize(...DynamicTypeSize.xxxLarge)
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
                            WorkspaceText(text: message, markdown: !block.fromPerson && session.savedChat == nil).textSelection(.enabled)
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
                if session.savedChat?.current == false { session.savedChatRemoved(); return }
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                if !Task.isCancelled && !session.loading && !session.sending { session.reload += 1 }
            }
        }
    }
}
