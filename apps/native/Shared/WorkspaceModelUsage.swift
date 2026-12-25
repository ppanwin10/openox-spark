import SwiftUI

struct ModelUsageView: View {
    @Environment(\.workspaceStrings) private var ui
    private typealias Report = WorkspaceClient.ModelUsage
    private typealias Period = WorkspaceClient.UsagePeriod
    private enum Content { case loading, report(Report), failed(String) }
    private struct Request: Equatable {
        var period = Period.week
        var retry = 0
    }

    let client: WorkspaceClient
    let session: WorkspaceSession
    let connections: [WorkspaceClient.ModelConnection]
    var inSettings = false
    @State private var request = Request()
    @State private var content = Content.loading

    var body: some View {
        Group {
            if inSettings {
                VStack(alignment: .leading, spacing: 20) {
                    WorkspaceSettingsCard { periodMenu }
                    periodNote.font(.callout).foregroundStyle(Theme.workspaceSecondary)
                    results
                }
            } else {
                Form {
                    Section { periodMenu } footer: { periodNote }
                    results
                }.formStyle(.grouped)
            }
        }
        .task(id: request) { await read(request) }
    }

    private var periodMenu: some View {
        Menu {
            ForEach(Period.allCases, id: \.self) { period in
                Button {
                    content = .loading
                    request = Request(period: period, retry: request.retry + 1)
                } label: {
                    if period == request.period { Label(title(period), systemImage: "checkmark") }
                    else { Text(title(period)) }
                }
                .accessibilityIdentifier("workspace.usage-\(period.rawValue)")
            }
        } label: {
            HStack {
                Text(ui("Period"))
                Spacer(minLength: 8)
                Text(title(request.period)).multilineTextAlignment(.trailing)
                Image(systemName: inSettings ? "chevron.down" : "chevron.up.chevron.down").font(.caption).accessibilityHidden(true)
            }
            .fixedSize(horizontal: false, vertical: true).frame(minHeight: 50)
            .padding(.horizontal, inSettings ? 18 : 16).padding(.vertical, 4).contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .workspaceValueMenu()
        .listRowInsets(EdgeInsets())
        .accessibilityIdentifier("workspace.usage-period")
    }

    @ViewBuilder private var periodNote: some View {
        if case .report(let report) = content {
            let start = Date(timeIntervalSince1970: report.since / 1000).formatted(date: .abbreviated, time: .omitted)
            VStack(alignment: .leading, spacing: 6) {
                if let from = report.from { Text(verbatim: from == report.to ? from : "\(from) – \(report.to)") }
                Text(ui("Counted by \(session.host.name) since \(start). Only reported tokens are included."))
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var results: some View {
        switch content {
        case .loading:
            HStack(spacing: 12) {
                ProgressView()
                Text(ui("Loading usage…"))
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("workspace.usage-loading")
        case .failed(let message):
            Text(verbatim: message)
            Button { request.retry += 1 } label: {
                Text(ui("Try Again")).frame(minHeight: 50)
            }
            .accessibilityIdentifier("workspace.usage-retry")
        case .report(let report):
            if report.connections.isEmpty { Text(ui("No replies counted in this period.")) }
            ForEach(ordered(report)) { entry in
                if inSettings {
                    WorkspaceBrowserGroup(title: name(entry), titleInset: 0) {
                        details(entry).padding(.horizontal, 18).padding(.vertical, 8)
                    }
                } else {
                    Section { details(entry) } header: {
                        Text(verbatim: name(entry)).textCase(nil).font(.headline).foregroundStyle(Theme.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    @ViewBuilder private func details(_ entry: Report.Entry) -> some View {
        if entry.models.count > 1 { Text(verbatim: totals(entry.tokens, entry.replies)).font(.body.weight(.semibold)) }
        ForEach(entry.models) { model in breakdown(model) }
    }

    private func title(_ period: Period) -> String {
        switch period {
        case .today: ui("Today")
        case .week: ui("7 days")
        case .month: ui("This month")
        case .all: ui("All time")
        }
    }

    private func ordered(_ report: Report) -> [Report.Entry] {
        let order = Dictionary(uniqueKeysWithValues: connections.enumerated().map { ($1.id, $0) })
        return report.connections.sorted { (order[$0.id] ?? Int.max) < (order[$1.id] ?? Int.max) }
    }

    private func name(_ entry: Report.Entry) -> String {
        if let row = entry.current(in: connections) { return row.title }
        if entry.legacy == true { return entry.id + " · " + ui("Earlier usage without a connection") }
        let identifier = (entry.provider ?? "") + " · " + entry.id.suffix(6)
        return entry.removed == true ? identifier + " · " + ui("Removed connection") : String(identifier)
    }

    private func totals(_ tokens: Int, _ replies: Int) -> String {
        let count = ui("Replies: \(replies.formatted())")
        return tokens == 0 ? count : ui("Tokens: \(tokens.formatted())") + " · " + count
    }

    private func breakdown(_ model: Report.Line) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: model.id).font(.body.weight(.medium))
            Text(verbatim: totals(model.tokens, model.replies))
            if model.tokens > 0 {
                Text(ui("Input: \(model.input.formatted()) · Output: \(model.output.formatted())"))
                if model.cacheRead > 0 || model.cacheWrite > 0 {
                    Text(ui("Cache read: \(model.cacheRead.formatted()) · Write: \(model.cacheWrite.formatted())"))
                }
                if model.reasoning > 0 { Text(ui("Reasoning included in output: \(model.reasoning.formatted())")) }
            }
            if let levels = model.levels, !levels.isEmpty {
                Divider()
                ForEach(levels) { level in
                    let label = WorkspaceClient.modelLevelName(level.id, levels: ["off"], ui: ui)
                    Text(verbatim: label + " · " + totals(level.tokens, level.replies))
                }
            }
            if model.unreported > 0 {
                Text(ui("Replies without token counts: \(model.unreported.formatted())"))
                    .foregroundStyle(inSettings ? Theme.workspaceSecondary : Theme.secondaryText)
            }
        }
        .font(.callout).monospacedDigit().fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 6)
    }

    private func read(_ target: Request) async {
        content = .loading
        do {
            let report = try await client.modelUsage(target.period)
            guard session.uses(client) else { throw WorkspaceClient.Issue.replaced }
            if !Task.isCancelled, target == request { content = .report(report) }
        } catch {
            if !Task.isCancelled, target == request { content = .failed(ui.error(error)) }
        }
    }
}
