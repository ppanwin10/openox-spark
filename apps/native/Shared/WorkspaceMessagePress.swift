import SwiftUI

@MainActor extension WorkspacePressedMessage {
    var rerunTitle: String { mine ? String(localized: "Edit message") : String(localized: "Regenerate reply") }
    var rerunIcon: String { mine ? "ChatEdit" : "ChatRegenerate" }
    var rerunAction: String { mine ? "edit" : "regenerate" }

    func current(in session: WorkspaceSession) -> Bool {
        let ref = target.ref
        guard let client = session.client, session.uses(client), session.index?.richPages == true,
              !requiresLinkPress || session.index?.nativeLinkPress == true && client.matchesAccessHost(session.host),
              session.page == nil, session.chatProblem == nil, session.chatID == ref.conversationId,
              client.connection == ref.profileId, client.epoch == ref.epoch,
              let actions = session.chat?.messageActions else { return false }
        return actions.revision == revision && actions.targets[ref.source] == target &&
            (branch == nil || session.chat?.branch(for: target) == branch) &&
            (rerun == nil || session.chat?.rerun(for: target) == rerun)
    }

    func reply(in session: WorkspaceSession) {
        Task {
            guard current(in: session) else {
                session.notice = String(localized: "The original item isn’t available. Nothing was recreated.")
                return
            }
            await session.reply(to: target)
        }
    }

    func react(_ emoji: String, in session: WorkspaceSession) {
        Task {
            guard current(in: session), let chat = session.chat else {
                session.notice = String(localized: "The original item isn’t available. Nothing was recreated.")
                return
            }
            await session.react(emoji, to: target, in: chat)
        }
    }
}

struct WorkspaceMessageText: View {
    let text: String
    let mine: Bool
    var source: WorkspaceClient.SourceWindow?
    var highlight: String?
    var markProse = false
    #if os(iOS)
    @ScaledMetric(relativeTo: .body) private var sentSize: CGFloat = 15
    @ScaledMetric(relativeTo: .body) private var replySize: CGFloat = 16
    private let sender = Color(light: 0xCFDBEF, dark: 0x223349)
    #else
    private let sender = Color(light: 0x2559B8, dark: 0x0474EA)
    #endif

    var fill: Color { mine ? sender : Color(light: 0xE9EAEB, dark: 0x1F1F20) }
    var shape: RoundedRectangle { RoundedRectangle(cornerRadius: source != nil && mine ? 5 : mine ? 24 : 22) }

    var body: some View {
        WorkspaceText(text: text, markdown: !mine, highlight: source?.match ?? highlight, markProse: markProse)
            #if os(iOS)
            .font(.system(size: mine ? sentSize : replySize)).lineSpacing(4).foregroundStyle(Theme.text)
            #else
            .font(.system(size: 17)).lineSpacing(2).foregroundStyle(mine ? Color.white : Theme.text)
            .textSelection(.enabled)
            #endif
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 11).padding(.horizontal, mine ? 14 : 15)
            #if os(iOS)
            .frame(minHeight: mine ? 47 : 46)
            #else
            .frame(minHeight: 46)
            #endif
            .background(fill, in: shape)
            .searchOutline(source != nil, radius: mine ? 10 : 27)
            .contentShape(Rectangle())
    }
}

struct WorkspaceReplyProse: View {
    let session: WorkspaceSession
    let item: WorkspacePressedMessage
    let highlight: String?
    @Binding var pressed: WorkspacePressedMessage?
    @Binding var selecting: WorkspacePressedMessage?
    #if os(macOS)
    @State private var words = Path()
    @State private var overText = false
    #endif

