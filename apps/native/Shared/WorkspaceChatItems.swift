import SwiftUI

/// Why a reply didn't come, with the ways on that there are now.
struct WorkspaceRunFailure: View {
    /// `changed`: the chat has another model since. `past`: something came after it.
    enum Recovery { case current, changed, past }
    @Environment(\.workspaceStrings) private var ui
    let message: String
    let issue: String?
    let recovery: Recovery
    let id: String
    let session: WorkspaceSession
    let model: WorkspaceClient.Model?
    var retry: (() -> Void)?
    let choose: () -> Void
    @State private var models: WorkspaceClient.ModelList?
    @State private var open = false

    private var problem: WorkspaceProblem? {
        guard !unverified else { return nil }
        let checked = session.index?.modelChoice == true, known = WorkspaceProblem.reply(message, issue: issue, checked: checked, source: recovery == .current ? source : nil, ui)
        return known.way == .models || [.rateLimited, .modelBusy, .modelContext].contains(known.cause) ? known : nil
    }
    private var unverified: Bool { message.contains("No source-bound reply was finalized") }

    /// The connection this model has, where something is wrong with it.
    private var source: WorkspaceProblem.Source? {
        guard let model, let connection = models?.connections?.first(where: { $0.provider == model.provider && $0.id == model.connectionId }),
              [.signInAgain, .keyRefused, .serverDown, .limit, .unreachable].contains(connection.state) else { return nil }
        return .init(name: connection.title, account: connection.state == .signInAgain, local: connection.state == .serverDown)
    }

    var body: some View {
        let problem = problem, guided = problem != nil && issue != nil && session.index?.modelChoice == true
        VStack(alignment: .leading, spacing: 8) {
            if guided, let problem, recovery != .current {
                title(recovery == .changed ? ui["errChatChanged"] : problem.title)
                if recovery == .changed { note(ui["errNotResent"]) }
                details(Theme.workspaceSecondary)
            } else {
                title(problem?.title ?? ui[unverified ? "sourceUnverifiedTitle" : "replyFailedTitle"]).foregroundStyle(guided ? Theme.text : Theme.runDanger)
                note(problem?.body ?? ui[unverified ? "sourceUnverifiedBody" : "replyFailedBody"])
                if !guided { details(Theme.runDanger) }
                let ways = ways(problem, guided: guided)
                if !ways.isEmpty { CardRow { ForEach(ways, id: \.id) { way in button(way.title, way.id, primary: way.primary, roomy: guided, action: way.action) } } }
                if guided { details(Theme.workspaceSecondary) }
                if let retry { button(ui["retryReply"], "retry-reply", primary: false, roomy: guided, action: retry) }
            }
        }
        .modifier(FailureLine(quiet: guided && recovery == .changed)).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.failure.\(id)")
        .task(id: issue != nil && recovery == .current ? model?.connectionId : nil) {
            guard issue != nil, recovery == .current, let client = session.client else { return }
            models = try? await client.models()
        }
    }

    private func ways(_ problem: WorkspaceProblem?, guided: Bool) -> [(id: String, title: String, primary: Bool, action: () -> Void)] {
        guard let problem else { return [] }
        var ways: [(id: String, title: String, primary: Bool, action: () -> Void)] = []
        let others = models.map { $0.choices.contains { !$0.unavailable && !$0.matches(model) } } ?? true
        let another = guided && problem.cause != .modelContext && others
        if another { ways.append(("recover.\(id)", ui["errSwitchModel"], true, choose)) }
        if problem.cause == .modelContext { ways.append(("recover-new-chat.\(id)", ui["newChat"], true, { session.select(.new) })) }
        if problem.way == .models, !(another && [.modelPolicy, .modelAccess].contains(problem.cause)) {
            ways.append(("recover-models.\(id)", ui["errOpenModels"], guided && !another, { session.navigate("settings/models") }))
        }
        return ways
    }

    private func title(_ text: String) -> some View {
        Text(page: text).pageText(17, 22, .semibold).textSelection(.enabled).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.failure-title.\(id)")
    }
    private func note(_ text: String) -> some View {
        Text(page: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }
    private func details(_ color: Color) -> some View { RunDetails(text: message, id: id, open: $open).foregroundStyle(color) }
    private func button(_ title: String, _ id: String, primary: Bool, roomy: Bool, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(CardButtonStyle(primary: primary, small: true, roomy: roomy, accent: session.palette)).disabled(session.sending).accessibilityIdentifier("workspace.\(id)")
    }
}

/// The line down the side of what went wrong.
struct FailureLine: ViewModifier {
    var quiet = false
    func body(content: Content) -> some View {
        content.frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 14).overlay(alignment: .leading) { (quiet ? Theme.cardRule : Theme.runDanger).frame(width: 2) }
    }
}

