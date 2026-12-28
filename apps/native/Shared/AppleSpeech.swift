import AVFAudio
import CoreMedia
import Foundation
import OSLog
import Speech

@available(macOS 26, iOS 26, *)
@MainActor
final class AppleSpeech {
    enum Failure: Error { case unavailable, invalid, busy, interrupted }

    /// What pages from before decision 0301 and the hands-free call start.
    private var active: Capture?
    private var expiry: Task<Void, Never>?
    var busy: Bool { active != nil }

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
                try await capture.begin(plan.locales, leansFirst: Locale(identifier: tag).language.languageCode?.identifier != "zh")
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

    /// On this device: both languages if one of Apple's models has them, else the first alone. Nil when neither can start.
    static func capture(_ first: String, _ second: String?) async -> (any SpokenCapture, [String])? {
        for tags in (second.map { [[first, $0]] } ?? []) + [[first]] {
            for model in [Model.speech, .dictation] {
                let installed = await model.installed
                let locales = tags.compactMap { tag in installed.first { $0.identifier(.bcp47) == tag } }
                guard locales.count == tags.count else { continue }
                let capture = Capture(id: UUID())
                do {
                    try await capture.begin(locales, model: model)
                    return (capture, tags)
                } catch {
                    Log.workspace.warning("on-device speech did not start code=\((error as NSError).code)")
                    capture.cancel()
                }
            }
        }
        return nil
    }

    /// The newer model writes better sentences; the dictation model is on more devices and knows more languages.
    enum Model {
        case speech, dictation
        var installed: [Locale] {
            get async {
                switch self {
                case .speech: SpeechTranscriber.isAvailable ? await SpeechTranscriber.installedLocales : []
                case .dictation: await DictationTranscriber.installedLocales
                }
            }
        }
    }

    @MainActor
    private final class Capture: SpokenCapture {
        let id: UUID
        // What is said before the recognizer is ready comes all at once.
        private let input = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(256))
        private var analyzer: SpeechAnalyzer?
        private var readers: [Task<Void, Error>] = []
        private var failed = false
        private var mixed = false
        private var single = ""
        private var pair = SpokenPair(leansFirst: true)
        private var ready = false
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

        func begin(_ locales: [Locale], model: Model = .speech, leansFirst: Bool = true, event: ((WorkspaceConversation.Event) -> Void)? = nil) async throws {
            mixed = locales.count == 2
            pair = SpokenPair(leansFirst: leansFirst)
            var inputs: [any SpeechModule] = []
            var follow: [() -> Task<Void, any Error>] = []
            for (index, locale) in locales.enumerated() {
                switch model {
                case .speech:
                    let module = mixed || event != nil
                        ? SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults],
                                            attributeOptions: [.audioTimeRange, .transcriptionConfidence])
                        : SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
                    inputs.append(module)
                    follow.append { self.follow(module.results, first: index == 0, event: event) { ($0.text, $0.range, $0.isFinal) } }
                case .dictation:
                    let module = DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [.volatileResults],
                                                      attributeOptions: mixed ? [.audioTimeRange, .transcriptionConfidence] : [])
                    inputs.append(module)
                    follow.append { self.follow(module.results, first: index == 0, event: event) { ($0.text, $0.range, $0.isFinal) } }
                }
            }
            let detector = event.map { _ in SpeechDetector(detectionOptions: .init(sensitivityLevel: .medium), reportResults: true) }
            if let detector { inputs.append(detector) }
            let analyzer = SpeechAnalyzer(modules: inputs)
            self.analyzer = analyzer
            guard let format = SpeechSound.format else { throw Failure.unavailable }
            readers = follow.map { $0() }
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
            ready = true
        }

        private func follow<Results: AsyncSequence>(_ results: Results, first: Bool, event: ((WorkspaceConversation.Event) -> Void)?,
                                                    read: @escaping (Results.Element) -> (text: AttributedString, range: CMTimeRange, final: Bool)) -> Task<Void, any Error> {
            Task { [weak self] in
                var certainty = 1.0
                var lastEnd = CMTime.zero
                do {
                    for try await result in results {
                        try Task.checkCancellation()
                        guard let self else { return }
                        let (text, range, final) = read(result)
                        if self.mixed {
                            if let words = try Self.words(text, range: range, final: final) { self.pair.hear(words, final: final, first: first) }
                            self.preview = self.pair.text
                            continue
                        }
                        self.preview = SpokenLanguages.join(self.single, String(text.characters))
                        if final { self.single = self.preview }
                        guard let event else { continue }
                        if final {
                            certainty = min(certainty, Self.confidence(text, in: range, after: lastEnd))
                            lastEnd = range.end
                        }
                        event(.words(self.preview, final: final, confidence: certainty))
                    }
                    if !Task.isCancelled { event?(.interrupted) }
                } catch {
                    self?.failed = true
                    if !Task.isCancelled { event?(.interrupted) }
                    throw error
                }
            }
        }

        /// The words with their times. While they may still change they come as one, without a time for each and without a confidence. Nil: nothing that can be placed.
        private static func words(_ text: AttributedString, range: CMTimeRange, final: Bool) throws -> [SpokenPair.Word]? {
            var words: [SpokenPair.Word] = []
            var prefix = ""
            for run in text.runs {
                let raw = String(text[run.range].characters)
                guard let time = run.audioTimeRange, time.duration.seconds > 0 else {
                    if raw.allSatisfy({ $0.isPunctuation || $0.isWhitespace }) {
                        if words.isEmpty { prefix += raw } else { words[words.count - 1].text += raw }
                        continue
                    }
                    guard range.start.seconds.isFinite, range.start.seconds >= 0, range.end.seconds.isFinite, range.duration.seconds > 0 else {
                        if final { throw Failure.invalid }
                        return nil
                    }
                    return [.init(text: String(text.characters), start: range.start.seconds, end: range.end.seconds, confidence: final ? 0 : nil)]
                }
                let start = time.start.seconds, end = time.end.seconds, confidence = run.transcriptionConfidence ?? 0
                guard start.isFinite, end.isFinite, start >= 0, (0...1).contains(confidence) else { throw Failure.invalid }
                words.append(.init(text: prefix + raw, start: start, end: end, confidence: final ? confidence : nil))
                prefix = ""
            }
            return words
        }

        func append(_ data: Data) throws -> String {
            guard !failed else { throw Failure.interrupted }
            guard ready, data.count <= 4096, received + data.count <= 301 * 32000, let buffer = SpeechSound.buffer(data) else { throw Failure.invalid }
            received += data.count
            guard case .enqueued = input.continuation.yield(AnalyzerInput(buffer: buffer)) else { throw Failure.interrupted }
            return preview
        }

        func finish() async throws -> String {
            guard let analyzer, !readers.isEmpty, ready else { throw Failure.interrupted }
            ready = false
            input.continuation.finish()
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            for reader in readers { try await reader.value }
            return mixed ? pair.text : single
        }

        func cancel() {
            input.continuation.finish()
            for reader in readers { reader.cancel() }
            if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
            analyzer = nil
        }
    }
}

