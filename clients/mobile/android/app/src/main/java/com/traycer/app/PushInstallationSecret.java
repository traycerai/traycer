package com.traycer.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import org.json.JSONException;
import org.json.JSONObject;

/** A device-only, atomically written Keystore-wrapped secret and its confirmation state. */
final class PushInstallationSecret {
    private static final ReentrantLock LOCK = new ReentrantLock(true);
    private static final int SWEEP_LIMIT = 1;
    private static final int READ_LIMIT = 8;

    static final class Item {
        private final byte[] secret;
        final boolean confirmed;

        Item(byte[] secret, boolean confirmed) {
            this.secret = secret.clone();
            this.confirmed = confirmed;
        }

        String header() {
            return Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
        }

        String hash() throws PushBindingStore.BindingException {
            try {
                byte[] digest = MessageDigest.getInstance("SHA-256").digest(secret);
                StringBuilder out = new StringBuilder(64);
                for (byte value : digest) out.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
                return out.toString();
            } catch (NoSuchAlgorithmException error) {
                throw new PushBindingStore.BindingException("installation hash unavailable");
            }
        }
    }

    interface DiskFactory {
        PushBindingStore.Disk forScope(String scope);

        default List<String> candidates() throws IOException {
            return Collections.emptyList();
        }

        default void deleteCandidate(String candidate) throws IOException {}

        default void deletePointerStaging(String scope) throws IOException {}
    }

    private final DiskFactory disks;
    private final PushBindingStore.Keys keys;
    // A good read breaks the streak even when its counter file is temporarily
    // unwritable. Keep that reset until the next successful clear or charge.
    private final Set<String> pendingClears = new HashSet<>();

    PushInstallationSecret(DiskFactory disks, PushBindingStore.Keys keys) {
        this.disks = disks;
        this.keys = keys;
    }

