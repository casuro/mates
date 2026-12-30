import AppKit
import FreefallCore
import SwiftUI

/// Every drawing on screen. Main thread only. They stay until they are cleared or erased.
public final class DrawingStore: ObservableObject {
    @Published public private(set) var board = DrawBoard()
    @Published public private(set) var now: Double = 0
    /// Something is still being drawn.
    public private(set) var moving = false
    /// Elements drawings follow (`box #N`).
    var elements: [String: AXNode] = [:]
    /// The person cleared the drawings: the brain should hear it.
    public var onEvent: ((DrawEvent) -> Void)?

    public init() {}

    public var items: [DrawItem] { board.items }

    /// What is on screen, for the planner: `@arrow arrow`, `@d1 text "hello"`.
    public var names: [String] {
        items.map { i in "@\(i.id) \(i.spec.shape.rawValue)" + (i.spec.text.map { " \"\($0.prefix(24))\"" } ?? "") }
    }

    public func add(_ item: DrawItem, element: AXNode? = nil) {
        board.add(item)
        elements = elements.filter { id, _ in items.contains { $0.id == id } }
        elements[item.id] = element
        now = BuddyModel.now
        moving = true
    }

    /// `erase @name`: true when there was one.
    public func erase(name: String) -> Bool {
        elements[name] = nil
        return board.erase(name: name)
    }

    /// `erase X Y W H` (global points): true when something was there.
    public func erase(touching r: CGRect) -> Bool { board.erase(touching: r) }

    /// `clear` (the model) or Esc (the person, which the brain hears about). True when something was there.
    @discardableResult
    public func clear(byUser: Bool) -> Bool {
        guard !items.isEmpty else { return false }
        board = DrawBoard()
        elements.removeAll()
        moving = false
        if byUser { onEvent?(DrawEvent(kind: .cleared)) }
        return true
    }

    func move(id: String, to place: DrawPlacement, element: CGRect) { board.move(id: id, to: place, element: element) }

    /// One frame. Still drawings cost nothing.
    public func tick(_ t: Double) {
        guard moving else { return }
        now = t
        moving = !items.allSatisfy { $0.finished(at: t) }
    }
}

/// One transparent panel per display for the drawings: above
/// normal and full-screen windows, under the pointer and the Wingmate bar, on every
/// Space. It never takes a click or a key.
public final class DrawPanel: NSPanel {
    public init(display d: DisplayGeometry, mainHeight: Double) {
        let frame = OverlayGeometry.appKitFrame(of: d, mainHeight: mainHeight)
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        level = NSWindow.Level(rawValue: NSWindow.Level.screenSaver.rawValue - 2)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        setFrame(frame, display: false)
    }

    public override var canBecomeKey: Bool { false }
    public override var canBecomeMain: Bool { false }
}

/// Owns the drawing panels, steps them with the pointer's timer, keeps drawings on the
/// elements they were made for, and tells capture which windows are the drawing layer.
public final class DrawOverlayController {
    public let store = DrawingStore()
    var panels: [DrawPanel] = []
    var lastLook: Double = 0
    var looking = false
    let looks = DispatchQueue(label: "freefall.draw.track")

    public static let windowsChanged = Notification.Name("FreefallDrawWindowsChanged")

    func hide() {
        for p in panels {
            p.orderOut(nil)
            OwnWindows.set(p.windowNumber, ignoresMouseEvents: false)  // the number may go to another window of ours
        }
        panels = []
        publish()
    }

    private func publish() {
        OwnWindows.setDrawWindows(panels.map { UInt32($0.windowNumber) }, visible: true)
        NotificationCenter.default.post(name: Self.windowsChanged, object: nil)
    }

    func rebuild() {
        hide()
        let mainH = CGDisplayBounds(CGMainDisplayID()).height
        panels = Displays.all().map { d in
            let p = DrawPanel(display: d, mainHeight: mainH)
            p.contentView = NSHostingView(rootView: DrawLayerView(store: store, bounds: OverlayGeometry.frame(of: d)))
            p.orderFrontRegardless()
            OwnWindows.set(p.windowNumber, ignoresMouseEvents: true)
            return p
        }
        publish()
    }

    func step(now t: Double) {
        store.tick(t)
        if t - lastLook > 0.125, !looking, !store.elements.isEmpty {
            lastLook = t
            follow()
        }
    }

    /// Off the main thread: did an element with a drawing on it move? One that is gone leaves its drawing where it is.
    private func follow() {
        looking = true
        let elements = store.elements
        looks.async { [weak self] in
            let frames = elements.compactMap { id, node in node.frame.map { (id, $0) } }
            DispatchQueue.main.async {
                guard let self else { return }
                self.looking = false
                for (id, f) in frames where f.width > 0 {
                    guard let item = self.store.items.first(where: { $0.id == id }), let old = item.element, !Self.near(old, f) else { continue }
                    let on = OverlayGeometry.display(for: CGPoint(x: f.midX, y: f.midY), in: Displays.all())
                    if var place = DrawGeometry.place(item.spec, mapping: nil, element: f, bounds: on.map(OverlayGeometry.frame(of:))) {
                        place.letters = item.place.letters
                        self.store.move(id: id, to: place, element: f)
                    }
                }
            }
        }
    }

    private static func near(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) <= 1 && abs(a.minY - b.minY) <= 1 && abs(a.width - b.width) <= 1 && abs(a.height - b.height) <= 1
    }
}

/// The panel's root: what of the drawings is on this display.
struct DrawLayerView: View {
    @ObservedObject var store: DrawingStore
    let bounds: CGRect

    var body: some View {
        DrawLayerContent(items: store.items.filter { bounds.intersects($0.place.rect.insetBy(dx: -300, dy: -40)) }, time: store.now, bounds: bounds)
    }
}

/// Password fields of an app: their frames only (never their values), so no words are written over one.
public enum SecureFields {
    public static func rects(pid: pid_t, maxNodes: Int = 3000) -> [CGRect] {
        var out: [CGRect] = []
        var seen = 0
        var stack = AXNode.application(pid: pid).windows
        while let n = stack.popLast(), seen < maxNodes {
            seen += 1
            if n.isSecure {
                if let f = n.frame { out.append(f) }
                continue  // nothing under a password field is read
            }
            stack.append(contentsOf: n.children)
        }
        return out
    }
}
