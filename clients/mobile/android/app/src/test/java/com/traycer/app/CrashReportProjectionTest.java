package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import io.sentry.Breadcrumb;
import io.sentry.JsonSerializer;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryLockReason;
import io.sentry.SentryOptions;
import io.sentry.SpanContext;
import io.sentry.protocol.App;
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
    /** WebView's own abort when no listener handled the lost content process. Two spaces before webviews. */
    private static final String UNHANDLED_RENDERER_ABORT =
            "[FATAL:crashpad_client_linux.cc(745)] Render process (17262)'s crash wasn't handled by all associated  webviews, triggering application crash.: Fatal signal SIGTRAP (5), SI_KERNEL (128), pid = 17193 (ai.traycer.app.android)";

    private static final String[] DROPPED = {
        "the wording of the crash",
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
        "8123456789",
        "UP1A.231005.007",
        "6.1.43",
        "Traycer",
        "mechanism description",
        "errno-meta",
        "/home/src/NativeCrashReporting.java",
        "context line",
        "local-var",
        "0xlock",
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
        JSONObject sdk = projected.getJSONObject("sdk");
        assertEquals("sentry.java.android", sdk.getString("name"));
        assertEquals("8.67.0", sdk.getString("version"));
        sdk.remove("packages");
        sdk.remove("integrations");

        assertSameJson(allowList(event), projected);
    }

    @Test
    public void project_keepsTheWebContentProcessEndedMessage() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        Message message = new Message();
        message.setFormatted("Web view content process ended");
        message.setMessage("template {0}");
        message.setParams(Collections.singletonList("nope"));
        event.setMessage(message);

        JSONObject kept = json(CrashReportProjection.project(event)).getJSONObject("message");
        assertEquals("Web view content process ended", kept.getString("formatted"));
        assertEquals(1, kept.length());
    }

    @Test
    public void project_givesAWebContentEventTheFixedFingerprint() throws Exception {
        SentryEvent event = new SentryEvent(EVENT_TIME);
        Message message = new Message();
        message.setFormatted("Web view content process ended");
        event.setMessage(message);
        event.setFingerprints(Arrays.asList("{{ default }}", "foreground-anr"));

        JSONArray fingerprint = json(CrashReportProjection.project(event)).getJSONArray("fingerprint");
        assertEquals(1, fingerprint.length());
        assertEquals("web-view-content-process-ended", fingerprint.getString(0));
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
    public void project_dropsWebViewsUnhandledRendererAbort() {
        for (String type : Arrays.asList("Tombstone", "TombstoneMerged")) {
            assertNull(type, CrashReportProjection.project(abort(type, UNHANDLED_RENDERER_ABORT)));
        }
    }

    @Test
    public void project_keepsATombstoneWithAnotherMessage() {
        SentryEvent event = abort("Tombstone", "Fatal signal SIGSEGV (11), code 1 (SEGV_MAPERR), fault addr 0x0");
        SentryEvent projected = CrashReportProjection.project(event);
        assertNotNull(projected);
        assertEquals(event.getEventId(), projected.getEventId());
    }

    @Test
    public void project_keepsANonTombstoneWhoseMessageContainsTheAbortText() {
        SentryEvent event = abort("signal", UNHANDLED_RENDERER_ABORT);
        SentryEvent projected = CrashReportProjection.project(event);
        assertNotNull(projected);
        assertEquals(event.getEventId(), projected.getEventId());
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
        exception.setMechanism(mechanism);
        event.setExceptions(Collections.singletonList(exception));
        return event;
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
        exception.setValue("the wording of the crash");
        exception.setModule("libc.so");
        exception.setThreadId(12L);
        exception.setMechanism(mechanism);
        exception.setStacktrace(stack);
        event.setExceptions(Collections.singletonList(exception));

        SentryThread thread = new SentryThread();
        thread.setId(12L);
        thread.setName("main");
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
                breadcrumb("app.lifecycle", "tasks", "created"),
                breadcrumb("device.event"),
                breadcrumb("ui.lifecycle", "chat", "resumed"),
                breadcrumb("http"),
                breadcrumb("navigation", "settings", "foreground")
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
        breadcrumb.setData("screen", screen);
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
                .put("snapshot", true);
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
                        .put("module", "libc.so")
                        .put("thread_id", 12)
                        .put("mechanism", new JSONObject().put("type", "signal").put("handled", false))
                        .put("stacktrace", stack))))
                .put("threads", new JSONObject().put("values", new JSONArray().put(new JSONObject()
                        .put("id", 12)
                        .put("name", "main")
                        .put("state", "RUNNABLE")
                        .put("crashed", true)
                        .put("current", true)
                        .put("daemon", false)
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
                                .put("simulator", false))
                        .put("os", new JSONObject().put("name", "Android").put("version", "14"))
                        .put("app", new JSONObject()
                                .put("app_identifier", "ai.traycer.app.android")
                                .put("app_version", "1.4.0")
                                .put("app_build", "41")))
                .put("breadcrumbs", new JSONArray()
                        .put(breadcrumbJson("app.lifecycle", "default", "tasks", "created"))
                        .put(breadcrumbJson("ui.lifecycle", "default", "chat", "resumed"))
                        .put(breadcrumbJson("navigation", "navigation", "settings", "foreground")));
    }

    private static JSONObject breadcrumbJson(String category, String type, String screen, String state) throws Exception {
        return new JSONObject()
                .put("timestamp", timestamp(BREADCRUMB_TIME))
                .put("type", type)
                .put("category", category)
                .put("level", "info")
                .put("data", new JSONObject().put("screen", screen).put("state", state));
    }

    /** The timestamp string the SDK writes for this instant. */
    private static String timestamp(Date date) throws IOException, JSONException {
        return json(new SentryEvent(date)).getString("timestamp");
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
        assertEquals(canonical(expected), canonical(actual));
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
