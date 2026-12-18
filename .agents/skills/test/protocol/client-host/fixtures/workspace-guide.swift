import Foundation

@main
struct GuideJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, ready: String
        let chat: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let ready = URL(fileURLWithPath: input.ready)
        guard HostAddress.isLoopback(input.origin), ready.lastPathComponent == "watching",
              ready.deletingLastPathComponent().lastPathComponent.hasPrefix("native-guide-") else { throw HostProbeError.wrongHost }
        let pair = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pair[0]), .value: String(pair[1])])!
        let client = WorkspaceScreenClient(api: ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil), epoch: 0)
        var status: WorkspaceScreenClient.Status?
        var main: WorkspaceScreenClient.Frame?
        var other: WorkspaceScreenClient.Frame?
        var waiting = false
        try await client.watch(phone: true) { event in
            switch event {
            case .status(let next): status = next
            case .frame(let picture):
                if picture.display == 1 { main = picture } else { other = picture }
            default: throw HostProbeError.incompatible
            }
            guard let main, let other, let status else { return true }
            if !waiting {
                try Data().write(to: ready, options: .withoutOverwriting)
                waiting = true
            }
            guard let guide = status.guideTarget, guide.stamp == main.stamp else { return true }
            precondition(guide.chat == input.chat && guide.display == main.display)
            for label in ["Series", "Password", "Covered field"] {
                do {
                    _ = try await client.point(label, on: guide)
                    preconditionFailure("Unverified position")
                } catch let error as ComputerAPI.Failure where error.status == 409 {}
            }
            let mark = try await client.point("Legend position", on: guide)
            let size = CGSize(width: 400, height: 640)
            let picture = CGSize(width: main.width, height: main.height)
            let fit = WorkspaceScreenClient.Viewport(size: size, image: picture)
            let zoom = WorkspaceScreenClient.Viewport(size: size, image: picture, zoom: 2, offset: CGSize(width: 20, height: 0))
            let clipped = WorkspaceScreenClient.Viewport(size: size, image: picture, zoom: 2, offset: CGSize(width: -180, height: 0))
            guard let first = fit.bounds(for: mark, in: main), let second = zoom.bounds(for: mark, in: main) else {
                throw WorkspaceClient.Issue.incompatible
            }
            precondition(abs(first.midX - 180) < 1 && abs(first.midY - 320) < 1 && abs(first.width - 120) < 1 && abs(first.height - 25) < 1)
            precondition(abs(second.midX - 180) < 1 && abs(second.midY - 320) < 1 && abs(second.width - 240) < 1)
            precondition(fit.bounds(for: mark, in: other) == nil && clipped.bounds(for: mark, in: main) == nil)
            precondition(mark.expires > .now && mark.expires <= ContinuousClock.now + .milliseconds(2500))
            try await Task.sleep(until: mark.expires, clock: .continuous)
            precondition(fit.bounds(for: mark, in: main) == nil)
            return false
        }
        print("matched")
    }
}
