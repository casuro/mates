import AVFoundation
import ExpoModulesCore

// What the app's JavaScript (src/car) says to the car's screen, and hears from
// it. What is on the screen is decided there; CarScreen.swift only draws it.

struct CarAction: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  /// The name of an SF Symbol.
  @Field var symbol: String = ""
}

/// One of the things the voice screen can say. CarPlay wants all of them before it shows the first.
struct CarPhase: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  /// The address of a picture, or nothing.
  @Field var image: String?
  @Field var actions: [CarAction] = []
}

struct CarVoice: Record {
  /// Another key is another screen; the same one only moves to its `phase`.
  @Field var key: String = ""
  @Field var phases: [CarPhase] = []
  @Field var phase: String = ""
  /// What the button that opens the list says. Without it there is none.
  @Field var list: String?
}

struct CarRow: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var image: String?
}

public class CarModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MatesCar")
    Events("change", "press", "pick", "list", "open", "interrupted", "tick")

    // Whether this build was made for CarPlay (plugins/with-carplay.js).
    Constant("enabled") { CarModule.isInManifest }

    OnCreate {
      DispatchQueue.main.async { [weak self] in
        guard #available(iOS 26.4, *) else { return }
        CarScreen.shared.tell = { [weak self] name, body in self?.sendEvent(name, body) }
      }
    }

    // JavaScript may have started after the car connected, and then heard nothing of it.
    Function("hello") {
      DispatchQueue.main.async {
        guard #available(iOS 26.4, *) else { return }
        CarScreen.shared.hello()
      }
    }

    Function("show") { (voice: CarVoice) in
      DispatchQueue.main.async {
        guard #available(iOS 26.4, *) else { return }
        CarScreen.shared.show(voice)
      }
    }

    Function("rows") { (rows: [CarRow]) in
      DispatchQueue.main.async {
        guard #available(iOS 26.4, *) else { return }
        CarScreen.shared.show(rows)
      }
    }

    // iOS asks for the microphone on the phone, which may be locked in a pocket:
    // in the car it is only looked up.
    Function("mayListen") { () -> Bool in
      AVAudioSession.sharedInstance().recordPermission == .granted
    }
  }

  private static var isInManifest: Bool {
    let manifest = Bundle.main.object(forInfoDictionaryKey: "UIApplicationSceneManifest") as? [String: Any]
    let scenes = manifest?["UISceneConfigurations"] as? [String: Any]
    return scenes?["CPTemplateApplicationSceneSessionRoleApplication"] != nil
  }
}
