import SwiftUI

/// A card that waits for the person's answer.
struct WorkspaceDecisionCard: View {
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let prompt: WorkspaceClient.Chat.Prompt
    let block: WorkspaceClient.Block
    var review: WorkspaceClient.Generation.Decision?

    var body: some View {
        Group {
            switch block.kind.promptKind {
            case "approval": ApprovalCard(session: session, chat: chat, prompt: prompt, block: block, review: review)
            case "form": FormCard(session: session, prompt: prompt.id, kind: block.kind)
            case "page": WorkspaceHandover(session: session, chat: chat.summary.id, prompt: prompt.id, kind: block.kind)
            default: ChoiceCard(session: session, chat: chat, prompt: prompt, kind: block.kind, review: review)
            }
        }
        .disabled(session.answering == prompt.id || session.sending)
    }
}

private struct CardHead<Title: View>: View {
    let glyph: String
    var size: CGFloat = 16
    @ViewBuilder let title: () -> Title

    var body: some View {
        HStack(spacing: 10) {
            GlyphIcon(glyph, size: size).foregroundStyle(Theme.workspaceSecondary)
            title().frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct ApprovalCard: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let prompt: WorkspaceClient.Chat.Prompt
    let block: WorkspaceClient.Block
    let review: WorkspaceClient.Generation.Decision?
    @State private var inspecting = false

    private typealias Approval = WorkspaceClient.Chat.Approval
    private enum Part { case words(String), note(String), command(String, more: String?) }

    private var kind: WorkspaceClient.Block.Kind { block.kind }
    /// The Host has at most one answer that allows more than this once, and says all of them plainly.
    private var plain: Bool { chat.allowed != nil }
    private var more: WorkspaceClient.Block.AllowsMore? { plain ? block.allowsMore(ui) : nil }
    private var spaces: SpaceRead? { SpaceRead(kind, ui: ui) }
    private var watch: Bool { ["List page watches", "Create a page watch", "Update a page watch", "Delete a page watch"].contains(kind.title ?? "") }
    private var recurring: Bool { kind.title == "Allow this background task?" }

    var body: some View {
        let command = block.commandWords(ui), message = block.messageWords(ui)
        VStack(alignment: .leading, spacing: 12) {
            head(detail: command == nil && message == nil ? kind.detail : nil)
            if let command { lines(command) }
            else if let message { lines(message) }
            else if recurring, let text = kind.prompt, text.hasPrefix("\"") { WorkspaceTaskScope(description: text).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.task-scope") }
            else {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    switch part {
                    case .words(let text): words(text)
                    case .note(let text): note(text)
                    case .command(let code, let more): self.code(code, more: more)
                    }
                }
            }
            if watch { WatchSummary(kind: kind) }
            else if kind.title == "Publish Feed updates" || kind.title == "Save actionable Ideas" { PublicationSummary(kind: kind) }
            else { ScheduleSummary(kind: kind) }
            answers
            if let still = more?.still { note(still) }
        }
        .cardFrame().accessibilityElement(children: .contain).accessibilityIdentifier("workspace.approval")
        .onChange(of: prompt.id) { _, _ in inspecting = false }
    }

    private func words(_ text: String, _ weight: Font.Weight = .regular, _ color: Color = Theme.text) -> some View {
        Text(page: text).pageText(15, 21, weight).foregroundStyle(color).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }

    private func note(_ text: String) -> some View {
        Text(page: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }

    private var source: String {
        let title = block.permissionText(kind.title ?? "", ui: ui), name = title.isEmpty ? ui["approve"] : title
        guard let dash = name.range(of: " - ") else { return "Ox · \(name)" }
        return name.replacingCharacters(in: dash, with: " · ")
    }

    @ViewBuilder private func head(detail: String?) -> some View {
        let large = watch || block.scopedPermission
        HStack(spacing: 10) {
            CardHead(glyph: "shield") {
                VStack(alignment: .leading, spacing: 0) {
                    Text(page: source).pageText(12, 16, .semibold).foregroundStyle(Theme.workspaceSecondary)
                        .lineLimit(block.scopedPermission ? nil : 1).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.approval-source")
                    if let spaces {
                        (Text(page: ui["spaceReadFilter"] + ": ") + Text(page: spaces.filter).fontWeight(.semibold)).pageText(12, 16)
                            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.space-read-filter")
                    }
                }
            }
            if detail != nil, spaces?.fields.isEmpty != true {
                CardInfo(title: spaces == nil ? ui["viewArguments"] : ui["spaceViewRequest"], id: spaces == nil ? "approval-details" : "space-read-details", size: large ? 44 : 32) { inspecting = true }
            }
        }
        .sheet(isPresented: $inspecting) {
            if let spaces {
                CardDialog(title: ui["spaceRequestDetails"], id: "space-read", accent: session.palette) { SpaceReadFields(request: spaces) }
            } else if let detail {
                CardDialog(title: ui["arguments"], id: "arguments", accent: session.palette) { CardArguments(text: detail) }
            }
        }
    }

    /// What someone opened to read stays open while the chat goes on, and when they come back to it.
    private var open: Bool { session.unfolded.contains("\(prompt.id)") }
    private var unfolded: Binding<Bool> { Binding(get: { open }, set: { if $0 { session.unfolded.insert("\(prompt.id)") } else { session.unfolded.remove("\(prompt.id)") } }) }

    @ViewBuilder private func lines(_ told: WorkspaceClient.Block.CommandWords) -> some View {
        ForEach(Array(told.before.enumerated()), id: \.offset) { _, line in words(line) }
        words(told.does, .semibold).accessibilityIdentifier("workspace.command-does")
        words(told.then, .regular, Theme.workspaceSecondary).padding(.top, -8).accessibilityIdentifier("workspace.command-then")
        CardFold(title: ui["viewCommand"], id: "command-fold", open: unfolded) { CardCode(text: told.command, id: "command-text") }
        ForEach(Array(told.notes.enumerated()), id: \.offset) { _, line in note(line) }
    }

    /// Of a long message, five rows; all of it takes their place.
    @ViewBuilder private func lines(_ told: WorkspaceClient.Block.MessageWords) -> some View {
        ForEach(Array(told.said.enumerated()), id: \.offset) { index, line in
            if index > 0 || told.whole == nil || !open { words(line).lineLimit(told.whole != nil && index == 0 ? 5 : nil) }
        }
        if let whole = told.whole {
            CardFold(title: ui["wholeMessage"], id: "message-fold", open: unfolded) { CardCode(text: whole, id: "message-text") }
        }
    }

    private func code(_ code: String, more: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: code).font(.system(size: 13, design: .monospaced)).cardLines(13, 19.5).textSelection(.enabled)
            if let more { Text(page: more).pageText(12, 16).foregroundStyle(Theme.faint) }
        }
        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 10)
        .background(Theme.raised, in: .corner(12)).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.approval-command")
    }

