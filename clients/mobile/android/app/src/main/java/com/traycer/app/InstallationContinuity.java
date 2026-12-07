package com.traycer.app;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Process;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.FileVisitResult;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.GeneralSecurityException;
import java.security.Key;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.interfaces.RSAPublicKey;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Whether this installation may start the Capacitor bridge, decided in
 * MainActivity before it creates a web view or loads a plugin, and so before
 * native code or the page reads a credential or web view data.
 *
 * An installation is bound by an HMAC key generated in the Android Keystore,
 * which never leaves the device, and a marker in the no-backup folder holding
 * a nonce and its tag under that key. No backup, restore or device transfer
 * carries either. A bound installation starts as it is.
 *
 * Anything else is reset first: the stored sign-in and host tokens (`cap_sec`)
 * and every web view's data are deleted, and only then is the installation
 * bound. A journal in the no-backup folder records a reset from its first step
 * to its last, so a start after process loss or a failed step finishes the
 * reset rather than reading what it left. The restorable preferences file is
 * kept, and is never evidence of anything here.
 *
 * Two exceptions keep a sign-in or a preference:
 * - An installation from before the marker keeps its sign-in when the stored
 *   credential decrypts under the secure-storage plugin's RSA key in this
 *   device's Keystore, read here without the plugin, and has a credential's
 *   shape. A restore or transfer brings the ciphertext but never that key.
 * - An installation from before the restorable preferences file, reset with
 *   its web view data still present, first has its appearance mode read out of
 *   that data by LegacyAppearanceActivity, in its own process, after the
 *   sign-in is already deleted.
 *
 * A Keystore or file that cannot be read now is not proof of anything: the
 * start is held, with nothing deleted, until a retry or the person's choice to
 * sign in again. The push binding's journal (`no_backup/push-binding.json`) is
 * left alone: it is this device's own, and its jobs only send the sign-out
 * removals it already holds.
 */
final class InstallationContinuity {

    private static final String TAG = "InstallationContinuity";

    enum Outcome {
        /** The marker verified: nothing was touched. */
        BOUND(true),
        /** No marker, and the stored sign-in opens on this device only: kept, and bound. */
        CONTINUED(true),
        /** Sign-in, host tokens and web view data deleted; bound, or binding on a later start. */
        RESET(true),
        /** The Keystore or the binding's files cannot be read now. Nothing was deleted. */
        UNAVAILABLE(false),
        /** A reset step failed. The journal makes the next attempt finish it. */
        INCOMPLETE(false),
        /** The reset waits for LegacyAppearanceActivity to read the old appearance mode. */
        LEGACY_APPEARANCE(false),
        MALFORMED_APPEARANCE(false);

        final boolean ready;

        Outcome(boolean ready) {
            this.ready = ready;
        }
    }

    enum Marker {
        VALID,
        /** There is no marker file. */
        ABSENT,
        /** A marker that does not verify under the key, or whose key is gone. */
        INVALID,
        /** The marker or the Keystore cannot be read now. */
        UNAVAILABLE,
    }

    enum SignIn {
        OPENS,
        /** None stored, or one that does not open under this device's key or is not a credential. */
        DOES_NOT_OPEN,
        /** The Keystore cannot be read now. */
        UNAVAILABLE,
    }

    enum Journal {
        NONE,
        /** A reset has begun. */
        RESETTING,
        /** A reset has begun, and the old appearance mode has been read or given up. */
        APPEARANCE_READ,
        /** A reset's deletions are done; only binding is left. */
        CLEARED,
        /** A reset finished and its marker is authoritative. */
        DONE,
        UNAVAILABLE,
    }

    /** This installation's Keystore key and no-backup marker. */
    interface Binding {
        Marker read();

        /** Deletes the marker. Whether it is gone. */
        boolean erase();

        /** Replaces the key and marker. Whether both are now durable. */
        boolean enroll();
    }

    interface StoredSignIn {
        SignIn check();
    }

    interface LocalState {
        Journal journal();

        boolean writeJournal(Journal journal);

        /** Durably records that reset is complete. */
        boolean endJournal();

