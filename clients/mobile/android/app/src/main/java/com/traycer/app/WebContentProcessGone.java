package com.traycer.app;

import io.sentry.EventProcessor;
import io.sentry.Hint;
import io.sentry.SentryEnvelope;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.cache.EnvelopeCache;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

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
 */
final class WebContentProcessGone {
    static final String MESSAGE = "Web view content process ended";
    // One issue for every such report. Without symbols Sentry would group the
    // report by its stack's bare addresses, into whatever crash shares them.
    static final List<String> FINGERPRINT = Collections.singletonList("web-view-content-process-ended");
    static final String TAG_WEBVIEW = "webview";
    static final String TAG_RENDER_PROCESS = "render_process";
    static final String WEBVIEW_MAIN = "main";
    static final String WEBVIEW_HOST_PAGE = "host_page";

    private static final String UNHANDLED_RENDERER_ABORT = "crash wasn't handled by all associated";
    // The SDK's sender reads only `*.envelope` files and deletes one it cannot
    // parse, so the report is written under this suffix and renamed whole.
    private static final String WRITING_SUFFIX = ".tmp";
    // Longer than any write takes, so a `.tmp` this old was left by a process
    // that died writing it.
    private static final long ABANDONED_WRITE_AGE_MILLIS = 60_000;

    private WebContentProcessGone() {}

    static SentryEvent event(String webView, boolean crashed) {
        Message message = new Message();
        message.setFormatted(MESSAGE);
        SentryEvent event = new SentryEvent();
        event.setMessage(message);
        event.setLevel(SentryLevel.ERROR);
        event.setFingerprints(FINGERPRINT);
        event.setTag(TAG_WEBVIEW, webView);
        event.setTag(TAG_RENDER_PROCESS, crashed ? "crashed" : "killed");
        return event;
    }

    /**
     * From the web view's callback, on the main thread, before the process
     * ends. The event gets what the SDK's client would give it before
     * `beforeSend` (its event processors: release, environment, the commit
     * tag, the device, OS and app contexts), then the same projection, and is
     * on disk under its final name before this returns. Serialised now, it
     * names this build even when the next start is an updated app.
     */
    static void storeForNextStart(SentryOptions options, String webView, boolean crashed) {
        SentryEvent event = event(webView, crashed);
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
