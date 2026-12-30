import Foundation

/// Tells when a person has finished speaking, from the sound alone: Silero hears voice or silence, Smart Turn whether
/// they are done or only pause. Joined as Pipecat does it, with its numbers.
public final class EndOfTurn {
    public enum Event {
        case voice  // they began, or went on after a pause
        case quiet  // about 0.2 s without voice
        case over  // the turn is finished; the next voice begins another
    }
    /// On the main thread.
    public var heard: (Event) -> Void = { _ in }
    /// From another thread.
    public var log: (String) -> Void = { _ in }

    private let work = DispatchQueue(label: "end of turn", qos: .userInitiated)
    private var round = 0  // of the main thread
    private var working = 0  // the same, of `work`

    private let silero: Silero, smart: SmartTurn
    private var rate = Rate()
    private var loose: [Float] = []  // less than a piece
    private var sound: [Float] = []  // of the turn, or just before it
    private var turn = false, voice = false
    private var against = 0  // pieces in a row that contradict `voice`
    private var silence = 0  // pieces since the last voice
    private var low = 0, age = 0  // when Silero forgets

    /// 0.2 s: so long until it believes a change.
    private static let sure = 6
    /// Silence that ends a turn whatever Smart Turn says: 3 s.
    private static let limit = 3 * 16000 / Silero.piece
    /// Smart Turn also gets the sound just before the voice: 0.5 s, and the 0.2 s it took to believe it.
    private static let before = 11200

    /// `models` holds silero_vad.mlmodelc and smart_turn.mlmodelc. Not on the main thread: loading takes a while.
    public init(models: URL) throws {
        silero = try Silero(models.appendingPathComponent("silero_vad.mlmodelc"))
        smart = try SmartTurn(models.appendingPathComponent("smart_turn.mlmodelc"))
        _ = try smart.done([])  // the first one is slow
    }

    /// PCM16, 24 kHz, one channel, in pieces of any size, from any thread.
    public func hear(_ pcm: Data) {
        work.async { [self] in
            let events = take(pcm), mine = working
            guard !events.isEmpty else { return }
            DispatchQueue.main.async { [self] in
                for e in events where mine == round { heard(e) }
            }
        }
    }

    /// Forgets the turn. On the main thread; nothing of before comes after it.
    public func reset() {
        round += 1
        work.async { [self] in
            working += 1
            clear()
            silero.forget()
            (rate, loose) = (Rate(), [])
            (voice, against, low, age) = (false, 0, 0, 0)
        }
    }

    func take(_ pcm: Data) -> [Event] {
        loose += rate.to16k(pcm)
        var events: [Event] = [], at = 0
        while loose.count - at >= Silero.piece {
            events += piece(loose[at..<at + Silero.piece])
            at += Silero.piece
        }
        loose.removeFirst(at)
        return events
    }

    private func clear() { (turn, silence, sound) = (false, 0, []) }

    private func piece(_ new: ArraySlice<Float>) -> [Event] {
        let p = attempt { try silero.voice(new) }
        sound += new
        let keep = turn ? SmartTurn.window : Self.before
        if sound.count > keep { sound.removeFirst(sound.count - keep) }

        against = (p >= 0.7) != voice ? against + 1 : 0
        silence = voice ? against : silence + 1
        if against == Self.sure {
            (voice, against) = (!voice, 0)
            guard !voice else {
                (turn, silence) = (true, 0)
                return [.voice]
            }
            let done = attempt { try smart.done(sound) }
            log(String(format: "turn: finished %.2f", done))
            guard done > 0.5 else { return [.quiet] }
            clear()
            return [.quiet, .over]
        }
        // Not while a voice may be coming back.
        if turn, !voice, silence >= Self.limit, against == 0 {
            clear()
            return [.over]
        }
        // Long noise makes Silero deaf to the voice after it: it forgets every 2 s, in clear silence.
        (low, age) = (p < 0.1 ? low + 1 : 0, age + 1)
        if !voice, low >= 5, age * Silero.piece >= 32000 {
            silero.forget()
            age = 0
        }
        return []
    }

    /// A model that fails says no: the limit still ends the turn.
    private func attempt(_ ask: () throws -> Float) -> Float {
        do { return try ask() } catch {
            log("turn: \(error)")
            return 0
        }
    }
}
