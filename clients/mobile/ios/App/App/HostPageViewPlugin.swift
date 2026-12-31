import Capacitor
import Network
import UIKit
import WebKit

/// The IP-literal hosts that name the computer's loopback, or the unspecified
/// address a server listening on every interface prints. WebKit sends them
/// around the proxy, so the view loads them at `localhost` instead.
private let hostsLoadedAtLocalhost: Set<String> = ["127.0.0.1", "::1", "[::1]", "0.0.0.0", "::", "[::]"]

/// `components` with an IP-literal loopback or unspecified host moved to
/// `localhost` on the same port, or `nil` for any other host.
private func atLocalhost(_ components: URLComponents) -> URLComponents? {
    guard let host = components.host?.lowercased(), hostsLoadedAtLocalhost.contains(host) else { return nil }
    var moved = components
    moved.host = "localhost"
    return moved
}

/// Opens a page a host serves on its own loopback in a web view of its own, at
/// the page's exact origin (`src/host-page-view.ts`; the Android twin is
/// `HostPageViewPlugin.java`). The view's data store is non-persistent and its
/// own, so nothing the page stores outlives the view or reaches another one,
/// and its loopback traffic goes to an in-app proxy (`HostPageProxy.swift`)
/// that only this view holds the credentials for. WebKit applies a data
/// store's proxy settings from iOS 18; below that the action is not offered.
///
/// WebKit sends an IP-literal host (`127.0.0.1`, `[::1]`, and the `0.0.0.0`
/// and `[::]` a server listening on every interface prints) direct, around the
/// proxy, so a page on one opens at `localhost` on the same port, and so does
/// every later main-frame navigation to one (`HostPageViewController`).
/// `viewOpened` carries the URL the view loads; `src/host-page-view.ts` maps
/// that origin's connections back to the page's own host.
///
/// One view at a time: opening another closes the open one first. `open`
/// resolves when its view closes, with why it closed.
@objc(HostPageViewPlugin)
public class HostPageViewPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HostPageViewPlugin"
    public let jsName = "HostPageView"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "accept", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refuse", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
    ]

    /// The page as the web view loads it: an IP-literal loopback or unspecified host moves to `localhost`.
    private struct Page {
        let url: URL

        init?(_ text: String?) {
            guard let text, let components = URLComponents(string: text), components.scheme == "http",
                  let host = components.host, !host.isEmpty,
                  let url = (atLocalhost(components) ?? components).url else { return nil }
            self.url = url
        }
    }

    private final class OpenView {
        let id: String
        let proxy: HostPageProxy
        let call: CAPPluginCall
        var controller: HostPageViewController?
        var closing = false

        init(id: String, proxy: HostPageProxy, call: CAPPluginCall) {
            self.id = id
            self.proxy = proxy
            self.call = call
        }
    }

    /// The failure an open's caller shows.
    private static let openFailed = "The page could not be opened"

    /// An open that another open or a close overtook before it started: it closed.
    private static func resolveUnopened(_ call: CAPPluginCall) {
        call.resolve(["viewId": "", "reason": "closed"])
    }

    /// Main thread only.
    private var current: OpenView?
    private var pending: CAPPluginCall?
    private let connectionsLock = NSLock()
    /// Written on the main thread, read from the bridge's.
    private var connections: [Int: HostPageProxy.Connection] = [:]
    private var backgroundObserver: NSObjectProtocol?

    override public func load() {
        // Leaving the app ends the view, and an open still starting with it.
        backgroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            if let pending = self.pending { HostPageViewPlugin.resolveUnopened(pending) }
            self.pending = nil
            self.closeCurrent(reason: "background")
        }
    }

    @objc func capabilities(_ call: CAPPluginCall) {
        // WebKit does not send a `*.localhost` name to the proxy.
        if #available(iOS 18.0, *) {
            call.resolve(["supported": true, "localhostSubdomains": false])
        } else {
            call.resolve(["supported": false, "localhostSubdomains": false])
        }
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let page = Page(call.getString("url")) else {
            call.reject(HostPageViewPlugin.openFailed)
            return
        }
        DispatchQueue.main.async {
            if self.current == nil {
                self.launch(call, page: page)
                return
            }
            if let pending = self.pending { HostPageViewPlugin.resolveUnopened(pending) }
            self.pending = call
            self.closeCurrent(reason: "closed")
        }
    }

    @objc func accept(_ call: CAPPluginCall) {
        onConnection(call) { $0.accept() }
    }

    /// The host refused or the tunnel failed: the page's connection closes with no response.
    @objc func refuse(_ call: CAPPluginCall) {
        onConnection(call) { $0.reset() }
    }

    /// Resolves once the bytes are written to the web view's socket: the drain acknowledgement.
    @objc func write(_ call: CAPPluginCall) {
        guard let connection = connection(call), let text = call.getString("data"), let data = Data(base64Encoded: text) else {
            call.reject("No such connection")
            return
        }
        connection.proxyQueue.async {
            connection.write(data) { written in
                if written { call.resolve() } else { call.reject("Connection closed") }
            }
        }
    }

    @objc func consumed(_ call: CAPPluginCall) {
        let slices = call.getInt("slices") ?? 1
        onConnection(call) { $0.consumed(slices) }
    }

    @objc func end(_ call: CAPPluginCall) {
        onConnection(call) { $0.endOutbound() }
    }

    /// A refusal targets one view. Sign-out also cancels any pending open.
    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let target = call.getString("viewId") {
                if self.current?.id == target { self.closeCurrent(reason: "host-closed") }
            } else {
                if let pending = self.pending { HostPageViewPlugin.resolveUnopened(pending) }
                self.pending = nil
                self.closeCurrent(reason: "closed")
            }
            call.resolve()
        }
    }

    private func connection(_ call: CAPPluginCall) -> HostPageProxy.Connection? {
        guard let id = call.getInt("connectionId") else { return nil }
        connectionsLock.lock()
        defer { connectionsLock.unlock() }
        return connections[id]
    }

    private func onConnection(_ call: CAPPluginCall, _ action: @escaping (HostPageProxy.Connection) -> Void) {
        if let connection = connection(call) {
            connection.proxyQueue.async { action(connection) }
        }
        call.resolve()
    }

    private func launch(_ call: CAPPluginCall, page: Page) {
        guard #available(iOS 18.0, *) else {
            call.reject(HostPageViewPlugin.openFailed)
            return
        }
        // An open that reaches here after the app left has nothing to show on.
        if UIApplication.shared.applicationState == .background {
            HostPageViewPlugin.resolveUnopened(call)
            return
        }
        let viewId = UUID().uuidString
        let proxy: HostPageProxy
        do {
            proxy = try HostPageProxy(events: proxyEvents(viewId: viewId))
        } catch {
            call.reject(HostPageViewPlugin.openFailed)
            launchPending()
            return
        }
        let view = OpenView(id: viewId, proxy: proxy, call: call)
        current = view
        proxy.start { [weak self, weak view] port in
            DispatchQueue.main.async {
                guard let self, let view, self.current === view, !view.closing else { return }
                guard let port, let presenter = self.bridge?.viewController else {
                    self.failedToStart(view)
                    return
                }
                let controller = HostPageViewController(url: page.url, proxy: view.proxy, port: port) { [weak self, weak view] reason in
                    guard let self, let view else { return }
                    self.finished(view, reason: reason)
                }
                view.controller = controller
                let navigation = UINavigationController(rootViewController: controller)
                navigation.modalPresentationStyle = .fullScreen
                self.notifyListeners("viewOpened", data: ["viewId": view.id, "url": page.url.absoluteString])
                presenter.present(navigation, animated: true)
            }
        }
    }

    /// The events of `viewId`'s proxy. Its `connection` and `closed` events both
    /// hop to the main thread, in the order the proxy raised them, so a
    /// connection is published before it is closed, or never.
    private func proxyEvents(viewId: String) -> HostPageProxy.Events {
        HostPageProxy.Events(
            connection: { [weak self] connection in
                DispatchQueue.main.async {
                    guard let self, let view = self.current, view.id == viewId, !view.closing else {
                        connection.proxyQueue.async { connection.reset() }
                        return
                    }
                    self.connectionsLock.lock()
                    self.connections[connection.id] = connection
                    self.connectionsLock.unlock()
                    self.notifyListeners("connection", data: [
                        "viewId": viewId,
                        "connectionId": connection.id,
                        "host": connection.target.host,
                        "port": connection.target.port,
                    ])
                }
            },
            data: { [weak self] connection, data in
                self?.notifyListeners("data", data: [
                    "connectionId": connection.id,
                    "data": data.base64EncodedString(),
                ])
            },
            end: { [weak self] connection in
                self?.notifyListeners("end", data: ["connectionId": connection.id])
            },
            closed: { [weak self] connection, orderly in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.connectionsLock.lock()
                    let published = self.connections.removeValue(forKey: connection.id) != nil
                    self.connectionsLock.unlock()
                    if published {
                        self.notifyListeners("connectionClosed", data: [
                            "connectionId": connection.id,
                            "orderly": orderly,
                        ])
                    }
                }
            }
        )
    }

    /// Main thread.
    private func closeCurrent(reason: String) {
        guard let view = current, !view.closing else { return }
        view.closing = true
        view.proxy.close()
        if let controller = view.controller {
            controller.close(reason: reason)
        } else {
            finished(view, reason: reason)
        }
    }

    /// The view is gone, whatever ended it. Main thread.
    private func finished(_ view: OpenView, reason: String) {
        guard current === view else { return }
        view.closing = true
        view.controller = nil
        // Publish socket closes before resolving the view.
        view.proxy.close { [weak self] in
            guard let self, self.current === view else { return }
            self.current = nil
            var result: [String: Any] = ["viewId": view.id, "reason": reason]
            if reason == "first-load-failed" {
                result["reason"] = "failed"
                result["firstLoadFailed"] = true
            } else if reason == "host-closed" {
                result["reason"] = "closed"
                result["closedByRequest"] = true
            }
            self.notifyListeners("viewClosed", data: result)
            view.call.resolve(result)
            self.launchPending()
        }
    }

    /// The proxy did not start, or there is nothing to present on. Main thread.
    private func failedToStart(_ view: OpenView) {
        guard current === view else { return }
        current = nil
        view.proxy.close()
        view.call.reject(HostPageViewPlugin.openFailed)
        launchPending()
    }

    /// Main thread.
    private func launchPending() {
        guard let next = pending else { return }
        pending = nil
        guard let page = Page(next.getString("url")) else {
            next.reject(HostPageViewPlugin.openFailed)
            return
        }
        launch(next, page: page)
    }
}

