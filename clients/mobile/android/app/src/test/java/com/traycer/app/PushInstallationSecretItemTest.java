package com.traycer.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;

import java.security.MessageDigest;
import java.util.Base64;
import org.junit.Test;

public class PushInstallationSecretItemTest {

    private static byte[] input() {
        byte[] bytes = new byte[32];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) (i + 1);
        return bytes;
    }

    @Test
    public void anItemKeepsTheSecretItWasBuiltFromWhenTheCallersArrayChanges() throws Exception {
        byte[] bytes = input();
        PushInstallationSecret.Item item = new PushInstallationSecret.Item(bytes, true);

        bytes[0] ^= (byte) 0xff;
        bytes[31] = 0;

        assertArrayEquals(input(), Base64.getUrlDecoder().decode(item.header()));
        StringBuilder expectedHash = new StringBuilder(64);
        for (byte value : MessageDigest.getInstance("SHA-256").digest(input())) {
            expectedHash.append(String.format("%02x", value & 0xff));
        }
        assertEquals(expectedHash.toString(), item.hash());
    }
}
