import SwiftUI
import UniformTypeIdentifiers

private extension WorkspaceStrings {
    func said(_ error: any Error) -> String { (error as? ComputerAPI.Failure).map { catalog($0.message) } ?? self.error(error) }
}

extension WorkspaceClient.SkillListing.Learned {
    func when(_ ui: WorkspaceStrings) -> String? {
        guard let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: at.contains(".")).parse(at) else { return nil }
        let text = ui.when(date)
        return text == ui("Just now") ? text.lowercased(with: ui.formatLocale) : text
    }

    func origin(_ ui: WorkspaceStrings) -> String? {
        guard let time = when(ui) else { return nil }
        return site.map { ui("Learned in a chat (\(time)). Reads pages on \($0).") } ?? ui("Learned from your requests (\(time)). Your agent follows it when a request fits.")
    }
}

extension WorkspaceClient.SkillListing {
    func usage(_ ui: WorkspaceStrings) -> String {
        guard let learned else {
            guard let lastUsedAt else { return ui("Not used yet") }
            return ui("Used \(ui.when(Date(timeIntervalSince1970: lastUsedAt / 1000)))")
        }
        let source = if let site = learned.site { ui("Reads \(site)") }
            else {
                switch learned.uses {
                case nil: ui("Learned from your chats")
                case 0: ui("Not used yet")
                case 1: ui("Used once")
                case let uses?: ui("Used \(uses) times")
                }
            }
        return [source, learned.when(ui).map { ui("Learned \($0)") }].compactMap { $0 }.joined(separator: " · ")
    }
}

extension View {
    func skillsSheet(isPresented: Binding<Bool>, client: WorkspaceClient, session: WorkspaceSession, onDismiss: (() -> Void)? = nil) -> some View {
        sheet(isPresented: isPresented, onDismiss: onDismiss) {
            WorkspaceSkillsView(client: client, session: session) { isPresented.wrappedValue = false }
        }
    }
}

