import Foundation

/// Decision 0296, on made-up times and titles: how long nobody has used the Mac, OpenOx's own events left out, and which window a title means.
@main struct PersonInputCheck {
    static func main() throws {
        let start = Date(timeIntervalSinceReferenceDate: 1_000)
        func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }
        var clock = InputClock()
        var idle: [Double] = []
        idle.append(clock.idle(at(0), now: at(100)))
        // OpenOx types at 100, 101 and 102; the system then says its last event was at 102.
        clock.posted(at(0), now: at(100))
        clock.posted(at(100), now: at(101))
        clock.posted(at(101.05), now: at(102))
        idle.append(clock.idle(at(102), now: at(160)))
        // The person touches the Mac at 170, then OpenOx types once more.
        idle.append(clock.idle(at(170), now: at(175)))
        clock.posted(at(170), now: at(180))
        idle.append(clock.idle(at(180), now: at(200)))
        let titles = ["ann — zsh", "Export — 80×24", "export"]
        let picks = [DesktopOutline.pick("export", from: titles), DesktopOutline.pick("Export — 80", from: titles), DesktopOutline.pick(" ZSH ", from: titles), DesktopOutline.pick(nil, from: titles),
                     DesktopOutline.pick("missing", from: titles), DesktopOutline.pick("", from: [])]
        // Decision 0308: when they last used which app. Every two seconds the one in front is looked at. OpenOx opens Copilot at 11, right after they pressed a key in OpenOx's own window.
        var apps = AppUse(since: at(0))
        for (now, front, last) in [(2.0, "openox", 1.0), (4, "openox", 1), (6, "copilot", 5), (8, "openox", 7.5), (10, "messages", 7.5)] { apps.saw(front, last: at(last), now: at(now)) }
        let before = ["copilot", "openox", "messages", "mail"].map { apps.ago($0, now: at(10)) }
        apps.opens("copilot", now: at(11))
        apps.saw("copilot", last: at(10.8), now: at(12))
        let opened = apps.ago("copilot", now: at(12))
        apps.saw("copilot", last: at(13), now: at(14))
        let result: [String: Any] = ["idle": idle, "picks": picks.map { $0 ?? -1 }, "apps": before + [opened, apps.ago("copilot", now: at(14))]]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
