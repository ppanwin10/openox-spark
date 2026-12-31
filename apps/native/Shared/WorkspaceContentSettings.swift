import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// Decision 0313: Settings › Data controls: what goes where, archived chats, what other devices brought, and importing, exporting and deleting all of it
/// (apps/linux/web/data-controls.ts, combine.ts).
struct SettingsData: View {
    enum Place: Equatable { case root, use, archived, combined, `import`, export, reset, proof }

    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var place = Place.root
    @State private var overview: Overview?
    @State private var problem: (any Error)?
    @State private var asked: String?
    @State private var attempt = 0

    nonisolated struct Overview: Decodable, Sendable {
        struct Collector: Decodable, Sendable { let available, sending: Bool }
        let version, epoch: Int
        let profileId: String
        let resetPending: Bool
        let collector: Collector
        let caller: WorkspaceClient.NativeScope?
    }
    private var checked: Bool { desk.sealed && desk.has("dataSettings") }
    /// An import or a deletion whose end isn't known.
    private var intent: [String: String]? { desk.session.settings.requests["data"] }

    var body: some View {
        Group {
            switch place {
            case .root: SettingsPage(title: SettingsPlace.data.title(ui), back: back) { root }
            case .use: SettingsPage(title: ui["dcContentUse"], back: home) { use }
            case .archived: SettingsArchived(leave: home)
            case .combined: SettingsCombined(leave: home)
            case .import: SettingsImport(leave: home) { place = .proof }
            case .export: SettingsPage(title: ui["dcExport"], back: home) { SettingsExport() }
            case .reset: SettingsReset(leave: home) { place = .proof }
            case .proof: SettingsDataProof(leave: home)
            }
        }
        .task(id: "\(attempt) \(desk.state != nil)") { if place == .root { await load() } }
        .onAppear { asked = asked ?? desk.take("review") }
    }

    private func home() {
        place = .root
        attempt += 1
    }

    private func load() async {
        guard let state = desk.state else { return }
        do {
            let next: Overview = try await desk.client.get(checked ? "data-controls?review=1" : "data-controls")
            guard next.version == 1, next.profileId == state.profile.id, !next.collector.available, !next.collector.sending, !checked || next.caller == desk.client.nativeScope else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
            guard !Task.isCancelled else { return }
            (overview, problem) = (next, nil)
            let ask = asked
            asked = nil
            if intent != nil, attempt == 0 { place = .proof; return }
            guard !next.resetPending, intent == nil else { return }
            switch ask {
            case "import": place = .import
            case "export": place = .export
            case "combined" where desk.has("combine"): place = .combined
            case "archived": place = .archived
            default: break
            }
        } catch { if !Task.isCancelled { problem = error } }
    }

    // MARK: The first page

    @ViewBuilder private var root: some View {
        if let problem {
            SettingsDataProblem(problem).padding(.top, 16)
            Button(ui["museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44)).padding(.top, 16).accessibilityIdentifier("workspace.data-retry")
            if desk.has("offlineCopy") { copy }
        } else if let overview {
            if overview.resetPending { Text(verbatim: ui["dcResetPending"]).pageText(14, 21).fixedSize(horizontal: false, vertical: true).padding(.vertical, 14).accessibilityIdentifier("workspace.data-reset-pending") }
            privacy
            SettingsCard {
                HStack(spacing: 12) {
                    Text(verbatim: ui["dcTraining"]).pageText(14, 20).frame(maxWidth: .infinity, alignment: .leading)
                    Toggle(ui["dcTraining"], isOn: .constant(false)).labelsHidden().toggleStyle(SettingsSwitch()).disabled(true).help(ui["dcTrainingPlain"]).accessibilityIdentifier("workspace.data-training")
                }
                .padding(.horizontal, 18).padding(.vertical, 16).frame(minHeight: 64).settingsLine()
            }
            .padding(.top, 24)
            SettingsFootnote(ui["dcTrainingPlain"], size: 12, line: 17, inset: 12)
            SettingsCard {
                SettingsDrill(title: ui["appArchivedChats"], id: "data-archived", height: 50.5) { place = .archived }
                if desk.has("combine") { SettingsDrill(title: ui["combineListTitle"], id: "data-combined", height: 50.5) { place = .combined } }
                SettingsDrill(title: ui["dcImport"], id: "data-import", height: 50.5) { place = .import }
                SettingsDrill(title: ui["dcExport"], id: "data-export", height: 50.5) { place = .export }
            }
            .disabled(overview.resetPending).padding(.top, 24)
            if desk.has("offlineCopy") { copy.padding(.top, 24) }
            Button { place = .reset } label: {
                Text(verbatim: ui["dcReset"]).pageText(14, 20).foregroundStyle(Theme.settingsDataDanger).frame(maxWidth: .infinity, minHeight: 56, alignment: .leading).padding(.horizontal, 18)
                    .background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16, style: .circular)).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).disabled(overview.resetPending).padding(.top, 24).accessibilityIdentifier("workspace.data-reset")
            SettingsFootnote(ui["dcResetBodyPlain"], size: 12, line: 17, inset: 12)
            if intent != nil { Button(ui["dcVerify"]) { place = .proof }.buttonStyle(SettingsButtonStyle(height: 44)).padding(.top, 14).accessibilityIdentifier("workspace.data-verify-pending") }
        } else { SettingsDataWaiting(ui["personalLoading"]) }
    }

    private var privacy: some View {
        HStack(alignment: .top, spacing: 12) {
            GlyphIcon("shield", size: 24).padding(.top, 3)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: ui["dcPrivacy"]).pageText(14, 20)
                Text(verbatim: ui["dcPrivacyBodyPlain"]).pageText(12, 17).foregroundStyle(Theme.settingsNote).fixedSize(horizontal: false, vertical: true)
                Button { place = .use } label: { Text(verbatim: ui["dcLearnMore"]).pageText(12, 17).foregroundStyle(Color(light: 0x0064D4, dark: 0x82BEFF)).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle()) }
                    .buttonStyle(WorkspacePress()).padding(.bottom, -13).accessibilityIdentifier("workspace.data-learn-more")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 20).padding(.vertical, 14).background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
    }

    /// This window keeps nothing of the Host on this device. What the old version left here goes with "Clear".
    private var copy: some View { SettingsDeviceCopy() }

    private var use: some View {
        VStack(alignment: .leading, spacing: 20) {
            SettingsDataSection(ui["dcStaysTitle"], ui["dcStaysBody", ["host": desk.state?.host.id ?? ""]])
            SettingsDataSection(ui["dcSentTitle"], ui["dcSentBody"])
            SettingsDataSection(ui["dcNotSentTitle"], ui["dcNotSentBody"])
            SettingsDataSection(ui["dcPasswordsTitle"], ui["dcPasswordsBody"])
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.data-use-details")
    }
}

