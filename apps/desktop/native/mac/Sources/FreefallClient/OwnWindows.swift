import AppKit

/// Freefall's own windows as the drive-mode click check sees them. AppKit
/// state lives on the main thread, but commands run on the input queue, and
/// `ClientSession.halt` waits on that queue from main, so the check cannot
/// ask main. The overlay publishes here instead and the check reads a copy.
public enum OwnWindows {
    /// Mates, which started us: an app like any other, but for its bar. In development macOS calls it Electron.
    package nonisolated(unsafe) static var mates: pid_t = getppid()
    /// The bar at the top of the screen: never read, pictured or pressed. Known by its title.
    public static let barTitle = "Wingmate"

    static func isBar(_ w: [String: Any]) -> Bool {
        w[kCGWindowOwnerPID as String] as? pid_t == mates && w[kCGWindowName as String] as? String == barTitle
    }

    static func isBar(_ window: AXNode) -> Bool { window.pid == mates && window.title == barTitle }

    /// The bar's window is larger than what shows of it, and what is beside that is clicked through it.
    /// The part that shows, as its page tells it (Quartz global points); all of the window when it does not.
    package static func barShape(of window: CGRect) -> CGRect {
        SecureFieldMask.enableManualAccessibility(pid: mates)
        let app = AXNode.application(pid: mates)
        AXUIElementSetMessagingTimeout(app.element, 0.1)
        var level = app.children.filter { $0.role == "AXWindow" && isBar($0) }
        for _ in 0..<12 {
            if let f = level.first(where: { $0.role == "AXGroup" && $0.label == barTitle })?.frame { return f.intersection(window) }
            level = level.flatMap(\.children)
        }
        return window
    }

    /// The bar is at this point.
    static func barIsAt(_ p: CGPoint, _ info: [[String: Any]]) -> Bool {
        info.contains { w in
            guard isBar(w), let b = w[kCGWindowBounds as String] as? NSDictionary,
                  let window = CGRect(dictionaryRepresentation: b), window.contains(p) else { return false }
            return barShape(of: window).contains(p)
        }
    }

    /// What an app is called, by the person and to the planner.
    package static func name(_ app: NSRunningApplication?) -> String? {
        app?.processIdentifier == mates ? "Mates" : app?.localizedName
    }

    private static let lock = NSLock()
    private static var clickThrough: Set<Int> = []
    private static var takingClicks: [String: [CGRect]] = [:]

    /// Record whether window `number` ignores mouse events right now.
    public static func set(_ number: Int, ignoresMouseEvents: Bool) {
        guard number > 0 else { return }
        lock.lock()
        defer { lock.unlock() }
        if ignoresMouseEvents { clickThrough.insert(number) } else { clickThrough.remove(number) }
    }

    /// Parts of click-through windows that still take clicks (Quartz global
    /// points), e.g. the overlay's pill, which turns mouse events on as soon
    /// as the pointer reaches it. Each `source` (the pill, the drawings)
    /// keeps its own list.
    public static func setTakingClicks(_ rects: [CGRect], source: String = "pill") {
        lock.lock()
        defer { lock.unlock() }
        takingClicks[source] = rects
    }

    private static var yieldUntil = 0.0

    /// Freefall is about to click: for a moment the status pill lets clicks
    /// through, so it never blocks or takes Freefall's own. A confirmation
    /// pill does not yield.
    public static func yieldPill(for seconds: Double = 0.4) {
        lock.lock()
        defer { lock.unlock() }
        yieldUntil = ProcessInfo.processInfo.systemUptime + seconds
    }

    public static var pillYields: Bool {
        lock.lock()
        defer { lock.unlock() }
        return ProcessInfo.processInfo.systemUptime < yieldUntil
    }

    public static func snapshot() -> (clickThrough: Set<Int>, takingClicks: [CGRect]) {
        lock.lock()
        defer { lock.unlock() }
        return (clickThrough, takingClicks.keys.sorted().flatMap { takingClicks[$0] ?? [] })
    }

    /// The drawing layer's windows and whether frames may show them
    /// (Settings > Drawings: "Let the model see its drawings"). Read by the
    /// capture filter.
    private static var drawWindows: [UInt32] = []
    private static var drawVisible = true

    public static func setDrawWindows(_ ids: [UInt32], visible: Bool) {
        lock.lock()
        defer { lock.unlock() }
        drawWindows = ids
        drawVisible = visible
    }

    public static func drawLayer() -> (ids: [UInt32], visible: Bool) {
        lock.lock()
        defer { lock.unlock() }
        return (drawWindows, drawVisible)
    }
}
