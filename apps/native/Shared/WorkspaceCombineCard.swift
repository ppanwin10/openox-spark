import SwiftUI

/// Decision 0083: what a computer shows once another device's OpenOx has joined it: what came, what didn't and why, what stayed as it was, and Undo for 7 days.
struct WorkspaceCombineCard: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Card = WorkspaceClient.Block.Kind.CombineCard
    let card: Card
    let session: WorkspaceSession
    @State private var plan: WorkspaceClient.UndoPlan?
    @State private var asking = false

    private var words: CombineWords { CombineWords(ui: ui, machine: ui["connMachineMac"]) }

    var body: some View {
        let title = words.dated(ui["combineTitle", ["device": card.device]], card.at)
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                GlyphIcon(card.deviceKind == "Mac" ? "laptop" : "phone", size: 16).foregroundStyle(card.undone ? Theme.workspaceSecondary : Theme.workspaceAccent)
                Text(page: title).pageText(15, 20, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            if card.undone { line(ui["combineUndoneOn", ["date": words.day(card.undoneAt ?? card.at)]]) }
            else if let away = card.away { self.away(away) }
            else { combined }
        }
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 16, trailing: 16)).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: .corner(20))
        .padding(.top, 2).padding(.bottom, 6).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.combine-card")
        .sheet(item: $plan) { plan in
            CombineUndo(plan: plan, card: card, words: words, session: session)
        }
    }

    private func line(_ text: String) -> some View {
        Text(page: text).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var combined: some View {
        let parts = words.added(card.added), updated = words.updated(card.difference)
        let came = card.agentFrom != nil || card.agentParts?.isEmpty == false
        let added = [parts.isEmpty ? came || card.difference != nil ? nil : ui["combineNothingAdded"] : ui.spaced(ui["combineAdded", ["list": words.joined(parts)]]),
                     card.already > 0 ? words.count(card.already, ui["combineAlreadyOne"], ui["combineAlready"]) : nil].compactMap { $0 }
        if let since = card.difference?.since {
            line(words.sameDay(since, card.at) ? ui.spaced(ui["combineSince", ["when": words.time(since)]]) : ui["combineSince", ["when": words.day(since)]])
        }
        if !added.isEmpty { line(added.joined(separator: words.gap)) }
        if let brought = words.brought(card.difference) { line(ui.spaced(ui["combineBrought", ["messages": brought.messages, "chats": brought.chats]])) }
        if !updated.isEmpty { line(ui.spaced(ui["combineUpdated", ["list": words.joined(updated)]])) }
        ForEach(card.difference?.chats?.branches ?? [], id: \.conversation) { branch in
            HStack(spacing: 12) {
                line(words.titled(ui["combineBranch", ["device": card.device, "kind": card.deviceKind]], ["title": words.chat(branch.title), "branch": branch.branch])).frame(maxWidth: .infinity, alignment: .leading)
                open(branch.conversation, ui["combineOpenChat"])
            }
        }
        ForEach(card.difference?.chats?.back ?? [], id: \.conversation) { chat in line(words.titled(ui["combineBack", ["device": card.device]], ["title": words.chat(chat.title)])) }
        if let name = card.agentFrom { line(ui.spaced(ui["combineAgentFrom", ["name": name, "device": card.device]])) }
        else if let parts = card.agentParts, !parts.isEmpty {
            line(ui.spaced(ui["combineAgentPartsFrom", ["parts": words.joined(parts.map { $0 == "soul" ? "SOUL" : "Identity.md" }), "device": card.device]]))
        }
        review
        section(ui["combineNotMoved"], card.notMoved.compactMap { words.left($0, device: card.device) })
        section(ui["combineKept"], ["agent", "name", "tabs", "model"].filter { card.kept.contains($0) && ($0 != "agent" || card.agent != nil) }.map {
            switch $0 {
            case "agent": ui.spaced(ui["combineKeptAgent", ["name": card.agent ?? ""]])
            case "name": ui["combineKeptName"]
            case "tabs": ui["combineKeptTabs"]
            default: ui["defaultModel"]
            }
        })
        if undoable { CardRow { undo }.padding(.top, 12) }
    }

    /// Decision 0085: the chat from while this computer was away.
    @ViewBuilder private func away(_ away: Card.Away) -> some View {
        let when = ui[away.asleep ? "combineAwayAsleep" : "combineAwayUnreachable", ["machine": words.machine]]
        line(ui.spaced(ui[away.messages == 1 ? "combineAwayMessagesOne" : "combineAwayMessages", ["count": "\(away.messages)", "when": when]]))
        let others = words.added(card.added, chats: false)
        if !others.isEmpty { line(ui.spaced(ui["combineAwayAlso", ["list": words.joined(others)]])) }
        review
        section(ui["combineNotMoved"], card.notMoved.compactMap { words.left($0, device: card.device) })
        if away.conversation != nil || undoable {
            CardRow {
                if let chat = away.conversation { open(chat, ui["combineAwayOpen"]) }
                if undoable { undo }
            }
            .padding(.top, 12)
        }
    }

    @ViewBuilder private var review: some View {
        if card.review > 0 {
            HStack(spacing: 12) {
                Text(page: words.count(card.review, ui["combineReviewOne"], ui["combineReview"])).pageText(15, 21).frame(maxWidth: .infinity, alignment: .leading)
                Button(ui["combineReviewOpen"]) { session.navigate("memory/suggestions") }.buttonStyle(CardButtonStyle(small: true)).accessibilityIdentifier("workspace.combine-review")
            }
            .padding(.top, 8)
        }
    }

    @ViewBuilder private func section(_ heading: String, _ lines: [String]) -> some View {
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text(page: heading).pageText(13, 18, .semibold).padding(.bottom, 2)
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in CardPoint(text: line, line: 20, indent: 18).textSelection(.enabled) }
            }
            .foregroundStyle(Theme.workspaceSecondary).padding(.top, 10)
        }
    }

    private func open(_ chat: Int, _ title: String) -> some View {
        Button(title) { session.select(chat == session.index?.main ? .main : .side(chat)) }.buttonStyle(CardButtonStyle(small: true)).disabled(session.sending).accessibilityIdentifier("workspace.combine-open.\(chat)")
    }

    private var undoable: Bool { card.undoUntil > Date().timeIntervalSince1970 * 1_000 }
    private var undo: some View {
        Button {
            asking = true
            Task {
                defer { asking = false }
                guard let client = session.client else { return }
                do {
                    if let next = try await client.undoPlan(card.import) { plan = next } else { session.readAgain() }
                } catch { session.fault(error, from: client) }
            }
        } label: { Text(page: ui["combineUndoUntil", ["date": words.day(card.undoUntil)]]) }
        .buttonStyle(CardButtonStyle(small: true)).disabled(asking || plan != nil || session.sending).accessibilityIdentifier("workspace.combine-undo")
    }
}