extension Theme {
    static let settingsDataDanger = Color(light: 0xC82438, dark: 0xFF94A0)
}

struct SettingsDataNote: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(verbatim: text).pageText(13, 19).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true) }
}

private struct SettingsDataSection: View {
    let title, text: String
    init(_ title: String, _ text: String) { (self.title, self.text) = (title, text) }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).pageText(14, 20, .semibold).accessibilityAddTraits(.isHeader)
            SettingsDataNote(text)
        }
    }
}

private struct SettingsDataProblem: View {
    let error: any Error
    init(_ error: any Error) { self.error = error }
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        Text(verbatim: SettingsFailure(error, ui).sentence).pageText(14, 20).foregroundStyle(Theme.settingsDanger).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.data-error")
    }
}

private struct SettingsDataWaiting: View {
    let text: String
    init(_ text: String) { self.text = text }
    @Environment(SettingsDesk.self) private var desk
    var body: some View {
        HStack(spacing: 12) { OxLoader().foregroundStyle(desk.session.palette.fill); Text(verbatim: text).pageText(14, 21) }
            .frame(minHeight: 44).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.data-loading")
    }
}

/// Words that open below a line.
struct SettingsDetails<Content: View>: View {
    let title, id: String
    @ViewBuilder let content: () -> Content
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { open.toggle() } label: {
                HStack(spacing: 0) {
                    SettingsFoldMark(open: open)
                    Text(verbatim: title).pageText(14, 20)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Theme.workspaceSecondary).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(open ? "1" : "0").accessibilityIdentifier("workspace.\(id)")
            if open { content() }
        }
        .padding(.top, 11).overlay(alignment: .top) { Theme.settingsRule.frame(height: 1).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

private struct SettingsDataScope: View {
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            SettingsDataSection(ui["dcIncludedPlain"], ui["dcIncludedPlainBody"])
            SettingsDataSection(ui["dcKeptPlain"], ui["dcKeptPlainBody"])
            SettingsDataNote(ui["dcNotBackupPlain"])
        }
    }
}

// MARK: - What is on this device

private struct SettingsDeviceCopy: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var there = false
    @State private var clearing = false

    var body: some View {
        let host = desk.state?.host.id ?? ""
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: ui["dataCopyTitle"]).pageText(14, 20)
                Text(verbatim: ui.spaced(ui["dataCopyBody", ["host": host]])).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                Text(verbatim: desk.session.savedChat.map { ui.when($0.date) } ?? ui["dataCopyNone"]).pageText(12, 17).foregroundStyle(Theme.settingsNote).padding(.top, 2).accessibilityIdentifier("workspace.data-copy-meta")
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if there { Button(ui["dataCopyClear"]) { clear() }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).settingsDisabled(clearing).accessibilityIdentifier("workspace.data-copy-clear") }
        }
        .padding(.horizontal, 18).padding(.vertical, 16).background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.data-device-copy")
        .onAppear { there = SettingsOldCopy.exists(desk.session.host) }
    }

    private func clear() {
        Task {
            // What waits to be sent there goes with it.
            let words = desk.session.outbox == .waiting ? ui["dataCopyClearEditsOne", ["machine": ui[desk.state?.host.platform == "darwin" ? "connMachineMac" : "connMachineComputer"]]] : ui["dataCopyClearBody", ["host": desk.state?.host.id ?? ""]]
            guard await desk.stage.ask(ui["dataCopyClearTitle"], ui.spaced(words), confirm: ui["dataCopyClear"], danger: true, id: "data-copy-clear-confirm") else { return }
            clearing = true
            await SettingsOldCopy.clear(desk.session.host)
            (clearing, there) = (false, false)
            desk.stage.say(ui["dataCopyCleared"])
        }
    }
}

// MARK: - Archived chats

private struct SettingsArchived: View {
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var chats: [WorkspaceClient.ArchivedChat]?
    @State private var problem: (any Error)?
    /// Unarchived, perhaps: nothing else is done until that is known.
    @State private var unsure: WorkspaceClient.ArchivedChat?
    @State private var busy = false
    @State private var attempt = 0

    var body: some View {
        SettingsPage(title: ui["appArchivedChats"], back: leave) {
            if let problem {
                SettingsDataProblem(problem).padding(.vertical, 16)
                if let unsure { Button(ui["feedCheckRun"]) { check(unsure) }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(busy).accessibilityIdentifier("workspace.data-archive-check") }
                else if chats == nil { Button(ui["museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.data-retry") }
            }
            if let chats {
                if chats.isEmpty { SettingsDataNote(ui["appNoArchived"]).accessibilityIdentifier("workspace.archived-empty") }
                else {
                    VStack(spacing: 0) { ForEach(chats, content: row) }.padding(.vertical, 4)
                        .overlay(alignment: .top) { Theme.settingsCard.frame(height: 5).allowsHitTesting(false) }
                        .background(Theme.settingsCard).clipShape(RoundedRectangle(cornerRadius: 16, style: .circular)).settingsDisabled(busy || unsure != nil)
                        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.archived-list")
                }
            } else if problem == nil { SettingsDataWaiting(ui["personalLoading"]) }
        }
        .task(id: attempt) {
            do { let next = try await desk.client.archivedChats(); if !Task.isCancelled { (chats, problem, unsure) = (next, nil, nil) } }
            catch { if !Task.isCancelled { problem = error } }
        }
    }

    private func row(_ chat: WorkspaceClient.ArchivedChat) -> some View {
        let title = chat.title.isEmpty ? ui["untitled"] : chat.title, time = ui.ago(Double(chat.activity))
        return HStack(spacing: 4) {
            Button { open(chat) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: title).pageText(14, 20)
                    Text(verbatim: time).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                    if chat.review == nil { Text(verbatim: ui["dcArchiveReadOnly"]).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 16).padding(.vertical, 10).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityLabel("\(title). \(ui["appArchivedOn", ["date": time]])").accessibilityIdentifier("workspace.archived-open.\(chat.id)")
            mark("unarchive", ui["appUnarchive"], title, "archived-unarchive.\(chat.id)", off: chat.review == nil) { restore(chat) }
            mark("trash", ui["delete"], title, "archived-delete.\(chat.id)", off: chat.review == nil, danger: true) { remove(chat) }
        }
        .padding(.vertical, 4).padding(.trailing, 8).settingsLine()
    }

    private func mark(_ glyph: String, _ label: String, _ title: String, _ id: String, off: Bool, danger: Bool = false, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { GlyphIcon(glyph, size: 20).foregroundStyle(danger ? Theme.settingsDanger : Theme.settingsText).frame(width: 44, height: 44).contentShape(Rectangle()) }
            .buttonStyle(WorkspacePress()).disabled(off).help(label).accessibilityLabel("\(label): \(title)").accessibilityIdentifier("workspace.\(id)")
    }

    private func open(_ chat: WorkspaceClient.ArchivedChat) {
        guard desk.idle else { return }
        desk.close()
        desk.session.select(.side(chat.id))
    }

    private func restore(_ chat: WorkspaceClient.ArchivedChat) {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await desk.keep { try await desk.client.unarchive(chat) }
                desk.stage.say(ui["appUnarchived"])
                attempt += 1
            } catch { (problem, unsure) = (SettingsForm.Refusal(ui["dcArchiveUnconfirmed"]), chat) }
        }
    }

    private func check(_ chat: WorkspaceClient.ArchivedChat) {
        busy = true
        Task {
            defer { busy = false }
            do {
                desk.stage.say(ui[try await desk.client.isUnarchived(chat) ? "appUnarchived" : "dcStillArchived"])
                attempt += 1
            } catch { problem = error }
        }
    }

    private func remove(_ chat: WorkspaceClient.ArchivedChat) {
        nonisolated struct Receipt: Decodable { let review: WorkspaceClient.SideReview; let deleted: Bool? }
        guard let review = chat.review else { return }
        let desk = desk, ui = ui
        Task {
            guard await desk.stage.form(ui["appDeleteSideTitle"], message: ui["appDeleteSideBody"], fields: [], confirm: { ui["delete"] }, danger: true, id: "archived-delete-confirm", submit: { _ in
                let receipt: Receipt = try await desk.keep {
                    try await desk.client.change("DELETE", "conversations/\(chat.id)/archived", ["review": ["scope": .scope(review.scope), "id": .number(review.id), "revision": .text(review.revision)], "confirm": true])
                }
                guard receipt.review == review, receipt.deleted == true else { throw SettingsForm.Refusal(ui["dcUnverified"]) }
            }) else { return }
            desk.stage.say(ui["appDeleted"])
            attempt += 1
        }
    }
}

