// Decision 0083 (part 2): This iPhone joining a computer when it has data. The app reads This iPhone's package from its own core and sends it to the
// computer itself (the computer has no way to reach this iPhone): the choice, the preview, the copy with its pauses and Continue after a relaunch, Done,
// and This iPhone put away afterwards (the backup for 7 days, or the archive), with Use it again after Undo on the computer.
// Decision 0105 (step 4, 4a-2; builds with OX_COMBINE_DIFFERENCE): with a computer that takes it, This iPhone merges back by difference: only what changed
// since it last combined there goes ("Since you last combined on …"), nothing new makes no import, and what an Undo there took back is listed, with Add
// them again. 4b-2: with a computer that merges chats by difference too, a chat sends only the part its import asks for (its new messages), one whose
// place the core lost is named so the computer brings it whole next time, and the preview says how many new messages go, which chats go as a branch there
// and which come back. 4c: with a computer that lists the person's skills or the agent, the package names the kinds both merge by difference (`merges`);
// the preview says which skills are updated there, which changed there too (and come as a copy), and asks about the agent only for what changed here.
import Foundation
import Observation
import OSLog
import SwiftUI
import UIKit

/// This iPhone's side: its core, in the app. Decision 0085: or an away space's core (`core`), whose chat goes to its computer once it's back.
enum PhonePackage {
    static var deviceName: String { UIDevice.current.name }
    /// What the computer calls this device. On an iPad the app runs in iPhone compatibility mode, but `model` still says iPad.
    static var deviceKind: String { UIDevice.current.model.hasPrefix("iPad") ? "iPad" : "iPhone" }

    static func call(_ method: String, _ path: String, json: Any? = nil, core: PhoneCore? = nil) async throws -> Data {
        let (status, data) = try await (core ?? PhoneCore.shared).request(method, path, json: json)
        guard (200..<300).contains(status) else {
            let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw ComputerAPI.Failure(status: status, code: answer?["code"] as? String, message: answer?["error"] as? String ?? "HTTP \(status)", reach: nil)
        }
        return data
    }

    /// Decision 0105 (step 4, 4a-2): this build merges by difference, where the computer takes it.
    static var difference: Bool { PhoneCore.combineDifference }
    /// Decision 0105 (step 4, 4c): the kinds this build merges by difference, where the computer does too.
    static let kinds = ["memory", "goals", "todos", "chats", "skills", "identity"]

    /// `difference`: by difference (with the build setting, for a computer that takes it): read right before each preview, as its time is how the computer
    /// tells this iPhone's clock from its own. Decision 0105 (step 4, 4b-2): `chats`, with where each chat is, only for a computer that lists `chats`. 4c:
    /// `merges`, the kinds both merge by difference, only for a computer that lists the person's skills or the agent (one from before 4c refuses it).
    static func manifest(core: PhoneCore? = nil, difference: Bool = false, chats: Bool = false, merges: [String]? = nil) async throws -> [String: Any] {
        let named = difference ? merges.map { "&merges=\($0.joined(separator: ","))" } ?? "" : ""
        let asked = "\(difference ? "&difference=1" : "")\(difference && chats ? "&chats=1" : "")\(named)"
        let data = try await call("GET", "/api/combine/package?name=\(ComputerAPI.segment(deviceName))&kind=\(deviceKind)\(asked)", core: core)
        guard let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw PhoneCoreError.failed("the package") }
        return manifest
    }

    /// Decision 0105 (step 4, 4b-2): `part`, what the import asks of a chat merged by difference: its turns after the entry `after` (from its start
    /// without one) up to the entry `upTo`.
    static func chat(_ item: String, part: [String: Any]? = nil, core: PhoneCore? = nil) async throws -> Data {
        var range = ""
        if let upTo = part?["upTo"] as? Int { range = "?" + ((part?["after"] as? Int).map { "after=\($0)&" } ?? "") + "upTo=\(upTo)" }
        return try await call("GET", "/api/combine/package/chats/\(ComputerAPI.segment(item))\(range)", core: core)
    }
    static func skill(_ name: String, core: PhoneCore? = nil) async throws -> Data {
        try await call("GET", "/api/combine/package/skills/\(ComputerAPI.segment(name))", core: core)
    }

    static func keys(_ providers: [String]) async throws -> [[String: Any]] {
        let data = try await call("POST", "/api/combine/package/keys", json: ["providers": providers])
        return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["keys"] as? [[String: Any]] ?? []
    }

    @discardableResult
    static func reminders(_ action: String, _ ids: [String], core: PhoneCore? = nil) async throws -> [String: Any] {
        let data = try await call("POST", "/api/combine/package/reminders", json: ["action": action, "ids": ids], core: core)
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }

    /// The reminders in a manifest (its unfinished Todos with a time), by the phone's own Todo IDs. Decision 0105 (step 4, 4a-2): not those a computer has
    /// already (`moved`, listed by difference), which this iPhone never holds or gets back.
    static func reminderIDs(in manifest: [String: Any]) -> [String] {
        (manifest["items"] as? [[String: Any]] ?? []).compactMap { item in
            guard item["kind"] as? String == "todo", item["completed"] as? Bool != true, item["moved"] as? Bool != true, item["dueAt"] is String,
                  let id = item["id"] as? String else { return nil }
            return String(id.dropFirst("todo:".count))
        }
    }
}

/// What each side has, for the choice screen.
struct CombineCounts: Equatable {
    var chats = 0, memories = 0, goals = 0, todos = 0, skills = 0
    var any: Bool { chats + memories + goals + todos + skills > 0 }

    init() {}
    /// Decision 0105 (step 4, 4a-2): a manifest by difference lists done goals and to-dos whose reminder a computer has too; neither is counted.
    init(manifest: [String: Any]) {
        for item in manifest["items"] as? [[String: Any]] ?? [] {
            switch item["kind"] as? String {
            case "chat": chats += 1
            case "memory": memories += 1
            case "goal": if item["completed"] as? Bool != true { goals += 1 }
            case "todo": if item["completed"] as? Bool != true, item["moved"] as? Bool != true { todos += 1 }
            case "skill": skills += 1
            default: break
            }
        }
    }
    /// Decision 0105 (step 4, 4a-2): what's new or changed since this iPhone last combined into the computer, as its preview counts it. 4b-2: the chats it
    /// adds, updates, branches there and brings back. 4c: and the skills it updates there.
    init(preview: [String: Any]) {
        let add = preview["add"] as? [String: Any] ?? [:], update = (preview["difference"] as? [String: Any])?["update"] as? [String: Any] ?? [:]
        let changed = (preview["difference"] as? [String: Any])?["chats"] as? [String: Any] ?? [:]
        let updated = (changed["items"] as? [Any] ?? []).count, branched = (changed["branches"] as? [Any] ?? []).count
        let back = (changed["back"] as? [String: Any])?["count"] as? Int ?? 0
        chats = (add["chats"] as? Int ?? 0) + updated + branched + back
        memories = (preview["review"] as? [String: Any])?["memories"] as? Int ?? 0
        goals = (add["goals"] as? Int ?? 0) + (update["goals"] as? Int ?? 0)
        todos = (add["todos"] as? Int ?? 0) + (update["todos"] as? Int ?? 0)
        skills = (add["skills"] as? Int ?? 0) + (update["skills"] as? Int ?? 0)
    }
    init(computer: [String: Any]) {
        let counts = computer["counts"] as? [String: Any] ?? [:]
        chats = counts["chats"] as? Int ?? 0
        memories = counts["memories"] as? Int ?? 0
        goals = counts["goals"] as? Int ?? 0
        todos = counts["todos"] as? Int ?? 0
        skills = counts["skills"] as? Int ?? 0
    }
}

