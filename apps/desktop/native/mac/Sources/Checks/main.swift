import AppKit
import AVFoundation
import FreefallClient
import FreefallCore
import SwiftUI

// Proves how an app is brought to the front, what the pointer does and what is heard, on pretend apps and a pretend
// microphone. No sound is played or recorded, no window is shown, nothing in
// front is changed, no key or click is sent, no question comes from macOS. swift run -c release Checks

if let at = CommandLine.arguments.firstIndex(of: "--pretend-app") {
    // The pretend app: no Dock icon, no window. It writes down what macOS hands it.
    let out = URL(fileURLWithPath: CommandLine.arguments[at + 1])
    final class Said: NSObject, NSApplicationDelegate {
        let out: URL
        init(_ out: URL) { self.out = out }
        func add(_ s: String) { try? ((try? String(contentsOf: out, encoding: .utf8)) ?? "").appending(s + "\n").write(to: out, atomically: true, encoding: .utf8) }
        func applicationDidFinishLaunching(_ n: Notification) { add("up") }
        func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool { add("reopen"); return false }
        func application(_ a: NSApplication, open urls: [URL]) { urls.forEach { add($0.absoluteString) } }
    }
    let said = Said(out)
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApplication.shared.delegate = said
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) { exit(0) }
    NSApplication.shared.run()
}

nonisolated(unsafe) var bad = 0
func check(_ what: String, _ ok: Bool, _ got: Any = "") {
    print(ok ? "ok  " : "BAD ", what, ok ? "" : "\(got)")
    if !ok { bad += 1 }
}

if CommandLine.arguments.contains("--in-mates") {
    // Started by a stand-in for Mates, as the helper is by Mates. Its windows are beside every display, and nothing is brought forward or clicked.
    setvbuf(stdout, nil, _IOLBF, 0)
    let at = DisplayGeometry(id: 9, x: -9000, y: 5000, widthPt: 1000, heightPt: 700, scale: 1), it = NSRunningApplication(processIdentifier: getppid())
    var names: [String] = [], called: String?
    for _ in 0..<50 where !names.contains("Chief of Staff") {
        RunLoop.main.run(until: Date() + 0.1)
        SecureFieldMask.enableManualAccessibility(pid: getppid())
        let (name, all) = AXSearch.elements(of: it, mapping: Displays.mapping(for: at))
        (called, names) = (name, all.map { $0.title ?? $0.label ?? $0.value ?? "" })
    }
    check("Mates is read: the names in its window", names.contains("Chief of Staff") && names.contains("Message"), names)
    check("but not what its bar says", !names.contains("Stop") && !names.isEmpty, names)
    check("it is called Mates, whatever macOS calls it", called == "Mates" && it?.localizedName != "Mates", (called as Any, it?.localizedName as Any))
    let bar = CGRect(x: -8700, y: 5000, width: 400, height: 240), e = Executor(mode: .drive)
    check("the part of the bar that shows", OwnWindows.barShape(of: bar) == CGRect(x: -8560, y: 5000, width: 120, height: 40), OwnWindows.barShape(of: bar))
    check("the bar is ours", e.ownWindowAt(CGPoint(x: -8500, y: 5020)))
    check("beside it, and the rest of Mates, is not", !e.ownWindowAt(CGPoint(x: -8680, y: 5020)) && !e.ownWindowAt(CGPoint(x: -8500, y: 5120)) && !e.ownWindowAt(CGPoint(x: -8900, y: 5300)))
    let out = e.execute(.click(x: 500, y: 20, button: .left, count: 1), mapping: Displays.mapping(for: at))
    check("a click on the bar says why it is refused", out.error?.hasPrefix("own_window: ") == true, out)
    var front: pid_t = 1
    e.bringer.front = { front }
    e.bringer.activate = { front = $0; return true }
    e.bringer.place = { _ in .here }
    let came = e.execute(.open(target: "Mates"), mapping: nil)
    check("open Mates brings the one that started us", came.ok && front == getppid() && came.observed["opened_app"] == "Mates", (came, front))
    func find(_ n: [AXNode]) -> AXNode? { n.lazy.compactMap { $0.role == "AXButton" && $0.title + $0.label == "Chief of Staff" ? $0 : find($0.children) }.first }
    let pressed = find(AXNode.application(pid: getppid()).allWindows)?.perform("AXPress") == true
    var after: [String] = []
    for _ in 0..<30 where !after.contains("Opened") {
        RunLoop.main.run(until: Date() + 0.1)
        after = AXSearch.elements(of: it, mapping: Displays.mapping(for: at)).1.map { $0.title ?? $0.label ?? $0.value ?? "" }
    }
    check("a listed element of it is pressed", pressed && after.contains("Opened"), (pressed, after))
    exit(Int32(bad))
}

// A made-up Mac: its clock runs only while something waits.
final class Mac {
    var time = 0.0, front: pid_t = 1, place: [pid_t: Bringer.Place] = [:], did: [String] = [], later: [(Double, () -> Void)] = []
    let b = Bringer()
    init() {
        b.now = { self.time }
        b.pause = { d in
            self.time += d
            let due = self.later.filter { $0.0 <= self.time }
            self.later.removeAll { $0.0 <= self.time }
            due.forEach { $0.1() }
        }
        b.front = { self.front }
        b.place = { self.place[$0] ?? .none }
        b.activate = { _ in self.did.append("activate"); return true }
        b.makeFrontmost = { _ in self.did.append("frontmost"); return true }
        b.reopen = { _ in self.did.append("reopen"); return true }
        b.openAgain = { _ in self.did.append("open"); return true }
        b.raise = { _ in self.did.append("raise"); return true }
        b.menu = { _, k in self.did.append("menu " + k); return true }
        b.isBrowser = { _ in true }
    }
    func after(_ s: Double, _ run: @escaping () -> Void) { later.append((time + s, run)) }
}

// Which copy
check("the headless copies come first in the list, the real one is chosen", Copies.best([
    RunningCopy(pid: 62023, headless: true, windows: true, lastFront: 9), RunningCopy(pid: 23163, headless: true, windows: true), RunningCopy(pid: 91994, windows: true)]) == 91994)
check("only headless copies: none", Copies.best([RunningCopy(pid: 1, headless: true, windows: true)]) == nil)
check("one without a window first, one with a window", Copies.best([RunningCopy(pid: 1, lastFront: 5), RunningCopy(pid: 2, windows: true)]) == 2)
check("two with windows: the one last in front", Copies.best([RunningCopy(pid: 1, windows: true, lastFront: 3), RunningCopy(pid: 2, windows: true, lastFront: 5)]) == 2)

// To the front
var m = Mac(); m.place[7] = .here
m.b.activate = { [m] in m.front = $0; m.did.append("activate"); return true }
var came = m.b.bring(7)
check("an app that comes at once", came == .init(front: true, window: "here", ways: ["activate"]) && m.time < 0.1, came)

