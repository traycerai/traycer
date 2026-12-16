package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.security.KeyPairGenerator;
import java.security.KeyStoreSpi;
import java.security.Provider;
import java.security.SecureRandom;
import java.security.Security;
import java.security.UnrecoverableKeyException;
import java.security.cert.Certificate;
import java.security.spec.AlgorithmParameterSpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.crypto.KeyGeneratorSpi;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * The installation item over its real storage code (PushInstallationSecret on
 * PushBindingAndroid.KeystoreKeys), with only the platform's "AndroidKeyStore"
 * provider replaced by one a test can make return null, throw or lose a key.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 26)
public class PushBindingKeystoreTest {

    private static final String ORIGIN = "https://authn.example.test";
    private static final String INSTALLATION_ID = "installation-keystore-test";
    private static final String ITEM_PREFIX = "push-installation-secret-";

    /** What the fake Keystore holds and what it was asked, reset for every test. */
    private static final class Store {

        final Map<String, Key> keys = new HashMap<>();
        final Set<String> answersNull = new HashSet<>();
        /** Keys whose next read alone answers null. */
        final Set<String> answersNullOnce = new HashSet<>();
        /** Reads of a key that still answer null, counted down on each read. */
        final Map<String, Integer> nullsRemaining = new HashMap<>();
        final Map<String, Exception> failures = new HashMap<>();
        final Set<String> deleted = new HashSet<>();
        /** One {instance, alias} per getKey, in order. */
        final List<String[]> reads = new ArrayList<>();
        int loads;
    }

    private static Store store = new Store();

    public static final class FakeProvider extends Provider {

        public FakeProvider() {
            super("AndroidKeyStore", 1.0, "test Keystore");
            put("KeyStore.AndroidKeyStore", FakeKeyStore.class.getName());
            put("KeyGenerator.AES", FakeAesGenerator.class.getName());
        }
    }

    public static final class FakeKeyStore extends KeyStoreSpi {

        @Override
        public Key engineGetKey(String alias, char[] password) throws UnrecoverableKeyException {
            store.reads.add(new String[] {Integer.toString(System.identityHashCode(this)), alias});
            Exception failure = store.failures.get(alias);
            if (failure instanceof UnrecoverableKeyException) throw (UnrecoverableKeyException) failure;
            if (failure instanceof RuntimeException) throw (RuntimeException) failure;
            Integer nulls = store.nullsRemaining.get(alias);
            if (nulls != null && nulls > 0) {
                store.nullsRemaining.put(alias, nulls - 1);
                return null;
            }
            if (store.answersNullOnce.remove(alias) || store.answersNull.contains(alias)) return null;
            return store.keys.get(alias);
        }

        @Override
        public boolean engineContainsAlias(String alias) {
            return store.keys.containsKey(alias);
        }

        @Override
        public void engineDeleteEntry(String alias) {
            store.deleted.add(alias);
            store.keys.remove(alias);
        }

        @Override
        public Enumeration<String> engineAliases() {
            return Collections.enumeration(new ArrayList<>(store.keys.keySet()));
        }

        @Override
        public void engineLoad(InputStream stream, char[] password) {
            store.loads++;
        }

        @Override
        public int engineSize() {
            return store.keys.size();
        }

        @Override
        public boolean engineIsKeyEntry(String alias) {
            return store.keys.containsKey(alias);
        }

        @Override
        public Certificate[] engineGetCertificateChain(String alias) {
            return null;
        }

        @Override
        public Certificate engineGetCertificate(String alias) {
            return null;
        }

        @Override
        public Date engineGetCreationDate(String alias) {
            return null;
        }

        @Override
        public void engineSetKeyEntry(String alias, Key key, char[] password, Certificate[] chain) {
            store.keys.put(alias, key);
        }

        @Override
        public void engineSetKeyEntry(String alias, byte[] key, Certificate[] chain) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void engineSetCertificateEntry(String alias, Certificate cert) {
            throw new UnsupportedOperationException();
        }

        @Override
        public boolean engineIsCertificateEntry(String alias) {
            return false;
        }

        @Override
        public String engineGetCertificateAlias(Certificate cert) {
            return null;
        }

        @Override
        public void engineStore(OutputStream stream, char[] password) {}
    }

    public static final class FakeAesGenerator extends KeyGeneratorSpi {

        private String alias;

        @Override
        protected void engineInit(SecureRandom random) {
            throw new UnsupportedOperationException();
        }

