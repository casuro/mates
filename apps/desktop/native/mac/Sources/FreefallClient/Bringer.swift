import AppKit
import Darwin
import FreefallCore

/// One running copy of an app. Several can run from one path: Chrome started without a window by some tool,
/// beside the person's own.
public struct RunningCopy: Equatable {
    public var pid: pid_t
    public var headless: Bool
    public var windows: Bool  // a real one, in any Space, also minimized
    public var lastFront: Double  // 0: never seen in front
    public var regular: Bool

    public init(pid: pid_t, headless: Bool = false, windows: Bool = false, lastFront: Double = 0, regular: Bool = true) {
        (self.pid, self.headless, self.windows, self.lastFront, self.regular) = (pid, headless, windows, lastFront, regular)
    }
}

public enum Copies {
    /// The copy the person means: never one started headless; one with windows first, then the one last in front.
    public static func best(_ all: [RunningCopy]) -> pid_t? {
        func rank(_ c: RunningCopy) -> (Int, Double, Int) { (c.windows ? 1 : 0, c.lastFront, c.regular ? 1 : 0) }
        var top: RunningCopy?
        for c in all where !c.headless { if top.map({ rank(c) > rank($0) }) ?? true { top = c } }
        return top?.pid
    }

    public static func best(of apps: [NSRunningApplication]) -> NSRunningApplication? {
        guard let first = apps.first else { return nil }
        if apps.count == 1 { return headless(first.processIdentifier) ? nil : first }
        let shown = Set(windows(onScreen: false).map(\.pid)), front = seen()
        let pid = best(apps.map {
            RunningCopy(pid: $0.processIdentifier, headless: headless($0.processIdentifier), windows: shown.contains($0.processIdentifier),
                        lastFront: front[$0.processIdentifier] ?? 0, regular: $0.activationPolicy == .regular)
        })
        return apps.first { $0.processIdentifier == pid }
    }

