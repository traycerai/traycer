package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import io.sentry.Breadcrumb;
import io.sentry.DataCategory;
import io.sentry.Hint;
import io.sentry.ILogger;
import io.sentry.IScope;
import io.sentry.ITransportFactory;
import io.sentry.JsonSerializer;
import io.sentry.RequestDetails;
import io.sentry.Sentry;
import io.sentry.SentryEnvelope;
import io.sentry.SentryEnvelopeItem;
import io.sentry.SentryEvent;
import io.sentry.SentryItemType;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.clientreport.DiscardReason;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryId;
import io.sentry.protocol.User;
import io.sentry.transport.ITransport;
import io.sentry.transport.RateLimiter;
import java.io.File;
import java.io.IOException;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * {@link NativeCrashReporting} as a capturing transport receives it after
 * {@code Sentry.init} with {@link NativeCrashReporting#configure}. The
 * projection's own allow-list is covered separately.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class NativeCrashReportingTest {

    private static final String DSN = "https://public@sentry.example.test/1";
    private static final String RELEASE = "traycer-mobile@1.4.0";
    private static final String ENVIRONMENT = "production";
    private static final String PROGUARD_UUID = "4c1b0b2a-7c2e-4f3a-9d1e-2a6b8c0d4e5f";

    private final List<SentryEnvelope> envelopes = Collections.synchronizedList(new ArrayList<>());
    /**
     * Added to the timeout {@link io.sentry.transport.ITransport#flush} is asked
     * to wait. {@code replayPending} keeps its markers when the flush takes its
     * whole deadline; the SDK calls the transport's flush on this thread and
     * returns when that call returns, so sleeping past the timeout is that case.
     */
    private long extraFlushMillis;

    @After
    public void closeSentry() {
        Sentry.close();
    }

    @Test
    public void from_readsGivenKeys() throws Exception {
        NativeCrashReporting.Config config = NativeCrashReporting.Config.from(new JSONObject()
                .put("dsn", DSN)
                .put("release", RELEASE)
                .put("environment", ENVIRONMENT)
                .put("commit", "abc123"));
        assertEquals(DSN, config.dsn);
        assertEquals(RELEASE, config.release);
        assertEquals(ENVIRONMENT, config.environment);
        assertEquals("abc123", config.commit);
        assertTrue(config.enabled());
    }

    @Test
    public void from_readsAMissingKeyAsEmpty() throws Exception {
        NativeCrashReporting.Config config = NativeCrashReporting.Config.from(new JSONObject()
                .put("dsn", DSN)
                .put("release", RELEASE)
                .put("environment", ENVIRONMENT));
        assertEquals("", config.commit);
    }

    @Test
    public void enabled_isFalseWithoutADsn() throws Exception {
        NativeCrashReporting.Config missing = NativeCrashReporting.Config.from(new JSONObject());
        assertEquals("", missing.dsn);
        assertFalse(missing.enabled());
        NativeCrashReporting.Config empty = NativeCrashReporting.Config.from(new JSONObject().put("dsn", ""));
        assertEquals("", empty.dsn);
        assertFalse(empty.enabled());
    }

    @Test
    public void configure_setsReleaseEnvironmentAndTheCommitTag() throws Exception {
        init(config("abc123"), null);
        Sentry.captureMessage("ignored");
        JSONObject event = capturedEvent();
        assertEquals(RELEASE, event.getString("release"));
        assertEquals(ENVIRONMENT, event.getString("environment"));
        assertEquals("abc123", event.getJSONObject("tags").getString("commit"));
    }

    @Test
    public void configure_setsNoCommitTagWhenItIsEmpty() throws Exception {
        init(config(""), null);
        Sentry.captureMessage("ignored");
        JSONObject event = capturedEvent();
        assertFalse(event.has("tags") && event.getJSONObject("tags").has("commit"));
    }

    @Test
    public void configure_sendsAProguardImageOnlyForARealUuid() throws Exception {
        init(config(""), "");
        Sentry.captureMessage("build without a mapping");
        assertNull(proguardUuid(capturedEvent()));

        Sentry.close();
        init(config(""), PROGUARD_UUID);
        Sentry.captureMessage("build with a mapping");
        assertEquals(PROGUARD_UUID, proguardUuid(capturedEvent()));
    }

    @Test
    public void configure_sendsNoSession() {
        envelopes.clear();
        SentryAndroid.init(RuntimeEnvironment.getApplication(), options -> {
            options.setTransportFactory(new CapturingTransportFactory(envelopes));
            NativeCrashReporting.configure(options, config("abc123"), true, new WebContentProcessGone(newMarkersDir()));
        });
        // The session starts when the app comes to the foreground. Resuming an
        // activity is that moment; with tracking off, nothing is sent for it.
        Robolectric.buildActivity(Activity.class).setup();
        Sentry.captureMessage("an error");
        Sentry.flush(2_000);
        assertEquals(0, count(SentryItemType.Session));
        assertEquals(1, count(SentryItemType.Event));
    }

    @Test
    public void configure_sendsNoClientReport() throws Exception {
        init(config(""), null);
        SentryOptions live = Sentry.getCurrentScopes().getOptions();
        live.getClientReportRecorder().recordLostEvent(DiscardReason.BEFORE_SEND, DataCategory.Error);
        Sentry.captureMessage("an error");
        Sentry.flush(2_000);
        assertEquals(0, count(SentryItemType.ClientReport));
        assertEquals(1, count(SentryItemType.Event));
        assertEquals(1, envelopes.size());
        // The HTTP transport attaches a client report as it sends. A capturing
        // transport is handed the envelope before that, so ask the recorder
        // for the envelope that transport would have put on the wire.
        SentryEnvelope wire = live.getClientReportRecorder().attachReportToEnvelope(envelopes.get(0));
        int reports = 0;
        for (SentryEnvelopeItem item : wire.getItems()) {
            if (item.getHeader().getType() == SentryItemType.ClientReport) reports++;
        }
        assertEquals(0, reports);
    }

    @Test
    public void configure_readsExitRecordsInTheMainProcess() {
        SentryAndroidOptions main = new SentryAndroidOptions();
        NativeCrashReporting.configure(main, config(""), true, new WebContentProcessGone(newMarkersDir()));
        assertTrue(main.isAnrEnabled());
        assertTrue(main.isTombstoneEnabled());
    }

    @Test
    @Config(sdk = 36)
    public void configure_leavesExitRecordsOffOnTheHostPageFromAndroid11() {
        SentryAndroidOptions hostPage = new SentryAndroidOptions();
        NativeCrashReporting.configure(hostPage, config(""), false, new WebContentProcessGone(newMarkersDir()));
        assertFalse(hostPage.isAnrEnabled());
        assertFalse(hostPage.isTombstoneEnabled());
    }

    @Test
    @Config(sdk = 29)
    public void configure_keepsTheAnrWatchdogOnTheHostPageBeforeAndroid11() {
        SentryAndroidOptions hostPage = new SentryAndroidOptions();
        NativeCrashReporting.configure(hostPage, config(""), false, new WebContentProcessGone(newMarkersDir()));
        assertTrue(hostPage.isAnrEnabled());
        assertFalse(hostPage.isTombstoneEnabled());
    }

    @Test
    public void configure_sendsTheProjectedEvent() throws Exception {
        init(config("abc123"), null);
        SentryEvent event = new SentryEvent();
        User user = new User();
        user.setId("user-1");
        user.setEmail("a@b.c");
        event.setUser(user);
        Message message = new Message();
        message.setFormatted("something else");
        event.setMessage(message);
        SentryException exception = new SentryException();
        exception.setType("IllegalStateException");
        exception.setValue("dsn=secret");
        event.setExceptions(Collections.singletonList(exception));
        event.setLevel(SentryLevel.ERROR);
        Sentry.captureEvent(event);

        JSONObject sent = capturedEvent();
        assertFalse(sent.has("user"));
        assertFalse(sent.has("message"));
        assertFalse(sent.toString().contains("dsn=secret"));
        assertFalse(sent.toString().contains("a@b.c"));
        JSONObject value = sent.getJSONObject("exception").getJSONArray("values").getJSONObject(0);
        assertEquals("IllegalStateException", value.getString("type"));
        assertFalse(value.has("value"));
        assertEquals("error", sent.getString("level"));
    }

    @Test
    public void configure_dropsACoveredAbortAndSendsTheDerivedReport() throws Exception {
        long at = 1_700_000_000_000L;
        File covered = newMarkersDir();
        List<String> logs = new ArrayList<>();
        try {
            writeMarker(covered, new SentryId(), "killed", WebContentProcessGone.WEBVIEW_MAIN, at);
            init(config(""), null, new WebContentProcessGone(covered), logs);
            Sentry.captureEvent(abortTombstone(at));
            Sentry.flush(2_000);
            assertEquals(0, events().size());
            // A thrown beforeSend is an error log. Debug is on, so that line
            // would be here. A null return is the debug line instead, and the
            // scope gains no failure breadcrumb.
            String logged = String.join("\n", logs);
            assertFalse(logged, logged.contains("threw an exception") || logged.contains("callback failed"));
            assertTrue(logged, logged.contains("Event was dropped by beforeSend"));
            assertNoBeforeSendFailure(Sentry.getCurrentScopes().getScope());
            assertNoBeforeSendFailure(Sentry.getCurrentScopes().getIsolationScope());
            assertNoBeforeSendFailure(Sentry.getCurrentScopes().getGlobalScope());
        } finally {
            deleteRecursively(covered);
        }

        Sentry.close();
        File empty = newMarkersDir();
        try {
            init(config(""), null, new WebContentProcessGone(empty), null);
            Sentry.captureEvent(abortTombstone(at));
            JSONObject sent = capturedEvent();
            assertContentProcessReport(sent, "main", "crashed");
            assertEquals(derivedAbortId(at).toString(), sent.getString("event_id"));
            assertEquals(timestampOf(at), sent.getString("timestamp"));
            assertFalse(sent.has("exception"));
        } finally {
            deleteRecursively(empty);
        }
    }

    @Test
    public void listener_returnsFalse() {
        WebView webView = new WebView(RuntimeEnvironment.getApplication());
        boolean handled = new WebContentProcessGoneListener().onRenderProcessGone(webView, detail(true));
        assertFalse(handled);
    }

    @Test
    public void report_forTheMainWebViewWritesAMarkerBesideTheEvent() throws Exception {
        init(config(""), null);
        File markers = newMarkersDir();
        try {
            new WebContentProcessGone(markers).report(WebContentProcessGone.WEBVIEW_MAIN, true);
            assertOneReport(markers, "main", "crashed");
        } finally {
            deleteRecursively(markers);
        }
    }

    @Test
    public void report_forTheHostPageWritesAMarkerBesideTheEvent() throws Exception {
        init(config(""), null);
        File markers = newMarkersDir();
        try {
            new WebContentProcessGone(markers).report(WebContentProcessGone.WEBVIEW_HOST_PAGE, false);
            assertOneReport(markers, "host_page", "killed");
        } finally {
            deleteRecursively(markers);
        }
    }

    @Test
    public void report_writesTheMarkerWhenSentryIsNotInitialised() throws Exception {
        Sentry.close();
        File markers = newMarkersDir();
        try {
            new WebContentProcessGone(markers).report(WebContentProcessGone.WEBVIEW_MAIN, false);

            assertFalse(Sentry.isEnabled());
            assertEquals(0, envelopes.size());
            JSONObject written = onlyMarker(markers);
            assertEquals(32, written.getString("eventId").length());
            assertEquals("killed", written.getString("renderProcess"));
            assertEquals("main", written.getString("webView"));
            assertTrue(written.getLong("timestamp") > 0);
        } finally {
            deleteRecursively(markers);
        }
    }

    @Test
    public void replay_sendsEachMarkerAndDeletesIt() throws Exception {
        File markers = newMarkersDir();
        SentryId mainId = new SentryId();
        SentryId hostId = new SentryId();
        long mainAt = 1_700_000_000_000L;
        long hostAt = 1_700_000_100_000L;
        writeMarker(markers, mainId, "crashed", WebContentProcessGone.WEBVIEW_MAIN, mainAt);
        writeMarker(markers, hostId, "killed", WebContentProcessGone.WEBVIEW_HOST_PAGE, hostAt);
        WebContentProcessGone reporter = new WebContentProcessGone(markers);
        try {
            init(config(""), null);
            reporter.replayPending();
            List<JSONObject> sent = events();
            assertEquals(2, sent.size());
            assertReplayed(sent, mainId, mainAt, "main", "crashed");
            assertReplayed(sent, hostId, hostAt, "host_page", "killed");
            assertEquals(0, markers.listFiles().length);
        } finally {
            deleteRecursively(markers);
        }
    }

    @Test
    public void replay_keepsMarkersWhenTheFlushUsesItsWholeDeadline() throws Exception {
        File markers = newMarkersDir();
        SentryId id = new SentryId();
        long at = 1_700_000_000_000L;
        writeMarker(markers, id, "killed", WebContentProcessGone.WEBVIEW_MAIN, at);
        WebContentProcessGone reporter = new WebContentProcessGone(markers);
        extraFlushMillis = 250;
        try {
            init(config(""), null);
            reporter.replayPending();
            List<JSONObject> sent = events();
            assertEquals(1, sent.size());
            assertEquals(id.toString(), sent.get(0).getString("event_id"));
            assertEquals(1, markers.listFiles().length);
        } finally {
            extraFlushMillis = 0;
            deleteRecursively(markers);
        }
    }

    @Test
    public void replay_doesNothingWhenNothingIsPending() throws Exception {
        init(config(""), null);
        File markers = newMarkersDir();
        assertTrue(markers.mkdirs());
        try {
            new WebContentProcessGone(markers).replayPending();
            assertEquals(0, envelopes.size());
            assertEquals(0, markers.listFiles().length);
        } finally {
            deleteRecursively(markers);
        }
    }

    @Test
    public void replay_dropsAnUnreadableMarker() throws Exception {
        File markers = newMarkersDir();
        assertTrue(markers.mkdirs());
        Files.write(new File(markers, "not-json.json").toPath(), "not-json".getBytes(StandardCharsets.UTF_8));
        Files.write(new File(markers, "missing.json").toPath(),
                new JSONObject().put("eventId", new SentryId().toString()).toString().getBytes(StandardCharsets.UTF_8));
        WebContentProcessGone reporter = new WebContentProcessGone(markers);
        try {
            assertEquals(0, markers.listFiles().length);
            init(config(""), null);
            reporter.replayPending();
            assertEquals(0, envelopes.size());
        } finally {
            deleteRecursively(markers);
        }
    }

    private static void assertContentProcessReport(JSONObject event, String webView, String renderProcess) throws JSONException {
        assertEquals("Web view content process ended", event.getJSONObject("message").getString("formatted"));
        assertEquals("error", event.getString("level"));
        JSONObject tags = event.getJSONObject("tags");
        assertEquals(webView, tags.getString("webview"));
        assertEquals(renderProcess, tags.getString("render_process"));
        assertEquals(2, tags.length());
        JSONArray fingerprint = event.getJSONArray("fingerprint");
        assertEquals(1, fingerprint.length());
        assertEquals("web-view-content-process-ended", fingerprint.getString(0));
    }

    private void init(NativeCrashReporting.Config config, String proguardUuid) {
        init(config, proguardUuid, new WebContentProcessGone(newMarkersDir()), null);
    }

    private void init(NativeCrashReporting.Config config, String proguardUuid, WebContentProcessGone reporter, List<String> logs) {
        envelopes.clear();
        SentryAndroidOptions options = new SentryAndroidOptions();
        if (proguardUuid != null) options.setProguardUuid(proguardUuid);
        if (logs != null) {
            options.setDebug(true);
            options.setLogger(new CapturingLogger(logs));
        }
        options.setTransportFactory(new CapturingTransportFactory(envelopes));
        NativeCrashReporting.configure(options, config, true, reporter);
        Sentry.init(options);
    }

    private static void assertNoBeforeSendFailure(IScope scope) {
        for (Breadcrumb breadcrumb : scope.getBreadcrumbs()) {
            String text = String.valueOf(breadcrumb.getMessage()) + " " + breadcrumb.getCategory()
                    + " " + breadcrumb.getType() + " " + breadcrumb.getData();
            assertFalse(text, text.contains("BeforeSend callback failed") || text.contains("threw an exception"));
        }
    }

    private static SentryEvent abortTombstone(long timestamp) {
        SentryEvent event = new SentryEvent(new Date(timestamp));
        Message message = new Message();
        message.setFormatted(
                "[FATAL:crashpad_client_linux.cc(745)] Render process (17262)'s crash wasn't handled by all associated  webviews, triggering application crash.: Fatal signal SIGTRAP (5), SI_KERNEL (128), pid = 17193 (ai.traycer.app.android)");
        event.setMessage(message);
        Mechanism mechanism = new Mechanism();
        mechanism.setType("Tombstone");
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        exception.setMechanism(mechanism);
        event.setExceptions(Collections.singletonList(exception));
        return event;
    }

    /** The id an uncovered abort keeps: derived from its own timestamp. */
    private static SentryId derivedAbortId(long timestamp) {
        String key = "web-view-abort:" + timestamp;
        return new SentryId(UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8)));
    }

    private void assertOneReport(File markers, String webView, String renderProcess) throws Exception {
        JSONObject event = capturedEvent();
        assertContentProcessReport(event, webView, renderProcess);
        JSONObject written = onlyMarker(markers);
        assertEquals(event.getString("event_id"), written.getString("eventId"));
        assertEquals(renderProcess, written.getString("renderProcess"));
        assertEquals(webView, written.getString("webView"));
        assertEquals(timestampOf(written.getLong("timestamp")), event.getString("timestamp"));
    }

    private void assertReplayed(List<JSONObject> sent, SentryId id, long timestamp, String webView, String renderProcess) throws Exception {
        JSONObject event = null;
        for (JSONObject candidate : sent) {
            if (id.toString().equals(candidate.getString("event_id"))) event = candidate;
        }
        assertNotNull(id.toString(), event);
        assertContentProcessReport(event, webView, renderProcess);
        assertEquals(timestampOf(timestamp), event.getString("timestamp"));
    }

    private static JSONObject onlyMarker(File markers) throws Exception {
        File[] files = markers.listFiles();
        assertEquals(1, files.length);
        JSONObject written = new JSONObject(new String(Files.readAllBytes(files[0].toPath()), StandardCharsets.UTF_8));
        assertEquals(written.getString("eventId") + ".json", files[0].getName());
        assertEquals(4, written.length());
        return written;
    }

    private static File newMarkersDir() {
        return new File(System.getProperty("java.io.tmpdir"), "web-content-" + UUID.randomUUID());
    }

    private static void writeMarker(File dir, SentryId eventId, String renderProcess, String webView, long timestamp) throws IOException {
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
        Files.write(new File(dir, eventId + ".json").toPath(), written.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void deleteRecursively(File file) {
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }

    /** The same timestamp string the SDK writes for an event at {@code millis}. */
    private static String timestampOf(long millis) throws Exception {
        StringWriter writer = new StringWriter();
        new JsonSerializer(new SentryOptions()).serialize(new SentryEvent(new Date(millis)), writer);
        return new JSONObject(writer.toString()).getString("timestamp");
    }

    private NativeCrashReporting.Config config(String commit) {
        try {
            return NativeCrashReporting.Config.from(new JSONObject()
                    .put("dsn", DSN)
                    .put("release", RELEASE)
                    .put("environment", ENVIRONMENT)
                    .put("commit", commit));
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
    }

    private JSONObject capturedEvent() throws JSONException {
        Sentry.flush(2_000);
        List<JSONObject> sent = events();
        assertEquals(sent.toString(), 1, sent.size());
        return sent.get(0);
    }

    private List<JSONObject> events() {
        List<JSONObject> events = new ArrayList<>();
        for (SentryEnvelope envelope : envelopes) {
            for (SentryEnvelopeItem item : envelope.getItems()) {
                if (item.getHeader().getType() != SentryItemType.Event) continue;
                try {
                    events.add(new JSONObject(new String(item.getData(), StandardCharsets.UTF_8)));
                } catch (Exception error) {
                    throw new IllegalStateException(error);
                }
            }
        }
        return events;
    }

    private int count(SentryItemType type) {
        int n = 0;
        for (SentryEnvelope envelope : envelopes) {
            for (SentryEnvelopeItem item : envelope.getItems()) {
                if (item.getHeader().getType() == type) n++;
            }
        }
        return n;
    }

    /** The uuid of the proguard debug image, or null when none was sent. */
    private static String proguardUuid(JSONObject event) throws JSONException {
        if (!event.has("debug_meta")) return null;
        JSONObject meta = event.getJSONObject("debug_meta");
        if (!meta.has("images")) return null;
        JSONArray images = meta.getJSONArray("images");
        String uuid = null;
        for (int i = 0; i < images.length(); i++) {
            JSONObject image = images.getJSONObject(i);
            if (!"proguard".equals(image.optString("type"))) continue;
            assertNull(uuid);
            uuid = image.getString("uuid");
        }
        return uuid;
    }

    private static RenderProcessGoneDetail detail(boolean crashed) {
        return new RenderProcessGoneDetail() {
            @Override
            public boolean didCrash() {
                return crashed;
            }

            @Override
            public int rendererPriorityAtExit() {
                return 0;
            }
        };
    }

    private final class CapturingTransportFactory implements ITransportFactory {

        private final List<SentryEnvelope> envelopes;

        private CapturingTransportFactory(List<SentryEnvelope> envelopes) {
            this.envelopes = envelopes;
        }

        @Override
        public ITransport create(SentryOptions options, RequestDetails requestDetails) {
            return new ITransport() {
                @Override
                public void send(SentryEnvelope envelope, Hint hint) {
                    envelopes.add(envelope);
                }

                @Override
                public void flush(long timeoutMillis) {
                    if (extraFlushMillis <= 0) return;
                    try {
                        Thread.sleep(timeoutMillis + extraFlushMillis);
                    } catch (InterruptedException error) {
                        Thread.currentThread().interrupt();
                    }
                }

                @Override
                public RateLimiter getRateLimiter() {
                    return null;
                }

                @Override
                public void close() {}

                @Override
                public void close(boolean isRestarting) {}
            };
        }
    }

    /** Keeps the lines the SDK logs, so a thrown beforeSend is visible. */
    private static final class CapturingLogger implements ILogger {

        private final List<String> lines;

        private CapturingLogger(List<String> lines) {
            this.lines = lines;
        }

        @Override
        public void log(SentryLevel level, String message, Object... args) {
            lines.add(level + " " + message);
        }

        @Override
        public void log(SentryLevel level, String message, Throwable throwable) {
            lines.add(level + " " + message);
        }

        @Override
        public void log(SentryLevel level, Throwable throwable, String message, Object... args) {
            lines.add(level + " " + message);
        }

        @Override
        public boolean isEnabled(SentryLevel level) {
            return true;
        }
    }
}
