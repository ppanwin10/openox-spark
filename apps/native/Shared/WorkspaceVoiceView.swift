import AVFoundation
import OSLog
import SwiftUI
import WebKit
import os

enum WorkspaceVoiceMode: String, Identifiable {
    case dictation, talk
    var id: String { rawValue }
    var title: String { self == .talk ? String(localized: "Talk") : String(localized: "Speech to text") }
}

struct WorkspaceVoiceView: View {
    let mode: WorkspaceVoiceMode
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack {
                Text(mode.title).font(.title2.weight(.semibold))
                Spacer()
                WorkspaceAction(title: String(localized: "Cancel"), icon: "xmark", id: "voice-cancel") { dismiss() }
            }
            Text(verbatim: session.title).font(.headline)
            if #available(macOS 26, iOS 26, *), session.index?.localSpeech == true,
               (Bundle.main.object(forInfoDictionaryKey: "OXLocalSpeech") as? String)?.uppercased() == "YES" {
                LocalVoiceReview(mode: mode, session: session)
            } else {
                Text(String(localized: "Use Voice in the full workspace for this chat."))
                Button(String(localized: "Open full workspace")) { dismiss(); session.openFull(session.fullPath) }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-full")
            }
        }
        .padding(24)
        #if os(macOS)
        .frame(width: 420)
        #else
        .presentationDetents([.medium, .large])
        #endif
    }
}

@available(macOS 26, iOS 26, *)
private struct LocalVoiceReview: View {
    enum Stage { case checking, ready, starting, listening, finishing, review, sending, unknown, unavailable }
    let mode: WorkspaceVoiceMode
    let session: WorkspaceSession
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var stage = Stage.checking
    @State private var speech = AppleSpeech()
    @State private var microphone: WorkspaceMicrophone?
    @State private var recording: Task<Void, Never>?
    @State private var timeout: Task<Void, Never>?
    @State private var words = ""
    @State private var target: Int?
    @State private var model: WorkspaceClient.Model?
    @State private var problem: String?
    @State private var request = UUID()
    private let language = Locale.current.identifier(.bcp47)

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let problem { Text(verbatim: problem).font(.callout) }
            switch stage {
            case .checking, .starting, .finishing, .sending:
                ProgressView().frame(maxWidth: .infinity)
            case .ready:
                Text(mode == .talk ? String(localized: "Recognize on this device, review the words, then send. Your draft stays separate.") :
                        String(localized: "Recognize on this device and add the words to your draft. Nothing is sent."))
                Button(String(localized: "Start")) {
                    stage = .starting
                    recording = Task { await listen() }
                }.buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-start")
            case .listening:
                Label(String(localized: "Listening on this device…"), systemImage: "waveform")
                Text(verbatim: words).lineLimit(4).accessibilityIdentifier("workspace.voice-partial")
                Button(String(localized: "Finish")) { finish() }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-finish")
            case .review:
                TextField(String(localized: "Review your words"), text: $words, axis: .vertical)
                    .lineLimit(2...6).textFieldStyle(.roundedBorder).accessibilityIdentifier("workspace.voice-review")
                Button(mode == .talk ? String(localized: "Send") : String(localized: "Insert")) { Task { await apply() } }
                    .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || words.count > 4000)
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-apply")
            case .unknown:
                Text(verbatim: words).textSelection(.enabled)
                Button(String(localized: "Check delivery")) { Task { await checkDelivery() } }
                    .accessibilityIdentifier("workspace.voice-receipt")
            case .unavailable:
                Button(String(localized: "Open full workspace")) { dismiss(); session.openFull(session.fullPath) }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-full")
                Button(String(localized: "Voice settings")) { dismiss(); session.openFull("settings/voiceinput") }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.voice-setup")
            }
        }
        .task {
            do {
                if mode == .talk && (!session.routeReady || session.chat?.busy == true || session.chat?.needsAttention == true) {
                    problem = String(localized: "Use Voice in the full workspace for this chat.")
                    stage = .unavailable
                    return
                }
                guard try await eligible() else { throw AppleSpeech.Failure.unavailable }
                stage = .ready
            } catch { unavailable(error) }
        }
        .onDisappear { cancel() }
        .onChange(of: phase) { _, value in
            if value != .active && [.starting, .listening, .finishing].contains(stage) {
                cancel()
                unavailable(AppleSpeech.Failure.interrupted)
            }
        }
        .interactiveDismissDisabled(stage == .sending)
    }

    private func eligible() async throws -> Bool {
        guard let client = session.client, try await client.voiceEngine(in: session.chatID) == "auto" else { return false }
        return await AppleSpeech.status(language) == "ready"
    }

    private func unavailable(_ error: any Error) {
        problem = error is AppleSpeech.Failure ? String(localized: "Local recognition is unavailable or was interrupted. No audio was sent.") : error.localizedDescription
        stage = .unavailable
    }

    private func cancel() {
        timeout?.cancel()
        recording?.cancel()
        microphone?.stop()
        microphone = nil
        speech.cancel()
    }

    private func finish() {
        guard stage == .listening else { return }
        stage = .finishing
        timeout?.cancel()
        microphone?.stop()
    }

    private func listen() async {
        do {
            guard try await eligible(), phase == .active, AppModel.shared.webView?.microphoneCaptureState != .active else { throw AppleSpeech.Failure.unavailable }
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw WorkspaceMicrophone.Failure.permission }
            try Task.checkCancellation()
            model = session.route
            target = mode == .talk ? try await session.prepareTalk() : session.chatID
            let capture = UUID()
            _ = try await speech.handle(["action": "start", "id": capture.uuidString, "language": language])
            try Task.checkCancellation()
            guard phase == .active, AppModel.shared.preview === session, session.chatID == target else { throw AppleSpeech.Failure.interrupted }
            let mic = WorkspaceMicrophone()
            microphone = mic
            let chunks = try mic.start()
            stage = .listening
            timeout = Task {
                try? await Task.sleep(for: .seconds(60))
                if !Task.isCancelled { finish() }
            }
            for try await chunk in chunks {
                try Task.checkCancellation()
                words = try speech.append(chunk, to: capture)
            }
            try Task.checkCancellation()
            guard stage == .finishing else { throw AppleSpeech.Failure.interrupted }
            words = try await speech.handle(["action": "finish", "id": capture.uuidString])
            guard !Task.isCancelled else { return }
            stage = .review
        } catch {
            if !Task.isCancelled { cancel(); unavailable(error) }
        }
    }

    private func apply() async {
        guard stage == .review else { return }
        stage = .sending
        let text = words.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            guard !text.isEmpty, text.count <= 4000, session.chatID == target, session.route == model,
                  try await eligible(), phase == .active, AppModel.shared.preview === session else { throw WorkspaceClient.Issue.route }
            if mode == .dictation {
                guard session.delivery == nil, !session.sending else { throw WorkspaceClient.Issue.replaced }
                session.text += (session.text.isEmpty || session.text.last?.isWhitespace == true ? "" : " ") + text
            } else {
                guard let model, let target else { throw WorkspaceClient.Issue.route }
                try await session.sendTalk(text, id: target, model: model, request: request)
            }
            dismiss()
        } catch {
            problem = error.localizedDescription
            let status = (error as? ComputerAPI.Failure)?.status
            stage = mode == .talk && (status == 0 || status == 408 || (status ?? 0) >= 500 || error is DecodingError ||
                (error as? WorkspaceClient.Issue) == .unconfirmed) ? .unknown : .review
        }
    }

    private func checkDelivery() async {
        guard let client = session.client, let target, session.chatID == target else { return }
        do { try await client.receipt(for: request, in: target); dismiss() }
        catch { problem = error.localizedDescription }
    }
}

