import AppKit
import SwiftUI
@testable import WorkspaceApp

@main
struct SelectionJourney {
    @MainActor
    static func main() async {
        Quiet.begin()
        do { try await journey() }
        catch {
            FileHandle.standardError.write(Data("Selection journey: \(error)\n".utf8))
            exit(1)
        }
    }

    @MainActor
    private static func journey() async throws {
        let folder = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true).resolvingSymlinksInPath()
        let defaults = UserDefaults.standard
        let app = NSApplication.shared
        guard folder.lastPathComponent.hasPrefix("workspace-selection-"), Bundle.main.bundleIdentifier == nil,
              HostStore.directory.resolvingSymlinksInPath().path == folder.path, defaults.object(forKey: "selectedHost") == nil,
              app.activationPolicy() == .prohibited, !app.isActive, app.windows.isEmpty else { throw Failure.isolation }
        defer { defaults.removeObject(forKey: "selectedHost") }
        let model = AppModel.shared
        let store = model.store
        guard AppModel.macNativeMain, AppModel.nativeHostSwitch, AppModel.nativeDiscovery, store.hosts.isEmpty,
              model.localHost.home.resolvingSymlinksInPath().path == folder.path else { throw Failure.isolation }
        func settled() async throws {
            let deadline = ContinuousClock.now + .seconds(3)
            while let request = model.hostSwitch, request.warning == nil {
                guard .now < deadline else { throw Failure.timeout }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard model.webView == nil, !app.isActive, app.windows.isEmpty else { throw Failure.isolation }
        }

        let local = model.localHost.record(in: store)
        store.select(local.id)
        let remote = store.upsert(origin: URL(string: "http://127.0.0.1:13218")!, name: "Desk", kind: .remote, connectionID: UUID().uuidString)
        if #available(macOS 14.4, *) {
            store.select(remote.id)
            let menu = NSHostingMenu(rootView: HostSwitchItems().environment(model))
            let first = try command("1", code: 18)
            guard menu.performKeyEquivalent(with: first) else { throw Failure.command }
            try await settled()
            guard store.selectedID == local.id, HostStore().selectedID == local.id else { throw Failure.command }
            guard menu.performKeyEquivalent(with: try command("2", code: 19)) else { throw Failure.command }
            try await settled()
            guard store.selectedID == remote.id, HostStore().selectedID == remote.id else { throw Failure.command }

            let ready = NSHostingMenu(rootView: HostSwitchItems().environment(model))
            ready.update()
            guard ready.items.first?.isEnabled == true else { throw Failure.setup }
            model.sheet = .hosts
            _ = ready.performKeyEquivalent(with: first)
            try await settled()
            guard model.sheet == .hosts, model.hostSwitch == nil, store.selectedID == remote.id,
                  HostStore().selectedID == remote.id else { throw Failure.behindSheet }
            model.sheet = nil
            ready.performActionForItem(at: 0)
            try await settled()
            guard store.selectedID == local.id, HostStore().selectedID == local.id else { throw Failure.command }
        }
        let next = try command("2", code: 19)
        model.sheet = .hosts
        guard !model.performWorkspaceHostShortcut(next), model.sheet == .hosts else { throw Failure.behindSheet }
        model.sheet = nil
        guard model.performWorkspaceHostShortcut(next) else { throw Failure.missedFirstPress }
        try await settled()
        guard store.selectedID == remote.id, HostStore().selectedID == remote.id else { throw Failure.missedFirstPress }
        let back = try command("1", code: 18)
        model.fullControl = true
        guard !model.performWorkspaceHostShortcut(back) else { throw Failure.intercepted }
        model.fullControl = false
        for other in [try command("1", code: 18, flags: []), try command("1", code: 18, flags: [.command, .option]),
                      try command("0", code: 29), try command("3", code: 20), try command("k", code: 40)] {
            guard !model.performWorkspaceHostShortcut(other) else { throw Failure.intercepted }
        }
        guard model.performWorkspaceHostShortcut(try command("1", code: 18, repeatKey: true)),
              model.hostSwitch == nil, store.selectedID == remote.id else { throw Failure.repeated }
        guard model.performWorkspaceHostShortcut(back) else { throw Failure.command }
        try await settled()
        guard store.selectedID == local.id, HostStore().selectedID == local.id else { throw Failure.command }

