import SwiftUI

/// Decision 0313: one section of the Library as its page keeps it: what is shown, what is chosen, and the one change that runs.
@Observable
final class WorkspaceLibraryModel {
    typealias Row = WorkspaceClient.Collection.Row
    typealias Filter = WorkspaceClient.LibraryFilter

    let page: WorkspaceClient.Page
    let client: WorkspaceClient
    let session: WorkspaceSession
    private(set) var listing: WorkspaceClient.LibraryPage?
    private(set) var loading = false
    /// Someone is still typing.
    private(set) var waiting = false
    /// The first read of the Spaces shows where they will be.
    private(set) var skeleton = false
    private(set) var loaded = false
    private(set) var saving = false
    private(set) var problem: String?
    private(set) var confirmed: String?
    private(set) var removal: WorkspaceClient.FileRemoval?
    private(set) var toast: String?
    private(set) var selecting = false
    private(set) var selected: Set<String> = []
    var asking: LibraryRemoval?
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var leaving: Task<Void, Never>?
    @ObservationIgnored private var ended: CheckedContinuation<Void, Never>?

    init(page: WorkspaceClient.Page, client: WorkspaceClient, session: WorkspaceSession) {
        self.page = page
        self.client = client
        self.session = session
    }

    private var ui: WorkspaceStrings { session.ui }
    var current: Bool { session.librarySection == page && session.uses(client) }
    var filter: Filter { session.libraryFilters[page] ?? .init() }
    var searching: Bool { !filter.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var rows: [Row] { listing?.rows ?? [] }
    /// Nothing can be changed now.
    var held: Bool { saving || problem != nil }
    var chosen: [Row] { rows.filter { selected.contains($0.id) } }

    /// Some of what is chosen can't be shown to be removed safely, or none could be.
    var deletionUnavailable: Bool {
        let files = chosen.compactMap(\.libraryFile)
        return files.contains { $0.path != nil } && removal?.covers(files) != true
    }
    var showsDeletionNote: Bool { page != .library && page != .system && (removal == nil || deletionUnavailable) }

    var recent: [Row] {
        guard page == .library, !selecting, !searching, let listing else { return [] }
        return listing.recentSpaces(at: .now)
    }

    func select(_ on: Bool) {
        selecting = on
        selected = []
    }

    func toggle(_ row: Row) {
        if selected.remove(row.id) == nil { selected.insert(row.id) }
    }

    func stop() {
        reading?.cancel()
        reading = nil
        leaving?.cancel()
    }

    /// Words of the search came or went: nothing of the last ones stays.
    func search() {
        listing = nil
        load(after: .milliseconds(250))
    }

    /// `keeping`: the Host said that something changed, and what it confirmed before stays said.
    func load(more: Bool = false, after wait: Duration? = nil, keeping: Bool = false) {
        guard current, !more || !loading && listing?.cursor != nil else { return }
        reading?.cancel()
        reading = Task { await read(more: more, after: wait, keeping: keeping) }
    }

    private func read(more: Bool = false, after wait: Duration? = nil, keeping: Bool = false) async {
        loading = true
        waiting = wait != nil
        problem = nil
        if !keeping { confirmed = nil }
        let asked = filter, previous = more ? listing : nil
        func here() -> Bool { !Task.isCancelled && current && filter == asked }
        let shows = Task {
            guard page == .library, !loaded else { return }
            try await Task.sleep(for: .milliseconds(180))
            skeleton = true
        }
        defer {
            shows.cancel()
            if !Task.isCancelled { loading = false; skeleton = false }
        }
        do {
            if let wait { try await Task.sleep(for: wait) }
            waiting = false
            guard asked.query.utf16.count <= 200 else { throw WorkspaceClient.Issue.incompatible }
            async let list = client.library(page, filter: asked, after: previous)
            async let proof = page == .library || page == .system ? nil : client.fileRemoval()
            let (found, removal) = try await (list, proof)
            if skeleton { try await Task.sleep(for: .milliseconds(160)) }
            guard here() else { return }
            listing = found
            self.removal = removal
            selected.formIntersection(found.rows.map(\.id))
            loaded = true
        } catch {
            guard here() else { return }
            session.accessFailed(error, from: client)
            problem = PageFailure(error).text(ui, reading: true, host: session.host.origin)
        }
    }

    func say(_ words: String) {
        toast = words
        leaving?.cancel()
        leaving = Task {
            try? await Task.sleep(for: .milliseconds(1_800))
            if !Task.isCancelled { toast = nil }
        }
    }

    /// One change at a time, and the list again after it.
    private func change(_ work: @escaping () async throws -> Void) async {
        guard !held, current else { return }
        toast = nil
        confirmed = nil
        saving = true
        defer { saving = false }
        do {
            try await work()
            guard current else { return }
            reading?.cancel()
            await read()
        } catch {
            guard current else { return }
            session.accessFailed(error, from: client)
            if let sentence = error as? LibrarySentence { problem = PageFailure.sentence(sentence.words, ui) }
            else if error is URLError || (error as? ComputerAPI.Failure)?.deliveryUncertain == true {
                problem = PageFailure.sentence(ui("The change was not confirmed. Refresh to inspect the original result before deciding what to do next."), ui)
            } else { problem = PageFailure(error).text(ui, host: session.host.origin) }
        }
    }

    func pin(_ space: WorkspaceClient.SavedSpace) async {
        await change { [client] in
            var patch = WorkspaceClient.SpacePatch()
            patch.pinned = !space.pinned
            _ = try await client.changeSpace(space, patch)
        }
    }

    func tag(_ file: WorkspaceClient.LibraryFile) async {
        await change { [client, page] in try await client.tagPodcast(file, page != .podcasts) }
    }

    func remove(_ spaces: [WorkspaceClient.SavedSpace]) async {
        guard !spaces.isEmpty else { return }
        await change { [self] in
            let updates = try await client.spaceUpdates(), ids = Set(spaces.map(\.id))
            guard current else { return }
            await ask(SpaceRemoval(spaces, updates: updates.filter { $0.space.map { ids.contains($0.id) } == true }, client: client, session: session) { [weak self] id in
                self?.selected.remove(id)
            })
        }
    }

    func removeChosen() async {
        let targets = chosen, files = targets.compactMap(\.libraryFile)
        guard !targets.isEmpty, !held else { return }
        if page == .library { await remove(targets.compactMap(\.space)); return }
        if files.contains(where: { $0.path != nil }) {
            guard let removal, removal.covers(files) else { return }
            var done = false
            await change { [self] in
                let review = FileRemoval(files, scope: removal, client: client, session: session)
                await ask(review)
                done = review.done
                if done { selected.subtract(files.map(\.id)) }
            }
            if done, problem == nil, current {
                confirmed = files.count == 1 ? ui("The Host confirmed removal of the selected original file.") :
                    ui("The Host confirmed removal of all \(files.count) selected original files.")
            }
            return
        }
        let review = LibraryRemoval(title: ui("Remove selected items?"),
                                    message: ui("This deletes selected original files. Space registrations remain and show missing entries. For an already missing podcast, only its classification is removed."),
                                    confirm: ui("Remove"))
        review.items = files.map { .init(id: $0.id, name: $0.name, path: $0.path) }
        await ask(review)
        guard review.done else { return }
        await change { [self] in
            var done = 0
            do {
                for file in files {
                    try await client.tagPodcast(file, false)
                    selected.remove(file.id)
                    done += 1
                }
            } catch {
                let reason = PageFailure(error).text(ui, host: session.host.origin)
                throw error is URLError || (error as? ComputerAPI.Failure)?.status == 0 ?
                    LibrarySentence(ui("Deletion was not confirmed; some items may already be gone. Refresh before deciding to retry. \(reason)")) :
                    LibrarySentence(ui("Removed \(done) items before this error: \(reason). Refresh to inspect current state before continuing."))
            }
        }
    }

    private func ask(_ review: LibraryRemoval) async {
        asking = review
        await withCheckedContinuation { ended = $0 }
    }

    /// The question is off the screen.
    func answered() {
        asking = nil
        ended?.resume()
        ended = nil
    }
}

/// Words that are the whole failure.
struct LibrarySentence: Error {
    let words: String
    init(_ words: String) { self.words = words }
}

/// What is to go, under review in its dialog: what of it is left, and what the Host said.
@Observable
class LibraryRemoval: Identifiable {
    struct Item: Identifiable { let id, name: String; let path: String? }

