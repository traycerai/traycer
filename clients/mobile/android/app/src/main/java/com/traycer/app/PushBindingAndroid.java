package com.traycer.app;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.security.keystore.KeyGenParameterSpec;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Log;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.UUID;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** The Android side of PushBindingStore: its state file, its Keystore keys and its jobs. */
final class PushBindingAndroid {

    private static final String TAG = "PushBindingStore";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String BEARER_KEY_ALIAS = "push-binding-bearer";
    private static final String INCARNATION = "incarnation";
    private static final String PREF_SEQ = "prefSeq";
    private static final String SCHEDULE = "schedule";

    private PushBindingAndroid() {}

    /**
     * The state file. A write goes to a sibling file, is synced, and replaces
     * the state file with an atomic rename; any failure on the way throws
     * (AtomicFile.finishWrite only logs a failed sync or rename).
     */
    static final class FileDisk implements PushBindingStore.Disk {

        private final Path file;
        private final Path next;

        FileDisk(File path) {
            this.file = path.toPath();
            this.next = new File(path.getPath() + ".new").toPath();
        }

        @Override
        public byte[] read() throws IOException {
            try {
                return Files.readAllBytes(file);
            } catch (NoSuchFileException error) {
                return null;
            }
        }

        @Override
        public void write(byte[] bytes) throws IOException {
            try (FileOutputStream out = new FileOutputStream(next.toFile())) {
                out.write(bytes);
                out.getFD().sync();
            } catch (IOException error) {
                Files.deleteIfExists(next);
                throw error;
            }
            Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            syncDirectory();
        }

        /**
         * Puts the rename itself on disk. Best effort: some filesystems refuse
         * a directory sync, and the renamed file is already the whole state.
         */
        private void syncDirectory() {
            Path parent = file.getParent();
            if (parent == null) return;
            try {
                FileDescriptor directory = Os.open(parent.toString(), OsConstants.O_RDONLY, 0);
                try {
                    Os.fsync(directory);
                } finally {
                    Os.close(directory);
                }
            } catch (ErrnoException error) {
                Log.w(TAG, "push binding directory not synced", error);
            }
        }
    }

    /**
     * The installation's P-256 key, created in the Android Keystore and never
     * leaving it, and the AES-GCM key a kept cleanup bearer is sealed under.
     */
    static final class KeystoreKeys implements PushBindingStore.Keys {

        @Override
        public String publicKey(String installationId) throws PushBindingStore.BindingException {
            String alias = signingAlias(installationId);
            try {
                KeyStore keyStore = keyStore();
                if (!keyStore.containsAlias(alias)) {
                    KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE);
                    generator.initialize(
                        new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                            .setDigests(KeyProperties.DIGEST_SHA256)
                            .build()
                    );
                    generator.generateKeyPair();
                }
                Certificate certificate = keyStore.getCertificate(alias);
                if (certificate == null) throw new PushBindingStore.BindingException("the installation key is missing");
                return Base64.getEncoder().encodeToString(certificate.getPublicKey().getEncoded());
            } catch (GeneralSecurityException | IOException error) {
                throw new PushBindingStore.BindingException("creating the installation key failed");
            }
        }

        @Override
        public byte[] sign(String installationId, byte[] bytes) throws PushBindingStore.BindingException {
            try {
                PrivateKey key = (PrivateKey) keyStore().getKey(signingAlias(installationId), null);
                if (key == null) throw new PushBindingStore.BindingException("the installation key is missing");
                Signature signature = Signature.getInstance("SHA256withECDSA");
                signature.initSign(key);
                signature.update(bytes);
                return signature.sign();
            } catch (GeneralSecurityException | IOException error) {
                throw new PushBindingStore.BindingException("signing the stamp failed");
            }
        }

