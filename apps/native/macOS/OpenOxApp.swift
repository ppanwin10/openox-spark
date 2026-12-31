import AppKit
import SwiftUI
import UniformTypeIdentifiers
import WebKit

@main
struct OpenOxApp: App {
    @NSApplicationDelegateAdaptor(MacAppDelegate.self) private var delegate
    @State private var model = AppModel.shared

    init() {
        // Decision 0313: text as thin as the page draws it. macOS makes it bolder otherwise; a person's own choice of smoothing stays.
        if AppModel.nativeOnly { UserDefaults.standard.register(defaults: ["AppleFontSmoothing": 0]) }
    }

    var body: some Scene {
        Window(Text(verbatim: "OpenOx"), id: "main") {
            MacRootView()
                .environment(model)
                .tint(Theme.accent)
        }
        .defaultSize(width: 1280, height: 820)
        .windowToolbarStyle(.unifiedCompact(showsTitle: true))
        .handlesExternalEvents(matching: [])
        .commands { HostCommands(model: model) }

        Window(String(localized: "Host Console"), id: "console") {
            ConsoleWindowView()
                .environment(model)
                .tint(Theme.accent)
        }
        .defaultSize(width: 980, height: 760)
        .handlesExternalEvents(matching: [])

        #if OX_NATIVE_WORKSPACE
        Window(String(localized: "Native workspace preview"), id: "native-workspace") {
            NativeWorkspaceView()
                .environment(model)
                .tint(Theme.accent)
                .preferredColorScheme(model.workspaceTheme?.host == model.store.selectedID ? model.workspaceTheme?.scheme : nil)
                .frame(minWidth: 768, minHeight: 520)
        }
        .defaultSize(width: 1200, height: 800)
        .windowStyle(.hiddenTitleBar)
        .handlesExternalEvents(matching: [])
        #endif
    }
}

final class MacAppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        ComputerBridge.shared.start(localHost: AppModel.shared.localHost)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls { AppModel.shared.handleIncoming(url) }
    }

    func applicationWillTerminate(_ notification: Notification) { ComputerBridge.shared.lockBeforeQuitting() }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

struct MacRootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        if AppModel.workspaceChrome {
            content
                .preferredColorScheme(model.workspaceTheme?.host == model.store.selectedID ? model.workspaceTheme?.scheme : nil)
                .toolbarBackground(Color.workspaceBackground, for: .windowToolbar)
                .toolbarBackground(model.compactTitle ? .hidden : .visible, for: .windowToolbar)
                .background { TitleLine(hidden: model.compactTitle) }
                .ignoresSafeArea(edges: model.compactTitle ? .top : [])
        } else {
            content
        }
    }

    private var content: some View {
        RootView()
            .frame(minWidth: AppModel.workspaceChrome ? 768 : 720, minHeight: 520)
            .modifier(HostSwitchAlert(inPicker: false))
            .toolbar {
                if !model.compactTitle {
                    ToolbarItem(placement: .primaryAction) { HostsToolbarMenu() }
                }
            }
            .task {
                model.showMainWindow = {
                    openWindow(id: "main")
                    DispatchQueue.main.async {
                        NSApp.windows.first { $0.identifier?.rawValue.hasPrefix("main") == true }?.makeKeyAndOrderFront(nil)
                    }
                }
                model.openConsoleWindow = { openWindow(id: "console") }
                #if OX_NATIVE_WORKSPACE
                if !AppModel.nativeOnly { model.showPreviewWindow = { openWindow(id: "native-workspace") } }
                #endif
                await model.localHost.refresh()
            }
    }
}

/// What scrolls under a title bar without a title gets no line across it.
private struct TitleLine: NSViewRepresentable {
    let hidden: Bool

    final class Line: NSView {
        var none = false { didSet { apply() } }
        override func viewDidMoveToWindow() { apply() }
        private func apply() { window?.titlebarSeparatorStyle = none ? .none : .automatic }
    }

    func makeNSView(context: Context) -> Line { Line() }
    func updateNSView(_ line: Line, context: Context) { line.none = hidden }
}

struct HostsToolbarMenu: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Menu {
            HostSwitchItems()
            Divider()
            Button(String(localized: "Connect to Another Host…")) { model.sheet = .add(.scan) }
            Button(String(localized: "Manage Hosts…")) { model.sheet = .hosts }
        } label: {
            Label(String(localized: "Hosts"), systemImage: "server.rack")
        }
        // Without it, accessibility names the toolbar menu "chevron.pulldown".
        .accessibilityLabel(String(localized: "Hosts"))
        .help(String(localized: "Switch Host"))
        .accessibilityIdentifier("toolbar.hosts")
    }
}

extension AppModel {
    fileprivate static let hostShortcuts = "123456789".map { KeyboardShortcut(KeyEquivalent($0), modifiers: .command) }

    var hostCommandsEnabled: Bool {
        !Self.nativeHostSwitch || (sheet == nil && hostSwitch == nil && !switchingWorkspace && !fullControl)
    }

