import SwiftUI
import Vision

nonisolated enum QRCodeReader {
    static func payloads(in image: CGImage) -> [String] {
        detect { VNImageRequestHandler(cgImage: image, options: [:]) }
    }

    static func payloads(in buffer: CVPixelBuffer) -> [String] {
        detect { VNImageRequestHandler(cvPixelBuffer: buffer, options: [:]) }
    }

    /// The current detector needs on-device inference, which can be unavailable (the Simulator reports "Could not create inference context");
    /// revision 1 is plain image processing and still reads QR codes.
    private static func detect(_ handler: () -> VNImageRequestHandler) -> [String] {
        for revision in [nil, VNDetectBarcodesRequestRevision1] as [Int?] {
            let request = VNDetectBarcodesRequest()
            if let revision { request.revision = revision }
            request.symbologies = [.qr]
            do { try handler().perform([request]) } catch { continue }
            return request.results?.compactMap(\.payloadStringValue) ?? []
        }
        return []
    }
}

struct WelcomeView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                Group {
                    #if os(iOS)
                    // Decision 0082: with This iPhone, the first screen offers starting here or connecting a computer.
                    if PhoneCore.enabled { PhoneWelcomeView() } else { content }
                    #else
                    content
                    #endif
                }
                .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.workspaceBackground)
        .accessibilityElement(children: .contain)
                .accessibilityIdentifier("welcome")
    }

    private var content: some View {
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
                Text(String(localized: "Your own agent, on your own computer. It works 24/7 while that computer stays on."))
                    .font(.body)
                    .foregroundStyle(Theme.secondaryText)
                    .multilineTextAlignment(.center)
                    .padding(.top, 6)
                VStack(spacing: 10) {
                    #if os(macOS)
                    StartLocalHostButton()
                    #endif
                    Button { model.sheet = .add(.scan) } label: { Label(String(localized: "Scan QR Code"), systemImage: "qrcode.viewfinder") }
                        .buttonStyle(PillButtonStyle(kind: primaryScan ? .primary : .secondary))
                        .accessibilityIdentifier("welcome.scan")
                    Button { model.sheet = .add(.paste) } label: { Label(String(localized: "Paste Invitation Link"), systemImage: "link") }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .accessibilityIdentifier("welcome.paste")
                    Button { model.sheet = .add(.photo) } label: { Label(photoTitle, systemImage: "photo") }
                        .buttonStyle(PillButtonStyle(kind: .secondary))
                        .accessibilityIdentifier("welcome.photo")
                    Button(String(localized: "Enter address and code")) { model.sheet = .add(.manual) }
                        .buttonStyle(.plain)
                        .font(.callout.weight(.medium))
                        .foregroundStyle(Theme.accent)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                        .accessibilityIdentifier("welcome.manual")
                }
                .padding(.top, 36)
                #if os(iOS)
                Text(String(localized: "On your computer, open OpenOx and choose Pair a new device, then scan its code here. At home your iPhone connects over the same Wi-Fi; anywhere else, through Tailscale."))
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryText)
                    .multilineTextAlignment(.center)
                    .padding(.top, 28)
                #endif
            }
            .frame(maxWidth: 380)
            .padding(.horizontal, Theme.edge)
            .padding(.vertical, 48)
    }

    private var primaryScan: Bool {
        #if os(iOS)
        true
        #else
        false
        #endif
    }

    private var photoTitle: String {
        #if os(iOS)
        String(localized: "Choose Photo of QR Code")
        #else
        String(localized: "Choose Image of QR Code…")
        #endif
    }
}

