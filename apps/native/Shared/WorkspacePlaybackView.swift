import AVFoundation
import Combine
import SwiftUI

@Observable
final class WorkspaceReader {
    private struct Reading {
        let target: WorkspaceClient.MessageTarget
        let answer: String
        let client: WorkspaceClient
        let offer: WorkspaceClient.ReadingOffer
        let id = UUID()
    }

    private(set) var offer: WorkspaceClient.ReadingOffer?
    private(set) var playback: WorkspacePlayback?
    private(set) var sample: String?
    private(set) var failedSample: String?
    private var reading: Reading?
    @ObservationIgnored private var position = 0
    @ObservationIgnored private var total = 0
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var next: Task<(WorkspaceMedia, Int), any Error>?
    var source: WorkspaceClient.MessageRef? { reading?.target.ref }

    func prepare(in session: WorkspaceSession) async {
        stop()
        offer = nil
        guard session.index?.nativeReadAloud == true, session.index?.richPages == true,
              let client = session.client, session.uses(client), client.matchesAccessHost(session.host) else { return }
        do {
            let result = try await client.readingOffer()
            guard !Task.isCancelled, session.uses(client), session.index?.nativeReadAloud == true else { return }
            offer = result
        } catch {
            guard !Task.isCancelled, session.uses(client) else { return }
            session.accessFailed(error, from: client)
            session.notice = "Couldn’t check Read aloud. Refresh to try again."
        }
    }

    func title(for target: WorkspaceClient.MessageTarget, ui: WorkspaceStrings) -> String? {
        guard offer != nil, target.role == "assistant" else { return nil }
        return source == target.ref ? ui("Stop reading") : ui("Read aloud")
    }

    func toggle(_ target: WorkspaceClient.MessageTarget, answer: String, in session: WorkspaceSession) {
        let same = source == target.ref
        stop()
        guard !same else { return }
        guard let offer, let client = session.client, session.uses(client), session.index?.nativeReadAloud == true,
              session.page == nil, session.chatID == target.ref.conversationId, session.pendingRerun == nil,
              target.role == "assistant", session.chat?.messageActions?.targets[target.ref.source]?.ref == target.ref else {
            session.notice = "The original item isn’t available. Nothing was recreated."
            return
        }
        let request = Reading(target: target, answer: answer, client: client, offer: offer)
        session.notice = nil
        reading = request
        load(request, in: session)
    }

    func preview(_ voice: WorkspaceClient.ReadingVoice, from list: WorkspaceClient.ReadingVoices, in session: WorkspaceSession) {
        let same = sample == voice.id
        stop()
        guard !same, let client = session.client, session.uses(client), client.matchesAccessHost(session.host),
              session.settingsPresented, session.index?.readingVoices == true else { return }
        sample = voice.id
        loading = Task { [weak self, weak session] in
            do {
                let audio = try await client.voiceSample(voice, in: list)
                guard !Task.isCancelled, let self, sample == voice.id else { return }
                guard let session, session.uses(client), session.settingsPresented, session.index?.readingVoices == true else {
                    stop()
                    return
                }
                playback = WorkspacePlayback(audio, client: client)
            } catch {
                guard !Task.isCancelled, let self, sample == voice.id else { return }
                stop()
                failedSample = voice.id
                session?.accessFailed(error, from: client)
            }
        }
    }

    func stop() {
        reading = nil
        sample = nil
        failedSample = nil
        loading?.cancel()
        loading = nil
        next?.cancel()
        next = nil
        playback?.stop()
        playback = nil
        total = 0
        position = 0
    }

    func ended(_ item: WorkspacePlayback, in session: WorkspaceSession, failed: Bool) {
        guard playback === item else { return }
        if let sample {
            stop()
            if failed { failedSample = sample }
            return
        }
        guard let reading else { return }
        if failed || position + 1 >= total {
            stop()
            if failed { session.notice = "Couldn’t read this reply aloud. Try again." }
            return
        }
        position += 1
        item.stop()
        playback = nil
        load(reading, in: session)
    }