    /// The Host writes a command into these cards' words as "$ first line", "> the next lines" and "… +N lines", and ends with one sentence of its own. It is
    /// looked for from that last line back, so that nothing before it, a purpose or a name, can pass for the command; not found, the words stay as they are.
    private var parts: [Part] {
        let text = block.asked(kind.prompt ?? prompt.prompt)
        if recurring || kind.title == "Allow one Terminal step?" { return [.words(ui.taskPermissionText(text))] }
        var lines: [String] = [], all = text.components(separatedBy: "\n")[...]
        while let line = all.popFirst() {
            if line == "Ends (UTC):", let end = all.first, let date = try? Date(end, strategy: .iso8601) {
                all.removeFirst()
                lines.append(ui["taskScopeUntil"] + (ui.code == "zh-Hans" ? "：" : ": ") + ui.moment(date.timeIntervalSince1970 * 1_000))
            } else { lines.append(line) }
        }
        func words(_ lines: ArraySlice<String>) -> [Part] { lines.isEmpty || lines.allSatisfy(\.isEmpty) ? [] : [.words(block.permissionText(lines.joined(separator: "\n"), ui: ui))] }
        let last = lines.count - 1
        if kind.options?.contains("Always approve") == true, lines[last].hasPrefix("Always approve covers ") || lines[last].hasPrefix("Always approve lets ") {
            return words(lines[..<last]) + [.note(block.permissionText(lines[last], ui: ui))]
        }
        guard ["Run a command", "Use the internet for a command"].contains(kind.title ?? ""), last >= 1 else { return words(lines[...]) }
        let end = lines[last - 1].wholeMatch(of: #/… \+\d+ lines?/#) == nil ? last : last - 1
        var first = end - 1
        while first >= 0, lines[first].hasPrefix("> ") { first -= 1 }
        guard first >= 0, lines[first].hasPrefix("$ ") else { return words(lines[...]) }
        return words(lines[..<first]) + [.command(lines[first..<end].map { String($0.dropFirst(2)) }.joined(separator: "\n"), more: end < last ? block.permissionText(lines[end], ui: ui) : nil)] + words(lines[last...])
    }

    private func title(_ answer: Approval) -> String {
        let terminal = kind.title == "Allow one Terminal step?"
        if recurring, answer == .approve { return ui["taskGrantAllow"] }
        if !plain, spaces != nil, answer == .always { return ui["spaceReadAlways"] }
        if !plain, spaces != nil || terminal, answer == .approve { return ui["approveOnce"] }
        return answer.label(site: kind.persistentScope == "site", plain: plain, more: more != nil || spaces != nil || terminal, ui: ui)
    }

    @ViewBuilder private var answers: some View {
        let options = prompt.options.enumerated().compactMap { index, option in Approval(rawValue: option).map { (index: index, option: option, answer: $0) } }
        let simple = prompt.options == ["Approve", "Deny"], more = more
        let buttons = ForEach(options, id: \.index) { item in
            let beside = item.answer == .always ? more?.more : nil, title = title(item.answer)
            Button { Task { await session.respond(to: chat, option: item.option, prompt: prompt, review: review) } } label: {
                if let beside {
                    VStack(spacing: 2) {
                        Text(page: title).pageText(14, 20, .medium)
                        PrettyText(text: beside, size: 13, line: 18).foregroundStyle(Theme.replySecondary)
                    }
                    .frame(maxWidth: .infinity)
                } else { Text(page: title).frame(maxWidth: more == nil ? nil : .infinity).fixedSize(horizontal: false, vertical: true) }
            }
            .buttonStyle(CardButtonStyle(primary: [.approve, .once, .attempt].contains(item.answer), roomy: more != nil || watch || block.scopedPermission, least: 72,
                                         radius: beside == nil ? nil : 22, bare: beside != nil, accent: session.palette))
            .accessibilityLabel(title).accessibilityHint(beside ?? "")
            .accessibilityIdentifier(simple ? "workspace.\(item.option.lowercased())" : "workspace.option.\(item.index)")
        }
        if more != nil { VStack(spacing: 8) { buttons }.frame(maxWidth: 440) } else { CardRow { buttons } }
    }
}

/// The round button that shows what a tool was given.
private struct CardInfo: View {
    let title, id: String
    let size: CGFloat
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            GlyphIcon("info", size: 18).foregroundStyle(Theme.workspaceSecondary).frame(width: size, height: size)
                .background { if hovered { Circle().fill(Color.primary.opacity(0.06)) } }.contentShape(Circle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
        .padding(.vertical, -7).padding(.trailing, -8)
    }
}

/// What looking through Spaces is limited to.
struct SpaceRead {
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
        filter = query.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? ui["libraryAllSpaces"]
        var rows: [Field] = []
        if query != nil { rows.append(Field(id: "q", label: ui["spaceReadFilter"], value: filter)) }
        if let raw = args["sort"] as? String, let sort = WorkspaceClient.LibraryFilter.Sort(rawValue: raw) {
            rows.append(Field(id: "sort", label: ui["spaceReadOrder"], value: sort == .name ? ui["librarySortName"] : ui["librarySortModified"]))
        }
        if let number = args["limit"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
           let limit = number as? Int, (1...30).contains(limit) {
            rows.append(Field(id: "limit", label: ui["spaceReadLimit"], value: "\(limit)"))
        }
        if let cursor = args["cursor"] as? String { rows.append(Field(id: "cursor", label: ui["spaceReadCursor"], value: cursor)) }
        guard rows.count == args.count else { return nil }
        fields = rows
    }
}

private struct SpaceReadFields: View {
    let request: SpaceRead

    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 10) {
            ForEach(request.fields) { row in
                GridRow {
                    Text(page: row.label).pageText(14, 20.3, .medium)
                    Text(page: row.value).pageText(14, 20.3).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.space-read-\(row.id)")
                }
            }
        }
        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true).padding(.vertical, 10).padding(.horizontal, 12).background(Theme.raised, in: .corner(12))
    }
}

