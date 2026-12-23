import SwiftUI

struct WorkspaceBrowserViewer: View {
    let client: WorkspaceClient
    let session: WorkspaceSession
    let item: WorkspaceClient.BrowserTask
    let control: Bool
    @State private var selection: (page: WorkspaceClient.BrowserTask, tabs: [WorkspaceClient.BrowserTask])?

    var body: some View {
        let page = selection?.page ?? item
        WorkspaceBrowserPage(client: client, session: session, item: page, control: selection == nil && control,
                             tabs: selection?.tabs ?? []) { next, tabs in
            selection = (next, tabs)
        }
        .id(page.id)
    }
}

private struct WorkspaceBrowserPage: View {
    private typealias Input = WorkspaceClient.BrowserInput
    typealias Tab = WorkspaceClient.BrowserTask
    private let client: WorkspaceClient
    private let session: WorkspaceSession
    private let item: Tab
    private let select: (Tab, [Tab]) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var control: Bool
    @State private var checked: Tab?
    @State private var tabs: [Tab]
    @State private var frame: WorkspaceScreenClient.Frame?
    @State private var zoom: CGFloat = 1
    @State private var keyboard = false
    @State private var address = ""
    @State private var text = ""
    @State private var pending: [Input] = []
    @State private var problem: String?
    @State private var notice: String?
    @State private var retry = 0
    @State private var started: Int?
    @State private var stopping = false
    @ScaledMetric private var headingSize: CGFloat = 17
    @ScaledMetric private var addressSize: CGFloat = 16
    @ScaledMetric(relativeTo: .footnote) private var tabSize: CGFloat = 13
    @FocusState private var typing: Bool

    init(client: WorkspaceClient, session: WorkspaceSession, item: Tab, control: Bool,
         tabs: [Tab], select: @escaping (Tab, [Tab]) -> Void) {
        self.client = client
        self.session = session
        self.item = item
        self.select = select
        _control = State(initialValue: control && !item.readOnly)
        _tabs = State(initialValue: tabs)
    }

    private var current: Bool {
        phase == .active && session.uses(client) && client.matchesAccessHost(session.host) && session.index?.nativeBrowserTasks == true
    }
    private var busy: Bool {
        if let chat = session.chat, chat.summary.id == item.conversationId { return chat.busy }
        return session.index?.chats.first { $0.id == item.conversationId }?.busy == true
    }
    private var canInput: Bool { current && checked != nil && frame != nil && control && problem == nil }
    private let surface = Color(white: 0.18)

