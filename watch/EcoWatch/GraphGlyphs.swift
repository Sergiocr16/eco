import SwiftUI

// Los mismos íconos de trazo del grafo del escritorio (AgentGraph/icons.tsx y
// design/icons.tsx: viewBox 24, extremos redondeados).

enum GraphGlyph {
    case layers
    case group

    fileprivate var paths: [[CGPoint]] {
        switch self {
        case .layers:
            return [
                [p(12, 2.5), p(21, 7.3), p(12, 12.1), p(3, 7.3), p(12, 2.5)],
                [p(3, 11.8), p(12, 16.6), p(21, 11.8)],
                [p(3, 16.3), p(12, 21.1), p(21, 16.3)],
            ]
        case .group:
            return [
                diamond(12, 5.7), diamond(5.7, 12), diamond(18.3, 12), diamond(12, 18.3),
            ]
        }
    }

    private func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
    private func diamond(_ cx: CGFloat, _ cy: CGFloat) -> [CGPoint] {
        [p(cx, cy - 3.3), p(cx + 3.3, cy), p(cx, cy + 3.3), p(cx - 3.3, cy), p(cx, cy - 3.3)]
    }
}

struct GraphGlyphView: View {
    let glyph: GraphGlyph
    let color: Color
    var lineWidth: CGFloat = 1.6

    var body: some View {
        Canvas { ctx, size in
            let k = min(size.width, size.height) / 24
            for points in glyph.paths {
                var path = Path()
                path.addLines(points.map { CGPoint(x: $0.x * k, y: $0.y * k) })
                ctx.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: lineWidth * k, lineCap: .round, lineJoin: .round))
            }
        }
    }
}

enum GraphLook {
    // Palette.projects del tema oscuro del grafo: un tono estable por proyecto.
    static let projectTones: [Color] = [
        Color(hex: 0x3FB8A8), Color(hex: 0xA08CF2), Color(hex: 0x6FA8E8),
        Color(hex: 0x8DBF5A), Color(hex: 0xC9A86B), Color(hex: 0x5FB8D0),
    ]
    static let agentFallback = Color(hex: 0x9B968F)

    static func projectColor(tone: Int?, name: String) -> Color {
        let i = tone ?? hash(name)
        return projectTones[((i % projectTones.count) + projectTones.count) % projectTones.count]
    }

    // Color de la primera categoría del agente, como el nodo del escritorio.
    static func agentColor(_ hex: String?) -> Color {
        guard let hex, hex.hasPrefix("#"), let v = UInt32(hex.dropFirst().prefix(6), radix: 16), hex.count >= 7 else {
            return agentFallback
        }
        return Color(hex: v)
    }

    /// "Hotfix TAR-1316" → "HT", igual que `initialsOf` del grafo.
    static func initials(_ title: String) -> String {
        let words = title.split(whereSeparator: \.isWhitespace).filter { $0.first.map { $0.isLetter || $0.isNumber } ?? false }
        let s = words.prefix(2).compactMap { $0.first.map { String($0).uppercased() } }.joined()
        return s.isEmpty ? "·" : s
    }

    private static func hash(_ s: String) -> Int {
        var h: Int32 = 0
        for u in s.utf16 { h = h &* 31 &+ Int32(u) }
        return Int(h.magnitude)
    }
}
