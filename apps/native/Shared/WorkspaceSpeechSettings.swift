import SwiftUI

/// Decision 0313: Settings › Voice and avatar: how speech becomes text, and which voice reads aloud (apps/linux/web/settings.ts).
struct SettingsVoice: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var engine: String?
    @State private var voices: WorkspaceClient.ReadingVoices?
    @State private var problem: SettingsFailure?
    @State private var choosing = false
    @State private var attempt = 0

    var body: some View {
        Group {
            if choosing {
                SettingsVoiceList(voices: voices, problem: problem, again: { attempt += 1 }, chosen: { voices = $0 }) { desk.session.reader.stop(); choosing = false }
            } else {
                SettingsPage(title: SettingsPlace.voice.title(ui), back: back) {
                    if voices != nil || problem != nil { page }
                }
            }
        }
        .task(id: "\(attempt) \(desk.state != nil)") { await load() }
        .onDisappear { desk.session.reader.stop() }
    }

    private func load() async {
        guard desk.state != nil else { return }
        async let input: WorkspaceClient.VoiceSettings? = desk.has("voiceInput") ? try? desk.client.voiceSettings().checked() : nil
        do { let found = try await desk.client.readingVoices(); if !Task.isCancelled { (voices, problem) = (found, nil) } }
        catch { if !Task.isCancelled { (voices, problem) = (nil, SettingsFailure(error, ui)) } }
        if desk.has("voiceInput") {
            let input = await input
            if !Task.isCancelled { engine = input.map { SettingsVoiceInput.name($0.engine, ui) } ?? ui["voiceUnavailable"] }
        }
    }

    @ViewBuilder private var page: some View {
        VStack(alignment: .leading, spacing: 20) {
            if desk.has("voiceInput") { SettingsCard { SettingsDrill(title: ui["voiceInput"], id: "voice-input-row", value: engine) { desk.go(.voiceinput) } } }
            SettingsCard {
                if let voices, !voices.voices.isEmpty {
                    SettingsDrill(title: ui["readAloud"], id: "voice-row", value: current(voices)) { choosing = true }
                } else { SettingsVoiceTrouble(problem: problem) { attempt += 1 } }
            }
        }
    }

    private func current(_ voices: WorkspaceClient.ReadingVoices) -> String {
        guard let voice = voices.current(in: ui) else { return ui["voiceUnavailable"] }
        return voices.selected == nil ? "\(voice.name) · \(ui["voiceDefault"])" : voice.name
    }
}

/// The voices couldn't be had, or there are none.
private struct SettingsVoiceTrouble: View {
    let problem: SettingsFailure?
    let again: () -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        SettingsRow(title: problem.map { $0.away ? $0.title : ui["voiceListFailed"] } ?? ui["voiceNone"], detail: problem?.away == true ? problem?.body : nil) {
            Button(ui["museRetry"], action: again).buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.voice-retry")
        }
    }
}