        try store.rememberNativeMain("fixture", for: local.id)
        model.prepareMainWorkspace(for: local)
        guard let session = model.mainWorkspace, model.usesNativeMain else { throw Failure.setup }
        session.navigate("feed")
        session.editingFeed = try WorkspaceClient.FeedPrompt(.init(text: "Evening shows", revision: 4),
                                                          scope: .init(profile: "fixture", device: "sample", epoch: 0))
        model.selectSavedHost(remote)
        try await settled()
        guard model.hostSwitch?.warning == .pending, store.selectedID == local.id else { throw Failure.openEditor }
        model.hostSwitch = nil
        await model.chooseNativeMain(false, remember: false)
        model.showFullWorkspace()
        guard model.usesNativeMain, session.editingFeed?.revision == 4 else { throw Failure.openEditor }
        session.editingFeed = nil
        session.select(.side(17))
        session.text = "Local notes"
        session.select(.main)
        // The last words of someone who has left the chat are its draft, also when there was none. An edit that was left has none.
        guard session.draft(at: .side(18), edited: false) == "", session.draft(at: .side(18), edited: true) == nil else { throw Failure.spokenDraft }
        session.setDraft("Spoken", at: .side(18), edited: false, model: nil)
        guard session.draft(at: .side(18), edited: false) == "Spoken", session.text.isEmpty else { throw Failure.spokenDraft }
        session.setDraft("", at: .side(18), edited: false, model: nil)
        model.showFullWorkspace()
        guard !model.usesNativeMain, model.preview == nil else { throw Failure.handoff }

        model.selectSavedHost(remote)
        try await settled()
        guard let review = model.hostSwitch, review.warning == .drafts, store.selectedID == local.id,
              HostStore().selectedID == local.id else { throw Failure.parkedDraftSkipped }
        session.select(.side(17))
        guard session.text == "Local notes" else { throw Failure.lostDraft }
        session.text = "Updated notes"
        review.start(in: model)
        try await settled()
        guard model.hostSwitch?.canConfirm == false, store.selectedID == local.id else { throw Failure.staleReview }
        model.hostSwitch = nil
        model.sheet = .hosts
        model.selectSavedHost(remote)
        try await settled()
        guard let fresh = model.hostSwitch, fresh.inPicker, fresh.warning == .drafts else { throw Failure.parkedDraftSkipped }
        fresh.start(in: model)
        try await settled()
        model.preparePreview()
        guard HostStore().selectedID == remote.id, let saved = store.thisMac, let preview = model.preview, preview.text.isEmpty,
              session.text == "Updated notes" else { throw Failure.lostDraft }
        preview.text = "Remote notes"
        model.selectSavedHost(saved)
        try await settled()
        guard model.hostSwitch?.warning == .drafts, store.selected == remote else { throw Failure.previewSkipped }
        model.hostSwitch = nil
        preview.text = ""
        model.selectSavedHost(saved)
        try await settled()
        guard store.selectedID == local.id, !model.usesNativeMain, store.thisMac?.nativeMainConnection == "fixture",
              model.mainWorkspace === session, session.text == "Updated notes" else { throw Failure.lostDraft }
        guard model.performWorkspaceHostShortcut(next) else { throw Failure.command }
        try await settled()
        guard let pending = model.hostSwitch, pending.warning == .drafts, !pending.inPicker,
              !model.performWorkspaceHostShortcut(next), model.hostSwitch?.id == pending.id else { throw Failure.parkedDraftSkipped }
        model.hostSwitch = nil
        guard store.selectedID == local.id, session.text == "Updated notes" else { throw Failure.lostDraft }
        store.remove(remote.id)
        guard !model.performWorkspaceHostShortcut(next), model.hostSwitch == nil else { throw Failure.intercepted }
        print("reviewed")
    }

    private static func command(_ text: String, code: UInt16, flags: NSEvent.ModifierFlags = .command, repeatKey: Bool = false) throws -> NSEvent {
        guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                                          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: 0, context: nil,
                                          characters: text, charactersIgnoringModifiers: text, isARepeat: repeatKey, keyCode: code) else { throw Failure.setup }
        return event
    }

    enum Failure: Error {
        case isolation, setup, command, behindSheet, missedFirstPress, intercepted, repeated
        case openEditor, handoff, timeout, spokenDraft, parkedDraftSkipped, staleReview, lostDraft, previewSkipped
    }
}
