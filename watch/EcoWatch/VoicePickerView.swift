import AVFoundation
import SwiftUI

struct VoicePickerView: View {
    @Environment(EcoStore.self) private var store
    @State private var chosen: [String: String] = [:]

    var body: some View {
        List {
            ForEach(Speaker.languages, id: \.self) { lang in
                Section {
                    row(name: L10n.voiceDefault, detail: nil, id: nil, lang: lang)
                    let voices = Speaker.voices(for: lang)
                    if voices.isEmpty {
                        Text(L10n.voiceNone).font(.eco(12.5)).foregroundStyle(Palette.text3)
                    }
                    ForEach(voices, id: \.identifier) { v in
                        row(name: v.name, detail: detail(v), id: v.identifier, lang: lang)
                    }
                } header: {
                    Text(L10n.languageName(lang)).font(.eco(13, .semibold))
                }
            }
            Text(L10n.voiceHint).font(.eco(11.5)).foregroundStyle(Palette.text3).listRowBackground(Color.clear)
        }
        .navigationTitle(L10n.voice)
        .onAppear {
            for lang in Speaker.languages { chosen[lang] = Speaker.chosenVoiceId(for: lang) }
        }
        .onDisappear { store.speaker.stop() }
    }

    private func row(name: String, detail: String?, id: String?, lang: String) -> some View {
        Button {
            chosen[lang] = id
            Speaker.setChosenVoice(id, for: lang)
            store.speaker.preview(id.flatMap(AVSpeechSynthesisVoice.init(identifier:)), lang: lang)
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text(name).font(.eco(14, .semibold)).foregroundStyle(Palette.text)
                    if let detail { Text(detail).font(.eco(11.5)).foregroundStyle(Palette.text3) }
                }
                Spacer()
                if chosen[lang] == id {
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
