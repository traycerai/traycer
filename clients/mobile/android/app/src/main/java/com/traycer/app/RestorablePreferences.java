package com.traycer.app;

import android.content.Context;
import android.util.Xml;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.List;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;

/**
 * The one file a backup or device transfer carries (res/xml/backup_rules.xml
 * and data_extraction_rules.xml name it and nothing else). It holds at most
 * the appearance mode: the GUI's `theme` setting, System, Light or Dark.
 *
 * Every read and write admits only that key with one of those values. A write
 * replaces the whole file, and {@link #sanitize(Context)} drops anything else a restored
 * file brings, so the file can never carry more than the one choice into this
 * app or into the next backup. Its contents say nothing about whether this
 * installation may keep a sign-in: that is {@link InstallationContinuity}'s alone.
 */
final class RestorablePreferences {

    /** The preferences file's name; the backup rules name it with its `.xml`. */
    static final String FILE = "restorable_preferences";
    static final String APPEARANCE_MODE = "appearanceMode";
    enum Result { CLEAN, MALFORMED, UNAVAILABLE }
    private static final int MAX_BYTES = 64 * 1024;
    private static final List<String> APPEARANCE_MODES = Arrays.asList("system", "light", "dark");

    private RestorablePreferences() {}

    static boolean isAppearanceMode(Object value) {
        return value instanceof String && APPEARANCE_MODES.contains(value);
    }

    static String appearanceMode(Context context) throws IOException, XmlPullParserException {
        return readMode(preferenceFile(context));
    }

    static boolean setAppearanceMode(Context context, String mode) {
        if (!isAppearanceMode(mode)) return false;
        try {
            readMode(preferenceFile(context));
            return writeMode(context, mode);
        } catch (IOException | XmlPullParserException error) {
            return false;
        }
    }

    private static File preferenceFile(Context context) {
        return new File(new File(context.getDataDir(), "shared_prefs"), FILE + ".xml");
    }

    /** Reads from the durable file, not the framework's possibly empty error cache. */
    private static String readMode(File file) throws IOException, XmlPullParserException {
        File backup = new File(file.getPath() + ".bak");
        File source = Files.notExists(backup.toPath()) ? file : backup;
        if (Files.notExists(source.toPath())) return null;
        if (Files.size(source.toPath()) > MAX_BYTES) throw new XmlPullParserException("appearance file too large");
        byte[] bytes = Files.readAllBytes(source.toPath());
        if (bytes.length > MAX_BYTES) throw new XmlPullParserException("appearance file too large");
        XmlPullParser parser = Xml.newPullParser();
        parser.setInput(new ByteArrayInputStream(bytes), "utf-8");
        String mode = null;
        boolean root = false;
        boolean closed = false;
        int event;
        while ((event = parser.nextToken()) != XmlPullParser.END_DOCUMENT) {
            if (event == XmlPullParser.DOCDECL || event == XmlPullParser.ENTITY_REF) throw new XmlPullParserException("invalid preferences");
            if (event == XmlPullParser.START_TAG) {
                if (parser.getDepth() == 1 && !root && "map".equals(parser.getName()) && parser.getNamespace().isEmpty()) {
                    root = true;
                } else if (parser.getDepth() == 2 && root && !closed && parser.getNamespace().isEmpty()) {
                    if ("string".equals(parser.getName()) && APPEARANCE_MODE.equals(parser.getAttributeValue(null, "name"))) {
                        String value = parser.nextText();
                        if (isAppearanceMode(value)) mode = value;
                    } else {
                        int depth = parser.getDepth();
                        while (true) {
                            int nested = parser.nextToken();
                            if (nested == XmlPullParser.END_DOCUMENT || nested == XmlPullParser.DOCDECL || nested == XmlPullParser.ENTITY_REF)
                                throw new XmlPullParserException("invalid preferences");
                            if (nested == XmlPullParser.END_TAG && parser.getDepth() == depth) break;
                        }
                    }
                } else throw new XmlPullParserException("invalid preferences");
            } else if (event == XmlPullParser.END_TAG && parser.getDepth() == 1) {
                closed = true;
            }
        }
        if (!root || !closed) throw new XmlPullParserException("invalid preferences");
        return mode;
    }

    private static boolean writeMode(Context context, String mode) throws IOException {
        File file = preferenceFile(context);
        Files.createDirectories(file.toPath().getParent());
        String xml = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>" +
            (mode == null ? "" : "<string name=\"appearanceMode\">" + mode + "</string>") + "</map>\n";
        new PushBindingAndroid.FileDisk(file).write(xml.getBytes(StandardCharsets.UTF_8));
        Files.deleteIfExists(new File(file.getPath() + ".bak").toPath());
        DurableAppFiles.syncParent(file);
        String written;
        try {
            written = readMode(file);
        } catch (XmlPullParserException error) {
            throw new IOException("appearance settings not saved", error);
        }
        return java.util.Objects.equals(mode, written);
    }

    /** Replaces the allowlisted file only after a successful durable read. */
    static Result sanitize(Context context) {
        try {
            return writeMode(context, appearanceMode(context)) ? Result.CLEAN : Result.UNAVAILABLE;
        } catch (XmlPullParserException error) {
            return Result.MALFORMED;
        } catch (IOException error) {
            return Result.UNAVAILABLE;
        }
    }

    static boolean discardMalformed(Context context) {
        File file = preferenceFile(context);
        try {
            readMode(file);
            return false;
        } catch (XmlPullParserException malformed) {
            return DurableAppFiles.erase(file);
        } catch (IOException unavailable) {
            return false;
        }
    }
}