    private static String scope(String origin, String installationId) throws PushBindingStore.BindingException {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest((origin + "\0" + installationId).getBytes(StandardCharsets.UTF_8));
            StringBuilder out = new StringBuilder(64);
            for (byte value : digest) out.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
            return out.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new PushBindingStore.BindingException("installation scope unavailable");
        }
    }

    private String pointer(String scope) throws PushBindingStore.BindingException {
        byte[] bytes;
        try {
            bytes = disks.forScope(scope + "-pointer").read();
        } catch (IOException | RuntimeException error) {
            throw new PushBindingStore.BindingException("installation item unavailable");
        }
        if (bytes == null) return null;
        String id = new String(bytes, StandardCharsets.UTF_8);
        if (!id.matches("[0-9a-f]{32}")) throw new PushBindingStore.UnusableSecretException("installation pointer is corrupt");
        return id;
    }

    static final class PublicationUncertainException extends PushBindingStore.BindingException {
        PublicationUncertainException() {
            super("installation pointer could not be verified");
        }
    }

    /** A job cannot safely keep retrying if it cannot persist its attempt count. */
    static class ReadBudgetException extends PushBindingStore.BindingException {
        ReadBudgetException() {
            super("installation item unavailable");
        }
    }

    /** Only an exhausted budget stops the bridge's bounded registration retries. */
    static final class ReadPausedException extends ReadBudgetException {
        final boolean repair;

        ReadPausedException(boolean repair) {
            this.repair = repair;
        }
    }

    /** Separate from the send counters, which a new boot or a foreground stay resets. */
    private static final class ReadBudget {
        final PushBindingStore.Disk disk;
        final PushBindingStore.Disk reset;
        String revision;
        String item;
        int failures;
        int repairStreak;
        String staged;
        String replacement;
        int stagedStreak;

        ReadBudget(DiskFactory disks, String scope) throws PushBindingStore.BindingException {
            disk = disks.forScope("reads-" + scope);
            reset = disks.forScope("read-reset-" + scope);
            try {
                byte[] bytes = disk.read();
                if (bytes == null || bytes.length == 0) return;
                JSONObject status = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                revision = status.optString("revision", "legacy");
                item = status.optString("item", null);
                failures = status.getInt("failures");
                // Keep the stored field name so a pending repair survives an upgrade.
                repairStreak = status.getInt("ambiguous");
                staged = status.optString("staged", null);
                replacement = status.optString("replacement", null);
                stagedStreak = status.has("stagedStreak") ? status.getInt("stagedStreak") : 0;
                if (failures < 0 || failures > READ_LIMIT || repairStreak < 0 || repairStreak > failures ||
                    stagedStreak < 0 || stagedStreak > READ_LIMIT || (staged == null && stagedStreak != 0) ||
                    (replacement != null && (staged != null || !replacement.matches("[0-9a-f]{32}"))) ||
                    (item != null && !item.matches("[0-9a-f]{32}")) ||
                    (staged != null && (item == null || repairStreak != READ_LIMIT || !staged.matches("[0-9a-f]{32}")))) {
                    throw new ReadBudgetException();
                }
                if (staged == null || stagedStreak > 0) {
                    byte[] marker = reset.read();
                    if (marker != null) {
                        String value = new String(marker, StandardCharsets.UTF_8);
                        if (revision.equals(value)) {
                            // The read did not record an outcome. Keep its
                            // attempt budget but never extend the old streak.
                            if (staged == null) repairStreak = 0;
                            else stagedStreak = 0;
                        } else if (staged == null && failures < READ_LIMIT && ("clear-" + revision).equals(value)) {
                            repairStreak = 0;
                            failures = 0;
                        }
                    }
                }
            } catch (IOException | JSONException error) {
                throw new ReadBudgetException();
            }
        }

        // Disarm a qualifying streak before opening the key. A new budget
        // write gets a different revision, so the marker cannot affect it.
        void beginRead() throws ReadBudgetException {
            if ((staged == null ? repairStreak : stagedStreak) == 0) return;
            try {
                reset.write(revision.getBytes(StandardCharsets.UTF_8));
            } catch (IOException error) {
                throw new ReadBudgetException();
            }
        }

        void save() throws ReadBudgetException {
            try {
                JSONObject status = new JSONObject();
                revision = UUID.randomUUID().toString();
                status.put("revision", revision);
                status.put("item", item);
                status.put("failures", failures);
                status.put("ambiguous", repairStreak);
                status.put("staged", staged);
                status.put("replacement", replacement);
                status.put("stagedStreak", stagedStreak);
                disk.write(status.toString().getBytes(StandardCharsets.UTF_8));
            } catch (IOException | JSONException error) {
                throw new ReadBudgetException();
            }
        }

        void recordStagedStreak(int next) throws ReadBudgetException {
            if (stagedStreak == next) return;
            stagedStreak = next;
            save();
        }

        void discardObsolete() {
            try {
                clear();
            } catch (ReadBudgetException ignored) {
                // The next lookup will verify the new pointer again.
            }
            revision = item = staged = replacement = null;
            failures = repairStreak = stagedStreak = 0;
        }

        void clear() throws ReadBudgetException {
            if (revision == null) return;
            try {
                disk.write(new byte[0]);
            } catch (IOException error) {
                throw new ReadBudgetException();
            }
        }
    }

    private ReadBudget reads(String scope) throws PushBindingStore.BindingException {
        ReadBudget reads = new ReadBudget(disks, scope);
        // The durable pointer is the commit point. A crash can leave the previous
        // item's exhausted budget behind after the confirmed successor went live.
        if (reads.failures >= READ_LIMIT && (reads.item != null || reads.replacement != null)) {
            String id;
            try {
                id = pointer(scope);
            } catch (PushBindingStore.UnusableSecretException corrupt) {
                // Only authenticated registration can see the staged item.
                // Its exact acknowledgement can restore a lost pointer.
                return reads;
            } catch (PushBindingStore.BindingException error) {
                if (reads.staged == null) return reads;
                throw new ReadBudgetException();
            }
            if (reads.replacement != null && !reads.replacement.equals(id)) return reads;
            if (id == null || id.equals(reads.item)) return reads;
            if (reads.staged != null && !reads.staged.equals(id)) throw new ReadPausedException(false);
            // The durable pointer supersedes this record. A failed cleanup
            // must not assign the old item's pause to the published item.
            reads.discardObsolete();
            return reads;
        }
        return reads;
    }

    boolean paused(String origin, String installationId) {
        LOCK.lock();
        try {
            return reads(scope(origin, installationId)).failures >= READ_LIMIT;
        } catch (PushBindingStore.BindingException error) {
            return true;
        } finally {
            LOCK.unlock();
        }
    }

    Item readForJob(String origin, String installationId, PushBindingStore.Run run) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            String scope = scope(origin, installationId);
            // Eligibility, preparation and the final scan must agree even if
            // persisting a failure changed its disposition to paused.
            if (run != null) {
                PushBindingStore.BindingException prior = run.failedReads.get(scope);
                if (prior != null) throw prior;
            }
            try {
                return readCurrent(origin, installationId, scope, reads(scope), run == null, false);
            } catch (PushBindingStore.BindingException error) {
                if (run != null) run.failedReads.put(scope, error);
                throw error;
            }
        } finally {
            LOCK.unlock();
        }
    }

    private Item readCurrent(String origin, String installationId, String scope, ReadBudget reads, boolean registration,
            boolean probe) throws PushBindingStore.BindingException {
        if (reads.failures >= READ_LIMIT && (!probe || reads.staged != null)) {
            throw new ReadPausedException(reads.repairStreak == READ_LIMIT);
        }
        reads.beginRead();
        String id = null;
        Item item;
        try {
            id = pointer(scope);
            item = id == null ? null : openItem(origin, installationId, scope, id);
        } catch (PushBindingStore.BindingException error) {
            if (pendingClears.contains(scope) || (id != null && reads.item != null && !id.equals(reads.item))) {
                reads.failures = 0;
                reads.repairStreak = 0;
            }
            reads.replacement = null;
            reads.item = id;
            reads.failures = Math.min(READ_LIMIT, reads.failures + 1);
            reads.repairStreak = nextStreak(reads.repairStreak, error);
            reads.save();
            pendingClears.remove(scope);
            if (registration && error instanceof PushBindingStore.UnusableSecretException) throw error;
            if (reads.failures >= READ_LIMIT) throw new ReadPausedException(reads.repairStreak == READ_LIMIT);
            throw error;
        }
        try {
            reads.clear();
            pendingClears.remove(scope);
        } catch (ReadBudgetException error) {
            // Keep an already-open item usable. A later read retries the
            // clear, but a probe cannot lift a persisted pause until it saves.
            if (reads.failures >= READ_LIMIT) throw error;
            try {
                reads.reset.write(("clear-" + reads.revision).getBytes(StandardCharsets.UTF_8));
            } catch (IOException unavailable) {
                pendingClears.add(scope);
            }
        }
        return item;
    }

    private static int nextStreak(int streak, PushBindingStore.BindingException error) {
        return error instanceof PushBindingStore.AmbiguousKeyException || error instanceof PushBindingStore.DefinitiveKeyException
            ? Math.min(READ_LIMIT, streak + 1) : 0;
    }

    /** A candidate has its own streak. Neither its recovery nor its loss unpauses the live item. */
    private Item openStaged(String origin, String installationId, String scope, ReadBudget reads)
            throws PushBindingStore.BindingException {
        if (reads.stagedStreak == READ_LIMIT) {
            // The last failure may have been observed during acknowledgement.
            throw new PushBindingStore.UnusableSecretException("installation candidate is unavailable");
        }
        reads.beginRead();
        Item item;
        try {
            item = openItem(origin, installationId, scope, reads.staged);
        } catch (PushBindingStore.BindingException error) {
            reads.recordStagedStreak(nextStreak(reads.stagedStreak, error));
            if (reads.stagedStreak < READ_LIMIT) throw error;
            throw new PushBindingStore.UnusableSecretException("installation candidate is unavailable");
        }
        reads.recordStagedStreak(0);
        return item;
    }

    private Item openItem(String origin, String installationId, String scope, String id) throws PushBindingStore.BindingException {
        byte[] bytes;
        try {
            bytes = disks.forScope(scope + "-" + id).read();
        } catch (IOException error) {
            throw new PushBindingStore.BindingException("installation item unavailable");
        }
        if (bytes == null) throw new PushBindingStore.UnusableSecretException("installation item is missing");
        String plain = keys.openInstallation(installationId, scope + "-" + id, new String(bytes, StandardCharsets.UTF_8));
        try {
            JSONObject value = new JSONObject(plain);
            if (!origin.equals(value.optString("origin", null)) || !installationId.equals(value.optString("installationId", null))) {
                throw new PushBindingStore.UnusableSecretException("installation item belongs to another scope");
            }
            String encoded = value.getString("secret");
            byte[] secret = Base64.getUrlDecoder().decode(encoded);
            if (secret.length != 32 || !Base64.getUrlEncoder().withoutPadding().encodeToString(secret).equals(encoded) ||
                !(value.get("confirmed") instanceof Boolean)) {
                throw new PushBindingStore.UnusableSecretException("installation item is corrupt");
            }
            return new Item(secret, value.getBoolean("confirmed"));
        } catch (JSONException | IllegalArgumentException error) {
            throw new PushBindingStore.UnusableSecretException("installation item is corrupt");
        }
    }

    Item getOrCreate(String origin, String installationId, boolean probe) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            String scope = scope(origin, installationId);
            ReadBudget reads = reads(scope);
            boolean stage = reads.staged != null;
            if (stage) {
                try {
                    return openStaged(origin, installationId, scope, reads);
                } catch (PushBindingStore.UnusableSecretException lost) {
                    // Keep the repair pending even for an explicit probe. Replace
                    // the dead candidate's id only once its successor is durable.
                }
            } else {
                try {
                    Item current = readCurrent(origin, installationId, scope, reads, true, probe);
                    if (current != null) return current;
                } catch (ReadPausedException error) {
                    if (!error.repair || reads.item == null || !reads.item.equals(pointer(scope))) throw error;
                    stage = true;
                } catch (PushBindingStore.UnusableSecretException error) {
                    // Definite corruption or permanent loss still permits immediate replacement.
                }
            }
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            Item fresh = new Item(bytes, false);
            String id = UUID.randomUUID().toString().replace("-", "");
            write(fresh, origin, installationId, scope, id, true);
            if (stage) {
                // Retain both candidates across a lost response. Only an exact echo moves the pointer.
                reads.staged = id;
                reads.stagedStreak = 0;
                reads.save();
            } else {
                promote(scope, id, reads);
            }
            return fresh;
        } finally {
            LOCK.unlock();
        }
    }

    private void promote(String scope, String id, ReadBudget reads) throws PushBindingStore.BindingException {
        // A corrupt pointer had no old ID to compare against on restart.
        // Record the intended replacement before publishing it.
        if (reads.item == null && reads.failures >= READ_LIMIT) {
            reads.replacement = id;
            reads.save();
        }
        try {
            disks.forScope(scope + "-pointer").write(id.getBytes(StandardCharsets.UTF_8));
        } catch (IOException error) {
            // A directory sync can fail after rename. The durable reader
            // syncs again before returning the published ID.
            if (!id.equals(reads.staged)) throw new PushBindingStore.BindingException("installation pointer could not be saved");
            String published;
            try {
                published = pointer(scope);
            } catch (PushBindingStore.BindingException unreadable) {
                throw new PublicationUncertainException();
            }
            if (!id.equals(published)) throw new PushBindingStore.BindingException("installation pointer could not be saved");
        }
        try {
            reads.clear();
        } catch (ReadBudgetException error) {
            // Publishing the confirmed candidate committed the repair. The
            // next read reconciles its marker and sweep can retire the old item.
            if (reads.staged == null) throw error;
            return;
        }
        if (reads.item != null && !reads.item.equals(id)) deleteCandidate(scope + "-" + reads.item);
    }

    /** Only registration can see an unconfirmed repair. Jobs still depend on the live pointer. */
    Item read(String origin, String installationId) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            String scope = scope(origin, installationId);
            ReadBudget reads = reads(scope);
            return reads.staged == null ? readCurrent(origin, installationId, scope, reads, true, false) :
                openStaged(origin, installationId, scope, reads);
        } finally {
            LOCK.unlock();
        }
    }

    /** Confirmation is durable only for the exact current secret named by the request and echo. */
    boolean confirm(String origin, String installationId, String sentHash, String echoedHash) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            if (sentHash == null || !sentHash.equals(echoedHash)) return false;
            String scope = scope(origin, installationId);
            ReadBudget reads = reads(scope);
            Item current = reads.staged == null ? readCurrent(origin, installationId, scope, reads, true, false) :
                openStaged(origin, installationId, scope, reads);
            if (current == null || !sentHash.equals(current.hash())) return false;
            Item confirmed = new Item(current.secret, true);
            if (reads.staged != null) {
                if (!current.confirmed) write(confirmed, origin, installationId, scope, reads.staged, false);
                promote(scope, reads.staged, reads);
            } else if (!current.confirmed) {
                writeExisting(confirmed, origin, installationId);
            }
            return true;
        } finally {
            LOCK.unlock();
        }
    }

    void unconfirm(String origin, String installationId, PushBindingStore.Run run) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            Item current = readForJob(origin, installationId, run);
            if (current != null && current.confirmed) writeExisting(new Item(current.secret, false), origin, installationId);
        } finally {
            LOCK.unlock();
        }
    }

    /** An unavailable directory, alias listing, or scope pointer never authorizes deletion. */
    void sweep() {
        final Set<String> candidates;
        LOCK.lock();
        try {
            try {
                candidates = new HashSet<>(disks.candidates());
                candidates.addAll(keys.installationCandidates());
            } catch (IOException | PushBindingStore.BindingException | RuntimeException error) {
                return;
            }
        } finally {
            LOCK.unlock();
        }
        List<String> ordered = new ArrayList<>(candidates);
        Collections.sort(ordered);
        Set<String> blockedScopes = new HashSet<>();
        for (int start = 0; start < ordered.size(); start += SWEEP_LIMIT) {
            LOCK.lock();
            try {
                int end = Math.min(start + SWEEP_LIMIT, ordered.size());
                for (int index = start; index < end; index++) {
                    String candidate = ordered.get(index);
                    boolean staging = candidate.matches("[0-9a-f]{64}-pointer-staging");
                    if (!staging && !candidate.matches("[0-9a-f]{64}-[0-9a-f]{32}")) continue;
                    String scope = candidate.substring(0, 64);
                    if (blockedScopes.contains(scope) || candidates.contains(scope + "-pointer-unreadable")) continue;
                    String current;
                    try {
                        current = pointer(scope);
                    } catch (PushBindingStore.BindingException error) {
                        blockedScopes.add(scope);
                        continue;
                    }
                    // A pointer seen in the successful listing but not readable is ambiguous.
                    if (current == null && candidates.contains(scope + "-pointer")) {
                        blockedScopes.add(scope);
                        continue;
                    }
                    if (staging) {
                        try {
                            disks.deletePointerStaging(scope);
                        } catch (IOException | RuntimeException error) {
                            // The next startup may retry an abandoned staging file.
                        }
                        continue;
                    }
                    String id = candidate.substring(65);
                    if (id.equals(current)) continue;
                    try {
                        ReadBudget budget = reads(scope);
                        if (budget.staged != null && (id.equals(budget.staged) || id.equals(budget.item))) continue;
                    } catch (PushBindingStore.BindingException error) {
                        blockedScopes.add(scope);
                        continue;
                    }
                    deleteCandidate(candidate);
                }
            } finally {
                LOCK.unlock();
            }
        }
    }

    private boolean deleteCandidate(String candidate) {
        try {
            keys.deleteInstallationCandidate(candidate);
            disks.deleteCandidate(candidate);
            return true;
        } catch (IOException | PushBindingStore.BindingException | RuntimeException error) {
            return false;
        }
    }

    private void writeExisting(Item item, String origin, String installationId) throws PushBindingStore.BindingException {
        String scope = scope(origin, installationId);
        String id = pointer(scope);
        if (id == null) throw new PushBindingStore.BindingException("installation item unavailable");
        write(item, origin, installationId, scope, id, false);
    }

    private void write(Item item, String origin, String installationId, String scope, String id, boolean fresh) throws PushBindingStore.BindingException {
        JSONObject value = new JSONObject();
        try {
            value.put("secret", item.header());
            value.put("confirmed", item.confirmed);
            value.put("origin", origin);
            value.put("installationId", installationId);
            String sealed = fresh ? keys.sealInstallationNew(scope + "-" + id, value.toString()) :
                keys.sealInstallation(scope + "-" + id, value.toString());
            disks.forScope(scope + "-" + id).write(sealed.getBytes(StandardCharsets.UTF_8));
        } catch (JSONException | IOException error) {
            throw new PushBindingStore.BindingException("installation item could not be saved");
        }
    }
}