m = Mac(); m.place[7] = .here
m.b.makeFrontmost = { [m] p in m.did.append("frontmost"); m.after(0.1) { m.front = p }; return true }
came = m.b.bring(7)
check("macOS says yes and leaves it behind: the next way", came.front && came.ways == ["activate", "accessibility"] && m.time < 0.6, (came, m.time))

m = Mac(); m.place[7] = .here
came = m.b.bring(7)
check("nothing brings it: said so, in under 3 s", !came.front && came.ways == ["activate", "accessibility", "reopen", "open -a"] && m.time < 3, (came, m.time))

m = Mac(); m.front = 7
m.b.reopen = { [m] p in m.did.append("reopen"); m.after(0.2) { m.place[p] = .here }; return true }
came = m.b.bring(7)
check("running without a window: reopened", came.window == "here" && m.did.contains("reopen") && !m.did.contains("menu n"), (came, m.did))

m = Mac(); m.front = 7
m.b.menu = { [m] p, k in m.did.append("menu " + k); m.after(0.2) { m.place[p] = .here }; return true }
came = m.b.bring(7)
check("a browser that opens none by itself: a new window", came.window == "new", came)
m = Mac(); m.front = 7; m.b.isBrowser = { _ in false }
came = m.b.bring(7)
check("another app: no Command N, said so", came.front && came.window == "none" && !m.did.contains("menu n"), (came, m.did))

m = Mac(); m.place[7] = .away
m.b.activate = { [m] p in m.front = p; m.after(0.5) { m.place[p] = .here }; return true }
came = m.b.bring(7)
check("its window in another Space: waits for the way there to end", came.window == "here" && m.time >= 0.9 && m.time < 1.3 && !m.did.contains("raise"), (came, m.time))

m = Mac(); m.place[7] = .away; m.front = 7
m.b.raise = { [m] p in m.did.append("raise"); m.after(0.3) { m.place[p] = .here }; return true }
came = m.b.bring(7)
check("a minimized window: brought back", came.window == "here" && m.did == ["raise"], (came, m.did))

m = Mac(); m.place[7] = .away; m.front = 7
m.b.menu = { [m] p, k in m.after(0.2) { m.place[p] = .here }; return true }
came = m.b.bring(7)
check("a window that cannot be reached: a new one here", came.window == "new", came)

m = Mac(); m.after(0.1) { [m] in m.b.cancel() }
came = m.b.bring(7)
check("a stop ends the waiting", !came.front && m.time < 0.3, (came, m.time))

// Open, in Drive: the real code of `open` with the made-up Mac under it
func drive(_ m: Mac, running: [pid_t], best: pid_t?) -> Executor {
    let e = Executor(mode: .drive)
    e.resolveOpen = { _ in .app(path: "/Pretend/Chrome.app") }
    e.runningPID = { _ in best }
    e.copies = { _ in running.count }
    e.performOpen = { _, _ in m.did.append("open by path"); return nil }
    e.performLaunch = { _ in m.did.append("one more process"); return "open_failed" }
    (e.frontmostPID, e.launchWait) = ({ m.front }, 0)
    let b = e.bringer, w = m.b
    (b.front, b.activate, b.makeFrontmost, b.reopen, b.openAgain) = (w.front, w.activate, w.makeFrontmost, w.reopen, w.openAgain)
    (b.place, b.raise, b.menu, b.isBrowser, b.now, b.pause, b.openURL) = (w.place, w.raise, w.menu, w.isBrowser, w.now, w.pause, w.openURL)
    return e
}
m = Mac(); m.place[91994] = .here; m.b.activate = { [m] in m.front = $0; return true }
var out = drive(m, running: [62023, 23163, 91994], best: 91994).execute(.open(target: "Chrome"), mapping: nil)
check("open: that very process, not the app by its path", out.ok && m.front == 91994 && m.did.isEmpty && out.observed["window"] == "here", (out, m.did))
m = Mac()
out = drive(m, running: [62023], best: nil).execute(.open(target: "Chrome"), mapping: nil)
check("open, only a headless copy runs: a new process is started", m.did == ["one more process"], (out, m.did))
m = Mac(); m.place[7] = .here
out = drive(m, running: [7], best: 7).execute(.open(target: "Chrome"), mapping: nil)
check("open, it stays behind: open_behind", out.error == "open_behind", out)
m = Mac(); m.front = 7; m.b.isBrowser = { _ in false }
out = drive(m, running: [7], best: 7).execute(.open(target: "Chrome"), mapping: nil)
check("open, no window: open_no_window", out.error == "open_no_window", out)
m = Mac(); m.place[91994] = .here; m.b.activate = { [m] in m.front = $0; return true }
m.b.openURL = { [m] p, u in m.did.append("\(p) \(u)"); return true }
let e = drive(m, running: [62023, 91994], best: 91994)
e.defaultHandler = { _ in URL(fileURLWithPath: "/Pretend/Chrome.app") }
e.bringer.isBrowser = { _ in false }
out = e.execute(.open(target: "https://example.com"), mapping: nil)
check("a link goes to that very process", out.ok && m.did == ["91994 https://example.com"], (out, m.did))

// The log
check("typed text only as its length", ClientSession.logged("type \"my secret\"") == "type (9 characters)", ClientSession.logged("type \"my secret\""))
check("a link only as its site", ClientSession.logged("open \"https://example.com/a?b=c\"") == "open https://example.com")

// The pointer: the model behind it, without a window
let p = BuddyModel()
p.onlyActs = true
check("no pointer before a job", !p.visible)
let screen = CGRect(x: 0, y: 0, width: 1000, height: 800)
p.come(beside: CGPoint(x: 400, y: 300), screen: screen)
let home = p.pose.tip
check("there when it listens, beside the person's", p.visible && home != CGPoint(x: 400, y: 300) && hypot(home.x - 400, home.y - 300) < 60, home)
var t = BuddyModel.now
for s in [BuddyState.listening, .thinking, .working, .waiting] {
    p.set(state: s)
    for i in 0..<60 { t += 0.05; p.advance(pointer: CGPoint(x: 100 + i * 9, y: 700), now: t) }
}
check("the person's mouse moves for 12 s: it is there and stays put", p.visible && p.pose.tip == home, p.pose.tip)
p.fly(to: CGPoint(x: 900, y: 100))
t = BuddyModel.now
p.advance(pointer: .zero, now: t + 0.12)
let half = p.pose.tip
p.advance(pointer: .zero, now: t + 0.41)
check("it is seen travelling, and is there within 0.4 s", half != home && half != CGPoint(x: 900, y: 100) && p.pose.tip == CGPoint(x: 900, y: 100), (half, p.pose.tip))
p.advance(pointer: .zero, now: t + 30)
check("then it waits there", p.visible && p.pose.tip == CGPoint(x: 900, y: 100))
p.preview(to: CGPoint(x: 500, y: 500)); p.cancelPreview()
check("a line that does not run leaves it on screen", p.visible)
p.leave()
check("gone when the job ends", !p.visible)
p.fly(to: CGPoint(x: 10, y: 10))
check("a late line does not bring it back", !p.visible)
p.come(beside: CGPoint(x: 990, y: 790), screen: screen)
check("in a corner it stays on the screen", screen.contains(p.pose.tip), p.pose.tip)

