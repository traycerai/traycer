package com.traycer.app;

import android.content.Context;
import android.util.Xml;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.Map;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;

/** Reads legacy credential bytes without causing the platform to cache a failed read. */
final class CheckedSecurePreferences {
    private static final int MAX_BYTES = 1024 * 1024;

    private CheckedSecurePreferences() {}

    static Map<String, Object> read(Context context) throws IOException, XmlPullParserException {
        File primary = new File(new File(context.getDataDir(), "shared_prefs"), "cap_sec.xml");
        File backup = new File(primary.getPath() + ".bak");
        boolean hasBackup = !Files.notExists(backup.toPath());
        File source = hasBackup ? backup : primary;
        if (Files.notExists(source.toPath())) return new HashMap<>();
        if (Files.size(source.toPath()) > MAX_BYTES) throw new IOException("credential store too large");
        byte[] bytes = Files.readAllBytes(source.toPath());
        if (bytes.length > MAX_BYTES) throw new IOException("credential store too large");
        XmlPullParser parser = Xml.newPullParser();
        parser.setInput(new ByteArrayInputStream(bytes), "utf-8");
        Map<String, Object> disk = new HashMap<>();
        boolean root = false;
        boolean closed = false;
        int event;
        while ((event = parser.nextToken()) != XmlPullParser.END_DOCUMENT) {
            if (event == XmlPullParser.DOCDECL || event == XmlPullParser.ENTITY_REF) throw new XmlPullParserException("invalid credential store");
            if (event == XmlPullParser.START_TAG) {
                if (parser.getDepth() == 1 && !root && "map".equals(parser.getName()) && parser.getNamespace().isEmpty()) {
                    root = true;
                } else if (parser.getDepth() == 2 && root && !closed && parser.getNamespace().isEmpty()) {
                    String name = parser.getAttributeValue(null, "name");
                    if (name == null || disk.containsKey(name)) throw new XmlPullParserException("invalid credential store");
                    if ("string".equals(parser.getName())) disk.put(name, parser.nextText());
                    else if ("boolean".equals(parser.getName())) {
                        String value = parser.getAttributeValue(null, "value");
                        if (!"true".equals(value) && !"false".equals(value)) throw new XmlPullParserException("invalid credential store");
                        disk.put(name, Boolean.valueOf(value));
                    } else throw new XmlPullParserException("invalid credential store");
                } else throw new XmlPullParserException("invalid credential store");
            } else if (event == XmlPullParser.END_TAG && parser.getDepth() == 1) {
                closed = true;
            }
        }
        if (!root || !closed) throw new XmlPullParserException("invalid credential store");
        // The unchanged upstream plugin opens the primary file. Complete the
        // platform's backup recovery only after a checked read, and sync it.
        if (hasBackup) Files.move(backup.toPath(), primary.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        DurableAppFiles.syncParent(primary);
        return disk;
    }
}
