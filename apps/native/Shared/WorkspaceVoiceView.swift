import AVFoundation
import OSLog
import SwiftUI
import WebKit
import os

enum WorkspaceVoiceMode: String, Identifiable {
    case talk
    var id: String { rawValue }
    func title(_ ui: WorkspaceStrings) -> String { ui("Talk") }
}

enum WorkspaceRecognition {
    static var language: String { Locale.current.identifier(.bcp47) }
    static let offered = (Bundle.main.object(forInfoDictionaryKey: "OXLocalSpeech") as? String)?.uppercased() == "YES"
    static var enabled: Bool {
        guard #available(macOS 26, iOS 26, *) else { return false }
        return offered
    }
    static let liveTalk = AppModel.nativeWorkspace && enabled &&
        (Bundle.main.object(forInfoDictionaryKey: "OXNativeLiveTalk") as? String)?.uppercased() == "YES"

    static func name(_ tag: String, _ ui: WorkspaceStrings) -> String {
        tag == "zh-CN" ? ui("Chinese (Mandarin)") : ui.formatLocale.localizedString(forIdentifier: tag) ?? tag
    }

    static func device(_ ui: WorkspaceStrings) -> String {
        #if os(iOS)
        ui("this iPhone")
        #else
        ui("this Mac")
        #endif
    }

    /// Who hears the person, for Settings.
    static func status(_ languages: Dictation.Languages, _ ui: WorkspaceStrings) -> String {
        languages.all.isEmpty ? ui("Speech can’t be recognized on \(device(ui)) yet.") :
            languages.device ? ui("Recognized on \(device(ui)). Your voice stays on it.") : ui("Recognized by Apple, which may receive your voice.")
    }

    /// Why someone wasn't heard, in one sentence, and where that can be changed.
    static func explain(_ trouble: WorkspaceDictation.Trouble, _ ui: WorkspaceStrings) -> (text: String, settings: Bool?) {
        switch trouble {
        #if os(iOS)
        case .microphone: (ui("In Settings › Apps › OpenOx, turn on Microphone to speak your message."), false)
        case .problem(.denied, _): (ui("In Settings › Apps › OpenOx, turn on Speech Recognition to speak your message."), true)
        case .problem(.off, _): (ui("In Settings › General › Keyboard, turn on Enable Dictation to speak your message."), nil)
        #else
        case .microphone: (ui("In System Settings › Privacy & Security › Microphone, turn on OpenOx to speak your message."), false)
        case .problem(.denied, _): (ui("In System Settings › Privacy & Security › Speech Recognition, turn on OpenOx to speak your message."), true)
        case .problem(.off, _): (ui("In System Settings › Keyboard, turn on Dictation to speak your message."), nil)
        #endif
        case .problem(.restricted, _): (ui("Speech recognition isn’t allowed on \(device(ui))."), nil)
        case .problem(.offline, let language?): (ui("\(name(language, ui)) needs an internet connection, and there is none right now."), nil)
        case .problem(.offline, nil): (ui("Speech recognition needs an internet connection, and there is none right now."), nil)
        case .problem(.unsupported, _): (ui("Your language can’t be recognized here yet."), nil)
        case .problem: (ui("Speech recognition didn’t start, so tap the microphone again."), nil)
        case .busy: (ui("The microphone can’t be used right now; another app may have it."), nil)
        case .engine: (ui("Speech can’t be recognized on \(device(ui)) yet."), nil)
        case .nothing: (ui("Didn’t catch that. Try again."), nil)
        case .stopped: (ui("Speech recognition stopped. Your words are kept."), nil)
        case .limit: (ui("That was five minutes, the most at a time. Your words are in the box."), nil)
        case .quiet: (ui("Nothing was heard for a minute, so listening stopped."), nil)
        }
    }
}

extension WorkspaceDictation {
    /// This device's microphone. The system asks the person the first time.
    static func microphone() async throws -> Microphone {
        guard await AVCaptureDevice.requestAccess(for: .audio) else { throw NoMicrophone(refused: true) }
        guard AppModel.shared.webView?.microphoneCaptureState != .active else { throw NoMicrophone(refused: false) }
        let microphone = WorkspaceMicrophone()
        do { return .init(pieces: try microphone.start(), stop: microphone.stop) }
        catch {
            microphone.stop()
            throw NoMicrophone(refused: false)
        }
    }
}

