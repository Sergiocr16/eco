import Foundation
import Observation
import WatchKit

@MainActor
@Observable
final class EcoStore {
    enum Phase { case notConfigured, signedOut, ready }
    enum SendState: Equatable { case idle, sending, delivered, failed(String) }
    enum SpeechError: Error { case unavailable, failed(String?), timeout }

    private(set) var phase: Phase
    private(set) var summary: WatchSummary = .empty
    private(set) var publishedAt: Date?
    private(set) var lastError: String?
    private(set) var signingIn = false
    var sendState: SendState = .idle
    // Agentes a los que les dictaste y cuya respuesta todavía no llegó: cuando
    // termine el turno se lee sola, como una conversación.
    private(set) var awaiting: [String: Date] = [:]
    // Agente en pantalla: mientras lo mirás se consulta más seguido para ver su mensaje al día.
    var viewing: String? {
        didSet { if viewing != nil, viewing != oldValue { Task { await refresh() } } }
    }
    @ObservationIgnored private var preloaded: [String: (lastAt: String, voice: String, parts: [Data])] = [:]
    @ObservationIgnored private var preloadOrder: [String] = []
    let speaker = Speaker()
    var readAloud: Bool = UserDefaults.standard.bool(forKey: "readAloud") {
        didSet { UserDefaults.standard.set(readAloud, forKey: "readAloud") }
    }

    private var session: Session?
    private let client: FirebaseClient?
    private let demo: Bool

    static let pollInterval: Duration = .seconds(10)
    static let replyPollInterval: Duration = .seconds(3)
    // Un turno largo sigue siendo una respuesta esperada; más allá de esto se olvida.
    static let awaitingMax: TimeInterval = 30 * 60
    // Sin publicación en este rato, la Mac está cerrada, dormida o sin el interruptor.
    static let staleAfter: TimeInterval = 180
    // Sin el primer tramo en este rato, la Mac está cerrada o el servidor de voz no responde.
    static let speechFirstPartTimeout: TimeInterval = 15
    static let speechMaxDuration: TimeInterval = 240
    // ~5 min de audio (~2,5 MB). Uno más largo no se guarda en memoria: se baja al escuchar.
    static let preloadMaxParts = 8

    init() {
        #if DEBUG
        demo = ProcessInfo.processInfo.arguments.contains("-EcoDemo")
        #else
        demo = false
        #endif
        client = FirebaseConfig.current.map { FirebaseClient(config: $0) }
        defer { speaker.serverSpeech = { [unowned self] text, voice, id in self.serverSpeech(text, voice: voice, agentId: id) } }
        #if DEBUG
        if demo {
            phase = .ready
            summary = DemoData.summary
            publishedAt = Date()
            return
        }
        #endif
        if client == nil {
            phase = .notConfigured
        } else if let saved = Keychain.load() {
            session = saved
            phase = .ready
        } else {
            phase = .signedOut
        }
    }

    var isStale: Bool {
        guard let publishedAt else { return false }
        return Date().timeIntervalSince(publishedAt) > Self.staleAfter
    }

