import SwiftUI
#if os(iOS)
import UIKit
#endif

struct WorkspaceDiscoveryRows: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Entry = WorkspaceClient.Discovery
    let page: WorkspaceClient.Page
    let prompt: WorkspaceClient.FeedPrompt?
    let generation: WorkspaceClient.Generation?
    let entries: [Entry]
    let session: WorkspaceSession
    let edit: (WorkspaceClient.FeedPrompt) -> Void

    private enum Category: String, CaseIterable {
        case shopping = "Shopping", productivity = "Productivity", finance = "Financial Management", health = "Health & Fitness"
        case relationships = "Relationships", travel = "Travel", home = "Home", learning = "Learning", entertainment = "Entertainment"
        case other = "More ideas"

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .shopping: ui("Shopping")
            case .productivity: ui("Productivity")
            case .finance: ui("Financial Management")
            case .health: ui("Health & Fitness")
            case .relationships: ui("Relationships")
            case .travel: ui("Travel")
            case .home: ui("Home")
            case .learning: ui("Learning")
            case .entertainment: ui("Entertainment")
            case .other: ui("More ideas")
            }
        }
    }

    var body: some View {
        let sorted = entries.sorted { $0.created == $1.created ? $0.id < $1.id : $0.created > $1.created }
        if page == .feed {
            if let prompt {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: ui["feedYourPrompt"]).pageText(13, 18, .medium).foregroundStyle(Theme.text.opacity(0.7)).accessibilityAddTraits(.isHeader)
                    Text(verbatim: prompt.text).pageText(16, 22).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        .padding(.top, 12).padding(.bottom, 10)
                    Spacer(minLength: 0)
                    WorkspaceFeedControls(prompt: prompt, session: session, edit: edit)
                }
                .padding(20).frame(maxWidth: .infinity, minHeight: 162, alignment: .topLeading)
                .background(Theme.raised, in: RoundedRectangle(cornerRadius: 32)).padding(.horizontal, 1)
                .padding(.top, 19)
                if let attempt = session.feedAttempt { WorkspaceFeedRecovery(attempt: attempt, prompt: prompt, session: session).padding(.top, 16) }
                else if let run = prompt.run { WorkspaceGenerationControls(source: .init(scope: prompt.scope, run: run), session: session).padding(.top, 16) }
            }
            if prompt?.review == nil && session.feedAttempt == nil { request }
            LazyVStack(alignment: .leading, spacing: 28) { ForEach(sorted) { post in WorkspaceFeedPost(entry: post, session: session).id(post.id) } }.padding(.top, 36)
            if sorted.isEmpty {
                empty(prompt?.review != nil ? ui("No posts yet.") :
                    ui("Nothing here yet. As we chat, I’ll post news, deals and updates about the things you care about here, a few at a time through the day."))
            }
        } else {
            Text(ui("I’m always thinking about new and different ways to help you. I’ll surface my favorite ideas here."))
                .pageText(18, 26).fixedSize(horizontal: false, vertical: true).padding(.top, 12)
            request
            let groups = Dictionary(grouping: sorted.dropFirst(4)) { Category(rawValue: $0.item.category ?? "") ?? .other }
            LazyVStack(alignment: .leading, spacing: 56) {
                if !sorted.isEmpty { ideas(Array(sorted.prefix(4)), title: nil) }
                ForEach(Category.allCases, id: \.self) { category in
                    if let group = groups[category] { ideas(group, title: category.title(ui)) }
                }
            }
            .padding(.top, 26)
            if sorted.isEmpty { empty(ui("No ideas yet. After a few chats I’ll suggest ways I can help, like watching a price or planning a trip.")) }
        }
    }

    private func empty(_ words: String) -> some View {
        Text(verbatim: words).pageText(14, 22).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("workspace.discovery-empty")
    }

    private func ideas(_ group: [Entry], title: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if let title {
                Text(verbatim: title).pageText(18, 24, .medium).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
            }
            ForEach(group) { idea in WorkspaceIdeaRow(entry: idea, session: session).id(idea.id) }
        }
    }

    @ViewBuilder private var request: some View {
        if let generation, ![.completed, .noUpdate].contains(generation.run.status) {
            WorkspaceGenerationControls(source: generation, session: session).padding(.top, 16)
        }
    }
}

