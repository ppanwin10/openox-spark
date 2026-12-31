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
    @Environment(\.workspaceStrings) private var ui
    let page: WorkspaceClient.Page
    let session: WorkspaceSession
    @Binding var finding: Bool
    var sidebar = false
    @FocusState private var editing: Bool
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 16

    private var query: Binding<String> {
        Binding(get: { session.libraryFilters[page]?.query ?? "" }, set: { value in
            guard session.librarySection == page else { return }
            session.libraryFilters[page, default: .init()].query = String(value.prefix(200))
        })
    }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 10) {
                GlyphIcon("search", size: sidebar ? 15.5 : 17.2)
                TextField(ui("Search"), text: query, prompt: Text(ui("Search")).foregroundStyle(Theme.placeholder))
                    .font(.system(size: sidebar ? 14 : size)).textFieldStyle(.plain)
                    .autocorrectionDisabled().submitLabel(.search)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($editing).onSubmit { editing = false }.offset(y: sidebar ? 0 : 0.5)
                    .frame(minHeight: sidebar ? 36 : 44).contentShape(Rectangle()).onTapGesture { editing = true }
                    .accessibilityLabel(ui("Search Library names and paths"))
                    .accessibilityIdentifier("workspace.filter")
                if !query.wrappedValue.isEmpty {
                    Button {
                        if !sidebar { finding = true }
                        editing = true
                        query.wrappedValue = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: sidebar ? 14 : 16)).frame(width: sidebar ? 14 : 16, height: sidebar ? 36 : 44).contentShape(Rectangle().inset(by: -8))
                    }
                    .buttonStyle(PagePlainStyle()).accessibilityLabel(ui("Clear search"))
                    .accessibilityIdentifier("workspace.library-clear")
                }
            }
            .foregroundStyle(Theme.workspaceSecondary).padding(.horizontal, 13)
            .background(Color(light: 0xF4F4F4, dark: 0x333333), in: Capsule(style: .circular))
            .overlay { Capsule(style: .circular).strokeBorder(Color(light: 0x8E8E93, dark: 0x9A9A9A).opacity(0.3)).allowsHitTesting(false) }
            .modifier(PageFocus(shape: Capsule(style: .circular), shown: editing))
            if !sidebar {
                Button(ui("Cancel"), action: cancel).buttonStyle(PageControlStyle(height: 44)).fixedSize()
                    .accessibilityIdentifier("workspace.library-cancel")
            }
        }
        #if os(macOS)
        .onExitCommand(perform: sidebar ? nil : { cancel() })
        #endif
        .onChange(of: finding, initial: true) { _, active in if active { editing = true } }
        .onChange(of: editing) { _, active in if active && !sidebar { finding = true } }
    }

    private func cancel() {
        editing = false
        finding = false
        query.wrappedValue = ""
    }
}

#if os(macOS)
private struct LibrarySectionButton: View {
    @Environment(\.workspaceStrings) private var ui
    let page: WorkspaceClient.Page
    let current: WorkspaceClient.Page
    let choose: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 8) {
                GlyphIcon(page.libraryGlyph, size: 18)
                Text(verbatim: page.title(ui)).pageText(14, 20).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12).frame(minHeight: 36)
            .background(page == current || hovered ? Theme.surface : Color.clear, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(PagePlainStyle()).onHover { hovered = $0 }
        .accessibilityAddTraits(page == current ? .isSelected : [])
        .accessibilityIdentifier("workspace.library.\(page.id)")
    }
}

struct WorkspaceLibrarySidebar: View {
    @Environment(\.workspaceStrings) private var ui
    let page: WorkspaceClient.Page
    let session: WorkspaceSession