// MARK: - Importing memory

private struct SettingsImport: View {
    let leave: () -> Void
    let sent: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var stage: String?
    @State private var file: String?
    @State private var preview: Preview?
    @State private var facts: [String: String] = [:]
    @State private var reading = false
    @State private var saving = false
    @State private var problem: (any Error)?
    @FocusState private var focused: String?

    nonisolated struct Preview: Decodable, Sendable {
        struct Source: Decodable, Identifiable, Sendable { let id, role, text, label: String }
        let token: String
        let sources: [Source]
        let excludedMessages: Int
    }

    private var valid: Bool {
        (1...20).contains(facts.count) && facts.values.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf16.count <= 1_000 && !$0.contains(where: \.isNewline) && !$0.contains("\0") }
    }

    var body: some View {
        SettingsPage(title: ui["dcImport"], back: leave) {
            VStack(alignment: .leading, spacing: 0) {
                SettingsDataNote(ui["dcImportPlain"])
                VStack(alignment: .leading, spacing: 12) {
                    Button(ui["chooseFile"]) { choose() }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(reading || saving).accessibilityIdentifier("workspace.data-choose-file")
                    if let file { SettingsDataNote(file).accessibilityIdentifier("workspace.data-import-source") }
                }
                .padding(17).frame(maxWidth: .infinity, alignment: .leading)
                .overlay { RoundedRectangle(cornerRadius: 12, style: .circular).inset(by: 0.5).stroke(Theme.settingsRule, style: StrokeStyle(lineWidth: 1, dash: [3, 2])).allowsHitTesting(false) }
                .padding(.vertical, 16)
                SettingsDetails(title: ui["dcSupportedFiles"], id: "data-import-limits") { SettingsDataNote(ui["dcImportLimitsPlain"]) }
                if reading { SettingsDataWaiting(ui["dcReading"]) }
                if let preview { sources(preview).padding(.top, 14) }
                if let problem { SettingsDataProblem(problem).padding(.top, 16) }
                HStack(spacing: 10) {
                    Button(ui["cancel"], action: leave).buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(saving).accessibilityIdentifier("workspace.data-import-cancel")
                    Button(ui["dcAddToReview"], action: commit).buttonStyle(SettingsButtonStyle(kind: .primary, height: 44, accent: desk.session.palette)).settingsDisabled(!valid || saving || reading).accessibilityIdentifier("workspace.data-import-save")
                }
                .padding(.top, 20)
            }
        }
        .onAppear { desk.session.settings.requests["data"] = nil }
        .onDisappear { drop() }
    }

    @ViewBuilder private func sources(_ preview: Preview) -> some View {
        SettingsDataNote(ui["dcPreviewPlain"])
        SettingsDataNote(ui["dcExcludedTurns", ["count": ui.count(preview.excludedMessages)]]).padding(.top, 14)
        LazyVStack(spacing: 14) {
            ForEach(preview.sources) { source in
                let on = facts[source.id] != nil
                VStack(alignment: .leading, spacing: 0) {
                    Button { pick(source) } label: {
                        HStack(spacing: 12) {
                            SettingsCheck(on: on, accent: desk.session.palette)
                            Text(verbatim: source.label).pageText(13, 19.5).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityHint(ui["dcSelectFact"]).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("workspace.data-source-select.\(source.id)")
                    Text(verbatim: source.text).pageText(13, 19).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8).padding(.bottom, 14)
                    if on {
                        SettingsInput(label: ui["dcFact"], text: Binding(get: { facts[source.id] ?? "" }, set: { facts[source.id] = $0 }), limit: 1_000, back: Color(light: 0xFFFFFF, dark: 0x333435), id: "data-fact.\(source.id)", focused: $focused)
                    }
                }
                .padding(16).background(Color(light: 0xEAEAEA, dark: 0x414344), in: RoundedRectangle(cornerRadius: 12, style: .circular))
            }
        }
        .settingsDisabled(saving).padding(.vertical, 14).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.data-preview")
    }

    private func pick(_ source: Preview.Source) {
        if facts.removeValue(forKey: source.id) != nil { return }
        let text = source.text.trimmingCharacters(in: .whitespacesAndNewlines)
        facts[source.id] = text.utf16.count <= 1_000 && !text.contains(where: \.isNewline) ? text : ""
        focused = "data-fact.\(source.id)"
    }

    /// What the Host still holds of a file nobody went on with.
    private func drop() {
        guard let id = stage else { return }
        stage = nil
        let client = desk.client
        Task { let _: WorkspaceClient.Anything? = try? await client.change("DELETE", "data-controls/imports/\(id)") }
    }

    private func choose() {
        Task {
            guard let url = await desk.pick([.plainText, .zip] + ["md", "conversation"].compactMap { UTType(filenameExtension: $0) }), !reading else { return }
            drop()
            (facts, preview, file, problem, reading) = ([:], nil, nil, nil, true)
            let id = UUID().uuidString.lowercased(), name = url.lastPathComponent
            stage = id
            defer { reading = false }
            do {
                let open = url.startAccessingSecurityScopedResource()
                defer { if open { url.stopAccessingSecurityScopedResource() } }
                let named = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
                let next = try JSONDecoder().decode(Preview.self, from: try await desk.keep { try await desk.client.exchange("POST", "data-controls/imports?name=\(named)&stageId=\(id)", file: url, timeout: 60) })
                guard stage == id, next.token == id, next.sources.count <= 2_000, next.sources.allSatisfy({ ["user", "owner"].contains($0.role) && $0.id.hasPrefix("source-") }) else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
                (file, preview) = (name, next)
            } catch { if stage == id { problem = error } }
        }
    }

    private func commit() {
        guard let id = stage, valid, !saving else { return }
        let request = UUID().uuidString.lowercased(), chosen = (preview?.sources ?? []).compactMap { source in facts[source.id].map { (source.id, $0) } }
        let list = chosen.map { SettingsPayload.object(["sourceId": .text($0.0), "text": .text($0.1)]) }
        desk.session.settings.requests["data"] = ["kind": "import", "requestId": request]
        saving = true
        problem = nil
        Task {
            do {
                let receipt: SettingsDataProof.Imported = try await desk.keep { try await desk.client.change("POST", "data-controls/imports/\(id)/candidates", ["requestId": .text(request), "confirm": true, "facts": .list(list)]) }
                guard receipt.requestId == request, receipt.outcome == "committed", receipt.candidates.count == list.count else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
                stage = nil
                sent()
            } catch {
                saving = false
                if let failure = error as? ComputerAPI.Failure, (400..<500).contains(failure.status) {
                    desk.session.settings.requests["data"] = nil
                    problem = error
                } else { sent() }
            }
        }
    }
}

