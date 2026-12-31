import Observation
import SwiftUI

extension WorkspaceClient {
    nonisolated struct Commands: Decodable, Equatable, Sendable {
        enum State: String, Decodable, Sendable { case waiting, queued, running, done, failed, stopped, timedOut }
        struct Command: Decodable, Equatable, Identifiable, Sendable {
            let id, purpose, folder, command, output: String
            let inside: String?
            let state: State
            let startedAt, lastOutputAt, durationMs: Double?
            let exitCode: Int?
            let cut: Bool
            var active: Bool { state == .running || state == .queued }
            var broke: Bool { state == .failed || state == .timedOut }
        }
        struct Approval: Decodable, Equatable, Sendable { let folder, name: String }
        let commands: [Command]
        let running: Bool
        let endedAt: Double?
        let now: Double
        let total: Int?
        let approved: [Approval]?
    }

    nonisolated func commands(in chat: Int) async throws -> Commands { try await get("conversations/\(chat)/commands") }

    nonisolated func endApproval(of folder: String, in chat: Int) async throws {
        struct Reply: Decodable { let ended: Int }
        let _: Reply = try await write("DELETE", "conversations/\(chat)/commands/approval?folder=\(ComputerAPI.segment(folder))", [String: String]())
    }
}

extension WorkspaceClient.Chat {
    nonisolated var reviewedAt: Double? { blocks.compactMap(\.review).last.flatMap { $0.quiet == true ? nil : $0.at } }
}

@Observable
final class WorkspaceCoding {
    struct Review: Equatable { let entry: Int; let comments: Bool }
    struct Picture: Equatable { let entry, number: Int; let picture: WorkspaceClient.ReviewCard.Picture }
    enum Panel: Equatable { case commands, changes(Review?), picture(Picture) }
    struct Writing: Equatable {
        enum Purpose { case note, changes }
        var purpose: Purpose?
        var text = ""
    }

    static let width: CGFloat = 400
    let notes = WorkspaceReviewNotes()
    var writing: [Int: Writing] = [:]
    var panel: Panel?
    fileprivate(set) var beside = false
    private(set) var commands: WorkspaceClient.Commands?
    private(set) var files = 0
    private(set) var states = ""
    private(set) var ahead = 0.0
    private var chat: Int?
    @ObservationIgnored private var refused = false
    @ObservationIgnored private var changesRefused = false
    @ObservationIgnored private var reading = false
    @ObservationIgnored private var again = false

    var room: CGFloat { panel != nil && beside ? Self.width : 0 }
    var count: Int { max(commands?.total ?? 0, commands?.commands.count ?? 0) }

    func holds(_ made: Double) -> Bool { commands?.endedAt.map { made >= $0 } == true }

    func follow(_ id: Int?, in session: WorkspaceSession) {
        if chat != id {
            chat = id
            (commands, files, states, panel, writing) = (nil, 0, "", nil, [:])
            (refused, changesRefused) = (false, false)
        }
        read(in: session)
    }

    func read(in session: WorkspaceSession) {
        guard let chat, let client = session.client, session.index?.coding.runs == true, !refused else { return }
        guard !reading else { again = true; return }
        reading = true
        Task {
            await read(chat, using: client, in: session)
            reading = false
            if again { again = false; read(in: session) }
        }
    }

    private func read(_ id: Int, using client: WorkspaceClient, in session: WorkspaceSession) async {
        do {
            let next = try await client.commands(in: id)
            guard chat == id, session.uses(client) else { return }
            ahead = next.now - Date().timeIntervalSince1970 * 1_000
            commands = next
            let now = next.commands.map { "\($0.id):\($0.state)" }.joined(separator: ",")
            guard session.index?.coding.changes == true, !changesRefused, !next.commands.isEmpty, now != states else { return }
            states = now
            do {
                let changes = try await client.changes(in: id)
                if chat == id { files = changes.count }
            } catch let failure as ComputerAPI.Failure where failure.status == 403 { changesRefused = true } catch {}
        } catch {
            if (error as? ComputerAPI.Failure)?.status == 403 { refused = true }
            session.accessFailed(error, from: client)
        }
    }

    func openCommands(of made: Double, in session: WorkspaceSession) {
        guard let id = chat, let client = session.client else { return }
        Task {
            let ended = (try? await client.commands(in: id))?.endedAt
            guard chat == id else { return }
            if let ended, made >= ended { panel = .commands } else { read(in: session) }
        }
    }

    func askAgain(_ folder: String, in session: WorkspaceSession) {
        guard let id = chat, let client = session.client else { return }
        Task {
            try? await client.endApproval(of: folder, in: id)
            read(in: session)
        }
    }

