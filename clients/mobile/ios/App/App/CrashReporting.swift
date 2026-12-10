import Foundation
import Sentry
import UIKit
#if targetEnvironment(simulator)
import notify
#endif

/// Native crash reporting: Sentry's Apple SDK, started from `AppDelegate`
/// before the bridge or the page exist, beside the page's own
/// `@sentry/browser` (`src/sentry.ts`).
///
/// Its settings are the `TraycerCrashReporting` block `cap sync` writes into
/// the bundled `capacitor.config.json` (`capacitor.config.ts`), computed by the
/// page's own helpers, so both layers report under one release, environment
/// and commit. A missing block or an empty DSN leaves native reporting off,
/// which is every local build by default.
///
/// Errors only, and nothing about the account or the person leaves the phone:
/// `beforeSend` rebuilds every event from the allow-list in `project`, so a
/// field this file does not name is never sent, whatever the SDK attaches.
/// The page's own context reaches every native report through
/// `CrashContextPlugin`: its `screen` tag, its screen context, its `browser`
/// context and its trail. App runs are counted by the page, so the SDK keeps
/// no sessions: each of the SDK's sessions carries its installation id, an
/// id stable per install.
enum CrashReporting {
    /// The one message a native event may carry, a web view's content process
    /// ended (`reportWebContentProcessEnded`), and the start of what the
    /// report finally says: the screen, and whether it was in the background.
    static let webContentProcessEndedMessage = "Web view content process ended"
    private static let webContentProcessEndedFingerprintStart = ["web-view-content-process-ended", "ios"]

    /// The web view whose content process ended, as the `webview` tag says it.
    enum WebView: String {
        case main
        case hostPage = "host_page"
    }

    /// The screen kind a report names when the page set none: before the page
    /// loaded, after it was lost, or for the host page's own web view.
    private static let unknownScreen = "unknown"
    private static let hostPageScreen = "host_page"

    /// The `app_state` tag of a web view report: the background rule's answer.
    private enum AppState: String {
        case inUse = "in_use"
        case background
    }

    /// When the app last came back from the background; main thread only.
    private static var lastReturnFromBackground: Date?
    /// When the main page last called `CrashContextPlugin`: its content
    /// process was alive then. Set on Capacitor's plugin queue, read on the
    /// main thread.
    private static var lastPageCall: Date?
    private static let lastPageCallLock = NSLock()
    private static var returnObserver: NSObjectProtocol?
    /// Held for the life of the app: a released source stops delivering.
    private static var memoryPressureSource: DispatchSourceMemoryPressure?
    private static var memoryPressureObservers: [(String) -> Void] = []
    /// The last level, for a page that loads while pressure is up (the page
    /// reloaded after its process ended, most often under pressure).
    private static var memoryPressureLevel = MemoryPressure.normal
    private static let memoryPressureObserversLock = NSLock()
    /// How long after the app's return from the background the end of a page
    /// process still counts as one in the background. iOS delivers the end of
    /// a process it reclaimed while the app was suspended only once the app
    /// is back: 3.5 s after its return in the report of 7 Dec.
    private static let backgroundReturnWindow: TimeInterval = 10

    private struct Settings {
        let dsn: String
        let release: String
        let environment: String
        let commit: String
    }

