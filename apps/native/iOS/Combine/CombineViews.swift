// Decision 0083 (part 2): the screens of This iPhone joining a computer (0068's 5.3–5.9), one sheet that follows the flow's step.
// Decision 0105 (step 4, 4a-2): merging by difference, the choice and the preview say what's new or changed since this iPhone last combined into the
// computer, Nothing new has a screen of its own, and Done says whose changes went. 4b-2: the preview says how many new messages go into chats there, which
// chats go as a branch there, and which come back.
import SwiftUI

/// Decision 0105 (step 4, 4a-2): when this iPhone last combined into the computer, as the sheet says it: its time if that was today, else its date.
enum CombineWhen {
    static func day(_ date: Date) -> String { date.formatted(.dateTime.month(.abbreviated).day()) }
    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
    static func since(_ date: Date) -> String {
        Calendar.current.isDateInToday(date) ? String(localized: "Since you last combined at \(time(date))") : String(localized: "Since you last combined on \(day(date))")
    }
    static func nothing(since date: Date) -> String {
        Calendar.current.isDateInToday(date) ? String(localized: "Nothing new since you last combined at \(time(date)).")
            : String(localized: "Nothing new since you last combined on \(day(date)).")
    }
    /// What an Undo on the computer took back: when, as "since" says it.
    static func takenBack(_ date: Date) -> String {
        Calendar.current.isDateInToday(date) ? String(localized: "Taken back at \(time(date))") : String(localized: "Taken back on \(day(date))")
    }
    static func done(_ computer: String, since date: Date) -> String {
        Calendar.current.isDateInToday(date) ? String(localized: "Done. \(computer) has this iPhone's changes since \(time(date)) today.")
            : String(localized: "Done. \(computer) has this iPhone's changes since \(day(date)).")
    }
}

