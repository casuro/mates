import AVFoundation
import FreefallClient

/// What the person says, one turn after another, until it is told to stop.
final class Ear {
    /// The recognizer has this long for its last words.
    static let last = 0.3

    /// The words of a turn so far; with `true` all of them.
    var heard: (String, Bool) -> Void = { _, _ in }
    var failed: (String) -> Void = { _ in }
    /// How loud the voice is, 0 to 1, while it listens: at most 20 times a second.
    var level: (Double) -> Void = { _ in }
    /// Names they may say.
    var names: [String] = []

    private let mic = MicStreamer()
    private var apple: Recognizer?, parakeet: Recognizer?
    private var recognizer: Recognizer?
    private var turn: TurnEnd = WordPause(), models: TurnEnd?
    private var loading = false
    private var round = 0
    private var open = false  // a round takes sound
    private var waiting: [Data] = []  // the sound between two rounds
    private var earlier = "", words = ""  // of the turn's earlier rounds, of this round
    private var ending: Double?  // the last words come until then
    private var began: Double?, loud = 0.0  // when the voice of this turn began, and last sounded: for the log
    private var levels: [Double] = []  // the sound comes in bigger pieces than they are shown
    private var clock: Timer?
    private var player: Timer?, file = Data(), voice = VoiceLevel()  // the test's sound
    private(set) var on = false

    private static var now: Double { ProcessInfo.processInfo.systemUptime }
    private static func ms(since t: Double) -> Int { Int((now - t) * 1000) }
    private var said: String { [earlier, words].filter { !$0.isEmpty }.joined(separator: " ") }

    /// In the middle of a turn, or a voice has just begun, with its first word still to come.
    var speaking: Bool {
        guard on else { return false }
        return !said.isEmpty || ending != nil || began.map { Self.now - $0 < 1.5 && Self.now - loud < 0.5 } == true
    }

    /// Makes the next start quick. The microphone stays off.
    func prepare(microphone: Bool = true) {
        load()
        apple = apple ?? AppleRecognizer()
        guard microphone else { return }
        mic.log = Lines.log
        mic.prepare()
    }

    func start() {
        guard !on else {
            if said.isEmpty { mic.follow() }
            return
        }
        guard let r = real() else { return }
        mic.log = Lines.log
        mic.lost = { [weak self] in
            self?.cancel()
            self?.failed("The microphone did not start.")
        }
        mic.onChunk = { [weak self] pcm in DispatchQueue.main.async { self?.hear(pcm) } }
        mic.onLevel = { [weak self] l in DispatchQueue.main.async { self?.sound(l) } }
        mic.start()  // before the recognizer, which is slower
        listen(r)
    }

