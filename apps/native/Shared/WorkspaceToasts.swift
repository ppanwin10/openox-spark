import SwiftUI

/// What went wrong in plain words with one way on, as the page explains it (apps/linux/web/explain.ts). The Host's own text is kept for "Technical details".
struct WorkspaceProblem: Equatable {
    enum Cause: String { case offline, restarting, modelMissing, modelPolicy, modelAccess, modelCredits, modelContext, modelBusy, keyRejected, rateLimited, modelOffline, nothingNew, speechMissing, changed, denied, notFound, input, needsComputer, readOnly, generic }
    enum Way { case retry, models, reload }

    let cause: Cause
    let title, body: String
    var way: Way?
    var detail: String?

    private static let codes: [String: Cause] = [
        "model_policy": .modelPolicy, "model_access": .modelAccess, "model_credits": .modelCredits, "model_context": .modelContext, "model_busy": .modelBusy,
        "model_missing": .modelMissing, "model_unavailable": .modelMissing, "provider_auth": .keyRejected, "provider_limit": .rateLimited,
        "model_server_offline": .modelOffline, "speech_unavailable": .speechMissing, "conflict": .changed, "permission_denied": .denied, "not_found": .notFound,
        "needs_computer": .needsComputer, "read_only": .readOnly,
    ]
    private static let patterns: [(String, Cause)] = [
        ("no default model|no model is configured|add a model provider|configure an available default model", .modelMissing),
        (#"\b401\b|\b403\b|unauthori[sz]ed|invalid[ _-]?api[ _-]?key|incorrect api key|api key not valid|x-api-key|authentication"#, .keyRejected),
        (#"\b429\b|\b529\b|rate.?limit|quota|insufficient_quota|resource_exhausted|overloaded|too many requests"#, .rateLimited),
        ("econnrefused|enotfound|etimedout|fetch failed|connection error|socket hang up|unable to connect|timed out", .modelOffline),
        ("source-bound|source scope|public lookup was not verified|unsupported public draft", .nothingNew),
        ("media service|speech service|voice service", .speechMissing),
    ]
    private static let inner = #"source-bound|\bdraft\b|\boperation\b|finali[sz]ed|capabilit|receipt|evidence|\bRPC\b|loopback|schema|undefined|\bnull\b|\bstack\b|\bE[A-Z]{3,}\b|JSON|ox\.[a-z]+\.|\bHost\b|provider|\bSettings\b"#

    private static func words(_ cause: Cause, _ ui: WorkspaceStrings) -> (String, String, Way?) {
        switch cause {
        case .offline: (ui["errOfflineTitle"], ui["errOfflineLocalBody"], .retry)
        case .restarting: (ui["errRestartingTitle"], ui["errRestartingBody"], .retry)
        case .modelMissing: (ui["errModelMissingTitle"], ui["errModelMissingBody"], .models)
        case .modelPolicy: (ui["errPolicyTitle"], ui["errPolicyBody"], .models)
        case .modelAccess: (ui["errAccessTitle"], ui["errAccessBody"], .models)
        case .modelCredits: (ui["errCreditsTitle"], ui["errCreditsBody"], .models)
        case .modelContext: (ui["errContextTitle"], ui["errContextBody"], nil)
        case .modelBusy: (ui["errLimitTitle"], ui["errBusyBody"], .retry)
        case .keyRejected: (ui["errKeyTitle"], ui["errKeyBody"], .models)
        case .rateLimited: (ui["errLimitTitle"], ui["errLimitBody"], .retry)
        case .modelOffline: (ui["errModelOfflineTitle"], ui["errModelOfflineBody"], .models)
        case .nothingNew: (ui["errNothingNewTitle"], ui["errNothingNewBody"], .retry)
        case .speechMissing: (ui["errSpeechTitle"], ui["errSpeechBody"], .retry)
        case .changed: (ui["errChangedTitle"], ui["errChangedBody"], .reload)
        case .denied: (ui["errDeniedTitle"], ui["errDeniedBody"], nil)
        case .notFound: (ui["errNotFoundTitle"], ui["errNotFoundBody"], .reload)
        case .needsComputer: (ui["errNeedsComputerTitle"], ui["errNeedsComputerBody"], nil)
        case .readOnly: (ui["errReadOnlyTitle"], ui["errReadOnlyBody"], nil)
        case .input: (ui["errGenericTitle"], ui["errGenericBody"], nil)
        case .generic: (ui["errGenericTitle"], ui["errGenericBody"], .retry)
        }
    }

    private static func says(_ text: String, _ pattern: String, exact: Bool = false) -> Bool {
        text.range(of: pattern, options: exact ? .regularExpression : [.regularExpression, .caseInsensitive]) != nil
    }

    private static func cause(_ failure: ComputerAPI.Failure?, _ raw: String) -> Cause {
        if let failure, failure.status == 0 { return .offline }
        if let code = failure?.code, let cause = codes[code] { return cause }
        if let found = patterns.first(where: { says(raw, $0.0) }) { return found.1 }
        return switch failure?.status {
        case 502, 503, 504: .restarting
        case 409: .changed
        case 403: .denied
        case 400, 413, 422: .input
        default: .generic
        }
    }

    init(_ error: any Error, _ ui: WorkspaceStrings) {
        if let own = error as? any WorkspaceLocalizedError {
            let (title, _, _) = Self.words(.generic, ui)
            self.init(cause: .generic, title: title, body: ui(own.resource))
            return
        }
        let failure = error as? ComputerAPI.Failure, raw = failure?.message ?? error.localizedDescription
        self.init(Self.cause(failure, raw), raw, ui)
    }

    private init(cause: Cause, title: String, body: String, way: Way? = nil, detail: String? = nil) {
        self.cause = cause; self.title = title; self.body = body; self.way = way; self.detail = detail
    }

    private init(_ cause: Cause, _ raw: String, _ ui: WorkspaceStrings) {
        let (title, body, way) = Self.words(cause, ui), said = ui.host(raw)
        // A sentence of the Host that already reads well says more than a general line.
        let readable = !raw.isEmpty && raw.count <= 160 && !Self.says(raw, Self.inner, exact: true) && (ui.code != "zh-Hans" || said != raw)
        if readable, [.input, .generic, .changed, .notFound].contains(cause) { self.init(cause: cause, title: title, body: said, way: way) }
        else { self.init(cause: cause, title: title, body: body, way: way, detail: raw == body || raw.isEmpty ? nil : raw) }
    }

    /// Whose key, plan or server a reply came through.
    struct Source { let name: String; let account, local: Bool }

    /// Why a model gave no reply. `issue`: what the Host took it for; without one nothing is guessed about the connection.
    static func reply(_ raw: String, issue: String?, checked: Bool, source: Source?, _ ui: WorkspaceStrings) -> WorkspaceProblem {
        let known = issue.flatMap { codes[$0] }, inferred = known ?? cause(nil, raw)
        let cause = checked && issue == nil && [.keyRejected, .rateLimited, .modelOffline].contains(inferred) ? .generic : inferred
        let (title, body, way) = words(cause, ui)
        if let source, source.account {
            if cause == .keyRejected || known == nil && says(raw, "invalid_grant|invalid_token|sign in again|token (?:expired|revoked)") {
                return .init(cause: .keyRejected, title: ui["errSignInTitle", ["name": source.name]], body: ui["errSignInBody", ["name": source.name]], way: .models, detail: raw)
            }
        } else if let source, let named = [.keyRejected: ui["errKeyNamedTitle"], .rateLimited: ui["errLimitNamedTitle"], .modelOffline: source.local ? ui["errServerNamedTitle"] : ui["errReachNamedTitle"]][cause] {
            return .init(cause: cause, title: named.replacingOccurrences(of: "{name}", with: source.name), body: body, way: way, detail: raw)
        }
        if known == .keyRejected { return .init(cause: cause, title: ui["errAuthTitle"], body: ui["errAuthBody"], way: .models, detail: raw) }
        return .init(cause: cause, title: title, body: body, way: way, detail: raw)
    }
}

/// Something said for a moment: under the avatar what failed, above the message box what was done.
struct WorkspaceToast: Identifiable, Equatable {
    let id = UUID()
    var failed = true
    let title: String
    var body, detail: String?
    var way: WorkspaceProblem.Way?

    init(_ problem: WorkspaceProblem) {
        title = problem.title; body = problem.body; detail = problem.detail
        way = problem.way == .retry ? nil : problem.way
    }
    init(_ title: String, failed: Bool, detail: String? = nil) { self.title = title; self.failed = failed; self.detail = detail }

    func same(_ other: Self) -> Bool { failed == other.failed && title == other.title && body == other.body && detail == other.detail }
}

struct WorkspaceToasts: View {
    let session: WorkspaceSession
    /// Below the avatar and the name.
    let top: CGFloat
    /// Clear of the message box.
    let bottom: CGFloat
    /// How wide the whole window is: what was done is told in its middle, what failed in the middle of the chat.
    var window: CGFloat = 0

    var body: some View {
        let toasts = session.covers == 0 ? session.toasts : []
        GeometryReader { area in
            let chat = area.frame(in: .global), whole = window > 0 ? window : chat.width
            ZStack {
                column(toasts.filter(\.failed)).frame(maxWidth: 460).padding(.horizontal, 12).padding(.top, top).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                column(toasts.filter { !$0.failed }).frame(width: max(0, min(560, whole - 24))).padding(.bottom, bottom).frame(maxHeight: .infinity, alignment: .bottom)
                    .offset(x: window > 0 ? window / 2 - chat.midX : 0)
            }
            .frame(width: area.size.width, height: area.size.height)
        }
        .animation(.easeOut(duration: 0.2), value: session.toasts)
    }

    private func column(_ toasts: [WorkspaceToast]) -> some View {
        VStack(spacing: 8) {
            ForEach(toasts) { toast in
                WorkspaceToastView(toast: toast, session: session).transition(.offset(y: -6).combined(with: .opacity))
            }
        }
    }
}

/// The same in a dialog: at its end, and the window behind it says nothing meanwhile.
struct DialogToasts: View {
    let session: WorkspaceSession
    var padding = EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16)

    var body: some View {
        let list = VStack(spacing: 8) { ForEach(session.toasts) { WorkspaceToastView(toast: $0, session: session, flat: true) } }.padding(padding)
        VStack(spacing: 0) {
            if !session.toasts.isEmpty { ViewThatFits(in: .vertical) { list; ScrollView { list } }.frame(maxHeight: 200).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity).onAppear { session.covers += 1 }.onDisappear { session.covers -= 1 }
    }
}

private struct WorkspaceToastView: View {
    @Environment(\.workspaceStrings) private var ui
    let toast: WorkspaceToast
    let session: WorkspaceSession
    var flat = false
    @State private var hovered = false
    @State private var open = false
    @State private var over = false

    private var copy: Bool { toast.body != nil || toast.detail != nil || toast.way != nil }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: toast.failed ? 24 : 21, style: .circular)
        HStack(alignment: copy ? .top : .center, spacing: 8) {
            GlyphIcon(toast.failed ? "warning" : "check", size: 16).foregroundStyle(toast.failed ? Theme.runDanger : Theme.link)
            VStack(alignment: .leading, spacing: 0) {
                Text(page: toast.title).pageText(15, 20, .semibold).accessibilityIdentifier("workspace.toast-title")
                if let body = toast.body { Text(page: body).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary) }
                if let detail = toast.detail {
                    RunDetails(text: detail, id: "toast", open: $open, plain: true)
                }
                if let way = toast.way {
                    Button(way == .models ? ui["errOpenModels"] : ui["pageReload"]) { session.dismiss(toast); go(way) }
                        .buttonStyle(CardButtonStyle(small: true)).padding(.top, 8).accessibilityIdentifier("workspace.toast-action")
                }
            }
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if toast.failed {
                Button { session.dismiss(toast) } label: {
                    GlyphIcon("close", size: 14).foregroundStyle(Theme.workspaceSecondary).frame(width: 28, height: 28)
                        .background { if over { Circle().fill(Color.primary.opacity(0.06)) } }.contentShape(Circle())
                }
                .buttonStyle(WorkspacePress()).onHover { over = $0 }.padding(.vertical, -4).padding(.leading, 2).padding(.trailing, -6)
                .help(ui["dismiss"]).accessibilityLabel(ui["dismiss"]).accessibilityIdentifier("workspace.toast-dismiss")
            }
        }
        .foregroundStyle(Theme.text).padding(.horizontal, 15).padding(.vertical, 11)
        .background { if toast.failed { if !flat { PopShadow(shape: shape) }; shape.fill(.ultraThinMaterial); shape.fill(Color(light: 0xFFFFFF, dark: 0x2C2C2E).opacity(0.72)) } else { shape.fill(Theme.toast) } }
        .overlay { shape.strokeBorder(Theme.cardRule).allowsHitTesting(false) }
        .contentShape(shape).onHover { hovered = $0 }
        .accessibilityElement(children: .contain).accessibilityIdentifier(toast.failed ? "workspace.toast-error" : "workspace.toast-info")
        .onAppear { AccessibilityNotification.Announcement([toast.title, toast.body].compactMap { $0 }.joined(separator: " ")).post() }
        .task(id: toast.id) {
            try? await Task.sleep(for: .seconds(!toast.failed ? 1.8 : toast.way == nil ? 8 : 12))
            // It leaves by itself, but not while it is being read.
            while !Task.isCancelled, hovered || open { try? await Task.sleep(for: .seconds(2)) }
            if !Task.isCancelled { session.dismiss(toast) }
        }
    }

    private func go(_ way: WorkspaceProblem.Way) {
        if way == .models { session.navigate("settings/models") } else { session.reload += 1; session.readAgain() }
    }
}

/// The shadow of what floats, around it and not below it, where it would show through.
private struct PopShadow: View {
    @Environment(\.colorScheme) private var scheme
    let shape: RoundedRectangle

    var body: some View {
        let dark = scheme == .dark
        shape.fill(.black).shadow(color: .black.opacity(dark ? 0.6 : 0.12), radius: 20, y: 12).shadow(color: .black.opacity(dark ? 0 : 0.05), radius: 3, y: 2)
            .padding(64).mask { ZStack { Rectangle(); shape.padding(64).blendMode(.destinationOut) }.compositingGroup() }.padding(-64).allowsHitTesting(false)
    }
}

extension Theme {
    static let toast = Color(light: 0xF4F4F4, dark: 0x333333)
    static let runDanger = Color(light: 0xAD3226, dark: 0xFF978A)
}
