import Foundation

/// Decision 0301, on made-up words: which language is listened for, and one text out of recognizers that stop, start over, disagree or can't start.
@main struct SpokenWordsCheck {
    /// Apple's list in iOS 27, shortened.
    static let known = ["ar-SA", "de-AT", "de-DE", "en-AU", "en-GB", "en-US", "es-419", "es-ES", "es-MX", "fr-CA", "fr-FR", "hi-IN", "hi-Latn", "ja-JP", "nb-NO", "pt-BR", "ru-RU", "yue-CN", "zh-CN", "zh-HK", "zh-TW"]

    /// A recognizer that says what the test tells it to.
    final class Turn: SpeechTurn {
        var pieces: [Data] = [], ended = false, cancelled = false
        let heard: LongSpeech.Heard, failed: LongSpeech.Failed
        init(heard: @escaping LongSpeech.Heard, failed: @escaping LongSpeech.Failed) { self.heard = heard; self.failed = failed }
        func hear(_ piece: Data) { pieces.append(piece) }
        func end() { ended = true }
        func cancel() { cancelled = true }
        var seconds: Double { Double(pieces.reduce(0) { $0 + $1.count }) / 32_000 }
    }
    final class Capture: SpokenCapture {
        let words: String
        var cancelled = false
        init(_ words: String) { self.words = words }
        func append(_ piece: Data) throws -> String { words }
        func finish() async throws -> String { words + "." }
        func cancel() { cancelled = true }
    }

    /// An eighth of a second of sound, loud or quiet, that carries its number.
    static func piece(_ number: Int, loud: Bool = true) -> Data {
        var samples = [Int16](repeating: loud ? 9_000 : 3, count: 2_000)
        samples[0] = Int16(number)
        return samples.withUnsafeBytes { Data($0) }
    }
    static func number(_ piece: Data) -> Int { piece.withUnsafeBytes { Int($0.load(as: Int16.self)) } }