    private func load(_ request: Reading, in session: WorkspaceSession) {
        let index = position
        let fetch = next ?? Task {
            try await request.client.readingPart(request.target, answer: request.answer, offer: request.offer, index: index)
        }
        next = fetch
        loading = Task { [weak self, weak session] in
            do {
                let (media, count) = try await fetch.value
                guard !Task.isCancelled, let self, let session, self.reading?.id == request.id else { return }
                guard session.uses(request.client), session.chatID == request.target.ref.conversationId,
                      session.chat?.messageActions?.targets[request.target.ref.source]?.ref == request.target.ref,
                      self.total == 0 || self.total == count else { self.stop(); return }
                total = count
                next = nil
                playback = WorkspacePlayback(media, client: request.client)
                if index + 1 < count {
                    next = Task {
                        try await request.client.readingPart(request.target, answer: request.answer, offer: request.offer, index: index + 1)
                    }
                }
            } catch {
                guard !Task.isCancelled, let self, self.reading?.id == request.id else { return }
                stop()
                guard let session, session.uses(request.client) else { return }
                session.accessFailed(error, from: request.client)
                session.notice = "Couldn’t read this reply aloud. Try again."
            }
        }
    }
}

struct WorkspaceReadingBar: View {
    @Environment(\.workspaceStrings) private var ui
    let session: WorkspaceSession
    @State private var playing = false

    var body: some View {
        let reader = session.reader
        HStack(spacing: 8) {
            if playing {
                Image(systemName: "waveform").accessibilityLabel(ui("Reading aloud"))
                    .accessibilityIdentifier("workspace.reading-playing")
            } else {
                ProgressView().controlSize(.small).accessibilityIdentifier("workspace.reading-loading")
            }
            Button { reader.stop() } label: {
                Label(ui("Stop reading"), systemImage: "stop.fill")
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.reading-stop")
        }
        .font(.callout.weight(.medium)).padding(.horizontal, 14)
        .background(Theme.surface, in: Capsule())
        .background(WorkspaceReadingOutput(session: session, playing: $playing))
    }
}

struct WorkspaceReadingOutput: View {
    let session: WorkspaceSession
    @Binding var playing: Bool
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let reader = session.reader
        Color.clear
        .background {
            if let playback = reader.playback {
                Color.clear
                    .id(ObjectIdentifier(playback))
                    .onReceive(playback.item.publisher(for: \.status).receive(on: DispatchQueue.main)) { status in
                        guard reader.playback === playback else { return }
                        if status == .failed { reader.ended(playback, in: session, failed: true) }
                        else if status == .readyToPlay {
                            guard phase == .active, session.uses(playback.client),
                                  reader.sample == nil || session.settingsPresented && session.index?.readingVoices == true else {
                                reader.stop()
                                return
                            }
                            playback.player.play()
                        }
                    }
                    .onReceive(playback.player.publisher(for: \.timeControlStatus).receive(on: DispatchQueue.main)) { status in
                        if reader.playback === playback { playing = status == .playing }
                    }
                    .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime, object: playback.item)) { _ in
                        reader.ended(playback, in: session, failed: false)
                    }
                    .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: playback.item)) { _ in
                        reader.ended(playback, in: session, failed: true)
                    }
            }
        }
        .onChange(of: reader.playback == nil) { _, empty in if empty { playing = false } }
        .onChange(of: phase) { _, next in if next != .active { reader.stop() } }
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in reader.stop() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { note in
            if reader.sample != nil, let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { reader.stop() }
        }
        #endif
    }
}

final class WorkspacePlayback {
    let media: WorkspaceMedia
    let client: WorkspaceClient
    let item: AVPlayerItem
    let player: AVPlayer

    init(_ media: WorkspaceMedia, client: WorkspaceClient) {
        self.media = media
        self.client = client
        item = AVPlayerItem(asset: media.asset)
        player = AVPlayer(playerItem: item)
        player.allowsExternalPlayback = false
        player.audiovisualBackgroundPlaybackPolicy = .pauses
    }

    func stop() {
        player.pause()
        item.cancelPendingSeeks()
        player.replaceCurrentItem(with: nil)
        media.asset.cancelLoading()
    }
}

struct WorkspacePlaybackView: View {
    @Environment(\.workspaceStrings) private var ui
    let playback: WorkspacePlayback
    let name: String
    let failed: () -> Void
    @Environment(\.scenePhase) private var phase
    @State private var ready = false
    @State private var running = false
    @State private var ended = false
    @State private var position = 0.0
    @State private var interrupted: Double?
    @State private var observer: Any?

