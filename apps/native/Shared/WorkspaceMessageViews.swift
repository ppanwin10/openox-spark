import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

struct WorkspaceActivity: View {
    @Environment(\.workspaceStrings) private var interface
    let request: WorkspaceClient.Request
    /// The message a sent reply answers, if that is a remark kept here.
    var shown: String?
    /// Whether the Host says which steps matter. An older one, or one without the gate, has them all in one list.
    var told = true
    /// The person has closed it.
    var closed: () -> Void = {}
    @State private var expanded = false
    @State private var all = false
    @Environment(\.accessibilityReduceMotion) private var reduced

    // Decision 0302: the steps are told in the language of the request.
    private var ui: WorkspaceStrings { request.language.map(WorkspaceStrings.init(language:)) ?? interface }
    var title: String {
        switch request.listed.count {
        case 0: ui(LocalizedStringResource("chat.steps", defaultValue: "Activity"))
        case 1: ui("Activity · 1 step")
        case let count: ui("Activity · \(count) steps")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(reduced ? nil : .easeOut(duration: 0.16)) { expanded.toggle() }
                if !expanded { closed() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "list.bullet")
                    if told { Text(verbatim: title) }
                    else {
                        Text(ui("Activity"))
                        if !request.steps.isEmpty { Text("\(request.steps.count)").monospacedDigit() }
                    }
                    Image(systemName: "chevron.right").font(.caption).rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .font(.callout.weight(.medium))
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress())
            .accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed"))
            .accessibilityIdentifier("workspace.activity.\(request.id)")
            if expanded {
                if all {
                    ForEach(Array(request.record.enumerated()), id: \.offset) { _, entry in
                        if let step = entry.invocation { row(step, title: step.purpose.isEmpty ? step.name : step.purpose) }
                        if let said = entry.said {
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Image(systemName: "text.bubble").frame(width: 16).accessibilityHidden(true)
                                Text(verbatim: said.text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            }
                            .font(.callout).foregroundStyle(Theme.secondaryText).padding(.vertical, 4)
                            .searchOutline(shown != nil && shown == said.source)
                            .accessibilityIdentifier("workspace.remark.\(said.id)").id("remark." + (said.source ?? said.id))
                        }
                    }
                } else {
                    ForEach(request.listed) { step in row(step, title: step.title) }
                }
                ForEach(request.decisions) { block in
                    if let prompt = block.kind.prompt { WorkspaceDecisionReceipt(block: block, prompt: prompt) }
                }
                if request.record.contains(where: { $0.said != nil || $0.invocation?.quiet == true || $0.invocation?.label != nil }) {
                    Button { withAnimation(reduced ? nil : .easeOut(duration: 0.16)) { all.toggle() } } label: {
                        HStack(spacing: 6) {
                            Text(ui("All details"))
                            Image(systemName: "chevron.right").font(.caption2).rotationEffect(.degrees(all ? 90 : 0))
                        }
                        .font(.callout).foregroundStyle(Theme.secondaryText).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .accessibilityValue(all ? ui("Expanded") : ui("Collapsed"))
                    .accessibilityIdentifier("workspace.activity-all.\(request.id)")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: shown, initial: true) { _, source in
            if source != nil { expanded = true; all = true }
        }
    }

    private func row(_ step: WorkspaceClient.Step, title: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Group {
                switch step.state {
                case .running: Image(systemName: "clock").accessibilityLabel(ui("Running"))
                case .failed: Image(systemName: "xmark.circle").accessibilityLabel(ui("Failed"))
                case .succeeded: Image(systemName: "checkmark.circle").accessibilityLabel(ui("Completed"))
                }
            }
            .frame(width: 16)
            Text(verbatim: title).textSelection(.enabled)
        }
        .font(.callout).padding(.vertical, 4)
    }
}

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

struct WorkspaceWaitingMessage: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let item: WorkspaceClient.Chat.Queued
    let chatID: Int

