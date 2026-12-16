// Decision 0082: starting on This iPhone. The first screen's two choices, the model sheet and the "Set up a computer" guide.
import SwiftUI

/// The first screen with This iPhone: Start on this iPhone, or Connect to your computer. Nothing contacts a computer or a model service, and nothing reads
/// the clipboard, before a choice.
struct PhoneWelcomeView: View {
    @Environment(AppModel.self) private var model
    @State private var guide = false

    var body: some View {
        VStack(spacing: 0) {
            Image("Mark")
                .resizable()
                .frame(width: 84, height: 84)
                .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
                .accessibilityHidden(true)
            Text(verbatim: "OpenOx")
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.text)
                .padding(.top, 20)
            Text(String(localized: "Your own agent. Start on this iPhone, or keep it running on your computer."))
                .font(.body)
                .foregroundStyle(Theme.secondaryText)
                .multilineTextAlignment(.center)
                .padding(.top, 6)
            VStack(spacing: 12) {
                // Decision 0083 (part 2): This iPhone put away (the computer it joined was removed from the app): Use it again, Export or Delete, in Hosts.
                if model.store.thisIPhone?.putAway != nil {
                    choice(symbol: "iphone", title: String(localized: "OpenOx on this iPhone"),
                           detail: String(localized: "Put away when it joined a computer. Use it again, export it or delete it."), id: "welcome.put-away") { model.sheet = .hosts }
                } else {
                    choice(symbol: "iphone", title: String(localized: "Start on this iPhone"), detail: String(localized: "Chat right away. Works while the app is open."),
                           id: "welcome.phone") { model.sheet = .phoneModel }
                }
                choice(symbol: "desktopcomputer", title: String(localized: "Connect to your computer"),
                       detail: String(localized: "Keeps working while you're away, as long as your computer is awake."), id: "welcome.computer") { model.sheet = .add(.scan) }
            }
            .padding(.top, 32)
            Button(String(localized: "No computer set up yet? See how")) { guide = true }
                .buttonStyle(.plain)
                .font(.callout.weight(.medium))
                .foregroundStyle(Theme.accent)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                .padding(.top, 16)
                .accessibilityIdentifier("welcome.guide")
        }
        .frame(maxWidth: 380)
        .padding(.horizontal, Theme.edge)
        .padding(.vertical, 48)
        .sheet(isPresented: $guide) { SetUpComputerView { guide = false; model.sheet = .add(.scan) } }
    }

    private func choice(symbol: String, title: String, detail: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: symbol).font(.title2).foregroundStyle(Theme.accent).frame(width: 32)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.headline).foregroundStyle(Theme.text)
                    Text(detail).font(.subheadline).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.secondaryText)
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.surface))
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

/// "Choose a model for this iPhone": Apple's on-device model where it's available, or the person's own key, which is checked before Start.
struct PhoneModelView: View {
    struct Provider: Identifiable, Hashable { let id: String; let name: String; let check: String }
    /// Providers the core already supports, each with a call that costs nothing to check a key.
    static let providers = [
        Provider(id: "anthropic", name: "Anthropic", check: "https://api.anthropic.com/v1/models"),
        Provider(id: "openai", name: "OpenAI", check: "https://api.openai.com/v1/models"),
        Provider(id: "google", name: "Google Gemini", check: "https://generativelanguage.googleapis.com/v1beta/models"),
        Provider(id: "openrouter", name: "OpenRouter", check: "https://openrouter.ai/api/v1/key"),
        Provider(id: "deepseek", name: "DeepSeek", check: "https://api.deepseek.com/models"),
    ]
    enum Choice: Equatable { case apple, key, test }
    enum Check: Equatable { case none, checking, ok, failed(String) }
    struct Option: Decodable, Identifiable, Hashable {
        let id: String
        let name: String
        let levels: [String]
    }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var choice: Choice?
    @State private var provider = providers[0]
    @State private var key = ""
    @State private var check = Check.none
    @State private var catalog: [String: [Option]] = [:]
    @State private var configured = Set<String>()
    @State private var selected: Option?
    @State private var level = "off"
    @State private var search = ""
    @State private var current: (provider: String, model: String, level: String)?
    @State private var apple = AppleModel.state
    @State private var starting = false
    @State private var failure: String?
    /// Opened again later (Settings › Models › Change): the model this iPhone uses now is ticked, and the button saves.
    @State private var changing = false
    /// Decision 0085: opened from a computer's page for its away chat (the computer's id): the choice is the away chat's, and This iPhone isn't started.
    let away: UUID?

