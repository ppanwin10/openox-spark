import CoreGraphics
import Foundation

extension WorkspaceClient {
    nonisolated struct ComputerStatus: Decodable, Equatable, Sendable {
        struct Size: Decodable, Equatable { let width, height: Double }
        struct Display: Decodable, Equatable, Identifiable {
            let id: Int
            let name: String
            let x, y, width, height: Double
            var frame: CGRect { CGRect(x: x, y: y, width: width, height: height) }
        }
        struct Watcher: Decodable, Equatable { let device: String }
        struct Work: Decodable, Equatable {
            enum State: String, Decodable { case working, paused, stopped }
            let chat: String
            let mainChat: Bool?
            let state: State

            func title(_ ui: WorkspaceStrings) -> String {
                mainChat == true ? ui("Main chat") : chat.isEmpty ? ui("New conversation") : chat
            }
        }
        struct Power: Decodable, Equatable { let lastSleep: Sleep? }
        let enabled, bridge, screen, accessibility, locked: Bool
        let display: Size?
        let displays: [Display]
        let sessions: [Watcher]
        let agent: Work?
        let power: Power?
        let keepAwake, boundViewer, unlock: Bool?
        let readiness: Readiness?

        var allowed: Bool { screen && accessibility }
        var previews: Bool { enabled && bridge && screen && !locked && !displays.isEmpty }
        var watchable: Bool { boundViewer == true && enabled && bridge && screen && (!locked || unlock == true) }
        var work: Work? { agent?.state == .stopped ? nil : agent }
        var watchers: [String] { sessions.reduce(into: []) { if !$0.contains($1.device) { $0.append($1.device) } } }
        var arrangement: CGRect {
            guard displays.count > 1 else { return CGRect(x: 0, y: 0, width: display?.width ?? 16, height: display?.height ?? 10) }
            return displays.dropFirst().reduce(displays[0].frame) { $0.union($1.frame) }
        }
    }

    nonisolated struct ComputerUse: Decodable, Sendable { let enabled, bridge, screen, accessibility: Bool }

    nonisolated struct PhoneSetup: Decodable, Sendable {
        let address: URL?
        let port: Int?
        let platform: String
        var route: HostRoute? { address.flatMap { HostAddress.isLoopback($0) ? nil : HostRoute($0) } }
    }

    nonisolated struct ComputerAddress: Decodable, Sendable {
        struct Host: Decodable { let name: String }
        let host: Host
        let phone: PhoneSetup?
    }

    private nonisolated struct Asked: Decodable { let requested: Bool }

    nonisolated func computer() async throws -> ComputerStatus { try await get("computer") }
    nonisolated func computerUse() async throws -> ComputerUse { try await get("computer/agent") }
    nonisolated func computerAddress() async throws -> ComputerAddress { try await get("settings/connections") }
    nonisolated func shareScreen(_ on: Bool) async throws -> ComputerStatus { try await write("PUT", "computer/remote", ["enabled": on]) }
    nonisolated func useComputer(_ on: Bool) async throws -> ComputerUse { try await write("PUT", "computer/agent", ["enabled": on]) }
    nonisolated func keepAwake(_ on: Bool) async throws -> ComputerStatus { try await write("PUT", "computer/keep-awake", ["on": on]) }
    nonisolated func openAtLogin(_ on: Bool) async throws { let _: Readiness = try await write("PUT", "computer/login-item", ["on": on]) }
    nonisolated func openLoginSettings() async throws { let _: Asked = try await write("POST", "computer/login-item/settings", [String: String]()) }
    nonisolated func askPermissions() async throws { let _: Asked = try await write("POST", "computer/permissions", [String: String]()) }
    nonisolated func handBackComputer() async throws -> ComputerStatus { try await write("POST", "computer/hand-back", [String: String]()) }
    nonisolated func unlockComputer(_ password: String) async throws {
        struct Receipt: Decodable { let unlocked: Bool }
        let receipt: Receipt = try await write("POST", "computer/unlock", ["password": password])
        guard receipt.unlocked else { throw Issue.unconfirmed }
    }
    nonisolated func revoke(_ device: DeviceList.Device) async throws {
        struct Receipt: Decodable { let revoked: Bool }
        let receipt: Receipt = try await write("DELETE", "devices/" + ComputerAPI.segment(device.id), [String: String]())
        guard receipt.revoked else { throw Issue.unconfirmed }
    }
}

extension WorkspaceScreenClient {
    enum Preview: Sendable { case status(WorkspaceClient.ComputerStatus), frame(Frame), end }

