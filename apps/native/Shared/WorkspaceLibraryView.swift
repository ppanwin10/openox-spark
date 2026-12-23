import SwiftUI

private extension WorkspaceClient.Page {
    var libraryGlyph: String {
        switch self {
        case .library: "globe"
        case .images: "image"
        case .videos: "play"
        case .podcasts: "speaker"
        case .system: "folder"
        default: "file"
        }
    }
}

private struct LibraryField: View {
    let page: WorkspaceClient.Page
    let session: WorkspaceSession
    @Binding var finding: Bool
    var sidebar = false
    @FocusState private var editing: Bool
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 16
    @ScaledMetric(relativeTo: .callout) private var cancelSize: CGFloat = 14

    private var query: Binding<String> {
        Binding(get: { session.libraryFilters[page]?.query ?? "" }, set: { value in
            guard session.librarySection == page else { return }
            session.libraryFilters[page, default: .init()].query = value
        })
    }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 10) {
                TextField(String(localized: "Search"), text: query)
                    .font(.system(size: sidebar ? 14 : size)).textFieldStyle(.plain)
                    .autocorrectionDisabled().submitLabel(.search)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($editing).onSubmit { editing = false }
                    .padding(.leading, 28)
                    .overlay(alignment: .leading) {
                        Image("NavSearch").resizable().frame(width: 18, height: 18)
                            .foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true).allowsHitTesting(false)
                    }
                    .frame(minHeight: sidebar ? 36 : 44).contentShape(Rectangle()).onTapGesture { editing = true }
                    .accessibilityLabel(String(localized: "Search Library names and paths"))
                    .accessibilityIdentifier("workspace.filter")
                if !query.wrappedValue.isEmpty {
                    Button {
                        if !sidebar { finding = true }
                        editing = true
                        query.wrappedValue = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.workspaceSecondary)
                            .frame(width: sidebar ? 32 : 44, height: sidebar ? 36 : 44).contentShape(Rectangle())
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(String(localized: "Clear search"))
                    .accessibilityIdentifier("workspace.library-clear")
                }
            }
            .padding(.leading, 13).padding(.trailing, query.wrappedValue.isEmpty ? 13 : 4)
            .background(Color(light: 0xF4F4F4, dark: 0x333333), in: Capsule())
            .overlay { Capsule().strokeBorder(editing ? Theme.workspaceAccent : Theme.outline).allowsHitTesting(false) }
            if !sidebar {
                Button {
                    editing = false
                    finding = false
                    query.wrappedValue = ""
                } label: {
                    Text(String(localized: "Cancel")).font(.system(size: cancelSize, weight: .medium))
                        .padding(.horizontal, 16).frame(minWidth: 44, minHeight: 44).fixedSize(horizontal: true, vertical: false)
                        .background(Color(light: 0xEAEAEA, dark: 0x333435), in: Capsule()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.library-cancel")
            }
        }
        .onChange(of: finding, initial: true) { _, active in if active { editing = true } }
        .onChange(of: editing) { _, active in if active && !sidebar { finding = true } }
    }
}

private struct LibrarySectionButton: View {
    let page: WorkspaceClient.Page
    let current: WorkspaceClient.Page
    let choose: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 8) {
                TabGlyph(key: page.libraryGlyph).stroke(style: .navigation(18))
                    .frame(width: 18, height: 18).accessibilityHidden(true)
                Text(verbatim: page.title).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                #if os(iOS)
                if page == current { Image(systemName: "checkmark").accessibilityHidden(true) }
                #endif
            }
            .padding(.horizontal, 12)
            #if os(macOS)
            .font(.system(size: 14)).frame(minHeight: 36)
            .background(page == current || hovered ? Theme.surface : Color.clear, in: RoundedRectangle(cornerRadius: 12))
            #else
            .font(.callout).padding(.vertical, 6).frame(minHeight: 44)
            #endif
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }
        .accessibilityAddTraits(page == current ? .isSelected : [])
        .accessibilityIdentifier("workspace.library.\(page.id)")
    }
}

#if os(macOS)
struct WorkspaceLibrarySidebar: View {
    let page: WorkspaceClient.Page
    let session: WorkspaceSession

