import Foundation

/// Decision 0301: speech as words, apart from Apple's own classes, so that it can be checked on made-up ones: which language to listen for, and one text out of recognizers that stop,
/// start over, or disagree.

/// Why nobody can listen, or can't go on.
enum SpeechProblem: String, Error { case denied, restricted, off, offline, unsupported, failed }

/// Someone who writes down what is said. A piece is 16-bit sound at 16 kHz; the answer is all the words so far.
protocol SpokenCapture: AnyObject {
    func append(_ piece: Data) throws -> String
    func finish() async throws -> String
    func cancel()
}

enum SpokenLanguages {
    private struct Parts { let language, script: String; let region: String? }

    private static func parts(_ tag: String) -> Parts? {
        let value = Locale.Language(identifier: tag)
        guard let language = value.languageCode?.identifier, let script = value.script?.identifier else { return nil }
        return Parts(language: language == "no" ? "nb" : language, script: script, region: value.region?.identifier)
    }

    /// The recognizer's own name for a language somebody uses: a keyboard's ("zh-Hans"), the system's ("en-DE") or one chosen from the list.
    static func match(_ tag: String, in known: [String]) -> String? {
        let tag = tag.replacingOccurrences(of: "_", with: "-")
        if let same = known.first(where: { $0.caseInsensitiveCompare(tag) == .orderedSame }) { return same }
        guard let wanted = parts(tag) else { return nil }
        // What Apple calls Chinese (Hong Kong) is Cantonese in traditional characters.
        if wanted.language == "yue", wanted.script == "Hant" { return match("zh-HK", in: known) }
        let near = known.sorted().filter { parts($0).map { $0.language == wanted.language && $0.script == wanted.script } ?? false }
        func with(_ region: String?) -> String? { region.flatMap { region in near.first { parts($0)?.region == region } } }
        let home = Locale.Language(identifier: Locale.Language(identifier: "\(wanted.language)-\(wanted.script)").maximalIdentifier).region?.identifier
        let americas = wanted.region.flatMap { Locale.Region($0).continent?.identifier } == "019"
        return with(wanted.region) ?? (americas ? with("419") : nil) ?? with(home) ?? near.first
    }

    /// What to listen for: the chosen language alone, or the keyboard's and then the system's. A second one can be told apart by its sound only if one of the two is written in Latin letters
    /// and the other isn't.
    static func wanted(choice: String?, keyboard: String?, others: [String], in known: [String]) -> (first: String, second: String?)? {
        if let choice, let found = match(choice, in: known) { return (found, nil) }
        let all = ([keyboard].compactMap { $0 } + others).compactMap { match($0, in: known) }
        guard let first = all.first else { return nil }
        let latin = parts(first)?.script == "Latn"
        return (first, all.first { (parts($0)?.script == "Latn") != latin })
    }

    /// The few to offer first: those of the person's keyboards and system, and the chosen one.
    static func mine(keyboards: [String], system: [String], choice: String?, in known: [String]) -> [String] {
        var found: [String] = []
        for tag in (keyboards + system).compactMap({ match($0, in: known) }) where !found.contains(tag) && found.count < 4 { found.append(tag) }
        if let choice = choice.flatMap({ match($0, in: known) }), !found.contains(choice) { found.append(choice) }
        return found
    }

    /// Chinese, Japanese and Thai have no spaces between words. Between them and other letters there is one.
    static func join(_ left: String, _ right: String) -> String {
        guard let last = left.unicodeScalars.last, let first = right.unicodeScalars.first else { return left + right }
        func spaceless(_ scalar: Unicode.Scalar) -> Bool {
            switch scalar.value {
            case 0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x3000...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xFF00...0xFFEF, 0x20000...0x3FFFF: true
            default: false
            }
        }
        let wide = CharacterSet.punctuationCharacters.contains(last) && spaceless(last)
        let none = wide || CharacterSet.whitespacesAndNewlines.contains(last) || CharacterSet.whitespacesAndNewlines.contains(first) ||
            CharacterSet.punctuationCharacters.contains(first) || spaceless(last) && spaceless(first)
        return none ? left + right : left + " " + right
    }
}

/// The text of one go of a recognizer. Some give all of it each time; some begin anew after a pause, and what came before would be gone.
struct Utterances {
    private var before = "", current = "", over = false
    var text: String { SpokenLanguages.join(before, current) }

    /// `over`: these words won't change any more.
    mutating func hear(_ text: String, over: Bool) {
        guard !text.isEmpty else { return }
        if beginsAnew(text) { before = self.text }
        current = text
        self.over = over
    }

