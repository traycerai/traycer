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
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One report per incident when a web view's content process ends, crashed or
 * killed.
 *
 * <p>The live report can be lost: for the app's own web view, WebView ends the
 * whole app as soon as its listeners have run, and the SDK's single sending
 * thread may still be busy with an earlier envelope, so the report is not yet
 * on disk. A killed renderer ends the app with SIGKILL, which leaves no trace
 * Android reports later, and Android before 12 records no native crashes. So
 * each incident is first written to a marker file, which is the source of
 * truth: the live report carries the marker's event id and timestamp, the
 * next start of the main process captures the marker again with the same id
 * and timestamp, and Sentry keeps whichever arrives first. A marker is deleted
 * only once its replay has reached the SDK's disk queue.
 *
 * <p>On a crash, Android 12+ also records WebView's resulting abort ("crash
 * wasn't handled by all associated webviews") as a native crash, reported at
 * the next start. A marker covers it, so it is dropped; without one it becomes
 * the same report under an id derived from the abort itself, so a retried
 * abort keeps its identity.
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
    private static final long LIVE_FLUSH_MILLIS = 1000;
    // Off the main thread; as long as the SDK may take to give up on one
    // stalled envelope ahead of the replay.
    private static final long REPLAY_FLUSH_MILLIS = 35_000;
    // WebView aborts within the live flush wait; an abort further from a
    // marker than this belongs to another incident.
    private static final long ABORT_MATCH_WINDOW_MILLIS = 60_000;

    /** One lost content process, as written to its marker. */
    static final class Incident {
        final SentryId eventId;
        final long timestamp;
        final String renderProcess;
        final String webView;

        Incident(SentryId eventId, long timestamp, String renderProcess, String webView) {
            this.eventId = eventId;
            this.timestamp = timestamp;
            this.renderProcess = renderProcess;
            this.webView = webView;
        }

        SentryEvent toEvent() {
            SentryEvent event = new SentryEvent(new Date(timestamp));
            event.setEventId(eventId);
            describe(event, webView, renderProcess);
            return event;
        }

        boolean coversAbortAt(Date abortedAt) {
            long elapsed = abortedAt.getTime() - timestamp;
            return WEBVIEW_MAIN.equals(webView) && elapsed >= 0 && elapsed <= ABORT_MATCH_WINDOW_MILLIS;
        }
    }

    private final File markers;
    // Read before the SDK starts, so the abort reported at this start already
    // sees every marker its incident left.
    private final List<Incident> pending;

    WebContentProcessGone(File markers) {
        this.markers = markers;
        this.pending = readMarkers();
    }

    /** The live report, from the web view's own callback. */
    void report(String webView, boolean crashed) {
        Incident incident = new Incident(new SentryId(), System.currentTimeMillis(), crashed ? RENDERER_CRASHED : RENDERER_KILLED, webView);
        writeMarker(incident);
        Sentry.captureEvent(incident.toEvent());
        Sentry.flush(LIVE_FLUSH_MILLIS);
    }

    /**
     * Captures every marker found at this start again, under its own id and
     * timestamp, and deletes the markers once the SDK has taken them all: a
     * flush that returns before its deadline has drained the queue. If the
     * process dies first, or the flush runs out of time, the markers stay and
     * the next start replays the identical events. Blocks; call it off the
     * main thread, in the main process only.
     */
    void replayPending() {
        if (pending.isEmpty()) return;
        for (Incident incident : pending) Sentry.captureEvent(incident.toEvent());
        long started = System.nanoTime();
        Sentry.flush(REPLAY_FLUSH_MILLIS);
        if ((System.nanoTime() - started) / 1_000_000 >= REPLAY_FLUSH_MILLIS) return;
        for (Incident incident : pending) markerFile(incident.eventId).delete();
    }

    /**
     * WebView's abort tombstone: null when a marker covers its incident,
     * otherwise the same report under an id derived from the abort. Any other
     * event comes back as it came.
     */
    SentryEvent replaceRendererAbort(SentryEvent event) {
        if (!isUnhandledRendererAbort(event)) return event;
        for (Incident incident : pending) {
            if (incident.coversAbortAt(event.getTimestamp())) return null;
        }
        String abortKey = "web-view-abort:" + event.getTimestamp().getTime();
        event.setEventId(new SentryId(UUID.nameUUIDFromBytes(abortKey.getBytes(StandardCharsets.UTF_8))));
        event.setExceptions(null);
        event.setThreads(null);
        event.setDebugMeta(null);
        describe(event, WEBVIEW_MAIN, RENDERER_CRASHED);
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

    private File markerFile(SentryId eventId) {
        return new File(markers, eventId + ".json");
    }

    private void writeMarker(Incident incident) {
        markers.mkdirs();
        try (FileOutputStream out = new FileOutputStream(markerFile(incident.eventId))) {
            JSONObject written = new JSONObject()
                .put("eventId", incident.eventId.toString())
                .put("timestamp", incident.timestamp)
                .put("renderProcess", incident.renderProcess)
                .put("webView", incident.webView);
            out.write(written.toString().getBytes(StandardCharsets.UTF_8));
        } catch (IOException | JSONException ignored) {
            // Without a marker the live report and the abort still report it.
        }
    }

    private List<Incident> readMarkers() {
        File[] files = markers.listFiles();
        if (files == null) return Collections.emptyList();
        List<Incident> incidents = new ArrayList<>();
        for (File file : files) {
            try {
                JSONObject written = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
                incidents.add(new Incident(
                    new SentryId(written.getString("eventId")),
                    written.getLong("timestamp"),
                    written.getString("renderProcess"),
                    written.getString("webView")
                ));
            } catch (IOException | JSONException | IllegalArgumentException e) {
                // Unreadable: nothing in it can be reported.
                file.delete();
            }
        }
        return Collections.unmodifiableList(incidents);
    }
}