/// The page's small box to tick.
struct SettingsCheck: View {
    let on: Bool
    var accent = WorkspaceAppearance.Accent.auto
    var body: some View {
        RoundedRectangle(cornerRadius: 3, style: .circular).fill(on ? accent.fill : Color(light: 0xFFFFFF, dark: 0x3B3B3B))
            .overlay { if on { GlyphIcon("check", size: 14).foregroundStyle(accent.ink) } else { RoundedRectangle(cornerRadius: 3, style: .circular).strokeBorder(Color(light: 0x767676, dark: 0x858585)) } }
            .frame(width: 18, height: 18).accessibilityHidden(true)
    }
}

// MARK: - A copy of everything

private struct SettingsExport: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var busy = false
    @State private var status = ""
    @State private var problem: (any Error)?

    var body: some View {
        SettingsDataNote(ui["dcExportPlain"])
        Button(ui["dcDownloadPlain"]) { start() }.buttonStyle(SettingsButtonStyle(kind: .primary, height: 44, accent: desk.session.palette)).settingsDisabled(busy).padding(.top, 14).accessibilityIdentifier("workspace.data-export-download")
        if !status.isEmpty { Text(verbatim: status).pageText(14, 20).fixedSize(horizontal: false, vertical: true).padding(.top, 16).accessibilityIdentifier("workspace.data-download-state") }
        if let problem { SettingsDataProblem(problem).padding(.top, 16) }
        SettingsDetails(title: ui["dcWhatsIncluded"], id: "data-export-scope") {
            VStack(alignment: .leading, spacing: 14) { SettingsDataScope(); SettingsDataNote(ui["dcExportLimitsPlain"]).padding(.bottom, 14) }
        }
        .padding(.top, 16)
    }

    private func start() {
        (busy, problem, status) = (true, nil, ui["dcPreparingPlain"])
        Task {
            defer { busy = false }
            do {
                let data = try await desk.keep { try await desk.client.exchange("POST", "data-controls/exports", body: Data("{}".utf8), type: "application/json", timeout: 300) }
                status = await desk.save(data, name: "OpenOx-content.zip") ? ui["dcDownloadStartedPlain"] : ""
            } catch { status = ""; if desk.current { problem = error } }
        }
    }
}

// MARK: - Deleting everything

private struct SettingsReset: View {
    let leave: () -> Void
    let sent: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var prepared: Prepared?
    @State private var phrase = ""
    @State private var busy = false
    @State private var refused = false
    @State private var problem: (any Error)?
    @State private var attempt = 0
    @FocusState private var focused: String?

    nonisolated struct Summary: Decodable, Sendable { let deleted, kept: [String: Int] }
    nonisolated struct Prepared: Decodable, Sendable { let requestId, confirmationId, inventory, profileId: String; let epoch: Int; let summary: Summary }