/// The words of a combine, as the page puts them together (apps/linux/web/combine.ts).
struct CombineWords {
    typealias Card = WorkspaceClient.Block.Kind.CombineCard
    let ui: WorkspaceStrings
    /// What this computer is called in them.
    let machine: String

    private var chinese: Bool { ui.code == "zh-Hans" }
    var gap: String { chinese ? "" : " " }
    private func date(_ milliseconds: Double) -> Date { Date(timeIntervalSince1970: milliseconds / 1_000) }
    func day(_ milliseconds: Double) -> String { date(milliseconds).formatted(Date.FormatStyle(locale: ui.formatLocale).month(.abbreviated).day()) }
    func time(_ milliseconds: Double) -> String { date(milliseconds).formatted(Date.FormatStyle(locale: ui.formatLocale).hour().minute()).shortHour }
    func sameDay(_ one: Double, _ other: Double) -> Bool { Calendar.current.isDate(date(one), inSameDayAs: date(other)) }
    func count(_ count: Int, _ one: String, _ many: String) -> String { count == 1 ? one : many.replacingOccurrences(of: "{count}", with: "\(count)") }
    func chat(_ title: String) -> String { title.isEmpty ? ui["museMainChat"] : title }

    func joined(_ parts: [String]) -> String {
        guard let last = parts.last, parts.count > 1 else { return parts.first ?? "" }
        return ui.spaced(parts.dropLast().joined(separator: chinese ? "、" : ", ") + (chinese ? "和" : " and ") + last)
    }

    /// A date or a title keeps its own spacing.
    func dated(_ text: String, _ milliseconds: Double) -> String { titled(text, ["date": day(milliseconds)]) }
    func titled(_ text: String, _ names: [String: String]) -> String {
        names.reduce(ui.spaced(text)) { $0.replacingOccurrences(of: "{\($1.key)}", with: $1.value) }
    }

