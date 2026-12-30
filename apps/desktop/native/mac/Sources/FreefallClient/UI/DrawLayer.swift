import AppKit
import CoreText
import FreefallCore
import SwiftUI

/// Words written on the screen: glyph outlines, so they are inked like every other drawing.
public enum TextInk {
    /// One letter: its outline (or itself, when it is an emoji) and how far along the words it is, 0 to 1.
    struct Letter {
        enum Shape { case outline(Path), emoji(String, CGRect) }
        var shape: Shape
        var at: Double
    }

    static func font(_ size: CGFloat) -> NSFont {
        let f = NSFont.systemFont(ofSize: size, weight: .bold)
        return f.fontDescriptor.withDesign(.rounded).flatMap { NSFont(descriptor: $0, size: size) } ?? f
    }

    static func setter(_ s: String, _ size: CGFloat) -> CTFramesetter {
        let middle = NSMutableParagraphStyle()
        middle.alignment = .center
        return CTFramesetterCreateWithAttributedString(NSAttributedString(string: s, attributes: [.font: font(size), .paragraphStyle: middle]))
    }

    static func measure(_ s: String, _ size: CGFloat, width: CGFloat) -> CGSize {
        let room = CGSize(width: width, height: .greatestFiniteMagnitude)
        let r = CTFramesetterSuggestFrameSizeWithConstraints(setter(s, size), CFRange(), nil, room, nil)
        return CGSize(width: ceil(r.width) + 2, height: ceil(r.height) + 2)
    }

    /// Where a drawing goes (global points), words at the size they are asked for.
    public static func place(_ spec: DrawSpec, mapping: Mapping?, element: CGRect? = nil, in bounds: CGRect, scale: Double = 1) -> DrawPlacement? {
        guard var p = DrawGeometry.place(spec, mapping: mapping, element: element, bounds: bounds) else { return nil }
        guard spec.shape == .text else {
            p.letters = 13 * scale  // of its label
            return p
        }
        let capitals = spec.size.flatMap { mapping?.scaleDelta(0, Double($0)).1 } ?? bounds.height / 20
        return place(spec.text ?? "", capitals: capitals * scale, at: p.anchor, in: bounds)
    }

    /// Where the words land: centred on `p`, wrapped and made smaller until all of it is on the display.
    static func place(_ s: String, capitals: CGFloat, at p: CGPoint, in bounds: CGRect) -> DrawPlacement {
        let area = bounds.insetBy(dx: min(24, bounds.width / 10), dy: min(24, bounds.height / 10))
        let words = s.split(separator: " ").map(String.init)
        var size = max(12, capitals / (font(100).capHeight / 100))
        var box = measure(s, size, width: area.width)
        while size > 12, box.height > area.height
            || words.contains(where: { measure($0, size, width: .greatestFiniteMagnitude).width > area.width }) {
            size *= 0.92
            box = measure(s, size, width: area.width)
        }
        let r = CGRect(x: min(max(p.x - box.width / 2, area.minX), max(area.minX, area.maxX - box.width)),
                       y: min(max(p.y - box.height / 2, area.minY), max(area.minY, area.maxY - box.height)),
                       width: box.width, height: box.height)
        // The pen's way: along the foot of each line.
        var place = DrawPlacement(rect: r, letters: size)
        place.points = lines(s, place).flatMap { [$0.start, CGPoint(x: $0.start.x + $0.width, y: $0.start.y)] }
        return place
    }

