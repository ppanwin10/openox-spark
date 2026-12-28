import Foundation
#if os(iOS)
import UIKit
#else
import AppKit
import Carbon.HIToolbox
#endif

/// Decision 0301: what this device can recognize speech with. Apple's own are in AppleSpeech.swift.
struct SpeechEngines {
    /// The languages Apple recognizes, and whether this device does one of them by itself.
    var supported: () async -> [String]
    var installed: (String) async -> Bool
    /// On this device, both languages if it can. Nil when it can't.
    var device: (_ first: String, _ second: String?) async -> (any SpokenCapture, [String])?
    /// Whether Apple's recognizer may be used; asks the person once. Nil: yes.
    var permission: () async -> SpeechProblem?
    var online: (String) -> Result<any SpokenCapture, SpeechProblem>
}

/// Speech to text for a message box: any language of Apple's, the one being typed in unless the person chose another, on this device if it can.
final class Dictation {
    struct Answer { var state = "listening"; var languages: [String] = []; var device = false }
    /// `device`: speech stays on this device, whichever of the person's languages it is. `here`: in the one it would listen for now.
    struct Languages { let choice: String; let mine, all: [String]; let device, here: Bool }

    private let engines: SpeechEngines, defaults: UserDefaults
    private let keyboard: () -> String?, keyboards: () -> [String], system: () -> [String]
    private var active: (id: UUID, capture: any SpokenCapture)?
    private var preparing: UUID?
    private var expiry: Task<Void, Never>?
    /// The words as they were last, for when the recognizer stops.
    private(set) var words = ""
    private static let key = "dictation.language"

    init(engines: SpeechEngines, defaults: UserDefaults = .standard, keyboard: @escaping () -> String? = { UsedKeyboard.last }, keyboards: @escaping () -> [String] = { UsedKeyboard.all },
         system: @escaping () -> [String] = { Locale.preferredLanguages }) {
        self.engines = engines
        self.defaults = defaults
        self.keyboard = keyboard
        self.keyboards = keyboards
        self.system = system
    }

    private var choice: String? { defaults.string(forKey: Self.key) }
    /// Someone is speaking, or about to.
    var busy: Bool { active != nil || preparing != nil }

    func choose(_ language: String) {
        if language.isEmpty { defaults.removeObject(forKey: Self.key) } else { defaults.set(language, forKey: Self.key) }
    }

    private func wanted(in known: [String]) -> (first: String, second: String?)? {
        SpokenLanguages.wanted(choice: choice, keyboard: keyboard(), others: system() + keyboards(), in: known)
    }

    func languages() async -> Languages {
        let known = await engines.supported(), chosen = choice.flatMap { SpokenLanguages.match($0, in: known) }
        let mine = SpokenLanguages.mine(keyboards: keyboards(), system: system(), choice: choice, in: known)
        // Automatic can become any of the person's languages with the next keyboard.
        let heard = chosen.map { [$0] } ?? mine
        var device = !heard.isEmpty
        for tag in heard where device { device = await engines.installed(tag) }
        var here = false
        if let now = wanted(in: known)?.first { here = await engines.installed(now) }
        return Languages(choice: chosen ?? "", mine: mine, all: known, device: device, here: here)
    }

    /// Starts to listen. What is said before this answers is given to it afterwards.
    func listen(_ id: UUID) async -> Answer {
        cancel()
        preparing = id
        let answer = await prepare(id)
        if preparing == id { preparing = nil }
        return answer
    }

    private func prepare(_ id: UUID) async -> Answer {
        let known = await engines.supported()
        guard let wanted = wanted(in: known) else { return Answer(state: SpeechProblem.unsupported.rawValue) }
        if let (capture, languages) = await engines.device(wanted.first, wanted.second) {
            guard begin(id, capture) else { return Answer(state: "cancelled") }
            return Answer(languages: languages, device: true)
        }
        if let problem = await engines.permission() { return Answer(state: problem.rawValue, languages: [wanted.first]) }
        guard preparing == id else { return Answer(state: "cancelled") }
        switch engines.online(wanted.first) {
        case .failure(let problem): return Answer(state: problem.rawValue, languages: [wanted.first])
        case .success(let capture):
            _ = begin(id, capture)
            return Answer(languages: [wanted.first])
        }
    }