        /** Deletes the stored sign-in and host tokens. Whether they are gone. */
        boolean clearCredentials();

        /** Whether web view data from before the restorable preferences file may hold the appearance mode. */
        boolean needsLegacyAppearance();

        /** Stops the processes that own web view data, then deletes it all. Whether none is left. */
        boolean clearWebData();
    }

    interface Seams {
        Binding binding();

        StoredSignIn signIn();

        LocalState local();
    }

    interface SeamsFactory {
        Seams create(Context app);
    }

    /** The Android seams; JVM tests put their own here. */
    static SeamsFactory seams = AndroidSeams::new;

    /**
     * The ready outcome and the application it was decided for. Once the bridge
     * has run, this process has a live web view, so nothing may decide a reset
     * that deletes its data: the outcome is kept for the application's life.
     */
    private static Context readyApp;
    private static Outcome ready;

    private InstallationContinuity() {}

    /** The outcome for this process. A ready outcome is kept; anything else is decided again on the next call. */
    static synchronized Outcome ensure(Context context) {
        Context app = context.getApplicationContext();
        if (readyApp == app) return ready;
        RestorablePreferences.Result preferenceResult = RestorablePreferences.sanitize(app);
        if (preferenceResult == RestorablePreferences.Result.MALFORMED) return Outcome.MALFORMED_APPEARANCE;
        if (preferenceResult == RestorablePreferences.Result.UNAVAILABLE) return Outcome.INCOMPLETE;
        Seams s = seams.create(app);
        Outcome outcome = decide(s.binding(), s.signIn(), s.local());
        Log.i(TAG, "installation continuity: " + outcome);
        if (outcome.ready) {
            readyApp = app;
            ready = outcome;
        }
        return outcome;
    }

    /** The person chose to sign in again over waiting for an unreadable Keystore. */
    static synchronized boolean beginReset(Context context) {
        Context app = context.getApplicationContext();
        if (readyApp == app) return false;
        LocalState local = seams.create(app).local();
        Journal journal = local.journal();
        if (journal == Journal.UNAVAILABLE) return false;
        return (journal != Journal.NONE && journal != Journal.DONE) || local.writeJournal(Journal.RESETTING);
    }

    /**
     * What LegacyAppearanceActivity read, or null when it read nothing or the
     * person chose to go on without it. Kept only while a reset is waiting for
     * it, only when listed, and only when no appearance mode is stored yet.
     */
    static synchronized boolean recordLegacyAppearance(Context context, String mode) {
        Context app = context.getApplicationContext();
        LocalState local = seams.create(app).local();
        Journal journal = local.journal();
        if (journal == Journal.UNAVAILABLE) return false;
        if (journal != Journal.RESETTING) return true;
        try {
            if (RestorablePreferences.appearanceMode(app) == null && RestorablePreferences.isAppearanceMode(mode)) {
                if (!RestorablePreferences.setAppearanceMode(app, mode)) return false;
            }
        } catch (IOException | org.xmlpull.v1.XmlPullParserException error) {
            return false;
        }
        return local.writeJournal(Journal.APPEARANCE_READ);
    }

    /** For LegacyAppearanceActivity's own process: a reset is waiting for it, and the sign-in is already gone. */
    static boolean awaitsLegacyAppearance(Context context) {
        Context app = context.getApplicationContext();
        if (seams.create(app).local().journal() != Journal.RESETTING) return false;
        return DurableAppFiles.absent(new File(new File(app.getDataDir(), "shared_prefs"), AppLocalState.SECURE_STORAGE + ".xml"));
    }