struct CombineSheet: View {
    @Bindable var flow: CombineFlow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            content
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if closeInToolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(String(localized: "Close")) { close() }.accessibilityIdentifier("combine.close")
                        }
                    }
                }
        }
        .interactiveDismissDisabled(!closable)
        .alert(String(localized: "Put this iPhone's OpenOx away?"), isPresented: $flow.confirmArchive) {
            Button(String(localized: "Put away"), role: .destructive) { flow.archive() }.accessibilityIdentifier("combine.put-away")
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "It stays on this iPhone, read-only, until you delete it. Its reminders turn off."))
        }
        .onDisappear {
            // Closed without a choice: Not now, which is Keep separate (5.3).
            if [.choice, .move, .preview, .unavailable, .nothing].contains(flow.step), flow.model.store.hosts.first(where: { $0.id == flow.host.id })?.joined == nil {
                flow.model.store.update(flow.host.id) { $0.joined = .separate }
            }
            CombineCenter.shared.dismissed()
        }
    }

    /// The copy can't be closed by a swipe: it has Cancel. Nor can the preview once Combine is pressed (it's starting).
    private var closable: Bool {
        switch flow.step {
        case .copying, .paused, .waiting, .unfinished: false
        case .preview: !flow.working
        default: !flow.working || flow.step == .choice
        }
    }

    /// The failed and stopped screens have their own Close.
    private var closeInToolbar: Bool {
        switch flow.step {
        case .failed, .stopped: false
        default: closable
        }
    }

    private func close() {
        switch flow.step {
        case .choice, .move, .preview, .unavailable: flow.keepSeparate()
        case .useAgain: flow.notNow()
        default: flow.model.sheet = nil
        }
    }

    @ViewBuilder private var content: some View {
        switch flow.step {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("combine.loading")
        case .unavailable:
            page(title: String(localized: "Combining isn't available on \(flow.computerName) yet"),
                 body: String(localized: "You can keep both and switch between them.")) {
                Button(String(localized: "Keep separate")) { flow.keepSeparate() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.separate")
            }
        case .choice: CombineChoiceView(flow: flow)
        case .move: CombineMoveView(flow: flow)
        case .preview: CombinePreviewView(flow: flow)
        case .nothing: CombineNothingView(flow: flow)
        case .copying, .paused, .waiting: CombineProgressView(flow: flow)
        case .unfinished:
            page(title: String(localized: "Combining didn't finish"),
                 body: String(localized: "Continue sends only what's missing. Cancel removes what was sent to \(flow.computerName).")) {
                Button(String(localized: "Continue")) { flow.resume() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.continue")
                Button(String(localized: "Cancel")) { flow.cancel() }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.cancel")
            }
        case .done:
            page(symbol: "checkmark.circle.fill", title: flow.doneSince.map { CombineWhen.done(flow.computerName, since: $0) }
                    ?? String(localized: "Done. \(flow.computerName) now has this iPhone's OpenOx."),
                 body: String(localized: "This iPhone's own copy is kept for 7 days, in Hosts under On this iPhone. You can undo combining on \(flow.computerName) until then.")) {
                Button(String(localized: "Open")) { flow.openComputer() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.open")
            }
        case .useAgain:
            page(title: String(localized: "Use OpenOx on this iPhone again?"),
                 body: String(localized: "Combining was undone on \(flow.computerName). This iPhone's own OpenOx can be used again, kept separate, with its reminders.")) {
                Button(String(localized: "Use it again")) { flow.useAgain() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.use-again")
                Button(String(localized: "Not now")) { flow.notNow() }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.not-now")
            }
        case .orphaned:
            page(title: String(localized: "Combining with \(flow.computerName) didn't finish"),
                 body: String(localized: "\(flow.computerName) isn't in this app any more, so this iPhone can't tell whether it finished. Pair with it again to finish, or turn this iPhone's reminders back on.")) {
                Button(String(localized: "Pair again")) { flow.pairAgain() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.pair-again")
                Button(String(localized: "Turn reminders back on")) { flow.letGo() }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.let-go")
            }
        case .stopped(let reason):
            page(title: String(localized: "Combining stopped"), body: reason) {
                Button(String(localized: "Start again")) { flow.startAgain() }.buttonStyle(PillButtonStyle()).accessibilityIdentifier("combine.start-again")
                Button(String(localized: "Close")) { flow.model.sheet = nil }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.stopped-close")
            }
        case .failed(let reason):
            page(symbol: "exclamationmark.triangle", title: String(localized: "Combining didn't go through"), body: reason) {
                Button(String(localized: "Close")) { flow.model.sheet = nil }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.failed-close")
            }
        }
    }

    private func page<Actions: View>(symbol: String? = nil, title: String, body: String, @ViewBuilder actions: () -> Actions) -> some View {
        ScrollView {
            VStack(spacing: 14) {
                if let symbol { Image(systemName: symbol).font(.system(size: 40)).foregroundStyle(Theme.accent).accessibilityHidden(true) }
                Text(title).font(.title2.weight(.bold)).foregroundStyle(Theme.text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                Text(body).font(.body).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                VStack(spacing: 10) { actions() }.padding(.top, 12)
            }
            .padding(Theme.edge)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }
}

/// 5.3: You already use OpenOx on this iPhone. Both sides' counts, and Combine, Keep separate or Use the computer's only.
struct CombineChoiceView: View {
    @Bindable var flow: CombineFlow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(String(localized: "You already use OpenOx on this iPhone")).font(.title2.weight(.bold)).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                Text(String(localized: "\(flow.computerName) has its own chats and memory too. What should happen?")).foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if let since = flow.since {
                    // Decision 0105 (step 4, 4a-2): combined there before, so only what's new or changed since counts.
                    Text(CombineWhen.since(since)).font(.headline).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("combine.since")
                    CombineCountsView(phone: flow.phone, computer: nil, computerName: flow.computerName)
                } else {
                    CombineCountsView(phone: flow.phone, computer: flow.computer, computerName: flow.computerName)
                }
                Text(String(localized: "Everything on \(flow.computerName) is shared by the devices paired with it.")).font(.footnote).foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(spacing: 10) {
                    option(.combine, title: String(localized: "Combine (recommended)"),
                           detail: String(localized: "Add this iPhone's chats, memory and plans to \(flow.computerName). Nothing is deleted, and you can undo it for 7 days."))
                    option(.separate, title: String(localized: "Keep separate"),
                           detail: String(localized: "Keep both, and switch between This iPhone and \(flow.computerName) in Hosts. Nothing moves."))
                    option(.computerOnly, title: String(localized: "Use the computer's only"),
                           detail: String(localized: "Put this iPhone's OpenOx away. It stays on this iPhone, read-only, until you export or delete it."))
                }
                Button(String(localized: "See what will happen")) { Task { await flow.showPreview() } }
                    .font(.callout.weight(.medium)).foregroundStyle(Theme.accent).frame(minHeight: 44).accessibilityIdentifier("combine.see")
            }
            .padding(Theme.edge)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CombineActions {
                Button(String(localized: "Continue")) { flow.continueChoice() }.buttonStyle(PillButtonStyle()).disabled(flow.working).accessibilityIdentifier("combine.continue")
                Button(String(localized: "Not now")) { flow.keepSeparate() }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.not-now")
            }
        }
    }

    private func option(_ value: CombineFlow.Option, title: String, detail: String) -> some View {
        Button { flow.option = value } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: flow.option == value ? "checkmark.circle.fill" : "circle")
                    .font(.title3).foregroundStyle(flow.option == value ? Theme.accent : Theme.secondaryText)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.headline).foregroundStyle(Theme.text)
                    Text(detail).font(.subheadline).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(flow.option == value ? Theme.accent : .clear, lineWidth: 1.5))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(flow.option == value ? .isSelected : [])
        .accessibilityIdentifier("combine.option.\(value.rawValue)")
    }
}

