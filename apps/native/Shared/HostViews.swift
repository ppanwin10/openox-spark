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
                content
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
                Text(String(localized: "Your 24/7 agent, on your own computer."))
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
    @State private var help: HostRoute?
    @State private var retry: Invitation?
    @State private var expanded = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    switch mode {
                    case .scan: scan
                    case .paste: paste
                    case .manual: manual
                    case .photo: photo
                    }
                    if busy {
                        HStack(spacing: 10) {
                            ProgressView().controlSize(.small)
                            Text(String(localized: "Checking the Host…")).foregroundStyle(Theme.secondaryText)
                        }
                        .font(.callout)
                    }
                    if let problem {
                        Text(problem)
                            .font(.callout)
                            .foregroundStyle(Theme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("add.error")
                    }
                    if let help, !busy {
                        VStack(alignment: .leading, spacing: 8) {
                            Label(help.title, systemImage: help.symbol)
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(Theme.text)
                            Text(help.help)
                                .font(.callout)
                                .foregroundStyle(Theme.secondaryText)
                                .fixedSize(horizontal: false, vertical: true)
                            HStack(spacing: 10) {
                                Button(String(localized: "Try Again")) { if let retry { try? add(retry) } }
                                    .buttonStyle(PillButtonStyle(kind: .secondary))
                                    .accessibilityIdentifier("add.retry")
                                if let url = help.getTailscale {
                                    Link(String(localized: "Get Tailscale"), destination: url)
                                        .buttonStyle(PillButtonStyle(kind: .secondary))
                                        .accessibilityIdentifier("add.tailscale")
                                }
                            }
                            .padding(.top, 4)
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.outline, lineWidth: 1))
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("add.help")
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
        .onChange(of: help) { _, help in if help != nil { expanded = true } }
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
            Button(String(localized: "Paste the link instead")) { mode = .paste; problem = nil; help = nil }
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
            Button(String(localized: "Continue")) { submit(link) }
                .buttonStyle(PillButtonStyle())
                .disabled(link.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                .accessibilityIdentifier("add.continue")
        }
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
            Button(String(localized: "Continue")) { submitManual() }
                .buttonStyle(PillButtonStyle())
                .disabled(address.isEmpty || code.isEmpty || busy)
                .accessibilityIdentifier("add.continue")
        }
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
        catch { problem = error.localizedDescription }
    }

    private func submit(_ text: String) {
        do { try add(Invitation(text: text)) }
        catch {
            problem = error.localizedDescription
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
        help = nil
        Task {
            defer { busy = false }
            do {
                try await model.add(invitation)
                dismiss()
            } catch {
                problem = error.localizedDescription
                if let probe = error as? HostProbeError, case .unreachable = probe {
                    // Decision 0047: say how this device reaches that address; Try Again replaces re-scanning the same code.
                    help = HostRoute(invitation.origin)
                    retry = invitation
                } else {
                    lastPayload = nil
                }
            }
        }
    }
}

struct HostsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var removing: HostRecord?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(model.store.hosts) { host in
                        Button {
                            model.store.select(host.id)
                            dismiss()
                        } label: { row(host) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("hosts.row.\(host.address)")
                        .contextMenu {
                            Button(String(localized: "Remove from This App"), role: .destructive) { removing = host }
                        }
                        #if os(iOS)
                        .swipeActions {
                            Button(String(localized: "Remove"), role: .destructive) { removing = host }
                        }
                        #endif
                    }
                } footer: {
                    Text(String(localized: "Each Host keeps its own sign-in and data. Switching never moves chats between Hosts."))
                }
                Section {
                    Button { model.sheet = .add(.scan) } label: { Label(String(localized: "Add a Host"), systemImage: "plus") }
                        .accessibilityIdentifier("hosts.add")
                }
            }
            .navigationTitle(String(localized: "Hosts"))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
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
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 360)
        #endif
    }

    private func row(_ host: HostRecord) -> some View {
        HStack(spacing: 12) {
            Image(systemName: host.kind == .thisMac ? "laptopcomputer" : "server.rack")
                .font(.system(size: 18))
                .foregroundStyle(Theme.secondaryText)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: host.name).font(.body.weight(.medium)).foregroundStyle(Theme.text)
                Text(verbatim: subtitle(host)).font(.footnote).foregroundStyle(Theme.secondaryText)
            }
            Spacer()
            if host.id == model.store.selectedID {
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
        return host.address
    }
}
