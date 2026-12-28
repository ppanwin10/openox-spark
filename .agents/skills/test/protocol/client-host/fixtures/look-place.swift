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
        // A window as a tree: ten parts with a hundred lines each. `first` and `last`: how many of its elements there is time for from the start, then from the end.
        func swept(_ first: Int, _ last: Int, loop: Bool = false) -> [Any] {
            var read = 0
            let found = LookPlace.sweep(0, first: { read < first }, last: { read < first + last }) { node -> (item: Int?, children: [Int]) in
                read += 1
                return node == 0 ? (nil, (1...10).map { $0 * 1_000 }) : node % 1_000 == 0 ? (nil, (1...100).map { node + $0 }) : (node, loop ? [0, node - node % 1_000] : [])
            }
            return [found.items.count, found.items.first ?? -1, found.items.last ?? -1, found.items == Array(Set(found.items)).sorted(), found.cut]
        }
        // What a window says comes some time after it was asked for: at once, at the second or third look, or not at all.
        func settled(_ sizes: [Int]) -> [Int] {
            var looks = 0, pauses = 0
            let found = LookPlace.settled({ looks += 1; return sizes[min(looks, sizes.count) - 1] }, ready: { $0 > 3 }, pause: { pauses += 1 })
            return [found, looks, pauses]
        }
        let result: [String: Any] = [
            // A window with nothing to read in it is on another desktop, or covered by others.
            "asleep": [LookPlace.asleep("Reports", elsewhere: ["Notes", "Reports"]), LookPlace.asleep("Reports", elsewhere: ["Notes"])],
            "settled": [settled([40]), settled([1, 40]), settled([0, 1, 40]), settled([0])],
            // All of it; its start and its end; both until they meet, with nothing twice; an element among its own descendants; only its start.
            "swept": [swept(5_000, 0), swept(150, 150), swept(600, 5_000), swept(5_000, 0, loop: true), swept(150, 0)],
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
