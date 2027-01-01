import SwiftUI
import WidgetKit

// What the widgets are made of.

/// A mate's animal. Its name is always beside it or read out, so the picture itself is not.
struct Face: View {
  let mate: Mate
  let size: CGFloat

  var body: some View {
    picture
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }

  @ViewBuilder private var picture: some View {
    let image = Image(mate.face).resizable()
    // Where the person tints their Home Screen, the animal takes the tint and keeps its shading.
    if #available(iOS 18.0, *) {
      image.widgetAccentedRenderingMode(.desaturated)
    } else {
      image
    }
  }
}

/// What a mate is at. The words say it all: a colour may be taken away, and is not seen by everybody.
struct StateLine: View {
  let mate: Mate
  let date: Date

  var body: some View {
    HStack(spacing: 4) {
      switch mate.state(at: date) {
      case .needsYou:
        Image(systemName: "exclamationmark.circle.fill").foregroundStyle(Color("needs")).widgetAccentable()
        Text(mate.words(at: date)).foregroundStyle(.primary)
      case .working:
        Image(systemName: "ellipsis.circle.fill").foregroundStyle(Color("working")).widgetAccentable()
        Text(mate.words(at: date)).foregroundStyle(.secondary)
      case .resting:
        Text(mate.words(at: date)).foregroundStyle(.secondary)
      }
    }
    .lineLimit(1)
  }
}

/// In place of mates, when there are none to show.
struct Nobody: View {
  /// Nobody is signed in, as far as the widget knows.
  let signedOut: Bool

  var body: some View {
    VStack(spacing: 4) {
      Text(signedOut ? "Open Mates" : "No mates yet").font(.headline)
      Text(signedOut ? "Your mates show up here." : "Make one in the app.")
        .font(.subheadline)
        .foregroundStyle(.secondary)
    }
    .multilineTextAlignment(.center)
    .minimumScaleFactor(0.7)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
  }
}

extension View {
  /// The background every widget has to have. iOS takes it away on the Lock Screen, in StandBy, in the car and under a tint.
  func onWidgetBackground() -> some View {
    containerBackground(for: .widget) { Color("$widgetBackground") }
  }

  /// Read out as one thing.
  func spoken(_ words: String) -> some View {
    accessibilityElement(children: .ignore).accessibilityLabel(Text(words))
  }
}