private struct CardSummary<Content: View>: View {
    let glyph, id: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            GlyphIcon(glyph, size: 18).foregroundStyle(Theme.workspaceSecondary).padding(.top, 2)
            VStack(alignment: .leading, spacing: 2, content: content).fixedSize(horizontal: false, vertical: true)
        }
        .textSelection(.enabled).padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: .corner(12)).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.\(id)")
    }
}

private extension View {
    func summaryTitle() -> some View { pageText(15, 21, .semibold) }
    func summaryLine() -> some View { pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }
}

private struct ScheduleSummary: View {
    private struct Draft: Decodable {
        let name, frequency: String
        let hour, minute, intervalSeconds: Double?
        let fireAt, timeZone, weekday, prompt: String?
    }
    @Environment(\.workspaceStrings) private var ui
    let kind: WorkspaceClient.Block.Kind

    var body: some View {
        if kind.title == "Create a schedule", let draft = kind.detail.flatMap({ try? JSONDecoder().decode(Draft.self, from: Data($0.utf8)) }),
           ["once", "interval", "daily", "weekly"].contains(draft.frequency) {
            CardSummary(glyph: "clock", id: "approval-summary") {
                Text(page: draft.name).summaryTitle()
                Text(page: when(draft)).summaryLine()
                if let prompt = draft.prompt, !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(page: prompt).summaryLine().lineLimit(3).padding(.top, 4)
                }
            }
        }
    }

    private func when(_ draft: Draft) -> String {
        let days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
        return ui.repeats(draft.frequency, seconds: draft.intervalSeconds.map { Int($0) }, hour: draft.hour.map { Int($0) }, minute: draft.minute.map { Int($0) },
                          weekday: draft.weekday.flatMap { days.firstIndex(of: $0.lowercased()) }.map { $0 + 1 }, at: draft.fireAt.flatMap { try? Date($0, strategy: .iso8601) }, zone: draft.timeZone)
    }
}

