import SwiftUI
import WidgetKit

// The widgets: the mates and what they are at, a mate to talk to, and who
// waits for the person. They show what the app last wrote down (Snapshot.swift)
// and ask nobody for more.
@main
struct MatesBundle: WidgetBundle {
  var body: some Widget {
    YourMates()
    TalkToMate()
    WaitingOnYou()
  }
}

struct MatesEntry: TimelineEntry {
  let date: Date
  let snapshot: Snapshot?
}

struct MatesProvider: TimelineProvider {
  func placeholder(in context: Context) -> MatesEntry {
    MatesEntry(date: .now, snapshot: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (MatesEntry) -> Void) {
    let snapshot = Snapshot.read()
    // The gallery shows what the widget is for, also to somebody without mates.
    let empty = snapshot?.mates.isEmpty ?? true
    completion(MatesEntry(date: .now, snapshot: context.isPreview && empty ? .sample : snapshot))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<MatesEntry>) -> Void) {
    let now = Date.now
    guard let snapshot = Snapshot.read() else {
      // The app has them drawn again once there is something to show.
      completion(Timeline(entries: [MatesEntry(date: now, snapshot: nil)], policy: .never))
      return
    }
    // What may not be true any more goes by itself, without the app: nothing here looks live for longer than it is known.
    completion(Timeline(entries: snapshot.moments(from: now).map { MatesEntry(date: $0, snapshot: snapshot) }, policy: .atEnd))
  }
}

// MARK: - Your mates

struct YourMates: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "YourMates", provider: MatesProvider()) { entry in
      YourMatesView(entry: entry).onWidgetBackground()
    }
    .configurationDisplayName("Your mates")
    .description("Who needs you, and who is working.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}

struct YourMatesView: View {
  @Environment(\.widgetFamily) private var family
  let entry: MatesEntry

  var body: some View {
    let mates = entry.snapshot?.inOrder(at: entry.date) ?? []
    if let first = mates.first {
      switch family {
      case .systemSmall:
        OneMate(mate: first, waiting: entry.snapshot?.waiting(at: entry.date).count ?? 0, date: entry.date)
      case .systemLarge:
        MateRows(mates: mates, most: 6, date: entry.date)
      default:
        MateRows(mates: mates, most: 3, date: entry.date)
      }
    } else {
      Nobody(signedOut: entry.snapshot == nil)
    }
  }
}

/// The mate that matters most. Also what StandBy and the car show, without the background and from further away.
struct OneMate: View {
  @Environment(\.showsWidgetContainerBackground) private var onBackground
  let mate: Mate
  /// How many need the person, this one among them.
  let waiting: Int
  let date: Date

  private var others: String? { waiting > 1 ? "+\(waiting - 1) more" : nil }

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(alignment: .top) {
        Face(mate: mate, size: 56)
        Spacer(minLength: 4)
        if let others {
          Text(others).font(.caption.weight(.semibold)).lineLimit(1)
        }
      }
      Spacer(minLength: 2)
      Text(mate.name)
        .font(onBackground ? .headline : .title2.bold())
        .lineLimit(1)
      StateLine(mate: mate, date: date)
        .font(onBackground ? .subheadline : .title3)
    }
    .minimumScaleFactor(0.7)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .spoken([mate.name, mate.words(at: date), waiting > 1 ? "\(waiting) mates need you" : ""].filter { !$0.isEmpty }.joined(separator: ", "))
    .widgetURL(mate.chat)
  }
}

/// As many as there is room for: with larger text, fewer.
struct MateRows: View {
  let mates: [Mate]
  let most: Int
  let date: Date

  var body: some View {
    ViewThatFits(in: .vertical) {
      rows(most)
      rows(most - 1)
      rows(most - 2)
      rows(most / 2)
      rows(1)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }

  private func rows(_ count: Int) -> some View {
    VStack(spacing: 8) {
      ForEach(mates.prefix(count)) { mate in
        MateRow(mate: mate, date: date)
      }
    }
  }
}

struct MateRow: View {
  let mate: Mate
  let date: Date

  var body: some View {
    if let chat = mate.chat {
      Link(destination: chat) {
        HStack(spacing: 10) {
          Face(mate: mate, size: 36)
          Text(mate.name).font(.body.weight(.medium)).lineLimit(1)
          Spacer(minLength: 8)
          StateLine(mate: mate, date: date).font(.subheadline).layoutPriority(1)
        }
        .spoken([mate.name, mate.words(at: date)].filter { !$0.isEmpty }.joined(separator: ", "))
      }
    }
  }
}

// MARK: - Waiting on you

struct WaitingOnYou: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "WaitingOnYou", provider: MatesProvider()) { entry in
      WaitingView(entry: entry).onWidgetBackground()
    }
    .configurationDisplayName("Waiting on you")
    .description("How many mates need you, and who.")
    .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
  }
}

struct WaitingView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.redactionReasons) private var redacted
  let entry: MatesEntry

  private var waiting: [Mate] { entry.snapshot?.waiting(at: entry.date) ?? [] }
  private var names: String { waiting.map(\.name).joined(separator: ", ") }
  private var count: String {
    if entry.snapshot == nil { return "Open Mates" }
    switch waiting.count {
    case 0: return "No one needs you"
    case 1: return "1 mate needs you"
    default: return "\(waiting.count) mates need you"
    }
  }

  var body: some View {
    content
      // Not read out either while iOS keeps the names off a locked phone.
      .spoken(waiting.isEmpty || redacted.contains(.privacy) ? count : "\(count): \(names)")
      // One opens its chat; of several, the app shows all.
      .widgetURL(waiting.count == 1 ? waiting[0].chat : nil)
  }

  @ViewBuilder private var content: some View {
    switch family {
    case .accessoryInline:
      // One line, which iOS draws in its own type.
      if waiting.count == 1, !redacted.contains(.privacy) {
        Text("\(waiting[0].name) needs you").privacySensitive()
      } else {
        Text(count)
      }
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        if waiting.isEmpty {
          Image(systemName: "checkmark").font(.title2)
        } else {
          VStack(spacing: 0) {
            Image(systemName: "exclamationmark.bubble.fill").font(.caption)
            Text("\(waiting.count)").font(.title2.bold()).minimumScaleFactor(0.6)
          }
          .widgetAccentable()
        }
      }
    default:
      VStack(alignment: .leading, spacing: 2) {
        Text(count).font(.headline).lineLimit(1).minimumScaleFactor(0.7).widgetAccentable()
        if !waiting.isEmpty {
          Text(names).lineLimit(2).privacySensitive()
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
  }
}
