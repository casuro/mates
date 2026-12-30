import AppKit
import AVFoundation
import FreefallClient
import FreefallCore
import Speech

/// The four permissions. Nothing here asks macOS except `ask`.
struct Allowed: Equatable {
    var screen: Bool, accessibility: Bool, microphone: Bool, input: Bool

    static let all = Allowed(screen: true, accessibility: true, microphone: true, input: true)

    /// The test's answers, read once as macOS does for screen and input; without them everything is allowed.
    private static let pretended: Allowed? = {
        guard Owner.setting("MATES_MAC_PRETEND") != nil else { return nil }
        guard let folder = getenv("MATES_MAC_DATA"), let d = FileManager.default.contents(atPath: String(cString: folder) + "/pretend.json"),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return all }
        return Allowed(o)
    }()

    static var now: Allowed {
        pretended ?? Allowed(screen: CGPreflightScreenCaptureAccess(), accessibility: AXPermission.trusted,
                microphone: AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
                    && SFSpeechRecognizer.authorizationStatus() == .authorized,
                input: CGPreflightListenEventAccess())
    }

    var line: [String: Any] {
        ["is": "allowed", "screen": screen, "accessibility": accessibility, "microphone": microphone, "input": input]
    }

    /// What a job needs and does not have, in the words of System Settings.
    var missing: [String] {
        [screen ? nil : "Screen Recording", accessibility ? nil : "Accessibility", input ? nil : "Input Monitoring"].compactMap { $0 }
    }

    /// Screen Recording and Input Monitoring turned on while we run show only in a new process.
    static func fresh(_ then: @escaping (Allowed?) -> Void) {
        let p = Process(), pipe = Pipe()
        p.executableURL = Bundle.main.executableURL
        p.arguments = ["--allowed"]
        p.standardOutput = pipe
        p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { _ in
            let o = try? JSONSerialization.jsonObject(with: pipe.fileHandleForReading.readDataToEndOfFile()) as? [String: Any]
            let a = o.map { Allowed($0) }
            DispatchQueue.main.async { then(a) }
        }
        do { try p.run() } catch { then(nil) }
    }

    /// macOS asks once; after that only its settings page helps.
    static func ask(_ what: String, data: URL) {
        let asked = data.appendingPathComponent("asked-\(what)")
        let again = FileManager.default.fileExists(atPath: asked.path)
        FileManager.default.createFile(atPath: asked.path, contents: nil)
        func page(_ name: String) {
            if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(name)") { NSWorkspace.shared.open(u) }
        }
        switch what {
        case "screen":
            if again { page("ScreenCapture") } else { _ = CGRequestScreenCaptureAccess() }
        case "accessibility":
            if again { page("Accessibility") } else { _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary) }
        case "input":
            if again { page("ListenEvent") } else { _ = CGRequestListenEventAccess() }
        case "microphone":
            let mic = AVCaptureDevice.authorizationStatus(for: .audio)
            func speech() {
                switch SFSpeechRecognizer.authorizationStatus() {
                case .notDetermined: SFSpeechRecognizer.requestAuthorization { _ in }
                case .authorized: break
                default: page("SpeechRecognition")
                }
            }
            if mic == .notDetermined {
                AVCaptureDevice.requestAccess(for: .audio) { ok in if ok { DispatchQueue.main.async { speech() } } }
            } else if mic == .authorized { speech() } else { page("Microphone") }
        default: break
        }
    }
}

extension Allowed {
    init(_ o: [String: Any]) {
        func on(_ what: String) -> Bool { o[what] as? Bool ?? false }
        self.init(screen: on("screen"), accessibility: on("accessibility"), microphone: on("microphone"), input: on("input"))
    }
}
