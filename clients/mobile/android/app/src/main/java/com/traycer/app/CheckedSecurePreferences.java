package com.traycer.app;

import android.content.Context;
import android.util.Xml;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;
import org.xmlpull.v1.XmlSerializer;

/** Reads and atomically replaces the legacy secure-storage XML without a cached map. */
final class CheckedSecurePreferences {
    private static final int MAX_BYTES = 1024 * 1024;

    private CheckedSecurePreferences() {}

    private static File primary(Context context) {
        return new File(new File(context.getDataDir(), "shared_prefs"), "cap_sec.xml");
    }

    static Map<String, Object> read(Context context) throws IOException, XmlPullParserException {
        File primary = primary(context);
        File backup = new File(primary.getPath() + ".bak");
        File source = Files.notExists(backup.toPath()) ? primary : backup;
        if (Files.notExists(source.toPath())) return new HashMap<>();
        if (Files.size(source.toPath()) > MAX_BYTES) throw new XmlPullParserException("credential store too large");
        byte[] bytes = Files.readAllBytes(source.toPath());
        if (bytes.length > MAX_BYTES) throw new XmlPullParserException("credential store too large");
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
        return disk;
    }

    static boolean discardMalformed(Context context) {
        try {
            read(context);
            return false;
        } catch (XmlPullParserException malformed) {
            return DurableAppFiles.erase(primary(context));
        } catch (IOException unavailable) {
            return false;
        }
    }

    static void write(Context context, Map<String, Object> values) throws IOException, XmlPullParserException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        XmlSerializer serializer = Xml.newSerializer();
        serializer.setOutput(bytes, "utf-8");
        serializer.startDocument("utf-8", true);
        serializer.startTag(null, "map");
        for (Map.Entry<String, Object> entry : values.entrySet()) {
            Object value = entry.getValue();
            if (value instanceof String) {
                serializer.startTag(null, "string");
                serializer.attribute(null, "name", entry.getKey());
                serializer.text((String) value);
                serializer.endTag(null, "string");
            } else if (value instanceof Boolean) {
                serializer.startTag(null, "boolean");
                serializer.attribute(null, "name", entry.getKey());
                serializer.attribute(null, "value", value.toString());
                serializer.endTag(null, "boolean");
            } else throw new IOException("invalid credential store value");
        }
        serializer.endTag(null, "map");
        serializer.endDocument();
        if (bytes.size() > MAX_BYTES) throw new IOException("credential store too large");
        File primary = primary(context);
        Files.createDirectories(primary.toPath().getParent());
        new PushBindingAndroid.FileDisk(primary).write(bytes.toByteArray());
        Files.deleteIfExists(new File(primary.getPath() + ".bak").toPath());
        DurableAppFiles.syncParent(primary);
        if (!read(context).equals(values)) throw new IOException("credential store not saved");
    }
}
