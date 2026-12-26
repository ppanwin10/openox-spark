import SwiftUI

#if os(iOS)
struct WorkspaceChatScreenButton: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    var compact = false
    @Environment(\.scenePhase) private var phase
    @State private var status: WorkspaceScreenClient.Status?
    @State private var watching = false

    var body: some View {
        Group {
            if compact {
                if status?.local == false {
                    Button(action: open) {
                        TabGlyph(key: "computer")
                            .stroke(style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
                            .frame(width: 20, height: 20)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                            .background { ChatHeaderSurface(shape: Circle()) }
                    }
                    .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Control the computer"))
                    .accessibilityIdentifier("workspace.chat-computer")
                } else {
                    Color.clear.frame(width: 44, height: 44).allowsHitTesting(false).accessibilityHidden(true)
                }
            } else {
                WorkspaceAction(title: ui("Computer"), icon: "desktopcomputer", id: "chat-computer", action: open)
            }
        }
        .overlay(alignment: .topTrailing) {
            if status?.agent?.state == "working" {
                Circle().fill(Theme.accent).frame(width: 7, height: 7).padding(9).allowsHitTesting(false)
            }
        }
        .accessibilityValue(status?.agent?.state == "working" ? ui("Agent is using this computer") : "")
        .task(id: "\(session.computerRevision):\(phase == .active):\(watching)") {
            guard phase == .active, !watching, session.uses(client) else { return }
            do {
                let current = try await client.screen.status()
                if !Task.isCancelled, session.uses(client) { status = current }
            } catch {
                if !Task.isCancelled { status = nil }
            }
        }
        .workspaceScreen(isPresented: $watching, client: client, session: session)
    }

    private func open() {
        if session.uses(client), status?.canWatch == true { watching = true }
        else { session.navigate("computer") }
    }
}
#endif

struct WorkspaceComputerView: View {
    @Environment(\.workspaceStrings) private var ui
    let client: WorkspaceClient
    let session: WorkspaceSession
    @State private var status: WorkspaceScreenClient.Status?
    @State private var problem: String?
    @State private var watching = false
    @State private var reload = 0
    @Environment(\.scenePhase) private var phase

