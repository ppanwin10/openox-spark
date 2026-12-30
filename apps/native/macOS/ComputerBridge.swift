import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import ImageIO
import IOKit.pwr_mgt
import ScreenCaptureKit
import ServiceManagement
import SwiftUI
import UniformTypeIdentifiers

// Capture and input are adapted from ReLand's ReLandHostCore (ScreenCaptureJPEGFrameSource, CGEventInputSink and
// PointerCoordinateMapper), Copyright 2026 Land AI LLC, Apache License 2.0; see NOTICE.

/// Decisions 0049 and 0052: the computer bridge for remote control and agent computer use. The Mac app holds Screen Recording and Accessibility and
/// connects to its own Host over loopback with the secret that Host writes at every start (`computer-bridge.json`, only while a gate is on). It reports
/// every display, captures each one the Host asks for only while it is watched, and shows who is in control, or that OpenOx is using the Mac, with Stop.
final class ComputerBridge {
    static let shared = ComputerBridge()
    /// The Host has remote control turned on, so the menu bar shows it.
    private var remoteOn = false
    /// Names of the devices watching or controlling this Mac.
    private var controllers: [String] = []
    private var agentChat: String?
    private var localHost: LocalHost?
    private var socket: URLSessionWebSocketTask?
    private var captures: [CGDirectDisplayID: ScreenFrames] = [:]
    /// The Host named the displays to capture, so each frame starts with its display's ID; an older Host reads only the main display's bare JPEGs.
    private var tagged = true
    private var input = DesktopInput()
    private var releasing: Task<Void, Never>?
    private var loop: Task<Void, Never>?
    private var locked = ComputerBridge.screenLocked()
    private var terminalTabs = TerminalTabs.Access.closed
    private var lastStatus = ""
    private var sending: [CGDirectDisplayID: Int] = [:]
    private let notice = ControlNotice(identifier: "remote-control-notice")
    private let agentNotice = ControlNotice(identifier: "agent-notice")
    private let agent = DesktopAgent()
    private var commands: Task<Void, Never>?
    private var runningCommands: Set<String> = []
    private var cancelledCommands: Set<String> = []
    private var agentStops = 0
    private var frontBefore: NSRunningApplication?
    private let localInput = LocalInput()
    /// Decision 0306: what OpenOx has open is being locked: since when it is open.
    private var lockingSince: Date?
    /// Decision 0057: the Host has a follow-through waiting that needs this Mac, so the display stays awake (and the Mac doesn't lock itself)
    /// until it's done, unless the person chooses to let the Mac sleep. Decision 0058: with a saved Mac password only the Mac stays on;
    /// its display may sleep, so the person's own auto-lock applies, and OpenOx unlocks it when it needs it.
    private var awakeWanted = false
    private var sleepAllowed = false
    private var displaySleep = false
    private var awakeAssertion: IOPMAssertionID = 0
    private var awakeKind = ""
    /// Decision 0064: the Mac's sleep and wake for the Host's devices, and Keep awake while plugged in.
    private let power = PowerWatch()
    /// Decision 0080: the readings last sent, and keep-awake asked for by "Keep OpenOx running?" until it reaches the Host.
    private var lastReadiness = ""
    private var keepAwakeAsked: Bool?
    #if DEBUG
    /// Automation (WR-11): readings put in place of the measured ones until cleared.
    var readinessOverrides: [String: Any] = [:]
    #endif
    private lazy var statusItem = RemoteControlStatusItem(stop: { [weak self] in self?.stopSessions() }, stopAgent: { [weak self] in self?.stopAgent() },
                                                          allowSleep: { [weak self] in self?.allowSleep() })

