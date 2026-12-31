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

/// Decision 0313: a recording or video of the workspace, read from the Host a part at a time as it plays.
@Observable
final class WorkspaceFilePlayback {
    let client: WorkspaceClient
    let path: String
    let video: Bool
    @ObservationIgnored let player = AVPlayer()
    @ObservationIgnored let source: WorkspaceFileParts
    @ObservationIgnored private var observer: Any?
    @ObservationIgnored private var watches: Set<AnyCancellable> = []
    private(set) var ready = false
    /// The system's player can't read it; the web view's can (WebM, Ogg).
    private(set) var needsWeb = false
    private(set) var failed = false
    private(set) var running = false
    private(set) var started = false
    private(set) var ended = false
    private(set) var position = 0.0
    private(set) var length = 0.0
    private(set) var size: CGSize?
    var muted = false { didSet { player.isMuted = muted } }
    var volume: Double = 1 { didSet { player.volume = Float(volume); muted = volume == 0 } }
    var rate: Float = 1 {
        didSet {
            player.defaultRate = rate
            if running { player.rate = rate }
        }
    }

    init(path: String, video: Bool, client: WorkspaceClient, search: UUID?) {
        self.client = client
        self.path = path
        self.video = video
        source = WorkspaceFileParts(path: path, client: client, search: search)
        player.allowsExternalPlayback = true
        player.audiovisualBackgroundPlaybackPolicy = .pauses
    }

