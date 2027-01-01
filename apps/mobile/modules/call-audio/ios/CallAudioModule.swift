import AVFoundation
import ExpoModulesCore
import WebRTC

// WebRTC opens the audio session for a phone held to the ear. A call with a
// mate is had looking at the chat, so it plays through the loudspeaker;
// headphones and Bluetooth, when connected, still come first.
public class CallAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CallAudio")

    Function("useSpeaker") {
      let config = RTCAudioSessionConfiguration.webRTC()
      config.category = AVAudioSession.Category.playAndRecord.rawValue
      config.mode = AVAudioSession.Mode.voiceChat.rawValue
      config.categoryOptions = [.defaultToSpeaker, .allowBluetoothHFP]
      RTCAudioSessionConfiguration.setWebRTC(config)
    }

    // In the car the sound goes where CarPlay sends it, and the phone's
    // loudspeaker must not take it.
    Function("useCar") {
      let config = RTCAudioSessionConfiguration.webRTC()
      config.category = AVAudioSession.Category.playAndRecord.rawValue
      config.mode = AVAudioSession.Mode.voiceChat.rawValue
      config.categoryOptions = [.allowBluetoothHFP]
      RTCAudioSessionConfiguration.setWebRTC(config)
    }
  }
}
