import SwiftUI
import Charts
import FoundationModels
import BackgroundTasks

private let ink = Color(red:0.06, green:0.21, blue:0.21)
private let sea = Color(red:0, green:0.43, blue:0.40)
private let mint = Color(red:0.64, green:0.92, blue:0.82)

struct PhoneDashboard: View {
    @Environment(\.scenePhase) private var phase
    @State private var connected = false
    @State private var copy: CopyData?
    @State private var busy = false
    @State private var refreshing = false
    @State private var syncStarted: Date?
    @State private var synced: Date?
    @State private var warning = ""
    @State private var question = ""
    @State private var query = Query(index:0,operation:"average",days:7)
    @State private var remove = false
    @State private var checked = false
    @State private var detail: String?
    @FocusState private var asking: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment:.leading,spacing:20) {
                    if busy { ProgressView().frame(maxWidth:.infinity) }
                    if !warning.isEmpty {
                        Label(warning,systemImage:"exclamationmark.circle").font(.callout).foregroundStyle(.orange)
                    }
                    if let data = copy {
                        ReadingChart(data:data, query:$query)
                        questions
                        reports(data)
                    } else if checked {
                        welcome
                    }
                    if connected {
                        Button("Disconnect and remove data",role:.destructive) { remove = true }
                            .frame(maxWidth:.infinity).padding(.vertical).disabled(refreshing)
                    }
                }.padding().disabled(busy)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge:.top) {
                if let start = syncStarted {
                    HStack {
                        ProgressView()
                        Text("Syncing Google Health…")
                        Text(start,style:.timer).monospacedDigit().fixedSize()
                    }.font(.callout).padding(10).frame(maxWidth:.infinity).background(.bar)
                } else if let synced {
                    Label("Synced at " + synced.formatted(date:.omitted,time:.standard),systemImage:"checkmark.circle.fill")
                        .font(.callout).padding(10).frame(maxWidth:.infinity).background(.bar)
                }
            }
            .navigationTitle("Air Offline")
            .toolbar {
                if connected {
                    Button("Sync now",systemImage:"arrow.clockwise") {
                        Task { await refresh(force:true) }
                    }.disabled(busy || refreshing)
                }
            }
            .confirmationDialog("Remove sign-in and all saved readings from this iPhone?",
                                isPresented:$remove,titleVisibility:.visible) {
                Button("Disconnect and delete",role:.destructive) {
                    Task { await disconnect() }
                }
            } message: { Text("Your Google account and other devices stay unchanged.") }
            .navigationDestination(item:$detail) { group in
                ScrollView {
                    Text(verbatim:copy?.reports[group] ?? "").font(.callout.monospaced())
                        .textSelection(.enabled).padding()
                }.navigationTitle(group.capitalized)
            }
        }
        .tint(sea)
        .overlay { if phase != .active { Color(uiColor:.systemBackground).ignoresSafeArea() } }
        .onChange(of:phase,initial:true) { _,next in
            if next == .active { Task { await refresh() } }
        }
    }

    private var welcome: some View {
        VStack(alignment:.leading, spacing:20) {
            Image(systemName:"waveform.path.ecg").font(.system(size:52)).foregroundStyle(sea)
            Text("Two weeks of readings in your pocket.").font(.largeTitle.bold())
            Text("Sync your Google and Fitbit wearables, then ask about your last 14 complete days even in airplane mode.")
            Text("This iPhone saves encrypted activity, sleep, heart and recovery data, including sensor samples and rhythm events. Sync runs when you open the app and when iOS allows it in the background. Apple Health stays separate.")
                .foregroundStyle(.secondary)
            if connected {
                Button("Retry sync") { Task { await refresh(force:true) } }.buttonStyle(.borderedProminent)
            } else {
                Button("Connect Google Health") { Task { await connect() } }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                Text("Read-only access. Disconnect here to remove saved data.").font(.footnote)
            }
        }
    }

    @ViewBuilder private var questions: some View {
        if SystemLanguageModel.default.isAvailable {
            VStack(alignment:.leading,spacing:10) {
                Label("Ask offline",systemImage:"sparkles").font(.headline)
                HStack {
                    TextField("Which day had the most steps?",text:$question,axis:.vertical)
                        .lineLimit(1...4).focused($asking).submitLabel(.send).onSubmit(ask)
                    Button("Ask",systemImage:"arrow.up.circle.fill",action:ask)
                        .labelStyle(.iconOnly).font(.title).disabled(question.isEmpty)
                }.padding(12).background(.quaternary,in:RoundedRectangle(cornerRadius:16))
                Text("Your iPhone chooses the chart settings. Check the measure and dates above.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        } else {
            Text("Apple Intelligence is unavailable. Use the chart controls for offline calculations.")
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    private func reports(_ data: CopyData) -> some View {
        VStack(alignment:.leading,spacing:0) {
            Text("Saved reports").font(.headline).padding(.bottom,8)
            ForEach(data.reports.keys.sorted(),id:\.self) { name in
                Divider()
                Button {
                    detail = name
                } label: {
                    HStack {
                        Text(name.capitalized)
                        Spacer()
                        Image(systemName:"chevron.right").font(.footnote)
                    }.padding(.vertical,14).contentShape(Rectangle())
                }
            }
        }
    }

    private func ask() {
        guard !busy, !question.isEmpty else { return }
        asking = false
        busy = true
        Task {
            defer { busy = false }
            if let result = await interpret(String(question.prefix(400))) {
                query = result
                warning = ""
            } else { warning = "Try one measure, like average sleep over seven days." }
        }
    }

    private func reload() async {
        checked = true
        do {
            connected = try Credentials.current() != nil
            copy = try await Library.shared.read()
        } catch {
            copy = nil
            connected = true
            warning = "Couldn’t open this copy. Unlock your phone or reconnect."
        }
    }

    private func refresh(force: Bool = false) async {
        guard !busy, !refreshing else { return }
        refreshing = true
        defer { refreshing = false; syncStarted = nil }
        synced = nil
        warning = ""
        await reload()
        guard connected else { return }
        AppDelegate.schedule()
        syncStarted = Date()
        do {
            try await Library.shared.sync(ifStale:!force)
            warning = ""
            await reload()
            if force && warning.isEmpty && copy != nil { synced = Date() }
        } catch AirError.timeout {
            warning = AirError.timeout.localizedDescription + (copy == nil ? "" : " Showing saved readings.")
        } catch AirError.connection {
            warning = "Google access needs renewal. Disconnect and sign in again when online."
        } catch {
            warning = copy == nil ? "Sync failed. Check your connection." : "Sync unavailable. Showing saved readings."
        }
    }

    private func connect() async {
        guard !busy, let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where:{ $0.activationState == .foregroundActive })?.keyWindow else { return }
        busy = true
        defer { busy = false }
        warning = ""
        do {
            let grant = try await SignIn(window:window).connect()
            try await Library.shared.connect(grant)
        } catch is CancellationError {
        } catch let error as AirError { warning = error.localizedDescription }
        catch { warning = "Couldn’t finish connecting. Check your internet connection." }
        await reload()
        if connected { AppDelegate.schedule() }
    }

    private func disconnect() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await Library.shared.disconnect()
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: AppDelegate.refreshID)
            copy = nil
            question = ""
            synced = nil
            warning = ""
            connected = false
        } catch AirError.busy { warning = "Sync is still running. Try disconnecting again shortly." }
        catch { warning = "Couldn’t finish deleting data. Unlock your phone and try again." }
    }
}

