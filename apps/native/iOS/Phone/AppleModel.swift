// Decision 0082: Apple's on-device model for This iPhone's core. The core sees it as an OpenAI-compatible provider at `apple-model.invalid` (an address that
// can never resolve), which the core's fetch answers here: a compact prompt that fits the model's window (4k tokens on iOS 26), no tools, the reply streamed.
import Foundation
import NaturalLanguage
import OSLog
#if canImport(FoundationModels)
import FoundationModels
#endif

nonisolated enum AppleModel {
    static let host = "apple-model.invalid"
    static let baseURL = "http://\(host)/v1"
    static let modelID = "apple-on-device"

    enum State: String { case available, appleIntelligenceOff, notReady, notEligible }

    static var state: State {
        #if DEBUG
        // Test builds: `-OXAppleModelState appleIntelligenceOff|notReady|notEligible` stands in for the device's answer.
        if let forced = UserDefaults.standard.string(forKey: "OXAppleModelState").flatMap(State.init(rawValue:)) { return forced }
        #endif
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return .available
            case .unavailable(.appleIntelligenceNotEnabled): return .appleIntelligenceOff
            case .unavailable(.modelNotReady): return .notReady
            default: return .notEligible
            }
        }
        #endif
        return .notEligible
    }

    /// The request's parts that fit: the agent's name, a little of what it knows about the person, and the latest turns, newest last.
    struct Prompt: Equatable {
        let instructions: String
        let prompt: String
    }

    static let historyCharacters = 2_400, memoryCharacters = 600

    static func prompt(from body: Data, now: Date = Date()) -> Prompt? {
        guard let request = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let messages = request["messages"] as? [[String: Any]] else { return nil }
        func text(_ message: [String: Any]) -> String {
            if let string = message["content"] as? String { return string }
            return (message["content"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }.joined(separator: "\n")
        }
        func section(_ name: String, in system: String) -> String {
            guard let start = system.range(of: "<\(name)>"), let end = system.range(of: "</\(name)>", range: start.upperBound..<system.endIndex) else { return "" }
            return String(system[start.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let system = messages.first { ["system", "developer"].contains($0["role"] as? String) }.map(text) ?? ""
        let identity = section("agent_identity", in: system)
        let name = identity.components(separatedBy: "\n").first { $0.hasPrefix("Agent name:") }.map { $0.dropFirst("Agent name:".count).trimmingCharacters(in: .whitespaces) } ?? "OpenOx"
        let memory = String(section("memory", in: system).prefix(memoryCharacters))
        // The Host stamps each message with its time ("[Mon 2026-12-07 16:48 America/Los_Angeles]"); the model gets it once.
        let stamp = /^\[[^\]\n]{6,60}\]\s*/
        var turns: [(String, String)] = []
        for message in messages {
            guard let role = message["role"] as? String, role == "user" || role == "assistant" else { continue }
            var content = text(message)
            if role == "user", let match = content.firstMatch(of: stamp) { content = String(content[match.range.upperBound...]) }
            content = content.trimmingCharacters(in: .whitespacesAndNewlines)
            if !content.isEmpty { turns.append((role, content)) }
        }
        guard let last = turns.last, last.0 == "user" else { return nil }
        var earlier: [String] = [], budget = historyCharacters
        for (role, content) in turns.dropLast().reversed() {
            let line = "\(role == "user" ? "Them" : "You"): \(content)"
            guard line.count <= budget else { break }
            earlier.insert(line, at: 0)
            budget -= line.count
        }
        let formatter = DateFormatter()
        formatter.dateFormat = "EEEE yyyy-MM-dd HH:mm"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        var instructions = "You are \(name), the person's own assistant, running on their iPhone with Apple's on-device model. It is \(formatter.string(from: now)) for them. "
            + "Keep replies short and friendly, and always in the language of their last message. "
            + "You can't browse websites, book, order, use a computer or keep working after the app is closed; when they ask for that, say it needs OpenOx on a computer that stays on "
            + "(reminders and notes are fine here). "
            + "Don't say you saved, remembered or scheduled anything: you can't here."
        // The model follows the chat's earlier language unless told: name the language of their last message.
        let chinese = language(of: last.1)?.hasPrefix("Chinese") == true
        if let language = language(of: last.1) {
            instructions += " Their last message is in \(language): reply in \(language)."
            // The rules in the reply's own language too: in Chinese the model otherwise says it saved things (我记住了) and adds what it knows to every reply.
            if chinese { instructions += " 不要说你已经保存、记住或设好了任何东西。" }
        }
        if !memory.isEmpty {
            instructions += chinese ? "\n你知道的关于他们的事（只在和他们问的事有关时才提）：\n\(memory)"
                : "\nWhat you know about them (bring it up only when it matters to what they ask):\n\(memory)"
        }
        let prompt = earlier.isEmpty ? last.1 : "Earlier in this chat:\n\(earlier.joined(separator: "\n"))\n\nThey now say: \(last.1)"
        return Prompt(instructions: instructions, prompt: prompt)
    }

    /// Decision 0082 (12b): a request with an OpenAI-style `response_format` JSON schema (This iPhone's proposals): its system text, its last user text and
    /// the schema, answered with guided generation instead of a chat reply.
    struct Structured { let instructions: String; let prompt: String; let schema: [String: Any] }

    static func structured(from body: Data) -> Structured? {
        guard let request = try? JSONSerialization.jsonObject(with: body) as? [String: Any], let format = request["response_format"] as? [String: Any],
              format["type"] as? String == "json_schema", let schema = (format["json_schema"] as? [String: Any])?["schema"] as? [String: Any],
              let messages = request["messages"] as? [[String: Any]] else { return nil }
        func text(_ message: [String: Any]) -> String {
            if let string = message["content"] as? String { return string }
            return (message["content"] as? [[String: Any]] ?? []).compactMap { $0["text"] as? String }.joined(separator: "\n")
        }
        let system = messages.first { ["system", "developer"].contains($0["role"] as? String) }.map(text) ?? ""
        guard let user = messages.last(where: { $0["role"] as? String == "user" }).map(text), !user.isEmpty else { return nil }
        return Structured(instructions: system, prompt: user, schema: schema)
    }

    #if canImport(FoundationModels)
    /// A JSON schema's subset (objects, strings with or without `enum`, integers, numbers, booleans and arrays) as Foundation Models' schema. An object's
    /// properties come in its `required` order first, so a choice the rest depends on is made first.
    @available(iOS 26.0, macOS 26.0, *)
    static func generationSchema(_ schema: [String: Any], name: String = "Answer") -> DynamicGenerationSchema? {
        switch schema["type"] as? String {
        case "object":
            guard let properties = schema["properties"] as? [String: Any] else { return nil }
            let required = schema["required"] as? [String] ?? []
            let order = required.filter { properties[$0] != nil } + properties.keys.filter { !required.contains($0) }.sorted()
            var list: [DynamicGenerationSchema.Property] = []
            for key in order {
                guard let child = properties[key] as? [String: Any], let value = generationSchema(child, name: "\(name)_\(key)") else { return nil }
                list.append(DynamicGenerationSchema.Property(name: key, description: child["description"] as? String, schema: value, isOptional: !required.contains(key)))
            }
            return DynamicGenerationSchema(name: name, description: schema["description"] as? String, properties: list)
        case "string":
            if let choices = schema["enum"] as? [String], !choices.isEmpty { return DynamicGenerationSchema(name: name, anyOf: choices) }
            return DynamicGenerationSchema(type: String.self)
        case "integer": return DynamicGenerationSchema(type: Int.self)
        case "number": return DynamicGenerationSchema(type: Double.self)
        case "boolean": return DynamicGenerationSchema(type: Bool.self)
        case "array":
            guard let items = schema["items"] as? [String: Any], let item = generationSchema(items, name: "\(name)_item") else { return nil }
            return DynamicGenerationSchema(arrayOf: item)
        default: return nil
        }
    }
    #endif

    /// The language of `text` in English ("Chinese, Simplified"), when it's clear.
    static func language(of text: String) -> String? {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        guard let language = recognizer.dominantLanguage, language != .undetermined else { return nil }
        return Locale(identifier: "en_US").localizedString(forIdentifier: language.rawValue)
    }

    /// A streamed snapshot's new text after what was already sent, and what's sent then; nil when the snapshot adds nothing or doesn't continue it.
    /// Counted in Unicode scalars, not Characters: a part can end inside a character (an emoji before its modifier, a consonant before its vowel sign)
    /// that the next part completes, and a Character comparison would stop the reply there.
    static func piece(of text: String, after sent: String.UnicodeScalarView) -> (String, String.UnicodeScalarView)? {
        let scalars = text.unicodeScalars
        guard scalars.count > sent.count, scalars.starts(with: sent) else { return nil }
        return (String(String.UnicodeScalarView(scalars.dropFirst(sent.count))), scalars)
    }

    /// What went wrong, as an OpenAI-compatible server would answer it: a status and a plain reason.
    static func failure(_ error: Error) -> (Int, String) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *), let error = error as? LanguageModelSession.GenerationError {
            switch error {
            case .exceededContextWindowSize: return (400, "This chat is too long for Apple's on-device model. Start a new chat.")
            case .assetsUnavailable: return (503, "Apple's on-device model isn't ready on this iPhone yet. Try again later.")
            case .guardrailViolation, .refusal: return (400, "Apple's on-device model won't answer this.")
            case .unsupportedLanguageOrLocale: return (400, "Apple's on-device model doesn't support this language yet.")
            case .rateLimited, .concurrentRequests: return (429, "Apple's on-device model is busy. Try again in a moment.")
            default: return (500, "Apple's on-device model couldn't answer.")
            }
        }
        #endif
        return (500, "Apple's on-device model couldn't answer: \(error.localizedDescription)")
    }

    private static func chunk(_ delta: [String: Any], finish: String? = nil) -> String {
        let object: [String: Any] = ["id": "apple-on-device", "object": "chat.completion.chunk", "created": 0, "model": modelID,
                                     "choices": [["index": 0, "delta": delta, "finish_reason": finish.map { $0 as Any } ?? NSNull()]]]
        let json = (try? JSONSerialization.data(withJSONObject: object)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return "data: \(json)\n\n"
    }

    /// Answers a request to the model's address as an OpenAI-compatible server would: `GET …/models`, and `POST …/chat/completions` streamed.
    /// `head` is called once with the status and content type, `data` with each part, `done` at the end (with an error, it stops there).
    static func answer(path: String, body: Data, head: @escaping @Sendable (Int, String) -> Void, data: @escaping @Sendable (String) -> Void,
                       done: @escaping @Sendable (String?) -> Void) -> Task<Void, Never> {
        Task.detached {
            if path.hasSuffix("/models") {
                head(200, "application/json")
                data("{\"data\":[{\"id\":\"\(modelID)\"}]}")
                done(nil)
                return
            }
            guard path.hasSuffix("/chat/completions") else { head(404, "application/json"); data("{\"error\":\"Not found\"}"); done(nil); return }
            guard state == .available else {
                head(503, "application/json"); data("{\"error\":{\"message\":\"Apple's on-device model isn't available on this iPhone.\"}}"); done(nil); return
            }
            if let structured = structured(from: body) {
                #if canImport(FoundationModels)
                if #available(iOS 26.0, macOS 26.0, *), let root = generationSchema(structured.schema), let schema = try? GenerationSchema(root: root, dependencies: []) {
                    do {
                        let response = try await LanguageModelSession(instructions: structured.instructions).respond(to: structured.prompt, schema: schema)
                        let object: [String: Any] = ["id": "apple-on-device", "object": "chat.completion", "created": 0, "model": modelID,
                                                     "choices": [["index": 0, "message": ["role": "assistant", "content": response.content.jsonString], "finish_reason": "stop"]]]
                        head(200, "application/json"); data((try? JSONSerialization.data(withJSONObject: object)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"); done(nil)
                    } catch {
                        let (status, message) = failure(error)
                        Log.workspace.warning("apple model structured failed status=\(status) \(String(reflecting: error), privacy: .public)")
                        let body = (try? JSONSerialization.data(withJSONObject: ["error": ["message": message, "type": "apple_on_device"]])).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                        head(status, "application/json"); data(body); done(nil)
                    }
                    return
                }
                #endif
                head(400, "application/json"); data("{\"error\":{\"message\":\"Apple's on-device model can't answer in this shape.\"}}"); done(nil); return
            }
            guard let prompt = prompt(from: body) else { head(400, "application/json"); data("{\"error\":{\"message\":\"Nothing to answer.\"}}"); done(nil); return }
            #if canImport(FoundationModels)
            if #available(iOS 26.0, macOS 26.0, *) {
                // The head waits for the first words, so a failure before them is an error response the core reads as one (not a lost connection).
                var started = false, sent = String.UnicodeScalarView()
                let session = LanguageModelSession(instructions: prompt.instructions)
                do {
                    for try await snapshot in session.streamResponse(to: prompt.prompt) {
                        if Task.isCancelled { done("cancelled"); return }
                        if !started { started = true; head(200, "text/event-stream"); data(chunk(["role": "assistant", "content": ""])) }
                        guard let (piece, now) = piece(of: snapshot.content, after: sent) else { continue }
                        data(chunk(["content": piece]))
                        sent = now
                    }
                    if !started { head(200, "text/event-stream"); data(chunk(["role": "assistant", "content": ""])) }
                    data(chunk([:], finish: "stop") + "data: [DONE]\n\n")
                    done(nil)
                } catch {
                    let (status, message) = failure(error)
                    Log.workspace.warning("apple model failed status=\(status) \(String(reflecting: error), privacy: .public)")
                    if started { done(message); return }
                    let body = (try? JSONSerialization.data(withJSONObject: ["error": ["message": message, "type": "apple_on_device"]])).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
                    head(status, "application/json"); data(body); done(nil)
                }
                return
            }
            #endif
            head(503, "application/json"); data("{\"error\":{\"message\":\"Apple's on-device model needs iOS 26.\"}}"); done(nil)
        }
    }
}
