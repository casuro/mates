import FreefallClient
import Speech

/// Makes words of sound, one round after another. All of it on the main thread.
protocol Recognizer: AnyObject {
    /// `names` can come up. `heard` gets all words of the round so far, each time there are more; the last time with
    /// `true`, also when there were none.
    func start(names: [String], _ heard: @escaping (String, Bool) -> Void)
    /// PCM16, 24 kHz, one channel.
    func hear(_ pcm: Data)
    /// No more sound comes: the last words follow.
    func end()
    func cancel()
}

/// Apple's, on this Mac only.
final class AppleRecognizer: Recognizer {
    private let speech: SFSpeechRecognizer
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var sure = "", words = ""  // of the parts before a pause, and with the present one

    init?() {
        guard let s = [Locale.current, Locale(identifier: "en-US")].lazy.compactMap({ SFSpeechRecognizer(locale: $0) })
            .first(where: { $0.supportsOnDeviceRecognition }) else { return nil }
        speech = s
    }

    func start(names: [String], _ heard: @escaping (String, Bool) -> Void) {
        cancel()
        let q = AppleOnDeviceSpeech.request()
        q.shouldReportPartialResults = true
        q.contextualStrings = names
        (request, sure, words) = (q, "", "")
        task = speech.recognitionTask(with: q) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.request === q else { return }
                if let result, case let text = result.bestTranscription.formattedString, !text.isEmpty {
                    self.words = self.sure.isEmpty ? text : self.sure + " " + text
                    // After a pause it starts from nothing in the same round; this comes just before.
                    if result.speechRecognitionMetadata != nil { self.sure = self.words }
                }
                if let error { Lines.log("speech: \((error as NSError).domain) \((error as NSError).code)") }  // silence is one too
                let last = result?.isFinal == true || error != nil
                if last { (self.request, self.task) = (nil, nil) }
                heard(self.words, last)
            }
        }
    }

    func hear(_ pcm: Data) { if let b = AppleOnDeviceSpeech.buffer(pcm) { request?.append(b) } }

    func end() { request?.endAudio() }

    func cancel() {
        let old = (request, task)
        (request, task) = (nil, nil)
        old.0?.endAudio()
        old.1?.cancel()
    }
}

/// The test's: says the words it is given one every 0.1 s, with "|700|" for a pause in ms.
final class PretendRecognizer: Recognizer {
    private let level: (Double) -> Void
    private var words = "", heard: ((String, Bool) -> Void)?

    init(level: @escaping (Double) -> Void) { self.level = level }

    func say(_ script: String) {
        var at = 0.0
        for w in script.split(separator: " ") {
            if w.hasPrefix("|") { at += (Double(w.dropFirst().dropLast()) ?? 0) / 1000; continue }
            at += 0.1
            DispatchQueue.main.asyncAfter(deadline: .now() + at) { [weak self] in
                guard let self else { return }
                self.level(0.8)
                self.level(0.1)
                self.words += (self.words.isEmpty ? "" : " ") + w
                self.heard?(self.words, false)
            }
        }
    }

    func start(names: [String], _ heard: @escaping (String, Bool) -> Void) { self.heard = heard }
    func hear(_ pcm: Data) {}
    func end() {
        let (w, h) = (words, heard)
        cancel()
        DispatchQueue.main.async { h?(w, true) }
    }
    func cancel() { (words, heard) = ("", nil) }
}
