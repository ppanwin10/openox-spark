import Foundation

/// Decision 0313: what the Library's page changes on the Host, with what proves that it did.
extension WorkspaceClient {
    /// Something the Library's page says in its own words.
    nonisolated enum LibraryIssue: WorkspaceLocalizedError {
        case invalid, uploadUnknown, pathTaken, changedWorkspace, noDeletion

        var resource: LocalizedStringResource {
            switch self {
            case .invalid: "The Host returned invalid personal-agent data. No empty result was substituted."
            case .uploadUnknown: "The upload was not confirmed. Save again to use the image only if its exact contents are on the Host."
            case .pathTaken: "That file already exists. Choose the device image again to save a new copy."
            case .changedWorkspace: "The workspace changed. Reopen the Space before saving."
            case .noDeletion: "This Host or selection cannot verify safe file deletion. Use Library on an updated Host and select only supported originals."
            }
        }
    }

    // MARK: Spaces

    nonisolated struct SpaceDraft: Equatable, Sendable {
        var name = "", description = "", entry = ""
        /// Where its icon is: empty for the globe.
        var icon = ""
        /// The icon it had is gone, and nothing was chosen in its place.
        static let missingIcon = "/"

        init() {}
        init(_ space: SavedSpace) {
            name = space.name
            description = space.description
            entry = space.entryPath ?? ""
            icon = space.iconMissing ? Self.missingIcon : space.iconPath ?? ""
        }

        /// What of it differs from what is saved.
        func edits(from saved: SpaceDraft) -> SpacePatch {
            var patch = SpacePatch()
            if name.trimmingCharacters(in: .whitespacesAndNewlines) != saved.name.trimmingCharacters(in: .whitespacesAndNewlines) { patch.name = name }
            if description != saved.description { patch.description = description }
            if entry != saved.entry { patch.entryPath = entry }
            if icon != saved.icon, icon != Self.missingIcon { patch.iconPath = .some(icon.isEmpty ? nil : icon) }
            return patch
        }
    }

    nonisolated struct SpacePatch: Encodable, Equatable, Sendable {
        var name, description, entryPath: String?
        var iconPath: String??
        var pinned: Bool?
        var expectedRevision = 0
        var expectedIconSha256: String?
        var isEmpty: Bool { name == nil && description == nil && entryPath == nil && iconPath == nil && pinned == nil }

        private enum Key: String, CodingKey { case name, description, entryPath, iconPath, pinned, expectedRevision, expectedIconSha256 }

        func encode(to encoder: any Encoder) throws {
            var values = encoder.container(keyedBy: Key.self)
            try values.encode(expectedRevision, forKey: .expectedRevision)
            try values.encodeIfPresent(name, forKey: .name)
            try values.encodeIfPresent(description, forKey: .description)
            try values.encodeIfPresent(entryPath, forKey: .entryPath)
            // Null takes the icon away; left out, it stays.
            if let iconPath { try values.encode(iconPath, forKey: .iconPath) }
            try values.encodeIfPresent(pinned, forKey: .pinned)
            try values.encodeIfPresent(expectedIconSha256, forKey: .expectedIconSha256)
        }
    }

    nonisolated func space(_ id: String) async throws -> SavedSpace {
        let space: SavedSpace = try await get("spaces/" + ComputerAPI.segment(id))
        guard space.id == id, space.valid else { throw LibraryIssue.invalid }
        return space
    }

    nonisolated func changeSpace(_ space: SavedSpace, _ patch: SpacePatch) async throws -> SavedSpace {
        var patch = patch
        patch.expectedRevision = space.revision
        return try await write("PATCH", "spaces/" + ComputerAPI.segment(space.id), patch, timeout: 15)
    }

    nonisolated func createSpace(_ draft: SpaceDraft, iconProof: String?, request: UUID) async throws {
        struct Input: Encodable { let name, description, entryPath: String; let iconPath, expectedIconSha256: String? }
        struct Created: Decodable { let space: SavedSpace }
        let _: Created = try await write("POST", "spaces", Input(name: draft.name, description: draft.description, entryPath: draft.entry,
                                                                 iconPath: draft.icon.isEmpty ? nil : draft.icon, expectedIconSha256: iconProof), request: request)
    }

