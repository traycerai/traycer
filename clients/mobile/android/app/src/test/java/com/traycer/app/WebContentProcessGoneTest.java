package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import io.sentry.JsonSerializer;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.protocol.DebugImage;
import io.sentry.protocol.DebugMeta;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SdkVersion;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryId;
import io.sentry.protocol.SentryThread;
import io.sentry.protocol.User;
import java.io.File;
import java.io.IOException;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/**
 * The abort tombstone that follows a lost content process, checked as the SDK
 * serialises the event the projection would send. A marker that covers the
 * abort drops it; anything else is the same report under an id derived from
 * the abort's own timestamp.
 */
public class WebContentProcessGoneTest {

    private static final Date EVENT_TIME = new Date(1_700_000_000_000L);
    /** WebView's own abort. Two spaces before webviews. */
    private static final String ABORT =
            "[FATAL:crashpad_client_linux.cc(745)] Render process (17262)'s crash wasn't handled by all associated  webviews, triggering application crash.: Fatal signal SIGTRAP (5), SI_KERNEL (128), pid = 17193 (ai.traycer.app.android)";

    @Test
    public void replace_dropsAnAbortAMainMarkerCovers() throws Exception {
        // Both ends of the window: the abort's own time, and 60s earlier.
        assertCovered(EVENT_TIME.getTime());
        assertCovered(EVENT_TIME.getTime() - 60_000);
    }

    @Test
    public void replace_keepsAnAbortAHostPageMarkerDoesNotCover() throws Exception {
        assertNotCovered(WebContentProcessGone.WEBVIEW_HOST_PAGE, EVENT_TIME.getTime());
    }

    @Test
    public void replace_keepsAnAbortOutsideTheMarkerWindow() throws Exception {
        assertNotCovered(WebContentProcessGone.WEBVIEW_MAIN, EVENT_TIME.getTime() - 60_001);
        assertNotCovered(WebContentProcessGone.WEBVIEW_MAIN, EVENT_TIME.getTime() + 1_000);
    }

    @Test
    public void replace_rewritesAnAbortWithNoMarkerUnderADerivedId() throws Exception {
        SentryId derived = derivedId(EVENT_TIME.getTime());
        File firstDir = newMarkersDir();
        File secondDir = newMarkersDir();
        try {
            SentryEvent event = abort("TombstoneMerged", ABORT);
            event.setPlatform("native");
            event.setRelease("traycer-mobile@1.4.0");
            event.setEnvironment("production");
            event.setSdk(new SdkVersion("sentry.java.android", "8.67.0"));
            event.setTag("commit", "abc123");
            event.setTag("user", "should-drop");
            event.setLevel(SentryLevel.FATAL);
            event.setFingerprints(Collections.singletonList("custom"));
            User user = new User();
            user.setEmail("a@b.c");
            event.setUser(user);
            SentryThread thread = new SentryThread();
            thread.setId(7L);
            thread.setName("thread-name-drop");
            event.setThreads(Collections.singletonList(thread));
            DebugImage image = new DebugImage();
            image.setType("elf");
            image.setCodeFile("/data/app/~~K7Vt==/secret/libcrash.so");
            DebugMeta debugMeta = new DebugMeta();
            debugMeta.setImages(Collections.singletonList(image));
            event.setDebugMeta(debugMeta);

            SentryEvent replaced = new WebContentProcessGone(firstDir).replaceRendererAbort(event);
            assertEquals(derived, replaced.getEventId());

            SentryEvent projected = CrashReportProjection.project(replaced);
            JSONObject sdk = registrySdk();
            assertTrue(sdk.getJSONArray("packages").length() > 0);
            JSONObject expected = new JSONObject()
                    .put("timestamp", timestamp(EVENT_TIME))
                    .put("event_id", derived.toString())
                    .put("level", "error")
                    .put("platform", "native")
                    .put("release", "traycer-mobile@1.4.0")
                    .put("environment", "production")
                    .put("sdk", sdk)
                    .put("message", new JSONObject().put("formatted", "Web view content process ended"))
                    .put("fingerprint", new JSONArray().put("web-view-content-process-ended"))
                    .put("tags", new JSONObject()
                            .put("commit", "abc123")
                            .put("webview", "main")
                            .put("render_process", "crashed"))
                    .put("contexts", new JSONObject());
            assertSameJson(expected, json(projected));

            SentryEvent again = new WebContentProcessGone(secondDir).replaceRendererAbort(abort("Tombstone", ABORT));
            assertEquals(derived, again.getEventId());
            assertEquals(EVENT_TIME, again.getTimestamp());
        } finally {
            deleteRecursively(firstDir);
            deleteRecursively(secondDir);
        }
    }

    @Test
    public void replace_leavesATombstoneWithAnotherMessage() throws Exception {
        assertLeftAlone(abort("Tombstone", "Fatal signal SIGSEGV (11), code 1 (SEGV_MAPERR), fault addr 0x0"));
    }

    @Test
    public void replace_leavesANonTombstoneWhoseMessageContainsTheAbortText() throws Exception {
        assertLeftAlone(abort("signal", ABORT));
    }

    @Test
    public void replace_leavesAnOrdinaryCrash() throws Exception {
        assertLeftAlone(abort("UncaughtException", "NullPointerException in the page"));
    }

