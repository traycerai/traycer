package com.traycer.app;

import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.WebViewListener;

/**
 * Reports the app web view's content process ending. Returns false, as
 * Capacitor does with no listener: WebView then ends the app, as it always
 * has. Recovering the page instead is a separate decision. The abort that
 * follows is reported as the same incident (WebContentProcessGone).
 */
final class WebContentProcessGoneListener extends WebViewListener {
    @Override
    public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
        NativeCrashReporting.reportWebContentProcessGone(WebContentProcessGone.WEBVIEW_MAIN, detail.didCrash());
        return false;
    }
}