    static func start() {
        // Before the settings: the page steps back on the same levels, whether
        // or not reports are on (`observeMemoryPressure`).
        recordMemoryPressure()
        guard let settings = readSettings() else { return }
        SentrySDK.start { options in
            options.dsn = settings.dsn
            options.releaseName = settings.release
            options.environment = settings.environment
            // The page sends no dist; the build number stays in the app context.
            options.dist = nil
            options.sendDefaultPii = false
            options.enableAutoSessionTracking = false

            options.enableCrashHandler = true
            options.enableAppHangTracking = true
            options.appHangTimeoutInterval = 2
            options.enableWatchdogTerminationTracking = true

            // Errors only: no tracing, profiling, replay, screenshots, view
            // hierarchy, MetricKit, logs or metrics.
            options.tracesSampleRate = nil
            options.enableAutoPerformanceTracing = false
            options.enableNetworkTracking = false
            options.enableUIViewControllerTracing = false
            options.enableUserInteractionTracing = false
            options.enableFileIOTracing = false
            options.enableDataSwizzling = false
            options.enableCoreDataTracing = false
            options.enablePreWarmedAppStartTracing = false
            options.sessionReplay.sessionSampleRate = 0
            options.sessionReplay.onErrorSampleRate = 0
            options.attachScreenshot = false
            options.attachViewHierarchy = false
            options.enableMetricKit = false
            options.enableLogs = false
            options.enableMetrics = false
            // Counts of what the SDK dropped, sent alongside the reports.
            options.sendClientReports = false

            // Capacitor's native HTTP runs on NSURLSession. Without these the
            // SDK records each request's path and query, files a 5xx answer
            // as an event with its full URL, and adds its trace headers to
            // every request the app sends.
            options.enableNetworkBreadcrumbs = false
            options.enableCaptureFailedRequests = false
            options.tracePropagationTargets = []

            let commit = settings.commit
            options.initialScope = { scope in
                if !commit.isEmpty {
                    scope.setTag(value: commit, key: "commit")
                }
                return scope
            }
            // At record time as well, so nothing else is kept on disk for a
            // crash report to pick up.
            options.beforeBreadcrumb = { breadcrumb in projectBreadcrumb(breadcrumb) }
            options.beforeSend = { event in project(event) }
        }
        returnObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { _ in
            lastReturnFromBackground = Date()
        }
    }

    /// Calls `observer` with each change in memory pressure from now on, by its
    /// level (`normal`, `warning`, `critical`), on a background queue: the
    /// same source and levels as the trail's entries.
    static func observeMemoryPressure(_ observer: @escaping (String) -> Void) {
        memoryPressureObserversLock.lock()
        memoryPressureObservers.append(observer)
        memoryPressureObserversLock.unlock()
    }

    /// The memory pressure level now: the last one the source reported.
    static func currentMemoryPressure() -> String {
        memoryPressureObserversLock.lock()
        defer { memoryPressureObserversLock.unlock() }
        return memoryPressureLevel.rawValue
    }

    /// Puts every change in memory pressure into the trail, with its level and
    /// time, so a crash report shows whether iOS warned before it ended the app
    /// or its page, how early, and at what level, and hands it to the page.
    /// UIKit's memory warning, which the SDK records as `LOW_MEMORY`, comes
    /// with the same pressure but names no level, so the projection leaves it
    /// out and keeps this entry. A background queue, so a busy main thread
    /// cannot delay an entry's time.
    private static func recordMemoryPressure() {
        let source = DispatchSource.makeMemoryPressureSource(
            eventMask: [.normal, .warning, .critical],
            queue: .global(qos: .utility)
        )
        source.setEventHandler {
            guard let event = memoryPressureSource?.data else { return }
            memoryPressureChanged(MemoryPressure(event))
        }
        memoryPressureSource = source
        source.resume()
        #if targetEnvironment(simulator)
        acceptInjectedMemoryPressure()
        #endif
    }

    private static func memoryPressureChanged(_ level: MemoryPressure) {
        let breadcrumb = Breadcrumb(level: .info, category: memoryPressureCategory)
        breadcrumb.type = systemType
        breadcrumb.setData(value: level.rawValue, key: "level")
        SentrySDK.addBreadcrumb(breadcrumb)
        memoryPressureObserversLock.lock()
        memoryPressureLevel = level
        let observers = memoryPressureObservers
        memoryPressureObserversLock.unlock()
        for observer in observers {
            observer(level.rawValue)
        }
    }

    #if targetEnvironment(simulator)
    /// A simulator's dispatch source only ever reports `warning` (Debug ›
    /// Simulate Memory Warning), so a simulator build also takes each level
    /// from `notifyutil -p ai.traycer.memory-pressure.<level>` run inside it,
    /// to try the page's steps. Not in a device build.
    private static func acceptInjectedMemoryPressure() {
        for level in [MemoryPressure.normal, .warning, .critical] {
            var token: Int32 = 0
            notify_register_dispatch("ai.traycer.memory-pressure.\(level.rawValue)", &token, .global(qos: .utility)) { _ in
                memoryPressureChanged(level)
            }
        }
    }
    #endif

