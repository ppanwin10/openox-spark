import AVFoundation
import AppKit
import ServiceManagement
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct ConsoleWindowView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismissWindow) private var dismissWindow

    var body: some View {
        Group {
            if let url = model.consoleURL {
                ConsoleWebView(url: url).id(url)
            } else {
                MessageView(symbol: "slider.horizontal.3", title: String(localized: "Host Console"),
                            message: String(localized: "Open the console from the Host menu while the Host on this Mac is running.")) { EmptyView() }
            }
        }
        .frame(minWidth: 640, minHeight: 520)
        .background(Color.workspaceBackground)
        .navigationTitle(String(localized: "Host Console"))
        .onAppear { if model.consoleURL == nil { dismissWindow(id: "console") } }
        .onDisappear { model.consoleURL = nil }
    }
}

struct ConsoleWebView: NSViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        #if DEBUG
        view.keepRenderingForAutomation()
        #endif
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.load(URLRequest(url: url))
        AppModel.shared.consoleWebView = view
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private var model: AppModel { .shared }
        private var popups: [WKWebView] = []

        private func belongsToConsole(_ url: URL) -> Bool {
            url.scheme == "about" || model.consoleURL.map { HostAddress.sameOrigin(url, $0) } == true
        }

        private func leave(_ url: URL) {
            if HostAddress.sameOrigin(url, model.localHost.origin) {
                model.open(url, in: model.localHost.record(in: model.store))
                NSApp.activate()
                model.showMainWindow?()
            } else if ["http", "https"].contains(url.scheme ?? "") {
                NSWorkspace.shared.open(url)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { decisionHandler(.cancel); return }
            if belongsToConsole(url) || action.targetFrame.map({ !$0.isMainFrame }) == true { decisionHandler(.allow); return }
            decisionHandler(.cancel)
            leave(url)
            if let index = popups.firstIndex(where: { $0 === webView }) { popups.remove(at: index) }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard let url = action.request.url else { return nil }
            guard belongsToConsole(url) else { leave(url); return nil }
            let popup = WKWebView(frame: .zero, configuration: configuration)
            popup.navigationDelegate = self
            popup.uiDelegate = self
            popups.append(popup)
            return popup
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { finish(webView) }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(webView) }

        private func finish(_ webView: WKWebView) {
            guard let index = popups.firstIndex(where: { $0 === webView }) else { return }
            popups.remove(at: index)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
            await Dialogs.ask(message, in: webView, buttons: [String(localized: "OK"), String(localized: "Cancel")]) == 0
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
            _ = await Dialogs.ask(message, in: webView, buttons: [String(localized: "OK")])
        }
    }
}

struct CameraScanner: View {
    let found: (String) -> Void
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        ZStack {
            Color.black
            if AVCaptureDevice.default(for: .video) == nil {
                unavailable(String(localized: "This Mac has no camera. Paste the link or choose a picture of the code instead."), settings: false)
            } else if access == .notDetermined {
                ProgressView().task { access = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied }
            } else if access != .authorized {
                unavailable(String(localized: "Allow camera access for OpenOx in System Settings › Privacy & Security › Camera."), settings: true)
            } else {
                CameraPreview(found: found)
            }
        }
    }

    private func unavailable(_ text: String, settings: Bool) -> some View {
        VStack(spacing: 14) {
            Image(systemName: "camera.fill").font(.system(size: 28)).foregroundStyle(.white.opacity(0.7))
            Text(text).font(.callout).foregroundStyle(.white.opacity(0.85)).multilineTextAlignment(.center)
            if settings, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera") {
                Button(String(localized: "Open System Settings")) { NSWorkspace.shared.open(url) }
            }
        }
        .padding(24)
    }
}

private struct CameraPreview: NSViewRepresentable {
    let found: (String) -> Void

    func makeCoordinator() -> CameraCapture { CameraCapture() }

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        view.wantsLayer = true
        let preview = AVCaptureVideoPreviewLayer(session: context.coordinator.session)
        preview.videoGravity = .resizeAspectFill
        preview.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
        view.layer = preview
        context.coordinator.found = found
        context.coordinator.start()
        return view
    }

    func updateNSView(_ view: NSView, context: Context) { context.coordinator.found = found }

    static func dismantleNSView(_ view: NSView, coordinator: CameraCapture) { coordinator.stop() }
}

nonisolated final class CameraCapture: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "com.openox.agent.qr")
    private var last = Date.distantPast
    private var delivered = false
    @MainActor var found: ((String) -> Void)?

    func start() {
        queue.async { [self] in
            guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device) else { return }
            session.beginConfiguration()
            if session.canAddInput(input) { session.addInput(input) }
            let output = AVCaptureVideoDataOutput()
            output.alwaysDiscardsLateVideoFrames = true
            output.setSampleBufferDelegate(self, queue: queue)
            if session.canAddOutput(output) { session.addOutput(output) }
            session.commitConfiguration()
            session.startRunning()
        }
    }

    func stop() { queue.async { [self] in session.stopRunning() } }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard Date().timeIntervalSince(last) > 0.3, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        last = Date()
        guard let payload = QRCodeReader.payloads(in: buffer).first else { delivered = false; return }
        if delivered { return }
        delivered = true
        DispatchQueue.main.async { [self] in
            MainActor.assumeIsolated { found?(payload) }
        }
    }
}

