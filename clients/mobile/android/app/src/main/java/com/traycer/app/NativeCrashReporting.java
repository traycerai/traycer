package com.traycer.app;

import android.app.ActivityManager;
import android.app.Application;
import android.content.Context;
import android.os.Build;
import android.os.Process;
import com.getcapacitor.CapConfig;
import io.sentry.SentryEvent;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import java.io.File;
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
    static final String TAG_COMMIT = "commit";

    private static final String WEB_CONTENT_MARKERS = "web-content-process-gone";

    // Set once reporting has started in this process; null while it is off.
    private static WebContentProcessGone webContentProcessGone;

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
     * starts its own SDK and reports its own crashes as they happen.
     */
    static void start(Context context) {
        Config config = Config.from(CapConfig.loadDefault(context).getPluginConfiguration(CONFIG_PLUGIN_ID).getConfigJSON());
        if (!config.enabled()) return;
        WebContentProcessGone reporter = new WebContentProcessGone(new File(context.getNoBackupFilesDir(), WEB_CONTENT_MARKERS));
        boolean mainProcess = context.getPackageName().equals(processName(context));
        SentryAndroid.init(context, options -> configure(options, config, mainProcess, reporter));
        webContentProcessGone = reporter;
        if (mainProcess) new Thread(reporter::replayPending, "WebContentProcessGoneReplay").start();
    }

    static void configure(SentryAndroidOptions options, Config config, boolean mainProcess, WebContentProcessGone reporter) {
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
        // Counts of what the SDK dropped are a separate item on the wire; the
        // projection decides what leaves, so nothing reports on it.
        options.setSendClientReports(false);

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

        // From Android 11 the SDK reads ANRs, and from Android 12 native crashes
        // (no NDK), from the exit record Android keeps for the whole app, every
        // process included, at the next start. Only the main process reads it,
        // so each exit is reported once. Below Android 11 the SDK's ANR
        // detection is instead a watchdog inside each process, which
        // `:hostpage` keeps for its own freezes.
        options.setAnrEnabled(mainProcess || Build.VERSION.SDK_INT < Build.VERSION_CODES.R);
        options.setTombstoneEnabled(mainProcess);

        options.setBeforeSend((event, hint) -> {
            SentryEvent toSend = reporter.replaceRendererAbort(event);
            return toSend == null ? null : CrashReportProjection.project(toSend);
        });
    }

    /** See {@link WebContentProcessGone}; nothing while reporting is off. */
    static void reportWebContentProcessGone(String webView, boolean crashed) {
        if (webContentProcessGone != null) webContentProcessGone.report(webView, crashed);
    }

    private static String processName(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return Application.getProcessName();
        ActivityManager activityManager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (activityManager != null && activityManager.getRunningAppProcesses() != null) {
            for (ActivityManager.RunningAppProcessInfo process : activityManager.getRunningAppProcesses()) {
                if (process.pid == Process.myPid()) return process.processName;
            }
        }
        return context.getPackageName();
    }
}
