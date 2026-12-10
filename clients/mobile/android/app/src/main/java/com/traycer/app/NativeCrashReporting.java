package com.traycer.app;

import android.app.ActivityManager;
import android.app.Application;
import android.app.ApplicationExitInfo;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.os.Build;
import android.os.Process;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.CapConfig;
import io.sentry.Breadcrumb;
import io.sentry.Hint;
import io.sentry.Sentry;
import io.sentry.SentryEvent;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import io.sentry.hints.AbnormalExit;
import io.sentry.hints.NativeCrashExit;
import io.sentry.protocol.Browser;
import io.sentry.util.HintUtils;
import java.io.File;
import java.util.ArrayList;
import java.util.Date;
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
    static final String TAG_COMMIT = "commit";

    // The SDK's cache folder in `:hostpage`. The SDK writes cached reports in
    // place and deletes one it cannot read, so a process sending from a folder
    // another process is writing to can lose that report.
    private static final String HOST_PAGE_CACHE_DIR = "sentry-hostpage";
    // The process a host page runs in (`HostPageActivity` on main). Nothing on
    // this release line starts one, so no exit record names it here.
    static final String HOST_PAGE_PROCESS_SUFFIX = ":hostpage";

    // Set once reporting has started in this process; null while it is off.
    private static SentryAndroidOptions started;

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
        boolean mainProcess = context.getPackageName().equals(processName(context));
        SentryAndroid.init(context, options -> {
            configure(context, options, config, mainProcess);
            started = options;
        });
        if (started != null) WebContentProcessGone.deleteAbandonedWrites(started);
    }

    static void configure(Context context, SentryAndroidOptions options, Config config, boolean mainProcess) {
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
        // App runs are counted here, as sessions, by the main process alone:
        // `:hostpage` is part of a run, not one. `init` has already set the
        // distinct id to the SDK's installation id, kept for the life of the
        // install; cleared, a session carries no id at all.
        options.setEnableAutoSessionTracking(mainProcess);
        options.setDistinctId(null);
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
        // The SDK's additional device context stays at its default (on): it
        // is what reads free and low memory, the only parts the projection
        // keeps.

        // From Android 11 the SDK reads ANRs, and from Android 12 native crashes
        // (no NDK), from the exit record Android keeps for the whole app, every
        // process included, at the next start. Only the main process reads it,
        // so each exit is reported once. Below Android 11 the SDK's ANR
        // detection is instead a watchdog inside each process, which
        // `:hostpage` keeps for its own freezes.
        options.setAnrEnabled(mainProcess || Build.VERSION.SDK_INT < Build.VERSION_CODES.R);
        options.setTombstoneEnabled(mainProcess);
        // What a process caches, its web view report included, is sent at
        // that process's next start: the app's, or the next host page's.
        if (!mainProcess) options.setCacheDirPath(new File(context.getCacheDir(), HOST_PAGE_CACHE_DIR).getAbsolutePath());

        options.setBeforeSend((event, hint) -> {
            if (WebContentProcessGone.isUnhandledRendererAbort(event)) return null;
            if (isHostPageExit(context, hint)) dropMainPageContext(event);
            return CrashReportProjection.project(event);
        });
    }

    /**
     * Whether this report is of an exit Android recorded for `:hostpage`. The
     * main process reads the exit records of every process at its next start,
     * and the SDK fills each in from the main process's saved scope, the
     * page's. Neither the event nor its hint names the process, but the hint
     * keeps the record's time, which finds it in Android's list.
     */
    private static boolean isHostPageExit(Context context, Hint hint) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        Object exit = HintUtils.getSentrySdkHint(hint);
        Long exitedAt = exit instanceof AbnormalExit ? ((AbnormalExit) exit).timestamp()
            : exit instanceof NativeCrashExit ? ((NativeCrashExit) exit).timestamp()
            : null;
        if (exitedAt == null) return false;
        String hostPage = context.getPackageName() + HOST_PAGE_PROCESS_SUFFIX;
        ActivityManager activityManager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        for (ApplicationExitInfo record : activityManager.getHistoricalProcessExitReasons(null, 0, 0)) {
            if (record.getTimestamp() == exitedAt && hostPage.equals(record.getProcessName())) return true;
        }
        return false;
    }

    /** `:hostpage` runs no page of ours: nothing the main page set describes it. */
    private static void dropMainPageContext(SentryEvent event) {
        event.setTag(CrashReportProjection.TAG_SCREEN, WebContentProcessGone.SCREEN_HOST_PAGE);
        event.getContexts().remove(CrashReportProjection.CONTEXT_SCREEN_DETAILS);
        event.getContexts().remove(Browser.TYPE);
        if (event.getBreadcrumbs() == null) return;
        List<Breadcrumb> kept = new ArrayList<>(event.getBreadcrumbs());
        kept.removeIf(breadcrumb -> CrashContextPlugin.PAGE_ORIGIN.equals(breadcrumb.getOrigin()));
        event.setBreadcrumbs(kept);
    }

    /**
     * Puts each trim Android asks of this process into the trail, with its
     * level and time, so a crash report shows whether Android warned before it
     * ended the app or its page, how early, and at what level. The SDK's own
     * entry for it (app component breadcrumbs, off above) keeps only the
     * background levels, at most one a minute. `TRIM_MEMORY_UI_HIDDEN` is left
     * out: it says the app went out of sight, which the lifecycle entries
     * already show. From Android 14 the only other level Android sends is
     * `TRIM_MEMORY_BACKGROUND`. Nothing is kept while reporting is off.
     */
    static void recordMemoryPressure(int trimLevel) {
        if (trimLevel == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) return;
        Sentry.addBreadcrumb(CrashReportProjection.memoryPressure(new Date(), trimLevel));
    }

    /** See {@link WebContentProcessGone#storeForNextStart}; nothing while reporting is off. */
    static void reportWebContentProcessGone(String webView, boolean crashed, Lifecycle activity) {
        if (started != null) WebContentProcessGone.storeForNextStart(started, webView, crashed, activity);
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
