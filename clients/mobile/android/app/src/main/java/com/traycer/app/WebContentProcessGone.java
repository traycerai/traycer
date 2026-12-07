package com.traycer.app;

import io.sentry.Sentry;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryId;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One report per incident when a web view's content process ends, crashed
 * or killed.
 *
 * <p>For the app's own web view, WebView ends the whole app as soon as its
 * listeners have run, and the report may not be on disk by then: the SDK's
 * single sending thread can still be busy with an earlier envelope. On a
 * crash, Android 12+ also records the resulting abort as a native crash
 * (WebView's "crash wasn't handled by all associated webviews"), which the
 * SDK reports at the next launch. So before capturing, the event id is
 * written to a marker file, and the abort is turned into the same report
 * under that id: whichever of the two reaches Sentry first stands, and
 * Sentry discards the other as a duplicate.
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

    private static final String RENDERER_CRASHED = "crashed";
    private static final String RENDERER_KILLED = "killed";
    private static final String UNHANDLED_RENDERER_ABORT = "crash wasn't handled by all associated";
    // Long enough to write the report to disk and usually to send it, short
    // enough that the main thread is back before WebView ends the app.
    private static final long FLUSH_MILLIS = 1000;
    // The abort follows the report within the flush wait; a marker further
    // from the tombstone than this belongs to another incident.
    private static final long MARKER_MATCH_WINDOW_MILLIS = 60_000;

    private final File marker;

    WebContentProcessGone(File marker) {
        this.marker = marker;
    }

    /** The live report, from the web view's own callback. */
    void report(String webView, boolean crashed) {
        SentryId eventId = new SentryId();
        // Only the app's own web view takes the app down with it.
        if (WEBVIEW_MAIN.equals(webView)) writeMarker(eventId, crashed);
        SentryEvent event = new SentryEvent();
        event.setEventId(eventId);
        describe(event, webView, crashed ? RENDERER_CRASHED : RENDERER_KILLED);
        Sentry.captureEvent(event);
        Sentry.flush(FLUSH_MILLIS);
    }

    /**
     * WebView's abort tombstone rewritten as the report it follows, under the
     * marker's event id when the marker belongs to it; any other event as it
     * came.
     */
    SentryEvent replaceRendererAbort(SentryEvent event) {
        if (!isUnhandledRendererAbort(event)) return event;
        String renderProcess = RENDERER_CRASHED;
        JSONObject written = readAndDeleteMarker();
        if (written != null && belongsTo(written, event.getTimestamp())) {
            event.setEventId(new SentryId(written.optString("eventId")));
            renderProcess = written.optString("renderProcess", RENDERER_CRASHED);
        }
        event.setExceptions(null);
        event.setThreads(null);
        event.setDebugMeta(null);
        describe(event, WEBVIEW_MAIN, renderProcess);
        return event;
    }

    private static void describe(SentryEvent event, String webView, String renderProcess) {
        Message message = new Message();
        message.setFormatted(MESSAGE);
        event.setMessage(message);
        event.setLevel(SentryLevel.ERROR);
        event.setFingerprints(FINGERPRINT);
        event.setTag(TAG_WEBVIEW, webView);
        event.setTag(TAG_RENDER_PROCESS, renderProcess);
    }

    private static boolean isUnhandledRendererAbort(SentryEvent event) {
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

    private static boolean belongsTo(JSONObject written, Date abortedAt) {
        long elapsed = abortedAt.getTime() - written.optLong("writtenAt", 0);
        return elapsed >= 0 && elapsed <= MARKER_MATCH_WINDOW_MILLIS;
    }

    private void writeMarker(SentryId eventId, boolean crashed) {
        try (FileOutputStream out = new FileOutputStream(marker)) {
            JSONObject written = new JSONObject()
                .put("eventId", eventId.toString())
                .put("renderProcess", crashed ? RENDERER_CRASHED : RENDERER_KILLED)
                .put("writtenAt", System.currentTimeMillis());
            out.write(written.toString().getBytes(StandardCharsets.UTF_8));
        } catch (IOException | JSONException ignored) {
            // Without a marker the abort is still reported, under its own id.
        }
    }

    private JSONObject readAndDeleteMarker() {
        if (!marker.exists()) return null;
        try {
            return new JSONObject(new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            return null;
        } finally {
            marker.delete();
        }
    }
}