    var body: some View {
        SettingsPage(title: ui["dcReset"], back: leave) {
            if let prepared {
                SettingsDataNote(ui["dcResetPlain", ["name": desk.state?.profile.name ?? ""]])
                SettingsDataCounts(title: ui["dcWillDelete"], values: prepared.summary.deleted, id: "data-delete-counts").padding(.top, 14)
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: ui["dcPhrasePlain"]).pageText(13, 18, .medium).foregroundStyle(Theme.workspaceSecondary)
                    SettingsInput(label: ui["dcPhrasePlain"], text: $phrase, id: "data-reset-phrase", focused: $focused).settingsDisabled(busy || refused)
                }
                .padding(.top, 24)
                if let problem { SettingsDataProblem(problem).padding(.top, 16) }
                HStack(spacing: 10) {
                    Button(ui["cancel"], action: leave).buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(busy).accessibilityIdentifier("workspace.data-reset-cancel")
                    if refused { Button(ui["dcReloadSummary"]) { again() }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.data-reset-reload") }
                    Button(ui["dcConfirmResetPlain"], action: submit).buttonStyle(SettingsButtonStyle(kind: .danger, height: 44, inset: 17, red: (Color(light: 0xB82036, dark: 0xB82036), Color(light: 0xB82036, dark: 0xFF94A0)))).settingsDisabled(phrase != "RESET" || busy).accessibilityIdentifier("workspace.data-reset-confirm")
                }
                .padding(.top, 20)
                SettingsDetails(title: ui["dcWhatStays"], id: "data-reset-scope") {
                    SettingsDataCounts(title: nil, values: prepared.summary.kept, id: "data-keep-counts").padding(.bottom, 16)
                    SettingsDataScope().padding(.bottom, 14)
                }
                .padding(.top, 12)
            } else if let problem {
                SettingsDataProblem(problem).padding(.vertical, 16)
                Button(ui["museRetry"]) { again() }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.data-reset-reload")
            } else { SettingsDataWaiting(ui["dcReadingSummaryPlain"]) }
        }
        .task(id: attempt) {
            do {
                let next: Prepared = try await desk.client.change("POST", "data-controls/resets", ["requestId": .text(UUID().uuidString.lowercased())])
                guard UUID(uuidString: next.requestId) != nil, UUID(uuidString: next.confirmationId) != nil, next.profileId == desk.client.connection else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
                if Task.isCancelled { drop(next) } else { (prepared, problem) = (next, nil) }
            } catch { if !Task.isCancelled { problem = error } }
        }
        .onDisappear { if let prepared, !busy { drop(prepared) } }
    }

    private func drop(_ prepared: Prepared) {
        let client = desk.client
        Task { let _: WorkspaceClient.Anything? = try? await client.change("DELETE", "data-controls/resets/\(prepared.requestId)") }
    }

    private func again() {
        if let prepared { drop(prepared) }
        (prepared, phrase, problem, refused) = (nil, "", nil, false)
        attempt += 1
    }

    private func submit() {
        guard let prepared, phrase == "RESET", !busy else { return }
        desk.session.settings.requests["data"] = ["kind": "reset", "requestId": prepared.requestId]
        (busy, problem) = (true, nil)
        Task {
            do {
                let receipt: SettingsDataProof.Deleted = try await desk.keep {
                    try await desk.client.change("POST", "data-controls/resets/\(prepared.requestId)/confirm", ["confirmationId": .text(prepared.confirmationId), "inventory": .text(prepared.inventory), "profileId": .text(prepared.profileId),
                                                                                                                 "epoch": .number(prepared.epoch), "confirm": true, "phrase": "RESET"])
                }
                guard receipt.requestId == prepared.requestId, receipt.complete else { throw SettingsForm.Refusal(ui["dcUnverified"]) }
                sent()
            } catch {
                if let failure = error as? ComputerAPI.Failure, (400..<500).contains(failure.status) {
                    desk.session.settings.requests["data"] = nil
                    (busy, refused, phrase, problem) = (false, true, "", error)
                } else { sent() }
            }
        }
    }
}

private struct SettingsDataCounts: View {
    let title: String?
    let values: [String: Int]
    let id: String
    /// The page gives these headings no letters of its own when it shows the end of a reset.
    var plain = false
    @Environment(\.workspaceStrings) private var ui
    private static let order = ["conversations", "tasks", "files", "todos", "notices", "review", "watches", "goals", "spaces", "discoveryItems", "approvalHistory", "schedules", "credentials", "profileIdentity", "HostSettings", "devices", "reviewSettings"]

    var body: some View {
        let keys = values.keys.sorted { (Self.order.firstIndex(of: $0) ?? 99, $0) < (Self.order.firstIndex(of: $1) ?? 99, $1) }
        VStack(alignment: .leading, spacing: plain ? 18.6 : 8) {
            if let title { Text(verbatim: title).pageText(14, plain ? 21 : 20, plain ? .bold : .semibold).accessibilityAddTraits(.isHeader) }
            Grid(alignment: .topLeading, horizontalSpacing: 20, verticalSpacing: 8) {
                ForEach(keys, id: \.self) { key in
                    GridRow {
                        Text(verbatim: name(key)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading)
                        Text(verbatim: String(values[key] ?? 0)).pageText(13, 18).monospacedDigit()
                    }
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.\(id)")
    }

    private func name(_ key: String) -> String {
        switch key {
        case "conversations": ui["dcChatsPlain"]
        case "tasks": ui["dcTasksPlain"]
        case "files": ui["files"]
        case "todos": ui["dcTodos"]
        case "notices": ui["notifications"]
        case "review": ui["dcReview"]
        case "watches": ui["dcWatches"]
        case "goals": ui["museGoals"]
        case "spaces": ui["museLibrary"]
        case "discoveryItems": ui["dcDiscovery"]
        case "approvalHistory": ui["museApprovals"]
        case "schedules": ui["dcSchedules"]
        case "credentials": ui["dcCredentials"]
        case "profileIdentity": ui["dcWorkspaceIdentity"]
        case "HostSettings": ui["dcSettings"]
        case "devices": ui["devices"]
        case "reviewSettings": ui["dcReviewSettings"]
        default: key
        }
    }
}

// MARK: - What came of it

struct SettingsDataProof: View {
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var status = ""
    @State private var imported: Imported?
    @State private var deleted: Deleted?
    @State private var problem: (any Error)?
    @State private var busy = true
    @State private var attempt = 0
    @State private var mine: [String: String]?

    nonisolated struct Imported: Decodable, Sendable {
        struct Candidate: Decodable, Identifiable, Sendable {
            struct Fact: Decodable, Sendable { let type, text: String }
            struct Origin: Decodable, Sendable { let kind: String }
            let id, status: String
            let data: Fact
            let origin: Origin
        }
        let requestId, outcome: String
        let candidates: [Candidate]
    }
    nonisolated struct Deleted: Decodable, Sendable {
        struct Progress: Decodable, Sendable { let recorded, total: Int }
        struct Summary: Decodable, Sendable { let deleted, kept: [String: Int] }
        let requestId: String
        let complete, confirmed: Bool
        let summary: Summary?
        let progress: Progress?
    }

    var body: some View {
        let importing = mine?["kind"] != "reset"
        SettingsPage(title: ui[importing ? "dcImportResult" : "dcResetResult"], back: leave) {
            Text(verbatim: status).pageText(14, 20).fixedSize(horizontal: false, vertical: true).padding(.top, 16).accessibilityIdentifier("workspace.data-outcome")
            if let imported { list(imported).padding(.top, 16) }
            if let deleted { counts(deleted).padding(.top, 16) }
            if let problem { SettingsDataProblem(problem).padding(.top, 16) }
            HStack(spacing: 10) {
                Button(ui["dcVerify"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44)).settingsDisabled(busy).accessibilityIdentifier("workspace.data-verify")
                Button(ui["dcClearVerification"]) { desk.session.settings.requests["data"] = nil; leave() }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.data-clear-verification")
            }
            .padding(.top, 20)
        }
        .task(id: attempt) { await read() }
    }

    private func read() async {
        mine = mine ?? desk.session.settings.requests["data"]
        guard let mine, let request = mine["requestId"] else { leave(); return }
        (busy, problem, status) = (true, nil, ui["dcVerifying"])
        do {
            if mine["kind"] == "reset" {
                let found: Deleted = try await desk.client.get("data-controls/resets/\(request)")
                guard found.requestId == request else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
                (deleted, status) = (found, ui[found.complete ? "dcResetComplete" : found.confirmed ? "dcResetIncomplete" : "dcNotConfirmed"])
            } else {
                let found: Imported = try await desk.client.get("data-controls/imports/requests/\(request)")
                guard found.requestId == request, ["committed", "deleted", "unconfirmed"].contains(found.outcome), found.candidates.allSatisfy({ $0.data.type == "memory" && $0.origin.kind == "manual" }) else { throw SettingsForm.Refusal(ui["personalDataInvalid"]) }
                (imported, status) = (found, ui[found.outcome == "committed" ? "dcDraftsVerified" : found.outcome == "deleted" ? "dcDraftsDeleted" : "dcNotConfirmed"])
            }
        } catch { if !Task.isCancelled { (problem, status) = (error, ui["dcUnverified"]) } }
        busy = false
    }

    private func list(_ found: Imported) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(found.candidates) { candidate in
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: candidate.data.text).pageText(14, 20).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 12) {
                        Text(verbatim: ui.host(candidate.status)).pageText(13, 19.5).foregroundStyle(Theme.settingsNote).frame(maxWidth: .infinity, alignment: .leading)
                        Button(ui["dcReviewOriginal"]) { desk.leave(to: "memory/suggestions/\(candidate.id)") }.buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.data-review.\(candidate.id)")
                    }
                }
                .padding(16).background(Color(light: 0xEAEAEA, dark: 0x414344), in: RoundedRectangle(cornerRadius: 12, style: .circular))
            }
            SettingsDataNote(ui["dcPublishIndividually"])
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.data-import-result")
    }

    private func counts(_ found: Deleted) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let progress = found.progress { SettingsDataNote(ui["dcResetProgress", ["done": ui.count(progress.recorded), "total": ui.count(progress.total)]]).padding(.bottom, found.summary == nil ? 14 : 18.6) }
            if let summary = found.summary {
                SettingsDataCounts(title: ui[found.complete ? "dcDeleted" : "dcWillDelete"], values: summary.deleted, id: "data-delete-counts", plain: true).padding(.top, found.progress == nil ? 2.6 : 0).padding(.bottom, 24)
                SettingsDataCounts(title: ui["dcKept"], values: summary.kept, id: "data-keep-counts", plain: true).padding(.bottom, 24)
            }
            SettingsDataNote(ui["dcResetRecovery"]).padding(.bottom, 14)
            SettingsDataScope()
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.data-reset-result")
    }
}