/// "Technical details", shut until it is pressed.
struct RunDetails: View {
    @Environment(\.workspaceStrings) private var ui
    let text, id: String
    @Binding var open: Bool
    /// As words, without a box.
    var plain = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { CardFolding.pressed(); open.toggle() } label: {
                HStack(spacing: 0) { DisclosureMark(open: open, size: 13); Text(page: ui["technicalDetails"]).pageText(13, 18) }.padding(.bottom, 2).frame(height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.details.\(id)")
            if open {
                if plain { Text(page: text).pageText(13, 18).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) } else { CardCode(text: text, id: "diagnostic.\(id)") }
            }
        }
    }
}

/// What began a reply that nobody asked for in this chat: a schedule, or a page's own request.
struct WorkspaceTrigger: View {
    let text, id: String

    var body: some View {
        HStack(spacing: 6) {
            GlyphIcon("clock", size: 14).foregroundStyle(Theme.workspaceAccent)
            Text(page: text).pageText(13, 18, .semibold).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.trigger.\(id)")
    }
}

/// How far a reply is, on a Host that doesn't show it as words of the reply.
struct WorkspaceProgressLine: View {
    let text, id: String

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            GlyphIcon("spark", size: 14).foregroundStyle(Theme.workspaceAccent).padding(.top, 4)
            Text(page: text).pageText(15, 22).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 4).padding(.bottom, 12).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.message.\(id)")
    }
}

/// What Feed or Ideas asked for, where the person's message would be; a press shows the words that were sent.
struct WorkspaceGenerationBubble: View {
    @Environment(\.workspaceStrings) private var ui
    let title, text, id: String
    let accent: WorkspaceAppearance.Accent
    let copy: () -> Void
    @State private var open = false
    @State private var hovered = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            bubble
            #if os(macOS)
            Button(action: copy) { GlyphIcon("copy", size: 18).foregroundStyle(Theme.workspaceSecondary).frame(width: 28, height: 28).contentShape(Rectangle()) }
                .buttonStyle(WorkspacePress()).opacity(hovered ? 1 : 0).help(ui("Copy")).accessibilityLabel(ui("Copy")).accessibilityIdentifier("workspace.copy.\(id)")
                .padding(.trailing, -7).padding(.bottom, -8)
            #endif
        }
        .frame(maxWidth: .infinity, alignment: .trailing).contentShape(Rectangle()).onHover { hovered = $0 }
    }

    private var bubble: some View {
        FittedWidth(limit: .infinity) { bubbleWords }.background(accent.fill, in: .corner(24)).modifier(SentWidth()).accessibilityElement(children: .contain)
    }

    private var bubbleWords: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { CardFolding.pressed(); open.toggle() } label: { HStack(spacing: 0) { DisclosureMark(open: open, size: 17); Text(page: title).pageText(17, 22) }.contentShape(Rectangle()) }
                .buttonStyle(WorkspacePress()).accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.generation.\(id)")
            if open { Text(page: text).pageText(17, 22).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
        }
        .foregroundStyle(accent.ink).padding(.horizontal, 14).padding(.vertical, 12)
    }
}

/// A schedule's own message, where the person's would be.
struct WorkspaceScheduleBubble: View {
    @Environment(\.workspaceStrings) private var ui
    let name, id: String

    var body: some View {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines), shown = title.isEmpty ? ui["schedule"] : title
        HStack(spacing: 8) {
            GlyphIcon("clock", size: 16).foregroundStyle(Theme.workspaceSecondary)
            Text(page: shown).pageText(15, 20).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 15).padding(.vertical, 11).overlay { RoundedRectangle(cornerRadius: 18, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
        .frame(maxWidth: 520, alignment: .trailing).frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .ignore).accessibilityLabel(ui["transcriptSchedule", ["name": shown]]).accessibilityIdentifier("workspace.schedule.\(id)")
    }
}

