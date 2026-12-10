import Capacitor
import Foundation
import Sentry

/// The page's side of a native report: what the page sets on its own Sentry
/// scope (tags, contexts, each trail entry as it is recorded, clearing the
/// trail) is set on the native SDK's scope too, so a native crash, freeze or
/// page-process report says what was on screen and what the person did.
/// Copied from Sentry's own Capacitor package (`SentryCapacitorPlugin.swift`,
/// `setTag`, `setContext`, `addBreadcrumb`, `clearBreadcrumbs`); the page
/// calls it fire and forget (`src/sentry.ts`).
///
/// Nothing is cleaned here: a trail entry arrives as the page's
/// `beforeBreadcrumb` left it, and goes onto the scope as it is, the way the
/// package adds it (past the native `beforeBreadcrumb`). What leaves the phone
/// is decided once, by the allow-list in `CrashReporting.project`. While the
/// native SDK is off (no DSN), each call does nothing to it. Every call is
/// also the page's sign of life for the background rule
/// (`CrashReporting.notePageCall`).
@objc(CrashContextPlugin)
public class CrashContextPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CrashContextPlugin"
    public let jsName = "TraycerCrashContext"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setTag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setContext", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addBreadcrumb", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearBreadcrumbs", returnType: CAPPluginReturnPromise),
    ]

    /// A tag; no value removes it.
    @objc func setTag(_ call: CAPPluginCall) {
        CrashReporting.notePageCall()
        guard let key = call.getString("key") else {
            call.reject("key is required")
            return
        }
        let value = call.getString("value")
        SentrySDK.configureScope { scope in
            if let value {
                scope.setTag(value: value, key: key)
            } else {
                scope.removeTag(key: key)
            }
        }
        call.resolve()
    }

    /// A context, its values as typed as the page sent them (`screen_details`
    /// holds numbers); a `null` value removes it.
    @objc func setContext(_ call: CAPPluginCall) {
        CrashReporting.notePageCall()
        guard let key = call.getString("key") else {
            call.reject("key is required")
            return
        }
        let value: [String: Any]? = call.getObject("value")
        SentrySDK.configureScope { scope in
            if let value {
                scope.setContext(value: value, key: key)
            } else {
                scope.removeContext(key: key)
            }
        }
        call.resolve()
    }

    /// A trail entry, its time in seconds since 1970 as the page records it,
    /// and its `data` as typed as the page sent it (a status code a number, a
    /// console line's arguments an array).
    @objc func addBreadcrumb(_ call: CAPPluginCall) {
        CrashReporting.notePageCall()
        let breadcrumb = Breadcrumb()
        if let timestamp = call.getDouble("timestamp") {
            breadcrumb.timestamp = Date(timeIntervalSince1970: timestamp)
        }
        if let level = call.getString("level").flatMap(Self.level) {
            breadcrumb.level = level
        }
        if let category = call.getString("category") {
            breadcrumb.category = category
        }
        breadcrumb.type = call.getString("type")
        breadcrumb.message = call.getString("message")
        breadcrumb.origin = call.getString("origin") ?? "capacitor"
        for (key, value) in call.getObject("data") ?? [:] {
            breadcrumb.setData(value: value, key: key)
        }
        SentrySDK.configureScope { scope in
            scope.addBreadcrumb(breadcrumb)
        }
        call.resolve()
    }

    @objc func clearBreadcrumbs(_ call: CAPPluginCall) {
        CrashReporting.notePageCall()
        SentrySDK.configureScope { scope in
            scope.clearBreadcrumbs()
        }
        call.resolve()
    }

    /// The page's level names, `log` as the package maps it.
    private static func level(_ name: String) -> SentryLevel? {
        switch name {
        case "fatal": return .fatal
        case "error": return .error
        case "warning": return .warning
        case "info", "log": return .info
        case "debug": return .debug
        default: return nil
        }
    }
}
