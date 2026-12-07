package com.traycer.app;

import android.content.Context;
import com.getcapacitor.CapConfig;
import io.sentry.Sentry;
import io.sentry.SentryLevel;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import java.util.Collections;
import java.util.List;
import org.json.JSONObject;

/**
 * Crash reporting for the app's own processes: Sentry's Android SDK, beside
 * the page's `@sentry/browser`, which reports only what happens inside the
 * page. Errors only, and every event leaves through {@link CrashReportProjection}.
 *
 * <p>Settings come from the `TraycerCrashReporting` block `cap sync` writes into
 * `capacitor.config.json` (`capacitor.config.ts`), from the same values the
 * page's settings come from. Read before any activity or the bridge exists, so
 * a crash during start-up is reported too. No block, or an empty DSN (every
 * local build), leaves reporting off.
 */
final class NativeCrashReporting {
    static final String CONFIG_PLUGIN_ID = "TraycerCrashReporting";
    static final String WEB_CONTENT_PROCESS_ENDED = "Web view content process ended";
    // One issue for every such report. Without symbols Sentry would group the
    // report by its stack's bare addresses, into whatever crash shares them.
    static final List<String> WEB_CONTENT_PROCESS_ENDED_FINGERPRINT = Collections.singletonList("web-view-content-process-ended");
    static final String TAG_COMMIT = "commit";
    static final String TAG_WEBVIEW = "webview";
    static final String TAG_RENDER_PROCESS = "render_process";
    static final String WEBVIEW_MAIN = "main";
    static final String WEBVIEW_HOST_PAGE = "host_page";

    // Long enough to write the report to disk and usually to send it, short
    // enough that the main thread is back before WebView ends the app.
    private static final long WEB_CONTENT_REPORT_FLUSH_MILLIS = 1000;

    private NativeCrashReporting() {}

    /** The block's values; a missing key reads as "". */
    static final class Config {
        final String dsn;
        final String release;
        final String environment;
        final String commit;

        private Config(String dsn, String release, String environment, String commit) {
            this.dsn = dsn;
            this.release = release;
            this.environment = environment;
            this.commit = commit;
        }

        static Config from(JSONObject block) {
            return new Config(
                block.optString("dsn", ""),
                block.optString("release", ""),
                block.optString("environment", ""),
                block.optString("commit", "")
            );
        }

        boolean enabled() {
            return !dsn.isEmpty();
        }
    }

    /**
     * Starts reporting in the calling process. The app runs its main process
     * and `:hostpage` (HostPageActivity); each has its own Application, so each
     * starts its own SDK. Both share the SDK's cache directory, which also
     * holds its "already reported" marks for exits Android recorded, so an ANR
     * or native crash is reported once, by whichever process starts next.
     */
    static void start(Context context) {
        Config config = Config.from(CapConfig.loadDefault(context).getPluginConfiguration(CONFIG_PLUGIN_ID).getConfigJSON());
        if (!config.enabled()) return;
        SentryAndroid.init(context, options -> configure(options, config));
    }

    static void configure(SentryAndroidOptions options, Config config) {
        options.setDsn(config.dsn);
        options.setRelease(config.release);
        options.setEnvironment(config.environment);
        if (!config.commit.isEmpty()) options.setTag(TAG_COMMIT, config.commit);
        // The manifest's `io.sentry.proguard-uuid` is "" in a build that was
        // given no `sentryProguardUuid`; "" would still send a ProGuard image.
        if ("".equals(options.getProguardUuid())) options.setProguardUuid(null);
        // The SDK marks frames in-app by the application id; the code lives in
        // the Java package, which differs from it.
        options.addInAppInclude("com.traycer.app");

        options.setSendDefaultPii(false);
        // App runs are counted by the page's sessions only.
        options.setEnableAutoSessionTracking(false);

        // Errors only. Tracing and profiling stay at the SDK's off defaults
        // (no sample rate set).
        options.getLogs().setEnabled(false);
        options.getMetrics().setEnabled(false);
        options.setAttachScreenshot(false);
        options.setAttachViewHierarchy(false);
        options.setEnableAutoActivityLifecycleTracing(false);
        options.setEnableFramesTracking(false);

        // Only app and screen lifecycle breadcrumbs are kept (the projection
        // drops the rest); the others are not collected at all.
        options.setEnableNetworkEventBreadcrumbs(false);
        options.setEnableSystemEventBreadcrumbs(false);
        options.setEnableAppComponentBreadcrumbs(false);
        options.setEnableUserInteractionBreadcrumbs(false);
        options.setEnableRootCheck(false);
        options.setCollectAdditionalContext(false);

        // Native crashes from Android's exit record (Android 12+); no NDK.
        options.setTombstoneEnabled(true);

        options.setBeforeSend((event, hint) -> CrashReportProjection.project(event));
    }

    /**
     * One report when a web view's content process ends, crashed or killed.
     * Flushed before returning: for the main web view, WebView ends the app as
     * soon as its listeners have run.
     */
    static void reportWebContentProcessGone(String webView, boolean crashed) {
        Sentry.captureMessage(WEB_CONTENT_PROCESS_ENDED, SentryLevel.ERROR, scope -> {
            scope.setFingerprint(WEB_CONTENT_PROCESS_ENDED_FINGERPRINT);
            scope.setTag(TAG_WEBVIEW, webView);
            scope.setTag(TAG_RENDER_PROCESS, crashed ? "crashed" : "killed");
        });
        Sentry.flush(WEB_CONTENT_REPORT_FLUSH_MILLIS);
    }
}