    let title, message: String
    var items: [Item] = []
    /// Tasks that keep what goes up to date, and whether they are to be paused too.
    var updates: [String] = []
    var pausing = false
    var confirm: String
    var offersConfirm = true
    var offersCheck = false
    fileprivate(set) var working = false
    fileprivate(set) var checking = false
    fileprivate(set) var problem: String?
    fileprivate(set) var found: String?
    fileprivate(set) var done = false

    init(title: String, message: String, confirm: String) {
        self.title = title
        self.message = message
        self.confirm = confirm
    }

    /// Nil when it is done, else why not.
    func perform() async -> String? { nil }
    func inspect() async {}

    func submit() async {
        guard !working, !checking else { return }
        working = true
        problem = nil
        problem = await perform()
        working = false
        done = problem == nil
    }

    func check() async {
        guard !checking, !working else { return }
        checking = true
        await inspect()
        checking = false
    }
}

final class SpaceRemoval: LibraryRemoval {
    private let client: WorkspaceClient, session: WorkspaceSession
    private let count: Int
    private let dependents: [WorkspaceClient.SpaceUpdate]
    private let removed: (String) -> Void
    private var left: [WorkspaceClient.SavedSpace]
    private var paused: Set<String> = []
    private var uncertain = false
    private var ui: WorkspaceStrings { session.ui }