    func start(localHost: LocalHost) {
        guard loop == nil else { return }
        // Decision 0306: this app ended while OpenOx had the Mac open. Whether there is a Host or not, it is locked now.
        if locked { MacUnlock.leave() } else if MacUnlock.leftOpen == true {
            MacUnlock.foundOpen()
            lockOpened()
        }
        self.localHost = localHost
        let distributed = DistributedNotificationCenter.default()
        distributed.addObserver(forName: .init("com.apple.screenIsLocked"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                MacUnlock.leave()
                self?.locked = true
                self?.agent.invalidatePlan()
                self?.watchInput()
                self?.sendStatus()
            }
        }
        distributed.addObserver(forName: .init("com.apple.screenIsUnlocked"), object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.locked = false; self?.sendStatus() }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.sendStatus()
                self?.sendReadiness()
            }
        }
        localInput.onInput = { [weak self] in
            Task { @MainActor [weak self] in self?.sendLocalInput() }
        }
        power.notify = { [weak self] state, reason, onPower in self?.sendPower(state: state, reason: reason, onPower: onPower) }
        power.powerChanged = { [weak self] in self?.sendReadiness() }
        power.start()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, let host = self.localHost else { return }
                if let secret = ComputerBridge.secret(in: host.dataURL) { await self.connect(port: host.settings.port, secret: secret) }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    /// Decision 0055: a viewer's held modifier keys never stay down without it: released when the Host goes, when no device is connected,
    /// and after 30 seconds without input.
    private func releaseKeys() {
        releasing?.cancel()
        releasing = nil
        if input.holding { input.release() }
    }

    private func releaseKeysLater() {
        releasing?.cancel()
        guard input.holding else { releasing = nil; return }
        releasing = Task { [weak self] in
            try? await Task.sleep(for: .seconds(30))
            guard !Task.isCancelled else { return }
            self?.releaseKeys()
        }
    }

    /// The person at the Mac ends every remote session; remote control stays on.
    func stopSessions() {
        socket?.send(.string(#"{"type":"stop"}"#)) { _ in }
    }

    func stopAgent() {
        agent.invalidatePlan()
        socket?.send(.string(#"{"type":"agent-stop"}"#)) { _ in }
        agentStops += 1
        agentChat = nil
        showIndicators()
    }

    private func applyAwake() {
        let keep = awakeWanted && !sleepAllowed
        let kind = displaySleep ? kIOPMAssertionTypePreventUserIdleSystemSleep : kIOPMAssertionTypePreventUserIdleDisplaySleep
        if awakeAssertion != 0, !keep || awakeKind != kind {
            IOPMAssertionRelease(awakeAssertion)
            awakeAssertion = 0
        }
        if keep, awakeAssertion == 0 {
            var assertion: IOPMAssertionID = 0
            if IOPMAssertionCreateWithName(kind as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                           "OpenOx is finishing a request" as CFString, &assertion) == kIOReturnSuccess {
                awakeAssertion = assertion
                awakeKind = kind
            }
        }
    }

    func allowSleep() {
        sleepAllowed = true
        applyAwake()
        showIndicators()
    }

    /// Decision 0064: the Mac is going to sleep (and why) or is awake again; the Host passes it to every device.
    func sendPower(state: String, reason: String?, onPower: Bool) {
        var message: [String: Any] = ["type": "power", "state": state, "onPower": onPower]
        if let reason { message["reason"] = reason }
        guard let socket, let body = try? JSONSerialization.data(withJSONObject: message), let text = String(data: body, encoding: .utf8) else { return }
        socket.send(.string(text)) { _ in }
    }

    /// Decision 0080: a Mac with an internal battery is a laptop.
    var laptop: Bool {
        #if DEBUG
        if let laptop = readinessOverrides["laptop"] as? Bool { return laptop }
        #endif
        return PowerWatch.hasBattery()
    }

    /// Decision 0080: whether OpenOx keeps working while the person is away, as measured: the login item as macOS has it, and keep-awake held
    /// rather than asked for. A desktop has no lid.
    private func readings() -> [String: Any] {
        let laptop = self.laptop
        var readings: [String: Any] = ["laptop": laptop, "onPower": PowerWatch.onPower(), "lid": (laptop ? PowerWatch.lid() : nil) as Any? ?? NSNull(),
                                       "externalDisplays": Self.externalDisplays(), "loginItem": LocalHost.loginItemState,
                                       "autoStart": localHost?.autoStart == true, "keepAwakeHeld": power.keepingAwake]
        #if DEBUG
        readings.merge(readinessOverrides) { _, override in override }
        #endif
        return readings
    }

    /// Decision 0080: the readings for the Host's Always-on card, when the bridge connects and whenever they change; only with the Host's gate.
    @discardableResult
    func sendReadiness(force: Bool = false) -> String? {
        guard let socket, localHost?.alwaysOn == true else { return nil }
        var message = readings()
        message["type"] = "readiness"
        guard let body = try? JSONSerialization.data(withJSONObject: message, options: .sortedKeys), let text = String(data: body, encoding: .utf8),
              force || text != lastReadiness else { return nil }
        lastReadiness = text
        socket.send(.string(text)) { _ in }
        return text
    }

    /// Decision 0080: displays connected besides the Mac's own, asleep or not; with one (and a keyboard and mouse) a closed MacBook stays awake.
    private static func externalDisplays() -> Int {
        var count: UInt32 = 0
        guard CGGetOnlineDisplayList(0, nil, &count) == .success, count > 0 else { return 0 }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetOnlineDisplayList(count, &ids, &count) == .success else { return 0 }
        return ids.prefix(Int(count)).filter { CGDisplayIsBuiltin($0) == 0 }.count
    }

    /// Decision 0080: "Keep OpenOx running?" turns keep-awake on through the Host, which keeps the setting and answers with `keep-awake`;
    /// asked before the bridge connects, it's sent once it does.
    func askKeepAwake(_ on: Bool) {
        keepAwakeAsked = on
        sendKeepAwakeAsked()
    }

    private func sendKeepAwakeAsked() {
        guard let socket, let on = keepAwakeAsked else { return }
        socket.send(.string(#"{"type":"keep-awake-set","on":\#(on)}"#)) { [weak self] error in
            guard error == nil, let self else { return }
            Task { @MainActor in if self.keepAwakeAsked == on { self.keepAwakeAsked = nil } }
        }
    }

    /// Someone's own mouse or keys: they pause the agent's work. Decision 0306: OpenOx can't tell who it is, so a Mac it unlocked is locked at once, before the Host has heard of it.
    /// What OpenOx is doing there stops first, so that nothing of it is typed at the lock screen. For a Host from before, the Mac is theirs (decision 0058: no relock).
    private func sendLocalInput() {
        agent.invalidatePlan(localInput: true)
        let locks = MacUnlock.sawLocalInput()
        if locks { cancelledCommands.formUnion(runningCommands) }
        watchInput()
        // In the first half second it may be macOS itself, putting the desktop back.
        if MacUnlock.open.guarded, !MacUnlock.open.touched { return }
        guard agentChat != nil || MacUnlock.open.touched else { return }
        socket?.send(.string(#"{"type":"local-input"}"#)) { _ in }
        if locks { lockOpened() }
    }

    /// Until it is locked: the Host tries again as well, but it may be gone.
    private func lockOpened() {
        guard let opened = MacUnlock.open.openedAt, lockingSince != opened else { return }
        lockingSince = opened
        Task {
            defer { if lockingSince == opened { lockingSince = nil } }
            var waits = [10, 1]
            while MacUnlock.open.guarded, MacUnlock.open.openedAt == opened {
                let done = await MacUnlock.lock()["ok"] as? Bool == true
                locked = ComputerBridge.screenLocked()
                watchInput()
                sendStatus()
                if done { return }
                try? await Task.sleep(for: .seconds(waits.popLast() ?? 60))
            }
        }
    }

    private func watchInput() {
        localInput.watch((agentChat != nil || MacUnlock.open.watches) && AXIsProcessTrusted() && !MacUnlock.rehearsing)
    }

    private static func secret(in data: URL) -> String? {
        guard let raw = try? Data(contentsOf: data.appending(path: "computer-bridge.json")),
              let object = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let secret = object["secret"] as? String, secret.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
        return secret
    }

    static func screenLocked() -> Bool {
        #if DEBUG
        if let rehearsal = MacUnlock.rehearsal { return rehearsal.locked }
        #endif
        return (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true
    }

    private func connect(port: Int, secret: String) async {
        var request = URLRequest(url: URL(string: "ws://127.0.0.1:\(port)/api/computer/bridge")!)
        request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
        let socket = URLSession.shared.webSocketTask(with: request)
        socket.resume()
        self.socket = socket
        lastStatus = ""
        lastReadiness = ""
        sending = [:]
        sendStatus(type: "hello")
        sendReadiness()
        sendKeepAwakeAsked()
        // Permissions granted in System Settings, the lock, the display size and (decision 0080) the readings reach the Host within a few seconds.
        let watcher = Task { [weak self] in
            var round = 0
            while !Task.isCancelled {
                if round % 5 == 0 { await self?.checkTerminalTabs() }
                round += 1
                try? await Task.sleep(for: .seconds(2))
                PersonInput.noteFront()
                self?.locked = ComputerBridge.screenLocked()
                self?.sendStatus()
                self?.sendReadiness()
            }
        }
        while !Task.isCancelled, let message = try? await socket.receive() {
            if case .string(let text) = message { await handle(text) }
        }
        watcher.cancel()
        socket.cancel(with: .goingAway, reason: nil)
        if self.socket === socket { self.socket = nil }
        releaseKeys()
        cancelledCommands.formUnion(runningCommands)
        agent.invalidatePlan()
        // Decision 0306: without its Host, nothing else would lock what OpenOx has open.
        if MacUnlock.open.guarded { lockOpened() }
        await capture([:])
        remoteOn = false
        controllers = []
        agentChat = nil
        putBack()
        awakeWanted = false
        sleepAllowed = false
        applyAwake()
        // Keep awake is the Host's to ask for; without it, the Mac sleeps as usual.
        power.setKeepAwake(false)
        showIndicators()
    }

    /// The menu bar item while remote control is on or the agent uses the Mac; a floating notice while a device is connected,
    /// and another, below it, while the agent works. Only then does the bridge watch for the person's own mouse and keys.
    private func showIndicators() {
        // A rehearsal puts nothing on the screen.
        if MacUnlock.rehearsing { return }
        statusItem.update(on: remoteOn, controllers: controllers, agent: agentChat, awake: awakeAssertion != 0)
        if controllers.isEmpty { notice.hide() } else {
            notice.show(text: String(localized: "Controlled from \(controllers.joined(separator: ", "))"), name: "bridge.controllers", stopName: "bridge.stop") { [weak self] in self?.stopSessions() }
        }
        if agentChat == nil { agentNotice.hide() } else {
            agentNotice.show(text: String(localized: "OpenOx is using this Mac"), name: "bridge.agent", stopName: "bridge.agent-stop", below: notice) { [weak self] in self?.stopAgent() }
        }
        watchInput()
    }

    private func handle(_ text: String) async {
        guard let data = text.data(using: .utf8), let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = message["type"] as? String else { return }
        switch type {
        case "enabled":
            remoteOn = message["on"] as? Bool == true
            showIndicators()
        case "capture":
            if message["on"] as? Bool == true, CGPreflightScreenCaptureAccess() { await capture(message) } else { await capture([:]) }
        case "input":
            agent.invalidatePlan()
            if let event = message["event"] as? [String: Any], AXIsProcessTrusted(), !MacUnlock.typing {
                input.handle(event)
                releaseKeysLater()
            }
        case "sessions":
            controllers = message["devices"] as? [String] ?? []
            if !controllers.isEmpty { agent.invalidatePlan() }
            if controllers.isEmpty { releaseKeys() }
            showIndicators()
        case "agent":
            if message["on"] as? Bool != true { agent.invalidatePlan() }
            // Decision 0296: work in the background leaves the Mac as it was: the app that was in front comes back when it ends, or at the person's first touch.
            if message["on"] as? Bool != true { putBack() }
            else if agentChat == nil, message["background"] as? Bool == true { frontBefore = NSWorkspace.shared.frontmostApplication }
            agentChat = message["on"] as? Bool != true ? nil : message["mainChat"] as? Bool == true ? String(localized: "Main chat") : message["chat"] as? String ?? ""
            showIndicators()
        case "awake":
            awakeWanted = message["on"] as? Bool == true
            displaySleep = message["displaySleep"] as? Bool == true
            if !awakeWanted { sleepAllowed = false }
            applyAwake()
            showIndicators()
        case "keep-awake":
            let on = message["on"] as? Bool == true
            power.setKeepAwake(on)
            if keepAwakeAsked == on { keepAwakeAsked = nil }
            sendReadiness()
        case "login-item":
            // Decision 0080: Open at Login from the Computer tab; on, it also turns on the Host's auto-start, which the same check needs.
            guard let localHost, localHost.alwaysOn, let on = message["on"] as? Bool else { break }
            localHost.loginItemEnabled = on
            if on { localHost.autoStart = true }
            sendReadiness(force: true)
        case "login-item-settings":
            if localHost?.alwaysOn == true { SMAppService.openSystemSettingsLoginItems() }
        case "wake":
            // Decision 0070: a device opened the screen of this locked Mac while its display slept.
            if ComputerBridge.screenLocked() { MacUnlock.wakeDisplay() }
        case "permissions":
            if message["terminalTabs"] as? Bool == true { Task { _ = await TerminalTabs.request(); await checkTerminalTabs() } } else { requestPermissions() }
        case "cancel":
            if let id = message["id"] as? String, runningCommands.contains(id) { cancelledCommands.insert(id) }
        case "command" where ["unlock", "unlock_with", "unlock_save", "unlock_forget", "unlock_keep", "lock"].contains(message["op"] as? String ?? ""):
            // Decision 0058: the Mac's lock screen. These run outside the agent's commands, which refuse everything while the Mac is locked.
            // Decision 0059: `unlock_with` types a password typed on a paired device, once; it's never kept.
            let id = message["id"] as? String ?? "", op = message["op"] as? String ?? "", asked = socket
            Task { [weak self] in
                var reply: [String: Any]
                switch op {
                // Decision 0070: `careful` (the Host's app shell) waits for the lock screen, clears its field and tries twice.
                case "unlock_with": reply = await MacUnlock.unlock(with: message["password"] as? String ?? "", careful: message["careful"] as? Bool == true)
                case "unlock_save": reply = MacUnlock.save(message["password"] as? String ?? "")
                case "unlock_forget": reply = MacUnlock.forget()
                case "lock": reply = await MacUnlock.lock()
                // Decision 0306: the person asked for it to be unlocked, so it is theirs.
                case "unlock_keep":
                    MacUnlock.leave()
                    reply = ["ok": true]
                default: reply = await MacUnlock.unlock(careful: message["careful"] as? Bool == true, guarded: message["guarded"] as? Bool == true)
                }
                guard let self else { return }
                reply["type"] = "result"
                reply["id"] = id
                if let body = try? JSONSerialization.data(withJSONObject: reply), let text = String(data: body, encoding: .utf8) { socket?.send(.string(text)) { _ in } }
                locked = ComputerBridge.screenLocked()
                watchInput()
                sendStatus()
                // Decision 0306: the Host that asked for it went away while the password was typed.
                if MacUnlock.open.guarded, socket !== asked { lockOpened() }
            }
        case "command":
            // Agent computer use (0049): commands run one at a time and each gets a reply matched by its ID, while other messages, a cancel among them, keep arriving.
            let id = message["id"] as? String ?? "", stops = agentStops, previous = commands
            runningCommands.insert(id)
            commands = Task { [weak self] in
                await previous?.value
                guard let self else { return }
                var reply = await agent.run(message, locked: locked) { [weak self] in
                    guard let self else { return true }
                    // Decision 0306: once someone has touched the Mac, nothing more is done there while it is being locked.
                    return agentStops != stops || cancelledCommands.contains(id) || MacUnlock.open.guarded && MacUnlock.open.touched
                        || ((message["checkedPlan"] != nil || message["op"] as? String == "window_image" ||
                             message["op"] as? String == "task_scroll" || message["watchIdentity"] != nil) && (agentChat == nil || !controllers.isEmpty || locked))
                }
                runningCommands.remove(id)
                cancelledCommands.remove(id)
                reply["type"] = "result"
                reply["id"] = id
                if let body = try? JSONSerialization.data(withJSONObject: reply), let text = String(data: body, encoding: .utf8) { socket?.send(.string(text)) { _ in } }
            }
        default:
            break
        }
    }

    private func putBack() {
        guard let app = frontBefore else { return }
        frontBefore = nil
        guard !app.isTerminated, app.activationPolicy == .regular, NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier else { return }
        PersonInput.willOpen(app.bundleIdentifier)
        app.activate(from: .current, options: [])
    }

    /// The first request shows the system prompt, which also lists OpenOx in System Settings; later requests open the setting itself.
    /// One permission at a time: Screen Recording first, because macOS asks to reopen the app after it.
    private func requestPermissions() {
        let defaults = UserDefaults.standard
        if !CGPreflightScreenCaptureAccess() {
            if defaults.bool(forKey: "remoteControlAskedScreen") { openPrivacy("Privacy_ScreenCapture") } else {
                defaults.set(true, forKey: "remoteControlAskedScreen")
                _ = CGRequestScreenCaptureAccess()
            }
        } else if !AXIsProcessTrusted() {
            if defaults.bool(forKey: "remoteControlAskedAccessibility") { openPrivacy("Privacy_Accessibility") } else {
                defaults.set(true, forKey: "remoteControlAskedAccessibility")
                _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
            }
        }
    }

    /// Asked away from the main thread: macOS may take a moment to say.
    private func checkTerminalTabs() async {
        let access = await Task.detached(priority: .utility) { TerminalTabs.access() }.value
        guard access != terminalTabs else { return }
        terminalTabs = access
        sendStatus()
    }

    private func openPrivacy(_ anchor: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") { NSWorkspace.shared.open(url) }
    }

    /// Starts, resizes or stops each display's capture to match the Host's request; an empty request stops them all.
    private func capture(_ message: [String: Any]) async {
        let size = { (item: [String: Any]) in ((item["maxWidth"] as? NSNumber)?.intValue ?? 1280, (item["maxHeight"] as? NSNumber)?.intValue ?? 800) }
        var wanted: [CGDirectDisplayID: (Int, Int)] = [:]
        if let displays = message["displays"] as? [[String: Any]] {
            tagged = true
            for item in displays { if let id = (item["id"] as? NSNumber)?.uint32Value { wanted[id] = size(item) } }
        } else if message["on"] as? Bool == true {
            tagged = false
            wanted[CGMainDisplayID()] = size(message)
        }
        for (id, frames) in captures where wanted[id] == nil {
            captures[id] = nil
            await frames.stop()
        }
        let fps = (message["fps"] as? NSNumber)?.intValue ?? 10
        for (id, (maxWidth, maxHeight)) in wanted {
            let frames = captures[id] ?? ScreenFrames(display: id)
            if captures[id] == nil {
                frames.onFrame = { [weak self] data in
                    guard let self else { return }
                    Task { @MainActor in self.send(frame: data, display: id) }
                }
                captures[id] = frames
            }
            await frames.start(maxWidth: maxWidth, maxHeight: maxHeight, fps: fps)
        }
    }

    /// Frames go out only on change; a display's frame that arrives while two of its frames are still being sent is dropped rather than queued.
    private func send(frame: Data, display: CGDirectDisplayID) {
        guard let socket, sending[display, default: 0] < 2 else { return }
        var payload = Data(capacity: frame.count + 4)
        if tagged { withUnsafeBytes(of: display.bigEndian) { payload.append(contentsOf: $0) } }
        payload.append(frame)
        sending[display, default: 0] += 1
        socket.send(.data(payload)) { [weak self] _ in
            guard let self else { return }
            Task { @MainActor in self.sending[display] = max(0, self.sending[display, default: 1] - 1) }
        }
    }

    /// Decision 0052: the active displays in global points with a top-left origin, left to right; a mirror or a sleeping display is left out.
    private static func displays() -> [[String: Any]] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
        var names: [CGDirectDisplayID: String] = [:]
        for screen in NSScreen.screens {
            if let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber { names[number.uint32Value] = screen.localizedName }
        }
        let main = CGMainDisplayID()
        let shown = ids.prefix(Int(count)).filter { CGDisplayMirrorsDisplay($0) == kCGNullDirectDisplay && CGDisplayIsAsleep($0) == 0 }
        let placed = shown.map { id -> (id: CGDirectDisplayID, bounds: CGRect) in (id, CGDisplayBounds(id)) }
            .sorted { $0.bounds.minX != $1.bounds.minX ? $0.bounds.minX < $1.bounds.minX : $0.bounds.minY < $1.bounds.minY }
        return placed.map { display -> [String: Any] in
            let bounds = display.bounds
            return ["id": Int(display.id), "name": names[display.id] ?? "", "x": Int(bounds.minX), "y": Int(bounds.minY),
                    "width": Int(bounds.width), "height": Int(bounds.height), "main": display.id == main]
        }
    }

    /// Decision 0306: OpenOx quits while it has the Mac open. The Host hears that it is locked, if there is time for that.
    func lockBeforeQuitting() {
        guard MacUnlock.lockBeforeQuitting() else { return }
        locked = true
        let sent = DispatchSemaphore(value: 0)
        sendStatus { sent.signal() }
        _ = sent.wait(timeout: .now() + 0.5)
    }

    private func sendStatus(type: String = "status", then: (@Sendable () -> Void)? = nil) {
        guard let socket else { return }
        let bounds = CGDisplayBounds(CGMainDisplayID())
        var status: [String: Any] = ["version": 1, "display": ["width": Int(bounds.width), "height": Int(bounds.height)], "displays": Self.displays(),
                                     "screen": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(), "locked": locked, "unlockSaved": MacUnlock.saved,
                                     // Decision 0296: it can read a window in the background and say how long nobody has used this Mac.
                                     "background": 1,
                                     // Decision 0303: it checks what stands in a message box right before it is sent.
                                     "drafts": 1,
                                     // Decision 0306: it locks what OpenOx has unlocked as soon as someone touches this Mac.
                                     "guards": 1,
                                     // Decision 0300: it finds one window or tab by its words, and says whether macOS lets it read the tabs of Terminal.
                                     "places": 1, "terminalTabs": terminalTabs.rawValue]
        if DesktopAgent.checkedPlans { status["checkedPlan"] = 1; status["checkedEvents"] = true }
        guard let state = try? JSONSerialization.data(withJSONObject: status, options: .sortedKeys), let key = String(data: state, encoding: .utf8) else { return }
        if type == "status", key == lastStatus { return }
        lastStatus = key
        var message = status
        message["type"] = type
        // Decision 0306: whether it is OpenOx that has the Mac open, which a Host that has just started can't know.
        if type == "hello", let opened = MacUnlock.leftOpen { message["opened"] = opened }
        guard let body = try? JSONSerialization.data(withJSONObject: message), let text = String(data: body, encoding: .utf8) else { return }
        socket.send(.string(text)) { _ in then?() }
    }
}

/// One display through ScreenCaptureKit, as JPEG. ScreenCaptureKit delivers a frame only when the screen changes.
nonisolated final class ScreenFrames: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private struct Request: Equatable {
        let maxWidth: Int, maxHeight: Int, fps: Int
    }

    let display: CGDirectDisplayID
    var onFrame: (@Sendable (Data) -> Void)?
    private let queue = DispatchQueue(label: "ai.openox.screen-frames")
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let lock = NSLock()
    private var stream: SCStream?
    private var running: Request?
    private var wanted: Request?
    private var retries = 0

    init(display: CGDirectDisplayID) {
        self.display = display
    }

    func start(maxWidth: Int, maxHeight: Int, fps: Int) async {
        let request = Request(maxWidth: maxWidth, maxHeight: maxHeight, fps: fps)
        if lock.withLock({ () -> Bool in wanted = request; return stream != nil && running == request }) { return }
        await halt()
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == self.display }) else { return }
            let configuration = SCStreamConfiguration()
            let scale = min(Double(maxWidth) / Double(display.width), Double(maxHeight) / Double(display.height), 2)
            configuration.width = max(1, Int((Double(display.width) * scale).rounded()))
            configuration.height = max(1, Int((Double(display.height) * scale).rounded()))
            configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(min(max(fps, 1), 30)))
            configuration.queueDepth = 3
            configuration.pixelFormat = kCVPixelFormatType_32BGRA
            configuration.showsCursor = true
            let stream = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: configuration, delegate: self)
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try await stream.startCapture()
            lock.withLock { self.stream = stream; running = request }
        } catch {}
    }

    func stop() async {
        lock.withLock { wanted = nil }
        await halt()
    }

    private func halt() async {
        let stream = lock.withLock { () -> SCStream? in
            let current = self.stream
            self.stream = nil
            running = nil
            return current
        }
        try? await stream?.stopCapture()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = attachments.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete, let pixels = sampleBuffer.imageBuffer else { return }
        let image = CIImage(cvPixelBuffer: pixels)
        guard let picture = context.createCGImage(image, from: image.extent), let jpeg = Self.jpeg(picture) else { return }
        lock.withLock { retries = 0 }
        onFrame?(jpeg)
    }

    /// The system can stop a stream (for example when the display changes). The Host asks for capture only when its viewers change,
    /// so the bridge starts it again itself, a few times until a frame arrives.
    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        let retry = lock.withLock { () -> Request? in
            guard self.stream === stream else { return nil }
            self.stream = nil
            running = nil
            retries += 1
            return retries <= 3 ? wanted : nil
        }
        guard let retry else { return }
        Task {
            try? await Task.sleep(for: .seconds(1))
            guard lock.withLock({ wanted == retry && self.stream == nil }) else { return }
            await start(maxWidth: retry.maxWidth, maxHeight: retry.maxHeight, fps: retry.fps)
        }
    }

    static func jpeg(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.55] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }
}