/// Ends the listening when someone goes on in another way: at the keyboard, in another chat, a sheet or another app. The words stay.
struct WorkspaceDictating: ViewModifier {
    let spoken: WorkspaceDictation
    let session: WorkspaceSession
    let offered, covered: Bool
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .task(id: offered && !covered && phase == .active ? session.chatID ?? 0 : nil) {
                guard offered, !covered, phase == .active else { return }
                await spoken.refresh()
                if let client = session.client, let engine = try? await client.voiceEngine(in: session.chatID), session.uses(client) { spoken.engine = engine }
            }
            .onChange(of: session.text) { _, text in
                guard text != spoken.shown else { return }
                if spoken.active { spoken.typed() } else { spoken.trouble = nil }
            }
            .onChange(of: session.selection) { _, _ in spoken.keep() }
            .onChange(of: covered) { _, covered in if covered { spoken.keep() } }
            .onChange(of: session.reader.source != nil) { _, reading in if reading { spoken.keep() } }
            // The system's question about the microphone only makes the app inactive.
            .onChange(of: phase) { _, next in if next == .background { spoken.keep() } }
            .onDisappear { spoken.keep() }
            .onChange(of: spoken.active) { _, active in if active { AccessibilityNotification.Announcement(ui("Listening…")).post() } }
            .onChange(of: spoken.trouble) { _, trouble in
                if let trouble { AccessibilityNotification.Announcement(WorkspaceRecognition.explain(trouble, ui).text).post() }
            }
    }
}

/// How loud it was in the last moments, the newest at the right.
struct WorkspaceWaveform: View {
    let spoken: WorkspaceDictation
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let levels = spoken.levels
        Canvas { context, size in
            for (index, level) in levels.reversed().prefix(Int(size.width / 6)).enumerated() {
                let height = 26 * (still ? 0.12 : max(0.12, level))
                context.fill(Path(roundedRect: CGRect(x: size.width - CGFloat(index) * 6 - 3, y: (size.height - height) / 2, width: 3, height: height), cornerRadius: 1.5),
                             with: .color(Theme.workspaceAccent))
            }
        }
        .frame(height: 44).accessibilityHidden(true)
    }
}

struct WorkspaceVoiceView: View {
    @Environment(\.workspaceStrings) private var ui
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
                Text(mode.title(ui)).font(.title2.weight(.semibold))
                Spacer()
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "voice-cancel") { dismiss() }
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
                Text(verbatim: watch?.target.displayTitle(ui) ?? session.title).font(.headline)
                    .accessibilityIdentifier("workspace.voice-chat")
                Text(verbatim: session.host.name).font(.callout).foregroundStyle(Theme.secondaryText)
            }
            if let watch, !confirmed, session.page != nil || session.chatID != watch.target.chat {
                if watch.current() {
                    Text(WorkspaceRecognition.liveTalk && session.index?.liveTalk == true
                         ? ui("Talk to this task without taking control. Choose how to send after checking the task.")
                         : ui("Talk to this task without taking control. You’ll review your words before sending."))
                    VoiceAction(title: ui("Use this task"), id: "use-task") {
                        if watch.current() { confirmed = true }
                    }
                    Button(role: .cancel) { dismiss() } label: {
                        Text(ui("Cancel")).frame(maxWidth: .infinity, minHeight: 50).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.voice-decline-task")
                } else {
                    Text(ui("The destination changed. Close Talk and open it again to review the current task."))
                }
            } else if #available(macOS 26, iOS 26, *), mode == .talk, session.index?.localSpeech == true, WorkspaceRecognition.enabled {
                LocalVoiceReview(session: session, watch: watch, submitting: $submitting)
            } else { Text(ui("Speech can’t be recognized on \(WorkspaceRecognition.device(ui)) yet.")) }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct VoiceAction: View {
    let title, id: String
    var icon: String?
    var callControl = false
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
            .frame(minHeight: callControl || id.hasPrefix("live-") ? 44 : nil)
        }
        .buttonStyle(PillButtonStyle(kind: .secondary))
        .accessibilityIdentifier("workspace.voice-\(id)")
    }
}

@available(macOS 26, iOS 26, *)
private struct LocalVoiceReview: View {
    @Environment(\.workspaceStrings) private var ui
    enum Stage { case checking, ready, starting, listening, finishing, review, sending, waiting, read, unknown, unsent, unavailable, conversation }
    let session: WorkspaceSession
    let watch: WorkspaceVoiceView.Watch?
    @Binding var submitting: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var stage = Stage.checking
    @State private var speech = Dictation(engines: .apple)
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
    @State private var selection: WorkspaceSession.Selection?
    @State private var correcting = false
    @State private var handsFree = false
    @State private var conversation: WorkspaceConversation?
    private let language = WorkspaceRecognition.language