    init(away: UUID? = nil) { self.away = away }

    private var exact: Bool { away == nil && PhoneCore.modelChoice }
    private var savedKey: Bool { exact && configured.contains(provider.id) }
    private var models: [Option] { catalog[provider.id] ?? [] }

    private func selectProvider() {
        key = ""
        check = .none
        search = ""
        if let current, current.provider == provider.id {
            selected = models.first { $0.id == current.model && (current.level == "off" || $0.levels.contains(current.level)) }
            level = selected == nil ? "off" : current.level
        } else {
            selected = models.first
            level = "off"
        }
    }

    private func levelName(_ value: String) -> String {
        switch value {
        case "off": selected?.levels.contains("off") == true ? String(localized: "Off") : String(localized: "Default")
        case "minimal": String(localized: "Minimal")
        case "low": String(localized: "Low")
        case "medium": String(localized: "Medium")
        case "high": String(localized: "High")
        case "xhigh": String(localized: "Extra high")
        case "max": String(localized: "Max")
        default: value
        }
    }

    @ViewBuilder private var modelRows: some View {
        NavigationLink {
            List(models.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.id.localizedCaseInsensitiveContains(search) }) { option in
                Button {
                    if option != selected { level = "off" }
                    selected = option
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: option.name).foregroundStyle(Theme.text)
                            if option.name != option.id { Text(verbatim: option.id).font(.footnote).foregroundStyle(Theme.secondaryText) }
                        }
                        Spacer()
                        if selected == option { Image(systemName: "checkmark") }
                    }
                }
                .accessibilityAddTraits(selected == option ? .isSelected : [])
                .accessibilityIdentifier("phone-model.option.\(option.id)")
            }
            .navigationTitle(String(localized: "Model"))
            .searchable(text: $search, prompt: String(localized: "Search models"))
        } label: {
            LabeledContent(String(localized: "Model"), value: selected?.name ?? String(localized: "Choose a model"))
        }
        .accessibilityIdentifier("phone-model.model")
        if let selected, selected.levels.contains(where: { $0 != "off" }) {
            Picker(String(localized: "Reasoning"), selection: $level) {
                ForEach(["off"] + selected.levels.filter { $0 != "off" }, id: \.self) { value in
                    Text(levelName(value)).tag(value)
                }
            }
            .accessibilityIdentifier("phone-model.reasoning")
        }
        if selected == nil { Text(String(localized: "This model isn’t available. Choose another.")).foregroundStyle(.red) }
    }

    /// A test build's stand-in provider (`-OXPhoneTestProvider <base URL>`), never in a release build.
    private var testProvider: String? {
        #if DEBUG
        UserDefaults.standard.string(forKey: "OXPhoneTestProvider")
        #else
        nil
        #endif
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    appleRow
                } header: {
                    // The title in the sheet, not the bar: Cancel and Start leave the bar too little room for it.
                    Text(String(localized: "Choose a model for this iPhone"))
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Theme.text)
                        .textCase(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 10)
                        .accessibilityAddTraits(.isHeader)
                } footer: {
                    // Only when this iPhone can't run it at all: turned off or still downloading, the row says what to do.
                    if apple == .notEligible, testProvider == nil {
                        // Decision 0085: for the away chat, a computer is already connected.
                        Text(away == nil ? String(localized: "This iPhone can't run Apple's model. Add a key, or connect to your computer.")
                             : String(localized: "This iPhone can't run Apple's model. Add a key."))
                    }
                }
                Section {
                    keyRow
                    if choice == .key {
                        Picker(String(localized: "Provider"), selection: $provider) { ForEach(Self.providers) { Text($0.name).tag($0) } }
                            .accessibilityIdentifier("phone-model.provider")
                            .onChange(of: provider) { if exact { selectProvider() } else { check = .none } }
                        if exact { modelRows }
                        if savedKey {
                            Label(String(localized: "Uses the key saved on this iPhone."), systemImage: "key").foregroundStyle(Theme.secondaryText)
                        } else {
                            SecureField(String(localized: "API key"), text: $key)
                                .textContentType(.password)
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                                .accessibilityIdentifier("phone-model.key")
                                .onChange(of: key) { check = .none }
                            Button(String(localized: "Check")) { Task { await checkKey() } }
                                .disabled(key.trimmingCharacters(in: .whitespaces).isEmpty || check == .checking)
                                .accessibilityIdentifier("phone-model.check")
                            switch check {
                            case .checking: ProgressView()
                            case .ok: Label(String(localized: "The key works."), systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                            case .failed(let reason): Text(reason).foregroundStyle(.red).font(.footnote)
                            case .none: EmptyView()
                            }
                        }
                    }
                    if let testProvider {
                        Button { choice = .test } label: { Text(verbatim: "Test provider (\(testProvider))\(choice == .test ? " ✓" : "")") }
                            .accessibilityIdentifier("phone-model.test")
                    }
                } footer: {
                    if away == nil { Text(String(localized: "You can change this later in Settings › Models.")) }
                }
                if let failure { Section { Text(failure).foregroundStyle(.red) } }
            }
            .disabled(starting)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(String(localized: "Cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(changing || away != nil ? String(localized: "Save") : String(localized: "Start")) { Task { await start() } }
                        .disabled(!ready || starting)
                        .accessibilityIdentifier("phone-model.start")
                }
            }
        }
        .onAppear { apple = AppleModel.state }
        .task { await loadCurrent() }
    }

    private func loadCurrent() async {
        if away != nil {
            switch AwayModel.away {
            case .apple: choice = .apple
            case .key(let id, _): if let known = Self.providers.first(where: { $0.id == id }) { choice = .key; provider = known }
            case .test: if testProvider != nil { choice = .test }
            case nil: break
            }
            return
        }
        if exact {
            do {
                guard let url = PhoneCore.resources?.appending(path: "phone-models.json") else { throw PhoneCoreError.missing }
                catalog = try JSONDecoder().decode([String: [Option]].self, from: Data(contentsOf: url))
                selectProvider()
            } catch {
                failure = error.localizedDescription
                return
            }
        }
        guard PhoneCore.shared.isOpen else { return }
        let settings: [String: Any]
        do {
            let (status, data) = try await PhoneCore.shared.request("GET", "/api/settings")
            guard status == 200, let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PhoneCoreError.failed("HTTP \(status)") }
            settings = value
        } catch {
            if exact { catalog = [:]; selected = nil; failure = error.localizedDescription }
            return
        }
        let providers = settings["providers"] as? [[String: Any]] ?? []
        if exact { configured = Set(providers.compactMap { $0["configured"] as? Bool == true ? $0["id"] as? String : nil }) }
        guard let chosen = settings["defaultModel"] as? [String: Any], let providerID = chosen["provider"] as? String else { return }
        changing = true
        if providerID == "custom", providers.first(where: { $0["id"] as? String == "custom" })?["baseUrl"] as? String == AppleModel.baseURL { choice = .apple }
        else if let known = Self.providers.first(where: { $0.id == providerID }) {
            choice = .key
            provider = known
            if exact {
                current = (providerID, chosen["modelId"] as? String ?? "", chosen["thinkingLevel"] as? String ?? "off")
                selectProvider()
            }
        }
    }

    private var ready: Bool {
        switch choice {
        case .apple: apple == .available
        case .key: (savedKey || check == .ok) && (!exact || selected != nil)
        case .test: true
        case nil: false
        }
    }

    @ViewBuilder private var appleRow: some View {
        Button {
            switch apple {
            case .available: choice = .apple
            case .appleIntelligenceOff: if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            case .notReady: apple = AppleModel.state
            case .notEligible: break
            }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: choice == .apple ? "checkmark.circle.fill" : "circle").foregroundStyle(choice == .apple ? Theme.accent : Theme.secondaryText)
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(String(localized: "Apple's on-device model")).foregroundStyle(Theme.text)
                        if apple == .available { Text(String(localized: "Recommended")).font(.caption.weight(.semibold)).foregroundStyle(Theme.accent) }
                    }
                    Text(appleDetail).font(.footnote).foregroundStyle(Theme.secondaryText)
                }
            }
        }
        .disabled(apple == .notEligible)
        .accessibilityIdentifier("phone-model.apple")
    }

    private var appleDetail: String {
        switch apple {
        case .available: String(localized: "Private and free, and works offline. Best for short chats.")
        case .appleIntelligenceOff: String(localized: "Turn on Apple Intelligence in Settings to use it.")
        case .notReady: String(localized: "Still downloading. Try again later.")
        case .notEligible: String(localized: "Not available on this iPhone.")
        }
    }

    private var keyRow: some View {
        Button { choice = .key } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: choice == .key ? "checkmark.circle.fill" : "circle").foregroundStyle(choice == .key ? Theme.accent : Theme.secondaryText)
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(localized: "Your own API key")).foregroundStyle(Theme.text)
                    Text(String(localized: "Longer, stronger answers. The key stays in this iPhone's Keychain; your messages go to that provider."))
                        .font(.footnote).foregroundStyle(Theme.secondaryText)
                }
            }
        }
        .accessibilityIdentifier("phone-model.own-key")
    }

    /// A call that costs nothing (listing models, or the key's own record), straight from the app; the key goes nowhere else until Start.
    private func checkKey() async {
        check = .checking
        let checkedProvider = provider, checkedInput = key
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        var request = URLRequest(url: URL(string: provider.check)!, timeoutInterval: 15)
        switch provider.id {
        case "anthropic": request.setValue(trimmed, forHTTPHeaderField: "x-api-key"); request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        case "google": request.setValue(trimmed, forHTTPHeaderField: "x-goog-api-key")
        default: request.setValue("Bearer \(trimmed)", forHTTPHeaderField: "Authorization")
        }
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            guard provider == checkedProvider, key == checkedInput else { return }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            check = (200..<300).contains(status) ? .ok
                : .failed(status == 401 || status == 403 ? String(localized: "\(provider.name) didn't accept this key.") : String(localized: "\(provider.name) answered \(status). Try again."))
        } catch {
            guard provider == checkedProvider, key == checkedInput else { return }
            check = .failed(error.localizedDescription)
        }
    }

    /// Opens the core, gives it the model, and opens This iPhone's workspace, where the page's own first-run sheet names the agent.
    private func start() async {
        guard ready, !starting else { return }
        starting = true
        failure = nil
        defer { starting = false }
        // Decision 0085: for the away chat, the choice is kept by the app (a key in the Keychain item the cores read), and each away space gets it when it opens.
        if away != nil {
            switch choice {
            case .apple: AwayModel.away = .apple
            case .key:
                AwayModel.saveKey(provider.id, key.trimmingCharacters(in: .whitespacesAndNewlines))
                AwayModel.away = .key(provider: provider.id, model: nil)
            case .test: if let testProvider { AwayModel.away = .test(base: testProvider) }
            case nil: return
            }
            AwayCenter.shared.modelChanged()
            dismiss()
            return
        }
        do {
            if choice == .apple {
                // No tools: the core runs its turns as plain chat (the model can't call them reliably, decision 0082).
                _ = try await put("/api/settings/providers/custom", ["name": String(localized: "Apple's on-device model"), "baseUrl": AppleModel.baseURL,
                                                                     "models": [AppleModel.modelID], "tools": false])
                _ = try await put("/api/settings/default-model", ["provider": "custom", "modelId": AppleModel.modelID])
                if AwayCenter.enabled { AwayModel.thisIPhone = .apple }
            } else if choice == .test, let testProvider {
                _ = try await put("/api/settings/providers/custom", ["name": "Test provider", "baseUrl": testProvider, "models": ["fixture-model"]])
                _ = try await put("/api/settings/default-model", ["provider": "custom", "modelId": "fixture-model"])
                if AwayCenter.enabled { AwayModel.thisIPhone = .test(base: testProvider) }
                #if DEBUG
                // A test build's stand-in key for a built-in provider (`-OXPhoneTestKey openai=sk-…`), so a journey has a key to copy (decision 0083).
                if let pair = UserDefaults.standard.string(forKey: "OXPhoneTestKey")?.split(separator: "=", maxSplits: 1), pair.count == 2 {
                    _ = try await put("/api/settings/providers/\(pair[0])/key", ["key": String(pair[1])])
                }
                #endif
            } else if exact {
                guard let selected, models.contains(selected), level == "off" || selected.levels.contains(level) else {
                    throw PhoneCoreError.failed(String(localized: "This model isn’t available. Choose another."))
                }
                if !savedKey {
                    _ = try await put("/api/settings/providers/\(provider.id)/key", ["key": key.trimmingCharacters(in: .whitespacesAndNewlines)])
                    configured.insert(provider.id)
                    key = ""
                }
                _ = try await put("/api/settings/default-model", ["provider": provider.id, "modelId": selected.id, "thinkingLevel": level])
                if AwayCenter.enabled { AwayModel.thisIPhone = .key(provider: provider.id, model: selected.id) }
            } else {
                let settings = try await put("/api/settings/providers/\(provider.id)/key", ["key": key.trimmingCharacters(in: .whitespacesAndNewlines)])
                let catalog = settings["providers"] as? [[String: Any]] ?? []
                let models = catalog.first { $0["id"] as? String == provider.id }?["models"] as? [[String: Any]] ?? []
                guard let modelID = models.first?["id"] as? String else { throw PhoneCoreError.failed(String(localized: "\(provider.name) has no models here.")) }
                _ = try await put("/api/settings/default-model", ["provider": provider.id, "modelId": modelID])
                if AwayCenter.enabled { AwayModel.thisIPhone = .key(provider: provider.id, model: modelID) }
            }
            let record = model.store.upsert(origin: PhoneCore.origin, name: String(localized: "This iPhone"), kind: .thisIPhone)
            model.store.select(record.id)
            dismiss()
        } catch {
            failure = error.localizedDescription
        }
    }

    private func put(_ path: String, _ json: [String: Any]) async throws -> [String: Any] {
        let (status, data) = try await PhoneCore.shared.request("PUT", path, json: json)
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (200..<300).contains(status) else { throw PhoneCoreError.failed(body["error"] as? String ?? "HTTP \(status)") }
        return body
    }
}

