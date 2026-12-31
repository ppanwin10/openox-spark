import CoreImage.CIFilterBuiltins
import SwiftUI

extension WorkspaceClient {
    nonisolated struct Pairing: Decodable, Identifiable, Sendable {
        let id, code, expiresAt: String
        let url: URL
        var expires: Date { (try? TrackedGoal.date(expiresAt)) ?? .distantPast }

        func scanned(page: Bool) -> String {
            guard page else { return url.absoluteString }
            let kept = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
            return Invitation.page.absoluteString + "#u=" + (url.absoluteString.addingPercentEncoding(withAllowedCharacters: kept) ?? "")
        }
    }

    nonisolated struct PairingResult: Decodable, Sendable {
        enum State: String, Decodable { case waiting, used, expired, replaced }
        struct Device: Decodable { let name: String }
        let state: State
        let device: Device?
    }

    nonisolated func createPairing() async throws -> Pairing { try await write("POST", "devices/pairing", [String: String]()) }
    nonisolated func pairingResult(_ pairing: Pairing) async throws -> PairingResult { try await get("devices/pairing/" + ComputerAPI.segment(pairing.id)) }

    nonisolated func offersPairPage() async throws -> Bool {
        struct Settings: Decodable {
            struct Features: Decodable { let pairPage: Bool? }
            let features: Features?
        }
        let settings: Settings = try await get("settings?workspace=1")
        return settings.features?.pairPage == true
    }
}

extension View {
    func workspacePairing(isPresented: Binding<Bool>, client: WorkspaceClient, session: WorkspaceSession) -> some View {
        modifier(PairingPresenter(presented: isPresented, client: client, session: session))
    }
}

private struct PairingPresenter: ViewModifier {
    @Environment(\.workspaceStrings) private var ui
    @Binding var presented: Bool
    let client: WorkspaceClient
    let session: WorkspaceSession
    @State private var opening: PairingOpening?
    #if os(macOS)
    @State private var room: CGFloat = 800
    #endif

    func body(content: Content) -> some View {
        content
            #if os(macOS)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { room = $0 }
            #endif
            .task(id: presented) {
                guard presented, opening == nil else { return }
                async let page = client.offersPairPage()
                async let address = client.computerAddress()
                var stage: PairingStage
                do { stage = .waiting(try await client.createPairing()) }
                catch {
                    session.accessFailed(error, from: client)
                    stage = .ended(ui.error(error))
                }
                let next = PairingOpening(stage: stage, setup: (try? await address)?.phone, page: (try? await page) == true)
                guard !Task.isCancelled, session.uses(client) else { presented = false; return }
                opening = next
            }
            .sheet(item: $opening, onDismiss: { presented = false }) { value in
                #if os(macOS)
                WorkspacePairingSheet(opening: value, client: client, session: session, limit: room - 34) { opening = nil }
                #else
                WorkspacePairingSheet(opening: value, client: client, session: session) { opening = nil }
                #endif
            }
    }
}

struct PairingOpening: Identifiable {
    let id = UUID()
    let stage: PairingStage
    let setup: WorkspaceClient.PhoneSetup?
    let page: Bool
}

enum PairingStage {
    case waiting(WorkspaceClient.Pairing), used(String?), ended(String)
    var id: String {
        switch self {
        case .waiting(let pairing): pairing.id
        case .used: "used"
        case .ended: "ended"
        }
    }
}

struct WorkspacePairingSheet: View {
    @Environment(\.workspaceStrings) private var ui
    let opening: PairingOpening
    let client: WorkspaceClient
    let session: WorkspaceSession
    let limit: CGFloat
    let close: () -> Void
    @State private var stage: PairingStage
    @State private var explaining: Bool
    @State private var creating = false

    init(opening: PairingOpening, client: WorkspaceClient, session: WorkspaceSession, limit: CGFloat = .infinity, close: @escaping () -> Void) {
        self.opening = opening
        self.client = client
        self.session = session
        self.limit = limit
        self.close = close
        _stage = State(initialValue: opening.stage)
        if case .waiting(let pairing) = opening.stage { _explaining = State(initialValue: HostAddress.isLoopback(pairing.url)) }
        else { _explaining = State(initialValue: false) }
    }

    var body: some View {
        Group {
            #if os(macOS)
            Capped(limit: max(limit, 420)) { ScrollView { dialog }.scrollBounceBehavior(.basedOnSize) }.background(Theme.surface)
            #else
            ScrollView { dialog }.presentationDetents([.large]).presentationDragIndicator(.visible).presentationBackground(Theme.surface)
            #endif
        }
        .task(id: stage.id) { await follow() }
    }

