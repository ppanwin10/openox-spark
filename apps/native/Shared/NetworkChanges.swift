import Foundation
import Network

/// Decision 0294: says when this device changes network (Wi-Fi to cellular, another Wi-Fi, a VPN coming up), so whatever waits on a connection from before starts
/// again at once instead of after the system's own timeout.
final class NetworkChanges {
    static let shared = NetworkChanges()
    nonisolated static let name = Notification.Name("OpenOxNetworkChanged")

    private var monitor: NWPathMonitor?
    private var last: String?

    func start() {
        guard monitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            let road = path.status == .satisfied ? "\(path.availableInterfaces.map(\.name)) \(path.gateways.map(\.debugDescription))" : ""
            Task { @MainActor in NetworkChanges.shared.heard(road) }
        }
        monitor.start(queue: DispatchQueue(label: "openox.network-changes"))
        self.monitor = monitor
    }

    /// The first report is where the device already is, and losing the network is no change to act on until there is one again.
    private func heard(_ road: String) {
        guard road != last else { return }
        let first = last == nil
        last = road
        if !first, !road.isEmpty { NotificationCenter.default.post(name: Self.name, object: nil) }
    }
}
