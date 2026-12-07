package com.traycer.app;

import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import java.lang.ref.WeakReference;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

public class MainActivity extends BridgeActivity {

    static final int LEGACY_APPEARANCE_REQUEST = 0x7452_0801;
    private static final String STATE_APPEARANCE_PENDING = "legacyAppearancePending";
    private static final String STATE_APPEARANCE_ATTEMPT = "legacyAppearanceAttempt";

    /**
     * False while InstallationContinuity holds the start. A held start creates
     * no web view, bridge or plugin in this process, so a retry may still
     * delete web view data and nothing reads a credential meanwhile.
     */
    private boolean bridgeAllowed;
    /** LegacyAppearanceActivity has been started and has not answered yet. */
    private boolean appearancePending;
    private String appearanceAttempt;

    // All coordinator state is accessed on the main thread. The worker holds only
    // the application context, so a rotation cannot start a second cleanup.
    private static final Handler main = new Handler(Looper.getMainLooper());
    static Executor worker = Executors.newSingleThreadExecutor();
    private static WeakReference<MainActivity> listener = new WeakReference<>(null);
    private static InstallationContinuity.Outcome completed;
    private static boolean running;
    private static boolean appearanceFailed;
    private static boolean appearanceResultPending;
    private static String pendingMode;
    private static boolean appearanceRecordRetry;
    private static String appearanceRetryMode;
    private static Context owner;

    private interface Work {
        InstallationContinuity.Outcome run(Context app);
    }

    private static void submit(Context context, Work work) {
        if (running) return;
        running = true;
        completed = null;
        appearanceFailed = false;
        Context app = context.getApplicationContext();
        worker.execute(() -> {
            InstallationContinuity.Outcome result;
            try {
                result = work.run(app);
            } catch (RuntimeException error) {
                result = InstallationContinuity.Outcome.INCOMPLETE;
            }
            InstallationContinuity.Outcome outcome = result;
            main.post(() -> {
                running = false;
                completed = outcome;
                if (outcome != InstallationContinuity.Outcome.INCOMPLETE) appearanceRecordRetry = false;
                MainActivity activity = listener.get();
                if (appearanceResultPending && outcome == InstallationContinuity.Outcome.LEGACY_APPEARANCE) {
                    String mode = pendingMode;
                    appearanceResultPending = false;
                    pendingMode = null;
                    appearanceRecordRetry = true;
                    appearanceRetryMode = mode;
                    submit(app, (application) -> {
                        if (!InstallationContinuity.recordLegacyAppearance(application, mode)) return InstallationContinuity.Outcome.INCOMPLETE;
                        return InstallationContinuity.ensure(application);
                    });
                    return;
                }
                if (outcome.ready) {
                    appearanceResultPending = false;
                    pendingMode = null;
                }
                if (activity != null && !activity.isDestroyed()) activity.deliver(outcome);
            });
        });
    }

    private void attach() {
        listener = new WeakReference<>(this);
        if (completed != null) deliver(completed);
        else if (!running) submit(this, InstallationContinuity::ensure);
    }

    private void deliver(InstallationContinuity.Outcome outcome) {
        if (outcome.ready) {
            if (!bridgeAllowed) recreate();
        } else if (appearanceFailed && outcome == InstallationContinuity.Outcome.LEGACY_APPEARANCE) {
            showAppearanceFailure();
        } else {
            hold(outcome);
        }
    }

    @Override
    public void onDestroy() {
        if (listener.get() == this) listener.clear();
        super.onDestroy();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Context app = getApplicationContext();
        if (owner != app) {
            owner = app;
            completed = null;
            running = false;
            appearanceFailed = false;
            appearanceResultPending = false;
            pendingMode = null;
            appearanceRecordRetry = false;
            appearanceRetryMode = null;
            listener.clear();
        }
        bridgeAllowed = completed != null && completed.ready;
        appearancePending = savedInstanceState != null && savedInstanceState.getBoolean(STATE_APPEARANCE_PENDING);
        appearanceAttempt = savedInstanceState == null ? null : savedInstanceState.getString(STATE_APPEARANCE_ATTEMPT);
        // `cap sync` auto-registers only the npm plugins; a plugin that lives
        // in this app module is registered here, before the bridge loads.
        registerPlugin(AuthSessionPlugin.class);
        registerPlugin(DeviceDictationPlugin.class);
        registerPlugin(HostPageViewPlugin.class);
        registerPlugin(PushBindingPlugin.class);
        registerPlugin(RestorablePreferencesPlugin.class);
        registerPlugin(SandboxArtifactsPlugin.class);
        registerPlugin(SystemGestureInsetsPlugin.class);
        registerPlugin(VoiceAudioPlugin.class);
        registerPlugin(WindowBackgroundPlugin.class);
        super.onCreate(savedInstanceState);
        // Null when WebView failed to load (Capacitor then shows its own
        // no-WebView screen) or the start is held: no web view to watch.
        if (bridge != null) bridge.addWebViewListener(new WebContentProcessGoneListener());
        EdgeToEdge.enable(this);
        if (!bridgeAllowed) {
            show(0, 0, null, 0, null);
            attach();
        }
    }

