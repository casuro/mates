import AudioToolbox
import AVFoundation
import Combine
import Foundation

/// Converts any PCM buffer to 24 kHz mono 16-bit little-endian samples.
public final class PCMConverter {
    public static let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!
    let converter: AVAudioConverter

    public init?(from input: AVAudioFormat) {
        guard let c = AVAudioConverter(from: input, to: Self.outputFormat) else { return nil }
        // A discrete microphone layout has no speaker positions for a mono
        // downmix. Core Audio may return full buffers of zeros in that case.
        // Take the first input channel, leaving mono and stereo unchanged. With
        // voice processing that channel is the cleaned voice; the rest are not.
        if input.channelCount > 2 ||
           input.channelLayout?.layoutTag == (kAudioChannelLayoutTag_DiscreteInOrder | input.channelCount) {
            c.channelMap = [0]
        }
        converter = c
    }

    public func convert(_ buffer: AVAudioPCMBuffer) -> [Int16] {
        let ratio = Self.outputFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 32)
        guard let out = AVAudioPCMBuffer(pcmFormat: Self.outputFormat, frameCapacity: capacity) else { return [] }
        var fed = false
        var err: NSError?
        converter.convert(to: out, error: &err) { _, status in
            if fed {
                status.pointee = .noDataNow
                return nil
            }
            fed = true
            status.pointee = .haveData
            return buffer
        }
        guard err == nil, let p = out.int16ChannelData else { return [] }
        return Array(UnsafeBufferPointer(start: p[0], count: Int(out.frameLength)))
    }
}

/// Collects samples and emits fixed-size chunks (default 40 ms at 24 kHz).
public struct PCMChunker {
    public let samplesPerChunk: Int
    var pending: [Int16] = []

    public init(chunkMs: Int = 40, sampleRate: Int = 24_000) {
        precondition((20...40).contains(chunkMs), "chunks are 20-40 ms")
        samplesPerChunk = sampleRate * chunkMs / 1000
    }

    /// Little-endian PCM16 chunks ready to send.
    public mutating func push(_ samples: [Int16]) -> [Data] {
        pending += samples
        var out: [Data] = []
        while pending.count >= samplesPerChunk {
            let chunk = pending.prefix(samplesPerChunk)
            pending.removeFirst(samplesPerChunk)
            out.append(Self.littleEndian(Array(chunk)))
        }
        return out
    }

    public mutating func flush() -> Data? {
        guard !pending.isEmpty else { return nil }
        defer { pending.removeAll() }
        return Self.littleEndian(pending)
    }

    public static func littleEndian(_ s: [Int16]) -> Data {
        var d = Data(capacity: s.count * 2)
        for v in s {
            let u = UInt16(bitPattern: v)
            d.append(UInt8(u & 0xFF))
            d.append(UInt8(u >> 8))
        }
        return d
    }
}

/// RMS level in 0...1 (dBFS -50...0 mapped linearly), drives the listening rings.
public enum AudioLevel {
    public static func rms(_ s: [Int16]) -> Double {
        guard !s.isEmpty else { return 0 }
        var sum = 0.0
        for v in s { let f = Double(v) / 32768; sum += f * f }
        return (sum / Double(s.count)).squareRoot()
    }

    public static func level(_ s: [Int16]) -> Double {
        let r = rms(s)
        guard r > 0 else { return 0 }
        let db = 20 * log10(r)
        return min(1, max(0, (db + 50) / 50))
    }
}

/// How loud the voice is, 0 to 1, for something that moves with it: near 0 in silence and with the noise of the
/// room, whatever that is, and most of the range in normal speech. One value for every 50 ms of sound.
public struct VoiceLevel {
    static let piece = 1200  // samples at 24 kHz
    private var rest: [Int16] = [], room = -50.0, shown = 0.0
    public init() {}

    /// A new round of listening, in the room it knows already.
    public mutating func start() { (rest, shown) = ([], 0) }

