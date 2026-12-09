package com.traycer.app;

import androidx.lifecycle.Lifecycle;
import io.sentry.Breadcrumb;
import io.sentry.DateUtils;
import io.sentry.EventProcessor;
import io.sentry.Hint;
import io.sentry.Sentry;
import io.sentry.SentryEnvelope;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.cache.EnvelopeCache;
import io.sentry.protocol.Contexts;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * One report when a web view's content process ends, crashed or killed.
 *
 * <p>Neither web view's app process outlives the incident for long: WebView
 * ends the whole app as soon as the main web view's listener returns, and the
 * host page closes and ends `:hostpage`. A capture waits for the SDK's single
 * sending thread, which may still be busy with an earlier envelope, so it
 * could be lost with the process. The report is instead built here and
 * written straight into the SDK's envelope cache of the process it happened
 * in, which the SDK sends from at that process's next start (the app's, or
 * the next host page's), as it does the reports it reads from Android's exit
 * record.
 *
 * <p>Reports group by what happened, the same facts on both platforms: the
 * platform, the screen that was open, whether the process crashed or was
 * killed (Android states it), and whether the app was in use or in the
 * background. Each is a tag as well, and the title names them all but the
 * platform, e.g. `canvas (killed, in background)`, so the issue list reads at
 * a glance.
 */
final class WebContentProcessGone {
    static final String MESSAGE = "Web view content process ended";
    // The first of the report's fingerprint: without it Sentry would group the
    // report by its stack's bare addresses, into whatever crash shares them.
    static final String FINGERPRINT_PREFIX = "web-view-content-process-ended";
    static final String TAG_WEBVIEW = "webview";
    static final String TAG_RENDER_PROCESS = "render_process";
    static final String TAG_APP_STATE = "app_state";
    static final String WEBVIEW_MAIN = "main";
    static final String WEBVIEW_HOST_PAGE = "host_page";
    // `:hostpage` runs no page of ours, so nothing tells it a screen: its own
    // is the host page.
    static final String SCREEN_HOST_PAGE = "host_page";
    // The main web view before its page has named a screen.
    static final String SCREEN_UNKNOWN = "unknown";

    private static final String PLATFORM = "android";
    private static final String APP_IN_USE = "in_use";
    private static final String APP_IN_BACKGROUND = "background";
    private static final String IN_BACKGROUND = ", in background";
    private static final Pattern SCREEN_KIND = Pattern.compile("[a-z][a-z_]{0,39}");
    private static final List<String> RENDER_PROCESS_STATES = Arrays.asList("crashed", "killed");
    private static final List<String> APP_STATES = Arrays.asList(APP_IN_USE, APP_IN_BACKGROUND);
    private static final Pattern REPORT_MESSAGE = Pattern.compile(
        Pattern.quote(MESSAGE + ": ") + SCREEN_KIND.pattern()
            + " \\((" + String.join("|", RENDER_PROCESS_STATES) + ")(" + Pattern.quote(IN_BACKGROUND) + ")?\\)");

    private static final String UNHANDLED_RENDERER_ABORT = "crash wasn't handled by all associated";
    // The SDK's sender reads only `*.envelope` files and deletes one it cannot
    // parse, so the report is written under this suffix and renamed whole.
    private static final String WRITING_SUFFIX = ".tmp";
    // Longer than any write takes, so a `.tmp` this old was left by a process
    // that died writing it.
    private static final long ABANDONED_WRITE_AGE_MILLIS = 60_000;

    private WebContentProcessGone() {}

    /**
     * The report, grouped by the screen that was open, whether the process
     * crashed or was killed, and the app's state: see
     * {@link #storeForNextStart} for the rule.
     */
    static SentryEvent event(String webView, boolean crashed, String screen, boolean inBackground) {
        String renderProcess = crashed ? "crashed" : "killed";
        String appState = inBackground ? APP_IN_BACKGROUND : APP_IN_USE;
        Message message = new Message();
        message.setFormatted(MESSAGE + ": " + screen + " (" + renderProcess + (inBackground ? IN_BACKGROUND : "") + ")");
        SentryEvent event = new SentryEvent();
        event.setMessage(message);
        event.setLevel(SentryLevel.ERROR);
        event.setFingerprints(Arrays.asList(FINGERPRINT_PREFIX, PLATFORM, screen, renderProcess, appState));
        event.setTag(TAG_WEBVIEW, webView);
        event.setTag(CrashReportProjection.TAG_SCREEN, screen);
        event.setTag(TAG_RENDER_PROCESS, renderProcess);
        event.setTag(TAG_APP_STATE, appState);
        return event;
    }

