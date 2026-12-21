import SwiftUI

struct WorkspaceChatFiles: View {
    let paths: [String]
    let chat: Int
    let session: WorkspaceSession
    @Binding var presented: Bool
    let openFile: (String, Int) -> Void
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = 14
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            #if os(iOS)
            Button { presented = true } label: { chip }
                .buttonStyle(WorkspacePress())
                .popover(isPresented: $presented, arrowEdge: .bottom) {
                    ViewThatFits(in: .vertical) {
                        VStack(spacing: 0) { choices }.fixedSize(horizontal: false, vertical: true)
                        ScrollView { LazyVStack(spacing: 0) { choices } }
                    }
                    .frame(width: typeSize.isAccessibilitySize ? 284 : 200)
                    .padding(.vertical, 6)
                    .background { WorkspaceDismissKeys { presented = false } }
                    .accessibilityAction(.escape) { presented = false }
                    .presentationCompactAdaptation(.popover)
                    .presentationBackground(Color(light: 0xF4F4F4, dark: 0x333333))
                }
            #else
            Menu { choices } label: { chip }.workspaceValueMenu()
            #endif
        }
        .fixedSize()
        .accessibilityIdentifier("workspace.chat-files")
        .accessibilityLabel(paths.count == 1 ? String(localized: "1 file") : String(localized: "\(paths.count) files"))
        .help(String(localized: "Files"))
    }

    private var chip: some View {
        HStack(spacing: 6) {
            Image(systemName: "folder").font(.system(size: 14)).frame(width: 16).accessibilityHidden(true)
            Text(String(localized: "Files"))
            Text(verbatim: "· " + paths.count.formatted()).monospacedDigit().foregroundStyle(Theme.secondaryText)
        }
        .font(.system(size: size, weight: .medium)).lineLimit(1)
        .padding(.horizontal, 14)
        #if os(iOS)
        .frame(minHeight: 44)
        #else
        .frame(minHeight: 36)
        #endif
        .background(Color(light: 0xEAEAEA, dark: 0x333333), in: Capsule())
        .overlay { Capsule().strokeBorder(Theme.outline) }
        .contentShape(Capsule())
    }

    private var choices: some View {
        let names = Dictionary(grouping: paths) { ($0 as NSString).lastPathComponent }
        return ForEach(Array(paths.enumerated()), id: \.element) { index, path in
            let name = (path as NSString).lastPathComponent
            let title = names[name]?.count == 1 ? name : path
            Button {
                presented = false
                guard session.chatID == chat, session.index?.richPages == true, session.chatFiles.contains(path) else {
                    session.notice = String(localized: "The original item isn’t available. Nothing was recreated.")
                    return
                }
                openFile(path, chat)
            } label: {
                #if os(iOS)
                HStack(spacing: 10) {
                    Image(systemName: WorkspaceFile.symbol(path)).font(.system(size: 13))
                        .foregroundStyle(Theme.secondaryText).frame(width: 16).accessibilityHidden(true)
                    Text(verbatim: title).font(.callout).foregroundStyle(Theme.text)
                        .multilineTextAlignment(.leading).lineLimit(3).truncationMode(.middle)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                #else
                Label(title, systemImage: WorkspaceFile.symbol(path))
                #endif
            }
            #if os(iOS)
            .buttonStyle(WorkspacePress())
            #endif
            .accessibilityIdentifier("workspace.chat-file.\(index)")
        }
    }
}

struct WorkspaceSentFiles: View {
    let paths: [String]
    let blockID: String
    let openFile: (String) -> Void

    var body: some View {
        FileRows {
            ForEach(Array(paths.enumerated()), id: \.offset) { index, path in
                Button { openFile(path) } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "doc").font(.system(size: 13)).accessibilityHidden(true)
                        Text(verbatim: (path as NSString).lastPathComponent)
                            #if os(macOS)
                            .font(.system(size: 13, weight: .medium))
                            #else
                            .font(.footnote.weight(.medium))
                            #endif
                            .lineLimit(1).truncationMode(.middle)
                    }
                    .padding(.horizontal, 12)
                    #if os(iOS)
                    .frame(minHeight: 44)
                    #else
                    .frame(minHeight: 32)
                    #endif
                    .background(Color(light: 0xEAEAEA, dark: 0x333333), in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.file.\(blockID).\(index)")
            }
        }
        .containerRelativeFrame(.horizontal, alignment: .trailing) { width, _ in
            max(0, min(700, width - 32)) * (width <= 700 ? 0.85 : 0.7)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

private struct FileRows: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 260)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        _ = arrange(subviews, width: bounds.width, origin: bounds.origin)
    }

    private func arrange(_ items: Subviews, width: CGFloat, origin: CGPoint? = nil) -> CGSize {
        var line: [(LayoutSubview, CGSize)] = []
        var used: CGFloat = 0, y: CGFloat = 0, height: CGFloat = 0
        func place() {
            guard let origin else { return }
            var x = origin.x + width - used
            for (item, size) in line {
                item.place(at: CGPoint(x: x, y: origin.y + y + (height - size.height) / 2), proposal: ProposedViewSize(size))
                x += size.width + 8
            }
        }
        for item in items {
            let size = item.sizeThatFits(.init(width: min(260, width), height: nil))
            if !line.isEmpty && used + 8 + size.width > width {
                place()
                y += height + 8
                line.removeAll(keepingCapacity: true)
                used = 0
                height = 0
            }
            used += (line.isEmpty ? 0 : 8) + size.width
            height = max(height, size.height)
            line.append((item, size))
        }
        place()
        return CGSize(width: width, height: y + height)
    }
}
