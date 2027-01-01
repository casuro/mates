import AVFoundation
import CarPlay
import UIKit

// The car's screen: the voice screen, and over it the list of mates. CarPlay
// draws both. Apple lets an app of this kind (a voice-based conversational app,
// iOS 26.4) listen only while its voice screen is shown, so JavaScript is told
// whenever that stops being so and ends the call.
@available(iOS 26.4, *)
@MainActor
final class CarScreen: NSObject, CPInterfaceControllerDelegate {
  static let shared = CarScreen()

  /// To JavaScript (CarModule.swift).
  var tell: ((String, [String: Any]) -> Void)?

  private var controller: CPInterfaceController?
  private var visible = false
  private var template: CPVoiceControlTemplate?
  private var key = ""
  private var phase = ""
  private var list: CPListTemplate?
  private var rows: [CarRow] = []
  private var pictures: [String: UIImage] = [:]
  private var clock: Timer?
  private var opened: [String] = []
  private var goodbye: UIBackgroundTaskIdentifier = .invalid

  // MARK: The scene

  func connect(_ controller: CPInterfaceController) {
    self.controller = controller
    controller.delegate = self
    key = ""
    // CarPlay wants a screen at once. JavaScript may still be starting.
    let starting = CPVoiceControlState(identifier: "starting", titleVariants: ["Mates"], image: UIImage(systemName: "waveform"), repeats: false)
    let first = CPVoiceControlTemplate(voiceControlStates: [starting])
    template = first
    controller.setRootTemplate(first, animated: false, completion: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
  }

  func disconnect() {
    NotificationCenter.default.removeObserver(self, name: AVAudioSession.interruptionNotification, object: nil)
    controller = nil
    template = nil
    list = nil
    key = ""
    setVisible(false)
  }

  func setVisible(_ now: Bool) {
    guard now != visible else { return }
    visible = now
    if now {
      stayAwake(false)
      // With the phone locked its display stands still, and with it React
      // Native's short timers. This one does not (src/car/timers.ts).
      clock = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { _ in
        MainActor.assumeIsolated { CarScreen.shared.tell?("tick", [:]) }
      }
    } else {
      // A few seconds, so that JavaScript can end the call properly.
      stayAwake(true)
      clock?.invalidate()
      clock = nil
    }
    hello()
  }

  func hello() {
    tell?("change", ["visible": visible])
    guard tell != nil, visible else { return }
    let links = opened
    opened = []
    links.forEach { tell?("open", ["url": $0]) }
  }

  func open(_ url: URL) {
    opened.append(url.absoluteString)
    if visible { hello() }
  }

  private func stayAwake(_ on: Bool) {
    if goodbye != .invalid {
      UIApplication.shared.endBackgroundTask(goodbye)
      goodbye = .invalid
    }
    guard on else { return }
    goodbye = UIApplication.shared.beginBackgroundTask {
      MainActor.assumeIsolated { CarScreen.shared.stayAwake(false) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
      guard let self, !self.visible else { return }
      self.stayAwake(false)
    }
  }

  // A phone call, Siri or another app took the sound.
  @objc nonisolated private func interrupted(_ note: Notification) {
    let kind = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
    guard kind == AVAudioSession.InterruptionType.began.rawValue else { return }
    DispatchQueue.main.async { CarScreen.shared.tell?("interrupted", [:]) }
  }

  // MARK: The voice screen

  func show(_ voice: CarVoice) {
    guard let controller else { return }
    phase = voice.phase
    if voice.key == key {
      if template?.activeStateIdentifier != phase { template?.activateVoiceControlState(withIdentifier: phase) }
      return
    }
    guard !voice.phases.isEmpty else { return }
    key = voice.key

    // The one to begin with comes first: that is the one CarPlay shows.
    let ordered = voice.phases.filter { $0.id == voice.phase } + voice.phases.filter { $0.id != voice.phase }
    let next = CPVoiceControlTemplate(voiceControlStates: ordered.map { state($0) })
    if let title = voice.list {
      next.trailingNavigationBarButtons = [
        CPBarButton(title: title) { _ in MainActor.assumeIsolated { CarScreen.shared.showList() } }
      ]
    }
    template = next
    list = nil
    controller.setRootTemplate(next, animated: false, completion: nil)
  }

  // The call may have moved on while CarPlay was drawing, or under the list.
  func templateDidAppear(_ shown: CPTemplate, animated: Bool) {
    guard let template, shown === template, !key.isEmpty, template.activeStateIdentifier != phase else { return }
    template.activateVoiceControlState(withIdentifier: phase)
  }

  private func state(_ phase: CarPhase) -> CPVoiceControlState {
    let image = phase.image.flatMap { picture($0) } ?? UIImage(systemName: "waveform")
    let state = CPVoiceControlState(identifier: phase.id, titleVariants: [phase.title], image: image, repeats: false)
    state.actionButtons = phase.actions.prefix(CPVoiceControlState.maximumActionButtonCount).compactMap { action in
      guard let symbol = UIImage(systemName: action.symbol) else { return nil }
      let id = action.id
      let button = CPButton(image: symbol) { _ in
        DispatchQueue.main.async { CarScreen.shared.tell?("press", ["id": id]) }
      }
      button.title = action.title
      return button
    }
    return state
  }

  // MARK: The list

  func show(_ rows: [CarRow]) {
    self.rows = rows
    list?.updateSections([section()])
  }

  private func showList() {
    guard let controller, controller.topTemplate === template else { return }
    // The voice screen is covered from here on.
    tell?("list", [:])
    let next = CPListTemplate(title: "Mates", sections: [section()])
    list = next
    controller.pushTemplate(next, animated: true, completion: nil)
  }

  private func section() -> CPListSection {
    CPListSection(items: rows.prefix(CPListTemplate.maximumItemCount).map { row in
      let item = CPListItem(text: row.title, detailText: nil, image: row.image.flatMap { picture($0) })
      let id = row.id
      item.handler = { _, done in
        done()
        DispatchQueue.main.async { CarScreen.shared.pick(id) }
      }
      return item
    })
  }

  private func pick(_ id: String) {
    list = nil
    // The call may only start once the voice screen is back.
    controller?.popToRootTemplate(animated: true) { _, _ in
      DispatchQueue.main.async { CarScreen.shared.tell?("pick", ["id": id]) }
    }
  }

  /// One of the app's own pictures, which are files of the app. In development they come from Metro and are left out.
  private func picture(_ address: String) -> UIImage? {
    if let had = pictures[address] { return had }
    guard let url = URL(string: address), url.isFileURL, let image = UIImage(contentsOfFile: url.path) else { return nil }
    // CarPlay shows at most 150 points here, and keeps no more of it than that.
    let small = image.preparingThumbnail(of: CGSize(width: 300, height: 300)) ?? image
    let made = small.cgImage.map { UIImage(cgImage: $0, scale: 2, orientation: .up) } ?? small
    pictures[address] = made
    return made
  }
}

/// CarPlay makes one when the person opens Mates in the car. The app's own
/// (plugins/with-carplay.js) adds how the app is started, which may happen here
/// with no screen of the phone on.
@available(iOS 26.4, *)
open class CarSceneBase: UIResponder, CPTemplateApplicationSceneDelegate {
  open func startApp() {}

  public func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect interfaceController: CPInterfaceController) {
    CarScreen.shared.connect(interfaceController)
    startApp()
  }

  public func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController interfaceController: CPInterfaceController) {
    CarScreen.shared.disconnect()
  }

  public func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    options.urlContexts.forEach { CarScreen.shared.open($0.url) }
  }

  public func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    contexts.forEach { CarScreen.shared.open($0.url) }
  }

  public func sceneDidBecomeActive(_ scene: UIScene) {
    CarScreen.shared.setVisible(true)
  }

  public func sceneDidEnterBackground(_ scene: UIScene) {
    CarScreen.shared.setVisible(false)
  }
}
