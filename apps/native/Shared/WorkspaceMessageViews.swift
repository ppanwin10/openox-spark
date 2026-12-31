import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Decision 0302: what a sent reply answers, above its bubble: plain words, two lines at most. It goes to the original.
struct WorkspaceSentQuote: View {
    @Environment(\.workspaceStrings) private var ui
    let text, id: String
    let open: () -> Void
    @ScaledMetric(relativeTo: .footnote) private var size: CGFloat = 13

    var body: some View {
        Button(action: open) {
            HStack(spacing: 6) {
                Image("ChatReply").resizable().frame(width: 14, height: 14).accessibilityHidden(true)
                Text(verbatim: text).font(.system(size: size)).multilineTextAlignment(.leading).lineLimit(2)
            }
            .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 6)
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .frame(maxWidth: 520, alignment: .trailing).frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityLabel(ui("Original message: \(text)"))
        .accessibilityIdentifier("workspace.sent-quote.\(id)")
        .help(ui("Original message"))
    }
}

struct WorkspaceQueueOptions: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let target: String
    var inline = false
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        if session.quote != nil || session.text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/") {
            Text(ui("Replies and skills can be sent after this task finishes.")).font(.callout)
        } else if inline && session.index?.focusedComposer != true {
            if session.canSend {
                sendAfter.font(.system(size: 13)).foregroundStyle(Theme.workspaceSecondary)
                    .padding(.horizontal, 8).padding(.bottom, 2)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        } else if !session.text.isEmpty || !session.files.isEmpty {
            let layout = type >= .xxLarge ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 12))
            layout {
                Label(ui("Send to task"), systemImage: "arrow.up.circle")
                    .foregroundStyle(Theme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if session.index?.focusedComposer != true { sendAfter }
            }.font(.callout)
        }
    }

    private var sendAfter: some View {
        Button { Task { await session.submit(target: target, steer: false) } } label: {
            Text(ui("Send after it finishes"))
                .padding(.horizontal, inline ? 2 : 0)
                .frame(minHeight: inline ? 26 : 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!session.canSend).accessibilityIdentifier("workspace.send-after")
    }
}

struct WorkspaceRerunWarning: View {
    @Environment(\.workspaceStrings) private var ui
    let message: String
    let dismiss: (Bool) -> Void
    @ScaledMetric(relativeTo: .subheadline) private var titleSize: CGFloat = 15
    @ScaledMetric(relativeTo: .footnote) private var detailSize: CGFloat = 13

    private var reason: some View {
        Text(verbatim: message)
            .font(.system(size: detailSize, weight: .medium)).lineSpacing(2)
            .foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("workspace.rerun-reason")
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .circular)
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle")
                .font(.system(size: 14)).foregroundStyle(Theme.danger)
                .frame(width: 16, height: 18).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                ViewThatFits(in: .vertical) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(ui("This changed somewhere else"))
                            .font(.system(size: titleSize, weight: .semibold)).accessibilityAddTraits(.isHeader)
                        reason
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    ScrollView { reason.padding(.bottom, 6) }
                        .scrollBounceBehavior(.basedOnSize).scrollIndicatorsFlash(onAppear: true)
                }
                .frame(maxHeight: 128, alignment: .topLeading).fixedSize(horizontal: false, vertical: true)
                Button { dismiss(true) } label: {
                    Text(ui("Reload"))
                        .font(.system(size: detailSize, weight: .medium))
                        .padding(.horizontal, 12).frame(minHeight: 32)
                        .background(Theme.text.opacity(0.07), in: Capsule())
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.rerun-reload")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            WorkspaceAction(title: ui("Close"), icon: "xmark", id: "rerun-dismiss", size: 28, glyph: 12) {
                dismiss(false)
            }
            .padding(.trailing, -6).padding(.top, -4)
        }
        .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 8)
        .frame(maxWidth: 560)
        .background(.regularMaterial, in: shape)
        .overlay { shape.strokeBorder(Theme.outline).allowsHitTesting(false) }
        .padding(.horizontal, 2)
    }
}