    private var player: AVPlayer { playback.player }
    private var length: Double { playback.media.duration }
    private var title: String {
        if ended { return ui("Play again") }
        return running ? ui("Pause") : ui("Play")
    }

    var body: some View {
        VStack(spacing: 16) {
            if playback.media.video {
                VideoSurface(player: player)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .accessibilityElement().accessibilityLabel(name)
                    .accessibilityIdentifier("workspace.media-video")
            } else {
                Spacer(minLength: 0)
                Image(systemName: "waveform").font(.system(size: 48, weight: .light))
                    .foregroundStyle(Theme.secondaryText).accessibilityHidden(true)
            }
            controls
            if !playback.media.video { Spacer(minLength: 0) }
        }
        .onAppear {
            guard observer == nil else { return }
            observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { time in
                MainActor.assumeIsolated {
                    if time.seconds.isFinite, !ended, interrupted == nil { position = max(0, min(time.seconds, length)) }
                }
            }
        }
        .onReceive(playback.item.publisher(for: \.status).receive(on: DispatchQueue.main)) { status in
            ready = status == .readyToPlay
            if status == .failed { failed() }
        }
        .onReceive(player.publisher(for: \.timeControlStatus).receive(on: DispatchQueue.main)) { running = $0 != .paused }
        .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime, object: playback.item)) { _ in
            ended = true
            position = length
        }
        .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: playback.item)) { _ in failed() }
        .onChange(of: phase) { _, state in
            guard player.currentItem === playback.item else { return }
            if state != .active {
                player.pause()
                if interrupted == nil, !ended {
                    let time = player.currentTime().seconds
                    interrupted = time.isFinite && time > 0 ? min(time, length) : position
                }
            } else if let prior = interrupted {
                interrupted = nil
                player.pause()
                if !ended, prior > 0 { seek(prior) }
            }
        }
        .onDisappear {
            if let observer { player.removeTimeObserver(observer); self.observer = nil }
            playback.stop()
        }
    }

    private var controls: some View {
        HStack(spacing: 14) {
            Button {
                if running { player.pause() }
                else {
                    if ended { seek(0) }
                    player.play()
                }
            } label: {
                Image(systemName: ended ? "arrow.counterclockwise" : running ? "pause.fill" : "play.fill")
                    .font(.system(size: 19, weight: .medium)).frame(width: 50, height: 50)
                    .foregroundStyle(Color.workspaceBackground)
                    .background(Theme.text, in: Circle()).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityLabel(title).accessibilityIdentifier("workspace.media-toggle")
            VStack(spacing: 0) {
                Slider(value: Binding(get: { position }, set: seek), in: 0...length)
                    .tint(Theme.text).frame(minHeight: 44)
                    .accessibilityLabel(ui("Playback position"))
                    .accessibilityValue(time(position) + " / " + time(length))
                    .accessibilityIdentifier("workspace.media-position")
                HStack {
                    Text(verbatim: time(position))
                    Spacer()
                    Text(verbatim: time(length))
                }
                .font(.footnote.monospacedDigit()).foregroundStyle(Theme.secondaryText)
                .accessibilityHidden(true)
            }
        }
        .disabled(!ready || phase != .active)
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 24))
    }

    private func time(_ seconds: Double) -> String {
        Duration.seconds(seconds).formatted(.time(pattern: length >= 3600 ? .hourMinuteSecond : .minuteSecond))
    }

    private func seek(_ seconds: Double) {
        ended = seconds == length
        position = seconds
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }
}

#if os(iOS)
import UIKit

private struct VideoSurface: UIViewRepresentable {
    let player: AVPlayer

    final class Surface: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
    }

    func makeUIView(context: Context) -> Surface { Surface() }
    func updateUIView(_ view: Surface, context: Context) {
        let layer = view.layer as? AVPlayerLayer
        layer?.videoGravity = .resizeAspect
        layer?.player = player
    }
}
#else
import AppKit

private struct VideoSurface: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let layer = AVPlayerLayer()
        layer.videoGravity = .resizeAspect
        view.layer = layer
        view.wantsLayer = true
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {
        (view.layer as? AVPlayerLayer)?.player = player
    }
}
#endif