// The bubble: what it says, beside the pointer
p.say("Here it is")
check("a say while it is there shows at once", p.bubble?.text == "Here it is" && !p.leaving)
p.leave()
t = BuddyModel.now
p.advance(pointer: .zero, now: t + 3)
check("the job is done: it stays with the pointer while they read", p.visible && p.leaving && p.bubble?.opacity(at: t + 3) == 1)
let read = p.pose.tip
p.fly(to: CGPoint(x: 10, y: 10))
p.advance(pointer: .zero, now: t + 4)
check("and nothing late moves it", p.pose.tip == read, p.pose.tip)
p.advance(pointer: .zero, now: t + 12)
check("then both go", !p.visible && p.bubble == nil && !p.leaving)
p.say("Good morning")
check("not on screen when it speaks: it comes for that", p.visible && p.leaving)
p.hush()
p.come(beside: CGPoint(x: 400, y: 300), screen: screen)
p.sayPartial("Half a sen"); p.leave()
check("half a sentence does not stay", !p.visible && p.bubble == nil)
p.say("Words"); p.hush()
check("Esc after the job takes both", !p.visible && p.bubble == nil)
p.come(beside: CGPoint(x: 400, y: 300), screen: screen); p.say("Words"); p.hush()
check("Esc during a job takes the words only", p.visible && p.bubble == nil)
p.leave()
let w = BuddyModel()
w.onlyActs = true
w.come(beside: CGPoint(x: 400, y: 300), screen: screen)
t = BuddyModel.now
func pass(_ s: Double) { for _ in 0..<Int(s / 0.05) { t += 0.05; w.advance(pointer: .zero, now: t) } }
pass(0.3)
let seen = w.wing
w.mouse = { CGPoint(x: 100, y: 100) }
w.say("Words", at: t); pass(0.3)
let spoke = w.bubble?.at ?? .zero
check("the pointer makes room for the words, which are beside the mouse", seen == 1 && w.wing == 0 && hypot(spoke.x - 100, spoke.y - 100) < 60, (seen, w.wing, spoke))
Thread.sleep(forTimeInterval: 0.7)  // its clock ran ahead
w.fly(to: CGPoint(x: 900, y: 700)); t = BuddyModel.now; pass(0.3)
check("it is seen when it goes somewhere; the words stay", w.wing > 0.5 && w.bubble?.at == spoke, w.wing)
w.point(to: CGPoint(x: 500, y: 500)); w.say("This one")
check("it pointed at something: the next words are there, and only those", w.bubble?.at == CGPoint(x: 500, y: 500) && w.bubble?.text == "This one")

// The real order: it answers, the job ends, the app listens again by itself and stops that, and the picture changes display.
do {
    let o = OverlayController(), m = o.model, s = ClientSession(config: SessionConfig(), overlay: o)
    m.onlyActs = true
    m.come()
    let t = BuddyModel.now, text = "The Send button is at the top ok"
    m.sayPartial("The Send", at: t)
    m.say(text, at: t)
    func at(_ s: Double) -> Bool { m.advance(pointer: .zero, now: t + s); return m.visible && m.bubble?.text == text && m.bubble?.opacity(at: t + s) == 1 }
    var there = [at(1)]
    m.leave(); there.append(at(1.2))
    m.come(); m.set(state: .listening); there.append(at(2))
    s.userStop(); m.leave(); there.append(at(3))
    _ = s.follow(anew: true); there.append(at(3.5))
    m.come(); m.leave(); there.append(at(9))
    check("an answer is there for 10 s, whatever goes on around it", there.allSatisfy { $0 }, there)
    check("and then it goes, with the pointer", !at(12) && !m.visible)
    m.come(); m.say(text)
    let since = BuddyModel.now
    m.look = .init(["size": "large", "stay": 30])
    m.say(text, at: since); m.leave(); m.advance(pointer: .zero, now: since + 29)
    check("30 s when they want that", m.bubble?.opacity(at: since + 29) == 1)
    m.advance(pointer: .zero, now: since + 33)
    check("and not longer", m.bubble == nil && !m.visible)
    m.look = .init(["stay": 0])
    m.say(text, at: since); m.leave(); m.advance(pointer: .zero, now: since + 7200)
    check("or until something takes its place, two hours later too", m.visible && m.bubble?.opacity(at: since + 7200) == 1)
    m.hush()
    check("Esc takes that too", !m.visible && m.bubble == nil)
    check("nothing said about it: medium and 10 s", BuddyModel.Look([:]) == .init(size: .medium, stay: 10))
    m.come(); m.say(text)
    s.sendText("open notes")
    check("the next request takes it away as it starts to run", m.visible && m.bubble == nil)
}

