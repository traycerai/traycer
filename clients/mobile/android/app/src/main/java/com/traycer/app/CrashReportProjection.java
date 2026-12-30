package com.traycer.app;

import io.sentry.Breadcrumb;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.protocol.App;
import io.sentry.protocol.Browser;
import io.sentry.protocol.DebugImage;
import io.sentry.protocol.DebugMeta;
import io.sentry.protocol.Device;
import io.sentry.protocol.Mechanism;
import io.sentry.protocol.Message;
import io.sentry.protocol.OperatingSystem;
import io.sentry.protocol.SdkVersion;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryStackFrame;
import io.sentry.protocol.SentryStackTrace;
import io.sentry.protocol.SentryThread;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * What a native report may carry, rebuilt from an allow-list: anything not
 * named here is left behind, so a field a newer SDK adds never leaves the
 * phone by default. Where it failed (types, frames, named threads, the images
 * they ran in) and an exception's own wording, with any email address in a
 * thread name or the wording masked.
 * Any message but the app's own fixed text, the person, the account, the
 * installation id and the device's own details stay behind. The contexts kept
 * are the ones the page reports (`src/sentry.ts`), plus the device's memory,
 * and the trail keeps each trim level Android gave the app, with its time.
 * What the page forwards (`CrashContextPlugin`) is kept by its shape: the
 * `screen` tag as one fixed word, the screen's counts as numbers, and the
 * page's trail entries whole, as the page's own projection already cut them.
 */
final class CrashReportProjection {
    private static final List<String> KEPT_TAGS = Arrays.asList(
        NativeCrashReporting.TAG_COMMIT,
        WebContentProcessGone.TAG_WEBVIEW,
        WebContentProcessGone.TAG_RENDER_PROCESS,
        WebContentProcessGone.TAG_APP_STATE
    );
    // The categories of the page's own trail
    // (`clients/shared/crash-reports/report-egress.ts`).
    private static final List<String> PAGE_BREADCRUMB_CATEGORIES = Arrays.asList(
        "console", "fetch", "xhr", "navigation", "ui.click", "ui.input", "sentry.event"
    );
    static final String TAG_SCREEN = "screen";
    static final String CONTEXT_SCREEN_DETAILS = "screen_details";
    private static final String SCREEN_CANVAS = "canvas";
    // One word of the app's fixed lists: a screen kind, a count's name.
    private static final Pattern FIXED_WORD = Pattern.compile("[a-z][a-z_]{0,39}");
    // The fingerprints the SDK gives an ANR, by whether only system frames were
    // found and whether the app was in the background.
    private static final List<List<String>> KEPT_FINGERPRINTS = Arrays.asList(
        Arrays.asList("{{ default }}", "foreground-anr"),
        Arrays.asList("{{ default }}", "background-anr"),
        Arrays.asList("system-frames-only-anr", "foreground-anr"),
        Arrays.asList("system-frames-only-anr", "background-anr")
    );
    private static final List<String> KEPT_BREADCRUMB_CATEGORIES = Arrays.asList("app.lifecycle", "ui.lifecycle", "navigation");
    // The states the SDK records for an activity and for the app.
    private static final List<String> LIFECYCLE_STATES = Arrays.asList(
        "created", "started", "resumed", "paused", "stopped", "saveInstanceState", "destroyed", "foreground", "background"
    );
    // An activity's class name: anything else in `screen` could be data.
    private static final Pattern CLASS_NAME = Pattern.compile("[A-Za-z_$][A-Za-z0-9_$]*(\\.[A-Za-z_$][A-Za-z0-9_$]*)*");
    private static final String CATEGORY_MEMORY_PRESSURE = "memory.pressure";
    private static final String MEMORY_PRESSURE_LEVEL = "level";

    private CrashReportProjection() {}