/// The full-screen page, with the system close button. Its data store is
/// created for it and dropped with it; its loopback traffic goes to the view's
/// proxy with the view's credentials. Leaving the app closes it.
final class HostPageViewController: UIViewController, WKNavigationDelegate {
    private let url: URL
    private let proxy: HostPageProxy
    private let port: UInt16
    private let onClose: (String) -> Void
    private var webView: WKWebView?
    private var closed = false
    private enum FirstDocument {
        case provisional
        case receiving(WKNavigation)
        case settled
    }
    private var firstDocument = FirstDocument.provisional
    private var openingNavigation: WKNavigation?

    init(url: URL, proxy: HostPageProxy, port: UInt16, onClose: @escaping (String) -> Void) {
        self.url = url
        self.proxy = proxy
        self.port = port
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .close,
            primaryAction: UIAction { [weak self] _ in self?.close(reason: "dismissed") }
        )
        let configuration = WKWebViewConfiguration()
        let store = WKWebsiteDataStore.nonPersistent()
        if #available(iOS 18.0, *), let endpointPort = NWEndpoint.Port(rawValue: port) {
            var proxyConfiguration = ProxyConfiguration(
                httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: endpointPort)
            )
            // WebKit sends it after the proxy's 407, and answers no challenge
            // of the proxy's on its own.
            proxyConfiguration.applyCredential(username: proxy.user, password: proxy.password)
            // `localhost` only; everything else goes direct.
            proxyConfiguration.matchDomains = ["localhost"]
            store.proxyConfigurations = [proxyConfiguration]
        }
        configuration.websiteDataStore = store
        let webView = WKWebView(frame: view.bounds, configuration: configuration)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        view.addSubview(webView)
        self.webView = webView
        openingNavigation = webView.load(URLRequest(url: url))
    }

    /// A navigation the page starts to an IP-literal loopback or unspecified
    /// host would go around the proxy, to this phone, so it loads at
    /// `localhost` instead, as the first load does. Main frame only: a
    /// frame's own load cannot be replaced from here. GET only: the action's
    /// request usually carries no body, so a reloaded POST would submit an
    /// empty form; any other method goes on as it was.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard navigationAction.targetFrame?.isMainFrame == true,
              (navigationAction.request.httpMethod ?? "GET").uppercased() == "GET",
              let target = navigationAction.request.url, target.scheme == "http",
              let components = URLComponents(url: target, resolvingAgainstBaseURL: false),
              let moved = atLocalhost(components)?.url
        else {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        // The page's own request, headers kept: only the host moves.
        var request = navigationAction.request
        request.url = moved
        webView.load(request)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(navigation, error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(navigation, error)
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        openingNavigation = nil
    }

    // A failed first load closes the view. Later failures belong to the page.
    private func navigationFailed(_ navigation: WKNavigation?, _ error: Error) {
        guard !closed else { return }
        let failure = error as NSError
        let cancelled = failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled
        switch firstDocument {
        case .provisional:
            guard !cancelled else { return }
            let original = navigation != nil && navigation === openingNavigation
            close(reason: original ? "first-load-failed" : "failed")
        case .receiving(let document):
            guard navigation === document else { return }
            firstDocument = .settled
            if !cancelled { close(reason: "failed") }
        case .settled:
            return
        }
    }

    // Commit starts content delivery. Until it finishes, a broken response
    // can still leave this document incomplete. A later link owns its errors.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        openingNavigation = nil
        if case .provisional = firstDocument, let navigation {
            firstDocument = .receiving(navigation)
        } else {
            firstDocument = .settled
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if case .receiving(let document) = firstDocument, navigation !== document { return }
        firstDocument = .settled
        openingNavigation = nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        CrashReporting.reportWebContentProcessEnded(.hostPage)
        close(reason: "failed")
    }

    func close(reason: String) {
        guard !closed else { return }
        closed = true
        webView?.stopLoading()
        let finish = { [onClose] in onClose(reason) }
        if let presenter = navigationController?.presentingViewController {
            presenter.dismiss(animated: reason == "dismissed", completion: finish)
        } else {
            finish()
        }
    }
}
