import Capacitor
import UIKit

/// Ends the keyboard's composition in the app's web view (`src/text-composition.ts`).
/// A press on a streamed tab during a composition moves focus to the tab's
/// other hidden input; WebKit does not end the composition for that on iOS, so
/// the keyboard could keep its marked text and send a later conversion nowhere.
///
/// `unmarkText` is UIKit's own "commit what is marked" call. The view that
/// takes the keyboard's input is found through public UIKit only: the first
/// responder in the web view's subtree that adopts `UITextInput`. Its input
/// delegate (the keyboard) is told the text changed around the call, which is
/// how UIKit asks an app to report an edit the keyboard did not make, so the
/// keyboard drops its candidates and reads the field again.
@objc(TextCompositionPlugin)
public class TextCompositionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TextCompositionPlugin"
    public let jsName = "TextComposition"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "unmarkText", returnType: CAPPluginReturnPromise),
    ]

    @objc func unmarkText(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            // Not guarded on `markedTextRange`: WebKit answers it from editor
            // state that can lag a focus change, and with no composition
            // left WebKit's confirm does nothing.
            if let webView = self?.bridge?.webView,
               let input = Self.firstResponderTextInput(in: webView)
            {
                let keyboard = input.inputDelegate
                keyboard?.textWillChange(input)
                input.unmarkText()
                keyboard?.textDidChange(input)
            }
            call.resolve()
        }
    }

    static func firstResponderTextInput(in view: UIView) -> UITextInput? {
        if view.isFirstResponder, let input = view as? UITextInput {
            return input
        }
        for subview in view.subviews {
            if let input = firstResponderTextInput(in: subview) {
                return input
            }
        }
        return nil
    }
}