    public mutating func push(_ samples: [Int16]) -> [Double] {
        rest += samples
        var out: [Double] = []
        while rest.count >= Self.piece {
            let db = 20 * log10(max(AudioLevel.rms(Array(rest.prefix(Self.piece))), 1e-6))
            rest.removeFirst(Self.piece)
            // Down at once, up by 6 dB a second: the pauses between words keep it at the room's own sound.
            room = min(max(min(db, room + 0.3), -55), -30)
            let now = min(1, max(0, (db - room - 8) / 20))
            shown += (now - shown) * (now > shown ? 0.8 : 0.3)
            if shown < 0.02 { shown = 0 }
            out.append(shown)
        }
        return out
    }
}

/// Request access without opening an audio stream.
@MainActor
public final class MicrophonePermission: ObservableObject {
    @Published public private(set) var status: AVAuthorizationStatus
    @Published public private(set) var requesting = false
    private let readStatus: () -> AVAuthorizationStatus
    private let request: () async -> Bool

    public convenience init() {
        self.init(readStatus: { MicStreamer.permission },
                  request: { await AVCaptureDevice.requestAccess(for: .audio) })
    }

    init(readStatus: @escaping () -> AVAuthorizationStatus, request: @escaping () async -> Bool) {
        self.readStatus = readStatus
        self.request = request
        status = readStatus()
    }

    public func refresh() {
        let current = readStatus()
        if current != status { status = current }
    }

    public func resolve(openSettings: () -> Void) async {
        guard !requesting else { return }
        refresh()
        guard status == .notDetermined else {
            openSettings()
            return
        }
        requesting = true
        defer { requesting = false }
        _ = await request()
        refresh()
    }
}

/// The microphone stream `AppState` drives. `MicStreamer` is the real one;
/// tests substitute a fake that records calls and feeds synthetic PCM.
public protocol MicrophoneStreaming: AnyObject {
    var onChunk: ((Data) -> Void)? { get set }
    var onLevel: ((Double) -> Void)? { get set }
    var deviceID: UInt32? { get set }
    func start() throws
    func stop()
}

/// One microphone input `MicStreamer` drives: a real `AVAudioEngine` input
/// node, or a pretend one so start and stop run with no microphone.
public protocol MicInput: AnyObject {
    /// It may have stopped by itself: a microphone or speaker came, went or changed. Called on any thread.
    var changed: (() -> Void)? { get set }
    var running: Bool { get }
    /// The microphone is still the one, at the rate, that the tap was installed for.
    var fits: Bool { get }
    /// Installs the bus 0 tap and returns the format it was installed with. Each
    /// buffer comes with the time its first sample was recorded, in seconds.
    func installTap(deviceID: UInt32?, _ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws -> AVAudioFormat
    /// Everything that can be done before the start, with the microphone still off.
    func prepare()
    func start() throws
    func stop()
    func removeTap()
}

public struct MicProblem: Error, CustomStringConvertible {
    public let description: String
}

enum Device {
    static func read<T>(_ object: AudioObjectID, _ what: AudioObjectPropertySelector, _ none: T) -> T {
        var at = AudioObjectPropertyAddress(mSelector: what, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var value = none, size = UInt32(MemoryLayout<T>.size)
        return AudioObjectGetPropertyData(object, &at, 0, nil, &size, &value) == noErr ? value : none
    }

    /// Some program has it open.
    static func busy(_ which: AudioObjectPropertySelector) -> Bool {
        let id: UInt32 = read(AudioObjectID(kAudioObjectSystemObject), which, 0)
        return id != 0 && read(id, kAudioDevicePropertyDeviceIsRunningSomewhere, UInt32(0)) != 0
    }

    /// Something plays: a video, music. A program that has the microphone open as well is a call, which is
    /// mostly silent while the person talks to us. No permission is needed for this.
    static func plays() -> Bool {
        guard busy(kAudioHardwarePropertyDefaultOutputDevice) else { return false }
        var at = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal,
                                            mElement: kAudioObjectPropertyElementMain)
        let system = AudioObjectID(kAudioObjectSystemObject)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(system, &at, 0, nil, &size) == noErr, size > 0 else { return true }  // before macOS 14.2
        var all = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(system, &at, 0, nil, &size, &all) == noErr else { return true }
        return all.contains { p in
            read(p, kAudioProcessPropertyIsRunningOutput, UInt32(0)) != 0 && read(p, kAudioProcessPropertyIsRunningInput, UInt32(0)) == 0
                && read(p, kAudioProcessPropertyPID, pid_t(0)) != getpid()
        }
    }
}

/// The microphone as it is. Not through AVAudioEngine: once voice processing ran in a process, a plain engine gets no sound.
final class PlainMicInput: NSObject, MicInput, AVCaptureAudioDataOutputSampleBufferDelegate {
    var changed: (() -> Void)?
    private var session = AVCaptureSession(), device: AVCaptureDevice?
    private var heard: ((AVAudioPCMBuffer, Double) -> Void)?
    private var watch: [NSObjectProtocol] = []
    private let sound = DispatchQueue(label: "microphone.sound", qos: .userInteractive)