/// A screen's actions, pinned under its content, so a phone shows them without scrolling.
/** A sheet's title at the top of its Form, as a section's header: in a row, the card's rounded corners cut the first letters of a title that wraps (a long
 computer name). */
struct FormTitle<Below: View>: View {
    let text: String
    @ViewBuilder var below: () -> Below

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.title2.weight(.bold)).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            below()
        }
        .textCase(nil)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Where a first row's title sat: a Form's first section starts about this far down.
        .listRowInsets(EdgeInsets(top: 36, leading: 0, bottom: 4, trailing: 0))
    }
}

extension FormTitle where Below == EmptyView {
    init(text: String) { self.init(text: text) { EmptyView() } }
}

struct CombineActions<Content: View>: View {
    private let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        VStack(spacing: 10) { content }
            .padding(.horizontal, Theme.edge)
            .padding(.top, 12)
            .padding(.bottom, 8)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
            .background(.background)
            .overlay(alignment: .top) { Rectangle().fill(Theme.outline).frame(height: 0.5) }
    }
}

/// Both sides' counts, in two columns.
struct CombineCountsView: View {
    let phone: CombineCounts
    let computer: CombineCounts?
    let computerName: String

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
            GridRow {
                Text(verbatim: "")
                Text(String(localized: "This iPhone")).font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryText)
                if computer != nil { Text(verbatim: computerName).font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryText).lineLimit(1) }
            }
            row(String(localized: "Chats"), phone.chats, computer?.chats)
            row(String(localized: "Memories"), phone.memories, computer?.memories)
            row(String(localized: "Goals"), phone.goals, computer?.goals)
            row(String(localized: "To-dos"), phone.todos, computer?.todos)
            row(String(localized: "Skills"), phone.skills, computer?.skills)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("combine.counts")
    }

    private func row(_ title: String, _ here: Int, _ there: Int?) -> some View {
        GridRow {
            Text(title).foregroundStyle(Theme.text)
            Text(verbatim: "\(here)").monospacedDigit().foregroundStyle(Theme.text)
            if let there { Text(verbatim: "\(there)").monospacedDigit().foregroundStyle(Theme.text) }
        }
    }
}

/// 5.4: an empty computer. Everything can move, including the agent and Main chat.
struct CombineMoveView: View {
    @Bindable var flow: CombineFlow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text(String(localized: "Move this iPhone's OpenOx to \(flow.computerName)")).font(.title2.weight(.bold)).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                Text(String(localized: "\(flow.computerName) is new, so everything can move: chats, memory, plans and your agent's name. Then it keeps working while you're away."))
                    .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                CombineCountsView(phone: flow.phone, computer: nil, computerName: flow.computerName)
            }
            .padding(Theme.edge)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CombineActions {
                Button(String(localized: "Move")) { Task { await flow.showPreview() } }.buttonStyle(PillButtonStyle()).disabled(flow.working).accessibilityIdentifier("combine.move")
                Button(String(localized: "Keep separate")) { flow.keepSeparate() }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("combine.separate")
            }
        }
    }
}

