import Foundation
import Observation
import OSLog

@Observable
final class HostStore {
    private(set) var hosts: [HostRecord] = []
    private(set) var selectedID: UUID?
    /// Decision 0083 (part 2b): This iPhone put away, opened to read. Not remembered: after a relaunch the app opens a Host in use.
    private(set) var readingID: UUID?
    /// Decision 0083 (part 2b): This iPhone was put away or used again (its core is read-only while it's put away). Set by the iPhone app.
    nonisolated(unsafe) static var putAwayChanged: ((HostRecord.PutAway?) -> Void)?

    @ObservationIgnored private let file: URL
    @ObservationIgnored private let selectionKey = "selectedHost"

    /// The app's own folder: the Hosts list, and per Host the saved page and files waiting to be sent (decision 0081).
    nonisolated static var directory: URL {
        UserDefaults.standard.string(forKey: "StateDirectory").map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? URL.applicationSupportDirectory.appending(path: Bundle.main.bundleIdentifier ?? "com.openox.agent", directoryHint: .isDirectory)
    }

    init() {
        let directory = Self.directory
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        file = directory.appending(path: "hosts.json")
        if let data = try? Data(contentsOf: file), let saved = try? Self.decoder.decode([HostRecord].self, from: data) { hosts = saved }
        let remembered = UserDefaults.standard.string(forKey: selectionKey).flatMap(UUID.init(uuidString:))
        selectedID = visible.contains { $0.id == remembered } ? remembered : visible.first?.id
    }

    /// Decision 0083 (part 2): the Hosts the person can open. This iPhone put away (the backup, or the archive) isn't one of them.
    var visible: [HostRecord] { hosts.filter { $0.putAway == nil } }
    var selected: HostRecord? {
        if let readingID, let reading = hosts.first(where: { $0.id == readingID && $0.putAway != nil }) { return reading }
        return visible.first { $0.id == selectedID }
    }
    var thisMac: HostRecord? { hosts.first { $0.kind == .thisMac } }
    var thisIPhone: HostRecord? { hosts.first { $0.kind == .thisIPhone } }

    /// Opens This iPhone put away, to read; choosing any Host ends it.
    func read(_ id: UUID) {
        guard hosts.contains(where: { $0.id == id && $0.putAway != nil }) else { return }
        readingID = id
    }

    func select(_ id: UUID?) {
        readingID = nil
        selectedID = id
        UserDefaults.standard.set(id?.uuidString, forKey: selectionKey)
    }

    @discardableResult
    func upsert(origin: URL, name: String, kind: HostRecord.Kind, connectionID: String? = nil, caFingerprint: String? = nil) -> HostRecord {
        if let index = hosts.firstIndex(where: { $0.origin == origin }) {
            if kind != hosts[index].kind || connectionID.map({ $0 != hosts[index].connectionID }) == true ||
                caFingerprint.map({ $0 != hosts[index].caFingerprint }) == true {
                hosts[index].savedChatScope = nil
                hosts[index].goalDisplay = nil
            }
            hosts[index].name = name
            hosts[index].kind = kind
            if let connectionID { hosts[index].connectionID = connectionID }
            if let caFingerprint { hosts[index].caFingerprint = caFingerprint }
            save()
            return hosts[index]
        }
        let record = HostRecord(id: UUID(), name: name, origin: origin, kind: kind, connectionID: connectionID,
                                caFingerprint: caFingerprint, addedAt: .now)
        if kind == .thisMac || kind == .thisIPhone { hosts.insert(record, at: 0) } else { hosts.append(record) }
        save()
        return record
    }

    /// Decision 0083 (part 2): what This iPhone is (put away or in use) and what was chosen for a computer. Putting the open Host away opens another.
    func update(_ id: UUID, _ change: (inout HostRecord) -> Void) {
        guard let index = hosts.firstIndex(where: { $0.id == id }) else { return }
        let before = hosts[index].putAway
        change(&hosts[index])
        save()
        if hosts[index].kind == .thisIPhone, hosts[index].putAway != before { Self.putAwayChanged?(hosts[index].putAway) }
        if selected == nil { select(visible.first?.id) }
    }

    func rename(_ id: UUID, to name: String) {
        guard let index = hosts.firstIndex(where: { $0.id == id }), hosts[index].name != name else { return }
        hosts[index].name = name
        save()
    }

    func remove(_ id: UUID) {
        hosts.removeAll { $0.id == id }
        if selectedID == id { select(visible.first?.id) }
        save()
    }

    func replacePermissionCheck(_ previous: HostRecord.PermissionCheck?, with check: HostRecord.PermissionCheck?, for host: HostRecord) throws {
        guard selected?.id == host.id, let index = hosts.firstIndex(where: { $0.id == host.id }),
              hosts[index].kind == host.kind, hosts[index].origin == host.origin, hosts[index].connectionID == host.connectionID,
              hosts[index].caFingerprint == host.caFingerprint, hosts[index].permissionCheck == previous else { throw HostProbeError.wrongHost }
        var next = hosts
        next[index].permissionCheck = check
        try write(next)
        hosts = next
    }

    func rememberGoalDisplay(_ display: HostRecord.GoalDisplay, for host: HostRecord) throws {
        guard selected?.id == host.id, let index = hosts.firstIndex(where: { $0.id == host.id }),
              hosts[index].kind == host.kind, hosts[index].origin == host.origin, hosts[index].connectionID == host.connectionID,
              hosts[index].caFingerprint == host.caFingerprint else { throw HostProbeError.wrongHost }
        var next = hosts
        next[index].goalDisplay = display
        try write(next)
        hosts = next
    }

    func rememberChatScope(_ scope: HostRecord.ChatScope?, for host: HostRecord) throws {
        guard let index = hosts.firstIndex(where: { $0.id == host.id }), hosts[index].kind == .remote,
              hosts[index].origin == host.origin, hosts[index].connectionID == host.connectionID,
              hosts[index].caFingerprint == host.caFingerprint else { throw HostProbeError.wrongHost }
        if let scope {
            guard selected?.id == host.id, scope.profile == host.connectionID, !scope.device.isEmpty, scope.epoch >= 0 else {
                throw HostProbeError.wrongHost
            }
        }
        guard hosts[index].savedChatScope != scope else { return }
        var next = hosts
        next[index].savedChatScope = scope
        try write(next)
        hosts = next
    }

    #if os(macOS)
    func rememberNativeMain(_ connection: String?, for id: UUID) throws {
        guard selectedID == id, let index = hosts.firstIndex(where: { $0.id == id && $0.kind == .thisMac }),
              HostAddress.isLoopback(hosts[index].origin) else { throw HostProbeError.wrongHost }
        if let connection {
            guard !connection.isEmpty, hosts[index].connectionID.map({ $0 == connection }) ?? true,
                  hosts[index].nativeMainConnection.map({ $0 == connection }) ?? true else { throw HostProbeError.wrongHost }
        }
        guard hosts[index].nativeMainConnection != connection else { return }
        var next = hosts
        next[index].nativeMainConnection = connection
        try write(next)
        hosts = next
    }
    #endif

    private func save() {
        do { try write(hosts) }
        catch { Log.host.error("Could not save the Host list: \(error.localizedDescription, privacy: .private)") }
    }

    private func write(_ records: [HostRecord]) throws {
        try Self.encoder.encode(records).write(to: file, options: [.atomic])
        do { try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path) }
        catch { Log.host.error("Could not set Host list permissions: \(error.localizedDescription, privacy: .private)") }
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }()

    private static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}