    var body: some View {
        VStack(spacing: 0) {
            LibraryField(page: page, session: session, finding: .constant(false), sidebar: true)
                .id(page).padding(12)
            GeometryReader { bounds in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        title(ui("Files"))
                        section(.library)
                        section(.documents)
                        title(ui("Media")).padding(.top, 44)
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
        .accessibilityElement(children: .contain).accessibilityLabel(ui("Library"))
        .accessibilityIdentifier("workspace.library-sidebar")
    }

    private func title(_ value: String) -> some View {
        Text(verbatim: value).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
            .padding(.vertical, 8).padding(.leading, 10).accessibilityAddTraits(.isHeader)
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
    @Environment(\.workspaceStrings) private var ui
    enum Layout {
        /// `workbench`: beside the chat a Space is made in.
        case sidebar, collapsed, compactDesktop, compact, workbench

        var titleMenu: Bool { self != .sidebar && self != .collapsed }
    }
    typealias Row = WorkspaceClient.Collection.Row
    typealias Filter = WorkspaceClient.LibraryFilter
    let page: WorkspaceClient.Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    let layout: Layout
    @State private var model: WorkspaceLibraryModel
    @State private var finding = false
    @State private var editing: SpaceEditing?
    @State private var stale = false
    @State private var titleHovered = false
    @State private var height: CGFloat = 800
    @FocusState private var retrying: Bool
    @State private var failurePlace: CGFloat?
    @Environment(\.pageRoom) private var room
    @Environment(\.dynamicTypeSize) private var typeSize

    struct SpaceEditing: Identifiable {
        let id = UUID()
        let space: WorkspaceClient.SavedSpace?
    }

    init(page: WorkspaceClient.Page, client: WorkspaceClient, session: WorkspaceSession, layout: Layout) {
        self.page = page
        self.client = client
        self.session = session
        self.layout = layout
        _model = State(initialValue: WorkspaceLibraryModel(page: page, client: client, session: session))
    }

    private var filter: Filter { model.filter }

    var body: some View {
        GeometryReader { bounds in
            let inset: CGFloat = layout != .workbench && layout.titleMenu && bounds.size.width < 822 ? 20 : 64
            ScrollViewReader { reader in ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    heading.padding(.bottom, 21)
                    if layout != .sidebar && (finding || !filter.query.isEmpty) {
                        LibraryField(page: page, session: session, finding: $finding).padding(.bottom, 16)
                    }
                    results(width: bounds.size.width - 2 * inset)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, inset)
                .padding(.top, 4 + room).padding(.bottom, page == .library ? 15.5 : 16)
            }
            // A change can fail far above or below where it was asked for.
            .onChange(of: failurePlace) { old, place in
                guard old == nil, let place, place - 18 < room || place + 18 > bounds.size.height else { return }
                reader.scrollTo("failure", anchor: UnitPoint(x: 0, y: ((room + bounds.size.height - 8) / 2 - 18.5) / (bounds.size.height - 36)))
            } }
            .overlay(alignment: .top) {
                if room > 0 {
                    LinearGradient(colors: [.workspaceBackground.opacity(0.375), .workspaceBackground.opacity(0)], startPoint: .top, endPoint: .bottom)
                        .frame(height: 6).allowsHitTesting(false)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .overlay(alignment: .bottomLeading) { toast(in: bounds) }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .onChange(of: filter, initial: true) { old, next in
            if old != next, !old.query.utf8.elementsEqual(next.query.utf8) { model.search() } else { model.load() }
        }
        .onChange(of: session.reload) { _, _ in refresh() }
        .onChange(of: model.held) { _, held in if !held && stale { refresh() } }
        .onChange(of: layout) { _, next in if next == .sidebar { finding = false } }
        .onDisappear { model.stop(); model.answered() }
        .sheet(item: $model.asking, onDismiss: model.answered) { review in
            WorkspaceRemovalSheet(review: review, accent: session.palette) { model.answered() }.workspaceLanguage(ui)
        }
        .sheet(item: $editing, onDismiss: refresh) { item in
            WorkspaceSpaceEditor(space: item.space, client: client, session: session, height: height) { model.say($0) }.workspaceLanguage(ui)
        }
    }

    /// The Host said that something changed: read again, or once what is open is done.
    private func refresh() {
        stale = model.held || editing != nil || model.asking != nil
        if !stale { model.load(keeping: true) }
    }

    private func toast(in bounds: GeometryProxy) -> some View {
        Group {
            if let words = model.toast {
                let frame = bounds.frame(in: .global), width = min(560, bounds.size.width - 32)
                HStack(spacing: 8) {
                    GlyphIcon("check", size: 16).foregroundStyle(Theme.link)
                    Text(verbatim: words).pageText(15, 20, .semibold)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 15).padding(.vertical, 11)
                .frame(width: width).background(Color.workspaceBackground.opacity(0.72), in: Capsule(style: .circular)).background(.ultraThinMaterial, in: Capsule(style: .circular))
                .overlay { Capsule(style: .circular).strokeBorder(Theme.outline) }
                .offset(x: max(3, frame.maxX / 2 - 280 - frame.minX), y: -8)
                .transition(.opacity).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.library-toast")
            }
        }
        .animation(.easeOut(duration: 0.16), value: model.toast)
        .allowsHitTesting(false)
    }

    // MARK: Heading

    private var heading: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    title
                    HStack { Spacer(); controls }
                }
            } else if layout == .workbench {
                HStack(alignment: .top, spacing: 16) {
                    title.fixedSize()
                    controls.padding(.top, 2)
                    Spacer(minLength: 0)
                }
                .padding(.top, 2)
            } else {
                HStack(spacing: 16) {
                    title.frame(maxWidth: .infinity, alignment: .leading)
                    controls
                        #if os(macOS)
                        .padding(.top, 4)
                        #endif
                }
            }
        }
    }