    var running: Bool { session.isRunning && device?.isConnected == true }
    var fits: Bool { device?.isConnected == true && device?.uniqueID == AVCaptureDevice.default(for: .audio)?.uniqueID }

    func installTap(deviceID: UInt32?, _ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws -> AVAudioFormat {
        session = AVCaptureSession()
        device = deviceID.flatMap { AVCaptureDevice(uniqueID: Device.read($0, kAudioDevicePropertyDeviceUID, "" as CFString) as String) }
            ?? AVCaptureDevice.default(for: .audio)
        guard let device else { throw MicProblem(description: "there is no microphone") }
        let input = try AVCaptureDeviceInput(device: device), output = AVCaptureAudioDataOutput()
        guard session.canAddInput(input), session.canAddOutput(output) else { throw MicProblem(description: "the microphone cannot be added") }
        session.addInput(input)
        session.addOutput(output)
        output.audioSettings = PCMConverter.outputFormat.settings
        output.setSampleBufferDelegate(self, queue: sound)
        sound.sync { heard = onBuffer }
        watch = [(Notification.Name.AVCaptureSessionRuntimeError, session as AnyObject), (.AVCaptureDeviceWasDisconnected, device)].map { name, of in
            NotificationCenter.default.addObserver(forName: name, object: of, queue: nil) { [weak self] _ in self?.changed?() }
        }
        return PCMConverter.outputFormat
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput b: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let kind = CMSampleBufferGetFormatDescription(b) else { return }
        let n = AVAudioFrameCount(CMSampleBufferGetNumSamples(b)), format = AVAudioFormat(cmAudioFormatDescription: kind)
        guard n > 0, let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: n) else { return }
        pcm.frameLength = n
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(b, at: 0, frameCount: Int32(n), into: pcm.mutableAudioBufferList) == noErr else { return }
        var at = CMSampleBufferGetPresentationTimeStamp(b)
        if let clock = session.synchronizationClock { at = CMSyncConvertTime(at, from: clock, to: CMClockGetHostTimeClock()) }
        heard?(pcm, at.seconds)
    }

    func prepare() {}

    func start() throws {
        session.startRunning()
        guard session.isRunning else { throw MicProblem(description: "the microphone did not open") }
    }

    func stop() {
        watch.forEach(NotificationCenter.default.removeObserver)
        watch = []
        session.stopRunning()
    }

    func removeTap() { sound.sync { heard = nil } }
}

/// The microphone without what this Mac plays: macOS takes that out. Made at the press, and nothing of it is left after.
final class VoiceMicInput: MicInput {
    var changed: (() -> Void)?
    private var engine: AVAudioEngine?
    private var watch: NSObjectProtocol?

    var running: Bool { engine?.isRunning == true }
    var fits: Bool { engine != nil }

    func installTap(deviceID: UInt32?, _ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws -> AVAudioFormat {
        let engine = AVAudioEngine()
        self.engine = engine
        let input = engine.inputNode
        // Before anything else: it swaps the node's audio unit and its format.
        try input.setVoiceProcessingEnabled(true)
        // The person's video keeps its volume, as far as macOS lets it.
        input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        if var id = deviceID, let unit = input.audioUnit {
            // A device that vanished since Settings listed it: keep the default. The microphone is on element 1, the speaker on 0.
            _ = AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 1,
                                     &id, UInt32(MemoryLayout<UInt32>.size))
        }
        let fmt = try MicStreamer.voiceFormat(hardware: input.inputFormat(forBus: 0), node: input.outputFormat(forBus: 0))
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { buf, when in
            onBuffer(buf, when.isHostTimeValid ? AVAudioTime.seconds(forHostTime: when.hostTime)
                : AVAudioTime.seconds(forHostTime: mach_absolute_time()) - Double(buf.frameLength) / buf.format.sampleRate)
        }
        watch = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            self?.changed?()
        }
        return fmt
    }

