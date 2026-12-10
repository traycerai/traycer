package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.content.ComponentCallbacks2;
import io.sentry.Breadcrumb;
import io.sentry.JsonSerializer;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryLockReason;
import io.sentry.SentryOptions;
import io.sentry.SpanContext;
import io.sentry.protocol.App;
import io.sentry.protocol.Browser;
import io.sentry.protocol.DebugImage;
import io.sentry.protocol.DebugMeta;
import io.sentry.protocol.Device;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.OperatingSystem;
import io.sentry.protocol.Request;
import io.sentry.protocol.SdkVersion;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryStackFrame;
import io.sentry.protocol.SentryStackTrace;
import io.sentry.protocol.SentryThread;
import io.sentry.protocol.User;
import java.io.IOException;
import java.io.StringReader;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

/**
 * What {@link CrashReportProjection} lets leave the phone, checked as the SDK
 * serialises the event. A field that is not in the expected document is a field
 * that would be uploaded.
 */
public class CrashReportProjectionTest {

    private static final Date EVENT_TIME = new Date(1_700_000_000_000L);
    private static final Date BREADCRUMB_TIME = new Date(1_700_000_100_000L);
    private static final String INSTALL_DIR = "/data/app/~~K7Vt==/com.google.android.trichromelibrary_1-x==/";
    private static final String CODE_FILE = INSTALL_DIR + "TrichromeLibrary.apk";
    private static final String DEBUG_FILE = INSTALL_DIR + "TrichromeLibrary.apk!libmonochrome_64.so";
    private static final String FRAME_PACKAGE = "/data/app/~~K7Vt==/com.traycer/base.apk";

    private static final String WORDING =
            "Failed for a.b@c.com at https://h.example/p?q=1 (id 42)";
    private static final String MASKED_WORDING =
            "Failed for <email> at https://h.example/p?q=1 (id 42)";

    private static final String[] DROPPED = {
        "a.b@c.com",
        "a@b.c",
        "https://authn.example/api/v3/user",
        "secret-token",
        "dist-9",
        "phone-name",
        "tombstone-logger",
        "MainActivity.onCreate",
        "okhttp",
        "should-drop",
        "install-id",
        "Ada's phone",
        "google-brand",
        "64000000000",
        "en_IN",
        "UP1A.231005.007",
        "6.1.43",
        "Traycer",
        "mechanism description",
        "errno-meta",
        "/home/src/NativeCrashReporting.java",
        "context line",
        "local-var",
        "0xlock",
        "0xheld",
        "0xreg",
        "RUNNABLE",
        "daemon",
        "raw-function",
        "mangled-symbol",
        "https://secret.example/path",
        "opened home",
        "network.event",
        "device.event",
        "person-123",
        "secret-op",
        "auto.lifecycle",
        CODE_FILE,
        DEBUG_FILE,
        FRAME_PACKAGE
    };

    @Test
    public void project_keepsOnlyTheAllowList() throws Exception {
        SentryEvent event = loadedEvent();
        String source = json(event).toString();
        for (String dropped : DROPPED) assertTrue(dropped, source.contains(dropped));

        JSONObject projected = json(CrashReportProjection.project(event));
        JSONObject expected = allowList(event);
        JSONObject sdk = registrySdk();
        // Packages come from the SDK's global registry. Integrations are written
        // only when that registry has some; this process has none, so the key
        // is absent, and the compare below keeps whichever the serializer wrote.
        assertTrue(sdk.getJSONArray("packages").length() > 0);
        expected.put("sdk", sdk);

        assertSameJson(expected, projected);
    }

    @Test
    public void project_keepsOnlyTheAnrFingerprints() throws Exception {
        List<List<String>> kept = Arrays.asList(
                Arrays.asList("{{ default }}", "foreground-anr"),
                Arrays.asList("{{ default }}", "background-anr"),
                Arrays.asList("system-frames-only-anr", "foreground-anr"),
                Arrays.asList("system-frames-only-anr", "background-anr"));
        for (List<String> fingerprint : kept) {
            SentryEvent event = new SentryEvent(EVENT_TIME);
            event.setFingerprints(fingerprint);
            JSONArray out = json(CrashReportProjection.project(event)).getJSONArray("fingerprint");
            assertEquals(fingerprint.toString(), fingerprint.size(), out.length());
            for (int i = 0; i < fingerprint.size(); i++) {
                assertEquals(fingerprint.get(i), out.getString(i));
            }
        }

        for (List<String> fingerprint : Arrays.asList(
                Arrays.asList("{{ default }}", "custom"),
                Collections.singletonList("custom"))) {
            SentryEvent event = new SentryEvent(EVENT_TIME);
            event.setFingerprints(fingerprint);
            assertFalse(fingerprint.toString(), json(CrashReportProjection.project(event)).has("fingerprint"));
        }
    }

