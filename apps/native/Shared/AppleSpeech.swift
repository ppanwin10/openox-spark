import AVFAudio
import Foundation
import Speech

@available(macOS 26, iOS 26, *)
@MainActor
final class AppleSpeech {
    enum Failure: Error { case unavailable, invalid, busy, interrupted }

    private var active: Capture?
    private var expiry: Task<Void, Never>?

    private static func language(_ tag: String) async -> (status: String, locale: Locale?) {
        guard tag.count <= 32, SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: tag)) else { return ("unsupported", nil) }
        guard await SpeechTranscriber.installedLocales.contains(locale) else { return ("missing", nil) }
        return ("ready", locale)
    }

    static func status(_ tag: String) async -> String { await language(tag).status }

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

    func handle(_ body: [String: String]) async throws -> String {
        guard let action = body["action"] else { throw Failure.invalid }
        if action == "status", let tag = body["language"] { return await Self.status(tag) }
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
                guard let tag = body["language"], let locale = await Self.language(tag).locale else { throw Failure.unavailable }
                guard active === capture else { throw Failure.interrupted }
                try await capture.begin(locale)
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
        private var reader: Task<String, Error>?
        private var format: AVAudioFormat?
        private var preview = ""
        private var received = 0

        init(id: UUID) { self.id = id }

        func begin(_ locale: Locale) async throws {
            let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            self.analyzer = analyzer
            guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: false) else {
                throw Failure.unavailable
            }
            reader = Task { [weak self] in
                var final = ""
                for try await result in transcriber.results {
                    try Task.checkCancellation()
                    let words = String(result.text.characters)
                    self?.preview = final + words
                    if result.isFinal { final += words }
                }
                return final
            }
            try await analyzer.prepareToAnalyze(in: format)
            guard self.analyzer != nil else { throw Failure.interrupted }
            try await analyzer.start(inputSequence: input.stream)
            self.format = format
        }

        func append(_ data: Data) throws -> String {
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
            guard let analyzer, let reader, format != nil else { throw Failure.interrupted }
            format = nil
            input.continuation.finish()
            try await analyzer.finalizeAndFinishThroughEndOfInput()
            return try await reader.value
        }

        func cancel() {
            input.continuation.finish()
            reader?.cancel()
            if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
            analyzer = nil
        }
    }
}
