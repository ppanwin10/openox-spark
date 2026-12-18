import Foundation

extension WorkspaceClient.Block.Kind.Note {
    nonisolated var settingsPath: String? {
        guard let section, ["general", "connections", "models", "profile", "security", "about", "permissions", "services", "repositories",
            "secrets", "data", "voice", "help", "legal", "browser", "skills", "folders", "websearch", "shopping", "voiceinput"].contains(section) else { return nil }
        if section == "services", let domain { return "settings/services?connector=" + ComputerAPI.segment(domain) }
        if section == "models", let provider {
            return "settings/models?provider=" + ComputerAPI.segment(provider) + (connectionId.map { "&connection=" + ComputerAPI.segment($0) } ?? "")
        }
        return "settings/" + section
    }
}

extension WorkspaceClient {
    nonisolated struct Search: Decodable, Sendable {
        struct Hit: Decodable, Identifiable, Sendable {
            struct Source: Decodable, Sendable { let path: String? }
            let id, title, kind, snippet: String
            let request: String?
            let source: Source?
        }
        let available: Bool
        let requestId: UUID
        let epoch: Int
        let items: [Hit]
        let nextCursor: String?
        let complete: Bool
    }

    nonisolated struct Target: Decodable, Sendable {
        let kind: String
        let conversationId: Int?
        let source, path, text: String?
    }

    nonisolated func search(_ query: String, request: UUID, cursor: String? = nil) async throws -> Search {
        let suffix = cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""
        let page: Search = try await get("search?q=\(ComputerAPI.segment(query))&requestId=\(request.uuidString.lowercased())" + suffix)
        guard page.available, page.epoch == epoch, page.requestId == request else { throw Issue.replaced }
        return page
    }

    nonisolated func searchTarget(_ id: String) async throws -> Target {
        struct Checked: Decodable { let available: Bool; let epoch: Int; let target: Target }
        let checked: Checked = try await get("search/targets/" + ComputerAPI.segment(id))
        guard checked.available, checked.epoch == epoch else { throw Issue.replaced }
        return checked.target
    }

    nonisolated func releaseSearch(_ id: UUID) async throws {
        struct Reply: Decodable { let cancelled: Bool }
        let result: Reply = try await write("DELETE", "search/" + id.uuidString.lowercased(), [String: String]())
        guard result.cancelled else { throw Issue.incompatible }
    }

    nonisolated enum Page: String, CaseIterable, Identifiable, Sendable {
        case feed, ideas, goals, library, documents, images, videos, podcasts, system, connectors, skills, settings, computer
        var id: String { rawValue }
        static let libraryPages: [Self] = [.library, .documents, .images, .videos, .podcasts, .system]
        var path: String {
            switch self {
            case .library: "library/spaces"
            case .documents, .images, .videos, .podcasts, .system: "library/" + rawValue
            case .skills: "settings/skills"
            default: rawValue
            }
        }
        var title: String {
            switch self {
            case .feed: String(localized: "Feed")
            case .ideas: String(localized: "Ideas")
            case .goals: String(localized: "Goals")
            case .library: String(localized: "Spaces")
            case .documents: String(localized: "Documents")
            case .images: String(localized: "Images")
            case .videos: String(localized: "Videos")
            case .podcasts: String(localized: "Podcasts")
            case .system: String(localized: "System files")
            case .connectors: String(localized: "Connectors")
            case .skills: String(localized: "Skills")
            case .settings: String(localized: "Settings")
            case .computer: String(localized: "Computer")
            }
        }
    }

    nonisolated struct Collection: Sendable {
        struct Row: Identifiable, Sendable {
            let id: String
            let title: String
            let body: String
            let path: String?
            var document: String?
            var libraryFile: LibraryFile?
            var goal: Goal?
            var connector: String?
            var enabled: Bool?
            var missing = false
        }
        let rows: [Row]
        var cursor: String?
        var incomplete = false
    }

    nonisolated struct LibraryFile: Decodable, Sendable {
        let id, name: String
        let description, path, sha256: String?
        let size: Int64?
        let missing: Bool
    }
    nonisolated struct Listing: Decodable, Sendable {
        let available: Bool?
        let spaces, items: [LibraryFile]?
        let nextCursor: String?
    }

