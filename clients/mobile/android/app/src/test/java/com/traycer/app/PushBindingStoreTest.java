package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

/** PushBindingStore on the JVM, through its Disk, Keys, Jobs and Transport seams. */
public class PushBindingStoreTest {

    private static final String ORIGIN = "https://authn.example.test";
    private static final String OTHER_ORIGIN = "https://staging.example.test";
    private static final String PRODUCTION_ORIGIN = "https://authn.traycer.ai";
    private static final String STAGING_ORIGIN = "https://authn.dev.traycer.ai";
    private static final String SECRET_TEST_INSTALLATION_ID = "installation-id-test";

    /** A state file in memory; `failWrites` makes the next writes throw. */
    static final class MemoryDisk implements PushBindingStore.Disk {

        byte[] bytes;
        int failWrites;
        /** The next writes replace the bytes, then throw, as a failed directory sync after a rename does. */
        int failAfterWrites;
        /** Runs once, during the next write. */
        Runnable duringNextWrite;
        int failReads;

        @Override
        public byte[] read() throws IOException {
            if (failReads > 0) {
                failReads--;
                throw new IOException("read failed");
            }
            return bytes == null ? null : bytes.clone();
        }

        @Override
        public void write(byte[] next) throws IOException {
            Runnable hook = duringNextWrite;
            duringNextWrite = null;
            if (hook != null) hook.run();
            if (failWrites > 0) {
                failWrites--;
                throw new IOException("disk full");
            }
            bytes = next.clone();
            if (failAfterWrites > 0) {
                failAfterWrites--;
                throw new IOException("directory sync failed");
            }
        }

        JSONObject json() throws JSONException {
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        }
    }

    /** Each origin and installation identity gets an independent secure-item file. */
    static final class MemorySecretDisks implements PushInstallationSecret.DiskFactory {

        final Map<String, MemoryDisk> byScope = new HashMap<>();
        final Set<String> failedDeletions = new HashSet<>();
        final List<String> deletions = new ArrayList<>();
        Error crashDuringDeletion;
        int crashOnDeletionNumber;
        Runnable duringDelete;
        int failNextItemWrites;
        int candidateReads;
        boolean failCandidateRead;
        boolean failStagingDelete;

        @Override
        public PushBindingStore.Disk forScope(String scope) {
            MemoryDisk disk = byScope.computeIfAbsent(scope, ignored -> new MemoryDisk());
            if (scope.matches("[0-9a-f]{64}-[0-9a-f]{32}") && disk.bytes == null && failNextItemWrites > 0) {
                disk.failWrites++;
                failNextItemWrites--;
            }
            return disk;
        }

        @Override
        public List<String> candidates() throws IOException {
            candidateReads++;
            if (failCandidateRead) throw new IOException("directory unavailable");
            List<String> result = new ArrayList<>();
            for (Map.Entry<String, MemoryDisk> entry : byScope.entrySet()) {
                if (entry.getValue().bytes == null) continue;
                if (entry.getKey().matches("[0-9a-f]{64}-pointer\\.new")) {
                    result.add(entry.getKey().substring(0, 64) + "-pointer-staging");
                } else {
                    result.add(entry.getKey());
                }
            }
            return result;
        }

        @Override
        public void deleteCandidate(String candidate) throws IOException {
            deletions.add(candidate);
            Runnable hook = duringDelete;
            duringDelete = null;
            if (hook != null) hook.run();
            if (failedDeletions.contains(candidate)) throw new IOException("synthetic delete failure");
            if (crashDuringDeletion != null && deletions.size() == crashOnDeletionNumber) {
                Error crash = crashDuringDeletion;
                crashDuringDeletion = null;
                throw crash;
            }
            byScope.remove(candidate);
        }

        @Override
        public void deletePointerStaging(String scope) throws IOException {
            if (failStagingDelete) throw new IOException("synthetic staging delete failure");
            byScope.remove(scope + "-pointer.new");
        }

        String scope(String origin, String installationId) {
            try {
                byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest((origin + "\0" + installationId).getBytes(StandardCharsets.UTF_8));
                StringBuilder key = new StringBuilder(64);
                for (byte value : digest) key.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
                return key.toString();
            } catch (GeneralSecurityException error) {
                throw new IllegalStateException(error);
            }
        }

        MemoryDisk pointerForIdentity(String origin, String installationId) {
            return byScope.computeIfAbsent(scope(origin, installationId) + "-pointer", ignored -> new MemoryDisk());
        }

        MemoryDisk forIdentity(String origin, String installationId) {
            MemoryDisk pointer = pointerForIdentity(origin, installationId);
            if (pointer.bytes == null) throw new IllegalStateException("the scoped item has no pointer");
            String id = new String(pointer.bytes, StandardCharsets.UTF_8);
            return byScope.computeIfAbsent(scope(origin, installationId) + "-" + id, ignored -> new MemoryDisk());
        }

        int itemFiles(String origin, String installationId) {
            String prefix = scope(origin, installationId) + "-";
            int count = 0;
            for (String name : byScope.keySet()) {
                if (name.startsWith(prefix) && !name.equals(prefix + "pointer")) count++;
            }
            return count;
        }
    }

    /** A software P-256 key; sealing is a reversible tag; `openFailure` makes opening throw. */
    private static final class SoftwareKeys implements PushBindingStore.Keys {

        private KeyPair pair;
        private final Map<String, String> sealedValues = new HashMap<>();
        private int nextSealId;
        PushBindingStore.BindingException openFailure;
        PushBindingStore.BindingException installationOpenFailure;
        String installationOpenPlaintext;
        int installationOpens;
        /** Items sealed while `installationOpenFailure` is set: their lookups succeed. */
        final Set<String> failureExempt = new HashSet<>();
        boolean failNextNewAliasCreation;
        boolean failAfterNewAliasCreation;
        boolean failInstallationCandidates;
        RuntimeException installationOpenRuntimeFailure;
        final Map<String, Boolean> installationAliases = new HashMap<>();
        final Set<String> failedInstallationDeletions = new HashSet<>();
        /** Runs once, inside the next signature (under the store's lock). */
        Runnable duringNextSign;

        SoftwareKeys() {
            try {
                KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
                generator.initialize(new ECGenParameterSpec("secp256r1"));
                pair = generator.generateKeyPair();
            } catch (GeneralSecurityException error) {
                throw new IllegalStateException(error);
            }
        }

        /** The installation key is replaced: signatures and the public key are the new pair's from now on. */
        void rotate() {
            try {
                KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
                generator.initialize(new ECGenParameterSpec("secp256r1"));
                pair = generator.generateKeyPair();
            } catch (GeneralSecurityException error) {
                throw new IllegalStateException(error);
            }
        }

        @Override
        public String publicKey(String installationId) {
            return Base64.getEncoder().encodeToString(pair.getPublic().getEncoded());
        }

        @Override
        public byte[] sign(String installationId, byte[] bytes) {
            Runnable hook = duringNextSign;
            duringNextSign = null;
            if (hook != null) hook.run();
            try {
                Signature signature = Signature.getInstance("SHA256withECDSA");
                signature.initSign(pair.getPrivate());
                signature.update(bytes);
                return signature.sign();
            } catch (GeneralSecurityException error) {
                throw new IllegalStateException(error);
            }
        }

        @Override
        public String seal(String value) {
            String handle = "sealed:" + ++nextSealId;
            sealedValues.put(handle, value);
            return handle;
        }

        @Override
        public String open(String sealed) throws PushBindingStore.BindingException {
            if (openFailure != null) throw openFailure;
            return sealedValue(sealed);
        }

        private String sealedValue(String sealed) throws PushBindingStore.BindingException {
            String value = sealedValues.get(sealed);
            if (value == null) throw new PushBindingStore.UnusableSecretException("sealed value is unavailable");
            return value;
        }

        @Override
        public String openInstallation(String installationId, String scope, String sealed) throws PushBindingStore.BindingException {
            installationOpens++;
            if (installationOpenRuntimeFailure != null) {
                try {
                    throw installationOpenRuntimeFailure;
                } catch (RuntimeException error) {
                    throw new PushBindingStore.BindingException("synthetic provider unavailable");
                }
            }
            if (installationOpenFailure != null && !failureExempt.contains(scope)) throw installationOpenFailure;
            if (installationOpenPlaintext != null) return installationOpenPlaintext;
            if (!installationAliases.containsKey(scope)) {
                throw new PushBindingStore.UnusableSecretException("synthetic installation alias is absent");
            }
            return sealedValue(sealed);
        }

        @Override
        public String sealInstallationNew(String scope, String value) throws PushBindingStore.BindingException {
            if (failNextNewAliasCreation) {
                failNextNewAliasCreation = false;
                throw new PushBindingStore.BindingException("synthetic alias creation failed");
            }
            installationAliases.put(scope, true);
            if (installationOpenFailure != null) failureExempt.add(scope);
            if (failAfterNewAliasCreation) {
                failAfterNewAliasCreation = false;
                throw new PushBindingStore.BindingException("synthetic interruption after alias creation");
            }
            return seal(value);
        }

        @Override
        public String sealInstallation(String scope, String value) throws PushBindingStore.BindingException {
            if (!installationAliases.containsKey(scope)) {
                throw new PushBindingStore.BindingException("synthetic installation alias is absent");
            }
            return seal(value);
        }

        @Override
        public List<String> installationCandidates() throws PushBindingStore.BindingException {
            if (failInstallationCandidates) throw new PushBindingStore.BindingException("synthetic alias listing failure");
            List<String> candidates = new ArrayList<>();
            for (String alias : installationAliases.keySet()) {
                if (alias.matches("[0-9a-f]{64}-[0-9a-f]{32}")) candidates.add(alias);
            }
            return candidates;
        }

        @Override
        public void deleteInstallationCandidate(String candidate) throws PushBindingStore.BindingException {
            if (failedInstallationDeletions.contains(candidate)) {
                throw new PushBindingStore.BindingException("synthetic alias delete failure");
            }
            installationAliases.remove(candidate);
        }
    }

    private static final class Job {

        final int jobId;
        final PushBindingStore.Snapshot snapshot;

        Job(int jobId, PushBindingStore.Snapshot snapshot) {
            this.jobId = jobId;
            this.snapshot = snapshot;
        }
    }

    private static final class RecordingJobs implements PushBindingStore.Jobs {

        final List<Job> scheduled = new ArrayList<>();
        boolean refuse;

        @Override
        public void schedule(int jobId, PushBindingStore.Snapshot snapshot) {
            if (!refuse) scheduled.add(new Job(jobId, snapshot));
        }

        Job last(int jobId) {
            for (int i = scheduled.size() - 1; i >= 0; i--) {
                if (scheduled.get(i).jobId == jobId) return scheduled.get(i);
            }
            return null;
        }

        int count(int jobId) {
            int n = 0;
            for (Job job : scheduled) if (job.jobId == jobId) n++;
            return n;
        }
    }

    private static final class Request {

        final String url;
        final String bearer;
        final String secret;
        final String body;

        Request(String url, String bearer, String secret, String body) {
            this.url = url;
            this.bearer = bearer;
            this.secret = secret;
            this.body = body;
        }
    }

    /** Answers every request with `status` and `answer`, recording what was sent. */
    private static final class ScriptedTransport implements PushBindingStore.Transport {

        final List<Request> sent = new ArrayList<>();
        int status = 200;
        JSONObject answer;
        /** Runs once, while the next request is on the wire (off the store's lock). */
        Runnable duringNextPost;

        @Override
        public int post(String url, String bearer, String secret, String body, JSONObject[] out) {
            sent.add(new Request(url, bearer, secret, body));
            Runnable hook = duringNextPost;
            duringNextPost = null;
            if (hook != null) hook.run();
            out[0] = answer;
            return status;
        }
    }

    private MemoryDisk disk;
    private MemorySecretDisks secretDisks;
    private SoftwareKeys keys;
    private RecordingJobs jobs;
    private ScriptedTransport transport;
    private PushBindingStore store;

    @Before
    public void setUp() {
        disk = new MemoryDisk();
        secretDisks = new MemorySecretDisks();
        keys = new SoftwareKeys();
        jobs = new RecordingJobs();
        transport = new ScriptedTransport();
        store = new PushBindingStore(
            disk,
            keys,
            jobs,
            transport,
            new PushInstallationSecret(secretDisks, keys),
            ORIGIN,
            false
        );
    }

    private PushBindingStore restart(RecordingJobs restartedJobs) {
        return new PushBindingStore(
            disk,
            keys,
            restartedJobs,
            transport,
            new PushInstallationSecret(secretDisks, keys),
            ORIGIN,
            false
        );
    }

    /** One whole run: the store's completion callback must fire exactly once, and it carries the retry flag. */
    private static boolean finishedRun(PushBindingStore on, int jobId, PushBindingStore.Snapshot snapshot, PushBindingStore.Run run) {
        List<Boolean> finished = new ArrayList<>();
        on.runJob(jobId, snapshot, run, finished::add);
        assertEquals(1, finished.size());
        return finished.get(0);
    }

    /** One whole run of a job that the OS does not stop. */
    private boolean runJob(PushBindingStore on, int jobId, PushBindingStore.Snapshot snapshot) {
        if (jobId == PushBindingStore.PREFS_JOB_ID) {
            try {
                JSONObject state = disk.json();
                String origin = state.getString("origin");
                if (origin.equals(ORIGIN) || origin.equals(PRODUCTION_ORIGIN) || origin.equals(STAGING_ORIGIN)) {
                    String id = state.getString("installationId");
                    PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
                    PushInstallationSecret.Item item = secrets.read(origin, id);
                    if (item == null) item = secrets.getOrCreate(origin, id, false);
                    if (!item.confirmed) secrets.confirm(origin, id, item.hash(), item.hash());
                }
            } catch (Exception error) {
                throw new IllegalStateException("test setup could not confirm the preference secret", error);
            }
        }
        return finishedRun(on, jobId, snapshot, on.startRun("a run"));
    }

    private static JSONObject answer(String outcome) throws JSONException {
        JSONObject answer = new JSONObject();
        answer.put("v", 1);
        answer.put("outcome", outcome);
        answer.put("incarnation", 1);
        answer.put("bindingRevision", 1);
        answer.put("prefRevision", 0);
        answer.put("closedReason", JSONObject.NULL);
        return answer;
    }

    private static JSONObject answer(String outcome, long incarnation) throws JSONException {
        JSONObject answer = answer(outcome);
        answer.put("incarnation", incarnation);
        return answer;
    }

    private PushInstallationSecret.Item currentInstallationSecret() throws Exception {
        return new PushInstallationSecret(secretDisks, keys).read(ORIGIN, installationId());
    }

    private String installationId() throws Exception {
        return disk.json().getString("installationId");
    }

    private MemoryDisk currentSecretDisk() throws Exception {
        return secretDisks.forIdentity(ORIGIN, installationId());
    }

    private MemoryDisk currentSecretPointer() throws Exception {
        return secretDisks.pointerForIdentity(ORIGIN, installationId());
    }

    private String addOrphan(String origin, String identity, String id) {
        String candidate = secretDisks.scope(origin, identity) + "-" + id;
        MemoryDisk item = secretDisks.byScope.computeIfAbsent(candidate, ignored -> new MemoryDisk());
        item.bytes = new byte[] { 1, 2, 3 };
        keys.installationAliases.put(candidate, true);
        return candidate;
    }

    private void echoCurrentInstallationHash(JSONObject response) throws Exception {
        PushInstallationSecret.Item item = currentInstallationSecret();
        assertNotNull(item);
        response.put("installationSecretHash", item.hash());
    }

    private static JSONObject signedRegisterFields(Request request) throws JSONException {
        return signedRegisterFields(new JSONObject(request.body));
    }

    private static JSONObject signedRegisterFields(JSONObject request) throws JSONException {
        JSONObject envelope = request.getJSONObject("binding");
        byte[] stamp = Base64.getUrlDecoder().decode(envelope.getString("stamp"));
        return new JSONObject(new String(stamp, StandardCharsets.UTF_8));
    }

    private static JSONArray set(String... severities) {
        JSONArray array = new JSONArray();
        for (String severity : severities) array.put(severity);
        return array;
    }

    private String signIn() throws Exception {
        String bootId = store.boot(ORIGIN, "android", "production");
        Long[] opened = store.transition(bootId, 1, true, "user-a", "family-a");
        assertEquals(Long.valueOf(1), opened[0]);
        return bootId;
    }

    private long registerCurrentSecret() throws Exception {
        long generation = store.providerToken("token-1");
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied");
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        return generation;
    }

    // ------------------------------------------------- detached state (item 4)

    @Test
    public void aFailedCloseSaveKeepsTheLoginAndTheRetryJournalsAndSchedulesTheRemove() throws Exception {
        String bootId = signIn();
        jobs.scheduled.clear();

        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(bootId, 2, false, null, null));

        assertTrue(jobs.scheduled.isEmpty());
        assertEquals(1, disk.json().getJSONObject("active").getLong("incarnation"));
        // The store still holds the login (an edit for it is accepted), but
        // stamps nothing for it while the close is unrecorded.
        long generation = store.providerToken("token-1");
        assertNull(store.stampRegister(1, generation, false));
        store.edit(1, "user-a", set("done"));

        Long[] closed = store.transition(bootId, 2, false, null, null);

        assertNull(closed[0]);
        assertTrue(disk.json().isNull("active"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        assertNotNull(job);

        RecordingJobs restartedJobs = new RecordingJobs();
        restart(restartedJobs).boot(ORIGIN, "android", "production");
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    @Test
    public void aFailedEditSaveKeepsTheCommittedSetAndTheRetryCommitsAndSchedules() throws Exception {
        signIn();
        store.importMutedSet("user-a", set("info"));
        store.appStopped();
        jobs.scheduled.clear();

        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.edit(1, "user-a", set("done")));

        assertEquals(set("info").toString(), store.mutedSet("user-a").toString());
        assertTrue(jobs.scheduled.isEmpty());

        store.edit(1, "user-a", set("done"));

        assertEquals(set("done").toString(), store.mutedSet("user-a").toString());
        JSONObject prefs = disk.json().getJSONObject("users").getJSONObject("user-a");
        assertTrue(prefs.getBoolean("dirty"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(job);
        assertEquals(1, job.snapshot.incarnation);
        assertEquals(prefs.getLong("prefSeq"), job.snapshot.prefSeq);

        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");
        assertEquals(set("done").toString(), restarted.mutedSet("user-a").toString());
        // The edit waits for the startup transition to confirm its login.
        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));
        restarted.transition(restartedBoot, 1, true, "user-a", "family-a");
        Job recovered = restartedJobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(recovered);
        assertEquals(prefs.getLong("prefSeq"), recovered.snapshot.prefSeq);
    }

    @Test
    public void bootDropsAnEditWhoseLoginTheStartupTransitionClosed() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);

        // The process died between the credential delete and native's close.
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");
        restarted.transition(restartedBoot, 1, false, null, null);

        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    @Test
    public void aFailedProviderTokenSaveIsWrittenAgainWhenRepeated() throws Exception {
        signIn();
        assertEquals(1, store.providerToken("token-1"));

        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.providerToken("token-2"));
        assertEquals("token-1", disk.json().getString("token"));

