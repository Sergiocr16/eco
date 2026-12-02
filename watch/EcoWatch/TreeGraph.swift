import SwiftUI

// Un nivel del grafo como árbol vertical: el nodo padre arriba y sus hijos en
// dos columnas colgando de un tronco central. La corona hace scroll; tocar una
// tarjeta entra. Lo que te espera va primero y brilla en azul.

struct TreeRoot {
    var title: String?
    var icon: TileIcon?
    var counts: StateCounts
}

enum TileIcon {
    case glyph(GraphGlyph, Color)
    case initials(String, Color)
}

struct TreeGraph: View {
    let root: TreeRoot
    let nodes: [Node]
    let onOpen: (Node) -> Void
    var footer: String? = nil
    var onOptions: (() -> Void)? = nil

    private static let tile: CGFloat = 50
    private static let rowTop: CGFloat = 14

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                VStack(spacing: 3) {
                    if let icon = root.icon {
                        Tile(icon: icon, glow: glow(root.counts), badge: root.counts.waiting, size: 44)
                    }
                    if let title = root.title {
                        Text(title).font(.eco(14, .semibold)).foregroundStyle(Palette.text).lineLimit(1)
                    }
                    CountsLine(counts: root.counts)
                }
                .frame(maxWidth: .infinity)
                .padding(.bottom, 2)

                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    HStack(alignment: .top, spacing: 6) {
                        cell(row.0)
                        if let right = row.1 { cell(right) } else { Color.clear.frame(maxWidth: .infinity) }
                    }
                    .padding(.top, Self.rowTop)
                    .background(Connectors(
                        left: color(of: row.0),
                        right: row.1.map(color(of:)),
                        branchY: Self.rowTop + Self.tile / 2,
                        isLast: index == rows.count - 1
                    ))
                }

                if let footer {
                    Text(footer).font(.eco(12)).foregroundStyle(Palette.text3)
                        .multilineTextAlignment(.center)
                        .padding(.top, 12)
                }
                if let onOptions {
                    OptionsButton(action: onOptions).padding(.top, 16)
                }
            }
            .padding(.bottom, 8)
        }
    }

    private var rows: [(Node, Node?)] {
        stride(from: 0, to: nodes.count, by: 2).map { i in (nodes[i], i + 1 < nodes.count ? nodes[i + 1] : nil) }
    }

    private func cell(_ node: Node) -> some View {
        Button { onOpen(node) } label: {
            VStack(spacing: 3) {
                Tile(icon: icon(of: node), glow: glow(of: node), badge: node.isAgent ? 0 : node.counts.waiting,
                     dot: dot(of: node), size: Self.tile)
                Text(node.title)
                    .font(.eco(12.5, .semibold))
                    .foregroundStyle(Palette.text)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                subtitle(node)
                    .font(.eco(11.5, .medium))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func subtitle(_ node: Node) -> some View {
        switch node {
        case .agent(let a):
            Text(L10n.state(a.state)).foregroundStyle(a.state == .idle || a.state == .offline ? Palette.text3 : Palette.state(a.state))
        default:
            let c = node.counts
            if c.waiting > 0 {
                Text(L10n.waiting(c.waiting)).foregroundStyle(Palette.waiting)
            } else if c.working > 0 {
                Text(L10n.working(c.working)).foregroundStyle(Palette.working)
            } else {
                Text(L10n.agents(c.total)).foregroundStyle(Palette.text3)
            }
        }
    }

    private func icon(of node: Node) -> TileIcon {
        switch node {
        case .project: return .glyph(.layers, node.projectColor ?? Palette.text2)
        case .group: return .glyph(.group, Palette.group)
        case .agent(let a): return .initials(GraphLook.initials(a.title), GraphLook.agentColor(a.color))
        }
    }

    private func dot(of node: Node) -> Color? {
        guard case .agent(let a) = node else { return nil }
        return a.state == .offline ? nil : Palette.state(a.state)
    }

    private func glow(_ c: StateCounts) -> Color? {
        c.waiting > 0 ? Palette.waiting : c.working > 0 ? Palette.working : nil
    }

    private func glow(of node: Node) -> Color? {
        if case .agent(let a) = node {
            switch a.state {
            case .waitingInput: return Palette.waiting
            case .waitingPermission: return Palette.permission
            case .working: return Palette.working
            default: return nil
            }
        }
        return glow(node.counts)
    }

    // La rama de un hijo que pide algo se tiñe de su color, como en el grafo del escritorio.
    private func color(of node: Node) -> Color {
        glow(of: node).map { $0.opacity(0.55) } ?? Palette.line
    }
}

private struct Tile: View {
    let icon: TileIcon
    let glow: Color?
    var badge: Int = 0
    var dot: Color? = nil
    let size: CGFloat

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(Palette.node)
                .shadow(color: (glow ?? .clear).opacity(0.55), radius: 7)
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .stroke(glow?.opacity(0.7) ?? Color.white.opacity(0.08), lineWidth: glow == nil ? 1 : 1.4)
            switch icon {
            case .glyph(let glyph, let color):
                GraphGlyphView(glyph: glyph, color: color).frame(width: size * 0.56, height: size * 0.56)
            case .initials(let text, let color):
                Text(text).font(.eco(size * (text.count > 1 ? 0.36 : 0.42), .semibold)).foregroundStyle(color)
            }
        }
        .frame(width: size, height: size)
        .overlay(alignment: .topTrailing) {
            if badge > 0 {
                Text("\(badge)")
                    .font(.eco(10, .heavy))
                    .foregroundStyle(Color(hex: 0x0B1626))
                    .frame(minWidth: 17, minHeight: 17)
                    .background(Circle().fill(Palette.waiting))
                    .overlay(Circle().stroke(.black, lineWidth: 2))
                    .offset(x: 6, y: -6)
            } else if let dot {
                Circle().fill(dot).frame(width: 10, height: 10)
                    .overlay(Circle().stroke(.black, lineWidth: 2))
                    .offset(x: 3, y: -3)
            }
        }
    }
}