/// The way to a page of the settings that the assistant named.
struct WorkspaceSettingsLink: View {
    @Environment(\.workspaceStrings) private var ui
    let note: WorkspaceClient.Block.Kind.Note
    let session: WorkspaceSession

    var body: some View {
        if session.index?.chatSettings == true, let path = note.settingsPath, let heading = Self.heading(note.section, ui) {
            Button { session.navigate(path) } label: {
                HStack(spacing: 6) {
                    GlyphIcon("gear", size: 16)
                    Text(page: [heading, note.domain ?? note.provider].compactMap { $0 }.joined(separator: " · ")).pageText(14, 20, .medium)
                    GlyphIcon("chevron", size: 14)
                }
            }
            .buttonStyle(CardButtonStyle(bare: true)).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("workspace.chat-settings")
        } else {
            Text(page: ui["settings"]).pageText(17, 27).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private static func heading(_ section: String?, _ ui: WorkspaceStrings) -> String? {
        switch section {
        case "general": ui["settingsGeneral"]
        case "connections": ui["hostConnections"]
        case "models": ui["models"]
        case "profile": ui["settingsProfile"]
        case "security": ui["devices"]
        case "about": ui["settingsAbout"]
        case "permissions": ui["permissions"]
        case "services": ui["museConnectors"]
        case "repositories": ui["repositories"]
        case "secrets": ui["museSecureStore"]
        case "data": ui["museDataControls"]
        case "voice": ui["museVoiceAvatar"]
        case "help": ui["museHelpSupport"]
        case "legal": ui["museLegalInfo"]
        case "browser": ui["museBrowser"]
        case "skills": ui["skills"]
        case "folders": ui["folders"]
        case "websearch": ui["webSearch"]
        case "voiceinput": ui["voiceInput"]
        case "shopping": ui["shopping"]
        default: nil
        }
    }
}

/// A page the agent opened, while it is open.
struct WorkspacePageItem: View {
    @Environment(\.workspaceStrings) private var ui
    let page: WorkspaceClient.Block.Kind.OpenPage
    let session: WorkspaceSession
    @State private var live: Bool?
    @State private var viewing = false

    private var host: String { WorkspaceClient.LivePage(id: page.id, title: page.title, label: "", url: page.url).host }

    var body: some View {
        WorkspaceItemCard(glyph: "globe", title: page.title.isEmpty ? host : page.title, tinted: true, closed: live != true, id: "page.\(page.id)") { viewing = true } lines: {
            Text(page: host).pageText(13, 27).foregroundStyle(Theme.faint).lineLimit(1)
        } end: {
            Text(page: ui[live == true ? "open" : "pageClosed"]).pageText(12, 18, .semibold).padding(.horizontal, 12).frame(height: 26).background(Theme.raised, in: Capsule())
        }
        .disabled(live != true)
        .task(id: session.browserRevision) {
            guard let client = session.client else { return }
            do { _ = try await client.openPages(page.id); live = true } catch { if !Task.isCancelled { live = false } }
        }
        #if os(macOS)
        .sheet(isPresented: $viewing) { viewer }
        #else
        .fullScreenCover(isPresented: $viewing) { viewer }
        #endif
    }

    @ViewBuilder private var viewer: some View { if let client = session.client { WorkspacePageViewer(client: client, session: session, page: page.id) } }
}

/// The text of a page that was kept as a file.
struct WorkspaceDownloadedText: View {
    @Environment(\.workspaceStrings) private var ui
    let path: String
    let chat: Int
    let session: WorkspaceSession
    let open: (String) -> Void
    @State private var text: String?
    @State private var hovered = false

    private var name: String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5, parts[0] == "conversations", parts[1] == "\(chat)", parts[2] == "downloads", parts[3].wholeMatch(of: #/[a-f0-9-]{36}/#) != nil,
              parts[4].wholeMatch(of: #/(?i)[A-Za-z0-9_-][A-Za-z0-9._-]*\.txt/#) != nil else { return nil }
        return String(parts[4])
    }

    var body: some View {
        if let name {
            let shape = UnevenRoundedRectangle(topLeadingRadius: 6, bottomLeadingRadius: 22, bottomTrailingRadius: 22, topTrailingRadius: 22, style: .circular)
            Button { open(path) } label: {
                VStack(alignment: .leading, spacing: 0) {
                    Color.white.aspectRatio(16 / 9, contentMode: .fit)
                        .overlay(alignment: .topLeading) {
                            if let text {
                                Text(page: text).font(.system(size: 10, design: .monospaced)).cardLines(10, 15).foregroundStyle(Color(light: 0x242424, dark: 0x242424)).multilineTextAlignment(.leading)
                                    .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14).padding(.vertical, 12)
                            } else { ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity) }
                        }
                        .clipShape(UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 18, bottomTrailingRadius: 18, topTrailingRadius: 18, style: .circular))
                    HStack(spacing: 8) {
                        GlyphIcon("file", size: 30).foregroundStyle(Color(light: 0x35649C, dark: 0x8CB8F0)).frame(width: 40, height: 40)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(page: name).pageText(14, 20, .semibold).lineLimit(1)
                            Text(page: "TXT").pageText(13, 18).foregroundStyle(Theme.workspaceSecondary)
                        }
                    }
                    .padding(.vertical, 12).padding(.leading, 8).padding(.trailing, 12)
                }
                .padding(.horizontal, 4).padding(.top, 4).frame(maxWidth: 320).background(Color(light: 0xF1F2F4, dark: 0x1F1F20), in: shape)
                .overlay { if hovered { shape.strokeBorder(Theme.frameRule).allowsHitTesting(false) } }.contentShape(shape)
            }
            .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.frame(maxWidth: .infinity, alignment: .leading).accessibilityLabel(name).accessibilityIdentifier("workspace.downloaded-text")
            .task(id: path) { if let client = session.client, let document = try? await client.document(path) { text = String(document.text.prefix(2_000)) } }
        } else {
            Text(page: ui["fileUnavailable"]).pageText(17, 27).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// A card on a surface of its own: what an iPhone or another device's OpenOx left in the chat.
private struct SurfaceCard<Content: View>: View {
    let glyph, title, id: String
    var quiet = false
    var close: (() -> Void)?
    @ViewBuilder let content: () -> Content
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                GlyphIcon(glyph, size: 16).foregroundStyle(quiet ? Theme.workspaceSecondary : Theme.workspaceAccent)
                Text(page: title).pageText(15, 20, .semibold).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            }
            .padding(.trailing, close == nil ? 0 : 32)
            content()
        }
        .padding(EdgeInsets(top: 14, leading: 16, bottom: 16, trailing: 16)).frame(maxWidth: .infinity, alignment: .leading).background(Theme.surface, in: .corner(20))
        .overlay(alignment: .topTrailing) {
            if let close {
                Button(action: close) { GlyphIcon("close", size: 16).foregroundStyle(Theme.workspaceSecondary).frame(width: 36, height: 36).contentShape(Circle()) }
                    .buttonStyle(WorkspacePress()).padding(6).help(ui["close"]).accessibilityLabel(ui["close"]).accessibilityIdentifier("workspace.phone-card-close")
            }
        }
        .padding(.top, 2).padding(.bottom, 6).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.\(id)")
    }
}

