import Capacitor
import UIKit

/// The feedback a long press gives (see `src/haptics.ts`): the impact the
/// system plays as a long press opens a context menu. The generator follows
/// the person's System Haptics setting.
@objc(TouchFeedbackPlugin)
public class TouchFeedbackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TouchFeedbackPlugin"
    public let jsName = "TouchFeedback"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "longPress", returnType: CAPPluginReturnPromise),
    ]

    @objc func longPress(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            call.resolve()
        }
    }
}
