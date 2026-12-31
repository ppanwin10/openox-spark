import SwiftUI

/// A finished request's steps: what matters, a line each, in the language of the request. All details are one press further.
struct WorkspaceActivity: View {
    @Environment(\.workspaceStrings) private var interface
    let request: WorkspaceClient.Request
    /// The message a sent reply answers, if that is a remark kept here.
    var shown: String?
    /// Whether the Host says which steps matter. An older one, or one without the gate, has them all in one list.
    var told = true
    var open: (String) -> Void = { _ in }
    /// The person has closed it.
    var closed: () -> Void = {}
    @State private var expanded = false
    @State private var all = false

    // Decision 0302: the steps are told in the language of the request.
    private var ui: WorkspaceStrings { request.language.map(WorkspaceStrings.init(language:)) ?? interface }
    private var steps: [WorkspaceClient.Step] { told ? request.listed : request.steps }
    var title: String {
        switch request.listed.count {
        case 0: ui(LocalizedStringResource("chat.steps", defaultValue: "Activity"))
        case 1: ui("Activity · 1 step")
        case let count: ui("Activity · \(count) steps")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            StepsToggle(title: title, size: 15, failed: steps.last?.state == .failed, open: expanded, id: "activity.\(request.id)") {
                expanded.toggle()
                if !expanded { closed() }
            }
            if expanded {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array((all ? request.record : request.record.filter(\.listed)).enumerated()), id: \.offset) { _, entry in
                        StepRow(entry: entry, full: all, shown: shown, open: open)
                    }
                    StepsToggle(title: ui["allDetails"], size: 14, open: all, id: "activity-all.\(request.id)") { all.toggle() }
                }
                .padding(.leading, 19).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .leading) { Theme.frameRule.frame(width: 1) }
                .padding(.top, 10).padding(.leading, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).environment(\.workspaceStrings, ui)
        .onChange(of: shown, initial: true) { _, source in if source != nil { expanded = true; all = true } }
    }
}

private struct StepsToggle: View {
    @Environment(\.workspaceStrings) private var ui
    @Environment(\.accessibilityReduceMotion) private var reduced
    let title: String
    let size: CGFloat
    var failed = false
    let open: Bool
    let id: String
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button { CardFolding.pressed(atEnd: true); action() } label: {
            HStack(spacing: 8) {
                if failed { StepMark(glyph: "close", back: Theme.runDanger) }
                Text(page: title).pageText(size, 20).lineLimit(1)
                GlyphIcon("chevron", size: 14).foregroundStyle(Theme.faint).rotationEffect(.degrees(open ? 90 : 0)).animation(reduced ? nil : .easeInOut(duration: 0.2), value: open)
            }
            .foregroundStyle(hovered ? Theme.text : Theme.workspaceSecondary)
            #if os(iOS)
            .frame(minHeight: 44)
            #else
            .frame(height: 28)
            #endif
            .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }
        #if os(iOS)
        .padding(.vertical, -8)
        #endif
        .accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.\(id)")
    }
}

private struct StepMark: View {
    let glyph: String
    var back: Color?

    var body: some View {
        GlyphIcon(glyph, size: 12).foregroundStyle(back == nil ? Theme.workspaceSecondary : .white).frame(width: 16, height: 16).background { if let back { Circle().fill(back) } }
    }
}

/// One thing in a request's record; `full`: with everything there is to it.
private struct StepRow: View {
    @Environment(\.workspaceStrings) private var ui
    let entry: WorkspaceClient.Trace.Entry
    let full: Bool
    let shown: String?
    let open: (String) -> Void

    var body: some View {
        if let step = entry.invocation {
            row(mark(step)) {
                named(full ? step.purpose.isEmpty ? step.name : step.purpose : step.title, full && !step.purpose.isEmpty ? step.name : nil)
                if full {
                    if let path = step.path { StepPath(path: path, open: open) }
                    if let source = step.source { StepCode(source: source, result: step.result, id: step.id) }
                }
            }
            .accessibilityIdentifier("workspace.step.\(step.id)")
        } else if let said = entry.said {
            row(StepMark(glyph: "chat")) { words(said.text).foregroundStyle(Theme.workspaceSecondary) }
                .searchOutline(shown != nil && shown == said.source)
                .accessibilityIdentifier("workspace.remark.\(said.id)").id("remark." + (said.source ?? said.id))
        } else if let card = entry.card {
            let answered = card.kind.answered(ui)
            row(StepMark(glyph: answered.glyph)) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    words(answered.title)
                    Text(page: answered.answer).pageText(13, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize()
                }
                .padding(.bottom, -1.3)
                if card.kind.promptKind == "approval", let prompt = card.kind.prompt, !prompt.isEmpty {
                    Text(page: card.permissionText(prompt, ui: ui)).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityIdentifier("workspace.step-card.\(card.id)")
        } else if let note = entry.note {
            row(StepMark(glyph: "lock")) { words(note.said(ui) ?? "") }
        } else if let reasoning = entry.reasoning {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: ui["reasoning"]).font(.system(size: 12, design: .monospaced)).frame(height: 15)
                Text(page: reasoning.text).pageText(14, 22).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(Theme.workspaceSecondary)
        }
    }

