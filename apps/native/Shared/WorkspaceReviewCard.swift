import SwiftUI

extension WorkspaceClient.ReviewCard.Picture {
    var file: String { page.split(separator: "/").last.map(String.init) ?? page }

    func detail(_ ui: WorkspaceStrings) -> String {
        let trouble = problems.map { $0 == 1 ? ui("1 problem noted") : ui("\(String($0)) problems noted") }
        return [ui.minute(at), commit, trouble].compactMap { $0 }.joined(separator: " · ")
    }
}

extension WorkspaceStrings {
    func minute(_ milliseconds: Double) -> String {
        let time = Date(timeIntervalSince1970: milliseconds / 1_000).formatted(Date.FormatStyle(locale: formatLocale).hour().minute()).replacing("\u{202F}", with: " ")
        return time.hasPrefix("0") ? String(time.dropFirst()) : time
    }

    func numbers(commits: Int, files: Int, added: Int, deleted: Int) -> String {
        [commits == 1 ? self("1 commit") : self("\(String(commits)) commits"), files == 1 ? self("1 file") : self("\(String(files)) files"), "+\(added) −\(deleted)"].joined(separator: " · ")
    }
}

extension WorkspaceSession {
    func tell(_ words: LocalizedStringResource, failed: Bool = false) {
        notice = words
        Task {
            try? await Task.sleep(for: .seconds(failed ? 8 : 1.8))
            if notice == words { notice = nil }
        }
    }
}

struct WorkspaceReviewCard: View {
    @Environment(\.workspaceStrings) private var ui
    let card: WorkspaceClient.ReviewCard
    let chat: Int
    let session: WorkspaceSession

    private var quiet: Bool { card.quiet == true }
    private var approved: Bool { card.answer?.verdict == .approved }

    private var title: String {
        switch card.outcome {
        case .completed: card.asks ? ui("Ready to review · \(card.name)") : ui("Changes in \(card.name)")
        case .stopped: ui("Stopped · \(card.name)")
        case .failed: ui("Didn’t finish · \(card.name)")
        }
    }