    nonisolated func removeSpace(_ space: SavedSpace) async throws {
        struct Input: Encodable { let expectedRevision: Int }
        struct Removed: Decodable { let deleted: Bool }
        let _: Removed = try await write("DELETE", "spaces/" + ComputerAPI.segment(space.id), Input(expectedRevision: space.revision))
    }

    /// Whether the Space the Host has now is what this change makes of the one before it. `readBack`: read again later, so what was named only by a path
    /// proves nothing.
    nonisolated static func matches(_ now: SavedSpace, before: SavedSpace, patch: SpacePatch, iconProof: String?, readBack: Bool) -> Bool {
        guard now.valid, now.id == before.id, now.createdAt == before.createdAt, now.revision == before.revision + 1,
              now.name == (patch.name ?? before.name).trimmingCharacters(in: .whitespacesAndNewlines),
              now.description == patch.description ?? before.description, now.placement == before.placement, now.order == before.order,
              now.pinned == patch.pinned ?? before.pinned, now.visibility == before.visibility else { return false }
        if let entry = patch.entryPath {
            guard !readBack, !now.missing, now.entryPath == (entry.hasPrefix("/") ? String(entry.dropFirst()) : entry),
                  now.dataGrants?.isEmpty != false, now.connections?.isEmpty != false else { return false }
        } else {
            guard now.fileId == before.fileId, now.entryPath == before.entryPath, now.missing == before.missing,
                  now.dataGrants == before.dataGrants, now.connections == before.connections else { return false }
        }
        guard let icon = patch.iconPath else { return now.iconPath == before.iconPath && now.iconRevision == before.iconRevision }
        guard let icon else { return now.iconPath == nil && now.iconRevision == nil && !now.iconMissing }
        return now.iconPath == icon && now.iconRevision != nil && (!readBack || now.iconRevision == iconProof)
    }

    /// The Host still has the Space as it was before a change.
    nonisolated static func unchanged(_ now: SavedSpace, from before: SavedSpace) -> Bool {
        now.revision == before.revision && now.createdAt == before.createdAt && now.name == before.name && now.description == before.description &&
            now.fileId == before.fileId && now.entryPath == before.entryPath && now.iconPath == before.iconPath && now.iconRevision == before.iconRevision
    }

    /// Pictures a Space's icon can be, a page of them at a time.
    nonisolated func iconChoices(after cursor: String?) async throws -> (choices: [(path: String, proof: String?)], cursor: String?) {
        let listing: Listing = try await get("library?category=images&sort=name&limit=60" + (cursor.map { "&cursor=" + ComputerAPI.segment($0) } ?? ""))
        guard listing.available == true, let items = listing.items else { throw LibraryIssue.invalid }
        return (items.compactMap { item in
            guard !item.missing, let path = item.path, SpaceArtwork.supports(path), let size = item.size, (1...Int64(SpaceArtwork.limit)).contains(size) else { return nil }
            return (path, item.sha256)
        }, listing.nextCursor)
    }

    /// A picture of this device that a Space's icon is to be.
    nonisolated struct SpaceArtwork: Sendable {
        static let limit = 2 * 1024 * 1024
        static func supports(_ path: String) -> Bool {
            ["png", "jpg", "jpeg", "webp", "gif", "svg"].contains((path as NSString).pathExtension.lowercased())
        }

        let name, path, proof: String
        let data: Data

        init?(name: String, data: Data) {
            guard Self.supports(name), !data.isEmpty, data.count <= Self.limit else { return nil }
            self.name = name
            self.data = data
            path = "artifacts/space-art-" + UUID().uuidString.lowercased() + "." + (name as NSString).pathExtension.lowercased()
            proof = WorkspaceClient.digest(data)
        }
    }

    nonisolated func upload(_ artwork: SpaceArtwork) async throws {
        let receipt = try await addFile(artwork.data, at: artwork.path)
        guard receipt.path == artwork.path, receipt.size == artwork.data.count else { throw LibraryIssue.uploadUnknown }
    }

    // MARK: Tasks that a Space's page is updated by

    nonisolated struct SpaceUpdate: Decodable, Sendable {
        struct Bound: Decodable, Sendable { let id: String }
        let id, name: String
        let state: String?
        let space: Bound?
    }

