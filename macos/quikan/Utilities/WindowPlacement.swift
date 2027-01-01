import AppKit

enum WindowPlacement {
    static let cascadeOffset: CGFloat = 29

    /// Returns the top-left origin one cascade step down-right from the
    /// reference window. Off screen, it wraps back to the screen's top-left
    /// and keeps stacking.
    static func cascadedTopLeft(from reference: NSRect, windowSize: NSSize, visibleFrame: NSRect) -> NSPoint {
        let x = max(reference.minX + cascadeOffset, visibleFrame.minX)
        let y = min(reference.maxY - cascadeOffset, visibleFrame.maxY)
        let fitsRight = x + windowSize.width <= visibleFrame.maxX
        let fitsBottom = y - windowSize.height >= visibleFrame.minY
        if fitsRight, fitsBottom {
            return NSPoint(x: x, y: y)
        }
        return NSPoint(x: visibleFrame.minX, y: visibleFrame.maxY)
    }
}