    static Outcome decide(Binding binding, StoredSignIn signIn, LocalState local) {
        Journal journal = local.journal();
        switch (journal) {
            case UNAVAILABLE:
                return Outcome.UNAVAILABLE;
            case CLEARED:
                if (!local.clearCredentials() || !local.clearWebData()) return Outcome.INCOMPLETE;
                return bind(binding, local);
            case DONE:
                Marker finished = binding.read();
                if (finished == Marker.VALID) {
                    return local.writeJournal(Journal.DONE) ? Outcome.BOUND : Outcome.INCOMPLETE;
                }
                if (finished == Marker.UNAVAILABLE) return Outcome.UNAVAILABLE;
                // An invalid marker requires the same reset as an unbound install.
                if (!local.writeJournal(Journal.RESETTING)) return Outcome.INCOMPLETE;
                journal = Journal.RESETTING;
                break;
            case NONE:
                Marker marker = binding.read();
                if (marker == Marker.VALID) return Outcome.BOUND;
                if (marker == Marker.UNAVAILABLE) return Outcome.UNAVAILABLE;
                if (marker == Marker.ABSENT) {
                    SignIn kept = signIn.check();
                    if (kept == SignIn.UNAVAILABLE) return Outcome.UNAVAILABLE;
                    if (kept == SignIn.OPENS) {
                        // An enroll that fails is retried next start, through this same check.
                        return binding.enroll() ? Outcome.CONTINUED : Outcome.UNAVAILABLE;
                    }
                }
                if (!local.writeJournal(Journal.RESETTING)) return Outcome.INCOMPLETE;
                journal = Journal.RESETTING;
                break;
            default:
                break;
        }
        // A prior rename can be visible even when its directory sync failed.
        // Reaffirm the active reset phase before any destructive operation.
        if (!local.writeJournal(journal)) return Outcome.INCOMPLETE;
        if (!binding.erase() || !local.clearCredentials()) return Outcome.INCOMPLETE;
        if (journal == Journal.RESETTING) {
            if (local.needsLegacyAppearance()) return Outcome.LEGACY_APPEARANCE;
            if (!local.writeJournal(Journal.APPEARANCE_READ)) return Outcome.INCOMPLETE;
        }
        if (!local.clearWebData() || !local.writeJournal(Journal.CLEARED)) return Outcome.INCOMPLETE;
        return bind(binding, local);
    }

    /**
     * Ends a reset whose deletions are done. A failed enroll keeps the journal
     * at CLEARED, so the next start rechecks cleanup and retries binding.
     */
    private static Outcome bind(Binding binding, LocalState local) {
        if (!binding.enroll()) return Outcome.UNAVAILABLE;
        return local.endJournal() ? Outcome.RESET : Outcome.INCOMPLETE;
    }

    /**
     * Whether a host page may open in its own process: not while a reset is
     * under way, and not on an installation whose marker fails or cannot be
     * read. MainActivity starts the bridge that opens host pages only once
     * ready, so this holds a page off a reset it would race.
     */
    static boolean admitsHostPage(Context context) {
        Seams s = seams.create(context.getApplicationContext());
        Journal journal = s.local().journal();
        if (journal != Journal.NONE && journal != Journal.DONE) return false;
        return s.binding().read() == Marker.VALID;
    }

    static final class AndroidSeams implements Seams {

        private final Context app;

        AndroidSeams(Context app) {
            this.app = app;
        }

        @Override
        public Binding binding() {
            return new KeystoreBinding(app);
        }

        @Override
        public StoredSignIn signIn() {
            return new SecureStorageSignIn(app);
        }

        @Override
        public LocalState local() {
            return new AppLocalState(app);
        }
    }

    static final class KeystoreBinding implements Binding {

        private static final String ALIAS = "installation-continuity";
        private static final String MAC = "HmacSHA256";
        private static final int NONCE_BYTES = 32;

        private final File marker;

        KeystoreBinding(Context context) {
            this.marker = new File(context.getNoBackupFilesDir(), "installation-continuity");
        }

