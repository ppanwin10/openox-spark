import AVFAudio
import CoreMedia
import Foundation
import Speech

@available(macOS 26, iOS 26, *)
@MainActor
final class AppleSpeech {
    enum Failure: Error { case unavailable, invalid, busy, interrupted }

    private var active: Capture?
    private var expiry: Task<Void, Never>?

    private static let mixedEnabled = ["OXLocalSpeech", "OXMixedSpeech"].allSatisfy {
        (Bundle.main.object(forInfoDictionaryKey: $0) as? String)?.uppercased() == "YES"
    }

    private static func languages(_ tag: String, mixed: Bool) async -> (status: String, locales: [Locale]) {
        guard !tag.isEmpty, tag.count <= 32, SpeechTranscriber.isAvailable else { return ("unsupported", []) }
        let requested = Locale(identifier: tag)
        let preferred = await SpeechTranscriber.supportedLocale(equivalentTo: requested)
        let installed = await SpeechTranscriber.installedLocales
        if mixed, mixedEnabled, ["en", "zh"].contains(requested.language.languageCode?.identifier),
           let mandarin = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "zh-CN")),
           installed.contains(mandarin) {
            let english = installed.filter { $0.language.languageCode?.identifier == "en" }
            if let choice = english.first(where: { $0 == preferred }) ?? english.first(where: { $0.identifier(.bcp47) == "en-US" })
                ?? english.sorted(by: { $0.identifier < $1.identifier }).first {
                return ("mixed", [choice, mandarin])
            }
        }
        guard let preferred else { return ("unsupported", []) }
        guard installed.contains(preferred) else { return ("missing", []) }
        return ("ready", [preferred])
    }

    static func status(_ tag: String, mixed: Bool = false) async -> String {
        await languages(tag, mixed: mixed).status
    }

    func cancel() {
        expiry?.cancel()
        expiry = nil
        active?.cancel()
        active = nil
    }

    func append(_ data: Data, to id: UUID) throws -> String {
        guard let active, active.id == id else { throw Failure.interrupted }
        return try active.append(data)
    }

    func listen(_ id: UUID, language: String, event: @escaping (WorkspaceConversation.Event) -> Void) async throws {
        guard active == nil else { throw Failure.busy }
        let plan = await Self.languages(language, mixed: false)
        try Task.checkCancellation()
        guard active == nil, plan.status == "ready", plan.locales.count == 1 else { throw Failure.unavailable }
        let capture = Capture(id: id)
        active = capture
        do {
            try await capture.begin(plan.locales, event: event)
            guard active === capture else { throw Failure.interrupted }
        } catch {
            if active === capture { cancel() }
            throw error
        }
    }

    func handle(_ body: [String: String]) async throws -> String {
        guard let action = body["action"] else { throw Failure.invalid }
        let mixed = body["mode"] == "mixed"
        if action == "status", let tag = body["language"] { return await Self.status(tag, mixed: mixed) }
        guard let key = body["id"], let id = UUID(uuidString: key) else { throw Failure.invalid }
        if action == "cancel" {
            if active?.id == id { cancel() }
            return ""
        }
        if action == "start" {
            guard active == nil else { throw Failure.busy }
            active = Capture(id: id)
            expiry = Task { [weak self] in
                try? await Task.sleep(for: .seconds(330))
                if !Task.isCancelled { self?.cancel() }
            }
        }
        guard let capture = active, capture.id == id else { throw Failure.interrupted }
        do {
            switch action {
            case "start":
                guard let tag = body["language"] else { throw Failure.invalid }
                let plan = await Self.languages(tag, mixed: mixed)
                guard plan.status == (mixed ? "mixed" : "ready") else { throw Failure.unavailable }
                guard active === capture else { throw Failure.interrupted }
                try await capture.begin(plan.locales)
                guard active === capture else { throw Failure.interrupted }
                return ""
            case "audio":
                guard let encoded = body["audio"], encoded.utf8.count <= 5464, let data = Data(base64Encoded: encoded) else { throw Failure.invalid }
                return try capture.append(data)
            case "finish":
                let text = try await capture.finish()
                guard active === capture else { throw Failure.interrupted }
                expiry?.cancel()
                expiry = nil
                active = nil
                return text
            default: throw Failure.invalid
            }
        } catch {
            if active === capture { cancel() }
            throw error
        }
    }

    @MainActor
    private final class Capture {
        let id: UUID
        private let input = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(16))
        private var analyzer: SpeechAnalyzer?
        private var readers: [Task<Void, Error>] = []
        private var failed = false
        private var single = ""
        private var tracks = [SpeechTrack(), SpeechTrack()]
        private var format: AVAudioFormat?
        private var preview = ""
        private var received = 0

        init(id: UUID) { self.id = id }

        private static func confidence(_ text: AttributedString, in range: CMTimeRange, after lastEnd: CMTime) -> Double {
            guard range.start.isNumeric, range.end.isNumeric, range.start >= lastEnd, range.end > range.start else { return 0 }
            var end = range.start
            var lowest: Double?
            for run in text.runs where text[run.range].characters.contains(where: { !$0.isWhitespace && !$0.isPunctuation }) {
                guard let time = run.audioTimeRange, time.start.isNumeric, time.end.isNumeric, time.start >= end,
                      time.end > time.start, time.end <= range.end,
                      let score = run.transcriptionConfidence, (0...1).contains(score) else { return 0 }
                lowest = min(lowest ?? 1, score)
                end = time.end
            }
            return lowest ?? 0
        }

        func begin(_ locales: [Locale], event: ((WorkspaceConversation.Event) -> Void)? = nil) async throws {
            let mixed = locales.count == 2
            let modules = locales.map { locale in
                mixed || event != nil
                    ? SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults],
                                        attributeOptions: [.audioTimeRange, .transcriptionConfidence])
                    : SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            }
            let detector = event.map { _ in SpeechDetector(detectionOptions: .init(sensitivityLevel: .medium), reportResults: true) }
            var inputs: [any SpeechModule] = modules
            if let detector { inputs.append(detector) }
            let analyzer = SpeechAnalyzer(modules: inputs)
            self.analyzer = analyzer
            guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false) else {
                throw Failure.unavailable
            }
            readers = modules.enumerated().map { index, module in
                Task { [weak self] in
                    var certainty = 1.0
                    var lastEnd = CMTime.zero
                    do {
                        for try await result in module.results {
                            try Task.checkCancellation()
                            guard let self else { return }
                            if mixed {
                                try self.tracks[index].update(result.text, range: result.range, final: result.isFinal)
                                self.preview = SpeechTrack.resolve(self.tracks[0].recent, self.tracks[1].recent)
                            } else {
                                self.preview = self.single + String(result.text.characters)
                                if result.isFinal { self.single = self.preview }
                                if let event {
                                    if result.isFinal {
                                        certainty = min(certainty, Self.confidence(result.text, in: result.range, after: lastEnd))
                                        lastEnd = result.range.end
                                    }
                                    event(.words(self.preview, final: result.isFinal, confidence: certainty))
                                }
                            }
                        }
                        if !Task.isCancelled { event?(.interrupted) }
                    } catch {
                        self?.failed = true
                        if !Task.isCancelled { event?(.interrupted) }
                        throw error
                    }
                }
            }
            if let detector, let event {
                readers.append(Task {
                    var speaking = false
                    do {
                        for try await result in detector.results {
                            try Task.checkCancellation()
                            guard speaking != result.speechDetected else { continue }
                            speaking = result.speechDetected
                            event(speaking ? .began : .ended)
                        }
                        if !Task.isCancelled { event(.interrupted) }
                    } catch {
                        if !Task.isCancelled { event(.interrupted) }
                        throw error
                    }
                })
            }
            try await analyzer.prepareToAnalyze(in: format)
            guard self.analyzer != nil else { throw Failure.interrupted }
            try await analyzer.start(inputSequence: input.stream)
            self.format = format
        }

        func append(_ data: Data) throws -> String {
            guard !failed else { throw Failure.interrupted }
            guard let format, (2...4096).contains(data.count), data.count.isMultiple(of: 2), received + data.count <= 301 * 32000,
                  let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
                  let samples = buffer.int16ChannelData?.pointee else { throw Failure.invalid }
            buffer.frameLength = buffer.frameCapacity
            data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
            received += data.count
            guard case .enqueued = input.continuation.yield(AnalyzerInput(buffer: buffer)) else { throw Failure.interrupted }
            return preview
        }

        func finish() async throws -> String {
            guard let analyzer, !readers.isEmpty, format != nil else { throw Failure.interrupted }
            format = nil
            input.continuation.finish()
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            for reader in readers { try await reader.value }
            return readers.count == 1 ? single : SpeechTrack.resolve(tracks[0].confirmed, tracks[1].confirmed)
        }

        func cancel() {
            input.continuation.finish()
            for reader in readers { reader.cancel() }
            if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
            analyzer = nil
        }
    }

    private struct SpeechTrack {
        struct Word {
            var text: String
            let start, end, confidence: Double
            var duration: Double { end - start }

            func precedes(_ other: Word) -> Bool {
                let overlap = end - other.start
                return (overlap * 1_000).rounded() <= 60 && overlap < min(duration, other.duration) / 2
            }
        }

        private static let previewLimit = 48
        private(set) var confirmed: [Word] = []
        private var interim: [Word] = []
        var recent: [Word] { confirmed.suffix(Self.previewLimit - interim.count) + interim }

        mutating func update(_ text: AttributedString, range: CMTimeRange, final: Bool) throws {
            var words: [Word] = []
            var prefix = ""
            for run in text.runs {
                let raw = String(text[run.range].characters)
                guard let time = run.audioTimeRange, time.duration.seconds > 0 else {
                    if raw.allSatisfy({ $0.isPunctuation || $0.isWhitespace }) {
                        if words.isEmpty { prefix += raw } else { words[words.count - 1].text += raw }
                        continue
                    }
                    guard range.start.seconds.isFinite, range.start.seconds >= 0, range.end.seconds.isFinite, range.duration.seconds > 0 else {
                        if final { throw AppleSpeech.Failure.invalid }
                        return
                    }
                    words = [Word(text: String(text.characters), start: range.start.seconds, end: range.end.seconds, confidence: 0)]
                    break
                }
                let start = time.start.seconds, end = time.end.seconds
                let confidence = run.transcriptionConfidence ?? 0
                guard start.isFinite, end.isFinite, start >= 0, (0...1).contains(confidence) else { throw AppleSpeech.Failure.invalid }
                words.append(Word(text: prefix + raw, start: start, end: end, confidence: confidence))
                prefix = ""
            }
            if final {
                confirmed.append(contentsOf: words)
                interim.removeAll()
            } else { interim = Array(words.suffix(Self.previewLimit)) }
        }

        static func resolve(_ english: [Word], _ mandarin: [Word]) -> String {
            var left = english[...], right = mandarin[...], result = ""
            var previousEnglish: Bool?
            func append(_ span: ArraySlice<Word>, isEnglish: Bool) {
                let text = span.map(\.text).joined()
                if let previousEnglish, previousEnglish != isEnglish {
                    let next = text.drop(while: \.isWhitespace)
                    if let first = next.first, !first.isPunctuation, let last = result.last, !last.isWhitespace {
                        result += " "
                    }
                    result.append(contentsOf: next)
                } else { result += text }
                previousEnglish = isEnglish
            }
            func score(_ words: ArraySlice<Word>) -> Double {
                words.reduce(0) { $0 + $1.confidence * $1.duration }
            }
            while let a = left.first, let b = right.first {
                if a.precedes(b) { append(left.prefix(1), isEnglish: true); left.removeFirst(); continue }
                if b.precedes(a) { append(right.prefix(1), isEnglish: false); right.removeFirst(); continue }
                var i = left.startIndex + 1, j = right.startIndex + 1
                while true {
                    if i < left.endIndex, !right[j - 1].precedes(left[i]) { i += 1 }
                    else if j < right.endIndex, !left[i - 1].precedes(right[j]) { j += 1 }
                    else { break }
                }
                let first = left[..<i], second = right[..<j]
                let difference = score(first) - score(second)
                let useEnglish = difference == 0 ? previousEnglish ?? true : difference > 0
                append(useEnglish ? first : second, isEnglish: useEnglish)
                left = left[i...]
                right = right[j...]
            }
            if !left.isEmpty { append(left, isEnglish: true) }
            if !right.isEmpty { append(right, isEnglish: false) }
            return result.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }
}