    private var dialog: some View {
        WorkspaceDialog(title: ui("Pair a new device"), confirm: ui("Done"), id: "pairing", accent: session.palette, perform: close) {
            VStack(spacing: 6) {
                switch stage {
                case .waiting(let pairing): waiting(pairing)
                case .used(let name): used(name)
                case .ended(let reason):
                    words(reason).accessibilityIdentifier("workspace.pairing-ended")
                    renew(ui("New code"), id: "pairing-new")
                }
            }
            .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 8)
        }
    }

    @ViewBuilder private func waiting(_ pairing: WorkspaceClient.Pairing) -> some View {
        if !HostAddress.isLoopback(pairing.url) { PairingCode(text: pairing.scanned(page: opening.page), label: ui("QR code for pairing a new device")) }
        PhoneGuide(link: pairing.url, setup: opening.setup, page: opening.page, session: session, explaining: $explaining)
            .multilineTextAlignment(.leading).padding(.top, 6).padding(.bottom, 4)
        Text(verbatim: pairing.code).fontDesign(.monospaced).tracking(2.24).pageText(28, 36, .semibold).textSelection(.enabled)
            .privacySensitive().accessibilityIdentifier("workspace.pairing-code")
        words(ui("Enter this code on the new device by \(ui.clock(pairing.expires)). It works once."))
    }

    @ViewBuilder private func used(_ name: String?) -> some View {
        VStack(spacing: 8) {
            GlyphIcon("check", size: 28).foregroundStyle(ComputerChip.Tone.on.ink)
                .frame(width: 56, height: 56).background(ComputerChip.Tone.on.fill, in: Circle())
            Text(verbatim: name.map { ui("\($0) is connected") } ?? ui("Your device is connected")).pageText(20, 26, .semibold)
                .fixedSize(horizontal: false, vertical: true).padding(.top, 4)
            words(ui("It can use OpenOx on this computer now. This code has been used, so it won’t work again.")).frame(maxWidth: 295)
        }
        .padding(.top, 8).padding(.bottom, 4).accessibilityElement(children: .combine).accessibilityIdentifier("workspace.pairing-used")
        renew(ui("Pair another device"), id: "pairing-another")
    }

    private func words(_ text: String) -> some View {
        Text(verbatim: text).pageText(14, 20).foregroundStyle(Theme.workspaceSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private func renew(_ title: String, id: String) -> some View {
        Button { Task { await create() } } label: { Text(verbatim: title).padding(.horizontal, 2) }
            .buttonStyle(PageButtonStyle()).fixedSize().disabled(creating).padding(.top, 6).accessibilityIdentifier("workspace.\(id)")
    }

    private func create() async {
        guard !creating else { return }
        creating = true
        defer { creating = false }
        do { stage = .waiting(try await client.createPairing()) }
        catch {
            session.accessFailed(error, from: client)
            stage = .ended(ui.error(error))
        }
    }

    private func follow() async {
        switch stage {
        case .waiting(let pairing):
            while true {
                do { try await Task.sleep(for: .milliseconds(1_500)) } catch { return }
                if pairing.expires <= .now { stage = .ended(ui("This code expired.")); return }
                do {
                    let result = try await client.pairingResult(pairing)
                    guard !Task.isCancelled else { return }
                    switch result.state {
                    case .waiting: continue
                    case .used: stage = .used(result.device?.name)
                    case .expired: stage = .ended(ui("This code expired."))
                    case .replaced: stage = .ended(ui("A newer code replaced this one."))
                    }
                    return
                } catch let failure as ComputerAPI.Failure where failure.status == 404 {
                    stage = .ended(ui("This code no longer works."))
                    return
                } catch { continue }
            }
        case .used:
            do { try await Task.sleep(for: .seconds(6)) } catch { return }
            if !creating { close() }
        case .ended: break
        }
    }
}

#if os(macOS)
private struct Capped: Layout {
    let limit: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(width: 420, height: min(limit, subviews.map { $0.sizeThatFits(ProposedViewSize(width: 420, height: nil)).height }.max() ?? 0))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for view in subviews { view.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size)) }
    }
}
#endif

private struct PairingCode: View {
    let label: String
    private let picture: CGImage?

    init(text: String, label: String) {
        self.label = label
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        picture = filter.outputImage.flatMap { image in
            let margin = CGFloat(Int(image.extent.width - 17) % 4) / 2
            return CIContext().createCGImage(image, from: image.extent.insetBy(dx: margin, dy: margin))
        }
    }

    var body: some View {
        if let picture {
            let side = 188 * CGFloat(picture.width) / CGFloat(picture.width + 4)
            Image(decorative: picture, scale: 1).interpolation(.none).resizable().frame(width: side, height: side)
                .frame(width: 188, height: 188).padding(10).background(.white, in: RoundedRectangle(cornerRadius: 16, style: .circular))
                .accessibilityElement().accessibilityLabel(label).accessibilityAddTraits(.isImage).privacySensitive()
                .accessibilityIdentifier("workspace.pairing-qr")
        }
    }
}
