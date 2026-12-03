import SwiftUI

// Pantalla mientras el reloj lee una respuesta: círculo con una onda que sigue el
// volumen del audio (tocarlo pausa y sigue), botón para responderle al agente y otro
// para cortar. La corona sube y baja el volumen de la lectura.
struct SpeakingView: View {
    @Environment(EcoStore.self) private var store
    let agentId: String
    let onReply: (String) -> Void
    @State private var crown = 1.0
    @State private var showVolume = false
    @State private var hideVolume: Task<Void, Never>?
    @FocusState private var focused: Bool

    var body: some View {
        let agent = store.summary.agent(agentId)
        let paused = store.speaker.paused
        let audible = store.speaker.audible && !paused
        GeometryReader { geo in
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                // Tocar el círculo pausa y vuelve a darle play; también destraba una
                // lectura que se quedó sin sonido.
                Button { store.speaker.togglePause() } label: {
                    SpeakingWave(active: audible, line: !paused, level: store.speaker.level)
                        .overlay {
                            if paused {
                                Image(systemName: "play.fill")
                                    .font(.system(size: geo.size.width * 0.13, weight: .bold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: geo.size.width, height: geo.size.width * 0.4)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(paused ? L10n.resumeReading : L10n.pauseReading)
                Text(paused ? L10n.pausedReading : audible ? L10n.speaking : L10n.preparingVoice)
                    .font(.eco(15, .semibold))
                    .foregroundStyle(Palette.text)
                    .padding(.top, 6)
                if let title = agent?.title {
                    Text(title).font(.eco(12)).foregroundStyle(Palette.text3).lineLimit(1).padding(.horizontal, 8)
                }
                Spacer(minLength: 0)
                HStack {
                    if let agent, agent.state.canDictate {
                        TextFieldLink(prompt: Text(L10n.to(agent.title))) {
                            Image(systemName: "mic.fill")
                                .font(.system(size: 17, weight: .semibold))
                                .foregroundStyle(Palette.text2)
                                .frame(width: 44, height: 44)
                                .background(Circle().fill(Palette.cell))
                        } onSubmit: { text in onReply(text) }
                        .buttonStyle(.plain)
                        .accessibilityLabel(L10n.answer)
                    }
                    Spacer()
                    Button { store.speaker.stop() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 18, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 48, height: 48)
                            .background(Circle().fill(Palette.permission))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.stopReading)
                }
                .padding(.horizontal, 10)
            }
        }
        .overlay(alignment: .top) {
            VolumeBar(level: crown)
                .opacity(showVolume ? 1 : 0)
                .animation(.easeOut(duration: 0.25), value: showVolume)
        }
        .background(Color.black.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .focusable()
        .focused($focused)
        .digitalCrownRotation($crown, from: 0, through: 1, by: 0.05, sensitivity: .low,
                              isContinuous: false, isHapticFeedbackEnabled: true)
        .onAppear {
            crown = store.speaker.volume
            focused = true
        }
        .onChange(of: crown) { _, v in
            store.speaker.volume = v
            showVolume = true
            hideVolume?.cancel()
            hideVolume = Task {
                try? await Task.sleep(for: .seconds(1.5))
                if !Task.isCancelled { showVolume = false }
            }
        }
    }
}

private struct VolumeBar: View {
    let level: Double

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: level <= 0.01 ? "speaker.slash.fill" : "speaker.wave.2.fill")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Palette.text2)
                .frame(width: 16)
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Palette.cell)
                    Capsule().fill(Palette.text).frame(width: max(4, g.size.width * level))
                }
            }
            .frame(width: 80, height: 5)
        }
        .accessibilityLabel(L10n.volume)
        .accessibilityValue("\(Int((level * 100).rounded()))%")
    }
}

// Línea horizontal que cruza toda la pantalla; dentro del círculo ondula. Con la voz
// del servidor la amplitud sale del volumen real; con la del reloj se simula.
private struct SpeakingWave: View {
    let active: Bool
    // En pausa va el ícono de play en el centro, sin la onda encima.
    let line: Bool
    let level: () -> Double?

    var body: some View {
        TimelineView(.animation) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate
            Canvas { ctx, size in
                let mid = CGPoint(x: size.width / 2, y: size.height / 2)
                let r = size.height * 0.5
                ctx.fill(Path(ellipseIn: CGRect(x: mid.x - r, y: mid.y - r, width: r * 2, height: r * 2)),
                         with: .color(Palette.accent.opacity(active ? 1 : 0.55)))
                guard line else { return }

                let target = active ? (level() ?? (0.45 + 0.35 * abs(sin(t * 2.3)) * abs(sin(t * 0.9 + 1)))) : 0.08
                let amp = r * 0.62 * max(0.08, target)
                var wave = Path()
                let steps = 140
                for i in 0...steps {
                    let x = size.width * Double(i) / Double(steps)
                    let u = (x - mid.x) / (r * 1.15)
                    let envelope = exp(-u * u * 2.2)
                    let y = mid.y + amp * envelope * sin(u * 9 - t * 7) * (0.75 + 0.25 * sin(u * 3 + t * 3))
                    if i == 0 { wave.move(to: CGPoint(x: x, y: y)) } else { wave.addLine(to: CGPoint(x: x, y: y)) }
                }
                ctx.stroke(wave, with: .linearGradient(
                    Gradient(colors: [Palette.text.opacity(0.85), Color(hex: 0xD9D2F2), Palette.text.opacity(0.85)]),
                    startPoint: CGPoint(x: 0, y: mid.y), endPoint: CGPoint(x: size.width, y: mid.y)),
                    style: StrokeStyle(lineWidth: 3.2, lineCap: .round, lineJoin: .round))
            }
        }
        .accessibilityHidden(true)
    }
}
