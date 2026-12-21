import Foundation
import SwiftUI
import Charts
import FoundationModels

let directory = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Fitbit Air Local MCP")

struct Day: Decodable {
    let date: String
    let values: [String: Double]
}

struct CopyData: Decodable {
    let saved: String
    let rows: [Day]
    let reports: [String: String]
}

func run(_ action: String) throws -> Data {
    let task = Process(), pipe = Pipe()
    let node = "/opt/homebrew/bin/node"
    task.executableURL = URL(fileURLWithPath: FileManager.default.isExecutableFile(atPath: node) ? node : "/usr/local/bin/node")
    task.arguments = [directory.appendingPathComponent("desk.mjs").path, action]
    task.standardOutput = pipe
    task.standardError = FileHandle.nullDevice
    try task.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    guard task.terminationStatus == 0 else { throw CocoaError(.fileReadUnknown) }
    return data
}

let measures = ["Steps", "Distance", "Active minutes", "Workout minutes", "Active energy", "Total energy",
                "Sleep", "Deep sleep", "REM sleep", "Light sleep", "Awake", "Resting heart rate",
                "Average heart rate", "HRV", "Blood oxygen", "Breathing rate", "Skin temperature change", "VO2 max"]
let units = ["", "km", "min", "min", "kcal", "kcal", "min", "min", "min", "min", "min", "bpm",
             "bpm", "ms", "%", "/min", "°C", "mL/kg/min"]
func display(_ n: Double, _ index: Int) -> String {
    let unit = units[index]
    if unit == "min", n >= 60 {
        let m = Int(n.rounded())
        return String(format: "%dh %02dm", m/60, m%60)
    }
    return n.formatted(.number.precision(.fractionLength(0...2))) + (unit.isEmpty ? "" : " " + unit)
}

struct Query {
    var index: Int
    var operation: String
    var days: Int

    func answer(_ rows: [Day]) -> String {
        let key = measures[index], span = rows.suffix(days)
        guard let start = span.first, let end = span.last else { return "No saved dates." }
        let values = span.compactMap { r in r.values[key].map { (date: r.date, n: $0) } }
        guard let latest = values.last else { return "No recorded values for \(key)\n\(start.date) – \(end.date)" }
        let range = "\(start.date) – \(end.date) · \(values.count) of \(span.count) days recorded"
        let sum = values.reduce(0) { $0 + $1.n }
        let result: String
        switch operation {
        case "highest", "lowest", "latest":
            let item = operation == "latest" ? latest : values.sorted { $0.n < $1.n }[operation == "lowest" ? 0 : values.count-1]
            result = "\(display(item.n, index)) on \(item.date)"
        case "total":
            guard index <= 10 else { return "Choose an average, high, low or latest reading for \(key)." }
            result = display(sum, index)
        default: result = display(sum / Double(values.count), index)
        }
        return "\(key) · \(operation)  \(result)\n\(range)"
    }
}

func interpret(_ question: String) async -> Query? {
    guard SystemLanguageModel.default.isAvailable else { return nil }
    let choices = measures.indices.map { "\($0) \(measures[$0])" }.joined(separator: ", ")
    let session = LanguageModelSession(instructions: """
        Classify a question about one recorded metric. Return three fields separated by spaces.
        Metric index from this list [\(choices)], operation (average, highest, lowest, total, latest),
        and number of days (1 to 14 ending at the saved date, default 14, week means 7).
        Example: Which day had the most steps? Output: 0 highest 14
        Example: Average HRV for a week? Output: 13 average 7
        If unsupported, diagnostic, comparative, about today, or ambiguous, output unknown.
        """)
    let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: 32)
    guard let response = try? await session.respond(to: question, options: options) else { return nil }
    let parts = response.content.split(whereSeparator: { $0.isWhitespace })
    guard parts.count == 3, let i = Int(parts[0]), measures.indices.contains(i),
          ["average","highest","lowest","total","latest"].contains(String(parts[1])),
          let d = Int(parts[2]), (1...14).contains(d) else { return nil }
    return Query(index: i, operation: String(parts[1]), days: d)
}

let teal = Color(red: 0, green: 0.43, blue: 0.40)
let ink = Color(red: 0.06, green: 0.21, blue: 0.21)

struct Dashboard: View {
    @State var copy: CopyData?
    @State private var metric = 0
    @State private var days = 14
    @State private var operation = "average"
    @State private var busy = ""
    @State private var message = ""
    @State private var question = ""
    @State private var group = "activity"
    @State private var code = ""
    @State private var phone = false
    @State private var details = false
    @State private var forget = false