    private func region(_ layouts: [Text.LayoutKey.AnchoredLayout], in proxy: GeometryProxy) -> Path {
        guard layouts.count == 1, let text = layouts.first else { return Path() }
        let origin = proxy[text.origin]
        let bounds = CGRect(origin: .zero, size: proxy.size)
        var words = Path()
        for line in text.layout {
            for run in line where run[WorkspaceText.Prose.self] != nil {
                let rect = run.typographicBounds.rect.offsetBy(dx: origin.x, dy: origin.y).intersection(bounds)
                if !rect.isEmpty { words.addRect(rect) }
            }
        }
        return words
    }

    var body: some View {
        WorkspaceMessageText(text: item.text, mine: false, highlight: highlight, markProse: true)
            .textSelection(.enabled)
            #if os(iOS)
            .opacity(pressed?.id == item.id ? 0 : 1)
            .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
                GeometryReader { proxy in
                    let words = region(layouts, in: proxy)
                    if !words.isEmpty {
                        Color.clear.contentShape(words)
                            .gesture(LongPressGesture(minimumDuration: 0.48, maximumDistance: 8).onEnded { _ in
                                guard pressed == nil, selecting == nil, !session.sending, item.current(in: session) else { return }
                                var lifted = item
                                lifted.frame = proxy.frame(in: .named("workspace.press"))
                                pressed = lifted
                            })
                            .accessibilityHidden(true)
                    }
                }
            }
            #else
            .backgroundPreferenceValue(Text.LayoutKey.self) { layouts in
                GeometryReader { proxy in
                    Color.clear.onChange(of: region(layouts, in: proxy), initial: true) { _, path in
                        words = path
                        overText = false
                    }
                }.allowsHitTesting(false)
            }
            .onContinuousHover { phase in
                switch phase {
                case .active(let point): overText = words.contains(point)
                case .ended: overText = false
                }
            }
            .contextMenu {
                if overText, !session.sending, item.current(in: session) {
                    WorkspaceMessageContext(session: session, item: item, selecting: $selecting)
                }
            }
            #endif
    }
}

#if os(macOS)
private struct WorkspaceMessageContext: View {
    let session: WorkspaceSession
    let item: WorkspacePressedMessage
    @Binding var selecting: WorkspacePressedMessage?
    var beforeReview: (() -> Void)?

    var body: some View {
        Button { item.reply(in: session) } label: { Label(String(localized: "Reply"), image: "ChatReply") }
            .disabled(session.destination == nil)
            .accessibilityIdentifier("workspace.reply.\(item.id)")
        Menu(String(localized: "React")) { WorkspaceMessageReactions(session: session, item: item, dismiss: beforeReview) }
            .disabled(session.sending).accessibilityIdentifier("workspace.reactions.\(item.id)")
        WorkspaceMessageCommands(session: session, item: item, select: { selecting = item }, beforeReview: beforeReview)
    }
}
#endif

private struct WorkspaceMessageReactions: View {
    let session: WorkspaceSession
    let item: WorkspacePressedMessage
    var dismiss: (() -> Void)?

    var body: some View {
        ForEach(Array(WorkspaceClient.reactions.enumerated()), id: \.offset) { index, emoji in
            Button { dismiss?(); item.react(emoji, in: session) } label: {
                if item.target.emoji == emoji { Label(String(localized: "Remove \(emoji)"), systemImage: "minus.circle") }
                else { Text(verbatim: emoji) }
            }
            .accessibilityIdentifier("workspace.react.\(index)")
        }
    }
}

struct WorkspaceMessageRow: View {
    let session: WorkspaceSession
    let block: WorkspaceClient.Block
    let message: String
    let item: WorkspacePressedMessage?
    @Binding var pressed: WorkspacePressedMessage?
    @Binding var selecting: WorkspacePressedMessage?
    @State private var revealed = false
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @FocusState private var focused: Bool

    private var actions: Bool { revealed || focused || voiceOver || session.sourceWindow?.matches(block) == true }

