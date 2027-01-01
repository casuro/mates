import Foundation

// What the app last told the widgets: who the mates are, and what each was at
// (src/widgets/snapshot.ts writes it, and the notification extension adds the
// news of a push). Times are in milliseconds, as JavaScript counts them.
struct Snapshot: Decodable {
  let v: Int
  /// Whether a mate can be called from here: not one on a Mac.
  let talks: Bool
  /// Lets a link of ours start a call, which one from anywhere else cannot.
  let key: String
  let mates: [Mate]

  /// Nil when nobody is signed in, or the app has not written one yet.
  static func read() -> Snapshot? {
    // The App Group is named after the app's id, which is this extension's without its last part.
    guard let own = Bundle.main.bundleIdentifier else { return nil }
    let app = own.split(separator: ".").dropLast().joined(separator: ".")
    guard
      let text = UserDefaults(suiteName: "group.\(app)")?.string(forKey: "widgets"),
      let snapshot = try? JSONDecoder().decode(Snapshot.self, from: Data(text.utf8)),
      snapshot.v == 1
    else { return nil }
    return snapshot
  }

  /// For the widget gallery, when there are no mates to show there.
  static let sample = Snapshot(
    v: 1,
    talks: true,
    key: "",
    mates: [
      Mate(id: "1", name: "Mila", face: "penguin", at: nil, needsUntil: .greatestFiniteMagnitude, workUntil: nil),
      Mate(id: "2", name: "Otto", face: "koala", at: nil, needsUntil: nil, workUntil: .greatestFiniteMagnitude),
      Mate(id: "3", name: "June", face: "red-panda", at: Date.now.timeIntervalSince1970 * 1000, needsUntil: nil, workUntil: nil),
    ]
  )

  /// Who needs the person first, then who is working, then who was last talked to: the order changes as states run out.
  func inOrder(at date: Date) -> [Mate] {
    mates.sorted { a, b in
      let first = a.state(at: date).rank
      let second = b.state(at: date).rank
      return first == second ? (a.at ?? 0) > (b.at ?? 0) : first < second
    }
  }

  func waiting(at date: Date) -> [Mate] {
    inOrder(at: date).filter { $0.state(at: date) == .needsYou }
  }

  /// Now, and each moment after it at which something shown here stops being true.
  func moments(from now: Date) -> [Date] {
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: now)
    // "4:50 PM" becomes "Yesterday" at midnight, and a date at the one after.
    let midnights = [1, 2].compactMap { calendar.date(byAdding: .day, value: $0, to: today) }
    let ends = mates.flatMap { [$0.needsUntil, $0.workUntil] }.compactMap { $0 }.map { Date(timeIntervalSince1970: $0 / 1000) }
    var moments = [now]
    for moment in (midnights + ends).sorted() where moment > now && moment <= midnights.last ?? now {
      // Those that come close together are one, the last of them.
      if let last = moments.last, moments.count > 1, moment.timeIntervalSince(last) < 60 { moments.removeLast() }
      moments.append(moment)
    }
    return moments
  }
}

struct Mate: Decodable, Identifiable {
  let id: String
  let name: String
  /// The name of its picture in the asset catalogue.
  let face: String
  let at: Double?
  let needsUntil: Double?
  let workUntil: Double?

  func state(at date: Date) -> MateState {
    let now = date.timeIntervalSince1970 * 1000
    if let needsUntil, needsUntil > now { return .needsYou }
    if let workUntil, workUntil > now { return .working }
    return .resting
  }

  /// "Needs you", "Working", or when it was last talked to, as the app's list says it (src/lib/when.ts).
  func words(at date: Date) -> String {
    switch state(at: date) {
    case .needsYou: return "Needs you"
    case .working: return "Working"
    case .resting:
      guard let at else { return "" }
      let then = Date(timeIntervalSince1970: at / 1000)
      let calendar = Calendar.current
      let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: then), to: calendar.startOfDay(for: date)).day ?? 0
      if days <= 0 { return then.formatted(date: .omitted, time: .shortened) }
      if days == 1 { return "Yesterday" }
      return then.formatted(.dateTime.month(.abbreviated).day())
    }
  }

  var chat: URL? { URL(string: "mates://mate/\(id)") }

  /// Opens the chat and starts a call in it. The app starts one only for a link with its own key (src/widgets/snapshot.ts, mayTalk).
  func call(key: String) -> URL? { URL(string: "mates://mate/\(id)?talk=1&key=\(key)") }
}

enum MateState {
  case needsYou, working, resting

  var rank: Int {
    switch self {
    case .needsYou: return 0
    case .working: return 1
    case .resting: return 2
    }
  }
}
