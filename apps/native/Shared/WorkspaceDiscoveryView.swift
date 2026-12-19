import SwiftUI
#if os(iOS)
import UIKit
#endif

struct WorkspaceDiscoveryRows: View {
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

        var title: String {
            switch self {
            case .shopping: String(localized: "Shopping")
            case .productivity: String(localized: "Productivity")
            case .finance: String(localized: "Financial Management")
            case .health: String(localized: "Health & Fitness")
            case .relationships: String(localized: "Relationships")
            case .travel: String(localized: "Travel")
            case .home: String(localized: "Home")
            case .learning: String(localized: "Learning")
            case .entertainment: String(localized: "Entertainment")
            case .other: String(localized: "More ideas")
            }
        }
    }

    var body: some View {
        let sorted = entries.sorted { $0.created == $1.created ? $0.id < $1.id : $0.created > $1.created }
        if page == .feed {
            if let prompt {
                VStack(alignment: .leading, spacing: 10) {
                    Text(String(localized: "Your feed prompt")).font(.subheadline.weight(.medium)).foregroundStyle(Theme.secondaryText)
                    Text(verbatim: prompt.text).lineLimit(4).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                    if prompt.review != nil || session.feedAttempt != nil {
                        WorkspaceFeedControls(prompt: prompt, session: session, edit: edit)
                    } else {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 16) { promptActions(prompt) }
                            VStack(alignment: .trailing, spacing: 8) { promptActions(prompt) }
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .font(.callout.weight(.medium)).buttonStyle(WorkspacePress())
                    }
                }
                .padding(.horizontal, 20).padding(.top, 16).padding(.bottom, 6)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .padding(.bottom, 18)
            }
            if prompt?.review == nil && session.feedAttempt == nil { request }
            ForEach(sorted) { post in WorkspaceDiscoveryPost(entry: post, session: session) }
        } else {
            Text(String(localized: "Choose an idea to start a draft you can edit before sending."))
                .font(.callout).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 16)
            request
            let groups = Dictionary(grouping: sorted.dropFirst(4)) { Category(rawValue: $0.item.category ?? "") ?? .other }
            ForEach(sorted.prefix(4)) { idea in WorkspaceDiscoveryPost(entry: idea, session: session) }
            ForEach(Category.allCases, id: \.self) { category in
                if let ideas = groups[category] {
                    Text(verbatim: category.title).font(.headline).padding(.top, 24).padding(.bottom, 12)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(ideas) { idea in WorkspaceDiscoveryPost(entry: idea, session: session) }
                }
            }
        }
    }

    @ViewBuilder private var request: some View {
        if let generation, ![.completed, .noUpdate].contains(generation.run.status) {
            WorkspaceGenerationControls(source: generation, session: session)
                .padding(.horizontal, 16).padding(.vertical, 12)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .padding(.bottom, 16)
        }
    }

    @ViewBuilder private func promptActions(_ current: WorkspaceClient.FeedPrompt) -> some View {
        Button { edit(current) } label: {
            Label(String(localized: "Edit"), systemImage: "pencil")
                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("workspace.feed-edit")
        Button { session.openFull(page.path) } label: {
            Label(String(localized: "Open full workspace"), systemImage: "arrow.up.forward")
                .fixedSize(horizontal: false, vertical: true).frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("workspace.feed-prompt")
    }
}

private struct WorkspaceDiscoveryPost: View {
    let entry: WorkspaceClient.Discovery
    let session: WorkspaceSession
    @State private var explaining = false
    @State private var hiding: WorkspaceClient.Discovery?
    @State private var reacting: WorkspaceClient.Discovery?
    private var item: WorkspaceClient.Discovery.Item { entry.item }
    private var feed: Bool { item.kind == .feed }
    private var action: String { feed && item.actionKind != "do" ? String(localized: "Discuss") : String(localized: "Let’s do it") }
    private var hideTitle: String { feed ? String(localized: "Hide item") : String(localized: "Not interested") }

    private func perform(_ action: WorkspaceSession.DiscoveryAction) {
        Task { await session.perform(action, on: entry) }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Group {
                if item.icon.count == 1 { Text(verbatim: item.icon) }
                else { Image(systemName: feed ? "newspaper" : "lightbulb") }
            }
            .font(.title2).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .frame(width: 32, height: 44).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(verbatim: item.name).font(.headline).fixedSize(horizontal: false, vertical: true)
                            .accessibilityAddTraits(.isHeader)
                        if feed {
                            TimelineView(.everyMinute) { clock in
                                Text(verbatim: abs(entry.created.timeIntervalSince(clock.date)) < 60 ? String(localized: "Just now") :
                                    entry.created.formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated)))
                                    .font(.caption).foregroundStyle(Theme.secondaryText)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    menu
                }
                WorkspaceText(text: item.body, markdown: item.provenance == .modelProvided)
                    .foregroundStyle(feed ? Theme.text : Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                if item.hidden {
                    control(String(localized: "Restore item"), "arrow.uturn.backward", "restore") { perform(.feedback(.visibility)) }
                } else {
                    sources
                    if feed, entry.rich, AppModel.nativeRichContent, let ref = item.pictureRef {
                        WorkspaceFeedPictures(entry: entry, session: session).id(ref)
                    }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { feedback; discussion }
                        VStack(alignment: .leading, spacing: 8) { feedback; discussion }
                    }
                }
            }
        }
        .padding(.bottom, 20)
        .alert(String(localized: "Why I created this post"), isPresented: $explaining) {
            Button(String(localized: "OK"), role: .cancel) {}
        } message: { Text(verbatim: item.why ?? "") }
        .alert(String(localized: "Hide this item?"), isPresented: Binding(get: { hiding != nil }, set: { if !$0 { hiding = nil } }),
               presenting: hiding) { reviewed in
            Button(String(localized: "Hide item"), role: .destructive) {
                Task { await session.perform(.feedback(.visibility), on: reviewed) }
            }
            .accessibilityIdentifier("workspace.confirm-hide")
            Button(String(localized: "Cancel"), role: .cancel) {}.accessibilityIdentifier("workspace.cancel-hide")
        } message: { reviewed in Text(verbatim: reviewed.item.name) }
    }

    private var discussion: some View {
        control(action, feed && item.actionKind != "do" ? "bubble.left" : "sparkles", "discuss") { perform(.discuss) }
    }

    @ViewBuilder private var feedback: some View {
        if feed {
            HStack(spacing: 8) {
                WorkspaceAction(title: item.loved ? String(localized: "Remove love") : String(localized: "Love"),
                                icon: item.loved ? "heart.fill" : "heart", id: "love.\(item.id)", selected: item.loved, size: 44) {
                    perform(.feedback(.love))
                }
                if entry.canReact {
                    Button { reacting = entry } label: {
                        Group {
                            if let reaction = item.reaction { Text(verbatim: reaction.rawValue) }
                            else { Image(systemName: "face.smiling") }
                        }
                        .font(.system(size: 18)).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress())
                    .accessibilityLabel(String(localized: "React to \(item.name)"))
                    .accessibilityValue(item.reaction?.rawValue ?? "")
                    .accessibilityIdentifier("workspace.feed-react.\(item.id)")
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
                                .accessibilityLabel(selected ? String(localized: "Remove \(choice.rawValue)") : choice.rawValue)
                                .accessibilityIdentifier("workspace.feed-reaction.\(choice.rawValue)")
                            }
                            Button(role: .cancel) { reacting = nil } label: {
                                Image(systemName: "xmark").font(.system(size: 15, weight: .medium))
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).keyboardShortcut(.cancelAction)
                            .accessibilityLabel(String(localized: "Cancel"))
                            .accessibilityIdentifier("workspace.feed-reaction-cancel")
                        }
                        #if os(iOS)
                        .background { WorkspaceDismissKeys { reacting = nil } }
                        #endif
                        .accessibilityAction(.escape) { reacting = nil }
                        .padding(8).presentationCompactAdaptation(.popover)
                    }
                }
            }
        }
    }

    private var menu: some View {
        Menu {
            if !item.hidden {
                if entry.moreLikeThis != nil {
                    Button(String(localized: "Let’s do it")) { perform(.discuss) }
                        .accessibilityIdentifier("workspace.idea-action.\(item.id)")
                    Button(String(localized: "More like this")) { perform(.similar) }
                        .accessibilityIdentifier("workspace.idea-more.\(item.id)")
                }
                if item.why?.isEmpty == false {
                    Button(String(localized: "Why I created this post")) { explaining = true }
                        .accessibilityIdentifier("workspace.why.\(item.id)")
                }
                Button(hideTitle) { hiding = entry }.accessibilityIdentifier("workspace.hide.\(item.id)")
            }
            Button(String(localized: "Open full workspace")) { session.openFull(entry.path) }
                .accessibilityIdentifier("workspace.open-item.\(item.id)")
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: 44, height: 44).contentShape(Rectangle())
                .accessibilityElement(children: .combine)
                .accessibilityLabel(String(localized: "More: \(item.name)"))
        }
        .workspaceValueMenu().fixedSize()
        .accessibilityIdentifier("workspace.discovery-menu.\(item.id)")
    }

    @ViewBuilder private var sources: some View {
        if item.chat != nil {
            control(String(localized: "Open original chat"), "arrow.turn.up.left", "origin") { perform(.originalChat) }
        }
        ForEach(Array(item.sources.enumerated()), id: \.offset) { index, source in
            Link(destination: source.url) {
                Label(source.name, systemImage: "arrow.up.right")
                    .font(.callout).multilineTextAlignment(.leading).frame(minHeight: 44).contentShape(Rectangle())
            }
            .modifier(WorkspaceLinkReview())
            .accessibilityIdentifier("workspace.discovery-source.\(item.id).\(index)")
        }
    }

    private func control(_ title: String, _ icon: String, _ key: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon).font(.callout.weight(.medium)).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.\(key).\(item.id)")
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
