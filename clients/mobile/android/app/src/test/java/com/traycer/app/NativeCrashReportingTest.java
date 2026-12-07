package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import io.sentry.Hint;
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
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.User;
import io.sentry.transport.ITransport;
import io.sentry.transport.RateLimiter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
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
            NativeCrashReporting.configure(options, config("abc123"));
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
    public void report_fromTheListenerIsOneErrorForTheMainWebView() throws Exception {
        init(config(""), null);
        WebView webView = new WebView(RuntimeEnvironment.getApplication());
        boolean handled = new WebContentProcessGoneListener().onRenderProcessGone(webView, detail(true));
        assertFalse(handled);

        JSONObject event = capturedEvent();
        assertEquals("Web view content process ended", event.getJSONObject("message").getString("formatted"));
        assertEquals("error", event.getString("level"));
        JSONObject tags = event.getJSONObject("tags");
        assertEquals("main", tags.getString("webview"));
        assertEquals("crashed", tags.getString("render_process"));
        assertEquals(2, tags.length());
    }

    @Test
    public void report_forTheHostPageSaysTheRendererWasKilled() throws Exception {
        init(config(""), null);
        NativeCrashReporting.reportWebContentProcessGone(NativeCrashReporting.WEBVIEW_HOST_PAGE, false);

        JSONObject event = capturedEvent();
        assertEquals("Web view content process ended", event.getJSONObject("message").getString("formatted"));
        assertEquals("error", event.getString("level"));
        JSONObject tags = event.getJSONObject("tags");
        assertEquals("host_page", tags.getString("webview"));
        assertEquals("killed", tags.getString("render_process"));
        assertEquals(2, tags.length());
        JSONArray fingerprint = event.getJSONArray("fingerprint");
        assertEquals(1, fingerprint.length());
        assertEquals("web-view-content-process-ended", fingerprint.getString(0));
    }

    @Test
    public void report_doesNothingWhenSentryIsNotInitialised() {
        Sentry.close();
        WebView webView = new WebView(RuntimeEnvironment.getApplication());
        new WebContentProcessGoneListener().onRenderProcessGone(webView, detail(false));
        NativeCrashReporting.reportWebContentProcessGone(NativeCrashReporting.WEBVIEW_HOST_PAGE, true);
        assertFalse(Sentry.isEnabled());
        assertEquals(0, envelopes.size());
    }

    private void init(NativeCrashReporting.Config config, String proguardUuid) {
        envelopes.clear();
        SentryAndroidOptions options = new SentryAndroidOptions();
        if (proguardUuid != null) options.setProguardUuid(proguardUuid);
        options.setTransportFactory(new CapturingTransportFactory(envelopes));
        NativeCrashReporting.configure(options, config);
        Sentry.init(options);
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

    private static final class CapturingTransportFactory implements ITransportFactory {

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
}
