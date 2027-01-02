import AppKit
import Combine
import FreefallClient
import FreefallCore

/// One job at a time: words come in, the session works, steps and the end go out.
final class Helper {
    struct Job {
        var id: String
        var autopilot: Bool  // it asks the person nothing
        var teach: Teach?  // it is a turn of a lesson
        var quiet = false  // and only words begin it
        var talking = false
        var request = ""
        var sent = false  // the brain has it
        var unread = 0  // turns said since that the AI has not read
        var tasks: [String: TaskUpdated] = [:]
        var order: [String] = []
        var problem: String?
        var asks: Set<String> = []
        var no = false  // they answered No, or not at all
        var said: String?
    }

    let data: URL
    /// The test's Mac: gray pictures, no permissions, nothing touched.
    let pretends = Owner.setting("MATES_MAC_PRETEND") != nil
    private var setup: Setup?
    private var brain: Brain?
    private var session: ClientSession?
    private var overlay: OverlayController?
    private var escape: Any?
    private var drawn: AnyCancellable?
    private var wordsLook = BuddyModel.Look()
    private var ready = false  // the session has a picture
    private var onReady: [() -> Void] = []
    private var job: Job?
    private var past: Set<String> = []  // tasks of jobs that ended
    private var label = ""
    private let ear = Ear()
    private var allowed = Allowed.now
    private var looking = false
    private var looked = Date()
    private var idle: Timer?
    private var settle: DispatchWorkItem?
    private var early = "", begun = ""  // said between two jobs: whole turns, and the one under way
    private var silence: Timer?
    private var lesson: Teach?  // what is taught, from its first turn until it is over, also between two jobs
    private var told: String?  // what the person is to do now
    private var praised = false  // what stands there is about the step before, and may be read on
    private var hands = Hands(), pause: Timer?  // what the person does meanwhile
    private var turned = -Double.infinity  // when its last turn ended
    /// It looks by itself no sooner after a turn: each look costs.
    private static let gap = 3.0

    init(data: URL) {
        self.data = data
        ear.heard = { [weak self] in self?.heard($0, $1) }
        ear.level = { Lines.say(["is": "level", "level": ($0 * 100).rounded() / 100]) }
        ear.failed = { [weak self] why in
            if self?.job?.talking == true { self?.finish(ok: false, text: why) }  // work goes on without it
        }
    }

    func start(again: Bool) {
        var line: [String: Any] = ["is": "ready", "version": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"]
        if pretends { line["audio"] = true }  // a sound file can stand in for the microphone
        if !again { Lines.say(line) }
        Lines.say(allowed.line)
        if allowed.microphone { ear.prepare(microphone: !pretends) }
        if let s = Itself.handedSetup() { use(s) }
        Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.look() }
    }

    func line(_ l: [String: Any]) {
        let id = l["id"] as? String ?? "", autopilot = l["autopilot"] as? Bool == true
        if let t = l["text"] as? [String: Any] { wordsLook = .init(t) }
        switch l["do"] as? String {
        case "setup":
            if let s = Setup(l) { use(s) } else { Lines.say(["is": "failed", "text": "The AI address is not complete."]) }
        case "allow": if !pretends { Allowed.ask(l["what"] as? String ?? "", data: data) }
        case "run":
            guard free(id) else { return }
            if lesson != nil { silence?.invalidate() }  // it shows them a step: they can still say stop
            job = Job(id: id, autopilot: autopilot)
            run(l["text"] as? String ?? "")
        case "talk":
            if l["on"] as? Bool == true {
                guard free(id) else { return }
                name(l["names"] as? [String] ?? [])
                talk(id, autopilot, l)
            } else if job?.id == id, job?.talking == true { ear.finish() }
        case "answer":
            if let ask = l["ask"] as? String, job?.id == id, job?.asks.remove(ask) != nil {
                let yes = l["yes"] as? Bool == true
                if !yes { job?.no = true }
                session?.answer(ask, yes: yes)
            }
        case "stop":
            Lines.log("stop: asked by Mates")
            stop()
        case "person": if pretends { session?.person(l["what"] as? String ?? "") }
        case "quit": quit()
        default: Lines.log("unknown line")
        }
    }

