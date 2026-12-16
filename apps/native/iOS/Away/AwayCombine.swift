// Decision 0085 (14b): coming back. When a computer answers again (its page says so, every 30 seconds while an away chat waits, and whenever the app
// opens), once the away agent has finished replying and nothing is being written in the away chat, the app adds its away space to it without asking (the
// person turned this on), with round 13's import: the chat as it is, memory to review, reminders handed over with one owner. Then the space is emptied,
// the away chat closes, and the computer opens at that chat: "{computer} is back. Your chat from while it was away is here now."
// Another device combining with the computer, or the computer gone again, means trying later; nothing is lost. An import that didn't finish (the app
// closed, or the computer went away again) is finished if it was committed, else taken back and started again.
// Decision 0117 (4d; builds with OX_COMBINE_DIFFERENCE, and a computer whose receipt says what became of each item): the space is kept, with only what
// didn't reach the computer. From the package read to the end of the tidying the space takes nothing new: the import's job keeps what the package held,
// each item with its version there (`sending`); with the receipt in hand (`tidying`), the away chat, and the memory lines, goals, to-dos and skills that
// reached the computer (brought, or there already) leave the space, each only if it's still the version sent (one already gone counts as gone), and the
// reminders of the to-dos left go off on this iPhone again. With nothing left the space is emptied as before, otherwise kept; this time away ends either
// way. A computer before 4d, or an import begun by an older build, empties the space as before.
import Foundation
import OSLog
import WebKit

extension AwayCenter {
    /// What became of a try: done (or nothing to do), later (the computer can't take it now), or soon (its agent is replying, or a message is being written).
    enum Outcome { case done, later, soon }

    /// Every away chat waiting for its computer is tried now (at launch, on return to the app, and every 30 seconds while one waits).
    func checkAll() {
        guard Self.enabled else { return }
        for host in model.store.hosts where host.kind == .remote && (host.away?.chat != nil || host.away?.importing != nil) {
            Task { await combine(host.id) }
        }
        watch()
    }

    /// The 30-second check runs while an away chat waits for its computer (only while the app is open: iOS stops it in the background).
    func watch() {
        let waiting = model.store.hosts.contains { $0.kind == .remote && ($0.away?.chat != nil || $0.away?.importing != nil) }
        if waiting, watchTimer == nil {
            watchTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { _ in Task { @MainActor in AwayCenter.shared.checkAll() } }
        } else if !waiting {
            watchTimer?.invalidate()
            watchTimer = nil
        }
    }

    /// Adds the away space to its computer if it's back. One at a time for each computer; while its agent replies, tried again every 3 seconds.
    func combine(_ id: UUID) async {
        guard Self.enabled, !attempting.contains(id), let host = record(id), let away = host.away, away.space != nil, away.chat != nil || away.importing != nil else { return }
        attempting.insert(id)
        defer { attempting.remove(id) }
        // Decision 0117 (4d): a tidying cut off finishes first, on this iPhone alone; this time away ends with it.
        if await settle(id) { changed(id); watch(); return }
        // The computer first: only one that answers, and takes an away chat, stops this one taking messages (nothing changes while it's still away).
        guard let state = try? await (await ComputerAPI.of(host)).object("GET", "/api/combine", timeout: 10) else { return }
        guard state["away"] as? Bool == true else {
            Log.workspace.info("away combine waits: the computer can't take it yet")
            return
        }
        combining.insert(id)
        // Messages written meanwhile wait for the computer, which is back.
        changed(id)
        var said = false
        for _ in 0..<200 {
            let outcome: Outcome
            do { outcome = try await attempt(id) }
            catch {
                Log.workspace.info("away combine later: \(error.localizedDescription, privacy: .public)")
                outcome = .later
            }
            guard outcome == .soon else { break }
            if !said { Log.workspace.info("away combine waits: its agent is replying, or a message is being written"); said = true }
            try? await Task.sleep(for: .seconds(3))
        }
        combining.remove(id)
        changed(id)
        watch()
    }

