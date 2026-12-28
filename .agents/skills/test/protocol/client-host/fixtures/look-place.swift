import Foundation

/// Decision 0300, on made-up titles and lines: which place is meant, what is kept of a long window, and what macOS's answers about Terminal's tabs mean.
@main struct LookPlaceCheck {
    static func main() throws {
        let titles = ["Explore the app - Assistant", "Storage  Cleanup - Assistant"], contents = ["Running tests, 14 of 90", "Clearing folder 9"]
        func pick(_ words: String?, _ titles: [String]) -> String {
            switch LookPlace.choose(words, titles: titles, contents: { contents[$0] }) {
            case .one(let index): "one \(index)"
            case .several(let all): "several \(all.map(String.init).joined(separator: ","))"
            case .none: "none"
            }
        }
        let picks = [pick("storage cleanup", titles), pick("running  TESTS", titles), pick("assistant", titles), pick("Tax return", titles), pick(nil, ["Only"]), pick(nil, titles), pick(nil, [])]
        let long = LookPlace.keep((0..<1_000).map { "line \($0)" }, limit: 300), short = LookPlace.keep(["a", "b", "c"], limit: 300)
        let result: [String: Any] = [
            "picks": picks,
            "kept": [long.items.count, long.items[0], long.items[99], long.items[100], long.items[299], long.cut],
            "whole": [short.items.count, short.cut],
            // The names of tabs aren't what a window says.
            "says": ["AXRadioButton", "AXStaticText", "AXRow"].map(DesktopOutline.says),
            "rows": [DesktopOutline.takes("AXRow", checked: false, whole: true), DesktopOutline.takes("AXRow", checked: false, whole: false)],
            // What names the place is kept, wherever in a long window it is.
            "named": LookPlace.keep((0..<1_000).map { "line \($0)" }, limit: 30) { $0 == "line 500" }.items[9...11].map { $0 },
            "access": [0, -1744, -1743, -600, -1].map { TerminalTabs.access(OSStatus($0)).rawValue },
        ]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