    /// One report when a web view's content process ends: the page the person
    /// had open is lost and reloaded, so it is an error. It names the screen
    /// that was open and whether the process ended in the background, and is
    /// grouped by both (`project`). The caller then recovers exactly as it did
    /// before. Called on the main thread, as WebKit calls its delegate.
    static func reportWebContentProcessEnded(_ webView: WebView) {
        let appState = endedInBackground(webView, now: Date()) ? AppState.background : .inUse
        SentrySDK.capture(message: webContentProcessEndedMessage) { scope in
            let pageScreen = (scope.serialize()["tags"] as? [String: String])?["screen"]
            let screen = webView == .hostPage ? hostPageScreen : pageScreen ?? unknownScreen
            if webView == .hostPage {
                // The main page's counts and engine describe the page under
                // the host page, not the one that ended. Its trail stays: it is
                // what the person did before opening the host page.
                scope.removeContext(key: screenContextName)
                scope.removeContext(key: "browser")
            }
            scope.setLevel(.error)
            scope.setTag(value: webView.rawValue, key: "webview")
            scope.setTag(value: screen, key: "screen")
            scope.setTag(value: appState.rawValue, key: "app_state")
        }
        if webView == .main {
            // The page that set them is gone; the reloaded page sets its own.
            SentrySDK.configureScope { scope in
                scope.removeTag(key: "screen")
                scope.removeContext(key: screenContextName)
            }
        }
    }

    /// The page has called `CrashContextPlugin`: a sign its content process is
    /// alive.
    static func notePageCall() {
        lastPageCallLock.lock()
        lastPageCall = Date()
        lastPageCallLock.unlock()
    }

    /// The background rule: a page process counts as ended in the background
    /// when its end is reported while the app is in the background, or within
    /// `backgroundReturnWindow` of the app's return from the background unless
    /// the main page has called the native side since that return, which shows
    /// its process was alive after it; so an end in use within that window
    /// before the page has called (and any such end of the host page, which
    /// never calls) reads as ended in the background.
    private static func endedInBackground(_ webView: WebView, now: Date) -> Bool {
        if UIApplication.shared.applicationState == .background { return true }
        guard let lastReturnFromBackground,
              now.timeIntervalSince(lastReturnFromBackground) <= backgroundReturnWindow
        else { return false }
        guard webView == .main else { return true }
        lastPageCallLock.lock()
        let pageCalledSinceReturn = lastPageCall.map { $0 > lastReturnFromBackground } ?? false
        lastPageCallLock.unlock()
        return !pageCalledSinceReturn
    }

