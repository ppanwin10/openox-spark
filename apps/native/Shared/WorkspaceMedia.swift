import AVFoundation
import Foundation
import UniformTypeIdentifiers

nonisolated struct WorkspaceMedia: Sendable {
    static let limit = 32 * 1024 * 1024
    let asset: AVURLAsset
    let duration: Double
    let video: Bool
    private let source: Bytes

    static func supports(_ path: String) -> Bool {
        WorkspaceClient.Document.validPath(path) &&
            ["mp4", "mov", "m4a", "wav", "mp3"].contains((path as NSString).pathExtension.lowercased())
    }

    static func isVideo(_ path: String) -> Bool {
        ["mp4", "mov"].contains((path as NSString).pathExtension.lowercased())
    }

    init(path: String, data: Data) async throws {
        let ext = (path as NSString).pathExtension.lowercased()
        guard Self.supports(path), (16...Self.limit).contains(data.count),
              let type = UTType(filenameExtension: ext), let mime = type.preferredMIMEType,
              let url = URL(string: "workspace-media://preview/\(UUID().uuidString).\(ext)") else { throw WorkspaceClient.Issue.preview }
        switch ext {
        case "wav":
            guard data.starts(with: "RIFF".utf8), data[8..<12].elementsEqual("WAVE".utf8) else { throw WorkspaceClient.Issue.preview }
        case "mp3":
            guard data.starts(with: "ID3".utf8) || data[0] == 0xff && data[1] & 0xe0 == 0xe0 else { throw WorkspaceClient.Issue.preview }
        default:
            guard data[4..<8].elementsEqual("ftyp".utf8) else { throw WorkspaceClient.Issue.preview }
        }
        let source = Bytes(url: url, type: type, data: data)
        let asset = AVURLAsset(url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue,
                                                 AVURLAssetOverrideMIMETypeKey: mime])
        asset.resourceLoader.setDelegate(source, queue: DispatchQueue(label: "workspace.media.read"))
        let video = Self.isVideo(path)
        do {
            let (playable, protected, length) = try await asset.load(.isPlayable, .hasProtectedContent, .duration)
            guard playable, !protected, length.seconds.isFinite, length.seconds > 0 else { throw WorkspaceClient.Issue.preview }
            let tracks = try await asset.loadTracks(withMediaType: .video)
            if video {
                guard tracks.count == 1, let track = tracks.first else { throw WorkspaceClient.Issue.preview }
                let size = try await track.load(.naturalSize)
                guard (1...4096).contains(size.width), (1...4096).contains(size.height) else { throw WorkspaceClient.Issue.preview }
            } else {
                guard tracks.isEmpty, try await !asset.loadTracks(withMediaType: .audio).isEmpty else { throw WorkspaceClient.Issue.preview }
            }
            try Task.checkCancellation()
            self.source = source
            self.asset = asset
            self.duration = length.seconds
            self.video = video
        } catch {
            asset.cancelLoading()
            try Task.checkCancellation()
            throw WorkspaceClient.Issue.preview
        }
    }

    private final class Bytes: NSObject, AVAssetResourceLoaderDelegate, Sendable {
        let url: URL
        let type: UTType
        let data: Data

        init(url: URL, type: UTType, data: Data) {
            self.url = url
            self.type = type
            self.data = data
        }

        func resourceLoader(_ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
            guard request.request.url == url else { return false }
            if let info = request.contentInformationRequest {
                info.contentType = type.identifier
                info.contentLength = Int64(data.count)
                info.isByteRangeAccessSupported = true
            }
            if let bytes = request.dataRequest {
                let offset = Int(bytes.requestedOffset), start = Int(bytes.currentOffset)
                guard offset >= 0, start >= offset, start <= data.count, bytes.requestedLength >= 0 else {
                    request.finishLoading(with: URLError(.badServerResponse))
                    return true
                }
                let end = bytes.requestsAllDataToEndOfResource ? data.count : offset + min(bytes.requestedLength, data.count - offset)
                if start < end { bytes.respond(with: data[start..<end]) }
            }
            request.finishLoading()
            return true
        }
    }
}

extension WorkspaceClient {
    nonisolated func voiceSample(_ voice: ReadingVoice, in list: ReadingVoices) async throws -> WorkspaceMedia {
        let data = try await sampleBytes(voice, in: list, limit: WorkspaceMedia.limit)
        let audio = try await WorkspaceMedia(path: "sample.wav", data: data)
        try Task.checkCancellation()
        return audio
    }

    nonisolated func readingPart(_ target: MessageTarget, answer: String, offer: ReadingOffer, index: Int) async throws -> (WorkspaceMedia, Int) {
        let (bytes, count) = try await readingBytes(target, answer: answer, offer: offer, index: index, limit: WorkspaceMedia.limit)
        let audio = try await WorkspaceMedia(path: "reply.wav", data: bytes)
        try Task.checkCancellation()
        return (audio, count)
    }

    nonisolated enum MediaSource: Sendable {
        case attachment, search(String), library(Page, LibraryFile)
    }

    nonisolated func media(_ path: String, source: MediaSource) async throws -> WorkspaceMedia {
        guard WorkspaceMedia.supports(path), chatScope != nil else { throw Issue.preview }
        try await verifyAccessScope(permissions: false)
        let bytes: Data
        switch source {
        case .attachment:
            bytes = try await mediaBytes(path, limit: WorkspaceMedia.limit)
        case .search(let id):
            guard let target = UUID(uuidString: id) else { throw Issue.preview }
            bytes = try await mediaBytes(path, limit: WorkspaceMedia.limit, searchTarget: target)
        case .library(let category, let original):
            guard [.documents, .videos, .podcasts, .system].contains(category), !original.missing,
                  original.path == path, let size = original.size, (1...Int64(WorkspaceMedia.limit)).contains(size),
                  let digest = original.sha256, original.name.utf16.count <= 200 else { throw Issue.preview }
            bytes = try await mediaBytes(path, limit: Int(size))
            guard bytes.count == size, Self.digest(bytes) == digest else { throw Issue.preview }
            let list: Listing = try await get("library?category=\(category.rawValue)&limit=100&q=" + ComputerAPI.segment(original.name))
            guard list.available == true, list.items?.contains(where: {
                !$0.missing && $0.id == original.id && $0.path == path && $0.size == size && $0.sha256 == digest
            }) == true else { throw Issue.preview }
        }
        try Task.checkCancellation()
        let result = try await WorkspaceMedia(path: path, data: bytes)
        try await verifyAccessScope(permissions: false)
        return result
    }
}
