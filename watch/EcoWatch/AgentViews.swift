import SwiftUI

struct AgentDetailView: View {
    @Environment(EcoStore.self) private var store
    let agentId: String
    @Binding var path: [Route]

    var body: some View {
        if let agent = store.summary.agent(agentId) {
            // Los botones van arriba del mensaje para que una respuesta larga se lea con la
            // corona sin quedar tapada.
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text(agent.title).font(.eco(14.5, .bold)).lineLimit(2)
                    if store.isAwaiting(agent.id) {
                        HStack(spacing: 5) {
                            Spinner(color: Palette.text2, size: 10)
                            Text(L10n.awaitingReply).font(.eco(12.5, .semibold))
                        }
                        .foregroundStyle(Palette.text2)
                    } else {
                        StateChip(agent: agent)
                    }
                    dictateButton(agent)
                    // El más nuevo arriba: es lo que se busca al entrar; el anterior queda debajo.
                    if let last = agent.replyText, !last.isEmpty {
                        MessageCard(label: L10n.lastMessage, text: last, date: agent.replyDate, dim: false)
                    }
                    if let prev = agent.prev, !prev.isEmpty {
                        MessageCard(label: L10n.previousMessage, text: prev, date: agent.prevDate, dim: true)
                    }
                }
                .padding(.bottom, 8)
            }
            .onAppear { store.viewing = agentId }
            .onDisappear { if store.viewing == agentId { store.viewing = nil } }
            .navigationBarBackButtonHidden(true)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { if !path.isEmpty { path.removeLast() } } label: {
                        Image(systemName: "chevron.left").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
                    }
                    .tint(Palette.cell)
                    .accessibilityLabel(L10n.back)
                }
            }
        } else {
            Text(L10n.empty).foregroundStyle(Palette.text2)
        }
    }

    @ViewBuilder private func dictateButton(_ agent: WatchAgent) -> some View {
        HStack(alignment: .top, spacing: 6) {
            if let text = agent.replyText, !text.isEmpty {
                listenButton(text, agent: agent)
            }
            dictate(agent)
        }
    }

    private func listenButton(_ text: String, agent: WatchAgent) -> some View {
        let speaking = store.speaker.speakingId == agent.id
        return Button { store.speaker.toggle(text, id: agent.id) } label: {
            Image(systemName: speaking ? "stop.fill" : "speaker.wave.2.fill")
                .font(.eco(15, .semibold))
                .foregroundStyle(speaking ? .black : Palette.text2)
                .frame(width: 48, height: 42)
                .background(Capsule().fill(speaking ? Palette.waiting : Palette.cell))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(speaking ? L10n.stopListening : L10n.listen)
    }

    @ViewBuilder private func dictate(_ agent: WatchAgent) -> some View {
        if agent.state.canDictate {
            TextFieldLink(prompt: Text(L10n.to(agent.title))) {
                Label(L10n.dictate, systemImage: "mic.fill")
                    .font(.eco(15, .bold))
                    .foregroundStyle(Palette.onAccent)
                    .frame(maxWidth: .infinity, minHeight: 42)
                    .background(Capsule().fill(Palette.accent))
            } onSubmit: { text in
                path.append(.confirm(agentId: agent.id, text: text))
            }
            .simultaneousGesture(TapGesture().onEnded { store.speaker.stop() })
            .buttonStyle(.plain)
        } else {
            VStack(spacing: 3) {
                Label(L10n.dictate, systemImage: "mic.fill")
                    .font(.eco(15, .bold))
                    .foregroundStyle(Palette.text3)
                    .frame(maxWidth: .infinity, minHeight: 42)
                    .background(Capsule().fill(Palette.cell))
                Text(agent.state == .waitingPermission ? L10n.dictateNotInPermission : L10n.dictateWhenDone)
                    .font(.eco(11.5, relativeTo: .caption2)).foregroundStyle(Palette.text3).multilineTextAlignment(.center)
            }
        }
    }
}

private struct MessageCard: View {
    let label: String
    let text: String
    let date: Date?
    let dim: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text(label)
                if let date { Text("·"); Text(L10n.ago(Date().timeIntervalSince(date))) }
            }
            .font(.eco(11.5, relativeTo: .caption2)).foregroundStyle(Palette.text3).lineLimit(1)
            Text(text).font(.eco(13)).foregroundStyle(dim ? Palette.text2 : Palette.text)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14).fill(dim ? Palette.node : Palette.cell))
    }
}

