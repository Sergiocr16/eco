import SwiftUI

// Colores de Eco, tema oscuro (`frontend/src/design/eco.css`).
enum Palette {
    static let accent = Color(hex: 0xD98562)
    static let brand = Color(hex: 0xD98562)
    static let onAccent = Color(hex: 0x1C1B19)
    static let text = Color(hex: 0xF3F1EA)
    static let working = Color(hex: 0xF2C531)
    static let waiting = Color(hex: 0x86AEE0)
    static let permission = Color(hex: 0xE07F7A)
    static let quiet = Color(hex: 0x6B717C)
    static let offline = Color(hex: 0x8B8F96)
    static let group = Color(hex: 0xE8B48A)
    static let ok = Color(hex: 0x86BD92)
    static let text2 = Color(hex: 0xBDBAB0)
    static let text3 = Color(hex: 0x8F8C83)
    static let line = Color(hex: 0x35332F)
    static let track = Color(hex: 0x35332F)
    static let node = Color(hex: 0x1E1D1B)
    static let cell = Color(hex: 0x272623)

    static func state(_ s: AgentState) -> Color {
        switch s {
        case .working: return working
        case .waitingInput: return waiting
        case .waitingPermission: return permission
        case .idle: return quiet
        case .offline, .archived: return offline
        }
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