    private var currentChat: Bool {
        if let watch { return watch.current() && target == watch.target.chat && task == watch.target.task }
        return session.chatID == target
    }

    private var currentDestination: Bool {
        currentChat && selection == session.selection && (watch != nil || session.route == model)
    }

    private var instruction: String {
        if task != nil { return ui("Review your words before sending a correction to this running task. Your draft stays separate.") }
        return ui("Speak, review the words, then send. Your draft stays separate.")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if selection != nil, stage != .conversation {
                Label(correcting ? ui("Correction to the current task") : ui("New instruction"), systemImage: correcting ? "arrow.triangle.branch" : "bubble.left")
                    .font(.callout.weight(.medium)).accessibilityIdentifier("workspace.voice-purpose")
            }
            if let problem { Text(verbatim: problem).font(.callout) }
            switch stage {
            case .checking, .starting, .finishing, .sending:
                ProgressView().frame(maxWidth: .infinity)
            case .ready:
                if handsFree {
                    Text(ui("Hands-free sends completed phrases automatically. Mute or end the call to stop listening. Your draft stays separate."))
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.voice-live-notice")
                    VoiceAction(title: ui("Start hands-free"), id: "live-start", icon: "waveform", action: startConversation)
                } else { Text(instruction) }
                VoiceAction(title: handsFree ? ui("Review one phrase") : ui("Start"), id: "start", callControl: handsFree) {
                    stage = .starting
                    recording = Task { await listen() }
                }
            case .conversation:
                if let conversation { callControls(conversation) }
            case .listening:
                Label(ui("Listening…"), systemImage: "waveform")
                Text(verbatim: words).lineLimit(4).accessibilityIdentifier("workspace.voice-partial")
                VoiceAction(title: ui("Finish"), id: "finish", action: finish)
            case .review:
                TextField(ui("Review your words"), text: $words, axis: .vertical)
                    .lineLimit(2...6).textFieldStyle(.roundedBorder).accessibilityIdentifier("workspace.voice-review")
                VoiceAction(title: task == nil ? ui("Send") : ui("Send to task"), id: "apply") { Task { await apply() } }
                    .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || words.utf16.count > 4000)
                if let point = watch?.point {
                    VoiceAction(title: ui("Show me"), id: "guide", icon: "scope") {
                        Task { await locate(point) }
                    }
                    .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || words.utf16.count > 160)
                }
            case .waiting:
                Label(ui("Waiting for the task to read this"), systemImage: "clock")
                Text(verbatim: words).textSelection(.enabled)
                if turn?.state == .waiting {
                    VoiceAction(title: ui("Withdraw"), id: "withdraw") { Task { await withdraw() } }
                }
            case .read:
                Label(ui("The task read your correction."), systemImage: "checkmark.circle")
                    .accessibilityIdentifier("workspace.voice-read")
            case .unsent:
                Text(verbatim: words).textSelection(.enabled)
            case .unknown:
                Text(verbatim: words).textSelection(.enabled)
                VoiceAction(title: ui("Check delivery"), id: "receipt") { Task { await checkDelivery() } }
            case .unavailable:
                VoiceAction(title: ui("Voice settings"), id: "setup", icon: "gearshape") { dismiss(); session.openFull("settings/voiceinput") }
            }
        }
        .task {
            guard stage == .checking || stage == .unavailable else { return }
            problem = nil
            stage = .checking
            do {
                guard let client = session.client, session.uses(client) else { throw WorkspaceClient.Issue.replaced }
                try await prepareDestination(client)
                guard currentDestination,
                      watch != nil || (correcting == (session.chat?.busy == true) &&
                        (correcting ? task == session.chat?.queueTarget : activity == session.chat?.summary.lastActivity)) else {
                    destinationChanged()
                    return
                }
                if watch == nil {
                    guard destination != nil, session.outbox == nil, session.chat?.needsAttention != true,
                          target == nil || session.chat?.summary.id == target,
                          session.chat?.busy != true || checked && task != nil else {
                        problem = ui("Finish the current draft or check this chat before trying again.")
                        stage = .unavailable
                        return
                    }
                }
                let engine = try await client.voiceEngine(in: target)
                guard !Task.isCancelled, stage == .checking else { return }
                guard engine == "auto" else {
                    problem = ui("This workspace uses a different speech service. Choose Automatic for on-device recognition.")
                    stage = .unavailable
                    return
                }
                let known = await speech.languages().all, alone = await AppleSpeech.status(language, mixed: true) == "ready"
                guard !Task.isCancelled, stage == .checking else { return }
                if known.isEmpty {
                    problem = ui("Speech can’t be recognized on \(WorkspaceRecognition.device(ui)) yet.")
                    stage = .unavailable
                    return
                }
                handsFree = checked && alone && WorkspaceRecognition.liveTalk && session.index?.liveTalk == true &&
                    liveTarget(client) != nil && WorkspaceCallAudio.available(language)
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
            if valid == false, !submitted {
                if let conversation { conversation.interrupt() } else { destinationChanged() }
            }
        }
        .onChange(of: session.text) { _, _ in conversation?.mute() }
        .onChange(of: session.chat?.pendingPrompt != nil) { _, pending in if pending && watch == nil { conversation?.interrupt() } }
        .onChange(of: session.index?.liveTalk) { _, offered in if offered != true { conversation?.interrupt() } }
        .onChange(of: phase) { _, value in
            if value != .active { conversation?.interrupt() }
            // The system's own question only makes the app inactive.
            if value == .background && [.starting, .listening, .finishing].contains(stage) {
                cancel()
                unavailable(AppleSpeech.Failure.interrupted)
            }
        }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in conversation?.interrupt() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { note in
            if let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               raw != AVAudioSession.RouteChangeReason.categoryChange.rawValue { conversation?.interrupt() }
        }
        #else
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willResignActiveNotification)) { _ in conversation?.interrupt() }
        .onReceive(DistributedNotificationCenter.default().publisher(for: .init("com.apple.screenIsLocked"))) { _ in conversation?.interrupt() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in conversation?.interrupt() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in conversation?.interrupt() }
        #endif
    }

    private func liveTarget(_ client: WorkspaceClient) -> WorkspaceConversation.Target? {
        let app = AppModel.shared
        guard phase == .active, session.uses(client), session.index?.liveTalk == true, client.matchesAccessHost(session.host),
              currentDestination, let model, !app.fullControl, app.hostSwitch == nil, app.popup == nil,
              app.webView?.microphoneCaptureState != .active, session.reader.playback == nil else { return nil }
        if let watch { return .init(watch: watch.target, model: model) }
        guard session.page == nil, session.outbox == nil, session.delivery == nil, !session.sending, !session.saving,
              session.messageEdit == nil, session.pendingRerun == nil, session.routeReady,
              !session.needsServiceCheck, session.stagedServices.isEmpty, session.chatProblem == nil, session.problem == nil,
              let chat = session.chat, chat.summary.id == target, chat.summary.model == model else { return nil }
        return WorkspaceConversation.Target(chat)
    }

    private func startConversation() {
        guard stage == .ready, handsFree, let client = session.client, let shown = liveTarget(client),
              shown.task == task, shown.activity == (task == nil ? activity : nil), !shown.queued else {
            destinationChanged()
            return
        }
        let call = WorkspaceConversation(client: client, target: shown, audio: WorkspaceCallAudio(language: language),
                                         fallback: ui("Your reply is ready in chat."), displayed: { liveTarget(client) },
                                         received: { session.finishTalk($0) })
        conversation = call
        stage = .conversation
        call.start()
    }

    private func callStatus(_ call: WorkspaceConversation) -> String {
        switch call.phase {
        case .idle, .preparing: ui("Preparing hands-free…")
        case .listening: call.mutingSoon ? ui("Still listening. Muting in 15 seconds.") : ui("Listening · Hands-free")
        case .muted: ui("Muted · Your task can keep running.")
        case .submitting: ui("Checking delivery…")
        case .waiting: ui("Waiting for the task to read this")
        case .review: ui("Review these words before sending. Listening has stopped.")
        case .unknown: ui("Delivery is unconfirmed. Check the original message before sending again.")
        case .delivered: ui("Voice message sent.")
        case .read: ui("The task read your correction.")
        case .withdrawn: ui("Withdrawn.")
        case .changed: ui("The destination changed. Close Talk and open it again to review the current task.")
        case .unavailable: ui("Hands-free audio was interrupted. Use reviewed Talk or type instead.")
        case .stopping: ui("Stopping…")
        case .stopped: ui("Task stopped.")
        case .stopUnknown: ui("Couldn’t confirm the stop. Check the task in chat.")
        case .limit: ui("The call reached its time limit. Open Talk to start again.")
        case .ended: ui("Call ended.")
        }
    }

    @ViewBuilder private func callControls(_ call: WorkspaceConversation) -> some View {
        let hearing = call.phase == .listening
        let preview = Text(verbatim: call.words).font(.body).textSelection(.enabled)
            .lineLimit(hearing || call.phase == .review ? 2 : nil).truncationMode(.head)
            .fixedSize(horizontal: false, vertical: true).privacySensitive()
            .accessibilityIdentifier("workspace.voice-live-words")
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: hearing ? "waveform" : "mic.slash").foregroundStyle(Theme.text)
                    .dynamicTypeSize(...DynamicTypeSize.xLarge)
                    .frame(width: 32, height: 32).background(Theme.settingsBackground, in: Circle()).accessibilityHidden(true)
                Text(verbatim: callStatus(call)).font(.body.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.voice-live-status")
            }
            if !hearing && !call.words.isEmpty { preview }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 18))
        if call.phase == .review {
            VoiceAction(title: ui("Review before sending"), id: "live-review") { Task { await reviewConversation(call) } }
        }
        if call.phase == .unknown {
            VoiceAction(title: ui("Check delivery"), id: "live-check", action: call.checkDelivery)
        }
        if call.canWithdraw {
            VoiceAction(title: ui("Withdraw"), id: "live-withdraw", action: call.withdraw)
        }
        let layout = textSize >= .xxLarge ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        layout {
            if hearing {
                VoiceAction(title: ui("Mute"), id: "live-mute", icon: "mic.slash", action: call.mute)
            } else if call.phase == .muted {
                VoiceAction(title: ui("Unmute"), id: "live-unmute", icon: "mic", action: call.unmute)
            }
            VoiceAction(title: ui("End call"), id: "live-end", icon: "phone.down.fill") { call.end(); dismiss() }
        }
        if call.canStop {
            VoiceAction(title: ui("Stop task"), id: "live-stop", icon: "stop.circle", action: call.stopTask)
        }
        if hearing && !call.words.isEmpty { preview }
    }

    private func reviewConversation(_ call: WorkspaceConversation) async {
        guard conversation === call, call.phase == .review, !submitting, let client = session.client,
              let shown = liveTarget(client), call.target.matches(shown), !shown.queued else { destinationChanged(); return }
        submitting = true
        defer { submitting = false }
        words = call.words
        call.end()
        conversation = nil
        stage = .checking
        do {
            let reviewed = try await client.startTalk(in: shown.chat, model: shown.model, task: shown.task,
                                                       activity: shown.activity, viewer: shown.viewer)
            turn = reviewed
            guard stage == .checking, !Task.isCancelled, liveTarget(client).map(shown.matches) == true else {
                destinationChanged()
                return
            }
            task = shown.task
            activity = shown.activity
            correcting = task != nil
            stage = .review
        } catch { destinationChanged() }
    }

    private func prepareDestination(_ client: WorkspaceClient) async throws {
        if let watch {
            guard session.index?.checkedTalk == true, watch.current() else { throw WorkspaceClient.Issue.replaced }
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
            checked = session.index?.checkedTalk == true
            correcting = session.chat?.busy == true
            task = correcting ? session.chat?.queueTarget : nil
            activity = session.chat?.summary.lastActivity
        }
    }

    private func destinationChanged() {
        cancel()
        problem = ui("The destination changed. Close Talk and open it again to review the current task.")
        stage = .unsent
    }

    private func eligible() async throws -> Bool {
        guard let client = session.client, session.uses(client), currentChat else { return false }
        return try await client.voiceEngine(in: target) == "auto"
    }

    private func unavailable(_ error: any Error) {
        problem = if let reason = error as? SpeechProblem { WorkspaceRecognition.explain(.problem(reason, language: nil), ui).text }
            else if error is AppleSpeech.Failure { ui("Speech recognition was interrupted. Nothing was sent.") } else { ui.error(error) }
        stage = .unavailable
    }

    private func cancel() {
        conversation?.end()
        conversation = nil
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
            let capture = UUID(), answer = await speech.listen(capture)
            guard answer.state == "listening" else { throw SpeechProblem(rawValue: answer.state) ?? .failed }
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
            words = try await speech.finish(capture)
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
            problem = ui("I can’t verify that control in this view.")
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
            if checked {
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
            problem = ui.error(error)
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
            stage = !checked && (status == 0 || status == 408 || (status ?? 0) >= 500 || error is DecodingError ||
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
            problem = value.state == .cancelled ? ui("Withdrawn.") :
                ui("The original task or speech setting changed. Your words weren’t sent.")
            stage = .unsent
        case .ready, .unknown:
            problem = ui.error(WorkspaceClient.Issue.unconfirmed)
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
                problem = ui.error(error)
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
        catch { problem = ui.error(error); stage = .unknown }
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
            problem = ui.error(error)
            if error as? WorkspaceClient.Issue == .unanswered { stage = .unsent }
        }
    }
}