/// 5.5: what will happen, from the computer's own working-out.
struct CombinePreviewView: View {
    @Bindable var flow: CombineFlow

    private var preview: [String: Any] { flow.preview }
    private var move: Bool { preview["mode"] as? String == "move" }
    private var add: [String: Any] { preview["add"] as? [String: Any] ?? [:] }
    private func count(_ section: String, _ key: String) -> Int { (preview[section] as? [String: Any])?[key] as? Int ?? 0 }

    var body: some View {
        Form {
            Section {} header: {
                FormTitle(text: move ? String(localized: "Moving to \(flow.computerName)") : String(localized: "Combining with \(flow.computerName)")) {
                    if let since = flow.since {
                        Text(CombineWhen.since(since)).font(.subheadline).foregroundStyle(Theme.secondaryText).accessibilityIdentifier("combine.preview.since")
                    }
                }
            }
            // Decision 0105 (step 4, 4a-2): by difference, nothing to add isn't said when something's updated (4b-2: or comes back).
            if !(flow.difference && addedParts.isEmpty && (flow.updating || !flow.comesBack.isEmpty)) {
                Section(String(localized: "Will be added")) {
                    let items = add["items"] as? [[String: Any]] ?? []
                    Text(addedLine).foregroundStyle(Theme.text).accessibilityIdentifier("combine.preview.added")
                    // Decision 0105 (step 4, 4c): a skill changed on both sides since the last combine comes as a copy there.
                    ForEach(Array(flow.skillCopies.enumerated()), id: \.offset) { _, item in
                        let name = item["title"] as? String ?? ""
                        Text(String(localized: "“\(name)” changed on \(flow.computerName) too, so this iPhone's version will be added as “\(item["as"] as? String ?? name)”."))
                            .foregroundStyle(Theme.text).accessibilityIdentifier("combine.preview.skill-copy")
                    }
                    if !items.isEmpty {
                        DisclosureGroup(String(localized: "Show them")) {
                            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                                Text(verbatim: flow.title(item)).font(.subheadline).foregroundStyle(Theme.secondaryText)
                            }
                        }
                        .accessibilityIdentifier("combine.preview.items")
                    }
                }
            }
            if flow.updating {
                // Decision 0105 (step 4, 4a-2): what changed on this iPhone since on what it brought before. 4b-2: the new messages in chats there, and each
                // chat whose part goes as a branch there, as it went on there too.
                Section(String(localized: "Will be updated")) {
                    if flow.newMessages > 0 { Text(messagesLine).foregroundStyle(Theme.text).accessibilityIdentifier("combine.preview.messages") }
                    if !updatedParts.isEmpty { Text(Self.list(updatedParts)).foregroundStyle(Theme.text).accessibilityIdentifier("combine.preview.updated") }
                    ForEach(Array(flow.branches.enumerated()), id: \.offset) { _, item in
                        Text(String(localized: "“\(flow.title(item))” continued on \(flow.computerName) too, so this iPhone's new messages will go in a branch there."))
                            .foregroundStyle(Theme.text).accessibilityIdentifier("combine.preview.branch")
                    }
                    let items = flow.updatedChats + flow.updated
                    if !items.isEmpty {
                        DisclosureGroup(String(localized: "Show them")) {
                            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                                Text(verbatim: flow.title(item)).font(.subheadline).foregroundStyle(Theme.secondaryText)
                            }
                        }
                        .accessibilityIdentifier("combine.preview.updated-items")
                    }
                }
            }
            if !flow.comesBack.isEmpty {
                // Decision 0105 (step 4, 4b-2): a chat deleted on the computer that went on here comes back whole (a goal or to-do stays deleted, below).
                Section {
                    ForEach(Array(flow.comesBack.enumerated()), id: \.offset) { _, item in
                        Text(String(localized: "“\(flow.title(item))”, deleted on \(flow.computerName)")).foregroundStyle(Theme.text)
                            .accessibilityIdentifier("combine.preview.back")
                    }
                } header: {
                    Text(String(localized: "Comes back"))
                } footer: {
                    Text(String(localized: "Continued on this iPhone since, so they come back with all their messages."))
                }
            }
            if !flow.deletedThere.isEmpty {
                Section {
                    ForEach(Array(flow.deletedThere.enumerated()), id: \.offset) { _, item in
                        Text(verbatim: flow.title(item)).foregroundStyle(Theme.text)
                    }
                } header: {
                    Text(String(localized: "Deleted on \(flow.computerName)"))
                } footer: {
                    Text(String(localized: "Changed on this iPhone since, but deleted on \(flow.computerName), so they stay deleted."))
                }
                .accessibilityIdentifier("combine.preview.deleted")
            }
            if count("review", "memories") > 0 {
                let memories = String(localized: "\(count("review", "memories")) memories")
                Section(String(localized: "To review")) {
                    Text(String(localized: "\(memories). You'll choose which to keep in Memory › Suggested changes."))
                }
            }
            // By difference since the last combine, what's unchanged since isn't counted: it's not news (a first or whole combine still says it).
            if count("already", "count") > 0, !(flow.difference && flow.since != nil) {
                let items = String(localized: "\(count("already", "count")) items")
                Section(String(localized: "Already there")) { Text(String(localized: "\(items) on \(flow.computerName) already.")) }
            }
            if count("run", "reminders") > 0 {
                let reminders = String(localized: "\(count("run", "reminders")) reminders")
                Section(String(localized: "Will run on \(flow.computerName)")) {
                    Text(String(localized: "\(reminders), removed from this iPhone so nothing goes off twice."))
                }
            }
            if !flow.keysOffered.isEmpty {
                Section {
                    ForEach(flow.keysOffered.indices, id: \.self) { index in
                        let key = flow.keysOffered[index], provider = key["provider"] as? String ?? "", label = key["label"] as? String ?? provider
                        Toggle(String(localized: "Also copy my \(label) key to \(flow.computerName)"), isOn: Binding(
                            get: { flow.chosenKeys.contains(provider) },
                            set: { if $0 { flow.chosenKeys.insert(provider) } else { flow.chosenKeys.remove(provider) } }))
                            .accessibilityIdentifier("combine.key.\(provider)")
                    }
                } footer: { Text(String(localized: "Sent encrypted, and kept in the computer's secure store.")) }
            }
            if flow.asksAgent { agentSection }
            if !flow.takenBack.isEmpty { CombineTakenBack(flow: flow) }
            settingsSection
            Section(String(localized: "Stays on this iPhone")) {
                Text((preview["stays"] as? [String] ?? []).contains("model")
                     ? String(localized: "The choice of model; the theme, haptics and language.") : String(localized: "The theme, haptics and language."))
            }
            Section(String(localized: "Never moves")) {
                Text(String(localized: "Passwords, codes, card details and passkeys."))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CombineActions {
                Button(move ? String(localized: "Move") : String(localized: "Combine")) { flow.combine() }
                    .buttonStyle(PillButtonStyle()).disabled(flow.working).accessibilityIdentifier("combine.start")
                Button(String(localized: "Back")) { flow.step = flow.computerEmpty ? .move : .choice }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(flow.working).accessibilityIdentifier("combine.back")
            }
        }
    }

    private var addedLine: String { addedParts.isEmpty ? String(localized: "Nothing new: it's all there already.") : Self.list(addedParts) }

    private var addedParts: [String] {
        var parts: [String] = []
        if let chats = add["chats"] as? Int, chats > 0 { parts.append(String(localized: "\(chats) chats")) }
        if let goals = add["goals"] as? Int, goals > 0 { parts.append(String(localized: "\(goals) goals")) }
        // As the computer's card counts them: a to-do with a reminder still to go off is a reminder. Decision 0105 (step 4, 4a-2): by difference, only those of
        // the to-dos it adds (a reminder handed over with a to-do's new time is one of the updated to-dos).
        let reminders = flow.addedReminders, todos = (add["todos"] as? Int ?? 0) - reminders
        if todos > 0 { parts.append(String(localized: "\(todos) to-dos")) }
        if reminders > 0 { parts.append(String(localized: "\(reminders) reminders")) }
        if let skills = add["skills"] as? Int, skills > 0 { parts.append(String(localized: "\(skills) skills")) }
        return parts
    }

    /// Decision 0105 (step 4, 4a-2): "1 goal and 2 to-dos", as the computer's card says what it updated. 4b-2: and the chats with no new messages to add
    /// (only their title, pin, archive or recall changed). 4c: and the skills.
    private var updatedParts: [String] {
        let update = flow.changes?["update"] as? [String: Any] ?? [:], goals = update["goals"] as? Int ?? 0, todos = update["todos"] as? Int ?? 0
        let chats = flow.updatedChats.filter { ($0["messages"] as? Int ?? 0) == 0 }.count, skills = update["skills"] as? Int ?? 0
        var parts: [String] = []
        if goals > 0 { parts.append(String(localized: "\(goals) goals")) }
        if todos > 0 { parts.append(String(localized: "\(todos) to-dos")) }
        if chats > 0 { parts.append(String(localized: "\(chats) chats")) }
        if skills > 0 { parts.append(String(localized: "\(skills) skills")) }
        return parts
    }

    /// Decision 0105 (step 4, 4b-2): "9 new messages in 2 chats", as the computer's card says what it brought; "About …" when some are counted from what a
    /// combine from before brought (the computer counts them exactly as it adds them).
    private var messagesLine: String {
        let messages = String(localized: "\(flow.newMessages) new messages"), chats = String(localized: "\(flow.messageChats) chats")
        return flow.estimated ? String(localized: "About \(messages) in \(chats)", comment: "New messages in chats, some estimated, as in: About 9 new messages in 2 chats")
            : String(localized: "\(messages) in \(chats)", comment: "New messages in chats, as in: 9 new messages in 2 chats")
    }

    /// As the computer's card writes its counts: "1 goal, 2 to-dos and 1 skill", with no serial comma; in Chinese "1 个目标、2 个待办和 1 个技能".
    static func list(_ parts: [String]) -> String {
        guard parts.count > 1, let last = parts.last else { return parts.first ?? "" }
        let head = parts.dropLast().joined(separator: String(localized: ", ", comment: "Between counts in a list, as in: 2 chats, 1 goal and 1 skill"))
        return String(localized: "\(head) and \(last)", comment: "The last of a list of counts, as in: 2 chats, 1 goal and 1 skill")
    }

    @ViewBuilder private var agentSection: some View {
        let device = (agent["device"] as? [String: Any])?["name"] as? String ?? "", computer = (agent["computer"] as? [String: Any])?["name"] as? String ?? ""
        Section {
            Text(agentQuestion(device: device, computer: computer)).accessibilityIdentifier("combine.agent.question")
            Picker(String(localized: "Your agent"), selection: $flow.phoneAgent) {
                Text(String(localized: "Keep \(flow.computerName)'s")).tag(false)
                Text(String(localized: "Use the iPhone's")).tag(true)
            }
            .pickerStyle(.inline)
            .labelsHidden()
            .accessibilityIdentifier("combine.agent")
        } footer: {
            Text(flow.agentChanged ? String(localized: "Only what you changed on this iPhone comes; the rest of your agent on \(flow.computerName) stays as it is.")
                 : String(localized: "What you set for it on your iPhone comes with it; nothing on \(flow.computerName) is cleared."))
        }
    }

    /// The agent's question. Decision 0105 (step 4, 4c): by difference, only about what this iPhone changed since it last combined there: its name alone,
    /// or the parts it changed (its name, SOUL, Identity.md).
    private func agentQuestion(device: String, computer: String) -> String {
        guard flow.agentChanged else {
            return preview["name"] is [String: Any]
                ? String(localized: "Your iPhone's agent is \(device); \(flow.computerName)'s is \(computer). Which should it keep?")
                : String(localized: "Your agent \(device) is set up differently on your iPhone and on \(flow.computerName) (its SOUL or Identity.md). Which should it keep?")
        }
        if flow.agentParts == ["name"] {
            return String(localized: "Since you last combined, you named your agent \(device) on this iPhone; on \(flow.computerName) it's \(computer). Which name should it keep?")
        }
        let parts = flow.agentParts.map { $0 == "name" ? String(localized: "name", comment: "A part of the agent, as in: you changed your agent's name and SOUL") : $0 == "soul" ? "SOUL" : "Identity.md" }
        return String(localized: "Since you last combined, you changed your agent's \(Self.list(parts)) on this iPhone. Which should \(flow.computerName) keep?")
    }

    private var agent: [String: Any] { flow.agent ?? [:] }

    @ViewBuilder private var settingsSection: some View {
        let tabs = preview["tabs"] as? [String: Any] ?? [:], model = preview["model"] as? [String: Any]
        let lines = [move && tabs["moves"] as? Bool == true ? String(localized: "Your Tabs move too.") : nil,
                     !move && tabs["differ"] as? Bool == true ? String(localized: "\(flow.computerName)'s Tabs stay.") : nil,
                     model.map { model in
                         let id = model["modelId"] as? String ?? "", provider = model["provider"] as? String ?? ""
                         return model["key"] as? String == "here" || flow.chosenKeys.contains(provider)
                             ? String(localized: "Your default model, \(id), moves too.") : String(localized: "Copy your \(providerName(provider)) key to move your default model, \(id), too.")
                     }].compactMap { $0 }
        if !lines.isEmpty { Section(String(localized: "Settings")) { ForEach(lines, id: \.self) { Text($0) } } }
    }

    private func providerName(_ id: String) -> String {
        (preview["keys"] as? [[String: Any]] ?? []).first { $0["provider"] as? String == id }?["label"] as? String ?? id
    }
}