    func performWorkspaceHostShortcut(_ event: NSEvent) -> Bool {
        guard Self.nativeHostSwitch, hostCommandsEnabled, event.type == .keyDown,
              event.modifierFlags.intersection(.deviceIndependentFlagsMask).subtracting([.capsLock, .numericPad]) == .command,
              let text = event.charactersIgnoringModifiers, text.count == 1, let key = text.first,
              let index = Self.hostShortcuts.firstIndex(where: { $0.key.character == key }),
              store.hosts.indices.contains(index), let current = store.selected else { return false }
        let target = store.hosts[index]
        if !event.isARepeat, target.id != current.id { selectSavedHost(target) }
        return true
    }
}

struct HostSwitchItems: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ForEach(Array(model.store.hosts.enumerated()), id: \.element.id) { index, host in
            // The app keeps running with its window closed; switching from the menu bar shows the chosen Host.
            Toggle(isOn: Binding(get: { model.store.selectedID == host.id }, set: { on in
                guard on, model.hostCommandsEnabled else { return }
                model.selectSavedHost(host)
                openWindow(id: "main")
            })) {
                Text(verbatim: host.kind == .thisMac ? "\(host.name) — \(model.localHost.statusText)" : host.name)
            }
            .disabled(!model.hostCommandsEnabled)
            .keyboardShortcut(AppModel.hostShortcuts.indices.contains(index) ? AppModel.hostShortcuts[index] : nil)
        }
    }
}

struct HostCommands: Commands {
    let model: AppModel

    var body: some Commands {
        CommandGroup(replacing: .newItem) {}
        CommandMenu(String(localized: "Host")) {
            HostMenuContent().environment(model)
        }
        CommandGroup(before: .toolbar) {
            WorkspaceCommand().environment(model)
            Button(String(localized: "Reload")) { model.reload() }.keyboardShortcut("r")
            ZoomCommands().environment(model)
            Divider()
        }
    }
}

private struct WorkspaceCommand: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        if AppModel.nativeOnly {
            EmptyView()
        } else if let host = model.nativeMainHost {
            Toggle(String(localized: "Use Native Workspace"), isOn: Binding(get: { model.usesNativeMain }, set: { on in
                Task {
                    guard model.nativeMainHost?.id == host.id else { return }
                    await model.chooseNativeMain(on)
                }
            }))
            .disabled(model.switchingWorkspace || model.fullControl)
            .accessibilityIdentifier("workspace.native-main")
        } else if AppModel.nativeWorkspace {
            Button(String(localized: "Native workspace preview")) {
                model.preparePreview()
                openWindow(id: "native-workspace")
            }
            .disabled(model.previewHost == nil)
            .accessibilityIdentifier("workspace.preview")
        }
    }
}

/// Decision 0063: View's zoom items, there only while the app itself may zoom (the workspace's app shell keeps it at its size). A view, so the menu follows the model.
struct ZoomCommands: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.appZoom && !model.usesNativeMain {
            Button(String(localized: "Actual Size")) { zoom { _ in 1 } }.keyboardShortcut("0")
            Button(String(localized: "Zoom In")) { zoom { min($0 + 0.1, 3) } }.keyboardShortcut("+")
            Button(String(localized: "Zoom Out")) { zoom { max($0 - 0.1, 0.5) } }.keyboardShortcut("-")
        }
    }

    /// A menu drawn before the page asked (macOS can show it, or take its shortcut, before SwiftUI redraws it) still doesn't zoom.
    private func zoom(_ next: (CGFloat) -> CGFloat) {
        guard model.appZoom, !model.usesNativeMain, let webView = model.webView else { return }
        webView.pageZoom = next(webView.pageZoom)
    }
}

