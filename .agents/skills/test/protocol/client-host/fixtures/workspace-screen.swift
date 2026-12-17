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
            for key in ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Meta+k"] {
                try await client.send(.key(key), state: observed)
            }
            try await client.send(.text("Hello 你好"), state: observed)
            try await client.control(false, state: observed)
            return false
        }
        precondition(frame && observed?.control == true)
    }
}
