package com.traycer.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/**
 * The URL a host page view loads for the page it was asked to open, on the
 * oldest Android the app runs on: its {@code android.net.Uri} is the one whose
 * IPv6 host handling {@link HostPageViewPlugin#loadedUrl} does not rely on.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 26)
public class HostPageViewPluginTest {
    @Test
    public void loadsAnUnspecifiedHostAtLocalhostOnTheSamePort() {
        assertEquals(
            "http://localhost:8000/a?b=1#c",
            HostPageViewPlugin.loadedUrl("http://0.0.0.0:8000/a?b=1#c"));
        assertEquals(
            "http://localhost:8000/a?b=1#c",
            HostPageViewPlugin.loadedUrl("http://[::]:8000/a?b=1#c"));
        assertEquals("http://localhost/", HostPageViewPlugin.loadedUrl("http://[::]/"));
        assertEquals(
            "http://user@localhost:8000/",
            HostPageViewPlugin.loadedUrl("http://user@[::]:8000/"));
        assertEquals(
            "http://localhost:8000/?q=[1]|2",
            HostPageViewPlugin.loadedUrl("http://0.0.0.0:8000/?q=[1]|2"));
    }

    @Test
    public void leavesEveryOtherHostAlone() {
        String[] urls = {
            "http://127.0.0.1:8000/",
            "http://[::1]:8000/",
            "http://localhost:8000/",
            "http://0.0.0.1:8000/",
            "http://example.com/",
        };
        for (String url : urls) {
            assertEquals(url, HostPageViewPlugin.loadedUrl(url));
        }
    }
}