    /** A title {@link #event} writes, word by word from its fixed lists. */
    static boolean isReportMessage(String text) {
        return text != null && REPORT_MESSAGE.matcher(text).matches();
    }

    /** A fingerprint {@link #event} writes, word by word from its fixed lists. */
    static boolean isReportFingerprint(List<String> fingerprint) {
        return fingerprint != null
            && fingerprint.size() == 5
            && FINGERPRINT_PREFIX.equals(fingerprint.get(0))
            && PLATFORM.equals(fingerprint.get(1))
            && fingerprint.get(2) != null && SCREEN_KIND.matcher(fingerprint.get(2)).matches()
            && RENDER_PROCESS_STATES.contains(fingerprint.get(3))
            && APP_STATES.contains(fingerprint.get(4));
    }

    /**
     * From the web view's callback, on the main thread, before the process
     * ends. The event gets what the SDK's client would give it before
     * `beforeSend` (its event processors: release, environment, the commit
     * tag, the device, OS and app contexts), then the same projection, and is
     * on disk under its final name before this returns. Serialised now, it
     * names this build even when the next start is an updated app.
     *
     * <p>The rule for the app's state: the process ended in the background
     * when the activity showing its web view (`MainActivity`, or
     * `HostPageActivity` in `:hostpage`) is not resumed as the callback runs.
     * Android calls it at once, and pauses the activity as soon as anything
     * else comes in front, Home included; the app-wide state lags that by
     * 700 ms and is never set in `:hostpage`.
     */
    static void storeForNextStart(SentryOptions options, String webView, boolean crashed, Lifecycle activity) {
        // What the SDK's client would add from the scope, as this report never
        // passes it: the page's screen, counts and trail (`CrashContextPlugin`),
        // and the app's own lifecycle trail.
        Map<String, String> scopeTags = new HashMap<>();
        Contexts scopeContexts = new Contexts();
        List<Breadcrumb> scopeBreadcrumbs = new ArrayList<>();
        AtomicBoolean runOpen = new AtomicBoolean(false);
        Sentry.configureScope(scope -> {
            scopeTags.putAll(scope.getTags());
            scopeContexts.putAll(scope.getContexts());
            scopeBreadcrumbs.addAll(scope.getBreadcrumbs());
            runOpen.set(scope.getSession() != null);
        });
        String screen = WEBVIEW_HOST_PAGE.equals(webView) ? SCREEN_HOST_PAGE : scopeTags.get(CrashReportProjection.TAG_SCREEN);
        if (screen == null || !SCREEN_KIND.matcher(screen).matches()) screen = SCREEN_UNKNOWN;
        boolean inBackground = !activity.getCurrentState().isAtLeast(Lifecycle.State.RESUMED);
        SentryEvent event = event(webView, crashed, screen, inBackground);
        for (Map.Entry<String, String> tag : scopeTags.entrySet()) {
            if (event.getTag(tag.getKey()) == null) event.setTag(tag.getKey(), tag.getValue());
        }
        event.getContexts().putAll(scopeContexts);
        event.setBreadcrumbs(scopeBreadcrumbs);
        Hint hint = new Hint();
        for (EventProcessor processor : options.getEventProcessors()) {
            event = processor.process(event, hint);
            if (event == null) return;
        }
        String cacheDir = options.getCacheDirPath();
        if (cacheDir == null) return;
        File directory = new File(cacheDir);
        directory.mkdirs();
        String name = event.getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE;
        File writing = new File(directory, name + WRITING_SUFFIX);
        try (OutputStream out = new FileOutputStream(writing)) {
            SentryEnvelope envelope = SentryEnvelope.from(options.getSerializer(), CrashReportProjection.project(event), options.getSdkVersion());
            options.getSerializer().serialize(envelope, out);
        } catch (Exception e) {
            options.getLogger().log(SentryLevel.ERROR, "Could not write the web view report", e);
            writing.delete();
            return;
        }
        File published = new File(directory, name);
        if (!writing.renameTo(published)) {
            options.getLogger().log(SentryLevel.ERROR, "Could not store the web view report");
            writing.delete();
            return;
        }
        pruneOldest(directory, options.getMaxCacheItems(), published);
        if (WEBVIEW_MAIN.equals(webView) && !inBackground && runOpen.get()) markRunCrashed(options, directory, event.getTimestamp());
    }