    private func beginsAnew(_ text: String) -> Bool {
        guard !current.isEmpty else { return false }
        let same = zip(current.lowercased(), text.lowercased()).prefix { $0 == $1 }.count
        if over { return text.count < current.count || same < min(3, current.count) }
        return current.count >= 8 && text.count * 2 < current.count && same == 0
    }
}

/// One go of a recognizer that ends by itself.
protocol SpeechTurn: AnyObject {
    func hear(_ piece: Data)
    /// No more sound; its last words are still to come.
    func end()
    func cancel()
}

/// One text over as many goes as it takes. Apple's online recognizer ends after about a minute and drops what is said then, and after a long silence with an error; only one can run at a
/// time. So the next one starts in a silence before that, and what is said meanwhile is kept for it.
final class LongSpeech: SpokenCapture {
    typealias Heard = (_ text: String, _ over: Bool, _ last: Bool) -> Void
    /// Without a reason it has only stopped, and another one may go on.
    typealias Failed = (_ why: SpeechProblem?) -> Void

    private let limit: Double?, patience: Double
    private let start: (@escaping Heard, @escaping Failed) -> (any SpeechTurn)?
    private var before = "", now = Utterances()
    private var turn: (any SpeechTurn)?
    /// Which one it is: what an ended one still says isn't taken.
    private var number = 0
    private var ending = false, finishing = false
    private var waiting: [Data] = []
    private var length = 0.0, quiet = 0.0, failures = 0
    private var problem: SpeechProblem?
    private var clock: Task<Void, Never>?
    private var finished: CheckedContinuation<Void, Never>?

    /// `limit`: how many seconds one go takes, if it isn't as long as it likes. `patience`: how long its last words are waited for, each time some have come.
    init(limit: Double?, patience: Double = 2.5, start: @escaping (@escaping Heard, @escaping Failed) -> (any SpeechTurn)?) {
        self.limit = limit
        self.patience = patience
        self.start = start
    }

    var text: String { SpokenLanguages.join(before, now.text) }

    func append(_ piece: Data) throws -> String {
        if problem == nil { take(piece) }
        if let problem { throw problem }
        return text
    }

    func finish() async -> String {
        guard problem == nil, turn != nil else { return text }
        finishing = true
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            finished = done
            if !ending { end() }
        }
        return text
    }

    func cancel() { stop(.failed) }

    private func take(_ piece: Data) {
        if ending { waiting.append(piece); return }
        if turn == nil {
            number += 1
            let mine = number
            turn = start({ [weak self] text, over, last in self?.heard(mine, text, over, last) }, { [weak self] why in self?.failed(mine, why) })
            guard turn != nil else { stop(problem ?? .failed); return }
        }
        turn?.hear(piece)
        let seconds = Double(piece.count) / 32_000
        length += seconds
        quiet = Self.isQuiet(piece) ? quiet + seconds : 0
        if let limit, length > limit - 4 || length > limit - 15 && quiet >= 0.3 { end() }
    }

    private func end() {
        ending = true
        wait()
        turn?.end()
    }

    private func wait() {
        clock?.cancel()
        let mine = number
        clock = Task { [weak self, patience] in
            try? await Task.sleep(for: .seconds(patience))
            guard !Task.isCancelled, let self, self.number == mine else { return }
            self.turn?.cancel()
            self.close(mine)
        }
    }

    private func heard(_ mine: Int, _ text: String, _ over: Bool, _ last: Bool) {
        guard mine == number, problem == nil else { return }
        now.hear(text, over: over)
        guard last else {
            if ending { wait() }
            return
        }
        if stoppedAtOnce { return }
        close(mine)
    }

    private func failed(_ mine: Int, _ why: SpeechProblem?) {
        guard mine == number, problem == nil else { return }
        if let why { stop(why) } else if !stoppedAtOnce { close(mine) }
    }

    /// One that ends again and again without having listened won't do it the fourth time either.
    private var stoppedAtOnce: Bool {
        failures = length < 1.5 && now.text.isEmpty && !ending ? failures + 1 : 0
        if failures >= 3 { stop(.failed) }
        return problem != nil
    }

    private func close(_ mine: Int) {
        guard mine == number, turn != nil else { return }
        clock?.cancel()
        before = text; now = Utterances()
        turn = nil; ending = false; length = 0; quiet = 0; number += 1
        let kept = waiting
        waiting = []
        for piece in kept where problem == nil { take(piece) }
        guard finishing, problem == nil else { return }
        if turn == nil { finished?.resume(); finished = nil } else if !ending { end() }
    }

    private func stop(_ why: SpeechProblem) {
        problem = problem ?? why
        clock?.cancel()
        turn?.cancel()
        before = text; now = Utterances()
        turn = nil; ending = false; waiting = []; number += 1
        finished?.resume(); finished = nil
    }

    private static func isQuiet(_ piece: Data) -> Bool {
        piece.withUnsafeBytes { bytes in
            let samples = bytes.bindMemory(to: Int16.self)
            guard !samples.isEmpty else { return true }
            return (samples.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(samples.count)).squareRoot() < 330
        }
    }
}