struct AddHostView: View {
    @State var mode: AddMode
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var address = ""
    @State private var code = ""
    @State private var busy = false
    @State private var problem: String?
    @State private var lastPayload: String?
    @State private var reach: ReachProblem?
    @State private var retry: Invitation?
    @State private var expanded = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // Decision 0047: an unreachable Host comes first with the steps that fix it, not just the error.
                    if let reach {
                        ReachFixView(problem: reach, checking: busy) { if let retry { try? add(retry) } }
                            .accessibilityIdentifier("add.help")
                    }
                    switch mode {
                    case .scan: scan
                    case .paste: paste
                    case .manual: manual
                    case .photo: photo
                    }
                    if busy, reach == nil {
                        HStack(spacing: 10) {
                            ProgressView().controlSize(.small)
                            Text(String(localized: "Checking the Host…")).foregroundStyle(Theme.secondaryText)
                        }
                        .font(.callout)
                    }
                    if reach == nil, let problem {
                        Text(problem)
                            .font(.callout)
                            .foregroundStyle(Theme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("add.error")
                    }
                }
                .padding(Theme.edge)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(String(localized: "Cancel")) { dismiss() }.accessibilityIdentifier("add.cancel")
                }
            }
        }
        .task {
            guard mode == .paste, let pending = model.pendingLink else { return }
            model.pendingLink = nil
            // Show the Host's own invitation rather than the page link that carried it.
            link = Invitation.unwrap(pending) ?? pending
            submit(pending)
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: mode == .scan ? 560 : 300)
        #else
        .presentationDetents(detents, selection: Binding(get: { expanded || !detents.contains(.medium) ? .large : .medium },
                                                         set: { expanded = $0 == .large }))
        .onChange(of: reach) { _, reach in if reach != nil { expanded = true } }
        #endif
    }

    #if os(iOS)
    private var detents: Set<PresentationDetent> { mode == .paste || mode == .manual ? [.medium, .large] : [.large] }
    #endif

    private var title: String {
        switch mode {
        case .scan: String(localized: "Scan QR Code")
        case .paste: String(localized: "Paste Invitation Link")
        case .manual: String(localized: "Enter Address and Code")
        case .photo: String(localized: "QR Code from a Picture")
        }
    }

    private var scan: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "Point the camera at the pairing QR code on your Host's console or in Settings › Devices."))
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
            CameraScanner { payload in scanned(payload) }
                .frame(maxWidth: .infinity)
                .frame(height: 360)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .accessibilityIdentifier("add.scanner")
            Button(String(localized: "Paste the link instead")) { mode = .paste; problem = nil; reach = nil }
                .buttonStyle(.plain)
                .font(.callout.weight(.medium))
                .foregroundStyle(Theme.accent)
        }
    }

    private var paste: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "Paste the invitation link from your Host. It starts with https:// and ends with a pairing code."))
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
            HStack(spacing: 10) {
                TextField(String(localized: "Invitation link"), text: $link, axis: .vertical)
                    .lineLimit(1...3)
                    .textFieldStyle(PillFieldStyle())
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
                    .accessibilityIdentifier("add.link")
                    .onSubmit { submit(link) }
                PasteButton(payloadType: String.self) { strings in
                    guard let first = strings.first else { return }
                    link = first
                    submit(first)
                }
                .labelStyle(.iconOnly)
                .buttonBorderShape(.capsule)
                .accessibilityIdentifier("add.paste")
            }
            // Try Again in the steps above does the same while they show.
            if reach == nil {
                Button(String(localized: "Continue")) { submit(link) }
                    .buttonStyle(PillButtonStyle())
                    .disabled(link.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                    .accessibilityIdentifier("add.continue")
            }
        }
        .onChange(of: link) { _, _ in if !busy { reach = nil } }
    }

    private var manual: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "Use the address your Host shows, and a fresh pairing code from its console or Settings › Devices."))
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
            TextField(String(localized: "Address, like https://my-mac.example.ts.net"), text: $address)
                .textFieldStyle(PillFieldStyle())
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif
                .accessibilityIdentifier("add.address")
            TextField(String(localized: "Pairing code, like ABCD-EFGH"), text: $code)
                .textFieldStyle(PillFieldStyle())
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.characters)
                #endif
                .accessibilityIdentifier("add.code")
                .onSubmit { submitManual() }
            if reach == nil {
                Button(String(localized: "Continue")) { submitManual() }
                    .buttonStyle(PillButtonStyle())
                    .disabled(address.isEmpty || code.isEmpty || busy)
                    .accessibilityIdentifier("add.continue")
            }
        }
        .onChange(of: address) { _, _ in if !busy { reach = nil } }
        .onChange(of: code) { _, _ in if !busy { reach = nil } }
    }

    private var photo: some View {
        PictureQRPicker { image in
            guard let image else { problem = String(localized: "That picture couldn't be opened."); return }
            let payloads = QRCodeReader.payloads(in: image)
            guard let payload = payloads.first(where: { (try? Invitation(text: $0))?.code != nil }) ?? payloads.first else {
                problem = String(localized: "No QR code was found in that picture.")
                return
            }
            submit(payload)
        }
    }

    private func scanned(_ payload: String) {
        guard !busy, payload != lastPayload else { return }
        lastPayload = payload
        submit(payload)
    }

    private func submitManual() {
        do { try add(Invitation(address: address, code: code)) }
        catch { problem = error.localizedDescription; reach = nil }
    }

    private func submit(_ text: String) {
        do { try add(Invitation(text: text)) }
        catch {
            problem = error.localizedDescription
            reach = nil
            Task {
                try? await Task.sleep(for: .seconds(2))
                lastPayload = nil
            }
        }
    }

    private func add(_ invitation: Invitation) throws {
        guard !busy else { return }
        busy = true
        problem = nil
        // The steps stay up while Try Again checks; a different outcome replaces them.
        Task {
            defer { busy = false }
            do {
                try await model.add(invitation)
                dismiss()
            } catch {
                problem = error.localizedDescription
                reach = nil
                if let probe = error as? HostProbeError, case .unreachable(_, let code) = probe {
                    // Decision 0047: the steps for how this device reaches that address; Try Again replaces re-scanning the same code.
                    reach = ReachProblem(code: code, origin: invitation.origin)
                    retry = invitation
                } else {
                    lastPayload = nil
                }
            }
        }
    }
}

