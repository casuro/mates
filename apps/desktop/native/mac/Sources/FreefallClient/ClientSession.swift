import AppKit
import Carbon
import Foundation
import FreefallCore

public struct SessionConfig {
    public var brainURL = URL(string: Freefall.defaultBrainURL)!
    /// Background (acting, pointer untouched) by default; Dry-run on request.
    public var mode: InputMode = .background
    public var driveConsent = false
    /// The owner token of the brain the app started (BrainProcess), proved
    /// (never sent) in session.create so that brain honors the user's Drive
    /// consent, confirmations and Live provider, and required back from it
    /// before anything else leaves the app. nil for any other brain: there
    /// the brain's own settings decide and this client can only be stricter.
    public var ownerToken: String?
    public var targetApp: String?
    /// `screen` (default): stream the whole display. `app`: Private mode.
    public var captureMode: CaptureMode = .defaultMode
    /// Ask before sending, deleting, paying or entering credentials. Off: ask
    /// only before quitting an app or closing a window or tab.
    public var confirmations = true
    /// How long the confirmation pill waits before answering no. The brain's
    /// countdown is a backstop (it keeps the request open longer); Settings
    /// picks this shorter one. 10 matches the old hard cap.
    public var confirmCountdown: Double = 10
    public var capture = CaptureOptions()
    /// Private mode with a target app: frames, element tables, AX answers and
    /// the reported frontmost app stay limited to that app.
    public var isPrivate: Bool { captureMode.guardsFrames(targetApp: targetApp) }
    public var captureEnabled = true
    /// Without an overlay (freefall-client), confirmations are answered by this policy.
    public var autoConfirm: Bool? = nil
    public var staleMs: Double = 1500
    /// The companion flies to each pointer or element action. It flies
    /// alongside the action: the action never waits for it to land.
    public var flyToTargets = true
    /// Stop a running command when the user touches the mouse or keyboard.
    /// nil = by mode: on for drive and dry-run, off for background (the user
    /// keeps working while Freefall acts inside another app; Esc twice still
    /// stops everything).
    public var interruptOnUserInput: Bool? = nil
    /// Guide never acts, so the user's own clicks (following the pointer)
    /// never stop it.
    public var interruptsOnInput: Bool { interruptOnUserInput ?? (mode != .background && mode != .guide) }
    /// How much pointer motion counts as a takeover (Settings > Safety).
    /// Applies in Drive and Dry-run; Background keeps Standard.
    public var pointerTolerance: PointerTolerance = .standard
    public var takeoverTolerance: PointerTolerance { pointerTolerance.effective(for: mode) }
    /// Live mode: play the agent's voice (brain -> client PCM). Off for freefall-client.
    public var speakLive = false
    /// This client streams the microphone (the app). The command-line client
    /// streams none, so its overlay never shows Listening: Live sees the
    /// screen there but hears nothing (public #1182).
    public var sendsMicrophone = true
    /// Spoken `say` lines (Settings > Voice). nil = silent (freefall-client default).
    public var speech: SpeechSettings?
    /// The OpenAI key for the optional cloud voice, read only when it is picked.
    public var speechKey: () -> String? = { nil }
    /// Push to talk's last speech path (OnDeviceSpeech.swift): nil = none
    /// (freefall-client). The app passes Apple's on-device recognizer.
    public var onDeviceSpeech: OnDeviceRecognizer?
    /// The language Apple's on-device speech listens for.
    public var speechLocale: Locale = .current
    /// Install the listen-only takeover tap. Drive always installs it; only
    /// the app's `--self-test` (a dry run) turns it off, so the test never
    /// asks for Input Monitoring.
    public var inputTap = true
    /// With capture off: send a plain gray frame twice a second instead of
    /// the screen. Only the app's `--self-test` uses it, with the scripted
    /// Demo model (which never looks at the frame), so the test proves the
    /// brain and the session without recording anything.
    public var blankFrames = false
    /// Mates' own test: every line only pretends, and no input tap is made.
    public var simulated = false
    /// Mates: a click or key by the person during a job makes it look again and go on, never end.
    public var looksAgain = false
    public init() {}
}

/// Where Guide showed something, in global points (for logs and tests).
public struct GuideMark: Equatable, Sendable {
    public var kind: String  // point | clear | a draw shape (box, circle, arrow, text...)
    public var point: CGPoint?
    public var rect: CGRect?
    public var label: String?
    public init(kind: String, point: CGPoint? = nil, rect: CGRect? = nil, label: String? = nil) {
        self.kind = kind
        self.point = point
        self.rect = rect
        self.label = label
    }
}

/// What the UI (or freefall-client) hears about. All callbacks run on the main queue.
public struct SessionEvents {
    public var log: (LogLine) -> Void = { _ in }
    /// Mates asks the person itself; `ClientSession.answer` carries the reply.
    public var ask: ((ConfirmRequest) -> Void)?
    /// Esc twice, or `userStop`.
    public var userStopped: () -> Void = {}
    /// The person's own input, whatever goes on: nothing we posted, and no click on the Wingmate bar.
    public var input: (ObservedInput) -> Void = { _ in }
    /// A line is about to run.
    public var working: (WireCommand) -> Void = { _ in }
    public var connected: (SessionCreated) -> Void = { _ in }
    public var disconnected: (String) -> Void = { _ in }
    public var label: (LabelUpdated) -> Void = { _ in }
    public var task: (TaskUpdated) -> Void = { _ in }
    /// What came of words sent by `sendMore`.
    public var during: (InputTextDuring) -> Void = { _ in }
    public var clock: (ClockReport) -> Void = { _ in }
    public var say: (String) -> Void = { _ in }
    public var error: (ErrorEvent) -> Void = { _ in }
    public var commandDone: (WireCommand, ExecOutcome) -> Void = { _, _ in }
    public var safety: (SafetyEvent, Bool) -> Void = { _, _ in }  // (event, finished)
    public var frame: (CapturedFrame) -> Void = { _ in }
    public var liveState: (LiveState) -> Void = { _ in }
    public var liveTranscript: (LiveTranscript) -> Void = { _ in }
    public var liveActivity: (LiveActivity) -> Void = { _ in }
    public var axQuery: (AXQuery, Int, Double) -> Void = { _, _, _ in }  // (query, elements, ms)
    /// A point or ink line was shown on the overlay.
    public var guide: (GuideMark) -> Void = { _ in }
    public init() {}
}

/// The client half of PROTOCOL.md: streams frames up, runs commands down,
/// acknowledges every line, NACKs on user input, releases held input on stop.
public final class ClientSession {
    public let config: SessionConfig
    /// Pill timeout, copied from `config` so Settings can change it on the
    /// session that is already open.
    public var confirmCountdown: Double
    /// Live voice playback, copied from `config` so turning spoken replies off
    /// in Settings silences the session that is already open.
    /// Always false while `Freefall.voiceOutput` is off: Live replies in text.
    public var speakLive: Bool {
        didSet {
            if !Freefall.voiceOutput { speakLive = false; return }  // never touches the lazy player
            if oldValue, !speakLive { voice?.flush() }
        }
    }
    public var events = SessionEvents()
    public let clock = SessionClock()
    public let executor: Executor
    public let connection: BrainConnection
    public let overlay: OverlayController?
    public private(set) var sessionID: String?
    public private(set) var busy = false
    public private(set) var stopped = false
    /// `close()` ran. Unlike `stopped`, which the user's Stop and Escape set
    /// too, it never clears.
    private(set) var closed = false
    private var planning = false
    private var takeoverPending = false
    private var planned = false
    var acceptsTakeover: Bool {
        config.interruptsOnInput && !teaching && !takeoverPending && !stopped &&
            (planning || busy || !executor.held.isEmpty)
    }
    var capturer: ScreenCapturer?
    var tap: UserInputTap?
    /// Replaced in tests, so no real input tap is needed.
    var makeTap: (SessionClock) -> UserInputTap = { UserInputTap(clock: $0) }
    /// Drive's ask for post-event and Input Monitoring access (prompts at
    /// most once each, and only when the preflight says no). Replaceable in tests.
    var requestPostAccess: () -> Bool = { CGEventPoster.ensurePostAccess() }
    var requestListenAccess: () -> Bool = { UserInputTap.ensureListenAccess() }
    var history: FrameHistory
    var frames: [UInt32: Mapping] = [:]
    var latest: Mapping?
    /// The display the picture shows, all of them with what is on each, and the one asked for (Following.swift).
    package internal(set) var shown: DisplayGeometry?
    package internal(set) var screens: [DisplayInfo] = []
    var looked: UInt32?
    var frontPlace: [UInt32] = []  // the window in front and its display
    // Replaceable in tests.
    package var displays: () -> [DisplayGeometry] = { Displays.all() }
    package var windowsOnScreen: () -> [Copies.Window] = { Copies.windows(onScreen: true) }
    package var pointerNow: () -> CGPoint = { Displays.pointer }
    /// Runs dry-run commands. Internal so tests can read what it recorded.
    let simulation = Executor(mode: .dryRun)
    /// Changes on every stop. A command checks it on the executor queue right
    /// before it runs, and `halt` changes it before it waits on that queue,
    /// so a command still queued when the user stops never posts input.
    private var generation: UUID {
        get { generationLock.withLock { _generation } }
        set { generationLock.withLock { _generation = newValue } }
    }
    private var _generation = UUID()
    private let generationLock = NSLock()

    func backend(for command: WireCommand) -> Executor? {
        guard !stopped else { return nil }
        if config.simulated { return simulation }
        if command.mode == InputMode.dryRun.rawValue { return simulation }
        guard command.mode == config.mode.rawValue,
              config.mode != .drive || config.driveConsent else { return nil }
        return executor
    }

    var queue: [WireCommand] = []
    var inFlight: WireCommand?
    /// Input this session started and has not finished: a command queued or
    /// running, or a key or mouse button still held. Stop clears all of it.
    public var inputUnfinished: Bool { inFlight != nil || !queue.isEmpty || !executor.held.isEmpty }
    let work = DispatchQueue(label: "freefall.exec")
    let axWork = DispatchQueue(label: "freefall.ax")
    /// The app an AX read looks at, and a target's process by name. Tests
    /// swap them to see which process would have been read.
    var appForAX: (String?, ProcessIdentity?) -> NSRunningApplication? = { AXSearch.app(target: $0, bound: $1) }
    var processByName: (String) -> pid_t? = { ScreenCapturer.targetProcess($0)?.processIdentifier }
    /// Private mode with no process bound yet (capture not started) or any
    /// more (it stopped): AX answers and state reports read no process at
    /// all, never the first one with the target's name (public #3209).
    var privateUnbound: Bool { config.isPrivate && capturer?.bound == nil }
    public private(set) var live: LiveState?
    /// Whether the app's microphone is capturing right now (push to talk
    /// held, or Live on). The app owns the microphone, so it answers; nil
    /// counts Live alone. Read on the main thread, where brain events land.
    public var microphoneOpen: (() -> Bool)?
    /// Live voice playback; nil, and never made, while `Freefall.voiceOutput` is off.
    lazy var voice: VoicePlayer? = Freefall.voiceOutput ? VoicePlayer() : nil
    var lastState: ClientState?
    var lastFocus: (role: String, title: String, context: String)?
    var lastFocusAfter: String?  // the last command run when `lastFocus` was read
    var lastFocusBundle: String?  // the bundle id of the app `lastFocus` was read in
    var lastRanCmd: String?  // cmd_id of the last command this client finished
    var lastFinishedAt: Double?  // session clock, when `lastRanCmd` finished
    /// The container (sheet, dialog, menu, popover, window) of each focus
    /// read, so Return and Space are refused when focus moved into a new one
    /// after the gate read it (`FocusGuard`). The reader is replaced in tests.
    var focusGuard = FocusGuard<AXContainer>()
    var readFocusContainer: (NSRunningApplication?) -> AXContainer? = { AXSearch.focusContainer(of: $0) }
    /// The focused pop-up button's container while keys go to its open menu
    /// (`FocusGuard.allows(opener:)`). Replaceable in tests.
    var readFocusOpener: (NSRunningApplication?) -> AXContainer? = { AXSearch.focusOpener(of: $0) }
    /// The open menu an item sits in, as a focus read's container would name
    /// it. Replaceable in tests.
    var menuOfItem: (AXNode) -> AXContainer? = { item in
        item.parent.flatMap { $0.role == "AXMenu" ? AXContainer($0.element) : nil }
    }
    /// A menu item's name now, as the stale check compares it. Replaceable in tests.
    var titleOfItem: (AXNode) -> String = { AXSearch.menuItemTitle($0) }
    /// The open menu read with each focus read (`AXSearch.menuSnapshot`).
    /// Replaceable in tests.
    var readMenuSnapshot: (NSRunningApplication?) -> MenuSnapshot? = { AXSearch.menuSnapshot(of: $0) }
    /// Recent open-menu reads, newest last, at most `menuSnapshotsKept`.
    var menuSnapshots: [(t: Double, snapshot: MenuSnapshot)] = []
    static let menuSnapshotsKept = 16
    /// The menu items each published element table listed, by the frame it
    /// was for: rects in that frame's pixels. At most `frameMenuItemsKept` frames.
    var frameMenuItems: [UInt32: [(rect: CGRect, title: String)]] = [:]
    static let frameMenuItemsKept = 8