    @ViewBuilder private var title: some View {
        if layout.titleMenu {
            Menu {
                ForEach(WorkspaceClient.Page.libraryPages) { section in
                    PageMenuItem(title: section.title(ui), icon: section.libraryGlyph, id: "workspace.library.\(section.id)", checked: section == page) {
                        if model.current { session.navigate(section.path) }
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Text.pageTitle(page.title(ui), size: 28).pageText(28, 36, .semibold).lineLimit(1).offset(y: -1)
                    GlyphIcon("chevron", size: 20).rotationEffect(.degrees(90)).foregroundStyle(Theme.workspaceSecondary)
                }
                #if os(iOS)
                .frame(minHeight: 44)
                #else
                .frame(maxWidth: layout == .workbench ? nil : .infinity, alignment: .leading)
                .background(titleHovered ? Theme.desktopSelection : .clear, in: RoundedRectangle(cornerRadius: 10))
                .onHover { titleHovered = $0 }
                #endif
                .contentShape(Rectangle())
            }
            .workspaceValueMenu().accessibilityHint(ui("Choose a library section")).accessibilityIdentifier("workspace.library")
        } else {
            Text.pageTitle(page.title(ui), size: 34).pageText(34, 42, .semibold).foregroundStyle(Theme.pageTitle)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.library-title")
        }
    }

    private func create() {
        guard model.current, !session.saving, !session.sending else { return }
        session.startSpace()
    }

    @ViewBuilder private var controls: some View {
        #if os(iOS)
        phoneControls
        #else
        if page == .library && !model.loaded && model.loading {
            HStack(spacing: 12) {
                LibraryPlaceholder(width: 61)
                LibraryPlaceholder(width: 36)
                LibraryPlaceholder(width: 137)
            }
            .accessibilityHidden(true)
        } else {
            HStack(spacing: 12) {
                Button(model.selecting ? ui("Done") : ui("Select")) { model.select(!model.selecting) }
                    .buttonStyle(PageControlStyle(inset: 15)).disabled(model.held || page == .system)
                    .accessibilityAddTraits(model.selecting ? .isSelected : []).accessibilityIdentifier("workspace.library-select")
                PageMenu(off: model.held) { sorting } face: { GlyphIcon("sort", size: 20).offset(y: -0.5).modifier(PageCircle(back: Theme.raised)) }
                    .accessibilityLabel(ui("Sort and options")).accessibilityIdentifier("workspace.library-options")
                if model.selecting { removeChosen }
                else {
                    Button(action: create) { HStack(spacing: 6) { GlyphIcon("plus", size: 18).pageLevel(); Text(ui("Create a space")) } }
                        .buttonStyle(PageControlStyle(kind: .primary, inset: 12, accent: session.palette)).disabled(model.held)
                        .accessibilityIdentifier("workspace.library-create")
                }
            }
            .fixedSize()
        }
        #endif
    }

    private var removeChosen: some View {
        Button { Task { await model.removeChosen() } } label: {
            HStack(spacing: 6) { Text(ui("\(model.selected.count) selected")); GlyphIcon("trash", size: 16).pageLevel() }
        }
        .buttonStyle(PageControlStyle(inset: 14)).disabled(model.held || model.chosen.isEmpty || model.deletionUnavailable)
        .accessibilityLabel(ui("\(model.selected.count) selected") + ", " + ui("Remove")).accessibilityIdentifier("workspace.library-remove")
    }

    #if os(iOS)
    private var phoneControls: some View {
        HStack(spacing: 12) {
            if model.selecting {
                Button(ui("Done")) { model.select(false) }.buttonStyle(PageControlStyle(inset: 15)).disabled(model.held)
                    .accessibilityIdentifier("workspace.library-select")
                removeChosen
            } else {
                PageMenu(off: model.held) {
                    if page != .system {
                        PageMenuItem(title: ui("Select"), icon: "checkSquare", id: "workspace.library-select") { model.select(true) }
                        Divider()
                    }
                    sorting
                } face: { GlyphIcon("more", size: 20).modifier(PageCircle(size: 44, back: Theme.raised)) }
                    .accessibilityLabel(ui("Library options")).accessibilityIdentifier("workspace.library-options")
                Button(action: create) {
                    GlyphIcon("plus", size: 22).foregroundStyle(session.palette.ink).frame(width: 44, height: 44).background(session.palette.fill, in: Circle())
                }
                .buttonStyle(PagePlainStyle()).disabled(model.held)
                .accessibilityLabel(ui("Create a space")).accessibilityIdentifier("workspace.library-create")
            }
        }
        .fixedSize()
    }
    #endif

    @ViewBuilder private var sorting: some View {
        if layout != .sidebar {
            PageMenuItem(title: ui("Search"), icon: "search", id: "workspace.library-find") { if model.current { finding = true } }
        }
        PageMenuItem(title: ui("Recently modified"), icon: "clock", id: "workspace.library-sort.modified") { sort(.modified) }
        PageMenuItem(title: ui("Name A-Z"), icon: "file", id: "workspace.library-sort.name") { sort(.name) }
        PageMenuItem(title: ui("Add an existing Space"), icon: "globe", id: "workspace.library-register") { editing = .init(space: nil) }
        PageMenuItem(title: ui("Reload"), icon: "reload", id: "workspace.library-reload") { model.load() }
    }

    private func sort(_ order: Filter.Sort) {
        guard model.current else { return }
        if filter.sort == order { model.load() } else { session.libraryFilters[page, default: .init()].sort = order }
    }

    // MARK: What is there

    @ViewBuilder private func results(width: CGFloat) -> some View {
        let recent = model.recent
        if page == .library {
            if !recent.isEmpty {
                sectionTitle(ui("Recent"))
                cards(recent, width: width, recent: true).padding(.bottom, 27.5)
            }
            sectionTitle(ui("All spaces"))
        } else if model.showsDeletionNote {
            Text.page(ui("This Host or selection cannot verify safe file deletion. Use Library on an updated Host and select only supported originals."))
                .pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 13).accessibilityIdentifier("workspace.library-undeletable")
        }
        status(width: width)
        if model.rows.isEmpty {
            if model.listing != nil && !model.loading && model.problem == nil {
                Text.page(model.searching ? ui("No matching items") : page == .library ? ui("No Spaces yet. Create one in chat or add an existing HTML artifact.") :
                    ui("No files in this category yet."))
                    .pageText(14, 22).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true).padding(.vertical, 20)
                    .accessibilityIdentifier(model.searching ? "workspace.library-no-matches" : "workspace.library-empty")
            }
        } else if page == .library {
            cards(model.rows, width: width, recent: false)
        } else {
            LazyVStack(spacing: 4) {
                ForEach(model.rows) { row in LibraryFileRow(row: row, page: page, model: model, open: open) }
            }
        }
        if let listing = model.listing, listing.cursor != nil {
            Button { model.load(more: true) } label: {
                Text.page(ui("Show more (\(listing.rows.count) of \(listing.total))"))
            }
                .buttonStyle(PageControlStyle()).disabled(model.loading || model.held).accessibilityIdentifier("workspace.more-results")
                .frame(maxWidth: .infinity).padding(.vertical, 20)
        }
    }

    @ViewBuilder private func status(width: CGFloat) -> some View {
        Group {
            if let problem = model.problem {
                VStack(alignment: .leading, spacing: 0) {
                    Text.page(problem).pageText(14, 21).foregroundStyle(Theme.pageFailure).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("workspace.library-error")
                    Button(ui("Try again")) { model.load() }.buttonStyle(PageControlStyle()).focused($retrying).accessibilityIdentifier("workspace.retry-page")
                        .id("failure").onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView).midY } action: { failurePlace = $0 }
                        .onDisappear { failurePlace = nil }
                }
                #if os(macOS)
                .onAppear { if NSApp.isFullKeyboardAccessEnabled, !(NSApp.keyWindow?.firstResponder is NSText) { retrying = true } }
                #endif
            } else if model.saving && !model.loading {
                progress(ui("Working… Wait for confirmation before closing."), id: "workspace.library-saving")
            } else if model.loading && !model.loaded && page == .library {
                if model.skeleton { LibrarySkeleton(width: width) }
            } else if model.loading {
                if !model.waiting { progress(ui("Loading..."), id: "workspace.library-loading") }
            } else if let confirmed = model.confirmed {
                Text.page(confirmed).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.library-confirmed")
            }
        }
        .padding(.bottom, 16)
    }

    private func progress(_ words: String, id: String) -> some View {
        HStack(spacing: 8) {
            PageSpinner()
            Text(verbatim: words).pageText(14, 21).foregroundStyle(Theme.text)
        }
        .padding(.top, model.showsDeletionNote ? 1 : 0)
        .accessibilityElement(children: .combine).accessibilityIdentifier(id)
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(verbatim: text).pageText(18, 26, .medium).accessibilityAddTraits(.isHeader).padding(.bottom, 16)
    }

    private func columns(_ width: CGFloat) -> (GridItem.Size, CGFloat) {
        if typeSize.isAccessibilitySize { return (.flexible(minimum: 0), 20) }
        if layout == .compact || layout == .workbench { return (.adaptive(minimum: min(240, width)), 24) }
        return (width < 365 ? .flexible(minimum: 0) : .adaptive(minimum: 365, maximum: 365), 20)
    }

    private func cards(_ rows: [Row], width: CGFloat, recent: Bool) -> some View {
        let (column, gap) = columns(width)
        return LazyVGrid(columns: [GridItem(column, spacing: gap, alignment: .topLeading)], alignment: .leading, spacing: gap) {
            ForEach(rows) { row in
                if let space = row.space {
                    LibrarySpaceCard(row: row, space: space, model: model, iconOnly: row.id == model.listing?.iconPreview && !row.missing,
                                     id: recent ? "library-recent." : "item.", open: { open(row) }, edit: { editing = .init(space: space) })
                }
            }
        }
    }

    private func open(_ row: Row) {
        guard model.current, !model.saving, !session.sending else { return }
        #if os(macOS)
        guard !session.railBlocked else { return }
        #endif
        if let path = row.document {
            guard !row.missing else { return }
            session.view(WorkspaceFile(path: path, source: row.libraryFile.map { .library(page, $0) } ?? .attachment))
        } else if let path = row.path { session.openSpace(path) }
    }
}