struct HostMenuContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @State private var confirmingStop = false

    var body: some View {
        @Bindable var local = model.localHost
        if model.localHost.isRunning {
            Button(String(localized: "Stop Host…")) { confirmStop() }
        } else {
            Button(String(localized: "Start Host on This Mac")) { startLocal() }
                .disabled(model.localHost.state == .starting || model.localHost.state == .stopping)
        }
        Button(String(localized: "Pair a Phone…")) { openConsole("pair") }.disabled(!model.localHost.isRunning)
        Button(String(localized: "Host Console…")) { openConsole("open") }.disabled(!model.localHost.isRunning)
        Divider()
        Button(String(localized: "Connect to Another Host…")) { present(.add(.scan)) }
        Menu(String(localized: "Switch Host")) { HostSwitchItems() }.disabled(model.store.hosts.isEmpty)
        Button(String(localized: "Manage Hosts…")) { present(.hosts) }
        Divider()
        Button(String(localized: "Show Host Log")) { NSWorkspace.shared.open(model.localHost.logURL) }
            .disabled(!FileManager.default.fileExists(atPath: model.localHost.logURL.path))
        Toggle(String(localized: "Open at Login"), isOn: $local.loginItemEnabled)
    }

    // Sheets belong to the main window, which may be closed while the app keeps running.
    private func present(_ sheet: AppSheet) {
        model.sheet = sheet
        openWindow(id: "main")
    }

    private func startLocal() {
        let record = model.localHost.record(in: model.store)
        model.localHost.autoStart = true
        model.store.select(record.id)
        Task { try? await model.localHost.start() }
    }

    private func confirmStop() {
        let alert = NSAlert()
        alert.messageText = String(localized: "Stop the Host?")
        alert.informativeText = !model.localHost.isOwned
            ? String(localized: "This Host was started outside the app. Reminders, schedules and background work pause until it starts again. Your chats and data stay on this Mac.")
            : String(localized: "Reminders, schedules and background work pause until you start it again. Your chats and data stay on this Mac.")
        alert.addButton(withTitle: String(localized: "Stop Host"))
        alert.addButton(withTitle: String(localized: "Cancel"))
        alert.buttons.first?.hasDestructiveAction = true
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        Task { await model.localHost.stop() }
    }

    private func openConsole(_ action: String) {
        Task {
            do {
                switch try await model.hostConsoleTarget(action) {
                case .computerPage: openWindow(id: "main")
                case .console(let url):
                    model.consoleURL = url
                    openWindow(id: "console")
                }
            } catch { model.show(error.localizedDescription) }
        }
    }
}

struct StartLocalHostButton: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 8) {
            Button {
                let record = model.localHost.record(in: model.store)
                model.localHost.autoStart = true
                model.store.select(record.id)
            } label: {
                Label(String(localized: "Start the Host on This Mac"), systemImage: "play.fill")
            }
            .buttonStyle(PillButtonStyle())
            .accessibilityIdentifier("welcome.start-host")
            Text(model.localHost.hasExistingData
                 ? String(localized: "Uses the Host data already on this Mac.")
                 : String(localized: "Runs your agent on this Mac, even when the window is closed."))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .padding(.bottom, 10)
        }
    }
}

struct LocalHostProblemView: View {
    let problem: LocalHostProblem
    let retry: () -> Void
    @Environment(AppModel.self) private var model
    @State private var busy = false

    var body: some View {
        switch problem {
        case .stopped:
            MessageView(symbol: "pause.circle", title: String(localized: "The Host on this Mac is stopped"),
                        message: String(localized: "Start it to open your workspace. Reminders and background work wait until it runs.")) {
                Button(String(localized: "Start the Host")) { model.localHost.autoStart = true; retry() }
                    .buttonStyle(PillButtonStyle()).accessibilityIdentifier("local.start")
                switchButton
            }
        case .startedOutside:
            MessageView(symbol: "laptopcomputer", title: String(localized: "Sign in to the Host on this Mac"),
                        message: String(localized: "This Host was started outside the app. Open its console and choose Open workspace to sign this app in.")) {
                Button(String(localized: "Open Host Console")) { openConsole() }
                    .buttonStyle(PillButtonStyle()).disabled(busy).accessibilityIdentifier("local.console")
                switchButton
            }
        case .portInUse(let port):
            MessageView(symbol: "exclamationmark.triangle", title: String(localized: "Port \(String(port)) is in use"),
                        message: String(localized: "Another app is using the Host's port on this Mac. Quit that app, then try again. Nothing was stopped.")) {
                Button(String(localized: "Try Again"), action: retry).buttonStyle(PillButtonStyle())
                switchButton
            }
        case .noRuntime:
            MessageView(symbol: "shippingbox", title: String(localized: "The Host isn't included"),
                        message: String(localized: "This copy of the app doesn't include the Host. Install the full app, or connect to another Host.")) {
                switchButton
            }
        case .failed(let reason):
            MessageView(symbol: "exclamationmark.triangle", title: String(localized: "The Host didn't start"), message: reason) {
                Button(String(localized: "Try Again"), action: retry).buttonStyle(PillButtonStyle()).accessibilityIdentifier("local.retry")
                Button(String(localized: "Show Host Log")) { NSWorkspace.shared.open(model.localHost.logURL) }
                    .buttonStyle(PillButtonStyle(kind: .secondary))
                switchButton
            }
        }
    }

    @ViewBuilder private var switchButton: some View {
        if model.usesNativeMain && !AppModel.nativeOnly {
            Button(String(localized: "Open full workspace")) { model.showFullWorkspace() }
                .buttonStyle(PillButtonStyle(kind: .secondary))
                .accessibilityIdentifier("workspace.full")
        }
        Button(String(localized: "Switch Host")) { model.sheet = .hosts }
            .buttonStyle(PillButtonStyle(kind: .secondary))
            .accessibilityIdentifier("workspace.switch")
    }

    private func openConsole() {
        busy = true
        Task {
            defer { busy = false }
            do { if case .console(let url) = try await model.hostConsoleTarget("open") { model.showConsole(url) } }
            catch { model.show(error.localizedDescription) }
        }
    }
}
