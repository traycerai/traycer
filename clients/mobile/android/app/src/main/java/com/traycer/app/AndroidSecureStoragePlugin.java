package com.traycer.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.security.Key;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PublicKey;
import java.security.cert.Certificate;
import java.security.interfaces.RSAPublicKey;
import javax.crypto.Cipher;

/** Android storage compatible with the previous plugin's RSA ciphertext, without its plaintext fallback. */
@CapacitorPlugin(name = "AndroidSecureStorage")
public class AndroidSecureStoragePlugin extends Plugin {
    private static final Object OWNER = new Object();

    private KeyStore store() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private String alias() {
        return getContext().getPackageName() + "_cap_sec";
    }

    private Certificate certificate(KeyStore store) throws Exception {
        Certificate certificate = store.getCertificate(alias());
        if (certificate != null && store.getKey(alias(), null) != null) return certificate;
        // Never replace a key when existing ciphertext may depend on it.
        if (!CheckedSecurePreferences.read(getContext()).isEmpty()) throw new IllegalStateException("secure storage unavailable");
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA", "AndroidKeyStore");
        generator.initialize(new KeyGenParameterSpec.Builder(alias(), KeyProperties.PURPOSE_DECRYPT)
            .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_PKCS1).build());
        generator.generateKeyPair();
        certificate = store.getCertificate(alias());
        if (certificate == null || store.getKey(alias(), null) == null) throw new IllegalStateException("secure storage unavailable");
        return certificate;
    }

    static byte[] encrypt(PublicKey key, byte[] data) throws Exception {
        int blockSize = ((((RSAPublicKey) key).getModulus().bitLength() + 7) / 8) - 11;
        Cipher cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        // Encrypt even an empty value, so it is distinguishable from invalid ciphertext.
        for (int at = 0; at < data.length || at == 0; at += blockSize) {
            byte[] block = cipher.doFinal(data, at, Math.min(blockSize, data.length - at));
            result.write(block, 0, block.length);
        }
        return result.toByteArray();
    }

    @PluginMethod
    public void keys(PluginCall call) {
        synchronized (OWNER) {
        try {
            java.util.Set<String> keys = CheckedSecurePreferences.read(getContext()).keySet();
            JSObject result = new JSObject();
            result.put("value", JSArray.from(keys.toArray(new String[0])));
            call.resolve(result);
        } catch (Exception error) { call.reject("secure storage unavailable", error); }
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        synchronized (OWNER) {
        String name = call.getString("key");
        try {
            Object stored = CheckedSecurePreferences.read(getContext()).get(name);
            if (stored != null && !(stored instanceof String)) throw new IllegalStateException("secure storage unavailable");
            String value = (String) stored;
            if (value == null) { call.reject("Item with given key does not exist"); return; }
            KeyStore store = store();
            Key key = store.getKey(alias(), null);
            Certificate certificate = store.getCertificate(alias());
            if (key == null || certificate == null || !(certificate.getPublicKey() instanceof RSAPublicKey)) {
                throw new IllegalStateException("secure storage unavailable");
            }
            int size = ((((RSAPublicKey) certificate.getPublicKey()).getModulus().bitLength() + 7) / 8);
            byte[] plain = InstallationContinuity.SecureStorageSignIn.decryptBlocks(key, Base64.decode(value, Base64.DEFAULT), size);
            JSObject result = new JSObject();
            result.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(result);
        } catch (Exception error) { call.reject("secure storage unavailable", error); }
        }
    }

    @PluginMethod
    public void set(PluginCall call) {
        synchronized (OWNER) {
        String name = call.getString("key");
        String value = call.getString("value");
        if (name == null || value == null) { call.reject("key and value required"); return; }
        try {
            Map<String, Object> values = CheckedSecurePreferences.read(getContext());
            PublicKey key = certificate(store()).getPublicKey();
            String ciphertext = Base64.encodeToString(encrypt(key, value.getBytes(StandardCharsets.UTF_8)), Base64.DEFAULT);
            values.put(name, ciphertext);
            CheckedSecurePreferences.write(getContext(), values);
            JSObject result = new JSObject();
            result.put("value", true);
            call.resolve(result);
        } catch (Exception error) { call.reject("secure storage unavailable", error); }
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        synchronized (OWNER) {
        String name = call.getString("key");
        if (name == null) { call.reject("key required"); return; }
        try {
            Map<String, Object> values = CheckedSecurePreferences.read(getContext());
            values.remove(name);
            CheckedSecurePreferences.write(getContext(), values);
            JSObject result = new JSObject();
            result.put("value", true);
            call.resolve(result);
        } catch (Exception error) { call.reject("secure storage unavailable", error); }
        }
    }
}
