package com.traycer.app;

import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import com.getcapacitor.WebViewListener;

/**
 * Reports the app web view's content process ending. Returns false, as
 * Capacitor does with no listener: WebView then ends the app, as it always
 * has. Recovering the page instead is a separate decision. The report is
 * sent at the next start, and WebView's abort that follows is dropped
 * (WebContentProcessGone).
 */
final class WebContentProcessGoneListener extends WebViewListener {
    /** The activity showing the web view: whether it is in front decides the report's app state. */
    private final Lifecycle activity;

    WebContentProcessGoneListener(Lifecycle activity) {
        this.activity = activity;
    }

    @Override
    public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
        NativeCrashReporting.reportWebContentProcessGone(WebContentProcessGone.WEBVIEW_MAIN, detail.didCrash(), activity);
        return false;
    }
}