    private static func lines(_ s: String, _ place: DrawPlacement) -> [(line: CTLine, start: CGPoint, width: CGFloat)] {
        let r = place.rect
        let frame = CTFramesetterCreateFrame(setter(s, place.letters), CFRange(), CGPath(rect: CGRect(origin: .zero, size: r.size), transform: nil), nil)
        let lines = CTFrameGetLines(frame) as? [CTLine] ?? []
        var origins = [CGPoint](repeating: .zero, count: lines.count)
        CTFrameGetLineOrigins(frame, CFRange(), &origins)
        return zip(lines, origins).map { line, o in
            (line, CGPoint(x: r.minX + o.x, y: r.maxY - o.y), CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line))
        }
    }

    static func letters(_ s: String, _ place: DrawPlacement) -> [Letter] {
        let total = max(1, Polyline.length(place.points))
        var out: [Letter] = [], before = 0.0, last: CGPoint?
        for (line, start, width) in lines(s, place) {
            if let last { before += hypot(start.x - last.x, start.y - last.y) }
            for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
                let n = CTRunGetGlyphCount(run)
                var glyphs = [CGGlyph](repeating: 0, count: n), at = [CGPoint](repeating: .zero, count: n), index = [CFIndex](repeating: 0, count: n)
                CTRunGetGlyphs(run, CFRange(), &glyphs)
                CTRunGetPositions(run, CFRange(), &at)
                CTRunGetStringIndices(run, CFRange(), &index)
                let f = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
                for i in 0..<n {
                    let along = (before + at[i].x) / total
                    var flip = CGAffineTransform(translationX: start.x + at[i].x, y: start.y).scaledBy(x: 1, y: -1)
                    if let g = CTFontCreatePathForGlyph(f, glyphs[i], &flip) {
                        out.append(Letter(shape: .outline(Path(g)), at: along))
                    } else if CTFontGetSymbolicTraits(f).contains(.traitColorGlyphs) {
                        let whole = (s as NSString).rangeOfComposedCharacterSequence(at: index[i])
                        let box = CTFontGetBoundingRectsForGlyphs(f, .horizontal, [glyphs[i]], nil, 1)
                        out.append(Letter(shape: .emoji((s as NSString).substring(with: whole), box.applying(flip)), at: along))
                    }
                }
            }
            before += width
            last = CGPoint(x: start.x + width, y: start.y)
        }
        return out
    }
}

/// Sizes of the small tags and numbers.
enum DrawMetrics {
    static func labelFont(_ size: Double) -> NSFont { NSFont.systemFont(ofSize: size, weight: .semibold) }
    static let badge: CGFloat = 28

    /// The size of an item's label.
    static func labelSize(_ item: DrawItem) -> CGSize {
        let r = ((item.spec.text ?? "") as NSString).boundingRect(with: CGSize(width: 280, height: 2000), options: [.usesLineFragmentOrigin, .usesFontLeading],
                                                attributes: [.font: labelFont(item.place.letters)])
        return CGSize(width: ceil(r.width) + 24 + (item.spec.icon == nil ? 0 : 18), height: max(24, ceil(r.height) + 8))
    }

    /// Where a shape's label goes (its top centre): beside the shape
    /// when there is room on the display, else under it, else over it. Beside
    /// covers the least of the app: lists and forms run down, not across.
    static func labelAnchor(for item: DrawItem, bounds: CGRect) -> CGPoint {
        let p = item.place
        let size = labelSize(item)
        switch item.spec.shape {
        case .arrow:
            let a = p.points.first ?? p.anchor, b = p.points.last ?? p.anchor
            // At the tail, away from the head.
            return CGPoint(x: a.x, y: a.y <= b.y ? a.y - size.height - 8 : a.y + 8)
        case .step:
            // Left of the badge (the margin, or outside the window), else right of it.
            let gap = badge / 2 + 6 + size.width / 2
            return CGPoint(x: p.anchor.x + (p.anchor.x - gap - size.width / 2 >= bounds.minX + 8 ? -gap : gap), y: p.anchor.y - size.height / 2)
        default:
            let side = CGPoint(x: p.rect.maxX + 10 + size.width / 2, y: p.rect.midY - size.height / 2)
            if side.x + size.width / 2 <= bounds.maxX - 8 { return side }
            let below = p.rect.maxY + 8
            return CGPoint(x: p.rect.midX, y: below + size.height + 8 > bounds.maxY ? p.rect.minY - size.height - 8 : below)
        }
    }
}

extension DrawItem {
    /// A see-through marker: no edge, and what is under it stays readable.
    var seeThrough: Bool { spec.shape == .marker || spec.shape == .highlight }

    var color: Color {
        if let c = DrawColor.rgba(spec.color) { return Color(.sRGB, red: c.r, green: c.g, blue: c.b, opacity: c.a) }
        return seeThrough ? Theme.Palette.hold : Theme.Palette.canopy
    }

    /// White, yellow and the like: they need a dark edge, and dark words on them.
    var isLight: Bool {
        guard let c = DrawColor.rgba(spec.color) else { return false }
        return 0.299 * c.r + 0.587 * c.g + 0.114 * c.b > 0.7
    }

    /// The thin edge around the ink that keeps it clear of whatever is behind it.
    var edge: Color { isLight ? Theme.Palette.stratos.opacity(0.8) : .white }

    var lineWidth: CGFloat { spec.width.map { CGFloat($0) } ?? (spec.shape == .marker ? 18 : 5) }

