import AVFoundation
import CoreMotion
import NaturalLanguage
import Observation
import WatchKit

// Lee en voz alta la respuesta de un agente. En español usa por defecto una voz de
// Aditum (la Mac la genera con Piper por tramos y llega por Firestore); si la Mac no
// responde a tiempo, cae a la voz del reloj. Suena por el parlante o los AirPods.
@MainActor
@Observable
final class Speaker: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate, WKExtendedRuntimeSessionDelegate {
    typealias ServerSpeech = @MainActor (_ text: String, _ voice: String, _ id: String) -> AsyncThrowingStream<Data, Error>

    private let synth = AVSpeechSynthesizer()
    private(set) var speakingId: String?
    // Ya suena (la voz del servidor tarda un par de segundos en llegar).
    private(set) var audible = false
    // Pausado a mano (tocando el círculo): nada lo reanuda solo.
    private(set) var paused = false
    @ObservationIgnored var serverSpeech: ServerSpeech?

    @ObservationIgnored private var player: AVAudioPlayer?
    // El tramo siguiente ya decodificado: crearlo recién al terminar el actual deja un corte.
    @ObservationIgnored private var upcoming: AVAudioPlayer?
    @ObservationIgnored private var queue: [Data] = []
    @ObservationIgnored private var streamDone = true
    @ObservationIgnored private var streamTask: Task<Void, Never>?
    // Lo último generado: volver a tocar Escuchar no le pide de nuevo al servidor.
    @ObservationIgnored private var cache: [String: [Data]] = [:]
    @ObservationIgnored private var cacheOrder: [String] = []
    // Mantiene la app viva con la muñeca abajo: sin esto watchOS la suspende y el audio
    // queda cortado a mitad (la pantalla seguía en "Leyendo" sin sonido).
    @ObservationIgnored private var runtime: WKExtendedRuntimeSession?
    @ObservationIgnored private let motion = CMMotionManager()

    /// Volumen propio de la lectura (corona), sobre el volumen del reloj.
    var volume: Double = UserDefaults.standard.object(forKey: "eco.voice.volume") as? Double ?? 1 {
        didSet {
            UserDefaults.standard.set(volume, forKey: "eco.voice.volume")
            player?.volume = Float(volume)
        }
    }