/// Decision 0105 (step 4, 4a-2): nothing new since this iPhone last combined into the computer. What an Undo there took back is listed, with Add them again.
struct CombineNothingView: View {
    @Bindable var flow: CombineFlow

    var body: some View {
        Form {
            Section {} header: {
                FormTitle(text: flow.since.map { CombineWhen.nothing(since: $0) } ?? String(localized: "Nothing new: \(flow.computerName) has all of it already.")) {
                    Text(String(localized: "What you add or change on this iPhone goes to \(flow.computerName) the next time you combine."))
                        .font(.subheadline).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                }
            }
            if !flow.takenBack.isEmpty { CombineTakenBack(flow: flow) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CombineActions {
                Button(flow.addAgain ? String(localized: "Combine") : String(localized: "Done")) { flow.nothingDone() }
                    .buttonStyle(PillButtonStyle()).disabled(flow.working).accessibilityIdentifier("combine.nothing-done")
            }
        }
    }
}

/// Decision 0105 (step 4, 4a-2; decision 0117): what an Undo on the computer took back, which stays off it unless the person adds it again (off unless
/// turned on; never by itself).
struct CombineTakenBack: View {
    @Bindable var flow: CombineFlow

    var body: some View {
        Section {
            ForEach(Array(flow.takenBack.enumerated()), id: \.offset) { _, item in
                Text(verbatim: flow.title(item)).foregroundStyle(Theme.text)
            }
            Toggle(String(localized: "Add them again"), isOn: $flow.addAgain).accessibilityIdentifier("combine.add-again")
        } header: {
            Text(flow.takenBackAt.map(CombineWhen.takenBack) ?? String(localized: "Taken back"))
        } footer: {
            Text(String(localized: "Undo on \(flow.computerName) took these back. They stay off it unless you add them again."))
        }
    }
}

/// 5.7: the copy, its pauses, and Cancel.
struct CombineProgressView: View {
    @Bindable var flow: CombineFlow

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            switch flow.step {
            case .paused(let reason):
                Image(systemName: "pause.circle").font(.system(size: 40)).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                Text(reason).multilineTextAlignment(.center).foregroundStyle(Theme.text).accessibilityIdentifier("combine.paused")
            case .waiting:
                ProgressView()
                Text(String(localized: "Waiting for another device to finish combining with \(flow.computerName).")).multilineTextAlignment(.center)
                    .foregroundStyle(Theme.text).accessibilityIdentifier("combine.waiting")
            default:
                ProgressView(value: Double(flow.done), total: Double(max(flow.total, 1))).padding(.horizontal, 12)
                Text(label).multilineTextAlignment(.center).foregroundStyle(Theme.text).accessibilityIdentifier("combine.progress")
            }
            Spacer()
            Button(String(localized: "Cancel")) { flow.cancel() }.buttonStyle(PillButtonStyle(kind: .secondary)).disabled(flow.cancelling)
                .accessibilityIdentifier("combine.cancel")
        }
        .padding(Theme.edge)
        .navigationTitle(String(localized: "Combining…"))
    }

    private var label: String {
        let at = min(flow.phaseDone + 1, flow.phaseTotal)
        switch flow.phase {
        case .chats where flow.phaseTotal > 0: return String(localized: "Combining… chats \(at) of \(flow.phaseTotal)")
        case .skills where flow.phaseTotal > 0: return String(localized: "Combining… skills \(at) of \(flow.phaseTotal)")
        case .keys: return String(localized: "Copying keys…")
        case .finishing: return String(localized: "Finishing…")
        case .checking: return String(localized: "Checking…")
        default: return String(localized: "Getting ready…")
        }
    }
}