    private static func readSettings() -> Settings? {
        guard let url = Bundle.main.url(forResource: "capacitor.config", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let plugins = root["plugins"] as? [String: Any],
              let block = plugins["TraycerCrashReporting"] as? [String: Any],
              let dsn = block["dsn"] as? String, !dsn.isEmpty,
              let release = block["release"] as? String, !release.isEmpty,
              let environment = block["environment"] as? String, !environment.isEmpty
        else { return nil }
        return Settings(
            dsn: dsn,
            release: release,
            environment: environment,
            commit: block["commit"] as? String ?? ""
        )
    }

    // MARK: - The closed projection

    /// The page's approved fields, plus the memory readings that explain a
    /// crash or a hang.
    private static let keptContexts: [String: [String]] = [
        "device": ["model", "manufacturer", "simulator", "memory_size", "free_memory", "usable_memory"],
        "os": ["name", "version"],
        "app": ["app_identifier", "app_version", "app_build", "app_memory"],
    ]
    /// The page's screen context: counts that explain memory use.
    private static let screenContextName = "screen_details"
    /// The one screen kind the page gives counts (`approveVisibleScreen` in
    /// `src/sentry.ts`).
    private static let countedScreen = "canvas"
    /// The contexts the page forwards, kept by shape: numbers, flags and short
    /// fixed strings (`isFixedText`). `device`, `os` and `app` are the SDK's own.
    private static let forwardedContexts: Set<String> = ["browser", screenContextName]
    /// The trail categories the page records, `PAGE_BREADCRUMB_CATEGORIES` in
    /// `src/report-egress.ts`; change both together. The SDK records none of
    /// them, so an entry in one came through `CrashContextPlugin`, already
    /// cut by the page's own `beforeBreadcrumb`, and is kept whole.
    private static let pageBreadcrumbCategories: Set<String> = [
        "console", "fetch", "xhr", "navigation", "ui.click", "ui.input", "sentry.event",
    ]
    /// The app states sentry-cocoa 9.36.1 records in an `app.lifecycle` entry.
    private static let appStates: Set<String> = ["foreground", "active", "inactive", "background"]
    /// The type the SDK gives both lifecycle entries.
    private static let lifecycleType = "navigation"
    /// The app's own memory pressure entry (`recordMemoryPressure`).
    private static let memoryPressureCategory = "memory.pressure"
    private static let systemType = "system"

    /// The level a memory pressure entry names: the most severe one the
    /// dispatch source reports.
    private enum MemoryPressure: String {
        case normal
        case warning
        case critical

        init(_ event: DispatchSource.MemoryPressureEvent) {
            self = event.contains(.critical) ? .critical : event.contains(.warning) ? .warning : .normal
        }
    }
    /// How the SDK writes a breadcrumb's time, and how a persisted one is read.
    private static let timestampFormat: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    /// Rebuilds what leaves from an allow-list. The SDK's own event object is
    /// kept, because the SDK reads its internal flags (fatal, previous run)
    /// after `beforeSend`, and every field sentry-cocoa 9.36.1 serializes is
    /// either kept as named here or cleared: the public ones, and the private
    /// list of persisted breadcrumbs. Nested objects are built new, so
    /// nothing on them survives unless it is copied here. `type` stays: it is
    /// nil for errors and decides how the SDK files the event.
    static func project(_ event: Event) -> Event {
        // Kept as they are: event id, timestamp, level, platform, release and
        // environment.
        let tags = projectTags(event.tags)
        event.tags = tags.isEmpty ? nil : tags
        if event.message?.formatted == webContentProcessEndedMessage {
            // The SDK sets no fingerprint of its own, so the only one that
            // leaves is the web view report's, built here, with its message,
            // from its own checked tags: one issue per screen and state.
            let screen = tags["screen"] ?? unknownScreen
            let appState = tags["app_state"] ?? AppState.inUse.rawValue
            let inBackground = appState == AppState.background.rawValue ? " (in background)" : ""
            event.message = SentryMessage(formatted: "\(webContentProcessEndedMessage): \(screen)\(inBackground)")
            event.fingerprint = webContentProcessEndedFingerprintStart + [screen, appState]
        } else {
            event.message = nil
            event.fingerprint = nil
        }
        event.error = nil
        event.startTimestamp = nil
        event.logger = nil
        event.serverName = nil
        event.dist = nil
        event.transaction = nil
        event.extra = nil
        event.modules = nil
        event.user = nil
        event.request = nil
        event.sdk = projectSdk(event.sdk)
        event.context = projectContexts(event.context, screen: tags["screen"])
        event.exceptions = event.exceptions?.map(projectException)
        event.threads = event.threads?.map(projectThread)
        event.stacktrace = event.stacktrace.map(projectStacktrace)
        event.debugMeta = event.debugMeta?.map(projectImage)
        event.breadcrumbs = event.breadcrumbs?.compactMap(projectBreadcrumb)
        projectPersistedBreadcrumbs(of: event)
        return event
    }

    /// A watchdog-termination report carries the ended run's breadcrumbs,
    /// read back from disk, in a list of its own that the SDK keeps off its
    /// public interface (`SentryEvent.serializedBreadcrumbs`) and appends to
    /// `breadcrumbs` when it serializes the event. They pass the same
    /// allow-list as the live trail: the page's entries whole, native entries
    /// written anew from what the schema kept.
    private static func projectPersistedBreadcrumbs(of event: Event) {
        let key = "serializedBreadcrumbs"
        guard event.responds(to: NSSelectorFromString(key)),
              event.responds(to: NSSelectorFromString("setSerializedBreadcrumbs:"))
        else { return }
        let persisted = event.value(forKey: key) as? [Any] ?? []
        let kept = persisted.compactMap { ($0 as? [String: Any]).flatMap(projectPersistedBreadcrumb) }
        event.setValue(kept.isEmpty ? nil : kept, forKey: key)
    }

    private static func projectPersistedBreadcrumb(_ source: [String: Any]) -> [String: Any]? {
        guard let category = source["category"] as? String else { return nil }
        if pageBreadcrumbCategories.contains(category) {
            return source.filter { persistedBreadcrumbKeys.contains($0.key) }
        }
        guard let kept = nativeBreadcrumb(
                  category: category,
                  isInfo: source["level"] as? String == "info",
                  type: source["type"] as? String,
                  timestamp: (source["timestamp"] as? String).flatMap(timestampFormat.date(from:)),
                  data: source["data"] as? [String: Any]
              )
        else { return nil }
        return [
            "category": kept.category,
            "level": "info",
            "type": kept.type,
            "timestamp": timestampFormat.string(from: kept.timestamp),
            "data": [kept.dataKey: kept.dataValue],
        ]
    }

    /// Name and version, plus the one setting that keeps Sentry from storing
    /// the connection's IP address: for a Cocoa event that carries no
    /// `infer_ip`, Sentry infers it.
    private static func projectSdk(_ sdk: [String: Any]?) -> [String: Any] {
        var kept: [String: Any] = ["settings": ["infer_ip": "never"]]
        kept["name"] = sdk?["name"]
        kept["version"] = sdk?["version"]
        return kept
    }

    /// `commit`, set at start and again by the page; the page's `screen`, a
    /// fixed word; the web view report's `webview` and `app_state`, fixed
    /// values. Any other tag, or one of these in another shape, is dropped.
    private static func projectTags(_ tags: [String: String]?) -> [String: String] {
        var kept: [String: String] = [:]
        if let commit = tags?["commit"] {
            kept["commit"] = commit
        }
        if let screen = tags?["screen"], isFixedWord(screen) {
            kept["screen"] = screen
        }
        if let webView = tags?["webview"], WebView(rawValue: webView) != nil {
            kept["webview"] = webView
        }
        if let appState = tags?["app_state"], AppState(rawValue: appState) != nil {
            kept["app_state"] = appState
        }
        return kept
    }

    /// The SDK saves tags and contexts to disk separately, so a report read
    /// back after a crash can pair one screen's tag with another's counts:
    /// `screen_details` is kept only beside a `canvas` screen tag.
    private static func projectContexts(_ contexts: [String: [String: Any]]?, screen: String?) -> [String: [String: Any]]? {
        guard let contexts else { return nil }
        var kept: [String: [String: Any]] = [:]
        for (name, keys) in keptContexts {
            guard let context = contexts[name] else { continue }
            var values: [String: Any] = [:]
            for key in keys {
                values[key] = context[key]
            }
            if !values.isEmpty {
                kept[name] = values
            }
        }
        for name in forwardedContexts {
            guard let context = contexts[name], name != screenContextName || screen == countedScreen else { continue }
            let values = context.filter { _, value in
                value is NSNumber || (value as? String).map(isFixedText) == true
            }
            if !values.isEmpty {
                kept[name] = values
            }
        }
        return kept
    }

    /// A screen kind: one lowercase word, as the page's closed list has them.
    private static func isFixedWord(_ value: String) -> Bool {
        value.range(of: "^[a-z][a-z0-9_]{0,39}$", options: .regularExpression) != nil
    }

    /// A short fixed string, such as a name or a version: no spaces, slashes,
    /// colons or `@`, so neither a sentence, a URL nor an address passes.
    private static func isFixedText(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9._-]{1,64}$", options: .regularExpression) != nil
    }