struct WorkspaceRerunText: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    @State private var discard = false

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(ui("Review draft")).font(.headline)
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "rerun-close", size: 44) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(ui("The result is unverified. This text stays in this session and won’t be sent automatically."))
                        .foregroundStyle(Theme.secondaryText)
                    if let edit = session.recoveryText?.edit {
                        Text(ui("Edited message")).font(.headline)
                        Text(verbatim: edit).textSelection(.enabled)
                    }
                    if let draft = session.recoveryText?.draft {
                        Text(ui("Unsent draft")).font(.headline)
                        Text(verbatim: draft).textSelection(.enabled)
                    }
                    if let problem { Text(verbatim: problem).foregroundStyle(Theme.danger) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if session.pendingRerun != nil {
                Button {
                    Task {
                        do { try await session.leaveRerunRecovery(); dismiss() }
                        catch { problem = ui.error(error) }
                    }
                } label: {
                    Text(ui("Return to chats")).fontWeight(.medium)
                        .frame(maxWidth: .infinity, minHeight: 44).background(Theme.surface, in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.rerun-return")
            } else {
                Button(ui("Discard"), role: .destructive) { discard = true }
                    .accessibilityIdentifier("workspace.rerun-discard")
                    .alert(ui("Discard this saved text?"), isPresented: $discard) {
                        Button(ui("Cancel"), role: .cancel) {}
                        Button(ui("Discard"), role: .destructive) { session.discardUnverifiedText(); dismiss() }
                            .accessibilityIdentifier("workspace.rerun-discard-confirm")
                    }
            }
        }
        .disabled(session.sending).interactiveDismissDisabled(session.sending)
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 440, height: 384)
        #else
        .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        #endif
    }
}

struct WorkspaceReplyPreview: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let quote: WorkspaceClient.Quote
    let covered: Bool
    let cancel: () -> Void
    @ScaledMetric(relativeTo: .callout) private var excerptSize: CGFloat = 13
    @State private var request: UUID?
    @State private var issue: String?

    private var unavailable: Bool {
        covered || session.sending || session.saving || session.delivery != nil || session.chat == nil ||
            session.offline || session.expired || session.quote != quote
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Button {
                    guard !unavailable, request == nil else { return }
                    issue = nil
                    request = UUID()
                } label: {
                    // Decision 0302: one line of plain words.
                    HStack(spacing: 8) {
                        if request != nil { ProgressView().controlSize(.small).frame(width: 14, height: 14).accessibilityHidden(true) }
                        else { Image("ChatReply").resizable().frame(width: 14, height: 14).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true) }
                        Text(verbatim: request == nil ? quote.shown : ui("Checking original message…")).lineLimit(1).truncationMode(.tail)
                    }
                    .font(.system(size: excerptSize)).foregroundStyle(Theme.text)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(unavailable || request != nil)
                .accessibilityLabel(request == nil ? ui("Original message") : ui("Checking original message…"))
                .accessibilityValue(Text(verbatim: quote.shown))
                .accessibilityIdentifier(request == nil ? "workspace.reply-source" : "workspace.reply-checking")
                .help(ui("Original message"))
                Button(action: cancel) {
                    TabGlyph(key: "close").stroke(style: .navigation(16)).frame(width: 16, height: 16)
                        .foregroundStyle(Theme.text).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(covered || session.sending || session.delivery != nil)
                .accessibilityLabel(ui("Cancel reply")).accessibilityIdentifier("workspace.cancel-reply")
                .help(ui("Cancel reply"))
            }
            if let issue {
                Text(verbatim: issue).font(.footnote).foregroundStyle(Color(light: 0xA32822, dark: 0xFF918A))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.reply-issue")
            }
        }
        .padding(.vertical, 2).padding(.leading, 15).padding(.trailing, 4)
        .background(Color(light: 0xEAEAEA, dark: 0x333435))
        .overlay(alignment: .leading) { Theme.workspaceAccent.frame(width: 3).allowsHitTesting(false) }
        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 3, bottomLeadingRadius: 3, bottomTrailingRadius: 12, topTrailingRadius: 12))
        .onChange(of: unavailable) { _, blocked in if blocked { request = nil } }
        .task(id: request) {
            guard let current = request, let client = session.client else { return }
            defer { if request == current { request = nil } }
            do { try await session.inspectReply(quote, using: client) }
            catch is CancellationError { return }
            catch {
                guard !Task.isCancelled, request == current, session.uses(client), session.quote == quote else { return }
                session.accessFailed(error, from: client)
                let status = (error as? ComputerAPI.Failure)?.status
                issue = status == 404 || status == 409 || error as? WorkspaceClient.Issue == .incompatible
                    ? ui("Original message is unavailable or changed. Cancel and select the current source again.")
                    : ui("Couldn’t open the original message. Select the quote to try again.")
            }
        }
    }
}