struct WorkspaceSkillsView: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dynamicTypeSize) private var typeSize
    typealias Listing = WorkspaceClient.SkillListing
    typealias Catalog = WorkspaceClient.SkillCatalog
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @State private var catalog: Catalog?
    @State private var problem: String?
    @State private var notice: PageNotice?
    @State private var retry = 0
    @State private var saving = false
    @State private var switching: [String: Bool] = [:]
    @State private var opened: Listing?
    @State private var creating = false
    @State private var choosing = false
    @State private var question: PageQuestion?

    private let quiet = Color(light: 0x5C5C5C, dark: 0xB4B6B9)
    private let rule = Color(light: 0xD5D5D5, dark: 0x515354)

    private var current: Bool {
        session.uses(client) && client.matchesAccessHost(session.host) && session.index?.nativeSkillSheet == true
    }

    var body: some View {
        PageSheet(title: ui("Skills"), titleID: "skills-title", closeID: "close-skills", notice: $notice,
                  waiting: current && catalog == nil && problem == nil, close: close) {
            EmptyView()
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if !current { Text(ui.error(WorkspaceClient.Issue.replaced)).pageText(15, 21) }
                else if let catalog {
                    introduction
                    ForEach(catalog.groups) { group in section(group, chats: catalog.fromChats) }
                } else if let problem {
                    Text(verbatim: problem).pageText(15, 21).fixedSize(horizontal: false, vertical: true)
                    Button(ui("Refresh")) { retry += 1 }.buttonStyle(PageButtonStyle(height: 32)).padding(.top, 12)
                        .accessibilityIdentifier("workspace.skills-retry")
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .task(id: "\(session.reload)-\(retry)") { await load() }
        .sheet(item: $opened, onDismiss: { retry += 1 }) { skill in
            WorkspaceSkillDetails(name: skill.name, client: client, session: session) { opened = nil }
        }
        .sheet(isPresented: $creating) {
            WorkspaceSkillEditor(skill: nil, client: client, session: session) { name in
                notice = PageNotice(ui("Created \(name)"))
                retry += 1
            }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: ["md", "skill"].compactMap { UTType(filenameExtension: $0) }) { result in
            switch result {
            case .success(let url): run { try await review(url) }
            case .failure(let error): notice = PageNotice(ui.error(error), failed: true)
            }
        }
        .pageQuestion($question)
    }

    private var introduction: some View {
        #if os(macOS)
        let layout = AnyLayout(HStackLayout(alignment: .top, spacing: 16))
        #else
        let layout = AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
        #endif
        let buttons = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            Text(ui("Ox uses a skill when a request matches its description. Turn one off and Ox stops using it."))
                .pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            buttons {
                Button { choosing = true } label: { action(ui("Upload"), "upload") }
                    .buttonStyle(PageButtonStyle(height: 32)).accessibilityIdentifier("workspace.skills-upload")
                Button { creating = true } label: { action(ui("New skill"), "plus") }
                    .buttonStyle(PageButtonStyle(kind: .primary, height: 32, accent: session.palette, ink: session.palette.pageInk))
                    .accessibilityIdentifier("workspace.create.skills")
            }
            .fixedSize()
        }
        .padding(.bottom, 20)
    }

    private func action(_ title: String, _ glyph: String) -> some View {
        HStack(spacing: 6) {
            PageButtonIcon(glyph)
            Text(verbatim: title)
        }
    }

    private func section(_ group: Catalog.Group, chats: Bool) -> some View {
        let title = switch group.id {
        case "learned": ui("Learned from your chats")
        case "profile": ui("Your skills")
        case "system": ui(.init("skills.built-in", defaultValue: "Built in"))
        case "local": ui("Local")
        default: group.id
        }
        let note: String? = switch group.id {
        case "learned" where chats: ui("Saved from your requests and the sites read for you, so similar requests take fewer steps. Turn one off or delete it any time.")
        case "learned": ui("Saved while reading websites for you, so the same sites are quicker next time.")
        case "system": ui("Included with the app. You can turn these off, but not delete them.")
        default: nil
        }
        return VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title).pageText(14, 20, .medium).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                .padding(.bottom, note == nil ? 8 : 4).accessibilityIdentifier("workspace.skill-section.\(group.id)")
            if let note {
                Text(verbatim: note).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 0) {
                if group.items.isEmpty {
                    small(ui("No skills yet. Ask Ox to create one for a task you repeat."))
                        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).accessibilityIdentifier("workspace.skills-empty")
                }
                ForEach(group.items) { skill in
                    row(skill).overlay(alignment: .top) {
                        if skill.id != group.items.first?.id { rule.frame(height: 1).padding(.horizontal, 18) }
                    }
                }
            }
            .background(Theme.listCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
        }
        .padding(.bottom, 24)
    }

    private func small(_ text: String) -> some View {
        Text(verbatim: text).pageText(12, 17).foregroundStyle(quiet)
    }

    private func row(_ skill: Listing) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            Button { opened = skill } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: skill.title).pageText(14, 20)
                    if !skill.description.isEmpty { small(skill.description).lineLimit(stacked ? nil : 2) }
                    small(skill.usage(ui))
                }
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.item.\(skill.name)")
            HStack(spacing: 10) {
                Toggle(ui("Use \(skill.name)"), isOn: Binding(get: { switching[skill.name] ?? skill.enabled }, set: { turn(skill, on: $0) }))
                    .toggleStyle(WorkspaceSwitch(showsLabel: false, accent: session.palette, off: Color(light: 0xD8D8D9, dark: 0x535458)))
                    .accessibilityIdentifier("workspace.skill-use.\(skill.name)")
                if skill.removable {
                    Menu {
                        Button(role: .destructive) { ask(toRemove: skill) } label: { Label(ui("Delete"), systemImage: "trash") }
                            .accessibilityIdentifier("workspace.skill-remove.\(skill.name)")
                    } label: {
                        GlyphIcon("more", size: 20).foregroundStyle(Theme.text).frame(width: 44, height: 44).contentShape(Rectangle()).accessibilityElement()
                    }
                    .workspaceValueMenu().fixedSize().accessibilityLabel(Text(verbatim: ui("More options") + ": " + skill.name))
                    .accessibilityIdentifier("workspace.skill-menu.\(skill.name)")
                } else if !stacked { Color.clear.frame(width: 44, height: 44).accessibilityHidden(true) }
            }
        }
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
    }

    private func ask(toRemove skill: Listing) {
        question = PageQuestion(id: "confirm-delete-skill", title: ui(.init("skills.delete", defaultValue: "Delete \(skill.name)?")),
                                message: skill.learned?.site == nil ? ui("The skill moves to the Host trash.") :
                                    ui("Next time, your agent will work out how to read this site again. The skill moves to the Host trash."),
                                confirm: ui("Delete"), destructive: true) {
            run {
                try await client.deleteSkill(skill)
                retry += 1
            }
        }
    }

    private func review(_ url: URL) async throws {
        let file = try await WorkspaceClient.SkillFile.read(url)
        guard current else { throw WorkspaceClient.Issue.replaced }
        question = PageQuestion(id: "skills-confirm-upload", title: ui("Upload \(file.name)?"),
                                message: ui("This adds a skill to this workspace. It won’t send a chat message or grant any permissions."),
                                confirm: ui("Upload"), accent: session.palette) {
            run(uploading: true) {
                let name = try await client.importSkill(file)
                notice = PageNotice(ui(.init("skills.added", defaultValue: "Added \(name)")))
                retry += 1
            }
        }
    }

    private func turn(_ skill: Listing, on: Bool) {
        guard current, switching[skill.name] == nil else { return }
        switching[skill.name] = on
        Task {
            defer { switching[skill.name] = nil }
            do {
                try await client.setSkill(skill, enabled: on)
                catalog?.turn(skill.name, on: on)
            } catch { failed(error) }
        }
    }

    private func load() async {
        guard current, !saving else { return }
        do {
            let latest = try await client.skillCatalog()
            guard !Task.isCancelled, current, !saving else { return }
            catalog = latest
            problem = nil
        } catch {
            guard !Task.isCancelled, current, !saving else { return }
            if catalog == nil { problem = ui.error(error) } else { notice = PageNotice(ui.error(error), failed: true) }
            session.accessFailed(error, from: client)
        }
    }

    private func run(uploading: Bool = false, _ action: @escaping @MainActor () async throws -> Void) {
        guard current, !saving else { return }
        saving = true
        notice = nil
        Task {
            defer { saving = false }
            do { try await action() } catch { failed(error, uploading: uploading) }
        }
    }

    private func failed(_ error: any Error, uploading: Bool = false) {
        guard current else { return }
        let failure = error as? ComputerAPI.Failure
        let text = error is DecodingError || uploading && failure?.deliveryUncertain == true ? ui.error(WorkspaceClient.Issue.skillUnconfirmed) :
            failure?.unreachable == true ? ui("That didn’t go through. Try again.") : ui.said(failure?.status == 409 && !uploading ? WorkspaceClient.Issue.skillChanged : error)
        notice = PageNotice(text, failed: true)
        session.accessFailed(error, from: client)
        retry += 1
    }
}

