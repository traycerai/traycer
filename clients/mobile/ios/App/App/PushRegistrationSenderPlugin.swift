import Capacitor
import Foundation
import UIKit

/// Sends the phone's push-token calls to authn (see
/// `src/push-registration-sender.ts`), one request at a time, and sends the
/// registration the web layer staged when the app is in the background.
///
/// The web layer stages the registration the phone wants as soon as a Push
/// switch changes, and sends it itself after a short coalescing delay while
/// the app stays in the foreground. If the app leaves the foreground first,
/// the WebView may be frozen before that send runs; this plugin is not. The
/// staged request is one replaceable slot, not a queued request: while the
/// app is in the background it is sent whenever nothing else is on the wire
/// or waiting, so the web layer's own calls (a sign-out's remove among them)
/// keep their order and a newer stage or a clear replaces it until the moment
/// it starts. It is skipped when authn accepted that exact request last, and
/// each staged value is tried at most once per background stay, so a failure
/// never loops; a new stage (even of an earlier value) or a new stay earns a
/// new try, and the web layer retries on the next foreground.
///
/// A background task keeps iOS from suspending the app while a request is
/// out or waiting, and while the app is inactive or in the background with a
/// staged request still due. It is taken before the work starts or the app
/// backgrounds, never after, and ends once nothing is left or iOS asks for
/// the time back. The staged request, bearer included, is kept in memory and
/// never written to storage.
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
    /// Advanced by every stage that changes the slot; `triedGeneration` is the
    /// one whose value the background send last started.
    private var stagedGeneration = 0
    private var triedGeneration = -1
    /// The last request authn accepted, until another one starts.
    private var delivered: Request?
    private var queue: [Item] = []
    private var inFlight: Request?
    private var inactive = false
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
        let edges: [(Notification.Name, (PushRegistrationSenderPlugin) -> Void)] = [
            (UIApplication.willResignActiveNotification, { $0.resignActive() }),
            (UIApplication.didEnterBackgroundNotification, { $0.enterBackground() }),
            (UIApplication.willEnterForegroundNotification, { $0.enterForeground() }),
            (UIApplication.didBecomeActiveNotification, { $0.becomeActive() }),
        ]
        for (name, edge) in edges {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                edge(self)
            })
        }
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
                self.stagedGeneration += 1
            }
            self.pump()
            call.resolve()
        }
    }

    private func resignActive() {
        inactive = true
        updateTask()
    }

    private func enterBackground() {
        backgrounded = true
        pump()
    }

    private func enterForeground() {
        backgrounded = false
        // A fresh background stay earns the staged request a fresh try.
        triedGeneration = -1
        updateTask()
    }

    private func becomeActive() {
        inactive = false
        updateTask()
    }

    /// The staged request, if the background send should start it now.
    private func stagedDue() -> Request? {
        guard backgrounded, let staged, staged != delivered, triedGeneration != stagedGeneration else {
            return nil
        }
        return staged
    }

    /// Starts the next request when nothing is on the wire: the web layer's
    /// calls in order, then, in the background, the staged request.
    private func pump() {
        if inFlight == nil {
            var next: Item?
            if !queue.isEmpty {
                next = queue.removeFirst()
            } else if let due = stagedDue() {
                triedGeneration = stagedGeneration
                next = Item(request: due, call: nil)
            }
            if let next {
                inFlight = next.request
                // What authn holds is unknown until this one answers.
                delivered = nil
                updateTask()
                perform(next)
                return
            }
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
        pump()
    }

    /// Holds a background task while there is work, or while the app is
    /// leaving or gone with a staged request still due, and ends it otherwise.
    private func updateTask() {
        var stagedWaiting = false
        if let staged, inactive || backgrounded, staged != delivered {
            stagedWaiting = triedGeneration != stagedGeneration
        }
        let wanted = inFlight != nil || !queue.isEmpty || stagedWaiting
        if wanted, task == .invalid {
            task = UIApplication.shared.beginBackgroundTask(withName: "traycer.push-registration") { [weak self] in
                self?.endTask()
            }
        } else if !wanted {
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
