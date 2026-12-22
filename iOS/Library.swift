import Foundation
import CryptoKit
import Security

struct Credentials: Codable, Equatable {
    let client: String
    let refresh: String
    let key: Data

    private static let attributes: [String:Any] = [
        kSecClass as String:kSecClassGenericPassword,
        kSecAttrService as String:"com.akshat2634.airoffline",
        kSecAttrAccount as String:"Google Health"
    ]
    static var snapshot: URL { URL.applicationSupportDirectory.appendingPathComponent("wearables.sealed") }

    static func current() throws -> Credentials? {
        // A Keychain entry can survive uninstall. Require this install's private file too.
        guard FileManager.default.fileExists(atPath:snapshot.path) else { return nil }
        var query = attributes
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw AirError.storage }
        return try JSONDecoder().decode(Self.self, from: data)
    }

    func save() throws {
        var item = Self.attributes
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = try JSONEncoder().encode(self)
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw AirError.storage }
    }

    static func erase() throws {
        let status = SecItemDelete(attributes as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw AirError.storage }
    }

    func verify(_ google: Google) throws {
        guard client == google.client else { throw AirError.connection }
    }

    func seal(_ data: Data) throws -> Data {
        guard let bytes = try AES.GCM.seal(data, using: SymmetricKey(data:key)).combined else { throw AirError.storage }
        return bytes
    }

    func open(_ bytes: Data) throws -> CopyData {
        let clear = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: SymmetricKey(data:key))
        return try JSONDecoder().decode(CopyData.self, from: clear)
    }
}

actor Library {
    static let shared = Library()
    private var connecting = false
    private var refresh: Task<Void, Error>?
    private var downloading: Bool { connecting || refresh != nil }
    private var file: URL { Credentials.snapshot }

    func read() throws -> CopyData? {
        guard let credential = try Credentials.current() else { return nil }
        try credential.verify(Google())
        return try credential.open(Data(contentsOf:file))
    }

    func disconnect() throws {
        guard !downloading else { throw AirError.busy }
        try Credentials.erase()
        if FileManager.default.fileExists(atPath:file.path) { try FileManager.default.removeItem(at:file) }
    }

    func connect(_ grant: Google.Grant) async throws {
        guard !downloading, try Credentials.current() == nil,
              let refresh = grant.refresh_token, !refresh.isEmpty else { throw AirError.connection }
        let credential = Credentials(client:try Google().client, refresh:refresh,
            key:SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        try disconnect()
        connecting = true
        defer { connecting = false }
        let data = try await Download().collect(token:grant.access_token)
        try save(data, credential)
        do { try credential.save() }
        catch {
            try? FileManager.default.removeItem(at:file)
            throw error
        }
    }

    // A download can finish after midnight with the previous day's window.
    static func coversYesterday(_ lastDate: String?, now: Date = Date(), timeZone: TimeZone = .current) -> Bool {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        guard let yesterday = calendar.date(byAdding: .day, value: -1, to: now) else { return false }
        return lastDate == yesterday.formatted(Date.ISO8601FormatStyle(timeZone:timeZone).year().month().day())
    }

    func sync(ifStale: Bool = false) async throws {
        if let refresh { return try await refresh.value }
        guard !connecting else { throw AirError.busy }
        guard let credential = try Credentials.current() else { throw AirError.connection }
        let google = try Google()
        try credential.verify(google)
        if ifStale, let saved = try? file.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate,
           (0..<3600).contains(Date().timeIntervalSince(saved)),
           let copy = try? credential.open(Data(contentsOf:file)),
           Self.coversYesterday(copy.rows.last?.date) { return }
        try await refreshOnce {
            try await self.update(credential, google)
        }
    }

    // Foreground, background and Shortcuts callers share one in-flight result.
    func refreshOnce(_ operation: @escaping @Sendable () async throws -> Void) async throws {
        if let refresh { return try await refresh.value }
        let task = Task { try await operation() }
        refresh = task
        defer { refresh = nil }
        try await withTaskCancellationHandler {
            try await task.value
        } onCancel: { task.cancel() }
    }

    private func update(_ credential: Credentials, _ google: Google) async throws {
        let grant = try await google.token(["grant_type":"refresh_token","refresh_token":credential.refresh])
        try Task.checkCancellation()
        if let new = grant.refresh_token, new != credential.refresh { throw AirError.connection }
        let data = try await Download().collect(token:grant.access_token)
        guard try Credentials.current() == credential else { throw AirError.connection }
        try save(data, credential)
    }

    private func save(_ data: Data, _ credential: Credentials) throws {
        _ = try JSONDecoder().decode(CopyData.self, from:data)
        try Task.checkCancellation()
        let storage = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at:storage, withIntermediateDirectories:true)
        var folder = storage
        var settings = URLResourceValues()
        settings.isExcludedFromBackup = true
        try folder.setResourceValues(settings)
        try credential.seal(data).write(to:file, options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
    }
}