        @Override
        public String seal(String value) throws PushBindingStore.BindingException {
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, bearerKey());
                byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                Base64.Encoder encoder = Base64.getEncoder();
                return encoder.encodeToString(cipher.getIV()) + ":" + encoder.encodeToString(sealed);
            } catch (GeneralSecurityException | IOException error) {
                throw new PushBindingStore.BindingException("keeping the cleanup bearer failed");
            }
        }

        @Override
        public String open(String sealed) throws PushBindingStore.BindingException {
            int colon = sealed.indexOf(':');
            if (colon < 0) throw new PushBindingStore.UnusableSecretException("the cleanup bearer is corrupt");
            byte[] iv;
            byte[] ciphertext;
            try {
                Base64.Decoder decoder = Base64.getDecoder();
                iv = decoder.decode(sealed.substring(0, colon));
                ciphertext = decoder.decode(sealed.substring(colon + 1));
            } catch (IllegalArgumentException error) {
                throw new PushBindingStore.UnusableSecretException("the cleanup bearer is corrupt");
            }
            try {
                KeyStore keyStore = keyStore();
                // The key it was sealed under is gone (or no longer usable):
                // it can never be opened.
                if (!keyStore.containsAlias(BEARER_KEY_ALIAS)) {
                    throw new PushBindingStore.UnusableSecretException("the cleanup bearer key is gone");
                }
                SecretKey key = (SecretKey) keyStore.getKey(BEARER_KEY_ALIAS, null);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
            } catch (
                AEADBadTagException | KeyPermanentlyInvalidatedException | UnrecoverableKeyException | IllegalArgumentException error
            ) {
                throw new PushBindingStore.UnusableSecretException("the cleanup bearer is unreadable");
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                // Anything else (the Keystore busy or unavailable) may pass.
                throw new PushBindingStore.BindingException("the cleanup bearer could not be opened now");
            }
        }

        private static String signingAlias(String installationId) {
            return "push-binding-key-" + installationId;
        }

        private static KeyStore keyStore() throws GeneralSecurityException, IOException {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            return keyStore;
        }

        private static SecretKey bearerKey() throws GeneralSecurityException, IOException {
            KeyStore keyStore = keyStore();
            if (keyStore.containsAlias(BEARER_KEY_ALIAS)) {
                return (SecretKey) keyStore.getKey(BEARER_KEY_ALIAS, null);
            }
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
            generator.init(
                new KeyGenParameterSpec.Builder(
                    BEARER_KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            );
            return generator.generateKey();
        }
    }

    /** PushBindingJobService jobs, expedited where the OS allows; a rerun uses JobInfo's default backoff. */
    static final class SchedulerJobs implements PushBindingStore.Jobs {

        private final Context context;

        SchedulerJobs(Context context) {
            this.context = context;
        }

        @Override
        public void schedule(int jobId, PushBindingStore.Snapshot snapshot) {
            JobScheduler scheduler = context.getSystemService(JobScheduler.class);
            if (scheduler == null) {
                Log.w(TAG, "push binding job not scheduled: no job scheduler");
                return;
            }
            PersistableBundle extras = new PersistableBundle();
            extras.putString(SCHEDULE, UUID.randomUUID().toString());
            if (snapshot != null) {
                extras.putLong(INCARNATION, snapshot.incarnation);
                extras.putLong(PREF_SEQ, snapshot.prefSeq);
            }
            ComponentName service = new ComponentName(context, PushBindingJobService.class);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    JobInfo expedited = new JobInfo.Builder(jobId, service)
                        .setExpedited(true)
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                        .setExtras(extras)
                        .build();
                    if (scheduler.schedule(expedited) == JobScheduler.RESULT_SUCCESS) return;
                }
                JobInfo regular = new JobInfo.Builder(jobId, service)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setExtras(extras)
                    .build();
                if (scheduler.schedule(regular) == JobScheduler.RESULT_SUCCESS) return;
                Log.w(TAG, "push binding job refused");
            } catch (RuntimeException error) {
                // A refused schedule: the next edge that finds the work due asks again.
                Log.w(TAG, "push binding job not scheduled", error);
            }
        }
    }

    /**
     * Which schedule a job's run is of, from its extras. The OS's calls for a
     * run carry the extras of its own schedule, and job ids are shared.
     */
    static String scheduleOf(PersistableBundle extras) {
        return extras.getString(SCHEDULE, "");
    }

    /** The edit a preference job's extras name, or null for a remove job. */
    static PushBindingStore.Snapshot snapshotOf(PersistableBundle extras) {
        if (!extras.containsKey(INCARNATION) || !extras.containsKey(PREF_SEQ)) return null;
        return new PushBindingStore.Snapshot(extras.getLong(INCARNATION), extras.getLong(PREF_SEQ));
    }
}