private struct WatchSummary: View {
    @Environment(\.workspaceStrings) private var ui
    let kind: WorkspaceClient.Block.Kind

    var body: some View {
        if let watch {
            CardSummary(glyph: "globe", id: "watch-approval-summary") {
                Text(page: watch.name).summaryTitle()
                Text(page: watch.url).summaryLine()
                Text(page: "\(ui["watchEveryMinutes", ["count": "\(watch.minutes)"]]) · \(ui[watch.enabled ? "watchEnabled" : "watchPaused"])").summaryLine()
                Text(page: "\(ui["watchSelector"]): \(watch.selector ?? ui["watchWholePage"])").summaryLine().lineLimit(3).padding(.top, 4)
            }
        }
    }

    private var watch: (name: String, url: String, minutes: Int, enabled: Bool, selector: String?)? {
        guard kind.title != "List page watches", let detail = kind.detail, let args = try? JSONSerialization.jsonObject(with: Data(detail.utf8)) as? [String: Any] else { return nil }
        let draft = (args["current"] as? [String: Any] ?? [:]).merging(args) { $1 }
        guard let name = draft["name"] as? String, let url = draft["url"] as? String, let enabled = draft["enabled"] as? NSNumber, CFGetTypeID(enabled) == CFBooleanGetTypeID(),
              let minutes = draft["intervalMinutes"] as? Int, (5...1_440).contains(minutes) else { return nil }
        let selector = draft["selector"] as? String
        return (name, url, minutes, enabled.boolValue, selector?.isEmpty == false ? selector : nil)
    }
}

