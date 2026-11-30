package com.traycer.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The web layer's door to PushRegistrationLane (see
 * src/push-registration-sender.ts): sends a push-token call through the lane,
 * stages the registration the lane sends itself once the app leaves the
 * foreground, and tells the lane when it leaves (onPause) and returns
 * (onResume).
 */
@CapacitorPlugin(name = "PushRegistrationSender")
public class PushRegistrationSenderPlugin extends Plugin {

    private PushRegistrationLane lane() {
        return PushRegistrationLane.get(getContext());
    }

    @PluginMethod
    public void send(PluginCall call) {
        PushRegistrationLane.Request request =
            PushRegistrationLane.Request.of(call.getString("url"), call.getString("bearer"), call.getString("body"));
        if (request == null) {
            call.reject("url, bearer and body are required");
            return;
        }
        lane().send(request, status -> {
            if (status == null) {
                call.reject("The request got no answer.");
                return;
            }
            JSObject result = new JSObject();
            result.put("status", status.intValue());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void stage(PluginCall call) {
        JSObject object = call.getObject("request", null);
        PushRegistrationLane.Request request = null;
        if (object != null) {
            request = PushRegistrationLane.Request.of(object.getString("url"), object.getString("bearer"), object.getString("body"));
            if (request == null) {
                call.reject("request needs url, bearer and body");
                return;
            }
        }
        lane().stage(request);
        call.resolve();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        lane().appLeft();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        lane().appReturned();
    }
}