    private func attempt(_ id: UUID) async throws -> Outcome {
        guard let host = record(id), let space = host.away?.space else { return .done }
        let core = awayCore(for: id, space: space), api = await ComputerAPI.of(host)
        // The computer, back, and able to take an away chat (an older OpenOx there can't yet: it waits for an update).
        let state = try await api.object("GET", "/api/combine", timeout: 10)
        guard state["away"] as? Bool == true else {
            Log.workspace.info("away combine waits: the computer can't take it yet")
            return .later
        }
        if let earlier = host.away?.importing {
            // Gone from the computer only when it says so; any other failure is a try for later (it may have committed).
            let found: [String: Any]?
            do { found = try await api.object("GET", "/api/combine/imports/\(earlier.id)", timeout: 30) }
            catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" { found = nil }
            switch found?["state"] as? String {
            case "committed", "committing":
                // Committed (or committing) before: its receipt is read back (committing again only answers with it), and it's finished here.
                let receipt = try await api.object("POST", "/api/combine/imports/\(earlier.id)/commit", json: ["upcoming": earlier.upcoming ?? []], timeout: 300)
                await finish(id, space: space, core: core, importID: earlier.id, receipt: receipt)
                return .done
            case "undone", "undoing":
                // Undone on the computer before the app finished: the messages went for good, as its Undo said. Decision 0117 (4d): the space is tidied
                // from the import's receipt, which the Undo didn't change.
                let tidied = await tidies(id, space: space, receipt: found?["receipt"] as? [String: Any] ?? [:])
                if !tidied { await emptySpace(id, space: space) }
                Log.workspace.info("away combine was undone on the computer import=\(earlier.id, privacy: .public)")
                return .done
            case "staging":
                _ = try await api.object("DELETE", "/api/combine/imports/\(earlier.id)", timeout: 30)
                fallthrough
            default:
                // Not going on there (taken back, dropped after a day, or never started): what was held for it is this space's again, and it starts again.
                if let held = earlier.held, !held.isEmpty { _ = try? await PhonePackage.reminders("return", held, core: core) }
                update(id) { $0.importing = nil }
                Log.workspace.info("away combine starts again import=\(earlier.id, privacy: .public)")
            }
        }
        // WR-78: its agent still replying, or a message being written in it: once that's done.
        if let chat = record(id)?.away?.chat, try await chatBusy(core, chat) { return .soon }
        if await drafting(id) { return .soon }
        // Decision 0117 (4d): the away page closes, then each item's version is read, both before the package: an edit made while it's read leaves an item
        // newer than its version, which then fails the version check and stays.
        var versions: Versions?
        if Self.keeps {
            if shown?.id == id { shown = nil }
            versions = await versionsNow(core: core)
            await editWhileRead(core: core)
        }
        let manifest = try await PhonePackage.manifest(core: core)
        guard manifest["away"] is [String: Any] else { throw PhoneCoreError.failed("the away space's package isn't marked away") }
        // Nothing in it (a chat that never got a message): the space just goes.
        guard let entries = manifest["items"] as? [[String: Any]] else { throw PhoneCoreError.failed("the away package has no item list") }
        guard !entries.isEmpty else {
            await emptySpace(id, space: space)
            return .done
        }
        // The away chat stops taking messages while it goes (what's written next goes to the computer).
        if shown?.id == id { shown = nil }
        // Decision 0117 (4d): what the package holds, each item with its version, kept with the import before anything of it is staged.
        let sent = versions.map { snapshot(of: entries, at: $0) }
        var started: [String: Any] = [:]
        for again in 0..<3 {
            let preview = try await api.object("POST", "/api/combine/preview", json: ["manifest": manifest], timeout: 60)
            do {
                started = try await api.object("POST", "/api/combine/imports", json: ["preview": preview["preview"] as? String ?? "", "keys": [String](), "name": "computer"],
                                               timeout: 60)
                break
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_busy" {
                Log.workspace.info("away combine later: another device is combining")
                return .later
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_unfinished" && again < 2 {
                // A start from this space whose answer was lost: it goes, and this one starts.
                let me = (manifest["device"] as? [String: Any])?["host"] as? String
                if let busy = (try? await api.object("GET", "/api/combine", timeout: 10))?["busy"] as? [String: Any], busy["host"] as? String == me, let other = busy["import"] as? String {
                    _ = try? await api.object("DELETE", "/api/combine/imports/\(other)", timeout: 30)
                }
            } catch let failure as ComputerAPI.Failure where failure.code == "combine_preview" && again < 2 {
                continue
            }
        }
        guard let importID = started["import"] as? String else { throw PhoneCoreError.failed("the computer didn't start the import") }
        var job = HostRecord.Away.Importing(id: importID)
        if let sent {
            job.phase = .sending
            job.sent = sent
            let versioned = Set(sent.map(\.source))
            job.kept = entries.compactMap { $0["id"] as? String }.filter { !versioned.contains($0) }
        }
        update(id) { $0.importing = job }
        Log.workspace.info("away combine import=\(importID, privacy: .public)")
        // What the computer still needs: the chat (and any skill), from the away core.
        let staged = try await api.object("GET", "/api/combine/imports/\(importID)", timeout: 30)
        let missing = staged["missing"] as? [String: Any] ?? [:]
        for item in missing["chats"] as? [String] ?? [] {
            let bytes = try await PhonePackage.chat(item, core: core)
            _ = try await api.request("PUT", "/api/combine/imports/\(importID)/chats/\(ComputerAPI.segment(item))", body: bytes, timeout: 120)
        }
        for item in missing["skills"] as? [String] ?? [] {
            let bytes = try await PhonePackage.skill(String(item.dropFirst("skill:".count)), core: core)
            _ = try await api.request("PUT", "/api/combine/imports/\(importID)/skills/\(ComputerAPI.segment(item))", body: bytes, contentType: "application/zip")
        }
        // One owner at a time: its reminders leave this iPhone before the commit; those still to come are the computer's to send.
        let ids = PhonePackage.reminderIDs(in: manifest)
        let held = ids.isEmpty ? [:] : try await PhonePackage.reminders("hold", ids, core: core)
        job.held = ids
        job.upcoming = held["upcoming"] as? [String] ?? []
        update(id) { $0.importing = job }
        let receipt = try await api.object("POST", "/api/combine/imports/\(importID)/commit", json: ["upcoming": job.upcoming ?? []], timeout: 300)
        stopHere("commit")
        await finish(id, space: space, core: core, importID: importID, receipt: receipt)
        return .done
    }