    static func main() async throws {
        var result: [String: Any] = [:]
        func matched(_ tags: String...) -> [String] { tags.map { SpokenLanguages.match($0, in: known) ?? "none" } }
        result["match"] = matched("fr-FR", "fr_ca", "fr", "fr-BE", "zh-Hans", "zh-Hant", "zh-Hans-US", "zh-Hant-HK", "yue-Hant", "en-DE", "en", "es-AR", "es-ES", "no", "ar", "hi", "hi-Latn", "emoji", "tlh", "")
        func wanted(_ choice: String?, _ keyboard: String?, _ system: [String]) -> [String] {
            guard let found = SpokenLanguages.wanted(choice: choice, keyboard: keyboard, others: system, in: known) else { return [] }
            return [found.first] + (found.second.map { [$0] } ?? [])
        }
        result["wanted"] = [
            wanted(nil, "zh-Hans", ["en-US", "zh-Hans-US"]), wanted(nil, "en-US", ["en-US", "zh-Hans-US"]), wanted(nil, "fr-FR", ["en-US"]), wanted(nil, "emoji", ["ja-JP"]), wanted(nil, nil, ["tlh", "de-DE", "ru-RU"]),
            wanted("ja-JP", "zh-Hans", ["en-US"]), wanted("tlh", "de-DE", []), wanted(nil, nil, []),
        ]
        result["mine"] = [SpokenLanguages.mine(keyboards: ["en-US", "zh-Hans", "emoji", "en-GB"], system: ["zh-Hans-US", "en-US", "fr-FR"], choice: nil, in: known), SpokenLanguages.mine(keyboards: [], system: ["en-US"], choice: "ja-JP", in: known)]
        result["joined"] = [("Buy milk", "and bread"), ("买牛奶", "和面包"), ("打开", "Settings"), ("One.", "Two"), ("Line\n", "next"), ("", "word"), ("word", "")].map { SpokenLanguages.join($0.0, $0.1) }

        // A text that starts over after a pause, with and without a sign; one that is only corrected; one that goes on after the sign.
        func said(_ steps: [(String, Bool)]) -> String { var words = Utterances(); for step in steps { words.hear(step.0, over: step.1) }; return words.text }
        result["utterances"] = [
            said([("Call", false), ("Call the dentist", true), ("And", false), ("And buy milk", false)]),
            said([("Call the dentist tomorrow", false), ("Buy", false), ("Buy milk", false)]),
            said([("I scream", false), ("Ice cream", false), ("Ice cream is good", true)]),
            said([("Call the dentist", true), ("Call the dentist and buy milk", false)]),
            said([("我想吃饭", true), ("我", false), ("我们走吧", false)]),
            said([("Call", false), ("", false)]),
        ]

        // Longer than one go of the recognizer: 70 seconds, with a short silence at 46 seconds. It is handed over in the silence, and nothing is lost or heard twice.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: 60) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            for index in 0..<560 {
                _ = try speech.append(piece(index, loud: !(368..<374).contains(index)))
                // Its last words come a little later, while more is being said.
                if turns.count == 1, turns[0].ended, index == 376 { turns[0].heard("The first part", true, true) }
            }
            let text = try speech.append(piece(560))
            turns[1].heard("and the second", false, false)
            async let finished = speech.finish()
            while !turns[1].ended { await Task.yield() }
            turns[1].heard("and the second.", true, true)
            let all = turns.flatMap(\.pieces).map(number)
            result["long"] = [turns.count, turns[0].seconds > 45 && turns[0].seconds < 48, all == Array(0...560), text, await finished] as [Any]
        }
        // No silence at all: it is handed over before the recognizer gives up. One that never says its last words is left after a moment.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: 60, patience: 0.05) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            for index in 0..<450 { _ = try speech.append(piece(index)); if index == 40 { turns[0].heard("Without a pause", false, false) } }
            let cut = turns[0].ended && turns[0].seconds < 60
            try await Task.sleep(for: .milliseconds(200))
            _ = try speech.append(piece(450))
            result["loud"] = [cut, turns.count, turns.flatMap(\.pieces).map(number) == Array(0...450), try speech.append(piece(451))] as [Any]
        }
        // On the device there is no such limit.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: nil) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            for index in 0..<900 { _ = try speech.append(piece(index)) }
            result["unlimited"] = [turns.count, turns[0].ended] as [Any]
        }
        // It ends by itself: after a long silence with an error, and at its own limit. The next words get a new one.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: nil) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            for index in 0..<40 { _ = try speech.append(piece(index)) }
            turns[0].heard("Before the pause", false, false); turns[0].failed(nil)
            for index in 40..<80 { _ = try speech.append(piece(index)) }
            turns[1].heard("after it", true, true)
            _ = try speech.append(piece(80))
            // What an ended one still says isn't taken.
            turns[0].heard("Late words", false, false)
            result["restarted"] = [turns.count, try speech.append(piece(81))] as [Any]
        }
        // One that fails again and again at once, and one that says why: it stops, and what was said stays.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: nil) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            var problem = "none", tries = 0
            _ = try speech.append(piece(0)); turns[0].heard("Kept", true, true)
            for index in 1..<50 {
                do { _ = try speech.append(piece(index)); turns.last!.failed(nil); tries += 1 } catch let error as SpeechProblem { problem = error.rawValue; break }
            }
            let other = LongSpeech(limit: nil) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            _ = try other.append(piece(0)); turns.last!.heard("Half a sentence", false, false); turns.last!.failed(.offline)
            var why = "none"
            do { _ = try other.append(piece(1)) } catch let error as SpeechProblem { why = error.rawValue }
            result["failing"] = [problem, tries, speech.text, why, other.text, await other.finish()] as [Any]
        }
        // Finishing doesn't wait for ever, and cancelling lets go.
        do {
            var turns: [Turn] = []
            let speech = LongSpeech(limit: nil, patience: 0.05) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            _ = try speech.append(piece(0)); turns[0].heard("As far as it got", false, false)
            let text = await speech.finish()
            let other = LongSpeech(limit: nil) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            _ = try other.append(piece(0)); other.cancel()
            result["finishing"] = [text, turns[1].cancelled] as [Any]
        }

        // Two languages at once, 120 words: all of them, not the last few. Where both heard something, the surer one.
        do {
            var pair = SpokenPair()
            for index in 0..<60 {
                let at = Double(index)
                pair.hear([.init(text: " word\(index)", start: at, end: at + 0.4, confidence: 0.9)], final: true, first: true)
                pair.hear([.init(text: "字", start: at + 0.5, end: at + 0.9, confidence: 0.9)], final: true, first: false)
            }
            pair.hear([.init(text: " Settings", start: 61, end: 61.6, confidence: 0.9)], final: false, first: true)
            pair.hear([.init(text: "赛听", start: 61, end: 61.6, confidence: 0.2)], final: false, first: false)
            let text = pair.text
            result["pair"] = [text.hasPrefix("word0 字 word1 字"), text.components(separatedBy: "word").count - 1, text.hasSuffix("word59 字 Settings"), pair.confirmed.hasSuffix("word59 字")] as [Any]
        }

        // Which recognizer: on the device if it can, else Apple's, for which iOS asks once; the reason when none can.
        do {
            func answer(_ dictation: Dictation, _ id: UUID = UUID()) async -> [String: Any] {
                let answer = await dictation.listen(id)
                return ["state": answer.state, "languages": answer.languages, "device": answer.device]
            }
            var asked = 0, tried: [String] = []
            func engines(device: Bool, permission: SpeechProblem? = nil, online: Result<String, SpeechProblem> = .success("Online")) -> SpeechEngines {
                SpeechEngines(supported: { known }, installed: { _ in device }, device: { first, second in
                    tried.append(([first] + (second.map { [$0] } ?? [])).joined(separator: "+"))
                    return device ? (Capture("Device"), [first] + (second.map { [$0] } ?? [])) : nil
                }, permission: { asked += 1; return permission }, online: { tag in tried.append(tag); return online.map { Capture($0) } })
            }
            let defaults = UserDefaults(suiteName: "spoken-words-\(UUID().uuidString)")!
            func dictation(_ engines: SpeechEngines, keyboard: String? = "zh-Hans") -> Dictation {
                Dictation(engines: engines, defaults: defaults, keyboard: { keyboard }, keyboards: { ["en-US", "zh-Hans"] }, system: { ["en-US", "zh-Hans-US"] })
            }
            var answers: [[String: Any]] = []
            answers.append(await answer(dictation(engines(device: true))))
            let quiet = asked
            answers.append(await answer(dictation(engines(device: false))))
            answers.append(await answer(dictation(engines(device: false, permission: .denied))))
            answers.append(await answer(dictation(engines(device: false, online: .failure(.offline)))))
            let one = dictation(engines(device: true)), id = UUID()
            _ = await answer(one, id)
            let words = try one.append(piece(0), to: id), done = try await one.finish(id)
            var stranger = "taken"
            do { _ = try one.append(piece(0), to: id) } catch { stranger = "refused" }
            // Chosen: that one only. An unknown choice is as none.
            one.choose("ja-JP"); answers.append(await answer(one))
            let info = await one.languages()
            one.choose(""); answers.append(await answer(one))
            result["engines"] = ["answers": answers, "asked": [quiet, asked], "tried": tried, "words": [words, done, stranger], "info": [info.choice, info.mine, info.all.count, info.device] as [Any]] as [String: Any]
        }
        print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
    }
}
