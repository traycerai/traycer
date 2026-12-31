package com.traycer.app;

import android.view.HapticFeedbackConstants;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The feedback a long press gives (see src/haptics.ts): the same
 * LONG_PRESS the phone's own browser performs when a long press opens its
 * menu or selection. It needs no permission and follows the person's
 * Touch feedback setting, which a raw vibration would ignore.
 */
@CapacitorPlugin(name = "TouchFeedback")
public class TouchFeedbackPlugin extends Plugin {

    @PluginMethod
    public void longPress(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            WebView webView = getBridge().getWebView();
            if (webView != null) webView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            call.resolve();
        });
    }
}
