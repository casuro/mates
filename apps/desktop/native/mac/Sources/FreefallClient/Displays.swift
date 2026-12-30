import AppKit
import CoreGraphics
import FreefallCore

public enum Displays {
    /// Active displays in Quartz global points, main display first.
    static func bounds() -> [CGRect] {
        all().map { CGRect(x: $0.x, y: $0.y, width: $0.widthPt, height: $0.heightPt) }
    }

    public static func all() -> [DisplayGeometry] {
        var count: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &count)
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        CGGetActiveDisplayList(count, &ids, &count)
        let main = CGMainDisplayID()
        return ids.sorted { a, _ in a == main }.map(geometry(for:))
    }

    public static func geometry(for id: CGDirectDisplayID) -> DisplayGeometry {
        let b = CGDisplayBounds(id)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(id), mode.width > 0 {
            scale = Double(mode.pixelWidth) / Double(mode.width)
        }
        return DisplayGeometry(id: id, x: b.origin.x, y: b.origin.y, widthPt: b.width, heightPt: b.height, scale: scale)
    }

    public static var main: DisplayGeometry { geometry(for: CGMainDisplayID()) }

    public static func containing(_ p: CGPoint) -> DisplayGeometry? { all().first { $0.contains(p.x, p.y) } }

    /// The display that holds most of `r`; nil when it is on none.
    package static func holding(_ r: CGRect, in all: [DisplayGeometry]) -> DisplayGeometry? {
        func part(_ d: DisplayGeometry) -> Double {
            let i = OverlayGeometry.frame(of: d).intersection(r)
            return i.isNull ? 0 : i.width * i.height
        }
        return all.max { part($0) < part($1) }.flatMap { part($0) > 0 ? $0 : nil }
    }

    /// The display in use: that of the window in front, else the one looked at until now, else the pointer's.
    package static func inUse(front: CGRect?, now: UInt32?, pointer: CGPoint, in all: [DisplayGeometry]) -> DisplayGeometry? {
        front.flatMap { holding($0, in: all) } ?? all.first { $0.id == now } ?? all.first { $0.contains(pointer.x, pointer.y) } ?? all.first
    }

    /// Mapping for a frame of the given display, with the default long-edge cap.
    public static func mapping(for d: DisplayGeometry, maxEdge: Int = 1280) -> Mapping {
        let (w, h) = Mapping.frameSize(widthPt: d.widthPt, heightPt: d.heightPt, scale: d.scale, maxEdge: maxEdge)
        return Mapping(shotW: w, shotH: h, display: d)
    }

    public static func info(_ d: DisplayGeometry) -> DisplayInfo {
        DisplayInfo(id: d.id, widthPt: d.widthPt, heightPt: d.heightPt, scale: d.scale, originX: d.x, originY: d.y)
    }

    /// The NSScreen for a display id.
    public static func screen(for id: CGDirectDisplayID) -> NSScreen? {
        NSScreen.screens.first {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
        }
    }

    /// Quartz global (top-left origin) -> AppKit global (bottom-left of the main screen).
    public static func toAppKit(_ p: CGPoint) -> CGPoint {
        let mainH = CGDisplayBounds(CGMainDisplayID()).height
        return CGPoint(x: p.x, y: mainH - p.y)
    }

    public static var pointer: CGPoint { CGEvent(source: nil)?.location ?? .zero }
}
