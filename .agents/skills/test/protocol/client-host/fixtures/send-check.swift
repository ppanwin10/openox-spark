import Foundation

/// Decision 0303 (AK-26): what the Mac app compares right before a message is sent, and what it gives of a terminal that is full of text.
@main
struct SendCheckProbe {
    struct Input: Decodable {
        struct Field: Decodable { let label, value: String; let focused: Bool }
        struct Case: Decodable { let drafts: [String]; let fields: [Field]; let key: Bool }
        struct Box: Decodable { let box, end: String; let shown, title: String? }
        /// `parents`: of each part of a window its own, which is in none where it isn't in the window. `boxes`: those in which something can be written.
        struct Tree: Decodable { let parents: [Int?]; let boxes: [Int]; let from, most: Int }
        let words, labels: [String]
        let cases: [Case]
        let boxes: [Box]
        let trees: [Tree]
        let screens: [String]
    }

    static func main() throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let result: [String: Any] = [
            "words": input.words.map(SendCheck.bare),
            "letters": input.words.map(SendCheck.letters),
            "removes": input.labels.map(SendCheck.removes),
            "cases": input.cases.map { one in SendCheck.holds(one.drafts, fields: one.fields.map { .init(label: $0.label, value: $0.value, focused: $0.focused) }, key: one.key) },
            "boxes": input.boxes.map { SendCheck.holds($0.box, end: $0.end, shown: $0.shown, title: $0.title) },
            "trees": input.trees.map { tree -> [Any] in
                var read = 0
                let found = SendCheck.nearest(to: tree.from, top: 0, parent: { tree.parents[$0] }) { part, without in
                    LookPlace.sweep(part, first: { read < tree.most }, last: { false }) { node -> (item: Int?, children: [Int]) in
                        guard node != without else { return (nil, []) }
                        read += 1
                        return (tree.boxes.contains(node) ? node : nil, tree.parents.indices.filter { tree.parents[$0] == node })
                    }
                }
                return [found.items, found.cut, read]
            },
            "screens": input.screens.map { screen -> [Any] in
                let sample = DesktopOutline.terminalExcerpt(screen, clipped: false, limit: 4_000, compact: true)
                return [sample.status, sample.text ?? "", DesktopOutline.terminalFoot(screen, compact: true, status: sample.status) ?? NSNull()]
            },
        ]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