    nonisolated func spaceUpdates() async throws -> [SpaceUpdate] {
        struct Schedules: Decodable { let schedules: [SpaceUpdate] }
        let list: Schedules = try await get("schedules")
        return list.schedules
    }

    nonisolated func pauseUpdate(_ id: String) async throws {
        struct Input: Encodable { let enabled = false }
        struct Paused: Decodable {}
        let _: Paused = try await write("PUT", "schedules/" + ComputerAPI.segment(id), Input())
    }

    // MARK: Files

    nonisolated func tagPodcast(_ file: LibraryFile, _ podcast: Bool) async throws {
        struct Input: Encodable { let expectedRevision: Int; let podcast: Bool }
        struct Tagged: Decodable {}
        let _: Tagged = try await write("PUT", "library/podcasts/" + ComputerAPI.segment(file.id), Input(expectedRevision: file.tagRevision ?? 0, podcast: podcast))
    }

    /// What the Host needs to prove which original files it removes, and for whom.
    nonisolated struct FileRemoval: Codable, Equatable, Sendable {
        struct Limits: Codable, Equatable, Sendable {
            let files, requestBytes, receipts: Int
            let selectedBytes: Int64
        }
        let available: Bool
        let version, epoch: Int
        let hostId, profileId, callerId: String
        let limits: Limits

        func valid(epoch current: Int) -> Bool {
            available && version == 1 && (1...160).contains(hostId.utf16.count) && profileId.utf16.count == 36 && (callerId == "local-host" || UUID(uuidString: callerId) != nil) && epoch == current &&
                limits.files == 20 && limits.requestBytes == 32 * 1024 && limits.receipts == 1_000 && [32 << 20, 20 << 30].contains(limits.selectedBytes)
        }

        /// All of them can be removed together, each as the list has it.
        func covers(_ files: [LibraryFile]) -> Bool {
            files.count <= limits.files && files.reduce(0) { $0 + ($1.size ?? 0) } <= limits.selectedBytes && files.allSatisfy { file in
                guard let original = file.removal, original.valid else { return false }
                return original.path == file.path && original.size == file.size && original.sha256 == file.sha256
            }
        }
    }

    nonisolated struct FileRemovalRequest: Encodable, Sendable {
        let version = 1
        let hostId, profileId, callerId: String
        let epoch: Int
        let requestId = UUID().uuidString.lowercased()
        let confirmed = true
        let files: [LibraryFile.Original]

        init(_ scope: FileRemoval, _ files: [LibraryFile.Original]) {
            hostId = scope.hostId
            profileId = scope.profileId
            callerId = scope.callerId
            epoch = scope.epoch
            self.files = files
        }

        /// The request in the one form that the Host and this device make a fingerprint of.
        static func input(version: Int, host: String, profile: String, caller: String, epoch: Int, request: String, files: [LibraryFile.Original]) -> String {
            func quoted(_ text: String) -> String {
                var out = "\""
                for scalar in text.unicodeScalars {
                    switch scalar {
                    case "\"": out += "\\\""
                    case "\\": out += "\\\\"
                    case "\n": out += "\\n"
                    case "\r": out += "\\r"
                    case "\t": out += "\\t"
                    case "\u{8}": out += "\\b"
                    case "\u{c}": out += "\\f"
                    case let control where control.value < 0x20: out += String(format: "\\u%04x", control.value)
                    default: out.unicodeScalars.append(scalar)
                    }
                }
                return out + "\""
            }
            let rows = files.sorted { $0.id < $1.id }.map { "[\(quoted($0.id)),\(quoted($0.path)),\($0.size),\(quoted($0.sha256)),\(quoted($0.revision))]" }
            return "[\(version),\(quoted(host)),\(quoted(profile)),\(quoted(caller)),\(epoch),\(quoted(request)),[\(rows.joined(separator: ","))]]"
        }

        var fingerprint: String {
            WorkspaceClient.digest(Data(Self.input(version: version, host: hostId, profile: profileId, caller: callerId, epoch: epoch, request: requestId, files: files).utf8))
        }
    }