/// A Combine at work, kept in the app's folder so a relaunch continues it ("Combining didn't finish").
struct CombineJob: Codable, Equatable {
    enum Stage: String, Codable { case staging, committing, committed }
    var host: UUID
    var importID: String
    var mode: String
    var stage: Stage
    /// The reminders held on this iPhone (all of them), and those still to come when they were held: only these are the computer's to send.
    var held: [String]?
    var upcoming: [String]?
    var undoUntil: Date?
    /// The reminders the computer took at the commit.
    var taken: [String]?
    var startedAt: Date
    /// Cancel was pressed while the computer didn't answer: it's sent when the computer is back.
    var cancel: Bool?
    /// The computer's address and name: removing it and pairing again makes a new record, and a computer gone from the app is still named.
    var origin: URL?
    var name: String?
    /// Decision 0105 (step 4, 4a-2), by difference: This iPhone's install as the computer knows it; then, from the receipt, when the commit was made, when
    /// this iPhone had last combined before it (Done says "changes since"), and whether it brought nothing to show (`quiet`: the computer only marked what
    /// it had already, so This iPhone stays in use).
    var install: String?
    var committedAt: Date?
    var since: Date?
    var quiet: Bool?

    static var file: URL { HostStore.directory.appending(path: "combine-job.json") }
    static func load() -> CombineJob? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? Self.decoder.decode(CombineJob.self, from: data)
    }
    func save() {
        guard let data = try? Self.encoder.encode(self) else { return }
        try? data.write(to: Self.file, options: [.atomic])
    }
    static func clear() { try? FileManager.default.removeItem(at: file) }

    private static let encoder: JSONEncoder = { let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601; return encoder }()
    private static let decoder: JSONDecoder = { let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601; return decoder }()
}

@Observable
final class CombineFlow {
    enum Step: Equatable {
        /// Decision 0105 (step 4, 4a-2): `nothing`, nothing new since this iPhone last combined into the computer (by difference).
        case loading, unavailable, choice, move, preview, copying, unfinished, done, useAgain, nothing
        /// The import's computer isn't in this app any more after its commit may have gone through: pair again to finish, or let it go.
        case orphaned
        /// Waiting for the computer (it doesn't answer) or for another device combining with it; the reason is shown.
        case paused(String), waiting(String)
        /// The import isn't going on any more on the computer (dropped after a day, or cancelled or undone there): Start again.
        case stopped(String)
        case failed(String)
    }
    enum Option: String { case combine, separate, computerOnly }
    /// `checking`: the commit's answer may have been lost, so its outcome is read back.
    enum Phase: Equatable { case chats, skills, keys, finishing, checking }

    let host: HostRecord
    var step = Step.loading
    var option = Option.combine
    var phone = CombineCounts()
    var computer = CombineCounts()
    var computerEmpty = false
    var preview: [String: Any] = [:]
    var chosenKeys: Set<String> = []
    var phoneAgent = false
    var phase = Phase.chats
    /// Overall, for the bar; and within the phase, for the line ("chats 7 of 12").
    var done = 0
    var total = 0
    var phaseDone = 0
    var phaseTotal = 0
    var confirmArchive = false
    var working = false
    var cancelling = false
    /// Decision 0105 (step 4, 4a-2): merging by difference (this build, and a computer that takes it); when this iPhone last combined into it, as the computer
    /// says; Add them again (what an Undo there took back); and, after the commit, when the merge before it was (Done's "changes since").
    var difference = false
    var since: Date?
    var addAgain = false
    var doneSince: Date?
    /// A quiet merge under way: nothing new to show, made only so the computer marks what it found (Done on the Nothing new screen).
    @ObservationIgnored private var quietRun = false
    /// Decision 0105 (step 4, 4b-2): the computer merges chats by difference too (it lists `chats`), so the package says where each chat is.
    @ObservationIgnored private var chatsByDifference = false
    /// Decision 0105 (step 4, 4c): the kinds this build and the computer both merge by difference, when it lists the person's skills or the agent.
    @ObservationIgnored private var merges: [String]?
    @ObservationIgnored private var manifest: [String: Any] = [:]
    @ObservationIgnored private var cancelled = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var background = UIBackgroundTaskIdentifier.invalid
    @ObservationIgnored let model: AppModel

    init(host: HostRecord, model: AppModel) {
        self.host = host
        self.model = model
    }