    var body: some View {
        let alignment: Alignment = block.fromPerson ? .trailing : .leading
        VStack(alignment: block.fromPerson ? .trailing : .leading, spacing: 0) {
            text
                .accessibilityIdentifier("workspace.message.\(block.id)")
                .anchorPreference(key: WorkspaceChatBounds.self, value: .bounds) { session.chatUpdates?.latest == block.id ? [.result: $0] : [:] }
                .opacity(pressed?.id == block.id ? 0 : 1)
            if let agent = item?.target.agentEmoji {
                Text(verbatim: agent).font(.body)
                    .frame(minWidth: 44, minHeight: 28)
                    .background(Color(light: 0xFFFFFF, dark: 0x1F1F20), in: Capsule())
                    .overlay { Capsule().strokeBorder(Color.workspaceBackground, lineWidth: 2) }
                    .shadow(color: .black.opacity(0.12), radius: 1.5, y: 1)
                    .padding(.trailing, 3).padding(.top, -8)
                    .accessibilityLabel(String(localized: "Agent reaction: \(agent)"))
            }
            #if os(macOS)
            if actions || item?.target.emoji != nil { controls }
            else { Color.clear.frame(width: actionSize, height: actionSize).allowsHitTesting(false).accessibilityHidden(true) }
            #else
            if actions || item?.target.emoji != nil { controls.padding(.top, 4) }
            #endif
        }
        #if os(macOS)
        .onHover { revealed = $0 }
        .focusable().focused($focused).focusSection()
        .contextMenu {
            if let item {
                WorkspaceMessageContext(session: session, item: item, selecting: $selecting) { revealed = false }
            } else { more }
        }
        #endif
        .animation(reduced ? nil : .easeOut(duration: 0.12), value: actions)
        .containerRelativeFrame(.horizontal, alignment: alignment) { width, _ in
            let column = max(0, min(700, width - 32))
            return block.fromPerson ? column * (width <= 700 ? 0.85 : 0.7) : min(602, column)
        }
        .frame(maxWidth: .infinity, alignment: alignment)
        .onChange(of: session.sending) { _, sending in if sending { revealed = false } }
    }

    @ViewBuilder private var text: some View {
        let selected = session.sourceWindow?.matches(block) == true
        let label = WorkspaceMessageText(text: message, mine: block.fromPerson, source: selected ? session.sourceWindow : nil)
        #if os(iOS)
        if let item {
            label.overlay {
                GeometryReader { proxy in
                    Color.clear.contentShape(Rectangle())
                        .gesture(LongPressGesture(minimumDuration: 0.48, maximumDistance: 8)
                            .exclusively(before: TapGesture())
                            .onEnded { value in
                                guard !session.sending, item.current(in: session) else { return }
                                switch value {
                                case .first:
                                    revealed = false
                                    var lifted = item
                                    lifted.frame = proxy.frame(in: .named("workspace.press"))
                                    pressed = lifted
                                case .second: revealed.toggle()
                                }
                            })
                        .accessibilityHidden(true)
                }
            }
            .accessibilityAction(named: String(localized: "Message actions")) { revealed = true }
        } else {
            label.textSelection(.enabled).onTapGesture { revealed.toggle() }
                .accessibilityAction(named: String(localized: "Copy")) { session.copyMessage(message) }
        }
        #else
        label
        #endif
    }