    // MARK: the AI

    private func use(_ s: Setup) {
        setup = s
        if let b = brain, b.setup.sameBrain(s) { return b.renew(s) }
        closeSession()
        brain?.stop()
        brain = Brain(s, data: data)
        brain?.gone = { [weak self] in
            guard let self else { return }
            self.brain = nil
            self.closeSession()
            self.finish(ok: false, text: "Something went wrong. Try again.")
        }
        if brain == nil { Lines.say(["is": "failed", "text": "Wingmate could not start."]) }
    }

    private func open(_ then: @escaping () -> Void) {
        idle?.invalidate()
        if session == nil, brain == nil, let setup { use(setup) }
        point()
        if ready { return then() }
        onReady.append(then)
        if let session {
            guard session.asleep else { return }
            session.wake()
            // No new picture: another session, so that it never goes by the old one.
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self, weak session] in
                guard let self, let session, self.session === session, !self.ready, !session.asleep else { return }
                let all = self.onReady
                self.closeSession()
                all.forEach(self.open)
            }
            return
        }
        guard let brain else {
            onReady = []
            finish(ok: false)
            return Lines.say(["is": "failed", "text": "Wingmate is not signed in."])
        }
        brain.whenUp { [weak self] ok in
            guard let self, ok, self.session == nil, self.brain === brain, !self.onReady.isEmpty else { return }
            self.connect(brain)
        }
    }

    private func connect(_ brain: Brain) {
        var c = SessionConfig()
        c.brainURL = URL(string: "ws://127.0.0.1:\(brain.port)/v1/session")!
        c.ownerToken = brain.owner
        c.mode = .drive
        c.driveConsent = true
        c.looksAgain = true
        c.sendsMicrophone = false
        if pretends { (c.simulated, c.captureEnabled, c.blankFrames) = (true, false, true) }
        SecureFieldMask.trustsSecureInput = true
        let s = ClientSession(config: c, overlay: overlay)
        if pretends { s.pretend() }
        s.microphoneOpen = { [weak self] in self?.job?.talking == true }
        s.events.log = { Lines.log($0.publicText) }
        s.events.connected = { [weak self] _ in
            self?.remind()
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { self?.sees() }  // no picture: the brain says so
        }
        s.events.frame = { [weak self] _ in self?.sees() }
        s.events.disconnected = { [weak self] why in
            guard let self else { return }
            Lines.log("session closed: \(why)")
            self.closeSession()
            self.finish(ok: false, text: "The connection was lost. Try again.")
        }
        s.events.input = { [weak self] in self?.saw($0) }
        s.events.working = { [weak self, weak s] c in if let t = s?.sentence(for: c.line) { self?.step(t) } }
        s.events.say = { [weak self] t in
            if self?.job?.autopilot == true, Said.asksLeave(t) { return }  // it goes on without them; if it cannot, the end says so
            // A question it then went on without is not what came of it.
            if self?.job?.autopilot != true || !t.hasSuffix("?") { self?.job?.said = t }
            self?.step(t)
        }
        s.events.ask = { [weak self] r in self?.ask(r) }
        s.events.error = { [weak self] e in
            Lines.log("error \(e.code): \(e.message)")
            if e.code == "accessibility" { self?.look() }
            // Their No ends the job: that is a stop, not a problem.
            if e.code != "stopped" || self?.job?.no != true { self?.job?.problem = Self.words(e.code, e.message) }
            self?.check()
        }
        s.events.safety = { [weak self] e, _ in
            guard let how = ["confirm": self?.job?.autopilot == true ? "goes ahead" : "asks", "block": "refused"][e.outcome ?? ""] else { return }
            // What was typed can stand in quotes in it.
            Lines.log("\(how): \((e.reason ?? "").replacingOccurrences(of: "refused: ", with: "").replacingOccurrences(of: #""[^"]*""#, with: "\"…\"", options: .regularExpression))")
        }
        s.events.label = { [weak self] l in
            self?.label = l.label
            self?.check()
        }
        s.events.task = { [weak self] t in self?.task(t) }
        s.events.userStopped = { [weak self] in self?.stopped() }
        s.events.during = { [weak self] in self?.during($0) }
        session = s
        s.start()
    }

    /// Names the person may say.
    private func name(_ all: [String]) {
        let names = all.prefix(30).map { String($0.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(60)) }.filter { !$0.isEmpty }
        guard names != ear.names else { return }
        ear.names = names
        remind()
    }

    private func remind() {
        // The first sentence lets "that" and "again" mean what was asked just before.
        let names = ear.names.isEmpty ? "" : " Names here: \(ear.names.joined(separator: ", "))."
        session?.setMemory("The person talks to Mates, one request after another." + names)
    }

    /// Wingmate's pointer: there from the first moment of a job to its end, beside the person's own.
    private func point() {
        guard job != nil else { return }
        if overlay == nil {
            overlay = OverlayController()
            overlay?.model.onlyActs = true
            if let o = overlay {
                // Mates keeps this program while there is something of it on the screen.
                drawn = o.drawing.store.$board.combineLatest(o.model.$bubble) { $0.items.count + ($1 == nil ? 0 : 1) }
                    .removeDuplicates().dropFirst().sink { [weak self] n in
                        Lines.say(["is": "drawn", "count": n])
                        if n == 0 { DispatchQueue.main.async { if let self, self.session == nil, self.job == nil { self.dropOverlay() } } }
                    }
            }
            if !pretends { overlay?.show() }
        }
        overlay?.model.look = lesson == nil ? wordsLook : .init(size: wordsLook.size, stay: 0)
        overlay?.model.stays = lesson != nil
        overlay?.model.come()
    }

    private func sees() {
        guard session != nil, !ready else { return }
        ready = true
        let all = onReady
        onReady = []
        all.forEach { $0() }
    }

    private func closeSession() {
        idle?.invalidate()
        onReady = []
        ready = false
        let s = session
        session = nil
        s?.close()
        dropOverlay()
    }

    /// Drawings and an answer stay on the screen after the session. Esc takes them away; while a session is open, that hears it.
    private func dropOverlay() {
        if lesson != nil { return }  // it stays as it is until that is over
        if let o = overlay, !o.drawing.store.items.isEmpty || o.model.bubble != nil {
            guard escape == nil else { return }
            escape = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] e in
                guard e.keyCode == 53, let self, self.session == nil else { return }
                self.overlay?.drawing.store.clear(byUser: true)
                self.overlay?.model.hush()
                self.dropOverlay()
            }
            return
        }
        if let escape { NSEvent.removeMonitor(escape) }
        escape = nil
        overlay?.hide()
        overlay = nil
    }

    // MARK: a job

    private func free(_ id: String) -> Bool {
        if job == nil { return true }
        Lines.say(["is": "done", "id": id, "ok": false, "stopped": false, "text": "busy"])
        return false
    }

    private func canWork() -> Bool {
        guard setup != nil else {
            finish(ok: false)
            Lines.say(["is": "failed", "text": "Wingmate is not signed in."])
            return false
        }
        if !allowed.missing.isEmpty {
            finish(ok: false, text: "Allow \(allowed.missing.joined(separator: ", ")) for Mates first.")
            return false
        }
        return true
    }

    private func run(_ text: String) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || job?.teach != nil else { return finish(ok: false) }  // most turns of a lesson have none
        guard canWork(), let id = job?.id else { return }
        job?.request = words
        open { [weak self] in
            guard let self, let j = self.job, j.id == id else { return }
            self.job?.sent = true
            self.hands = Hands()  // what they did before is in the picture it gets
            self.session?.sendText(j.request, autopilot: j.autopilot, teach: j.teach)
            if j.teach == nil || j.teach?.why == .asked { self.step(j.request) }  // says on which display it works, before the first thing it does
        }
    }

    private func talk(_ id: String, _ autopilot: Bool, _ line: [String: Any]) {
        job = Job(id: id, autopilot: autopilot, talking: true)
        if let given = line["teach"] as? [String: Any] {
            guard let t = Teach(given) else { return finish(ok: false, text: "This lesson is not complete.") }
            job = Job(id: id, autopilot: false, teach: t, quiet: given["quiet"] as? Bool == true, talking: t.why != .begin)
            teach(t)
        } else { endLesson() }
        guard canWork() else { return }
        if job?.teach?.why == .begin {
            silence?.invalidate()
            // It waits for no words, but those said meanwhile count.
            if allowed.microphone { listen(id, line) }
            return run("")
        }
        guard allowed.microphone else { return finish(ok: false, text: "Allow the microphone for Mates first.") }
        silence?.invalidate()
        listen(id, line)
        guard job != nil else { return }
        let (whole, part) = (early, begun)
        (early, begun) = ("", "")
        if !whole.isEmpty { heard(whole, true) }
        if !part.isEmpty { heard(part, false) }
        guard job?.talking == true else { return }
        overlay?.model.set(state: .listening)
        guard job?.teach == nil else {
            if let told, let m = overlay?.model, m.bubble?.text != told { m.say(told) }  // after it showed the step, say
            if session == nil {  // it hears what they do
                open {}
                rest()
            }
            return rested()
        }
        open {}  // looks while they speak, so the first step comes sooner
    }

    private func listen(_ id: String, _ line: [String: Any]) {
        if !pretends { ear.start() } else if let file = line["audio"] as? String {
            do { try ear.play(file) { Lines.say(["is": "audio", "id": id, "at": $0]) } } catch { finish(ok: false, text: "No sound: \(error.localizedDescription)") }
        } else if let words = line["words"] as? String { ear.pretend(words) }
    }

    private func heard(_ text: String, _ final: Bool) {
        guard let j = job else {
            begun = final ? "" : text
            if final { early += (early.isEmpty ? "" : " ") + text }
            return
        }
        Lines.say(["is": "heard", "id": j.id, "text": text, "final": final])
        guard final else {
            if j.talking, j.teach != nil { wake() }
            return
        }
        if Asked.stops(text) {
            Lines.log("stop: said")
            stop()
        } else if j.talking {
            job?.talking = false
            if text.isEmpty {
                job = nil
                overlay?.model.leave()
                rest()
            } else {
                overlay?.model.set(state: .thinking)
                if j.teach != nil { job?.teach?.why = .asked }
                run(text)
            }
        } else if j.teach != nil {
            if !text.isEmpty { early += (early.isEmpty ? "" : " ") + text }  // the next turn of the lesson answers
        } else if !j.sent {
            job?.request += " " + text
        } else if !text.isEmpty {
            if !j.asks.isEmpty {
                // Only the buttons answer: anyone in the room can say yes.
                if Asked.answers(text) { return nothing(j.id) }
                j.asks.forEach { Lines.say(["is": "answered", "id": j.id, "ask": $0]) }  // the brain takes them back
                job?.asks = []
            }
            job?.unread += 1
            session?.sendMore(text, autopilot: j.autopilot)
        }
    }

    /// The words change nothing.
    private func nothing(_ id: String) { Lines.say(["is": "heard", "id": id, "text": "", "final": true]) }

    /// What came of a turn said during the job.
    private func during(_ d: InputTextDuring) {
        guard let j = job, j.unread > 0 else { return }
        job?.unread -= 1
        if d.state == "late" { early += (early.isEmpty ? "" : " ") + d.text } else if d.acted != true { nothing(j.id) }
        check()
    }

    private func step(_ text: String) {
        guard let id = job?.id, job?.talking == false else { return }
        var line: [String: Any] = ["is": "step", "id": id, "text": Self.plain(text)]
        line["display"] = session?.shown.map { Int($0.id) }
        Lines.say(line)
    }

    private func ask(_ r: ConfirmRequest) {
        // A lesson has nothing to ask leave for: it never acts.
        guard let id = job?.id, job?.teach == nil else { session?.answer(r.confirm_id, yes: false); return }
        job?.asks.insert(r.confirm_id)
        Lines.say(["is": "ask", "id": id, "ask": r.confirm_id, "text": Self.plain(r.summary)])
        // Nobody answered: it is a no, as it is for the brain.
        DispatchQueue.main.asyncAfter(deadline: .now() + r.countdown_s) { [weak self] in
            if self?.job?.asks.remove(r.confirm_id) != nil { self?.job?.no = true }
        }
    }

    private func task(_ t: TaskUpdated) {
        guard let job, !job.talking, !past.contains(t.task_id) else { return }
        if job.tasks[t.task_id] == nil { self.job?.order.append(t.task_id) }
        self.job?.tasks[t.task_id] = t
        check()
    }

    /// The end is when every task ended and the brain rests; the news of it comes in several messages.
    private func check() {
        settle?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self, let j = self.job, !j.talking, j.unread == 0, self.ready else { return }
            if j.tasks.isEmpty {
                if let p = j.problem { self.finish(ok: false, text: p) }
                return
            }
            guard j.tasks.values.allSatisfy({ ["done", "stopped"].contains($0.state) }),
                  ["Listening", "Paused"].contains(self.label) else { return }
            let ok = j.tasks.values.allSatisfy { $0.state == "done" }
            let last = j.order.last.flatMap { j.tasks[$0] }
            if ok, j.teach != nil { return self.finish(ok: true, text: j.said ?? "", to: j.order.compactMap { j.tasks[$0]?.lesson }.last) }
            self.finish(ok: ok, stopped: !ok && j.problem == nil, text: ok ? Self.result(last?.notes?.last, j.said) : j.problem ?? "",
                        asks: ok && last?.asks == true)
        }
        settle = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: w)
    }

    private func stop() {
        // Job or not: the brain can still act after the job here has ended.
        session?.userStop()  // comes back as `userStopped`
        stopped()
    }

    private func hush() {
        ear.cancel()
        (early, begun) = ("", "")
    }

    private func stopped() {
        hush()
        finish(ok: false, stopped: true)
        endLesson()  // also between two turns
    }

    /// `to`: where a lesson goes from here; nil stays on its step.
    private func finish(ok: Bool, stopped: Bool = false, text: String = "", asks: Bool = false, to: String? = nil) {
        guard let j = job else { return }
        job = nil
        settle?.cancel()
        onReady = []
        pause?.invalidate()
        // The next `talk` comes soon, and they may speak before it.
        silence?.invalidate()
        silence = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in self?.hush() }
        past.formUnion(j.order)
        if asks, overlay?.model.bubble?.text != text { overlay?.model.say(text) }  // what they are asked always shows
        let to = to.flatMap { ["next", "back", "show", "end"].contains($0) ? $0 : nil }
        taught(j, to, stopped)
        overlay?.model.leave()
        j.asks.forEach { session?.answer($0, yes: false) }
        var line: [String: Any] = ["is": "done", "id": j.id, "ok": ok, "stopped": stopped, "text": Self.plain(text)]
        if asks { line["asks"] = true }
        if let why = j.teach?.why, why != .wait { line["why"] = why.rawValue }  // still waiting: no turn began
        line["lesson"] = to
        Lines.say(line)
        rest()
    }

    // MARK: a lesson

    /// A turn of it begins, or it waits for one.
    private func teach(_ t: Teach) {
        let here = lesson.map { ($0.title, $0.about, $0.steps, $0.at) == (t.title, t.about, t.steps, t.at) } ?? false
        lesson = t
        if t.why == .begin || !here {
            if !praised { wipe() }
            begun = ""  // the ear has it still, and says it whole
        }
        praised = false
    }

    private func saw(_ e: ObservedInput) {
        guard lesson != nil else { return }
        if e.kind == .keyDown, e.keyCode == Keys.escapeKeyCode { told = nil }  // it takes the words away
        hands.saw(e, at: ProcessInfo.processInfo.systemUptime)
        rested()
    }

    /// Looks by itself once the person did something and pauses, not while they speak.
    private func rested() {
        pause?.invalidate()
        guard let j = job, j.talking, j.teach != nil, !j.quiet,
              case let now = ProcessInfo.processInfo.systemUptime, let still = hands.left(at: now) else { return }
        let left = max(still, turned + Self.gap - now)
        wake()
        guard left <= 0, !ear.speaking else {
            pause = Timer.scheduledTimer(withTimeInterval: max(left, 0.1), repeats: false) { [weak self] _ in self?.rested() }
            return
        }
        job?.talking = false
        job?.teach?.why = .acted
        Lines.say(["is": "looking", "id": j.id])
        overlay?.model.set(state: .thinking)
        run("")
    }

    /// A turn is near: looks at the screen again, after a long wait, so it comes sooner.
    private func wake() {
        if !ready, onReady.isEmpty { open {} } else { idle?.invalidate() }
    }

    /// What a turn leaves on the screen.
    private func taught(_ j: Job, _ to: String?, _ stopped: Bool) {
        guard let l = lesson else { return }
        if let why = j.teach?.why, why != .wait { turned = ProcessInfo.processInfo.systemUptime }
        if stopped || to == "end" || to == "next" && l.at + 1 == l.steps.count {
            endLesson(saying: stopped ? nil : j.said)
        } else if to == "next" {
            wipe(but: j.said)
        } else if j.teach != nil, let said = j.said { told = said }
    }

    /// The step is over, and with it what was said and marked for it. `said` is no instruction: it goes as any answer does.
    private func wipe(but said: String? = nil) {
        (told, praised) = (nil, said != nil)
        overlay?.drawing.store.clear(byUser: false)
        overlay?.model.unpoint()
        if said == nil { overlay?.model.bubble = nil } else { overlay?.model.bubble?.look = wordsLook }
    }

    private func endLesson(saying said: String? = nil) {
        guard lesson != nil else { return }
        lesson = nil
        pause?.invalidate()
        (hands, turned) = (Hands(), -.infinity)
        wipe(but: said)
        praised = false
        overlay?.model.stays = false
        if job == nil { overlay?.model.leave() }
        if session?.asleep == true { closeSession() } else if session == nil { dropOverlay() }
    }

    /// It stops looking at the screen soon after the last job. In a lesson only that: what was said in it is not forgotten.
    private func rest() {
        idle?.invalidate()
        idle = Timer.scheduledTimer(withTimeInterval: 20, repeats: false) { [weak self] _ in
            guard let self else { return }
            guard self.lesson != nil, let session = self.session else { return self.closeSession() }
            guard self.ready else { return self.rest() }
            self.ready = false
            session.sleep()
        }
    }

    /// What came of it. The brain's own note on how it checked is not for the person.
    static func result(_ note: String?, _ said: String?) -> String {
        if let note, !note.isEmpty, note != "done", !note.hasPrefix("instant"), !note.contains("step_done"), !note.contains("table_proof") { return note }
        return said ?? "Done"
    }

    /// Why a job did not end well, for the person.
    static func words(_ code: String, _ message: String) -> String {
        switch code {
        case "unverified": return "Not sure this worked. Have a look."
        case "timeout", "max_turns": return "This took too long, so it stopped."
        case "stopped": return "Not done."
        case "stuck": return "It got stuck and stopped."
        case "instant": return message.prefix(1).uppercased() + message.dropFirst()
        default:
            if message.contains("HTTP 402") { return "No credits left." }
            return "Something went wrong. Try again."
        }
    }

    static func plain(_ text: String) -> String { text.replacingOccurrences(of: "Freefall", with: "Mates") }

    // MARK: permissions

    private func look() {
        // Often while something is missing, else now and then: a switch can be turned off again.
        guard !looking, allowed != .all || looked.timeIntervalSinceNow < -6 else { return }
        looking = true
        looked = Date()
        Allowed.fresh { [weak self] a in
            guard let self else { return }
            self.looking = false
            guard let a else { return }
            let here = Allowed.now
            self.note(Allowed(screen: here.screen && a.screen, accessibility: a.accessibility, microphone: a.microphone,
                              input: here.input && a.input))
            // macOS gives these two only to a program started after the switch was turned on.
            if self.job == nil, (a.screen && !here.screen) || (a.input && !here.input) { self.over() }
        }
    }

    private func over() {
        closeSession()
        brain?.stop()
        Lines.handBack()
        Itself.over(["MATES_MAC_AGAIN": "1"], handing: setup)
    }

    private func note(_ a: Allowed) {
        guard a != allowed else { return }
        if a.microphone, !allowed.microphone { ear.prepare(microphone: !pretends) }
        allowed = a
        Lines.say(a.line)
    }

    func quit() {
        ear.cancel()
        closeSession()
        brain?.stop()
        exit(0)
    }
}
