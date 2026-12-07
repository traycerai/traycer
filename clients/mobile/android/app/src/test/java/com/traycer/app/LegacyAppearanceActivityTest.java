package com.traycer.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import org.junit.Test;

/** How LegacyAppearanceActivity takes what its script returned, as `evaluateJavascript`'s JSON text. */
public class LegacyAppearanceActivityTest {

    @Test
    public void onlyTheExactMainDocumentReceivesLocalHtml() {
        assertTrue(LegacyAppearanceActivity.isReaderDocument(true, "GET", "data:text/html;charset=utf-8;base64,"));
        assertFalse(LegacyAppearanceActivity.isReaderDocument(false, "GET", "data:text/html;charset=utf-8;base64,"));
        assertFalse(LegacyAppearanceActivity.isReaderDocument(true, "POST", "data:text/html;charset=utf-8;base64,"));
        assertFalse(LegacyAppearanceActivity.isReaderDocument(true, "GET", "data:text/html;charset=utf-8;base64,other"));
        assertFalse(LegacyAppearanceActivity.isReaderDocument(true, "GET", "http://example.test/"));
    }

    @Test
    public void aResultThatIsNotTheScriptsObjectIsNoRead() {
        for (String evaluated : Arrays.asList("null", "{not json")) {
            assertNull(evaluated, LegacyAppearanceActivity.parse(evaluated));
        }
    }

    @Test
    public void aListedThemeIsRead() {
        LegacyAppearanceActivity.Read read = LegacyAppearanceActivity.parse("{\"status\":\"mode\",\"mode\":\"dark\"}");
        assertEquals("dark", read.mode);
    }

    @Test
    public void absentAndErrorAreDistinct() {
        LegacyAppearanceActivity.Read read = LegacyAppearanceActivity.parse("{\"status\":\"absent\"}");
        assertNotNull(read);
        assertNull(read.mode);
        assertNull(LegacyAppearanceActivity.parse("{\"status\":\"error\"}"));
        assertNull(LegacyAppearanceActivity.parse("{\"status\":\"mode\",\"mode\":\"DARK\"}"));
    }
}
