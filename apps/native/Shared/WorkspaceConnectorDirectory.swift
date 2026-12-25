import SwiftUI
import OSLog
import UniformTypeIdentifiers

struct WorkspaceConnectorDirectory: View {
    @Environment(\.workspaceStrings) private var ui
    typealias Row = WorkspaceClient.Collection.Row
    typealias Category = WorkspaceClient.Connector.Category
    let rows: [Row]
    let query: String
    let session: WorkspaceSession
    @Binding var connected: Bool
    @Binding var category: Category?
    let review: Bool
    var inSettings = false
    let open: (Row, Bool) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var rowSize: CGFloat = 14
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    static let surface = Color(light: 0xEAEAEA, dark: 0x414344)
    private let action = Color(light: 0x0061AC, dark: 0x89CEFF)
    static let secondary = Color(light: 0x595959, dark: 0xCECFD2)

    private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var heading: Font { inSettings ? .system(size: rowSize, weight: .medium) : .subheadline.weight(.medium) }

    private var matches: [Row] {
        rows.filter { row in
            guard let item = row.connector else { return false }
            return (!connected || item.status.connected) && (category == nil || item.category == category) && item.matches(needle)
        }.sorted { a, b in
            if a.missing != b.missing { return !a.missing }
            return a.title.localizedStandardCompare(b.title) == .orderedAscending
        }
    }

    var body: some View {
        let items = matches
        VStack(alignment: .leading, spacing: 18) {
            if let category, !inSettings {
                Button { self.category = nil } label: {
                    Label(category.title(ui), systemImage: "chevron.left").font(.headline).frame(minHeight: 44)
                }
                .buttonStyle(WorkspacePress()).accessibilityHint(ui("Back"))
                .accessibilityIdentifier("workspace.connector.back")
            }
            HStack(spacing: 0) {
                segment(ui("Available"), connected: false)
                segment(ui("Connected"), connected: true)
            }
            .padding(.horizontal, 4).background(Self.surface, in: Capsule())
            if items.isEmpty {
                VStack(spacing: 12) {
                    Text(connected ? ui("Nothing connected yet.") : ui("No matching connectors."))
                        .foregroundStyle(Theme.secondaryText)
                    if connected && needle.isEmpty {
                        Button(ui("Browse connectors")) { connected = false }
                            .buttonStyle(PillButtonStyle(kind: .secondary))
                            .accessibilityIdentifier("workspace.connector.browse")
                    }
                }.frame(maxWidth: .infinity).padding(.vertical, 20)
            } else if category != nil || connected || !needle.isEmpty {
                list(items)
            } else {
                let featured = ["calendar.google.com", "drive.google.com", "github.com"].compactMap { domain in
                    items.first { $0.connector?.domain == domain && $0.connector?.featured == true }
                }
                if !featured.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(ui("Featured")).font(heading).foregroundStyle(inSettings ? Theme.workspaceSecondary : Theme.text)
                        #if os(iOS)
                        ScrollView(.horizontal) {
                            HStack(spacing: 12) {
                                ForEach(featured) { row in tile(row).frame(width: typeSize.isAccessibilitySize ? 240 : 168) }
                            }.scrollTargetLayout()
                        }
                        .scrollIndicators(.hidden).scrollTargetBehavior(.viewAligned)
                        #else
                        if inSettings && typeSize.isAccessibilitySize {
                            ForEach(featured) { row in tile(row) }
                        } else {
                            HStack(alignment: .top, spacing: 12) {
                                ForEach(featured) { row in tile(row) }
                            }
                        }
                        #endif
                    }
                }
                ForEach(Category.allCases, id: \.self) { group in
                    let entries = items.filter { $0.connector?.category == group }
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 8) {
                            Text(group.title(ui)).font(heading).foregroundStyle(inSettings ? Theme.workspaceSecondary : Theme.text)
                            Spacer()
                            Button { category = group } label: {
                                HStack(spacing: 4) {
                                    Text(ui("See all"))
                                    Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
                                }.frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector.all.\(group.rawValue)")
                        }
                        if entries.isEmpty {
                            Text(ui("No matching connectors.")).foregroundStyle(Theme.secondaryText)
                        } else { list(Array(entries.prefix(5))) }
                    }
                }
            }
            if category == nil && !inSettings {
                Text(ui("Connections belong to this Host. Saved preferences and chat attachments do not prove account access."))
                    .font(.callout).foregroundStyle(Theme.secondaryText)
                Button { session.openFull("settings/services") } label: {
                    Label(ui("Manage connections in full workspace"), systemImage: "arrow.up.forward")
                        .frame(minHeight: 44)
                }
                .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector.manage")
            }
        }
        .padding(.bottom, inSettings ? 0 : 20)
    }

    private func segment(_ title: String, connected value: Bool) -> some View {
        Button { connected = value } label: {
            Text(title).font(inSettings ? .system(size: rowSize, weight: .medium) : .body.weight(.medium))
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 8).padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: inSettings ? 44 : Theme.buttonHeight)
                .background {
                    if connected == value { Capsule().fill(Color(light: 0xD5D5D5, dark: 0x595B5C)).padding(.vertical, 4) }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityAddTraits(connected == value ? .isSelected : [])
        .accessibilityIdentifier(value ? "workspace.connector.connected" : "workspace.connector.available")
    }

    @ViewBuilder private func tile(_ row: Row) -> some View {
        if let item = row.connector {
            Button { open(row, false) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    WorkspaceConnectorMark(item: item, size: 40).padding(.bottom, 10)
                    Text(verbatim: item.name).font(heading).lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    Text(verbatim: item.description).font(inSettings ? .system(size: captionSize) : .footnote).foregroundStyle(Self.secondary)
                        .lineLimit(4)
                }
                .multilineTextAlignment(.leading).padding(16)
                .frame(maxWidth: .infinity, minHeight: 168, alignment: .topLeading)
                .background(Self.surface, in: RoundedRectangle(cornerRadius: 16))
                .contentShape(RoundedRectangle(cornerRadius: 16))
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.connector.featured.\(item.domain)")
        }
    }

    private func name(_ item: WorkspaceClient.Connector.Listing) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: item.name)
            if item.available && item.status.state != "unknown" {
                Text(item.status.label(ui)).font(.caption).foregroundStyle(Self.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func controls(_ row: Row, item: WorkspaceClient.Connector.Listing) -> some View {
        let setup = item.status.opensSetup
        let label = !item.available ? ui("Unavailable") : setup ? ui("Connect") : ui("View")
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Button { open(row, false) } label: {
                HStack(spacing: 8) {
                    WorkspaceConnectorMark(item: item, size: 32)
                    name(item).padding(.vertical, 8)
                }
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("workspace.item.\(row.id)")
            Button { open(row, setup) } label: {
                Text(label).foregroundStyle(item.available ? action : Self.secondary)
                    .padding(.horizontal, 8).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
            .accessibilityLabel(Text(verbatim: "\(label): \(item.name)"))
            .accessibilityIdentifier("workspace.connector.action.\(item.domain)")
            .disabled(!item.available)
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading)
        .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: 49, alignment: .leading)
    }

    private func list(_ entries: [Row]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(entries) { row in
                if let item = row.connector {
                    if row.id != entries.first?.id {
                        if inSettings { Divider().padding(.leading, 54).padding(.trailing, 18) }
                        else { Divider() }
                    }
                    if review {
                        controls(row, item: item)
                    } else {
                        originalRow(row, item: item)
                    }
                }
            }
        }
        .background(Self.surface, in: RoundedRectangle(cornerRadius: 16))
    }

    private func originalRow(_ row: Row, item: WorkspaceClient.Connector.Listing) -> some View {
        Button { open(row, false) } label: {
            HStack(spacing: 8) {
                WorkspaceConnectorMark(item: item, size: 32)
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(spacing: 10))
                layout {
                    name(item)
                    let view = item.status.connected || ["configured", "authorizationRequired"].contains(item.status.state)
                    Text(!item.available ? ui("Unavailable") :
                         view ? ui("View") : ui("Connect"))
                        .foregroundStyle(item.available ? action : Self.secondary)
                }
            }
            .multilineTextAlignment(.leading).padding(.horizontal, 14).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 49).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.item.\(row.id)")
    }
}

