import UIKit
import WebKit

/// The app's web view, with a "Quote" item in the text-selection edit menu.
///
/// On a phone a selection is built by a long press and handle drag, which
/// raises no `mouseup`, so the GUI's floating quote button (armed on release)
/// never appears; the system edit menu is the affordance instead. Since iOS 16
/// WKWebView builds that menu through `buildMenu(with:)`, so one override adds
/// the item beside Copy and Look Up. Tapping it tells the page, which reads the
/// selection itself and applies the same rules the desktop button does: the
/// native side never sees the selected text. On iOS 15 the override is not
/// consulted and the menu stays the system's.
///
/// The item cannot be shown only for quotable selections: the menu is built
/// synchronously, and whether a selection is quotable is a question only the
/// page can answer. An unquotable one quotes nothing.
///
/// It is also where the canvas page under it (`CanvasPage.swift`) is handed
/// the touches that are its own, told when this view changes size, and put
/// after this page for assistive technology.
final class QuoteEditMenuWebView: WKWebView {
    /// Set by the bridge controller to raise the page's quote request event
    /// (`traycerQuoteSelection`, `use-native-quote-request.ts` in gui-app).
    var onQuoteRequested: (() -> Void)?

    /// The view a touch belongs to when it is not this page's: the canvas page
    /// under it (`CanvasPage.swift`), or `nil` for this page.
    var touchTarget: ((CGPoint, UIEvent?) -> UIView?)?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        touchTarget?(point, event) ?? super.hitTest(point, with: event)
    }

    /// Called after this view lays out at a new size, so the canvas page
    /// under it can follow at once.
    var onLayout: (() -> Void)?

    /// The canvas page under this page (`CanvasPage.swift`), which assistive
    /// technology reads after this page's own content: in one page the app's
    /// controls come before the canvas they sit over. It lies under this
    /// page's content, so without this it would be read first. While the
    /// canvas page hides itself from assistive technology it is left out: a
    /// view listed here is read whether it hides itself or not. So is any
    /// other view that hides itself, as the canvas page's still picture
    /// does while it is up.
    var readLast: (() -> UIView?)?

    override var accessibilityElements: [Any]? {
        get {
            guard let last = readLast?() else { return super.accessibilityElements }
            let own = subviews.filter { $0 !== last && !$0.accessibilityElementsHidden }
            return last.accessibilityElementsHidden ? own : own + [last]
        }
        set { super.accessibilityElements = newValue }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        onLayout?()
    }

    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        // Only the selection menu: the app's other responders build no menus.
        guard builder.system == .context else { return }
        let quote = UIAction(
            title: NSLocalizedString("Quote", comment: "Edit-menu item quoting the selected text into the reply"),
            image: UIImage(systemName: "text.quote")
        ) { [weak self] _ in
            self?.onQuoteRequested?()
        }
        let menu = UIMenu(options: .displayInline, children: [quote])
        if builder.menu(for: .standardEdit) != nil {
            builder.insertSibling(menu, afterMenu: .standardEdit)
        } else {
            builder.insertChild(menu, atStartOfMenu: .root)
        }
    }
}
