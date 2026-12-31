import CoreGraphics
import CryptoKit
import Foundation
import UniformTypeIdentifiers

extension WorkspaceClient {
    nonisolated struct Artwork: Codable, Hashable, Sendable {
        let id, sha256: String

        var valid: Bool {
            !id.isEmpty && id.utf16.count <= 512 && Self.validDigest(sha256)
        }

        static func validDigest(_ value: String) -> Bool {
            value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
        }
    }

    nonisolated struct Portrait: Identifiable, Hashable, Sendable {
        static let limit = 2 * 1024 * 1024
        let path: String
        let proof: Artwork
        var vectorVersion: String?
        var id: String { proof.id }
    }

    nonisolated struct AgentProfile: Equatable, Identifiable, Sendable {
        let scope: NativeScope
        let name: String
        let revision: Int
        let portrait: Portrait?
        let missing, documentAvailable: Bool
        var id: Int { revision }
    }

    nonisolated enum PortraitChange: Equatable, Sendable {
        case keep, reset, use(Portrait)
    }

    nonisolated static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated struct LocalPortrait: Identifiable, Sendable {
        let id: UUID
        let path: String
        let data: Data

        @concurrent static func read(_ url: URL) async throws -> Self {
            let ext = url.pathExtension.lowercased(), name = url.lastPathComponent
            guard url.isFileURL, WorkspaceClient.supportsPortrait(name), let type = UTType(filenameExtension: ext) else { throw Issue.preview }
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true,
                  let size = info.fileSize, (1...Portrait.limit).contains(size) else { throw Issue.preview }
            let handle = try FileHandle(forReadingFrom: url)
            defer { handle.closeFile() }
            guard let data = try handle.read(upToCount: Portrait.limit + 1), data.count == size else { throw Issue.preview }
            if ext != "svg" { _ = try WorkspaceClient.decodePicture(data, expected: type, portrait: true) }
            let id = UUID(), kept = String(name.map { $0.isASCII && ($0.isLetter || $0.isNumber) || "._-".contains($0) ? $0 : "_" }.suffix(100))
            return Self(id: id, path: "artifacts/avatar-\(id.uuidString.lowercased())-\(kept)", data: data)
        }
    }

    /// Decision 0250: a vector is drawn by the Host, once it is the portrait.
    nonisolated static func supportsPortrait(_ path: String) -> Bool {
        supportsPicture(path) || Document.validPath(path) && path.lowercased().hasSuffix(".svg")
    }

    nonisolated func agentIdentity(from value: Identity) throws -> (editable: AgentProfile?, portrait: Portrait?) {
        guard let scope = value.nativeEdit ?? value.nativeDisplay else { return (nil, nil) }
        try checkScope(scope)
        let agent = value.agent
        guard value.available == true, let revision = agent.revision, (1..<Int.max).contains(revision),
              !agent.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, agent.name.utf16.count <= 100,
              let missing = agent.avatarMissing, (agent.avatarPath == nil) == (value.portrait == nil) else { throw Issue.incompatible }
        var portrait: Portrait?
        if let path = agent.avatarPath, let proof = value.portrait {
            guard !missing, Document.validPath(path), proof.valid else { throw Issue.incompatible }
            let version = path.lowercased().hasSuffix(".svg") ? value.portraitVersion : nil
            portrait = Portrait(path: path, proof: proof, vectorVersion: version)
        }
        guard value.nativeEdit != nil else { return (nil, portrait) }
        return (AgentProfile(scope: scope, name: agent.name, revision: revision, portrait: portrait,
                             missing: missing, documentAvailable: value.documentAvailable == true), portrait)
    }

    nonisolated func currentAgent() async throws -> AgentProfile {
        guard let profile = try agentIdentity(from: await get("identity?native=1")).editable else { throw Issue.replaced }
        return profile
    }

    nonisolated func portraits(query: String, cursor: String? = nil) async throws -> (items: [Portrait], cursor: String?) {
        guard query.utf16.count <= 200 else { throw Issue.incompatible }
        let next = cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""
        let result: Listing = try await get("library?category=images&limit=60&sort=name&q=" + ComputerAPI.segment(query) + next)
        guard result.available == true, let rows = result.items, rows.count <= 60 else { throw Issue.incompatible }
        let items: [Portrait] = try rows.compactMap { row in
            guard !row.missing, let path = row.path, Self.supportsPortrait(path), let size = row.size,
                  size > 0, size <= Portrait.limit else { return nil }
            let proof = Artwork(id: row.id, sha256: row.sha256 ?? "")
            guard proof.valid else { throw Issue.incompatible }
            return Portrait(path: path, proof: proof)
        }
        guard Set(items.map(\.id)).count == items.count else { throw Issue.incompatible }
        return (items, result.nextCursor)
    }

