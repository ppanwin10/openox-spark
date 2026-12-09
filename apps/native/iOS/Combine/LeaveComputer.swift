// Decision 0083 (part 3a): leaving a computer, in builds with This iPhone (0068's 5.12, without Keep a copy). Its chats and data stay on the computer. With
// Also remove (on), the app first removes this iPhone's own device there, so its sign-in stops working; then it forgets the computer and opens This iPhone,
// another computer, or the first screen.
import OSLog
import SwiftUI

@MainActor
enum LeaveComputer {
    /// Leave takes the place of Remove from This App for a computer, in builds with This iPhone.
    static func offered(_ host: HostRecord) -> Bool { PhoneCore.enabled && host.kind == .remote }

    /// This iPhone's device on the computer, removed with the Host's own `DELETE /api/devices/{id}`. True when it's gone there (or was already: signed
    /// out, or removed); false when the computer couldn't be asked, so it's still listed there.
    static func removeDevice(_ host: HostRecord) async -> Bool {
        let api = await ComputerAPI.of(host)
        do {
            guard let current = try await api.object("GET", "/api/devices", timeout: 10)["current"] as? String else { return false }
            _ = try await api.request("DELETE", "/api/devices/\(ComputerAPI.segment(current))", timeout: 10)
            Log.workspace.info("leave: this device removed on host=\(host.address, privacy: .public)")
            return true
        } catch let failure as ComputerAPI.Failure where failure.status == 401 || failure.status == 404 {
            Log.workspace.info("leave: nothing to remove on host=\(host.address, privacy: .public) status=\(failure.status)")
            return true
        } catch {
            Log.workspace.warning("leave: device still listed on host=\(host.address, privacy: .public): \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    /// A combine with this computer that hasn't finished (part 2's job, kept across launches), by its record or, paired again since, its address.
    static func unfinished(_ host: HostRecord) -> CombineJob? {
        guard let job = CombineJob.load() else { return nil }
        if job.host == host.id { return job }
        if let origin = job.origin, HostAddress.sameOrigin(origin, host.origin) { return job }
        return nil
    }

    /// Leave cancels it first, as the Combine sheet's Cancel does: the import goes from the computer (what a stopped commit made is taken back), and the
    /// reminders held here come back. A computer that doesn't answer: Cancel waits, as there, and once it's left the app settles the job (a copy that
    /// hadn't reached the commit gives the reminders back; a commit it can't tell about is asked about). False when the commit had gone through: then
    /// nothing is left, and the combine is finished here instead.
    static func cancelCombine(_ start: CombineJob, on host: HostRecord) async -> Bool {
        var job = start
        do {
            let answer = try await (await ComputerAPI.of(host)).object("DELETE", "/api/combine/imports/\(job.importID)", timeout: 10)
            try? await CombineFlow.settle(job, answer["reminders"] as? [String: Any])
            CombineJob.clear()
            Log.workspace.info("leave: combining cancelled first import=\(job.importID, privacy: .public)")
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_unknown" {
            try? await CombineFlow.settle(job, nil)
            CombineJob.clear()
        } catch let failure as ComputerAPI.Failure where failure.code == "combine_state" {
            // It went through: marked as a Cancel that came too late, so the app finishes it straight to Done (which says Undo is on the computer), never
            // to "Combining didn't finish", whose Cancel would finish it too.
            job.cancel = true
            job.save()
            Log.workspace.info("leave: combining had gone through import=\(job.importID, privacy: .public)")
            return false
        } catch {
            if job.stage == .staging, job.held != nil {
                try? await CombineFlow.settle(job, nil)
                job.held = nil
                job.upcoming = nil
            }
            job.cancel = true
            job.save()
            Log.workspace.info("leave: combining's cancel waits import=\(job.importID, privacy: .public)")
        }
        return true
    }

    /// The computer goes from this app: its sign-in and storage here. A backup This iPhone combined into it is then kept until the person deletes it
    /// (part 2a's rule for a computer that's gone).
    static func forget(_ host: HostRecord, stillListed: Bool, copied: Bool = false, model: AppModel) async {
        await model.remove(host)
        Log.workspace.info("leave: host=\(host.address, privacy: .public) removed from this app")
        if stillListed {
            model.show(String(localized: "\(host.name) can't be reached, so this iPhone is still listed there. Remove it on the Computer tab when it's back."))
        } else if copied {
            model.show(String(localized: "This iPhone has a copy of \(host.name). You can undo it in Settings › Data controls for 7 days."))
        }
        await CombineCenter.shared.activated()
    }
}

/// "Leave {computer}?", from the Hosts list's menu or the computer's Settings › Host and connections. Part 3b: with Keep a copy, the copy's preview and
/// progress take the sheet first, and Leave goes on once it's done.
struct LeaveView: View {
    let host: HostRecord
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var removeDevice = true
    @State private var keep = false
    @State private var leaving = false
    /// A combine with this computer that hasn't finished: Leave cancels it.
    @State private var unfinished = false
    /// Half height, unless there's more to read (an unfinished combine's warning too) or the copy has moved on to its own pages.
    @State private var detent = PresentationDetent.medium
    @State private var copy: KeepCopy

    init(host: HostRecord) {
        self.host = host
        _copy = State(initialValue: KeepCopy(host: host))
    }

    var body: some View {
        Group {
            switch copy.step {
            case .choose: choose
            case .preview: KeepCopyPreview(copy: copy, confirm: { copy.start { await leave(copied: true) } }, leave: { Task { await leave(copied: false) } })
            case .copying, .paused: KeepCopyProgress(copy: copy)
            case .unfinished:
                page(title: String(localized: "Keeping a copy of \(host.name) didn't finish"),
                     body: String(localized: "Continue copies only what's missing. Cancel removes what was copied.")) {
                    Button(String(localized: "Continue")) { copy.resume { await leave(copied: true) } }
                        .buttonStyle(PillButtonStyle()).disabled(copy.working).accessibilityIdentifier("keep.continue")
                    Button(String(localized: "Cancel")) { copy.cancel() }
                        .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(copy.working).accessibilityIdentifier("keep.cancel-unfinished")
                }
            case .failed(let reason):
                page(title: String(localized: "The copy didn't finish"), body: reason) {
                    Button(String(localized: "Try again")) { copy.resume { await leave(copied: true) } }
                        .buttonStyle(PillButtonStyle()).disabled(copy.working).accessibilityIdentifier("keep.retry")
                    Button(String(localized: "Cancel")) { copy.cancel() }
                        .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(copy.working).accessibilityIdentifier("keep.cancel-failed")
                }
            }
        }
        .presentationDetents(copy.step == .choose ? [.medium, .large] : [.large], selection: $detent)
        .onChange(of: copy.step) { _, step in if step != .choose { detent = .large } }
        .presentationDragIndicator(.visible)
        // Not while something's at work; a copy that didn't finish is found again when Leave opens next time.
        .interactiveDismissDisabled(leaving || copy.working)
        .onAppear {
            unfinished = LeaveComputer.unfinished(host) != nil
            if unfinished { detent = .large }
        }
        .task { await copy.check(model: model) }
    }

    private var choose: some View {
        ScrollView {
            VStack(spacing: 14) {
                Text(String(localized: "Leave \(host.name)?"))
                    .font(.title2.weight(.bold)).foregroundStyle(Theme.text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("leave.title")
                Text(String(localized: "Your chats and data stay on \(host.name)."))
                    .font(.body).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                if unfinished {
                    Label(String(localized: "Combining with \(host.name) isn't finished. Leaving cancels it, unless it has already finished there."),
                          systemImage: "exclamationmark.triangle")
                        .font(.callout).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("leave.unfinished")
                }
                keepRow
                Toggle(String(localized: "Also remove this iPhone from \(host.name)"), isOn: $removeDevice)
                    .font(.body).foregroundStyle(Theme.text)
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .disabled(leaving)
                    .accessibilityIdentifier("leave.remove-device")
                VStack(spacing: 10) {
                    Button(leaving || copy.working ? String(localized: "Leaving…") : String(localized: "Leave")) { begin() }
                        .buttonStyle(PillButtonStyle(kind: .destructive)).disabled(leaving || copy.working).accessibilityIdentifier("leave.confirm")
                    Button(String(localized: "Cancel")) { dismiss() }
                        .buttonStyle(PillButtonStyle(kind: .secondary)).disabled(leaving || copy.working).accessibilityIdentifier("leave.cancel")
                }
                .padding(.top, 12)
            }
            .padding(Theme.edge)
            .padding(.top, 12)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }

    /// Keep a copy: off; greyed with why when it can't be made.
    @ViewBuilder private var keepRow: some View {
        let why: String? = switch copy.offer {
        case .unreachable: String(localized: "\(host.name) can't be reached, so a copy can't be made now.")
        case .unsupported: String(localized: "Update OpenOx on \(host.name) to keep a copy.")
        case .phoneOutdated: String(localized: "Update OpenOx on this iPhone to keep a copy.")
        case .noPhone: String(localized: "Start on this iPhone first, then keep a copy.")
        case .phoneAway: String(localized: "Use this iPhone's own OpenOx again first (Hosts › On this iPhone).")
        case .busy(let other): String(localized: "The copy of \(other) didn't finish. Continue or cancel it first (Leave \(other)).")
        case .empty: String(localized: "There's nothing on \(host.name) to copy.")
        case .checking, .available: nil
        }
        let what = copy.offer.isAvailable ? String(localized: "Chats, memory, goals, to-dos and skills. You'll see them before anything's copied.") : nil
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: copy.offer.isAvailable ? $keep : .constant(false)) {
                HStack(spacing: 8) {
                    Text(keepLabel)
                    if copy.offer == .checking { ProgressView().controlSize(.small) }
                }
            }
            .font(.body).foregroundStyle(Theme.text)
            .disabled(!copy.offer.isAvailable || leaving)
            .accessibilityIdentifier("leave.keep")
            if let why { Text(why).font(.footnote).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("leave.keep-why") }
            if let what { Text(what).font(.footnote).foregroundStyle(Theme.secondaryText).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("leave.keep-what") }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var keepLabel: String {
        guard case .available(let bytes) = copy.offer else { return String(localized: "Keep a copy on this iPhone") }
        if bytes < 1_000_000 { return String(localized: "Keep a copy on this iPhone (under 1 MB)") }
        // No more than 1 GB comes (the newest chats first); the preview lists what stays.
        let shown = bytes >= 1 << 30 ? 1_000_000_000 : bytes
        return String(localized: "Keep a copy on this iPhone (about \(ByteCountFormatter.string(fromByteCount: shown, countStyle: .file)))")
    }

    private func page<Actions: View>(title: String, body: String, @ViewBuilder actions: () -> Actions) -> some View {
        ScrollView {
            VStack(spacing: 14) {
                Text(title).font(.title2.weight(.bold)).foregroundStyle(Theme.text).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                Text(body).font(.body).foregroundStyle(Theme.secondaryText).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("keep.reason")
                VStack(spacing: 10) { actions() }.padding(.top, 12)
            }
            .padding(Theme.edge)
            .padding(.top, 24)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
    }

    /// With Keep a copy, its preview first (Leave goes on once the copy is done); otherwise Leave now. A combine with this computer that isn't finished is
    /// cancelled first, as Leave does, so the copy doesn't bring back what it had sent there.
    private func begin() {
        guard keep && copy.offer.isAvailable else { Task { await leave(copied: false) }; return }
        guard let job = LeaveComputer.unfinished(host) else { copy.showPreview(); return }
        leaving = true
        let host = host, model = model
        Task {
            let cancelled = await LeaveComputer.cancelCombine(job, on: host)
            leaving = false
            guard cancelled else {
                // It went through meanwhile: it's finished here (the Combine sheet), and the computer stays.
                model.sheet = nil
                dismiss()
                await CombineCenter.shared.activated()
                return
            }
            unfinished = LeaveComputer.unfinished(host) != nil
            // Its Cancel waits for the computer to answer: no copy until it has.
            if unfinished { copy.offer = .unreachable } else { copy.showPreview() }
        }
    }

    /// The device first (the computer must still be in the app to ask it). Then the sheets close (this one, and the Hosts list it may be over) before the
    /// computer goes, so the person sees where the app opens, with the message if there is one, and this sheet never shows empty.
    private func leave(copied: Bool) async {
        leaving = true
        let host = host, removeDevice = removeDevice, model = model
        Log.workspace.info("leave asked host=\(host.address, privacy: .public) removeDevice=\(removeDevice) copied=\(copied)")
        if !copied { await copy.discard() }
        if let job = LeaveComputer.unfinished(host), !(await LeaveComputer.cancelCombine(job, on: host)) {
            // It went through meanwhile: it's finished here (the Combine sheet), and the computer stays.
            model.sheet = nil
            dismiss()
            await CombineCenter.shared.activated()
            return
        }
        let stillListed = removeDevice ? !(await LeaveComputer.removeDevice(host)) : false
        model.sheet = nil
        dismiss()
        await LeaveComputer.forget(host, stillListed: stillListed, copied: copied, model: model)
    }
}