    var computerName: String { host.name }
    var keysOffered: [[String: Any]] { (preview["keys"] as? [[String: Any]] ?? []).filter { $0["here"] as? Bool != true } }
    var agent: [String: Any]? { preview["agent"] as? [String: Any] }
    var asksAgent: Bool { agent?["takes"] as? String == "ask" }
    /// Decision 0105 (step 4, 4a-2): the preview by difference: what's updated, what was deleted on the computer, and what an Undo there took back.
    var changes: [String: Any]? { preview["difference"] as? [String: Any] }
    var updated: [[String: Any]] { (changes?["update"] as? [String: Any])?["items"] as? [[String: Any]] ?? [] }
    var deletedThere: [[String: Any]] { (changes?["gone"] as? [String: Any])?["items"] as? [[String: Any]] ?? [] }
    var takenBack: [[String: Any]] { (changes?["takenBack"] as? [String: Any])?["items"] as? [[String: Any]] ?? [] }
    var takenBackAt: Date? { Self.date((changes?["takenBack"] as? [String: Any])?["at"]) }
    /// Decision 0105 (step 4, 4b-2): this iPhone's chats by difference: their new messages for chats there and how many chats get them (`estimated`: some
    /// counted from what a combine from before brought), each chat updated, each whose part goes as a branch there (it went on there too), and each that
    /// comes back (deleted there, continued here).
    private var chatChanges: [String: Any] { changes?["chats"] as? [String: Any] ?? [:] }
    var newMessages: Int { chatChanges["messages"] as? Int ?? 0 }
    var messageChats: Int { chatChanges["chats"] as? Int ?? 0 }
    var estimated: Bool { updatedChats.contains { $0["estimated"] as? Bool == true && ($0["messages"] as? Int ?? 0) > 0 } }
    var updatedChats: [[String: Any]] { chatChanges["items"] as? [[String: Any]] ?? [] }
    var branches: [[String: Any]] { chatChanges["branches"] as? [[String: Any]] ?? [] }
    var comesBack: [[String: Any]] { (chatChanges["back"] as? [String: Any])?["items"] as? [[String: Any]] ?? [] }
    var updating: Bool { !updated.isEmpty || !updatedChats.isEmpty || !branches.isEmpty }
    /// Decision 0105 (step 4, 4c): this iPhone's skills that changed on the computer too since it last combined there, each added there as a copy; and, by
    /// difference, the parts of the agent the question is about (only those this iPhone changed since).
    var skillCopies: [[String: Any]] {
        ((preview["add"] as? [String: Any])?["items"] as? [[String: Any]] ?? []).filter { $0["kind"] as? String == "skill" && $0["changed"] as? Bool == true }
    }
    var agentChanged: Bool { agent?["changed"] as? Bool == true }
    var agentParts: [String] { agent?["differs"] as? [String] ?? [] }
    /// An item as the sheet names it. With Move, the phone's Main chat becomes the computer's; otherwise it's labelled as the computer will show it.
    func title(_ item: [String: Any]) -> String {
        let title = (item["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Untitled")
        if item["mainChat"] as? Bool == true || isMainChat(item) {
            return preview["mode"] as? String == "move" ? String(localized: "Main chat") : String(localized: "Main chat (from \(PhonePackage.deviceName))")
        }
        if let renamed = item["as"] as? String { return String(localized: "\(title), as \(renamed)") }
        return title
    }
    /// Decision 0105 (step 4, 4b-2): the lists by difference don't say which chat is Main chat; the manifest does.
    private func isMainChat(_ item: [String: Any]) -> Bool {
        guard item["kind"] as? String == "chat", let id = item["id"] as? String else { return false }
        return (manifest["items"] as? [[String: Any]] ?? []).contains { $0["id"] as? String == id && $0["mainChat"] as? Bool == true }
    }
    /// Nothing to show (`quiet`); and nothing to do at all (`nothing`): no import is made. Quiet but not nothing: Done makes one, so the computer marks what it
    /// found here for the first time.
    var nothingToShow: Bool { changes?["quiet"] as? Bool == true }
    var nothingToDo: Bool { changes?["nothing"] as? Bool == true }
    /// The preview's reminders that come with to-dos it adds: all of them, except by difference, where a to-do brought before that has a new time to come
    /// hands its reminder over too (as the computer works it out: due after now).
    var addedReminders: Int {
        let all = (preview["run"] as? [String: Any])?["reminders"] as? Int ?? 0
        guard difference else { return all }
        let added = Set(((preview["add"] as? [String: Any])?["items"] as? [[String: Any]] ?? []).compactMap { $0["kind"] as? String == "todo" ? $0["id"] as? String : nil })
        let read = ISO8601DateFormatter()
        read.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return min(all, (manifest["items"] as? [[String: Any]] ?? []).filter { item in
            guard let id = item["id"] as? String, added.contains(id), let due = item["dueAt"] as? String,
                  let at = read.date(from: due) ?? ISO8601DateFormatter().date(from: due) else { return false }
            return at > .now
        }.count)
    }

    private func api() async -> ComputerAPI { await ComputerAPI.of(host) }

    // MARK: Opening

    /// Reads both sides. False when there's nothing to ask: This iPhone has no data (unless the person asked for this). Decision 0105 (step 4, 4a-2): or,
    /// combined into this computer before (by difference), nothing new since; asked from Settings, that's said instead.
    func open(explicit: Bool) async -> Bool {
        step = .loading
        do {
            manifest = try await PhonePackage.manifest()
            phone = CombineCounts(manifest: manifest)
            guard phone.any || explicit else { return false }
            // Asked for this iPhone's install, a computer that merges by difference says so, and when this iPhone last merged into it.
            let install = PhonePackage.difference ? (manifest["device"] as? [String: Any])?["host"] as? String : nil
            let available = try await (await api()).object("GET", "/api/combine" + (install.map { "?device=\(ComputerAPI.segment($0))" } ?? ""))
            computer = CombineCounts(computer: available)
            computerEmpty = available["empty"] as? Bool == true
            let kinds = available["difference"] as? [String] ?? []
            difference = install != nil && !kinds.isEmpty
            chatsByDifference = difference && kinds.contains("chats")
            // Decision 0105 (step 4, 4c): one that lists the person's skills or the agent takes the kinds both merge by difference (`merges`).
            merges = difference && (kinds.contains("skills") || kinds.contains("identity")) ? PhonePackage.kinds.filter(kinds.contains) : nil
            since = difference ? Self.date((available["last"] as? [String: Any])?["at"]) : nil
            if since != nil, !computerEmpty {
                // Combined there before: the counts are what's new or changed since, as the computer works it out.
                try await previewNow()
                phone = CombineCounts(preview: preview)
                if nothingToShow {
                    // An offer that comes by itself (after pairing) asks nothing then.
                    guard explicit else { return false }
                    step = .nothing
                    return true
                }
            }
            step = computerEmpty ? .move : .choice
        } catch let failure as ComputerAPI.Failure where failure.status == 404 {
            step = .unavailable
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_update" {
            step = .failed(String(localized: "Update OpenOx on \(computerName) to combine with this iPhone."))
        } catch {
            step = .failed(error.localizedDescription)
        }
        return true
    }

    /// A time the computer gives (ms), as a date.
    static func date(_ value: Any?) -> Date? { (value as? Double).map { Date(timeIntervalSince1970: $0 / 1000) } }

    /// The computer's working-out of this iPhone's package. Decision 0105 (step 4, 4a-2): by difference, the package is read again right before each preview:
    /// its time is how the computer tells this iPhone's clock from its own.
    private func previewNow() async throws {
        if difference { manifest = try await PhonePackage.manifest(difference: true, chats: chatsByDifference, merges: merges) }
        preview = try await (await api()).object("POST", "/api/combine/preview", json: ["manifest": manifest])
        if difference { since = Self.date(changes?["since"]) }
    }

    // MARK: The choice

    func continueChoice() {
        switch option {
        case .combine: run { await self.showPreview() }
        case .separate: keepSeparate()
        case .computerOnly: confirmArchive = true
        }
    }

    /// Decision 0105 (step 4, 4a-2): the Nothing new screen's button. With Add them again on, a merge like any other. With nothing at all to do, it closes;
    /// otherwise (the computer has yet to mark what it found here for the first time, which shows nothing) the import is made quietly, and This iPhone
    /// stays in use.
    func nothingDone() {
        if addAgain { combine(); return }
        guard !nothingToDo else { model.sheet = nil; return }
        quietRun = true
        combine()
    }

    func showPreview() async {
        do {
            try await previewNow()
            chosenKeys = []
            phoneAgent = false
            addAgain = false
            // Decision 0105 (step 4, 4a-2): nothing new since this iPhone last combined there.
            step = nothingToShow ? .nothing : .preview
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_update" {
            step = .failed(String(localized: "Update OpenOx on \(computerName) to combine with this iPhone."))
        } catch {
            step = .failed(error.localizedDescription)
        }
    }

    func keepSeparate() {
        cancelled = true
        task?.cancel()
        model.store.update(host.id) { $0.joined = .separate }
        model.sheet = nil
        Log.workspace.info("combine keep separate host=\(self.host.address, privacy: .public)")
    }

    /// Use the computer's only: This iPhone is put away, read-only, with its reminders held, until the person deletes it or uses it again.
    func archive() {
        run {
            do {
                let ids = PhonePackage.reminderIDs(in: self.manifest)
                if !ids.isEmpty { try await PhonePackage.reminders("hold", ids) }
                guard let phone = self.model.store.thisIPhone else { return }
                // The computer opens first, so putting This iPhone away doesn't open another Host on the way.
                self.model.store.select(self.host.id)
                self.model.store.update(self.host.id) { $0.joined = .archived }
                self.model.store.update(phone.id) { $0.putAway = .init(kind: .archive, since: .now) }
                self.model.sheet = nil
                self.model.show(String(localized: "This iPhone's OpenOx is put away. It's in Hosts, under On this iPhone."))
                Log.workspace.info("combine archived this iPhone held=\(ids.count)")
            } catch {
                self.step = .failed(error.localizedDescription)
            }
        }
    }

    // MARK: The copy

    func combine() {
        run {
            do {
                // A preview past its 10 minutes is worked out again, keeping what was chosen (the computer would refuse it).
                if let expires = self.preview["expiresAt"] as? Double, expires / 1000 < Date.now.timeIntervalSince1970 + 5 {
                    guard await self.refreshPreview() else { return }
                }
                var started: [String: Any] = [:]
                var refreshes = 0, dropped = false
                while true {
                    var body: [String: Any] = ["preview": self.preview["preview"] as? String ?? "", "keys": Array(self.chosenKeys), "name": self.phoneAgent ? "phone" : "computer"]
                    // Decision 0105 (step 4, 4a-2): Add them again: what an Undo on the computer took back comes too.
                    if self.addAgain { body["again"] = true }
                    do {
                        started = try await self.reach { try await $0.object("POST", "/api/combine/imports", json: body) }
                        break
                    } catch let failure as ComputerAPI.Failure where failure.code == "combine_busy" {
                        self.step = .waiting(failure.message)
                        try await Task.sleep(for: .seconds(10))
                        try self.check()
                    } catch let failure as ComputerAPI.Failure where failure.code == "combine_preview" && refreshes < 2 {
                        // Out of date by the computer's clock, or used by a start whose answer was lost: worked out again.
                        refreshes += 1
                        guard await self.refreshPreview() else { return }
                    } catch let failure as ComputerAPI.Failure where failure.code == "combine_unfinished" {
                        // An earlier start from this iPhone that this app has no record of (its answer was lost): removed, then started again.
                        guard !dropped, await self.dropOwnOrphan() else {
                            self.step = .failed(String(localized: "An earlier combine from this iPhone is still waiting on \(self.computerName). It ends by itself within a day; then you can combine again."))
                            return
                        }
                        dropped = true
                        refreshes += 1
                        guard await self.refreshPreview() else { return }
                    } catch let failure as ComputerAPI.Failure where failure.code == "combine_nothing" {
                        // Decision 0105 (step 4, 4a-2): nothing new after all (the computer has it all now, even what was to be added again): said so, with no
                        // import, and its Done closes.
                        var said = self.changes ?? [:]
                        said["nothing"] = true
                        said["quiet"] = true
                        if self.addAgain { said["takenBack"] = ["count": 0, "items": [Any]()] }
                        self.preview["difference"] = said
                        self.quietRun = false
                        self.addAgain = false
                        self.step = .nothing
                        return
                    }
                }
                guard let id = started["import"] as? String else { throw PhoneCoreError.failed("no import") }
                let job = CombineJob(host: self.host.id, importID: id, mode: started["mode"] as? String ?? "combine", stage: .staging, startedAt: .now,
                                     origin: self.host.origin, name: self.host.name,
                                     install: self.difference ? (self.manifest["device"] as? [String: Any])?["host"] as? String : nil)
                job.save()
                Log.workspace.info("combine import=\(id, privacy: .public) mode=\(job.mode, privacy: .public)")
                try await self.copy(job)
            } catch is CancellationError {
            } catch {
                self.step = .failed(error.localizedDescription)
            }
        }
    }

    /// The import the computer holds for this iPhone (its own device) that this app has no record of: removed while it's still taking items.
    private func dropOwnOrphan() async -> Bool {
        guard let me = (manifest["device"] as? [String: Any])?["host"] as? String,
              let busy = (try? await (await api()).object("GET", "/api/combine"))?["busy"] as? [String: Any],
              busy["host"] as? String == me, let id = busy["import"] as? String,
              (try? await (await api()).object("GET", "/api/combine/imports/\(id)"))?["state"] as? String == "staging",
              (try? await (await api()).object("DELETE", "/api/combine/imports/\(id)")) != nil else { return false }
        Log.workspace.info("combine removed an earlier start this app had no record of import=\(id, privacy: .public)")
        return true
    }

    /// The preview worked out again, keeping the keys and the agent the person chose. False when it can't be, or when it now asks something it didn't
    /// (the agent's question): then it's shown, to answer first.
    private func refreshPreview() async -> Bool {
        let keys = chosenKeys, agent = phoneAgent, asked = asksAgent, again = addAgain
        await showPreview()
        // Decision 0105 (step 4, 4a-2): the preview of a quiet merge, or of one that only adds back what an Undo took, still has nothing to show.
        guard step == .preview || (quietRun || again) && step == .nothing else { return false }
        chosenKeys = keys.intersection(Set(keysOffered.compactMap { $0["provider"] as? String }))
        phoneAgent = agent
        addAgain = again && !takenBack.isEmpty
        if asksAgent && !asked { return false }
        step = .copying
        Log.workspace.info("combine preview worked out again")
        return true
    }

    /// Continue after a relaunch: only what's missing is sent, and a commit is read back, never sent twice.
    func resume() {
        guard let job = CombineJob.load() else { model.sheet = nil; return }
        run {
            do {
                self.manifest = try await PhonePackage.manifest()
                try await self.copy(job)
            } catch is CancellationError {
            } catch {
                self.step = .failed(error.localizedDescription)
            }
        }
    }

    /// `again`: how many times the computer has asked for items once more at the commit (a restart lost the keys, or a stop spoiled a chat).
    private func copy(_ start: CombineJob, again: Int = 0) async throws {
        do { try await copySteps(start, again: again) }
        catch let failure as ComputerAPI.Failure where failure.status == 403 {
            // Paired again since it started (a new device there): sending to it is the first sign-in's, so it's cancelled, and can start again.
            _ = try? await (await api()).object("DELETE", "/api/combine/imports/\(start.importID)")
            await stopped(CombineJob.load() ?? start, state: nil,
                          reason: String(localized: "This iPhone was paired with \(computerName) again, so this combine can't go on. Start again to combine."))
        }
    }

    private func copySteps(_ start: CombineJob, again: Int) async throws {
        var job = start
        step = .copying
        if job.stage == .staging {
            let state: [String: Any]
            do { state = try await reach { try await $0.object("GET", "/api/combine/imports/\(job.importID)") } }
            catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" { await stopped(job, state: nil); return }
            if let ended = state["state"] as? String, ended != "staging" && ended != "committing" && ended != "committed" { await stopped(job, state: state); return }
            if state["state"] as? String == "staging" {
                let missing = state["missing"] as? [String: Any] ?? [:]
                let chats = missing["chats"] as? [String] ?? [], skills = missing["skills"] as? [String] ?? [], keys = missing["keys"] as? [String] ?? []
                let parts = state["parts"] as? [String: [String: Any]] ?? [:]
                total = chats.count + skills.count
                done = 0
                phase = .chats
                phaseDone = 0
                phaseTotal = chats.count
                var skipChats: [String] = [], skipSkills: [String] = [], lostChats: [String] = []
                for item in chats {
                    try check()
                    let part = asked(item, parts[item])
                    switch await phoneBytes({ try await PhonePackage.chat(item, part: part) }) {
                    case .package(let bytes):
                        _ = try await reach { try await $0.request("PUT", "/api/combine/imports/\(job.importID)/chats/\(ComputerAPI.segment(item))", body: bytes, timeout: 120) }
                    case .lost: lostChats.append(item)
                    case .unreadable: skipChats.append(item)
                    }
                    done += 1
                    phaseDone += 1
                }
                phase = .skills
                phaseDone = 0
                phaseTotal = skills.count
                for item in skills {
                    try check()
                    if case .package(let bytes) = await phoneBytes({ try await PhonePackage.skill(String(item.dropFirst("skill:".count))) }) {
                        _ = try await reach { try await $0.request("PUT", "/api/combine/imports/\(job.importID)/skills/\(ComputerAPI.segment(item))", body: bytes,
                                                                   contentType: "application/zip") }
                    } else { skipSkills.append(item) }
                    done += 1
                    phaseDone += 1
                }
                phase = .keys
                var skipKeys: [String] = []
                if !keys.isEmpty {
                    let read = (try? await PhonePackage.keys(keys)) ?? []
                    let found = Set(read.compactMap { $0["provider"] as? String })
                    skipKeys = keys.filter { !found.contains($0) }
                    if !read.isEmpty { _ = try await reach { try await $0.object("PUT", "/api/combine/imports/\(job.importID)/keys", json: ["keys": read]) } }
                }
                Log.workspace.info("combine sent import=\(job.importID, privacy: .public) chats=\(chats.count - skipChats.count - lostChats.count) skills=\(skills.count - skipSkills.count) keys=\(keys.count - skipKeys.count) skipped=\(skipChats.count + skipSkills.count + skipKeys.count) lost=\(lostChats.count)")
                if !skipChats.isEmpty || !skipSkills.isEmpty || !skipKeys.isEmpty || !lostChats.isEmpty {
                    // Decision 0105 (step 4, 4b-2): a chat whose place the core lost is named apart (`lost`): the computer brings it whole next time.
                    var skipped: [String: Any] = ["chats": skipChats, "skills": skipSkills, "keys": skipKeys]
                    if !lostChats.isEmpty { skipped["lost"] = lostChats }
                    _ = try await reach { try await $0.object("POST", "/api/combine/imports/\(job.importID)/skip", json: skipped) }
                }
            }
            phase = .finishing
            try check()
            // One owner at a time: the reminders leave this iPhone before the commit, and only those still to come are the computer's to send.
            if job.upcoming == nil {
                let ids = PhonePackage.reminderIDs(in: manifest)
                let held = ids.isEmpty ? [:] : try await PhonePackage.reminders("hold", ids)
                job.held = ids
                job.upcoming = held["upcoming"] as? [String] ?? []
                job.save()
            }
            job.stage = .committing
            job.save()
        }
        // Continuing at the commit: its answer may have been lost, so the outcome is read back (a commit that went through answers with its receipt again).
        phase = start.stage == .committing ? .checking : .finishing
        if job.stage == .committing {
            let receipt: [String: Any]
            do {
                receipt = try await reach { try await $0.object("POST", "/api/combine/imports/\(job.importID)/commit", json: ["upcoming": job.upcoming ?? []], timeout: 300) }
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_state" || failure.code == "combine_unknown" {
                // Not committed, and not going on any more: dropped, or cancelled or undone on the computer.
                let state = failure.code == "combine_unknown" ? nil : try? await reach { try await $0.object("GET", "/api/combine/imports/\(job.importID)") }
                await stopped(job, state: state)
                return
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_missing" && again < 3 {
                // Something didn't stay on the computer: what's missing is sent again, then the commit (the reminders stay held).
                Log.workspace.info("combine asked again import=\(job.importID, privacy: .public)")
                job.stage = .staging
                job.save()
                try await copy(job, again: again + 1)
                return
            }
            let reminders = receipt["reminders"] as? [String: Any] ?? [:]
            let taken = reminders["taken"] as? [String] ?? [], left = reminders["left"] as? [String] ?? []
            if !taken.isEmpty { try await PhonePackage.reminders("moved", taken) }
            if !left.isEmpty { try await PhonePackage.reminders("release", left) }
            if let until = receipt["undoUntil"] as? Double { job.undoUntil = Date(timeIntervalSince1970: until / 1000) }
            job.taken = taken
            // Decision 0105 (step 4, 4a-2): by difference, when it was made, when the merge before it was, and whether it brought nothing to show.
            if let difference = receipt["difference"] as? [String: Any] {
                job.committedAt = Self.date(receipt["committedAt"])
                job.since = Self.date(difference["since"])
                job.quiet = difference["nothing"] as? Bool == true
            }
            job.stage = .committed
            job.save()
        }
        finish(job)
    }

    /// The commit is done: This iPhone is put away as the backup until Undo ends, and the computer opens at Main chat, where its card is.
    private func finish(_ job: CombineJob) {
        // Decision 0105 (step 4, 4a-2): by difference, this iPhone's last merge into the computer, kept for good.
        if let install = job.install { model.store.update(host.id) { $0.lastCombined = .init(at: job.committedAt ?? .now, importID: job.importID, install: install) } }
        if job.quiet == true {
            // Nothing new to show: the computer only marked what it had already. Nothing moved, so This iPhone stays in use, and there's no card to open.
            model.store.update(host.id) { $0.joined = .combined }
            CombineJob.clear()
            if !quietRun { model.show(String(localized: "Nothing new: \(computerName) has all of it already.")) }
            quietRun = false
            model.sheet = nil
            Log.workspace.info("combine committed with nothing new import=\(job.importID, privacy: .public)")
            return
        }
        doneSince = job.since
        model.store.select(host.id)
        if let phone = model.store.thisIPhone {
            let until = job.undoUntil ?? .now.addingTimeInterval(7 * 86_400)
            model.store.update(phone.id) { record in
                // Decision 0105 (step 4, 4a-2): the combine before this one is watched too, as each earlier one still is, until its computer settles it: one
                // past its date included, as an Undo there just before it may not have been seen (its computer didn't answer); the watch lets it go once that
                // computer says it's committed.
                var earlier = (record.earlier ?? []).filter { $0.importID != job.importID }
                if let before = record.combined, before.importID != job.importID, !earlier.contains(where: { $0.importID == before.importID }) {
                    earlier.append(before)
                }
                record.earlier = earlier.isEmpty ? nil : earlier
                record.putAway = .init(kind: .backup, since: .now, until: until)
                record.combined = .init(computer: job.host, origin: host.origin, importID: job.importID, until: until, taken: job.taken)
            }
        }
        model.store.update(host.id) { $0.joined = .combined }
        CombineJob.clear()
        step = .done
        Log.workspace.info("combine committed import=\(job.importID, privacy: .public)")
    }

    func openComputer() {
        model.sheet = nil
        if let url = URL(string: "#/main", relativeTo: host.home)?.absoluteURL { model.open(url, in: host) }
    }

    /// Cancel: the import goes from the computer (what a stopped commit made is taken back), and the reminders held here come back.
    func cancel() {
        guard !cancelling else { return }
        cancelling = true
        cancelled = true
        let running = task
        task?.cancel()
        Task {
            // What's under way ends first (a hold being answered saves what it held), so the job read here is the latest.
            await running?.value
            // The commit finished first: Done stays (it says Undo is on the computer).
            if step == .done { cancelling = false; return }
            working = true
            if let job = CombineJob.load() { await cancel(job, quietly: false) } else { model.sheet = nil }
            working = false
            cancelling = false
        }
    }

    /// `quietly`: a Cancel that waited for the computer, sent at launch; it shows something only if the commit had gone through.
    func cancel(_ start: CombineJob, quietly: Bool) async {
        var job = start
        do {
            let answer = try await (await api()).object("DELETE", "/api/combine/imports/\(job.importID)")
            try? await Self.settle(job, answer["reminders"] as? [String: Any])
            CombineJob.clear()
            if !quietly { model.sheet = nil }
            Log.workspace.info("combine cancelled import=\(job.importID, privacy: .public)")
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_state" {
            // Committed before its answer came back: it's finished, so it's completed here too (nothing is sent twice), and Done says Undo is on the computer.
            cancelled = false
            job.cancel = nil
            job.stage = .committing
            job.save()
            Log.workspace.info("combine cancel came after the commit import=\(job.importID, privacy: .public)")
            if quietly { CombineCenter.shared.show(self) }
            run {
                do { try await self.copy(job) }
                catch is CancellationError {}
                catch { self.step = .failed(error.localizedDescription) }
            }
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" {
            // Not on the computer any more: nothing was added there. (A computer with combining off answers a plain 404: that waits, as when it doesn't answer.)
            try? await Self.settle(job, nil)
            CombineJob.clear()
            if !quietly { model.sheet = nil }
        } catch {
            // The computer doesn't answer: Cancel is sent when it's back. Before the commit, nothing there can send a reminder, so they come back now.
            if job.stage == .staging, job.held != nil {
                try? await Self.settle(job, nil)
                job.held = nil
                job.upcoming = nil
            }
            job.cancel = true
            job.save()
            Log.workspace.info("combine cancel waits for the computer import=\(job.importID, privacy: .public)")
            if !quietly {
                model.sheet = nil
                model.show(String(localized: "Combining will be cancelled when \(computerName) is back."))
            }
        }
    }

    /// The import isn't going on any more on the computer: dropped after a day without progress, or cancelled or undone there. Nothing was added
    /// (or it was taken back), so the reminders held here come back, except any the computer kept, and the person can start again.
    private func stopped(_ job: CombineJob, state: [String: Any]?, reason given: String? = nil) async {
        try? await Self.settle(job, state?["reminders"] as? [String: Any])
        CombineJob.clear()
        Log.workspace.info("combine import ended on the computer import=\(job.importID, privacy: .public) state=\(state?["state"] as? String ?? "gone", privacy: .public)")
        if let given { step = .stopped(given); return }
        let reason = switch state?["state"] as? String {
        case "undone", "undoing": String(localized: "Combining was undone on \(computerName). This iPhone keeps its own OpenOx.")
        case "cancelled", "cancelling": String(localized: "Combining was cancelled on \(computerName), so nothing was added.")
        default: String(localized: "\(computerName) stopped waiting for the rest, so nothing was added. You can start again.")
        }
        step = .stopped(reason)
    }

    /// The reminders held for an import that ended without a commit, or was taken back: they're this iPhone's again, except those the computer kept
    /// (changed there meanwhile), which stay off here. Decision 0105 (step 4, 4a-2): and what the computer gives back that wasn't held here (a to-do whose
    /// reminder it had already, which this merge armed again).
    static func settle(_ job: CombineJob, _ rollback: [String: Any]?) async throws {
        let held = job.held ?? [], keep = Set(rollback?["keep"] as? [String] ?? [])
        let returned = (rollback?["return"] as? [String] ?? []).filter { !held.contains($0) }
        let back = held.filter { !keep.contains($0) } + returned, kept = held.filter { keep.contains($0) }
        if !back.isEmpty { try await PhonePackage.reminders("return", back) }
        if !kept.isEmpty { try await PhonePackage.reminders("moved", kept) }
    }

    /// A job whose computer isn't in this app any more (`orphaned`): pairing with it again finishes it (the job finds it by its address).
    func pairAgain() {
        model.sheet = .add(.scan)
    }

    /// Or it's let go: the reminders held for it are this iPhone's again (they may go off on that computer too).
    func letGo() {
        run {
            if let job = CombineJob.load() {
                try? await Self.settle(job, nil)
                CombineJob.clear()
                Log.workspace.info("combine job let go: its computer isn't in this app import=\(job.importID, privacy: .public)")
            }
            self.model.sheet = nil
        }
    }

    /// Start again, after the import stopped on the computer.
    func startAgain() {
        run { _ = await self.open(explicit: true) }
    }

    // MARK: After Undo on the computer

    /// Use OpenOx on this iPhone again: the reminders the computer gave back return, and This iPhone is in use again, kept separate.
    func useAgain() {
        run {
            await CombineCenter.shared.useAgain()
            self.model.sheet = nil
        }
    }

    func notNow() {
        if let phone = model.store.thisIPhone { model.store.update(phone.id) { $0.putAway?.undoAsked = true } }
        model.sheet = nil
    }

    // MARK: Helpers

    private func run(_ work: @escaping () async -> Void) {
        task?.cancel()
        cancelled = false
        working = true
        task = Task {
            await work()
            self.working = false
            self.releaseBackground()
        }
    }

    private func check() throws {
        if cancelled || Task.isCancelled { throw CancellationError() }
        holdBackground()
    }

    /// The copy goes on for the short while iOS allows after the app is left; then it waits until OpenOx is open again (5.7).
    private func holdBackground() {
        guard background == .invalid else { return }
        background = UIApplication.shared.beginBackgroundTask(withName: "Combining") { [weak self] in
            guard let self else { return }
            if self.step == .copying { self.step = .paused(String(localized: "Paused — open OpenOx to continue.")) }
            self.releaseBackground()
        }
    }

    private func releaseBackground() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    /// A call to the computer: while it doesn't answer, the copy pauses with the reason, and tries again every 5 seconds.
    private func reach<T>(_ call: (ComputerAPI) async throws -> T) async throws -> T {
        while true {
            try check()
            do {
                let value = try await call(await api())
                if case .paused = step { step = .copying }
                return value
            } catch let failure as ComputerAPI.Failure where failure.unreachable {
                step = .paused(pauseReason(failure.reach))
                try await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// What This iPhone's core gives of a chat or skill: its package, or nothing (it can't be read, or a chat is still working after a minute). Decision 0105
    /// (step 4, 4b-2): or a chat whose place the core lost (409 `mark_missing`).
    private enum PhoneRead { case package(Data), unreadable, lost }

    /// A chat or skill from this iPhone; a chat still working is waited for (up to a minute), and one that can't be read is left out. Decision 0105 (step 4,
    /// 4b-2): a chat whose place the core lost isn't one still working: it's told at once, never asked again.
    private func phoneBytes(_ read: () async throws -> Data) async -> PhoneRead {
        for _ in 0..<20 {
            do { return .package(try await read()) }
            catch let failure as ComputerAPI.Failure where failure.code == "mark_missing" { return .lost }
            catch let failure as ComputerAPI.Failure where failure.status == 409 { try? await Task.sleep(for: .seconds(3)) }
            catch { return .unreadable }
        }
        return .unreadable
    }

    /// Decision 0105 (step 4, 4b-2): what's asked of This iPhone's core for a chat. A test build's switch (`-OXMarkMissing <a chat's title or item>`, OA-28)
    /// asks for that chat after an entry no chat has, so the core answers `mark_missing` for it, as for a chat whose place it lost; never in a release build.
    private func asked(_ item: String, _ part: [String: Any]?) -> [String: Any]? {
        #if DEBUG
        if var lost = part, let chat = UserDefaults.standard.string(forKey: "OXMarkMissing"),
           chat == item || (manifest["items"] as? [[String: Any]] ?? []).contains(where: { $0["id"] as? String == item && $0["title"] as? String == chat }) {
            lost["after"] = 0
            return lost
        }
        #endif
        return part
    }

    private func pauseReason(_ code: URLError.Code?) -> String {
        switch ReachProblem(code: code, origin: host.origin).kind {
        case .offline: String(localized: "Paused — this iPhone is offline. It will continue when it's back online.")
        case .tailnet: String(localized: "Paused — turn on Tailscale on this iPhone. It will continue when it's connected.")
        default: String(localized: "Paused — \(computerName) isn't answering (it may be asleep). It will continue when it's back.")
        }
    }
}

/// Where joining starts: after pairing, from This iPhone's Settings, and at launch (a copy that didn't finish, a backup's end, Undo on the computer).
@Observable
final class CombineCenter {
    static let shared = CombineCenter()
    var flow: CombineFlow?
    /// On this iPhone's Export, which the Hosts sheet presents.
    var exported: DownloadedFile?
    @ObservationIgnored private let pendingKey = "combinePendingHost"
    @ObservationIgnored private var watching: Task<Void, Never>?
    @ObservationIgnored private var activating = false

    private var model: AppModel { AppModel.shared }
    /// This iPhone exists and is in use (not put away).
    private var available: Bool { PhoneCore.enabled && model.store.thisIPhone.map { $0.putAway == nil } == true }

    /// After pairing starts with a computer (its page is open in the app): its sign-in is watched, and once it's paired, This iPhone's data is offered.
    func watchPairing(_ host: HostRecord) {
        guard available, host.kind == .remote, host.joined == nil else { return }
        UserDefaults.standard.set(host.id.uuidString, forKey: pendingKey)
        watch(host.id)
    }

    private func watch(_ id: UUID) {
        watching?.cancel()
        watching = Task {
            let end = Date.now.addingTimeInterval(30 * 60)
            while !Task.isCancelled, Date.now < end {
                guard let host = model.store.hosts.first(where: { $0.id == id }) else { break }
                if let session = try? await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host, load: true), caFingerprint: host.caFingerprint),
                   session.paired {
                    UserDefaults.standard.removeObject(forKey: pendingKey)
                    Log.workspace.info("combine paired host=\(host.address, privacy: .public)")
                    watching = nil
                    await offer(host, explicit: false)
                    return
                }
                try? await Task.sleep(for: .seconds(2))
            }
            UserDefaults.standard.removeObject(forKey: pendingKey)
            watching = nil
        }
    }

    /// Offers joining: the choice (or Move), when This iPhone has data, or when the person asked from Settings.
    func offer(_ host: HostRecord, explicit: Bool) async {
        guard available, host.kind == .remote, explicit || host.joined == nil, model.sheet != .combine else { return }
        // One import at a time: one that didn't finish (with any computer) comes first, so its held reminders are never lost.
        if CombineJob.load() != nil { await activated(); return }
        let flow = CombineFlow(host: host, model: model)
        guard await flow.open(explicit: explicit) else { return }
        self.flow = flow
        await present()
    }

    /// Decision 0105 (step 4, 4a-2): when This iPhone last combined into a computer, for Settings › Where OpenOx runs: as the computer says (an Undo there
    /// changes it), asked briefly; while it can't be asked, as this app recorded it. None without the build setting, or before this iPhone combined into it
    /// by difference.
    func lastCombined(_ computer: HostRecord) async -> Date? {
        guard PhonePackage.difference, let record = computer.lastCombined else { return nil }
        guard let answer = try? await (await ComputerAPI.of(computer)).object("GET", "/api/combine?device=\(ComputerAPI.segment(record.install))", timeout: 1.5),
              answer["difference"] != nil, let last = answer["last"] else { return record.at }
        return CombineFlow.date((last as? [String: Any])?["at"])
    }

    /// At launch and when the app comes back: a copy that didn't finish, a pairing still being watched, the backup's end, and Undo on the computer.
    func activated() async {
        guard PhoneCore.enabled, !activating else { return }
        activating = true
        defer { activating = false }
        if flow == nil, var job = CombineJob.load() {
            let found = model.store.hosts.first(where: { $0.id == job.host })
                ?? job.origin.flatMap { origin in model.store.hosts.first(where: { $0.kind == .remote && HostAddress.sameOrigin($0.origin, origin) }) }
            guard let host = found else {
                if job.stage == .staging {
                    // Its computer was removed from this app before any commit: the reminders held for it are this iPhone's again.
                    try? await CombineFlow.settle(job, nil)
                    CombineJob.clear()
                    Log.workspace.info("combine job dropped: its computer was removed import=\(job.importID, privacy: .public)")
                    return
                }
                // The commit may have gone through there, so this iPhone can't tell: the person chooses.
                let stand = HostRecord(id: job.host, name: job.name ?? "", origin: job.origin ?? PhoneCore.origin, kind: .remote, addedAt: .now)
                let flow = CombineFlow(host: stand, model: model)
                flow.step = .orphaned
                self.flow = flow
                await present()
                return
            }
            if host.id != job.host {
                // Paired again (a new record at the same address).
                job.host = host.id
                job.save()
            }
            let flow = CombineFlow(host: host, model: model)
            if job.cancel == true { await flow.cancel(job, quietly: true); return }
            flow.step = .unfinished
            self.flow = flow
            await present()
            return
        }
        if watching == nil, let id = UserDefaults.standard.string(forKey: pendingKey).flatMap(UUID.init(uuidString:)) { watch(id) }
        guard flow == nil else { return }
        if await watchEarlier() { return }
        if await watchCombined() { return }
        // The backup goes at its date, once the computer has said combining wasn't undone (a backup undone there is the only copy, and is kept). Decision
        // 0105 (step 4, 4a-2): each combine it's the copy from before, the earlier ones too.
        if let phone = model.store.thisIPhone, let away = phone.putAway, away.kind == .backup, let until = away.until, until < .now, phone.combined == nil,
           (phone.earlier ?? []).isEmpty {
            Log.workspace.info("combine backup ended; deleting this iPhone's copy")
            await PhoneCore.shared.deleteEverything(model: model)
        }
    }

    /// The import This iPhone's data went into, while it can still be undone on the computer. Undone: the reminders the computer gave back are this
    /// iPhone's again (now when it's in use; with Use it again when it's the backup, which is kept and asked about once). True when it asked.
    private func watchCombined() async -> Bool {
        guard let phone = model.store.thisIPhone, let combined = phone.combined else { return false }
        let found = model.store.hosts.first(where: { $0.id == combined.computer })
            ?? model.store.hosts.first(where: { $0.kind == .remote && HostAddress.sameOrigin($0.origin, combined.origin) })
        guard let host = found else {
            // That computer isn't in this app any more, so an Undo there can't be seen: the backup is kept until the person deletes it.
            model.store.update(phone.id) {
                $0.combined = nil
                if $0.putAway?.kind == .backup { $0.putAway?.until = nil }
            }
            Log.workspace.info("combine watch ended: the computer was removed import=\(combined.importID, privacy: .public)")
            return false
        }
        if host.id != combined.computer { model.store.update(phone.id) { $0.combined?.computer = host.id } }
        let state: [String: Any]
        do { state = try await (await ComputerAPI.of(host)).object("GET", "/api/combine/imports/\(combined.importID)") }
        catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" {
            // The computer no longer has it (a Reset there): what's here is kept, and the reminders it took are this iPhone's again. (A plain 404, from a
            // computer with combining off, tells nothing: nothing changes, as when it doesn't answer.)
            let taken = combined.taken ?? []
            if let away = phone.putAway, away.kind == .backup {
                model.store.update(phone.id) {
                    $0.combined = nil
                    $0.putAway?.until = nil
                    let given = Self.joined($0.putAway?.giveBack, taken)
                    $0.putAway?.giveBack = given
                }
            } else {
                if !taken.isEmpty { _ = try? await PhonePackage.reminders("return", taken) }
                model.store.update(phone.id) { $0.combined = nil }
            }
            model.store.update(host.id) { $0.joined = .separate }
            Log.workspace.info("combine import gone from the computer; kept here import=\(combined.importID, privacy: .public)")
            return false
        } catch {
            // Can't tell now (the computer doesn't answer): asked again next time, and the backup stays until then.
            return false
        }
        switch state["state"] as? String {
        case "undone":
            let giveBack = (state["reminders"] as? [String: Any])?["return"] as? [String] ?? []
            model.store.update(host.id) { $0.joined = .separate }
            if let away = phone.putAway, away.kind == .backup {
                model.store.update(phone.id) {
                    $0.combined = nil
                    $0.putAway?.until = nil
                    let given = Self.joined($0.putAway?.giveBack, giveBack)
                    $0.putAway?.giveBack = given
                }
                Log.workspace.info("combine undone on the computer; this iPhone's copy is kept import=\(combined.importID, privacy: .public)")
                guard away.undoAsked != true else { return false }
                let flow = CombineFlow(host: host, model: model)
                flow.step = .useAgain
                self.flow = flow
                await present()
                return true
            }
            // In use already (Use it again came first): the reminders come back now.
            if !giveBack.isEmpty { _ = try? await PhonePackage.reminders("return", giveBack) }
            model.store.update(phone.id) { $0.combined = nil }
            Log.workspace.info("combine undone on the computer; reminders back=\(giveBack.count)")
        case "committed" where combined.until < .now:
            // Undo has ended there: nothing more can come back.
            model.store.update(phone.id) { $0.combined = nil }
        default: break
        }
        return false
    }

    /// Decision 0105 (step 4, 4a-2): the combines before the latest that can still be undone. One undone on the computer, or gone from it (a Reset there), is
    /// treated as the latest's Undo is: its reminders come back (now when This iPhone is in use; with Use it again while it's put away), and This iPhone
    /// put away as the backup is kept until the person deletes it (it now holds the only copy of what that Undo took back) and asked about once. Past its
    /// Undo, one is let go; with its computer gone from this app, too, but the backup is kept, as an Undo there can't be seen. True when it asked.
    private func watchEarlier() async -> Bool {
        guard let phone = model.store.thisIPhone, let earlier = phone.earlier, !earlier.isEmpty else { return false }
        var ask: HostRecord?
        for combined in earlier {
            let found = model.store.hosts.first(where: { $0.id == combined.computer })
                ?? model.store.hosts.first(where: { $0.kind == .remote && HostAddress.sameOrigin($0.origin, combined.origin) })
            var back: [String]?, undone = false
            if let host = found {
                do {
                    // Briefly: the latest combine's watch comes after.
                    let state = try await (await ComputerAPI.of(host)).object("GET", "/api/combine/imports/\(combined.importID)", timeout: 10)
                    switch state["state"] as? String {
                    case "undone":
                        back = (state["reminders"] as? [String: Any])?["return"] as? [String] ?? []
                        undone = true
                    case "committed" where combined.until < .now: back = []
                    default: break
                    }
                } catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" {
                    back = combined.taken ?? []
                    undone = true
                } catch {
                    // Can't tell now: asked again next time.
                }
            } else {
                // That computer isn't in this app any more (removed, or left with Also remove), so an Undo there can't be seen: as for the latest, the backup
                // is kept until the person deletes it.
                back = []
                if model.store.thisIPhone?.putAway?.kind == .backup { model.store.update(phone.id) { $0.putAway?.until = nil } }
            }
            guard let back else { continue }
            if undone {
                if let away = model.store.thisIPhone?.putAway {
                    model.store.update(phone.id) {
                        let given = Self.joined($0.putAway?.giveBack, back)
                        $0.putAway?.giveBack = given
                        if away.kind == .backup { $0.putAway?.until = nil }
                    }
                    if away.kind == .backup, away.undoAsked != true, let host = found { ask = host }
                } else if !back.isEmpty {
                    _ = try? await PhonePackage.reminders("return", back)
                }
            }
            model.store.update(phone.id) { record in
                let rest = (record.earlier ?? []).filter { $0.importID != combined.importID }
                record.earlier = rest.isEmpty ? nil : rest
            }
            Log.workspace.info("combine earlier import settled import=\(combined.importID, privacy: .public) undone=\(undone) back=\(back.count)")
        }
        guard let host = ask else { return false }
        let flow = CombineFlow(host: host, model: model)
        flow.step = .useAgain
        self.flow = flow
        await present()
        return true
    }