// MARK: - What the old version kept here

/// The old version kept an encrypted copy of what it read in a web store of its own. Nothing here reads it; it can only go.
enum SettingsOldCopy {
    static func exists(_ host: HostRecord) -> Bool { FileManager.default.fileExists(atPath: OfflineShell.folder(for: host.id).appending(path: "copy").path) }

    static func clear(_ host: HostRecord) async {
        await WebsiteData.store(for: host.id).removeData(ofTypes: [WKWebsiteDataTypeIndexedDBDatabases], modifiedSince: .distantPast)
        OfflineShell.setCopy(false, for: host)
    }
}

// MARK: - What other devices brought

nonisolated struct SettingsMerge: Decodable, Identifiable, Sendable {
    struct Added: Decodable, Sendable { let chats, goals, todos, reminders, keys: Int; let skills: Int? }
    struct Difference: Decodable, Sendable {
        struct Updated: Decodable, Sendable { let goals, todos: Int; let chats, skills: Int? }
        struct Chats: Decodable, Sendable { let messages, chats: Int }
        let updated: Updated
        let chats: Chats?
    }
    struct Receipt: Decodable, Sendable { let added: Added; let review: Int; let away: WorkspaceClient.Anything?; let difference: Difference? }
    struct Device: Decodable, Sendable { let name, kind: String }
    struct Plan: Decodable, Sendable {
        struct Item: Decodable, Sendable { let kind, title: String; let count: Int?; let reason, device: String? }
        let removes, stays: [Item]
        let keys: [String]
        let shared: [Item]?
    }
    let `import`, state: String
    let device: Device
    let committedAt, undoUntil, undoneAt: Double?
    let receipt: Receipt?
    let canUndo: Bool
    let stopped: Bool?
    var id: String { `import` }
}

/// How a merge is told, in the page's words.
struct SettingsMergeWords {
    let ui: WorkspaceStrings
    private var chinese: Bool { ui.code == "zh-Hans" }

    func list(_ parts: [String]) -> String { ui.spaced(parts.formatted(.list(type: .and).locale(Locale(identifier: chinese ? "zh-CN" : "en-GB")))) }
    /// `one` and `many` are the page's words for it.
    func count(_ value: Int, _ one: String, _ many: String) -> String { (value == 1 ? one : many).replacingOccurrences(of: "{count}", with: String(value)) }
    func of(_ kind: String, _ value: Int) -> String {
        switch kind {
        case "chats": count(value, ui["combineChatsOne"], ui["combineChats"])
        case "goals": count(value, ui["combineGoalsOne"], ui["combineGoals"])
        case "todos": count(value, ui["combineTodosOne"], ui["combineTodos"])
        case "reminders": count(value, ui["combineRemindersOne"], ui["combineReminders"])
        case "keys": count(value, ui["combineKeysOne"], ui["combineKeys"])
        case "memories": count(value, ui["combineMemoriesOne"], ui["combineMemories"])
        case "suggestions": count(value, ui["combineSuggestionsOne"], ui["combineSuggestions"])
        default: count(value, ui["combineSkillsOne"], ui["combineSkills"])
        }
    }
    func day(_ time: Double) -> String { Date(timeIntervalSince1970: time / 1_000).formatted(Date.FormatStyle(locale: ui.formatLocale).month(.abbreviated).day()) }
    func moment(_ time: Double) -> String { Date(timeIntervalSince1970: time / 1_000).formatted(Date.FormatStyle(locale: ui.formatLocale).month(.abbreviated).day().hour().minute()) }