    func of(_ kind: String, _ number: Int) -> String {
        switch kind {
        case "chats": count(number, ui["combineChatsOne"], ui["combineChats"])
        case "goals": count(number, ui["combineGoalsOne"], ui["combineGoals"])
        case "todos": count(number, ui["combineTodosOne"], ui["combineTodos"])
        case "reminders": count(number, ui["combineRemindersOne"], ui["combineReminders"])
        case "keys": count(number, ui["combineKeysOne"], ui["combineKeys"])
        case "memories": count(number, ui["combineMemoriesOne"], ui["combineMemories"])
        case "suggestions": count(number, ui["combineSuggestionsOne"], ui["combineSuggestions"])
        default: count(number, ui["combineSkillsOne"], ui["combineSkills"])
        }
    }

    /// Reminders are to-dos with a time, so they are counted apart from the others.
    func added(_ added: Card.Added, chats: Bool = true) -> [String] {
        [("chats", chats ? added.chats : 0), ("goals", added.goals), ("todos", added.todos - added.reminders), ("reminders", added.reminders), ("skills", added.skills ?? 0), ("keys", added.keys)]
            .compactMap { $0.1 > 0 ? of($0.0, $0.1) : nil }
    }
    func updated(_ difference: Card.Difference?) -> [String] {
        guard let updated = difference?.updated else { return [] }
        return [("goals", updated.goals), ("todos", updated.todos), ("chats", updated.chats ?? 0), ("skills", updated.skills ?? 0)].compactMap { $0.1 > 0 ? of($0.0, $0.1) : nil }
    }
    func brought(_ difference: Card.Difference?) -> (messages: String, chats: String)? {
        guard let chats = difference?.chats, chats.messages > 0 else { return nil }
        return (count(chats.messages, ui["combineNewMessagesOne"], ui["combineNewMessages"]), of("chats", chats.chats))
    }

    func left(_ item: Card.Left, device: String) -> String? {
        let number = item.count ?? 1
        switch item.reason {
        case "keys": return count(number, ui["combineNotMovedKeysOne"], ui["combineNotMovedKeys"])
        case "signins": return ui["combineNotMovedSignins"]
        case "computerOnly": return ui["combineNotMovedComputerOnly"]
        case "files": return count(number, ui["combineNotMovedFilesOne"], ui["combineNotMovedFiles"])
        case "secrets": return ui["combineNotMovedSecrets"]
        case "reviewFull": return count(number, ui["combineNotMovedFullOne"], ui["combineNotMovedFull"])
        case "chats": return count(number, ui["combineNotMovedChatsOne"], ui["combineNotMovedChats"])
        case "skills": return count(number, ui["combineNotMovedSkillsOne"], ui["combineNotMovedSkills"])
        case "keysFailed": return count(number, ui["combineNotMovedKeysFailedOne"], ui["combineNotMovedKeysFailed"])
        case "memoryLong": return count(number, ui["combineNotMovedLongOne"], ui["combineNotMovedLong"])
        case "goalsFull": return count(number, ui["combineNotMovedGoalsOne"], ui["combineNotMovedGoals"])
        case "todosFull": return count(number, ui["combineNotMovedTodosOne"], ui["combineNotMovedTodos"])
        case "goneHere": return ui.spaced(count(number, ui["combineNotMovedGoneOne"], ui["combineNotMovedGone"]).replacingOccurrences(of: "{device}", with: device))
        case "notesLong": return count(number, ui["combineNotMovedNotesOne"], ui["combineNotMovedNotes"])
        case "skillsInUse": return count(number, ui["combineNotMovedInUseOne"], ui["combineNotMovedInUse"])
        default: return nil
        }
    }

