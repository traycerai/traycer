package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.content.Context;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import io.sentry.DataCategory;
import io.sentry.EventProcessor;
import io.sentry.Hint;
import io.sentry.ISentryExecutorService;
import io.sentry.ISerializer;
import io.sentry.ITransportFactory;
import io.sentry.RequestDetails;
import io.sentry.Sentry;
import io.sentry.SentryEnvelope;
import io.sentry.SentryEnvelopeItem;
import io.sentry.SentryEvent;
import io.sentry.SentryItemType;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import io.sentry.android.core.cache.AndroidEnvelopeCache;
import io.sentry.cache.EnvelopeCache;
import io.sentry.clientreport.DiscardReason;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryId;
import io.sentry.protocol.User;
import io.sentry.transport.ITransport;
import io.sentry.transport.RateLimiter;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * {@link NativeCrashReporting} as a capturing transport receives it after
 * {@code Sentry.init} with {@link NativeCrashReporting#configure}. The main
 * web view's report is the envelope {@code reportMainWebViewGone} stores.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class NativeCrashReportingTest {

    private static final String DSN = "https://public@sentry.example.test/1";
    private static final String RELEASE = "traycer-mobile@1.4.0";
    private static final String ENVIRONMENT = "production";
    private static final String PROGUARD_UUID = "4c1b0b2a-7c2e-4f3a-9d1e-2a6b8c0d4e5f";
    private static final String ABORT =
            "[FATAL:crashpad_client_linux.cc(745)] Render process (17262)'s crash wasn't handled by all associated  webviews, triggering application crash.: Fatal signal SIGTRAP (5), SI_KERNEL (128), pid = 17193 (ai.traycer.app.android)";

    private final List<SentryEnvelope> envelopes = Collections.synchronizedList(new ArrayList<>());

    @Before
    public void clearCachedEnvelopes() throws Exception {
        setStarted(null);
        deleteEnvelopes(RuntimeEnvironment.getApplication().getCacheDir());
    }

    @After
    public void closeSentry() throws Exception {
        try {
            setStarted(null);
        } finally {
            Sentry.close();
            deleteEnvelopes(RuntimeEnvironment.getApplication().getCacheDir());
        }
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
            NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), options, config("abc123"), true);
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
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), main, config(""), true);
        assertTrue(main.isAnrEnabled());
        assertTrue(main.isTombstoneEnabled());
    }

    @Test
    @Config(sdk = 36)
    public void configure_leavesExitRecordsOffOnTheHostPageFromAndroid11() {
        SentryAndroidOptions hostPage = new SentryAndroidOptions();
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), hostPage, config(""), false);
        assertFalse(hostPage.isAnrEnabled());
        assertFalse(hostPage.isTombstoneEnabled());
    }

    @Test
    @Config(sdk = 29)
    public void configure_keepsTheAnrWatchdogOnTheHostPageBeforeAndroid11() {
        SentryAndroidOptions hostPage = new SentryAndroidOptions();
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), hostPage, config(""), false);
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
        exception.setValue("Failed for a.b@c.com at https://h.example/p?q=1 (id 42)");
        event.setExceptions(Collections.singletonList(exception));
        event.setLevel(SentryLevel.ERROR);
        Sentry.captureEvent(event);

        JSONObject sent = capturedEvent();
        assertFalse(sent.has("user"));
        assertFalse(sent.has("message"));
        assertFalse(sent.toString().contains("a.b@c.com"));
        assertFalse(sent.toString().contains("a@b.c"));
        JSONObject value = sent.getJSONObject("exception").getJSONArray("values").getJSONObject(0);
        assertEquals("IllegalStateException", value.getString("type"));
        assertEquals(
                "Failed for <email> at https://h.example/p?q=1 (id 42)",
                value.getString("value"));
        assertEquals("error", sent.getString("level"));
    }

    @Test
    public void configure_leavesAdditionalContextOn() {
        SentryAndroidOptions options = new SentryAndroidOptions();
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), options, config(""), true);
        assertTrue(options.isCollectAdditionalContext());
    }

    @Test
    public void reportMainWebViewGone_storesTheReportAndSendsNothing() throws Exception {
        Started crashed = start(true, "abc123", null);
        NativeCrashReporting.reportMainWebViewGone(true);
        assertEquals(envelopes.toString(), 0, envelopes.size());
        assertStoredReport(crashed, "crashed", "abc123");

        Sentry.close();
        setStarted(null);
        deleteEnvelopes(RuntimeEnvironment.getApplication().getCacheDir());
        Started killed = start(true, "abc123", null);
        NativeCrashReporting.reportMainWebViewGone(false);
        assertEquals(envelopes.toString(), 0, envelopes.size());
        assertStoredReport(killed, "killed", "abc123");
    }

    @Test
    public void reportMainWebViewGone_storesTheProjectedEvent() throws Exception {
        Started started = start(true, "abc123", "not-on-the-wire");
        assertEquals("not-on-the-wire", started.options.getTags().get("dropped"));
        assertTrue(hasProcessor(started.options, "DefaultAndroidEventProcessor"));
        NativeCrashReporting.reportMainWebViewGone(true);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertNull(event.getUser());
        assertNull(event.getTag("dropped"));
        assertEquals("main", event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("abc123", event.getTag(NativeCrashReporting.TAG_COMMIT));
    }

    @Test
    public void reportMainWebViewGone_isSentAtTheNextStart() throws Exception {
        Started first = start(true, "abc123", null);
        NativeCrashReporting.reportMainWebViewGone(true);
        File stored = onlyEnvelope(cacheDirectory(first.options));
        SentryId id = readStoredEvent(first.options, stored).getEventId();
        assertEquals(0, envelopes.size());

        Sentry.close();
        setStarted(null);
        start(true, "abc123", null);
        assertEquals(envelopes.toString(), 1, envelopes.size());
        SentryEvent sent = readEvent(Sentry.getCurrentScopes().getOptions().getSerializer(), envelopes.get(0));
        assertEquals(id, sent.getEventId());
        assertEquals(id, envelopes.get(0).getHeader().getEventId());
        assertEquals("main", sent.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("crashed", sent.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertFalse(stored.exists());
    }

    @Test
    public void reportMainWebViewGone_writesNothingWhileReportingIsOff() throws Exception {
        setStarted(null);
        Sentry.close();
        File cache = RuntimeEnvironment.getApplication().getCacheDir();
        int before = countEnvelopes(cache);
        NativeCrashReporting.reportMainWebViewGone(true);
        NativeCrashReporting.reportMainWebViewGone(false);
        assertEquals(before, countEnvelopes(cache));
        assertEquals(0, envelopes.size());
    }

    @Test
    public void beforeSend_dropsAnUnhandledRendererAbort() throws Exception {
        init(config("abc123"), null);
        Sentry.captureEvent(tombstone(ABORT, "Tombstone"));
        Sentry.flush(2_000);
        assertEquals(0, events().size());

        envelopes.clear();
        Sentry.captureEvent(tombstone("The UI thread was unresponsive", "Tombstone"));
        assertLeftProjected(capturedEvent(), "SIGTRAP");

        envelopes.clear();
        Sentry.captureEvent(tombstone(ABORT, "UncaughtException"));
        assertLeftProjected(capturedEvent(), "SIGTRAP");

        envelopes.clear();
        SentryEvent crash = new SentryEvent();
        Message message = new Message();
        message.setFormatted("ordinary crash");
        crash.setMessage(message);
        crash.setLevel(SentryLevel.ERROR);
        SentryException exception = new SentryException();
        exception.setType("IllegalStateException");
        exception.setValue("secret-value");
        crash.setExceptions(Collections.singletonList(exception));
        User user = new User();
        user.setId("user-1");
        crash.setUser(user);
        Sentry.captureEvent(crash);
        assertLeftProjected(capturedEvent(), "IllegalStateException");
    }

    @Test
    public void reportHostPageWebViewGone_sendsALiveReport() throws Exception {
        init(config("abc123"), null);
        envelopes.clear();
        NativeCrashReporting.reportHostPageWebViewGone(false);
        JSONObject event = capturedEvent();
        assertContentProcessReport(event, "host_page", "killed");
        assertEquals(RELEASE, event.getString("release"));
        assertEquals(ENVIRONMENT, event.getString("environment"));
        assertEquals("abc123", event.getJSONObject("tags").getString("commit"));
    }

    @Test
    public void configure_keepsTheMainCacheAndGivesTheHostPageItsOwnFolder() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        Started main = start(true, "abc123", null);
        assertEquals(cachePath(context, "sentry"), main.options.getCacheDirPath());
        NativeCrashReporting.reportMainWebViewGone(true);
        assertEquals(0, envelopes.size());
        File landed = onlyEnvelope(cacheDirectory(main.options));
        assertEquals(main.options.getCacheDirPath(), landed.getParentFile().getAbsolutePath());
        assertEquals(0, countEnvelopes(new File(context.getCacheDir(), "sentry-hostpage")));

        Sentry.close();
        setStarted(null);
        deleteEnvelopes(context.getCacheDir());
        Started host = start(false, "abc123", null);
        assertEquals(cachePath(context, "sentry-hostpage"), host.options.getCacheDirPath());
        NativeCrashReporting.reportMainWebViewGone(false);
        assertEquals(0, envelopes.size());
        File hostLanded = onlyEnvelope(new File(host.options.getCacheDirPath()));
        assertEquals(host.options.getCacheDirPath(), hostLanded.getParentFile().getAbsolutePath());
        assertEquals(0, countEnvelopes(new File(context.getCacheDir(), "sentry")));
    }

    @Test
    public void listener_returnsFalse() {
        WebView webView = new WebView(RuntimeEnvironment.getApplication());
        boolean handled = new WebContentProcessGoneListener().onRenderProcessGone(webView, detail(true));
        assertFalse(handled);
    }

    /**
     * {@code reportMainWebViewGone} stores with the options {@code start} saved.
     * {@code start} reads the generated Capacitor config, so a test saves the
     * same field after initialising through {@code configure}.
     */
    private static void setStarted(SentryAndroidOptions options) throws Exception {
        Field field = NativeCrashReporting.class.getDeclaredField("started");
        field.setAccessible(true);
        field.set(null, options);
    }

    private Started start(boolean mainProcess, String commit, String extraTag) throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        envelopes.clear();
        TrackingExecutor executor = new TrackingExecutor();
        SentryAndroidOptions[] configured = new SentryAndroidOptions[1];
        SentryAndroid.init(context, options -> {
            options.setTransportFactory(new CapturingTransportFactory(envelopes));
            options.setExecutorService(executor);
            NativeCrashReporting.configure(context, options, config(commit), mainProcess);
            if (extraTag != null) options.setTag("dropped", extraTag);
            configured[0] = options;
        });
        assertNotNull(configured[0]);
        assertSame(executor, configured[0].getExecutorService());
        // The next start's sender lists the cache once, from this executor.
        // Wait that scan out before a test writes an envelope of its own.
        executor.idle();
        setStarted(configured[0]);
        return new Started(configured[0]);
    }

    private void assertStoredReport(Started started, String renderProcess, String commit) throws Exception {
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertEquals(WebContentProcessGone.MESSAGE, event.getMessage().getFormatted());
        assertEquals(SentryLevel.ERROR, event.getLevel());
        assertEquals(WebContentProcessGone.FINGERPRINT, event.getFingerprints());
        assertEquals(WebContentProcessGone.WEBVIEW_MAIN, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals(renderProcess, event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertEquals(RELEASE, event.getRelease());
        assertEquals(ENVIRONMENT, event.getEnvironment());
        assertEquals(commit, event.getTag(NativeCrashReporting.TAG_COMMIT));
        assertEquals(
                new HashSet<>(Arrays.asList(
                        NativeCrashReporting.TAG_COMMIT,
                        WebContentProcessGone.TAG_WEBVIEW,
                        WebContentProcessGone.TAG_RENDER_PROCESS)),
                new HashSet<>(event.getTags().keySet()));
    }

    private static void assertContentProcessReport(JSONObject event, String webView, String renderProcess) throws JSONException {
        assertEquals("Web view content process ended", event.getJSONObject("message").getString("formatted"));
        assertEquals("error", event.getString("level"));
        JSONObject tags = event.getJSONObject("tags");
        assertEquals(webView, tags.getString("webview"));
        assertEquals(renderProcess, tags.getString("render_process"));
        JSONArray fingerprint = event.getJSONArray("fingerprint");
        assertEquals(1, fingerprint.length());
        assertEquals("web-view-content-process-ended", fingerprint.getString(0));
    }

    /** A crash beforeSend did not turn into the web view report, after the projection. */
    private static void assertLeftProjected(JSONObject sent, String type) throws JSONException {
        assertFalse(sent.has("user"));
        assertFalse(sent.has("message"));
        assertFalse(sent.toString().contains("user-1"));
        assertFalse(sent.has("tags") && sent.getJSONObject("tags").has("webview"));
        assertFalse(sent.has("fingerprint")
                && sent.getJSONArray("fingerprint").toString().contains("web-view-content-process-ended"));
        JSONObject value = sent.getJSONObject("exception").getJSONArray("values").getJSONObject(0);
        assertEquals(type, value.getString("type"));
        assertEquals("secret-value", value.getString("value"));
    }

    private static SentryEvent tombstone(String formatted, String mechanismType) {
        SentryEvent event = new SentryEvent();
        Message message = new Message();
        message.setFormatted(formatted);
        event.setMessage(message);
        event.setLevel(SentryLevel.ERROR);
        Mechanism mechanism = new Mechanism();
        mechanism.setType(mechanismType);
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        exception.setValue("secret-value");
        exception.setMechanism(mechanism);
        event.setExceptions(Collections.singletonList(exception));
        User user = new User();
        user.setId("user-1");
        event.setUser(user);
        return event;
    }

    private void init(NativeCrashReporting.Config config, String proguardUuid) {
        envelopes.clear();
        SentryAndroidOptions options = new SentryAndroidOptions();
        if (proguardUuid != null) options.setProguardUuid(proguardUuid);
        options.setTransportFactory(new CapturingTransportFactory(envelopes));
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), options, config, true);
        Sentry.init(options);
    }

    /** The SDK's cache folder for this DSN: {@code <cache>/<name>/<sha1(dsn)>}. */
    private static String cachePath(Context context, String name) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-1").digest(DSN.getBytes(StandardCharsets.UTF_8));
        StringBuilder hash = new StringBuilder();
        for (byte bits : digest) hash.append(String.format("%02x", bits));
        return new File(new File(context.getCacheDir(), name), hash.toString()).getAbsolutePath();
    }

    private static File cacheDirectory(SentryAndroidOptions options) {
        return ((AndroidEnvelopeCache) options.getEnvelopeDiskCache()).getDirectory();
    }

    private static boolean hasProcessor(SentryOptions options, String simpleName) {
        for (EventProcessor processor : options.getEventProcessors()) {
            if (processor.getClass().getName().endsWith("." + simpleName)) return true;
        }
        return false;
    }

    private static File onlyEnvelope(File dir) {
        File[] files = dir.listFiles((ignored, name) -> name.endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE));
        assertNotNull(dir.getAbsolutePath(), files);
        assertEquals(dir.getAbsolutePath(), 1, files.length);
        return files[0];
    }

    private static int countEnvelopes(File dir) {
        if (dir == null || !dir.exists()) return 0;
        File[] children = dir.listFiles();
        if (children == null) return 0;
        int count = 0;
        for (File child : children) {
            if (child.isDirectory()) count += countEnvelopes(child);
            else if (child.getName().endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE)) count++;
        }
        return count;
    }

    private static SentryEvent readStoredEvent(SentryOptions options, File envelopeFile) throws Exception {
        try (InputStream in = Files.newInputStream(envelopeFile.toPath())) {
            SentryEnvelope envelope = options.getSerializer().deserializeEnvelope(in);
            assertNotNull(envelopeFile.getAbsolutePath(), envelope);
            SentryEvent event = readEvent(options.getSerializer(), envelope);
            assertEquals(event.getEventId(), envelope.getHeader().getEventId());
            return event;
        }
    }

    private static SentryEvent readEvent(ISerializer serializer, SentryEnvelope envelope) throws Exception {
        SentryEvent event = null;
        int count = 0;
        for (SentryEnvelopeItem item : envelope.getItems()) {
            if (item.getHeader().getType() != SentryItemType.Event) continue;
            count++;
            try (InputStreamReader reader = new InputStreamReader(
                    new ByteArrayInputStream(item.getData()), StandardCharsets.UTF_8)) {
                event = serializer.deserialize(reader, SentryEvent.class);
            }
        }
        assertEquals(1, count);
        assertNotNull(event);
        return event;
    }

    private static void deleteEnvelopes(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) deleteEnvelopes(child);
            else if (child.getName().endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE)) child.delete();
        }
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
                public void flush(long timeoutMillis) {}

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

    /**
     * One thread for the SDK's startup cache scan, so a test can wait until
     * that scan has finished before writing an envelope of its own.
     */
    private static final class TrackingExecutor implements ISentryExecutorService {

        private final ScheduledExecutorService pool = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "sentry-test");
            thread.setDaemon(true);
            return thread;
        });

        void idle() throws Exception {
            pool.submit(() -> { }).get(15, TimeUnit.SECONDS);
        }

        @Override
        public Future<?> submit(Runnable runnable) throws RejectedExecutionException {
            return pool.submit(runnable);
        }

        @Override
        public <T> Future<T> submit(Callable<T> callable) throws RejectedExecutionException {
            return pool.submit(callable);
        }

        @Override
        public Future<?> schedule(Runnable runnable, long delayMillis) throws RejectedExecutionException {
            return pool.schedule(runnable, delayMillis, TimeUnit.MILLISECONDS);
        }

        @Override
        public void close(long timeoutMillis) {
            pool.shutdown();
            try {
                if (!pool.awaitTermination(timeoutMillis, TimeUnit.MILLISECONDS)) pool.shutdownNow();
            } catch (InterruptedException error) {
                pool.shutdownNow();
                Thread.currentThread().interrupt();
            }
        }

        @Override
        public boolean isClosed() {
            return pool.isShutdown();
        }
    }

    private static final class Started {
        final SentryAndroidOptions options;

        private Started(SentryAndroidOptions options) {
            this.options = options;
        }
    }
}
