import AppKit
import WebKit
@testable import WorkspaceApp

@main
struct PortableImages {
    enum Failure: Error { case setup(Int), navigation(Int) }

    @MainActor
    static func main() async {
        Quiet.begin()
        do { try await run() }
        catch {
            FileHandle.standardError.write(Data("Protected images: \(error)\n".utf8))
            exit(1)
        }
    }

    @MainActor
    static func run() async throws {
        let directory = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true).resolvingSymlinksInPath()
        let app = NSApplication.shared
        guard directory.lastPathComponent.hasPrefix("portable-images-"), HostStore.directory.resolvingSymlinksInPath().path == directory.path,
              Bundle.main.bundleIdentifier == nil, app.activationPolicy() == .prohibited, !app.isActive, app.windows.isEmpty else { throw Failure.setup(#line) }
        let path = directory.appending(path: "rules")
        try FileManager.default.createDirectory(at: path, withIntermediateDirectories: false)
        let store: WKContentRuleListStore? = WKContentRuleListStore(url: path)
        guard let rules = try await store?.compileContentRuleList(forIdentifier: "images", encodedContentRuleList: KeptRules.source) else { throw Failure.setup(#line) }
        let words = ["done": "Done", "showLive": "Live", "line": "Saved", "back": "Back", "needsHost": "Offline", "startupError": "Startup"]
        let policy = "sandbox allow-scripts; default-src 'none'; img-src data: blob:; script-src 'unsafe-inline'; connect-src 'none'"
        let opening: [String: Any] = ["name": "Map", "policy": policy, "text": words, "reads": [], "sources": [], "portable": true, "portableVersion": 3]
        let pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGN86CXCwMDAxMDAwMDAAAAP6wFDm0AinQAAAABJRU5ErkJggg=="
        let broken = "data:image/png;base64,AQID"
        func sheet(_ last: String) -> String {
            let svg = """
            <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="2" height="1">
            <image width="1" height="1" href="\(pixel)"/><image x="1" width="1" height="1" xlink:href="\(last)"/></svg>
            """
            return "data:image/svg+xml;base64," + Data(svg.utf8).base64EncodedString()
        }
        for source in [sheet(pixel), "missing.svg", broken, sheet(broken), pixel] {
            let page = Data("<!doctype html><p>Map</p><template><template><img src=\"\(source)\"></template></template>".utf8)
            guard let viewer = KeptViewer(hostID: UUID(), pageID: "map", workspace: nil, page: page, opening: opening,
                                          rules: rules, ended: { _ in }) else { throw Failure.setup(#line) }
            let coordinator = KeptCoordinator(viewer: viewer)
            let web = coordinator.makeWebView()
            defer { coordinator.dismantle(web) }
            guard let navigation = coordinator.initialNavigation, viewer.phase == .opening,
                  web.configuration.defaultWebpagePreferences.isLockdownModeEnabled, !web.configuration.websiteDataStore.isPersistent else { throw Failure.setup(#line) }
            let deadline = ContinuousClock.now + .seconds(5)
            while web.isLoading || viewer.phase == .opening {
                guard .now < deadline else { throw Failure.navigation(#line) }
                try await Task.sleep(for: .milliseconds(20))
            }
            guard web.url == viewer.address, try await web.evaluateJavaScript("document.querySelector('p').textContent") as? String == "Map" else { throw Failure.navigation(#line) }
            coordinator.webView(web, didFinish: navigation)
            print(viewer.phase)
        }
        guard !app.isActive, app.windows.allSatisfy({ !$0.isVisible }) else { throw Failure.setup(#line) }
    }
}