    func recordMenu(_ m: MenuSnapshot, at t: Double) {
        menuSnapshots.append((t, m))
        if menuSnapshots.count > Self.menuSnapshotsKept { menuSnapshots.removeFirst(menuSnapshots.count - Self.menuSnapshotsKept) }
    }

    func recordFrameMenuItems(seq: UInt32, entries: [ElementEntry<AXNode>]) {
        let items = entries.filter { $0.info.role == "AXMenuItem" }.map {
            (rect: CGRect(x: $0.info.x, y: $0.info.y, width: $0.info.w, height: $0.info.h),
             title: ($0.info.title ?? "").isEmpty ? ($0.info.label ?? "") : ($0.info.title ?? ""))
        }
        frameMenuItems[seq] = items
        while frameMenuItems.count > Self.frameMenuItemsKept, let oldest = frameMenuItems.keys.min() { frameMenuItems[oldest] = nil }
    }

    /// The open-menu stale exemption's item check: the item under the point
    /// now has the name the item there had on the line's frame, by every
    /// record of that frame that knows one (the frame's element table, the
    /// last open-menu read at or before it). No record: not proven, so the
    /// click stays stale.
    static func menuItemUnchanged(now: String, atFrame: [String?]) -> Bool {
        let known = atFrame.compactMap { $0 }
        return !known.isEmpty && known.allSatisfy { $0 == now }
    }
    var seenCmds = SeenCommands()  // each cmd_id runs once per session
    var readingFocus = false
    var stateTimer: Timer?
    /// The brain answered session.created and, for the brain the app
    /// started, proved it holds the owner token. Until then nothing leaves
    /// this client but session.create, and nothing the brain sends runs.
    var brainVerified = false
    /// The owner proof the brain must send back (nil: no owner token, any brain).
    var expectedBrainProof: String?
    /// Events, frames, audio and state may go to the brain, and its events
    /// run. With an owner token only once the brain proved it; a brain the
    /// user chose (no token) as before, though capture still waits for
    /// session.created.
    var mayTalk: Bool { brainVerified || config.ownerToken == nil }

    /// Speaks `say` lines; nil = silent. Replaceable (tests use a fake).
    public var speaker: SpeechEngine?

