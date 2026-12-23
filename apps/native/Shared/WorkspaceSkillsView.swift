import SwiftUI
import UniformTypeIdentifiers

extension WorkspaceClient.SkillListing {
    var usage: String {
        if let learned {
            let when = try? Date.ISO8601FormatStyle(includingFractionalSeconds: learned.at.contains(".")).parse(learned.at)
            let source: String
            if let site = learned.site { source = String(localized: "Reads \(site)") }
            else if let uses = learned.uses {
                source = uses == 0 ? String(localized: "Not used yet") :
                    uses == 1 ? String(localized: "Used once") : String(localized: "Used \(uses) times")
            } else { source = String(localized: "Learned from your chats") }
            guard let when else { return source }
            return source + " · " + String(localized: "Learned \(when.formatted(.relative(presentation: .named)))")
        }
        guard let lastUsedAt else { return String(localized: "Not used yet") }
        let when = Date(timeIntervalSince1970: lastUsedAt / 1000).formatted(.relative(presentation: .named))
        return String(localized: "Used \(when)")
    }
}

struct WorkspaceSkillsView: View {
    typealias Listing = WorkspaceClient.SkillListing
    typealias Catalog = WorkspaceClient.SkillCatalog
    let client: WorkspaceClient
    let session: WorkspaceSession
    let close: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var labelSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var noteSize: CGFloat = 12
    @State private var catalog: Catalog?
    @State private var problem: String?
    @State private var notice: String?
    @State private var retry = 0
    @State private var saving = false
    @State private var selected: Listing?
    @State private var creating = false
    @State private var choosing = false
    @State private var review: Review?
    @State private var finding = false
    @State private var query = ""
    @FocusState private var filtering: Bool

    private enum Review {
        case upload(WorkspaceClient.SkillFile)
        case remove(Listing)

        var title: String {
            switch self {
            case .upload(let file): String(localized: "Upload \(file.name)?")
            case .remove(let item): String(localized: "Delete \(item.name)?")
            }
        }
    }