    /// The stroked path of a shape (global points), in the order a hand draws it; nil for tags, numbers and words.
    var path: Path? {
        let p = place
        switch spec.shape {
        case .box:
            return Path(roundedRect: p.rect, cornerRadius: min(10, min(p.rect.width, p.rect.height) / 3), style: .continuous)
        case .highlight:
            return Path { $0.move(to: CGPoint(x: p.rect.minX, y: p.rect.midY)); $0.addLine(to: CGPoint(x: p.rect.maxX, y: p.rect.midY)) }
        case .circle, .ellipse:
            // From the top, the way a hand would.
            let turn = CGAffineTransform(translationX: p.rect.midX, y: p.rect.midY).scaledBy(x: p.rect.width / 2, y: p.rect.height / 2)
            var path = Path()
            path.addArc(center: .zero, radius: 1, startAngle: .degrees(-90), endAngle: .degrees(270), clockwise: false, transform: turn)
            path.closeSubpath()
            return path
        case .line, .arrow:
            guard let a = p.points.first, let b = p.points.last else { return nil }
            var path = Path()
            path.move(to: a)
            guard spec.shape == .arrow else { path.addLine(to: b); return path }
            let c = DrawGeometry.arrowControl(from: a, to: b, straight: spec.straight)
            if let c { path.addQuadCurve(to: b, control: c) } else { path.addLine(to: b) }
            let size = min(12 + lineWidth * 2.4, hypot(b.x - a.x, b.y - a.y) * 0.6)
            let (l, r) = DrawGeometry.headCorners(tip: b, angle: DrawGeometry.headAngle(from: a, to: b, control: c), size: size)
            path.move(to: l)
            path.addLine(to: b)
            path.addLine(to: r)
            return path
        case .stroke, .pen, .marker:
            guard let first = p.points.first else { return nil }
            var path = Path()
            path.move(to: first)
            for s in Smooth.segments(p.points) { path.addCurve(to: s.end, control1: s.c1, control2: s.c2) }
            return path
        case .erase, .step, .label, .text:
            return nil
        }
    }

    /// Where the pen goes, evenly spaced.
    var way: [CGPoint] {
        guard let path else { return spec.shape == .text ? place.points : [] }
        return (0...80).compactMap { path.trimmedPath(from: 0, to: max(0.001, Double($0) / 80)).currentPoint }
    }
}

/// Every drawing on one display, at one moment. Pure: the live overlay and the pictures in Checks show the same view.
/// The edges of all ink lie under all ink, so the lines of one picture join without a seam. What is
/// finished is painted once, not on every frame.
public struct DrawLayerContent: View {
    let items: [DrawItem]
    let time: Double
    /// The display, in global points.
    let bounds: CGRect

    public init(items: [DrawItem], time: Double, bounds: CGRect) {
        self.items = items
        self.time = time
        self.bounds = bounds
    }

    public var body: some View {
        let done = items.filter { $0.finished(at: time) }, moving = items.filter { !$0.finished(at: time) }
        ZStack {
            ForEach([true, false], id: \.self) { edges in
                InkCanvas(items: done, time: .infinity, bounds: bounds, edges: edges).equatable()
                InkCanvas(items: moving, time: time, bounds: bounds, edges: edges).equatable()
            }
        }
        .frame(width: bounds.width, height: bounds.height)
    }
}

struct InkCanvas: View, Equatable {
    let items: [DrawItem]
    let time: Double
    let bounds: CGRect
    let edges: Bool

    nonisolated static func == (a: InkCanvas, b: InkCanvas) -> Bool {
        a.items == b.items && (a.time == b.time || a.items.isEmpty) && a.bounds == b.bounds && a.edges == b.edges
    }

    var body: some View {
        Canvas { ctx, _ in
            guard !items.isEmpty else { return }
            ctx.translateBy(x: -bounds.minX, y: -bounds.minY)
            if edges {
                ctx.drawLayer { l in
                    l.addFilter(.shadow(color: .black.opacity(0.3), radius: 3, y: 1))
                    l.drawLayer { all in for i in items { DrawRenderer.edge(i, i.progress(at: time), in: &all) } }
                }
            } else {
                for i in items { DrawRenderer.ink(i, i.progress(at: time), bounds: bounds, in: &ctx) }
            }
        }
    }
}

