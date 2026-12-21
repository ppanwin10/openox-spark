import Foundation

extension WorkspaceClient {
    nonisolated struct ChatService: Identifiable, Equatable, Sendable {
        let scope: NativeScope
        let conversation: Int?
        let domain, name, identity, proof: String
        let saved, attached: Bool
        var id: String { domain }

        static func mention(in text: String) -> String? {
            let tail = text.suffix(42)
            guard let at = tail.lastIndex(of: "@") else { return nil }
            if at != tail.startIndex {
                let before = tail[tail.index(before: at)]
                guard before.isWhitespace || ("\u{3000}"..."\u{9fff}").contains(before) || ("\u{ff00}"..."\u{ffef}").contains(before) else { return nil }
            }
            let query = tail[tail.index(after: at)...]
            guard query.utf16.count <= 40, !query.contains(where: \.isWhitespace) else { return nil }
            return String(query)
        }

        static func suggestions(_ entries: [Self], matching query: String) -> [Self] {
            let matches = entries.filter { item in
                !item.attached && (query.isEmpty || item.name.localizedCaseInsensitiveContains(query) || item.domain.localizedCaseInsensitiveContains(query))
            }
            return Array(matches.sorted {
                if $0.saved != $1.saved { return $0.saved }
                return $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }.prefix(40))
        }
    }

    nonisolated func chatServices(in id: Int?, attachedOnly: Bool = false) async throws -> [ChatService] {
        struct Page: Decodable {
            struct Row: Decodable {
                let domain, name: String
                let available, saved: Bool
                let attached: Bool?
                let identity, proof: String?
            }
            let nativeServices: NativeScope
            let conversation: Int?
            let services: [Row]
        }
        guard !attachedOnly || id != nil else { throw Issue.incompatible }
        let path = "services?native=1" + (id.map { "&conversation=\($0)" } ?? "") + (attachedOnly ? "&attached=1" : "")
        let page: Page = try await get(path)
        try checkScope(page.nativeServices)
        guard page.conversation == id, page.services.count <= 1000,
              Set(page.services.map(\.domain)).count == page.services.count else { throw Issue.incompatible }
        return try page.services.compactMap { row in
            guard (id == nil) == (row.attached == nil), !attachedOnly || row.attached == true else { throw Issue.incompatible }
            if !row.available && row.attached != true { return nil }
            guard row.available, !row.name.isEmpty, !row.domain.isEmpty, row.domain != ".", row.domain != "..",
                  !row.domain.contains("/"), !row.domain.contains("\\"),
                  let identity = row.identity, let proof = row.proof, identity.utf8.count == 64, proof.utf8.count == 64,
                  identity.allSatisfy(\.isHexDigit), proof.allSatisfy(\.isHexDigit) else { throw Issue.incompatible }
            return ChatService(scope: page.nativeServices, conversation: id, domain: row.domain, name: row.name,
                               identity: identity, proof: proof, saved: row.saved, attached: row.attached == true)
        }
    }

    nonisolated func bindServices(_ pending: [ChatService], to id: Int) async throws -> [ChatService] {
        for item in pending { try checkScope(item.scope) }
        guard !pending.isEmpty, Set(pending.map(\.domain)).count == pending.count else { throw Issue.incompatible }
        let current = try await chatServices(in: id)
        guard !current.contains(where: \.attached) else { throw Issue.incompatible }
        return try pending.map { original in
            guard original.conversation == nil, !original.attached,
                  let item = current.first(where: { $0.domain == original.domain && $0.identity == original.identity }) else {
                throw Issue.incompatible
            }
            return item
        }
    }

    nonisolated func setService(_ item: ChatService, attached: Bool, in id: Int) async throws -> [ChatService] {
        struct Edit: Encodable {
            let nativeEdit: NativeScope
            let attached: Bool
            let expectedProof: String
        }
        struct Receipt: Decodable {
            let conversation: Int
            let domain: String
            let attached: Bool
        }
        try checkScope(item.scope)
        guard item.conversation == id, item.attached != attached else { throw Issue.incompatible }
        let path = "services/\(ComputerAPI.segment(item.domain))/attach?conversation=\(id)"
        let receipt: Receipt = try await write("PUT", path, Edit(nativeEdit: item.scope, attached: attached, expectedProof: item.proof))
        guard receipt.conversation == id, receipt.domain == item.domain, receipt.attached == attached else { throw Issue.unconfirmed }
        let current = try await chatServices(in: id, attachedOnly: true)
        let result = current.first { $0.domain == item.domain }
        guard attached ? result?.identity == item.identity : result == nil else { throw Issue.unconfirmed }
        return current
    }
}