    private func row(_ mark: some View, @ViewBuilder _ content: () -> some View) -> some View {
        HStack(alignment: .top, spacing: 10) {
            mark.padding(.top, 2)
            VStack(alignment: .leading, spacing: 4, content: content).frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
    }

    private func words(_ text: String) -> some View { Text(page: text).pageText(14, 20).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }

    @ViewBuilder private func named(_ title: String, _ name: String?) -> some View {
        if let name {
            let mono = Text(verbatim: name).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.workspaceSecondary)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 6) { Text(page: title).pageText(14, 20); mono }
                VStack(alignment: .leading, spacing: 0) { words(title); mono }
            }
            .textSelection(.enabled)
        } else { words(title) }
    }

    @ViewBuilder private func mark(_ step: WorkspaceClient.Step) -> some View {
        switch step.state {
        case .running: ProgressView().controlSize(.mini).frame(width: 16, height: 16).accessibilityLabel(ui("Running"))
        case .failed: StepMark(glyph: "close", back: Theme.runDanger).accessibilityElement().accessibilityLabel(ui("Failed"))
        case .succeeded: StepMark(glyph: "check", back: Theme.faint).accessibilityElement().accessibilityLabel(ui("Completed"))
        }
    }
}

private struct StepPath: View {
    let path: String
    let open: (String) -> Void

    var body: some View {
        let words = Text(page: path).pageText(13, 20).foregroundStyle(Theme.workspaceSecondary)
        if path == "app" || path.hasPrefix("app/") { words.textSelection(.enabled) }
        else {
            Button { open(path) } label: {
                words.multilineTextAlignment(.leading).overlay(alignment: .bottom) { DottedRule().fill(Theme.faint).frame(height: 1.5) }.contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.step-path")
        }
    }
}

/// The page's dots below what leads to a file.
private struct DottedRule: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in for x in stride(from: rect.minX, to: rect.maxX - 0.7, by: 3) { path.addRect(CGRect(x: x, y: rect.minY, width: 1.5, height: rect.height)) } }
    }
}

private struct StepCode: View {
    @Environment(\.workspaceStrings) private var ui
    let source: String
    let result: String?
    let id: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { CardFolding.pressed(); open.toggle() } label: {
                HStack(spacing: 0) { DisclosureMark(open: open, size: 13); Text(page: ui["showCode"]).pageText(13, 20) }.foregroundStyle(Theme.faint).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityValue(open ? ui("Expanded") : ui("Collapsed")).accessibilityIdentifier("workspace.step-code.\(id)")
            if open {
                code(source, Theme.text)
                if let result, !result.isEmpty { code(result, Theme.workspaceSecondary) }
            }
        }
    }

    private func code(_ text: String, _ color: Color) -> some View {
        StepOutput(text: text, color: color)
    }
}

private struct StepOutput: View {
    let text: String
    let color: Color
    @State private var height: CGFloat = 0

    var body: some View {
        ScrollView([.vertical, .horizontal]) {
            Text(verbatim: text).font(.system(size: 12, design: .monospaced)).cardLines(12, 18).foregroundStyle(color).textSelection(.enabled).fixedSize().padding(.horizontal, 13).padding(.vertical, 11.4)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize).defaultScrollAnchor(.topLeading).frame(height: height == 0 ? nil : min(320, height)).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.codeBack, in: .corner(12)).overlay { RoundedRectangle(cornerRadius: 12, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
    }
}

/// The small triangle a browser puts before what can be opened.
struct DisclosureMark: View {
    let open: Bool
    let size: CGFloat

