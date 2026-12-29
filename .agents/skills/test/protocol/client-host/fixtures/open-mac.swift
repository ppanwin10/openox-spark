import Foundation

/// Decision 0306, on made-up times: what the Mac app does when someone touches a Mac that OpenOx unlocked.
@main struct OpenMacCheck {
    static func main() throws {
        let start = Date(timeIntervalSinceReferenceDate: 1_000)
        func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }
        var mac = OpenMac()
        var watches = [mac.watches]
        // Nobody's business before OpenOx has opened it.
        var guarded = [mac.saw(at(0))]
        mac.opened(at(10), guarded: true)
        watches.append(mac.watches)
        guarded += [mac.saw(at(10.1)), mac.saw(at(11))]
        watches.append(mac.watches)
        let locksOnItsOwn = mac.guarded, mayLock = mac.mayLock
        mac.closed()
        var plain: [Bool] = []
        mac.opened(at(20), guarded: false)
        plain.append(mac.mayLock)
        plain += [mac.saw(at(21)), mac.mayLock]
        mac.closed()
        // The person asked for it: it is theirs, whatever is touched.
        mac.opened(at(30), guarded: true)
        mac.closed()
        let kept = [mac.saw(at(31)), mac.guarded]
        mac.opened(at(40), guarded: true)
        watches.append(mac.watches)
        let again = [mac.touched, mac.saw(at(40.4)), mac.saw(at(40.6))]
        let result: [String: Any] = ["guarded": guarded, "locksOnItsOwn": locksOnItsOwn, "mayLock": mayLock, "plain": plain, "kept": kept, "again": again, "watches": watches]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
