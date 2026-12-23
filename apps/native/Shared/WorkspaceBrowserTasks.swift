import SwiftUI

struct WorkspaceBrowserTasks: View {
    private typealias Item = WorkspaceClient.BrowserTask
    let client: WorkspaceClient
    let session: WorkspaceSession
    let index: WorkspaceClient.Index
    let docked: Bool
    let close: () -> Void
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric private var titleSize: CGFloat = 15
    @ScaledMetric private var siteSize: CGFloat = 14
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
        VStack(alignment: .leading, spacing: 12) {
            if index.browserDesktop {
                if let desktop { computer(desktop) }
                else if desktopFailed {
                    Button { retry += 1 } label: {
                        Label(String(localized: "Check computer status again"), systemImage: "arrow.clockwise")
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.browser-computer-retry")
                }
            }
            if let notice {
                Text(verbatim: notice).font(.callout).accessibilityIdentifier("workspace.browser-notice")
            }
            if let problem {
                Text(verbatim: problem).font(.callout)
                Button(String(localized: "Try Again")) { retry += 1 }
                    .buttonStyle(PillButtonStyle(kind: .secondary))
                    .accessibilityIdentifier("workspace.browser-list-retry")
            } else if let pages {
                heading(pages.count)
                if pages.isEmpty {
                    Text(String(localized: "No browsers open. Start one with +, or ask your agent to look something up."))
                        .font(.callout).foregroundStyle(Theme.workspaceSecondary)
                        .accessibilityIdentifier("workspace.browsers-empty")
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(pages) { item in row(item) }
                    }
                }
            } else { ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24) }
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
        .alert(String(localized: "Close “\(closing?.name ?? "")”?"),
               isPresented: Binding(get: { closing != nil }, set: { if !$0 { closing = nil } }), presenting: closing) { item in
            Button(String(localized: "Close browser"), role: .destructive) { request = .close(item) }
                .accessibilityIdentifier("workspace.browser-confirm-close")
            Button(String(localized: "Cancel"), role: .cancel) {}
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
            Text(count == 1 ? String(localized: "1 browser task") : String(localized: "\(count.formatted()) browser tasks"))
                .font(.system(size: siteSize)).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.browsers-count")
            Spacer(minLength: 0)
            if request != nil { ProgressView().controlSize(.small) }
            WorkspaceAction(title: String(localized: "New browser"), icon: "plus", id: "browser-new") { request = .create }
                .background { Circle().fill(Theme.surface).frame(width: 36, height: 36) }
        }
    }

    private func computer(_ status: WorkspaceScreenClient.Status) -> some View {
        let detail = !status.enabled ? String(localized: "Remote control is off") :
            status.bridge ? String(localized: "Remote control is on") : String(localized: "Not available")
        return layout {
            Button {
                guard current, !session.holdsHostSwitch else { return }
                close()
                session.navigate("computer")
            } label: {
                rowLabel(status.name, detail: detail) {
                    Image(systemName: "display").font(.system(size: 24)).foregroundStyle(Theme.workspaceSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.browser-computer")
            if session.host.kind == .remote && status.canWatch {
                Button(String(localized: "Watch screen")) { watching = true }
                    .font(.callout.weight(.medium)).frame(minHeight: 44).buttonStyle(WorkspacePress())
                    .accessibilityIdentifier("workspace.browser-watch")
            }
        }
    }

    private var layout: AnyLayout {
        stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    }

    private func row(_ item: Item) -> some View {
        layout {
            Button { request = .open(item) } label: {
                rowLabel(item.name, detail: item.subtitle) {
                    if viewer == nil && current { BrowserThumbnail(client: client, session: session, item: item).id(refresh) }
                    else { Color.clear }
                }
            }
            .buttonStyle(WorkspacePress())
            .accessibilityIdentifier("workspace.browser-open.\(item.key)")
            HStack(spacing: 8) {
                if !item.readOnly {
                    WorkspaceAction(title: String(localized: "Ask the agent to take over"), icon: "bubble.left",
                                    id: "browser-ask.\(item.key)", glyph: 16) { request = .draft(item) }
                        .accessibilityValue(item.name)
                        .disabled(session.holdsHostSwitch || session.loading || session.recoveryText != nil)
                }
                WorkspaceAction(title: String(localized: "Close browser"), icon: "xmark",
                                id: "browser-close.\(item.key)", glyph: 14) { closing = item }
                    .accessibilityValue(item.name)
            }
        }
        .frame(minHeight: 64)
    }

    private func rowLabel(_ title: String, detail: String, @ViewBuilder preview: () -> some View) -> some View {
        HStack(spacing: 14) {
            preview()
                .frame(width: 80, height: 52, alignment: .top)
                .background(Theme.surface).clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.outline) }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).font(.system(size: titleSize, weight: .medium))
                Text(verbatim: detail).font(.system(size: siteSize)).foregroundStyle(Theme.workspaceSecondary)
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
            problem = String(localized: "Couldn’t load browser tasks.")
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
                notice = WorkspaceClient.Issue.browserUnconfirmed.localizedDescription
            } else if failure?.status == 404 || failure?.status == 409 {
                notice = WorkspaceClient.Issue.browserChanged.localizedDescription
            } else { notice = error.localizedDescription }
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
                Image(systemName: failed ? "photo.badge.exclamationmark" : "globe").foregroundStyle(Theme.workspaceSecondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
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
