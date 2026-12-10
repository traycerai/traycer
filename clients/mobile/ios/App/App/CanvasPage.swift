import Capacitor
import WebKit

/// The second page a canvas is drawn in (`src/canvas-page.ts`).
///
/// WebKit paints every layer of a page at one density, the page's own scale
/// times the screen's, so a board the canvas shows at 20% is still painted at
/// full size. A page's scale belongs to a whole web view, which is why the
/// moving part of a canvas lives in a web view of its own: this one, under the
/// app's web view and covering it. The app's page is see-through over the
/// canvas and keeps the controls that stay fixed on screen.
///
/// The app's page opens it with `window.open(CanvasPage.address)`, so the two
/// share one script and one page process, and closes it with `close()` when
/// the last canvas is left. The app's web view is see-through only while a
/// canvas is shown, and exactly as Capacitor left it otherwise.
final class CanvasPage: NSObject, WKUIDelegate {
    static let address = "about:blank#traycer-canvas-page"

    /// On an iPad, WebKit enlarges small text in a page it is told is zoomed
    /// out, so a board would lay out differently at each sharpness. This turns
    /// that off in every frame of the canvas page. A phone already enlarges
    /// small text in wide boards today, at every zoom, and must keep doing so.
    private static let iPadTextSize = WKUserScript(
        source: """
        (document.head || document.documentElement).appendChild(document.createElement('style')).textContent =
          '* { -webkit-text-size-adjust: none !important; text-size-adjust: none !important; }';
        """,
        injectionTime: .atDocumentStart,
        forMainFrameOnly: false
    )

    private weak var app: WKWebView?
    /// Capacitor's own UI delegate, which answers everything this one does not.
    private weak var inner: WKUIDelegate?
    private let navigation: SandboxNavigationGuard
    private let ending = PageEnding()
    private(set) var view: WKWebView?
    private var sharpness: CGFloat = 1
    /// The app's web view as it was before it was made see-through: put back
    /// as soon as no canvas is shown.
    private var solidLook: (isOpaque: Bool, background: UIColor?, scrollBackground: UIColor?)?
    /// Where a touch belongs to the canvas, in the app web view's points.
    private var touchAreas: [CGRect] = []
    /// The app's own controls inside those areas, which keep their touches.
    private var touchExclusions: [CGRect] = []
    /// The page's scale its view's size makes WebKit work out (`place`).
    private var pageScale: CGFloat = 1
    /// The app's size the view was last laid out for.
    private var placedFor: CGSize = .zero
    /// The canvas as it was on screen before a change of sharpness, kept over
    /// the page's view until WebKit shows the page at its new scale.
    private var still: UIView?
    /// Runs each frame from a change of the view until it has settled.
    private var settleClock: CADisplayLink?
    private var settleSince: CFTimeInterval = 0
    /// Counts changes of the view and their ends, so the page's answer about
    /// an earlier one, or one already ended, is not taken for the latest.
    private var settleFor = 0
    /// The page has been asked, and has not answered yet.
    private var settleAsked = false
    /// Answers in a row from the page that it is laid out for the view.
    private var settleAnswers = 0
    /// The longest the view takes to settle. Should the page never say it is
    /// laid out for the view (its process busy, or gone), the picture comes
    /// down anyway, the zoom is left as WebKit has it, and the page shows that
    /// way: at its new scale if WebKit got there; at the old one in the new
    /// box, too small or too large, until WebKit catches up; or, where WebKit
    /// left its zoom within 1% of the page's (`fitZoom`), up to that share too
    /// small or too large, a strip at one edge, until the next change of
    /// sharpness or size. A page process that is gone ends the page, picture
    /// and all (`close`).
    private static let settleLimit: CFTimeInterval = 1
    /// Answers, once the page has drawn two frames, with the width the page
    /// lays itself out at. The width is the opener's to set
    /// (`src/canvas-page.ts`), on a resize of the app's page, apart from this
    /// side's own resize.
    private static let laidOut = """
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        return document.documentElement.clientWidth;
        """

