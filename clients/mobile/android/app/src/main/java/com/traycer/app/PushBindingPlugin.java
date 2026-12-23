package com.traycer.app;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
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

    private final ExecutorService registrations = Executors.newSingleThreadExecutor();

    private final Runnable registrationRequired = () -> bridge.execute(() ->
        notifyListeners("registrationRequired", new JSObject(), true));

    @Override
    public void load() {
        store().setRegistrationRequired(registrationRequired);
    }

    @Override
    protected void handleOnDestroy() {
        store().clearRegistrationRequired(registrationRequired);
        // Already accepted calls must finish recording their native answers.
        registrations.shutdown();
        super.handleOnDestroy();
    }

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
            result.put("mode", store().mode());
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
        String userId = call.getString("userId");
        JSONArray set = severities(call.getArray("set"));
        if (incarnation == null || userId == null || set == null) {
            call.reject("incarnation, userId and set are required");
            return;
        }
        try {
            store().edit(incarnation.longValue(), userId, set);
            call.resolve();
        } catch (PushBindingStore.BindingException error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void register(PluginCall call) {
        Double incarnation = call.getDouble("incarnation");
        Double generation = call.getDouble("generation");
        String bearer = call.getString("bearer");
        if (incarnation == null || generation == null || bearer == null || bearer.isEmpty()) {
            call.reject("incarnation, generation and bearer are required");
            return;
        }
        try {
            registrations.execute(() -> {
                try {
                    JSONObject response = store().register(incarnation.longValue(), generation.longValue(), bearer,
                        Boolean.TRUE.equals(call.getBoolean("probe")));
                    JSObject result = new JSObject();
                    result.put("request", response.opt("request"));
                    result.put("result", response.opt("result"));
                    result.put("confirmed", response.optBoolean("confirmed"));
                    result.put("reopen", response.optBoolean("reopen"));
                    result.put("incarnation", response.opt("incarnation"));
                    call.resolve(result);
                } catch (PushInstallationSecret.ReadPausedException error) {
                    call.reject(error.getMessage(), "PUSH_ITEM_READ_PAUSED");
                } catch (PushBindingStore.BindingException error) {
                    call.reject(error.getMessage());
                }
            });
        } catch (RejectedExecutionException error) {
            call.reject("push binding is shutting down");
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
