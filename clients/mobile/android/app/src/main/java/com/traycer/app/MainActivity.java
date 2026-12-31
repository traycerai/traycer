package com.traycer.app;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // `cap sync` auto-registers only the npm plugins; a plugin that lives
        // in this app module is registered here, before the bridge loads.
        registerPlugin(AuthSessionPlugin.class);
        registerPlugin(ConnectorReturnStoragePlugin.class);
        registerPlugin(ClipboardTextPlugin.class);
        registerPlugin(CrashContextPlugin.class);
        registerPlugin(DeviceDictationPlugin.class);
        registerPlugin(HostPageViewPlugin.class);
        registerPlugin(PushBindingPlugin.class);
        registerPlugin(SandboxArtifactsPlugin.class);
        registerPlugin(SystemGestureInsetsPlugin.class);
        registerPlugin(TouchFeedbackPlugin.class);
        registerPlugin(VoiceAudioPlugin.class);
        registerPlugin(WindowBackgroundPlugin.class);
        // Before the bridge loads: it reads the launch link from this intent.
        if (ReplayedChatLink.isIn(getIntent(), savedInstanceState != null)) {
            setIntent(new Intent(Intent.ACTION_MAIN));
        }
        super.onCreate(savedInstanceState);
        // Null when WebView failed to load: Capacitor then shows its own
        // no-WebView screen, and there is no web view to watch.
        if (bridge != null) bridge.addWebViewListener(new WebContentProcessGoneListener(getLifecycle()));
        EdgeToEdge.enable(this);
    }
}
