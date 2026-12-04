import OSLog
import UIKit

/// Decision 0056: the workspace asks for the system's haptics through the app's bridge (`openoxNative.haptic`).
@MainActor
enum Haptics {
    private static let selection = UISelectionFeedbackGenerator()
    private static let light = UIImpactFeedbackGenerator(style: .light)
    private static let medium = UIImpactFeedbackGenerator(style: .medium)
    private static let notification = UINotificationFeedbackGenerator()

    static func play(_ kind: String) {
        switch kind {
        case "selection": selection.selectionChanged()
        case "light": light.impactOccurred()
        case "medium": medium.impactOccurred()
        case "success": notification.notificationOccurred(.success)
        case "warning": notification.notificationOccurred(.warning)
        case "error": notification.notificationOccurred(.error)
        default: return
        }
        #if DEBUG
        Log.workspace.info("haptic \(kind, privacy: .public)")
        #endif
    }
}