    var body: some View {
        Form {
            Section(session.host.name) {
                if let status {
                    if status.canWatch && session.host.kind == .remote {
                        Button { watching = true } label: {
                            Label(ui("Watch screen"), systemImage: "display").frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("workspace.screen-watch")
                    }
                    LabeledContent(ui("Remote control"), value: status.enabled ? ui("On") : ui("Off"))
                    LabeledContent(ui("Screen sharing"), value: status.bridge && status.screen ? ui("Available") : ui("Not available"))
                    LabeledContent(ui("Keyboard and pointer"), value: status.bridge && status.accessibility ? ui("Available") : ui("Not available"))
                    if status.local {
                        Text(ui("Watch and control this Mac from a paired device."))
                    } else if status.sessions.contains(where: \.you) {
                        Text(ui("Close the current viewer on this device first."))
                    } else if status.boundViewer != true {
                        Text(ui("Use the full workspace to view this computer."))
                    } else if status.locked && status.unlock != true {
                        Text(ui("Screen sharing is paused while this Mac is locked."))
                    }
                } else if let problem { Text(verbatim: problem).textSelection(.enabled) }
                else { ProgressView() }
            }
            Section {
                Button(ui("Refresh")) { reload += 1 }.accessibilityIdentifier("workspace.screen-refresh")
                Button(ui("Open full workspace")) { session.openFull("computer") }
                    .accessibilityIdentifier("workspace.screen-full")
            }
        }
        .formStyle(.grouped)
        .task(id: "\(reload):\(session.computerRevision):\(phase == .active):\(watching)") {
            guard phase == .active, !watching, session.uses(client) else { return }
            status = nil
            problem = nil
            do {
                let state = try await client.screen.status()
                guard !Task.isCancelled, session.uses(client) else { return }
                status = state
            } catch { if !Task.isCancelled { problem = ui.error(error) } }
        }
        .workspaceScreen(isPresented: $watching, client: client, session: session)
    }
}

extension View {
    func workspaceScreen(isPresented: Binding<Bool>, client: WorkspaceClient, session: WorkspaceSession) -> some View {
        #if os(iOS)
        fullScreenCover(isPresented: isPresented) {
            WorkspaceScreenViewer(client: client, session: session)
                .statusBarHidden().persistentSystemOverlays(.hidden)
                .onAppear { AppModel.shared.nativeViewer = true }
                .onDisappear { AppModel.shared.nativeViewer = false }
        }
        #else
        sheet(isPresented: isPresented) {
            WorkspaceScreenViewer(client: client, session: session).frame(width: 900, height: 600)
        }
        #endif
    }
}

@Observable
private final class ScreenWatch {
    private var ui: WorkspaceStrings { session.ui }
    typealias Input = WorkspaceScreenClient.Input
    enum State { case watching, dismissed, ended }
    let client: WorkspaceClient
    let session: WorkspaceSession
    private(set) var status: WorkspaceScreenClient.Status?
    private(set) var frame: WorkspaceScreenClient.Frame? {
        didSet {
            if (frame != nil) != hasPicture { hasPicture = frame != nil }
            if frame?.stamp != stamp {
                stamp = frame?.stamp
                clearMark()
            }
        }
    }
    private var stamp: String?
    private(set) var mark: WorkspaceScreenClient.Mark?
    private var guideRevision = 0
    var hiddenControl = false
    private(set) var hasPicture = false
    private(set) var state = State.watching
    var watching: Bool { state == .watching }
    private(set) var changing = false
    private(set) var problem: String?
    private(set) var display: Int?
    private(set) var keyboard = false
    private(set) var modifiers: Set<String> = []
    private(set) var sticky: Set<String> = []
    private var switching: Task<Void, Never>?
    private var lastTap: [String: ContinuousClock.Instant] = [:]
    var controlling: Bool { status?.control == true && status?.canControl == true && watching && !changing }
    var canHandBack: Bool { controlling && status?.agent?.state == "paused" && status?.handBack != nil }
    var talkTarget: WorkspaceScreenClient.WatchTalk? {
        guard watching, hasPicture, !changing, session.uses(client), session.index?.checkedTalk == true,
              WorkspaceRecognition.enabled else { return nil }
        return status?.talkTarget
    }
    var guide: WorkspaceScreenClient.Guide? {
        guard let guide = status?.guideTarget, guide.target == talkTarget,
              guide.display == display, guide.stamp == stamp else { return nil }
        return guide
    }
    private var pending: [Input] = []
    private var sender: Task<Void, Never>?
    private var attempted: String?
    private var generation = 0

    init(_ client: WorkspaceClient, session: WorkspaceSession) {
        self.client = client
        self.session = session
    }

    func watch() async {
        guard watching, session.uses(client) else { close(); return }
        #if os(iOS)
        let phone = true
        #else
        let phone = false
        #endif
        do {
            try await client.screen.watch(phone: phone) { [weak self] event in
                guard let self, watching, session.uses(client) else { return false }
                switch event {
                case .status(let update):
                    guard update.enabled, update.bridge, update.screen else { close(); return false }
                    if update.locked && update.unlock != true {
                        problem = ui("Screen sharing is paused while this Mac is locked.")
                        close()
                        return false
                    }
                    if status?.viewer != update.viewer || status?.control != update.control || status?.locked != update.locked {
                        clearInput()
                        changing = false
                    }
                    if status?.locked != update.locked || status?.displays != update.displays ||
                        (status?.viewer != update.viewer && update.watchTalk != nil) { frame = nil }
                    if !update.displays.contains(where: { $0.id == self.display }) {
                        display = (update.displays.first(where: \.main) ?? update.displays.first)?.id
                    }
                    if status?.guideTarget != update.guideTarget { clearMark() }
                    status = update
                case .frame(let picture):
                    if status != nil, display == picture.display { frame = picture }
                case .handBack:
                    clearMark()
                    clearInput()
                    changing = true
                case .end: close()
                }
                return watching
            }
            close()
        } catch {
            if !Task.isCancelled { problem = ui.error(error) }
            close()
        }
    }

    func clearMark() {
        guideRevision += 1
        if mark != nil { mark = nil }
    }

    func point(_ label: String, on source: WorkspaceScreenClient.Guide) async throws {
        guard guide == source else { throw WorkspaceClient.Issue.replaced }
        clearMark()
        let revision = guideRevision
        let result = try await client.screen.point(label, on: source)
        try Task.checkCancellation()
        guard revision == guideRevision, guide == source, result.expires > .now else { throw WorkspaceClient.Issue.replaced }
        mark = result
    }

