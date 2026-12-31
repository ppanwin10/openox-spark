import Foundation

@main
struct AgentJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, peer, connection, work, action: String
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let directory = URL(fileURLWithPath: input.work)
        guard HostAddress.isLoopback(input.origin), directory.lastPathComponent.hasPrefix("native-agent-") else { throw HostProbeError.wrongHost }
        func paired(_ value: String) async throws -> WorkspaceClient {
            let pair = value.split(separator: "=", maxSplits: 1)
            let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
            let api = ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
            return try await WorkspaceClient.connect(api, expectedConnection: input.connection)
        }
        let client = try await paired(input.cookie), initial = try await client.index()
        if input.action == "setup" || input.action == "setup-off" {
            let enabled = input.action == "setup"
            guard initial.setupSettings == enabled, initial.setupUsage == enabled else { throw WorkspaceClient.Issue.incompatible }
            if enabled {
                let peer = try await paired(input.peer)
                let page = try await client.localSetup(), second = try await peer.localSetup()
                let sources = try await client.repositorySources()
                guard sources.map(\.id) == ["bundled", "local"], sources[0].services > 0,
                      page.review.name == second.review.name, page.review.scope.device != second.review.scope.device,
                      page.host.name == "Models fixture", !page.local, !page.outside else { throw WorkspaceClient.Issue.incompatible }
                do {
                    _ = try await client.renameWorkspace("Other device", reviewed: second)
                    preconditionFailure("Used the other device’s review")
                } catch WorkspaceClient.Issue.replaced {}
                let result = try await client.renameWorkspace("Garden", reviewed: page)
                guard result.review.name == "Garden", result.review.revision != page.review.revision else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    _ = try await peer.renameWorkspace("Stale", reviewed: second)
                    preconditionFailure("Replaced a newer name")
                } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
                guard try await peer.localSetup().review.name == "Garden" else { throw WorkspaceClient.Issue.unconfirmed }
            }
            print(input.action)
            return
        }
        if input.action == "data" || input.action == "data-off" {
            guard initial.dataSettings == (input.action == "data") else { throw WorkspaceClient.Issue.incompatible }
            if initial.dataSettings {
                let peer = try await paired(input.peer)
                let overview = try await client.dataOverview(), other = try await peer.dataOverview()
                guard !overview.resetPending, overview.caller.device != other.caller.device else { throw WorkspaceClient.Issue.replaced }
                let rows = try await client.archivedChats()
                guard rows.count == 1, let original = rows.first, original.title == "Terrace",
                      original.review?.scope == overview.caller else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    try await peer.unarchive(original)
                    preconditionFailure("Used a different device’s review")
                } catch WorkspaceClient.Issue.replaced {}
                do {
                    try await client.unarchive(original)
                    preconditionFailure("Expected an interrupted reply")
                } catch let failure as ComputerAPI.Failure where failure.status == 503 {}
                guard try await client.isUnarchived(original), try await client.archivedChats().isEmpty,
                      try await peer.chatList().contains(where: { $0.id == original.id }) else { throw WorkspaceClient.Issue.unconfirmed }
            }
            print(input.action)
            return
        }
        if input.action.hasPrefix("access-") {
            let edit = input.action == "access-edit"
            guard initial.accessPanels == (input.action != "access-off") else { throw WorkspaceClient.Issue.incompatible }
            let listed = try await client.deviceList(), rules = try await client.permissionInventory()
            let phone = listed.devices.first { $0.id == listed.current }!
            let duplicates = listed.devices.filter { $0.name == phone.name }
            guard duplicates.count == 2, listed.current == client.device,
                  duplicates[0].id != duplicates[1].id, listed.displayName(duplicates[0]) != listed.displayName(duplicates[1]),
                  listed.devices.first(where: { $0.kind == .local })?.id == "local-host",
                  (rules.publicLookup == true) == edit, (rules.nativeEdit != nil) == edit,
                  rules.groups.first(where: { $0.id == .connectors })?.count == rules.objects["connectors"]?.count
            else { throw WorkspaceClient.Issue.unconfirmed }
            print(input.action)
            return
        }
        if input.action == "store" || input.action == "store-off" {
            guard initial.storeSettings == (input.action == "store") else { throw WorkspaceClient.Issue.incompatible }
            if !initial.storeSettings { print(input.action); return }
            let peer = try await paired(input.peer)
            let list = try await client.storeOverview(), second = try await peer.storeOverview()
            guard list.macLogin == .off, list.scope.device != second.scope.device, list.passwords == second.passwords,
                  list.passwords.count == 1, let website = list.passwords.first, website.site.hasSuffix(".example.invalid"),
                  website.revision == 1, website.connectedServices == 0 else { throw WorkspaceClient.Issue.unconfirmed }
            print(website.settingsPath)
            return
        }
        if input.action == "folders" || input.action == "folders-off" {
            guard initial.connectorSettings == (input.action == "folders"), initial.folderSettings == initial.connectorSettings
            else { throw WorkspaceClient.Issue.incompatible }
            if initial.folderSettings {
                let peer = try await paired(input.peer)
                let before = try await client.sharedFolders(), other = try await peer.sharedFolders()
                let home = try await client.folderLocation("~", in: before)
                guard home.target == nil, home.folders.map(\.name) == ["Documents"] else { throw WorkspaceClient.Issue.unconfirmed }
                let docs = try await client.folderLocation(home.folders[0].path, in: before)
                let place = try await client.folderLocation(docs.folders[0].path, in: before)
                let saved = try await client.changeFolder(.add(place, .readOnly), in: before)
                guard let item = saved.folders.first, item.display == "~/Documents/Trail notes", item.access == .readOnly else {
                    throw WorkspaceClient.Issue.unconfirmed
                }
                do {
                    _ = try await peer.folderLocation(item.display, in: other)
                    preconditionFailure("Adopted a changed list")
                } catch WorkspaceClient.Issue.unconfirmed {}
                let updated = try await peer.sharedFolders()
                let current = try await peer.folderLocation(item.display, in: updated)
                let changed = try await peer.changeFolder(.edit(updated.folders[0], current, .readWrite), in: updated)
                guard changed.folders.first?.access == .readWrite else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    _ = try await client.changeFolder(.stop(item), in: saved)
                    preconditionFailure("Removed a newer grant")
                } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
                let latest = try await client.sharedFolders()
                let stopped = try await client.changeFolder(.stop(latest.folders[0]), in: latest)
                guard stopped.folders.isEmpty else { throw WorkspaceClient.Issue.unconfirmed }
            }
            print(input.action)
            return
        }
        if input.action.hasPrefix("browser-") {
            guard initial.browserSettings == (input.action != "browser-off"),
                  initial.shoppingSettings == (input.action == "browser-both") else { throw WorkspaceClient.Issue.incompatible }
            if initial.browserSettings {
                let peer = try await paired(input.peer), original = try await client.webSearch()
                guard original.engine == .auto else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    _ = try await client.chooseSearch(.brave, in: original)
                    preconditionFailure("Selected an unavailable engine")
                } catch WorkspaceClient.Issue.incompatible {}
                let other = try await peer.webSearch()
                do {
                    _ = try await client.chooseSearch(.browser, in: other)
                    preconditionFailure("Used another device's review")
                } catch WorkspaceClient.Issue.replaced {}
                _ = try await peer.chooseSearch(.browser, in: other)
                do {
                    _ = try await client.chooseSearch(.browser, in: original)
                    preconditionFailure("Used a stale search choice")
                } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
                guard try await client.webSearch().engine == .browser else { throw WorkspaceClient.Issue.unconfirmed }
                if initial.shoppingSettings {
                    let old = try await client.shopping()
                    let disabled = try await client.changeShopping(.store(.ebay, false), in: old)
                    guard disabled.sources.ebay.keySaved, !disabled.sources.ebay.enabled else { throw WorkspaceClient.Issue.unconfirmed }
                    _ = try await client.changeShopping(.postcode("02108"), in: disabled)
                    guard try await peer.shopping().postcode == "02108" else { throw WorkspaceClient.Issue.unconfirmed }
                }
            }
            print(input.action)
            return
        }
        if input.action == "routines" {
            let peer = try await paired(input.peer), first = try await client.routines()
            guard initial.routineSettings, first.map(\.kind) == [.morning, .evening], !first[0].enabled else {
                throw WorkspaceClient.Issue.incompatible
            }
            let morning = try await client.changeRoutine(first[0], .enabled(true), language: "en")
            let second = try await peer.routines()
            let edited = try await peer.changeRoutine(second[0], .details(time: "08:15", city: "Portland"), language: "en")
            guard morning.scheduleId == edited.scheduleId, edited.city == "Portland" else { throw WorkspaceClient.Issue.unconfirmed }
            do {
                _ = try await client.changeRoutine(morning, .enabled(false), language: "en")
                preconditionFailure("Overwrote a peer edit")
            } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
            let current = try await client.routines()
            let paused = try await client.changeRoutine(current[0], .enabled(false), language: "zh-Hans")
            guard !paused.enabled, paused.language == "en" else { throw WorkspaceClient.Issue.unconfirmed }
            let evening = try await client.changeRoutine(current[1], .enabled(true), language: "zh-Hans")
            do {
                _ = try await client.changeRoutine(evening, .details(time: "20:15", city: "Tokyo"), language: "en")
                preconditionFailure("Added weather to the wrap-up")
            } catch WorkspaceClient.Issue.incompatible {}
            let updated = try await client.changeRoutine(evening, .details(time: "20:15", city: nil), language: "zh-Hans")
            try await client.requestRoutine(updated)
            print(input.action)
            return
        }
        if input.action == "reminders" || input.action == "reminders-off" {
            guard initial.notificationSettings == (input.action == "reminders") else { throw WorkspaceClient.Issue.incompatible }
            if initial.notificationSettings {
                let peer = try await paired(input.peer)
                let old = try await client.reminderPreference(), other = try await peer.reminderPreference()
                guard old.time == nil, old.scope.device != other.scope.device else { throw WorkspaceClient.Issue.replaced }
                do {
                    _ = try await client.setReminderTime("24:05", replacing: old)
                    preconditionFailure("Accepted an impossible time")
                } catch WorkspaceClient.Issue.incompatible {}
                do {
                    _ = try await client.setReminderTime("08:45", replacing: other)
                    preconditionFailure("Accepted a peer review")
                } catch WorkspaceClient.Issue.replaced {}
                let set = try await peer.setReminderTime("00:00", replacing: other)
                guard set.time == "00:00" else { throw WorkspaceClient.Issue.unconfirmed }
                do {
                    _ = try await client.setReminderTime("09:00", replacing: old)
                    preconditionFailure("Overwrote a later setting")
                } catch let failure as ComputerAPI.Failure where failure.status == 409 {}
                let current = try await client.reminderPreference()
                let clear = try await client.setReminderTime(nil, replacing: current)
                let confirmed = try await peer.reminderPreference()
                guard current.time == "00:00", clear.time == nil, confirmed.time == nil else { throw WorkspaceClient.Issue.unconfirmed }
            }
            print(input.action)
            return
        }
        if input.action == "settings-references" {
            let links = WorkspaceClient.SettingsSection.allCases.compactMap { initial.reference(for: $0)?.absoluteString }
            print(String(decoding: try JSONEncoder().encode(links), as: UTF8.self))
            return
        }
        if input.action == "language" {
            guard let general = initial.settingsSections.first, let voice = initial.settingsSections.first(where: { $0 == .voice }),
                  let approval = WorkspaceClient.Chat.Approval(rawValue: "Approve once") else { throw WorkspaceClient.Issue.incompatible }
            let en = WorkspaceStrings(language: .en), zh = WorkspaceStrings(language: .chinese)
            func labels(_ ui: WorkspaceStrings) -> [String] {
                [general.title(ui), voice.title(ui), WorkspaceClient.ModelIssue.missing.title(ui),
                 WorkspaceClient.modelLevelName("xhigh", levels: ["xhigh"], ui: ui), approval.label(site: false, ui: ui),
                 approval.rawValue, ui.error(WorkspaceClient.Issue.unconfirmed)]
            }
            print(String(decoding: try JSONEncoder().encode([labels(en), labels(zh), labels(en)]), as: UTF8.self))
            return
        }
        if input.action == "settings" || input.action == "previous-settings" {
            if input.action == "settings" {
                let peer = try await paired(input.peer)
                let first = try await client.voiceSettings()
                try await peer.setVoiceEngine("browser")
                do {
                    try await client.setVoiceEngine("browser", replacing: first.engine)
                    preconditionFailure("Used a stale voice selection")
                } catch WorkspaceClient.Issue.replaced {}
                let latest = try await client.voiceSettings()
                precondition(latest.engine == "browser")
                try await client.setVoiceEngine("auto", replacing: latest.engine)
                let restored = try await peer.voiceSettings()
                precondition(restored.engine == first.engine)
            }
            print(String(decoding: try JSONEncoder().encode(initial.settingsSections.map(\.rawValue)), as: UTF8.self))
            return
        }
        if input.action == "documents" {
            let peer = try await paired(input.peer)
            let cards = try await client.identityEntries()
            guard initial.polishedIdentity, let soul = cards.first(where: { $0.id == "soul" }),
                  let memory = cards.first(where: { $0.id == "memory" }) else { throw WorkspaceClient.Issue.incompatible }
            let guidance = "Lead with the route.\r\nUse short sentences."
            try await peer.saveIdentity(soul, text: guidance)
            try await peer.saveIdentity(memory, text: "Walk by the river.")
            let source = try await client.identityOriginal(soul)
            let current = try await client.identityOriginal(memory)
            precondition(source.id == soul.id && source.detail.utf8.elementsEqual(guidance.utf8) && source.revision != soul.revision)
            precondition(current.id == memory.id && current.detail == "Walk by the river." && current.revision != memory.revision)
            do {
                _ = try await client.identityOriginal(.init(id: "soul", title: "Soul", detail: "Display only"))
                preconditionFailure("A display-only row became editable")
            } catch WorkspaceClient.Issue.incompatible {}
            do {
                try await client.saveIdentity(memory, text: "Outdated", checked: true)
                preconditionFailure("Saved against the earlier preview")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            do {
                try await client.saveIdentity(current, text: "Meet at the bridge.", checked: true)
                preconditionFailure("Accepted a mismatched original receipt")
            } catch WorkspaceClient.Issue.unconfirmed {}
            let verified = try await client.identityOriginal(current)
            precondition(verified.detail == "Meet at the bridge." && verified.revision != current.revision)
            print(input.action)
            return
        }
        if input.action == "browsers" {
            let peer = try await paired(input.peer)
            let pages = try await client.browserTasks()
            guard initial.agentTabs == [.activity, .approvals, .browsers, .identity], pages.count == 2,
                  let item = pages.first, item.name == "Riverside", !item.readOnly,
                  let reader = pages.last, reader.name == "Report", reader.readOnly else { throw WorkspaceClient.Issue.incompatible }
            for page in [item, reader] {
                let group = try await client.browserPage(page, includingTabs: true)
                precondition(group.page == page && group.tabs == pages)
            }
            do {
                try await client.browserInput(.init(type: .reload), in: reader)
                preconditionFailure("Reading is view-only")
            } catch WorkspaceClient.Issue.browserChanged {}
            let image = try await client.browserThumbnail(item)
            precondition(image.width > 0 && image.height > 0)
            try await client.watchBrowser(item, width: 390, height: 640, mobile: true) { frame in
                precondition(frame.width > 0 && frame.height > 0)
                try await client.browserInput(.init(type: .tap, x: 0.5, y: 0.5), in: item)
                return false
            }
            let created = try await client.newBrowser()
            precondition(created.id != item.id && created.conversationId != item.conversationId && created.name.hasSuffix(" Browser"))
            let single = try await client.browserPage(created, includingTabs: true)
            precondition(single.tabs == [created])
            let newChat = try await peer.chat(created.conversationId)
            precondition(newChat.summary.id == created.conversationId && !newChat.busy && newChat.summary.mainChat != true)
            let checked = try await peer.browserTasks()
            precondition(Set(checked.map(\.id)) == [item.id, reader.id, created.id])
            try await client.closeBrowser(created)
            do {
                _ = try await peer.reviewBrowser(created)
                preconditionFailure("A closed page cannot supply a draft")
            } catch let error as ComputerAPI.Failure where error.status == 404 {}
            print(input.action)
            return
        }
        if input.action == "skills" {
            let peer = try await paired(input.peer)
            let catalog = try await client.skillCatalog()
            precondition(initial.nativeSkillSheet && catalog.groups.map(\.id) == ["learned", "profile", "system"] && catalog.fromChats)
            precondition(Set(catalog.groups[0].items.map(\.name)) == ["garden-guide", "trail-site"])
            guard let learned = catalog.groups[0].items.first(where: { $0.name == "garden-guide" }),
                  learned.learned?.uses == 3, learned.title == "A day in the garden",
                  let personal = catalog.skills.first(where: { $0.name == "walk-list" }),
                  let builtIn = catalog.skills.first(where: { $0.name == "checkout" }) else { throw WorkspaceClient.Issue.incompatible }
            precondition(catalog.groups[0].items.contains { $0.name == "trail-site" && $0.learned?.site == "trails.example" })
            precondition(!builtIn.removable && personal.removable && learned.removable)
            try await client.setSkill(learned, enabled: false)
            let paused = try await peer.skillCatalog()
            guard let other = paused.skills.first(where: { $0.name == learned.name }), !other.enabled else { throw WorkspaceClient.Issue.replaced }
            try await peer.setSkill(other, enabled: true)
            let original = try await peer.skill(personal.name)
            try await peer.updateSkill(original, description: "Updated walk", instructions: original.instructions)
            do {
                try await client.setSkill(personal, enabled: false)
                preconditionFailure("Changed a replacement skill")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            do {
                _ = try await WorkspaceClient.SkillFile.read(directory.appending(path: "large.skill"))
                preconditionFailure("Accepted an oversized skill")
            } catch WorkspaceClient.Issue.skillFile {}
            let file = try await WorkspaceClient.SkillFile.read(directory.appending(path: "notes.md"))
            try Data("not the selected bytes".utf8).write(to: directory.appending(path: "notes.md"))
            let name = try await client.importSkill(file)
            let saved = try await peer.skill(name)
            precondition(saved.personal && saved.name == "walk-notes" && saved.instructions == "List the meeting point.")
            do {
                _ = try await client.importSkill(file)
                preconditionFailure("Replaced an existing skill")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            try await client.deleteSkill(saved)
            print(input.action)
            return
        }
        if input.action == "cards" {
            let all = try await client.library(.library, filter: .init(sort: .name))
            let recent = all.recentSpaces(at: .now)
            precondition(all.rows.map(\.title) == ["Archive", "Brook", "Lost", "Walk", "Walk", "Zebra"])
            precondition(all.rows[2].missing && recent.map(\.body) == ["first", "second", "third"])
            precondition(Set(recent.map(\.id)).count == 3 && recent.allSatisfy { row in
                row.path == "spaces/" + row.id && all.rows.contains { $0.id == row.id && $0.body == row.body }
            })
            precondition(all.recentSpaces(at: .now.addingTimeInterval(36 * 3600)).map(\.body) == ["first", "second"])
            let matches = try await client.library(.library, filter: .init(query: "Walk"))
            precondition(matches.rows.count == 2 && matches.recentSpaces(at: .now).isEmpty)
            let restored = try await client.library(.library, filter: .init(query: "  "))
            precondition(restored.recentSpaces(at: .now).map(\.id) == recent.map(\.id))
            print(input.action)
            return
        }
        if input.action == "library" {
            let peer = try await paired(input.peer)
            let first = try await client.library(.documents, filter: .init())
            let path = "artifacts/Coast + 海/Track.md"
            precondition(first.rows.count == 60 && !first.rows.contains { $0.document == path })
            let coast = try await client.library(.documents, filter: .init(query: "Coast + 海"))
            guard coast.total == 1, coast.cursor == nil, let row = coast.rows.first,
                  row.document == path, row.libraryFile?.path == path else { throw WorkspaceClient.Issue.replaced }
            let text = try await client.document(path)
            precondition(text.text == "The original sea walk")
            let duplicates = try await client.library(.documents, filter: .init(query: "Track.md"))
            precondition(duplicates.total == 2 && Set(duplicates.rows.map(\.id)).count == 2)
            let spaces = try await client.library(.library, filter: .init(query: "field-notes.html", sort: .name))
            precondition(spaces.rows.map(\.title) == ["Reading list", "Trail maps", "Trail maps"])
            let empty = try await client.library(.documents, filter: .init(query: "The original sea walk"))
            precondition(empty.rows.isEmpty && empty.total == 0 && empty.cursor == nil)
            let stops = WorkspaceClient.LibraryFilter(query: "/Stops/", sort: .name)
            let start = try await client.library(.documents, filter: stops)
            precondition(start.total == 61 && start.rows.count == 60 && start.cursor != nil)
            let all = try await client.library(.documents, filter: stops, after: start)
            precondition(all.cursor == nil && all.rows.map(\.title) == (0...60).map { String(format: "Stop-%02d.md", $0) })
            for filter in [WorkspaceClient.LibraryFilter(query: "/Stops/"), .init(query: "Track", sort: .name)] {
                do {
                    _ = try await client.library(.documents, filter: filter, after: start)
                    throw WorkspaceClient.Issue.incompatible
                } catch WorkspaceClient.Issue.replaced {}
            }
            let last = try await peer.document("artifacts/Stops/Stop-60.md")
            try await peer.saveDocument(last, text: "Changed by the other reader")
            do {
                _ = try await client.library(.documents, filter: stops, after: start)
                throw WorkspaceClient.Issue.incompatible
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            let refreshed = try await client.library(.documents, filter: .init(query: "/Stops/"))
            precondition(refreshed.rows.first?.title == "Stop-60.md" && refreshed.total == 61)
            print(input.action)
            return
        }
        if input.action == "spaces" {
            let rows = try await client.collection(.library).rows
            precondition(rows.count == 3)
            var revisions = Set<String>()
            for row in rows {
                guard let item = initial.spaces["space:" + row.id], item.name == row.title,
                      row.path == "spaces/" + row.id, item.icon == row.spaceIcon else { throw WorkspaceClient.Issue.incompatible }
                if row.title == "Reading list" {
                    precondition(item.icon == nil)
                } else {
                    guard let mark = item.icon, mark.id == row.id, revisions.insert(mark.sha256).inserted else { throw WorkspaceClient.Issue.preview }
                    let image = try await client.spaceIcon(mark)
                    precondition(image.width == 96 && image.height == 96)
                }
            }
            precondition(revisions.count == 2)
            print(input.action)
            return
        }
        if input.action == "disabled" {
            precondition(initial.agentProfile == nil && !initial.polishedIdentity)
            print(input.action)
            return
        }
        if input.action == "vector" {
            guard initial.agentProfile == nil, initial.polishedIdentity, initial.desktopShell,
                  let portrait = initial.agentPortrait, initial.agentName == "Harbor" else {
                throw WorkspaceClient.Issue.incompatible
            }
            do {
                let image = try await client.portrait(portrait)
                precondition(image.width == 384 && image.height == 384)
            } catch WorkspaceClient.Issue.preview {
                print("Saved vector portrait is unsupported")
                return
            }
            do {
                _ = try await client.currentAgent()
                preconditionFailure("Portrait preview offered an editor")
            } catch WorkspaceClient.Issue.replaced {}
            print(input.action)
            return
        }
        if input.action == "display" {
            guard initial.agentProfile == nil, let portrait = initial.agentPortrait else { throw WorkspaceClient.Issue.incompatible }
            let image = try await client.portrait(portrait)
            precondition(image.width == 8 && image.height == 5 && initial.agentName == "Juniper")
            do {
                _ = try await client.currentAgent()
                preconditionFailure("Display offered an editor")
            } catch WorkspaceClient.Issue.replaced {}
            print(input.action)
            return
        }
        guard let original = initial.agentProfile, original.documentAvailable else { throw WorkspaceClient.Issue.incompatible }
        if input.action == "reset" {
            guard original.name == "Juniper Grove", let portrait = original.portrait else { throw WorkspaceClient.Issue.replaced }
            let image = try await client.portrait(portrait)
            precondition(image.width == 8 && image.height == 5)
            let result = try await client.saveAgent(original, name: original.name, change: .reset)
            precondition(result.portrait == nil && !result.missing)
            let document = try await client.identityDocument()
            precondition(document.detail.utf8.elementsEqual("First\r\nSecond\n".utf8))
            try await client.saveIdentity(document, text: "")
        } else {
            let peer = try await paired(input.peer)
            let choices = try await client.portraits(query: "Trail")
            guard choices.items.count == 2, let chosen = choices.items.first(where: { $0.path == "notes/Trail.png" }) else {
                throw WorkspaceClient.Issue.incompatible
            }
            let first = try await client.saveAgent(original, name: "Cedar", change: .use(chosen))
            guard let other = try await peer.index().agentProfile else { throw WorkspaceClient.Issue.replaced }
            precondition(other.name == "Cedar" && other.portrait == chosen && first.revision == original.revision + 1)
            do {
                _ = try await client.checkAgentSave(original, name: "Cedar", change: .keep)
                print("Name-only result accepted a different portrait")
                return
            } catch WorkspaceClient.Issue.unconfirmed {}
            do {
                _ = try await peer.saveAgent(first, name: "Wrong caller", change: .keep)
                preconditionFailure("Reused a different caller's edit")
            } catch WorkspaceClient.Issue.replaced {}
            let renamed = try await peer.saveAgent(other, name: "Peer name", change: .keep)
            precondition(renamed.portrait == chosen)
            let confirmed = try await client.checkAgentSave(first, name: "Peer name", change: .keep)
            precondition(confirmed.portrait == chosen)
            do {
                _ = try await client.saveAgent(first, name: "Outdated", change: .reset)
                preconditionFailure("Replaced a peer's edit")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            let missing = try await client.identityDocument()
            precondition(missing.revision == "missing")
            try await client.saveIdentity(missing, text: "First\r\nSecond\n")
            do {
                try await peer.saveIdentity(missing, text: "Stale")
                preconditionFailure("Replaced another description")
            } catch let error as ComputerAPI.Failure where error.status == 409 {}
            for path in ["broken.png", "oversized.jpg", "animated.gif"] {
                do {
                    _ = try await WorkspaceClient.LocalPortrait.read(directory.appending(path: path))
                    preconditionFailure("Accepted unreadable, oversized or animated artwork")
                } catch WorkspaceClient.Issue.preview {}
            }
            let local = try await WorkspaceClient.LocalPortrait.read(directory.appending(path: "Coast.png"))
            let before = try await client.portraits(query: "")
            precondition(before.items.count == 2)
            guard let latest = try await client.index().agentProfile else { throw WorkspaceClient.Issue.replaced }
            let uploaded = try await client.uploadPortrait(local, for: latest)
            let proof = try await client.checkPortraitUpload(local)
            precondition(uploaded == proof)
            let saved = try await client.saveAgent(latest, name: "Juniper", change: .use(uploaded))
            precondition(saved.portrait == uploaded)
        }
        print(input.action)
    }
}
