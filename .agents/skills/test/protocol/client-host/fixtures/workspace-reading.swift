import AVFoundation
import Foundation

@main struct ReadingJourney {
    struct Input: Decodable {
        let origin: URL
        let cookie, connection: String
        let chat: Int
    }

    static func main() async throws {
        let input = try JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let pieces = input.cookie.split(separator: "=", maxSplits: 1)
        guard HostAddress.isLoopback(input.origin), pieces.count == 2,
              let cookie = HTTPCookie(properties: [.originURL: input.origin, .path: "/", .name: String(pieces[0]), .value: String(pieces[1])])
        else { throw HostProbeError.wrongHost }
        let client = try await WorkspaceClient.connect(ComputerAPI(origin: input.origin, cookies: [cookie], caFingerprint: nil),
                                                       expectedConnection: input.connection)
        let chat = try await client.chat(input.chat)
        guard let offer = try await client.readingOffer(), offer.voice == "river",
              let request = chat.requests.first, let first = request.body.first,
              let target = chat.target(for: first), let sender = request.header.flatMap({ chat.target(for: $0) }) else {
            throw WorkspaceClient.Issue.incompatible
        }
        do {
            _ = try await client.readingPart(sender, answer: request.replyText, offer: offer, index: 0)
            preconditionFailure("Read the sender instead of the answer")
        } catch WorkspaceClient.Issue.incompatible {}
        let (media, count) = try await client.readingPart(target, answer: request.replyText, offer: offer, index: 0)
        precondition(count == 1 && !media.video && abs(media.duration - 3) < 0.01)
        guard let track = try await media.asset.loadTracks(withMediaType: .audio).first else { throw WorkspaceClient.Issue.preview }
        let reader = try AVAssetReader(asset: media.asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
        reader.add(output)
        precondition(reader.startReading() && output.copyNextSampleBuffer() != nil)
        reader.cancelReading()
        withExtendedLifetime(media) {}
        for step in 1...4 {
            do {
                _ = try await client.readingPart(target, answer: request.replyText, offer: offer, index: 0)
                preconditionFailure("Accepted an invalid speech response at step \(step)")
            } catch WorkspaceClient.Issue.preview where step <= 2 {
            } catch let error as URLError where step == 3 && error.code == .dataLengthExceedsMaximum {
            } catch let error as ComputerAPI.Failure where step == 4 && error.status == 302 {}
        }
        print("Verified original speech")
    }
}