enum DrawRenderer {
    private static func style(_ width: CGFloat) -> StrokeStyle { StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round) }

    private static func outlines(_ item: DrawItem, _ k: Double) -> Path {
        var all = Path()
        for l in TextInk.letters(item.spec.text ?? "", item.place) where l.at < k {
            if case .outline(let p) = l.shape { all.addPath(p) }
        }
        return all
    }

    static func edge(_ item: DrawItem, _ k: Double, in c: inout GraphicsContext) {
        guard k > 0, !item.seeThrough else { return }
        if item.spec.shape == .text {
            c.stroke(outlines(item, k), with: .color(item.edge), style: style(min(max(item.place.letters * 0.07, 3), 10)))
        } else if let path = item.path {
            c.stroke(path.trimmedPath(from: 0, to: k), with: .color(item.edge), style: style(item.lineWidth + 4))
        }
    }

    static func ink(_ item: DrawItem, _ k: Double, bounds: CGRect, in c: inout GraphicsContext) {
        guard k > 0 else { return }
        switch item.spec.shape {
        case .step:
            badge(item, k, in: c)
        case .label:
            tag(item, at: item.place.anchor, k, bounds: bounds, in: c)
        case .text:
            c.fill(outlines(item, k), with: .color(item.color))
            for l in TextInk.letters(item.spec.text ?? "", item.place) where l.at < k {
                if case .emoji(let s, let r) = l.shape { c.draw(Text(s).font(.system(size: item.place.letters)), at: CGPoint(x: r.midX, y: r.midY)) }
            }
        case .highlight:
            var r = item.place.rect
            r.size.width *= k
            c.fill(Path(roundedRect: r, cornerRadius: min(5, r.height / 4)), with: .color(item.color.opacity(0.35)))
        default:
            guard let path = item.path else { return }
            c.stroke(path.trimmedPath(from: 0, to: k), with: .color(item.color.opacity(item.seeThrough ? 0.35 : 1)), style: style(item.lineWidth))
        }
        if item.spec.shape != .label, item.spec.shape != .text {
            tag(item, at: DrawMetrics.labelAnchor(for: item, bounds: bounds), max(0, k - 0.6) / 0.4, bounds: bounds, in: c)
        }
    }

    /// Its top centre at `anchor`, moved the least that keeps it on the display.
    static func tag(_ item: DrawItem, at anchor: CGPoint, _ k: Double, bounds: CGRect, in ctx: GraphicsContext) {
        guard let text = item.spec.text, k > 0 else { return }
        var c = ctx
        c.opacity = k
        let size = DrawMetrics.labelSize(item), area = bounds.insetBy(dx: 8, dy: 8)
        let r = CGRect(x: max(area.minX, min(anchor.x - size.width / 2, area.maxX - size.width)),
                       y: max(area.minY, min(anchor.y, area.maxY - size.height)), width: size.width, height: size.height)
        let words: Color = item.isLight ? Theme.Palette.stratos : .white
        body(Path(roundedRect: r, cornerRadius: min(r.height / 2, 14), style: .continuous), item, in: c)
        var x = r.minX + 12
        if let icon = item.spec.icon {
            var i = c.resolve(Image(systemName: icon))
            i.shading = .color(words)
            c.draw(i, in: CGRect(x: x - 2, y: r.midY - 7, width: 14, height: 14))
            x += 18
        }
        c.draw(Text(text).font(Font(DrawMetrics.labelFont(item.place.letters))).foregroundColor(words), in: CGRect(x: x, y: r.minY + 4, width: r.maxX - x - 10, height: r.height - 8))
    }

    static func badge(_ item: DrawItem, _ k: Double, in ctx: GraphicsContext) {
        let p = item.place.anchor, d = DrawMetrics.badge * (0.6 + 0.4 * k)
        var c = ctx
        c.opacity = min(1, k * 2)
        body(Path(ellipseIn: CGRect(x: p.x - d / 2, y: p.y - d / 2, width: d, height: d)), item, in: c)
        c.draw(Text("\(item.spec.step ?? 1)").font(.system(size: 14, weight: .bold, design: .rounded))
            .foregroundColor(item.isLight ? Theme.Palette.stratos : .white), at: p)
    }

    /// A filled shape with the same edge and shadow as the ink.
    private static func body(_ shape: Path, _ item: DrawItem, in c: GraphicsContext) {
        c.drawLayer { l in
            l.addFilter(.shadow(color: .black.opacity(0.3), radius: 3, y: 1))
            l.stroke(shape, with: .color(item.edge), lineWidth: 4)
        }
        c.fill(shape, with: .color(item.color))
    }
}