    /// Reminders to give back, each once.
    static func joined(_ some: [String]?, _ more: [String]) -> [String] {
        var all = some ?? []
        for id in more where !all.contains(id) { all.append(id) }
        return all
    }

    func dismissed() {
        if model.sheet != .combine { flow = nil }
    }

    /// A flow that has something to say after all (a Cancel sent at launch found the commit had gone through).
    func show(_ flow: CombineFlow) {
        self.flow = flow
        Task { await present() }
    }

    private func present() async {
        // Another sheet (the pairing's Add a Host) closes first.
        for _ in 0..<20 where model.sheet != nil && model.sheet != .combine { try? await Task.sleep(for: .milliseconds(300)) }
        model.sheet = .combine
    }

    // MARK: This iPhone put away (the Hosts sheet's "On this iPhone")

    /// Export: This iPhone's Data controls export, as a file to share (from the Hosts sheet, which presents it).
    func export() async throws -> DownloadedFile {
        let (status, data) = try await PhoneCore.shared.request("POST", "/api/data-controls/exports", json: [String: Any]())
        guard status == 200 else { throw PhoneCoreError.failed("HTTP \(status)") }
        let folder = FileManager.default.temporaryDirectory.appending(path: "openox-export-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "OpenOx This iPhone.zip")
        try data.write(to: file)
        Log.workspace.info("combine exported this iPhone bytes=\(data.count)")
        return DownloadedFile(directory: folder, file: file)
    }

    /// Use it again: in use, kept separate. The archive's reminders come back; so do the backup's once combining was undone. Otherwise the backup's
    /// reminders stay with the computer that has them, and Undo there is still watched (it gives them back).
    /// Decision 0083 (part 2b): This iPhone put away, opened to read at Main chat. Its core is read-only (it stays put away), and the next launch opens a Host
    /// in use, as before.
    func openPutAway() {
        guard let phone = model.store.thisIPhone, phone.putAway != nil else { return }
        model.sheet = nil
        model.store.read(phone.id)
        Log.workspace.info("combine opened this iPhone to read kind=\(phone.putAway?.kind.rawValue ?? "", privacy: .public)")
    }

    func useAgain() async {
        guard let phone = model.store.thisIPhone, let away = phone.putAway else { return }
        switch away.kind {
        case .archive:
            if let manifest = try? await PhonePackage.manifest() {
                let ids = PhonePackage.reminderIDs(in: manifest)
                if !ids.isEmpty { _ = try? await PhonePackage.reminders("release", ids) }
            }
            for host in model.store.hosts where host.joined == .archived { model.store.update(host.id) { $0.joined = .separate } }
        case .backup: break
        }
        // Undone on the computer while This iPhone was put away (decision 0105, step 4, 4a-2: an earlier combine's Undo too): those reminders come back now.
        if let giveBack = away.giveBack, !giveBack.isEmpty { _ = try? await PhonePackage.reminders("return", giveBack) }
        let reading = model.store.readingID == phone.id
        model.store.update(phone.id) { $0.putAway = nil }
        Log.workspace.info("combine this iPhone in use again from=\(away.kind.rawValue, privacy: .public) returned=\(away.giveBack?.count ?? 0)")
        // Decision 0083 (part 2b): open to read, it stays open, in use now: its page loads again where it was, without the read-only line (a link to
        // #/main would only change the page's address).
        if reading {
            model.store.select(phone.id)
            model.reload()
        }
    }

    func delete() async {
        await PhoneCore.shared.deleteEverything(model: model)
    }
}