    func prepare() { engine?.prepare() }

    func start() throws { try engine?.start() }

    func stop() {
        watch.map(NotificationCenter.default.removeObserver)
        watch = nil
        engine?.stop()
    }

    func removeTap() {
        engine?.inputNode.removeTap(onBus: 0)
        try? engine?.inputNode.setVoiceProcessingEnabled(false)
        engine = nil
    }
}

/// Microphone -> 24 kHz mono PCM16 chunks. Starting it opens the mic (and may
/// prompt for permission); nothing starts it until the user holds the talk key.
///
/// It hears the person, not the Mac. While the Mac plays nothing, the `quick`,
/// plain input is all there is to it. While it plays something, the `clean` one,
/// with voice processing, takes that out; it needs longer to start.
/// A call is not something it plays.
/// Only one is ever open, and when it brings no sound the other takes over.
///
/// Everything done to the inputs runs on `work`, one after the other. The taps
/// run on audio threads (public #2285): one lock guards the converters, the
/// chunker and each line's generation; a callback from an earlier run is dropped.
/// `onChunk` and `onLevel` may fire on an audio thread with that lock held: they
/// must not call `stop()` or wait on the main thread.
public final class MicStreamer: MicrophoneStreaming {
    private final class Line {
        let input: MicInput, name: String
        var generation = 0, made = false, open = false, sounds = false, changes = 0
        var converter: PCMConverter?
        var behind = 0.0  // seconds of sound the converter still holds
        init(_ input: MicInput, _ name: String) { (self.input, self.name) = (input, name) }
    }

    /// An input that brought no sound this long after it was started gives way to the other one.
    public static let patience = 0.4
    /// So many starts in one press, then it says that there is no microphone.
    public static let tries = 6
    private let quick: Line, clean: Line
    private let playing: () -> Bool
    private let work = DispatchQueue(label: "microphone", qos: .userInteractive)
    private let lock = NSLock()
    private var run = 0
    private var pressed = 0.0
    private var from = 0.0, until = 0.0, missing = 0.0  // of the sound passed on, by when it was recorded
    private var chunker = PCMChunker()
    private var voice = VoiceLevel()
    public var onChunk: ((Data) -> Void)?
    /// One value for every 50 ms of sound, several at once.
    public var onLevel: ((Double) -> Void)?
    public var log: (String) -> Void = { _ in }
    /// No microphone could be opened, at the start or after a device changed. On the main thread.
    public var lost: (() -> Void)?
    public private(set) var running = false
    /// Core Audio device to open; nil = the system default input.
    public var deviceID: UInt32?

    public convenience init(playing: @escaping () -> Bool = { macPlays }) {
        self.init(quick: PlainMicInput(), clean: VoiceMicInput(), playing: playing)
    }

    public init(quick: MicInput, clean: MicInput, playing: @escaping () -> Bool) {
        self.quick = Line(quick, "plain")
        self.clean = Line(clean, "voice processing")
        self.playing = playing
        quick.changed = { [weak self] in self?.work.async { self?.again(\.quick) } }
        clean.changed = { [weak self] in self?.work.async { self?.again(\.clean) } }
    }

    public static var permission: AVAuthorizationStatus { AVCaptureDevice.authorizationStatus(for: .audio) }
    /// Some program, this one too, has the microphone open: its light is on.
    public static var inUse: Bool { Device.busy(kAudioHardwarePropertyDefaultInputDevice) }
    public static var macPlays: Bool { Device.plays() }

    /// The present moment on the clock of the recorded sound.
    private static var now: Double { AVAudioTime.seconds(forHostTime: mach_absolute_time()) }

