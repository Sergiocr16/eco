import Foundation

// La app habla español o inglés según el idioma del reloj, como Eco.
enum L10n {
    static let isSpanish = Locale.preferredLanguages.first?.hasPrefix("es") ?? true
    private static func t(_ es: String, _ en: String) -> String { isSpanish ? es : en }

    static let appName = "Eco"
    static let noProject = t("Sin proyecto", "No project")
    static let email = t("Correo", "Email")
    static let password = t("Contraseña", "Password")
    static let signIn = t("Entrar", "Sign in")
    static let signOut = t("Cerrar sesión", "Sign out")
    static let notConfigured = t("Falta configurar Firebase: corré watch/scripts/configure.sh y volvé a compilar.", "Firebase is not configured: run watch/scripts/configure.sh and rebuild.")
    static let badCredentials = t("Correo o contraseña incorrectos", "Wrong email or password")
    static let network = t("Sin conexión", "No connection")
    static let noData = t("Todavía no hay datos. Activá \"Apple Watch\" en Eco → Ajustes → General.", "No data yet. Turn on \"Apple Watch\" in Eco → Settings → General.")
    static let stale = t("Eco no está publicando", "Eco is not publishing")
    static let lastMessage = t("Último mensaje", "Last message")
    static let previousMessage = t("Anterior", "Previous")
    static let dictate = t("Dictar", "Dictate")
    static let dictateWhenDone = t("Podés dictar cuando termine", "You can dictate when it finishes")
    static let dictateNotInPermission = t("Está pidiendo permiso: respondé en la Mac", "It is asking for permission: answer on the Mac")
    static let send = t("Enviar", "Send")
    static let sending = t("Enviando…", "Sending…")
    static let delivered = t("Entregado", "Delivered")
    static let retry = t("Reintentar", "Retry")
    static let empty = t("Sin agentes", "No agents")
    static let back = t("Atrás", "Back")
    static let listen = t("Escuchar", "Listen")
    static let stopListening = t("Detener", "Stop")
    static let codeBlock = t("bloque de código", "code block")
    static let link = t("enlace", "link")
    static let awaitingReply = t("Esperando respuesta…", "Waiting for the reply…")
    static let readAloudOn = t("Leer respuestas: sí", "Read replies: on")
    static let readAloudOff = t("Leer respuestas: no", "Read replies: off")
    static let options = t("Opciones", "Options")
    static let voice = t("Voz", "Voice")
    static let voiceDefault = t("La del sistema", "System default")
    static let voiceNone = t("El reloj no tiene voces en este idioma.", "No voices for this language on the watch.")
    static let voiceHint = t("Tocá una voz para escucharla.", "Tap a voice to hear it.")
    static let voiceEnhanced = t("Mejorada", "Enhanced")
    static let voicePremium = t("Premium", "Premium")
    static func languageName(_ lang: String) -> String { lang == "es" ? t("Español", "Spanish") : t("Inglés", "English") }
    static func voiceSample(_ lang: String) -> String {
        lang == "es" ? "Hola, soy tu agente de Eco. Terminé la tarea, ¿sigo con la siguiente?"
                     : "Hi, I'm your Eco agent. I finished the task, should I move on to the next one?"
    }

    static func to(_ name: String) -> String { t("Para \(name)", "To \(name)") }
    static func received(_ name: String) -> String { t("\(name) lo recibió", "\(name) received it") }
    static func waiting(_ n: Int) -> String { n == 1 ? t("1 espera", "1 waiting") : t("\(n) esperan", "\(n) waiting") }
    static func working(_ n: Int) -> String { n == 1 ? t("1 trabaja", "1 working") : t("\(n) trabajan", "\(n) working") }
    static func agents(_ n: Int) -> String { n == 1 ? t("1 agente", "1 agent") : t("\(n) agentes", "\(n) agents") }
    static func ago(_ seconds: TimeInterval) -> String {
        let s = Int(max(0, seconds))
        if s < 60 { return t("hace \(s) s", "\(s)s ago") }
        if s < 3600 { return t("hace \(s / 60) min", "\(s / 60) min ago") }
        return t("hace \(s / 3600) h", "\(s / 3600) h ago")
    }

    static func state(_ s: AgentState) -> String {
        switch s {
        case .working: return t("Trabajando", "Working")
        case .waitingPermission: return t("Pide permiso", "Needs permission")
        case .waitingInput: return t("Te espera", "Waiting for you")
        case .idle: return t("Quieto", "Idle")
        case .offline: return t("Sin terminal", "No terminal")
        case .archived: return t("Archivado", "Archived")
        }
    }

    static func sendError(_ code: String?) -> String {
        switch code {
        case "busy": return t("El agente está ocupado", "The agent is busy")
        case "expired": return t("La Mac no lo tomó a tiempo", "The Mac didn't pick it up in time")
        case "not_delivered": return t("El agente no lo recibió: revisá la terminal", "The agent didn't get it: check the terminal")
        case "timeout": return t("La Mac no respondió. ¿Está abierta Eco con el envío desde el reloj activado?", "The Mac didn't answer. Is Eco open with sending from the watch on?")
        case "archived": return t("El agente está archivado", "The agent is archived")
        default: return t("No se pudo enviar", "Couldn't send")
        }
    }
}