/// Mouse, scroll, text and keys from a viewer, in 0–1 coordinates of the display the event names (else the main display), as CGEvents (needs Accessibility).
/// Decision 0055: modifier keys a viewer holds are pressed as real keys and added to its keys, clicks and scrolls, as a keyboard attached to this Mac would.
struct DesktopInput {
    nonisolated static let marker: Int64 = 0x4F58_4F58
    private var held: CGMouseButton?
    private(set) var heldKeys: CGEventFlags = []
    var holding: Bool { !heldKeys.isEmpty }

    mutating func handle(_ event: [String: Any]) {
        switch event["type"] as? String {
        case "mouse": mouse(event)
        case "scroll": scroll(event)
        case "text": if let text = event["text"] as? String { Self.type(text, atLockScreen: event["lockScreen"] as? Bool == true) }
        case "key": if let key = event["key"] as? String { press(key) }
        case "modifiers": hold(Self.flags(names: event["held"] as? [String] ?? []))
        default: break
        }
    }

    private static let modifierKeys: [(CGEventFlags, CGKeyCode)] = [(.maskCommand, 55), (.maskShift, 56), (.maskAlternate, 58), (.maskControl, 59)]

    private static func flags(names: [String]) -> CGEventFlags {
        var flags: CGEventFlags = []
        for name in names {
            switch name {
            case "Meta": flags.insert(.maskCommand)
            case "Control": flags.insert(.maskControl)
            case "Alt": flags.insert(.maskAlternate)
            case "Shift": flags.insert(.maskShift)
            default: break
            }
        }
        return flags
    }

