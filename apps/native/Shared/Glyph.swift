import SwiftUI

/// Decision 0313: one of the page's icons, drawn from the same path on the same field of 24 × 24.
struct Glyph: Shape {
    let name: String

    func path(in rect: CGRect) -> Path {
        guard let data = Self.paths[name] else { return Path() }
        return Path { Self.draw(data, into: &$0) }
            .applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: rect.width / 24, y: rect.height / 24))
    }

    /// The commands of an SVG path that the icons use.
    static func draw(_ data: String, into path: inout Path) {
        var rest = Substring(data), at = CGPoint.zero, start = CGPoint.zero, command: Character = "M", bend: CGPoint?
        func skip() { while let next = rest.first, next == " " || next == "," { rest.removeFirst() } }
        func number() -> CGFloat {
            skip()
            var text = "", point = false
            while let next = rest.first {
                if next == "-" || next == "+" { if !text.isEmpty { break } }
                else if next == "." { if point { break }; point = true }
                else if !next.isNumber { break }
                text.append(next); rest.removeFirst()
            }
            return CGFloat(Double(text) ?? 0)
        }
        /// The two flags of an arc may stand right before the number that follows.
        func flag() -> Bool { skip(); return rest.isEmpty ? false : rest.removeFirst() == "1" }
        while true {
            skip()
            guard let next = rest.first else { return }
            if next.isLetter { command = rest.removeFirst() }
            let relative = command.isLowercase, from = relative ? at : .zero
            func point() -> CGPoint { let x = number(), y = number(); return CGPoint(x: from.x + x, y: from.y + y) }
            switch command.lowercased() {
            case "m":
                at = point(); start = at; path.move(to: at)
                command = relative ? "l" : "L"; bend = nil
            case "l": at = point(); path.addLine(to: at); bend = nil
            case "h": at.x = from.x + number(); path.addLine(to: at); bend = nil
            case "v": at.y = from.y + number(); path.addLine(to: at); bend = nil
            case "c":
                let one = point(), two = point(); at = point()
                path.addCurve(to: at, control1: one, control2: two); bend = two
            case "s":
                let one = bend.map { CGPoint(x: 2 * at.x - $0.x, y: 2 * at.y - $0.y) } ?? at, two = point(); at = point()
                path.addCurve(to: at, control1: one, control2: two); bend = two
            case "a":
                let size = CGSize(width: number(), height: number()), turn = number() * .pi / 180, large = flag(), sweep = flag(), end = point()
                arc(from: at, to: end, size: size, turn: turn, large: large, sweep: sweep, into: &path)
                at = end; bend = nil
            case "z": path.closeSubpath(); at = start; bend = nil
            default: return
            }
        }
    }

    private static func arc(from a: CGPoint, to b: CGPoint, size: CGSize, turn: CGFloat, large: Bool, sweep: Bool, into path: inout Path) {
        var rx = abs(size.width), ry = abs(size.height)
        guard rx > 0, ry > 0, a != b else { path.addLine(to: b); return }
        let half = CGPoint(x: (a.x - b.x) / 2, y: (a.y - b.y) / 2), cosine = cos(turn), sine = sin(turn)
        let x = cosine * half.x + sine * half.y, y = cosine * half.y - sine * half.x
        let grow = x * x / (rx * rx) + y * y / (ry * ry)
        if grow > 1 { rx *= sqrt(grow); ry *= sqrt(grow) }
        let below = rx * rx * y * y + ry * ry * x * x, over = max(0, rx * rx * ry * ry - below)
        let scale = (large == sweep ? -1 : 1) * sqrt(over / below), cx = scale * rx * y / ry, cy = -scale * ry * x / rx
        let centre = CGPoint(x: cosine * cx - sine * cy + (a.x + b.x) / 2, y: sine * cx + cosine * cy + (a.y + b.y) / 2)
        let first = atan2((y - cy) / ry, (x - cx) / rx), last = atan2((-y - cy) / ry, (-x - cx) / rx)
        path.addArc(center: .zero, radius: 1, startAngle: .radians(first), endAngle: .radians(last), clockwise: !sweep,
                    transform: CGAffineTransform(translationX: centre.x, y: centre.y).rotated(by: turn).scaledBy(x: rx, y: ry))
    }
}

/// The words of an item of a system menu, with one of the page's icons.
struct MenuGlyph: View {
    let title, icon: String

    private var image: Image {
        #if os(macOS)
        let image = NSImage(size: CGSize(width: 16, height: 16), flipped: true) { box in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            draw(in: box, context)
            return true
        }
        image.isTemplate = true
        return Image(nsImage: image)
        #else
        let box = CGRect(x: 0, y: 0, width: 20, height: 20)
        return Image(uiImage: UIGraphicsImageRenderer(bounds: box).image { draw(in: box, $0.cgContext) }.withRenderingMode(.alwaysTemplate))
        #endif
    }

    private func draw(in box: CGRect, _ context: CGContext) {
        context.addPath(Glyph(name: icon).path(in: box).cgPath)
        context.setLineWidth(box.width / 16)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.strokePath()
    }

    var body: some View { Label { Text(verbatim: title) } icon: { image } }
}

/// An icon of the page at a size, with the page's line.
struct GlyphIcon: View {
    let name: String
    var size: CGFloat = 20
    /// The line's width on the field of 24.
    var weight: CGFloat = 1.9
    init(_ name: String, size: CGFloat = 20) { self.name = name; self.size = size }

    var body: some View {
        Glyph(name: name).stroke(style: StrokeStyle(lineWidth: size / 24 * (name == "more" ? 3 : weight), lineCap: .round, lineJoin: .round))
            .frame(width: size, height: size).accessibilityHidden(true)
    }
}
