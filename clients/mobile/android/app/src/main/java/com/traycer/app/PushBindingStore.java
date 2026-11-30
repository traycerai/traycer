package com.traycer.app;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The phone's authority for what authn is told about its push binding, and in
 * which order (traycerai/traycer-internal#10895; see src/push-binding.ts).
 *
 * State lives in one file in noBackupFilesDir, so a restored phone never
 * reuses another installation's id or sequence. The P-256 key is created in
 * the Android Keystore and never leaves it. A bearer kept for a sign-out
 * cleanup is stored encrypted under a Keystore AES-GCM key and used for that
 * one remove alone.
 *
 * Native delivers what must survive the WebView being frozen or the process
 * dying: the journaled sign-out removes, and the active account's switch set
 * when the app is stopped with an edit authn has not acknowledged. Both go
 * through PushBindingJobService, one job id per kind; a request that gets no
 * definitive answer is retried at most eight times, from 30 seconds and
 * doubling. An Android force-stop can still cancel a handed-off send (owner
 * ruling D1). Every method is synchronized on the store; no network call runs
 * under the lock.
 */
final class PushBindingStore {

    static final int REMOVE_JOB_ID = 0x7052_6001;
    static final int PREFS_JOB_ID = 0x7052_6002;

    private static final String TAG = "PushBindingStore";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String BEARER_KEY_ALIAS = "push-binding-bearer";
    private static final int MAX_JOURNALED_REMOVES = 16;
    private static final int MAX_PENDING_REGISTERS = 32;
    private static final int MAX_ATTEMPTS = 8;
    private static final long FIRST_RETRY_DELAY_MS = 30_000;
    /** The web layer's own limit for these calls (PUSH_TOKEN_FETCH_TIMEOUT_MS). */
    private static final int TIMEOUT_MS = 10_000;

    private static PushBindingStore instance;

    static synchronized PushBindingStore get(Context context) {
        if (instance == null) {
            instance = new PushBindingStore(context.getApplicationContext());
        }
        return instance;
    }

    /** A plugin call's refusal, with the message the web layer sees. */
    static final class BindingException extends Exception {

        BindingException(String message) {
            super(message);
        }
    }

    /** authn's answer to a stamped write (the v: 1 body), or null for anything else. */
    static final class Answer {

        final String outcome;
        final String closedReason;
        final long incarnation;
        final long prefRevision;

        private Answer(String outcome, String closedReason, long incarnation, long prefRevision) {
            this.outcome = outcome;
            this.closedReason = closedReason;
            this.incarnation = incarnation;
            this.prefRevision = prefRevision;
        }

        static Answer of(JSONObject object) {
            if (object == null) return null;
            if (object.has("v") && object.optInt("v", 0) != 1) return null;
            String outcome = object.optString("outcome", null);
            if (outcome == null || !object.has("incarnation") || !object.has("prefRevision")) return null;
            String closedReason = object.isNull("closedReason") ? null : object.optString("closedReason", null);
            return new Answer(outcome, closedReason, object.optLong("incarnation"), object.optLong("prefRevision"));
        }
    }

    private enum Verdict {
        DONE,
        RETRY,
        KEEP,
    }

    private static final class PendingRegister {

        final String requestId;
        final long incarnation;
        final String userId;
        final long prefSeq;

        PendingRegister(String requestId, long incarnation, String userId, long prefSeq) {
            this.requestId = requestId;
            this.incarnation = incarnation;
            this.userId = userId;
            this.prefSeq = prefSeq;
        }
    }

    /** One request a job sends: its key, and how it went out. */
    private static final class Outgoing {

        final String key;
        final String url;
        final String bearer;
        final String body;

        Outgoing(String key, String url, String bearer, String body) {
            this.key = key;
            this.url = url;
            this.bearer = bearer;
            this.body = body;
        }
    }

    private final Context context;
    private final AtomicFile file;
    private JSONObject state;
    private String bootId;
    private long lastCommitSeq;
    private final ArrayDeque<PendingRegister> pendingRegisters = new ArrayDeque<>();
    private boolean prefsStoppedThisLaunch;

    private PushBindingStore(Context context) {
        this.context = context;
        this.file = new AtomicFile(new File(context.getNoBackupFilesDir(), "push-binding.json"));
    }

    // ---------------------------------------------------------------- calls

    synchronized String boot(String origin, String platform, String environment) throws BindingException {
        if (origin.length() > 256) throw new BindingException("origin is invalid");
        try {
            URI.create(origin).toURL();
        } catch (IllegalArgumentException | IOException error) {
            throw new BindingException("origin is invalid");
        }
        JSONObject s = state();
        put(s, "origin", origin);
        put(s, "platform", platform);
        put(s, "environment", environment);
        resetAttempts(s);
        save(s);
        publicKey(s.optString("installationId"));
        bootId = UUID.randomUUID().toString();
        lastCommitSeq = 0;
        // Removes journaled by an earlier process go now.
        if (removes(s).length() > 0) schedule(REMOVE_JOB_ID, 0, null);
        return bootId;
    }

    synchronized void stageCleanup(String userId, String familyId, String bearer) throws BindingException {
        JSONObject s = state();
        JSONObject active = s.optJSONObject("active");
        if (active == null || !userId.equals(active.optString("userId")) || !familyId.equals(active.optString("familyId"))) {
            return;
        }
        JSONObject staged = new JSONObject();
        put(staged, "userId", userId);
        put(staged, "familyId", familyId);
        put(staged, "bearer", encrypt(bearer));
        // The provider address this login held, fixed now: a callback before
        // the close may move the current one.
        String token = s.optString("token", null);
        put(staged, "cleanupToken", token == null ? JSONObject.NULL : token);
        put(s, "staged", staged);
        save(s);
    }

    /**
     * The committed credential state, in commit order: {active incarnation or
     * null} when applied, or null when the commit is stale (another process's,
     * or older than one already applied).
     */
    synchronized Long[] transition(String bootId, long commitSeq, boolean present, String userId, String familyId)
        throws BindingException {
        try {
            Long[] result = applyTransition(bootId, commitSeq, present, userId, familyId);
            if (pendingTransition != null && pendingTransition.commitSeq <= lastCommitSeq) pendingTransition = null;
            return result;
        } catch (BindingException error) {
            // Only the newest unrecorded commit is kept: an older retry that
            // fails again never replaces a newer failure.
            if (
                bootId.equals(this.bootId) &&
                commitSeq > lastCommitSeq &&
                (pendingTransition == null || commitSeq > pendingTransition.commitSeq)
            ) {
                pendingTransition = new PendingTransition(bootId, commitSeq, present, userId, familyId);
            }
            throw error;
        }
    }

    /**
     * A committed credential state native could not record (a store or
     * signing failure). Native retries it itself when the app is stopped and
     * resumed, so a sign-out still journals its remove while the WebView is
     * not running; a newer commit supersedes it.
     */
    private static final class PendingTransition {

        final String bootId;
        final long commitSeq;
        final boolean present;
        final String userId;
        final String familyId;

        PendingTransition(String bootId, long commitSeq, boolean present, String userId, String familyId) {
            this.bootId = bootId;
            this.commitSeq = commitSeq;
            this.present = present;
            this.userId = userId;
            this.familyId = familyId;
        }
    }

    private PendingTransition pendingTransition;

    /** Called holding this. */
    private void retryPendingTransition() {
        PendingTransition pending = pendingTransition;
        if (pending == null) return;
        try {
            transition(pending.bootId, pending.commitSeq, pending.present, pending.userId, pending.familyId);
        } catch (BindingException error) {
            Log.w(TAG, "push binding credential change still not recorded", error);
        }
    }

    private Long[] applyTransition(String bootId, long commitSeq, boolean present, String userId, String familyId)
        throws BindingException {
        if (this.bootId == null || !this.bootId.equals(bootId) || commitSeq < lastCommitSeq || commitSeq <= 0) {
            return null;
        }
        JSONObject s = state();
        // The same commit again (the web layer retrying one native already
        // recorded on its own): applied, with the incarnation it left.
        if (commitSeq == lastCommitSeq) {
            JSONObject current = s.optJSONObject("active");
            return new Long[] { current == null ? null : current.optLong("incarnation") };
        }
        JSONObject active = s.optJSONObject("active");
        JSONObject opening = null;
        if (present) {
            if (userId == null || userId.isEmpty() || familyId == null || familyId.isEmpty()) {
                throw new BindingException("a present credential needs userId and familyId");
            }
            if (active != null && userId.equals(active.optString("userId")) && familyId.equals(active.optString("familyId"))) {
                lastCommitSeq = commitSeq;
                return new Long[] { active.optLong("incarnation") };
            }
            opening = new JSONObject();
            put(opening, "incarnation", s.optLong("incarnations") + 1);
            put(opening, "userId", userId);
            put(opening, "familyId", familyId);
        }
        boolean journaled = false;
        if (active != null) {
            close(active, s);
            journaled = true;
        }
        if (opening != null) put(s, "incarnations", opening.optLong("incarnation"));
        put(s, "active", opening == null ? JSONObject.NULL : opening);
        save(s);
        lastCommitSeq = commitSeq;
        if (journaled) schedule(REMOVE_JOB_ID, 0, null);
        return new Long[] { opening == null ? null : opening.optLong("incarnation") };
    }

    synchronized long providerToken(String token) throws BindingException {
        JSONObject s = state();
        if (!token.equals(s.optString("token", null))) {
            put(s, "token", token);
            put(s, "tokenGeneration", s.optLong("tokenGeneration") + 1);
            save(s);
        }
        return s.optLong("tokenGeneration");
    }

    synchronized JSONArray mutedSet(String userId) throws BindingException {
        JSONObject prefs = users(state()).optJSONObject(userId);
        return prefs == null ? null : prefs.optJSONArray("set");
    }

    synchronized void importMutedSet(String userId, JSONArray set) throws BindingException {
        JSONObject s = state();
        if (users(s).has(userId)) return;
        long seq = nextSeq(s);
        put(users(s), userId, prefs(set, seq, false));
        save(s);
    }

    synchronized void edit(long incarnation, String userId, JSONArray set) throws BindingException {
        JSONObject s = state();
        JSONObject active = s.optJSONObject("active");
        if (active == null || active.optLong("incarnation") != incarnation || !userId.equals(active.optString("userId"))) {
            throw new BindingException("the edit is for an incarnation that is no longer active");
        }
        long seq = nextSeq(s);
        put(users(s), active.optString("userId"), prefs(set, seq, true));
        s.remove("prefs");
        put(s, "prefsAttempts", 0);
        save(s);
    }

    synchronized JSONObject stampRegister(long incarnation, long generation) throws BindingException {
        JSONObject s = state();
        JSONObject active = s.optJSONObject("active");
        String token = s.optString("token", null);
        if (
            active == null ||
            active.optLong("incarnation") != incarnation ||
            s.optLong("tokenGeneration") != generation ||
            token == null
        ) {
            return null;
        }
        String userId = active.optString("userId");
        JSONObject prefs = users(s).optJSONObject(userId);
        JSONArray set = prefs == null ? new JSONArray() : prefs.optJSONArray("set");
        long prefSeq = prefs == null ? 0 : prefs.optLong("prefSeq");
        long revision = nextSeq(s);
        JSONObject fields = new JSONObject();
        put(fields, "kind", "register");
        put(fields, "incarnation", incarnation);
        put(fields, "revision", revision);
        put(fields, "userId", userId);
        put(fields, "familyId", active.optString("familyId"));
        put(fields, "token", token);
        put(fields, "platform", s.optString("platform", "android"));
        put(fields, "environment", s.optString("environment", "production"));
        put(fields, "prefRevision", prefSeq);
        put(fields, "mutedSeverities", set);
        String[] signed = sign(fields, s);
        save(s);
        String requestId = UUID.randomUUID().toString();
        pendingRegisters.add(new PendingRegister(requestId, incarnation, userId, prefSeq));
        while (pendingRegisters.size() > MAX_PENDING_REGISTERS) pendingRegisters.removeFirst();
        JSONObject request = new JSONObject();
        put(request, "requestId", requestId);
        put(request, "token", token);
        put(request, "mutedSeverities", set);
        put(request, "binding", envelope(signed[0], signed[1], s, true));
        return request;
    }

    /**
     * authn's answer to a register this store stamped (the web layer sends only
     * registers; native sends every remove and preference write itself).
     * {reopen, incarnation}: whether the active login opened a fresh
     * incarnation, and the active one.
     */
    synchronized Object[] ack(String requestId, int status, Answer answer) throws BindingException {
        PendingRegister pending = null;
        for (Iterator<PendingRegister> it = pendingRegisters.iterator(); it.hasNext();) {
            PendingRegister candidate = it.next();
            if (candidate.requestId.equals(requestId)) {
                pending = candidate;
                it.remove();
                break;
            }
        }
        boolean reopen = pending != null && ackRegister(pending, status, answer);
        JSONObject active = state().optJSONObject("active");
        return new Object[] { reopen, active == null ? null : active.optLong("incarnation") };
    }

    // ------------------------------------------------------------ lifecycle

    /** The app was stopped: hand what must still reach authn to the job scheduler. */
    synchronized void appStopped() {
        retryPendingTransition();
        try {
            JSONObject s = state();
            if (removes(s).length() > 0) schedule(REMOVE_JOB_ID, 0, null);
            JSONObject[] due = prefsDue(s);
            if (due != null) schedule(PREFS_JOB_ID, 0, prefsSnapshot(due[0], due[1]));
        } catch (BindingException error) {
            Log.w(TAG, "push binding state unavailable at stop", error);
        }
    }

    /** The app is in the foreground again: a fresh stay away earns fresh attempts. */
    synchronized void appResumed() {
        retryPendingTransition();
        try {
            JSONObject s = state();
            resetAttempts(s);
            save(s);
        } catch (BindingException error) {
            Log.w(TAG, "push binding state unavailable at resume", error);
        }
    }

    // ----------------------------------------------------------------- jobs

    /**
     * Sends what job `jobId` covers, off the lock, and settles each answer.
     * True when a retry is wanted and `generation` is still the kind's newest
     * schedule (the caller schedules it once the job finished). A worker that a
     * newer schedule replaced, or that the OS stopped, never replaces that
     * newer job: its generation is no longer current.
     */
    boolean runJob(int jobId, long generation, PersistableBundle snapshot, AtomicBoolean stop) {
        List<Outgoing> outgoing = new ArrayList<>();
        synchronized (this) {
            try {
                // A newer schedule of this kind covers what this job was for.
                if (jobGeneration(state(), jobId) != generation) return false;
                collect(jobId, snapshot, outgoing);
            } catch (BindingException error) {
                Log.w(TAG, "push binding job could not read its state", error);
                return false;
            }
        }
        boolean retry = false;
        for (Outgoing request : outgoing) {
            // Stopped by the OS: no new request starts (the OS runs the job
            // again, or a newer one covers it).
            if (stop.get()) return false;
            JSONObject[] body = new JSONObject[1];
            int status = perform(request, body);
            synchronized (this) {
                try {
                    if (settle(request.key, status, Answer.of(body[0]), request.bearer != null) == Verdict.RETRY) {
                        retry = true;
                    }
                } catch (BindingException error) {
                    Log.w(TAG, "push binding answer not recorded", error);
                }
            }
        }
        synchronized (this) {
            try {
                return retry && jobGeneration(state(), jobId) == generation;
            } catch (BindingException error) {
                return false;
            }
        }
    }

    /**
     * Schedules job `jobId` again after its backoff, unless its attempts are
     * spent or a newer schedule of the kind superseded `generation`.
     */
    synchronized void scheduleRetry(int jobId, long generation, PersistableBundle snapshot) {
        try {
            JSONObject s = state();
            if (jobGeneration(s, jobId) != generation) return;
            if (jobId == PREFS_JOB_ID && !snapshotDue(s, snapshot)) return;
            int attempt;
            if (jobId == REMOVE_JOB_ID) {
                JSONArray removes = removes(s);
                attempt = Integer.MAX_VALUE;
                for (int i = 0; i < removes.length(); i++) {
                    attempt = Math.min(attempt, removes.optJSONObject(i).optInt("attempts"));
                }
                if (attempt >= MAX_ATTEMPTS) return;
                for (int i = 0; i < removes.length(); i++) {
                    JSONObject remove = removes.optJSONObject(i);
                    put(remove, "attempts", remove.optInt("attempts") + 1);
                }
            } else {
                attempt = s.optInt("prefsAttempts");
                if (attempt >= MAX_ATTEMPTS || prefsDue(s) == null) return;
                put(s, "prefsAttempts", attempt + 1);
            }
            save(s);
            schedule(jobId, FIRST_RETRY_DELAY_MS << attempt, jobId == PREFS_JOB_ID ? snapshot : null);
        } catch (BindingException error) {
            Log.w(TAG, "push binding retry not scheduled", error);
        }
    }

    /** The exact edit a preference job is for: the incarnation and the edit's prefSeq. */
    private static PersistableBundle prefsSnapshot(JSONObject active, JSONObject prefs) {
        PersistableBundle snapshot = new PersistableBundle();
        snapshot.putLong("incarnation", active.optLong("incarnation"));
        snapshot.putLong("prefSeq", prefs.optLong("prefSeq"));
        return snapshot;
    }

    /**
     * True while the edit `snapshot` names is still the active account's
     * unacknowledged one. A later edit gets its own edge; a job never sends an
     * edit made after the edge that scheduled it.
     */
    private boolean snapshotDue(JSONObject s, PersistableBundle snapshot) {
        JSONObject[] due = prefsDue(s);
        return (
            due != null &&
            snapshot != null &&
            due[0].optLong("incarnation") == snapshot.getLong("incarnation", -1) &&
            due[1].optLong("prefSeq") == snapshot.getLong("prefSeq", -1)
        );
    }

    private void collect(int jobId, PersistableBundle snapshot, List<Outgoing> outgoing) throws BindingException {
        JSONObject s = state();
        String origin = s.optString("origin", null);
        if (origin == null) return;
        if (jobId == REMOVE_JOB_ID) {
            JSONArray removes = removes(s);
            for (int i = 0; i < removes.length(); i++) {
                JSONObject remove = removes.optJSONObject(i);
                String bearer = null;
                if (remove.has("bearer")) {
                    try {
                        bearer = decrypt(remove.optString("bearer"));
                    } catch (BindingException error) {
                        remove.remove("bearer");
                        save(s);
                    }
                }
                JSONObject body = new JSONObject();
                put(body, "token", remove.isNull("cleanupToken") ? "" : remove.optString("cleanupToken"));
                put(body, "binding", envelope(remove.optString("stamp"), remove.optString("signature"), s, true));
                outgoing.add(
                    new Outgoing(
                        "remove:" + remove.optString("requestId"),
                        url(origin, "api/v3/user/push-tokens/remove"),
                        bearer,
                        body.toString()
                    )
                );
            }
            return;
        }
        if (!snapshotDue(s, snapshot)) return;
        JSONObject[] due = prefsDue(s);
        JSONObject cached = prefsStamp(due[0], due[1], s);
        JSONObject body = new JSONObject();
        put(body, "binding", envelope(cached.optString("stamp"), cached.optString("signature"), s, false));
        outgoing.add(
            new Outgoing(
                "prefs:" + cached.optLong("incarnation") + ":" + cached.optLong("prefSeq"),
                url(origin, "api/v3/user/push-tokens/preferences"),
                null,
                body.toString()
            )
        );
    }

    /** Whether `generation` is still the newest schedule of job `jobId`'s kind. */
    synchronized boolean isCurrentJob(int jobId, long generation) {
        try {
            return jobGeneration(state(), jobId) == generation;
        } catch (BindingException error) {
            return false;
        }
    }

    private static String jobKind(int jobId) {
        return jobId == REMOVE_JOB_ID ? "remove" : "prefs";
    }

    private static long jobGeneration(JSONObject s, int jobId) {
        JSONObject generations = s.optJSONObject("jobGenerations");
        return generations == null ? 0 : generations.optLong(jobKind(jobId));
    }

    /**
     * Schedules job `jobId` under a new generation of its kind, carrying the
     * edit `snapshot` a preference job is for. Called holding this.
     */
    private void schedule(int jobId, long delayMs, PersistableBundle snapshot) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        long generation;
        try {
            JSONObject s = state();
            JSONObject generations = s.optJSONObject("jobGenerations");
            if (generations == null) {
                generations = new JSONObject();
                put(s, "jobGenerations", generations);
            }
            generation = generations.optLong(jobKind(jobId)) + 1;
            put(generations, jobKind(jobId), generation);
            save(s);
        } catch (BindingException error) {
            Log.w(TAG, "push binding job not scheduled", error);
            return;
        }
        PersistableBundle extras = snapshot == null ? new PersistableBundle() : new PersistableBundle(snapshot);
        extras.putLong(PushBindingJobService.GENERATION, generation);
        ComponentName service = new ComponentName(context, PushBindingJobService.class);
        try {
            if (delayMs == 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                JobInfo expedited = new JobInfo.Builder(jobId, service)
                    .setExpedited(true)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setExtras(extras)
                    .build();
                if (scheduler.schedule(expedited) == JobScheduler.RESULT_SUCCESS) return;
            }
            JobInfo.Builder regular = new JobInfo.Builder(jobId, service)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setExtras(extras);
            if (delayMs > 0) regular.setMinimumLatency(delayMs);
            if (scheduler.schedule(regular.build()) != JobScheduler.RESULT_SUCCESS) {
                Log.w(TAG, "push binding job refused");
            }
        } catch (RuntimeException error) {
            // A refused schedule: the next stop, boot or answer asks again.
            Log.w(TAG, "push binding job not scheduled", error);
        }
    }

    /** The response status (0 when no answer came); body[0] the parsed 2xx body. */
    private static int perform(Outgoing request, JSONObject[] body) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(request.url).openConnection();
            // Redirects are answers, not detours, as for the web layer's redirect: "manual".
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("POST");
            if (request.bearer != null) connection.setRequestProperty("Authorization", "Bearer " + request.bearer);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] bytes = request.body.getBytes(StandardCharsets.UTF_8);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(bytes);
            }
            int status = connection.getResponseCode();
            if (status >= 200 && status < 300) {
                try (InputStream in = connection.getInputStream()) {
                    body[0] = new JSONObject(readAll(in));
                } catch (IOException | JSONException error) {
                    body[0] = null;
                }
            }
            return status;
        } catch (IOException | RuntimeException error) {
            return 0;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
            if (out.size() > 65_536) throw new IOException("answer too large");
        }
        return out.toString("UTF-8");
    }

    private static String url(String origin, String path) {
        return origin.endsWith("/") ? origin + path : origin + "/" + path;
    }

    // -------------------------------------------------------------- answers

    private boolean ackRegister(PendingRegister pending, int status, Answer answer) throws BindingException {
        if (status < 200 || status >= 300 || answer == null) return false;
        JSONObject s = state();
        if ("applied".equals(answer.outcome) || "replay".equals(answer.outcome)) {
            JSONObject prefs = users(s).optJSONObject(pending.userId);
            if (
                answer.incarnation == pending.incarnation &&
                answer.prefRevision >= pending.prefSeq &&
                prefs != null &&
                prefs.optLong("prefSeq") == pending.prefSeq &&
                prefs.optBoolean("dirty")
            ) {
                put(prefs, "dirty", false);
                s.remove("prefs");
                save(s);
            }
            return false;
        }
        if ("closed".equals(answer.outcome) && "legacy".equals(answer.closedReason)) {
            // A downgraded build's unstamped remove closed this login's
            // binding; the same login opens a fresh incarnation.
            JSONObject active = s.optJSONObject("active");
            if (
                active != null &&
                active.optLong("incarnation") == pending.incarnation &&
                pending.userId.equals(active.optString("userId"))
            ) {
                long next = s.optLong("incarnations") + 1;
                put(s, "incarnations", next);
                put(active, "incarnation", next);
                s.remove("prefs");
                save(s);
                return true;
            }
        }
        return false;
    }

    /** What one answer to `key` settles. Called holding this. */
    private Verdict settle(String key, int status, Answer answer, boolean sentWithBearer) throws BindingException {
        JSONObject s = state();
        boolean transientFailure = status == 0 || status == 408 || status == 429 || status >= 500;
        if (key.startsWith("remove:")) {
            String requestId = key.substring("remove:".length());
            JSONArray removes = removes(s);
            int index = -1;
            for (int i = 0; i < removes.length(); i++) {
                if (requestId.equals(removes.optJSONObject(i).optString("requestId"))) index = i;
            }
            if (index < 0) return Verdict.DONE;
            JSONObject remove = removes.optJSONObject(index);
            boolean hasBearer = remove.has("bearer");
            Verdict verdict;
            if (transientFailure) {
                verdict = Verdict.RETRY;
            } else if (status == 401 || status == 403) {
                if (sentWithBearer) {
                    // The kept bearer no longer verifies: the signature alone goes on.
                    remove.remove("bearer");
                    verdict = Verdict.RETRY;
                } else {
                    verdict = hasBearer ? Verdict.KEEP : Verdict.DONE;
                }
            } else if (status >= 200 && status < 300) {
                String outcome = answer == null ? null : answer.outcome;
                if ("not-yet".equals(outcome)) {
                    verdict = Verdict.RETRY;
                } else if ("not-enrolled".equals(outcome)) {
                    // Never enrolled: only an authenticated copy can clean up,
                    // and without a bearer the row lingers (owner ruling D6).
                    if (!hasBearer) {
                        verdict = Verdict.DONE;
                    } else if (sentWithBearer) {
                        verdict = Verdict.RETRY;
                    } else {
                        verdict = Verdict.KEEP;
                    }
                } else {
                    verdict = Verdict.DONE;
                }
            } else {
                verdict = Verdict.DONE;
            }
            // The binding may be closed, but only an authenticated answer
            // settles the legacy cleanup the kept bearer is for.
            if (verdict == Verdict.DONE && hasBearer && !sentWithBearer) verdict = Verdict.KEEP;
            if (verdict == Verdict.DONE) removes.remove(index);
            save(s);
            return verdict;
        }
        String[] parts = key.split(":");
        if (parts.length != 3) return Verdict.DONE;
        long incarnation;
        long prefSeq;
        try {
            incarnation = Long.parseLong(parts[1]);
            prefSeq = Long.parseLong(parts[2]);
        } catch (NumberFormatException error) {
            return Verdict.DONE;
        }
        if (transientFailure) return Verdict.RETRY;
        if (status == 404) {
            // An authn without the preference route: the edit stays dirty for
            // the next register.
            prefsStoppedThisLaunch = true;
            return Verdict.DONE;
        }
        if (status < 200 || status >= 300 || answer == null) return Verdict.DONE;
        if ("applied".equals(answer.outcome) || "replay".equals(answer.outcome)) {
            JSONObject active = s.optJSONObject("active");
            if (active != null && active.optLong("incarnation") == incarnation) {
                JSONObject prefs = users(s).optJSONObject(active.optString("userId"));
                if (prefs != null && prefs.optLong("prefSeq") == prefSeq) {
                    put(prefs, "dirty", false);
                    s.remove("prefs");
                    save(s);
                }
            }
            return Verdict.DONE;
        }
        if ("not-yet".equals(answer.outcome) || "not-enrolled".equals(answer.outcome)) return Verdict.RETRY;
        return Verdict.DONE;
    }

    // --------------------------------------------------------------- stamps

    /**
     * Closes `active`: journals its signed remove, with the staged bearer when
     * it belongs to this login, in the same state write as the close.
     */
    private void close(JSONObject active, JSONObject s) throws BindingException {
        JSONObject staged = s.optJSONObject("staged");
        if (
            staged != null &&
            !(active.optString("userId").equals(staged.optString("userId")) &&
                active.optString("familyId").equals(staged.optString("familyId")))
        ) {
            staged = null;
        }
        String token = s.optString("token", null);
        if (staged != null && staged.has("cleanupToken") && !staged.isNull("cleanupToken")) {
            token = staged.optString("cleanupToken");
        }
        long revision = nextSeq(s);
        JSONObject fields = new JSONObject();
        put(fields, "kind", "remove");
        put(fields, "incarnation", active.optLong("incarnation"));
        put(fields, "revision", revision);
        put(fields, "userId", active.optString("userId"));
        put(fields, "familyId", active.optString("familyId"));
        put(fields, "cleanupToken", token == null ? JSONObject.NULL : token);
        String[] signed = sign(fields, s);
        JSONObject remove = new JSONObject();
        put(remove, "requestId", UUID.randomUUID().toString());
        put(remove, "incarnation", active.optLong("incarnation"));
        put(remove, "revision", revision);
        put(remove, "cleanupToken", token == null ? JSONObject.NULL : token);
        put(remove, "stamp", signed[0]);
        put(remove, "signature", signed[1]);
        put(remove, "attempts", 0);
        if (staged != null && staged.has("bearer")) put(remove, "bearer", staged.optString("bearer"));
        s.remove("staged");
        JSONArray removes = removes(s);
        removes.put(remove);
        while (removes.length() > MAX_JOURNALED_REMOVES) removes.remove(0);
        s.remove("prefs");
    }

    private JSONObject prefsStamp(JSONObject active, JSONObject prefs, JSONObject s) throws BindingException {
        JSONObject cached = s.optJSONObject("prefs");
        long incarnation = active.optLong("incarnation");
        long prefSeq = prefs.optLong("prefSeq");
        if (cached != null && cached.optLong("incarnation") == incarnation && cached.optLong("prefSeq") == prefSeq) {
            return cached;
        }
        JSONObject fields = new JSONObject();
        put(fields, "kind", "preferences");
        put(fields, "incarnation", incarnation);
        put(fields, "prefRevision", prefSeq);
        put(fields, "mutedSeverities", prefs.optJSONArray("set"));
        String[] signed = sign(fields, s);
        cached = new JSONObject();
        put(cached, "incarnation", incarnation);
        put(cached, "prefSeq", prefSeq);
        put(cached, "stamp", signed[0]);
        put(cached, "signature", signed[1]);
        put(s, "prefs", cached);
        save(s);
        return cached;
    }

    /** {stamp, signature}, both base64url. */
    private String[] sign(JSONObject fields, JSONObject s) throws BindingException {
        String origin = s.optString("origin", null);
        if (origin == null) throw new BindingException("the push binding is not booted");
        put(fields, "v", 1);
        put(fields, "origin", origin);
        put(fields, "installationId", s.optString("installationId"));
        byte[] bytes = fields.toString().getBytes(StandardCharsets.UTF_8);
        try {
            KeyStore keyStore = keyStore();
            PrivateKey key = (PrivateKey) keyStore.getKey(signingAlias(s.optString("installationId")), null);
            if (key == null) throw new BindingException("the installation key is missing");
            Signature signature = Signature.getInstance("SHA256withECDSA");
            signature.initSign(key);
            signature.update(bytes);
            return new String[] { base64url(bytes), base64url(signature.sign()) };
        } catch (GeneralSecurityException | IOException error) {
            throw new BindingException("signing the stamp failed");
        }
    }

    private JSONObject envelope(String stamp, String signature, JSONObject s, boolean withKey) throws BindingException {
        JSONObject envelope = new JSONObject();
        put(envelope, "stamp", stamp);
        put(envelope, "signature", signature);
        put(envelope, "publicKey", withKey ? publicKey(s.optString("installationId")) : JSONObject.NULL);
        return envelope;
    }

    private static String base64url(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    // ------------------------------------------------------------------ key

    private static String signingAlias(String installationId) {
        return "push-binding-key-" + installationId;
    }

    private static KeyStore keyStore() throws GeneralSecurityException, IOException {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        return keyStore;
    }

    /** The installation's SPKI, standard base64 with no line wraps; creates the key on first use. */
    private String publicKey(String installationId) throws BindingException {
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
            if (certificate == null) throw new BindingException("the installation key is missing");
            return Base64.encodeToString(certificate.getPublicKey().getEncoded(), Base64.NO_WRAP);
        } catch (GeneralSecurityException | IOException error) {
            throw new BindingException("creating the installation key failed");
        }
    }

    private SecretKey bearerKey() throws GeneralSecurityException, IOException {
        KeyStore keyStore = keyStore();
        if (keyStore.containsAlias(BEARER_KEY_ALIAS)) {
            return (SecretKey) keyStore.getKey(BEARER_KEY_ALIAS, null);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(
            new KeyGenParameterSpec.Builder(BEARER_KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generator.generateKey();
    }

    private String encrypt(String value) throws BindingException {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, bearerKey());
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            return (
                Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)
            );
        } catch (GeneralSecurityException | IOException error) {
            throw new BindingException("keeping the cleanup bearer failed");
        }
    }

    private String decrypt(String value) throws BindingException {
        int colon = value.indexOf(':');
        if (colon < 0) throw new BindingException("the cleanup bearer is unreadable");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(value.substring(0, colon), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, bearerKey(), new GCMParameterSpec(128, iv));
            byte[] opened = cipher.doFinal(Base64.decode(value.substring(colon + 1), Base64.NO_WRAP));
            return new String(opened, StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IOException | IllegalArgumentException error) {
            throw new BindingException("the cleanup bearer is unreadable");
        }
    }

    // ---------------------------------------------------------------- state

    private JSONObject[] prefsDue(JSONObject s) {
        if (prefsStoppedThisLaunch) return null;
        JSONObject active = s.optJSONObject("active");
        if (active == null) return null;
        JSONObject prefs = users(s).optJSONObject(active.optString("userId"));
        if (prefs == null || !prefs.optBoolean("dirty")) return null;
        return new JSONObject[] { active, prefs };
    }

    private static JSONObject prefs(JSONArray set, long prefSeq, boolean dirty) {
        JSONObject prefs = new JSONObject();
        put(prefs, "set", set);
        put(prefs, "prefSeq", prefSeq);
        put(prefs, "dirty", dirty);
        return prefs;
    }

    private static long nextSeq(JSONObject s) {
        long seq = s.optLong("seq") + 1;
        put(s, "seq", seq);
        return seq;
    }

    private static void resetAttempts(JSONObject s) {
        put(s, "prefsAttempts", 0);
        JSONArray removes = removes(s);
        for (int i = 0; i < removes.length(); i++) put(removes.optJSONObject(i), "attempts", 0);
    }

    private static JSONObject users(JSONObject s) {
        JSONObject users = s.optJSONObject("users");
        if (users == null) {
            users = new JSONObject();
            put(s, "users", users);
        }
        return users;
    }

    private static JSONArray removes(JSONObject s) {
        JSONArray removes = s.optJSONArray("removes");
        if (removes == null) {
            removes = new JSONArray();
            put(s, "removes", removes);
        }
        return removes;
    }

    private static void put(JSONObject object, String key, Object value) {
        try {
            object.put(key, value);
        } catch (JSONException error) {
            throw new IllegalArgumentException(error);
        }
    }

    private JSONObject state() throws BindingException {
        if (state != null) return state;
        try {
            state = new JSONObject(new String(file.readFully(), StandardCharsets.UTF_8));
            if (!state.has("installationId")) throw new JSONException("no installation");
            return state;
        } catch (IOException | JSONException error) {
            // No state, or unreadable state: a new installation with its own id and key.
            JSONObject fresh = new JSONObject();
            put(fresh, "installationId", UUID.randomUUID().toString());
            save(fresh);
            return fresh;
        }
    }

    private void save(JSONObject s) throws BindingException {
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(s.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(out);
            state = s;
        } catch (IOException error) {
            if (out != null) file.failWrite(out);
            throw new BindingException("saving the push binding failed");
        }
    }
}
