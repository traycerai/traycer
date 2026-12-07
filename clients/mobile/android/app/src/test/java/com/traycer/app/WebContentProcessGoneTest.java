package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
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
 * A lost content process and the abort tombstone that follows it, checked as
 * the SDK serialises the event the projection would send.
 */
public class WebContentProcessGoneTest {

    private static final Date EVENT_TIME = new Date(1_700_000_000_000L);
    /** WebView's own abort. Two spaces before webviews. */
    private static final String ABORT =
            "[FATAL:crashpad_client_linux.cc(745)] Render process (17262)'s crash wasn't handled by all associated  webviews, triggering application crash.: Fatal signal SIGTRAP (5), SI_KERNEL (128), pid = 17193 (ai.traycer.app.android)";

    @Test
    public void replace_joinsAMarkerFromTheLastMinute() throws Exception {
        File marker = newMarker();
        SentryId markerId = new SentryId();
        writeMarker(marker, markerId.toString(), "killed", EVENT_TIME.getTime() - 30_000);
        WebContentProcessGone reporter = new WebContentProcessGone(marker);
        try {
            SentryEvent event = abort("Tombstone", ABORT);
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

            SentryEvent replaced = reporter.replaceRendererAbort(event);
            assertFalse(marker.exists());
            assertEquals(markerId, replaced.getEventId());

            SentryEvent projected = CrashReportProjection.project(replaced);
            JSONObject sdk = registrySdk();
            assertTrue(sdk.getJSONArray("packages").length() > 0);
            JSONObject expected = new JSONObject()
                    .put("timestamp", timestamp(EVENT_TIME))
                    .put("event_id", markerId.toString())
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
                            .put("render_process", "killed"))
                    .put("contexts", new JSONObject());
            assertSameJson(expected, json(projected));
            assertFalse(json(projected).toString().contains("a@b.c"));
            assertFalse(json(projected).toString().contains("libcrash.so"));
            assertFalse(json(projected).toString().contains("thread-name-drop"));
        } finally {
            marker.delete();
        }
    }

    @Test
    public void replace_joinsAMergedTombstoneTheSameWay() throws Exception {
        File marker = newMarker();
        SentryId markerId = new SentryId();
        writeMarker(marker, markerId.toString(), "crashed", EVENT_TIME.getTime());
        try {
            SentryEvent replaced = new WebContentProcessGone(marker).replaceRendererAbort(abort("TombstoneMerged", ABORT));
            assertFalse(marker.exists());
            assertEquals(markerId, replaced.getEventId());
            assertEquals("crashed", replaced.getTag("render_process"));
            assertEquals("main", replaced.getTag("webview"));
            assertFalse(json(CrashReportProjection.project(replaced)).has("exception"));
        } finally {
            marker.delete();
        }
    }

    @Test
    public void replace_keepsItsOwnIdWhenNoMarkerWasWritten() throws Exception {
        File marker = newMarker();
        try {
            SentryEvent event = abort("Tombstone", ABORT);
            SentryId ownId = event.getEventId();
            SentryEvent replaced = new WebContentProcessGone(marker).replaceRendererAbort(event);
            assertEquals(ownId, replaced.getEventId());
            assertEquals("crashed", replaced.getTag("render_process"));
            assertEquals("Web view content process ended", replaced.getMessage().getFormatted());
            assertFalse(json(CrashReportProjection.project(replaced)).has("exception"));
            assertFalse(marker.exists());
        } finally {
            marker.delete();
        }
    }

    @Test
    public void replace_ignoresAStaleMarkerAndDeletesIt() throws Exception {
        assertStale(EVENT_TIME.getTime() - 60_001);
        assertStale(EVENT_TIME.getTime() + 1_000);
    }

    @Test
    public void replace_deletesAnUnreadableMarker() throws Exception {
        File marker = newMarker();
        Files.write(marker.toPath(), "not-json".getBytes(StandardCharsets.UTF_8));
        try {
            SentryEvent event = abort("Tombstone", ABORT);
            SentryEvent replaced = new WebContentProcessGone(marker).replaceRendererAbort(event);
            assertEquals(event.getEventId(), replaced.getEventId());
            assertEquals("crashed", replaced.getTag("render_process"));
            assertFalse(marker.exists());
        } finally {
            marker.delete();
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

    private static void assertStale(long writtenAt) throws Exception {
        File marker = newMarker();
        SentryId markerId = new SentryId();
        writeMarker(marker, markerId.toString(), "killed", writtenAt);
        try {
            SentryEvent event = abort("Tombstone", ABORT);
            SentryEvent replaced = new WebContentProcessGone(marker).replaceRendererAbort(event);
            assertEquals(Long.toString(writtenAt), event.getEventId(), replaced.getEventId());
            assertEquals(Long.toString(writtenAt), "crashed", replaced.getTag("render_process"));
            assertFalse(Long.toString(writtenAt), marker.exists());
        } finally {
            marker.delete();
        }
    }

    private static void assertLeftAlone(SentryEvent event) throws Exception {
        File marker = newMarker();
        SentryId markerId = new SentryId();
        writeMarker(marker, markerId.toString(), "killed", EVENT_TIME.getTime() - 1_000);
        byte[] before = Files.readAllBytes(marker.toPath());
        try {
            SentryEvent replaced = new WebContentProcessGone(marker).replaceRendererAbort(event);
            assertSame(event, replaced);
            assertEquals(event.getEventId(), replaced.getEventId());
            assertEquals(new String(before, StandardCharsets.UTF_8), new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8));
        } finally {
            marker.delete();
        }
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

    private static File newMarker() {
        return new File(System.getProperty("java.io.tmpdir"), "web-content-" + UUID.randomUUID() + ".json");
    }

    private static void writeMarker(File marker, String eventId, String renderProcess, long writtenAt) throws IOException {
        JSONObject written = new JSONObject();
        try {
            written.put("eventId", eventId).put("renderProcess", renderProcess).put("writtenAt", writtenAt);
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
        Files.write(marker.toPath(), written.toString().getBytes(StandardCharsets.UTF_8));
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
