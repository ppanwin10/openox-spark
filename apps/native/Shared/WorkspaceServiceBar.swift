import SwiftUI

@Observable
final class WorkspaceServiceMenu {
    typealias Service = WorkspaceClient.ChatService
    enum Phase { case ready, loading, changing, failed }
    private(set) var phase = Phase.ready
    private(set) var entries: [Service] = []
    private(set) var selected = 0
    private var dismissed: String?

    func start(in session: WorkspaceSession) {
        guard session.offersServices, session.destination != nil else { return }
        dismissed = nil
        if Service.mention(in: session.text) == nil {
            session.text += session.text.isEmpty || session.text.last?.isWhitespace == true ? "@" : " @"
        }
    }

    func query(in session: WorkspaceSession) -> String? {
        guard session.messageEdit == nil, session.pendingRerun == nil, session.offersServices, !session.needsServiceCheck, session.text != dismissed else { return nil }
        return Service.mention(in: session.text)
    }

    func dismiss(in session: WorkspaceSession) -> KeyPress.Result {
        guard query(in: session) != nil else { return .ignored }
        dismissed = session.text
        return .handled
    }

    func resetSelection() {
        dismissed = nil
        selected = 0
    }

    func move(_ step: Int, in session: WorkspaceSession) -> KeyPress.Result {
        guard let query = query(in: session) else { return .ignored }
        let count = Service.suggestions(entries, matching: query).count
        guard count > 0 else { return .ignored }
        selected = (selected + step + count) % count
        return .handled
    }

    func accept(in session: WorkspaceSession, resume: @escaping () -> Void) -> Bool {
        guard let query = query(in: session) else { return false }
        let options = Service.suggestions(entries, matching: query)
        if options.indices.contains(selected) { change(options[selected], in: session, resume: resume) }
        return true
    }

    func read(_ session: WorkspaceSession, choosing: Bool, checking: Bool = false) async {
        guard let client = session.client, session.offersServices, phase != .changing,
              !session.needsServiceCheck || checking else { return }
        let id = session.chatID
        let selection = session.selection
        if !choosing && id == nil {
            entries = []
            phase = .ready
            return
        }
        phase = .loading
        do {
            let result = if checking, let id {
                try await session.checkServices(in: id, using: client)
            } else {
                try await client.chatServices(in: id, attachedOnly: !choosing)
            }
            guard !Task.isCancelled, session.uses(client), id == session.chatID, selection == session.selection, phase == .loading else { return }
            let staged = Set(session.stagedServices.map(\.domain))
            entries = result.filter { !staged.contains($0.domain) }
            selected = 0
            phase = .ready
        } catch {
            guard !Task.isCancelled, session.uses(client), id == session.chatID, selection == session.selection, phase == .loading else { return }
            session.accessFailed(error, from: client)
            phase = .failed
        }
    }

    func change(_ entry: Service, in session: WorkspaceSession, resume: @escaping () -> Void) {
        guard phase == .ready, entries.contains(entry), !session.sending, !session.needsServiceCheck else { return }
        let draft = session.text
        phase = .changing
        Task {
            do {
                entries = try await session.changeService(entry, draft: draft)
                phase = .ready
                if !entry.attached, session.chatID == entry.conversation { resume() }
            } catch {
                phase = .failed
            }
        }
    }
}