    func select(_ id: Int) {
        guard !changing, status?.displays.contains(where: { $0.id == id }) == true, id != display else { return }
        if controlling { toggleControl() }
        frame = nil
        display = id
    }

    func toggleControl() {
        guard watching, let status, !changing, session.uses(client), status.canControl, frame != nil || status.control == true else { return }
        let on = status.control != true
        clearMark()
        clearInput()
        changing = true
        let turn = generation
        Task {
            do {
                guard watching, turn == generation, session.uses(client) else { return }
                try await client.screen.control(on, state: status)
                try await Task.sleep(for: .seconds(3))
                if changing && turn == generation { problem = ui("Control was not confirmed."); close() }
            } catch {
                if watching && turn == generation { problem = ui.error(error); close() }
            }
        }
    }

    func handBack() async -> Bool {
        guard canHandBack, let status, session.uses(client) else { return false }
        clearInput()
        changing = true
        do {
            try await client.screen.handBack(state: status)
            return true
        } catch {
            problem = ui.error(error)
            close()
            return false
        }
    }

    #if os(iOS)
    var offersUnlock: Bool {
        controlling && hasPicture && status?.locked == true && status?.quickUnlock != nil && status?.quickUnlock != attempted
    }

    func unlock() {
        guard offersUnlock, let status, session.uses(client), modifiers.isEmpty, sender == nil else { return }
        attempted = status.quickUnlock
        clearInput()
        changing = true
        Task {
            guard watching, self.status?.viewer == status.viewer, session.uses(client) else { return }
            do { try await client.screen.unlock(state: status) }
            catch { problem = ui.error(error); close() }
        }
    }
    #endif

    private func send(_ input: Input) {
        guard controlling, let status, frame != nil, session.uses(client) else { return }
        if case .move = input, case .move = pending.last { pending.removeLast() }
        guard pending.count < 64 else { problem = ui("Screen input fell behind. Reopen the viewer."); close(); return }
        pending.append(input)
        guard sender == nil else { return }
        let turn = generation
        sender = Task {
            defer { if turn == generation { sender = nil } }
            while !pending.isEmpty && turn == generation && controlling && !Task.isCancelled && session.uses(client) {
                let next = pending.removeFirst()
                do { try await client.screen.send(next, state: status) }
                catch {
                    if turn == generation && !Task.isCancelled { problem = ui.error(error); close() }
                    return
                }
            }
        }
    }

    func toggleKeyboard() {
        keyboard.toggle()
        if !keyboard { setHeld([]) }
    }

    private func setHeld(_ held: Set<String>) {
        if !held.contains("Meta") { switching?.cancel(); switching = nil }
        guard modifiers != held else { return }
        sticky.formIntersection(held)
        modifiers = held
        send(.modifiers(held.sorted()))
    }

    func modifier(_ name: String) {
        if switching != nil && name != "Shift" {
            finishSwitch()
            if name == "Meta" { return }
        }
        let now = ContinuousClock.now
        if !modifiers.contains(name) { setHeld(modifiers.union([name])) }
        else if !sticky.contains(name), let last = lastTap[name], last.duration(to: now) < .milliseconds(400) {
            sticky.insert(name)
        } else { setHeld(modifiers.subtracting([name])) }
        lastTap[name] = now
    }

    func pointer(_ input: Input) {
        send(input)
        switch input {
        case .tap, .secondClick, .gesture: setHeld(sticky)
        default: break
        }
    }

    func key(_ key: String) {
        if switching != nil {
            if key == "Tab" || key == "Shift+Tab" {
                holdSwitch()
                send(.key(key))
                setHeld(sticky.union(["Meta"]))
                return
            }
            if key != "Escape" {
                finishSwitch()
                if key == "Enter" { return }
            }
        }
        send(.key(key))
        setHeld(sticky)
    }

    private func holdSwitch() {
        switching?.cancel()
        switching = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            self?.finishSwitch()
        }
    }

    func finishSwitch() {
        if switching != nil { setHeld(modifiers.subtracting(["Meta"])) }
    }

