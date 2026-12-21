import SwiftUI

enum WorkspacePlusAction: String {
    case menu, camera, photos, files, talk, videos, services, model
}

struct WorkspacePlusSheet: View {
    let session: WorkspaceSession
    @Binding var action: WorkspacePlusAction?
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduced
    @GestureState private var drag: CGFloat = 0
    @State private var model: WorkspaceClient.ModelOption?
    @State private var unavailable = false

    private var visible: Bool { action == .menu }
    private let surface = Color(light: 0xFFFFFF, dark: 0x2C2C2E)
    private var canAttach: Bool { session.destination != nil && session.files.count < WorkspaceClient.Attachment.limit }
    private var animation: Animation { reduced ? .easeOut(duration: 0.12) : .spring(duration: 0.44, bounce: 0.06) }

    var body: some View {
        ZStack(alignment: .bottom) {
            if visible {
                Button { select(nil) } label: {
                    Color.black.opacity(0.32).ignoresSafeArea().contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Close"))
                .accessibilityIdentifier("workspace.dismiss-attachments")
                .keyboardShortcut(.cancelAction)
                .transition(.opacity)
                sheet
                    .transition(reduced ? .opacity : .move(edge: .bottom))
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { select(nil) }
                    .background { WorkspaceDismissKeys { select(nil) } }
            }
        }
        .ignoresSafeArea(.keyboard)
        .animation(animation, value: visible)
        .sensoryFeedback(.selection, trigger: visible)
    }

    private var sheet: some View {
        VStack(spacing: 0) {
            Button { select(nil) } label: {
                ZStack(alignment: .top) {
                    Capsule().fill(Color.secondary.opacity(0.38)).frame(width: 36, height: 5).padding(.top, 7)
                    Text(String(localized: "Photo library", defaultValue: "Library"))
                        .font(.subheadline).foregroundStyle(Theme.secondaryText)
                        .padding(.top, 24).padding(.bottom, 10)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(WorkspacePress())
            .accessibilityLabel(String(localized: "Close"))
            .accessibilityIdentifier("workspace.dismiss-attachments-grip")
            .gesture(pullDown)
            ViewThatFits(in: .vertical) {
                choices.fixedSize(horizontal: false, vertical: true).simultaneousGesture(pullDown)
                ScrollView { choices }
            }
        }
        .padding(.horizontal, 16).padding(.bottom, 12)
        .background {
            UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24)
                .fill(Color(light: 0xF2F2F7, dark: 0x1C1C1E)).ignoresSafeArea(edges: .bottom)
        }
        .offset(y: drag)
        .animation(drag == 0 ? animation : nil, value: drag)
        .task(id: session.route) { await loadModel() }
    }

    private var pullDown: some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .updating($drag) { value, offset, _ in offset = max(0, value.translation.height) }
            .onEnded { value in
                if value.translation.height > 80 || value.predictedEndTranslation.height > 170 { select(nil) }
            }
    }

    private var choices: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                tile(.camera, String(localized: "Camera"), "camera")
                tile(.photos, String(localized: "Photos"), "photo")
            }
            if !canAttach {
                Text(verbatim: (session.destination == nil ? WorkspaceClient.Issue.route : .attachment).localizedDescription)
                    .font(.callout).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 0) {
                row(.files, String(localized: "Add files"), "paperclip", enabled: canAttach)
                if session.index?.talk == true && session.index?.voiceInput == true && session.stagedServices.isEmpty && !session.needsServiceCheck {
                    row(.talk, String(localized: "Talk"), "mic", enabled: session.destination != nil && session.chat?.pendingPrompt == nil)
                }
                row(.videos, String(localized: "Add videos"), "play.circle", enabled: canAttach)
                if session.offersServices {
                    row(.services, String(localized: "Services"), "powerplug", enabled: session.destination != nil && !session.needsServiceCheck)
                }
                if session.index?.modelChoice == true {
                    row(.model, String(localized: "Model"), "sparkles", detail: modelName)
                }
            }
            .background(surface, in: RoundedRectangle(cornerRadius: 20))
        }
    }

    private func select(_ choice: WorkspacePlusAction?) {
        guard visible else { return }
        action = choice
    }

    private func tile(_ choice: WorkspacePlusAction, _ title: String, _ icon: String) -> some View {
        Button { select(choice) } label: {
            Image(systemName: icon).font(.system(size: 19, weight: .medium)).accessibilityHidden(true)
                .frame(width: 68, height: 68)
                .background(surface, in: RoundedRectangle(cornerRadius: 18))
                .contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).accessibilityLabel(title)
        .accessibilityIdentifier("workspace.attach.\(choice.rawValue)")
        .disabled(!canAttach).opacity(canAttach ? 1 : 0.45)
    }

    private func row(_ choice: WorkspacePlusAction, _ title: String, _ icon: String, enabled: Bool = true, detail: String? = nil) -> some View {
        let stacked = textSize >= .xxLarge
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return Button { select(choice) } label: {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 19)).frame(width: 22).accessibilityHidden(true)
                layout {
                    Text(verbatim: title).font(.body).layoutPriority(1)
                    if let detail {
                        Text(verbatim: detail).font(.subheadline).foregroundStyle(Theme.secondaryText)
                            .lineLimit(stacked ? nil : 2).multilineTextAlignment(stacked ? .leading : .trailing)
                            .frame(maxWidth: .infinity, alignment: stacked ? .leading : .trailing)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .multilineTextAlignment(.leading).padding(.vertical, 6).padding(.horizontal, 18)
            .frame(minHeight: 52).contentShape(Rectangle())
        }
        .buttonStyle(WorkspacePress()).disabled(!enabled).opacity(enabled ? 1 : 0.45)
        .accessibilityIdentifier("workspace.attach.\(choice.rawValue)")
        .overlay(alignment: .top) { if choice != .files { Divider().padding(.leading, 54) } }
    }

    private var modelName: String? {
        guard let route = session.route else { return nil }
        guard let model, model.matches(route), !unavailable else {
            return unavailable ? route.modelId + " · " + String(localized: "Unavailable") : route.modelId
        }
        let level = route.thinkingLevel.flatMap { $0 == "off" ? nil : WorkspaceClient.modelLevelName($0, levels: model.levels) }
        return [model.name, level, model.connection].compactMap { $0 }.joined(separator: " · ")
    }

    private func loadModel() async {
        model = nil
        unavailable = false
        guard let client = session.client, session.index?.modelChoice == true, let route = session.route else { return }
        do {
            let catalog = try await client.models()
            guard !Task.isCancelled, visible, session.uses(client), session.route == route else { return }
            model = catalog.choices.first { $0.matches(route) }
            unavailable = model == nil || model?.unavailable == true
        } catch {
            guard !Task.isCancelled, visible, session.uses(client) else { return }
            session.accessFailed(error, from: client)
            unavailable = true
        }
    }
}