private struct LibraryPlaceholder: View {
    let width: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var faint = false

    var body: some View {
        Capsule(style: .circular).fill(Theme.raised).frame(width: width, height: 36).opacity(faint ? 0.5 : 1)
            .onAppear { if !reduced { withAnimation(.easeInOut(duration: 1).repeatForever(autoreverses: true)) { faint = true } } }
    }
}

/// Where the Spaces will be.
private struct LibrarySkeleton: View {
    @Environment(\.workspaceStrings) private var ui
    let width: CGFloat

    var body: some View {
        let two = width >= 750, side = min(365, two ? (width - 20) / 2 : width)
        HStack(spacing: 20) {
            card(side, 0.52)
            if two { card(side, 0.38) }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(ui("Loading…")).accessibilityIdentifier("workspace.library-loading")
    }

    private func card(_ side: CGFloat, _ name: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 16).fill(Theme.surface).frame(width: side, height: 292)
            .overlay(alignment: .bottomLeading) {
                VStack(alignment: .leading, spacing: 10) {
                    RoundedRectangle(cornerRadius: 5).fill(Theme.text.opacity(0.12)).frame(width: (side - 32) * name, height: 14)
                    RoundedRectangle(cornerRadius: 5).fill(Theme.text.opacity(0.08)).frame(width: (side - 32) * 0.82, height: 10)
                }
                .padding(16)
            }
    }
}