    @ViewBuilder private var controls: some View {
        if let item {
            checkedControls(item)
        } else {
            Button { session.copyMessage(message); revealed = false } label: {
                Image("ChatCopy").resizable().frame(width: 18, height: 18).foregroundStyle(Theme.secondaryText)
                    .frame(width: actionSize, height: actionSize).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.copy.\(block.id)")
            .accessibilityLabel(String(localized: "Copy")).help(String(localized: "Copy"))
        }
    }

    private func checkedControls(_ item: WorkspacePressedMessage) -> some View {
        HStack(spacing: 2) {
            Menu { WorkspaceMessageReactions(session: session, item: item) { revealed = false } } label: {
                Group {
                    if let emoji = item.target.emoji {
                        Text(verbatim: emoji).frame(minWidth: 32, minHeight: 28)
                            .background(Theme.surface, in: Capsule())
                            .overlay { Capsule().strokeBorder(Theme.outline, lineWidth: 1) }
                    }
                    else { Image(systemName: "face.smiling").accessibilityHidden(true) }
                }
                .frame(width: actionSize, height: actionSize).contentShape(Rectangle())
            }
            .workspaceValueMenu().fixedSize().accessibilityLabel(String(localized: "React"))
            .accessibilityValue(item.target.emoji ?? "").accessibilityIdentifier("workspace.message-react.\(item.id)")
            .help(String(localized: "React"))
            if actions {
                Button { revealed = false; item.reply(in: session) } label: {
                    Image("ChatReply").resizable().frame(width: 18, height: 18).frame(width: actionSize, height: actionSize).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).disabled(session.destination == nil)
                .accessibilityLabel(String(localized: "Reply")).accessibilityIdentifier("workspace.message-reply.\(item.id)")
                .help(String(localized: "Reply"))
                Menu { more } label: {
                    Image(systemName: "ellipsis").frame(width: actionSize, height: actionSize).contentShape(Rectangle())
                }
                .workspaceValueMenu().fixedSize().accessibilityLabel(String(localized: "Message actions"))
                .accessibilityIdentifier("workspace.actions.\(item.id)").help(String(localized: "Message actions"))
            }
        }
        .font(.system(size: 17)).foregroundStyle(Theme.secondaryText)
        .disabled(session.sending)
    }

    private var actionSize: CGFloat {
        #if os(macOS)
        28
        #else
        44
        #endif
    }

    @ViewBuilder private var more: some View {
        if let item {
            WorkspaceMessageCommands(session: session, item: item, select: { selecting = item }, beforeReview: { revealed = false })
        } else {
            Button { session.copyMessage(message) } label: { Label(String(localized: "Copy"), image: "ChatCopy") }
                .accessibilityIdentifier("workspace.copy.\(block.id)")
        }
    }
}

struct WorkspaceMessageCommands: View {
    let session: WorkspaceSession
    let item: WorkspacePressedMessage
    let select: (() -> Void)?
    var beforeReview: (() -> Void)?

    var body: some View {
        Button { session.copyMessage(item.export) } label: { Label(String(localized: "Copy"), image: "ChatCopy") }
            .accessibilityIdentifier("workspace.copy.\(item.id)")
        WorkspaceReadAction(session: session, target: item.target, answer: item.export, id: item.id)
        if let select {
            Button(action: select) { Label(String(localized: "Select"), image: "ChatSelect") }
                .accessibilityIdentifier("workspace.select.\(item.id)")
        }
        ShareLink(item: item.export) { Label(String(localized: "Share"), image: "ChatShare") }
            .accessibilityIdentifier("workspace.share.\(item.id)")
        if let branch = item.branch {
            Button {
                beforeReview?()
                session.branchReview = branch
            } label: {
                Label(String(localized: "Branch from this reply"), image: "ChatBranch")
            }
            .disabled(!session.canBranch(branch))
            .accessibilityIdentifier("workspace.branch.\(item.id)")
        }
        if let choice = item.rerun {
            Button {
                beforeReview?()
                session.reviewRequest(choice, editing: item.mine ? item.text : nil)
            } label: {
                Label(item.rerunTitle, image: item.rerunIcon)
            }
            .disabled(session.messageEdit != nil || session.pendingRerun != nil || session.sending)
            .accessibilityIdentifier("workspace.\(item.rerunAction).\(item.id)")
        }
    }
}

struct WorkspaceTextSelection: View {
    let item: WorkspacePressedMessage
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let text = item.mine ? item.text : WorkspaceText.visibleText(item.text)
        VStack(spacing: 12) {
            HStack {
                Text(String(localized: "Select text")).font(.headline)
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "selection-close", size: 44) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                Text(verbatim: text).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.selection-text")
            }
            Button { session.copyMessage(text); dismiss() } label: {
                Label(String(localized: "Copy"), systemImage: "doc.on.doc")
                    .frame(maxWidth: .infinity, minHeight: Theme.buttonHeight)
                    .background(Theme.surface, in: Capsule()).contentShape(Capsule())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.selection-copy")
        }
        .padding(20).background(Color.workspaceBackground)
        #if os(macOS)
        .frame(width: 440, height: 360)
        #else
        .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        .presentationBackground(Color.workspaceBackground)
        #endif
    }
}