// A lesson: when the person has done something, what stays on the screen meanwhile, and that no line acts.
do {
    func input(_ kind: ObservedInput.Kind, ours: Bool = false, posted: Bool = false) -> ObservedInput {
        var e = ObservedInput(kind: kind, userData: ours ? Freefall.eventTag : 0, time: 0)
        e.posted = posted
        return e
    }
    var h = Hands()
    for e in [input(.mouseMove), input(.scroll), input(.mouseUp), input(.mouseDown, ours: true), input(.keyDown, ours: true), input(.keyDown, posted: true)] { h.saw(e, at: 1) }
    check("moving, scrolling and what programs post is nothing they did", h.left(at: 9) == nil)
    h.saw(input(.mouseDown), at: 10)
    let first = h.left(at: 10.5) ?? 0
    h.saw(input(.scroll), at: 11); h.saw(input(.mouseMove), at: 12)
    check("a click is, 1.2 s after the last input; moving the mouse is none", abs(first - 0.7) < 0.01 && h.left(at: 12.1) ?? 1 > 0 && h.left(at: 12.3) == 0, (first, h.left(at: 12.3) as Any))

    let m = BuddyModel(), text = "Click the blue button"
    (m.onlyActs, m.look, m.stays) = (true, .init(stay: 0), true)
    m.mouse = { CGPoint(x: 100, y: 100) }
    m.come(beside: CGPoint(x: 400, y: 300), screen: screen)
    m.say(text); m.point(to: CGPoint(x: 900, y: 700)); m.leave()  // the turn ends before the pointer is there
    var t = BuddyModel.now
    func pass(_ s: Double) { for _ in 0..<Int(s / 0.05) { t += 0.05; m.advance(pointer: .zero, now: t) } }
    func there() -> Bool { m.visible && m.wing == 1 && m.pose.tip == CGPoint(x: 900, y: 700) && m.bubble?.text == text && m.bubble?.opacity(at: t) == 1 }
    pass(600)
    var all = [there()]
    m.come(); m.set(state: .listening); pass(1); all.append(there())
    m.leave(); pass(60); all.append(there())
    check("what to do and where stay between the turns of a step", all.allSatisfy { $0 }, (all, m.wing, m.pose.tip))
    m.unpoint(); m.bubble = nil; m.stays = false; m.leave()
    check("and both go with the step", !m.visible && m.bubble == nil)

    let o = OverlayController()
    o.model.onlyActs = true
    var c = SessionConfig()
    (c.mode, c.driveConsent, c.simulated, c.captureEnabled) = (.drive, true, true, false)
    let s = ClientSession(config: c, overlay: o)
    s.pretend()
    var ran: [String: String] = [:], logs = ""
    s.events.commandDone = { ran[$0.line] = $1.ok ? "ok" : $1.error ?? "failed" }
    s.events.log = { logs += $0.publicText + "\n" }
    let teach = Teach(["title": "Notes", "about": "For beginners", "steps": [["do": "Open the Notes app", "notes": "It is in the Dock"]], "at": 0, "why": "begin"])
    check("a lesson is read", teach?.about == "For beginners" && teach?.steps.first?.notes == "It is in the Dock" && Teach(["steps": [["do": "x"]], "at": 0, "why": "wait"])?.steps.first?.notes == "" && Teach(["steps": [], "at": 0, "why": "begin"]) == nil && Teach(["steps": [["do": "x"]], "at": 1, "why": "wait"]) == nil)
    func run(_ lines: [String], _ n: String) throws {
        let cmds = lines.enumerated().map { ["cmd_id": "\(n)\($0.offset)", "line": $0.element, "mode": "drive"] }
        s.handle(Envelope(type: EventType.commands, ts: 0, data: try JSONValue.from(["cmds": cmds])))
        for _ in 0..<60 where !lines.allSatisfy({ ran[$0] != nil }) { RunLoop.main.run(until: Date() + 0.05) }
    }
    let acting = ["open \"Notes\"", "type \"my secret\"", "press cmd+q", "hold shift"], showing = ["wait 10"]
    s.sendText("", teach: teach)
    try run(acting + showing, "a")
    check("no line acts in a lesson, whatever the brain sends", acting.allSatisfy { ran[$0] == "mode_unavailable" } && ran["wait 10"] == "ok", ran)
    check("the log says so, without what was typed", logs.contains("refused, a lesson never acts: press cmd+q") && !logs.contains("my secret"), logs)
    ran = [:]
    s.sendText("open notes")
    try run(["open \"Notes\""], "b")
    check("the next request acts again", ran["open \"Notes\""] == "ok", ran)
    s.close()
}

// Two real processes of one pretend app, the first headless. Without a window or Dock icon.
let dir = FileManager.default.temporaryDirectory.appendingPathComponent("checks-\(getpid())")
let app = dir.appendingPathComponent("Pretend.app"), bin = app.appendingPathComponent("Contents/MacOS/Pretend")
try FileManager.default.createDirectory(at: bin.deletingLastPathComponent(), withIntermediateDirectories: true)
try FileManager.default.copyItem(at: Bundle.main.executableURL!, to: bin)
let id = "com.example.checks.pretend\(getpid())"  // of this run: another one can be going on
let info: [String: Any] = ["CFBundleIdentifier": id, "CFBundleExecutable": "Pretend", "CFBundleName": "Pretend",
                           "CFBundlePackageType": "APPL", "LSUIElement": true]
try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
func start(_ name: String, _ more: [String]) throws -> (Process, URL) {
    let p = Process(), log = dir.appendingPathComponent(name)
    (p.executableURL, p.arguments) = (bin, ["--pretend-app", log.path] + more)
    try p.run()
    for _ in 0..<100 where !FileManager.default.fileExists(atPath: log.path) { RunLoop.main.run(until: Date() + 0.05) }
    return (p, log)
}
let (first, firstLog) = try start("one", ["--headless=new"])
let (second, secondLog) = try start("two", [])
for _ in 0..<100 where NSWorkspace.shared.runningApplications.filter({ $0.bundleIdentifier == id }).count < 2 { RunLoop.main.run(until: Date() + 0.05) }
check("both are listed", Copies.all(at: app.path).count == 2, Copies.all(at: app.path).count)
check("the first is seen to be headless", Copies.headless(first.processIdentifier) && !Copies.headless(second.processIdentifier))
check("by its id: the other one", Apps.find(id)?.processIdentifier == second.processIdentifier)
check("by its path: the other one", Executor(mode: .drive).runningPID(app.path) == second.processIdentifier)
let told = Bringer().reopen(second.processIdentifier), linked = Bringer().openURL(second.processIdentifier, URL(string: "https://example.com/")!)
RunLoop.main.run(until: Date() + 0.7)
let one = try String(contentsOf: firstLog, encoding: .utf8), two = try String(contentsOf: secondLog, encoding: .utf8)
print("     macOS lets the reopen through without asking: \(told), the link: \(linked); the app got: \(two.split(separator: "\n"))")
check("the headless one got nothing", one == "up\n", one)
first.terminate(); second.terminate()

let electron = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron").standardizedFileURL
if FileManager.default.fileExists(atPath: electron.path), AXPermission.trusted {
    let main = dir.appendingPathComponent("mates.js")
    try """
    const { app, BrowserWindow } = require("electron");
    app.setActivationPolicy("accessory");
    app.setPath("userData", process.argv[3]);
    app.whenReady().then(async () => {
      const show = async (o, html) => {
        const w = new BrowserWindow({ frame: false, show: false, enableLargerThanScreen: true, hasShadow: false, ...o });
        await w.loadURL("data:text/html," + encodeURIComponent(html));
        w.showInactive(); w.setBounds({ x: o.x, y: o.y, width: o.width, height: o.height });
        return w;
      };
      await show({ x: -9000, y: 5000, width: 1000, height: 700 }, '<title>Mates</title><button onclick="this.textContent=`Opened`">Chief of Staff</button><input aria-label=Message>');
      const bar = await show({ x: -8700, y: 5000, width: 400, height: 240, type: "panel", focusable: false, transparent: true },
        '<title>Wingmate</title><body style="margin:0"><div role=group aria-label=Wingmate style="position:absolute;left:140px;width:120px;height:40px"><button>Stop</button></div>');
      bar.setAlwaysOnTop(true, "screen-saver");
      require("child_process").spawn(process.argv[2], ["--in-mates"], { stdio: "inherit" }).on("exit", (code) => app.exit(code ?? 1));
    });
    """.write(to: main, atomically: true, encoding: .utf8)
    let p = Process()
    (p.executableURL, p.arguments) = (electron, [main.path, Bundle.main.executableURL!.path, dir.appendingPathComponent("mates").path])
    try p.run()
    DispatchQueue.global().asyncAfter(deadline: .now() + 30) { if p.isRunning { p.terminate() } }
    p.waitUntilExit()
    check("a stand-in for Mates, in Electron", p.terminationStatus == 0, p.terminationStatus)
}
try? FileManager.default.removeItem(at: dir)

