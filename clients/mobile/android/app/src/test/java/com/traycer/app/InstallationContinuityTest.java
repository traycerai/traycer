package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * InstallationContinuity's decision through its Binding, StoredSignIn and
 * LocalState seams, the stored sign-in's format, and AppLocalState on an
 * application context. KeystoreBinding and SecureStorageSignIn.check need the
 * AndroidKeyStore provider, which the JVM does not have.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class InstallationContinuityTest {

    /** All three seams, logging every call in order; the call named `failing` reports failure. */
    private static final class Installation
        implements InstallationContinuity.Binding, InstallationContinuity.StoredSignIn, InstallationContinuity.LocalState {

        InstallationContinuity.Journal journal = InstallationContinuity.Journal.NONE;
        InstallationContinuity.Marker marker = InstallationContinuity.Marker.INVALID;
        InstallationContinuity.SignIn signIn = InstallationContinuity.SignIn.DOES_NOT_OPEN;
        boolean needsLegacyAppearance;
        String failing;
        final List<String> calls = new ArrayList<>();

        InstallationContinuity.Outcome decide() {
            calls.clear();
            return InstallationContinuity.decide(this, this, this);
        }

        private boolean step(String name) {
            calls.add(name);
            return !name.equals(failing);
        }

        @Override
        public InstallationContinuity.Marker read() {
            step("marker");
            return marker;
        }

        @Override
        public boolean erase() {
            return step("erase");
        }

        @Override
        public boolean enroll() {
            return step("enroll");
        }

        @Override
        public InstallationContinuity.SignIn check() {
            step("signIn");
            return signIn;
        }

        @Override
        public InstallationContinuity.Journal journal() {
            step("journal");
            return journal;
        }

        @Override
        public boolean writeJournal(InstallationContinuity.Journal state) {
            return step("write " + state);
        }

        @Override
        public boolean endJournal() {
            return step("endJournal");
        }

        @Override
        public boolean clearCredentials() {
            return step("clearCredentials");
        }

        @Override
        public boolean needsLegacyAppearance() {
            step("needsLegacyAppearance");
            return needsLegacyAppearance;
        }

        @Override
        public boolean clearWebData() {
            return step("clearWebData");
        }
    }

    /** A whole reset begun by a marker that fails. */
    private static final List<String> RESET_FROM_INVALID_MARKER = Arrays.asList(
        "journal", "marker", "write RESETTING", "erase", "clearCredentials", "needsLegacyAppearance",
        "write APPEARANCE_READ", "clearWebData", "write CLEARED", "enroll", "endJournal"
    );

    @Test
    public void aVerifiedMarkerTouchesNothing() throws Exception {
        Installation installation = new Installation();
        installation.marker = InstallationContinuity.Marker.VALID;

        assertEquals(InstallationContinuity.Outcome.BOUND, installation.decide());
        assertEquals(Arrays.asList("journal", "marker"), installation.calls);
    }

    @Test
    public void whatCannotBeReadNowHoldsTheStartAndDeletesNothing() throws Exception {
        Installation journal = new Installation();
        journal.journal = InstallationContinuity.Journal.UNAVAILABLE;
        assertEquals(InstallationContinuity.Outcome.UNAVAILABLE, journal.decide());
        assertEquals(Arrays.asList("journal"), journal.calls);

        Installation marker = new Installation();
        marker.marker = InstallationContinuity.Marker.UNAVAILABLE;
        assertEquals(InstallationContinuity.Outcome.UNAVAILABLE, marker.decide());
        assertEquals(Arrays.asList("journal", "marker"), marker.calls);

        Installation signIn = new Installation();
        signIn.marker = InstallationContinuity.Marker.ABSENT;
        signIn.signIn = InstallationContinuity.SignIn.UNAVAILABLE;
        assertEquals(InstallationContinuity.Outcome.UNAVAILABLE, signIn.decide());
        assertEquals(Arrays.asList("journal", "marker", "signIn"), signIn.calls);
    }

    @Test
    public void noMarkerAndASignInThatOpensHereIsKeptAndBound() throws Exception {
        Installation installation = new Installation();
        installation.marker = InstallationContinuity.Marker.ABSENT;
        installation.signIn = InstallationContinuity.SignIn.OPENS;

        assertEquals(InstallationContinuity.Outcome.CONTINUED, installation.decide());
        assertEquals(Arrays.asList("journal", "marker", "signIn", "enroll"), installation.calls);
    }

    @Test
    public void anUnboundLegacyCredentialCannotStartWhenEnrollmentFails() throws Exception {
        Installation installation = new Installation();
        installation.marker = InstallationContinuity.Marker.ABSENT;
        installation.signIn = InstallationContinuity.SignIn.OPENS;
        installation.failing = "enroll";

        assertEquals(InstallationContinuity.Outcome.UNAVAILABLE, installation.decide());
        assertEquals(Arrays.asList("journal", "marker", "signIn", "enroll"), installation.calls);
    }

    @Test
    public void noMarkerAndNoSignInThatOpensHereResets() throws Exception {
        Installation installation = new Installation();
        installation.marker = InstallationContinuity.Marker.ABSENT;

        assertEquals(InstallationContinuity.Outcome.RESET, installation.decide());
        assertEquals(
            Arrays.asList(
                "journal", "marker", "signIn", "write RESETTING", "erase", "clearCredentials",
                "needsLegacyAppearance", "write APPEARANCE_READ", "clearWebData", "write CLEARED", "enroll", "endJournal"
            ),
            installation.calls
        );
    }

    @Test
    public void aMarkerThatFailsResetsWithoutConsultingTheSignIn() throws Exception {
        Installation installation = new Installation();
        installation.signIn = InstallationContinuity.SignIn.OPENS;

        assertEquals(InstallationContinuity.Outcome.RESET, installation.decide());
        assertEquals(RESET_FROM_INVALID_MARKER, installation.calls);
    }

    @Test
    public void anOldAppearanceModeIsReadBeforeWebDataIsDeleted() throws Exception {
        Installation installation = new Installation();
        installation.needsLegacyAppearance = true;

        assertEquals(InstallationContinuity.Outcome.LEGACY_APPEARANCE, installation.decide());
        assertEquals(
            RESET_FROM_INVALID_MARKER.subList(0, RESET_FROM_INVALID_MARKER.indexOf("write APPEARANCE_READ")),
            installation.calls
        );
    }

    @Test
    public void aResetUnderWayResumesWithoutReadingTheMarkerOrSignIn() throws Exception {
        Installation installation = new Installation();
        installation.journal = InstallationContinuity.Journal.RESETTING;
        installation.marker = InstallationContinuity.Marker.VALID;

        assertEquals(InstallationContinuity.Outcome.RESET, installation.decide());
        assertEquals(
            Arrays.asList(
                "journal", "erase", "clearCredentials", "needsLegacyAppearance", "write APPEARANCE_READ", "clearWebData",
                "write CLEARED", "enroll", "endJournal"
            ),
            installation.calls
        );
    }

    @Test
    public void anAppearanceModeAlreadyReadIsNotAskedForAgain() throws Exception {
        Installation installation = new Installation();
        installation.journal = InstallationContinuity.Journal.APPEARANCE_READ;
        installation.needsLegacyAppearance = true;

        assertEquals(InstallationContinuity.Outcome.RESET, installation.decide());
        assertEquals(
            Arrays.asList("journal", "erase", "clearCredentials", "clearWebData", "write CLEARED", "enroll", "endJournal"),
            installation.calls
        );
    }

    @Test
    public void afterTheDeletionsOnlyBindingIsLeft() throws Exception {
        Installation installation = new Installation();
        installation.journal = InstallationContinuity.Journal.CLEARED;

        assertEquals(InstallationContinuity.Outcome.RESET, installation.decide());
        assertEquals(Arrays.asList("journal", "clearCredentials", "enroll", "endJournal"), installation.calls);

        installation.failing = "enroll";
        assertEquals(InstallationContinuity.Outcome.UNAVAILABLE, installation.decide());
        assertEquals(Arrays.asList("journal", "clearCredentials", "enroll"), installation.calls);

        installation.failing = "endJournal";
        assertEquals(InstallationContinuity.Outcome.INCOMPLETE, installation.decide());
        assertEquals(Arrays.asList("journal", "clearCredentials", "enroll", "endJournal"), installation.calls);
    }

    @Test
    public void aFailedStepStopsTheResetThere() throws Exception {
        for (String failing : Arrays.asList(
            "write RESETTING", "erase", "clearCredentials", "clearWebData", "write CLEARED"
        )) {
            Installation installation = new Installation();
            installation.failing = failing;

            assertEquals(failing, InstallationContinuity.Outcome.INCOMPLETE, installation.decide());
            assertEquals(
                RESET_FROM_INVALID_MARKER.subList(0, RESET_FROM_INVALID_MARKER.indexOf(failing) + 1),
                installation.calls
            );
        }
    }

    @Test
    public void aStoredSignInOpensOnlyUnderItsOwnKeyAndWhole() throws Exception {
        KeyPair own = rsaKeyPair();
        String credential = credential().put("token", "t".repeat(600)).toString();
        byte[] ciphertext = encryptAsThePlugin(own, credential.getBytes(StandardCharsets.UTF_8));

        String opened = new String(
            InstallationContinuity.SecureStorageSignIn.decryptBlocks(own.getPrivate(), ciphertext, 256),
            StandardCharsets.UTF_8
        );

        assertEquals(credential, opened);
        assertTrue(InstallationContinuity.SecureStorageSignIn.isCredential(opened));
        assertThrows(BadPaddingException.class, () ->
            InstallationContinuity.SecureStorageSignIn.decryptBlocks(rsaKeyPair().getPrivate(), ciphertext, 256));
        assertThrows(IllegalBlockSizeException.class, () ->
            InstallationContinuity.SecureStorageSignIn.decryptBlocks(
                own.getPrivate(), Arrays.copyOf(ciphertext, ciphertext.length - 1), 256));
    }

    @Test
    public void appOwnedEncryptionKeepsLegacyCiphertextCompatibility() throws Exception {
        KeyPair pair = rsaKeyPair();
        byte[] plain = credential().put("token", "t".repeat(600)).toString().getBytes(StandardCharsets.UTF_8);
        byte[] encrypted = AndroidSecureStoragePlugin.encrypt(pair.getPublic(), plain);
        byte[] decoded = InstallationContinuity.SecureStorageSignIn.decryptBlocks(pair.getPrivate(), encrypted, 256);
        assertTrue(Arrays.equals(plain, decoded));
        assertThrows(BadPaddingException.class, () ->
            InstallationContinuity.SecureStorageSignIn.decryptBlocks(rsaKeyPair().getPrivate(), encrypted, 256));
    }

    @Test
    public void onlyAWholeCredentialCountsAsASignIn() throws JSONException {
        JSONObject preCutover = new JSONObject().put("token", "access").put("refreshToken", "refresh");
        JSONObject emptyToken = credential().put("token", "");
        JSONObject noEmail = credential();
        noEmail.getJSONObject("user").remove("email");

        for (JSONObject stored : Arrays.asList(preCutover, emptyToken, noEmail)) {
            assertFalse(stored.toString(), InstallationContinuity.SecureStorageSignIn.isCredential(stored.toString()));
        }
    }

    @Test
    public void secureStoreReadsLegacyBackupAndDoesNotAcknowledgeStaleSignOut() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        store(context, "cap_sec", "traycer.credentials", "encrypted-value");
        File file = new File(new File(context.getDataDir(), "shared_prefs"), "cap_sec.xml");
        File backup = new File(file.getPath() + ".bak");
        Files.copy(file.toPath(), backup.toPath());
        Files.write(file.toPath(), "<map><string name=\"traycer.credentials\">newer-value</string></map>".getBytes(StandardCharsets.UTF_8));

        Map<String, Object> stored = CheckedSecurePreferences.read(context);
        assertEquals("encrypted-value", stored.get("traycer.credentials"));
        stored.remove("traycer.credentials");
        CheckedSecurePreferences.write(context, stored);
        assertFalse(backup.exists());
        assertFalse(CheckedSecurePreferences.read(context).containsKey("traycer.credentials"));
    }

    @Test
    public void credentialCleanupRemovesPrimaryBackupAndStaging() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        store(context, "cap_sec", "traycer.credentials", "encrypted-value");
        File file = new File(new File(context.getDataDir(), "shared_prefs"), "cap_sec.xml");
        File backup = new File(file.getPath() + ".bak");
        File staged = new File(file.getPath() + ".new");
        Files.copy(file.toPath(), backup.toPath());
        Files.copy(file.toPath(), staged.toPath());

        assertTrue(new InstallationContinuity.AppLocalState(context).clearCredentials());
        assertTrue(DurableAppFiles.absent(file));
        assertFalse(file.exists());
        assertFalse(backup.exists());
        assertFalse(staged.exists());
    }

    @Test
    public void theResetJournalReadsBackAndAnythingElseRestartsTheReset() throws IOException {
        Context context = RuntimeEnvironment.getApplication();
        InstallationContinuity.AppLocalState local = new InstallationContinuity.AppLocalState(context);

        for (InstallationContinuity.Journal state : Arrays.asList(
            InstallationContinuity.Journal.RESETTING,
            InstallationContinuity.Journal.APPEARANCE_READ,
            InstallationContinuity.Journal.CLEARED
        )) {
            assertTrue(local.writeJournal(state));
            assertEquals(state, local.journal());
        }
        Files.write(
            new File(context.getNoBackupFilesDir(), "installation-reset").toPath(),
            "CLEA".getBytes(StandardCharsets.UTF_8)
        );
        assertEquals(InstallationContinuity.Journal.RESETTING, local.journal());
        assertTrue(local.endJournal());
        assertEquals(InstallationContinuity.Journal.NONE, local.journal());
    }

    @Test
    public void clearingCredentialsRemovesTheSecureStorage() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        store(context, "cap_sec", "traycer.credentials", "ciphertext");

        assertTrue(new InstallationContinuity.AppLocalState(context).clearCredentials());

        assertTrue(CheckedSecurePreferences.read(context).isEmpty());
    }

    @Test
    public void clearingWebDataLeavesThePreferences() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        store(context, RestorablePreferences.FILE, "appearanceMode", "dark");
        store(context, "unrelated", "key", "value");
        List<File> webData = Arrays.asList(
            new File(context.getDataDir(), "app_webview"),
            new File(context.getDataDir(), "app_webview_hostpage"),
            new File(context.getCacheDir(), "WebView"),
            new File(context.getCacheDir(), "org.chromium.android_webview_hostpage")
        );
        for (File root : webData) {
            File profile = new File(root, "Default");
            assertTrue(profile.mkdirs());
            assertTrue(new File(profile, "data").createNewFile());
        }

        assertTrue(new InstallationContinuity.AppLocalState(context).clearWebData());

        for (File root : webData) assertFalse(root.getPath(), root.exists());
        assertEquals("dark", RestorablePreferences.appearanceMode(context));
        assertEquals("value", context.getSharedPreferences("unrelated", Context.MODE_PRIVATE).getString("key", null));
    }

    @Test
    public void aLiveWebViewOwnerPreventsDeletion() throws IOException {
        Context context = RuntimeEnvironment.getApplication();
        File data = new File(context.getDataDir(), "app_webview");
        assertTrue(data.mkdirs());
        try (WebViewDataLease owner = WebViewDataLease.tryAcquire(context, "appearance")) {
            assertTrue(owner != null);
            assertFalse(new InstallationContinuity.AppLocalState(context).clearWebData());
            assertTrue(data.exists());
        }
        assertTrue(new InstallationContinuity.AppLocalState(context).clearWebData());
        assertFalse(data.exists());
    }

    @Test
    public void anOldAppearanceModeIsSoughtOnlyWithOldWebDataAndNoStoredMode() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        InstallationContinuity.AppLocalState local = new InstallationContinuity.AppLocalState(context);
        assertFalse(local.needsLegacyAppearance());

        assertTrue(new File(context.getDataDir(), "app_webview").mkdirs());
        assertTrue(local.needsLegacyAppearance());

        store(context, RestorablePreferences.FILE, "appearanceMode", "light");
        assertFalse(local.needsLegacyAppearance());
    }

    @Test
    public void theOldWebDataIsReadOnlyDuringAResetWithTheSignInGone() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        InstallationContinuity.AppLocalState local = new InstallationContinuity.AppLocalState(context);
        assertFalse(InstallationContinuity.awaitsLegacyAppearance(context));

        assertTrue(local.writeJournal(InstallationContinuity.Journal.RESETTING));
        assertTrue(InstallationContinuity.awaitsLegacyAppearance(context));

        store(context, "cap_sec", "traycer.credentials", "ciphertext");
        assertFalse(InstallationContinuity.awaitsLegacyAppearance(context));
    }

    private static void store(Context context, String file, String key, String value) {
        assertTrue(context.getSharedPreferences(file, Context.MODE_PRIVATE).edit().putString(key, value).commit());
    }

    private static JSONObject credential() throws JSONException {
        return new JSONObject()
            .put("token", "access")
            .put("refreshToken", "refresh")
            .put("savedAt", "2026-01-01T00:00:00.000Z")
            .put("user", new JSONObject().put("id", "user-1").put("email", "a@example.test").put("name", "A"));
    }

    private static KeyPair rsaKeyPair() throws GeneralSecurityException {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        return generator.generateKeyPair();
    }

    /** capacitor-secure-storage-plugin 0.13.0: 245-byte chunks, each its own PKCS#1 block, concatenated. */
    private static byte[] encryptAsThePlugin(KeyPair pair, byte[] plain) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding");
        cipher.init(Cipher.ENCRYPT_MODE, pair.getPublic());
        ByteArrayOutputStream ciphertext = new ByteArrayOutputStream();
        for (int at = 0; at < plain.length; at += 245) {
            byte[] block = cipher.doFinal(plain, at, Math.min(245, plain.length - at));
            ciphertext.write(block, 0, block.length);
        }
        return ciphertext.toByteArray();
    }
}
