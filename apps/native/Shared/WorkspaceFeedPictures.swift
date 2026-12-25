import SwiftUI

struct WorkspaceFeedPictures: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Picture = WorkspaceClient.Discovery.Picture
    let entry: WorkspaceClient.Discovery
    let session: WorkspaceSession
    @State private var selected: Picture?
    @State private var thumbnails: [String: CGImage] = [:]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let pictures = entry.pictures(ui)
        let sources = pictures.filter { $0.id != "file" }
        VStack(alignment: .leading, spacing: 8) {
            if !sources.isEmpty {
                if typeSize >= .xxLarge {
                    ForEach(sources) { picture in button(picture, expanded: true) }
                } else {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 88, maximum: 104), spacing: 8)],
                              alignment: .leading, spacing: 8) {
                        ForEach(sources) { picture in button(picture, expanded: false) }
                    }
                }
            }
            if let file = pictures.first(where: { $0.id == "file" }) {
                button(file, expanded: true)
            }
            if entry.item.imageMissing == true || pictures.isEmpty {
                Text(ui("This image is unavailable. Refresh Feed to check the post."))
                    .font(.callout).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("workspace.feed-picture-missing.\(entry.id)")
            }
        }
        #if os(iOS)
        .fullScreenCover(item: $selected, content: viewer)
        #else
        .sheet(item: $selected, content: viewer)
        #endif
    }

    private func button(_ picture: Picture, expanded: Bool) -> some View {
        Button { selected = picture } label: {
            Group {
                if expanded {
                    HStack(spacing: 10) {
                        Group {
                            if let image = thumbnails[picture.id] {
                                Image(decorative: image, scale: 1).resizable().scaledToFill()
                            } else { Image(systemName: "photo").font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge) }
                        }
                        .frame(width: 36, height: 36).clipShape(RoundedRectangle(cornerRadius: 8))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: picture.source).font(.subheadline.weight(.medium))
                                .lineLimit(typeSize.isAccessibilitySize ? nil : 2).truncationMode(.middle)
                            Text(verbatim: picture.title).font(.caption).foregroundStyle(Theme.secondaryText)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, 6).padding(.trailing, 14).padding(.vertical, 6).frame(minHeight: 48)
                } else {
                    Color.clear.aspectRatio(1, contentMode: .fit).overlay {
                        if let image = thumbnails[picture.id] {
                            Image(decorative: image, scale: 1).resizable().scaledToFill()
                        } else {
                            VStack(spacing: 4) {
                                Image(systemName: "photo").font(.title3)
                                Text(verbatim: picture.title).font(.subheadline.weight(.medium))
                                Text(verbatim: picture.source).font(.caption).lineLimit(2).truncationMode(.middle)
                            }
                            .multilineTextAlignment(.center).padding(4)
                        }
                    }
                }
            }
            .foregroundStyle(Theme.text).background(Theme.surface).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress())
        .accessibilityLabel("\(picture.title) · \(picture.source) · \(entry.item.name)")
        .accessibilityHint(ui("Show image"))
        .accessibilityIdentifier("workspace.feed-picture.\(entry.id).\(picture.id)")
        .help(picture.source)
    }

    private func viewer(_ picture: Picture) -> some View {
        FeedPictureViewer(entry: entry, picture: picture, session: session) { image in
            let thumbnail = ImageRenderer(content: Image(decorative: image, scale: 1).resizable().scaledToFill()
                .frame(width: 208, height: 208).clipped())
            thumbnails[picture.id] = thumbnail.cgImage
        }
    }
}

private struct FeedPictureViewer: View {
    @Environment(\.workspaceStrings) private var ui
    let entry: WorkspaceClient.Discovery
    let picture: WorkspaceClient.Discovery.Picture
    let session: WorkspaceSession
    let loaded: (CGImage) -> Void
    private enum Phase { case loading, ready(CGImage), failed, unavailable }
    @State private var phase = Phase.loading
    @State private var attempt = 0
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: entry.item.name).font(.headline).lineLimit(2)
                    Text(verbatim: "\(picture.title) · \(picture.source)").font(.subheadline).lineLimit(1).truncationMode(.middle)
                        .foregroundStyle(Theme.secondaryText)
                }
                Spacer(minLength: 0)
                WorkspaceAction(title: ui("Close"), icon: "xmark", id: "feed-picture-close", size: 44) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).padding(.leading, 20).padding(.trailing, 12)
            switch phase {
            case .loading:
                ProgressView(ui("Loading media…")).frame(maxWidth: .infinity, maxHeight: .infinity)
            case .ready(let image):
                WorkspaceDocumentView.WorkspacePictureView(image: image, name: entry.item.name, doubleTap: true)
            case .failed, .unavailable:
                VStack(spacing: 16) {
                    if case .failed = phase {
                        Text(ui("Couldn’t load this image."))
                        Button { attempt += 1 } label: {
                            Text(ui("Try Again")).fontWeight(.medium).padding(.horizontal, 20)
                                .frame(minHeight: 44).foregroundStyle(Color.workspaceBackground)
                                .background(Theme.text, in: Capsule()).contentShape(Rectangle())
                        }
                        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.feed-picture-retry")
                    } else {
                        Text(ui("This image is unavailable. Refresh Feed to check the post."))
                            .accessibilityIdentifier("workspace.feed-picture-unavailable")
                    }
                }
                .multilineTextAlignment(.center).padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(.vertical, 12).foregroundStyle(Theme.text).background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
        #if os(macOS)
        .frame(width: 640, height: 500)
        #else
        .background { WorkspaceDismissKeys { dismiss() } }
        #endif
        .accessibilityAction(.escape) { dismiss() }
        .onChange(of: session.client?.chatScope) { _, scope in if scope != entry.scope { dismiss() } }
        .task(id: attempt) {
            guard let client = session.client, session.uses(client), client.matchesAccessHost(session.host),
                  client.chatScope == entry.scope else { dismiss(); return }
            phase = .loading
            do {
                let image = try await client.feedPicture(entry, slot: picture.id)
                guard !Task.isCancelled, session.uses(client) else { return }
                loaded(image)
                phase = .ready(image)
            } catch {
                guard !Task.isCancelled else { return }
                session.accessFailed(error, from: client)
                let status = (error as? ComputerAPI.Failure)?.status
                phase = [401, 403, 404, 409, 413, 415].contains(status) || error as? WorkspaceClient.Issue == .preview ? .unavailable : .failed
            }
        }
    }
}
