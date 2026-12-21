import SwiftUI

@Observable
final class WorkspaceSideEditor: Identifiable {
    enum Mode { case edit, check, conflict }
    var original: WorkspaceClient.Summary
    let change: WorkspaceClient.SideChange
    let modal: Bool
    var name: String
    var mode = Mode.edit
    var problem: String?

    init(original: WorkspaceClient.Summary, change: WorkspaceClient.SideChange, modal: Bool) {
        self.original = original
        self.change = change
        self.modal = modal
        name = original.title
    }

    var pinning: Bool { if case .pin = change { true } else { false } }
    var renaming: Bool { if case .rename = change { true } else { false } }
    var dirty: Bool { renaming && !name.utf8.elementsEqual(original.title.utf8) }
    var proposed: WorkspaceClient.SideChange {
        renaming ? .rename(name.trimmingCharacters(in: .whitespacesAndNewlines)) : change
    }
    var canApply: Bool {
        if mode != .edit { return mode == .check }
        guard case .rename(let title) = proposed else { return true }
        return (1...200).contains(title.utf16.count) && !title.utf8.elementsEqual(original.title.utf8)
    }
    var result: String {
        switch change {
        case .rename: String(localized: "Side chat renamed")
        case .pin(let pinned): pinned ? String(localized: "Side chat pinned") : String(localized: "Side chat unpinned")
        case .archive: String(localized: "Side chat archived")
        case .delete: String(localized: "Side chat deleted")
        }
    }
}

struct WorkspaceSideRow<Content: View>: View {
    let chat: WorkspaceClient.Summary
    let title: String
    let session: WorkspaceSession
    let modal: Bool
    let button: Content
    var desktop = false
    @State private var hovered = false
    @FocusState private var focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        let layout = desktop ? AnyLayout(ZStackLayout(alignment: .trailing)) : AnyLayout(HStackLayout(spacing: 0))
        return layout {
            button.contextMenu { actions }
            Menu { actions } label: {
                Image(systemName: "ellipsis")
                    #if os(macOS)
                    .font(.system(size: 15)).opacity(hovered || focused ? 1 : 0)
                    .frame(width: 32, height: desktop ? 32 : 36)
                    #else
                    .font(.system(size: 18)).frame(width: 48, height: 48)
                    #endif
                    .foregroundStyle(Theme.text).contentShape(Rectangle())
            }
            .workspaceValueMenu().fixedSize().focused($focused)
            .accessibilityLabel(String(localized: "More: \(title)"))
            .accessibilityIdentifier("workspace.side-menu.\(chat.id)")
            .disabled(session.loading || session.saving)
            .padding(.trailing, desktop ? 2 : 0)
        }
        .onHover { hovered = $0 }
        .animation(reduced ? nil : .easeOut(duration: 0.1), value: hovered)
    }

    @ViewBuilder private var actions: some View {
        Button(String(localized: "Rename"), systemImage: "pencil") { review(.rename(chat.title)) }
            .accessibilityIdentifier("workspace.side-rename.\(chat.id)")
        Button(chat.favorite ? String(localized: "Unpin") : String(localized: "Pin"), systemImage: chat.favorite ? "pin.slash" : "pin") {
            review(.pin(!chat.favorite))
        }.accessibilityIdentifier("workspace.side-pin.\(chat.id)")
        Button(String(localized: "Archive"), systemImage: "archivebox") { review(.archive) }
            .accessibilityIdentifier("workspace.side-archive.\(chat.id)")
        Button(String(localized: "Delete"), systemImage: "trash", role: .destructive) { review(.delete) }
            .accessibilityIdentifier("workspace.side-delete.\(chat.id)")
    }

    private func review(_ change: WorkspaceClient.SideChange) {
        session.reviewSideChat(chat, change: change, modal: modal)
    }
}