    /// Makes the plain input ready, with the microphone off, so that the next start is quick. Asks for no permission:
    /// call it once there is one.
    public func prepare() {
        work.async { [self] in
            guard !running, !quick.made else { return }
            do {
                try make(quick)
                quick.input.prepare()
            } catch { log("microphone: not ready ahead: \(error)") }
        }
    }

    public func start() {
        guard !running else { return }
        running = true
        let mine = lock.withLock {
            run += 1
            pressed = Self.now
            (from, until, missing) = (0, 0, 0)
            chunker = PCMChunker()
            voice.start()
            return run
        }
        work.async { [self] in
            guard isRun(mine) else { return }
            (quick.changes, clean.changes) = (0, 0)
            let plays = playing()
            log("microphone: the Mac plays \(plays ? "something" : "nothing"), so \(plays ? clean.name : quick.name)")
            listen(plays ? clean : quick, Self.tries)
        }
    }

    /// The Mac may have begun to play something since the start.
    public func follow() {
        work.async { [self] in
            guard running, quick.open, playing() else { return }
            log("microphone: the Mac plays something now, so \(clean.name)")
            listen(clean, Self.tries)
        }
    }

    private func isRun(_ n: Int) -> Bool { lock.withLock { run == n } && running }

    private func other(_ line: Line) -> Line { line === quick ? clean : quick }

    private func listen(_ line: Line, _ tries: Int) {
        guard tries > 0 else { return giveUp() }
        close(other(line))
        guard open(line) else { return listen(other(line), tries - 1) }
        let (mine, gen) = lock.withLock { (run, line.generation) }
        work.asyncAfter(deadline: .now() + Self.patience) { [weak self] in
            guard let self, self.isRun(mine), self.lock.withLock({ gen == line.generation && !line.sounds }) else { return }
            self.log("microphone: \(line.name) brought no sound")
            self.close(line)
            self.listen(self.other(line), tries - 1)
        }
    }

    private func giveUp() {
        DispatchQueue.main.async { [weak self] in if self?.running == true { self?.lost?() } }
    }

    /// Everything but the start.
    private func make(_ line: Line) throws {
        let gen = lock.withLock {
            line.generation += 1
            (line.converter, line.sounds, line.behind) = (nil, false, 0)
            return line.generation
        }
        let fmt = try line.input.installTap(deviceID: deviceID) { [weak self, weak line] buf, at in
            if let line { self?.heard(buf, at, line, gen) }
        }
        lock.withLock { if line.converter == nil { line.converter = PCMConverter(from: fmt) } }
        line.made = true
    }

    private func open(_ line: Line) -> Bool {
        if line.made, line.input.fits, (try? line.input.start()) != nil {
            line.open = true
            return true
        }
        // Not made ahead, or for another microphone. Left in place, its tap would make the next one
        // the second on bus 0, and AVAudioEngine raises an uncaught exception.
        close(line)
        do {
            try make(line)
            try line.input.start()
            line.open = true
        } catch {
            close(line)
            log("microphone: \(line.name) did not start: \(error)")
        }
        return line.open
    }

    /// Stops the engine before removing its tap: removing the tap first let
    /// Core Audio's IO thread run a render cycle on a torn-down tap and jump
    /// to a null address (public #2285).
    private func close(_ line: Line) {
        lock.withLock { line.generation += 1 }
        guard line.made else { return }
        (line.made, line.open) = (false, false)
        line.input.stop()
        line.input.removeTap()
    }

    /// A device changed. Voice processing also says so while it starts, still running.
    private func again(_ which: KeyPath<MicStreamer, Line>) {
        let line = self[keyPath: which]
        guard line.open else { return line.input.fits ? () : close(line) }  // only made ahead, and not for this device any more
        guard running, !line.input.running else { return }
        line.changes += 1
        log("microphone: a sound device changed (\(line.name))")
        close(line)
        // Three changes in one go could be our own doing.
        let next = line.changes < 3 ? line : other(line)
        if next.changes < 3 { listen(next, Self.tries) } else { giveUp() }
    }