// MARK: the microphone, a pretend one

/// A tone in the first channel (the cleaned voice), another, louder one in the rest (what voice processing keeps for itself).
func sound(_ layout: AVAudioChannelLayout, rate: Double = 48_000) -> AVAudioPCMBuffer {
    let f = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, interleaved: false, channelLayout: layout)
    let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: 4800)!
    b.frameLength = 4800
    for c in 0..<Int(f.channelCount) {
        for i in 0..<4800 { b.floatChannelData![c][i] = c == 0 ? 0.25 * sinf(Float(i) * 2 * .pi * 440 / Float(rate)) : 0.9 * sinf(Float(i) * 2 * .pi * 3000 / Float(rate)) }
    }
    return b
}
func layout(_ tag: AudioChannelLayoutTag) -> AVAudioChannelLayout { AVAudioChannelLayout(layoutTag: tag)! }
/// How much of a tone is in there, 0 to 1.
func tone(_ hz: Double, in s: [Int16]) -> Double {
    var re = 0.0, im = 0.0
    for (i, v) in s.enumerated() { let a = Double(i) * 2 * .pi * hz / 24_000; re += Double(v) / 32768 * cos(a); im += Double(v) / 32768 * sin(a) }
    return 2 * (re * re + im * im).squareRoot() / Double(max(1, s.count))
}
let mono = layout(kAudioChannelLayoutTag_Mono), three = layout(kAudioChannelLayoutTag_DiscreteInOrder | 3)
var shapes = [3, 5, 7, 9].map { ("\($0) unnamed", kAudioChannelLayoutTag_DiscreteInOrder | AudioChannelLayoutTag($0)) }
shapes += [("4 as quad", kAudioChannelLayoutTag_Quadraphonic), ("6 as 5.1", kAudioChannelLayoutTag_MPEG_5_1_A)]
for (name, tag) in shapes {
    let b = sound(layout(tag)), out = PCMConverter(from: b.format)?.convert(b) ?? []
    check("\(name) channels: only the voice comes through", out.count > 2000 && tone(440, in: out) > 0.2 && tone(3000, in: out) < 0.01, (out.count, tone(440, in: out), tone(3000, in: out)))
}
let hard = sound(mono).format, node = sound(three).format, slow = sound(three, rate: 44_100).format
check("voice processing listens in the node's format", (try? MicStreamer.voiceFormat(hardware: hard, node: node)) == node)
check("a rate that would end the program is an error", (try? MicStreamer.voiceFormat(hardware: hard, node: slow)) == nil)