/// Two recognizers for different languages on the same sound. Where both are done, the words of the one that was surer. Where one may still change its mind there is nothing to compare, so
/// the language that has been spoken lately is shown, and the other one's guess doesn't flash up in between.
struct SpokenPair {
    struct Word {
        var text: String
        let start, end: Double
        /// Nil while it may still change.
        let confidence: Double?
        var duration: Double { end - start }

        func precedes(_ other: Word) -> Bool {
            let overlap = end - other.start
            return (overlap * 1_000).rounded() <= 60 && overlap < min(duration, other.duration) / 2
        }
    }
    private struct Track {
        var confirmed: [Word] = [], interim: [Word] = []
        mutating func hear(_ words: [Word], final: Bool) {
            if final { confirmed += words; interim = [] } else { interim = words }
        }
    }

    private var first = Track(), second = Track()
    /// Which of the two is expected before anything is certain.
    private let leansFirst: Bool

    init(leansFirst: Bool) { self.leansFirst = leansFirst }

    mutating func hear(_ words: [Word], final: Bool, first isFirst: Bool) {
        if isFirst { first.hear(words, final: final) } else { second.hear(words, final: final) }
    }

    var text: String { resolve(first.confirmed + first.interim, second.confirmed + second.interim) }

    private func resolve(_ one: [Word], _ two: [Word]) -> String {
        var left = one[...], right = two[...], result = "", last: Bool?
        var lately: [(first: Bool, start: Double, end: Double)] = []
        func leaning() -> Bool {
            guard let end = lately.last?.end else { return leansFirst }
            let more = lately.reversed().prefix { $0.end > end - 12 }.reduce(0) { $0 + ($1.first ? 1 : -1) * ($1.end - $1.start) }
            return abs(more) < 0.001 ? leansFirst : more > 0
        }
        func add(_ span: ArraySlice<Word>, first: Bool) {
            guard let begin = span.first, let finish = span.last else { return }
            let text = span.map(\.text).joined()
            if let last, last != first {
                let next = text.drop(while: \.isWhitespace)
                if let start = next.first, !start.isPunctuation, let end = result.last, !end.isWhitespace { result += " " }
                result.append(contentsOf: next)
            } else { result += text }
            last = first
            if span.allSatisfy({ $0.confidence != nil }) { lately.append((first, begin.start, finish.end)) }
        }
        /// Words the other one has nothing against.
        func alone(_ span: ArraySlice<Word>, first: Bool) {
            for index in span.indices where span[index].confidence != nil || leaning() == first { add(span[index...index], first: first) }
        }
        while let a = left.first, let b = right.first {
            if a.precedes(b) { alone(left.prefix(1), first: true); left.removeFirst(); continue }
            if b.precedes(a) { alone(right.prefix(1), first: false); right.removeFirst(); continue }
            var i = left.startIndex + 1, j = right.startIndex + 1
            while true {
                if i < left.endIndex, !right[j - 1].precedes(left[i]) { i += 1 }
                else if j < right.endIndex, !left[i - 1].precedes(right[j]) { j += 1 }
                else { break }
            }
            let these = left[..<i], those = right[..<j]
            var useFirst = leaning()
            if these.allSatisfy({ $0.confidence != nil }), those.allSatisfy({ $0.confidence != nil }) {
                func score(_ words: ArraySlice<Word>) -> Double { words.reduce(0) { $0 + ($1.confidence ?? 0) * $1.duration } }
                let difference = score(these) - score(those)
                if difference != 0 { useFirst = difference > 0 }
            }
            add(useFirst ? these : those, first: useFirst)
            left = left[i...]
            right = right[j...]
        }
        // What only one has heard so far waits while the other, whose language it seems to be, is still at it.
        if leaning() || two.last?.confidence != nil || two.isEmpty { alone(left, first: true) }
        if !leaning() || one.last?.confidence != nil || one.isEmpty { alone(right, first: false) }
        return result.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
