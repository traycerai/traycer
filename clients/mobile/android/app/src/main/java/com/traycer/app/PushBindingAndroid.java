package com.traycer.app;

import android.app.ActivityManager;
import android.app.Application;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.os.Process;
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
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.DirectoryStream;
import java.nio.file.NoSuchFileException;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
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
    private static final String INSTALLATION_KEY_ALIAS = "push-installation-secret";
    private static final String INSTALLATION_PREFIX = INSTALLATION_KEY_ALIAS + "-";
    private static final String INCARNATION = "incarnation";
    private static final String PREF_SEQ = "prefSeq";
    private static final String SCHEDULE = "schedule";

    private PushBindingAndroid() {}

    static void requireMainProcess(Context context) {
        String processName = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            processName = Application.getProcessName();
        } else {
            ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            List<ActivityManager.RunningAppProcessInfo> processes = manager == null ? null : manager.getRunningAppProcesses();
            if (processes != null) {
                for (ActivityManager.RunningAppProcessInfo process : processes) {
                    if (process.pid == Process.myPid()) {
                        processName = process.processName;
                        break;
                    }
                }
            }
        }
        requireMainProcess(context.getPackageName(), processName);
    }

    static void requireMainProcess(String packageName, String processName) {
        if (packageName == null || !packageName.equals(processName)) {
            throw new IllegalStateException("push binding is unavailable outside the main process");
        }
    }

    static final class InstallationDisks implements PushInstallationSecret.DiskFactory {
        private final File directory;

        InstallationDisks(File directory) {
            this.directory = directory;
        }

        @Override
        public PushBindingStore.Disk forScope(String scope) {
            return new FileDisk(new File(directory, INSTALLATION_PREFIX + scope), true);
        }

        @Override
        public List<String> candidates() throws IOException {
            List<String> result = new ArrayList<>();
            try (DirectoryStream<Path> paths = Files.newDirectoryStream(directory.toPath())) {
                for (Path path : paths) {
                    String name = path.getFileName().toString();
                    if (!name.startsWith(INSTALLATION_PREFIX)) continue;
                    String suffix = name.substring(INSTALLATION_PREFIX.length());
                    if (suffix.matches("[0-9a-f]{64}-pointer")) {
                        result.add(suffix);
                        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) result.add(suffix + "-unreadable");
                    } else if (suffix.matches("[0-9a-f]{64}-pointer\\.new")) {
                        result.add(suffix.substring(0, 64) + "-pointer-staging");
                    } else if (suffix.matches("[0-9a-f]{64}-[0-9a-f]{32}")) {
                        result.add(suffix);
                    } else if (suffix.matches("[0-9a-f]{64}-[0-9a-f]{32}\\.new")) {
                        result.add(suffix.substring(0, suffix.length() - 4));
                    }
                }
            }
            return result;
        }

        @Override
        public void deleteCandidate(String candidate) throws IOException {
            if (!candidate.matches("[0-9a-f]{64}-[0-9a-f]{32}")) throw new IOException("invalid installation candidate");
            Path path = new File(directory, INSTALLATION_PREFIX + candidate).toPath();
            Files.deleteIfExists(path);
            Files.deleteIfExists(new File(path.toString() + ".new").toPath());
        }

        @Override
        public void deletePointerStaging(String scope) throws IOException {
            if (!scope.matches("[0-9a-f]{64}")) throw new IOException("invalid installation scope");
            Path path = new File(directory, INSTALLATION_PREFIX + scope + "-pointer.new").toPath();
            try {
                if (!Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).isRegularFile()) {
                    throw new IOException("installation staging file is not regular");
                }
                Files.deleteIfExists(path);
            } catch (NoSuchFileException ignored) {
                // Another pass already removed it.
            }
        }
    }

    /**
     * The state file. A write goes to a sibling file, is synced, and replaces
     * the state file with an atomic rename; any failure on the way throws
     * (AtomicFile.finishWrite only logs a failed sync or rename).
     */
    static final class FileDisk implements PushBindingStore.Disk {

        private final Path file;
        private final Path next;
        private final boolean durableDirectory;

        FileDisk(File path) {
            this(path, false);
        }

        FileDisk(File path, boolean durableDirectory) {
            this.file = path.toPath();
            this.next = new File(path.getPath() + ".new").toPath();
            this.durableDirectory = durableDirectory;
        }

        @Override
        public byte[] read() throws IOException {
            if (durableDirectory) syncDirectory();
            try {
                if (durableDirectory && !Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).isRegularFile()) {
                    throw new IOException("push installation item is not a regular file");
                }
                return Files.readAllBytes(file);
            } catch (NoSuchFileException error) {
                return null;
            }
        }

        @Override
        public void write(byte[] bytes) throws IOException {
            if (durableDirectory) {
                try {
                    writeDurable(bytes);
                } catch (RuntimeException error) {
                    throw new IOException("push installation write unavailable", error);
                }
                return;
            }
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

        private void writeDurable(byte[] bytes) throws IOException {
            try {
                if (!Files.readAttributes(next, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).isRegularFile()) {
                    throw new IOException("push installation staging file is not regular");
                }
                Files.delete(next);
            } catch (NoSuchFileException ignored) {
                // There is no abandoned write to remove.
            }
            boolean created = false;
            try (FileChannel channel = FileChannel.open(next, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS)) {
                created = true;
                ByteBuffer data = ByteBuffer.wrap(bytes);
                while (data.hasRemaining()) channel.write(data);
                channel.force(true);
            } catch (IOException error) {
                if (created) Files.deleteIfExists(next);
                throw error;
            }
            Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            syncDirectory();
        }

        /** The secret item requires the rename to be durable before it can be used. */
        private void syncDirectory() throws IOException {
            Path parent = file.getParent();
            if (parent == null) {
                if (durableDirectory) throw new IOException("push binding directory unavailable");
                return;
            }
            try {
                FileDescriptor directory = Os.open(parent.toString(), OsConstants.O_RDONLY, 0);
                try {
                    Os.fsync(directory);
                } finally {
                    Os.close(directory);
                }
            } catch (ErrnoException error) {
                if (durableDirectory) throw new IOException("push binding directory not synced", error);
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
        public List<String> installationCandidates() throws PushBindingStore.BindingException {
            try {
                List<String> result = new ArrayList<>();
                Enumeration<String> aliases = keyStore().aliases();
                while (aliases.hasMoreElements()) {
                    String alias = aliases.nextElement();
                    if (alias.startsWith(INSTALLATION_PREFIX)) {
                        String candidate = alias.substring(INSTALLATION_PREFIX.length());
                        if (candidate.matches("[0-9a-f]{64}-[0-9a-f]{32}")) result.add(candidate);
                    }
                }
                return result;
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                throw new PushBindingStore.BindingException("installation aliases unavailable");
            }
        }

        @Override
        public void deleteInstallationCandidate(String candidate) throws PushBindingStore.BindingException {
            if (!candidate.matches("[0-9a-f]{64}-[0-9a-f]{32}")) {
                throw new PushBindingStore.BindingException("invalid installation candidate");
            }
            try {
                keyStore().deleteEntry(INSTALLATION_PREFIX + candidate);
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                throw new PushBindingStore.BindingException("installation alias could not be deleted");
            }
        }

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
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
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
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                throw new PushBindingStore.BindingException("signing the stamp failed");
            }
        }

        @Override
        public String seal(String value) throws PushBindingStore.BindingException {
            return sealWithAlias(value, BEARER_KEY_ALIAS, true);
        }

        @Override
        public String sealInstallation(String scope, String value) throws PushBindingStore.BindingException {
            return sealWithAlias(value, INSTALLATION_KEY_ALIAS + "-" + scope, false);
        }

        @Override
        public String sealInstallationNew(String scope, String value) throws PushBindingStore.BindingException {
            return sealWithAlias(value, INSTALLATION_KEY_ALIAS + "-" + scope, true);
        }

        private String sealWithAlias(String value, String alias, boolean create) throws PushBindingStore.BindingException {
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, create ? sealingKey(alias) : existingSealingKey(alias));
                byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                Base64.Encoder encoder = Base64.getEncoder();
                return encoder.encodeToString(cipher.getIV()) + ":" + encoder.encodeToString(sealed);
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                throw new PushBindingStore.BindingException("keeping the cleanup bearer failed");
            }
        }

        @Override
        public String open(String sealed) throws PushBindingStore.BindingException {
            return openWithAlias(sealed, BEARER_KEY_ALIAS, null);
        }

        @Override
        public String openInstallation(String installationId, String scope, String sealed) throws PushBindingStore.BindingException {
            return openWithAlias(sealed, INSTALLATION_KEY_ALIAS + "-" + scope, signingAlias(installationId));
        }

        /**
         * Two null reads around a readable signer prove absence only on API 31+.
         * On older releases this signal shares the staged repair path with
         * permanent key failures and failed authentication tags. Malformed
         * ciphertext and a known missing alias retain immediate replacement.
         */
        private String openWithAlias(String sealed, String alias, String control) throws PushBindingStore.BindingException {
            boolean installation = control != null;
            int colon = sealed.indexOf(':');
            if (colon < 0) throw unreadable(installation);
            byte[] iv;
            byte[] ciphertext;
            try {
                Base64.Decoder decoder = Base64.getDecoder();
                iv = decoder.decode(sealed.substring(0, colon));
                ciphertext = decoder.decode(sealed.substring(colon + 1));
            } catch (IllegalArgumentException error) {
                throw unreadable(installation);
            }
            // What sealWithAlias writes: a 12-byte IV and at least the 16-byte tag.
            if (iv.length != 12 || ciphertext.length < 16) throw unreadable(installation);
            try {
                KeyStore keyStore = keyStore();
                SecretKey key;
                if (installation) {
                    key = (SecretKey) keyStore.getKey(alias, null);
                    if (key == null) {
                        if (!reads(keyStore, control)) throw new PushBindingStore.BindingException("the sealing key is unavailable");
                        key = (SecretKey) keyStore.getKey(alias, null);
                        if (key == null) {
                            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                                throw new PushBindingStore.AmbiguousKeyException();
                            }
                            throw new PushBindingStore.UnusableSecretException("the installation key is missing");
                        }
                    }
                } else {
                    // A missing alias may also mean Keystore is unavailable.
                    if (!keyStore.containsAlias(alias)) {
                        throw new PushBindingStore.BindingException("the sealing key is unavailable");
                    }
                    key = (SecretKey) keyStore.getKey(alias, null);
                }
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
            } catch (GeneralSecurityException | IOException | RuntimeException error) {
                if (installation && error instanceof GeneralSecurityException &&
                        definitiveKeyLoss((GeneralSecurityException) error)) {
                    throw new PushBindingStore.DefinitiveKeyException();
                }
                if (error instanceof AEADBadTagException) throw unreadable(false);
                if (error instanceof KeyPermanentlyInvalidatedException || error instanceof UnrecoverableKeyException) {
                    throw new PushBindingStore.BindingException("the sealing key is unavailable");
                }
                throw new PushBindingStore.BindingException("the sealed value could not be opened now");
            }
        }

        private static boolean definitiveKeyLoss(GeneralSecurityException error) {
            if (error instanceof KeyPermanentlyInvalidatedException || error instanceof AEADBadTagException) return true;
            // AndroidKeyStoreSpi reports invalidation as a bare exception. The
            // provider also wraps service failures in the same type with a cause.
            Throwable cause = error.getCause();
            if (error instanceof UnrecoverableKeyException && cause == null) return true;
            if (cause instanceof KeyPermanentlyInvalidatedException) return true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && cause instanceof android.security.KeyStoreException) {
                int code = ((android.security.KeyStoreException) cause).getNumericErrorCode();
                return code == android.security.KeyStoreException.ERROR_KEY_CORRUPTED ||
                    code == android.security.KeyStoreException.ERROR_KEY_DOES_NOT_EXIST;
            }
            return false;
        }

        /** Whether `keyStore` reads the private key at `alias`; any failure is a no. */
        private static boolean reads(KeyStore keyStore, String alias) {
            try {
                return keyStore.getKey(alias, null) instanceof PrivateKey;
            } catch (GeneralSecurityException | RuntimeException error) {
                return false;
            }
        }

        private static PushBindingStore.BindingException unreadable(boolean installation) {
            if (installation) return new PushBindingStore.UnusableSecretException("the installation item is unreadable");
            return new PushBindingStore.BindingException("the cleanup bearer is unreadable");
        }

        private static String signingAlias(String installationId) {
            return "push-binding-key-" + installationId;
        }

        private static KeyStore keyStore() throws GeneralSecurityException, IOException {
            KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
            keyStore.load(null);
            return keyStore;
        }

        private static SecretKey sealingKey(String alias) throws GeneralSecurityException, IOException {
            KeyStore keyStore = keyStore();
            if (keyStore.containsAlias(alias)) {
                return (SecretKey) keyStore.getKey(alias, null);
            }
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
            generator.init(
                new KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            );
            return generator.generateKey();
        }

        private static SecretKey existingSealingKey(String alias) throws GeneralSecurityException, IOException {
            java.security.Key key = keyStore().getKey(alias, null);
            if (!(key instanceof SecretKey)) throw new GeneralSecurityException("installation key unavailable");
            return (SecretKey) key;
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
