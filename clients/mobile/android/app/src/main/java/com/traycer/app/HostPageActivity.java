package com.traycer.app;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.ServiceConnection;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Process;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.HttpAuthHandler;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.activity.ComponentActivity;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;

/**
 * The full-screen web view a host's loopback page opens in. It runs in its own
 * process ({@code :hostpage}) with its own WebView data directory, so its
 * cookies, storage, caches, service workers and cached proxy credentials are
 * never the app's, and the process-wide proxy override set here never reaches
 * the app's own web view. Every loopback authority goes to the credentialed
 * in-app proxy in the main process; everything else goes direct.
 *
 * The process ends with the view, and the main process then deletes the
 * directory, so nothing outlives one opening. The view binds
 * {@link HostPageLinkService} in the main process for as long as it is open.
 */
public class HostPageActivity extends ComponentActivity {
    static final String TAG = HostPageProxy.TAG;
    static final String PROCESS_SUFFIX = ":hostpage";
    static final String DATA_DIRECTORY_SUFFIX = "hostpage";
    static final String ACTION_FINISH = "com.traycer.app.HOST_PAGE_FINISH";
    static final String EXTRA_VIEW_ID = "viewId";
    static final String EXTRA_URL = "url";
    static final String EXTRA_PROXY_PORT = "proxyPort";
    static final String EXTRA_REALM = "realm";
    static final String EXTRA_USER = "user";
    static final String EXTRA_PASSWORD = "password";
    /** What the page is kept clear of: the bars, the camera cutout and the keyboard. */
    private static final int PAGE_INSETS =
        WindowInsetsCompat.Type.systemBars()
            | WindowInsetsCompat.Type.displayCutout()
            | WindowInsetsCompat.Type.ime();

    private WebView webView;
    private String viewId;
    private boolean linked;
    private final ServiceConnection link = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder service) {}

        @Override
        public void onServiceDisconnected(ComponentName name) {
            // The main process died: the proxy and the host session went with it.
            end("ended");
        }
    };
    private final BroadcastReceiver finishReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String target = intent.getStringExtra(EXTRA_VIEW_ID);
            if (viewId != null && viewId.equals(target)) end("closed");
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        viewId = intent.getStringExtra(EXTRA_VIEW_ID);
        // A re-created view would point at a proxy that no longer exists.
        if (savedInstanceState != null || viewId == null) {
            end("failed");
            return;
        }
        layOutWindow(this);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                end("dismissed");
            }
        });
        // Before anything in this process touches WebView. The plugin starts
        // each view in a fresh process; a process whose WebView is already
        // loaded would carry the last view's state, so it shows nothing.
        try {
            WebView.setDataDirectorySuffix(DATA_DIRECTORY_SUFFIX);
        } catch (IllegalStateException e) {
            Log.w(TAG, "host page view started in a used process");
            end("failed");
            return;
        }
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        IntentFilter filter = new IntentFilter(ACTION_FINISH);
        // Below Android 13 this guards the receiver with the app's own permission.
        ContextCompat.registerReceiver(this, finishReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        linked = bindService(
            new Intent(this, HostPageLinkService.class), link, Context.BIND_AUTO_CREATE | Context.BIND_IMPORTANT);
        int proxyPort = intent.getIntExtra(EXTRA_PROXY_PORT, -1);
        ProxyConfig.Builder proxy = new ProxyConfig.Builder()
            .addProxyRule("127.0.0.1:" + proxyPort)
            // Before the loopback rules: Chromium reads bypass rules last
            // first, and a trailing `<-loopback>` would send loopback direct
            // under reverse bypass.
            .removeImplicitRules();
        for (String rule : HostPageProxy.PROXIED_HOST_RULES) proxy.addBypassRule(rule);
        ProxyConfig config = proxy.setReverseBypassEnabled(true).build();
        ProxyController.getInstance().setProxyOverride(config, Runnable::run, () -> runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed()) present(intent);
        }));
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void present(Intent intent) {
        String realm = intent.getStringExtra(EXTRA_REALM);
        String user = intent.getStringExtra(EXTRA_USER);
        String password = intent.getStringExtra(EXTRA_PASSWORD);
        String openingUrl = intent.getStringExtra(EXTRA_URL);
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        webView.setWebViewClient(new WebViewClient() {
            /** The first document load has finished or failed. */
            private boolean firstLoadSettled = false;
            private int mainFrameStarts = 0;

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                mainFrameStarts++;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                NativeCrashReporting.reportWebContentProcessGone(WebContentProcessGone.WEBVIEW_HOST_PAGE, detail.didCrash(), getLifecycle());
                destroyWebView();
                end("failed");
                return true;
            }

            @Override
            public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String requestRealm) {
                if (realm != null && realm.equals(requestRealm)) handler.proceed(user, password);
                else handler.cancel();
            }

            // A first load that cannot reach the page (nothing listening, the
            // host refused) closes the view rather than leaving a blank one.
            // Later failures are the page's own, as in any browser.
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame() || firstLoadSettled) return;
                firstLoadSettled = true;
                // A replacement can target the same URL. Only name the port
                // for the first navigation, never for a later one or a redirect.
                boolean original = mainFrameStarts == 1 && !request.isRedirect()
                    && request.getUrl().toString().equals(openingUrl);
                end(original ? "first-load-failed" : "failed");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                firstLoadSettled = true;
            }
        });
        FrameLayout frame = pageFrame(this);
        frame.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(frame);
        webView.loadUrl(openingUrl);
    }

    /**
     * From Android 15 the system draws every app under the bars, and the
     * window is set up for that. Earlier versions keep the bars and the layout
     * they always had: the window there fits inside the bars, so the page
     * frame receives no bar insets.
     */
    static void layOutWindow(ComponentActivity activity) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            EdgeToEdge.enable(activity);
        }
    }

    /**
     * The view the page sits in, padded by whatever the system draws over the
     * window, so the page's first line is below the status bar and its last
     * above the navigation bar or the keyboard.
     */
    static FrameLayout pageFrame(Context context) {
        FrameLayout frame = new FrameLayout(context);
        ViewCompat.setOnApplyWindowInsetsListener(frame, (view, insets) -> {
            Insets covered = insets.getInsets(PAGE_INSETS);
            view.setPadding(covered.left, covered.top, covered.right, covered.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        return frame;
    }

    /** Finishes with why, which the plugin hands back to the app. */
    private void end(String reason) {
        if (isFinishing()) return;
        setResult(RESULT_OK, new Intent()
            .putExtra(EXTRA_VIEW_ID, viewId)
            .putExtra(HostPageViewPlugin.EXTRA_CLOSE_REASON, reason));
        finish();
    }

    private void destroyWebView() {
        WebView view = webView;
        webView = null;
        if (view == null) return;
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        view.destroy();
    }

    @Override
    protected void onStop() {
        super.onStop();
        // Background (or anything covering the view) ends it.
        if (!isChangingConfigurations()) end("background");
    }

    @Override
    protected void onDestroy() {
        try {
            unregisterReceiver(finishReceiver);
        } catch (IllegalArgumentException ignored) {
            // Never registered.
        }
        if (linked) {
            unbindService(link);
            linked = false;
        }
        destroyWebView();
        super.onDestroy();
        if (isFinishing()) {
            Log.d(TAG, "host page process ending");
            Process.killProcess(Process.myPid());
        }
    }
}
