package com.traycer.app;

import android.content.Context;
import android.content.pm.ApplicationInfo;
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
import java.util.HashSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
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
 * definitive answer gets at most eight charged sends between lifecycle resets
 * (MAX_ATTEMPTS has the one exception), with the OS's backoff (from 30
 * seconds, doubling). An Android force-stop can still cancel a handed-off send
 * (owner ruling D1). No network call runs under the store's lock, and
 * everything else does.
 *
 * A run the OS stops starts no request after that (Run); it looks one last
 * time right before a request starts. Runs of one job may still overlap, by
 * the one request a stopped or replaced run had on the wire, and nothing
 * depends on which run sends.
 * Each request is the same signed stamp however often it goes, and authn
 * applies it once (push-binding-registry.ts, traycerai/traycer-internal#10895):
 * the repeat of a remove waits behind the first (lockInstallationWriter) and
 * is a replay, or superseded once a newer incarnation opened
 * (removeInTransaction); all a repeat may still do is the authenticated
 * copy's legacy cleanup, which claims its address once
 * (deleteUnclaimedLegacyRow). The repeat of a preference write is a replay,
 * superseded or closed (preferencesInTransaction). An answer settles only what
 * its own request id, or incarnation and prefSeq, still names here. Each send
 * is charged on its own, once its request is ready and right before it goes.
 * While item reads are paused, a failed attempt to open a cleanup bearer
 * also spends one of the eight. A prepared send whose charge cannot be saved
 * goes anyway, so a store that cannot be written does not stop a sign-out.
 */
final class PushBindingStore {

    static final int REMOVE_JOB_ID = 0x7052_6001;
    static final int PREFS_JOB_ID = 0x7052_6002;

    /** What a job's request is for: a journaled remove's requestId, or an edit's incarnation and prefSeq. */
    private static final String REMOVE_KEY = "remove:";
    private static final String PREFS_KEY = "prefs:";

    private static final Logger LOG = Logger.getLogger("PushBindingStore");
    private static final int MAX_PENDING_REGISTERS = 32;
    /**
     * The attempts a request gets; once spent, no job sends it until a lifecycle
     * reset. A remove whose last one had its kept bearer rejected gets one
     * more, for the signature alone (settle).
     */
    private static final int MAX_ATTEMPTS = 8;
    /**
     * authn's definitive preference outcomes (BindingOutcome in
     * push-binding-registry.ts). Removes also preserve the released handling
     * of superseded.
     */
    private static final List<String> DEFINITIVE_OUTCOMES = Arrays.asList(
        "applied",
        "replay",
        "superseded",
        "closed"
    );
    /**
     * The non-2xx statuses authn itself answers on these routes, and so
     * decides: an invalid stamp (400), a forbidden one (403), a revision
     * conflict (409), a body too large or of the wrong type (413, 415). Any
     * other status (a redirect, 404, 421, a 401 to a copy without a bearer)
     * came from something between, and the request goes again.
     */
    private static final List<Integer> DECIDED_STATUSES = Arrays.asList(400, 403, 409, 413, 415);
    /** For connecting, and again for each read; a request has no limit in total. */
    private static final int TIMEOUT_MS = 10_000;

    private static PushBindingStore instance;

    static synchronized PushBindingStore get(Context context) {
        Context app = context.getApplicationContext();
        PushBindingAndroid.requireMainProcess(app);
        if (instance == null) {
            PushBindingAndroid.KeystoreKeys keys = new PushBindingAndroid.KeystoreKeys();
            PushInstallationSecret secret = new PushInstallationSecret(
                new PushBindingAndroid.InstallationDisks(app.getNoBackupFilesDir()), keys
            );
            instance = new PushBindingStore(
                new PushBindingAndroid.FileDisk(new File(app.getNoBackupFilesDir(), "push-binding.json")),
                keys,
                new PushBindingAndroid.SchedulerJobs(app),
                new HttpTransport(),
                secret,
                compiledOrigin(app.getPackageName()),
                (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
            );
            dispatchSweep(secret, task -> new Thread(task, "push-secret-sweep").start());
        }
        return instance;
    }

    static void dispatchSweep(PushInstallationSecret secret, Executor executor) {
        executor.execute(secret::sweep);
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

        default String sealInstallation(String scope, String value) throws BindingException {
            return seal(value);
        }

        default String sealInstallationNew(String scope, String value) throws BindingException {
            return sealInstallation(scope, value);
        }

        /** Only definitive key errors and the legacy double-null signal qualify for staged repair. */
        default String openInstallation(String installationId, String scope, String sealed) throws BindingException {
            return open(sealed);
        }

        default List<String> installationCandidates() throws BindingException {
            return java.util.Collections.emptyList();
        }

        default void deleteInstallationCandidate(String candidate) throws BindingException {}
    }

    /**
     * Hands a job to the OS scheduler, replacing the kind's earlier one. A
     * refusal is logged, never thrown, and leaves the earlier job as it was.
     * It uses nothing up: what the job was for is still in the store, so the
     * next edge that finds it due asks again.
     */
    interface Jobs {
        void schedule(int jobId, Snapshot snapshot);
    }

    /** Posts one request; the response status (0 when no answer came), answer[0] the parsed 2xx body. */
    interface Transport {
        int post(String url, String bearer, String secret, String body, JSONObject[] answer);

        /**
         * post, asking `start` once the connection is up and before the body
         * is written: false writes no body and answers 0 (the headers may
         * already be out; authn acts on no request without its body). A
         * transport that cannot ask then asks before it posts.
         */
        default int post(String url, String bearer, String secret, String body, Start start, JSONObject[] answer) {
            return start.begin() ? post(url, bearer, secret, body, answer) : 0;
        }
    }

    /** Whether a request whose connection is up still goes. */
    interface Start {
        boolean begin();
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

    /** Legacy lookup returned null twice around a successful signing-key read. */
    static final class AmbiguousKeyException extends BindingException {
        AmbiguousKeyException() {
            super("the sealing key is unavailable");
        }
    }

    /** The provider has established key loss or a failed authentication tag. */
    static final class DefinitiveKeyException extends BindingException {
        DefinitiveKeyException() {
            super("the installation item cannot be opened");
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
        final long bindingRevision;
        final long prefRevision;
        final String installationSecretHash;

        private Answer(String outcome, String closedReason, long incarnation, long bindingRevision, long prefRevision, String installationSecretHash) {
            this.outcome = outcome;
            this.closedReason = closedReason;
            this.incarnation = incarnation;
            this.bindingRevision = bindingRevision;
            this.prefRevision = prefRevision;
            this.installationSecretHash = installationSecretHash;
        }

        static Answer of(JSONObject object) {
            if (object == null) return null;
            if (!(object.opt("v") instanceof Number) || ((Number) object.opt("v")).doubleValue() != 1) return null;
            Object rawOutcome = object.opt("outcome");
            if (!(rawOutcome instanceof String)) return null;
            String outcome = (String) rawOutcome;
            if (!(DEFINITIVE_OUTCOMES.contains(outcome) || Arrays.asList("conflict", "forbidden", "not-enrolled", "not-yet").contains(outcome)) ||
                !object.has("closedReason") || !(object.isNull("closedReason") || object.opt("closedReason") instanceof String) ||
                !validRevision(object.opt("incarnation")) ||
                !validRevision(object.opt("bindingRevision")) || !validRevision(object.opt("prefRevision"))) return null;
            String closedReason = object.isNull("closedReason") ? null : object.optString("closedReason", null);
            return new Answer(outcome, closedReason, object.optLong("incarnation"), object.optLong("bindingRevision"), object.optLong("prefRevision"), object.optString("installationSecretHash", null));
        }

        private static boolean validRevision(Object value) {
            if (!(value instanceof Number)) return false;
            double number = ((Number) value).doubleValue();
            return number >= 0 && number <= 9_007_199_254_740_991d && number == Math.floor(number);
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
        final String installationId;
        final long incarnation;
        /** The provider address generation the stamp carries. */
        final long generation;
        final String userId;
        final long prefSeq;
        final String secretHash;
        boolean recovers403;
        boolean acknowledgementValid = true;

        PendingRegister(String requestId, String origin, String installationId, long incarnation, long generation, String userId, long prefSeq, String secretHash, boolean recovers403) {
            this.requestId = requestId;
            this.origin = origin;
            this.installationId = installationId;
            this.incarnation = incarnation;
            this.generation = generation;
            this.userId = userId;
            this.prefSeq = prefSeq;
            this.secretHash = secretHash;
            this.recovers403 = recovers403;
        }
    }

    /** One run of a job in this process, from its start to its end. In memory only. */
    static final class Run {

        private final String id;
        private volatile boolean stopped;
        private boolean recheckItem;
        final Map<String, BindingException> failedReads = new HashMap<>();

        private Run(String id) {
            this.id = id;
        }
    }

    /** One request a job sends, bound to the native scope it was prepared for. */
    private static final class Outgoing {

        final String url;
        final String bearer;
        final String body;
        final String secret;
        final String secretHash;
        final boolean secretConfirmed;
        final String itemHashAtSend;
        final boolean missingItemProbe;
        final String installationId;
        final String issuer;
        final String currentOrigin;
        final boolean oldIssuer;
        final boolean scopedAuthenticated;
        final boolean bearerHeld;

        Outgoing(String url, String bearer, String body, boolean bearerHeld, PushInstallationSecret.Item item, boolean attachSecret,
                 boolean missingItemProbe, String installationId, String issuer, String currentOrigin) throws BindingException {
            this.url = url;
            this.bearer = bearer;
            this.body = body;
            this.bearerHeld = bearerHeld;
            this.itemHashAtSend = item == null ? null : item.hash();
            this.secret = item == null || !attachSecret ? null : item.header();
            this.secretHash = attachSecret ? itemHashAtSend : null;
            this.secretConfirmed = attachSecret && item != null && item.confirmed;
            this.missingItemProbe = missingItemProbe;
            this.installationId = installationId;
            this.issuer = issuer;
            this.currentOrigin = currentOrigin;
            this.oldIssuer = !issuer.equals(currentOrigin);
            this.scopedAuthenticated = bearer != null;
        }
    }

    private final Disk disk;
    private final Keys keys;
    private final Jobs jobs;
    private final Transport transport;
    private final PushInstallationSecret installationSecret;
    private final String trustedOrigin;
    private final boolean debugBuild;
    private boolean legacyDev;
    private Runnable registrationRequired;
    private boolean registrationRequested;
    // HTTP completions do not outlive this store. Even a register for the
    // same secret supersedes refusals for the previous confirmation.
    private long confirmation;
    // Per journal row, only the sent hashes and their confirmation flags.
    // Resolve before another bearerless send, even on the last charged attempt.
    private final Map<String, Map<String, Boolean>> pendingRemoveRefusals = new HashMap<>();
    private boolean recoveryRequired;
    /** The state as last saved, or null before the first read. */
    private String committed;
    private String bootId;
    /** The newest credential commit applied in this boot; 0 until its first, the startup read. */
    private long lastCommitSeq;
    private final ArrayDeque<PendingRegister> pendingRegisters = new ArrayDeque<>();
    private final Set<String> retryBearerless = new HashSet<>();
    private final Set<String> oldIssuer403Held = new HashSet<>();
    private final Map<String, Set<String>> uncertain403Held = new HashMap<>();
    /** The authn that answered 404 on the preference route this launch. */
    private String prefsStoppedOrigin;
    /** True from the app's stop until it resumes. */
    private boolean away;
    /** The unacknowledged edit found at boot, if any: what it was, not whether it was handed off. */
    private Snapshot bootEdit;
    /**
     * The runs in progress, by the id of the schedule they run. Kept outside
     * the store's lock: the OS's calls arrive on the main thread.
     */
    private final ConcurrentHashMap<String, Run> runs = new ConcurrentHashMap<>();

    PushBindingStore(Disk disk, Keys keys, Jobs jobs, Transport transport, PushInstallationSecret installationSecret, String trustedOrigin, boolean debugBuild) {
        this.disk = disk;
        this.keys = keys;
        this.jobs = jobs;
        this.transport = transport;
        this.installationSecret = installationSecret;
        this.trustedOrigin = trustedOrigin;
        this.debugBuild = debugBuild;
    }

    static String compiledOrigin(String packageName) {
        if ("ai.traycer.app.android".equals(packageName)) return "https://authn.traycer.ai";
        if ("ai.traycer.app.android.staging".equals(packageName)) return "https://authn.dev.traycer.ai";
        return null;
    }

    // ---------------------------------------------------------------- calls

    synchronized String boot(String origin, String platform, String environment) throws BindingException {
        if (trustedOrigin == null) throw new BindingException("push package is not trusted");
        boolean dev = debugBuild && isLocalHttp(origin);
        if (!trustedOrigin.equals(origin) && !dev) throw new BindingException("push origin is not trusted");
        if (origin.length() > 256) throw new BindingException("origin is invalid");
        try {
            URI.create(origin).toURL();
        } catch (IllegalArgumentException | IOException error) {
            throw new BindingException("origin is invalid");
        }
        JSONObject s = state();
        String previousOrigin = s.optString("origin", null);
        put(s, "origin", origin);
        put(s, "platform", platform);
        put(s, "environment", environment);
        resetAttempts(s);
        save(s);
        if (!origin.equals(previousOrigin)) oldIssuer403Held.clear();
        legacyDev = dev;
        keys.publicKey(s.optString("installationId"));
        bootId = UUID.randomUUID().toString();
        lastCommitSeq = 0;
        // A new boot starts its commits from the credential store again, so a
        // failure an earlier boot left is superseded by them.
        pendingTransition = null;
        // Removes journaled by an earlier process go now. An unacknowledged
        // edit waits for the startup transition to confirm its login.
        JSONObject[] due = prefsDue(s);
        bootEdit = due == null ? null : prefsSnapshot(due[0], due[1]);
        scheduleRemoves(s);
        return bootId;
    }

    synchronized String mode() {
        return legacyDev ? "legacy-dev" : "native";
    }

    synchronized void setRegistrationRequired(Runnable listener) {
        if (registrationRequired == listener) return;
        registrationRequired = listener;
        if (registrationRequested) listener.run();
    }

    synchronized void clearRegistrationRequired(Runnable listener) {
        if (registrationRequired == listener) registrationRequired = null;
    }

    private void requestRegistration() {
        // A post to a bridge can outlive that bridge. Only a matching
        // confirmation retires the demand for a replacement listener.
        registrationRequested = true;
        if (registrationRequired != null) registrationRequired.run();
    }

    private static boolean isLocalHttp(String origin) {
        try {
            URI uri = URI.create(origin);
            String host = uri.getHost();
            if (!"http".equals(uri.getScheme()) || host == null || uri.getUserInfo() != null ||
                uri.getRawQuery() != null || uri.getRawFragment() != null ||
                !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath()))) return false;
            if ("localhost".equals(host) || "[::1]".equals(host) || "::1".equals(host)) return true;
            String[] parts = host.split("\\.");
            if (parts.length != 4) return false;
            int[] octets = new int[4];
            for (int i = 0; i < 4; i++) {
                if (!parts[i].matches("0|[1-9][0-9]{0,2}")) return false;
                octets[i] = Integer.parseInt(parts[i]);
                if (octets[i] > 255) return false;
            }
            return octets[0] == 127 || octets[0] == 10 ||
                (octets[0] == 192 && octets[1] == 168) ||
                (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    private static boolean isLocalHttpOriginOfRequest(String request) {
        try {
            URI uri = URI.create(request);
            return "http".equals(uri.getScheme()) && uri.getRawAuthority() != null &&
                isLocalHttp("http://" + uri.getRawAuthority());
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    private boolean allowedLegacyIssuer(String origin) {
        try {
            URI uri = URI.create(origin);
            if (origin.length() > 256 || uri.getHost() == null || uri.getUserInfo() != null ||
                uri.getRawQuery() != null || uri.getRawFragment() != null) return false;
            return "https".equals(uri.getScheme()) || (debugBuild && isLocalHttp(origin));
        } catch (IllegalArgumentException error) {
            return false;
        }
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
        if (result != null) afterTransition();
        return result;
    }

    /**
     * After an applied credential commit, which confirms the login an edit
     * saved before this launch was for: that exact edit goes on the preference
     * route (it mints no row) without waiting for a register. In the
     * foreground a commit (a token refresh, say) starts nothing for an edit
     * made since, which the web layer's debounced register carries. While
     * away the stop edge already ran, so whatever edit is due gets a job: a
     * now-recorded change may have held it back. Nothing is used up here, so
     * a commit after a refused job asks again.
     */
    private void afterTransition() {
        try {
            JSONObject s = state();
            JSONObject[] due = prefsDue(s);
            if (due == null) return;
            Snapshot snapshot = prefsSnapshot(due[0], due[1]);
            boolean foundAtBoot =
                bootEdit != null &&
                bootEdit.incarnation == snapshot.incarnation &&
                bootEdit.prefSeq == snapshot.prefSeq;
            if ((foundAtBoot || away) && !readsPaused(s)) jobs.schedule(PREFS_JOB_ID, snapshot);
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
        if (journaled) scheduleRemoves(s);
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
        if (away && due != null && !readsPaused(s)) jobs.schedule(PREFS_JOB_ID, prefsSnapshot(due[0], due[1]));
    }

    /**
     * Whether a register of `incarnation` at provider `generation` is the one
     * to send: no credential change waits to be recorded, that login is bound
     * at this endpoint, and the address is still the generation's.
     */
    private boolean registerCurrent(JSONObject s, long incarnation, long generation) {
        JSONObject active = s.optJSONObject("active");
        return pendingTransition == null && atEndpoint(s, active) && active.optLong("incarnation") == incarnation &&
            s.optLong("tokenGeneration") == generation && s.optString("token", null) != null;
    }

    synchronized JSONObject stampRegister(long incarnation, long generation, boolean probe) throws BindingException {
        JSONObject s = state();
        if (!registerCurrent(s, incarnation, generation)) return null;
        JSONObject active = s.optJSONObject("active");
        String token = s.optString("token");
        String userId = active.optString("userId");
        JSONObject prefs = users(s).optJSONObject(userId);
        JSONArray set = prefs == null ? new JSONArray() : prefs.optJSONArray("set");
        long prefSeq = prefs == null ? 0 : prefs.optLong("prefSeq");
        String installationId = s.optString("installationId");
        String secretHash = null;
        if (!legacyDev) {
            boolean wasPaused = probe && readsPaused(s);
            PushInstallationSecret.Item item = installationSecret.getOrCreate(trustedOrigin, installationId, probe);
            // The live item can authorize cleanup even if this register gets
            // refused. A staged repair stays paused until its matching echo.
            if (wasPaused && item.confirmed && !readsPaused(s)) {
                recheckBlockedRuns();
                scheduleConfirmedWork(s);
            }
            secretHash = item.hash();
        }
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
        if (secretHash != null) put(fields, "installationSecretHash", secretHash);
        String[] signed = sign(fields, s);
        save(s);
        String requestId = UUID.randomUUID().toString();
        pendingRegisters.add(new PendingRegister(requestId, active.optString("origin"), installationId, incarnation, generation, userId, prefSeq, secretHash, recoveryRequired));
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
     * {reopen, incarnation, confirmed}: whether the active login opened a fresh
     * incarnation, the active one, and whether the answer confirmed the
     * installation secret.
     *
     * An answer acts only while its stamp's incarnation is still the active one,
     * its provider generation the current one and the installation item it
     * named the stored one: only then may it confirm the secret, acknowledge
     * the edit it carried, reopen a closed incarnation or reset the send
     * budget. An answer that acts on none of that, or that fails, hands a
     * journaled remove to the scheduler again with its budget as it was, so a
     * close recorded while the register was out does not wait on it.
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
        JSONObject now = state();
        try {
            return ack(pending, now, status, answer);
        } catch (BindingException error) {
            // Readback failed after a possible rename. A fresh run can
            // reconcile the pointer, but this ack cannot claim confirmation.
            if (error instanceof PushInstallationSecret.PublicationUncertainException) recheckBlockedRuns();
            scheduleRemoves(now);
            throw error;
        }
    }

    private Object[] ack(PendingRegister pending, JSONObject now, int status, Answer answer) throws BindingException {
        boolean current = pending != null && registerCurrent(now, pending.incarnation, pending.generation) &&
            stampedItemCurrent(pending);
        boolean confirmed = false;
        if (current && pending.acknowledgementValid && pending.origin.equals(trustedOrigin) && pending.installationId.equals(state().optString("installationId")) &&
            status >= 200 && status < 300 && answer != null && answer.incarnation == pending.incarnation &&
            ("applied".equals(answer.outcome) || "replay".equals(answer.outcome))) {
            confirmed = installationSecret.confirm(pending.origin, pending.installationId, pending.secretHash, answer.installationSecretHash);
            if (confirmed) {
                confirmation++;
                recheckBlockedRuns();
                pendingRemoveRefusals.clear();
                registrationRequested = false;
            }
        }
        boolean recoveryAck = recoveryRequired && pending != null && pending.recovers403 && confirmed;
        boolean recoveryReopen = current && recoveryRequired && pending.recovers403 && pending.acknowledgementValid &&
            pending.origin.equals(trustedOrigin) && pending.installationId.equals(state().optString("installationId")) &&
            status >= 200 && status < 300 && answer != null && answer.incarnation == pending.incarnation &&
            "closed".equals(answer.outcome) && "legacy".equals(answer.closedReason);
        boolean canAcknowledge = current && pending.acknowledgementValid && (!recoveryRequired || recoveryAck || recoveryReopen) && (pending.secretHash == null || answer == null ||
            !("applied".equals(answer.outcome) || "replay".equals(answer.outcome)) || confirmed);
        boolean reopen = canAcknowledge && ackRegister(pending, status, answer);
        if (confirmed) {
            if (pending.recovers403) recoveryRequired = false;
            uncertain403Held.clear();
            JSONObject s = state();
            resetAttempts(s);
            save(s);
            scheduleConfirmedWork(s);
        } else if (!canAcknowledge) {
            scheduleRemoves(now);
        }
        if (recoveryRequired && pending != null && (!pending.recovers403 || recoveryReopen)) {
            requestRegistration();
        }
        JSONObject active = state().optJSONObject("active");
        return new Object[] { reopen, active == null ? null : active.optLong("incarnation"), confirmed };
    }

    /** Whether the installation item `pending` was stamped with is still the stored one. */
    private boolean stampedItemCurrent(PendingRegister pending) throws BindingException {
        if (pending.secretHash == null) return true;
        PushInstallationSecret.Item item = installationSecret.read(trustedOrigin, pending.installationId);
        return item != null && pending.secretHash.equals(item.hash());
    }

    /** Registration is stamped and answered natively; the WebView sees no secret or signature. */
    JSONObject register(long incarnation, long generation, String bearer, boolean probe) throws BindingException {
        JSONObject stamped;
        JSONObject payload = new JSONObject();
        String target;
        synchronized (this) {
            if (legacyDev || bootId == null) throw new BindingException("native enrollment is unavailable");
            stamped = stampRegister(incarnation, generation, probe);
            if (stamped == null) return refusedRegister();
            JSONObject s = state();
            target = url(trustedOrigin, "api/v3/user/push-tokens");
            put(payload, "token", stamped.optString("token"));
            put(payload, "mutedSeverities", stamped.optJSONArray("mutedSeverities"));
            put(payload, "platform", s.optString("platform", "android"));
            put(payload, "environment", s.optString("environment", "production"));
            put(payload, "binding", stamped.optJSONObject("binding"));
        }
        String requestId = stamped.optString("requestId");
        // Null while the transport has not asked (a connection that never came
        // up answers as any lost request does), then the answer it got.
        Boolean[] started = { null };
        JSONObject[] body = new JSONObject[1];
        int status = transport.post(target, bearer, null, payload.toString(), () -> {
            started[0] = startRegister(requestId, incarnation, generation);
            return started[0];
        }, body);
        if (Boolean.FALSE.equals(started[0])) return refusedRegister();
        Answer answer = Answer.of(body[0]);
        Object[] acked = ack(requestId, status, answer);
        JSONObject result = new JSONObject();
        String kind = status >= 200 && status < 300 ? "ok" :
            status == 401 || status == 403 ? "unauthorized" : status == 400 ? "rejected" : "network-error";
        put(result, "kind", kind);
        if ("ok".equals(kind) && answer != null) {
            JSONObject publicAnswer = new JSONObject();
            put(publicAnswer, "outcome", answer.outcome);
            put(publicAnswer, "closedReason", answer.closedReason == null ? JSONObject.NULL : answer.closedReason);
            put(publicAnswer, "incarnation", answer.incarnation);
            put(publicAnswer, "bindingRevision", answer.bindingRevision);
            put(publicAnswer, "prefRevision", answer.prefRevision);
            put(result, "answer", publicAnswer);
        }
        JSONObject request = new JSONObject();
        put(request, "token", stamped.optString("token"));
        put(request, "mutedSeverities", stamped.optJSONArray("mutedSeverities"));
        JSONObject response = new JSONObject();
        put(response, "request", request);
        put(response, "result", result);
        put(response, "confirmed", acked[2]);
        put(response, "reopen", acked[0]);
        put(response, "incarnation", acked[1] == null ? JSONObject.NULL : acked[1]);
        return response;
    }

    /**
     * Whether the register `requestId` names may still write its body, its
     * connection being up: true while its stamp is the one stampRegister would
     * issue now. A close, an open or a provider rotation recorded since it was
     * stamped refuses it, and it is forgotten unsent. One recorded after this
     * answer cannot recall it: authn orders it by revision, and ack drops what
     * its answer says.
     */
    private synchronized boolean startRegister(String requestId, long incarnation, long generation) {
        try {
            if (registerCurrent(state(), incarnation, generation)) return true;
        } catch (BindingException error) {
            // An unreadable state starts nothing.
        }
        pendingRegisters.removeIf(pending -> pending.requestId.equals(requestId));
        return false;
    }

    /** A register this store did not send; the web layer registers again from its own state. */
    private static JSONObject refusedRegister() {
        JSONObject refused = new JSONObject();
        put(refused, "request", JSONObject.NULL);
        put(refused, "result", JSONObject.NULL);
        put(refused, "confirmed", false);
        put(refused, "reopen", false);
        put(refused, "incarnation", JSONObject.NULL);
        return refused;
    }

    // ------------------------------------------------------------ lifecycle

    private boolean readsPaused(JSONObject s) {
        return !legacyDev && trustedOrigin != null && trustedOrigin.equals(s.optString("origin")) &&
            installationSecret.paused(trustedOrigin, s.optString("installationId"));
    }

    private void recheckBlockedRuns() {
        // Android may decline to replace an in-flight job. Its final scan
        // must request a fresh run for work blocked by the cached failure.
        for (Run run : runs.values()) {
            if (!run.failedReads.isEmpty()) run.recheckItem = true;
        }
    }

    private void scheduleConfirmedWork(JSONObject s) {
        scheduleRemoves(s);
        JSONObject[] due = newPrefsDue(s);
        if (due != null && !readsPaused(s)) jobs.schedule(PREFS_JOB_ID, prefsSnapshot(due[0], due[1]));
    }

    private boolean canTryBearer(JSONObject remove) {
        if (remove.isNull("origin") || !remove.has("bearer") ||
            retryBearerless.contains(REMOVE_KEY + remove.optString("requestId"))) return false;
        try {
            return keys.open(remove.optString("bearer")) != null;
        } catch (UnusableSecretException error) {
            return false;
        } catch (BindingException error) {
            // A transient lookup failure during a rescan must not cancel a retry.
            return true;
        }
    }

    /** A paused item must not wake the app again just because its row survived a lifecycle edge. */
    private void scheduleRemoves(JSONObject s) {
        JSONArray rows = removes(s);
        if (rows.length() == 0) return;
        if (readsPaused(s)) {
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row.optInt("attempts") >= MAX_ATTEMPTS) continue;
                if (trustedOrigin.equals(row.optString("origin", trustedOrigin)) && !canTryBearer(row)) continue;
                jobs.schedule(REMOVE_JOB_ID, null);
                return;
            }
            return;
        }
        jobs.schedule(REMOVE_JOB_ID, null);
    }

    /** The app was stopped: hand what must still reach authn to the job scheduler. */
    synchronized void appStopped() {
        away = true;
        retryPendingTransition();
        try {
            JSONObject s = state();
            scheduleRemoves(s);
            JSONObject[] due = newPrefsDue(s);
            if (due != null && !readsPaused(s)) jobs.schedule(PREFS_JOB_ID, prefsSnapshot(due[0], due[1]));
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
     * The OS started a run of the schedule `id` names. A rerun of the same
     * schedule carries the same id and is its own run.
     */
    Run startRun(String id) {
        Run run = new Run(id);
        runs.put(id, run);
        return run;
    }

    /** The OS stopped the run of the schedule `id` names; nothing if it has ended. */
    void stopRun(String id) {
        Run run = runs.get(id);
        if (run != null) run.stopped = true;
    }

    /**
     * Sends what job `jobId` covers now, one request at a time, and settles
     * each answer, until none is left or `run` is stopped. The completion
     * callback tells the OS to rerun this job after its backoff if something this
     * run did not settle is due and has sends left (including a remove
     * journaled during this run), or the state could not be read. An item
     * past its read limit cannot by itself request another run.
     * The OS holds that rerun through the process's
     * death, and ignores it from a run it stopped or replaced, so a run
     * stopped by mistake is simply run again.
     */
    void runJob(int jobId, Snapshot snapshot, Run run, Consumer<Boolean> finish) {
        List<String> settled = new ArrayList<>();
        boolean retry = true;
        try {
            for (String key : dueKeys(jobId, snapshot, run).keys) {
                if (sendOne(key, snapshot, run)) settled.add(key);
            }
            DueKeys left = dueKeys(jobId, snapshot, run);
            left.keys.removeAll(settled);
            retry = left.unreadable || !left.keys.isEmpty();
        } catch (BindingException error) {
            // Unreadable now says nothing of what is left to send.
            LOG.log(Level.WARNING, "push binding job could not read its state", error);
        } finally {
            // Recovery either marks this run before we hand its decision to
            // JobScheduler, or schedules work after the handoff. Keep the
            // network outside this lock.
            synchronized (this) {
                try {
                    finish.accept(retry || run.recheckItem);
                } finally {
                    runs.remove(run.id, run);
                }
            }
        }
    }

    /** The requests job `jobId` covers that still have sends left. */
    private static final class DueKeys {
        final List<String> keys;
        final boolean unreadable;

        DueKeys(List<String> keys, boolean unreadable) {
            this.keys = keys;
            this.unreadable = unreadable;
        }
    }

    private synchronized DueKeys dueKeys(int jobId, Snapshot snapshot, Run run) throws BindingException {
        JSONObject s = state();
        List<String> keys = new ArrayList<>();
        if (s.isNull("origin")) return new DueKeys(keys, false);
        if (jobId == REMOVE_JOB_ID) {
            JSONArray removes = removes(s);
            for (int i = 0; i < removes.length(); i++) {
                keys.add(REMOVE_KEY + removes.optJSONObject(i).optString("requestId"));
            }
        } else if (snapshot != null) {
            keys.add(PREFS_KEY + snapshot.incarnation + ":" + snapshot.prefSeq);
        }
        boolean unreadable = false;
        for (Iterator<String> it = keys.iterator(); it.hasNext();) {
            String key = it.next();
            try {
                if (!sendable(s, key, snapshot, run)) it.remove();
            } catch (BindingException error) {
                if (!run.recheckItem) requestRegistrationForLostItem(key, error);
                if (!(error instanceof PushInstallationSecret.ReadBudgetException)) unreadable = true;
                it.remove();
            }
        }
        return new DueKeys(keys, unreadable);
    }

    // A scoped bearer may have skipped the item check until preparation.
    // Ask for authenticated recovery even when this run exhausts the read budget.
    private void requestRegistrationForLostItem(String key, BindingException error) {
        if (registrationRequested) return;
        if ((error instanceof UnusableSecretException && key.startsWith(REMOVE_KEY)) ||
            (error instanceof PushInstallationSecret.ReadPausedException && ((PushInstallationSecret.ReadPausedException) error).repair)) {
            requestRegistration();
        }
    }

    /** Whether `key` is still this job's to send and has sends left. */
    private boolean sendable(JSONObject s, String key, Snapshot snapshot, Run run) throws BindingException {
        boolean scopedBearer = false;
        boolean oldIssuer = false;
        boolean ownIssuer = false;
        if (key.startsWith(REMOVE_KEY)) {
            JSONObject remove = removeOf(s, key);
            if (remove == null) return false;
            String issuer = remove.optString("origin", s.optString("origin", null));
            String current = authorizedOrigin(s);
            if (current == null || issuer == null ||
                !removeStampMatches(remove, issuer, s.optString("installationId", null))) return false;
            oldIssuer = !issuer.equals(current);
            if (oldIssuer && !allowedLegacyIssuer(issuer)) return false;
            ownIssuer = !remove.isNull("origin");
            scopedBearer = ownIssuer && remove.has("bearer") && !retryBearerless.contains(key);
            boolean spent = remove.optInt("attempts") >= MAX_ATTEMPTS;
            // A stopped scan reports outstanding attempts without opening
            // keys or spending a read. An in-flight answer still settles.
            if (run.stopped) return !spent;
            if (!oldIssuer && pendingRemoveRefusals.containsKey(key)) {
                try {
                    resolveRemoveRefusals(s, key, run);
                } catch (BindingException error) {
                    // A spent row keeps its decision for the next reset,
                    // without keeping the job alive by itself.
                    if (spent) return false;
                    // A scoped bearer can settle the row independently.
                    // preparedEligible still blocks a bearerless fallback.
                    if (!scopedBearer) throw error;
                }
            }
            if (spent) return false;
            if (oldIssuer403Held.contains(key) && !scopedBearer) return false;
            if (nativeRecoveryActive(s.optString("origin", null)) && !scopedBearer) return false;
            if (uncertain403Held.containsKey(key) && !scopedBearer && !hasNewConfirmedItem(s, key, run)) return false;
            if (oldIssuer) return true;
            if (scopedBearer) return !readsPaused(s) || canTryBearer(remove);
        } else {
            if (!snapshotDue(s, snapshot) || s.optInt("prefsAttempts") >= MAX_ATTEMPTS) return false;
            if (run.stopped) return true;
            if (uncertain403Held.containsKey(key) && !hasNewConfirmedItem(s, key, run)) return false;
        }
        if (nativeRecoveryActive(s.optString("origin", null))) return false;
        if (!legacyDev && trustedOrigin != null && trustedOrigin.equals(s.optString("origin", null))) {
            PushInstallationSecret.Item item = installationSecret.readForJob(trustedOrigin, s.optString("installationId"), run);
            if ((item == null && !key.startsWith(REMOVE_KEY)) || (item != null && !item.confirmed)) {
                requestRegistration();
                // A remove journaled for this authn, with no bearer to send,
                // presents the candidate no register has confirmed rather than
                // wait for a register a signed-out phone never sends. authn
                // closes with it when it holds that candidate (the register
                // that carried it applied unanswered) or no hash at all, and
                // otherwise refuses and writes nothing. Preference writes wait.
                return item != null && key.startsWith(REMOVE_KEY) && ownIssuer;
            }
        }
        return true;
    }

    private boolean hasNewConfirmedItem(JSONObject s, String key, Run run) throws BindingException {
        if (legacyDev || trustedOrigin == null || !trustedOrigin.equals(s.optString("origin", null))) return false;
        PushInstallationSecret.Item item = installationSecret.readForJob(trustedOrigin, s.optString("installationId"), run);
        Set<String> failed = uncertain403Held.get(key);
        return item != null && item.confirmed && failed != null && !failed.contains(item.hash());
    }

    /**
     * Prepares, charges, sends and settles `key`, if it is still this job's to
     * send and the OS has not stopped the run. False when it is not settled,
     * so a rerun may send it again.
     */
    private boolean sendOne(String key, Snapshot snapshot, Run run) {
        Outgoing request;
        boolean charged;
        long confirmationAtSend;
        synchronized (this) {
            try {
                if (run.stopped || !sendable(state(), key, snapshot, run)) return false;
                request = prepare(key, run);
                // While the item is paused, the bearer is this row's only
                // independent way out. Bound failed opens by its attempts too.
                // An unsavable charge must not keep this run rescheduling.
                if (request == null) {
                    if (run.stopped || run.recheckItem) return false;
                    return !charge(key);
                }
                // Keep eligibility, the charge and the confirmation it uses
                // together. A concurrent refusal must not consume an attempt
                // by making a charged request ineligible before dispatch.
                if (run.stopped || !preparedEligible(key, request, run)) return false;
                charged = charge(key);
                // A stop during the write still keeps the durable charge.
                if (run.stopped) return false;
                confirmationAtSend = confirmation;
            } catch (BindingException error) {
                requestRegistrationForLostItem(key, error);
                LOG.log(Level.WARNING, "push binding job could not prepare a request", error);
                return false;
            }
        }
        JSONObject[] body = new JSONObject[1];
        int status = transport.post(request.url, request.bearer, request.secret, request.body, body);
        synchronized (this) {
            try {
                Verdict verdict = settle(key, status, Answer.of(body[0]), request, confirmationAtSend, run);
                return verdict != Verdict.RETRY && charged && !request.bearerHeld;
            } catch (BindingException error) {
                // Not recorded: the committed state still holds the request,
                // and it goes again after the backoff.
                LOG.log(Level.WARNING, "push binding answer not recorded", error);
                return false;
            }
        }
    }

    private boolean nativeRecoveryActive(String origin) {
        return recoveryRequired && trustedOrigin != null && trustedOrigin.equals(origin);
    }

    private boolean preparedEligible(String key, Outgoing request, Run run) throws BindingException {
        JSONObject s = state();
        if (!request.installationId.equals(s.optString("installationId", null)) ||
            !request.currentOrigin.equals(s.optString("origin", null))) return false;
        if (request.scopedAuthenticated) return true;
        if (oldIssuer403Held.contains(key) || pendingRemoveRefusals.containsKey(key) ||
            nativeRecoveryActive(request.currentOrigin)) return false;
        if (!uncertain403Held.containsKey(key)) return true;
        if (!request.secretConfirmed || request.secretHash == null || !hasNewConfirmedItem(s, key, run)) return false;
        PushInstallationSecret.Item current = itemAtTarget(request.url, run);
        return current != null && current.confirmed && request.secretHash.equals(current.hash());
    }

    /**
     * Spends one of `key`'s sends, saved before it goes. False when that save
     * failed: it is sent anyway, uncharged, and the OS runs the job again. A
     * process that dies, or a run that is stopped, before the send spends it
     * without one; the request itself stays until it is settled, and a
     * lifecycle reset sends it again even when that was the last.
     */
    private boolean charge(String key) throws BindingException {
        JSONObject s = state();
        if (key.startsWith(REMOVE_KEY)) {
            JSONObject remove = removeOf(s, key);
            put(remove, "attempts", remove.optInt("attempts") + 1);
        } else {
            put(s, "prefsAttempts", s.optInt("prefsAttempts") + 1);
        }
        try {
            save(s);
            return true;
        } catch (BindingException error) {
            LOG.log(Level.WARNING, "push binding send not charged", error);
            return false;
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

    /** Null if a transient bearer failure left a paused row without a fallback. */
    private Outgoing prepare(String key, Run run) throws BindingException {
        JSONObject s = state();
        String origin = s.optString("origin");
        JSONObject body = new JSONObject();
        if (!key.startsWith(REMOVE_KEY)) {
            JSONObject[] due = prefsDue(s);
            JSONObject cached = prefsStamp(due[0], due[1], s);
            if (!stampMatches(cached.optString("stamp", null), origin, s.optString("installationId", null))) {
                throw new BindingException("the preference stamp belongs to another scope");
            }
            put(body, "binding", envelope(cached.optString("stamp"), cached.optString("signature"), s, false));
            String target = url(origin, "api/v3/user/push-tokens/preferences");
            return new Outgoing(target, null, body.toString(), false, itemFor(target, run), true, false, s.optString("installationId"), origin, origin);
        }
        JSONObject remove = removeOf(s, key);
        // Each remove goes to the authn that issued its login (signed into its
        // stamp). A row journaled before rows carried it goes to the current
        // one, without its bearer.
        String issuer = remove.optString("origin", null);
        String bearer = null;
        boolean bearerHeld = false;
        String target = issuer == null ? origin : issuer;
        boolean useBearer = issuer != null && remove.has("bearer") && !retryBearerless.contains(key);
        if (useBearer) {
            try {
                bearer = keys.open(remove.optString("bearer"));
            } catch (UnusableSecretException error) {
                // It can never be opened: the signature alone goes on.
                remove.remove("bearer");
                save(s);
            } catch (BindingException error) {
                bearerHeld = true;
            }
        }
        boolean missingItemProbe;
        try {
            missingItemProbe = bearer == null && (issuer == null || !target.equals(origin) ||
                (!legacyDev && trustedOrigin != null && trustedOrigin.equals(origin) &&
                    installationSecret.readForJob(trustedOrigin, s.optString("installationId"), run) == null));
        } catch (PushInstallationSecret.ReadBudgetException error) {
            if (!bearerHeld) throw error;
            if (!run.recheckItem) requestRegistrationForLostItem(key, error);
            return null;
        }
        retryBearerless.remove(key);
        put(body, "token", remove.isNull("cleanupToken") ? "" : remove.optString("cleanupToken"));
        put(body, "binding", signedNow(remove.optString("stamp"), s));
        String address = url(target, "api/v3/user/push-tokens/remove");
        PushInstallationSecret.Item item = null;
        if (!missingItemProbe) {
            try {
                // Without a bearer the current item goes even unconfirmed;
                // sendable says when. A bearer only held back waits for a
                // confirmed one.
                item = bearer == null && bearerHeld ? itemFor(address, run) : itemAtTarget(address, run);
            } catch (BindingException error) {
                if (bearerHeld && error instanceof PushInstallationSecret.ReadBudgetException) {
                    if (!run.recheckItem) requestRegistrationForLostItem(key, error);
                    return null;
                }
                if (bearer == null) throw error;
            }
        }
        if (bearerHeld && !missingItemProbe && !legacyDev && item == null) {
            throw new BindingException("the cleanup bearer and installation item are unavailable");
        }
        return new Outgoing(address, bearer, body.toString(), bearerHeld,
            item, bearer == null && !missingItemProbe,
            missingItemProbe, s.optString("installationId"), target, origin);
    }

    private PushInstallationSecret.Item itemFor(String target, Run run) throws BindingException {
        PushInstallationSecret.Item item = itemAtTarget(target, run);
        return item != null && item.confirmed ? item : null;
    }

    private PushInstallationSecret.Item itemAtTarget(String target, Run run) throws BindingException {
        if (legacyDev || trustedOrigin == null || !(target.equals(trustedOrigin + "/api/v3/user/push-tokens/remove") ||
            target.equals(trustedOrigin + "/api/v3/user/push-tokens/preferences"))) return null;
        return installationSecret.readForJob(trustedOrigin, state().optString("installationId"), run);
    }

    /** The Transport the app uses: HttpURLConnection, no redirects followed. */
    private static final class HttpTransport implements Transport {

        @Override
        public int post(String url, String bearer, String secret, String body, JSONObject[] answer) {
            return perform(url, bearer, secret, body, () -> true, answer);
        }

        @Override
        public int post(String url, String bearer, String secret, String body, Start start, JSONObject[] answer) {
            return perform(url, bearer, secret, body, start, answer);
        }
    }

    private static int perform(String url, String bearer, String secret, String requestBody, Start start, JSONObject[] body) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            // Redirects are answers, not detours, as for the web layer's redirect: "manual".
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            connection.setRequestMethod("POST");
            if (bearer != null) connection.setRequestProperty("Authorization", "Bearer " + bearer);
            if (secret != null) connection.setRequestProperty("x-push-installation-secret", secret);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            byte[] bytes = requestBody.getBytes(StandardCharsets.UTF_8);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(bytes.length);
            // The wait for the network is over here. The platform may already
            // have written the headers, but no body: the last point at which
            // the request can still not go.
            connection.connect();
            if (!start.begin()) return 0;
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

    /**
     * The job rechecks eligibility after settlement and on its next run.
     * If the read fails transiently, leave classification pending. Do
     * not equate an unreadable item with a refusal of the current secret.
     */
    private Verdict resolveRemoveRefusals(JSONObject s, String key, Run run) throws BindingException {
        PushInstallationSecret.Item current;
        try {
            current = installationSecret.readForJob(trustedOrigin, s.optString("installationId"), run);
        } catch (UnusableSecretException lost) {
            // Only authenticated registration can replace an unusable item.
            // Overlapping refusals must not invalidate that recovery in flight.
            pendingRemoveRefusals.remove(key);
            if (!recoveryRequired) {
                requireRecovery(s, false, run);
                requestRegistration();
            }
            return Verdict.RETRY;
        }
        String hash = current == null ? null : current.hash();
        Map<String, Boolean> sent = pendingRemoveRefusals.remove(key);
        Boolean confirmedAtSend = sent.get(hash);
        if (current != null && confirmedAtSend == null) {
            uncertain403Held.computeIfAbsent(key, unused -> new HashSet<>()).addAll(sent.keySet());
            requestRegistration();
        } else if (current != null && Boolean.FALSE.equals(confirmedAtSend)) {
            // A candidate refusal cannot invalidate a later confirmation.
            if (current.confirmed) scheduleRemoves(s);
        } else if (current != null && current.confirmed && removeOf(s, key).has("bearer")) {
            return recoveryRequired ? Verdict.RETRY : Verdict.KEEP;
        } else {
            requireRecovery(s, current != null, run);
            requestRegistration();
        }
        return Verdict.RETRY;
    }

    private void requireRecovery(JSONObject s, boolean resetItem, Run run) {
        recoveryRequired = true;
        for (PendingRegister pending : pendingRegisters) {
            pending.recovers403 = false;
            pending.acknowledgementValid = false;
        }
        if (resetItem) {
            try {
                installationSecret.unconfirm(trustedOrigin, s.optString("installationId"), run);
            } catch (BindingException error) {
                // Keep the process gate closed until a register confirms.
            }
        }
    }

    /** What one answer to `key` settles. Called holding this. */
    private Verdict settle(String key, int status, Answer answer, Outgoing request, long confirmationAtSend, Run run)
        throws BindingException {
        JSONObject s = state();
        boolean sentWithBearer = request.bearer != null;
        if (!attemptStillNames(s, key, request)) return Verdict.DONE;
        if (!request.installationId.equals(s.optString("installationId", null)) ||
            !request.currentOrigin.equals(s.optString("origin", null))) return Verdict.RETRY;
        if (oldIssuer403Held.contains(key) && request.bearer == null) return Verdict.RETRY;
        boolean refusedSecret = status == 403 && key.startsWith(REMOVE_KEY) && request.secretHash != null;
        if (refusedSecret && confirmationAtSend != confirmation) return Verdict.RETRY;
        if (!refusedSecret && uncertain403Held.containsKey(key) && !request.scopedAuthenticated &&
            !provedCurrentResult(status, answer, request, run)) {
            if (status == 403) {
                requestRegistration();
            }
            return Verdict.RETRY;
        }
        if (nativeRecoveryActive(request.currentOrigin) && status != 403 && !request.scopedAuthenticated) return Verdict.RETRY;
        if (request.missingItemProbe && status != 403) {
            if (!request.url.equals(url(request.issuer, "api/v3/user/push-tokens/remove"))) return Verdict.RETRY;
        }
        if (status == 403 && debugBuild && isLocalHttpOriginOfRequest(request.url)) {
            requestRegistration();
            return Verdict.RETRY;
        }
        if (status == 403 && (request.oldIssuer || !request.issuer.equals(s.optString("origin", null)))) {
            if (key.startsWith(REMOVE_KEY) && removeOf(s, key) != null) oldIssuer403Held.add(key);
            if (!request.scopedAuthenticated) {
                JSONObject remove = removeOf(s, key);
                if (remove != null && !remove.isNull("origin") && remove.has("bearer") && remove.optInt("attempts") >= MAX_ATTEMPTS) {
                    put(remove, "attempts", MAX_ATTEMPTS - 1);
                    save(s);
                }
                scheduleRemoves(s);
            }
            return Verdict.RETRY;
        }
        if (refusedSecret) {
            // Coalesce overlaps per hash. A candidate reply must never mask
            // a refusal of the same item sent after confirmation.
            pendingRemoveRefusals.computeIfAbsent(key, unused -> new HashMap<>())
                .merge(request.secretHash, request.secretConfirmed, Boolean::logicalOr);
            return resolveRemoveRefusals(s, key, run);
        }
        if (status == 403) {
            PushInstallationSecret.Item current;
            try {
                current = installationSecret.readForJob(trustedOrigin, s.optString("installationId"), run);
            } catch (BindingException error) {
                uncertain403Held.computeIfAbsent(key, unused -> new HashSet<>()).add(request.itemHashAtSend);
                requestRegistration();
                return Verdict.RETRY;
            }
            if (current != null && (request.itemHashAtSend == null || !request.itemHashAtSend.equals(current.hash()))) {
                uncertain403Held.computeIfAbsent(key, unused -> new HashSet<>()).add(request.itemHashAtSend);
                requestRegistration();
                return Verdict.RETRY;
            }
            boolean currentConfirmedAttempt = request.secretConfirmed && current != null && current.confirmed &&
                request.secretHash != null && request.secretHash.equals(current.hash());
            // A bearer refused by the remove's own authn presented no secret
            // and says nothing of one: with an item to present, the bearer is
            // dropped for good below and the signed remove goes on without it.
            boolean bearerRefused = key.startsWith(REMOVE_KEY) && request.bearer != null && current != null;
            if (!bearerRefused && !currentConfirmedAttempt) {
                requireRecovery(s, current != null && request.itemHashAtSend != null, run);
                if (key.startsWith(REMOVE_KEY) && request.bearer != null && removeOf(s, key) != null) retryBearerless.add(key);
                requestRegistration();
                return Verdict.RETRY;
            }
            if (recoveryRequired && !bearerRefused) return Verdict.RETRY;
        }
        boolean transientFailure = status == 0 || status == 408 || status == 429 || status >= 500;
        if (key.startsWith(REMOVE_KEY)) {
            int index = removeIndex(s, key);
            if (index < 0) return Verdict.DONE;
            JSONArray removes = removes(s);
            JSONObject remove = removes.optJSONObject(index);
            boolean hasBearer = remove.has("bearer");
            Verdict verdict;
            if (transientFailure) {
                verdict = Verdict.RETRY;
            } else if (status == 403 || (sentWithBearer && status == 401)) {
                if (sentWithBearer) {
                    // The kept bearer no longer verifies: the signature alone
                    // goes on, with one more send if this was the last. The
                    // bearer is dropped in the same save, so once per remove.
                    if (hasBearer && remove.optInt("attempts") >= MAX_ATTEMPTS) {
                        put(remove, "attempts", MAX_ATTEMPTS - 1);
                    }
                    remove.remove("bearer");
                    verdict = Verdict.RETRY;
                } else {
                    // Its kept bearer goes next; a remove with none was held above.
                    verdict = Verdict.KEEP;
                }
            } else if (status >= 200 && status < 300) {
                String outcome = answer == null ? null : answer.outcome;
                if ("applied".equals(outcome) || "replay".equals(outcome) || "superseded".equals(outcome)) {
                    verdict = Verdict.DONE;
                } else {
                    // No answer the phone can read (a body cut off, say):
                    // authn may not have closed the binding.
                    verdict = Verdict.RETRY;
                }
            } else {
                verdict = DECIDED_STATUSES.contains(status) ? Verdict.DONE : Verdict.RETRY;
            }
            // The binding may be closed, but only an authenticated answer
            // settles the legacy cleanup the kept bearer is for.
            if (verdict == Verdict.DONE && hasBearer && !sentWithBearer) {
                boolean scopedBearer = !remove.isNull("origin");
                verdict = scopedBearer ? Verdict.RETRY : Verdict.KEEP;
                if (scopedBearer && request.oldIssuer) {
                    oldIssuer403Held.add(key);
                    scheduleRemoves(s);
                }
            }
            if (verdict == Verdict.DONE) {
                removes.remove(index);
                oldIssuer403Held.remove(key);
                uncertain403Held.remove(key);
                pendingRemoveRefusals.remove(key);
            }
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
        if (status < 200 || status >= 300) return DECIDED_STATUSES.contains(status) ? Verdict.DONE : Verdict.RETRY;
        String outcome = answer == null ? null : answer.outcome;
        if ("applied".equals(outcome) || "replay".equals(outcome)) {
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
        // Anything else says nothing final: an incarnation authn has not seen
        // yet, or no answer the phone can read.
        return DEFINITIVE_OUTCOMES.contains(outcome) ? Verdict.DONE : Verdict.RETRY;
    }

    private boolean provedCurrentResult(int status, Answer answer, Outgoing request, Run run) {
        boolean provenAnswer = status == 403 || (status >= 200 && status < 300 && answer != null &&
            ("applied".equals(answer.outcome) || "replay".equals(answer.outcome) || "superseded".equals(answer.outcome)));
        if (!provenAnswer || !request.secretConfirmed || request.secretHash == null) return false;
        try {
            PushInstallationSecret.Item current = itemAtTarget(request.url, run);
            return current != null && current.confirmed && request.secretHash.equals(current.hash());
        } catch (BindingException error) {
            return false;
        }
    }

    private boolean attemptStillNames(JSONObject s, String key, Outgoing request) {
        JSONObject expected;
        if (key.startsWith(REMOVE_KEY)) {
            expected = removeOf(s, key);
        } else {
            String[] parts = key.split(":");
            if (parts.length != 3) return false;
            try {
                JSONObject active = s.optJSONObject("active");
                JSONObject prefs = active == null ? null : users(s).optJSONObject(active.optString("userId"));
                if (active == null || active.optLong("incarnation") != Long.parseLong(parts[1]) || prefs == null ||
                    prefs.optLong("prefSeq") != Long.parseLong(parts[2]) || !prefs.optBoolean("dirty")) return false;
            } catch (NumberFormatException error) {
                return false;
            }
            expected = s.optJSONObject("prefs");
        }
        if (expected == null) return false;
        try {
            JSONObject binding = new JSONObject(request.body).optJSONObject("binding");
            // A remove is signed afresh at each send: its stamp alone names it.
            return binding != null && expected.optString("stamp", "").equals(binding.optString("stamp", null)) &&
                (key.startsWith(REMOVE_KEY) || expected.optString("signature", "").equals(binding.optString("signature", null)));
        } catch (JSONException error) {
            return false;
        }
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
        // For a build that sends the row's signature as stored, after a
        // downgrade; this one signs the stamp again at each send.
        put(remove, "signature", signed[1]);
        put(remove, "attempts", 0);
        if (staged != null && staged.has("bearer")) put(remove, "bearer", staged.optString("bearer"));
        s.remove("staged");
        // Every close stays until its own answer settles it.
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

    /**
     * The binding for the journaled `stamp`, which sendable has matched to its
     * row: its exact bytes signed now by the installation's key, and carrying
     * that key. The row's stored signature is never sent. A key replaced since
     * the close signs it, and authn's digest and revision are the stamp's. A
     * signature the attached key does not verify is not sent.
     */
    private JSONObject signedNow(String stamp, JSONObject s) throws BindingException {
        byte[] bytes;
        try {
            bytes = Base64.getUrlDecoder().decode(stamp);
        } catch (IllegalArgumentException error) {
            throw new BindingException("the remove stamp is unreadable");
        }
        String installationId = s.optString("installationId");
        String publicKey = keys.publicKey(installationId);
        byte[] signature = keys.sign(installationId, bytes);
        if (!verifies(publicKey, bytes, signature)) throw new BindingException("the installation key changed while signing");
        JSONObject envelope = new JSONObject();
        put(envelope, "stamp", stamp);
        put(envelope, "signature", base64url(signature));
        put(envelope, "publicKey", publicKey);
        return envelope;
    }

    private static boolean verifies(String publicKey, byte[] bytes, byte[] signature) {
        try {
            java.security.PublicKey key = java.security.KeyFactory.getInstance("EC")
                .generatePublic(new java.security.spec.X509EncodedKeySpec(Base64.getDecoder().decode(publicKey)));
            java.security.Signature verifier = java.security.Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(key);
            verifier.update(bytes);
            return verifier.verify(signature);
        } catch (java.security.GeneralSecurityException | IllegalArgumentException error) {
            return false;
        }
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

    private static boolean stampMatches(String stamp, String origin, String installationId) {
        return stampFields(stamp, origin, installationId) != null;
    }

    /**
     * Whether `remove`'s stamp is that remove's own: a remove of the row's
     * incarnation and revision, for `origin` and `installationId`. These are
     * the only bytes signed at send.
     */
    private static boolean removeStampMatches(JSONObject remove, String origin, String installationId) {
        JSONObject fields = stampFields(remove.optString("stamp", null), origin, installationId);
        return fields != null && "remove".equals(fields.optString("kind", null)) &&
            sameLong(fields, remove, "incarnation") && sameLong(fields, remove, "revision");
    }

    private static JSONObject stampFields(String stamp, String origin, String installationId) {
        if (stamp == null || origin == null || installationId == null) return null;
        try {
            JSONObject fields = new JSONObject(new String(Base64.getUrlDecoder().decode(stamp), StandardCharsets.UTF_8));
            return origin.equals(fields.optString("origin", null)) && installationId.equals(fields.optString("installationId", null)) ? fields : null;
        } catch (IllegalArgumentException | JSONException error) {
            return null;
        }
    }

    private static boolean sameLong(JSONObject a, JSONObject b, String name) {
        Object left = a.opt(name);
        Object right = b.opt(name);
        return left instanceof Number && right instanceof Number && ((Number) left).longValue() == ((Number) right).longValue();
    }

    // ---------------------------------------------------------------- state

    /** Whether `active` is a login bound at the endpoint this process booted for. */
    private static boolean atEndpoint(JSONObject s, JSONObject active) {
        return active != null && active.optString("origin", "").equals(s.optString("origin", null));
    }

    private String authorizedOrigin(JSONObject s) {
        String current = s.optString("origin", null);
        if (debugBuild && current != null && isLocalHttp(current)) return current;
        return trustedOrigin != null && trustedOrigin.equals(current) ? trustedOrigin : null;
    }

    private JSONObject[] prefsDue(JSONObject s) {
        // A credential change native has not recorded yet may close this
        // login: no edit goes for it until that change is recorded.
        if (pendingTransition != null) return null;
        JSONObject active = s.optJSONObject("active");
        if (!atEndpoint(s, active) || authorizedOrigin(s) == null || active.optString("origin").equals(prefsStoppedOrigin)) return null;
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
        return lastCommitSeq > 0 ? prefsDue(s) : null;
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

    /** Where the journaled remove `key` names is in removes(s), or -1. */
    private static int removeIndex(JSONObject s, String key) {
        String requestId = key.substring(REMOVE_KEY.length());
        JSONArray removes = removes(s);
        for (int i = 0; i < removes.length(); i++) {
            if (requestId.equals(removes.optJSONObject(i).optString("requestId"))) return i;
        }
        return -1;
    }

    private static JSONObject removeOf(JSONObject s, String key) {
        int index = removeIndex(s, key);
        return index < 0 ? null : removes(s).optJSONObject(index);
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
                    Object installationId = read.opt("installationId");
                    if (!(installationId instanceof String) || !UUID.fromString((String) installationId).toString().equals(installationId)) read = null;
                } catch (JSONException | IllegalArgumentException error) {
                    read = null;
                }
            }
            if (read != null) {
                committed = read.toString();
            } else if (bytes == null) {
                // A missing file is a new installation with its own id and key.
                JSONObject fresh = new JSONObject();
                put(fresh, "installationId", UUID.randomUUID().toString());
                save(fresh);
            } else {
                throw new BindingException("the push binding state is unreadable");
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
