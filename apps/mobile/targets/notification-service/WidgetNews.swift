import Foundation
import WidgetKit

// What a push says about a mate, for the widgets: the app is mostly not
// running when one arrives. It changes the snapshot the app wrote
// (src/widgets/snapshot.ts) and never makes one, so nothing comes back after a
// sign-out, and a push for another account changes nothing.
struct WidgetNews {
  private static let key = "widgets"
  /// How long the server lets a request wait (apps/web/convex/mates, APPROVAL_TTL_MS).
  private static let requestLasts: Double = 24 * 60 * 60 * 1000

  private let account: String
  private let mate: String
  private let needsYou: Bool

  init?(data: [String: Any]?, body: String) {
    guard let account = data?["accountId"] as? String, let mate = data?["sender"] as? String else { return nil }
    self.account = account
    self.mate = mate
    // A push does not name its kind. Only a request opens a channel, and one in
    // a mate's own chat is told by the words the server begins it with
    // (apps/web/convex/mates/outsideRing.ts). tests/mobile-widgets.test.mjs holds the two together.
    needsYou = data?["mateId"] == nil || body == "Needs your approval." || body.hasPrefix("Needs your approval to send ")
  }

  func write() {
    // The App Group is named after the app's id, which is this extension's without its last part.
    guard let own = Bundle.main.bundleIdentifier else { return }
    let app = own.split(separator: ".").dropLast().joined(separator: ".")
    guard
      let shared = UserDefaults(suiteName: "group.\(app)"),
      let text = shared.string(forKey: Self.key),
      var snapshot = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
      snapshot["v"] as? Int == 1,
      snapshot["account"] as? String == account,
      var mates = snapshot["mates"] as? [[String: Any]],
      let index = mates.firstIndex(where: { $0["id"] as? String == mate })
    else { return }

    let now = (Date().timeIntervalSince1970 * 1000).rounded()
    if needsYou {
      mates[index]["needsUntil"] = now + Self.requestLasts
    } else {
      // It replied, or could not finish: either way it is not working any more.
      mates[index]["at"] = now
      mates[index]["workUntil"] = nil
    }
    snapshot["mates"] = mates
    guard let changed = try? JSONSerialization.data(withJSONObject: snapshot) else { return }
    shared.set(String(decoding: changed, as: UTF8.self), forKey: Self.key)
    WidgetCenter.shared.reloadAllTimelines()
  }
}
