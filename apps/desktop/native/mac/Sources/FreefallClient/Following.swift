import AppKit
import FreefallCore

/// Which display the picture shows. One at a time: that of the window in front, wherever it opens or goes, or the one
/// the planner asked to look at, until another window comes forward or the one in front goes to another display.
extension ClientSession {
    /// Whole displays are captured, so the picture can go from one to another.
    var followsDisplays: Bool { (config.captureEnabled || config.blankFrames) && config.captureMode == .screen }

    /// Looks where the work is now; true when that is another display, or the same one with another size or place.
    @discardableResult
    package func follow(anew: Bool = false) -> Bool {
        guard followsDisplays else { return false }
        let all = displays()
        guard !all.isEmpty else { return false }  // asleep
        let windows = all.count > 1 ? windowsOnScreen() : []
        let app = all.count > 1 ? frontPID() : nil
        let front = windows.first { $0.pid == app }
        let place: [UInt32] = front.map { [$0.id, Displays.holding($0.rect, in: all)?.id ?? 0] } ?? []
        if anew || place != frontPlace { looked = nil }
        frontPlace = place
        let was = shown
        shown = all.first { $0.id == looked }
            ?? Displays.inUse(front: front?.rect, now: anew ? nil : was?.id, pointer: pointerNow(), in: all)
        screens = all.map { d in
            var info = Displays.info(d)
            if all.count > 1 { info.windows = named(windows.filter { Displays.holding($0.rect, in: all)?.id == d.id }) }
            return info
        }
        if let shown { capturer?.show(shown) }
        if shown != was { lastTable = nil }  // the next one goes out whole
        return shown != was
    }

    /// `look N`: the display with this id.
    package func look(at id: UInt32?) -> ExecOutcome {
        follow()
        guard let id, screens.contains(where: { $0.id == id }) else {
            return ExecOutcome(ok: false, error: "unknown_display", via: "none")
        }
        looked = id
        follow()
        return ExecOutcome(ok: true, via: "noop", postedAt: clock.now())
    }

    /// The display this frame showed was taken away, or is in another place or size: its points mean nothing now.
    package func isGone(_ frame: Mapping?) -> Bool {
        guard shown != nil, let frame else { return false }
        return !displays().contains(frame.display)
    }

    /// App and title of the first windows, front to back. Never our own, nor a password manager's.
    private func named(_ windows: [Copies.Window]) -> [DisplayInfo.Window] {
        windows.filter { w in
            w.pid != ProcessInfo.processInfo.processIdentifier
                && !(config.capture.hidePasswordManagers && PasswordManagers.matches(
                    bundleID: NSRunningApplication(processIdentifier: w.pid)?.bundleIdentifier, appName: w.app, title: w.title))
        }.prefix(8).map { .init(app: $0.app, title: $0.title.isEmpty || $0.title == $0.app ? nil : String($0.title.prefix(60))) }
    }
}