    func shortcut(_ name: String) {
        if name == "ControlOrMeta+Tab" {
            keyboard = true
            lastTap.removeAll()
            sticky.removeAll()
            setHeld(["Meta"])
            holdSwitch()
            send(.key("Tab"))
        } else {
            setHeld([])
            key(name)
        }
    }

    func type(_ text: String) {
        guard !text.isEmpty else { return }
        if text == "\n" || text == "\r" { key("Enter"); return }
        finishSwitch()
        if !modifiers.isEmpty, text.utf8.count == 1 {
            if text == " " { key("Space"); return }
            if "abcdefghijklmnopqrstuvwxyz0123456789-=[];',./`\\".contains(text.lowercased()) {
                key((text != text.lowercased() && !modifiers.contains("Shift") ? "Shift+" : "") + text.lowercased())
                return
            }
        }
        guard text.utf16.count <= 4_000 else {
            problem = ui("That text is too long for screen control.")
            close()
            return
        }
        send(.text(text))
        setHeld(sticky)
    }

    private func clearInput() {
        generation += 1
        switching?.cancel()
        switching = nil
        sender?.cancel()
        sender = nil
        pending.removeAll()
        keyboard = false
        modifiers = []
        sticky = []
        lastTap.removeAll()
    }

    func close(dismissing: Bool = false) {
        guard watching || dismissing else { return }
        state = dismissing ? .dismissed : .ended
        clearMark()
        clearInput()
        frame = nil
        status = nil
    }
}

private struct WatchedPicture: View {
    @Environment(\.workspaceStrings) private var ui
    let watch: ScreenWatch
    let mode: ScreenSurface.Mode
    @Binding var zoom: CGFloat

    var body: some View {
        if let frame = watch.frame {
            ScreenSurface(frame: frame, input: watch.controlling, mode: mode, zoom: $zoom, send: watch.pointer,
                          mark: watch.mark, clearMark: watch.clearMark, unavailable: {
                watch.clearMark()
                watch.hiddenControl = true
            })
                .id(frame.display)
                .task(id: watch.mark?.expires) {
                    guard let mark = watch.mark else { return }
                    do { try await Task.sleep(until: mark.expires, clock: .continuous) }
                    catch { return }
                    if mark == watch.mark { watch.clearMark() }
                }
        } else if watch.watching {
            ProgressView(ui("Waiting for the screen…")).frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if watch.state == .ended {
            ContentUnavailableView {
                Label(ui("Screen session ended"), systemImage: "display")
            } description: { if let problem = watch.problem { Text(verbatim: problem) } }
        } else { Color.clear }
    }
}

private struct WorkspaceScreenViewer: View {
    @Environment(\.workspaceStrings) private var ui
    @State private var watch: ScreenWatch
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    #if os(iOS)
    @AppStorage("nativeScreenWay") private var mode = ScreenSurface.Mode.trackpad
    #else
    private let mode = ScreenSurface.Mode.touch
    #endif
    @State private var zoom: CGFloat = 1
    @State private var leaving = false
    @State private var gestures = false
    @State private var showActions = false
    @State private var talk: WorkspaceScreenClient.WatchTalk?
    @State private var guide: WorkspaceScreenClient.Guide?
    @State private var spokenGuide: WorkspaceScreenClient.Guide?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduced

