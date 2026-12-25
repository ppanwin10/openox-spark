import SwiftUI

struct ScreenSurface: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Point = WorkspaceScreenClient.Point
    typealias Viewport = WorkspaceScreenClient.Viewport
    enum Mode: String { case touch, trackpad }
    let frame: WorkspaceScreenClient.Frame
    let input: Bool
    let mode: Mode
    @Binding var zoom: CGFloat
    let send: (WorkspaceScreenClient.Input) -> Void
    let mark: WorkspaceScreenClient.Mark?
    let clearMark: () -> Void
    let unavailable: () -> Void
    var browser = false
    @State private var offset = CGSize.zero
    @State private var cursor = Point(x: 0.5, y: 0.5)
    @State private var holding: CGPoint?
    @State private var pointing = false
    @State private var movement = 0

    private var image: CGSize { CGSize(width: frame.width, height: frame.height) }

    var body: some View {
        GeometryReader { proxy in
            let stage = Viewport(size: proxy.size, image: image, zoom: zoom, offset: offset)
            let rect = stage.rect
            ZStack(alignment: .topLeading) {
                Image(decorative: frame.image, scale: 1)
                    .resizable().frame(width: rect.width, height: rect.height)
                    .position(x: rect.midX, y: rect.midY)
                if !input, let mark, let target = stage.bounds(for: mark, in: frame) {
                    RoundedRectangle(cornerRadius: 6)
                        .stroke(.white, lineWidth: 2)
                        .background { RoundedRectangle(cornerRadius: 6).stroke(Color(red: 0.145, green: 0.349, blue: 0.722), lineWidth: 7) }
                        .frame(width: target.width, height: target.height)
                        .position(x: target.midX, y: target.midY)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
                if pointing && mode == .trackpad && input {
                    Image(systemName: "cursorarrow")
                        .foregroundStyle(.white).shadow(color: .black, radius: 1)
                        .offset(x: rect.minX + cursor.x * rect.width, y: rect.minY + cursor.y * rect.height)
                }
                if let holding {
                    Circle().stroke(.white, lineWidth: 2).frame(width: 42, height: 42)
                        .shadow(color: .black, radius: 1).position(holding)
                }
                #if os(iOS)
                ScreenInputPad(mode: mode, input: input) { event in handle(event, size: proxy.size) }
                    .id("\(mode.rawValue):\(input):\(proxy.size)")
                #else
                ScreenInputPad { event in handle(event, size: proxy.size) }
                    .id("\(mode.rawValue):\(input):\(proxy.size)")
                #endif
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
            .clipped()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(browser ? ui("Browser") : ui("Shared screen"))
            .accessibilityIdentifier(browser ? "workspace.browser-stage" : "workspace.screen-picture")
            .onChange(of: mark) { _, value in
                if let value, value.expires > .now, stage.bounds(for: value, in: frame) == nil { unavailable() }
            }
            .onChange(of: rect) { _, _ in clearMark() }
            .onChange(of: zoom) { _, value in
                if value == 1 { offset = .zero }
                else if mode == .trackpad { follow(cursor, in: Viewport(size: proxy.size, image: image, zoom: value, offset: offset)) }
            }
            .onChange(of: proxy.size) { _, _ in offset = .zero; holding = nil }
        }
        .task(id: movement) {
            guard pointing else { return }
            try? await Task.sleep(for: .milliseconds(1400))
            if !Task.isCancelled { pointing = false }
        }
    }

    private func follow(_ point: Point, in stage: Viewport) {
        guard zoom > 1 else { return }
        let x = stage.rect.minX + point.x * stage.rect.width, y = stage.rect.minY + point.y * stage.rect.height
        let inset = min(36, min(stage.size.width, stage.size.height) / 4)
        let dx = min(stage.size.width - inset, max(inset, x)) - x, dy = min(stage.size.height - inset, max(inset, y)) - y
        pan(dx, dy, in: stage)
    }

    private func pan(_ dx: CGFloat, _ dy: CGFloat, in stage: Viewport) {
        let next = CGSize(width: stage.offset.width + dx, height: stage.offset.height + dy)
        offset = Viewport(size: stage.size, image: image, zoom: zoom, offset: next).offset
    }

    private func handle(_ event: ScreenMotion, size: CGSize) {
        let stage = Viewport(size: size, image: image, zoom: zoom, offset: offset)
        let id = frame.display
        guard stage.rect.width > 0, stage.rect.height > 0 else { return }
        switch event {
        case let .zoom(center, factor):
            guard let anchor = stage.location(center) else { return }
            let next = min(6, max(1, zoom * factor))
            let shift = CGSize(width: (0.5 - anchor.x) * stage.rect.width * (next / zoom - 1) + stage.offset.width,
                               height: (0.5 - anchor.y) * stage.rect.height * (next / zoom - 1) + stage.offset.height)
            offset = Viewport(size: size, image: image, zoom: next, offset: shift).offset
            zoom = next
        case let .hold(point):
            holding = input && mode == .touch ? point.flatMap { stage.location($0) == nil ? nil : $0 } : nil
        case let .slide(origin, delta, two):
            guard let point = stage.location(origin) else { return }
            if !input || mode == .touch && !two && zoom > 1 {
                pan(delta.width, delta.height, in: stage)
            } else if two || mode == .touch {
                let target = mode == .trackpad ? cursor : point
                send(.scroll(target, dx: -delta.width * image.width / stage.rect.width, dy: -delta.height * image.height / stage.rect.height, display: id))
            } else {
                let gain = min(2.2, 1 + hypot(delta.width, delta.height) / 30)
                cursor = Point(x: min(1, max(0, cursor.x + gain * delta.width / stage.rect.width)),
                               y: min(1, max(0, cursor.y + gain * delta.height / stage.rect.height)))
                pointing = true
                movement += 1
                follow(cursor, in: stage)
                send(.move(cursor, display: id))
            }
        case let .tap(location, count, right):
            guard input, let point = stage.location(location) else { return }
            let target = mode == .trackpad ? cursor : point
            if right { send(.gesture(from: target, to: nil, duration: 650, display: id)) }
            else if count == 2 { send(.secondClick(target, display: id)) }
            else { send(.tap(x: target.x, y: target.y, display: id)) }
        case let .drag(start, end):
            guard input, var from = stage.location(start), var to = stage.location(end) else { return }
            if mode == .trackpad {
                to = Point(x: min(1, max(0, cursor.x + to.x - from.x)), y: min(1, max(0, cursor.y + to.y - from.y)))
                from = cursor
                cursor = to
                follow(to, in: stage)
            }
            guard hypot(to.x - from.x, to.y - from.y) > 0.012 else { return }
            send(.gesture(from: from, to: to, duration: 700, display: id))
        }
    }
}

private enum ScreenMotion {
    case tap(CGPoint, Int, right: Bool)
    case hold(CGPoint?)
    case drag(CGPoint, CGPoint)
    case slide(CGPoint, CGSize, two: Bool)
    case zoom(CGPoint, CGFloat)
}

#if os(iOS)
import UIKit

private struct ScreenInputPad: UIViewRepresentable {
    let mode: ScreenSurface.Mode
    let input: Bool
    let handle: (ScreenMotion) -> Void

    func makeUIView(context: Context) -> Pad {
        let pad = Pad()
        pad.isMultipleTouchEnabled = true
        pad.touch = mode == .touch
        pad.input = input
        return pad
    }

    func updateUIView(_ view: Pad, context: Context) { view.handle = handle }

    final class Pad: UIView {
        private enum Action { case ready, holding, drag, slide, pinch, cancelled }
        var touch = false
        var input = false
        var handle: ((ScreenMotion) -> Void)?
        private var action = Action.cancelled
        private var origin = CGPoint.zero
        private var last = CGPoint.zero
        private var spread: CGFloat = 0
        private var fingers = 0
        private var taps = 0
        private var hold: Task<Void, Never>?

        private func positions(_ event: UIEvent?) -> [CGPoint] {
            (event?.touches(for: self) ?? []).filter { $0.phase != .ended && $0.phase != .cancelled }.map { $0.location(in: self) }
        }

        private func center(_ points: [CGPoint]) -> CGPoint {
            CGPoint(x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2)
        }

        private func distance(_ points: [CGPoint]) -> CGFloat {
            hypot(points[0].x - points[1].x, points[0].y - points[1].y)
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            let points = positions(event)
            hold?.cancel()
            if points.count == 1 {
                origin = points[0]
                taps = touches.first?.tapCount ?? 1
                hold = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(500))
                    guard !Task.isCancelled, let self, window != nil, input, action == .ready else { return }
                    action = .holding
                    if touch {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        handle?(.hold(origin))
                    }
                }
            } else if points.count == 2 && fingers <= 1 {
                handle?(.hold(nil))
                origin = center(points)
                spread = distance(points)
            } else { cancel(); return }
            last = origin
            fingers = points.count
            action = .ready
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            let points = positions(event)
            guard action != .cancelled, points.count == fingers else { return }
            let here = fingers == 2 ? center(points) : points[0]
            let distanceMoved = hypot(here.x - origin.x, here.y - origin.y)
            if fingers == 2 {
                let next = distance(points)
                if action == .ready && abs(next - spread) > 7 { action = .pinch }
                if action == .pinch {
                    if spread > 0 && next > 0 { handle?(.zoom(here, next / spread)) }
                    spread = next
                    return
                }
            }
            if action == .ready || action == .holding {
                guard distanceMoved > 6 else { return }
                hold?.cancel()
                action = input && fingers == 1 && (touch ? action == .holding : taps == 2) ? .drag : .slide
            }
            if action == .slide { handle?(.slide(origin, CGSize(width: here.x - last.x, height: here.y - last.y), two: fingers == 2)) }
            last = here
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            let end = touches.first?.location(in: self) ?? last
            switch action {
            case .ready: handle?(.tap(origin, fingers == 2 ? 1 : taps, right: fingers == 2))
            case .holding: if touch { handle?(.tap(origin, 1, right: true)) }
            case .drag: handle?(.drag(origin, end))
            default: break
            }
            cancel()
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { cancel() }

        private func cancel() {
            hold?.cancel()
            action = .cancelled
            fingers = 0
            handle?(.hold(nil))
        }
    }
}
#else
import AppKit

private struct ScreenInputPad: NSViewRepresentable {
    let handle: (ScreenMotion) -> Void
    func makeNSView(context: Context) -> Pad { Pad() }
    func updateNSView(_ view: Pad, context: Context) { view.handle = handle }

    final class Pad: NSView {
        var handle: ((ScreenMotion) -> Void)?
        private var start: CGPoint?
        override var isFlipped: Bool { true }
        private func point(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }
        override func mouseDown(with event: NSEvent) { start = point(event) }
        override func mouseUp(with event: NSEvent) {
            guard let start else { return }
            self.start = nil
            let end = point(event)
            if hypot(start.x - end.x, start.y - end.y) > 4 { handle?(.drag(start, end)) }
            else { handle?(.tap(start, event.clickCount, right: false)) }
        }
        override func rightMouseUp(with event: NSEvent) { handle?(.tap(point(event), 1, right: true)) }
        override func scrollWheel(with event: NSEvent) {
            handle?(.slide(point(event), CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY), two: true))
        }
        override func magnify(with event: NSEvent) { handle?(.zoom(point(event), 1 + event.magnification)) }
    }
}
#endif
