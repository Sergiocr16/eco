#if DEBUG
import Foundation

// Datos de ejemplo para el simulador (argumento de arranque -EcoDemo).
enum DemoData {
    private static func a(_ id: String, _ title: String, _ project: String, _ state: AgentState, group: String? = nil, last: String? = nil) -> WatchAgent {
        WatchAgent(id: id, title: title, project: project, group: group, state: state, color: nil, last: last, updatedAt: nil, reply: last,
                   lastAt: last == nil ? nil : ISO8601DateFormatter().string(from: Date().addingTimeInterval(-240)),
                   prev: last == nil ? nil : "Revisé el cálculo actual: el IVA se aplicaba sobre el total del recibo, incluidos los rubros exentos. Lo cambio para que solo tome los gravados.",
                   prevAt: last == nil ? nil : ISO8601DateFormatter().string(from: Date().addingTimeInterval(-900)))
    }

    static func reply(to text: String) -> String {
        "Listo. Hice lo que pediste: \"\(text)\". Abrí el PR #482 contra develop, los tests pasan y el lint está limpio. ¿Querés que lo pase a revisión o sigo con el siguiente ticket?"
    }

    static let summary = WatchSummary(
        agents: [
            a("b1", "Hotfix TAR-1316 — IVA agua", "aditum-jh", .waitingInput, last: "Listo el cálculo sobre rubros gravados. Los tests pasan. ¿Abro el PR contra develop?"),
            a("b2", "Hotfix TAR-1445 — Diferencial cambiario", "aditum-jh", .waitingPermission, last: "Voy a correr ./mvnw test -Dtest=Diferencial* para validar el redondeo."),
            a("b3", "Revisión tests", "aditum-jh", .working, group: "g1"),
            a("b4", "Revisión UI", "aditum-jh", .working, group: "g1"),
            a("b5", "Revisión seguridad", "aditum-jh", .idle, group: "g1", last: "Sin hallazgos críticos en el módulo de pagos."),
            a("b6", "Revisión lógica contable", "aditum-jh", .idle, group: "g1"),
            a("b7", "Production", "aditum-jh", .idle),
            a("b8", "Cuotas extraordinarias", "aditum-jh", .working),
            a("b9", "Hotfix TAR-1502", "aditum-jh", .offline),
            a("b10", "Reporte de morosidad", "aditum-jh", .offline),
            a("b11", "Rediseño v2", "eco", .waitingInput, last: "Listo: el buscador ya filtra grupos y agentes sueltos. ¿Sigo con archivados?"),
            a("b12", "App del reloj", "eco", .working),
            a("b13", "Grafo 3D", "eco", .working),
            a("b14", "Tailnet", "eco", .idle),
            a("b15", "Release Windows", "eco", .idle),
            a("b16", "Formulario de visitas", "aditum-web", .waitingInput, last: "El formulario ya valida la placa. ¿Lo pruebo en staging?"),
            a("b17", "Landing", "aditum-web", .idle),
            a("b18", "SEO", "aditum-web", .idle),
            a("b19", "Accesibilidad", "aditum-web", .idle),
            a("b20", "Lector de tarjetas", "aditum-gate", .idle),
            a("b21", "Firmware 2.3", "aditum-gate", .idle),
            a("b22", "Logs de acceso", "aditum-gate", .offline),
            a("b23", "Edge to edge", "aditum-android", .idle),
            a("b24", "Push", "aditum-android", .idle),
            a("b25", "Login biométrico", "aditum-android", .offline),
            a("b26", "Widgets", "aditum-android", .offline),
            a("b27", "Deep link push", "aditum-ios", .idle),
            a("b28", "Live Activities", "aditum-ios", .offline),
            a("b29", "Watch", "aditum-ios", .offline),
            a("b30", "Siri", "aditum-ios", .offline),
        ],
        groups: [WatchGroup(id: "g1", name: "Revisión TAR-1432")]
    )
}
#endif