    /// Reminders are to-dos with a time, so they are counted apart from the others.
    func added(_ value: SettingsMerge.Added) -> [String] {
        [("chats", value.chats), ("goals", value.goals), ("todos", value.todos - value.reminders), ("reminders", value.reminders), ("skills", value.skills ?? 0), ("keys", value.keys)].filter { $0.1 > 0 }.map { of($0.0, $0.1) }
    }
    func updated(_ value: SettingsMerge.Difference?) -> [String] {
        value.map { [("goals", $0.updated.goals), ("todos", $0.updated.todos), ("chats", $0.updated.chats ?? 0), ("skills", $0.updated.skills ?? 0)].filter { $0.1 > 0 }.map { of($0.0, $0.1) } } ?? []
    }
}

private struct SettingsCombined: View {
    let leave: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var merges: [SettingsMerge]?
    @State private var problem: (any Error)?
    @State private var busy: String?
    @State private var attempt = 0
    private var words: SettingsMergeWords { SettingsMergeWords(ui: ui) }

    var body: some View {
        SettingsPage(title: ui["combineListTitle"], back: leave) {
            if let problem {
                SettingsDataProblem(problem).padding(.vertical, 16)
                Button(ui["museRetry"]) { attempt += 1 }.buttonStyle(SettingsButtonStyle(height: 44)).accessibilityIdentifier("workspace.data-retry")
            } else if let merges {
                SettingsDataNote(ui["combineListNote"])
                if merges.isEmpty { SettingsDataNote(ui["combineListEmpty"]).padding(.top, 14).accessibilityIdentifier("workspace.combined-empty") }
                else { SettingsCard { ForEach(merges, content: row) }.padding(.top, 14).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.combined-list") }
            } else { SettingsDataWaiting(ui["personalLoading"]) }
        }
        .task(id: attempt) {
            nonisolated struct List: Decodable { let imports: [SettingsMerge] }
            do { let list: List = try await desk.client.get("combine/imports"); if !Task.isCancelled { (merges, problem) = (list.imports, nil) } }
            catch { if !Task.isCancelled { problem = error } }
        }
    }

    private func row(_ merge: SettingsMerge) -> some View {
        let parts = merge.receipt.map { words.added($0.added) + ($0.review > 0 ? [words.count($0.review, ui["combineReviewOne"], ui["combineReview"])] : []) } ?? []
        let updated = words.updated(merge.receipt?.difference), brought = merge.receipt?.difference?.chats.flatMap { $0.messages > 0 ? $0 : nil }
        let detail = [merge.committedAt.map(words.moment) ?? "", parts.isEmpty ? "" : words.list(parts),
                      brought.map { ui.spaced(ui["combineBroughtRow", ["messages": words.count($0.messages, ui["combineNewMessagesOne"], ui["combineNewMessages"]), "chats": words.of("chats", $0.chats)]]) } ?? "",
                      updated.isEmpty ? "" : ui.spaced(ui["combineUpdatedRow", ["list": words.list(updated)]])].filter { !$0.isEmpty }.joined(separator: " · ")
        let stopped = merge.state == "committing" && merge.stopped == true
        let state = merge.state == "undone" ? ui["combineUndoneOn", ["date": words.day(merge.undoneAt ?? Date().timeIntervalSince1970 * 1_000)]] : merge.state == "committing" ? ui[stopped ? "combineStopped" : "combineWorking"]
            : ["undoing", "cancelling"].contains(merge.state) ? ui["combineUndoing"] : merge.canUndo ? nil : ui["combineUndoEnded"]
        return VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: merge.device.name).pageText(14, 20)
                Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                if let state { Text(verbatim: state).pageText(12, 17).foregroundStyle(Theme.settingsNote).accessibilityIdentifier("workspace.combined-state.\(merge.id)") }
            }
            .fixedSize(horizontal: false, vertical: true)
            if merge.canUndo, let until = merge.undoUntil { key(ui["combineUndoUntil", ["date": words.day(until)]], "combined-undo.\(merge.id)", merge) { undo(merge) } }
            if stopped {
                HStack(spacing: 8) {
                    key(ui["combineStoppedRetry"], "combined-retry.\(merge.id)", merge) { finish(merge, again: true) }
                    key(ui["combineStoppedCancel"], "combined-cancel.\(merge.id)", merge) { finish(merge, again: false) }
                }
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading).settingsLine()
    }

    private func key(_ title: String, _ id: String, _ merge: SettingsMerge, _ run: @escaping () -> Void) -> some View {
        Button(title, action: run).buttonStyle(SettingsButtonStyle(small: true, height: 44, back: Theme.settingsText.opacity(0.08))).settingsDisabled(busy == merge.id).accessibilityIdentifier("workspace.\(id)")
    }

    private func undo(_ merge: SettingsMerge) {
        nonisolated enum Answer: Decodable {
            case plan(SettingsMerge.Plan), undone
            init(from decoder: Decoder) throws {
                enum Key: CodingKey { case state }
                self = try decoder.container(keyedBy: Key.self).contains(.state) ? .undone : .plan(SettingsMerge.Plan(from: decoder))
            }
        }
        nonisolated struct Done: Decodable { struct Kept: Decodable { let reason: String? }; let kept: [Kept]? }
        let path = "combine/imports/\(merge.id)/undo", mac = desk.state?.host.platform == "darwin"
        busy = merge.id
        Task {
            defer { busy = nil }
            do {
                guard case .plan(let plan) = try await desk.keep({ try await desk.client.change("POST", path) as Answer }) else { attempt += 1; return }
                let message = merge.receipt?.away != nil ? ui["combineUndoAwayBody", ["machine": ui[mac ? "connMachineMac" : "connMachineComputer"]]] : ui["combineUndoBody", ["device": merge.device.name]]
                guard await desk.stage.form(ui["combineUndoTitle"], message: ui.spaced(message), content: AnyView(SettingsUndoList(plan: plan)), fields: [], confirm: { [ui] in ui["combineUndo"] }, danger: true, id: "combine-undo-dialog", submit: { _ in }) else { return }
                let done: Done = try await desk.keep { try await desk.client.change("POST", path, ["confirm": true]) }
                let used = done.kept?.filter { $0.reason == "inUse" }.count ?? 0, changed = (done.kept?.count ?? 0) - used
                desk.stage.say([changed > 0 ? words.count(changed, ui["combineUndoneKeptOne"], ui["combineUndoneKept"]) : ui["combineUndone"], used > 0 ? words.count(used, ui["combineUndoneInUseOne"], ui["combineUndoneInUse"]) : ""]
                    .filter { !$0.isEmpty }.joined(separator: ui.code == "zh-Hans" ? "" : " "))
                attempt += 1
            } catch { if desk.current { desk.stage.fail(error, ui) } }
        }
    }

    /// One that stopped half-way goes on, or what it added so far goes.
    private func finish(_ merge: SettingsMerge, again: Bool) {
        Task {
            if !again {
                guard await desk.stage.ask(ui["combineStoppedCancelTitle"], ui["combineStoppedCancelBody"], confirm: ui["combineStoppedCancelConfirm"], cancel: ui["combineStoppedKeep"], danger: true, id: "combine-stopped-cancel-dialog") else { return }
            }
            busy = merge.id
            do {
                let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change(again ? "POST" : "DELETE", "combine/imports/\(merge.id)" + (again ? "/commit" : "")) }
                desk.stage.say(ui[again ? "combineStoppedDone" : "combineStoppedCancelled"])
            } catch { if desk.current { desk.stage.fail(error, ui) } }
            busy = nil
            attempt += 1
        }
    }
}