    /// The password fields (frames only) of an app, or of the one whose window is at a point: no words are
    /// written over them. Tests replace it so they never read the real screen.
    public var passwordFields: (_ at: CGPoint, _ pid: pid_t?) -> [CGRect] = { p, pid in
        let me = getpid()
        let info = pid == nil ? CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] : nil
        let under = info?.first { w in
            guard w[kCGWindowLayer as String] as? Int == 0, w[kCGWindowOwnerPID as String] as? pid_t != me,
                  let b = w[kCGWindowBounds as String] as? NSDictionary else { return false }
            return CGRect(dictionaryRepresentation: b)?.contains(p) == true
        }
        return (pid ?? under?[kCGWindowOwnerPID as String] as? pid_t).map { SecureFields.rects(pid: $0) } ?? []
    }

    public init(config: SessionConfig, overlay: OverlayController? = nil) {
        self.config = config
        confirmCountdown = config.confirmCountdown
        speakLive = Freefall.voiceOutput && config.speakLive
        self.overlay = overlay
        executor = Executor(mode: config.mode, targetApp: config.targetApp, clock: clock)
        executor.restrictClicksToTarget = config.captureMode.restrictsClicks(targetApp: config.targetApp)
        simulation.targetApp = config.targetApp  // element commands check the target even in dry-run
        connection = BrainConnection(url: config.brainURL)
        history = FrameHistory(staleMs: config.staleMs)
        let browser: () -> URL? = { [weak self] in
            guard let self, let target = self.config.targetApp else { return nil }
            let bound = self.capturer?.bound
            guard !self.config.isPrivate || bound != nil,
                  let bundle = AXSearch.app(target: target, bound: bound)?.bundleURL?.standardizedFileURL else { return nil }
            // Only an app registered for both web schemes, never an arbitrary URL handler.
            for scheme in ["https", "http"] {
                guard let sample = URL(string: "\(scheme)://example.com"),
                      NSWorkspace.shared.urlsForApplications(toOpen: sample).contains(where: { $0.standardizedFileURL == bundle })
                else { return nil }
            }
            return bundle
        }
        executor.targetBrowser = browser
        // Private Drive types only while the app capture is bound to is in front.
        executor.boundTarget = { [weak self] in
            guard let self, self.config.isPrivate else { return nil }
            return self.capturer?.bound
        }
        simulation.targetBrowser = browser
        if Freefall.voiceOutput, let s = config.speech { setSpeech(s, key: config.speechKey) }
    }

    /// Swap the voice (Settings > Voice changed): stops the old one first.
    /// Makes no speaker, and reads no key, while `Freefall.voiceOutput` is off.
    public func setSpeech(_ settings: SpeechSettings?, key: () -> String?) {
        speaker?.stop()
        speaker = Freefall.voiceOutput ? settings.flatMap { Speech.make($0, openAIKey: key) } : nil
        if let cloud = speaker as? OpenAISpeech {
            cloud.onError = { [weak self] m in DispatchQueue.main.async { self?.events.log("\(m)") } }
        }
    }

    /// Silence now (talk shortcut, Esc). Queued lines are dropped too.
    public func stopSpeaking() { speaker?.stop() }

    /// One Esc: stop talking, wipe the bubble and the drawings (the brain hears it).
    /// Esc twice still stops everything.
    func escapePressed() {
        stopSpeaking()
        overlay?.model.clearInk()
        overlay?.drawing.store.clear(byUser: true)
        overlay?.model.hush()
    }

    /// What this client tells the brain it can do.
    var capabilities: [String] {
        var c = Freefall.capabilities.filter { $0 != "live" }  // no live voice in Mates
        if followsDisplays { c.append("displays") }
        if overlay != nil {
            c.append("say.stream")  // the bubble shows a say line's words as they stream
            c.append("draw")
            if config.captureMode == .screen, !config.isPrivate { c.append("draw.visible") }
        }
        return c
    }

    // MARK: - Lifecycle

    public func start() {
        KeyboardLayout.shared.warmUp()
        connection.onOpen = { [weak self] in self?.opened() }
        connection.onEvent = { [weak self] in self?.handle($0) }
        connection.onMedia = { [weak self] m in
            guard let self, self.mayTalk, m.kind == .voice, Freefall.voiceOutput, self.speakLive, !self.stopped else { return }
            self.voice?.play(m.payload)
        }
        connection.onClose = { [weak self] why in
            self?.events.disconnected(why)
            self?.close()
        }
        // Drive posts to the HID stream: ask macOS for it, or it is never granted.
        if config.mode == .drive, !config.simulated { _ = requestPostAccess() }
        // Connect only after the takeover tap is installed in drive mode.
        if config.inputTap || config.mode == .drive {
            let t = makeTap(clock)
            t.tolerance = config.takeoverTolerance
            t.agentBusy = { [weak self] in self?.acceptsTakeover ?? false }
            t.clicksOnly = config.looksAgain
            t.onDecision = { [weak self] d, input in
                DispatchQueue.main.async { self?.userInput(d, input) }
            }
            t.onInput = { [weak self] input in
                DispatchQueue.main.async {
                    guard let self, input.kind != .mouseDown || !self.onBar(input) else { return }
                    self.events.input(input)
                }
            }
            t.onEscape = { [weak self] in
                DispatchQueue.main.async { self?.escapePressed() }
            }
            if !config.simulated, !t.start() {
                if config.mode == .drive {
                    // So Freefall is listed under Input Monitoring to turn on.
                    _ = requestListenAccess()
                    events.disconnected(InputReadiness.driveNeedsInputMonitoring)
                    return
                }
                events.log("input tap unavailable; user takeover detection is off")
            }
            tap = t
        } else {
            events.log("input tap off for this session")
        }
        connection.connect()
        overlay?.model.onStop = { [weak self] in self?.userStop() }
        overlay?.model.onLog = { [weak self] line in self?.events.log(line) }
        overlay?.model.onConfirm = { [weak self] id, ok in
            self?.send(EventType.confirmReply, ConfirmReply(confirmID: id, approved: ok))
        }
        overlay?.drawing.store.onEvent = { [weak self] e in
            guard let self, !self.stopped else { return }
            self.send(EventType.drawEvent, e)
        }
        installCrashRelease()
    }

    public func close() {
        stopped = true
        closed = true
        connection.onEvent = nil
        connection.onOpen = nil
        connection.onClose = nil
        halt(nack: nil)
        (appObservers + screenObservers).forEach { NSWorkspace.shared.notificationCenter.removeObserver($0) }
        appObservers.removeAll()
        screenObservers.removeAll()
        lockObservers.forEach { DistributedNotificationCenter.default().removeObserver($0) }
        lockObservers.removeAll()
        capturing = true  // no more retries
        cancelCaptureRestart()
        capturer?.stop()
        // Electron apps and browsers asked for their accessibility tree go
        // back as they were: here, not on a capture restart inside the session.
        if capturer != nil { SecureFieldMask.restoreManualAccessibility() }
        tap?.stop()
        stateTimer?.invalidate()
        blankTimer?.invalidate()
        connection.close()
    }

    func opened() {
        let displays = displays().map(Displays.info)
        let create = SessionCreate(displays: displays, mode: config.mode, inputBackend: executor.inputBackend, targetApp: config.targetApp,
                                   capture: config.captureMode, confirmations: config.confirmations, capabilities: capabilities)
        var data = (try? JSONValue.from(create)) ?? [:]
        if case .object(var o) = data {
            o["drive_consent"] = .bool(config.driveConsent)
            if let token = config.ownerToken {
                // Prove the token without sending it, and ask the brain to prove it too.
                let nonce = BrainLaunch.newOwnerToken()
                o["owner_nonce"] = .string(nonce)
                o["owner_proof"] = .string(BrainLaunch.ownerProof(token: token, role: .app, nonce: nonce))
                expectedBrainProof = BrainLaunch.ownerProof(token: token, role: .brain, nonce: nonce)
            }
            data = .object(o)
        }
        connection.send(Envelope(type: EventType.sessionCreate, ts: clock.now(), data: data))
        events.log("connected to brain, mode \(public: config.mode.rawValue)")
        // A listener that never answers session.created gets nothing either;
        // the session ends instead of waiting forever.
        DispatchQueue.main.asyncAfter(deadline: .now() + createdTimeout) { [weak self] in
            guard let self, !self.brainVerified, !self.stopped else { return }
            self.events.log("no session.created in time; closing")
            self.events.disconnected(Self.noAnswer)
            self.close()
        }
    }

    /// How long the brain has to answer session.create.
    var createdTimeout: Double = 10
    public static let noAnswer = "The brain did not answer in time, so nothing was sent to it."

    /// session.created arrived. The brain the app started must prove it holds
    /// the owner token first; anything else listening on its port gets no
    /// frame, no state and no input.
    func created(_ c: SessionCreated) -> Bool {
        if let expected = expectedBrainProof {
            guard let proof = c.owner_proof, BrainLaunch.proofsMatch(proof, expected) else {
                events.log("brain did not prove it is the one this app started; closing")
                overlay?.model.showError("Another program answered as the brain")
                events.disconnected(Self.unverifiedBrain)
                close()
                return false
            }
        }
        brainVerified = true
        publishState(force: true)  // drawings can be older than the session: the first job hears of them
        looks()
        return true
    }

    private func looks() {
        if config.captureEnabled {
            startCapture()
        } else if config.blankFrames {
            startBlankFrames()
        }
        stateTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.publishState() }
    }

    /// Mates: a lesson waits for the person. Nothing of the screen is taken or sent until `wake`; the brain keeps what was said.
    public private(set) var asleep = false

    public func sleep() {
        guard brainVerified, !closed, !asleep else { return }
        asleep = true
        cancelCaptureRestart()
        capturer?.stop()
        capturing = true  // no more retries
        stateTimer?.invalidate()
        blankTimer?.invalidate()
        events.log("asleep: the screen is not looked at")
    }

    public func wake() {
        guard asleep, !closed else { return }
        asleep = false
        events.log("awake")
        looks()
    }

    public static let unverifiedBrain = "Another program is answering on the brain's port and could not prove it is the brain Freefall started. Nothing was sent to it."

    /// A capturer for this session. A restart (Private mode retry) continues
    /// the numbering: the brain refuses a frame whose seq is not above the
    /// last one it has.
    func newCapturer() -> ScreenCapturer {
        let c = ScreenCapturer(options: configCapture(), clock: clock) { [weak self] f in
            DispatchQueue.main.async {
                self?.noteScreenFrame()
                self?.sendFrame(f)
            }
        }
        c.seq = max(c.seq, lastFrameSeq)
        return c
    }

    func startCapture() {
        guard !sharingStoppedByUser else { return }  // the user stopped sharing: only a new session shares again
        publishState(force: true)  // the brain knows the display before its first frame
        let c = newCapturer()
        c.onLog = { [weak self] m in DispatchQueue.main.async { self?.events.log(m) } }
        c.onHold = { [weak self] why, since in
            DispatchQueue.main.async { self?.heldFrames(why, since: since) }
        }
        c.onError = { [weak self] e in
            DispatchQueue.main.async {
                self?.events.log("\(e)")
                if e.contains("target app exited") { self?.capturing = false }
                if e == ScreenCapturer.needsAccessibility {
                    self?.overlay?.model.showError("Allow Accessibility to share the screen")
                    self?.events.error(ErrorEvent(code: "accessibility", message: e))
                }
            }
        }
        c.onStop = { [weak self, weak c] error in
            DispatchQueue.main.async {
                guard let self, let c else { return }
                self.captureStopped(c, error: error)
            }
        }
        cancelCaptureRestart()  // this start replaces it (Private mode's own retry)
        capturer = c
        capturing = true
        Task {
            do { try await c.start() } catch {
                await MainActor.run {
                    self.captureStartFailed(c, error: error, permitted: ScreenCapturer.hasPermission)
                }
            }
        }
        watchTargetApp()
        watchScreens()
    }

    /// Restarts since the system stopped capture, until a frame gets through;
    /// sets the next one's delay.
    var captureRestarts = 0
    var captureRestart: DispatchWorkItem?
    /// The displays sleep: a capture cannot start until they wake.
    var screensAsleep = false
    var screenObservers: [NSObjectProtocol] = []
    var lockObservers: [NSObjectProtocol] = []

    /// One second after the first stop in a row, doubling up to 30 seconds.
    static func captureRestartDelay(after restarts: Int) -> TimeInterval {
        min(30, pow(2, Double(min(restarts, 5))))
    }

    /// The system stopped a running capture: its display went to sleep, was
    /// unplugged, or was replaced (a closed MacBook puts a stand-in display in
    /// place of a sleeping monitor). Without a restart the brain keeps the
    /// last frame for good and the model acts on a picture of the lock
    /// screen.
    ///
    /// The user stopping the share (the menu bar's screen sharing menu) is not
    /// a system stop: sharing ends for this session, with no restart, and
    /// sleep, lock or unlock do not start it again. Sharing again takes a
    /// reconnect.
    func captureStopped(_ source: ScreenCapturer, error: Error? = nil) {
        if let error, ScreenCapturer.stoppedByUser(error) {
            userStoppedSharing(source)
            return
        }
        guard restartsCapture(source), captureRestart == nil else { return }
        scheduleCaptureRestart(of: source, why: "capture: stopped by the system")
    }

    /// The user stopped this session's sharing. Never cleared: a new session
    /// shares again.
    private(set) var sharingStoppedByUser = false

    func userStoppedSharing(_ source: ScreenCapturer) {
        guard capturer === source, !closed, !sharingStoppedByUser else { return }
        sharingStoppedByUser = true
        cancelCaptureRestart()
        source.stop()
        events.log("capture: stopped by the user; not restarting")
        userStop()  // nothing runs on the last picture
        let message = "Screen capture stopped. Reconnect to share again."
        overlay?.model.showError(message)
        events.error(ErrorEvent(code: "capture_stopped", message: message))
    }

    /// A restart runs while the session is open and `source` is still its
    /// capture. The user's Stop pauses input, not capture: a restart goes
    /// ahead during it, so the user resumes onto the current screen. A
    /// capture that stopped itself (Private mode's shared app exited) stays
    /// stopped, even when a restart was already waiting.
    func restartsCapture(_ source: ScreenCapturer) -> Bool {
        !closed && !sharingStoppedByUser && capturer === source && !source.stopped
    }

    func cancelCaptureRestart() {
        captureRestart?.cancel()
        captureRestart = nil
    }

    /// A frame got through: the last interruption is over, and the next one
    /// starts from the shortest wait and may report its failure again. Not
    /// while a restart waits: that frame is the stopped stream's last one,
    /// and forgetting the stop would make a failed restart give up.
    func captureRecovered() {
        guard captureRestart == nil else { return }
        captureRestarts = 0
        lastCaptureFailure = nil
    }

    /// Start capture again once the display system has settled, on the display
    /// the user is on then. Each try in a row waits longer, unless `delay`
    /// says otherwise; a newer schedule replaces a waiting one.
    func scheduleCaptureRestart(of source: ScreenCapturer, after delay: TimeInterval? = nil, why: LogLine) {
        guard !closed, !sharingStoppedByUser else { return }
        cancelCaptureRestart()
        let wait = delay ?? Self.captureRestartDelay(after: captureRestarts)
        captureRestarts += 1
        events.log("\(why); restarting in \(public: Int(wait)) s")
        let work = DispatchWorkItem { [weak self, weak source] in
            guard let self else { return }
            self.captureRestart = nil
            guard let source, self.connection.isOpen, self.restartsCapture(source) else { return }
            source.stop()
            self.startCapture()
        }
        captureRestart = work
        DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: work)
    }

    /// A restart while the displays sleep fails (there is nothing to capture),
    /// and the system stops no stream when they wake. So: know when they
    /// sleep, and restart as soon as they wake.
    func watchScreens() {
        guard screenObservers.isEmpty else { return }
        let ws = NSWorkspace.shared.notificationCenter
        screenObservers = [
            ws.addObserver(forName: NSWorkspace.screensDidSleepNotification, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.async { self?.screensAsleep = true }
            },
            ws.addObserver(forName: NSWorkspace.screensDidWakeNotification, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.async { self?.screensWoke() }
            },
        ]
        // Locking the Mac can stop capture without the displays sleeping
        // (#2351). Unlocking counts as a wake, so the picture is fresh within
        // a second instead of after the next wait (up to 30 s).
        let dc = DistributedNotificationCenter.default()
        lockObservers = [
            dc.addObserver(forName: Self.screenLocked, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.async { self?.screensAsleep = true }
            },
            dc.addObserver(forName: Self.screenUnlocked, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.async { self?.screensWoke(why: "capture: the screen was unlocked") }
            },
        ]
    }

    static let screenLocked = Notification.Name("com.apple.screenIsLocked")
    static let screenUnlocked = Notification.Name("com.apple.screenIsUnlocked")

    /// The displays woke: a capture the system stopped, waiting or failed,
    /// starts again after a second, not after its next wait.
    func screensWoke(why: LogLine = "capture: the displays woke") {
        screensAsleep = false
        guard !sharingStoppedByUser, captureRestarts > 0, captureRestart != nil || !capturing, let c = capturer else { return }
        scheduleCaptureRestart(of: c, after: 1, why: why)
    }

    private var lastCaptureFailure: String?

    /// The socket can be healthy even when capture never produced a frame.
    /// Keep system error text and private app names out of the overlay.
    func captureStartFailed(_ source: ScreenCapturer, error: Error, permitted: Bool) {
        guard capturer === source, !source.stopped else { return }
        capturing = false
        let cause = error as NSError
        let message: String
        if !permitted {
            message = "Check Screen Recording permission"
        } else if cause.domain == "Freefall", cause.code == 2 {
            message = source.options.targetApp == nil ? "Choose an app to share" : "Show the shared app's window"
        } else {
            message = "Screen capture failed. Try reconnecting."
        }
        events.log("capture failed: \(public: cause.domain) (\(public: cause.code))")
        if captureRestarts > 0, permitted, !closed, !sharingStoppedByUser {
            // Restarting after a system stop: the display may sleep or not be
            // back yet. Try again instead of reporting what the user cannot
            // fix, and report only after about a minute of tries.
            if screensAsleep {
                events.log("capture: waiting for the displays to wake")
                return
            }
            scheduleCaptureRestart(of: source, why: "capture: restart failed")
            guard captureRestarts > 6 else { return }
        }
        // Launching any app can trigger a retry in Private mode.
        guard lastCaptureFailure != message else { return }
        lastCaptureFailure = message
        overlay?.model.showError(message)
        events.error(ErrorEvent(code: "capture_start", message: message))
    }

    /// False when target-app capture refused (app not on screen yet) or the
    /// bound process exited.
    var capturing = false
    var appObservers: [NSObjectProtocol] = []

    /// Private mode: when the target app launches (or relaunches) after the
    /// session started, or the user switches Space, try capture again. Each
    /// start() binds to the new process instance (pid + start time) from scratch.
    func watchTargetApp() {
        guard config.isPrivate, appObservers.isEmpty else { return }
        let ws = NSWorkspace.shared.notificationCenter
        let retry: (Notification) -> Void = { [weak self] _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                guard let self, self.connection.isOpen, !self.capturing, !self.sharingStoppedByUser else { return }
                self.capturer?.stop()
                self.events.log("capture: retrying target app")
                self.startCapture()
            }
        }
        appObservers = [
            ws.addObserver(forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main, using: retry),
            ws.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main, using: retry),
        ]
    }

    func configCapture() -> CaptureOptions {
        var o = config.capture
        if o.targetApp == nil { o.targetApp = config.targetApp }
        o.mode = config.captureMode
        if let shown { o.displayID = shown.id }
        return o
    }

    // MARK: - Outgoing

    func send<T: Encodable>(_ type: String, _ payload: T) {
        guard mayTalk, let data = try? JSONValue.from(payload) else { return }
        connection.send(Envelope(type: type, session: sessionID, ts: clock.now(), data: data))
    }

    public func resumeInput() {
        stopped = false
        tap?.resetKillSwitch()
        follow(anew: true)
        publishState(force: true)
    }

    /// Autopilot: asking for leave is not shown, it goes on without. A real question is.
    private var asksNothing = false
    /// Since the last request, which was a turn of a lesson: nothing acts, and the person's own input is what it waits for.
    private var teaching = false
    private var onFrame: (() -> Void)?  // the next picture is out

    /// `replay: true` (History's replay) asks the brain to start it as a
    /// model task: the title may be model text, so it is never remembered.
    /// `teach`: a turn of a lesson. What it says and marks takes the place of what the one before did, not sooner.
    public func sendText(_ text: String, replay: Bool = false, autopilot: Bool? = nil, teach: Teach? = nil) {
        teaching = teach != nil
        let was = shown
        resumeInput()
        asksNothing = autopilot == true
        if teach == nil { overlay?.model.bubble = nil }  // the answer to the request before
        let request = InputTextAppend(text: text, replay: replay ? true : nil, autopilot: autopilot, teach: teach)
        guard teach != nil, shown != was else { return send(EventType.inputTextAppend, request) }
        // The picture goes to another display: a turn of a lesson has one reply, which would mark the old one.
        let ticket = generation
        onFrame = { [weak self] in
            guard let self, self.onFrame != nil, self.generation == ticket else { return }
            self.onFrame = nil
            self.send(EventType.inputTextAppend, request)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            if self?.generation == ticket { self?.onFrame?() }
        }
    }

    /// Mates: words heard while a task runs.
    public func sendMore(_ text: String, autopilot: Bool) {
        send(EventType.inputTextAppend, InputTextAppend(text: text, autopilot: autopilot, during: true))
    }

    public func sendAudio(_ chunk: Data, seq: UInt32) {
        guard mayTalk else { return }
        talk.keep(chunk)
        connection.send(media: MediaFrame(kind: .pcm16, ts: clock.now(), seq: seq, payload: chunk))
    }

    /// This push to talk's audio, kept on this Mac only for the on-device
    /// fallback; replaced by the next push to talk. The microphone's thread
    /// appends while the main thread starts, ends and takes it: one lock.
    final class TalkAudio: @unchecked Sendable {
        private let lock = NSLock()
        private var pcm = Data()
        private var keeping = false

        func begin(keeping on: Bool) { lock.withLock { pcm = Data(); keeping = on } }
        func end() { lock.withLock { keeping = false } }
        func keep(_ chunk: Data) {
            lock.withLock {
                if keeping, pcm.count + chunk.count <= SpeechFallback.maxBytes { pcm.append(chunk) }
            }
        }
        /// The recording, emptied: used once.
        func take() -> Data { lock.withLock { defer { pcm = Data() }; return pcm } }
        var copy: Data { lock.withLock { pcm } }
    }

    let talk = TalkAudio()
    /// The kept recording (tests).
    var talkPCM: Data { talk.copy }
    var saidOnDeviceNotice = false

    /// The brain could not transcribe this recording (`speech_fallback`):
    /// Apple's on-device speech tries the copy kept on this Mac. The text goes
    /// to the brain like a typed request; when nothing on this Mac can
    /// transcribe it, the brain's message (which says what to set up) shows.
    func transcribeOnDevice(_ pcm: Data, after e: ErrorEvent) async {
        let recognizer = config.onDeviceSpeech
        let locale = config.speechLocale
        let choice = await SpeechFallback.choose(brainAsked: e.speech_fallback == true, recognizer: recognizer,
                                                 locale: locale, hasAudio: !pcm.isEmpty)
        var text: String?
        if choice == .appleOnDevice, let recognizer {
            text = try? await recognizer.transcribe(pcm, locale: locale)
        }
        let heard = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        await MainActor.run { self.finishOnDevice(heard, after: e) }
    }

    func finishOnDevice(_ text: String, after e: ErrorEvent) {
        guard !text.isEmpty else {
            overlay?.model.showError(CompanionNotice.error(code: e.code, message: e.message).short)
            events.error(e)
            return
        }
        events.log("push to talk: transcribed with Apple's on-device speech (\(e.message))")
        if saidOnDeviceNotice {
            overlay?.model.transcript(text)
        } else {
            saidOnDeviceNotice = true
            overlay?.model.say(SpeechFallback.notice)
        }
        resumeInput()
        send(EventType.inputTextAppend, InputTextAppend(text: text, spoken: true))
    }

    /// Push to talk pressed (not Live, which streams continuously).
    public func beginTalk() {
        talk.begin(keeping: config.onDeviceSpeech != nil)
    }

    /// Push to talk released. Carries the pointer at that moment, so a spoken
    /// "click" (an instant command) lands where the user points. Typed text
    /// carries none: the pointer is then on the popover, not on the app.
    public func endAudio() {
        talk.end()
        let p = Displays.pointer
        send(EventType.inputAudioEnd, ["pointer": ClientState.Point(x: Double(p.x).rounded(), y: Double(p.y).rounded())])
    }

    public func taskAction(_ type: String, id: String) { send(type, ["task_id": id]) }

    /// Planner context from the local memory ("" clears it on the brain).
    public func setMemory(_ text: String) {
        send(EventType.memorySet, ["text": text.prefixScalars(WireLimits.memoryChars)])  // the brain refuses longer
    }

    /// Ask the brain to type `text` into the focused field. It runs as a
    /// `type` command through the safety gate in the session's mode, and
    /// comes back down as a normal command. False when there is nothing to type.
    @discardableResult
    public func insertAnswer(_ text: String) -> Bool {
        guard let t = AnswerText.forInsert(text) else { return false }
        resumeInput()
        insertPending = true
        send(EventType.answerInsert, ["text": t])
        return true
    }

    /// Set while an Insert waits for its `type` line (the brain refuses an
    /// Insert while anything else runs, so the next `type` is the Insert's).
    var insertPending = false

    /// Tests replace this; the app asks macOS which app is frontmost.
    var targetFrontmostCheck: (() -> Bool)?

    func targetFrontmost() -> Bool {
        if let check = targetFrontmostCheck { return check() }
        guard let t = config.targetApp, let pid = Apps.find(t)?.processIdentifier else { return false }
        return Apps.frontmost?.processIdentifier == pid
    }

    /// Private mode: Insert types only into the shared app. Background mode
    /// already types into that app's process alone; Drive types into the
    /// frontmost app, so there the shared app must be frontmost. Nil = allowed.
    static func insertRefusal(mode: InputMode, targetApp: String?, targetFrontmost: Bool) -> String? {
        guard let app = targetApp, !app.isEmpty, mode == .drive, !targetFrontmost else { return nil }
        return "off_target_app: Private mode inserts only into \(app); switch to it and try again"
    }

    /// Start the always-on live session (voice + screen). Audio then goes to
    /// the live model continuously via `sendAudio`; no `endAudio` needed.
    public func startLive(provider: String? = nil) {
        stopped = false
        tap?.resetKillSwitch()
        send(EventType.liveStart, LiveStart(provider: provider, speak: speakLive))
    }

    public func stopLive() {
        send(EventType.liveStop, [String: String]())
        voice?.flush()
    }

    func answerAX(_ q: AXQuery) {
        // A session with a target app answers about that target only (in
        // Private mode, the process the capture is bound to); the query's own
        // `app` is ignored.
        let target = config.targetApp ?? q.app
        let bound = config.isPrivate ? capturer?.bound : nil
        let mapping = latest
        if privateUnbound {
            // Answered empty now, so the brain is not left waiting for it.
            send(EventType.axResult, AXResult(queryID: q.query_id, app: nil, elements: [], windows: [],
                                              frame: mapping.map { [$0.shotW, $0.shotH] }))
            events.axQuery(q, 0, 0)
            return
        }
        let t0 = Date()
        let read = appForAX
        axWork.async { [weak self] in
            let app = read(target, bound)
            // windows_only: the replan check wants window rects now, not the element walk.
            let (name, els) = q.windows_only == true ? (OwnWindows.name(app), []) : AXSearch.elements(of: app, mapping: mapping)
            let wins = AXSearch.windowRects(of: app, mapping: mapping)
            let covers = AXSearch.coverRects(of: app, mapping: mapping)
            DispatchQueue.main.async {
                guard let self else { return }
                self.send(EventType.axResult, AXResult(queryID: q.query_id, app: name, elements: els, windows: wins,
                                                          frame: mapping.map { [$0.shotW, $0.shotH] }, covers: covers))
                self.events.axQuery(q, els.count, Date().timeIntervalSince(t0) * 1000)
            }
        }
    }

    var blankTimer: Timer?
    /// The test's video: every gray frame differs from the one before.
    var blankVideo = false

    /// Gray frames shaped like the main display (no pixels from the screen).
    /// With no active display (screen locked and asleep, or a headless
    /// machine) they take a fixed 1440 x 900 point shape instead.
    func startBlankFrames() {
        publishState(force: true)
        var seq = lastFrameSeq
        let tick = { [weak self] in
            guard let self, !self.stopped, let display = self.shown ?? self.displays().first else { return }
            let map = Displays.mapping(for: display)
            seq &+= 1
            guard let jpeg = Self.grayJPEG(width: map.shotW, height: map.shotH, gray: self.blankVideo && seq % 2 == 0 ? 0.4 : 0.85) else { return }
            self.sendFrame(CapturedFrame(jpeg: jpeg, seq: seq, ts: self.clock.now(), width: map.shotW, height: map.shotH,
                                         display: display))
        }
        tick()
        blankTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in tick() }
    }

    static func grayJPEG(width: Int, height: Int, gray: CGFloat) -> Data? {
        guard width > 0, height > 0,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        ctx.setFillColor(CGColor(gray: gray, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let img = ctx.makeImage() else { return nil }
        return NSBitmapImageRep(cgImage: img).representation(using: .jpeg, properties: [.compressionFactor: 0.7])
    }

    func sendFrame(_ f: CapturedFrame) {
        guard connection.isOpen, mayTalk, !asleep, shown == nil || f.display == shown else { return }
        captureRecovered()
        lastFrameSeq = max(lastFrameSeq, f.seq)
        // A frame goes out: whatever held frames before (even a capture that
        // was restarted while holding) is over.
        if framesHeld != nil { heldFrames(nil, since: 0) }
        connection.send(media: MediaFrame(kind: .jpeg, ts: f.ts, seq: f.seq, payload: f.jpeg))
        send(EventType.mediaFrameMeta, f.meta)
        history.record(seq: f.seq, ts: f.ts, changedRect: f.changedRect, changedRects: f.changedRects)
        frames[f.seq] = f.mapping
        if frames.count > 64, let oldest = frames.keys.min() { frames[oldest] = nil }
        latest = f.mapping
        events.frame(f)
        refreshElements(seq: f.seq, mapping: f.mapping)
        onFrame?()
    }

    // MARK: element tables (ax.elements)

    var tables = ElementTableStore<AXNode>()
    var lastTable: (id: String, entries: [ElementEntry<AXNode>], size: [Int], app: String?, covered: [Int]?)?
    var readingElements = false
    var firstTable: pid_t?
    var pendingElements: (seq: UInt32, mapping: Mapping)?
    public private(set) var elementReads: [Double] = []  // ms per table read, for logs and benches

    /// Tables come with the whole screen shared and no target app too: the
    /// table of the one app commands go to (Executor.elementApp), named in
    /// `app`. Private mode always has a target app, so it never gets here.
    var screenTables: Bool { config.targetApp == nil && config.captureMode == .screen && !config.isPrivate }
    /// The app a whole-screen table is read from. Replaceable in tests.
    lazy var screenTableApp: () -> NSRunningApplication? = { [unowned self] in
        self.executor.elementApp().flatMap { NSRunningApplication(processIdentifier: $0) }
    }
    /// Every table as it is about to go out (tests).
    var tablePublished: ([AXElementInfo], String?, [Int]?) -> Void = { _, _, _ in }
    /// The user accepted the disclosure that names covered-window text (its
    /// current scope). Until then even the task's target app lists only what
    /// is in view, as before. The app sets it from its consent.
    public var coveredTextAllowed: () -> Bool = { true }
    /// The reads behind a table, off the main thread. Replaceable in tests.
    var readTable: (NSRunningApplication?, Mapping, ((ElementSnapshot, AXElementInfo) -> Bool)?)
        -> (entries: [ElementEntry<AXNode>], truncated: Bool) = { app, mapping, keep in
            ElementReader.table(of: app, mapping: mapping, keep: keep)
        }
    /// Windows on screen now that can cover an element (normal ones and those
    /// above, such as a system prompt), front to back, Freefall's own left
    /// out (read off the main thread). Replaceable in tests.
    var screenWindows: () -> [ScreenTableFilter.Window] = {
        Apps.coveringWindows(excluding: [ProcessInfo.processInfo.processIdentifier])
    }

    /// The app a whole-screen table may list: none for a password manager
    /// while "Hide password managers" is on (its windows are blacked out of
    /// the frames, so its text never goes out in a table either), none for
    /// System Settings with its Passwords pane open, and none for the app in
    /// front while Secure Input is on (PasswordManagers.hidesTable).
    func screenTableSource() -> NSRunningApplication? {
        screenTableApp().flatMap { sourceHidden($0) ? nil : $0 }
    }

    /// `screenTableSource`'s check, as a value safe to run off the main thread.
    var sourceHidden: (NSRunningApplication) -> Bool {
        let hidePM = config.capture.hidePasswordManagers, showing = tableSourceShowing, bundle = tableSourceBundle
        return { app in
            PasswordManagers.hidesTable(bundleID: bundle(app), appName: app.localizedName,
                                        hidePasswordManagers: hidePM, showing: showing(app))
        }
    }

    /// The source app's bundle id. Replaceable in tests.
    var tableSourceBundle: (NSRunningApplication) -> String? = { $0.bundleIdentifier }

    /// What the source app shows now (window titles, its windows' top-level
    /// identifiers, Secure Input, in front). Replaceable in tests.
    var tableSourceShowing: (NSRunningApplication) -> PasswordManagers.Showing = { app in ClientSession.liveShowing(app) }

    static func liveShowing(_ app: NSRunningApplication) -> PasswordManagers.Showing {
        let pid = app.processIdentifier
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] ?? []
        let titles = info.filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }
            .compactMap { $0[kCGWindowName as String] as? String }
        var ids: [String] = []
        if app.bundleIdentifier == PasswordManagers.settingsBundle {
            // Pane identity: the identifiers of each window and two levels
            // under it, bounded (a pane's extension names itself there).
            let root = AXNode.application(pid: pid)
            AXUIElementSetMessagingTimeout(root.element, 0.1)
            var level = Array(root.allWindows.prefix(4))
            for _ in 0..<3 where !level.isEmpty && ids.count < 60 {
                ids += level.compactMap { $0.string("AXIdentifier") }.filter { !$0.isEmpty }
                level = Array(level.flatMap { $0.children.prefix(12) }.prefix(48))
            }
        }
        return PasswordManagers.Showing(windowTitles: titles, identifiers: ids, secureInput: IsSecureEventInputEnabled(),
                                        front: NSWorkspace.shared.frontmostApplication?.processIdentifier == pid)
    }

    // MARK: the task's target app (whole-screen tables)

    /// The active task, and its words when the user started it: an app they
    /// name is a target app of the task. A model-added task's title is model
    /// text, so it names none.
    var activeTaskID: String?
    var userTaskTitle: String?

    func noteTask(_ t: TaskUpdated) {
        switch t.state {
        case "active":
            if t.task_id != activeTaskID {
                activeTaskID = t.task_id
                executor.resetOpenedApps()
            }
            userTaskTitle = t.origin == "model" ? nil : t.title
        case "done", "stopped":
            guard t.task_id == activeTaskID else { return }
            activeTaskID = nil
            userTaskTitle = nil
            executor.resetOpenedApps()
        default:
            break
        }
    }

    /// The task's target app: the user named it in the task, or an `open`
    /// line opened it for this task. Only its covered elements are listed.
    static func isTaskTarget(appName: String?, bundlePath: String?, taskTitle: String?, opened: Set<String>) -> Bool {
        if let p = bundlePath, opened.contains(p) { return true }
        guard let name = appName, let title = taskTitle else { return false }
        func words(_ s: String) -> String {
            " " + s.lowercased().map { $0.isLetter || $0.isNumber ? $0 : " " }.split(separator: " ").joined(separator: " ") + " "
        }
        let n = words(name)
        return n != "  " && words(title).contains(n)
    }

    static func hidesTable(bundleID: String?, appName: String?, hidePasswordManagers: Bool,
                           showing: PasswordManagers.Showing = PasswordManagers.Showing()) -> Bool {
        PasswordManagers.hidesTable(bundleID: bundleID, appName: appName, hidePasswordManagers: hidePasswordManagers,
                                    showing: showing)
    }

    /// After each frame, read the element table for it and send it when it
    /// changed (else a short `unchanged` note, so the brain knows the table
    /// it has still holds for this frame). With a target app the table holds
    /// that app's elements and nothing else (in Private mode, of the process
    /// instance the capture is bound to). With the whole screen shared and
    /// none, the app commands go to (`screenTables`); with Freefall in front
    /// in Drive that is no app, and the table is empty. Password fields are
    /// listed by role and frame only in both (ElementReader). One read at a
    /// time; the newest frame waiting goes next.
    func refreshElements(seq: UInt32, mapping: Mapping) {
        guard config.targetApp != nil || screenTables, !stopped else { return }
        let bound = capturer?.bound
        if config.isPrivate && bound == nil { return }
        if readingElements {
            pendingElements = (seq, mapping)
            return
        }
        readingElements = true
        let target = config.targetApp
        let screenApp = target == nil ? screenTableApp() : nil
        let hides = sourceHidden  // read with the table, off the main thread (window list, AX)
        // Whole screen: the covered elements of the task's target app are
        // listed (marked), those of any other app are not read out at all.
        // Only once the user accepted the disclosure that names it (its scope).
        let taskTarget = coveredTextAllowed() && (screenApp.map {
            Self.isTaskTarget(appName: OwnWindows.name($0), bundlePath: $0.bundleURL?.path, taskTitle: userTaskTitle,
                              opened: executor.openedApps)
        } ?? false)
        let read = readTable
        let windows = screenWindows
        axWork.async { [weak self] in
            let t0 = Date()
            let app = target == nil ? screenApp.flatMap { hides($0) ? nil : $0 } : AXSearch.app(target: target, bound: bound)
            var keep: ((ElementSnapshot, AXElementInfo) -> Bool)?
            var isCovered: ((ElementSnapshot, AXElementInfo) -> Bool)?
            if target == nil, let pid = app?.processIdentifier {
                let list = windows()
                let covered = { (snap: ElementSnapshot, info: AXElementInfo) in
                    !ScreenTableFilter.uncovered(snap, layer: info.layer, pid: pid, windows: list)
                }
                if taskTarget { isCovered = covered } else { keep = { !covered($0, $1) } }
            }
            // Electron and Chromium list their controls only when asked.
            if let pid = app?.processIdentifier { SecureFieldMask.enableManualAccessibility(pid: pid) }
            let (entries, truncated) = read(app, mapping, keep)
            let first = app?.processIdentifier
            let coveredRows = isCovered.map { f in entries.filter { f($0.snapshot, $0.info) }.compactMap(\.info.n) }
            let name = target == nil ? OwnWindows.name(app).map { String($0.prefix(80)) } : nil
            let ms = Date().timeIntervalSince(t0) * 1000
            DispatchQueue.main.async {
                guard let self else { return }
                self.readingElements = false
                self.elementReads.append(ms)
                if self.elementReads.count > 200 { self.elementReads.removeFirst(100) }
                self.publishTable(seq: seq, mapping: mapping, entries: entries, truncated: truncated, app: name,
                                  covered: coveredRows.flatMap { $0.isEmpty ? nil : $0 })
                if self.firstTable != first {
                    // An app just in front, or just asked, is still building its list: read it again on a still screen.
                    self.firstTable = first
                    for wait in [0.4, 1.2] {
                        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
                            guard let self, self.firstTable == first, let map = self.frames[self.lastFrameSeq] else { return }
                            self.refreshElements(seq: self.lastFrameSeq, mapping: map)
                        }
                    }
                }
                if let next = self.pendingElements {
                    self.pendingElements = nil
                    self.refreshElements(seq: next.seq, mapping: next.mapping)
                }
            }
        }
    }

    func publishTable(seq: UInt32, mapping: Mapping, entries read: [ElementEntry<AXNode>], truncated: Bool, app: String? = nil,
                      covered: [Int]? = nil) {
        // Password fields carry no text at all, covered or in view, in a
        // target app's table or a whole-screen one (the reader lists them by
        // role and frame; this holds whatever a reader gives).
        let entries = read.map { e -> ElementEntry<AXNode> in
            var e = e
            if ElementContext.isSecure(role: e.info.role, subrole: e.snapshot.role) { e.info = ElementContext.textFree(e.info) }
            return e
        }
        tablePublished(entries.map(\.info), app, covered)
        guard connection.isOpen, shown == nil || mapping.display == shown else { return }
        // This read's own menu items, for the open-menu stale check, also
        // when the table goes out as unchanged.
        recordFrameMenuItems(seq: seq, entries: entries)
        let size = [mapping.shotW, mapping.shotH]
        if let last = lastTable, last.size == size, last.app == app, last.covered == covered,
           ElementOrdering.sameTable(last.entries, entries) {
            send(EventType.axElements, AXElements(table: last.id, frameSeq: seq, frame: size, elements: nil, unchanged: true))
            return
        }
        let id = tables.add(entries)
        lastTable = (id, entries, size, app, covered)
        let named = entries.filter { [$0.info.title, $0.info.label, $0.info.placeholder, $0.info.help, $0.info.value].contains { $0 != nil } }.count
        events.log("names on screen: \(public: app ?? "no app, in front is \(frontLog)") \(public: named) of \(public: entries.count)\(public: truncated ? ", cut" : ""), \(public: Int(elementReads.last ?? 0)) ms")
        send(EventType.axElements, AXElements(table: id, frameSeq: seq, frame: size, elements: entries.map(\.info),
                                              truncated: truncated ? true : nil, app: app, covered: covered))
    }

    /// The label the overlay shows for the brain's `label`. "Listening" is
    /// the brain's resting label: it sends it between tasks whether or not
    /// anything is heard. It shows only while this client's microphone is
    /// capturing, and as idle otherwise (public #1242). A client that
    /// streams no microphone never shows it (public #1182).
    static func shownLabel(_ label: String, microphoneOpen: Bool) -> String {
        !microphoneOpen && label == AgentLabel.listening.rawValue ? AgentLabel.idle.rawValue : label
    }

    /// This client's microphone is capturing now: the app's answer
    /// (`microphoneOpen`) when it gives one, else whether Live is on.
    var microphoneCapturing: Bool {
        microphoneOpen?() ?? (config.sendsMicrophone && live != nil)
    }

    /// The frontmost app name the brain may see (it goes into the planner's
    /// context): in Private mode only the target's own name, never another
    /// app's; on the whole screen, whichever app is in front.
    static func reportedFrontmost(name: String?, pid: pid_t?, hasTarget: Bool, targetPID: pid_t?) -> String? {
        guard hasTarget else { return name }
        guard let pid, let targetPID, pid == targetPID else { return nil }
        return name
    }

    /// The front app's bundle id for client.state, only while a key line
    /// would go to that same app (`keysPID`: `Executor.targetPID(at: nil)`).
    /// In Background mode keys go to the app last acted on, which need not be
    /// in front: a Return for a chat window behind must not borrow the
    /// exemption of the editor in front. Unknown or over 255 characters: nil.
    static func reportedBundle(_ bundle: String?, frontPID: pid_t?, keysPID: pid_t?) -> String? {
        guard let bundle, bundle.count <= 255, let frontPID, let keysPID, frontPID == keysPID else { return nil }
        return bundle
    }

    /// The bundle id of the app key lines go to (`keys_bundle`), for the
    /// brain to check that a focus report was read in that app. Over 255
    /// characters or unknown: nil, and the report counts as unknown focus.
    static func keysBundle(_ bundle: String?) -> String? {
        guard let bundle, !bundle.isEmpty, bundle.count <= 255 else { return nil }
        return bundle
    }

    /// Frames held for a while (SecureFieldMask): the brain pauses until they
    /// flow again, and the user sees why.
    var framesHeld: (why: SecureFieldMask.Hold, since: Double)?
    /// The last frame seq sent this session, across capture restarts.
    var lastFrameSeq: UInt32 = 0

    /// When ScreenCaptureKit last delivered a real frame (never the gray
    /// self-test frames). Proof that Screen Recording works even when
    /// `CGPreflightScreenCaptureAccess()` says it does not.
    public private(set) var lastScreenFrameAt: Date?

    /// Called on the main queue for every captured screen frame.
    public func noteScreenFrame(at date: Date = Date()) {
        lastScreenFrameAt = date
    }

    func heldFrames(_ why: SecureFieldMask.Hold?, since: Double) {
        framesHeld = why.map { ($0, since) }
        if let why {
            events.log("frames held for \(public: Int(clock.now() - since)) s: \(public: why.rawValue)")
            overlay?.model.showError(why.overlayText)
        } else {
            events.log("frames flow again")
        }
        lastState = nil  // report the change now
        publishState(force: true)
    }

    /// A client.state now, even if nothing changed, with focus read again in
    /// the app now in front: the app gave the keyboard back to that app
    /// before an ask, and the brain plans the ask's first line on this report.
    /// `then` runs on the main thread once it went out (the ask follows it).
    public func reportStateNow(then: @escaping () -> Void = {}) {
        guard mayTalk else { then(); return }
        if privateUnbound {
            lastFocus = nil  // no process to read focus from
            lastState = nil
            publishState(force: true)
            then()
            return
        }
        let trusted = AXPermission.trusted
        let app = appForAX(config.targetApp, capturer?.bound)
        let after = lastRanCmd
        let bundle = app?.bundleIdentifier
        let readContainer = readFocusContainer
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let f = trusted ? AXSearch.focus(of: app) : nil
            let container = trusted ? readContainer(app) : nil
            DispatchQueue.main.async {
                guard let self else { then(); return }
                if trusted {
                    self.lastFocus = f
                    self.lastFocusAfter = after
                    self.lastFocusBundle = bundle
                    self.focusGuard.record(container, at: self.clock.now())
                }
                self.lastState = nil
                self.publishState(force: true)
                then()
            }
        }
    }

    /// The app in front. Replaceable: the test's Mac has its own.
    var frontNow: () -> (name: String?, pid: pid_t?, bundle: String?) = {
        let a = Apps.frontmost
        return (OwnWindows.name(a), a?.processIdentifier, a?.bundleIdentifier)
    }

    func publishState(force: Bool = false) {
        guard mayTalk else { return }
        let moved = follow()
        let front = frontNow()
        let p = Displays.pointer
        guard !busy || force || moved else { return }
        let unbound = privateUnbound
        let byName = processByName
        let targetPID = unbound ? nil : config.targetApp.flatMap { t in capturer?.bound?.pid ?? byName(t) }
        let frontName = Self.reportedFrontmost(name: front.name, pid: front.pid,
                                               hasTarget: config.isPrivate, targetPID: targetPID)
        // What Space or Return would press, for the brain's safety gate: read
        // only from the app AX may read (the target, else the frontmost app),
        // off the main thread so an app that hangs cannot stall the client;
        // the next report carries it.
        // Each read carries the last command that had run when it started
        // (`after_cmd`): the brain discards a read that a later focus-moving
        // command may have made stale, however late the read arrives. It also
        // names the app it was read in (`bundle`): the report that first names
        // a new front app still carries this read of the app before.
        if unbound {
            lastFocus = nil  // the focus of a process no longer (or not yet) shared
        } else if AXPermission.trusted, !readingFocus {
            readingFocus = true
            let app = appForAX(config.targetApp, capturer?.bound)
            let after = lastRanCmd
            let bundle = app?.bundleIdentifier
            let readContainer = readFocusContainer
            let readMenu = readMenuSnapshot
            DispatchQueue.global(qos: .utility).async { [weak self] in
                let f = AXSearch.focus(of: app)
                let container = readContainer(app)
                let menu = readMenu(app)
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.lastFocus = f
                    self.lastFocusAfter = after
                    self.lastFocusBundle = bundle
                    let t = self.clock.now()
                    self.focusGuard.record(container, at: t)
                    if let menu { self.recordMenu(menu, at: t) }
                    self.readingFocus = false
                }
            }
        }
        let focus = lastFocus
        var s = ClientState(held: executor.held.names, frontmostApp: frontName, pointerX: p.x.rounded(), pointerY: p.y.rounded(),
                            axFocus: focus.map { ($0.role, $0.title) }, focusContext: focus?.context,
                            focusAfterCmd: lastFocusAfter, focusBundle: lastFocusBundle)
        // Its bundle id under the same rule, and only while keys go to it:
        // the safety gate lets Return in a text area run only in a short list
        // of editor apps it names.
        let keysPID = executor.targetPID(at: nil)
        s.frontmost_bundle = Self.reportedBundle(
            Self.reportedFrontmost(name: front.bundle, pid: front.pid,
                                   hasTarget: config.isPrivate, targetPID: targetPID),
            frontPID: front.pid, keysPID: keysPID)
        s.keys_bundle = Self.keysBundle(keysPID.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier })
        s.frames_held = framesHeld?.why.rawValue
        s.frames_held_since = framesHeld?.since
        if let shown { (s.shown, s.displays) = (shown.id, screens) }
        if let drawn = overlay?.drawing.store.names, !drawn.isEmpty { s.drawings = drawn }
        // Only on change, and the pointer only coarsely, to keep traffic low.
        var coarse = s
        coarse.pointer = .init(x: (p.x / 50).rounded() * 50, y: (p.y / 50).rounded() * 50)
        guard coarse != lastState else { return }
        lastState = coarse
        var data = (try? JSONValue.from(s)) ?? [:]
        if case .object(var o) = data {
            o["drive_consent"] = .bool(config.driveConsent)
            data = .object(o)
        }
        connection.send(Envelope(type: EventType.clientState, session: sessionID, ts: clock.now(), data: data))
    }

    // MARK: - Incoming

    package func handle(_ env: Envelope) {
        // Before the brain is verified only session.created counts: no
        // command, AX query or confirmation from it runs.
        guard mayTalk || env.type == EventType.sessionCreated else { return }
        switch env.type {
        case EventType.sessionCreated:
            guard !brainVerified else { return }  // one per session
            if let c = try? env.payload(SessionCreated.self), created(c) {
                sessionID = c.session
                seenCmds.reset()  // a new session numbers its commands from 1 again
                events.connected(c)
            }
        case EventType.labelUpdated:
            if let l = try? env.payload(LabelUpdated.self) {
                // The first response can take seconds. A confirmation
                // is waiting for the user to click or type.
                planning = l.label == "Thinking" || l.label == "Working" || l.label == Self.looksAgainLabel
                if l.label == "Thinking" { planned = true }
                if l.label == Self.looksAgainLabel { takeoverPending = false }
                if l.label == "Paused" || l.label == "Listening" {
                    takeoverPending = false
                    planned = false
                    halt(nack: nil)
                }
                // The brain's "Paused" answering the user's stop keeps "Stopped" on screen.
                if !(stopped && l.label == "Paused") {
                    overlay?.model.setLabel(Self.shownLabel(l.label, microphoneOpen: microphoneCapturing), detail: l.detail)
                }
                events.label(l)
            }
        case EventType.commands:
            if takeoverPending, !config.looksAgain { return }  // old commands may still be in flight
            if var c = try? env.payload(CommandsEvent.self) {
                if takeoverPending {
                    refuse(c.cmds.filter { !Self.onlyShows($0) })
                    c.cmds.removeAll { !Self.onlyShows($0) }
                }
                // A command delivered again never runs twice; the brain
                // already has (or will get) the first run's result.
                let fresh = c.cmds.filter { cmd in
                    if seenCmds.take(cmd.cmd_id) { return true }
                    events.log("cmd \(id: cmd.cmd_id): delivered again, not run")
                    return false
                }
                queue += fresh.map { var w = $0; if w.frame_seq == nil { w.frame_seq = c.frame_seq }; return w }
                pump()
            }
        case EventType.safetyStarted, EventType.safetyFinished:
            if let s = try? env.payload(SafetyEvent.self) {
                if env.type == EventType.safetyStarted { preview(s) }
                events.safety(s, env.type == EventType.safetyFinished)
                // Blocked, or allowed and then not sent after all (stale target,
                // repeat guard): no click comes, so the Drop goes back now.
                if s.outcome == "block" || s.withdrawn == true { overlay?.model.cancelPreview() }
                if s.outcome == "block" { overlay?.model.showError(s.reason ?? "Blocked for safety") }  // showError fits it in 40
            }
        case EventType.confirmRequest:
            guard !takeoverPending || config.looksAgain else { return }
            if let r = try? env.payload(ConfirmRequest.self) { confirm(r) }
        case EventType.inkDraw:
            if let i = try? env.payload(InkDraw.self) { ink(i) }
        case EventType.say:
            if let s = try? env.payload(SayEvent.self) { say(s.text) }
        case EventType.sayPartial:
            // Words of a say line still streaming: shown only, never spoken
            // or logged; the complete `say` does both, as before.
            if let p = try? env.payload(SayPartial.self) {
                guard !stopped else { return }
                if p.withdrawn == true { overlay?.model.withdrawPartialSay() } else { overlay?.model.sayPartial(p.text) }
            }
        case EventType.taskUpdated:
            if let t = try? env.payload(TaskUpdated.self) {
                if t.state == "done", overlay?.model.state != .error { overlay?.model.set(state: .done) }
                noteTask(t)
                events.task(t)
            }
        case EventType.inputTextDuring:
            if let d = try? env.payload(InputTextDuring.self) { events.during(d) }
        case EventType.axQuery:
            if let q = try? env.payload(AXQuery.self) { answerAX(q) }
        case EventType.liveState:
            if let l = try? env.payload(LiveState.self) {
                live = l.on ? l : nil
                if !l.on { voice?.flush() }
                overlay?.model.set(state: l.on && config.sendsMicrophone ? .listening : .idle)
                if let e = l.error { overlay?.model.showError(e) }
                events.liveState(l)
            }
        case EventType.liveTranscript:
            if let t = try? env.payload(LiveTranscript.self) {
                if t.role == "user" { overlay?.model.transcript(t.text) } else { overlay?.model.say(t.text) }
                events.liveTranscript(t)
            }
        case EventType.liveActivity:
            if let a = try? env.payload(LiveActivity.self) {
                if a.interrupted == true { voice?.flush() }
                if a.who == "user", a.active, !busy { overlay?.model.set(state: .listening) }
                events.liveActivity(a)
            }
        case EventType.clockReport:
            if let c = try? env.payload(ClockReport.self) { events.clock(c) }
        case EventType.error:
            if let e = try? env.payload(ErrorEvent.self) {
                if e.code == "audio", e.speech_fallback == true, config.onDeviceSpeech != nil {
                    let pcm = talk.take()
                    if !pcm.isEmpty {
                        Task { await self.transcribeOnDevice(pcm, after: e) }
                        return
                    }
                }
                if e.code == "insert" || e.code == "bad_event" { insertPending = false }  // that Insert will not come down
                // A plain line that fits; the app puts the whole reason in the answer card.
                overlay?.model.showError(CompanionNotice.error(code: e.code, message: e.message).short)
                events.error(e)
            }
        default:
            events.log("unhandled event \(env.type)")
        }
    }

    /// The gate is deciding a line that acts at a point: fly the Drop there
    /// now, so the user sees where it will act before the decision lands.
    /// Feedback only: nothing is posted until the line itself arrives, and
    /// the preview lands with no click ripple. A block, a declined or timed
    /// out confirmation, a withdrawn line or Stop takes it back
    /// (`BuddyModel.cancelPreview`).
    func preview(_ s: SafetyEvent) {
        guard !takeoverPending, !stopped, !teaching, config.flyToTargets, let o = overlay,
              let p = Self.previewPoint(s, mapping: s.frame_seq.flatMap { frames[$0] } ?? latest) else { return }
        o.model.preview(to: p)
    }

    /// The global point a `computer.safety.started` target names, or nil.
    static func previewPoint(_ s: SafetyEvent, mapping: Mapping?) -> CGPoint? {
        guard let t = s.target, let m = mapping, t.x.isFinite, t.y.isFinite else { return nil }
        let g = m.toGlobal(t.x, t.y)
        return CGPoint(x: g.x, y: g.y)
    }

    /// The pill waits the shorter of the brain's countdown and Settings.
    /// A missing or nonsense value falls back to the 10 s cap.
    static func confirmWait(requested: Double, limit: Double) -> Double {
        let cap = limit.isFinite && limit > 0 ? limit : 10
        let asked = requested.isFinite && requested > 0 ? requested : cap
        return min(asked, cap)
    }

    /// The person's answer to `events.ask`.
    public func answer(_ id: String, yes: Bool) {
        send(EventType.confirmReply, ConfirmReply(confirmID: id, approved: yes))
    }

    func confirm(_ r: ConfirmRequest) {
        if let ask = events.ask {
            ask(r)
            return
        }
        if let o = overlay {
            o.model.requestConfirm(id: r.confirm_id, summary: r.summary,
                                   countdown: Self.confirmWait(requested: r.countdown_s, limit: confirmCountdown))
        } else {
            let ok = config.autoConfirm ?? false
            events.log("confirmation \(public: ok ? "approved" : "denied") by --confirm policy")
            send(EventType.confirmReply, ConfirmReply(confirmID: r.confirm_id, approved: ok))
        }
    }

    func ink(_ i: InkDraw) {
        guard let o = overlay, let m = latest else { return }
        let x = i.params["x"]?.double ?? 0, y = i.params["y"]?.double ?? 0
        let w = i.params["w"]?.double ?? i.params["r"].map { ($0.double ?? 10) * 2 } ?? 40
        let h = i.params["h"]?.double ?? w
        let a = m.toGlobal(x, y), b = m.toGlobal(x + w, y + h)
        let color = Theme.Palette.canopy
        o.model.draw(.init(shape: i.shape, rect: CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y), color: color,
                           until: BuddyModel.now + Double(i.ttl_ms ?? 1200) / 1000, text: i.params["text"]?.string,
                           clip: inkClip(m)))
    }

    /// A `say` line: the bubble. Spoken too only with `Freefall.voiceOutput`
    /// on, and never while Live is talking itself.
    func say(_ text: String) {
        if stopped || asksNothing && Said.asksLeave(text) {
            overlay?.model.withdrawPartialSay()
        } else {
            overlay?.model.say(text)
        }
        if Freefall.voiceOutput, live == nil, !stopped { speaker?.speak(text) }
        events.say(text)
    }

    /// Where ink may land: the target app's windows (the process the capture
    /// is bound to), else the frame's area. Global points.
    func inkClip(_ m: Mapping?) -> [CGRect]? {
        if config.targetApp != nil {
            guard let pid = capturer?.bound?.pid else { return m.map { [Self.area($0)] } ?? [] }
            return ScreenCapturer.windowBounds(pid: pid).map { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h) }
        }
        return m.map { [Self.area($0)] }
    }

    static func area(_ m: Mapping) -> CGRect {
        CGRect(x: m.display.x, y: m.display.y, width: m.display.widthPt, height: m.display.heightPt)
    }

    /// Point and draw lines: what they show, in global points (pure, testable).
    /// `area`: the element's frame for `#N` lines; `bounds`: its display.
    static func mark(for c: Command, mapping m: Mapping?, area: CGRect? = nil, at center: CGPoint? = nil,
                     bounds: CGRect? = nil) -> GuideMark? {
        func g(_ x: Int, _ y: Int) -> CGPoint? { m.map { let p = $0.toGlobal(Double(x), Double(y)); return CGPoint(x: p.x, y: p.y) } }
        switch c {
        case .pointAt(let x, let y, let label):
            guard let p = g(x, y) else { return nil }
            return GuideMark(kind: "point", point: p, rect: CGRect(origin: p, size: .zero), label: label)
        case .pointElement(_, let label):
            guard let p = center else { return nil }
            return GuideMark(kind: "point", point: p, rect: area ?? CGRect(origin: p, size: .zero), label: label)
        case .draw(let d):
            guard let place = DrawGeometry.place(d, mapping: m, element: d.element != nil ? area : nil, bounds: bounds) else {
                return d.shape == .erase ? GuideMark(kind: d.shape.rawValue, label: d.id) : nil
            }
            let point = d.shape == .arrow || d.shape == .line ? place.points.last : place.anchor
            return GuideMark(kind: d.shape.rawValue, point: point, rect: place.rect, label: d.text)
        case .clearInk:
            return GuideMark(kind: "clear")
        default:
            return nil
        }
    }

    /// Show a point. The overlay flies, the real pointer never moves.
    /// Draw lines go through `runDraw`, which can refuse them.
    func show(_ c: Command, mapping: Mapping?, outcome out: ExecOutcome) {
        guard let mark = Self.mark(for: c, mapping: mapping, area: out.area, at: out.cursor) else { return }
        events.guide(mark)
        if mark.kind == "point", let p = mark.point { overlay?.model.point(to: p) }
    }

    /// `clear` and `erase`: an error when there is nothing to take away, so the model does not call it done.
    func takeAway(_ spec: DrawSpec?, mapping: Mapping?) -> ExecOutcome {
        guard let store = overlay?.drawing.store else { return ExecOutcome(ok: false, error: Self.nothingDrawn, via: "none") }
        var gone = false
        if let name = spec?.id {
            gone = store.erase(name: name)
        } else if let spec {
            gone = DrawGeometry.place(spec, mapping: mapping).map { store.erase(touching: $0.rect) } ?? false
        } else {
            gone = store.clear(byUser: false)
        }
        return gone ? ExecOutcome(ok: true, via: "overlay", postedAt: clock.now()) : ExecOutcome(ok: false, error: Self.nothingDrawn, via: "none")
    }

    static let nothingDrawn = "nothing_drawn: there is no such drawing on the screen"

    /// A draw line: place it, draw it at a hand's pace, and acknowledge it once it is all there, so the next
    /// line waits for the pen and `done` comes after the picture. A refusal is an ordinary error
    /// (draw_secure_field); the brain only tells the model, the run goes on.
    func runDraw(_ cmd: WireCommand, _ spec: DrawSpec, mapping: Mapping?, element: (node: AXNode, frame: CGRect)?, ticket: UUID) {
        func done(_ out: ExecOutcome) { if generation == ticket { finish(cmd, out) } }
        guard let o = overlay else { return done(ExecOutcome(ok: true, via: "overlay", postedAt: clock.now())) }
        if spec.shape == .erase { return done(takeAway(spec, mapping: mapping)) }
        let display = element.flatMap { e in OverlayGeometry.display(for: CGPoint(x: e.frame.midX, y: e.frame.midY), in: Displays.all()) } ?? mapping?.display
        guard let bounds = display.map(OverlayGeometry.frame(of:)),
              let place = TextInk.place(spec, mapping: mapping, element: element?.frame, in: bounds, scale: o.model.look.ink) else {
            return done(ExecOutcome(ok: false, error: "no_frame_mapping", via: "none"))
        }
        func draw() {
            var item = DrawItem(id: spec.id ?? o.drawing.store.board.freeName, spec: spec, place: place, start: BuddyModel.now, element: element?.frame)
            let way = item.way
            if Theme.Motion.reduce {
                item.drawTime = 0
            } else if !way.isEmpty {
                item.drawTime = DrawItem.time(spec, length: Polyline.length(way))
                item.start += o.model.trace(way, duration: item.drawTime)
            }
            o.drawing.store.add(item, element: element?.node)
            events.guide(GuideMark(kind: spec.shape.rawValue, point: way.last ?? place.anchor, rect: place.rect, label: spec.text))
            DispatchQueue.main.asyncAfter(deadline: .now() + item.start + item.drawTime - BuddyModel.now) { [weak self] in
                guard let self else { return }
                done(ExecOutcome(ok: true, via: "overlay", postedAt: self.clock.now(), cursor: place.anchor))
            }
        }
        // Lines go over anything. Words, tags and numbers never cover a password field.
        guard [.text, .label, .step].contains(spec.shape) else { return draw() }
        let pid = config.targetApp.flatMap { Apps.find($0)?.processIdentifier } ?? element?.node.pid
        let fields = passwordFields
        axWork.async { [weak self] in
            let covers = fields(CGPoint(x: place.rect.midX, y: place.rect.midY), pid).contains { $0.intersects(place.rect) }
            DispatchQueue.main.async {
                guard self?.generation == ticket else { return }
                if covers { done(ExecOutcome(ok: false, error: "draw_secure_field: no words over a password field", via: "none")) } else { draw() }
            }
        }
    }

    // MARK: - Commands

    /// Run queued commands one at a time; acknowledge each.
    func pump() {
        guard inFlight == nil, !queue.isEmpty else { return }
        let cmd = queue.removeFirst()
        inFlight = cmd
        busy = true
        ran = (clock.now(), frontLog)
        if !teaching { events.working(cmd) }
        // An Insert's `type` line, checked before any backend is picked.
        if insertPending, case .type? = CommandParser.parse(cmd.line)?.command {
            insertPending = false
            let mode = cmd.mode.flatMap(InputMode.init(rawValue:)) ?? config.mode
            if let refusal = Self.insertRefusal(mode: mode, targetApp: config.targetApp, targetFrontmost: targetFrontmost()) {
                finish(cmd, ExecOutcome(ok: false, error: refusal, via: "none"))
                return
            }
        }
        guard let backend = backend(for: cmd) else {
            finish(cmd, ExecOutcome(ok: false, error: "mode_unavailable", via: "none"))
            return
        }
        let ticket = generation
        let mapping = cmd.frame_seq.flatMap { frames[$0] } ?? latest
        let parsed = CommandParser.parse(cmd.line, width: mapping?.shotW, height: mapping?.shotH)
        guard let p = parsed, let command = p.command else {
            var reason = "unparsed"
            if case .rejected(let r)? = parsed?.result { reason = r }
            finish(cmd, ExecOutcome(ok: false, error: "bad_command: \(reason)", via: "none"))
            return
        }
        // The brain refuses these too. A lesson can be another person's words, so this does not count on it.
        if teaching, !command.isGuideSafe {
            events.log("refused, a lesson never acts: \(public: Self.logged(cmd.line))")
            finish(cmd, ExecOutcome(ok: false, error: "mode_unavailable", via: "none"))
            return
        }
        if command.point != nil || command.isShow, isGone(mapping) {
            finish(cmd, ExecOutcome(ok: false, error: "stale_target", via: "none"))
            return
        }
        if case .look = command {
            finish(cmd, look(at: cmd.display))
            return
        }
        // The command box holds the keyboard while the user's app is in front.
        if boxHoldsKeys(command, backend: backend) {
            releaseBox(cmd, ticket: ticket)
            return
        }
        if command.element != nil {
            runElement(cmd, command, backend: backend, ticket: ticket)
            return
        }
        if case .copyRegion = command {
            // No screen point to act on, so no stale check: the picture is the
            // frame region the model chose, cut by the brain.
            finish(cmd, backend.copyPicture(cmd.image.flatMap { Data(base64Encoded: $0.png) }))
            return
        }
        // inspect posts no input, and the brain cuts its zoom from the turn's
        // own frame: a screen that changed since is not a reason to fail it
        // (public #938). A drawing or a point touches nothing: a video under
        // it is no reason either.
        let readsItsFrame: Bool = { if case .inspect = command { return true } else { return command.isShow } }()
        if !readsItsFrame, let pt = command.point {
            let now = clock.now()
            var stale = history.isStale(seq: cmd.frame_seq, now: now, point: pt)
            // A drag picks up at command.point but releases at a second target.
            if case .drag(_, _, let x, let y) = command {
                stale = stale || history.isStale(seq: cmd.frame_seq, now: now, point: (x, y))
            }
            // An open menu changes the screen around its items as the pointer
            // moves over it: a click on one of its items is not stale for
            // that, when the menu was already open on the line's frame (the
            // last focus read before it was in that menu) and the item under
            // the point is still the one there on that frame. A menu that
            // opened after the frame was never seen: its items may sit
            // elsewhere (real-119 r119g: "click the select, click Dark" in one
            // batch pressed Automatic). And a long menu that scrolled, a
            // type-select or a rebuilt menu can put another item, say Move
            // to Trash, under the point. The item is read again through
            // Accessibility when it is pressed (Executor.openMenuItemAt).
            if stale, case .click = command, let seq = cmd.frame_seq, let m = frames[seq] ?? latest,
               let shown = history.entries.last(where: { $0.seq == seq })?.ts {
                let g = m.toGlobal(Double(pt.x), Double(pt.y))
                let at = CGPoint(x: g.x, y: g.y)
                if let item = backend.openMenuItemAt(at), let menu = menuOfItem(item),
                   let seen = focusGuard.lastRead(atOrBefore: shown), seen.container == menu,
                   Self.menuItemUnchanged(now: titleOfItem(item),
                                          atFrame: [frameMenuItems[seq]?.first(where: { $0.rect.contains(CGPoint(x: pt.x, y: pt.y)) })?.title,
                                                    menuSnapshots.last(where: { $0.t <= shown && $0.snapshot.menu == menu })?.snapshot.title(at: at)]) {
                    stale = false
                }
            }
            if stale {
                finish(cmd, ExecOutcome(ok: false, error: "stale_target", via: "none"))
                return
            }
        }
        // Never block the serial input queue (and therefore Stop) on a wait.
        if case .wait(let ms) = command {
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms)) { [weak self] in
                guard let self, self.generation == ticket else { return }
                self.finish(cmd, ExecOutcome(ok: true, via: "noop", postedAt: self.clock.now()))
            }
            return
        }
        if command.isShow {
            // Point and ink: the executor checks the mode (and posts nothing),
            // then the overlay shows it; the ack does not wait for the flight.
            let out = backend.execute(command, mapping: mapping)
            if out.ok, case .draw(let d) = command {
                runDraw(cmd, d, mapping: mapping, element: nil, ticket: ticket)
                return
            }
            if out.ok, teaching, case .clearInk = command { overlay?.model.unpoint() }  // that is a mark too
            if out.ok, case .clearInk = command { return finish(cmd, takeAway(nil, mapping: mapping)) }
            if out.ok { show(command, mapping: mapping, outcome: out) }
            finish(cmd, out)
            return
        }
        // The action runs now; the Drop flies to the target alongside it.
        if let pt = command.point, let m = mapping, let o = overlay, config.flyToTargets {
            let g = m.toGlobal(Double(pt.x), Double(pt.y))
            o.model.fly(to: CGPoint(x: g.x, y: g.y))
        }
        let recheck = focusCheck(cmd, command, backend: backend)
        work.async { [weak self] in
            // Stopped while this waited on the queue: post nothing.
            guard let self, self.generation == ticket else { return }
            // Return or Space: re-read focus right before posting. In a new
            // sheet, dialog or window since the gate's read: post nothing.
            if let check = recheck, !check.allowsNow() {
                let refused = Self.focusMoved()
                DispatchQueue.main.async {
                    guard self.generation == ticket else { return }
                    self.finish(cmd, refused)
                }
                return
            }
            let out = backend.execute(command, mapping: mapping, confirmed: cmd.confirmed == true,
                                      activate: cmd.activate == true)
            DispatchQueue.main.async {
                guard self.generation == ticket else { return }
                // The one Background line that changes what the keyboard reaches.
                if out.ok, cmd.activate == true, self.config.mode == .background,
                   ["app", "folder"].contains(out.observed["open"] ?? "") {
                    self.events.log("cmd \(cmd.cmd_id): background open brought it forward (activate)")
                }
                self.finish(cmd, out)
            }
        }
    }

    /// The focus check before a Return or Space line posts (`FocusGuard`),
    /// taken on the main thread: the app to re-read, and the focus reads the
    /// gate could have used, from the last one before the line's frame (else
    /// before the previous command finished). nil for other lines, and for
    /// dry-run, which posts nothing.
    struct FocusCheck {
        let app: NSRunningApplication?
        let guardReads: FocusGuard<AXContainer>
        let since: Double
        let read: (NSRunningApplication?) -> AXContainer?
        var readOpener: (NSRunningApplication?) -> AXContainer? = { _ in nil }
        /// Reads focus now (call it on the executor queue) and compares.
        func allowsNow() -> Bool {
            let fresh = read(app)
            if guardReads.allows(fresh, since: since) { return true }
            // Only when that failed: the open menu of the focused pop-up.
            guard let opener = readOpener(app) else { return false }
            return guardReads.allows(fresh, since: since, opener: opener)
        }
    }

    func focusCheck(_ cmd: WireCommand, _ command: Command, backend: Executor) -> FocusCheck? {
        guard FocusGuard<AXContainer>.guards(command), backend !== simulation, backend.mode != .dryRun else { return nil }
        let frameTime = cmd.frame_seq.flatMap { seq in history.entries.last(where: { $0.seq == seq })?.ts }
        return FocusCheck(app: AXSearch.app(target: config.targetApp, bound: capturer?.bound), guardReads: focusGuard,
                          since: frameTime ?? lastFinishedAt ?? -Double.infinity, read: readFocusContainer,
                          readOpener: readFocusOpener)
    }

    static func focusMoved() -> ExecOutcome {
        var out = ExecOutcome(ok: false, error: "stale_target", via: "none")
        out.localNote = "focus moved to a new sheet, dialog or window; nothing pressed"
        return out
    }

    package var frontPID: () -> pid_t? = { Apps.frontmost?.processIdentifier }
    /// Lines whose keys or pointer go to the app in front in Drive.
    static func postsToFront(_ c: Command) -> Bool {
        switch c {
        case .move, .click, .double, .drag, .scroll, .type, .press, .hold, .holdMouse,
             .pressElement, .typeElement, .focusElement:
            return true
        default:
            return false
        }
    }

    // MARK: - Drive: the command box holds the keyboard at a key line

    /// The command box, a non-activating panel, is the key window (set by
    /// the app). Replaceable in tests.
    public var commandBoxHasKeyboard: () -> Bool = { CommandBoxKeyboard.shared.held }
    /// Closes the command box (set by the app); the app in front then has the keyboard again.
    public var closeCommandBox: () -> Void = {}
    /// Once per `giveBackEvery`: a box that will not close is not asked again for every line.
    var lastGiveBack: Double?
    static let giveBackEvery: Double = 10

    static let commandBoxHadKeyboard = ExecOutcome(
        ok: false, error: "stale_target", via: "none",
        observed: ["detail": "the Freefall command box had the keyboard; it was closed, nothing was posted"])

    /// Lines whose keys go to the key window in Drive. Clicks are not among
    /// them: a click on another app's window takes the keyboard from the box
    /// by itself, and one on the box is refused by the executor.
    static func postsKeys(_ c: Command) -> Bool {
        switch c {
        case .type, .press, .hold, .typeElement:
            return true
        default:
            return false
        }
    }

    /// A Drive key line with no shared app while the command box has the
    /// keyboard (the user opened it during a task, Freefall not in front):
    /// its keys would type into the box. Once per `giveBackEvery`, as
    /// `lastGiveBack`; after that the executor still refuses such keys.
    func boxHoldsKeys(_ command: Command, backend: Executor) -> Bool {
        guard backend.mode == .drive, config.targetApp == nil, Self.postsKeys(command),
              commandBoxHasKeyboard() else { return false }
        if let t = lastGiveBack, clock.now() - t < Self.giveBackEvery { return false }
        return true
    }

    /// Close the box, send a fresh client.state, and refuse the line with
    /// `stale_target`, so the brain plans it again with the user's app keyed.
    func releaseBox(_ cmd: WireCommand, ticket: UUID) {
        lastGiveBack = clock.now()
        events.log("cmd \(id: cmd.cmd_id): the command box had the keyboard; closing it")
        closeCommandBox()
        reportStateNow { [weak self] in self?.finishIfCurrent(cmd, Self.commandBoxHadKeyboard, ticket: ticket) }
    }

    func finishIfCurrent(_ cmd: WireCommand, _ out: ExecOutcome, ticket: UUID) {
        guard generation == ticket else { return }
        finish(cmd, out)
    }

    /// What the brain gets for one command: `error` and `observed` only,
    /// never `localNote`.
    /// `press #N` and friends: resolve N in the table the brain named, then
    /// re-read and act on the executor's queue (never on the main thread).
    func runElement(_ cmd: WireCommand, _ command: Command, backend: Executor, ticket: UUID) {
        guard let ref = cmd.element, ref.n == command.element, let entry = tables.lookup(table: ref.table, n: ref.n) else {
            // An unknown or dropped table: the brain replans on a newer one.
            finish(cmd, ExecOutcome(ok: false, error: "stale_target", via: "none"))
            return
        }
        let mapping = latest
        if let o = overlay, let c = entry.snapshot.center, config.flyToTargets, !command.isShow {
            o.model.fly(to: CGPoint(x: c.x, y: c.y))
        }
        work.async { [weak self] in
            // Stopped while this waited on the queue: post nothing.
            guard let self, self.generation == ticket else { return }
            let out = backend.executeElement(command, node: entry.ref, expected: entry.snapshot, mapping: mapping,
                                             axOnly: cmd.ax_only == true, confirmed: cmd.confirmed == true)
            DispatchQueue.main.async {
                guard self.generation == ticket else { return }
                if out.ok, case .draw(let d) = command, let area = out.area {
                    self.runDraw(cmd, d, mapping: mapping, element: (entry.ref, area), ticket: ticket)
                    return
                }
                if out.ok, command.isShow { self.show(command, mapping: mapping, outcome: out) }
                self.finish(cmd, out)
            }
        }
    }

    func commandResult(_ cmd: WireCommand, _ out: ExecOutcome) -> CommandResult {
        var obs = out.observedJSON
        if case .object(var o) = obs, !out.planned.isEmpty, config.mode == .dryRun {
            o["planned"] = .array(out.planned.prefix(12).map { .string($0.describe) })
            obs = .object(o)
        }
        return CommandResult(cmdID: cmd.cmd_id, ok: out.ok, at: out.postedAt ?? clock.now(), error: out.error, observed: obs)
    }

    /// For the log: when the line in hand began, and what was in front.
    var ran: (at: Double, front: String) = (0, "")
    var frontLog: String {
        let f = frontNow()
        return "\(f.name ?? "nothing")\(f.pid.map { " \($0)" } ?? "")"
    }

    /// The line as the log has it: typed text only as its length, a link only as its site.
    public static func logged(_ line: String) -> String {
        switch CommandParser.parse(line)?.command {
        case .type(let t)?: return "type (\(t.count) characters)"
        case .typeElement(let n, let t)?: return "type #\(n) (\(t.count) characters)"
        case .say(let t)?, .note(let t)?, .done(let t)?: return "\(line.prefix { !$0.isWhitespace }) (\(t.count) characters)"
        case .open(let name)?:
            guard let u = URL(string: name), let scheme = u.scheme else { return "open \(name)" }
            return "open \(scheme):\(u.host.map { "//\($0)" } ?? "")"
        case nil: return line.split(separator: " ").first.map { "\($0) (not read)" } ?? "nothing"
        default: return line
        }
    }

    func finish(_ cmd: WireCommand, _ out: ExecOutcome) {
        guard inFlight?.cmd_id == cmd.cmd_id else { return }  // NACKed meanwhile
        let after = frontLog
        events.log("""
            cmd \(id: cmd.cmd_id): \(public: Self.logged(cmd.line)) -> \(public: out.ok ? "ok" : out.error ?? "failed"), \
            \(public: out.via)\(public: out.observed["ways"].map { $0.isEmpty ? "" : " (\($0))" } ?? "")\(public: out.observed["window"].map { ", window \($0)" } ?? ""), \
            front \(public: ran.front == after ? after : "\(ran.front) > \(after)"), \(public: Int((clock.now() - ran.at) * 1000)) ms
            """)
        inFlight = nil
        busy = !queue.isEmpty
        lastRanCmd = cmd.cmd_id
        lastFinishedAt = clock.now()
        if follow() || shown?.id != lastState?.shown { publishState(force: true) }  // before the result: the next turn waits for that display
        send(EventType.commandResults, CommandResults(results: [commandResult(cmd, out)]))
        // The local note may name another app: log and show it, never send it.
        // While the model may see Freefall the pill can land in a frame, so
        // it then shows the error without the name.
        if let note = out.localNote {
            events.log("cmd \(id: cmd.cmd_id): \(note)")
            if let o = overlay { o.model.showError(o.visibleToCapture ? "Blocked by another app" : note.text) }
        }
        events.commandDone(cmd, out)
        // What is in front now, at once: the next line's keys wait for it.
        switch CommandParser.parse(cmd.line)?.command {
        case .open?, .click?, .double?, .press?, .pressElement?, .focusElement?:
            reportStateNow()
            // Once more: the first can pass the brain while it still takes in this line's result.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.reportStateNow() }
        case .draw?, .clearInk?: reportStateNow()  // the next job may name what is drawn
        default: break
        }
        if !queue.isEmpty {
            DispatchQueue.main.async { [weak self] in self?.pump() }
        }
    }

    // MARK: - Stop paths

    func userInput(_ d: InputArbiter.Decision, _ input: ObservedInput? = nil) {
        switch d {
        case .ignore: return
        case .interrupt where config.looksAgain: lookAgain(input)
        case .interrupt: halt(nack: .userInput)
        case .killAll:
            events.log("stop: Esc twice")
            userStop()
        }
    }

    static let looksAgainLabel = "Looking again"
    /// The person clicked or typed while a job goes on: what was meant for the old screen is dropped, and the
    /// brain plans the same job on again from a new picture.
    func lookAgain(_ input: ObservedInput?) {
        guard planned, !stopped, !takeoverPending, !onBar(input) else { return }
        events.log("the person clicked or typed: looking again")
        var dropped = queue.filter { !Self.onlyShows($0) }
        let kept = queue.filter(Self.onlyShows)
        queue = kept
        // An app that is opening goes on opening.
        if let now = inFlight, !Self.onlyShows(now), CommandParser.parse(now.line)?.command.map(Self.postsToFront) ?? true {
            dropped.insert(now, at: 0)
            halt(nack: nil)
            planning = true
            queue = kept
        }
        takeoverPending = true
        send(EventType.inputNack, InputNack(scope: .userInput, cmdIDs: dropped.map(\.cmd_id), released: []))
        refuse(dropped)
        pump()
    }

    /// Speaks or draws on the screen: what the person does meanwhile is no hindrance.
    private static func onlyShows(_ c: WireCommand) -> Bool {
        let verbs: Set = ["say", "note", "done", "wait", "point", "circle", "ellipse", "box", "arrow", "line", "stroke", "highlight", "text", "label", "erase", "clear"]
        return verbs.contains(String(c.line.prefix { $0 != " " }))
    }

    private func refuse(_ cmds: [WireCommand]) {
        guard !cmds.isEmpty else { return }
        send(EventType.commandResults, CommandResults(results: cmds.map {
            CommandResult(cmdID: $0.cmd_id, ok: false, at: clock.now(), error: "stale_target", observed: nil)
        }))
    }

    /// A click on the Wingmate bar is meant for the bar.
    private func onBar(_ input: ObservedInput?) -> Bool {
        guard let x = input?.x, let y = input?.y, !config.simulated,
              let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return false }
        return OwnWindows.barIsAt(CGPoint(x: x, y: y), info)
    }

    /// Esc twice and the pill's Stop: the same stop, the same "Stopped" on
    /// screen. The brain answers the nack with "Paused", or with nothing when
    /// a touch already paused the task, so the client says it.
    public func userStop() {
        halt(nack: .escape)
        stopped = true
        // Also sent once a job is over: what it said is still being read.
        if overlay?.model.leaving != true { overlay?.model.set(state: .paused, text: Self.stoppedLabel) }
        events.userStopped()
    }

    static let stoppedLabel = "Stopped"

    /// Cancel pending work, release held input, tell the brain.
    func halt(nack scope: NackScope?) {
        let interruptPlan = scope == .userInput && config.interruptsOnInput && planning && !takeoverPending
        planning = false
        overlay?.model.cancelPreview()  // nothing previewed runs after a stop
        executor.bringer.cancel()
        let ids = ([inFlight] + queue.map { Optional($0) }).compactMap { $0?.cmd_id }
        queue.removeAll()
        insertPending = false
        if scope == .escape {
            voice?.flush()
            stopSpeaking()
        }
        inFlight = nil
        busy = false
        generation = UUID()
        onFrame = nil
        let released = work.sync {
            simulation.releaseAll()
            return executor.releaseAll()
        }
        guard let scope else { return }
        if interruptPlan || !ids.isEmpty || scope == .escape || !released.isEmpty {
            if scope == .userInput { takeoverPending = true }
            send(EventType.inputNack, InputNack(scope: scope, cmdIDs: ids, released: released))
            events.log("nack \(public: scope.rawValue) cmds=\(ids: ids) released=\(released)")
        }
    }

    /// Release held keys and buttons if the process dies with them down.
    func installCrashRelease() {
        ClientSession.current = self
        atexit { ClientSession.current?.executor.releaseAll() }
        for sig in [SIGINT, SIGTERM, SIGHUP] {
            signal(sig) { s in
                ClientSession.current?.executor.releaseAll()
                signal(s, SIG_DFL)
                raise(s)
            }
        }
    }

    nonisolated(unsafe) static weak var current: ClientSession?
}
