import AppKit
import FreefallCore

/// What Mates adds to a session: its steps in plain words, and a pretend Mac for its test.
extension ClientSession {
    /// One sentence for a line that is about to run; nil when there is nothing to tell.
    public func sentence(for line: String, table: String? = nil) -> String? {
        guard let command = CommandParser.parse(line, width: latest?.shotW, height: latest?.shotH)?.command else { return nil }
        func short(_ s: String) -> String {
            let one = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return one.count > 60 ? one.prefix(59) + "…" : one
        }
        func name(_ i: AXElementInfo?) -> String? {
            [i?.title, i?.label, i?.placeholder].compactMap { $0 }.map(short).first { !$0.isEmpty }
        }
        func element(_ n: Int) -> String? { name(lastTable?.entries.first { $0.info.n == n }?.info) }
        func under(_ x: Int, _ y: Int) -> String? {
            name(lastTable?.entries.map(\.info).filter { abs($0.x - x) * 2 <= $0.w && abs($0.y - y) * 2 <= $0.h }
                .min { $0.w * $0.h < $1.w * $1.h })
        }
        switch command {
        case .open(Executor.defaultBrowser): return "Opening your browser"
        case .open(let target): return "Opening \(short(target))"
        case .click(let x, let y, _, _), .double(let x, let y): return under(x, y).map { "Clicking \($0)" } ?? "Clicking"
        case .pressElement(let n): return element(n).map { "Clicking \($0)" } ?? "Clicking"
        case .focusElement(let n): return element(n).map { "Going to \($0)" }
        case .type(let text): return "Typing \(short(text))"
        case .typeElement(let n, let text): return element(n).map { "Typing in \($0)" } ?? "Typing \(short(text))"
        case .press(let keys): return "Pressing \(keys.joined(separator: " + "))"
        case .scroll: return "Scrolling"
        case .drag: return "Dragging"
        case .wait: return "Waiting"
        case .inspect: return "Looking closer"
        case .look: return "Looking at another display"
        case .draw(let d) where d.shape == .text: return "Writing \(short(d.text ?? ""))"
        case .draw(let d) where d.shape == .erase: return "Clearing"
        case .clearInk: return "Clearing"
        case .draw: return "Drawing"
        case .copyRegion: return "Copying a picture"
        default: return nil
        }
    }

    /// The test's person: an event as macOS would show it, given to the same check. Nothing is posted.
    public func person(_ what: String) {
        guard config.simulated, let tap else { return }
        if what == "video" { blankVideo.toggle(); return }
        let at = CGPoint(x: 300, y: 300)
        func mouse(_ t: CGEventType) -> CGEvent? { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: at, mouseButton: .left) }
        func key(_ code: CGKeyCode) -> CGEvent? { CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) }
        let events: [(CGEventType, CGEvent?)]
        switch what {
        case "move": events = Array(repeating: (.mouseMoved, mouse(.mouseMoved)), count: 30)
        case "drag": events = Array(repeating: (.leftMouseDragged, mouse(.leftMouseDragged)), count: 10)
        case "scroll": events = [(.scrollWheel, CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 9, wheel2: 0, wheel3: 0))]
        case "key": events = [(.keyDown, key(0))]
        case "escape": events = [(.keyDown, key(53))]
        default: events = [(.leftMouseDown, mouse(.leftMouseDown))]  // click, passed on, ours
        }
        for case (let type, let event?) in events {
            event.setIntegerValueField(.eventSourceUnixProcessID, value: what == "passed on" ? 4242 : 0)
            event.setIntegerValueField(.eventSourceUserData, value: what == "ours" ? Freefall.eventTag : 0)
            if let seen = UserInputTap.observe(type, event, time: clock.now()) { tap.handle(seen) }
        }
    }

    /// Nothing of this Mac is read: no app, no window, no text. It has two displays, 1 and 2. The list of names is made up: a button
    /// without a name, one called Send, and a text.
    public func pretend() {
        displays = { [DisplayGeometry(id: 1, x: 0, y: 0, widthPt: 1440, heightPt: 900, scale: 2),
                      DisplayGeometry(id: 2, x: 1440, y: 0, widthPt: 1920, heightPt: 1080, scale: 1)] }
        windowsOnScreen = { [] }
        frontPID = { nil }
        pointerNow = { .zero }
        var shown = "Finder"
        readTable = { _, _, _ in
            if shown == "Nameless" { return ([], false) }
            let made: [(String, String?, Int)] = [("AXButton", nil, 100), ("AXButton", "Send", 300), ("AXStaticText", "Ideas", 500)]
            let all = made.map { role, title, x in
                ElementEntry(info: AXElementInfo(role: role, title: title, x: x, y: 100, w: 40, h: 40), actionable: role == "AXButton",
                             snapshot: ElementSnapshot(role: role, name: title ?? "", frame: [Double(x), 100, 40, 40], enabled: true, pid: 0),
                             ref: AXNode.application(pid: 0))
            }
            return ElementOrdering.numbered(all)
        }
        screenTableApp = { nil }
        passwordFields = { _, _ in [] }
        screenWindows = { [] }
        appForAX = { _, _ in nil }
        // One app macOS leaves behind, one shows no window, one has no names in it; the others open.
        frontNow = { (shown, nil, nil) }
        simulation.pretendOpen = { name in
            switch name {
            case "Behind": return ExecOutcome(ok: false, error: "open_behind", via: "none")
            case "Windowless": return ExecOutcome(ok: false, error: "open_no_window", via: "none")
            case "Google Chrome", "Notes", "notes", "Nameless", Executor.defaultBrowser:
                shown = name == Executor.defaultBrowser ? "Google Chrome" : name
                return ExecOutcome(ok: true, via: "pretend", postedAt: ProcessInfo.processInfo.systemUptime,
                                   observed: ["open": "app", "opened_app": shown, "window": "here"])
            case let link where link.hasPrefix("https://"):
                shown = "Google Chrome"
                return ExecOutcome(ok: true, via: "pretend", postedAt: ProcessInfo.processInfo.systemUptime, observed: ["open": "url", "window": "here"])
            default: return ExecOutcome(ok: false, error: "open_not_found", via: "none")
            }
        }
    }
}
