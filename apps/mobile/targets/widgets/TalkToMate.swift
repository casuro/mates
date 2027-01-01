import AppIntents
import SwiftUI
import WidgetKit

// One mate the person chose, a tap away: it opens the chat and starts the
// call. A mate on a Mac cannot be called from the phone, so there it opens the
// chat.

struct MateEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Mate"
  static let defaultQuery = MateQuery()

  let id: String
  let name: String

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct MateQuery: EntityQuery {
  /// Those last talked to first, as in the app, and whoever waits or works no further up.
  private func all() -> [MateEntity] {
    (Snapshot.read()?.mates ?? [])
      .sorted { ($0.at ?? 0) > ($1.at ?? 0) }
      .map { MateEntity(id: $0.id, name: $0.name) }
  }

  func entities(for identifiers: [String]) async throws -> [MateEntity] {
    all().filter { identifiers.contains($0.id) }
  }

  func suggestedEntities() async throws -> [MateEntity] { all() }

  func defaultResult() async -> MateEntity? { all().first }
}

struct ChooseMate: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Talk to a mate"
  static let description = IntentDescription("Choose who a tap calls.")

  @Parameter(title: "Mate")
  var mate: MateEntity?
}

struct TalkEntry: TimelineEntry {
  let date: Date
  let snapshot: Snapshot?
  let mate: Mate?
}

struct TalkProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> TalkEntry { sample }

  func snapshot(for configuration: ChooseMate, in context: Context) async -> TalkEntry {
    let now = entry(for: configuration)
    return context.isPreview && now.mate == nil ? sample : now
  }

  func timeline(for configuration: ChooseMate, in context: Context) async -> Timeline<TalkEntry> {
    // It changes only when the mates do, and the app says so then.
    Timeline(entries: [entry(for: configuration)], policy: .never)
  }

  private var sample: TalkEntry { TalkEntry(date: .now, snapshot: .sample, mate: Snapshot.sample.mates.first) }

  /// The mate as it is now: it may have another name since it was chosen, or be gone.
  private func entry(for configuration: ChooseMate) -> TalkEntry {
    let snapshot = Snapshot.read()
    return TalkEntry(date: .now, snapshot: snapshot, mate: snapshot?.mates.first { $0.id == configuration.mate?.id })
  }
}

struct TalkToMate: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "TalkToMate", intent: ChooseMate.self, provider: TalkProvider()) { entry in
      TalkView(entry: entry).onWidgetBackground()
    }
    .configurationDisplayName("Talk to a mate")
    .description("Call a mate with one tap.")
    .supportedFamilies([.systemSmall, .accessoryCircular])
  }
}

struct TalkView: View {
  @Environment(\.widgetFamily) private var family
  @Environment(\.redactionReasons) private var redacted
  @Environment(\.showsWidgetContainerBackground) private var onBackground
  let entry: TalkEntry

  private var talks: Bool { entry.snapshot?.talks ?? false }
  private var verb: String { talks ? "Talk to" : "Chat with" }
  private var symbol: String { talks ? "waveform" : "bubble.left.fill" }
  private var link: URL? {
    guard let snapshot = entry.snapshot, let mate = entry.mate else { return nil }
    return snapshot.talks ? mate.call(key: snapshot.key) : mate.chat
  }

  var body: some View {
    if let mate = entry.mate {
      content(mate)
        .spoken(redacted.contains(.privacy) ? "\(verb) a mate" : "\(verb) \(mate.name)")
        .widgetURL(link)
    } else if family == .accessoryCircular {
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "waveform").font(.title2)
      }
      .spoken(entry.snapshot == nil ? "Open Mates" : "Choose a mate")
    } else if let snapshot = entry.snapshot, !snapshot.mates.isEmpty {
      // None was chosen, or the chosen one is gone: another one is not called in its place.
      VStack(spacing: 4) {
        Text("Choose a mate").font(.headline)
        Text("Touch and hold, then Edit Widget.").font(.subheadline).foregroundStyle(.secondary)
      }
      .multilineTextAlignment(.center)
      .minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .accessibilityElement(children: .combine)
    } else {
      Nobody(signedOut: entry.snapshot == nil)
    }
  }

  @ViewBuilder private func content(_ mate: Mate) -> some View {
    if family == .accessoryCircular {
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Face(mate: mate, size: 32).privacySensitive()
          Image(systemName: symbol).font(.caption2.bold()).widgetAccentable()
        }
      }
    } else {
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .top) {
          Face(mate: mate, size: 56)
          Spacer(minLength: 4)
          Image(systemName: symbol).font(.title2).foregroundStyle(Color("working")).widgetAccentable()
        }
        Spacer(minLength: 2)
        Text(verb)
          .font(onBackground ? .subheadline : .title3)
          .foregroundStyle(.secondary)
        Text(mate.name)
          .font(onBackground ? .headline : .title2.bold())
      }
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
  }
}
