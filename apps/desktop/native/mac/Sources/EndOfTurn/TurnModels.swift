import AVFAudio
import CoreML

private func load(_ url: URL, _ units: MLComputeUnits) throws -> MLModel {
    let c = MLModelConfiguration()
    c.computeUnits = units
    return try MLModel(contentsOf: url, configuration: c)
}

private func zeros(_ n: Int) throws -> MLMultiArray {
    let a = try MLMultiArray(shape: [1, n as NSNumber], dataType: .float32)
    a.withUnsafeMutableBytes { p, _ in _ = p.initializeMemory(as: UInt8.self, repeating: 0) }
    return a
}

private func number(_ f: MLFeatureProvider, _ name: String) throws -> Float {
    guard let a = f.featureValue(for: name)?.multiArrayValue else { throw CocoaError(.coderValueNotFound) }
    return a[0].floatValue
}

/// How sure it is of a voice in 32 ms of 16 kHz sound, given all it heard before.
final class Silero {
    static let piece = 512
    private static let past = 64  // each piece comes with the end of the one before
    private let model: MLModel, input: MLMultiArray
    private var hidden: MLMultiArray, cell: MLMultiArray

    init(_ url: URL) throws {
        model = try load(url, .cpuOnly)  // so small that it is quickest there
        (input, hidden, cell) = try (zeros(Self.past + Self.piece), zeros(128), zeros(128))
    }

    func forget() {
        for a in [input, hidden, cell] { for i in 0..<a.count { a[i] = 0 } }
    }

    func voice(_ new: ArraySlice<Float>) throws -> Float {
        input.withUnsafeMutableBytes { p, _ in
            let f = p.bindMemory(to: Float.self)
            for i in 0..<Self.past { f[i] = f[Self.piece + i] }
            for (i, s) in new.enumerated() { f[Self.past + i] = s }
        }
        let out = try model.prediction(from: MLDictionaryFeatureProvider(dictionary: [
            "audio_input": input, "hidden_state": hidden, "cell_state": cell,
        ]))
        if let h = out.featureValue(for: "new_hidden_state")?.multiArrayValue { hidden = h }
        if let c = out.featureValue(for: "new_cell_state")?.multiArrayValue { cell = c }
        return try number(out, "vad_output")
    }
}

/// How sure it is that the person is done, by the last 8 s of the turn. It makes the Whisper features itself.
final class SmartTurn {
    static let window = 128_000
    private let model: MLModel, input: MLMultiArray

    init(_ url: URL, _ units: MLComputeUnits = .cpuAndNeuralEngine) throws {
        model = try load(url, units)
        input = try zeros(Self.window)
    }

    func done(_ sound: [Float]) throws -> Float {
        let new = sound.suffix(Self.window)
        input.withUnsafeMutableBytes { p, _ in
            let f = p.bindMemory(to: Float.self), empty = Self.window - new.count
            for i in 0..<empty { f[i] = 0 }
            for (i, s) in new.enumerated() { f[empty + i] = s }
        }
        return try number(model.prediction(from: MLDictionaryFeatureProvider(dictionary: ["audio": input])), "probability")
    }
}

/// 24 to 16 kHz.
struct Rate {
    private static let from = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: true)!
    private static let to = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    private let converter = AVAudioConverter(from: Self.from, to: Self.to)!

    func to16k(_ pcm: Data) -> [Float] {
        let n = pcm.count / 2
        guard n > 0, let a = AVAudioPCMBuffer(pcmFormat: Self.from, frameCapacity: AVAudioFrameCount(n)),
            let b = AVAudioPCMBuffer(pcmFormat: Self.to, frameCapacity: AVAudioFrameCount(n + 64)) else { return [] }
        a.frameLength = AVAudioFrameCount(n)
        _ = pcm.copyBytes(to: UnsafeMutableBufferPointer(start: a.int16ChannelData![0], count: n))
        var given = false
        converter.convert(to: b, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            given = true
            return a
        }
        return Array(UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength)))
    }
}