    static SentryEvent project(SentryEvent event) {
        SentryEvent projected = new SentryEvent(event.getTimestamp());
        projected.setEventId(event.getEventId());
        projected.setLevel(event.getLevel());
        projected.setPlatform(event.getPlatform());
        projected.setRelease(event.getRelease());
        projected.setEnvironment(event.getEnvironment());
        List<String> fingerprints = event.getFingerprints();
        if (KEPT_FINGERPRINTS.contains(fingerprints) || WebContentProcessGone.isReportFingerprint(fingerprints)) projected.setFingerprints(fingerprints);
        SdkVersion sdk = event.getSdk();
        if (sdk != null) projected.setSdk(new SdkVersion(sdk.getName(), sdk.getVersion()));

        Message message = event.getMessage();
        if (message != null && WebContentProcessGone.isReportMessage(message.getFormatted())) {
            Message kept = new Message();
            kept.setFormatted(message.getFormatted());
            projected.setMessage(kept);
        }

        if (event.getExceptions() != null) {
            List<SentryException> exceptions = new ArrayList<>();
            for (SentryException exception : event.getExceptions()) exceptions.add(exception(exception));
            projected.setExceptions(exceptions);
        }
        if (event.getThreads() != null) {
            List<SentryThread> threads = new ArrayList<>();
            for (SentryThread thread : event.getThreads()) threads.add(thread(thread));
            projected.setThreads(threads);
        }
        if (event.getDebugMeta() != null && event.getDebugMeta().getImages() != null) {
            List<DebugImage> images = new ArrayList<>();
            for (DebugImage image : event.getDebugMeta().getImages()) images.add(image(image));
            DebugMeta debugMeta = new DebugMeta();
            debugMeta.setImages(images);
            projected.setDebugMeta(debugMeta);
        }

        if (event.getTags() != null) {
            for (String key : KEPT_TAGS) {
                String value = event.getTag(key);
                if (value != null) projected.setTag(key, value);
            }
            String screen = event.getTag(TAG_SCREEN);
            if (screen != null && FIXED_WORD.matcher(screen).matches()) projected.setTag(TAG_SCREEN, screen);
        }

        Device device = event.getContexts().getDevice();
        if (device != null) {
            Device kept = new Device();
            kept.setModel(device.getModel());
            kept.setManufacturer(device.getManufacturer());
            kept.setSimulator(device.isSimulator());
            kept.setMemorySize(device.getMemorySize());
            kept.setFreeMemory(device.getFreeMemory());
            kept.setLowMemory(device.isLowMemory());
            projected.getContexts().setDevice(kept);
        }
        OperatingSystem os = event.getContexts().getOperatingSystem();
        if (os != null) {
            OperatingSystem kept = new OperatingSystem();
            kept.setName(os.getName());
            kept.setVersion(os.getVersion());
            projected.getContexts().setOperatingSystem(kept);
        }
        App app = event.getContexts().getApp();
        if (app != null) {
            App kept = new App();
            kept.setAppIdentifier(app.getAppIdentifier());
            kept.setAppVersion(app.getAppVersion());
            kept.setAppBuild(app.getAppBuild());
            projected.getContexts().setApp(kept);
        }
        // Set by the bridge as a plain map, read back from a persisted scope as
        // the SDK's own type.
        Object browser = event.getContexts().get(Browser.TYPE);
        if (browser instanceof Browser || browser instanceof Map) {
            Browser kept = new Browser();
            kept.setName(browser instanceof Browser ? ((Browser) browser).getName() : textOf(((Map<?, ?>) browser).get("name")));
            kept.setVersion(browser instanceof Browser ? ((Browser) browser).getVersion() : textOf(((Map<?, ?>) browser).get("version")));
            projected.getContexts().setBrowser(kept);
        }
        // The counts are a canvas's. The scope saved on disk keeps tags and
        // contexts in separate files, written apart, so a report filled in from
        // it can pair another screen with a canvas's counts.
        Object screenDetails = event.getContexts().get(CONTEXT_SCREEN_DETAILS);
        if (SCREEN_CANVAS.equals(projected.getTag(TAG_SCREEN)) && screenDetails instanceof Map) {
            Map<String, Object> counts = new HashMap<>();
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) screenDetails).entrySet()) {
                boolean isCount = entry.getValue() instanceof Number || entry.getValue() instanceof Boolean;
                if (isCount && entry.getKey() instanceof String && FIXED_WORD.matcher((String) entry.getKey()).matches()) {
                    counts.put((String) entry.getKey(), entry.getValue());
                }
            }
            if (!counts.isEmpty()) projected.getContexts().put(CONTEXT_SCREEN_DETAILS, counts);
        }

        if (event.getBreadcrumbs() != null) {
            List<Breadcrumb> breadcrumbs = new ArrayList<>();
            for (Breadcrumb breadcrumb : event.getBreadcrumbs()) {
                if (isLifecycle(breadcrumb)) breadcrumbs.add(breadcrumb(breadcrumb));
                else if (isMemoryPressure(breadcrumb)) breadcrumbs.add(memoryPressure(breadcrumb.getTimestamp(), (Integer) breadcrumb.getData(MEMORY_PRESSURE_LEVEL)));
                else if (isFromPage(breadcrumb)) breadcrumbs.add(pageBreadcrumb(breadcrumb));
            }
            projected.setBreadcrumbs(breadcrumbs);
        }
        return projected;
    }

    private static SentryException exception(SentryException source) {
        SentryException kept = new SentryException();
        kept.setType(source.getType());
        kept.setValue(EmailMask.mask(source.getValue()));
        kept.setModule(source.getModule());
        kept.setThreadId(source.getThreadId());
        if (source.getMechanism() != null) {
            Mechanism mechanism = new Mechanism();
            mechanism.setType(source.getMechanism().getType());
            mechanism.setHandled(source.getMechanism().isHandled());
            kept.setMechanism(mechanism);
        }
        if (source.getStacktrace() != null) kept.setStacktrace(stacktrace(source.getStacktrace()));
        return kept;
    }

    private static SentryThread thread(SentryThread source) {
        SentryThread kept = new SentryThread();
        kept.setId(source.getId());
        kept.setName(EmailMask.mask(source.getName()));
        kept.setCrashed(source.isCrashed());
        kept.setCurrent(source.isCurrent());
        kept.setMain(source.isMain());
        if (source.getStacktrace() != null) kept.setStacktrace(stacktrace(source.getStacktrace()));
        return kept;
    }

    private static SentryStackTrace stacktrace(SentryStackTrace source) {
        SentryStackTrace kept = new SentryStackTrace();
        // Marks an ANR's stacks as a snapshot of a live thread, not a crash.
        kept.setSnapshot(source.getSnapshot());
        // A tombstone's addresses are already adjusted; without the flag the
        // server would adjust them again and symbolicate the wrong line.
        kept.setInstructionAddressAdjustment(source.getInstructionAddressAdjustment());
        if (source.getFrames() != null) {
            List<SentryStackFrame> frames = new ArrayList<>();
            for (SentryStackFrame frame : source.getFrames()) frames.add(frame(frame));
            kept.setFrames(frames);
        }
        return kept;
    }

    private static SentryStackFrame frame(SentryStackFrame source) {
        SentryStackFrame kept = new SentryStackFrame();
        kept.setFilename(source.getFilename());
        kept.setFunction(source.getFunction());
        kept.setModule(source.getModule());
        kept.setLineno(source.getLineno());
        kept.setColno(source.getColno());
        kept.setInApp(source.isInApp());
        kept.setNative(source.isNative());
        kept.setPlatform(source.getPlatform());
        kept.setPackage(fileName(source.getPackage()));
        kept.setInstructionAddr(source.getInstructionAddr());
        kept.setImageAddr(source.getImageAddr());
        kept.setSymbolAddr(source.getSymbolAddr());
        kept.setAddrMode(source.getAddrMode());
        return kept;
    }

    private static DebugImage image(DebugImage source) {
        DebugImage kept = new DebugImage();
        kept.setType(source.getType());
        kept.setUuid(source.getUuid());
        kept.setDebugId(source.getDebugId());
        kept.setCodeId(source.getCodeId());
        kept.setCodeFile(fileName(source.getCodeFile()));
        kept.setDebugFile(fileName(source.getDebugFile()));
        kept.setImageAddr(source.getImageAddr());
        kept.setImageSize(source.getImageSize());
        kept.setArch(source.getArch());
        return kept;
    }

    /**
     * An app or screen lifecycle entry as the SDK writes it: a state from its
     * fixed list and, for a screen, the activity's class name.
     */
    private static boolean isLifecycle(Breadcrumb breadcrumb) {
        if (!KEPT_BREADCRUMB_CATEGORIES.contains(breadcrumb.getCategory())) return false;
        if (!LIFECYCLE_STATES.contains(breadcrumb.getData("state"))) return false;
        Object screen = breadcrumb.getData("screen");
        return screen == null || (screen instanceof String && CLASS_NAME.matcher((String) screen).matches());
    }

    /**
     * The app's memory pressure entry, with a trim level: a whole number, as
     * Android gives it and as the SDK reads it back from disk.
     */
    private static boolean isMemoryPressure(Breadcrumb breadcrumb) {
        return CATEGORY_MEMORY_PRESSURE.equals(breadcrumb.getCategory())
            && breadcrumb.getData(MEMORY_PRESSURE_LEVEL) instanceof Integer;
    }

    /**
     * A trim level Android gave the app (`NativeCrashReporting.recordMemoryPressure`)
     * and its time, and nothing else: built here both when it is recorded and
     * when it leaves.
     */
    static Breadcrumb memoryPressure(Date timestamp, int trimLevel) {
        Breadcrumb breadcrumb = new Breadcrumb(timestamp);
        breadcrumb.setType("system");
        breadcrumb.setCategory(CATEGORY_MEMORY_PRESSURE);
        breadcrumb.setLevel(SentryLevel.INFO);
        breadcrumb.setData(MEMORY_PRESSURE_LEVEL, trimLevel);
        return breadcrumb;
    }

    /** An entry of the page's trail, forwarded by `CrashContextPlugin`. */
    private static boolean isFromPage(Breadcrumb breadcrumb) {
        return CrashContextPlugin.PAGE_ORIGIN.equals(breadcrumb.getOrigin())
            && PAGE_BREADCRUMB_CATEGORIES.contains(breadcrumb.getCategory());
    }

    /** Whole: the page's projection already cut it to what may leave. */
    private static Breadcrumb pageBreadcrumb(Breadcrumb source) {
        Breadcrumb kept = new Breadcrumb(source.getTimestamp());
        kept.setType(source.getType());
        kept.setCategory(source.getCategory());
        kept.setLevel(source.getLevel());
        kept.setMessage(source.getMessage());
        for (Map.Entry<String, Object> entry : source.getData().entrySet()) kept.setData(entry.getKey(), entry.getValue());
        return kept;
    }

    private static String textOf(Object value) {
        return value instanceof String ? (String) value : null;
    }

    private static Breadcrumb breadcrumb(Breadcrumb source) {
        Breadcrumb kept = new Breadcrumb(source.getTimestamp());
        kept.setType(source.getType());
        kept.setCategory(source.getCategory());
        kept.setLevel(source.getLevel());
        kept.setData("state", source.getData("state"));
        Object screen = source.getData("screen");
        if (screen != null) kept.setData("screen", screen);
        return kept;
    }

    /**
     * A path cut to its last segment: an app's install folder is random per
     * install. `TrichromeLibrary.apk!libmonochrome_64.so` keeps the part after
     * the APK, which names the library.
     */
    private static String fileName(String path) {
        if (path == null) return null;
        return path.substring(path.lastIndexOf('/') + 1);
    }
}