    func prepare() async {
        guard player.currentItem == nil, !needsWeb, !failed else { return }
        let asset = source.asset
        do {
            let (playable, time) = try await asset.load(.isPlayable, .duration)
            guard playable else { throw URLError(.cannotDecodeContentData) }
            if video {
                guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw URLError(.cannotDecodeContentData) }
                let (natural, turn) = try await track.load(.naturalSize, .preferredTransform), box = CGRect(origin: .zero, size: natural).applying(turn)
                size = CGSize(width: abs(box.width), height: abs(box.height))
            }
            guard !Task.isCancelled else { return }
            length = time.seconds.isFinite ? time.seconds : 0
            let item = AVPlayerItem(asset: asset)
            item.publisher(for: \.status).receive(on: DispatchQueue.main).sink { [weak self] status in
                self?.ready = status == .readyToPlay
                if status == .failed { self?.failed = true }
            }.store(in: &watches)
            player.publisher(for: \.timeControlStatus).receive(on: DispatchQueue.main).sink { [weak self] status in
                guard let self else { return }
                running = status != .paused
                if running { started = true; ended = false }
            }.store(in: &watches)
            NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime, object: item).receive(on: DispatchQueue.main).sink { [weak self] _ in self?.ended = true }.store(in: &watches)
            NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: item).receive(on: DispatchQueue.main).sink { [weak self] _ in self?.failed = true }.store(in: &watches)
            observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] time in
                MainActor.assumeIsolated { if time.seconds.isFinite { self?.position = max(0, time.seconds) } }
            }
            player.replaceCurrentItem(with: item)
        } catch {
            guard !Task.isCancelled else { return }
            // Nothing came from the Host, or it came and isn't for this player.
            if source.problem == nil { needsWeb = true } else { failed = true }
        }
    }

    func toggle() {
        if running { player.pause(); return }
        if ended { seek(0) }
        player.playImmediately(atRate: rate)
    }

    func seek(_ seconds: Double) {
        let place = min(max(0, seconds), length)
        ended = false
        position = place
        player.seek(to: CMTime(seconds: place, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func stop() {
        player.pause()
        if let observer { player.removeTimeObserver(observer) }
        observer = nil
        watches.removeAll()
        player.replaceCurrentItem(with: nil)
        source.stop()
    }
}

struct WorkspaceFilePlayer: View {
    let playback: WorkspaceFilePlayback
    let name: String
    var inline = false
    let failed: () -> Void

    var body: some View {
        GeometryReader { bounds in
            let inset: CGFloat = inline || playback.needsWeb ? 0 : 16
            let width = max(1, bounds.size.width - 2 * inset)
            Group {
                if playback.needsWeb {
                    WorkspaceWebMedia(playback: playback, failed: failed).accessibilityLabel(name).accessibilityIdentifier("workspace.media-web")
                } else if playback.video { video(in: CGSize(width: width, height: max(1, bounds.size.height - 2 * inset))) }
                else { AudioBar(playback: playback).frame(width: min(560, width)).opacity(playback.ready || playback.length > 0 ? 1 : 0.6) }
            }
            .padding(.horizontal, inset).padding(.top, inset / 2).padding(.bottom, inset * 1.5)
            .frame(width: bounds.size.width, height: bounds.size.height)
        }
        .task { await playback.prepare() }
        .onChange(of: playback.failed) { _, bad in if bad { failed() } }
        .onDisappear { playback.stop() }
    }

    @ViewBuilder private func video(in room: CGSize) -> some View {
        if let size = playback.size, size.width > 0, size.height > 0 {
            let scale = min(1, room.width / size.width, room.height / size.height)
            VideoSurface(player: playback.player, controls: playback.started)
                .overlay {
                    if !playback.started {
                        Button { playback.toggle() } label: {
                            Image(systemName: "play.fill").font(.system(size: 27)).foregroundStyle(.white).offset(x: 2).frame(width: 60, height: 60)
                                .background(.black.opacity(0.3), in: Circle()).contentShape(Circle())
                        }
                        .buttonStyle(WorkspacePress()).disabled(!playback.ready).accessibilityIdentifier("workspace.media-toggle")
                    }
                }
                .frame(width: size.width * scale, height: size.height * scale).clipShape(RoundedRectangle(cornerRadius: 12))
                .accessibilityElement(children: .contain).accessibilityLabel(name).accessibilityIdentifier("workspace.media-video")
        } else { Color.clear }
    }
}

/// The bar of a recording, as the page's audio has it.
private struct AudioBar: View {
    @Environment(\.workspaceStrings) private var ui
    @Bindable var playback: WorkspaceFilePlayback
    @State private var loud = false
    @State private var dragged: Double?

    private func time(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded(.down)), hours = whole / 3_600
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, whole / 60 % 60, whole % 60) : String(format: "%02d:%02d", whole / 60, whole % 60)
    }

    var body: some View {
        let position = dragged ?? playback.position
        HStack(spacing: 0) {
            button("gobackward.15", 13, .light, ui("Skip back 15 seconds"), id: "media-back") { playback.seek(playback.position - 15) }.frame(width: 28)
            button(playback.running ? "pause.fill" : "play.fill", 14.5, .regular, playback.running ? ui("Pause") : ui("Play"), id: "media-toggle") { playback.toggle() }.frame(width: 28)
            button("goforward.15", 13, .light, ui("Skip forward 15 seconds"), id: "media-forward") { playback.seek(playback.position + 15) }.frame(width: 28)
            Text(verbatim: time(position)).frame(minWidth: 34, alignment: .leading).padding(.leading, 9)
            GeometryReader { track in
                let part = playback.length > 0 ? min(1, position / playback.length) : 0, span = max(1, track.size.width - 9)
                ZStack(alignment: .leading) {
                    Capsule().fill(.white.opacity(0.1)).frame(height: 5)
                    Capsule().fill(.white.opacity(0.35)).frame(width: 4.5 + span * part, height: 5)
                    Circle().fill(.white).frame(width: 9, height: 9).offset(x: span * part)
                }
                .frame(maxHeight: .infinity).contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { dragged = min(1, max(0, ($0.location.x - 4.5) / span)) * playback.length }.onEnded { _ in
                    if let dragged { playback.seek(dragged) }
                    dragged = nil
                })
            }
            .accessibilityElement().accessibilityLabel(ui("Playback position")).accessibilityValue(time(position) + " / " + time(playback.length))
            .accessibilityAdjustableAction { playback.seek(playback.position + ($0 == .increment ? 5 : -5)) }.accessibilityIdentifier("workspace.media-position")
            Text(verbatim: time(playback.length)).frame(minWidth: 34, alignment: .trailing).padding(.leading, 1)
            button(playback.muted ? "speaker.slash.fill" : "speaker.wave.3.fill", 16, .regular, ui("Volume"), id: "media-volume") { loud = true }.frame(width: 30).padding(.leading, 12)
                .popover(isPresented: $loud, arrowEdge: .top) {
                    HStack(spacing: 10) {
                        Button { playback.muted.toggle() } label: { Image(systemName: playback.muted ? "speaker.slash.fill" : "speaker.fill").frame(width: 24, height: 24) }
                            .buttonStyle(WorkspacePress()).accessibilityLabel(playback.muted ? ui("Unmute") : ui("Mute")).accessibilityIdentifier("workspace.media-mute")
                        Slider(value: $playback.volume, in: 0...1).frame(width: 120).accessibilityLabel(ui("Volume")).accessibilityIdentifier("workspace.media-loudness")
                    }
                    .padding(12).presentationCompactAdaptation(.popover)
                }
            // The page's own icon; the system's button, which opens the list, is under it.
            Image(systemName: "airplay.video").font(.system(size: 13.5, weight: .light)).accessibilityHidden(true).frame(width: 18, height: 18)
                .overlay { RoutePicker(player: playback.player).opacity(0.02) }.padding(.leading, 10.5).accessibilityLabel(ui("AirPlay")).accessibilityIdentifier("workspace.media-airplay")
            Menu {
                Picker(ui("Playback Speed"), selection: $playback.rate) {
                    ForEach([0.5, 1, 1.25, 1.5, 2] as [Float], id: \.self) { Text(verbatim: $0.formatted() + "×").tag($0) }
                }
                .pickerStyle(.inline)
            } label: { Image(systemName: "chevron.right.2").font(.system(size: 15, weight: .light)).frame(width: 28, height: 31).contentShape(Rectangle()) }
                .workspaceValueMenu().fixedSize().padding(.leading, 8).accessibilityLabel(ui("Playback Speed")).accessibilityIdentifier("workspace.media-speed")
        }
        .font(.system(size: 12).monospacedDigit()).foregroundStyle(.white).padding(.leading, 8.5).padding(.trailing, 11.5).frame(height: 31)
        .background(.black.opacity(0.4), in: RoundedRectangle(cornerRadius: 8)).disabled(!playback.ready)
        .accessibilityElement(children: .contain)
    }

    private func button(_ symbol: String, _ size: CGFloat, _ weight: Font.Weight, _ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: symbol).font(.system(size: size, weight: weight)).offset(y: symbol.hasPrefix("go") ? -1 : 0).frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle()) }
            .buttonStyle(WorkspacePress()).help(title).accessibilityLabel(title).accessibilityIdentifier("workspace.\(id)")
    }
}