    /**
     * The main web view's end ends the whole app (WebView aborts it), and the
     * abort's own report is dropped, so nothing else marks the app run: it
     * would close as `exited`. The SDK's crash marker, the file its native crash
     * handler leaves (this app has none), makes the next start close the run
     * as crashed, at this time, and delete the marker. Only while a run is
     * open, and only for a restart in use: the next start deletes the marker
     * only when it closes a run, so a marker left with none would crash a
     * later one, and in the background the SDK's 30 s timer can end the run on
     * another thread at any moment. A restart in the background leaves the run
     * to close as the SDK closes it. Known limit, the SDK's own (its native
     * crash marker falls the same way): when the next start gives up closing
     * the previous run because its session file is slow to arrive, the marker
     * is consumed one launch later and can land on the next run, and release
     * health can count that crash twice.
     */
    private static void markRunCrashed(SentryOptions options, File cacheDirectory, Date endedAt) {
        File marker = new File(cacheDirectory, EnvelopeCache.NATIVE_CRASH_MARKER_FILE);
        marker.getParentFile().mkdirs();
        try (OutputStream out = new FileOutputStream(marker)) {
            out.write(DateUtils.getTimestamp(endedAt).getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            options.getLogger().log(SentryLevel.ERROR, "Could not mark the app run as crashed", e);
        }
    }

    /**
     * At the SDK's start: the SDK never reads or removes a `.tmp`, so one a
     * process died writing would otherwise stay in its cache folder for good.
     */
    static void deleteAbandonedWrites(SentryOptions options) {
        String cacheDir = options.getCacheDirPath();
        if (cacheDir == null) return;
        long abandonedBefore = System.currentTimeMillis() - ABANDONED_WRITE_AGE_MILLIS;
        for (File writing : files(new File(cacheDir), WRITING_SUFFIX)) {
            if (writing.lastModified() < abandonedBefore) writing.delete();
        }
    }

    /**
     * The SDK caps its cache (`maxCacheItems`) on its own writes only, so an
     * offline crash loop could grow the folder without bound. Over the cap
     * the oldest reports go, never the one just published, as the SDK's own
     * rotation drops its oldest for new ones. Pruning runs after publishing:
     * a process that dies in between leaves the folder one over the cap,
     * which the SDK sends all the same, and never loses an old report for a
     * new one that was not stored.
     */
    private static void pruneOldest(File directory, int maxItems, File published) {
        File[] stored = files(directory, EnvelopeCache.SUFFIX_ENVELOPE_FILE);
        Arrays.sort(stored, Comparator.comparingLong(File::lastModified));
        int excess = stored.length - maxItems;
        for (int i = 0; i < stored.length && excess > 0; i++) {
            if (stored[i].equals(published)) continue;
            stored[i].delete();
            excess--;
        }
    }

    private static File[] files(File directory, String suffix) {
        File[] files = directory.listFiles((dir, name) -> name.endsWith(suffix));
        return files == null ? new File[0] : files;
    }

    /**
     * WebView's abort after a renderer crash ("crash wasn't handled by all
     * associated webviews"), which Android 12+ records as a native crash of
     * the app and the SDK reports at the next start. Always dropped: the
     * report stored by {@link #storeForNextStart} already covers the incident.
     */
    static boolean isUnhandledRendererAbort(SentryEvent event) {
        Message message = event.getMessage();
        if (message == null || message.getFormatted() == null) return false;
        if (!message.getFormatted().contains(UNHANDLED_RENDERER_ABORT)) return false;
        if (event.getExceptions() == null) return false;
        for (SentryException exception : event.getExceptions()) {
            Mechanism mechanism = exception.getMechanism();
            if (mechanism != null && mechanism.getType() != null && mechanism.getType().startsWith("Tombstone")) return true;
        }
        return false;
    }
}
