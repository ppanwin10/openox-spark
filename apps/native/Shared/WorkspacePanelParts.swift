import SwiftUI

/// The title over a part of the panel.
struct PanelHeading: View {
    let title: String
    var id: String?

    var body: some View {
        Text(verbatim: title).pageText(14, 20).foregroundStyle(Theme.text).frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .accessibilityAddTraits(.isHeader).accessibilityIdentifier(id.map { "workspace.\($0)" } ?? "")
    }
}

/// A line of the panel with its icon, over a rule.
struct PanelRow<Trailing: View>: View {
    let icon, title, id: String
    var details: [String] = []
    let open: () -> Void
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                GlyphIcon(icon, size: 16).foregroundStyle(Theme.text)
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: title).pageText(13, 19.5, .medium).foregroundStyle(Theme.text)
                    ForEach(Array(details.enumerated()), id: \.offset) { Text(verbatim: $1).pageText(12, 18).foregroundStyle(Theme.workspaceSecondary) }
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                trailing()
            }
            .padding(.vertical, 10).frame(minHeight: 55).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).multilineTextAlignment(.leading).accessibilityIdentifier("workspace.\(id)")
    }
}

/// A centred line that shows more of a list.
struct PanelMore: View {
    let title, id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(verbatim: title).pageText(14, 21, .medium).foregroundStyle(Theme.text).padding(.horizontal, 12).frame(minHeight: 32)
                #if os(iOS)
                .frame(minHeight: 44)
                #endif
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).padding(.vertical, 4).frame(maxWidth: .infinity).accessibilityIdentifier("workspace.\(id)")
    }
}

struct PanelNote: View {
    let text: String
    var id: String?
    var size: CGFloat = 13

    var body: some View {
        Text(verbatim: text).pageText(size, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8).padding(.bottom, 16)
            .accessibilityIdentifier(id.map { "workspace.\($0)" } ?? "")
    }
}

/// What couldn't be read, with the way to try again right below.
struct PanelProblem: View {
    @Environment(\.workspaceStrings) private var ui
    let text, id: String
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: text).pageText(14, 21).foregroundStyle(Theme.problem).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("workspace.problem-\(id)")
            Button(ui("Try again"), action: retry).buttonStyle(PageButtonStyle(inset: 16)).accessibilityIdentifier("workspace.retry-\(id)")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PanelWaiting: View {
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        HStack(spacing: 8) { PanelSpinner(); Text(ui("Loading…")).pageText(14, 21).foregroundStyle(Theme.workspaceSecondary) }
            .padding(.top, 20).frame(maxWidth: .infinity).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.panel-loading")
    }
}

/// Where the rows of a list will be, while it is read.
struct PanelSkeleton: View {
    @Environment(\.workspaceStrings) private var ui

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            ForEach(0..<3) { row in
                HStack(alignment: .top, spacing: 10) {
                    RoundedRectangle(cornerRadius: 12).fill(Theme.surface).frame(width: 38, height: 38).padding(.top, 8)
                    GeometryReader { place in
                        VStack(alignment: .leading, spacing: 10) {
                            RoundedRectangle(cornerRadius: 5).fill(Theme.text.opacity(0.12)).frame(width: place.size.width * (row == 1 ? 0.38 : 0.52), height: 14)
                            RoundedRectangle(cornerRadius: 5).fill(Theme.text.opacity(0.08)).frame(width: place.size.width * 0.82, height: 10)
                        }
                        .padding(.top, 11)
                    }
                }
                .frame(height: 56)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(ui("Loading…")).accessibilityIdentifier("workspace.panel-loading")
    }
}

/// Whether something may have been done although its answer says otherwise.
func unclear(_ error: any Error) -> Bool {
    (error as? ComputerAPI.Failure)?.deliveryUncertain == true || error is DecodingError || error as? WorkspaceClient.Issue == .unconfirmed
}

extension WorkspaceStrings {
    /// Why something couldn't be done: the Host's own sentence where the reader can read it, else what to do.
    func described(_ error: any Error) -> String {
        guard let failure = error as? ComputerAPI.Failure, !failure.unreachable else { return self.error(error) }
        return said(failure) ?? sentence(self("That didn’t work"), self("Try again. If it keeps happening, the technical details below can help."))
    }

    /// The same with what kind of trouble it is before it, and nothing that only means something inside the Host.
    func explained(_ error: any Error) -> String {
        guard let failure = error as? ComputerAPI.Failure, !failure.unreachable else { return self.error(error) }
        let plain = failure.message.contains(Self.inside) ? nil : said(failure)
        switch failure.code {
        case "not_found": return sentence(self("This is no longer here"), plain ?? self("It may have been deleted. Reload to see what’s there now."))
        case "permission_denied": return sentence(self("OpenOx isn’t allowed to do this"), self("Check its permissions, then try again."))
        default: break
        }
        switch failure.status {
        case 409: return sentence(self("This changed somewhere else"), plain ?? self("Reload to see the latest version, then try again."))
        case 403: return sentence(self("OpenOx isn’t allowed to do this"), self("Check its permissions, then try again."))
        default: return sentence(self("That didn’t work"), plain ?? self("Try again. If it keeps happening, the technical details below can help."))
        }
    }

    private static let inside = #/source-bound|\bdraft\b|\boperation\b|finali[sz]ed|capabilit|receipt|evidence|\bRPC\b|loopback|schema|undefined|\bnull\b|\bstack\b|\bE[A-Z]{3,}\b|JSON|ox\.[a-z]+\.|\bHost\b|provider|\bSettings\b/#

    private func sentence(_ title: String, _ body: String) -> String { title + (code == "zh-Hans" ? "。" : ". ") + body }

    /// What the Host said, if that reads well.
    private func said(_ failure: ComputerAPI.Failure) -> String? {
        let said = host(failure.message)
        return !failure.message.isEmpty && failure.message.count <= 160 && (code != "zh-Hans" || said != failure.message) ? said : nil
    }

    /// Why a part of the workspace couldn't be read.
    func unread(_ error: any Error) -> String {
        if let failure = error as? ComputerAPI.Failure, failure.unreachable { return self.error(error) }
        return self("This information could not be loaded. Try again.")
    }
}
