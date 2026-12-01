package com.traycer.app;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Iterator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.logging.Level;
import java.util.logging.Logger;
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
 * one remove alone (PushBindingAndroid holds the file, key and job code).
 *
 * Every change is made on a detached copy of the committed state, which
 * replaces the committed state only once it is saved: a failed save leaves
 * the store exactly as the file is, so a retry redoes the whole change.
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

    private static final Logger LOG = Logger.getLogger("PushBindingStore");
    private static final int MAX_PENDING_REGISTERS = 32;
    private static final int MAX_ATTEMPTS = 8;
    /** The attempt count once the retries are spent: no job sends it until a lifecycle reset. */
    private static final int SPENT = MAX_ATTEMPTS + 1;
    /**
     * authn's 2xx outcomes that settle a remove for good (BindingOutcome in
     * push-binding-registry.ts, traycerai/traycer-internal#10895). "not-yet"
     * and "not-enrolled" are decided on their own; "forbidden" and "conflict"
     * are answered 403 and 409 (push-binding-answer.ts).
     */
    private static final List<String> DEFINITIVE_REMOVE_OUTCOMES = Arrays.asList(
        "applied",
        "replay",
        "superseded",
        "closed"
    );
    /** The web layer's own limit for these calls (PUSH_TOKEN_FETCH_TIMEOUT_MS). */
    private static final int TIMEOUT_MS = 10_000;

    private static PushBindingStore instance;

    static synchronized PushBindingStore get(Context context) {
        if (instance == null) {
            Context app = context.getApplicationContext();
            instance = new PushBindingStore(
                new PushBindingAndroid.FileDisk(new File(app.getNoBackupFilesDir(), "push-binding.json")),
                new PushBindingAndroid.KeystoreKeys(),
                new PushBindingAndroid.SchedulerJobs(app),
                PushBindingStore::perform
            );
        }
        return instance;
    }

    /** The state file: read whole, written whole and atomically. */
    interface Disk {
        /** The file's bytes, or null when there is no file. */
        byte[] read() throws IOException;

        /** Returns only once the bytes are durably the file's content. */
        void write(byte[] bytes) throws IOException;
    }

    /** The installation key and the cleanup bearer's sealing key. */
    interface Keys {
        /** The installation's SPKI, standard base64 with no line wraps; creates the key on first use. */
        String publicKey(String installationId) throws BindingException;

        /** An ECDSA P-256 SHA-256 signature (DER) over `bytes`. */
        byte[] sign(String installationId, byte[] bytes) throws BindingException;

        String seal(String value) throws BindingException;

        /**
         * The sealed value; UnusableSecretException when it can never be
         * opened, any other BindingException when it may open later.
         */
        String open(String sealed) throws BindingException;
    }

    /** Hands a job to the OS scheduler: false when it refused it (logged, never thrown). */
    interface Jobs {
        boolean schedule(int jobId, Snapshot snapshot, long generation);
    }

    /** Posts one request; the response status (0 when no answer came), answer[0] the parsed 2xx body. */
    interface Transport {
        int post(String url, String bearer, String body, JSONObject[] answer);
    }

    /** The exact edit a preference job is for: the incarnation and the edit's prefSeq. */
    static final class Snapshot {

        final long incarnation;
        final long prefSeq;

        Snapshot(long incarnation, long prefSeq) {
            this.incarnation = incarnation;
            this.prefSeq = prefSeq;
        }
    }

    /** A plugin call's refusal, with the message the web layer sees. */
    static class BindingException extends Exception {

        BindingException(String message) {
            super(message);
        }
    }

    /** A kept secret that can never be opened (its key is gone, or it is corrupt). */
    static final class UnusableSecretException extends BindingException {

        UnusableSecretException(String message) {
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
        final String origin;
        final long incarnation;
        final String userId;
        final long prefSeq;

        PendingRegister(String requestId, String origin, long incarnation, String userId, long prefSeq) {
            this.requestId = requestId;
            this.origin = origin;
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

    private final Disk disk;
    private final Keys keys;
    private final Jobs jobs;
    private final Transport transport;
    /** The state as last saved, or null before the first read. */
    private String committed;
    private String bootId;
    private long lastCommitSeq;
    private final ArrayDeque<PendingRegister> pendingRegisters = new ArrayDeque<>();
    /** The authn that answered 404 on the preference route this launch. */
    private String prefsStoppedOrigin;
    /** True from the app's stop until it resumes. */
    private boolean away;
    /**
     * Whether this boot's first credential commit (the startup read) has
     * applied. Until it has, the persisted login may already be signed out,
     * so no new preference work is started for it.
     */
    private boolean startupConfirmed;
    /** The unacknowledged edit found at boot, which the startup commit may confirm. */
    private Snapshot startupEdit;

    PushBindingStore(Disk disk, Keys keys, Jobs jobs, Transport transport) {
        this.disk = disk;
        this.keys = keys;
        this.jobs = jobs;
        this.transport = transport;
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
        keys.publicKey(s.optString("installationId"));
        bootId = UUID.randomUUID().toString();
        lastCommitSeq = 0;
        // A new boot starts its commits from the credential store again, so a
        // failure an earlier boot left is superseded by them.
        pendingTransition = null;
        // Removes journaled by an earlier process go now. An unacknowledged
        // edit waits for the startup transition to confirm its login.
        startupConfirmed = false;
        JSONObject[] due = prefsDue(s);
        startupEdit = due == null ? null : prefsSnapshot(due[0], due[1]);
        if (removes(s).length() > 0) schedule(REMOVE_JOB_ID, null);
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
        put(staged, "bearer", keys.seal(bearer));
        // The authn this bearer is presented to: it goes only on a remove for
        // that issuer.
        put(staged, "origin", s.optString("origin"));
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
        Long[] result;
        boolean blocked = pendingTransition != null;
        try {
            result = applyTransition(bootId, commitSeq, present, userId, familyId);
            if (pendingTransition != null && pendingTransition.commitSeq <= lastCommitSeq) pendingTransition = null;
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
        if (result != null) afterTransition(blocked && pendingTransition == null);
        return result;
    }

    /**
     * After an applied credential commit. The first one of a boot is the
     * startup read: it confirms the login that an edit saved before this
     * launch was for, and that exact edit goes on the preference route (it
     * mints no row) without waiting for a register. A later commit (a token
     * refresh, say) starts nothing in the foreground, where the web layer's
     * debounced register carries the set. While away, the stop edge already
     * ran: an edit that a now-recorded change held back gets its own job.
     * `unblocked`: this commit recorded the change that was pending.
     */
    private void afterTransition(boolean unblocked) {
        boolean startup = !startupConfirmed;
        Snapshot edit = startupEdit;
        startupConfirmed = true;
        startupEdit = null;
        try {
            JSONObject[] due = prefsDue(state());
            if (due == null) return;
            Snapshot snapshot = prefsSnapshot(due[0], due[1]);
            boolean startupEditDue =
                startup && edit != null && edit.incarnation == snapshot.incarnation && edit.prefSeq == snapshot.prefSeq;
            if (startupEditDue || (away && unblocked)) schedule(PREFS_JOB_ID, snapshot);
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding edit not handed off", error);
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
            LOG.log(Level.WARNING, "push binding credential change still not recorded", error);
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
            // The same login at the same endpoint keeps its incarnation. At
            // another endpoint it is a new binding: the old incarnation closes
            // at its own issuer and a fresh one opens here.
            if (
                atEndpoint(s, active) &&
                userId.equals(active.optString("userId")) &&
                familyId.equals(active.optString("familyId"))
            ) {
                lastCommitSeq = commitSeq;
                return new Long[] { active.optLong("incarnation") };
            }
            opening = new JSONObject();
            put(opening, "incarnation", s.optLong("incarnations") + 1);
            put(opening, "userId", userId);
            put(opening, "familyId", familyId);
            // The endpoint is part of the binding: every register, preference
            // write and remove of this incarnation is for it. For a login kept
            // from before native existed, that is the authn the shell is
            // configured for, which the shell itself already presents the
            // credential to (credentials carry no issuer).
            put(opening, "origin", s.optString("origin"));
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
        if (journaled) schedule(REMOVE_JOB_ID, null);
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
        // Saved after the stop edge: the edge already ran, so this edit gets
        // its own job.
        JSONObject[] due = newPrefsDue(s);
        if (away && due != null) schedule(PREFS_JOB_ID, prefsSnapshot(due[0], due[1]));
    }

    synchronized JSONObject stampRegister(long incarnation, long generation) throws BindingException {
        JSONObject s = state();
        JSONObject active = s.optJSONObject("active");
        String token = s.optString("token", null);
        if (
            pendingTransition != null ||
            !atEndpoint(s, active) ||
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
        put(active, "mayHaveRegistered", true);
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
        pendingRegisters.add(new PendingRegister(requestId, active.optString("origin"), incarnation, userId, prefSeq));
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
        away = true;
        retryPendingTransition();
        try {
            JSONObject s = state();
            if (removes(s).length() > 0) schedule(REMOVE_JOB_ID, null);
            JSONObject[] due = newPrefsDue(s);
            if (due != null) schedule(PREFS_JOB_ID, prefsSnapshot(due[0], due[1]));
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding state unavailable at stop", error);
        }
    }

    /** The app is in the foreground again: a fresh stay away earns fresh attempts. */
    synchronized void appResumed() {
        away = false;
        retryPendingTransition();
        try {
            JSONObject s = state();
            resetAttempts(s);
            save(s);
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding state unavailable at resume", error);
        }
    }

    // ----------------------------------------------------------------- jobs

    /**
     * Sends what job `jobId` covers, off the lock, and settles each answer.
     * True when a retry is wanted and `generation` is still the kind's newest
     * schedule (recordRetry then decides whether the OS runs the job again).
     * A worker that a newer schedule replaced, or that the OS stopped, wants
     * none.
     */
    boolean runJob(int jobId, long generation, Snapshot snapshot, AtomicBoolean stop) {
        List<Outgoing> outgoing = new ArrayList<>();
        synchronized (this) {
            try {
                // A newer schedule of this kind covers what this job was for.
                if (jobGeneration(state(), jobId) != generation) return false;
            } catch (BindingException error) {
                // Unreadable now says nothing of what is left to send.
                LOG.log(Level.WARNING, "push binding job could not read its state", error);
                return true;
            }
        }
        boolean retry;
        synchronized (this) {
            try {
                // A request that could not be prepared now (a key or store
                // failure) is retried after the backoff.
                retry = collect(jobId, snapshot, outgoing);
            } catch (BindingException error) {
                LOG.log(Level.WARNING, "push binding job could not prepare its requests", error);
                retry = true;
            }
        }
        for (Outgoing request : outgoing) {
            // Stopped by the OS: no new request starts (the OS runs the job
            // again, or a newer one covers it).
            if (stop.get()) return false;
            // A credential change that failed to record, or a newer edit,
            // since the edit was prepared: it is no longer this job's to send.
            if (request.key.startsWith("prefs:") && !stillDue(snapshot)) continue;
            JSONObject[] body = new JSONObject[1];
            int status = transport.post(request.url, request.bearer, request.body, body);
            synchronized (this) {
                try {
                    if (settle(request.key, status, Answer.of(body[0]), request.bearer != null) == Verdict.RETRY) {
                        retry = true;
                    }
                } catch (BindingException error) {
                    // Not recorded: the committed state still holds the
                    // request, and it goes again after the backoff.
                    LOG.log(Level.WARNING, "push binding answer not recorded", error);
                    retry = true;
                }
            }
        }
        synchronized (this) {
            try {
                return retry && jobGeneration(state(), jobId) == generation;
            } catch (BindingException error) {
                return retry;
            }
        }
    }

    /** Whether the edit `snapshot` names is still due, read under the lock. */
    private synchronized boolean stillDue(Snapshot snapshot) {
        try {
            return snapshotDue(state(), snapshot);
        } catch (BindingException error) {
            return false;
        }
    }

    /**
     * Spends one attempt on what job `jobId` still has to deliver. True when
     * the OS should run this same job again after its own backoff (exponential
     * from 30 s, JobInfo's default): its generation and snapshot stay, and the
     * OS holds it through the process's death. False when none is wanted (the
     * attempts are spent, or a newer schedule of the kind superseded
     * `generation`). A state that cannot be read or saved now is no reason to
     * drop the work: the OS runs the job again.
     */
    synchronized boolean recordRetry(int jobId, long generation, Snapshot snapshot) {
        try {
            JSONObject s = state();
            if (jobGeneration(s, jobId) != generation) return false;
            boolean again;
            if (jobId == REMOVE_JOB_ID) {
                // Each remove has its own budget: one that spent it is marked
                // spent and left out of later retries until a lifecycle reset.
                again = false;
                JSONArray removes = removes(s);
                for (int i = 0; i < removes.length(); i++) {
                    JSONObject remove = removes.optJSONObject(i);
                    int used = remove.optInt("attempts");
                    if (used < MAX_ATTEMPTS) {
                        again = true;
                        put(remove, "attempts", used + 1);
                    } else {
                        put(remove, "attempts", SPENT);
                    }
                }
            } else {
                if (!snapshotDue(s, snapshot)) return false;
                int used = s.optInt("prefsAttempts");
                again = used < MAX_ATTEMPTS;
                put(s, "prefsAttempts", again ? used + 1 : SPENT);
            }
            save(s);
            return again;
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding retry not recorded", error);
            return true;
        }
    }

    private static Snapshot prefsSnapshot(JSONObject active, JSONObject prefs) {
        return new Snapshot(active.optLong("incarnation"), prefs.optLong("prefSeq"));
    }

    /**
     * True while the edit `snapshot` names is still the active account's
     * unacknowledged one. A later edit gets its own job; a job never sends an
     * edit made after the moment that scheduled it.
     */
    private boolean snapshotDue(JSONObject s, Snapshot snapshot) {
        JSONObject[] due = prefsDue(s);
        return (
            due != null &&
            snapshot != null &&
            due[0].optLong("incarnation") == snapshot.incarnation &&
            due[1].optLong("prefSeq") == snapshot.prefSeq
        );
    }

    /**
     * The requests job `jobId` sends now; true when one was held back to be
     * retried (its kept bearer could not be opened yet).
     */
    private boolean collect(int jobId, Snapshot snapshot, List<Outgoing> outgoing) throws BindingException {
        JSONObject s = state();
        String origin = s.optString("origin", null);
        if (origin == null) return false;
        boolean deferred = false;
        if (jobId == REMOVE_JOB_ID) {
            JSONArray removes = removes(s);
            for (int i = 0; i < removes.length(); i++) {
                JSONObject remove = removes.optJSONObject(i);
                if (remove.optInt("attempts") >= SPENT) continue;
                // Each remove goes to the authn that issued its login (signed
                // into its stamp). A row journaled before rows carried it goes
                // to the current one, without its bearer.
                String target = remove.optString("origin", null);
                boolean bearerAllowed = target != null;
                if (target == null) target = origin;
                String bearer = null;
                if (bearerAllowed && remove.has("bearer")) {
                    try {
                        bearer = keys.open(remove.optString("bearer"));
                    } catch (UnusableSecretException error) {
                        // It can never be opened: the signature alone goes on.
                        remove.remove("bearer");
                        save(s);
                    } catch (BindingException error) {
                        // The key may recover: the signature alone goes now,
                        // and the authenticated copy after the backoff.
                        deferred = true;
                    }
                }
                JSONObject body = new JSONObject();
                put(body, "token", remove.isNull("cleanupToken") ? "" : remove.optString("cleanupToken"));
                put(body, "binding", envelope(remove.optString("stamp"), remove.optString("signature"), s, true));
                outgoing.add(
                    new Outgoing(
                        "remove:" + remove.optString("requestId"),
                        url(target, "api/v3/user/push-tokens/remove"),
                        bearer,
                        body.toString()
                    )
                );
            }
            return deferred;
        }
        if (s.optInt("prefsAttempts") >= SPENT || !snapshotDue(s, snapshot)) return false;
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
        return false;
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
     * edit `snapshot` a preference job is for. Called holding this, after the
     * caller's own save (it saves the committed state with the generation).
     */
    private void schedule(int jobId, Snapshot snapshot) {
        long previous;
        long generation;
        try {
            JSONObject s = state();
            previous = jobGeneration(s, jobId);
            generation = previous + 1;
            setJobGeneration(s, jobId, generation);
            save(s);
        } catch (BindingException error) {
            // Not scheduled: the next stop, boot or answer asks again.
            LOG.log(Level.WARNING, "push binding job not scheduled", error);
            return;
        }
        // Workers check the generation under this lock, so none sees the new
        // one before the OS answered. A refused replacement leaves the job the
        // OS still holds current.
        if (jobs.schedule(jobId, snapshot, generation)) return;
        try {
            JSONObject s = state();
            setJobGeneration(s, jobId, previous);
            save(s);
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding job generation not restored", error);
        }
    }

    private static void setJobGeneration(JSONObject s, int jobId, long generation) {
        JSONObject generations = s.optJSONObject("jobGenerations");
        if (generations == null) {
            generations = new JSONObject();
            put(s, "jobGenerations", generations);
        }
        put(generations, jobKind(jobId), generation);
    }

    /** The Transport the app uses: HttpURLConnection, no redirects followed. */
    private static int perform(String url, String bearer, String requestBody, JSONObject[] body) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            // Redirects are answers, not detours, as for the web layer's redirect: "manual".
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("POST");
            if (bearer != null) connection.setRequestProperty("Authorization", "Bearer " + bearer);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] bytes = requestBody.getBytes(StandardCharsets.UTF_8);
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
            // authn now holds this incarnation's register: the installation's
            // one row is this incarnation's, so no older incarnation at this
            // issuer has rows left, and an older register that lands late is
            // superseded. Their closes are settled, except a kept bearer's
            // cleanup of a pre-migration row.
            boolean settled = answer.incarnation == pending.incarnation && settleSubsumed(s, pending);
            // The edit is acknowledged only for the incarnation still active:
            // a late answer from an endpoint the login has left says nothing
            // of what the new binding holds.
            JSONObject active = s.optJSONObject("active");
            JSONObject prefs = users(s).optJSONObject(pending.userId);
            if (
                answer.incarnation == pending.incarnation &&
                active != null &&
                active.optLong("incarnation") == pending.incarnation &&
                answer.prefRevision >= pending.prefSeq &&
                prefs != null &&
                prefs.optLong("prefSeq") == pending.prefSeq &&
                prefs.optBoolean("dirty")
            ) {
                put(prefs, "dirty", false);
                // The cached stamp may be another account's pending edit.
                JSONObject cached = s.optJSONObject("prefs");
                if (
                    cached != null &&
                    cached.optLong("incarnation") == pending.incarnation &&
                    cached.optLong("prefSeq") == pending.prefSeq
                ) {
                    s.remove("prefs");
                }
                save(s);
            } else if (settled) {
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
                    if (remove.optBoolean("mayHaveRegistered")) {
                        // A register of this incarnation may still be on the
                        // wire: the remove is kept and replayed, so a late
                        // register that lands is closed.
                        verdict = Verdict.RETRY;
                    } else if (!hasBearer) {
                        // Never stamped a register: only an authenticated
                        // copy can clean up, and without a bearer the row
                        // lingers (owner ruling D6).
                        verdict = Verdict.DONE;
                    } else if (sentWithBearer) {
                        verdict = Verdict.RETRY;
                    } else {
                        verdict = Verdict.KEEP;
                    }
                } else if (DEFINITIVE_REMOVE_OUTCOMES.contains(outcome)) {
                    verdict = Verdict.DONE;
                } else {
                    // No answer the phone can read (a body cut off, say):
                    // authn may not have closed the binding.
                    verdict = Verdict.RETRY;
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
            // the next register. Only that authn is skipped: the edit went to
            // its incarnation's own endpoint.
            JSONObject active = s.optJSONObject("active");
            if (active != null && active.optLong("incarnation") == incarnation) {
                prefsStoppedOrigin = active.optString("origin", null);
            }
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
        // The login's issuer: its bearer goes nowhere else. Without one (an
        // older record) the remove goes bearerless to the current authn.
        String issuer = active.optString("origin", null);
        JSONObject staged = s.optJSONObject("staged");
        if (
            staged != null &&
            !(issuer != null &&
                issuer.equals(staged.optString("origin", null)) &&
                active.optString("userId").equals(staged.optString("userId")) &&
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
        String[] signed = sign(fields, s, issuer);
        JSONObject remove = new JSONObject();
        put(remove, "requestId", UUID.randomUUID().toString());
        if (issuer != null) put(remove, "origin", issuer);
        put(remove, "incarnation", active.optLong("incarnation"));
        put(remove, "revision", revision);
        put(remove, "cleanupToken", token == null ? JSONObject.NULL : token);
        put(remove, "stamp", signed[0]);
        put(remove, "signature", signed[1]);
        put(remove, "attempts", 0);
        // Whether a register of this incarnation may be on its way to authn:
        // then a not-enrolled answer is not final (it may still land).
        put(remove, "mayHaveRegistered", active.optBoolean("mayHaveRegistered"));
        if (staged != null && staged.has("bearer")) put(remove, "bearer", staged.optString("bearer"));
        s.remove("staged");
        // Every close stays until a definitive answer, or until a newer
        // register applied at its issuer (see ackRegister); none is evicted.
        removes(s).put(remove);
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

    /** {stamp, signature}, both base64url, for the current authn. */
    private String[] sign(JSONObject fields, JSONObject s) throws BindingException {
        return sign(fields, s, null);
    }

    /** {stamp, signature}, both base64url, for authn `issuer` (null: the current one). */
    private String[] sign(JSONObject fields, JSONObject s, String issuer) throws BindingException {
        String origin = issuer != null ? issuer : s.optString("origin", null);
        if (origin == null) throw new BindingException("the push binding is not booted");
        put(fields, "v", 1);
        put(fields, "origin", origin);
        put(fields, "installationId", s.optString("installationId"));
        byte[] bytes = fields.toString().getBytes(StandardCharsets.UTF_8);
        byte[] signature = keys.sign(s.optString("installationId"), bytes);
        return new String[] { base64url(bytes), base64url(signature) };
    }

    private JSONObject envelope(String stamp, String signature, JSONObject s, boolean withKey) throws BindingException {
        JSONObject envelope = new JSONObject();
        put(envelope, "stamp", stamp);
        put(envelope, "signature", signature);
        put(envelope, "publicKey", withKey ? keys.publicKey(s.optString("installationId")) : JSONObject.NULL);
        return envelope;
    }

    private static String base64url(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    // ---------------------------------------------------------------- state

    /** Whether `active` is a login bound at the endpoint this process booted for. */
    private static boolean atEndpoint(JSONObject s, JSONObject active) {
        return active != null && active.optString("origin", "").equals(s.optString("origin", null));
    }

    /**
     * Drops the closes `pending`'s applied register made moot: older
     * incarnations at its issuer, without a kept bearer. True if any went.
     *
     * The journal's rule, from authn's push-binding-registry.ts
     * (traycerai/traycer-internal#10895): a remove deletes only its own
     * incarnation's rows (removeInTransaction, ownIncarnationRows, :536-542
     * and :612-619), and one for an incarnation authn never saw open only
     * tombstones, leaving older rows (:586-609). So a newer close never
     * covers an older one, and none may be evicted. An applied register, in
     * contrast, makes its token row the installation's one row and deletes
     * every other address the installation held (registerInTransaction,
     * :405-439), and an older register that lands later is superseded (:342).
     * So a close settles on a definitive answer to its own remove, or once a
     * newer incarnation's register applied at the same issuer.
     */
    private static boolean settleSubsumed(JSONObject s, PendingRegister pending) {
        JSONArray removes = removes(s);
        JSONArray kept = new JSONArray();
        for (int i = 0; i < removes.length(); i++) {
            JSONObject remove = removes.optJSONObject(i);
            boolean moot =
                pending.origin.equals(remove.optString("origin", null)) &&
                remove.optLong("incarnation") < pending.incarnation &&
                !remove.has("bearer");
            if (!moot) kept.put(remove);
        }
        if (kept.length() == removes.length()) return false;
        put(s, "removes", kept);
        return true;
    }

    private JSONObject[] prefsDue(JSONObject s) {
        // A credential change native has not recorded yet may close this
        // login: no edit goes for it until that change is recorded.
        if (pendingTransition != null) return null;
        JSONObject active = s.optJSONObject("active");
        if (!atEndpoint(s, active) || active.optString("origin").equals(prefsStoppedOrigin)) return null;
        JSONObject prefs = users(s).optJSONObject(active.optString("userId"));
        if (prefs == null || !prefs.optBoolean("dirty")) return null;
        return new JSONObject[] { active, prefs };
    }

    /**
     * prefsDue for new preference work at the edges: none until this boot's
     * startup commit confirmed the persisted login. Work already handed to
     * the OS (a job and its retries) goes by prefsDue alone.
     */
    private JSONObject[] newPrefsDue(JSONObject s) {
        return startupConfirmed ? prefsDue(s) : null;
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

    /** A detached copy of the committed state: changes to it reach the store only through save. */
    private JSONObject state() throws BindingException {
        if (committed == null) {
            byte[] bytes;
            try {
                bytes = disk.read();
            } catch (IOException error) {
                // The file may still be there: a later call reads it again.
                throw new BindingException("reading the push binding failed");
            }
            JSONObject read = null;
            if (bytes != null) {
                try {
                    read = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                    if (!read.has("installationId")) read = null;
                } catch (JSONException error) {
                    read = null;
                }
            }
            if (read != null) {
                committed = read.toString();
            } else {
                // No file, or one that can never be parsed: a new installation
                // with its own id and key.
                JSONObject fresh = new JSONObject();
                put(fresh, "installationId", UUID.randomUUID().toString());
                save(fresh);
            }
        }
        try {
            return new JSONObject(committed);
        } catch (JSONException error) {
            throw new BindingException("the push binding state is unreadable");
        }
    }

    /** Writes `s`; only a write that succeeded becomes the committed state. */
    private void save(JSONObject s) throws BindingException {
        String text = s.toString();
        try {
            disk.write(text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException error) {
            throw new BindingException("saving the push binding failed");
        }
        committed = text;
    }
}
