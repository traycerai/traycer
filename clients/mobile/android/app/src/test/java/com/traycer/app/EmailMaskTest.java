package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * {@link EmailMask} on the texts that used to make a whole-text pattern slow
 * or overflow, checked against the same results and a bound a slow machine
 * still meets.
 */
public class EmailMaskTest {

    private static final long BOUND_MILLIS = 50;

    @Test
    public void mask_handlesLongTextInOnePass() {
        assertFast("no address", "n".repeat(20_000));

        String objectAddress = "java.lang.Object@1a2b3c, ";
        int objectCopies = copiesFor(objectAddress, 20_000);
        assertFast("object addresses", objectAddress.repeat(objectCopies));

        String address = "a@b.cc ";
        int addressCopies = copiesFor(address, 20_000);
        assertFast("addresses", address.repeat(addressCopies), "<email> ".repeat(addressCopies));

        // Every label is one character, which the old pattern overflowed on.
        assertFast("single-character labels", "a@" + "a.".repeat(10_000));
    }

    private static int copiesFor(String unit, int length) {
        return (length + unit.length() - 1) / unit.length();
    }

    private static void assertFast(String name, String text) {
        assertFast(name, text, text);
    }

    private static void assertFast(String name, String text, String expected) {
        long started = System.nanoTime();
        String masked = EmailMask.mask(text);
        long elapsedMillis = (System.nanoTime() - started) / 1_000_000L;
        assertEquals(name, expected, masked);
        assertTrue(name + " took " + elapsedMillis + " ms", elapsedMillis < BOUND_MILLIS);
    }
}