        @Override
        public Marker read() {
            byte[] bytes;
            try {
                bytes = new PushBindingAndroid.FileDisk(marker).read();
            } catch (IOException error) {
                return Marker.UNAVAILABLE;
            }
            if (bytes == null) return Marker.ABSENT;
            byte[] nonce;
            byte[] tag;
            try {
                String text = new String(bytes, StandardCharsets.UTF_8);
                int colon = text.indexOf(':');
                if (colon < 0) return Marker.INVALID;
                Base64.Decoder decoder = Base64.getDecoder();
                nonce = decoder.decode(text.substring(0, colon));
                tag = decoder.decode(text.substring(colon + 1));
            } catch (IllegalArgumentException error) {
                return Marker.INVALID;
            }
            try {
                KeyStore keyStore = keyStore();
                // Android's provider can report a service failure as an absent alias.
                if (!keyStore.containsAlias(ALIAS)) return Marker.UNAVAILABLE;
                Key key = keyStore.getKey(ALIAS, null);
                if (key == null) return Marker.UNAVAILABLE;
                return MessageDigest.isEqual(tag, mac(key, nonce)) ? Marker.VALID : Marker.INVALID;
            } catch (KeyPermanentlyInvalidatedException error) {
                return Marker.INVALID;
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                return Marker.UNAVAILABLE;
            }
        }

        @Override
        public boolean erase() {
            try {
                Files.deleteIfExists(marker.toPath());
                return true;
            } catch (IOException error) {
                return false;
            }
        }

        @Override
        public boolean enroll() {
            // The marker goes first, so an enroll that fails part way leaves no
            // marker rather than one that never verifies.
            if (!erase()) return false;
            try {
                KeyStore keyStore = keyStore();
                if (keyStore.containsAlias(ALIAS)) keyStore.deleteEntry(ALIAS);
                KeyGenerator generator = KeyGenerator.getInstance(MAC, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN).build());
                Key key = generator.generateKey();
                byte[] nonce = new byte[NONCE_BYTES];
                new SecureRandom().nextBytes(nonce);
                Base64.Encoder encoder = Base64.getEncoder();
                String text = encoder.encodeToString(nonce) + ":" + encoder.encodeToString(mac(key, nonce));
                new PushBindingAndroid.FileDisk(marker).write(text.getBytes(StandardCharsets.UTF_8));
                DurableAppFiles.syncParent(marker);
                return true;
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                Log.w(TAG, "installation binding not enrolled", error);
                return false;
            }
        }