/// The box that takes one of the rows into what is chosen.
private struct LibraryChoice: View {
    @Environment(\.workspaceStrings) private var ui
    let row: WorkspaceClient.Collection.Row
    let model: WorkspaceLibraryModel

    var body: some View {
        let on = model.selected.contains(row.id)
        Button { model.toggle(row) } label: {
            PageCheck(on: on, accent: model.session.palette).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(PagePlainStyle()).disabled(model.held)
        .accessibilityLabel(ui("Select \(row.title)")).accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
        .accessibilityIdentifier("workspace.library-choose.\(row.id)")
    }
}

private struct LibrarySpaceCard: View {
    @Environment(\.workspaceStrings) private var ui
    let row: WorkspaceClient.Collection.Row
    let space: WorkspaceClient.SavedSpace
    let model: WorkspaceLibraryModel
    let iconOnly: Bool
    let id: String
    let open, edit: () -> Void
    @State private var hovered = false
    @FocusState private var focused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var detail: String {
        if space.missing { return ui("Entry file unavailable") }
        let day: String
        if let date = row.recentSpaceDate(at: .now) {
            day = Calendar.current.isDateInToday(date) ? ui("Today") : date.formatted(.dateTime.weekday(.abbreviated).locale(ui.formatLocale))
        } else {
            day = ui("No recent activity")
        }
        return ui("Space · \(day)")
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .circular)
        Button(action: open) {
            VStack(spacing: 0) {
                WorkspaceSpaceThumb(space: space, client: model.client, iconOnly: iconOnly)
                HStack(spacing: 12) {
                    if !iconOnly { mark.frame(width: 40, height: 40).accessibilityHidden(true) }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: space.name).pageText(16, 22, .medium).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        Text(verbatim: detail).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary)
                    }
                    .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 16).padding(.top, 13).padding(.bottom, 12).frame(minHeight: 72)
                .background(Theme.surface).overlay(alignment: .top) { Theme.cardRule.frame(height: 1) }
            }
            .padding(1).foregroundStyle(Theme.text).background(Color.workspaceBackground).clipShape(shape)
            .overlay { shape.strokeBorder(Theme.cardRule).allowsHitTesting(false) }
            .contentShape(shape)
        }
        .buttonStyle(PagePlainStyle()).focused($focused).disabled(model.saving)
        .accessibilityLabel(space.name).accessibilityValue(detail).accessibilityIdentifier("workspace.\(id)\(space.id)")
        .overlay(alignment: .topLeading) { if model.selecting { LibraryChoice(row: row, model: model).padding(9) } }
        .overlay(alignment: .topTrailing) {
            PageMenu(off: model.held) {
                PageMenuItem(title: space.pinned ? ui("Unpin Space") : ui("Pin Space"), icon: "sidebar", id: "workspace.library-pin.\(space.id)") {
                    Task { await model.pin(space) }
                }
                PageMenuItem(title: ui("Edit Space"), icon: "pencil", id: "workspace.library-edit.\(space.id)", action: edit)
                PageMenuItem(title: ui("Remove Space"), icon: "trash", id: "workspace.library-delete.\(space.id)", role: .destructive) {
                    Task { await model.remove([space]) }
                }
            } face: {
                GlyphIcon("more", size: 18).foregroundStyle(.white).frame(width: 44, height: 44).background(.black.opacity(0.55), in: Circle()).contentShape(Circle())
            }
            .revealed(hovered || focused).padding(9)
            .accessibilityLabel(ui("More options") + ": " + space.name).accessibilityIdentifier("workspace.library-menu.\(space.id)")
        }
        .onHover { hovered = $0 }
    }

    @ViewBuilder private var mark: some View {
        if space.missing { GlyphIcon("warning", size: 24) }
        else if let icon = row.spaceIcon { WorkspaceSpaceIcon(client: model.client, artwork: icon, size: 36, fallback: 24) }
        else { GlyphIcon("globe", size: 24) }
    }
}