/// Why this device can't reach a Host and the numbered steps that fix it, with the button each step needs and Try Again (ReachProblem).
struct ReachFixView: View {
    let problem: ReachProblem
    var checking = false
    /// The app checks again by itself, so the last step (Try Again) isn't one.
    var watching = false
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label(problem.title, systemImage: problem.symbol)
                .font(.headline)
                .foregroundStyle(Theme.text)
                .accessibilityIdentifier("reach.title")
            Text(problem.reason)
                .font(.callout)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array((watching ? problem.steps.dropLast() : problem.steps[...]).enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(String(index + 1))
                            .font(.footnote.weight(.semibold).monospacedDigit())
                            .foregroundStyle(Theme.text)
                            .frame(width: 22, height: 22)
                            .background(Circle().fill(Theme.surface))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 8) {
                            Text(step.text)
                                .font(.callout)
                                .foregroundStyle(Theme.text)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityLabel(Text(verbatim: "\(index + 1). \(step.text)"))
                            if let link = step.link {
                                Link(link.title, destination: link.url)
                                    .buttonStyle(PillButtonStyle(kind: .secondary))
                                    .accessibilityIdentifier("reach.link")
                            }
                        }
                    }
                }
            }
            if let note = problem.note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Theme.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if watching { KeepsCheckingLine() }
            Button(checking ? String(localized: "Checking the Host…") : String(localized: "Try Again"), action: retry)
                .buttonStyle(PillButtonStyle())
                .disabled(checking)
                .accessibilityIdentifier("reach.retry")
            Text(String(localized: "Address: \(problem.address)"))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .textSelection(.enabled)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

/// Decision 0294: nobody has to stay and tap.
struct KeepsCheckingLine: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(String(localized: "Checking again by itself. It opens as soon as your computer answers."))
                .font(.footnote)
                .foregroundStyle(Theme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("reach.watching")
    }
}

