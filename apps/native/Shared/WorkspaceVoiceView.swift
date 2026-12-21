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

enum WorkspaceRecognition {
    static var language: String { Locale.current.identifier(.bcp47) }
    static var name: String { Locale.current.localizedString(forIdentifier: language) ?? language }
    static var enabled: Bool {
        guard #available(macOS 26, iOS 26, *) else { return false }
        return (Bundle.main.object(forInfoDictionaryKey: "OXLocalSpeech") as? String)?.uppercased() == "YES"
    }

    static var mixedMessage: String { String(localized: "You can mix Mandarin and English. Audio stays on this device.") }

    static func check() async -> (problem: String?, mixed: Bool) {
        guard #available(macOS 26, iOS 26, *), enabled else {
            return (String(localized: "Use the full workspace for recognition on this Host."), false)
        }
        switch await AppleSpeech.status(language, mixed: true) {
        case "ready": return (nil, false)
        case "mixed": return (nil, true)
        case "missing": return (String(localized: "Speech recognition for \(name) isn’t installed on this device."), false)
        default: return (String(localized: "On-device speech recognition isn’t available for \(name) here."), false)
        }
    }
}

struct WorkspaceVoiceView: View {
    struct Watch {
        let target: WorkspaceScreenClient.WatchTalk
        let current: () -> Bool
        let point: ((String) async throws -> Void)?
    }

    let mode: WorkspaceVoiceMode
    let session: WorkspaceSession
    var watch: Watch? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var submitting = false
    @State private var confirmed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack {
                Text(mode.title).font(.title2.weight(.semibold))
                Spacer()
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "voice-cancel") { dismiss() }
                    .disabled(submitting)
            }
            ScrollView { details }.scrollBounceBehavior(.basedOnSize)
        }
        .padding(24)
        .background(Color.workspaceBackground)
        .interactiveDismissDisabled(submitting)
        #if os(macOS)
        .frame(width: 420, height: 412)
        #else
        .presentationDetents(textSize.isAccessibilitySize ? [.large] : [.height(424), .large])
        .presentationBackground(Color.workspaceBackground)
        #endif
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: watch?.target.title ?? session.title).font(.headline)
                    .accessibilityIdentifier("workspace.voice-chat")
                Text(verbatim: session.host.name).font(.callout).foregroundStyle(Theme.secondaryText)
            }
            if let watch, !confirmed, session.page != nil || session.chatID != watch.target.chat {
                if watch.current() {
                    Text(String(localized: "Talk to this task without taking control. You’ll review your words before sending."))
                    VoiceAction(title: String(localized: "Use this task"), id: "use-task") {
                        if watch.current() { confirmed = true }
                    }
                    Button(role: .cancel) { dismiss() } label: {
                        Text(String(localized: "Cancel")).frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.voice-decline-task")
                } else {
                    Text(String(localized: "The destination changed. Close Talk and open it again to review the current task."))
                }
            } else if #available(macOS 26, iOS 26, *), session.index?.localSpeech == true, WorkspaceRecognition.enabled {
                LocalVoiceReview(mode: mode, session: session, watch: watch, submitting: $submitting)
            } else if watch != nil {
                Text(String(localized: "Use the full workspace for recognition on this Host."))
            } else {
                Text(String(localized: "Use Voice in the full workspace for this chat."))
                VoiceAction(title: String(localized: "Open full workspace"), id: "full") { dismiss(); session.openFull(session.fullPath) }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct VoiceAction: View {
    let title, id: String
    var icon: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if let icon { Label(title, systemImage: icon) }
                else { Text(verbatim: title) }
            }
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, 8)
        }
        .buttonStyle(PillButtonStyle(kind: .secondary))
        .accessibilityIdentifier("workspace.voice-\(id)")
    }
}

@available(macOS 26, iOS 26, *)
private struct LocalVoiceReview: View {
    enum Stage { case checking, ready, starting, listening, finishing, review, sending, waiting, read, unknown, unsent, unavailable }
    let mode: WorkspaceVoiceMode
    let session: WorkspaceSession
    let watch: WorkspaceVoiceView.Watch?
    @Binding var submitting: Bool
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
    @State private var destination: WorkspaceSession.Destination?
    @State private var activity: Int?
    @State private var task: String?
    @State private var checked = false
    @State private var turn: WorkspaceClient.TalkTurn?
    @State private var submitted = false
    @State private var settings = false
    @State private var selection: WorkspaceSession.Selection?
    @State private var correcting = false
    @State private var mixed = false
    private let language = WorkspaceRecognition.language