final class PretendMic: MicInput {
    let shape: AVAudioChannelLayout
    var changed: (() -> Void)?, running = false, fits = true
    var did: [String] = [], refuses = false, send: ((AVAudioPCMBuffer, Double) -> Void)?
    init(_ shape: AVAudioChannelLayout) { self.shape = shape }
    func installTap(deviceID: UInt32?, _ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws -> AVAudioFormat {
        did.append("made"); send = onBuffer
        return sound(shape).format
    }
    func prepare() { did.append("ready") }
    func start() throws {
        if refuses { throw CocoaError(.featureUnsupported) }
        did.append("start"); running = true
    }
    func stop() { if running { did.append("stop") }; running = false }
    func removeTap() { did.append("off"); send = nil }
    /// Sound recorded from `at` on, 0.1 s of it: a ramp of the time itself, so a gap or a repeat shows.
    func say(_ at: Double) {
        let b = sound(shape)
        for i in 0..<4800 { b.floatChannelData![0][i] = Float(at + Double(i) / 48_000) / 10 }
        send?(b, at)
    }
}
final class Listening {
    let quick = PretendMic(mono), clean = PretendMic(three)
    var pcm: [Int16] = [], log: [String] = [], lost = 0, busy = false
    lazy var m = MicStreamer(quick: quick, clean: clean, playing: { self.busy })
    init() {
        m.onChunk = { d in self.pcm += d.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) } }
        m.log = { self.log.append($0) }
        m.lost = { self.lost += 1; self.m.stop() }
    }
    func wait(_ s: Double = 0.1) { RunLoop.main.run(until: Date() + s) }
}
do {
    let l = Listening()
    l.m.prepare(); l.wait()
    check("made ready without a start", l.quick.did == ["made", "ready"] && !l.quick.running, l.quick.did)
    l.m.start(); l.wait()
    check("the press only starts it, and voice processing stays closed", l.quick.did == ["made", "ready", "start"] && l.clean.did.isEmpty, (l.quick.did, l.clean.did))
    for i in 0..<5 { l.quick.say(1 + Double(i) / 10) }
    let late = l.quick.send
    l.m.stop()
    let t = l.pcm.dropFirst(240).map { Double($0) / 32768 * 10 }  // the resampler rings at the very first sound
    check("all of it is passed on, in order", l.pcm.count > 11_600 && zip(t.dropFirst(), t).allSatisfy { abs($0 - $1) < 0.005 } && l.log.last?.hasSuffix(" 0 ms missing in it") == true, (l.pcm.count, l.log))
    let n = l.pcm.count
    late?(sound(mono), 1.6); l.wait()
    check("nothing is heard after the end, and it is closed", l.pcm.count == n && !l.quick.running, l.quick.did)
    check("then it is made ready again", l.quick.did.suffix(3) == ["off", "made", "ready"], l.quick.did)
    l.quick.did = []; l.quick.fits = false
    l.m.start(); l.wait()
    check("another microphone since: made anew", l.quick.did == ["off", "made", "start"], l.quick.did)
    l.quick.say(1); l.quick.running = false; l.quick.changed?(); l.wait(); l.quick.say(1.5); l.m.stop()
    check("a device changes while they speak: it goes on, and the hole is in the log", l.log.last?.range(of: " 4[01][0-9] ms missing", options: .regularExpression) != nil, l.log)
}
do {
    let l = Listening()
    l.m.prepare(); l.wait()
    l.quick.changed?(); l.wait()
    check("a word of a change that changed nothing: still ready", l.quick.did == ["made", "ready"], l.quick.did)
    l.quick.fits = false; l.quick.changed?(); l.wait(); l.quick.fits = true
    check("a device changes while it is only ready: let go", l.quick.did == ["made", "ready", "off"], l.quick.did)
    l.m.prepare(); l.wait(); l.busy = true
    l.m.start(); l.wait()
    check("the Mac plays something: voice processing alone", !l.quick.running && l.quick.did.last == "off" && l.clean.did == ["made", "start"], (l.quick.did, l.clean.did))
    l.m.stop(); l.wait()
    check("closed at the end, and only the plain one is made ready", l.clean.did.last == "off" && l.quick.did.suffix(2) == ["made", "ready"], (l.quick.did, l.clean.did))
    l.m.start(); l.wait()
    l.clean.say(1); check("it is heard", l.pcm.count > 1900, l.pcm.count)
    for _ in 0..<2 { l.clean.running = false; l.clean.changed?(); l.wait() }
    check("a new device: it listens on, still clean", !l.quick.running && l.clean.running, (l.quick.did, l.clean.did))
    l.clean.running = false; l.clean.changed?(); l.wait()
    check("again and again: the plain one", l.quick.running && !l.clean.running, (l.quick.did, l.clean.did))
    l.m.stop(); l.wait()
}
do {
    let l = Listening()
    (l.busy, l.clean.refuses) = (true, true)
    l.m.start(); l.wait(); l.quick.say(1)
    check("voice processing refused: the plain one, and the log says so", l.pcm.count > 1900 && l.lost == 0 && l.log.contains { $0.contains("voice processing did not start") }, l.log)
    l.m.stop(); l.wait()
    l.clean.refuses = false
    l.m.start(); l.wait(MicStreamer.patience + 0.2)
    check("voice processing without a sound: the plain one", l.quick.running && !l.clean.running, (l.quick.did, l.clean.did))
    l.m.stop(); l.wait()
    l.busy = false; l.quick.did = []
    l.m.start(); l.wait(MicStreamer.patience + 0.2)
    check("the plain one without a sound: voice processing", !l.quick.running && l.clean.running && l.lost == 0, (l.quick.did, l.clean.did))
    l.wait(MicStreamer.patience)
    check("neither: the plain one again", l.quick.running && !l.clean.running && l.lost == 0, (l.quick.did, l.clean.did))
    l.m.stop(); l.wait()
    (l.quick.refuses, l.clean.refuses) = (true, true)
    l.m.start(); l.wait()
    check("no microphone at all: it says so once", l.lost == 1 && !l.m.running, l.lost)
    (l.quick.refuses, l.clean.refuses) = (false, false)
    for _ in 0..<5 { l.m.start(); l.m.stop() }
    l.m.start(); l.wait()
    check("pressed fast many times: open", l.quick.running && !l.clean.running, l.quick.did)
    l.m.stop(); l.wait()
}
do {
    func noise(_ db: Double, _ seconds: Double) -> [Int16] {
        let top = pow(10, db / 20) * 32768 * 3.0.squareRoot()
        return (0..<Int(seconds * 24_000)).map { _ in Int16(max(-32767, min(32767, Double.random(in: -top...top)))) }
    }
    // Speech: 0.2 s of a syllable, 0.1 s of nearly nothing.
    func speech(_ db: Double, room: Double) -> [Int16] { (0..<7).flatMap { _ in noise(db, 0.2) + noise(room, 0.1) } }
    var v = VoiceLevel()
    check("silence: 0", v.push([Int16](repeating: 0, count: 24_000)) == [Double](repeating: 0, count: 20))
    let quiet = v.push(noise(-52, 2))
    check("a quiet room: 0", quiet.max()! == 0, quiet.max()!)
    let normal = v.push(speech(-28, room: -52))
    check("speech: most of the range", normal.max()! > 0.7 && normal.suffix(30).min()! < 0.5, normal)
    let end = v.push(noise(-52, 1))
    check("softly back to 0", end[0] > 0.2 && end.last! < 0.05 && zip(end, end.dropFirst()).allSatisfy { $0 >= $1 - 0.03 }, end)
    var loud = VoiceLevel()
    check("a loud room: 0 within 3 s", loud.push(noise(-38, 3)).last! == 0)
    loud.start()
    check("and at once the next time", loud.push(noise(-38, 1)).max()! == 0)
    check("speech in it still shows", loud.push(speech(-20, room: -38)).max()! > 0.4)
    var one = VoiceLevel()
    check("quick to rise", one.push(noise(-25, 0.1)).last! > 0.7)
}

for (t, s) in [("Stop.", true), ("okay stop", true), ("Never mind.", true), ("cancel that please", true), ("stop the music", false), ("cancel my meeting", false), ("", false)] {
    check("stops \(s): \(t)", Asked.stops(t) == s)
}
for (t, leave) in [("Should I send it?", true), ("The note is ready. Do you want me to send it to Sam?", true), ("Is it OK to delete these?", true), ("Go ahead?", true),
                   ("Which note do you mean?", false), ("Which one should I open?", false), ("I found two. Which Sam?", false), ("How can I help?", false), ("Can I send it? It is sent.", false)] {
    check("asks for leave \(leave): \(t)", Said.asksLeave(t) == leave)
}

print("     the Mac plays something now, no call: \(MicStreamer.macPlays)")