    /// Frames in the canvas page answer to the same navigation rule as frames
    /// in the app's own page; this is the delegate that rule wraps.
    private final class PageEnding: NSObject, WKNavigationDelegate {
        var onProcessEnd: (() -> Void)?

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            onProcessEnd?()
        }
    }

    init(app: WKWebView, appOrigin: URL) {
        self.app = app
        inner = app.uiDelegate
        // The canvas page shares the app's page process, so the process ending
        // takes both, and the app's guard reports it.
        navigation = SandboxNavigationGuard(inner: ending, appOrigin: appOrigin, reportsProcessEnd: false)
        super.init()
        app.uiDelegate = self
        // The app reloads from its own page, which must be opaque.
        ending.onProcessEnd = { [weak self] in self?.close() }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // Only the app's own document opens the canvas page: a sandboxed frame
        // has no `allow-popups`, and every other window stays Capacitor's. The
        // address is compared with its percent-encoding taken off: iOS 26's
        // WebKit hands this request over as `about:blank%23traycer-canvas-page`
        // (iOS 27's as written), though the window it opens is `about:blank`
        // with the fragment, scriptable by the app's page, on both. Compared as
        // written, the page never opened on iOS 26, and the canvas was drawn in
        // the app's page.
        guard webView === app, navigationAction.sourceFrame.isMainFrame,
              navigationAction.request.url?.absoluteString.removingPercentEncoding == Self.address
        else {
            return inner?.webView?(webView, createWebViewWith: configuration, for: navigationAction, windowFeatures: windowFeatures)
        }
        close()
        // WebKit's own configuration for the new window is what keeps it in the
        // app's process and gives the app's script its document. Its scripts
        // and message handlers are the app page's (Capacitor's bridge among
        // them), and the canvas page needs none: the app's script does its
        // work. A controller of its own keeps the bridge out of reach of the
        // boards in it.
        let scripts = WKUserContentController()
        if UIDevice.current.userInterfaceIdiom == .pad {
            scripts.addUserScript(Self.iPadTextSize)
        }
        configuration.userContentController = scripts
        let page = WKWebView(frame: webView.bounds, configuration: configuration)
        if #available(iOS 16.4, *) {
            page.isInspectable = webView.isInspectable
        }
        page.navigationDelegate = navigation
        page.uiDelegate = self
        page.isOpaque = false
        page.backgroundColor = .clear
        page.scrollView.backgroundColor = .clear
        page.scrollView.contentInsetAdjustmentBehavior = webView.scrollView.contentInsetAdjustmentBehavior
        page.scrollView.isScrollEnabled = false
        page.scrollView.bounces = false
        // The canvas zooms itself; the page under it is never zoomed by hand.
        page.scrollView.pinchGestureRecognizer?.isEnabled = false
        // Read by assistive technology only once a canvas is shown in it.
        page.accessibilityElementsHidden = true
        // WebKit scrolls a page out of the keyboard's way, which would slide
        // the canvas away from the app's page above it. The app's own web view
        // is kept still the same way by the keyboard plugin (`Keyboard.m`),
        // and the page makes room for the keyboard itself.
        for name in [
            UIResponder.keyboardWillShowNotification,
            UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardWillChangeFrameNotification,
            UIResponder.keyboardDidChangeFrameNotification,
        ] {
            NotificationCenter.default.removeObserver(page, name: name, object: nil)
        }
        // Under the app's page, which draws above it everywhere but the canvas.
        webView.insertSubview(page, at: 0)
        view = page
        sharpness = 1
        place()
        return page
    }

    /// The canvas page called `window.close()`: the canvas was left.
    func webViewDidClose(_ webView: WKWebView) {
        if webView === view { close() } else { inner?.webViewDidClose?(webView) }
    }

    private func close() {
        endSettling()
        placedFor = .zero
        view?.removeFromSuperview()
        view = nil
        touchAreas = []
        touchExclusions = []
        seeThrough(false)
    }

    /// A canvas shown is a canvas with somewhere to be touched: the app's web
    /// view is see-through exactly while there is one, and solid otherwise.
    func setTouchAreas(_ areas: [CGRect], exclusions: [CGRect]) {
        touchAreas = view == nil ? [] : areas
        touchExclusions = exclusions
        seeThrough(!touchAreas.isEmpty)
        readable(touchAreas.contains { area in
            !touchExclusions.contains { $0.contains(area) }
        })
    }

    /// Assistive technology reads the canvas page where a finger can reach
    /// it: not while no canvas is shown, and not while the app's page covers
    /// the whole canvas (an open menu, a sheet, the drawer), as `inert` and
    /// `aria-modal` hide the canvas from it in one page.
    private func readable(_ on: Bool) {
        guard let view, view.accessibilityElementsHidden == on else { return }
        view.accessibilityElementsHidden = !on
        UIAccessibility.post(notification: .layoutChanged, argument: nil)
    }

    private func seeThrough(_ on: Bool) {
        guard let app else { return }
        if on, solidLook == nil {
            solidLook = (app.isOpaque, app.backgroundColor, app.scrollView.backgroundColor)
            app.isOpaque = false
            app.backgroundColor = .clear
            app.scrollView.backgroundColor = .clear
        } else if !on, let look = solidLook {
            solidLook = nil
            app.isOpaque = look.isOpaque
            app.backgroundColor = look.background
            app.scrollView.backgroundColor = look.scrollBackground
        }
    }

    /// `value` is the share of the screen's pixels to paint the page with.
    func setSharpness(_ value: CGFloat) {
        sharpness = min(1, max(0.1, value))
        place()
    }

    /// The app's web view has a new size: rotation, Split View, a new window.
    func appLaidOut() {
        place()
    }

    /// Lays the page's view out `sharpness` times the app's size and enlarges
    /// it by as much, so it covers the app's view exactly. The page is laid
    /// out as wide as the app's in CSS pixels (`src/canvas-page.ts`), so WebKit
    /// fits it into the smaller view by scaling it, and paints it with fewer
    /// pixels. The page works that scale out itself, from the view's size: a
    /// scale sent to it as well could be dropped, and then it would go on
    /// painting at the old one. Once WebKit has shown it, the zoom is fitted
    /// to the box exactly (`fitZoom`).
    private func place() {
        guard let app, let view else { return }
        let size = app.bounds.size
        guard size.width > 0, size.height > 0 else { return }
        // WebKit rounds a view to whole points, and a fraction of one would
        // leave a strip of the screen uncovered. The width is made whole, the
        // scale follows it, and the height is rounded up over the edge.
        let width = (size.width * sharpness).rounded(.up)
        let scale = width / size.width
        let changed = scale != pageScale || size != placedFor
        if changed, size == placedFor { holdStill() }
        pageScale = scale
        placedFor = size
        let bounds = CGRect(x: 0, y: 0, width: width, height: (size.height * scale).rounded(.up))
        view.transform = .identity
        view.bounds = bounds
        view.center = CGPoint(x: bounds.width / scale / 2, y: bounds.height / scale / 2)
        view.transform = CGAffineTransform(scaleX: 1 / scale, y: 1 / scale)
        if changed { settle() }
    }

    /// Until WebKit shows the page at its new scale, a page process round trip
    /// later, the view would show it at the old one: too small after a rise,
    /// too large after a fall. The last picture of the canvas stays up over the
    /// view until then. A change while it is up keeps it. Not on a new size of
    /// the app's view: the picture would be the old size too.
    private func holdStill() {
        guard let app, let view, view.window != nil, still == nil,
              let picture = view.snapshotView(afterScreenUpdates: false)
        else { return }
        picture.bounds = view.bounds
        picture.center = view.center
        picture.transform = view.transform
        picture.isUserInteractionEnabled = false
        picture.accessibilityElementsHidden = true
        app.insertSubview(picture, aboveSubview: view)
        still = picture
    }

    private func settle() {
        settleSince = CACurrentMediaTime()
        settleFor += 1
        settleAsked = false
        settleAnswers = 0
        if settleClock == nil {
            let clock = CADisplayLink(target: self, selector: #selector(checkSettled))
            clock.add(to: .main, forMode: .common)
            settleClock = clock
        }
    }

    /// Each frame after a change of the view, until it has settled: the page
    /// is asked, one question at a time, whether it is laid out for the view,
    /// and settles on its second answer in a row that it is.
    ///
    /// The first answer says the page has the view's new size and the app's
    /// width, from which it works out its own scale. The second is asked once
    /// the first has arrived. By then WebKit has the page's commit at its new
    /// scale, which went before the first answer, and has told the page what
    /// its new zoom shows. The second answer goes after the page's next frame,
    /// which paints that, so the picture comes down on a page that is painted.
    /// Any other answer starts again.
    @objc private func checkSettled() {
        guard let app, let view, CACurrentMediaTime() - settleSince <= Self.settleLimit else { return endSettling() }
        guard !settleAsked else { return }
        settleAsked = true
        let change = settleFor
        let width = app.bounds.width
        view.callAsyncJavaScript(Self.laidOut, arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            guard let self, self.settleFor == change else { return }
            self.settleAsked = false
            guard case .success(let answer) = result, let laidOut = answer as? NSNumber,
                  abs(CGFloat(laidOut.doubleValue) - width) < 1
            else {
                self.settleAnswers = 0
                return
            }
            self.settleAnswers += 1
            guard self.settleAnswers >= 2 else { return }
            if self.fitZoom() { self.endSettling() }
        }
    }

    /// WebKit takes the page's scale for its zoom only when the two differ by
    /// more than 1% (`scalesAreEssentiallyEqual` in `shouldUpdateZoomScale`,
    /// `-[WKWebView _updateScrollViewForTransaction:]`), and the view's
    /// rounding to whole points makes smaller changes: a rotation at 25% on a
    /// phone moves the scale by 0.6%, a zoom from 60% to 60.3% by 0.5%. The
    /// page would then be drawn that much too small or too large in its box, a
    /// strip of the screen uncovered or cut off, until the scale next moved
    /// further. So the zoom is set to the view's own scale, which fits the page
    /// to the box exactly.
    ///
    /// It is set whenever it differs, with no band of its own: a band here,
    /// however near WebKit's, would leave changes that WebKit does not follow
    /// and this would not fit. The page has said it is laid out for the view,
    /// so this is the scale it works out for itself. A scale from this side
    /// within 1% of the page's own is one the page ignores
    /// (`WebPage::scaleFromUIProcess`), and then only where it is drawn moves.
    /// Should the page take it, it takes the scale it was going to. That is not
    /// what left text soft once: there a scale was set from here as the view
    /// changed, before the page had laid itself out for the new size, and the
    /// page refused it. The page's own scale can sit a little off the view's
    /// (0.6% on an iPad at 25% after a pinch from 100%), so the scroll view's
    /// limits are widened to take the write. Returns whether the zoom and the
    /// offset hold what was written, read back.
    private func fitZoom() -> Bool {
        guard let scroll = view?.scrollView else { return false }
        if scroll.zoomScale != pageScale {
            scroll.minimumZoomScale = min(scroll.minimumZoomScale, pageScale)
            scroll.maximumZoomScale = max(scroll.maximumZoomScale, pageScale)
            scroll.setZoomScale(pageScale, animated: false)
        }
        if scroll.contentOffset != .zero { scroll.contentOffset = .zero }
        return abs(scroll.zoomScale - pageScale) <= pageScale * 1e-6 && scroll.contentOffset == .zero
    }

    private func endSettling() {
        settleFor += 1
        settleAsked = false
        settleAnswers = 0
        settleClock?.invalidate()
        settleClock = nil
        still?.removeFromSuperview()
        still = nil
    }

    /// The one rule for who receives a touch: inside a canvas and on none of
    /// the app's controls over it, the canvas page; anywhere else, the app's.
    func target(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let app, let view,
              touchAreas.contains(where: { $0.contains(point) }),
              !touchExclusions.contains(where: { $0.contains(point) })
        else { return nil }
        return view.hitTest(app.convert(point, to: view), with: event)
    }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (inner?.responds(to: aSelector) ?? false)
    }

    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if let inner, inner.responds(to: aSelector) { return inner }
        return super.forwardingTarget(for: aSelector)
    }
}

