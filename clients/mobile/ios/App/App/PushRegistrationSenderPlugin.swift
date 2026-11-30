import Capacitor
import Foundation
import UIKit

/// Sends the phone's push-token calls to authn (see
/// `src/push-registration-sender.ts`), one request at a time, and sends the
/// registration the web layer staged when the app goes to the background.
///
/// The web layer stages the registration the phone wants as soon as a Push
/// switch changes, and sends it itself after a short coalescing delay while
/// the app stays in the foreground. If the app leaves the foreground first,
/// the WebView may be frozen before that send runs; this plugin is not, so it
/// sends what is staged here, after any request already on the wire, and only
/// if it is not that request or one authn has just accepted. A staged request
/// is tried once per background stay, so a failure never loops; the web layer
/// retries on the next foreground.
///
/// While a request is out or waiting, a background task keeps iOS from
/// suspending the app under it, and it ends once the queue is idle or iOS asks
/// for the time back. The bearer lives in memory only.
@objc(PushRegistrationSenderPlugin)
public class PushRegistrationSenderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PushRegistrationSenderPlugin"
    public let jsName = "PushRegistrationSender"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stage", returnType: CAPPluginReturnPromise),
    ]

    private struct Request: Equatable {
        let url: URL
        let bearer: String
        let body: String

        init?(url: String?, bearer: String?, body: String?) {
            guard let url, let parsed = URL(string: url), let bearer, !bearer.isEmpty, let body else {
                return nil
            }
            self.url = parsed
            self.bearer = bearer
            self.body = body
        }
    }

    private struct Item {
        let request: Request
        /// The web layer's call, or `nil` for the background send of the staged request.
        let call: CAPPluginCall?
    }

    /// Redirects are answers, not detours: the web layer's fetch uses
    /// `redirect: "manual"`, and a 3xx reaches it as a failed call.
    private final class RefuseRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    /// The web layer's own limit for these calls (`PUSH_TOKEN_FETCH_TIMEOUT_MS`).
    private static let requestTimeout: TimeInterval = 10

    // Everything below is read and written on the main queue only.
    private var staged: Request?
    private var stagedSentInBackground = false
    /// The last request authn accepted, until another one starts.
    private var delivered: Request?
    private var queue: [Item] = []
    private var inFlight: Request?
    private var backgrounded = false
    private var task: UIBackgroundTaskIdentifier = .invalid
    private var observers: [NSObjectProtocol] = []

    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = Self.requestTimeout
        configuration.timeoutIntervalForResource = Self.requestTimeout
        return URLSession(configuration: configuration, delegate: RefuseRedirects(), delegateQueue: nil)
    }()

    override public func load() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.enterBackground()
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.enterForeground()
        })
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let request = Request(url: call.getString("url"), bearer: call.getString("bearer"), body: call.getString("body")) else {
            call.reject("url, bearer and body are required")
            return
        }
        DispatchQueue.main.async {
            self.queue.append(Item(request: request, call: call))
            self.pump()
        }
    }

    @objc func stage(_ call: CAPPluginCall) {
        var request: Request?
        if let object = call.getObject("request") {
            guard let parsed = Request(url: object["url"] as? String, bearer: object["bearer"] as? String, body: object["body"] as? String) else {
                call.reject("request needs url, bearer and body")
                return
            }
            request = parsed
        }
        DispatchQueue.main.async {
            if self.staged != request {
                self.staged = request
                self.stagedSentInBackground = false
            }
            self.enqueueStagedIfDue()
            self.pump()
            call.resolve()
        }
    }

    private func enterBackground() {
        backgrounded = true
        enqueueStagedIfDue()
        pump()
    }

    private func enterForeground() {
        backgrounded = false
        stagedSentInBackground = false
    }

    /// In the background, queues the staged request unless it is already on
    /// the wire or waiting, authn accepted it, or it was tried this stay.
    private func enqueueStagedIfDue() {
        guard backgrounded, !stagedSentInBackground, let staged,
              staged != delivered, staged != inFlight,
              !queue.contains(where: { $0.request == staged }) else {
            return
        }
        stagedSentInBackground = true
        queue.append(Item(request: staged, call: nil))
    }

    private func pump() {
        if inFlight == nil, !queue.isEmpty {
            let item = queue.removeFirst()
            inFlight = item.request
            // What authn holds is unknown until this one answers.
            delivered = nil
            perform(item)
        }
        updateTask()
    }

    private func perform(_ item: Item) {
        var urlRequest = URLRequest(url: item.request.url)
        urlRequest.httpMethod = "POST"
        urlRequest.setValue("Bearer \(item.request.bearer)", forHTTPHeaderField: "Authorization")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.httpBody = Data(item.request.body.utf8)
        session.dataTask(with: urlRequest) { [weak self] _, response, _ in
            let status = (response as? HTTPURLResponse)?.statusCode
            DispatchQueue.main.async {
                self?.finish(item, status: status)
            }
        }.resume()
    }

    private func finish(_ item: Item, status: Int?) {
        inFlight = nil
        if let status {
            if (200..<300).contains(status) {
                delivered = item.request
            }
            item.call?.resolve(["status": status])
        } else {
            item.call?.reject("The request got no answer.")
        }
        enqueueStagedIfDue()
        pump()
    }

    /// Holds a background task while a request is out or waiting, taken when
    /// the work starts rather than when the app leaves, and ends it once idle.
    private func updateTask() {
        let busy = inFlight != nil || !queue.isEmpty
        if busy, task == .invalid {
            task = UIApplication.shared.beginBackgroundTask(withName: "traycer.push-registration") { [weak self] in
                self?.endTask()
            }
        } else if !busy {
            endTask()
        }
    }

    private func endTask() {
        guard task != .invalid else { return }
        let ending = task
        task = .invalid
        UIApplication.shared.endBackgroundTask(ending)
    }
}
