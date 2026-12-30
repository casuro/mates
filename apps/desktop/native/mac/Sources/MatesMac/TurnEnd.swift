import EndOfTurn
import Foundation

/// Tells when the person has finished what they say. On the main thread.
protocol TurnEnd: AnyObject {
    /// PCM16, 24 kHz, one channel, all of it.
    func hear(_ pcm: Data)
    /// There are new words.
    func words()
    /// Forget the turn.
    func reset()
    var over: Bool { get }
}

/// A while without a new word: when there is nothing better.
final class WordPause: TurnEnd {
    static let pause = 1.2
    private var last = Double.infinity

    func hear(_ pcm: Data) {}
    func words() { last = ProcessInfo.processInfo.systemUptime }
    func reset() { last = .infinity }
    var over: Bool { ProcessInfo.processInfo.systemUptime - last >= Self.pause }
}

/// Two small models: one hears whether there is a voice, the other whether the sentence sounds finished.
final class SoundTurn: TurnEnd {
    /// People talking in the background can count as a voice that never ends: then the words alone decide.
    static let limit = 3.0
    private let models: EndOfTurn
    private var finished = false, last = Double.infinity

    /// Takes a moment: not on the main thread.
    init(models folder: URL) throws {
        models = try EndOfTurn(models: folder)
        models.log = { line in DispatchQueue.main.async { Lines.log(line) } }
        models.heard = { [weak self] e in
            if e == .over { self?.finished = true } else if e == .voice { self?.finished = false }
        }
    }

    func hear(_ pcm: Data) { models.hear(pcm) }
    func words() { last = ProcessInfo.processInfo.systemUptime }
    func reset() {
        (finished, last) = (false, .infinity)
        models.reset()
    }
    var over: Bool { finished || ProcessInfo.processInfo.systemUptime - last >= Self.limit }
}
