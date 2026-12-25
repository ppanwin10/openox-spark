import AVFoundation
import Foundation
import WebKit
#if os(macOS)
import AppKit
#endif

@available(macOS 26, iOS 26, *)
@MainActor
final class WorkspaceCallAudio: WorkspaceConversation.Audio {
    private let language: String
    private let speech = AppleSpeech()
    private let speaker = AVSpeechSynthesizer()
    private var microphone: WorkspaceMicrophone?
    private var recording: Task<Void, Never>?
    private var voice: AVSpeechSynthesisVoice?
    private var interrupted: (() -> Void)?

    init(language: String) { self.language = language }

    var playing: Bool { speaker.isSpeaking }

    private static func installedVoice(_ language: String) -> AVSpeechSynthesisVoice? {
        let code = Locale(identifier: language).language.languageCode
        guard code != nil else { return nil }
        let voices = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.identifier.hasPrefix("com.apple.") && $0.voiceTraits.isEmpty && Locale(identifier: $0.language).language.languageCode == code
        }
        return voices.first { $0.language == language } ?? voices.first
    }

    private static var foreground: Bool {
        #if os(macOS)
        guard NSApplication.shared.isActive, !ComputerBridge.screenLocked() else { return false }
        #endif
        return AppModel.shared.webView?.microphoneCaptureState != .active
    }

    static func available(_ language: String) -> Bool {
        WorkspaceRecognition.liveTalk && foreground && WorkspaceMicrophone.available &&
            AVCaptureDevice.authorizationStatus(for: .audio) == .authorized && installedVoice(language) != nil
    }

    func listen(_ receive: @escaping (WorkspaceConversation.Event) -> Void) async throws {
        guard microphone == nil, Self.available(language), let installed = Self.installedVoice(language) else {
            throw AppleSpeech.Failure.unavailable
        }
        let capture = UUID()
        try await speech.listen(capture, language: language, event: receive)
        try Task.checkCancellation()
        guard Self.available(language) else { throw AppleSpeech.Failure.unavailable }
        let input = WorkspaceMicrophone()
        microphone = input
        voice = installed
        interrupted = { receive(.interrupted) }
        let chunks = try input.start(duplex: true)
        guard input.duplexActive else { throw AppleSpeech.Failure.unavailable }
        recording = Task { [weak self] in
            do {
                for try await data in chunks {
                    try Task.checkCancellation()
                    guard let self, self.microphone === input else { return }
                    guard input.duplexActive, AppModel.shared.webView?.microphoneCaptureState != .active else {
                        throw AppleSpeech.Failure.interrupted
                    }
                    _ = try self.speech.append(data, to: capture)
                }
                if !Task.isCancelled { receive(.interrupted) }
            } catch {
                if !Task.isCancelled { receive(.interrupted) }
            }
        }
    }

    func speak(_ text: String) {
        guard let voice, Self.foreground, microphone?.duplexActive == true else { interrupted?(); return }
        interrupt()
        let line = AVSpeechUtterance(string: text)
        line.voice = voice
        speaker.speak(line)
    }

    func interrupt() {
        speaker.stopSpeaking(at: .immediate)
    }

    func stop() {
        interrupted = nil
        interrupt()
        recording?.cancel()
        recording = nil
        microphone?.stop()
        microphone = nil
        speech.cancel()
        voice = nil
    }
}