    func perform(_ action: String) {
        guard busy.isEmpty else { return }
        busy = action
        message = ""
        Task {
            defer { busy = "" }
            do {
                let data = try await Task.detached { try run(action) }.value
                switch action {
                case "forget":
                    copy = nil
                    question = ""
                case "phone":
                    guard let password = try JSONDecoder().decode([String:String].self, from: data)["code"]
                        else { throw CocoaError(.fileReadCorruptFile) }
                    code = password
                    phone = true
                default:
                    copy = try JSONDecoder().decode(CopyData.self, from: data)
                }
            } catch {
                switch action {
                case "phone": message = "Export failed. Check Python PDF dependencies and your Keychain connection."
                case "forget": message = "Could not remove both files. Check permissions and try again."
                case "sync": message = "Update failed. Check your internet connection and Google sign-in."
                default: message = "No readable copy. Connect Google Health and sync while online."
                }
            }
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 16) {
                Label("Fitbit Air", systemImage: "waveform.path.ecg").font(.title2.bold()).padding(.leading, 8)
                ScrollView {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(measures.indices, id: \.self) { i in
                            if [0,6,11].contains(i) {
                                Text(i == 0 ? "ACTIVITY" : i == 6 ? "SLEEP" : "HEART & RECOVERY")
                                    .font(.caption.bold()).tracking(1).foregroundStyle(.secondary).padding(8)
                            }
                            Button {
                                metric = i
                                operation = "average"
                            } label: {
                                Text(measures[i]).padding(.horizontal, 9).padding(.vertical, 6)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .foregroundStyle(metric == i ? Color.white : ink)
                                    .background(metric == i ? teal : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }
                Button("Delete local copies…", role: .destructive) { forget = true }.buttonStyle(.link)
            }.padding(16).frame(width: 221).background(teal.opacity(0.055))
            Divider()
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Label("Offline library", systemImage: "lock.fill").font(.headline).foregroundStyle(teal)
                        if let copy {
                            Text("Saved " + copy.saved.prefix(16).replacingOccurrences(of: "T", with: " ") + " UTC")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if !busy.isEmpty { ProgressView().controlSize(.small) }
                    Button("iPhone copy", systemImage: "iphone") { perform("phone") }.disabled(copy == nil)
                    Button(busy == "sync" ? "Syncing…" : "Sync online", systemImage: "arrow.clockwise") { perform("sync") }
                        .buttonStyle(.borderedProminent)
                }
                if !message.isEmpty { Text(message).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
                if let copy {
                    content(copy)
                } else {
                    ContentUnavailableView("Your last 14 full days", systemImage: "chart.bar",
                        description: Text("Sync online to save an encrypted copy on this Mac.\nOnly Google and Fitbit wearables are included."))
                }
            }.padding(26).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .foregroundStyle(ink).tint(teal).background(.white).preferredColorScheme(.light)
        .frame(minWidth: 885, minHeight: 690)
        .disabled(!busy.isEmpty)
        .task { if copy == nil { perform("view") } }
        .confirmationDialog("Delete the saved data and phone PDF on this Mac?", isPresented: $forget) {
            Button("Delete copies", role: .destructive) { perform("forget") }
        } message: { Text("Google access will stay connected. Delete transferred copies separately.") }
        .sheet(isPresented: $phone, onDismiss: { code = "" }) {
            VStack(alignment: .leading, spacing: 18) {
                Label("Your iPhone copy", systemImage: "lock.doc").font(.title.bold())
                Text("Keep this password in a password manager. Syncing again creates a new password for the next report.")
                Text(code).font(.title.monospaced()).textSelection(.enabled).privacySensitive()
                Text("In Finder, share Fitbit Air.pdf via AirDrop to your own iPhone. Save it in Files → On My iPhone. Open it and test the password before going offline.")
                HStack {
                    Button("Show in Finder") {
                        NSWorkspace.shared.activateFileViewerSelecting([directory.appendingPathComponent("Fitbit Air.pdf")])
                    }
                    Spacer()
                    Button("Done") { phone = false }.keyboardShortcut(.defaultAction)
                }
            }.padding(26).frame(width: 450)
        }
        .sheet(isPresented: $details) {
            VStack {
                HStack {
                    Picker("Saved report", selection: $group) {
                        ForEach(copy?.reports.keys.sorted() ?? [], id: \.self) { Text($0.capitalized) }
                    }
                    Spacer()
                    Button("Done") { details = false }.keyboardShortcut(.defaultAction)
                }
                ScrollView {
                    Text(verbatim: copy?.reports[group] ?? "").font(.body.monospaced())
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.id(group)
            }.padding().frame(width: 720, height: 540)
        }
    }

    @ViewBuilder func content(_ data: CopyData) -> some View {
        let query = Query(index: metric, operation: operation, days: days)
        let key = measures[metric]
        HStack {
            Text(key).font(.title.bold())
            Spacer()
            Button("All reports", systemImage: "doc.text") { details = true }
        }
        HStack {
            Picker("Show", selection: $operation) {
                ForEach(["average","latest","highest","lowest","total"], id: \.self) { Text($0.capitalized) }
            }.frame(width: 180)
            Spacer()
            Stepper(days == 1 ? "Last saved day" : "Last \(days) saved days", value: $days, in: 1...14)
        }
        Text(query.answer(data.rows)).font(.title3.weight(.medium)).lineSpacing(6)
            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        Chart {
            ForEach(Array(data.rows.suffix(days)), id: \.date) { row in
                let label = String(row.date.suffix(2))
                if let n = row.values[key] {
                    BarMark(x: .value("Day",label), y: .value(key,n))
                        .foregroundStyle(teal.gradient).cornerRadius(4)
                        .annotation(position: n < 0 ? .bottom : .top) {
                            Text(n.formatted(.number.precision(.fractionLength(0...2))))
                                .font(.caption2).lineLimit(1).minimumScaleFactor(0.65).frame(maxWidth: 44)
                        }
                } else {
                    PointMark(x: .value("Day", label), y: .value(key,0)).symbolSize(0)
                        .annotation(position: .top) { Text("–").foregroundStyle(.secondary) }
                }
            }
        }.chartYAxis(.hidden).chartXAxis { AxisMarks(values: .automatic) { AxisValueLabel() } }
            .chartYScale(range: .plotDimension(startPadding: 22, endPadding: 22))
            .frame(minHeight: 130).padding(.top, 4)
        Text("Day of month  ·  \(units[metric].isEmpty ? "steps" : units[metric])  ·  – means no reading")
            .font(.caption).foregroundStyle(.secondary)
        Divider()
        Label("Ask offline", systemImage: "sparkles").font(.headline)
        if SystemLanguageModel.default.isAvailable {
            HStack {
                TextField("Which day had the most steps?", text: $question)
                    .textFieldStyle(.roundedBorder).onSubmit { ask() }
                Button("Ask") { ask() }.disabled(question.isEmpty)
            }
            Text("Your Mac selects the measure, calculation and dates. Check the selection above.")
                .font(.caption).foregroundStyle(.secondary)
        } else {
            Text("Apple Intelligence is unavailable. Use the controls above to calculate locally.")
        }
    }

    func ask() {
        guard busy.isEmpty, !question.isEmpty else { return }
        busy = "ask"
        message = ""
        Task {
            defer { busy = "" }
            if let q = await interpret(String(question.prefix(400))) {
                metric = q.index
                operation = q.operation
                days = q.days
            } else {
                message = "Try one measure and one calculation, or use the controls above."
            }
        }
    }
}

#if TEST
@main struct Check {
    static func main() {
        let rows = [
            Day(date: "2026-01-02", values: ["Steps": 10, "Sleep": 425]),
            Day(date: "2026-01-03", values: ["Steps": 0]),
            Day(date: "2026-01-04", values: [:])
        ]
        func answer(_ index: Int, _ op: String, _ days: Int = 3) -> String {
            Query(index: index, operation: op, days: days).answer(rows)
        }
        precondition(answer(0, "average").contains("average  5"))
        precondition(answer(0, "lowest").contains("0 on 2026-01-03"))
        precondition(answer(0, "highest").contains("10 on 2026-01-02"))
        precondition(answer(0, "latest").contains("0 on 2026-01-03"))
        precondition(answer(0, "total", 2).contains("total  0"))
        precondition(answer(6, "average").contains("7h 05m"))
        precondition(answer(6, "latest", 1).contains("No recorded"))
        precondition(answer(11, "average").contains("No recorded"))
        print("Dashboard calculations passed")
    }
}
#else
@main struct AirOffline: App {
    var body: some Scene {
        Window("Fitbit Air Offline", id: "library") { Dashboard() }
            .defaultSize(width: 980, height: 760)
            .windowResizability(.contentMinSize)
    }
}
#endif
