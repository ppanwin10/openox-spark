import Foundation

/// Decision 0312: whatever the assistant says by itself looks and reads like one of its replies.
extension WorkspaceClient.Block.Kind.Note {
    nonisolated private static let unnamed = ["limit", "cutShort", "health", "unlocked", "unlockFailed", "touched", "stillOpen"]

    /// A line that belongs to the work of a request: the page keeps it with the steps.
    nonisolated var step: Bool { kind == "unlocked" && quiet != 1 }

    nonisolated func said(_ ui: WorkspaceStrings) -> String? {
        switch kind {
        case "finished" where (text ?? summary ?? "").isEmpty: return name.map { ui("“\($0)” is done.") } ?? ui("Done")
        case "finished": return text ?? summary
        case "limit":
            let time = ui.worked(workedMs ?? 0)
            return ui.spaced(cause == "steps" ? ui("I’ve reached the \(limitSteps ?? 0)-step limit after \(time) of work, so I’ve stopped here for now.") :
                ui("I’ve reached the \(ui.worked(limitMs ?? 0)) limit after \(steps == 1 ? ui("1 step") : ui("\(steps ?? 0) steps")), so I’ve stopped here for now."))
        case "cutShort": return ui("OpenOx closed at \(ui.clock(at ?? 0)) while I was still working on this.")
        case "unlocked": return ui("Unlocked \(host ?? "") with your saved password to carry on. It locks again when I’m done.")
        case "unlockFailed": return ui("Your saved password didn’t unlock \(host ?? ""), so I’ve stopped using it. I’ll ask you again next time.")
        default: break
        }
        guard let words = updateText(ui), !words.isEmpty else { return nil }
        guard let name, !name.isEmpty, !Self.unnamed.contains(kind), !words.contains(name) else { return words }
        return ui("About “\(name)”: \(words)")
    }
}

extension WorkspaceStrings {
    /// How long something took, in whole minutes and hours.
    nonisolated func worked(_ milliseconds: Double) -> String {
        let minutes = Int(milliseconds / 60_000), hours = minutes / 60, rest = minutes % 60
        if minutes < 1 { return self("under a minute") }
        if hours == 0 { return self("\(minutes) min") }
        return rest == 0 ? self("\(hours) h") : self("\(hours) h \(rest) min")
    }
    /// A time of day, with its weekday in the past week and its date before that.
    nonisolated func clock(_ milliseconds: Double) -> String {
        let date = Date(timeIntervalSince1970: milliseconds / 1_000), midnight = Calendar.current.startOfDay(for: Date()), style = Date.FormatStyle(locale: formatLocale)
        if date >= midnight { return date.formatted(style.hour().minute()) }
        return date.formatted(midnight.timeIntervalSince(date) < 6 * 86_400 ? style.weekday(.abbreviated).hour().minute() : style.month(.abbreviated).day().hour().minute())
    }
    /// Chinese keeps a space between its words and Latin letters or numbers.
    nonisolated func spaced(_ text: String) -> String {
        guard code == "zh-Hans" else { return text }
        return text.replacing(#/([\u{4e00}-\u{9fff}])([A-Za-z0-9])/#) { "\($0.1) \($0.2)" }.replacing(#/([A-Za-z0-9])([\u{4e00}-\u{9fff}])/#) { "\($0.1) \($0.2)" }
    }
}