private struct PublicationSummary: View {
    private struct Batch: Decodable { struct Item: Decodable { let name: String }; let generationId: String?; let items: [Item] }
    @Environment(\.workspaceStrings) private var ui
    let kind: WorkspaceClient.Block.Kind

    var body: some View {
        let ideas = kind.title == "Save actionable Ideas"
        if let batch = kind.detail.flatMap({ try? JSONDecoder().decode(Batch.self, from: Data($0.utf8)) }), batch.items.count <= 10, !ideas || batch.generationId != nil {
            let names = batch.items.map { $0.name.trimmingCharacters(in: .whitespacesAndNewlines) }
            if names.allSatisfy({ !$0.isEmpty }) {
                CardSummary(glyph: ideas ? "bulb" : "feed", id: ideas ? "ideas-proposed" : "feed-proposed") {
                    Text(page: names.isEmpty ? ui[ideas ? "ideasProposedEmpty" : "feedProposedEmpty"] : ui[ideas ? "ideasProposedCount" : "feedProposedCount", ["count": "\(names.count)"]]).summaryTitle()
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(names.prefix(2).enumerated()), id: \.offset) { _, name in
                            CardPoint(text: name, line: 21, indent: 17.5)
                        }
                    }
                    if names.count > 2 { Text(page: ui["feedProposedMore", ["count": "\(names.count - 2)"]]).summaryLine() }
                }
            }
        }
    }
}

private struct ChoiceCard: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let prompt: WorkspaceClient.Chat.Prompt
    let kind: WorkspaceClient.Block.Kind
    let review: WorkspaceClient.Generation.Decision?

    /// What is typed is kept with the question: a card beside the chat is drawn anew as the chat goes on.
    private var typed: Binding<String> {
        Binding(get: { session.typedAnswers[prompt.id] ?? "" }, set: { session.typedAnswers[prompt.id] = String($0.prefix(2_000)) })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(page: ui.host(kind.prompt ?? prompt.prompt)).pageText(15, 21).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.choice-prompt")
            if !prompt.options.isEmpty {
                CardRow {
                    ForEach(Array(prompt.options.enumerated()), id: \.offset) { index, option in
                        Button { answer(option) } label: { Text(page: ui.host(option)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true) }
                            .buttonStyle(CardButtonStyle(roomy: true, least: 72, fills: true)).accessibilityIdentifier("workspace.option.\(index)")
                    }
                }
            }
            if prompt.allowsCustomAnswer {
                HStack(spacing: 8) {
                    CardField(label: ui["customAnswer"], text: typed, prompt: ui["customAnswer"], id: "custom-answer") { answer(typed.wrappedValue) }
                    Button(ui["submit"]) { answer(typed.wrappedValue) }.buttonStyle(CardButtonStyle(primary: true, roomy: true, accent: session.palette)).fixedSize()
                        .accessibilityIdentifier("workspace.send-answer")
                }
            }
        }
        .cardFrame().accessibilityElement(children: .contain).accessibilityIdentifier("workspace.choice")
    }

    private func answer(_ option: String) {
        let words = option.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        Task { await session.respond(to: chat, option: words, prompt: prompt, review: review) }
    }
}

/// A question that was answered, or went by.
struct WorkspaceAnsweredChoice: View {
    @Environment(\.workspaceStrings) private var ui
    let kind: WorkspaceClient.Block.Kind

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(page: ui.host(kind.prompt ?? "")).pageText(15, 21).fixedSize(horizontal: false, vertical: true)
            Text(page: kind.answer.map { ui["answered", ["answer": ui.host($0)]] } ?? ui["notAnswered"]).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .textSelection(.enabled).cardFrame().accessibilityElement(children: .contain).accessibilityIdentifier("workspace.answered-choice")
    }
}

