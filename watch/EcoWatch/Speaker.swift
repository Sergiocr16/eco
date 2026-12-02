import AVFoundation
import NaturalLanguage
import Observation

// Lee en voz alta la respuesta de un agente. Suena por el parlante del reloj o
// por los AirPods si están conectados.
@MainActor
@Observable
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()
    private(set) var speakingId: String?

    override init() {
        super.init()
        synth.delegate = self
    }

    func toggle(_ text: String, id: String) {
        if speakingId == id { stop() } else { speak(text, id: id) }
    }

    func speak(_ text: String, id: String) {
        let clean = SpeechText.clean(text)
        guard !clean.isEmpty else { return }
        stop()
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            print("[eco] no se pudo activar el audio: \(error)")
        }
        let u = AVSpeechUtterance(string: clean)
        u.voice = Self.voice(for: SpeechText.language(of: clean))
        u.rate = AVSpeechUtteranceDefaultSpeechRate
        speakingId = id
        synth.speak(u)
    }

    // MARK: Elección de voz (una por idioma, guardada en el reloj)

    static let languages = ["es", "en"]

    /// Voces instaladas en el reloj para "es" o "en", las de mejor calidad primero.
    static func voices(for lang: String) -> [AVSpeechSynthesisVoice] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix(lang) && !$0.voiceTraits.contains(.isNoveltyVoice) }
            .sorted { ($0.quality.rawValue, $1.name) > ($1.quality.rawValue, $0.name) }
    }

    static func chosenVoiceId(for lang: String) -> String? {
        UserDefaults.standard.string(forKey: "voice.\(lang)")
    }

    static func setChosenVoice(_ id: String?, for lang: String) {
        UserDefaults.standard.set(id, forKey: "voice.\(lang)")
    }

    private static func voice(for language: String) -> AVSpeechSynthesisVoice? {
        let lang = String(language.prefix(2))
        if let id = chosenVoiceId(for: lang), let v = AVSpeechSynthesisVoice(identifier: id) { return v }
        return AVSpeechSynthesisVoice(language: language)
    }

    func preview(_ voice: AVSpeechSynthesisVoice?, lang: String) {
        stop()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        let u = AVSpeechUtterance(string: L10n.voiceSample(lang))
        u.voice = voice ?? AVSpeechSynthesisVoice(language: lang == "es" ? "es-MX" : "en-US")
        speakingId = "preview"
        synth.speak(u)
    }

    func stop() {
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        speakingId = nil
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        Task { @MainActor in self.finished() }
    }

    private func finished() {
        if !synth.isSpeaking {
            speakingId = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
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
