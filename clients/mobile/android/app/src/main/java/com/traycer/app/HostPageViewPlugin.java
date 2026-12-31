package com.traycer.app;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Opens a page a host serves on its own loopback in {@link HostPageActivity},
 * at the page's exact origin. The page's loopback traffic goes to an in-app
 * proxy ({@link HostPageProxy}) in this process that only that view holds the
 * credentials for; the JS side carries each proxy connection to the host over
 * a tunnel stream.
 *
 * One view at a time: opening another closes the open one, and the new view
 * starts once the old view's process has ended, so every view gets a fresh
 * process and data directory. {@code open} resolves when its view closes, with
 * why it closed.
 */
@CapacitorPlugin(name = "HostPageView")
public class HostPageViewPlugin extends Plugin {
    private static final String TAG = HostPageProxy.TAG;
    static final String EXTRA_HOST_CLOSE = "hostClose";
    static final String EXTRA_CLOSE_REASON = "closeReason";
    /** The failure an open's caller shows. */
    private static final String OPEN_FAILED = "The page could not be opened";
    private static final long CLOSE_TIMEOUT_MS = 2000;

    private final Map<Integer, HostPageProxy.Connection> connections = new ConcurrentHashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    /** Orders a connection's `connection` event before its `connectionClosed`, or neither. */
    private final Object publishing = new Object();
    /**
     * The dedicated process and its data outlive main-activity recreation, so
     * every bridge shares this lifecycle. Only the main thread writes it; the
     * proxy threads read current to admit a connection.
     */
    private static volatile OpenView current;
    /** The latest open, waiting for the old view or its data to go away. Main thread. */
    private static PendingOpen pending;
    private static boolean preparing;
    private boolean destroyed;

    private static final class PendingOpen {
        final HostPageViewPlugin owner;
        final PluginCall call;

        PendingOpen(HostPageViewPlugin owner, PluginCall call) {
            this.owner = owner;
            this.call = call;
        }
    }

    private static final class OpenView {
        final HostPageViewPlugin owner;
        final String id;
        final HostPageProxy proxy;
        final PluginCall call;
        final HostPageResult result;
        ActivityResultLauncher<Intent> launcher;
        volatile boolean closing;

        OpenView(HostPageViewPlugin owner, String id, HostPageProxy proxy, PluginCall call) {
            this.owner = owner;
            this.id = id;
            this.proxy = proxy;
            this.result = new HostPageResult(id, reason -> owner.finishView(this, reason));
            this.call = call;
        }
    }

