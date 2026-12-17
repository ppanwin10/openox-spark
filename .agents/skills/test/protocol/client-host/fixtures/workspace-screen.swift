import Foundation

@main
struct ScreenJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie: String
        let display: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin) else { throw HostProbeError.wrongHost }
        let pair = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
        let api = ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil)
        let client = WorkspaceScreenClient(api: api, epoch: 0)
        let status = try await client.status()
        precondition(status.canWatch && !status.local && status.viewer == nil)
        var observed: WorkspaceScreenClient.Status?
        var frame = false
        try await client.watch(phone: true) { event in
            switch event {
            case .status(let next):
                if observed == nil { precondition(next.control == false && next.viewer != nil) }
                observed = next
            case .frame(let picture):
                precondition(picture.width == 64 && picture.height == 40 && picture.display == input.display)
                frame = true
            default: preconditionFailure("Unexpected viewer event")
            }
            guard let observed, frame else { return true }
            if observed.control != true {
                try await client.control(true, state: observed)
                return true
            }
            try await client.send(.tap(x: 0.25, y: 0.5, display: input.display), state: observed)
            for key in ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ControlOrMeta+k"] {
                try await client.send(.key(key), state: observed)
            }
            try await client.send(.text("Hello 你好"), state: observed)
            let bounds = CGSize(width: 320, height: 480)
            let viewport = WorkspaceScreenClient.Viewport(size: bounds, image: CGSize(width: 64, height: 40))
            precondition(viewport.location(CGPoint(x: 80, y: 139)) == nil)
            let point = viewport.location(CGPoint(x: 80, y: 240))!
            let end = viewport.location(CGPoint(x: 160, y: 270))!
            precondition(point.x == 0.25 && point.y == 0.5)
            try await client.send(.modifiers(["Shift"]), state: observed)
            try await client.send(.secondClick(point, display: input.display), state: observed)
            try await client.send(.modifiers([]), state: observed)
            try await client.send(.gesture(from: point, to: end, duration: 720, display: input.display), state: observed)
            try await client.send(.gesture(from: point, to: nil, duration: 650, display: input.display), state: observed)
            try await client.send(.scroll(point, dx: 1, dy: -2, display: input.display), state: observed)
            try await client.control(false, state: observed)
            return false
        }
        precondition(frame && observed?.control == true)
    }
}