    /** BridgeActivity.onCreate inflates its web view layout through here. */
    @Override
    public void setContentView(int layoutResID) {
        if (bridgeAllowed) super.setContentView(layoutResID);
    }

    /** BridgeActivity.onCreate creates the bridge, and with it every plugin, here. */
    @Override
    protected void load() {
        if (bridgeAllowed) super.load();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        // BridgeActivity hands an intent only to a live bridge; a held start
        // keeps the latest for the bridge it ends in.
        if (!bridgeAllowed) setIntent(intent);
        super.onNewIntent(intent);
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putBoolean(STATE_APPEARANCE_PENDING, appearancePending);
        outState.putString(STATE_APPEARANCE_ATTEMPT, appearanceAttempt);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        // BridgeActivity drops every result while it has no bridge.
        if (requestCode == LEGACY_APPEARANCE_REQUEST) {
            onLegacyAppearance(resultCode, data);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void retry() {
        if (appearanceRecordRetry) {
            recordAppearance(appearanceRetryMode);
            return;
        }
        show(0, 0, null, 0, null);
        submit(this, InstallationContinuity::ensure);
    }

    private void hold(InstallationContinuity.Outcome outcome) {
        switch (outcome) {
            case LEGACY_APPEARANCE:
                show(0, 0, null, 0, null);
                if (!appearancePending) {
                    appearancePending = true;
                    appearanceAttempt = UUID.randomUUID().toString();
                    Intent reader = new Intent(this, LegacyAppearanceActivity.class);
                    reader.putExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT, appearanceAttempt);
                    startActivityForResult(reader, LEGACY_APPEARANCE_REQUEST);
                } else {
                    showAppearanceFailure();
                }
                break;
            case MALFORMED_APPEARANCE:
                show(R.string.startup_appearance_invalid, R.string.startup_retry, this::retry,
                    R.string.startup_continue_without, () -> {
                        show(0, 0, null, 0, null);
                        submit(this, (app) -> RestorablePreferences.discardMalformed(app)
                            ? InstallationContinuity.ensure(app) : InstallationContinuity.Outcome.INCOMPLETE);
                    });
                break;
            case UNAVAILABLE:
                show(R.string.startup_unavailable, R.string.startup_retry, this::retry, R.string.startup_sign_in_again, () -> {
                    show(0, 0, null, 0, null);
                    submit(this, (app) -> {
                        if (!InstallationContinuity.beginReset(app)) return InstallationContinuity.Outcome.INCOMPLETE;
                        return InstallationContinuity.ensure(app);
                    });
                });
                break;
            default:
                show(R.string.startup_incomplete, R.string.startup_retry, this::retry, 0, null);
                break;
        }
    }

    private void onLegacyAppearance(int resultCode, Intent data) {
        if (bridgeAllowed || appearanceAttempt == null) return;
        if (data == null) {
            if (resultCode == RESULT_CANCELED && !running) showAppearanceFailure();
            return;
        }
        if (!appearanceAttempt.equals(data.getStringExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT))) return;
        appearancePending = false;
        appearanceAttempt = null;
        if (resultCode == RESULT_OK) {
            String mode = data == null ? null : data.getStringExtra(LegacyAppearanceActivity.EXTRA_APPEARANCE_MODE);
            if (running) {
                appearanceResultPending = true;
                pendingMode = mode;
            } else {
                recordAppearance(mode);
            }
        } else {
            appearanceFailed = true;
            if (!running) showAppearanceFailure();
        }
    }

    private void recordAppearance(String mode) {
        appearanceRecordRetry = true;
        appearanceRetryMode = mode;
        show(0, 0, null, 0, null);
        submit(this, (app) -> {
            if (!InstallationContinuity.recordLegacyAppearance(app, mode)) {
                return InstallationContinuity.Outcome.INCOMPLETE;
            }
            return InstallationContinuity.ensure(app);
        });
    }

    private void showAppearanceFailure() {
        show(R.string.startup_appearance_failed, R.string.startup_retry, () -> {
            appearancePending = false;
            retry();
        }, R.string.startup_continue_without, () -> {
            appearanceAttempt = null;
            appearancePending = false;
            recordAppearance(null);
        });
    }

    /** The held start's screen: a message and its choices, or nothing while LegacyAppearanceActivity reads. */
    private void show(int message, int primary, Runnable onPrimary, int secondary, Runnable onSecondary) {
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(padding, padding, padding, padding);
        root.setFitsSystemWindows(true);
        if (message != 0) {
            TextView text = new TextView(this);
            text.setText(message);
            text.setGravity(Gravity.CENTER);
            root.addView(text);
        }
        if (primary != 0) root.addView(button(primary, onPrimary));
        if (secondary != 0) root.addView(button(secondary, onSecondary));
        super.setContentView(root);
    }

    private Button button(int label, Runnable onClick) {
        Button button = new Button(this);
        button.setText(label);
        button.setOnClickListener((view) -> onClick.run());
        return button;
    }
}
