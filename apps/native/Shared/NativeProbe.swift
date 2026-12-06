import Foundation
import OSLog
import WebKit

/// Decision 0064 (build 11): `openoxNative.probe()`. When the page can't reach its Host, it asks the app why; the app's own check answers in the page's words
/// (connection.ts `ProbeKind`): ok, offline, tailnet, refused, timeout, address or identity.
final class NativeProbe: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeProbe"
    private let host: HostRecord

    init(host: HostRecord) { self.host = host }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        // Only the Host's own page, in the main frame, may ask.
        guard message.frameInfo.isMainFrame, let origin = components.url, HostAddress.sameOrigin(origin, host.origin) else { replyHandler(nil, "refused"); return }
        let host = self.host
        Task { @MainActor in
            let kind = await Self.kind(for: host)
            Log.workspace.info("probe host=\(host.address, privacy: .public) kind=\(kind, privacy: .public)")
            replyHandler(["kind": kind], nil)
        }
    }

    static func kind(for host: HostRecord) async -> String {
        do {
            _ = try await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host), caFingerprint: host.caFingerprint)
            return "ok"
        } catch HostProbeError.certificate {
            return "identity"
        } catch HostProbeError.wrongHost {
            return "identity"
        } catch HostProbeError.incompatible {
            // Something in front of the Host (Tailscale Serve) answered, but OpenOx behind it didn't.
            return "refused"
        } catch HostProbeError.unreachable(_, let code) {
            return kind(code: code, origin: host.origin, tunnel: tunnelUp())
        } catch {
            return "timeout"
        }
    }

    /// `tunnel`: a VPN (Tailscale's among them) is connected on this device.
    static func kind(code: URLError.Code?, origin: URL, tunnel: Bool) -> String {
        let tailnet = HostRoute(origin) == .tailnet
        switch code {
        case .notConnectedToInternet?, .dataNotAllowed?, .internationalRoamingOff?: return "offline"
        // The computer answered, but nothing listens there: OpenOx is closed or its Host stopped.
        case .cannotConnectToHost?: return "refused"
        // A Tailscale name resolves only while Tailscale is connected.
        case .cannotFindHost?, .dnsLookupFailed?: return tailnet ? "tailnet" : "address"
        default: return tailnet && !tunnel ? "tailnet" : "timeout"
        }
    }

    /// Whether a VPN tunnel is up on this device, as the system's per-interface network settings list it.
    static func tunnelUp() -> Bool {
        guard let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String: Any],
              let scoped = settings["__SCOPED__"] as? [String: Any] else { return true }
        return scoped.keys.contains { $0.hasPrefix("utun") || $0.hasPrefix("ipsec") || $0.hasPrefix("ppp") || $0.hasPrefix("tun") }
    }
}