struct WorkspaceServiceBar: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Service = WorkspaceClient.ChatService
    let menu: WorkspaceServiceMenu
    let session: WorkspaceSession
    @FocusState.Binding var editing: Bool
    let covered: Bool
    @Binding var choosingFile: Bool
    let openFile: (String, Int) -> Void
    @State private var retry = 0

    private var query: String? { editing && !covered ? menu.query(in: session) : nil }
    private var attached: [Service] {
        if session.chatID == nil { return session.stagedServices }
        guard session.offersServices, !session.needsServiceCheck else { return [] }
        return menu.entries.filter { $0.conversation == session.chatID && $0.attached }
    }
    private var files: [String] {
        guard session.index?.richPages == true, session.index?.focusedComposer != true, session.chatID == session.chat?.summary.id else { return [] }
        return session.chatFiles
    }
    private var request: String { "\(session.chatID ?? -1)-\(session.serviceRevision)-\(session.reload)-\(query != nil)-\(retry)-\(session.offersServices)" }

    var body: some View {
        // Nothing to say takes no room.
        VStack(spacing: 0) { Group { parts }.padding(.bottom, 8) }
            .task(id: request) { await menu.read(session, choosing: query != nil) }
            .onChange(of: session.text) { _, _ in menu.resetSelection() }
    }

    @ViewBuilder private var parts: some View {
        Group {
            if session.needsServiceCheck || menu.phase == .failed {
                HStack(spacing: 12) {
                    Text(session.needsServiceCheck ? ui("Service change not confirmed.") : ui("Couldn’t load this list."))
                    Button {
                        if session.needsServiceCheck {
                            Task { await menu.read(session, choosing: false, checking: true) }
                        } else { retry += 1 }
                    } label: {
                        Text(session.needsServiceCheck ? ui("Check now") : ui("Try Again"))
                            .fontWeight(.medium).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).disabled(menu.phase == .loading)
                    .accessibilityIdentifier("workspace.service-retry")
                }
                .font(.callout)
            } else if menu.phase == .changing || query != nil && menu.phase == .loading {
                ProgressView().controlSize(.small).frame(minHeight: 44)
            } else if let query {
                picker(query)
            }
            if session.messageEdit != nil || !files.isEmpty || !attached.isEmpty && !session.needsServiceCheck {
                ViewThatFits(in: .horizontal) {
                    chips.fixedSize(horizontal: true, vertical: false)
                    ScrollView(.horizontal) { chips }.scrollIndicators(.hidden)
                }
            }
        }
    }

    private func picker(_ query: String) -> some View {
        let options = Service.suggestions(menu.entries, matching: query)
        return VStack(spacing: 0) {
            HStack {
                Button { session.openFull("settings/services") } label: {
                    Label(ui("Services"), systemImage: "powerplug")
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.service-settings")
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "service-dismiss", size: 44, glyph: 13) {
                    _ = menu.dismiss(in: session)
                }
            }
            .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.secondaryText).padding(.leading, 16)
            if options.isEmpty {
                Text(ui("No services found")).font(.callout).foregroundStyle(Theme.secondaryText)
                    .frame(minHeight: 58).accessibilityIdentifier("workspace.service-empty")
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(options.enumerated()), id: \.element.id) { offset, entry in
                                Button {
                                    menu.change(entry, in: session) { if !covered { editing = true } }
                                } label: {
                                    HStack(spacing: 12) {
                                        avatar(entry)
                                        Text(verbatim: entry.name).multilineTextAlignment(.leading)
                                    }
                                    .padding(.horizontal, 16).padding(.vertical, 6)
                                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .background(offset == menu.selected ? Theme.surface : Color.clear).contentShape(Rectangle())
                                }
                                .id(entry.id).buttonStyle(WorkspacePress())
                                .accessibilityAddTraits(offset == menu.selected ? .isSelected : [])
                                .accessibilityIdentifier("workspace.service.option.\(entry.domain)")
                            }
                        }
                    }
                    .frame(maxHeight: min(268, CGFloat(options.count) * 52))
                    .scrollBounceBehavior(.basedOnSize)
                    .onChange(of: menu.selected) { _, offset in
                        if options.indices.contains(offset) { proxy.scrollTo(options[offset].id) }
                    }
                }
            }
        }
        .padding(.bottom, 8).frame(maxWidth: 700)
        .background {
            RoundedRectangle(cornerRadius: 24).fill(Color.workspaceBackground)
                .shadow(color: .black.opacity(0.1), radius: 12, y: 4)
        }
        .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(Theme.outline) }
    }

    private var chips: some View {
        HStack(spacing: 8) {
            if !files.isEmpty, let chat = session.chatID {
                WorkspaceChatFiles(paths: files, chat: chat, session: session, presented: $choosingFile, openFile: openFile)
                    .disabled(covered && !choosingFile || session.sending)
            }
            if session.messageEdit != nil {
                Button { session.cancelEdit() } label: {
                    HStack(spacing: 6) {
                        Image("ChatEdit").resizable().frame(width: 14, height: 14)
                        Text(ui("Editing message")).font(.subheadline.weight(.medium))
                        Image(systemName: "xmark").font(.system(size: 12))
                    }
                    .padding(.horizontal, 14).frame(minHeight: Theme.buttonHeight)
                    .background(Theme.surface, in: Capsule())
                    .overlay { Capsule().strokeBorder(Theme.outline) }
                    .contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityLabel(ui("Cancel editing"))
                .accessibilityIdentifier("workspace.cancel-edit")
                .disabled(covered || session.sending || session.pendingRerun != nil)
            }
            ForEach(attached) { entry in
                HStack(spacing: 6) {
                    avatar(entry)
                    Text(verbatim: entry.name).lineLimit(1).font(.footnote.weight(.semibold)).frame(maxWidth: 160)
                    WorkspaceAction(title: ui("Remove \(entry.name)"), icon: "xmark",
                                    id: "service.remove.\(entry.domain)", size: 44, glyph: 12) {
                        if entry.conversation == nil { session.removeStagedService(entry) }
                        else { menu.change(entry, in: session) {} }
                    }
                    .disabled(menu.phase != .ready || session.destination == nil)
                }
                .padding(.leading, 8).background(Theme.surface, in: Capsule())
                .overlay { Capsule().strokeBorder(Theme.outline) }
            }
        }
    }

    private func avatar(_ entry: Service) -> some View {
        let hue = entry.domain.utf16.reduce(7) { ($0 * 31 + Int($1)) % 360 }
        return Text(verbatim: entry.name.prefix(1).uppercased()).font(.system(size: 12, weight: .semibold))
            .foregroundStyle(.white).frame(width: 24, height: 24)
            .background(Color(hue: Double(hue) / 360, saturation: 0.71, brightness: 0.775), in: RoundedRectangle(cornerRadius: 6))
            .accessibilityHidden(true)
    }
}