    func bar(at time: Date, busy: Bool, reviewed: Double?) -> Bar? {
        guard let commands, let latest = commands.commands.last, !refused else { return nil }
        if let reviewed, holds(reviewed) { return nil }
        let now = time.timeIntervalSince1970 * 1_000 + ahead, live = commands.commands.contains { $0.state == .waiting || $0.active }
        guard live || commands.endedAt.map({ now - $0 < 120_000 }) ?? busy else { return nil }
        return Bar(latest: latest, now: now, continuing: latest.broke && commands.endedAt == nil && busy)
    }

    struct Bar { let latest: WorkspaceClient.Commands.Command; let now: Double; let continuing: Bool }
}

extension WorkspaceClient.Commands.Command {
    func word(_ ui: WorkspaceStrings) -> String {
        switch state {
        case .waiting: ui("Waiting for you")
        case .queued: ui("Waiting for a free place")
        case .running: ui(LocalizedStringResource("run.running", defaultValue: "Running"))
        case .done: ui(LocalizedStringResource("run.done", defaultValue: "Done"))
        case .failed: exitCode.map { ui("Failed · exit \(String($0))") } ?? ui("Failed")
        case .stopped: ui("Stopped")
        case .timedOut: ui("Timed out")
        }
    }

    func quiet(at now: Double, _ ui: WorkspaceStrings) -> String? {
        guard state == .running, let heard = lastOutputAt ?? startedAt, now - heard >= 300_000 else { return nil }
        return ui("No output for \(ui.worked(now - heard))")
    }

    func bar(_ bar: WorkspaceCoding.Bar, count: Int, _ ui: WorkspaceStrings) -> String {
        if bar.continuing {
            return state == .timedOut ? ui("Last command timed out") : exitCode.map { ui("Last command failed · exit \(String($0))") } ?? ui("Last command failed")
        }
        let worked = bar.now - (startedAt ?? bar.now)
        let text = quiet(at: bar.now, ui) ?? (state == .running && worked >= 60_000 ? ui("Running · \(ui.worked(worked))") : word(ui))
        return count > 1 ? "\(text) · \(ui("\(String(count)) commands"))" : text
    }

    func took(at now: Double, _ ui: WorkspaceStrings) -> String? {
        guard let time = state == .running ? now - (startedAt ?? now) : durationMs else { return nil }
        return time < 60_000 ? ui("\(String(max(0, Int(time / 1_000)))) s") : ui.worked(time)
    }
}

struct WorkspaceCodingRoom: ViewModifier {
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat
    let top: CGFloat

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .top) { WorkspaceRunBar(session: session, chat: chat).padding(.top, top > 0 ? max(98, top + 2) : 6) }
            .padding(.trailing, session.coding.room)
            .task(id: "\(chat.summary.id).\(chat.busy).\(session.streamRevision)") { session.coding.follow(chat.summary.id, in: session) }
            .onDisappear { session.coding.follow(nil, in: session) }
    }
}

struct WorkspaceRunBar: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    let chat: WorkspaceClient.Chat

    var body: some View {
        if session.coding.commands?.commands.isEmpty == false {
            TimelineView(.periodic(from: .now, by: 1)) { tick in
                if let bar = session.coding.bar(at: tick.date, busy: chat.busy, reviewed: session.index?.coding.reviews == true ? chat.reviewedAt : nil) { card(bar) }
            }
        }
    }

    private func card(_ bar: WorkspaceCoding.Bar) -> some View {
        let latest = bar.latest, files = session.coding.files
        return HStack(spacing: 10) {
            GlyphIcon("code", size: 18).foregroundStyle(Theme.workspaceSecondary).frame(width: 32, height: 32).background(Theme.Coding.mark, in: .rect(cornerRadius: 10, style: .circular))
            VStack(alignment: .leading, spacing: 1) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(ui("Coding · \(latest.folder)")).pageText(14, 19, .medium).accessibilityIdentifier("workspace.run-title")
                    Text(verbatim: latest.bar(bar, count: session.coding.count, ui)).pageText(13, 18).foregroundStyle(tint(bar)).accessibilityIdentifier("workspace.run-state")
                }
                if !latest.purpose.isEmpty { Text(verbatim: latest.purpose).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.run-purpose") }
                if files > 0 {
                    Button { session.coding.panel = .changes(nil) } label: {
                        HStack(spacing: 2) { Text(files == 1 ? ui("Changed 1 file") : ui("Changed \(String(files)) files")).pageText(13, 18); GlyphIcon("chevron", size: 14) }
                            .foregroundStyle(session.palette.fill).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).padding(.top, 2).accessibilityIdentifier("workspace.run-changes")
                }
            }
            .lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 6) {
                if latest.active {
                    Button { Task { await session.respond(to: chat) } } label: { Text(ui("Stop")).foregroundStyle(Theme.Coding.failed) }
                        .buttonStyle(PageButtonStyle(height: 32, back: Theme.danger.opacity(0.12))).disabled(session.sending).accessibilityIdentifier("workspace.run-stop")
                }
                Button(ui("Open")) { session.coding.panel = .commands }.buttonStyle(PageButtonStyle(height: 32)).accessibilityIdentifier("workspace.run-open")
            }
            .fixedSize()
        }
        .padding(1).padding(.leading, 10).padding([.vertical, .trailing], 8).frame(minHeight: 56).frame(maxWidth: 380)
        .background { RoundedRectangle(cornerRadius: 18, style: .circular).fill(Theme.surface).shadow(color: .black.opacity(0.1), radius: 10, y: 6) }
        .overlay { RoundedRectangle(cornerRadius: 18, style: .circular).strokeBorder(Theme.Coding.line).allowsHitTesting(false) }
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.run-bar")
    }

    private func tint(_ bar: WorkspaceCoding.Bar) -> Color {
        if bar.latest.quiet(at: bar.now, ui) != nil { return Theme.Coding.waiting }
        if bar.latest.broke, !bar.continuing { return Theme.Coding.failed }
        return bar.latest.state == .done ? Theme.allowed : Theme.workspaceSecondary
    }
}

