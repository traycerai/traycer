package com.traycer.app;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Sends the phone's push-token calls to authn (see
 * src/push-registration-sender.ts), one request at a time, and sends the
 * registration the web layer staged when the app goes to the background.
 *
 * The web layer stages the registration the phone wants as soon as a Push
 * switch changes, and sends it itself after a short coalescing delay while
 * the app stays in the foreground. If the app is stopped first, the WebView
 * may not run that send until it comes back; this plugin's thread keeps
 * running after onStop, so it sends what is staged here, after any request
 * already on the wire, and only if it is not that request or one authn has
 * just accepted. A staged request is tried once per background stay, so a
 * failure never loops; the web layer retries on the next foreground. The
 * bearer lives in memory only.
 */
@CapacitorPlugin(name = "PushRegistrationSender")
public class PushRegistrationSenderPlugin extends Plugin {

    /** The web layer's own limit for these calls (PUSH_TOKEN_FETCH_TIMEOUT_MS). */
    private static final int TIMEOUT_MS = 10_000;

    private final ExecutorService network = Executors.newSingleThreadExecutor();

    // Guarded by this.
    private Request staged;
    private boolean stagedSentInBackground;
    /** The last request authn accepted, until another one starts. */
    private Request delivered;
    private final ArrayDeque<Item> queue = new ArrayDeque<>();
    private Request inFlight;
    private boolean backgrounded;

    @PluginMethod
    public void send(PluginCall call) {
        Request request = Request.of(call.getString("url"), call.getString("bearer"), call.getString("body"));
        if (request == null) {
            call.reject("url, bearer and body are required");
            return;
        }
        synchronized (this) {
            queue.add(new Item(request, call));
            pump();
        }
    }

    @PluginMethod
    public void stage(PluginCall call) {
        JSObject object = call.getObject("request", null);
        Request request = null;
        if (object != null) {
            request = Request.of(object.getString("url"), object.getString("bearer"), object.getString("body"));
            if (request == null) {
                call.reject("request needs url, bearer and body");
                return;
            }
        }
        synchronized (this) {
            if (!Request.same(staged, request)) {
                staged = request;
                stagedSentInBackground = false;
            }
            enqueueStagedIfDue();
            pump();
        }
        call.resolve();
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        synchronized (this) {
            backgrounded = true;
            enqueueStagedIfDue();
            pump();
        }
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        synchronized (this) {
            backgrounded = false;
            stagedSentInBackground = false;
        }
    }

    /**
     * In the background, queues the staged request unless it is already on
     * the wire or waiting, authn accepted it, or it was tried this stay.
     */
    private void enqueueStagedIfDue() {
        if (!backgrounded || stagedSentInBackground || staged == null) return;
        if (Request.same(staged, delivered) || Request.same(staged, inFlight)) return;
        for (Item item : queue) {
            if (Request.same(item.request, staged)) return;
        }
        stagedSentInBackground = true;
        queue.add(new Item(staged, null));
    }

    private void pump() {
        if (inFlight != null || queue.isEmpty()) return;
        Item item = queue.poll();
        inFlight = item.request;
        // What authn holds is unknown until this one answers.
        delivered = null;
        network.execute(() -> finish(item, perform(item.request)));
    }

    /** The response status, or null when no answer came. */
    private static Integer perform(Request request) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(request.url).openConnection();
            // Redirects are answers, not detours: the web layer's fetch uses
            // redirect: "manual", and a 3xx reaches it as a failed call.
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Authorization", "Bearer " + request.bearer);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] body = request.body.getBytes(StandardCharsets.UTF_8);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
            return connection.getResponseCode();
        } catch (IOException | RuntimeException error) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void finish(Item item, Integer status) {
        synchronized (this) {
            inFlight = null;
            if (status != null && status >= 200 && status < 300) {
                delivered = item.request;
            }
            enqueueStagedIfDue();
            pump();
        }
        if (item.call == null) return;
        if (status != null) {
            JSObject result = new JSObject();
            result.put("status", status.intValue());
            item.call.resolve(result);
        } else {
            item.call.reject("The request got no answer.");
        }
    }

    private static final class Item {

        final Request request;
        /** The web layer's call, or null for the background send of the staged request. */
        final PluginCall call;

        Item(Request request, PluginCall call) {
            this.request = request;
            this.call = call;
        }
    }

    private static final class Request {

        final String url;
        final String bearer;
        final String body;

        private Request(String url, String bearer, String body) {
            this.url = url;
            this.bearer = bearer;
            this.body = body;
        }

        static Request of(String url, String bearer, String body) {
            if (url == null || bearer == null || bearer.isEmpty() || body == null) return null;
            return new Request(url, bearer, body);
        }

        static boolean same(Request a, Request b) {
            if (a == null || b == null) return a == b;
            return a.url.equals(b.url) && a.bearer.equals(b.bearer) && a.body.equals(b.body);
        }
    }
}