    nonisolated struct FileRemovalReceipt: Decodable, Sendable {
        enum Status: String, Decodable, Sendable { case committed, conflict }
        let version, epoch: Int
        let hostId, profileId, callerId, requestId, fingerprint: String
        let files: [LibraryFile.Original]
        let status: Status

        func proves(_ request: FileRemovalRequest) -> Bool {
            version == request.version && epoch == request.epoch && hostId == request.hostId && profileId == request.profileId && callerId == request.callerId &&
                requestId == request.requestId && fingerprint == request.fingerprint && files.count == request.files.count && files.allSatisfy(\.valid) &&
                FileRemovalRequest.input(version: version, host: hostId, profile: profileId, caller: callerId, epoch: epoch, request: requestId, files: files) ==
                FileRemovalRequest.input(version: version, host: hostId, profile: profileId, caller: callerId, epoch: epoch, request: requestId, files: request.files)
        }
    }

    /// Nil where the Host can't prove a removal to this device.
    nonisolated func fileRemoval() async throws -> FileRemoval? {
        do {
            let found: FileRemoval = try await get("files/removals")
            return found.valid(epoch: epoch) && found.profileId == connection && found.callerId == device ? found : nil
        } catch let error as ComputerAPI.Failure where error.status == 404 { return nil }
        catch is DecodingError { return nil }
    }

    nonisolated func removeFiles(_ request: FileRemovalRequest) async throws -> FileRemovalReceipt {
        struct Answer: Decodable { let receipt: FileRemovalReceipt }
        let answer: Answer = try await write("POST", "files/removals", request)
        guard answer.receipt.proves(request) else { throw LibraryIssue.invalid }
        return answer.receipt
    }

    nonisolated func fileRemovalReceipt(_ request: FileRemovalRequest) async throws -> FileRemovalReceipt {
        let receipt: FileRemovalReceipt = try await get("files/removals/\(request.requestId)?profileId=\(ComputerAPI.segment(request.profileId))&epoch=\(request.epoch)&fingerprint=\(request.fingerprint)")
        guard receipt.proves(request) else { throw LibraryIssue.invalid }
        return receipt
    }

    nonisolated func wholeFile(_ path: String, size: Int64?, search: UUID?) async throws -> Data {
        if size == 0 { return Data() }
        if let size, size <= 4 << 20 {
            let part = try await filePart(path, from: 0, count: Int(size), search: search)
            if part.total == size { return part.data }
        }
        let file = try await downloadFile(path, search: search)
        defer { try? FileManager.default.removeItem(at: file) }
        return try Data(contentsOf: file)
    }

    nonisolated func saveFile(_ path: String, _ text: String, previous: String) async throws {
        struct Saved: Decodable { let path: String }
        let saved: Saved = try await write("PUT", "files/text", ["path": path, "text": text, "previous": previous])
        guard saved.path == path else { throw Issue.replaced }
    }

    /// A file of a folder of the workspace, as the Host lists it now.
    nonisolated struct FileEntry: Decodable, Sendable {
        let name: String
        let size: Int64
        let modified: Double
        var stamp: String { "\(size):\(JSNumber.text(modified))" }
    }

    /// Nil when the folder no longer has it.
    nonisolated func fileEntry(_ path: String) async throws -> FileEntry? {
        struct Folder: Decodable { let entries: [FileEntry] }
        let folder = (path as NSString).deletingLastPathComponent, name = (path as NSString).lastPathComponent
        let list: Folder = try await get("files?path=" + ComputerAPI.segment(folder))
        return list.entries.first { $0.name == name }
    }
}

extension WorkspaceStrings {
    nonisolated func fileSize(_ bytes: Int64) -> String {
        let step = bytes < 1 << 10 ? 0 : bytes < 1 << 20 ? 1 : bytes < 1 << 30 ? 2 : 3, number = Double(bytes) / pow(1_024, Double(step))
        return number.formatted(.number.precision(.fractionLength(0...1)).locale(formatLocale)) + "\u{a0}" + ["B", "KB", "MB", "GB"][step]
    }
}

nonisolated enum JSNumber {
    /// A number as a page writes it.
    static func text(_ value: Double) -> String { value.rounded() == value && abs(value) < 1e15 ? String(Int64(value)) : "\(value)" }
}

