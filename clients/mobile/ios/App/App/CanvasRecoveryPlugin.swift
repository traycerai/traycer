import Capacitor
import Foundation

/// The canvases on screen and their live boards, as the page last named them,
/// kept by the app for the page that reloads after the page's process ends.
/// iOS ends that process when the page outgrows the memory it may use, and
/// reopening a canvas would load the same boards and end it again, so the
/// reloaded page shows them paused (`src/canvas-recovery.ts`). By canvas, since
/// two can be on screen side by side. In memory only: the app process outlives
/// its page's, and closing the app forgets it.
@objc(CanvasRecoveryPlugin)
public class CanvasRecoveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CanvasRecoveryPlugin"
    public let jsName = "TraycerCanvasRecovery"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "remember", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
    ]

    /// The page's calls come on the bridge's queue, the process end on the main
    /// thread.
    private static let lock = NSLock()
    /// Live boards by canvas (artifact id).
    private static var shown: [String: [String]] = [:]
    private static var beforePageEnded: [String: [String]] = [:]

    /// The app's page process ended: what it showed is kept for the page that
    /// replaces it.
    static func pageProcessEnded() {
        lock.lock()
        defer { lock.unlock() }
        beforePageEnded = shown
        shown = [:]
    }

    /// A canvas on screen and its live boards.
    @objc func remember(_ call: CAPPluginCall) {
        guard let artifactId = call.getString("artifactId"),
              let liveBoards = call.getArray("liveBoards")?.compactMap({ $0 as? String })
        else {
            call.reject("artifactId and liveBoards are required")
            return
        }
        Self.lock.lock()
        Self.shown[artifactId] = liveBoards
        Self.lock.unlock()
        call.resolve()
    }

    /// A canvas left the screen.
    @objc func forget(_ call: CAPPluginCall) {
        guard let artifactId = call.getString("artifactId") else {
            call.reject("artifactId is required")
            return
        }
        Self.lock.lock()
        Self.shown.removeValue(forKey: artifactId)
        Self.lock.unlock()
        call.resolve()
    }

    /// What the page showed before the process ended, once, and the memory
    /// pressure now: the page reads both before its first render, so a page
    /// reloaded under pressure starts stepped back.
    @objc func take(_ call: CAPPluginCall) {
        Self.lock.lock()
        let canvases = Self.beforePageEnded
        Self.beforePageEnded = [:]
        Self.lock.unlock()
        call.resolve([
            "canvases": canvases.map { ["artifactId": $0.key, "liveBoards": $0.value] },
            "pressure": CrashReporting.currentMemoryPressure(),
        ])
    }
}