/// "Set up a computer": what a computer adds, and how to connect one.
struct SetUpComputerView: View {
    let scan: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(String(localized: "OpenOx is running on this iPhone. It works while the app is open."))
                }
                Section(String(localized: "What a computer adds")) {
                    Label(String(localized: "Keeps working while you're away"), systemImage: "moon.zzz")
                    Label(String(localized: "Runs scheduled work and reminders on time"), systemImage: "clock")
                    Label(String(localized: "Does tasks on websites and on your computer"), systemImage: "safari")
                    Label(String(localized: "Works from all your devices"), systemImage: "laptopcomputer.and.iphone")
                }
                Section {
                    Label(String(localized: "Get OpenOx on your computer"), systemImage: "1.circle")
                    Label(String(localized: "Open it and choose Keep OpenOx running"), systemImage: "2.circle")
                    Label(String(localized: "Scan its code with this iPhone"), systemImage: "3.circle")
                } footer: {
                    Text(String(localized: "The Mac app can't be downloaded publicly yet."))
                }
                Section {
                    Button(String(localized: "Scan the code")) { scan() }.accessibilityIdentifier("setup.scan")
                    Button(String(localized: "I'll do it later")) { dismiss() }.accessibilityIdentifier("setup.later")
                }
            }
            .navigationTitle(String(localized: "Set up a computer"))
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}