    private var ran: String {
        let count = card.ran.total == 1 ? ui("Ran 1 command") : ui("Ran \(String(card.ran.total)) commands"), failed = String(card.ran.failed)
        guard card.ran.failed > 0 else { return "\(count) · \(ui("all worked"))" }
        return "\(count) · \(card.ran.last?.state == "done" ? ui("\(failed) failed along the way") : ui("\(failed) failed"))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: quiet ? 2 : 4) {
            heading
            if card.commits > 0 { line(ui.numbers(commits: card.commits, files: card.files, added: card.added, deleted: card.deleted), id: "numbers") }
            if card.uncommitted > 0 {
                line(card.uncommitted == 1 ? ui("1 file not committed") : ui("\(String(card.uncommitted)) files not committed"), id: "left").foregroundStyle(Theme.Coding.waiting)
            }
            if !quiet, card.ran.total > 0 {
                commands
                if let last = card.ran.last { self.last(last) }
            }
            if !quiet, let seen = card.seen, !seen.isEmpty { WorkspaceReviewPictures(pictures: seen, entry: card.entry, chat: chat, session: session).padding(.top, 8) }
            Button { session.coding.panel = .changes(.init(entry: card.entry, comments: card.asks)) } label: {
                HStack(spacing: 2) { Text(ui("Review changes")).pageText(14, 20, .semibold); GlyphIcon("chevron", size: 14) }
                    .foregroundStyle(session.palette == .auto ? Color(light: 0x285FBE, dark: 0x82BDFF) : session.palette.fill)
                    .modifier(TouchRow())
            }
            .buttonStyle(WorkspacePress()).padding(.top, 4).accessibilityIdentifier("workspace.review-open.\(card.entry)")
            if let answer = card.answer { answered(answer) }
            else if !quiet { WorkspaceReviewAnswers(card: card, chat: chat, session: session).padding(.top, 10) }
        }
        .padding(.horizontal, 16).padding(.top, quiet ? 10 : 14).padding(.bottom, quiet ? 10 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: .rect(cornerRadius: 20, style: .circular))
        .accessibilityElement(children: .contain).accessibilityLabel(title).accessibilityIdentifier("workspace.review.\(card.entry)")
        .padding(.top, 2).padding(.bottom, 6)
    }

    private var heading: some View {
        HStack(alignment: .top, spacing: 10) {
            GlyphIcon(approved ? "check" : "code", size: 18).foregroundStyle(approved ? Theme.allowed : Theme.workspaceSecondary)
                .frame(width: quiet ? 28 : 32, height: quiet ? 28 : 32)
                .background(approved ? Theme.Coding.addedTint : Theme.Coding.mark, in: .rect(cornerRadius: 10, style: .circular))
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: title).pageText(15, 20, .semibold).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.review-title.\(card.entry)")
                if !quiet, let branch = card.repos.first?.branch {
                    Text(verbatim: branchName(branch)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.review-branch.\(card.entry)")
                }
            }
            .fixedSize(horizontal: false, vertical: true).padding(.top, 1)
        }
    }

    private func branchName(_ branch: WorkspaceClient.ReviewCard.Branch) -> String {
        switch branch {
        case .named(let name): ui(LocalizedStringResource("review.branch", defaultValue: "On \(name)"))
        case .detached: ui("Not on a branch")
        }
    }

    private func line(_ words: String, id: String) -> some View {
        Text(verbatim: words).pageText(14, 20).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.review-\(id).\(card.entry)")
    }

    @ViewBuilder private var commands: some View {
        if session.coding.holds(card.at) {
            Button { session.coding.openCommands(of: card.at, in: session) } label: {
                HStack(spacing: 2) { line(ran, id: "ran-words"); GlyphIcon("chevron", size: 14).foregroundStyle(Theme.workspaceSecondary) }.modifier(TouchRow())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.review-ran.\(card.entry)")
        } else { line(ran, id: "ran") }
    }

    private func last(_ command: WorkspaceClient.ReviewCard.Ran.Last) -> some View {
        let state = switch command.state {
        case "failed": ui("failed (exit \(command.exitCode.map(String.init) ?? "?"))")
        case "stopped": ui(LocalizedStringResource("review.stopped", defaultValue: "stopped"))
        case "timedOut": ui("timed out")
        default: ui("worked")
        }
        return Text(ui("Last: \(command.purpose) · \(state)")).pageText(13, 18).fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(["failed", "timedOut"].contains(command.state) ? Theme.Coding.failed : Theme.workspaceSecondary).accessibilityIdentifier("workspace.review-last.\(card.entry)")
    }

    @ViewBuilder private func answered(_ answer: WorkspaceClient.ReviewCard.Answer) -> some View {
        let time = ui.minute(answer.at)
        Text(answer.verdict == .approved ? ui("Approved · \(time)") : answer.verdict == .changes ? ui("Changes requested · \(time)") : ui("Skipped · \(time)"))
            .pageText(14, 20, .medium).foregroundStyle(approved ? Theme.allowed : Theme.workspaceSecondary).accessibilityIdentifier("workspace.review-answer.\(card.entry)")
        if let comment = answer.comment {
            Text(verbatim: comment).pageText(14, 20).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.raised, in: .rect(cornerRadius: 12, style: .circular)).accessibilityIdentifier("workspace.review-said.\(card.entry)")
        }
        if let count = answer.comments, count > 0 { line(count == 1 ? ui("1 comment on a file was sent") : ui("\(String(count)) comments on files were sent"), id: "sent") }
        if let kept = card.kept {
            Text(ui("Kept on \(kept.main) · \(ui.minute(kept.at))")).pageText(14, 20, .medium).foregroundStyle(Theme.allowed).accessibilityIdentifier("workspace.review-kept.\(card.entry)")
        } else if session.index?.coding.keep == true, card.offersKeep {
            WorkspaceReviewKeep(card: card, chat: chat, session: session).padding(.top, 8)
        }
    }
}

