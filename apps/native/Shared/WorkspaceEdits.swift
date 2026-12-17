import Foundation

extension WorkspaceClient {
    nonisolated struct Goal: Decodable, Sendable {
        struct Fields: Codable, Equatable, Sendable {
            var title, outcome, notes: String
        }
        let id, title, outcome, notes: String
        let completed: Bool
        let revision: Int
        var fields: Fields { Fields(title: title, outcome: outcome, notes: notes) }
    }

    nonisolated func createGoal(_ fields: Goal.Fields, request: UUID) async throws -> Goal {
        struct Created: Decodable { let goal: Goal }
        let result: Created = try await write("POST", "goals", fields, request: request)
        guard UUID(uuidString: result.goal.id) != nil, result.goal.fields == fields else { throw Issue.replaced }
        return result.goal
    }

    nonisolated func updateGoal(_ original: Goal, fields: Goal.Fields, completed: Bool) async throws -> Goal {
        struct Patch: Encodable {
            let expectedRevision: Int
            let title, outcome, notes: String?
            let completed: Bool?
        }
        let patch = Patch(expectedRevision: original.revision, title: original.title == fields.title ? nil : fields.title,
                          outcome: original.outcome == fields.outcome ? nil : fields.outcome,
                          notes: original.notes == fields.notes ? nil : fields.notes, completed: original.completed == completed ? nil : completed)
        let saved: Goal = try await write("PATCH", "goals/" + ComputerAPI.segment(original.id), patch)
        guard saved.id == original.id, saved.revision > original.revision,
              saved.fields == fields, saved.completed == completed else { throw Issue.replaced }
        return saved
    }

    nonisolated func deleteGoal(_ goal: Goal) async throws {
        struct Receipt: Decodable { let deleted: Bool }
        let result: Receipt = try await write("DELETE", "goals/" + ComputerAPI.segment(goal.id), ["expectedRevision": goal.revision])
        guard result.deleted else { throw Issue.replaced }
    }

    nonisolated func saveIdentity(_ item: PanelItem, text: String) async throws {
        struct Source: Decodable { let text, revision: String }
        guard let revision = item.revision, ["soul", "memory"].contains(item.id) else { throw Issue.incompatible }
        let result: Source = try await write("PUT", item.id == "soul" ? "identity/soul" : "review/memory",
                                             ["text": text, "expectedSourceRevision": revision])
        guard result.text == text, !result.revision.isEmpty else { throw Issue.replaced }
    }

    nonisolated struct Skill: Decodable, Identifiable, Sendable {
        let name, description, instructions, revision, source: String
        let enabled, editable: Bool
        var id: String { name }
        var personal: Bool { editable && source == "profile" }
    }

    nonisolated func createSkill(name: String, description: String, instructions: String) async throws {
        struct Receipt: Decodable { let name, source: String }
        let saved: Receipt = try await write("POST", "skills", ["name": name, "description": description, "instructions": instructions])
        guard saved.source == "profile", !saved.name.isEmpty else { throw Issue.replaced }
        let detail = try await skill(saved.name)
        guard detail.personal, detail.description == description, detail.instructions == instructions else { throw Issue.replaced }
    }

    nonisolated func updateSkill(_ original: Skill, description: String, instructions: String) async throws {
        guard original.personal else { throw Issue.incompatible }
        let value = ["description": description, "instructions": instructions, "revision": original.revision]
        let detail: Skill = try await write("PUT", "skills/" + ComputerAPI.segment(original.name), value)
        guard detail.personal, detail.name == original.name, detail.description == description,
              detail.instructions == instructions else { throw Issue.replaced }
    }

    nonisolated struct Preferences: Sendable {
        var finishedLine: Bool?
        var minutes: Int?
        static let limits = [30, 60, 120, 240, 480]
    }
    private nonisolated struct FinishedLine: Decodable { let enabled: Bool }
    private nonisolated struct RunLimit: Decodable { let minutes: Int }

    nonisolated func preferences(_ index: Index) async throws -> Preferences {
        var options = Preferences()
        if index.finishedLine {
            struct Routines: Decodable { let finishedLine: FinishedLine }
            let current: Routines = try await get("routines")
            options.finishedLine = current.finishedLine.enabled
        }
        if index.runLimits {
            let limit: RunLimit = try await get("run-limit")
            guard Preferences.limits.contains(limit.minutes) else { throw Issue.incompatible }
            options.minutes = limit.minutes
        }
        return options
    }

    nonisolated func setFinishedLine(_ enabled: Bool) async throws {
        let result: FinishedLine = try await write("PUT", "routines/finished-line", ["enabled": enabled])
        guard result.enabled == enabled else { throw Issue.replaced }
    }

    nonisolated func setRunLimit(_ minutes: Int) async throws {
        guard Preferences.limits.contains(minutes) else { throw Issue.incompatible }
        let result: RunLimit = try await write("PUT", "run-limit", ["minutes": minutes])
        guard result.minutes == minutes else { throw Issue.replaced }
    }

    nonisolated struct VoiceSettings: Decodable, Sendable {
        struct Engine: Decodable, Sendable, Identifiable {
            let id: String
            let ready: Bool
        }
        let engine: String
        let engines: [Engine]
    }

    nonisolated func voiceSettings() async throws -> VoiceSettings { try await get("voice-input") }

    nonisolated func setVoiceEngine(_ engine: String) async throws {
        let options = try await voiceSettings()
        guard engine == "auto" || options.engines.contains(where: { $0.id == engine && $0.ready }) else { throw Issue.incompatible }
        let result: VoiceSettings = try await write("PUT", "voice-input", ["engine": engine])
        guard result.engine == engine else { throw Issue.replaced }
    }
}
