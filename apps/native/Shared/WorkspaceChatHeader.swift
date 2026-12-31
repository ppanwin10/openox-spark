import SwiftUI

struct WorkspaceChatHeader<More: View>: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let width: CGFloat
    let listVisible, panelVisible: Bool
    /// Over a chat it lies on the messages, and only its own buttons take a press.
    var floats = false
    /// Only the assistant itself: beside or over the chat a Space is made in.
    var alone = false
    let chats, agent, talk: () -> Void
    @ViewBuilder var more: () -> More
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .footnote) private var nameSize: CGFloat = 13
    @ScaledMetric(relativeTo: .caption) private var statusSize: CGFloat = 12

    var body: some View {
        #if os(macOS)
        let showIdentity = !panelVisible && (session.page == nil || !index.desktopShell || width < 768)
        #else
        let showIdentity = true
        #endif
        ZStack(alignment: .top) {
            if !alone { HStack(alignment: .top, spacing: 0) {
                sidebar
                Spacer(minLength: 0)
                #if os(iOS)
                if session.page != nil {
                    more()
                } else if width < 900, index.computerTakeOver, session.host.kind == .remote, let client = session.client {
                    WorkspaceChatScreenButton(client: client, session: session, compact: true)
                }
                #else
                if session.page == nil, width >= 900, index.voiceInput, index.talk, session.chat?.pendingPrompt == nil,
                   session.stagedServices.isEmpty, !session.needsServiceCheck,
                   session.chatID != nil || index.localSpeech {
                    Button(action: talk) {
                        HStack(spacing: 5) {
                            GlyphIcon("mic", size: 16).accessibilityHidden(true)
                            Text(ui("Talk")).pageText(14, 18, .medium).lineLimit(1)
                        }
                        .foregroundStyle(Theme.text).padding(.horizontal, 15.5).frame(height: 36)
                        .background { ChatHeaderSurface(shape: Capsule()) }
                        .contentShape(Capsule())
                    }
                    .buttonStyle(WorkspacePress()).disabled(session.destination == nil || session.saving)
                    .accessibilityIdentifier("workspace.chat-talk")
                    // As far from the edge as on the page, which keeps a button's room there.
                    .padding(.trailing, index.desktopShell ? 56 : 0)
                }
                more()
                #endif
            } }
            if showIdentity {
                presence
                    .frame(maxWidth: 420)
                    #if os(iOS)
                    .padding(.horizontal, 52)
                    #else
                    .padding(.horizontal, width >= 900 ? 160 : 96)
                    #endif
            }
        }
        #if os(iOS)
        .padding(.horizontal, 14).padding(.top, 10)
        .frame(minHeight: 92, alignment: .top)
        #else
        .padding(.horizontal, 12).padding(.top, 12)
        .frame(minHeight: showIdentity ? 92 : (session.page == nil ? 60 : 52), alignment: .top)
        .background(alignment: .top) { WorkspaceWindowHandle().frame(height: floats ? 40 : nil) }
        #endif
    }

    private var sidebar: some View {
        #if os(iOS)
        let label = ui("Open sidebar")
        let size: CGFloat = 44
        let glyph: CGFloat = 20
        #else
        // Decision 0313: where no list stands beside the page, the button says what it brings.
        let named = width < 1024 || session.page != nil && session.librarySection == nil
        let label = named ? ui("Chats") :
            listVisible ? ui("Hide sidebar") : ui("Show sidebar")
        let size: CGFloat = 36
        let glyph: CGFloat = named && index.desktopShell && width >= 768 ? 16 : 20
        #endif
        return Button(action: chats) {
            HStack(spacing: 6) {
                SidebarGlyph()
                    .stroke(style: StrokeStyle(lineWidth: glyph == 16 ? 1.25 : 1.5, lineCap: .round))
                    .frame(width: glyph, height: glyph).accessibilityHidden(true)
                #if os(macOS)
                if named { Text(verbatim: label).font(.system(size: 14, weight: .medium)) }
                #endif
            }
            #if os(macOS)
            .padding(.horizontal, named ? 12 : 0)
            #endif
            .frame(minWidth: size, minHeight: size).contentShape(Rectangle())
            #if os(iOS)
            .background { ChatHeaderSurface(shape: Circle()) }
            #else
            .background(Theme.surface, in: Capsule())
            #endif
        }
        .buttonStyle(WorkspacePress()).help(label)
        .accessibilityLabel(label).accessibilityValue((session.page?.title(ui) ?? session.title) + " · " + session.host.name)
        .accessibilityIdentifier("workspace.chats")
    }

    @ViewBuilder private var presence: some View {
        if session.page == nil, let status = session.chat?.presence(in: index, ui: ui) {
            if let start = status.start {
                TimelineView(.periodic(from: start, by: 60)) { tick in
                    let minutes = max(0, Int(tick.date.timeIntervalSince(start) / 60))
                    let duration = Duration.seconds(minutes * 60).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated).locale(ui.formatLocale))
                    identity(minutes > 0 ? status.label + " · " + duration : status.label)
                }
            } else {
                identity(status.label)
            }
        } else {
            identity(nil)
        }
    }

    private func identity(_ status: String?) -> some View {
        Button(action: agent) {
            VStack(spacing: -9) {
                AgentPortrait(image: session.portrait, size: 52)
                    .shadow(color: .black.opacity(scheme == .dark ? 0.45 : 0.12), radius: 9, y: 6)
                    .overlay {
                        if session.loading || session.saving {
                            ProgressView().controlSize(.small).padding(5).background(.regularMaterial, in: Circle())
                        }
                    }
                VStack(spacing: 0) {
                    Text(verbatim: index.agentName)
                        .font(.system(size: nameSize, weight: .semibold))
                        .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                        .frame(minHeight: 18)
                    if let status {
                        Label(status, systemImage: "hammer")
                            .font(.system(size: statusSize)).lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                            .foregroundStyle(Theme.secondaryText)
                            .transition(reduced ? .identity : .opacity)
                    }
                }
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12).padding(.vertical, 3)
                .background { ChatHeaderSurface(shape: RoundedRectangle(cornerRadius: 14), strong: true) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityLabel(index.agentName).accessibilityValue(status ?? "")
        .accessibilityHint(ui("Open Agent"))
        .accessibilityIdentifier("workspace.agent")
        .help(ui("Open Agent"))
    }
}

private struct SidebarGlyph: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: 4, y: 9))
            path.addLine(to: CGPoint(x: 20, y: 9))
            path.move(to: CGPoint(x: 4, y: 15))
            path.addLine(to: CGPoint(x: 14, y: 15))
        }.applying(CGAffineTransform(scaleX: rect.width / 24, y: rect.height / 24))
    }
}

struct ChatHeaderSurface<S: InsettableShape>: View {
    let shape: S
    var strong = false
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        shape.fill(Color.workspaceBackground)
            .overlay { shape.fill(Color(light: 0xFFFFFF, dark: 0x2C2C30).opacity(strong ? 0.9 : 0.62)) }
            .overlay { shape.strokeBorder(Color.primary.opacity(scheme == .dark ? 0.11 : 0.07), lineWidth: 0.5) }
            .compositingGroup()
            .shadow(color: Color(light: 0x18274B, dark: 0x000000).opacity(scheme == .dark ? 0.5 : 0.1), radius: 14, y: 8)
    }
}
