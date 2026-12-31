import CoreGraphics
import Foundation
import UniformTypeIdentifiers

extension WorkspaceClient {
    nonisolated struct CodingOffer: Equatable, Sendable { var runs = false, changes = false, reviews = false, keep = false }

    nonisolated struct ReviewCard: Decodable, Equatable, Sendable {
        enum Outcome: String, Decodable, Sendable {
            case completed, stopped, failed
            init(from decoder: Decoder) throws { self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed }
        }
        enum Verdict: String, Codable, Sendable {
            case approved, changes, skipped
            init(from decoder: Decoder) throws { self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .skipped }
        }
        enum Branch: Equatable, Sendable { case named(String), detached }
        struct Repository: Decodable, Equatable, Sendable {
            let folder: String
            let inside: String?
            let branch: Branch?
            private enum Field: CodingKey { case folder, inside, branch }

            init(from decoder: Decoder) throws {
                let row = try decoder.container(keyedBy: Field.self)
                folder = try row.decode(String.self, forKey: .folder)
                inside = try row.decodeIfPresent(String.self, forKey: .inside)
                branch = row.contains(.branch) ? try row.decode(String?.self, forKey: .branch).map(Branch.named) ?? .detached : nil
            }
        }
        struct Ran: Decodable, Equatable, Sendable {
            struct Last: Decodable, Equatable, Sendable { let purpose, state: String; let exitCode: Int? }
            let total, failed: Int
            let last: Last?
        }
        struct Picture: Decodable, Equatable, Sendable { let page: String; let at: Double; let commit: String?; let problems: Int? }
        struct Kept: Decodable, Equatable, Sendable { let at: Double; let main: String }
        struct Answer: Decodable, Equatable, Sendable { let verdict: Verdict; let at: Double; let comment: String?; let comments: Int? }

        let entry: Int
        let at: Double
        let outcome: Outcome
        let repos: [Repository]
        let commits, files, added, deleted, uncommitted: Int
        let ran: Ran
        let seen: [Picture]?
        let kept: Kept?
        let quiet: Bool?
        let answer: Answer?

        var name: String { repos.first?.inside?.split(separator: "/").last.map(String.init) ?? repos.first?.folder ?? "" }
        var asks: Bool { quiet != true && answer == nil }
        var offersKeep: Bool {
            guard answer?.verdict == .approved, kept == nil, outcome == .completed, repos.count == 1, commits > 0,
                  case .named(let branch) = repos[0].branch else { return false }
            return branch != "main" && branch != "master"
        }
    }

    nonisolated struct ReviewNote: Codable, Equatable, Sendable { let path, text: String }

    nonisolated enum KeepPlan: Decodable, Equatable, Sendable {
        struct Move: Decodable, Equatable, Sendable {
            struct Commit: Decodable, Equatable, Sendable { let subject: String }
            let main, branch, from, to: String
            let commits: [Commit]
            let moreCommits, files, added, deleted: Int
            var total: Int { commits.count + moreCommits }
        }
        case ready(Move), blocked(String)
        private enum Field: CodingKey { case state, reason }

        init(from decoder: Decoder) throws {
            let row = try decoder.container(keyedBy: Field.self)
            self = try row.decode(String.self, forKey: .state) == "blocked" ? .blocked(try row.decode(String.self, forKey: .reason)) : .ready(try Move(from: decoder))
        }
    }

    private nonisolated struct Done: Decodable {}
    private nonisolated static func path(_ entry: Int, in chat: Int, _ rest: String = "") -> String { "conversations/\(chat)/review/\(entry)\(rest)" }

    nonisolated func answerReview(_ entry: Int, in chat: Int, _ verdict: ReviewCard.Verdict, comment: String = "", notes: [ReviewNote] = []) async throws {
        struct Answer: Encodable { let verdict: ReviewCard.Verdict; let comment: String?; let comments: [ReviewNote]? }
        let _: Done = try await write("POST", Self.path(entry, in: chat), Answer(verdict: verdict, comment: comment.isEmpty ? nil : comment, comments: notes.isEmpty ? nil : notes))
    }

    nonisolated func stopReviews() async throws {
        let _: Done = try await write("PUT", "permissions", ["scope": "action", "id": "ox.code.review", "policy": "allow"])
    }

    nonisolated func keepPlan(_ entry: Int, in chat: Int) async throws -> KeepPlan { try await get(Self.path(entry, in: chat, "/keep")) }

    nonisolated func keepReview(_ entry: Int, in chat: Int, from main: String) async throws {
        let _: Done = try await write("POST", Self.path(entry, in: chat, "/keep"), ["from": main])
    }

    nonisolated func reviewPicture(_ number: Int, of entry: Int, in chat: Int, full: Bool = false) async throws -> CGImage {
        try Self.decodePicture(await bytes(Self.path(entry, in: chat, "/picture/\(number)" + (full ? "?size=full" : ""))), expected: .png, thumbnailSize: full ? 2560 : 512)
    }
}

extension WorkspaceClient.Block {
    nonisolated var review: WorkspaceClient.ReviewCard? { kind.items?.first?.reviewCard }
}
