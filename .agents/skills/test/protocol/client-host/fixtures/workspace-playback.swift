import AVFoundation
import Foundation

@main
struct PlaybackJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection: String
        let original: WorkspaceClient.LibraryFile
        let replaced: Bool
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        guard HostAddress.isLoopback(input.origin), let path = input.original.path else { throw HostProbeError.wrongHost }
        let pieces = input.cookie.split(separator: "=", maxSplits: 1)
        let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pieces[0]), .value: String(pieces[1])])!
        let client = try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                       expectedConnection: input.connection)
        if input.replaced {
            do {
                _ = try await client.media(path, source: .library(.documents, input.original))
                preconditionFailure("Rebound a removed selection to identical bytes at the old path")
            } catch WorkspaceClient.Issue.preview {}
            print("rejected")
            return
        }
        let rows = try await client.collection(.documents)
        guard let selected = rows.rows.first(where: { $0.id == input.original.id })?.libraryFile else { throw WorkspaceClient.Issue.incompatible }
        let request = UUID()
        let found = try await client.search("Station", request: request)
        guard let hit = found.items.first(where: { $0.kind == "file" && $0.source?.path == path }) else { throw WorkspaceClient.Issue.incompatible }
        for source in [WorkspaceClient.MediaSource.library(.documents, selected), .search(hit.id), .attachment] {
            let media = try await client.media(path, source: source)
            precondition(!media.video && abs(media.duration - 3) < 0.01)
            precondition(!media.asset.url.isFileURL && media.asset.url.host != input.origin.host)
            precondition(media.asset.referenceRestrictions == .forbidAll)
            let tracks = try await media.asset.loadTracks(withMediaType: .audio)
            guard let track = tracks.first else { throw WorkspaceClient.Issue.preview }
            let reader = try AVAssetReader(asset: media.asset)
            let sink = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
            reader.add(sink)
            precondition(reader.startReading() && sink.copyNextSampleBuffer() != nil)
            reader.cancelReading()
            withExtendedLifetime(media) {}
        }
        try await client.releaseSearch(request)
        do {
            _ = try await client.media(path, source: .search(hit.id))
            preconditionFailure("Loaded an expired Search reference")
        } catch let error as ComputerAPI.Failure where error.status == 404 {}
        for invalid in ["../Other.mp4", "track.m3u8", "artifacts/Other.mp4", "artifacts/List.m4a", "artifacts/Damaged.wav", "artifacts/Too large.wav"] {
            do {
                _ = try await client.media(invalid, source: .attachment)
                preconditionFailure("Played an unsupported or oversized source")
            } catch WorkspaceClient.Issue.preview {}
        }
        print("verified")
    }
}