/// Why something failed, in the page's words (apps/linux/web/explain.ts): what happened, and one way on.
nonisolated struct PageFailure: Sendable {
    enum Cause: Sendable { case offline, restarting, changed, denied, missing, input, other }
    let cause: Cause
    private let raw: String
    /// What this app itself has to say of it.
    private let own: LocalizedStringResource?

    init(_ error: any Error) {
        let failure = error as? ComputerAPI.Failure
        raw = failure?.message ?? error.localizedDescription
        if let issue = error as? WorkspaceClient.LibraryIssue, issue != .invalid { own = issue.resource } else { own = nil }
        cause = switch failure?.status {
        case 0?: .offline
        case nil where error is URLError || error is HostProbeError: .offline
        case nil: .other
        default:
            switch failure?.code {
            case "conflict": .changed
            case "permission_denied", "read_only": .denied
            case "not_found": .missing
            default:
                switch failure?.status {
                case 502, 503, 504: .restarting
                case 409: .changed
                case 403: .denied
                case 400, 413, 422: .input
                default: .other
                }
            }
        }
    }

    /// Words of the Host that say nothing to the person.
    private static let inner = #"source-bound|\bdraft\b|\boperation\b|finali[sz]ed|capabilit|receipt|evidence|\bRPC\b|loopback|schema|undefined|\bnull\b|\bstack\b|\bE[A-Z]{3,}\b|JSON|ox\.[a-z]+\.|\bHost\b|provider|\bSettings\b|^HTTP \d+$"#

    /// The Host's own sentence, where it says more than the general one and this reader has it in their language.
    private func said(_ ui: WorkspaceStrings) -> String? {
        if let own { return ui(own) }
        guard [.input, .other, .changed, .missing].contains(cause), !raw.isEmpty, raw.utf16.count <= 160,
              raw.range(of: Self.inner, options: .regularExpression) == nil else { return nil }
        let words = ui.catalog(raw)
        return ui.code.hasPrefix("en") || words != raw && raw.contains(" ") ? words : nil
    }

    /// `reading`: something couldn't be read, and there is nothing more to say of it. `host`: where the lost connection leads.
    func text(_ ui: WorkspaceStrings, reading: Bool = false, host: URL? = nil) -> String {
        let said = said(ui)
        if reading, cause == .other, said == nil { return ui("This information could not be loaded. Try again.") }
        let title: String, body: String
        switch cause {
        case .offline: (title, body) = (ui("Can’t reach OpenOx"), Self.reach(host, ui))
        case .restarting: (title, body) = (ui("OpenOx is busy or restarting"), ui("Wait a moment, then try again."))
        case .changed: (title, body) = (ui("This changed somewhere else"), ui("Reload to see the latest version, then try again."))
        case .denied: (title, body) = (ui("OpenOx isn’t allowed to do this"), ui("Check its permissions, then try again."))
        case .missing: (title, body) = (ui("This is no longer here"), ui("It may have been deleted. Reload to see what’s there now."))
        case .input, .other: (title, body) = (ui("That didn’t work"), ui("Try again. If it keeps happening, the technical details below can help."))
        }
        return title + Self.stop(ui) + (said ?? body)
    }

    private static func stop(_ ui: WorkspaceStrings) -> String { ui.code.hasPrefix("zh") ? "。" : ". " }

    /// A change that went wrong in a way these words tell.
    static func sentence(_ words: String, _ ui: WorkspaceStrings) -> String { ui("That didn’t work") + stop(ui) + words }

    private static func reach(_ host: URL?, _ ui: WorkspaceStrings) -> String {
        guard let host else { return ui("Check that the computer running OpenOx is on and connected, then try again.") }
        if HostAddress.isLoopback(host) {
            return ui("OpenOx on this computer isn’t answering. If the OpenOx app says the Host is stopped, choose Host › Start Host on This Mac, then try again.")
        }
        return switch HostRoute(host) {
        case .tailnet: ui("This device reaches your computer through Tailscale. Open Tailscale here and turn it on so it says Connected. If it already does, turn it off and on again, then try again.")
        case .home: ui("This address works only on the same Wi-Fi as your computer. Join that Wi-Fi and make sure the computer is awake with OpenOx running, then try again.")
        case .other: ui("Check that the computer running OpenOx is on and connected, then try again.")
        }
    }
}
