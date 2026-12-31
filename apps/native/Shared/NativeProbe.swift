import Foundation
import OSLog
import WebKit

/// Decision 0064 (build 11): `openoxNative.probe()`. When the page can't reach its Host, it asks the app why; the app's own check answers in the page's words
/// (connection.ts `ProbeKind`): ok, offline, tailnet, refused, timeout, address or identity.
final class NativeProbe: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeProbe"
    private let host: HostRecord
    private let offersSignOut: Bool

    init(host: HostRecord, offersSignOut: Bool) {
        self.host = host
        self.offersSignOut = offersSignOut
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        if security.port != 0 { components.port = security.port }
        // Only the Host's own page, in the main frame, may ask.
        guard message.frameInfo.isMainFrame, let origin = components.url, HostAddress.sameOrigin(origin, host.origin) else { replyHandler(nil, "refused"); return }
        if let action = message.body as? String, action == "sign-out-ready" {
            replyHandler(signOutReady(message.webView), nil)
            return
        }
        // Decision 0294: the Host's page is fetched to this device; which build is here now, "" when the Host has none to keep, or null when it can't be had now.
        if let action = message.body as? String, action == "update" {
            let host = self.host
            Task { @MainActor in
                switch await OfflineShell.update(host, now: true) {
                case .here: replyHandler(OfflineShell.saved(for: host.id)?.build ?? "", nil)
                case .none: replyHandler("", nil)
                case .later: replyHandler(NSNull(), nil)
                }
            }
            return
        }
        let host = self.host
        Task { @MainActor in
            let kind = await Self.kind(for: host)
            Log.workspace.info("probe host=\(host.address, privacy: .public) kind=\(kind, privacy: .public)")
            replyHandler(["kind": kind], nil)
        }
    }

    private func signOutReady(_ view: WKWebView?) -> Bool {
        let app = AppModel.shared
        guard offersSignOut, !app.blocksSignOut, app.sheet == nil,
              let view, app.webView === view, view.configuration.websiteDataStore === WebsiteData.store(for: host.id),
              let url = view.url, host.owns(url), ["/", "/index.html"].contains(url.path), url.query == nil, !view.isLoading,
              view.microphoneCaptureState == .none, view.cameraCaptureState == .none,
              let selected = app.store.selected, selected.id == host.id, selected.kind == host.kind, selected.origin == host.origin,
              selected.connectionID == host.connectionID, selected.caFingerprint == host.caFingerprint else { return false }
        #if os(iOS)
        guard !app.previewPresented, !app.nativeViewer, app.dismissingPreviewForSpace == nil else { return false }
        #else
        guard !app.switchingWorkspace, !app.usesNativeMain, view.window?.attachedSheet == nil else { return false }
        #endif
        guard let session = app.switchingSession else { return true }
        return session.matches(host) && !session.settingsPresented && !session.skillsPresented && !session.holdsSignOut
    }

    static func kind(for host: HostRecord) async -> String {
        do {
            _ = try await HostProbe.session(origin: host.origin, cookies: await WebsiteData.cookies(for: host), caFingerprint: host.caFingerprint)
            return "ok"
        } catch HostProbeError.certificate {
            return "identity"
        } catch HostProbeError.wrongHost {
            return "identity"
        } catch HostProbeError.incompatible, HostProbeError.notReady {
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