struct WorkspaceCommandSheet: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession

    var body: some View {
        let coding = session.coding, commands = coding.commands?.commands ?? [], approved = coding.commands?.approved ?? []
        WorkspaceSidePanel(title: ui("Commands"), changes: coding.files > 0 ? { coding.panel = .changes(nil) } : nil, close: ui("Close commands"), session: session) {
            if !approved.isEmpty {
                VStack(spacing: 8) { ForEach(approved, id: \.folder, content: approval) }.padding(.bottom, 16)
            }
            if coding.count > commands.count {
                Text(ui("Showing the last \(String(commands.count)) of \(String(coding.count)) commands")).pageText(13, 18).foregroundStyle(Theme.Coding.secondary)
                    .fixedSize(horizontal: false, vertical: true).padding(.bottom, 16).accessibilityIdentifier("workspace.runs-last")
            }
            TimelineView(.periodic(from: .now, by: coding.commands?.running == true ? 1 : 3_600)) { tick in
                VStack(alignment: .leading, spacing: 22) {
                    ForEach(commands) { WorkspaceCommandEntry(command: $0, now: tick.date.timeIntervalSince1970 * 1_000 + coding.ahead, session: session) }
                }
            }
        }
        .task {
            while !Task.isCancelled {
                coding.read(in: session)
                repeat { do { try await Task.sleep(for: .seconds(2)) } catch { return } } while coding.commands?.running != true
            }
        }
    }

    private func approval(_ item: WorkspaceClient.Commands.Approval) -> some View {
        HStack(spacing: 12) {
            Text(ui("Commands in \(item.name) are approved for this chat.")).pageText(13, 18).foregroundStyle(Theme.Coding.secondary).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { session.coding.askAgain(item.folder, in: session) } label: { Text(ui("Ask again")).foregroundStyle(Theme.Coding.text) }
                .buttonStyle(PageButtonStyle(height: 32, back: Theme.Coding.raisedOnCode)).fixedSize()
                .accessibilityLabel(ui("Ask again before commands in \(item.name)")).accessibilityIdentifier("workspace.run-ask-again.\(item.folder)")
        }
        .padding(.vertical, 8).padding(.leading, 12).padding(.trailing, 8).background(Theme.Coding.code, in: .rect(cornerRadius: 12, style: .circular))
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.run-approval.\(item.folder)")
    }
}

private struct WorkspaceFollowingOutput<Content: View>: View {
    private final class Place { var frame = CGRect.null }
    let grown: Bool
    let height: CGFloat
    @ViewBuilder let content: () -> Content
    @State private var last = Place()

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                content().id("output").onGeometryChange(for: CGRect.self) { $0.frame(in: .scrollView) } action: { frame in
                    if !last.frame.isNull, frame.height > last.frame.height, last.frame.maxY <= height + 24 { reader.scrollTo("output", anchor: .bottom) }
                    last.frame = frame
                }
            }
            .onAppear { if grown { reader.scrollTo("output", anchor: .bottom) } }
        }
    }
}

private struct WorkspaceCommandEntry: View {
    @Environment(\.workspaceStrings) private var ui
    let command: WorkspaceClient.Commands.Command
    let now: Double
    let session: WorkspaceSession
    @State private var opened: String

