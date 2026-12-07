package com.traycer.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import io.sentry.Breadcrumb;
import io.sentry.Sentry;
import io.sentry.SentryLevel;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The page's report context, set on the native SDK's scope
 * (`src/native-crash-context.ts`), so a crash, an ANR or a lost web view
 * process reported from here says what the page was showing. Modelled on
 * `@sentry/capacitor`'s Android plugin, with four differences: contexts are
 * real contexts (that package's `setExtra` fallback predates
 * sentry-android 8), a trail entry keeps the time the page recorded it and
 * its data keeps its types (the package stamps it when the bridge call runs
 * and reads each value as text, which drops a status code), and each entry is
 * marked with {@link #PAGE_ORIGIN} so the projection keeps it by its shape.
 *
 * Only the main process registers it: `:hostpage` runs no page of ours.
 * Nothing is checked here; what leaves is decided by
 * {@link CrashReportProjection}, as for everything else.
 */
@CapacitorPlugin(name = "TraycerCrashContext")
public class CrashContextPlugin extends Plugin {
    static final String PAGE_ORIGIN = "page";

    @PluginMethod
    public void setTag(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("A tag needs a key");
            return;
        }
        String value = call.getString("value");
        Sentry.configureScope(scope -> {
            if (value == null) scope.removeTag(key);
            else scope.setTag(key, value);
        });
        call.resolve();
    }

    @PluginMethod
    public void setContext(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("A context needs a key");
            return;
        }
        JSObject value = call.getObject("value");
        // A null value unsets it. Not `removeContexts`: that skips the scope's
        // observers, so the copy kept on disk for the next start's ANR and
        // native crash reports would still carry the context the page removed.
        Sentry.configureScope(scope -> scope.setContexts(key, value == null ? null : (Object) mapOf(value)));
        call.resolve();
    }

    @PluginMethod
    public void addBreadcrumb(PluginCall call) {
        // When the page recorded it, in epoch seconds; the bridge call can run later.
        Double recordedAt = call.getDouble("timestamp");
        Breadcrumb breadcrumb = recordedAt == null ? new Breadcrumb() : new Breadcrumb(new Date(Math.round(recordedAt * 1000)));
        breadcrumb.setOrigin(PAGE_ORIGIN);
        breadcrumb.setType(call.getString("type"));
        breadcrumb.setCategory(call.getString("category"));
        breadcrumb.setMessage(call.getString("message"));
        breadcrumb.setLevel(levelOf(call.getString("level")));
        JSObject data = call.getObject("data");
        if (data != null) {
            for (Map.Entry<String, Object> entry : mapOf(data).entrySet()) breadcrumb.setData(entry.getKey(), entry.getValue());
        }
        Sentry.addBreadcrumb(breadcrumb);
        call.resolve();
    }

    @PluginMethod
    public void clearBreadcrumbs(PluginCall call) {
        Sentry.configureScope(scope -> scope.clearBreadcrumbs());
        call.resolve();
    }

    private static SentryLevel levelOf(String level) {
        if (level == null) return null;
        switch (level) {
            case "fatal": return SentryLevel.FATAL;
            case "error": return SentryLevel.ERROR;
            case "warning": return SentryLevel.WARNING;
            case "info": return SentryLevel.INFO;
            case "debug": return SentryLevel.DEBUG;
            default: return null;
        }
    }

    /** JSON as plain Java values; a JSON `null` member is left out. */
    private static Map<String, Object> mapOf(JSONObject json) {
        Map<String, Object> map = new HashMap<>();
        Iterator<String> keys = json.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            Object value = valueOf(json.opt(key));
            if (value != null) map.put(key, value);
        }
        return map;
    }

    private static Object valueOf(Object json) {
        if (json == null || json == JSONObject.NULL) return null;
        if (json instanceof JSONObject) return mapOf((JSONObject) json);
        if (json instanceof JSONArray) {
            JSONArray array = (JSONArray) json;
            List<Object> list = new ArrayList<>();
            for (int i = 0; i < array.length(); i++) {
                Object item = valueOf(array.opt(i));
                if (item != null) list.add(item);
            }
            return list;
        }
        return json;
    }
}
