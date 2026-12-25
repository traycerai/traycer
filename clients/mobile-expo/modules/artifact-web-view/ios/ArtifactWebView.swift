import ExpoModulesCore
import WebKit

/// Holds one viewer page. The page draws the artifact in sandboxed frames and
/// answers their file requests, which arrive under `traycer-artifact:`.
final class ArtifactWebView: ExpoView, WKNavigationDelegate, WKUIDelegate {
  let onMessage = EventDispatcher()
  let onEnded = EventDispatcher()

  private let files = ArtifactSchemeHandler()
  private let document = ViewerDocumentHandler()
  private let messages = ViewerMessageHandler()
  private let webView: WKWebView

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.setURLSchemeHandler(files, forURLScheme: ArtifactSchemeHandler.scheme)
    configuration.setURLSchemeHandler(document, forURLScheme: ViewerDocumentHandler.scheme)
    configuration.userContentController.add(messages, name: ViewerMessageHandler.name)
    configuration.websiteDataStore = .nonPersistent()
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = []
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)

    clipsToBounds = true
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.allowsLinkPreview = false
    webView.isFindInteractionEnabled = true
    webView.navigationDelegate = self
    webView.uiDelegate = self
    #if DEBUG
    webView.isInspectable = true
    #endif
    addSubview(webView)

    messages.onApp = { [weak self] message in
      self?.onMessage(["message": message])
    }
    messages.onFile = { [weak self] reply in
      self?.files.respond(reply)
    }
    files.onRequest = { [weak self] request in
      self?.call("window.viewer.request(value)", with: request)
    }
    files.onCancel = { [weak self] requestId in
      self?.call("window.viewer.cancel(value)", with: requestId)
    }
  }

  deinit {
    webView.configuration.userContentController.removeScriptMessageHandler(forName: ViewerMessageHandler.name)
    webView.stopLoading()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    webView.frame = bounds
  }

  func load(_ page: String) {
    guard page != document.page else { return }
    document.page = page
    webView.load(URLRequest(url: ViewerDocumentHandler.address))
  }

  func setScrolls(_ scrolls: Bool) {
    webView.scrollView.isScrollEnabled = scrolls
    webView.scrollView.bounces = scrolls
  }

  func send(_ message: String) {
    call("window.viewer.receive(value)", with: message)
  }

  func find() {
    webView.findInteraction?.presentFindNavigator(showingReplace: false)
  }

  /// Writes what the page looks like now to a file. A long page is taken at
  /// less than full detail, so that its picture stays a few megabytes.
  func snapshot(_ promise: Promise) {
    let size = bounds.size
    guard size.width > 0, size.height > 0 else {
      promise.reject("ERR_SNAPSHOT", "The page is not on screen.")
      return
    }
    let scale = traitCollection.displayScale
    let pixels = size.width * size.height * scale * scale
    let configuration = WKSnapshotConfiguration()
    configuration.snapshotWidth = NSNumber(
      value: Double(size.width * min(1, (8_000_000 / pixels).squareRoot())))
    webView.takeSnapshot(with: configuration) { image, error in
      guard let data = image?.jpegData(compressionQuality: 0.88) else {
        promise.reject("ERR_SNAPSHOT", error?.localizedDescription ?? "No picture.")
        return
      }
      let file = FileManager.default.temporaryDirectory
        .appendingPathComponent(UUID().uuidString)
        .appendingPathExtension("jpg")
      do {
        try data.write(to: file, options: .atomic)
        promise.resolve(file.absoluteString)
      } catch {
        promise.reject("ERR_SNAPSHOT", error.localizedDescription)
      }
    }
  }

  private func call(_ script: String, with value: Any) {
    webView.callAsyncJavaScript(script, arguments: ["value": value], in: nil, in: .page, completionHandler: nil)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let viewer = navigationAction.request.url?.scheme == ViewerDocumentHandler.scheme
    let main = navigationAction.targetFrame?.isMainFrame ?? true
    decisionHandler(viewer == main ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    nil
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    files.reset()
    document.page = nil
    onEnded()
  }
}

/// Every frame can reach a message handler, so only the viewer page itself is
/// heard: an artifact's own scripts must not speak for the app.
private final class ViewerMessageHandler: NSObject, WKScriptMessageHandler {
  static let name = "traycer"
  var onApp: ((String) -> Void)?
  var onFile: (([String: Any]) -> Void)?

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame,
          message.frameInfo.securityOrigin.protocol == ViewerDocumentHandler.scheme else { return }
    if let text = message.body as? String {
      onApp?(text)
    } else if let reply = message.body as? [String: Any] {
      onFile?(reply)
    }
  }
}

/// Serves the viewer page. A page of its own origin can frame
/// `traycer-artifact:` documents, which `loadHTMLString` pages cannot rely on,
/// and `localhost` makes it a secure context, which `crypto.randomUUID` needs.
private final class ViewerDocumentHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "traycer-viewer"
  static let address = URL(string: "traycer-viewer://localhost/")!
  var page: String?

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard urlSchemeTask.request.url == Self.address, let page,
          let response = HTTPURLResponse(
            url: Self.address, statusCode: 200, httpVersion: nil,
            headerFields: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"]
          ) else {
      urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
      return
    }
    urlSchemeTask.didReceive(response)
    urlSchemeTask.didReceive(Data(page.utf8))
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}
