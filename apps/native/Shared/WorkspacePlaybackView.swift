import AVFoundation
import Combine
import SwiftUI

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
        if ended { return String(localized: "Play again") }
        return running ? String(localized: "Pause") : String(localized: "Play")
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
                    .accessibilityLabel(String(localized: "Playback position"))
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