struct HostsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var removing: HostRecord?
    #if os(iOS)
    @Environment(\.colorScheme) private var systemScheme
    @State private var preview = false
    #endif
    /// Decision 0083 (part 3a): in builds with This iPhone, a computer is left (Leave…) rather than removed.
    @State private var leaving: HostRecord?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(model.store.visible) { host in
                        HStack(spacing: 12) {
                            Button { model.selectSavedHost(host) } label: { row(host) }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("hosts.row.\(host.address)")
                            #if os(iOS)
                            // Decision 0085: a chat from while this computer was away waits on this iPhone (a button of its own beside the row's).
                            if AwayCenter.enabled, host.kind == .remote, host.away?.chat != nil {
                                Button(String(localized: "Open")) { dismiss(); Task { await AwayCenter.shared.open(host.id) } }
                                    .buttonStyle(.borderless)
                                    .accessibilityIdentifier("hosts.away.\(host.address)")
                            }
                            #endif
                        }
                        .contextMenu {
                            if leaves(host) {
                                Button(String(localized: "Leave…"), role: .destructive) { leaving = host }
                            } else {
                                Button(String(localized: "Remove from This App"), role: .destructive) { removing = host }
                            }
                        }
                        #if os(iOS)
                        .swipeActions {
                            if leaves(host) {
                                Button(String(localized: "Leave"), role: .destructive) { leaving = host }
                            } else {
                                Button(String(localized: "Remove"), role: .destructive) { removing = host }
                            }
                        }
                        #endif
                    }
                } footer: {
                    Text(String(localized: "Each Host keeps its own sign-in and data. Switching never moves chats between Hosts."))
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Section {
                    #if os(iOS)
                    if model.previewHost != nil {
                        Button {
                            model.preparePreview()
                            preview = true
                        } label: { Label(String(localized: "Native workspace preview"), systemImage: "rectangle.split.3x1") }
                        .accessibilityIdentifier("workspace.preview")
                    }
                    #endif
                    Button { model.sheet = .add(.scan) } label: { Label(String(localized: "Add a Host"), systemImage: "plus") }
                        .accessibilityIdentifier("hosts.add")
                }
                #if os(iOS)
                // Decision 0083 (part 2): This iPhone put away (the backup, or the archive).
                PutAwaySection()
                #endif
            }
            .navigationTitle(String(localized: "Hosts"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .fullScreenCover(isPresented: $preview) { NativeWorkspaceView(systemScheme: systemScheme) }
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }.accessibilityIdentifier("hosts.done")
                }
            }
            .alert(String(localized: "Remove \(removing?.name ?? "") from this app?"), isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
                Button(String(localized: "Remove"), role: .destructive) {
                    guard let host = removing else { return }
                    removing = nil
                    Task { await model.remove(host) }
                }
                .accessibilityIdentifier("hosts.remove")
                Button(String(localized: "Cancel"), role: .cancel) { removing = nil }
            } message: {
                Text(String(localized: "This signs this app out of \(removing?.name ?? ""). The device stays paired on the Host until you remove it there."))
            }
            .modifier(HostSwitchAlert(inPicker: true))
            #if os(iOS)
            // Decision 0083 (part 2): On this iPhone's Export, presented from this sheet's stack (a List row isn't a steady place to present from).
            .sheet(item: Binding(get: { CombineCenter.shared.exported }, set: { CombineCenter.shared.exported = $0 })) { DownloadSheet(file: $0) }
            .sheet(item: $leaving) { LeaveView(host: $0) }
            #endif
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 360)
        #endif
    }

    private func leaves(_ host: HostRecord) -> Bool {
        #if os(iOS)
        LeaveComputer.offered(host)
        #else
        false
        #endif
    }

    private func row(_ host: HostRecord) -> some View {
        HStack(spacing: 12) {
            Image(systemName: host.kind == .thisMac ? "laptopcomputer" : host.kind == .thisIPhone ? "iphone" : "server.rack")
                .font(.system(size: 18))
                .foregroundStyle(Theme.secondaryText)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: host.name).font(.body.weight(.medium)).foregroundStyle(Theme.text)
                Text(verbatim: subtitle(host)).font(.footnote).foregroundStyle(Theme.secondaryText)
            }
            Spacer()
            if host.id == model.store.selected?.id {
                Image(systemName: "checkmark").font(.body.weight(.semibold)).foregroundStyle(Theme.accent)
                    .accessibilityLabel(String(localized: "Current"))
            }
        }
        .contentShape(Rectangle())
        .padding(.vertical, 4)
    }

    private func subtitle(_ host: HostRecord) -> String {
        #if os(macOS)
        if host.kind == .thisMac { return model.localHost.statusText }
        #endif
        // This iPhone's address is the app's own scheme, which means nothing to the person (decision 0082).
        if host.kind == .thisIPhone { return String(localized: "Works while the app is open") }
        #if os(iOS)
        if AwayCenter.enabled, host.kind == .remote, host.away?.chat != nil { return String(localized: "Chatting on this iPhone") }
        #endif
        return host.address
    }
}