/// The picture of an item, or its page's icon where it has none.
private struct DiscoveryMark: View {
    let icon, fallback: String
    let size: CGFloat
    var body: some View {
        Group {
            if icon.count == 1 { Text(verbatim: icon).font(.system(size: size)) }
            else { GlyphIcon(fallback, size: 24) }
        }
        .frame(width: 40, height: 40).accessibilityHidden(true)
    }
}

private struct WorkspaceIdeaRow: View {
    @Environment(\.workspaceStrings) private var ui
    let entry: WorkspaceClient.Discovery
    let session: WorkspaceSession
    @State private var hovered = false
    @FocusState private var focused: Bool
    private var item: WorkspaceClient.Discovery.Item { entry.item }

    private func perform(_ action: WorkspaceSession.DiscoveryAction) { Task { await session.perform(action, on: entry) } }

    var body: some View {
        HStack(alignment: .top, spacing: 4) {
            Button { perform(.discuss) } label: {
                HStack(alignment: .top, spacing: 16) {
                    DiscoveryMark(icon: item.icon, fallback: "bulb", size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.name).pageText(16, 22, .medium)
                        Text(verbatim: item.body).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 10).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).disabled(item.hidden).opacity(item.hidden ? 0.6 : 1)
            .accessibilityIdentifier("workspace.discuss.\(item.id)")
            Menu {
                if item.hidden {
                    Button(ui("Restore item")) { perform(.feedback(.visibility)) }.accessibilityIdentifier("workspace.restore.\(item.id)")
                } else {
                    Button(ui("Let’s do it")) { perform(.discuss) }.accessibilityIdentifier("workspace.idea-action.\(item.id)")
                    if entry.moreLikeThis(ui) != nil {
                        Button(ui("More like this")) { perform(.similar) }.accessibilityIdentifier("workspace.idea-more.\(item.id)")
                    }
                    Button(ui("Not interested")) { perform(.feedback(.visibility)) }.accessibilityIdentifier("workspace.hide.\(item.id)")
                }
            } label: { RowMenuLabel(title: ui("More: \(item.name)")) }
            .workspaceValueMenu().fixedSize().focused($focused).revealed(hovered || focused).padding(.top, 10)
            .accessibilityIdentifier("workspace.discovery-menu.\(item.id)")
        }
        .onHover { hovered = $0 }
    }
}

/// The three dots at the end of a row.
struct RowMenuLabel: View {
    let title: String
    var size: CGFloat = 32
    var body: some View {
        GlyphIcon("more", size: 18).foregroundStyle(Theme.text)
            #if os(iOS)
            .frame(width: 44, height: 44)
            #else
            .frame(width: size, height: size)
            #endif
            .contentShape(Rectangle()).accessibilityElement().accessibilityLabel(title)
    }
}

extension View {
    /// What a row offers shows while the pointer is over it. A finger can't hover, so there it always shows.
    @ViewBuilder func revealed(_ shown: Bool) -> some View {
        #if os(iOS)
        self
        #else
        opacity(shown ? 1 : 0)
        #endif
    }
}

private struct WorkspaceFeedPost: View {
    @Environment(\.workspaceStrings) private var ui
    let entry: WorkspaceClient.Discovery
    let session: WorkspaceSession
    @State private var explaining = false
    @State private var hiding: WorkspaceClient.Discovery?
    @State private var reacting: WorkspaceClient.Discovery?
    @State private var hovered = false
    private var item: WorkspaceClient.Discovery.Item { entry.item }
    private var does: Bool { item.actionKind == "do" }