    init(_ spaces: [WorkspaceClient.SavedSpace], updates: [WorkspaceClient.SpaceUpdate], client: WorkspaceClient, session: WorkspaceSession, removed: @escaping (String) -> Void) {
        self.client = client
        self.session = session
        self.removed = removed
        count = spaces.count
        left = spaces
        dependents = updates
        super.init(title: session.ui("Remove Space"), message: session.ui("This removes the Space registration, not its original files, tasks, schedules or history."),
                   confirm: session.ui("Remove"))
        self.updates = updates.map(\.name)
        list()
    }

    private func list() { items = left.map { .init(id: $0.id, name: $0.name, path: nil) } }

    private func gone(_ space: WorkspaceClient.SavedSpace) {
        left.removeAll { $0.id == space.id }
        removed(space.id)
    }

    override func perform() async -> String? {
        guard !uncertain else { return unknown }
        do {
            if pausing {
                for task in dependents where !paused.contains(task.id) {
                    try await client.pauseUpdate(task.id)
                    paused.insert(task.id)
                }
            }
            for space in left {
                try await client.removeSpace(space)
                gone(space)
            }
            return nil
        } catch {
            session.accessFailed(error, from: client)
            list()
            let failure = error as? ComputerAPI.Failure
            uncertain = failure == nil || failure?.deliveryUncertain == true
            offersCheck = uncertain
            offersConfirm = !uncertain
            let reason = PageFailure(error).text(ui, host: session.host.origin)
            return uncertain ? unknown : ui("Original registrations removed before this error: \(count - left.count). \(reason). Review the remaining originals before continuing.")
        }
    }

    private var unknown: String { ui("Removal was not confirmed. Check the original result before continuing; no removal will be replayed automatically.") }

    override func inspect() async {
        guard uncertain else { return }
        found = ui("Loading...")
        do {
            for space in left {
                do {
                    let now = try await client.space(space.id)
                    guard now.revision == space.revision else {
                        throw LibrarySentence(ui("An original Space changed. Close this dialog and review its current registration before removing it."))
                    }
                } catch let error as ComputerAPI.Failure where error.status == 404 { gone(space) }
            }
            let tasks = try await client.spaceUpdates()
            for task in dependents where !tasks.contains(where: { $0.id == task.id && $0.state != "paused" }) { paused.insert(task.id) }
            uncertain = false
            found = ui("Remaining original registrations: \(left.count). Review before continuing.")
            list()
            problem = nil
            offersConfirm = true
            confirm = left.isEmpty ? ui("Done") : ui("Remove")
            offersCheck = false
        } catch {
            session.accessFailed(error, from: client)
            found = (error as? LibrarySentence)?.words ?? PageFailure(error).text(ui, host: session.host.origin)
        }
    }
}

/// The checked removal of original files: one request, which is never sent again.
final class FileRemoval: LibraryRemoval {
    private enum Phase { case ready, unknown, refused, committed }
    private let client: WorkspaceClient, session: WorkspaceSession
    private let request: WorkspaceClient.FileRemovalRequest
    private var phase = Phase.ready
    private var ui: WorkspaceStrings { session.ui }

    init(_ files: [WorkspaceClient.LibraryFile], scope: WorkspaceClient.FileRemoval, client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
        request = .init(scope, files.compactMap(\.removal))
        super.init(title: session.ui("Remove selected items?"),
                   message: session.ui("These exact original files will be removed together. If a selected file changed, none are removed. Retained trash and backups are not erased."),
                   confirm: session.ui("Remove"))
        items = files.map { .init(id: $0.id, name: $0.name, path: $0.path) }
    }

    private var unknown: String { ui("The result is unknown. Check the original request proof before deciding what to do next. This deletion will not be repeated.") }
    private var conflict: String { ui("The selection changed; this request deleted no files. Close this dialog, refresh and review a new selection.") }

    override func perform() async -> String? {
        if phase == .committed { return nil }
        guard phase == .ready else { return unknown }
        guard session.uses(client), client.epoch == request.epoch else { return conflict }
        phase = .unknown
        do {
            guard try await client.removeFiles(request).status == .committed else { throw WorkspaceClient.LibraryIssue.invalid }
            phase = .committed
            return nil
        } catch {
            session.accessFailed(error, from: client)
            let refused = (error as? ComputerAPI.Failure).map { (400..<500).contains($0.status) && $0.status != 408 } == true
            phase = refused ? .refused : .unknown
            offersConfirm = false
            offersCheck = !refused
            return refused ? conflict : unknown
        }
    }

