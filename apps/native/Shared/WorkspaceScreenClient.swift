import Foundation
import CoreGraphics
import ImageIO

nonisolated struct WorkspaceScreenClient: Sendable {
    struct WatchTalk: Identifiable, Equatable, Sendable {
        let viewer, task, title: String
        let chat: Int
        let mainChat: Bool
        var id: String { viewer + ":" + task }
        func displayTitle(_ ui: WorkspaceStrings) -> String { mainChat ? ui("Main chat") : title }
    }

    struct Guide: Identifiable, Equatable, Sendable {
        let target: WatchTalk
        let reference, stamp: String
        let display: Int
        var chat: Int { target.chat }
        var id: String { reference }
    }

    struct Mark: Equatable, Sendable {
        let guide: Guide
        let label: String
        let box: CGRect
        let expires: ContinuousClock.Instant
    }

    struct Display: Decodable, Identifiable, Equatable, Sendable {
        let id, width, height: Int
        let name: String
        let main: Bool
    }

    struct Status: Decodable, Sendable {
        struct Watcher: Decodable, Sendable { let you: Bool }
        struct Agent: Decodable, Sendable {
            let chat, state: String
            let by: String?
            let mainChat: Bool?
        }
        struct Offer: Decodable, Sendable { let chat: Int; let task: String }
        struct GuideOffer: Decodable, Sendable { let reference, stamp: String; let display: Int }
        let name: String
        let enabled, bridge, screen, accessibility, locked, local: Bool
        let displays: [Display]
        let sessions: [Watcher]
        let boundViewer, control, unlock: Bool?
        let viewer, quickUnlock, handBack: String?
        let agent: Agent?
        let watchTalk: Offer?
        let watchGuide: GuideOffer?

        var talkTarget: WatchTalk? {
            guard !local, enabled, bridge, screen, !locked, control == false, let viewer, UUID(uuidString: viewer) != nil,
                  let agent, agent.state == "working", let watchTalk, watchTalk.chat > 0, UUID(uuidString: watchTalk.task) != nil else { return nil }
            let title = agent.mainChat == true ? String(localized: "Main chat") : agent.chat
            guard !title.isEmpty else { return nil }
            return WatchTalk(viewer: viewer, task: watchTalk.task, title: title, chat: watchTalk.chat, mainChat: agent.mainChat == true)
        }

        var guideTarget: Guide? {
            guard let target = talkTarget, let guide = watchGuide, accessibility,
                  displays.contains(where: { $0.main && $0.id == guide.display }),
                  UUID(uuidString: guide.reference) != nil, UUID(uuidString: guide.stamp) != nil else { return nil }
            return Guide(target: target, reference: guide.reference, stamp: guide.stamp, display: guide.display)
        }

        var canWatch: Bool { boundViewer == true && !local && enabled && bridge && screen && (!locked || unlock == true) && !sessions.contains(where: \.you) }
        var canControl: Bool { viewer != nil && !local && enabled && bridge && screen && accessibility && (!locked || unlock == true) }
    }

    struct Frame: Sendable {
        let image: CGImage
        let display: Int?
        let stamp: String?
        var width: Int { image.width }
        var height: Int { image.height }

        init(_ data: Data) throws {
            struct Picture: Decodable { let data: Data; let display: Int?; let width, height: Int; let stamp: String? }
            let value = try JSONDecoder().decode(Picture.self, from: data)
            guard value.width > 0, value.height > 0, value.width <= 3840, value.height <= 2400,
                  value.data.count <= 8 * 1024 * 1024, value.data.starts(with: [0xff, 0xd8]),
                  let source = CGImageSourceCreateWithData(value.data as CFData, nil),
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  properties[kCGImagePropertyPixelWidth] as? Int == value.width, properties[kCGImagePropertyPixelHeight] as? Int == value.height,
                  let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
            else { throw URLError(.cannotDecodeContentData) }
            self.image = image
            display = value.display
            stamp = value.stamp
        }
    }

    enum Ending: String, Decodable, Sendable { case stopped, off, revoked, bridge }
    enum Event: Sendable { case status(Status), frame(Frame), handBack, end(Ending?) }

    struct Point: Encodable, Equatable, Sendable {
        let x, y: Double
    }

    struct Viewport: Sendable {
        let size: CGSize
        let rect: CGRect
        let offset: CGSize

        init(size: CGSize, image: CGSize, zoom: CGFloat = 1, offset: CGSize = .zero) {
            self.size = size
            let scale = min(size.width / image.width, size.height / image.height) * zoom
            let width = image.width * scale, height = image.height * scale
            let dx = max(0, (width - size.width) / 2), dy = max(0, (height - size.height) / 2)
            self.offset = CGSize(width: min(dx, max(-dx, offset.width)), height: min(dy, max(-dy, offset.height)))
            rect = CGRect(x: (size.width - width) / 2 + self.offset.width, y: (size.height - height) / 2 + self.offset.height,
                          width: width, height: height)
        }

        func location(_ point: CGPoint) -> Point? {
            guard rect.width > 0, rect.height > 0, CGRect(origin: .zero, size: size).contains(point), rect.contains(point) else { return nil }
            return Point(x: (point.x - rect.minX) / rect.width, y: (point.y - rect.minY) / rect.height)
        }

        func bounds(for mark: Mark, in frame: Frame) -> CGRect? {
            guard mark.expires > .now, frame.display == mark.guide.display, frame.stamp == mark.guide.stamp else { return nil }
            let box = mark.box
            let result = CGRect(x: rect.minX + box.minX * rect.width, y: rect.minY + box.minY * rect.height,
                                width: box.width * rect.width, height: box.height * rect.height)
            guard !result.isEmpty, CGRect(origin: .zero, size: size).contains(result.insetBy(dx: -3, dy: -3)) else { return nil }
            return result
        }
    }

    enum Input: Encodable, Sendable {
        case key(String), text(String)
        case modifiers([String])
        case tap(x: Double, y: Double, display: Int?)
        case secondClick(Point, display: Int?)
        case move(Point, display: Int?)
        case scroll(Point, dx: Double, dy: Double, display: Int?)
        case gesture(from: Point, to: Point?, duration: Double, display: Int?)

        private enum Field: CodingKey { case type, key, text, display, x, y, deltaX, deltaY, kind, button, clicks, modifiers, held, events }
        private struct Touch: Encodable { let kind: String; let at: Double; let points: [Point] }

        func encode(to encoder: Encoder) throws {
            var body = encoder.container(keyedBy: Field.self)
            func location(_ type: String, _ point: Point, _ id: Int?) throws {
                try body.encode(type, forKey: .type)
                try body.encode(point.x, forKey: .x)
                try body.encode(point.y, forKey: .y)
                try body.encodeIfPresent(id, forKey: .display)
            }
            switch self {
            case .key(let key):
                try body.encode("key", forKey: .type)
                try body.encode(key, forKey: .key)
            case .text(let text):
                try body.encode("text", forKey: .type)
                try body.encode(text, forKey: .text)
            case .modifiers(let held):
                try body.encode("modifiers", forKey: .type)
                try body.encode(held, forKey: .held)
            case let .tap(x, y, display):
                try location("tap", Point(x: x, y: y), display)
            case let .secondClick(point, display):
                try location("tap", point, display)
                try body.encode(2, forKey: .clicks)
            case let .move(point, display):
                try location("mouse", point, display)
                try body.encode("move", forKey: .kind)
                try body.encode("none", forKey: .button)
                try body.encode(0, forKey: .clicks)
                try body.encode(0, forKey: .modifiers)
            case let .scroll(point, dx, dy, display):
                try location("scroll", point, display)
                try body.encode(dx, forKey: .deltaX)
                try body.encode(dy, forKey: .deltaY)
            case let .gesture(from, to, duration, display):
                var touches = [Touch(kind: "start", at: 0, points: [from])]
                if let to { touches.append(Touch(kind: "move", at: duration, points: [to])) }
                touches.append(Touch(kind: "end", at: duration, points: []))
                try body.encode("touch", forKey: .type)
                try body.encodeIfPresent(display, forKey: .display)
                try body.encode(touches, forKey: .events)
            }
        }
    }

    let api: ComputerAPI
    let epoch: Int

    func status() async throws -> Status {
        let data = try await api.request("GET", "/api/computer", timeout: 10, contentEpoch: epoch)
        return try JSONDecoder().decode(Status.self, from: data)
    }

    func point(_ label: String, on guide: Guide) async throws -> Mark {
        struct Query: Encodable { let reference, task, stamp, label: String; let display: Int }
        struct Result: Decodable {
            let reference, task, stamp: String
            let display: Int
            let x, y, width, height, remaining: Double
        }
        let text = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf16.count <= 160 else { throw HostProbeError.incompatible }
        let query = Query(reference: guide.reference, task: guide.target.task, stamp: guide.stamp, label: text, display: guide.display)
        try Task.checkCancellation()
        let started = ContinuousClock.now
        let data = try await api.request("POST", "/api/computer/screen/guide", body: JSONEncoder().encode(query),
                                         contentType: "application/json", timeout: 3, contentEpoch: epoch, screen: (guide.target.viewer, false))
        try Task.checkCancellation()
        let value = try JSONDecoder().decode(Result.self, from: data)
        guard value.reference == guide.reference, value.task == guide.target.task, value.stamp == guide.stamp, value.display == guide.display,
              value.x >= 0, value.y >= 0, value.width > 0, value.height > 0, value.x + value.width <= 1, value.y + value.height <= 1,
              value.remaining > 0, value.remaining <= 6000 else { throw HostProbeError.incompatible }
        let expires = min(started + .milliseconds(value.remaining), ContinuousClock.now + .milliseconds(2500))
        guard expires > .now else { throw URLError(.timedOut) }
        return Mark(guide: guide, label: text, box: CGRect(x: value.x, y: value.y, width: value.width, height: value.height), expires: expires)
    }

    @concurrent func watch(phone: Bool, receive: @escaping @MainActor @Sendable (Event) async throws -> Bool) async throws {
        try await api.screenEvents(phone: phone, epoch: epoch) { name, data in
            let event: Event
            switch name {
            case "status":
                let state = try JSONDecoder().decode(Status.self, from: data)
                guard !state.local, let viewer = state.viewer, UUID(uuidString: viewer) != nil,
                      state.control != nil else { throw HostProbeError.incompatible }
                event = .status(state)
            case "frame": event = .frame(try Frame(data))
            case "control": event = .handBack
            case "end":
                struct End: Decodable { let reason: Ending? }
                event = .end(try? JSONDecoder().decode(End.self, from: data).reason)
            default: return true
            }
            try Task.checkCancellation()
            return try await receive(event)
        }
    }

    private struct Receipt: Decodable { let ok, unlocked: Bool? }

    private func post(_ action: String, _ body: some Encodable, state: Status) async throws {
        guard let viewer = state.viewer, !state.local else { throw HostProbeError.incompatible }
        try Task.checkCancellation()
        let reply = try await api.request(action == "control" ? "PUT" : "POST", "/api/computer/screen/" + action,
                                          body: JSONEncoder().encode(body), contentType: "application/json", timeout: 6,
                                          contentEpoch: epoch, screen: (viewer, state.locked))
        let result = try JSONDecoder().decode(Receipt.self, from: reply)
        guard action == "unlock" ? result.unlocked == true : result.ok == true else { throw URLError(.badServerResponse) }
    }

    func control(_ on: Bool, state: Status) async throws {
        guard !on || state.canControl else { throw HostProbeError.incompatible }
        try await post("control", ["on": on], state: state)
    }

    func send(_ input: Input, state: Status) async throws {
        guard state.canControl, state.control == true else { throw HostProbeError.incompatible }
        try await post("input", input, state: state)
    }

    func handBack(state: Status) async throws {
        guard state.control == true, state.agent?.state == "paused", let reference = state.handBack else { throw HostProbeError.incompatible }
        try await post("hand-back", ["reference": reference], state: state)
    }

    func unlock(state: Status) async throws {
        guard state.locked, state.control == true, state.canControl, let reference = state.quickUnlock else { throw HostProbeError.incompatible }
        try await post("unlock", ["reference": reference], state: state)
    }
}
