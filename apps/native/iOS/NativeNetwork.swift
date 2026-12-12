import Foundation
import Network
import UIKit
import WebKit

/// Decision 0105 (2b-3b, iPhone build 23): `openoxNative.network()`. A computer's page keeping a full copy asks before each pair of reads whether to fill the
/// copy now: on Wi-Fi or a wired connection, or on any connection while charging; never in Low Data Mode, nor in Low Power Mode unless charging.
final class NativeNetwork: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeNetwork"
    private let host: HostRecord

    init(host: HostRecord) {
        self.host = host
        super.init()
        NetworkWatch.shared.start()
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        // Only the Host's own page, in the main frame, may ask (as with probe()).
        guard message.frameInfo.isMainFrame, let origin = components.url, HostAddress.sameOrigin(origin, host.origin) else { replyHandler(nil, "refused"); return }
        replyHandler(NetworkWatch.shared.state.reply, nil)
    }
}

/// The network this iPhone uses, and its power, as the system reports them.
final class NetworkWatch {
    static let shared = NetworkWatch()
    private var monitor: NWPathMonitor?
    private var path: NWPath?

    struct State: Equatable {
        var network: String
        var expensive: Bool
        var constrained: Bool
        var charging: Bool
        var lowPower: Bool

        /// Wi-Fi or a wired connection that costs nothing, or any connection while charging; never with data limited, nor saving power unless charging.
        var fill: Bool {
            network != "none" && !constrained && (!lowPower || charging) && (charging || !expensive && (network == "wifi" || network == "wired"))
        }

        var reply: [String: Any] {
            ["fill": fill, "network": network, "expensive": expensive, "constrained": constrained, "charging": charging, "lowPower": lowPower]
        }
    }

    func start() {
        guard monitor == nil else { return }
        UIDevice.current.isBatteryMonitoringEnabled = true
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in Task { @MainActor in NetworkWatch.shared.path = path } }
        monitor.start(queue: DispatchQueue(label: "openox.network-watch"))
        self.monitor = monitor
    }

    var state: State {
        // Before the first update arrives, the monitor's own current path.
        let path = path ?? monitor?.currentPath
        var network = "none"
        if let path, path.status == .satisfied {
            network = path.usesInterfaceType(.wifi) ? "wifi" : path.usesInterfaceType(.wiredEthernet) ? "wired" : path.usesInterfaceType(.cellular) ? "cellular" : "other"
        }
        let battery = UIDevice.current.batteryState
        return State(network: network, expensive: path?.isExpensive ?? true, constrained: path?.isConstrained ?? false,
                     charging: battery == .charging || battery == .full, lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled)
    }
}
