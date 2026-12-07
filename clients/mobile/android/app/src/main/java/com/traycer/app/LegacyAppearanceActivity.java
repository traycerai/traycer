package com.traycer.app;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.ServiceWorkerController;
import android.webkit.ServiceWorkerClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.ComponentActivity;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Reads the appearance mode out of web view data written before the
 * restorable preferences file existed, so that InstallationContinuity's reset
 * of such an installation keeps it. Started by MainActivity only while that
 * reset waits for it, after the stored sign-in is already deleted.
 *
 * It runs in its own process ({@code :appearance}): a web view, once started,
 * keeps its data directory open for the life of its process, and the main
 * process must be able to delete that data next. Nothing here loads the app,
 * a plugin or the network: an empty document at the packaged page's origin
 * reads one localStorage item, and only a listed value goes back.
 */
public class LegacyAppearanceActivity extends ComponentActivity {

    static final String PROCESS_SUFFIX = ":appearance";
    static final String EXTRA_APPEARANCE_MODE = "appearanceMode";
    static final String EXTRA_ATTEMPT = "appearanceAttempt";
    /** The packaged page's origin (capacitor.config.ts: androidScheme `http`, Capacitor's default host). */
    private static final String ORIGIN = "http://localhost";
    private static final String DOCUMENT = "<!doctype html><title></title>";
    private static final String INLINE_NAVIGATION = "data:text/html;charset=utf-8;base64,";
    /** The GUI's settings record (`persistKey(STORE_KEYS.settings)`), the same on the 1.5 release line. */
    static final String SETTINGS_KEY = "traycer-gui-app:settings";
    private static final long TIMEOUT_MS = 10_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private static WebViewDataLease dataLease;
    private WebView webView;
    private boolean done;
    private final AtomicBoolean documentServed = new AtomicBoolean();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (dataLease == null) dataLease = WebViewDataLease.tryAcquire(this, "appearance");
        if (dataLease == null || !InstallationContinuity.awaitsLegacyAppearance(this)) {
            finishWith(RESULT_CANCELED, null);
            return;
        }
        try {
            ServiceWorkerController workers = ServiceWorkerController.getInstance();
            workers.getServiceWorkerWebSettings().setBlockNetworkLoads(true);
            workers.getServiceWorkerWebSettings().setAllowContentAccess(false);
            workers.getServiceWorkerWebSettings().setAllowFileAccess(false);
            workers.setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", null, null);
                }
            });
            webView = new WebView(this);
        } catch (RuntimeException error) {
            finishWith(RESULT_CANCELED, null);
            return;
        }
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (isReaderDocument(request.isForMainFrame(), request.getMethod(), request.getUrl().toString()) &&
                    documentServed.compareAndSet(false, true)) {
                    return new WebResourceResponse("text/html", "utf-8", 200, "OK",
                        Collections.singletonMap("Cache-Control", "no-store"),
                        new ByteArrayInputStream(DOCUMENT.getBytes(StandardCharsets.UTF_8)));
                }
                return new WebResourceResponse("text/plain", "utf-8", 204, "No Content", null, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Log.d("LegacyAppearance", "appearance page loaded");
                read();
            }
        });
        // An attached WebView receives a render surface and can finish loading.
        setContentView(webView);
        main.postDelayed(() -> {
            Log.w("LegacyAppearance", "appearance reader timed out");
            finishWith(RESULT_CANCELED, null);
        }, TIMEOUT_MS);
        webView.loadDataWithBaseURL(ORIGIN + "/", DOCUMENT, "text/html", "utf-8", null);
    }

    static boolean isReaderDocument(boolean mainFrame, String method, String url) {
        return mainFrame && "GET".equals(method) && INLINE_NAVIGATION.equals(url);
    }

    private void read() {
        if (done || webView == null) return;
        String script =
            "(function(){try{if(location.origin!==" + JSONObject.quote(ORIGIN) + ")return null;" +
            "const raw=localStorage.getItem(" + JSONObject.quote(SETTINGS_KEY) + ");" +
            "if(raw===null)return {status:'absent'};" +
            "let record;try{record=JSON.parse(raw);}catch(e){return {status:'absent'};}" +
            "const mode=record?.state?.theme;" +
            "return mode==='system'||mode==='light'||mode==='dark'?{status:'mode',mode}:{status:'absent'};" +
            "}catch(e){return {status:'error'};}})()";
        webView.evaluateJavascript(script, (evaluated) -> {
            Read result = parse(evaluated);
            if (result == null) {
                Log.w("LegacyAppearance", "appearance read failed");
                finishWith(RESULT_CANCELED, null);
            }
            else finishWith(RESULT_OK, result.mode);
        });
    }

    /** What the script returned: null when storage could not be read at the origin. */
    static final class Read {
        /** A listed appearance mode, or null when the record holds none. */
        final String mode;

        Read(String mode) {
            this.mode = mode;
        }
    }

    /**
     * The script's result, as `evaluateJavascript` hands it over (JSON text).
     * A missing or unreadable settings record is a read with no mode; a result
     * that is not the script's object is no read at all.
     */
    static Read parse(String evaluated) {
        Object value;
        try {
            value = evaluated == null ? null : new JSONTokener(evaluated).nextValue();
        } catch (JSONException error) {
            return null;
        }
        if (!(value instanceof JSONObject)) return null;
        JSONObject result = (JSONObject) value;
        String status = result.optString("status", "");
        if (status.equals("absent")) return new Read(null);
        Object mode = result.opt("mode");
        if (status.equals("mode") && RestorablePreferences.isAppearanceMode(mode)) return new Read((String) mode);
        return null;
    }

    private void finishWith(int resultCode, String mode) {
        if (done) return;
        done = true;
        main.removeCallbacksAndMessages(null);
        Intent data = new Intent();
        data.putExtra(EXTRA_ATTEMPT, getIntent().getStringExtra(EXTRA_ATTEMPT));
        if (mode != null) data.putExtra(EXTRA_APPEARANCE_MODE, mode);
        setResult(resultCode, data);
        finish();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
        // Lets go of the web view's data directory for the main process to delete.
        if (isFinishing()) Process.killProcess(Process.myPid());
    }
}
