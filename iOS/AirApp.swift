import SwiftUI
import BackgroundTasks
import AppIntents
import FoundationModels

@main struct AirApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var delegate
    var body: some Scene {
        WindowGroup { PhoneDashboard() }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    static let refreshID = "com.akshat2634.airoffline.refresh"

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshID, using: .main) { job in
            let task = Task { @MainActor in
                guard let _ = try? Credentials.current() else {
                    job.setTaskCompleted(success:false)
                    return
                }
                Self.schedule()
                do {
                    try await Library.shared.sync(ifStale:true)
                    job.setTaskCompleted(success:true)
                } catch {
                    job.setTaskCompleted(success:false)
                }
            }
            job.expirationHandler = { task.cancel() }
        }
        return true
    }

    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: refreshID)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 3 * 3600)
        // iOS can decline background refresh. Opening the app also refreshes stale data.
        try? BGTaskScheduler.shared.submit(request)
    }
}

struct SyncAir: AppIntent {
    static let title: LocalizedStringResource = "Sync Google wearables"
    static let description = IntentDescription("Refresh the last 14 complete days on this iPhone. Requires internet.")
    func perform() async throws -> some IntentResult {
        try await Library.shared.sync()
        return .result()
    }
}

struct AskAir: AppIntent {
    static let title: LocalizedStringResource = "Ask about saved readings"
    static let description = IntentDescription("Calculate a result from the last sync without contacting Google.")
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    @Parameter(title:"Question") var question: String

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        guard SystemLanguageModel.default.isAvailable else { throw AirError.model }
        guard let query = await interpret(String(question.prefix(400))) else {
            throw $question.needsValueError("Ask about one measure, such as average steps for seven days.")
        }
        guard let data = try await Library.shared.read() else { throw AirError.connection }
        let result = query.answer(data.rows) + "\nSaved " + data.saved
        return .result(value:result, dialog:"\(result)")
    }
}

struct AirShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SyncAir(), phrases: ["Sync \(.applicationName)"],
                    shortTitle: "Sync wearables", systemImageName: "arrow.clockwise")
        AppShortcut(intent: AskAir(), phrases: ["Ask \(.applicationName)"],
                    shortTitle: "Ask offline", systemImageName: "waveform.path.ecg")
    }
}
