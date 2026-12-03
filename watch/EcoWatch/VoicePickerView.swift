import AVFoundation
import SwiftUI

struct VoicePickerView: View {
    @Environment(EcoStore.self) private var store
    @State private var chosen: [String: String] = [:]

    var body: some View {
        List {
            ForEach(Speaker.languages, id: \.self) { lang in
                Section {
                    if lang == "es" {
                        ForEach(Speaker.serverVoices, id: \.id) { v in
                            row(name: L10n.serverVoiceName(v.region), detail: L10n.serverVoiceDetail(v.quality),
                                choice: Speaker.serverChoice(v.id), lang: lang)
                        }
                    }
                    row(name: L10n.voiceDefault, detail: nil, choice: Speaker.systemChoice, lang: lang)
                    let voices = Speaker.voices(for: lang)
                    if voices.isEmpty {
                        Text(L10n.voiceNone).font(.eco(12.5)).foregroundStyle(Palette.text3)
                    }
                    ForEach(voices, id: \.identifier) { v in
                        row(name: v.name, detail: detail(v), choice: v.identifier, lang: lang)
                    }
                } header: {
                    Text(L10n.languageName(lang)).font(.eco(13, .semibold))
                }
            }
            Text(L10n.voiceHint).font(.eco(11.5)).foregroundStyle(Palette.text3).listRowBackground(Color.clear)
        }
        .navigationTitle(L10n.voice)
        .onAppear {
            for lang in Speaker.languages { chosen[lang] = Speaker.choice(for: lang) }
        }
        .onDisappear { store.speaker.stop() }
    }

    private func row(name: String, detail: String?, choice: String, lang: String) -> some View {
        Button {
            chosen[lang] = choice
            Speaker.setChoice(choice, for: lang)
            store.speaker.preview(choice, lang: lang)
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(name).font(.eco(14, .semibold)).foregroundStyle(Palette.text)
                    if let detail { Text(detail).font(.eco(11.5)).foregroundStyle(Palette.text3) }
                }
                Spacer()
                if store.speaker.speakingId == "preview" && chosen[lang] == choice {
                    Spinner(color: Palette.text3, size: 11)
                } else if chosen[lang] == choice {
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Palette.accent)
                }
            }
        }
    }

    private func detail(_ v: AVSpeechSynthesisVoice) -> String {
        let region = Locale.current.localizedString(forRegionCode: String(v.language.suffix(2))) ?? v.language
        switch v.quality {
        case .premium: return "\(region) · \(L10n.voicePremium)"
        case .enhanced: return "\(region) · \(L10n.voiceEnhanced)"
        default: return region
        }
    }
}