struct PictureQRPicker: View {
    let picked: (CGImage?) -> Void
    @State private var choosing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "Choose a screenshot or photo that shows the Host's pairing QR code."))
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
            Button(String(localized: "Choose Image…")) { choosing = true }
                .buttonStyle(PillButtonStyle())
                .accessibilityIdentifier("add.choose-image")
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.image]) { result in
            guard case .success(let url) = result else { return }
            var rect = CGRect.zero
            picked(NSImage(contentsOf: url)?.cgImage(forProposedRect: &rect, context: nil, hints: nil))
        }
    }
}

/// Decision 0080 (rule W8): "Keep OpenOx running?", asked once when the app first starts its Host on a new install. Nothing changes until a button is
/// chosen; Keep OpenOx running then shows what macOS made of the login item.
struct KeepRunningView: View {
    private enum Step { case asking, done, needsApproval }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var step = Step.asking
    private let laptop = ComputerBridge.shared.laptop

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(String(localized: "Keep OpenOx running?"))
                .font(.title3.weight(.semibold))
                .foregroundStyle(Theme.text)
            Text(String(localized: "OpenOx can only work for you while this Mac is on and awake."))
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
            VStack(alignment: .leading, spacing: 10) {
                Text(String(localized: "This turns on:"))
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(Theme.text)
                line(String(localized: "Open OpenOx when you log in"), symbol: "power", color: Theme.accent)
                line(String(localized: "Keep this Mac awake while it's plugged in"), symbol: "powerplug", color: Theme.accent)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline, lineWidth: 1))
            .padding(.top, 18)
            line(laptop ? String(localized: "On a MacBook, keep it plugged in with the lid open. A closed lid still sleeps, unless a display, keyboard and mouse are connected.")
                 : String(localized: "Best for running all the time: a Mac that stays on, like a Mac mini or iMac."),
                 symbol: laptop ? "laptopcomputer" : "desktopcomputer", color: Theme.secondaryText)
                .padding(.top, 18)
                .accessibilityIdentifier("keep-running.advice")
            Text(String(localized: "You can change this anytime on the Computer tab."))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
            actions
                .padding(.top, 24)
        }
        .frame(width: 420, alignment: .leading)
        .padding(Theme.edge)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("keep-running")
        .task {
            // Back from System Settings, the result follows what was turned on there.
            for await _ in NotificationCenter.default.notifications(named: NSApplication.didBecomeActiveNotification) where step == .needsApproval { check() }
        }
    }

    @ViewBuilder private var actions: some View {
        switch step {
        case .asking:
            VStack(spacing: 10) {
                Button(String(localized: "Keep OpenOx running"), action: keepRunning)
                    .buttonStyle(PillButtonStyle())
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("keep-running.keep")
                Button(String(localized: "Not now")) { dismiss() }
                    .buttonStyle(PillButtonStyle(kind: .secondary))
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("keep-running.not-now")
            }
        case .done:
            VStack(alignment: .leading, spacing: 16) {
                line(String(localized: "Done. OpenOx opens when you log in."), symbol: "checkmark.circle.fill", color: Theme.accent)
                    .accessibilityIdentifier("keep-running.result")
                Button(String(localized: "Done")) { dismiss() }
                    .buttonStyle(PillButtonStyle())
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("keep-running.done")
            }
        case .needsApproval:
            VStack(alignment: .leading, spacing: 16) {
                line(String(localized: "macOS needs your OK: open System Settings › General › Login Items and turn on OpenOx."),
                     symbol: "exclamationmark.circle.fill", color: .orange)
                    .accessibilityIdentifier("keep-running.result")
                VStack(spacing: 10) {
                    Button(String(localized: "Open System Settings")) { SMAppService.openSystemSettingsLoginItems() }
                        .buttonStyle(PillButtonStyle())
                        .keyboardShortcut(.defaultAction)
                        .accessibilityIdentifier("keep-running.settings")
                    Button(String(localized: "Done")) { dismiss() }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .keyboardShortcut(.cancelAction)
                        .accessibilityIdentifier("keep-running.done")
                }
            }
        }
    }

    private func line(_ text: String, symbol: String, color: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol)
                .foregroundStyle(color)
                .frame(width: 18)
                .accessibilityHidden(true)
            Text(text)
                .foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.callout)
    }

    private func keepRunning() {
        model.localHost.loginItemEnabled = true
        model.localHost.autoStart = true
        ComputerBridge.shared.askKeepAwake(true)
        ComputerBridge.shared.sendReadiness()
        check()
    }

    private func check() {
        step = model.localHost.loginItemEnabled ? .done : .needsApproval
    }
}