/// Every voice there is: heard before it is chosen, and chosen by itself.
private struct SettingsVoiceList: View {
    let voices: WorkspaceClient.ReadingVoices?
    let problem: SettingsFailure?
    let again: () -> Void
    let chosen: (WorkspaceClient.ReadingVoices) -> Void
    let back: () -> Void
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.workspaceStrings) private var ui
    @State private var query = ""
    @State private var saving = false
    @State private var unknown = false
    @FocusState private var focused: Bool

    var body: some View {
        SettingsPage(title: ui["voiceVoice"], back: back) {
            if unknown { SettingsVoiceUnknown { unknown = false; again() } }
            else if let voices, !voices.voices.isEmpty { list(voices) }
            else if voices != nil || problem != nil { SettingsCard { SettingsVoiceTrouble(problem: problem, again: again) } }
        }
        .onChange(of: query) { desk.session.reader.stop() }
    }

    @ViewBuilder private func list(_ voices: WorkspaceClient.ReadingVoices) -> some View {
        let reader = desk.session.reader, current = voices.current(in: ui), found = voices.matching(query, ui: ui)
        if saving { SettingsFootnote(ui["mrSaving"], top: 0).padding(.bottom, 8) }
        HStack(spacing: 8) {
            GlyphIcon("search", size: 18).foregroundStyle(Theme.workspaceSecondary)
            TextField(ui["voiceSearch"], text: $query, prompt: Text(ui["voiceSearch"]).foregroundStyle(Color(light: 0x6B6B70, dark: 0xA0A0A5))).textFieldStyle(.plain).font(.system(size: 14)).autocorrectionDisabled().focused($focused)
                .accessibilityIdentifier("workspace.voice-search")
        }
        .padding(.horizontal, 14).frame(height: 40).background(Color(light: 0xEAEAEA, dark: 0x414344), in: RoundedRectangle(cornerRadius: 20, style: .circular))
        .overlay { if focused { RoundedRectangle(cornerRadius: 22, style: .circular).inset(by: -3).stroke(Theme.link, lineWidth: 2).allowsHitTesting(false) } }.settingsDisabled(saving)
        if voices.selected != nil, current == nil { SettingsProblem(ui["voiceGone"], id: "voice-gone").padding(.top, 14) }
        if reader.failedSample != nil { SettingsProblem(ui["voicePreviewFailed"], id: "voice-sample-error").padding(.top, 12) }
        if found.isEmpty { SettingsFootnote(ui["voiceNoMatches"], inset: 0, top: 20).accessibilityIdentifier("workspace.voice-no-matches") }
        else { SettingsGroup { ForEach(found) { row($0, voices, current: current) } }.settingsDisabled(saving) }
    }

    private func row(_ voice: WorkspaceClient.ReadingVoice, _ voices: WorkspaceClient.ReadingVoices, current: WorkspaceClient.ReadingVoice?) -> some View {
        let reader = desk.session.reader, playing = reader.sample == voice.id, on = current == voice
        let detail = [voice.description, voice.languageName(ui), voices.selected == nil && on ? ui["voiceDefault"] : ""].filter { !$0.isEmpty }.joined(separator: " · ")
        return HStack(spacing: 2) {
            Button { reader.preview(voice, from: voices, in: desk.session) } label: {
                Group {
                    if playing, reader.playback == nil { ProgressView().controlSize(.small) }
                    else { SettingsPlayMark(playing: playing).fill(.foreground).frame(width: 18, height: 18) }
                }
                .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityLabel(ui[playing ? "voiceStop" : "voicePreview", ["name": voice.name]]).help(ui[playing ? "voiceStop" : "voicePreview", ["name": voice.name]])
            .accessibilityIdentifier("workspace.voice-preview.\(voice.id)")
            Button { if !on || voices.selected == nil { choose(voice, voices) } } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: voice.name).pageText(14, 20)
                        if !detail.isEmpty { Text(verbatim: detail).pageText(12, 17).foregroundStyle(Theme.settingsNote) }
                    }
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    GlyphIcon("check", size: 20).opacity(on ? 1 : 0)
                }
                .padding(.vertical, 8).frame(minHeight: 55).contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress()).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("workspace.voice-choose.\(voice.id)")
        }
        .padding(.leading, 12).padding(.trailing, 18).settingsLine()
    }

    private func choose(_ voice: WorkspaceClient.ReadingVoice, _ voices: WorkspaceClient.ReadingVoices) {
        guard !saving else { return }
        desk.session.reader.stop()
        saving = true
        Task {
            do { chosen(try await desk.keep { try await desk.client.selectVoice(voice, in: voices) }) } catch { unknown = true }
            saving = false
        }
    }
}

/// The page's own signs for playing and stopping, filled.
private struct SettingsPlayMark: Shape {
    let playing: Bool
    func path(in rect: CGRect) -> Path {
        let part = rect.width / 24
        return Path { path in
            if playing { path.addRoundedRect(in: CGRect(x: 6 * part, y: 6 * part, width: 12 * part, height: 12 * part), cornerSize: CGSize(width: 2 * part, height: 2 * part)) }
            else { path.move(to: CGPoint(x: 7 * part, y: 4.5 * part)); path.addLine(to: CGPoint(x: 19 * part, y: 12 * part)); path.addLine(to: CGPoint(x: 7 * part, y: 19.5 * part)); path.closeSubpath() }
        }
    }
}

/// A choice was sent and its end isn't known.
private struct SettingsVoiceUnknown: View {
    let check: () -> Void
    @Environment(\.workspaceStrings) private var ui
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: ui["voiceChoiceUnknown"]).pageText(14, 20).fixedSize(horizontal: false, vertical: true)
            Button(ui["feedCheckRun"], action: check).buttonStyle(SettingsButtonStyle(small: true, height: 44)).accessibilityIdentifier("workspace.voice-choice-check")
        }
        .padding(.horizontal, 18).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading).background(Theme.settingsCard, in: RoundedRectangle(cornerRadius: 16, style: .circular))
        .accessibilityElement(children: .contain).accessibilityIdentifier("workspace.voice-unconfirmed")
    }
}

// MARK: - How speech becomes text

struct SettingsVoiceInput: View {
    @Environment(SettingsDesk.self) private var desk
    @Environment(\.settingsBack) private var back
    @Environment(\.workspaceStrings) private var ui
    @State private var options: WorkspaceClient.VoiceSettings?
    @State private var languages: Dictation.Languages?
    @State private var dictation = Dictation(engines: .apple)
    @State private var problem: (any Error)?
    @State private var saving = false
    @State private var unknown = false
    @State private var attempt = 0