        assertEquals(2, store.providerToken("token-2"));
        assertEquals("token-2", disk.json().getString("token"));
    }

    @Test
    public void anUnreadableStateFileIsNotReplaced() throws Exception {
        signIn();
        String installationId = disk.json().getString("installationId");
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);

        disk.failReads = 1;
        assertThrows(
            PushBindingStore.BindingException.class,
            () -> restarted.boot(ORIGIN, "android", "production")
        );

        assertEquals(installationId, disk.json().getString("installationId"));
        restarted.boot(ORIGIN, "android", "production");
        assertEquals(installationId, disk.json().getString("installationId"));
    }

    // ------------------------------------------------------ edits (item 1)

    @Test
    public void aForegroundEditSchedulesNoJob() throws Exception {
        signIn();
        jobs.scheduled.clear();

        store.edit(1, "user-a", set("done"));

        assertTrue(jobs.scheduled.isEmpty());
    }

    @Test
    public void anEditForAnotherIncarnationIsRefused() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, true, "user-b", "family-b");

        assertThrows(PushBindingStore.BindingException.class, () -> store.edit(1, "user-a", set("done")));
    }

    // ------------------------------------------------ not-enrolled (item 3)

    @Test
    public void notEnrolledKeepsAndRetriesTheRemoveOnceARegisterWasStamped() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        transport.sent.clear();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("not-enrolled");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void notEnrolledWithoutRetainedBearerKeepsTheJournal() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("not-enrolled");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
    }

    // ------------------------------------------------------ CodeRabbit round

    @Test
    public void aTransientBearerFailureKeepsTheBearerAndRetries() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        keys.openFailure = new PushBindingStore.BindingException("keystore busy");
        transport.answer = answer("applied");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertTrue(retry);
        assertNull(transport.sent.get(0).bearer);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertTrue(remove.has("bearer"));
    }

    @Test
    public void anUnusableBearerIsDroppedAndTheSignatureAloneSettles() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        keys.openFailure = new PushBindingStore.UnusableSecretException("key gone");
        transport.answer = answer("applied");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertFalse(retry);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aBootCannotRetargetTheCompiledPushOrigin() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        byte[] before = disk.bytes.clone();

        assertThrows(PushBindingStore.BindingException.class,
            () -> store.boot("https://other.example.test", "android", "production"));

        assertTrue(Arrays.equals(before, disk.bytes));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(transport.sent.isEmpty());
    }

    private static JSONObject stampFields(String body) throws JSONException {
        String stamp = new JSONObject(body).getJSONObject("binding").getString("stamp");
        return new JSONObject(new String(Base64.getUrlDecoder().decode(stamp), StandardCharsets.UTF_8));
    }

    @Test
    public void bearerCannotBeStagedUnderAnUntrustedBootOrigin() throws Exception {
        signIn();
        byte[] before = disk.bytes.clone();

        assertThrows(PushBindingStore.BindingException.class,
            () -> store.boot("https://other.example.test", "android", "production"));

        assertTrue(Arrays.equals(before, disk.bytes));
        assertTrue(transport.sent.isEmpty());
    }

    @Test
    public void anEnrolledLoginsCloseOutlivesManyLaterNeverEnrolledCloses() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        JSONObject first = store.stampRegister(1, generation, false);
        JSONObject firstAnswer = answer("applied");
        echoCurrentInstallationHash(firstAnswer);
        store.ack(first.getString("requestId"), 200, PushBindingStore.Answer.of(firstAnswer));
        // A signs out while the remove route is unreachable.
        store.transition(bootId, 2, false, null, null);
        long seq = 3;
        for (int i = 0; i < 20; i++) {
            Long[] opened = store.transition(bootId, seq++, true, "user-" + i, "family-" + i);
            assertNotNull(store.stampRegister(opened[0], generation, false));
            store.transition(bootId, seq++, false, null, null);
        }
        transport.status = 0;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        JSONArray removes = disk.json().getJSONArray("removes");
        assertEquals(21, removes.length());
        assertEquals(1, removes.getJSONObject(0).getLong("incarnation"));
        assertEquals(1, stampFields(transport.sent.get(0).body).getLong("incarnation"));
    }

    @Test
    public void anAppliedNewerRegisterDoesNotRemoveTheOlderJournal() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        store.transition(bootId, 2, false, null, null);
        assertEquals(1, disk.json().getJSONArray("removes").length());

        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-2");
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied", opened[0]);
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(opened[0], generation, "synthetic-bearer", false).getBoolean("confirmed"));

        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
    }

    @Test
    public void anAppliedNewerRegisterKeepsAnOlderCloseWithAKeptBearer() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);

        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        JSONObject register = store.stampRegister(opened[0], generation, false);
        JSONObject applied = answer("applied");
        applied.put("incarnation", opened[0]);
        echoCurrentInstallationHash(applied);
        store.ack(register.getString("requestId"), 200, PushBindingStore.Answer.of(applied));

        // Its pre-migration cleanup still needs the authenticated remove.
        JSONArray removes = disk.json().getJSONArray("removes");
        assertEquals(1, removes.length());
        assertTrue(removes.getJSONObject(0).has("bearer"));
    }

    @Test
    public void noRegisterIsStampedWhileACredentialChangeIsUnrecorded() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(bootId, 2, false, null, null));

        assertNull(store.stampRegister(1, generation, false));
    }

    @Test
    public void anUnrecordedAnswerIsRetried() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("applied");
        transport.duringNextPost = () -> disk.failWrites = 1;

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRefusedScheduleLeavesThePendingJobSending() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        jobs.refuse = true;
        store.appStopped();

        // The job the OS still holds sends.
        transport.status = 503;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
    }

    @Test
    public void aRemoveIsSentEightTimesAndLeftOutOfAnotherRemovesRetries() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        transport.sent.clear();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        for (int i = 1; i <= 8; i++) {
            // The eighth send is charged like the rest: no rerun after it.
            assertEquals(i < 8, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        }
        assertEquals(8, transport.sent.size());
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        store.transition(bootId, 3, true, "user-b", "family-b");
        store.transition(bootId, 4, false, null, null);
        transport.sent.clear();

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(2, stampFields(transport.sent.get(0).body).getLong("incarnation"));
        assertEquals(2, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aNewBootDropsAnEarlierBootsUnrecordedTransition() throws Exception {
        String bootId = signIn();
        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(bootId, 9, false, null, null));

        String next = store.boot(ORIGIN, "android", "production");
        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(next, 1, false, null, null));
        assertEquals(0, disk.json().getJSONArray("removes").length());

        // The new boot's own failure is the one native retries at the stop.
        store.appStopped();

        assertTrue(disk.json().isNull("active"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNotNull(jobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    // ---------------------------------------- third audit and CodeRabbit round

    @Test
    public void aRefreshCommitInTheForegroundStartsNoPreferenceWork() throws Exception {
        String bootId = signIn();
        store.edit(1, "user-a", set("done"));
        jobs.scheduled.clear();

        // A routine token refresh commits the same login inside the web
        // layer's debounce; the switch is then flipped back.
        store.transition(bootId, 2, true, "user-a", "family-a");
        store.edit(1, "user-a", set());

        assertNull(jobs.last(PushBindingStore.PREFS_JOB_ID));
    }

    @Test
    public void aColdBootEdgeBeforeTheStartupReadStartsNoEditForThePersistedLogin() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);

        // The process died between the credential delete and native's close;
        // the app is backgrounded again before the credential read returns.
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");
        restarted.appStopped();
        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));

        restarted.transition(restartedBoot, 1, false, null, null);

        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    @Test
    public void aStartupReadConfirmsOnlyTheEditFoundAtBoot() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");

        restarted.transition(restartedBoot, 1, true, "user-a", "family-a");
        Job job = restartedJobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(job);
        assertEquals(1, job.snapshot.incarnation);
        // An edit made in this launch is the debounced register's: a later
        // commit of the same login starts nothing for it.
        restarted.edit(1, "user-a", set());
        restartedJobs.scheduled.clear();
        restarted.transition(restartedBoot, 2, true, "user-a", "family-a");

        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));
    }

    @Test
    public void anEditFoundAtBootIsNotSentForALaterIncarnationOfItsAccount() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");

        restarted.transition(restartedBoot, 1, false, null, null);
        restarted.transition(restartedBoot, 2, true, "user-a", "family-c");

        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));
    }

    @Test
    public void aStartupHandoffAsksNothingOfTheDisk() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");

        // Recording the same login writes nothing, and neither does the handoff.
        disk.failWrites = 1;
        restarted.transition(restartedBoot, 1, true, "user-a", "family-a");

        assertEquals(1, restartedJobs.count(PushBindingStore.PREFS_JOB_ID));
        assertEquals(1, disk.failWrites);
    }

    @Test
    public void aStartupCommitThatCannotBeSavedLeavesTheEditToItsRetry() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");
        disk.failWrites = 1;
        assertThrows(
            PushBindingStore.BindingException.class,
            () -> restarted.transition(restartedBoot, 1, true, "user-b", "family-b")
        );
        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));

        // The login turns out to be the persisted one after all.
        restarted.transition(restartedBoot, 2, true, "user-a", "family-a");

        assertEquals(1, restartedJobs.count(PushBindingStore.PREFS_JOB_ID));
    }

    @Test
    public void aStartupHandoffTheOsRefusedIsAskedAgainByALaterCommit() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        long prefSeq = disk.json().getJSONObject("users").getJSONObject("user-a").getLong("prefSeq");
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        String restartedBoot = restarted.boot(ORIGIN, "android", "production");
        restartedJobs.refuse = true;
        restarted.transition(restartedBoot, 1, true, "user-a", "family-a");
        assertNull(restartedJobs.last(PushBindingStore.PREFS_JOB_ID));

        restartedJobs.refuse = false;
        restarted.transition(restartedBoot, 2, true, "user-a", "family-a");

        Job job = restartedJobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(job);
        assertEquals(prefSeq, job.snapshot.prefSeq);
    }

    @Test
    public void aChangeRecordedAfterTheStopEdgeHandsOffTheEditItHeldBack() throws Exception {
        String bootId = signIn();
        store.edit(1, "user-a", set("done"));
        disk.failWrites = 2;
        assertThrows(
            PushBindingStore.BindingException.class,
            () -> store.transition(bootId, 2, true, "user-a", "family-b")
        );
        // The stop edge's own retry fails too: no edit goes while the change
        // is unrecorded.
        store.appStopped();
        assertNull(jobs.last(PushBindingStore.PREFS_JOB_ID));

        store.transition(bootId, 2, true, "user-a", "family-b");

        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(job);
        assertEquals(2, job.snapshot.incarnation);
    }

    @Test
    public void anUnblockedEditTheOsRefusedIsAskedAgainByALaterCommit() throws Exception {
        String bootId = signIn();
        store.edit(1, "user-a", set("done"));
        disk.failWrites = 2;
        assertThrows(
            PushBindingStore.BindingException.class,
            () -> store.transition(bootId, 2, true, "user-a", "family-b")
        );
        store.appStopped();
        jobs.refuse = true;
        store.transition(bootId, 2, true, "user-a", "family-b");
        assertNull(jobs.last(PushBindingStore.PREFS_JOB_ID));

        jobs.refuse = false;
        store.transition(bootId, 3, true, "user-a", "family-b");

        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(job);
        assertEquals(2, job.snapshot.incarnation);
    }

    @Test
    public void anUnblockedEditIsHandedOffWhileTheDiskFails() throws Exception {
        String bootId = signIn();
        store.edit(1, "user-a", set("done"));
        disk.failWrites = 3;
        for (int i = 0; i < 2; i++) {
            assertThrows(
                PushBindingStore.BindingException.class,
                () -> store.transition(bootId, 2, true, "user-a", "family-b")
            );
        }
        store.appStopped();
        assertNull(jobs.last(PushBindingStore.PREFS_JOB_ID));

        // The change records at last; the handoff itself writes nothing, so
        // the next write's failure does not lose it.
        store.transition(bootId, 2, true, "user-a", "family-b");
        disk.failWrites = 1;
        store.transition(bootId, 3, true, "user-a", "family-b");

        assertEquals(2, jobs.count(PushBindingStore.PREFS_JOB_ID));
        assertEquals(1, disk.failWrites);
    }

    @Test
    public void aRetryIsTheOsRunningTheSameJobAgain() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        int scheduled = jobs.count(PushBindingStore.REMOVE_JOB_ID);
        transport.status = 503;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        // No successor is scheduled: after a process death here, the OS's
        // rerun still delivers.
        assertEquals(scheduled, jobs.count(PushBindingStore.REMOVE_JOB_ID));
        PushBindingStore restarted = restart(new RecordingJobs());
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aSendThatCannotBeChargedGoesAndHasTheOsRunTheJobAgain() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;

        disk.failWrites = 1;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(0, removeAttempts(0));
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals(1, removeAttempts(0));
    }

    @Test
    public void anUnchargedSendThatSettlesWantsNoRerun() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("applied");
        disk.failWrites = 1;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anUnchargedEditWhoseAnswerIsARefusalIsRunAgain() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        // The first run saves the stamp, so the next one's only write is its charge.
        transport.status = 503;
        assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        transport.status = 409;
        transport.answer = null;

        disk.failWrites = 1;
        assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(2, transport.sent.size());
        assertEquals(1, disk.json().getInt("prefsAttempts"));

        // Charged now: an answer that is not transient ends the job's run.
        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(3, transport.sent.size());
        assertEquals(2, disk.json().getInt("prefsAttempts"));
    }

    private PushInstallationSecret.Item registerCurrentSecretItem() throws Exception {
        long generation = store.providerToken("token-for-secret-helper");
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied");
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(1, generation, "synthetic-register-bearer", false).getBoolean("confirmed"));
        return currentInstallationSecret();
    }

    private void stageAndCloseAuthenticatedCleanup() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
    }

    private void stageAndCloseUnauthenticatedCleanup() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
    }

    private void reachSignatureOnlyRetryAfterBearerUnauthorized() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(7).bearer);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(7, remove.getInt("attempts"));
    }

    @Test
    public void anEighthBearerUnauthorizedRemoveGetsOneSignatureOnlyAttempt() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(7).bearer);

        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void preparedRemoveBlockedByNew403GateDoesNotSpendAnUnsentAttempt() throws Exception {
        for (boolean oldIssuer : new boolean[] {false, true}) {
            setUp();
            String bootId = signIn();
            store.transition(bootId, 2, false, null, null);
            PushBindingStore jobStore = store;
            if (oldIssuer) {
                jobStore = new PushBindingStore(
                    disk, keys, jobs, transport, new PushInstallationSecret(secretDisks, keys), OTHER_ORIGIN, false
                );
                jobStore.boot(OTHER_ORIGIN, "android", "staging");
            }
            PushBindingStore target = jobStore;
            transport.status = 403;
            keys.duringNextSign = () -> assertFalse(runJob(target, PushBindingStore.REMOVE_JOB_ID, null));

            assertFalse(runJob(target, PushBindingStore.REMOVE_JOB_ID, null));

            assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
            assertEquals(1, transport.sent.size());
            assertNull(transport.sent.get(0).bearer);
            assertNull(transport.sent.get(0).secret);
            assertEquals(1, disk.json().getJSONArray("removes").length());
            assertEquals(1, removeAttempts(0));
        }
    }

    @Test
    public void nonDecisionRemoveStatusesRetryAndAppliedSettlesEachCopy() throws Exception {
        int[] statuses = {301, 302, 307, 404, 405, 421, 425, 401};
        for (int status : statuses) {
            setUp();
            stageAndCloseUnauthenticatedCleanup();
            transport.status = status;

            assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            assertEquals(1, disk.json().getJSONArray("removes").length());
            assertNull(transport.sent.get(0).bearer);
            transport.status = 200;
            transport.answer = answer("applied");
            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            assertEquals(0, disk.json().getJSONArray("removes").length());
            assertEquals(2, transport.sent.size());
        }
    }

    @Test
    public void eightNonDecisionRemoveStatusesExhaustTheRetryBudget() throws Exception {
        int[] statuses = {301, 302, 307, 404, 405, 421, 425, 401};
        stageAndCloseUnauthenticatedCleanup();
        for (int i = 0; i < statuses.length; i++) {
            transport.status = statuses[i];
            assertEquals(i < 7, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        }

        assertEquals(8, transport.sent.size());
        assertEquals(8, removeAttempts(0));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        for (Request request : transport.sent) assertNull(request.bearer);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
    }

    @Test
    public void decidedRemoveStatusesSettleWithoutABearer() throws Exception {
        int[] statuses = {400, 409, 413, 415};
        for (int status : statuses) {
            setUp();
            stageAndCloseUnauthenticatedCleanup();
            transport.status = status;

            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            assertEquals(0, disk.json().getJSONArray("removes").length());
            assertEquals(1, transport.sent.size());
            assertNull(transport.sent.get(0).bearer);
        }
    }

    @Test
    public void signatureOnlyForbiddenRemoveWithoutConfirmedSecretRetainsJournalAndRequestsRegistration() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertEquals(ORIGIN, stampFields(transport.sent.get(0).body).getString("origin"));
        assertNull(currentInstallationSecret());
    }

    @Test
    public void scopedBearerCanCleanWithoutSecretAndIsHeldAfterIts403UntilRestart() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertEquals(1, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertNull(currentInstallationSecret());
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertTrue(remove.has("bearer"));
        int attemptsAtHold = remove.getInt("attempts");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(attemptsAtHold, disk.json().getJSONArray("removes").getJSONObject(0).getInt("attempts"));

        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        restarted.boot(ORIGIN, "android", "production");
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(1).bearer);
        assertNull(transport.sent.get(1).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertNull(currentInstallationSecret());
    }

    @Test
    public void missingItem403CreatesSecretOnlyWhenPost403AuthenticatedRegisterStarts() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-2");
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertNull(currentInstallationSecret());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        int scheduleCount = jobs.count(PushBindingStore.REMOVE_JOB_ID);

        transport.status = 200;
        transport.duringNextPost = () -> {
            try {
                PushInstallationSecret.Item item = currentInstallationSecret();
                assertNotNull(item);
                assertFalse(item.confirmed);
                transport.answer = answer("applied", opened[0]);
                transport.answer.put("installationSecretHash", item.hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(opened[0], generation, "synthetic-bearer", false).getBoolean("confirmed"));

        assertTrue(currentInstallationSecret().confirmed);
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > scheduleCount);
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(3, transport.sent.size());
        assertEquals(currentInstallationSecret().header(), transport.sent.get(2).secret);
        assertNull(transport.sent.get(2).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void nullOriginLegacyRemoveUsesCurrentStampFallbackWithoutSecret() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        JSONObject state = disk.json();
        JSONObject remove = state.getJSONArray("removes").getJSONObject(0);
        remove.remove("origin");
        disk.bytes = state.toString().getBytes(StandardCharsets.UTF_8);
        transport.status = 403;
        int[] required = {0};
        PushBindingStore coldStore = restart(new RecordingJobs());
        coldStore.setRegistrationRequired(() -> required[0]++);

        assertFalse(runJob(coldStore, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertEquals(1, transport.sent.size());
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertEquals(ORIGIN, stampFields(transport.sent.get(0).body).getString("origin"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNull(currentInstallationSecret());
    }

    @Test
    public void nullOriginLegacyRemoveWithMismatchedStampIsHeldWithoutSending() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        JSONObject state = disk.json();
        JSONObject remove = state.getJSONArray("removes").getJSONObject(0);
        remove.remove("origin");
        JSONObject stamp = new JSONObject(new String(
            Base64.getUrlDecoder().decode(remove.getString("stamp")), StandardCharsets.UTF_8
        ));
        stamp.put("origin", OTHER_ORIGIN);
        String mismatchedStamp = Base64.getUrlEncoder().withoutPadding()
            .encodeToString(stamp.toString().getBytes(StandardCharsets.UTF_8));
        remove.put("stamp", mismatchedStamp);
        disk.bytes = state.toString().getBytes(StandardCharsets.UTF_8);
        byte[] malformedJournal = disk.bytes.clone();
        PushBindingStore coldStore = restart(new RecordingJobs());

        assertFalse(runJob(coldStore, PushBindingStore.REMOVE_JOB_ID, null));

        assertTrue(transport.sent.isEmpty());
        assertTrue(Arrays.equals(malformedJournal, disk.bytes));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNull(currentInstallationSecret());
    }

    @Test
    public void appliedMissingItemProbeSettlesAfterAnItemAppearsWhileItsRequestIsInFlight() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        transport.status = 200;
        transport.answer = answer("applied");
        transport.duringNextPost = () -> {
            try {
                PushInstallationSecret.Item appeared = new PushInstallationSecret(secretDisks, keys)
                    .getOrCreate(ORIGIN, installationId(), false);
                assertFalse(appeared.confirmed);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertNotNull(currentInstallationSecret());
        assertFalse(currentInstallationSecret().confirmed);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void exact403ForReplacementConfirmedItemIsHeldNeverDroppedDespiteAnOlderHeaderlessHold() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
                PushInstallationSecret.Item first = secrets.getOrCreate(ORIGIN, installationId(), false);
                assertTrue(secrets.confirm(ORIGIN, installationId(), first.hash(), first.hash()));
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        PushInstallationSecret.Item first = currentInstallationSecret();
        assertNotNull(first);
        assertTrue(first.confirmed);
        assertEquals(1, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());

        currentSecretPointer().bytes = null;
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, installationId(), false);
        assertFalse(first.header().equals(replacement.header()));
        assertTrue(secrets.confirm(ORIGIN, installationId(), replacement.hash(), replacement.hash()));
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertNull(transport.sent.get(1).bearer);
        assertEquals(replacement.header(), transport.sent.get(1).secret);
        // A bearerless 403 on a confirmed item holds the journal; it never settles it.
        assertFalse(currentInstallationSecret().confirmed);
        assertTrue(replacement.header().equals(currentInstallationSecret().header()));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(2, required[0]);
    }

    @Test
    public void lateForbiddenRequestForAnOldSecretCannotUnconfirmItsReplacementItem() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        PushInstallationSecret.Item sentItem = currentInstallationSecret();
        transport.sent.clear();
        store.transition(bootId, 2, false, null, null);
        byte[][] replacementBytes = new byte[1][];
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                currentSecretPointer().bytes = null;
                PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
                PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, installationId(), false);
                assertTrue(secrets.confirm(ORIGIN, installationId(), replacement.hash(), replacement.hash()));
                replacementBytes[0] = currentSecretDisk().bytes.clone();
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        PushInstallationSecret.Item current = currentInstallationSecret();
        assertNotNull(current);
        assertTrue(current.confirmed);
        assertFalse(sentItem.hash().equals(current.hash()));
        assertTrue(Arrays.equals(replacementBytes[0], currentSecretDisk().bytes));
        assertEquals(1, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(sentItem.header(), transport.sent.get(0).secret);
    }

    @Test
    public void overlappingMarkerless403CompletionsEachWakeAndNeverTouchAReplacementItem() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        CountDownLatch requestsEntered = new CountDownLatch(2);
        CountDownLatch releaseResponses = new CountDownLatch(1);
        List<Request> sent = java.util.Collections.synchronizedList(new ArrayList<>());
        PushBindingStore.Transport deferred = (url, bearer, secret, body, answer) -> {
            sent.add(new Request(url, bearer, secret, body));
            requestsEntered.countDown();
            try {
                if (!releaseResponses.await(5, TimeUnit.SECONDS)) throw new AssertionError("timed out awaiting test release");
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new AssertionError(error);
            }
            answer[0] = null;
            return 403;
        };
        PushBindingStore concurrentStore = new PushBindingStore(
            disk, keys, jobs, deferred, new PushInstallationSecret(secretDisks, keys), ORIGIN, false
        );
        int[] wakes = {0};
        concurrentStore.setRegistrationRequired(() -> wakes[0]++);
        AtomicReference<Throwable> failure = new AtomicReference<>();
        boolean[] results = new boolean[2];
        byte[][] itemBytes = new byte[1][];
        Thread[] workers = new Thread[2];
        for (int i = 0; i < workers.length; i++) {
            final int index = i;
            workers[i] = new Thread(() -> {
                try {
                    results[index] = runJob(concurrentStore, PushBindingStore.REMOVE_JOB_ID, null);
                } catch (Throwable error) {
                    failure.compareAndSet(null, error);
                }
            });
            workers[i].start();
        }

        try {
            assertTrue(requestsEntered.await(5, TimeUnit.SECONDS));
            assertEquals(2, sent.size());
            for (Request request : sent) {
                assertNull(request.bearer);
                assertNull(request.secret);
            }
            PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
            PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, installationId(), false);
            assertTrue(secrets.confirm(ORIGIN, installationId(), replacement.hash(), replacement.hash()));
            itemBytes[0] = currentSecretDisk().bytes.clone();
            releaseResponses.countDown();
            for (Thread worker : workers) worker.join(5000);
        } finally {
            releaseResponses.countDown();
            for (Thread worker : workers) worker.join(5000);
        }

        assertNull(failure.get());
        for (Thread worker : workers) assertFalse(worker.isAlive());
        assertTrue(results[0]);
        assertTrue(results[1]);
        assertEquals(2, wakes[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(currentInstallationSecret().confirmed);
        assertTrue(Arrays.equals(itemBytes[0], currentSecretDisk().bytes));
    }

    @Test
    public void delayedAppliedOrReplayAfterRecoverySettlesItsBoundRemove() throws Exception {
        for (String outcome : new String[] {"applied", "replay"}) {
            setUp();
            String bootId = signIn();
            store.transition(bootId, 2, false, null, null);
            Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
            long generation = store.providerToken("token-2");
            int[] required = {0};
            store.setRegistrationRequired(() -> required[0]++);
            transport.status = 200;
            transport.answer = answer("applied");
            transport.duringNextPost = () -> {
                try {
                    transport.status = 403;
                    assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
                    assertNull(currentInstallationSecret());
                    transport.status = 200;
                    transport.duringNextPost = () -> {
                        try {
                            PushInstallationSecret.Item item = currentInstallationSecret();
                            assertNotNull(item);
                            assertFalse(item.confirmed);
                            transport.answer = answer("applied", opened[0]);
                            transport.answer.put("installationSecretHash", item.hash());
                        } catch (Exception error) {
                            throw new AssertionError(error);
                        }
                    };
                    assertTrue(store.register(opened[0], generation, "synthetic-bearer", false).getBoolean("confirmed"));
                    assertEquals(1, disk.json().getJSONArray("removes").length());
                    transport.status = 200;
                    transport.answer = answer(outcome);
                } catch (Exception error) {
                    throw new AssertionError(error);
                }
            };

            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

            assertEquals(3, transport.sent.size());
            assertEquals(1, required[0]);
            assertTrue(currentInstallationSecret().confirmed);
            assertEquals(0, disk.json().getJSONArray("removes").length());
        }
    }

    @Test
    public void transientSecretReadFailureDoesNotLookLikeAbsenceAndRetriesAfterRecovery() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        PushInstallationSecret.Item item = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        assertTrue(new PushInstallationSecret(secretDisks, keys)
            .confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        byte[] ciphertextBefore = currentSecretDisk().bytes.clone();
        keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic temporary Keystore failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertTrue(transport.sent.isEmpty());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(Arrays.equals(ciphertextBefore, currentSecretDisk().bytes));

        keys.installationOpenFailure = null;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(item.header(), transport.sent.get(0).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void missingWrappingAliasIsUnreadableUntilAuthenticatedRecovery() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        PushInstallationSecret.Item item = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        assertTrue(new PushInstallationSecret(secretDisks, keys)
            .confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        MemoryDisk pointer = currentSecretPointer();
        byte[] pointerBefore = pointer.bytes.clone();
        byte[] ciphertextBefore = currentSecretDisk().bytes.clone();
        String alias = secretDisks.scope(ORIGIN, installationId()) + "-" +
            new String(pointer.bytes, StandardCharsets.UTF_8);
        keys.installationAliases.remove(alias);
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertTrue(transport.sent.isEmpty());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(0, removeAttempts());
        assertTrue(Arrays.equals(pointerBefore, pointer.bytes));
        assertTrue(Arrays.equals(ciphertextBefore, currentSecretDisk().bytes));

        keys.installationAliases.put(alias, true);
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(item.header(), transport.sent.get(0).secret);
        assertTrue(Arrays.equals(pointerBefore, pointer.bytes));
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertEquals(1, required[0]);
    }

    @Test
    public void providerRuntimeFailureWhileReadingSecretBecomesRetryableWithoutMutation() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        PushInstallationSecret.Item item = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        assertTrue(new PushInstallationSecret(secretDisks, keys)
            .confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        byte[] ciphertextBefore = currentSecretDisk().bytes.clone();
        keys.installationOpenRuntimeFailure = new java.security.ProviderException("synthetic provider unavailable");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertTrue(transport.sent.isEmpty());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(Arrays.equals(ciphertextBefore, currentSecretDisk().bytes));

        keys.installationOpenRuntimeFailure = null;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(item.header(), transport.sent.get(0).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anUnreadableItemDoesNotQualifyForTheMissingItemProbe() throws Exception {
        stageAndCloseUnauthenticatedCleanup();
        PushInstallationSecret.Item unreadable = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        byte[] bytesBefore = currentSecretDisk().bytes.clone();
        keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic transient item failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertTrue(transport.sent.isEmpty());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(Arrays.equals(bytesBefore, currentSecretDisk().bytes));
        assertFalse(unreadable.confirmed);
    }

    @Test
    public void aForbiddenBearerlessRemoveOnTheConfirmedItemIsHeldNeverDroppedUntilARegisterRecovers() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        PushInstallationSecret.Item confirmed = currentInstallationSecret();
        store.transition(bootId, 2, false, null, null);
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-2");
        JSONObject pendingRegister = store.stampRegister(opened[0], generation, false);
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.sent.clear();
        transport.status = 403;

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), confirmed);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(1, removeAttempts());
        PushInstallationSecret.Item unconfirmed = currentInstallationSecret();
        assertFalse(unconfirmed.confirmed);
        assertEquals(confirmed.hash(), unconfirmed.hash());
        assertTrue(required[0] >= 1);

        // Held: no credential exists, so nothing more goes.
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());

        // The register stamped before the refusal can no longer confirm anything.
        JSONObject late = answer("applied", opened[0]);
        late.put("installationSecretHash", unconfirmed.hash());
        Object[] lateAck = store.ack(pendingRegister.getString("requestId"), 200, PushBindingStore.Answer.of(late));
        assertFalse((Boolean) lateAck[2]);
        assertFalse(currentInstallationSecret().confirmed);

        // A register stamped after it recovers, and the retained remove then settles.
        JSONObject recovery = store.stampRegister(opened[0], generation, false);
        JSONObject recovered = answer("applied", opened[0]);
        recovered.put("installationSecretHash", unconfirmed.hash());
        assertTrue((Boolean) store.ack(recovery.getString("requestId"), 200, PushBindingStore.Answer.of(recovered))[2]);
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void forbiddenResponseForReplacedSecretRetainsRemoveAndRequestsRegistration() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        store.transition(bootId, 2, false, null, null);
        PushInstallationSecret.Item sentItem = currentInstallationSecret();
        transport.sent.clear();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                assertEquals(sentItem.header(), transport.sent.get(0).secret);
                currentSecretPointer().bytes = null;
                PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
                PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, installationId(), false);
                assertTrue(secrets.confirm(ORIGIN, installationId(), replacement.hash(), replacement.hash()));
                assertFalse(sentItem.hash().equals(replacement.hash()));
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, required[0]);
        assertTrue(currentInstallationSecret().confirmed);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aDecidedSignatureOnlyAnswerKeepsTheRowForItsAuthenticatedCopy() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        keys.openFailure = new PushBindingStore.BindingException("keystore busy");
        transport.status = 409;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertNull(transport.sent.get(0).bearer);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(1, removeAttempts(0));
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.openFailure = null;
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(1).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aSignatureOnlyTransientFailureAfterBearerGivebackHasNoFurtherAttempt() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        transport.status = 503;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(8, removeAttempts(0));
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
    }

    @Test
    public void aSignatureOnlyUnauthorizedAnswerRetriesUntilItsBudgetIsSpent() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        transport.status = 401;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(8, removeAttempts(0));
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
    }

    @Test
    public void anEighthSignatureOnlyForbiddenAnswerRetainsJournalWithoutConfirmedSecret() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertNull(transport.sent.get(8).secret);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aFailedSaveOfBearerGivebackKeepsTheLastAuthenticatedAttemptForResume() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;
        transport.duringNextPost = () -> disk.failWrites = 1;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertTrue(remove.has("bearer"));
        assertEquals(8, remove.getInt("attempts"));
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());

        store.appResumed();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(16, transport.sent.size());
        for (int i = 8; i < 16; i++) assertEquals("bearer-a", transport.sent.get(i).bearer);
        assertFalse(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(17, transport.sent.size());
        assertNull(transport.sent.get(16).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anEighthUnauthorizedAnswerAfterResumeDoesNotGiveBackAnotherAttempt() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;
        transport.duringNextPost = () -> store.appResumed();

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(0, remove.getInt("attempts"));

        transport.status = 503;
        for (int i = 1; i <= 8; i++) assertEquals(i < 8, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(16, transport.sent.size());
        for (int i = 0; i < 8; i++) assertEquals("bearer-a", transport.sent.get(i).bearer);
        for (int i = 8; i < 16; i++) assertNull(transport.sent.get(i).bearer);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(16, transport.sent.size());
    }

    @Test
    public void aGivenBackSendStoppedDuringItsChargeWaitsForResume() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        disk.duringNextWrite = () -> store.stopRun("schedule-x");
        PushBindingStore.Run stopped = store.startRun("schedule-x");

        assertFalse(finishedRun(store, PushBindingStore.REMOVE_JOB_ID, null, stopped));
        assertEquals(8, transport.sent.size());
        assertEquals(8, removeAttempts(0));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(finishedRun(store, PushBindingStore.REMOVE_JOB_ID, null, store.startRun("schedule-x")));
        assertEquals(8, transport.sent.size());

        store.appResumed();
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void appResumeDoesNotGiveBackAnAlreadyDroppedBearerAgain() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        store.appResumed();
        transport.status = 503;

        for (int i = 1; i <= 8; i++) assertEquals(i < 8, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(16, transport.sent.size());
        for (int i = 8; i < 16; i++) assertNull(transport.sent.get(i).bearer);
        assertFalse(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(16, transport.sent.size());
    }

    @Test
    public void overlappingBearerUnauthorizedAnswersGiveBackOnlyOnce() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 6; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 401;
        transport.duringNextPost = () -> {
            assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            transport.status = 503;
            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            transport.status = 401;
        };

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        for (int i = 0; i < 8; i++) assertEquals("bearer-a", transport.sent.get(i).bearer);
        assertNull(transport.sent.get(8).bearer);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(8, remove.getInt("attempts"));

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
    }

    @Test
    public void aFirstSendUnauthorizedDropsTheBearerWithoutGivingBackAnAttempt() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 401;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(0).bearer);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(1, remove.getInt("attempts"));

        transport.status = 503;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertNull(transport.sent.get(1).bearer);
        assertEquals(2, removeAttempts(0));
    }

    @Test
    public void aNullPreferenceAnswerRetriesThenAnAppliedAnswerClearsTheEdit() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;
        transport.answer = null;

        assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));

        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertFalse(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
        assertEquals(2, transport.sent.size());
    }

    @Test
    public void nonDecisionPreferenceStatusesRetryAndKeepTheEditDirty() throws Exception {
        int[] statuses = {301, 405, 421, 425, 401};
        for (int status : statuses) {
            setUp();
            signIn();
            store.appStopped();
            store.edit(1, "user-a", set("done"));
            Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
            transport.status = status;

            assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
            assertEquals(1, transport.sent.size());
            assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
        }
    }

    @Test
    public void decidedPreferenceStatusesFinishWithoutClearingTheDirtyEdit() throws Exception {
        int[] statuses = {400, 409, 413, 415};
        for (int status : statuses) {
            setUp();
            signIn();
            store.appStopped();
            store.edit(1, "user-a", set("done"));
            Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
            transport.status = status;

            assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
            assertEquals(1, transport.sent.size());
            assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
        }
    }

    @Test
    public void stalePreferenceForbiddenResponseKeepsTheDirtyEditAndNewConfirmedItem() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        PushInstallationSecret.Item[] sentItem = new PushInstallationSecret.Item[1];
        PushInstallationSecret.Item[] replacement = new PushInstallationSecret.Item[1];
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                sentItem[0] = currentInstallationSecret();
                assertEquals(sentItem[0].header(), transport.sent.get(0).secret);
                currentSecretPointer().bytes = null;
                PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
                replacement[0] = secrets.getOrCreate(ORIGIN, installationId(), false);
                assertTrue(secrets.confirm(ORIGIN, installationId(), replacement[0].hash(), replacement[0].hash()));
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot);

        assertEquals(1, required[0]);
        assertEquals(1, transport.sent.size());
        assertEquals(sentItem[0].header(), transport.sent.get(0).secret);
        assertFalse(sentItem[0].hash().equals(replacement[0].hash()));
        assertTrue(currentInstallationSecret().confirmed);
        assertEquals(replacement[0].hash(), currentInstallationSecret().hash());
        assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
    }

    @Test
    public void aReplayPreferenceAnswerClearsTheEdit() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;
        transport.answer = answer("replay");

        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));

        assertFalse(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
        assertEquals(1, transport.sent.size());
    }

    @Test
    public void eightNullPreferenceAnswersExhaustTheRetryBudget() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;
        transport.answer = null;

        for (int i = 1; i <= 8; i++) assertEquals(i < 8, runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(8, transport.sent.size());
        assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(8, transport.sent.size());
    }

    @Test
    public void unknownAndNotYetPreferenceAnswersRetryWithinTheBudget() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;

        for (String outcome : new String[] {"someday", "not-yet", "not-enrolled"}) {
            transport.answer = answer(outcome);
            assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        }
        assertEquals(3, transport.sent.size());
    }

    @Test
    public void aSupersededPreferenceAnswerIsDone() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;
        transport.answer = answer("superseded");

        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(1, transport.sent.size());
    }

    @Test
    public void aClosedPreferenceAnswerIsDone() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 200;
        transport.answer = answer("closed");

        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(1, transport.sent.size());
    }

    private int removeAttempts(int index) throws JSONException {
        return disk.json().getJSONArray("removes").getJSONObject(index).getInt("attempts");
    }

    @Test
    public void aReplacedRunDoesNotSpendTheSendsOfARemoveItNeverSent() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        // While the first remove is on the wire, another login signs out and
        // its close replaces the job.
        transport.duringNextPost = () -> anotherLoginSignsOut(bootId);

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertEquals(1, removeAttempts(0));
        assertEquals(0, removeAttempts(1));
    }

    @Test
    public void aRunWhoseReplacementTheOsRefusedDoesNotSpendItEither() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        transport.duringNextPost = () -> {
            jobs.refuse = true;
            anotherLoginSignsOut(bootId);
        };

        // Its own remove is still due, so the OS runs it again, and that
        // rerun covers the new one too.
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, removeAttempts(1));

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        assertEquals(3, transport.sent.size());
        assertEquals(2, removeAttempts(0));
        assertEquals(1, removeAttempts(1));
    }

    @Test
    public void aRunFromBeforeAResumeDoesNotSpendTheFreshSends() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        transport.duringNextPost = () -> {
            store.appResumed();
            store.appStopped();
        };

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(0, removeAttempts(0));
    }

    @Test
    public void aRunFromBeforeAResumeDoesNotSpendAnEditsFreshSends() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 503;
        transport.duringNextPost = () -> {
            store.appResumed();
            store.appStopped();
        };

        runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot);

        assertEquals(0, disk.json().getInt("prefsAttempts"));
    }

    @Test
    public void aRunThatSettledAllItSentIsRunAgainForARemoveWhoseJobWasRefused() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("applied");
        transport.duringNextPost = () -> {
            jobs.refuse = true;
            anotherLoginSignsOut(bootId);
        };

        // This job is the only one the OS holds.
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(0, removeAttempts(0));

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    /** Two sign-outs' removes in the journal. */
    private void twoRemoves() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        anotherLoginSignsOut(bootId);
    }

    private boolean runRemoves(PushBindingStore.Run run) {
        return finishedRun(store, PushBindingStore.REMOVE_JOB_ID, null, run);
    }

    @Test
    public void aRunStoppedDuringItsFirstSendChargesAndSendsNoOther() throws Exception {
        twoRemoves();
        transport.status = 0;
        transport.duringNextPost = () -> store.stopRun("schedule-1");

        assertTrue(runRemoves(store.startRun("schedule-1")));

        assertEquals(1, transport.sent.size());
        assertEquals(1, removeAttempts(0));
        assertEquals(0, removeAttempts(1));

        // The rerun sends both.
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runRemoves(store.startRun("schedule-1")));
        assertEquals(3, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aStoppedRunStillSettlesTheAnswerOnTheWire() throws Exception {
        twoRemoves();
        transport.answer = answer("applied");
        transport.duringNextPost = () -> store.stopRun("schedule-1");

        assertTrue(runRemoves(store.startRun("schedule-1")));

        assertEquals(1, transport.sent.size());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(0, removeAttempts(0));
    }

    @Test
    public void aRunStoppedBeforeItBeginsSendsNothing() throws Exception {
        twoRemoves();
        PushBindingStore.Run run = store.startRun("schedule-1");
        store.stopRun("schedule-1");

        assertTrue(runRemoves(run));

        assertEquals(0, transport.sent.size());
        assertEquals(0, removeAttempts(0));
    }

    @Test
    public void aRunStoppedBeforeItBeginsPreparesNothing() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        registerCurrentSecretItem();
        transport.sent.clear();
        boolean[] signed = new boolean[1];
        keys.duringNextSign = () -> signed[0] = true;
        PushBindingStore.Run run = store.startRun("schedule-1");
        store.stopRun("schedule-1");

        assertTrue(finishedRun(store, PushBindingStore.PREFS_JOB_ID, job.snapshot, run));

        assertFalse(signed[0]);
        assertEquals(0, transport.sent.size());
    }

    @Test
    public void aRunStoppedWhileItPreparesIsNotCharged() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        registerCurrentSecretItem();
        transport.sent.clear();
        boolean[] preparationReachedSign = {false};
        keys.duringNextSign = () -> {
            preparationReachedSign[0] = true;
            store.stopRun("schedule-1");
        };

        assertTrue(finishedRun(store, PushBindingStore.PREFS_JOB_ID, job.snapshot, store.startRun("schedule-1")));

        assertTrue(preparationReachedSign[0]);
        assertEquals(0, transport.sent.size());
        assertEquals(0, disk.json().optInt("prefsAttempts"));
    }

    @Test
    public void aRunStoppedWhileItSavesItsChargeSendsNothing() throws Exception {
        twoRemoves();
        disk.duringNextWrite = () -> store.stopRun("schedule-1");

        assertTrue(runRemoves(store.startRun("schedule-1")));

        // Charged without a send; the row stays and the rerun sends it.
        assertEquals(0, transport.sent.size());
        assertEquals(1, removeAttempts(0));
        assertEquals(0, removeAttempts(1));
        transport.answer = answer("applied");
        assertFalse(runRemoves(store.startRun("schedule-1")));
        assertEquals(2, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aReplacedRunStopsAndItsReplacementSends() throws Exception {
        twoRemoves();
        transport.status = 503;
        // The replacement starts before the replaced run is stopped, and
        // keeps running through that stop.
        transport.duringNextPost = () -> {
            PushBindingStore.Run replacement = store.startRun("schedule-2");
            store.stopRun("schedule-1");
            assertTrue(runRemoves(replacement));
        };

        runRemoves(store.startRun("schedule-1"));

        assertEquals(3, transport.sent.size());
        assertEquals(2, removeAttempts(0));
        assertEquals(1, removeAttempts(1));
    }

    @Test
    public void aLateStopOfAnEndedRunLeavesAnotherScheduleSending() throws Exception {
        twoRemoves();
        transport.status = 503;
        runRemoves(store.startRun("schedule-1"));
        transport.duringNextPost = () -> store.stopRun("schedule-1");

        runRemoves(store.startRun("schedule-2"));

        assertEquals(4, transport.sent.size());
    }

    @Test
    public void aRerunOfOneScheduleIsItsOwnRun() throws Exception {
        twoRemoves();
        transport.status = 503;
        PushBindingStore.Run[] rerun = new PushBindingStore.Run[1];
        // Stopped while its request is out, and its rerun starts before it ends.
        transport.duringNextPost = () -> {
            store.stopRun("schedule-1");
            rerun[0] = store.startRun("schedule-1");
        };
        assertTrue(runRemoves(store.startRun("schedule-1")));
        assertEquals(1, transport.sent.size());

        // The rerun is not stopped, and the first run's end left it stoppable.
        transport.duringNextPost = () -> store.stopRun("schedule-1");
        assertTrue(runRemoves(rerun[0]));
        assertEquals(2, transport.sent.size());
        assertEquals(0, removeAttempts(1));
    }

    @Test
    public void aRunStoppedByAMisdirectedStopAsksToBeRunAgain() throws Exception {
        twoRemoves();
        transport.answer = answer("applied");
        PushBindingStore.Run first = store.startRun("schedule-1");
        store.stopRun("schedule-1");
        runRemoves(first);
        // A second stop of the schedule, late, reaches its rerun.
        transport.duringNextPost = () -> store.stopRun("schedule-1");

        assertTrue(runRemoves(store.startRun("schedule-1")));
        assertFalse(runRemoves(store.startRun("schedule-1")));

        assertEquals(2, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void overlappingRunsOfOneJobEachChargeTheirOwnSendAndSettleOnce() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        List<Integer> charged = new ArrayList<>();
        Runnable noteCharge = () -> {
            try {
                charged.add(removeAttempts(0));
            } catch (JSONException error) {
                throw new IllegalStateException(error);
            }
        };
        // The replacement runs to its end while this run's request is out.
        transport.duringNextPost = () -> {
            noteCharge.run();
            transport.status = 200;
            transport.answer = answerOrNull("applied");
            transport.duringNextPost = noteCharge;
            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            transport.status = 503;
            transport.answer = null;
        };

        // Its own answer is a failure, but nothing is left to run again for.
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, charged.size());
        assertEquals(Integer.valueOf(1), charged.get(0));
        assertEquals(Integer.valueOf(2), charged.get(1));
        // Each send is signed afresh by the current key: the stamp and key are the
        // same, and the (randomized) ECDSA signature bytes need not be.
        JSONObject first = new JSONObject(transport.sent.get(0).body).getJSONObject("binding");
        JSONObject second = new JSONObject(transport.sent.get(1).body).getJSONObject("binding");
        assertEquals(first.getString("stamp"), second.getString("stamp"));
        assertEquals(first.getString("publicKey"), second.getString("publicKey"));
        assertTrue(signedBy(first.getString("publicKey"), first));
        assertTrue(signedBy(second.getString("publicKey"), second));
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRunChargesEachRemoveOnlyAsItSendsIt() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        anotherLoginSignsOut(bootId);
        transport.status = 503;
        List<Integer> charged = new ArrayList<>();
        transport.duringNextPost = () -> {
            try {
                charged.add(removeAttempts(0));
                charged.add(removeAttempts(1));
            } catch (JSONException error) {
                throw new IllegalStateException(error);
            }
        };

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        // The first is charged on disk before it goes; the second not yet.
        assertEquals(Integer.valueOf(1), charged.get(0));
        assertEquals(Integer.valueOf(0), charged.get(1));
        assertEquals(1, removeAttempts(1));
    }

    @Test
    public void aProcessDeathAfterTheLastChargeKeepsTheRemoveForTheNextReset() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        for (int i = 1; i <= 7; i++) runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        // The process dies with the eighth send charged and its answer lost.
        byte[][] atDeath = new byte[1][];
        transport.duringNextPost = () -> atDeath[0] = disk.bytes.clone();
        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        disk.bytes = atDeath[0];
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        transport.sent.clear();

        // The OS's rerun in a process with no boot sends nothing.
        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(transport.sent.isEmpty());

        restarted.boot(ORIGIN, "android", "production");
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    private void anotherLoginSignsOut(String bootId) {
        try {
            store.transition(bootId, 3, true, "user-b", "family-b");
            store.transition(bootId, 4, false, null, null);
        } catch (PushBindingStore.BindingException error) {
            throw new IllegalStateException(error);
        }
    }

    private static JSONObject answerOrNull(String outcome) {
        try {
            return answer(outcome);
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
    }

    @Test
    public void aRerunOfASettledJobSendsNothing() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        // onStopJob always asks for a rerun.
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
    }

    @Test
    public void aReplacedPreferenceJobSendsNothingForTheNewerEdit() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        store.edit(1, "user-a", set("info"));

        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));

        assertTrue(transport.sent.isEmpty());
        assertEquals(0, disk.json().getInt("prefsAttempts"));
    }

    @Test
    public void anEditIsSentEightTimesUntilALifecycleReset() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 503;
        for (int i = 1; i <= 8; i++) {
            assertEquals(i < 8, runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        }
        assertEquals(8, transport.sent.size());

        // A stop that beat the finish has the OS run it again.
        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(8, transport.sent.size());

        store.appResumed();
        store.appStopped();
        Job fresh = jobs.last(PushBindingStore.PREFS_JOB_ID);
        runJob(store, PushBindingStore.PREFS_JOB_ID, fresh.snapshot);
        assertEquals(9, transport.sent.size());
    }

    @Test
    public void aJobThatCannotReadItsStateIsRunAgain() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        // A process the OS started only for the job.
        PushBindingStore restarted = restart(new RecordingJobs());

        disk.failReads = 1;
        assertTrue(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(transport.sent.isEmpty());

        transport.answer = answer("applied");
        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anEditIsNotSentWhileACredentialChangeIsUnrecorded() throws Exception {
        String bootId = signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(bootId, 2, false, null, null));

        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));

        assertTrue(transport.sent.isEmpty());
        assertEquals(0, disk.json().getInt("prefsAttempts"));
    }

    @Test
    public void aRemoveSettledWhileAnEarlierOneIsOnTheWireIsNotSent() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        anotherLoginSignsOut(bootId);
        transport.answer = answer("applied");
        // Another run settles both while this one's first request is out.
        transport.duringNextPost = () -> runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(3, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRequestThatCannotBePreparedIsNotChargedAndIsRunAgain() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        for (int i = 0; i < 9; i++) {
            // Keeping the fresh stamp fails.
            keys.duringNextSign = () -> disk.failWrites = 1;
            assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        }
        assertTrue(transport.sent.isEmpty());
        assertEquals(0, disk.json().getInt("prefsAttempts"));

        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot));
        assertEquals(1, transport.sent.size());
    }

    @Test
    public void untrustedEndpointCannotReplaceAnOutstandingPreferenceEdit() throws Exception {
        signIn();
        store.edit(1, "user-a", set("done"));
        byte[] before = disk.bytes.clone();

        assertThrows(PushBindingStore.BindingException.class,
            () -> store.boot("https://other.example.test", "android", "production"));

        assertTrue(Arrays.equals(before, disk.bytes));
        assertTrue(transport.sent.isEmpty());
    }

    @Test
    public void installationSecretIsDurableUnconfirmedAndReusedAfterRestart() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item created = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        MemoryDisk scopedDisk = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);

        assertEquals(32, Base64.getUrlDecoder().decode(created.header()).length);
        assertFalse(created.confirmed);
        assertNotNull(scopedDisk.bytes);
        assertFalse(new String(scopedDisk.bytes, StandardCharsets.UTF_8).contains(created.header()));
        assertNotNull(pointer.bytes);
        assertEquals(32, new String(pointer.bytes, StandardCharsets.UTF_8).length());
        assertEquals(64, created.hash().length());
        assertEquals(43, created.header().length());
        assertTrue(created.hash().matches("[0-9a-f]{64}"));

        PushInstallationSecret.Item reopened = new PushInstallationSecret(secretDisks, keys).read(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        assertNotNull(reopened);
        assertFalse(reopened.confirmed);
        assertTrue(created.header().equals(reopened.header()));
        assertTrue(created.header().equals(secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false).header()));
    }

    @Test
    public void installationSecretConfirmsOnlyWhenRequestEchoAndCurrentItemMatch() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item first = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        String firstHash = first.hash();

        assertFalse(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, null, firstHash));
        assertFalse(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, firstHash, null));
        assertFalse(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, firstHash, firstHash + "0"));
        assertFalse(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).confirmed);

        assertTrue(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, firstHash, firstHash));
        assertTrue(new PushInstallationSecret(secretDisks, keys).read(ORIGIN, SECRET_TEST_INSTALLATION_ID).confirmed);

        // Losing the device-only item creates a new unconfirmed item. An
        // acknowledgement for the former item cannot confirm its replacement.
        secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes = null;
        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        assertFalse(first.header().equals(replacement.header()));
        assertFalse(replacement.confirmed);
        assertFalse(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, firstHash, firstHash));
        assertFalse(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).confirmed);
    }

    @Test
    public void installationSecretsCoexistByOriginAndInstallationIdentity() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        assertEquals(PRODUCTION_ORIGIN, PushBindingStore.compiledOrigin("ai.traycer.app.android"));
        assertEquals(STAGING_ORIGIN, PushBindingStore.compiledOrigin("ai.traycer.app.android.staging"));
        PushInstallationSecret.Item production = secrets.getOrCreate(PRODUCTION_ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        String productionHash = production.hash();
        assertTrue(secrets.confirm(PRODUCTION_ORIGIN, SECRET_TEST_INSTALLATION_ID, productionHash, productionHash));

        PushInstallationSecret.Item staging = secrets.getOrCreate(STAGING_ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        PushInstallationSecret.Item newIdentity = secrets.getOrCreate(PRODUCTION_ORIGIN, "new-installation-id", false);

        assertFalse(staging.confirmed);
        assertFalse(newIdentity.confirmed);
        assertFalse(production.header().equals(staging.header()));
        assertFalse(production.header().equals(newIdentity.header()));
        assertTrue(secrets.read(PRODUCTION_ORIGIN, SECRET_TEST_INSTALLATION_ID).confirmed);
        assertEquals(productionHash, secrets.read(PRODUCTION_ORIGIN, SECRET_TEST_INSTALLATION_ID).hash());
        assertTrue(staging.header().equals(secrets.read(STAGING_ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
        assertTrue(newIdentity.header().equals(secrets.read(PRODUCTION_ORIGIN, "new-installation-id").header()));
    }

    @Test
    public void readableItemWithMismatchedEmbeddedScopeFailsClosedAndKeepsBothScopes() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item original = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        byte[] originalBytes = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes.clone();

        String otherScope = secretDisks.scope(OTHER_ORIGIN, SECRET_TEST_INSTALLATION_ID);
        String malformedId = "0123456789abcdef0123456789abcdef";
        String malformedFile = otherScope + "-" + malformedId;
        JSONObject misplaced = new JSONObject();
        misplaced.put("secret", original.header());
        misplaced.put("confirmed", true);
        misplaced.put("origin", ORIGIN);
        misplaced.put("installationId", SECRET_TEST_INSTALLATION_ID);
        MemoryDisk pointer = secretDisks.pointerForIdentity(OTHER_ORIGIN, SECRET_TEST_INSTALLATION_ID);
        pointer.bytes = malformedId.getBytes(StandardCharsets.UTF_8);
        MemoryDisk misplacedItem = secretDisks.byScope.computeIfAbsent(malformedFile, ignored -> new MemoryDisk());
        misplacedItem.bytes = keys.sealInstallationNew(malformedFile, misplaced.toString()).getBytes(StandardCharsets.UTF_8);
        byte[] corruptBytes = misplacedItem.bytes.clone();

        assertThrows(PushBindingStore.BindingException.class, () -> secrets.read(OTHER_ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.confirm(
            OTHER_ORIGIN, SECRET_TEST_INSTALLATION_ID, original.hash(), original.hash()
        ));
        PushInstallationSecret.Item recovered = secrets.getOrCreate(OTHER_ORIGIN, SECRET_TEST_INSTALLATION_ID, false);

        assertFalse(original.header().equals(recovered.header()));
        assertFalse(recovered.confirmed);
        assertFalse(Arrays.equals(pointer.bytes, malformedId.getBytes(StandardCharsets.UTF_8)));
        assertTrue(Arrays.equals(corruptBytes, misplacedItem.bytes));
        assertTrue(Arrays.equals(originalBytes, secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes));
        assertTrue(original.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void malformedScopedSecretReadFailsClosedAndRecoverySwitchesToFreshPair() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item original = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        byte[] oldPointer = pointer.bytes.clone();
        String oldPair = secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID) + "-" + new String(oldPointer, StandardCharsets.UTF_8);
        keys.installationOpenPlaintext = "{malformed";

        assertThrows(PushBindingStore.BindingException.class, () -> secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);

        assertFalse(Arrays.equals(oldPointer, pointer.bytes));
        assertNull(secretDisks.byScope.get(oldPair));
        assertFalse(keys.installationAliases.containsKey(oldPair));
        assertFalse(original.header().equals(replacement.header()));
        assertFalse(replacement.confirmed);
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        keys.installationOpenPlaintext = null;
        assertTrue(replacement.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void oldIssuer403HoldsHeaderlessProbeAndNeverTouchesCurrentOriginItem() throws Exception {
        String oldBootId = signIn();
        store.transition(oldBootId, 2, false, null, null);
        String oldInstallationId = disk.json().getString("installationId");
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item currentOriginItem = secrets.getOrCreate(OTHER_ORIGIN, oldInstallationId, false);
        assertTrue(secrets.confirm(OTHER_ORIGIN, oldInstallationId, currentOriginItem.hash(), currentOriginItem.hash()));
        byte[] currentItemBytes = secretDisks.forIdentity(OTHER_ORIGIN, oldInstallationId).bytes.clone();
        assertEquals(1, disk.json().getJSONArray("removes").length());

        PushBindingStore currentOriginStore = new PushBindingStore(
            disk, keys, jobs, transport, secrets, OTHER_ORIGIN, false
        );
        currentOriginStore.boot(OTHER_ORIGIN, "android", "staging");
        transport.sent.clear();
        transport.status = 403;

        assertFalse(runJob(currentOriginStore, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertEquals(ORIGIN, remove.getString("origin"));
        assertFalse(remove.has("bearer"));
        assertEquals(oldInstallationId, stampFields(transport.sent.get(0).body).getString("installationId"));
        assertEquals(ORIGIN, stampFields(transport.sent.get(0).body).getString("origin"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNull(secrets.read(ORIGIN, oldInstallationId));
        assertTrue(secrets.read(OTHER_ORIGIN, oldInstallationId).confirmed);
        assertTrue(Arrays.equals(currentItemBytes, secretDisks.forIdentity(OTHER_ORIGIN, oldInstallationId).bytes));

        int attemptsAtHold = disk.json().getJSONArray("removes").getJSONObject(0).getInt("attempts");
        assertFalse(runJob(currentOriginStore, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(attemptsAtHold, disk.json().getJSONArray("removes").getJSONObject(0).getInt("attempts"));

        PushBindingStore restarted = new PushBindingStore(
            disk, keys, new RecordingJobs(), transport, secrets, OTHER_ORIGIN, false
        );
        restarted.boot(OTHER_ORIGIN, "android", "staging");
        transport.status = 403;

        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(1).url);
        assertNull(transport.sent.get(1).bearer);
        assertNull(transport.sent.get(1).secret);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertNull(secrets.read(ORIGIN, oldInstallationId));
        assertTrue(secrets.read(OTHER_ORIGIN, oldInstallationId).confirmed);
        assertTrue(Arrays.equals(currentItemBytes, secretDisks.forIdentity(OTHER_ORIGIN, oldInstallationId).bytes));

    }

    @Test
    public void oldIssuerScopedBearerRetriesNotEnrolledAcrossRestartWithoutSecret() throws Exception {
        String oldBootId = signIn();
        store.stageCleanup("user-a", "family-a", "synthetic-old-issuer-bearer");
        store.transition(oldBootId, 2, false, null, null);
        PushBindingStore otherBuild = new PushBindingStore(
            disk, keys, jobs, transport, new PushInstallationSecret(secretDisks, keys), OTHER_ORIGIN, false
        );
        otherBuild.boot(OTHER_ORIGIN, "android", "staging");
        transport.answer = answer("not-enrolled");

        assertTrue(runJob(otherBuild, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertEquals("synthetic-old-issuer-bearer", transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        assertTrue(runJob(otherBuild, PushBindingStore.REMOVE_JOB_ID, null));
        PushBindingStore restarted = new PushBindingStore(
            disk, keys, new RecordingJobs(), transport, new PushInstallationSecret(secretDisks, keys), OTHER_ORIGIN, false
        );
        restarted.boot(OTHER_ORIGIN, "android", "staging");
        assertTrue(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(3, transport.sent.size());
        for (Request request : transport.sent) {
            assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", request.url);
            assertEquals("synthetic-old-issuer-bearer", request.bearer);
            assertNull(request.secret);
        }
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void corruptBindingStateFailsClosedWithoutReplacingJournalBytes() throws Exception {
        byte[] corruptJournal = "{\"removes\":[{\"requestId\":\"synthetic-request\"}]}".getBytes(StandardCharsets.UTF_8);
        disk.bytes = corruptJournal.clone();
        PushBindingStore restarted = restart(new RecordingJobs());

        assertThrows(PushBindingStore.BindingException.class, () -> restarted.boot(ORIGIN, "android", "production"));

        assertTrue(Arrays.equals(corruptJournal, disk.bytes));
    }

    @Test
    public void failedSecretOrConfirmationWritesNeverExposeUncommittedState() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        secretDisks.failNextItemWrites = 1;

        assertThrows(PushBindingStore.BindingException.class, () -> secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false));
        assertNull(pointer.bytes);
        assertNull(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID));

        PushInstallationSecret.Item stored = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        MemoryDisk item = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        byte[] pointerBeforeConfirm = pointer.bytes.clone();
        String hash = stored.hash();
        item.failWrites = 1;

        assertThrows(PushBindingStore.BindingException.class, () -> secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, hash, hash));
        PushInstallationSecret.Item afterFailedConfirm = secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        assertNotNull(afterFailedConfirm);
        assertFalse(afterFailedConfirm.confirmed);
        assertTrue(stored.header().equals(afterFailedConfirm.header()));
        assertTrue(Arrays.equals(pointerBeforeConfirm, pointer.bytes));

        item.failReads = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertTrue(stored.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void interruptedNewPairCreationNeverPublishesAnIncompletePointer() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        String scope = secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID);

        keys.failNextNewAliasCreation = true;
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false));
        assertNull(pointer.bytes);
        assertEquals(0, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));

        keys.failAfterNewAliasCreation = true;
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false));
        assertNull(pointer.bytes);
        assertEquals(0, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertEquals(1, keys.installationAliases.size());
        assertTrue(keys.installationAliases.keySet().iterator().next().startsWith(scope + "-"));

        PushInstallationSecret.Item recovered = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        assertNotNull(pointer.bytes);
        assertEquals(32, new String(pointer.bytes, StandardCharsets.UTF_8).length());
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertFalse(recovered.confirmed);
        assertTrue(keys.installationAliases.size() >= 2);
    }

    @Test
    public void startupSweepReclaimsFirstCreationOrphanAndKeepsLivePairsAcrossScopes() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        String identity = SECRET_TEST_INSTALLATION_ID;
        PushInstallationSecret.Item production = secrets.getOrCreate(ORIGIN, identity, false);
        PushInstallationSecret.Item staging = secrets.getOrCreate(OTHER_ORIGIN, identity, false);
        String productionPair = secretDisks.scope(ORIGIN, identity) + "-" + new String(
            secretDisks.pointerForIdentity(ORIGIN, identity).bytes, StandardCharsets.UTF_8
        );
        String stagingPair = secretDisks.scope(OTHER_ORIGIN, identity) + "-" + new String(
            secretDisks.pointerForIdentity(OTHER_ORIGIN, identity).bytes, StandardCharsets.UTF_8
        );
        String abandoned = addOrphan(ORIGIN, "crash-before-pointer", "00000000000000000000000000000001");

        secrets.sweep();

        assertNull(secretDisks.byScope.get(abandoned));
        assertFalse(keys.installationAliases.containsKey(abandoned));
        assertTrue(keys.installationAliases.containsKey(productionPair));
        assertTrue(keys.installationAliases.containsKey(stagingPair));
        assertTrue(production.header().equals(secrets.read(ORIGIN, identity).header()));
        assertTrue(staging.header().equals(secrets.read(OTHER_ORIGIN, identity).header()));
    }

    @Test
    public void corruptPointerPreservesCandidatesUntilAuthenticatedReplacementThenNextSweepReclaims() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        String scope = secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        String previousId = new String(secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes, StandardCharsets.UTF_8);
        String oldPair = scope + "-" + previousId;
        MemoryDisk oldItem = secretDisks.byScope.get(oldPair);
        byte[] oldCiphertext = oldItem.bytes.clone();
        PushInstallationSecret.Item healthyLive = secrets.getOrCreate(OTHER_ORIGIN, "healthy-scope", false);
        String healthyScope = secretDisks.scope(OTHER_ORIGIN, "healthy-scope");
        String healthyPair = healthyScope + "-" + new String(
            secretDisks.pointerForIdentity(OTHER_ORIGIN, "healthy-scope").bytes, StandardCharsets.UTF_8
        );
        String healthyOrphan = addOrphan(OTHER_ORIGIN, "healthy-scope", "00000000000000000000000000000009");
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        pointer.bytes = "corrupt-pointer".getBytes(StandardCharsets.UTF_8);

        secrets.sweep();

        assertTrue(Arrays.equals(oldCiphertext, oldItem.bytes));
        assertTrue(keys.installationAliases.containsKey(oldPair));
        assertNull(secretDisks.byScope.get(healthyOrphan));
        assertFalse(keys.installationAliases.containsKey(healthyOrphan));
        assertTrue(keys.installationAliases.containsKey(healthyPair));
        assertTrue(healthyLive.header().equals(secrets.read(OTHER_ORIGIN, "healthy-scope").header()));

        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        String newPair = scope + "-" + new String(pointer.bytes, StandardCharsets.UTF_8);
        assertFalse(oldPair.equals(newPair));
        assertTrue(Arrays.equals(oldCiphertext, oldItem.bytes));
        assertTrue(keys.installationAliases.containsKey(oldPair));
        assertNotNull(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertFalse(replacement.confirmed);

        new PushInstallationSecret(secretDisks, keys).sweep();

        assertFalse(keys.installationAliases.containsKey(oldPair));
        assertNull(secretDisks.byScope.get(oldPair));
        assertTrue(keys.installationAliases.containsKey(newPair));
        assertTrue(replacement.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void incompleteDiskOrAliasInventoryDeletesNothing() {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        String diskCandidate = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000002");
        secretDisks.failCandidateRead = true;

        secrets.sweep();

        assertNotNull(secretDisks.byScope.get(diskCandidate));
        assertTrue(secretDisks.deletions.isEmpty());

        secretDisks.failCandidateRead = false;
        keys.failInstallationCandidates = true;
        secrets.sweep();

        assertNotNull(secretDisks.byScope.get(diskCandidate));
        assertTrue(secretDisks.deletions.isEmpty());
        assertTrue(keys.installationAliases.containsKey(diskCandidate));
    }

    @Test
    public void transientPointerReadFailureSkipsOnlyItsScopeForThisSweep() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item current = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        String livePair = secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID) + "-" + new String(
            secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes, StandardCharsets.UTF_8
        );
        String orphan = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000004");
        String healthyOrphan = addOrphan(OTHER_ORIGIN, "healthy-scope", "00000000000000000000000000000008");
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        pointer.failReads = 1;

        secrets.sweep();

        assertNotNull(secretDisks.byScope.get(livePair));
        assertNotNull(secretDisks.byScope.get(orphan));
        assertNull(secretDisks.byScope.get(healthyOrphan));
        assertTrue(keys.installationAliases.containsKey(livePair));
        assertTrue(keys.installationAliases.containsKey(orphan));
        assertFalse(keys.installationAliases.containsKey(healthyOrphan));
        assertTrue(secretDisks.deletions.contains(healthyOrphan));
        assertTrue(current.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void sweepContinuesAfterMoreThanOneBatchOfDeletionFailures() {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        List<String> candidates = new ArrayList<>();
        for (int index = 1; index <= 70; index++) {
            String candidate = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, String.format(java.util.Locale.ROOT, "%032x", index));
            candidates.add(candidate);
        }
        for (int index = 0; index < 66; index++) secretDisks.failedDeletions.add(candidates.get(index));

        secrets.sweep();

        assertEquals(70, secretDisks.deletions.size());
        for (int index = 0; index < 66; index++) {
            assertNotNull("failed candidate must remain for a later sweep", secretDisks.byScope.get(candidates.get(index)));
        }
        for (int index = 66; index < candidates.size(); index++) {
            assertNull("a failed prefix must not starve later candidates", secretDisks.byScope.get(candidates.get(index)));
        }
    }

    @Test
    public void abandonedPointerStagingIsDeletedWithoutChangingTheLivePair() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item current = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        MemoryDisk currentItem = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        byte[] itemBytes = currentItem.bytes.clone();
        String staging = secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID) + "-pointer.new";
        secretDisks.byScope.computeIfAbsent(staging, ignored -> new MemoryDisk()).bytes = new byte[] { 9 };
        secretDisks.failStagingDelete = true;

        secrets.sweep();

        assertNotNull(secretDisks.byScope.get(staging));
        assertTrue(Arrays.equals(itemBytes, currentItem.bytes));

        secretDisks.failStagingDelete = false;
        secrets.sweep();

        assertNull(secretDisks.byScope.get(staging));
        assertTrue(Arrays.equals(itemBytes, currentItem.bytes));
        assertTrue(current.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void interruptedSweepCanResumeOnTheNextStartup() {
        PushInstallationSecret firstProcess = new PushInstallationSecret(secretDisks, keys);
        String first = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000005");
        String second = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000006");
        secretDisks.crashDuringDeletion = new AssertionError("synthetic process interruption");
        secretDisks.crashOnDeletionNumber = 2;

        assertThrows(AssertionError.class, firstProcess::sweep);

        assertNull(secretDisks.byScope.get(first));
        assertNotNull(secretDisks.byScope.get(second));

        new PushInstallationSecret(secretDisks, keys).sweep();

        assertNull(secretDisks.byScope.get(second));
    }

    @Test
    public void sweepSerializesCandidateDeletionWithConcurrentScopedCreation() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        String orphan = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000007");
        CountDownLatch writerStarted = new CountDownLatch(1);
        CountDownLatch writerFinished = new CountDownLatch(1);
        AtomicReference<Throwable> writerFailure = new AtomicReference<>();
        secretDisks.duringDelete = () -> {
            Thread writer = new Thread(() -> {
                writerStarted.countDown();
                try {
                    secrets.getOrCreate(OTHER_ORIGIN, "concurrent-installation", false);
                } catch (Throwable error) {
                    writerFailure.set(error);
                } finally {
                    writerFinished.countDown();
                }
            });
            writer.start();
            try {
                assertTrue(writerStarted.await(2, TimeUnit.SECONDS));
                assertFalse("creation must wait while sweep owns the shared lock", writerFinished.await(100, TimeUnit.MILLISECONDS));
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new AssertionError(error);
            }
        };

        secrets.sweep();

        assertTrue(writerFinished.await(2, TimeUnit.SECONDS));
        assertNull(writerFailure.get());
        assertNull(secretDisks.byScope.get(orphan));
        assertNotNull(secrets.read(OTHER_ORIGIN, "concurrent-installation"));
    }

    @Test
    public void startupSweepIsDispatchedOffTheCallingPath() {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        String abandoned = addOrphan(ORIGIN, SECRET_TEST_INSTALLATION_ID, "00000000000000000000000000000003");
        List<Runnable> dispatched = new ArrayList<>();
        Executor executor = dispatched::add;

        PushBindingStore.dispatchSweep(secrets, executor);

        assertEquals(1, dispatched.size());
        assertNotNull(secretDisks.byScope.get(abandoned));
        assertEquals(0, secretDisks.candidateReads);
        dispatched.get(0).run();
        assertNull(secretDisks.byScope.get(abandoned));
        assertEquals(1, secretDisks.candidateReads);
    }

    @Test
    public void secureItemWriteRefusesSymlinkStagingWithoutTouchingItsTarget() throws Exception {
        Path directory = Files.createTempDirectory("push-installation-secret");
        Path destination = directory.resolve("item");
        Path staging = directory.resolve("item.new");
        Path target = directory.resolve("outside");
        byte[] targetBytes = "preserve-this-target".getBytes(StandardCharsets.UTF_8);
        Files.write(target, targetBytes);
        Files.createSymbolicLink(staging, target.getFileName());

        assertThrows(IOException.class, () -> new PushBindingAndroid.FileDisk(destination.toFile(), true).write("replacement".getBytes(StandardCharsets.UTF_8)));

        assertTrue(Arrays.equals(targetBytes, Files.readAllBytes(target)));
        assertTrue(Files.isSymbolicLink(staging));
        assertFalse(Files.exists(destination));
        Files.delete(staging);
        Files.delete(target);
        Files.delete(directory);
    }

    @Test
    public void filesystemInventoryMarksSymlinkPointerUnreadableAndKeepsItsScopedOrphan() throws Exception {
        Path directory = Files.createTempDirectory("push-installation-inventory");
        String scope = "a".repeat(64);
        String id = "b".repeat(32);
        Path target = directory.resolve("pointer-target");
        Path pointer = directory.resolve("push-installation-secret-" + scope + "-pointer");
        Path staging = directory.resolve("push-installation-secret-" + scope + "-pointer.new");
        Path item = directory.resolve("push-installation-secret-" + scope + "-" + id);
        Files.write(target, id.getBytes(StandardCharsets.UTF_8));
        Files.createSymbolicLink(pointer, target.getFileName());
        Files.write(staging, new byte[] { 7 });
        Files.write(item, new byte[] { 1, 2, 3 });
        keys.installationAliases.put(scope + "-" + id, true);
        PushBindingAndroid.InstallationDisks files = new PushBindingAndroid.InstallationDisks(directory.toFile());

        List<String> inventory = files.candidates();
        assertTrue(inventory.contains(scope + "-pointer-unreadable"));
        assertTrue(inventory.contains(scope + "-pointer-staging"));

        new PushInstallationSecret(files, keys).sweep();

        assertTrue(Files.exists(item));
        assertTrue(keys.installationAliases.containsKey(scope + "-" + id));
        assertTrue(Files.isSymbolicLink(pointer));
        assertTrue(Arrays.equals(id.getBytes(StandardCharsets.UTF_8), Files.readAllBytes(target)));
        Files.delete(item);
        Files.delete(staging);
        Files.delete(pointer);
        Files.delete(target);
        Files.delete(directory);
    }

    @Test
    public void mainProcessGuardRejectsSecondaryProcess() {
        assertThrows(IllegalStateException.class,
            () -> PushBindingAndroid.requireMainProcess("ai.traycer.app.android", "ai.traycer.app.android:hostpage"));
        assertThrows(IllegalStateException.class,
            () -> PushBindingAndroid.requireMainProcess("ai.traycer.app.android", null));
        PushBindingAndroid.requireMainProcess("ai.traycer.app.android", "ai.traycer.app.android");
    }

    @Test
    public void failedPointerSwitchLeavesOldPairReadableAndOrphanPairUnpublished() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item original = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        MemoryDisk pointer = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        byte[] oldPointer = pointer.bytes.clone();
        MemoryDisk oldItem = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        byte[] oldCiphertext = oldItem.bytes.clone();

        keys.installationOpenFailure = new PushBindingStore.UnusableSecretException("synthetic permanently unreadable existing item");
        pointer.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false));
        assertTrue(Arrays.equals(oldPointer, pointer.bytes));
        assertTrue(Arrays.equals(oldCiphertext, oldItem.bytes));
        assertEquals(2, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));

        keys.installationOpenFailure = null;
        assertTrue(original.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
        assertTrue(Arrays.equals(oldPointer, pointer.bytes));
    }

    @Test
    public void nativeRegisterStoresUnconfirmedSecretBeforeSendingOnlyItsSignedHash() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        transport.duringNextPost = () -> {
            Request request = transport.sent.get(0);
            try {
                PushInstallationSecret.Item item = currentInstallationSecret();
                assertNotNull(item);
                assertFalse(item.confirmed);
                assertNotNull(currentSecretDisk().bytes);
                assertNull(request.secret);
                assertEquals(item.hash(), signedRegisterFields(request).getString("installationSecretHash"));
                assertFalse(request.body.contains(item.header()));
                assertFalse(new JSONObject(request.body).toString().contains(item.header()));
                transport.answer = answer("applied");
                transport.answer.put("installationSecretHash", item.hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        JSONObject result = store.register(1, generation, "synthetic-bearer", false);

        assertEquals("ok", result.getJSONObject("result").getString("kind"));
        assertEquals(ORIGIN + "/api/v3/user/push-tokens", transport.sent.get(0).url);
        assertTrue(result.getBoolean("confirmed"));
        assertTrue(currentInstallationSecret().confirmed);
        assertFalse(result.toString().contains(currentInstallationSecret().header()));
    }

    @Test
    public void nativeRegisterRequiresAppliedEchoMatchingRequestAndCurrentSecret() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");

        transport.answer = answer("applied");
        assertFalse(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        PushInstallationSecret.Item original = currentInstallationSecret();
        assertNotNull(original);
        String originalHash = original.hash();

        JSONObject wrongEcho = answer("applied");
        wrongEcho.put("installationSecretHash", originalHash + "0");
        transport.answer = wrongEcho;
        assertFalse(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));

        for (String outcome : new String[] {"closed", "superseded"}) {
            JSONObject nonApplied = answer(outcome);
            nonApplied.put("installationSecretHash", originalHash);
            transport.answer = nonApplied;
            assertFalse(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        }

        transport.answer = answer("applied");
        transport.answer.put("installationSecretHash", originalHash);
        assertTrue(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        assertTrue(currentInstallationSecret().confirmed);
    }

    @Test
    public void nativeRegisterRetryAfterRestartReusesSecretAfterLostResponse() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        transport.status = 0;

        JSONObject lost = store.register(1, generation, "synthetic-bearer", false);

        assertEquals("network-error", lost.getJSONObject("result").getString("kind"));
        String firstHash = signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash");
        PushInstallationSecret.Item pending = currentInstallationSecret();
        assertNotNull(pending);
        assertFalse(pending.confirmed);

        store = restart(new RecordingJobs());
        store.boot(ORIGIN, "android", "production");
        transport.status = 200;
        transport.duringNextPost = () -> {
            try {
                PushInstallationSecret.Item item = currentInstallationSecret();
                assertNotNull(item);
                assertFalse(item.confirmed);
                assertEquals(firstHash, item.hash());
                transport.answer = answer("replay");
                transport.answer.put("installationSecretHash", item.hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        JSONObject retry = store.register(1, generation, "synthetic-bearer", false);

        assertTrue(retry.getBoolean("confirmed"));
        assertEquals(firstHash, signedRegisterFields(transport.sent.get(1)).getString("installationSecretHash"));
        assertTrue(currentInstallationSecret().confirmed);
    }

    @Test
    public void failedNativeRegisterKeepsTheSameScopedSecretUnconfirmed() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        transport.status = 403;

        JSONObject rejected = store.register(1, generation, "synthetic-bearer", false);

        assertEquals("unauthorized", rejected.getJSONObject("result").getString("kind"));
        assertFalse(rejected.getBoolean("confirmed"));
        PushInstallationSecret.Item pending = currentInstallationSecret();
        assertNotNull(pending);
        assertFalse(pending.confirmed);
        String pendingHash = pending.hash();

        transport.status = 200;
        transport.answer = answer("applied");
        transport.answer.put("installationSecretHash", pendingHash);
        assertTrue(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        assertEquals(pendingHash, currentInstallationSecret().hash());
    }

    @Test
    public void delayedRegisterSuccessCannotConfirmReplacementSecret() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        transport.duringNextPost = () -> {
            try {
                String sentHash = signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash");
                currentSecretPointer().bytes = null;
                PushInstallationSecret.Item replacement = new PushInstallationSecret(secretDisks, keys)
                    .getOrCreate(ORIGIN, installationId(), false);
                assertFalse(sentHash.equals(replacement.hash()));
                transport.answer = answer("applied");
                transport.answer.put("installationSecretHash", sentHash);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        JSONObject result = store.register(1, generation, "synthetic-bearer", false);

        assertFalse(result.getBoolean("confirmed"));
        assertFalse(currentInstallationSecret().confirmed);
    }

    @Test
    public void legacyClosedRecoveryRegisterReopensButDoesNotReleasePendingRemoval() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-2");
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        transport.status = 200;
        transport.duringNextPost = () -> {
            try {
                JSONObject closed = answer("closed", opened[0]);
                closed.put("closedReason", "legacy");
                transport.answer = closed;
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        JSONObject recovery = store.register(opened[0], generation, "synthetic-bearer", false);

        assertTrue(recovery.getBoolean("reopen"));
        assertEquals(3, recovery.getLong("incarnation"));
        assertFalse(recovery.getBoolean("confirmed"));
        assertFalse(currentInstallationSecret().confirmed);
        assertEquals(2, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
    }

    @Test
    public void aRegistrationDemandBeforeListenerInstallationIsReplayedOnce() throws Exception {
        String bootId = signIn();
        registerCurrentSecretItem();
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(1, removeAttempts());
        int[] wakes = {0};
        Runnable listener = () -> wakes[0]++;
        store.setRegistrationRequired(listener);

        assertEquals(1, wakes[0]);
        store.setRegistrationRequired(listener);
        assertEquals(1, wakes[0]);
    }

    @Test
    public void aRegistrationDemandLostWithAReplacedListenerIsReplayedOnceToEachReplacement() throws Exception {
        String bootId = signIn();
        registerCurrentSecretItem();
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 403;
        List<String> posts = new ArrayList<>();
        Runnable first = () -> posts.add("first");
        Runnable replacement = () -> posts.add("replacement");
        Runnable afterTeardown = () -> posts.add("after teardown");
        store.setRegistrationRequired(first);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(Arrays.asList("first"), posts);

        // The bridge post can still be queued when the listener is replaced.
        store.setRegistrationRequired(replacement);
        store.clearRegistrationRequired(first);
        store.setRegistrationRequired(replacement);
        store.clearRegistrationRequired(replacement);
        store.setRegistrationRequired(afterTeardown);
        assertEquals(Arrays.asList("first", "replacement", "after teardown"), posts);

        long nextIncarnation = store.transition(bootId, 3, true, "user-a", "family-a")[0];
        long generation = store.providerToken("listener-recovery");
        transport.status = 200;
        HeldAnswer recovery = registerAnsweredAfter(nextIncarnation, generation, nextIncarnation, () -> {});
        assertTrue(recovery.result.getBoolean("confirmed"));
        store.clearRegistrationRequired(afterTeardown);
        store.setRegistrationRequired(() -> posts.add("after confirmation"));
        assertEquals(3, posts.size());
    }

    @Test
    public void clearingAnOldRegistrationListenerPreservesItsReplacement() throws Exception {
        String bootId = signIn();
        registerCurrentSecretItem();
        int[] oldWakes = {0};
        int[] currentWakes = {0};
        Runnable oldListener = () -> oldWakes[0]++;
        Runnable currentListener = () -> currentWakes[0]++;
        store.setRegistrationRequired(oldListener);
        store.setRegistrationRequired(currentListener);
        store.clearRegistrationRequired(oldListener);
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(0, oldWakes[0]);
        assertEquals(1, currentWakes[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void unreadableItemForOneRemoveDoesNotStarveAnIndependentScopedBearer() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        String firstRemoveId = disk.json().getJSONArray("removes").getJSONObject(0).getString("requestId");
        store.transition(bootId, 3, true, "user-b", "family-b");
        store.stageCleanup("user-b", "family-b", "synthetic-bearer-b");
        store.transition(bootId, 4, false, null, null);
        PushInstallationSecret.Item item = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        assertTrue(new PushInstallationSecret(secretDisks, keys)
            .confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic temporary scoped item read failure");
        transport.answer = answer("applied");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals("synthetic-bearer-b", transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        JSONArray removes = disk.json().getJSONArray("removes");
        assertEquals(1, removes.length());
        assertEquals(firstRemoveId, removes.getJSONObject(0).getString("requestId"));
        assertFalse(removes.getJSONObject(0).has("bearer"));
        keys.installationOpenFailure = null;
        assertTrue(item.header().equals(currentInstallationSecret().header()));
        assertTrue(currentInstallationSecret().confirmed);
    }

    @Test
    public void unreadableRetainedBearerDoesNotBlockSignedCloseOrEraseItsCleanupObligation() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item item = registerCurrentSecretItem();
        transport.sent.clear();
        store.stageCleanup("user-a", "family-a", "synthetic-cleanup-bearer");
        store.transition(bootId, 2, false, null, null);
        keys.openFailure = new PushBindingStore.BindingException("synthetic bearer Keystore unavailable");
        transport.answer = answer("applied");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertNull(transport.sent.get(0).bearer);
        assertEquals(item.header(), transport.sent.get(0).secret);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
        assertTrue(item.hash().equals(currentInstallationSecret().hash()));

        keys.openFailure = null;
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals("synthetic-cleanup-bearer", transport.sent.get(1).bearer);
        assertNull(transport.sent.get(1).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    private String refuseSignedRemoveAtAttempt(int attempt) throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item item = registerCurrentSecretItem();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 503;
        for (int i = 1; i < attempt; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        keys.openFailure = new PushBindingStore.BindingException("synthetic temporary bearer read failure");
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.BindingException("synthetic temporary refusal settlement read failure");
        assertEquals(attempt < 8, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(attempt, transport.sent.size());
        Request refused = transport.sent.get(attempt - 1);
        assertNull(refused.bearer);
        assertTrue(item.header().equals(refused.secret));
        assertEquals(attempt, removeAttempts());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.openFailure = null;
        transport.status = 200;
        transport.answer = answer("applied");
        return bootId;
    }

    @Test
    public void aSeventhSignedRefusalLeavesOneSendForTheRecoveredBearer() throws Exception {
        refuseSignedRemoveAtAttempt(7);

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertTrue("bearer-a".equals(transport.sent.get(7).bearer));
        assertNull(transport.sent.get(7).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anEighthSignedRefusalParksOnlyThatRowUntilTheNextReset() throws Exception {
        String bootId = refuseSignedRemoveAtAttempt(8);
        String spentId = disk.json().getJSONArray("removes").getJSONObject(0).getString("requestId");
        int scheduled = jobs.count(PushBindingStore.REMOVE_JOB_ID);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertEquals(scheduled, jobs.count(PushBindingStore.REMOVE_JOB_ID));

        store.transition(bootId, 3, true, "user-b", "family-b");
        store.stageCleanup("user-b", "family-b", "bearer-b");
        store.transition(bootId, 4, false, null, null);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        assertTrue("bearer-b".equals(transport.sent.get(8).bearer));
        JSONArray pending = disk.json().getJSONArray("removes");
        assertEquals(1, pending.length());
        assertEquals(spentId, pending.getJSONObject(0).getString("requestId"));
        assertEquals(8, removeAttempts());

        keys.installationOpenFailure = null;
        store.appResumed();
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(10, transport.sent.size());
        assertTrue("bearer-a".equals(transport.sent.get(9).bearer));
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRecoveredBearerRetriesTheSameRefusedRowWhileItsItemRemainsUnreadable() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item item = registerCurrentSecretItem();
        transport.sent.clear();
        store.stageCleanup("user-a", "family-a", "synthetic-cleanup-bearer");
        store.transition(bootId, 2, false, null, null);
        keys.openFailure = new PushBindingStore.BindingException("synthetic temporary bearer read failure");
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.BindingException("synthetic temporary settlement item read failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertNull(transport.sent.get(0).bearer);
        assertTrue(item.header().equals(transport.sent.get(0).secret));
        assertEquals(1, removeAttempts());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.openFailure = null;
        transport.status = 503;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertTrue("synthetic-cleanup-bearer".equals(transport.sent.get(1).bearer));
        assertNull(transport.sent.get(1).secret);
        assertEquals(2, removeAttempts());

        keys.openFailure = new PushBindingStore.BindingException("synthetic temporary bearer read failure");
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(2, removeAttempts());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.openFailure = null;
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(3, transport.sent.size());
        assertTrue("synthetic-cleanup-bearer".equals(transport.sent.get(2).bearer));
        assertNull(transport.sent.get(2).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void invalidatedOrTemporarilyUnavailableSecretKeyKeepsCleanupJournalAndBearer() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied");
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        store.stageCleanup("user-a", "family-a", "synthetic-cleanup-bearer");
        store.transition(bootId, 2, false, null, null);
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        assertEquals(Long.valueOf(2), opened[0]);

        // The wrapping key is gone: the item can never be opened again.
        keys.installationAliases.remove(storeItemAlias());
        transport.duringNextPost = null;
        JSONObject replacementRegister = store.register(2, generation, "synthetic-bearer", false);

        assertFalse(replacementRegister.getBoolean("confirmed"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
        keys.installationOpenFailure = null;
        assertFalse(currentInstallationSecret().confirmed);

        byte[] oldPointerBytes = currentSecretPointer().bytes.clone();
        byte[] oldItemBytes = currentSecretDisk().bytes.clone();
        String oldAlias = secretDisks.scope(ORIGIN, installationId()) + "-" + new String(oldPointerBytes, StandardCharsets.UTF_8);
        PushInstallationSecret.Item beforeTransient = currentInstallationSecret();
        String stateBefore = disk.json().toString();
        transport.sent.clear();
        keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic transient keystore failure");

        // This attempt fails and writes nothing: no stamp, no request, no replacement.
        assertThrows(PushBindingStore.BindingException.class, () -> store.register(2, generation, "synthetic-bearer", false));

        keys.installationOpenFailure = null;
        assertTrue(transport.sent.isEmpty());
        assertEquals(stateBefore, disk.json().toString());
        assertTrue(Arrays.equals(oldPointerBytes, currentSecretPointer().bytes));
        assertTrue(Arrays.equals(oldItemBytes, currentSecretDisk().bytes));
        assertTrue(keys.installationAliases.containsKey(oldAlias));
        assertTrue(beforeTransient.header().equals(currentInstallationSecret().header()));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, installationId()));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.installationOpenFailure = null;
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied", 2);
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(2, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        assertTrue(currentInstallationSecret().confirmed);
    }

    @Test
    public void debugBuildUsesLegacyModeOnlyForLocalHttpAndNeverRegistersNatively() throws Exception {
        MemoryDisk state = new MemoryDisk();
        MemorySecretDisks secrets = new MemorySecretDisks();
        PushBindingStore debugStore = new PushBindingStore(
            state,
            keys,
            jobs,
            transport,
            new PushInstallationSecret(secrets, keys),
            ORIGIN,
            true
        );
        String bootId = debugStore.boot("http://127.0.0.1:4317", "android", "development");

        assertEquals("legacy-dev", debugStore.mode());
        assertEquals(Long.valueOf(1), debugStore.transition(bootId, 1, true, "user-a", "family-a")[0]);
        long generation = debugStore.providerToken("token-1");
        JSONObject stamped = debugStore.stampRegister(1, generation, false);
        JSONObject legacyPayload = new JSONObject();
        legacyPayload.put("binding", stamped.getJSONObject("binding"));
        assertFalse(signedRegisterFields(new Request("", null, null, legacyPayload.toString())).has("installationSecretHash"));
        assertThrows(PushBindingStore.BindingException.class, () -> debugStore.register(1, generation, "synthetic-bearer", false));
        assertNull(secrets.pointerForIdentity("http://127.0.0.1:4317", state.json().getString("installationId")).bytes);
        assertTrue(transport.sent.isEmpty());

        PushBindingStore releaseStore = new PushBindingStore(
            new MemoryDisk(), keys, jobs, transport, new PushInstallationSecret(new MemorySecretDisks(), keys), ORIGIN, false
        );
        assertThrows(PushBindingStore.BindingException.class, () -> releaseStore.boot("http://127.0.0.1:4317", "android", "development"));
    }

    @Test
    public void debugLocalHttpForbiddenRemoveRetainsJournalAndRequestsJsRecoveryWithoutNativeGate() throws Exception {
        String localOrigin = "http://127.0.0.1:4317";
        MemoryDisk state = new MemoryDisk();
        MemorySecretDisks secrets = new MemorySecretDisks();
        PushBindingStore debugStore = new PushBindingStore(
            state, keys, jobs, transport, new PushInstallationSecret(secrets, keys), ORIGIN, true
        );
        String bootId = debugStore.boot(localOrigin, "android", "development");
        debugStore.transition(bootId, 1, true, "user-a", "family-a");
        debugStore.transition(bootId, 2, false, null, null);
        int[] required = {0};
        debugStore.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        runJob(debugStore, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, required[0]);
        assertEquals(1, transport.sent.size());
        assertEquals(localOrigin + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertEquals(localOrigin, stampFields(transport.sent.get(0).body).getString("origin"));
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertEquals(1, state.json().getJSONArray("removes").length());
        assertThrows(PushBindingStore.BindingException.class, () -> debugStore.register(1, 0, "synthetic-bearer", false));
        runJob(debugStore, PushBindingStore.REMOVE_JOB_ID, null);
        assertEquals(2, required[0]);
        assertEquals(2, transport.sent.size());
        assertNull(transport.sent.get(1).bearer);
        assertNull(transport.sent.get(1).secret);
        assertNull(new PushInstallationSecret(secrets, keys).read(localOrigin, state.json().getString("installationId")));
    }

    @Test
    public void native403RecoveryDoesNotBlockDebugLocalOrOldIssuerHeaderlessProbes() throws Exception {
        String localOrigin = "http://127.0.0.1:4317";
        MemoryDisk state = new MemoryDisk();
        PushBindingStore debugStore = new PushBindingStore(
            state, keys, jobs, transport, new PushInstallationSecret(new MemorySecretDisks(), keys), ORIGIN, true
        );
        String bootId = debugStore.boot(ORIGIN, "android", "production");
        debugStore.transition(bootId, 1, true, "user-a", "family-a");
        debugStore.transition(bootId, 2, false, null, null);
        transport.status = 403;

        runJob(debugStore, PushBindingStore.REMOVE_JOB_ID, null);
        assertEquals(1, state.json().getJSONArray("removes").length());
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);

        String localBootId = debugStore.boot(localOrigin, "android", "development");
        debugStore.transition(localBootId, 1, true, "user-b", "family-b");
        debugStore.transition(localBootId, 2, false, null, null);
        int beforeDebugRun = transport.sent.size();

        runJob(debugStore, PushBindingStore.REMOVE_JOB_ID, null);

        boolean sawLocal = false;
        boolean sawOldIssuer = false;
        for (int i = beforeDebugRun; i < transport.sent.size(); i++) {
            Request request = transport.sent.get(i);
            assertNull(request.bearer);
            assertNull(request.secret);
            if (request.url.equals(localOrigin + "/api/v3/user/push-tokens/remove")) sawLocal = true;
            if (request.url.equals(ORIGIN + "/api/v3/user/push-tokens/remove")) sawOldIssuer = true;
        }
        assertTrue(sawLocal);
        assertTrue(sawOldIssuer);
        assertEquals(2, state.json().getJSONArray("removes").length());
    }

    @Test
    public void aRemoveAnsweredWithoutAReadableOutcomeIsKeptAndRetried() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = null;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aSupersededRemoveIsSettled() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("superseded");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void supersededSignatureOnlyAnswerKeepsRetainedBearerForAuthenticatedCleanup() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        keys.openFailure = new PushBindingStore.BindingException("synthetic transient bearer read failure");
        transport.answer = answer("superseded");

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertNull(transport.sent.get(0).bearer);
        assertNull(transport.sent.get(0).secret);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        keys.openFailure = null;
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item item = secrets.getOrCreate(ORIGIN, installationId(), false);
        assertTrue(secrets.confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(1).bearer);
        assertNull(transport.sent.get(1).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aMissingPreferenceRouteDoesNotPermitRetargetingOutsideTheCompiledOrigin() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.status = 404;
        runJob(store, PushBindingStore.PREFS_JOB_ID, job.snapshot);
        store.appResumed();
        store.edit(1, "user-a", set("info"));
        int before = jobs.count(PushBindingStore.PREFS_JOB_ID);
        store.appStopped();
        assertEquals(before, jobs.count(PushBindingStore.PREFS_JOB_ID));

        store.appResumed();
        byte[] beforeUntrustedBoot = disk.bytes.clone();
        assertThrows(PushBindingStore.BindingException.class,
            () -> store.boot("https://other.example.test", "android", "production"));
        assertTrue(Arrays.equals(beforeUntrustedBoot, disk.bytes));
    }

    // ------------------------------------- delayed register answers (stale)

    private interface OnWire {
        void run() throws Exception;
    }

    /** What the store held the moment a register answer was about to arrive. */
    private static final class HeldAnswer {

        JSONObject result;
        String stateOnWire;
        boolean secretConfirmedOnWire;
        String secretHashOnWire;
        int removeKicksOnWire;
    }

    /**
     * A register for (incarnation, generation) whose 2xx "applied" answer
     * arrives only after `onWire` changed the store or the secret item. The
     * answer echoes what the request sent, as authn would for it.
     */
    private HeldAnswer registerAnsweredAfter(long incarnation, long generation, long answeredIncarnation, OnWire onWire) throws Exception {
        HeldAnswer held = new HeldAnswer();
        transport.duringNextPost = () -> {
            try {
                JSONObject sent = signedRegisterFields(transport.sent.get(transport.sent.size() - 1));
                onWire.run();
                held.stateOnWire = disk.json().toString();
                PushInstallationSecret.Item item = currentInstallationSecret();
                held.secretConfirmedOnWire = item.confirmed;
                held.secretHashOnWire = item.hash();
                held.removeKicksOnWire = jobs.count(PushBindingStore.REMOVE_JOB_ID);
                JSONObject applied = answer("applied", answeredIncarnation);
                applied.put("prefRevision", sent.getLong("prefRevision"));
                applied.put("installationSecretHash", sent.getString("installationSecretHash"));
                transport.answer = applied;
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        held.result = store.register(incarnation, generation, "synthetic-bearer", false);
        return held;
    }

    private static final class StaleSetup {

        String bootId;
        long incarnation;
        long commit = 3;
    }

    /**
     * user-b is signed in with a dirty edit whose one send was spent, and the
     * earlier login's close is a durable remove with one spent send; the app
     * stays stopped, so nothing resets either budget.
     */
    private StaleSetup dirtyLoginWithSpentBudgetAndDurableRemove() throws Exception {
        StaleSetup setup = new StaleSetup();
        setup.bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(setup.bootId, 2, false, null, null);
        setup.incarnation = store.transition(setup.bootId, 3, true, "user-b", "family-b")[0];
        store.appStopped();
        store.edit(setup.incarnation, "user-b", set("done"));
        transport.status = 500;
        assertTrue(runJob(store, PushBindingStore.PREFS_JOB_ID, jobs.last(PushBindingStore.PREFS_JOB_ID).snapshot));
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 200;
        JSONObject state = disk.json();
        assertEquals(1, state.getInt("prefsAttempts"));
        assertEquals(1, state.getJSONArray("removes").getJSONObject(0).getInt("attempts"));
        assertTrue(state.getJSONObject("users").getJSONObject("user-b").getBoolean("dirty"));
        return setup;
    }

    /** The answer settled nothing, and the one thing it may do is ask for the durable remove again. */
    private void assertStaleAnswerOnlyRekickedTheRemove(HeldAnswer held) throws Exception {
        assertFalse(held.result.getBoolean("confirmed"));
        assertFalse(held.result.getBoolean("reopen"));
        assertTrue(held.stateOnWire.equals(disk.json().toString()));
        PushInstallationSecret.Item item = currentInstallationSecret();
        assertEquals(held.secretConfirmedOnWire, item.confirmed);
        assertTrue(held.secretHashOnWire.equals(item.hash()));
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > held.removeKicksOnWire);
    }

    @Test
    public void aRegisterAnswerArrivingAfterTheSameAccountClosedAndReopenedSettlesNothingAndRekicksTheRemove() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");

        HeldAnswer held = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {
            store.transition(setup.bootId, 4, false, null, null);
            assertEquals(Long.valueOf(setup.incarnation + 1), store.transition(setup.bootId, 5, true, "user-b", "family-b")[0]);
        });

        assertStaleAnswerOnlyRekickedTheRemove(held);
        assertEquals(setup.incarnation + 1, disk.json().getJSONObject("active").getLong("incarnation"));
        assertEquals(2, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRegisterAnswerArrivingAfterAnotherAccountOpenedSettlesNothingAndRekicksTheRemove() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");

        HeldAnswer held = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {
            store.transition(setup.bootId, 4, false, null, null);
            store.transition(setup.bootId, 5, true, "user-c", "family-c");
        });

        assertStaleAnswerOnlyRekickedTheRemove(held);
        assertEquals("user-c", disk.json().getJSONObject("active").getString("userId"));
        assertTrue(disk.json().getJSONObject("users").getJSONObject("user-b").getBoolean("dirty"));
    }

    @Test
    public void aRegisterAnswerForARotatedProviderTokenSettlesNothingAndTheCurrentGenerationStillConfirms() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");
        long[] rotated = new long[1];

        HeldAnswer held = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {
            rotated[0] = store.providerToken("token-b-rotated");
        });

        assertEquals(generation + 1, rotated[0]);
        assertStaleAnswerOnlyRekickedTheRemove(held);
        assertEquals(setup.incarnation, disk.json().getJSONObject("active").getLong("incarnation"));

        HeldAnswer current = registerAnsweredAfter(setup.incarnation, rotated[0], setup.incarnation, () -> {});

        assertTrue(current.result.getBoolean("confirmed"));
        JSONObject state = disk.json();
        assertFalse(state.getJSONObject("users").getJSONObject("user-b").getBoolean("dirty"));
        assertEquals(0, state.getInt("prefsAttempts"));
        assertEquals(0, state.getJSONArray("removes").getJSONObject(0).getInt("attempts"));
    }

    @Test
    public void aRegisterAnswerForAReplacedInstallationSecretSettlesNothingAndRekicksTheRemove() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");
        String[] sentHash = new String[1];

        HeldAnswer held = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {
            sentHash[0] = signedRegisterFields(transport.sent.get(transport.sent.size() - 1)).getString("installationSecretHash");
            currentSecretPointer().bytes = null;
            new PushInstallationSecret(secretDisks, keys).getOrCreate(ORIGIN, installationId(), false);
        });

        assertFalse(sentHash[0].equals(held.secretHashOnWire));
        assertFalse(held.secretConfirmedOnWire);
        assertStaleAnswerOnlyRekickedTheRemove(held);
    }

    @Test
    public void aLegacyClosedAnswerForARotatedProviderTokenDoesNotReopenTheIncarnation() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");
        transport.duringNextPost = () -> {
            try {
                store.providerToken("token-b-rotated");
                JSONObject closed = answer("closed", setup.incarnation);
                closed.put("closedReason", "legacy");
                transport.answer = closed;
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        JSONObject result = store.register(setup.incarnation, generation, "synthetic-bearer", false);
        JSONObject state = disk.json();

        assertFalse(result.getBoolean("reopen"));
        assertFalse(result.getBoolean("confirmed"));
        assertEquals(setup.incarnation, state.getJSONObject("active").getLong("incarnation"));
        assertEquals(setup.incarnation, state.getLong("incarnations"));
        assertEquals(1, state.getInt("prefsAttempts"));
    }

    @Test
    public void aCurrentRegisterAnswerConfirmsClearsTheEditResetsTheBudgetAndRekicksTheRemove() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");

        HeldAnswer held = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {});

        assertTrue(held.result.getBoolean("confirmed"));
        JSONObject state = disk.json();
        assertFalse(state.getJSONObject("users").getJSONObject("user-b").getBoolean("dirty"));
        assertEquals(0, state.getInt("prefsAttempts"));
        assertEquals(0, state.getJSONArray("removes").getJSONObject(0).getInt("attempts"));
        assertTrue(currentInstallationSecret().confirmed);
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > held.removeKicksOnWire);
    }

    @Test
    public void aRegisterAnsweredAfterFailedTransitionCannotConfirmOrResetUntilTransitionRecovery() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");

        // The preference send in the fixture already confirmed the item.
        new PushInstallationSecret(secretDisks, keys).unconfirm(ORIGIN, installationId(), null);
        HeldAnswer refused = registerAnsweredAfter(setup.incarnation, generation, setup.incarnation, () -> {
            disk.failWrites = 1;
            assertThrows(PushBindingStore.BindingException.class,
                () -> store.transition(setup.bootId, 4, false, null, null));
        });

        assertFalse(refused.secretConfirmedOnWire);
        assertStaleAnswerOnlyRekickedTheRemove(refused);

        store.transition(setup.bootId, 4, false, null, null);
        long nextIncarnation = store.transition(setup.bootId, 5, true, "user-b", "family-b")[0];
        HeldAnswer recovered = registerAnsweredAfter(nextIncarnation, generation, nextIncarnation, () -> {});
        assertTrue(recovered.result.getBoolean("confirmed"));
        JSONObject state = disk.json();
        assertEquals(0, state.getInt("prefsAttempts"));
        assertEquals(0, state.getJSONArray("removes").getJSONObject(0).getInt("attempts"));
        assertTrue(currentInstallationSecret().confirmed);
    }

    // ------------------- remove presenting a candidate no register confirmed

    /**
     * A register whose answer never came leaves the candidate item unconfirmed;
     * the login then closes with no cleanup bearer, so its remove can go only
     * on the candidate.
     */
    private PushInstallationSecret.Item closeWithAnUnansweredRegisterCandidate() throws Exception {
        return closeWithAnUnansweredRegisterCandidate(false);
    }

    private PushInstallationSecret.Item closeWithAnUnansweredRegisterCandidate(boolean keepBearer) throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-lost");
        transport.status = 0;
        assertFalse(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        PushInstallationSecret.Item candidate = currentInstallationSecret();
        assertNotNull(candidate);
        assertFalse(candidate.confirmed);
        if (keepBearer) store.stageCleanup("user-a", "family-a", "synthetic-cleanup-bearer");
        store.transition(bootId, 2, false, null, null);
        JSONArray removes = disk.json().getJSONArray("removes");
        assertEquals(1, removes.length());
        assertEquals(keepBearer, removes.getJSONObject(0).has("bearer"));
        transport.sent.clear();
        transport.status = 200;
        return candidate;
    }

    private int removeAttempts() throws Exception {
        return disk.json().getJSONArray("removes").getJSONObject(0).getInt("attempts");
    }

    private void assertSentOnTheCandidate(Request request, PushInstallationSecret.Item candidate) {
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", request.url);
        assertNull(request.bearer);
        assertEquals(candidate.header(), request.secret);
    }

    private long reopenAndConfirmSameInstallationItem(
        String bootId,
        long generation,
        PushInstallationSecret.Item item
    ) throws Exception {
        long incarnation = store.transition(bootId, 3, true, "user-a", "family-a")[0];
        JSONObject pending = store.stampRegister(incarnation, generation, false);
        assertNotNull(pending);
        JSONObject applied = answer("applied", incarnation);
        applied.put("installationSecretHash", item.hash());
        assertTrue((Boolean) store.ack(pending.getString("requestId"), 200, PushBindingStore.Answer.of(applied))[2]);
        return incarnation;
    }

    @Test
    public void aRemoveGoesOnAnUnconfirmedCandidateAndSettlesWhenAuthnHoldsItFromTheLostRegister() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        transport.answer = answer("applied");
        transport.answer.put("installationSecretHash", candidate.hash());

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertFalse(currentInstallationSecret().confirmed);
    }

    @Test
    public void aRemoveOnAnUnconfirmedCandidateSettlesOnATombstoneOfAPreviousHashlessInstallation() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertFalse(currentInstallationSecret().confirmed);
    }

    @Test
    public void aRemoveOnAnUnconfirmedCandidateKeepsItsJournalWhenNoInstallationIsEnrolled() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        transport.answer = answer("not-enrolled");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(1, removeAttempts());
        assertEquals(candidate.hash(), currentInstallationSecret().hash());
    }

    @Test
    public void aForbiddenRemoveOnTheSameUnconfirmedCandidateTriggersNoRecoveryAndSpendsItsBudgetAcrossRestarts() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        transport.status = 403;

        for (int attempt = 1; attempt <= 8; attempt++) {
            // Each run sends again: a 403 on the same candidate holds nothing back.
            assertEquals(attempt < 8, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            assertEquals(attempt, transport.sent.size());
            assertEquals(attempt, removeAttempts());
        }
        for (Request request : transport.sent) assertSentOnTheCandidate(request, candidate);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        PushInstallationSecret.Item after = currentInstallationSecret();
        assertEquals(candidate.hash(), after.hash());
        assertFalse(after.confirmed);

        // The spent budget is on disk: a restarted process sends nothing more.
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore restarted = restart(restartedJobs);
        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertEquals(8, removeAttempts());

        // A later start replenishes it and schedules the journaled remove.
        restarted.boot(ORIGIN, "android", "production");
        assertEquals(1, restartedJobs.count(PushBindingStore.REMOVE_JOB_ID));
        assertEquals(0, removeAttempts());
        assertTrue(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        assertEquals(1, removeAttempts());
    }

    @Test
    public void aForbiddenRemoveWhoseCandidateChangedWhileInFlightIsHeldUntilANewConfirmedItem() throws Exception {
        closeWithAnUnansweredRegisterCandidate();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        PushInstallationSecret.Item[] replacement = new PushInstallationSecret.Item[1];
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                currentSecretPointer().bytes = null;
                replacement[0] = new PushInstallationSecret(secretDisks, keys).getOrCreate(ORIGIN, installationId(), false);
                required[0] = 0;
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertTrue(required[0] >= 1);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(currentInstallationSecret().confirmed);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());

        String hash = replacement[0].hash();
        assertTrue(new PushInstallationSecret(secretDisks, keys).confirm(ORIGIN, installationId(), hash, hash));
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(replacement[0].header(), transport.sent.get(1).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anUnconfirmedCandidateStillHoldsPreferenceWrites() throws Exception {
        signIn();
        long generation = store.providerToken("token-lost");
        transport.status = 0;
        store.register(1, generation, "synthetic-bearer", false);
        assertFalse(currentInstallationSecret().confirmed);
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.sent.clear();
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(finishedRun(store, PushBindingStore.PREFS_JOB_ID, job.snapshot, store.startRun("prefs run")));

        assertTrue(transport.sent.isEmpty());
        JSONObject state = disk.json();
        assertEquals(0, state.getInt("prefsAttempts"));
        assertTrue(state.getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
    }

    @Test
    public void aRemoveOnAConfirmedItemStillGoesOnItsSecretAlone() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        PushInstallationSecret.Item confirmed = currentInstallationSecret();
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), confirmed);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRegisterRefusedBeforeItsBodyIsWrittenDispatchesNoBody() throws Exception {
        List<String> bodies = new ArrayList<>();
        long[] rotateBeforeStart = {0};
        store = new PushBindingStore(disk, keys, jobs, new PushBindingStore.Transport() {
            @Override
            public int post(String url, String bearer, String secret, String body, JSONObject[] out) {
                bodies.add(body);
                out[0] = null;
                return 0;
            }

            @Override
            public int post(String url, String bearer, String secret, String body, PushBindingStore.Start start, JSONObject[] out) {
                if (rotateBeforeStart[0] != 0) {
                    try {
                        store.providerToken("token-rotated-before-body");
                    } catch (PushBindingStore.BindingException error) {
                        throw new AssertionError(error);
                    }
                }
                return start.begin() ? post(url, bearer, secret, body, out) : 0;
            }
        }, new PushInstallationSecret(secretDisks, keys), ORIGIN, false);
        signIn();
        long generation = store.providerToken("token-1");

        rotateBeforeStart[0] = 1;
        JSONObject refused = store.register(1, generation, "synthetic-bearer", false);

        assertTrue(bodies.isEmpty());
        assertTrue(refused.isNull("request"));
        assertTrue(refused.isNull("result"));
        assertFalse(refused.getBoolean("confirmed"));
        assertFalse(refused.getBoolean("reopen"));
        assertTrue(refused.isNull("incarnation"));

        rotateBeforeStart[0] = 0;
        store.register(1, generation + 1, "synthetic-bearer", false);

        assertEquals(1, bodies.size());
    }

    @Test
    public void aPermanentlyUnopenableBearerIsDroppedAndTheUnconfirmedCandidateGoesAtTheTrustedUrl() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate(true);
        keys.openFailure = new PushBindingStore.UnusableSecretException("key gone");
        transport.status = 403;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(1, remove.getInt("attempts"));
        assertFalse(currentInstallationSecret().confirmed);
        assertEquals(candidate.hash(), currentInstallationSecret().hash());

        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertSentOnTheCandidate(transport.sent.get(1), candidate);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aTemporarilyUnopenableBearerSendsNothingOnAnUnconfirmedCandidate() throws Exception {
        closeWithAnUnansweredRegisterCandidate(true);
        keys.openFailure = new PushBindingStore.BindingException("keystore busy");
        transport.answer = answer("applied");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertTrue(transport.sent.isEmpty());
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertTrue(remove.has("bearer"));
        assertEquals(0, remove.getInt("attempts"));
    }

    @Test
    public void aTransientBearerReadAndUnusableItemKeepTheRemoveForOSRetryUntilAuthenticatedRecovery() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        PushInstallationSecret.Item item = new PushInstallationSecret(secretDisks, keys)
            .getOrCreate(ORIGIN, installationId(), false);
        assertTrue(new PushInstallationSecret(secretDisks, keys)
            .confirm(ORIGIN, installationId(), item.hash(), item.hash()));
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        keys.openFailure = new PushBindingStore.BindingException("synthetic temporary scoped bearer read");
        keys.installationOpenFailure =
            new PushBindingStore.UnusableSecretException("synthetic permanently unusable installation item");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, required[0]);
        assertTrue(transport.sent.isEmpty());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(0, removeAttempts());
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));

        // Only the scoped bearer recovers; the permanently unusable item stays so.
        keys.openFailure = null;
        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertTrue("bearer-a".equals(transport.sent.get(0).bearer));
        assertNull(transport.sent.get(0).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertEquals(1, required[0]);
    }

    // ------------------------ installation item: transient vs permanent read

    private String storeItemAlias() throws Exception {
        return secretDisks.scope(ORIGIN, installationId()) + "-" + new String(currentSecretPointer().bytes, StandardCharsets.UTF_8);
    }

    private String currentItemAlias() throws Exception {
        return secretDisks.scope(ORIGIN, SECRET_TEST_INSTALLATION_ID) + "-" +
            new String(secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes, StandardCharsets.UTF_8);
    }

    /** `fail` makes the confirmed item unreadable for now; `recover` undoes exactly that. */
    private void assertATransientReadFailureLeavesTheItemAndItsKeyIntact(OnWire fail, OnWire recover) throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item original = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        assertTrue(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, original.hash(), original.hash()));
        byte[] pointerBefore = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes.clone();
        byte[] ciphertextBefore = secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes.clone();
        String alias = currentItemAlias();
        fail.run();

        // This attempt fails: it neither replaces the item nor hands one back.
        assertThrows(PushBindingStore.BindingException.class, () -> secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false));
        recover.run();

        assertTrue(Arrays.equals(pointerBefore, secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes));
        assertTrue(Arrays.equals(ciphertextBefore, secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes));
        assertTrue(keys.installationAliases.containsKey(alias));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        PushInstallationSecret.Item later = secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID);
        assertTrue(original.header().equals(later.header()));
        assertTrue(later.confirmed);
    }

    @Test
    public void aTemporaryKeystoreFailureNeverReplacesTheInstallationItem() throws Exception {
        assertATransientReadFailureLeavesTheItemAndItsKeyIntact(
            () -> keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic temporary Keystore failure"),
            () -> keys.installationOpenFailure = null
        );
    }

    @Test
    public void aProviderRuntimeFailureNeverReplacesTheInstallationItem() throws Exception {
        assertATransientReadFailureLeavesTheItemAndItsKeyIntact(
            () -> keys.installationOpenRuntimeFailure = new java.security.ProviderException("synthetic provider unavailable"),
            () -> keys.installationOpenRuntimeFailure = null
        );
    }

    @Test
    public void anItemFileReadFailureNeverReplacesTheInstallationItem() throws Exception {
        assertATransientReadFailureLeavesTheItemAndItsKeyIntact(
            () -> secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).failReads = 1,
            () -> secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).failReads = 0
        );
    }

    @Test
    public void aPointerReadFailureNeverReplacesTheInstallationItem() throws Exception {
        assertATransientReadFailureLeavesTheItemAndItsKeyIntact(
            () -> secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).failReads = 1,
            () -> secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).failReads = 0
        );
    }

    @Test
    public void aTransientReadAt403SettlementReclassifiesTheSameUnconfirmedCandidateAsRetryable() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.BindingException("synthetic transient settlement read failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        assertEquals(1, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());

        keys.installationOpenFailure = null;
        transport.status = 503;
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(1), candidate);
        assertEquals(2, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aTransientReadAt403SettlementStillHoldsTheSameConfirmedItemForRecovery() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item confirmed = registerCurrentSecretItem();
        store.transition(bootId, 2, false, null, null);
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.sent.clear();
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.BindingException("synthetic transient settlement read failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), confirmed);
        assertEquals(1, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(0, required[0]);

        keys.installationOpenFailure = null;
        transport.status = 503;
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(1, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(1, required[0]);
        assertFalse(currentInstallationSecret().confirmed);
        assertEquals(confirmed.hash(), currentInstallationSecret().hash());
    }

    @Test
    public void anUnusableItemAt403RequestsRecoveryOnceWithoutChargingAnotherAttempt() throws Exception {
        String bootId = signIn();
        registerCurrentSecretItem();
        store.transition(bootId, 2, false, null, null);
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.sent.clear();
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.UnusableSecretException("synthetic permanently unusable item");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(1, required[0]);
        assertEquals(1, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(1, required[0]);
        assertEquals(1, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aReplacementAfterATransient403SettlementReadDoesNotResetTheRemoveBudget() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item original = registerCurrentSecretItem();
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 403;
        transport.duringNextPost = () -> keys.installationOpenFailure =
            new PushBindingStore.BindingException("synthetic transient settlement read failure");

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        keys.installationOpenFailure = null;
        currentSecretPointer().bytes = null;
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, installationId(), false);
        assertFalse(original.hash().equals(replacement.hash()));
        assertTrue(secrets.confirm(ORIGIN, installationId(), replacement.hash(), replacement.hash()));
        transport.status = 503;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(1), replacement);
        assertEquals(2, removeAttempts());
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anAbsentInstallationItemIsCreatedUnconfirmedOnceAndReused() throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        assertNull(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID));

        PushInstallationSecret.Item created = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);

        assertFalse(created.confirmed);
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertTrue(keys.installationAliases.containsKey(currentItemAlias()));
        assertTrue(created.header().equals(secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false).header()));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
    }

    /** `ruin` makes the confirmed item permanently unusable; the replacement must be a fresh, unconfirmed pair. */
    private void assertAPermanentlyUnusableItemIsReplacedByAFreshPair(OnWire ruin) throws Exception {
        PushInstallationSecret secrets = new PushInstallationSecret(secretDisks, keys);
        PushInstallationSecret.Item original = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        assertTrue(secrets.confirm(ORIGIN, SECRET_TEST_INSTALLATION_ID, original.hash(), original.hash()));
        byte[] pointerBefore = secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes.clone();
        String oldAlias = currentItemAlias();
        ruin.run();

        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, SECRET_TEST_INSTALLATION_ID, false);
        keys.installationOpenPlaintext = null;

        assertFalse(replacement.confirmed);
        assertFalse(original.header().equals(replacement.header()));
        assertFalse(Arrays.equals(pointerBefore, secretDisks.pointerForIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes));
        assertNull(secretDisks.byScope.get(oldAlias));
        assertFalse(keys.installationAliases.containsKey(oldAlias));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, SECRET_TEST_INSTALLATION_ID));
        assertTrue(replacement.header().equals(secrets.read(ORIGIN, SECRET_TEST_INSTALLATION_ID).header()));
    }

    @Test
    public void aMissingWrappingKeyReplacesTheInstallationItem() throws Exception {
        assertAPermanentlyUnusableItemIsReplacedByAFreshPair(() -> keys.installationAliases.remove(currentItemAlias()));
    }

    @Test
    public void ciphertextThatFailsAuthenticationReplacesTheInstallationItem() throws Exception {
        assertAPermanentlyUnusableItemIsReplacedByAFreshPair(() ->
            secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes = "sealed:never-issued".getBytes(StandardCharsets.UTF_8)
        );
    }

    @Test
    public void aReadableItemWhoseSecretIsTheWrongLengthReplacesTheInstallationItem() throws Exception {
        assertAPermanentlyUnusableItemIsReplacedByAFreshPair(() -> {
            JSONObject short31 = new JSONObject();
            short31.put("origin", ORIGIN);
            short31.put("installationId", SECRET_TEST_INSTALLATION_ID);
            short31.put("secret", Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[31]));
            short31.put("confirmed", true);
            keys.installationOpenPlaintext = short31.toString();
        });
    }

    @Test
    public void aReplacedItemWhoseRegistrationFailedLeavesTheEarlierRemoveDurableAndSendable() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        PushInstallationSecret.Item confirmed = currentInstallationSecret();
        store.transition(bootId, 2, false, null, null);
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-2");
        keys.installationAliases.remove(storeItemAlias());
        transport.duringNextPost = null;
        transport.status = 0;

        JSONObject failed = store.register(opened[0], generation, "synthetic-bearer", false);

        assertFalse(failed.getBoolean("confirmed"));
        PushInstallationSecret.Item replacement = currentInstallationSecret();
        assertFalse(replacement.confirmed);
        assertFalse(confirmed.header().equals(replacement.header()));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        transport.sent.clear();
        transport.status = 403;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), replacement);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRemoveOnAnUnconfirmedCandidateSettlesOnTheTerminalStatusesAndRetainsOnTheOthers() throws Exception {
        for (int status : new int[] {400, 409, 413, 415}) {
            setUp();
            PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
            transport.status = status;

            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

            assertEquals(1, transport.sent.size());
            assertSentOnTheCandidate(transport.sent.get(0), candidate);
            assertEquals(0, disk.json().getJSONArray("removes").length());
        }
        for (int status : new int[] {401, 403}) {
            setUp();
            PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
            transport.status = status;

            assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

            assertSentOnTheCandidate(transport.sent.get(0), candidate);
            assertEquals(1, disk.json().getJSONArray("removes").length());
            assertEquals(1, removeAttempts());
        }
    }

    @Test
    public void aForbiddenAnswerForAnAttemptMadeUnconfirmedIsStaleOnceTheSameCandidateIsConfirmed() throws Exception {
        PushInstallationSecret.Item candidate = closeWithAnUnansweredRegisterCandidate();
        int[] required = {0};
        int[] kicksOnWire = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                assertTrue(new PushInstallationSecret(secretDisks, keys)
                    .confirm(ORIGIN, installationId(), candidate.hash(), candidate.hash()));
                required[0] = 0;
                kicksOnWire[0] = jobs.count(PushBindingStore.REMOVE_JOB_ID);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertSentOnTheCandidate(transport.sent.get(0), candidate);
        PushInstallationSecret.Item current = currentInstallationSecret();
        assertTrue(current.confirmed);
        assertEquals(candidate.hash(), current.hash());
        assertEquals(0, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertEquals(1, removeAttempts());
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > kicksOnWire[0]);

        // No recovery was entered: the retained remove goes again on the confirmed item.
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aDelayed403AfterTheSameConfirmedHashIsReconfirmedDoesNotResetRecovery() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item item = registerCurrentSecretItem();
        long generation = store.providerToken("token-1");
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                reopenAndConfirmSameInstallationItem(bootId, generation, item);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
            transport.status = 403;
            transport.answer = null;
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(0, removeAttempts());
        assertEquals(0, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(currentInstallationSecret().confirmed);
        assertEquals(item.hash(), currentInstallationSecret().hash());

        transport.status = 403;
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(1, removeAttempts());
        assertEquals(1, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(currentInstallationSecret().confirmed);
    }

    @Test
    public void aCurrent403ThenAStale403ForTheSameReconfirmedHashReopensRecoveryOnlyOnce() throws Exception {
        String bootId = signIn();
        PushInstallationSecret.Item item = registerCurrentSecretItem();
        long generation = store.providerToken("token-1");
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;
        transport.duringNextPost = () -> {
            try {
                reopenAndConfirmSameInstallationItem(bootId, generation, item);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
            transport.status = 403;
            transport.answer = null;
            assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        };

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(1, removeAttempts());
        assertEquals(1, required[0]);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(currentInstallationSecret().confirmed);
        assertEquals(item.hash(), currentInstallationSecret().hash());
    }

    @Test
    public void aForbiddenAuthenticatedRemoveReleasesItsBearerOnlyWhenAUsableSecretCanFollow() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        PushInstallationSecret.Item usable = currentInstallationSecret();
        store.stageCleanup("user-a", "family-a", "synthetic-cleanup-bearer");
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        transport.status = 403;

        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertEquals("synthetic-cleanup-bearer", transport.sent.get(0).bearer);
        assertFalse(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
        assertTrue(currentInstallationSecret().confirmed);
        assertEquals(0, required[0]);
        transport.status = 200;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertNull(transport.sent.get(1).bearer);
        assertEquals(usable.header(), transport.sent.get(1).secret);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aForbiddenAuthenticatedRemoveKeepsItsBearerAndJournalWhenNoUsableSecretExists() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        store.stageCleanup("user-a", "family-a", "bearer-a");
        Long[] opened = store.transition(bootId, 2, false, null, null);
        opened = store.transition(bootId, 3, true, "user-b", "family-b");
        assertNull(currentInstallationSecret());
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.status = 403;

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals("bearer-a", transport.sent.get(0).bearer);
        assertTrue(disk.json().getJSONArray("removes").getJSONObject(0).has("bearer"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertTrue(required[0] >= 1);

        // Nothing is released into nothing: it is held until a register recovers.
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(1, transport.sent.size());
        assertEquals(1, disk.json().getJSONArray("removes").length());

        long incarnation = opened[0];
        transport.status = 200;
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied", incarnation);
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(incarnation, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        transport.answer = answer("applied");
        transport.duringNextPost = null;
        transport.sent.clear();

        // The bearerless attempt cannot settle a row that still holds its bearer.
        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        assertNull(transport.sent.get(0).bearer);
        assertEquals(1, disk.json().getJSONArray("removes").length());

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals("bearer-a", transport.sent.get(1).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aPointerNamingAnAbsentItemFileReplacesTheInstallationItem() throws Exception {
        assertAPermanentlyUnusableItemIsReplacedByAFreshPair(
            () -> secretDisks.forIdentity(ORIGIN, SECRET_TEST_INSTALLATION_ID).bytes = null
        );
    }

    @Test
    public void aReadableItemWhoseConfirmedFlagIsNotABooleanReplacesTheInstallationItem() throws Exception {
        assertAPermanentlyUnusableItemIsReplacedByAFreshPair(() -> {
            JSONObject notBoolean = new JSONObject();
            notBoolean.put("origin", ORIGIN);
            notBoolean.put("installationId", SECRET_TEST_INSTALLATION_ID);
            notBoolean.put("secret", Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[32]));
            notBoolean.put("confirmed", "yes");
            keys.installationOpenPlaintext = notBoolean.toString();
        });
    }

    @Test
    public void aTransientFailureOpeningTheItemAtAnswerTimeRethrowsAfterRekickingTheRemove() throws Exception {
        StaleSetup setup = dirtyLoginWithSpentBudgetAndDurableRemove();
        long generation = store.providerToken("token-b");
        int[] kicksOnWire = {0};
        String[] stateOnWire = new String[1];
        transport.duringNextPost = () -> {
            try {
                JSONObject sent = signedRegisterFields(transport.sent.get(transport.sent.size() - 1));
                JSONObject applied = answer("applied", setup.incarnation);
                applied.put("prefRevision", sent.getLong("prefRevision"));
                applied.put("installationSecretHash", sent.getString("installationSecretHash"));
                transport.answer = applied;
                keys.installationOpenFailure = new PushBindingStore.BindingException("synthetic transient keystore failure");
                stateOnWire[0] = disk.json().toString();
                kicksOnWire[0] = jobs.count(PushBindingStore.REMOVE_JOB_ID);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertThrows(PushBindingStore.BindingException.class, () -> store.register(setup.incarnation, generation, "synthetic-bearer", false));

        keys.installationOpenFailure = null;
        assertEquals(stateOnWire[0], disk.json().toString());
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > kicksOnWire[0]);
    }

    private static boolean signedBy(String publicKey, JSONObject envelope) throws Exception {
        PublicKey key = KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(publicKey)));
        Signature verifier = Signature.getInstance("SHA256withECDSA");
        verifier.initVerify(key);
        verifier.update(Base64.getUrlDecoder().decode(envelope.getString("stamp")));
        return verifier.verify(Base64.getUrlDecoder().decode(envelope.getString("signature")));
    }

    @Test
    public void aRemoveJournaledBeforeEnrollmentIsSignedByTheCurrentKeyAndSettlesOnceTheKeyIsReplaced() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        JSONObject journaled = disk.json().getJSONArray("removes").getJSONObject(0);
        String stamp = journaled.getString("stamp");
        String keyX = keys.publicKey(installationId());
        // What a build that signs at close would send: valid under X over the stamp.
        assertTrue(signedBy(keyX, journaled));

        keys.rotate();
        String keyY = keys.publicKey(installationId());
        assertFalse(keyX.equals(keyY));
        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        long generation = store.providerToken("token-b");
        transport.duringNextPost = () -> {
            try {
                transport.answer = answer("applied", opened[0]);
                transport.answer.put("installationSecretHash", currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(opened[0], generation, "synthetic-bearer", false).getBoolean("confirmed"));
        JSONObject registerBinding = new JSONObject(transport.sent.get(0).body).getJSONObject("binding");
        assertEquals(keyY, registerBinding.getString("publicKey"));
        assertTrue(signedBy(keyY, registerBinding));
        int[] required = {0};
        store.setRegistrationRequired(() -> required[0]++);
        transport.sent.clear();
        transport.duringNextPost = null;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        JSONObject binding = new JSONObject(transport.sent.get(0).body).getJSONObject("binding");
        assertEquals(stamp, binding.getString("stamp"));
        assertEquals(keyY, binding.getString("publicKey"));
        assertTrue(signedBy(keyY, binding));
        assertFalse(signedBy(keyX, binding));
        assertFalse(signedBy(keyY, journaled));
        assertEquals(0, disk.json().getJSONArray("removes").length());
        assertEquals(0, required[0]);
    }

    @Test
    public void theRegisterWireBodyCarriesTheTokenAndMutedSetTheStampSigned() throws Exception {
        signIn();
        store.edit(1, "user-a", set("info", "done"));
        long generation = store.providerToken("token-on-the-wire");
        transport.status = 0;

        store.register(1, generation, "synthetic-bearer", false);

        assertEquals(1, transport.sent.size());
        JSONObject wire = new JSONObject(transport.sent.get(0).body);
        JSONObject stamped = signedRegisterFields(transport.sent.get(0));
        assertEquals("token-on-the-wire", stamped.getString("token"));
        assertEquals(stamped.getString("token"), wire.getString("token"));
        assertEquals(set("info", "done").toString(), stamped.getJSONArray("mutedSeverities").toString());
        assertEquals(stamped.getJSONArray("mutedSeverities").toString(), wire.getJSONArray("mutedSeverities").toString());
        assertEquals(stamped.getString("platform"), wire.getString("platform"));
        assertEquals(stamped.getString("environment"), wire.getString("environment"));
    }

    /** Runs `beforeStart` once the connection is notionally up, then asks `start` as a real transport does. */
    private static final class StartHookTransport implements PushBindingStore.Transport {

        final List<String> bodies = new ArrayList<>();
        OnWire beforeStart;

        @Override
        public int post(String url, String bearer, String secret, String body, JSONObject[] out) {
            bodies.add(body);
            return 0;
        }

        @Override
        public int post(String url, String bearer, String secret, String body, PushBindingStore.Start start, JSONObject[] out) {
            try {
                if (beforeStart != null) beforeStart.run();
            } catch (Exception error) {
                throw new AssertionError(error);
            }
            return start.begin() ? post(url, bearer, secret, body, out) : 0;
        }
    }

    @Test
    public void aRegisterWhoseLoginClosedBeforeItsBodyIsWrittenDispatchesNoBody() throws Exception {
        StartHookTransport hook = new StartHookTransport();
        store = new PushBindingStore(disk, keys, jobs, hook, new PushInstallationSecret(secretDisks, keys), ORIGIN, false);
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        hook.beforeStart = () -> store.transition(bootId, 2, false, null, null);

        JSONObject refused = store.register(1, generation, "synthetic-bearer", false);

        assertTrue(hook.bodies.isEmpty());
        assertTrue(refused.isNull("request"));
        assertTrue(refused.isNull("result"));
        assertFalse(refused.getBoolean("confirmed"));
        assertFalse(refused.getBoolean("reopen"));
        assertTrue(refused.isNull("incarnation"));
        assertTrue(disk.json().isNull("active"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    private void editJournaledRow(String field, Object value) throws Exception {
        JSONObject state = disk.json();
        state.getJSONArray("removes").getJSONObject(0).put(field, value);
        disk.bytes = state.toString().getBytes(StandardCharsets.UTF_8);
    }

    private String stampWith(String field, Object value) throws Exception {
        String stamp = disk.json().getJSONArray("removes").getJSONObject(0).getString("stamp");
        JSONObject fields = new JSONObject(new String(Base64.getUrlDecoder().decode(stamp), StandardCharsets.UTF_8));
        fields.put(field, value);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(fields.toString().getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void aStoredRemoveSignatureIsNeverSentAndTheCurrentKeySignsEachSend() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        JSONObject row = disk.json().getJSONArray("removes").getJSONObject(0);
        String keyNow = keys.publicKey(installationId());
        assertTrue(signedBy(keyNow, row));
        editJournaledRow("signature", "AA");
        PushBindingStore restarted = restart(new RecordingJobs());
        transport.answer = answer("applied");

        assertFalse(runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        JSONObject binding = new JSONObject(transport.sent.get(0).body).getJSONObject("binding");
        assertEquals(row.getString("stamp"), binding.getString("stamp"));
        assertEquals(keyNow, binding.getString("publicKey"));
        assertTrue(signedBy(keyNow, binding));
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aJournaledRemoveWhoseStampIsNotItsOwnIsNeitherSignedNorSentNorCharged() throws Exception {
        String[] fields = {"kind", "revision", "incarnation", "origin", "installationId"};
        for (String field : fields) {
            setUp();
            String bootId = signIn();
            store.transition(bootId, 2, false, null, null);
            JSONObject row = disk.json().getJSONArray("removes").getJSONObject(0);
            Object other;
            if (field.equals("kind")) other = "register";
            else if (field.equals("revision")) other = row.getLong("revision") + 1;
            else if (field.equals("incarnation")) other = row.getLong("incarnation") + 1;
            else other = "other-" + field;
            editJournaledRow("stamp", stampWith(field, other));
            boolean[] signed = {false};
            keys.duringNextSign = () -> signed[0] = true;
            PushBindingStore restarted = restart(new RecordingJobs());

            runJob(restarted, PushBindingStore.REMOVE_JOB_ID, null);

            assertTrue(field, transport.sent.isEmpty());
            assertFalse(field, signed[0]);
            assertEquals(field, 1, disk.json().getJSONArray("removes").length());
            assertEquals(field, 0, removeAttempts());
        }
    }

    private static final int READ_BUDGET = 8;

    private int rowCount() throws Exception {
        return disk.json().getJSONArray("removes").length();
    }

    private static PushBindingStore.BindingException[] repeated(int n, PushBindingStore.BindingException failure) {
        PushBindingStore.BindingException[] all = new PushBindingStore.BindingException[n];
        Arrays.fill(all, failure);
        return all;
    }

    private static PushBindingStore.BindingException definitive() {
        return new PushBindingStore.DefinitiveKeyException();
    }

    private static PushBindingStore.BindingException doubleNull() {
        return new PushBindingStore.AmbiguousKeyException();
    }

    private static PushBindingStore.BindingException ordinary() {
        return new PushBindingStore.BindingException("synthetic any-cause read failure");
    }

    /** One whole remove run per failure: all retry until the eighth parks. Each opens the item once. */
    private void failedItemReadRuns(PushBindingStore.BindingException... failures) {
        for (int i = 0; i < failures.length; i++) {
            keys.installationOpenFailure = failures[i];
            int opens = keys.installationOpens;
            assertEquals(i < READ_BUDGET - 1, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
            // However many rows and due checks the run makes, its failing item is opened once.
            assertEquals(opens + 1, keys.installationOpens);
        }
        assertTrue(transport.sent.isEmpty());
    }

    private String budgetBootId;

    /** Two bearerless removes on a confirmed item, signed out. */
    private void twoRetainedRemoves() throws Exception {
        budgetBootId = signIn();
        registerCurrentSecret();
        store.transition(budgetBootId, 2, false, null, null);
        store.transition(budgetBootId, 3, true, "user-b", "family-b");
        store.transition(budgetBootId, 4, false, null, null);
        assertEquals(2, rowCount());
        transport.sent.clear();
    }

    private long signInAgain() throws Exception {
        return store.transition(budgetBootId, 5, true, "user-c", "family-c")[0];
    }

    /** Two bearerless removes on a confirmed item; returns the incarnation of a third, open login. */
    private long twoRetainedRemovesAndAnOpenLogin() throws Exception {
        twoRetainedRemoves();
        return signInAgain();
    }

    private JSONObject appliedWithEcho(long incarnation, String secretHash) throws Exception {
        JSONObject applied = answer("applied", incarnation);
        applied.put("installationSecretHash", secretHash);
        return applied;
    }

    @Test
    public void aRunCountsOnceAgainstTheItemBudgetHoweverManyRowsAndChecksItMakes() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET - 1, new PushBindingStore.AmbiguousKeyException()));
        keys.installationOpenFailure = null;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
    }

    @Test
    public void eightFailedRunsParkTheItemAcrossBootResumeProviderRefreshAndANewStoreWithoutNewJobs() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        keys.installationOpenFailure = null;
        int opens = keys.installationOpens;
        jobs.scheduled.clear();
        RecordingJobs restartedJobs = new RecordingJobs();

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        store.appStopped();
        store.appResumed();
        PushBindingStore reopened = restart(restartedJobs);
        reopened.boot(ORIGIN, "android", "production");
        reopened.providerToken("token-refreshed");
        assertFalse(runJob(reopened, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(opens, keys.installationOpens);
        assertTrue(transport.sent.isEmpty());
        assertEquals(2, rowCount());
        assertTrue(jobs.scheduled.isEmpty());
        assertTrue(restartedJobs.scheduled.isEmpty());
    }

    @Test
    public void aPreferenceOnlyJobSpendsTheSameBudgetAndAParkedItemSchedulesNoMoreOfThem() throws Exception {
        signIn();
        registerCurrentSecret();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        PushBindingStore.Snapshot snapshot = jobs.last(PushBindingStore.PREFS_JOB_ID).snapshot;
        transport.sent.clear();
        for (int i = 0; i < READ_BUDGET; i++) {
            keys.installationOpenFailure = ordinary();
            assertEquals(i < READ_BUDGET - 1,
                finishedRun(store, PushBindingStore.PREFS_JOB_ID, snapshot, store.startRun("a run")));
        }
        keys.installationOpenFailure = null;
        jobs.scheduled.clear();

        assertFalse(finishedRun(store, PushBindingStore.PREFS_JOB_ID, snapshot, store.startRun("a run")));
        store.edit(1, "user-a", set("info"));

        assertTrue(transport.sent.isEmpty());
        assertNull(jobs.last(PushBindingStore.PREFS_JOB_ID));
    }

    @Test
    public void aParkedItemDoesNotStarveARemoveWithItsOwnScopedBearer() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        store.stageCleanup("user-c", "family-c", "synthetic-bearer-c");
        int scheduled = jobs.count(PushBindingStore.REMOVE_JOB_ID);
        store.transition(budgetBootId, 6, false, null, null);
        assertTrue(jobs.count(PushBindingStore.REMOVE_JOB_ID) > scheduled);
        transport.answer = answer("applied");

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertEquals(1, transport.sent.size());
        assertEquals("synthetic-bearer-c", transport.sent.get(0).bearer);
        assertEquals(2, rowCount());
    }

    /** A parked item, a row with its own bearer that got a 503, and then `openFailure` on that bearer. Returns the 503 run's result. */
    private boolean bearerRowThatGot503ThenFailsToOpen(PushBindingStore.BindingException openFailure) throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        store.stageCleanup("user-c", "family-c", "synthetic-bearer-c");
        store.transition(budgetBootId, 6, false, null, null);
        transport.status = 503;
        transport.duringNextPost = () -> keys.openFailure = openFailure;
        boolean again = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        assertEquals(1, transport.sent.size());
        assertEquals(3, rowCount());
        return again;
    }

    @Test
    public void aTransientBearerOpenAfterA503OnAParkedItemKeepsAskingForARerunUntilTheEighthRun() throws Exception {
        assertTrue(bearerRowThatGot503ThenFailsToOpen(new PushBindingStore.BindingException("synthetic transient bearer failure")));

        for (int run = 2; run <= READ_BUDGET; run++) {
            assertEquals(run < READ_BUDGET, runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        }

        assertEquals(1, transport.sent.size());
        assertEquals(3, rowCount());
    }

    @Test
    public void anUnusableBearerOpenAfterA503OnAParkedItemAsksForNoRerun() throws Exception {
        assertFalse(bearerRowThatGot503ThenFailsToOpen(new PushBindingStore.UnusableSecretException("synthetic permanently unusable bearer")));
    }

    @Test
    public void aFailedReadBudgetWriteEndsTheJobInsteadOfAskingForAnotherRun() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        readStatusDiskOrNew().failWrites = 1;
        keys.installationOpenFailure = ordinary();
        int opens = keys.installationOpens;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(opens + 1, keys.installationOpens);
        assertTrue(transport.sent.isEmpty());
        assertEquals(2, rowCount());
    }

    private MemoryDisk readStatusDiskOrNew() throws Exception {
        return secretDisks.byScope.computeIfAbsent("reads-" + secretDisks.scope(ORIGIN, installationId()), ignored -> new MemoryDisk());
    }

    @Test
    public void aLoneScopedBearerWhoseOpenAndFallbackItemReadBothFailStopsRetryingWithinEightRuns() throws Exception {
        String bootId = signIn();
        registerCurrentSecret();
        store.stageCleanup("user-a", "family-a", "synthetic-bearer-a");
        store.transition(bootId, 2, false, null, null);
        transport.sent.clear();
        keys.openFailure = new PushBindingStore.BindingException("synthetic transient bearer failure");
        keys.installationOpenFailure = ordinary();
        readStatusDiskOrNew().failWrites = Integer.MAX_VALUE;

        boolean again = true;
        for (int run = 0; again && run < READ_BUDGET; run++) again = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertFalse(again);
        assertTrue(transport.sent.isEmpty());
        assertEquals(1, rowCount());
    }

    @Test
    public void aCrashAfterAMalformedPointerIsReplacedDoesNotParkTheNewPointerOnBoot() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-malformed-pointer");
        MemoryDisk pointer = currentSecretPointer();
        pointer.bytes = "not-an-item-id".getBytes(StandardCharsets.UTF_8);
        for (int run = 0; run < READ_BUDGET - 1; run++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        // The process dies at the first budget write made once the pointer names a new, valid item.
        MemoryDisk status = readStatusDiskOrNew();
        Runnable[] crash = new Runnable[1];
        crash[0] = () -> {
            if (!new String(pointer.bytes, StandardCharsets.UTF_8).matches("[0-9a-f]{32}")) {
                status.duringNextWrite = crash[0];
                return;
            }
            throw new Error("synthetic crash while clearing the read budget");
        };
        status.duringNextWrite = crash[0];

        assertThrows(Error.class, () -> store.stampRegister(incarnation, generation, false));
        assertTrue(new String(pointer.bytes, StandardCharsets.UTF_8).matches("[0-9a-f]{32}"));
        RecordingJobs restartedJobs = new RecordingJobs();
        restart(restartedJobs).boot(ORIGIN, "android", "production");

        assertFalse(new PushInstallationSecret(secretDisks, keys).paused(ORIGIN, installationId()));
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    @Test
    public void aCrashAfterAnOrdinaryReplacementIsPromotedDoesNotParkTheNewItem() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        String oldHash = currentInstallationSecret().hash();
        failedItemReadRuns(repeated(READ_BUDGET - 1, ordinary()));
        keys.installationOpenFailure = new PushBindingStore.UnusableSecretException("synthetic permanently unusable");
        // The pointer moves to the replacement, then the process dies as the old item's budget is cleared.
        MemoryDisk status = readStatusDisk();
        status.duringNextWrite = () -> status.duringNextWrite = () -> {
            throw new Error("synthetic crash while clearing the read budget");
        };
        assertThrows(Error.class, () -> new PushInstallationSecret(secretDisks, keys).getOrCreate(ORIGIN, installationId(), false));
        keys.installationOpenFailure = null;
        PushInstallationSecret restarted = new PushInstallationSecret(secretDisks, keys);

        assertFalse(restarted.paused(ORIGIN, installationId()));
        assertFalse(oldHash.equals(restarted.read(ORIGIN, installationId()).hash()));
    }

    @Test
    public void oneExplicitProbeReadsAParkedItemAndAConfirmedRegistrationClearsTheBudget() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-probe");
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        int opens = keys.installationOpens;

        assertThrows(PushBindingStore.BindingException.class, () -> store.register(incarnation, generation, "synthetic-bearer", true));
        assertEquals(opens + 1, keys.installationOpens);

        keys.installationOpenFailure = null;
        transport.duringNextPost = () -> {
            try {
                transport.answer = appliedWithEcho(incarnation, currentInstallationSecret().hash());
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(incarnation, generation, "synthetic-bearer", true).getBoolean("confirmed"));
        transport.sent.clear();
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
    }

    private void assertRegistrationStagesNoReplacement(PushBindingStore.BindingException... failures) throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-no-repair");
        byte[] pointerBefore = currentSecretPointer().bytes.clone();
        failedItemReadRuns(failures);

        assertThrows(PushBindingStore.BindingException.class, () -> store.register(incarnation, generation, "synthetic-bearer", false));

        assertTrue(transport.sent.isEmpty());
        assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, installationId()));
        assertEquals(2, rowCount());
    }

    @Test
    public void eightOrdinaryFailuresNeverQualifyForReplacement() throws Exception {
        assertRegistrationStagesNoReplacement(repeated(READ_BUDGET, ordinary()));
    }

    @Test
    public void sevenAmbiguousReadsThenAnOrdinaryFailureNeverQualifyForReplacement() throws Exception {
        PushBindingStore.BindingException[] mixed = repeated(READ_BUDGET, new PushBindingStore.AmbiguousKeyException());
        mixed[READ_BUDGET - 1] = ordinary();
        assertRegistrationStagesNoReplacement(mixed);
    }

    @Test
    public void eightAmbiguousReadsStageAReplacementThatOnlyAnExactAuthenticatedAnswerPromotes() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-replacement");
        String oldHash = currentInstallationSecret().hash();
        byte[] pointerBefore = currentSecretPointer().bytes.clone();
        byte[] itemBefore = currentSecretDisk().bytes.clone();
        failedItemReadRuns(repeated(READ_BUDGET, new PushBindingStore.AmbiguousKeyException()));
        String[] candidateHash = new String[1];

        // A refused answer keeps the old pair, the pending removes and the same candidate.
        transport.status = 500;
        transport.duringNextPost = () -> {
            try {
                candidateHash[0] = signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash");
                assertFalse(oldHash.equals(candidateHash[0]));
                assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertFalse(store.register(incarnation, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        PushBindingStore reopened = restart(new RecordingJobs());
        reopened.boot(ORIGIN, "android", "production");
        new PushInstallationSecret(secretDisks, keys).sweep();
        assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
        assertTrue(Arrays.equals(itemBefore, currentSecretDisk().bytes));
        assertEquals(2, rowCount());

        // The same candidate is stamped again. A stale echo of the old hash promotes nothing.
        transport.status = 200;
        transport.answer = appliedWithEcho(incarnation, oldHash);
        transport.sent.clear();
        assertFalse(reopened.register(incarnation, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        assertEquals(candidateHash[0], signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash"));
        assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));

        // Its exact applied echo promotes it, and the retained removes then drain.
        transport.answer = appliedWithEcho(incarnation, candidateHash[0]);
        assertTrue(reopened.register(incarnation, generation, "synthetic-bearer", false).getBoolean("confirmed"));
        assertEquals(candidateHash[0], currentInstallationSecret().hash());
        assertTrue(currentInstallationSecret().confirmed);
        transport.sent.clear();
        transport.answer = answer("applied");
        assertFalse(runJob(reopened, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
    }

    @Test
    public void doubleNullsOnAuthenticatedRegistrationAloneRecoverWithoutQueuingAnyJob() throws Exception {
        signIn();
        registerCurrentSecret();
        long generation = store.providerToken("token-double-null");
        String oldHash = currentInstallationSecret().hash();
        byte[] pointerBefore = currentSecretPointer().bytes.clone();
        jobs.scheduled.clear();
        transport.sent.clear();
        keys.installationOpenFailure = new PushBindingStore.AmbiguousKeyException();
        for (int i = 0; i < READ_BUDGET - 1; i++) {
            assertThrows(PushBindingStore.AmbiguousKeyException.class,
                () -> store.register(1, generation, "synthetic-bearer", false));
        }
        assertTrue(transport.sent.isEmpty());

        transport.duringNextPost = () -> {
            try {
                String sent = signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash");
                assertFalse(oldHash.equals(sent));
                transport.answer = appliedWithEcho(1, sent);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };
        assertTrue(store.register(1, generation, "synthetic-bearer", false).getBoolean("confirmed"));

        assertFalse(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
        assertFalse(oldHash.equals(currentInstallationSecret().hash()));
        assertTrue(currentInstallationSecret().confirmed);
        assertEquals(1, secretDisks.itemFiles(ORIGIN, installationId()));
        assertTrue(jobs.scheduled.isEmpty());
    }

    @Test
    public void definitiveAndDoubleNullEventsShareOneStreakThatRecoversOnALaterSignInByExactEcho() throws Exception {
        Staged staged = candidateStaged(true, definitive(), doubleNull(), definitive(), definitive(),
            doubleNull(), doubleNull(), definitive(), doubleNull());

        assertTrue((Boolean) store.ack(staged.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash)))[2]);

        assertEquals(staged.candidateHash, currentInstallationSecret().hash());
        assertTrue(currentInstallationSecret().confirmed);
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    @Test
    public void aSingleDefinitiveReadNeverReplacesTheItem() throws Exception {
        assertRegistrationStagesNoReplacement(definitive());
    }

    @Test
    public void aTransientReadInTheMiddleBreaksTheStreak() throws Exception {
        assertRegistrationStagesNoReplacement(definitive(), definitive(), definitive(), definitive(),
            ordinary(), doubleNull(), doubleNull(), doubleNull());
    }

    @Test
    public void sevenDefinitiveReadsThenATransientOneNeverQualifyForReplacement() throws Exception {
        PushBindingStore.BindingException[] events = repeated(READ_BUDGET, definitive());
        events[READ_BUDGET - 1] = ordinary();
        assertRegistrationStagesNoReplacement(events);
    }

    @Test
    public void theStreakIsCappedAtEightSoLaterFailedRunsStillLeaveRepairAvailable() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-cap");
        failedItemReadRuns(repeated(READ_BUDGET, definitive()));
        int opens = keys.installationOpens;
        for (int i = 0; i < 3; i++) assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(opens, keys.installationOpens);

        assertNotNull(store.stampRegister(incarnation, generation, false));

        assertEquals(2, secretDisks.itemFiles(ORIGIN, installationId()));
        assertEquals(2, rowCount());
    }

    private static final class Staged {

        long incarnation;
        long generation;
        String oldHash;
        String candidateHash;
        String requestId;
        byte[] pointer;
    }

    private MemoryDisk readStatusDisk() throws Exception {
        return secretDisks.byScope.get("reads-" + secretDisks.scope(ORIGIN, installationId()));
    }

    /** `failures` are the item's failed runs, then a register is stamped on a staged candidate whose reply is lost. The login opens before them, or only after. */
    private Staged candidateStaged(boolean signInAfterTheReads, PushBindingStore.BindingException... failures) throws Exception {
        Staged staged = new Staged();
        if (signInAfterTheReads) twoRetainedRemoves();
        else staged.incarnation = twoRetainedRemovesAndAnOpenLogin();
        staged.generation = store.providerToken("token-lost-reply");
        staged.oldHash = currentInstallationSecret().hash();
        staged.pointer = currentSecretPointer().bytes.clone();
        failedItemReadRuns(failures);
        if (signInAfterTheReads) staged.incarnation = signInAgain();
        staged.requestId = store.stampRegister(staged.incarnation, staged.generation, false).getString("requestId");
        staged.candidateHash = new PushInstallationSecret(secretDisks, keys).read(ORIGIN, installationId()).hash();
        assertFalse(staged.oldHash.equals(staged.candidateHash));
        assertTrue(Arrays.equals(staged.pointer, currentSecretPointer().bytes));
        return staged;
    }

    private void failedStagedRegister(PushBindingStore on, Staged staged, PushBindingStore.BindingException failure) {
        keys.installationOpenFailure = failure;
        assertThrows(PushBindingStore.BindingException.class, () -> on.stampRegister(staged.incarnation, staged.generation, false));
    }

    private String stagedId() throws Exception {
        return new JSONObject(new String(readStatusDisk().bytes, StandardCharsets.UTF_8)).getString("staged");
    }

    @Test
    public void aStagedCandidateReadingDoubleNullEightTimesGetsASuccessorDespiteATransientBreakAndARestart() throws Exception {
        Staged first = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String firstId = stagedId();
        keys.failureExempt.clear();
        for (int i = 0; i < 4; i++) failedStagedRegister(store, first, doubleNull());
        PushBindingStore reopened = restart(new RecordingJobs());
        reopened.boot(ORIGIN, "android", "production");
        failedStagedRegister(reopened, first, ordinary());
        for (int i = 0; i < READ_BUDGET - 1; i++) failedStagedRegister(reopened, first, doubleNull());
        assertEquals(firstId, stagedId());

        String secondId = reopened.stampRegister(first.incarnation, first.generation, false).getString("requestId");
        String secondHash = new PushInstallationSecret(secretDisks, keys).read(ORIGIN, installationId()).hash();

        assertFalse(firstId.equals(stagedId()));
        assertFalse(secondHash.equals(first.candidateHash) || secondHash.equals(first.oldHash));
        assertTrue(Arrays.equals(first.pointer, currentSecretPointer().bytes));
        assertEquals(2, rowCount());
        assertFalse((Boolean) store.ack(first.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(first.incarnation, first.candidateHash)))[2]);
        assertTrue((Boolean) reopened.ack(secondId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(first.incarnation, secondHash)))[2]);
        assertEquals(secondHash, currentInstallationSecret().hash());
    }

    @Test
    public void aSuccessfulStagedReadResetsItsStreakSoSevenFailuresAcrossARestartKeepItAndTheEighthReplacesIt() throws Exception {
        Staged first = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String firstId = stagedId();
        keys.failureExempt.clear();
        for (int i = 0; i < READ_BUDGET - 1; i++) failedStagedRegister(store, first, doubleNull());
        // One good read of the staged candidate starts the count again.
        keys.installationOpenFailure = null;
        assertNotNull(store.stampRegister(first.incarnation, first.generation, false));
        for (int i = 0; i < 3; i++) failedStagedRegister(store, first, doubleNull());
        PushBindingStore reopened = restart(new RecordingJobs());
        reopened.boot(ORIGIN, "android", "production");
        for (int i = 0; i < 4; i++) failedStagedRegister(reopened, first, doubleNull());
        assertEquals(firstId, stagedId());

        assertNotNull(reopened.stampRegister(first.incarnation, first.generation, false));

        assertFalse(firstId.equals(stagedId()));
        assertTrue(Arrays.equals(first.pointer, currentSecretPointer().bytes));
        assertEquals(2, rowCount());
    }

    @Test
    public void aCrashAfterThePointerIsPromotedButBeforeTheBudgetIsClearedStillDrainsOnTheNextBoot() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        // The process dies as the budget is cleared, after the pointer has moved.
        readStatusDisk().duringNextWrite = () -> {
            throw new Error("synthetic crash while clearing the read budget");
        };
        assertThrows(Error.class, () -> store.ack(staged.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash))));
        assertFalse(Arrays.equals(staged.pointer, currentSecretPointer().bytes));
        RecordingJobs restartedJobs = new RecordingJobs();
        PushBindingStore reopened = restart(restartedJobs);
        reopened.boot(ORIGIN, "android", "production");
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
        transport.answer = answer("applied");

        assertFalse(runJob(reopened, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
        assertEquals(staged.candidateHash, currentInstallationSecret().hash());
        assertFalse(new PushInstallationSecret(secretDisks, keys).paused(ORIGIN, installationId()));
    }

    @Test
    public void aLostStagedCandidateIsReplacedByTheNextRegistrationAndTheOldEchoCannotPromoteIt() throws Exception {
        Staged first = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String lostId = new JSONObject(new String(readStatusDisk().bytes, StandardCharsets.UTF_8)).getString("staged");
        secretDisks.byScope.get(secretDisks.scope(ORIGIN, installationId()) + "-" + lostId).bytes = new byte[] {1, 2, 3};
        byte[] itemBefore = currentSecretDisk().bytes.clone();
        // The old pointer reads again, yet it must not serve any job until the new candidate is confirmed.
        keys.installationOpenFailure = null;

        String secondId = store.stampRegister(first.incarnation, first.generation, true).getString("requestId");
        String secondHash = new PushInstallationSecret(secretDisks, keys).read(ORIGIN, installationId()).hash();

        assertFalse(secondHash.equals(first.candidateHash) || secondHash.equals(first.oldHash));
        assertTrue(Arrays.equals(first.pointer, currentSecretPointer().bytes));
        assertTrue(Arrays.equals(itemBefore, currentSecretDisk().bytes));
        assertEquals(2, rowCount());
        transport.answer = answer("applied");
        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        assertTrue(transport.sent.isEmpty());
        assertEquals(2, rowCount());

        Object[] late = store.ack(first.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(first.incarnation, first.candidateHash)));
        assertFalse((Boolean) late[2]);
        assertTrue(Arrays.equals(first.pointer, currentSecretPointer().bytes));

        assertTrue((Boolean) store.ack(secondId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(first.incarnation, secondHash)))[2]);
        assertEquals(secondHash, currentInstallationSecret().hash());
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    @Test
    public void aSuccessfulProbeOnTheConfirmedLiveItemSchedulesQueuedRemovalsBeforeEvenA401Ack() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-probe-401");
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        keys.installationOpenFailure = null;
        jobs.scheduled.clear();
        int[] onWire = new int[1];
        transport.status = 401;
        transport.duringNextPost = () -> onWire[0] = jobs.count(PushBindingStore.REMOVE_JOB_ID);

        store.register(incarnation, generation, "synthetic-bearer", true);

        assertTrue(onWire[0] > 0);
    }

    @Test
    public void aProbeOnAStagedCandidateSchedulesNoRemovals() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        jobs.scheduled.clear();
        transport.status = 401;

        store.register(staged.incarnation, staged.generation, "synthetic-bearer", true);

        assertTrue(jobs.scheduled.isEmpty());
    }

    @Test
    public void aPausedRowWhoseBearerSpentEightAttemptsIsNotScheduledOnStopButIsAfterBoot() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        store.stageCleanup("user-c", "family-c", "synthetic-bearer-c");
        store.transition(budgetBootId, 6, false, null, null);
        transport.status = 503;
        for (int run = 0; run < READ_BUDGET; run++) runJob(store, PushBindingStore.REMOVE_JOB_ID, null);
        assertEquals(READ_BUDGET, transport.sent.size());
        jobs.scheduled.clear();

        store.appStopped();

        assertEquals(0, jobs.count(PushBindingStore.REMOVE_JOB_ID));
        RecordingJobs restartedJobs = new RecordingJobs();
        restart(restartedJobs).boot(ORIGIN, "android", "production");
        assertNotNull(restartedJobs.last(PushBindingStore.REMOVE_JOB_ID));
    }

    /** Android refuses to replace the job while the independent bearer POST is on the wire. */
    private void assertPromotionDuringABearerPostRequestsARerun(OnWire armFailure, boolean ackFails) throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, doubleNull()));
        store.stageCleanup("user-c", "family-c", "synthetic-bearer-c");
        store.transition(budgetBootId, 6, false, null, null);
        long incarnation = store.transition(budgetBootId, 7, true, "user-d", "family-d")[0];
        long generation = store.providerToken("token-d");
        String requestId = store.stampRegister(incarnation, generation, false).getString("requestId");
        String hash = currentInstallationSecret().hash();
        transport.answer = answer("applied");
        transport.duringNextPost = () -> {
            try {
                armFailure.run();
                jobs.refuse = true;
                PushBindingStore.Answer echo = PushBindingStore.Answer.of(appliedWithEcho(incarnation, hash));
                if (ackFails) assertThrows(PushBindingStore.BindingException.class, () -> store.ack(requestId, 200, echo));
                else assertTrue((Boolean) store.ack(requestId, 200, echo)[2]);
            } catch (Exception error) {
                throw new AssertionError(error);
            } finally {
                jobs.refuse = false;
            }
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals("synthetic-bearer-c", transport.sent.get(0).bearer);
        assertEquals(2, rowCount());
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    @Test
    public void anExactPromotionDuringAnIndependentBearerPostRequestsARerunForTheBearerlessRows() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> {}, false);
    }

    @Test
    public void aFailedBudgetClearAfterADurablePromotionStillConfirmsAndRequestsTheRerun() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> readStatusDisk().failWrites = 1, false);
    }

    @Test
    public void aFailedStateSaveAfterTheConfirmationMakesTheAckThrowYetStillRequestsTheRerun() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> disk.failWrites = 1, true);
    }

    @Test
    public void aPersistentlyFailingBudgetClearAfterADurablePromotionStillConfirmsAndDrains() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> readStatusDisk().failWrites = Integer.MAX_VALUE, false);
    }

    @Test
    public void aFailedReadbackOfAPublishedPointerIsNotAConfirmationYetTheNextReadsResumeAndDrain() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> {
            MemoryDisk pointer = currentSecretPointer();
            pointer.duringNextWrite = () -> pointer.failReads = 1;
            pointer.failAfterWrites = 1;
        }, true);
    }

    @Test
    public void aTransientBearerFailureOnALaterRowAfterAPromotionCostsNoAttemptAndTheItemServesTheNextRun() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET, doubleNull()));
        store.stageCleanup("user-c", "family-c", "synthetic-bearer-c");
        store.transition(budgetBootId, 6, false, null, null);
        store.transition(budgetBootId, 7, true, "user-e", "family-e");
        store.stageCleanup("user-e", "family-e", "synthetic-bearer-e");
        store.transition(budgetBootId, 8, false, null, null);
        long incarnation = store.transition(budgetBootId, 9, true, "user-d", "family-d")[0];
        long generation = store.providerToken("token-d");
        String requestId = store.stampRegister(incarnation, generation, false).getString("requestId");
        String hash = currentInstallationSecret().hash();
        transport.answer = answer("applied");
        transport.duringNextPost = () -> {
            try {
                assertTrue((Boolean) store.ack(requestId, 200,
                    PushBindingStore.Answer.of(appliedWithEcho(incarnation, hash)))[2]);
                keys.openFailure = new PushBindingStore.BindingException("synthetic transient bearer failure");
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(1, transport.sent.size());
        assertEquals(3, rowCount());
        assertEquals(0, removeAttempts(2));
        transport.sent.clear();
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(3, transport.sent.size());
        assertNull(transport.sent.get(2).bearer);
        assertNotNull(transport.sent.get(2).secret);
        // Bearerless fallback closes the binding but retains the authenticated cleanup.
        assertEquals(1, rowCount());
        keys.openFailure = null;
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    @Test
    public void aDirectorySyncFailureAfterThePointerIsPublishedStillConfirmsAndRequestsTheRerun() throws Exception {
        assertPromotionDuringABearerPostRequestsARerun(() -> currentSecretPointer().failAfterWrites = 1, false);
    }

    @Test
    public void aPointerThatNeverMovesLeavesTheAckFailedTheOldItemPinnedAndTheRemovalsRetained() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String oldItem = secretDisks.scope(ORIGIN, installationId()) + "-" + new String(staged.pointer, StandardCharsets.UTF_8);
        currentSecretPointer().failWrites = 1;

        assertThrows(PushBindingStore.BindingException.class, () -> store.ack(staged.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash))));

        assertTrue(Arrays.equals(staged.pointer, currentSecretPointer().bytes));
        assertNotNull(secretDisks.byScope.get(oldItem).bytes);
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(transport.sent.isEmpty());
        assertEquals(2, rowCount());
    }

    @Test
    public void anIntactStagedCandidateStaysPausedForJobsAfterTheOldPointerIsLostButRegistrationRestoresIt() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String oldId = new String(staged.pointer, StandardCharsets.UTF_8);
        String oldItem = secretDisks.scope(ORIGIN, installationId()) + "-" + oldId;
        currentSecretPointer().bytes = null;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        new PushInstallationSecret(secretDisks, keys).sweep();

        assertTrue(transport.sent.isEmpty());
        assertNotNull(secretDisks.byScope.get(oldItem).bytes);
        currentSecretPointer().bytes = "broken".getBytes(StandardCharsets.UTF_8);
        String requestId = store.stampRegister(staged.incarnation, staged.generation, true).getString("requestId");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(transport.sent.isEmpty());
        assertTrue((Boolean) store.ack(requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash)))[2]);
        assertEquals(staged.candidateHash, currentInstallationSecret().hash());
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    @Test
    public void aValidThirdPointerIsRejectedForAStagedCandidateAndTheOriginalItemIsKept() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        String oldItem = secretDisks.scope(ORIGIN, installationId()) + "-" + new String(staged.pointer, StandardCharsets.UTF_8);
        byte[] third = "0123456789abcdef0123456789abcdef".getBytes(StandardCharsets.UTF_8);
        currentSecretPointer().bytes = third.clone();

        assertThrows(PushInstallationSecret.ReadPausedException.class, () -> store.ack(staged.requestId, 200,
            PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash))));
        new PushInstallationSecret(secretDisks, keys).sweep();

        assertTrue(Arrays.equals(third, currentSecretPointer().bytes));
        assertNotNull(secretDisks.byScope.get(oldItem).bytes);
        assertEquals(2, rowCount());
    }

    @Test
    public void aRunStoppedBeforeItStartsCannotSpendTheEighthRead() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(READ_BUDGET - 1, ordinary()));
        int opens = keys.installationOpens;
        PushBindingStore.Run run = store.startRun("a stopped run");
        store.stopRun("a stopped run");

        assertTrue(finishedRun(store, PushBindingStore.REMOVE_JOB_ID, null, run));

        assertEquals(opens, keys.installationOpens);
        assertFalse(new PushInstallationSecret(secretDisks, keys).paused(ORIGIN, installationId()));
    }

    @Test
    public void aRecoveryAckRacingTheFinalHandoffSchedulesAfterCompletionAndDrains() throws Exception {
        Staged staged = candidateStaged(false, repeated(READ_BUDGET, doubleNull()));
        jobs.scheduled.clear();
        // The scheduler turns down a replacement until the run's completion has been delivered.
        jobs.refuse = true;
        List<Boolean> completions = new ArrayList<>();
        PushBindingStore.Answer echo = PushBindingStore.Answer.of(appliedWithEcho(staged.incarnation, staged.candidateHash));
        FutureTask<Boolean> ack = new FutureTask<>(() -> (Boolean) store.ack(staged.requestId, 200, echo)[2]);

        store.runJob(PushBindingStore.REMOVE_JOB_ID, null, store.startRun("a run"), result -> {
            assertTrue(Thread.holdsLock(store));
            new Thread(ack).start();
            completions.add(result);
            jobs.refuse = false;
        });

        assertTrue(ack.get(5, TimeUnit.SECONDS));
        assertEquals(Arrays.asList(false), completions);
        assertNotNull(jobs.last(PushBindingStore.REMOVE_JOB_ID));
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(0, rowCount());
    }

    private int storedFailures() throws Exception {
        return new JSONObject(new String(readStatusDisk().bytes, StandardCharsets.UTF_8)).getInt("failures");
    }

    @Test
    public void aGoodReadWhoseBudgetClearFailsStillSignsTheOriginalHashAndKeepsTheCountUntilALaterClear() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-clear-fails");
        String hash = currentInstallationSecret().hash();
        failedItemReadRuns(repeated(3, ordinary()));
        keys.installationOpenFailure = null;
        readStatusDisk().failWrites = 1;

        assertEquals(hash, signedRegisterFields(store.stampRegister(incarnation, generation, false)).getString("installationSecretHash"));
        assertEquals(3, storedFailures());

        assertEquals(hash, signedRegisterFields(store.stampRegister(incarnation, generation, false)).getString("installationSecretHash"));
        assertEquals(0, readStatusDisk().bytes.length);
    }

    @Test
    public void aGoodReadWhoseBudgetClearFailsStillLetsTheJobDrain() throws Exception {
        twoRetainedRemovesAndAnOpenLogin();
        failedItemReadRuns(repeated(3, ordinary()));
        keys.installationOpenFailure = null;
        readStatusDisk().failWrites = Integer.MAX_VALUE;
        transport.answer = answer("applied");

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
        assertEquals(3, storedFailures());
    }

    @Test
    public void aBudgetFileLoadOrSaveFailureOnRegistrationIsRetryableNotAPause() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-budget-io");
        failedItemReadRuns(repeated(2, ordinary()));
        keys.installationOpenFailure = null;
        readStatusDisk().failReads = 1;
        Exception load = assertThrows(PushBindingStore.BindingException.class,
            () -> store.stampRegister(incarnation, generation, false));
        assertFalse(load instanceof PushInstallationSecret.ReadPausedException);

        keys.installationOpenFailure = ordinary();
        readStatusDisk().failWrites = 1;
        Exception save = assertThrows(PushBindingStore.BindingException.class,
            () -> store.stampRegister(incarnation, generation, false));
        assertFalse(save instanceof PushInstallationSecret.ReadPausedException);
    }

    @Test
    public void onlyAnExhaustedBudgetMakesARegistrationAPause() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-exhausted");
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));

        assertThrows(PushInstallationSecret.ReadPausedException.class,
            () -> store.stampRegister(incarnation, generation, false));
    }

    @Test
    public void anExplicitProbeThatReadsAnExhaustedItemButCannotClearTheBudgetDoesNotLiftThePause() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-probe-clear-fails");
        failedItemReadRuns(repeated(READ_BUDGET, ordinary()));
        keys.installationOpenFailure = null;
        readStatusDisk().failWrites = Integer.MAX_VALUE;

        Exception failedClear = assertThrows(PushInstallationSecret.ReadBudgetException.class,
            () -> store.stampRegister(incarnation, generation, true));
        assertFalse(failedClear instanceof PushInstallationSecret.ReadPausedException);
        assertTrue(new PushInstallationSecret(secretDisks, keys).paused(ORIGIN, installationId()));
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertTrue(transport.sent.isEmpty());

        readStatusDisk().failWrites = 0;
        assertNotNull(store.stampRegister(incarnation, generation, true));
        assertFalse(new PushInstallationSecret(secretDisks, keys).paused(ORIGIN, installationId()));
    }

    /** `freshStoreBefore` reopens the store between the failed clear and the next failure. */
    private void assertAGoodReadWithAFailedClearAfterSevenDoubleNullsRestartsTheStreak(boolean freshStoreBefore) throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-streak-restart");
        String hash = currentInstallationSecret().hash();
        byte[] pointerBefore = currentSecretPointer().bytes.clone();
        failedItemReadRuns(repeated(READ_BUDGET - 1, doubleNull()));
        keys.installationOpenFailure = null;
        readStatusDisk().failWrites = Integer.MAX_VALUE;

        assertEquals(hash, signedRegisterFields(store.stampRegister(incarnation, generation, false)).getString("installationSecretHash"));

        readStatusDisk().failWrites = 0;
        PushBindingStore on = freshStoreBefore ? restart(new RecordingJobs()) : store;
        if (freshStoreBefore) on.boot(ORIGIN, "android", "production");
        keys.installationOpenFailure = doubleNull();
        assertThrows(PushBindingStore.AmbiguousKeyException.class, () -> on.stampRegister(incarnation, generation, false));
        assertEquals(1, storedFailures());
        assertTrue(new JSONObject(new String(readStatusDisk().bytes, StandardCharsets.UTF_8)).isNull("staged"));
        assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
        assertEquals(1, secretDisks.itemFiles(ORIGIN, installationId()));

        // The new series reaches its own eighth qualifying read: six more fail, the next stages a successor.
        for (int i = 0; i < READ_BUDGET - 2; i++) {
            assertThrows(PushBindingStore.AmbiguousKeyException.class, () -> on.stampRegister(incarnation, generation, false));
        }
        assertNotNull(on.stampRegister(incarnation, generation, false));
        assertFalse(new JSONObject(new String(readStatusDisk().bytes, StandardCharsets.UTF_8)).isNull("staged"));
        assertTrue(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
    }

    @Test
    public void aGoodReadWithAFailedClearAfterSevenDoubleNullsRestartsTheStreakSoOneMoreNeitherStagesNorPauses() throws Exception {
        assertAGoodReadWithAFailedClearAfterSevenDoubleNullsRestartsTheStreak(false);
    }

    @Test
    public void aFreshStoreAfterAGoodReadWithAFailedClearKeepsTheRestartedStreak() throws Exception {
        assertAGoodReadWithAFailedClearAfterSevenDoubleNullsRestartsTheStreak(true);
    }

    @Test
    public void anOrdinaryReplacementWhoseBudgetClearFailsAfterThePointerMovedStillRegistersAndDrains() throws Exception {
        long incarnation = twoRetainedRemovesAndAnOpenLogin();
        long generation = store.providerToken("token-replacement-clear-fails");
        byte[] pointerBefore = currentSecretPointer().bytes.clone();
        currentSecretDisk().bytes = null;
        // The failed read's charge is written first; the pointer write that follows makes the next status write fail.
        MemoryDisk status = readStatusDiskOrNew();
        MemoryDisk pointer = currentSecretPointer();
        pointer.duringNextWrite = () -> status.failWrites = 1;
        String[] sent = new String[1];
        transport.duringNextPost = () -> {
            try {
                sent[0] = signedRegisterFields(transport.sent.get(0)).getString("installationSecretHash");
                transport.answer = appliedWithEcho(incarnation, sent[0]);
            } catch (Exception error) {
                throw new AssertionError(error);
            }
        };

        assertTrue(store.register(incarnation, generation, "synthetic-bearer", false).getBoolean("confirmed"));

        assertFalse(Arrays.equals(pointerBefore, currentSecretPointer().bytes));
        assertEquals(sent[0], currentInstallationSecret().hash());
        assertTrue(currentInstallationSecret().confirmed);
        transport.sent.clear();
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(2, transport.sent.size());
        assertEquals(0, rowCount());
    }
}
