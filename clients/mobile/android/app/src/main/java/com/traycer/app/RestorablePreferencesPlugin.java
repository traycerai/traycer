package com.traycer.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/**
 * The page's side of RestorablePreferences (src/restorable-preferences.ts).
 * The native file holds the appearance mode the person last chose: the page
 * applies it at each start (a restore's included) and writes every change
 * back here.
 */
@CapacitorPlugin(name = "RestorablePreferences")
public class RestorablePreferencesPlugin extends Plugin {

    /** `appearanceMode`: a listed value, or null when none is stored. */
    @PluginMethod
    public void read(PluginCall call) {
        String mode;
        try {
            mode = RestorablePreferences.appearanceMode(getContext());
        } catch (java.io.IOException | org.xmlpull.v1.XmlPullParserException error) {
            call.reject("appearance settings unavailable", error);
            return;
        }
        JSObject result = new JSObject();
        result.put("appearanceMode", mode == null ? JSONObject.NULL : mode);
        call.resolve(result);
    }

    @PluginMethod
    public void setAppearanceMode(PluginCall call) {
        String mode = call.getString("appearanceMode");
        if (!RestorablePreferences.isAppearanceMode(mode)) {
            call.reject("appearanceMode must be system, light or dark");
            return;
        }
        if (!RestorablePreferences.setAppearanceMode(getContext(), mode)) {
            call.reject("appearanceMode was not saved");
            return;
        }
        call.resolve();
    }
}