struct TouchRow: ViewModifier {
    func body(content: Content) -> some View {
        content
            #if os(iOS)
            .frame(minHeight: 44)
            #endif
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
}

struct WorkspaceQuietLink: View {
    let title, id: String
    var tint = Theme.workspaceSecondary
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title).pageText(13, 18).foregroundStyle(tint)
                .overlay(alignment: .bottom) { tint.frame(height: 1).offset(y: -1).accessibilityHidden(true) }
                #if os(iOS)
                .frame(minHeight: 44)
                #endif
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier(id)
    }
}

private struct WorkspaceReviewAnswers: View {
    @Environment(\.workspaceStrings) private var ui
    let card: WorkspaceClient.ReviewCard
    let chat: Int
    let session: WorkspaceSession
    @State private var busy = false

    private var writing: WorkspaceCoding.Writing { session.coding.writing[card.entry] ?? .init() }
    private var notes: [WorkspaceClient.ReviewNote] { session.coding.notes.of(card.entry, in: session) }
    private var changes: Bool { writing.purpose == .changes }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let purpose = writing.purpose {
                WorkspaceWritingBox(placeholder: purpose == .changes ? ui("What should change?") : ui("Add a comment (optional)"),
                                    text: Binding(get: { writing.text }, set: { session.coding.writing[card.entry]?.text = $0 }),
                                    rows: 3, least: 72, limit: 4_000, id: "workspace.review-text.\(card.entry)")
                Text(ui("Approve keeps your note on this card. Request changes sends it to the agent.")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.review-text-note.\(card.entry)")
            }
            if !notes.isEmpty {
                Text(notes.count == 1 ? ui("1 comment on a file is ready") : ui("\(String(notes.count)) comments on files are ready")).pageText(14, 20)
                    .accessibilityIdentifier("workspace.review-ready.\(card.entry)")
            }
            WrappingRow(across: 8, down: 8) {
                if !changes { button(ui(LocalizedStringResource("review.approve", defaultValue: "Approve")), "approve", .primary) { send(.approved) } }
                button(changes ? ui("Send to the agent") : ui("Request changes"), "changes", changes ? .primary : .secondary, action: ask)
                if changes { button(ui("Cancel"), "cancel", .secondary, back: .clear) { session.coding.writing[card.entry] = nil } }
                else { button(ui("Skip"), "skip", .secondary, back: .clear) { send(.skipped) } }
            }
            WrappingRow(across: 16, down: 2) {
                if writing.purpose == nil { WorkspaceQuietLink(title: ui("Add a comment"), id: "workspace.review-comment.\(card.entry)") { write(.note) } }
                WorkspaceQuietLink(title: ui("Don’t ask me to review"), id: "workspace.review-stop.\(card.entry)", action: stopAsking)
            }
        }
        .disabled(busy).revealed(when: writing.purpose)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.review-actions.\(card.entry)")
    }

    private func button(_ title: String, _ id: String, _ kind: PageButtonStyle.Kind, back: Color = Theme.raised, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(PageButtonStyle(kind: kind, height: 32, back: back, accent: session.palette)).accessibilityIdentifier("workspace.review-\(id).\(card.entry)")
    }

    private func write(_ purpose: WorkspaceCoding.Writing.Purpose) {
        session.coding.writing[card.entry] = .init(purpose: purpose, text: writing.text)
    }

    private func ask() {
        let nothing = writing.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && notes.isEmpty, opened = writing.purpose != nil
        write(.changes)
        if opened && !nothing { send(.changes) }
    }

    private func send(_ verdict: WorkspaceClient.ReviewCard.Verdict) {
        guard !busy, let client = session.client else { return }
        let comment = verdict == .skipped ? "" : writing.text.trimmingCharacters(in: .whitespacesAndNewlines), sent = verdict == .changes ? notes : []
        attempt(using: client) {
            try await client.answerReview(card.entry, in: chat, verdict, comment: comment, notes: sent)
            if verdict == .changes { session.coding.notes.clear(card.entry, in: session) }
        }
    }

    private func stopAsking() {
        guard !busy, let client = session.client else { return }
        attempt(using: client) {
            try await client.stopReviews()
            try? await client.answerReview(card.entry, in: chat, .skipped)
            session.tell("Done. You can turn this back on in Settings › Permissions › Coding.")
        }
    }

    private func attempt(using client: WorkspaceClient, _ work: @escaping () async throws -> Void) {
        busy = true
        Task {
            defer { busy = false }
            do { try await work() } catch {
                guard session.uses(client) else { return }
                session.accessFailed(error, from: client)
                let refusal = (error as? ComputerAPI.Failure).flatMap { $0.status == 409 ? $0.message.lowercased() : nil } ?? ""
                guard refusal.contains("answered") else {
                    session.tell(refusal.contains("working") ? "The agent is still working. Try again when it has finished." : "That didn’t go through. Try again.", failed: true)
                    return
                }
                session.tell("This was already answered.")
            }
            session.readAgain(chat)
            try? await Task.sleep(for: .seconds(2))
        }
    }
}