struct WorkspaceSideSheet: View {
    @Bindable var editor: WorkspaceSideEditor
    let session: WorkspaceSession
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focused: Bool
    private var deleting: Bool { editor.change == .delete }
    private var heading: String {
        if editor.renaming { return String(localized: "Rename chat") }
        return deleting ? String(localized: "Delete this side chat?") : String(localized: "Archive this chat?")
    }
    private var applyLabel: String {
        if editor.mode == .check { return String(localized: "Check result") }
        if editor.renaming { return String(localized: "Save") }
        return deleting ? String(localized: "Delete") : String(localized: "Archive")
    }
    private var busy: Bool { session.sending || session.loading }
    private var latest: WorkspaceClient.Summary? {
        guard let review = editor.original.sideActions else { return nil }
        return session.index?.chats.first { $0.id == review.id && $0.sideActions?.scope == review.scope }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(verbatim: heading).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if busy { ProgressView().controlSize(.small) }
            }
            #if os(iOS)
            ScrollView { fields }.scrollBounceBehavior(.basedOnSize)
            #else
            fields
            #endif
            buttons
        }
        .foregroundStyle(Theme.text)
        .padding(.horizontal, 22).padding(.vertical, 20)
        .disabled(busy).interactiveDismissDisabled(busy || editor.dirty)
        .accessibilityAction(.escape, cancel)
        #if os(macOS)
        .frame(width: 420)
        .defaultFocus($focused, editor.renaming)
        #else
        .background {
            if !busy && (!editor.renaming || editor.mode != .edit) {
                WorkspaceDismissKeys(cancel: cancel).id(editor.mode)
            }
        }
        .presentationDetents(typeSize >= .xxLarge || editor.original.title.count > 80
                             ? [.large] : [.height(editor.problem == nil ? 248 : 340)])
        .presentationBackground(Color.workspaceBackground)
        #endif
        .task(id: editor.mode) {
            guard editor.renaming, editor.mode == .edit else { return }
            await Task.yield()
            if !Task.isCancelled { focused = true }
        }
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: 10) {
            if editor.renaming {
                TextField(String(localized: "Title"), text: $editor.name)
                    .textFieldStyle(.plain).focused($focused)
                    .onSubmit { if editor.mode == .edit { apply() } }
                    .padding(.horizontal, 14).frame(minHeight: 48)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).stroke(focused ? Theme.accent : Theme.outline, lineWidth: focused ? 2 : 1) }
                    .disabled(editor.mode != .edit)
                    .accessibilityLabel(String(localized: "Title")).accessibilityIdentifier("workspace.side-name")
                Text(verbatim: "\(editor.name.utf16.count) / 200").font(.caption).monospacedDigit()
                    .foregroundStyle(editor.name.utf16.count > 200 ? Theme.text : Theme.secondaryText)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            } else {
                Text(verbatim: editor.original.title.isEmpty ? String(localized: "New chat") : editor.original.title)
                    .fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
                Text(deleting ? String(localized: "This permanently deletes the chat, its messages and its files. This can’t be undone.")
                     : String(localized: "Any recurring tasks will move to Main chat."))
                    .foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
            }
            if let problem = editor.problem {
                Text(verbatim: problem).font(.callout).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.side-problem")
            }
            if editor.renaming, editor.mode == .conflict, let latest {
                Text(String(localized: "Current title: \(latest.title)")).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var buttons: some View {
        HStack(spacing: 12) {
            Spacer(minLength: 0)
            Button(action: cancel) {
                Text(String(localized: "Cancel")).padding(.horizontal, 12).frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
            }
            #if os(iOS)
            .keyboardShortcut(editor.renaming && editor.mode == .edit ? .cancelAction : nil)
            #else
            .keyboardShortcut(.cancelAction)
            #endif
            .accessibilityIdentifier("workspace.side-cancel")
            if editor.mode == .conflict {
                if editor.renaming, let latest {
                    Button {
                        editor.original = latest
                        editor.mode = .edit
                        editor.problem = nil
                    } label: { primary(String(localized: "Review again")) }
                    .accessibilityIdentifier("workspace.side-review")
                }
            } else {
                Button(role: deleting && editor.mode == .edit ? .destructive : nil, action: apply) { primary(applyLabel) }
                    .disabled(!editor.canApply).opacity(editor.canApply ? 1 : 0.48)
                    .keyboardShortcut(editor.renaming && editor.mode == .edit ? .defaultAction : nil)
                    .accessibilityIdentifier("workspace.side-confirm")
            }
        }
        .buttonStyle(WorkspacePress()).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func primary(_ label: String) -> some View {
        let danger = deleting && editor.mode == .edit
        return Text(verbatim: label).fontWeight(.semibold).padding(.horizontal, 18).padding(.vertical, 8)
            .frame(minWidth: 48, minHeight: 48).foregroundStyle(danger ? .black : Color.workspaceBackground)
            .background(danger ? Theme.danger : Theme.text, in: Capsule()).contentShape(Rectangle())
    }

    private func apply() {
        guard !busy, editor.canApply else { return }
        focused = false
        Task { await session.applySideChat(editor) }
    }

    private func cancel() {
        if !session.sending, session.sideEditor === editor { session.sideEditor = nil }
    }
}