/// What the app's page tells the canvas page's native side.
@objc(CanvasPagePlugin)
public class CanvasPagePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CanvasPagePlugin"
    public let jsName = "CanvasPage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setTouchAreas", returnType: CAPPluginReturnNone),
        CAPPluginMethod(name: "setSharpness", returnType: CAPPluginReturnNone),
    ]
    weak var page: CanvasPage?

    private static func rects(_ value: JSArray?) -> [CGRect] {
        (value ?? []).compactMap { $0 as? JSObject }.compactMap { area in
            guard let x = area["x"] as? Double, let y = area["y"] as? Double,
                  let width = area["width"] as? Double, let height = area["height"] as? Double
            else { return nil }
            return CGRect(x: x, y: y, width: width, height: height)
        }
    }

    @objc func setTouchAreas(_ call: CAPPluginCall) {
        let areas = Self.rects(call.getArray("areas"))
        let exclusions = Self.rects(call.getArray("exclusions"))
        DispatchQueue.main.async { self.page?.setTouchAreas(areas, exclusions: exclusions) }
    }

    @objc func setSharpness(_ call: CAPPluginCall) {
        guard let sharpness = call.getDouble("sharpness"), sharpness > 0 else { return }
        DispatchQueue.main.async { self.page?.setSharpness(sharpness) }
    }
}