    /// What Undo takes away, and what it brings back as it was.
    func removes(_ plan: WorkspaceClient.UndoPlan) -> (gone: [String], back: [String]) {
        func all(_ kind: String) -> Int { plan.removes.count { $0.kind == kind } }
        let kinds = [("chat", "chats"), ("memory", "memories"), ("suggestion", "suggestions"), ("goal", "goals"), ("todo", "todos"), ("reminder", "reminders"), ("skill", "skills")]
        let changes = [("goalChange", "goals"), ("todoChange", "todos"), ("chatChange", "chats")].compactMap { all($0.0) > 0 ? of($0.1, all($0.0)) : nil }
        var gone = kinds.compactMap { all($0.0) > 0 ? of($0.1, all($0.0)) : nil }
        gone += plan.removes.filter { $0.kind == "messages" }.map { titled(count($0.count ?? 1, ui["combineUndoMessagesOne"], ui["combineUndoMessages"]), ["title": chat($0.title)]) }
        if !changes.isEmpty { gone.append(ui["combineUndoChanges", ["list": joined(changes)]]) }
        if let agent = plan.removes.first(where: { $0.kind == "agent" }) { gone.append(ui["combineUndoAgent", ["name": agent.title]]) }
        if all("name") > 0 { gone.append(ui["combineUndoName"]) }
        if all("soul") > 0 { gone.append(ui["combineUndoSoul"]) }
        if all("description") > 0 { gone.append(ui["combineUndoDescription"]) }
        if all("tabs") > 0 { gone.append(ui["combineUndoTabs"]) }
        if all("model") > 0 { gone.append(ui["combineUndoModel"]) }
        return (gone, plan.removes.filter { $0.kind == "skillSteps" }.map { titled(ui["combineUndoSkillSteps"], ["title": $0.title]) })
    }

    func why(_ reason: String) -> String {
        switch reason {
        case "continued": ui["combineStayContinued"]
        case "continuedHere": ui["combineStayContinuedHere"]
        case "renamed": ui["combineStayRenamed"]
        case "edited": ui["combineStayEdited"]
        case "inUse": ui["combineStayInUse"]
        default: ""
        }
    }
    func named(_ item: WorkspaceClient.UndoPlan.Stays) -> String {
        guard item.title.isEmpty else { return item.title }
        return switch item.kind {
        case "name": ui["combineKeptName"]
        case "tabs": ui["combineKeptTabs"]
        case "model": ui["defaultModel"]
        case "chat": ui["museMainChat"]
        default: ""
        }
    }
}

extension WorkspaceClient {
    nonisolated struct UndoPlan: Decodable, Identifiable, Sendable {
        struct Gone: Decodable, Sendable { let kind, title: String; let count: Int? }
        struct Stays: Decodable, Sendable { let kind, title, reason: String }
        struct Shared: Decodable, Sendable { let kind, title: String; let device: String? }
        let `import`: String
        let removes: [Gone]
        let stays: [Stays]
        let keys: [String]
        let shared: [Shared]?
        var id: String { `import` }
    }

    /// What Undo would do; nil when it is undone already.
    nonisolated func undoPlan(_ id: String) async throws -> UndoPlan? {
        struct Reply: Decodable {
            let plan: UndoPlan?
            private enum Keys: String, CodingKey { case state }
            init(from decoder: any Decoder) throws {
                plan = try decoder.container(keyedBy: Keys.self).decodeIfPresent(String.self, forKey: .state) == nil ? UndoPlan(from: decoder) : nil
            }
        }
        return try await (write("POST", "combine/imports/\(ComputerAPI.segment(id))/undo", [String: Bool]()) as Reply).plan
    }

    /// Undoes it, and says how much stayed: what was changed since, and what is in use.
    nonisolated func undoCombine(_ id: String) async throws -> (changed: Int, inUse: Int) {
        struct Reply: Decodable { struct Kept: Decodable { let reason: String? }; let kept: [Kept]? }
        let kept = try await (write("POST", "combine/imports/\(ComputerAPI.segment(id))/undo", ["confirm": true]) as Reply).kept ?? []
        let inUse = kept.count { $0.reason == "inUse" }
        return (kept.count - inUse, inUse)
    }

    nonisolated func removeKey(_ provider: String) async throws {
        let _: Anything = try await write("DELETE", "settings/providers/\(ComputerAPI.segment(provider))/key", [String: String]())
    }
}