// Pretend displays: the main one, one above it at another scale, one left of it.
do {
    let main = DisplayGeometry(id: 1, x: 0, y: 0, widthPt: 1512, heightPt: 982, scale: 2)
    let above = DisplayGeometry(id: 2, x: -300, y: -1440, widthPt: 2560, heightPt: 1440, scale: 1)
    let left = DisplayGeometry(id: 3, x: -1920, y: 0, widthPt: 1920, heightPt: 1080, scale: 1)
    func window(_ id: UInt32, _ pid: pid_t, _ x: Double, _ y: Double, _ app: String, _ title: String = "") -> Copies.Window {
        .init(id: id, pid: pid, rect: CGRect(x: x, y: y, width: 800, height: 600), app: app, title: title)
    }
    var c = SessionConfig()
    c.captureEnabled = true
    let s = ClientSession(config: c)
    var all = [main, above, left], front: pid_t? = 900_001, pointer = CGPoint(x: 100, y: 100)
    var windows = [window(11, 900_001, 200, -900, "Notes", "Shopping"), window(12, 900_002, 100, 100, "Safari", "Inbox"),
                   window(13, 900_003, 300, 100, "1Password", "Vault")]
    s.displays = { all }; s.windowsOnScreen = { windows }; s.frontPID = { front }; s.pointerNow = { pointer }

    s.resumeInput()
    check("a job starts on the display of the window in front, not the main one", s.shown == above, s.shown as Any)
    check("the brain hears what is on each display, but no password manager",
          s.screens.map { $0.windows?.map { "\($0.app) \($0.title ?? "")" } ?? [] } == [["Safari Inbox"], ["Notes Shopping"], []], s.screens)
    front = 900_002
    check("another app comes forward: the picture goes along", s.follow() && s.shown == main, s.shown as Any)
    windows.insert(window(14, 900_002, -1500, 200, "Safari", "Save"), at: 0)
    check("its dialog opens on another display: the picture goes along", s.follow() && s.shown == left, s.shown as Any)
    windows.removeFirst()
    s.follow()
    windows[1].rect.origin = CGPoint(x: -1000, y: 100)
    check("its window is moved: the picture goes along", s.follow() && s.shown == left, s.shown as Any)
    check("looking at another display holds", s.look(at: 1).ok && s.shown == main && !s.follow() && s.shown == main, s.shown as Any)
    check("a display that is not there", s.look(at: 9).error == "unknown_display" && s.shown == main)
    front = 900_001
    check("until another window comes forward", s.follow() && s.shown == above, s.shown as Any)
    s.look(at: 1)
    s.resumeInput()
    check("or a new job starts", s.shown == above, s.shown as Any)

    front = nil; windows = []; pointer = CGPoint(x: -500, y: 500)
    check("no window in front: it stays, wherever the mouse goes", !s.follow() && s.shown == above)
    s.resumeInput()
    check("a job without a window starts at the pointer", s.shown == left, s.shown as Any)
    let old = Displays.mapping(for: left)
    all = [main, above]
    check("a display is taken away: its points are refused and another is shown",
          s.isGone(old) && s.follow() && s.shown == main && !s.isGone(Displays.mapping(for: main)), s.shown as Any)
    var moved = above; moved.x = 1512; moved.y = 0
    let was = Displays.mapping(for: above)
    all = [main, moved]
    check("a display is put in another place: its old points are refused", s.isGone(was) && !s.isGone(Displays.mapping(for: moved)))

    for d in [main, above, left] {
        let m = Displays.mapping(for: d), p = m.toGlobal(Double(m.shotW) / 2, Double(m.shotH) / 4)
        check("a click lands on display \(d.id)", d.contains(p.x, p.y) && abs(p.x - (d.x + d.widthPt / 2)) < 2.1
            && abs(p.y - (d.y + d.heightPt / 4)) < 2.1 && m.toShot(p.x, p.y).map { abs($0.x - m.shotW / 2) <= 1 } == true, p)
    }

    // The running picture itself moves, once, and asks for the new display at once.
    var o = CaptureOptions()
    o.displayID = 1
    let cap = ScreenCapturer(options: o, clock: SessionClock()) { _ in }
    let seen = NSLock()
    var asked: [UInt32] = [], pictures = 0, fails = true
    cap.fullDisplay = main
    cap.snapshot = { _, done in seen.withLock { pictures += 1 }; done(nil) }
    cap.retarget = { id, app, done in
        let fail = seen.withLock { asked.append(id); defer { fails = false }; return fails }
        done(fail ? nil : .init(full: above, area: above))
    }
    cap.startWatchdog()
    func show(_ d: DisplayGeometry) { cap.show(d); Thread.sleep(forTimeInterval: 0.1) }
    show(main)
    check("the display it already shows: nothing to do", seen.withLock { asked } == [])
    show(above)
    check("a move that fails keeps the picture", cap.fullDisplay == main, cap.fullDisplay)
    show(above); show(above)
    check("and is tried again, then done once", seen.withLock { asked } == [2, 2] && cap.fullDisplay == above, asked)
    check("a still display is asked for its picture at once", seen.withLock { pictures } == 1, pictures)
}

// Drawings, from the brain's lines to the pixels, on two made-up displays. "--pictures <folder>" also saves pictures.
do {
    let main = DisplayGeometry(id: 1, x: 0, y: 0, widthPt: 1440, heightPt: 900, scale: 2)
    let side = DisplayGeometry(id: 2, x: 1440, y: -200, widthPt: 1920, heightPt: 1080, scale: 1)
    func drawn(_ lines: String, on d: DisplayGeometry = main, into store: DrawingStore = DrawingStore()) -> DrawingStore {
        let m = Mapping(shotW: 1280, shotH: 1280 * Int(d.heightPt) / Int(d.widthPt), display: d)
        for l in lines.split(separator: "\n") {
            guard case .draw(let spec)? = CommandParser.parse(String(l), width: m.shotW, height: m.shotH)?.command,
                  let place = TextInk.place(spec, mapping: m, in: OverlayGeometry.frame(of: d)) else { check("reads \(l)", false); continue }
            store.add(DrawItem(id: spec.id ?? store.board.freeName, spec: spec, place: place))
        }
        return store
    }
    let marks = "circle 420 200 60 @ring\narrow 700 420 492 246 @arrow\nhighlight 240 520 420 40 @mark\nbox 860 560 220 90 color=green"
    let smiley = """
    circle 640 400 190 @face color=yellow width=10
    circle 570 340 8 @eye1 color=black width=16
    circle 710 340 8 @eye2 color=black width=16
    stroke 540 450 570 495 640 520 710 495 740 450 @smile color=red width=10
    """
    let words = "text 640 400 \"hello\" size=130 @hello\ntext 640 620 \"Back in 5 minutes \u{2615}\u{FE0F}\" size=36 color=orange @note"

    let store = drawn(marks)
    check("every line is a drawing with a name", store.names == ["@ring circle", "@arrow arrow", "@mark highlight", "@d1 box"], store.names)
    let ring = store.items[0].place.rect
    check("a circle lands where the picture shows it", abs(ring.midX - 473) < 1.5 && abs(ring.midY - 225.5) < 1.5 && abs(ring.width - 135) < 1, ring)
    store.tick(BuddyModel.now + 3600)
    check("they stay, and cost nothing once drawn", store.items.count == 4 && !store.moving)
    check("one can be taken away", store.erase(name: "arrow") && !store.erase(name: "arrow") && store.items.count == 3)
    _ = drawn("circle 100 100 20 @ring", into: store)
    check("the same name replaces", store.items.count == 3)
    var told = 0
    store.onEvent = { _ in told += 1 }
    check("clear takes all, and says when there was nothing", store.clear(byUser: true) && !store.clear(byUser: true) && store.items.isEmpty && told == 1)
    let far = drawn("circle 640 360 50", on: side).items[0].place.rect
    check("on another display it lands there", OverlayGeometry.frame(of: side).contains(far), far)
    let text = drawn("text 1270 10 \"A long sentence that has no room at this size, so it wraps\" size=200").items[0].place.rect
    check("words stay on the display", OverlayGeometry.frame(of: main).contains(text), text)
    let plain = drawn("text 640 400 \"hello\" size=60").items[0].place
    var spec = DrawSpec(shape: .text, nums: [640, 400], text: "hello")
    spec.size = 60
    let sized = [BuddyModel.Look.Size.small, .medium, .large].compactMap {
        TextInk.place(spec, mapping: Mapping(shotW: 1280, shotH: 800, display: main), in: OverlayGeometry.frame(of: main), scale: BuddyModel.Look(size: $0).ink)?.letters
    }
    check("written words are 0.75, 1 and 1.4 of their size", sized.count == 3 && sized[1] == plain.letters
        && abs(sized[0] / sized[1] - 0.75) < 0.01 && abs(sized[2] / sized[1] - 1.4) < 0.01, sized)
    let panel = DrawPanel(display: main, mainHeight: 900)
    check("the drawing layer takes no click and no key", panel.ignoresMouseEvents && !panel.canBecomeKey && !panel.canBecomeMain && !panel.isVisible)

    func picture(_ store: DrawingStore, dark: Bool) -> CGImage? {
        let paper = ZStack(alignment: .topLeading) {
            dark ? Color(red: 0.09, green: 0.1, blue: 0.12) : .white
            VStack(alignment: .leading, spacing: 14) {
                ForEach(0..<30, id: \.self) { i in Text("Some words of an app, line \(i), with a search box and a button below them.") }
            }.font(.system(size: 15)).foregroundColor(dark ? .white : .black).opacity(0.7).padding(40)
            DrawLayerContent(items: store.items, time: .infinity, bounds: OverlayGeometry.frame(of: main))
        }
        return MainActor.assumeIsolated {
            ImageRenderer(content: paper.frame(width: main.widthPt, height: main.heightPt).environment(\.colorScheme, dark ? .dark : .light)).cgImage
        }
    }
    let shots = [("marks", marks), ("smiley", smiley), ("words", words)].flatMap { n, l in [false, true].map { ("\(n)-\($0 ? "dark" : "light")", picture(drawn(l), dark: $0)) } }
    check("they can be painted", shots.allSatisfy { $0.1 != nil })
    if let at = CommandLine.arguments.firstIndex(of: "--pictures") {
        for (name, image) in shots {
            let png = image.flatMap { NSBitmapImageRep(cgImage: $0).representation(using: .png, properties: [:]) }
            try png?.write(to: URL(fileURLWithPath: CommandLine.arguments[at + 1]).appendingPathComponent(name + ".png"))
        }
    }
}