        @Override
        protected void engineInit(AlgorithmParameterSpec params, SecureRandom random) {
            alias = ((KeyGenParameterSpec) params).getKeystoreAlias();
        }

        @Override
        protected void engineInit(int keySize, SecureRandom random) {
            throw new UnsupportedOperationException();
        }

        @Override
        protected SecretKey engineGenerateKey() {
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            SecretKey key = new SecretKeySpec(bytes, "AES");
            store.keys.put(alias, key);
            return key;
        }
    }

    private interface Arrange {
        void run() throws Exception;
    }

    private Provider platformProvider;
    private PushBindingStoreTest.MemorySecretDisks disks;
    private PushBindingAndroid.KeystoreKeys keys;
    private PushInstallationSecret secrets;

    @Before
    public void installTheFakeKeystore() {
        store = new Store();
        platformProvider = Security.getProvider("AndroidKeyStore");
        Security.removeProvider("AndroidKeyStore");
        Security.addProvider(new FakeProvider());
        disks = new PushBindingStoreTest.MemorySecretDisks();
        keys = new PushBindingAndroid.KeystoreKeys();
        secrets = new PushInstallationSecret(disks, keys);
    }

    @After
    public void restoreThePlatformKeystore() {
        Security.removeProvider("AndroidKeyStore");
        if (platformProvider != null) Security.addProvider(platformProvider);
    }

    private String itemId() {
        return new String(disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes, StandardCharsets.UTF_8);
    }

    private String itemScope() {
        return disks.scope(ORIGIN, INSTALLATION_ID) + "-" + itemId();
    }

    private String itemAlias() {
        return ITEM_PREFIX + itemScope();
    }

    private static String controlAlias() {
        return "push-binding-key-" + INSTALLATION_ID;
    }