struct ReadingChart: View {
    let data: CopyData
    @Binding var query: Query
    var body: some View {
        let key = measures[query.index]
        let days = Array(data.rows.suffix(query.days))
        VStack(alignment:.leading,spacing:16) {
            HStack {
                Menu {
                    ForEach(measures.indices,id:\.self) { i in
                        Button(measures[i]) { query.index = i; query.operation = "average" }
                    }
                } label: {
                    Label(key,systemImage:"chevron.down").font(.headline).foregroundStyle(mint)
                }
                Spacer()
                Text(units[query.index]).font(.caption)
            }
            Text(query.answer(data.rows)).font(.system(.title3,design:.rounded).weight(.medium))
                .lineSpacing(4).fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
            Chart(days,id:\.date) { day in
                let label = String(day.date.suffix(2))
                if let value = day.values[key] {
                    BarMark(x:.value("Date",label), y:.value(key,value))
                        .cornerRadius(5).foregroundStyle(day.date == days.last?.date ? mint : Color.white.opacity(0.68))
                        .accessibilityLabel(day.date).accessibilityValue(display(value,query.index))
                } else {
                    PointMark(x:.value("Date",label),y:.value(key,0)).symbolSize(0)
                        .annotation(position:.top) { Text("–").font(.caption) }
                        .accessibilityLabel(day.date).accessibilityValue("No reading")
                }
            }.frame(height:155).environment(\.colorScheme,.dark)
            HStack {
                Picker("Calculation",selection:$query.operation) {
                    ForEach(["average","latest","highest","lowest","total"],id:\.self) { Text($0.capitalized) }
                }.tint(mint)
                Spacer()
                Stepper(query.days == 1 ? "1 day" : "\(query.days) days",value:$query.days,in:1...14)
            }.environment(\.colorScheme,.dark)
            Label("Saved " + data.saved.prefix(16).replacingOccurrences(of:"T",with:" ") + " UTC",systemImage:"lock.fill")
                .font(.footnote).foregroundStyle(mint)
        }.padding(18).foregroundStyle(.white).background(ink,in:RoundedRectangle(cornerRadius:26))
    }
}
