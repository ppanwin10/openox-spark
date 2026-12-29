import AppKit

/// Decision 0306: the Mac app's side of the bridge as it is, with a pretend lock screen: no key is pressed, and neither the Keychain nor the Mac's own lock is touched.
/// Each line it reads: `touch`: someone's own mouse or keys; `again`: a new lock screen, locked; `steps`: what was done there; `stuck`: it doesn't lock when told to, until `free`; `quit`: the app quits.
final class LocalHost {
    struct Settings { let port: Int }
    let dataURL: URL
    let settings: Settings
    let alwaysOn = false
    var autoStart = false, loginItemEnabled = false
    static let loginItemState = "notFound"
    init(dataURL: URL, port: Int) {
        self.dataURL = dataURL
        settings = Settings(port: port)
    }
}

final class PowerWatch {
    var notify: ((_ state: String, _ reason: String?, _ onPower: Bool) -> Void)?
    var powerChanged: (() -> Void)?
    let keepingAwake = false
    func start() {}
    func setKeepAwake(_ on: Bool) {}
    static func hasBattery() -> Bool { false }
    static func onPower() -> Bool { true }
    static func lid() -> String? { nil }
}

@main struct LockBridge {
    static func main() {
        MacUnlock.rehearsal = MacUnlock.Rehearsal(opensAfter: 1)
        // The app starts again: with a Mac that it had left open in this run of macOS, or in another one.
        if CommandLine.arguments.count > 3 {
            MacUnlock.rehearsal = MacUnlock.Rehearsal(opensAfter: 0)
            MacUnlock.rehearsal!.leftIn = CommandLine.arguments[3] == "this" ? MacUnlock.boot : "another"
        }
        ComputerBridge.shared.start(localHost: LocalHost(dataURL: URL(filePath: CommandLine.arguments[1]), port: Int(CommandLine.arguments[2])!))
        Thread.detachNewThread {
            while let line = readLine() { DispatchQueue.main.async { MainActor.assumeIsolated { obey(line) } } }
            exit(0)
        }
        RunLoop.main.run()
    }

    static func obey(_ line: String) {
        switch line {
        case "touch": ComputerBridge.shared.debugTouch()
        case "again": MacUnlock.rehearsal = MacUnlock.Rehearsal(opensAfter: 1)
        case "stuck", "free": MacUnlock.rehearsal!.stuck = line == "stuck"
        case "steps": say()
        case "quit":
            ComputerBridge.shared.lockBeforeQuitting()
            say()
            exit(0)
        default: break
        }
    }

    static func say() {
        print(MacUnlock.rehearsal!.steps.joined(separator: ","))
        fflush(stdout)
    }
}