private struct FormCard: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let prompt: String
    let kind: WorkspaceClient.Block.Kind
    @State private var values: [String: String] = [:]
    @State private var missing: String?

    /// A password isn't asked for where it couldn't be sent safely.
    private var blocked: Bool { kind.secure == true && session.client?.secured != true }
    private var fields: [WorkspaceClient.Block.Kind.Field] { blocked ? [] : kind.fields ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            CardHead(glyph: "key", size: 18) {
                Text(page: ui.host(kind.title.flatMap { $0.isEmpty ? nil : $0 } ?? kind.prompt ?? "")).pageText(17, 22, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            if kind.title?.isEmpty == false, let prompt = kind.prompt, !prompt.isEmpty { words(ui.host(prompt)) }
            if blocked { words(ui["secureFormInsecure"]).accessibilityIdentifier("workspace.form-insecure") }
            ForEach(fields) { field in
                let label = ui.host(field.label)
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Text(page: label).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
                        if field.optional == true {
                            Text(page: ui["optional"]).pageText(12, 16, .semibold).padding(.horizontal, 8).frame(height: 20)
                                .background(Color(light: 0xFFA500, dark: 0xF5A030).opacity(0.14), in: Capsule())
                        }
                    }
                    CardField(label: label, text: Binding(get: { values[field.name] ?? "" }, set: { values[field.name] = $0 }), secret: field.secret == true,
                              rows: field.multiline == true ? 4 : nil, id: "form-field.\(field.name)", missing: Binding(get: { missing == field.name }, set: { if !$0 { missing = nil } }), submit: send)
                }
            }
            CardRow {
                if !blocked {
                    Button(kind.submit.map(ui.host) ?? ui["save"], action: send).buttonStyle(CardButtonStyle(primary: true, accent: session.palette))
                        .accessibilityIdentifier("workspace.form-submit")
                }
                Button(ui["cancel"]) { Task { if await session.settle(prompt, .init(promptId: prompt, cancel: true)) { values = [:] } } }
                    .buttonStyle(CardButtonStyle()).accessibilityIdentifier("workspace.form-cancel")
            }
        }
        .cardFrame().accessibilityElement(children: .contain).accessibilityIdentifier("workspace.form")
        .onDisappear { values = [:] }
    }

    private func words(_ text: String) -> some View {
        Text(page: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }

    private func send() {
        guard !blocked else { return }
        missing = fields.first { $0.optional != true && values[$0.name]?.isEmpty != false }?.name
        guard missing == nil else { return }
        let sent = Dictionary(fields.map { ($0.name, values[$0.name] ?? "") }) { $1 }
        Task { if await session.settle(prompt, .init(promptId: prompt, values: sent)) { values = [:] } }
    }
}

/// Decision 0307: a card of work beside the chat, under the name of its task. The chat goes on meanwhile.
struct WorkspaceBesideCard: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let card: WorkspaceClient.Chat.Beside

    var body: some View {
        let title = ui["besideTask", ["name": card.name]]
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                GlyphIcon("clock", size: 14)
                Text(page: title).pageText(13, 18, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            .foregroundStyle(Theme.workspaceSecondary)
            WorkspaceDecisionCard(session: session, chat: chat, prompt: card.prompt, block: card.block)
        }
        .padding(.top, 4).padding(.bottom, 12)
        .accessibilityElement(children: .contain).accessibilityLabel(title).accessibilityIdentifier("workspace.beside-card")
    }
}

