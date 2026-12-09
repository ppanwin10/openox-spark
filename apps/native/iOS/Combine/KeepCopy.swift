// Decision 0083 (part 3b): Keep a copy, when leaving a computer. The computer's package (?copy=1) is read from the computer and taken in by This iPhone's
// core, with Combine's rules turned around: its preview first, then the copy, then Leave goes on. Reminders come as to-dos without going off here (the
// computer keeps its own), what needs a computer stays on it, and keys never come from a computer. As combining does (part 2a), the copy pauses while the
// computer can't be reached and waits a minute for a chat that's still working; one that didn't finish (the app closed) is continued or cancelled next time.
import OSLog
import SwiftUI

@MainActor @Observable
final class KeepCopy {
    /// What the Leave sheet's switch can offer, worked out when it opens.
    enum Offer: Equatable {
        case checking, available(Int64), unreachable, unsupported, phoneOutdated, noPhone, phoneAway
        /// Nothing on the computer to copy: no chats, memory, goals, to-dos or skills.
        case empty
        /// Another computer's copy on This iPhone didn't finish: one at a time.
        case busy(String)
        var isAvailable: Bool { if case .available = self { true } else { false } }
    }
    enum Step: Equatable { case choose, preview, copying, paused(String), unfinished, failed(String) }
    enum Phase: Equatable { case checking, chats, skills, waiting(String), finishing }
    private struct SignedOut: Error {}
    private struct Ended: Error {}

    let host: HostRecord
    var offer = Offer.checking
    var step = Step.choose
    var phase = Phase.checking
    var preview: [String: Any] = [:]
    /// Ten minutes went by on the preview and the computer had changed meanwhile: it's shown again, saying so.
    var changed = false
    /// The agent's question, when both are set up and differ: false keeps this iPhone's.
    var computerAgent = false
    var done = 0
    var total = 0
    var working = false
    var cancelling = false
    @ObservationIgnored private var manifest: [String: Any]?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var current = UUID()

    init(host: HostRecord) { self.host = host }

    private var packagePath: String {
        let name = host.name.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"))
        return "/api/combine/package?name=\(name ?? "")&kind=Mac&copy=1"
    }
    private var deviceHost: String? { (manifest?["device"] as? [String: Any])?["host"] as? String }

    /// The copy's import on This iPhone, noted per computer when it starts, so one that didn't finish is found again even while the computer can't be reached.
    private static let pendingKey = "ox.keepCopy.pending"
    private var pending: String? {
        get { (UserDefaults.standard.dictionary(forKey: Self.pendingKey) as? [String: String])?[host.id.uuidString] }
        set {
            var all = UserDefaults.standard.dictionary(forKey: Self.pendingKey) as? [String: String] ?? [:]
            all[host.id.uuidString] = newValue
            UserDefaults.standard.set(all, forKey: Self.pendingKey)
        }
    }