    private var current: Bool {
        session.uses(client) && client.matchesAccessHost(session.host) && session.index?.nativeSkillSheet == true
    }

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 8) {
                Text(String(localized: "Skills")).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Spacer()
                if saving { ProgressView().controlSize(.small) }
                WorkspaceAction(title: String(localized: "Search"), icon: "magnifyingglass", id: "skills-search", selected: finding, size: 44) {
                    finding.toggle()
                    if !finding { query = "" }
                }
                WorkspaceAction(title: String(localized: "Close"), icon: "xmark", id: "close-skills", size: 44, action: close)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            if finding {
                TextField(String(localized: "Search"), text: $query)
                    .focused($filtering).autocorrectionDisabled().textFieldStyle(.plain)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .padding(.horizontal, 16).frame(minHeight: 44).background(Theme.surface, in: Capsule())
                    .onAppear { filtering = true }.accessibilityIdentifier("workspace.filter")
            }
            ScrollView {
                if !current { Text(WorkspaceClient.Issue.replaced.localizedDescription) }
                else {
                    LazyVStack(alignment: .leading, spacing: 22) {
                        if let problem {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: problem).font(.callout)
                                Button { self.problem = nil; retry += 1 } label: {
                                    Text(String(localized: "Refresh")).frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.skills-retry")
                            }
                        }
                        if let notice { Text(verbatim: notice).font(.callout).accessibilityIdentifier("workspace.skills-notice") }
                        if let catalog {
                            let groups = catalog.groups(matching: query)
                            introduction
                            if groups.isEmpty { Text(String(localized: "No matches")).foregroundStyle(Theme.workspaceSecondary) }
                            ForEach(groups) { group in section(group) }
                        } else if problem == nil { ProgressView().padding() }
                    }
                    .padding(.bottom, 24)
                }
            }
            .id(problem)
            .scrollDismissesKeyboard(.interactively)
        }
        .padding(.horizontal, 20).padding(.top, 8).foregroundStyle(Theme.text).background(Color.workspaceBackground)
        .disabled(saving).interactiveDismissDisabled(saving || review != nil)
        .task(id: "\(session.reload)-\(retry)") { await load() }
        .sheet(item: $selected) { skill in
            WorkspaceItemView(item: .init(id: skill.name, title: "/" + skill.name, body: skill.description, path: nil, enabled: skill.enabled),
                              client: client, session: session, spaceDetails: false, listing: skill) { retry += 1 }
        }
        .sheet(isPresented: $creating) {
            WorkspaceRecordEditor(.skill(nil), client: client, session: session) { retry += 1 }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: ["md", "skill"].compactMap { UTType(filenameExtension: $0) }) { result in
            switch result {
            case .success(let url):
                run {
                    let file = try await WorkspaceClient.SkillFile.read(url)
                    guard current else { throw WorkspaceClient.Issue.replaced }
                    review = .upload(file)
                }
            case .failure(let error): problem = error.localizedDescription
            }
        }
        .alert(review?.title ?? "", isPresented: Binding(get: { review != nil }, set: { if !$0 { review = nil } }), presenting: review) { choice in
            switch choice {
            case .remove(let item):
                Button(String(localized: "Delete skill"), role: .destructive) {
                    run { try await client.deleteSkill(item); retry += 1 }
                }.accessibilityIdentifier("workspace.confirm-delete-skill")
            case .upload(let file):
                Button(String(localized: "Upload")) {
                    run {
                        let name = try await client.importSkill(file)
                        notice = String(localized: "Added \(name)")
                        query = ""
                        retry += 1
                    }
                }.accessibilityIdentifier("workspace.skills-confirm-upload")
            }
            Button(String(localized: "Cancel"), role: .cancel) {}
        } message: { choice in
            switch choice {
            case .remove: Text(String(localized: "This removes the personal skill and its files from this workspace."))
            case .upload: Text(String(localized: "This adds a skill to this workspace. It won’t send a chat message or grant any permissions."))
            }
        }
    }

    private var introduction: some View {
        #if os(macOS)
        let header = AnyLayout(HStackLayout(alignment: .top, spacing: 16))
        #else
        let header = AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
        #endif
        return header {
            Text(String(localized: "Your agent uses a skill when a request matches its description. Turn it off to stop using it."))
                .font(.system(size: labelSize)).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                Button { choosing = true } label: {
                    Label(String(localized: "Upload"), systemImage: "square.and.arrow.up")
                        .padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: actionHeight)
                        .background(card, in: RoundedRectangle(cornerRadius: actionHeight / 2)).contentShape(Rectangle())
                }
                .frame(minHeight: 44).contentShape(Rectangle())
                .accessibilityIdentifier("workspace.skills-upload")
                Button { creating = true } label: {
                    Label(String(localized: "New skill"), systemImage: "plus")
                        .padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: actionHeight)
                        .foregroundStyle(Color.workspaceBackground).background(Theme.workspaceAccent, in: RoundedRectangle(cornerRadius: actionHeight / 2))
                        .contentShape(Rectangle())
                }
                .frame(minHeight: 44).contentShape(Rectangle())
                .accessibilityIdentifier("workspace.create.skills")
            }
            .font(.system(size: labelSize)).buttonStyle(WorkspacePress())
            #if os(macOS)
            .fixedSize()
            #endif
        }
    }

    private var actionHeight: CGFloat {
        #if os(macOS)
        32
        #else
        44
        #endif
    }

    private let card = Color(light: 0xEAEAEA, dark: 0x414344)

    private func section(_ group: Catalog.Group) -> some View {
        let title = switch group.id {
        case "learned": String(localized: "Learned from your chats")
        case "profile": String(localized: "Your skills")
        case "system": String(localized: "Built-in skills")
        case "local": String(localized: "Local")
        default: group.id
        }
        return VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.system(size: labelSize, weight: .medium)).foregroundStyle(Theme.workspaceSecondary).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("workspace.skill-section.\(group.id)")
            if group.id == "learned" {
                note(String(localized: "Saved from your requests and the sites read for you. Turn a skill off or delete it at any time."))
            } else if group.id == "system" {
                note(String(localized: "Included with the app. You can turn these off, but not delete them."))
            }
            LazyVStack(spacing: 0) {
                if group.items.isEmpty {
                    note(String(localized: "No skills yet. Ask your agent to create one for a task you repeat."))
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                }
                ForEach(group.items) { skill in
                    if skill.id != group.items.first?.id { Divider().padding(.horizontal, 18) }
                    row(skill)
                }
            }
            .background(card, in: RoundedRectangle(cornerRadius: 16))
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).font(.system(size: noteSize)).foregroundStyle(Theme.workspaceSecondary)
    }

    private func row(_ skill: Listing) -> some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            Button { selected = skill } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: skill.title).font(.system(size: labelSize))
                    if !skill.description.isEmpty { note(skill.description).lineLimit(stacked ? nil : 2) }
                    note(skill.usage)
                }
                .multilineTextAlignment(.leading).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.item.\(skill.name)")
            HStack(spacing: 10) {
                Toggle(String(localized: "Use \(skill.name)"), isOn: Binding(get: { skill.enabled }, set: { value in
                    run { try await client.setSkill(skill, enabled: value); retry += 1 }
                }))
                .toggleStyle(SkillSwitch())
                .accessibilityIdentifier("workspace.skill-use.\(skill.name)")
                if skill.removable {
                    Menu {
                        Button(String(localized: "Delete skill"), role: .destructive) { review = .remove(skill) }
                            .accessibilityIdentifier("workspace.skill-remove.\(skill.name)")
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .workspaceValueMenu().fixedSize()
                    .accessibilityLabel(Text(verbatim: String(localized: "More options") + ": " + skill.name))
                    .accessibilityIdentifier("workspace.skill-menu.\(skill.name)")
                } else if !stacked { Color.clear.frame(width: 44, height: 44).accessibilityHidden(true) }
            }
        }
        .padding(.leading, 18).padding(.trailing, 8).padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
    }

    private func load() async {
        guard current, !saving else { return }
        do {
            let latest = try await client.skillCatalog()
            guard !Task.isCancelled, current, !saving else { return }
            catalog = latest
        } catch {
            guard !Task.isCancelled, current, !saving else { return }
            catalog = nil
            problem = error.localizedDescription
            session.accessFailed(error, from: client)
        }
    }

    private struct SkillSwitch: ToggleStyle {
        @Environment(\.accessibilityReduceMotion) private var reduced

        func makeBody(configuration: Configuration) -> some View {
            Button { configuration.isOn.toggle() } label: {
                Capsule()
                    .fill(configuration.isOn ? Theme.workspaceAccent : Theme.workspaceSecondary)
                    .frame(width: 40, height: 24)
                    .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                        Circle().fill(.white).frame(width: 20, height: 20).padding(2)
                    }
                    .animation(reduced ? nil : .easeOut(duration: 0.16), value: configuration.isOn)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress())
            .accessibilityRepresentation {
                Toggle(isOn: configuration.$isOn) { configuration.label }.toggleStyle(.switch)
            }
        }
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard current, !saving else { return }
        saving = true
        problem = nil
        notice = nil
        Task {
            defer { saving = false }
            do {
                guard current else { throw WorkspaceClient.Issue.replaced }
                try await action()
            } catch {
                guard current else { return }
                let failure = error as? ComputerAPI.Failure
                if failure?.deliveryUncertain == true || error is DecodingError { problem = WorkspaceClient.Issue.skillUnconfirmed.localizedDescription }
                else if failure?.status == 409 { problem = WorkspaceClient.Issue.skillChanged.localizedDescription }
                else { problem = error.localizedDescription }
                session.accessFailed(error, from: client)
                retry += 1
            }
        }
    }
}