    nonisolated func portrait(_ selected: Portrait) async throws -> CGImage {
        guard selected.proof.valid else { throw Issue.preview }
        if let version = selected.vectorVersion {
            guard selected.path.lowercased().hasSuffix(".svg") else { throw Issue.preview }
            return try await vectorPortrait(version)
        }
        guard Self.supportsPicture(selected.path),
              let type = UTType(filenameExtension: (selected.path as NSString).pathExtension.lowercased()) else { throw Issue.preview }
        let data = try await fileContents(selected.path, limit: Portrait.limit)
        guard Self.digest(data) == selected.proof.sha256 else { throw Issue.replaced }
        return try Self.decodePicture(data, expected: type, portrait: true)
    }

    nonisolated func checkPortraitUpload(_ local: LocalPortrait) async throws -> Portrait {
        let images = try await portraits(query: (local.path as NSString).lastPathComponent)
        guard let result = images.items.first(where: { $0.path == local.path }), result.proof.sha256 == Self.digest(local.data) else {
            throw Issue.unconfirmed
        }
        return result
    }

    nonisolated func saveAgent(_ original: AgentProfile, name: String, change: PortraitChange) async throws -> AgentProfile {
        struct Edit: Encodable {
            let nativeEdit: NativeScope
            let name: String
            let expectedRevision: Int
            let change: PortraitChange
            enum Key: CodingKey { case nativeEdit, name, expectedRevision, avatarPath, expectedPortrait }

            func encode(to encoder: Encoder) throws {
                var body = encoder.container(keyedBy: Key.self)
                try body.encode(nativeEdit, forKey: .nativeEdit)
                try body.encode(name, forKey: .name)
                try body.encode(expectedRevision, forKey: .expectedRevision)
                switch change {
                case .keep: break
                case .reset: try body.encodeNil(forKey: .avatarPath)
                case .use(let item):
                    try body.encode(item.path, forKey: .avatarPath)
                    try body.encode(item.proof, forKey: .expectedPortrait)
                }
            }
        }
        try checkScope(original.scope)
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf16.count <= 100 else { throw Issue.incompatible }
        if case .use(let item) = change, !Self.supportsPortrait(item.path) || !item.proof.valid { throw Issue.preview }
        let edit = Edit(nativeEdit: original.scope, name: trimmed, expectedRevision: original.revision, change: change)
        let result: Identity.Agent = try await write("PATCH", "identity", edit)
        guard result.revision == original.revision + 1, result.name == trimmed else { throw Issue.unconfirmed }
        return try await checkAgentSave(original, name: trimmed, change: change)
    }

    nonisolated func checkAgentSave(_ original: AgentProfile, name: String, change: PortraitChange) async throws -> AgentProfile {
        try checkScope(original.scope)
        let latest = try await currentAgent()
        guard latest.revision == original.revision + 1, latest.name == name.trimmingCharacters(in: .whitespacesAndNewlines) else {
            throw Issue.unconfirmed
        }
        switch change {
        case .keep:
            guard latest.missing == original.missing, latest.portrait?.proof == original.portrait?.proof else { throw Issue.unconfirmed }
        case .reset: guard latest.portrait == nil, !latest.missing else { throw Issue.unconfirmed }
        case .use(let chosen): guard latest.portrait?.proof == chosen.proof else { throw Issue.unconfirmed }
        }
        return latest
    }

    nonisolated func identityDocument() async throws -> PanelItem {
        struct Source: Decodable { let path, revision: String; let exists: Bool; let text: String? }
        guard try await currentAgent().documentAvailable else { throw Issue.incompatible }
        let result: Source = try await get("identity/document")
        guard result.path == "Identity.md", result.exists == (result.text != nil), (result.text?.utf16.count ?? 0) <= 8000,
              result.revision == (result.text.map { Self.digest(Data($0.utf8)) } ?? "missing") else { throw Issue.incompatible }
        try await verifyAccessScope(permissions: false)
        return PanelItem(id: "description", title: "\(result.path)", detail: result.text ?? "", revision: result.revision)
    }
}