    override func inspect() async {
        guard phase == .unknown else { return }
        found = ui("Loading...")
        do {
            let receipt = try await client.fileRemovalReceipt(request)
            phase = receipt.status == .committed ? .committed : .refused
            found = phase == .refused ? conflict : request.files.count == 1 ? ui("The Host confirmed removal of the selected original file.") :
                ui("The Host confirmed removal of all \(request.files.count) selected original files.")
            offersCheck = false
            problem = nil
            if phase == .committed {
                offersConfirm = true
                confirm = ui("Done")
            }
        } catch {
            session.accessFailed(error, from: client)
            found = (error as? ComputerAPI.Failure)?.status == 404 ?
                ui("No matching committed proof is available. Nothing is confirmed. Close this dialog and refresh before reviewing a new selection.") : unknown
        }
    }
}

struct WorkspaceRemovalSheet: View {
    @Environment(\.workspaceStrings) private var ui
    let review: LibraryRemoval
    let accent: WorkspaceAppearance.Accent
    let close: () -> Void
    @State private var discarding = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: review.title).pageText(16, 22, .semibold).accessibilityAddTraits(.isHeader).accessibilityIdentifier("workspace.removal-title")
            Text.page(review.message).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    let deep = review.items.contains { $0.path != nil }
                    names(review.items, inset: deep ? 40 : 20).padding(.top, deep ? 30 : 16).padding(.bottom, deep ? 14 : 0)
                    if !review.updates.isEmpty {
                        Text.page(ui("\(review.updates.count) original scheduled tasks depend on this space. Removing it keeps those tasks and their files, but invalidates their Space binding."))
                            .pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                        names(review.updates.enumerated().map { .init(id: String($0.offset), name: $0.element, path: nil) }, inset: 20)
                    }
                    if let found = review.found {
                        Text.page(found).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("workspace.removal-found")
                    }
                    if review.offersCheck {
                        Button(ui("Check original result")) { Task { await review.check() } }
                            .buttonStyle(PageControlStyle()).disabled(review.checking)
                            .accessibilityIdentifier("workspace.removal-check")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize).fixedSize(horizontal: false, vertical: review.items.count + review.updates.count < 9)
            if !review.updates.isEmpty {
                Toggle(isOn: Bindable(review).pausing) { Text(ui("Also pause these original update tasks")).pageText(15, 21) }
                    .toggleStyle(WorkspaceSwitch(accent: accent)).disabled(review.working).padding(.top, 16)
                    .accessibilityIdentifier("workspace.removal-pause")
            }
            if let problem = review.problem {
                Text.page(problem).pageText(14, 20).foregroundStyle(Theme.dialogProblem).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 16).accessibilityIdentifier("workspace.removal-error")
            }
            if review.working {
                HStack(spacing: 8) {
                    PageChanging(accent: accent)
                    Text.page(ui("Working… Wait for confirmation before closing.")).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                }
                .padding(.top, 16).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.removal-progress")
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui("Cancel")) { if review.pausing && !review.done { discarding = true } else { close() } }
                    .buttonStyle(PageControlStyle()).keyboardShortcut(.cancelAction).disabled(review.working)
                    .accessibilityIdentifier("workspace.removal-cancel")
                if review.offersConfirm {
                    Button(review.confirm) {
                        Task {
                            await review.submit()
                            if review.done { close() }
                        }
                    }
                    .buttonStyle(PageControlStyle(kind: .danger)).disabled(review.working).accessibilityIdentifier("workspace.removal-confirm")
                }
            }
            .padding(.top, 16)
        }
        .padding(24)
        #if os(macOS)
        .frame(width: 420).background(Theme.surface)
        #else
        .frame(maxHeight: .infinity, alignment: .top).presentationDetents([.medium, .large]).presentationBackground(Theme.surface)
        #endif
        .interactiveDismissDisabled(review.working || review.pausing)
        .alert(ui("Discard your changes?"), isPresented: $discarding) {
            Button(ui("page.discard"), role: .destructive, action: close).accessibilityIdentifier("workspace.removal-discard")
            Button(ui("Cancel"), role: .cancel) {}
        } message: { Text(ui("Your unsaved draft will be discarded. Closing this form does not undo a submitted request.")) }
    }

    private func names(_ items: [LibraryRemoval.Item], inset: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: item.name).pageText(14, 21, item.path == nil ? .regular : .bold)
                    if let path = item.path { Text(verbatim: path).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .overlay(alignment: .topLeading) { Circle().fill(Theme.text).frame(width: 5, height: 5).offset(x: -16, y: 9) }
                .padding(.leading, inset).accessibilityElement(children: .combine)
            }
        }
        .accessibilityIdentifier("workspace.removal-items")
    }
}
