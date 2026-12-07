package com.traycer.app;

import io.sentry.Breadcrumb;
import io.sentry.SentryEvent;
import io.sentry.protocol.App;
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
import java.util.List;
import java.util.regex.Pattern;

/**
 * What a native report may carry, rebuilt from an allow-list: anything not
 * named here is left behind, so a field a newer SDK adds never leaves the
 * phone by default. Where it failed (types, frames, named threads, the images
 * they ran in) and an exception's own wording, with any email address in a
 * thread name or the wording masked.
 * Any message but the app's own fixed text, the person, the account, the
 * installation id and the device's own details stay behind. The contexts kept
 * are the ones the page reports (`src/sentry.ts`), plus the device's memory.
 */
final class CrashReportProjection {
    private static final List<String> KEPT_TAGS = Arrays.asList(
        NativeCrashReporting.TAG_COMMIT,
        WebContentProcessGone.TAG_WEBVIEW,
        WebContentProcessGone.TAG_RENDER_PROCESS
    );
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
    // An email address in any script, as the iPhone masks it: letters, marks
    // and digits of any alphabet, the full-width at sign and the full-width
    // and ideographic stops some scripts use between domain labels.
    private static final Pattern EMAIL = Pattern.compile(
        "[\\p{L}\\p{M}\\p{N}._%+!#$&'*/=?^`{|}~-]+[@\\uFF20][\\p{L}\\p{M}\\p{N}-]+"
            + "(?:[.\\uFF0E\\u3002\\uFF61][\\p{L}\\p{M}\\p{N}-]+)*[.\\uFF0E\\u3002\\uFF61][\\p{L}\\p{M}\\p{N}-]{2,}"
    );

    private CrashReportProjection() {}

    static SentryEvent project(SentryEvent event) {
        SentryEvent projected = new SentryEvent(event.getTimestamp());
        projected.setEventId(event.getEventId());
        projected.setLevel(event.getLevel());
        projected.setPlatform(event.getPlatform());
        projected.setRelease(event.getRelease());
        projected.setEnvironment(event.getEnvironment());
        if (KEPT_FINGERPRINTS.contains(event.getFingerprints())) projected.setFingerprints(event.getFingerprints());
        SdkVersion sdk = event.getSdk();
        if (sdk != null) projected.setSdk(new SdkVersion(sdk.getName(), sdk.getVersion()));

        Message message = event.getMessage();
        if (message != null && WebContentProcessGone.MESSAGE.equals(message.getFormatted())) {
            Message kept = new Message();
            kept.setFormatted(WebContentProcessGone.MESSAGE);
            projected.setMessage(kept);
            projected.setFingerprints(WebContentProcessGone.FINGERPRINT);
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

        if (event.getBreadcrumbs() != null) {
            List<Breadcrumb> breadcrumbs = new ArrayList<>();
            for (Breadcrumb breadcrumb : event.getBreadcrumbs()) {
                if (isLifecycle(breadcrumb)) breadcrumbs.add(breadcrumb(breadcrumb));
            }
            projected.setBreadcrumbs(breadcrumbs);
        }
        return projected;
    }

    private static SentryException exception(SentryException source) {
        SentryException kept = new SentryException();
        kept.setType(source.getType());
        kept.setValue(maskEmails(source.getValue()));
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
        kept.setName(maskEmails(source.getName()));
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

    private static String maskEmails(String text) {
        return text == null ? null : EMAIL.matcher(text).replaceAll("<email>");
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