private struct CombineUndo: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    let plan: WorkspaceClient.UndoPlan
    let card: WorkspaceClient.Block.Kind.CombineCard
    let words: CombineWords
    let session: WorkspaceSession
    @State private var names: [String: String] = [:]
    @State private var removed: Set<String> = []
    @State private var busy = false
    @State private var height: CGFloat = 0

    var body: some View {
        VStack(spacing: 0) { question; DialogToasts(session: session, padding: EdgeInsets(top: 16, leading: 0, bottom: 0, trailing: 0)) }
        .padding(24).foregroundStyle(Theme.text).disabled(busy).interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.medium, .large]).presentationBackground(Theme.surface)
        #endif
        .task {
            struct Settings: Decodable { struct Provider: Decodable { let id, name: String }; let providers: [Provider] }
            guard !plan.keys.isEmpty, let client = session.client, let settings: Settings = try? await client.get("settings?native=1") else { return }
            names = Dictionary(settings.providers.map { ($0.id, $0.name) }) { first, _ in first }
        }
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(page: ui["combineUndoTitle"]).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader)
            Text(page: ui.spaced(card.away == nil ? ui["combineUndoBody", ["device": card.device]] : ui["combineUndoAwayBody", ["machine": words.machine]]))
                .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            ScrollView { list.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
                .scrollBounceBehavior(.basedOnSize).frame(height: height == 0 ? nil : min(400, height))
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui["cancel"]) { dismiss() }.buttonStyle(CardButtonStyle()).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.combine-undo-cancel")
                Button(ui["combineUndo"], action: undo).buttonStyle(CardButtonStyle(danger: true)).accessibilityIdentifier("workspace.combine-undo-confirm")
            }
        }
    }

    private var list: some View {
        let (gone, back) = words.removes(plan), inUse = plan.stays.contains { $0.reason == "inUse" }, shared = plan.shared ?? []
        return VStack(alignment: .leading, spacing: 4) {
            if !gone.isEmpty || back.isEmpty {
                heading(ui["combineUndoRemoves"], first: true)
                text(gone.isEmpty ? ui[!shared.isEmpty || inUse ? "combineUndoNone" : "combineUndoNothing"] : sentence(gone))
            }
            if !back.isEmpty { heading(ui["combineUndoRestores"], first: gone.isEmpty); text(sentence(back)) }
            if !plan.stays.isEmpty {
                heading(ui[inUse ? "combineUndoStaysPlain" : "combineUndoStays"])
                ForEach(Array(plan.stays.prefix(6).enumerated()), id: \.offset) { _, item in row(words.named(item)) { why(words.why(item.reason)) } }
                more(plan.stays.count - 6)
            }
            if !shared.isEmpty {
                heading(ui["combineUndoShared"])
                ForEach(Array(shared.prefix(6).enumerated()), id: \.offset) { _, item in row(item.title) { why(item.device ?? "") } }
                more(shared.count - 6)
            }
            if !plan.keys.isEmpty {
                heading(ui["combineUndoKeys"])
                ForEach(plan.keys, id: \.self) { key in
                    row(names[key] ?? key) {
                        if removed.contains(key) { why(ui["combineKeyRemoved"]) } else {
                            Button(ui["combineKeyRemove"]) { remove(key) }.buttonStyle(CardButtonStyle(small: true)).accessibilityIdentifier("workspace.combine-key.\(key)")
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func sentence(_ parts: [String]) -> String { let text = words.joined(parts); return text.prefix(1).uppercased() + text.dropFirst() }
    private func heading(_ text: String, first: Bool = false) -> some View {
        Text(page: text).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.top, first ? 0 : 12)
    }
    private func text(_ text: String) -> some View { Text(page: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }
    private func why(_ text: String) -> some View { Text(page: text).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary) }
    private func row(_ title: String, @ViewBuilder _ end: () -> some View) -> some View {
        HStack(spacing: 12) { Text(page: title).pageText(15, 21).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading); end() }.frame(minHeight: 28)
    }
    @ViewBuilder private func more(_ count: Int) -> some View { if count > 0 { why(ui["combineUndoMore", ["count": "\(count)"]]).frame(minHeight: 28) } }

    private func remove(_ key: String) {
        guard let client = session.client else { return }
        Task { do { try await client.removeKey(key); removed.insert(key) } catch { session.fault(error, from: client) } }
    }

    private func undo() {
        guard let client = session.client, !busy else { return }
        busy = true
        Task {
            defer { busy = false; dismiss() }
            do {
                let (changed, inUse) = try await client.undoCombine(card.import)
                let said = [changed > 0 ? words.count(changed, ui["combineUndoneKeptOne"], ui["combineUndoneKept"]) : ui["combineUndone"],
                            inUse > 0 ? words.count(inUse, ui["combineUndoneInUseOne"], ui["combineUndoneInUse"]) : nil].compactMap { $0 }
                session.tell(words: said.joined(separator: words.gap))
                session.readAgain()
                session.reload += 1
            } catch { session.fault(error, from: client) }
        }
    }
}
