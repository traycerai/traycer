package com.traycer.app;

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
import androidx.activity.result.ActivityResult;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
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
    static final String EXTRA_CLOSE_REASON = "closeReason";
    /** The failure an open's caller shows. */
    private static final String OPEN_FAILED = "The page could not be opened";

    private final Map<Integer, HostPageProxy.Connection> connections = new ConcurrentHashMap<>();
    /** Orders a connection's `connection` event before its `connectionClosed`, or neither. */
    private final Object publishing = new Object();
    /**
     * The view on screen, or the one closing. Written on the main thread only;
     * the proxy's threads read it to admit a connection.
     */
    private volatile OpenView current;
    /** An open that waits for {@link #current} to finish closing. */
    private PluginCall pending;

    private static final class OpenView {
        final String id;
        final HostPageProxy proxy;
        final PluginCall call;
        volatile boolean closing;

        OpenView(String id, HostPageProxy proxy, PluginCall call) {
            this.id = id;
            this.proxy = proxy;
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
            if (current == null) {
                launch(call);
                return;
            }
            if (pending != null) resolveUnopened(pending);
            pending = call;
            closeCurrent();
        });
    }

    private void launch(PluginCall call) {
        // A view never starts over another's process or data: with the same
        // directory suffix it would read what the last page stored.
        if (hostPageProcessId() != null || !deleteHostPageData()) {
            Log.w(TAG, "the last host page view's process or data is still there");
            call.reject(OPEN_FAILED);
            return;
        }
        String viewId = UUID.randomUUID().toString();
        HostPageProxy proxy;
        try {
            proxy = new HostPageProxy(connection -> onConnection(viewId, connection), connectionEvents(viewId));
        } catch (IOException e) {
            call.reject(OPEN_FAILED, e);
            return;
        }
        current = new OpenView(viewId, proxy, call);
        Intent intent = new Intent(getContext(), HostPageActivity.class)
            .putExtra(HostPageActivity.EXTRA_VIEW_ID, viewId)
            .putExtra(HostPageActivity.EXTRA_URL, call.getString("url"))
            .putExtra(HostPageActivity.EXTRA_PROXY_PORT, proxy.port())
            .putExtra(HostPageActivity.EXTRA_REALM, proxy.realm())
            .putExtra(HostPageActivity.EXTRA_USER, proxy.user())
            .putExtra(HostPageActivity.EXTRA_PASSWORD, proxy.password());
        JSObject opened = new JSObject();
        opened.put("viewId", viewId);
        opened.put("url", call.getString("url"));
        notifyListeners("viewOpened", opened);
        startActivityForResult(call, intent, "hostPageClosed");
    }

    /** The view's activity finished, whatever ended it. Runs on the main thread. */
    @ActivityCallback
    private void hostPageClosed(PluginCall ignored, ActivityResult result) {
        OpenView view = current;
        if (view == null) return;
        Intent data = result.getData();
        String reason = data == null ? null : data.getStringExtra(EXTRA_CLOSE_REASON);
        view.proxy.close();
        new Thread(() -> {
            awaitHostPageProcessEnd();
            deleteHostPageData();
            getActivity().runOnUiThread(() -> {
                current = null;
                JSObject closed = new JSObject();
                closed.put("viewId", view.id);
                closed.put("reason", reason == null ? "ended" : reason);
                notifyListeners("viewClosed", closed);
                view.call.resolve(closed);
                getBridge().releaseCall(view.call);
                PluginCall next = pending;
                pending = null;
                if (next != null) launch(next);
            });
        }, "host-page-cleanup").start();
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
            public void onClosed(HostPageProxy.Connection connection) {
                synchronized (publishing) {
                    // Never published: its `connection` event was not sent either.
                    if (connections.remove(connection.id) == null) return;
                    JSObject event = new JSObject();
                    event.put("connectionId", connection.id);
                    event.put("viewId", viewId);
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
            if (pending != null) {
                resolveUnopened(pending);
                pending = null;
            }
            closeCurrent();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        closeCurrent();
        super.handleOnDestroy();
    }

    private HostPageProxy.Connection connection(PluginCall call) {
        Integer id = call.getInt("connectionId");
        return id == null ? null : connections.get(id);
    }

    /** Stops the proxy at once and asks the view's process to finish; cleanup follows its result. */
    private void closeCurrent() {
        OpenView view = current;
        if (view == null || view.closing) return;
        view.closing = true;
        view.proxy.close();
        Intent finish = new Intent(HostPageActivity.ACTION_FINISH)
            .setPackage(getContext().getPackageName())
            .putExtra(HostPageActivity.EXTRA_VIEW_ID, view.id);
        getContext().sendBroadcast(finish);
        // A view process that does not answer is ended outright.
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            Integer pid = hostPageProcessId();
            if (pid != null && current == view) Process.killProcess(pid);
        }, 2000);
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

    private void awaitHostPageProcessEnd() {
        for (int i = 0; i < 40; i++) {
            Integer pid = hostPageProcessId();
            if (pid == null) return;
            if (i == 20) Process.killProcess(pid);
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                return;
            }
        }
        Log.w(TAG, "host page process still running at cleanup");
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