    /// Every process running from this bundle, headless ones too.
    public static func all(at path: String) -> [NSRunningApplication] {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        return NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.standardizedFileURL == url && !$0.isTerminated }
    }

    /// Its own arguments say that it has no window (Chrome, Edge, Firefox).
    public static func headless(_ pid: pid_t) -> Bool {
        arguments(pid).dropFirst().contains { a in ["--headless", "-headless"].contains { a == $0 || a.hasPrefix($0 + "=") } }
    }

    static func arguments(_ pid: pid_t) -> [String] {
        var name = [CTL_KERN, KERN_PROCARGS2, pid], size = 0
        guard sysctl(&name, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
        var bytes = [UInt8](repeating: 0, count: size)
        guard sysctl(&name, 3, &bytes, &size, nil, 0) == 0, size > 4 else { return [] }
        let count = Int(bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
        // The count, the program's path, zeros, then the arguments, each ended by a zero. The environment follows: not read.
        var at = 4
        while at < size, bytes[at] != 0 { at += 1 }
        while at < size, bytes[at] == 0 { at += 1 }
        var out: [String] = []
        while out.count < count, at < size {
            let end = bytes[at..<size].firstIndex(of: 0) ?? size
            out.append(String(decoding: bytes[at..<end], as: UTF8.self))
            at = end + 1
        }
        return out
    }

    package struct Window: Equatable {
        package var id: UInt32, pid: pid_t, rect: CGRect, app: String, title: String
        package init(id: UInt32, pid: pid_t, rect: CGRect, app: String = "", title: String = "") {
            (self.id, self.pid, self.rect, self.app, self.title) = (id, pid, rect, app, title)
        }
    }
    /// Ordinary windows a person can see, front to back. `onScreen` false: those in other Spaces and minimized ones too.
    static func windows(onScreen: Bool) -> [Window] {
        let which: CGWindowListOption = onScreen ? [.optionOnScreenOnly, .excludeDesktopElements] : [.optionAll, .excludeDesktopElements]
        let info = CGWindowListCopyWindowInfo(which, kCGNullWindowID) as? [[String: Any]] ?? []
        return info.compactMap { w in
            guard w[kCGWindowLayer as String] as? Int == 0, (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0,
                  let pid = w[kCGWindowOwnerPID as String] as? pid_t, let b = w[kCGWindowBounds as String] as? [String: CGFloat],
                  let width = b["Width"], let height = b["Height"], width >= 120, height >= 80 else { return nil }
            return Window(id: w[kCGWindowNumber as String] as? UInt32 ?? 0, pid: pid,
                          rect: CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: width, height: height),
                          app: pid == OwnWindows.mates ? "Mates" : w[kCGWindowOwnerName as String] as? String ?? "", title: w[kCGWindowName as String] as? String ?? "")
        }
    }

    // When each process was last in front, since this program started.
    private static let lock = NSLock()
    nonisolated(unsafe) private static var fronts: [pid_t: Double] = [:]
    nonisolated(unsafe) private static var watching: NSObjectProtocol?
    static func seen() -> [pid_t: Double] { lock.withLock { fronts } }
    static func note(_ pid: pid_t) { lock.withLock { fronts[pid] = ProcessInfo.processInfo.systemUptime } }
    public static func watch() {
        guard watching == nil else { return }
        if let f = Apps.frontmost { note(f.processIdentifier) }
        watching = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { n in
            if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { note(a.processIdentifier) }
        }
    }
}

/// Brings one process to the front, with a window where the person is. macOS may say yes to `activate` from a program
/// that is not in front itself and do nothing, so after each way it looks what is in front, and tries the next.
public final class Bringer {
    public enum Place { case here, away, none }  // away: in another Space, or minimized

    public struct Came: Equatable {
        public var front = false
        public var window = "none"  // here, new, none
        public var ways: [String] = []  // what was tried, for the log
        public init(front: Bool = false, window: String = "none", ways: [String] = []) { (self.front, self.window, self.ways) = (front, window, ways) }
    }

    public var front: () -> pid_t? = { Apps.frontmost?.processIdentifier }
    public var activate: (pid_t) -> Bool = { NSRunningApplication(processIdentifier: $0)?.activate() ?? false }
    public var makeFrontmost: (pid_t) -> Bool = { app($0).set(kAXFrontmostAttribute, kCFBooleanTrue) }
    public var reopen: (pid_t) -> Bool = { Bringer.send($0, class: Int(kCoreEventClass), id: Int(kAEReopenApplication)) }
    /// `open -a`, only while it can mean no other copy.
    public var openAgain: (pid_t) -> Bool = { pid in
        guard let path = NSRunningApplication(processIdentifier: pid)?.bundleURL?.path, Copies.all(at: path).count == 1 else { return false }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        p.arguments = ["-a", path]
        return (try? p.run()) != nil
    }
    public var place: (pid_t) -> Place = { pid in
        if Copies.windows(onScreen: true).contains(where: { $0.pid == pid }) { return .here }
        return Copies.windows(onScreen: false).contains(where: { $0.pid == pid }) ? .away : .none
    }
    /// Its window out of the Dock, or the one in another Space made the main one: macOS then goes there.
    public var raise: (pid_t) -> Bool = { pid in
        let all = app(pid).allWindows.filter { $0.role == "AXWindow" }
        guard let w = all.first(where: { $0.subrole == "AXStandardWindow" }) ?? all.first else { return false }
        if w.attr(kAXMinimizedAttribute) as? Bool == true { w.set(kAXMinimizedAttribute, kCFBooleanFalse) }
        w.set(kAXMainAttribute, kCFBooleanTrue)
        return w.perform(kAXRaiseAction)
    }
    /// The menu item with this Command key ("n", "t"), pressed in that very process, whatever its language.
    public var menu: (pid_t, String) -> Bool = { pid, key in
        guard let bar = app(pid).node(kAXMenuBarAttribute) else { return false }
        for item in bar.children.dropFirst().flatMap({ $0.children.first?.children ?? [] })
        where item.string(kAXMenuItemCmdCharAttribute)?.lowercased() == key
            && (item.attr(kAXMenuItemCmdModifiersAttribute) as? Int ?? 0) == 0 && item.enabled {
            return item.perform(kAXPressAction)
        }
        return false
    }
    public var isBrowser: (pid_t) -> Bool = { pid in
        // It takes web links and shows web pages: a terminal that takes links is none.
        guard let info = NSRunningApplication(processIdentifier: pid)?.bundleURL.flatMap({ Bundle(url: $0) })?.infoDictionary else { return false }
        func lists(_ kind: String, _ keys: [String], _ any: Set<String>) -> Bool {
            (info[kind] as? [[String: Any]] ?? []).contains { t in keys.contains { !any.isDisjoint(with: t[$0] as? [String] ?? []) } }
        }
        return lists("CFBundleURLTypes", ["CFBundleURLSchemes"], ["https"])
            && lists("CFBundleDocumentTypes", ["LSItemContentTypes", "CFBundleTypeExtensions"], ["public.html", "html"])
    }
    public var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    public var pause: (Double) -> Void = { usleep(UInt32($0 * 1_000_000)) }
    public init() {}

    private static func app(_ pid: pid_t) -> AXNode {
        let n = AXNode.application(pid: pid)
        AXUIElementSetMessagingTimeout(n.element, 0.8)
        return n
    }

    /// An Apple event to one process. Never asks the person: where macOS would, it is not sent.
    static func send(_ pid: pid_t, class c: Int, id: Int, text: String? = nil) -> Bool {
        let event = NSAppleEventDescriptor(eventClass: AEEventClass(c), eventID: AEEventID(id),
                                           targetDescriptor: NSAppleEventDescriptor(processIdentifier: pid),
                                           returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        if let text { event.setParam(NSAppleEventDescriptor(string: text), forKeyword: AEKeyword(keyDirectObject)) }
        let quietly = NSAppleEventDescriptor.SendOptions(rawValue: UInt(kAENoReply) | 0x0002_0000)  // kAEDoNotPromptForUserConsent
        return (try? event.sendEvent(options: quietly, timeout: 1)) != nil
    }
    public var openURL: (pid_t, URL) -> Bool = { pid, url in
        Bringer.send(pid, class: Int(kInternetEventClass), id: Int(kAEGetURL), text: url.absoluteString)
    }

    // A stop ends the waiting; what was asked of macOS already may still happen.
    private let lock = NSLock()
    private var round = 0
    public func cancel() { lock.withLock { round += 1 } }

    public func bring(_ pid: pid_t, launching: Bool = false) -> Came {
        var came = Came()
        let mine = lock.withLock { round }
        func until(_ limit: Double, _ ok: () -> Bool) -> Bool {
            let end = now() + limit
            while true {
                if ok() { return true }
                if now() >= end || lock.withLock({ round }) != mine { return false }
                pause(0.03)
            }
        }
        func forward() -> Bool { front() == pid }
        if launching { _ = until(3, forward) }
        if !forward() {
            for (name, way, wait) in [("activate", activate, 0.25), ("accessibility", makeFrontmost, 0.5), ("reopen", reopen, 0.5), ("open -a", openAgain, 1.2)] {
                came.ways.append(name)
                if way(pid), until(wait, forward) { break }
                if forward() || lock.withLock({ round }) != mine { break }
            }
        }
        came.front = forward()
        guard came.front else { return came }
        let first = place(pid)
        func here() -> Bool { place(pid) == .here }
        if first == .here { came.window = "here"; return came }
        // Going to an app goes to the Space its window is in, unless that is switched off.
        if until(launching ? 4 : first == .away ? 0.8 : 0.2, here) {
            came.window = "here"
        } else {
            for (name, way, wait) in [("raise", raise, 1.0), ("reopen window", reopen, 0.8)] {
                came.ways.append(name)
                if way(pid), until(wait, here) { came.window = "here"; break }
            }
            // Only a browser: Command N makes something new to keep in other apps.
            if came.window == "none", isBrowser(pid) {
                came.ways.append("new window")
                if menu(pid, "n"), until(1.5, here) { came.window = "new" }
            }
        }
        if came.window != "none" { pause(0.45) }  // the Space, or the window, is still moving
        came.front = forward()
        return came
    }
}
