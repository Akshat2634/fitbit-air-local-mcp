import Foundation
import FoundationModels

struct Day: Codable {
    let date: String
    let values: [String: Double]
}

struct CopyData: Codable {
    let saved: String
    let rows: [Day]
    let reports: [String: String]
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
    #if compiler(>=6.4)
    let options = GenerationOptions(samplingMode: .greedy, maximumResponseTokens: 32)
    #else
    let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: 32)
    #endif
    guard let response = try? await session.respond(to: question, options: options) else { return nil }
    let parts = response.content.split(whereSeparator: { $0.isWhitespace })
    guard parts.count == 3, let i = Int(parts[0]), measures.indices.contains(i),
          ["average","highest","lowest","total","latest"].contains(String(parts[1])),
          let d = Int(parts[2]), (1...14).contains(d) else { return nil }
    return Query(index: i, operation: String(parts[1]), days: d)
}
