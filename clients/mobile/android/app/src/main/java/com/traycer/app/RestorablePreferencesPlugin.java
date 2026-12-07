package com.traycer.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParserException;

/**
 * The page's side of RestorablePreferences (src/restorable-preferences.ts).
 * The native file holds the appearance mode the person last chose: the page
 * applies it at each start (a restore's included) and writes every change
 * back here.
 */
@CapacitorPlugin(name = "RestorablePreferences")
public class RestorablePreferencesPlugin extends Plugin {
    // Shared across bridge recreation so an older write cannot overtake a new one.
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean destroyed;

    private synchronized void submit(PluginCall call, Runnable operation) {
        if (destroyed) {
            call.reject("appearance settings unavailable");
            return;
        }
        worker.execute(operation);
    }

    @Override
    protected synchronized void handleOnDestroy() {
        destroyed = true;
    }

    /** `appearanceMode`: a listed value, or null when none is stored. */
    @PluginMethod
    public void read(PluginCall call) {
        submit(call, () -> {
            try {
                String mode = RestorablePreferences.appearanceMode(getContext());
                JSObject result = new JSObject();
                result.put("appearanceMode", mode == null ? JSONObject.NULL : mode);
                call.resolve(result);
            } catch (IOException | XmlPullParserException | RuntimeException error) {
                call.reject("appearance settings unavailable", error);
            }
        });
    }

    @PluginMethod
    public void setAppearanceMode(PluginCall call) {
        String mode = call.getString("appearanceMode");
        if (!RestorablePreferences.isAppearanceMode(mode)) {
            call.reject("appearanceMode must be system, light or dark");
            return;
        }
        submit(call, () -> {
            try {
                if (!RestorablePreferences.setAppearanceMode(getContext(), mode)) {
                    call.reject("appearanceMode was not saved");
                    return;
                }
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("appearanceMode was not saved", error);
            }
        });
    }
}
