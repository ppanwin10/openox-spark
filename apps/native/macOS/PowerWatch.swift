import Foundation
import OSLog
import IOKit
import IOKit.ps
import IOKit.pwr_mgt

/// Decision 0064 (rule C13): the Mac tells its Host it's going to sleep, with the reason and whether it's on power, so every device can say "Your Mac is asleep"
/// at once instead of guessing; and it says when it's awake again. It also keeps the Mac from idle sleep while it's plugged in, when the person turns that on
/// (a closed MacBook lid still sleeps it without an external display).
final class PowerWatch {
    /// The Mac is going to sleep (with its reason) or is awake again; called on the main thread.
    var notify: ((_ state: String, _ reason: String?, _ onPower: Bool) -> Void)?
    /// Decision 0080: plugged in or unplugged, after keep-awake has followed; called on the main thread.
    var powerChanged: (() -> Void)?
    private var port: IONotificationPortRef?
    private var root: io_connect_t = 0
    private var notifier: io_object_t = 0
    private var powerSource: CFRunLoopSource?
    private var keepAwake = false
    private var keepAwakeAssertion: IOPMAssertionID = 0

    // IOKit's power messages (iokit_common_msg).
    private static let canSleep: UInt32 = 0xE000_0270, willSleep: UInt32 = 0xE000_0280, willNotSleep: UInt32 = 0xE000_0290, poweredOn: UInt32 = 0xE000_0300

    func start() {
        guard root == 0 else { return }
        let context = Unmanaged.passUnretained(self).toOpaque()
        root = IORegisterForSystemPower(context, &port, { context, _, message, argument in
            guard let context else { return }
            let watch = Unmanaged<PowerWatch>.fromOpaque(context).takeUnretainedValue()
            MainActor.assumeIsolated { watch.handle(message, Int(bitPattern: argument)) }
        }, &notifier)
        if root != 0, let port { CFRunLoopAddSource(CFRunLoopGetMain(), IONotificationPortGetRunLoopSource(port).takeUnretainedValue(), .defaultMode) }
        // Plugged in or not: Keep awake holds only on power.
        if let source = IOPSNotificationCreateRunLoopSource({ context in
            guard let context else { return }
            let watch = Unmanaged<PowerWatch>.fromOpaque(context).takeUnretainedValue()
            MainActor.assumeIsolated {
                watch.applyKeepAwake()
                watch.powerChanged?()
            }
        }, context)?.takeRetainedValue() {
            powerSource = source
            CFRunLoopAddSource(CFRunLoopGetMain(), source, .defaultMode)
        }
    }

    private func handle(_ message: UInt32, _ notification: Int) {
        switch message {
        case Self.canSleep:
            IOAllowPowerChange(root, notification)
        case Self.willSleep:
            let reason = Self.sleepReason(), power = Self.onPower()
            Log.workspace.info("mac sleeping reason=\(reason, privacy: .public) power=\(power ? "ac" : "battery", privacy: .public)")
            notify?("sleeping", reason, power)
            // A moment for the notice to reach the Host and its devices, then the Mac may sleep.
            let root = self.root
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { IOAllowPowerChange(root, notification) }
        case Self.willNotSleep, Self.poweredOn:
            notify?("awake", nil, Self.onPower())
        default:
            break
        }
    }

    /// The person's choice, from their Host (any device can set it); it holds only while the Mac is on power.
    func setKeepAwake(_ on: Bool) {
        keepAwake = on
        applyKeepAwake()
    }

    var keepingAwake: Bool { keepAwakeAssertion != 0 }

    private func applyKeepAwake() {
        let hold = keepAwake && Self.onPower()
        if hold, keepAwakeAssertion == 0 {
            var assertion: IOPMAssertionID = 0
            if IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleSystemSleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                           "OpenOx keeps this Mac awake while it's plugged in" as CFString, &assertion) == kIOReturnSuccess {
                keepAwakeAssertion = assertion
                Log.workspace.info("keep awake on power: holding")
            }
        } else if !hold, keepAwakeAssertion != 0 {
            IOPMAssertionRelease(keepAwakeAssertion)
            keepAwakeAssertion = 0
            Log.workspace.info("keep awake on power: released")
        }
    }

    static func onPower() -> Bool {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(), let type = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() else { return true }
        return (type as String) != kIOPSBatteryPowerValue
    }

    /// Decision 0080: a Mac with an internal battery is a laptop.
    static func hasBattery() -> Bool {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(), let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return false }
        return list.contains { (IOPSGetPowerSourceDescription(info, $0)?.takeUnretainedValue() as? [String: Any])?[kIOPSTypeKey] as? String == kIOPSInternalBatteryType }
    }

    /// Decision 0080: "closed" or "open"; nil when the Mac reports no lid.
    static func lid() -> String? {
        (registryValue("IOPMrootDomain", "AppleClamshellState") as? Bool).map { $0 ? "closed" : "open" }
    }

    /// Why the Mac is going to sleep: its lid closed, a low battery, no one using it, or else someone chose to (the Apple menu, the power button).
    static func sleepReason() -> String {
        if registryValue("IOPMrootDomain", "AppleClamshellState") as? Bool == true { return "lid" }
        if !onPower(), let level = batteryLevel(), level <= 5 { return "battery" }
        if let idle = registryValue("IOHIDSystem", "HIDIdleTime") as? NSNumber, idle.doubleValue / 1_000_000_000 > 60 { return "idle" }
        return "user"
    }

    private static func batteryLevel() -> Int? {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(), let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
        for source in list {
            guard let description = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
                  let current = description[kIOPSCurrentCapacityKey] as? Int, let maximum = description[kIOPSMaxCapacityKey] as? Int, maximum > 0 else { continue }
            return current * 100 / maximum
        }
        return nil
    }

    private static func registryValue(_ service: String, _ key: String) -> Any? {
        let entry = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching(service))
        guard entry != 0 else { return nil }
        defer { IOObjectRelease(entry) }
        return IORegistryEntryCreateCFProperty(entry, key as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue()
    }
}