    init(client: WorkspaceClient, session: WorkspaceSession) {
        _watch = State(initialValue: ScreenWatch(client, session: session))
    }

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                if let status = watch.status { ownership(status) }
                WatchedPicture(watch: watch, mode: mode, zoom: $zoom)
                #if os(iOS)
                if watch.offersUnlock {
                    Button(ui("Unlock Mac")) { watch.unlock() }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .disabled(!watch.modifiers.isEmpty)
                        .accessibilityIdentifier("workspace.screen-unlock").padding(.horizontal, 20)
                }
                #endif
                bar
            }
            #if os(iOS)
            .allowsHitTesting(!showActions)
            .accessibilityHidden(showActions)
            .overlay(alignment: .bottom) {
                if showActions, let status = watch.status {
                    VStack(spacing: 0) {
                        HStack {
                            Text(verbatim: "Mac").font(.headline)
                            Spacer()
                            Button { showActions = false } label: {
                                Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                            }
                            .buttonStyle(WorkspacePress()).accessibilityLabel(ui("Close"))
                            .accessibilityIdentifier("workspace.screen-close-actions")
                        }.padding(.leading, 20).padding(.trailing, 8)
                        List { actions(status) }
                            .listStyle(.insetGrouped).scrollDismissesKeyboard(.never)
                    }
                    .background(Color.black)
                    .transition(reduced ? .opacity : .move(edge: .bottom))
                }
            }
            .clipped()
            .animation(reduced ? nil : .easeOut(duration: 0.18), value: showActions)
            #endif
            if watch.controlling && watch.keyboard {
                ScreenKeyboard(held: watch.modifiers, sticky: watch.sticky, locked: watch.status?.locked == true,
                               modifier: watch.modifier, key: watch.key, type: watch.type)
            }
        }
        .foregroundStyle(.white)
        .background(Color.black.ignoresSafeArea()).preferredColorScheme(.dark)
        .onChange(of: phase) { _, next in if next != .active { watch.close() } }
        .onChange(of: watch.session.uses(watch.client)) { _, valid in if !valid { watch.close() } }
        .onChange(of: watch.display) { _, _ in zoom = 1 }
        .onChange(of: watch.status?.viewer) { _, _ in showActions = false }
        .onChange(of: showActions) { _, open in if open { watch.finishSwitch(); watch.clearMark() } }
        .task(id: watch.watching) { if watch.watching && phase == .active { await watch.watch() } }
        .onDisappear { watch.close() }
        .interactiveDismissDisabled()
        .sheet(item: $talk) { target in
            WorkspaceVoiceView(mode: .talk, session: watch.session, watch: .init(target: target, current: {
                watch.talkTarget == target
            }, point: spokenGuide.map { source in
                { label in try await watch.point(label, on: source) }
            }))
        }
        .sheet(item: $guide) { source in
            WorkspaceGuideView(watch: watch, source: source)
        }
        .alert(ui("I can’t verify that control in this view."), isPresented: $watch.hiddenControl) {
            Button(ui("Done")) {}
        }
        .alert(ui("Hand control back to the agent?"), isPresented: $leaving) {
            Button(ui("Hand back")) { Task { if await watch.handBack() { finish() } } }
                .accessibilityIdentifier("workspace.screen-confirm-hand-back")
            Button(ui("Not yet")) { finish() }.accessibilityIdentifier("workspace.screen-leave-paused")
            Button(ui("Cancel"), role: .cancel) {}
        }
        .alert(ui("Gestures"), isPresented: $gestures) {
            Button(ui("Done")) {}
        } message: {
            Text(ui("Trackpad: slide to move the pointer. Tap to click. Tap, then drag to move an item.\n\nTouch: tap directly or hold to right-click. Hold and drag to move an item.\n\nPinch to zoom. Slide two fingers to scroll, or tap with two fingers to right-click."))
        }
    }

    private func finish() {
        watch.close(dismissing: true)
        dismiss()
    }

    private func ownership(_ status: WorkspaceScreenClient.Status) -> some View {
        let target = watch.talkTarget
        return HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(watch.controlling ? ui("You’re in control") : ui("Watching"))
                    .font(.callout.weight(.medium))
                if let target {
                    Text(verbatim: target.displayTitle(ui)).font(.caption).hidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .leading) {
                            Text(verbatim: watch.mark?.label ?? target.displayTitle(ui))
                                .font(.caption).minimumScaleFactor(0.7)
                                .accessibilityIdentifier(watch.mark == nil ? "workspace.screen-task" : "workspace.guide-result")
                        }
                } else if let agent = status.agent, agent.state == "working" {
                    Text(ui("Agent is using this computer")).font(.caption)
                } else if status.agent?.state == "paused" {
                    Text(ui("Agent is waiting")).font(.caption)
                } else {
                    Text(verbatim: watch.session.host.name).font(.caption).foregroundStyle(.secondary)
                }
            }.lineLimit(1)
            Spacer(minLength: 0)
            if let source = watch.guide {
                let clear = watch.mark != nil
                let title = clear ? ui("Clear highlight") : ui("Show me")
                Button {
                    if clear { watch.clearMark() }
                    else if watch.guide == source { guide = source }
                } label: {
                    Image(systemName: clear ? "xmark.circle" : "scope")
                        .font(.system(size: 20, weight: .medium))
                        .frame(width: 44, height: 44).background(.white.opacity(0.16), in: Circle()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress()).accessibilityLabel(title).help(title)
                .accessibilityIdentifier(clear ? "workspace.guide-clear" : "workspace.screen-guide")
            }
            if let target {
                Button {
                    guard watch.talkTarget == target else { return }
                    watch.clearMark()
                    spokenGuide = watch.guide
                    talk = target
                } label: {
                    HStack(spacing: 6) {
                        if typeSize <= .xLarge { Image(systemName: "waveform").accessibilityHidden(true) }
                        Text(ui("Talk"))
                    }
                    .font(.callout.weight(.semibold)).fixedSize()
                    .padding(.horizontal, 12).frame(minWidth: 44, minHeight: 44)
                    .foregroundStyle(.black).background(.white, in: Capsule()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .accessibilityIdentifier("workspace.screen-talk")
                .accessibilityValue(target.displayTitle(ui))
            }
            if watch.changing { ProgressView() }
            else if status.canControl {
                Button {
                    if watch.canHandBack { Task { await watch.handBack() } }
                    else { watch.toggleControl() }
                } label: {
                    Text(controlTitle).font(.callout.weight(.semibold)).fixedSize()
                        .padding(.horizontal, 15).frame(minHeight: 44)
                        .background(.white.opacity(0.16), in: Capsule()).contentShape(Rectangle())
                }
                .buttonStyle(WorkspacePress())
                .disabled(!watch.hasPicture && !watch.controlling)
                .accessibilityIdentifier("workspace.screen-control")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 4)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private var controlTitle: String {
        if watch.canHandBack { return ui("Hand back") }
        if watch.controlling { return ui("Stop control") }
        return watch.status?.agent?.state == "working" ? ui("Take over") : ui("Control")
    }

    private var bar: some View {
        HStack(spacing: 0) {
            Button {
                watch.finishSwitch()
                if watch.canHandBack { leaving = true } else { finish() }
            } label: { item(ui("Done"), "xmark") }
            .accessibilityIdentifier("workspace.screen-done")
            if let status = watch.status {
                #if os(iOS)
                Button { watch.finishSwitch(); mode = mode == .trackpad ? .touch : .trackpad } label: {
                    item(mode == .trackpad ? ui("Trackpad") : ui("Touch"),
                         mode == .trackpad ? "cursorarrow" : "hand.tap")
                }
                .accessibilityIdentifier("workspace.screen-way")
                #endif
                Button { watch.toggleKeyboard() } label: {
                    item(ui("Keyboard"), watch.keyboard ? "keyboard.chevron.compact.down" : "keyboard")
                }
                .disabled(!watch.controlling || !watch.hasPicture)
                .opacity(watch.controlling && watch.hasPicture ? 1 : 0.45)
                .accessibilityAddTraits(watch.keyboard ? .isSelected : [])
                .accessibilityIdentifier("workspace.screen-keyboard")
                Button { watch.finishSwitch(); zoom = zoom == 1 ? 2 : 1 } label: {
                    item(zoom == 1 ? ui("Zoom") : Double(zoom).formatted(.percent.precision(.fractionLength(0))),
                         zoom == 1 ? "plus.magnifyingglass" : "minus.magnifyingglass")
                }
                .disabled(!watch.hasPicture)
                .opacity(watch.hasPicture ? 1 : 0.45)
                .accessibilityIdentifier("workspace.screen-zoom")
                #if os(iOS)
                Button { showActions = true } label: { item("Mac", "ellipsis.circle") }
                    .accessibilityIdentifier("workspace.screen-menu")
                #else
                Menu { actions(status) } label: { item("Mac", "ellipsis.circle") }
                    .menuIndicator(.hidden).menuStyle(.borderlessButton)
                    .accessibilityIdentifier("workspace.screen-menu").accessibilityLabel("Mac")
                #endif
            }
        }
        .buttonStyle(WorkspacePress()).padding(.horizontal, 6)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func item(_ title: String, _ icon: String) -> some View {
        VStack(spacing: 3) {
            Image(systemName: icon).font(.system(size: 18, weight: .medium)).frame(height: 21)
            Text(verbatim: title).font(.caption.weight(.medium)).lineLimit(1).minimumScaleFactor(0.75).padding(.horizontal, 4)
        }
        .frame(minWidth: 44, maxWidth: .infinity, minHeight: 50)
        .contentShape(Rectangle()).accessibilityElement(children: .ignore).accessibilityLabel(title).help(title)
    }

    @ViewBuilder private func actions(_ status: WorkspaceScreenClient.Status) -> some View {
        if watch.controlling && watch.hasPicture {
            Section(ui("Shortcuts")) {
                shortcut(ui("Switch apps"), "ControlOrMeta+Tab")
                shortcut("Spotlight", "ControlOrMeta+Space")
                shortcut("Mission Control", "Control+ArrowUp")
                shortcut(ui("Show desktop"), "F11")
                shortcut(ui("Previous desktop"), "Control+ArrowLeft")
                shortcut(ui("Next desktop"), "Control+ArrowRight")
                shortcut(ui("Toggle full screen"), "Control+ControlOrMeta+f")
            }
        }
        if status.displays.count > 1 {
            Section(ui("Displays")) {
                ForEach(status.displays) { display in
                    Button { showActions = false; watch.select(display.id) } label: {
                        if display.id == watch.display { Label(display.name, systemImage: "checkmark") }
                        else { Text(verbatim: display.name) }
                    }.accessibilityIdentifier("workspace.screen-display.\(display.id)")
                }
            }
        }
        #if os(iOS)
        Button(ui("Gestures")) { showActions = false; gestures = true }.accessibilityIdentifier("workspace.screen-gestures")
        #endif
    }

    private func shortcut(_ title: String, _ value: String) -> some View {
        Button(title) { showActions = false; watch.shortcut(value) }
            .accessibilityIdentifier("workspace.screen-shortcut.\(value)")
    }
}

private struct WorkspaceGuideView: View {
    @Environment(\.workspaceStrings) private var ui
    let watch: ScreenWatch
    let source: WorkspaceScreenClient.Guide
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var editing: Bool
    @State private var label = ""
    @State private var pending = false
    @State private var unavailable = false

    private var valid: Bool {
        watch.guide == source && !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && label.utf16.count <= 160
    }

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text(ui("Show me")).font(.headline)
                Spacer()
                Button { pending = false; watch.clearMark(); dismiss() } label: {
                    Text(ui("Cancel")).frame(minWidth: 50, minHeight: 50).contentShape(Rectangle())
                }.buttonStyle(WorkspacePress()).accessibilityIdentifier("workspace.guide-cancel")
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(verbatim: source.target.displayTitle(ui)).font(.headline)
                    Text(ui("Find a control on this display without clicking it.")).font(.callout)
                    TextField(ui("Exact control name"), text: $label, axis: .vertical)
                        .lineLimit(1...3).submitLabel(.search)
                        .textFieldStyle(.plain).font(.body).focused($editing).autocorrectionDisabled()
                        .padding(.horizontal, 18).padding(.vertical, 12)
                        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .contentShape(Rectangle()).onTapGesture { editing = true }
                        .accessibilityLabel(ui("Exact control name"))
                        .disabled(pending || watch.guide != source).accessibilityIdentifier("workspace.guide-label")
                        .onChange(of: label) { _, _ in unavailable = false }
                        .onSubmit { if valid { pending = true } }
                    if unavailable || watch.guide != source {
                        Text(ui("I can’t verify that control in this view."))
                            .font(.callout).accessibilityIdentifier("workspace.guide-missing")
                    }
                    if pending { ProgressView() }
                    else {
                        Button { pending = true } label: {
                            Text(ui("Show me")).font(.body.weight(.semibold))
                                .fixedSize(horizontal: false, vertical: true).padding(.vertical, 8)
                        }
                        .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(!valid)
                        .accessibilityIdentifier("workspace.guide-find")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .padding(.horizontal, 20).padding(.vertical, 12)
        .onAppear { editing = true }
        .interactiveDismissDisabled(pending)
        .task(id: pending) {
            guard pending else { return }
            do {
                try await watch.point(label, on: source)
                if !Task.isCancelled { dismiss() }
            } catch {
                guard !Task.isCancelled else { return }
                unavailable = true
                pending = false
            }
        }
        #if os(macOS)
        .frame(width: 420, height: 320)
        #else
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(340), .large])
        #endif
    }
}
