import AVFoundation
import PhotosUI
import SwiftUI
import UIKit
import UserNotifications
import Vision
import VisionKit

@main
struct OpenOxApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model: AppModel

    init() {
        // Before anything (the model, WebKit) starts JavaScriptCore.
        PhoneCore.runLikeAnIPhone()
        _model = State(initialValue: AppModel.shared)
        UsedKeyboard.watch()
        // Decision 0083 (part 2b): This iPhone's core is read-only while it's put away, from its first request on.
        if PhoneCore.enabled {
            PhoneCore.shared.setReadOnly(AppModel.shared.store.thisIPhone?.putAway)
            HostStore.putAwayChanged = { PhoneCore.shared.setReadOnly($0) }
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Theme.accent)
                // Decision 0055: full-screen control hides the status bar and home indicator and allows landscape, only while it's open.
                .statusBarHidden(model.landscapeAllowed)
                .persistentSystemOverlays(model.landscapeAllowed ? .hidden : .automatic)
                .onChange(of: model.landscapeAllowed) { _, on in AppDelegate.orientationsChanged(fullControl: on) }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        AppModel.shared.landscapeAllowed ? .allButUpsideDown : .portrait
    }

    /// Asks the window to re-read the allowed orientations; closing full-screen control turns the app back to portrait.
    static func orientationsChanged(fullControl: Bool) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { window.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
            if !fullControl { scene.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait)) { _ in } }
        }
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        application.shortcutItems = QuickAction.allCases.map(\.item)
        // Decision 0082 (12b): This iPhone's reminders; set before launch ends, so a tap that launched the app is delivered.
        if PhoneCore.enabled {
            PhoneReminders.shared.opens = { target in
                // Not while This iPhone is put away (decision 0083): its reminders have moved, or are held.
                guard let host = AppModel.shared.store.thisIPhone, host.putAway == nil,
                      let url = URL(string: PhoneCore.origin.absoluteString + "/" + target) else { return }
                AppModel.shared.open(url, in: host)
            }
            // Decision 0085: an away chat's reminder opens that chat, over its computer's workspace.
            if AwayCenter.enabled { PhoneReminders.shared.opensAway = { space, target in AwayCenter.shared.openReminder(space: space, target: target) } }
            UNUserNotificationCenter.current().delegate = PhoneReminders.shared
        }
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if let item = options.shortcutItem { QuickAction(rawValue: item.type)?.perform() }
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    // Decision 0051: pairing links open the app, from the page's Universal Link or its Open in OpenOx button.
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        let web = connectionOptions.userActivities.first { $0.activityType == NSUserActivityTypeBrowsingWeb }?.webpageURL
        if let url = connectionOptions.urlContexts.first?.url ?? web { AppModel.shared.openLink(url) }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        if let url = URLContexts.first?.url { AppModel.shared.openLink(url) }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if userActivity.activityType == NSUserActivityTypeBrowsingWeb, let url = userActivity.webpageURL { AppModel.shared.openLink(url) }
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        let action = QuickAction(rawValue: shortcutItem.type)
        action?.perform()
        completionHandler(action != nil)
    }
}

enum QuickAction: String, CaseIterable {
    case scan = "com.openox.agent.scan"
    case hosts = "com.openox.agent.hosts"

    var item: UIApplicationShortcutItem {
        switch self {
        case .scan: UIApplicationShortcutItem(type: rawValue, localizedTitle: String(localized: "Scan QR Code"), localizedSubtitle: nil,
                                              icon: UIApplicationShortcutIcon(systemImageName: "qrcode.viewfinder"))
        case .hosts: UIApplicationShortcutItem(type: rawValue, localizedTitle: String(localized: "Hosts"), localizedSubtitle: nil,
                                               icon: UIApplicationShortcutIcon(systemImageName: "server.rack"))
        }
    }

    func perform() {
        AppModel.shared.sheet = switch self {
        case .scan: .add(.scan)
        case .hosts: AppModel.shared.store.hosts.isEmpty ? .add(.scan) : .hosts
        }
    }
}

struct CameraScanner: View {
    let found: (String) -> Void
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        ZStack {
            Color.black
            if !DataScannerViewController.isSupported {
                unavailable(String(localized: "The camera scanner isn't available on this device. Paste the link or choose a picture of the code instead."), settings: false)
            } else if access == .notDetermined {
                ProgressView().tint(.white).task {
                    access = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied
                }
            } else if access != .authorized || !DataScannerViewController.isAvailable {
                unavailable(String(localized: "Allow camera access for OpenOx in Settings to scan the code."), settings: true)
            } else {
                DataScanner(found: found)
            }
        }
    }

    private func unavailable(_ text: String, settings: Bool) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "camera.fill").font(.system(size: 28)).foregroundStyle(.white.opacity(0.7))
            Text(text).font(.callout).foregroundStyle(.white.opacity(0.85)).multilineTextAlignment(.center)
            if settings, let url = URL(string: UIApplication.openSettingsURLString) {
                Button(String(localized: "Open Settings")) { UIApplication.shared.open(url) }
                    .buttonStyle(.borderedProminent)
            }
        }
        .padding(24)
    }
}

private struct DataScanner: UIViewControllerRepresentable {
    let found: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
                                                   recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false,
                                                   isPinchToZoomEnabled: true, isGuidanceEnabled: true, isHighlightingEnabled: true)
        controller.delegate = context.coordinator
        DispatchQueue.main.async { try? controller.startScanning() }
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) { context.coordinator.found = found }

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) { controller.stopScanning() }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var found: (String) -> Void
        init(found: @escaping (String) -> Void) { self.found = found }

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in added {
                if case .barcode(let code) = item, let payload = code.payloadStringValue {
                    found(payload)
                    return
                }
            }
        }
    }
}

struct PictureQRPicker: View {
    let picked: (CGImage?) -> Void
    @State private var item: PhotosPickerItem?

    var body: some View {
        PhotosPicker(selection: $item, matching: .images, photoLibrary: .shared()) {
            Label(String(localized: "Choose Photo"), systemImage: "photo")
        }
        .photosPickerStyle(.inline)
        .photosPickerDisabledCapabilities([.selectionActions])
        .frame(height: 440)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityIdentifier("add.photos")
        .onChange(of: item) { _, item in
            guard let item else { return }
            Task {
                let data = try? await item.loadTransferable(type: Data.self)
                picked(data.flatMap(UIImage.init(data:))?.cgImage)
                self.item = nil
            }
        }
    }
}
