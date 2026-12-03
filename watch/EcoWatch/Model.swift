import SwiftUI

// Lo que publica la app de escritorio en `watch/{uid}` (campo `json`), armado por
// el backend en GET /watch/summary.

enum AgentState: String, Codable, Sendable {
    case working
    case waitingPermission = "waiting_permission"
    case waitingInput = "waiting_input"
    case idle
    case offline
    case archived

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = AgentState(rawValue: raw) ?? .idle
    }

    // Te espera = terminó su turno o pide permiso: algo depende de vos.
    var needsYou: Bool { self == .waitingInput || self == .waitingPermission }
    // El dictado entra como un mensaje nuevo; con el agente ocupado o en un
    // diálogo de permiso el Enter caería donde no debe.
    var canDictate: Bool { self == .waitingInput || self == .idle || self == .offline }

    // Orden del anillo: lo que te espera primero.
    var rank: Int {
        switch self {
        case .waitingInput: return 0
        case .waitingPermission: return 1
        case .working: return 2
        case .idle: return 3
        case .offline: return 4
        case .archived: return 5
        }
    }
}

struct WatchAgent: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let project: String
    let group: String?
    let state: AgentState
    let color: String?
    let last: String?
    let updatedAt: Double?
    // Respuesta completa del último turno terminado (para leerla en voz alta) y cuándo se escribió (ISO 8601).
    var reply: String? = nil
    var lastAt: String? = nil
    // El mensaje anterior al último (otro turno), para no perder el hilo.
    var prev: String? = nil
    var prevAt: String? = nil
    // Última vez que se abrió en Eco (ms); ordena como la versión móvil.
    var opened: Double? = nil
    // Índice del color del proyecto en el grafo del escritorio (lo calcula el backend).
    var tone: Int? = nil

    var replyText: String? { reply ?? last }

    var replyDate: Date? { Self.date(lastAt) }
    // (última apertura, última actividad): mayor = más reciente.
    var recency: (Double, Double) { (opened ?? 0, updatedAt ?? 0) }
    var prevDate: Date? { Self.date(prevAt) }

    private static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}

struct WatchGroup: Codable, Hashable, Sendable {
    let id: String
    let name: String
}

struct WatchSummary: Codable, Sendable {
    var agents: [WatchAgent]
    var groups: [WatchGroup]

    static let empty = WatchSummary(agents: [], groups: [])
}

struct StateCounts: Hashable {
    var working = 0
    var waiting = 0
    var total = 0

    init(_ agents: [WatchAgent]) {
        for a in agents {
            total += 1
            if a.state == .working { working += 1 }
            if a.state.needsYou { waiting += 1 }
        }
    }
}

// Un nodo de cualquier nivel del grafo: proyecto, grupo o agente.
enum Node: Identifiable, Hashable {
    case project(name: String, agents: [WatchAgent])
    case group(id: String, name: String, project: String, agents: [WatchAgent])
    case agent(WatchAgent)

    var id: String {
        switch self {
        case .project(let name, _): return "p:\(name)"
        case .group(let id, _, let project, _): return "g:\(project):\(id)"
        case .agent(let a): return "a:\(a.id)"
        }
    }

    var title: String {
        switch self {
        case .project(let name, _): return name.isEmpty ? L10n.noProject : name
        case .group(_, let name, _, _): return name
        case .agent(let a): return a.title
        }
    }

    var agents: [WatchAgent] {
        switch self {
        case .project(_, let agents), .group(_, _, _, let agents): return agents
        case .agent(let a): return [a]
        }
    }

    var counts: StateCounts { StateCounts(agents) }

    var isAgent: Bool { if case .agent = self { true } else { false } }

    var projectColor: Color? {
        guard case .project(let name, let agents) = self else { return nil }
        return GraphLook.projectColor(tone: agents.first?.tone, name: name)
    }

    // Un proyecto o grupo vale lo que su agente abierto más recientemente.
    var recency: (Double, Double) { agents.map(\.recency).max { $0 < $1 } ?? (0, 0) }
}

private func newestFirst(_ a: Node, _ b: Node) -> Bool {
    a.recency != b.recency ? a.recency > b.recency : a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
}

extension WatchSummary {
    // Todo en el orden de la versión móvil de Eco: lo último que abriste arriba.
    var projects: [Node] {
        Dictionary(grouping: agents, by: \.project)
            .map { Node.project(name: $0.key, agents: $0.value) }
            .sorted(by: newestFirst)
    }

    // Hijos de un proyecto: sus grupos y sus agentes sueltos, mezclados por última apertura.
    func children(ofProject name: String) -> [Node] {
        let mine = agents.filter { $0.project == name }
        var nodes: [Node] = []
        let grouped = Dictionary(grouping: mine.filter { $0.group != nil }, by: { $0.group! })
        for (gid, members) in grouped {
            let gname = groups.first { $0.id == gid }?.name ?? gid
            nodes.append(.group(id: gid, name: gname, project: name, agents: members))
        }
        nodes += mine.filter { $0.group == nil }.map { .agent($0) }
        return nodes.sorted(by: newestFirst)
    }

    func children(ofGroup id: String, project: String) -> [Node] {
        agents.filter { $0.group == id && $0.project == project }
            .map { Node.agent($0) }
            .sorted(by: newestFirst)
    }

    func agent(_ id: String) -> WatchAgent? { agents.first { $0.id == id } }
}
