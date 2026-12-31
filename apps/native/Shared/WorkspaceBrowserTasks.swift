import SwiftUI

struct WorkspaceBrowserTasks: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Item = WorkspaceClient.BrowserTask
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let docked: Bool
    let close: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var pages: [Item]?
    @State private var problem: String?
    @State private var notice: String?
    @State private var retry = 0
    @State private var request: Action?
    @State private var closing: Item?
    @State private var viewer: Presentation?
    @State private var desktop: WorkspaceScreenClient.Status?
    @State private var desktopFailed = false
    @State private var watching = false

    private enum Action: Equatable {
        case open(Item), create, draft(Item), close(Item)
    }

    private struct Presentation: Identifiable {
        let item: Item
        let control: Bool
        var id: UUID { item.id }
    }

    private var current: Bool {
        phase == .active && session.uses(client) && session.index?.nativeBrowserTasks == true && client.matchesAccessHost(session.host)
    }
    private var stacked: Bool { typeSize >= .xxLarge }
    private var refresh: String { "\(session.reload)-\(session.browserRevision)-\(retry)-\(current)-\(viewer == nil)" }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let problem { PanelProblem(text: problem, id: "browsers") { retry += 1 } }
            else if let pages, desktop != nil || desktopFailed || !index.browserDesktop || watching {
                if let desktop { computer(desktop) }
                heading(pages.count).padding(.top, 4).padding(.bottom, pages.isEmpty ? 4 : 12)
                if let notice {
                    Text(verbatim: notice).pageText(14, 21).foregroundStyle(Theme.problem).fixedSize(horizontal: false, vertical: true).padding(.vertical, 6)
                        .accessibilityIdentifier("workspace.browser-notice")
                }
                if pages.isEmpty {
                    PanelNote(text: ui("No browsers open. Start one with +, or ask your agent to look something up."), id: "browsers-empty")
                } else {
                    VStack(spacing: 0) { ForEach(pages) { item in row(item) } }
                }
            } else { PanelWaiting() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(!current || request != nil || session.sending || session.saving)
        .task(id: refresh) { await load() }
        .task(id: "\(session.computerRevision)-\(index.browserDesktop)-\(current)-\(watching)-\(retry)") {
            guard current, index.browserDesktop, !watching else { desktop = nil; return }
            desktopFailed = false
            do {
                let status = try await client.screen.status()
                if current && !Task.isCancelled { desktop = status }
            } catch {
                guard current, !Task.isCancelled else { return }
                desktop = nil
                desktopFailed = true
                session.accessFailed(error, from: client)
            }
        }
        .task(id: request) { if let request { await perform(request) } }
        .onChange(of: session.selection) { _, _ in request = nil; closing = nil }
        .onChange(of: phase) { _, value in
            if value != .active { request = nil; closing = nil; pages = nil }
        }
        .alert(ui("Close “\(closing?.name(ui) ?? "")”?"),
               isPresented: Binding(get: { closing != nil }, set: { if !$0 { closing = nil } }), presenting: closing) { item in
            Button(ui("Close browser"), role: .destructive) { request = .close(item) }
                .accessibilityIdentifier("workspace.browser-confirm-close")
            Button(ui("Cancel"), role: .cancel) {}
        }
        .workspaceScreen(isPresented: $watching, client: client, session: session)
        #if os(iOS)
        .fullScreenCover(item: $viewer) { value in browser(value) }
        #else
        .sheet(item: $viewer) { value in
            browser(value).frame(minWidth: 460, idealWidth: 860, maxWidth: 1180, minHeight: 380, idealHeight: 640, maxHeight: 860)
        }
        #endif
    }

    private func browser(_ value: Presentation) -> some View {
        WorkspaceBrowserViewer(client: client, session: session, item: value.item, control: value.control)
    }

    private func heading(_ count: Int) -> some View {
        HStack(spacing: 12) {
            PanelHeading(title: count == 1 ? ui("1 browser task") : ui("\(count.formatted()) browser tasks"), id: "browsers-count")
            if request != nil { PanelSpinner() }
            PageIconButton(icon: "plus", title: ui("New browser"), id: "browser-new", size: 18) { request = .create }.background(Theme.raised, in: Circle())
        }
    }

    private func computer(_ status: WorkspaceScreenClient.Status) -> some View {
        let detail = !status.enabled ? ui("Remote control is off") :
            status.bridge ? ui("Remote control is on") : ui("Not available")
        return layout {
            Button {
                guard current, !session.holdsHostSwitch else { return }
                close()
                session.navigate("computer")
            } label: {
                rowLabel(status.name, detail: detail) {
                    GlyphIcon("monitor", size: 26).foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.browser-computer")
            if session.host.kind == .remote && status.canWatch {
                Button(ui(LocalizedStringResource("desktop.control", defaultValue: "Control"))) { watching = true }.buttonStyle(PageButtonStyle(height: 32, inset: 12)).accessibilityIdentifier("workspace.browser-watch")
            }
        }
        .frame(minHeight: 64)
    }

    private var layout: AnyLayout {
        stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    }

    private func row(_ item: Item) -> some View {
        layout {
            Button { request = .open(item) } label: {
                rowLabel(item.name(ui), detail: item.subtitle(ui)) {
                    if viewer == nil && current { BrowserThumbnail(client: client, session: session, item: item).id(refresh) }
                    else { Color.clear }
                }
            }
            .buttonStyle(WorkspacePress())
            .accessibilityIdentifier("workspace.browser-open.\(item.key)")
            HStack(spacing: 8) {
                if !item.readOnly {
                    PageIconButton(icon: "chat", title: ui("Ask the agent to take over"), id: "browser-ask.\(item.key)", size: 18) { request = .draft(item) }
                        .accessibilityValue(item.name(ui))
                        .disabled(session.holdsHostSwitch || session.loading || session.recoveryText != nil)
                }
                PageIconButton(icon: "close", title: ui("Close browser"), id: "browser-close.\(item.key)", size: 18) { closing = item }
                    .accessibilityValue(item.name(ui))
            }
        }
        .frame(minHeight: 64)
    }

    private func rowLabel(_ title: String, detail: String, @ViewBuilder preview: () -> some View) -> some View {
        HStack(spacing: 14) {
            preview()
                .frame(width: 80, height: 52, alignment: .top)
                .background(Theme.raised).clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Color(red: 142 / 255, green: 142 / 255, blue: 147 / 255).opacity(0.3)) }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: title).pageText(15, 20, .medium)
                Text(verbatim: detail).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
            }
            .lineLimit(stacked ? nil : 1).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4).contentShape(Rectangle())
    }

    private func load() async {
        guard current, viewer == nil else { return }
        do {
            let items = try await client.browserTasks()
            guard current, !Task.isCancelled else { return }
            pages = items
            problem = nil
        } catch {
            guard current, !Task.isCancelled else { return }
            pages = nil
            problem = ui.unread(error)
            session.accessFailed(error, from: client)
        }
    }

    private func perform(_ action: Action) async {
        defer { if request == action { request = nil } }
        guard current, !Task.isCancelled, !session.sending, !session.saving else { return }
        notice = nil
        do {
            switch action {
            case .open(let item):
                let page = try await client.reviewBrowser(item)
                if current && !Task.isCancelled { viewer = Presentation(item: page, control: false) }
            case .create:
                let page = try await client.newBrowser()
                if current && !Task.isCancelled { viewer = Presentation(item: page, control: true) }
            case .draft(let item):
                try await session.prepareBrowserDraft(item, using: client)
                if !docked { close() }
            case .close(let item):
                try await client.closeBrowser(item)
                retry += 1
            }
        } catch {
            guard current, !Task.isCancelled else { return }
            let failure = error as? ComputerAPI.Failure
            if error is DecodingError || failure?.deliveryUncertain == true {
                notice = ui.error(WorkspaceClient.Issue.browserUnconfirmed)
            } else if failure?.status == 404 || failure?.status == 409 {
                notice = ui.error(WorkspaceClient.Issue.browserChanged)
            } else { notice = ui.error(error) }
            session.accessFailed(error, from: client)
            retry += 1
        }
    }
}

private struct BrowserThumbnail: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let item: WorkspaceClient.BrowserTask
    @State private var image: CGImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            if let image { Image(decorative: image, scale: 1).resizable().scaledToFill() }
            else {
                GlyphIcon(failed ? "image" : "globe").foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: item) {
            image = nil
            failed = false
            do {
                let result = try await client.browserThumbnail(item)
                if !Task.isCancelled && session.uses(client) { image = result }
            } catch {
                guard !Task.isCancelled else { return }
                failed = true
                session.accessFailed(error, from: client)
            }
        }
    }
}