    /// Presses or releases each modifier key whose state changes, so this Mac sees it held until it's let go.
    mutating func hold(_ target: CGEventFlags) {
        for (flag, code) in Self.modifierKeys where heldKeys.contains(flag) != target.contains(flag) {
            let down = target.contains(flag)
            if down { heldKeys.insert(flag) } else { heldKeys.remove(flag) }
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
            event.type = .flagsChanged
            event.flags = heldKeys
            Self.post(event)
        }
    }

    mutating func release() { hold([]) }

    private static func point(_ event: [String: Any]) -> CGPoint? {
        guard let x = (event["x"] as? NSNumber)?.doubleValue, let y = (event["y"] as? NSNumber)?.doubleValue else { return nil }
        let display = (event["display"] as? NSNumber)?.uint32Value
        let bounds = CGDisplayBounds(display.flatMap { CGDisplayIsActive($0) != 0 ? $0 : nil } ?? CGMainDisplayID())
        return CGPoint(x: bounds.minX + max(bounds.width - 1, 0) * min(max(x, 0), 1), y: bounds.minY + max(bounds.height - 1, 0) * min(max(y, 0), 1))
    }

    private static func flags(_ modifiers: Int) -> CGEventFlags {
        var flags: CGEventFlags = []
        if modifiers & 1 != 0 { flags.insert(.maskAlternate) }
        if modifiers & 2 != 0 { flags.insert(.maskControl) }
        if modifiers & 4 != 0 { flags.insert(.maskCommand) }
        if modifiers & 8 != 0 { flags.insert(.maskShift) }
        return flags
    }

