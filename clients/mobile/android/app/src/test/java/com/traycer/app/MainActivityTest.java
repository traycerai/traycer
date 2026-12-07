package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.Button;
import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowActivity;

/**
 * What a start InstallationContinuity holds does in MainActivity. The Keystore
 * binding and the stored sign-in are stand-ins; the journal, the deletions and
 * the preferences are the app's own.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class MainActivityTest {

    private static final class Keystore implements InstallationContinuity.Binding, InstallationContinuity.StoredSignIn {

        InstallationContinuity.Marker marker = InstallationContinuity.Marker.INVALID;
        /** While false, every reset stops at its first step after the journal. */
        boolean erases = true;
        Thread eraseThread;

        @Override
        public InstallationContinuity.Marker read() {
            return marker;
        }

        @Override
        public boolean erase() {
            eraseThread = Thread.currentThread();
            return erases;
        }

        @Override
        public boolean enroll() {
            return true;
        }

        @Override
        public InstallationContinuity.SignIn check() {
            return InstallationContinuity.SignIn.DOES_NOT_OPEN;
        }
    }

    private final Keystore keystore = new Keystore();
    private final List<Runnable> work = new ArrayList<>();
    private Executor previousWorker;
    private Context app;
    private InstallationContinuity.LocalState local;

    @Before
    public void setUp() {
        DurableAppFiles.directorySync = (file) -> {};
        previousWorker = MainActivity.worker;
        MainActivity.worker = work::add;
        app = RuntimeEnvironment.getApplication();
        local = new InstallationContinuity.AppLocalState(app);
        InstallationContinuity.seams = (context) -> new InstallationContinuity.Seams() {
            @Override
            public InstallationContinuity.Binding binding() {
                return keystore;
            }

            @Override
            public InstallationContinuity.StoredSignIn signIn() {
                return keystore;
            }

            @Override
            public InstallationContinuity.LocalState local() {
                return new InstallationContinuity.AppLocalState(context);
            }
        };
        assertTrue(app.getSharedPreferences("cap_sec", Context.MODE_PRIVATE)
            .edit().putString("traycer.credentials", "ciphertext").commit());
    }

    @After
    public void tearDown() {
        DurableAppFiles.directorySync = DurableAppFiles::syncDirectory;
        InstallationContinuity.AppLocalState.treeDeletion = InstallationContinuity.AppLocalState::deleteTreeChecked;
        MainActivity.worker = previousWorker;
        InstallationContinuity.seams = InstallationContinuity.AndroidSeams::new;
    }

    @Test
    public void anIncompleteResetStartsNoBridgeOrWebView() throws Exception {
        keystore.erases = false;

        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();

        assertNotNull(keystore.eraseThread);
        assertTrue(keystore.eraseThread != Looper.getMainLooper().getThread());
        assertNull(activity.getBridge());
        for (View view : views(activity)) assertFalse(view.getClass().getName(), view instanceof WebView);
        assertNotNull(button(activity, R.string.startup_retry));
    }

    @Test
    public void failedJournalSyncKeepsBoundInstallationAndBridgeHeld() throws Exception {
        keystore.marker = InstallationContinuity.Marker.VALID;
        assertTrue(local.writeJournal(InstallationContinuity.Journal.RESETTING));
        DurableAppFiles.directorySync = (file) -> {
            if (file.getName().equals("installation-reset")) throw new java.io.IOException("sync failed");
        };

        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();
        assertNull(activity.getBridge());
        assertNull(keystore.eraseThread);
        assertTrue(app.getSharedPreferences("cap_sec", Context.MODE_PRIVATE).contains("traycer.credentials"));
        assertNotNull(button(activity, R.string.startup_retry));

        DurableAppFiles.directorySync = (file) -> {};
        keystore.erases = false;
        button(activity, R.string.startup_retry).performClick();
        finishWork();
        assertNotNull(keystore.eraseThread);
        assertNull(activity.getBridge());
    }

    @Test
    public void failedProfileDeletionKeepsTheBridgeHeldUntilCleanupSucceeds() throws Exception {
        assertTrue(RestorablePreferences.setAppearanceMode(app, "dark"));
        File profile = new File(app.getDataDir(), "app_webview");
        assertTrue(profile.mkdirs());
        InstallationContinuity.AppLocalState.treeDeletion = (path) -> false;

        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();
        assertNull(activity.getBridge());
        assertEquals(InstallationContinuity.Journal.APPEARANCE_READ, local.journal());
        assertTrue(profile.exists());
        assertNotNull(button(activity, R.string.startup_retry));

        InstallationContinuity.AppLocalState.treeDeletion = InstallationContinuity.AppLocalState::deleteTreeChecked;
        button(activity, R.string.startup_retry).performClick();
        runWorker();
        assertEquals(InstallationContinuity.Journal.DONE, local.journal());
        assertFalse(profile.exists());
        assertNull(activity.getBridge());
    }

    @Test
    public void tryAgainStartsAFreshBridgeOnceTheResetFinishes() throws Exception {
        keystore.erases = false;
        MainActivity held = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();

        keystore.erases = true;
        button(held, R.string.startup_retry).performClick();
        runWorker();

        // The recreated activity runs on the main looper and goes as far as
        // Capacitor's Bridge, whose web view Robolectric cannot load.
        UnsupportedOperationException reached =
            assertThrows(UnsupportedOperationException.class, () -> shadowOf(Looper.getMainLooper()).idle());
        assertTrue(Arrays.stream(reached.getStackTrace())
            .anyMatch((frame) -> frame.getClassName().equals("com.getcapacitor.Bridge")));
        assertTrue(held.isDestroyed());
        assertTrue(InstallationContinuity.ensure(app).ready);
    }

    @Test
    public void signInAgainBeginsAResetOfAnUnreadableInstallation() throws Exception {
        keystore.marker = InstallationContinuity.Marker.UNAVAILABLE;
        keystore.erases = false;
        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();
        assertEquals(InstallationContinuity.Journal.NONE, local.journal());

        button(activity, R.string.startup_sign_in_again).performClick();
        finishWork();

        assertEquals(InstallationContinuity.Journal.RESETTING, local.journal());
    }

    @Test
    public void anOldAppearanceModeSurvivesTheReset() throws Exception {
        assertTrue(new File(app.getDataDir(), "app_webview").mkdirs());
        MainActivity activity = Robolectric.buildActivity(MainActivity.class).setup().get();
        finishWork();

        ShadowActivity.IntentForResult started = shadowOf(activity).getNextStartedActivityForResult();
        assertEquals(LegacyAppearanceActivity.class.getName(), started.intent.getComponent().getClassName());
        assertEquals(MainActivity.LEGACY_APPEARANCE_REQUEST, started.requestCode);

        // The reset stops after the read, which leaves its journal to see.
        keystore.erases = false;
        shadowOf(activity).receiveResult(
            started.intent,
            Activity.RESULT_OK,
            new Intent().putExtra(LegacyAppearanceActivity.EXTRA_APPEARANCE_MODE, "dark")
                .putExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT, started.intent.getStringExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT))
        );
        finishWork();
        assertEquals("dark", RestorablePreferences.appearanceMode(app));
        assertEquals(InstallationContinuity.Journal.APPEARANCE_READ, local.journal());

        keystore.erases = true;
        button(activity, R.string.startup_retry).performClick();
        runWorker();

        assertEquals(InstallationContinuity.Journal.DONE, local.journal());
        assertEquals("dark", RestorablePreferences.appearanceMode(app));
        assertTrue(app.getSharedPreferences("cap_sec", Context.MODE_PRIVATE).getAll().isEmpty());
    }

    @Test
    public void aLinkThatArrivesWhileHeldIsKeptForTheBridge() throws Exception {
        keystore.erases = false;
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        Uri link = Uri.parse("traycer://auth/callback");

        controller.newIntent(new Intent(Intent.ACTION_VIEW, link));

        assertEquals(link, controller.get().getIntent().getData());
        finishWork();
    }

    @Test
    public void recreationDuringCleanupKeepsOneWorkerAndNoBridge() throws Exception {
        keystore.erases = false;
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        assertNull(controller.get().getBridge());
        assertEquals(1, work.size());

        controller.recreate();
        assertNull(controller.get().getBridge());
        assertEquals(1, work.size());
        finishWork();
        assertNotNull(button(controller.get(), R.string.startup_retry));
    }

    @Test
    public void appearanceResultArrivingDuringRetryIsNotDropped() throws Exception {
        assertTrue(new File(app.getDataDir(), "app_webview").mkdirs());
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        finishWork();
        ShadowActivity.IntentForResult started = shadowOf(controller.get()).getNextStartedActivityForResult();
        controller.recreate();
        MainActivity activity = controller.get();
        button(activity, R.string.startup_retry).performClick();
        shadowOf(activity).receiveResult(started.intent, Activity.RESULT_OK,
            new Intent().putExtra(LegacyAppearanceActivity.EXTRA_APPEARANCE_MODE, "dark")
                .putExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT, started.intent.getStringExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT)));
        keystore.erases = true;
        finishWork();
        assertEquals(1, work.size());
        keystore.erases = false;
        finishWork();
        assertEquals("dark", RestorablePreferences.appearanceMode(app));
        assertEquals(InstallationContinuity.Journal.APPEARANCE_READ, local.journal());
    }

    @Test
    public void anOlderReaderCannotOverwriteANewerAttempt() throws Exception {
        assertTrue(new File(app.getDataDir(), "app_webview").mkdirs());
        ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class).setup();
        finishWork();
        ShadowActivity.IntentForResult old = shadowOf(controller.get()).getNextStartedActivityForResult();
        controller.recreate();
        MainActivity activity = controller.get();
        button(activity, R.string.startup_retry).performClick();
        finishWork();
        ShadowActivity.IntentForResult current = shadowOf(activity).getNextStartedActivityForResult();

        shadowOf(activity).receiveResult(old.intent, Activity.RESULT_OK,
            new Intent().putExtra(LegacyAppearanceActivity.EXTRA_APPEARANCE_MODE, "light")
                .putExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT, old.intent.getStringExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT)));
        assertTrue(work.isEmpty());
        assertNull(RestorablePreferences.appearanceMode(app));

        keystore.erases = false;
        shadowOf(activity).receiveResult(current.intent, Activity.RESULT_OK,
            new Intent().putExtra(LegacyAppearanceActivity.EXTRA_APPEARANCE_MODE, "dark")
                .putExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT, current.intent.getStringExtra(LegacyAppearanceActivity.EXTRA_ATTEMPT)));
        finishWork();
        assertEquals("dark", RestorablePreferences.appearanceMode(app));
    }

    private void runWorker() {
        assertEquals(1, work.size());
        Runnable task = work.remove(0);
        Thread thread = new Thread(task);
        thread.start();
        try {
            thread.join();
        } catch (InterruptedException error) {
            throw new AssertionError(error);
        }
    }

    private void finishWork() {
        runWorker();
        shadowOf(Looper.getMainLooper()).idle();
    }

    private static Button button(Activity activity, int label) {
        for (View view : views(activity)) {
            if (view instanceof Button && activity.getString(label).contentEquals(((Button) view).getText())) {
                return (Button) view;
            }
        }
        throw new AssertionError("no button " + activity.getString(label));
    }

    private static List<View> views(Activity activity) {
        List<View> all = new ArrayList<>();
        all.add(activity.getWindow().getDecorView());
        for (int i = 0; i < all.size(); i++) {
            if (!(all.get(i) instanceof ViewGroup)) continue;
            ViewGroup group = (ViewGroup) all.get(i);
            for (int child = 0; child < group.getChildCount(); child++) all.add(group.getChildAt(child));
        }
        return all;
    }
}
