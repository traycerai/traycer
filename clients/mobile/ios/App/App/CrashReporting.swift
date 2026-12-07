import Foundation
import Sentry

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
/// App runs are counted by the page, so the SDK keeps no sessions.
enum CrashReporting {
    /// The one message a native event may carry: a web view's content process
    /// ended (`reportWebContentProcessEnded`).
    static let webContentProcessEndedMessage = "Web view content process ended"
    /// Groups every such report as one issue. Its stack is only the callback
    /// that saw the process go, and without symbols Sentry would group it by
    /// bare addresses, alongside unrelated native reports.
    static let webContentProcessEndedFingerprint = ["web-view-content-process-ended"]

    /// The web view whose content process ended, as the `webview` tag says it.
    enum WebView: String {
        case main
        case hostPage = "host_page"
    }

    private struct Settings {
        let dsn: String
        let release: String
        let environment: String
        let commit: String
    }

    static func start() {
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
    }

    /// One report when a web view's content process ends: the page the person
    /// had open is lost and reloaded, so it is an error. The caller then
    /// recovers exactly as it did before.
    static func reportWebContentProcessEnded(_ webView: WebView) {
        SentrySDK.capture(message: webContentProcessEndedMessage) { scope in
            scope.setLevel(.error)
            scope.setFingerprint(webContentProcessEndedFingerprint)
            scope.setTag(value: webView.rawValue, key: "webview")
        }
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

    private static let keptTags: Set<String> = ["commit", "webview"]
    /// The page's approved fields, plus the memory readings that explain a
    /// crash or a hang.
    private static let keptContexts: [String: [String]] = [
        "device": ["model", "manufacturer", "simulator", "memory_size", "free_memory", "usable_memory"],
        "os": ["name", "version"],
        "app": ["app_identifier", "app_version", "app_build", "app_memory"],
    ]
    /// The app states sentry-cocoa 9.36.1 records in an `app.lifecycle` entry.
    private static let appStates: Set<String> = ["foreground", "active", "inactive", "background"]
    /// The type the SDK gives both lifecycle entries.
    private static let lifecycleType = "navigation"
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
        let isWebContentReport = event.message?.formatted == webContentProcessEndedMessage
        event.message = isWebContentReport
            ? SentryMessage(formatted: webContentProcessEndedMessage)
            : nil
        // The SDK sets no fingerprint of its own, so the only one that leaves
        // is the web view report's fixed one.
        event.fingerprint = isWebContentReport ? webContentProcessEndedFingerprint : nil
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
        event.tags = event.tags?.filter { keptTags.contains($0.key) }
        event.sdk = projectSdk(event.sdk)
        event.context = projectContexts(event.context)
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
    /// `breadcrumbs` when it serializes the event. They passed
    /// `projectBreadcrumb` when they were recorded; they pass the same schema
    /// again here and are written anew from what it kept.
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
        guard let category = source["category"] as? String,
              let kept = lifecycleBreadcrumb(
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
            "type": lifecycleType,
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

    private static func projectContexts(_ contexts: [String: [String: Any]]?) -> [String: [String: Any]]? {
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
        return kept
    }

    /// An email address in any script: letters, marks and digits of any
    /// alphabet, the full-width `＠`, and the full-width and ideographic
    /// stops some scripts use between domain labels.
    private static let emailPattern =
        #"[\p{L}\p{M}\p{N}._%+!#$&'*/=?^`{|}~-]+[@＠][\p{L}\p{M}\p{N}-]+(?:[.．。｡][\p{L}\p{M}\p{N}-]+)*[.．。｡][\p{L}\p{M}\p{N}-]{2,}"#

    private static func maskingEmails(_ text: String) -> String {
        text.replacingOccurrences(of: emailPattern, with: "<email>", options: .regularExpression)
    }

    /// Type, the crash's own wording with any email address masked, module,
    /// mechanism type and handled flag, and the stack.
    private static func projectException(_ source: Exception) -> Exception {
        let exception = Exception(value: source.value.map(maskingEmails), type: source.type)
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
        thread.name = source.name.map(maskingEmails)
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

    /// App and screen lifecycle only, written anew from what the schema kept.
    static func projectBreadcrumb(_ source: Breadcrumb) -> Breadcrumb? {
        guard let kept = lifecycleBreadcrumb(
            category: source.category,
            isInfo: source.level == .info,
            type: source.type,
            timestamp: source.timestamp,
            data: source.data
        ) else { return nil }
        let breadcrumb = Breadcrumb(level: .info, category: kept.category)
        breadcrumb.timestamp = kept.timestamp
        breadcrumb.type = lifecycleType
        breadcrumb.setData(value: kept.dataValue, key: kept.dataKey)
        return breadcrumb
    }

    /// A lifecycle breadcrumb that fits the schema, by either path.
    private struct LifecycleBreadcrumb {
        let category: String
        let timestamp: Date
        let dataKey: String
        let dataValue: String
    }

    /// The one schema for live and persisted breadcrumbs, the two entries
    /// sentry-cocoa 9.36.1 records: `app.lifecycle` with one of its app
    /// states, `ui.lifecycle` with the screen's class name, both type
    /// `navigation` at level info with a time. Anything else drops the
    /// breadcrumb, so free text can reach neither field.
    private static func lifecycleBreadcrumb(
        category: String,
        isInfo: Bool,
        type: String?,
        timestamp: Date?,
        data: [String: Any]?
    ) -> LifecycleBreadcrumb? {
        guard isInfo, type == lifecycleType, let timestamp else { return nil }
        switch category {
        case "app.lifecycle":
            guard let state = data?["state"] as? String, appStates.contains(state) else { return nil }
            return LifecycleBreadcrumb(category: category, timestamp: timestamp, dataKey: "state", dataValue: state)
        case "ui.lifecycle":
            guard let screen = data?["screen"] as? String, isClassName(screen) else { return nil }
            return LifecycleBreadcrumb(category: category, timestamp: timestamp, dataKey: "screen", dataValue: screen)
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