    private mutating func mouse(_ event: [String: Any]) {
        guard let at = Self.point(event), let kind = event["kind"] as? String else { return }
        let button: CGMouseButton? = switch event["button"] as? String { case "left": .left; case "right": .right; case "middle": .center; default: nil }
        let type: CGEventType, which: CGMouseButton
        switch kind {
        case "down":
            guard let button else { return }
            held = button
            (type, which) = (button == .left ? .leftMouseDown : button == .right ? .rightMouseDown : .otherMouseDown, button)
        case "up":
            guard let button else { return }
            if held == button { held = nil }
            (type, which) = (button == .left ? .leftMouseUp : button == .right ? .rightMouseUp : .otherMouseUp, button)
        case "move":
            // While a button is down, macOS expects drag events rather than moves.
            switch held {
            case .left: (type, which) = (.leftMouseDragged, .left)
            case .right: (type, which) = (.rightMouseDragged, .right)
            case .some(let other): (type, which) = (.otherMouseDragged, other)
            case nil: (type, which) = (.mouseMoved, .left)
            }
        default:
            return
        }
        guard let posted = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: which) else { return }
        if kind != "move" { posted.setIntegerValueField(.mouseEventClickState, value: Int64(max((event["clicks"] as? NSNumber)?.intValue ?? 1, 1))) }
        posted.flags = Self.flags((event["modifiers"] as? NSNumber)?.intValue ?? 0).union(heldKeys)
        Self.post(posted)
    }

    private func scroll(_ event: [String: Any]) {
        guard let at = Self.point(event) else { return }
        if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left) { Self.post(move) }
        let x = (event["deltaX"] as? NSNumber)?.doubleValue ?? 0, y = (event["deltaY"] as? NSNumber)?.doubleValue ?? 0
        // A web wheel delta is positive downwards; a scroll-wheel event is positive upwards.
        if let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(clamping: Int(-y.rounded())),
                               wheel2: Int32(clamping: Int(-x.rounded())), wheel3: 0) {
            wheel.flags = heldKeys
            Self.post(wheel)
        }
    }

    #if DEBUG
    /// Automation (LS-08): typing as at a locked Mac without locking it.
    nonisolated(unsafe) static var assumeLocked = false
    #endif

    /// Decision 0070: the lock screen's password field takes key presses, not typed text. Text the Host marks for a locked Mac's own lock screen (a device
    /// typing there, with the app shell, over an encrypted connection) goes as the keys of its layout; anything else as before.
    private static func type(_ text: String, atLockScreen: Bool) {
        var locked = ComputerBridge.screenLocked()
        #if DEBUG
        locked = locked || assumeLocked
        #endif
        if atLockScreen && locked {
            let keys = MacUnlock.layoutKeys()
            for character in text {
                guard let (code, shift) = keys[character] else { type(String(character), asText: true); continue }
                for down in [true, false] {
                    guard let key = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
                    key.flags = shift ? .maskShift : []
                    post(key)
                }
            }
            return
        }
        type(text, asText: true)
    }

    private static func type(_ text: String, asText: Bool) {
        let send = { (units: [UniChar]) in
            for down in [true, false] {
                guard let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) else { continue }
                units.withUnsafeBufferPointer { key.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
                // Typed text never carries a held ⌘, ⌃ or ⌥, which would turn it into a shortcut.
                key.flags = []
                post(key)
            }
        }
        // macOS takes at most 20 UTF-16 units per event; a surrogate pair is never split.
        var chunk: [UniChar] = []
        for scalar in text.unicodeScalars {
            let units = Array(String(scalar).utf16)
            if chunk.count + units.count > 20 { send(chunk); chunk.removeAll(keepingCapacity: true) }
            chunk.append(contentsOf: units)
        }
        if !chunk.isEmpty { send(chunk) }
    }

    static let keyCodes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
        "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
        "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
        "Enter": 36, "Tab": 48, "Space": 49, "Backspace": 51, "Escape": 53, "Delete": 117, "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121,
        "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
        "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100, "F9": 101, "F10": 109, "F11": 103, "F12": 111,
    ]

    /// Keys a keyboard sends with the fn flag (and the arrows with the keypad flag too). macOS matches Mission Control, the Spaces shortcuts
    /// and Show Desktop with these flags, so a key without them may never reach those shortcuts.
    private static func functionFlags(_ base: String) -> CGEventFlags {
        if base.hasPrefix("Arrow") { return [.maskSecondaryFn, .maskNumericPad] }
        if ["Home", "End", "PageUp", "PageDown", "Delete"].contains(base) || (base.count > 1 && base.hasPrefix("F") && Int(base.dropFirst()) != nil) { return .maskSecondaryFn }
        return []
    }

    /// A key such as `ControlOrMeta+c` or `Alt+Shift+ArrowLeft`, with any held modifiers; on a Mac, ControlOrMeta is Command.
    private func press(_ key: String) {
        var parts = key.split(separator: "+", omittingEmptySubsequences: false).map(String.init)
        guard let base = parts.popLast(), let code = Self.keyCodes[base] else { return }
        var flags = heldKeys.union(Self.functionFlags(base))
        for part in parts {
            switch part {
            case "ControlOrMeta", "Meta": flags.insert(.maskCommand)
            case "Control": flags.insert(.maskControl)
            case "Alt": flags.insert(.maskAlternate)
            case "Shift": flags.insert(.maskShift)
            default: return
            }
        }
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
            event.flags = flags
            Self.post(event)
        }
    }

    #if DEBUG
    /// Automation checks collect the events here instead of posting them, so nothing reaches the Mac (DebugAutomation `input-check`).
    nonisolated(unsafe) static var sink: ((CGEvent) -> Void)?
    #endif

    private static func post(_ event: CGEvent) {
        event.setIntegerValueField(.eventSourceUserData, value: marker)
        #if DEBUG
        if let sink { sink(event); return }
        #endif
        PersonInput.willPost()
        event.post(tap: .cghidEventTap)
    }
}