        private static byte[] mac(Key key, byte[] nonce) throws GeneralSecurityException {
            Mac mac = Mac.getInstance(MAC);
            mac.init(key);
            return mac.doFinal(nonce);
        }
    }

    /**
     * The sign-in capacitor-secure-storage-plugin keeps for the token store
     * (src/mobile-runner-host.ts): an item of its `cap_sec` preferences,
     * base64 of RSA/ECB/PKCS1Padding blocks under its key `<package>_cap_sec`
     * in the Android Keystore (plugin 0.13.0, PasswordStorageHelper). It is
     * decrypted here and not through the plugin, whose helper falls back to
     * reading the item as plain base64 when the Keystore fails.
     */
    static final class SecureStorageSignIn implements StoredSignIn {

        /** MOBILE_TOKEN_STORE_KEY in src/mobile-runner-host.ts. */
        static final String CREDENTIALS_KEY = "traycer.credentials";

        private final Context context;

        SecureStorageSignIn(Context context) {
            this.context = context;
        }

        @Override
        public SignIn check() {
            String stored;
            try {
                Object value = CheckedSecurePreferences.read(context).get(CREDENTIALS_KEY);
                if (value != null && !(value instanceof String)) return SignIn.UNAVAILABLE;
                stored = (String) value;
            } catch (IOException | org.xmlpull.v1.XmlPullParserException | RuntimeException error) {
                return SignIn.UNAVAILABLE;
            }
            if (stored == null) return SignIn.DOES_NOT_OPEN;
            String alias = context.getPackageName() + "_cap_sec";
            PrivateKey key;
            int blockBytes;
            try {
                KeyStore keyStore = keyStore();
                // A false result can also mean the Keystore service is unavailable.
                if (!keyStore.containsAlias(alias)) return SignIn.UNAVAILABLE;
                Key entry = keyStore.getKey(alias, null);
                Certificate certificate = keyStore.getCertificate(alias);
                if (!(entry instanceof PrivateKey) || certificate == null || !(certificate.getPublicKey() instanceof RSAPublicKey)) {
                    return SignIn.UNAVAILABLE;
                }
                key = (PrivateKey) entry;
                blockBytes = (((RSAPublicKey) certificate.getPublicKey()).getModulus().bitLength() + 7) / 8;
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                return SignIn.UNAVAILABLE;
            }
            byte[] plain;
            try {
                plain = decryptBlocks(key, android.util.Base64.decode(stored, android.util.Base64.DEFAULT), blockBytes);
            } catch (IllegalArgumentException | BadPaddingException | IllegalBlockSizeException | KeyPermanentlyInvalidatedException error) {
                return SignIn.DOES_NOT_OPEN;
            } catch (GeneralSecurityException | RuntimeException error) {
                return SignIn.UNAVAILABLE;
            }
            return isCredential(new String(plain, StandardCharsets.UTF_8)) ? SignIn.OPENS : SignIn.DOES_NOT_OPEN;
        }

        /** The plugin's layout: the ciphertext is whole blocks of the key's size, each decrypted on its own. */
        static byte[] decryptBlocks(Key key, byte[] ciphertext, int blockBytes) throws GeneralSecurityException {
            if (ciphertext.length == 0 || ciphertext.length % blockBytes != 0) {
                throw new IllegalBlockSizeException("not whole blocks");
            }
            Cipher cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding");
            cipher.init(Cipher.DECRYPT_MODE, key);
            ByteArrayOutputStream plain = new ByteArrayOutputStream();
            for (int at = 0; at < ciphertext.length; at += blockBytes) {
                byte[] block = cipher.doFinal(ciphertext, at, blockBytes);
                plain.write(block, 0, block.length);
            }
            return plain.toByteArray();
        }

        /** What parseStoredCredentials (src/mobile-runner-host.ts) accepts as a stored sign-in. */
        static boolean isCredential(String text) {
            try {
                JSONObject credential = new JSONObject(text);
                JSONObject user = credential.optJSONObject("user");
                Object token = credential.opt("token");
                return token instanceof String && !((String) token).isEmpty() &&
                    credential.opt("refreshToken") instanceof String &&
                    credential.opt("savedAt") instanceof String &&
                    user != null &&
                    user.opt("id") instanceof String &&
                    user.opt("email") instanceof String &&
                    user.opt("name") instanceof String;
            } catch (JSONException error) {
                return false;
            }
        }
    }

    static final class AppLocalState implements LocalState {

        interface TreeDeletion { boolean delete(Path root); }
        static TreeDeletion treeDeletion = AppLocalState::deleteTreeChecked;

        /** capacitor-secure-storage-plugin's preferences file: the sign-in, the host tokens. */
        static final String SECURE_STORAGE = "cap_sec";
        /** The processes that own web view data: the host page's, and LegacyAppearanceActivity's. */
        private static final List<String> WEB_PROCESS_SUFFIXES = Arrays.asList(
            HostPageActivity.PROCESS_SUFFIX,
            LegacyAppearanceActivity.PROCESS_SUFFIX
        );

        private final Context context;
        private final File journal;

        AppLocalState(Context context) {
            this.context = context;
            this.journal = new File(context.getNoBackupFilesDir(), "installation-reset");
        }

        @Override
        public Journal journal() {
            byte[] bytes;
            try {
                bytes = new PushBindingAndroid.FileDisk(journal).read();
            } catch (IOException error) {
                return Journal.UNAVAILABLE;
            }
            if (bytes == null) return Journal.NONE;
            String text = new String(bytes, StandardCharsets.UTF_8);
            if (Journal.CLEARED.name().equals(text)) return Journal.CLEARED;
            if (Journal.DONE.name().equals(text)) return Journal.DONE;
            if (Journal.APPEARANCE_READ.name().equals(text)) return Journal.APPEARANCE_READ;
            // Anything else, an unreadable or torn record included, restarts the reset.
            return Journal.RESETTING;
        }

        @Override
        public boolean writeJournal(Journal state) {
            try {
                new PushBindingAndroid.FileDisk(journal).write(state.name().getBytes(StandardCharsets.UTF_8));
                DurableAppFiles.syncParent(journal);
                return true;
            } catch (IOException error) {
                Log.w(TAG, "reset journal not written", error);
                return false;
            }
        }

        @Override
        public boolean endJournal() {
            return writeJournal(Journal.DONE);
        }

        @Override
        public boolean clearCredentials() {
            if (!context.deleteSharedPreferences(SECURE_STORAGE)) return false;
            File file = new File(new File(context.getDataDir(), "shared_prefs"), SECURE_STORAGE + ".xml");
            return DurableAppFiles.erase(file);
        }

        @Override
        public boolean needsLegacyAppearance() {
            try {
                return RestorablePreferences.appearanceMode(context) == null &&
                    new File(context.getDataDir(), "app_webview").exists();
            } catch (IOException | org.xmlpull.v1.XmlPullParserException error) {
                return true;
            }
        }

        @Override
        public boolean clearWebData() {
            for (String suffix : WEB_PROCESS_SUFFIXES) {
                if (!stopProcess(context.getPackageName() + suffix)) {
                    Log.w(TAG, "a web view process did not stop");
                    return false;
                }
            }
            // Hold both process leases across deletion: a new process cannot
            // open a WebView after the process list was observed.
            try (WebViewDataLease host = WebViewDataLease.tryAcquire(context, "hostpage");
                 WebViewDataLease appearance = WebViewDataLease.tryAcquire(context, "appearance")) {
                if (host == null || appearance == null) return false;
                return deleteWebData();
            } catch (IOException error) {
                return false;
            }
        }

        private boolean deleteWebData() {
            boolean clean = true;
            File[] data = context.getDataDir().listFiles();
            // A listing that fails could hide a web view folder.
            if (data == null) return false;
            for (File child : data) {
                if (child.getName().startsWith("app_webview") && !treeDeletion.delete(child.toPath())) clean = false;
            }
            File[] cache = context.getCacheDir().listFiles();
            if (cache == null) return false;
            for (File child : cache) {
                String name = child.getName();
                if ((name.equals("WebView") || name.endsWith("_" + HostPageActivity.DATA_DIRECTORY_SUFFIX)) && !treeDeletion.delete(child.toPath())) {
                    clean = false;
                }
            }
            if (!clean) {
                Log.w(TAG, "web view data not fully cleared");
                return false;
            }
            try {
                DurableAppFiles.syncParent(new File(context.getDataDir(), "app_webview"));
                DurableAppFiles.syncParent(new File(context.getCacheDir(), "WebView"));
                return true;
            } catch (IOException error) {
                return false;
            }
        }

        static boolean deleteTreeChecked(Path root) {
            try {
                if (Files.notExists(root, LinkOption.NOFOLLOW_LINKS)) return true;
                Files.walkFileTree(root, new SimpleFileVisitor<Path>() {
                    @Override
                    public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
                        Files.delete(file);
                        return FileVisitResult.CONTINUE;
                    }

                    @Override
                    public FileVisitResult postVisitDirectory(Path directory, IOException error) throws IOException {
                        if (error != null) throw error;
                        Files.delete(directory);
                        return FileVisitResult.CONTINUE;
                    }
                });
                return Files.notExists(root, LinkOption.NOFOLLOW_LINKS);
            } catch (IOException | SecurityException error) {
                return false;
            }
        }

        /** Ends the app's own process `name`, if running, and waits up to two seconds for it to go. */
        private boolean stopProcess(String name) {
            try {
                return stopProcessChecked(name);
            } catch (RuntimeException error) {
                Log.w(TAG, "web view process state unavailable", error);
                return false;
            }
        }

        private boolean stopProcessChecked(String name) {
            for (int i = 0; i < 40; i++) {
                Integer pid = processId(name);
                if (pid == null) return true;
                if (i == 0) Process.killProcess(pid);
                try {
                    Thread.sleep(50);
                } catch (InterruptedException error) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
            return processId(name) == null;
        }

        private Integer processId(String name) {
            ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            List<ActivityManager.RunningAppProcessInfo> processes = manager.getRunningAppProcesses();
            if (processes == null) throw new IllegalStateException("process list unavailable");
            for (ActivityManager.RunningAppProcessInfo process : processes) {
                if (name.equals(process.processName)) return process.pid;
            }
            return null;
        }
    }

    private static KeyStore keyStore() throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        return keyStore;
    }
}