struct WorkspaceDraftAccessories: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let cancel: () -> Void

    var body: some View {
        if session.delivery == nil, let quote = session.quote, session.offline || session.index?.richPages != true {
            HStack(spacing: 10) {
                Image(systemName: "arrowshape.turn.up.left").accessibilityHidden(true)
                Text(verbatim: quote.shown).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                WorkspaceAction(title: ui("Cancel reply"), icon: "xmark", id: "cancel-reply", size: 44, glyph: 13) {
                    session.cancelReply()
                }.disabled(session.sending || session.delivery != nil)
            }
            .font(.callout).padding(.leading, 14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        }
        if !session.files.isEmpty, session.delivery == nil {
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(Array(session.files.enumerated()), id: \.element.id) { index, file in
                        HStack(spacing: 4) {
                            Image(systemName: "doc").accessibilityHidden(true)
                            Text(verbatim: file.name).lineLimit(1).truncationMode(.middle).frame(maxWidth: 176)
                            WorkspaceAction(title: ui("Detach \(file.name)"), icon: "xmark", id: "detach.\(index)", size: 44, glyph: 13) {
                                session.detach(file)
                            }.disabled(session.sending || session.delivery != nil)
                        }
                        .font(.callout).padding(.leading, 14).background(Theme.surface, in: Capsule())
                    }
                }
            }.scrollIndicators(.hidden)
        }
        if let name = session.uploading {
            HStack {
                ProgressView().controlSize(.small)
                Text(ui("Uploading \(name)…")).lineLimit(1).truncationMode(.middle)
                Spacer()
                Button(ui("Cancel"), action: cancel)
                    .frame(minHeight: 44).accessibilityIdentifier("workspace.cancel-upload")
            }.font(.callout)
        }
    }
}

extension WorkspaceSession {
    func copyMessage(_ text: String) {
        if !Self.copy(text) { notice = "Couldn’t copy text." }
    }
    @discardableResult static func copy(_ text: String) -> Bool {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(text, forType: .string)
        #else
        UIPasteboard.general.string = text
        return true
        #endif
    }
}

struct WorkspaceReadAction: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let target: WorkspaceClient.MessageTarget
    let answer, id: String

    var body: some View {
        if !answer.isEmpty, let title = session.reader.title(for: target, ui: ui) {
            Button {
                session.reader.toggle(target, answer: answer, in: session)
            } label: {
                Label(title, image: "ChatSpeaker")
            }
            .accessibilityIdentifier("workspace.reading.\(id)")
        }
    }
}