    var body: some View {
        Canvas { context, area in
            let left = size * 0.08, middle = area.height / 2 + size * 0.04
            var path = Path()
            if open { path.addLines([CGPoint(x: left, y: middle - size * 0.185), CGPoint(x: left + size * 0.615, y: middle - size * 0.185), CGPoint(x: left + size * 0.3075, y: middle + size * 0.39)]) }
            else { path.addLines([CGPoint(x: left, y: middle - size * 0.28), CGPoint(x: left + size * 0.653, y: middle + size * 0.03), CGPoint(x: left, y: middle + size * 0.34)]) }
            path.closeSubpath()
            context.fill(path, with: .foreground)
        }
        .frame(width: size * 1.03, height: size).accessibilityHidden(true)
    }
}

extension WorkspaceClient.Block.Kind {
    /// An answered card in a few words: its icon, what it was about and the answer.
    func answered(_ ui: WorkspaceStrings) -> (glyph: String, title: String, answer: String) {
        let glyph = promptKind == "form" ? "key" : page == Self.unlock ? "lock" : page == Self.desktop ? "monitor" : promptKind == "page" ? "globe" : "shield"
        let own = WorkspaceClient.Block(id: "", kind: self), asked = title.flatMap { $0.isEmpty ? nil : $0 } ?? prompt ?? ""
        return (glyph, own.commandWords(ui)?.does ?? own.permissionText(asked, ui: ui), result(ui))
    }

    private func result(_ ui: WorkspaceStrings) -> String {
        switch answer {
        case nil: resolution == "Not recorded" ? ui["decisionNotRecorded"] : ui["notAnswered"]
        case "Approve", "Approve once": ui["answeredAllow"]
        case "Always approve": ui["answeredKind"]
        case "Deny": ui["answeredNo"]
        case "Approve for this task": ui["ppApprovedTask"]
        case "Approve for this chat": ui["ppApprovedChat"]
        case "Submitted": ui["submitted"]
        case "Cancelled", "Closed": ui["cancelled"]
        case "Done": ui["done"]
        case "I'll do it myself", "I'll do it": ui["tookOver"]
        case "Hand back": ui["handedBack"]
        case "Let OpenOx try": ui["openOxTried"]
        case "Continue": ui["continued"]
        case "Unlocked": ui["unlockedDone"]
        case let other?: ui.host(other)
        }
    }
}

/// Decision 0303: what no longer asks since the person said so on a card, where that card was, and taking it back.
struct WorkspaceStandingLine: View {
    @Environment(\.workspaceStrings) private var ui
    let line: WorkspaceClient.Standing
    let chat: WorkspaceClient.Chat
    let session: WorkspaceSession
    @State private var ending = false

    var body: some View {
        let holds = chat.holds(line)
        HStack(alignment: .top, spacing: 6) {
            GlyphIcon("shieldCheck", size: 14).foregroundStyle(holds ? Theme.allowed : Theme.workspaceSecondary).padding(.top, 2)
            Text(page: ui.spaced(line.words(ui, holds: holds))).pageText(13, 18).foregroundStyle(Theme.workspaceSecondary).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            if holds {
                Button {
                    ending = true
                    Task { await session.takeBack(line.action); ending = false }
                } label: {
                    Text(page: ui["takeBack"]).pageText(13, 18, .semibold).foregroundStyle(session.palette.words).fixedSize()
                }
                .buttonStyle(WorkspacePress()).reach(13).disabled(ending || session.sending).opacity(ending ? 0.5 : 1).padding(.leading, 4)
                .accessibilityLabel(ui["takeBackNamed", ["what": ui.spaced(line.what(ui))]]).accessibilityIdentifier("workspace.take-back.\(line.id)")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 2).padding(.bottom, 12)
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.allowed.\(line.id)")
    }
}

extension WorkspaceClient.Standing {
    nonisolated func what(_ ui: WorkspaceStrings) -> String { WorkspaceClient.StandingPermission(action: action, app: app, place: place).what(ui) }
}

extension WorkspaceAppearance.Accent {
    /// The colour of words that can be pressed.
    var words: Color { self == .auto ? Color(light: 0x285FBE, dark: 0x82BDFF) : fill }
}

/// "Used skill: …" and the like, with each name leading to the skill.
private struct SkillWords: View {
    @Environment(\.workspaceStrings) private var ui
    let told: WorkspaceClient.Block.Kind.Skills.Change
    let open: (String) -> Void