    func signIn(email: String, password: String) async {
        guard let client else { return }
        signingIn = true
        lastError = nil
        defer { signingIn = false }
        do {
            let s = try await client.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password)
            session = s
            Keychain.save(s)
            phase = .ready
            await refresh()
        } catch FirebaseError.invalidCredentials {
            lastError = L10n.badCredentials
        } catch {
            lastError = L10n.network
        }
    }

    func signOut() {
        speaker.stop()
        awaiting = [:]
        Keychain.delete()
        session = nil
        summary = .empty
        publishedAt = nil
        phase = client == nil ? .notConfigured : .signedOut
    }

    func pollLoop() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(for: awaiting.isEmpty && viewing == nil ? Self.pollInterval : Self.replyPollInterval)
        }
    }

    func refresh() async {
        guard !demo, phase == .ready, let client else { return }
        do {
            let s = try await validSession()
            let (summary, at) = try await client.fetchSummary(s)
            self.summary = summary
            publishedAt = at
            lastError = nil
            checkReplies()
            if let viewing { await preloadAudio(viewing) }
        } catch FirebaseError.notFound {
            summary = .empty
            publishedAt = nil
            lastError = L10n.noData
        } catch FirebaseError.sessionExpired {
            signOut()
        } catch {
            lastError = L10n.network
        }
    }

    // Manda el dictado y espera a que la Mac lo resuelva (máx. ~25 s).
    func send(_ text: String, to agent: WatchAgent) async {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        sendState = .sending
        // La respuesta anterior es de antes de que dictaras: cualquier mensaje posterior a esto es la nueva.
        let sentAt = Date()
        #if DEBUG
        if demo {
            try? await Task.sleep(for: .seconds(1.2))
            sendState = .delivered
            awaiting[agent.id] = sentAt
            demoReply(to: agent, after: clean)
            return
        }
        #endif
        guard let client else { sendState = .failed(L10n.sendError(nil)); return }
        do {
            let s = try await validSession()
            let name = try await client.createCommand(s, bubbleId: agent.id, text: String(clean.prefix(4000)))
            for _ in 0..<25 {
                try await Task.sleep(for: .seconds(1))
                switch try await client.commandStatus(try await validSession(), name: name) {
                case .pending: continue
                case .delivered:
                    sendState = .delivered
                    awaiting[agent.id] = sentAt
                    await refresh()
                    return
                case .failed(let code):
                    sendState = .failed(L10n.sendError(code))
                    return
                }
            }
            sendState = .failed(L10n.sendError("timeout"))
        } catch FirebaseError.sessionExpired {
            signOut()
        } catch {
            sendState = .failed(L10n.network)
        }
    }

    func isAwaiting(_ id: String) -> Bool { awaiting[id] != nil }

    // Audio de la voz del servidor por tramos, en orden. Primero el que la Mac ya
    // pregeneró para la última respuesta del agente; si no está, se pide.
    func serverSpeech(_ text: String, voice: String, agentId: String) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { cont in
            let task = Task { @MainActor in
                var requested: String?
                do {
                    guard !demo, let client else { throw SpeechError.unavailable }
                    let lastAt = summary.agent(agentId)?.lastAt
                    if let lastAt, let pre = preloaded[agentId], pre.lastAt == lastAt, pre.voice == voice {
                        for part in pre.parts { cont.yield(part) }
                        cont.finish()
                        return
                    }
                    let audioName = client.audioDocName(try await validSession(), bubbleId: agentId)
                    if let lastAt, let st = try? await client.speechStatus(try await validSession(), name: audioName),
                       st.lastAt == lastAt, st.voice == voice, st.status == "working" || st.status == "done" {
                        try await streamParts(name: audioName, client: client, into: cont)
                    } else {
                        let created = try await client.createSpeech(try await validSession(), text: String(text.prefix(20_000)), voice: voice)
                        requested = created
                        try await streamParts(name: created, client: client, into: cont)
                    }
                    cont.finish()
                } catch {
                    // Dejaste de escuchar o no llegó a tiempo: la Mac no sigue generando el resto.
                    if let requested, let client, let s = try? await validSession() {
                        if Task.isCancelled || error is SpeechError { await client.cancelSpeech(s, name: requested) }
                    }
                    cont.finish(throwing: error)
                }
            }
            cont.onTermination = { _ in task.cancel() }
        }
    }

    private func streamParts(name: String, client: FirebaseClient,
                             into cont: AsyncThrowingStream<Data, Error>.Continuation) async throws {
        let started = Date()
        var next = 0
        while true {
            let st = try await client.speechStatus(try await validSession(), name: name)
            while next < st.parts {
                cont.yield(try await client.speechPart(try await validSession(), name: name, index: next))
                next += 1
            }
            if st.status == "failed" || st.status == "expired" { throw SpeechError.failed(st.error) }
            if st.status == "done" { return }
            let waited = Date().timeIntervalSince(started)
            if (next == 0 && waited > Self.speechFirstPartTimeout) || waited > Self.speechMaxDuration { throw SpeechError.timeout }
            try await Task.sleep(for: .milliseconds(600))
        }
    }

    // Al abrir un agente se baja el audio que la Mac ya generó: Escuchar suena al instante.
    private func preloadAudio(_ agentId: String) async {
        guard !demo, let client, let agent = summary.agent(agentId), agent.state != .working,
              let lastAt = agent.lastAt, let voice = Speaker.serverVoice(for: "es") else { return }
        if let pre = preloaded[agentId], pre.lastAt == lastAt, pre.voice == voice { return }
        do {
            let name = client.audioDocName(try await validSession(), bubbleId: agentId)
            let st = try await client.speechStatus(try await validSession(), name: name)
            guard st.status == "done", st.lastAt == lastAt, st.voice == voice, st.parts > 0,
                  st.parts <= Self.preloadMaxParts else { return }
            var parts: [Data] = []
            for i in 0..<st.parts { parts.append(try await client.speechPart(try await validSession(), name: name, index: i)) }
            preloaded[agentId] = (lastAt, voice, parts)
            preloadOrder.removeAll { $0 == agentId }
            preloadOrder.append(agentId)
            while preloadOrder.count > 3 { preloaded[preloadOrder.removeFirst()] = nil }
        } catch {
            // Sin audio pregenerado todavía: Escuchar lo pide en el momento.
        }
    }

    // Una respuesta nueva = el agente volvió a esperar y su último mensaje es posterior al envío.
    private func checkReplies() {
        for (id, sentAt) in awaiting {
            guard let a = summary.agent(id), Date().timeIntervalSince(sentAt) < Self.awaitingMax else {
                awaiting[id] = nil
                continue
            }
            guard a.state != .working, let at = a.replyDate, at > sentAt, let text = a.replyText else { continue }
            awaiting[id] = nil
            WKInterfaceDevice.current().play(.notification)
            if readAloud { speaker.speak(text, id: id) }
        }
    }

    private func validSession() async throws -> Session {
        guard let client, let current = session else { throw FirebaseError.sessionExpired }
        if current.isFresh { return current }
        let next = try await client.refresh(current)
        session = next
        Keychain.save(next)
        return next
    }

    #if DEBUG
    private func demoReply(to agent: WatchAgent, after text: String) {
        setDemoState(agent.id, .working, reply: nil)
        Task {
            try? await Task.sleep(for: .seconds(4))
            setDemoState(agent.id, .waitingInput, reply: DemoData.reply(to: text))
            checkReplies()
        }
    }

    private func setDemoState(_ id: String, _ state: AgentState, reply: String?) {
        guard let i = summary.agents.firstIndex(where: { $0.id == id }) else { return }
        let a = summary.agents[i]
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(1))
        summary.agents[i] = WatchAgent(id: a.id, title: a.title, project: a.project, group: a.group, state: state,
                                       color: a.color, last: reply ?? a.last, updatedAt: a.updatedAt,
                                       reply: reply ?? a.reply, lastAt: reply == nil ? a.lastAt : at,
                                       prev: reply == nil ? a.prev : a.reply, prevAt: reply == nil ? a.prevAt : a.lastAt, tone: a.tone)
    }
    #endif
}