    @concurrent func preview(_ size: CGSize, receive: @escaping @MainActor @Sendable (Preview) async throws -> Bool) async throws {
        let path = "/api/computer/screen/stream?preview=1&width=\(Int(size.width))&height=\(Int(size.height))"
        try await api.frameEvents(path, epoch: epoch) { name, data in
            let event: Preview
            switch name {
            case "status": event = .status(try JSONDecoder().decode(WorkspaceClient.ComputerStatus.self, from: data))
            case "frame": event = .frame(try Frame(data))
            case "end": event = .end
            default: return true
            }
            try Task.checkCancellation()
            return try await receive(event)
        }
    }
}

@Observable
final class ComputerModel {
    enum Control: Hashable { case sharing, agent, login, awake, permissions, handBack, device(String) }

    let client: WorkspaceClient
    let session: WorkspaceSession
    private(set) var status: WorkspaceClient.ComputerStatus?
    private(set) var agent: WorkspaceClient.ComputerUse?
    private(set) var address: WorkspaceClient.ComputerAddress?
    private(set) var devices: WorkspaceClient.DeviceList?
    private(set) var pictures: [Int: WorkspaceScreenClient.Frame] = [:]
    private(set) var changing: [Control: Bool] = [:]
    private(set) var problem: String?
    @ObservationIgnored private var turn = 0

    init(_ client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
    }

    private var current: Bool { !Task.isCancelled && session.uses(client) }

    func follow() async {
        while !Task.isCancelled {
            await read()
            try? await Task.sleep(for: .seconds(3))
        }
    }

    func read() async {
        let asked = turn
        do {
            let next = try await client.computer()
            guard current, asked == turn else { return }
            show(next)
        } catch {
            guard current else { return }
            session.accessFailed(error, from: client)
            if status == nil { problem = session.ui.error(error) }
        }
    }

    func readAgent() async {
        guard let next = try? await client.computerUse(), current, changing[.agent] == nil else { return }
        agent = next
    }

    func readAddress() async {
        guard let next = try? await client.computerAddress(), current else { return }
        address = next
    }

    func followDevices() async {
        while !Task.isCancelled {
            if let next = try? await client.deviceList(), current { devices = next }
            try? await Task.sleep(for: .seconds(devices == nil ? 3 : 30))
        }
    }

    func preview(_ size: CGSize?) async {
        guard let size else { pictures = [:]; return }
        while !Task.isCancelled {
            try? await client.screen.preview(size) { [weak self] event in
                guard let self, session.uses(client) else { return false }
                switch event {
                case .status(let next): show(next)
                case .frame(let picture): if let id = picture.display, status?.previews == true { pictures[id] = picture }
                case .end: return false
                }
                return true
            }
            guard !Task.isCancelled else { return }
            await read()
            try? await Task.sleep(for: .seconds(2))
        }
    }

    func share(_ on: Bool) async {
        guard let next = await change(.sharing, to: on, { try await client.shareScreen(on) }) else { return }
        show(next)
        if on, next.bridge, !next.allowed { try? await client.askPermissions() }
    }

    func useAgent(_ on: Bool) async {
        guard let next = await change(.agent, to: on, { try await client.useComputer(on) }) else { return }
        agent = next
        if on, next.bridge, !next.screen || !next.accessibility { try? await client.askPermissions() }
    }

    func keepAwake(_ on: Bool) async {
        if let next = await change(.awake, to: on, { try await client.keepAwake(on) }) { show(next) }
    }

    func handBack() async {
        if let next = await change(.handBack, { try await client.handBackComputer() }) { show(next) }
    }

    func openAtLogin(_ on: Bool) async {
        guard let next = await change(.login, to: on, {
            try await client.openAtLogin(on)
            return try await client.computer()
        }) else { return }
        show(next)
    }

    func openLoginSettings() async { _ = await change(.permissions) { try await client.openLoginSettings() } }
    func askPermissions() async { _ = await change(.permissions) { try await client.askPermissions() } }

    func revoke(_ device: WorkspaceClient.DeviceList.Device) async {
        guard let next = await change(.device(device.id), {
            try await client.revoke(device)
            return try await client.deviceList()
        }) else { return }
        devices = next
    }

    private func show(_ next: WorkspaceClient.ComputerStatus) {
        problem = nil
        if next != status { status = next }
    }

    private func change<Answer>(_ control: Control, to on: Bool = true, _ request: () async throws -> Answer) async -> Answer? {
        guard changing[control] == nil, session.uses(client) else { return nil }
        changing[control] = on
        turn += 1
        defer { changing[control] = nil; turn += 1 }
        do {
            let answer = try await request()
            return current ? answer : nil
        } catch {
            guard current else { return nil }
            session.accessFailed(error, from: client)
            if session.uses(client) { AppModel.shared.show(session.ui.error(error)) }
            return nil
        }
    }
}