private extension View {
    func surfaceLine() -> some View { pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
}

/// Decision 0082: the iPhone's own cards: what needs a computer, and a fact or a reminder to confirm.
struct WorkspacePhoneCard: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.openURL) private var openURL
    let card: WorkspaceClient.Block.Kind.PhoneCard
    let chat: Int
    let session: WorkspaceSession
    let addFiles: () -> Void
    @State private var busy = false

    private func press(_ action: String) {
        busy = true
        Task { await session.answerPhoneCard(card, action, in: chat); busy = false }
    }
    private func setUp() { session.navigate(session.index?.computerPath ?? "computer") }
    private func time(_ iso: String) -> String {
        guard let date = try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: iso.contains("."))) else { return iso }
        return date.formatted(Date.FormatStyle(locale: ui.formatLocale).weekday(.abbreviated).month(.abbreviated).day().hour().minute()).shortHour
    }

    var body: some View {
        Group {
            switch card.type {
            case "line": line
            case "capability": capability
            case "memory":
                SurfaceCard(glyph: "bulb", title: ui["phoneRememberTitle"], id: "phone-card.memory") {
                    Text(page: card.text ?? "").pageText(15, 21).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if let answer = card.answer { done(ui[answer.action == "confirm" ? "phoneRemembered" : "phoneNotSaved"], declined: answer.action != "confirm") }
                    else { buttons { button(ui["phoneRemember"], "confirm", primary: true) { press("confirm") }; button(ui["phoneNotNow"], "dismiss") { press("dismiss") } } }
                }
            default: reminder
            }
        }
        .disabled(busy || session.sending)
    }

    private var line: some View {
        HStack(alignment: .top, spacing: 6) {
            GlyphIcon("laptop", size: 14).foregroundStyle(session.palette.fill).padding(.top, 2)
            CardRow(spacing: 0) {
                Text(page: ui["phoneNeedLine"] + " ").pageText(13, 18).fixedSize(horizontal: false, vertical: true)
                Button(action: setUp) { Text(page: ui["phoneNeedSetUpShort"]).pageText(13, 18, .semibold).foregroundStyle(session.palette.fill).padding(.horizontal, 4) }
                    .buttonStyle(WorkspacePress()).reach(8).accessibilityIdentifier("workspace.phone-line-set-up")
            }
        }
        .foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 2).padding(.bottom, 6).accessibilityElement(children: .contain).accessibilityIdentifier("workspace.phone-line")
    }

    @ViewBuilder private var capability: some View {
        // What was turned down leaves only its place.
        if card.answer?.action == "dismiss" { Color.clear.frame(height: 0) } else {
            let reminded = card.answer?.action == "remind" ? card.answer?.dueAt : nil
            SurfaceCard(glyph: "laptop", title: ui["phoneNeedTitle"], id: "phone-card.capability", close: { press("dismiss") }) {
                Text(page: need).surfaceLine()
                if let reminded { done(ui["phoneReminderSet", ["time": time(reminded)]], off: card.answer?.notifications == "off") }
                buttons {
                    button(ui["phoneNeedSetUp"], "set-up", primary: true, action: setUp)
                    if reminded == nil {
                        if card.remindAt != nil { button(ui["phoneNeedRemind"], "remind") { press("remind") } }
                        else if let url = card.url.flatMap(URL.init(string:)), url.scheme == "https" || url.scheme == "http" { button(ui["phoneNeedWebsiteOpen"], "website") { openURL(url) } }
                        else if card.kind == "folders" { button(ui["phoneNeedFiles"], "files", action: addFiles) }
                    }
                }
            }
        }
    }

    private var need: String {
        switch card.kind {
        case "scheduled": ui["phoneNeedScheduled"]
        case "website": ui["phoneNeedWebsite"]
        case "folders": ui["phoneNeedFolders"]
        case "connectors": ui["phoneNeedConnectors"]
        case "devices": ui["phoneNeedDevices"]
        case "background": ui["phoneNeedBackground"]
        default: ui["phoneNeedComputer"]
        }
    }

    private var reminder: some View {
        SurfaceCard(glyph: "clock", title: ui["phoneReminderTitle"], id: "phone-card.reminder") {
            Text(page: card.text ?? "").pageText(15, 21).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            if let due = card.dueAt {
                Text(page: time(due)).surfaceLine()
                if let answer = card.answer {
                    let set = answer.action == "confirm"
                    done(set ? ui["phoneReminderSet", ["time": time(due)]] : ui["phoneNotSet"], declined: !set, off: answer.notifications == "off")
                } else { buttons { button(ui["phoneSetReminder"], "confirm", primary: true) { press("confirm") }; button(ui["phoneNotNow"], "dismiss") { press("dismiss") } } }
            } else { Text(page: ui["phoneReminderWhen"]).surfaceLine() }
        }
    }

    private func buttons(@ViewBuilder _ content: () -> some View) -> some View { CardRow { content() }.padding(.top, 10) }
    private func button(_ title: String, _ id: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(CardButtonStyle(primary: primary, small: true, accent: session.palette)).accessibilityIdentifier("workspace.phone-card-\(id)")
    }

    /// What the person did: a check for what is set or saved, the words alone for what they turned down.
    private func done(_ text: String, declined: Bool = false, off: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 6) {
                if !declined { GlyphIcon(off ? "warning" : "check", size: 14).foregroundStyle(session.palette.fill).padding(.top, 2) }
                Text(page: text).pageText(13, 18).fixedSize(horizontal: false, vertical: true)
            }
            if off { Text(page: ui["phoneNotificationsOff"]).pageText(13, 18).fixedSize(horizontal: false, vertical: true).padding(.leading, 20) }
        }
        .foregroundStyle(Theme.workspaceSecondary).padding(.top, 6).accessibilityIdentifier("workspace.phone-card-done")
    }
}