    /// Type, the crash's own wording with any email address masked, module,
    /// mechanism type and handled flag, and the stack.
    private static func projectException(_ source: Exception) -> Exception {
        let exception = Exception(value: source.value.map(EmailMask.masking), type: source.type)
        exception.module = source.module
        if let mechanism = source.mechanism {
            let kept = Mechanism(type: mechanism.type)
            kept.handled = mechanism.handled
            exception.mechanism = kept
        }
        exception.threadId = source.threadId
        exception.stacktrace = source.stacktrace.map(projectStacktrace)
        return exception
    }

    private static func projectThread(_ source: SentryThread) -> SentryThread {
        let thread = SentryThread(threadId: source.threadId)
        thread.name = source.name.map(EmailMask.masking)
        thread.crashed = source.crashed
        thread.current = source.current
        thread.isMain = source.isMain
        thread.stacktrace = source.stacktrace.map(projectStacktrace)
        return thread
    }

    /// Code locations only: no registers (their values are data), no source
    /// lines, no variables.
    private static func projectStacktrace(_ source: SentryStacktrace) -> SentryStacktrace {
        let stacktrace = SentryStacktrace(frames: source.frames.map(projectFrame), registers: [:])
        stacktrace.snapshot = source.snapshot
        return stacktrace
    }