    @Test
    public void project_keepsTheWebContentProcessEndedMessage() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        Message message = new Message();
        message.setFormatted("Web view content process ended: canvas (crashed)");
        message.setMessage("template {0}");
        message.setParams(Collections.singletonList("nope"));
        event.setMessage(message);

        JSONObject kept = json(CrashReportProjection.project(event)).getJSONObject("message");
        assertEquals("Web view content process ended: canvas (crashed)", kept.getString("formatted"));
        assertEquals(1, kept.length());

        message.setFormatted("Web view content process ended: canvas (killed, in background)");
        JSONObject background = json(CrashReportProjection.project(event)).getJSONObject("message");
        assertEquals("Web view content process ended: canvas (killed, in background)", background.getString("formatted"));
        assertEquals(1, background.length());

        message.setFormatted("Web view content process ended");
        assertFalse(json(CrashReportProjection.project(event)).has("message"));
        message.setFormatted("Web view content process ended: canvas");
        assertFalse(json(CrashReportProjection.project(event)).has("message"));
        message.setFormatted("Web view content process ended: canvas (in background)");
        assertFalse(json(CrashReportProjection.project(event)).has("message"));
        message.setFormatted("Web view content process ended: canvas (stopped)");
        assertFalse(json(CrashReportProjection.project(event)).has("message"));
        message.setFormatted("Web view content process ended: Canvas (crashed)");
        assertFalse(json(CrashReportProjection.project(event)).has("message"));
    }

    @Test
    public void project_keepsAWebContentProcessFingerprint() throws Exception {
        List<String> fingerprint = Arrays.asList(
                "web-view-content-process-ended", "android", "canvas", "crashed", "in_use");
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setFingerprints(fingerprint);
        JSONArray kept = json(CrashReportProjection.project(event)).getJSONArray("fingerprint");
        assertEquals(fingerprint.size(), kept.length());
        for (int i = 0; i < fingerprint.size(); i++) assertEquals(fingerprint.get(i), kept.getString(i));

        for (List<String> dropped : Arrays.asList(
                Collections.singletonList("web-view-content-process-ended"),
                Arrays.asList("web-view-content-process-ended", "android", "Canvas", "crashed", "in_use"),
                Arrays.asList("web-view-content-process-ended", "android", "canvas", "died"))) {
            SentryEvent other = new SentryEvent(EVENT_TIME);
            other.setFingerprints(dropped);
            assertFalse(dropped.toString(), json(CrashReportProjection.project(other)).has("fingerprint"));
        }
    }

    @Test
    public void event_namesTheScreenAndWhetherTheAppWasInUse() throws Exception {
        assertReported(WebContentProcessGone.event("main", true, "canvas", false),
                "Web view content process ended: canvas (crashed)",
                Arrays.asList("web-view-content-process-ended", "android", "canvas", "crashed", "in_use"),
                "main", "canvas", "crashed", "in_use");
        assertReported(WebContentProcessGone.event("main", false, "canvas", false),
                "Web view content process ended: canvas (killed)",
                Arrays.asList("web-view-content-process-ended", "android", "canvas", "killed", "in_use"),
                "main", "canvas", "killed", "in_use");
        assertReported(WebContentProcessGone.event("main", true, "canvas", true),
                "Web view content process ended: canvas (crashed, in background)",
                Arrays.asList("web-view-content-process-ended", "android", "canvas", "crashed", "background"),
                "main", "canvas", "crashed", "background");
        assertReported(WebContentProcessGone.event("host_page", false, "host_page", true),
                "Web view content process ended: host_page (killed, in background)",
                Arrays.asList("web-view-content-process-ended", "android", "host_page", "killed", "background"),
                "host_page", "host_page", "killed", "background");
    }

    @Test
    public void isReportMessage_acceptsOnlyTheTitleEventWrites() {
        assertTrue(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (crashed)"));
        assertTrue(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (killed)"));
        assertTrue(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (crashed, in background)"));
        assertTrue(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (killed, in background)"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process ended: canvas"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (in background)"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process ended: canvas (stopped)"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process ended: Canvas (crashed)"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process ended"));
        assertFalse(WebContentProcessGone.isReportMessage("Web view content process stopped: canvas"));
    }

    @Test
    public void isReportFingerprint_acceptsOnlyTheFiveWordsEventWrites() {
        assertTrue(WebContentProcessGone.isReportFingerprint(Arrays.asList(
                "web-view-content-process-ended", "android", "canvas", "killed", "background")));
        assertFalse(WebContentProcessGone.isReportFingerprint(Arrays.asList(
                "web-view-content-process-ended", "android", "Canvas", "killed", "background")));
        assertFalse(WebContentProcessGone.isReportFingerprint(Arrays.asList(
                "web-view-content-process-ended", "android", "canvas", "killed")));
        assertFalse(WebContentProcessGone.isReportFingerprint(Arrays.asList(
                "web-view-content-process-ended", "android", "canvas", "died", "in_use")));
    }

    @Test
    public void project_masksEmailsInTheWordingAndTheThreadName() throws Exception {
        String[][] cases = {
            {"Failed for a.b@c.com at https://h.example/p?q=1 (id 42)", "Failed for <email> at https://h.example/p?q=1 (id 42)"},
            {"почта@пример.рф", "<email>"},
            {"用户＠例子。中国", "<email>"},
            {"pool-1-thread-2 for o'neil+x@mail.co.uk", "pool-1-thread-2 for <email>"},
            {"x@y", "x@y"},
            {"App/CrashReporting.swift:100", "App/CrashReporting.swift:100"},
            {"java.lang.Object@1a2b3c", "java.lang.Object@1a2b3c"},
            {"com.apple.main-thread", "com.apple.main-thread"}
        };
        for (String[] row : cases) {
            assertEquals(row[0], row[1], projectedExceptionValue(row[0]));
            assertEquals(row[0], row[1], projectedThreadName(row[0]));
        }
    }

    @Test
    public void project_omitsANullExceptionValue() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        event.setExceptions(Collections.singletonList(exception));

        JSONObject value = json(CrashReportProjection.project(event))
                .getJSONObject("exception").getJSONArray("values").getJSONObject(0);
        assertEquals("SIGTRAP", value.getString("type"));
        assertFalse(value.has("value"));
    }

    @Test
    public void project_dropsAnyOtherMessage() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        Message message = new Message();
        message.setFormatted("Render process died");
        event.setMessage(message);

        SentryEvent projected = CrashReportProjection.project(event);
        assertNotNull(projected);
        assertEquals(event.getEventId().toString(), json(projected).getString("event_id"));
        assertFalse(json(projected).has("message"));
    }

    @Test
    public void project_keepsTheOtherLifecycleStates() throws Exception {
        for (String state : Arrays.asList("started", "paused", "stopped", "saveInstanceState", "destroyed")) {
            SentryEvent event = new SentryEvent(EVENT_TIME);
            event.setBreadcrumbs(Collections.singletonList(breadcrumb("ui.lifecycle", "MainActivity", state)));
            JSONArray breadcrumbs = json(CrashReportProjection.project(event)).getJSONArray("breadcrumbs");
            assertEquals(state, 1, breadcrumbs.length());
            assertEquals(state, breadcrumbs.getJSONObject(0).getJSONObject("data").getString("state"));
            assertEquals("MainActivity", breadcrumbs.getJSONObject(0).getJSONObject("data").getString("screen"));
        }
    }

    @Test
    public void project_dropsAStateOutsideTheList() throws Exception {
        assertNoBreadcrumb(breadcrumb("app.lifecycle", "MainActivity", "resuming"));
    }

    @Test
    public void project_dropsABreadcrumbWithNoState() throws Exception {
        Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
        breadcrumb.setType("default");
        breadcrumb.setCategory("ui.lifecycle");
        breadcrumb.setLevel(SentryLevel.INFO);
        breadcrumb.setData("screen", "MainActivity");
        assertNoBreadcrumb(breadcrumb);
    }

    @Test
    public void project_dropsAScreenThatIsAMap() throws Exception {
        Breadcrumb breadcrumb = breadcrumb("app.lifecycle", "MainActivity", "resumed");
        Map<String, Object> screen = new HashMap<>();
        screen.put("title", "Main Activity");
        breadcrumb.setData("screen", screen);
        assertNoBreadcrumb(breadcrumb);
    }

    @Test
    public void project_dropsAScreenThatIsANumber() throws Exception {
        Breadcrumb breadcrumb = breadcrumb("app.lifecycle", "MainActivity", "resumed");
        breadcrumb.setData("screen", 4);
        assertNoBreadcrumb(breadcrumb);
    }

    @Test
    public void project_dropsAScreenWithASpace() throws Exception {
        assertNoBreadcrumb(breadcrumb("ui.lifecycle", "Main Activity", "resumed"));
    }

    @Test
    public void project_dropsANavigationBreadcrumbWhoseScreenHasASlash() throws Exception {
        assertNoBreadcrumb(breadcrumb("navigation", "a/b", "foreground"));
    }

    @Test
    public void project_keepsAFixedWordScreenTagAndTheAppState() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
        event.setTag(WebContentProcessGone.TAG_APP_STATE, "in_use");
        event.setTag("note", "should-drop");
        JSONObject tags = json(CrashReportProjection.project(event)).getJSONObject("tags");
        assertEquals("canvas", tags.getString("screen"));
        assertEquals("in_use", tags.getString("app_state"));
        assertFalse(tags.has("note"));
        assertEquals(2, tags.length());

        for (String screen : Arrays.asList("Canvas", "canvas-1", "a b", "")) {
            SentryEvent dropped = new SentryEvent(EVENT_TIME);
            dropped.setTag(CrashReportProjection.TAG_SCREEN, screen);
            JSONObject projected = json(CrashReportProjection.project(dropped));
            assertFalse(screen, projected.has("tags") && projected.getJSONObject("tags").has("screen"));
        }
    }

    @Test
    public void project_keepsBrowserAsNameAndVersion() throws Exception {
        SentryEvent asMap = new SentryEvent(EVENT_TIME);
        Map<String, Object> browser = new HashMap<>();
        browser.put("name", "WebView");
        browser.put("version", "131.0.1");
        browser.put("user_agent", "secret-agent");
        asMap.getContexts().put(Browser.TYPE, browser);
        assertBrowser(json(CrashReportProjection.project(asMap)));

        SentryEvent asType = new SentryEvent(EVENT_TIME);
        Browser typed = new Browser();
        typed.setName("WebView");
        typed.setVersion("131.0.1");
        asType.getContexts().setBrowser(typed);
        assertBrowser(json(CrashReportProjection.project(asType)));
    }

    @Test
    public void project_keepsScreenDetailCounts() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
        Map<String, Object> details = new HashMap<>();
        details.put("boards", 200);
        details.put("live", Boolean.TRUE);
        details.put("title", "Canvas stress");
        details.put("Board Count", 4);
        event.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, details);

        JSONObject kept = json(CrashReportProjection.project(event))
                .getJSONObject("contexts").getJSONObject("screen_details");
        assertEquals(200, kept.getInt("boards"));
        assertTrue(kept.getBoolean("live"));
        assertFalse(kept.has("title"));
        assertFalse(kept.has("Board Count"));
        assertEquals(2, kept.length());

        SentryEvent empty = new SentryEvent(EVENT_TIME);
        empty.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
        Map<String, Object> dropped = new HashMap<>();
        dropped.put("title", "Canvas stress");
        dropped.put("Board Count", 4);
        empty.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, dropped);
        JSONObject projected = json(CrashReportProjection.project(empty));
        assertFalse(projected.has("contexts") && projected.getJSONObject("contexts").has("screen_details"));
    }

    @Test
    public void project_dropsScreenDetailsUnlessTheScreenIsACanvas() throws Exception {
        Map<String, Object> counts = new HashMap<>();
        counts.put("boards", 200);
        counts.put("live_boards", 8);

        SentryEvent notifications = new SentryEvent(EVENT_TIME);
        notifications.setTag(CrashReportProjection.TAG_SCREEN, "notifications");
        notifications.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, counts);
        JSONObject otherScreen = json(CrashReportProjection.project(notifications));
        assertEquals("notifications", otherScreen.getJSONObject("tags").getString("screen"));
        assertFalse(otherScreen.has("contexts") && otherScreen.getJSONObject("contexts").has("screen_details"));

        SentryEvent canvas = new SentryEvent(EVENT_TIME);
        canvas.setTag(CrashReportProjection.TAG_SCREEN, "canvas");
        canvas.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, new HashMap<>(counts));
        JSONObject kept = json(CrashReportProjection.project(canvas))
                .getJSONObject("contexts").getJSONObject("screen_details");
        assertEquals(200, kept.getInt("boards"));
        assertEquals(8, kept.getInt("live_boards"));

        SentryEvent untagged = new SentryEvent(EVENT_TIME);
        untagged.getContexts().put(CrashReportProjection.CONTEXT_SCREEN_DETAILS, new HashMap<>(counts));
        JSONObject noScreen = json(CrashReportProjection.project(untagged));
        assertFalse(noScreen.has("tags") && noScreen.getJSONObject("tags").has("screen"));
        assertFalse(noScreen.has("contexts") && noScreen.getJSONObject("contexts").has("screen_details"));
    }

    @Test
    public void project_keepsAPageBreadcrumbWhole() throws Exception {
        Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
        breadcrumb.setOrigin(CrashContextPlugin.PAGE_ORIGIN);
        breadcrumb.setType("http");
        breadcrumb.setCategory("fetch");
        breadcrumb.setLevel(SentryLevel.INFO);
        breadcrumb.setMessage("GET");
        breadcrumb.setData("url", "https://api.example");
        breadcrumb.setData("status_code", 204);
        List<Object> arguments = new ArrayList<>();
        arguments.add("board");
        arguments.add(8);
        breadcrumb.setData("arguments", arguments);

        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(breadcrumb));
        JSONObject kept = json(CrashReportProjection.project(event)).getJSONArray("breadcrumbs").getJSONObject(0);
        assertEquals(timestamp(BREADCRUMB_TIME), kept.getString("timestamp"));
        assertEquals("http", kept.getString("type"));
        assertEquals("fetch", kept.getString("category"));
        assertEquals("info", kept.getString("level"));
        assertEquals("GET", kept.getString("message"));
        JSONObject data = kept.getJSONObject("data");
        assertEquals("https://api.example", data.getString("url"));
        assertEquals(204, data.getInt("status_code"));
        JSONArray args = data.getJSONArray("arguments");
        assertEquals("board", args.getString(0));
        assertEquals(8, args.getInt(1));
        assertEquals(3, data.length());
    }

    @Test
    public void project_dropsAPageBreadcrumbInAnotherCategory() throws Exception {
        Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
        breadcrumb.setOrigin(CrashContextPlugin.PAGE_ORIGIN);
        breadcrumb.setType("default");
        breadcrumb.setCategory("debug");
        breadcrumb.setLevel(SentryLevel.INFO);
        breadcrumb.setMessage("should-drop");
        assertNoBreadcrumb(breadcrumb);
    }

    @Test
    public void project_keepsANonPageBreadcrumbByTheLifecycleRule() throws Exception {
        Breadcrumb breadcrumb = breadcrumb("navigation", "MainActivity", "foreground");
        breadcrumb.setOrigin("auto.http");
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(breadcrumb));
        JSONObject kept = json(CrashReportProjection.project(event)).getJSONArray("breadcrumbs").getJSONObject(0);
        assertEquals("navigation", kept.getString("category"));
        assertEquals("foreground", kept.getJSONObject("data").getString("state"));
        assertEquals("MainActivity", kept.getJSONObject("data").getString("screen"));
        assertFalse(kept.has("message"));
        assertFalse(kept.getJSONObject("data").has("url"));
        assertEquals(2, kept.getJSONObject("data").length());
    }

    @Test
    public void project_keepsAMemoryPressureEntryAsTheTrimLevelAndItsTime() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(
                CrashReportProjection.memoryPressure(BREADCRUMB_TIME, ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)));
        assertSameJson(memoryPressureJson(15), onlyBreadcrumb(CrashReportProjection.project(event)));
    }

    @Test
    public void project_writesAMemoryPressureEntryAnewWithoutItsExtras() throws Exception {
        Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
        breadcrumb.setType("default");
        breadcrumb.setCategory("memory.pressure");
        breadcrumb.setLevel(SentryLevel.ERROR);
        breadcrumb.setMessage("opened home");
        breadcrumb.setOrigin("auto.component");
        breadcrumb.setData("level", 15);
        breadcrumb.setData("url", "https://secret.example/path");
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(breadcrumb));
        assertSameJson(memoryPressureJson(15), onlyBreadcrumb(CrashReportProjection.project(event)));
    }

    @Test
    public void project_dropsAMemoryPressureEntryWhoseLevelIsNotAWholeNumber() throws Exception {
        for (Object level : new Object[] {"warning", 15.0, null}) {
            Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
            breadcrumb.setCategory("memory.pressure");
            if (level != null) breadcrumb.setData("level", level);
            assertNoBreadcrumb(breadcrumb);
        }
    }

    @Test
    public void project_keepsAMemoryPressureEntryTheSdkReadsBackFromDisk() throws Exception {
        JsonSerializer serializer = new JsonSerializer(new SentryOptions());
        StringWriter written = new StringWriter();
        serializer.serialize(
                CrashReportProjection.memoryPressure(BREADCRUMB_TIME, ComponentCallbacks2.TRIM_MEMORY_BACKGROUND),
                written);
        Breadcrumb persisted = serializer.deserialize(new StringReader(written.toString()), Breadcrumb.class);

        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(persisted));
        assertSameJson(memoryPressureJson(40), onlyBreadcrumb(CrashReportProjection.project(event)));
    }

    /** The report, then the same fields after the projection, which is what leaves. */
    private static void assertReported(
            SentryEvent event,
            String message,
            List<String> fingerprint,
            String webView,
            String screen,
            String renderProcess,
            String appState) throws Exception {
        assertEquals(message, event.getMessage().getFormatted());
        assertEquals(SentryLevel.ERROR, event.getLevel());
        assertEquals(fingerprint, event.getFingerprints());
        assertEquals(webView, event.getTag(WebContentProcessGone.TAG_WEBVIEW));
        assertEquals(screen, event.getTag(CrashReportProjection.TAG_SCREEN));
        assertEquals(renderProcess, event.getTag(WebContentProcessGone.TAG_RENDER_PROCESS));
        assertEquals(appState, event.getTag(WebContentProcessGone.TAG_APP_STATE));

        JSONObject projected = json(CrashReportProjection.project(event));
        assertEquals(message, projected.getJSONObject("message").getString("formatted"));
        assertEquals(1, projected.getJSONObject("message").length());
        JSONArray keptFingerprint = projected.getJSONArray("fingerprint");
        assertEquals(fingerprint.size(), keptFingerprint.length());
        for (int i = 0; i < fingerprint.size(); i++) {
            assertEquals(fingerprint.get(i), keptFingerprint.getString(i));
        }
        JSONObject tags = projected.getJSONObject("tags");
        assertEquals(webView, tags.getString("webview"));
        assertEquals(screen, tags.getString("screen"));
        assertEquals(renderProcess, tags.getString("render_process"));
        assertEquals(appState, tags.getString("app_state"));
    }

    private static void assertBrowser(JSONObject projected) throws JSONException {
        JSONObject browser = projected.getJSONObject("contexts").getJSONObject("browser");
        assertEquals("WebView", browser.getString("name"));
        assertEquals("131.0.1", browser.getString("version"));
        assertFalse(browser.has("user_agent"));
    }

    private static void assertNoBreadcrumb(Breadcrumb breadcrumb) throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setBreadcrumbs(Collections.singletonList(breadcrumb));
        assertFalse(json(CrashReportProjection.project(event)).has("breadcrumbs"));
    }

    private static JSONObject onlyBreadcrumb(SentryEvent projected) throws Exception {
        JSONArray breadcrumbs = json(projected).getJSONArray("breadcrumbs");
        assertEquals(1, breadcrumbs.length());
        return breadcrumbs.getJSONObject(0);
    }

    private static JSONObject memoryPressureJson(int trimLevel) throws Exception {
        return new JSONObject()
                .put("timestamp", timestamp(BREADCRUMB_TIME))
                .put("type", "system")
                .put("category", "memory.pressure")
                .put("level", "info")
                .put("data", new JSONObject().put("level", trimLevel));
    }

    private static SentryEvent loadedEvent() {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setLevel(SentryLevel.FATAL);
        event.setPlatform("native");
        event.setRelease("traycer-mobile@1.4.0");
        event.setEnvironment("production");
        event.setFingerprints(Arrays.asList("{{ default }}", "foreground-anr"));
        event.setSdk(new SdkVersion("sentry.java.android", "8.67.0"));
        event.setDist("dist-9");
        event.setServerName("phone-name");
        event.setLogger("tombstone-logger");
        event.setTransaction("MainActivity.onCreate");
        event.setModule("okhttp", "4.12.0");
        event.setExtra("token", "secret-token");
        event.setTag("commit", "abc123");
        event.setTag("webview", "main");
        event.setTag("render_process", "crashed");
        event.setTag("user", "should-drop");

        User user = new User();
        user.setId("user-1");
        user.setEmail("a@b.c");
        event.setUser(user);
        Request request = new Request();
        request.setUrl("https://authn.example/api/v3/user");
        event.setRequest(request);

        SentryStackTrace stack = stack();
        Mechanism mechanism = new Mechanism();
        mechanism.setType("signal");
        mechanism.setHandled(Boolean.FALSE);
        mechanism.setDescription("mechanism description");
        mechanism.setSynthetic(Boolean.TRUE);
        Map<String, Object> mechanismData = new HashMap<>();
        mechanismData.put("signal", 5);
        mechanism.setData(mechanismData);
        Map<String, Object> mechanismMeta = new HashMap<>();
        mechanismMeta.put("errno", "errno-meta");
        mechanism.setMeta(mechanismMeta);
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        exception.setValue(WORDING);
        exception.setModule("libc.so");
        exception.setThreadId(12L);
        exception.setMechanism(mechanism);
        exception.setStacktrace(stack);
        event.setExceptions(Collections.singletonList(exception));

        SentryThread thread = new SentryThread();
        thread.setId(12L);
        thread.setName("RenderThread");
        thread.setState("RUNNABLE");
        thread.setCrashed(Boolean.TRUE);
        thread.setCurrent(Boolean.TRUE);
        thread.setDaemon(Boolean.FALSE);
        thread.setMain(Boolean.TRUE);
        thread.setPriority(10);
        SentryLockReason held = new SentryLockReason();
        held.setAddress("0xheld");
        thread.setHeldLocks(Collections.singletonMap("0xheld", held));
        thread.setStacktrace(stack());
        event.setThreads(Collections.singletonList(thread));

        DebugImage image = new DebugImage();
        image.setType("elf");
        image.setUuid("b1b2c3d4-e5f6-7890-abcd-ef1234567890");
        image.setDebugId("c1b2c3d4-e5f6-7890-abcd-ef1234567890");
        image.setCodeId("abcdef01");
        image.setCodeFile(CODE_FILE);
        image.setDebugFile(DEBUG_FILE);
        image.setImageAddr("0x700000");
        image.setImageSize(4096L);
        image.setArch("arm64");
        DebugMeta debugMeta = new DebugMeta();
        debugMeta.setImages(Collections.singletonList(image));
        event.setDebugMeta(debugMeta);

        Device device = new Device();
        device.setModel("Pixel 8");
        device.setManufacturer("Google");
        device.setSimulator(Boolean.FALSE);
        device.setId("install-id");
        device.setName("Ada's phone");
        device.setMemorySize(8123456789L);
        device.setFreeMemory(123456789L);
        device.setLowMemory(Boolean.TRUE);
        device.setBrand("google-brand");
        device.setStorageSize(64000000000L);
        device.setLocale("en_IN");
        device.setBatteryLevel(0.42f);
        device.setTimezone(TimeZone.getTimeZone("Asia/Kolkata"));
        event.getContexts().setDevice(device);
        OperatingSystem os = new OperatingSystem();
        os.setName("Android");
        os.setVersion("14");
        os.setBuild("UP1A.231005.007");
        os.setKernelVersion("6.1.43");
        os.setRooted(Boolean.TRUE);
        event.getContexts().setOperatingSystem(os);
        App app = new App();
        app.setAppIdentifier("ai.traycer.app.android");
        app.setAppVersion("1.4.0");
        app.setAppBuild("41");
        app.setAppName("Traycer");
        event.getContexts().setApp(app);
        event.getContexts().setTrace(new SpanContext("secret-op"));
        event.getContexts().put("account", "person-123");

        event.setBreadcrumbs(Arrays.asList(
                breadcrumb("network.event"),
                breadcrumb("app.lifecycle", "MainActivity", "created"),
                breadcrumb("device.event"),
                breadcrumb("ui.lifecycle", "com.traycer.app.MainActivity", "resumed"),
                breadcrumb("http"),
                breadcrumb("navigation", "Outer$Inner", "foreground"),
                breadcrumb("app.lifecycle", null, "background")
        ));
        return event;
    }

    private static Breadcrumb breadcrumb(String category) {
        return breadcrumb(category, "Home", "resumed");
    }

    private static Breadcrumb breadcrumb(String category, String screen, String state) {
        Breadcrumb breadcrumb = new Breadcrumb(BREADCRUMB_TIME);
        breadcrumb.setType("navigation".equals(category) ? "navigation" : "default");
        breadcrumb.setCategory(category);
        breadcrumb.setLevel(SentryLevel.INFO);
        if (screen != null) breadcrumb.setData("screen", screen);
        breadcrumb.setData("state", state);
        breadcrumb.setData("url", "https://secret.example/path");
        breadcrumb.setMessage("opened home");
        breadcrumb.setOrigin("auto.lifecycle");
        return breadcrumb;
    }

    private static SentryStackTrace stack() {
        SentryStackFrame frame = new SentryStackFrame();
        frame.setFilename("NativeCrashReporting.java");
        frame.setFunction("reportWebContentProcessGone");
        frame.setModule("com.traycer.app.NativeCrashReporting");
        frame.setLineno(123);
        frame.setColno(4);
        frame.setInApp(Boolean.TRUE);
        frame.setNative(Boolean.TRUE);
        frame.setPlatform("native");
        frame.setPackage(FRAME_PACKAGE);
        frame.setInstructionAddr("0x7f12");
        frame.setImageAddr("0x7000");
        frame.setSymbolAddr("0x7010");
        frame.setAddrMode("abs");
        frame.setAbsPath("/home/src/NativeCrashReporting.java");
        frame.setRawFunction("raw-function");
        frame.setSymbol("mangled-symbol");
        frame.setContextLine("context line");
        frame.setPreContext(Collections.singletonList("before"));
        frame.setPostContext(Collections.singletonList("after"));
        Map<String, Object> vars = new HashMap<>();
        vars.put("dsn", "local-var");
        frame.setVars(vars);
        SentryLockReason lock = new SentryLockReason();
        lock.setAddress("0xlock");
        frame.setLock(lock);

        SentryStackTrace stack = new SentryStackTrace();
        stack.setSnapshot(Boolean.TRUE);
        stack.setInstructionAddressAdjustment(SentryStackTrace.InstructionAddressAdjustment.NONE);
        stack.setRegisters(Collections.singletonMap("pc", "0xreg"));
        stack.setFrames(Collections.singletonList(frame));
        return stack;
    }

    private static JSONObject allowList(SentryEvent event) throws Exception {
        JSONObject frame = new JSONObject()
                .put("filename", "NativeCrashReporting.java")
                .put("function", "reportWebContentProcessGone")
                .put("module", "com.traycer.app.NativeCrashReporting")
                .put("lineno", 123)
                .put("colno", 4)
                .put("in_app", true)
                .put("package", "base.apk")
                .put("platform", "native")
                .put("image_addr", "0x7000")
                .put("symbol_addr", "0x7010")
                .put("instruction_addr", "0x7f12")
                .put("addr_mode", "abs")
                .put("native", true);
        JSONObject stack = new JSONObject()
                .put("frames", new JSONArray().put(frame))
                .put("snapshot", true)
                .put("instruction_addr_adjustment", "none");
        return new JSONObject()
                .put("timestamp", timestamp(EVENT_TIME))
                .put("level", "fatal")
                .put("platform", "native")
                .put("event_id", event.getEventId().toString())
                .put("release", "traycer-mobile@1.4.0")
                .put("environment", "production")
                .put("fingerprint", new JSONArray().put("{{ default }}").put("foreground-anr"))
                .put("sdk", new JSONObject().put("name", "sentry.java.android").put("version", "8.67.0"))
                .put("exception", new JSONObject().put("values", new JSONArray().put(new JSONObject()
                        .put("type", "SIGTRAP")
                        .put("value", MASKED_WORDING)
                        .put("module", "libc.so")
                        .put("thread_id", 12)
                        .put("mechanism", new JSONObject().put("type", "signal").put("handled", false))
                        .put("stacktrace", stack))))
                .put("threads", new JSONObject().put("values", new JSONArray().put(new JSONObject()
                        .put("id", 12)
                        .put("name", "RenderThread")
                        .put("crashed", true)
                        .put("current", true)
                        .put("main", true)
                        .put("stacktrace", stack))))
                .put("debug_meta", new JSONObject().put("images", new JSONArray().put(new JSONObject()
                        .put("uuid", "b1b2c3d4-e5f6-7890-abcd-ef1234567890")
                        .put("type", "elf")
                        .put("debug_id", "c1b2c3d4-e5f6-7890-abcd-ef1234567890")
                        .put("debug_file", "TrichromeLibrary.apk!libmonochrome_64.so")
                        .put("code_id", "abcdef01")
                        .put("code_file", "TrichromeLibrary.apk")
                        .put("image_addr", "0x700000")
                        .put("image_size", 4096)
                        .put("arch", "arm64"))))
                .put("tags", new JSONObject()
                        .put("commit", "abc123")
                        .put("webview", "main")
                        .put("render_process", "crashed"))
                .put("contexts", new JSONObject()
                        .put("device", new JSONObject()
                                .put("manufacturer", "Google")
                                .put("model", "Pixel 8")
                                .put("simulator", false)
                                .put("memory_size", 8123456789L)
                                .put("free_memory", 123456789L)
                                .put("low_memory", true))
                        .put("os", new JSONObject().put("name", "Android").put("version", "14"))
                        .put("app", new JSONObject()
                                .put("app_identifier", "ai.traycer.app.android")
                                .put("app_version", "1.4.0")
                                .put("app_build", "41")))
                .put("breadcrumbs", new JSONArray()
                        .put(breadcrumbJson("app.lifecycle", "default", "MainActivity", "created"))
                        .put(breadcrumbJson("ui.lifecycle", "default", "com.traycer.app.MainActivity", "resumed"))
                        .put(breadcrumbJson("navigation", "navigation", "Outer$Inner", "foreground"))
                        .put(breadcrumbJson("app.lifecycle", "default", null, "background")));
    }

    private static JSONObject breadcrumbJson(String category, String type, String screen, String state) throws Exception {
        JSONObject data = new JSONObject().put("state", state);
        if (screen != null) data.put("screen", screen);
        return new JSONObject()
                .put("timestamp", timestamp(BREADCRUMB_TIME))
                .put("type", type)
                .put("category", category)
                .put("level", "info")
                .put("data", data);
    }

    /** The sdk object the serializer writes, packages and integrations included. */
    private static JSONObject registrySdk() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        event.setSdk(new SdkVersion("sentry.java.android", "8.67.0"));
        return json(event).getJSONObject("sdk");
    }

    /** The timestamp string the SDK writes for this instant. */
    private static String timestamp(Date date) throws IOException, JSONException {
        return json(new SentryEvent(date)).getString("timestamp");
    }

    private static String projectedExceptionValue(String wording) throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        SentryException exception = new SentryException();
        exception.setType("SIGTRAP");
        exception.setValue(wording);
        event.setExceptions(Collections.singletonList(exception));
        return json(CrashReportProjection.project(event))
                .getJSONObject("exception").getJSONArray("values").getJSONObject(0).getString("value");
    }

    private static String projectedThreadName(String name) throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        SentryThread thread = new SentryThread();
        thread.setId(1L);
        thread.setName(name);
        event.setThreads(Collections.singletonList(thread));
        return json(CrashReportProjection.project(event))
                .getJSONObject("threads").getJSONArray("values").getJSONObject(0).getString("name");
    }

    private static JSONObject json(SentryEvent event) throws IOException, JSONException {
        StringWriter writer = new StringWriter();
        new JsonSerializer(new SentryOptions()).serialize(event, writer);
        return new JSONObject(writer.toString());
    }

    /**
     * Android's {@code org.json} stub has no {@code similar}, and object key
     * order is not part of the document. Compare a sorted encoding instead.
     */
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
