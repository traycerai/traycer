package com.traycer.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;
import androidx.lifecycle.LifecycleRegistry;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import io.sentry.Breadcrumb;
import io.sentry.DataCategory;
import io.sentry.EnvelopeSender;
import io.sentry.EventProcessor;
import io.sentry.Hint;
import io.sentry.IScopes;
import io.sentry.JsonDeserializer;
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
import io.sentry.Session;
import io.sentry.DateUtils;
import io.sentry.android.core.AnrV2Integration;
import io.sentry.android.core.SentryAndroid;
import io.sentry.android.core.SentryAndroidOptions;
import io.sentry.android.core.TombstoneIntegration;
import io.sentry.android.core.cache.AndroidEnvelopeCache;
import io.sentry.cache.EnvelopeCache;
import io.sentry.cache.PersistingScopeObserver;
import io.sentry.clientreport.DiscardReason;
import io.sentry.protocol.Browser;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryId;
import io.sentry.protocol.SentryThread;
import io.sentry.protocol.User;
import io.sentry.transport.ITransport;
import io.sentry.transport.RateLimiter;
import io.sentry.util.HintUtils;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.io.Writer;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicReference;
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
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowActivityManager;

/**
 * {@link NativeCrashReporting} as a capturing transport receives it after
 * {@code Sentry.init} with {@link NativeCrashReporting#configure}. A web
 * view's report is the envelope {@code reportWebContentProcessGone} stores.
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
    /** Set for a start whose cached-envelope scan should not wait out the SDK's 4s flush per file. */
    private Long flushTimeoutMillis;

    @Before
    public void clearCachedEnvelopes() throws Exception {
        flushTimeoutMillis = null;
        setStarted(null);
        // Exit records are process-wide. A host-page case must not leak into the next test.
        ShadowActivityManager.reset();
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
            // The host page is part of a run, not a run of its own.
            NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), options, config("abc123"), false);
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
    public void configure_countsRunsInTheMainProcessAndClearsTheInstallId() {
        SentryAndroidOptions options = new SentryAndroidOptions();
        // init sets this to the SDK's installation id before configure runs.
        options.setDistinctId("install-id");
        NativeCrashReporting.configure(
                RuntimeEnvironment.getApplication(), options, config("abc123"), true);
        assertTrue(options.isEnableAutoSessionTracking());
        assertNull(options.getDistinctId());
    }

    @Test
    public void configure_doesNotCountRunsOnTheHostPage() {
        SentryAndroidOptions options = new SentryAndroidOptions();
        NativeCrashReporting.configure(
                RuntimeEnvironment.getApplication(), options, config("abc123"), false);
        assertFalse(options.isEnableAutoSessionTracking());
    }

    @Test
    public void configure_sessionsCarryNoInstallIdAndANewSid() throws Exception {
        envelopes.clear();
        SentryAndroid.init(RuntimeEnvironment.getApplication(), options -> {
            options.setTransportFactory(new CapturingTransportFactory(envelopes));
            NativeCrashReporting.configure(
                    RuntimeEnvironment.getApplication(), options, config("abc123"), true);
        });
        try {
            assertNull(Sentry.getCurrentScopes().getOptions().getDistinctId());
            String first = startedSessionSid();
            envelopes.clear();
            String second = startedSessionSid();
            assertFalse(first.equals(second));
        } finally {
            Sentry.close();
        }
    }

    /**
     * The sid of the session {@code startSession} opened, from the envelope
     * the SDK serializer wrote. Init may already have opened one.
     */
    private String startedSessionSid() throws Exception {
        envelopes.clear();
        Sentry.startSession();
        String started = null;
        for (SentryEnvelope envelope : envelopes) {
            String sid = sessionSid(envelope);
            if (sid != null) started = sid;
        }
        Sentry.endSession();
        for (SentryEnvelope envelope : envelopes) sessionSid(envelope);
        assertNotNull(started);
        return started;
    }

    /** The init sid in one serialized envelope, which must carry no install id. */
    private String sessionSid(SentryEnvelope envelope) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Sentry.getCurrentScopes().getOptions().getSerializer().serialize(envelope, out);
        String wire = out.toString(StandardCharsets.UTF_8);
        String sid = null;
        for (SentryEnvelopeItem item : envelope.getItems()) {
            if (item.getHeader().getType() != SentryItemType.Session) continue;
            String payload = new String(item.getData(), StandardCharsets.UTF_8);
            assertTrue(wire.contains(payload));
            JSONObject session = new JSONObject(payload);
            assertFalse(session.toString(), session.has("did"));
            if (session.optBoolean("init", false)) sid = session.getString("sid");
        }
        return sid;
    }

    /** The main process may already have sent its session. The crash must not be on the transport. */
    private void assertNoCrashSent() {
        assertEquals(0, count(SentryItemType.Event));
    }

    private List<SentryEnvelope> crashEnvelopes() {
        List<SentryEnvelope> crashes = new ArrayList<>();
        for (SentryEnvelope envelope : envelopes) {
            for (SentryEnvelopeItem item : envelope.getItems()) {
                if (item.getHeader().getType() != SentryItemType.Event) continue;
                crashes.add(envelope);
                break;
            }
        }
        return crashes;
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
        SentryThread thread = new SentryThread();
        thread.setId(7L);
        thread.setName("pool-1-thread-2 for o'neil+x@mail.co.uk");
        event.setThreads(Collections.singletonList(thread));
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
        assertEquals(
                "pool-1-thread-2 for <email>",
                sent.getJSONObject("threads").getJSONArray("values").getJSONObject(0).getString("name"));
        assertFalse(sent.toString().contains("o'neil+x@mail.co.uk"));
        assertEquals("error", sent.getString("level"));
    }

    @Test
    public void configure_leavesAdditionalContextOn() {
        SentryAndroidOptions options = new SentryAndroidOptions();
        NativeCrashReporting.configure(RuntimeEnvironment.getApplication(), options, config(""), true);
        assertTrue(options.isCollectAdditionalContext());
    }

    @Test
    public void reportWebContentProcessGone_storesTheReportAndSendsNothing() throws Exception {
        Started crashed = start(true, "abc123", null);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        assertNoCrashSent();
        assertStoredReport(crashed, WebContentProcessGone.WEBVIEW_MAIN, "crashed", "abc123");

        Sentry.close();
        setStarted(null);
        deleteEnvelopes(RuntimeEnvironment.getApplication().getCacheDir());
        Started killed = start(true, "abc123", null);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, false);
        assertNoCrashSent();
        assertStoredReport(killed, WebContentProcessGone.WEBVIEW_MAIN, "killed", "abc123");
    }

    @Test
    public void reportWebContentProcessGone_storesTheProjectedEvent() throws Exception {
        Started started = start(true, "abc123", "not-on-the-wire");
        assertEquals("not-on-the-wire", started.options.getTags().get("dropped"));
        assertTrue(hasProcessor(started.options, "DefaultAndroidEventProcessor"));
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertNull(event.getUser());
        assertNull(event.getTag("dropped"));
        assertEquals("main", event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("abc123", event.getTag(NativeCrashReporting.TAG_COMMIT));
    }

    @Test
    public void reportWebContentProcessGone_isSentAtTheNextStart() throws Exception {
        Started first = start(true, "abc123", null);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        File stored = onlyEnvelope(cacheDirectory(first.options));
        SentryId id = readStoredEvent(first.options, stored).getEventId();
        assertNoCrashSent();

        Sentry.close();
        setStarted(null);
        start(true, "abc123", null);
        List<SentryEnvelope> crashes = crashEnvelopes();
        assertEquals(1, crashes.size());
        SentryEvent sent = readEvent(Sentry.getCurrentScopes().getOptions().getSerializer(), crashes.get(0));
        assertEquals(id, sent.getEventId());
        assertEquals(id, crashes.get(0).getHeader().getEventId());
        assertEquals("main", sent.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("crashed", sent.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertFalse(stored.exists());
    }

    @Test
    public void reportWebContentProcessGone_writesNothingWhileReportingIsOff() throws Exception {
        setStarted(null);
        Sentry.close();
        File cache = RuntimeEnvironment.getApplication().getCacheDir();
        int before = countEnvelopes(cache);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, false);
        reportGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, false);
        assertEquals(before, countEnvelopes(cache));
        assertEquals(before, countSuffix(cache, ".tmp"));
        assertEquals(0, envelopes.size());
    }

    /**
     * The report is renamed onto its final name only after the bytes are
     * written. While the write is held, the SDK's cached-envelope reader has
     * nothing it will send, and it leaves the temporary file alone.
     */
    @Test
    public void reportWebContentProcessGone_isNeverSeenHalfWritten() throws Exception {
        Started started = start(true, "abc123", null);
        ISerializer real = started.options.getSerializer();
        CountDownLatch writing = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        started.options.setSerializer(new DelegatingSerializer(real) {
            @Override
            public void serialize(SentryEnvelope envelope, OutputStream outputStream) throws Exception {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                real.serialize(envelope, buffer);
                byte[] bytes = buffer.toByteArray();
                assertTrue(bytes.length > 1);
                outputStream.write(bytes, 0, 1);
                outputStream.flush();
                writing.countDown();
                assertTrue(release.await(15, TimeUnit.SECONDS));
                outputStream.write(bytes, 1, bytes.length - 1);
            }
        });
        File dir = new File(started.options.getCacheDirPath());
        IScopes scopes = Sentry.getCurrentScopes();
        AtomicReference<Throwable> failure = new AtomicReference<>();
        Thread reader = new Thread(() -> {
            try {
                assertTrue(writing.await(15, TimeUnit.SECONDS));
                assertEquals(0, countSuffix(dir, EnvelopeCache.SUFFIX_ENVELOPE_FILE));
                File[] temps = dir.listFiles((ignored, name) -> name.endsWith(".envelope.tmp"));
                assertNotNull(temps);
                assertEquals(1, temps.length);
                assertEquals(1, temps[0].length());
                new EnvelopeSender(scopes, real, started.options.getLogger(), 1_000, 10).processDirectory(dir);
                assertNoCrashSent();
                assertTrue(temps[0].exists());
            } catch (Throwable error) {
                failure.set(error);
            } finally {
                release.countDown();
            }
        });
        reader.start();
        try {
            reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        } finally {
            release.countDown();
            reader.join(15_000);
            started.options.setSerializer(real);
        }
        assertFalse(reader.isAlive());
        if (failure.get() != null) throw new AssertionError(failure.get());

        assertEquals(0, countSuffix(dir, ".tmp"));
        File stored = onlyEnvelope(dir);
        SentryEvent event = readStoredEvent(started.options, stored);
        assertEquals(event.getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE, stored.getName());
        assertEquals(WebContentProcessGone.WEBVIEW_MAIN, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("crashed", event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertNoCrashSent();
    }

    @Test
    public void reportWebContentProcessGone_leavesNothingWhenTheWriteFails() throws Exception {
        Started started = start(true, "abc123", null);
        ISerializer real = started.options.getSerializer();
        started.options.setSerializer(new DelegatingSerializer(real) {
            @Override
            public void serialize(SentryEnvelope envelope, OutputStream outputStream) throws Exception {
                throw new IOException("disk full");
            }
        });
        try {
            reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        } finally {
            started.options.setSerializer(real);
        }
        File cache = RuntimeEnvironment.getApplication().getCacheDir();
        assertEquals(0, countEnvelopes(cache));
        assertEquals(0, countSuffix(cache, ".tmp"));
        assertNoCrashSent();
    }

    @Test
    public void reportWebContentProcessGone_keepsEveryReportWhenTheRenameFails() throws Exception {
        Started started = start(true, "abc123", null);
        started.options.setMaxCacheItems(3);
        File dir = new File(started.options.getCacheDirPath());
        long now = System.currentTimeMillis();
        File[] cached = {
            writeCachedReport(started.options, dir, now - 30_000),
            writeCachedReport(started.options, dir, now - 20_000),
            writeCachedReport(started.options, dir, now - 10_000)
        };
        byte[][] before = new byte[cached.length][];
        for (int i = 0; i < cached.length; i++) before[i] = Files.readAllBytes(cached[i].toPath());

        ISerializer real = started.options.getSerializer();
        AtomicReference<File> parked = new AtomicReference<>();
        started.options.setSerializer(new DelegatingSerializer(real) {
            @Override
            public void serialize(SentryEnvelope envelope, OutputStream outputStream) throws Exception {
                // renameTo onto a non-empty directory fails, so the publish does not land.
                File taken = new File(dir, envelope.getHeader().getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE);
                assertTrue(taken.mkdir());
                assertTrue(new File(taken, "occupied").createNewFile());
                real.serialize(envelope, outputStream);
                parked.set(taken);
            }
        });
        try {
            reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        } finally {
            started.options.setSerializer(real);
        }

        assertNotNull(parked.get());
        assertTrue(parked.get().isDirectory());
        assertNoCrashSent();
        assertEquals(0, countSuffix(dir, ".tmp"));
        for (int i = 0; i < cached.length; i++) {
            assertTrue(cached[i].isFile());
            assertArrayEquals(cached[i].getName(), before[i], Files.readAllBytes(cached[i].toPath()));
        }
    }

    @Test
    public void reportWebContentProcessGone_dropsTheOldestReportAtTheCap() throws Exception {
        Started started = start(true, "abc123", null);
        started.options.setMaxCacheItems(3);
        File dir = new File(started.options.getCacheDirPath());
        assertEquals(0, envelopesIn(dir).length);
        long now = System.currentTimeMillis();
        File oldest = writeCachedReport(started.options, dir, now - 30_000);
        File middle = writeCachedReport(started.options, dir, now - 20_000);
        File newest = writeCachedReport(started.options, dir, now - 10_000);
        assertTrue(oldest.lastModified() < middle.lastModified());
        assertTrue(middle.lastModified() < newest.lastModified());
        SentryId oldestId = readStoredEvent(started.options, oldest).getEventId();
        SentryId middleId = readStoredEvent(started.options, middle).getEventId();
        SentryId newestId = readStoredEvent(started.options, newest).getEventId();

        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        assertNoCrashSent();
        assertFalse(oldest.exists());
        assertTrue(middle.exists());
        assertTrue(newest.exists());
        File[] remaining = envelopesIn(dir);
        assertEquals(3, remaining.length);
        File added = null;
        for (File file : remaining) {
            if (!file.getName().equals(middle.getName()) && !file.getName().equals(newest.getName())) added = file;
        }
        assertNotNull(added);
        SentryEvent event = readStoredEvent(started.options, added);
        SentryId addedId = event.getEventId();
        assertEquals(addedId + EnvelopeCache.SUFFIX_ENVELOPE_FILE, added.getName());
        assertEquals(WebContentProcessGone.WEBVIEW_MAIN, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("crashed", event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));

        // The reader waits out the flush timeout after each file. Three files at
        // the SDK's 4s timeout can outlast this test's idle wait. A short
        // timeout still sends each file.
        Sentry.close();
        setStarted(null);
        flushTimeoutMillis = 200L;
        start(true, "abc123", null);
        List<SentryEnvelope> crashes = crashEnvelopes();
        assertEquals(3, crashes.size());
        HashSet<SentryId> sent = new HashSet<>();
        ISerializer serializer = Sentry.getCurrentScopes().getOptions().getSerializer();
        for (SentryEnvelope envelope : crashes) {
            SentryEvent sentEvent = readEvent(serializer, envelope);
            assertEquals(sentEvent.getEventId(), envelope.getHeader().getEventId());
            sent.add(sentEvent.getEventId());
        }
        assertEquals(new HashSet<>(Arrays.asList(addedId, middleId, newestId)), sent);
        assertFalse(sent.contains(oldestId));
    }

    @Test
    public void reportWebContentProcessGone_deletesNothingBelowTheCap() throws Exception {
        Started started = start(true, "abc123", null);
        started.options.setMaxCacheItems(3);
        File dir = new File(started.options.getCacheDirPath());
        long now = System.currentTimeMillis();
        File older = writeCachedReport(started.options, dir, now - 20_000);
        File newer = writeCachedReport(started.options, dir, now - 10_000);

        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        assertNoCrashSent();
        assertTrue(older.exists());
        assertTrue(newer.exists());
        File[] remaining = envelopesIn(dir);
        assertEquals(3, remaining.length);
        File added = null;
        for (File file : remaining) {
            if (!file.getName().equals(older.getName()) && !file.getName().equals(newer.getName())) added = file;
        }
        assertNotNull(added);
        SentryEvent event = readStoredEvent(started.options, added);
        assertEquals(event.getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE, added.getName());
        assertEquals(WebContentProcessGone.WEBVIEW_MAIN, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
    }

    /**
     * {@code start} reads the generated Capacitor config, so this calls the
     * clean-up {@code start} runs once the SDK is up.
     */
    @Test
    public void deleteAbandonedWrites_dropsOnlyAnOldTemporaryFile() throws Exception {
        Started started = start(true, "abc123", null);
        File dir = new File(started.options.getCacheDirPath());
        File oldWrite = new File(dir, "abandoned.envelope.tmp");
        File freshWrite = new File(dir, "fresh.envelope.tmp");
        File oldReport = new File(dir, "kept.envelope");
        assertTrue(oldWrite.createNewFile());
        assertTrue(freshWrite.createNewFile());
        assertTrue(oldReport.createNewFile());
        long twoMinutesAgo = System.currentTimeMillis() - 120_000;
        assertTrue(oldWrite.setLastModified(twoMinutesAgo));
        assertTrue(oldReport.setLastModified(twoMinutesAgo));

        WebContentProcessGone.deleteAbandonedWrites(started.options);

        assertFalse(oldWrite.exists());
        assertTrue(freshWrite.exists());
        assertTrue(oldReport.exists());
    }

    @Test
    public void reportWebContentProcessGone_storesTheHostPageForItsNextStart() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        Started first = start(false, "abc123", null);
        reportGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, false);
        assertEquals(envelopes.toString(), 0, envelopes.size());
        File stored = onlyEnvelope(new File(first.options.getCacheDirPath()));
        assertEquals(cachePath(context, "sentry-hostpage"), stored.getParentFile().getAbsolutePath());
        SentryEvent event = readStoredEvent(first.options, stored);
        assertEquals(WebContentProcessGone.WEBVIEW_HOST_PAGE, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("killed", event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertEquals(0, countEnvelopes(new File(context.getCacheDir(), "sentry")));
        SentryId id = event.getEventId();

        Sentry.close();
        setStarted(null);
        start(false, "abc123", null);
        assertEquals(envelopes.toString(), 1, envelopes.size());
        SentryEvent sent = readEvent(Sentry.getCurrentScopes().getOptions().getSerializer(), envelopes.get(0));
        assertEquals(id, sent.getEventId());
        assertEquals(id, envelopes.get(0).getHeader().getEventId());
        assertEquals(WebContentProcessGone.WEBVIEW_HOST_PAGE, sent.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals("killed", sent.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertFalse(stored.exists());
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
    public void configure_keepsTheMainCacheAndGivesTheHostPageItsOwnFolder() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        Started main = start(true, "abc123", null);
        assertEquals(cachePath(context, "sentry"), main.options.getCacheDirPath());
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        assertNoCrashSent();
        File landed = onlyEnvelope(cacheDirectory(main.options));
        assertEquals(main.options.getCacheDirPath(), landed.getParentFile().getAbsolutePath());
        assertEquals(0, countEnvelopes(new File(context.getCacheDir(), "sentry-hostpage")));

        Sentry.close();
        setStarted(null);
        deleteEnvelopes(context.getCacheDir());
        Started host = start(false, "abc123", null);
        assertEquals(cachePath(context, "sentry-hostpage"), host.options.getCacheDirPath());
        reportGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, false);
        assertEquals(0, envelopes.size());
        File hostLanded = onlyEnvelope(new File(host.options.getCacheDirPath()));
        assertEquals(host.options.getCacheDirPath(), hostLanded.getParentFile().getAbsolutePath());
        assertEquals(WebContentProcessGone.WEBVIEW_HOST_PAGE, readStoredEvent(host.options, hostLanded).getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals(0, countEnvelopes(new File(context.getCacheDir(), "sentry")));
    }

    @Test
    public void listener_returnsFalse() {
        WebView webView = new WebView(RuntimeEnvironment.getApplication());
        boolean handled = new WebContentProcessGoneListener(activityIn(Lifecycle.State.RESUMED))
                .onRenderProcessGone(webView, detail(true));
        assertFalse(handled);
    }

    @Test
    public void reportWebContentProcessGone_storesTheScreenTheCountsAndThePageTrail() throws Exception {
        Started started = start(true, "abc123", null);
        Sentry.configureScope(scope -> {
            scope.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
            Map<String, Object> counts = new HashMap<>();
            counts.put("boards", 200);
            counts.put("live_boards", 8);
            counts.put("title", "Canvas stress");
            scope.setContexts(CrashReportProjection.CONTEXT_SCREEN_DETAILS, counts);
            Breadcrumb breadcrumb = new Breadcrumb();
            breadcrumb.setOrigin(CrashContextPlugin.PAGE_ORIGIN);
            breadcrumb.setType("http");
            breadcrumb.setCategory("fetch");
            breadcrumb.setLevel(SentryLevel.INFO);
            breadcrumb.setMessage("GET");
            breadcrumb.setData("url", "https://api.example");
            breadcrumb.setData("status_code", 200);
            breadcrumb.setData("arguments", Arrays.asList("board", "open"));
            scope.addBreadcrumb(breadcrumb);
        });
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);

        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertEquals("Web view content process ended: canvas (crashed)", event.getMessage().getFormatted());
        assertEquals("canvas", event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals("in_use", event.getTag(WebContentProcessGone.TAG_APP_STATE));
        assertEquals(
                Arrays.asList(WebContentProcessGone.FINGERPRINT_PREFIX, "android", "canvas", "crashed", "in_use"),
                event.getFingerprints());
        Map<?, ?> details = (Map<?, ?>) event.getContexts().get(CrashReportProjection.CONTEXT_SCREEN_DETAILS);
        assertNotNull(details);
        assertEquals(200, ((Number) details.get("boards")).intValue());
        assertEquals(8, ((Number) details.get("live_boards")).intValue());
        assertFalse(details.containsKey("title"));
        assertNotNull(event.getBreadcrumbs());
        assertEquals(1, event.getBreadcrumbs().size());
        Breadcrumb kept = event.getBreadcrumbs().get(0);
        assertEquals("fetch", kept.getCategory());
        assertEquals("https://api.example", kept.getData("url"));
        assertEquals(200, ((Number) kept.getData("status_code")).intValue());
        assertEquals(Arrays.asList("board", "open"), kept.getData("arguments"));
    }

    @Test
    public void reportWebContentProcessGone_usesUnknownWhenTheScopeNamesNoScreen() throws Exception {
        Started started = start(true, "abc123", null);
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, false);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertEquals("Web view content process ended: unknown (killed)", event.getMessage().getFormatted());
        assertEquals(WebContentProcessGone.SCREEN_UNKNOWN, event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals(
                Arrays.asList(WebContentProcessGone.FINGERPRINT_PREFIX, "android", "unknown", "killed", "in_use"),
                event.getFingerprints());
    }

    @Test
    public void reportWebContentProcessGone_namesTheHostPageEvenWhenTheScopeSaysCanvas() throws Exception {
        Started started = start(false, "abc123", null);
        Sentry.configureScope(scope -> scope.setTag(CrashReportProjection.TAG_SCREEN, "canvas"));
        reportGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, true);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(new File(started.options.getCacheDirPath())));
        assertEquals("Web view content process ended: host_page (crashed)", event.getMessage().getFormatted());
        assertEquals(WebContentProcessGone.SCREEN_HOST_PAGE, event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals(
                Arrays.asList(WebContentProcessGone.FINGERPRINT_PREFIX, "android", "host_page", "crashed", "in_use"),
                event.getFingerprints());
    }

    @Test
    public void reportWebContentProcessGone_readsInUseFromTheShowingActivity() throws Exception {
        Started started = start(true, "abc123", null);
        // In front: the title names the end and not the background.
        assertChatEnd(started, Lifecycle.State.RESUMED, "in_use", "Web view content process ended: chat (killed)");
        deleteEnvelopes(new File(started.options.getCacheDirPath()));
        // Paused (STARTED) and stopped (CREATED) are both not in front.
        assertChatEnd(started, Lifecycle.State.STARTED, "background", "Web view content process ended: chat (killed, in background)");
        deleteEnvelopes(new File(started.options.getCacheDirPath()));
        assertChatEnd(started, Lifecycle.State.CREATED, "background", "Web view content process ended: chat (killed, in background)");
    }

    @Test
    public void beforeSend_reportsAHostPageAnrWithoutThePage() {
        assertHostPageExitDropped(true);
    }

    @Test
    public void beforeSend_reportsAHostPageTombstoneWithoutThePage() {
        assertHostPageExitDropped(false);
    }

    @Test
    public void beforeSend_keepsThePageWhenTheExitIsTheMainProcess() {
        Context context = RuntimeEnvironment.getApplication();
        SentryAndroidOptions options = configured(context);
        recordExit(context.getPackageName(), EXITED_AT);
        try {
            assertPageKept(sendPageExit(options, anrAt(options)));
        } finally {
            ShadowActivityManager.reset();
        }
    }

    @Test
    public void beforeSend_keepsThePageWhenAndroidHasNoMatchingExit() {
        Context context = RuntimeEnvironment.getApplication();
        SentryAndroidOptions options = configured(context);
        ShadowActivityManager.reset();
        assertPageKept(sendPageExit(options, tombstoneAt(options)));
    }

    @Test
    public void recordMemoryPressure_addsOneEntryThatLeavesAndSkipsUiHidden() throws Exception {
        init(config("abc123"), null);
        Sentry.configureScope(scope -> scope.clearBreadcrumbs());

        NativeCrashReporting.recordMemoryPressure(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN);
        Sentry.configureScope(scope -> assertTrue(scope.getBreadcrumbs().isEmpty()));

        NativeCrashReporting.recordMemoryPressure(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND);
        Sentry.configureScope(scope -> assertEquals(1, scope.getBreadcrumbs().size()));
        SentryEvent event = new SentryEvent();
        event.setBreadcrumbs(Collections.singletonList(lastBreadcrumb()));
        List<Breadcrumb> kept = CrashReportProjection.project(event).getBreadcrumbs();
        assertEquals(1, kept.size());
        assertEquals("memory.pressure", kept.get(0).getCategory());
        assertEquals(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND, kept.get(0).getData("level"));
    }

    @Test
    public void addBreadcrumb_keepsTheTimeThePageRecorded() throws Exception {
        init(config("abc123"), null);
        Sentry.configureScope(scope -> scope.clearBreadcrumbs());
        double recordedAt = 1700000100.25;
        new CrashContextPlugin().addBreadcrumb(breadcrumbCall(recordedAt));
        Breadcrumb stamped = lastBreadcrumb();
        assertEquals(CrashContextPlugin.PAGE_ORIGIN, stamped.getOrigin());
        assertEquals("fetch", stamped.getCategory());
        assertEquals(Math.round(recordedAt * 1000), stamped.getTimestamp().getTime());

        Sentry.configureScope(scope -> scope.clearBreadcrumbs());
        long before = System.currentTimeMillis();
        new CrashContextPlugin().addBreadcrumb(breadcrumbCall(null));
        long after = System.currentTimeMillis();
        Breadcrumb fresh = lastBreadcrumb();
        assertEquals(CrashContextPlugin.PAGE_ORIGIN, fresh.getOrigin());
        assertEquals("fetch", fresh.getCategory());
        long at = fresh.getTimestamp().getTime();
        assertTrue(fresh.getTimestamp().toString(), at >= before && at <= after);
    }

    @Test
    public void reportWebContentProcessGone_marksAnOpenRunCrashed() throws Exception {
        Started started = start(true, "abc123", null);
        Sentry.startSession();
        assertNotNull(currentSession());
        // In front, with a session: the marker is the next start's crashed close.
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        File marker = crashMarker(started.options);
        assertTrue(marker.getAbsolutePath(), marker.isFile());
        String text = new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8);
        assertEquals(DateUtils.getTimestamp(event.getTimestamp()), text);
        assertFalse(text.contains("\n"));

        // Paused or stopped, the run is left for the SDK to close. No marker.
        deleteEnvelopes(new File(started.options.getCacheDirPath()));
        NativeCrashReporting.reportWebContentProcessGone(
                WebContentProcessGone.WEBVIEW_MAIN, true, activityIn(Lifecycle.State.STARTED));
        assertFalse(crashMarker(started.options).exists());
        deleteEnvelopes(new File(started.options.getCacheDirPath()));
        NativeCrashReporting.reportWebContentProcessGone(
                WebContentProcessGone.WEBVIEW_MAIN, true, activityIn(Lifecycle.State.CREATED));
        assertFalse(crashMarker(started.options).exists());
    }

    @Test
    public void reportWebContentProcessGone_dropsCountsWhenTheScreenIsNotACanvas() throws Exception {
        Started started = start(true, "abc123", null);
        Sentry.configureScope(scope -> {
            scope.setTag(CrashReportProjection.TAG_SCREEN, "notifications");
            Map<String, Object> counts = new HashMap<>();
            counts.put("boards", 200);
            counts.put("live_boards", 8);
            scope.setContexts(CrashReportProjection.CONTEXT_SCREEN_DETAILS, counts);
        });
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertEquals("notifications", event.getTag(CrashReportProjection.TAG_SCREEN));
        assertNull(event.getContexts().get(CrashReportProjection.CONTEXT_SCREEN_DETAILS));
    }

    @Test
    public void reportWebContentProcessGone_leavesNoMarkerWhenNoRunIsOpen() throws Exception {
        Started started = start(true, "abc123", null);
        Sentry.endSession();
        assertNull(currentSession());
        reportGone(WebContentProcessGone.WEBVIEW_MAIN, true);
        assertFalse(crashMarker(started.options).exists());
    }

    @Test
    public void reportWebContentProcessGone_hostPageLeavesNoCrashMarker() throws Exception {
        Started started = start(false, "abc123", null);
        Sentry.startSession();
        assertNotNull(currentSession());
        reportGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, true);
        assertFalse(crashMarker(started.options).exists());
    }

    @Test
    public void setContexts_dropsARemovedContextFromThePersistedFile() throws Exception {
        File cache = new File(RuntimeEnvironment.getApplication().getCacheDir(), "scope-persistence-test");
        // PersistingScopeObserver flushes on the SDK executor. That single thread
        // never writes the contexts file under Robolectric, so this test runs the
        // flush on the caller and then reads the file the observer wrote.
        InlineFlushExecutor executor = new InlineFlushExecutor();
        SentryAndroidOptions[] held = new SentryAndroidOptions[1];
        SentryAndroid.init(RuntimeEnvironment.getApplication(), options -> {
            NativeCrashReporting.configure(
                    RuntimeEnvironment.getApplication(), options, config("abc123"), true);
            options.setAnrEnabled(false);
            options.setTombstoneEnabled(false);
            options.setCacheDirPath(cache.getAbsolutePath());
            options.setTransportFactory(new CapturingTransportFactory(envelopes));
            options.setExecutorService(executor);
            held[0] = options;
        });
        SentryAndroidOptions options = held[0];
        assertNotNull(options);
        assertSame(executor, options.getExecutorService());
        try {
            Map<String, Object> counts = new HashMap<>();
            counts.put("boards", 200);
            counts.put("live_boards", 8);
            Sentry.configureScope(scope -> scope.setContexts("screen_details", counts));
            JSONObject kept = readContexts(contextsFile(options));
            assertNotNull(contextsFile(options).getAbsolutePath(), kept);
            JSONObject details = kept.getJSONObject("screen_details");
            assertEquals(200, details.getInt("boards"));
            assertEquals(8, details.getInt("live_boards"));

            // null matches setContexts(String, Object), which notifies the observer.
            // removeContexts does not, so the file would keep the old counts.
            Sentry.configureScope(scope -> scope.setContexts("screen_details", (Object) null));
            JSONObject cleared = readContexts(contextsFile(options));
            assertNotNull(contextsFile(options).getAbsolutePath(), cleared);
            assertFalse(cleared.toString(), cleared.has("screen_details"));
        } finally {
            try {
                Sentry.close();
            } finally {
                deleteTree(cache);
            }
        }
    }

    /** The contexts file {@code PersistingScopeObserver} writes under the options' cache dir. */
    private static File contextsFile(SentryOptions options) {
        return new File(
                new File(options.getCacheDirPath(), PersistingScopeObserver.SCOPE_CACHE),
                PersistingScopeObserver.CONTEXTS_FILENAME);
    }

    private static JSONObject readContexts(File file) {
        if (!file.isFile()) return null;
        try {
            return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        } catch (Exception ignored) {
            return null;
        }
    }

    private static void deleteTree(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] children = dir.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) deleteTree(child);
                else child.delete();
            }
        }
        dir.delete();
    }

    /**
     * A showing activity. {@code createUnsafe} does not require the main thread.
     * The state is stepped forward: a jump from {@code INITIALIZED} is not a
     * transition the registry accepts.
     */
    private static Lifecycle activityIn(Lifecycle.State state) {
        LifecycleRegistry registry = LifecycleRegistry.createUnsafe(new LifecycleOwner() {
            @Override
            public Lifecycle getLifecycle() {
                return null;
            }
        });
        if (state == Lifecycle.State.DESTROYED) {
            registry.setCurrentState(Lifecycle.State.CREATED);
            registry.setCurrentState(Lifecycle.State.DESTROYED);
            return registry;
        }
        if (state != Lifecycle.State.INITIALIZED) registry.setCurrentState(Lifecycle.State.CREATED);
        if (state == Lifecycle.State.STARTED || state == Lifecycle.State.RESUMED) {
            registry.setCurrentState(Lifecycle.State.STARTED);
        }
        if (state == Lifecycle.State.RESUMED) registry.setCurrentState(Lifecycle.State.RESUMED);
        return registry;
    }

    /**
     * The cases written before the activity decided in-use. They are the page
     * in front, so the stored title stays without ", in background".
     */
    private static void reportGone(String webView, boolean crashed) {
        NativeCrashReporting.reportWebContentProcessGone(webView, crashed, activityIn(Lifecycle.State.RESUMED));
    }

    private void assertChatEnd(Started started, Lifecycle.State state, String appState, String title) throws Exception {
        Sentry.configureScope(scope -> scope.setTag(CrashReportProjection.TAG_SCREEN, "chat"));
        NativeCrashReporting.reportWebContentProcessGone(
                WebContentProcessGone.WEBVIEW_MAIN, false, activityIn(state));
        SentryEvent event = readStoredEvent(started.options, onlyEnvelope(cacheDirectory(started.options)));
        assertEquals(title, event.getMessage().getFormatted());
        assertEquals(appState, event.getTag(WebContentProcessGone.TAG_APP_STATE));
        assertEquals("chat", event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals(
                Arrays.asList(WebContentProcessGone.FINGERPRINT_PREFIX, "android", "chat", "killed", appState),
                event.getFingerprints());
    }

    private static final long EXITED_AT = 1_734_000_000_000L;

    private SentryAndroidOptions configured(Context context) {
        SentryAndroidOptions options = new SentryAndroidOptions();
        NativeCrashReporting.configure(context, options, config("abc123"), true);
        return options;
    }

    /** The page's screen, counts, browser and trail, as the main process saved them. */
    private static SentryEvent pageExit() {
        SentryEvent event = new SentryEvent();
        event.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
        Map<String, Object> counts = new HashMap<>();
        counts.put("boards", 200);
        counts.put("live_boards", 8);
        event.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, counts);
        Browser browser = new Browser();
        browser.setName("Chrome");
        browser.setVersion("120.0");
        event.getContexts().setBrowser(browser);
        Breadcrumb page = new Breadcrumb();
        page.setOrigin(CrashContextPlugin.PAGE_ORIGIN);
        page.setType("http");
        page.setCategory("fetch");
        page.setMessage("GET");
        page.setData("url", "https://api.example/boards");
        Breadcrumb lifecycle = new Breadcrumb();
        lifecycle.setCategory("ui.lifecycle");
        lifecycle.setData("state", "resumed");
        lifecycle.setData("screen", "MainActivity");
        event.setBreadcrumbs(Arrays.asList(page, lifecycle));
        return event;
    }

    private void assertHostPageExitDropped(boolean anr) {
        Context context = RuntimeEnvironment.getApplication();
        SentryAndroidOptions options = configured(context);
        recordExit(context.getPackageName() + NativeCrashReporting.HOST_PAGE_PROCESS_SUFFIX, EXITED_AT);
        try {
            Object hint = anr ? anrAt(options) : tombstoneAt(options);
            SentryEvent sent = sendPageExit(options, hint);
            assertEquals(WebContentProcessGone.SCREEN_HOST_PAGE, sent.getTag(CrashReportProjection.TAG_SCREEN));
            assertNull(sent.getContexts().get(CrashReportProjection.CONTEXT_SCREEN_DETAILS));
            assertNull(sent.getContexts().get(Browser.TYPE));
            assertNotNull(sent.getBreadcrumbs());
            assertEquals(1, sent.getBreadcrumbs().size());
            Breadcrumb kept = sent.getBreadcrumbs().get(0);
            assertEquals("ui.lifecycle", kept.getCategory());
            assertEquals("resumed", kept.getData("state"));
            assertEquals("MainActivity", kept.getData("screen"));
        } finally {
            ShadowActivityManager.reset();
        }
    }

    private static void assertPageKept(SentryEvent sent) {
        assertEquals("canvas", sent.getTag(CrashReportProjection.TAG_SCREEN));
        Map<?, ?> details = (Map<?, ?>) sent.getContexts().get(CrashReportProjection.CONTEXT_SCREEN_DETAILS);
        assertNotNull(details);
        assertEquals(200, ((Number) details.get("boards")).intValue());
        assertEquals(8, ((Number) details.get("live_boards")).intValue());
        Object browser = sent.getContexts().get(Browser.TYPE);
        assertTrue(String.valueOf(browser), browser instanceof Browser);
        assertEquals("Chrome", ((Browser) browser).getName());
        assertEquals("120.0", ((Browser) browser).getVersion());
        assertNotNull(sent.getBreadcrumbs());
        assertEquals(2, sent.getBreadcrumbs().size());
        assertEquals("fetch", sent.getBreadcrumbs().get(0).getCategory());
        assertEquals("https://api.example/boards", sent.getBreadcrumbs().get(0).getData("url"));
        assertEquals("ui.lifecycle", sent.getBreadcrumbs().get(1).getCategory());
    }

    private static SentryEvent sendPageExit(SentryAndroidOptions options, Object sdkHint) {
        SentryOptions.BeforeSendCallback beforeSend = options.getBeforeSend();
        assertNotNull(beforeSend);
        SentryEvent sent = beforeSend.execute(pageExit(), HintUtils.createWithTypeCheckHint(sdkHint));
        assertNotNull(sent);
        return sent;
    }

    private static AnrV2Integration.AnrV2Hint anrAt(SentryOptions options) {
        // The first long is the flush wait. The exit's time is the third argument.
        return new AnrV2Integration.AnrV2Hint(0L, options.getLogger(), EXITED_AT, false, false);
    }

    private static TombstoneIntegration.TombstoneHint tombstoneAt(SentryOptions options) {
        return new TombstoneIntegration.TombstoneHint(0L, options.getLogger(), EXITED_AT, false);
    }

    private static void recordExit(String processName, long timestamp) {
        Context context = RuntimeEnvironment.getApplication();
        ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        assertNotNull(manager);
        Shadows.shadowOf(manager).addApplicationExitInfo(ShadowActivityManager.ApplicationExitInfoBuilder.newBuilder()
                .setProcessName(processName)
                .setTimestamp(timestamp)
                .setPid(21)
                .setReason(ApplicationExitInfo.REASON_ANR)
                .setStatus(0)
                .build());
    }

    /**
     * {@code resolve} would send through a null bridge. The breadcrumb is already
     * on the scope by then, so the test only has to let the call return.
     */
    private static PluginCall breadcrumbCall(Double timestamp) throws JSONException {
        JSObject data = new JSObject();
        if (timestamp != null) data.put("timestamp", timestamp.doubleValue());
        data.put("type", "http");
        data.put("category", "fetch");
        data.put("level", "info");
        data.put("message", "GET");
        return new PluginCall(null, "TraycerCrashContext", "1", "addBreadcrumb", data) {
            @Override
            public void resolve() {}
        };
    }

    private static Breadcrumb lastBreadcrumb() {
        AtomicReference<Breadcrumb> found = new AtomicReference<>();
        Sentry.configureScope(scope -> {
            // The scope keeps breadcrumbs in a queue. Copy it to read the last one.
            List<Breadcrumb> crumbs = new ArrayList<>(scope.getBreadcrumbs());
            assertFalse(crumbs.isEmpty());
            found.set(crumbs.get(crumbs.size() - 1));
        });
        Breadcrumb breadcrumb = found.get();
        assertNotNull(breadcrumb);
        return breadcrumb;
    }

    private static Session currentSession() {
        AtomicReference<Session> found = new AtomicReference<>();
        Sentry.configureScope(scope -> found.set(scope.getSession()));
        return found.get();
    }

    /** The SDK's crash marker, beside the cached envelopes in this start's cache folder. */
    private static File crashMarker(SentryOptions options) {
        return new File(options.getCacheDirPath(), EnvelopeCache.NATIVE_CRASH_MARKER_FILE);
    }

    /**
     * {@code reportWebContentProcessGone} stores with the options {@code start} saved.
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
            if (flushTimeoutMillis != null) options.setFlushTimeoutMillis(flushTimeoutMillis);
            configured[0] = options;
        });
        assertNotNull(configured[0]);
        assertSame(executor, configured[0].getExecutorService());
        // The next start's sender lists the cache once, from this executor.
        // Wait that scan out before a test writes an envelope of its own.
        executor.idle();
        setStarted(configured[0]);
        // The page's screen lives on the SDK scope. A previous test's tags
        // would otherwise name this report.
        Sentry.configureScope(scope -> scope.clear());
        return new Started(configured[0]);
    }

    private void assertStoredReport(Started started, String webView, String renderProcess, String commit) throws Exception {
        File stored = onlyEnvelope(cacheDirectory(started.options));
        SentryEvent event = readStoredEvent(started.options, stored);
        assertEquals(event.getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE, stored.getName());
        assertEquals(
                WebContentProcessGone.MESSAGE + ": " + WebContentProcessGone.SCREEN_UNKNOWN + " (" + renderProcess + ")",
                event.getMessage().getFormatted());
        assertEquals(SentryLevel.ERROR, event.getLevel());
        assertEquals(
                Arrays.asList(
                        WebContentProcessGone.FINGERPRINT_PREFIX,
                        "android",
                        WebContentProcessGone.SCREEN_UNKNOWN,
                        renderProcess,
                        "in_use"),
                event.getFingerprints());
        assertEquals(webView, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals(WebContentProcessGone.SCREEN_UNKNOWN, event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals(renderProcess, event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertEquals("in_use", event.getTag(WebContentProcessGone.TAG_APP_STATE));
        assertEquals(RELEASE, event.getRelease());
        assertEquals(ENVIRONMENT, event.getEnvironment());
        assertEquals(commit, event.getTag(NativeCrashReporting.TAG_COMMIT));
        assertEquals(
                new HashSet<>(Arrays.asList(
                        NativeCrashReporting.TAG_COMMIT,
                        WebContentProcessGone.TAG_WEBVIEW,
                        CrashReportProjection.TAG_SCREEN,
                        WebContentProcessGone.TAG_RENDER_PROCESS,
                        WebContentProcessGone.TAG_APP_STATE)),
                new HashSet<>(event.getTags().keySet()));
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

    /** A real cached envelope, so the next start's reader can send it, stamped at {@code lastModified}. */
    private static File writeCachedReport(SentryOptions options, File dir, long lastModified) throws Exception {
        SentryEvent event = new SentryEvent();
        event.setLevel(SentryLevel.WARNING);
        SentryEnvelope envelope = SentryEnvelope.from(options.getSerializer(), event, options.getSdkVersion());
        File file = new File(dir, event.getEventId() + EnvelopeCache.SUFFIX_ENVELOPE_FILE);
        try (OutputStream out = new FileOutputStream(file)) {
            options.getSerializer().serialize(envelope, out);
        }
        assertTrue(file.getName(), file.setLastModified(lastModified));
        return file;
    }

    /** The {@code *.envelope} files in this folder, not its subfolders and not a {@code .tmp}. */
    private static File[] envelopesIn(File dir) {
        File[] files = dir.listFiles((ignored, name) -> name.endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE));
        assertNotNull(dir.getAbsolutePath(), files);
        return files;
    }

    private static File onlyEnvelope(File dir) {
        File[] files = dir.listFiles((ignored, name) -> name.endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE));
        assertNotNull(dir.getAbsolutePath(), files);
        assertEquals(dir.getAbsolutePath(), 1, files.length);
        return files[0];
    }

    private static int countEnvelopes(File dir) {
        return countSuffix(dir, EnvelopeCache.SUFFIX_ENVELOPE_FILE);
    }

    /** Files whose name ends with {@code suffix}. {@code .envelope.tmp} does not end with {@code .envelope}. */
    private static int countSuffix(File dir, String suffix) {
        if (dir == null || !dir.exists()) return 0;
        File[] children = dir.listFiles();
        if (children == null) return 0;
        int count = 0;
        for (File child : children) {
            if (child.isDirectory()) count += countSuffix(child, suffix);
            else if (child.getName().endsWith(suffix)) count++;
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
        // `.sentry-native/last_crash` sits under the cache folder. A leftover marks the next run crashed.
        File marker = new File(dir, EnvelopeCache.NATIVE_CRASH_MARKER_FILE);
        if (marker.isFile()) marker.delete();
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) {
                deleteEnvelopes(child);
                // A failed rename is forced by a directory parked on the envelope's name.
                if (child.getName().endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE)) {
                    File[] nested = child.listFiles();
                    if (nested != null) for (File file : nested) file.delete();
                    child.delete();
                }
            } else if (child.getName().endsWith(EnvelopeCache.SUFFIX_ENVELOPE_FILE)
                    || child.getName().endsWith(".envelope.tmp")) child.delete();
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
     * Runs submitted work on the caller. Scope persistence flushes through
     * {@code submit}, and the SDK's own executor never drains that flush here.
     */
    private static final class InlineFlushExecutor implements ISentryExecutorService {

        @Override
        public Future<?> submit(Runnable runnable) {
            runnable.run();
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public <T> Future<T> submit(Callable<T> callable) throws RejectedExecutionException {
            try {
                return CompletableFuture.completedFuture(callable.call());
            } catch (Exception error) {
                CompletableFuture<T> failed = new CompletableFuture<>();
                failed.completeExceptionally(error);
                return failed;
            }
        }

        @Override
        public Future<?> schedule(Runnable runnable, long delayMillis) {
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public void close(long timeoutMillis) {}

        @Override
        public boolean isClosed() {
            return false;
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

    /** The SDK serializer, with one method left for a test to replace. */
    private static class DelegatingSerializer implements ISerializer {

        private final ISerializer real;

        private DelegatingSerializer(ISerializer real) {
            this.real = real;
        }

        @Override
        public <T, R> T deserializeCollection(Reader reader, Class<T> clazz, JsonDeserializer<R> elementDeserializer) {
            return real.deserializeCollection(reader, clazz, elementDeserializer);
        }

        @Override
        public <T> T deserialize(Reader reader, Class<T> clazz) {
            return real.deserialize(reader, clazz);
        }

        @Override
        public SentryEnvelope deserializeEnvelope(InputStream inputStream) {
            return real.deserializeEnvelope(inputStream);
        }

        @Override
        public <T> void serialize(T entity, Writer writer) throws IOException {
            real.serialize(entity, writer);
        }

        @Override
        public void serialize(SentryEnvelope envelope, OutputStream outputStream) throws Exception {
            real.serialize(envelope, outputStream);
        }

        @Override
        public String serialize(Map<String, Object> data) throws Exception {
            return real.serialize(data);
        }
    }
}