    @PluginMethod
    public void capabilities(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)
            && WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS));
        result.put("localhostSubdomains", true);
        call.resolve(result);
    }

    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    public void open(PluginCall call) {
        String url = call.getString("url");
        Uri uri = url == null ? null : Uri.parse(url);
        if (uri == null || !"http".equals(uri.getScheme()) || uri.getHost() == null) {
            call.reject(OPEN_FAILED);
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (destroyed || getActivity().isFinishing()) {
                resolveUnopened(call);
                return;
            }
            if (pending != null) resolveUnopened(pending.call);
            pending = new PendingOpen(this, call);
            if (current == null) prepareLaunch();
            else current.owner.closeCurrent(false);
        });
    }

    /** Waits for process exit before clearing its data or starting the next view. Main thread. */
    private void prepareLaunch() {
        if (preparing) return;
        preparing = true;
        new Thread(() -> {
            boolean ready = awaitHostPageProcessEnd() && deleteHostPageData();
            main.post(() -> {
                preparing = false;
                PendingOpen next = pending;
                pending = null;
                if (next == null) return;
                if (next.owner.destroyed || next.owner.getActivity().isFinishing()) {
                    resolveUnopened(next.call);
                } else if (!ready) {
                    Log.w(TAG, "the last host page view's process or data is still there");
                    next.call.reject(OPEN_FAILED);
                } else {
                    next.owner.launch(next.call);
                }
            });
        }, "host-page-prepare").start();
    }

    private void launch(PluginCall call) {
        String viewId = UUID.randomUUID().toString();
        HostPageProxy proxy;
        try {
            proxy = new HostPageProxy(connection -> onConnection(viewId, connection), connectionEvents(viewId));
        } catch (IOException e) {
            call.reject(OPEN_FAILED, e);
            return;
        }
        OpenView view = new OpenView(this, viewId, proxy, call);
        // A result may arrive after a forced close and a replacement launch.
        view.launcher = getActivity().getActivityResultRegistry().register(
            viewId, new ActivityResultContracts.StartActivityForResult(), result -> {
                Intent data = result.getData();
                String reason = data == null ? null : data.getStringExtra(EXTRA_CLOSE_REASON);
                String returnedId = data == null ? null : data.getStringExtra(HostPageActivity.EXTRA_VIEW_ID);
                view.result.onActivityResult(result.getResultCode() == Activity.RESULT_OK, returnedId, reason);
            });
        current = view;
        String url = loadedUrl(call.getString("url"));
        Intent intent = new Intent(getContext(), HostPageActivity.class)
            .putExtra(HostPageActivity.EXTRA_VIEW_ID, viewId)
            .putExtra(HostPageActivity.EXTRA_URL, url)
            .putExtra(HostPageActivity.EXTRA_PROXY_PORT, proxy.port())
            .putExtra(HostPageActivity.EXTRA_REALM, proxy.realm())
            .putExtra(HostPageActivity.EXTRA_USER, proxy.user())
            .putExtra(HostPageActivity.EXTRA_PASSWORD, proxy.password());
        JSObject opened = new JSObject();
        opened.put("viewId", viewId);
        opened.put("url", url);
        notifyListeners("viewOpened", opened);
        try {
            view.launcher.launch(intent);
        } catch (RuntimeException e) {
            Log.w(TAG, "host page activity could not start", e);
            finishView(view, "failed");
        }
    }

    /**
     * The page as the view loads it: an unspecified host ({@code 0.0.0.0},
     * {@code [::]}), which a server listening on every interface prints, moves
     * to {@code localhost} on the same port, where the proxy carries it, as
     * the iOS twin does for every IP literal. {@code viewOpened} carries this
     * URL, and {@code src/host-page-view.ts} maps that origin's connections
     * back to the page's own host.
     */
    static String loadedUrl(String url) {
        Uri uri = Uri.parse(url);
        // Host and port from java.net.URI, which keeps an IPv6 host's brackets
        // on every Android version. Only the authority: the whole URL would be
        // refused for path or query characters a browser allows.
        URI server;
        try {
            server = new URI("http://" + uri.getEncodedAuthority());
        } catch (URISyntaxException e) {
            return url;
        }
        String host = server.getHost();
        if (!"0.0.0.0".equals(host) && !"[::]".equals(host)) return url;
        String userInfo = uri.getEncodedUserInfo();
        int port = server.getPort();
        String authority = (userInfo == null ? "" : userInfo + "@") + "localhost"
            + (port == -1 ? "" : ":" + port);
        return uri.buildUpon().encodedAuthority(authority).build().toString();
    }

    /** Settles a view once on launch failure, activity result or close timeout. Main thread. */
    private void finishView(OpenView view, String reason) {
        if (current != view) return;
        current = null;
        view.launcher.unregister();
        view.proxy.close();
        JSObject closed = new JSObject();
        closed.put("viewId", view.id);
        // Keep the original reasons for earlier web bundles.
        if ("first-load-failed".equals(reason)) {
            closed.put("reason", "failed");
            closed.put("firstLoadFailed", true);
        } else if ("host-closed".equals(reason)) {
            closed.put("reason", "closed");
            closed.put("closedByRequest", true);
        } else {
            closed.put("reason", reason);
        }
        notifyListeners("viewClosed", closed);
        view.call.resolve(closed);
        prepareLaunch();
    }

    private HostPageProxy.ConnectionEvents connectionEvents(String viewId) {
        return new HostPageProxy.ConnectionEvents() {
            @Override
            public void onData(HostPageProxy.Connection connection, byte[] bytes, int length) {
                JSObject event = new JSObject();
                event.put("connectionId", connection.id);
                event.put("data", Base64.encodeToString(bytes, 0, length, Base64.NO_WRAP));
                notifyListeners("data", event);
            }

            @Override
            public void onEnd(HostPageProxy.Connection connection) {
                JSObject event = new JSObject();
                event.put("connectionId", connection.id);
                notifyListeners("end", event);
            }

            @Override
            public void onClosed(HostPageProxy.Connection connection, boolean orderly) {
                synchronized (publishing) {
                    // Never published: its `connection` event was not sent either.
                    if (connections.remove(connection.id) == null) return;
                    JSObject event = new JSObject();
                    event.put("connectionId", connection.id);
                    event.put("viewId", viewId);
                    event.put("orderly", orderly);
                    notifyListeners("connectionClosed", event);
                }
            }
        };
    }

    /** A connection {@code viewId}'s proxy admitted. Runs on that proxy's thread. */
    private void onConnection(String viewId, HostPageProxy.Connection connection) {
        OpenView view = current;
        if (view == null || view.closing || !view.id.equals(viewId)) {
            connection.reset();
            return;
        }
        synchronized (publishing) {
            // Closed before it got here: `onClosed` found nothing to report.
            if (connection.isFinished()) return;
            connections.put(connection.id, connection);
            JSObject event = new JSObject();
            event.put("viewId", viewId);
            event.put("connectionId", connection.id);
            event.put("host", connection.target.host);
            event.put("port", connection.target.port);
            notifyListeners("connection", event);
        }
    }

    @PluginMethod
    public void accept(PluginCall call) {
        HostPageProxy.Connection connection = connection(call);
        if (connection != null) connection.accept();
        call.resolve();
    }

    /** The host refused or the tunnel failed: the page's connection closes with no response. */
    @PluginMethod
    public void refuse(PluginCall call) {
        HostPageProxy.Connection connection = connection(call);
        if (connection != null) connection.reset();
        call.resolve();
    }

    /** Resolves once the bytes are written to the web view's socket: the drain acknowledgement. */
    @PluginMethod
    public void write(PluginCall call) {
        HostPageProxy.Connection connection = connection(call);
        String data = call.getString("data");
        if (connection == null || data == null) {
            call.reject("No such connection");
            return;
        }
        connection.write(Base64.decode(data, Base64.NO_WRAP), call::resolve, () -> call.reject("Connection closed"));
    }

    @PluginMethod
    public void consumed(PluginCall call) {
        HostPageProxy.Connection connection = connection(call);
        Integer slices = call.getInt("slices", 1);
        if (connection != null && slices != null) connection.consumed(slices);
        call.resolve();
    }

    @PluginMethod
    public void end(PluginCall call) {
        HostPageProxy.Connection connection = connection(call);
        if (connection != null) connection.endOutbound();
        call.resolve();
    }

    /** Ends the open view (sign-out, or the person leaving the host); its open call then resolves. */
    @PluginMethod
    public void close(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String target = call.getString("viewId");
            if (target == null) {
                cancelPending();
                closeCurrent(false);
            } else if (current != null && current.id.equals(target)) {
                closeCurrent(true);
            }
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        cancelPending();
        closeCurrent(false);
        super.handleOnDestroy();
    }

    private HostPageProxy.Connection connection(PluginCall call) {
        Integer id = call.getInt("connectionId");
        return id == null ? null : connections.get(id);
    }

    private void cancelPending() {
        if (pending == null || pending.owner != this) return;
        resolveUnopened(pending.call);
        pending = null;
    }

    /** A host refusal targets one view. Sign-out and replacement also stop the proxy immediately. */
    private void closeCurrent(boolean hostClose) {
        OpenView view = current;
        if (view == null || view.owner != this) return;
        if (view.closing) {
            // Sign-out can overtake a pending host close.
            if (!hostClose) view.proxy.close();
            return;
        }
        view.closing = true;
        // A reset before the activity receives the broadcast can turn the close
        // into a load error. finishView releases the proxy even on timeout.
        if (!hostClose) view.proxy.close();
        Intent finish = new Intent(HostPageActivity.ACTION_FINISH)
            .setPackage(getContext().getPackageName())
            .putExtra(HostPageActivity.EXTRA_VIEW_ID, view.id)
            .putExtra(EXTRA_HOST_CLOSE, hostClose);
        getContext().sendBroadcast(finish);
        main.postDelayed(view.result::onTimeout, CLOSE_TIMEOUT_MS);
    }

    private Integer hostPageProcessId() {
        ActivityManager manager = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        List<ActivityManager.RunningAppProcessInfo> processes = manager.getRunningAppProcesses();
        if (processes == null) return null;
        String name = getContext().getPackageName() + HostPageActivity.PROCESS_SUFFIX;
        for (ActivityManager.RunningAppProcessInfo process : processes) {
            if (name.equals(process.processName)) return process.pid;
        }
        return null;
    }

    private boolean awaitHostPageProcessEnd() {
        for (int i = 0; i < 40; i++) {
            Integer pid = hostPageProcessId();
            if (pid == null) return true;
            if (i == 20) Process.killProcess(pid);
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return hostPageProcessId() == null;
    }

    /** An open that another open or a close overtook before it started: it closed. */
    private static void resolveUnopened(PluginCall call) {
        JSObject result = new JSObject();
        result.put("viewId", "");
        result.put("reason", "closed");
        call.resolve(result);
    }

    /**
     * Deletes the view process's WebView data and cache directories
     * (`*_hostpage`). Whether none is left.
     */
    private boolean deleteHostPageData() {
        Context context = getContext();
        File[] roots = { context.getDataDir(), context.getCacheDir() };
        boolean clean = true;
        for (File root : roots) {
            File[] children = root.listFiles();
            if (children == null) continue;
            for (File child : children) {
                String name = child.getName();
                if (name.endsWith("_" + HostPageActivity.DATA_DIRECTORY_SUFFIX) && !deleteTree(child)) clean = false;
            }
        }
        File webViewCache = new File(context.getCacheDir(), "WebView");
        File[] caches = webViewCache.listFiles();
        if (caches != null) {
            for (File child : caches) {
                if (child.getName().endsWith(HostPageActivity.DATA_DIRECTORY_SUFFIX) && !deleteTree(child)) {
                    clean = false;
                }
            }
        }
        return clean;
    }

    private static boolean deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        if (file.delete() || !file.exists()) return true;
        Log.d(TAG, "could not delete " + file.getName());
        return false;
    }
}
