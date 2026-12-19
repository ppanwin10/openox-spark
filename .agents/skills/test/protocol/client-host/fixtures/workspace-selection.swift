import AppKit
@testable import WorkspaceApp

@main
struct SelectionJourney {
    @MainActor
    static func main() async {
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
        let local = model.localHost.record(in: store)
        let remote = store.upsert(origin: URL(string: "http://127.0.0.1:13218")!, name: "Desk", kind: .remote, connectionID: UUID().uuidString)
        store.select(local.id)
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
        model.showFullWorkspace()
        guard !model.usesNativeMain, model.preview == nil else { throw Failure.handoff }

        func settled() async throws {
            let deadline = ContinuousClock.now + .seconds(3)
            while let request = model.hostSwitch, request.warning == nil {
                guard .now < deadline else { throw Failure.timeout }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard model.webView == nil, !app.isActive, app.windows.isEmpty else { throw Failure.isolation }
        }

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
        print("reviewed")
    }

    enum Failure: Error { case isolation, setup, openEditor, handoff, timeout, parkedDraftSkipped, staleReview, lostDraft, previewSkipped }
}