struct WorkspaceSkillDetails: View {
    @Environment(\.workspaceStrings) private var ui
    private enum Content { case loading, missing, failed(String), ready(WorkspaceClient.Skill) }
    let name: String
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @State private var content = Content.loading
    @State private var editing: WorkspaceClient.Skill?
    @State private var notice: PageNotice?
    @State private var retry = 0

    var body: some View {
        PageSheet(title: "/" + name, titleID: "skill-title", closeID: "close-skill", notice: $notice, close: close) {
            if case .ready(let skill) = content, skill.personal {
                PageTool(title: ui("Edit"), glyph: "pencil", id: "edit-skill") { editing = skill }
            }
        } content: {
            VStack(alignment: .leading, spacing: 14) {
                switch content {
                case .loading: ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(24)
                case .missing:
                    Text(ui("Skill unavailable")).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary).accessibilityIdentifier("workspace.skill-unavailable")
                case .failed(let problem):
                    Text(verbatim: problem).pageText(15, 21)
                    Button(ui("Try Again")) { retry += 1 }.buttonStyle(PageButtonStyle(height: 32)).accessibilityIdentifier("workspace.retry-skill")
                case .ready(let skill):
                    if !skill.description.isEmpty {
                        Text(verbatim: skill.description).pageText(15, 21).foregroundStyle(Theme.workspaceSecondary)
                            .accessibilityIdentifier("workspace.skill-description")
                    }
                    if let origin = skill.learned?.origin(ui) {
                        Text(verbatim: origin).pageText(13, 18).padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.listCard, in: RoundedRectangle(cornerRadius: 12, style: .circular)).accessibilityIdentifier("workspace.skill-learned")
                    }
                    WorkspaceText(text: skill.instructions, markdown: true, style: .sheet).accessibilityIdentifier("workspace.skill-instructions")
                }
            }
            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            .padding(.horizontal, 4).padding(.top, 6)
        }
        .task(id: "\(session.reload)-\(retry)") { await load() }
        .sheet(item: $editing) { skill in
            WorkspaceSkillEditor(skill: skill, client: client, session: session) { _ in
                notice = PageNotice(ui("Saved"))
                retry += 1
            }
        }
    }

    private func load() async {
        do {
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            let skill = try await client.skill(name)
            guard !Task.isCancelled else { return }
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            content = .ready(skill)
        } catch {
            guard !Task.isCancelled else { return }
            content = (error as? ComputerAPI.Failure)?.status == 404 ? .missing : .failed(ui.said(error))
            session.accessFailed(error, from: client)
        }
    }
}

