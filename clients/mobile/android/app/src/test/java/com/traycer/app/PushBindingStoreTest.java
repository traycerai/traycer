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
        // The store still holds the login (an edit for it is accepted), but
        // stamps nothing for it while the close is unrecorded.
        long generation = store.providerToken("token-1");
        assertNull(store.stampRegister(1, generation));
        store.edit(1, "user-a", set("done"));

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

    private static JSONObject stampFields(String body) throws JSONException {
        String stamp = new JSONObject(body).getJSONObject("binding").getString("stamp");
        return new JSONObject(new String(Base64.getUrlDecoder().decode(stamp), StandardCharsets.UTF_8));
    }

    @Test
    public void anEndpointChangeClosesTheBindingAtItsIssuerAndBindsAfreshAtTheNewOne() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));

        // The app is rebuilt against another authn while the login stays.
        String other = "https://other.example.test";
        String next = store.boot(other, "android", "production");
        // Before the startup transition, nothing is stamped for the A binding.
        assertNull(store.stampRegister(1, generation));
        Long[] reopened = store.transition(next, 1, true, "user-a", "family-a");
        assertEquals(Long.valueOf(2), reopened[0]);

        JSONObject register = store.stampRegister(2, generation);
        assertNotNull(register);
        assertEquals(other, stampFields(register.toString()).getString("origin"));
        store.edit(2, "user-a", set("done"));
        store.appStopped();
        Job prefsJob = jobs.last(PushBindingStore.PREFS_JOB_ID);
        transport.answer = answer("applied");
        store.runJob(PushBindingStore.PREFS_JOB_ID, prefsJob.generation, prefsJob.snapshot, new AtomicBoolean());
        Request prefs = transport.sent.get(0);
        assertEquals(other + "/api/v3/user/push-tokens/preferences", prefs.url);
        assertEquals(other, stampFields(prefs.body).getString("origin"));

        store.appResumed();
        store.stageCleanup("user-a", "family-a", "bearer-b");
        store.transition(next, 2, false, null, null);
        transport.sent.clear();
        Job removeJob = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        transport.status = 0;
        store.runJob(PushBindingStore.REMOVE_JOB_ID, removeJob.generation, null, new AtomicBoolean());

        assertEquals(2, transport.sent.size());
        Request atA = transport.sent.get(0);
        Request atB = transport.sent.get(1);
        // The A incarnation's remove: signed for A, sent to A, no bearer.
        assertEquals(ORIGIN + "/api/v3/user/push-tokens/remove", atA.url);
        assertEquals(ORIGIN, stampFields(atA.body).getString("origin"));
        assertEquals(1, stampFields(atA.body).getLong("incarnation"));
        assertNull(atA.bearer);
        // The B incarnation's remove: signed for B, sent to B, with B's bearer.
        assertEquals(other + "/api/v3/user/push-tokens/remove", atB.url);
        assertEquals(other, stampFields(atB.body).getString("origin"));
        assertEquals(2, stampFields(atB.body).getLong("incarnation"));
        assertEquals("bearer-b", atB.bearer);
    }

    @Test
    public void aBearerStagedAtAnotherEndpointIsNotPutOnTheRemove() throws Exception {
        String bootId = signIn();
        String other = "https://other.example.test";
        // Staged while the shell talks to B, but the bound login is A's (no
        // startup transition yet): the bearer's authority is not A.
        store.boot(other, "android", "production");
        store.stageCleanup("user-a", "family-a", "bearer-b");
        String next = store.boot(ORIGIN, "android", "production");
        store.transition(next, 1, false, null, null);

        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertNotNull(bootId);
    }

    @Test
    public void anEnrolledLoginsCloseOutlivesManyLaterNeverEnrolledCloses() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        JSONObject first = store.stampRegister(1, generation);
        store.ack(first.getString("requestId"), 200, PushBindingStore.Answer.of(answer("applied")));
        // A signs out while the remove route is unreachable.
        store.transition(bootId, 2, false, null, null);
        long seq = 3;
        for (int i = 0; i < 20; i++) {
            Long[] opened = store.transition(bootId, seq++, true, "user-" + i, "family-" + i);
            assertNotNull(store.stampRegister(opened[0], generation));
            store.transition(bootId, seq++, false, null, null);
        }
        transport.status = 0;
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);

        assertTrue(store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean()));

        JSONArray removes = disk.json().getJSONArray("removes");
        assertEquals(21, removes.length());
        assertEquals(1, removes.getJSONObject(0).getLong("incarnation"));
        assertEquals(1, stampFields(transport.sent.get(0).body).getLong("incarnation"));
    }

    @Test
    public void anAppliedNewerRegisterSettlesOlderClosesAtItsIssuer() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));
        store.transition(bootId, 2, false, null, null);
        // Never enrolled: the remove's not-enrolled answer is kept, since the
        // register may still land.
        transport.answer = answer("not-enrolled");
        Job job = jobs.last(PushBindingStore.REMOVE_JOB_ID);
        assertTrue(store.runJob(PushBindingStore.REMOVE_JOB_ID, job.generation, null, new AtomicBoolean()));
        assertEquals(1, disk.json().getJSONArray("removes").length());

        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        JSONObject register = store.stampRegister(opened[0], generation);
        JSONObject applied = answer("applied");
        applied.put("incarnation", opened[0]);
        store.ack(register.getString("requestId"), 200, PushBindingStore.Answer.of(applied));

        assertEquals(0, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void anAppliedNewerRegisterKeepsAnOlderCloseWithAKeptBearer() throws Exception {
        String bootId = signIn();
        long generation = store.providerToken("token-1");
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);

        Long[] opened = store.transition(bootId, 3, true, "user-b", "family-b");
        JSONObject register = store.stampRegister(opened[0], generation);
        JSONObject applied = answer("applied");
        applied.put("incarnation", opened[0]);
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

        assertNull(store.stampRegister(1, generation));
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
