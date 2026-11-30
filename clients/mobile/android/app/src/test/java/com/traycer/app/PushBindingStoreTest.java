package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

/** PushBindingStore on the JVM, through its Disk, Keys, Jobs and Transport seams. */
public class PushBindingStoreTest {

    private static final String ORIGIN = "https://authn.example.test";

    /** A state file in memory; `failWrites` makes the next writes throw. */
    private static final class MemoryDisk implements PushBindingStore.Disk {

        byte[] bytes;
        int failWrites;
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
            if (failWrites > 0) {
                failWrites--;
                throw new IOException("disk full");
            }
            bytes = next.clone();
        }

        JSONObject json() throws JSONException {
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        }
    }

    /** A software P-256 key; sealing is a reversible tag; `openFailure` makes opening throw. */
    private static final class SoftwareKeys implements PushBindingStore.Keys {

        private final KeyPair pair;
        PushBindingStore.BindingException openFailure;

        SoftwareKeys() {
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
            return "sealed:" + value;
        }

        @Override
        public String open(String sealed) throws PushBindingStore.BindingException {
            if (openFailure != null) throw openFailure;
            return sealed.substring("sealed:".length());
        }
    }

    private static final class Job {

        final int jobId;
        final long delayMs;
        final PushBindingStore.Snapshot snapshot;
        final long generation;

        Job(int jobId, long delayMs, PushBindingStore.Snapshot snapshot, long generation) {
            this.jobId = jobId;
            this.delayMs = delayMs;
            this.snapshot = snapshot;
            this.generation = generation;
        }
    }

    private static final class RecordingJobs implements PushBindingStore.Jobs {

        final List<Job> scheduled = new ArrayList<>();
        boolean refuse;

        @Override
        public boolean schedule(int jobId, long delayMs, PushBindingStore.Snapshot snapshot, long generation) {
            if (refuse) return false;
            scheduled.add(new Job(jobId, delayMs, snapshot, generation));
            return true;
        }

        Job last(int jobId) {
            for (int i = scheduled.size() - 1; i >= 0; i--) {
                if (scheduled.get(i).jobId == jobId) return scheduled.get(i);
            }
            return null;
        }
    }

    private static final class Request {

        final String url;
        final String bearer;
        final String body;

        Request(String url, String bearer, String body) {
            this.url = url;
            this.bearer = bearer;
            this.body = body;
        }
    }

    /** Answers every request with `status` and `answer`, recording what was sent. */
    private static final class ScriptedTransport implements PushBindingStore.Transport {

        final List<Request> sent = new ArrayList<>();
        int status = 200;
        JSONObject answer;

        @Override
        public int post(String url, String bearer, String body, JSONObject[] out) {
            sent.add(new Request(url, bearer, body));
            out[0] = answer;
            return status;
        }
    }

    private MemoryDisk disk;
    private SoftwareKeys keys;
    private RecordingJobs jobs;
    private ScriptedTransport transport;
    private PushBindingStore store;

    @Before
    public void setUp() {
        disk = new MemoryDisk();
        keys = new SoftwareKeys();
        jobs = new RecordingJobs();
        transport = new ScriptedTransport();
        store = new PushBindingStore(disk, keys, jobs, transport);
    }

    private PushBindingStore restart(RecordingJobs restartedJobs) {
        return new PushBindingStore(disk, keys, restartedJobs, transport);
    }

    private static JSONObject answer(String outcome) throws JSONException {
        JSONObject answer = new JSONObject();
        answer.put("v", 1);
        answer.put("outcome", outcome);
        answer.put("incarnation", 1);
        answer.put("prefRevision", 0);
        return answer;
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

    // ------------------------------------------------- detached state (item 4)

    @Test
    public void aFailedCloseSaveKeepsTheLoginAndTheRetryJournalsAndSchedulesTheRemove() throws Exception {
        String bootId = signIn();
        jobs.scheduled.clear();

        disk.failWrites = 1;
        assertThrows(PushBindingStore.BindingException.class, () -> store.transition(bootId, 2, false, null, null));

        assertTrue(jobs.scheduled.isEmpty());
        assertEquals(1, disk.json().getJSONObject("active").getLong("incarnation"));
        // The store still holds the login: a register for it is still stamped.
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));

        Long[] closed = store.transition(bootId, 2, false, null, null);

        assertNull(closed[0]);
        assertTrue(disk.json().isNull("active"));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        assertNotNull(job);
        assertEquals(0, job.delayMs);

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
        restarted.boot(ORIGIN, "android", "production");
        assertEquals(set("done").toString(), restarted.mutedSet("user-a").toString());
        Job recovered = restartedJobs.last(PushBindingStore.PREFS_JOB_ID);
        assertNotNull(recovered);
        assertEquals(prefs.getLong("prefSeq"), recovered.snapshot.prefSeq);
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
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));
        store.transition(bootId, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.answer = answer("not-enrolled");

        boolean retry = store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
        store.scheduleRetry(PushBindingStore.REMOVE_JOB_ID, job.generation, null);
        assertEquals(30_000, jobs.last(PushBindingStore.REMOVE_JOB_ID).delayMs);
    }

    @Test
    public void notEnrolledIsFinalWhenNoRegisterWasEverStamped() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.answer = answer("not-enrolled");

        boolean retry = store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        assertFalse(retry);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    // ------------------------------------------------------ CodeRabbit round

    @Test
    public void aTransientBearerFailureKeepsTheBearerAndRetries() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        keys.openFailure = new PushBindingStore.BindingException("keystore busy");
        transport.answer = answer("applied");

        boolean retry = store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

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
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        keys.openFailure = new PushBindingStore.UnusableSecretException("key gone");
        transport.answer = answer("applied");

        boolean retry = store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        assertFalse(retry);
        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRemoveGoesWithItsBearerToTheOriginThatJournaledIt() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        store.boot("https://other.example.test", "android", "production");
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.answer = answer("applied");

        store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", transport.sent.get(0).url);
        assertEquals("bearer-a", transport.sent.get(0).bearer);
    }

    @Test
    public void aLoginThatCrossesAnOriginChangeSendsItsBearerOnlyToItsIssuer() throws Exception {
        String bootId = signIn();
        // The app is rebuilt against another authn while the login stays.
        String next = store.boot("https://other.example.test", "android", "production");
        store.transition(next, 1, true, "user-a", "family-a");
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(next, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.answer = answer("applied");

        store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        Request sent = transport.sent.get(0);
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", sent.url);
        assertEquals("bearer-a", sent.bearer);
        String stamp = new JSONObject(sent.body).getJSONObject("binding").getString("stamp");
        JSONObject fields = new JSONObject(new String(Base64.getUrlDecoder().decode(stamp), StandardCharsets.UTF_8));
        assertEquals(ORIGIN, fields.getString("origin"));
        assertNotNull(bootId);
    }

    @Test
    public void anUnrecordedAnswerIsRetried() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.answer = answer("applied");
        disk.failWrites = 1;

        boolean retry = store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean());

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void aRefusedScheduleLeavesThePendingJobCurrent() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);

        jobs.refuse = true;
        store.appStopped();

        assertTrue(store.isCurrentJob(PushBindingStore.REMOVE_JOB_ID, job.generation));
    }

    @Test
    public void aSpentRemoveIsLeftOutOfAnotherRemovesRetries() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));
        store.transition(bootId, 2, false, null, null);
        transport.status = 503;
        for (int i = 0; i <= 8; i++) {
            Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
            if (store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean())) {
                store.scheduleRetry(PushBindingStore.REMOVE_JOB_ID, job.generation, null);
            }
        }
        store.transition(bootId, 3, true, "user-b", "family-b");
        store.transition(bootId, 4, false, null, null);
        Job fresh = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        store.runJob(PushBindingStore.REMOVE_JOB_ID, fresh.generation, null, new AtomicBoolean());
        store.scheduleRetry(PushBindingStore.REMOVE_JOB_ID, fresh.generation, null);
        transport.sent.clear();

        Job retry = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        store.runJob(PushBindingStore.REMOVE_JOB_ID, retry.generation, null, new AtomicBoolean());

        assertEquals(1, transport.sent.size());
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
}
