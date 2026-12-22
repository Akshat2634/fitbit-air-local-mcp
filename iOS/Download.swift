import Foundation
import JavaScriptCore

enum AirError: LocalizedError {
    case settings, connection, request, invalid, storage, busy, model, timeout
    var errorDescription: String? {
        switch self {
        case .settings: "Add the Google iOS client to Local.xcconfig and rebuild."
        case .connection: "Connect Google Health again and allow all four read permissions."
        case .request: "Google Health couldn't refresh. Check your connection and try again."
        case .timeout: "Sync took too long. Check your connection and try again."
        case .invalid: "Google returned incomplete or unexpected data. Try syncing again."
        case .storage: "Unlock your phone and check available storage."
        case .model: "Apple Intelligence is unavailable. Use the chart controls in Air Offline or enable Apple Intelligence on a compatible iPhone."
        case .busy: "Another sync is running."
        }
    }
}

final class GoogleTransport: NSObject, URLSessionTaskDelegate {
    static let session = URLSession(configuration: .ephemeral, delegate: GoogleTransport(), delegateQueue: nil)

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 401 || status == 403 || (status == 400 && request.url?.host == "oauth2.googleapis.com") {
            throw AirError.connection
        }
        guard status == 200 else { throw AirError.request }
        return data
    }
}

actor Download {
    private let js: JSContext
    private let kinds: [String]

    init(resources: URL = Bundle.main.resourceURL!) throws {
        guard let engine = JSContext() else { throw AirError.invalid }
        // The two packaged ES modules share a scope here. Network data only enters as arguments.
        let paths = ["metrics.mjs", "health.mjs", "sync.js"]
        let source = try paths.map { file in
            try String(contentsOf: resources.appendingPathComponent(file), encoding: .utf8)
                .replacingOccurrences(of: "(?m)^import .*?$|^export ", with: "", options: .regularExpression)
        }.joined(separator: "\n")
        guard let value = engine.evaluateScript(source + "\nObject.values(groups).flat()"),
              engine.exception == nil, let names = value.toArray() as? [String], !names.isEmpty else {
            throw AirError.invalid
        }
        js = engine
        kinds = names
    }

    private func call(_ name: String, _ arguments: [String]) throws -> String {
        let result = js.objectForKeyedSubscript(name)?.call(withArguments: arguments)
        guard js.exception == nil, let result, result.isString else { throw AirError.invalid }
        return result.toString()
    }

    private func page(_ kind: String, _ cursor: String, _ token: String) throws -> URLRequest {
        let json = try call("requestPage", [kind, cursor])
        guard let spec = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String:Any],
              let endpoint = spec["url"] as? String, var url = URLComponents(string: endpoint),
              url.scheme == "https", url.host == "health.googleapis.com" else { throw AirError.invalid }
        if let query = spec["query"] as? [String:Any] {
            url.queryItems = query.map { URLQueryItem(name: $0.key, value: String(describing: $0.value)) }
            url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let target = url.url else { throw AirError.invalid }
        var request = URLRequest(url: target, timeoutInterval: 18)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let body = spec["body"] {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if url.query == nil { throw AirError.invalid }
        return request
    }

    typealias Fetch = @Sendable (URLRequest) async throws -> Data
    func collect(token: String, timeout: Duration = .seconds(90),
                 fetch: @escaping Fetch = { try await GoogleTransport.send($0) }) async throws -> Data {
        // Individual request timeouts don't bound a paginated, multi-report download.
        try await withThrowingTaskGroup(of: Data.self) { group in
            group.addTask { try await self.download(token:token, fetch:fetch) }
            group.addTask {
                try await Task.sleep(for:timeout)
                throw AirError.timeout
            }
            defer { group.cancelAll() }
            guard let result = try await group.next() else { throw AirError.request }
            return result
        }
    }

    private func download(token: String, fetch: @escaping Fetch) async throws -> Data {
        for start in stride(from: 0, to: kinds.count, by: 4) {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for kind in kinds.dropFirst(start).prefix(4) {
                    group.addTask { try await self.read(kind, token, fetch) }
                }
                try await group.waitForAll()
            }
        }
        try Task.checkCancellation()
        return Data(try call("snapshot", []).utf8)
    }

    private func read(_ kind: String, _ token: String, _ fetch: Fetch) async throws {
        var cursor = ""
        for _ in 0..<20 {
            try Task.checkCancellation()
            let data = try await fetch(page(kind, cursor, token))
            try Task.checkCancellation()
            guard let json = String(data: data, encoding: .utf8) else { throw AirError.invalid }
            cursor = try call("receivePage", [kind, json])
            if cursor.isEmpty { return }
        }
        throw AirError.invalid
    }
}
