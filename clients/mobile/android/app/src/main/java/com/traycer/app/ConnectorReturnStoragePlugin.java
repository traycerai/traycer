package com.traycer.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Private per-install storage accessible only through the main app bridge. */
@CapacitorPlugin(name = "ConnectorReturnStorage")
public class ConnectorReturnStoragePlugin extends Plugin {
    private static final String ALIAS = "traycer.connector-returns.v1";
    private static final String PROVIDER = "AndroidKeyStore";
    private static final String ERROR = "Connector return storage unavailable";
    private static final int IV_LENGTH = 12;

    private File file() throws IOException {
        File directory = getContext().getNoBackupFilesDir();
        if (directory == null) throw new IOException();
        return new File(directory, ALIAS);
    }

    // Keep duplicate suppression across sign-out, but never across installs.
    private PushBindingAndroid.FileDisk deliveryHistory() throws IOException {
        return new PushBindingAndroid.FileDisk(new File(file().getPath() + ".deliveries"), true);
    }

    @PluginMethod
    public void readDeliveryHistory(PluginCall call) {
        try {
            byte[] data = deliveryHistory().read();
            JSObject result = new JSObject();
            result.put("history", data == null ? "" : new String(data, StandardCharsets.US_ASCII));
            call.resolve(result);
        } catch (IOException | RuntimeException error) {
            call.reject(ERROR);
        }
    }

    @PluginMethod
    public void writeDeliveryHistory(PluginCall call) {
        try {
            String history = call.getString("history");
            if (history == null || history.length() > 128 * 82) throw new IOException();
            if (!history.isEmpty()) {
                String[] entries = history.split("\n", -1);
                if (entries.length > 128) throw new IOException();
                for (String entry : entries) {
                    if (!entry.matches("[a-f0-9]{64} [0-9]{1,16}")) throw new IOException();
                }
            }
            deliveryHistory().write(history.getBytes(StandardCharsets.US_ASCII));
            call.resolve();
        } catch (IOException | RuntimeException error) {
            call.reject(ERROR);
        }
    }

    private static byte[] partition(PluginCall call) throws IOException {
        String value = call.getString("partition");
        if (value == null || !value.matches("[0-9a-f]{64}")) throw new IOException();
        return value.getBytes(StandardCharsets.US_ASCII);
    }

    private static SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(PROVIDER);
        store.load(null);
        if (store.containsAlias(ALIAS)) {
            SecretKey current = (SecretKey) store.getKey(ALIAS, null);
            if (current == null) throw new GeneralSecurityException();
            return current;
        }
        if (!create) throw new GeneralSecurityException();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return generator.generateKey();
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            byte[] scope = partition(call);
            File path = file();
            // The same synced, atomic file replacement as native push state.
            byte[] stored = new PushBindingAndroid.FileDisk(path, true).read();
            JSObject result = new JSObject();
            result.put("available", true);
            result.put("value", JSONObject.NULL);
            if (stored == null) {
                try {
                    key(true);
                } catch (GeneralSecurityException | IOException | RuntimeException unavailable) {
                    // Only an empty store can start a memory-only session.
                    result.put("available", false);
                }
            } else {
                ByteBuffer input = ByteBuffer.wrap(stored);
                byte[] owner = new byte[scope.length];
                byte[] iv = new byte[IV_LENGTH];
                input.get(owner).get(iv);
                if (Arrays.equals(scope, owner)) {
                    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv));
                    cipher.updateAAD(scope);
                    byte[] data = cipher.doFinal(stored, input.position(), input.remaining());
                    result.put("value", new String(data, StandardCharsets.UTF_8));
                }
            }
            call.resolve(result);
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            call.reject(ERROR);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        try {
            byte[] scope = partition(call);
            String value = call.getString("value");
            if (value == null) throw new IOException();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(scope);
            byte[] data = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            if (iv.length != IV_LENGTH) throw new GeneralSecurityException();
            byte[] stored = ByteBuffer.allocate(scope.length + iv.length + data.length)
                .put(scope).put(iv).put(data).array();
            new PushBindingAndroid.FileDisk(file(), true).write(stored);
            call.resolve();
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            call.reject(ERROR);
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        try {
            File path = file();
            Files.deleteIfExists(new File(path.getPath() + ".new").toPath());
            Files.deleteIfExists(path.toPath());
            KeyStore store = KeyStore.getInstance(PROVIDER);
            store.load(null);
            store.deleteEntry(ALIAS);
            call.resolve();
        } catch (GeneralSecurityException | IOException | RuntimeException error) {
            call.reject(ERROR);
        }
    }
}
