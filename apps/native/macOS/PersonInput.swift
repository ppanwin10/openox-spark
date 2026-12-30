import AppKit
import CoreGraphics
import IOKit.pwr_mgt

/// When the person last used the mouse or keys. The system's own count is no help by itself: what OpenOx posts resets it too, so the count is read before
/// each of those events and again when asked, and an event at the moment of OpenOx's own isn't taken for the person's.
nonisolated struct InputClock {
    private var own = Date.distantPast
    private(set) var seen = Date.distantPast

    /// `last`: when the system last saw an event, whoever made it.
    mutating func saw(_ last: Date) {
        if last > own.addingTimeInterval(0.3) { seen = max(seen, last) }
    }

    mutating func posted(_ last: Date, now: Date) {
        saw(last)
        own = now
    }

    mutating func idle(_ last: Date, now: Date) -> TimeInterval {
        saw(last)
        return max(0, now.timeIntervalSince(seen))
    }
}

/// Decision 0308: when someone last used each app, as far as the one in front every two seconds tells. It stays in memory, and the Host asks about one app at a time.
nonisolated struct AppUse {
    private let since: Date
    private var used: [String: Date] = [:]
    private var opened: [String: Date] = [:]
    private var looked = Date.distantPast

    init(since: Date) { self.since = since }

    /// OpenOx brings this app forward: what was pressed before that wasn't meant for it.
    mutating func opens(_ app: String, now: Date) { opened[app] = now }

    /// `front`: the app in front now; `last`: when someone last pressed or clicked anything.
    mutating func saw(_ front: String?, last: Date, now: Date) {
        defer { looked = now }
        guard let front, last > looked, last > opened[front] ?? .distantPast else { return }
        used[front] = last
    }

    /// Seconds since someone used it, or since this began to look.
    func ago(_ app: String, now: Date) -> TimeInterval { max(0, now.timeIntervalSince(used[app] ?? since)) }
}

/// Decision 0306: a Mac that OpenOx unlocked: since when it is open, whether it is locked for whoever touches it (`guarded`, which the Host asks for), and whether someone has.
nonisolated struct OpenMac {
    private(set) var openedAt: Date?
    private(set) var guarded = false
    private(set) var touched = false

    mutating func opened(_ now: Date, guarded: Bool) {
        openedAt = now
        self.guarded = guarded
        touched = false
    }

    /// It is locked again, or the person's: nothing of OpenOx's is left to lock.
    mutating func closed() { self = OpenMac() }

    /// Someone's own mouse or keys, never OpenOx's; the first half second after unlocking doesn't count. Whether it has to be locked for that.
    mutating func saw(_ now: Date) -> Bool {
        guard let openedAt, now.timeIntervalSince(openedAt) > 0.5 else { return false }
        touched = true
        return guarded
    }

    /// After the first touch it is locked or theirs.
    var watches: Bool { openedAt != nil && !touched }
    /// A Host from before leaves it to whoever touched it (decision 0058).
    var mayLock: Bool { guarded || !touched }
}

/// Decision 0296: whether anyone is using this Mac, so that work nobody asked for just then never takes it from them.
nonisolated enum PersonInput {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var clock = InputClock()
    nonisolated(unsafe) private static var apps = AppUse(since: Date())

    private static func lastEvent() -> Date {
        Date(timeIntervalSinceNow: -CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!))
    }

    static func willPost() {
        let last = lastEvent()
        lock.withLock { clock.posted(last, now: Date()) }
    }

    static func idleSeconds() -> TimeInterval {
        let last = lastEvent()
        return lock.withLock { clock.idle(last, now: Date()) }
    }

    /// Which app someone is using now, if anyone is.
    static func noteFront() {
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier, last = lastEvent(), now = Date()
        lock.withLock {
            clock.saw(last)
            apps.saw(front, last: clock.seen, now: now)
        }
    }

    static func willOpen(_ app: String?) {
        guard let app else { return }
        noteFront()
        lock.withLock { apps.opens(app, now: Date()) }
    }

    static func secondsSince(used app: String) -> TimeInterval {
        noteFront()
        return lock.withLock { apps.ago(app, now: Date()) }
    }

    /// Someone may be watching or presenting without touching anything: the app in front keeps the display on.
    static func frontKeepsDisplayOn() -> Bool {
        guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != ProcessInfo.processInfo.processIdentifier else { return false }
        var list: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&list) == kIOReturnSuccess, let held = list?.takeRetainedValue() as? [NSNumber: [[String: Any]]] else { return false }
        let kinds = [kIOPMAssertPreventUserIdleDisplaySleep, kIOPMAssertionTypeNoDisplaySleep]
        return held[NSNumber(value: front)]?.contains { kinds.contains($0[kIOPMAssertionTypeKey] as? String ?? "") } ?? false
    }
}