private struct CountsLine: View {
    let counts: StateCounts

    var body: some View {
        Group {
            if counts.waiting == 0 && counts.working == 0 {
                Text(L10n.agents(counts.total)).foregroundStyle(Palette.text3)
            } else {
                (Text(counts.waiting > 0 ? L10n.waiting(counts.waiting) : "").foregroundStyle(Palette.waiting)
                 + Text(counts.waiting > 0 && counts.working > 0 ? " · " : "").foregroundStyle(Palette.text3)
                 + Text(counts.working > 0 ? L10n.working(counts.working) : "").foregroundStyle(Palette.working))
            }
        }
        .font(.eco(12, .medium))
        .lineLimit(1)
    }
}

// Tronco vertical por el centro y una rama con esquina redondeada hacia cada tarjeta.
private struct Connectors: View {
    let left: Color
    let right: Color?
    let branchY: CGFloat
    let isLast: Bool

    var body: some View {
        Canvas { ctx, size in
            let mid = size.width / 2
            let colW = (size.width - 6) / 2
            let leftX = colW / 2 + 25
            let rightX = size.width - colW / 2 - 25
            let r: CGFloat = 7
            var trunk = Path()
            trunk.move(to: CGPoint(x: mid, y: 0))
            trunk.addLine(to: CGPoint(x: mid, y: isLast ? branchY - r : size.height))
            ctx.stroke(trunk, with: .color(Palette.line), lineWidth: 1.2)

            func branch(to x: CGFloat, color: Color) {
                var p = Path()
                let dir: CGFloat = x < mid ? -1 : 1
                p.move(to: CGPoint(x: mid, y: branchY - r))
                p.addQuadCurve(to: CGPoint(x: mid + dir * r, y: branchY), control: CGPoint(x: mid, y: branchY))
                p.addLine(to: CGPoint(x: x, y: branchY))
                ctx.stroke(p, with: .color(color), lineWidth: 1.2)
            }
            branch(to: leftX, color: left)
            if let right { branch(to: rightX, color: right) }
        }
    }
}

// Las opciones van al final de la lista: arriba, un botón en la barra dejaba el logo
// y la hora apretados en la misma fila.
struct OptionsButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(L10n.options, systemImage: "gearshape.fill")
                .font(.eco(14, .semibold))
                .foregroundStyle(Palette.text2)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(Capsule().fill(Palette.cell))
        }
        .buttonStyle(.plain)
    }
}