private struct WorkspaceReviewKeep: View {
    private enum Step: Equatable { case offered, looking, blocked(String), ready(WorkspaceClient.KeepPlan.Move), moving(WorkspaceClient.KeepPlan.Move) }
    @Environment(\.workspaceStrings) private var ui
    let card: WorkspaceClient.ReviewCard
    let chat: Int
    let session: WorkspaceSession
    @State private var step = Step.offered

    var body: some View {
        Group {
            switch step {
            case .offered: button(ui("Keep on main"), "keep", action: look)
            case .looking: button(ui("Checking…"), "keep") {}.disabled(true)
            case .blocked(let reason):
                panel {
                    Text(Self.why(reason, ui)).pageText(14, 20).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.review-keep-why.\(card.entry)")
                    button(ui("Close"), "keep-close") { step = .offered }
                }
            case .ready(let move), .moving(let move): panel { plan(move) }.disabled(step == .moving(move))
            }
        }
        .revealed(when: step)
    }

    private func button(_ title: String, _ id: String, kind: PageButtonStyle.Kind = .secondary, back: Color = Theme.raised, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(PageButtonStyle(kind: kind, height: 32, back: back, accent: session.palette)).accessibilityIdentifier("workspace.review-\(id).\(card.entry)")
    }

    private func panel<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6, content: content)
            .padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.raised, in: .rect(cornerRadius: 14, style: .circular))
            .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.review-keep-panel.\(card.entry)")
    }

    @ViewBuilder private func plan(_ move: WorkspaceClient.KeepPlan.Move) -> some View {
        let shown = move.commits.prefix(5), more = move.total - shown.count, earlier = move.total - card.commits
        Text(ui("Move \(move.main) to the work on \(move.branch)?")).pageText(15, 20, .semibold).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.review-keep-title.\(card.entry)")
        line(ui.numbers(commits: move.total, files: move.files, added: move.added, deleted: move.deleted))
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(shown.enumerated()), id: \.offset) { _, commit in
                line(commit.subject).padding(.leading, 18).overlay(alignment: .topLeading) {
                    Circle().fill(Theme.text).frame(width: 5, height: 5).padding(.leading, 2).padding(.top, 8).accessibilityHidden(true)
                }
            }
            if more > 0 { line(more == 1 ? ui("and 1 more commit") : ui("and \(String(more)) more commits")).foregroundStyle(Theme.workspaceSecondary) }
        }
        line(ui("\(move.main) goes from \(String(move.from.prefix(7))) to \(String(move.to.prefix(7)))."))
        if earlier > 0 { line(earlier == 1 ? ui("That includes 1 earlier commit already on the branch.") : ui("That includes \(String(earlier)) earlier commits already on the branch.")) }
        if card.uncommitted > 0 { line(ui("Files not committed stay out.")) }
        Text(ui("\(move.branch) stays as it is, and nothing in the folder changes.")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
        WrappingRow(across: 8, down: 8) {
            button(step == .moving(move) ? ui("Keeping…") : ui("Keep on main"), "keep-confirm", kind: .primary) { keep(move) }
            button(ui("Cancel"), "keep-cancel", back: .clear) { step = .offered }
        }
    }

    private func line(_ words: String) -> some View { Text(verbatim: words).pageText(14, 20).fixedSize(horizontal: false, vertical: true) }

    private func look() {
        guard step != .looking, let client = session.client else { return }
        step = .looking
        Task {
            do {
                switch try await client.keepPlan(card.entry, in: chat) {
                case .ready(let move): step = .ready(move)
                case .blocked(let reason): step = .blocked(reason)
                }
            } catch { step = .offered; refused(error, by: client) }
        }
    }

    private func keep(_ move: WorkspaceClient.KeepPlan.Move) {
        guard let client = session.client else { return }
        step = .moving(move)
        Task {
            do {
                try await client.keepReview(card.entry, in: chat, from: move.from)
                session.readAgain(chat)
                try? await Task.sleep(for: .seconds(2))
                step = .ready(move)
            } catch {
                step = .ready(move)
                if (error as? ComputerAPI.Failure)?.code == "keep_changed" {
                    session.tell("\(move.main) changed while you were looking. This is where it stands now.", failed: true)
                    look()
                } else { refused(error, by: client) }
            }
        }
    }

    private func refused(_ error: any Error, by client: WorkspaceClient) {
        guard session.uses(client) else { return }
        session.accessFailed(error, from: client)
        let code = (error as? ComputerAPI.Failure)?.code, reason = code.flatMap { $0.hasPrefix("keep_") ? String($0.dropFirst(5)) : nil }
        if reason == "kept" { session.tell("This was already kept.") }
        else if let reason, Self.reasons.contains(reason) {
            step = .blocked(reason)
            guard reason == "unsure" else { return }
        } else { session.tell("That didn’t go through. Check the card, then try again.", failed: true) }
        session.readAgain(chat)
    }

    private static let reasons: Set = ["several", "no_branch", "on_main", "nothing", "not_repo", "no_main", "branch_gone", "already", "main_moved", "checked_out", "unreadable", "failed", "unsure"]

    private static func why(_ reason: String, _ ui: WorkspaceStrings) -> String {
        switch reason {
        case "several": ui("This review covers more than one project, and Keep works on one at a time.")
        case "no_branch": ui("This work wasn’t on a branch, so there is nothing to keep.")
        case "on_main": ui("This work is already on the main branch.")
        case "nothing": ui("This request didn’t commit anything to keep.")
        case "not_repo": ui("This folder isn’t a project the Host can read right now.")
        case "no_main": ui("This project has no main or master branch to move.")
        case "branch_gone": ui("The branch has changed since this review, so what you approved may not be on it any more. Open Review changes to see where it stands.")
        case "already": ui("The main branch already has this work.")
        case "main_moved": ui("The main branch has moved on since this branch was made, so it can’t just move up. Ask the agent to bring the branch up to date, then keep it.")
        case "checked_out": ui("The main branch is open in this folder, so it’s left alone. Switch the folder to another branch first.")
        case "unreadable": ui("Git didn’t answer in time. Try again.")
        case "failed": ui("Git couldn’t move main. Nothing was changed.")
        case "unsure": ui("Git didn’t answer, so it isn’t known whether main moved. Close this and look at the card again in a moment.")
        default: ui("That didn’t go through. Check the card, then try again.")
        }
    }
}

