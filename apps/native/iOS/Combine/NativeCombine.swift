import Foundation
import OSLog
import WebKit

/// Decision 0083 (part 2): on This iPhone's own page, Settings › Where OpenOx runs lists one "Combine This iPhone into {computer}" row per paired computer.
/// `openoxNative.combineTargets()` answers with those computers, and `combine(id)` opens joining one of them.
final class NativeCombine: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "openoxNativeCombine"
    private let host: HostRecord

    init(host: HostRecord) { self.host = host }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let security = message.frameInfo.securityOrigin
        var components = URLComponents()
        components.scheme = security.protocol
        components.host = security.host
        // Only This iPhone's page, in the main frame, may ask.
        guard message.frameInfo.isMainFrame, host.kind == .thisIPhone, let origin = components.url, host.owns(origin),
              let body = message.body as? [String: Any] else { replyHandler(nil, "refused"); return }
        let computers = AppModel.shared.store.visible.filter { $0.kind == .remote }
        switch body["action"] as? String {
        case "list":
            replyHandler(computers.map { ["id": $0.id.uuidString, "name": $0.name] }, nil)
        case "start":
            guard let id = body["id"] as? String, let computer = computers.first(where: { $0.id.uuidString == id }) else { replyHandler(false, nil); return }
            Log.workspace.info("combine asked from settings host=\(computer.address, privacy: .public)")
            Task { await CombineCenter.shared.offer(computer, explicit: true) }
            replyHandler(true, nil)
        default:
            replyHandler(nil, "unknown")
        }
    }
}
