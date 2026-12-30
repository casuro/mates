import AppKit
import FreefallClient
import FreefallCore

// Wingmate's hands and eyes, a helper of Mates. It has no window, menu or icon of its own.

if CommandLine.arguments.contains("--allowed") {
    let d = try JSONSerialization.data(withJSONObject: Allowed.now.line)
    FileHandle.standardOutput.write(d)
    exit(0)
}
// The two tests of the microphone are for whoever builds this: a release would lend its own to any program that asks.
if Owner.app == nil, CommandLine.arguments.contains("--hear") {
    // The real test: a minute of listening, no AI, no screen. Each sentence it took for the person's goes to stderr.
    guard Allowed.now.microphone else { Lines.log("the microphone or speech recognition is not allowed"); exit(1) }
    let ear = Ear(), began = Date()
    let at = { String(format: "%5.1f s  ", -began.timeIntervalSinceNow) }
    var levels: [Double] = []
    ear.level = { levels.append($0) }
    ear.failed = { Lines.log(at() + $0); exit(1) }
    ear.heard = { text, final in
        guard final else { return }
        Lines.log(at() + "heard: \(text)")
        Lines.log(String(format: "level %.2f to %.2f, %.2f on average", levels.min() ?? 0, levels.max() ?? 0, levels.reduce(0, +) / Double(max(1, levels.count))))
        levels = []
    }
    // As the helper does: ready ahead, then the press.
    let used = MicStreamer.inUse
    ear.prepare()
    RunLoop.main.run(until: Date() + 3)
    Lines.log("ready; microphone in use before: \(used), now: \(MicStreamer.inUse); the Mac plays something: \(MicStreamer.macPlays)")
    ear.start()
    Lines.log(at() + "listening")
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) { Lines.log("end"); exit(0) }
    RunLoop.main.run()
}
if Owner.app == nil, CommandLine.arguments.contains("--mic-test") {
    // Presses in a row on the real microphone. Nothing is recognized or kept: it only counts pieces of 40 ms that are not all zero.
    guard Allowed.now.microphone else { Lines.log("the microphone is not allowed"); exit(1) }
    guard !MicStreamer.inUse else { Lines.log("another program has the microphone open: not now"); exit(3) }
    let count = NSLock()
    var voice = false, pieces = 0, ok = true
    let mic = MicStreamer { voice }
    mic.log = { Lines.log("  " + $0) }
    mic.onChunk = { d in if d.contains(where: { $0 != 0 }) { count.withLock { pieces += 1 } } }
    mic.prepare()
    for (n, v) in [false, true, false, false, true, false].enumerated() {
        voice = v
        count.withLock { pieces = 0 }
        Lines.log("press \(n + 1), \(v ? "voice" : "plain")")
        mic.start()
        RunLoop.main.run(until: Date() + 2)
        mic.stop()
        let got = count.withLock { pieces }
        ok = ok && got > 0
        Lines.log("press \(n + 1): \(got) pieces\(got > 0 ? "" : ", NO SOUND")")
        RunLoop.main.run(until: Date() + 1)
    }
    Lines.log(ok ? "every press got sound" : "FAILED")
    exit(ok ? 0 : 1)
}
guard getenv("MATES_EMBEDDED") != nil else {
    print("This is a part of Mates.")
    exit(2)
}
guard Owner.starts() else {
    Lines.log("not started by the app this belongs to")
    exit(2)
}
let again = getenv("MATES_MAC_AGAIN") != nil
if !again, getenv("MATES_MAC_OWN") == nil { Itself.over(["MATES_MAC_OWN": "1"]) }

Lines.open()
let data = getenv("MATES_MAC_DATA").map { URL(fileURLWithPath: String(cString: $0)) }
    ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Mates/mac")
try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
// Apps a run that was cut off had asked for their accessibility tree go back first.
SecureFieldMask.manualStateFile = data.appendingPathComponent("manual-accessibility.json")
SecureFieldMask.restoreAfterCrash()

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
Copies.watch()
let helper = Helper(data: data)
Lines.listen({ helper.line($0) }, end: { helper.quit() })
helper.start(again: again)
app.run()
