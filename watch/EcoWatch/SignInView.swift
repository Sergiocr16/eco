import SwiftUI

struct SignInView: View {
    @Environment(EcoStore.self) private var store
    @State private var email = ""
    @State private var password = ""

    var body: some View {
        NavigationStack {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                TextField(L10n.email, text: $email)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                SecureField(L10n.password, text: $password)
                    .textContentType(.password)
                if let error = store.lastError {
                    Text(error).font(.eco(14)).foregroundStyle(Palette.permission)
                }
                let ready = !store.signingIn && !email.isEmpty && !password.isEmpty
                Button {
                    Task { await store.signIn(email: email, password: password) }
                } label: {
                    Group {
                        if store.signingIn { Spinner(color: Palette.onAccent, size: 13) } else { Text(L10n.signIn) }
                    }
                    .font(.eco(15, .bold))
                    .foregroundStyle(ready || store.signingIn ? Palette.onAccent : Palette.text3)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(Capsule().fill(ready || store.signingIn ? Palette.accent : Palette.cell))
                }
                .buttonStyle(.plain)
                .disabled(!ready)
            }
            .padding(.horizontal, 4)
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) { EcoLogo(size: 18) }
        }
        }
    }
}