    var body: some View {
        VStack(spacing: 0) {
            LibraryField(page: page, session: session, finding: .constant(false), sidebar: true)
                .id(page).padding(12)
            GeometryReader { bounds in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        title(String(localized: "Files"))
                        section(.library)
                        section(.documents)
                        title(String(localized: "Media")).padding(.top, 44)
                        section(.images)
                        section(.videos)
                        section(.podcasts)
                        Spacer(minLength: 28)
                        section(.system)
                    }
                    .padding(.horizontal, 12).padding(.bottom, 18)
                    .frame(minHeight: bounds.size.height, alignment: .top)
                }
            }
        }
        .focusSection()
        .accessibilityElement(children: .contain).accessibilityLabel(String(localized: "Library"))
        .accessibilityIdentifier("workspace.library-sidebar")
    }

    private func title(_ value: String) -> some View {
        Text(verbatim: value).font(.system(size: 14)).foregroundStyle(Theme.workspaceSecondary)
            .frame(height: 20).padding(.vertical, 8).padding(.leading, 10).accessibilityAddTraits(.isHeader)
    }

    private func section(_ target: WorkspaceClient.Page) -> some View {
        LibrarySectionButton(page: target, current: page) {
            guard session.librarySection == page, let client = session.client, session.uses(client), !session.railBlocked else { return }
            session.navigate(target.path)
        }
    }
}
#endif

struct WorkspaceLibraryView: View {
    enum Layout {
        case sidebar, collapsed, compactDesktop, compact