struct WorkspaceConnectorMark: View {
    let item: WorkspaceClient.Connector.Listing
    let size: CGFloat
    @State private var visible = false
    @State private var loaded: (url: URL, image: CGImage)?

    var body: some View {
        let url = item.iconURL
        let requested = visible ? url : nil
        Group {
            if let loaded, loaded.url == url {
                Image(decorative: loaded.image, scale: 1).resizable().scaledToFit()
            } else {
                Image(systemName: item.category.symbol).font(.system(size: size * 0.62))
                    .foregroundStyle(Color(light: 0x046EAF, dark: 0x89CEFF))
            }
        }
        .frame(width: size, height: size)
        .background(Color.workspaceBackground)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.28))
        .saturation(item.available ? 1 : 0)
        .accessibilityHidden(true)
        .onGeometryChange(for: Bool.self) { proxy in
            guard let viewport = proxy.bounds(of: .scrollView) else { return true }
            return viewport.intersects(CGRect(origin: .zero, size: proxy.size))
        } action: { visible = $0 }
        .task(id: requested) {
            guard let requested, loaded?.url != requested else { return }
            do {
                let image = try await ConnectorArtwork.image(at: requested)
                guard !Task.isCancelled else { return }
                loaded = (requested, image)
            } catch {
                if !Task.isCancelled { Log.workspace.warning("Connector artwork unavailable; showing category") }
            }
        }
    }
}

nonisolated private final class ConnectorArtwork: NSObject, URLSessionTaskDelegate {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = URLCache(memoryCapacity: 4 * 1024 * 1024, diskCapacity: 0)
        configuration.timeoutIntervalForResource = 12
        return URLSession(configuration: configuration, delegate: ConnectorArtwork(), delegateQueue: nil)
    }()

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    @concurrent static func image(at url: URL) async throws -> CGImage {
        let (bytes, response) = try await session.bytes(from: url)
        let limit = 256 * 1024
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url,
              response.mimeType == "image/png" || response.mimeType == "image/jpeg",
              response.expectedContentLength <= limit else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < limit else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        try Task.checkCancellation()
        return try WorkspaceClient.decodePicture(data, expected: response.mimeType == "image/png" ? .png : .jpeg,
                                                 portrait: true, maximumDimension: 1024)
    }
}
