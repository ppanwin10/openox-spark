import SwiftUI

/// What a task does and may do: its words, a labelled row for each limit, then what it is allowed. A line of the Host's that this app doesn't know is shown as it came.
struct WorkspaceTaskScope: View {
    private enum Label { case when, checks, runs, until, window, model }
    private enum Value { case text(String), date(Date), every(Int), said(String), saves(String), untilStopped, nothing }

    @Environment(\.workspaceStrings) private var ui
    private var name: String?
    private var prompt = ""
    private var rows: [(label: Label, value: Value)] = []
    private var can: [String] = []
    private var notes: [String] = []
    /// It stands in the task's own sheet, below its name.
    private var within = false

    /// One wait, or work from before a task listed what it may do.
    init(prompt: String, condition: String?) {
        self.prompt = prompt
        if let condition { rows = [(.when, .text(condition))] }
    }

    /// The Host's own description of a repeating task. `saved`: its name, times and end stand above it already. `rule`: how often it runs, in the sheet that has its name.
    init(description: String, saved: Bool = false, rule: String? = nil) {
        func plain(_ line: String) -> String { (try? JSONDecoder().decode(String.self, from: Data(line.utf8))) ?? line }
        let lines = description.components(separatedBy: "\n")
        name = saved || rule != nil ? nil : lines.first.map(plain)
        within = rule != nil
        prompt = lines.count > 1 ? plain(lines[1]) : ""
        var rest = lines.dropFirst(2), times = Label.checks
        while let line = rest.popFirst() {
            switch line {
            case "Each new match:": rows.append((.when, .text(plain(rest.popFirst() ?? ""))))
            case "At every scheduled run:": times = .runs
            // The app's own identifier is for the Host.
            case "App and window:": rows.append((.window, .text(plain(rest.popFirst() ?? "").replacing(#/ \([\w-]+(?:\.[\w-]+)+\)(?= · )/#, with: ""))))
            case "No app or window access.": rows.append((.window, .nothing))
            case "Run the selected model and save results in this task:": rows.append((.model, .saves(plain(rest.popFirst() ?? ""))))
            case "Until you stop it.": if !saved { rows.append((.until, .untilStopped)) }
            case "Ends (UTC):", "Access ends (UTC):":
                let end = rest.popFirst() ?? ""
                if !saved { rows.append((.until, (try? Date(end, strategy: .iso8601)).map(Value.date) ?? .text("\(end) (UTC)"))) }
            case "It can only do what is listed. You can pause or delete it at any time.",
                 "Other actions are skipped and recorded. No passwords, payments, sending or deletion.": notes.append(line)
            default:
                if let match = line.wholeMatch(of: #/every (\d+) seconds/#), let seconds = Int(match.1) { if !saved { rows.append((times, .every(seconds))) } }
                else if line.hasPrefix("daily ") || line.hasPrefix("weekly ") { if !saved { rows.append((times, rule.map(Value.text) ?? .said(line))) } }
                else if !line.isEmpty { can.append(line) }
            }
        }
    }

    private func title(_ label: Label) -> String {
        switch label {
        case .when: ui["taskScopeWhen"]
        case .checks: ui["taskScopeChecks"]
        case .runs: ui["taskScopeRuns"]
        case .until: ui["taskScopeUntil"]
        case .window: ui["taskScopeWindow"]
        case .model: ui["taskScopeModel"]
        }
    }

    private func text(_ value: Value) -> String {
        switch value {
        case .text(let text): text
        case .date(let date): ui.moment(date.timeIntervalSince1970 * 1_000)
        case .every(let seconds): ui.repeats("interval", seconds: seconds)
        case .said(let line): ui.host(line)
        case .saves(let model): ui["taskScopeSaves", ["model": model]]
        case .untilStopped: ui["taskScopeUntilStopped"]
        case .nothing: ui["taskScopeNoWindow"]
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                if let name { Text(page: name).pageText(16, 22, .semibold) }
                if within { Text(page: prompt).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary) } else { Text(page: prompt).pageText(14, 20) }
            }
            if !rows.isEmpty {
                Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 6) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            Text(page: title(row.label)).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                            Text(page: text(row.value)).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            if !can.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(page: ui["taskScopeCan"]).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                    ForEach(can, id: \.self) { line in
                        HStack(alignment: .top, spacing: 8) {
                            GlyphIcon("check", size: 14).foregroundStyle(Theme.workspaceAccent).padding(.top, 3)
                            Text(page: ui.host(line)).pageText(14, 20)
                        }
                    }
                }
            }
            if !notes.isEmpty {
                Text(page: notes.map(ui.host).joined(separator: ui.code == "zh-Hans" ? "" : " ")).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
            }
        }
        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
    }
}
