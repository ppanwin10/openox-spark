import SwiftUI
import WebKit

struct WorkspaceAppearance: Decodable, Equatable {
    enum Status { case idle, checking, unavailable }
    enum Mode: String, CaseIterable, Decodable {
        case light, dark, system

        var scheme: ColorScheme? {
            switch self {
            case .light: .light
            case .dark: .dark
            case .system: nil
            }
        }

        var symbol: String {
            switch self {
            case .light: "sun.max"
            case .dark: "moon"
            case .system: "desktopcomputer"
            }
        }

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .light: ui("Light")
            case .dark: ui("Dark")
            case .system: ui("System")
            }
        }
    }

    enum Accent: String, CaseIterable, Decodable {
        case auto, blue, azure, purple, pink, amber, olive, sand, neutral

        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .auto: ui("Automatic")
            case .blue: ui("Blue")
            case .azure: ui("Azure")
            case .purple: ui("Purple")
            case .pink: ui("Pink")
            case .amber: ui("Amber")
            case .olive: ui("Olive")
            case .sand: ui("Sand")
            case .neutral: ui("Neutral")
            }
        }

        var fill: Color {
            let hex: UInt32
            switch self {
            case .auto: return Theme.workspaceAccent
            case .blue: hex = 0x007AFF
            case .azure: hex = 0x0099FF
            case .purple: hex = 0x8954D0
            case .pink: hex = 0xD90087
            case .amber: hex = 0xC87800
            case .olive: hex = 0x718300
            case .sand: hex = 0xB59B77
            case .neutral: hex = 0xEEEEEE
            }
            return Color(light: hex, dark: hex)
        }

        var ink: Color {
            let hex: UInt32
            switch self {
            case .azure: hex = 0x001725
            case .amber: hex = 0x171000
            case .sand: hex = 0x211507
            case .neutral: hex = 0x181818
            default: return .white
            }
            return Color(light: hex, dark: hex)
        }
    }

    enum Language: String, CaseIterable, Decodable {
        case auto, en, chinese = "zh-Hans"
        func title(_ ui: WorkspaceStrings) -> String {
            switch self {
            case .auto: ui("Auto-detect")
            case .en: "English"
            case .chinese: "简体中文"
            }
        }
    }

    let mode: Mode
    let accent: Accent
    let language: Language
    let resolvedLanguage: WorkspaceStrings.Language?
    var offersLanguage: Bool { AppModel.nativeWorkspaceLanguage && resolvedLanguage != nil }

    enum Choice {
        case mode(Mode), accent(Accent), language(Language)

        func matches(_ current: WorkspaceAppearance) -> Bool {
            switch self {
            case .mode(let mode): mode == current.mode
            case .accent(let accent): accent == current.accent
            case .language(let value): current.offersLanguage && value == current.language
            }
        }

        func change(from previous: WorkspaceAppearance) -> [String: String] {
            switch self {
            case .mode(let mode): ["field": "mode", "before": previous.mode.rawValue, "value": mode.rawValue]
            case .accent(let accent): ["field": "accent", "before": previous.accent.rawValue, "value": accent.rawValue]
            case .language(let value): ["field": "language", "before": previous.language.rawValue, "value": value.rawValue]
            }
        }
    }

    static func checked(in session: WorkspaceSession, using client: WorkspaceClient, choice: Choice?) async throws -> Self {
        guard let scope = client.chatScope else { throw WorkspaceClient.Issue.incompatible }
        let host = session.host
        var arguments: [String: Any] = ["base": host.origin.absoluteString, "edit": NSNull()]
        if let choice {
            guard let previous = session.appearance else { throw WorkspaceClient.Issue.unconfirmed }
            arguments["edit"] = choice.change(from: previous)
        }
        #if os(macOS)
        if AppModel.shared.mainWorkspace === session {
            guard host.kind == .thisMac, HostAddress.isLoopback(host.origin), scope.device == "local-host",
                  AppModel.shared.webView == nil else { throw WorkspaceClient.Issue.incompatible }
            arguments["languageEnabled"] = AppModel.nativeWorkspaceLanguage
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = WebsiteData.store(for: host.id)
            let page = WKWebView(frame: .zero, configuration: configuration)
            guard page.load(Data(), mimeType: "text/plain", characterEncodingName: "utf-8", baseURL: host.home) != nil else {
                throw WorkspaceClient.Issue.checkUnavailable
            }
            let deadline = ContinuousClock.now + .seconds(3)
            while page.isLoading {
                guard ContinuousClock.now < deadline else { throw WorkspaceClient.Issue.checkUnavailable }
                try await Task.sleep(for: .milliseconds(20))
            }
            try Task.checkCancellation()
            guard session.uses(client), AppModel.shared.mainWorkspace === session, AppModel.shared.webView == nil,
                  session.index?.settingsSections.isEmpty == false, choice == nil || session.settingsPresented,
                  page.url == host.home, page.configuration.websiteDataStore === WebsiteData.store(for: host.id) else {
                throw WorkspaceClient.Issue.replaced
            }
            let result = try await page.callAsyncJavaScript("""
                if (location.origin !== new URL(base).origin || document.contentType !== "text/plain") return null;
                const read = () => {
                    const language = localStorage.getItem("ox.language") ?? "auto";
                    const detected = /^zh\\b/i.test(navigator.language) ? "zh-Hans" : "en";
                    return {mode: localStorage.getItem("ox.theme") ?? "system", accent: localStorage.getItem("ox.muse-accent") ?? "auto",
                        language, resolvedLanguage: languageEnabled ? (language === "auto" ? detected : language) : undefined};
                };
                const current = read();
                if (edit === null) return JSON.stringify(current);
                if (current[edit.field] !== edit.before) return null;
                if (edit.field === "mode") {
                    if (edit.value === "system") localStorage.removeItem("ox.theme");
                    else localStorage.setItem("ox.theme", edit.value);
                } else if (edit.field === "language" && languageEnabled) {
                    if (edit.value === "auto") localStorage.removeItem("ox.language");
                    else localStorage.setItem("ox.language", edit.value);
                } else if (edit.field === "accent") localStorage.setItem("ox.muse-accent", edit.value);
                else return null;
                return JSON.stringify(read());
                """, arguments: arguments, in: nil, contentWorld: .defaultClient)
            return try receipt(result, for: choice)
        }
        #endif
        func workspace() -> WKWebView? { WorkspaceOutbox.workspace(host, scope: scope, allowLocal: true) }
        guard let page = workspace(), let url = page.url, !page.isLoading else { throw WorkspaceClient.Issue.incompatible }
        if case .language = choice {
            let app = AppModel.shared
            guard page.microphoneCaptureState == .none, page.cameraCaptureState == .none, app.filesInFlight == 0,
                  app.popup == nil, app.download == nil, app.keptViewer == nil, app.navigation == nil,
                  app.hostSwitch == nil else { throw WorkspaceClient.Issue.checkUnavailable }
        }
        arguments["scope"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(scope))
        let result = try await page.callAsyncJavaScript("""
            if (location.origin !== new URL(base).origin || location.search || !["/", "/index.html"].includes(location.pathname)) return null;
            return JSON.stringify(window.openoxWorkspaceAppearance?.(scope, edit ?? undefined) ?? null);
            """, arguments: arguments, in: nil, contentWorld: .page)
        guard page === workspace(), page.url == url, !page.isLoading else { throw WorkspaceClient.Issue.replaced }
        return try receipt(result, for: choice)
    }

    private static func receipt(_ result: Any?, for choice: Choice?) throws -> Self {
        guard let text = result as? String, text.utf8.count <= 256 else { throw WorkspaceClient.Issue.unconfirmed }
        let appearance = try JSONDecoder().decode(Self.self, from: Data(text.utf8))
        if let effective = appearance.resolvedLanguage, appearance.language != .auto,
           effective.rawValue != appearance.language.rawValue { throw WorkspaceClient.Issue.unconfirmed }
        guard choice?.matches(appearance) != false else { throw WorkspaceClient.Issue.unconfirmed }
        return appearance
    }
}