    init(command: WorkspaceClient.Commands.Command, now: Double, session: WorkspaceSession) {
        self.command = command
        self.now = now
        self.session = session
        _opened = State(initialValue: command.output)
    }

    private var printed: String {
        if command.output.isEmpty { return command.active || command.state == .waiting ? "" : ui("Nothing printed.") }
        return command.output.hasSuffix("\n") ? String(command.output.dropLast()) : command.output
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !command.purpose.isEmpty {
                Text(verbatim: command.purpose).pageText(16, 22, .semibold).fixedSize(horizontal: false, vertical: true).padding(.bottom, 2).accessibilityAddTraits(.isHeader)
            }
            Text(verbatim: [command.folder, command.inside].compactMap { $0 }.joined(separator: " › ")).pageText(13, 18).foregroundStyle(Theme.Coding.secondary)
                .fixedSize(horizontal: false, vertical: true).padding(.bottom, 8)
            Text(verbatim: command.command).codeText().textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).background(Theme.Coding.code, in: .rect(cornerRadius: 12, style: .circular))
                .accessibilityIdentifier("workspace.run-line.\(command.id)")
            Text(verbatim: [command.word(ui), command.took(at: now, ui), command.quiet(at: now, ui)].compactMap { $0 }.joined(separator: " · ")).pageText(13, 18)
                .foregroundStyle(command.broke ? Theme.Coding.failed : Theme.Coding.secondary).padding(.top, 8).accessibilityIdentifier("workspace.run-state.\(command.id)")
            ViewThatFits(in: .vertical) {
                output
                WorkspaceFollowingOutput(grown: command.output != opened, height: 260) { output }
            }
            .frame(minHeight: 40, maxHeight: 260, alignment: .top).fixedSize(horizontal: false, vertical: true)
            .background(Theme.Coding.code).clipShape(.rect(cornerRadius: 12, style: .circular))
            .accessibilityElement(children: .contain).accessibilityLabel(ui("Output"))
            .overlay(alignment: .topTrailing) {
                if !command.output.isEmpty { WorkspaceCopyButton(text: command.output, label: ui("Copy output"), size: 30, glyph: 16, id: "workspace.run-copy.\(command.id)", session: session).padding(4) }
            }
            .padding(.top, 8)
            if command.cut { Text(ui("Earlier output was cut.")).pageText(12, 16).foregroundStyle(Theme.Coding.secondary).padding(.top, 6).accessibilityIdentifier("workspace.run-cut.\(command.id)") }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.run.\(command.id)")
    }

    private var output: some View {
        Text(verbatim: printed).codeText().foregroundStyle(command.output.isEmpty ? Theme.Coding.secondary : Theme.Coding.text).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true).padding(.vertical, 10).padding(.leading, 12).padding(.trailing, 40).frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("workspace.run-output.\(command.id)")
    }
}

struct WorkspaceCodingPanel: ViewModifier {
    let session: WorkspaceSession
    @Environment(\.accessibilityReduceMotion) private var reduced

    func body(content: Content) -> some View {
        let coding = session.coding, open = coding.panel != nil && coding.beside
        content
            .allowsHitTesting(!open).accessibilityHidden(open)
            .overlay(alignment: .trailing) {
                if open {
                    ZStack(alignment: .trailing) {
                        Button { coding.panel = nil } label: { Color.clear.contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityHidden(true)
                        panel.frame(width: WorkspaceCoding.width).frame(maxHeight: .infinity).background { Theme.Coding.panel.shadow(color: .black.opacity(0.16), radius: 16, x: -8) }
                            .accessibilityAddTraits(.isModal)
                    }
                    .transition(reduced ? .opacity : .offset(x: 24).combined(with: .opacity))
                }
            }
            .animation(.easeOut(duration: 0.2), value: open)
            .onGeometryChange(for: Bool.self) { $0.size.width >= 700 } action: { coding.beside = $0 }
            .sheet(isPresented: Binding(get: { coding.panel != nil && !coding.beside }, set: { if !$0 { coding.panel = nil } })) {
                panel
                    #if os(iOS)
                    .presentationDetents([.large]).presentationDragIndicator(.visible).presentationCornerRadius(22).presentationBackground(Theme.Coding.panel)
                    #else
                    .frame(width: WorkspaceCoding.width, height: 560)
                    #endif
            }
    }

    @ViewBuilder private var panel: some View {
        switch session.coding.panel {
        case .commands: WorkspaceCommandSheet(session: session)
        case .changes(let review): if let chat = session.chatID { WorkspaceChangesSheet(chat: chat, review: review, session: session).id(review?.entry) }
        case .picture(let picture): WorkspaceReviewPicture(shown: picture, session: session)
        case nil: EmptyView()
        }
    }
}
