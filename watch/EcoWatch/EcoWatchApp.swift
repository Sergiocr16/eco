import SwiftUI

@main
struct EcoWatchApp: App {
    @State private var store = EcoStore()

    init() { EcoFont.register() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(store)
                .tint(Palette.accent)
                .font(.eco(15))
        }
    }
}

enum Route: Hashable {
    case project(String)
    case group(id: String, project: String)
    case agent(String)
    case confirm(agentId: String, text: String)
    case voices
}

struct RootView: View {
    @Environment(EcoStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [Route] = []

    // El ensayo de voces (Opciones → Voz) no abre la pantalla de lectura.
    private var readingAgentId: String? {
        guard let id = store.speaker.speakingId, id != "preview" else { return nil }
        return id
    }

    var body: some View {
        switch store.phase {
        case .notConfigured:
            ScrollView { Text(L10n.notConfigured).font(.eco(14)).padding() }
        case .signedOut:
            SignInView()
        case .ready:
            NavigationStack(path: $path) {
                EcoLevelView(path: $path)
                    .navigationDestination(for: Route.self) { route in
                        destination(route)
                    }
            }
            .task { await store.pollLoop() }
            // También cuando lee sola la respuesta a un dictado, en cualquier pantalla.
            .fullScreenCover(isPresented: Binding(
                get: { readingAgentId != nil },
                set: { if !$0 { store.speaker.stop() } }
            )) {
                if let id = readingAgentId {
                    SpeakingView(agentId: id) { text in
                        store.speaker.stop()
                        path.append(.confirm(agentId: id, text: text))
                    }
                }
            }
            #if DEBUG
            .onAppear {
                path = Self.debugPath()
                if ProcessInfo.processInfo.arguments.contains("-EcoSpeaking"), let a = store.summary.agent("b1") {
                    store.speaker.speak(a.replyText ?? a.title, id: a.id)
                }
            }
            #endif
            .onChange(of: scenePhase) { old, phase in
                if phase == .active {
                    store.speaker.resumeIfStalled()
                    Task { await store.refresh() }
                } else if old == .active {
                    store.speaker.screenOff()
                }
            }
        }
    }

    @ViewBuilder private func destination(_ route: Route) -> some View {
        switch route {
        case .project(let name):
            ProjectLevelView(project: name, path: $path)
        case .group(let id, let project):
            GroupLevelView(groupId: id, project: project, path: $path)
        case .agent(let id):
            AgentDetailView(agentId: id, path: $path)
        case .confirm(let id, let text):
            ConfirmSendView(agentId: id, initialText: text, path: $path)
        case .voices:
            VoicePickerView()
        }
    }

    #if DEBUG
    // -EcoPath "p:aditum-jh,g:g1@aditum-jh,a:b1,c:b1=texto" abre esa ruta al arrancar (capturas del simulador).
    static func debugPath() -> [Route] {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-EcoPath"), i + 1 < args.count else { return [] }
        return args[i + 1].split(separator: ",").compactMap { part in
            let kv = part.split(separator: ":", maxSplits: 1).map(String.init)
            guard kv.count == 2 else { return nil }
            switch kv[0] {
            case "p": return .project(kv[1])
            case "g":
                let g = kv[1].split(separator: "@").map(String.init)
                return g.count == 2 ? .group(id: g[0], project: g[1]) : nil
            case "a": return .agent(kv[1])
            case "v": return .voices
            case "c":
                let c = kv[1].split(separator: "=", maxSplits: 1).map(String.init)
                return c.count == 2 ? .confirm(agentId: c[0], text: c[1]) : nil
            default: return nil
            }
        }
    }
    #endif
}