private struct LibraryFileRow: View {
    @Environment(\.workspaceStrings) private var ui
    let row: WorkspaceClient.Collection.Row
    let page: WorkspaceClient.Page
    let model: WorkspaceLibraryModel
    let open: (WorkspaceClient.Collection.Row) -> Void

    private var detail: String {
        if row.missing { return ui("Entry file unavailable") }
        let when = row.libraryFile?.modified.flatMap { $0 > 0 ? ui.when(Date(timeIntervalSince1970: $0 / 1000)) : nil }
        return [row.document, when].compactMap { $0 }.joined(separator: " - ")
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                if model.selecting { LibraryChoice(row: row, model: model) }
                Button { open(row) } label: {
                    HStack(spacing: 14) {
                        LibraryFileThumb(row: row, client: model.client)
                        VStack(alignment: .leading, spacing: 3) {
                            Text.page(row.title).pageText(15, 22.5, .medium)
                            Text.page(detail).monospacedDigit().pageText(12, 18).foregroundStyle(Theme.workspaceSecondary)
                        }
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 8).frame(minHeight: 72).contentShape(Rectangle())
                }
                .buttonStyle(PagePlainStyle()).disabled(model.saving || row.missing)
                .accessibilityLabel(row.title).accessibilityValue(detail).accessibilityIdentifier("workspace.item.\(row.id)")
                PageMenu(off: model.held) {
                    if row.document != nil {
                        PageMenuItem(title: ui("Open"), icon: "file", id: "workspace.library-open.\(row.id)") { open(row) }
                    }
                    if page != .system, let file = row.libraryFile, WorkspaceFile.kind(row.title) == .audio {
                        PageMenuItem(title: page == .podcasts ? ui("Remove podcast classification") : ui("Mark as podcast"), icon: "speaker",
                                     id: "workspace.library-podcast.\(row.id)") { Task { await model.tag(file) } }
                    }
                } face: { GlyphIcon("more", size: 18).modifier(PageCircle(size: 44)) }
                    .accessibilityLabel(ui("More options") + ": " + row.title).accessibilityIdentifier("workspace.library-menu.\(row.id)")
            }
            Theme.cardRule.frame(height: 1)
        }
    }
}