    nonisolated func collection(_ page: Page, cursor: String? = nil) async throws -> Collection {
        typealias Row = Collection.Row
        let query = "?limit=60" + (cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? "")
        switch page {
        case .feed, .ideas:
            struct Article: Decodable { let id, name, body: String; let why: String? }
            struct Articles: Decodable { let items: [Article]; let nextCursor: String? }
            let list: Articles = try await get(page.path + query)
            return Collection(rows: list.items.map { item in
                Row(id: item.id, title: item.name, body: [item.body, item.why].compactMap { $0 }.joined(separator: "\n\n"),
                    path: page.path + "/" + ComputerAPI.segment(item.id))
            }, cursor: list.nextCursor)
        case .goals:
            struct Goals: Decodable { let goals: [Goal] }
            let list: Goals = try await get("goals")
            return Collection(rows: list.goals.map { goal in
                Row(id: goal.id, title: goal.title, body: [goal.completed == true ? String(localized: "Completed") : nil, goal.outcome, goal.notes]
                    .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n"), path: "goals/" + ComputerAPI.segment(goal.id), goal: goal)
            })
        case .connectors:
            struct Connection: Decodable {
                let id, name, description, domain: String
                let available: Bool
                let status: Connector.Status
            }
            struct Directory: Decodable { let connectors: [Connection]; let coverage: String }
            let list: Directory = try await get("connectors")
            return Collection(rows: list.connectors.map { item in
                Row(id: item.id, title: item.name, body: item.status.label + "\n" + item.description,
                    path: "settings/services?connector=" + ComputerAPI.segment(item.domain), connector: item.domain, missing: !item.available)
            }, incomplete: list.coverage != "complete")
        case .skills:
            struct Skill: Decodable { let name, description: String; let enabled: Bool }
            struct Skills: Decodable { let skills: [Skill] }
            let list: Skills = try await get("skills")
            return Collection(rows: list.skills.map { Row(id: $0.name, title: $0.name, body: $0.description, path: nil, enabled: $0.enabled) })
        case .library, .documents, .images, .videos, .podcasts, .system:
            let list: Listing = try await get(page == .library ? "spaces" + query : "library" + query + "&category=" + page.rawValue)
            guard let items = page == .library ? list.spaces : list.items else { throw Issue.incompatible }
            return Collection(rows: items.map { file in
                let path = page == .library ? "spaces/" + ComputerAPI.segment(file.id) : file.path.map(Self.filePath)
                let description = file.description ?? file.size.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) } ?? ""
                return Row(id: file.id, title: file.name, body: description, path: path,
                           document: page == .library ? nil : file.path, libraryFile: page == .library ? nil : file, missing: file.missing)
            }, cursor: list.nextCursor)
        case .settings, .computer: throw Issue.incompatible
        }
    }

    nonisolated static func filePath(_ path: String) -> String {
        "file/" + path.components(separatedBy: "/").map(ComputerAPI.segment).joined(separator: "/")
    }

    nonisolated struct Document: Sendable {
        let path, text: String
        var markdown: Bool { ["md", "markdown"].contains((path as NSString).pathExtension.lowercased()) }
        var editable: Bool {
            let owner = path.components(separatedBy: "/")[0].lowercased()
            return markdown && text.utf8.count <= 200 * 1024 &&
                !["memory.md", "soul.md", "identity.md", "skills", "repositories"].contains(owner)
        }

        static func validPath(_ path: String) -> Bool {
            !path.contains("\\") && path.rangeOfCharacter(from: .controlCharacters) == nil &&
                !path.components(separatedBy: "/").contains(where: { ["", ".", ".."].contains($0) })
        }

        static func supports(_ path: String) -> Bool {
            guard validPath(path) else { return false }
            return ["md", "markdown", "txt", "csv", "tsv", "json", "jsonl", "toml", "yaml", "yml", "log", "py", "js",
                    "ts", "css", "swift", "sql", "sh", "rs", "go", "java", "cpp", "c", "h"].contains((path as NSString).pathExtension.lowercased())
        }
    }

    nonisolated func saveDocument(_ original: Document, text: String) async throws {
        struct Receipt: Decodable { let path: String }
        guard Document.supports(original.path), original.editable, text.utf8.count <= 200 * 1024 else { throw Issue.preview }
        let result: Receipt = try await write("PUT", "files/text", ["path": original.path, "previous": original.text, "text": text])
        guard result.path == original.path else { throw Issue.replaced }
    }

    nonisolated func setSkill(_ name: String, enabled: Bool) async throws {
        struct Receipt: Decodable { let name: String; let enabled: Bool }
        let result: Receipt = try await write("PUT", "skills/\(ComputerAPI.segment(name))/enabled", ["enabled": enabled])
        guard result.name == name && result.enabled == enabled else { throw Issue.replaced }
    }

    nonisolated func skill(_ name: String) async throws -> Skill {
        let detail: Skill = try await get("skills/" + ComputerAPI.segment(name))
        guard detail.name == name else { throw Issue.replaced }
        return detail
    }
}