    var body: some View {
        VStack(spacing: 0) {
            header
            if problem == nil {
                if control { navigation }
                if tabs.count > 1 { tabStrip }
                if !control, checked != nil { banner }
            }
            if let notice {
                Text(verbatim: notice).font(.callout).lineLimit(3).padding(8)
                    .accessibilityIdentifier("workspace.browser-notice")
            }
            GeometryReader { proxy in
                let width = Int(proxy.size.width.rounded()), height = Int(proxy.size.height.rounded())
                stage
                    .task(id: "\(current)-\(width)-\(height)-\(retry)-\(checked != nil)") {
                        await watch(width: width, height: height)
                    }
            }
            if control && keyboard { keys }
            if busy, let started {
                Button(String(localized: "Stop task")) { stop(started) }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).padding(12)
                    .disabled(stopping).accessibilityIdentifier("workspace.browser-stop")
            }
        }
        .foregroundStyle(.white).background(Color.black.ignoresSafeArea())
        .preferredColorScheme(.dark)
        .task(id: pending.isEmpty) { await sendPending() }
        .task(id: "\(current)-\(busy)-\(session.browserRevision)-\(retry)") { await refresh() }
        .onChange(of: current) { _, available in if !available { release() } }
        .onDisappear { release() }
        .accessibilityAction(.escape) { dismiss() }
    }

    private var tabStrip: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(tabs) { tab in
                        let active = tab.id == item.id
                        let title = tab.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !tab.site.isEmpty ? tab.site : tab.name
                        let shape = Capsule(style: .circular)
                        Button {
                            guard current, !active, !stopping, tabs.contains(tab) else { return }
                            select(tab, tabs)
                            release()
                        } label: {
                            Text(verbatim: title).font(.system(size: tabSize, weight: .medium)).lineLimit(1)
                                .padding(.horizontal, 13).frame(minWidth: 44, maxWidth: 220, minHeight: 44)
                                .foregroundStyle(active ? Color.white : Color(white: 0.78))
                                .background(active ? surface : .clear, in: shape)
                                .overlay { shape.strokeBorder(active ? .white : Color(white: 0.5), lineWidth: 1) }
                                .clipShape(shape).contentShape(shape)
                        }
                        .buttonStyle(WorkspacePress())
                        .help(title).accessibilityValue(tab.readOnly ? String(localized: "Read only") : "")
                        .accessibilityAddTraits(active ? .isSelected : [])
                        .accessibilityIdentifier("workspace.browser-tab.\(tab.key)")
                        .id(tab.id)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
            }
            .scrollIndicators(.hidden)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .onAppear { reader.scrollTo(item.id, anchor: .center) }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            icon("xmark", String(localized: "Close"), "dismiss", round: true) { dismiss() }
                .keyboardShortcut(.cancelAction)
            VStack(spacing: 2) {
                Text(control ? String(localized: "Browser control", defaultValue: "You're in control") : String(localized: "Browser"))
                    .font(.system(size: headingSize, weight: .medium))
                if !control, let site = checked?.site {
                    let state = busy ? String(localized: "Working…") : String(localized: "Completed")
                    Text(verbatim: site.isEmpty ? state : "\(state) · \(site)").font(.subheadline).foregroundStyle(Color(white: 0.68))
                }
            }
            .frame(maxWidth: .infinity).lineLimit(1)
            icon("checkmark", String(localized: "Done"), "done", round: true) { dismiss() }
                .opacity(control ? 1 : 0).disabled(!control).accessibilityHidden(!control)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var banner: some View {
        HStack(spacing: 12) {
            AgentPortrait(image: session.portrait, size: 44)
            let name = session.index?.agentName ?? ""
            if item.readOnly {
                Text(String(localized: "Read only")).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("workspace.browser-read-only")
            } else {
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 12))
                layout {
                    Text(busy ? String(localized: "\(name) is working") : String(localized: "\(name) finished"))
                        .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        guard current, frame != nil else { return }
                        control = true
                    } label: {
                        Text(String(localized: "Take over")).fontWeight(.medium)
                            .padding(.horizontal, 18).frame(minHeight: 44)
                            .foregroundStyle(.black).background(Color(red: 24 / 255, green: 147 / 255, blue: 1), in: Capsule())
                    }
                    .buttonStyle(WorkspacePress()).disabled(frame == nil).accessibilityIdentifier("workspace.browser-take-over")
                }
            }
        }
        .font(.system(size: headingSize))
        .padding(8).background(Color(white: 0.16), in: RoundedRectangle(cornerRadius: 30))
        .padding(.horizontal, 12).padding(.top, 12).background(.white)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var navigation: some View {
        HStack(spacing: 2) {
            icon("chevron.left", String(localized: "Back"), "back") { enqueue(Input(type: .back)) }
            icon("chevron.right", String(localized: "Forward"), "forward") { enqueue(Input(type: .forward)) }
            let prompt = String(localized: "Search or enter address")
            ZStack(alignment: .leading) {
                if address.isEmpty {
                    ViewThatFits(in: .horizontal) {
                        Text(prompt).fixedSize()
                        Text(String(localized: "Search or URL")).fixedSize()
                        Text(String(localized: "Search")).lineLimit(1).minimumScaleFactor(0.75)
                    }
                    .foregroundStyle(Color(white: 0.76)).allowsHitTesting(false).accessibilityHidden(true)
                }
                TextField("", text: $address)
                    .textFieldStyle(.plain).autocorrectionDisabled().submitLabel(.go)
                    #if os(iOS)
                    .keyboardType(.webSearch).textInputAutocapitalization(.never)
                    #endif
                    .onSubmit { navigate() }
                    .frame(minHeight: 44).contentShape(Rectangle())
                    .accessibilityLabel(prompt).accessibilityIdentifier("workspace.browser-address")
            }
            .font(.system(size: addressSize)).padding(.horizontal, 12).frame(minHeight: 44).background(surface, in: Capsule())
            icon("arrow.clockwise", String(localized: "Reload"), "reload") { enqueue(Input(type: .reload)) }
            icon("keyboard", String(localized: "Keyboard"), "keyboard") { keyboard.toggle(); typing = keyboard }
                .accessibilityAddTraits(keyboard ? .isSelected : [])
        }
        .padding(.horizontal, 8).padding(.bottom, 12)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private var keys: some View {
        HStack(spacing: 8) {
            let prompt = String(localized: "Type here")
            TextField(prompt, text: $text, prompt: Text(prompt).foregroundColor(Color(white: 0.76)))
                .focused($typing).textFieldStyle(.plain).autocorrectionDisabled().submitLabel(.send)
                .onSubmit { insert() }.padding(.horizontal, 16).frame(minHeight: 44)
                .background(surface, in: Capsule()).accessibilityIdentifier("workspace.browser-text")
            icon("arrow.up", String(localized: "Send"), "insert") { insert() }.disabled(!canInput || text.isEmpty)
            icon("return", String(localized: "Return"), "return") { enqueue(Input(type: .key, key: "Enter")) }
            icon("delete.left", String(localized: "Delete"), "delete") { enqueue(Input(type: .key, key: "Backspace")) }
        }
        .padding(8)
    }

    private func icon(_ symbol: String, _ label: String, _ key: String, round: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 19, weight: .medium))
                .frame(width: round ? 48 : 44, height: round ? 48 : 44)
                .background(round ? surface : Color.clear, in: Circle()).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(label).help(label)
        .disabled(!round && key != "keyboard" && !canInput)
        .accessibilityIdentifier("workspace.browser-\(key)")
    }

    @ViewBuilder private var stage: some View {
        if let problem {
            VStack(spacing: 16) {
                Text(verbatim: problem).multilineTextAlignment(.center)
                Button(String(localized: "Try Again")) { self.problem = nil; retry += 1 }
                    .buttonStyle(PillButtonStyle(kind: .secondary)).accessibilityIdentifier("workspace.browser-retry")
            }
            .padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if current, let frame {
            ScreenSurface(frame: frame, input: canInput, mode: .touch, zoom: $zoom, send: pointer,
                          mark: nil, clearMark: {}, unavailable: {}, browser: true)
        } else {
            ProgressView(String(localized: "Checking…")).tint(.white)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier("workspace.browser-checking")
        }
    }

    private func watch(width: Int, height: Int) async {
        frame = nil
        pending.removeAll()
        guard current, checked != nil, width > 0, height > 0, problem == nil else { return }
        #if os(iOS)
        let mobile = true
        #else
        let mobile = false
        #endif
        do {
            try await client.watchBrowser(item, width: width, height: height, mobile: mobile) { update in
                guard !Task.isCancelled, current, checked != nil, problem == nil else { return false }
                frame = update
                return true
            }
        } catch {
            guard current, !Task.isCancelled else { return }
            release()
            problem = String(localized: "Couldn’t show this browser. Check that it’s still open.")
            session.accessFailed(error, from: client)
        }
    }

    private func refresh() async {
        guard current, problem == nil else { return }
        do {
            let (page, related) = try await client.browserPage(item, includingTabs: true)
            let start = busy ? try await client.chat(item.conversationId).runStartedAt : nil
            guard current, !Task.isCancelled else { return }
            checked = page
            tabs = related
            started = start
        } catch {
            guard current, !Task.isCancelled else { return }
            release()
            problem = WorkspaceClient.Issue.browserChanged.localizedDescription
            session.accessFailed(error, from: client)
        }
    }

    private func stop(_ start: Int) {
        guard current, started == start, busy, !stopping else { return }
        stopping = true
        Task {
            defer { stopping = false }
            do { try await client.stop(item.conversationId, started: start) }
            catch { if current { notice = error.localizedDescription; session.accessFailed(error, from: client) } }
        }
    }

    private func navigate() {
        let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        var destination: URLComponents?
        if value.contains("://") { destination = URLComponents(string: value) }
        else if value.range(of: #"^[\w-]+(\.[\w-]+)+(/|$)"#, options: .regularExpression) != nil {
            destination = URLComponents(string: "https://" + value)
        } else {
            destination = URLComponents(string: "https://duckduckgo.com/")
            destination?.queryItems = [URLQueryItem(name: "q", value: value)]
        }
        guard let destination, ["https", "http"].contains(destination.scheme?.lowercased() ?? ""),
              destination.user == nil, destination.password == nil, destination.host?.isEmpty == false,
              let url = destination.string, url.utf16.count <= 2048 else {
            notice = String(localized: "Check the address or search terms.")
            return
        }
        enqueue(Input(type: .navigate, url: url))
    }

    private func insert() {
        guard canInput, !text.isEmpty else { return }
        guard text.utf16.count <= 4000 else { notice = String(localized: "Type up to 4,000 characters at a time."); return }
        enqueue(Input(type: .text, text: text))
        text = ""
    }

    private func pointer(_ motion: WorkspaceScreenClient.Input) {
        switch motion {
        case let .tap(x, y, _): enqueue(Input(type: .tap, x: x, y: y))
        case let .secondClick(point, _): enqueue(Input(type: .tap, x: point.x, y: point.y))
        case let .scroll(point, dx, dy, _): enqueue(Input(type: .scroll, x: point.x, y: point.y, deltaX: dx, deltaY: dy))
        case let .gesture(from, to, duration, _):
            var events = [Input.Touch(kind: "start", at: 0, points: [.init(x: from.x, y: from.y)])]
            if let to { events.append(.init(kind: "move", at: duration, points: [.init(x: to.x, y: to.y)])) }
            events.append(.init(kind: "end", at: duration, points: []))
            enqueue(Input(type: .touch, events: events, sentAt: duration))
        case .move, .key, .text, .modifiers: break
        }
    }

    private func enqueue(_ input: Input) {
        guard canInput else { return }
        if input.type == .scroll, let last = pending.last, last.type == .scroll, pending.count > 1 {
            pending[pending.count - 1] = Input(type: .scroll, x: input.x, y: input.y,
                                               deltaX: (last.deltaX ?? 0) + (input.deltaX ?? 0),
                                               deltaY: (last.deltaY ?? 0) + (input.deltaY ?? 0))
            return
        }
        guard pending.count < 64 else {
            release()
            problem = WorkspaceClient.Issue.browserUnconfirmed.localizedDescription
            return
        }
        notice = nil
        pending.append(input)
    }

    private func sendPending() async {
        do {
            while canInput, !Task.isCancelled, let input = pending.first {
                try await client.browserInput(input, in: item)
                guard canInput, !Task.isCancelled, !pending.isEmpty else { return }
                pending.removeFirst()
            }
        } catch {
            guard current, !Task.isCancelled else { return }
            pending.removeAll()
            notice = WorkspaceClient.Issue.browserUnconfirmed.localizedDescription
            session.accessFailed(error, from: client)
        }
    }

    private func release() {
        control = false
        keyboard = false
        typing = false
        address = ""
        text = ""
        checked = nil
        tabs = []
        pending.removeAll()
        frame = nil
        started = nil
    }
}
