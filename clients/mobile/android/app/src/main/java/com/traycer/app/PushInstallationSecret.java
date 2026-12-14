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

    /**
     * Reading never replaces the item or its wrapping key.
     * UnusableSecretException when the stored item can never be read: its
     * pointer or plaintext is corrupt, its file or key is gone, or its bytes
     * fail authentication. Any other BindingException when it may read later.
     */
    Item read(String origin, String installationId) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            String scope = scope(origin, installationId);
            String id = pointer(scope);
            if (id == null) return null;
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
        } finally {
            LOCK.unlock();
        }
    }

    Item getOrCreate(String origin, String installationId) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            Item current;
            try {
                current = read(origin, installationId);
            } catch (PushBindingStore.UnusableSecretException error) {
                // Only an item that can never be read is replaced, and only by
                // the authenticated register that presents its successor. Any
                // other failure fails that register and keeps the item and its
                // key for the next attempt.
                current = null;
            }
            if (current != null) return current;
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            Item fresh = new Item(bytes, false);
            String scope = scope(origin, installationId);
            String previous;
            try {
                previous = pointer(scope);
            } catch (PushBindingStore.BindingException error) {
                previous = null;
            }
            String id = UUID.randomUUID().toString().replace("-", "");
            write(fresh, origin, installationId, scope, id, true);
            try {
                disks.forScope(scope + "-pointer").write(id.getBytes(StandardCharsets.UTF_8));
            } catch (IOException error) {
                throw new PushBindingStore.BindingException("installation pointer could not be saved");
            }
            if (previous != null && !previous.equals(id)) deleteCandidate(scope + "-" + previous);
            return fresh;
        } finally {
            LOCK.unlock();
        }
    }

    /** Confirmation is durable only for the exact current secret named by the request and echo. */
    boolean confirm(String origin, String installationId, String sentHash, String echoedHash) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            if (sentHash == null || !sentHash.equals(echoedHash)) return false;
            Item current = read(origin, installationId);
            if (current == null || !sentHash.equals(current.hash())) return false;
            if (!current.confirmed) writeExisting(new Item(current.secret, true), origin, installationId);
            return true;
        } finally {
            LOCK.unlock();
        }
    }

    void unconfirm(String origin, String installationId) throws PushBindingStore.BindingException {
        LOCK.lock();
        try {
            Item current = read(origin, installationId);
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
                    if (candidate.substring(65).equals(current)) continue;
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