extension WorkspaceStrings {
    /// How often something repeats, as the page writes it.
    func repeats(_ kind: String, seconds: Int? = nil, hour: Int? = nil, minute: Int? = nil, weekday: Int? = nil, at: Date? = nil, zone: String? = nil) -> String {
        func clock() -> String {
            guard let hour else { return "" }
            let time = Date(timeIntervalSince1970: TimeInterval((hour * 60 + (minute ?? 0)) * 60)).formatted(Date.FormatStyle(locale: formatLocale, timeZone: .gmt).hour().minute()).shortHour
            return zone == nil || zone == TimeZone.current.identifier ? time : "\(time) (\(zone ?? ""))"
        }
        let ui = self
        switch kind {
        case "once": return ui["once", ["time": at.map(moment(ahead:)) ?? ""]]
        case "interval":
            let seconds = seconds ?? 0
            if seconds == 86_400 { return ui["everyDay"] }
            let unit = [86_400, 3_600, 60].first { seconds % $0 == 0 } ?? 1
            return ui[unit == 86_400 ? "everyDays" : unit == 3_600 ? "everyHours" : unit == 60 ? "everyMinutes" : "everySeconds", ["count": "\(seconds / unit)"]]
        case "daily": return ui["dailyAt", ["time": clock()]]
        case "weekly":
            var calendar = Calendar(identifier: .gregorian)
            calendar.locale = formatLocale
            return ui["weeklyAt", ["days": weekday.flatMap { (1...7).contains($0) ? calendar.shortWeekdaySymbols[$0 - 1] : nil } ?? "", "time": clock()]]
        default: return kind
        }
    }

    /// A time to come: its weekday this week, else its date.
    func moment(ahead date: Date) -> String {
        let now = Date(), style = Date.FormatStyle(locale: formatLocale)
        if date <= now { return when(date) }
        if date.timeIntervalSince(now) < 6 * 86_400 { return date.formatted(style.weekday(.abbreviated).hour().minute()).replacingOccurrences(of: "\u{202F}", with: " ") }
        let dated = style.month(.abbreviated).day().hour().minute()
        return date.formatted(Calendar.current.isDate(date, equalTo: now, toGranularity: .year) ? dated : dated.year()).shortHour
    }
}

extension String {
    /// The page writes 9:05 where the system writes 09:05, and has a whole space before AM.
    var shortHour: String { replacingOccurrences(of: "(^|[^0-9:])0([0-9]:[0-9]{2})", with: "$1$2", options: .regularExpression).replacingOccurrences(of: "\u{202F}", with: " ") }
}

extension WorkspaceSession {
    /// Sends what a card asked for. The card stays as it was if the Host didn't take it.
    func settle(_ prompt: String, _ reply: WorkspaceClient.CardReply) async -> Bool {
        guard current, let client, let id = chatID, chat?.summary.id == id, !sending, answering == nil else { return false }
        answering = prompt
        defer { answering = nil; readAgain() }
        do {
            try await client.settle(reply, in: id)
            return true
        } catch {
            fault(error, from: client)
            return false
        }
    }

    /// A file that nothing here can show goes where downloads go.
    func keep(_ path: String) async {
        guard current, let client else { return }
        do {
            let data = try await client.fileContents(path, limit: 512 * 1_048_576), name = (path as NSString).lastPathComponent
            guard uses(client) else { return }
            #if os(macOS)
            let base = (name as NSString).deletingPathExtension, kind = (name as NSString).pathExtension
            var place = URL.downloadsDirectory.appending(path: name), count = 2
            while FileManager.default.fileExists(atPath: place.path) {
                place = URL.downloadsDirectory.appending(path: "\(base) \(count)" + (kind.isEmpty ? "" : "." + kind))
                count += 1
            }
            try data.write(to: place)
            DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: place.path)
            tell("Downloaded \(place.lastPathComponent)")
            #else
            let folder = FileManager.default.temporaryDirectory.appending(path: "download-\(UUID().uuidString)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let place = folder.appending(path: name)
            try data.write(to: place)
            AppModel.shared.receivedDownload(DownloadedFile(directory: folder, file: place, host: host))
            #endif
        } catch { fault(error, from: client) }
    }

    func answerPhoneCard(_ card: WorkspaceClient.Block.Kind.PhoneCard, _ action: String, in id: Int) async {
        guard current, let client, chatID == id, !sending else { return }
        do {
            try await client.answerPhoneCard(card.entry, in: id, action: action)
            if uses(client), chatID == id { readAgain() }
        } catch { fault(error, from: client) }
    }
}