private struct WorkspaceReviewPictures: View {
    @Environment(\.workspaceStrings) private var ui
    let pictures: [WorkspaceClient.ReviewCard.Picture]
    let entry, chat: Int
    let session: WorkspaceSession

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(ui("Seen working")).pageText(13, 18, .semibold).accessibilityIdentifier("workspace.review-seen.\(entry)")
            Text(ui("Taken on your computer, from the page itself")).pageText(12, 16).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            WrappingRow(across: 10, down: 10) {
                ForEach(Array(pictures.enumerated()), id: \.offset) { number, picture in Thumbnail(picture: picture, number: number, entry: entry, chat: chat, session: session) }
            }
            .padding(.top, 6)
        }
    }

    private struct Thumbnail: View {
        @Environment(\.workspaceStrings) private var ui
        let picture: WorkspaceClient.ReviewCard.Picture
        let number, entry, chat: Int
        let session: WorkspaceSession
        @State private var loaded: Result<CGImage, any Error>?

        var body: some View {
            Group {
                switch loaded {
                case .success(let image): button(image)
                case .failure:
                    VStack(alignment: .leading, spacing: 4) {
                        GlyphIcon("image", size: 18)
                        Text(ui("Can’t show this picture now. It may have changed since it was taken.")).pageText(12, 16).fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundStyle(Theme.workspaceSecondary).padding(11).frame(width: 148, alignment: .leading)
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .circular).strokeBorder(Theme.Coding.line, style: StrokeStyle(lineWidth: 1, dash: [3, 3])) }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(picture.file): \(ui("Can’t show this picture now. It may have changed since it was taken."))").accessibilityIdentifier("workspace.review-picture-gone.\(entry).\(number)")
                case nil: Color.clear.frame(width: 2, height: 128)
                }
            }
            .task(id: "\(entry).\(number).\(picture.at)") {
                guard loaded == nil, let client = session.client else { return }
                do { loaded = .success(try await client.reviewPicture(number, of: entry, in: chat)) }
                catch { if !Task.isCancelled { loaded = .failure(error) } }
            }
        }

        private func button(_ image: CGImage) -> some View {
            let name = "\(ui("Open the picture of \(picture.page)")) · \(picture.detail(ui))", size = CGSize(width: image.width, height: image.height)
            let scale = min(1, 166 / size.width, 126 / size.height)
            return Button { session.coding.panel = .picture(.init(entry: entry, number: number, picture: picture)) } label: {
                Image(decorative: image, scale: 1).resizable().interpolation(.high).frame(width: size.width * scale, height: size.height * scale).padding(1)
                    .background(Theme.raised).clipShape(.rect(cornerRadius: 10, style: .circular))
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .circular).strokeBorder(Theme.Coding.line) }
                    .overlay(alignment: .topTrailing) { if picture.problems ?? 0 > 0 { flag } }
                    .frame(height: 128).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).help(name).accessibilityLabel(name).accessibilityIdentifier("workspace.review-picture.\(entry).\(number)")
        }

        private var flag: some View {
            Text(verbatim: "!").font(.system(size: 12, weight: .bold)).foregroundStyle(Theme.Coding.waiting).frame(width: 20, height: 20)
                .background(Theme.Coding.waitingTint, in: Circle()).overlay { Circle().strokeBorder(Theme.Coding.waiting) }.padding(6).accessibilityHidden(true)
        }
    }
}

