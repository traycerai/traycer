package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.function.Consumer;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Before;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** What the one backed-up preferences file admits. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class RestorablePreferencesTest {

    /** Ways a restored file can hold an appearance mode that is not a listed value. */
    private static final List<Consumer<SharedPreferences.Editor>> INVALID_MODES = Arrays.asList(
        editor -> editor.putString("appearanceMode", "DARK"),
        editor -> editor.putString("appearanceMode", "sepia"),
        editor -> editor.putInt("appearanceMode", 1)
    );

    private SharedPreferences preferences;

    private static final class CapturedCall extends PluginCall {
        final CountDownLatch completed = new CountDownLatch(1);
        CapturedCall(String method) { super(null, "test", "test", method, new JSObject()); }
        @Override public void resolve(JSObject result) { completed.countDown(); }
        @Override public void reject(String message) { completed.countDown(); }
        @Override public void reject(String message, Exception error) { completed.countDown(); }
    }

    @Before
    public void setUp() {
        DurableAppFiles.directorySync = (file) -> {};
        preferences = RuntimeEnvironment.getApplication()
            .getSharedPreferences(RestorablePreferences.FILE, Context.MODE_PRIVATE);
    }

    @After
    public void restoreDirectorySync() { DurableAppFiles.directorySync = DurableAppFiles::syncDirectory; }

    @Test
    public void blockedAppearanceDoesNotBlockAnotherNativePluginAndRemainsSerialized() throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger starts = new AtomicInteger();
        Context app = RuntimeEnvironment.getApplication();
        RestorablePreferencesPlugin appearance = new RestorablePreferencesPlugin() {
            @Override public Context getContext() {
                starts.incrementAndGet();
                entered.countDown();
                try {
                    if (!release.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("test timeout");
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(error);
                }
                return app;
            }
        };
        CapturedCall first = new CapturedCall("read");
        CapturedCall second = new CapturedCall("read");
        CapturedCall auth = new CapturedCall("open");
        ExecutorService bridgeHandler = Executors.newSingleThreadExecutor();
        try {
            bridgeHandler.execute(() -> appearance.read(first));
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            bridgeHandler.execute(() -> appearance.read(second));
            bridgeHandler.execute(() -> new AuthSessionPlugin().open(auth));
            assertTrue("auth validation should run while appearance is held", auth.completed.await(2, TimeUnit.SECONDS));
            assertEquals(1, starts.get());
            assertEquals(1, first.completed.getCount());
        } finally {
            release.countDown();
            bridgeHandler.shutdownNow();
        }
        assertTrue(first.completed.await(2, TimeUnit.SECONDS));
        assertTrue(second.completed.await(2, TimeUnit.SECONDS));
        assertEquals(2, starts.get());
    }

    @Test
    public void anUnlistedStoredModeIsNeitherReadNorKept() throws Exception {
        for (Consumer<SharedPreferences.Editor> store : INVALID_MODES) {
            SharedPreferences.Editor editor = preferences.edit().clear();
            store.accept(editor);
            assertTrue(editor.commit());
            Object stored = preferences.getAll().get("appearanceMode");

            assertNull("read " + stored, RestorablePreferences.appearanceMode(RuntimeEnvironment.getApplication()));
            assertEquals(RestorablePreferences.Result.CLEAN, RestorablePreferences.sanitize(RuntimeEnvironment.getApplication()));
            assertNull("kept " + stored, RestorablePreferences.appearanceMode(RuntimeEnvironment.getApplication()));
        }
    }

    @Test
    public void sanitizingKeepsOnlyTheListedMode() throws Exception {
        assertTrue(preferences.edit()
            .putString("appearanceMode", "light")
            .putString("traycer.credentials", "secret")
            .putBoolean("signedIn", true)
            .commit());

        assertEquals(RestorablePreferences.Result.CLEAN, RestorablePreferences.sanitize(RuntimeEnvironment.getApplication()));

        assertEquals("light", RestorablePreferences.appearanceMode(RuntimeEnvironment.getApplication()));
        File file = new File(new File(RuntimeEnvironment.getApplication().getDataDir(), "shared_prefs"), RestorablePreferences.FILE + ".xml");
        assertEquals("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map><string name=\"appearanceMode\">light</string></map>\n", new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    @Test
    public void sanitizingSkipsNestedUnknownFieldsWithoutLosingAppearance() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        File file = new File(new File(context.getDataDir(), "shared_prefs"), RestorablePreferences.FILE + ".xml");
        Files.createDirectories(file.toPath().getParent());
        Files.write(file.toPath(), "<map><string name=\"appearanceMode\">dark</string><set name=\"unknown\"><string>secret</string></set></map>".getBytes(StandardCharsets.UTF_8));
        assertEquals(RestorablePreferences.Result.CLEAN, RestorablePreferences.sanitize(context));
        assertEquals("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map><string name=\"appearanceMode\">dark</string></map>\n", new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    @Test
    public void unreadableRecoveryFileDoesNotReplaceTheSelectedFile() throws Exception {
        assertTrue(preferences.edit().putString("appearanceMode", "dark").commit());
        Context context = RuntimeEnvironment.getApplication();
        File primary = new File(new File(context.getDataDir(), "shared_prefs"), RestorablePreferences.FILE + ".xml");
        File backup = new File(primary.getPath() + ".bak");
        byte[] old = Files.readAllBytes(primary.toPath());
        byte[] malformed = "<map><string".getBytes(StandardCharsets.UTF_8);
        Files.write(backup.toPath(), malformed);

        assertEquals(RestorablePreferences.Result.MALFORMED, RestorablePreferences.sanitize(context));
        assertTrue(Arrays.equals(old, Files.readAllBytes(primary.toPath())));
        assertTrue(Arrays.equals(malformed, Files.readAllBytes(backup.toPath())));
    }

    @Test
    public void onlyAListedModeIsWrittenAndItReplacesTheFile() throws Exception {
        assertTrue(preferences.edit().putString("unknown", "value").commit());

        assertFalse(RestorablePreferences.setAppearanceMode(RuntimeEnvironment.getApplication(), "DARK"));
        assertEquals(Collections.singletonMap("unknown", "value"), preferences.getAll());

        assertTrue(RestorablePreferences.setAppearanceMode(RuntimeEnvironment.getApplication(), "dark"));
        assertEquals("dark", RestorablePreferences.appearanceMode(RuntimeEnvironment.getApplication()));
    }
}