    /// The format the tap of voice processing is installed with. The node has
    /// more channels than the microphone, and the tap must have the node's; at
    /// another rate than the hardware's installTap would raise, so that is an
    /// error here.
    public static func voiceFormat(hardware: AVAudioFormat, node: AVAudioFormat) throws -> AVAudioFormat {
        func real(_ f: AVAudioFormat) -> Bool { f.sampleRate > 0 && f.channelCount > 0 }
        guard real(node), !real(hardware) || hardware.sampleRate == node.sampleRate else {
            throw MicProblem(description: "no format to listen in (hardware \(hardware), node \(node))")
        }
        return node
    }

    /// The generations change first, so a callback still queued is dropped; the
    /// tail is flushed after any callback in flight has emitted its chunks.
    public func stop() {
        guard running else { return }
        running = false
        let (tail, said) = lock.withLock {
            run += 1
            quick.generation += 1
            clean.generation += 1
            return (chunker.flush(), until == 0 ? "no sound passed on"
                : String(format: "%.1f s passed on, recorded from %.0f ms after the press, %.0f ms missing in it", until - from, (from - pressed) * 1000, missing * 1000))
        }
        if let tail { onChunk?(tail) }
        log("microphone: " + said)
        work.async { [self] in
            close(quick)
            close(clean)
        }
        prepare()
    }

    private func heard(_ buf: AVAudioPCMBuffer, _ start: Double, _ line: Line, _ gen: Int) {
        lock.lock()
        defer { lock.unlock() }
        guard gen == line.generation else { return }
        if !line.sounds {
            line.sounds = true
            log("microphone: \(line.name), \(buf.format.channelCount) ch \(Int(buf.format.sampleRate)) Hz, first sound here \(Int((Self.now - pressed) * 1000)) ms after the press")
        }
        if line.converter == nil { line.converter = PCMConverter(from: buf.format) }
        guard let samples = line.converter?.convert(buf), !samples.isEmpty else { return }
        let recorded = Double(buf.frameLength) / buf.format.sampleRate, given = Double(samples.count) / PCMConverter.outputFormat.sampleRate
        line.behind += recorded - given
        let end = start + recorded - line.behind, at = end - given
        if until == 0 { from = at } else if at - until > 0.005 { missing += at - until }
        until = end
        for l in voice.push(samples) { onLevel?(l) }
        for c in chunker.push(samples) { onChunk?(c) }
    }
}

/// Watches whether PCM is still arriving while capture is active. Pure and
/// clock-injected so tests can drive stalls and recoveries without waiting.
/// Any PCM counts, including silence: only missing callbacks are a stall.
public struct MicrophoneAudioWatch: Equatable, Sendable {
    public static let defaultTimeout: TimeInterval = 2.0
    public let timeout: TimeInterval
    private var startedAt: TimeInterval?
    private var lastPCM: TimeInterval?
    private var warned = false

    public init(timeout: TimeInterval = Self.defaultTimeout) { self.timeout = timeout }

    public var isActive: Bool { startedAt != nil }

    public mutating func start(now: TimeInterval) {
        startedAt = now
        lastPCM = nil
        warned = false
    }

    public mutating func stop() {
        startedAt = nil
        lastPCM = nil
        warned = false
    }

    /// A PCM callback arrived. Returns true when this ends a stall that was
    /// already warned about, so the caller can clear the warning once.
    @discardableResult
    public mutating func pcm(now: TimeInterval) -> Bool {
        guard startedAt != nil else { return false }
        lastPCM = now
        let recovered = warned
        warned = false
        return recovered
    }

    /// While a warned stall goes on: seconds since the last PCM (or since
    /// capture started). nil when there is no warned stall.
    public func stalledFor(now: TimeInterval) -> TimeInterval? {
        guard let start = startedAt, warned else { return nil }
        return now - (lastPCM ?? start)
    }

    /// True once per stall, when no PCM arrived for `timeout` seconds since
    /// capture started or the last callback.
    public mutating func check(now: TimeInterval) -> Bool {
        guard let start = startedAt, !warned else { return false }
        guard now - (lastPCM ?? start) >= timeout else { return false }
        warned = true
        return true
    }
}
