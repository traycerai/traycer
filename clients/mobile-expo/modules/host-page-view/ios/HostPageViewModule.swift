import ExpoModulesCore
import UIKit

/// Opens a page a host serves on its own loopback in a web view of its own, at
/// the page's exact origin (`src/ui/tools/browser/on-phone/bridge.ts`). The
/// view's data store is non-persistent and its own, so nothing the page stores
/// outlives the view, and its loopback traffic goes to an in-app proxy
/// (`HostPageProxy.swift`) that only this view holds the credentials for.
/// WebKit applies a data store's proxy settings from iOS 18; below that
/// `supported` is false.
///
/// One view at a time: opening another closes the open one first. `open`
/// resolves when its view closes, with why it closed.
public final class HostPageViewModule: Module {
  private final class OpenView {
    let id: String
    let proxy: HostPageProxy
    let promise: Promise
    var controller: HostPageViewController?
    var closing = false

    init(id: String, proxy: HostPageProxy, promise: Promise) {
      self.id = id
      self.proxy = proxy
      self.promise = promise
    }
  }

  private struct Opening {
    let url: URL
    let promise: Promise
  }

  /// Main thread only.
  private var current: OpenView?
  private var pending: Opening?
  private let connectionsLock = NSLock()
  /// Written on the main thread, read from the module's queue.
  private var connections: [Int: HostPageProxy.Connection] = [:]

  public func definition() -> ModuleDefinition {
    Name("HostPageView")
    Events("viewOpened", "connection", "data", "end", "connectionClosed")

    Function("supported") { () -> Bool in
      if #available(iOS 18.0, *) { return true }
      return false
    }

    AsyncFunction("open") { (address: String, promise: Promise) in
      guard let components = URLComponents(string: address), components.scheme == "http",
            let host = components.host, !host.isEmpty,
            let url = (LoopbackAddress.atLocalhost(components) ?? components).url else {
        promise.reject(PageNotOpened())
        return
      }
      let opening = Opening(url: url, promise: promise)
      if self.current == nil {
        self.launch(opening)
        return
      }
      self.dropPending()
      self.pending = opening
      self.closeCurrent(reason: "closed")
    }
    .runOnQueue(.main)

    // Ends the open view; its `open` then resolves.
    AsyncFunction("close") {
      self.dropPending()
      self.closeCurrent(reason: "closed")
    }
    .runOnQueue(.main)

    AsyncFunction("accept") { (connectionId: Int) in
      self.onConnection(connectionId) { $0.accept() }
    }

    // The host refused or the tunnel failed: the page's connection closes with no response.
    AsyncFunction("refuse") { (connectionId: Int) in
      self.onConnection(connectionId) { $0.reset() }
    }

    // Resolves with whether the bytes reached the web view's socket.
    AsyncFunction("write") { (connectionId: Int, bytes: Data, promise: Promise) in
      guard let connection = self.connection(connectionId) else {
        promise.resolve(false)
        return
      }
      connection.proxyQueue.async {
        connection.write(bytes) { promise.resolve($0) }
      }
    }

    AsyncFunction("consumed") { (connectionId: Int, slices: Int) in
      self.onConnection(connectionId) { $0.consumed(slices) }
    }

    AsyncFunction("end") { (connectionId: Int) in
      self.onConnection(connectionId) { $0.endOutbound() }
    }

    OnAppEntersBackground {
      DispatchQueue.main.async {
        self.dropPending()
        self.closeCurrent(reason: "background")
      }
    }

    OnDestroy {
      DispatchQueue.main.async {
        self.dropPending()
        self.closeCurrent(reason: "ended")
      }
    }
  }

  private func connection(_ id: Int) -> HostPageProxy.Connection? {
    connectionsLock.lock()
    defer { connectionsLock.unlock() }
    return connections[id]
  }

  private func onConnection(_ id: Int, _ action: @escaping (HostPageProxy.Connection) -> Void) {
    guard let connection = connection(id) else { return }
    connection.proxyQueue.async { action(connection) }
  }

