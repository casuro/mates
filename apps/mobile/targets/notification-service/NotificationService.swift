import Intents
import UserNotifications

// A push from a mate arrives with the mate's name as its title and, in its
// data, who it is from and a picture of them (apps/web/convex/mates/push.ts).
// iOS shows the app's icon on a notification unless it is a message from
// someone: this turns the push into one (an incoming INSendMessageIntent
// from the mate), so the mate's face stands where the icon would, with the
// icon small in its corner. A push without a picture, or whose picture
// cannot be fetched in time, is shown as it came, under Casuro's icon.
class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    deliver = contentHandler
    original = request.content

    // Expo's push service carries the notification's own data under "body".
    let data = request.content.userInfo["body"] as? [String: Any]
    // First, since iOS may stop this as soon as the notification is handed back. It is a small local write.
    WidgetNews(data: data, body: request.content.body)?.write()
    guard
      let sender = data?["sender"] as? String,
      let address = data?["image"] as? String,
      let url = URL(string: address)
    else {
      finish(request.content)
      return
    }

    URLSession.shared.dataTask(with: url) { [weak self] bytes, response, _ in
      guard let self = self else { return }
      guard let bytes = bytes, (response as? HTTPURLResponse)?.statusCode == 200 else {
        self.finish(request.content)
        return
      }
      let person = INPerson(
        personHandle: INPersonHandle(value: sender, type: .unknown),
        nameComponents: nil,
        displayName: request.content.title,
        image: INImage(imageData: bytes),
        contactIdentifier: nil,
        customIdentifier: sender
      )
      let intent = INSendMessageIntent(
        recipients: nil,
        outgoingMessageType: .outgoingMessageText,
        content: request.content.body,
        speakableGroupName: nil,
        conversationIdentifier: sender,
        serviceName: nil,
        sender: person,
        attachments: nil
      )
      let interaction = INInteraction(intent: intent, response: nil)
      interaction.direction = .incoming
      interaction.donate { _ in
        let updated = try? request.content.updating(from: intent)
        self.finish(updated ?? request.content)
      }
    }.resume()
  }

  // iOS is about to give up waiting: show the push as it came.
  override func serviceExtensionTimeWillExpire() {
    if let original = original { finish(original) }
  }

  private func finish(_ content: UNNotificationContent) {
    deliver?(content)
    deliver = nil
  }
}
