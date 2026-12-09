import Capacitor
import Foundation

/// The canvas on screen and its live boards, as the page last named them, kept
/// by the app for the page that reloads after the page's process ends. iOS ends
/// that process when the page outgrows the memory it may use, and reopening the
/// canvas would load the same boards and end it again, so the reloaded page
/// shows them paused (`src/canvas-recovery.ts`). In memory only: the app
/// process outlives its page's, and closing the app forgets it.
@objc(CanvasRecoveryPlugin)
public class CanvasRecoveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CanvasRecoveryPlugin"
    public let jsName = "TraycerCanvasRecovery"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "remember", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
    ]

    private struct ShownCanvas {
        let artifactId: String
        let liveBoards: [String]
    }

    /// The page's calls come on the bridge's queue, the process end on the main
    /// thread.
    private static let lock = NSLock()
    private static var shown: ShownCanvas?
    private static var beforePageEnded: ShownCanvas?

    /// The app's page process ended: what it last showed is kept for the page
    /// that replaces it.
    static func pageProcessEnded() {
        lock.lock()
        defer { lock.unlock() }
        beforePageEnded = shown
        shown = nil
    }

    /// The canvas on screen, or none.
    @objc func remember(_ call: CAPPluginCall) {
        let canvas = call.getObject("canvas")
        let artifactId = canvas?["artifactId"] as? String
        let liveBoards = (canvas?["liveBoards"] as? [Any])?.compactMap { $0 as? String }
        Self.lock.lock()
        Self.shown = artifactId.flatMap { id in liveBoards.map { ShownCanvas(artifactId: id, liveBoards: $0) } }
        Self.lock.unlock()
        call.resolve()
    }

    /// What the page showed before the process ended, once.
    @objc func take(_ call: CAPPluginCall) {
        Self.lock.lock()
        let canvas = Self.beforePageEnded
        Self.beforePageEnded = nil
        Self.lock.unlock()
        guard let canvas else {
            call.resolve(["canvas": NSNull()])
            return
        }
        call.resolve(["canvas": ["artifactId": canvas.artifactId, "liveBoards": canvas.liveBoards]])
    }
}