    private static func projectFrame(_ source: Frame) -> Frame {
        let frame = Frame()
        frame.instructionAddress = source.instructionAddress
        frame.imageAddress = source.imageAddress
        frame.symbolAddress = source.symbolAddress
        frame.function = source.function
        frame.module = source.module
        frame.package = source.package.map(fileName)
        frame.fileName = source.fileName
        frame.lineNumber = source.lineNumber
        frame.columnNumber = source.columnNumber
        frame.inApp = source.inApp
        frame.stackStart = source.stackStart
        frame.platform = source.platform
        return frame
    }

    /// The binary's debug id and addresses, which symbolication needs, and
    /// its file name: the folder is random per install, and on a simulator it
    /// holds the Mac user's name.
    private static func projectImage(_ source: DebugMeta) -> DebugMeta {
        let image = DebugMeta()
        image.type = source.type
        image.debugID = source.debugID
        image.imageAddress = source.imageAddress
        image.imageSize = source.imageSize
        image.imageVmAddress = source.imageVmAddress
        image.codeFile = source.codeFile.map(fileName)
        return image
    }

    /// The fields a breadcrumb has when the SDK writes it out.
    private static let persistedBreadcrumbKeys: Set<String> = [
        "category", "level", "timestamp", "type", "message", "data", "origin",
    ]

    /// The page's trail entries whole; otherwise app and screen lifecycle and
    /// memory pressure only, written anew from what the schema kept.
    static func projectBreadcrumb(_ source: Breadcrumb) -> Breadcrumb? {
        if pageBreadcrumbCategories.contains(source.category) {
            let breadcrumb = Breadcrumb(level: source.level, category: source.category)
            breadcrumb.timestamp = source.timestamp
            breadcrumb.type = source.type
            breadcrumb.message = source.message
            breadcrumb.origin = source.origin
            for (key, value) in source.data ?? [:] {
                breadcrumb.setData(value: value, key: key)
            }
            return breadcrumb
        }
        guard let kept = nativeBreadcrumb(
            category: source.category,
            isInfo: source.level == .info,
            type: source.type,
            timestamp: source.timestamp,
            data: source.data
        ) else { return nil }
        let breadcrumb = Breadcrumb(level: .info, category: kept.category)
        breadcrumb.timestamp = kept.timestamp
        breadcrumb.type = kept.type
        breadcrumb.setData(value: kept.dataValue, key: kept.dataKey)
        return breadcrumb
    }

    /// A native breadcrumb that fits the schema, by either path.
    private struct NativeBreadcrumb {
        let category: String
        let type: String
        let timestamp: Date
        let dataKey: String
        let dataValue: String
    }

    /// The one schema for live and persisted breadcrumbs: the two entries
    /// sentry-cocoa 9.36.1 records, `app.lifecycle` with one of its app
    /// states and `ui.lifecycle` with the screen's class name, both type
    /// `navigation`, and the app's own `memory.pressure` with one of its
    /// levels, type `system`; each at level info with a time. Anything else
    /// drops the breadcrumb, so free text can reach no field.
    private static func nativeBreadcrumb(
        category: String,
        isInfo: Bool,
        type: String?,
        timestamp: Date?,
        data: [String: Any]?
    ) -> NativeBreadcrumb? {
        guard isInfo, let timestamp else { return nil }
        switch category {
        case "app.lifecycle":
            guard type == lifecycleType, let state = data?["state"] as? String, appStates.contains(state) else { return nil }
            return NativeBreadcrumb(category: category, type: lifecycleType, timestamp: timestamp, dataKey: "state", dataValue: state)
        case "ui.lifecycle":
            guard type == lifecycleType, let screen = data?["screen"] as? String, isClassName(screen) else { return nil }
            return NativeBreadcrumb(category: category, type: lifecycleType, timestamp: timestamp, dataKey: "screen", dataValue: screen)
        case memoryPressureCategory:
            guard type == systemType, let level = data?["level"] as? String, MemoryPressure(rawValue: level) != nil else { return nil }
            return NativeBreadcrumb(category: category, type: systemType, timestamp: timestamp, dataKey: "level", dataValue: level)
        default:
            return nil
        }
    }

    /// A type name, optionally module-qualified: no spaces, slashes, colons
    /// or query characters, so neither a URL nor a sentence passes.
    private static func isClassName(_ value: String) -> Bool {
        value.count <= 128
            && value.range(of: "^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)*$", options: .regularExpression) != nil
    }

    private static func fileName(_ path: String) -> String {
        (path as NSString).lastPathComponent
    }
}