    static func name(_ engine: String, _ ui: WorkspaceStrings) -> String {
        ui[engine == "auto" ? "searchAuto" : engine == "gemini" ? "voiceInputGemini" : engine == "openai" ? "voiceInputOpenAI" : engine == "media" ? "voiceInputMedia" : "voiceInputBrowser"]
    }

    var body: some View {
        SettingsPage(title: SettingsPlace.voiceinput.title(ui), look: options == nil || unknown ? .plain : .round, back: back, last: 24) {
            if unknown { SettingsVoiceUnknown { unknown = false; attempt += 1 } }
            else if let options { page(options) } else if let problem { SettingsTrouble(error: problem, height: 32) { attempt += 1 } }
        }
        .task(id: "\(attempt) \(desk.state != nil)") { await load() }
    }

    private var local: Bool { desk.has("localSpeech") }

    private func load() async {
        guard desk.state != nil else { return }
        let found = local ? await dictation.languages() : nil
        do {
            let next = try await desk.client.voiceSettings().checked()
            guard !Task.isCancelled else { return }
            (options, languages, problem) = (next, found, nil)
        } catch { if !Task.isCancelled { problem = error is ComputerAPI.Failure ? error : SettingsForm.Refusal(ui["speechCheckFailed"]) } }
    }

    @ViewBuilder private func page(_ options: WorkspaceClient.VoiceSettings) -> some View {
        SettingsFootnote(ui[local ? "speechIntro" : "voiceInputBody"], inset: 0, top: 0)
        if let languages, !languages.all.isEmpty {
            let all = languages.all.map { SettingsChoice.Option(id: $0, title: WorkspaceRecognition.name($0, ui)) }.sorted { $0.title.localizedCompare($1.title) == .orderedAscending }
            SettingsGroup {
                SettingsRow(title: ui["speechLanguage"], detail: ui["speechKeyboard"]) {
                    SettingsChoice(label: ui["speechLanguage"], options: [.init(id: "", title: ui["speechAutomatic"])] + all, value: languages.choice, id: "voice-language") { tag in
                        dictation.choose(tag)
                        Task { self.languages = await dictation.languages() }
                    }
                }
            }
            .padding(.bottom, 8)
        }
        SettingsCard(color: Color(light: 0xEAEAEA, dark: 0x414344)) {
            engine(.init(id: "auto", ready: true), options)
            ForEach(options.engines) { engine($0, options) }
        }
        .environment(\.settingsRuleColor, Theme.settingsStrongRule).settingsDisabled(saving)
        if saving { SettingsFootnote(ui["mrSaving"]) }
    }

    private func detail(_ option: WorkspaceClient.VoiceSettings.Engine) -> String {
        if option.id == "auto" {
            guard let languages else { return ui["voiceInputAutoPlain"] }
            #if os(iOS)
            let device = ui["speechThisPhone"]
            #else
            let device = ui["speechThisMac"]
            #endif
            return ui[languages.all.isEmpty ? "speechNotLocal" : languages.device ? "speechHere" : "speechByApple", ["device": device]]
        }
        if option.id == "browser" { return ui["voiceInputBrowserBody"] }
        let status = option.id == "media" ? ui[option.ready ? "voiceInputMediaReady" : "voiceInputMediaMissing"] : ui[option.ready ? "searchProviderReady" : "searchProviderMissing", ["name": option.id == "gemini" ? "Gemini" : "OpenAI"]]
        return local ? "\(ui["voiceDictationOnly"]) · \(status)" : status
    }

    private func engine(_ option: WorkspaceClient.VoiceSettings.Engine, _ options: WorkspaceClient.VoiceSettings) -> some View {
        let on = option.id == options.engine
        return Button { if !on { choose(option.id) } } label: {
            HStack(spacing: 10) {
                SettingsRadio(on: on, off: !option.ready, accent: desk.session.palette)
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: Self.name(option.id, ui)).pageText(14, 20).foregroundStyle(option.ready ? Theme.settingsText : Theme.settingsNote)
                    Text(verbatim: detail(option)).pageText(12, 17).foregroundStyle(Theme.settingsNote)
                }
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, 20).padding(.trailing, 8).padding(.vertical, 10).frame(minHeight: 60).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!option.ready && !on).settingsLine().accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("workspace.voice-input.\(option.id)")
    }

    private func choose(_ engine: String) {
        guard !saving, let previous = options?.engine else { return }
        saving = true
        Task {
            do {
                try await desk.keep { try await desk.client.setVoiceEngine(engine, replacing: previous) }
                desk.stage.say(ui["saved"])
                attempt += 1
            } catch { unknown = true }
            saving = false
        }
    }
}