    /// This iPhone's core: a refusal reads like a computer's.
    private func core(_ method: String, _ path: String, json: Any? = nil, body: Data? = nil, contentType: String? = nil) async throws -> Data {
        let (status, data) = try await PhoneCore.shared.request(method, path, json: json, body: body, contentType: contentType)
        guard (200..<300).contains(status) else {
            let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw ComputerAPI.Failure(status: status, code: answer?["code"] as? String, message: answer?["error"] as? String ?? "HTTP \(status)", reach: nil)
        }
        return data
    }
    private func object(_ data: Data) -> [String: Any] { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:] }

    func check(model: AppModel) async {
        guard let phone = model.store.thisIPhone else { offer = .noPhone; return }
        guard phone.putAway == nil else { offer = .phoneAway; return }
        // A copy from this computer that didn't finish comes first, from the note here, before the computer is asked (it may not answer for a while).
        if pending != nil, (try? await unfinishedImport()) != nil { step = .unfinished }
        do {
            let manifest = try await (await ComputerAPI.of(host)).object("GET", packagePath, timeout: 20)
            self.manifest = manifest
            let items = manifest["items"] as? [[String: Any]] ?? [], chats = items.filter { $0["kind"] as? String == "chat" }
            // Nothing to copy: no items, and an agent left as it came (a name, SOUL or description set up there could come).
            let agentSetUp = (manifest["identity"] as? [String: Any])?["custom"] as? Bool == true
            offer = items.isEmpty && !agentSetUp ? .empty : .available(chats.reduce(Int64(0)) { $0 + (($1["bytes"] as? NSNumber)?.int64Value ?? 0) })
        } catch let failure as ComputerAPI.Failure where failure.status == 404 {
            offer = .unsupported
        } catch {
            offer = .unreachable
        }
        // One found by the computer's Host (its note wasn't saved) is continued or cancelled first too; another computer's holds This iPhone until it is.
        // Not once the person has moved on (Continue on the one found from the note, while the computer was slow to answer).
        guard step == .choose, !working else { return }
        if (try? await unfinishedImport()) != nil { step = .unfinished }
        else if offer.isAvailable, let other = try? await otherCopy() { offer = .busy(other) }
    }

    /// Leaving without the copy: one from this computer that didn't finish can't be finished once the computer has gone from the app, so it goes too
    /// (nothing of it was added).
    func discard() async {
        guard let id = try? await unfinishedImport() else { return }
        _ = try? await core("DELETE", "/api/combine/imports/\(id)")
        pending = nil
        Log.workspace.info("keep a copy dropped on leave host=\(self.host.address, privacy: .public) import=\(id, privacy: .public)")
    }

    /// This iPhone's core works out what the copy brings, from the computer's package as it is now.
    func showPreview() {
        run {
            do {
                try await self.lookAgain()
                self.changed = false
                self.computerAgent = false
                self.step = .preview
            } catch let failure as ComputerAPI.Failure where failure.unreachable {
                self.offer = .unreachable
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_update" {
                self.offer = .phoneOutdated
            }
        }
    }

    private func lookAgain() async throws {
        let manifest = try await (await ComputerAPI.of(host)).object("GET", packagePath, timeout: 30)
        self.manifest = manifest
        preview = object(try await core("POST", "/api/combine/preview", json: ["manifest": manifest]))
    }

    /// What the preview says will happen, to tell whether looking again changed it.
    private var summary: String {
        let shown = preview.filter { ["mode", "add", "review", "tooBig", "already", "run", "agent", "model", "tabs"].contains($0.key) }
        return (try? JSONSerialization.data(withJSONObject: shown, options: [.sortedKeys])).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    /// The copy: the import on This iPhone's core, then each chat and skill from the computer, then the commit with no reminders to send. `then` goes on
    /// with Leave.
    func start(then: @escaping () async -> Void) {
        run {
            let id: String
            do { id = try await self.begin() }
            catch let failure as ComputerAPI.Failure where failure.code == "combine_unfinished" { self.step = .unfinished; return }
            catch let failure as ComputerAPI.Failure where failure.code == "combine_busy" {
                guard let other = try? await self.otherCopy() else { throw failure }
                self.offer = .busy(other)
                self.step = .choose
                return
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_preview" {
                // Ten minutes went by: looked at again. It goes ahead if nothing changed; otherwise the person sees what did.
                let before = self.summary
                try await self.lookAgain()
                guard self.summary == before else { self.changed = true; return }
                id = try await self.begin()
            }
            try await self.send(id)
            await then()
        }
    }

    private func begin() async throws -> String {
        let started = object(try await core("POST", "/api/combine/imports", json: ["preview": preview["preview"] as? String ?? "", "keys": [String](),
                                                                                    "name": computerAgent ? "phone" : "computer"]))
        guard let id = started["import"] as? String else { throw Ended() }
        pending = id
        Log.workspace.info("keep a copy started host=\(self.host.address, privacy: .public) import=\(id, privacy: .public)")
        return id
    }

    /// A copy that didn't finish: only what's missing is sent, then the commit.
    func resume(then: @escaping () async -> Void) {
        run {
            guard let id = try await self.unfinishedImport() else { self.step = .choose; return }
            try await self.send(id)
            await then()
        }
    }

    /// Cancel: what was copied so far goes from This iPhone, and the computer stays in the app.
    func cancel() {
        let previous = task
        previous?.cancel()
        cancelling = true
        run {
            defer { self.cancelling = false }
            await previous?.value
            if let id = try await self.unfinishedImport() {
                _ = try await self.core("DELETE", "/api/combine/imports/\(id)")
                Log.workspace.info("keep a copy cancelled host=\(self.host.address, privacy: .public) import=\(id, privacy: .public)")
            }
            self.pending = nil
            self.phase = .checking
            self.step = .choose
        }
    }

    /// This computer's copy still on its way to This iPhone: from the note, or by the computer's Host when the note wasn't saved (the app closed just as it
    /// started).
    private func unfinishedImport() async throws -> String? {
        var found: [String] = pending.map { [$0] } ?? []
        if let deviceHost, let busy = object(try await core("GET", "/api/combine"))["busy"] as? [String: Any], busy["host"] as? String == deviceHost,
           let id = busy["import"] as? String, !found.contains(id) { found.append(id) }
        for id in found {
            let (status, data) = try await PhoneCore.shared.request("GET", "/api/combine/imports/\(id)")
            switch status == 200 ? object(data)["state"] as? String : nil {
            case "staging", "committing":
                pending = id
                return id
            case "cancelling":
                // A Cancel that stopped halfway: finished now.
                _ = try? await core("DELETE", "/api/combine/imports/\(id)")
            default: break
            }
        }
        pending = nil
        return nil
    }

    /// Another computer's copy still on This iPhone, by that computer's name.
    private func otherCopy() async throws -> String? {
        guard let busy = object(try await core("GET", "/api/combine"))["busy"] as? [String: Any], busy["host"] as? String != deviceHost else { return nil }
        return busy["device"] as? String
    }

    private func send(_ id: String, again: Bool = false) async throws {
        step = .copying
        phase = .checking
        let state = object(try await core("GET", "/api/combine/imports/\(id)"))
        switch state["state"] as? String {
        case "staging":
            let missing = state["missing"] as? [String: Any] ?? [:]
            let chats = missing["chats"] as? [String] ?? [], skills = missing["skills"] as? [String] ?? []
            total = chats.count + skills.count
            done = 0
            var skipChats: [String] = [], skipSkills: [String] = []
            phase = .chats
            for item in chats {
                var sent = false
                if let bytes = try await fromComputer("/api/combine/package/chats/\(ComputerAPI.segment(item))", chat: title(of: item)) {
                    sent = try await toCore("/api/combine/imports/\(id)/chats/\(ComputerAPI.segment(item))", bytes, "application/vnd.ox.conversation+zip")
                }
                if !sent { skipChats.append(item) }
                done += 1
            }
            phase = .skills
            for item in skills {
                var sent = false
                if let bytes = try await fromComputer("/api/combine/package/skills/\(ComputerAPI.segment(String(item.dropFirst("skill:".count))))", chat: nil) {
                    sent = try await toCore("/api/combine/imports/\(id)/skills/\(ComputerAPI.segment(item))", bytes, "application/zip")
                }
                if !sent { skipSkills.append(item) }
                done += 1
            }
            Log.workspace.info("keep a copy sent import=\(id, privacy: .public) chats=\(chats.count - skipChats.count) skills=\(skills.count - skipSkills.count) skipped=\(skipChats.count + skipSkills.count)")
            // One the computer couldn't give (still working after a minute, or gone since) is left out and listed on the card, not a stuck copy.
            if !skipChats.isEmpty || !skipSkills.isEmpty {
                _ = try await core("POST", "/api/combine/imports/\(id)/skip", json: ["chats": skipChats, "skills": skipSkills, "keys": [String]()])
            }
        case "committing", "committed": break
        default:
            pending = nil
            throw Ended()
        }
        try Task.checkCancellation()
        phase = .finishing
        do { _ = try await core("POST", "/api/combine/imports/\(id)/commit", json: ["upcoming": [String]()]) }
        catch let failure as ComputerAPI.Failure where failure.code == "combine_missing" && !again {
            // Something that arrived didn't keep (a damaged package is dropped at the commit): sent once more.
            try await send(id, again: true)
            return
        }
        pending = nil
        Log.workspace.info("keep a copy committed host=\(self.host.address, privacy: .public) import=\(id, privacy: .public)")
    }

    /// From the computer, as combining reads This iPhone: it waits (Paused) while the computer can't be reached, and up to a minute for a chat that's still
    /// working; nil for one it can't give, which is left out.
    private func fromComputer(_ path: String, chat title: String?) async throws -> Data? {
        let before = phase
        defer { phase = before }
        var waits = 0
        while true {
            try Task.checkCancellation()
            do {
                let data = try await (await ComputerAPI.of(host)).request("GET", path, timeout: 120)
                step = .copying
                return data
            } catch let failure as ComputerAPI.Failure where failure.unreachable {
                step = .paused(pauseReason(failure.reach))
                try await Task.sleep(for: .seconds(5))
            } catch let failure as ComputerAPI.Failure where failure.status == 409 && waits < 20 {
                waits += 1
                step = .copying
                phase = .waiting(title ?? "")
                try await Task.sleep(for: .seconds(3))
            } catch let failure as ComputerAPI.Failure where failure.status == 401 || failure.status == 403 {
                throw SignedOut()
            } catch is ComputerAPI.Failure {
                return nil
            }
        }
    }

    /// Into This iPhone's core: false when it refuses the package as damaged, which is then left out like one the computer couldn't give.
    private func toCore(_ path: String, _ bytes: Data, _ type: String) async throws -> Bool {
        do {
            _ = try await core("PUT", path, body: bytes, contentType: type)
            return true
        } catch let failure as ComputerAPI.Failure where failure.status == 400 {
            return false
        }
    }

    private func title(of item: String) -> String? {
        (manifest?["items"] as? [[String: Any]])?.first { $0["kind"] as? String == "chat" && $0["id"] as? String == item }?["title"] as? String
    }

    private func pauseReason(_ code: URLError.Code?) -> String {
        switch ReachProblem(code: code, origin: host.origin).kind {
        case .offline: String(localized: "Paused — this iPhone is offline. It will continue when it's back online.")
        case .tailnet: String(localized: "Paused — turn on Tailscale on this iPhone. It will continue when it's connected.")
        default: String(localized: "Paused — \(host.name) isn't answering (it may be asleep). It will continue when it's back.")
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        let generation = UUID()
        current = generation
        working = true
        task = Task {
            defer { if self.current == generation { self.working = false } }
            do { try await work() }
            catch {
                guard !Task.isCancelled else { return }
                Log.workspace.error("keep a copy stopped host=\(self.host.address, privacy: .public): \(error.localizedDescription, privacy: .public)")
                self.step = .failed(self.reason(error))
            }
        }
    }

    private func reason(_ error: Error) -> String {
        switch error {
        case is SignedOut: String(localized: "\(host.name) no longer lets this iPhone in, so a copy can't be made.")
        case is Ended: String(localized: "The copy had stopped. Start it again.")
        case let failure as ComputerAPI.Failure where failure.unreachable: String(localized: "\(host.name) can't be reached, so a copy can't be made now.")
        default: error.localizedDescription
        }
    }

    var progressLabel: String {
        switch phase {
        case .waiting(let title) where !title.isEmpty: String(localized: "Waiting for “\(title)” to finish on \(host.name)…")
        case .waiting: String(localized: "Waiting for a chat to finish on \(host.name)…")
        case .finishing: String(localized: "Finishing…")
        case .checking: String(localized: "Getting ready…")
        case .chats, .skills: total > 0 ? String(localized: "Copying… \(min(done + 1, total)) of \(total)") : String(localized: "Finishing…")
        }
    }

    var asksAgent: Bool { (preview["agent"] as? [String: Any])?["takes"] as? String == "ask" }

    /// Everything on the computer is on this iPhone already: Leave needs no copy.
    var nothingNew: Bool {
        let add = preview["add"] as? [String: Any] ?? [:], review = preview["review"] as? [String: Any] ?? [:]
        // The agent too: the computer's comes unasked when this iPhone's isn't set up.
        let agent = (preview["agent"] as? [String: Any])?["takes"] as? String ?? "computer"
        return preview["mode"] as? String == "combine" && agent == "computer" && (review["memories"] as? Int ?? 0) == 0
            && ["chats", "goals", "todos", "skills"].allSatisfy { (add[$0] as? Int ?? 0) == 0 }
    }
}

/// The copy's preview, in the Leave sheet: as combining's (part 2a), turned around.
struct KeepCopyPreview: View {
    @Bindable var copy: KeepCopy
    let confirm: () -> Void
    /// Leave without a copy, when nothing would be added.
    let leave: () -> Void

    private var preview: [String: Any] { copy.preview }
    private var move: Bool { preview["mode"] as? String == "move" }
    private var add: [String: Any] { preview["add"] as? [String: Any] ?? [:] }
    private func count(_ section: String, _ key: String) -> Int { (preview[section] as? [String: Any])?[key] as? Int ?? 0 }
    private var name: String { copy.host.name }

    var body: some View {
        Form {
            Section {} header: {
                FormTitle(text: String(localized: "Keep a copy of \(name) on this iPhone")) {
                    if copy.changed {
                        Label(String(localized: "\(name) changed since you looked. This is the copy now."), systemImage: "arrow.clockwise")
                            .font(.callout).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("keep.changed")
                    }
                }
                .accessibilityIdentifier("keep.title")
            }
            Section(String(localized: "Will be added")) {
                let items = add["items"] as? [[String: Any]] ?? []
                Text(addedLine).foregroundStyle(Theme.text).accessibilityIdentifier("keep.added")
                if !items.isEmpty {
                    DisclosureGroup(String(localized: "Show them")) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                            Text(verbatim: itemTitle(item)).font(.subheadline).foregroundStyle(Theme.secondaryText)
                        }
                    }
                    .accessibilityIdentifier("keep.items")
                }
            }
            if count("review", "memories") > 0 {
                let memories = String(localized: "\(count("review", "memories")) memories")
                Section(String(localized: "To review")) { Text(String(localized: "\(memories). You'll choose which to keep in Memory › Suggested changes.")) }
            }
            if count("already", "count") > 0 {
                let items = String(localized: "\(count("already", "count")) items")
                Section(String(localized: "Already here")) { Text(String(localized: "\(items) on this iPhone already.")).accessibilityIdentifier("keep.already") }
            }
            if count("run", "reminders") > 0 {
                let reminders = String(localized: "\(count("run", "reminders")) reminders")
                Section(String(localized: "Reminders")) {
                    Text(String(localized: "\(reminders) won't go off on this iPhone; \(name) keeps its own.")).accessibilityIdentifier("keep.reminders")
                }
            }
            if copy.asksAgent { agentSection }
            settingsSection
            Section(String(localized: "Stays on \(name)")) {
                Text(String(localized: "Scheduled work, connectors, website sign-ins, browser data and shared folders."))
                if let tooBig = (preview["tooBig"] as? [String: Any])?["chats"] as? Int, tooBig > 0 {
                    let chats = String(localized: "\(tooBig) chats")
                    Text(String(localized: "\(chats), whose files would take the copy over 1 GB.")).accessibilityIdentifier("keep.too-big")
                }
                Text(String(localized: "Its model keys. This iPhone uses its own."))
            }
            Section(String(localized: "Never moves")) { Text(String(localized: "Passwords, codes, card details and passkeys.")) }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CombineActions {
                Button(copy.nothingNew ? String(localized: "Leave") : String(localized: "Keep a copy and leave")) { copy.nothingNew ? leave() : confirm() }
                    .buttonStyle(PillButtonStyle()).disabled(copy.working).accessibilityIdentifier("keep.start")
                Button(String(localized: "Back")) { copy.step = .choose }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(copy.working).accessibilityIdentifier("keep.back")
            }
        }
    }

    /// Counted as the card counts them: a to-do whose reminder stays with the computer comes as a to-do.
    private var addedLine: String {
        var parts: [String] = []
        if let chats = add["chats"] as? Int, chats > 0 { parts.append(String(localized: "\(chats) chats")) }
        if let goals = add["goals"] as? Int, goals > 0 { parts.append(String(localized: "\(goals) goals")) }
        if let todos = add["todos"] as? Int, todos > 0 { parts.append(String(localized: "\(todos) to-dos")) }
        if let skills = add["skills"] as? Int, skills > 0 { parts.append(String(localized: "\(skills) skills")) }
        return parts.isEmpty ? String(localized: "Nothing new: this iPhone has it all already.") : CombinePreviewView.list(parts)
    }

    private func itemTitle(_ item: [String: Any]) -> String {
        let title = (item["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Untitled")
        if item["mainChat"] as? Bool == true { return move ? String(localized: "Main chat") : String(localized: "Main chat (from \(name))") }
        if let renamed = item["as"] as? String { return String(localized: "\(title), as \(renamed)") }
        return title
    }

    @ViewBuilder private var agentSection: some View {
        let agent = preview["agent"] as? [String: Any] ?? [:]
        let theirs = (agent["device"] as? [String: Any])?["name"] as? String ?? "", mine = (agent["computer"] as? [String: Any])?["name"] as? String ?? ""
        Section {
            Text(preview["name"] is [String: Any]
                 ? String(localized: "This iPhone's agent is \(mine); \(name)'s is \(theirs). Which should this iPhone keep?")
                 : String(localized: "Your agent \(mine) is set up differently on this iPhone and on \(name) (its SOUL or Identity.md). Which should this iPhone keep?"))
            Picker(String(localized: "Your agent"), selection: $copy.computerAgent) {
                Text(String(localized: "Keep this iPhone's")).tag(false)
                Text(String(localized: "Use \(name)'s")).tag(true)
            }
            .pickerStyle(.inline)
            .labelsHidden()
            .accessibilityIdentifier("keep.agent")
        } footer: {
            Text(String(localized: "What's set for it on \(name) comes with it; nothing on this iPhone is cleared."))
        }
    }

    @ViewBuilder private var settingsSection: some View {
        let tabs = preview["tabs"] as? [String: Any] ?? [:], model = preview["model"] as? [String: Any]
        let lines = [move && tabs["moves"] as? Bool == true ? String(localized: "\(name)'s Tabs come too.") : nil,
                     !move && tabs["differ"] as? Bool == true ? String(localized: "This iPhone's Tabs stay.") : nil,
                     model.map { model in
                         let id = model["modelId"] as? String ?? ""
                         return model["key"] as? String == "here" ? String(localized: "\(name)'s default model, \(id), comes too.")
                             : String(localized: "\(name)'s default model, \(id), needs a key this iPhone doesn't have, so this iPhone keeps its own.")
                     }].compactMap { $0 }
        if !lines.isEmpty { Section(String(localized: "Settings")) { ForEach(lines, id: \.self) { Text($0) } } }
    }
}

/// The copy at work, its pauses, and Cancel (not once it's finishing).
struct KeepCopyProgress: View {
    let copy: KeepCopy

    var body: some View {
        VStack(spacing: 18) {
            Text(String(localized: "Keeping a copy of \(copy.host.name)…"))
                .font(.title3.weight(.bold)).foregroundStyle(Theme.text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            if case .paused(let reason) = copy.step {
                Image(systemName: "pause.circle").font(.system(size: 40)).foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
                Text(reason).multilineTextAlignment(.center).foregroundStyle(Theme.text).accessibilityIdentifier("keep.paused")
            } else {
                ProgressView(value: Double(copy.done), total: Double(max(copy.total, 1))).padding(.horizontal, 12)
                Text(copy.progressLabel).multilineTextAlignment(.center).foregroundStyle(Theme.text).accessibilityIdentifier("keep.progress")
            }
            Spacer()
            if copy.phase != .finishing {
                Button(String(localized: "Cancel")) { copy.cancel() }.buttonStyle(PillButtonStyle(kind: .secondary)).disabled(copy.cancelling)
                    .accessibilityIdentifier("keep.cancel")
            }
        }
        .padding(Theme.edge)
        .padding(.top, 24)
    }
}
