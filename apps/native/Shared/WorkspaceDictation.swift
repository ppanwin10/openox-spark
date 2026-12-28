import Foundation
import Observation

/// Decision 0301: the native message box while someone speaks. The words stand at the end of the draft as they come. They stay, or the draft is as it was before.
@Observable
final class WorkspaceDictation {
    /// `read` gives nil once another chat's draft is in the box.
    struct Box { let read: () -> String?; let write: (String) -> Void }
    struct Microphone { let pieces: AsyncThrowingStream<Data, any Error>; let stop: () -> Void }
    struct NoMicrophone: Error { let refused: Bool }
    /// Why it ended, for one sentence.
    enum Trouble: Equatable { case problem(SpeechProblem, language: String?), microphone, busy, engine, nothing, stopped, limit, quiet }

    private(set) var active = false
    private(set) var finishing = false
    /// How loud it was lately, from 0 to 1, the newest last.
    private(set) var levels = WorkspaceDictation.still
    var trouble: Trouble?
    private(set) var languages: Dictation.Languages?
    /// Whom the Host said to recognize speech with, when it was asked last.
    @ObservationIgnored var engine: String?

    static let still = [Double](repeating: 0, count: 40)
    @ObservationIgnored private let dictation: Dictation
    @ObservationIgnored private let patience: Duration
    @ObservationIgnored private var box: Box?
    @ObservationIgnored private var microphone: Microphone?
    @ObservationIgnored private var id = UUID()
    @ObservationIgnored private var listening = false
    @ObservationIgnored private var kept: [Data] = []
    @ObservationIgnored private var before = ""
    @ObservationIgnored private var words = ""
    @ObservationIgnored private var language: String?
    @ObservationIgnored private var heardLast = ContinuousClock.now
    @ObservationIgnored private var seconds = 0.0
    @ObservationIgnored private var silence = 0.0
    @ObservationIgnored private(set) var shown = ""

    /// `patience`: how long the microphone may hand over nothing at all, before it counts as taken away.
    init(dictation: Dictation, patience: Duration = .seconds(3)) {
        self.dictation = dictation
        self.patience = patience
    }

    func refresh() async { languages = await dictation.languages() }
    func choose(_ language: String) {
        dictation.choose(language)
        Task { await refresh() }
    }

    /// `engine`: whom the Host wants to recognize speech. `open`: asks for the microphone and opens it.
    func start(_ box: Box, engine: @escaping () async throws -> String, open: @escaping () async throws -> Microphone) {
        guard !active, let draft = box.read() else { return }
        let mine = UUID()
        id = mine; self.box = box
        active = true; finishing = false; listening = false; trouble = nil
        before = draft; shown = draft; words = ""; language = nil; kept = []; levels = Self.still; seconds = 0; silence = 0
        Task {
            do {
                let sound = try await open()
                guard id == mine else { sound.stop(); return }
                microphone = sound
                watch(mine)
                let ready = Task { try await prepare(mine, engine) }
                for try await piece in sound.pieces {
                    guard id == mine else { return }
                    try hear(piece)
                }
                guard id == mine else { return }
                guard finishing else { throw SpeechProblem.failed }
                try await ready.value
                let text = try await dictation.finish(mine).trimmingCharacters(in: .whitespacesAndNewlines)
                guard id == mine else { return }
                if !text.isEmpty { words = text }
                if words.isEmpty { trouble = trouble ?? .nothing } else { show() }
                if id == mine { end() }
            } catch { failed(mine, error) }
        }
    }

    /// A microphone hands over something several times a second, in a silent room too. Once a call or another app has taken it, nothing comes.
    private func watch(_ mine: UUID) {
        heardLast = .now
        Task {
            while id == mine, !finishing {
                try? await Task.sleep(for: patience / 4)
                if id == mine, !finishing, .now - heardLast > patience { failed(mine, SpeechProblem.failed) }
            }
        }
    }

    private func prepare(_ mine: UUID, _ engine: () async throws -> String) async throws {
        do {
            let chosen = try await engine()
            guard id == mine else { return }
            guard ["auto", "browser"].contains(chosen) else { trouble = .engine; undo(); return }
            let answer = await dictation.listen(mine)
            guard id == mine else { dictation.cancel(mine); return }
            language = answer.languages.first
            guard answer.state == "listening" else { throw SpeechProblem(rawValue: answer.state) ?? .failed }
            listening = true
            let early = kept
            kept = []
            for piece in early where id == mine { try hear(piece, again: true) }
        } catch { failed(mine, error); throw error }
    }

    private func hear(_ piece: Data, again: Bool = false) throws {
        if !again {
            heardLast = .now
            levels.removeFirst()
            levels.append(finishing ? 0 : Self.loudness(piece))
            let length = Double(piece.count) / 32_000
            seconds += length; silence += length
        }
        guard listening else { kept.append(piece); return }
        let text = try dictation.append(piece, to: id)
        if text != words { words = text; silence = 0; show() }
        guard active, !finishing else { return }
        if seconds >= 300 { trouble = .limit; finish() } else if silence >= 60 { trouble = .quiet; finish() }
    }

    /// Puts the words in the draft, unless someone else has changed it meanwhile.
    private func show() {
        guard let box, box.read() == shown else { end(); return }
        shown = SpokenLanguages.join(before, words)
        box.write(shown)
    }

    /// ✓. The last words may still be on their way.
    func finish() {
        guard active, !finishing else { return }
        finishing = true
        quiet()
        let mine = id
        Task {
            try? await Task.sleep(for: .seconds(6))
            if id == mine, active { end() }
        }
    }

    /// ×.
    func cancel() { if active { undo() } }
    /// Someone types, or leaves the chat: the words stay.
    func keep() { if active { end() } }

    private func undo() {
        if let box, box.read() == shown { shown = before; box.write(before) }
        end()
    }

    private func end() {
        let mine = id
        id = UUID()
        active = false; finishing = false; box = nil; kept = []
        quiet()
        dictation.cancel(mine)
    }

    private func quiet() {
        microphone?.stop()
        microphone = nil
    }

    private func failed(_ mine: UUID, _ error: any Error) {
        guard id == mine, active else { return }
        if !words.isEmpty { trouble = .stopped; end(); return }
        trouble = if let none = error as? NoMicrophone { none.refused ? .microphone : .busy } else { .problem(error as? SpeechProblem ?? .failed, language: language) }
        undo()
    }

    /// In decibels, as the ear has it, and curved like the page's waveform.
    private static func loudness(_ piece: Data) -> Double {
        let strength = piece.withUnsafeBytes { bytes -> Double in
            let samples = bytes.bindMemory(to: Int16.self)
            guard !samples.isEmpty else { return 0 }
            return (samples.reduce(0.0) { $0 + pow(Double($1) / 32_768, 2) } / Double(samples.count)).squareRoot()
        }
        return pow(max(0, min(1, (20 * log10(strength + 1e-6) + 55) / 45)), 1.6)
    }
}