    private func perform(_ action: WorkspaceSession.DiscoveryAction) {
        Task { await session.perform(action, on: entry) }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            DiscoveryMark(icon: item.icon, fallback: "feedPages", size: 30)
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    Text(verbatim: item.name).pageText(18, 24, .medium).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6).textSelection(.enabled).accessibilityAddTraits(.isHeader)
                    TimelineView(.everyMinute) { clock in
                        Text(verbatim: ui.when(entry.created, now: clock.date)).pageText(13, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize()
                    }
                    .padding(.top, 9)
                    menu
                }
                WorkspaceText(text: item.body, markdown: item.provenance == .modelProvided, style: .post).textSelection(.enabled).padding(.top, 6)
                if !entry.rich { sources }
                if item.hidden {
                    Button(ui("Restore item")) { perform(.feedback(.visibility)) }.buttonStyle(PageButtonStyle()).padding(.top, 8)
                        .accessibilityIdentifier("workspace.restore.\(item.id)")
                } else {
                    if entry.rich, AppModel.nativeRichContent, let ref = item.pictureRef {
                        WorkspaceFeedPictures(entry: entry, session: session).id(ref).padding(.top, 12)
                    }
                    actions.padding(.top, 8).padding(.leading, -10)
                }
            }
        }
        #if os(macOS)
        .padding(.leading, -52)
        #endif
        .contentShape(Rectangle()).onHover { hovered = $0 }
        .alert(ui("Why I created this post"), isPresented: $explaining) {
            Button(ui("OK"), role: .cancel) {}
        } message: { Text(verbatim: item.why ?? "") }
        .alert(ui("Delete this post?"), isPresented: Binding(get: { hiding != nil }, set: { if !$0 { hiding = nil } }),
               presenting: hiding) { reviewed in
            Button(ui("Delete"), role: .destructive) {
                Task { await session.perform(.feedback(.visibility), on: reviewed) }
            }
            .accessibilityIdentifier("workspace.confirm-hide")
            Button(ui("Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.cancel-hide")
        } message: { _ in Text(ui("It won’t show in your Feed anymore.")) }
    }

    private var actions: some View {
        HStack(spacing: 4) {
            Button { perform(.feedback(.love)) } label: {
                GlyphIcon("heart", size: 20).foregroundStyle(item.loved ? Theme.danger : Theme.text)
                    .background { if item.loved { Glyph(name: "heart").fill(Theme.danger).frame(width: 20, height: 20) } }
                    .frame(width: 40, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityLabel(item.loved ? ui("Remove love") : ui("Love"))
            .accessibilityAddTraits(item.loved ? .isSelected : []).accessibilityIdentifier("workspace.love.\(item.id)")
            if let reaction = item.reaction {
                Button { perform(.feedback(.reaction(reaction))) } label: {
                    Text(verbatim: reaction.rawValue).font(.system(size: 18)).padding(.horizontal, 8).frame(minWidth: 44, minHeight: 44)
                        .background(Theme.raised, in: Capsule()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Remove reaction")).accessibilityIdentifier("workspace.feed-unreact.\(item.id)")
            }
            Button { perform(.discuss) } label: {
                HStack(spacing: 8) {
                    GlyphIcon(does ? "spark" : "chat", size: 18)
                    Text(does ? ui("Let’s do it") : ui("Discuss")).pageText(14, 20)
                }
                .padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.discuss.\(item.id)")
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                if entry.canReact {
                    tool("smile", ui("React to \(item.name)"), "feed-react") { reacting = entry }
                        .popover(item: $reacting, arrowEdge: .bottom) { reviewed in
                            HStack(spacing: 4) {
                                ForEach(WorkspaceClient.Discovery.Reaction.allCases, id: \.self) { choice in
                                    let selected = reviewed.item.reaction == choice
                                    Button {
                                        reacting = nil
                                        Task { await session.perform(.feedback(.reaction(choice)), on: reviewed) }
                                    } label: {
                                        Text(verbatim: choice.rawValue).font(.system(size: 23))
                                            .frame(width: 44, height: 44)
                                            .background(selected ? Theme.surface : Color.clear, in: Circle())
                                            .overlay { if selected { Circle().strokeBorder(Theme.accent, lineWidth: 2) } }
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(WorkspacePress())
                                    .accessibilityAddTraits(selected ? .isSelected : [])
                                    .accessibilityLabel(selected ? ui("Remove \(choice.rawValue)") : choice.rawValue)
                                    .accessibilityIdentifier("workspace.feed-reaction.\(choice.rawValue)")
                                }
                                Button(role: .cancel) { reacting = nil } label: {
                                    Image(systemName: "xmark").font(.system(size: 15, weight: .medium))
                                        .frame(width: 44, height: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction)
                                .accessibilityLabel(ui("Cancel"))
                                .accessibilityIdentifier("workspace.feed-reaction-cancel")
                            }
                            #if os(iOS)
                            .background { WorkspaceDismissKeys { reacting = nil } }
                            #endif
                            .accessibilityAction(.escape) { reacting = nil }
                            .padding(8).presentationCompactAdaptation(.popover)
                        }
                }
                tool("reply", ui("Reply"), "feed-reply") { perform(.discuss) }
            }
            .revealed(hovered || reacting != nil)
        }
    }

    private func tool(_ glyph: String, _ title: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { GlyphIcon(glyph, size: 18).frame(width: 44, height: 44).contentShape(Rectangle()) }
            .buttonStyle(WorkspacePress()).help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id).\(item.id)")
    }

    private var menu: some View {
        Menu {
            if !item.hidden {
                if item.why?.isEmpty == false {
                    Button(ui("Why I created this")) { explaining = true }.accessibilityIdentifier("workspace.why.\(item.id)")
                }
                if item.chat != nil {
                    Button(ui("Open original chat")) { perform(.originalChat) }.accessibilityIdentifier("workspace.origin.\(item.id)")
                }
                if entry.rich { sources }
                Button(ui("Delete"), role: .destructive) { hiding = entry }.accessibilityIdentifier("workspace.hide.\(item.id)")
            } else {
                Button(ui("Restore item")) { perform(.feedback(.visibility)) }
            }
        } label: { RowMenuLabel(title: ui("More: \(item.name)"), size: 36) }
        .workspaceValueMenu().fixedSize()
        .accessibilityIdentifier("workspace.discovery-menu.\(item.id)")
    }

    /// The pages it is from, where its words don't link to them already.
    @ViewBuilder private var sources: some View {
        let linked = item.provenance == .modelProvided ? Set(MarkdownCache.shared.read(item.body).addresses) : []
        let others = item.sources.filter { !linked.contains($0.url) }
        if !others.isEmpty {
            ForEach(Array(others.enumerated()), id: \.offset) { index, source in
                Link(destination: source.url) { Text(verbatim: source.name).pageText(14, 20).foregroundStyle(Theme.link).contentShape(Rectangle()) }
                    .modifier(WorkspaceLinkReview()).accessibilityIdentifier("workspace.discovery-source.\(item.id).\(index)")
            }
            .padding(.top, 8)
        }
    }
}

#if os(iOS)
struct WorkspaceDismissKeys: UIViewRepresentable {
    let cancel: () -> Void

    func makeUIView(context: Context) -> Receiver { Receiver() }
    func updateUIView(_ view: Receiver, context: Context) { view.cancel = cancel }
    static func dismantleUIView(_ view: Receiver, coordinator: ()) {
        view.cancel = nil
        view.resignFirstResponder()
    }

    final class Receiver: UIView {
        var cancel: (() -> Void)?
        override var canBecomeFirstResponder: Bool { true }
        override var keyCommands: [UIKeyCommand]? {
            [UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(dismissPicker))]
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, window?.isKeyWindow == true, cancel != nil else { return }
                becomeFirstResponder()
            }
        }

        @objc private func dismissPicker() { cancel?() }
    }
}
#endif