    private var currentChat: Bool {
        if let watch { return watch.current() && target == watch.target.chat && task == watch.target.task }
        return session.chatID == target
    }

    private var currentDestination: Bool {
        currentChat && selection == session.selection && (watch != nil || session.route == model)
    }

    private var instruction: String {
        if mode == .dictation { return String(localized: "Recognize on this device and add the words to your draft. Nothing is sent.") }
        if task != nil { return String(localized: "Review your words before sending a correction to this running task. Your draft stays separate.") }
        return String(localized: "Recognize on this device, review the words, then send. Your draft stays separate.")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if selection != nil {
                let purpose = mode == .dictation ? String(localized: "Add to your draft") :
                    correcting ? String(localized: "Correction to the current task") : String(localized: "New instruction")
                Label(purpose, systemImage: mode == .dictation ? "text.cursor" : correcting ? "arrow.triangle.branch" : "bubble.left")
                    .font(.callout.weight(.medium)).accessibilityIdentifier("workspace.voice-purpose")
            }
            if let problem { Text(verbatim: problem).font(.callout) }
            switch stage {
            case .checking, .starting, .finishing, .sending:
                ProgressView().frame(maxWidth: .infinity)
            case .ready:
                if mixed { Text(WorkspaceRecognition.mixedMessage).accessibilityIdentifier("workspace.voice-languages") }
                Text(instruction)
                VoiceAction(title: String(localized: "Start"), id: "start") {
                    stage = .starting
                    recording = Task { await listen() }
                }
            case .listening:
                Label(String(localized: "Listening on this device…"), systemImage: "waveform")
                Text(verbatim: words).lineLimit(4).accessibilityIdentifier("workspace.voice-partial")
                VoiceAction(title: String(localized: "Finish"), id: "finish", action: finish)
            case .review:
                TextField(String(localized: "Review your words"), text: $words, axis: .vertical)
                    .lineLimit(2...6).textFieldStyle(.roundedBorder).accessibilityIdentifier("workspace.voice-review")
                let title = mode == .dictation ? String(localized: "Insert") : task == nil ? String(localized: "Send") : String(localized: "Send to task")
                VoiceAction(title: title, id: "apply") { Task { await apply() } }
                    .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || words.utf16.count > 4000)
                if let point = watch?.point {
                    VoiceAction(title: String(localized: "Show me"), id: "guide", icon: "scope") {
                        Task { await locate(point) }
                    }
                    .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || words.utf16.count > 160)
                }
            case .waiting:
                Label(String(localized: "Waiting for the task to read this"), systemImage: "clock")
                Text(verbatim: words).textSelection(.enabled)
                if turn?.state == .waiting {
                    VoiceAction(title: String(localized: "Withdraw"), id: "withdraw") { Task { await withdraw() } }
                }
            case .read:
                Label(String(localized: "The task read your correction."), systemImage: "checkmark.circle")
                    .accessibilityIdentifier("workspace.voice-read")
            case .unsent:
                Text(verbatim: words).textSelection(.enabled)
            case .unknown:
                Text(verbatim: words).textSelection(.enabled)
                VoiceAction(title: String(localized: "Check delivery"), id: "receipt") { Task { await checkDelivery() } }
            case .unavailable:
                VoiceAction(title: String(localized: "Voice settings"), id: "setup", icon: "gearshape") { settings = true }
                if watch == nil {
                    VoiceAction(title: String(localized: "Open full workspace"), id: "full", icon: "arrow.up.forward") {
                        dismiss()
                        session.openFull(session.fullPath)
                    }
                }
            }
        }
        .sheet(isPresented: $settings) {
            if let client = session.client { WorkspaceVoiceSettings(client: client, session: session) }
        }
        .task(id: settings) {
            guard !settings, stage == .checking || stage == .unavailable else { return }
            problem = nil
            stage = .checking
            do {
                guard let client = session.client, session.uses(client) else { throw WorkspaceClient.Issue.replaced }
                try await prepareDestination(client)
                guard currentDestination,
                      watch != nil || mode == .dictation || (correcting == (session.chat?.busy == true) &&
                        (correcting ? task == session.chat?.queueTarget : activity == session.chat?.summary.lastActivity)) else {
                    destinationChanged()
                    return
                }
                if mode == .talk && watch == nil {
                    guard destination != nil, session.outbox == nil, session.chat?.needsAttention != true,
                          target == nil || session.chat?.summary.id == target,
                          session.chat?.busy != true || checked && task != nil else {
                        problem = String(localized: "Use Voice in the full workspace for this chat.")
                        stage = .unavailable
                        return
                    }
                }
                let engine = try await client.voiceEngine(in: target)
                guard !Task.isCancelled, stage == .checking else { return }
                guard engine == "auto" else {
                    problem = String(localized: "This workspace uses a different speech service. Choose Automatic for on-device recognition.")
                    stage = .unavailable
                    return
                }
                let plan = await WorkspaceRecognition.check()
                guard !Task.isCancelled, stage == .checking else { return }
                if let issue = plan.problem {
                    problem = issue
                    stage = .unavailable
                    return
                }
                mixed = plan.mixed
                stage = .ready
            } catch {
                guard !Task.isCancelled, stage == .checking else { return }
                if watch != nil, error as? WorkspaceClient.Issue == .replaced { destinationChanged() }
                else { unavailable(error) }
            }
        }
        .task(id: phase == .active ? stage : nil) { if phase == .active { await checkWhileOpen() } }
        .onDisappear { cancel() }
        .onChange(of: watch?.current()) { _, valid in
            if valid == false, !submitted { destinationChanged() }
        }
        .onChange(of: phase) { _, value in
            if value != .active && [.starting, .listening, .finishing].contains(stage) {
                cancel()
                unavailable(AppleSpeech.Failure.interrupted)
            }
        }
    }

    private func prepareDestination(_ client: WorkspaceClient) async throws {
        if let watch {
            guard mode == .talk, session.index?.checkedTalk == true, watch.current() else { throw WorkspaceClient.Issue.replaced }
            let chat = try await client.watchedChat(watch.target)
            guard !Task.isCancelled, session.uses(client), watch.current(), model == nil || model == chat.summary.model else {
                throw WorkspaceClient.Issue.replaced
            }
            selection = session.selection
            model = chat.summary.model
            target = watch.target.chat
            task = watch.target.task
            checked = true
            correcting = true
        } else if selection == nil {
            selection = session.selection
            target = session.chatID
            model = session.route
            destination = session.destination
            checked = mode == .talk && session.index?.checkedTalk == true
            correcting = mode == .talk && session.chat?.busy == true
            task = correcting ? session.chat?.queueTarget : nil
            activity = session.chat?.summary.lastActivity
        }
    }

    private func destinationChanged() {
        cancel()
        problem = String(localized: "The destination changed. Close Talk and open it again to review the current task.")
        stage = .unsent
    }

    private func eligible() async throws -> Bool {
        guard let client = session.client, session.uses(client), currentChat,
              try await client.voiceEngine(in: target) == "auto" else { return false }
        return await AppleSpeech.status(language, mixed: mixed) == (mixed ? "mixed" : "ready")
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
        if !submitted, let pending = turn, pending.state == .ready, let client = session.client, session.uses(client) {
            turn = nil
            Task {
                do { _ = try await client.withdrawTalk(pending) }
                catch { Log.workspace.error("The pending speech review could not be closed.") }
            }
        }
    }

    private func finish() {
        guard stage == .listening else { return }
        stage = .finishing
        timeout?.cancel()
        microphone?.stop()
    }

    private func listen() async {
        do {
            guard try await eligible(), !Task.isCancelled, currentDestination, phase == .active,
                  AppModel.shared.webView?.microphoneCaptureState != .active else { throw AppleSpeech.Failure.unavailable }
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw WorkspaceMicrophone.Failure.permission }
            try Task.checkCancellation()
            guard phase == .active, currentDestination, let client = session.client,
                  session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            if mode == .talk {
                if watch == nil {
                    guard let destination else { throw WorkspaceClient.Issue.route }
                    target = try await session.prepareTalk(for: destination, task: task)
                    selection = session.selection
                }
                if checked {
                    guard let target, let model else { throw WorkspaceClient.Issue.route }
                    turn = try await client.startTalk(in: target, model: model, task: task, activity: activity, viewer: watch?.target.viewer)
                    guard !Task.isCancelled, phase == .active, session.uses(client), currentChat else { cancel(); return }
                }
            }
            let capture = UUID()
            _ = try await speech.handle(["action": "start", "id": capture.uuidString, "language": language, "mode": mixed ? "mixed" : "single"])
            try Task.checkCancellation()
            guard phase == .active, session.uses(client), currentChat,
                  AppModel.shared.webView?.microphoneCaptureState != .active else { throw AppleSpeech.Failure.interrupted }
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

    private func locate(_ point: (String) async throws -> Void) async {
        guard stage == .review, !submitting, !submitted, currentDestination, phase == .active, turn?.state == .ready else { return }
        submitting = true
        defer { submitting = false }
        stage = .checking
        do {
            try await point(words)
            cancel()
            dismiss()
        } catch {
            guard stage == .checking else { return }
            cancel()
            problem = String(localized: "I can’t verify that control in this view.")
            stage = .unsent
        }
    }

    private func apply() async {
        guard stage == .review else { return }
        stage = .sending
        submitting = true
        defer { submitting = false }
        let text = words.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            guard !text.isEmpty, text.utf16.count <= 4000, try await eligible(), phase == .active, currentDestination,
                  let client = session.client, session.uses(client) else { throw WorkspaceClient.Issue.route }
            if mode == .dictation {
                guard session.delivery == nil, !session.sending else { throw WorkspaceClient.Issue.replaced }
                session.text += (session.text.isEmpty || session.text.last?.isWhitespace == true ? "" : " ") + text
            } else if checked {
                guard let turn, turn.chat == target, turn.state == .ready, !submitted else { throw WorkspaceClient.Issue.replaced }
                submitted = true
                accept(try await client.sendTalk(text, turn: turn))
                return
            } else {
                guard let model, let target else { throw WorkspaceClient.Issue.route }
                try await session.sendTalk(text, id: target, model: model, request: request)
            }
            dismiss()
        } catch {
            if let watch, !watch.current(), !submitted { destinationChanged(); return }
            problem = error.localizedDescription
            if error as? WorkspaceClient.Issue == .unanswered { stage = .unsent; return }
            let status = (error as? ComputerAPI.Failure)?.status
            if checked && submitted {
                if let status, (400..<500).contains(status), status != 408 {
                    submitted = false
                    cancel()
                    stage = .unsent
                } else { stage = .unknown }
                return
            }
            stage = mode == .talk && !checked && (status == 0 || status == 408 || (status ?? 0) >= 500 || error is DecodingError ||
                (error as? WorkspaceClient.Issue) == .unconfirmed) ? .unknown : .review
        }
    }

    private func accept(_ value: WorkspaceClient.TalkTurn) {
        turn = value
        switch value.state {
        case .sent, .read:
            session.finishTalk(value)
            if watch != nil, value.state == .read {
                problem = nil
                stage = .read
            } else { dismiss() }
        case .waiting, .sending:
            problem = nil
            stage = .waiting
        case .cancelled, .review:
            cancel()
            problem = value.state == .cancelled ? String(localized: "Withdrawn.") :
                String(localized: "The original task or speech setting changed. Your words weren’t sent.")
            stage = .unsent
        case .ready, .unknown:
            problem = WorkspaceClient.Issue.unconfirmed.localizedDescription
            stage = .unknown
        }
    }

    private func checkWhileOpen() async {
        guard [.listening, .finishing, .review, .waiting].contains(stage), let client = session.client, let original = turn else { return }
        let checking = stage
        while !Task.isCancelled && stage == checking {
            do {
                try await Task.sleep(for: .milliseconds(checking == .waiting ? 600 : 1500))
                guard session.uses(client), currentChat || (watch != nil && submitted) else { throw WorkspaceClient.Issue.replaced }
                let latest = try await client.checkTalk(original)
                guard !Task.isCancelled, stage == checking else { return }
                if latest.state != .ready { accept(latest) }
            } catch {
                guard !Task.isCancelled, stage == checking else { return }
                cancel()
                problem = error.localizedDescription
                stage = submitted ? .unknown : .unsent
                return
            }
        }
    }

    private func withdraw() async {
        guard stage == .waiting, let client = session.client, session.uses(client), let turn else { return }
        stage = .sending
        submitting = true
        defer { submitting = false }
        do { accept(try await client.withdrawTalk(turn)) }
        catch { problem = error.localizedDescription; stage = .unknown }
    }

    private func checkDelivery() async {
        guard let client = session.client, let target, watch != nil || session.chatID == target, session.uses(client), !submitting else { return }
        submitting = true
        defer { submitting = false }
        do {
            if let turn { accept(try await client.checkTalk(turn)) }
            else { try await client.receipt(for: request, in: target); dismiss() }
        }
        catch {
            problem = error.localizedDescription
            if error as? WorkspaceClient.Issue == .unanswered { stage = .unsent }
        }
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