struct WorkspaceReviewPicture: View {
    @Environment(\.workspaceStrings) private var ui
    let shown: WorkspaceCoding.Picture
    let session: WorkspaceSession
    @State private var loaded: Result<CGImage, any Error>?

    var body: some View {
        WorkspaceSidePanel(title: shown.picture.file, detail: shown.picture.detail(ui), close: ui("Close the picture"), session: session) {
            switch loaded {
            case .success(let image):
                Image(decorative: image, scale: 1).resizable().interpolation(.high).aspectRatio(contentMode: .fit).frame(maxWidth: CGFloat(image.width)).padding(1)
                    .clipShape(.rect(cornerRadius: 12, style: .circular)).overlay { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Theme.Coding.line) }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement().accessibilityLabel(ui("Open the picture of \(shown.picture.page)")).accessibilityAddTraits(.isImage).accessibilityIdentifier("workspace.picture")
            case .failure:
                Text(ui("Can’t show this picture now. It may have changed since it was taken.")).pageText(15, 21).foregroundStyle(Theme.Coding.secondary)
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.picture-gone")
            case nil: Color.clear.frame(height: 1)
            }
        }
        .task {
            guard let client = session.client, let chat = session.chatID else { return }
            do { loaded = .success(try await client.reviewPicture(shown.number, of: shown.entry, in: chat, full: true)) }
            catch { if !Task.isCancelled { loaded = .failure(error) } }
        }
    }
}