/// The Hosts sheet's "On this iPhone": This iPhone put away, the backup or the archive, with Use it again, Export and Delete.
struct PutAwaySection: View {
    @Environment(AppModel.self) private var model
    @State private var deleting = false
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        if let phone = model.store.thisIPhone, let away = phone.putAway {
            Section {
                HStack(spacing: 12) {
                    Image(systemName: "iphone").font(.system(size: 18)).foregroundStyle(Theme.secondaryText).frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(away.kind == .backup ? String(localized: "Backup from before combining") : String(localized: "This iPhone (archived)"))
                            .font(.body.weight(.medium)).foregroundStyle(Theme.text)
                        Text(subtitle(away)).font(.footnote).foregroundStyle(Theme.secondaryText)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("hosts.put-away")
                // Decision 0083 (part 2b): read it as it was; nothing in it changes.
                Button {
                    CombineCenter.shared.openPutAway()
                } label: {
                    HStack {
                        Text(String(localized: "Open"))
                        Spacer()
                        if model.store.selected?.id == phone.id {
                            Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.accent).accessibilityLabel(String(localized: "Current"))
                        }
                    }
                }
                .accessibilityIdentifier("hosts.put-away.open")
                Button(String(localized: "Use it again")) { act { await CombineCenter.shared.useAgain() } }.accessibilityIdentifier("hosts.put-away.use")
                Button(String(localized: "Export")) {
                    act {
                        do { CombineCenter.shared.exported = try await CombineCenter.shared.export(); problem = nil }
                        catch { problem = String(localized: "The export didn't finish. \(error.localizedDescription)") }
                    }
                }
                .accessibilityIdentifier("hosts.put-away.export")
                Button(String(localized: "Delete…"), role: .destructive) { deleting = true }.accessibilityIdentifier("hosts.put-away.delete")
            } header: {
                Text(String(localized: "On this iPhone"))
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if let problem { Text(problem).foregroundStyle(Theme.danger).accessibilityIdentifier("hosts.put-away.problem") }
                    Text(away.kind == .archive ? String(localized: "This iPhone's own OpenOx, archived. Its reminders are off. It's kept until you delete it.")
                         : away.until == nil ? String(localized: "This iPhone's own OpenOx from before it joined a computer. It's kept until you delete it.")
                         : String(localized: "This iPhone's own OpenOx from before it joined a computer. It's deleted after 7 days."))
                }
            }
            .disabled(busy)
            .alert(String(localized: "Delete this iPhone's OpenOx?"), isPresented: $deleting) {
                Button(String(localized: "Delete"), role: .destructive) { act { await CombineCenter.shared.delete() } }.accessibilityIdentifier("hosts.put-away.delete-confirm")
                Button(String(localized: "Cancel"), role: .cancel) {}
            } message: {
                Text(String(localized: "Its chats, memory, files, settings and keys on this iPhone are deleted and can't be brought back. Export first to keep a copy."))
            }
        }
    }

    private func subtitle(_ away: HostRecord.PutAway) -> String {
        if away.kind == .backup, let until = away.until { return String(localized: "Until \(until.formatted(date: .abbreviated, time: .omitted))") }
        return String(localized: "Read-only, with its reminders off")
    }

    private func act(_ work: @escaping () async -> Void) {
        busy = true
        Task { await work(); busy = false }
    }
}
