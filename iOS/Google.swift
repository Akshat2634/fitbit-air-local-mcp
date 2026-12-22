import Foundation
import CryptoKit
#if os(iOS)
import AuthenticationServices
#endif

private func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

struct Google {
    static let scopes = ["activity_and_fitness", "sleep", "health_metrics_and_measurements", "irn"]
        .map { "https://www.googleapis.com/auth/googlehealth.\($0).readonly" }
    let prefix: String
    var scheme: String { "com.googleusercontent.apps." + prefix }
    var client: String { prefix + ".apps.googleusercontent.com" }
    var redirect: String { scheme + ":/oauth2redirect" }

    init(prefix: String? = Bundle.main.object(forInfoDictionaryKey: "GoogleClientPrefix") as? String) throws {
        guard let prefix, prefix.range(of: #"^\d+-[a-zA-Z0-9_-]+$"#, options: .regularExpression) != nil else {
            throw AirError.settings
        }
        self.prefix = prefix
    }

    struct Grant: Decodable {
        let access_token: String
        let refresh_token: String?
        let scope: String
    }

    struct Challenge {
        let state = UUID().uuidString
        let verifier = base64url(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        var digest: String { base64url(Data(SHA256.hash(data: Data(verifier.utf8)))) }
    }

    func authorization(_ challenge: Challenge) -> URL {
        var url = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        url.queryItems = ["client_id":client, "scope":Self.scopes.joined(separator:" "),
                          "state":challenge.state, "redirect_uri":redirect, "access_type":"offline",
                          "response_type":"code", "prompt":"consent select_account",
                          "code_challenge_method":"S256", "code_challenge":challenge.digest]
            .map { URLQueryItem(name:$0.key, value:$0.value) }
        return url.url!
    }

    func exchange(_ callback: URL, _ challenge: Challenge) throws -> [String:String] {
        guard let url = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              url.scheme == scheme, url.host == nil, url.path == "/oauth2redirect",
              let query = url.queryItems, !query.contains(where: { $0.name == "error" }),
              query.filter({ $0.name == "state" }).map(\.value) == [challenge.state],
              query.filter({ $0.name == "code" }).count == 1,
              let code = query.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            throw AirError.connection
        }
        return ["grant_type":"authorization_code", "code":code, "redirect_uri":redirect,
                "code_verifier":challenge.verifier]
    }

    func token(_ fields: [String:String], fetch: Download.Fetch = { try await GoogleTransport.send($0) }) async throws -> Grant {
        var request = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var form = URLComponents()
        form.queryItems = fields.merging(["client_id":client]) { _, new in new }
            .map { URLQueryItem(name:$0.key, value:$0.value) }
        request.httpBody = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B").data(using:.utf8)
        let result = try await fetch(request)
        guard let grant = try? JSONDecoder().decode(Grant.self, from: result), !grant.access_token.isEmpty,
              Set(Self.scopes).isSubset(of: Set(grant.scope.components(separatedBy:" "))) else {
            throw AirError.connection
        }
        return grant
    }
}

#if os(iOS)
@MainActor final class SignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    private let window: UIWindow

    init(window: UIWindow) { self.window = window }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }

    func connect() async throws -> Google.Grant {
        let google = try Google(), challenge = Google.Challenge()
        defer { session = nil }
        let callback: URL = try await withCheckedThrowingContinuation { continuation in
            let web = ASWebAuthenticationSession(url: google.authorization(challenge), callbackURLScheme: google.scheme) { url, _ in
                if let url { continuation.resume(returning: url) }
                else { continuation.resume(throwing: CancellationError()) }
            }
            session = web
            web.presentationContextProvider = self
            if !web.start() { continuation.resume(throwing: AirError.connection) }
        }
        let grant = try await google.token(google.exchange(callback, challenge))
        var identity = URLRequest(url: URL(string:"https://health.googleapis.com/v4/users/me/identity")!)
        identity.setValue("Bearer " + grant.access_token, forHTTPHeaderField:"Authorization")
        _ = try await GoogleTransport.send(identity)
        return grant
    }
}
#endif
