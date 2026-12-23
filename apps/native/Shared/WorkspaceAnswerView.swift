import SwiftUI

struct WorkspaceAnswerView: View {
    let answer: WorkspaceAnswer
    let block: WorkspaceClient.Block
    let chat: WorkspaceClient.Chat
    let session: WorkspaceSession
    let item: WorkspacePressedMessage?
    @Binding var pressed: WorkspacePressedMessage?
    @Binding var selecting: WorkspacePressedMessage?
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric private var cardWidth: CGFloat = 214
    @ScaledMetric private var columnWidth: CGFloat = 132

    private var surface: Color { Color(light: 0xFFFFFF, dark: 0x2B2C2E) }
    private var column: CGFloat { min(240, columnWidth) }

    var body: some View {
        let highlight = session.sourceWindow?.matches(block) == true ? session.sourceWindow?.match : nil
        VStack(alignment: .leading, spacing: item == nil ? 14 : 16) {
            ForEach(Array(answer.parts.enumerated()), id: \.offset) { index, part in
                let key = "\(block.id).\(index)"
                if let item, let action = answer.proseAction(at: index, for: item) {
                    WorkspaceReplyProse(session: session, item: action, highlight: highlight, pressed: $pressed, selecting: $selecting)
                } else if item != nil {
                    let width: CGFloat? = if case .cards(let cards) = part, cards.layout == .list { 370 } else { nil }
                    VStack(alignment: .leading, spacing: 8) {
                        content(part, key: key, highlight: highlight)
                    }
                    .padding(8).frame(maxWidth: width, alignment: .leading)
                    .background(Color(light: 0xE9EAEB, dark: 0x1F1F20), in: RoundedRectangle(cornerRadius: 22))
                } else {
                    content(part, key: key, highlight: highlight)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
    }

    @ViewBuilder private func content(_ part: WorkspaceAnswer.Part, key: String, highlight: String?) -> some View {
        switch part {
        case .prose(let text):
            WorkspaceText(text: text, markdown: true, highlight: highlight).textSelection(.enabled)
        case .literal(let code):
            WorkspaceText(text: code, markdown: false, highlight: highlight).font(.callout.monospaced()).textSelection(.enabled)
                .accessibilityIdentifier("workspace.literal.\(key)")
        case .cards(let cards):
            heading(cards.heading)
            group(cards, key: key).modifier(WorkspaceLinkReview())
        case .table(let table):
            heading(table.heading)
            comparison(table, key: key).modifier(WorkspaceLinkReview())
        case .timeline(let timeline):
            heading(timeline.heading)
            events(timeline, key: key).modifier(WorkspaceLinkReview())
        case .choices(let options):
            choices(options, key: key)
        }
    }

    @ViewBuilder private func heading(_ text: String?) -> some View {
        if let text { Text(verbatim: text).font(.headline).accessibilityAddTraits(.isHeader) }
    }

    private func site(_ item: WorkspaceAnswer.Entry) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(verbatim: item.thirdParty == 1 ? String(localized: "\(item.site) · third-party") : item.site)
            Image(systemName: "arrow.up.forward").accessibilityHidden(true)
        }.font(.caption).foregroundStyle(Theme.secondaryText)
    }

    @ViewBuilder private func group(_ cards: WorkspaceAnswer.Cards, key: String) -> some View {
        let width = min(cardWidth, 278)
        let items = ForEach(Array(cards.items.enumerated()), id: \.offset) { index, item in
            card(item, id: "\(key).\(index)")
                .frame(width: cards.layout == .carousel && !typeSize.isAccessibilitySize ? width : nil)
        }
        if cards.layout == .carousel && !typeSize.isAccessibilitySize {
            ScrollView(.horizontal) { HStack(alignment: .top, spacing: 10) { items }.padding(.bottom, 8) }
                .accessibilityIdentifier("workspace.carousel.\(key)")
        } else if cards.layout == .grid && !typeSize.isAccessibilitySize {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: width), spacing: 10, alignment: .top)], spacing: 10) { items }
        } else {
            VStack(spacing: 8) { items }
        }
    }

    private func card(_ item: WorkspaceAnswer.Entry, id: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Link(destination: item.source) {
                VStack(alignment: .leading, spacing: 5) {
                    if let title = item.title { Text(verbatim: title).fontWeight(.semibold) }
                    if let value = item.subtitle { Text(verbatim: value).font(.callout) }
                    if item.price != nil || item.previous != nil || item.badge != nil {
                        let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) :
                            AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
                        layout {
                            if let price = item.price { Text(verbatim: price).fontWeight(.bold) }
                            if let previous = item.previous { Text(verbatim: previous).strikethrough().font(.callout) }
                            if let badge = item.badge {
                                Text(verbatim: badge).font(.caption.weight(.medium)).padding(.horizontal, 7).padding(.vertical, 4)
                                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))
                            }
                        }
                    }
                    if let rating = item.rating {
                        Label { Text(verbatim: rating) } icon: { Image(systemName: "star.fill") }
                            .font(.callout).accessibilityLabel(String(localized: "Rating: \(rating)"))
                    }
                    if let hours = item.hours { Text(verbatim: hours).font(.callout) }
                    if let address = item.address { Text(verbatim: address).font(.callout) }
                    if let note = item.note { Text(verbatim: note).font(.callout) }
                    site(item)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .accessibilityIdentifier("workspace.card.\(id)")
            if let map = item.map {
                Link(destination: map) {
                    Label(String(localized: "Map"), systemImage: "map").frame(minHeight: 44).contentShape(Rectangle())
                }.accessibilityIdentifier("workspace.map.\(id)")
            }
            if let image = item.image {
                WorkspaceCardPhoto(url: image, title: item.title ?? item.site, id: id, session: session).id(image)
            }
        }
        .padding(12).foregroundStyle(Theme.text).buttonStyle(WorkspacePress())
        .background(surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func comparison(_ table: WorkspaceAnswer.Table, key: String) -> some View {
        ScrollView(.horizontal) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(Array(table.columns.enumerated()), id: \.offset) { _, name in
                        Text(verbatim: name).font(.callout.weight(.semibold)).frame(width: column, alignment: .leading)
                            .accessibilityAddTraits(.isHeader)
                    }
                }.padding(.vertical, 10)
                ForEach(Array(table.rows.enumerated()), id: \.offset) { index, row in
                    Divider()
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(Array((row.cells ?? []).enumerated()), id: \.offset) { field, value in
                            if field == 0 {
                                Link(destination: row.source) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(verbatim: value).fontWeight(.medium)
                                        site(row)
                                    }
                                    .frame(width: column, alignment: .leading).frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.table-source.\(key).\(index)")
                            } else {
                                Text(verbatim: value).monospacedDigit().textSelection(.enabled)
                                    .frame(width: column, alignment: .leading)
                                    .accessibilityLabel(Text(verbatim: table.columns[field] + ": " + value))
                            }
                        }
                    }.padding(.vertical, 8)
                }
            }.padding(.horizontal, 12).padding(.bottom, 6)
        }
        .background(surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityIdentifier("workspace.table.\(key)")
    }

    private func events(_ timeline: WorkspaceAnswer.Timeline, key: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(timeline.items.enumerated()), id: \.offset) { index, item in
                Link(destination: item.source) {
                    VStack(alignment: .leading, spacing: 4) {
                        if let date = item.date { Text(verbatim: date).font(.callout.weight(.semibold)) }
                        if let title = item.title { Text(verbatim: title) }
                        if let note = item.note { Text(verbatim: note).font(.callout) }
                        site(item)
                    }
                    .padding(.leading, 24).padding(.bottom, index == timeline.items.count - 1 ? 0 : 16)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .overlay(alignment: .topLeading) {
                        ZStack(alignment: .top) {
                            if index < timeline.items.count - 1 { Rectangle().fill(Theme.outline).frame(width: 2) }
                            Circle().fill(Theme.text).frame(width: 8, height: 8)
                        }.offset(y: 6).accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }.accessibilityIdentifier("workspace.event.\(key).\(index)")
            }
        }
        .buttonStyle(WorkspacePress()).padding(12)
        .background(surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func choices(_ options: [String], key: String) -> some View {
        let state = chat.replyState(for: block)
        let enabled = if case .ready = state { session.canChooseReply } else { false }
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, words in
                let selected = state == .answered(words)
                Button {
                    if case .ready(let ref) = state {
                        Task { await session.chooseReply(words, after: block, reference: ref) }
                    }
                } label: {
                    HStack {
                        Text(verbatim: words).frame(maxWidth: .infinity, alignment: .leading)
                        if selected { Image(systemName: "checkmark").accessibilityHidden(true) }
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 44)
                    .foregroundStyle(Theme.text)
                    .background(surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(selected ? Theme.text : Theme.outline, lineWidth: selected ? 2 : 1)
                    }
                    .contentShape(Rectangle())
                }
                .disabled(!enabled).buttonStyle(WorkspacePress())
                .opacity(enabled || selected ? 1 : 0.67)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityHint(enabled ? String(localized: "Send these words as a message") : "")
                .accessibilityIdentifier("workspace.suggestion.\(key).\(index)")
            }
            if case .ready = state, session.hasDraft && !session.sending {
                Text(String(localized: "Finish your draft before choosing a reply.")).font(.callout)
            }
        }
    }
}

private struct WorkspaceCardPhoto: View {
    let url: URL
    let title: String
    let id: String
    let session: WorkspaceSession
    @State private var loading = false
    @State private var picture: CGImage?
    @State private var failed = false

    var body: some View {
        if let picture {
            Image(decorative: picture, scale: 1).resizable().scaledToFit().frame(maxHeight: 180)
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .accessibilityElement().accessibilityLabel(title)
        } else if loading {
            ProgressView().frame(minHeight: 44).task {
                defer { loading = false }
                guard let client = session.client, session.uses(client) else { failed = true; return }
                do {
                    let result = try await client.cardPicture(url)
                    guard !Task.isCancelled, session.uses(client) else { return }
                    picture = result
                } catch {
                    guard !Task.isCancelled else { return }
                    session.accessFailed(error, from: client)
                    failed = true
                }
            }
        } else {
            Button { loading = true } label: {
                Label(failed ? String(localized: "Couldn’t load image. Try again") : String(localized: "Show image"),
                      systemImage: "photo").frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("workspace.card-image.\(id)")
        }
    }
}
