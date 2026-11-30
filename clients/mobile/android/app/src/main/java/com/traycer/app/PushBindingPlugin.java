package com.traycer.app;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The web layer's door to PushBindingStore (see src/push-binding.ts), and the
 * lifecycle edges it acts on: onStop hands what must still reach authn to the
 * job scheduler, onResume gives a fresh stay away fresh attempts.
 */
@CapacitorPlugin(name = "PushBinding")
public class PushBindingPlugin extends Plugin {

    private PushBindingStore store() {
        return PushBindingStore.get(getContext());
    }

    @PluginMethod
    public void boot(PluginCall call) {
        String origin = call.getString("origin");
        String platform = call.getString("platform");
        String environment = call.getString("environment");
        if (origin == null || platform == null || environment == null) {
            call.reject("origin, platform and environment are required");
            return;
        }
        try {
            JSObject result = new JSObject();
            result.put("bootId", store().boot(origin, platform, environment));
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void stageCleanup(PluginCall call) {
        String userId = call.getString("userId");
        String familyId = call.getString("familyId");
        String bearer = call.getString("bearer");
        if (userId == null || familyId == null || bearer == null || bearer.isEmpty()) {
            call.reject("userId, familyId and bearer are required");
            return;
        }
        try {
            store().stageCleanup(userId, familyId, bearer);
            call.resolve();
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void transition(PluginCall call) {
        String bootId = call.getString("bootId");
        Double commitSeq = call.getDouble("commitSeq");
        Boolean present = call.getBoolean("present");
        if (bootId == null || commitSeq == null || present == null) {
            call.reject("bootId, commitSeq and present are required");
            return;
        }
        try {
            Long[] applied = store().transition(
                bootId,
                commitSeq.longValue(),
                present,
                call.getString("userId"),
                call.getString("familyId")
            );
            JSObject result = new JSObject();
            result.put("applied", applied != null);
            result.put("incarnation", applied == null || applied[0] == null ? JSONObject.NULL : applied[0]);
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void providerToken(PluginCall call) {
        String token = call.getString("token");
        if (token == null || token.isEmpty()) {
            call.reject("token is required");
            return;
        }
        try {
            JSObject result = new JSObject();
            result.put("generation", store().providerToken(token));
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void mutedSet(PluginCall call) {
        String userId = call.getString("userId");
        if (userId == null) {
            call.reject("userId is required");
            return;
        }
        try {
            JSONArray set = store().mutedSet(userId);
            JSObject result = new JSObject();
            result.put("set", set == null ? JSONObject.NULL : set);
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void importMutedSet(PluginCall call) {
        String userId = call.getString("userId");
        JSONArray set = severities(call.getArray("set"));
        if (userId == null || set == null) {
            call.reject("userId and set are required");
            return;
        }
        try {
            store().importMutedSet(userId, set);
            call.resolve();
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void edit(PluginCall call) {
        Double incarnation = call.getDouble("incarnation");
        JSONArray set = severities(call.getArray("set"));
        if (incarnation == null || set == null) {
            call.reject("incarnation and set are required");
            return;
        }
        try {
            store().edit(incarnation.longValue(), set);
            call.resolve();
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void stampRegister(PluginCall call) {
        Double incarnation = call.getDouble("incarnation");
        Double generation = call.getDouble("generation");
        if (incarnation == null || generation == null) {
            call.reject("incarnation and generation are required");
            return;
        }
        try {
            JSONObject request = store().stampRegister(incarnation.longValue(), generation.longValue());
            JSObject result = new JSObject();
            result.put("request", request == null ? JSONObject.NULL : request);
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void pendingRemove(PluginCall call) {
        try {
            JSONObject request = store().pendingRemove();
            JSObject result = new JSObject();
            result.put("request", request == null ? JSONObject.NULL : request);
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void ack(PluginCall call) {
        String requestId = call.getString("requestId");
        Double status = call.getDouble("status");
        if (requestId == null || status == null) {
            call.reject("requestId and status are required");
            return;
        }
        try {
            Object[] acked = store().ack(requestId, status.intValue(), PushBindingStore.Answer.of(call.getObject("answer", null)));
            JSObject result = new JSObject();
            result.put("reopen", acked[0]);
            result.put("incarnation", acked[1] == null ? JSONObject.NULL : acked[1]);
            call.resolve(result);
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        store().appStopped();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        store().appResumed();
    }

    /** The set as strings only, or null when it holds anything else. */
    private static JSONArray severities(JSArray array) {
        if (array == null) return null;
        JSONArray result = new JSONArray();
        for (int i = 0; i < array.length(); i++) {
            Object value;
            try {
                value = array.get(i);
            } catch (JSONException error) {
                return null;
            }
            if (!(value instanceof String)) return null;
            result.put(value);
        }
        return result;
    }
}