    private var status: String {
        if item.held == true { return ui("Held for review") }
        return item.steer == true ? ui("Waiting for the task to read this") : ui("Waiting for the task to finish")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !item.text.isEmpty { Text(verbatim: item.text).textSelection(.enabled) }
            ForEach(Array(item.attachments.enumerated()), id: \.offset) { _, file in
                Label(file.name, systemImage: "doc").lineLimit(1).truncationMode(.middle)
            }
            HStack(spacing: 10) {
                Text(status).foregroundStyle(Theme.secondaryText)
                Spacer()
                if item.attachments.allSatisfy({ $0.belongs(to: chatID) }) {
                    Button { Task { await session.takeBack(item, in: chatID) } } label: {
                        Text(item.held == true ? ui("Return to draft") : ui("Cancel"))
                            .fontWeight(.medium).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).disabled(session.sending || session.delivery != nil)
                    .accessibilityIdentifier("workspace.take-back.\(item.id)")
                } else {
                    Button(ui("Open full workspace")) { session.openFull(session.fullPath) }
                        .accessibilityIdentifier("workspace.waiting-full.\(item.id)")
                }
            }.font(.callout)
        }
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 4)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .frame(maxWidth: 530, alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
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
        if let quote = session.quote, session.offline || session.index?.richPages != true {
            HStack(spacing: 10) {
                Image(systemName: "arrowshape.turn.up.left").accessibilityHidden(true)
                Text(verbatim: quote.shown).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                WorkspaceAction(title: ui("Cancel reply"), icon: "xmark", id: "cancel-reply", size: 44, glyph: 13) {
                    session.cancelReply()
                }.disabled(session.sending || session.delivery != nil)
            }
            .font(.callout).padding(.leading, 14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        }
        if !session.files.isEmpty {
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

struct WorkspaceUpdate: View {
    @Environment(\.workspaceStrings) private var ui
    let note: WorkspaceClient.Block.Kind.Note
    let session: WorkspaceSession

    var body: some View {
        if note.kind == "health" { health } else { update }
    }

    @ViewBuilder private var health: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label {
                Text(verbatim: note.updateText(ui) ?? "").textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: note.reason == "cleared" ? "checkmark.circle" : "desktopcomputer").foregroundStyle(Theme.secondaryText)
            }
            .accessibilityIdentifier("workspace.health")
            if let id = note.id, let label = note.press(ui) {
                Button { Task { await session.pressHealth(id, ui: ui) } } label: {
                    HStack(spacing: 8) {
                        if note.busy == true { ProgressView().controlSize(.small).accessibilityHidden(true) }
                        Text(verbatim: label).font(.callout.weight(.medium)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundStyle(note.busy == true ? Theme.secondaryText : Theme.text)
                    .padding(.horizontal, 14).padding(.vertical, 8).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(session.sending || note.busy == true).accessibilityIdentifier("workspace.health-press")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var update: some View {
        let finished = note.kind == "finished"
        let name = note.name ?? ""
        VStack(alignment: .leading, spacing: 6) {
            Label(finished ? ui("Finished: \(name)") : note.isWait ? name : ui("Update · \(name)"),
                  systemImage: finished ? "checkmark.circle" : ["terminal", "desktop", "failed", "interrupted"].contains(note.kind) ? "exclamationmark.triangle" : note.kind == "blocked" && note.reason == "locked" ? "lock" : note.kind == "unseen" ? "eye.slash" : "clock")
                .font(.callout.weight(.medium))
            // Decision 0295: a task's result reads as a reply does.
            if finished, let text = note.text, !text.isEmpty { WorkspaceText(text: text, markdown: true).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
            else if let summary = note.updateText(ui), !summary.isEmpty { Text(verbatim: summary).textSelection(.enabled) }
            if let url = note.updateSource, let site = url.host {
                Link(destination: url) {
                    Label(ui("Source: \(site)"), systemImage: "arrow.up.forward")
                        .font(.callout).frame(minHeight: 44).contentShape(Rectangle())
                }
                .modifier(WorkspaceLinkReview())
                .accessibilityIdentifier("workspace.update-source")
            } else if finished, let chat = note.chat, chat > 0 {
                Button {
                    session.select(chat == session.index?.main ? .main : .side(chat))
                } label: {
                    Label(ui("Open"), systemImage: "arrow.right").frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(session.sending)
                .accessibilityIdentifier("workspace.finished-chat.\(chat)")
            }
            #if os(macOS)
            // Decision 0300: macOS asks at the Mac whose Terminal it is.
            if note.kind == "unseen", note.reason == "hidden", let label = note.press(ui), HostAddress.isLoopback(session.host.origin) { TerminalTabsButton(label: label) }
            #endif
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension WorkspaceSession {
    func copyMessage(_ text: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        if !NSPasteboard.general.setString(text, forType: .string) {
            notice = "Couldn’t copy text."
        }
        #else
        UIPasteboard.general.string = text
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

struct WorkspaceMessageMenu: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let block: WorkspaceClient.Block
    let message: String
    let target: WorkspaceClient.MessageTarget?
    var replyText = ""
    var item: WorkspacePressedMessage?
    var select: (() -> Void)?

    var body: some View {
        VStack(spacing: 0) {
            if let agent = target?.agentEmoji {
                Text(verbatim: agent).accessibilityLabel(ui("Agent reaction: \(agent)"))
            }
            let menu = Menu {
                if let target {
                    Button {
                        Task { await session.reply(to: target) }
                    } label: { Label(ui("Reply"), systemImage: "arrowshape.turn.up.left") }
                        .disabled(session.destination == nil)
                        .accessibilityIdentifier("workspace.reply.\(block.id)")
                    Menu {
                        ForEach(Array(WorkspaceClient.reactions.enumerated()), id: \.offset) { index, emoji in
                            Button {
                                Task { await session.react(emoji, to: target, in: chat) }
                            } label: {
                                if target.emoji == emoji { Label(ui("Remove \(emoji)"), systemImage: "minus.circle") }
                                else { Text(verbatim: emoji) }
                            }
                            .accessibilityIdentifier("workspace.react.\(index)")
                        }
                    } label: { Label(ui("React"), systemImage: "face.smiling") }
                        .accessibilityIdentifier("workspace.reactions")
                }
                if let item {
                    WorkspaceMessageCommands(session: session, item: item, select: select)
                } else {
                    Button { session.copyMessage(message) } label: { Label(ui("Copy"), systemImage: "doc.on.doc") }
                        .accessibilityIdentifier("workspace.copy.\(block.id)")
                    if let target {
                        WorkspaceReadAction(session: session, target: target, answer: replyText, id: block.id)
                    }
                }
            } label: {
                Group {
                    if let reaction = target?.emoji { Text(verbatim: reaction) }
                    else { Image(systemName: "ellipsis").foregroundStyle(Theme.secondaryText) }
                }.frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .menuIndicator(.hidden)
            .disabled(session.sending)
            .help(ui("Message actions"))
            .accessibilityLabel(ui("Message actions"))
            .accessibilityValue(target?.emoji ?? "")
            .accessibilityIdentifier("workspace.actions.\(block.id)")
            #if os(macOS)
            if item?.requiresLinkPress == true { menu.workspaceValueMenu().fixedSize() }
            else { menu.menuStyle(.borderlessButton).fixedSize() }
            #else
            menu
            #endif
        }
    }
}

extension WorkspaceClient.Block {
    var scopedPermission: Bool {
        kind.promptKind == "approval" && (kind.title == "Read a folder for this request" || kind.title == "Check Spaces and updates" ||
            kind.title == "Share one window?" || kind.title == "Allow one Terminal step?" || kind.title == "Allow this background task?")
    }

    /// What the Host itself writes on the card of a step on the computer.
    private static let computerLines: Set<String> = [
        "Run a command", "Run what's on the command line", "Stop what's running", "Paste into the command line", "Close a window or tab",
        "It answers what's running here.", "It goes to what's running here.", "This app asks before each step", "Install software",
        "Change a system setting", "Delete files for good", "Move files to the Trash",
        "Always approve covers commands in a terminal. Deleting, acting as administrator and sending things out still ask. You can change it in Permissions.",
    ]

    /// The Host's own lines in the reader's language; what the step types, presses or sends stays as it is.
    private func computerText(_ text: String, ui: WorkspaceStrings) -> String {
        guard kind.promptKind == "approval", let title = kind.title else { return text }
        // Where the Host gave its own words for a line of this one card, they are said.
        let own = kind.translated?[ui.code] ?? [:]
        guard title.hasPrefix("Confirm in ") else {
            return own.isEmpty ? text : text.components(separatedBy: "\n").map { own[$0] ?? $0 }.joined(separator: "\n")
        }
        let app = String(title.dropFirst("Confirm in ".count))
        return text.components(separatedBy: "\n").map { line in
            if let said = own[line] { return said }
            if line == title { return ui("Confirm in \(app)") }
            if line == "Always approve covers only messages sent in \(app). You can change it in Permissions." {
                return ui("Always approve covers only messages sent in \(app). You can change it in Permissions.")
            }
            return Self.computerLines.contains(line) ? ui.catalog(line) : line
        }.joined(separator: "\n")
    }

    func permissionText(_ text: String, ui: WorkspaceStrings) -> String {
        guard scopedPermission else { return computerText(text, ui: ui).replacingOccurrences(of: "↩", with: "⏎") }
        if kind.title == "Allow this background task?" || kind.title == "Allow one Terminal step?" { return ui.taskPermissionText(text) }
        return text.components(separatedBy: "\n").map { line in
            if line.isEmpty || line.hasPrefix("~/") || line.hasPrefix("\"") { return line }
            return ui.catalog(line)
        }.joined(separator: "\n")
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
        let name = kind.allows ?? kind.title ?? ""
        return AllowsMore(more: kind.persistentScope == "site" ? ui("From now on, this is allowed on \(name). To take it back, open Settings › Permissions.")
            : ui("From now on, “\(ui.catalog(name))” is allowed. To take it back, open Settings › Permissions."), still: nil)
    }

    /// The card's words without the last two lines, which the Host writes for that answer.
    func asked(_ text: String) -> String { kind.covers == nil ? text : text.components(separatedBy: "\n").dropLast(2).joined(separator: "\n") }

    var asksForMessage: Bool { kind.promptKind == "approval" && kind.covers?.action.hasPrefix("ox.computer.send:") == true }

    func messageWords(_ ui: WorkspaceStrings) -> MessageWords? {
        guard asksForMessage, let title = kind.title, let prompt = kind.prompt else { return nil }
        return MessageWords(title: permissionText(title, ui: ui), said: asked(prompt).components(separatedBy: "\n").map { permissionText($0, ui: ui) }, whole: kind.detail)
    }
}

/// Decision 0303: what no longer asks since the person said so on a card, where that card was, and taking it back.
struct WorkspaceStandingLine: View {
    @Environment(\.workspaceStrings) private var ui
    let line: WorkspaceClient.Standing
    let chat: WorkspaceClient.Chat
    let session: WorkspaceSession
    @State private var ending = false

    var body: some View {
        let holds = chat.holds(line)
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: holds ? "checkmark.shield" : "shield")
                .foregroundStyle(holds ? Theme.allowed : Theme.workspaceSecondary).accessibilityHidden(true)
            Text(verbatim: line.words(ui, holds: holds)).foregroundStyle(Theme.workspaceSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if holds {
                Button {
                    ending = true
                    Task { await session.takeBack(line.action); ending = false }
                } label: {
                    Text(ui("Take back")).fontWeight(.semibold).foregroundStyle(Theme.workspaceAccent).fixedSize()
                        .padding(.horizontal, 6).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(ending || session.sending)
                .padding(.vertical, -13)
                .accessibilityIdentifier("workspace.take-back.\(line.id)")
            }
        }
        .font(.footnote).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.allowed.\(line.id)")
    }
}

/// Decision 0304: a request's skills, one small line of a kind under its reply. A press opens the skill.
struct WorkspaceSkillLine: View {
    @Environment(\.workspaceStrings) private var ui
    let told: WorkspaceClient.Block.Kind.Skills
    let open: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(zip(told.changes, told.lines(ui)).enumerated()), id: \.offset) { _, row in
                let (change, line) = row
                Group {
                    if let name = change.names.first, change.names.count == 1 {
                        Button { open(name) } label: { label(line) }.buttonStyle(WorkspacePress())
                    } else {
                        Menu {
                            ForEach(change.names, id: \.self) { name in Button { open(name) } label: { Text(verbatim: name) } }
                        } label: { label(line) }
                        .menuIndicator(.hidden)
                        #if os(macOS)
                        .menuStyle(.borderlessButton).fixedSize()
                        #endif
                    }
                }
                .accessibilityIdentifier("workspace.skill-line.\(change.change)")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func label(_ line: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "sparkle").imageScale(.small).accessibilityHidden(true)
            Text(verbatim: line).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote).foregroundStyle(Theme.workspaceSecondary)
        .frame(minHeight: 32).contentShape(Rectangle())
    }
}

struct WorkspaceDecisionReceipt: View {
    @Environment(\.workspaceStrings) private var ui
    let block: WorkspaceClient.Block
    let prompt: String

    var body: some View {
        let kind = block.kind
        if kind.secure != true && (kind.promptKind == "choice" || kind.promptKind == "approval") {
            VStack(alignment: .leading, spacing: 6) {
                if let title = kind.title { Text(verbatim: block.permissionText(title, ui: ui)).fontWeight(.medium) }
                Text(verbatim: block.commandWords(ui)?.does ?? block.permissionText(prompt, ui: ui)).foregroundStyle(Theme.secondaryText)
                if let answer = kind.answer {
                    let label = kind.promptKind == "approval" ? WorkspaceClient.Chat.Approval(rawValue: answer)?.label(site: kind.persistentScope == "site", plain: kind.covers != nil || kind.allows != nil, more: true, ui: ui) : nil
                    Label(label ?? answer, systemImage: "person.crop.circle")
                } else { Text(verbatim: kind.resolution ?? ui("Not answered")) }
            }
            .font(.callout).frame(maxWidth: .infinity, alignment: .leading)
            .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
        }
    }
}

private struct SpaceRead {
    struct Field: Identifiable {
        let id, label, value: String
    }
    let filter: String
    let fields: [Field]

    init?(_ kind: WorkspaceClient.Block.Kind, ui: WorkspaceStrings) {
        guard kind.promptKind == "approval", kind.title == "Check Spaces and updates",
              kind.secure != true, kind.persistentScope == nil else { return nil }
        let detail = kind.detail ?? "{}"
        guard detail.utf8.count <= 32_768,
              let args = try? JSONSerialization.jsonObject(with: Data(detail.utf8)) as? [String: Any] else { return nil }
        let query = args["q"] as? String
        filter = query.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? ui("All spaces")
        var rows: [Field] = []
        if query != nil { rows.append(Field(id: "q", label: ui("Search filter"), value: filter)) }
        if let raw = args["sort"] as? String, let sort = WorkspaceClient.LibraryFilter.Sort(rawValue: raw) {
            rows.append(Field(id: "sort", label: ui("Sort by"),
                              value: sort == .name ? ui("Name A-Z") : ui("Recently modified")))
        }
        if let number = args["limit"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
           let limit = number as? Int, (1...30).contains(limit) {
            rows.append(Field(id: "limit", label: ui("Results per page"), value: limit.formatted()))
        }
        if let cursor = args["cursor"] as? String {
            rows.append(Field(id: "cursor", label: ui("Page token"), value: cursor))
        }
        guard rows.count == args.count else { return nil }
        fields = rows
    }
}

private struct SpaceReadDetails: View {
    @Environment(\.workspaceStrings) private var ui
    let request: SpaceRead
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(ui("Request details")).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "space-read-close", size: 44) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(request.fields) { row in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: row.label).foregroundStyle(Theme.secondaryText)
                            Text(verbatim: row.value).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("workspace.space-read-\(row.id)")
                    }
                }
                .font(.callout).frame(maxWidth: .infinity, alignment: .leading)
                .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 440, height: 360)
        #else
        .presentationDetents(typeSize >= .xxLarge ? [.large] : [.medium, .large]).presentationDragIndicator(.visible)
        #endif
    }
}

/// Decision 0307: a card of work beside the chat, under the name of its task.
struct WorkspaceBesideCard<Full: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let card: WorkspaceClient.Chat.Beside
    /// The way to the full view, for a question that only that can answer.
    @ViewBuilder let full: Full

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(ui("Background task: \(card.name)"), systemImage: "clock").font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if let decision = card.decision { WorkspaceDecisionCard(session: session, chat: chat, prompt: card.prompt, block: decision) }
            else {
                Text(ui("This step needs you. Do it in the full workspace.")).font(.callout).fixedSize(horizontal: false, vertical: true)
                full
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.beside-card")
    }
}

struct WorkspaceDecisionCard: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let prompt: WorkspaceClient.Chat.Prompt
    let block: WorkspaceClient.Block
    var review: WorkspaceClient.Generation.Decision?
    @Environment(\.dynamicTypeSize) private var typeSize
    private var custom: String { session.typedAnswers[prompt.id] ?? "" }
    @State private var expanded = false
    @State private var inspecting = false

    private func publication(_ names: [String], detail: String, page: WorkspaceClient.Page) -> some View {
        let disclosure = "These semantic objects are shared with this model. Sources are not independently verified. Publication does not run an Idea, create a Goal, schedule work or modify MEMORY."
        let body = block.kind.prompt ?? prompt.prompt
        let ideas = page == .ideas
        let heading = ideas ? ui("Save ideas") : ui("Publish Feed updates")
        let empty = ideas ? ui("No ideas to save in this request.") : ui("No Feed items to publish in this request.")
        let count = ideas ? ui("Proposed ideas: \(names.count)") : ui("Proposed Feed items: \(names.count)")
        return VStack(alignment: .leading, spacing: 10) {
            Label(heading, systemImage: "shield").font(.headline)
            if body.hasSuffix(disclosure) {
                let purpose = String(body.dropLast(disclosure.count)).trimmingCharacters(in: .whitespacesAndNewlines)
                if !purpose.isEmpty { Text(verbatim: purpose).fontWeight(.medium) }
                Text(ui("These items are shared with this model. Sources aren’t independently verified. Publishing won’t start a task, create a goal, schedule work or change memory."))
                    .font(.callout)
            } else { Text(verbatim: body) }
            VStack(alignment: .leading, spacing: 5) {
                Text(names.isEmpty ? empty : count).fontWeight(.medium)
                ForEach(Array(names.prefix(2).enumerated()), id: \.offset) { _, name in
                    Text(verbatim: "• " + name)
                }
                if names.count > 2 { Text(ui("See the full details for the remaining \(names.count - 2).")).font(.footnote) }
            }
            .font(.callout).frame(maxWidth: .infinity, alignment: .leading)
            .padding(12).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine).accessibilityIdentifier("workspace.\(page.id)-proposed")
            Button { expanded.toggle() } label: {
                Label(expanded ? ui("Hide details") : ui("Full details"),
                      systemImage: expanded ? "chevron.up" : "chevron.down")
                    .font(.callout.weight(.medium)).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(page.id)-details")
            if expanded {
                Text(verbatim: detail).font(.system(.callout, design: .monospaced)).textSelection(.enabled)
                    .accessibilityIdentifier("workspace.\(page.id)-arguments")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func command(_ words: WorkspaceClient.Block.CommandWords) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let title = block.kind.title {
                Label(block.permissionText(title, ui: ui), systemImage: "shield").font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.secondaryText).accessibilityAddTraits(.isHeader).padding(.bottom, 4)
            }
            ForEach(Array(words.before.enumerated()), id: \.offset) { _, line in Text(verbatim: line).font(.callout) }
            Text(verbatim: words.does).font(.body.weight(.semibold)).accessibilityIdentifier("workspace.command-does")
            Text(verbatim: words.then).font(.callout).foregroundStyle(Theme.secondaryText).accessibilityIdentifier("workspace.command-then")
        }
        .fixedSize(horizontal: false, vertical: true)
        Button { expanded.toggle() } label: {
            HStack(spacing: 6) {
                Text(expanded ? ui("Hide command") : ui("View command"))
                Image(systemName: "chevron.right").imageScale(.small).rotationEffect(.degrees(expanded ? 90 : 0)).accessibilityHidden(true)
            }
            .font(.callout).foregroundStyle(Theme.secondaryText).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.vertical, -10).accessibilityIdentifier("workspace.command-fold")
        if expanded {
            Text(verbatim: words.command).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .padding(12).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("workspace.command-text")
        }
        ForEach(Array(words.notes.enumerated()), id: \.offset) { _, line in
            Text(verbatim: line).font(.footnote).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func message(_ words: WorkspaceClient.Block.MessageWords) -> some View {
        Label(words.title, systemImage: "shield").font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.secondaryText).accessibilityAddTraits(.isHeader)
        // Of a long message, five rows; all of it takes their place.
        if words.whole == nil || !expanded {
            ForEach(Array(words.said.enumerated()), id: \.offset) { _, line in
                Text(verbatim: line).font(.body).lineLimit(words.whole == nil ? nil : 5).fixedSize(horizontal: false, vertical: true)
            }
        }
        if let whole = words.whole {
            Button { expanded.toggle() } label: {
                HStack(spacing: 6) {
                    Text(ui("Show all of it"))
                    Image(systemName: "chevron.right").imageScale(.small).rotationEffect(.degrees(expanded ? 90 : 0)).accessibilityHidden(true)
                }
                .font(.callout).foregroundStyle(Theme.secondaryText).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).padding(.vertical, -10)
            .accessibilityValue(expanded ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.message-fold")
            if expanded {
                ScrollView {
                    Text(verbatim: whole).font(.callout).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(12)
                }
                .frame(maxHeight: 220).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("workspace.message-text")
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            let words = block.commandWords(ui)
            let plain = chat.allowed != nil, more = plain ? block.allowsMore(ui) : nil
            let sent = block.messageWords(ui)
            let titles = review.flatMap { block.publicationTitles(for: $0.source.run) }
            let spaces = SpaceRead(block.kind, ui: ui)
            if let titles, let detail = block.kind.detail, let page = review?.source.run.kind {
                publication(titles, detail: detail, page: page)
            } else if let words {
                command(words)
            } else if let sent {
                message(sent)
            } else if let spaces, let body = block.kind.prompt {
                HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 10) {
                    Image(systemName: "shield").font(.callout).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(ui("Check Spaces and updates")).font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.secondaryText).accessibilityAddTraits(.isHeader)
                        Text(ui("Search filter: \(spaces.filter)")).font(.callout.weight(.medium))
                            .accessibilityIdentifier("workspace.space-read-filter")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    if !spaces.fields.isEmpty {
                        WorkspaceAction(title: ui("View request details"), icon: "info.circle", id: "space-read-details", size: 44) {
                            inspecting = true
                        }
                        .sheet(isPresented: $inspecting) { SpaceReadDetails(request: spaces) }
                    }
                }
                Text(verbatim: block.permissionText(body, ui: ui)).fixedSize(horizontal: false, vertical: true)
            } else if block.kind.title == "Allow this background task?", let body = block.kind.prompt, body.hasPrefix("\"") {
                Text(ui("Allow this background task?")).font(.body.weight(.medium)).accessibilityAddTraits(.isHeader)
                WorkspaceTaskScope(description: body).accessibilityIdentifier("workspace.task-scope")
            } else {
                Text(verbatim: block.permissionText(block.asked(prompt.prompt), ui: ui)).font(.body.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            }
            if let procedure = block.procedure {
                VStack(alignment: .leading, spacing: 8) {
                    Label(procedure.name, systemImage: "wrench.and.screwdriver").font(.headline)
                    Text(verbatim: procedure.description).font(.callout)
                    Divider()
                    Text(verbatim: procedure.instructions).lineSpacing(4)
                }
                .padding(14).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 12))
                .textSelection(.enabled)
            } else if titles == nil, spaces == nil, words == nil, sent == nil, let detail = block.kind.detail {
                Text(verbatim: detail).font(.callout).textSelection(.enabled)
            }
            let simple = block.kind.promptKind == "approval" && prompt.options == ["Approve", "Deny"]
            let layout = simple && typeSize < .xxLarge ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(spacing: 8))
            layout {
                ForEach(Array((simple ? ["Deny", "Approve"] : prompt.options).enumerated()), id: \.offset) { index, option in
                    let approval = prompt.allowsCustomAnswer ? nil : WorkspaceClient.Chat.Approval(rawValue: option)
                    let title = block.kind.title == "Allow this background task?" && approval == .approve ? ui("Allow for this task") :
                        !plain && spaces != nil && approval == .always ? ui("Always allow listing Spaces") :
                        !plain && (spaces != nil || block.kind.title == "Allow one Terminal step?") && approval == .approve ? ui("Approve once") :
                        approval?.label(site: block.kind.persistentScope == "site", plain: plain, more: more != nil || block.kind.title == "Allow one Terminal step?", ui: ui) ?? option
                    let beside = approval == .always ? more?.more : nil
                    Button { Task { await session.respond(to: chat, option: option, prompt: prompt, review: review) } } label: {
                        VStack(spacing: 3) {
                            Text(verbatim: title).font(.body.weight(.medium))
                            if let beside { Text(verbatim: beside).font(.footnote).foregroundStyle(Theme.secondaryText) }
                        }
                            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 10).padding(.horizontal, 14)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(approval == .approve || approval == .once ? Color.workspaceBackground : Theme.text)
                            .background(approval == .approve || approval == .once ? Theme.text : Color.workspaceBackground,
                                        in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .accessibilityLabel(title)
                    .accessibilityHint(beside ?? (block.scopedPermission ? block.permissionText(block.kind.prompt ?? "", ui: ui) : ""))
                    .accessibilityIdentifier(simple ? "workspace.\(option.lowercased())" : "workspace.option.\(index)")
                }
            }
            if let still = more?.still {
                Text(verbatim: still).font(.footnote).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
            }
            if prompt.allowsCustomAnswer {
                HStack {
                    TextField(ui("Your answer"), text: Binding(get: { custom }, set: { session.typedAnswers[prompt.id] = $0 }), axis: .vertical)
                        .textFieldStyle(.plain).lineLimit(1...4).frame(minHeight: 44)
                        .accessibilityIdentifier("workspace.custom-answer")
                    WorkspaceAction(title: ui("Send answer"), icon: "arrow.up.circle.fill", id: "send-answer", size: 44, glyph: 26) {
                        let answer = custom
                        Task { await session.respond(to: chat, option: answer, prompt: prompt, review: review) }
                    }
                    .disabled(custom.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || custom.utf16.count > 2_000)
                }
                .padding(.leading, 14).background(Color.workspaceBackground, in: RoundedRectangle(cornerRadius: 20))
                if custom.utf16.count > 2_000 { Text(ui("Use 2,000 characters or fewer.")).font(.callout) }
            }
        }
        .disabled(session.sending)
        .padding(16).background(Theme.surface, in: RoundedRectangle(cornerRadius: 16))
    }
}