  /// An open that another open or a close overtook before it started: it closed.
  private func dropPending() {
    pending?.promise.resolve("closed")
    pending = nil
  }

  private func launch(_ opening: Opening) {
    // An open that reaches here after the app left has nothing to show on.
    if UIApplication.shared.applicationState == .background {
      opening.promise.resolve("closed")
      return
    }
    guard #available(iOS 18.0, *) else {
      opening.promise.reject(PageNotOpened())
      return
    }
    let viewId = UUID().uuidString
    let proxy: HostPageProxy
    do {
      proxy = try HostPageProxy(events: proxyEvents(viewId: viewId))
    } catch {
      opening.promise.reject(PageNotOpened())
      launchPending()
      return
    }
    let view = OpenView(id: viewId, proxy: proxy, promise: opening.promise)
    current = view
    proxy.start { [weak self, weak view] port in
      DispatchQueue.main.async {
        guard let self, let view, self.current === view, !view.closing else { return }
        guard let port, let presenter = self.appContext?.utilities?.currentViewController() else {
          self.failedToStart(view)
          return
        }
        let controller = HostPageViewController(url: opening.url, proxy: view.proxy, port: port) { [weak self, weak view] reason in
          guard let self, let view else { return }
          self.finished(view, reason: reason)
        }
        view.controller = controller
        let navigation = UINavigationController(rootViewController: controller)
        navigation.modalPresentationStyle = .fullScreen
        self.sendEvent("viewOpened", ["viewId": view.id, "url": opening.url.absoluteString])
        presenter.present(navigation, animated: true)
      }
    }
  }

  /// The events of one view's proxy. Its `connection` and `closed` events both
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
          self.sendEvent("connection", [
            "viewId": viewId,
            "connectionId": connection.id,
            "host": connection.target.host,
            "port": connection.target.port,
          ])
        }
      },
      data: { [weak self] connection, data in
        self?.sendEvent("data", [
          "connectionId": connection.id,
          "data": data.base64EncodedString(),
        ])
      },
      end: { [weak self] connection in
        self?.sendEvent("end", ["connectionId": connection.id])
      },
      closed: { [weak self] connection, orderly in
        DispatchQueue.main.async {
          guard let self else { return }
          self.connectionsLock.lock()
          let published = self.connections.removeValue(forKey: connection.id) != nil
          self.connectionsLock.unlock()
          if published {
            self.sendEvent("connectionClosed", [
              "connectionId": connection.id,
              "orderly": orderly,
            ])
          }
        }
      }
    )
  }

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

  /// The view is gone, whatever ended it.
  private func finished(_ view: OpenView, reason: String) {
    guard current === view else { return }
    view.closing = true
    view.controller = nil
    // Publish socket closes before resolving the view.
    view.proxy.close { [weak self] in
      guard let self, self.current === view else {
        view.promise.resolve(reason)
        return
      }
      self.current = nil
      view.promise.resolve(reason)
      self.launchPending()
    }
  }

  /// The proxy did not start, or there is nothing to present on.
  private func failedToStart(_ view: OpenView) {
    guard current === view else { return }
    current = nil
    view.proxy.close()
    view.promise.reject(PageNotOpened())
    launchPending()
  }

  private func launchPending() {
    guard let next = pending else { return }
    pending = nil
    launch(next)
  }
}

private final class PageNotOpened: Exception, @unchecked Sendable {
  override var reason: String { "The page could not be opened" }
}

/// The IP-literal hosts that name the computer's loopback, or the unspecified
/// address a server listening on every interface prints. WebKit sends them
/// around the proxy, so the view loads them at `localhost` instead.
enum LoopbackAddress {
  private static let moved: Set<String> = ["127.0.0.1", "::1", "[::1]", "0.0.0.0", "::", "[::]"]

  /// `components` moved to `localhost` on the same port, or `nil` for any other host.
  static func atLocalhost(_ components: URLComponents) -> URLComponents? {
    guard let host = components.host?.lowercased(), moved.contains(host) else { return nil }
    var result = components
    result.host = "localhost"
    return result
  }
}
