import Intents
import SwiftUI

/// "Traycer" in the share sheet's apps row, and Tracy in its row of people
/// when iOS suggests her. Both open this one sheet; the suggestion only picks
/// Tracy ahead of time.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private let engine = ShareEngine()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.addSubview(engine.webView)
        let intent = extensionContext?.intent as? INSendMessageIntent
        let model = ShareModel(engine: engine, suggestedConversation: intent?.conversationIdentifier)
        let host = UIHostingController(rootView: ShareView(model: model, close: { [weak self] in self?.finish(model) }))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        // A swipe would drop a typed note, or end the extension mid-send.
        isModalInPresentation = true
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        Task { await model.open(items) }
    }

    private func finish(_ model: ShareModel) {
        engine.close()
        if case .sent = model.phase {
            extensionContext?.completeRequest(returningItems: nil)
        } else {
            extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
    }
}
