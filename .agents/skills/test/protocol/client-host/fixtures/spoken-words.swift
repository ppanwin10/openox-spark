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

    static var lagging = false, waiting = false

    /// The native message box, with a microphone that hands over what the test gives it.
    static func native() async throws -> [String: Any] {
        final class Count: SpokenCapture {
            var heard = 0
            func append(_ piece: Data) throws -> String {
                if heard == 0 || !Self.dumb { heard += 1 }
                return "heard \(heard)"
            }
            static var dumb = false
            func finish() async throws -> String {
                SpokenWordsCheck.waiting = true
                while SpokenWordsCheck.lagging { await Task.yield() }
                return "heard \(heard)."
            }
            func cancel() {}
        }
        var text = "", hold = false, permission: SpeechProblem?, refused = false, engine = "auto"
        var sound: AsyncThrowingStream<Data, any Error>.Continuation?, stopped = 0
        let engines = SpeechEngines(supported: { known }, installed: { _ in true }, device: { first, _ in
            while hold { await Task.yield() }
            return permission == nil ? (Count(), [first]) : nil
        }, permission: { permission }, online: { _ in .failure(.failed) })
        let spoken = WorkspaceDictation(dictation: Dictation(engines: engines, defaults: UserDefaults(suiteName: "native-\(UUID().uuidString)")!, keyboard: { "de" }, keyboards: { [] }, system: { [] }), patience: .milliseconds(1500))
        func start() {
            spoken.start(.init(read: { text }, write: { text = $0 }), engine: { engine }, open: {
                if refused { throw WorkspaceDictation.NoMicrophone(refused: true) }
                let made = AsyncThrowingStream<Data, any Error>.makeStream()
                sound = made.continuation
                return .init(pieces: made.stream, stop: { stopped += 1; made.continuation.finish() })
            })
        }
        func until(_ done: () -> Bool) async -> Bool {
            for _ in 0..<400 { if done() { return true }; try? await Task.sleep(for: .milliseconds(5)) }
            return false
        }
        func ending() -> String {
            if case let .problem(problem, language) = spoken.trouble { return "\(text) \(problem.rawValue) \(language ?? "")" }
            return "\(text) \(spoken.trouble.map { "\($0)" } ?? "none")"
        }
        func give(_ pieces: Int) { for _ in 0..<pieces { sound?.yield(piece(1)) } }
        var result: [String: Any] = [:]
        // What is said before the recognizer is ready is in it. ✓.
        text = "Draft."; hold = true; start()
        let opened = await until { sound != nil }
        give(3); try await Task.sleep(for: .milliseconds(30))
        let early = [spoken.active, text == "Draft.", spoken.levels.max() ?? 0 > 0.3]
        hold = false
        let live = await until { text == "Draft. heard 3" }
        spoken.finish()
        result["keep"] = [opened, early[0], early[1], early[2], live, await until { !spoken.active }, text, stopped, spoken.trouble == nil] as [Any]
        // ×.
        sound = nil; start(); _ = await until { sound != nil }; give(1); _ = await until { text.hasSuffix("heard 1") }
        spoken.cancel()
        result["undo"] = [spoken.active, text, stopped] as [Any]
        // Someone types meanwhile.
        sound = nil; start(); _ = await until { sound != nil }; give(1); _ = await until { text.hasSuffix("heard 1") }
        text += "!"; give(2)
        result["typed"] = [await until { !spoken.active }, text] as [Any]
        // Someone types after ✓, before the last words are there.
        text = ""; sound = nil; start(); _ = await until { sound != nil }; give(1); _ = await until { text == "heard 1" }
        lagging = true; give(2); spoken.finish()
        text += " OK"; spoken.typed(); _ = await until { waiting }
        let still = spoken.active
        lagging = false
        result["after"] = [still, await until { !spoken.active }, text] as [Any]
        // The chat is left after ✓: the box is free, and the words still come into that draft.
        text = ""; waiting = false; sound = nil; start(); _ = await until { sound != nil }; give(1); _ = await until { text == "heard 1" }
        lagging = true; spoken.finish(); _ = await until { waiting }
        spoken.keep()
        let free = !spoken.active
        lagging = false
        result["left after"] = [free, await until { text == "heard 1." }, spoken.trouble == nil] as [Any]
        // The microphone is taken away; it is refused; speech recognition is; another service is chosen.
        text = ""; sound = nil; start(); _ = await until { sound != nil }; give(2); _ = await until { text == "heard 2" }
        sound?.finish()
        var troubles: [String] = []
        _ = await until { !spoken.active }; troubles.append(ending())
        // It is still there, but nothing comes from it any more.
        text = ""; sound = nil; start(); _ = await until { sound != nil }; give(3); _ = await until { text == "heard 3" }
        _ = await until { !spoken.active }; troubles.append(ending())
        text = "Draft."
        for change in [{ refused = true }, { refused = false; permission = .denied }, { permission = nil; engine = "gemini" }] {
            change(); sound = nil; start(); _ = await until { !spoken.active }
            troubles.append(ending())
        }
        result["troubles"] = troubles
        // Five minutes are the most. A minute without a new word is the end too.
        engine = "auto"
        var ends: [String] = [], returns: [Bool] = []
        for silent in [false, true] {
            Count.dumb = silent
            text = ""; sound = nil; start(); _ = await until { sound != nil }
            give(silent ? 470 : 2390); try await Task.sleep(for: .milliseconds(300))
            let before = spoken.active
            give(20); _ = await until { !spoken.active }
            ends.append("\(before) \(ending())")
            returns.append(spoken.takesReturn())
        }
        result["ends"] = ends
        // A Return is for ✓ while it listens, and for a moment after it ended by itself. After ✓ the next one is for Send.
        try await Task.sleep(for: .milliseconds(1_300)); returns.append(spoken.takesReturn())
        Count.dumb = false; text = ""; sound = nil; start(); _ = await until { sound != nil }; give(1); _ = await until { text == "heard 1" }
        returns.append(spoken.takesReturn()); _ = await until { !spoken.active }; returns.append(spoken.takesReturn())
        result["returns"] = returns
        return result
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
        result["few"] = SpokenLanguages.mine(keyboards: ["en-US", "zh-Hans", "en-GB", "fr-FR", "de-DE", "ja-JP"], system: ["pt-BR"], choice: "de-DE", in: known)
        result["joined"] = [("Buy milk", "and bread"), ("买牛奶", "和面包"), ("打开", "Settings"), ("好的，", "OK"), ("One.", "Two"), ("Line\n", "next"), ("", "word"), ("word", "")].map { SpokenLanguages.join($0.0, $0.1) }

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
            // On a slow connection they come one by one. As long as they come, it waits.
            let slow = LongSpeech(limit: nil, patience: 0.25) { heard, failed in turns.append(Turn(heard: heard, failed: failed)); return turns.last! }
            _ = try slow.append(piece(0))
            let late = turns.last!
            let words = Task { await slow.finish() }
            for part in ["One", "One two", "One two three", "One two three four"] { try await Task.sleep(for: .milliseconds(120)); late.heard(part, false, false) }
            try await Task.sleep(for: .milliseconds(120)); late.heard("One two three four five", true, true)
            result["slowly"] = await words.value
        }

        // Two languages at once, 120 words: all of them, not the last few.
        do {
            var pair = SpokenPair(leansFirst: true)
            for index in 0..<60 {
                let at = Double(index)
                pair.hear([.init(text: " word\(index)", start: at, end: at + 0.4, confidence: 0.9)], final: true, first: true)
                pair.hear([.init(text: "字", start: at + 0.5, end: at + 0.9, confidence: 0.9)], final: true, first: false)
            }
            let text = pair.text
            result["pair"] = [text.hasPrefix("word0 字 word1 字"), text.components(separatedBy: "word").count - 1, text.hasSuffix("word59 字")] as [Any]
        }
        // Words that may still change carry no confidence. Until both are done, the language spoken lately is shown, at first the keyboard's, and the other one's guess never flashes up.
        do {
            var pair = SpokenPair(leansFirst: false), shown: [String] = []
            func hear(_ words: [(String, Double, Double, Double?)], final: Bool, first: Bool) {
                pair.hear(words.map { SpokenPair.Word(text: $0.0, start: $0.1, end: $0.2, confidence: $0.3) }, final: final, first: first)
                shown.append(pair.text)
            }
            hear([(" Me and tell", 0, 1, nil)], final: false, first: true)
            hear([("明天", 0, 1, nil)], final: false, first: false)
            hear([(" Me", 0, 0.5, 0.4), (" and", 0.5, 1, 0.3), (" tell", 1, 2, 0.5)], final: true, first: true)
            hear([("明天早上", 0, 2, nil)], final: false, first: false)
            hear([("明天", 0, 1, 0.9), ("早上", 1, 2, 0.9)], final: true, first: false)
            // A sentence in the other language is put right once both are done, and the next one starts in it.
            hear([(" Call Daniel", 13, 26, nil)], final: false, first: true)
            hear([("考丹尼", 13, 26, nil)], final: false, first: false)
            hear([(" Call", 13, 18, 0.9), (" Daniel", 18, 26, 0.9)], final: true, first: true)
            hear([("考", 13, 18, 0.3), ("丹尼", 18, 26, 0.2)], final: true, first: false)
            hear([("俺德", 27, 28, nil)], final: false, first: false)
            hear([(" and Sam", 27, 28, nil)], final: false, first: true)
            result["leaning"] = shown
            // Lately: what was spoken before the last few sentences doesn't count, and neither does what a recognizer isn't sure of yet.
            var long = SpokenPair(leansFirst: true)
            for index in 0..<42 {
                let at = Double(index), first = index < 30
                long.hear([.init(text: " word", start: at, end: at + 0.9, confidence: first ? 0.9 : 0.1)], final: true, first: true)
                long.hear([.init(text: "字", start: at, end: at + 0.9, confidence: first ? 0.1 : 0.9)], final: true, first: false)
            }
            long.hear([.init(text: " guess", start: 42, end: 43, confidence: nil)], final: false, first: true)
            long.hear([.init(text: "猜", start: 42, end: 43, confidence: nil)], final: false, first: false)
            var unsure = SpokenPair(leansFirst: true)
            unsure.hear([.init(text: "是", start: 0, end: 5, confidence: 0.9), .init(text: "的", start: 5, end: 6, confidence: 0.9)], final: true, first: false)
            unsure.hear([.init(text: "吗", start: 6, end: 7, confidence: nil)], final: false, first: false)
            unsure.hear([.init(text: " maybe", start: 0, end: 5, confidence: nil), .init(text: " ma", start: 6, end: 7, confidence: nil)], final: false, first: true)
            result["lately"] = [String(long.text.suffix(3)), unsure.text]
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
            let offline = dictation(engines(device: false, online: .failure(.offline)))
            answers.append(await answer(offline))
            // Nobody listens then, and the live page needn't wait.
            let idle = !offline.busy
            let one = dictation(engines(device: true)), id = UUID()
            _ = await answer(one, id)
            let words = try one.append(piece(0), to: id), done = try await one.finish(id)
            var stranger = "taken"
            do { _ = try one.append(piece(0), to: id) } catch { stranger = "refused" }
            // Chosen: that one only. An unknown choice is as none.
            one.choose("ja-JP"); answers.append(await answer(one))
            let info = await one.languages()
            // The voice stays here only if that is so for each of the person's languages. Another thing is the one it would listen for now.
            var here: [[Bool]] = []
            for (installed, choice) in [(["en-US", "zh-CN"], ""), (["en-US"], ""), (["zh-CN"], ""), (["en-US"], "en-US"), (["en-US"], "zh-CN")] {
                let some = SpeechEngines(supported: { known }, installed: { installed.contains($0) }, device: { _, _ in nil }, permission: { nil }, online: { _ in .failure(.failed) })
                let mine = dictation(some)
                mine.choose(choice)
                let found = await mine.languages()
                here.append([found.device, found.here])
            }
            result["here"] = here
            one.choose(""); answers.append(await answer(one))
            // × while it is still being prepared, or while iOS asks: nobody listens then.
            var left: [[Any]] = []
            for device in [true, false] {
                var waiting = true, made: [Capture] = []
                let slow = SpeechEngines(supported: { known }, installed: { _ in device }, device: { first, _ in
                    guard device else { return nil }
                    while waiting { await Task.yield() }
                    made.append(Capture("Device"))
                    return (made[0], [first])
                }, permission: {
                    while waiting { await Task.yield() }
                    return nil
                }, online: { _ in made.append(Capture("Online")); return .success(made[0]) })
                let one = dictation(slow), id = UUID()
                let state = Task { await one.listen(id).state }
                for _ in 0..<20 { await Task.yield() }
                one.cancel(id); waiting = false
                left.append([await state.value, made.map(\.cancelled), (try? one.append(piece(0), to: id)) ?? "nobody"])
            }
            result["left"] = left
            // A page gets what was heard together with the reason why it ended.
            final class Failing: SpokenCapture {
                var pieces = 0
                func append(_ piece: Data) throws -> String {
                    pieces += 1
                    if pieces > 2 { throw SpeechProblem.offline }
                    return "So far"
                }
                func finish() async throws -> String { "" }
                func cancel() {}
            }
            let page = dictation(SpeechEngines(supported: { known }, installed: { _ in true }, device: { first, _ in (Failing(), [first]) }, permission: { nil }, online: { _ in .failure(.failed) }))
            let name = UUID().uuidString, sound = Data(count: 320).base64EncodedString()
            _ = await page.answer(["action": "listen", "id": name])
            var replies: [Any] = []
            for _ in 0..<4 {
                let reply = await page.answer(["action": "audio", "id": name, "audio": sound])
                replies.append(try reply.map { try JSONSerialization.jsonObject(with: Data($0.utf8)) } ?? "nobody")
            }
            result["replies"] = replies
            result["engines"] = ["answers": answers, "idle": idle, "asked": [quiet, asked], "tried": tried, "words": [words, done, stranger], "info": [info.choice, info.mine, info.all.count, info.device] as [Any]] as [String: Any]
        }
        result["native"] = try await native()
        print(String(data: try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), encoding: .utf8)!)
    }
}