#if os(iOS)
private struct WorkspaceMessageShare: UIViewControllerRepresentable {
    let text: String
    let failed: (String) -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [text], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, error in
            if let error { failed(error.localizedDescription) }
        }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct WorkspaceMessagePress: View {
    let item: WorkspacePressedMessage
    let session: WorkspaceSession
    let dismiss, select: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var menuHeight: CGFloat = 0
    @State private var textHeight: CGFloat?
    @State private var presented = false
    @State private var sharing = false

    var body: some View {
        GeometryReader { proxy in
            let edge = item.mine ? proxy.size.width - item.frame.maxX : item.frame.minX
            let inset = max(12, min(edge, proxy.size.width - 286))
            let available = max(0, proxy.size.height - 24)
            let room = available - menuHeight - 70
            let width = max(1, min(proxy.size.width - inset - 12, typeSize.isAccessibilitySize ? .infinity : item.frame.width))
            let preview = min(textHeight ?? item.frame.height, max(96, room))
            let start = max(12, item.frame.minY - 62)
            let top = max(12, min(start, 12 + room - preview))
            ZStack(alignment: item.mine ? .topTrailing : .topLeading) {
                Button(action: dismiss) {
                    Color.black.opacity(presented ? (scheme == .dark ? 0.5 : 0.32) : 0).ignoresSafeArea().contentShape(Rectangle())
                }
                    .buttonStyle(.plain).keyboardShortcut(sharing ? nil : .cancelAction)
                    .accessibilityLabel(String(localized: "Close")).accessibilityIdentifier("workspace.press-dismiss")
                Group {
                    if room < preview {
                        ScrollView { content(preview: preview, width: width) }.frame(height: available)
                    } else {
                        content(preview: preview, width: width)
                    }
                }
                .padding(item.mine ? .trailing : .leading, inset)
                .padding(item.mine ? .leading : .trailing, 12)
                .offset(y: presented ? top : start)
                .accessibilityAddTraits(.isModal)
            }
            .onChange(of: menuHeight) { _, height in
                if height > 0 { withAnimation(reduced ? nil : .smooth(duration: 0.36)) { presented = true } }
            }
        }
        .disabled(sharing)
        .sheet(isPresented: $sharing, onDismiss: dismiss) {
            WorkspaceMessageShare(text: item.export) { message in
                if item.current(in: session) { session.notice = message }
            }
            .presentationDetents([.medium, .large])
        }
        .background { if !sharing { WorkspaceDismissKeys(cancel: dismiss) } }
        .accessibilityAction(.escape, dismiss)
    }

    private func content(preview: CGFloat, width: CGFloat) -> some View {
        VStack(alignment: item.mine ? .trailing : .leading, spacing: 8) {
            reactions.opacity(presented ? 1 : 0)
            let text = WorkspaceMessageText(text: item.text, mine: item.mine)
            let measured = text.frame(width: width, alignment: item.mine ? .trailing : .leading)
                .allowsHitTesting(!item.requiresLinkPress)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
            if preview < (textHeight ?? item.frame.height) {
                ScrollView {
                    measured.padding(.bottom, 24)
                }
                .frame(width: width, height: preview)
                .background(text.fill, in: text.shape)
                .clipShape(text.shape)
                .mask {
                    VStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 24)
                    }
                }
                .scrollIndicatorsFlash(onAppear: true)
                .accessibilityIdentifier("workspace.press-text")
            } else {
                measured.allowsHitTesting(false)
            }
            menu.opacity(presented ? 1 : 0)
        }
        .frame(maxWidth: .infinity, alignment: item.mine ? .trailing : .leading)
        .disabled(session.sending || !item.current(in: session))
    }

    private var reactions: some View {
        HStack(spacing: 0) {
            ForEach(Array(WorkspaceClient.reactions.enumerated()), id: \.offset) { index, emoji in
                let active = item.target.emoji == emoji
                Button { dismiss(); item.react(emoji, in: session) } label: {
                    Text(verbatim: emoji).font(.system(size: 27))
                        .frame(width: 44, height: 44)
                        .background(active ? Theme.surface : Color.clear, in: Circle())
                        .overlay { if active { Circle().strokeBorder(Theme.text, lineWidth: 1.5) } }
                        .contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityAddTraits(active ? .isSelected : [])
                .accessibilityLabel(active ? String(localized: "Remove \(emoji)") : emoji)
                .accessibilityIdentifier("workspace.press-reaction.\(index)")
            }
        }
        .padding(5).background { surface(Capsule()) }
    }

    private var menu: some View {
        VStack(spacing: 0) {
            choice(String(localized: "Reply"), icon: Image("ChatReply"), id: "reply") {
                dismiss()
                item.reply(in: session)
            }.disabled(session.destination == nil)
            choice(String(localized: "Copy"), icon: Image("ChatCopy"), id: "copy") { session.copyMessage(item.export); dismiss() }
            choice(String(localized: "Select"), icon: Image("ChatSelect"), id: "select", action: select)
            choice(String(localized: "Share"), icon: Image("ChatShare"), id: "share") {
                guard item.current(in: session), !session.sending else { dismiss(); return }
                sharing = true
            }
            if let title = session.reader.title(for: item.target) {
                choice(title, icon: Image("ChatSpeaker"), id: "reading") {
                    dismiss()
                    session.reader.toggle(item.target, answer: item.export, in: session)
                }
            }
            if let branch = item.branch {
                choice(String(localized: "Branch from this reply"), icon: Image("ChatBranch"), id: "branch") {
                    dismiss()
                    session.branchReview = branch
                }.disabled(!session.canBranch(branch))
            }
            if let rerun = item.rerun {
                choice(item.rerunTitle, icon: Image(item.rerunIcon), id: item.rerunAction) {
                    dismiss()
                    session.reviewRequest(rerun, editing: item.mine ? item.text : nil)
                }.disabled(session.messageEdit != nil || session.pendingRerun != nil)
            }
        }
        .frame(minWidth: 200, maxWidth: typeSize.isAccessibilitySize ? .infinity : 274)
        .fixedSize(horizontal: typeSize <= .large, vertical: true)
        .padding(.vertical, 6).background { surface(RoundedRectangle(cornerRadius: 20)) }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { menuHeight = $0 }
    }

    private func surface<S: InsettableShape>(_ shape: S) -> some View {
        shape.fill(.regularMaterial)
            .overlay { shape.fill(Color(light: 0xFFFFFF, dark: 0x2C2C30).opacity(opaque ? 1 : 0.7)) }
            .overlay { shape.strokeBorder(Color.primary.opacity(scheme == .dark ? 0.11 : 0.07), lineWidth: 0.5) }
            .compositingGroup()
            .shadow(color: Color(light: 0x18274B, dark: 0x000000).opacity(scheme == .dark ? 0.5 : 0.1), radius: 14, y: 8)
    }

    private func choice(_ text: String, icon: Image, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { label(text, icon: icon) }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.press-\(id)")
    }

    private func label(_ text: String, icon: Image) -> some View {
        HStack(spacing: 12) {
            icon.font(.system(size: 18)).frame(width: 20).accessibilityHidden(true)
            Text(verbatim: text).font(.callout)
        }.padding(.horizontal, 16).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }
}
#endif