/// Decision 0049: while the agent uses the Mac, the person's own mouse or keys pause it. A listen-only event tap sees input without changing it;
/// it needs Accessibility, which computer use needs anyway, and it ignores events carrying `DesktopInput.marker` (the agent's and remote control's).
/// It reports at most once a second and never what was typed or where.
nonisolated final class LocalInput: @unchecked Sendable {
    var onInput: (@Sendable () -> Void)?
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var last = Date.distantPast

    func watch(_ on: Bool) {
        if on, tap == nil { start() } else if !on, tap != nil { stop() }
    }

    private func start() {
        let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .scrollWheel, .keyDown]
        let mask = types.reduce(CGEventMask(0)) { $0 | CGEventMask(1) << $1.rawValue }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, info in
            if let info { Unmanaged<LocalInput>.fromOpaque(info).takeUnretainedValue().saw(type, event) }
            return Unmanaged.passUnretained(event)
        }, userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return }
        let source = CFMachPortCreateRunLoopSource(nil, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        self.tap = tap
        self.source = source
    }

    private func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        tap = nil
        source = nil
    }

    private func saw(_ type: CGEventType, _ event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        guard event.getIntegerValueField(.eventSourceUserData) != DesktopInput.marker, Date().timeIntervalSince(last) >= 1 else { return }
        last = Date()
        onInput?()
    }
}