    private static void assertCovered(long markerTimestamp) throws Exception {
        File dir = newMarkersDir();
        try {
            File marker = writeMarker(dir, new SentryId(), "killed", WebContentProcessGone.WEBVIEW_MAIN, markerTimestamp);
            SentryEvent replaced = new WebContentProcessGone(dir).replaceRendererAbort(abort("Tombstone", ABORT));
            assertNull(Long.toString(markerTimestamp), replaced);
            assertTrue(marker.exists());
        } finally {
            deleteRecursively(dir);
        }
    }

    private static void assertNotCovered(String webView, long markerTimestamp) throws Exception {
        File dir = newMarkersDir();
        try {
            File marker = writeMarker(dir, new SentryId(), "killed", webView, markerTimestamp);
            SentryEvent replaced = new WebContentProcessGone(dir).replaceRendererAbort(abort("Tombstone", ABORT));
            assertEquals(derivedId(EVENT_TIME.getTime()), replaced.getEventId());
            assertEquals(EVENT_TIME, replaced.getTimestamp());
            assertEquals("main", replaced.getTag("webview"));
            assertEquals("crashed", replaced.getTag("render_process"));
            assertEquals("Web view content process ended", replaced.getMessage().getFormatted());
            assertTrue(marker.exists());
        } finally {
            deleteRecursively(dir);
        }
    }

    private static void assertLeftAlone(SentryEvent event) throws Exception {
        File dir = newMarkersDir();
        File marker = writeMarker(dir, new SentryId(), "killed", WebContentProcessGone.WEBVIEW_MAIN, EVENT_TIME.getTime() - 1_000);
        byte[] before = Files.readAllBytes(marker.toPath());
        try {
            SentryEvent replaced = new WebContentProcessGone(dir).replaceRendererAbort(event);
            assertSame(event, replaced);
            assertEquals(event.getEventId(), replaced.getEventId());
            assertEquals(new String(before, StandardCharsets.UTF_8), new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8));
        } finally {
            deleteRecursively(dir);
        }
    }

    /** The id {@code replaceRendererAbort} gives an abort no marker covers. */
    private static SentryId derivedId(long tombstoneTimestamp) {
        String key = "web-view-abort:" + tombstoneTimestamp;
        return new SentryId(UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8)));
    }

    private static SentryEvent abort(String mechanismType, String text) {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        Message message = new Message();
        message.setFormatted(text);
        event.setMessage(message);
        Mechanism mechanism = new Mechanism();
        mechanism.setType(mechanismType);
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        exception.setValue("the wording of the crash");
        exception.setMechanism(mechanism);
        event.setExceptions(Collections.singletonList(exception));
        return event;
    }

    private static File newMarkersDir() {
        return new File(System.getProperty("java.io.tmpdir"), "web-content-" + UUID.randomUUID());
    }

    private static File writeMarker(File dir, SentryId eventId, String renderProcess, String webView, long timestamp) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException(dir.getPath());
        JSONObject written = new JSONObject();
        try {
            written.put("eventId", eventId.toString())
                    .put("timestamp", timestamp)
                    .put("renderProcess", renderProcess)
                    .put("webView", webView);
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
        File file = new File(dir, eventId + ".json");
        Files.write(file.toPath(), written.toString().getBytes(StandardCharsets.UTF_8));
        return file;
    }

    private static void deleteRecursively(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }

    private static JSONObject registrySdk() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setSdk(new SdkVersion("sentry.java.android", "8.67.0"));
        return json(event).getJSONObject("sdk");
    }

    private static String timestamp(Date date) throws IOException, JSONException {
        return json(new SentryEvent(date)).getString("timestamp");
    }

    private static JSONObject json(SentryEvent event) throws IOException, JSONException {
        StringWriter writer = new StringWriter();
        new JsonSerializer(new SentryOptions()).serialize(event, writer);
        return new JSONObject(writer.toString());
    }

    private static void assertSameJson(JSONObject expected, JSONObject actual) throws JSONException {
        String left = canonical(expected);
        String right = canonical(actual);
        if (left.equals(right)) return;
        int i = 0;
        int n = Math.min(left.length(), right.length());
        while (i < n && left.charAt(i) == right.charAt(i)) i++;
        int from = Math.max(0, i - 120);
        fail("json differs at " + i
                + "\nexpected: " + left.substring(from, Math.min(left.length(), i + 160))
                + "\nactual:   " + right.substring(from, Math.min(right.length(), i + 160)));
    }

    private static String canonical(Object value) throws JSONException {
        if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            List<String> names = new ArrayList<>();
            Iterator<?> keys = object.keys();
            while (keys.hasNext()) names.add(String.valueOf(keys.next()));
            Collections.sort(names);
            StringBuilder builder = new StringBuilder("{");
            for (int i = 0; i < names.size(); i++) {
                if (i > 0) builder.append(',');
                String name = names.get(i);
                builder.append(JSONObject.quote(name)).append(':').append(canonical(object.get(name)));
            }
            return builder.append('}').toString();
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            StringBuilder builder = new StringBuilder("[");
            for (int i = 0; i < array.length(); i++) {
                if (i > 0) builder.append(',');
                builder.append(canonical(array.get(i)));
            }
            return builder.append(']').toString();
        }
        if (value instanceof Number) {
            double number = ((Number) value).doubleValue();
            if (!Double.isInfinite(number) && number == Math.rint(number)) return Long.toString((long) number);
            return Double.toString(number);
        }
        if (value instanceof String) return JSONObject.quote((String) value);
        return String.valueOf(value);
    }
}
