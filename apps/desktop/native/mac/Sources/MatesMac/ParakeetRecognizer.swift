import AppKit
import FluidAudio
import FreefallClient

/// NVIDIA's Parakeet Unified (English) on this Mac, with words 320 ms behind the voice. Needs no permission for speech.
final class ParakeetRecognizer: Recognizer {
    /// The folders `init` reads in the one it is given.
    static let speech = "parakeet-unified-320ms", spotter = "parakeet-ctc-110m"

    private let parakeet = StreamingUnifiedAsrManager(config: UnifiedConfig(leftFrames: 70, chunkFrames: 2, rightFrames: 2))
    private let names: CtcModels?  // without it names are not corrected
    private var round = 0, cancelled = 0
    private var given: [String] = [], rare: [String] = []
    private let jobs: AsyncStream<Job>.Continuation

    private enum Job {
        case start(Int, [String], (String, Bool) -> Void), hear(Int, Data), end(Int), cancel
    }

    /// Reads the models from this folder and nowhere else. The first time on a Mac it takes half a minute, then a second.
    init(models: URL) async throws {
        try await parakeet.loadModels(from: models.appending(path: Self.speech))
        let folder = models.appending(path: Self.spotter)
        names = FileManager.default.fileExists(atPath: folder.path) ? try? await CtcModels.loadDirect(from: folder) : nil
        let (stream, jobs) = AsyncStream<Job>.makeStream()
        self.jobs = jobs
        Task.detached(priority: .userInitiated) { [parakeet, names] in await Self.work(stream, parakeet, names) }
    }

    deinit { jobs.finish() }

    func start(names: [String], _ heard: @escaping (String, Bool) -> Void) {
        round += 1
        let mine = round
        if names != given { (given, rare) = (names, Self.rare(names)) }
        // The last words of an ended round also come when the next has started.
        jobs.yield(.start(mine, rare, { [weak self] text, last in
            DispatchQueue.main.async { if let self, mine > self.cancelled { heard(text, last) } }
        }))
    }

    func hear(_ pcm: Data) { jobs.yield(.hear(round, pcm)) }
    func end() { jobs.yield(.end(round)) }

    func cancel() {
        cancelled = round
        jobs.yield(.cancel)
    }

    /// One job after another, in their order: a round's last words come before the next round's first.
    private static func work(_ stream: AsyncStream<Job>, _ parakeet: StreamingUnifiedAsrManager, _ models: CtcModels?) async {
        var now = 0, known: [String] = [], words = "", heard: (String, Bool) -> Void = { _, _ in }
        for await job in stream {
            do {
                switch job {
                case .start(let round, let names, let say):
                    (now, words, heard) = (round, "", say)
                    try await parakeet.reset()
                    if let models, names != known {
                        try await parakeet.configureVocabularyBoosting(
                            vocabulary: CustomVocabularyContext(terms: names.map { CustomVocabularyTerm(text: $0) }), ctcModels: models,
                            thresholds: .init(cbw: 3, minSimilarity: 0.5))
                        known = names
                    }
                case .hear(let round, let pcm):
                    guard round == now, let sound = AppleOnDeviceSpeech.buffer(pcm) else { continue }
                    try await parakeet.appendAudio(sound)
                    try await parakeet.processBufferedAudio()
                    let text = await parakeet.getPartialTranscript()
                    if text != words {
                        words = text
                        heard(text, false)
                    }
                case .end(let round):
                    guard round == now else { continue }
                    now = 0
                    heard(try await parakeet.finish(), true)
                case .cancel:
                    now = 0
                }
            } catch {
                Lines.log("speech: parakeet: \(error)")
                if now != 0 || !words.isEmpty { heard(words, true) }
                (now, words) = (0, "")
            }
        }
    }

    /// Names with a word that is in no dictionary. The others it knows, and correcting to them puts "Slack" for "click".
    private static func rare(_ names: [String]) -> [String] {
        names.filter { name in
            name.split(separator: " ").contains {
                NSSpellChecker.shared.checkSpelling(of: $0.lowercased(), startingAt: 0, language: "en", wrap: false,
                                                   inSpellDocumentWithTag: 0, wordCount: nil).location != NSNotFound
            }
        }
    }
}