    private void holdTheSigningKey() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(256);
        store.keys.put(controlAlias(), generator.generateKeyPair().getPrivate());
    }

    private PushInstallationSecret.Item confirmedItem() throws Exception {
        PushInstallationSecret.Item item = secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false);
        assertTrue(secrets.confirm(ORIGIN, INSTALLATION_ID, item.hash(), item.hash()));
        return item;
    }

    private boolean readControl() {
        for (String[] read : store.reads) if (read[1].equals(controlAlias())) return true;
        return false;
    }

    /** Modern Android: the item's key is genuinely gone while the Keystore still reads the signing key. */
    @Test
    @Config(sdk = 36)
    public void aMissingItemKeyIsReplacedWhenTheSameKeystoreStillReadsTheSigningKey() throws Exception {
        PushInstallationSecret.Item original = confirmedItem();
        holdTheSigningKey();
        String oldAlias = itemAlias();
        String oldId = itemId();
        byte[] oldPointer = disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        store.keys.remove(oldAlias);

        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false);

        assertFalse(replacement.confirmed);
        assertFalse(original.header().equals(replacement.header()));
        assertFalse(Arrays.equals(oldPointer, disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertTrue(store.deleted.contains(oldAlias));
        assertNull(disks.byScope.get(disks.scope(ORIGIN, INSTALLATION_ID) + "-" + oldId));
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));
        assertTrue(replacement.header().equals(secrets.read(ORIGIN, INSTALLATION_ID).header()));
    }

    /**
     * Android 8-11 cannot tell a failed lookup from a gone key: a readable
     * control between two item-key nulls fails the attempt and keeps everything.
     */
    @Test
    public void twoItemKeyNullsAroundAReadableControlFailRetryablyAndKeepTheItem() throws Exception {
        PushInstallationSecret.Item original = confirmedItem();
        holdTheSigningKey();
        String alias = itemAlias();
        byte[] pointerBefore = disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        byte[] ciphertextBefore = disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        store.nullsRemaining.put(alias, 2);
        store.reads.clear();

        assertThrows(PushBindingStore.AmbiguousKeyException.class,
            () -> secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false));

        List<String> touched = new ArrayList<>();
        for (String[] read : store.reads) if (read[1].equals(alias) || read[1].equals(controlAlias())) touched.add(read[1]);
        assertEquals(Arrays.asList(alias, controlAlias(), alias), touched);
        assertTrue(store.deleted.isEmpty());
        assertTrue(store.keys.containsKey(alias));
        assertTrue(Arrays.equals(pointerBefore, disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertTrue(Arrays.equals(ciphertextBefore, disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));

        // Both nulls are spent: the next read opens the same confirmed item.
        PushInstallationSecret.Item later = secrets.read(ORIGIN, INSTALLATION_ID);
        assertEquals(original.hash(), later.hash());
        assertTrue(later.confirmed);
    }

    @Test
    public void theControlIsReadFromTheSameKeystoreInstanceRightAfterTheTarget() throws Exception {
        confirmedItem();
        holdTheSigningKey();
        store.answersNull.add(itemAlias());
        String sealed = new String(disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes, StandardCharsets.UTF_8);
        String scope = itemScope();
        store.reads.clear();
        store.loads = 0;

        assertThrows(PushBindingStore.AmbiguousKeyException.class,
            () -> keys.openInstallation(INSTALLATION_ID, scope, sealed));

        // Target, control, then the target once more, all on the one instance.
        assertEquals(1, store.loads);
        assertEquals(3, store.reads.size());
        assertEquals(ITEM_PREFIX + scope, store.reads.get(0)[1]);
        assertEquals(controlAlias(), store.reads.get(1)[1]);
        assertEquals(ITEM_PREFIX + scope, store.reads.get(2)[1]);
        assertEquals(store.reads.get(0)[0], store.reads.get(1)[0]);
        assertEquals(store.reads.get(0)[0], store.reads.get(2)[0]);
    }

    /** The item's key reads null and `arrange` leaves the control unproven: the attempt fails and everything is kept. */
    private void assertAnUnprovenControlKeepsTheItemAndItsKey(Arrange arrange) throws Exception {
        PushInstallationSecret.Item original = confirmedItem();
        byte[] pointerBefore = disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        byte[] ciphertextBefore = disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        String alias = itemAlias();
        store.answersNull.add(alias);
        arrange.run();
        store.reads.clear();

        Exception failure = assertThrows(PushBindingStore.BindingException.class,
            () -> secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false));

        assertFalse(failure instanceof PushBindingStore.UnusableSecretException);
        assertFalse(failure instanceof PushBindingStore.AmbiguousKeyException);
        int itemReads = 0;
        for (String[] read : store.reads) if (read[1].equals(alias)) itemReads++;
        // An unproven control ends the attempt: the item key is not asked again.
        assertEquals(1, itemReads);
        assertTrue(store.deleted.isEmpty());
        assertTrue(store.keys.containsKey(alias));
        assertTrue(Arrays.equals(pointerBefore, disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertTrue(Arrays.equals(ciphertextBefore, disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));

        // The next edge: the Keystore answers again and the same item opens.
        store.answersNull.clear();
        store.failures.clear();
        PushInstallationSecret.Item later = secrets.read(ORIGIN, INSTALLATION_ID);
        assertTrue(original.header().equals(later.header()));
        assertTrue(later.confirmed);
    }

    @Test
    public void aMissingSigningKeyLeavesAnItemWhoseKeyReadsNullIntact() throws Exception {
        assertAnUnprovenControlKeepsTheItemAndItsKey(() -> {});
    }

    @Test
    public void aSigningKeyThatReadsNullLeavesAnItemWhoseKeyReadsNullIntact() throws Exception {
        assertAnUnprovenControlKeepsTheItemAndItsKey(() -> {
            holdTheSigningKey();
            store.answersNull.add(controlAlias());
        });
    }

    @Test
    public void aSigningKeyReadThatThrowsLeavesAnItemWhoseKeyReadsNullIntact() throws Exception {
        assertAnUnprovenControlKeepsTheItemAndItsKey(() -> {
            holdTheSigningKey();
            store.failures.put(controlAlias(), new IllegalStateException("synthetic keystore daemon outage"));
        });
    }

    @Test
    public void aControlThatIsNotAPrivateKeyLeavesAnItemWhoseKeyReadsNullIntact() throws Exception {
        assertAnUnprovenControlKeepsTheItemAndItsKey(
            () -> store.keys.put(controlAlias(), new SecretKeySpec(new byte[32], "AES"))
        );
    }

    /** The item key's failure is classified exactly as `expected`, never reads the control, and keeps everything. */
    private void assertAnItemKeyFailureIsClassifiedAs(Class<? extends PushBindingStore.BindingException> expected, Exception failure)
        throws Exception {
        confirmedItem();
        holdTheSigningKey();
        store.failures.put(itemAlias(), failure);
        store.reads.clear();

        Exception thrown = assertThrows(PushBindingStore.BindingException.class,
            () -> secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false));

        assertEquals(expected, thrown.getClass());
        assertFalse(readControl());
        assertTrue(store.deleted.isEmpty());
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));
    }

    private static UnrecoverableKeyException unrecoverableBecauseOf(Throwable cause) {
        UnrecoverableKeyException error = new UnrecoverableKeyException("synthetic");
        error.initCause(cause);
        return error;
    }

    @Test
    public void aBareUnrecoverableItemKeyIsDefinitive() throws Exception {
        assertAnItemKeyFailureIsClassifiedAs(PushBindingStore.DefinitiveKeyException.class,
            new UnrecoverableKeyException("synthetic"));
    }

    @Test
    public void anUnrecoverableItemKeyCausedByAnInvalidationIsDefinitive() throws Exception {
        assertAnItemKeyFailureIsClassifiedAs(PushBindingStore.DefinitiveKeyException.class,
            unrecoverableBecauseOf(new KeyPermanentlyInvalidatedException()));
    }

    @Test
    public void anUnrecoverableItemKeyCausedByATimeoutStaysTransient() throws Exception {
        assertAnItemKeyFailureIsClassifiedAs(PushBindingStore.BindingException.class,
            unrecoverableBecauseOf(new IOException("synthetic keystore timeout")));
    }

    @Test
    public void aKeystoreServiceFailureOnTheItemKeyStaysTransient() throws Exception {
        assertAnItemKeyFailureIsClassifiedAs(PushBindingStore.BindingException.class,
            new IllegalStateException("synthetic keystore daemon outage"));
    }

    @Test
    public void aChangedCiphertextFailingTheGcmTagIsDefinitiveWhileMalformedEncodingStaysUnusable() throws Exception {
        confirmedItem();
        String scope = itemScope();
        String sealed = new String(disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes, StandardCharsets.UTF_8);
        int colon = sealed.indexOf(':');
        byte[] ciphertext = Base64.getDecoder().decode(sealed.substring(colon + 1));
        ciphertext[ciphertext.length - 1] ^= 1;
        String flipped = sealed.substring(0, colon + 1) + Base64.getEncoder().encodeToString(ciphertext);

        assertThrows(PushBindingStore.DefinitiveKeyException.class, () -> keys.openInstallation(INSTALLATION_ID, scope, flipped));
        assertThrows(PushBindingStore.UnusableSecretException.class,
            () -> keys.openInstallation(INSTALLATION_ID, scope, sealed.substring(0, colon + 1) + "***"));
        assertTrue(store.deleted.isEmpty());
    }

    @Test
    public void withNoSealedItemTheItemIsCreatedWithoutAnyControl() throws Exception {
        assertNull(secrets.read(ORIGIN, INSTALLATION_ID));
        assertEquals(0, store.loads);

        PushInstallationSecret.Item created = secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false);

        assertNotNull(created);
        assertFalse(created.confirmed);
        assertFalse(readControl());
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));
    }

    @Test
    public void aPointerWhoseItemFileIsAbsentIsReplacedWithoutAnyControl() throws Exception {
        PushInstallationSecret.Item original = confirmedItem();
        disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes = null;
        store.reads.clear();

        PushInstallationSecret.Item replacement = secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false);

        assertFalse(replacement.confirmed);
        assertFalse(original.header().equals(replacement.header()));
        assertFalse(readControl());
    }

    @Test
    public void anItemKeyThatReadsNullOnceThenReadsAgainKeepsTheExistingItem() throws Exception {
        PushInstallationSecret.Item original = confirmedItem();
        holdTheSigningKey();
        byte[] pointerBefore = disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        byte[] ciphertextBefore = disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes.clone();
        String alias = itemAlias();
        store.answersNullOnce.add(alias);
        store.reads.clear();

        PushInstallationSecret.Item kept = secrets.getOrCreate(ORIGIN, INSTALLATION_ID, false);

        assertTrue(original.header().equals(kept.header()));
        assertTrue(kept.confirmed);
        assertTrue(store.deleted.isEmpty());
        assertTrue(Arrays.equals(pointerBefore, disks.pointerForIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertTrue(Arrays.equals(ciphertextBefore, disks.forIdentity(ORIGIN, INSTALLATION_ID).bytes));
        assertEquals(1, disks.itemFiles(ORIGIN, INSTALLATION_ID));
        int itemReads = 0;
        for (String[] read : store.reads) if (read[1].equals(alias)) itemReads++;
        assertEquals(2, itemReads);
    }
}