/// What undoing a merge takes away, what it brings back, and what stays.
private struct SettingsUndoList: View {
    let plan: SettingsMerge.Plan
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var gone = Set<String>()
    @State private var going = Set<String>()
    private var words: SettingsMergeWords { SettingsMergeWords(ui: ui) }

    private var removes: [String] {
        let removes = plan.removes
        func count(_ kind: String) -> Int { removes.filter { $0.kind == kind }.count }
        func some(_ pairs: [(String, String)]) -> [String] { pairs.filter { count($0.0) > 0 }.map { words.of($0.1, count($0.0)) } }
        let changes = some([("goalChange", "goals"), ("todoChange", "todos"), ("chatChange", "chats")])
        var all = some([("chat", "chats"), ("memory", "memories"), ("suggestion", "suggestions"), ("goal", "goals"), ("todo", "todos"), ("reminder", "reminders"), ("skill", "skills")])
        all += removes.filter { $0.kind == "messages" }.map { ui[$0.count == 1 ? "combineUndoMessagesOne" : "combineUndoMessages", ["count": String($0.count ?? 1), "title": $0.title.isEmpty ? ui["museMainChat"] : $0.title]] }
        if !changes.isEmpty { all.append(ui["combineUndoChanges", ["list": words.list(changes)]]) }
        if let agent = removes.first(where: { $0.kind == "agent" }) { all.append(ui["combineUndoAgent", ["name": agent.title]]) }
        for (kind, key) in [("name", ui["combineUndoName"]), ("soul", ui["combineUndoSoul"]), ("description", ui["combineUndoDescription"]), ("tabs", ui["combineUndoTabs"]), ("model", ui["combineUndoModel"])] where count(kind) > 0 { all.append(key) }
        return all
    }

    var body: some View {
        let removes = removes, restores = plan.removes.filter { $0.kind == "skillSteps" }.map { ui["combineUndoSkillSteps", ["title": $0.title]] }, used = plan.stays.contains { $0.reason == "inUse" }, shared = plan.shared ?? []
        VStack(alignment: .leading, spacing: 4) {
            if !removes.isEmpty || restores.isEmpty {
                heading("combineUndoRemoves", ui["combineUndoRemoves"], first: true)
                text(removes.isEmpty ? ui[!shared.isEmpty || used ? "combineUndoNone" : "combineUndoNothing"] : sentence(words.list(removes)), "combine-undo-removes")
            }
            if !restores.isEmpty {
                heading("combineUndoRestores", ui["combineUndoRestores"], first: removes.isEmpty)
                text(sentence(words.list(restores)), "combine-undo-restores")
            }
            if !plan.stays.isEmpty {
                heading("stays", ui[used ? "combineUndoStaysPlain" : "combineUndoStays"])
                rows(plan.stays) { why($0.reason) }
            }
            if !shared.isEmpty {
                heading("shared", ui["combineUndoShared"])
                rows(shared) { $0.device ?? "" }
            }
            if !plan.keys.isEmpty {
                heading("keys", ui["combineUndoKeys"])
                ForEach(plan.keys, id: \.self, content: key)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.combine-undo-list")
    }

    private func sentence(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }
    private func heading(_ id: String, _ text: String, first: Bool = false) -> some View {
        Text(verbatim: text).pageText(14, 20, .semibold).foregroundStyle(Theme.workspaceSecondary).padding(.top, first ? 0 : 12).accessibilityAddTraits(.isHeader)
    }
    private func text(_ text: String, _ id: String) -> some View { Text(verbatim: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("workspace.\(id)") }
    private func small(_ text: String) -> some View { Text(verbatim: text).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize() }

    @ViewBuilder private func rows(_ items: [SettingsMerge.Plan.Item], _ end: @escaping (SettingsMerge.Plan.Item) -> String) -> some View {
        ForEach(Array(items.prefix(6).enumerated()), id: \.offset) { _, item in
            HStack(spacing: 12) {
                Text(verbatim: item.title.isEmpty ? kind(item.kind) : item.title).pageText(15, 21).lineLimit(1).truncationMode(.tail).frame(maxWidth: .infinity, alignment: .leading)
                small(end(item))
            }
            .frame(minHeight: 28)
        }
        if items.count > 6 { small(ui["combineUndoMore", ["count": String(items.count - 6)]]).frame(minHeight: 28) }
    }

    private func kind(_ kind: String) -> String {
        switch kind { case "name": ui["combineKeptName"]; case "tabs": ui["combineKeptTabs"]; case "model": ui["defaultModel"]; case "chat": ui["museMainChat"]; default: "" }
    }
    private func why(_ reason: String?) -> String {
        switch reason {
        case "continued": ui["combineStayContinued"]
        case "continuedHere": ui["combineStayContinuedHere"]
        case "renamed": ui["combineStayRenamed"]
        case "edited": ui["combineStayEdited"]
        case "inUse": ui["combineStayInUse"]
        default: ""
        }
    }

    private func key(_ provider: String) -> some View {
        HStack(spacing: 12) {
            Text(verbatim: desk.state?.providers.first { $0.id == provider }?.name ?? provider).pageText(15, 21).frame(maxWidth: .infinity, alignment: .leading)
            if gone.contains(provider) { small(ui["combineKeyRemoved"]) }
            else {
                Button(ui["combineKeyRemove"]) {
                    going.insert(provider)
                    Task {
                        do { let _: WorkspaceClient.Anything = try await desk.keep { try await desk.client.change("DELETE", "settings/providers/\(provider)/key") }; gone.insert(provider) }
                        catch { if desk.current { desk.stage.fail(error, ui) } }
                        going.remove(provider)
                    }
                }
                .buttonStyle(SettingsButtonStyle(small: true, height: 32)).settingsDisabled(going.contains(provider)).accessibilityIdentifier("workspace.combine-undo-key-remove.\(provider)")
            }
        }
        .frame(minHeight: 28)
    }
}