    /// Its agent is still replying in it.
    private func chatBusy(_ core: PhoneCore, _ chat: Int) async throws -> Bool {
        let (status, data) = try await core.request("GET", "/api/conversations/\(chat)")
        guard status == 200 else { return false }
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["busy"] as? Bool == true
    }

    /// Something is written in the away chat's message box (it shows): it isn't taken away.
    private func drafting(_ id: UUID) async -> Bool {
        guard shown?.id == id, let view = coverPage?.view else { return false }
        let text = try? await view.evaluateJavaScript("document.querySelector('[data-testid=\"composer-input\"]')?.value ?? ''") as? String
        return !(text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Committed: the reminders the computer took stop here for good, the space is emptied, and the computer opens at the chat (if it's the one in use, or
    /// its away chat showed), saying so. What a full store on the computer couldn't take isn't kept here (a kept space would send all of it again with its
    /// next chat): the computer's card lists it, and the chat, which is there now, has what was asked for. Decision 0117 (4d): with a receipt that says what
    /// became of each item, what didn't reach the computer stays in the space instead, for the next return.
    private func finish(_ id: UUID, space: UUID, core: PhoneCore, importID: String, receipt: [String: Any]) async {
        let reminders = receipt["reminders"] as? [String: Any] ?? [:], away = receipt["away"] as? [String: Any]
        let taken = reminders["taken"] as? [String] ?? [], left = reminders["left"] as? [String] ?? []
        if !taken.isEmpty { _ = try? await PhonePackage.reminders("moved", taken, core: core) }
        let conversation = away?["conversation"] as? Int, leftOut = (away?["left"] as? Int ?? 0) + left.count
        if leftOut > 0 { Log.workspace.warning("away combine: the computer couldn't take \(leftOut) items; its card lists them") }
        let showing = shown?.id == id, inUse = model.store.selectedID == id
        let tidied = await tidies(id, space: space, receipt: receipt)
        if !tidied { await emptySpace(id, space: space) }
        Log.workspace.info("away combined import=\(importID, privacy: .public) chat=\(conversation ?? -1)")
        guard let host = record(id) else { return }
        if showing || inUse, let conversation, let url = URL(string: "#/c/\(conversation)", relativeTo: host.home)?.absoluteURL { model.open(url, in: host) }
        model.show(String(localized: "\(host.name) is back. Your chat from while it was away is here now."))
    }

    /// The away space goes (its core, data, device token, reminders and pages' data); the computer keeps its switch, its agent's name and the offer answered.
    private func emptySpace(_ id: UUID, space: UUID) async {
        if shown?.id == id { shown = nil }
        update(id) { away in away.space = nil; away.chat = nil; away.since = nil; away.waiting = nil; away.importing = nil }
        applied.removeValue(forKey: space)
        await PhoneCore.away(space).delete()
        let data = WebsiteData.store(for: space)
        await data.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        await WebsiteData.remove(space)
        changed(id)
        watch()
    }

    /// Decision 0117 (4d): the space is tidied rather than emptied when the receipt says what became of each item and the job kept what it sent (false: a
    /// build without the setting, a computer before 4d, or an import begun by an older build).
    private func tidies(_ id: UUID, space: UUID, receipt: [String: Any]) async -> Bool {
        guard Self.keeps, let job = record(id)?.away?.importing, job.phase != nil, job.sent != nil, let raw = receipt["items"] else { return false }
        guard let items = raw as? [String: Any], let brought = items["brought"] as? [String], let already = items["already"] as? [String],
              let remaining = items["left"] as? [[String: Any]], remaining.allSatisfy({ $0["source"] is String }) else {
            Log.workspace.warning("away receipt incomplete; keeping the space")
            await keepSpace(id, space: space)
            return true
        }
        let left = remaining.compactMap { entry in
            (entry["source"] as? String).map { HostRecord.Away.Importing.Left(source: $0, why: entry["why"] as? String ?? "") }
        }
        update(id) { away in
            away.importing?.items = HostRecord.Away.Importing.Items(brought: brought, already: already, left: left)
            away.importing?.phase = .tidying
        }
        stopHere("tidying")
        await settle(id)
        return true
    }

    /// Decision 0117 (4d): a tidying in the job (just begun, or cut off by a relaunch) runs to its end, one at a time for each computer, and whatever waits
    /// for the away chat waits for it. True when there was one.
    @discardableResult
    func settle(_ id: UUID) async -> Bool {
        if let running = tidyings[id] { await running.value; return true }
        guard Self.keeps, let away = record(id)?.away, away.importing?.phase == .tidying, let space = away.space else { return false }
        let task = Task { await tidy(id, space: space) }
        tidyings[id] = task
        await task.value
        tidyings[id] = nil
        return true
    }

    /// Decision 0117 (4d): what reached the computer leaves the space, from the job alone (the computer isn't needed): the away chat; the memory lines of each
    /// source, as whole lines, while the memory is the version sent; the goals, to-dos and skills, each only if it's still the version sent. One already gone
    /// counts as gone; one changed since stays. Each answer is kept as it comes, so a tidying cut off goes on where it stopped and counts each once. Then the
    /// reminders of the to-dos left for a full store go off on this iPhone again (one left as too long was found there, and the computer's reminds: it stays
    /// held, and the next return holds it again), and this time away ends: the space emptied if nothing is left in it, else kept.
    private func tidy(_ id: UUID, space: UUID) async {
        guard let job = record(id)?.away?.importing, let items = job.items, let sent = job.sent else { return }
        let core = awayCore(for: id, space: space), done = Set((job.tidied ?? []) + (job.kept ?? []))
        let reached = Set(items.brought + items.already).subtracting(items.left.map(\.source))
        let pending = sent.filter { !$0.version.isEmpty && reached.contains($0.source) && !done.contains($0.source) }
        let chats: [[HostRecord.Away.Importing.Sent]] = pending.filter { $0.source.hasPrefix("chat:") }.map { [$0] }
        let lines = pending.filter { $0.source.hasPrefix("memory:") }
        let others: [[HostRecord.Away.Importing.Sent]] = pending.filter { !$0.source.hasPrefix("chat:") && !$0.source.hasPrefix("memory:") }.map { [$0] }
        for step in chats + (lines.isEmpty ? [] : [lines]) + others {
            if tidyPause > 0 { try? await Task.sleep(for: .seconds(tidyPause)) }
            let gone: Bool?
            if step[0].source.hasPrefix("memory:") { gone = await removeLines(step, core: core) } else { gone = await remove(step[0], core: core) }
            guard let gone else { Log.workspace.warning("away tidying waits: no answer for \(step.count) items"); return }
            if gone { stopHere("halfway") }
            update(id) { away in
                guard var job = away.importing else { return }
                if gone { job.tidied = (job.tidied ?? []) + step.map(\.source) } else { job.kept = (job.kept ?? []) + step.map(\.source) }
                away.importing = job
            }
            for entry in step { Log.workspace.info("away tidied \(gone ? "gone" : "kept", privacy: .public) \(entry.source, privacy: .public)") }
        }
        let full = Set(items.left.compactMap { $0.why == "full" && $0.source.hasPrefix("todo:") ? String($0.source.dropFirst("todo:".count)) : nil })
        let back = (job.held ?? []).filter { full.contains($0) }
        if !back.isEmpty, (try? await PhonePackage.reminders("release", back, core: core)) == nil { Log.workspace.warning("away tidying waits: reminders"); return }
        guard let away = record(id)?.away, away.space == space, let finished = away.importing, finished.id == job.id else { return }
        let tidied = Set(finished.tidied ?? []), kept = finished.kept ?? []
        let complete = !sent.isEmpty && reached.isSubset(of: sent.map(\.source)) && sent.allSatisfy { entry in
            guard !entry.version.isEmpty else { return false }
            if reached.contains(entry.source) { return tidied.contains(entry.source) }
            return entry.source.hasPrefix("todo:") && entry.completed == true
        }
        Log.workspace.info("away tidying done left=\(items.left.count) kept=\(kept.count) complete=\(complete)")
        if complete && items.left.isEmpty && kept.isEmpty { await emptySpace(id, space: space) } else { await keepSpace(id, space: space) }
    }

    /// One item of the tidying: true when it's gone from the space (or was already), false when it changed since it was sent or isn't one the tidying knows
    /// (it stays), nil without an answer (the tidying goes on later).
    private func remove(_ entry: HostRecord.Away.Importing.Sent, core: PhoneCore) async -> Bool? {
        let source = entry.source, id = String(source.drop { $0 != ":" }.dropFirst())
        do {
            if source.hasPrefix("chat:"), let chat = source.split(separator: ":").last.flatMap({ Int($0) }) {
                let (status, _) = try await core.request("GET", "/api/conversations/\(chat)")
                if status == 404 { return true }
                guard status == 200 else { return nil }
                return answered(try await core.request("DELETE", "/api/conversations/\(chat)").0)
            }
            if source.hasPrefix("goal:") || source.hasPrefix("todo:") {
                guard let revision = Int(entry.version) else { return false }
                let path = source.hasPrefix("goal:") ? "/api/goals/" : "/api/todos/"
                return answered(try await core.request("DELETE", path + ComputerAPI.segment(id), json: ["expectedRevision": revision]).0)
            }
            if source.hasPrefix("skill:") {
                let (status, data) = try await core.request("GET", "/api/skills/\(ComputerAPI.segment(id))")
                if status == 404 { return true }
                guard status == 200 else { return nil }
                guard ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["revision"] as? String == entry.version else { return false }
                return answered(try await core.request("DELETE", "/api/skills/\(ComputerAPI.segment(id))").0)
            }
        } catch { return nil }
        return false
    }

    /// The memory lines of these sources, as whole lines, while the memory is the version sent; once none is left, gone whatever the version.
    private func removeLines(_ lines: [HostRecord.Away.Importing.Sent], core: PhoneCore) async -> Bool? {
        guard let revision = lines.first?.version,
              let answer = try? await core.request("POST", "/api/combine/package/memory", json: ["sources": lines.map(\.source), "revision": revision]) else { return nil }
        return (200..<300).contains(answer.0) ? true : answer.0 == 409 ? false : nil
    }

    /// A delete's status as the tidying counts it: gone (or gone already), changed since, or no answer.
    private func answered(_ status: Int) -> Bool? { (200..<300).contains(status) || status == 404 ? true : status == 409 ? false : nil }

    /// Decision 0117 (4d): the away space's versions: the memory's revision, each goal's and to-do's, and each of the person's own skills' (by name).
    typealias Versions = (memory: String?, goals: [String: Int], todos: [String: Int], skills: [String: String])

    /// Decision 0117 (4d): the versions in the space, read before its package (the away page closed): what changes meanwhile is newer than its version. One
    /// that can't be read has none, so its item stays after the return.
    private func versionsNow(core: PhoneCore) async -> Versions {
        func object(_ path: String) async -> [String: Any] {
            (try? await PhonePackage.call("GET", path, core: core)).flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] } ?? [:]
        }
        func revisions(_ path: String, _ key: String) async -> [String: Int] {
            Dictionary((await object(path)[key] as? [[String: Any]] ?? []).compactMap { item in (item["id"] as? String).flatMap { id in (item["revision"] as? Int).map { (id, $0) } } },
                       uniquingKeysWith: { first, _ in first })
        }
        var skills: [String: String] = [:]
        for name in (await object("/api/skills")["skills"] as? [[String: Any]] ?? []).compactMap({ $0["deletable"] as? Bool == true ? $0["name"] as? String : nil }) {
            skills[name] = await object("/api/skills/\(ComputerAPI.segment(name))")["revision"] as? String
        }
        let memory = (await object("/api/review")["memory"] as? [String: Any])?["revision"] as? String
        let goals = await revisions("/api/goals", "goals"), todos = await revisions("/api/todos", "todos")
        return (memory: memory, goals: goals, todos: todos, skills: skills)
    }

    /// Decision 0117 (4d): each item of the package with its version: a chat by its fingerprint there, the memory, goals, to-dos and skills by the versions
    /// read before it. One with no version read (made meanwhile) isn't removed after the return.
    private func snapshot(of entries: [[String: Any]], at versions: Versions) -> [HostRecord.Away.Importing.Sent] {
        entries.compactMap { item in
            guard let source = item["id"] as? String else { return nil }
            let id = String(source.drop { $0 != ":" }.dropFirst())
            let version: String? = switch item["kind"] as? String {
            case "chat": item["fingerprint"] as? String
            case "memory": versions.memory
            case "goal": versions.goals[id].map { String($0) }
            case "todo": versions.todos[id].map { String($0) }
            case "skill": versions.skills[id]
            default: nil
            }
            return version.map { HostRecord.Away.Importing.Sent(source: source, version: $0, completed: item["completed"] as? Bool) }
        }
    }

    /// Decision 0117 (4d): the space stays with what's left in it, for the next time away's return; this time away ends (its chat, since, Wait and import),
    /// so nothing goes to the computer again while it's here, and the core closes until it's needed.
    private func keepSpace(_ id: UUID, space: UUID) async {
        if shown?.id == id { shown = nil }
        update(id) { away in away.chat = nil; away.since = nil; away.waiting = nil; away.importing = nil }
        await PhoneCore.away(space).close()
        changed(id)
        watch()
        Log.workspace.info("away space kept")
    }

    /// A test build's stop (`-OXAwayStop commit`, after the commit's answer; `tidying`, once the receipt is kept; `halfway`, after the tidying's first
    /// removal, before its answer is kept): the app ends there, as if closed at that moment (OA-23). Never in a release build.
    private func stopHere(_ point: String) {
        #if DEBUG
        if UserDefaults.standard.string(forKey: "OXAwayStop") == point { Log.workspace.info("away stop=\(point, privacy: .public)"); exit(0) }
        #endif
    }

    /// A test build's edit while the package is read (`-OXAwayEditWhileRead <a to-do's title>`): that to-do's notes change after its version was read, as an
    /// edit made meanwhile would, so the tidying's version check keeps it in the space (OA-23). Never in a release build.
    private func editWhileRead(core: PhoneCore) async {
        #if DEBUG
        guard let title = UserDefaults.standard.string(forKey: "OXAwayEditWhileRead"), let data = try? await PhonePackage.call("GET", "/api/todos", core: core),
              let todos = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["todos"] as? [[String: Any]],
              let todo = todos.first(where: { $0["title"] as? String == title }), let id = todo["id"] as? String, let revision = todo["revision"] as? Int else { return }
        let status = (try? await core.request("PATCH", "/api/todos/\(ComputerAPI.segment(id))", json: ["expectedRevision": revision, "notes": "Edited while it was read"]))?.0
        Log.workspace.info("away edited while read todo:\(id, privacy: .public) status=\(status ?? -1)")
        #endif
    }

    /// A test build's pause before each step of the tidying (`-OXAwayTidyPause <seconds>`), so a message can be sent while it holds the space (OA-23).
    private var tidyPause: Double {
        #if DEBUG
        UserDefaults.standard.double(forKey: "OXAwayTidyPause")
        #else
        0
        #endif
    }
}
