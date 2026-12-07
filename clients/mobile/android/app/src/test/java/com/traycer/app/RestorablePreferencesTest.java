package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.function.Consumer;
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

    @Before
    public void setUp() {
        DurableAppFiles.directorySync = (file) -> {};
        preferences = RuntimeEnvironment.getApplication()
            .getSharedPreferences(RestorablePreferences.FILE, Context.MODE_PRIVATE);
    }

    @After
    public void restoreDirectorySync() { DurableAppFiles.directorySync = DurableAppFiles::syncDirectory; }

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
