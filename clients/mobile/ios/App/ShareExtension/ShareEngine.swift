import UIKit
import WebKit

/// Why a share did not go out (`src/share/share-failure.ts`).
struct ShareFailure: Error, Decodable {
    enum Code: String, Decodable {
        case signIn = "sign-in"
        case tracyOff = "tracy-off"
        case noAccess = "no-access"
        case offline
        case refused
        case unconfirmed
    }

    let code: Code
    let message: String
}

/// The app's own connection and message code, run in a web view nobody sees
/// (`src/share/share-page.ts`). It reaches the keychain and the network
/// through this class only, and loads nothing from anywhere.
@MainActor
final class ShareEngine: NSObject {
    private struct Answer<Value: Decodable>: Decodable {
        let value: Value?
        let code: ShareFailure.Code?
        let message: String?
    }

    struct Empty: Decodable {}

    let webView: WKWebView
    private let http = ShareHTTP()
    private var ready: Task<Void, Error>?
    private var loaded: CheckedContinuation<Void, Error>?

    override init() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
        super.init()
        webView.isUserInteractionEnabled = false
        webView.accessibilityElementsHidden = true
        webView.alpha = 0.01
        webView.navigationDelegate = self
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "traycerShare")
    }

    /// WebKit keeps the message handler, and it this engine, until this.
    func close() {
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.navigationDelegate = nil
        webView.stopLoading()
    }

    func call<Value: Decodable>(_ name: String, _ input: [String: Any]) async throws -> Value {
        if ready == nil { ready = Task { try await self.load() } }
        let data: Data
        do {
            try await ready?.value
            let result = try await webView.callAsyncJavaScript(
                "return await window.traycerShare.call(input)",
                arguments: ["input": input.merging(["name": name]) { $1 }],
                in: nil,
                contentWorld: .page)
            data = Data((result as? String ?? "").utf8)
        } catch {
            ready = nil
            throw ShareFailure(code: .unconfirmed, message: "Something went wrong. Try again.")
        }
        let answer = try? JSONDecoder().decode(Answer<Value>.self, from: data)
        if let code = answer?.code { throw ShareFailure(code: code, message: answer?.message ?? "") }
        guard let value = answer?.value else {
            throw ShareFailure(code: .unconfirmed, message: "Something went wrong. Try again.")
        }
        return value
    }

    private func load() async throws {
        guard let url = Bundle.main.url(forResource: "share", withExtension: "js") else {
            throw URLError(.fileDoesNotExist)
        }
        let script = try String(contentsOf: url, encoding: .utf8)
        try await withCheckedThrowingContinuation { continuation in
            loaded = continuation
            // The app page's own origin, which WebKit lets use its cryptography.
            webView.loadHTMLString("<!doctype html><title></title>", baseURL: URL(string: "http://localhost/"))
        }
        _ = try await webView.evaluateJavaScript(script + "\n;true")
    }
}

extension ShareEngine: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded?.resume()
        loaded = nil
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loaded?.resume(throwing: error)
        loaded = nil
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) {
        loaded?.resume(throwing: error)
        loaded = nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = nil
        loaded?.resume(throwing: URLError(.cancelled))
        loaded = nil
    }
}

extension ShareEngine: WKScriptMessageHandlerWithReply {
    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else {
            return (nil, "Unknown message")
        }
        do {
            if kind == "http" { return (try await http.send(body), nil) }
            guard let item = (body["key"] as? String).flatMap(SharedItem.init(rawValue:)) else {
                return (nil, "Unknown item")
            }
            let keychain = SharedKeychain.shared
            switch kind {
            case "get":
                return (try keychain.read(item) ?? NSNull(), nil)
            case "set":
                guard let value = body["value"] as? String else { return (nil, "Missing value") }
                try keychain.write(item, value)
                return (NSNull(), nil)
            case "replace":
                guard let value = body["value"] as? String, let expected = body["expected"] as? String else {
                    return (nil, "Missing value")
                }
                return (try keychain.replace(item, expected: expected, with: value), nil)
            default:
                return (nil, "Unknown message")
            }
        } catch {
            return (nil, "The request was not answered")
        }
    }
}

/// One request at a time as the script asks for it, sent once. A redirect is
/// the answer and is never followed, since these requests carry the sign-in.
private final class ShareHTTP: NSObject, URLSessionTaskDelegate {
    private lazy var session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)

    func send(_ body: [String: Any]) async throws -> [String: Any] {
        guard let url = (body["url"] as? String).flatMap(URL.init(string:)) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = body["method"] as? String
        for (name, value) in body["headers"] as? [String: String] ?? [:] {
            request.setValue(value, forHTTPHeaderField: name)
        }
        request.httpBody = (body["data"] as? String).map { Data($0.utf8) }
        let (data, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for (name, value) in response.allHeaderFields {
            if let name = name as? String, let value = value as? String { headers[name] = value }
        }
        return [
            "status": response.statusCode, "headers": headers,
            "text": String(decoding: data, as: UTF8.self),
        ]
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}