// The bubble at the edges, and painted. "--pictures <folder>" also saves the sheet.
do {
    let free = CGRect(x: 0, y: 37, width: 420, height: 363)
    for body in [CGPoint(x: 5, y: 40), CGPoint(x: 415, y: 40), CGPoint(x: 100, y: 398), CGPoint(x: 415, y: 398)] {
        let box = BubblePlace(body: body, visible: free).box
        check("the bubble is wholly on screen at \(body)", free.contains(box), box)
    }
    let long = "Your next meeting is the design review at 14:00 in the blue room, and Sam asked to move it to 15:00 because the new pages are not ready."
    // The longest line there is: 300 characters.
    let longest = String((long + " " + long + " " + long).prefix(300))
    for size in [BuddyModel.Look.Size.small, .medium, .large] {
        let look = BuddyModel.Look(size: size), k = CGFloat(size == .small ? 12 : size == .large ? 16 : 13) / 13
        let box = BubblePlace(body: CGPoint(x: 5, y: 40), visible: free, look: look).box
        let text = NSAttributedString(string: longest, attributes: [.font: NSFont.systemFont(ofSize: 13 * k)])
        let one = NSLayoutManager().defaultLineHeight(for: .systemFont(ofSize: 13 * k))
        let tall = text.boundingRect(with: CGSize(width: box.width - 28 * k, height: .infinity), options: [.usesLineFragmentOrigin, .usesFontLeading]).height
        let lines = (tall / one).rounded()
        check("the longest line fits in the \(size.rawValue) bubble", lines * 18 * k + 16 * k <= box.height, "\(lines) lines, box \(box.height)")
    }
    func scene(_ text: String, at body: CGPoint, dark: Bool, look: BuddyModel.Look = .init()) -> some View {
        let model = BuddyModel()
        model.look = look
        model.say(text, at: 0)
        return SpeechBubble(bubble: model.bubble!, time: 1, place: BubblePlace(body: body, visible: free, look: look))
            .frame(width: 420, height: 400)
            .background(dark ? Color(red: 0.09, green: 0.1, blue: 0.12) : Color(red: 0.93, green: 0.94, blue: 0.96))
            .overlay(alignment: .top) { Color.black.opacity(dark ? 0.5 : 0.12).frame(height: 37) }
            .environment(\.colorScheme, dark ? .dark : .light)
    }
    let sheets = MainActor.assumeIsolated {
        @MainActor func paint(_ text: String, at body: CGPoint, dark: Bool, look: BuddyModel.Look = .init()) -> NSImage? {
            let r = ImageRenderer(content: scene(text, at: body, dark: dark, look: look))
            r.scale = 2
            var image: NSImage?
            NSAppearance(named: dark ? .darkAqua : .aqua)?.performAsCurrentDrawingAppearance { image = r.nsImage }
            return image
        }
        let two = "The design review is at 14:00, in the blue room."
        let shots = [paint("It is 14:00.", at: CGPoint(x: 106, y: 100), dark: false), paint(two, at: CGPoint(x: 106, y: 90), dark: false),
                     paint(longest, at: CGPoint(x: 106, y: 80), dark: false), paint("It is in your Downloads folder.", at: CGPoint(x: 400, y: 380), dark: false),
                     paint("It is 14:00.", at: CGPoint(x: 106, y: 100), dark: true), paint(long, at: CGPoint(x: 106, y: 80), dark: true)].compactMap { $0 }
        check("the bubble can be painted", shots.count == 6)
        let sizes = [BuddyModel.Look.Size.small, .medium, .large].flatMap { size in
            [("It is 14:00.", false), (long, false), (long, true)].compactMap { paint($0.0, at: CGPoint(x: 70, y: 80), dark: $0.1, look: .init(size: size)) }
        }
        check("and in its three sizes", sizes.count == 9)
        return [("bubble", shots, 2), ("sizes", sizes, 3)].map { name, all, across in
            let r = ImageRenderer(content: VStack(spacing: 12) {
                ForEach(0..<all.count / across, id: \.self) { row in
                    HStack(spacing: 12) { ForEach(0..<across, id: \.self) { Image(nsImage: all[row * across + $0]) } }
                }
            }.padding(12).background(.gray))
            r.scale = 2
            return (name, r.cgImage)
        }
    }
    if let at = CommandLine.arguments.firstIndex(of: "--pictures") {
        for (name, image) in sheets {
            let png = image.flatMap { NSBitmapImageRep(cgImage: $0).representation(using: .png, properties: [:]) }
            try png?.write(to: URL(fileURLWithPath: CommandLine.arguments[at + 1]).appendingPathComponent(name + ".png"))
        }
    }
}

print(bad == 0 ? "all good" : "\(bad) bad")
exit(bad == 0 ? 0 : 1)
