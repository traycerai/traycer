import Foundation
#if targetEnvironment(simulator)
import notify
#endif

/// iOS's memory pressure for the whole app, from one dispatch source, so every
/// part of the app that reacts to it sees the same levels in the same order.
/// iOS raises the level as the app nears the memory it may use and ends the
/// app's page process past it; `normal` follows once pressure has eased.
enum MemoryPressure {
    enum Level: String {
        case normal
        case warning
        case critical

        /// The most severe level an event names.
        init(_ event: DispatchSource.MemoryPressureEvent) {
            self = event.contains(.critical) ? .critical : event.contains(.warning) ? .warning : .normal
        }
    }

    /// A background queue, so a busy main thread cannot delay when a level is
    /// seen. Observers are called on it.
    private static let queue = DispatchQueue(label: "ai.traycer.memory-pressure", qos: .utility)
    private static var observers: [(Level) -> Void] = []
    /// Held for the life of the app: a released source stops delivering.
    private static var source: DispatchSourceMemoryPressure?

    /// Calls `observer` with every level from now on, on a background queue.
    static func observe(_ observer: @escaping (Level) -> Void) {
        queue.async {
            observers.append(observer)
            guard source == nil else { return }
            let started = DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: queue)
            started.setEventHandler {
                guard let event = source?.data else { return }
                deliver(Level(event))
            }
            source = started
            started.resume()
            #if targetEnvironment(simulator)
            acceptInjectedLevels()
            #endif
        }
    }

    private static func deliver(_ level: Level) {
        for observer in observers {
            observer(level)
        }
    }

    #if targetEnvironment(simulator)
    /// A simulator raises only `warning` (Debug › Simulate Memory Warning) and
    /// cannot be pushed to `critical` or back to `normal`, so a simulator build
    /// also takes each level from `notifyutil -p ai.traycer.memory-pressure.<level>`
    /// run inside it. Not in a device build.
    private static func acceptInjectedLevels() {
        for level in [Level.normal, .warning, .critical] {
            var token: Int32 = 0
            notify_register_dispatch("ai.traycer.memory-pressure.\(level.rawValue)", &token, queue) { _ in
                deliver(level)
            }
        }
    }
    #endif
}
