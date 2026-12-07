package com.traycer.app;

import io.sentry.EventProcessor;
import io.sentry.Hint;
import io.sentry.SentryEnvelope;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import java.io.IOException;
import java.util.Collections;
import java.util.List;

/**
 * One report when a web view's content process ends, crashed or killed.
 *
 * <p>The host page's process lives on, so its report is an ordinary capture.
 * The app's own web view is different: WebView ends the whole app as soon as
 * its listeners return, before the SDK's single sending thread, which may
 * still be busy with an earlier envelope, has written a capture to disk. So
 * that report is built here and written straight into the SDK's envelope
 * cache, which the SDK sends from at the next start, as it does the reports
 * it reads from Android's exit record.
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
     * The app's own web view, on the main thread before WebView ends the app.
     * The event gets what the SDK's client would give it before `beforeSend`
     * (its event processors: release, environment, the commit tag, the device,
     * OS and app contexts), then the same projection, and is written to disk
     * before this returns. Serialised now, it names this build even when the
     * next start is an updated app.
     */
    static void storeForNextStart(SentryOptions options, boolean crashed) {
        SentryEvent event = event(WEBVIEW_MAIN, crashed);
        Hint hint = new Hint();
        for (EventProcessor processor : options.getEventProcessors()) {
            event = processor.process(event, hint);
            if (event == null) return;
        }
        try {
            SentryEnvelope envelope = SentryEnvelope.from(options.getSerializer(), CrashReportProjection.project(event), options.getSdkVersion());
            options.getEnvelopeDiskCache().storeEnvelope(envelope, hint);
        } catch (IOException e) {
            options.getLogger().log(SentryLevel.ERROR, "Could not store the web view report", e);
        }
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
