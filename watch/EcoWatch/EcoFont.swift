import CoreText
import SwiftUI

// Hanken Grotesk, la tipografía de Eco (variable, OFL-1.1, el mismo archivo que
// usa el frontend vía @fontsource-variable). Se registra al arrancar: CoreText
// lee el .woff2 directo, sin convertirlo.
enum EcoFont {
    static let family = "Hanken Grotesk"

    static func register() {
        guard let url = Bundle.main.url(forResource: "HankenGrotesk-Variable", withExtension: "woff2") else {
            print("[eco] falta la tipografía en el bundle")
            return
        }
        var error: Unmanaged<CFError>?
        if !CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error) {
            print("[eco] no se pudo registrar la tipografía: \(String(describing: error?.takeRetainedValue()))")
        }
    }
}

extension Font {
    // Escala con el tamaño de texto del reloj, como las fuentes del sistema.
    static func eco(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(EcoFont.family, size: size, relativeTo: style).weight(weight)
    }
}

// El logo: arco + punto (frontend/public/brand/eco-mark.svg, viewBox 56×56).
struct EcoMark: View {
    var color: Color = Palette.brand

    var body: some View {
        Canvas { ctx, size in
            let k = min(size.width, size.height) / 56
            var arc = Path()
            arc.addArc(center: CGPoint(x: 28 * k, y: 28 * k), radius: 22 * k,
                       startAngle: .degrees(170), endAngle: .degrees(109.5), clockwise: false)
            ctx.stroke(arc, with: .color(color), style: StrokeStyle(lineWidth: 6 * k, lineCap: .round))
            ctx.fill(Path(ellipseIn: CGRect(x: (15.6 - 4) * k, y: (36.4 - 4) * k, width: 8 * k, height: 8 * k)), with: .color(color))
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

// Mark + "eco" en peso liviano, como eco-logo-horizontal.svg.
struct EcoLogo: View {
    var size: CGFloat = 17

    var body: some View {
        HStack(spacing: size * 0.3) {
            EcoMark().frame(width: size, height: size)
            Text("eco").font(.eco(size * 1.15, .light)).foregroundStyle(Palette.text)
        }
        .accessibilityElement()
        .accessibilityLabel(L10n.appName)
    }
}