struct WorkspaceSkillEditor: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.dismiss) private var dismiss
    private struct Fields: Equatable { var name, summary, text: String }
    private let skill: WorkspaceClient.Skill?
    private let client: WorkspaceClient
    private let session: WorkspaceSession
    private let saved: (String) -> Void
    private let original: Fields
    @State private var draft: Fields
    @State private var saving = false
    @State private var problem: String?

    init(skill: WorkspaceClient.Skill?, client: WorkspaceClient, session: WorkspaceSession, saved: @escaping (String) -> Void) {
        self.skill = skill
        self.client = client
        self.session = session
        self.saved = saved
        original = Fields(name: skill?.name ?? "", summary: skill?.description ?? "", text: skill?.instructions ?? "")
        _draft = State(initialValue: original)
    }

    var body: some View {
        PageDialog(title: skill == nil ? ui("New skill") : ui("Edit skill")) {
            Group {
                if skill == nil { PageField(label: ui("Name"), text: $draft.name, prompt: "trip-planner", first: true, id: "editor-title") }
                PageField(label: ui("When to use it"), text: $draft.summary, first: skill != nil, id: "editor-summary")
                PageField(label: ui("Instructions"), text: $draft.text, rows: skill == nil ? 8 : 10, id: "editor-body")
            }
            .disabled(saving)
            if let problem {
                Text(verbatim: problem).pageText(14, 20).foregroundStyle(Theme.dialogDanger).fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled).accessibilityIdentifier("workspace.editor-problem")
            }
            if saving {
                HStack(spacing: 8) {
                    PageLoader(size: 16).foregroundStyle(session.palette.fill)
                    Text(ui("Working… Wait for confirmation before closing.")).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary)
                }
            }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button(ui("Cancel")) { dismiss() }
                    .buttonStyle(PageButtonStyle(inset: 16)).keyboardShortcut(.cancelAction).accessibilityIdentifier("workspace.editor-cancel")
                Button(ui("Save"), action: save)
                    .buttonStyle(PageButtonStyle(kind: .primary, inset: 16, accent: session.palette)).keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("workspace.editor-save")
            }
            .disabled(saving)
        }
        .interactiveDismissDisabled(saving || draft != original)
    }

    private func save() {
        guard !saving else { return }
        guard session.uses(client) else { problem = ui.error(WorkspaceClient.Issue.replaced); return }
        saving = true
        problem = nil
        let fields = [draft.name, draft.summary, draft.text].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        Task {
            defer { saving = false }
            do {
                let name: String
                if let skill {
                    try await client.updateSkill(skill, description: fields[1], instructions: fields[2])
                    name = skill.name
                } else { name = try await client.createSkill(name: fields[0], description: fields[1], instructions: fields[2]) }
                saved(name)
                dismiss()
            } catch { problem = ui.said(error) }
        }
    }
}