private final class WorkspaceMicrophone {
    enum Failure: LocalizedError {
        case permission, unavailable
        var errorDescription: String? {
            self == .permission ? String(localized: "Allow microphone access to use voice input.") : String(localized: "The microphone is unavailable.")
        }
    }

    private let engine = AVAudioEngine()
    private let frames = AsyncThrowingStream<Data, any Error>.makeStream(bufferingPolicy: .bufferingOldest(16))
    private var installed = false
    #if os(iOS)
    private var original: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    #endif

    func start() throws -> AsyncThrowingStream<Data, any Error> {
        #if os(iOS)
        let audio = AVAudioSession.sharedInstance()
        original = (audio.category, audio.mode, audio.categoryOptions)
        try audio.setCategory(.record, mode: .measurement)
        try audio.setActive(true)
        #endif
        let input = engine.inputNode
        let source = input.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
              let convert = AVAudioConverter(from: source, to: target) else { throw Failure.unavailable }
        input.installTap(onBus: 0, bufferSize: 1024, format: source, block: Self.convert(convert, target: target, into: frames.continuation))
        installed = true
        try engine.start()
        return frames.stream
    }

    nonisolated private static func convert(_ converter: AVAudioConverter, target: AVAudioFormat,
                                           into output: AsyncThrowingStream<Data, any Error>.Continuation) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let count = ceil(Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate) + 32
            guard let samples = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(count)) else {
                output.finish(throwing: Failure.unavailable); return
            }
            let input = OSAllocatedUnfairLock(uncheckedState: Optional(buffer))
            var error: NSError?
            let result = converter.convert(to: samples, error: &error) { _, status in
                input.withLockUnchecked { pending in
                    status.pointee = pending == nil ? .noDataNow : .haveData
                    defer { pending = nil }
                    return pending
                }
            }
            if let error { output.finish(throwing: error); return }
            guard result != .error, let values = samples.int16ChannelData?.pointee else { output.finish(throwing: Failure.unavailable); return }
            let length = Int(samples.frameLength)
            for offset in stride(from: 0, to: length, by: 2048) {
                let data = Data(bytes: values.advanced(by: offset), count: 2 * min(2048, length - offset))
                guard case .enqueued = output.yield(data) else { output.finish(throwing: Failure.unavailable); return }
            }
        }
    }

    func stop() {
        if installed {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            installed = false
        }
        frames.continuation.finish()
        #if os(iOS)
        if let original {
            self.original = nil
            let audio = AVAudioSession.sharedInstance()
            do { try audio.setActive(false, options: .notifyOthersOnDeactivation) }
            catch { Log.workspace.error("Unable to deactivate the voice input audio session") }
            do { try audio.setCategory(original.0, mode: original.1, options: original.2) }
            catch { Log.workspace.error("Unable to restore the previous audio mode") }
        }
        #endif
    }
}