    private func begin(_ id: UUID, _ capture: any SpokenCapture) -> Bool {
        guard preparing == id else { capture.cancel(); return false }
        preparing = nil
        words = ""
        active = (id, capture)
        // Someone who speaks doesn't touch the screen: it stays on. Five minutes, and a little for the end.
        keepAwake(true)
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(330))
            if !Task.isCancelled { self?.cancel() }
        }
        return true
    }

    func append(_ piece: Data, to id: UUID) throws -> String {
        guard let active, active.id == id else { throw SpeechProblem.failed }
        words = try active.capture.append(piece)
        return words
    }

    func finish(_ id: UUID) async throws -> String {
        guard let active, active.id == id else { throw SpeechProblem.failed }
        let text = try await active.capture.finish()
        guard self.active?.id == id else { throw SpeechProblem.failed }
        release()
        return text
    }

    func cancel(_ id: UUID? = nil) {
        if id == nil || preparing == id { preparing = nil }
        guard let active, id == nil || active.id == id else { return }
        active.capture.cancel()
        release()
    }

    private func release() {
        expiry?.cancel()
        expiry = nil
        active = nil
        keepAwake(false)
    }

    private func keepAwake(_ on: Bool) {
        #if os(iOS)
        UIApplication.shared.isIdleTimerDisabled = on
        #endif
    }

    /// What a page asks for. Nil: not one of these.
    func answer(_ body: [String: String]) async -> String? {
        func written(_ value: [String: Any]) -> String {
            (try? JSONSerialization.data(withJSONObject: value)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        }
        let id = body["id"].flatMap(UUID.init(uuidString:))
        switch body["action"] {
        case "languages":
            let found = await languages()
            return written(["choice": found.choice, "mine": found.mine, "all": found.all, "device": found.device, "here": found.here])
        case "choose":
            choose(body["language"] ?? "")
            return ""
        case "listen":
            guard let id else { return nil }
            let found = await listen(id)
            return written(["state": found.state, "languages": found.languages, "device": found.device])
        case "audio", "finish":
            guard let id, active?.id == id else { return nil }
            do {
                if body["action"] == "finish" { return written(["text": try await finish(id)]) }
                guard let sound = body["audio"], sound.utf8.count <= 5_464, let piece = Data(base64Encoded: sound), piece.count >= 2, piece.count.isMultiple(of: 2) else { throw SpeechProblem.failed }
                return written(["text": try append(piece, to: id)])
            } catch {
                let text = words
                cancel(id)
                return written(["text": text, "problem": (error as? SpeechProblem ?? .failed).rawValue])
            }
        case "cancel":
            guard let id, active?.id == id || preparing == id else { return nil }
            cancel(id)
            return ""
        default: return nil
        }
    }
}

/// The keyboard someone used last is the best sign of the language they are about to speak.
enum UsedKeyboard {
    #if os(iOS)
    private static let key = "dictation.keyboard"

    /// The one on the screen now, or the last one seen in this app.
    static var last: String? {
        if let shown = UIResponder.responding?.textInputMode?.primaryLanguage, Locale.Language(identifier: shown).script != nil { return shown }
        return UserDefaults.standard.string(forKey: key)
    }
    static var all: [String] { UITextInputMode.activeInputModes.compactMap(\.primaryLanguage) }
    /// Letters of an input method that aren't confirmed yet become text.
    static func settle() { (UIResponder.responding as? any UITextInput)?.unmarkText() }

    static func watch() {
        for name in [UITextInputMode.currentInputModeDidChangeNotification, UIResponder.keyboardDidShowNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { if let last { UserDefaults.standard.set(last, forKey: key) } }
            }
        }
    }
    #else
    static var last: String? { TISCopyCurrentKeyboardInputSource().map { language(of: $0.takeRetainedValue()) } ?? nil }
    static var all: [String] {
        let wanted = [kTISPropertyInputSourceCategory as String: kTISCategoryKeyboardInputSource as Any, kTISPropertyInputSourceIsSelectCapable as String: true] as CFDictionary
        guard let sources = TISCreateInputSourceList(wanted, false)?.takeRetainedValue() as? [TISInputSource] else { return [] }
        return sources.compactMap(language(of:))
    }
    static func settle() { (NSApp?.keyWindow?.firstResponder as? NSTextView)?.unmarkText() }
    nonisolated private static func language(of source: TISInputSource) -> String? {
        guard let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages) else { return nil }
        return (Unmanaged<CFArray>.fromOpaque(pointer).takeUnretainedValue() as? [String])?.first
    }
    #endif
}

#if os(iOS)
private extension UIResponder {
    private static weak var found: UIResponder?
    /// Who gets what is typed.
    static var responding: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(sayWho), to: nil, from: nil, for: nil)
        return found
    }
    @objc private func sayWho() { UIResponder.found = self }
}
#endif