struct WorkspaceInvokedSkill: View {
    @Environment(\.workspaceStrings) private var ui
    let name: String
    let blockID: String
    let open: () -> Void
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 15
    @State private var hovered = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 18)
        Button(action: open) {
            Text(verbatim: name == "import-memory" ? ui("Import memory") : "/\(name)")
                .font(.system(size: size)).foregroundStyle(Theme.text)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.vertical, 10).frame(minWidth: 44, minHeight: 44)
                .background(hovered ? Theme.surface : .clear, in: shape)
                .overlay { shape.strokeBorder(Theme.outline) }
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .onHover { hovered = $0 }
        .accessibilityIdentifier("workspace.open-skill.\(blockID)")
        .frame(maxWidth: 520, alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

extension WorkspaceClient.Block {
    var scopedPermission: Bool {
        kind.promptKind == "approval" && (kind.title == "Read a folder for this request" || kind.title == "Check Spaces and updates" ||
            kind.title == "Share one window?" || kind.title == "Allow one Terminal step?" || kind.title == "Allow this background task?")
    }

    /// The Host's own lines in the reader's language; what a step types, presses or sends stays as it is.
    func permissionText(_ text: String, ui: WorkspaceStrings) -> String {
        text.components(separatedBy: "\n").map { kind.said($0, ui) }.joined(separator: "\n")
    }
}

extension WorkspaceClient.Block {
    /// Decision 0298: the Host's own words for one command: what it does, what follows from it, what else the card says, and the command itself.
    struct CommandWords: Equatable {
        let before: [String]
        let does, then: String
        let notes: [String]
        let command: String
    }

    func commandWords(_ ui: WorkspaceStrings) -> CommandWords? {
        guard kind.promptKind == "approval", !asksForMessage, let command = kind.detail, let prompt = kind.prompt, let own = kind.translated?["zh-Hans"] else { return nil }
        let lines = asked(prompt).components(separatedBy: "\n"), said = kind.translated?[ui.code] ?? [:]
        guard let at = lines.firstIndex(where: { own[$0] != nil }), lines.indices.contains(at + 1) else { return nil }
        func words(_ line: String) -> String { said[line] ?? permissionText(line, ui: ui) }
        return CommandWords(before: lines[..<at].map(words), does: words(lines[at]), then: words(lines[at + 1]), notes: lines[(at + 2)...].map(words), command: command)
    }
}

extension WorkspaceClient.Block {
    /// Decision 0303: the card for a message: to whom, what is sent, and all of a long one.
    struct MessageWords: Equatable {
        let title: String
        let said: [String]
        let whole: String?
    }

    /// Decision 0303: what stands beside the answer that allows more: what it allows, and where to take it back. `still`: what goes on asking.
    struct AllowsMore: Equatable {
        let more: String
        let still: String?
    }

    func allowsMore(_ ui: WorkspaceStrings) -> AllowsMore? {
        guard kind.promptKind == "approval", kind.options?.contains("Always approve") == true else { return nil }
        if kind.covers != nil, let lines = kind.prompt?.components(separatedBy: "\n"), lines.count > 2 {
            return AllowsMore(more: permissionText(lines[lines.count - 2], ui: ui), still: permissionText(lines[lines.count - 1], ui: ui))
        }
        let site = kind.persistentScope == "site", name = kind.allows ?? (site ? kind.title?.components(separatedBy: " - ").last : kind.title) ?? ""
        return AllowsMore(more: site ? ui("From now on, this is allowed on \(name). To take it back, open Settings › Permissions.")
            : ui("From now on, “\(ui.host(name))” is allowed. To take it back, open Settings › Permissions."), still: nil)
    }

    /// The card's words without the last two lines, which the Host writes for that answer.
    func asked(_ text: String) -> String { kind.covers == nil ? text : text.components(separatedBy: "\n").dropLast(2).joined(separator: "\n") }

    var asksForMessage: Bool { kind.promptKind == "approval" && kind.covers?.action.hasPrefix("ox.computer.send:") == true }

    func messageWords(_ ui: WorkspaceStrings) -> MessageWords? {
        guard asksForMessage, let title = kind.title, let prompt = kind.prompt else { return nil }
        return MessageWords(title: permissionText(title, ui: ui), said: asked(prompt).components(separatedBy: "\n").map { permissionText($0, ui: ui) }, whole: kind.detail)
    }
}