struct StateChip: View {
    let agent: WatchAgent

    var body: some View {
        let color = Palette.state(agent.state)
        HStack(spacing: 5) {
            if agent.state == .working { Spinner(color: color, size: 10) }
            Text(agent.state == .offline ? L10n.state(agent.state) : L10n.state(agent.state))
                .font(.eco(12.5, .semibold))
        }
        .foregroundStyle(agent.state == .offline ? Palette.text3 : color)
        .padding(.horizontal, 9)
        .padding(.vertical, 3)
        .background(Capsule().fill(color.opacity(0.18)))
    }
}

struct ConfirmSendView: View {
    @Environment(EcoStore.self) private var store
    let agentId: String
    let initialText: String
    @Binding var path: [Route]
    @State private var text = ""

    var body: some View {
        let name = store.summary.agent(agentId)?.title ?? ""
        ZStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    (Text(L10n.to("")).foregroundStyle(Palette.text2) + Text(name).bold())
                        .font(.eco(12.5)).lineLimit(2)
                    Text(text)
                        .font(.eco(14))
                        .foregroundStyle(Color(hex: 0xE9EEF7))
                        .padding(.horizontal, 11).padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: 16).fill(Color(hex: 0x2B3A52)))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    if case .failed(let msg) = store.sendState {
                        Text(msg).font(.eco(14)).foregroundStyle(Palette.permission)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) { actions(name).padding(.horizontal, 6).padding(.bottom, 4) }
            .ignoresSafeArea(edges: .bottom)
            .opacity(store.sendState == .delivered ? 0 : 1)

            if store.sendState == .delivered {
                VStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill").font(.eco(44)).foregroundStyle(Palette.ok)
                    Text(L10n.delivered).font(.eco(16, .semibold))
                    Text(L10n.received(name)).font(.eco(14)).foregroundStyle(Palette.text2).multilineTextAlignment(.center)
                }
                .transition(.opacity)
            }
        }
        .navigationBarBackButtonHidden(store.sendState == .sending)
        .onAppear {
            text = initialText
            store.sendState = .idle
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-EcoSending") { store.sendState = .sending }
            #endif
        }
        .onChange(of: store.sendState) { _, state in
            guard state == .delivered else { return }
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                if path.last == .confirm(agentId: agentId, text: initialText) { path.removeLast() }
            }
        }
    }

    @ViewBuilder private func actions(_ name: String) -> some View {
        HStack(spacing: 6) {
            TextFieldLink(prompt: Text(L10n.to(name))) {
                Image(systemName: "mic.fill").font(.eco(15, .semibold))
                    .frame(maxWidth: .infinity, minHeight: 42)
                    .background(Capsule().fill(Palette.cell))
            } onSubmit: { text = $0 }
            .buttonStyle(.plain)
            .frame(width: 52)
            .disabled(store.sendState == .sending)

            Button {
                guard let agent = store.summary.agent(agentId) else { return }
                Task { await store.send(text, to: agent) }
            } label: {
                Group {
                    if store.sendState == .sending {
                        HStack(spacing: 7) { Spinner(color: Palette.onAccent, size: 13); Text(L10n.sending) }
                    } else if case .failed = store.sendState {
                        Text(L10n.retry)
                    } else {
                        Text(L10n.send)
                    }
                }
                .font(.eco(15, .bold))
                .lineLimit(1)
                .foregroundStyle(Palette.onAccent)
                .frame(maxWidth: .infinity)
                .frame(height: 42)
                .background(Capsule().fill(Palette.accent))
            }
            .buttonStyle(.plain)
            // Mientras envía no se deshabilita: el estilo deshabilitado del sistema lo apagaba entero.
            .allowsHitTesting(store.sendState != .sending)
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .background(.black)
    }
}

// El ProgressView del sistema en el reloj ignora el tamaño pedido y estira el botón que lo contiene.
struct Spinner: View {
    let color: Color
    var size: CGFloat = 12
    @State private var spinning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.72)
            .stroke(color, style: StrokeStyle(lineWidth: max(1.5, size / 7), lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(spinning ? 360 : 0))
            .onAppear {
                withAnimation(.linear(duration: 0.8).repeatForever(autoreverses: false)) { spinning = true }
            }
            .accessibilityHidden(true)
    }
}
