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
        }

        JSONObject json() throws JSONException {
            return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        }
    }

    /** A software P-256 key; sealing is a reversible tag; `openFailure` makes opening throw. */
    private static final class SoftwareKeys implements PushBindingStore.Keys {

        private final KeyPair pair;
        PushBindingStore.BindingException openFailure;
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
        /** Runs once, while the next request is on the wire (off the store's lock). */
        Runnable duringNextPost;

        @Override
        public int post(String url, String bearer, String body, JSONObject[] out) {
            sent.add(new Request(url, bearer, body));
            Runnable hook = duringNextPost;
            duringNextPost = null;
            if (hook != null) hook.run();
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

    /** One whole run of a job that the OS does not stop. */
    private static boolean runJob(PushBindingStore on, int jobId, PushBindingStore.Snapshot snapshot) {
        return on.runJob(jobId, snapshot, on.startRun("a run"));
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
        transport.answer = answer("not-enrolled");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertTrue(retry);
        assertEquals(1, disk.json().getJSONArray("removes").length());
    }

    @Test
    public void notEnrolledIsFinalWhenNoRegisterWasEverStamped() throws Exception {
        String bootId = signIn();
        store.transition(bootId, 2, false, null, null);
        transport.answer = answer("not-enrolled");

        boolean retry = runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

        assertFalse(retry);
        assertEquals(0, disk.json().getJSONArray("removes").length());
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
    public void aRemoveGoesWithItsBearerToTheOriginThatJournaledIt() throws Exception {
        String bootId = signIn();
        store.stageCleanup("user-a", "family-a", "bearer-a");
        store.transition(bootId, 2, false, null, null);
        store.boot("https://other.example.test", "android", "production");
        transport.answer = answer("applied");

        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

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
        runJob(store, PushBindingStore.PREFS_JOB_ID, prefsJob.snapshot);
        Request prefs = transport.sent.get(0);
        assertEquals(other + "/api/v3/user/push-tokens/preferences", prefs.url);
        assertEquals(other, stampFields(prefs.body).getString("origin"));

        store.appResumed();
        store.stageCleanup("user-a", "family-a", "bearer-b");
        store.transition(next, 2, false, null, null);
        transport.sent.clear();
        transport.status = 0;
        runJob(store, PushBindingStore.REMOVE_JOB_ID, null);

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

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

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
        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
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
        long generation = store.providerToken("token-1");
        assertNotNull(store.stampRegister(1, generation));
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
    public void anEighthBearerForbiddenRemoveGetsOneSignatureOnlyAttempt() throws Exception {
        stageAndCloseAuthenticatedCleanup();
        transport.status = 503;
        for (int i = 0; i < 7; i++) assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        transport.status = 403;

        assertTrue(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(8, transport.sent.size());
        assertEquals("bearer-a", transport.sent.get(7).bearer);
        JSONObject remove = disk.json().getJSONArray("removes").getJSONObject(0);
        assertFalse(remove.has("bearer"));
        assertEquals(7, remove.getInt("attempts"));

        transport.status = 200;
        transport.answer = answer("applied");
        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));
        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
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
        int[] statuses = {400, 403, 409, 413, 415};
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
    public void aSignatureOnlyForbiddenAnswerSettlesAfterBearerGiveback() throws Exception {
        reachSignatureOnlyRetryAfterBearerUnauthorized();
        transport.status = 403;

        assertFalse(runJob(store, PushBindingStore.REMOVE_JOB_ID, null));

        assertEquals(9, transport.sent.size());
        assertNull(transport.sent.get(8).bearer);
        assertEquals(0, disk.json().getJSONArray("removes").length());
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

        assertFalse(store.runJob(PushBindingStore.REMOVE_JOB_ID, null, stopped));
        assertEquals(8, transport.sent.size());
        assertEquals(8, removeAttempts(0));
        assertEquals(1, disk.json().getJSONArray("removes").length());
        assertFalse(store.runJob(PushBindingStore.REMOVE_JOB_ID, null, store.startRun("schedule-x")));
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
        int[] statuses = {400, 403, 409, 413, 415};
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
        return store.runJob(PushBindingStore.REMOVE_JOB_ID, null, run);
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
        boolean[] signed = new boolean[1];
        keys.duringNextSign = () -> signed[0] = true;
        PushBindingStore.Run run = store.startRun("schedule-1");
        store.stopRun("schedule-1");

        assertTrue(store.runJob(PushBindingStore.PREFS_JOB_ID, job.snapshot, run));

        assertFalse(signed[0]);
        assertEquals(0, transport.sent.size());
    }

    @Test
    public void aRunStoppedWhileItPreparesIsNotCharged() throws Exception {
        signIn();
        store.appStopped();
        store.edit(1, "user-a", set("done"));
        Job job = jobs.last(PushBindingStore.PREFS_JOB_ID);
        keys.duringNextSign = () -> store.stopRun("schedule-1");

        assertTrue(store.runJob(PushBindingStore.PREFS_JOB_ID, job.snapshot, store.startRun("schedule-1")));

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
        assertEquals(transport.sent.get(0).body, transport.sent.get(1).body);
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
    public void aLateAnswerFromALeftEndpointDoesNotAcknowledgeTheNewBindingsEdit() throws Exception {
        signIn();
        long generation = store.providerToken("token-1");
        store.edit(1, "user-a", set("done"));
        JSONObject register = store.stampRegister(1, generation);
        long prefSeq = disk.json().getJSONObject("users").getJSONObject("user-a").getLong("prefSeq");
        String next = store.boot("https://other.example.test", "android", "production");
        assertEquals(Long.valueOf(2), store.transition(next, 1, true, "user-a", "family-a")[0]);

        JSONObject applied = answer("applied");
        applied.put("prefRevision", prefSeq);
        store.ack(register.getString("requestId"), 200, PushBindingStore.Answer.of(applied));

        assertTrue(disk.json().getJSONObject("users").getJSONObject("user-a").getBoolean("dirty"));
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
    public void aMissingPreferenceRouteIsSkippedOnlyAtTheAuthnThatLacksIt() throws Exception {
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
        String next = store.boot("https://other.example.test", "android", "production");
        store.transition(next, 1, true, "user-a", "family-a");
        store.edit(2, "user-a", set("done"));
        store.appStopped();

        Job atOther = jobs.last(PushBindingStore.PREFS_JOB_ID);
        assertEquals(2, atOther.snapshot.incarnation);
    }
}
