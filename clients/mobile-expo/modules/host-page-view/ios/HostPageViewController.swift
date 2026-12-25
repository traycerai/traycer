import Network
import UIKit
import WebKit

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
  /// The first document load has finished or failed.
  private var firstLoadSettled = false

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
    webView.load(URLRequest(url: url))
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
       let moved = LoopbackAddress.atLocalhost(components)?.url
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
    navigationFailed(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    navigationFailed(error)
  }

  // A failed first load closes the view. Later failures belong to the page.
  private func navigationFailed(_ error: Error) {
    // A navigation the page replaced is not a verdict on the first load.
    let failure = error as NSError
    guard !closed, !firstLoadSettled,
       !(failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled)
    else { return }
    firstLoadSettled = true
    close(reason: "failed")
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    firstLoadSettled = true
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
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
