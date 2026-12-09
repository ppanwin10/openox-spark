// Decision 0085 (14b): coming back. When a computer answers again (its page says so, every 30 seconds while an away chat waits, and whenever the app
// opens), once the away agent has finished replying and nothing is being written in the away chat, the app adds its away space to it without asking (the
// person turned this on), with round 13's import: the chat as it is, memory to review, reminders handed over with one owner. Then the space is emptied,
// the away chat closes, and the computer opens at that chat: "{computer} is back. Your chat from while it was away is here now."
// Another device combining with the computer, or the computer gone again, means trying later; nothing is lost. An import that didn't finish (the app
// closed, or the computer went away again) is finished if it was committed, else taken back and started again.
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
                // Undone on the computer before the app finished: the messages went for good, as its Undo said.
                await emptySpace(id, space: space)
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
        let manifest = try await PhonePackage.manifest(core: core)
        guard manifest["away"] is [String: Any] else { throw PhoneCoreError.failed("the away space's package isn't marked away") }
        // Nothing in it (a chat that never got a message): the space just goes.
        guard !(manifest["items"] as? [[String: Any]] ?? []).isEmpty else {
            await emptySpace(id, space: space)
            return .done
        }
        // The away chat stops taking messages while it goes (what's written next goes to the computer).
        if shown?.id == id { shown = nil }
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
    /// next chat): the computer's card lists it, and the chat, which is there now, has what was asked for.
    private func finish(_ id: UUID, space: UUID, core: PhoneCore, importID: String, receipt: [String: Any]) async {
        let reminders = receipt["reminders"] as? [String: Any] ?? [:], away = receipt["away"] as? [String: Any]
        let taken = reminders["taken"] as? [String] ?? [], left = reminders["left"] as? [String] ?? []
        if !taken.isEmpty { _ = try? await PhonePackage.reminders("moved", taken, core: core) }
        let conversation = away?["conversation"] as? Int, leftOut = (away?["left"] as? Int ?? 0) + left.count
        if leftOut > 0 { Log.workspace.warning("away combine: the computer couldn't take \(leftOut) items; its card lists them") }
        let showing = shown?.id == id, inUse = model.store.selectedID == id
        await emptySpace(id, space: space)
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
}
