package com.traycer.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // `cap sync` auto-registers only the npm plugins; a plugin that lives
        // in this app module is registered here, before the bridge loads.
        registerPlugin(AuthSessionPlugin.class);
        registerPlugin(CrashContextPlugin.class);
        registerPlugin(SandboxArtifactsPlugin.class);
        super.onCreate(savedInstanceState);
        // Null when WebView failed to load: Capacitor then shows its own
        // no-WebView screen, and there is no web view to watch.
        if (bridge != null) bridge.addWebViewListener(new WebContentProcessGoneListener(getLifecycle()));
    }
}