/// "Controlled from <device> · Stop" or "OpenOx is using this Mac · Stop", floating above every app and Space on the main display;
/// a second notice sits below the first.
final class ControlNotice {
    private final class Panel: NSPanel {
        override var canBecomeKey: Bool { true }
    }

    private let identifier: String
    private var panel: Panel?

    init(identifier: String) {
        self.identifier = identifier
    }

    func show(text: String, name: String, stopName: String, below other: ControlNotice? = nil, stop: @escaping () -> Void) {
        let view = NSHostingView(rootView: ControlBadge(text: text, name: name, stopName: stopName, stop: stop))
        let size = view.fittingSize
        let screen = NSScreen.screens.first?.visibleFrame ?? .zero
        let top = other?.panel.flatMap { $0.isVisible ? $0.frame.minY : nil } ?? screen.maxY
        if let panel {
            var frame = panel.frame
            frame.origin.x += (frame.width - size.width) / 2
            frame.origin.y = top - size.height - 8
            frame.size = size
            panel.contentView = view
            panel.setFrame(frame, display: true)
            return
        }
        let panel = Panel(contentRect: .zero, styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isMovableByWindowBackground = true
        panel.hidesOnDeactivate = false
        panel.identifier = NSUserInterfaceItemIdentifier(identifier)
        panel.contentView = view
        panel.setFrame(NSRect(x: screen.midX - size.width / 2, y: top - size.height - 8, width: size.width, height: size.height), display: true)
        panel.orderFrontRegardless()
        self.panel = panel
    }

    func hide() {
        panel?.orderOut(nil)
        panel = nil
    }
}

private struct ControlBadge: View {
    let text: String
    let name: String
    let stopName: String
    let stop: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "display")
                .accessibilityHidden(true)
            Text(text)
                .font(.callout.weight(.semibold))
                .lineLimit(1)
                .accessibilityIdentifier(name)
            // A plain button keeps its red while the notice's app is inactive, which a prominent one doesn't.
            Button(action: stop) {
                Text(String(localized: "Stop"))
                    .font(.callout.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(Color(red: 0.80, green: 0.13, blue: 0.11)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(stopName)
        }
        .foregroundStyle(.white)
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 7)
        .background(Capsule().fill(Color.black.opacity(0.82)))
        .fixedSize()
        .environment(\.colorScheme, .dark)
    }
}

