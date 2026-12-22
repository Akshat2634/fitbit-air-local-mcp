import Foundation

@main struct Tests {
    static func main() async throws {
        let directory = URL(fileURLWithPath: CommandLine.arguments[1])
        let midnight = ISO8601DateFormatter().date(from: "2026-12-21T18:30:30Z")!
        let india = TimeZone(identifier: "Asia/Kolkata")!
        precondition(!Library.coversYesterday("2026-12-20", now:midnight, timeZone:india))
        precondition(Library.coversYesterday("2026-12-21", now:midnight, timeZone:india))
        precondition(Library.coversYesterday("2026-12-20", now:midnight, timeZone:.gmt))
        precondition(!Library.coversYesterday(nil, now:midnight, timeZone:india))
        let engine = try Download(resources: directory)
        let family = "users/me/dataSourceFamilies/google-wearables"
        let bytes = try await engine.collect(token: "synthetic") { request in
            let url = request.url!
            precondition(url.host == "health.googleapis.com")
            if let body = request.httpBody {
                let params = try JSONSerialization.jsonObject(with: body) as! [String:Any]
                precondition(params["dataSourceFamily"] as? String == family)
                if url.path.contains("/distance/") {
                    let range = params["range"] as! [String:Any]
                    return try JSONSerialization.data(withJSONObject: ["rollupDataPoints":[["civilStartTime":range["start"]!]]])
                }
                if url.path.contains("/steps/") {
                    let range = params["range"] as! [String:Any]
                    return try JSONSerialization.data(withJSONObject: ["rollupDataPoints":[
                        ["civilStartTime":range["start"]!, "steps":["countSum":"1234"]]]])
                }
            } else {
                let items = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
                precondition(items.contains(URLQueryItem(name: "dataSourceFamily", value: family)))
                if url.path.contains("/sleep/") && !items.contains(URLQueryItem(name: "pageToken", value: "a+b")) {
                    return Data(#"{"nextPageToken":"a+b"}"#.utf8)
                }
            }
            return Data("{}".utf8)
        }
        let data = try JSONDecoder().decode(CopyData.self, from: bytes)
        precondition(data.rows.count == 14 && data.reports.count == 7)
        precondition(data.rows.first!.values["Steps"] == 1234 && data.rows.last!.values["Steps"] == nil)
        for (kind, bad) in [("sleep","[]"), ("sleep",#"{"unexpected":true}"#),
                            ("steps",#"{"rollupDataPoints":[{"sleep":{}}]}"#),
                            ("steps",#"{"rollupDataPoints":[{"steps":null}]}"#), ("sleep",#"{"dataPoints":null}"#),
                            ("steps",#"{"dataPoints":[]}"#), ("sleep",#"{"nextPageToken":null}"#)] {
            do {
                _ = try await Download(resources: directory).collect(token: "fake") { req in
                    Data((req.url!.path.contains("/" + kind + "/") ? bad : "{}").utf8)
                }
                fatalError("Invalid data accepted")
            } catch AirError.invalid {}
        }
        let slowStart = ContinuousClock.now
        do {
            _ = try await Download(resources: directory).collect(token:"fake", timeout:.milliseconds(100)) { _ in
                try await Task.sleep(for:.seconds(5))
                return Data("{}".utf8)
            }
            fatalError("Slow download ignored the deadline")
        } catch AirError.timeout {}
        precondition(slowStart.duration(to:.now) < .seconds(4))
        print("Slow sync cancelled at deadline")
        let google = try Google(prefix:"123456-test")
        let challenge = Google.Challenge()
        let callback = google.redirect + "?code=example&state=" + challenge.state
        let fields = try google.exchange(URL(string:callback)!, challenge)
        precondition(fields["code_verifier"] == challenge.verifier)
        precondition(google.authorization(challenge).absoluteString.contains(challenge.digest))
        for invalid in [callback+"x", callback+"&state=evil", callback+"&code=b",
                        callback.replacingOccurrences(of:google.scheme,with:"other")] {
            do {
                _ = try google.exchange(URL(string:invalid)!, challenge)
                fatalError("Wrong callback accepted")
            } catch AirError.connection {}
        }
        do {
            _ = try await google.token(fields) { request in
                precondition(request.url?.host == "oauth2.googleapis.com")
                return Data(#"{"access_token":"synthetic","scope":"unrelated"}"#.utf8)
            }
            fatalError("Missing permissions accepted")
        } catch AirError.connection {}
        let owner = Credentials(client:"test", refresh:"fake", key:Data(repeating:1,count:32))
        do {
            try owner.verify(google)
            fatalError("Different OAuth client accepted")
        } catch AirError.connection {}
        var encrypted = try owner.seal(bytes)
        let reopened = try owner.open(encrypted)
        precondition(reopened.rows.count == 14 && encrypted.range(of: Data("Steps".utf8)) == nil)
        let other = Credentials(client:"test", refresh:"other", key:Data(repeating:2,count:32))
        precondition((try? other.open(encrypted)) == nil)
        encrypted[17] ^= 1
        precondition((try? owner.open(encrypted)) == nil)
        let library = Library()
        let (started, ready) = AsyncStream<Void>.makeStream()
        let first = Task {
            try await library.refreshOnce {
                ready.yield(())
                try await Task.sleep(for: .milliseconds(200))
                throw AirError.request
            }
        }
        for await _ in started { break }
        do {
            try await library.sync(ifStale:true)
            fatalError("Expected the first sync error")
        } catch AirError.request {}
        do { try await first.value } catch AirError.request {}
        try await library.refreshOnce {}
        print("Overlapping sync and retry passed")
        print("OAuth callback, consent and encrypted storage checks passed")
        print("Wearable filtering, pagination, dashboard and malformed response checks passed")
    }
}