        var titleMenu: Bool { self == .compactDesktop || self == .compact }
    }
    typealias Row = WorkspaceClient.Collection.Row
    typealias Filter = WorkspaceClient.LibraryFilter
    let page: WorkspaceClient.Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    let layout: Layout
    @Binding var selected: Row?
    @State private var listing: WorkspaceClient.LibraryPage?
    @State private var problem: String?
    @State private var pending: Task<Void, Never>?
    @State private var finding = false
    @State private var choosing = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title) private var titleSize: CGFloat = 28
    @ScaledMetric(relativeTo: .headline) private var sectionSize: CGFloat = 18

    private var filter: Filter { session.libraryFilters[page] ?? .init() }
    private var current: Bool { session.librarySection == page && session.uses(client) }

    var body: some View {
        GeometryReader { bounds in
            let inset: CGFloat = layout.titleMenu && bounds.size.width < 822 ? 20 : 64
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    heading.padding(.bottom, 21)
                    if layout != .sidebar && (finding || !filter.query.isEmpty) {
                        LibraryField(page: page, session: session, finding: $finding).padding(.bottom, 16)
                    }
                    results(width: bounds.size.width - 2 * inset)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, inset)
                .padding(.top, 4).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .onChange(of: filter, initial: true) { old, next in
            load(typing: !next.query.isEmpty && !old.query.utf8.elementsEqual(next.query.utf8))
        }
        .onChange(of: session.reload) { _, _ in load() }
        .onChange(of: layout) { _, next in if next == .sidebar { finding = false } }
        .onDisappear { pending?.cancel(); pending = nil }
    }

    private var heading: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    title
                    HStack { Spacer(); controls }
                }
            } else {
                HStack(spacing: 8) {
                    title
                    Spacer(minLength: 0)
                    controls
                        #if os(macOS)
                        .padding(.top, layout.titleMenu ? 0 : 4)
                        #endif
                }
            }
        }
    }

    @ViewBuilder private var title: some View {
        if layout.titleMenu {
            #if os(iOS)
            Button { choosing = true } label: { choice }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.library")
                .popover(isPresented: $choosing, arrowEdge: .top) {
                    ViewThatFits(in: .vertical) {
                        VStack(spacing: 0) { sections }.fixedSize(horizontal: false, vertical: true)
                        ScrollView { VStack(spacing: 0) { sections } }
                    }
                    .frame(width: typeSize.isAccessibilitySize ? 284 : 218).padding(.vertical, 6)
                    .background { WorkspaceDismissKeys { choosing = false } }
                    .accessibilityAction(.escape) { choosing = false }
                    .presentationCompactAdaptation(.popover)
                    .presentationBackground(Color(light: 0xF4F4F4, dark: 0x333333))
                }
            #else
            Menu { sections } label: { choice }
                .workspaceValueMenu().accessibilityIdentifier("workspace.library")
            #endif
        } else {
            Text(verbatim: page.title).font(.system(size: 34, weight: .semibold)).tracking(-0.35)
                .frame(minHeight: 42).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.library-title")
        }
    }

    private var choice: some View {
        HStack(spacing: 6) {
            Text(verbatim: page.title).font(.system(size: titleSize, weight: .semibold)).tracking(-0.35)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            TabGlyph(key: "chevron").stroke(style: .navigation(20)).rotationEffect(.degrees(90))
                .frame(width: 20, height: 20).foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
        }
        #if os(macOS)
        .frame(minHeight: 36)
        #else
        .frame(minHeight: 44)
        #endif
        .contentShape(Rectangle())
        .accessibilityHint(String(localized: "Choose a library section"))
    }

    private var sections: some View {
        ForEach(WorkspaceClient.Page.libraryPages) { section in
            LibrarySectionButton(page: section, current: page) {
                choosing = false
                if current { session.navigate(section.path) }
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 12) {
            Menu {
                if layout != .sidebar {
                    Button(String(localized: "Search"), systemImage: "magnifyingglass") {
                        if current { finding = true }
                    }.accessibilityIdentifier("workspace.library-find")
                }
                ForEach(Filter.Sort.allCases, id: \.self) { sort in
                    let name = sort == .modified ? String(localized: "Recently modified") : String(localized: "Name A-Z")
                    Button {
                        guard current else { return }
                        session.libraryFilters[page, default: .init()].sort = sort
                    } label: {
                        if filter.sort == sort { Label(name, systemImage: "checkmark") }
                        else { Text(verbatim: name) }
                    }
                    .accessibilityIdentifier("workspace.library-sort.\(sort.rawValue)")
                }
                Button(String(localized: "Reload"), systemImage: "arrow.clockwise") { load() }
                    .accessibilityIdentifier("workspace.library-reload")
                Button(String(localized: "Open full workspace"), systemImage: "arrow.up.forward") {
                    if current { session.openFull(page.path) }
                }.accessibilityIdentifier("workspace.library-full")
            } label: {
                #if os(iOS)
                Image(systemName: "ellipsis").font(.system(size: 18)).frame(width: 44, height: 44)
                #else
                TabGlyph(key: "sort").stroke(style: .navigation(20)).frame(width: 20, height: 20)
                    .frame(width: 36, height: 36)
                #endif
            }
            .workspaceValueMenu().fixedSize()
            .background(Color(light: 0xEAEAEA, dark: 0x333435), in: Circle())
            .accessibilityLabel(String(localized: "Library options")).help(String(localized: "Library options"))
            .accessibilityIdentifier("workspace.library-options")
            Button {
                if current && !session.saving && !session.sending { session.openFull(WorkspaceDestination.create) }
            } label: {
                #if os(iOS)
                TabGlyph(key: "plus").stroke(style: .navigation(22)).frame(width: 22, height: 22)
                    .foregroundStyle(session.palette.ink).frame(width: 44, height: 44).background(session.palette.fill, in: Circle())
                #else
                HStack(spacing: 8) {
                    TabGlyph(key: "plus").stroke(style: .navigation(18)).frame(width: 18, height: 18).accessibilityHidden(true)
                    Text(String(localized: "Create a space")).font(.system(size: 14))
                }
                .foregroundStyle(session.palette.ink).padding(.horizontal, 12).frame(height: 36).background(session.palette.fill, in: Capsule())
                #endif
            }
            .buttonStyle(WorkspacePress()).disabled(session.saving || session.sending || problem != nil)
            .accessibilityLabel(String(localized: "Create a space")).help(String(localized: "Create a space"))
            .accessibilityIdentifier("workspace.library-create")
        }.fixedSize()
    }

    @ViewBuilder private func results(width: CGFloat) -> some View {
        let now = Date.now
        let column: GridItem.Size = typeSize.isAccessibilitySize || width < 365 ? .flexible(minimum: 0) :
            layout == .compact ? .adaptive(minimum: 240) : .adaptive(minimum: 365, maximum: 365)
        if page == .library {
            if let listing, listing.filter == filter {
                let recent = listing.recentSpaces(at: now)
                if !recent.isEmpty {
                    sectionTitle(String(localized: "Recent"))
                    cards(recent, from: listing, column: column, recent: true, now: now).padding(.bottom, 28)
                }
            }
            sectionTitle(String(localized: "All spaces"))
        }
        if let listing, listing.filter == filter {
            if listing.rows.isEmpty {
                let filtered = !filter.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                let empty = page == .library ? String(localized: "No Spaces yet. Create one in chat or add an existing HTML artifact.") :
                    String(localized: "No files in this category yet.")
                Text(filtered ? String(localized: "No matching items") : empty)
                    .foregroundStyle(Theme.secondaryText).padding(.vertical, 20)
                    .accessibilityIdentifier(filtered ? "workspace.library-no-matches" : "workspace.library-empty")
            } else if page == .library {
                cards(listing.rows, from: listing, column: column, recent: false, now: now)
            } else {
                LazyVStack(spacing: 4) {
                    ForEach(listing.rows) { row in
                        Button {
                            if current, filter == listing.filter { selected = row }
                        } label: {
                            LibraryRow(row: row, page: page)
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.item.\(row.id)")
                    }
                }
            }
            if listing.cursor != nil && pending == nil {
                Button {
                    load(after: listing)
                } label: {
                    Text(String(localized: "Show more (\(listing.rows.count.formatted()) of \(listing.total.formatted()))"))
                        .padding(.horizontal, 16).frame(minHeight: 44).background(Theme.surface, in: Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.more-results")
                .frame(maxWidth: .infinity).padding(.vertical, 20)
            }
        }
        if let problem {
            Text(verbatim: problem).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.library-error")
            if filter.query.utf16.count <= 200 {
                Button { load() } label: {
                    Text(String(localized: "Try Again")).padding(.horizontal, 16).frame(minHeight: 44).background(Theme.surface, in: Capsule())
                }
                .buttonStyle(WorkspacePress()).padding(.top, 12).accessibilityIdentifier("workspace.retry-page")
            }
        } else if pending != nil {
            ProgressView().padding(20).frame(maxWidth: .infinity).accessibilityIdentifier("workspace.library-loading")
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: sectionSize, weight: .medium)).accessibilityAddTraits(.isHeader)
            .frame(minHeight: 26).padding(.bottom, 16)
    }

    private func cards(_ rows: [Row], from listing: WorkspaceClient.LibraryPage, column: GridItem.Size, recent: Bool, now: Date) -> some View {
        let gap: CGFloat = layout == .compact ? 24 : 20
        func ready() -> Bool {
            #if os(macOS)
            guard !session.railBlocked else { return false }
            #endif
            return current && filter == listing.filter && !session.sending && !session.saving && selected == nil
        }
        return LazyVGrid(columns: [GridItem(column, spacing: gap, alignment: .topLeading)], alignment: .leading, spacing: gap) {
            ForEach(rows) { row in
                ZStack(alignment: .topTrailing) {
                    Button {
                        guard ready(), !row.missing, let path = row.path else { return }
                        session.navigate(path)
                    } label: {
                        LibrarySpaceCard(row: row, client: client, now: now)
                    }
                    .buttonStyle(WorkspacePress()).disabled(!ready() || row.missing)
                    .accessibilityHint(row.missing ? "" : String(localized: "Open full workspace"))
                    .accessibilityIdentifier(recent ? "workspace.library-recent.\(row.id)" : "workspace.item.\(row.id)")
                    WorkspaceAction(title: String(localized: "Details for \(row.title)"), icon: "info.circle",
                                    id: (recent ? "library-recent-info." : "library-info.") + row.id, size: 44) {
                        if ready() { selected = row }
                    }
                    .disabled(!ready()).padding(8)
                }
            }
        }
    }

    private func load(typing: Bool = false, after previous: WorkspaceClient.LibraryPage? = nil) {
        guard current else { return }
        if let previous {
            guard pending == nil, previous.filter == filter, previous.cursor == listing?.cursor else { return }
        }
        pending?.cancel()
        problem = nil
        let requested = filter
        listing = previous
        guard requested.query.utf16.count <= 200 else {
            problem = String(localized: "Use up to 200 characters to search.")
            pending = nil
            return
        }
        let reload = session.reload
        pending = Task {
            do {
                if typing { try await Task.sleep(for: .milliseconds(250)) }
                guard !Task.isCancelled, current, filter == requested, session.reload == reload else { return }
                let result = try await client.library(page, filter: requested, after: previous)
                guard !Task.isCancelled, current, filter == requested, session.reload == reload else { return }
                listing = result
            } catch {
                guard !Task.isCancelled, current, filter == requested, session.reload == reload else { return }
                session.accessFailed(error, from: client)
                listing = nil
                problem = (error as? ComputerAPI.Failure)?.status == 409 ?
                    String(localized: "The Library changed. Refresh to see the latest items.") : String(localized: "Couldn’t load this list.")
            }
            pending = nil
        }
    }
}

private struct LibrarySpaceCard: View {
    let row: WorkspaceClient.Collection.Row
    let client: WorkspaceClient
    let now: Date
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var nameSize: CGFloat = 16
    @ScaledMetric(relativeTo: .callout) private var detailSize: CGFloat = 14

    private var detail: String {
        if row.missing { return String(localized: "Entry file unavailable") }
        let day: String
        if let date = row.recentSpaceDate(at: now) {
            day = Calendar.current.isDate(date, inSameDayAs: now) ? String(localized: "Today") : date.formatted(.dateTime.weekday(.abbreviated))
        } else {
            day = String(localized: "No recent activity")
        }
        return String(localized: "Space · \(day)")
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 18)
        VStack(spacing: 0) {
            Theme.surface.aspectRatio(1.6, contentMode: .fit)
                .overlay {
                    if row.missing {
                        Image(systemName: "exclamationmark.triangle").font(.system(size: 32))
                    } else if let icon = row.spaceIcon {
                        WorkspaceSpaceMark(client: client, artwork: icon, size: 56)
                    } else {
                        TabGlyph(key: "globe").stroke(style: .navigation(36)).frame(width: 36, height: 36)
                    }
                }
                .foregroundStyle(Theme.workspaceSecondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: row.title).font(.system(size: nameSize, weight: .medium))
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                Text(verbatim: detail).font(.system(size: detailSize)).foregroundStyle(Theme.workspaceSecondary)
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
            .overlay(alignment: .top) { Theme.outline.frame(height: 1) }
        }
        .foregroundStyle(Theme.text).background(Theme.surface).clipShape(shape)
        .overlay { shape.strokeBorder(Theme.outline).allowsHitTesting(false) }
        .contentShape(shape)
    }
}

private struct LibraryRow: View {
    let row: WorkspaceClient.Collection.Row
    let page: WorkspaceClient.Page
    @ScaledMetric(relativeTo: .subheadline) private var nameSize: CGFloat = 15
    @ScaledMetric(relativeTo: .caption) private var detailSize: CGFloat = 12

    private var detail: String {
        if row.missing { return String(localized: "Entry file unavailable") }
        guard let path = row.document else { return row.body }
        guard let modified = row.libraryFile?.modified, modified > 0 else { return path }
        let when = Date(timeIntervalSince1970: modified / 1000).formatted(.relative(presentation: .numeric, unitsStyle: .abbreviated))
        return path + " - " + when
    }

    private var glyph: String {
        guard let path = row.document else { return page.libraryGlyph }
        if WorkspaceClient.supportsPicture(path) { return "image" }
        if WorkspaceMedia.supports(path) { return WorkspaceMedia.isVideo(path) ? "play" : "speaker" }
        if ["html", "htm"].contains((path as NSString).pathExtension.lowercased()) { return "globe" }
        return page == .system ? "file" : page.libraryGlyph
    }

    var body: some View {
        HStack(spacing: 14) {
            Group {
                if row.missing { Image(systemName: "exclamationmark.triangle").font(.system(size: 22)) }
                else { TabGlyph(key: glyph).stroke(style: .navigation(24)).frame(width: 24, height: 24) }
            }
            .foregroundStyle(Theme.secondaryText).frame(width: 48, height: 48)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10)).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: row.title).font(.system(size: nameSize, weight: .medium))
                if !detail.isEmpty {
                    Text(verbatim: detail).font(.system(size: detailSize)).foregroundStyle(Theme.workspaceSecondary)
                        .frame(minHeight: 18, alignment: .leading)
                }
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 8).frame(minHeight: 72)
        .padding(.bottom, 1).overlay(alignment: .bottom) { Theme.outline.frame(height: 1) }
        .contentShape(Rectangle())
    }
}