    /// The folder with the models; without it, or until they are loaded, the ways that need none.
    private func load() {
        guard !loading, let folder = getenv("MATES_MAC_MODELS").map({ URL(fileURLWithPath: String(cString: $0)) }) else { return }
        loading = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            do {
                let turn = try SoundTurn(models: folder.appendingPathComponent("turn"))
                DispatchQueue.main.async { self?.models = turn }
                Lines.log("turn models loaded")
            } catch { Lines.log("no turn models: \(error)") }
        }
        Task.detached(priority: .userInitiated) { [weak self] in
            do {
                let began = Self.now
                let parakeet = try await ParakeetRecognizer(models: folder)
                DispatchQueue.main.async { self?.parakeet = parakeet }
                Lines.log("parakeet loaded in \(Self.ms(since: began)) ms")
            } catch { Lines.log("no parakeet: \(error)") }
        }
    }

    private func real() -> Recognizer? {
        if let parakeet { return parakeet }
        apple = apple ?? AppleRecognizer()
        if apple == nil { failed("This Mac cannot recognize speech yet. Turn on Dictation in System Settings, Keyboard.") }
        return apple
    }

    /// The test: a sound file in place of the microphone, as fast as it was spoken, then silence.
    func play(_ path: String, _ at: @escaping (String) -> Void) throws {
        let f = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true),
              let convert = AVAudioConverter(from: f.processingFormat, to: format),
              let whole = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)),
              let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(f.length) * 24_000 / f.processingFormat.sampleRate) + 4096)
        else { return }
        try f.read(into: whole)
        var given = false
        convert.convert(to: out, error: nil) { _, status in
            status.pointee = given ? .endOfStream : .haveData
            defer { given = true }
            return given ? nil : whole
        }
        if !on, let r = real() { listen(r) }
        guard let samples = out.int16ChannelData, on else { return }
        file = Data(bytes: samples[0], count: Int(out.frameLength) * 2)
        at("start")
        player?.invalidate()
        player = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in
            guard let self else { return }
            let piece = Data(self.file.prefix(1920))
            self.file = Data(self.file.dropFirst(1920))
            if self.file.isEmpty, !piece.isEmpty { at("end") }
            let pcm = piece + Data(count: 1920 - piece.count)
            self.voice.push(pcm.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }).forEach(self.sound)
            self.hear(pcm)
        }
    }

    /// The test: words without any sound.
    func pretend(_ script: String) {
        if !on { listen(PretendRecognizer { [weak self] in self?.sound($0) }) }
        (recognizer as? PretendRecognizer)?.say(script)
    }

    private func listen(_ r: Recognizer) {
        on = true
        recognizer = r
        (earlier, words, ending) = ("", "", nil)
        (levels, waiting, began) = ([], [], nil)
        turn = r is PretendRecognizer ? WordPause() : models ?? WordPause()
        turn.reset()
        Lines.log("listening with \(type(of: r)) and \(type(of: turn))")
        clock = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in self?.tick() }
        begin()
    }

    private func sound(_ l: Double) {
        levels.append(l)
        guard l > 0.15 else { return }
        if said.isEmpty, Self.now - loud > 1 { began = nil }  // that was a noise
        loud = Self.now
        began = began ?? loud
    }

    private func hear(_ pcm: Data) {
        guard on else { return }
        turn.hear(pcm)
        if open { recognizer?.hear(pcm) } else { waiting.append(pcm) }
    }

    private func begin() {
        round += 1
        let mine = round
        open = true
        recognizer?.start(names: names) { [weak self] text, last in
            guard let self, self.on, self.round == mine else { return }
            self.take(text)
            guard last else { return }
            self.open = false
            if self.ending != nil { return self.deliver() }
            // The recognizer ends a round by itself, in silence too: listen on.
            let silent = self.words.isEmpty
            (self.earlier, self.words) = (self.said, "")
            DispatchQueue.main.asyncAfter(deadline: .now() + (silent ? 0.3 : 0)) {
                if self.on, self.round == mine, self.ending == nil { self.begin() }
            }
        }
        waiting.forEach { recognizer?.hear($0) }
        waiting = []
    }

    private func take(_ text: String) {
        guard !text.isEmpty, text != words else { return }
        if said.isEmpty, let began { Lines.log("first word \(Self.ms(since: began)) ms after the voice") }
        words = text
        turn.words()
        if ending == nil { heard(said, false) }
    }

    private func tick() {
        if !levels.isEmpty {
            if levels.count > 4 { levels.removeFirst(levels.count - 4) }  // never behind the voice
            level(levels.removeFirst())
        }
        if let ending {
            if Self.now >= ending { deliver() }
        } else if !said.isEmpty, turn.over { finish() }
    }

    /// They stopped, or let go of the key.
    func finish() {
        guard on, ending == nil else { return }
        ending = Self.now + Self.last
        guard open else { return deliver() }
        open = false
        recognizer?.hear(Data(count: 14_400))  // 0.3 s: cut off right after a word, that word can get lost
        recognizer?.end()
    }

    private func deliver() {
        let text = said
        Lines.log("turn over \(Self.ms(since: loud)) ms after the voice, the last words took \(Self.ms(since: (ending ?? Self.now) - Self.last)) ms")
        began = nil
        (earlier, words, ending) = ("", "", nil)
        turn.reset()
        begin()
        heard(text, true)
    }

    func cancel() {
        guard on else { return }
        on = false
        open = false
        round += 1
        clock?.invalidate()
        player?.invalidate()
        mic.stop()
        recognizer?.cancel()
        recognizer = nil
    }
}