#if os(iOS)
import AVKit
import UIKit

private struct VideoSurface: UIViewControllerRepresentable {
    let player: AVPlayer
    let controls: Bool

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let view = AVPlayerViewController()
        view.player = player
        view.allowsPictureInPicturePlayback = false
        return view
    }

    func updateUIViewController(_ view: AVPlayerViewController, context: Context) { view.showsPlaybackControls = controls }
}

private struct RoutePicker: UIViewRepresentable {
    let player: AVPlayer
    func makeUIView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.tintColor = .white
        view.activeTintColor = .white
        return view
    }
    func updateUIView(_ view: AVRoutePickerView, context: Context) {}
}
#else
import AppKit
import AVKit

private struct VideoSurface: NSViewRepresentable {
    let player: AVPlayer
    let controls: Bool

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.player = player
        view.videoGravity = .resizeAspect
        view.showsFullScreenToggleButton = true
        view.allowsPictureInPicturePlayback = true
        view.speeds = AVPlaybackSpeed.systemDefaultSpeeds
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) { view.controlsStyle = controls ? .inline : .none }
}

private struct RoutePicker: NSViewRepresentable {
    let player: AVPlayer
    func makeNSView(context: Context) -> AVRoutePickerView {
        let view = AVRoutePickerView()
        view.isRoutePickerButtonBordered = false
        view.player = player
        view.setRoutePickerButtonColor(.white, for: .normal)
        view.setRoutePickerButtonColor(.white, for: .active)
        return view
    }
    func updateNSView(_ view: AVRoutePickerView, context: Context) {}
}
#endif