/// Sound as the recognizers take it: 16-bit at 16 kHz.
enum SpeechSound {
    static let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false)

    static func buffer(_ data: Data) -> AVAudioPCMBuffer? {
        guard data.count >= 2, data.count.isMultiple(of: 2), let format, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(data.count / 2)),
              let samples = buffer.int16ChannelData?.pointee else { return nil }
        buffer.frameLength = buffer.frameCapacity
        data.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples, count: data.count))
        return buffer
    }
}

/// Decision 0301: one go of the recognizer behind the keyboard's own dictation. It knows every language Apple has and may use Apple's computers.
private final class OnlineTurn: SpeechTurn {
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private var task: SFSpeechRecognitionTask?

    init(_ recognizer: SFSpeechRecognizer, heard: @escaping LongSpeech.Heard, failed: @escaping LongSpeech.Failed) {
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        request.taskHint = .dictation
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        // It answers on the main queue unless told otherwise.
        task = recognizer.recognitionTask(with: request) { result, error in
            MainActor.assumeIsolated {
                if let result { heard(result.bestTranscription.formattedString, result.speechRecognitionMetadata != nil, result.isFinal) }
                if let error = error as NSError? {
                    Log.workspace.info("speech recognizer ended domain=\(error.domain, privacy: .public) code=\(error.code)")
                    failed(Self.why(error, recognizer))
                }
            }
        }
    }

    /// Most errors only mean that it has stopped: nobody spoke for a while, or it had enough.
    private static func why(_ error: NSError, _ recognizer: SFSpeechRecognizer) -> SpeechProblem? {
        if error.domain == "kLSRErrorDomain", error.code == 201 { return .off }
        if error.domain == NSURLErrorDomain || !recognizer.isAvailable && !recognizer.supportsOnDeviceRecognition { return .offline }
        return nil
    }

    func hear(_ piece: Data) { if let buffer = SpeechSound.buffer(piece) { request.append(buffer) } }
    func end() { request.endAudio() }
    func cancel() { task?.cancel() }
}

extension SpeechEngines {
    private static let recognized = SFSpeechRecognizer.supportedLocales().map { $0.identifier(.bcp47) }.filter { !$0.hasSuffix("-translit") }

    static let apple = SpeechEngines(supported: {
        var known = Set(recognized)
        if #available(macOS 26, iOS 26, *) { for model in [AppleSpeech.Model.speech, .dictation] { known.formUnion(await model.installed.map { $0.identifier(.bcp47) }) } }
        return known.sorted()
    }, installed: { tag in
        guard #available(macOS 26, iOS 26, *) else { return SFSpeechRecognizer(locale: Locale(identifier: tag))?.supportsOnDeviceRecognition == true }
        for model in [AppleSpeech.Model.speech, .dictation] where await model.installed.contains(where: { $0.identifier(.bcp47) == tag }) { return true }
        return false
    }, device: { first, second in
        guard #available(macOS 26, iOS 26, *) else { return nil }
        return await AppleSpeech.capture(first, second)
    }, permission: {
        var status = SFSpeechRecognizer.authorizationStatus()
        if status == .notDetermined { status = await ask() }
        return switch status {
        case .authorized: nil
        case .restricted: .restricted
        default: .denied
        }
    }, online: { tag in
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: tag)) else { return .failure(.unsupported) }
        guard recognizer.supportsOnDeviceRecognition || recognizer.isAvailable else { return .failure(.offline) }
        return .success(LongSpeech(limit: recognizer.supportsOnDeviceRecognition ? nil : 60) { heard, failed in OnlineTurn(recognizer, heard: heard, failed: failed) })
    })

    /// The answer comes on a queue of its own.
    nonisolated private static func ask() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { done in SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) } }
    }
}