/// The menu bar item while remote control is on or OpenOx is using the Mac: what is happening, with Stop.
final class RemoteControlStatusItem: NSObject {
    private var item: NSStatusItem?
    private let stop: () -> Void
    private let stopAgent: () -> Void
    private let allowSleep: () -> Void

    init(stop: @escaping () -> Void, stopAgent: @escaping () -> Void, allowSleep: @escaping () -> Void) {
        self.stop = stop
        self.stopAgent = stopAgent
        self.allowSleep = allowSleep
    }

    func update(on: Bool, controllers: [String], agent: String?, awake: Bool = false) {
        guard on || agent != nil || awake else {
            if let item { NSStatusBar.system.removeStatusItem(item) }
            item = nil
            return
        }
        let item = self.item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        self.item = item
        item.button?.image = NSImage(systemSymbolName: "display", accessibilityDescription: agent == nil ? String(localized: "Remote control") : String(localized: "OpenOx is using this Mac"))
        let menu = NSMenu()
        if let agent {
            menu.addItem(NSMenuItem(title: String(localized: "OpenOx is using this Mac"), action: nil, keyEquivalent: ""))
            if !agent.isEmpty { menu.addItem(NSMenuItem(title: String(localized: "In “\(agent)”"), action: nil, keyEquivalent: "")) }
            menu.addItem(action(String(localized: "Stop"), #selector(stopAgentTask)))
            if on { menu.addItem(.separator()) }
        }
        if on, controllers.isEmpty {
            menu.addItem(NSMenuItem(title: String(localized: "Remote control is on"), action: nil, keyEquivalent: ""))
        } else if on {
            menu.addItem(NSMenuItem(title: String(localized: "Controlled from \(controllers.joined(separator: ", "))"), action: nil, keyEquivalent: ""))
            menu.addItem(action(String(localized: "Stop"), #selector(stopSessions)))
        }
        if awake {
            if agent != nil || on { menu.addItem(.separator()) }
            menu.addItem(NSMenuItem(title: String(localized: "Keeping this Mac awake for OpenOx"), action: nil, keyEquivalent: ""))
            menu.addItem(action(String(localized: "Let this Mac sleep"), #selector(letSleep)))
        }
        item.menu = menu
    }

    private func action(_ title: String, _ selector: Selector) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: selector, keyEquivalent: "")
        item.target = self
        return item
    }

    @objc private func stopSessions() {
        stop()
    }

    @objc private func stopAgentTask() {
        stopAgent()
    }

    @objc private func letSleep() {
        allowSleep()
    }
}

#if DEBUG
extension ComputerBridge {
    /// Automation: what the person at the Mac sees, without the screen (it may be locked or asleep).
    var debugIndicators: String {
        let menu = statusItem.debugMenu
        let state: [String: Any] = ["on": remoteOn, "controllers": controllers, "agent": agentChat as Any? ?? NSNull(), "menu": menu.map(\.title), "enabled": menu.map(\.isEnabled),
                                    "notice": notice.isVisible, "agentNotice": agentNotice.isVisible, "watchingInput": localInput.watching, "awake": awakeAssertion != 0]
        return (try? JSONSerialization.data(withJSONObject: state, options: .sortedKeys)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    /// Automation (LK-21): someone's own mouse or keys.
    func debugTouch() { sendLocalInput() }

    func debugRenderNotice(to file: URL) {
        (file.lastPathComponent.contains("agent") ? agentNotice : notice).render(to: file)
    }
}

extension RemoteControlStatusItem {
    var debugMenu: [NSMenuItem] {
        guard let menu = item?.menu else { return [] }
        menu.update()
        return menu.items
    }
}

extension LocalInput {
    var watching: Bool { tap != nil }
}

extension ControlNotice {
    var isVisible: Bool { panel?.isVisible == true }

    /// Draws the notice from its own views, so it works while the display sleeps.
    func render(to file: URL) {
        guard let view = panel?.contentView, let image = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: image)
        try? image.representation(using: .png, properties: [:])?.write(to: file)
    }
}
#endif
