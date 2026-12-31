import SwiftUI

/// Decision 0313: a picture as large as there is room; a double press, a pinch, the wheel with Command or Control and + − 0 make it larger, up to eight times.
struct WorkspaceFilePicture: View {
    let data: Data
    let name: String
    let failed: () -> Void
    @State private var made: PictureView.Picture?

    var body: some View {
        Group {
            if let made { PictureView(picture: made, name: name) } else { Color.clear }
        }
        .accessibilityElement().accessibilityLabel(name).accessibilityAddTraits(.isImage).accessibilityIdentifier("workspace.picture")
        .task(id: data) {
            guard let picture = PictureView.Picture(data: data) else { failed(); return }
            made = picture
        }
    }
}

#if os(macOS)
import AppKit

private struct PictureView: NSViewRepresentable {
    struct Picture {
        let image: NSImage
        init?(data: Data) {
            guard let image = NSImage(data: data), image.isValid, image.size.width > 0, image.size.height > 0 else { return nil }
            // Points are pixels here, whatever the file says of its resolution.
            if let pixels = image.representations.first as? NSBitmapImageRep { image.size = NSSize(width: pixels.pixelsWide, height: pixels.pixelsHigh) }
            self.image = image
        }
    }

    let picture: Picture
    let name: String

    func makeNSView(context: Context) -> Stage { Stage() }
    func updateNSView(_ stage: Stage, context: Context) { stage.show(picture.image) }

    final class Stage: NSScrollView {
        private let shown = NSImageView()
        private var fit = NSSize.zero
        private var dragged: (from: NSPoint, at: NSPoint)?

        init() {
            super.init(frame: .zero)
            let middle = Middle()
            middle.drawsBackground = false
            contentView = middle
            drawsBackground = false
            allowsMagnification = true
            minMagnification = 1
            maxMagnification = 8
            hasVerticalScroller = false
            hasHorizontalScroller = false
            usesPredominantAxisScrolling = false
            shown.imageScaling = .scaleProportionallyUpOrDown
            shown.animates = true
            documentView = shown
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func show(_ image: NSImage) {
            guard shown.image !== image else { return }
            shown.image = image
            place()
        }

        override func setFrameSize(_ size: NSSize) {
            let changed = size != frame.size
            super.setFrameSize(size)
            if changed { place() }
        }

        private func place() {
            guard let image = shown.image, frame.width > 0, frame.height > 0 else { return }
            let scale = min(frame.width / image.size.width, frame.height / image.size.height)
            fit = NSSize(width: image.size.width * scale, height: image.size.height * scale)
            magnification = 1
            shown.frame = NSRect(origin: .zero, size: fit)
            window?.invalidateCursorRects(for: self)
        }

        private var zoomed: Bool { magnification > 1.01 }

        private func zoom(to scale: CGFloat, at point: NSPoint?) {
            let box = contentView.bounds
            setMagnification(min(8, max(1, scale)), centeredAt: point ?? NSPoint(x: box.midX, y: box.midY))
            window?.invalidateCursorRects(for: self)
        }

        override func scrollWheel(with event: NSEvent) {
            guard !event.modifierFlags.isDisjoint(with: [.command, .control]) else { super.scrollWheel(with: event); return }
            zoom(to: magnification * exp(event.scrollingDeltaY * 0.01), at: contentView.convert(event.locationInWindow, from: nil))
        }

        override func mouseDown(with event: NSEvent) {
            window?.makeFirstResponder(self)
            if event.clickCount == 2 { zoom(to: zoomed ? 1 : 3, at: contentView.convert(event.locationInWindow, from: nil)); return }
            dragged = (event.locationInWindow, contentView.bounds.origin)
        }

        override func mouseDragged(with event: NSEvent) {
            guard zoomed, let dragged else { return }
            NSCursor.closedHand.set()
            let moved = NSPoint(x: (event.locationInWindow.x - dragged.from.x) / magnification, y: (event.locationInWindow.y - dragged.from.y) / magnification)
            contentView.scroll(to: NSPoint(x: dragged.at.x - moved.x, y: dragged.at.y + (contentView.isFlipped ? moved.y : -moved.y)))
            reflectScrolledClipView(contentView)
        }

        override func mouseUp(with event: NSEvent) {
            dragged = nil
            window?.invalidateCursorRects(for: self)
        }

        override var acceptsFirstResponder: Bool { true }
        override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

        override func keyDown(with event: NSEvent) {
            switch event.charactersIgnoringModifiers {
            case "+", "=": zoom(to: magnification * 1.5, at: nil)
            case "-": zoom(to: magnification / 1.5, at: nil)
            case "0": zoom(to: 1, at: nil)
            default: super.keyDown(with: event)
            }
        }

        override func resetCursorRects() {
            addCursorRect(bounds, cursor: zoomed ? .openHand : .arrow)
        }
    }

    /// What is smaller than the room stands in the middle of it.
    private final class Middle: NSClipView {
        override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
            var box = super.constrainBoundsRect(proposed)
            guard let size = documentView?.frame.size else { return box }
            if box.width > size.width { box.origin.x = (size.width - box.width) / 2 }
            if box.height > size.height { box.origin.y = (size.height - box.height) / 2 }
            return box
        }
    }
}
#else
import UIKit

private struct PictureView: UIViewRepresentable {
    struct Picture {
        let image: UIImage
        init?(data: Data) {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else { return nil }
            let count = min(CGImageSourceGetCount(source), 400)
            if count > 1 {
                var time = 0.0
                let frames = (0..<count).compactMap { index -> UIImage? in
                    let details = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any], gif = details?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
                    let delay = gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double ?? 0.1
                    time += delay < 0.02 ? 0.1 : delay
                    return CGImageSourceCreateImageAtIndex(source, index, nil).map { UIImage(cgImage: $0) }
                }
                guard let moving = UIImage.animatedImage(with: frames, duration: time) else { return nil }
                image = moving
            } else {
                guard let still = UIImage(data: data) else { return nil }
                image = still
            }
        }
    }

    let picture: Picture
    let name: String

    func makeUIView(context: Context) -> Stage { Stage() }
    func updateUIView(_ stage: Stage, context: Context) { stage.show(picture.image) }

    final class Stage: UIScrollView, UIScrollViewDelegate {
        private let shown = UIImageView()
        private var room = CGSize.zero

        init() {
            super.init(frame: .zero)
            delegate = self
            maximumZoomScale = 8
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            shown.contentMode = .scaleAspectFit
            addSubview(shown)
            let twice = UITapGestureRecognizer(target: self, action: #selector(toggle))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func show(_ image: UIImage) {
            guard shown.image !== image else { return }
            shown.image = image
            room = .zero
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if room != bounds.size, let image = shown.image, bounds.width > 0, bounds.height > 0, image.size.width > 0, image.size.height > 0 {
                room = bounds.size
                zoomScale = 1
                let scale = min(room.width / image.size.width, room.height / image.size.height)
                shown.frame = CGRect(x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
                contentSize = shown.frame.size
            }
            shown.center = CGPoint(x: max(contentSize.width, bounds.width) / 2, y: max(contentSize.height, bounds.height) / 2)
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { shown }

        @objc private func toggle(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1.01 { setZoomScale(1, animated: true); return }
            let point = tap.location(in: shown), size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}
#endif