    override init() {
        super.init()
        synth.delegate = self
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            let ended = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.ended.rawValue
            guard ended else { return }
            Task { @MainActor in self?.resumeIfStalled() }
        }
    }

    /// La pantalla se apagó. Tapar el reloj con la mano lo apaga con la pantalla todavía
    /// de frente a vos; bajar o voltear la muñeca, no. Solo lo primero corta la lectura.
    func screenOff() {
        guard speakingId != nil, let g = motion.deviceMotion?.gravity else { return }
        if g.z < -0.5 { stop() }
    }

    /// Tocar el círculo: pausa si suena; si estaba en pausa o se había trabado, sigue.
    func togglePause() {
        guard speakingId != nil else { return }
        let playing = player?.isPlaying == true || (synth.isSpeaking && !synth.isPaused)
        if playing && !paused {
            player?.pause()
            if synth.isSpeaking { synth.pauseSpeaking(at: .word) }
            paused = true
        } else {
            paused = false
            activateAudio()
            resumeIfStalled()
        }
    }

    /// Volviste a la app o terminó una interrupción del audio: seguir donde iba.
    func resumeIfStalled() {
        guard speakingId != nil, !paused else { return }
        if let player, !player.isPlaying {
            if !player.play() { playNext() }
        } else if player == nil, upcoming != nil || !queue.isEmpty {
            playNext()
        } else if synth.isPaused {
            synth.continueSpeaking()
        }
    }

    private func keepAwake() {
        if runtime == nil || runtime?.state == .invalid {
            let s = WKExtendedRuntimeSession()
            s.delegate = self
            s.start()
            runtime = s
        }
        if motion.isDeviceMotionAvailable, !motion.isDeviceMotionActive {
            motion.deviceMotionUpdateInterval = 0.2
            motion.startDeviceMotionUpdates()
        }
    }

    private func releaseAwake() {
        if runtime?.state == .running { runtime?.invalidate() }
        runtime = nil
        motion.stopDeviceMotionUpdates()
    }

    nonisolated func extendedRuntimeSession(_ s: WKExtendedRuntimeSession,
                                            didInvalidateWith reason: WKExtendedRuntimeSessionInvalidationReason,
                                            error: Error?) {
        if let error { print("[eco] sesión extendida terminada: \(reason.rawValue) \(error)") }
    }
    nonisolated func extendedRuntimeSessionDidStart(_ s: WKExtendedRuntimeSession) {}
    nonisolated func extendedRuntimeSessionWillExpire(_ s: WKExtendedRuntimeSession) {}

    func toggle(_ text: String, id: String) {
        if speakingId == id { stop() } else { speak(text, id: id) }
    }

    func speak(_ text: String, id: String) {
        let clean = SpeechText.clean(text)
        guard !clean.isEmpty else { return }
        let language = SpeechText.language(of: clean)
        if let voice = Self.serverVoice(for: String(language.prefix(2))), serverSpeech != nil {
            playServer(clean, voice: voice, id: id, language: language)
        } else {
            speakLocal(clean, id: id, voice: Self.localVoice(for: language))
        }
    }

    private func activateAudio() {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            print("[eco] no se pudo activar el audio: \(error)")
        }
        keepAwake()
    }

    private func speakLocal(_ clean: String, id: String, voice: AVSpeechSynthesisVoice?) {
        stop()
        activateAudio()
        let u = AVSpeechUtterance(string: clean)
        u.voice = voice
        u.rate = AVSpeechUtteranceDefaultSpeechRate
        u.volume = Float(volume)
        speakingId = id
        audible = true
        synth.speak(u)
    }

    /// Volumen actual entre 0 y 1 para la animación; nil con la voz del reloj, que no lo expone.
    func level() -> Double? {
        guard let player, player.isPlaying else { return nil }
        player.updateMeters()
        let db = Double(player.averagePower(forChannel: 0))
        return max(0, min(1, (db + 45) / 40))
    }

    private func playServer(_ clean: String, voice: String, id: String, language: String) {
        stop()
        activateAudio()
        speakingId = id
        let key = "\(voice)|\(clean)"
        if let parts = cache[key] {
            queue = parts
            streamDone = true
            playNext()
            return
        }
        guard let serverSpeech else { return }
        streamDone = false
        streamTask = Task { [weak self] in
            var got: [Data] = []
            do {
                for try await part in serverSpeech(clean, voice, id) {
                    guard let self, self.speakingId == id else { return }
                    got.append(part)
                    self.queue.append(part)
                    if self.player == nil { self.playNext() } else { self.prepareUpcoming() }
                }
                guard let self, self.speakingId == id else { return }
                self.remember(key, got)
                self.streamDone = true
                if self.player == nil { self.playNext() }
            } catch {
                guard !Task.isCancelled, let self, self.speakingId == id else { return }
                print("[eco] voz del servidor no disponible: \(error)")
                if got.isEmpty {
                    self.speakLocal(clean, id: id, voice: Self.localVoice(for: language))
                } else {
                    self.streamDone = true
                    if self.player == nil { self.playNext() }
                }
            }
        }
    }

    private func playNext() {
        player = nil
        while upcoming != nil || !queue.isEmpty {
            guard let p = upcoming ?? makePlayer(queue.removeFirst()) else { continue }
            upcoming = nil
            p.volume = Float(volume)
            player = p
            if p.play() { audible = true; prepareUpcoming(); return }
            player = nil
        }
        if streamDone { finished() }
    }

    private func prepareUpcoming() {
        guard upcoming == nil, player != nil, !queue.isEmpty else { return }
        upcoming = makePlayer(queue.removeFirst())
    }

    private func makePlayer(_ data: Data) -> AVAudioPlayer? {
        guard let p = try? AVAudioPlayer(data: data) else { return nil }
        p.delegate = self
        p.isMeteringEnabled = true
        p.prepareToPlay()
        return p
    }

    private func remember(_ key: String, _ parts: [Data]) {
        // Un mensaje muy largo no se guarda: son varios MB en la memoria del reloj.
        guard !parts.isEmpty, parts.reduce(0, { $0 + $1.count }) <= 1_500_000 else { return }
        cache[key] = parts
        cacheOrder.removeAll { $0 == key }
        cacheOrder.append(key)
        while cacheOrder.count > 4 { cache[cacheOrder.removeFirst()] = nil }
    }

    // MARK: Elección de voz (una por idioma, guardada en el reloj)

    static let languages = ["es", "en"]
    static let systemChoice = "system"
    private static let serverPrefix = "server:"
    /// Voces del servidor (solo español). La primera es la predeterminada.
    static let serverVoices: [(id: String, region: String, quality: String)] = [
        ("es_MX-claude-high", "MX", "high"),
        ("es_AR-daniela-high", "AR", "high"),
        ("es_ES-davefx-medium", "ES", "medium"),
    ]

    static func serverChoice(_ voice: String) -> String { serverPrefix + voice }

    /// Lo elegido para el idioma: `server:<voz>`, `system` o el identificador de una voz del reloj.
    static func choice(for lang: String) -> String {
        if let saved = UserDefaults.standard.string(forKey: "voice.\(lang)") { return saved }
        return lang == "es" ? serverChoice(serverVoices[0].id) : systemChoice
    }

    static func setChoice(_ choice: String, for lang: String) {
        UserDefaults.standard.set(choice, forKey: "voice.\(lang)")
    }

    static func serverVoice(for lang: String) -> String? {
        let c = choice(for: lang)
        return c.hasPrefix(serverPrefix) ? String(c.dropFirst(serverPrefix.count)) : nil
    }

    /// Voces instaladas en el reloj para "es" o "en", las de mejor calidad primero.
    static func voices(for lang: String) -> [AVSpeechSynthesisVoice] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix(lang) && !$0.voiceTraits.contains(.isNoveltyVoice) }
            .sorted { ($0.quality.rawValue, $1.name) > ($1.quality.rawValue, $0.name) }
    }

    private static func localVoice(for language: String) -> AVSpeechSynthesisVoice? {
        let c = choice(for: String(language.prefix(2)))
        if c != systemChoice, !c.hasPrefix(serverPrefix), let v = AVSpeechSynthesisVoice(identifier: c) { return v }
        return AVSpeechSynthesisVoice(language: language)
    }

    func preview(_ choice: String, lang: String) {
        let sample = L10n.voiceSample(lang)
        let language = lang == "es" ? "es-MX" : "en-US"
        if choice.hasPrefix(Self.serverPrefix), serverSpeech != nil {
            playServer(sample, voice: String(choice.dropFirst(Self.serverPrefix.count)), id: "preview", language: language)
        } else {
            let voice = choice == Self.systemChoice ? nil : AVSpeechSynthesisVoice(identifier: choice)
            speakLocal(sample, id: "preview", voice: voice ?? AVSpeechSynthesisVoice(language: language))
        }
    }

    func stop() {
        streamTask?.cancel()
        streamTask = nil
        queue = []
        streamDone = true
        player?.stop()
        player = nil
        upcoming = nil
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        speakingId = nil
        audible = false
        paused = false
        releaseAwake()
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in if self.player === p { self.playNext() } }
    }

    private func finished() {
        guard !synth.isSpeaking, player == nil, queue.isEmpty, streamDone else { return }
        speakingId = nil
        audible = false
        paused = false
        releaseAwake()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

// Las respuestas vienen en Markdown: leído tal cual, la voz deletrea asteriscos,
// rutas y bloques de código enteros.
enum SpeechText {
    static func clean(_ raw: String) -> String {
        var s = raw
        s = replace(s, #"```[\s\S]*?```"#, " \(L10n.codeBlock). ")
        s = replace(s, #"```[\s\S]*$"#, " \(L10n.codeBlock). ")
        s = replace(s, #"\[([^\]]+)\]\([^)]+\)"#, "$1")
        s = replace(s, #"https?://\S+"#, L10n.link)
        s = replace(s, #"(?m)^\s*\|?[-:\s|]+\|[-:\s|]*$"#, "")
        s = replace(s, #"(?m)^\s{0,3}#{1,6}\s*"#, "")
        s = replace(s, #"(?m)^\s*[-*+]\s+"#, "")
        s = s.replacingOccurrences(of: "|", with: ", ")
        s = replace(s, #"[*_`~>]+"#, "")
        s = replace(s, #"\n{2,}"#, ".\n")
        s = replace(s, #"[ \t]+"#, " ")
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func language(of text: String) -> String {
        let r = NLLanguageRecognizer()
        r.languageConstraints = [.spanish, .english]
        r.processString(text)
        switch r.dominantLanguage {
        case .english?: return "en-US"
        case .spanish?: return Locale.current.region?.identifier == "ES" ? "es-ES" : "es-MX"
        default: return L10n.isSpanish ? "es-MX" : "en-US"
        }
    }

    private static func replace(_ s: String, _ pattern: String, _ with: String) -> String {
        s.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
    }
}