    var body: some View {
        let several = told.names.count > 1
        let line = switch told.change {
        case "created": ui[several ? "skillsCreatedLine" : "skillCreatedLine"]
        case "updated": ui[several ? "skillsUpdatedLine" : "skillUpdatedLine"]
        default: ui[several ? "skillsUsedLine" : "skillUsedLine"]
        }
        let parts = line.components(separatedBy: "{names}"), comma = ui.code == "zh-Hans" ? "、" : ", "
        CardRow(spacing: 0) {
            Text(page: parts[0]).pageText(13, 18).fixedSize()
            ForEach(Array(told.names.enumerated()), id: \.offset) { index, name in
                HStack(spacing: 0) {
                    SkillName(name: name) { open(name) }
                    if index + 1 < told.names.count { Text(page: comma).pageText(13, 18) }
                }
            }
            if parts.count > 1, !parts[1].isEmpty { Text(page: parts[1]).pageText(13, 18) }
        }
        .accessibilityElement(children: .contain)
    }
}

private struct SkillName: View {
    let name: String
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            Text(page: name).pageText(13, 18).foregroundStyle(hovered ? Theme.text : Theme.workspaceSecondary)
                // Below the letters, where the system's own line runs through them.
                .overlay(alignment: .bottom) { (hovered ? Theme.text : Theme.workspaceSecondary.opacity(0.35)).frame(height: 1).offset(y: -1) }
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.reach(4).accessibilityIdentifier("workspace.skill-name.\(name)")
    }
}

/// Decision 0304: a request's skills, one small line of a kind under its reply. A press on a name opens the skill.
struct WorkspaceSkillLine: View {
    @Environment(\.workspaceStrings) private var interface
    let told: WorkspaceClient.Block.Kind.Skills
    let open: (String) -> Void

    var body: some View {
        let ui = WorkspaceClient.Block.Kind.language(told.language).map(WorkspaceStrings.init(language:)) ?? interface
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(told.changes.enumerated()), id: \.offset) { _, change in
                HStack(alignment: .top, spacing: 5) {
                    GlyphIcon("spark", size: 13).padding(.top, 2.5)
                    SkillWords(told: change, open: open)
                }
                .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.skill-line.\(change.change)")
            }
        }
        .foregroundStyle(Theme.workspaceSecondary).environment(\.workspaceStrings, ui)
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 2).padding(.bottom, 10)
    }
}

/// Decision 0072: a quiet line where a skill was learned or updated from this chat, with Undo.
struct WorkspaceSkillNote: View {
    @Environment(\.workspaceStrings) private var ui
    let learned: WorkspaceClient.Block.Kind.Learned
    let chat: Int
    let session: WorkspaceSession
    let open: (String) -> Void
    @State private var undoing = false

    var body: some View {
        HStack(spacing: 6) {
            GlyphIcon("spark", size: 14).foregroundStyle(learned.undone ? Theme.workspaceSecondary : session.palette.fill)
            if session.index?.clearStatus == true, !learned.undone {
                SkillWords(told: .init(change: learned.change == "updated" ? "updated" : "created", names: [learned.name]), open: open).help(learned.title).fixedSize()
            } else {
                Text(page: ui[learned.undone ? "skillNoteUndone" : learned.change == "updated" ? "skillNoteUpdated" : "skillNoteLearned", ["title": learned.title]]).pageText(13, 18)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !learned.undone {
                Button {
                    undoing = true
                    Task { await session.undoSkill(learned.entry, in: chat); undoing = false }
                } label: {
                    Text(page: ui["skillNoteUndo"]).pageText(13, 18, .semibold).foregroundStyle(session.palette.fill).padding(.horizontal, 4)
                }
                .buttonStyle(WorkspacePress()).reach(8).disabled(undoing || session.sending).opacity(undoing ? 0.5 : 1).accessibilityIdentifier("workspace.undo-skill.\(learned.entry)")
            }
        }
        .foregroundStyle(Theme.workspaceSecondary).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4).padding(.bottom, 12)
    }
}

/// The row of something that has a page or a sheet of its own.
struct WorkspaceItemCard<Lines: View, End: View>: View {
    let glyph, title: String
    var tinted = false
    var closed = false
    let id: String
    let action: () -> Void
    @ViewBuilder let lines: () -> Lines
    @ViewBuilder let end: () -> End
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                GlyphIcon(glyph, size: 18).foregroundStyle(tinted ? Theme.workspaceAccent : Theme.workspaceSecondary).frame(width: 36, height: 36)
                    .background(tinted ? Color(light: 0xFFA500, dark: 0xF5A030).opacity(0.14) : Theme.raised, in: .corner(8))
                VStack(alignment: .leading, spacing: 0) {
                    Text(page: title).pageText(14, 20, .semibold).lineLimit(1)
                    lines()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                end()
            }
            .padding(.horizontal, 17).padding(.vertical, 13).frame(maxWidth: 440)
            .background { RoundedRectangle(cornerRadius: 18, style: .circular).fill(hovered && !closed ? Color.primary.opacity(0.06) : Theme.surface) }
            .overlay { RoundedRectangle(cornerRadius: 18, style: .circular).strokeBorder(Theme.cardRule).allowsHitTesting(false) }
            .contentShape(.corner(18)).opacity(closed ? 0.6 : 1)
        }
        .buttonStyle(WorkspacePress()).onHover { hovered = $0 }.multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4).padding(.bottom, 8).accessibilityIdentifier("workspace.\(id)")
    }
}