final class WorkspaceMicrophone {
    /// A recording as a small file. It is on the disk only while it is being made.
    nonisolated static func compressed(_ sound: Data) throws -> Data {
        let place = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
        defer { try? FileManager.default.removeItem(at: place) }
        try write(sound, to: place)
        return try Data(contentsOf: place)
    }

    private nonisolated static func write(_ sound: Data, to place: URL) throws {
        let count = sound.count / 2
        let file = try AVAudioFile(forWriting: place, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1], commonFormat: .pcmFormatInt16, interleaved: true)
        guard count > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(count)), let samples = buffer.int16ChannelData else { throw Failure.unavailable }
        buffer.frameLength = AVAudioFrameCount(count)
        sound.withUnsafeBytes { bytes in _ = memcpy(samples[0], bytes.baseAddress, count * 2) }
        try file.write(from: buffer)
    }

    enum Failure: WorkspaceLocalizedError {
        case permission, unavailable
        var resource: LocalizedStringResource {
            self == .permission ? "Allow microphone access to use voice input." : "The microphone is unavailable."
        }
    }

    private let engine = AVAudioEngine()
    private static weak var owner: WorkspaceMicrophone?
    static var available: Bool { owner == nil }
    private var duplex = false
    private var configurationChange: NSObjectProtocol?
    private let frames = AsyncThrowingStream<Data, any Error>.makeStream(bufferingPolicy: .bufferingOldest(16))
    private var installed = false
    #if os(iOS)
    private var original: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    #endif

    func start(duplex: Bool = false) throws -> AsyncThrowingStream<Data, any Error> {
        if WorkspaceRecognition.liveTalk {
            guard Self.available else { throw Failure.unavailable }
            Self.owner = self
        }
        self.duplex = duplex
        #if os(iOS)
        let audio = AVAudioSession.sharedInstance()
        original = (audio.category, audio.mode, audio.categoryOptions)
        try audio.setCategory(duplex ? .playAndRecord : .record, mode: duplex ? .voiceChat : .measurement)
        try audio.setActive(true)
        #endif
        let input = engine.inputNode
        if duplex {
            try input.setVoiceProcessingEnabled(true)
            guard input.isVoiceProcessingEnabled, !input.isVoiceProcessingBypassed,
                  engine.outputNode.isVoiceProcessingEnabled else { throw Failure.unavailable }
        }
        try open()
        let sink = frames.continuation
        configurationChange = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange,
                                                                      object: engine, queue: duplex ? nil : .main) { [weak self] _ in
            if duplex { sink.finish(throwing: Failure.unavailable); return }
            // Headphones came or went, which stops the engine. It goes on with what there is now.
            MainActor.assumeIsolated {
                guard let self, self.installed else { return }
                self.engine.inputNode.removeTap(onBus: 0)
                do { try self.open() } catch { sink.finish(throwing: Failure.unavailable) }
            }
        }
        return frames.stream
    }

    private func open() throws {
        let input = engine.inputNode, source = input.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
              let convert = AVAudioConverter(from: source, to: target) else { throw Failure.unavailable }
        input.installTap(onBus: 0, bufferSize: 1024, format: source, block: Self.convert(convert, target: target, into: frames.continuation))
        installed = true
        try engine.start()
    }

    var duplexActive: Bool {
        guard duplex, installed, engine.isRunning, engine.inputNode.isVoiceProcessingEnabled,
              !engine.inputNode.isVoiceProcessingBypassed, engine.outputNode.isVoiceProcessingEnabled else { return false }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        return session.category == .playAndRecord && session.mode == .voiceChat &&
            session.currentRoute.inputs.count == 1 && session.currentRoute.outputs.count == 1
        #else
        return true
        #endif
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
        if Self.owner === self { Self.owner = nil }
        if let configurationChange {
            NotificationCenter.default.removeObserver(configurationChange)
            self.configurationChange = nil
        }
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
