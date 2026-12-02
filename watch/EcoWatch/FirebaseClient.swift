import Foundation

// Firebase por REST: el SDK no cubre watchOS de forma oficial y acá solo hacen
// falta tres cosas (login, renovar el token y leer/escribir dos documentos).

struct FirebaseConfig: Sendable {
    let apiKey: String
    let projectId: String

    static let current: FirebaseConfig? = {
        let info = Bundle.main.infoDictionary ?? [:]
        let key = (info["EcoFirebaseApiKey"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        let project = (info["EcoFirebaseProjectId"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        guard !key.isEmpty, !key.hasPrefix("$("), !project.isEmpty else { return nil }
        return FirebaseConfig(apiKey: key, projectId: project)
    }()
}

struct Session: Codable, Sendable {
    var uid: String
    var email: String
    var idToken: String
    var refreshToken: String
    var expiresAt: Date

    var isFresh: Bool { expiresAt.timeIntervalSinceNow > 60 }
}

enum FirebaseError: Error, Equatable {
    case invalidCredentials
    case sessionExpired
    case unauthorized
    case notFound
    case network
    case server(String)
}

enum CommandStatus: Equatable, Sendable {
    case pending
    case delivered
    case failed(String?)
}

struct FirebaseClient: Sendable {
    let config: FirebaseConfig

    private var documents: String {
        "https://firestore.googleapis.com/v1/projects/\(config.projectId)/databases/(default)/documents"
    }

    func signIn(email: String, password: String) async throws -> Session {
        let url = URL(string: "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=\(config.apiKey)")!
        let body: [String: Any] = ["email": email, "password": password, "returnSecureToken": true]
        let json = try await send(url: url, method: "POST", json: body)
        guard let uid = json["localId"] as? String, let id = json["idToken"] as? String,
              let refresh = json["refreshToken"] as? String else { throw FirebaseError.server("signIn") }
        return Session(uid: uid, email: json["email"] as? String ?? email, idToken: id, refreshToken: refresh,
                       expiresAt: Date().addingTimeInterval(Double(json["expiresIn"] as? String ?? "3600") ?? 3600))
    }

    func refresh(_ s: Session) async throws -> Session {
        let url = URL(string: "https://securetoken.googleapis.com/v1/token?key=\(config.apiKey)")!
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        req.httpBody = "grant_type=refresh_token&refresh_token=\(s.refreshToken)".data(using: .utf8)
        let json: [String: Any]
        do { json = try await perform(req) } catch FirebaseError.invalidCredentials { throw FirebaseError.sessionExpired }
        guard let id = json["id_token"] as? String, let refresh = json["refresh_token"] as? String else {
            throw FirebaseError.sessionExpired
        }
        var next = s
        next.idToken = id
        next.refreshToken = refresh
        next.expiresAt = Date().addingTimeInterval(Double(json["expires_in"] as? String ?? "3600") ?? 3600)
        return next
    }

    // Devuelve el resumen y cuándo lo publicó la Mac.
    func fetchSummary(_ s: Session) async throws -> (WatchSummary, Date) {
        let url = URL(string: "\(documents)/watch/\(s.uid)")!
        let json = try await send(url: url, method: "GET", token: s.idToken)
        let fields = json["fields"] as? [String: Any] ?? [:]
        let raw = (fields["json"] as? [String: Any])?["stringValue"] as? String ?? ""
        let summary = (try? JSONDecoder().decode(WatchSummary.self, from: Data(raw.utf8))) ?? .empty
        return (summary, Date(timeIntervalSince1970: number(fields["updatedAt"]) / 1000))
    }

    // Crea el pedido de dictado; devuelve la ruta del documento para seguirlo.
    func createCommand(_ s: Session, bubbleId: String, text: String) async throws -> String {
        let url = URL(string: "\(documents)/watch/\(s.uid)/commands")!
        let body: [String: Any] = ["fields": [
            "bubbleId": ["stringValue": bubbleId],
            "text": ["stringValue": text],
            "createdAt": ["integerValue": String(Int64(Date().timeIntervalSince1970 * 1000))],
            "status": ["stringValue": "pending"],
        ]]
        let json = try await send(url: url, method: "POST", json: body, token: s.idToken)
        guard let name = json["name"] as? String else { throw FirebaseError.server("createCommand") }
        return name
    }

    func commandStatus(_ s: Session, name: String) async throws -> CommandStatus {
        let url = URL(string: "https://firestore.googleapis.com/v1/\(name)")!
        let json = try await send(url: url, method: "GET", token: s.idToken)
        let fields = json["fields"] as? [String: Any] ?? [:]
        let status = (fields["status"] as? [String: Any])?["stringValue"] as? String ?? "pending"
        let error = (fields["error"] as? [String: Any])?["stringValue"] as? String
        switch status {
        case "delivered": return .delivered
        case "failed": return .failed(error)
        case "expired": return .failed("expired")
        default: return .pending
        }
    }

    // Pedido de lectura con la voz del servidor (la genera la Mac, ver `useWatchSpeech.ts`).
    func createSpeech(_ s: Session, text: String, voice: String) async throws -> String {
        let url = URL(string: "\(documents)/watch/\(s.uid)/speech")!
        let body: [String: Any] = ["fields": [
            "text": ["stringValue": text],
            "voice": ["stringValue": voice],
            "createdAt": ["integerValue": String(Int64(Date().timeIntervalSince1970 * 1000))],
            "status": ["stringValue": "pending"],
        ]]
        let json = try await send(url: url, method: "POST", json: body, token: s.idToken)
        guard let name = json["name"] as? String else { throw FirebaseError.server("createSpeech") }
        return name
    }

    struct SpeechStatus: Sendable {
        let status: String
        let parts: Int
        let error: String?
        let lastAt: String?
        let voice: String?
    }

    // Sirve para los pedidos (`speech/{id}`) y para el audio pregenerado (`audio/{bubbleId}`).
    func speechStatus(_ s: Session, name: String) async throws -> SpeechStatus {
        let json = try await send(url: URL(string: "https://firestore.googleapis.com/v1/\(name)")!, method: "GET", token: s.idToken)
        let fields = json["fields"] as? [String: Any] ?? [:]
        let text = { (key: String) in (fields[key] as? [String: Any])?["stringValue"] as? String }
        return SpeechStatus(status: text("status") ?? "pending", parts: Int(number(fields["parts"])),
                            error: text("error"), lastAt: text("lastAt"), voice: text("voice"))
    }

    func audioDocName(_ s: Session, bubbleId: String) -> String {
        "projects/\(config.projectId)/databases/(default)/documents/watch/\(s.uid)/audio/\(bubbleId)"
    }

    func speechPart(_ s: Session, name: String, index: Int) async throws -> Data {
        let json = try await send(url: URL(string: "https://firestore.googleapis.com/v1/\(name)/parts/\(index)")!, method: "GET", token: s.idToken)
        let b64 = ((json["fields"] as? [String: Any])?["audio"] as? [String: Any])?["stringValue"] as? String ?? ""
        guard let data = Data(base64Encoded: b64), !data.isEmpty else { throw FirebaseError.server("speechPart") }
        return data
    }

    func cancelSpeech(_ s: Session, name: String) async {
        let url = URL(string: "https://firestore.googleapis.com/v1/\(name)?updateMask.fieldPaths=status")!
        _ = try? await send(url: url, method: "PATCH", json: ["fields": ["status": ["stringValue": "cancelled"]]], token: s.idToken)
    }

    private func number(_ field: Any?) -> Double {
        guard let f = field as? [String: Any] else { return 0 }
        if let s = f["integerValue"] as? String { return Double(s) ?? 0 }
        return f["doubleValue"] as? Double ?? 0
    }

    private func send(url: URL, method: String, json: [String: Any]? = nil, token: String? = nil) async throws -> [String: Any] {
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 20
        // El resumen cambia cada pocos segundos: nunca una copia en caché.
        req.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        return try await perform(req)
    }

    private func perform(_ req: URLRequest) async throws -> [String: Any] {
        let data: Data
        let response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: req) } catch { throw FirebaseError.network }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        switch code {
        case 200..<300: return json
        case 400:
            let message = ((json["error"] as? [String: Any])?["message"] as? String) ?? ""
            if message.contains("INVALID") || message.contains("EMAIL_NOT_FOUND") || message.contains("USER_DISABLED") || message.contains("TOKEN") {
                throw FirebaseError.invalidCredentials
            }
            throw FirebaseError.server(message)
        case 401, 403: throw FirebaseError.unauthorized
        case 404: throw FirebaseError.notFound
        default: throw FirebaseError.server("HTTP \(code)")
        }
    }
}
